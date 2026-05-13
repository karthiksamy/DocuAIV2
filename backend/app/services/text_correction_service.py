"""
text_correction_service.py
--------------------------
Drives the Text Corrector pipeline:

  1. Extract text from the uploaded file using the existing extractor pipeline.
  2. Normalise the raw text (reuse document_processor.normalize_text).
  3. Optionally apply LLM correction via the dedicated Text Corrector backend
     (completely independent from the document-indexing correction_backend).
  4. Export the corrected text to disk as:
       • Searchable PDF  (reportlab)
       • DOCX            (python-docx)
       • TXT             (plain text)

No document content is stored in the database — only output file paths are
written back to the text_correction_jobs row.
"""

import os
import asyncio
import re
import structlog
import httpx

from app.core.config import settings
from app.core.runtime_config import runtime_cfg

logger = structlog.get_logger()

OUTPUT_DIR = os.path.join(settings.UPLOAD_DIR, "text_corrector")

_CORRECTION_PROMPT = """\
You are a document transcription corrector. Fix OCR errors only.
The text may be in English or any Indian language (Hindi, Tamil, Telugu, Kannada, \
Malayalam, Bengali, Marathi, Gujarati, Punjabi, Odia, Assamese, Urdu, Sanskrit, or others). \
Auto-detect the script and apply corrections accordingly.

General rules:
- Preserve ALL content — do NOT add, remove, rephrase, or translate anything.
- Preserve headings, numbering, paragraph structure, and punctuation.
- NEVER transliterate — keep the original script exactly.
- Output ONLY the corrected text. No explanations, no preamble.

English OCR fixes:
- Fix substitutions: 0↔O, 1↔l↔I, rn↔m, c↔e, S↔5, etc.
- Fix broken words: "doc u ment" → "document"
- Fix merged words: "thelaw" → "the law"
- Fix broken numbers: "19 25" → "1925", "Rs.1 0,000" → "Rs.10,000"

Indian script fixes:
- Restore dropped matras, gunintalu, vowel signs, halant, virama.
- Fix anusvara/chandrabindu confusion.
- Fix common script-specific glyph confusions.

Text to correct:
"""

_CHUNK_SIZE = 1200
_MAX_TOKENS = 1200


# ─────────────────────────────────────────────────────────────────────────────
# 1. Text extraction
# ─────────────────────────────────────────────────────────────────────────────

def extract_text_from_file(file_path: str, file_type: str) -> tuple[str, int]:
    """
    Returns (raw_text, page_count).
    Delegates to the existing extractor service — no duplication of logic.
    """
    from app.services.extractor import extract_text, SUPPORTED_EXTENSIONS
    from pathlib import Path

    ext_dot = Path(file_path).suffix.lower()   # e.g. ".pdf"
    if ext_dot not in SUPPORTED_EXTENSIONS:
        raise ValueError(f"Unsupported file type: {ext_dot}")

    # extract_text(file_path, filename) → (text, page_count, detected_type)
    filename = os.path.basename(file_path)
    text, page_count, _ = extract_text(file_path, filename)
    return text or "", page_count or 1


# ─────────────────────────────────────────────────────────────────────────────
# 2. LLM correction (dedicated Text Corrector backend)
# ─────────────────────────────────────────────────────────────────────────────

def _split_chunks(text: str) -> list[str]:
    paragraphs = text.split("\n\n")
    chunks: list[str] = []
    current = ""
    for para in paragraphs:
        if len(current) + len(para) + 2 <= _CHUNK_SIZE:
            current = (current + "\n\n" + para).lstrip()
        else:
            if current:
                chunks.append(current)
            if len(para) > _CHUNK_SIZE:
                sub = ""
                for sent in re.split(r"(?<=[.!?])\s+", para):
                    if len(sub) + len(sent) + 1 <= _CHUNK_SIZE:
                        sub = (sub + " " + sent).lstrip()
                    else:
                        if sub:
                            chunks.append(sub)
                        sub = sent
                if sub:
                    chunks.append(sub)
                current = ""
            else:
                current = para
    if current:
        chunks.append(current)
    return [c for c in chunks if c.strip()]


async def _correct_chunk(client: httpx.AsyncClient, chunk: str) -> str:
    """Call the dedicated Text Corrector backend for one chunk."""
    backend = runtime_cfg.text_correction_backend
    model = runtime_cfg.text_correction_model
    host = runtime_cfg.text_correction_host
    api_key = runtime_cfg.text_correction_api_key
    prompt = _CORRECTION_PROMPT + chunk

    try:
        if backend == "ollama":
            ollama_host = host or settings.OLLAMA_HOST
            ollama_model = model or runtime_cfg.default_model
            r = await client.post(
                f"{ollama_host}/api/generate",
                json={
                    "model": ollama_model,
                    "prompt": prompt,
                    "stream": False,
                    "keep_alive": -1,
                    "options": {
                        "temperature": 0.0,
                        "num_predict": _MAX_TOKENS,
                        "num_ctx": runtime_cfg.llm_context_size,
                    },
                },
                timeout=90,
            )
            if r.status_code != 200:
                return chunk
            body = r.json()
            return body.get("response", "").strip() or chunk

        else:
            # All OpenAI-compatible backends (vllm, anythingllm, localai, lmstudio, llamacpp)
            if not host:
                # Fall back to per-backend host if text_correction_host is not set
                host_map = {
                    "vllm": runtime_cfg.vllm_host,
                    "anythingllm": runtime_cfg.anythingllm_host,
                    "localai": runtime_cfg.localai_host,
                    "lmstudio": runtime_cfg.lmstudio_host,
                    "llamacpp": runtime_cfg.llamacpp_host,
                }
                host = host_map.get(backend, "")
            if not host:
                logger.warning("text_corrector: no host configured", backend=backend)
                return chunk
            if not model:
                model_map = {
                    "vllm": runtime_cfg.vllm_chat_model,
                    "anythingllm": runtime_cfg.anythingllm_chat_model,
                    "localai": runtime_cfg.localai_chat_model,
                    "lmstudio": runtime_cfg.lmstudio_chat_model,
                    "llamacpp": runtime_cfg.llamacpp_chat_model,
                }
                model = model_map.get(backend, "")
            if not model:
                logger.warning("text_corrector: no model configured", backend=backend)
                return chunk

            if not api_key:
                key_map = {
                    "anythingllm": runtime_cfg.anythingllm_api_key,
                    "localai": runtime_cfg.localai_api_key,
                    "lmstudio": runtime_cfg.lmstudio_api_key,
                }
                api_key = key_map.get(backend, "")

            path = "/chat/completions" if backend == "anythingllm" else "/v1/chat/completions"
            headers = {"Content-Type": "application/json"}
            if api_key:
                headers["Authorization"] = f"Bearer {api_key}"
            r = await client.post(
                f"{host.rstrip('/')}{path}",
                headers=headers,
                json={
                    "model": model,
                    "messages": [{"role": "user", "content": prompt}],
                    "stream": False,
                    "temperature": 0.0,
                    "max_tokens": _MAX_TOKENS,
                },
                timeout=90,
            )
            if r.status_code != 200:
                return chunk
            return r.json()["choices"][0]["message"]["content"].strip() or chunk

    except Exception as e:
        logger.warning("text_corrector: chunk correction failed", error=repr(e))
        return chunk


async def llm_correct(text: str) -> str:
    chunks = _split_chunks(text)
    if not chunks:
        return text
    sem = asyncio.Semaphore(2)

    async def _limited(client: httpx.AsyncClient, chunk: str) -> str:
        async with sem:
            return await _correct_chunk(client, chunk)

    async with httpx.AsyncClient(timeout=120) as client:
        results = await asyncio.gather(*[_limited(client, c) for c in chunks])

    return "\n\n".join(results)


# ─────────────────────────────────────────────────────────────────────────────
# 3. Export to searchable PDF / DOCX / TXT
# ─────────────────────────────────────────────────────────────────────────────

def _export_pdf(text: str, out_path: str, title: str = "Document") -> None:
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.styles import getSampleStyleSheet, ParagraphStyle
    from reportlab.lib.units import cm
    from reportlab.lib import colors
    from reportlab.platypus import SimpleDocTemplate, Paragraph, Spacer
    from reportlab.lib.enums import TA_LEFT

    doc = SimpleDocTemplate(
        out_path,
        pagesize=A4,
        leftMargin=2.5 * cm,
        rightMargin=2.5 * cm,
        topMargin=2.5 * cm,
        bottomMargin=2.5 * cm,
        title=title,
    )
    styles = getSampleStyleSheet()
    body_style = ParagraphStyle(
        "body",
        parent=styles["Normal"],
        fontName="Helvetica",
        fontSize=10,
        leading=14,
        textColor=colors.black,
        alignment=TA_LEFT,
    )

    story = []
    for para in text.split("\n\n"):
        para = para.strip()
        if not para:
            story.append(Spacer(1, 6))
            continue
        # Escape reportlab special chars
        safe = para.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
        story.append(Paragraph(safe, body_style))
        story.append(Spacer(1, 6))

    doc.build(story)


def _export_docx(text: str, out_path: str, title: str = "Document") -> None:
    from docx import Document
    from docx.shared import Pt, Cm
    from docx.enum.text import WD_ALIGN_PARAGRAPH

    document = Document()
    section = document.sections[0]
    section.left_margin = Cm(2.5)
    section.right_margin = Cm(2.5)
    section.top_margin = Cm(2.5)
    section.bottom_margin = Cm(2.5)

    heading = document.add_heading(title, level=1)
    heading.alignment = WD_ALIGN_PARAGRAPH.LEFT

    for para in text.split("\n\n"):
        para = para.strip()
        if not para:
            continue
        p = document.add_paragraph(para)
        p.paragraph_format.space_after = Pt(6)
        run = p.runs[0] if p.runs else p.add_run(para)
        run.font.size = Pt(11)

    document.save(out_path)


def _export_txt(text: str, out_path: str) -> None:
    with open(out_path, "w", encoding="utf-8") as f:
        f.write(text)


# ─────────────────────────────────────────────────────────────────────────────
# 4. Main pipeline — called from the Celery worker
# ─────────────────────────────────────────────────────────────────────────────

def run_pipeline(job_id: int, file_path: str, file_type: str,
                 original_filename: str) -> dict:
    """
    Synchronous entry point for the Celery worker.
    Returns a dict with keys:
      page_count, llm_correction_applied,
      output_pdf_path, output_docx_path, output_txt_path
    """
    import asyncio as _asyncio

    os.makedirs(OUTPUT_DIR, exist_ok=True)
    stem = f"job_{job_id}"

    # 1. Extract
    raw_text, page_count = extract_text_from_file(file_path, file_type)

    # 2. Normalise
    from app.services.document_processor import normalize_text
    normalised = normalize_text(raw_text)

    # 3. LLM correction (only if enabled and text came from OCR)
    llm_applied = False
    final_text = normalised
    _ocr_types = {"pdf", "image", "png", "jpg", "jpeg", "tiff", "bmp", "webp"}
    if runtime_cfg.text_correction_enabled and file_type.lower() in _ocr_types:
        try:
            loop = _asyncio.new_event_loop()
            final_text = loop.run_until_complete(llm_correct(normalised))
            loop.close()
            llm_applied = True
        except Exception as e:
            logger.warning("text_corrector: LLM correction failed, using normalised text", error=repr(e))

    # 4. Export
    base_name = os.path.splitext(original_filename)[0]
    pdf_path = os.path.join(OUTPUT_DIR, f"{stem}.pdf")
    docx_path = os.path.join(OUTPUT_DIR, f"{stem}.docx")
    txt_path = os.path.join(OUTPUT_DIR, f"{stem}.txt")

    _export_pdf(final_text, pdf_path, title=base_name)
    _export_docx(final_text, docx_path, title=base_name)
    _export_txt(final_text, txt_path)

    return {
        "page_count": page_count,
        "llm_correction_applied": llm_applied,
        "output_pdf_path": pdf_path,
        "output_docx_path": docx_path,
        "output_txt_path": txt_path,
    }
