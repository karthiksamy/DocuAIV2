"""
embedding.py
------------
Calls the configured embedding backend to produce text vectors.

Backend selection (admin-configurable in Settings → AI Backends):
  ollama      → POST {OLLAMA_EMBED_HOST}/api/embed   (default)
  vllm        → POST {VLLM_HOST}/v1/embeddings       (OpenAI-compatible)
  anythingllm → POST {host}/embeddings               (OpenAI-compatible + Bearer)
  localai     → POST {LOCALAI_HOST}/v1/embeddings    (OpenAI-compatible)
  lmstudio    → POST {LMSTUDIO_HOST}/v1/embeddings   (OpenAI-compatible)
  llamacpp    → POST {LLAMACPP_HOST}/v1/embeddings   (OpenAI-compatible)

Performance:
  - Batches of up to 128 texts per API call (configurable via EMBED_BATCH_SIZE env var)
  - Concurrent batch processing via async to overlap network I/O
  - Connection pooling via shared httpx clients
"""

import asyncio
import os
import re
import time
from typing import List

import httpx
import structlog

from app.core.config import settings
from app.core.runtime_config import runtime_cfg


def _strip_api_version(host: str) -> str:
    """Strip a trailing API version segment (/v1, /v2, etc.) from a host URL.

    Users often copy-paste URLs with /v1 included (e.g. http://localhost:8080/v1).
    The OpenAI-compat helpers append /v1/embeddings themselves, so we normalize
    to avoid double-path bugs like http://host/v1/v1/embeddings.
    """
    return re.sub(r'/v\d+/?$', '', host.rstrip('/'))

logger = structlog.get_logger()

# Configurable batch size — Ollama and vLLM both handle 128+ texts per call.
# Larger batches = fewer HTTP round-trips = faster embedding.
EMBED_BATCH_SIZE = int(os.getenv("EMBED_BATCH_SIZE", "64"))
# llama.cpp embeds on the CPU, and a chat question waits for the batch in progress
LLAMACPP_BATCH_SIZE = min(8, EMBED_BATCH_SIZE)

# Max concurrent embedding requests (avoid overwhelming the GPU)
EMBED_CONCURRENCY = int(os.getenv("EMBED_CONCURRENCY", "2"))

# LocalAI and llama.cpp run GGUF models in a single context — sending two requests
# simultaneously causes the second to queue indefinitely or fail with a connection
# reset.  Cap them at 1 concurrent request regardless of EMBED_CONCURRENCY.
_SERIAL_EMBED_BACKENDS = {"localai", "llamacpp"}

def _initial_truncate(text: str) -> str:
    """
    Conservative first-pass truncation based on model context length.
    Latin text: 2.5 chars/token (was 3.5 — reduced to avoid Ollama context overflow
    on dense text like PDFs where tokenization yields ~3 chars/token, causing
    "llm embedding error: the input length exceeds the context length" at 8192 ctx).
    Non-Latin (Indian, Arabic, CJK): 0.5 chars/token — byte-level fallback produces
    3-6 tokens per character in BERT-style English tokenizers.
    The embed functions retry with halving on 500/400 context errors as a safety net.
    """
    ctx = runtime_cfg.embed_context_length
    sample = text[:200]
    non_latin = sum(1 for c in sample if not c.isspace() and ord(c) > 0x024F)
    non_space = sum(1 for c in sample if not c.isspace()) or 1
    ratio = 0.5 if (non_latin / non_space) > 0.2 else (2.0 if ctx <= 512 else 2.5)
    return text[:int(ctx * ratio)]


# ── Ollama path ────────────────────────────────────────────────────────────────

def _embed_host() -> str:
    """Return the Ollama host for embedding. DB value > env OLLAMA_EMBED_HOST > env OLLAMA_HOST."""
    from app.core.runtime_config import runtime_cfg as _rc
    return _rc.ollama_embed_host or _rc.ollama_host


def _ollama_embed_one(client: httpx.Client, host: str, model: str, text: str) -> List[float]:
    """
    Embed a single text via Ollama, compatible with all versions.

    Tries the newer /api/embed endpoint first (Ollama >= 0.1.26).
    On 400/404 falls back to the legacy /api/embeddings endpoint
    (Ollama < 0.1.26) which uses 'prompt' instead of 'input'.
    On 500 with context-length error, halves the text and retries up to 4 times.
    """
    text = _initial_truncate(text)
    for attempt in range(5):
        res = client.post(f"{host}/api/embed", json={"model": model, "input": text})
        body_lc = res.text.lower()
        if res.status_code in (400, 500) and ("context" in body_lc or "input length" in body_lc):
            text = text[:len(text) // 2]
            logger.debug("Embed context overflow, halving text", attempt=attempt + 1, new_len=len(text))
            continue
        if res.status_code in (400, 404, 422):
            logger.debug("Falling back to legacy /api/embeddings", status=res.status_code,
                         body=res.text[:200], model=model)
            res = client.post(f"{host}/api/embeddings", json={"model": model, "prompt": text})
        if not res.is_success:
            logger.error("Ollama embed failed", status=res.status_code,
                         body=res.text[:300], model=model, host=host)
        res.raise_for_status()
        data = res.json()
        # /api/embed  → {"embeddings": [[...]]}
        # /api/embeddings → {"embedding": [...]}
        if "embeddings" in data:
            return data["embeddings"][0]
        return data["embedding"]
    raise RuntimeError(f"Ollama embed: text too long after 4 halvings (model={model})")


def embed_texts_with_model(texts: List[str], model: str) -> List[List[float]]:
    """Embed texts via Ollama, one request per text (version-compatible)."""
    if not texts:
        return []
    host = _embed_host()
    results = []
    with httpx.Client(timeout=180) as client:
        for text in texts:
            results.append(_ollama_embed_one(client, host, model, text))
    return results


# ── vLLM path ──────────────────────────────────────────────────────────────────

def _embed_vllm(texts: List[str]) -> List[List[float]]:
    """Embed texts via vLLM's OpenAI-compatible /v1/embeddings endpoint."""
    host = _strip_api_version(runtime_cfg.vllm_host)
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


def _embed_openai_compat(texts: List[str], host: str, model: str, api_key: str = "") -> List[List[float]]:
    """Shared OpenAI-compatible /v1/embeddings call (LocalAI, LM Studio, llama.cpp).
    On context / physical-batch overflow halves texts and retries (up to 4 halvings).
    """
    if not model:
        raise ValueError(f"Embedding model is not configured for backend at {host} — set it in Admin → AI Backends")
    headers = {"Content-Type": "application/json"}
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"
    base = _strip_api_version(host)
    current_texts = list(texts)
    with httpx.Client(timeout=180) as client:
        for _halving in range(5):
            res = client.post(
                f"{base}/v1/embeddings",
                headers=headers,
                json={"input": current_texts, "model": model, "encoding_format": "float"},
            )
            if res.status_code == 500:
                body_text = res.text[:500]
                body_lc = body_text.lower()
                if any(kw in body_lc for kw in (
                    "too large to process", "batch size", "input length",
                    "context", "exceeds", "token",
                )):
                    current_texts = [t[:max(1, len(t) // 2)] for t in current_texts]
                    logger.debug(
                        "LocalAI embed overflow — halving texts and retrying",
                        halving=_halving + 1, host=base, model=model,
                    )
                    continue
                logger.error(
                    "OpenAI-compat embed failed",
                    host=base, model=model, status=res.status_code, body=body_text,
                )
                if any(kw in body_lc for kw in ("model not found", "no model", "not loaded",
                                                  "backend", "loading", "unavailable")):
                    raise RuntimeError(
                        f"LocalAI: model '{model}' is not loaded at {base}. "
                        "Install it via the Models page (LocalAI tab) then retry."
                    )
                raise RuntimeError(
                    f"LocalAI embedding error for model '{model}' at {base} "
                    f"(HTTP 500): {body_text}"
                )
            break  # non-overflow 500 handled above; success or 4xx → exit loop
        res.raise_for_status()
        data = res.json()["data"]
        return [item["embedding"] for item in sorted(data, key=lambda x: x["index"])]


# ── Public API ─────────────────────────────────────────────────────────────────

def embed_texts(texts: List[str]) -> List[List[float]]:
    """Embed texts using whichever backend is configured in admin settings."""
    if not texts:
        return []
    backend = runtime_cfg.embedding_backend
    if backend == "vllm":
        return _embed_vllm(texts)
    elif backend == "anythingllm":
        return _embed_anythingllm(texts)
    elif backend == "localai":
        return _embed_openai_compat(texts, runtime_cfg.localai_host, runtime_cfg.localai_embedding_model, runtime_cfg.localai_api_key)
    elif backend == "lmstudio":
        return _embed_openai_compat(texts, runtime_cfg.lmstudio_host, runtime_cfg.lmstudio_embedding_model, runtime_cfg.lmstudio_api_key)
    elif backend == "llamacpp":
        return _embed_openai_compat(texts, runtime_cfg.llamacpp_host, runtime_cfg.llamacpp_embedding_model)
    return embed_texts_with_model(texts, runtime_cfg.embedding_model)


# ── Batch / concurrent embedding ──────────────────────────────────────────────

async def _embed_one_async_ollama(
    client: httpx.AsyncClient,
    text: str,
    model: str,
) -> List[float]:
    """
    Embed a single text via Ollama (async), compatible with all versions.
    Falls back from /api/embed to legacy /api/embeddings on 400/404.
    On 500 with context-length error, halves the text and retries up to 4 times.
    """
    text = _initial_truncate(text)
    host = _embed_host()
    for attempt in range(5):
        res = await client.post(f"{host}/api/embed", json={"model": model, "input": text})
        body_lc = res.text.lower()
        if res.status_code in (400, 500) and ("context" in body_lc or "input length" in body_lc):
            text = text[:len(text) // 2]
            logger.debug("Embed context overflow (async), halving text", attempt=attempt + 1, new_len=len(text))
            continue
        if res.status_code in (400, 404, 422):
            res = await client.post(f"{host}/api/embeddings", json={"model": model, "prompt": text})
        if not res.is_success:
            logger.error("Ollama embed failed (async)", status=res.status_code,
                         body=res.text[:300], model=model, host=host)
        res.raise_for_status()
        data = res.json()
        if "embeddings" in data:
            return data["embeddings"][0]
        return data["embedding"]
    raise RuntimeError(f"Ollama embed (async): text too long after 4 halvings (model={model})")


async def _embed_batch_async_vllm(
    client: httpx.AsyncClient,
    batch: List[str],
) -> List[List[float]]:
    """Embed a single batch via vLLM (async)."""
    host = _strip_api_version(runtime_cfg.vllm_host)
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
    """Embed a single batch via AnythingLLM (async)."""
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


async def _embed_batch_async_openai_compat(
    client: httpx.AsyncClient,
    batch: List[str],
    host: str,
    model: str,
    api_key: str = "",
) -> List[List[float]]:
    """Shared async batch embed for LocalAI, LM Studio, and llama.cpp.
    Makes up to 5 attempts (about 30s of waiting) on dropped or refused
    connections, long enough for a crashed llama-server to restart and reload.
    On context / physical-batch overflow (HTTP 500 with token-count message),
    halves all texts and retries — same pattern as the Ollama path.
    """
    headers: dict = {"Content-Type": "application/json"}
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"
    base = _strip_api_version(host)
    current_batch = list(batch)
    last_err: Exception | None = None
    for attempt in range(5):
        if attempt:
            await asyncio.sleep(2 ** attempt)  # 2s, 4s, 8s, 16s back-off
        try:
            # Inner loop: halve texts on context / physical-batch overflow (up to 4 halvings)
            for _halving in range(5):
                res = await client.post(
                    f"{base}/v1/embeddings",
                    headers=headers,
                    json={"input": current_batch, "model": model, "encoding_format": "float"},
                )
                if res.status_code == 500:
                    body_lc = res.text[:300].lower()
                    if any(kw in body_lc for kw in (
                        "too large to process", "batch size", "input length",
                        "context", "exceeds", "token",
                    )):
                        current_batch = [t[:max(1, len(t) // 2)] for t in current_batch]
                        logger.debug(
                            "LocalAI embed overflow — halving texts and retrying",
                            halving=_halving + 1, host=base, model=model,
                        )
                        continue  # retry inner loop with shorter texts
                    logger.error(
                        "OpenAI-compat embed failed (async)",
                        host=base, model=model, status=res.status_code,
                        body=res.text[:500], attempt=attempt + 1,
                    )
                break  # non-overflow 500, or any non-500 status → exit inner loop
            res.raise_for_status()
            data = res.json()["data"]
            return [item["embedding"] for item in sorted(data, key=lambda x: x["index"])]
        except (httpx.NetworkError, httpx.RemoteProtocolError) as e:
            # NetworkError covers ConnectError, ReadError (connection reset) and WriteError
            last_err = e
            logger.warning(
                "OpenAI-compat embed connection error",
                host=base, model=model, attempt=attempt + 1, error=repr(e),
                texts=len(current_batch), longest_chars=max(map(len, current_batch), default=0),
            )
    raise last_err  # type: ignore[misc]


async def embed_texts_concurrent(texts: List[str]) -> List[List[float]]:
    """
    High-throughput embedding via concurrent individual requests.

    Ollama strategy: one text per request, EMBED_CONCURRENCY requests in parallel.
    Sending arrays to /api/embed is unreliable across Ollama versions — individual
    string requests are universally compatible.

    vLLM / AnythingLLM strategy: batched requests (EMBED_BATCH_SIZE texts each),
    also run concurrently since those servers support batch input efficiently.
    """
    if not texts:
        return []

    t0 = time.perf_counter()
    backend = runtime_cfg.embedding_backend

    # GGUF single-context servers (LocalAI, llama.cpp) can only handle one
    # embedding request at a time — more concurrent requests cause connection
    # resets or indefinite queuing.
    effective_concurrency = 1 if backend in _SERIAL_EMBED_BACKENDS else EMBED_CONCURRENCY

    logger.info(
        "Concurrent embedding start",
        total_texts=len(texts),
        concurrency=effective_concurrency,
        backend=backend,
    )

    sem = asyncio.Semaphore(effective_concurrency)
    results: List[List[float]] = [None] * len(texts)  # type: ignore

    async with httpx.AsyncClient(timeout=180) as client:
        if backend in ("vllm", "anythingllm", "localai", "lmstudio", "llamacpp"):
            # Batch-based concurrency for OpenAI-compatible servers
            size = LLAMACPP_BATCH_SIZE if backend == "llamacpp" else EMBED_BATCH_SIZE
            batches = [texts[i:i + size] for i in range(0, len(texts), size)]
            batch_results: List[List[List[float]]] = [None] * len(batches)  # type: ignore

            async def _process_batch(b_idx: int, batch: List[str]):
                async with sem:
                    if backend == "vllm":
                        batch_results[b_idx] = await _embed_batch_async_vllm(client, batch)
                    elif backend == "anythingllm":
                        batch_results[b_idx] = await _embed_batch_async_anythingllm(client, batch)
                    elif backend == "localai":
                        batch_results[b_idx] = await _embed_batch_async_openai_compat(
                            client, batch, runtime_cfg.localai_host,
                            runtime_cfg.localai_embedding_model, runtime_cfg.localai_api_key)
                    elif backend == "lmstudio":
                        batch_results[b_idx] = await _embed_batch_async_openai_compat(
                            client, batch, runtime_cfg.lmstudio_host,
                            runtime_cfg.lmstudio_embedding_model, runtime_cfg.lmstudio_api_key)
                    elif backend == "llamacpp":
                        batch_results[b_idx] = await _embed_batch_async_openai_compat(
                            client, batch, runtime_cfg.llamacpp_host,
                            runtime_cfg.llamacpp_embedding_model)

            await asyncio.gather(*[_process_batch(i, b) for i, b in enumerate(batches)])

            flat: List[List[float]] = []
            for br in batch_results:
                flat.extend(br)
            results = flat

        else:
            # Ollama: one text per request, concurrently — avoids array-input 400 errors
            model = runtime_cfg.embedding_model

            async def _embed_one(idx: int, text: str):
                async with sem:
                    results[idx] = await _embed_one_async_ollama(client, text, model)

            await asyncio.gather(*[_embed_one(i, t) for i, t in enumerate(texts)])

    elapsed = time.perf_counter() - t0
    logger.info(
        "Concurrent embedding done",
        total_texts=len(texts),
        total_vectors=len(results),
        elapsed=f"{elapsed:.2f}s",
        texts_per_sec=f"{len(texts) / max(elapsed, 0.001):.1f}",
    )
    return results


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
    from app.core.runtime_config import runtime_cfg as _rc
    for label, host in [("LLM", _rc.ollama_host), ("embed", _embed_host())]:
        try:
            with httpx.Client(timeout=5) as client:
                r = client.get(f"{host}/api/tags")
                r.raise_for_status()
        except Exception as e:
            raise RuntimeError(f"Ollama {label} host not reachable at {host}: {e}")
