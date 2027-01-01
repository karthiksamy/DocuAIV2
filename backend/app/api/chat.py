import re
import json
import base64
from typing import List, Optional, AsyncGenerator
from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import StreamingResponse
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select
from pydantic import BaseModel
from datetime import datetime
import asyncio


from app.core.database import get_db
from app.core.security import get_current_user
from app.core.config import settings
from app.core.runtime_config import runtime_cfg
from app.models.user import User
from sqlalchemy import or_, func as sqlfunc
from app.models.document import Document, ChatSession, ChatMessage, KnowledgeGap
from app.api._sse import err_event as _err_event
from app.services.ai_service import chat_stream, get_model_names
from app.services import full_report
from app.services.doc_generator import generate_document, EXPORT_FORMATS

router = APIRouter()

# ── Export intent detection ───────────────────────────────────────────────────

FORMAT_KEYWORDS: dict[str, list[str]] = {
    "pptx": ["ppt", "pptx", "powerpoint", "presentation", "slides", "slide deck",
             "slide show", "make slides", "create slides", "prepare slides",
             "slideshow", "slide presentation"],
    "docx": ["word", "docx", ".doc", "word document", "word doc", "ms word",
             "report in word", "prepare report", "create report", "draft report",
             "write report", "prepare document", "create document",
             "word format", "ms word format"],
    "xlsx": ["excel", "xlsx", "spreadsheet", "sheet", "xls",
             "excel report", "excel file", "excel format",
             "tabular", "tabular format", "data table"],
    "pdf":  ["pdf", "pdf file", "pdf report", "pdf document",
             "portable document", "save as pdf", "export pdf"],
}

GENERATE_VERBS = [
    "generate", "create", "make", "prepare", "produce", "build",
    "draft", "write", "give me", "export", "download", "convert",
    "i need", "i want", "can you make", "can you create", "can you prepare",
    "put it in", "put this in", "put it into", "convert it to", "convert this to",
    "turn it into", "turn this into", "save it as", "save this as",
    "format it as", "format this as",
]

# System prompt injected when user wants a document generated
GENERATION_SYSTEM_PROMPT = """
You are generating content that will be DIRECTLY converted into a {format_label}.
Structure your response using markdown:
- Use # for the main title
- Use ## for section headings  
- Use ### for sub-sections
- Use - for bullet points
- Use | col1 | col2 | for tables
- Use **bold** for important terms
- Be thorough and professional — this will be a real document

Generate well-structured, complete content now:
"""


# What counts as naming a file type. Words such as "tabular" or "report" do not:
# they describe the answer on screen.
_FILE_TYPES: dict[str, str] = {
    "pptx": r"(?:pptx?|power\s?point|presentation|slide\s?(?:s|deck|show)|slides?)",
    "docx": r"(?:docx|(?:ms|microsoft)[\s-]?word|word\s(?:document|doc|file|format|report))",
    "xlsx": r"(?:excel|xlsx?|spread\s?sheet)",
    "pdf":  r"pdf",
}
_MAKE = (r"(?:generate|create|make|prepare|produce|build|draft|write|give|send|provide|export|"
         r"download|convert|save|turn|put|format|need|want|get)")
# Words that show the file is the source or the audience, not the thing to make
_NOT_BETWEEN = (r"(?:from|of|about|on|using|this|that|these|uploaded|attached|entire|complete|"
                r"whole|for|suitable|and|based|in|as|to|into)")
_NEGATION = re.compile(r"(?:\bnot|n['’]t|\bdont|\bno|\bnever|\bwithout|\bavoid)\b[^.;:\n]{0,40}$")


def should_generate_document(message: str) -> Optional[str]:
    """
    Export format key if the user clearly asks for a file ("prepare a PPT on ...",
    "give this in Excel"), None for everything else, which is answered in the chat.
    """
    for sentence in re.split(r"[.;:!?\n]+\s", message.lower()):
        for fmt, name in _FILE_TYPES.items():
            # "in word" is a file request, "in pdf" usually means the uploaded PDF
            target = {"docx": rf"(?:{name}|word)", "pdf": r"pdf"}.get(fmt, name)
            into = r"(?:as|to|into)" if fmt == "pdf" else r"(?:in|as|to|into)"
            patterns = [
                # "create an excel", "prepare a short ppt"
                rf"\b{_MAKE}\s+(?:(?!{_NOT_BETWEEN}\b)[\w'-]+\s+){{0,4}}{name}\b",
                # "export the list to excel", "save it as pdf"
                rf"\b{_MAKE}\b.{{0,120}}?\b{into}\s+(?:an?\s+)?{target}\b",
            ]
            if fmt == "pdf":
                patterns.append(rf"\b{_MAKE}\b.{{0,120}}?\bin\s+pdf\s+(?:format|file)\b")
            for pattern in patterns:
                match = re.search(pattern, sentence)
                # "do not create an excel", "give a table, not in excel"
                if match and not _NEGATION.search(sentence[:match.start()]) \
                        and not re.search(r"\b(?:not|no|never|without)\b", match.group()):
                    return fmt
    return None


def extract_title_from_message(message: str) -> str:
    """
    Extract a document title from the user's message.
    e.g. "prepare a PPT about lease termination policy" → "Lease Termination Policy"
    """
    lower = message.lower()
    # Remove format keywords and verbs to get the topic
    cleaned = message
    for verb in GENERATE_VERBS:
        cleaned = re.sub(rf'\b{verb}\b', '', cleaned, flags=re.IGNORECASE)
    for keywords in FORMAT_KEYWORDS.values():
        for kw in keywords:
            cleaned = re.sub(rf'\b{re.escape(kw)}\b', '', cleaned, flags=re.IGNORECASE)
    # Remove filler words
    for filler in ["a ", "an ", "the ", "on ", "about ", "for ", "regarding ",
                   "related to ", "based on ", " me ", " me a ", " me an "]:
        cleaned = cleaned.replace(filler, " ").replace(filler.title(), " ")
    # Capitalise remaining topic words
    title = " ".join(w.capitalize() for w in cleaned.split() if w.strip())
    return title.strip()[:80] or "Document"


# ── Pydantic schemas ──────────────────────────────────────────────────────────

class ChatRequest(BaseModel):
    session_id: Optional[int] = None
    document_id: Optional[int] = None
    document_ids: Optional[List[int]] = None   # multi-doc focused chat
    division_id: Optional[int] = None
    category_id: Optional[int] = None
    subcategory_id: Optional[int] = None
    message: str
    model: Optional[str] = None
    image: Optional[str] = None


class ChatFeedbackRequest(BaseModel):
    session_id: int
    question: str
    answer: str
    is_like: bool
    remarks: Optional[str] = None


class SessionResponse(BaseModel):
    id: int
    title: str | None
    document_id: int | None
    division_id: int | None = None
    category_id: int | None = None
    model_used: str | None
    created_at: datetime
    updated_at: datetime | None = None
    message_count: int = 0

    class Config:
        from_attributes = True


class MessageResponse(BaseModel):
    id: int
    session_id: int
    role: str
    content: str
    sources: list
    created_at: datetime

    class Config:
        from_attributes = True


# ── Routes ────────────────────────────────────────────────────────────────────

@router.get("/models")
async def list_models(current_user: User = Depends(get_current_user)):
    model_names = await get_model_names()
    return {"models": model_names, "default": runtime_cfg.default_model}


@router.get("/search")
async def search_history(
    q: str,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Full-text search across session titles and message content."""
    if not q or len(q.strip()) < 2:
        raise HTTPException(400, "Query must be at least 2 characters.")
    term = f"%{q.strip()}%"

    # Match sessions by title
    sess_result = await db.execute(
        select(ChatSession)
        .where(
            ChatSession.user_id == current_user.id,
            ChatSession.is_active == True,
            ChatSession.title.ilike(term),
        )
        .order_by(ChatSession.updated_at.desc())
        .limit(20)
    )
    sessions = sess_result.scalars().all()

    # Match messages by content — join to session for ownership check
    msg_result = await db.execute(
        select(ChatMessage, ChatSession)
        .join(ChatSession, ChatMessage.session_id == ChatSession.id)
        .where(
            ChatSession.user_id == current_user.id,
            ChatSession.is_active == True,
            ChatMessage.content.ilike(term),
        )
        .order_by(ChatMessage.created_at.desc())
        .limit(30)
    )
    rows = msg_result.all()

    # Deduplicate sessions found via messages
    session_ids_from_msgs = {msg.session_id for msg, _ in rows}
    all_session_ids = {s.id for s in sessions} | session_ids_from_msgs

    return {
        "sessions": [
            {"id": s.id, "title": s.title, "created_at": s.created_at.isoformat(),
             "matched_by": "title"}
            for s in sessions
        ],
        "messages": [
            {
                "id": msg.id,
                "session_id": msg.session_id,
                "session_title": sess.title,
                "role": msg.role,
                "excerpt": msg.content[:200],
                "created_at": msg.created_at.isoformat(),
            }
            for msg, sess in rows
        ],
    }


@router.get("/knowledge-gaps")
async def list_knowledge_gaps(
    resolved: bool = False,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Admin endpoint: list queries that returned low-confidence results."""
    if current_user.role not in ("admin", "division_admin"):
        raise HTTPException(403, "Admin access required.")
    result = await db.execute(
        select(KnowledgeGap)
        .where(KnowledgeGap.is_resolved == resolved)
        .order_by(KnowledgeGap.created_at.desc())
        .limit(100)
    )
    gaps = result.scalars().all()
    return [
        {
            "id": g.id, "query": g.query, "max_score": g.max_score,
            "result_count": g.result_count, "is_resolved": g.is_resolved,
            "resolution_note": g.resolution_note,
            "created_at": g.created_at.isoformat(),
            "division_id": g.division_id,
        }
        for g in gaps
    ]


@router.patch("/knowledge-gaps/{gap_id}/resolve")
async def resolve_knowledge_gap(
    gap_id: int,
    note: Optional[str] = None,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    if current_user.role not in ("admin", "division_admin"):
        raise HTTPException(403, "Admin access required.")
    result = await db.execute(select(KnowledgeGap).where(KnowledgeGap.id == gap_id))
    gap = result.scalar_one_or_none()
    if not gap:
        raise HTTPException(404, "Gap not found.")
    gap.is_resolved = True
    gap.resolution_note = note
    await db.commit()
    return {"message": "Marked as resolved."}


@router.get("/sessions", response_model=List[SessionResponse])
async def list_sessions(
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    result = await db.execute(
        select(ChatSession)
        .where(
            ChatSession.user_id == current_user.id,
            ChatSession.is_active == True,
            ChatSession.is_archived == False,
        )
        .order_by(ChatSession.updated_at.desc())
        .limit(50)
    )
    return result.scalars().all()


@router.get("/sessions/archived", response_model=List[SessionResponse])
async def list_archived_sessions(
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    result = await db.execute(
        select(ChatSession)
        .where(
            ChatSession.user_id == current_user.id,
            ChatSession.is_active == True,
            ChatSession.is_archived == True,
        )
        .order_by(ChatSession.updated_at.desc())
        .limit(100)
    )
    return result.scalars().all()


@router.post("/sessions", response_model=SessionResponse, status_code=201)
async def create_session(
    document_id: Optional[int] = None,
    title: Optional[str] = None,
    model: Optional[str] = None,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    session = ChatSession(
        user_id=current_user.id,
        document_id=document_id,
        title=title or "New Chat",
        model_used=model or runtime_cfg.default_model,
    )
    db.add(session)
    await db.commit()
    await db.refresh(session)
    return session


@router.get("/sessions/{session_id}/messages", response_model=List[MessageResponse])
async def get_messages(
    session_id: int,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    result = await db.execute(
        select(ChatSession).where(
            ChatSession.id == session_id,
            ChatSession.user_id == current_user.id,
        )
    )
    if not result.scalar_one_or_none():
        raise HTTPException(404, "Session not found")

    result = await db.execute(
        select(ChatMessage)
        .where(ChatMessage.session_id == session_id)
        .order_by(ChatMessage.created_at.asc())
    )
    return result.scalars().all()


@router.get("/sessions/{session_id}/export")
async def export_session(
    session_id: int,
    fmt: str = "txt",
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Export a chat session as txt, md, or docx."""
    from fastapi.responses import Response as FastAPIResponse

    sess_result = await db.execute(
        select(ChatSession).where(
            ChatSession.id == session_id,
            ChatSession.user_id == current_user.id,
        )
    )
    session = sess_result.scalar_one_or_none()
    if not session:
        raise HTTPException(404, "Session not found")

    msg_result = await db.execute(
        select(ChatMessage)
        .where(ChatMessage.session_id == session_id)
        .order_by(ChatMessage.created_at.asc())
    )
    messages = msg_result.scalars().all()

    title = session.title or f"Chat {session_id}"

    if fmt == "md":
        lines = [f"# {title}\n"]
        for m in messages:
            ts = m.created_at.strftime("%d %b %Y %H:%M") if m.created_at else ""
            role_label = "**You**" if m.role == "user" else "**Assistant**"
            lines.append(f"### {role_label}  <sub>{ts}</sub>\n\n{m.content}\n\n---\n")
        content_bytes = "\n".join(lines).encode("utf-8")
        return FastAPIResponse(
            content=content_bytes,
            media_type="text/markdown",
            headers={"Content-Disposition": f'attachment; filename="{title}.md"'},
        )

    if fmt == "docx":
        from docx import Document
        from docx.shared import Pt, RGBColor
        from io import BytesIO
        doc = Document()
        doc.core_properties.title = title
        heading = doc.add_heading(title, 0)
        for run in heading.runs:
            run.font.size = Pt(16)
        for m in messages:
            ts = m.created_at.strftime("%d %b %Y %H:%M") if m.created_at else ""
            role_label = "You" if m.role == "user" else "Assistant"
            p_role = doc.add_paragraph()
            run_role = p_role.add_run(f"{role_label}  ")
            run_role.bold = True
            run_role.font.size = Pt(10)
            run_ts = p_role.add_run(ts)
            run_ts.font.size = Pt(9)
            run_ts.font.color.rgb = RGBColor(0x88, 0x88, 0x88)
            p_role.paragraph_format.space_before = Pt(10)
            p_role.paragraph_format.space_after = Pt(2)
            body_p = doc.add_paragraph(m.content)
            body_p.paragraph_format.space_after = Pt(6)
            doc.add_paragraph("─" * 60).paragraph_format.space_after = Pt(4)
        buf = BytesIO()
        doc.save(buf)
        docx_bytes = buf.getvalue()
        return FastAPIResponse(
            content=docx_bytes,
            media_type="application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            headers={"Content-Disposition": f'attachment; filename="{title}.docx"'},
        )

    # default: plain text
    lines = [f"{title}\n{'='*len(title)}\n"]
    for m in messages:
        ts = m.created_at.strftime("%d %b %Y %H:%M") if m.created_at else ""
        role_label = "You" if m.role == "user" else "Assistant"
        lines.append(f"[{role_label}]  {ts}\n{m.content}\n{'-'*60}\n")
    content_bytes = "\n".join(lines).encode("utf-8")
    return FastAPIResponse(
        content=content_bytes,
        media_type="text/plain",
        headers={"Content-Disposition": f'attachment; filename="{title}.txt"'},
    )


@router.delete("/sessions/{session_id}", status_code=204)
async def delete_session(
    session_id: int,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    result = await db.execute(
        select(ChatSession).where(
            ChatSession.id == session_id,
            ChatSession.user_id == current_user.id,
        )
    )
    session = result.scalar_one_or_none()
    if not session:
        raise HTTPException(404, "Session not found")
    session.is_active = False
    await db.commit()


@router.patch("/sessions/{session_id}/archive", status_code=200)
async def archive_session(
    session_id: int,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    result = await db.execute(
        select(ChatSession).where(
            ChatSession.id == session_id,
            ChatSession.user_id == current_user.id,
        )
    )
    session = result.scalar_one_or_none()
    if not session:
        raise HTTPException(404, "Session not found")
    session.is_archived = True
    await db.commit()
    return {"message": "Session archived"}


@router.patch("/sessions/{session_id}/unarchive", status_code=200)
async def unarchive_session(
    session_id: int,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    result = await db.execute(
        select(ChatSession).where(
            ChatSession.id == session_id,
            ChatSession.user_id == current_user.id,
        )
    )
    session = result.scalar_one_or_none()
    if not session:
        raise HTTPException(404, "Session not found")
    session.is_archived = False
    await db.commit()
    return {"message": "Session unarchived"}


@router.post("/stream")
async def stream_chat(
    request: ChatRequest,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    model = request.model or runtime_cfg.default_model

    # ── Detect document generation intent BEFORE doing anything ───────────────
    export_fmt = should_generate_document(request.message)
    doc_title  = extract_title_from_message(request.message) if export_fmt else ""

    # ── Get or create session ─────────────────────────────────────────────────
    if request.session_id:
        result = await db.execute(
            select(ChatSession).where(
                ChatSession.id == request.session_id,
                ChatSession.user_id == current_user.id,
            )
        )
        session = result.scalar_one_or_none()
        if not session:
            raise HTTPException(404, "Session not found")
    else:
        session = ChatSession(
            user_id=current_user.id,
            document_id=request.document_id,
            division_id=request.division_id,
            category_id=request.category_id,
            subcategory_id=request.subcategory_id,
            title=request.message[:60],
            model_used=model,
        )
        db.add(session)
        await db.commit()
        await db.refresh(session)

    # ── Get conversation history ───────────────────────────────────────────────
    result = await db.execute(
        select(ChatMessage)
        .where(ChatMessage.session_id == session.id)
        .order_by(ChatMessage.created_at.desc())
        .limit(20)
    )
    history = list(result.scalars().all())
    history.reverse()

    # Build messages with optional generation system prompt injected
    messages = [{"role": m.role, "content": m.content} for m in history]

    user_content = request.message
    if export_fmt:
        fmt_meta = EXPORT_FORMATS.get(export_fmt, {})
        fmt_label = fmt_meta.get("label", export_fmt.upper())
        generation_hint = GENERATION_SYSTEM_PROMPT.format(format_label=fmt_label)
        user_content = f"{generation_hint}\n\nUser request: {request.message}"

    messages.append({"role": "user", "content": user_content})
    
    # Pass image if attached
    if request.image:
        # Strip data URL prefix if present (e.g., 'data:image/jpeg;base64,')
        img_b64 = request.image
        if ',' in img_b64:
            img_b64 = img_b64.split(',', 1)[1]
        messages[-1]["images"] = [img_b64]

    # Save original user message (not the injected one)
    user_msg = ChatMessage(
        session_id=session.id,
        role="user",
        content=request.message,
        sources=[],
    )
    db.add(user_msg)
    await db.commit()

    # ── Requests about a whole report read all of it, not only the best matches ─
    report_doc, scope_note = None, ""
    if full_report.wants_full_report(request.message) and not request.image:
        from app.api.documents import _doc_access_filter
        chosen = list(dict.fromkeys(request.document_ids or [])) or \
            [d for d in (request.document_id or session.document_id,) if d]
        if len(chosen) == 1:
            report_doc = (await db.execute(_doc_access_filter(
                select(Document).where(Document.id == chosen[0], Document.is_indexed == True), current_user,
            ))).scalar_one_or_none()
        if report_doc is None:
            scope_note = ("\n\n---\n**This answer uses only the best-matching parts of your documents, not a whole "
                          "report.** To have a report read in full, select that one document for the chat "
                          "and send the request again.")
    report_args = (report_doc.id, report_doc.original_filename) if report_doc else None

    # ── SSE event generator ───────────────────────────────────────────────────
    async def event_generator() -> AsyncGenerator[str, None]:
        full_response = ""
        sources       = []
        response_time = 0

        error_occurred = False
        try:
            # 1. Send session_id first so client can update URL
            yield f"data: {json.dumps({'type': 'session_id', 'session_id': session.id})}\n\n"

            # 2. If export detected, tell the frontend immediately so it can show a spinner
            if export_fmt:
                yield f"data: {json.dumps({'type': 'generating_document', 'format': export_fmt, 'title': doc_title})}\n\n"

            # 3. Stream AI tokens — feed chat_stream into a queue so we can send SSE
            # keepalive comments every 20 s while waiting for the first LLM token.
            queue: asyncio.Queue[str | None] = asyncio.Queue()

            async def _fill_queue():
                try:
                    if report_args:
                        async for chunk in full_report.full_report_stream(user_content, *report_args, model=model):
                            await queue.put(chunk)
                        return
                    async for chunk in chat_stream(
                        messages=messages,
                        model=model,
                        document_id=request.document_id or session.document_id,
                        document_ids=request.document_ids,
                        owner_id=current_user.id,
                        division_id=request.division_id or session.division_id,
                        category_id=request.category_id or session.category_id,
                        subcategory_id=request.subcategory_id or session.subcategory_id,
                        user_id=current_user.id,
                    ):
                        await queue.put(chunk)
                finally:
                    await queue.put(None)  # sentinel — always signals end

            fill_task = asyncio.create_task(_fill_queue())
            # One persistent task per slot — reuse it across keepalive timeouts so we
            # never accumulate N competing queue.get() tasks (which would let orphans
            # steal the None sentinel and leave the consumer hanging forever).
            pending = asyncio.ensure_future(queue.get())
            try:
                while True:
                    try:
                        chunk = await asyncio.wait_for(asyncio.shield(pending), timeout=20.0)
                    except asyncio.TimeoutError:
                        yield ": keepalive\n\n"
                        continue  # reuse same pending task — no orphan created

                    pending = asyncio.ensure_future(queue.get())  # advance only after receipt

                    if chunk is None:
                        break

                    try:
                        data = json.loads(chunk)
                        if data["type"] == "token":
                            full_response += data["content"]
                            if not export_fmt:
                                yield f"data: {chunk}\n\n"
                        elif data["type"] == "status":
                            yield f"data: {chunk}\n\n"
                        elif data["type"] == "done":
                            if scope_note and not export_fmt:
                                full_response += scope_note
                                yield f"data: {json.dumps({'type': 'token', 'content': scope_note})}\n\n"
                            sources       = data.get("sources", [])
                            response_time = data.get("response_time_ms", 0)
                        elif data["type"] == "error":
                            yield f"data: {chunk}\n\n"
                            error_occurred = True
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

            # 4. If export requested — generate the file and send as base64
            if not error_occurred and export_fmt and full_response.strip():
                try:
                    yield f"data: {json.dumps({'type': 'building_file', 'format': export_fmt})}\n\n"

                    file_bytes, mime_type, filename = generate_document(
                        content=full_response,
                        fmt=export_fmt,
                        title=doc_title,
                    )
                    b64 = base64.b64encode(file_bytes).decode("utf-8")

                    yield f"data: {json.dumps({'type': 'file_ready', 'format': export_fmt, 'filename': filename, 'mime': mime_type, 'data': b64, 'size': len(file_bytes)})}\n\n"

                    # Show a friendly summary message in chat instead of raw markdown
                    summary = (
                        f"✅ **{filename}** has been generated and downloaded automatically.\n\n"
                        f"**Format:** {EXPORT_FORMATS[export_fmt]['label']}  \n"
                        f"**Title:** {doc_title}  \n"
                        f"**Size:** {round(len(file_bytes)/1024, 1)} KB\n\n"
                        f"The file has been saved to your downloads folder."
                    )
                    for word in summary.split(" "):
                        yield f"data: {json.dumps({'type': 'token', 'content': word + ' '})}\n\n"
                    full_response = summary

                except Exception as e:
                    error_msg = f"Sorry, I could not generate the {export_fmt.upper()} file: {str(e)}"
                    yield f"data: {json.dumps({'type': 'token', 'content': error_msg})}\n\n"
                    full_response = error_msg

        except Exception as e:
            import structlog as _sl
            _sl.get_logger().error("Chat stream fatal error", error=str(e))
            try:
                yield _err_event(f"Generation failed unexpectedly: {str(e)}")
            except Exception:
                pass

        # 5. Done signal — always sent so frontend fires onDone (not "Stream interrupted")
        yield f"data: {json.dumps({'type': 'done', 'sources': sources, 'response_time_ms': response_time, 'export_format': export_fmt})}\n\n"

        # 6. Save assistant message to DB — isolated so a DB error never resets the connection
        try:
            from app.core.database import AsyncSessionLocal
            async with AsyncSessionLocal() as save_db:
                assistant_msg = ChatMessage(
                    session_id=session.id,
                    role="assistant",
                    content=full_response,
                    sources=sources,
                    response_time_ms=response_time,
                )
                save_db.add(assistant_msg)
                if len(history) == 0:
                    result2 = await save_db.execute(
                        select(ChatSession).where(ChatSession.id == session.id)
                    )
                    s = result2.scalar_one_or_none()
                    if s:
                        s.title = request.message[:60]
                await save_db.commit()
        except Exception as _dbe:
            import structlog as _sl
            _sl.get_logger().error("chat DB save failed (message not persisted)", error=str(_dbe))

    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@router.post("/feedback", status_code=200)
async def submit_feedback(
    request: ChatFeedbackRequest,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    if not request.is_like and request.remarks:
        session_result = await db.execute(
            select(ChatSession).where(ChatSession.id == request.session_id, ChatSession.user_id == current_user.id)
        )
        session = session_result.scalar_one_or_none()
        
        doc_id = str(session.document_id) if session and session.document_id else None
        div_id = str(session.division_id) if session and session.division_id else None
        cat_id = str(session.category_id) if session and session.category_id else None
        subcat_id = str(session.subcategory_id) if session and session.subcategory_id else None

        def do_upsert():
            from app.services.vector_store import upsert_chunks, DOC_TABLE
            import uuid
            
            chunk_text = f"Question: {request.question}\nCorrect Answer / Remarks: {request.remarks}"
            chunk_id = f"feedback_{current_user.id}_{uuid.uuid4().hex[:8]}"
            metadata = {
                "type": "user_feedback",
                "owner_id": str(current_user.id),
                "filename": "User Feedback / Corrections",
                "doc_type": "feedback"
            }
            if doc_id: metadata["document_id"] = doc_id
            if div_id: metadata["division_id"] = div_id
            if cat_id: metadata["category_id"] = cat_id
            if subcat_id: metadata["subcategory_id"] = subcat_id

            upsert_chunks(DOC_TABLE, [chunk_text], [chunk_id], [metadata])
            
        await asyncio.to_thread(do_upsert)

    return {"message": "Feedback submitted successfully"}
