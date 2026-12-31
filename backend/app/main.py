from contextlib import asynccontextmanager
from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.staticfiles import StaticFiles
from fastapi.responses import JSONResponse
import os

from app.core.config import settings
from app.core.database import engine, Base
from app.core.logging_config import configure_logging
configure_logging()
from app.services.vector_store import ensure_schema
ensure_schema()

from app.api import auth, documents, chat, users, admin, export, cloud_sources, extraction
from app.api.data_analysis import router as data_analysis_router
from app.api.websources import router as web_sources_router
from app.api import models as models_api
from app.api.divisions import router as divisions_router
from app.api.settings import router as settings_router
from app.api.letter_assist import router as letter_assist_router
from app.api.doc_gen import router as doc_gen_router
from app.api.text_corrector import router as text_corrector_router
from app.api.search import router as search_router
from app.api.analytics import router as analytics_router
from app.api.audit_log import router as audit_log_router
from app.api.knowledge_base import router as knowledge_base_router
from app.api.notifications import router as notifications_router
from app.api.compare import router as compare_router
from app.models.settings import AppSettings  # ensure table is created
from app.models.graph import Entity, Relationship  # ensure graph tables are created
from app.models.letter import LetterSession, LetterMessage, LetterTemplate  # ensure letter tables are created
from app.models.doc_gen import DocGenHistory  # ensure doc_gen_history table is created
from app.models.text_correction import TextCorrectionJob  # ensure table is created
from app.models.document import DocumentVersion, DocumentAccess, KnowledgeGap  # new models
from app.models.audit import AuditLog  # audit log
from app.models.knowledge_base import KBArticle  # knowledge base
from app.models.notification import Notification  # in-app notifications
from app.models.data_analysis import ExcelDataset, ExcelSheet, ValidationRule  # Excel data analysis


@asynccontextmanager
async def lifespan(app: FastAPI):
    async with engine.begin() as conn:
        try:
            await conn.run_sync(Base.metadata.create_all)
        except Exception as _e:
            import structlog as _sl
            _sl.get_logger().warning("create_all skipped (table already exists)", error=str(_e))
        # Safe ALTER TABLE migrations for new columns
        for stmt in [
            "ALTER TABLE documents ADD COLUMN IF NOT EXISTS unclear_pages TEXT",
            "ALTER TABLE chat_sessions ADD COLUMN IF NOT EXISTS is_archived BOOLEAN DEFAULT FALSE",
            "ALTER TABLE app_settings ADD COLUMN IF NOT EXISTS chunking_strategy VARCHAR(20) DEFAULT 'recursive'",
            "ALTER TABLE app_settings ADD COLUMN IF NOT EXISTS ocr_engine VARCHAR(50) DEFAULT 'easyocr'",
            "ALTER TABLE app_settings ADD COLUMN IF NOT EXISTS llm_context_size INTEGER DEFAULT 8192",
            "ALTER TABLE app_settings ADD COLUMN IF NOT EXISTS embed_context_length INTEGER",
            "ALTER TABLE app_settings ADD COLUMN IF NOT EXISTS reranker_context_length INTEGER",
            "ALTER TABLE app_settings ADD COLUMN IF NOT EXISTS system_prompt TEXT",
            "ALTER TABLE app_settings ADD COLUMN IF NOT EXISTS llm_correction_enabled BOOLEAN DEFAULT FALSE",
            "ALTER TABLE app_settings ADD COLUMN IF NOT EXISTS chat_backend VARCHAR(20) DEFAULT 'ollama'",
            "ALTER TABLE app_settings ADD COLUMN IF NOT EXISTS embedding_backend VARCHAR(20) DEFAULT 'ollama'",
            "ALTER TABLE app_settings ADD COLUMN IF NOT EXISTS correction_backend VARCHAR(20) DEFAULT 'ollama'",
            "ALTER TABLE app_settings ADD COLUMN IF NOT EXISTS vllm_host VARCHAR(500)",
            "ALTER TABLE app_settings ADD COLUMN IF NOT EXISTS vllm_chat_model VARCHAR(200)",
            "ALTER TABLE app_settings ADD COLUMN IF NOT EXISTS vllm_embedding_model VARCHAR(200)",
            "ALTER TABLE app_settings ADD COLUMN IF NOT EXISTS anythingllm_host VARCHAR(500)",
            "ALTER TABLE app_settings ADD COLUMN IF NOT EXISTS anythingllm_api_key VARCHAR(500)",
            "ALTER TABLE app_settings ADD COLUMN IF NOT EXISTS anythingllm_chat_model VARCHAR(200)",
            "ALTER TABLE app_settings ADD COLUMN IF NOT EXISTS anythingllm_embedding_model VARCHAR(200)",
            "ALTER TABLE app_settings ADD COLUMN IF NOT EXISTS localai_host VARCHAR(500)",
            "ALTER TABLE app_settings ADD COLUMN IF NOT EXISTS localai_api_key VARCHAR(500)",
            "ALTER TABLE app_settings ADD COLUMN IF NOT EXISTS localai_chat_model VARCHAR(200)",
            "ALTER TABLE app_settings ADD COLUMN IF NOT EXISTS localai_embedding_model VARCHAR(200)",
            "ALTER TABLE app_settings ADD COLUMN IF NOT EXISTS lmstudio_host VARCHAR(500)",
            "ALTER TABLE app_settings ADD COLUMN IF NOT EXISTS lmstudio_api_key VARCHAR(500)",
            "ALTER TABLE app_settings ADD COLUMN IF NOT EXISTS lmstudio_chat_model VARCHAR(200)",
            "ALTER TABLE app_settings ADD COLUMN IF NOT EXISTS lmstudio_embedding_model VARCHAR(200)",
            "ALTER TABLE app_settings ADD COLUMN IF NOT EXISTS llamacpp_host VARCHAR(500)",
            "ALTER TABLE app_settings ADD COLUMN IF NOT EXISTS llamacpp_chat_model VARCHAR(200)",
            "ALTER TABLE app_settings ADD COLUMN IF NOT EXISTS llamacpp_embedding_model VARCHAR(200)",
            "ALTER TABLE app_settings ADD COLUMN IF NOT EXISTS reranker_model VARCHAR(200)",
            # LetterAssist tables
            "CREATE TABLE IF NOT EXISTS letter_sessions (id SERIAL PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), title VARCHAR(500), is_active BOOLEAN DEFAULT TRUE, created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ)",
            "CREATE TABLE IF NOT EXISTS letter_messages (id SERIAL PRIMARY KEY, session_id INTEGER NOT NULL REFERENCES letter_sessions(id) ON DELETE CASCADE, role VARCHAR(20) NOT NULL, content TEXT NOT NULL, attachment_name VARCHAR(500), created_at TIMESTAMPTZ DEFAULT NOW())",
            "CREATE TABLE IF NOT EXISTS letter_templates (id SERIAL PRIMARY KEY, name VARCHAR(200) NOT NULL, category VARCHAR(100) NOT NULL, description VARCHAR(500), body TEXT NOT NULL, is_active BOOLEAN DEFAULT TRUE, created_by INTEGER NOT NULL REFERENCES users(id), created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ)",
            # Feature access toggles for user / viewer roles
            "ALTER TABLE app_settings ADD COLUMN IF NOT EXISTS letter_assist_for_user BOOLEAN DEFAULT TRUE",
            "ALTER TABLE app_settings ADD COLUMN IF NOT EXISTS letter_assist_for_viewer BOOLEAN DEFAULT TRUE",
            "ALTER TABLE app_settings ADD COLUMN IF NOT EXISTS doc_gen_for_user BOOLEAN DEFAULT TRUE",
            "ALTER TABLE app_settings ADD COLUMN IF NOT EXISTS doc_gen_for_viewer BOOLEAN DEFAULT TRUE",
            "ALTER TABLE letter_templates ADD COLUMN IF NOT EXISTS logo_left VARCHAR(500)",
            "ALTER TABLE letter_templates ADD COLUMN IF NOT EXISTS logo_center VARCHAR(500)",
            "ALTER TABLE letter_templates ADD COLUMN IF NOT EXISTS logo_right VARCHAR(500)",
            "ALTER TABLE letter_templates ADD COLUMN IF NOT EXISTS org_header TEXT",
            # LetterAssist session-level document/template context
            "ALTER TABLE letter_sessions ADD COLUMN IF NOT EXISTS draft_text TEXT",
            "ALTER TABLE letter_sessions ADD COLUMN IF NOT EXISTS draft_name VARCHAR(500)",
            "ALTER TABLE letter_sessions ADD COLUMN IF NOT EXISTS session_template_id INTEGER REFERENCES letter_templates(id) ON DELETE SET NULL",
            # DocGen history table
            "CREATE TABLE IF NOT EXISTS doc_gen_history (id SERIAL PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), title VARCHAR(500), prompt TEXT NOT NULL, format VARCHAR(20) NOT NULL, content TEXT, filename VARCHAR(500), created_at TIMESTAMPTZ DEFAULT NOW())",
            "ALTER TABLE doc_gen_history ADD COLUMN IF NOT EXISTS is_pinned BOOLEAN DEFAULT FALSE",
            # Text Corrector jobs table
            """CREATE TABLE IF NOT EXISTS text_correction_jobs (
                id SERIAL PRIMARY KEY,
                owner_id INTEGER NOT NULL REFERENCES users(id),
                original_filename VARCHAR(500) NOT NULL,
                original_file_path VARCHAR(1000),
                file_type VARCHAR(50),
                file_size BIGINT,
                page_count INTEGER,
                status VARCHAR(20) NOT NULL DEFAULT 'pending',
                error_message VARCHAR(1000),
                llm_correction_applied BOOLEAN NOT NULL DEFAULT FALSE,
                output_pdf_path VARCHAR(1000),
                output_docx_path VARCHAR(1000),
                output_txt_path VARCHAR(1000),
                created_at TIMESTAMPTZ DEFAULT NOW(),
                updated_at TIMESTAMPTZ
            )""",
            # Text Corrector settings columns
            "ALTER TABLE app_settings ADD COLUMN IF NOT EXISTS text_correction_enabled BOOLEAN DEFAULT FALSE",
            "ALTER TABLE app_settings ADD COLUMN IF NOT EXISTS text_correction_backend VARCHAR(20) DEFAULT 'ollama'",
            "ALTER TABLE app_settings ADD COLUMN IF NOT EXISTS text_correction_model VARCHAR(200)",
            "ALTER TABLE app_settings ADD COLUMN IF NOT EXISTS text_correction_host VARCHAR(500)",
            "ALTER TABLE app_settings ADD COLUMN IF NOT EXISTS text_correction_api_key VARCHAR(500)",
            # Ollama connection — DB-overridable (no .env edit needed)
            "ALTER TABLE app_settings ADD COLUMN IF NOT EXISTS ollama_host VARCHAR(500)",
            "ALTER TABLE app_settings ADD COLUMN IF NOT EXISTS ollama_embed_host VARCHAR(500)",
            # HuggingFace token
            "ALTER TABLE app_settings ADD COLUMN IF NOT EXISTS hf_token VARCHAR(500)",
            # Upload limits
            "ALTER TABLE app_settings ADD COLUMN IF NOT EXISTS max_upload_size_mb INTEGER",
            # Vision / OCR settings
            "ALTER TABLE app_settings ADD COLUMN IF NOT EXISTS vision_ocr_engine VARCHAR(50)",
            "ALTER TABLE app_settings ADD COLUMN IF NOT EXISTS qwen_vl_model VARCHAR(200)",
            "ALTER TABLE app_settings ADD COLUMN IF NOT EXISTS mistral_api_key VARCHAR(500)",
            "ALTER TABLE app_settings ADD COLUMN IF NOT EXISTS mistral_ocr_model VARCHAR(200)",
            "ALTER TABLE app_settings ADD COLUMN IF NOT EXISTS mistral_vision_model VARCHAR(200)",
            # OCR microservice URLs
            "ALTER TABLE app_settings ADD COLUMN IF NOT EXISTS easyocr_service_url VARCHAR(500)",
            "ALTER TABLE app_settings ADD COLUMN IF NOT EXISTS tesseract_service_url VARCHAR(500)",
            "ALTER TABLE app_settings ADD COLUMN IF NOT EXISTS surya_service_url VARCHAR(500)",
            "ALTER TABLE app_settings ADD COLUMN IF NOT EXISTS doctr_service_url VARCHAR(500)",
            "ALTER TABLE app_settings ADD COLUMN IF NOT EXISTS mineru_service_url VARCHAR(500)",
            "ALTER TABLE app_settings ADD COLUMN IF NOT EXISTS docling_service_url VARCHAR(500)",
            "ALTER TABLE app_settings ADD COLUMN IF NOT EXISTS pandoc_service_url VARCHAR(500)",
            # Three-tier RBAC
            "ALTER TABLE users ADD COLUMN IF NOT EXISTS division_id INTEGER REFERENCES divisions(id) ON DELETE SET NULL",
            # Document versioning + expiry + duplicate detection
            "ALTER TABLE documents ADD COLUMN IF NOT EXISTS version_number INTEGER DEFAULT 1",
            "ALTER TABLE documents ADD COLUMN IF NOT EXISTS summary TEXT",
            "ALTER TABLE documents ADD COLUMN IF NOT EXISTS content_hash VARCHAR(64)",
            "ALTER TABLE documents ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ",
            "ALTER TABLE documents ADD COLUMN IF NOT EXISTS is_expired BOOLEAN DEFAULT FALSE",
            # Web source scheduled recrawl
            "ALTER TABLE web_sources ADD COLUMN IF NOT EXISTS recrawl_interval_hours INTEGER",
            "ALTER TABLE web_sources ADD COLUMN IF NOT EXISTS last_crawled_at TIMESTAMPTZ",
            # Document versions table
            """CREATE TABLE IF NOT EXISTS document_versions (
                id SERIAL PRIMARY KEY,
                document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
                version_number INTEGER NOT NULL,
                filename VARCHAR(500) NOT NULL,
                file_path VARCHAR(1000) NOT NULL,
                file_size INTEGER,
                page_count INTEGER,
                chunk_count INTEGER,
                index_status VARCHAR(20) DEFAULT 'indexed',
                created_by INTEGER REFERENCES users(id),
                created_at TIMESTAMPTZ DEFAULT NOW()
            )""",
            # Per-document access control
            """CREATE TABLE IF NOT EXISTS document_access (
                id SERIAL PRIMARY KEY,
                document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
                user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                can_read BOOLEAN DEFAULT TRUE,
                can_chat BOOLEAN DEFAULT TRUE,
                granted_by INTEGER REFERENCES users(id),
                created_at TIMESTAMPTZ DEFAULT NOW(),
                UNIQUE(document_id, user_id)
            )""",
            # Knowledge gap tracking
            """CREATE TABLE IF NOT EXISTS knowledge_gaps (
                id SERIAL PRIMARY KEY,
                query TEXT NOT NULL,
                user_id INTEGER REFERENCES users(id),
                division_id INTEGER REFERENCES divisions(id),
                max_score FLOAT,
                result_count INTEGER DEFAULT 0,
                is_resolved BOOLEAN DEFAULT FALSE,
                resolution_note TEXT,
                created_at TIMESTAMPTZ DEFAULT NOW()
            )""",
            # ── Audit Log (Feature 8) ─────────────────────────────────────────────
            """CREATE TABLE IF NOT EXISTS audit_logs (
                id SERIAL PRIMARY KEY,
                user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
                username VARCHAR(100),
                action VARCHAR(100) NOT NULL,
                resource_type VARCHAR(50),
                resource_id INTEGER,
                resource_name VARCHAR(500),
                details JSONB,
                ip_address VARCHAR(50),
                created_at TIMESTAMPTZ DEFAULT NOW()
            )""",
            "CREATE INDEX IF NOT EXISTS ix_audit_logs_action ON audit_logs(action)",
            "CREATE INDEX IF NOT EXISTS ix_audit_logs_created_at ON audit_logs(created_at DESC)",
            # ── Knowledge Base (Feature 7) ────────────────────────────────────────
            """CREATE TABLE IF NOT EXISTS kb_articles (
                id SERIAL PRIMARY KEY,
                question TEXT NOT NULL,
                answer TEXT NOT NULL,
                tags JSONB DEFAULT '[]',
                division_id INTEGER REFERENCES divisions(id) ON DELETE SET NULL,
                source_session_id INTEGER REFERENCES chat_sessions(id) ON DELETE SET NULL,
                is_active BOOLEAN DEFAULT TRUE,
                view_count INTEGER DEFAULT 0,
                created_by INTEGER NOT NULL REFERENCES users(id),
                created_at TIMESTAMPTZ DEFAULT NOW(),
                updated_at TIMESTAMPTZ
            )""",
            # ── Notifications (Feature 9) ─────────────────────────────────────────
            """CREATE TABLE IF NOT EXISTS notifications (
                id SERIAL PRIMARY KEY,
                user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                type VARCHAR(50) NOT NULL,
                title VARCHAR(200) NOT NULL,
                message TEXT NOT NULL,
                link VARCHAR(500),
                is_read BOOLEAN DEFAULT FALSE,
                created_at TIMESTAMPTZ DEFAULT NOW()
            )""",
            "CREATE INDEX IF NOT EXISTS ix_notifications_user_id ON notifications(user_id)",
            # ── Document auto-classification columns (Feature 2) ──────────────────
            "ALTER TABLE documents ADD COLUMN IF NOT EXISTS doc_classification VARCHAR(100)",
            "ALTER TABLE documents ADD COLUMN IF NOT EXISTS classification_confidence FLOAT",
            # ── Document health score columns (Feature 3) ─────────────────────────
            "ALTER TABLE documents ADD COLUMN IF NOT EXISTS health_score INTEGER",
            "ALTER TABLE documents ADD COLUMN IF NOT EXISTS health_issues JSONB",
            "ALTER TABLE documents ADD COLUMN IF NOT EXISTS health_checked_at TIMESTAMPTZ",
            # ── Excel Data Analysis ───────────────────────────────────────────────
            """CREATE TABLE IF NOT EXISTS excel_datasets (
                id SERIAL PRIMARY KEY,
                owner_id INTEGER NOT NULL REFERENCES users(id),
                division_id INTEGER REFERENCES divisions(id) ON DELETE SET NULL,
                original_filename VARCHAR(500) NOT NULL,
                file_path VARCHAR(1000) NOT NULL,
                file_size INTEGER,
                sheet_count INTEGER DEFAULT 0,
                description TEXT,
                tags JSONB DEFAULT '[]',
                created_at TIMESTAMPTZ DEFAULT NOW(),
                updated_at TIMESTAMPTZ
            )""",
            """CREATE TABLE IF NOT EXISTS excel_sheets (
                id SERIAL PRIMARY KEY,
                dataset_id INTEGER NOT NULL REFERENCES excel_datasets(id) ON DELETE CASCADE,
                sheet_name VARCHAR(200) NOT NULL,
                row_count INTEGER DEFAULT 0,
                col_count INTEGER DEFAULT 0,
                headers JSONB DEFAULT '[]',
                stats JSONB DEFAULT '{}',
                sample_data JSONB DEFAULT '[]',
                parse_error TEXT,
                created_at TIMESTAMPTZ DEFAULT NOW()
            )""",
            "CREATE INDEX IF NOT EXISTS ix_excel_datasets_owner ON excel_datasets(owner_id)",
            "CREATE INDEX IF NOT EXISTS ix_excel_datasets_division ON excel_datasets(division_id)",
            """CREATE TABLE IF NOT EXISTS validation_rules (
                id          SERIAL PRIMARY KEY,
                dataset_id  INTEGER NOT NULL REFERENCES excel_datasets(id) ON DELETE CASCADE,
                sheet_name  VARCHAR(200) NOT NULL,
                column_name VARCHAR(500) NOT NULL,
                rule_type   VARCHAR(50)  NOT NULL,
                params      JSONB DEFAULT '{}',
                created_at  TIMESTAMPTZ DEFAULT NOW()
            )""",
            "CREATE INDEX IF NOT EXISTS ix_validation_rules_dataset ON validation_rules(dataset_id)",
        ]:
            try:
                await conn.execute(__import__('sqlalchemy').text(stmt))
            except Exception:
                pass
    os.makedirs(settings.UPLOAD_DIR, exist_ok=True)

    from app.bootstrap import ensure_admin
    await ensure_admin()

    try:
        ensure_schema()
    except Exception as e:
        import structlog
        structlog.get_logger().warning(
            "pgvector schema init failed at startup", error=str(e)
        )

    # Pre-warm the cross-encoder reranker so the first chat request doesn't wait for model load.
    try:
        import asyncio as _asyncio
        from app.services.pdf_service import _get_reranker
        await _asyncio.to_thread(_get_reranker)
        import structlog as _sl
        _sl.get_logger().info("Retrieval pipeline ready: vector ANN + FTS + RRF + mxbai reranker")
    except Exception as e:
        import structlog as _sl
        _sl.get_logger().warning("Reranker pre-warm skipped", error=str(e))

    # Pre-warm the default Ollama chat model so the first user request never waits for a
    # cold GPU model load. Posting messages:[] with keep_alive:-1 loads the model into VRAM
    # and instructs Ollama to keep it resident indefinitely.
    try:
        import httpx as _httpx
        import structlog as _sl2
        from app.core.config import settings as _cfg
        from app.core.runtime_config import runtime_cfg as _rtcfg
        _model = _rtcfg.default_model
        async with _httpx.AsyncClient(timeout=120) as _hc:
            await _hc.post(
                f"{_cfg.OLLAMA_HOST}/api/chat",
                json={
                    "model": _model,
                    "messages": [],
                    "keep_alive": -1,
                    "options": {"num_ctx": _rtcfg.llm_context_size},
                },
            )
        _sl2.get_logger().info("Ollama model pre-warmed", model=_model)
    except Exception as _e:
        import structlog as _sl2
        _sl2.get_logger().warning("Ollama pre-warm skipped (will load on first request)", error=str(_e))

    yield
    await engine.dispose()


# Disable interactive API docs in production to prevent endpoint discovery
_docs_url = "/api/docs" if settings.DEBUG else None
_redoc_url = "/api/redoc" if settings.DEBUG else None
_openapi_url = "/api/openapi.json" if settings.DEBUG else None

app = FastAPI(
    title="DocuAI - Intelligent Document Chat",
    description="AI-powered document analysis and chat system",
    version="1.0.0",
    lifespan=lifespan,
    docs_url=_docs_url,
    redoc_url=_redoc_url,
    openapi_url=_openapi_url,
)

# ── Gateway protection middleware ────────────────────────────────────────────
# Every request that legitimately passes through Nginx carries the
# X-Internal-Token header (added by nginx.conf, stripped from incoming
# requests so it cannot be spoofed).  Any request missing or forging the
# header is rejected here before it reaches any route handler.
_EXEMPT_PATHS = {"/api/health"}

@app.middleware("http")
async def require_internal_token(request: Request, call_next):
    path = request.url.path
    # Skip OPTIONS (CORS preflight) and exempt paths
    if request.method == "OPTIONS" or path in _EXEMPT_PATHS:
        return await call_next(request)
    # Only protect /api/* routes
    if path.startswith("/api/"):
        token = request.headers.get("X-Internal-Token", "")
        if token != settings.INTERNAL_API_TOKEN:
            return JSONResponse(
                status_code=403,
                content={"detail": "Direct API access is not permitted. Use the application."},
            )
    return await call_next(request)

# ── CORS ─────────────────────────────────────────────────────────────────────
@app.options("/{full_path:path}")
async def preflight_handler(request: Request):
    return {}

app.add_middleware(
    CORSMiddleware,
    allow_origins=[settings.FRONTEND_URL, "http://localhost:3000", "http://localhost:5173"],
    allow_credentials=True,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type", "X-Internal-Token"],
)
app.add_middleware(GZipMiddleware, minimum_size=1000)

# ── Static uploads ────────────────────────────────────────────────────────────
os.makedirs(settings.UPLOAD_DIR, exist_ok=True)
app.mount("/uploads", StaticFiles(directory=settings.UPLOAD_DIR), name="uploads")

# ── Routers ───────────────────────────────────────────────────────────────────
app.include_router(auth.router,           prefix="/api/auth",       tags=["Authentication"])
app.include_router(users.router,          prefix="/api/users",      tags=["Users"])
app.include_router(documents.router,      prefix="/api/documents",  tags=["Documents"])
app.include_router(chat.router,           prefix="/api/chat",       tags=["Chat"])
app.include_router(models_api.router,     prefix="/api/models",     tags=["Models"])
app.include_router(admin.router,          prefix="/api/admin",      tags=["Admin"])
app.include_router(export.router,         prefix="/api/export",     tags=["Export"])
app.include_router(web_sources_router,    prefix="/api/web-sources",tags=["Web Sources"])
app.include_router(divisions_router,      prefix="/api/divisions",  tags=["Divisions"])
app.include_router(settings_router,       prefix="/api/settings",   tags=["Settings"])
app.include_router(cloud_sources.router,  prefix="/api/cloud-sources",  tags=["Cloud Sources"])
app.include_router(extraction.router,     prefix="/api/extraction",    tags=["Extraction"])
app.include_router(letter_assist_router,  prefix="/api/letter-assist",   tags=["LetterAssist"])
app.include_router(doc_gen_router,        prefix="/api/doc-gen",         tags=["DocGen"])
app.include_router(text_corrector_router, prefix="/api/text-corrector",  tags=["TextCorrector"])
app.include_router(search_router,         prefix="/api/search",          tags=["Search"])
app.include_router(analytics_router,      prefix="/api/analytics",       tags=["Analytics"])
app.include_router(audit_log_router,      prefix="/api/audit",           tags=["Audit"])
app.include_router(knowledge_base_router, prefix="/api/kb",              tags=["Knowledge Base"])
app.include_router(notifications_router,  prefix="/api/notifications",   tags=["Notifications"])
app.include_router(compare_router,        prefix="/api/compare",         tags=["Compare"])
app.include_router(data_analysis_router,  prefix="/api/data-analysis",   tags=["Data Analysis"])


@app.get("/api/health")
async def health_check():
    return {"status": "healthy", "version": "1.0.0"}
