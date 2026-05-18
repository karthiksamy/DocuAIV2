from sqlalchemy import Column, Integer, String, Text, DateTime, Boolean
from sqlalchemy.sql import func
from app.core.database import Base


class AppSettings(Base):
    __tablename__ = "app_settings"

    id = Column(Integer, primary_key=True, default=1)
    app_name = Column(String(100), nullable=False, default="DocuAI")
    tagline = Column(String(255), nullable=True, default="Your documents, intelligently understood.")
    logo_url = Column(String(500), nullable=True)
    favicon_url = Column(String(500), nullable=True)
    primary_color = Column(String(20), nullable=False, default="#7C6AF5")
    support_email = Column(String(255), nullable=True)
    password_expiry_days = Column(Integer, nullable=False, default=90)  # 0 = disabled
    # AI configuration
    default_model = Column(String(200), nullable=True)          # None → use .env DEFAULT_MODEL
    embedding_model = Column(String(200), nullable=True)        # None → use .env EMBEDDING_MODEL
    chunk_size = Column(Integer, nullable=False, default=1000)
    chunk_overlap = Column(Integer, nullable=False, default=200)
    embed_dim = Column(Integer, nullable=False, default=768)    # dimension of current embedding model
    chunking_strategy = Column(String(20), nullable=False, default="recursive")  # fixed, recursive, sentence
    ocr_engine = Column(String(50), nullable=False, default="easyocr")           # admin-selectable OCR engine
    llm_context_size = Column(Integer, nullable=False, default=8192)             # Ollama num_ctx (context window)
    embed_context_length = Column(Integer, nullable=True)                        # embedding model context window; NULL → auto from catalogue
    reranker_context_length = Column(Integer, nullable=True)                     # reranker model context window; NULL → auto from catalogue
    system_prompt = Column(Text, nullable=True)                                  # None → use hardcoded default
    llm_correction_enabled = Column(Boolean, nullable=False, default=False)      # Stage 4 OCR correction toggle
    # Per-function backend selection: "ollama" | "vllm"
    chat_backend = Column(String(20), nullable=False, default="ollama")
    embedding_backend = Column(String(20), nullable=False, default="ollama")
    correction_backend = Column(String(20), nullable=False, default="ollama")
    # vLLM server configuration
    vllm_host = Column(String(500), nullable=True)                               # None → use .env VLLM_HOST
    vllm_chat_model = Column(String(200), nullable=True)                         # HuggingFace model ID for chat
    vllm_embedding_model = Column(String(200), nullable=True)                    # HuggingFace model ID for embeddings
    
    # Reranker model (sentence_transformers CrossEncoder from HuggingFace)
    reranker_model = Column(String(200), nullable=True)            # None → use .env RERANKER_MODEL

    # AnythingLLM server configuration
    anythingllm_host = Column(String(500), nullable=True)
    anythingllm_api_key = Column(String(500), nullable=True)
    anythingllm_chat_model = Column(String(200), nullable=True)
    anythingllm_embedding_model = Column(String(200), nullable=True)

    # LocalAI — OpenAI-compatible Docker service (profile: localai)
    localai_host = Column(String(500), nullable=True)
    localai_api_key = Column(String(500), nullable=True)
    localai_chat_model = Column(String(200), nullable=True)
    localai_embedding_model = Column(String(200), nullable=True)

    # LM Studio — OpenAI-compatible desktop app (host-based)
    lmstudio_host = Column(String(500), nullable=True)
    lmstudio_api_key = Column(String(500), nullable=True)
    lmstudio_chat_model = Column(String(200), nullable=True)
    lmstudio_embedding_model = Column(String(200), nullable=True)

    # llama.cpp server — lightweight OpenAI-compatible server (host-based)
    llamacpp_host = Column(String(500), nullable=True)
    llamacpp_chat_model = Column(String(200), nullable=True)
    llamacpp_embedding_model = Column(String(200), nullable=True)

    # ── Text Corrector dedicated backend ─────────────────────────────────────
    # Completely independent from correction_backend (document indexing pipeline).
    # Admin can point this at a different model/server optimised for correction.
    text_correction_enabled = Column(Boolean, nullable=False, default=False)
    text_correction_backend = Column(String(20), nullable=False, default="ollama")
    text_correction_model = Column(String(200), nullable=True)
    text_correction_host = Column(String(500), nullable=True)
    text_correction_api_key = Column(String(500), nullable=True)

    # ── Feature access per role (user / viewer) ───────────────────────────────
    letter_assist_for_user   = Column(Boolean, nullable=False, default=True)
    letter_assist_for_viewer = Column(Boolean, nullable=False, default=True)
    doc_gen_for_user         = Column(Boolean, nullable=False, default=True)
    doc_gen_for_viewer       = Column(Boolean, nullable=False, default=True)

    # ── Ollama connection (overrides .env) ────────────────────────────────────
    ollama_host       = Column(String(500), nullable=True)   # None → use .env OLLAMA_HOST
    ollama_embed_host = Column(String(500), nullable=True)   # None → same as ollama_host

    # ── HuggingFace token ─────────────────────────────────────────────────────
    hf_token = Column(String(500), nullable=True)            # None → use .env HF_TOKEN

    # ── Upload limits ─────────────────────────────────────────────────────────
    max_upload_size_mb = Column(Integer, nullable=True)      # None → use .env MAX_UPLOAD_SIZE_MB

    # ── Vision / OCR settings ─────────────────────────────────────────────────
    vision_ocr_engine   = Column(String(50),  nullable=True) # None → use .env VISION_OCR_ENGINE
    qwen_vl_model       = Column(String(200), nullable=True) # None → use .env QWEN_VL_MODEL
    mistral_api_key     = Column(String(500), nullable=True) # None → use .env MISTRAL_API_KEY
    mistral_ocr_model   = Column(String(200), nullable=True) # None → use .env MISTRAL_OCR_MODEL
    mistral_vision_model= Column(String(200), nullable=True) # None → use .env MISTRAL_VISION_MODEL

    # ── OCR microservice URLs (override .env) ─────────────────────────────────
    easyocr_service_url   = Column(String(500), nullable=True)
    tesseract_service_url = Column(String(500), nullable=True)
    surya_service_url     = Column(String(500), nullable=True)
    doctr_service_url     = Column(String(500), nullable=True)
    mineru_service_url    = Column(String(500), nullable=True)
    docling_service_url   = Column(String(500), nullable=True)
    pandoc_service_url    = Column(String(500), nullable=True)

    updated_at = Column(DateTime(timezone=True), onupdate=func.now())
