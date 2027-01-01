"""
runtime_config.py
-----------------
Runtime AI configuration sourced from the app_settings DB row.
Falls back to .env values when DB columns are NULL.

Both FastAPI (async) and Celery workers (sync) read from this module.
A 30-second in-memory cache avoids hammering the DB on every embed call.
Call `invalidate()` after saving new settings to force an immediate reload.
"""
import os as _os
import time
import psycopg2
import psycopg2.extras
import structlog

from app.core.config import settings as env_cfg

logger = structlog.get_logger()

# Embedding dimensions for known models
KNOWN_EMBED_DIMS: dict[str, int] = {
    # ── Ollama model names ────────────────────────────────────────────────────
    "nomic-embed-text":                                    768,
    "nomic-embed-text:latest":                             768,
    "mxbai-embed-large":                                   1024,
    "mxbai-embed-large:latest":                            1024,
    "all-minilm":                                          384,
    "all-minilm:latest":                                   384,
    "hf.co/nomic-ai/nomic-embed-text-v1.5-GGUF:Q4_0":    768,
    "hf.co/mixedbread-ai/mxbai-embed-large-v1-GGUF:Q4_0": 1024,
    "qllama/bge-small-en-v1.5":                            384,
    "qllama/bge-small-en-v1.5:latest":                     384,
    "qllama/bge-large-en-v1.5":                            1024,
    "qllama/bge-large-en-v1.5:latest":                     1024,
    "bge-m3":                                              1024,
    "bge-m3:latest":                                       1024,
    "granite-embedding":                                   384,
    "granite-embedding:latest":                            384,
    "granite-embedding:107m-multilingual":                 384,
    # ── LocalAI / llama.cpp bare model IDs (filename without .gguf) ──────────
    "all-minilm-l6-v2":                                    384,
    "all-MiniLM-L6-v2":                                    384,
    "all-minilm-l6-v2.q4_k_m":                            384,
    "all-MiniLM-L6-v2.Q4_K_M":                            384,
    "bge-small-en-v1.5":                                   384,
    "bge-large-en-v1.5":                                   1024,
    "bge-large":                                           1024,
    "bge-large:335m":                                      1024,
    "bge-m3-q4_k_m":                                       1024,
    "bge-m3-Q4_K_M":                                       1024,
    "nomic-embed-text-v1.5":                               768,
    "mxbai-embed-large-v1":                                1024,
    "mxbai-embed-large-v1-q4_k_m":                        1024,
    "mxbai-embed-large-v1.Q4_K_M":                        1024,
    # ── LocalAI / llama.cpp GGUF filenames (with .gguf extension) ────────────
    "nomic-embed-text-v1.5.Q4_K_M.gguf":                  768,
    "nomic-embed-text-v1.5.q4_k_m.gguf":                  768,
    "mxbai-embed-large-v1.Q4_K_M.gguf":                   1024,
    "mxbai-embed-large-v1-q4_k_m.gguf":                   1024,
    "bge-small-en-v1.5-q4_k_m.gguf":                      384,
    "bge-large-en-v1.5-q4_k_m.gguf":                      1024,
    "bge-m3-Q4_K_M.gguf":                                  1024,
    "bge-m3-q4_k_m.gguf":                                  1024,
    "all-MiniLM-L6-v2.Q4_K_M.gguf":                       384,
    "all-minilm-l6-v2.q4_k_m.gguf":                       384,
    "mxbai-embed-large-v1.Q4_K_M.gguf":                   1024,
}


def _sync_conn():
    return psycopg2.connect(
        host=env_cfg.POSTGRES_HOST,
        port=env_cfg.POSTGRES_PORT,
        dbname=env_cfg.POSTGRES_DB,
        user=env_cfg.POSTGRES_USER,
        password=env_cfg.POSTGRES_PASSWORD,
    )


class _RuntimeConfig:
    _cache: dict | None = None
    _cache_ts: float = 0.0
    TTL = 30.0  # seconds

    def _load(self) -> dict:
        try:
            conn = _sync_conn()
            with conn:
                with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
                    cur.execute(
                        "SELECT default_model, embedding_model, chunk_size, chunk_overlap, "
                        "embed_dim, chunking_strategy, ocr_engine, llm_context_size, "
                        "embed_context_length, reranker_context_length, system_prompt, "
                        "llm_correction_enabled, "
                        "chat_backend, embedding_backend, correction_backend, "
                        "vllm_host, vllm_chat_model, vllm_embedding_model, "
                        "anythingllm_host, anythingllm_api_key, anythingllm_chat_model, anythingllm_embedding_model, "
                        "localai_host, localai_api_key, localai_chat_model, localai_embedding_model, "
                        "lmstudio_host, lmstudio_api_key, lmstudio_chat_model, lmstudio_embedding_model, "
                        "llamacpp_host, llamacpp_chat_model, llamacpp_embedding_model, "
                        "reranker_model, "
                        "text_correction_enabled, text_correction_backend, text_correction_model, "
                        "text_correction_host, text_correction_api_key, "
                        "ollama_host, ollama_embed_host, hf_token, max_upload_size_mb, "
                        "vision_ocr_engine, qwen_vl_model, mistral_api_key, mistral_ocr_model, mistral_vision_model, "
                        "easyocr_service_url, tesseract_service_url, surya_service_url, doctr_service_url, "
                        "mineru_service_url, docling_service_url, pandoc_service_url "
                        "FROM app_settings WHERE id = 1"
                    )
                    row = cur.fetchone()
            conn.close()
            if row:
                return dict(row)
        except Exception as e:
            logger.warning("runtime_config: DB read failed, using env defaults", error=str(e))
        return {}

    def _get(self) -> dict:
        now = time.monotonic()
        if self._cache is None or (now - self._cache_ts) > self.TTL:
            self._cache = self._load()
            self._cache_ts = now
        return self._cache  # type: ignore[return-value]

    def invalidate(self):
        self._cache = None

    @property
    def default_model(self) -> str:
        v = self._get().get("default_model")
        return v or env_cfg.DEFAULT_MODEL

    @property
    def llm_correction_enabled(self) -> bool:
        """Whether Stage 4 LLM OCR correction is enabled (admin toggle)."""
        v = self._get().get("llm_correction_enabled")
        if v is None:
            return False
        return bool(v)

    @property
    def embedding_model(self) -> str:
        v = self._get().get("embedding_model")
        return v or env_cfg.EMBEDDING_MODEL

    @property
    def chunk_size(self) -> int:
        v = self._get().get("chunk_size")
        return int(v) if v else 1000

    @property
    def chunk_overlap(self) -> int:
        v = self._get().get("chunk_overlap")
        return int(v) if v else 200

    @property
    def embed_dim(self) -> int:
        v = self._get().get("embed_dim")
        return int(v) if v else 768

    def dim_for_model(self, model_name: str) -> int:
        if not model_name:
            return 768
        base = model_name.split(":")[0]
        return KNOWN_EMBED_DIMS.get(model_name) or KNOWN_EMBED_DIMS.get(base) or 768

    @property
    def chunking_strategy(self) -> str:
        v = self._get().get("chunking_strategy")
        return v or "recursive"

    @property
    def ocr_engine(self) -> str:
        v = self._get().get("ocr_engine")
        return v or _os.getenv("OCR_ENGINE", "surya")

    @property
    def llm_context_size(self) -> int:
        v = self._get().get("llm_context_size")
        return int(v) if v else 8192

    @property
    def system_prompt(self) -> str | None:
        return self._get().get("system_prompt") or None

    @property
    def chat_backend(self) -> str:
        """Which backend handles chat: 'ollama'|'vllm'|'anythingllm'|'localai'|'lmstudio'|'llamacpp'"""
        return self._get().get("chat_backend") or "ollama"

    @property
    def embedding_backend(self) -> str:
        """Which backend handles embeddings: 'ollama'|'vllm'|'anythingllm'|'localai'|'lmstudio'|'llamacpp'"""
        return self._get().get("embedding_backend") or "ollama"

    @property
    def correction_backend(self) -> str:
        """Which backend handles LLM OCR correction: 'ollama'|'vllm'|'anythingllm'|'localai'|'lmstudio'|'llamacpp'"""
        return self._get().get("correction_backend") or "ollama"

    @property
    def vllm_host(self) -> str:
        v = self._get().get("vllm_host")
        return (v or "").strip() or env_cfg.VLLM_HOST

    @property
    def vllm_chat_model(self) -> str:
        return self._get().get("vllm_chat_model") or ""

    @property
    def vllm_embedding_model(self) -> str:
        return self._get().get("vllm_embedding_model") or ""

    @property
    def anythingllm_host(self) -> str:
        return self._get().get("anythingllm_host") or ""

    @property
    def anythingllm_api_key(self) -> str:
        return self._get().get("anythingllm_api_key") or ""

    @property
    def anythingllm_chat_model(self) -> str:
        return self._get().get("anythingllm_chat_model") or ""

    @property
    def anythingllm_embedding_model(self) -> str:
        return self._get().get("anythingllm_embedding_model") or ""

    # ── LocalAI ───────────────────────────────────────────────────────────────
    @property
    def localai_host(self) -> str:
        v = self._get().get("localai_host")
        return (v or "").strip() or env_cfg.LOCALAI_HOST

    @property
    def localai_api_key(self) -> str:
        return self._get().get("localai_api_key") or ""

    @property
    def localai_chat_model(self) -> str:
        return self._get().get("localai_chat_model") or ""

    @property
    def localai_embedding_model(self) -> str:
        return self._get().get("localai_embedding_model") or ""

    # ── LM Studio ─────────────────────────────────────────────────────────────
    @property
    def lmstudio_host(self) -> str:
        v = self._get().get("lmstudio_host")
        return (v or "").strip() or env_cfg.LMSTUDIO_HOST

    @property
    def lmstudio_api_key(self) -> str:
        return self._get().get("lmstudio_api_key") or ""

    @property
    def lmstudio_chat_model(self) -> str:
        return self._get().get("lmstudio_chat_model") or ""

    @property
    def lmstudio_embedding_model(self) -> str:
        return self._get().get("lmstudio_embedding_model") or ""

    # ── llama.cpp server ──────────────────────────────────────────────────────
    @property
    def llamacpp_host(self) -> str:
        v = self._get().get("llamacpp_host")
        return (v or "").strip() or env_cfg.LLAMACPP_HOST

    @property
    def llamacpp_chat_model(self) -> str:
        return self._get().get("llamacpp_chat_model") or ""

    @property
    def llamacpp_embedding_model(self) -> str:
        return self._get().get("llamacpp_embedding_model") or ""

    # ── Text Corrector dedicated backend ─────────────────────────────────────

    @property
    def text_correction_enabled(self) -> bool:
        v = self._get().get("text_correction_enabled")
        return bool(v) if v is not None else False

    @property
    def text_correction_backend(self) -> str:
        return self._get().get("text_correction_backend") or "ollama"

    @property
    def text_correction_model(self) -> str:
        return (self._get().get("text_correction_model") or "").strip()

    @property
    def text_correction_host(self) -> str:
        return (self._get().get("text_correction_host") or "").strip()

    @property
    def text_correction_api_key(self) -> str:
        return (self._get().get("text_correction_api_key") or "").strip()

    @property
    def embed_context_length(self) -> int:
        """Context-window size (tokens) for the active embedding model.
        Reads from DB first; falls back to model catalogue if not yet set."""
        v = self._get().get("embed_context_length")
        if v:
            return int(v)
        from app.services.ai_service import get_embed_context_length
        return get_embed_context_length(
            self.llamacpp_embedding_model if self.embedding_backend == "llamacpp" else self.embedding_model)

    @property
    def reranker_context_length(self) -> int:
        """Context-window size (tokens) for the active reranker model.
        Reads from DB first; falls back to model catalogue if not yet set."""
        v = self._get().get("reranker_context_length")
        if v:
            return int(v)
        from app.services.ai_service import get_reranker_context_length
        return get_reranker_context_length(self.reranker_model)

    @property
    def reranker_model(self) -> str:
        v = self._get().get("reranker_model")
        return (v or "").strip() or env_cfg.RERANKER_MODEL

    # ── Ollama connection ─────────────────────────────────────────────────────

    @property
    def ollama_host(self) -> str:
        """Primary Ollama URL. DB value takes precedence over .env OLLAMA_HOST."""
        v = self._get().get("ollama_host")
        return (v or "").strip() or env_cfg.OLLAMA_HOST

    @property
    def ollama_embed_host(self) -> str:
        """Secondary Ollama URL for embeddings only. Falls back to ollama_host."""
        v = self._get().get("ollama_embed_host")
        if v and v.strip():
            return v.strip()
        # Also check env fallback (OLLAMA_EMBED_HOST)
        return env_cfg.OLLAMA_EMBED_HOST.strip() or ""

    # ── HuggingFace ───────────────────────────────────────────────────────────

    @property
    def hf_token(self) -> str:
        v = self._get().get("hf_token")
        return (v or "").strip() or env_cfg.HF_TOKEN

    # ── Upload limits ─────────────────────────────────────────────────────────

    @property
    def max_upload_size_mb(self) -> int:
        v = self._get().get("max_upload_size_mb")
        return int(v) if v else env_cfg.MAX_UPLOAD_SIZE_MB

    # ── Vision / OCR ─────────────────────────────────────────────────────────

    @property
    def vision_ocr_engine(self) -> str:
        v = self._get().get("vision_ocr_engine")
        return (v or "").strip() or _os.getenv("VISION_OCR_ENGINE", "docling")

    @property
    def qwen_vl_model(self) -> str:
        v = self._get().get("qwen_vl_model")
        return (v or "").strip() or _os.getenv("QWEN_VL_MODEL", "qwen2.5vl:7b")

    @property
    def mistral_api_key(self) -> str:
        v = self._get().get("mistral_api_key")
        return (v or "").strip() or _os.getenv("MISTRAL_API_KEY", "")

    @property
    def mistral_ocr_model(self) -> str:
        v = self._get().get("mistral_ocr_model")
        return (v or "").strip() or _os.getenv("MISTRAL_OCR_MODEL", "mistral-ocr-latest")

    @property
    def mistral_vision_model(self) -> str:
        v = self._get().get("mistral_vision_model")
        return (v or "").strip() or _os.getenv("MISTRAL_VISION_MODEL", "pixtral-12b-2409")

    # ── OCR microservice URLs ─────────────────────────────────────────────────

    @property
    def easyocr_service_url(self) -> str:
        v = self._get().get("easyocr_service_url")
        return (v or "").strip() or _os.getenv("EASYOCR_SERVICE_URL", "http://svc-easyocr:8000")

    @property
    def tesseract_service_url(self) -> str:
        v = self._get().get("tesseract_service_url")
        return (v or "").strip() or _os.getenv("TESSERACT_SERVICE_URL", "http://svc-tesseract:8000")

    @property
    def surya_service_url(self) -> str:
        v = self._get().get("surya_service_url")
        return (v or "").strip() or _os.getenv("SURYA_SERVICE_URL", "http://svc-surya:8000")

    @property
    def doctr_service_url(self) -> str:
        v = self._get().get("doctr_service_url")
        return (v or "").strip() or _os.getenv("DOCTR_SERVICE_URL", "http://svc-doctr:8000")

    @property
    def mineru_service_url(self) -> str:
        v = self._get().get("mineru_service_url")
        return (v or "").strip() or _os.getenv("MINERU_SERVICE_URL", "http://svc-mineru:8000")

    @property
    def docling_service_url(self) -> str:
        v = self._get().get("docling_service_url")
        return (v or "").strip() or _os.getenv("DOCLING_SERVICE_URL", "http://svc-docling:8000")

    @property
    def pandoc_service_url(self) -> str:
        v = self._get().get("pandoc_service_url")
        return (v or "").strip() or _os.getenv("PANDOC_SERVICE_URL", "http://svc-pandoc:8000")

    def chunk_settings_for_model(self, model_name: str | None = None) -> tuple[int, int]:
        name = (model_name or self.default_model or "").lower()
        if any(tag in name for tag in ['70b', '14b', 'phi-4', 'command', 'nemo', 'deepseek', 'qwen2.5', 'qwen3.5']):
            return 1600, 320
        if any(tag in name for tag in ['8b', '12b', 'phi3', 'phi-3', 'mistral', 'gemma', 'llama3.1', 'codellama', 'llama3.2']):
            return 1200, 240
        return 1000, 200


runtime_cfg = _RuntimeConfig()
