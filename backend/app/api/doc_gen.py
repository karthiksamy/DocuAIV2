"""
doc_gen.py
----------
AI Document Generator — produces DOCX, PPTX, XLSX, PDF from a user prompt.

Unlike the chat export flow (which detects keywords and piggybacks on RAG),
this is a dedicated generation endpoint that:
  - Uses format-specific system prompts optimised for each output type
  - Retrieves relevant chunks from the local pgvector store (docs + crawled
    web pages) and injects them as context — no live internet access
  - Streams AI content live, then builds the file and sends it as a base64
    `file_ready` SSE event (same protocol as chat.py so the frontend reuses
    the same download helper)
  - Persists each generation to `doc_gen_history` for re-download
  - Works with any configured backend (Ollama / vLLM / LocalAI / LM Studio /
    llama.cpp / AnythingLLM)
  - 100 % local — all content comes from uploaded documents and crawled pages
"""

import asyncio
import base64
import json
import re
import time
from datetime import datetime
from typing import AsyncGenerator, List, Optional

import httpx
import structlog
from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import Response, StreamingResponse
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.database import get_db
from app.core.runtime_config import runtime_cfg
from app.core.security import get_current_user
from app.models.doc_gen import DocGenHistory
from app.models.user import User
from app.services.doc_generator import EXPORT_FORMATS, generate_document
from app.services.embedding import embed_texts
from app.services.pdf_service import search_documents
from app.services.web_search import search_web_content
from app.api._sse import err_event as _err_event

logger = structlog.get_logger()

router = APIRouter()

# ── Format-specific system prompts ───────────────────────────────────────────

_CONTEXT_RULE = """\

IMPORTANT — LOCAL CONTEXT:
If a context block marked ---CONTEXT START--- / ---CONTEXT END--- is provided in the user message, you MUST base the document content on that local source material. Quote, summarise, and structure information drawn directly from those excerpts. Do not invent facts that are absent from the context. If the context does not fully cover the topic, use only what is available and note any gaps.
"""

_DOCX_PROMPT = """\
You are a professional document writer. The user will give you a topic, subject, or request — write a comprehensive, well-structured Word document SPECIFICALLY about that topic. Stay strictly on the subject the user asked for.
""" + _CONTEXT_RULE + """
STRICT FORMATTING RULES — follow exactly:
• Start with a single `# Title` heading (the document title)
• Use `## Section` for major sections and `### Sub-section` for sub-sections
• Use `- item` for bullet lists and `1. item` for numbered lists
• Use `| Col1 | Col2 |` pipe-delimited syntax for tables
• Use `**bold**` for key terms and emphasis
• Use triple backtick ``` blocks for any code or technical content
• Write in complete paragraphs — no half-sentences or placeholder brackets
• Produce professional, polished prose appropriate for a formal report or brief

Do NOT add meta-commentary like "Here is the document:" — output ONLY the document content.
"""

_PPTX_PROMPT = """\
You are a professional presentation designer. The user will give you a topic, subject, or request — create slide-ready PowerPoint content SPECIFICALLY about that topic. Stay strictly on the subject the user asked for.
""" + _CONTEXT_RULE + """
STRICT FORMATTING RULES — follow exactly:
• Start with `# Presentation Title` (cover slide — does NOT count toward the slide count)
• Use `## Slide Title` for each content slide — every `##` creates EXACTLY ONE new slide
• Use `### Sub-heading` ONLY for a sub-heading WITHIN the same slide (does NOT create a new slide)
• Write 6–8 bullet points per slide using `- bullet`
• Each bullet must be a COMPLETE, DETAILED sentence of 30–50 words explaining a specific fact, provision, mechanism, or implication
• After a `### Sub-heading`, write 3–5 bullets elaborating that sub-topic
• Use `| Col | Col |` for any data that benefits from a table
• Include a `## Summary / Key Takeaways` slide near the end, then a `## Thank You / Questions` closing slide as the LAST `##`
• DEFAULT SLIDE COUNT: 6–8 content slides if the user does not specify
• SPECIFIED SLIDE COUNT: If the user requests N slides, produce EXACTLY N `##` sections total

CONTENT DEPTH — for every bullet:
  - State a concrete fact, legal provision, date, figure, or mechanism — not vague summaries
  - Explain WHY it matters or HOW it works
  - Use professional, precise language — avoid filler like "this section covers" or "it is important to note"

Do NOT add meta-commentary — output ONLY the slide content in the above format.
"""

_XLSX_PROMPT = """\
You are a professional data analyst. The user will give you a topic, subject, or request — create structured spreadsheet content SPECIFICALLY about that topic. Stay strictly on the subject the user asked for.
""" + _CONTEXT_RULE + """
STRICT FORMATTING RULES — follow exactly:
• Use `## Sheet Name` to define each worksheet (these become separate sheets)
• Use `| Col1 | Col2 | Col3 |` pipe-delimited tables for all data
• First row of each table = bold header row (`**Header**` style, written as plain text in the cell)
• Include summary/totals rows where appropriate
• You may use `### Sub-table Title` to label sub-sections within a sheet
• Numbers should be real or realistic — no placeholders
• For financial / budget sheets include appropriate row/column totals
• Aim for 1–4 well-populated sheets

Do NOT add meta-commentary — output ONLY the spreadsheet content in the above format.
"""

_PDF_PROMPT = """\
You are a professional document writer. The user will give you a topic, subject, or request — create a polished PDF report SPECIFICALLY about that topic. Stay strictly on the subject the user asked for.
""" + _CONTEXT_RULE + """
STRICT FORMATTING RULES — follow exactly:
• Start with `# Document Title`
• Use `## Section` and `### Sub-section` for hierarchy
• Write in full, professional paragraphs
• Use `- item` for bullet lists and `1. item` for numbered lists
• Use `| Col | Col |` for tables
• Use `**bold**` for emphasis and key terms
• Include an executive summary / introduction at the start
• Include a conclusions / recommendations section at the end
• Be thorough — PDFs are read documents, not slides

Do NOT add meta-commentary — output ONLY the document content.
"""

FORMAT_SYSTEM_PROMPTS = {
    "docx": _DOCX_PROMPT,
    "pptx": _PPTX_PROMPT,
    "xlsx": _XLSX_PROMPT,
    "pdf":  _PDF_PROMPT,
}

# ── Format auto-detection ─────────────────────────────────────────────────────

_FORMAT_KEYWORDS = {
    "pptx": ["ppt", "pptx", "powerpoint", "presentation", "slides", "slide deck",
             "slide show", "make slides", "create slides", "prepare slides"],
    "xlsx": ["excel", "xlsx", "spreadsheet", "sheet", "xls",
             "excel report", "excel file", "excel format", "table", "tabular"],
    "pdf":  ["pdf", "pdf file", "pdf report", "pdf document",
             "portable document", "save as pdf", "export pdf"],
    "docx": ["word", "docx", ".doc", "word document", "word doc", "ms word",
             "report", "document", "brief", "letter", "memo"],
}

def _extract_slide_count(prompt: str) -> Optional[int]:
    """Return the explicit slide count if the user specified one (e.g. '5 slides')."""
    match = re.search(r'\b(\d+)\s*(?:slides?|slids?)\b', prompt, re.IGNORECASE)
    if match:
        n = int(match.group(1))
        return n if 2 <= n <= 50 else None
    _words = {
        "two": 2, "three": 3, "four": 4, "five": 5, "six": 6, "seven": 7,
        "eight": 8, "nine": 9, "ten": 10, "twelve": 12, "fifteen": 15, "twenty": 20,
    }
    lower = prompt.lower()
    for word, num in _words.items():
        if f"{word} slide" in lower:
            return num
    return None


def _trim_to_slide_count(markdown: str, n: int) -> str:
    """
    Hard-enforce exactly n `##` sections in the generated markdown.
    Keeps the `#` cover title unchanged.
    If the LLM produced more than n `##` sections, the excess is dropped.
    If it produced fewer, the content is returned as-is (LLM undershot; not truncated).
    """
    lines = markdown.splitlines(keepends=True)
    cover = []
    rest  = []
    # Separate the # cover line(s) from the ## slide content
    in_cover = True
    for line in lines:
        if in_cover and not line.startswith("## "):
            cover.append(line)
        else:
            in_cover = False
            rest.append(line)

    # Split rest into sections at each "## " heading
    sections: list[list[str]] = []
    current: list[str] = []
    for line in rest:
        if line.startswith("## "):
            if current:
                sections.append(current)
            current = [line]
        else:
            current.append(line)
    if current:
        sections.append(current)

    if len(sections) <= n:
        return markdown  # LLM already at or below the limit

    # Keep only the first n sections (the LLM may have put Thank You last — keep it)
    kept = sections[:n]
    return "".join(cover) + "".join("".join(s) for s in kept)


def _detect_format(prompt: str) -> str:
    lower = prompt.lower()
    for fmt in ("pptx", "xlsx", "pdf", "docx"):
        if any(kw in lower for kw in _FORMAT_KEYWORDS[fmt]):
            return fmt
    return "docx"


def _extract_title(prompt: str, fmt: str) -> str:
    cleaned = prompt
    for verb in ["generate", "create", "make", "prepare", "produce", "build",
                 "draft", "write", "give me", "export", "download",
                 "i need", "i want"]:
        cleaned = re.sub(rf'\b{verb}\b', '', cleaned, flags=re.IGNORECASE)
    for kw_list in _FORMAT_KEYWORDS.values():
        for kw in kw_list:
            cleaned = re.sub(rf'\b{re.escape(kw)}\b', '', cleaned, flags=re.IGNORECASE)
    for filler in ["a ", "an ", "the ", "on ", "about ", "for ", "regarding ",
                   "related to ", " me ", " me a ", " me an "]:
        cleaned = cleaned.replace(filler, " ").replace(filler.title(), " ")
    title = " ".join(w.capitalize() for w in cleaned.split() if w.strip())
    return title.strip()[:80] or "Generated Document"


# ── Backend-agnostic LLM streaming (same pattern as letter_assist.py) ─────────

def _strip_v1(host: str) -> str:
    return re.sub(r"/v\d+/?$", "", host.rstrip("/"))


async def _stream_gen(
    messages: List[dict],
    model: str,
    temperature: float = 0.4,
    max_tokens: Optional[int] = None,
) -> AsyncGenerator[str, None]:
    from app.services.ai_service import _stream_openai_compat_chat, _make_streaming_transport

    if max_tokens is None:
        max_tokens = runtime_cfg.llm_context_size
    backend = runtime_cfg.chat_backend
    start   = time.time()

    try:
        if backend in ("vllm", "localai", "lmstudio", "llamacpp"):
            if backend == "vllm":
                host = _strip_v1(runtime_cfg.vllm_host)
                mdl  = runtime_cfg.vllm_chat_model or model
                key  = ""
            elif backend == "localai":
                host = _strip_v1(runtime_cfg.localai_host)
                mdl  = runtime_cfg.localai_chat_model or model
                key  = runtime_cfg.localai_api_key
            elif backend == "lmstudio":
                host = _strip_v1(runtime_cfg.lmstudio_host)
                mdl  = runtime_cfg.lmstudio_chat_model or model
                key  = runtime_cfg.lmstudio_api_key
            else:
                host = _strip_v1(runtime_cfg.llamacpp_host)
                mdl  = runtime_cfg.llamacpp_chat_model or model
                key  = ""
            url = f"{host}/v1/chat/completions"
            async for chunk in _stream_openai_compat_chat(url, mdl, messages, temperature, max_tokens, key):
                data = json.loads(chunk)
                if data["type"] == "error":
                    yield chunk
                    return
                yield chunk

        elif backend == "anythingllm":
            host = runtime_cfg.anythingllm_host.rstrip("/")
            mdl  = runtime_cfg.anythingllm_chat_model or model
            key  = runtime_cfg.anythingllm_api_key
            url  = f"{host}/chat/completions"
            async for chunk in _stream_openai_compat_chat(url, mdl, messages, temperature, max_tokens, key):
                data = json.loads(chunk)
                if data["type"] == "error":
                    yield chunk
                    return
                yield chunk

        else:
            # Ollama
            url = f"{settings.OLLAMA_HOST}/api/chat"
            last_err: Exception | None = None
            tokens_yielded = False
            for attempt in range(3):
                if attempt:
                    await asyncio.sleep(2 ** attempt)
                try:
                    async with httpx.AsyncClient(
                        timeout=httpx.Timeout(connect=10, read=300, write=30, pool=10),
                        transport=_make_streaming_transport(),
                    ) as client:
                        async with client.stream(
                            "POST", url,
                            json={
                                "model":    model,
                                "messages": messages,
                                "stream":   True,
                                "think":    False,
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
                                        tokens_yielded = True
                                        yield json.dumps({"type": "token", "content": d["message"]["content"]})
                                    if d.get("done"):
                                        break
                                except json.JSONDecodeError:
                                    continue
                    last_err = None
                    break
                except httpx.ConnectError as exc:
                    last_err = exc
                    logger.warning("Ollama connect error (docgen), retrying",
                                   attempt=attempt + 1, error=str(exc))
                    continue
                except httpx.RemoteProtocolError as exc:
                    logger.warning("Ollama dropped connection mid-stream (docgen)", error=str(exc))
                    if not tokens_yielded:
                        last_err = exc
                        continue
                    yield json.dumps({"type": "error",
                        "content": "Ollama dropped the connection mid-generation. "
                                   "The partial content above is what was received. "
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
        logger.error("DocGen stream error", error=str(e))
        yield json.dumps({"type": "error", "content": f"An error occurred: {str(e)}"})


# ── Pydantic schemas ──────────────────────────────────────────────────────────

# ── Tone / Language / Length modifiers ──────────────────────────────────────

_TONE_MODIFIERS = {
    "formal":       "Use a highly formal register. Avoid contractions and colloquialisms. Use precise, authoritative language.",
    "professional": "Use a clear, professional business register — confident but accessible.",
    "simple":       "Use plain, simple language. Short sentences. No jargon. Suitable for a general audience.",
    "persuasive":   "Use compelling, persuasive language. Strong verbs, clear benefits, appeal to logic and urgency.",
    "academic":     "Use academic style with precise vocabulary, hedging where appropriate, and formal citations if relevant.",
}

_LENGTH_MODIFIERS = {
    "short":  "Be concise. Target 400–600 words total. Cover key points only.",
    "medium": "Write a medium-length document. Target 900–1200 words.",
    "long":   "Write a comprehensive document. Target 2000–3000 words with thorough explanations and examples.",
}

_OUTLINE_SYSTEM_PROMPT = """\
You are a document planning assistant. The user will describe a document they need.
Your task: produce ONLY a brief structured section outline — not full content.

Format:
# Document Title

## Section 1 Title
One sentence describing what this section covers.

## Section 2 Title
One sentence describing what this section covers.

RULES:
- Output ONLY the outline (title + sections + 1-sentence descriptions). No body text.
- Use ## for each main section (4–8 sections for a report/doc; 6–10 for a presentation)
- Keep titles concise and professional.
- Do NOT write the actual document content.
"""

_REGEN_SYSTEM_PROMPT = """\
You are a professional document editor. Rewrite ONLY the given section according to the user's instructions.
Output the section heading (## Title) as the first line, followed by the rewritten content.
Do NOT include any other sections, meta-commentary, or preamble.
"""


class DocGenRequest(BaseModel):
    prompt: str
    format: Optional[str] = None
    model: Optional[str] = None
    attachment_text: Optional[str] = None
    attachment_name: Optional[str] = None
    pptx_template: Optional[str] = None
    tone: Optional[str] = None           # formal | professional | simple | persuasive | academic
    language: Optional[str] = None       # e.g. "Tamil", "French" (None = English)
    length: Optional[str] = None         # short | medium | long
    document_ids: Optional[List[int]] = None  # specific doc IDs to restrict RAG context


class OutlineRequest(BaseModel):
    prompt: str
    format: Optional[str] = None
    model: Optional[str] = None
    tone: Optional[str] = None
    language: Optional[str] = None
    document_ids: Optional[List[int]] = None


class RegenerateSectionRequest(BaseModel):
    section_title: str
    section_content: str
    full_prompt: str
    format: str
    model: Optional[str] = None
    instruction: Optional[str] = None
    tone: Optional[str] = None
    language: Optional[str] = None


class HistoryResponse(BaseModel):
    id: int
    title: Optional[str]
    prompt: str
    format: str
    filename: Optional[str]
    is_pinned: bool = False
    created_at: datetime

    class Config:
        from_attributes = True


def _build_modifiers(tone: Optional[str], language: Optional[str], length: Optional[str]) -> str:
    """Build modifier block to append to system prompts."""
    parts = []
    if tone and tone in _TONE_MODIFIERS:
        parts.append(f"\nTONE: {_TONE_MODIFIERS[tone]}")
    if length and length in _LENGTH_MODIFIERS:
        parts.append(f"\nLENGTH: {_LENGTH_MODIFIERS[length]}")
    if language and language.strip().lower() not in ("english", "en", ""):
        parts.append(f"\nOUTPUT LANGUAGE: Write the ENTIRE document in {language}. All headings, body text, bullets, and tables must be in {language}.")
    return "\n".join(parts)


# ── Local RAG context retrieval ───────────────────────────────────────────────

async def _fetch_local_context(query: str, owner_id: int, document_ids: Optional[List[int]] = None) -> str:
    """
    Search the local pgvector store (uploaded docs + crawled pages) and return
    a context block ready to be appended to the user message.
    When document_ids is provided, only chunks from those specific documents are used.
    Returns an empty string when no relevant chunks are found.
    """
    try:
        query_vec = await asyncio.to_thread(embed_texts, [query])
        qv = query_vec[0]

        if document_ids:
            # Fetch broader results then filter to specified doc IDs
            raw_chunks = await search_documents(query=query, owner_id=owner_id, n_results=40, query_vector=qv)
            doc_id_set = set(str(d) for d in document_ids)
            doc_chunks = [c for c in raw_chunks if str(c["metadata"].get("document_id", "")) in doc_id_set]
            web_chunks: list = []
        else:
            doc_chunks, web_chunks = await asyncio.gather(
                search_documents(query=query, owner_id=owner_id, n_results=15, query_vector=qv),
                search_web_content(query=query, owner_id=owner_id, n_results=6, query_vector=qv),
            )
    except Exception as e:
        logger.warning("DocGen RAG search failed", error=str(e))
        return ""

    num_ctx     = runtime_cfg.llm_context_size
    char_budget = max(8000, (num_ctx - 1800) * 3)
    parts: list[str] = []
    used = 0

    if doc_chunks:
        parts.append("=== DOCUMENT EXCERPTS ===")
        for i, c in enumerate(doc_chunks[:15], 1):
            fname  = c["metadata"].get("filename", "Unknown")
            score  = c.get("score", 0)
            header = f"\n[Excerpt {i} — {fname} (relevance: {score:.2f})]"
            body   = c["content"][:4000]
            if used + len(header) + len(body) > char_budget:
                break
            parts.append(header)
            parts.append(body)
            used += len(header) + len(body)

    if web_chunks:
        parts.append("\n=== WEB PAGE EXCERPTS ===")
        for i, c in enumerate(web_chunks[:6], 1):
            url    = c.get("url") or c["metadata"].get("url", "Unknown")
            title  = c.get("title") or c["metadata"].get("title", "")
            label  = f"{title} ({url})" if title else url
            header = f"\n[Web {i}: {label}]"
            body   = c["content"][:3000]
            if used + len(header) + len(body) > char_budget:
                break
            parts.append(header)
            parts.append(body)
            used += len(header) + len(body)

    if not parts:
        return ""

    logger.info("DocGen RAG context ready", doc_chunks=len(doc_chunks), web_chunks=len(web_chunks), chars=used)
    return "\n---CONTEXT START---\n" + "\n".join(parts) + "\n---CONTEXT END---"


# ── Routes ────────────────────────────────────────────────────────────────────

@router.post("/stream")
async def stream_doc_gen(
    request: DocGenRequest,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    fmt   = (request.format or "").lower()
    if fmt not in EXPORT_FORMATS:
        fmt = _detect_format(request.prompt)

    title  = _extract_title(request.prompt, fmt)
    model  = request.model or runtime_cfg.default_model
    prompt = request.prompt

    async def event_generator() -> AsyncGenerator[str, None]:
        full_response = ""
        response_time = 0
        filename: Optional[str] = None

        # Top-level guard: any unhandled exception yields an error event instead
        # of causing uvicorn to reset the TCP connection (which the browser
        # reports as "Stream interrupted — the server may have closed the connection").
        # `done` is always yielded at the end — `return` inside the try block is
        # avoided so the frontend always receives an explicit done event.
        gen_ok = True  # set False on any early-exit to skip file building
        try:
            # Yield start immediately so HTTP 200 + SSE headers reach the browser
            # before any heavy work (RAG embedding, pgvector search) begins.
            # This prevents fetch() from timing out waiting for the first byte.
            yield f"data: {json.dumps({'type': 'start', 'format': fmt, 'title': title})}\n\n"

            # ── RAG context (runs inside the stream so connection is already open) ──
            if request.attachment_text and request.attachment_text.strip():
                fname = request.attachment_name or "uploaded document"
                local_context = (
                    f"\n---CONTEXT START---\n"
                    f"=== UPLOADED DOCUMENT: {fname} ===\n"
                    f"{request.attachment_text.strip()[:14000]}\n"
                    f"---CONTEXT END---"
                )
            else:
                local_context = await _fetch_local_context(prompt, current_user.id, request.document_ids)

            user_content = prompt
            if local_context:
                user_content = (
                    f"{prompt}\n\n"
                    f"Use ONLY the following source material to write the document:\n"
                    f"{local_context}"
                )

            sys_prompt = FORMAT_SYSTEM_PROMPTS[fmt] + _build_modifiers(request.tone, request.language, request.length)

            if fmt == "pptx":
                slide_count = _extract_slide_count(prompt)
                if slide_count:
                    sys_prompt += (
                        f"\n\nOVERRIDE — SLIDE COUNT IS FIXED: The user wants EXACTLY {slide_count} slides. "
                        f"You MUST output EXACTLY {slide_count} `##` sections in total "
                        f"(this includes ALL content slides AND the final `## Thank You` closing slide). "
                        f"Count your `##` headings carefully before finishing — there must be exactly {slide_count}. "
                        f"Do NOT produce {slide_count - 1} or {slide_count + 1} — only {slide_count}."
                    )

            messages = [
                {"role": "system", "content": sys_prompt},
                {"role": "user",   "content": user_content},
            ]

            # Queue + shield keeps the async generator alive across keepalive timeouts.
            # asyncio.wait_for(gen.__anext__(), timeout=20) would permanently close the
            # generator on the first timeout (model still loading), producing 0 tokens.
            queue: asyncio.Queue[str | None] = asyncio.Queue()

            async def _fill() -> None:
                try:
                    async for chunk in _stream_gen(messages, model):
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
                            response_time = data.get("response_time_ms", 0)
                        elif data["type"] == "error":
                            yield f"data: {chunk}\n\n"
                            gen_ok = False
                            break  # drain queue then fall through to `done`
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

            if gen_ok and not full_response.strip():
                yield _err_event("No content was generated. Please try again.")
                gen_ok = False

            if gen_ok:
                # Hard-enforce requested slide count BEFORE building the file
                if fmt == "pptx":
                    slide_count = _extract_slide_count(prompt)
                    if slide_count:
                        full_response = _trim_to_slide_count(full_response, slide_count)

                # Build the file
                try:
                    yield f"data: {json.dumps({'type': 'building_file', 'format': fmt})}\n\n"

                    file_bytes, mime_type, filename = generate_document(
                        content=full_response,
                        fmt=fmt,
                        title=title,
                        pptx_template=request.pptx_template or "dark_purple",
                    )
                    b64 = base64.b64encode(file_bytes).decode("utf-8")

                    yield f"data: {json.dumps({'type': 'file_ready', 'format': fmt, 'filename': filename, 'mime': mime_type, 'data': b64, 'size': len(file_bytes)})}\n\n"

                except Exception as e:
                    err_msg = str(e)
                    # PDF uses Latin-1-only fonts — non-Latin scripts trigger UnicodeEncodeError
                    if isinstance(e, (UnicodeEncodeError, UnicodeDecodeError)):
                        err_msg = (
                            f"PDF export does not support non-Latin scripts "
                            f"({request.language or 'selected language'}). "
                            "Please choose DOCX, PPTX, or XLSX format for non-English output."
                        )
                    logger.warning("DocGen file build failed", fmt=fmt, language=request.language, error=err_msg)
                    yield _err_event(f"File generation failed: {err_msg}")
                    filename = None

        except Exception as e:
            logger.error("DocGen stream fatal error", error=str(e), language=request.language)
            try:
                yield _err_event(f"Generation failed unexpectedly: {str(e)}")
            except Exception:
                pass

        # `done` is always sent — ensures the frontend fires onDone (not "Stream interrupted")
        yield f"data: {json.dumps({'type': 'done', 'response_time_ms': response_time})}\n\n"

        # Persist to history — isolated so DB errors never reset the TCP connection
        try:
            from app.core.database import AsyncSessionLocal
            async with AsyncSessionLocal() as save_db:
                record = DocGenHistory(
                    user_id=current_user.id,
                    title=title,
                    prompt=prompt,
                    format=fmt,
                    content=full_response,
                    filename=filename,
                )
                save_db.add(record)
                await save_db.commit()
        except Exception as e:
            logger.error("DocGen history persist failed", error=str(e))

    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@router.get("/history", response_model=List[HistoryResponse])
async def get_history(
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    result = await db.execute(
        select(DocGenHistory)
        .where(DocGenHistory.user_id == current_user.id)
        .order_by(DocGenHistory.is_pinned.desc(), DocGenHistory.created_at.desc())
        .limit(100)
    )
    return result.scalars().all()


@router.delete("/history/{item_id}", status_code=204)
async def delete_history_item(
    item_id: int,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    result = await db.execute(
        select(DocGenHistory).where(
            DocGenHistory.id == item_id,
            DocGenHistory.user_id == current_user.id,
        )
    )
    item = result.scalar_one_or_none()
    if not item:
        raise HTTPException(404, "History item not found")
    await db.delete(item)
    await db.commit()


@router.get("/history/{item_id}/download")
async def redownload_history_item(
    item_id: int,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    result = await db.execute(
        select(DocGenHistory).where(
            DocGenHistory.id == item_id,
            DocGenHistory.user_id == current_user.id,
        )
    )
    item = result.scalar_one_or_none()
    if not item or not item.content:
        raise HTTPException(404, "History item not found or has no content")

    file_bytes, mime_type, filename = generate_document(
        content=item.content,
        fmt=item.format,
        title=item.title or "Document",
    )
    return Response(
        content=file_bytes,
        media_type=mime_type,
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


@router.patch("/history/{item_id}/pin")
async def pin_history_item(
    item_id: int,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    result = await db.execute(
        select(DocGenHistory).where(
            DocGenHistory.id == item_id,
            DocGenHistory.user_id == current_user.id,
        )
    )
    item = result.scalar_one_or_none()
    if not item:
        raise HTTPException(404, "History item not found")
    item.is_pinned = not item.is_pinned
    await db.commit()
    return {"is_pinned": item.is_pinned}


@router.post("/outline")
async def generate_outline(
    request: OutlineRequest,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    fmt   = (request.format or "docx").lower()
    model = request.model or runtime_cfg.default_model

    local_context = ""
    if not request.document_ids:
        local_context = await _fetch_local_context(request.prompt, current_user.id)
    else:
        local_context = await _fetch_local_context(request.prompt, current_user.id, request.document_ids)

    user_content = request.prompt
    if local_context:
        user_content = f"{request.prompt}\n\nContext from local documents:\n{local_context}"

    sys_prompt = _OUTLINE_SYSTEM_PROMPT + _build_modifiers(request.tone, request.language, None)
    if fmt == "pptx":
        sys_prompt += "\n\nEach ## section represents one slide. Include 6–10 slides."

    messages = [
        {"role": "system", "content": sys_prompt},
        {"role": "user",   "content": user_content},
    ]

    full_outline = ""
    async for chunk in _stream_gen(messages, model, temperature=0.3, max_tokens=2048):
        try:
            data = json.loads(chunk)
            if data["type"] == "token":
                full_outline += data["content"]
            elif data["type"] == "error":
                raise HTTPException(500, data["content"])
        except json.JSONDecodeError:
            pass

    return {"outline": full_outline.strip()}


@router.post("/regenerate-section/stream")
async def regenerate_section(
    request: RegenerateSectionRequest,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    model = request.model or runtime_cfg.default_model

    instruction = request.instruction or "Rewrite this section to be clearer and more detailed."
    user_msg = (
        f"Original document goal: {request.full_prompt}\n\n"
        f"Section to rewrite:\n{request.section_title}\n{request.section_content}\n\n"
        f"Instruction: {instruction}"
    )

    sys_prompt = _REGEN_SYSTEM_PROMPT + _build_modifiers(request.tone, request.language, None)

    messages = [
        {"role": "system", "content": sys_prompt},
        {"role": "user",   "content": user_msg},
    ]

    async def event_generator() -> AsyncGenerator[str, None]:
        async for chunk in _stream_gen(messages, model, temperature=0.4, max_tokens=4096):
            try:
                data = json.loads(chunk)
                if data["type"] in ("token", "error", "done"):
                    yield f"data: {chunk}\n\n"
            except Exception:
                pass

    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )
