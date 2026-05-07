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

Search    →  pgvector ANN  →  BM25 hybrid  →  cross-encoder rerank

Storage   →  PostgreSQL + pgvector  (DOC_TABLE = document_chunks)
"""

import re
import math
import asyncio
from typing import Dict, List, Optional

import numpy as np
import structlog
from rank_bm25 import BM25Okapi
from app.services.document_processor import process_and_index_document
from app.services.vector_store import DOC_TABLE, delete_by_metadata, semantic_search, keyword_search


def extract_reference_number(query: str) -> str | None:
    """
    Generalized detector for any numbered item reference in a document query.

    Matches patterns like:
      - Section / Sec / S. 204
      - Rule / R. 204
      - Article / Art. 204
      - Clause / Cl. 204
      - Para / Paragraph 204
      - Regulation / Reg / Regn 204
      - Chapter / Ch / Chap 204
      - Schedule / Sch 204
      - Sub-section / Sub-rule / Sub-clause / Sub-para 204
      - Part 204, Order 204, Notification 204, Form 204
      - Appendix 204, Annexure 204, Annex 204
      - "204 of the Act / Rules / Regulations"  (number-first format)
      - "204(1)", "204(a)"                       (with sub-section notation)

    Returns the leading integer as a string, or None if no reference found.
    """
    # Explicit prefix pattern (most reliable)
    prefix_match = re.search(
        r'\b(?:'
        r'section|sec'
        r'|rule'
        r'|article|art'
        r'|clause|cl'
        r'|para(?:graph)?'
        r'|regulation|reg(?:n)?'
        r'|chapter|ch(?:ap)?'
        r'|schedule|sch'
        r'|sub-?(?:section|rule|clause|para(?:graph)?|reg(?:ulation)?)'
        r'|part'
        r'|order'
        r'|notification'
        r'|form'
        r'|appendix|annex(?:ure)?'
        r'|item'
        r'|s(?=\s*\.?\s*\d)'   # bare "s." short-form
        r'|r(?=\s*\.?\s*\d)'   # bare "r." short-form
        r')\.?\s*(\d+)',
        query, re.IGNORECASE,
    )
    if prefix_match:
        return prefix_match.group(1)

    # Number-first format: "204 of the Act / Rules / Regulations / Code"
    suffix_match = re.search(
        r'\b(\d{1,5})\s*(?:\(\s*\d+\s*\)|\(\s*[a-z]\s*\))?\s+'
        r'of\s+(?:the\s+)?(?:act|rules?|regulations?|code|order|bye-?laws?)',
        query, re.IGNORECASE,
    )
    if suffix_match:
        return suffix_match.group(1)

    return None

logger = structlog.get_logger()

_reranker = None

def _get_reranker():
    global _reranker
    if _reranker is None:
        from sentence_transformers import CrossEncoder
        _reranker = CrossEncoder("mixedbread-ai/mxbai-rerank-base-v1")
    return _reranker

# Score thresholds
DOC_SCORE_THRESHOLD    = 0.15    # minimum score to send chunk to LLM
SOURCE_SCORE_THRESHOLD = 0.15   # minimum score to surface a chunk as a named source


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
    Hybrid search pipeline:
      pgvector ANN (all chunks, no cap)
        → BM25 keyword scoring
        → hybrid re-score (70% vector + 30% BM25)
        → cross-encoder rerank (all, no cap)
        → top n_results returned

    Scoping priority:
      1. document_id   — search within a single document
      2. subcategory_id — search within a sub-category
      3. division_id + category_id — search within a division/category
      4. division_id alone — search within an entire division
      5. owner_id — search all documents owned by user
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

    # Detect any numbered document reference (section, rule, article, clause, para, …)
    section_num = extract_reference_number(query)

    # For section-number queries, keyword matching must dominate over vector similarity
    # because the section number has no semantic relationship to the section title/content
    if section_num:
        vector_weight, bm25_weight = 0.3, 0.7
    else:
        vector_weight, bm25_weight = 0.7, 0.3

    # pgvector: fetch top-120 ANN candidates — enough for BM25+rerank, avoids full-table scan
    raw = await asyncio.to_thread(
        semantic_search, DOC_TABLE, query,
        n_results=120, filter_key=fk, filter_value=fv, filters=filters,
        query_vector=query_vector,
    )

    # Supplementary ILIKE search for section numbers — guarantees the target chunk
    # enters the candidate pool even if its vector similarity score is low.
    if section_num:
        text_hits = await asyncio.to_thread(
            keyword_search, DOC_TABLE, f"{section_num}.",
            filter_key=fk, filter_value=fv, filters=filters, n_results=20,
        )
        existing_ids = {c["chunk_id"] for c in raw}
        added = 0
        for hit in text_hits:
            if hit["chunk_id"] not in existing_ids:
                raw.append(hit)
                existing_ids.add(hit["chunk_id"])
                added += 1
        if added:
            logger.info("Section text search added new candidates", section=section_num, added=added)

    if not raw:
        logger.info("No chunks found in vector search", query=query[:60], document_id=document_id)
        return []

    logger.info(
        "Vector search returned",
        count=len(raw),
        query=query[:60],
        document_id=document_id,
        section_query=section_num,
        unique_docs=len(set(c["metadata"].get("document_id") for c in raw))
    )

    # Safety filter: if document_id was specified, ensure ALL results are from that document
    if document_id is not None:
        raw = [c for c in raw if str(c["metadata"].get("document_id")) == str(document_id)]
        logger.info("Filtered to document_id", count=len(raw), document_id=document_id)
        if not raw:
            logger.warning("No chunks found for specified document_id after filtering", document_id=document_id)
            return []

    # BM25 keyword scoring over all candidates
    tokenized   = [tokenize(c["content"]) for c in raw]
    bm25        = BM25Okapi(tokenized)
    bm25_scores = bm25.get_scores(tokenize(query))
    max_bm25    = float(np.max(bm25_scores)) if bm25_scores.size > 0 else 1.0

    for i, c in enumerate(raw):
        c["vector_score"]  = c["score"]
        c["keyword_score"] = float(bm25_scores[i]) / max_bm25 if max_bm25 > 0 else 0.0
        c["hybrid_score"]  = vector_weight * c["vector_score"] + bm25_weight * c["keyword_score"]

    raw.sort(key=lambda x: x["hybrid_score"], reverse=True)

    # Cross-encoder rerank — only the top-30 after hybrid scoring (keeps CPU time low)
    rerank_cap = min(30, len(raw))
    pairs      = [(query, c["content"]) for c in raw[:rerank_cap]]
    try:
        scores = await asyncio.to_thread(_get_reranker().predict, pairs)
        for i, s in enumerate(scores):
            raw[i]["score"] = 1.0 / (1.0 + math.exp(-float(s)))
    except Exception as e:
        logger.warning("Cross-encoder rerank failed, using hybrid scores", error=str(e))
        for i in range(rerank_cap):
            raw[i]["score"] = raw[i]["hybrid_score"]

    # Chunks beyond rerank_cap keep their hybrid_score
    for i in range(rerank_cap, len(raw)):
        raw[i]["score"] = raw[i]["hybrid_score"]

    raw.sort(key=lambda x: x["score"], reverse=True)
    return raw[:n_results]


# ── Delete ────────────────────────────────────────────────────────────────────

async def delete_document_from_index(document_id: int) -> None:
    try:
        await asyncio.to_thread(
            delete_by_metadata, DOC_TABLE, "document_id", str(document_id)
        )
        logger.info("Document removed from index", document_id=document_id)
    except Exception as e:
        logger.error("Failed to delete from index", error=str(e), document_id=document_id)