import os
import uuid
import asyncio
from datetime import datetime, timezone
from fastapi import APIRouter, Depends, HTTPException, Query, UploadFile, File
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select
from pydantic import BaseModel, EmailStr
from typing import Optional

from app.core.database import get_db
from app.core.security import get_current_admin, get_current_user
from app.core.config import settings as app_config
from app.core.runtime_config import runtime_cfg
from app.services import llamacpp_models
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
    embed_context_length: Optional[int] = None
    reranker_context_length: Optional[int] = None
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
    # Ollama connection
    ollama_host: Optional[str] = None
    ollama_embed_host: Optional[str] = None
    # HuggingFace token (masked in response)
    hf_token_set: bool = False
    # Upload
    max_upload_size_mb: int = 100
    # Vision / OCR
    vision_ocr_engine: Optional[str] = None
    qwen_vl_model: Optional[str] = None
    mistral_api_key_set: bool = False
    mistral_ocr_model: Optional[str] = None
    mistral_vision_model: Optional[str] = None
    # OCR microservice URLs
    easyocr_service_url: Optional[str] = None
    tesseract_service_url: Optional[str] = None
    surya_service_url: Optional[str] = None
    doctr_service_url: Optional[str] = None
    mineru_service_url: Optional[str] = None
    docling_service_url: Optional[str] = None
    pandoc_service_url: Optional[str] = None

    reindex_queued: bool = False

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
    # Ollama connection
    ollama_host: Optional[str] = None
    ollama_embed_host: Optional[str] = None
    # HuggingFace token
    hf_token: Optional[str] = None
    # Upload
    max_upload_size_mb: Optional[int] = None
    # Vision / OCR
    vision_ocr_engine: Optional[str] = None
    qwen_vl_model: Optional[str] = None
    mistral_api_key: Optional[str] = None
    mistral_ocr_model: Optional[str] = None
    mistral_vision_model: Optional[str] = None
    # OCR microservice URLs
    easyocr_service_url: Optional[str] = None
    tesseract_service_url: Optional[str] = None
    surya_service_url: Optional[str] = None
    doctr_service_url: Optional[str] = None
    mineru_service_url: Optional[str] = None
    docling_service_url: Optional[str] = None
    pandoc_service_url: Optional[str] = None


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
        # Ollama connection
        "ollama_host":            runtime_cfg.ollama_host,
        "ollama_embed_host":      runtime_cfg.ollama_embed_host or None,
        # HuggingFace (don't return token value, just whether it's set)
        "hf_token_set":           bool(runtime_cfg.hf_token),
        # Upload
        "max_upload_size_mb":     runtime_cfg.max_upload_size_mb,
        # Vision / OCR
        "vision_ocr_engine":      runtime_cfg.vision_ocr_engine,
        "qwen_vl_model":          runtime_cfg.qwen_vl_model or None,
        "mistral_api_key_set":    bool(runtime_cfg.mistral_api_key),
        "mistral_ocr_model":      runtime_cfg.mistral_ocr_model or None,
        "mistral_vision_model":   runtime_cfg.mistral_vision_model or None,
        # OCR microservice URLs
        "easyocr_service_url":    runtime_cfg.easyocr_service_url or None,
        "tesseract_service_url":  runtime_cfg.tesseract_service_url or None,
        "surya_service_url":      runtime_cfg.surya_service_url or None,
        "doctr_service_url":      runtime_cfg.doctr_service_url or None,
        "mineru_service_url":     runtime_cfg.mineru_service_url or None,
        "docling_service_url":    runtime_cfg.docling_service_url or None,
        "pandoc_service_url":     runtime_cfg.pandoc_service_url or None,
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

    # Snapshot values that affect reindex BEFORE applying any changes.
    # We compare post-update to decide whether reindex is actually needed.
    _pre_embedding   = s.embedding_model or app_config.EMBEDDING_MODEL
    _pre_llamacpp    = s.llamacpp_embedding_model if s.embedding_backend == "llamacpp" else None
    _pre_chunk_size  = s.chunk_size
    _pre_chunk_overlap = s.chunk_overlap
    _pre_strategy    = s.chunking_strategy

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
        import asyncio as _asyncio
        from app.services.ai_service import get_embed_context_length
        from app.services.embedding import probe_embed_dim

        def _resolve_dim(model: str) -> int:
            """Probe server for dim; fall back to lookup; reject > 2000 (chat model guard)."""
            try:
                dim = probe_embed_dim(model)
                # If probe returns > 2000 the server is probably running a chat model,
                # not the intended embedding model. Fall back to the lookup table.
                if dim > 2000:
                    dim = runtime_cfg.dim_for_model(model)
            except Exception:
                dim = runtime_cfg.dim_for_model(model)
            return dim

        new_embedding = data.embedding_model.strip() or None
        if new_embedding != (s.embedding_model or app_config.EMBEDDING_MODEL):
            s.embedding_model = new_embedding
            effective_model = new_embedding or app_config.EMBEDDING_MODEL
            try:
                s.embed_dim = await _asyncio.wait_for(
                    _asyncio.to_thread(_resolve_dim, effective_model),
                    timeout=10,
                )
            except Exception:
                s.embed_dim = runtime_cfg.dim_for_model(effective_model)
            s.embed_context_length = get_embed_context_length(effective_model)
        elif new_embedding is None:
            s.embedding_model = None
            effective_model = app_config.EMBEDDING_MODEL
            try:
                s.embed_dim = await _asyncio.wait_for(
                    _asyncio.to_thread(_resolve_dim, effective_model),
                    timeout=10,
                )
            except Exception:
                s.embed_dim = runtime_cfg.dim_for_model(effective_model)
            s.embed_context_length = get_embed_context_length(effective_model)

    reranker_length_changed = False
    # Allow admin to override context lengths manually (takes precedence over auto-populate)
    if data.embed_context_length is not None:
        if data.embed_context_length < 64 or data.embed_context_length > 131072:
            raise HTTPException(400, "embed_context_length must be between 64 and 131072")
        s.embed_context_length = data.embed_context_length
    if data.reranker_context_length is not None:
        if data.reranker_context_length < 64 or data.reranker_context_length > 131072:
            raise HTTPException(400, "reranker_context_length must be between 64 and 131072")
        reranker_length_changed = s.reranker_context_length != data.reranker_context_length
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
    if data.chunk_size is not None or data.chunk_overlap is not None:
        _size, _overlap = s.chunk_size or 1000, 200 if s.chunk_overlap is None else s.chunk_overlap
        if _overlap >= _size:
            raise HTTPException(400, f"chunk_overlap ({_overlap}) must be smaller than chunk_size ({_size})")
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

    reranker_changed = reranker_length_changed
    if data.reranker_model is not None:
        new_reranker = data.reranker_model.strip() or None
        if new_reranker != s.reranker_model:
            s.reranker_model = new_reranker
            if data.reranker_context_length is None:    # a length sent along with it wins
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

    # Ollama connection
    if data.ollama_host is not None:
        s.ollama_host = data.ollama_host.strip() or None
    if data.ollama_embed_host is not None:
        s.ollama_embed_host = data.ollama_embed_host.strip() or None

    # HuggingFace token
    if data.hf_token is not None:
        s.hf_token = data.hf_token.strip() or None

    # Upload limits
    if data.max_upload_size_mb is not None:
        if data.max_upload_size_mb < 1 or data.max_upload_size_mb > 10240:
            raise HTTPException(400, "max_upload_size_mb must be between 1 and 10240")
        s.max_upload_size_mb = data.max_upload_size_mb

    # Vision / OCR
    VALID_VISION_ENGINES = {"docling", "qwen_vl", "mistral", "surya", "easyocr", "tesseract", "doctr"}
    if data.vision_ocr_engine is not None:
        if data.vision_ocr_engine not in VALID_VISION_ENGINES:
            raise HTTPException(400, f"vision_ocr_engine must be one of: {', '.join(sorted(VALID_VISION_ENGINES))}")
        s.vision_ocr_engine = data.vision_ocr_engine
    if data.qwen_vl_model is not None:
        s.qwen_vl_model = data.qwen_vl_model.strip() or None
    if data.mistral_api_key is not None:
        s.mistral_api_key = data.mistral_api_key.strip() or None
    if data.mistral_ocr_model is not None:
        s.mistral_ocr_model = data.mistral_ocr_model.strip() or None
    if data.mistral_vision_model is not None:
        s.mistral_vision_model = data.mistral_vision_model.strip() or None

    # OCR microservice URLs
    if data.easyocr_service_url is not None:
        s.easyocr_service_url = data.easyocr_service_url.strip() or None
    if data.tesseract_service_url is not None:
        s.tesseract_service_url = data.tesseract_service_url.strip() or None
    if data.surya_service_url is not None:
        s.surya_service_url = data.surya_service_url.strip() or None
    if data.doctr_service_url is not None:
        s.doctr_service_url = data.doctr_service_url.strip() or None
    if data.mineru_service_url is not None:
        s.mineru_service_url = data.mineru_service_url.strip() or None
    if data.docling_service_url is not None:
        s.docling_service_url = data.docling_service_url.strip() or None
    if data.pandoc_service_url is not None:
        s.pandoc_service_url = data.pandoc_service_url.strip() or None

    # llama.cpp embeddings: selecting another model (or moving between llama.cpp and
    # Ollama) changes the vectors, so the index must be resized and rebuilt.
    _post_llamacpp = s.llamacpp_embedding_model if s.embedding_backend == "llamacpp" else None
    llamacpp_embed_changed = False
    if _post_llamacpp and _post_llamacpp != _pre_llamacpp:
        spec = llamacpp_models.embed_spec(_post_llamacpp)
        if not spec:
            raise HTTPException(
                400,
                f"'{_post_llamacpp}' is not a supported embedding model. Choose BGE-M3, Nomic Embed, "
                "MxBai Embed, BGE (small/base/large) or all-MiniLM.",
            )
        new_dim, new_ctx = spec
        effective_chunk = s.chunk_size or 1000
        if effective_chunk > new_ctx:
            raise HTTPException(
                400,
                f"chunk_size ({effective_chunk}) is larger than {_post_llamacpp} can read "
                f"({new_ctx} tokens). Lower the chunk size first, or choose BGE-M3.",
            )
        _host = s.llamacpp_host or app_config.LLAMACPP_HOST
        if "svc-llamacpp" in _host and not llamacpp_models.is_installed(_post_llamacpp):
            raise HTTPException(400, f"'{_post_llamacpp}' is not installed yet. Install it under Models → llama.cpp first.")
        s.embed_dim, s.embed_context_length = new_dim, new_ctx
        llamacpp_embed_changed = True
    elif _pre_llamacpp and (s.embedding_backend or "ollama") == "ollama":
        from app.services.ai_service import get_embed_context_length
        _ollama_model = s.embedding_model or app_config.EMBEDDING_MODEL
        s.embed_dim = runtime_cfg.dim_for_model(_ollama_model)
        s.embed_context_length = get_embed_context_length(_ollama_model)
        llamacpp_embed_changed = True

    s.updated_at = datetime.now(timezone.utc)
    await db.commit()
    await db.refresh(s)

    runtime_cfg.invalidate()
    if _post_llamacpp:
        try:
            llamacpp_models.set_active(_post_llamacpp)
        except OSError as e:
            raise HTTPException(500, f"Settings saved, but llama.cpp could not be told to switch model: {e}")
    if reranker_changed:
        from app.services.pdf_service import reset_reranker
        reset_reranker()

    # Only reindex when embedding or chunking settings actually changed value.
    # Presence in the request payload alone is not sufficient — the frontend
    # always sends all model fields together, so comparing to pre-update
    # snapshots is the only reliable way to avoid spurious reindexes.
    _post_embedding    = s.embedding_model or app_config.EMBEDDING_MODEL
    _post_chunk_size   = s.chunk_size
    _post_chunk_overlap = s.chunk_overlap
    _post_strategy     = s.chunking_strategy

    embedding_changed = _post_embedding != _pre_embedding or llamacpp_embed_changed
    chunk_changed = (
        _post_chunk_size   != _pre_chunk_size or
        _post_chunk_overlap != _pre_chunk_overlap or
        _post_strategy     != _pre_strategy
    )
    needs_reindex = embedding_changed or chunk_changed

    reindex_queued = False
    if needs_reindex:
        reindex_queued = True
        reindex_all_documents.delay(
            new_embedding_model=(_post_llamacpp or _post_embedding) if embedding_changed else None,
            new_embed_dim=s.embed_dim if embedding_changed else None,
            new_chunk_size=s.chunk_size if chunk_changed else None,
            new_chunk_overlap=s.chunk_overlap if chunk_changed else None,
        )

    resp = _format_settings_response(s)
    resp["reindex_queued"] = reindex_queued
    return resp


@router.post("/detect-ollama")
async def detect_ollama(
    _: User = Depends(get_current_user),
):
    """
    Probe common Ollama URLs and return which ones respond.
    Used by the setup wizard to auto-fill the Ollama host field.
    """
    import httpx as _httpx
    CANDIDATES = [
        "http://host.docker.internal:11434",
        "http://localhost:11434",
        "http://127.0.0.1:11434",
        "http://ollama:11434",
        "http://svc-ollama:11434",
    ]
    results = []
    for url in CANDIDATES:
        try:
            async with _httpx.AsyncClient(timeout=3) as c:
                r = await c.get(f"{url}/api/tags")
                if r.status_code == 200:
                    models = [m["name"] for m in r.json().get("models", [])]
                    results.append({"url": url, "reachable": True, "models": models})
                    continue
        except Exception:
            pass
        results.append({"url": url, "reachable": False, "models": []})

    reachable = [r for r in results if r["reachable"]]
    return {
        "detected": reachable[0]["url"] if reachable else None,
        "results": results,
    }


# ── Model installation ────────────────────────────────────────────────────────
# In-memory job store (survives the request, lost on backend restart which is fine
# because downloads only take minutes and the file persists on the volume).
_install_jobs: dict[str, dict] = {}

_LLAMACPP_MODELS_PATH = llamacpp_models.MODELS_PATH
_LLAMACPP_DEFAULT_MODEL = "nomic-embed-text-v1.5.Q4_K_M.gguf"
_LLAMACPP_DEFAULT_URL = (
    "https://huggingface.co/nomic-ai/nomic-embed-text-v1.5-GGUF"
    "/resolve/main/nomic-embed-text-v1.5.Q4_K_M.gguf"
)
# Internal Docker service URL for LocalAI (backend-to-svc-localai)
_LOCALAI_INTERNAL_URL = os.environ.get("LOCALAI_INTERNAL_URL", "http://svc-localai:8080")


@router.get("/model-status")
async def get_model_status(_: User = Depends(get_current_user)):
    """Return which optional backend models are installed on disk / running."""
    import httpx as _httpx
    import re as _re

    # llamacpp: list every .gguf file present in the shared volume
    llamacpp_files: list[str] = []
    if os.path.isdir(_LLAMACPP_MODELS_PATH):
        llamacpp_files = [
            f for f in os.listdir(_LLAMACPP_MODELS_PATH) if f.endswith(".gguf")
        ]

    # LocalAI: query its /v1/models endpoint (fast, no GPU needed)
    localai_models: list[str] = []
    try:
        async with _httpx.AsyncClient(timeout=3) as c:
            r = await c.get(f"{_LOCALAI_INTERNAL_URL}/v1/models")
            if r.status_code == 200:
                localai_models = [m["id"] for m in r.json().get("data", [])]
    except Exception:
        pass

    # Build size map: model_name → size in GB, by scanning YAML files
    localai_sizes: dict[str, float] = {}
    localai_dir = "/localai-models"
    if os.path.isdir(localai_dir):
        for fname in os.listdir(localai_dir):
            if not (fname.endswith(".yaml") or fname.endswith(".yaml.disabled")):
                continue
            try:
                with open(os.path.join(localai_dir, fname), errors="replace") as fh:
                    content = fh.read()
            except OSError:
                continue
            yaml_name: str | None = None
            for line in content.splitlines():
                stripped = line.strip()
                if stripped.startswith("name:"):
                    yaml_name = stripped[5:].strip().strip("'\"")
                    break
            if not yaml_name:
                continue
            m = _re.search(r"^\s+model:\s*['\"]?([^'\"#\r\n]+)['\"]?", content, _re.MULTILINE)
            if m:
                model_file = m.group(1).strip()
                if not _re.match(r'^(https?://|huggingface://|s3://)', model_file):
                    candidate = (model_file if model_file.startswith("/")
                                 else os.path.join(localai_dir, model_file))
                    try:
                        size_bytes = os.path.getsize(candidate)
                        localai_sizes[yaml_name] = round(size_bytes / (1024 ** 3), 3)
                    except OSError:
                        pass

    return {
        "llamacpp": {"installed_files": llamacpp_files},
        "localai": {"models": localai_models, "sizes": localai_sizes},
    }


@router.post("/install-model")
async def install_model(payload: dict, _: User = Depends(get_current_user)):
    """
    Start a background model download for llamacpp or localai.
    Returns a task_id to poll with GET /install-model/{task_id}.
    """
    backend = (payload.get("backend") or "llamacpp").strip()
    model = (payload.get("model") or "").strip()
    url = (payload.get("url") or "").strip()
    task_id = str(uuid.uuid4())

    if backend == "llamacpp":
        if not model:
            model = _LLAMACPP_DEFAULT_MODEL
        if not url:
            url = _LLAMACPP_DEFAULT_URL
        if not llamacpp_models.is_valid_filename(model):
            raise HTTPException(400, "Invalid model filename — it must be a plain .gguf file name")
        _install_jobs[task_id] = {"status": "downloading", "progress": 0, "model": model, "backend": "llamacpp"}
        asyncio.create_task(_download_llamacpp(task_id, model, url))

    elif backend == "localai":
        if not model:
            raise HTTPException(400, "model is required for localai install")
        embedding = bool(payload.get("embedding", False))
        _install_jobs[task_id] = {"status": "downloading", "progress": 0, "model": model, "backend": "localai"}
        asyncio.create_task(_install_localai_model(task_id, model, url, embedding))

    else:
        raise HTTPException(400, f"Unsupported backend: {backend}. Use 'llamacpp' or 'localai'.")

    return {"task_id": task_id, "model": model, "backend": backend}


@router.get("/install-model/{task_id}")
async def get_install_job(task_id: str, _: User = Depends(get_current_user)):
    job = _install_jobs.get(task_id)
    if not job:
        raise HTTPException(404, "Task not found")
    return job


@router.delete("/delete-gguf")
async def delete_gguf_model(
    backend: str = Query(..., description="llamacpp or localai"),
    model: str = Query(..., description="filename (llamacpp) or model name (localai)"),
    _: User = Depends(get_current_admin),
):
    """Delete a LocalAI or llama.cpp GGUF model. Admin only."""
    import re
    import httpx as _httpx

    if backend == "llamacpp":
        if not re.match(r'^[\w\-. ]+\.gguf$', model):
            raise HTTPException(400, "Invalid filename")
        path = os.path.join(_LLAMACPP_MODELS_PATH, model)
        if not os.path.isfile(path):
            raise HTTPException(404, f"Model file not found: {model}")
        try:
            os.remove(path)
        except OSError as e:
            raise HTTPException(500, f"Failed to delete: {e}")
        return {"message": f"Deleted {model}"}

    elif backend == "localai":
        if not model:
            raise HTTPException(400, "model name is required")

        localai_models_dir = "/localai-models"
        if not os.path.isdir(localai_models_dir):
            raise HTTPException(503, "LocalAI models volume not mounted at /localai-models")

        import re as _re

        deleted_yamls: list[str] = []
        gguf_paths_to_delete: list[str] = []

        try:
            for fname in os.listdir(localai_models_dir):
                # Scan active YAMLs and disabled YAMLs
                if not (fname.endswith(".yaml") or fname.endswith(".yaml.disabled")):
                    continue
                yaml_path = os.path.join(localai_models_dir, fname)
                try:
                    with open(yaml_path, errors="replace") as fh:
                        content = fh.read()
                except OSError:
                    continue

                # Find the top-level 'name:' field via line scan (robust vs regex)
                yaml_name: str | None = None
                for line in content.splitlines():
                    stripped = line.strip()
                    if stripped.startswith("name:"):
                        yaml_name = stripped[5:].strip().strip("'\"")
                        break

                if yaml_name != model:
                    continue

                # Extract the model file path from an indented 'model:' line
                m = _re.search(r"^\s+model:\s*['\"]?([^'\"#\r\n]+)['\"]?",
                               content, _re.MULTILINE)
                if m:
                    model_file = m.group(1).strip()
                    if not _re.match(r'^(https?://|huggingface://|s3://)', model_file):
                        candidate = (model_file if model_file.startswith("/")
                                     else os.path.join(localai_models_dir, model_file))
                        if os.path.isfile(candidate):
                            gguf_paths_to_delete.append(candidate)

                deleted_yamls.append(yaml_path)

            if not deleted_yamls:
                raise HTTPException(404, f"No LocalAI model config found for '{model}'")

            for p in deleted_yamls:
                try:
                    os.remove(p)
                except OSError:
                    pass
            for p in gguf_paths_to_delete:
                try:
                    os.remove(p)
                except OSError:
                    pass

        except HTTPException:
            raise
        except Exception as e:
            raise HTTPException(500, f"Failed to delete LocalAI model: {e}")

        return {
            "message": f"Deleted '{model}' from LocalAI",
            "configs_removed": len(deleted_yamls),
            "files_removed": len(gguf_paths_to_delete),
        }

    else:
        raise HTTPException(400, f"Unsupported backend: {backend}")


@router.get("/localai-gallery")
async def get_localai_gallery(
    query: str = "",
    _: User = Depends(get_current_user),
):
    """Proxy LocalAI's /models/available gallery endpoint with optional search."""
    import httpx as _httpx
    try:
        async with _httpx.AsyncClient(timeout=15) as c:
            r = await c.get(f"{_LOCALAI_INTERNAL_URL}/models/available")
            if r.status_code != 200:
                return {"models": [], "error": f"LocalAI returned {r.status_code}"}
            all_models: list = r.json() or []
    except Exception as e:
        return {"models": [], "error": str(e)}

    if query:
        q = query.lower()
        all_models = [
            m for m in all_models
            if q in (m.get("name") or "").lower()
            or q in (m.get("description") or "").lower()
            or any(q in str(t).lower() for t in (m.get("tags") or []))
        ]

    return {"models": all_models[:200]}


@router.get("/hf-gguf-search")
async def search_hf_gguf(
    query: str = "",
    _: User = Depends(get_current_user),
):
    """Search HuggingFace for repositories that contain GGUF files."""
    import httpx as _httpx
    try:
        params = {
            "search": query or "gguf instruct",
            "filter": "gguf",
            "sort": "downloads",
            "direction": -1,
            "limit": 20,
            "full": "true",
        }
        async with _httpx.AsyncClient(timeout=15, follow_redirects=True) as c:
            r = await c.get("https://huggingface.co/api/models", params=params)
            r.raise_for_status()
            repos: list = r.json() or []
    except Exception as e:
        return {"repos": [], "error": str(e)}

    result = []
    for repo in repos:
        gguf_files = [
            s["rfilename"] for s in (repo.get("siblings") or [])
            if s.get("rfilename", "").lower().endswith(".gguf")
        ]
        if not gguf_files:
            continue
        result.append({
            "repo_id": repo.get("modelId", ""),
            "downloads": repo.get("downloads", 0),
            "tags": repo.get("tags", []),
            "gguf_files": gguf_files[:12],
        })

    return {"repos": result}


async def _download_llamacpp(task_id: str, model: str, url: str):
    import httpx as _httpx

    dest = os.path.join(_LLAMACPP_MODELS_PATH, model)
    # Download under another name: the llama.cpp container loads any *.gguf it sees,
    # so the final name must only appear once the file is complete.
    partial = f"{dest}.{task_id}.partial"
    try:
        if os.path.isfile(dest):
            _install_jobs[task_id] = {"status": "done", "progress": 100, "model": model, "backend": "llamacpp"}
            return

        os.makedirs(_LLAMACPP_MODELS_PATH, exist_ok=True)
        async with _httpx.AsyncClient(follow_redirects=True, timeout=None) as c:
            async with c.stream("GET", url) as r:
                r.raise_for_status()
                total = int(r.headers.get("content-length", 0))
                downloaded = 0
                with open(partial, "wb") as f:
                    async for chunk in r.aiter_bytes(1024 * 1024):
                        f.write(chunk)
                        downloaded += len(chunk)
                        if total:
                            _install_jobs[task_id]["progress"] = int(
                                100 * downloaded / total
                            )

        with open(partial, "rb") as f:
            if f.read(4) != b"GGUF":
                raise ValueError("The downloaded file is not a GGUF model")
        os.replace(partial, dest)
        _install_jobs[task_id] = {"status": "done", "progress": 100, "model": model, "backend": "llamacpp"}
    except Exception as e:
        _install_jobs[task_id] = {"status": "error", "error": str(e), "model": model, "backend": "llamacpp"}
        try:
            os.remove(partial)
        except OSError:
            pass


async def _install_localai_model(task_id: str, model: str, url: str, embedding: bool = False):
    """Trigger LocalAI's /models/apply endpoint and poll until done.

    If url is empty the model name is sent without a URL so LocalAI resolves
    it from its configured gallery (name-based gallery install).
    If url is provided it is passed directly to /models/apply (GGUF URL or
    config_url from a gallery entry).
    """
    import httpx as _httpx

    localai_url = _LOCALAI_INTERNAL_URL
    try:
        if url:
            # Direct URL install — derive GGUF filename for the overrides block
            gguf_filename = url.split("/")[-1].split("?")[0]
            body: dict = {"url": url, "name": model}
            if embedding:
                body["overrides"] = {
                    "backend": "llama-cpp-official",
                    "embeddings": True,
                    "context_size": 512,
                    "parameters": {"model": gguf_filename},
                }
            else:
                body["overrides"] = {
                    "backend": "llama-cpp-official",
                    "parameters": {"model": gguf_filename},
                }
        else:
            # Gallery name install — LocalAI looks the model up in its galleries
            body = {"name": model}

        async with _httpx.AsyncClient(timeout=30) as c:
            r = await c.post(f"{localai_url}/models/apply", json=body)
            r.raise_for_status()
            job_data = r.json()

        localai_job_id = job_data.get("uuid") or job_data.get("id", "")
        if not localai_job_id:
            _install_jobs[task_id] = {
                "status": "error", "error": "LocalAI did not return a job UUID",
                "model": model, "backend": "localai",
            }
            return

        # Poll LocalAI until the job completes (max 1 hour)
        for _ in range(1200):
            await asyncio.sleep(3)
            try:
                async with _httpx.AsyncClient(timeout=10) as c:
                    r = await c.get(f"{localai_url}/models/jobs/{localai_job_id}")
                    if r.status_code == 200:
                        job = r.json()
                        loaded = job.get("loaded", False)
                        status = str(job.get("status", "")).lower()
                        if loaded or status in ("succeeded", "done", "success"):
                            _install_jobs[task_id] = {
                                "status": "done", "progress": 100,
                                "model": model, "backend": "localai",
                            }
                            return
                        if "error" in status or "fail" in status:
                            _install_jobs[task_id] = {
                                "status": "error", "error": f"LocalAI: {job.get('status')}",
                                "model": model, "backend": "localai",
                            }
                            return
                        # Slowly increment progress (LocalAI gives no %)
                        cur = _install_jobs[task_id].get("progress", 0)
                        _install_jobs[task_id]["progress"] = min(cur + 2, 90)
            except Exception:
                pass  # transient, keep polling

        _install_jobs[task_id] = {
            "status": "error", "error": "Timed out waiting for LocalAI",
            "model": model, "backend": "localai",
        }
    except Exception as e:
        _install_jobs[task_id] = {
            "status": "error", "error": str(e),
            "model": model, "backend": "localai",
        }


@router.post("/fetch-models")
async def fetch_backend_models(
    payload: dict,
    _: User = Depends(get_current_user),
):
    """
    Proxy request to an inference backend and return its model list.
    Handles Ollama (/api/tags) and OpenAI-compatible servers (/v1/models).
    Called from the Admin → AI Backends form when user clicks 'Fetch models'.
    """
    import re as _re
    import httpx as _httpx

    url = (payload.get("url") or "").strip().rstrip("/")
    backend = (payload.get("backend") or "").strip()
    api_key = (payload.get("api_key") or "").strip()

    if not url:
        raise HTTPException(status_code=400, detail="url is required")

    # Strip trailing /v1 or /v2 so we can append the correct path ourselves
    base = _re.sub(r"/v\d+/?$", "", url)

    headers = {}
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"

    try:
        async with _httpx.AsyncClient(timeout=8) as c:
            if backend == "ollama":
                r = await c.get(f"{base}/api/tags", headers=headers)
                r.raise_for_status()
                models = [m["name"] for m in r.json().get("models", [])]
            else:
                # OpenAI-compatible: vLLM, LocalAI, LM Studio, llama.cpp, AnythingLLM
                r = await c.get(f"{base}/v1/models", headers=headers)
                r.raise_for_status()
                models = [m["id"] for m in r.json().get("data", [])]
    except _httpx.HTTPStatusError as e:
        raise HTTPException(status_code=502, detail=f"Backend returned {e.response.status_code}")
    except Exception as e:
        raise HTTPException(status_code=502, detail=f"Could not reach backend: {e}")

    return {"models": sorted(models)}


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
