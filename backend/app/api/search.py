"""
search.py
---------
Semantic Search Dashboard — exposes the existing pgvector + BM25 pipeline as a
standalone REST endpoint so users can search across all indexed documents and
web sources without starting a chat session.
"""

from typing import List, Optional

import structlog
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db
from app.core.security import get_current_user
from app.models.user import User

logger = structlog.get_logger()
router = APIRouter()


class SearchRequest(BaseModel):
    query: str
    division_id: Optional[int] = None
    doc_type: Optional[str] = None
    limit: int = 20


class SearchResult(BaseModel):
    chunk_id: str
    document_id: Optional[int]
    filename: str
    doc_type: Optional[str]
    content: str
    score: float
    page: Optional[int]
    source_type: str   # "document" | "web"
    url: Optional[str]


@router.post("", response_model=List[SearchResult])
async def semantic_search(
    req: SearchRequest,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    if not req.query.strip():
        raise HTTPException(400, "Query cannot be empty.")

    try:
        import asyncio
        from app.services.embedding import embed_texts
        from app.services.pdf_service import search_documents

        query_vec = await asyncio.to_thread(embed_texts, [req.query])
        chunks = await search_documents(
            query=req.query,
            owner_id=current_user.id,
            n_results=req.limit,
            query_vector=query_vec[0],
            division_id=req.division_id,
        )
    except Exception as e:
        logger.warning("Semantic search failed", error=str(e))
        raise HTTPException(500, f"Search failed: {str(e)}")

    results = []
    for c in chunks:
        meta = c.get("metadata", {})
        source_type = "web" if meta.get("source_type") == "web" else "document"
        results.append(SearchResult(
            chunk_id=str(c.get("id", "")),
            document_id=meta.get("document_id"),
            filename=meta.get("filename", meta.get("url", "Unknown")),
            doc_type=meta.get("doc_type"),
            content=c.get("content", ""),
            score=round(c.get("score", 0.0), 4),
            page=meta.get("page"),
            source_type=source_type,
            url=meta.get("url") if source_type == "web" else None,
        ))

    # Apply doc_type filter client-side (vector store doesn't always expose it as a filter)
    if req.doc_type:
        results = [r for r in results if r.doc_type == req.doc_type]

    return results


@router.get("/doc-types", response_model=List[str])
async def list_doc_types(
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Distinct doc_type values visible to this user (for filter dropdown)."""
    from sqlalchemy import select, distinct
    from app.models.document import Document
    result = await db.execute(
        select(distinct(Document.doc_type))
        .where(Document.owner_id == current_user.id, Document.doc_type.isnot(None))
        .order_by(Document.doc_type)
    )
    return [r for r in result.scalars().all() if r]
