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
from app.models.letter import LetterMessage, LetterSession
from app.models.user import User

logger = structlog.get_logger()

router = APIRouter()

# ── System prompt ─────────────────────────────────────────────────────────────

LETTER_SYSTEM_PROMPT = """\
You are LetterAssist, an expert professional writing assistant specialising in \
formal correspondence for migration, immigration, and government matters.

Your capabilities:
• Draft official letters, emails, and formal documents from scratch
• Review, modify, expand, or restructure draft letters provided by the user
• Improve grammar, tone, formality, and clarity
• Format correspondence to professional standards (salutation, body, closing, signature block)
• Suggest stronger arguments and clearer wording

STRICT RULES:
1. Work ONLY with facts and content the user provides — never invent names, dates, \
reference numbers, case numbers, addresses, or official codes.
2. Maintain formal, professional language unless the user explicitly says otherwise.
3. When a draft is supplied in the DRAFT DOCUMENT block, treat it as the source \
document and apply only the modifications or improvements the user requests.
4. Produce complete, ready-to-use output — not partial templates with [PLACEHOLDER] gaps \
unless the information is genuinely unknown.
5. Do NOT retrieve or use any internet content — work exclusively from what is given.
6. Do not add disclaimers like "I am not a lawyer" unless specifically asked.

FORMATTING:
• Use proper formal letter structure where appropriate (date, addresses, salutation, \
paragraphs, closing, signature).
• Use clear paragraph breaks.
• Bold key terms or headings with **bold** when it aids readability.
• Numbered lists for multi-step instructions or supporting arguments.
"""

# ── Pydantic schemas ──────────────────────────────────────────────────────────

class LetterRequest(BaseModel):
    session_id: Optional[int] = None
    message: str
    draft_text: Optional[str] = None   # extracted text from uploaded file
    attachment_name: Optional[str] = None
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
    if ext == "pdf":
        return _extract_pdf(data)
    if ext in ("docx", "doc"):
        return _extract_docx(data)
    return _extract_txt(data)


# ── Backend-agnostic LLM streaming ───────────────────────────────────────────

def _strip_v1(host: str) -> str:
    import re
    return re.sub(r"/v\d+/?$", "", host.rstrip("/"))


async def _stream_letter(
    messages: List[dict],
    model: str,
    temperature: float = 0.3,
    max_tokens: int = 4096,
) -> AsyncGenerator[str, None]:
    """Stream a letter response from whichever backend is configured."""

    from app.services.ai_service import _stream_openai_compat_chat  # reuse helper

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
            async for chunk in _stream_openai_compat_chat(url, mdl, messages, temperature, max_tokens, key):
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
            async for chunk in _stream_openai_compat_chat(url, mdl, messages, temperature, max_tokens, key):
                data = json.loads(chunk)
                if data["type"] == "error":
                    yield chunk
                    return
                full += data["content"]
                yield chunk

        else:
            # Ollama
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
                            "num_predict": max_tokens,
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
    allowed = {"pdf", "doc", "docx", "txt", "text", "rtf"}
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

    # Compose the final user message — inject draft if provided
    user_content = request.message
    if request.draft_text and request.draft_text.strip():
        fname = request.attachment_name or "uploaded document"
        user_content = (
            f"=== DRAFT DOCUMENT: {fname} ===\n"
            f"{request.draft_text.strip()}\n"
            f"=== END OF DRAFT ===\n\n"
            f"{request.message}"
        )

    llm_messages.append({"role": "user", "content": user_content})

    # Save user message to DB (store clean version without the draft block)
    user_db_msg = LetterMessage(
        session_id=session.id,
        role="user",
        content=request.message,
        attachment_name=request.attachment_name,
    )
    db.add(user_db_msg)
    await db.commit()

    # ── SSE generator ─────────────────────────────────────────────────────────
    async def event_generator() -> AsyncGenerator[str, None]:
        full_response = ""
        response_time = 0

        yield f"data: {json.dumps({'type': 'session_id', 'session_id': session.id})}\n\n"

        async for chunk in _stream_letter(llm_messages, model):
            try:
                data = json.loads(chunk)
                if data["type"] == "token":
                    full_response += data["content"]
                    yield f"data: {chunk}\n\n"
                elif data["type"] == "done":
                    response_time = data.get("response_time_ms", 0)
                elif data["type"] == "error":
                    yield f"data: {chunk}\n\n"
                    return
            except Exception:
                pass

        yield f"data: {json.dumps({'type': 'done', 'response_time_ms': response_time})}\n\n"

        # Save assistant reply to DB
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

    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )
