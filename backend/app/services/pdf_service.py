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
from app.services.vector_store import DOC_TABLE, delete_by_metadata, semantic_search, keyword_search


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

# Score thresholds (applied to hybrid scores, range 0–1)
DOC_SCORE_THRESHOLD    = 0.10
SOURCE_SCORE_THRESHOLD = 0.10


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

    # Use hybrid score as the final ranking signal.
    # Cross-encoder reranking was removed: it overrode the carefully weighted
    # hybrid scores with a general-purpose model that doesn't understand
    # domain-specific numbering (e.g. "Section 204" ↔ "204. Title—"), causing
    # correctly retrieved chunks to be demoted or filtered out.
    for c in raw:
        c["score"] = c["hybrid_score"]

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