"""
pdf_service.py
--------------
Document indexing and hybrid search service.

Indexing  →  document_processor.py  (5-stage pipeline)
              Stage 1: Kraken OCR
              Stage 2: LayoutParser
              Stage 3: Unicode normalise + ligatures
              Stage 4: LLM OCR correction
              Stage 5: LlamaIndex chunk → embed → pgvector

Search    →  pgvector ANN  →  BM25 hybrid  →  top-N by hybrid score

Storage   →  PostgreSQL + pgvector  (DOC_TABLE = document_chunks)
"""

import re
import asyncio
from typing import Dict, List, Optional

import numpy as np
import structlog
from rank_bm25 import BM25Okapi
from app.services.document_processor import process_and_index_document
from app.services.vector_store import DOC_TABLE, delete_by_metadata, semantic_search, keyword_search, full_text_search

try:
    from sentence_transformers import CrossEncoder as _CrossEncoder
    _RERANKER_AVAILABLE = True
except ImportError:
    _RERANKER_AVAILABLE = False

_reranker_model = None


def reset_reranker():
    """Force reload of the reranker on next use (call after settings change)."""
    global _reranker_model
    _reranker_model = None


def _get_reranker():
    """
    Load mixedbread-ai/mxbai-rerank-large-v1 CrossEncoder (open-source).
    Cached after first load. Returns None if sentence_transformers unavailable.
    Used by main.py for pre-warm and by search_documents for reranking.
    """
    global _reranker_model
    if _reranker_model is not None:
        return _reranker_model
    if not _RERANKER_AVAILABLE:
        return None
    try:
        import torch as _torch
        device = "cuda" if _torch.cuda.is_available() else "cpu"
    except Exception:
        device = "cpu"
    try:
        from app.core.runtime_config import runtime_cfg
        model_name = runtime_cfg.reranker_model
        max_length = runtime_cfg.reranker_context_length
        trust_remote = "jina" in model_name.lower()
        import os as _os
        hf_token = _os.getenv("HF_TOKEN") or _os.getenv("HUGGING_FACE_HUB_TOKEN") or None
        kwargs: dict = {"trust_remote_code": trust_remote, "device": device}
        if hf_token:
            kwargs["model_kwargs"] = {"token": hf_token}
            kwargs["processor_kwargs"] = {"token": hf_token}
        import warnings
        with warnings.catch_warnings():
            warnings.filterwarnings("ignore", message=".*torch_dtype.*")
            warnings.filterwarnings("ignore", message=".*modules.json.*")
            warnings.filterwarnings("ignore", category=FutureWarning)
            warnings.filterwarnings("ignore", category=DeprecationWarning)
            _reranker_model = _CrossEncoder(model_name, max_length=max_length, **kwargs)
        structlog.get_logger().info("Reranker ready", model=model_name, device=device, max_length=max_length)
        return _reranker_model
    except Exception as e:
        structlog.get_logger().warning("Reranker load failed — RRF order will be used",
                                       error=str(e))
        return None


def extract_reference_number(query: str) -> str | None:
    """
    Generalized numbered-item reference detector — works for any document type.

    Detection is purely context-based, with no hardcoded document-type keywords
    (section / rule / article / clause / etc. are not required).

    Algorithm
    ---------
    Scan every number in the query.  Reject a number if its immediate context
    signals it is a year, a measurement unit, or a percentage.  Accept the
    first remaining number as the likely document reference.

    Rejection rules (domain-agnostic):
      1. 4-digit numbers in the calendar range 1700–2099 are treated as years.
      2. Numbers immediately followed by a physical/time unit token are quantities.
      3. Numbers immediately followed by "%" are percentages.

    Examples that work without any keyword list:
      "tell me about 204"                  → "204"
      "Section 204 Cantonment Act 2006"    → "204"  (2006 rejected as year)
      "Rule 7.2.1 of the regulations"      → "7.2.1"
      "Para 3(a)"                          → "3"
      "204 of the Act"                     → "204"
      "5 km from the boundary"             → None   (km unit)
      "issued on 15 March 2024"            → None   (15 follows date context)
    """
    # Tokens that, when they FOLLOW a number, prove it is a quantity/unit.
    # Kept small and domain-agnostic — only genuine unit/measurement words.
    UNIT_TOKENS = {
        'km', 'kms', 'meter', 'meters', 'metre', 'metres', 'm',
        'kilometer', 'kilometers', 'kilometre', 'kilometres',
        'kg', 'gram', 'grams', 'kilogram', 'kilograms',
        'liter', 'liters', 'litre', 'litres', 'ml',
        'hour', 'hours', 'hr', 'hrs',
        'minute', 'minutes', 'min', 'mins',
        'second', 'seconds', 'sec', 'secs',
        'day', 'days', 'week', 'weeks', 'month', 'months',
        'year', 'years', 'yr', 'yrs',
        'percent', 'percentage',
        'page', 'pages',
        'rs', 'inr', 'rupee', 'rupees', 'dollar', 'dollars', 'euro', 'euros',
    }

    # Tokens that, when they PRECEDE a number, strongly suggest a calendar year.
    YEAR_BEFORE = {'of', 'in', 'since', 'from', 'till', 'until', 'by', 'before', 'after',
                   'dated', 'enacted', 'passed', 'amended', 'notified', 'published'}

    for m in re.finditer(
        r'(?:(\b\w+)\s+)?'                   # optional word before the number
        r'(\d{1,5}(?:\.\d+)*)'               # the number (possibly dotted: 7.2.1)
        r'(?:\s*\([a-z0-9]+\))?'             # optional sub-reference: (1) or (a)
        r'(?:\s+(\w+))?',                    # optional word after the number
        query, re.IGNORECASE,
    ):
        prev = (m.group(1) or '').lower()
        num  = m.group(2)
        nxt  = (m.group(3) or '').lower()

        # Rule 1 — reject calendar years
        if num.isdigit() and len(num) == 4 and 1700 <= int(num) <= 2099:
            continue

        # Rule 2 — reject measurement quantities (following unit token)
        if nxt.rstrip('s') in UNIT_TOKENS or nxt in UNIT_TOKENS:
            continue

        # Rule 3 — reject percentages
        idx = m.end()
        if idx < len(query) and query[idx:idx+1] == '%':
            continue

        # Rule 4 — reject years implied by preceding temporal/legal context words
        #  e.g. "Act of 2006", "enacted in 1950"
        if prev in YEAR_BEFORE and num.isdigit() and 1700 <= int(num) <= 2099:
            continue

        return num

    return None

logger = structlog.get_logger()

# Score thresholds (applied to RRF scores)
DOC_SCORE_THRESHOLD    = 0.0   # RRF scores are always > 0; filtering happens via rank cutoff
SOURCE_SCORE_THRESHOLD = 0.0

# RRF constant — standard value; higher k = gentler rank fusion, lower k = winner-takes-all
RRF_K = 60


def tokenize(text: str) -> List[str]:
    return re.findall(r"\w+", text.lower())


# ── Indexing ──────────────────────────────────────────────────────────────────

_semaphore = asyncio.Semaphore(2)   # max 2 concurrent indexing jobs


async def index_document_async(
    document_id: int,
    file_path: str,
    filename: str,
    owner_id: int,
    division_id: Optional[int] = None,
    category_id: Optional[int] = None,
    subcategory_id: Optional[int] = None,
) -> Dict:
    """
    Non-blocking entry point called by the upload API.
    Delegates to the full 5-stage pipeline in document_processor.py.
    """
    async with _semaphore:
        return await process_and_index_document(
            document_id=document_id,
            file_path=file_path,
            filename=filename,
            owner_id=owner_id,
            division_id=division_id,
            category_id=category_id,
            subcategory_id=subcategory_id,
        )


# ── Search ────────────────────────────────────────────────────────────────────

async def search_documents(
    query: str,
    document_id: Optional[int] = None,
    owner_id: Optional[int] = None,
    n_results: int = 20,
    division_id: Optional[int] = None,
    category_id: Optional[int] = None,
    subcategory_id: Optional[int] = None,
    query_vector: Optional[List[float]] = None,
) -> List[Dict]:
    """
    Hybrid RAG search using Reciprocal Rank Fusion (RRF).

    Pipeline
    --------
    1. Two independent retrievers run in parallel:
         a. Vector ANN  (pgvector cosine similarity)      → top-60 by vector score
         b. Full-text   (PostgreSQL tsvector + plainto_tsquery) → top-60 by ts_rank_cd
    2. Merge unique candidates from both lists (~120 max).
    3. BM25 (rank_bm25) over the merged pool → a third ranked list.
    4. RRF score = Σ 1/(k + rank_i) across all three lists (k=60).
    5. Sort by RRF score, return top n_results.

    Why RRF instead of weighted hybrid:
    - Vector search excels at semantic similarity but misses structural labels
      (section numbers, Roman numeral chapters, named provisions).
    - Full-text search handles exact/stemmed keyword matching for any query
      without needing hardcoded patterns.
    - BM25 over the merged pool provides fine-grained term-frequency signal.
    - RRF combines all three without requiring any score normalisation.

    Scoping priority:
      1. document_id    — single document
      2. subcategory_id — sub-category
      3. division_id + category_id
      4. division_id alone
      5. owner_id       — all documents owned by user
    """
    filters: Optional[dict] = None
    fk, fv = None, None

    if document_id is not None:
        fk, fv = "document_id", str(document_id)
    elif subcategory_id is not None:
        fk, fv = "subcategory_id", str(subcategory_id)
    elif division_id is not None and category_id is not None:
        filters = {"division_id": str(division_id), "category_id": str(category_id)}
    elif division_id is not None:
        fk, fv = "division_id", str(division_id)
    elif owner_id is not None:
        fk, fv = "owner_id", str(owner_id)

    # ── 1. Parallel dual retrieval ────────────────────────────────────────────
    vector_results, fts_results = await asyncio.gather(
        asyncio.to_thread(
            semantic_search, DOC_TABLE, query,
            n_results=60, filter_key=fk, filter_value=fv, filters=filters,
            query_vector=query_vector,
        ),
        asyncio.to_thread(
            full_text_search, DOC_TABLE, query,
            filter_key=fk, filter_value=fv, filters=filters, n_results=60,
        ),
    )

    # ── 2. Merge unique candidates ────────────────────────────────────────────
    # Each chunk gets its rank from whichever lists found it.
    # Chunks absent from a list are treated as rank=infinity (RRF contribution=0).
    candidates: Dict[str, Dict] = {}

    for rank, c in enumerate(vector_results):
        cid = c["chunk_id"]
        if cid not in candidates:
            candidates[cid] = dict(c)
        candidates[cid]["vector_rank"] = rank + 1

    for rank, c in enumerate(fts_results):
        cid = c["chunk_id"]
        if cid not in candidates:
            candidates[cid] = dict(c)
        candidates[cid]["fts_rank"] = rank + 1

    merged = list(candidates.values())

    if not merged:
        logger.info("No candidates from either retriever", query=query[:60])
        return []

    # ── 3. BM25 over the merged pool ──────────────────────────────────────────
    tokenized   = [tokenize(c["content"]) for c in merged]
    bm25        = BM25Okapi(tokenized)
    bm25_scores = bm25.get_scores(tokenize(query))
    # Assign BM25 ranks (highest score = rank 1)
    bm25_order  = sorted(range(len(merged)), key=lambda i: -float(bm25_scores[i]))
    bm25_rank   = {merged[idx]["chunk_id"]: rank + 1 for rank, idx in enumerate(bm25_order)}

    # ── 4. RRF scoring ────────────────────────────────────────────────────────
    n_miss = len(merged) + 1   # rank assigned when a list did not retrieve this chunk
    for c in merged:
        cid = c["chunk_id"]
        vr  = c.get("vector_rank", n_miss)
        fr  = c.get("fts_rank",    n_miss)
        br  = bm25_rank.get(cid,   n_miss)
        c["vector_rank"]  = vr
        c["fts_rank"]     = fr
        c["bm25_rank"]    = br
        c["score"] = (
            1.0 / (RRF_K + vr) +
            1.0 / (RRF_K + fr) +
            1.0 / (RRF_K + br)
        )

    merged.sort(key=lambda x: x["score"], reverse=True)

    # ── Safety filter: document_id scope ─────────────────────────────────────
    if document_id is not None:
        merged = [c for c in merged if str(c["metadata"].get("document_id")) == str(document_id)]
        if not merged:
            logger.warning("No chunks matched document_id after RRF", document_id=document_id)
            return []

    # ── 5. mxbai-rerank-large-v1 (final precision pass) ─────────────────────
    # RRF delivers a high-quality candidate pool; the CrossEncoder applies a
    # neural model trained on passage-pair relevance to re-order within it.
    # Fallback: if sentence_transformers unavailable, RRF order is used.
    RERANK_CAP = min(30, len(merged))
    rerank_pool = merged[:RERANK_CAP]
    reranker = await asyncio.to_thread(_get_reranker)
    reranked = False

    if reranker is not None and len(rerank_pool) > 1:
        try:
            pairs = [(query, c["content"][:2000]) for c in rerank_pool]
            # 30-second ceiling: on CPU-only hardware the cross-encoder can take
            # minutes for 30 pairs, which stalls the entire SSE stream.
            scores = await asyncio.wait_for(
                asyncio.to_thread(reranker.predict, pairs),
                timeout=30.0,
            )
            for i, c in enumerate(rerank_pool):
                c["ce_score"] = float(scores[i])
            rerank_pool.sort(key=lambda x: x["ce_score"], reverse=True)
            merged[:RERANK_CAP] = rerank_pool
            reranked = True
            logger.info("mxbai reranked", n=RERANK_CAP,
                        top_score=round(rerank_pool[0]["ce_score"], 3) if rerank_pool else 0)
        except asyncio.TimeoutError:
            logger.warning("Reranking timed out (>30s) — using RRF order")
        except Exception as e:
            logger.warning("Reranking failed — using RRF order", error=str(e))

    logger.info(
        "Retrieval complete",
        query=query[:60],
        vector_hits=len(vector_results),
        fts_hits=len(fts_results),
        merged_total=len(candidates),
        reranked=reranked,
        returned=min(n_results, len(merged)),
        document_id=document_id,
    )

    return merged[:n_results]


# ── Delete ────────────────────────────────────────────────────────────────────

async def delete_document_from_index(document_id: int) -> None:
    try:
        await asyncio.to_thread(
            delete_by_metadata, DOC_TABLE, "document_id", str(document_id)
        )
        logger.info("Document removed from index", document_id=document_id)
    except Exception as e:
        logger.error("Failed to delete from index", error=str(e), document_id=document_id)