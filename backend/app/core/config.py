from pydantic_settings import BaseSettings
from typing import Optional


class Settings(BaseSettings):
    # App
    APP_NAME: str = "DocuAI"
    DEBUG: bool = False

    # Database
    POSTGRES_USER: str
    POSTGRES_PASSWORD: str
    POSTGRES_DB: str
    POSTGRES_HOST: str
    POSTGRES_PORT: int

    # Redis
    REDIS_URL: str = "redis://localhost:6379"

    # Security
    SECRET_KEY: str = "change-this-secret-key"
    ALGORITHM: str = "HS256"
    ACCESS_TOKEN_EXPIRE_MINUTES: int = 60
    REFRESH_TOKEN_EXPIRE_DAYS: int = 7
    INTERNAL_API_TOKEN: str = "change-this-internal-token"

    # AI — Ollama (used for chat, embedding, and OCR correction)
    OLLAMA_HOST: str = "http://localhost:11434"
    DEFAULT_MODEL: str = "llama3.2"
    EMBEDDING_MODEL: str = "qllama/bge-large-en-v1.5:latest"

    # Optional second Ollama instance for embeddings only.
    # Leave blank to share OLLAMA_HOST for both chat and embedding.
    OLLAMA_EMBED_HOST: str = ""

    # vLLM — OpenAI-compatible inference server (optional)
    # Start with: docker compose --profile vllm up
    VLLM_HOST: str = "http://host.docker.internal:8000"
    HF_TOKEN: str = ""

    # LocalAI — OpenAI-compatible local inference server (Docker, CPU+GPU)
    # Start with: docker compose --profile localai up
    LOCALAI_HOST: str = "http://svc-localai:8080"

    # LM Studio — OpenAI-compatible desktop app server (host-based)
    # Start LM Studio → Local Server → Start server, then set URL in Admin
    LMSTUDIO_HOST: str = ""

    # llama.cpp — lightweight OpenAI-compatible HTTP server (host-based)
    # Run: ./llama-server -m model.gguf --port 8081
    LLAMACPP_HOST: str = ""

    # Reranker — open-source cross-encoder for final RAG precision pass
    # Options: mixedbread-ai/mxbai-rerank-large-v1  |  jina-ai/jina-reranker-v2-base-multilingual
    RERANKER_MODEL: str = "mixedbread-ai/mxbai-rerank-large-v1"

    # Files
    UPLOAD_DIR: str = "./uploads"
    MAX_UPLOAD_SIZE_MB: int = 100

    # CORS
    FRONTEND_URL: str = "http://localhost:3000"

    class Config:
        env_file = ".env"
        extra = "ignore"


settings = Settings()
