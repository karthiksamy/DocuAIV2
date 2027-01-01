"""
Models API — manage Ollama models: list installed, browse live hubs,
pull new models with live progress streaming, delete models, get defaults.
"""
from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import StreamingResponse
from typing import Optional
import json
import asyncio
import httpx

from app.core.security import get_current_user, get_current_admin
from app.core.runtime_config import runtime_cfg
from app.models.user import User
from app.services.ai_service import (
    get_available_models,
    get_recommended_models,
    pull_model_stream,
    delete_model,
    browse_ollama_hub,
    browse_huggingface_hub,
    get_live_model_defaults,
    is_installed,
    RECOMMENDED_MODELS,
)

router = APIRouter()


@router.get("/installed")
async def list_installed_models(current_user: User = Depends(get_current_user)):
    """Return all currently installed models from primary Ollama."""
    models = await get_available_models()
    return {"models": models, "count": len(models)}


@router.get("/installed/embed")
async def list_installed_embed_models(current_user: User = Depends(get_current_user)):
    """Return models installed on the dedicated embedding Ollama instance.

    Returns available=False when the embed Ollama container is not reachable.
    """
    embed_host = runtime_cfg.ollama_embed_host
    if not embed_host:
        return {"models": [], "count": 0, "available": False}
    try:
        async with httpx.AsyncClient(timeout=4) as c:
            r = await c.get(f"{embed_host}/api/tags")
            if r.status_code != 200:
                return {"models": [], "count": 0, "available": False}
    except Exception:
        return {"models": [], "count": 0, "available": False}

    models = await get_available_models(ollama_host=embed_host)
    for m in models:
        m["source"] = "embed"
    return {"models": models, "count": len(models), "available": True}


@router.get("/functions")
async def get_function_assignments(current_user: User = Depends(get_current_user)):
    """Return current model assignment for each AI function."""
    def _model_for(backend: str, btype: str) -> str:
        if backend == "ollama":
            return runtime_cfg.default_model if btype == "chat" else runtime_cfg.embedding_model
        if backend == "vllm":
            return runtime_cfg.vllm_chat_model if btype == "chat" else runtime_cfg.vllm_embedding_model
        if backend == "localai":
            return runtime_cfg.localai_chat_model if btype == "chat" else runtime_cfg.localai_embedding_model
        if backend == "lmstudio":
            return runtime_cfg.lmstudio_chat_model if btype == "chat" else runtime_cfg.lmstudio_embedding_model
        if backend == "llamacpp":
            return runtime_cfg.llamacpp_chat_model if btype == "chat" else runtime_cfg.llamacpp_embedding_model
        if backend == "anythingllm":
            return runtime_cfg.anythingllm_chat_model if btype == "chat" else runtime_cfg.anythingllm_embedding_model
        return ""

    chat_backend = runtime_cfg.chat_backend or "ollama"
    embed_backend = runtime_cfg.embedding_backend or "ollama"
    correction_backend = runtime_cfg.correction_backend or "ollama"
    text_correction_backend = runtime_cfg.text_correction_backend or "ollama"

    return {
        "chat": {
            "backend": chat_backend,
            "model": _model_for(chat_backend, "chat"),
        },
        "embedding": {
            "backend": embed_backend,
            "model": _model_for(embed_backend, "embed"),
            "embed_host": runtime_cfg.ollama_embed_host if embed_backend == "ollama" else None,
        },
        "llm_correction": {
            "backend": correction_backend,
            "model": _model_for(correction_backend, "chat"),
            "enabled": runtime_cfg.llm_correction_enabled,
        },
        "text_correction": {
            "backend": text_correction_backend,
            "model": runtime_cfg.text_correction_model or _model_for(text_correction_backend, "chat"),
            "enabled": runtime_cfg.text_correction_enabled,
        },
    }


@router.get("/recommended")
async def list_recommended_models(
    category: Optional[str] = None,
    hub: Optional[str] = None,
    current_user: User = Depends(get_current_user),
):
    """Return curated catalogue of recommended models, annotated with install status."""
    installed = await get_available_models()
    installed_names = {m["name"] for m in installed}

    recommended = get_recommended_models(hub=hub)
    result = []
    for m in recommended:
        if category and m.get("category") != category:
            continue
        m_copy = dict(m)
        m_copy["installed"] = is_installed(m["name"], installed_names)
        result.append(m_copy)

    return {"models": result, "count": len(result)}


@router.get("/hub/ollama")
async def browse_ollama(
    query: str = "",
    page: int = 1,
    limit: int = 30,
    current_user: User = Depends(get_current_user),
):
    """Browse live Ollama Hub models. Excludes already-installed models."""
    installed = await get_available_models()
    installed_names = {m["name"] for m in installed}
    models = await browse_ollama_hub(query=query, page=page, limit=limit, installed_names=installed_names)
    # Exclude installed
    models = [m for m in models if not m.get("installed")]
    return {"models": models, "count": len(models), "page": page}


@router.get("/hub/huggingface")
async def browse_huggingface(
    query: str = "",
    page: int = 1,
    limit: int = 30,
    current_user: User = Depends(get_current_user),
):
    """Browse live HuggingFace GGUF models. Excludes already-installed models."""
    installed = await get_available_models()
    installed_names = {m["name"] for m in installed}
    models = await browse_huggingface_hub(query=query, page=page, limit=limit, installed_names=installed_names)
    models = [m for m in models if not m.get("installed")]
    return {"models": models, "count": len(models), "page": page}


@router.get("/defaults/{model_name:path}")
async def get_defaults_for_model(
    model_name: str,
    role: str = Query("", pattern="^(|chat|embedding)$"),
    backend: str = "ollama",
    current_user: User = Depends(get_current_user),
):
    """Return the recommended chunk and context settings for a model."""
    return await get_live_model_defaults(model_name, role, backend)


@router.post("/pull")
async def pull_model(
    model_name: str,
    target: str = Query("chat", description="chat=primary Ollama, embedding=embed Ollama"),
    current_user: User = Depends(get_current_user),
):
    """Pull (download) a model from Ollama registry with live SSE progress.

    target='chat'      → primary Ollama (default)
    target='embedding' → dedicated embedding Ollama (OLLAMA_EMBED_HOST)
    """
    if not model_name or len(model_name) > 200:
        raise HTTPException(400, "Invalid model name")

    ollama_host: Optional[str] = None
    if target == "embedding":
        embed_host = runtime_cfg.ollama_embed_host
        if not embed_host:
            raise HTTPException(400, "Embedding Ollama host not configured (set OLLAMA_EMBED_HOST)")
        ollama_host = embed_host

    async def event_stream():
        yield f"data: {json.dumps({'type': 'start', 'model': model_name, 'target': target})}\n\n"
        async for chunk in pull_model_stream(model_name, ollama_host=ollama_host):
            yield f"data: {chunk}\n\n"

    return StreamingResponse(
        event_stream(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@router.delete("/delete/{model_name:path}")
async def remove_model(
    model_name: str,
    target: str = Query("chat", description="chat=primary Ollama, embedding=embed Ollama"),
    current_user: User = Depends(get_current_admin),
):
    """Delete an installed Ollama model. Admin only."""
    ollama_host: Optional[str] = None
    if target == "embedding":
        embed_host = runtime_cfg.ollama_embed_host
        if not embed_host:
            raise HTTPException(400, "Embedding Ollama host not configured")
        ollama_host = embed_host
    success = await delete_model(model_name, ollama_host=ollama_host)
    if not success:
        raise HTTPException(500, f"Failed to delete model '{model_name}'")
    return {"message": f"Model '{model_name}' deleted successfully"}


@router.get("/reranker")
async def list_reranker_models(current_user: User = Depends(get_current_user)):
    """Return available reranker models and which one is currently active."""
    active = runtime_cfg.reranker_model
    models = [m for m in RECOMMENDED_MODELS if m.get("hub") == "reranker"]
    result = []
    for m in models:
        m_copy = dict(m)
        m_copy["active"] = m["name"] == active
        result.append(m_copy)
    return {"models": result, "active": active}


@router.post("/reranker/warmup")
async def warmup_reranker(current_user: User = Depends(get_current_user)):
    """Trigger download/load of the active reranker model (happens in background)."""
    from app.services.pdf_service import _get_reranker
    try:
        reranker = await asyncio.to_thread(_get_reranker)
        if reranker is not None:
            return {"status": "ready", "model": runtime_cfg.reranker_model}
        return {"status": "unavailable", "model": runtime_cfg.reranker_model,
                "detail": "sentence_transformers not installed"}
    except Exception as e:
        return {"status": "error", "model": runtime_cfg.reranker_model, "detail": str(e)}


@router.get("/vllm/status")
async def get_vllm_status(current_user: User = Depends(get_current_user)):
    """Check if the vLLM server is running and list its loaded models."""
    host = runtime_cfg.vllm_host
    try:
        async with httpx.AsyncClient(timeout=5) as client:
            r = await client.get(f"{host}/v1/models")
            r.raise_for_status()
            models = [m["id"] for m in r.json().get("data", [])]
            return {"running": True, "host": host, "models": models}
    except Exception as e:
        return {"running": False, "host": host, "models": [], "error": str(e)}
