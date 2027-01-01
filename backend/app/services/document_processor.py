"""
document_processor.py
----------------------
Five-stage document processing pipeline.

Architecture
------------
                backend (CPU / Dockerfile.cpu)
                    │
                    │  receives upload → saves file → queues Celery task
                    ▼
                Redis (task queue)
                    │
                    ▼
                worker (GPU / Dockerfile.gpu)
                    │
                    ├── Stage 1: OCR       — Docling (PDF) → MinerU+Pandoc → Surya (default) per-page
                    ├── Stage 2: REMOVED   — was YOLOv8; layout now handled by Docling in Stage 1
                    ├── Stage 3: Normalise — pure Python (CPU)
                    ├── Stage 4: LLM fix  — Ollama on host (HTTP call, multilingual incl. Indian scripts)
                    └── Stage 5: Store    — LlamaIndex chunk → pgvector (CPU)

Stage routing
-------------
  pdf  (all formats — Docling handles text-layer and scanned PDFs with layout awareness)
      → Stage 1: Docling microservice (layout-aware extraction)
                 → MinerU+Pandoc fallback (text-layer PDFs)
                 → Surya per-page fallback (scanned / image-only PDFs)
      → Stage 3 (Normalise)
      → Stage 4 (LLM correction)
      → Stage 5 (Store)

  image  {png, jpg, tiff, bmp, webp}
      → Stage 1: Admin-selected engine (default: Surya) → Surya fallback
      → Stage 3 (Normalise)
      → Stage 4 (LLM correction)
      → Stage 5 (Store)

  file_type in _TEXT_TYPES  {"docx","doc","odt","rtf","text","csv",
                              "json","excel","pptx","ppt","html",
                              "xml","epub","eml","msg"}
      → Stage 1 SKIPPED  (already have clean text)
      → Stage 3 (Normalise)
      → Stage 4 SKIPPED  (no OCR errors possible in digital text)
      → Stage 5 (Store)

Docling integration
-------------------
Docling (IBM) replaces YOLOv8 + DocLayNet for layout-aware document processing.
It handles both text-layer and scanned PDFs in a single pass, preserving reading
order, tables, and document structure. Runs as a separate microservice container.
Surya (default OCR engine) handles image documents and serves as per-page fallback.
"""

import re
import asyncio
import structlog
from pathlib import Path
from typing import List, Optional, Tuple
import sys

import httpx

from app.core.config import settings
from app.core.runtime_config import runtime_cfg
from app.services import ocr_client, table_chunker
from app.services.extractor import SUPPORTED_EXTENSIONS, extract_text as _fallback_extract
from app.services.vector_store import DOC_TABLE, delete_by_metadata


logger = structlog.get_logger()

# ── File type routing ─────────────────────────────────────────────────────────
_OCR_TYPES = {"pdf", "image"}

_TEXT_TYPES = {
    "docx", "doc", "odt", "rtf", "text", "csv", "json",
    "excel", "pptx", "ppt", "html", "xml", "epub", "eml", "msg",
}


# ─────────────────────────────────────────────────────────────────────────────
# Stage 1 — OCR  (admin-selectable engine)
# Runs on: worker (GPU accelerated)
# Skipped for: _TEXT_TYPES and native-PDF (pdfminer probe passed)
#
# Engine selection — set by admin in the OCR Settings panel:
#
#   surya     — Surya         (default, modern neural OCR, multilingual, fast)
#   easyocr   — EasyOCR       (80+ languages, handles all page types)
#   tesseract — Tesseract     (LSTM-based, fast, good for clean scans)
#   trocr     — TrOCR         (Microsoft transformer, best for printed text)
#   got_ocr   — GOT-OCR 2.0   (scene text + document OCR, HuggingFace)
#   doctr     — docTR         (Mindee, end-to-end document OCR)
#   docling   — Docling       (layout-aware, best for complex document structure)
#   qwen_vl   — Qwen-VL       (multimodal LLM via Ollama, offline)
#   mistral   — Mistral OCR   (cloud API, highest accuracy)
#
# For PDFs: Docling is tried first (layout-aware), then MinerU+Pandoc,
# then per-page Surya as last resort.
# For images: admin-selected engine (default: Surya) with Surya fallback.
# Any engine that returns empty text falls back to Surya.
# ─────────────────────────────────────────────────────────────────────────────

import os as _os

VALID_OCR_ENGINES = {
    "surya", "easyocr", "tesseract", "trocr", "got_ocr",
    "doctr", "docling", "qwen_vl", "mistral",
}

# ── Page-type classifier ──────────────────────────────────────────────────────

def _classify_page(img) -> str:
    """
    Lightweight heuristic classifier — no ML needed.
    Returns one of: "handwritten" | "typewriter" | "printed"

    Logic
    -----
    1. Convert to grayscale, binarise with Otsu threshold.
    2. Measure ink_ratio  = fraction of dark pixels (ink coverage).
    3. Measure line_var   = variance of horizontal dark-pixel counts per row.
       - Handwriting has HIGH variance (irregular strokes, ascenders/descenders).
       - Typewriter has MEDIUM variance (uniform character height, even spacing).
       - Modern print has LOW variance (consistent baseline, tight leading).
    4. Measure stroke_std = standard deviation of connected-component widths.
       - Handwriting strokes vary a lot in width.
       - Typewriter characters are all the same width.
    """
    try:
        import numpy as np
        from PIL import Image, ImageFilter

        # Work on a small version for speed (1/4 size)
        small = img.convert("L").resize(
            (img.width // 4, img.height // 4), Image.LANCZOS
        )
        arr = np.array(small, dtype=np.float32)

        # Otsu-like threshold
        threshold = arr.mean()
        binary = (arr < threshold).astype(np.uint8)  # 1 = ink

        ink_ratio = binary.mean()

        # Row-level ink variance
        row_sums = binary.sum(axis=1).astype(np.float32)
        line_var = float(row_sums.std())

        # Connected component width variance (simple column run-length proxy)
        col_sums = binary.sum(axis=0).astype(np.float32)
        # Treat columns with ink > median as "character columns"
        med = float(np.median(col_sums[col_sums > 0])) if col_sums.max() > 0 else 1.0
        stroke_std = float(col_sums[col_sums > 0].std()) if col_sums.max() > 0 else 0.0

        # Very low ink → probably a blank or mostly-image page → treat as printed
        if ink_ratio < 0.02:
            return "printed"

        # High line variance + high stroke variability → handwriting
        if line_var > 18 and stroke_std > med * 0.6:
            return "handwritten"

        # Medium variance + low stroke variability → typewriter
        # Typewriter: monospaced, so col_sums are very regular
        if line_var < 30 and stroke_std < med * 0.35:
            return "typewriter"

        # Default: treat as modern printed
        return "printed"

    except Exception as e:
        logger.warning("Page classifier failed — defaulting to printed", error=str(e))
        return "printed"


# ── OCR microservice dispatch ─────────────────────────────────────────────────
# Engines that run as separate Docker containers (called via HTTP):
#   surya, easyocr, tesseract, doctr → POST /ocr    {"text": str}
#   docling                          → POST /extract {"markdown": str}
# Direct API engines (no container — go straight to Ollama / Mistral):
#   qwen_vl, mistral
# Engines without microservices (trocr, got_ocr) fall back to surya.

_MICROSERVICE_ENGINES = {"surya", "easyocr", "tesseract", "doctr", "docling"}


async def _call_ocr_service(engine: str, img, scores: Optional[list] = None) -> str:
    """Convert a PIL image to PNG bytes and call the named OCR microservice.

    scores: receives the page's average confidence (0-1) when the engine reports one.
    """
    import io
    try:
        buf = io.BytesIO()
        img.convert("RGB").save(buf, format="PNG")
        img_bytes = buf.getvalue()
        if engine == "docling":
            result = await ocr_client.extract_pdf(engine, img_bytes, "image.png")
            return result.get("markdown", "")
        result = await ocr_client.ocr_image(engine, img_bytes)
        blocks = [b for b in result.get("blocks") or [] if b.get("confidence") is not None]
        length = sum(len(b.get("text", "")) for b in blocks)
        if scores is not None and length:
            scores.append(sum(b["confidence"] * len(b.get("text", "")) for b in blocks) / length)
        return result.get("text", "")
    except Exception as e:
        logger.warning("OCR microservice call failed", engine=engine, error=str(e))
        return ""


# ── Qwen-VL OCR via Ollama ────────────────────────────────────────────────────
# Requires: model pulled in Ollama — e.g. `ollama pull qwen2.5vl:7b`
# Set VISION_OCR_ENGINE=qwen_vl to activate.
# Set QWEN_VL_MODEL to override the default model name.

_QWEN_VL_PROMPT = (
    "Extract all text from this document image exactly as it appears. "
    "Preserve the original language (do not translate), line breaks, and "
    "paragraph structure. Output only the extracted text — no explanations, "
    "no preamble."
)

def _qwen_vl_ocr_image(img) -> str:
    """
    Run Qwen-VL via Ollama on a single PIL image.
    Fully offline — no API key needed. Uses OLLAMA_HOST from settings.
    Falls back silently on any error.
    """
    import base64, io
    try:
        model = _os.getenv("QWEN_VL_MODEL", "qwen2.5vl:7b")
        buf = io.BytesIO()
        img.convert("RGB").save(buf, format="PNG")
        b64 = base64.b64encode(buf.getvalue()).decode()

        resp = httpx.post(
            f"{settings.OLLAMA_HOST}/api/generate",
            json={
                "model":  model,
                "prompt": _QWEN_VL_PROMPT,
                "images": [b64],
                "stream": False,
                "options": {"temperature": 0.0, "num_predict": 4096},
            },
            timeout=180,
        )
        if resp.status_code != 200:
            logger.warning("Qwen-VL OCR non-200", status=resp.status_code)
            return ""
        body = resp.json()
        if "error" in body:
            logger.warning("Qwen-VL OCR Ollama error", error=body["error"])
            return ""
        return body.get("response", "").strip()
    except Exception as e:
        logger.warning("Qwen-VL OCR failed", error=str(e))
        return ""


# ── Mistral OCR via API ───────────────────────────────────────────────────────
# Requires: MISTRAL_API_KEY env var.
# Set VISION_OCR_ENGINE=mistral to activate.
# Set MISTRAL_OCR_MODEL to override (default: mistral-ocr-latest).
# Falls back to pixtral chat completions if the /v1/ocr endpoint returns 404.

_MISTRAL_OCR_PROMPT = (
    "Extract all text from this document image exactly as it appears. "
    "Preserve the original language, line breaks, and paragraph structure. "
    "Output only the extracted text — no explanations, no preamble."
)

def _mistral_ocr_image(img) -> str:
    """
    Run Mistral OCR API on a single PIL image.
    Tries the dedicated /v1/ocr endpoint first, falls back to pixtral
    chat completions if the model doesn't support it.
    Returns empty string if MISTRAL_API_KEY is not set or any error occurs.
    """
    import base64, io
    api_key = _os.getenv("MISTRAL_API_KEY", "")
    if not api_key:
        logger.warning("Mistral OCR: MISTRAL_API_KEY not set — skipping")
        return ""

    try:
        model = _os.getenv("MISTRAL_OCR_MODEL", "mistral-ocr-latest")
        buf = io.BytesIO()
        img.convert("RGB").save(buf, format="PNG")
        b64 = base64.b64encode(buf.getvalue()).decode()
        headers = {"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"}

        # ── Try dedicated OCR endpoint (mistral-ocr-latest) ───────────────
        resp = httpx.post(
            "https://api.mistral.ai/v1/ocr",
            headers=headers,
            json={
                "model": model,
                "document": {
                    "type":      "image_url",
                    "image_url": f"data:image/png;base64,{b64}",
                },
            },
            timeout=120,
        )
        if resp.status_code == 200:
            pages = resp.json().get("pages", [])
            return "\n\n".join(p.get("markdown", "") for p in pages).strip()

        # ── Fallback: pixtral chat completions ────────────────────────────
        logger.info("Mistral OCR /v1/ocr returned %d — trying pixtral", resp.status_code)
        resp2 = httpx.post(
            "https://api.mistral.ai/v1/chat/completions",
            headers=headers,
            json={
                "model": _os.getenv("MISTRAL_VISION_MODEL", "pixtral-12b-2409"),
                "messages": [{
                    "role": "user",
                    "content": [
                        {"type": "image_url",
                         "image_url": {"url": f"data:image/png;base64,{b64}"}},
                        {"type": "text", "text": _MISTRAL_OCR_PROMPT},
                    ],
                }],
                "temperature": 0.0,
                "max_tokens":  4096,
            },
            timeout=120,
        )
        if resp2.status_code == 200:
            return resp2.json()["choices"][0]["message"]["content"].strip()

        logger.warning("Mistral OCR both endpoints failed",
                       ocr_status=resp.status_code, chat_status=resp2.status_code)
        return ""

    except Exception as e:
        logger.warning("Mistral OCR failed", error=str(e))
        return ""


async def _dispatch_ocr(img, engine: str, scores: Optional[list] = None) -> str:
    """Route a single page image to the configured OCR engine."""
    if engine in _MICROSERVICE_ENGINES:
        return await _call_ocr_service(engine, img, scores)
    if engine == "qwen_vl":
        return _qwen_vl_ocr_image(img)
    if engine == "mistral":
        return _mistral_ocr_image(img)
    if engine in ("trocr", "got_ocr"):
        logger.warning("Engine has no microservice — falling back to surya", engine=engine)
        return await _call_ocr_service("surya", img, scores)
    logger.warning("Unknown OCR engine — falling back to surya", engine=engine)
    return await _call_ocr_service("surya", img, scores)


# ── Docling + MinerU + Pandoc helpers ────────────────────────────────────────

# PDFs are sent to Docling this many pages at a time, so a long register cannot
# hit the request timeout and one bad page cannot lose the whole document.
DOCLING_PART_PAGES = max(1, int(_os.getenv("DOCLING_PART_PAGES", "20")))
# Optional cap: PDFs with more pages skip Docling. 0 = no limit.
DOCLING_MAX_PAGES = int(_os.getenv("DOCLING_MAX_PAGES", "0"))


# Straighten and clean old scans before OCR; 0 = send pages as they are.
SCAN_CLEANUP = _os.getenv("SCAN_CLEANUP", "1") != "0"
# Pages read with less confidence than this are listed for a person to check.
LOW_OCR_CONFIDENCE = 0.8


def _clean_page(img, page: int):
    """The page image cleaned up, or None when it is fine as it is."""
    if not SCAN_CLEANUP:
        return None
    try:
        from app.services.scan_cleanup import clean_scan
        cleaned, done = clean_scan(img)
        if done:
            logger.info("Scan cleaned", page=page, fixed=", ".join(done))
        return cleaned
    except Exception as e:
        logger.warning("Scan cleanup failed, using the page as it is", page=page, error=repr(e))
        return None


def _images_to_pdf(images: list, dpi: int) -> bytes:
    import io
    out = io.BytesIO()
    images[0].save(out, format="PDF", save_all=True, append_images=images[1:],
                   resolution=dpi, quality=92)
    return out.getvalue()


def _pdf_part(file_path: str, first: int, last: int, whole: bool = False) -> bytes:
    """Pages first..last (1-based, inclusive) as a PDF, with scanned pages cleaned up.

    whole: these are all the pages, so the original file will do if nothing was cleaned.
    """
    import io
    from pdf2image import convert_from_path
    try:
        from pypdf import PdfReader, PdfWriter
        reader, writer = PdfReader(file_path), PdfWriter()
        any_cleaned = False
        for number in range(first, last + 1):
            page = reader.pages[number - 1]
            cleaned = None
            if SCAN_CLEANUP and len((page.extract_text() or "").strip()) < 20:  # no text: a scan
                # 300 dpi, less for very large sheets so they stay within memory
                inches = max(float(page.mediabox.width), float(page.mediabox.height)) / 72
                dpi = int(min(300, max(100, 5000 / max(inches, 1))))
                img = convert_from_path(file_path, dpi=dpi, first_page=number, last_page=number)[0]
                cleaned = _clean_page(img, number)
            if cleaned is None:
                writer.add_page(page)
            else:
                writer.add_page(PdfReader(io.BytesIO(_images_to_pdf([cleaned], dpi))).pages[0])
                any_cleaned = True
        if whole and not any_cleaned:
            return Path(file_path).read_bytes()
        out = io.BytesIO()
        writer.write(out)
        return out.getvalue()
    except Exception as e:
        # Damaged or encrypted (often old) PDFs: poppler can usually still draw them
        logger.warning("Could not split PDF, sending page images instead",
                       pages=f"{first}-{last}", error=repr(e))
        images = [
            _clean_page(img, number) or img.convert("RGB")
            for number, img in enumerate(
                convert_from_path(file_path, dpi=200, first_page=first, last_page=last), first)
        ]
        return _images_to_pdf(images, 200)


async def _docling_extract(pdf_bytes: bytes, name: str, first: int = 1) -> Tuple[str, list]:
    """first: page number of the PDF's first page in the whole document.

    (markdown, OCR confidence per page); "" when it found pictures only. Raises on failure."""
    result = await ocr_client.extract_pdf("docling", pdf_bytes, name)
    text = result.get("markdown", "") or result.get("text", "")
    if not text.replace("<!-- image -->", "").strip():
        return "", []
    pages = result.get("pages") or []       # [[page number within this PDF, markdown], ...]
    if pages:
        text = "\n\n".join(filter(None, (
            table_chunker.mark_page(first + number - 1, page) for number, page in pages)))
    return text, result.get("page_scores") or []


async def _wait_for_docling(seconds: int = 90) -> bool:
    """Give a crashed Docling container time to restart."""
    for _ in range(seconds // 5):
        if await ocr_client.health_check("docling"):
            return True
        await asyncio.sleep(5)
    return False


async def _docling_pdf(file_path: str, page_count: int, engine: str,
                       unclear: Optional[set] = None) -> str:
    """Extract a PDF with the Docling microservice, DOCLING_PART_PAGES at a time.

    Docling handles both text-layer and scanned PDFs with full layout awareness:
    reading order, tables, figures, headers, and footers are all preserved.
    Parts Docling cannot read go through per-page OCR instead.
    Page numbers read with low confidence are added to unclear.
    Returns markdown, or "" if Docling gave nothing for the whole file.
    """
    import httpx

    name = Path(file_path).name
    size = DOCLING_PART_PAGES
    parts = [(f, min(f + size - 1, page_count)) for f in range(1, page_count + 1, size)] or [(1, 0)]
    texts: List[str] = []
    worked = down = False

    for number, (first, last) in enumerate(parts, 1):
        if not Path(file_path).exists():
            raise FileNotFoundError(file_path)  # deleted while it was being read
        text, scores = "", []
        if not down:
            try:
                data = (await asyncio.to_thread(_pdf_part, file_path, first, last, len(parts) == 1)
                        if page_count else Path(file_path).read_bytes())
                try:
                    text, scores = await _docling_extract(data, name, first)
                except (httpx.NetworkError, httpx.RemoteProtocolError, httpx.ConnectTimeout):
                    if not worked:
                        logger.warning("Docling service is not reachable")
                        return ""
                    down = not await _wait_for_docling()
                    if not down:
                        text, scores = await _docling_extract(data, name, first)
            except Exception as e:
                logger.warning("Docling could not read these pages",
                               pages=f"{first}-{last}", error=repr(e))
        worked = worked or bool(text)
        texts.append(text)
        if unclear is not None:
            unclear.update(p for p, score in enumerate(scores, first)
                           if score is not None and score < LOW_OCR_CONFIDENCE)
        logger.info("Stage 1: Docling part done", part=f"{number}/{len(parts)}",
                    pages=f"{first}-{last}", chars=len(text))

    if not worked:
        return ""
    for i, (first, last) in enumerate(parts):
        if not texts[i]:
            logger.info("Stage 1: OCR for pages Docling missed", pages=f"{first}-{last}")
            texts[i] = await _ocr_pages(file_path, engine, first, last, unclear)
    return "\n\n".join(t for t in texts if t.strip())


async def _mineru_pdf(file_path: str) -> str:
    """Extract structured text from a PDF using the MinerU microservice.

    Uses the microservice's text-layer extraction mode (no built-in OCR),
    so scanned/image-only PDFs return empty and fall through to per-page OCR.
    """
    try:
        pdf_bytes = Path(file_path).read_bytes()
        result = await ocr_client.extract_pdf("mineru", pdf_bytes, Path(file_path).name)
        return result.get("markdown", "")
    except Exception as e:
        logger.warning("MinerU service call failed", error=str(e))
        return ""


async def _pandoc_md_to_plain(markdown_text: str) -> str:
    """Convert markdown to plain text via the Pandoc microservice."""
    try:
        return await ocr_client.pandoc_convert(markdown_text, "markdown", "plain")
    except Exception as e:
        logger.warning("Pandoc service call failed", error=str(e))
        return ""


# ── Main Stage 1 entry point ──────────────────────────────────────────────────

def _get_image_generator(file_path: str, dpi: int, first: int = 1,
                         last: Optional[int] = None) -> Tuple[int, any]:
    """Page count and page images; first/last limit a PDF to those pages."""
    ext = Path(file_path).suffix.lower()
    if ext == ".pdf":
        from pdf2image import convert_from_path, pdfinfo_from_path
        try:
            info = pdfinfo_from_path(file_path)
            page_count = info["Pages"]
            def gen():
                for i in range(first, (last or page_count) + 1):
                    yield convert_from_path(file_path, dpi=dpi, first_page=i, last_page=i)[0]
            return page_count, gen()
        except Exception:
            images = convert_from_path(file_path, dpi=dpi, first_page=first, last_page=last)
            return len(images), iter(images)
    else:
        from PIL import Image
        try:
            img = Image.open(file_path)
            img.load()  # force decode now so corrupt files fail here, not mid-loop
        except Exception as e:
            raise ValueError(f"Cannot open image file '{file_path}': {e}") from e
        return 1, iter([img])

async def _ocr_pages(file_path: str, engine: str, first: int = 1,
                     last: Optional[int] = None, unclear: Optional[set] = None) -> str:
    """OCR page by page with the selected engine; Surya, then Tesseract, as fallbacks.

    Pages that could not be read, or only with low confidence, are added to unclear.
    """
    from app.services.scan_cleanup import has_ink
    unclear = set() if unclear is None else unclear
    page_count, images = _get_image_generator(file_path, 200, first, last)
    page_texts: List[str] = []
    page_engines: List[str] = []

    for page_idx, img in enumerate(images, first - 1):
        try:
            img.load()  # verify the page image is decodable before OCR
        except Exception as e:
            logger.warning(
                "Stage 1: skipping corrupt page",
                page=page_idx + 1,
                error=str(e),
            )
            page_texts.append("")
            page_engines.append("skipped-corrupt")
            unclear.add(page_idx + 1)
            continue

        img = await asyncio.to_thread(_clean_page, img, page_idx + 1) or img
        scores: List[float] = []

        page_type = _classify_page(img)
        logger.info(
            "Stage 1: page classified",
            page=page_idx + 1,
            total=page_count,
            page_type=page_type,
            engine=engine,
        )

        text = await _dispatch_ocr(img, engine, scores)
        engine_used = engine

        if not text.strip() and engine != "surya":
            logger.warning(
                "Stage 1: primary engine empty — Surya fallback",
                page=page_idx + 1,
                engine_attempted=engine,
            )
            text = await _call_ocr_service("surya", img, scores)
            engine_used = engine + "+surya-fallback"

        if not text.strip() and engine != "tesseract":
            logger.warning(
                "Stage 1: surya/primary empty — Tesseract fallback",
                page=page_idx + 1,
                engine_attempted=engine_used,
            )
            text = await _call_ocr_service("tesseract", img, scores)
            engine_used = engine_used + "+tesseract-fallback"

        page_texts.append(text)
        page_engines.append(engine_used)
        if (scores and scores[-1] < LOW_OCR_CONFIDENCE) if text.strip() else has_ink(img):
            unclear.add(page_idx + 1)
        logger.info(
            "Stage 1: page done",
            page=page_idx + 1,
            engine=engine_used,
            chars=len(text),
        )

    raw_text = "\n\n".join(filter(None, (
        table_chunker.mark_page(n, t) for n, t in enumerate(page_texts, first))))
    engine_summary = ", ".join(f"p{i}:{e}" for i, e in enumerate(page_engines, first))
    logger.info(
        "Stage 1: all pages done",
        pages=len(page_texts),
        chars=len(raw_text),
        engines=engine_summary,
    )
    return raw_text


async def _ocr_with_kraken(file_path: str, unclear: Optional[set] = None) -> Tuple[str, int]:
    """
    Stage 1 — three-path pipeline:

    Path A — PDFs via Docling (primary, layout-aware):
      Docling handles both text-layer and scanned PDFs in one pass.
      Preserves reading order, tables, and document structure.

    Path B — PDFs via MinerU+Pandoc (text-layer fallback):
      Used when Docling service is unavailable or returns nothing.
      MinerU runs in text-layer-only mode (no built-in OCR).

    Path C — per-page Surya OCR (scanned PDFs + images):
      Used when both Docling and MinerU return nothing, or the file is an image.
      Admin-selected engine runs per page; Surya microservice is the fallback.

    The OCR engine is read from the database at runtime so the admin can
    change it without restarting the worker.

    unclear: receives the numbers of pages a person should check.
    """
    from app.core.runtime_config import runtime_cfg

    engine = runtime_cfg.ocr_engine
    ext = Path(file_path).suffix.lower()

    logger.info("Stage 1: starting", engine=engine, file=file_path)

    # ── Path A: Docling (PDFs — layout-aware, handles text-layer + scanned) ──
    # Long PDFs are processed in parts, see _docling_pdf.
    if ext == ".pdf":
        try:
            from pdf2image import pdfinfo_from_path as _pdfinfo
            page_count = _pdfinfo(file_path)["Pages"]
        except Exception:
            page_count = 0

        if not DOCLING_MAX_PAGES or page_count <= DOCLING_MAX_PAGES:
            logger.info("Stage 1: trying Docling (layout-aware PDF extraction)",
                        file=file_path, pages=page_count)
            docling_text = await _docling_pdf(file_path, page_count, engine, unclear)
            if docling_text.strip():
                page_count = page_count or max(1, docling_text.count("\f") + 1)
                logger.info(
                    "Stage 1: Docling succeeded",
                    chars=len(docling_text),
                    pages=page_count,
                )
                return docling_text, page_count
            logger.info("Stage 1: Docling returned nothing — trying MinerU fallback")
        else:
            logger.info(
                "Stage 1: skipping Docling — PDF exceeds page limit",
                pages=page_count,
                limit=DOCLING_MAX_PAGES,
            )

        # ── Path B: MinerU txt-mode → Pandoc (text-layer PDFs fallback) ─────
        logger.info("Stage 1: trying MinerU txt-mode (text-layer only)", file=file_path)
        mineru_md = await _mineru_pdf(file_path)
        if mineru_md.strip():
            plain = await _pandoc_md_to_plain(mineru_md)
            raw_text = plain if plain.strip() else mineru_md
            try:
                from pdf2image import pdfinfo_from_path
                page_count = pdfinfo_from_path(file_path)["Pages"]
            except Exception:
                page_count = max(1, raw_text.count("\f") + 1)
            logger.info(
                "Stage 1: MinerU+Pandoc succeeded",
                chars=len(raw_text),
                pages=page_count,
            )
            return raw_text, page_count
        logger.info("Stage 1: MinerU also returned nothing — falling through to per-page OCR")

    # ── Path C: Per-page OCR (images + failed PDFs) ───────────────────────────
    page_count, _ = _get_image_generator(file_path, dpi=200)
    return await _ocr_pages(file_path, engine, unclear=unclear), page_count


async def _ocr_with_paddle(file_path: str) -> Tuple[str, int]:
    """File-level fallback — called if _ocr_with_kraken raises an unhandled exception."""
    try:
        page_count, images = _get_image_generator(file_path, dpi=200)
        images_list = list(images)
        parts = await asyncio.gather(*[_call_ocr_service("surya", img) for img in images_list])
        raw_text = "\n\n".join(parts)
        logger.info("Stage 1: Surya file-level fallback done",
                    pages=page_count, chars=len(raw_text))
        return raw_text, page_count
    except Exception as e:
        logger.error("Stage 1: Surya file-level fallback also failed", error=str(e))
        return "", 1


# ─────────────────────────────────────────────────────────────────────────────
# Stage 3 — Normalisation
# Runs on: worker (pure Python — fast, no GPU needed)
# Skipped for: nothing — always runs
# ─────────────────────────────────────────────────────────────────────────────

_LIGATURES = {
    "ﬀ": "ff",  "ﬁ": "fi",  "ﬂ": "fl",
    "ﬃ": "ffi", "ﬄ": "ffl", "ﬅ": "st",
    "ﬆ": "st",  "æ": "ae",  "Æ": "AE",
    "œ": "oe",  "Œ": "OE",  "ß": "ss",
    "Ĳ": "IJ",  "ĳ": "ij",  "ꝏ": "oo",
    "Ꜩ": "TZ",  "ꜩ": "tz",
}

_MOJIBAKE = {
    "â": "'",
    "â": '"',
    "â": '"',
    "â": "–",
    "â": "—",
    "�": "",
}


_WORD_END_RE = re.compile(
    r"(?:ing|tion|sion|ness|ment|ful|less|ous|ive|ary|ory|ent|ant|"
    r"ance|ence|able|ible|ized|ised|ward|wise|ling|ding|ning|ring|"
    r"sing|ting|ving|wing|ying|zing|ered|ened|ated|sted|nted|rned|"
    r"lled|pped|tted|nned|mmed|rred|ssed|zed|ied|ued)$"
)


def _rejoin_broken_word(m: re.Match) -> str:
    combined = m.group(1) + m.group(2)
    if _WORD_END_RE.search(combined) and len(combined) <= 22:
        return combined
    return m.group(0)


def normalize_text(text: str) -> str:
    """
    Stage 3: Clean and normalise text.
    1. Unicode NFC
    2. Ligature expansion
    3. Mojibake repair
    4. Soft-hyphen removal
    5. Hyphenated line-break joining
    6. Whitespace normalisation
    7. Control character removal
    """
    import unicodedata

    if not text:
        return ""

    text = unicodedata.normalize("NFC", text)

    for lig, rep in _LIGATURES.items():
        text = text.replace(lig, rep)

    for bad, good in _MOJIBAKE.items():
        text = text.replace(bad, good)

    text = text.replace("­", "")                        # soft hyphen
    text = re.sub(r"(\w)-\n(\w)", r"\1\2", text)            # hyphenated line-break
    text = re.sub(r"([a-z]{4,})\n([a-z]{2,6})\b", _rejoin_broken_word, text)  # bare line-break mid-word
    text = re.sub(r"[^\S\n]+", " ", text)                   # collapse spaces/tabs
    text = re.sub(r"\n{3,}", "\n\n", text)                  # max 2 newlines
    text = re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]", "", text)  # control chars

    return text.strip()


# ─────────────────────────────────────────────────────────────────────────────
# Stage 4 — LLM OCR correction
# Runs on: worker (HTTP calls to Ollama on host)
# Skipped for: _TEXT_TYPES (no OCR errors in digital text)
# ─────────────────────────────────────────────────────────────────────────────

_CORRECTION_PROMPT = """\
You are a document transcription corrector. Fix OCR errors only.
The text may be in English or any Indian language (Hindi, Tamil, Telugu, Kannada, Malayalam, Bengali, Marathi, Gujarati, Punjabi, Odia, Assamese, Urdu, Sanskrit, or others). Auto-detect the script and apply corrections accordingly.

General rules (all scripts):
- Preserve ALL content — do NOT add, remove, rephrase, or translate anything.
- Preserve headings, numbering, paragraph structure, and punctuation.
- NEVER transliterate — keep the original script exactly.
- Output ONLY the corrected text. No explanations, no preamble.

English OCR fixes:
- Fix substitutions: 0↔O, 1↔l↔I, rn↔m, c↔e, S↔5, etc.
- Fix broken words: "doc u ment" → "document"
- Fix merged words: "thelaw" → "the law"
- Fix broken numbers: "19 25" → "1925", "Rs.1 0,000" → "Rs.10,000"

Devanagari script (Hindi, Marathi, Sanskrit, Nepali):
- Restore dropped matras: ा ि ी ु ू ृ े ै ो ौ
- Fix anusvara/chandrabindu confusion: ं vs ँ
- Restore dropped visarga: ः and halant: ्
- Fix common letter confusions: ग↔य, प↔य, ध↔घ, ब↔व, ण↔ण

Tamil script:
- Restore dropped pulli: ் (e.g., "கட" → "கட்")
- Fix character confusions: ம↔ண, வ↔ப, ச↔ஷ, ண↔ன
- Restore dropped aaytham: ஃ where context requires

Telugu script:
- Restore dropped gunintalu (vowel signs) and ottu (consonant joiners)
- Fix similar-glyph confusions: గ↔య, వ↔బ, ణ↔న

Kannada script:
- Restore dropped vowel signs (gunita) and ottakshara
- Fix similar-glyph confusions: ಗ↔ಯ, ವ↔ಬ, ಣ↔ನ

Malayalam script:
- Restore broken conjuncts (kooттaksharangal)
- Fix chillu letter confusions: ൻ ർ ൽ ൾ ൺ

Bengali/Assamese script:
- Restore dropped hasanta and anusvara
- Fix confusions: য↔ব, ণ↔ন, শ↔ষ↔স

Gujarati script:
- Similar to Devanagari — restore dropped matras and vowel signs
- Fix confusions: ગ↔ય, બ↔વ

Gurmukhi script (Punjabi):
- Fix bindi/tippi confusion: ਂ vs ੰ
- Fix sihari/bihari confusion: ਿ vs ੀ

Odia script:
- Restore dropped matras and conjuncts
- Fix common glyph confusions

Urdu script:
- Restore dropped nuqtas (dots): ب↔پ, ج↔چ, د↔ذ
- Fix hamza and madda placement

Text to correct:
"""

_LLM_CHUNK_SIZE = 1200   # larger chunks → fewer API round-trips; prompt overhead amortised
_LLM_MAX_TOKENS = 1200   # must cover output for a 1200-char input chunk

# Skip LLM correction for large documents — cost is O(pages) and Ollama is serial.
# 40 000 chars ≈ 20 pages.  Override with LLM_CORRECTION_MAX_CHARS=0 to disable the limit.
_LLM_CORRECTION_MAX_CHARS: int = int(_os.getenv("LLM_CORRECTION_MAX_CHARS", "40000"))


def _split_for_llm(text: str) -> List[str]:
    """Split at paragraph boundaries to keep context intact per chunk."""
    paragraphs = text.split("\n\n")
    chunks: List[str] = []
    current = ""

    for para in paragraphs:
        if len(current) + len(para) + 2 <= _LLM_CHUNK_SIZE:
            current = (current + "\n\n" + para).lstrip()
        else:
            if current:
                chunks.append(current)
            if len(para) > _LLM_CHUNK_SIZE:
                # paragraph too long — split at sentence boundary
                sub = ""
                for sent in re.split(r"(?<=[.!?])\s+", para):
                    if len(sub) + len(sent) + 1 <= _LLM_CHUNK_SIZE:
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
    """Send one chunk to the configured correction backend. Returns corrected text or original on failure."""
    backend = runtime_cfg.correction_backend
    try:
        if backend == "vllm":
            model = runtime_cfg.vllm_chat_model
            if not model:
                logger.warning("Stage 4: vllm_chat_model not configured, skipping correction")
                return chunk
            r = await client.post(
                f"{runtime_cfg.vllm_host}/v1/chat/completions",
                json={
                    "model":       model,
                    "messages":    [{"role": "user", "content": _CORRECTION_PROMPT + chunk}],
                    "stream":      False,
                    "temperature": 0.0,
                    "max_tokens":  _LLM_MAX_TOKENS,
                },
                timeout=90,
            )
            if r.status_code != 200:
                logger.warning("Stage 4: vLLM non-200", status=r.status_code, body=r.text[:300])
                return chunk
            corrected = r.json()["choices"][0]["message"]["content"].strip()
            return corrected if corrected else chunk

        elif backend == "anythingllm":
            host = runtime_cfg.anythingllm_host
            model = runtime_cfg.anythingllm_chat_model
            api_key = runtime_cfg.anythingllm_api_key
            if not host:
                logger.warning("Stage 4: anythingllm_host not configured, skipping correction")
                return chunk
            if not model:
                logger.warning("Stage 4: anythingllm_chat_model not configured, skipping correction")
                return chunk
            headers = {"Content-Type": "application/json"}
            if api_key:
                headers["Authorization"] = f"Bearer {api_key}"
            r = await client.post(
                f"{host.rstrip('/')}/chat/completions",
                headers=headers,
                json={
                    "model":       model,
                    "messages":    [{"role": "user", "content": _CORRECTION_PROMPT + chunk}],
                    "stream":      False,
                    "temperature": 0.0,
                    "max_tokens":  _LLM_MAX_TOKENS,
                },
                timeout=90,
            )
            if r.status_code != 200:
                logger.warning("Stage 4: AnythingLLM non-200", status=r.status_code, body=r.text[:300])
                return chunk
            corrected = r.json()["choices"][0]["message"]["content"].strip()
            return corrected if corrected else chunk

        elif backend in ("localai", "lmstudio", "llamacpp"):
            # All three use identical OpenAI-compatible /v1/chat/completions
            if backend == "localai":
                host = runtime_cfg.localai_host
                model = runtime_cfg.localai_chat_model
                api_key = runtime_cfg.localai_api_key
            elif backend == "lmstudio":
                host = runtime_cfg.lmstudio_host
                model = runtime_cfg.lmstudio_chat_model
                api_key = runtime_cfg.lmstudio_api_key
            else:
                host = runtime_cfg.llamacpp_host
                model = runtime_cfg.llamacpp_chat_model
                api_key = ""
            if not host:
                logger.warning(f"Stage 4: {backend}_host not configured, skipping correction")
                return chunk
            if not model:
                logger.warning(f"Stage 4: {backend}_chat_model not configured, skipping correction")
                return chunk
            headers = {"Content-Type": "application/json"}
            if api_key:
                headers["Authorization"] = f"Bearer {api_key}"
            r = await client.post(
                f"{host.rstrip('/')}/v1/chat/completions",
                headers=headers,
                json={
                    "model":       model,
                    "messages":    [{"role": "user", "content": _CORRECTION_PROMPT + chunk}],
                    "stream":      False,
                    "temperature": 0.0,
                    "max_tokens":  _LLM_MAX_TOKENS,
                },
                timeout=90,
            )
            if r.status_code != 200:
                logger.warning(f"Stage 4: {backend} non-200", status=r.status_code, body=r.text[:300])
                return chunk
            corrected = r.json()["choices"][0]["message"]["content"].strip()
            return corrected if corrected else chunk

        else:
            # Ollama path
            r = await client.post(
                f"{settings.OLLAMA_HOST}/api/generate",
                json={
                    "model":      runtime_cfg.default_model,
                    "prompt":     _CORRECTION_PROMPT + chunk,
                    "stream":     False,
                    "think":      False,
                    "keep_alive": -1,   # keep model in GPU memory between chunks
                    "options": {
                        "temperature": 0.0,
                        "num_predict": _LLM_MAX_TOKENS,
                        "num_ctx":     runtime_cfg.llm_context_size,
                    },
                },
                timeout=90,
            )
            if r.status_code != 200:
                logger.warning("Stage 4: Ollama non-200", status=r.status_code, body=r.text[:300])
                return chunk
            body = r.json()
            if "error" in body:
                logger.warning("Stage 4: Ollama returned error field", error=body["error"])
                return chunk
            corrected = body.get("response", "").strip()
            return corrected if corrected else chunk

    except Exception as e:
        logger.warning("Stage 4: LLM correction failed for chunk",
                       backend=backend,
                       error_type=type(e).__name__,
                       error=repr(e))
        return chunk


async def llm_correct_text(text: str) -> str:
    """
    Stage 4: Correct OCR errors across all chunks concurrently.
    Skipped automatically for large documents (> LLM_CORRECTION_MAX_CHARS) because
    Ollama is serial — cost grows linearly with page count and becomes prohibitive
    for documents of 20+ pages.  Set LLM_CORRECTION_MAX_CHARS=0 to disable the limit.
    """
    if _LLM_CORRECTION_MAX_CHARS > 0 and len(text) > _LLM_CORRECTION_MAX_CHARS:
        estimated_pages = len(text) // 2000
        logger.info(
            "Stage 4: SKIPPED — document too large for LLM correction",
            chars=len(text),
            estimated_pages=estimated_pages,
            limit=_LLM_CORRECTION_MAX_CHARS,
            tip="Set LLM_CORRECTION_MAX_CHARS=0 in .env to force correction on all sizes",
        )
        return text

    # Tables are left alone: splitting them breaks rows, and an LLM may "fix" figures.
    pieces = []   # (needs_correction, text)
    for kind, block in table_chunker.split_blocks(text):
        if kind == "table":
            pieces.append((False, block))
        else:
            for part in table_chunker.split_pages(block):
                if table_chunker.is_page_mark(part):
                    pieces.append((False, part))
                else:
                    pieces.extend((True, c) for c in _split_for_llm(part))
    if not any(fix for fix, _ in pieces):
        return text

    logger.info("Stage 4: LLM correction start", chunks=sum(fix for fix, _ in pieces))
    # Ollama processes one request at a time; semaphore=2 pipelines the next
    # HTTP handshake while the current chunk is generating, without wasteful queuing.
    sem = asyncio.Semaphore(2)

    async def _limited(client: httpx.AsyncClient, chunk: str) -> str:
        async with sem:
            return await _correct_chunk(client, chunk)

    async with httpx.AsyncClient(timeout=120) as client:
        async def _keep(piece: str) -> str:
            return piece

        results = await asyncio.gather(*[
            _limited(client, piece) if fix else _keep(piece) for fix, piece in pieces
        ])

    corrected = "\n\n".join(results)
    logger.info("Stage 4: LLM correction done",
                original_chars=len(text), corrected_chars=len(corrected))
    return corrected


# ─────────────────────────────────────────────────────────────────────────────
# Stage 5 — LlamaIndex chunk + pgvector store
# Runs on: worker (CPU — DB write + Ollama embed call)
# Skipped for: nothing — always runs
# ─────────────────────────────────────────────────────────────────────────────

def _chunk_and_store(
    text: str,
    document_id: int,
    owner_id: int,
    filename: str,
    doc_type: str,
    file_type: str,
    division_id: Optional[int] = None,
    category_id: Optional[int] = None,
    subcategory_id: Optional[int] = None,
    tags: Optional[list] = None,
) -> int:
    """
    LlamaIndex SentenceSplitter → embed → pgvector upsert.
    Returns number of chunks stored.
    """
    from llama_index.core.node_parser import SentenceSplitter
    from llama_index.core.schema import Document as LlamaDocument
    from app.services.vector_store import upsert_chunks

    from app.core.runtime_config import runtime_cfg
    from llama_index.core.utils import get_tokenizer

    splitter = SentenceSplitter(chunk_size=runtime_cfg.chunk_size, chunk_overlap=runtime_cfg.chunk_overlap)
    tokenize = get_tokenizer()

    def _split_prose(part: str) -> List[str]:
        nodes = splitter.get_nodes_from_documents([LlamaDocument(text=part)])
        return [n.text.strip() for n in nodes if n.text.strip()]

    paged = table_chunker.chunk_with_pages(
        text, _split_prose, lambda t: len(tokenize(t)), runtime_cfg.chunk_size,
    )
    chunks = [chunk for chunk, _ in paged]

    if not chunks:
        logger.warning("Stage 5: no chunks produced", document_id=document_id)
        return 0

    ids = [f"doc_{document_id}_chunk_{i}" for i in range(len(chunks))]
    metadatas = []
    for i in range(len(chunks)):
        meta = {
            "document_id":  str(document_id),
            "owner_id":     str(owner_id),
            "filename":     filename,
            "doc_type":     doc_type,
            "file_type":    file_type,
            "chunk_index":  str(i),
            "total_chunks": str(len(chunks)),
            "pipeline":     "docling+surya+normalize+llm+pgvector",
        }
        if paged[i][1]:
            meta["page"] = paged[i][1]
        if division_id is not None:
            meta["division_id"] = str(division_id)
        if category_id is not None:
            meta["category_id"] = str(category_id)
        if subcategory_id is not None:
            meta["subcategory_id"] = str(subcategory_id)
        if tags:
            import json as _json
            meta["tags"] = _json.dumps(tags)
        metadatas.append(meta)

    upsert_chunks(DOC_TABLE, chunks, ids, metadatas)
    logger.info("Stage 5: stored in pgvector",
                document_id=document_id, chunks=len(chunks))
    return len(chunks)


# ─────────────────────────────────────────────────────────────────────────────
# Document type detection helper
# ─────────────────────────────────────────────────────────────────────────────

def detect_document_type(filename: str, text: str) -> str:
    fn   = filename.lower()
    head = text.lower()[:2000]
    if any(k in fn   for k in ("lease", "tenancy", "rental")):            return "lease"
    if any(k in fn   for k in ("policy", "procedure", "guideline")):      return "policy"
    if any(k in fn   for k in ("contract", "agreement", "mou")):          return "contract"
    if any(k in fn   for k in ("invoice", "bill", "receipt")):            return "invoice"
    if any(k in head for k in ("lease agreement", "tenant", "landlord")): return "lease"
    if any(k in head for k in ("policy", "procedure", "compliance")):     return "policy"
    if any(k in head for k in ("hereby agree", "parties agree")):         return "contract"
    return "other"


# ─────────────────────────────────────────────────────────────────────────────
# Native-text PDF detector
# Runs on: worker (CPU — pure Python, no GPU needed)
# Returns (is_native: bool, text: str, page_count: int)
#
# Decision logic:
#   1. Use pdfminer.six to extract embedded text from each page.
#   2. Count printable characters across all pages.
#   3. Compute char_density = total_chars / page_count.
#   4. Check word-per-page ratio using a simple whitespace split.
#   5. Heuristics:
#        char_density  >= MIN_CHARS_PER_PAGE   (default 300)
#        words_per_page >= MIN_WORDS_PER_PAGE  (default 60)
#        garbage_ratio  <= MAX_GARBAGE_RATIO   (default 0.05)
#      All three must pass → PDF is native text → skip Stage 1 only.
#
# Garbage ratio: fraction of chars that are non-printable / replacement chars
# (U+FFFD, \x00-\x08, \x0e-\x1f). High garbage ratio = scanned/corrupt PDF.
# ─────────────────────────────────────────────────────────────────────────────

_MIN_CHARS_PER_PAGE  = 300   # fewer than this → probably scanned
_MIN_WORDS_PER_PAGE  = 60    # fewer than this → probably scanned
_MAX_GARBAGE_RATIO   = 0.05  # >5 % garbage chars → treat as scanned

# A page with almost no text and an image over half its area is a scan.
_SCANNED_PAGE_MAX_CHARS   = 50
_SCANNED_PAGE_IMAGE_RATIO = 0.5

# PDFs with tables always go through Docling. Set NATIVE_PDF_FAST_PATH=0 to send
# every PDF there, e.g. if a table layout is not being recognised.
NATIVE_PDF_FAST_PATH = _os.getenv("NATIVE_PDF_FAST_PATH", "1") != "0"


def _page_has_table(page) -> bool:
    """
    Spot a table on a pdfminer page, so the PDF goes to Docling, which keeps rows
    and columns together. Either sign is enough:
      - ruled:   lines at 3+ heights and 3+ horizontal positions (a 2x2 grid)
      - aligned: 4+ text rows in a row, each with 3+ separate pieces that start at
                 the same horizontal positions
    """
    from pdfminer.layout import LTCurve, LTTextContainer, LTTextLine

    h_lines, v_lines = set(), set()
    rows: dict = {}
    for el in page:
        if isinstance(el, LTCurve):          # LTLine and LTRect are LTCurves
            if el.width >= 20:
                h_lines.update({round(el.y0 / 3), round(el.y1 / 3)})
            if el.height >= 8:
                v_lines.update({round(el.x0 / 3), round(el.x1 / 3)})
        elif isinstance(el, LTTextContainer):
            for line in el:
                if isinstance(line, LTTextLine) and line.get_text().strip():
                    rows.setdefault(round((line.y0 + line.y1) / 6), []).append(line.x0)
    if len(h_lines) >= 3 and len(v_lines) >= 3:
        return True

    run, previous = 0, []
    for _, starts in sorted(rows.items(), reverse=True):
        if len(starts) < 3:
            run, previous = 0, []
            continue
        shared = sum(any(abs(x - p) <= 6 for p in previous) for x in starts)
        run = run + 1 if shared >= 3 else 1
        previous = starts
        if run >= 4:
            return True
    return False


def _is_pdf_text_native(file_path: str) -> tuple[bool, str, int]:
    """
    Probe a PDF for embedded (selectable) text using pdfminer.six.

    Returns
    -------
    (is_native, extracted_text, page_count)

    is_native = True  → PDF already has good text; skip OCR stages.
    is_native = False → PDF is scanned, has no/poor embedded text, or contains
                        tables (which need Docling to keep their structure).
    """
    try:
        from pdfminer.high_level import extract_pages
        from pdfminer.layout import LAParams, LTFigure, LTImage, LTTextContainer

        # Single pass: collect each page's text and stop at the first scanned
        # page, so a mixed PDF (typed pages + scanned annexures) goes to OCR
        # instead of silently losing the scanned pages.
        page_texts: list[str] = []
        for page in extract_pages(file_path, laparams=LAParams()):
            page_text = "".join(
                el.get_text() for el in page if isinstance(el, LTTextContainer)
            )
            if len(page_text.strip()) < _SCANNED_PAGE_MAX_CHARS:
                page_area = max(page.width * page.height, 1)
                image_area = max(
                    (el.width * el.height for el in page
                     if isinstance(el, (LTFigure, LTImage))),
                    default=0,
                )
                if image_area / page_area >= _SCANNED_PAGE_IMAGE_RATIO:
                    logger.info("Native PDF probe: scanned page found, using OCR",
                                path=file_path, page=len(page_texts) + 1)
                    return False, "", len(page_texts) + 1
            if _page_has_table(page):
                logger.info("Native PDF probe: table found, using Docling",
                            path=file_path, page=len(page_texts) + 1)
                return False, "", len(page_texts) + 1
            page_texts.append(page_text)

        page_count = len(page_texts)
        if page_count == 0:
            logger.warning("Native PDF probe: 0 pages found", path=file_path)
            return False, "", 0

        full_text = "\n\n".join(page_texts)

        total_chars = len(full_text)
        total_words = len(full_text.split())

        char_density  = total_chars / page_count
        word_density  = total_words / page_count

        # ── Garbage ratio ────────────────────────────────────────────────────
        garbage = sum(
            1 for ch in full_text
            if ch == "�"                   # replacement character
            or (ord(ch) <= 0x08)               # control chars (except tab/LF/CR)
            or (0x0E <= ord(ch) <= 0x1F)       # more control chars
        )
        # pdfminer emits "(cid:123)" for glyphs whose font has no Unicode map
        garbage += sum(len(m) for m in re.findall(r"\(cid:\d+\)", full_text))
        garbage_ratio = garbage / max(total_chars, 1)

        passes_chars   = char_density  >= _MIN_CHARS_PER_PAGE
        passes_words   = word_density  >= _MIN_WORDS_PER_PAGE
        passes_garbage = garbage_ratio <= _MAX_GARBAGE_RATIO
        is_native      = passes_chars and passes_words and passes_garbage

        logger.info(
            "Native PDF probe complete",
            path=file_path,
            pages=page_count,
            total_chars=total_chars,
            char_density=round(char_density, 1),
            word_density=round(word_density, 1),
            garbage_ratio=round(garbage_ratio, 4),
            passes_chars=passes_chars,
            passes_words=passes_words,
            passes_garbage=passes_garbage,
            is_native=is_native,
        )

        if not is_native:
            return False, "", page_count
        marked = (table_chunker.mark_page(n, t) for n, t in enumerate(page_texts, 1))
        return True, "\n\n".join(filter(None, marked)), page_count

    except ImportError:
        logger.warning(
            "pdfminer.six not installed — cannot probe PDF for native text. "
            "Falling back to OCR. Install: pip install pdfminer.six"
        )
        return False, "", 1

    except Exception as e:
        logger.warning(
            "Native PDF probe failed — falling back to OCR",
            error=str(e),
            path=file_path,
        )
        return False, "", 1


# ─────────────────────────────────────────────────────────────────────────────
# Public entry point — called by Celery worker task
# ─────────────────────────────────────────────────────────────────────────────

def _clear_stage_1_models():
    # OCR models run in separate microservice containers — nothing to clear here.
    import gc
    gc.collect()

def _clear_stage_2_models():
    # Stage 2 (YOLO layout) has been removed. Docling handles layout in Stage 1.
    import gc
    gc.collect()
    if "torch" in sys.modules:
        import torch
        if torch.cuda.is_available():
            torch.cuda.empty_cache()

async def process_and_index_document(
    document_id: int,
    file_path: str,
    filename: str,
    owner_id: int,
    division_id: Optional[int] = None,
    category_id: Optional[int] = None,
    subcategory_id: Optional[int] = None,
) -> dict:
    """
    Execute the full pipeline.
    Called exclusively from the Celery worker task (app/worker.py).
    Never called directly from the backend web process.

    Stage routing based on file_type:

        file_type           S1-OCR  S3-Norm  S4-LLM  S5-Store
        ────────────────────────────────────────────────────────
        pdf (all types)       ✓        ✓        ✓        ✓
        image                 ✓        ✓        ✓        ✓
        docx/txt/csv/…        ✗        ✓        ✗        ✓
        unknown               ✗        ✓        ✗        ✓
    """
    ext       = Path(filename).suffix.lower()
    file_type = SUPPORTED_EXTENSIONS.get(ext, "unknown")
    is_ocr    = file_type in _OCR_TYPES
    is_text   = file_type in _TEXT_TYPES

    # ── Native-PDF fast path ───────────────────────────────────────────────────
    # pdfminer.six probes for embedded (selectable) text.
    # PASS → skip Stage 1 (OCR) and Stage 4 (LLM correction).
    # FAIL → full OCR pipeline runs as normal.
    is_native_pdf = False
    native_text = ""
    native_page_count = 1

    if file_type == "pdf":
        is_native_pdf, native_text, native_page_count = _is_pdf_text_native(file_path)

    logger.info(
        "Pipeline start",
        document_id=document_id,
        filename=filename,
        file_type=file_type,
        ocr_required=is_ocr,
        native_pdf=is_native_pdf,
    )

    page_count = 1

    # ── Stage 1: OCR ─────────────────────────────────── worker GPU ──────────
    # For PDFs: Docling → MinerU+Pandoc → per-page Surya
    # For images: admin-selected engine (default: Surya) → Surya fallback
    if is_ocr and not is_native_pdf:
        logger.info("Stage 1: OCR [Docling (PDF) → MinerU fallback → Surya per-page]")
        raw_text, page_count = await _ocr_with_kraken(file_path)
        if not raw_text.strip():
            return {"success": False, "error": "OCR produced no text", "page_count": 0}
    elif is_native_pdf:
        logger.info("Stage 1: SKIPPED — PDF has native embedded text (probe passed)")
        raw_text   = native_text
        page_count = native_page_count
    else:
        logger.info("Stage 1: SKIPPED — digital text file, using extractor directly")
        raw_text, page_count, _ = _fallback_extract(file_path, filename)
        if not raw_text.strip():
            return {"success": False, "error": "No text extracted", "page_count": 0}

    logger.info("Stage 1 complete", chars=len(raw_text), pages=page_count)
    _clear_stage_1_models()

    # ── Stage 2: REMOVED ─────────────────────────────────────────────────────
    # Layout detection (YOLOv8 DocLayNet) has been replaced by Docling.
    # Docling processes PDFs with full layout awareness in Stage 1.
    _clear_stage_2_models()

    # ── Stage 3: Normalise ───────────────────────────── worker CPU ──────────
    logger.info("Stage 3: Normalise")
    normalized = normalize_text(raw_text)
    logger.info("Stage 3 complete", chars=len(normalized))

    # ── Stage 4: LLM correction ──────────────────────── Ollama on host ──────
    # Only runs when admin has enabled it in Settings AND the file is scanned OCR output.
    from app.core.runtime_config import runtime_cfg as _rcfg
    if _rcfg.llm_correction_enabled and is_ocr and not is_native_pdf:
        logger.info("Stage 4: LLM correction")
        corrected = await llm_correct_text(normalized)
        logger.info("Stage 4 complete", chars=len(corrected))
    else:
        if not _rcfg.llm_correction_enabled:
            logger.info("Stage 4: SKIPPED — disabled in Settings (admin can enable under AI Settings)")
        else:
            reason = "native PDF (text layer intact)" if is_native_pdf else "digital text file (docx/txt/csv/…)"
            logger.info(f"Stage 4: SKIPPED — {reason}")
        corrected = normalized

    if not corrected.strip():
        return {"success": False, "error": "Empty text after pipeline", "page_count": page_count}

    # ── Stage 5: Chunk + store ───────────────────────── worker CPU ──────────
    logger.info("Stage 5: LlamaIndex chunk → pgvector store")
    doc_type = detect_document_type(filename, table_chunker.strip_pages(corrected))

    try:
        deleted = delete_by_metadata(DOC_TABLE, "document_id", str(document_id))
        logger.info("Stale vectors removed", count=deleted)
    except Exception as e:
        logger.warning("Could not remove stale vectors", error=str(e))

    chunk_count = _chunk_and_store(
        text=corrected,
        document_id=document_id,
        owner_id=owner_id,
        filename=filename,
        doc_type=doc_type,
        file_type=file_type,
        division_id=division_id,
        category_id=category_id,
        subcategory_id=subcategory_id,
    )

    if chunk_count == 0:
        return {"success": False, "error": "No chunks stored", "page_count": page_count}

    logger.info(
        "Pipeline complete",
        document_id=document_id,
        chunks=chunk_count,
        pages=page_count,
        doc_type=doc_type,
        stages_run=(
            f"S1={'SKIP(native-pdf)' if is_native_pdf else ('OCR' if is_ocr else 'SKIP')} "
            f"S2=REMOVED(was-yolo) "
            f"S3=Norm "
            f"S4={'SKIP(native-pdf)' if is_native_pdf else ('LLM' if is_ocr else 'SKIP')} "
            f"S5=Store"
        ),
    )

    if "torch" in sys.modules:
        import torch
        if torch.cuda.is_available():
            torch.cuda.empty_cache()

    return {
        "success":     True,
        "page_count":  page_count,
        "chunk_count": chunk_count,
        "doc_type":    doc_type,
        "file_type":   file_type,
        "native_pdf":  is_native_pdf,
        "pipeline":    (
            "native-pdf+normalize+llm+pgvector"
            if is_native_pdf
            else "docling+surya+normalize+llm+pgvector"
        ),
    }
