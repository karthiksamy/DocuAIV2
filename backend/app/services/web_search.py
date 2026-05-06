"""
web_search.py
-------------
Search and index crawled web page chunks in PostgreSQL + pgvector.
"""

import asyncio
from typing import Dict, List, Optional

import structlog

from app.services.vector_store import (
    WEB_TABLE,
    delete_by_metadata,
    semantic_search,
    upsert_chunks,
)
from app.services.document_processor import normalize_text

logger = structlog.get_logger()


async def search_web_content(
    query: str,
    owner_id: Optional[int] = None,
    source_id: Optional[int] = None,
    n_results: int = 20,
    query_vector: Optional[List[float]] = None,
) -> List[Dict]:
    """Search indexed web pages by cosine similarity in pgvector."""

    if source_id is not None:
        fk, fv = "source_id", str(source_id)
    elif owner_id is not None:
        fk, fv = "owner_id", str(owner_id)
    else:
        fk, fv = None, None

    try:
        chunks = await asyncio.to_thread(
            semantic_search, WEB_TABLE, query,
            n_results=n_results, filter_key=fk, filter_value=fv,
            query_vector=query_vector,
        )

        results = []
        for c in chunks:
            meta = c.get("metadata", {})
            results.append({
                "content":  c["content"],
                "metadata": {**meta, "source": "web"},
                "score":    round(c["score"], 4),
                "url":      meta.get("url", ""),
                "title":    meta.get("title", ""),
            })
        return results

    except Exception as e:
        logger.error("Web search failed", error=str(e))
        return []


def index_web_chunks(
    raw_chunks: List[str],
    source_id: int,
    owner_id: int,
    url: str,
    title: str = "",
) -> None:
    """
    Normalise and index crawled web page chunks into pgvector.
    Applies Stage 3 normalisation (Unicode, ligatures, whitespace).
    Call from your web crawler after scraping a page.
    """
    if not raw_chunks:
        return

    # Apply normalisation (stage 3) to web content too
    cleaned = [normalize_text(c) for c in raw_chunks if c.strip()]
    if not cleaned:
        return

    try:
        delete_by_metadata(WEB_TABLE, "source_id", str(source_id))
    except Exception:
        pass

    ids = [f"web_{source_id}_chunk_{i}" for i in range(len(cleaned))]
    metadatas = [
        {
            "source_id":   str(source_id),
            "owner_id":    str(owner_id),
            "url":         url,
            "title":       title,
            "chunk_index": str(i),
        }
        for i in range(len(cleaned))
    ]

    upsert_chunks(WEB_TABLE, cleaned, ids, metadatas)
    logger.info("Web chunks indexed", source_id=source_id, count=len(cleaned), url=url)