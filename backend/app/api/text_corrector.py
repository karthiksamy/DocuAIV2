import os
import mimetypes
from typing import List, Optional
from datetime import datetime

from fastapi import APIRouter, Depends, HTTPException, UploadFile, File, Query
from fastapi.responses import FileResponse
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select
from pydantic import BaseModel

from app.core.database import get_db
from app.core.security import get_current_user
from app.core.config import settings
from app.models.user import User
from app.models.text_correction import TextCorrectionJob

router = APIRouter()

UPLOAD_DIR = os.path.join(settings.UPLOAD_DIR, "text_corrector_uploads")

ALLOWED_EXTENSIONS = {
    "pdf", "docx", "doc", "odt", "rtf",
    "txt", "md", "csv",
    "png", "jpg", "jpeg", "tiff", "bmp", "webp",
}

MAX_SIZE_MB = 50


# ── Response schemas ──────────────────────────────────────────────────────────

class JobResponse(BaseModel):
    id: int
    original_filename: str
    file_type: Optional[str]
    file_size: Optional[int]
    page_count: Optional[int]
    status: str
    error_message: Optional[str]
    llm_correction_applied: bool
    has_pdf: bool
    has_docx: bool
    has_txt: bool
    created_at: datetime
    updated_at: Optional[datetime]

    class Config:
        from_attributes = True


def _job_to_response(job: TextCorrectionJob) -> JobResponse:
    return JobResponse(
        id=job.id,
        original_filename=job.original_filename,
        file_type=job.file_type,
        file_size=job.file_size,
        page_count=job.page_count,
        status=job.status,
        error_message=job.error_message,
        llm_correction_applied=job.llm_correction_applied,
        has_pdf=bool(job.output_pdf_path and os.path.exists(job.output_pdf_path)),
        has_docx=bool(job.output_docx_path and os.path.exists(job.output_docx_path)),
        has_txt=bool(job.output_txt_path and os.path.exists(job.output_txt_path)),
        created_at=job.created_at,
        updated_at=job.updated_at,
    )


# ── Upload ────────────────────────────────────────────────────────────────────

@router.post("/upload", response_model=JobResponse, status_code=201)
async def upload_file(
    file: UploadFile = File(...),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    ext = (file.filename or "").rsplit(".", 1)[-1].lower()
    if ext not in ALLOWED_EXTENSIONS:
        raise HTTPException(
            400,
            f"Unsupported file type '.{ext}'. Allowed: {', '.join(sorted(ALLOWED_EXTENSIONS))}"
        )

    content = await file.read()
    size = len(content)
    if size > MAX_SIZE_MB * 1024 * 1024:
        raise HTTPException(400, f"File exceeds {MAX_SIZE_MB} MB limit")
    if size == 0:
        raise HTTPException(400, "Uploaded file is empty")

    os.makedirs(UPLOAD_DIR, exist_ok=True)
    import uuid
    saved_name = f"{uuid.uuid4().hex}.{ext}"
    saved_path = os.path.join(UPLOAD_DIR, saved_name)
    with open(saved_path, "wb") as f:
        f.write(content)

    # Determine file_type bucket
    if ext == "pdf":
        file_type = "pdf"
    elif ext in {"docx", "doc", "odt", "rtf"}:
        file_type = "docx"
    elif ext in {"txt", "md", "csv"}:
        file_type = "txt"
    else:
        file_type = "image"

    job = TextCorrectionJob(
        owner_id=current_user.id,
        original_filename=file.filename or saved_name,
        original_file_path=saved_path,
        file_type=file_type,
        file_size=size,
        status="pending",
    )
    db.add(job)
    await db.commit()
    await db.refresh(job)

    # Queue the Celery task
    from app.worker import process_text_correction
    process_text_correction.delay(job.id, saved_path, file_type, file.filename or saved_name)

    return _job_to_response(job)


# ── List jobs ─────────────────────────────────────────────────────────────────

@router.get("/", response_model=List[JobResponse])
async def list_jobs(
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
    skip: int = Query(0, ge=0),
    limit: int = Query(50, ge=1, le=200),
):
    result = await db.execute(
        select(TextCorrectionJob)
        .where(TextCorrectionJob.owner_id == current_user.id)
        .order_by(TextCorrectionJob.created_at.desc())
        .offset(skip)
        .limit(limit)
    )
    return [_job_to_response(j) for j in result.scalars().all()]


# ── Get single job ────────────────────────────────────────────────────────────

@router.get("/{job_id}", response_model=JobResponse)
async def get_job(
    job_id: int,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    job = await _get_owned_job(job_id, current_user.id, db)
    return _job_to_response(job)


# ── Download output file ──────────────────────────────────────────────────────

@router.get("/{job_id}/download")
async def download_output(
    job_id: int,
    format: str = Query(..., pattern="^(pdf|docx|txt)$"),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    job = await _get_owned_job(job_id, current_user.id, db)
    if job.status != "completed":
        raise HTTPException(400, "Job is not completed yet")

    path_map = {
        "pdf":  job.output_pdf_path,
        "docx": job.output_docx_path,
        "txt":  job.output_txt_path,
    }
    file_path = path_map.get(format)
    if not file_path or not os.path.exists(file_path):
        raise HTTPException(404, f"{format.upper()} output not available")

    base = os.path.splitext(job.original_filename)[0]
    download_name = f"{base}_corrected.{format}"
    mime = {
        "pdf":  "application/pdf",
        "docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "txt":  "text/plain; charset=utf-8",
    }[format]

    return FileResponse(
        path=file_path,
        media_type=mime,
        filename=download_name,
        headers={"Content-Disposition": f'attachment; filename="{download_name}"'},
    )


# ── Delete job ────────────────────────────────────────────────────────────────

@router.delete("/{job_id}", status_code=204)
async def delete_job(
    job_id: int,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    job = await _get_owned_job(job_id, current_user.id, db)

    # Remove all files from disk
    for path in (
        job.original_file_path,
        job.output_pdf_path,
        job.output_docx_path,
        job.output_txt_path,
    ):
        if path and os.path.exists(path):
            try:
                os.remove(path)
            except OSError:
                pass

    await db.delete(job)
    await db.commit()


# ── Helper ────────────────────────────────────────────────────────────────────

async def _get_owned_job(
    job_id: int, owner_id: int, db: AsyncSession
) -> TextCorrectionJob:
    result = await db.execute(
        select(TextCorrectionJob).where(
            TextCorrectionJob.id == job_id,
            TextCorrectionJob.owner_id == owner_id,
        )
    )
    job = result.scalar_one_or_none()
    if not job:
        raise HTTPException(404, "Job not found")
    return job
