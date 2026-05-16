import os
import uuid
from datetime import datetime, timezone
from fastapi import APIRouter, Depends, HTTPException, UploadFile, File
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select
from pydantic import BaseModel, EmailStr
from typing import Optional

from app.core.database import get_db
from app.core.security import get_current_admin, get_current_user
from app.core.config import settings as app_config
from app.core.runtime_config import runtime_cfg
from app.models.settings import AppSettings
from app.models.user import User
from app.worker import reindex_all_documents

router = APIRouter()

LOGO_DIR = os.path.join(app_config.UPLOAD_DIR, "branding")
ALLOWED_IMAGE_EXTS = {".png", ".jpg", ".jpeg", ".svg", ".webp", ".ico"}


VALID_STRATEGIES = {"fixed", "recursive", "sentence"}
VALID_OCR_ENGINES = {
    "easyocr", "tesseract", "trocr", "surya", "got_ocr",
    "doctr", "docling", "qwen_vl", "mistral",
}


class PublicSettingsResponse(BaseModel):
    """Only branding fields — safe to expose before login."""
    app_name: str
    tagline: Optional[str]
    logo_url: Optional[str]
    favicon_url: Optional[str]
    primary_color: str
    support_email: Optional[str]

    class Config:
        from_attributes = True


class AppSettingsResponse(BaseModel):
    app_name: str
    tagline: Optional[str]
    logo_url: Optional[str]
    favicon_url: Optional[str]
    primary_color: str
    support_email: Optional[str]
    password_expiry_days: int
    default_model: str
    embedding_model: str
    chunk_size: int
    chunk_overlap: int
    embed_dim: int
    chunking_strategy: str = "recursive"
    ocr_engine: str = "easyocr"
    llm_context_size: int = 8192
    system_prompt: Optional[str] = None
    llm_correction_enabled: bool = False
    # vLLM backend selection
    chat_backend: str = "ollama"
    embedding_backend: str = "ollama"
    correction_backend: str = "ollama"
    vllm_host: Optional[str] = None
    vllm_chat_model: Optional[str] = None
    vllm_embedding_model: Optional[str] = None
    anythingllm_host: Optional[str] = None
    anythingllm_api_key: Optional[str] = None
    anythingllm_chat_model: Optional[str] = None
    anythingllm_embedding_model: Optional[str] = None
    # LocalAI
    localai_host: Optional[str] = None
    localai_api_key: Optional[str] = None
    localai_chat_model: Optional[str] = None
    localai_embedding_model: Optional[str] = None
    # LM Studio
    lmstudio_host: Optional[str] = None
    lmstudio_api_key: Optional[str] = None
    lmstudio_chat_model: Optional[str] = None
    lmstudio_embedding_model: Optional[str] = None
    # llama.cpp
    llamacpp_host: Optional[str] = None
    llamacpp_chat_model: Optional[str] = None
    llamacpp_embedding_model: Optional[str] = None
    reranker_model: Optional[str] = None
    # Text Corrector dedicated backend
    text_correction_enabled: bool = False
    text_correction_backend: str = "ollama"
    text_correction_model: Optional[str] = None
    text_correction_host: Optional[str] = None
    text_correction_api_key: Optional[str] = None
    # Feature access per role
    letter_assist_for_user: bool = True
    letter_assist_for_viewer: bool = True
    doc_gen_for_user: bool = True
    doc_gen_for_viewer: bool = True

    class Config:
        from_attributes = True


class UpdateSettingsRequest(BaseModel):
    app_name: Optional[str] = None
    tagline: Optional[str] = None
    primary_color: Optional[str] = None
    support_email: Optional[EmailStr] = None
    password_expiry_days: Optional[int] = None
    default_model: Optional[str] = None
    embedding_model: Optional[str] = None
    embed_context_length: Optional[int] = None
    reranker_context_length: Optional[int] = None
    chunk_size: Optional[int] = None
    chunk_overlap: Optional[int] = None
    chunking_strategy: Optional[str] = None
    ocr_engine: Optional[str] = None
    llm_context_size: Optional[int] = None
    system_prompt: Optional[str] = None
    llm_correction_enabled: Optional[bool] = None
    # vLLM backend selection
    chat_backend: Optional[str] = None
    embedding_backend: Optional[str] = None
    correction_backend: Optional[str] = None
    vllm_host: Optional[str] = None
    vllm_chat_model: Optional[str] = None
    vllm_embedding_model: Optional[str] = None
    anythingllm_host: Optional[str] = None
    anythingllm_api_key: Optional[str] = None
    anythingllm_chat_model: Optional[str] = None
    anythingllm_embedding_model: Optional[str] = None
    # LocalAI
    localai_host: Optional[str] = None
    localai_api_key: Optional[str] = None
    localai_chat_model: Optional[str] = None
    localai_embedding_model: Optional[str] = None
    # LM Studio
    lmstudio_host: Optional[str] = None
    lmstudio_api_key: Optional[str] = None
    lmstudio_chat_model: Optional[str] = None
    lmstudio_embedding_model: Optional[str] = None
    # llama.cpp
    llamacpp_host: Optional[str] = None
    llamacpp_chat_model: Optional[str] = None
    llamacpp_embedding_model: Optional[str] = None
    reranker_model: Optional[str] = None
    # Text Corrector dedicated backend
    text_correction_enabled: Optional[bool] = None
    text_correction_backend: Optional[str] = None
    text_correction_model: Optional[str] = None
    text_correction_host: Optional[str] = None
    text_correction_api_key: Optional[str] = None
    # Feature access per role
    letter_assist_for_user: Optional[bool] = None
    letter_assist_for_viewer: Optional[bool] = None
    doc_gen_for_user: Optional[bool] = None
    doc_gen_for_viewer: Optional[bool] = None


async def _get_or_create_settings(db: AsyncSession) -> AppSettings:
    result = await db.execute(select(AppSettings).where(AppSettings.id == 1))
    s = result.scalar_one_or_none()
    if not s:
        s = AppSettings(id=1)
        db.add(s)
        await db.commit()
        await db.refresh(s)
    return s


def _format_settings_response(s: AppSettings) -> dict:
    return {
        "app_name": s.app_name,
        "tagline": s.tagline,
        "logo_url": s.logo_url,
        "favicon_url": s.favicon_url,
        "primary_color": s.primary_color,
        "support_email": s.support_email,
        "password_expiry_days": s.password_expiry_days,
        "default_model": runtime_cfg.default_model,
        "embedding_model": runtime_cfg.embedding_model,
        "chunk_size": runtime_cfg.chunk_size,
        "chunk_overlap": runtime_cfg.chunk_overlap,
        "embed_dim": runtime_cfg.embed_dim,
        "embed_context_length": runtime_cfg.embed_context_length,
        "reranker_context_length": runtime_cfg.reranker_context_length,
        "chunking_strategy": runtime_cfg.chunking_strategy,
        "ocr_engine": runtime_cfg.ocr_engine,
        "llm_context_size": runtime_cfg.llm_context_size,
        "system_prompt":          runtime_cfg.system_prompt,
        "llm_correction_enabled": runtime_cfg.llm_correction_enabled,
        "chat_backend":           runtime_cfg.chat_backend,
        "embedding_backend":      runtime_cfg.embedding_backend,
        "correction_backend":     runtime_cfg.correction_backend,
        "vllm_host":              s.vllm_host,
        "vllm_chat_model":        runtime_cfg.vllm_chat_model or None,
        "vllm_embedding_model":   runtime_cfg.vllm_embedding_model or None,
        "anythingllm_host":       s.anythingllm_host,
        "anythingllm_api_key":    s.anythingllm_api_key,
        "anythingllm_chat_model": s.anythingllm_chat_model,
        "anythingllm_embedding_model": s.anythingllm_embedding_model,
        "localai_host":           s.localai_host,
        "localai_api_key":        s.localai_api_key,
        "localai_chat_model":     s.localai_chat_model,
        "localai_embedding_model": s.localai_embedding_model,
        "lmstudio_host":          s.lmstudio_host,
        "lmstudio_api_key":       s.lmstudio_api_key,
        "lmstudio_chat_model":    s.lmstudio_chat_model,
        "lmstudio_embedding_model": s.lmstudio_embedding_model,
        "llamacpp_host":          s.llamacpp_host,
        "llamacpp_chat_model":    s.llamacpp_chat_model,
        "llamacpp_embedding_model": s.llamacpp_embedding_model,
        "reranker_model":             runtime_cfg.reranker_model,
        "text_correction_enabled":    runtime_cfg.text_correction_enabled,
        "text_correction_backend":    runtime_cfg.text_correction_backend,
        "text_correction_model":      runtime_cfg.text_correction_model or None,
        "text_correction_host":       runtime_cfg.text_correction_host or None,
        "text_correction_api_key":    s.text_correction_api_key,
        # Feature access per role
        "letter_assist_for_user":     s.letter_assist_for_user   if s.letter_assist_for_user   is not None else True,
        "letter_assist_for_viewer":   s.letter_assist_for_viewer if s.letter_assist_for_viewer is not None else True,
        "doc_gen_for_user":           s.doc_gen_for_user         if s.doc_gen_for_user         is not None else True,
        "doc_gen_for_viewer":         s.doc_gen_for_viewer       if s.doc_gen_for_viewer       is not None else True,
    }


@router.get("/public", response_model=PublicSettingsResponse)
async def get_public_settings(db: AsyncSession = Depends(get_db)):
    """Branding-only settings — no auth required, safe for the login page."""
    s = await _get_or_create_settings(db)
    return {
        "app_name": s.app_name,
        "tagline": s.tagline,
        "logo_url": s.logo_url,
        "favicon_url": s.favicon_url,
        "primary_color": s.primary_color,
        "support_email": s.support_email,
    }


@router.get("", response_model=AppSettingsResponse)
async def get_settings(
    db: AsyncSession = Depends(get_db),
    _: User = Depends(get_current_user),
):
    s = await _get_or_create_settings(db)
    return _format_settings_response(s)


@router.put("", response_model=AppSettingsResponse)
async def update_settings(
    data: UpdateSettingsRequest,
    db: AsyncSession = Depends(get_db),
    _: User = Depends(get_current_admin),
):
    s = await _get_or_create_settings(db)

    if data.app_name is not None:
        if not data.app_name.strip():
            raise HTTPException(400, "App name cannot be empty")
        s.app_name = data.app_name.strip()
    if data.tagline is not None:
        s.tagline = data.tagline.strip() or None
    if data.primary_color is not None:
        if not data.primary_color.startswith("#") or len(data.primary_color) not in (4, 7):
            raise HTTPException(400, "primary_color must be a valid hex color (e.g. #7C6AF5)")
        s.primary_color = data.primary_color
    if data.support_email is not None:
        s.support_email = str(data.support_email) if data.support_email else None
    if data.password_expiry_days is not None:
        if data.password_expiry_days < 0:
            raise HTTPException(400, "password_expiry_days must be 0 (disabled) or a positive number")
        s.password_expiry_days = data.password_expiry_days

    if data.default_model is not None:
        new_default = data.default_model.strip() or None
        if new_default != (s.default_model or app_config.DEFAULT_MODEL):
            s.default_model = new_default
        elif new_default is None:
            s.default_model = None

    if data.embedding_model is not None:
        from app.services.ai_service import get_embed_context_length
        new_embedding = data.embedding_model.strip() or None
        if new_embedding != (s.embedding_model or app_config.EMBEDDING_MODEL):
            s.embedding_model = new_embedding
            s.embed_dim = runtime_cfg.dim_for_model(new_embedding or app_config.EMBEDDING_MODEL)
            s.embed_context_length = get_embed_context_length(new_embedding or app_config.EMBEDDING_MODEL)
        elif new_embedding is None:
            s.embedding_model = None
            s.embed_dim = runtime_cfg.dim_for_model(app_config.EMBEDDING_MODEL)
            s.embed_context_length = get_embed_context_length(app_config.EMBEDDING_MODEL)

    # Allow admin to override context lengths manually (takes precedence over auto-populate)
    if data.embed_context_length is not None:
        if data.embed_context_length < 64 or data.embed_context_length > 131072:
            raise HTTPException(400, "embed_context_length must be between 64 and 131072")
        s.embed_context_length = data.embed_context_length
    if data.reranker_context_length is not None:
        if data.reranker_context_length < 64 or data.reranker_context_length > 131072:
            raise HTTPException(400, "reranker_context_length must be between 64 and 131072")
        s.reranker_context_length = data.reranker_context_length

    if data.chunk_size is not None:
        if data.chunk_size < 64 or data.chunk_size > 8000:
            raise HTTPException(400, "chunk_size must be between 64 and 8000")
        s.chunk_size = data.chunk_size

    # Always enforce embedding model context limit if either embedding_model or chunk_size changed
    if data.chunk_size is not None or data.embedding_model is not None or data.embed_context_length is not None:
        embed_ctx = s.embed_context_length or runtime_cfg.embed_context_length
        current_chunk_size = s.chunk_size or runtime_cfg.chunk_size
        if current_chunk_size > embed_ctx:
            embed_model = s.embedding_model or app_config.EMBEDDING_MODEL
            raise HTTPException(
                400,
                f"chunk_size ({current_chunk_size}) exceeds the embedding model's context window "
                f"({embed_ctx} tokens for {embed_model}). Use a value ≤ {embed_ctx}."
            )
    if data.chunk_overlap is not None:
        if data.chunk_overlap < 0 or data.chunk_overlap > 2000:
            raise HTTPException(400, "chunk_overlap must be between 0 and 2000")
        s.chunk_overlap = data.chunk_overlap
    if data.chunking_strategy is not None:
        if data.chunking_strategy not in VALID_STRATEGIES:
            raise HTTPException(400, f"chunking_strategy must be one of: {', '.join(VALID_STRATEGIES)}")
        s.chunking_strategy = data.chunking_strategy
    if data.ocr_engine is not None:
        if data.ocr_engine not in VALID_OCR_ENGINES:
            raise HTTPException(400, f"ocr_engine must be one of: {', '.join(sorted(VALID_OCR_ENGINES))}")
        s.ocr_engine = data.ocr_engine
    if data.llm_context_size is not None:
        if data.llm_context_size < 512 or data.llm_context_size > 131072:
            raise HTTPException(400, "llm_context_size must be between 512 and 131072")
        s.llm_context_size = data.llm_context_size
    if data.system_prompt is not None:
        s.system_prompt = data.system_prompt.strip() or None
    if data.llm_correction_enabled is not None:
        s.llm_correction_enabled = data.llm_correction_enabled

    VALID_BACKENDS = {"ollama", "vllm", "anythingllm", "localai", "lmstudio", "llamacpp"}
    _backend_names = "ollama, vllm, anythingllm, localai, lmstudio or llamacpp"
    if data.chat_backend is not None:
        if data.chat_backend not in VALID_BACKENDS:
            raise HTTPException(400, f"chat_backend must be one of: {_backend_names}")
        s.chat_backend = data.chat_backend
    if data.embedding_backend is not None:
        if data.embedding_backend not in VALID_BACKENDS:
            raise HTTPException(400, f"embedding_backend must be one of: {_backend_names}")
        s.embedding_backend = data.embedding_backend
    if data.correction_backend is not None:
        if data.correction_backend not in VALID_BACKENDS:
            raise HTTPException(400, f"correction_backend must be one of: {_backend_names}")
        s.correction_backend = data.correction_backend
    if data.vllm_host is not None:
        s.vllm_host = data.vllm_host.strip() or None
    if data.vllm_chat_model is not None:
        s.vllm_chat_model = data.vllm_chat_model.strip() or None
    if data.vllm_embedding_model is not None:
        s.vllm_embedding_model = data.vllm_embedding_model.strip() or None
        
    if data.anythingllm_host is not None:
        s.anythingllm_host = data.anythingllm_host.strip() or None
    if data.anythingllm_api_key is not None:
        s.anythingllm_api_key = data.anythingllm_api_key.strip() or None
    if data.anythingllm_chat_model is not None:
        s.anythingllm_chat_model = data.anythingllm_chat_model.strip() or None
    if data.anythingllm_embedding_model is not None:
        s.anythingllm_embedding_model = data.anythingllm_embedding_model.strip() or None

    if data.localai_host is not None:
        s.localai_host = data.localai_host.strip() or None
    if data.localai_api_key is not None:
        s.localai_api_key = data.localai_api_key.strip() or None
    if data.localai_chat_model is not None:
        s.localai_chat_model = data.localai_chat_model.strip() or None
    if data.localai_embedding_model is not None:
        s.localai_embedding_model = data.localai_embedding_model.strip() or None

    if data.lmstudio_host is not None:
        s.lmstudio_host = data.lmstudio_host.strip() or None
    if data.lmstudio_api_key is not None:
        s.lmstudio_api_key = data.lmstudio_api_key.strip() or None
    if data.lmstudio_chat_model is not None:
        s.lmstudio_chat_model = data.lmstudio_chat_model.strip() or None
    if data.lmstudio_embedding_model is not None:
        s.lmstudio_embedding_model = data.lmstudio_embedding_model.strip() or None

    if data.llamacpp_host is not None:
        s.llamacpp_host = data.llamacpp_host.strip() or None
    if data.llamacpp_chat_model is not None:
        s.llamacpp_chat_model = data.llamacpp_chat_model.strip() or None
    if data.llamacpp_embedding_model is not None:
        s.llamacpp_embedding_model = data.llamacpp_embedding_model.strip() or None

    reranker_changed = False
    if data.reranker_model is not None:
        new_reranker = data.reranker_model.strip() or None
        s.reranker_model = new_reranker
        from app.services.ai_service import get_reranker_context_length
        s.reranker_context_length = get_reranker_context_length(new_reranker) if new_reranker else None
        reranker_changed = True

    # Text Corrector backend
    if data.text_correction_enabled is not None:
        s.text_correction_enabled = data.text_correction_enabled
    if data.text_correction_backend is not None:
        if data.text_correction_backend not in VALID_BACKENDS:
            raise HTTPException(400, f"text_correction_backend must be one of: {_backend_names}")
        s.text_correction_backend = data.text_correction_backend
    if data.text_correction_model is not None:
        s.text_correction_model = data.text_correction_model.strip() or None
    if data.text_correction_host is not None:
        s.text_correction_host = data.text_correction_host.strip() or None
    if data.text_correction_api_key is not None:
        s.text_correction_api_key = data.text_correction_api_key.strip() or None

    # Feature access per role
    if data.letter_assist_for_user is not None:
        s.letter_assist_for_user = data.letter_assist_for_user
    if data.letter_assist_for_viewer is not None:
        s.letter_assist_for_viewer = data.letter_assist_for_viewer
    if data.doc_gen_for_user is not None:
        s.doc_gen_for_user = data.doc_gen_for_user
    if data.doc_gen_for_viewer is not None:
        s.doc_gen_for_viewer = data.doc_gen_for_viewer

    s.updated_at = datetime.now(timezone.utc)
    await db.commit()
    await db.refresh(s)

    runtime_cfg.invalidate()
    if reranker_changed:
        from app.services.pdf_service import reset_reranker
        reset_reranker()

    needs_reindex = (
        data.default_model is not None or
        data.embedding_model is not None or
        data.chunk_size is not None or
        data.chunk_overlap is not None
    )
    if needs_reindex:
        reindex_all_documents.delay(
            new_embedding_model=(s.embedding_model or app_config.EMBEDDING_MODEL) if data.embedding_model is not None else None,
            new_embed_dim=s.embed_dim if data.embedding_model is not None else None,
            new_chunk_size=s.chunk_size if (data.default_model is not None or data.chunk_size is not None or data.chunk_overlap is not None) else None,
            new_chunk_overlap=s.chunk_overlap if (data.default_model is not None or data.chunk_size is not None or data.chunk_overlap is not None) else None,
        )

    return _format_settings_response(s)


@router.post("/logo", response_model=AppSettingsResponse)
async def upload_logo(
    file: UploadFile = File(...),
    db: AsyncSession = Depends(get_db),
    _: User = Depends(get_current_admin),
):
    ext = os.path.splitext(file.filename or "")[1].lower()
    if ext not in ALLOWED_IMAGE_EXTS:
        raise HTTPException(400, f"Unsupported image type. Allowed: {', '.join(ALLOWED_IMAGE_EXTS)}")

    content = await file.read()
    if len(content) > 2 * 1024 * 1024:
        raise HTTPException(400, "Logo must be under 2 MB")

    os.makedirs(LOGO_DIR, exist_ok=True)
    fname = f"logo_{uuid.uuid4().hex}{ext}"
    fpath = os.path.join(LOGO_DIR, fname)
    with open(fpath, "wb") as f:
        f.write(content)

    s = await _get_or_create_settings(db)
    s.logo_url = f"/uploads/branding/{fname}"
    s.updated_at = datetime.now(timezone.utc)
    await db.commit()
    await db.refresh(s)
    return _format_settings_response(s)


@router.post("/favicon", response_model=AppSettingsResponse)
async def upload_favicon(
    file: UploadFile = File(...),
    db: AsyncSession = Depends(get_db),
    _: User = Depends(get_current_admin),
):
    ext = os.path.splitext(file.filename or "")[1].lower()
    if ext not in ALLOWED_IMAGE_EXTS:
        raise HTTPException(400, f"Unsupported image type. Allowed: {', '.join(ALLOWED_IMAGE_EXTS)}")

    content = await file.read()
    if len(content) > 1 * 1024 * 1024:
        raise HTTPException(400, "Favicon must be under 1 MB")

    os.makedirs(LOGO_DIR, exist_ok=True)
    fname = f"favicon_{uuid.uuid4().hex}{ext}"
    fpath = os.path.join(LOGO_DIR, fname)
    with open(fpath, "wb") as f:
        f.write(content)

    s = await _get_or_create_settings(db)
    s.favicon_url = f"/uploads/branding/{fname}"
    s.updated_at = datetime.now(timezone.utc)
    await db.commit()
    await db.refresh(s)
    return _format_settings_response(s)
