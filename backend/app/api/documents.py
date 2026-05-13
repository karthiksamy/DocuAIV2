import os
import uuid
import asyncio
from typing import List, Optional
from fastapi import APIRouter, Depends, HTTPException, UploadFile, File, Form, BackgroundTasks, Query
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select, func
from pydantic import BaseModel
from datetime import datetime
from pathlib import Path

from app.core.database import get_db
from app.core.security import get_current_user
from app.core.config import settings
from app.models.user import User
from app.models.document import Document
from app.services.pdf_service import delete_document_from_index
from app.services.extractor import is_supported, get_file_type, ALLOWED_EXTENSIONS
from app.services.vector_store import _get_conn, DOC_TABLE, update_chunk_content
from app.core.runtime_config import runtime_cfg as _rcfg
from app.services.document_processor import llm_correct_text

# ── Celery tasks — imported with aliased names to avoid collision ─────────────
# documents.py defines its own route functions called `reindex_document` and
# `delete_document`. Importing the Celery tasks under different names prevents
# the local route functions from shadowing the imports.
from app.worker import process_document as celery_process_document
from app.worker import reindex_document as celery_reindex_document
from app.worker import delete_document as celery_delete_document

router = APIRouter()


class DocumentResponse(BaseModel):
    id: int
    filename: str
    original_filename: str
    file_size: int | None
    page_count: int | None
    doc_type: str | None
    division_id: int | None
    category_id: int | None
    subcategory_id: int | None
    title: str | None
    description: str | None
    tags: list
    is_indexed: bool
    is_public: bool
    index_status: str | None
    created_at: datetime

    class Config:
        from_attributes = True


@router.post("/upload", response_model=DocumentResponse, status_code=201)
async def upload_document(
    file: UploadFile = File(...),
    title: Optional[str] = Form(None),
    description: Optional[str] = Form(None),
    doc_type: Optional[str] = Form(None),
    division_id: Optional[int] = Form(None),
    category_id: Optional[int] = Form(None),
    subcategory_id: Optional[int] = Form(None),
    tags: Optional[str] = Form(None),
    is_public: bool = Form(False),
    auto_categorize: bool = Form(False),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    # Validate file type
    if not is_supported(file.filename):
        exts = ", ".join(sorted(ALLOWED_EXTENSIONS))
        raise HTTPException(400, f"Unsupported file type. Allowed: {exts}")

    # Check file size
    content = await file.read()
    max_bytes = settings.MAX_UPLOAD_SIZE_MB * 1024 * 1024
    if len(content) > max_bytes:
        raise HTTPException(400, f"File size exceeds {settings.MAX_UPLOAD_SIZE_MB}MB limit")

    # Save file — preserve original extension
    file_ext = Path(file.filename).suffix.lower()
    unique_filename = f"{uuid.uuid4()}{file_ext}"
    user_dir = os.path.join(settings.UPLOAD_DIR, str(current_user.id))
    os.makedirs(user_dir, exist_ok=True)
    file_path = os.path.join(user_dir, unique_filename)

    with open(file_path, "wb") as f:
        f.write(content)

    # Parse tags
    tag_list = []
    if tags:
        tag_list = [t.strip() for t in tags.split(",") if t.strip()]

    # Create DB record
    detected_type = get_file_type(file.filename)
    doc = Document(
        owner_id=current_user.id,
        filename=unique_filename,
        original_filename=file.filename,
        file_path=file_path,
        file_size=len(content),
        file_type=detected_type,
        title=title or file.filename,
        description=description,
        doc_type=doc_type,
        division_id=division_id,
        category_id=category_id,
        subcategory_id=subcategory_id,
        tags=tag_list,
        is_public=is_public,
        is_indexed=False,
        index_status="pending",
    )
    db.add(doc)
    await db.commit()
    await db.refresh(doc)

    # Queue indexing task to Celery GPU worker (non-blocking)
    celery_process_document.delay(
        document_id=doc.id,
        file_path=file_path,
        filename=file.filename,
        owner_id=current_user.id,
        division_id=division_id,
        category_id=category_id,
        subcategory_id=subcategory_id,
        tags=tag_list,
        auto_categorize=auto_categorize,
    )

    return doc


def _doc_access_filter(query, current_user: User):
    """Return query with appropriate ownership/division filter based on role."""
    if current_user.role == "admin":
        return query  # central admin sees all
    if current_user.role == "division_admin":
        return query.where(Document.division_id == current_user.division_id)
    # regular user / viewer — own docs + public docs
    return query.where(
        (Document.owner_id == current_user.id) | (Document.is_public == True)
    )


def _doc_write_filter(query, current_user: User):
    """Filter for write operations (reindex, delete, chunk edit)."""
    if current_user.role == "admin":
        return query
    if current_user.role == "division_admin":
        return query.where(Document.division_id == current_user.division_id)
    return query.where(Document.owner_id == current_user.id)


@router.get("/", response_model=List[DocumentResponse])
async def list_documents(
    doc_type: Optional[str] = None,
    division_id: Optional[int] = None,
    category_id: Optional[int] = None,
    subcategory_id: Optional[int] = None,
    search: Optional[str] = None,
    skip: int = 0,
    limit: int = 50,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    query = _doc_access_filter(select(Document), current_user)
    if doc_type:
        query = query.where(Document.doc_type == doc_type)
    if division_id:
        query = query.where(Document.division_id == division_id)
    if category_id:
        query = query.where(Document.category_id == category_id)
    if subcategory_id:
        query = query.where(Document.subcategory_id == subcategory_id)
    if search:
        query = query.where(
            (Document.title.ilike(f"%{search}%")) |
            (Document.original_filename.ilike(f"%{search}%"))
        )
    query = query.order_by(Document.created_at.desc()).offset(skip).limit(limit)
    result = await db.execute(query)
    return result.scalars().all()


@router.get("/stats")
async def document_stats(
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    base = _doc_access_filter(select(
        func.count(Document.id).label("total"),
        func.count(Document.id).filter(Document.is_indexed == True).label("indexed"),
        func.sum(Document.file_size).label("total_size"),
    ), current_user)
    result = await db.execute(base)
    row = result.one()
    return {
        "total": row.total or 0,
        "indexed": row.indexed or 0,
        "pending": (row.total or 0) - (row.indexed or 0),
        "total_size_mb": round((row.total_size or 0) / 1024 / 1024, 2),
    }


@router.get("/{doc_id}", response_model=DocumentResponse)
async def get_document(
    doc_id: int,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    result = await db.execute(
        _doc_access_filter(
            select(Document).where(Document.id == doc_id), current_user
        )
    )
    doc = result.scalar_one_or_none()
    if not doc:
        raise HTTPException(404, "Document not found")
    return doc


class ChunkResponse(BaseModel):
    chunk_id: str
    chunk_index: int
    content: str
    total_chunks: int


class ChunksListResponse(BaseModel):
    chunks: List[ChunkResponse]
    total: int
    page: int
    limit: int


def _fetch_chunks(doc_id: int, owner_id: int, page: int, limit: int) -> dict:
    offset = (page - 1) * limit
    conn = _get_conn()
    try:
        with conn.cursor() as cur:
            cur.execute(
                f"""
                SELECT chunk_id,
                       (metadata->>'chunk_index')::int AS chunk_index,
                       content,
                       COUNT(*) OVER () AS total_count
                FROM {DOC_TABLE}
                WHERE metadata->>'document_id' = %s
                  AND metadata->>'owner_id'    = %s
                ORDER BY (metadata->>'chunk_index')::int
                LIMIT %s OFFSET %s
                """,
                (str(doc_id), str(owner_id), limit, offset),
            )
            rows = cur.fetchall()
        total = rows[0][3] if rows else 0
        chunks = [
            {"chunk_id": r[0], "chunk_index": r[1], "content": r[2], "total_chunks": total}
            for r in rows
        ]
        return {"chunks": chunks, "total": total}
    finally:
        conn.close()


@router.get("/{doc_id}/chunks", response_model=ChunksListResponse)
async def list_document_chunks(
    doc_id: int,
    page: int = Query(1, ge=1),
    limit: int = Query(20, ge=1, le=100),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    result = await db.execute(
        _doc_access_filter(
            select(Document).where(Document.id == doc_id), current_user
        )
    )
    doc = result.scalar_one_or_none()
    if not doc:
        raise HTTPException(404, "Document not found")

    data = await asyncio.to_thread(_fetch_chunks, doc_id, doc.owner_id, page, limit)
    return ChunksListResponse(
        chunks=data["chunks"],
        total=data["total"],
        page=page,
        limit=limit,
    )


class UpdateChunkRequest(BaseModel):
    content: str


@router.put("/{doc_id}/chunks/{chunk_id}")
async def update_document_chunk(
    doc_id: int,
    chunk_id: str,
    request: UpdateChunkRequest,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    result = await db.execute(
        _doc_write_filter(
            select(Document).where(Document.id == doc_id), current_user
        )
    )
    doc = result.scalar_one_or_none()
    if not doc:
        raise HTTPException(404, "Document not found")

    content = request.content
    llm_corrected = False
    if _rcfg.llm_correction_enabled:
        content = await llm_correct_text(content)
        llm_corrected = True

    # Update the chunk
    success = await asyncio.to_thread(
        update_chunk_content, DOC_TABLE, chunk_id, content
    )

    if not success:
        raise HTTPException(404, "Chunk not found")

    return {"message": "Chunk updated successfully", "llm_corrected": llm_corrected, "content": content}


@router.post("/{doc_id}/reindex")
async def reindex_document_route(     # ← renamed to avoid shadowing celery import
    doc_id: int,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    result = await db.execute(
        _doc_write_filter(
            select(Document).where(Document.id == doc_id), current_user
        )
    )
    doc = result.scalar_one_or_none()
    if not doc:
        raise HTTPException(404, "Document not found")

    doc.is_indexed = False
    doc.index_status = "pending"
    doc.index_error = None
    await db.commit()

    celery_reindex_document.delay(
        document_id=doc.id,
        file_path=doc.file_path,
        filename=doc.original_filename,
        owner_id=current_user.id,
        division_id=doc.division_id,
        category_id=doc.category_id,
        subcategory_id=doc.subcategory_id,
        tags=doc.tags or [],
    )

    return {"message": "Reindexing queued", "document_id": doc_id}


@router.delete("/{doc_id}", status_code=204)
async def delete_document_route(      # ← renamed to avoid shadowing celery import
    doc_id: int,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    result = await db.execute(
        _doc_write_filter(
            select(Document).where(Document.id == doc_id), current_user
        )
    )
    doc = result.scalar_one_or_none()
    if not doc:
        raise HTTPException(404, "Document not found")

    # Remove vectors from pgvector — done directly in backend (fast, no GPU needed)
    await delete_document_from_index(doc_id)

    # Remove file from disk
    if os.path.exists(doc.file_path):
        os.remove(doc.file_path)

    await db.delete(doc)
    await db.commit()