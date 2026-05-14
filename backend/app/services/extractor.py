"""
DocuAI — Universal Document Extractor
Supports: PDF, DOCX, DOC, TXT, MD, RTF, CSV, TSV, JSON, JSONL,
          XLSX, XLS, PPTX, PPT, HTML, XML, EPUB, EML, MSG, images (OCR)
"""
import os
import io
import json
import csv
import subprocess
import tempfile
import chardet
from pathlib import Path
from typing import Optional
import structlog

logger = structlog.get_logger()

# ── MIME / extension map ──────────────────────────────────────────────────────
SUPPORTED_EXTENSIONS = {
    # Documents
    ".pdf":   "pdf",
    ".docx":  "docx",
    ".doc":   "doc",
    ".rtf":   "rtf",
    ".odt":   "odt",
    # Text
    ".txt":   "text",
    ".md":    "text",
    ".rst":   "text",
    ".log":   "text",
    # Data
    ".csv":   "csv",
    ".tsv":   "csv",
    ".json":  "json",
    ".jsonl": "json",
    # Spreadsheets
    ".xlsx":  "excel",
    ".xls":   "excel",
    ".ods":   "excel",
    # Presentations
    ".pptx":  "pptx",
    ".ppt":   "ppt",
    # Web / markup
    ".html":  "html",
    ".htm":   "html",
    ".xml":   "xml",
    # eBook
    ".epub":  "epub",
    # Email
    ".eml":   "eml",
    ".msg":   "msg",
    # Images (OCR)
    ".png":   "image",
    ".jpg":   "image",
    ".jpeg":  "image",
    ".tiff":  "image",
    ".bmp":   "image",
    ".webp":  "image",
}

ALLOWED_EXTENSIONS = set(SUPPORTED_EXTENSIONS.keys())


def get_file_type(filename: str) -> Optional[str]:
    ext = Path(filename).suffix.lower()
    return SUPPORTED_EXTENSIONS.get(ext)


def is_supported(filename: str) -> bool:
    return Path(filename).suffix.lower() in ALLOWED_EXTENSIONS

def _clean_text(text: str) -> str:
    """Clean OCR + extracted text to avoid embedding errors."""
    import re

    if not text:
        return ""

    # remove non-ascii garbage
    text = re.sub(r"[^\x00-\x7F]+", " ", text)

    # normalize whitespace
    text = re.sub(r"\s+", " ", text)

    # remove junk-heavy lines
    if len(text) < 20:
        return ""

    # filter noisy text
    symbol_ratio = sum(1 for c in text if not c.isalnum()) / max(len(text), 1)
    if symbol_ratio > 0.4:
        return ""

    return text.strip()
# ── Per-format extractors ─────────────────────────────────────────────────────

def _surya_ocr_pdf(path: str) -> str:
    """Call the Surya OCR microservice on each page of a PDF. Returns "" if unavailable."""
    import os, io
    import httpx

    surya_url = os.getenv("SURYA_SERVICE_URL", "").rstrip("/")
    if not surya_url:
        return ""

    try:
        from pdf2image import convert_from_path
        images = convert_from_path(path, dpi=200)
    except Exception as e:
        logger.warning("pdf2image failed for Surya OCR", error=str(e))
        return ""

    parts: list[str] = []
    with httpx.Client(timeout=httpx.Timeout(connect=5.0, read=120.0, write=30.0, pool=5.0)) as client:
        for i, img in enumerate(images):
            try:
                buf = io.BytesIO()
                img.save(buf, format="JPEG", quality=90)
                resp = client.post(
                    f"{surya_url}/ocr",
                    files={"file": (f"page_{i+1}.jpg", buf.getvalue(), "image/jpeg")},
                )
                if resp.is_success:
                    text = resp.json().get("text", "")
                    if text.strip():
                        parts.append(text.strip())
                else:
                    logger.warning("Surya OCR page error", page=i+1, status=resp.status_code)
            except Exception as e:
                logger.warning("Surya OCR page failed", page=i+1, error=str(e))

    return "\n\n".join(parts)


def _extract_pdf(path: str) -> str:
    """
    PDF extraction chain (best result wins):
    1. pypdf       — fast, great for searchable PDFs
    2. pdfplumber  — richer layout handling
    3. Surya OCR   — neural OCR microservice (scanned / image PDFs)
    4. pytesseract — local OCR fallback if Surya unavailable
    Returns the best text found; never raises.
    """
    import re

    best = ""

    # ── 1. pypdf ────────────────────────────────────────────
    try:
        import pypdf
        reader = pypdf.PdfReader(path)
        parts = []
        for page in reader.pages:
            t = page.extract_text() or ""
            if t.strip():
                parts.append(t)
        best = "\n\n".join(parts)
        if len(best.strip()) > 200:
            return best
    except Exception as e:
        logger.warning("pypdf extraction failed", error=str(e))

    # ── 2. pdfplumber ────────────────────────────────────────
    try:
        import pdfplumber
        parts = []
        with pdfplumber.open(path) as pdf:
            for page in pdf.pages:
                t = page.extract_text() or ""
                if t.strip():
                    parts.append(t)
        plumber_text = "\n\n".join(parts)
        if len(plumber_text.strip()) > len(best.strip()):
            best = plumber_text
        if len(best.strip()) > 200:
            return best
    except Exception as e:
        logger.warning("pdfplumber extraction failed", error=str(e))

    # ── 3. Surya OCR microservice (scanned / image PDFs) ────
    try:
        surya_text = _surya_ocr_pdf(path)
        if len(surya_text.strip()) > len(best.strip()):
            best = surya_text
        if len(best.strip()) > 50:
            return best
    except Exception as e:
        logger.warning("Surya OCR failed", error=str(e))

    # ── 4. pytesseract (local fallback) ─────────────────────
    try:
        import pytesseract
        from pdf2image import convert_from_path
        images = convert_from_path(path, dpi=200)
        text_parts = [pytesseract.image_to_string(img, config="--psm 3") for img in images]
        ocr_text = re.sub(r"\s+", " ", " ".join(text_parts)).strip()
        if len(ocr_text) > len(best.strip()):
            return ocr_text
    except Exception as e:
        logger.warning("pytesseract OCR fallback failed", error=str(e))

    return best


def _extract_docx(path: str) -> str:
    from docx import Document
    from docx.oxml.ns import qn

    doc = Document(path)
    parts = []

    # Body paragraphs
    for para in doc.paragraphs:
        if para.text.strip():
            prefix = ""
            if para.style.name.startswith("Heading"):
                level = para.style.name.split()[-1]
                prefix = "#" * int(level) + " " if level.isdigit() else "## "
            parts.append(prefix + para.text)

    # Tables
    for table in doc.tables:
        rows = []
        for row in table.rows:
            rows.append(" | ".join(cell.text.strip() for cell in row.cells))
        if rows:
            parts.append("\n".join(rows))

    # Headers / footers
    for section in doc.sections:
        for hdr in [section.header, section.footer]:
            if hdr:
                t = " ".join(p.text for p in hdr.paragraphs if p.text.strip())
                if t:
                    parts.append(t)

    return "\n\n".join(parts)


def _extract_doc_legacy(path: str) -> str:
    """Old .doc format via LibreOffice → temp docx, then extract."""
    try:
        with tempfile.TemporaryDirectory() as tmpdir:
            result = subprocess.run(
                ["libreoffice", "--headless", "--convert-to", "docx",
                 "--outdir", tmpdir, path],
                capture_output=True, timeout=60,
            )
            converted = Path(tmpdir) / (Path(path).stem + ".docx")
            if converted.exists():
                return _extract_docx(str(converted))
    except Exception:
        pass

    # antiword fallback
    try:
        result = subprocess.run(["antiword", path], capture_output=True, timeout=30)
        if result.returncode == 0:
            return result.stdout.decode("utf-8", errors="replace")
    except Exception:
        pass

    # catdoc fallback
    try:
        result = subprocess.run(["catdoc", path], capture_output=True, timeout=30)
        if result.returncode == 0:
            return result.stdout.decode("utf-8", errors="replace")
    except Exception as e:
        logger.error("DOC extraction failed", error=str(e))

    return ""


def _extract_odt(path: str) -> str:
    """ODT via LibreOffice conversion."""
    try:
        with tempfile.TemporaryDirectory() as tmpdir:
            subprocess.run(
                ["libreoffice", "--headless", "--convert-to", "docx",
                 "--outdir", tmpdir, path],
                capture_output=True, timeout=60,
            )
            converted = Path(tmpdir) / (Path(path).stem + ".docx")
            if converted.exists():
                return _extract_docx(str(converted))
    except Exception as e:
        logger.error("ODT extraction failed", error=str(e))
    return ""


def _extract_rtf(path: str) -> str:
    try:
        from striprtf.striprtf import rtf_to_text
        raw = _read_raw(path)
        return rtf_to_text(raw)
    except Exception as e:
        logger.error("RTF extraction failed", error=str(e))
        return ""


def _extract_text(path: str) -> str:
    """Plain text, markdown, RST, log files."""
    return _read_raw(path)


def _extract_csv(path: str) -> str:
    """CSV / TSV → readable table text."""
    raw = _read_raw(path)
    delimiter = "\t" if path.endswith(".tsv") else ","
    try:
        reader = csv.reader(io.StringIO(raw), delimiter=delimiter)
        rows = list(reader)
        if not rows:
            return ""
        headers = rows[0]
        parts = ["Columns: " + " | ".join(headers)]
        for row in rows[1:]:
            parts.append(" | ".join(row))
        return "\n".join(parts)
    except Exception:
        return raw  # fallback: return raw text


def _extract_json(path: str) -> str:
    """JSON / JSONL → pretty-printed text."""
    raw = _read_raw(path)
    if path.endswith(".jsonl"):
        parts = []
        for line in raw.splitlines():
            line = line.strip()
            if line:
                try:
                    parts.append(json.dumps(json.loads(line), indent=2, ensure_ascii=False))
                except Exception:
                    parts.append(line)
        return "\n\n".join(parts)
    try:
        return json.dumps(json.loads(raw), indent=2, ensure_ascii=False)
    except Exception:
        return raw


def _extract_excel(path: str) -> str:
    """XLSX / XLS / ODS — all sheets."""
    import openpyxl
    parts = []
    try:
        wb = openpyxl.load_workbook(path, read_only=True, data_only=True)
        for sheet_name in wb.sheetnames:
            ws = wb[sheet_name]
            rows = []
            for row in ws.iter_rows(values_only=True):
                cells = [str(c) if c is not None else "" for c in row]
                if any(c.strip() for c in cells):
                    rows.append(" | ".join(cells))
            if rows:
                parts.append(f"=== Sheet: {sheet_name} ===\n" + "\n".join(rows))
        wb.close()
        return "\n\n".join(parts)
    except Exception:
        pass

    # xlrd fallback for old .xls
    try:
        import xlrd
        wb = xlrd.open_workbook(path)
        for sheet in wb.sheets():
            rows = []
            for r in range(sheet.nrows):
                row = [str(sheet.cell_value(r, c)) for c in range(sheet.ncols)]
                if any(v.strip() for v in row):
                    rows.append(" | ".join(row))
            if rows:
                parts.append(f"=== Sheet: {sheet.name} ===\n" + "\n".join(rows))
        return "\n\n".join(parts)
    except Exception as e:
        logger.error("Excel extraction failed", error=str(e))
        return ""


def _extract_pptx(path: str) -> str:
    """PowerPoint PPTX — all slides."""
    from pptx import Presentation
    prs = Presentation(path)
    parts = []
    for i, slide in enumerate(prs.slides, 1):
        slide_parts = [f"=== Slide {i} ==="]
        for shape in slide.shapes:
            if shape.has_text_frame:
                for para in shape.text_frame.paragraphs:
                    t = para.text.strip()
                    if t:
                        slide_parts.append(t)
            # Tables in slides
            if shape.has_table:
                for row in shape.table.rows:
                    slide_parts.append(" | ".join(c.text.strip() for c in row.cells))
        if len(slide_parts) > 1:
            parts.append("\n".join(slide_parts))
    return "\n\n".join(parts)


def _extract_ppt_legacy(path: str) -> str:
    """Old .ppt via LibreOffice → pptx."""
    try:
        with tempfile.TemporaryDirectory() as tmpdir:
            subprocess.run(
                ["libreoffice", "--headless", "--convert-to", "pptx",
                 "--outdir", tmpdir, path],
                capture_output=True, timeout=60,
            )
            converted = Path(tmpdir) / (Path(path).stem + ".pptx")
            if converted.exists():
                return _extract_pptx(str(converted))
    except Exception as e:
        logger.error("PPT extraction failed", error=str(e))
    return ""


def _extract_html(path: str) -> str:
    from bs4 import BeautifulSoup
    raw = _read_raw(path)
    soup = BeautifulSoup(raw, "lxml")
    # Remove scripts, styles, nav
    for tag in soup(["script", "style", "nav", "footer", "header", "aside"]):
        tag.decompose()
    return soup.get_text(separator="\n", strip=True)


def _extract_xml(path: str) -> str:
    from bs4 import BeautifulSoup
    raw = _read_raw(path)
    try:
        soup = BeautifulSoup(raw, "lxml-xml")
        return soup.get_text(separator="\n", strip=True)
    except Exception:
        return raw


def _extract_epub(path: str) -> str:
    try:
        import ebooklib
        from ebooklib import epub
        from bs4 import BeautifulSoup
        book = epub.read_epub(path)
        parts = []
        for item in book.get_items_of_type(ebooklib.ITEM_DOCUMENT):
            soup = BeautifulSoup(item.get_content(), "lxml")
            text = soup.get_text(separator="\n", strip=True)
            if text:
                parts.append(text)
        return "\n\n".join(parts)
    except Exception as e:
        logger.error("EPUB extraction failed", error=str(e))
        return ""


def _extract_eml(path: str) -> str:
    import email
    from email import policy as email_policy
    raw_bytes = Path(path).read_bytes()
    msg = email.message_from_bytes(raw_bytes, policy=email_policy.default)
    parts = []
    parts.append(f"From: {msg.get('From', '')}")
    parts.append(f"To: {msg.get('To', '')}")
    parts.append(f"Subject: {msg.get('Subject', '')}")
    parts.append(f"Date: {msg.get('Date', '')}")
    parts.append("")
    if msg.is_multipart():
        for part in msg.walk():
            ct = part.get_content_type()
            if ct == "text/plain":
                parts.append(part.get_content())
            elif ct == "text/html":
                from bs4 import BeautifulSoup
                parts.append(BeautifulSoup(part.get_content(), "lxml").get_text("\n", strip=True))
    else:
        parts.append(msg.get_content())
    return "\n".join(parts)


def _extract_msg(path: str) -> str:
    try:
        import extract_msg
        msg = extract_msg.Message(path)
        parts = [
            f"From: {msg.sender}",
            f"To: {msg.to}",
            f"Subject: {msg.subject}",
            f"Date: {msg.date}",
            "",
            msg.body or "",
        ]
        return "\n".join(parts)
    except Exception as e:
        logger.error("MSG extraction failed", error=str(e))
        return ""


def _extract_image_ocr(path: str) -> str:
    """OCR for standalone image files using pytesseract."""
    try:
        import pytesseract
        from PIL import Image

        img = Image.open(path).convert("RGB")
        text = pytesseract.image_to_string(img, config="--psm 3")
        return _clean_text(text)

    except Exception as e:
        logger.error("Image OCR failed", error=str(e))
        return ""


# ── Helpers ───────────────────────────────────────────────────────────────────

def _read_raw(path: str) -> str:
    """Read file bytes and decode with chardet for unknown encodings."""
    raw_bytes = Path(path).read_bytes()
    detected = chardet.detect(raw_bytes)
    encoding = detected.get("encoding") or "utf-8"
    try:
        return raw_bytes.decode(encoding, errors="replace")
    except Exception:
        return raw_bytes.decode("utf-8", errors="replace")


# ── Main entry point ──────────────────────────────────────────────────────────

def extract_text(file_path: str, filename: str) -> tuple[str, int, str]:
    """
    Extract text from any supported file format.

    Returns:
        (text, page_count, detected_file_type)
    """
    ext = Path(filename).suffix.lower()
    file_type = SUPPORTED_EXTENSIONS.get(ext, "unknown")

    logger.info("Extracting text", filename=filename, type=file_type)

    try:
        if file_type == "pdf":
            text = _extract_pdf(file_path)
            # Estimate page count
            try:
                from pypdf import PdfReader
                page_count = len(PdfReader(file_path).pages)
            except Exception:
                page_count = max(1, len(text) // 3000)
            return text, page_count, file_type

        elif file_type == "docx":
            text = _extract_docx(file_path)

        elif file_type == "doc":
            text = _extract_doc_legacy(file_path)

        elif file_type == "odt":
            text = _extract_odt(file_path)

        elif file_type == "rtf":
            text = _extract_rtf(file_path)

        elif file_type == "text":
            text = _extract_text(file_path)

        elif file_type == "csv":
            text = _extract_csv(file_path)

        elif file_type == "json":
            text = _extract_json(file_path)

        elif file_type == "excel":
            text = _extract_excel(file_path)

        elif file_type == "pptx":
            text = _extract_pptx(file_path)

        elif file_type == "ppt":
            text = _extract_ppt_legacy(file_path)

        elif file_type == "html":
            text = _extract_html(file_path)

        elif file_type == "xml":
            text = _extract_xml(file_path)

        elif file_type == "epub":
            text = _extract_epub(file_path)

        elif file_type == "eml":
            text = _extract_eml(file_path)

        elif file_type == "msg":
            text = _extract_msg(file_path)

        elif file_type == "image":
            text = _extract_image_ocr(file_path)

        else:
            logger.warning("Unsupported file type", filename=filename, ext=ext)
            text = ""

        # Estimate pages for non-PDF formats
        page_count = max(1, len(text) // 3000)
        return text, page_count, file_type

    except Exception as e:
        logger.error("Extraction failed", filename=filename, error=str(e))
        return "", 0, file_type
