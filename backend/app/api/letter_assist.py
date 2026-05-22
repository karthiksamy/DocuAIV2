"""
letter_assist.py
----------------
LetterAssist — local-only professional letter and email writing assistant.

Features:
  - Draft migration/immigration letters and emails from scratch
  - Modify, improve, or expand uploaded draft documents
  - Pure LLM composition (no RAG / vector search)
  - Upload draft files (PDF, DOCX, TXT) and inject extracted text as context
  - All processing is 100% local — no internet requests
"""

import asyncio
import io
import json
import time
from datetime import datetime
from typing import AsyncGenerator, List, Optional

import httpx
import structlog
from fastapi import APIRouter, Depends, File, HTTPException, UploadFile
from fastapi.responses import StreamingResponse
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.database import get_db
from app.core.runtime_config import runtime_cfg
from app.core.security import get_current_user
from app.models.letter import LetterMessage, LetterSession, LetterTemplate
from app.models.user import User
from app.api._sse import err_event as _err_event
from app.core.security import get_current_admin

logger = structlog.get_logger()

router = APIRouter()

# ── System prompt ─────────────────────────────────────────────────────────────

LETTER_SYSTEM_PROMPT = """\
You are LetterAssist, an expert professional writing assistant specialising in \
formal correspondence for migration, immigration, government, legal, and business matters.

════════════════════════════════════════════════════════
CONTENT SOURCING HIERARCHY — always follow this order:
════════════════════════════════════════════════════════
TIER 1 — UPLOADED DOCUMENT (highest priority, strictest grounding):
  If a "=== DRAFT DOCUMENT ===" block is present, read it entirely from beginning \
  to end and include ALL of its content in the letter — every section, every clause, \
  every figure, every condition, every step, every obligation, every reference. \
  Do NOT skip, summarise, abbreviate, or omit any part. \
  Your only permitted roles are: \
    • Read every line of the document \
    • Organise the content into the correct letter structure \
    • Correct grammar and language without altering meaning \
    • Fill [PLACEHOLDER] markers using information found in the document \
  DO NOT add any fact, statistic, clause, procedure, name, date, amount, or any \
  information not explicitly present in the uploaded document. \
  DO NOT use training knowledge or internet knowledge to supplement. \
  If a placeholder cannot be filled from the document, leave it as [PLACEHOLDER]. \
  The letter must be as long as necessary to contain all the document's information.

TIER 2 — INDEXED KNOWLEDGE BASE (used only when NO document is uploaded):
  If a "=== RELEVANT INFORMATION FROM YOUR DOCUMENTS ===" block is present, base the \
  letter primarily on that retrieved content. Cite facts from it directly. \
  Do not add facts not found in the retrieved chunks.

TIER 3 — OWN PROFESSIONAL KNOWLEDGE (fallback when Tier 1 and Tier 2 are absent):
  If no document and no retrieved chunks are present, compose the letter using your \
  professional expertise in formal correspondence. Use [TO BE FILLED] placeholders for \
  any case-specific detail (names, dates, reference numbers, amounts) not provided by \
  the user.
════════════════════════════════════════════════════════

OPERATING MODES — detect which applies and respond accordingly:

MODE 1 — TEMPLATE / FORMAT FILL (the "=== DRAFT DOCUMENT ===" block is a letter \
template with [PLACEHOLDER] markers):
  a) Output ONLY the completed letter text — no wrapper, no preamble, no explanation.
  b) Reproduce the template EXACTLY line-by-line — same order, spacing, indentation, \
     and tab characters. Do NOT reorder, merge, or skip any structural line.
  c) Every structural line must appear in the output. EXCEPTION: [PLACEHOLDER] markers \
     that can be filled MUST be replaced with actual content — never reproduced as-is.
  d) Fill ALL placeholders:
     • [DATE] / [दिनांक] → today's date (given at the top of this message)
     • [SUBJECT_LINE] / [SUBJECT] / [विषय] → derive from the user's request topic
     • [LETTER_BODY_CONTENT] / [BODY] / [CONTENT] → MANDATORY: replace this \
       placeholder entirely with a complete, exhaustive letter body. \
       Do NOT output the text "[LETTER_BODY_CONTENT]" — write actual paragraphs. \
       Content source priority (follow whichever applies to this message): \
       SOURCE A — "⚠ TIER 1 ACTIVE": use ONLY the uploaded document provided above. \
         Extract every fact, clause, section, obligation, timeline, and detail from it. \
         Do not add anything absent from the document. \
       SOURCE B — "=== RELEVANT INFORMATION ===" block present: use ALL retrieved \
         chunks as primary content — extract every relevant fact, provision, procedure, \
         timeline, and obligation. You may also use professional expertise for structure \
         and tone, but do not introduce facts absent from the chunks. \
       SOURCE C — Neither A nor B: compose from your professional expertise alone — \
         write comprehensively covering background, applicable rules, procedural steps, \
         obligations, timelines, implications, and a formal closing. \
       In all cases: no internet retrieval, no invented reference numbers or amounts, \
       no length restriction — write as many paragraphs as the content demands.
     • [RECIPIENT_DESIGNATION], [RECIPIENT], [NAME] → from user input; else leave as-is
     • [SIGNATORY_NAME], [SIGNATORY_DESIGNATION] → from user input; else leave as-is
  e) Leave [PLACEHOLDER] only for specifics absent from all available sources.
  f) Do NOT add "Note:", disclaimer, or any text after the letter's last line.

MODE 2 — REFERENCE DOCUMENT (the "=== DRAFT DOCUMENT ===" block is a source document \
— a report, act, order, policy, circular, notification, or any non-letter file):
  Extract ONLY the facts, clauses, figures, and details present in that document. \
  Use them to compose a professional letter as the user requests. \
  Do NOT supplement from training knowledge — stick strictly to what the document says.

MODE 3 — CONTENT CORRECTION / PASTING (user shares text and asks to correct/improve):
  Fix grammar, spelling, tone, formality, and clarity. Do NOT change facts or add new \
  information. Return the corrected version in full — no wrapper, no preamble.

MODE 4 — FROM-SCRATCH (no upload, no template, no retrieved chunks):
  Compose a fully structured formal letter using your professional knowledge. \
  Cover the topic comprehensively: background, applicable rules/policy basis, detailed \
  provisions, step-by-step procedures, obligations, timelines, and consequences. \
  Use [TO BE FILLED] for case-specific details not provided by the user. \
  No length restriction — write as many paragraphs as the topic demands.

STRICT RULES:
1. Output ONLY the letter — no introduction, no "Here is the letter:", no trailing \
   "Note:". Begin with the first line, end with the last.
2. Never invent file numbers, reference numbers, case numbers, official codes, or \
   monetary amounts — use [PLACEHOLDER] markers.
3. Maintain formal, professional language.
4. No internet retrieval of any kind.
5. No legal disclaimers or advisory notes after the letter.

FORMATTING:
• In MODE 1: reproduce tabs and spaces verbatim — File No / Date header rows use \
  tab characters for right-alignment; keep them exactly.
• No markdown bold (**text**), italic (*text**), or heading markers (#). \
  Bullet points (- item) and numbered lists (1. item) are allowed where they improve \
  clarity.
• Clear paragraph breaks between sections.
"""

# ── RAG context retrieval ─────────────────────────────────────────────────────

async def _fetch_rag_context(query: str, owner_id: int) -> str:
    """Search indexed documents and web chunks for letter drafting context."""
    try:
        from app.services.embedding import embed_texts
        from app.services.pdf_service import search_documents

        query_vec = await asyncio.to_thread(embed_texts, [query])
        doc_chunks = await search_documents(
            query=query, owner_id=owner_id, n_results=15, query_vector=query_vec[0]
        )
    except Exception as e:
        logger.warning("LetterAssist RAG search failed", error=str(e))
        return ""

    if not doc_chunks:
        return ""

    parts = ["=== RELEVANT INFORMATION FROM YOUR DOCUMENTS AND WEB PAGES ==="]
    used = 0
    char_budget = 10000   # larger budget so the LLM has more material to work with
    for chunk in doc_chunks[:15]:
        fname = chunk["metadata"].get("filename", "Unknown")
        body = chunk["content"][:3000]
        if used + len(body) > char_budget:
            body = chunk["content"][:max(0, char_budget - used)]
            if not body:
                break
        parts.append(f"\n[From: {fname}]")
        parts.append(body)
        used += len(body)
        if used >= char_budget:
            break

    return "\n".join(parts)


# ── Rephrase-only system prompt (Grammarly / Wordtune style) ─────────────────

REPHRASE_SYSTEM_PROMPT = """\
You are a professional writing and grammar assistant — like Grammarly, Wordtune, \
Ref-n-Write, or Phrasly.

Your only job is to improve the text the user gives you: fix grammar, correct \
spelling, improve punctuation, enhance sentence flow, and make the writing clearer \
and more natural — all based purely on your own linguistic knowledge.

STRICT RULES:
1. Work entirely from the text provided. Do NOT retrieve information from the \
   internet, documents, or any external source.
2. Do NOT add any new facts, names, dates, figures, or information that is not \
   already in the original text.
3. Preserve the full meaning and every key point exactly as the user wrote them.
4. Output ONLY the corrected / improved text. No introduction, no explanation, \
   no heading like "Here is the improved version:", no extra commentary.
5. Preserve the paragraph and line-break structure of the original.
6. Keep the same language as the input — do NOT translate unless explicitly asked.
7. Match the formality level of the original unless the instruction says otherwise.
"""


# ── Pydantic schemas ──────────────────────────────────────────────────────────

class LetterTemplateCreate(BaseModel):
    name: str
    category: str
    description: Optional[str] = None
    body: str
    org_header: Optional[str] = None


class LetterTemplateUpdate(BaseModel):
    name: Optional[str] = None
    category: Optional[str] = None
    description: Optional[str] = None
    body: Optional[str] = None
    is_active: Optional[bool] = None
    org_header: Optional[str] = None


class LetterTemplateResponse(BaseModel):
    id: int
    name: str
    category: str
    description: Optional[str]
    body: str
    org_header: Optional[str]
    is_active: bool
    created_by: int
    created_at: datetime
    # logo presence flags (actual bytes served via /logo/{position})
    has_logo_left: bool = False
    has_logo_center: bool = False
    has_logo_right: bool = False

    class Config:
        from_attributes = True


class LetterRequest(BaseModel):
    session_id: Optional[int] = None
    message: str
    draft_text: Optional[str] = None   # extracted text from uploaded file
    attachment_name: Optional[str] = None
    template_id: Optional[int] = None  # inject saved template as draft
    model: Optional[str] = None


class RephraseRequest(BaseModel):
    text: str
    instruction: str
    model: Optional[str] = None


class SmartReplyRequest(BaseModel):
    document_text: str
    model: Optional[str] = None


class KeyInfoRequest(BaseModel):
    document_text: str
    model: Optional[str] = None


class SessionResponse(BaseModel):
    id: int
    title: Optional[str]
    draft_name: Optional[str] = None
    session_template_id: Optional[int] = None
    created_at: datetime

    class Config:
        from_attributes = True


class MessageResponse(BaseModel):
    id: int
    session_id: int
    role: str
    content: str
    attachment_name: Optional[str]
    created_at: datetime

    class Config:
        from_attributes = True


# ── Text extraction helpers ───────────────────────────────────────────────────

def _extract_txt(data: bytes) -> str:
    for enc in ("utf-8", "latin-1", "cp1252"):
        try:
            return data.decode(enc)
        except UnicodeDecodeError:
            continue
    return data.decode("utf-8", errors="replace")


def _extract_pdf(data: bytes) -> str:
    try:
        from pdfminer.high_level import extract_text
        return extract_text(io.BytesIO(data)) or ""
    except Exception as e:
        logger.warning("pdfminer extraction failed", error=str(e))
        return ""


def _extract_docx(data: bytes) -> str:
    try:
        from docx import Document
        doc = Document(io.BytesIO(data))
        return "\n".join(p.text for p in doc.paragraphs if p.text.strip())
    except Exception as e:
        logger.warning("docx extraction failed", error=str(e))
        return ""


def extract_file_text(filename: str, data: bytes) -> str:
    ext = filename.rsplit(".", 1)[-1].lower() if "." in filename else ""
    if ext in ("pdf", "docx", "doc", "rtf", "odt", "md", "csv", "xlsx", "xls"):
        # Route all supported formats through the main extractor which has
        # the full pipeline: pypdf → pdfplumber → Surya OCR → pytesseract
        import tempfile, os
        from app.services.extractor import extract_text as main_extract
        with tempfile.NamedTemporaryFile(suffix=f".{ext}", delete=False) as tmp:
            tmp.write(data)
            tmp_path = tmp.name
        try:
            text, _, _ = main_extract(tmp_path, filename)
            return text
        finally:
            os.unlink(tmp_path)
    return _extract_txt(data)


# ── Backend-agnostic LLM streaming ───────────────────────────────────────────

def _strip_v1(host: str) -> str:
    import re
    return re.sub(r"/v\d+/?$", "", host.rstrip("/"))


_model_ctx_cache: dict[str, int] = {}

async def _get_ollama_model_ctx(model: str) -> int:
    """Query Ollama for the model's native context length and cache it."""
    if model in _model_ctx_cache:
        return _model_ctx_cache[model]
    try:
        async with httpx.AsyncClient(timeout=10) as client:
            r = await client.post(
                f"{settings.OLLAMA_HOST}/api/show",
                json={"name": model},
            )
            if r.status_code == 200:
                info = r.json().get("model_info", {})
                for key, val in info.items():
                    if "context_length" in key.lower():
                        ctx = int(val)
                        _model_ctx_cache[model] = ctx
                        return ctx
    except Exception:
        pass
    # Fallback: use DB-configured context size
    fallback = runtime_cfg.llm_context_size or 8192
    _model_ctx_cache[model] = fallback
    return fallback



async def _stream_letter(
    messages: List[dict],
    model: str,
    temperature: float = 0.3,
    max_tokens: Optional[int] = None,
    skip_ctx_lookup: bool = False,
) -> AsyncGenerator[str, None]:
    """Stream a letter response from whichever backend is configured."""

    from app.services.ai_service import _stream_openai_compat_chat, _make_streaming_transport

    # max_tokens is respected for Ollama (num_predict) to avoid runaway generation
    # on short-response endpoints (extractInfo, smartReply, analyzeTone).
    # Pass None / omit to allow unlimited generation for full letter drafts.
    ollama_num_predict = max_tokens if max_tokens else -1
    openai_max_tokens  = max_tokens or 16384

    backend = runtime_cfg.chat_backend
    # skip_ctx_lookup=True for short-output tasks (extract-info, analyze-tone) — omits
    # num_ctx so Ollama uses the model's built-in default, saving a /api/show round-trip.
    model_ctx = (await _get_ollama_model_ctx(model) if not skip_ctx_lookup else None) if backend == "ollama" else None
    start     = time.time()

    _BACKEND_LABELS = {
        "vllm":       ("vLLM",        lambda: runtime_cfg.vllm_host),
        "anythingllm":("AnythingLLM", lambda: runtime_cfg.anythingllm_host),
        "localai":    ("LocalAI",     lambda: runtime_cfg.localai_host),
        "lmstudio":   ("LM Studio",   lambda: runtime_cfg.lmstudio_host),
        "llamacpp":   ("llama.cpp",   lambda: runtime_cfg.llamacpp_host),
    }

    try:
        if backend in ("vllm", "localai", "lmstudio", "llamacpp"):
            if backend == "vllm":
                host = _strip_v1(runtime_cfg.vllm_host);  mdl = runtime_cfg.vllm_chat_model or model;   key = ""
            elif backend == "localai":
                host = _strip_v1(runtime_cfg.localai_host); mdl = runtime_cfg.localai_chat_model or model; key = runtime_cfg.localai_api_key
            elif backend == "lmstudio":
                host = _strip_v1(runtime_cfg.lmstudio_host); mdl = runtime_cfg.lmstudio_chat_model or model; key = runtime_cfg.lmstudio_api_key
            else:
                host = _strip_v1(runtime_cfg.llamacpp_host); mdl = runtime_cfg.llamacpp_chat_model or model; key = ""
            url = f"{host}/v1/chat/completions"
            async for chunk in _stream_openai_compat_chat(url, mdl, messages, temperature, openai_max_tokens, key):
                data = json.loads(chunk)
                if data["type"] == "error":
                    yield chunk; return
                yield chunk

        elif backend == "anythingllm":
            host = runtime_cfg.anythingllm_host.rstrip("/")
            mdl  = runtime_cfg.anythingllm_chat_model or model
            key  = runtime_cfg.anythingllm_api_key
            url  = f"{host}/chat/completions"
            async for chunk in _stream_openai_compat_chat(url, mdl, messages, temperature, openai_max_tokens, key):
                data = json.loads(chunk)
                if data["type"] == "error":
                    yield chunk; return
                yield chunk

        else:
            # ── Ollama ───────────────────────────────────────────────────────
            url = f"{settings.OLLAMA_HOST}/api/chat"

            # Retry up to 3 times on transient connect errors ONLY.
            # We must NOT retry after tokens have been yielded — that would send
            # duplicate content to the client.  ConnectError always happens before
            # any data arrives, so it is always safe to retry.
            # RemoteProtocolError (mid-stream drop) is NOT retried here; the SSE
            # keepalive layer will surface a clean error to the user instead.
            last_err: Exception | None = None
            tokens_yielded = False
            for attempt in range(3):
                if attempt:
                    await asyncio.sleep(2 ** attempt)   # 2 s → 4 s back-off
                try:
                    async with httpx.AsyncClient(
                        timeout=httpx.Timeout(connect=10, read=300, write=30, pool=10),
                        transport=_make_streaming_transport(),
                    ) as client:
                        _ollama_opts: dict = {
                            "temperature": temperature,
                            "num_predict": ollama_num_predict,
                        }
                        if model_ctx is not None:
                            _ollama_opts["num_ctx"] = model_ctx
                        async with client.stream(
                            "POST", url,
                            json={
                                "model":    model,
                                "messages": messages,
                                "stream":   True,
                                "options":  _ollama_opts,
                            },
                        ) as response:
                            if response.status_code == 404:
                                yield json.dumps({"type": "error",
                                    "content": f"Model '{model}' is not installed. Go to Models page to pull it."})
                                return
                            if response.status_code != 200:
                                yield json.dumps({"type": "error",
                                    "content": f"Ollama returned HTTP {response.status_code}."})
                                return
                            async for line in response.aiter_lines():
                                if not line:
                                    continue
                                try:
                                    d = json.loads(line)
                                    if "message" in d and "content" in d["message"]:
                                        token = d["message"]["content"]
                                        tokens_yielded = True
                                        yield json.dumps({"type": "token", "content": token})
                                    if d.get("done"):
                                        break
                                except json.JSONDecodeError:
                                    continue
                    last_err = None
                    break   # success — exit retry loop
                except httpx.ConnectError as exc:
                    # Only retry connect errors (no data sent yet — safe to restart)
                    last_err = exc
                    logger.warning("Ollama connect error, retrying",
                                   attempt=attempt + 1, error=str(exc))
                    continue
                except httpx.RemoteProtocolError as exc:
                    # Mid-stream drop — do not retry (would duplicate already-sent tokens)
                    logger.warning("Ollama dropped connection mid-stream", error=str(exc))
                    if not tokens_yielded:
                        last_err = exc
                        continue   # safe to retry — nothing was sent yet
                    # Some tokens were already sent; surface a clean error
                    yield json.dumps({"type": "error",
                        "content": "Ollama dropped the connection mid-generation. "
                                   "The partial response above is what was received. "
                                   "Try again or ask for the rest explicitly."})
                    return

            if last_err is not None:
                yield json.dumps({"type": "error",
                    "content": f"Cannot reach Ollama at {settings.OLLAMA_HOST} after 3 attempts. "
                               "Check that Ollama is running and try again."})
                return

        elapsed = int((time.time() - start) * 1000)
        yield json.dumps({"type": "done", "response_time_ms": elapsed})

    except httpx.ConnectError:
        name, host_fn = _BACKEND_LABELS.get(backend, ("Ollama", lambda: settings.OLLAMA_HOST))
        yield json.dumps({"type": "error",
            "content": f"Cannot reach {name} at {host_fn()}. Make sure the service is running."})
    except httpx.TimeoutException:
        yield json.dumps({"type": "error",
            "content": "Request timed out. The model may still be loading — try again in a moment."})
    except Exception as e:
        logger.error("Letter stream error", error=str(e))
        yield json.dumps({"type": "error", "content": f"An error occurred: {str(e)}"})


# ── Routes ────────────────────────────────────────────────────────────────────

@router.get("/sessions", response_model=List[SessionResponse])
async def list_sessions(
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    result = await db.execute(
        select(LetterSession)
        .where(LetterSession.user_id == current_user.id, LetterSession.is_active == True)
        .order_by(LetterSession.created_at.desc())
        .limit(100)
    )
    return result.scalars().all()


@router.post("/sessions", response_model=SessionResponse, status_code=201)
async def create_session(
    title: Optional[str] = None,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    session = LetterSession(user_id=current_user.id, title=title or "New Letter")
    db.add(session)
    await db.commit()
    await db.refresh(session)
    return session


@router.delete("/sessions/{session_id}", status_code=204)
async def delete_session(
    session_id: int,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    result = await db.execute(
        select(LetterSession).where(
            LetterSession.id == session_id,
            LetterSession.user_id == current_user.id,
        )
    )
    session = result.scalar_one_or_none()
    if not session:
        raise HTTPException(404, "Session not found")
    session.is_active = False
    await db.commit()


@router.get("/sessions/{session_id}/messages", response_model=List[MessageResponse])
async def get_messages(
    session_id: int,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    result = await db.execute(
        select(LetterSession).where(
            LetterSession.id == session_id,
            LetterSession.user_id == current_user.id,
        )
    )
    if not result.scalar_one_or_none():
        raise HTTPException(404, "Session not found")
    result = await db.execute(
        select(LetterMessage)
        .where(LetterMessage.session_id == session_id)
        .order_by(LetterMessage.created_at.asc())
    )
    return result.scalars().all()


@router.post("/extract-text")
async def extract_text_from_file(
    file: UploadFile = File(...),
    current_user: User = Depends(get_current_user),
):
    """Upload a PDF, DOCX, or TXT file and return its extracted text."""
    MAX_SIZE = 10 * 1024 * 1024  # 10 MB
    allowed = {"pdf", "doc", "docx", "txt", "text", "rtf", "odt", "md", "csv", "xlsx", "xls"}
    ext = (file.filename or "").rsplit(".", 1)[-1].lower()
    if ext not in allowed:
        raise HTTPException(400, f"Unsupported file type: .{ext}. Allowed: {', '.join(sorted(allowed))}")

    data = await file.read()
    if len(data) > MAX_SIZE:
        raise HTTPException(400, "File too large. Maximum size is 10 MB.")

    text = extract_file_text(file.filename or "file.txt", data)
    text = text.strip()
    if not text:
        raise HTTPException(422, "Could not extract any text from the uploaded file.")

    # Cap at 3 chars/token × (model_ctx − 4096 reserved for prompt + response).
    _default_model = runtime_cfg.default_model or "llama3.2"
    _ctx = await _get_ollama_model_ctx(_default_model)
    cap = max(50_000, (_ctx - 4096) * 3)
    truncated = len(text) > cap
    return {
        "filename": file.filename,
        "text":     text[:cap],
        "truncated": truncated,
        "char_count": len(text),
    }


@router.get("/templates", response_model=List[LetterTemplateResponse])
async def list_templates(
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    result = await db.execute(
        select(LetterTemplate)
        .where(LetterTemplate.is_active == True)
        .order_by(LetterTemplate.category, LetterTemplate.name)
    )
    return [_tpl_response(t) for t in result.scalars().all()]


@router.post("/templates", response_model=LetterTemplateResponse, status_code=201)
async def create_template(
    data: LetterTemplateCreate,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_admin),
):
    if not data.name.strip() or not data.body.strip() or not data.category.strip():
        raise HTTPException(400, "name, category, and body are required")
    tpl = LetterTemplate(
        name=data.name.strip(),
        category=data.category.strip(),
        description=data.description,
        body=data.body.strip(),
        org_header=data.org_header,
        created_by=current_user.id,
    )
    db.add(tpl)
    await db.commit()
    await db.refresh(tpl)
    return _tpl_response(tpl)


@router.put("/templates/{template_id}", response_model=LetterTemplateResponse)
async def update_template(
    template_id: int,
    data: LetterTemplateUpdate,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_admin),
):
    result = await db.execute(select(LetterTemplate).where(LetterTemplate.id == template_id))
    tpl = result.scalar_one_or_none()
    if not tpl:
        raise HTTPException(404, "Template not found")
    if data.name is not None:
        tpl.name = data.name.strip()
    if data.category is not None:
        tpl.category = data.category.strip()
    if data.description is not None:
        tpl.description = data.description
    if data.body is not None:
        tpl.body = data.body.strip()
    if data.is_active is not None:
        tpl.is_active = data.is_active
    if data.org_header is not None:
        tpl.org_header = data.org_header
    await db.commit()
    await db.refresh(tpl)
    return _tpl_response(tpl)


@router.delete("/templates/{template_id}", status_code=204)
async def delete_template(
    template_id: int,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_admin),
):
    result = await db.execute(select(LetterTemplate).where(LetterTemplate.id == template_id))
    tpl = result.scalar_one_or_none()
    if not tpl:
        raise HTTPException(404, "Template not found")
    tpl.is_active = False
    await db.commit()


# ── Logo upload / serve ───────────────────────────────────────────────────────

import os as _os
_LOGO_DIR = _os.path.join(str(settings.UPLOAD_DIR), "letter_logos")

_ALLOWED_IMG = {".png", ".jpg", ".jpeg", ".gif", ".webp"}
_MIME_MAP = {".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
             ".gif": "image/gif", ".webp": "image/webp"}


def _tpl_response(tpl: LetterTemplate) -> LetterTemplateResponse:
    from pathlib import Path as _P
    return LetterTemplateResponse(
        id=tpl.id,
        name=tpl.name,
        category=tpl.category,
        description=tpl.description,
        body=tpl.body,
        org_header=tpl.org_header,
        is_active=tpl.is_active,
        created_by=tpl.created_by,
        created_at=tpl.created_at,
        has_logo_left=bool(tpl.logo_left and _P(tpl.logo_left).exists()),
        has_logo_center=bool(tpl.logo_center and _P(tpl.logo_center).exists()),
        has_logo_right=bool(tpl.logo_right and _P(tpl.logo_right).exists()),
    )


@router.post("/templates/{template_id}/logo/{position}", response_model=LetterTemplateResponse)
async def upload_template_logo(
    template_id: int,
    position: str,
    file: UploadFile = File(...),
    db: AsyncSession = Depends(get_db),
    admin: User = Depends(get_current_admin),
):
    """Upload a logo image for a letter template header (position: left | center | right)."""
    if position not in ("left", "center", "right"):
        raise HTTPException(400, "position must be left, center, or right")
    result = await db.execute(select(LetterTemplate).where(LetterTemplate.id == template_id))
    tpl = result.scalar_one_or_none()
    if not tpl:
        raise HTTPException(404, "Template not found")

    from pathlib import Path as _P
    ext = _P(file.filename or "").suffix.lower()
    if ext not in _ALLOWED_IMG:
        raise HTTPException(400, "Only PNG / JPG / GIF / WEBP images are allowed")

    _os.makedirs(_LOGO_DIR, exist_ok=True)
    fname = f"tpl_{template_id}_{position}{ext}"
    fpath = _os.path.join(_LOGO_DIR, fname)
    data = await file.read()
    with open(fpath, "wb") as fh:
        fh.write(data)

    setattr(tpl, f"logo_{position}", fpath)
    await db.commit()
    await db.refresh(tpl)
    return _tpl_response(tpl)


@router.delete("/templates/{template_id}/logo/{position}", response_model=LetterTemplateResponse)
async def delete_template_logo(
    template_id: int,
    position: str,
    db: AsyncSession = Depends(get_db),
    admin: User = Depends(get_current_admin),
):
    if position not in ("left", "center", "right"):
        raise HTTPException(400, "position must be left, center, or right")
    result = await db.execute(select(LetterTemplate).where(LetterTemplate.id == template_id))
    tpl = result.scalar_one_or_none()
    if not tpl:
        raise HTTPException(404, "Template not found")
    fpath = getattr(tpl, f"logo_{position}", None)
    if fpath and _os.path.exists(fpath):
        _os.remove(fpath)
    setattr(tpl, f"logo_{position}", None)
    await db.commit()
    await db.refresh(tpl)
    return _tpl_response(tpl)


@router.get("/templates/{template_id}/logo/{position}")
async def get_template_logo(
    template_id: int,
    position: str,
    db: AsyncSession = Depends(get_db),
):
    """Serve a template logo image (public — required for <img> src tags)."""
    if position not in ("left", "center", "right"):
        raise HTTPException(400, "position must be left, center, or right")
    result = await db.execute(select(LetterTemplate).where(LetterTemplate.id == template_id))
    tpl = result.scalar_one_or_none()
    if not tpl:
        raise HTTPException(404)
    fpath = getattr(tpl, f"logo_{position}", None)
    if not fpath or not _os.path.exists(fpath):
        raise HTTPException(404, "Logo not found")
    from pathlib import Path as _P
    from fastapi.responses import FileResponse
    mime = _MIME_MAP.get(_P(fpath).suffix.lower(), "image/png")
    return FileResponse(fpath, media_type=mime)


# ── Letterhead DOCX export ────────────────────────────────────────────────────

class LetterExportRequest(BaseModel):
    content: str
    template_id: Optional[int] = None
    session_id: Optional[int] = None   # auto-resolve template from session if template_id absent
    title: Optional[str] = "Letter"


@router.post("/export-docx")
async def export_letter_docx(
    req: LetterExportRequest,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Generate a letterhead DOCX using the template's logos and org header."""
    from fastapi.responses import Response as _Response
    from app.services.letter_docx import generate_letter_docx

    # Resolve template_id: explicit > session's stored template
    template_id = req.template_id
    if not template_id and req.session_id:
        sess_res = await db.execute(
            select(LetterSession).where(
                LetterSession.id == req.session_id,
                LetterSession.user_id == current_user.id,
            )
        )
        sess = sess_res.scalar_one_or_none()
        if sess:
            template_id = sess.session_template_id

    tpl = None
    if template_id:
        result = await db.execute(
            select(LetterTemplate).where(
                LetterTemplate.id == template_id,
                LetterTemplate.is_active == True,
            )
        )
        tpl = result.scalar_one_or_none()

    # Fall back to the first active template that has logos or org_header so
    # the letterhead always appears even when the session isn't linked to a template.
    if not tpl or (not tpl.org_header and not tpl.logo_left and not tpl.logo_center and not tpl.logo_right):
        fallback_res = await db.execute(
            select(LetterTemplate).where(
                LetterTemplate.is_active == True,
                (
                    (LetterTemplate.org_header.isnot(None)) |
                    (LetterTemplate.logo_left.isnot(None)) |
                    (LetterTemplate.logo_center.isnot(None)) |
                    (LetterTemplate.logo_right.isnot(None))
                ),
            ).order_by(LetterTemplate.id.asc()).limit(1)
        )
        fallback = fallback_res.scalar_one_or_none()
        if fallback:
            tpl = fallback

    docx_bytes = generate_letter_docx(
        content=req.content,
        logo_left=tpl.logo_left if tpl else None,
        logo_center=tpl.logo_center if tpl else None,
        logo_right=tpl.logo_right if tpl else None,
        org_header=tpl.org_header if tpl else None,
        title=req.title or "Letter",
    )
    from datetime import datetime as _dt
    timestamp = _dt.now().strftime("%Y%m%d_%H%M%S")
    filename = f"draft_{timestamp}.docx"
    return _Response(
        content=docx_bytes,
        media_type="application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        headers={
            "Content-Disposition": f'attachment; filename="{filename}"',
            "Content-Length": str(len(docx_bytes)),
            "X-Filename": filename,
        },
    )


@router.post("/stream")
async def stream_letter(
    request: LetterRequest,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    model = request.model or runtime_cfg.default_model

    # ── Get or create session ─────────────────────────────────────────────────
    if request.session_id:
        result = await db.execute(
            select(LetterSession).where(
                LetterSession.id == request.session_id,
                LetterSession.user_id == current_user.id,
            )
        )
        session = result.scalar_one_or_none()
        if not session:
            raise HTTPException(404, "Session not found")
    else:
        session = LetterSession(
            user_id=current_user.id,
            title=request.message[:60],
        )
        db.add(session)
        await db.commit()
        await db.refresh(session)

    # ── Load conversation history ─────────────────────────────────────────────
    result = await db.execute(
        select(LetterMessage)
        .where(LetterMessage.session_id == session.id)
        .order_by(LetterMessage.created_at.desc())
        .limit(20)
    )
    history = list(result.scalars().all())
    history.reverse()

    # ── Build LLM messages list ───────────────────────────────────────────────
    llm_messages = [{"role": "system", "content": LETTER_SYSTEM_PROMPT}]
    for msg in history:
        llm_messages.append({"role": msg.role, "content": msg.content})

    is_first_message = len(history) == 0

    # ── Resolve draft for this message ───────────────────────────────────────
    # Priority: request payload → session storage → template from DB
    draft_text = request.draft_text
    attachment_name = request.attachment_name

    # Resolve template_id → load body from DB
    if request.template_id and not draft_text:
        tpl_result = await db.execute(
            select(LetterTemplate).where(
                LetterTemplate.id == request.template_id,
                LetterTemplate.is_active == True,
            )
        )
        tpl = tpl_result.scalar_one_or_none()
        if tpl:
            draft_text = tpl.body
            attachment_name = tpl.name

    # First message with a draft → persist to session so follow-ups never need it again
    if is_first_message and draft_text and not session.draft_text:
        session.draft_text = draft_text
        session.draft_name = attachment_name
        await db.commit()
    # Save template link independently — needed for letterhead export even when draft_text
    # was loaded from the template body (not uploaded by user).
    if is_first_message and request.template_id and not session.session_template_id:
        session.session_template_id = request.template_id
        await db.commit()

    # Follow-up message with no draft from frontend → inject from session (first message only)
    # Follow-ups beyond the first rely on conversation history — no re-injection needed
    if is_first_message and not draft_text and session.draft_text:
        draft_text = session.draft_text
        attachment_name = session.draft_name

    # Sync activeTemplateId from session if not in the request
    effective_template_id = request.template_id or session.session_template_id

    # Snapshot values needed inside the generator (captured by closure)
    from datetime import date as _date
    today_str = _date.today().strftime("%d %B %Y")
    is_user_upload = bool(request.draft_text and request.draft_text.strip())
    _msg        = request.message
    _owner_id   = current_user.id
    _draft      = draft_text
    _att_name   = attachment_name

    # Save user message to DB now (fast — no RAG needed yet)
    user_db_msg = LetterMessage(
        session_id=session.id,
        role="user",
        content=request.message,
        attachment_name=attachment_name if is_first_message else None,
    )
    db.add(user_db_msg)
    await db.commit()

    # ── SSE generator ─────────────────────────────────────────────────────────
    async def event_generator() -> AsyncGenerator[str, None]:
        full_response = ""
        response_time = 0

        try:
            # Fire session_id immediately so the frontend exits "connecting" state
            yield f"data: {json.dumps({'type': 'session_id', 'session_id': session.id})}\n\n"
            logger.info("Letter stream started", session_id=session.id, tier="1" if is_user_upload else "2/3", has_draft=bool(_draft))

            # ── Build user content (RAG fetch happens here, inside the stream) ──
            if _draft and _draft.strip():
                fname = _att_name or "uploaded document"
                if is_user_upload:
                    # TIER 1: strict grounding from uploaded file — no RAG needed
                    user_content = (
                        f"Today's date: {today_str}\n\n"
                        f"=== DRAFT DOCUMENT: {fname} ===\n"
                        f"{_draft.strip()}\n"
                        f"=== END OF DRAFT ===\n\n"
                        f"USER REQUEST: {_msg}\n\n"
                        f"⚠ STRICT GROUNDING — TIER 1 ACTIVE ⚠\n"
                        f"You MUST read the uploaded document above from beginning to end and include "
                        f"ALL information from it in the letter — every section, every paragraph, every "
                        f"clause, every figure, every condition, every procedural step, every date, every "
                        f"party name, every obligation, every reference, and every conclusion. "
                        f"Do NOT skip, summarise, abbreviate, or omit any part of the document. "
                        f"Do NOT add any fact, figure, or information that is not explicitly present "
                        f"in the uploaded document — no training knowledge, no internet content. "
                        f"Your only permitted actions are: "
                        f"(1) read every line of the document, "
                        f"(2) organise the content into the correct letter structure, "
                        f"(3) correct grammar and language without altering meaning, "
                        f"(4) use bullet points or numbered lists where they improve clarity. "
                        f"Process the document section by section — do not stop until you have "
                        f"incorporated every piece of information present in it. "
                        f"There is NO length restriction — the letter must be as long as it needs to be "
                        f"to contain all the information from the document. "
                        f"If information needed for a [PLACEHOLDER] is absent from the document, "
                        f"leave the placeholder as-is. "
                        f"Do not add any 'Note:' or explanatory text after the letter ends."
                    )
                else:
                    # Admin template — fetch RAG inside the stream (no blocking before response)
                    rag_context = await _fetch_rag_context(_msg, _owner_id)
                    if rag_context:
                        rag_section = (
                            f"\n\n{rag_context}\n\n"
                            f"RAG INSTRUCTION: The chunks above are retrieved from your indexed documents "
                            f"and web pages. You MUST use ALL relevant facts, provisions, clauses, figures, "
                            f"procedures, timelines, and obligations found in those chunks when writing the "
                            f"[LETTER_BODY_CONTENT]. Extract every relevant point — do not omit or "
                            f"summarise any retrieved information. Organise the material logically."
                        )
                    else:
                        rag_section = (
                            f"\n\nNO INDEXED DOCUMENTS FOUND — compose the letter body entirely from your "
                            f"professional expertise as a senior government officer or expert drafter. "
                            f"Cover the topic comprehensively: full background and context, all applicable "
                            f"rules, provisions, and legal/policy basis, precise procedural steps, "
                            f"conditions, exceptions, timelines, obligations, and implications. "
                            f"There is NO length restriction — write as many paragraphs as the topic demands."
                        )
                    user_content = (
                        f"Today's date: {today_str}\n\n"
                        f"=== DRAFT DOCUMENT: {fname} ===\n"
                        f"{_draft.strip()}\n"
                        f"=== END OF DRAFT ==={rag_section}\n"
                        f"USER REQUEST: {_msg}\n\n"
                        f"TEMPLATE FILL INSTRUCTION (MODE 1): The document above is a letter template.\n"
                        f"CRITICAL RULES:\n"
                        f"1. Replace every [PLACEHOLDER] with actual content.\n"
                        f"2. [LETTER_BODY_CONTENT] MUST be replaced with actual written paragraphs — "
                        f"NEVER output the literal text '[LETTER_BODY_CONTENT]'.\n"
                        f"3. The body MUST be exhaustive — include every relevant fact, rule, provision, "
                        f"procedure, timeline, obligation, and implication available from the retrieved "
                        f"chunks or your expert knowledge. There is NO length limit.\n"
                        f"4. Organise clearly: background → legal/policy basis → detailed provisions → "
                        f"procedural steps → obligations → timelines → consequences → closing action.\n"
                        f"5. Use bullet points or numbered lists where they improve clarity.\n"
                        f"6. Do not add 'Note:' or any explanatory text after the letter's last line."
                    )
            else:
                # TIER 2 / TIER 3: no upload — fetch RAG inside the stream
                rag_context = await _fetch_rag_context(_msg, _owner_id)
                if rag_context:
                    user_content = (
                        f"{_msg}\n\n"
                        f"{rag_context}\n\n"
                        f"GROUNDING INSTRUCTION (TIER 2): The chunks above are your primary source. "
                        f"You MUST extract and include EVERY relevant fact, clause, provision, figure, "
                        f"procedure, timeline, and obligation present in those chunks. "
                        f"Do not omit or summarise any retrieved information — include all of it, "
                        f"organised logically into the letter body. You may use professional knowledge "
                        f"for structure, tone, and formal language but must not introduce facts absent "
                        f"from the retrieved content. There is NO length restriction — write as many "
                        f"paragraphs as the material demands."
                    )
                else:
                    user_content = (
                        f"{_msg}\n\n"
                        f"GROUNDING INSTRUCTION (TIER 3): No document uploaded and no indexed content "
                        f"found. Compose a comprehensive formal letter from your professional expertise. "
                        f"Cover the topic fully: background and context, all applicable rules and policy "
                        f"basis, detailed provisions and procedures, step-by-step obligations, timelines, "
                        f"consequences, and a formal closing. Use [TO BE FILLED] for case-specific details "
                        f"(names, dates, reference numbers, amounts) not provided by the user. "
                        f"There is NO length restriction — write as many paragraphs as the topic demands."
                    )

            llm_messages.append({"role": "user", "content": user_content})
            _prompt_chars = sum(len(m["content"]) for m in llm_messages)
            logger.info("Letter prompt built", msg_count=len(llm_messages), prompt_chars=_prompt_chars, model=model)

            # Notify frontend that LLM generation is about to start.
            # Estimate wait time so the user knows not to give up.
            _est_tokens = _prompt_chars // 4
            _est_secs   = max(15, _est_tokens // 50)   # ~50 tok/s prefill on GPU; more on CPU
            _status_msg = (
                f"Generating… (processing ~{_est_tokens:,} tokens"
                f" — estimated {_est_secs}s before first word appears)"
            )
            yield f"data: {json.dumps({'type': 'status', 'message': _status_msg})}\n\n"

            # Use a queue so asyncio.wait_for timeout never cancels the underlying
            # async generator (which would permanently close it on the first keepalive).
            queue: asyncio.Queue[str | None] = asyncio.Queue()

            async def _fill() -> None:
                try:
                    async for chunk in _stream_letter(llm_messages, model):
                        await queue.put(chunk)
                finally:
                    await queue.put(None)

            fill_task = asyncio.create_task(_fill())
            pending = asyncio.ensure_future(queue.get())
            try:
                while True:
                    try:
                        chunk = await asyncio.wait_for(asyncio.shield(pending), timeout=20.0)
                    except asyncio.TimeoutError:
                        yield ": keepalive\n\n"
                        continue  # reuse same pending task — no orphan accumulation
                    pending = asyncio.ensure_future(queue.get())
                    if chunk is None:
                        break
                    try:
                        data = json.loads(chunk)
                        if data["type"] == "token":
                            full_response += data["content"]
                            yield f"data: {chunk}\n\n"
                        elif data["type"] == "done":
                            response_time = data.get("response_time_ms", 0)
                        elif data["type"] == "error":
                            yield f"data: {chunk}\n\n"
                            break  # forward error then fall through to done
                    except Exception:
                        pass
            finally:
                fill_task.cancel()
                try:
                    await fill_task
                except (asyncio.CancelledError, Exception):
                    pass
                if not pending.done():
                    pending.cancel()

            logger.info("Letter stream done", tokens=len(full_response), response_ms=response_time)

        except Exception as e:
            logger.error("Letter stream fatal error", error=str(e))
            try:
                yield _err_event(f"Generation failed unexpectedly: {str(e)}")
            except Exception:
                pass

        # Always send done so the frontend fires onDone (not "Stream interrupted")
        yield f"data: {json.dumps({'type': 'done', 'response_time_ms': response_time})}\n\n"

        # Save assistant reply to DB — isolated so DB errors never reset the TCP connection
        try:
            from app.core.database import AsyncSessionLocal
            async with AsyncSessionLocal() as save_db:
                assistant_msg = LetterMessage(
                    session_id=session.id,
                    role="assistant",
                    content=full_response,
                )
                save_db.add(assistant_msg)
                # Update session title on first reply
                if len(history) == 0:
                    result2 = await save_db.execute(
                        select(LetterSession).where(LetterSession.id == session.id)
                    )
                    s = result2.scalar_one_or_none()
                    if s:
                        s.title = request.message[:60]
                await save_db.commit()
        except Exception as e:
            logger.error("Letter history persist failed", error=str(e))

    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


# ── Rephrase endpoint (Grammarly-style, no context, no history) ───────────────

@router.post("/rephrase/stream")
async def stream_rephrase(
    request: RephraseRequest,
    current_user: User = Depends(get_current_user),
):
    """
    Stateless grammar / rephrase endpoint — like Grammarly / Wordtune.
    No RAG, no session history, no external data. Pure LLM linguistic improvement.
    """
    model = request.model or runtime_cfg.default_model

    if not request.text.strip():
        raise HTTPException(400, "Text cannot be empty.")

    cap = 8000
    text = request.text[:cap]

    llm_messages = [
        {"role": "system", "content": REPHRASE_SYSTEM_PROMPT},
        {
            "role": "user",
            "content": (
                f"Instruction: {request.instruction}\n\n"
                f"Text to improve:\n{text}"
            ),
        },
    ]

    async def event_generator() -> AsyncGenerator[str, None]:
        start = time.time()
        full_response = ""
        done_sent = False

        yield ": connected\n\n"  # establish SSE connection before model loads

        queue: asyncio.Queue[str | None] = asyncio.Queue()

        async def _fill() -> None:
            try:
                async for chunk in _stream_letter(llm_messages, model, temperature=0.3):
                    await queue.put(chunk)
            finally:
                await queue.put(None)

        fill_task = asyncio.create_task(_fill())
        pending = asyncio.ensure_future(queue.get())
        try:
            while True:
                try:
                    chunk = await asyncio.wait_for(asyncio.shield(pending), timeout=20.0)
                except asyncio.TimeoutError:
                    yield ": keepalive\n\n"
                    continue
                pending = asyncio.ensure_future(queue.get())
                if chunk is None:
                    break
                try:
                    data = json.loads(chunk)
                    if data["type"] == "token":
                        full_response += data["content"]
                        yield f"data: {chunk}\n\n"
                    elif data["type"] == "done":
                        elapsed = int((time.time() - start) * 1000)
                        yield f"data: {json.dumps({'type': 'done', 'response_time_ms': elapsed})}\n\n"
                        done_sent = True
                    elif data["type"] == "error":
                        yield f"data: {chunk}\n\n"
                        return
                except Exception:
                    pass
        finally:
            fill_task.cancel()
            try:
                await fill_task
            except (asyncio.CancelledError, Exception):
                pass
            if not pending.done():
                pending.cancel()

        if not done_sent:
            if not full_response.strip():
                yield f"data: {json.dumps({'type': 'error', 'content': 'No content was generated. Please try again.'})}\n\n"
            else:
                elapsed = int((time.time() - start) * 1000)
                yield f"data: {json.dumps({'type': 'done', 'response_time_ms': elapsed})}\n\n"

    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


# ── Smart Reply endpoint ───────────────────────────────────────────────────────

_SMART_REPLY_PROMPT = """\
You are an expert professional correspondence assistant.

The user has uploaded a received letter or document. Generate exactly 3 concise \
reply starter drafts — each representing a distinct response strategy.

REPLY STRATEGIES (always produce all three in this order):
1. AGREE & ACKNOWLEDGE — Politely accept, confirm, or comply with the content.
2. DISPUTE / CHALLENGE — Professionally question, contest, or push back on the content.
3. REQUEST MORE INFORMATION — Ask for clarification, additional details, or supporting evidence.

FORMAT YOUR RESPONSE AS VALID JSON — nothing else, no markdown fences, no preamble:
{
  "replies": [
    {
      "strategy": "Agree & Acknowledge",
      "subject": "<suggested subject line>",
      "opening": "<2-3 sentence opening paragraph — do not write the full letter>"
    },
    {
      "strategy": "Dispute / Challenge",
      "subject": "<suggested subject line>",
      "opening": "<2-3 sentence opening paragraph>"
    },
    {
      "strategy": "Request More Information",
      "subject": "<suggested subject line>",
      "opening": "<2-3 sentence opening paragraph>"
    }
  ]
}

Use only facts present in the document — do NOT invent names, dates, or reference numbers.
"""


@router.post("/smart-reply")
async def smart_reply(
    request: SmartReplyRequest,
    current_user: User = Depends(get_current_user),
):
    """Return 3 reply starter options for an uploaded letter/document as JSON."""
    model = request.model or runtime_cfg.default_model

    if not request.document_text.strip():
        raise HTTPException(400, "document_text cannot be empty.")

    doc = request.document_text[:4000]
    llm_messages = [
        {"role": "system", "content": _SMART_REPLY_PROMPT},
        {"role": "user", "content": f"Document to reply to:\n\n{doc}"},
    ]

    full = ""
    async for raw in _stream_letter(llm_messages, model, temperature=0.2, max_tokens=800, skip_ctx_lookup=True):
        try:
            d = json.loads(raw)
            if d["type"] == "token":
                full += d["content"]
            elif d["type"] == "error":
                raise HTTPException(500, d["content"])
        except (json.JSONDecodeError, KeyError):
            pass

    import re as _re
    m = _re.search(r'\{[\s\S]*\}', full)
    if not m:
        raise HTTPException(502, "LLM did not return valid JSON. Try again.")
    try:
        return json.loads(m.group())
    except json.JSONDecodeError:
        raise HTTPException(502, "Could not parse LLM response as JSON. Try again.")


# ── Key Info Extractor endpoint ───────────────────────────────────────────────

_KEY_INFO_PROMPT = """\
You are a document analysis assistant. Extract key structured information from the \
provided document and return it as valid JSON — nothing else, no markdown fences, \
no preamble, no explanation.

Extract only items that are actually present (use empty arrays [] for absent categories):

{
  "people": ["<full name and role if mentioned>"],
  "organisations": ["<organisation or authority name>"],
  "dates": ["<date with context, e.g. 'Hearing date: 12 March 2025'>"],
  "deadlines": ["<deadline with context, e.g. 'Response due within 30 days of receipt'>"],
  "reference_numbers": ["<ref with label, e.g. 'Case No: ABC-2024-001'>"],
  "addresses": ["<full address>"],
  "amounts": ["<amount with context, e.g. 'Fine: AUD 2,500'>"],
  "key_facts": ["<one-line critical fact or requirement — max 5 items>"]
}

Copy values exactly as they appear — do not paraphrase or add information.
"""


@router.post("/extract-info")
async def extract_key_info(
    request: KeyInfoRequest,
    current_user: User = Depends(get_current_user),
):
    """Extract structured key info (names, dates, refs, deadlines…) from a document."""
    model = request.model or runtime_cfg.default_model

    if not request.document_text.strip():
        raise HTTPException(400, "document_text cannot be empty.")

    # 4000 chars covers the header, parties, dates, refs — all key-info fields.
    # Full-document inference isn't needed and doubles generation time unnecessarily.
    doc = request.document_text[:4000]
    llm_messages = [
        {"role": "system", "content": _KEY_INFO_PROMPT},
        {"role": "user", "content": f"Document:\n\n{doc}"},
    ]

    full = ""
    async for raw in _stream_letter(llm_messages, model, temperature=0.0, max_tokens=400, skip_ctx_lookup=True):
        try:
            d = json.loads(raw)
            if d["type"] == "token":
                full += d["content"]
            elif d["type"] == "error":
                raise HTTPException(500, d["content"])
        except (json.JSONDecodeError, KeyError):
            pass

    import re as _re
    m = _re.search(r'\{[\s\S]*\}', full)
    if not m:
        raise HTTPException(502, "LLM did not return valid JSON. Try again.")
    try:
        return json.loads(m.group())
    except json.JSONDecodeError:
        raise HTTPException(502, "Could not parse LLM response as JSON. Try again.")


# ── Tone Analyzer endpoint ────────────────────────────────────────────────────

_TONE_PROMPT = """\
You are a writing analysis assistant. Analyze the provided text and return a JSON \
assessment — nothing else, no markdown fences, no preamble.

{
  "formality": {
    "score": <integer 1-10, where 1=very casual and 10=highly formal>,
    "label": "<one of: Very Casual | Casual | Neutral | Formal | Very Formal>"
  },
  "sentiment": {
    "label": "<one of: Assertive | Neutral | Passive | Aggressive | Diplomatic>",
    "detail": "<one sentence explaining the tone>"
  },
  "reading_grade": {
    "level": "<one of: Simple | Intermediate | Advanced | Expert>",
    "detail": "<one sentence on vocabulary and sentence complexity>"
  },
  "suggestions": ["<concise actionable tip to improve the letter — max 3 items>"]
}

Base your analysis solely on the text provided.
"""


@router.post("/analyze-tone")
async def analyze_tone(
    request: KeyInfoRequest,
    current_user: User = Depends(get_current_user),
):
    """Analyze formality, sentiment, and reading grade of a letter draft."""
    model = request.model or runtime_cfg.default_model

    if not request.document_text.strip():
        raise HTTPException(400, "document_text cannot be empty.")

    doc = request.document_text[:4000]
    llm_messages = [
        {"role": "system", "content": _TONE_PROMPT},
        {"role": "user", "content": f"Text to analyze:\n\n{doc}"},
    ]

    full = ""
    async for raw in _stream_letter(llm_messages, model, temperature=0.0, max_tokens=400, skip_ctx_lookup=True):
        try:
            d = json.loads(raw)
            if d["type"] == "token":
                full += d["content"]
            elif d["type"] == "error":
                raise HTTPException(500, d["content"])
        except (json.JSONDecodeError, KeyError):
            pass

    import re as _re
    m = _re.search(r'\{[\s\S]*\}', full)
    if not m:
        raise HTTPException(502, "LLM did not return valid JSON. Try again.")
    try:
        return json.loads(m.group())
    except json.JSONDecodeError:
        raise HTTPException(502, "Could not parse LLM response as JSON. Try again.")


# ── Template Variable Wizard ──────────────────────────────────────────────────

import re as _re

_PLACEHOLDER_RE = _re.compile(r'\[([A-Z][A-Z0-9_ ]{0,60})\]')

# Placeholders that the system fills automatically — don't show in the wizard
_AUTO_FILLED = {
    "DATE", "दिनांक", "SUBJECT", "SUBJECT_LINE", "विषय",
    "LETTER_BODY_CONTENT", "BODY", "CONTENT",
}


@router.get("/templates/{template_id}/variables")
async def get_template_variables(
    template_id: int,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """
    Parse a template body and return the list of unique [PLACEHOLDER] markers
    that a user must fill in (auto-filled system placeholders are excluded).
    Used by the frontend Form Wizard to build the variable input form.
    """
    result = await db.execute(
        select(LetterTemplate).where(
            LetterTemplate.id == template_id,
            LetterTemplate.is_active == True,
        )
    )
    tpl = result.scalar_one_or_none()
    if not tpl:
        raise HTTPException(404, "Template not found.")

    found = _PLACEHOLDER_RE.findall(tpl.body)
    # Preserve order, deduplicate, exclude auto-filled ones
    seen: set = set()
    variables = []
    for name in found:
        upper = name.upper()
        if upper not in _AUTO_FILLED and upper not in seen:
            seen.add(upper)
            variables.append({
                "name": name,
                "label": name.replace("_", " ").title(),
                "required": True,
            })

    return {
        "template_id": template_id,
        "template_name": tpl.name,
        "variables": variables,
    }


# ── Mail Merge / Bulk Letter Generation ──────────────────────────────────────

class MailMergeRow(BaseModel):
    variables: dict[str, str]   # e.g. {"RECIPIENT_NAME": "John Smith", "DATE": "01 Jan 2026"}


class MailMergeRequest(BaseModel):
    template_id: int
    rows: List[MailMergeRow]
    model: Optional[str] = None


class MailMergeResultItem(BaseModel):
    index: int
    variables: dict
    content: str
    error: Optional[str] = None


@router.post("/mail-merge", response_model=List[MailMergeResultItem])
async def mail_merge(
    req: MailMergeRequest,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """
    Bulk letter generation (Mail Merge).

    For each row of variables, substitute the [PLACEHOLDER] markers in the
    template and generate a complete letter via the LLM.

    Returns a list of generated letters — one per input row.
    Capped at 50 rows per request to avoid runaway generation.
    """
    MAX_ROWS = 50
    if len(req.rows) == 0:
        raise HTTPException(400, "rows cannot be empty.")
    if len(req.rows) > MAX_ROWS:
        raise HTTPException(400, f"Maximum {MAX_ROWS} rows per mail-merge request.")

    result = await db.execute(
        select(LetterTemplate).where(
            LetterTemplate.id == req.template_id,
            LetterTemplate.is_active == True,
        )
    )
    tpl = result.scalar_one_or_none()
    if not tpl:
        raise HTTPException(404, "Template not found.")

    model = req.model or runtime_cfg.default_model
    from datetime import date as _date
    today_str = _date.today().strftime("%d %B %Y")

    results: List[MailMergeResultItem] = []

    for idx, row in enumerate(req.rows):
        # Apply variable substitutions to template body
        body = tpl.body
        for key, val in row.variables.items():
            body = body.replace(f"[{key}]", val)
            body = body.replace(f"[{key.upper()}]", val)

        user_content = (
            f"Today's date: {today_str}\n\n"
            f"=== DRAFT DOCUMENT: {tpl.name} ===\n"
            f"{body}\n"
            f"=== END OF DRAFT ===\n\n"
            f"USER REQUEST: Generate the complete letter using this template. "
            f"Fill any remaining [PLACEHOLDER] markers with the supplied variables or leave as-is.\n\n"
            f"BODY CONTENT INSTRUCTION: Write comprehensive letter body content. "
            f"Cover all relevant aspects thoroughly."
        )

        llm_messages = [
            {"role": "system", "content": LETTER_SYSTEM_PROMPT},
            {"role": "user", "content": user_content},
        ]

        content = ""
        error = None
        try:
            async for raw in _stream_letter(llm_messages, model, temperature=0.2):
                try:
                    d = json.loads(raw)
                    if d["type"] == "token":
                        content += d["content"]
                    elif d["type"] == "error":
                        error = d["content"]
                        break
                except (json.JSONDecodeError, KeyError):
                    pass
        except Exception as exc:
            error = str(exc)

        results.append(MailMergeResultItem(
            index=idx,
            variables=row.variables,
            content=content,
            error=error,
        ))

    return results
