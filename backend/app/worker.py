import asyncio
import os
import structlog

from celery import Celery, chain
from celery.exceptions import Ignore
from celery.signals import worker_ready, setup_logging as celery_setup_logging

from app.core.config import settings
from app.core.logging_config import configure_logging

logger = structlog.get_logger()


@celery_setup_logging.connect
def _configure_worker_logging(**kwargs):
    """
    Called by Celery before it installs its own log handlers.
    We configure structlog here so it routes through stdlib logging,
    which Celery then handles natively — no more WARNING/MainProcess wrapping.
    """
    configure_logging()

# ─────────────────────────────────────────────────────────────
# Celery app
# ─────────────────────────────────────────────────────────────

celery_app = Celery(
    "docuai",
    broker=settings.REDIS_URL,
    backend=settings.REDIS_URL,
)

celery_app.conf.update(
    task_serializer="json",
    result_serializer="json",
    accept_content=["json"],
    timezone="UTC",
    enable_utc=True,

    task_track_started=True,
    task_acks_late=True,

    worker_prefetch_multiplier=1,
    worker_max_tasks_per_child=1,
    worker_concurrency=1,

    task_time_limit=1800,
    task_soft_time_limit=1500,
    task_reject_on_worker_lost=True,

    result_expires=86400,

    broker_connection_retry_on_startup=True,
    # Redis hands an unfinished task out again after this long (default 1 hour),
    # which would process a long scanned PDF twice.
    broker_transport_options={"visibility_timeout": 6 * 3600},

    # Defaults
    task_max_retries=3,
    task_default_retry_delay=30,
)

# ─────────────────────────────────────────────────────────────
# Helpers
# ─────────────────────────────────────────────────────────────
def _cleanup():
    import gc
    gc.collect()

    try:
        import torch
        if torch.cuda.is_available():
            torch.cuda.empty_cache()
            torch.cuda.ipc_collect()
    except Exception:
        pass

def _run(coro):
    """Run async from sync Celery task."""
    try:
        loop = asyncio.get_event_loop()
        if loop.is_closed():
            raise RuntimeError
    except RuntimeError:
        loop = asyncio.new_event_loop()
        asyncio.set_event_loop(loop)
    return loop.run_until_complete(coro)


def _document_exists(document_id: int) -> bool:
    """False only when the row is definitely gone; a DB error counts as existing."""
    import psycopg2
    try:
        conn = psycopg2.connect(
            host=settings.POSTGRES_HOST, port=int(settings.POSTGRES_PORT),
            dbname=settings.POSTGRES_DB, user=settings.POSTGRES_USER,
            password=settings.POSTGRES_PASSWORD,
        )
        try:
            with conn.cursor() as cur:
                cur.execute("SELECT 1 FROM documents WHERE id=%s", (document_id,))
                return cur.fetchone() is not None
        finally:
            conn.close()
    except Exception as e:
        logger.warning("Document existence check failed", document_id=document_id, error=str(e))
        return True


def _stop_if_gone(document_id: int, file_path: str = None):
    """
    End the pipeline (no retry, no later stages) when the user deleted the
    document while it was queued, or its file is missing from disk.
    """
    if not _document_exists(document_id):
        logger.info("Document deleted - stopping pipeline", document_id=document_id)
        raise Ignore()
    if file_path and not os.path.exists(file_path):
        logger.error("Uploaded file missing - stopping pipeline",
                     document_id=document_id, path=file_path)
        _update_document_status(document_id, "failed", error=f"File not found: {file_path}")
        raise Ignore()


def _fail_if_final_attempt(task, document_id: int, exc: Exception):
    """Mark the document failed once retries run out, so it never sits in 'ocr'/'llm' forever."""
    if task.request.retries >= task.max_retries:
        _update_document_status(document_id, "failed", error=str(exc) or repr(exc))


def _update_document_status(document_id: int, status: str, error: str = None, **kwargs):
    import psycopg2
    try:
        conn = psycopg2.connect(
            host=settings.POSTGRES_HOST,
            port=int(settings.POSTGRES_PORT),
            dbname=settings.POSTGRES_DB,
            user=settings.POSTGRES_USER,
            password=settings.POSTGRES_PASSWORD,
        )
        with conn:
            with conn.cursor() as cur:
                if error:
                    cur.execute(
                        """UPDATE documents
                           SET index_status=%s, index_error=%s, updated_at=NOW()
                           WHERE id=%s""",
                        (status, error[:500], document_id),
                    )
                else:
                    fields = ", ".join(f"{k}=%s" for k in kwargs)
                    values = list(kwargs.values())
                    is_indexed_flag = ", is_indexed=TRUE" if status == "indexed" else ""
                    base = f"index_status=%s{is_indexed_flag}, updated_at=NOW()"
                    if fields:
                        base = f"{fields}, {base}"
                        values.append(status)
                    else:
                        values = [status]
                    values.append(document_id)
                    cur.execute(f"UPDATE documents SET {base} WHERE id=%s", values)
        conn.close()
    except Exception as e:
        logger.error("Failed to update document status",
                     document_id=document_id, status=status, error=str(e))


def _save_unclear_pages(document_id: int, pages: list):
    """Pages OCR was unsure about, shown on the Documents page. Never fails the job."""
    import psycopg2
    try:
        conn = psycopg2.connect(
            host=settings.POSTGRES_HOST, port=int(settings.POSTGRES_PORT),
            dbname=settings.POSTGRES_DB, user=settings.POSTGRES_USER,
            password=settings.POSTGRES_PASSWORD,
        )
        with conn:
            with conn.cursor() as cur:
                cur.execute("UPDATE documents SET unclear_pages=%s WHERE id=%s",
                            (", ".join(map(str, pages)) or None, document_id))
        conn.close()
        if pages:
            logger.warning("Pages to check against the original",
                           document_id=document_id, pages=pages)
    except Exception as e:
        logger.warning("Could not save unclear pages", document_id=document_id, error=str(e))


# ── Bulk reindex progress helpers ─────────────────────────────

def _update_reindex_progress(progress: int, status: str = "running"):
    import psycopg2
    try:
        conn = psycopg2.connect(
            host=settings.POSTGRES_HOST,
            port=int(settings.POSTGRES_PORT),
            dbname=settings.POSTGRES_DB,
            user=settings.POSTGRES_USER,
            password=settings.POSTGRES_PASSWORD,
        )
        with conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    UPDATE system_settings
                    SET reindex_progress=%s, reindex_status=%s, updated_at=NOW()
                    WHERE id=1
                    """,
                    (progress, status),
                )
        conn.close()
    except Exception as e:
        logger.error("progress update failed", error=str(e))


def _get_reindex_status() -> str:
    import psycopg2
    try:
        conn = psycopg2.connect(
            host=settings.POSTGRES_HOST,
            port=int(settings.POSTGRES_PORT),
            dbname=settings.POSTGRES_DB,
            user=settings.POSTGRES_USER,
            password=settings.POSTGRES_PASSWORD,
        )
        with conn:
            with conn.cursor() as cur:
                cur.execute("SELECT reindex_status FROM system_settings WHERE id=1")
                row = cur.fetchone()
        conn.close()
        return row[0] if row else "running"
    except Exception:
        return "running"


# ─────────────────────────────────────────────────────────────
# PIPELINE ENTRY (keeps original name)
# ─────────────────────────────────────────────────────────────

@celery_app.task(
    bind=True,
    name="app.worker.process_document",
    max_retries=3,
    default_retry_delay=30,
)
def process_document(
    self,
    document_id: int,
    file_path: str,
    filename: str,
    owner_id: int,
    division_id: int = None,
    category_id: int = None,
    subcategory_id: int = None,
    tags: list = None,
    auto_categorize: bool = False,
):
    logger.info("Task started: process_document",
                document_id=document_id, filename=filename)

    _update_document_status(document_id, "processing")

    if not os.path.exists(file_path):
        error = f"File not found: {file_path}"
        logger.error(error, document_id=document_id)
        _update_document_status(document_id, "failed", error=error)
        return {"success": False, "error": error}

    # ── Duplicate detection: fingerprint first 4 KB ──────────────────────────
    try:
        import hashlib, psycopg2 as _pg2
        with open(file_path, "rb") as _f:
            _digest = hashlib.sha256(_f.read(4096)).hexdigest()
        _conn = _pg2.connect(
            host=settings.POSTGRES_HOST, port=int(settings.POSTGRES_PORT),
            dbname=settings.POSTGRES_DB, user=settings.POSTGRES_USER,
            password=settings.POSTGRES_PASSWORD,
        )
        with _conn:
            with _conn.cursor() as _cur:
                _cur.execute(
                    "SELECT id, filename FROM documents WHERE content_hash=%s AND id!=%s AND is_expired=FALSE LIMIT 1",
                    (_digest, document_id),
                )
                _dup = _cur.fetchone()
                # Store hash on this document regardless
                _cur.execute("UPDATE documents SET content_hash=%s WHERE id=%s", (_digest, document_id))
        _conn.close()
        if _dup:
            logger.warning("Duplicate document detected", document_id=document_id,
                           duplicate_of=_dup[0], duplicate_filename=_dup[1])
            # Store duplicate warning in index_error (non-blocking — processing continues)
            _update_document_status(document_id, "processing",
                                    error=f"DUPLICATE_WARNING::{_dup[0]}::{_dup[1]}")
    except Exception as _e:
        logger.warning("Duplicate detection failed (non-fatal)", error=str(_e))

    try:
        workflow = chain(
            stage_ocr.s(document_id, file_path, filename),
            stage_layout.s(),
            stage_llm.s(),
            stage_categorize.s(auto_categorize),
            # Graph extraction is queued by stage_store, after the document is searchable.
            stage_store.s(owner_id, division_id, category_id, subcategory_id, tags or []),
        )
        result = workflow.apply_async()
        return {"queued": True, "document_id": document_id, "task_id": result.id}

    except Exception as exc:
        logger.error("Task exception: process_document",
                     document_id=document_id, error=str(exc))
        _update_document_status(document_id, "failed", error=str(exc))
        raise self.retry(exc=exc)


# ─────────────────────────────────────────────────────────────
# PIPELINE STAGES
# ─────────────────────────────────────────────────────────────

@celery_app.task(bind=True, name="app.worker.stage_ocr", max_retries=2,
                 time_limit=6 * 3600, soft_time_limit=6 * 3600 - 300)
def stage_ocr(self, document_id, file_path, filename):
    from pathlib import Path
    from app.services.document_processor import (
        _ocr_with_kraken, _is_pdf_text_native, _OCR_TYPES, NATIVE_PDF_FAST_PATH,
    )
    from app.services.extractor import SUPPORTED_EXTENSIONS, extract_text as fallback_extract

    _stop_if_gone(document_id, file_path)
    _update_document_status(document_id, "ocr")

    ext = Path(filename).suffix.lower()
    file_type = SUPPORTED_EXTENSIONS.get(ext, "unknown")
    is_ocr = file_type in _OCR_TYPES  # only pdf + image go through Kraken/Docling

    unclear = set()  # pages a person should check against the original

    try:
        # Digital PDFs already contain their text: read it directly (seconds)
        # instead of sending every page through Docling/OCR (minutes).
        native = False
        if file_type == "pdf" and NATIVE_PDF_FAST_PATH:
            native, text, pages = _is_pdf_text_native(file_path)

        if native:
            is_ocr = False  # no OCR errors to correct, so stage_llm is skipped too
            logger.info("Stage 1: SKIPPED OCR - PDF has embedded text",
                        document_id=document_id, pages=pages, chars=len(text))
        elif is_ocr:
            text, pages = _run(_ocr_with_kraken(file_path, unclear))
            if not text.strip():
                raise Exception("OCR produced no text")
        else:
            text, pages, _ = fallback_extract(file_path, filename)
            if not text.strip():
                raise Exception("Text extraction produced no text")

        _cleanup()
        return {
            "document_id": document_id,
            "file_path":   file_path,
            "text":        text,
            "pages":       pages,
            "filename":    filename,
            "file_type":   file_type,
            "is_ocr":      is_ocr,
            "unclear_pages": sorted(unclear),
        }

    except Exception as e:
        _stop_if_gone(document_id, file_path)  # deleted while OCR was running
        _fail_if_final_attempt(self, document_id, e)
        raise self.retry(exc=e, countdown=30)


@celery_app.task(bind=True, name="app.worker.stage_layout", max_retries=2)
def stage_layout(self, data):
    # Layout detection (YOLOv8 DocLayNet) has been removed.
    # Docling handles layout-aware extraction in stage_ocr for PDFs.
    # This task is kept in the chain for backward compatibility with queued tasks.
    _update_document_status(data["document_id"], "layout")
    _cleanup()
    return data


@celery_app.task(bind=True, name="app.worker.stage_llm", max_retries=2)
def stage_llm(self, data):
    from app.core.runtime_config import runtime_cfg
    from app.services.document_processor import normalize_text, llm_correct_text

    _stop_if_gone(data["document_id"])
    _update_document_status(data["document_id"], "llm")

    try:
        normalized = normalize_text(data["text"])
        if data.get("is_ocr", True) and runtime_cfg.llm_correction_enabled:
            # Only OCR output needs character-level error correction, and only
            # when the admin has switched it on (Admin -> LLM correction).
            corrected = _run(llm_correct_text(normalized))
        else:
            # Digital text (docx, csv, native PDF, …) or correction disabled
            corrected = normalized
        data["text"] = corrected

        _cleanup()
        return data
    except Exception as e:
        _fail_if_final_attempt(self, data["document_id"], e)
        raise self.retry(exc=e, countdown=60)


def strip_pages(text: str) -> str:
    """Text without the page markers that only chunking uses."""
    from app.services.table_chunker import strip_pages as _strip
    return _strip(text)


@celery_app.task(bind=True, name="app.worker.stage_categorize", max_retries=2)
def stage_categorize(self, data, auto_categorize=False):
    if not auto_categorize:
        return data

    _update_document_status(data["document_id"], "categorizing")
    try:
        from app.services.ai_service import chat_simple
        from app.core.runtime_config import runtime_cfg
        import json
        
        prompt = (
            "You are a document analyzer. Analyze the following document text and extract:\n"
            "- title: a concise document title\n"
            "- summary: 1-2 sentence summary\n"
            "- tags: list of 3-5 relevant keyword tags\n"
            "- classification: one of [Policy, Circular, Order, Notice, Report, Contract, Letter, Form, Manual, Act, Notification, Tender, Invoice, Email, Other]\n"
            "- confidence: a number 0.0-1.0 indicating how confident you are in the classification\n"
            "Return ONLY a valid JSON object in the exact format below, with no other text:\n"
            '{"title": "...", "summary": "...", "tags": ["tag1", "tag2"], "classification": "Report", "confidence": 0.85}\n\n'
            f"Document Text:\n{strip_pages(data['text'])[:3000]}"
        )

        result = _run(chat_simple([{"role": "user", "content": prompt}], model=None, document_id=None, owner_id=None,
                                  max_tokens=600))
        result_text = result.get("content", "{}")

        # Clean up possible markdown code blocks around JSON
        result_text = result_text.strip()
        if result_text.startswith("```json"):
            result_text = result_text[7:]
        if result_text.startswith("```"):
            result_text = result_text[3:]
        if result_text.endswith("```"):
            result_text = result_text[:-3]
        result_text = result_text.strip()

        try:
            parsed = json.loads(result_text)
            data["auto_title"]          = parsed.get("title")
            data["auto_summary"]        = parsed.get("summary")
            data["auto_tags"]           = parsed.get("tags", [])
            data["auto_classification"] = parsed.get("classification")
            data["auto_confidence"]     = parsed.get("confidence")
        except json.JSONDecodeError:
            logger.warning("Stage Categorize: Failed to parse LLM JSON output", output=result_text)

        _cleanup()
        return data
    except Exception as e:
        logger.warning("Stage Categorize failed", error=str(e))
        return data

@celery_app.task(bind=True, name="app.worker.stage_graph_extraction", max_retries=2)
def stage_graph_extraction(self, data):
    # Runs after stage_store, so it must not overwrite the "indexed" status.
    try:
        from app.services.ai_service import chat_simple
        from app.core.runtime_config import runtime_cfg
        import json
        import psycopg2
        from app.core.config import settings
        
        prompt = (
            "You are a Knowledge Graph extractor. Analyze the document text and extract the key entities and their relationships. "
            "Return ONLY a JSON object in this exact format, without markdown:\n"
            '{"entities": [{"name": "Entity Name", "type": "PERSON|ORG|LOC|CONCEPT"}], '
            '"relationships": [{"source": "Entity 1", "target": "Entity 2", "relation": "WORKS_FOR", "description": "Context..."}]}\n\n'
            f"Document Text:\n{data['text'][:3000]}"
        )
        
        # The limit keeps background work from holding up users' chats
        result = _run(chat_simple([{"role": "user", "content": prompt}], model=None, document_id=None, owner_id=None,
                                  max_tokens=1500))
        result_text = result.get("content", "{}").strip()
        
        if result_text.startswith("```json"): result_text = result_text[7:]
        if result_text.startswith("```"): result_text = result_text[3:]
        if result_text.endswith("```"): result_text = result_text[:-3]
        result_text = result_text.strip()
        
        try:
            parsed = json.loads(result_text)
            entities = parsed.get("entities", [])
            relationships = parsed.get("relationships", [])
            
            # Save to database using psycopg2
            conn = psycopg2.connect(
                host=settings.POSTGRES_HOST, port=int(settings.POSTGRES_PORT),
                dbname=settings.POSTGRES_DB, user=settings.POSTGRES_USER, password=settings.POSTGRES_PASSWORD,
            )
            with conn:
                with conn.cursor() as cur:
                    entity_map = {}
                    for ent in entities:
                        cur.execute("INSERT INTO entities (document_id, name, type) VALUES (%s, %s, %s) RETURNING id", 
                                    (data["document_id"], ent["name"], ent.get("type", "CONCEPT")))
                        ent_id = cur.fetchone()[0]
                        entity_map[ent["name"]] = ent_id
                        
                    for rel in relationships:
                        src_id = entity_map.get(rel.get("source"))
                        tgt_id = entity_map.get(rel.get("target"))
                        if src_id and tgt_id:
                            cur.execute("INSERT INTO relationships (document_id, source_id, target_id, relation_type, description) VALUES (%s, %s, %s, %s, %s)",
                                        (data["document_id"], src_id, tgt_id, rel.get("relation", "RELATED_TO"), rel.get("description", "")))
            conn.close()
        except json.JSONDecodeError:
            pass
            
    except Exception as e:
        logger.error("Graph extraction stage failed", document_id=data["document_id"], error=str(e))
        
    return data

@celery_app.task(bind=True, name="app.worker.stage_store", max_retries=2)
def stage_store(self, data, owner_id, division_id, category_id, subcategory_id, tags=None):
    from app.services.document_processor import _chunk_and_store, detect_document_type

    _stop_if_gone(data["document_id"])  # never store chunks for a deleted document
    _update_document_status(data["document_id"], "storing")

    try:
        doc_type  = detect_document_type(data["filename"], strip_pages(data["text"]))
        file_type = data.get("file_type", "pdf")   # actual type, not hardcoded
        
        # Merge auto_tags into tags
        combined_tags = list(set((tags or []) + data.get("auto_tags", [])))

        chunks = _chunk_and_store(
            text=data["text"],
            document_id=data["document_id"],
            owner_id=owner_id,
            filename=data["filename"],
            doc_type=doc_type,
            file_type=file_type,
            division_id=division_id,
            category_id=category_id,
            subcategory_id=subcategory_id,
            tags=combined_tags,
        )
        
        # Update DB with auto-categorized metadata if present
        import psycopg2
        try:
            conn = psycopg2.connect(
                host=settings.POSTGRES_HOST,
                port=int(settings.POSTGRES_PORT),
                dbname=settings.POSTGRES_DB,
                user=settings.POSTGRES_USER,
                password=settings.POSTGRES_PASSWORD,
            )
            with conn:
                with conn.cursor() as cur:
                    update_fields = []
                    update_values = []
                    
                    if data.get("auto_title"):
                        update_fields.append("title=%s")
                        update_values.append(data["auto_title"])
                    if data.get("auto_summary"):
                        update_fields.append("description=%s")
                        update_values.append(data["auto_summary"])
                    if combined_tags:
                        update_fields.append("tags=%s")
                        import json
                        update_values.append(json.dumps(combined_tags))
                    if data.get("auto_classification"):
                        update_fields.append("doc_classification=%s")
                        update_values.append(data["auto_classification"])
                    if data.get("auto_confidence") is not None:
                        update_fields.append("classification_confidence=%s")
                        update_values.append(float(data["auto_confidence"]))

                    if update_fields:
                        update_values.append(data["document_id"])
                        cur.execute(f"UPDATE documents SET {', '.join(update_fields)} WHERE id=%s", update_values)
            conn.close()
        except Exception as e:
            logger.error("Failed to update DB with auto metadata", error=str(e))

        _update_document_status(
            data["document_id"],
            "indexed",
            chunk_count=chunks,
            page_count=data.get("pages", 0),
            doc_type=doc_type,
        )
        _save_unclear_pages(data["document_id"], data.get("unclear_pages") or [])

        _cleanup()

        # ── Auto-summarize (fire-and-forget, non-blocking) ───────────────────
        summarize_document.apply_async(
            args=[data["document_id"], strip_pages(data["text"])[:6000]],
            countdown=5,
        )
        stage_graph_extraction.apply_async(
            args=[{"document_id": data["document_id"], "text": strip_pages(data["text"])[:3000]}],
            countdown=5,
        )

        return {"success": True, "chunks": chunks}

    except Exception as e:
        _fail_if_final_attempt(self, data["document_id"], e)
        raise self.retry(exc=e, countdown=30)


# ─────────────────────────────────────────────────────────────
# EXISTING TASKS (kept, only made pipeline-safe where needed)
# ─────────────────────────────────────────────────────────────

@celery_app.task(name="app.worker.delete_document", max_retries=2)
def delete_document(document_id: int):
    logger.info("Task started: delete_document", document_id=document_id)
    try:
        from app.services.pdf_service import delete_document_from_index
        _run(delete_document_from_index(document_id))
        logger.info("Task complete: delete_document", document_id=document_id)
        return {"success": True, "document_id": document_id}
    except Exception as e:
        logger.error("Task failed: delete_document",
                     document_id=document_id, error=str(e))
        return {"success": False, "error": str(e)}


@celery_app.task(
    bind=True,
    name="app.worker.reindex_document",
    max_retries=3,
    default_retry_delay=30,
)
def reindex_document(
    self,
    document_id: int,
    file_path: str,
    filename: str,
    owner_id: int,
    division_id: int = None,
    category_id: int = None,
    subcategory_id: int = None,
    tags: list = None,
):
    logger.info("Task started: reindex_document", document_id=document_id)

    try:
        from app.services.pdf_service import delete_document_from_index
        _run(delete_document_from_index(document_id))
    except Exception as e:
        logger.warning("Could not delete stale vectors before reindex",
                       document_id=document_id, error=str(e))

    # 🔥 pipeline-safe (no nested execution)
    result = process_document.delay(
        document_id,
        file_path,
        filename,
        owner_id,
        division_id,
        category_id,
        subcategory_id,
        tags or [],
        False, # reindex doesn't trigger auto-categorize by default
    )
    return {"queued": True, "document_id": document_id, "task_id": result.id}


@celery_app.task(
    name="app.worker.index_web_page",
    max_retries=2,
)
def index_web_page(
    source_id: int,
    owner_id: int,
    url: str,
    title: str = "",
):
    logger.info("Task started: index_web_page", source_id=source_id, url=url)
    try:
        from app.services.web_search import index_web_chunks
        from app.services.document_processor import normalize_text
        import httpx
        from bs4 import BeautifulSoup

        with httpx.Client(timeout=30) as client:
            response = client.get(url, follow_redirects=True)
            response.raise_for_status()
            html = response.text

        soup = BeautifulSoup(html, "lxml")
        text = soup.get_text(separator="\n")

        clean = normalize_text(text)

        from app.core.runtime_config import runtime_cfg as _rcfg
        chunk_size = _rcfg.chunk_size
        overlap    = _rcfg.chunk_overlap
        chunks = []
        start = 0
        while start < len(clean):
            chunks.append(clean[start:start + chunk_size])
            start += chunk_size - overlap

        chunks = [c.strip() for c in chunks if c.strip()]

        index_web_chunks(
            raw_chunks=chunks,
            source_id=source_id,
            owner_id=owner_id,
            url=url,
            title=title,
        )

        logger.info("Task complete: index_web_page",
                    source_id=source_id, chunks=len(chunks))
        return {"success": True, "chunks": len(chunks)}

    except Exception as e:
        logger.error("Task failed: index_web_page",
                     source_id=source_id, url=url, error=str(e))
        return {"success": False, "error": str(e)}


# ─────────────────────────────────────────────────────────────
# BULK REINDEX (with batching + progress + pause/resume)
# ─────────────────────────────────────────────────────────────

@celery_app.task(
    name="app.worker.reindex_all_documents",
    max_retries=0,
    time_limit=3600,
    soft_time_limit=3500,
)
def reindex_all_documents(
    batch_size: int = 10,
    new_embedding_model: str | None = None,
    new_embed_dim: int | None = None,
    new_chunk_size: int | None = None,
    new_chunk_overlap: int | None = None,
):
    import psycopg2
    import psycopg2.extras

    logger.info("Task started: reindex_all_documents",
                new_embedding_model=new_embedding_model,
                new_embed_dim=new_embed_dim,
                batch_size=batch_size)

    try:
        from app.core.runtime_config import runtime_cfg
        from app.services.vector_store import migrate_embedding_dimension, clear_all_chunks

        runtime_cfg.invalidate()

        if new_embedding_model and new_embed_dim:
            migrate_embedding_dimension(new_embed_dim)
        else:
            clear_all_chunks()

        conn = psycopg2.connect(
            host=settings.POSTGRES_HOST,
            port=int(settings.POSTGRES_PORT),
            dbname=settings.POSTGRES_DB,
            user=settings.POSTGRES_USER,
            password=settings.POSTGRES_PASSWORD,
        )

        with conn:
            with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
                cur.execute("""
                    SELECT id, filename, file_path, owner_id,
                           division_id, category_id, subcategory_id
                    FROM documents
                    WHERE file_path IS NOT NULL
                """)
                docs = cur.fetchall()
        conn.close()

        total = len(docs)
        processed = 0

        _update_reindex_progress(0, "running")

        for i in range(0, total, batch_size):

            # Pause check
            if _get_reindex_status() == "paused":
                logger.warning("reindex paused")
                return {"paused": True, "processed": processed, "total": total}

            batch = docs[i:i + batch_size]

            for doc in batch:
                fp = doc.get("file_path") or ""
                if not fp or not os.path.exists(fp):
                    logger.warning("Skipping missing file",
                                   document_id=doc["id"], path=fp)
                    continue

                reindex_document.delay(
                    doc["id"],
                    fp,
                    doc["filename"],
                    doc["owner_id"],
                    doc.get("division_id"),
                    doc.get("category_id"),
                    doc.get("subcategory_id"),
                )
                processed += 1

            progress = int((processed / total) * 100) if total else 100
            _update_reindex_progress(progress, "running")

            logger.info("batch complete",
                        processed=processed, total=total, progress=progress)

        _update_reindex_progress(100, "done")

        logger.info("Task complete: reindex_all_documents",
                    processed=processed, total=total)

        return {"success": True, "processed": processed, "total": total}

    except Exception as e:
        logger.error("Task failed: reindex_all_documents", error=str(e))
        _update_reindex_progress(0, "failed")
        return {"success": False, "error": str(e)}


# ─────────────────────────────────────────────────────────────
# PAUSE / RESUME CONTROLS
# ─────────────────────────────────────────────────────────────

@celery_app.task(name="app.worker.pause_reindex")
def pause_reindex():
    _update_reindex_progress(0, "paused")
    return {"status": "paused"}


@celery_app.task(name="app.worker.resume_reindex")
def resume_reindex():
    _update_reindex_progress(0, "running")
    return {"status": "running"}


# ─────────────────────────────────────────────────────────────
# Worker startup
# ─────────────────────────────────────────────────────────────

@worker_ready.connect
def on_worker_ready(**kwargs):
    logger.info("Celery worker starting up")

    try:
        from app.services.vector_store import ensure_schema
        ensure_schema()
        logger.info("pgvector schema verified")
    except Exception as e:
        logger.error("pgvector schema check failed", error=str(e))

    try:
        import torch
        if torch.cuda.is_available():
            logger.info("GPU detected",
                        name=torch.cuda.get_device_name(0))
        else:
            logger.warning("No GPU detected")
    except ImportError:
        logger.warning("torch not available")


if __name__ == "__main__":
    celery_app.start()
# ─────────────────────────────────────────────────────────────
# TEXT CORRECTOR PIPELINE
# ─────────────────────────────────────────────────────────────

def _update_tc_job(job_id: int, status: str, error: str = None, **kwargs):
    """Update a text_correction_jobs row from the worker process."""
    import psycopg2
    try:
        conn = psycopg2.connect(
            host=settings.POSTGRES_HOST,
            port=int(settings.POSTGRES_PORT),
            dbname=settings.POSTGRES_DB,
            user=settings.POSTGRES_USER,
            password=settings.POSTGRES_PASSWORD,
        )
        with conn:
            with conn.cursor() as cur:
                if error:
                    cur.execute(
                        "UPDATE text_correction_jobs SET status=%s, error_message=%s, updated_at=NOW() WHERE id=%s",
                        (status, error[:1000], job_id),
                    )
                else:
                    fields = ["status=%s", "updated_at=NOW()"]
                    values = [status]
                    for k, v in kwargs.items():
                        fields.append(f"{k}=%s")
                        values.append(v)
                    values.append(job_id)
                    cur.execute(
                        f"UPDATE text_correction_jobs SET {', '.join(fields)} WHERE id=%s",
                        values,
                    )
        conn.close()
    except Exception as e:
        logger.error("Failed to update text_correction_job", job_id=job_id, error=str(e))


@celery_app.task(
    bind=True,
    name="app.worker.process_text_correction",
    max_retries=2,
    default_retry_delay=30,
)
def process_text_correction(
    self,
    job_id: int,
    file_path: str,
    file_type: str,
    original_filename: str,
):
    logger.info("Task started: process_text_correction",
                job_id=job_id, filename=original_filename)
    try:
        _update_tc_job(job_id, "extracting")

        from app.services.text_correction_service import run_pipeline
        result = run_pipeline(job_id, file_path, file_type, original_filename)

        _update_tc_job(
            job_id,
            "completed",
            page_count=result["page_count"],
            llm_correction_applied=result["llm_correction_applied"],
            output_pdf_path=result["output_pdf_path"],
            output_docx_path=result["output_docx_path"],
            output_txt_path=result["output_txt_path"],
        )
        logger.info("Task complete: process_text_correction", job_id=job_id)
        return {"success": True}

    except Exception as exc:
        logger.error("Task failed: process_text_correction",
                     job_id=job_id, error=str(exc))
        _update_tc_job(job_id, "error", error=str(exc))
        try:
            raise self.retry(exc=exc)
        except self.MaxRetriesExceededError:
            return {"success": False, "error": str(exc)}
    finally:
        _cleanup()


@celery_app.task(name="app.worker.sync_cloud_source", max_retries=2)
def sync_cloud_source(source_id: int):
    logger.info("Task started: sync_cloud_source", source_id=source_id)
    import psycopg2, json, tempfile, os as _os
    try:
        conn = psycopg2.connect(
            host=settings.POSTGRES_HOST, port=int(settings.POSTGRES_PORT),
            dbname=settings.POSTGRES_DB, user=settings.POSTGRES_USER,
            password=settings.POSTGRES_PASSWORD,
        )
        with conn:
            with conn.cursor() as cur:
                cur.execute(
                    "SELECT provider, connection_uri, credentials, owner_id FROM cloud_sources WHERE id=%s",
                    (source_id,)
                )
                row = cur.fetchone()
                if not row:
                    return {"success": False, "error": "Not found"}
                provider, uri, creds_raw, owner_id = row
                creds = creds_raw if isinstance(creds_raw, dict) else (json.loads(creds_raw) if creds_raw else {})

                cur.execute("UPDATE cloud_sources SET status='syncing' WHERE id=%s", (source_id,))

        files_added = 0
        with conn:
            with conn.cursor() as cur:
                if provider == "s3":
                    try:
                        import boto3
                        s3 = boto3.client(
                            "s3",
                            aws_access_key_id=creds.get("access_key"),
                            aws_secret_access_key=creds.get("secret_key"),
                            region_name=creds.get("region", "us-east-1"),
                        )
                        # Parse s3://bucket/prefix
                        parts = uri.replace("s3://", "").split("/", 1)
                        bucket = parts[0]
                        prefix = parts[1] if len(parts) > 1 else ""
                        paginator = s3.get_paginator("list_objects_v2")
                        for page in paginator.paginate(Bucket=bucket, Prefix=prefix):
                            for obj in page.get("Contents", []):
                                key = obj["Key"]
                                if not any(key.lower().endswith(e) for e in [".pdf",".docx",".txt",".doc"]):
                                    continue
                                cur.execute(
                                    "SELECT id FROM cloud_files WHERE source_id=%s AND cloud_file_id=%s",
                                    (source_id, key)
                                )
                                if cur.fetchone():
                                    continue
                                # Download and index
                                with tempfile.NamedTemporaryFile(suffix=_os.path.splitext(key)[1], delete=False) as tmp:
                                    s3.download_fileobj(bucket, key, tmp)
                                    tmp_path = tmp.name
                                cur.execute(
                                    "INSERT INTO documents (owner_id, filename, original_filename, file_path, file_size, index_status, is_public) VALUES (%s,%s,%s,%s,%s,'pending',FALSE) RETURNING id",
                                    (owner_id, _os.path.basename(key), _os.path.basename(key), tmp_path, obj["Size"])
                                )
                                doc_id = cur.fetchone()[0]
                                cur.execute(
                                    "INSERT INTO cloud_files (source_id, document_id, cloud_file_id, filename, file_size) VALUES (%s,%s,%s,%s,%s)",
                                    (source_id, doc_id, key, _os.path.basename(key), obj["Size"])
                                )
                                process_document.apply_async(args=[doc_id, tmp_path, _os.path.basename(key), owner_id])
                                files_added += 1
                    except ImportError:
                        logger.warning("boto3 not installed — S3 sync skipped")
                # gdrive / dropbox stubs — extend as credentials are added
                cur.execute(
                    "UPDATE cloud_sources SET status='idle', files_synced=files_synced+%s, last_sync_at=NOW() WHERE id=%s",
                    (files_added, source_id)
                )
        conn.close()
        logger.info("Task complete: sync_cloud_source", source_id=source_id, files_added=files_added)
        return {"success": True, "files_added": files_added}
    except Exception as e:
        logger.error("Task failed: sync_cloud_source", source_id=source_id, error=str(e))
        try:
            import psycopg2 as _p
            _c = _p.connect(host=settings.POSTGRES_HOST, port=int(settings.POSTGRES_PORT),
                            dbname=settings.POSTGRES_DB, user=settings.POSTGRES_USER,
                            password=settings.POSTGRES_PASSWORD)
            with _c:
                with _c.cursor() as _cur:
                    _cur.execute("UPDATE cloud_sources SET status='error', error=%s WHERE id=%s", (str(e)[:500], source_id))
            _c.close()
        except Exception:
            pass
        return {"success": False, "error": str(e)}


# ── Auto-summarize ────────────────────────────────────────────────────────────

@celery_app.task(name="app.worker.summarize_document", max_retries=1)
def summarize_document(document_id: int, text_sample: str):
    """Generate a concise LLM summary and store it in documents.summary."""
    logger.info("Task started: summarize_document", document_id=document_id)
    try:
        from app.core.runtime_config import runtime_cfg
        import httpx, json as _json

        prompt = (
            "Summarise the following document in 3-5 sentences. "
            "Focus on the main subject, key facts, and purpose. "
            "Output only the summary — no headings, no bullet points.\n\n"
            f"{text_sample[:4000]}"
        )

        backend = runtime_cfg.chat_backend
        model   = runtime_cfg.default_model

        if backend == "ollama":
            url = f"{settings.OLLAMA_HOST}/api/generate"
            r = httpx.post(url, json={"model": model, "prompt": prompt, "stream": False, "think": False,
                                       # same context as chat, or Ollama reloads the model
                                       "options": {"temperature": 0.2, "num_predict": 300,
                                                   "num_ctx": runtime_cfg.llm_context_size}}, timeout=120)
            r.raise_for_status()
            summary = r.json().get("response", "").strip()
        else:
            host_map = {
                "vllm": runtime_cfg.vllm_host, "localai": runtime_cfg.localai_host,
                "lmstudio": runtime_cfg.lmstudio_host, "llamacpp": runtime_cfg.llamacpp_host,
                "anythingllm": runtime_cfg.anythingllm_host,
            }
            model_map = {
                "vllm": runtime_cfg.vllm_chat_model, "localai": runtime_cfg.localai_chat_model,
                "lmstudio": runtime_cfg.lmstudio_chat_model, "llamacpp": runtime_cfg.llamacpp_chat_model,
                "anythingllm": runtime_cfg.anythingllm_chat_model,
            }
            key_map = {
                "localai": runtime_cfg.localai_api_key, "lmstudio": runtime_cfg.lmstudio_api_key,
                "anythingllm": runtime_cfg.anythingllm_api_key,
            }
            host  = host_map.get(backend, "").rstrip("/")
            mdl   = model_map.get(backend, model)
            key   = key_map.get(backend, "")
            path  = "/chat/completions" if backend == "anythingllm" else "/v1/chat/completions"
            hdrs  = {"Content-Type": "application/json"}
            if key:
                hdrs["Authorization"] = f"Bearer {key}"
            r = httpx.post(f"{host}{path}", headers=hdrs, json={
                "model": mdl, "stream": False, "temperature": 0.2, "max_tokens": 300,
                "messages": [{"role": "user", "content": prompt}],
            }, timeout=120)
            r.raise_for_status()
            summary = r.json()["choices"][0]["message"]["content"].strip()

        if summary:
            import psycopg2
            conn = psycopg2.connect(
                host=settings.POSTGRES_HOST, port=int(settings.POSTGRES_PORT),
                dbname=settings.POSTGRES_DB, user=settings.POSTGRES_USER,
                password=settings.POSTGRES_PASSWORD,
            )
            with conn:
                with conn.cursor() as cur:
                    cur.execute("UPDATE documents SET summary=%s WHERE id=%s", (summary[:1000], document_id))
            conn.close()
            logger.info("Summarize complete", document_id=document_id)

    except Exception as e:
        logger.warning("summarize_document failed (non-fatal)", document_id=document_id, error=str(e))


# ── Document Expiry Beat Task ─────────────────────────────────────────────────

@celery_app.task(name="app.worker.expire_documents")
def expire_documents():
    """Archive documents whose expires_at has passed. Run via Celery beat daily."""
    logger.info("Task started: expire_documents")
    import psycopg2
    try:
        conn = psycopg2.connect(
            host=settings.POSTGRES_HOST, port=int(settings.POSTGRES_PORT),
            dbname=settings.POSTGRES_DB, user=settings.POSTGRES_USER,
            password=settings.POSTGRES_PASSWORD,
        )
        with conn:
            with conn.cursor() as cur:
                cur.execute(
                    """UPDATE documents SET is_expired=TRUE, updated_at=NOW()
                       WHERE expires_at IS NOT NULL AND expires_at < NOW() AND is_expired=FALSE
                       RETURNING id""",
                )
                expired = [r[0] for r in cur.fetchall()]
        conn.close()
        if expired:
            logger.info("expire_documents: marked expired", count=len(expired), ids=expired)
        return {"expired": expired}
    except Exception as e:
        logger.error("expire_documents failed", error=str(e))
        return {"error": str(e)}


# ── Scheduled Web Recrawl Beat Task ──────────────────────────────────────────

@celery_app.task(name="app.worker.scheduled_web_recrawl")
def scheduled_web_recrawl():
    """Re-crawl WebSources whose recrawl_interval_hours has elapsed. Run hourly via beat."""
    logger.info("Task started: scheduled_web_recrawl")
    import psycopg2
    try:
        conn = psycopg2.connect(
            host=settings.POSTGRES_HOST, port=int(settings.POSTGRES_PORT),
            dbname=settings.POSTGRES_DB, user=settings.POSTGRES_USER,
            password=settings.POSTGRES_PASSWORD,
        )
        due_sources = []
        with conn:
            with conn.cursor() as cur:
                cur.execute(
                    """SELECT id FROM web_sources
                       WHERE recrawl_interval_hours IS NOT NULL
                         AND (last_crawled_at IS NULL
                              OR last_crawled_at < NOW() - (recrawl_interval_hours * INTERVAL '1 hour'))
                         AND status != 'crawling'""",
                )
                due_sources = [r[0] for r in cur.fetchall()]
                if due_sources:
                    cur.execute(
                        "UPDATE web_sources SET status='crawling', last_crawled_at=NOW() WHERE id=ANY(%s)",
                        (due_sources,)
                    )
        conn.close()
        for sid in due_sources:
            recrawl_web_source.apply_async(args=[sid])
        logger.info("scheduled_web_recrawl: queued", count=len(due_sources))
        return {"queued": due_sources}
    except Exception as e:
        logger.error("scheduled_web_recrawl failed", error=str(e))
        return {"error": str(e)}


@celery_app.task(name="app.worker.recrawl_web_source", max_retries=2)
def recrawl_web_source(source_id: int):
    """Re-crawl a single web source and re-index updated pages."""
    logger.info("Task started: recrawl_web_source", source_id=source_id)
    import psycopg2
    try:
        conn = psycopg2.connect(
            host=settings.POSTGRES_HOST, port=int(settings.POSTGRES_PORT),
            dbname=settings.POSTGRES_DB, user=settings.POSTGRES_USER,
            password=settings.POSTGRES_PASSWORD,
        )
        with conn:
            with conn.cursor() as cur:
                cur.execute(
                    "SELECT url, crawl_depth, max_pages FROM web_sources WHERE id=%s", (source_id,)
                )
                row = cur.fetchone()
                if not row:
                    return {"success": False, "error": "Not found"}
                root_url, depth, max_pages = row

                # Re-crawl pages using existing index_web_page task
                cur.execute("SELECT url FROM web_pages WHERE source_id=%s", (source_id,))
                existing_urls = {r[0] for r in cur.fetchall()}

        try:
            import requests
            from bs4 import BeautifulSoup
            from urllib.parse import urljoin, urlparse

            visited, queue = set(), [root_url]
            pages_crawled  = 0
            base_domain    = urlparse(root_url).netloc

            while queue and pages_crawled < max_pages:
                url = queue.pop(0)
                if url in visited:
                    continue
                visited.add(url)
                try:
                    resp = requests.get(url, timeout=15, headers={"User-Agent": "DocuAI-Bot/2.0"})
                    if resp.status_code != 200:
                        continue
                    soup = BeautifulSoup(resp.text, "html.parser")
                    text = soup.get_text(separator="\n", strip=True)

                    # Queue in index_web_page for embedding
                    index_web_page.apply_async(args=[source_id, url, soup.title.string if soup.title else url, text])
                    pages_crawled += 1

                    if depth > 1:
                        for a in soup.find_all("a", href=True):
                            href = urljoin(url, a["href"])
                            if urlparse(href).netloc == base_domain and href not in visited:
                                queue.append(href)
                except Exception:
                    continue
        except ImportError:
            pass

        with conn:
            with conn.cursor() as cur:
                cur.execute(
                    "UPDATE web_sources SET status='indexed', last_crawled_at=NOW() WHERE id=%s",
                    (source_id,)
                )
                # Push a notification to the source owner
                cur.execute(
                    "SELECT owner_id, title, url FROM web_sources WHERE id=%s",
                    (source_id,)
                )
                row = cur.fetchone()
                if row:
                    owner_id, ws_title, ws_url = row
                    label = ws_title or ws_url or f"source #{source_id}"
                    cur.execute("""
                        INSERT INTO notifications (user_id, type, title, message, link, is_read, created_at)
                        VALUES (%s, 'recrawl_done', %s, %s, %s, FALSE, NOW())
                    """, (
                        owner_id,
                        "Web source re-crawled",
                        f'"{label}" has been successfully re-crawled and re-indexed.',
                        "/web-sources",
                    ))
        conn.close()
        logger.info("recrawl_web_source complete", source_id=source_id)
        return {"success": True}
    except Exception as e:
        logger.error("recrawl_web_source failed", source_id=source_id, error=str(e))
        return {"success": False, "error": str(e)}


# ── Cloud Sync Auto-scheduler Beat Task ──────────────────────────────────────

@celery_app.task(name="app.worker.scheduled_cloud_sync")
def scheduled_cloud_sync():
    """Trigger sync for cloud sources whose sync_frequency has elapsed. Run hourly via beat."""
    logger.info("Task started: scheduled_cloud_sync")
    import psycopg2
    try:
        conn = psycopg2.connect(
            host=settings.POSTGRES_HOST, port=int(settings.POSTGRES_PORT),
            dbname=settings.POSTGRES_DB, user=settings.POSTGRES_USER,
            password=settings.POSTGRES_PASSWORD,
        )
        due = []
        with conn:
            with conn.cursor() as cur:
                cur.execute(
                    """SELECT id FROM cloud_sources
                       WHERE sync_frequency != 'manual' AND status != 'syncing'
                         AND (last_sync_at IS NULL
                              OR (sync_frequency='hourly'  AND last_sync_at < NOW() - INTERVAL '1 hour')
                              OR (sync_frequency='daily'   AND last_sync_at < NOW() - INTERVAL '1 day')
                              OR (sync_frequency='weekly'  AND last_sync_at < NOW() - INTERVAL '7 days'))"""
                )
                due = [r[0] for r in cur.fetchall()]
        conn.close()
        for sid in due:
            sync_cloud_source.apply_async(args=[sid])
        logger.info("scheduled_cloud_sync: queued", count=len(due))
        return {"queued": due}
    except Exception as e:
        logger.error("scheduled_cloud_sync failed", error=str(e))
        return {"error": str(e)}


# ── Expiry Notification Beat Task ────────────────────────────────────────────

@celery_app.task(name="app.worker.notify_expiry_soon")
def notify_expiry_soon():
    """
    Create in-app notifications for documents expiring within 7 or 30 days.
    Runs daily via beat.  One notification per document per window per owner.
    """
    logger.info("Task started: notify_expiry_soon")
    import psycopg2
    try:
        conn = psycopg2.connect(
            host=settings.POSTGRES_HOST, port=int(settings.POSTGRES_PORT),
            dbname=settings.POSTGRES_DB, user=settings.POSTGRES_USER,
            password=settings.POSTGRES_PASSWORD,
        )
        inserted = 0
        with conn:
            with conn.cursor() as cur:
                # Fetch docs expiring within 30 days that haven't been notified yet today
                cur.execute("""
                    SELECT d.id, d.owner_id, d.original_filename, d.expires_at,
                           EXTRACT(DAY FROM d.expires_at - NOW())::int AS days_left
                    FROM documents d
                    WHERE d.is_expired = FALSE
                      AND d.expires_at IS NOT NULL
                      AND d.expires_at > NOW()
                      AND d.expires_at <= NOW() + INTERVAL '30 days'
                      AND NOT EXISTS (
                          SELECT 1 FROM notifications n
                          WHERE n.user_id = d.owner_id
                            AND n.type = 'expiry_warning'
                            AND n.message LIKE '%' || d.original_filename || '%'
                            AND n.created_at > NOW() - INTERVAL '20 hours'
                      )
                """)
                rows = cur.fetchall()

                for doc_id, owner_id, filename, expires_at, days_left in rows:
                    if days_left <= 7:
                        title = f"Document expiring in {days_left} day(s)"
                        urgency = "urgent"
                    else:
                        title = f"Document expiring in {days_left} days"
                        urgency = "reminder"

                    cur.execute("""
                        INSERT INTO notifications (user_id, type, title, message, link, is_read, created_at)
                        VALUES (%s, 'expiry_warning', %s, %s, %s, FALSE, NOW())
                    """, (
                        owner_id,
                        title,
                        f'"{filename}" will expire on {expires_at.strftime("%d %b %Y")}. '
                        f'Please renew or archive it.',
                        f"/documents?filter=expiring",
                    ))
                    inserted += 1

        conn.close()
        logger.info("notify_expiry_soon: notifications created", count=inserted)
        return {"inserted": inserted}
    except Exception as e:
        logger.error("notify_expiry_soon failed", error=str(e))
        return {"error": str(e)}


# ── Document Health Score Celery Task ────────────────────────────────────────

@celery_app.task(name="app.worker.compute_health_score")
def compute_health_score(document_id: int):
    """
    Compute a document health score (0–100) and persist it.
    Called on-demand from the /health endpoint or after indexing.

    Checks:
    - Is indexed (20 pts)
    - Has title (10 pts)
    - Has tags (10 pts)
    - Has description/summary (10 pts)
    - Has division assigned (10 pts)
    - Page count > 0 (10 pts)
    - Chunk count > 0 (10 pts)
    - Not expiring soon (10 pts)
    - Has doc_type (10 pts)
    """
    logger.info("Task started: compute_health_score", document_id=document_id)
    import psycopg2
    from datetime import datetime as _dt, timezone as _tz

    try:
        conn = psycopg2.connect(
            host=settings.POSTGRES_HOST, port=int(settings.POSTGRES_PORT),
            dbname=settings.POSTGRES_DB, user=settings.POSTGRES_USER,
            password=settings.POSTGRES_PASSWORD,
        )
        with conn:
            with conn.cursor() as cur:
                cur.execute("""
                    SELECT is_indexed, title, tags, description, summary,
                           division_id, page_count, chunk_count, expires_at, doc_type
                    FROM documents WHERE id = %s
                """, (document_id,))
                row = cur.fetchone()
                if not row:
                    conn.close()
                    return {"error": "document not found"}

                (is_indexed, title, tags, description, summary,
                 division_id, page_count, chunk_count, expires_at, doc_type) = row

                score = 0
                issues = []

                if is_indexed:
                    score += 20
                else:
                    issues.append("Document is not yet indexed.")

                if title and title.strip():
                    score += 10
                else:
                    issues.append("Missing title.")

                if tags:
                    score += 10
                else:
                    issues.append("No tags assigned.")

                if (description and description.strip()) or (summary and summary.strip()):
                    score += 10
                else:
                    issues.append("No description or summary.")

                if division_id:
                    score += 10
                else:
                    issues.append("Not assigned to a division.")

                if page_count and page_count > 0:
                    score += 10
                else:
                    issues.append("Page count unavailable.")

                if chunk_count and chunk_count > 0:
                    score += 10
                else:
                    issues.append("No content chunks stored.")

                if doc_type and doc_type.strip():
                    score += 10
                else:
                    issues.append("Document type not set.")

                if expires_at:
                    import json as _json
                    from datetime import timedelta
                    now = _dt.now(_tz.utc)
                    if expires_at.tzinfo is None:
                        expires_at = expires_at.replace(tzinfo=_tz.utc)
                    days_left = (expires_at - now).days
                    if days_left > 30:
                        score += 10
                    elif days_left > 7:
                        issues.append(f"Expiring in {days_left} days.")
                    else:
                        issues.append(f"Expiring very soon ({days_left} days).")
                else:
                    score += 10   # no expiry set = not at risk

                import json as _json
                cur.execute("""
                    UPDATE documents
                    SET health_score = %s,
                        health_issues = %s::jsonb,
                        health_checked_at = NOW()
                    WHERE id = %s
                """, (score, _json.dumps(issues), document_id))

        conn.close()
        logger.info("compute_health_score complete", document_id=document_id, score=score)
        return {"score": score, "issues": issues}
    except Exception as e:
        logger.error("compute_health_score failed", document_id=document_id, error=str(e))
        return {"error": str(e)}


# ── Celery Beat schedule ──────────────────────────────────────────────────────

celery_app.conf.beat_schedule = {
    "expire-documents-daily": {
        "task": "app.worker.expire_documents",
        "schedule": 86400,  # every 24 hours
    },
    "notify-expiry-soon-daily": {
        "task": "app.worker.notify_expiry_soon",
        "schedule": 86400,  # every 24 hours
    },
    "scheduled-web-recrawl-hourly": {
        "task": "app.worker.scheduled_web_recrawl",
        "schedule": 3600,   # every hour
    },
    "scheduled-cloud-sync-hourly": {
        "task": "app.worker.scheduled_cloud_sync",
        "schedule": 3600,
    },
}
