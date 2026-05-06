"""
Models API — manage Ollama models: list installed, browse live hubs,
pull new models with live progress streaming, delete models, get defaults.
"""
from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import StreamingResponse
from typing import Optional
import json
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
    get_model_defaults,
)

router = APIRouter()


@router.get("/installed")
async def list_installed_models(current_user: User = Depends(get_current_user)):
    """Return all currently installed Ollama models with metadata."""
    models = await get_available_models()
    return {"models": models, "count": len(models)}


@router.get("/recommended")
async def list_recommended_models(
    category: Optional[str] = None,
    hub: Optional[str] = None,
    current_user: User = Depends(get_current_user),
):
    """Return curated catalogue of recommended models, annotated with install status."""
    installed = await get_available_models()
    installed_names = {m["name"] for m in installed}
    installed_base = {n.split(":")[0] for n in installed_names}

    recommended = get_recommended_models(hub=hub)
    result = []
    for m in recommended:
        if category and m.get("category") != category:
            continue
        base = m["name"].split(":")[0]
        m_copy = dict(m)
        m_copy["installed"] = m["name"] in installed_names or base in installed_base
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
    current_user: User = Depends(get_current_user),
):
    """Return recommended chunk_size, chunk_overlap, chunking_strategy for a model."""
    return get_model_defaults(model_name)


@router.post("/pull")
async def pull_model(
    model_name: str,
    current_user: User = Depends(get_current_user),
):
    """Pull (download) a model from Ollama registry with live SSE progress."""
    if not model_name or len(model_name) > 200:
        raise HTTPException(400, "Invalid model name")

    async def event_stream():
        yield f"data: {json.dumps({'type': 'start', 'model': model_name})}\n\n"
        async for chunk in pull_model_stream(model_name):
            yield f"data: {chunk}\n\n"

    return StreamingResponse(
        event_stream(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@router.delete("/delete/{model_name:path}")
async def remove_model(
    model_name: str,
    current_user: User = Depends(get_current_admin),
):
    """Delete an installed model. Admin only."""
    success = await delete_model(model_name)
    if not success:
        raise HTTPException(500, f"Failed to delete model '{model_name}'")
    return {"message": f"Model '{model_name}' deleted successfully"}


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
