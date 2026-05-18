"""
compare.py
----------
Document Comparison endpoint.

POST /api/compare  — streams a side-by-side analysis of two documents
                     using the same LLM backend as the chat feature.
"""

import json
from typing import AsyncGenerator, List, Optional

import structlog
from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import StreamingResponse
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db
from app.core.security import get_current_user
from app.models.document import Document
from app.models.user import User

logger = structlog.get_logger()
router = APIRouter()

_COMPARE_ASPECTS = [
    "purpose / scope",
    "key differences",
    "similarities",
    "dates / versions",
    "recommendations",
]


class CompareRequest(BaseModel):
    document_id_a: int
    document_id_b: int
    aspects: Optional[List[str]] = None   # custom focus areas
    model: str = ""
    temperature: float = 0.1


async def _fetch_doc(db: AsyncSession, doc_id: int, owner_id: int) -> Document:
    result = await db.execute(
        select(Document).where(
            Document.id == doc_id,
            Document.owner_id == owner_id,
            Document.is_expired == False,
        )
    )
    doc = result.scalar_one_or_none()
    if not doc:
        raise HTTPException(404, f"Document {doc_id} not found or not accessible.")
    if not doc.is_indexed:
        raise HTTPException(400, f"Document {doc_id} is not yet indexed.")
    return doc


async def _retrieve_chunks(query: str, owner_id: int, doc_id: int, n: int = 6) -> str:
    """Pull top-n relevant chunks from a single document via pgvector search."""
    try:
        import asyncio
        from app.services.embedding import embed_texts
        from app.services.pdf_service import search_documents

        vec = await asyncio.to_thread(embed_texts, [query])
        chunks = await search_documents(
            query=query,
            owner_id=owner_id,
            n_results=n,
            query_vector=vec[0],
            document_id=doc_id,
        )
        return "\n\n".join(c.get("content", "") for c in chunks if c.get("content"))
    except Exception as exc:
        logger.warning("compare chunk retrieval failed", doc_id=doc_id, error=str(exc))
        return ""


async def _stream_comparison(
    doc_a: Document,
    doc_b: Document,
    aspects: List[str],
    model: str,
    temperature: float,
    owner_id: int,
) -> AsyncGenerator[str, None]:
    from app.services.ai_service import chat_stream

    # Retrieve relevant content from each document
    aspect_query = "overview purpose scope key points differences"
    text_a = await _retrieve_chunks(aspect_query, owner_id, doc_a.id)
    text_b = await _retrieve_chunks(aspect_query, owner_id, doc_b.id)

    if not text_a and not text_b:
        yield json.dumps({"type": "error", "content": "Could not retrieve content from either document."})
        return

    aspect_list = "\n".join(f"- {a}" for a in aspects)

    system_msg = (
        "You are a document analysis expert. Compare the two documents provided "
        "and give a clear, structured analysis. Use markdown headings and bullet points."
    )

    user_msg = (
        f"Compare these two documents across the following aspects:\n{aspect_list}\n\n"
        f"---\n## Document A: {doc_a.original_filename}\n\n{text_a or '(no content retrieved)'}\n\n"
        f"---\n## Document B: {doc_b.original_filename}\n\n{text_b or '(no content retrieved)'}\n\n"
        f"---\nProvide a thorough comparison. Structure your response with a section for each aspect."
    )

    messages = [
        {"role": "system", "content": system_msg},
        {"role": "user", "content": user_msg},
    ]

    async for chunk in chat_stream(
        messages=messages,
        model=model,
        owner_id=owner_id,
        temperature=temperature,
    ):
        yield chunk


@router.post("")
async def compare_documents(
    req: CompareRequest,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    if req.document_id_a == req.document_id_b:
        raise HTTPException(400, "Both document IDs must be different.")

    doc_a, doc_b = await _fetch_doc(db, req.document_id_a, current_user.id), \
                   await _fetch_doc(db, req.document_id_b, current_user.id)

    aspects = req.aspects if req.aspects else _COMPARE_ASPECTS

    async def event_stream():
        # Send document metadata first
        meta = {
            "type": "meta",
            "doc_a": {"id": doc_a.id, "filename": doc_a.original_filename, "doc_type": doc_a.doc_type},
            "doc_b": {"id": doc_b.id, "filename": doc_b.original_filename, "doc_type": doc_b.doc_type},
            "aspects": aspects,
        }
        yield f"data: {json.dumps(meta)}\n\n"

        async for chunk in _stream_comparison(doc_a, doc_b, aspects, req.model, req.temperature, current_user.id):
            yield f"data: {chunk}\n\n"

        yield "data: [DONE]\n\n"

    return StreamingResponse(
        event_stream(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "X-Accel-Buffering": "no",
        },
    )
