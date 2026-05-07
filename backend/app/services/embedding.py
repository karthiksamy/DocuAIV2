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

Performance:
  - Batches of up to 128 texts per API call (configurable via EMBED_BATCH_SIZE env var)
  - Concurrent batch processing via async to overlap network I/O
  - Connection pooling via shared httpx clients
"""

import asyncio
import os
import time
from typing import List

import httpx
import structlog

from app.core.config import settings
from app.core.runtime_config import runtime_cfg

logger = structlog.get_logger()

# Configurable batch size — Ollama and vLLM both handle 128+ texts per call.
# Larger batches = fewer HTTP round-trips = faster embedding.
EMBED_BATCH_SIZE = int(os.getenv("EMBED_BATCH_SIZE", "128"))

# Max concurrent embedding requests (avoid overwhelming the GPU)
EMBED_CONCURRENCY = int(os.getenv("EMBED_CONCURRENCY", "4"))


# ── Ollama path ────────────────────────────────────────────────────────────────

def _embed_host() -> str:
    """Return the Ollama host to use for embedding calls."""
    return settings.OLLAMA_EMBED_HOST.strip() or settings.OLLAMA_HOST


def embed_texts_with_model(texts: List[str], model: str) -> List[List[float]]:
    """Embed texts via Ollama using an explicit model name."""
    if not texts:
        return []
    host = _embed_host()
    with httpx.Client(timeout=180) as client:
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
    with httpx.Client(timeout=180) as client:
        res = client.post(
            f"{host}/v1/embeddings",
            json={"input": texts, "model": model},
        )
        res.raise_for_status()
        data = res.json()["data"]
        # Sort by index to guarantee order matches input
        return [item["embedding"] for item in sorted(data, key=lambda x: x["index"])]

def _embed_anythingllm(texts: List[str]) -> List[List[float]]:
    """Embed texts via AnythingLLM's OpenAI-compatible embeddings endpoint.
    host must include the API prefix, e.g. http://server:3001/api/openai"""
    host = runtime_cfg.anythingllm_host.rstrip('/')
    model = runtime_cfg.anythingllm_embedding_model
    api_key = runtime_cfg.anythingllm_api_key or ""
    if not model:
        raise ValueError("anythingllm_embedding_model is not configured — set it in Admin → AI Backends")
    headers = {}
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"
    with httpx.Client(timeout=180) as client:
        res = client.post(
            f"{host}/embeddings",
            headers=headers,
            json={"input": texts, "model": model},
        )
        res.raise_for_status()
        data = res.json()["data"]
        return [item["embedding"] for item in sorted(data, key=lambda x: x["index"])]


# ── Public API ─────────────────────────────────────────────────────────────────

def embed_texts(texts: List[str]) -> List[List[float]]:
    """Embed texts using whichever backend is configured in admin settings."""
    if not texts:
        return []
    if runtime_cfg.embedding_backend == "vllm":
        return _embed_vllm(texts)
    elif runtime_cfg.embedding_backend == "anythingllm":
        return _embed_anythingllm(texts)
    return embed_texts_with_model(texts, runtime_cfg.embedding_model)


# ── Batch / concurrent embedding ──────────────────────────────────────────────

async def _embed_batch_async_ollama(
    client: httpx.AsyncClient,
    batch: List[str],
    model: str,
) -> List[List[float]]:
    """Embed a single batch via Ollama (async)."""
    host = _embed_host()
    res = await client.post(
        f"{host}/api/embed",
        json={"model": model, "input": batch if len(batch) > 1 else batch[0]},
    )
    res.raise_for_status()
    return res.json()["embeddings"]


async def _embed_batch_async_vllm(
    client: httpx.AsyncClient,
    batch: List[str],
) -> List[List[float]]:
    """Embed a single batch via vLLM (async)."""
    host = runtime_cfg.vllm_host
    model = runtime_cfg.vllm_embedding_model
    res = await client.post(
        f"{host}/v1/embeddings",
        json={"input": batch, "model": model},
    )
    res.raise_for_status()
    data = res.json()["data"]
    return [item["embedding"] for item in sorted(data, key=lambda x: x["index"])]

async def _embed_batch_async_anythingllm(
    client: httpx.AsyncClient,
    batch: List[str],
) -> List[List[float]]:
    """Embed a single batch via AnythingLLM (async).
    host must include the API prefix, e.g. http://server:3001/api/openai"""
    host = runtime_cfg.anythingllm_host.rstrip('/')
    model = runtime_cfg.anythingllm_embedding_model
    api_key = runtime_cfg.anythingllm_api_key or ""
    headers = {}
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"
    res = await client.post(
        f"{host}/embeddings",
        headers=headers,
        json={"input": batch, "model": model},
    )
    res.raise_for_status()
    data = res.json()["data"]
    return [item["embedding"] for item in sorted(data, key=lambda x: x["index"])]


async def embed_texts_concurrent(texts: List[str]) -> List[List[float]]:
    """
    High-throughput embedding: splits texts into batches of EMBED_BATCH_SIZE
    and sends them concurrently (up to EMBED_CONCURRENCY in parallel).

    This is the preferred entry point for bulk embedding (Stage 5 / upsert).
    Falls back to serial embed_texts() if the async event loop is unavailable.
    """
    if not texts:
        return []

    t0 = time.perf_counter()
    backend = runtime_cfg.embedding_backend
    batches = [texts[i:i + EMBED_BATCH_SIZE] for i in range(0, len(texts), EMBED_BATCH_SIZE)]

    logger.info(
        "Concurrent embedding start",
        total_texts=len(texts),
        batch_size=EMBED_BATCH_SIZE,
        num_batches=len(batches),
        concurrency=EMBED_CONCURRENCY,
        backend=backend,
    )

    sem = asyncio.Semaphore(EMBED_CONCURRENCY)
    all_embeddings: List[List[float]] = [None] * len(batches)  # type: ignore

    async def _process_batch(idx: int, batch: List[str]):
        async with sem:
            bt = time.perf_counter()
            if backend == "vllm":
                result = await _embed_batch_async_vllm(client, batch)
            elif backend == "anythingllm":
                result = await _embed_batch_async_anythingllm(client, batch)
            else:
                model = runtime_cfg.embedding_model
                result = await _embed_batch_async_ollama(client, batch, model)
            all_embeddings[idx] = result
            logger.debug(
                "Batch embedded",
                batch_idx=idx + 1,
                batch_size=len(batch),
                elapsed=f"{time.perf_counter() - bt:.2f}s",
            )

    async with httpx.AsyncClient(timeout=180) as client:
        await asyncio.gather(*[
            _process_batch(i, batch) for i, batch in enumerate(batches)
        ])

    # Flatten in order
    flat: List[List[float]] = []
    for batch_result in all_embeddings:
        flat.extend(batch_result)

    elapsed = time.perf_counter() - t0
    logger.info(
        "Concurrent embedding done",
        total_texts=len(texts),
        total_vectors=len(flat),
        elapsed=f"{elapsed:.2f}s",
        texts_per_sec=f"{len(texts) / max(elapsed, 0.001):.1f}",
    )
    return flat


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
