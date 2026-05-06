"""
embedding.py
------------
Calls the configured embedding backend (Ollama or vLLM) to produce text vectors.

Backend selection (admin-configurable in Settings → AI Backends):
  ollama  → POST {OLLAMA_EMBED_HOST}/api/embed   (default)
  vllm    → POST {VLLM_HOST}/v1/embeddings       (OpenAI-compatible)

Ollama configuration:
  OLLAMA_HOST        → used by the LLM chat (llama3.2, mistral, etc.)
  OLLAMA_EMBED_HOST  → used only for embedding; defaults to OLLAMA_HOST when not set.

vLLM configuration:
  VLLM_HOST              → vLLM server URL (default: http://host.docker.internal:8000)
  vllm_embedding_model   → HuggingFace model ID stored in DB settings
"""

from typing import List

import httpx
import structlog

from app.core.config import settings
from app.core.runtime_config import runtime_cfg

logger = structlog.get_logger()


# ── Ollama path ────────────────────────────────────────────────────────────────

def _embed_host() -> str:
    """Return the Ollama host to use for embedding calls."""
    return settings.OLLAMA_EMBED_HOST.strip() or settings.OLLAMA_HOST


def embed_texts_with_model(texts: List[str], model: str) -> List[List[float]]:
    """Embed texts via Ollama using an explicit model name."""
    if not texts:
        return []
    host = _embed_host()
    with httpx.Client(timeout=120) as client:
        res = client.post(
            f"{host}/api/embed",
            json={"model": model, "input": texts if len(texts) > 1 else texts[0]},
        )
        res.raise_for_status()
        return res.json()["embeddings"]


# ── vLLM path ──────────────────────────────────────────────────────────────────

def _embed_vllm(texts: List[str]) -> List[List[float]]:
    """Embed texts via vLLM's OpenAI-compatible /v1/embeddings endpoint."""
    host = runtime_cfg.vllm_host
    model = runtime_cfg.vllm_embedding_model
    if not model:
        raise ValueError("vllm_embedding_model is not configured — set it in Admin → AI Backends")
    with httpx.Client(timeout=120) as client:
        res = client.post(
            f"{host}/v1/embeddings",
            json={"input": texts, "model": model},
        )
        res.raise_for_status()
        data = res.json()["data"]
        # Sort by index to guarantee order matches input
        return [item["embedding"] for item in sorted(data, key=lambda x: x["index"])]


# ── Public API ─────────────────────────────────────────────────────────────────

def embed_texts(texts: List[str]) -> List[List[float]]:
    """Embed texts using whichever backend is configured in admin settings."""
    if not texts:
        return []
    if runtime_cfg.embedding_backend == "vllm":
        return _embed_vllm(texts)
    return embed_texts_with_model(texts, runtime_cfg.embedding_model)


def probe_embed_dim(model: str) -> int:
    """Test-embed one string to detect vector dimension of a model."""
    try:
        vecs = embed_texts_with_model(["test"], model)
        if vecs:
            return len(vecs[0])
    except Exception:
        pass
    return runtime_cfg.dim_for_model(model)


def check_ollama():
    """Health check — verifies both LLM host and embed host are reachable."""
    for label, host in [("LLM", settings.OLLAMA_HOST), ("embed", _embed_host())]:
        try:
            with httpx.Client(timeout=5) as client:
                r = client.get(f"{host}/api/tags")
                r.raise_for_status()
        except Exception as e:
            raise RuntimeError(f"Ollama {label} host not reachable at {host}: {e}")
