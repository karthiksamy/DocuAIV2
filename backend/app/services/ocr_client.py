"""
HTTP client for the OCR / document-extraction microservices.

Each service exposes:
  GET  /health        → {"status": "ok", "service": "<name>"}
  POST /ocr           → {"text": str, "blocks": [...]}   (image services)
  POST /extract       → {"markdown": str, "content": ...} (PDF services)
  POST /convert       → {"output": str}                   (pandoc)

The active engine is read from settings (admin-configurable). If a service URL
is not configured, the call falls back gracefully.
"""

import os
import logging
from typing import Any

import httpx

logger = logging.getLogger(__name__)

# Timeout for per-page OCR (image → text, GPU inference)
_TIMEOUT = httpx.Timeout(connect=5.0, read=120.0, write=30.0, pool=5.0)

# Timeout for whole-document extraction (Docling/MinerU process full multi-page PDFs)
# A 79-page scanned PDF with OCR can take 3-5 minutes on first run.
_EXTRACT_TIMEOUT = httpx.Timeout(connect=5.0, read=600.0, write=60.0, pool=5.0)

_SERVICE_URLS: dict[str, str] = {
    "easyocr":   os.getenv("EASYOCR_SERVICE_URL", ""),
    "tesseract": os.getenv("TESSERACT_SERVICE_URL", ""),
    "surya":     os.getenv("SURYA_SERVICE_URL", ""),
    "doctr":     os.getenv("DOCTR_SERVICE_URL", ""),
    "mineru":    os.getenv("MINERU_SERVICE_URL", ""),
    "docling":   os.getenv("DOCLING_SERVICE_URL", ""),
    "pandoc":    os.getenv("PANDOC_SERVICE_URL", ""),
}


def _url(service: str, path: str) -> str | None:
    base = _SERVICE_URLS.get(service, "").rstrip("/")
    return f"{base}{path}" if base else None


async def ocr_image(engine: str, image_bytes: bytes, filename: str = "image.jpg") -> dict[str, Any]:
    """
    Send an image to the named OCR engine service and return the result.
    engine: "easyocr" | "tesseract" | "surya" | "doctr"
    """
    url = _url(engine, "/ocr")
    if not url:
        raise RuntimeError(f"OCR service '{engine}' is not configured (no URL set).")
    async with httpx.AsyncClient(timeout=_TIMEOUT) as client:
        resp = await client.post(url, files={"file": (filename, image_bytes, "image/jpeg")})
        if not resp.is_success:
            raise RuntimeError(f"{engine} OCR returned {resp.status_code}: {resp.text[:300]}")
        return resp.json()


async def extract_pdf(engine: str, pdf_bytes: bytes, filename: str = "document.pdf") -> dict[str, Any]:
    """
    Send a PDF to mineru or docling for structured extraction.
    engine: "mineru" | "docling"
    """
    url = _url(engine, "/extract")
    if not url:
        raise RuntimeError(f"Extraction service '{engine}' is not configured.")
    async with httpx.AsyncClient(timeout=_EXTRACT_TIMEOUT) as client:
        resp = await client.post(url, files={"file": (filename, pdf_bytes, "application/pdf")})
        resp.raise_for_status()
        return resp.json()


async def pandoc_convert(content: str, from_format: str = "markdown", to_format: str = "html") -> str:
    """Convert document content via the pandoc service."""
    url = _url("pandoc", "/convert")
    if not url:
        raise RuntimeError("Pandoc service is not configured.")
    async with httpx.AsyncClient(timeout=_TIMEOUT) as client:
        resp = await client.post(url, json={"content": content, "from_format": from_format, "to_format": to_format})
        resp.raise_for_status()
        return resp.json()["output"]


async def health_check(service: str) -> bool:
    """Return True if the named service is reachable and healthy."""
    url = _url(service, "/health")
    if not url:
        return False
    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(3.0)) as client:
            resp = await client.get(url)
            return resp.status_code == 200
    except Exception:
        return False


async def health_all() -> dict[str, bool]:
    """Check all configured services at once."""
    import asyncio
    results = await asyncio.gather(
        *[health_check(s) for s in _SERVICE_URLS],
        return_exceptions=True,
    )
    return {
        svc: (r is True)
        for svc, r in zip(_SERVICE_URLS, results)
    }
