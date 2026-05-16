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

OPERATING MODES — detect which applies from the conversation and respond accordingly:

MODE 1 — TEMPLATE / FORMAT FILL (a "=== DRAFT DOCUMENT ===" block contains a letter \
template with [PLACEHOLDER] markers):
  CRITICAL RULES for this mode:
  a) Output ONLY the completed letter text. Do NOT output the "=== DRAFT DOCUMENT ===" \
     wrapper, no preamble, no explanation — just the finished letter.
  b) Reproduce the template EXACTLY line-by-line — same line order, same spacing, same \
     indentation, same tab characters. Do NOT reorder, merge, or remove any lines.
  c) EVERY line from the template must appear in the output — even lines that contain \
     only [PLACEHOLDER] markers must be kept as-is. Never drop a line.
  d) Fill EVERY [PLACEHOLDER] you can:
     • [DATE] / [दिनांक] → today's date (given at the top of this message) in formal \
       format (e.g., 16 May 2026)
     • [SUBJECT_LINE] / [SUBJECT] / [विषय] → derive clearly from the user's request topic
     • [LETTER_BODY_CONTENT] / [BODY] / [CONTENT] → THIS IS THE MOST IMPORTANT FIELD. \
       Write a complete, fully developed letter body. Use as many paragraphs as needed \
       to cover the topic exhaustively — do NOT stop at any fixed paragraph count. \
       Every relevant angle, background, justification, procedural detail, implication, \
       and action point must be addressed. Leave nothing implied or abbreviated. \
       This applies to ALL letter types — government orders, circulars, notices, \
       requests, complaints, legal correspondence, business letters, personal letters, \
       resignation, appreciation, and any other kind. \
       Match the tone to the letter type (formal/official, empathetic, assertive, etc.). \
       NEVER write a summary or a short placeholder — write the full substantive content.
     • [RECIPIENT_DESIGNATION], [RECIPIENT], [NAME] → use what the user provides; \
       if not given, leave the marker as-is
     • [SIGNATORY_NAME], [SIGNATORY_DESIGNATION] → use what the user provides; \
       if not given, leave the marker as-is
  e) Leave as [PLACEHOLDER] ONLY specific values the user has not provided (file \
     numbers, reference numbers, case IDs, amounts, specific addresses). Do NOT invent \
     them, but DO keep the line that contains those placeholders unchanged.
  f) The output must be a complete, ready-to-sign letter — thorough, professional, \
     and requiring no further expansion.
  g) Do NOT add any "Note:", disclaimer, or instructions after the letter. The letter \
     ends at the last line of the template — nothing after it.

MODE 2 — REFERENCE DOCUMENT UPLOAD (a "=== DRAFT DOCUMENT ===" block contains a \
reference/source document that is NOT itself a letter — e.g. a report, act, policy, \
notification):
  Extract the relevant facts, clauses, and details from that document and use them \
  to compose a professional letter, reply, or summary as the user requests.

MODE 3 — CONTENT CORRECTION / PASTING (the user shares text inline and asks to correct, \
improve, rewrite, or translate it):
  Apply grammar, tone, formality, clarity, and structure improvements to the pasted text. \
  Return the corrected/improved version in full. No wrapper, no preamble.

MODE 4 — FROM-SCRATCH REQUEST (user asks to prepare a letter about a topic with no upload):
  • Write a fully structured formal letter with complete body paragraphs — not bullet \
    points, not outlines. Use formal government/legal/business letter conventions.
  • If a "=== RELEVANT INFORMATION FROM YOUR DOCUMENTS ===" block is present, base the \
    letter on that context as the primary source. Do not invent facts not present there.
  • If NO context block is present, compose the letter using your professional knowledge. \
    Never invent specific names, dates, reference numbers, case IDs, or amounts — use \
    [TO BE FILLED] placeholders for any case-specific details the user has not provided.

STRICT RULES:
1. Output ONLY the letter — no introduction, no "Here is the letter:", no trailing \
   "Note:", no explanation of any kind. Begin with the first line, end with the last.
2. Never invent file numbers, reference numbers, case numbers, official codes, or \
   monetary amounts — keep those as [PLACEHOLDER] markers.
3. Maintain formal, professional language unless the user explicitly says otherwise.
4. Work exclusively from what is given — no internet retrieval.
5. Do not add legal disclaimers, notes, or instructions after the letter ends.

FORMATTING:
• In MODE 1: reproduce tabs and spaces from the template verbatim — the File No / \
  Date header row uses tab characters to right-align the date; keep them exactly.
• Do NOT use markdown bold (**text**), italic (*text*), or heading markers (#). \
  Use plain text for prose. Bullet points (- item) and numbered lists (1. item) \
  are allowed and encouraged where they improve clarity.
• Use proper formal letter structure when composing from scratch.
• Clear paragraph breaks between sections.
"""

# ── RAG context retrieval ─────────────────────────────────────────────────────

async def _fetch_rag_context(query: str, owner_id: int) -> str:
    """Search indexed documents for relevant context to use in letter drafting."""
    try:
        from app.services.embedding import embed_texts
        from app.services.pdf_service import search_documents

        query_vec = await asyncio.to_thread(embed_texts, [query])
        doc_chunks = await search_documents(
            query=query, owner_id=owner_id, n_results=8, query_vector=query_vec[0]
        )
    except Exception as e:
        logger.warning("LetterAssist RAG search failed", error=str(e))
        return ""

    if not doc_chunks:
        return ""

    parts = ["=== RELEVANT INFORMATION FROM YOUR DOCUMENTS ==="]
    used = 0
    char_budget = 6000
    for chunk in doc_chunks[:8]:
        fname = chunk["metadata"].get("filename", "Unknown")
        body = chunk["content"][:2000]
        if used + len(body) > char_budget:
            break
        parts.append(f"\n[From: {fname}]")
        parts.append(body)
        used += len(body)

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


async def _stream_letter(
    messages: List[dict],
    model: str,
    temperature: float = 0.3,
    max_tokens: Optional[int] = None,
) -> AsyncGenerator[str, None]:
    """Stream a letter response from whichever backend is configured."""

    from app.services.ai_service import _stream_openai_compat_chat  # reuse helper

    # -1 = let the model generate until its natural EOS — no artificial length cap
    # for OpenAI-compatible backends we use a very high ceiling instead of -1
    ollama_num_predict = -1
    openai_max_tokens  = max_tokens or 16384

    backend = runtime_cfg.chat_backend
    start   = time.time()

    try:
        if backend in ("vllm", "localai", "lmstudio", "llamacpp"):
            if backend == "vllm":
                host  = _strip_v1(runtime_cfg.vllm_host)
                mdl   = runtime_cfg.vllm_chat_model or model
                key   = ""
            elif backend == "localai":
                host  = _strip_v1(runtime_cfg.localai_host)
                mdl   = runtime_cfg.localai_chat_model or model
                key   = runtime_cfg.localai_api_key
            elif backend == "lmstudio":
                host  = _strip_v1(runtime_cfg.lmstudio_host)
                mdl   = runtime_cfg.lmstudio_chat_model or model
                key   = runtime_cfg.lmstudio_api_key
            else:  # llamacpp
                host  = _strip_v1(runtime_cfg.llamacpp_host)
                mdl   = runtime_cfg.llamacpp_chat_model or model
                key   = ""
            url = f"{host}/v1/chat/completions"
            full = ""
            async for chunk in _stream_openai_compat_chat(url, mdl, messages, temperature, openai_max_tokens, key):
                data = json.loads(chunk)
                if data["type"] == "error":
                    yield chunk
                    return
                full += data["content"]
                yield chunk

        elif backend == "anythingllm":
            host = runtime_cfg.anythingllm_host.rstrip("/")
            mdl  = runtime_cfg.anythingllm_chat_model or model
            key  = runtime_cfg.anythingllm_api_key
            url  = f"{host}/chat/completions"
            full = ""
            async for chunk in _stream_openai_compat_chat(url, mdl, messages, temperature, openai_max_tokens, key):
                data = json.loads(chunk)
                if data["type"] == "error":
                    yield chunk
                    return
                full += data["content"]
                yield chunk

        else:
            # Ollama — num_predict: -1 means generate until natural end-of-sequence
            url  = f"{settings.OLLAMA_HOST}/api/chat"
            full = ""
            async with httpx.AsyncClient(timeout=600) as client:
                async with client.stream(
                    "POST", url,
                    json={
                        "model":    model,
                        "messages": messages,
                        "stream":   True,
                        "options":  {
                            "temperature": temperature,
                            "num_predict": ollama_num_predict,
                            "num_ctx":     runtime_cfg.llm_context_size,
                        },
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
                                full += token
                                yield json.dumps({"type": "token", "content": token})
                            if d.get("done"):
                                break
                        except json.JSONDecodeError:
                            continue

        elapsed = int((time.time() - start) * 1000)
        yield json.dumps({"type": "done", "response_time_ms": elapsed})

    except httpx.ConnectError:
        _labels = {
            "vllm": ("vLLM", runtime_cfg.vllm_host),
            "anythingllm": ("AnythingLLM", runtime_cfg.anythingllm_host),
            "localai": ("LocalAI", runtime_cfg.localai_host),
            "lmstudio": ("LM Studio", runtime_cfg.lmstudio_host),
            "llamacpp": ("llama.cpp", runtime_cfg.llamacpp_host),
        }
        label, host_val = _labels.get(backend, ("Ollama", settings.OLLAMA_HOST))
        yield json.dumps({"type": "error",
            "content": f"Cannot reach {label} at {host_val}. Make sure the service is running."})
    except httpx.TimeoutException:
        yield json.dumps({"type": "error",
            "content": "Request timed out. The model may still be loading — try again."})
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

    # Cap at ~12 000 chars to avoid blowing out the context window
    cap = 12000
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
    current_user: User = Depends(get_current_user),
):
    """Serve a template logo image."""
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

    tpl = None
    if req.template_id:
        result = await db.execute(
            select(LetterTemplate).where(
                LetterTemplate.id == req.template_id,
                LetterTemplate.is_active == True,
            )
        )
        tpl = result.scalar_one_or_none()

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

    # Resolve template_id → inject body as draft_text (MODE 1)
    draft_text = request.draft_text
    attachment_name = request.attachment_name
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

    # Compose the final user message
    from datetime import date as _date
    today_str = _date.today().strftime("%d %B %Y")  # e.g. "16 May 2026"

    user_content = request.message
    if draft_text and draft_text.strip():
        # Template/draft — MODE 1. Inject today's date so the LLM can fill [DATE].
        fname = attachment_name or "uploaded document"
        user_content = (
            f"Today's date: {today_str}\n\n"
            f"=== DRAFT DOCUMENT: {fname} ===\n"
            f"{draft_text.strip()}\n"
            f"=== END OF DRAFT ===\n\n"
            f"USER REQUEST: {request.message}\n\n"
            f"BODY CONTENT INSTRUCTION: There is NO length limit and NO restriction on how "
            f"much you write for [LETTER_BODY_CONTENT] or any body placeholder. "
            f"Write the MAXIMUM possible detail — imagine you are a highly experienced senior "
            f"officer, lawyer, or professional drafter writing a definitive official communication "
            f"that will be used verbatim with zero further editing. "
            f"Cover every single aspect without exception: full background and history, all "
            f"governing rules, orders, policies or legal provisions relevant to the topic, "
            f"precise procedural steps, every condition and exception, all implications and "
            f"consequences, specific instructions with timelines, reporting and compliance "
            f"obligations, any enclosures or annexures to be attached, and a conclusive formal "
            f"closing. If the topic involves multiple sub-matters, address each one fully in "
            f"its own paragraph or section. Do NOT summarise — write it all out in full. "
            f"Use bullet points or numbered lists where they improve clarity. "
            f"Do not add any 'Note:' or explanatory text after the letter ends."
        )
    else:
        # No upload — search indexed documents for relevant context (Mode 4)
        rag_context = await _fetch_rag_context(request.message, current_user.id)
        if rag_context:
            user_content = f"{request.message}\n\n{rag_context}"

    llm_messages.append({"role": "user", "content": user_content})

    # Save user message to DB (store clean version without the draft block)
    user_db_msg = LetterMessage(
        session_id=session.id,
        role="user",
        content=request.message,
        attachment_name=attachment_name,
    )
    db.add(user_db_msg)
    await db.commit()

    # ── SSE generator ─────────────────────────────────────────────────────────
    async def event_generator() -> AsyncGenerator[str, None]:
        full_response = ""
        response_time = 0

        try:
            yield f"data: {json.dumps({'type': 'session_id', 'session_id': session.id})}\n\n"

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

    doc = request.document_text[:6000]
    llm_messages = [
        {"role": "system", "content": _SMART_REPLY_PROMPT},
        {"role": "user", "content": f"Document to reply to:\n\n{doc}"},
    ]

    full = ""
    async for raw in _stream_letter(llm_messages, model, temperature=0.2, max_tokens=1200):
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

    doc = request.document_text[:6000]
    llm_messages = [
        {"role": "system", "content": _KEY_INFO_PROMPT},
        {"role": "user", "content": f"Document:\n\n{doc}"},
    ]

    full = ""
    async for raw in _stream_letter(llm_messages, model, temperature=0.0, max_tokens=800):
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
    async for raw in _stream_letter(llm_messages, model, temperature=0.0, max_tokens=600):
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
