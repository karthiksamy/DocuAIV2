"""
DocuAI — Export API
POST /api/export/generate  →  generate document from AI content + download
POST /api/export/preview   →  detect format from user prompt
"""
import re
from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import Response
from pydantic import BaseModel
from typing import Optional

from app.core.security import get_current_user
from app.models.user import User
from app.services.doc_generator import generate_document, EXPORT_FORMATS

router = APIRouter()


class GenerateRequest(BaseModel):
    content: str              # Markdown content from AI
    format: str               # docx | pptx | xlsx | pdf
    title: Optional[str] = "Document"


class DetectFormatRequest(BaseModel):
    prompt: str               # User's raw message


FORMAT_KEYWORDS = {
    "pptx":  ["ppt", "pptx", "powerpoint", "presentation", "slides", "slide deck"],
    "docx":  ["word", "docx", "doc", "document", "report", "letter", "memo"],
    "xlsx":  ["excel", "xlsx", "spreadsheet", "sheet", "table", "xls", "csv export"],
    "pdf":   ["pdf", "portable", "printable"],
}


def detect_format_from_prompt(prompt: str) -> Optional[str]:
    """Detect requested export format from natural language prompt."""
    prompt_lower = prompt.lower()
    for fmt, keywords in FORMAT_KEYWORDS.items():
        if any(kw in prompt_lower for kw in keywords):
            return fmt
    return None


def detect_export_intent(prompt: str) -> bool:
    """Detect if user wants to export/create/generate a document."""
    intent_words = [
        "create", "generate", "make", "prepare", "export", "download",
        "save as", "convert", "produce", "write", "build", "draft",
    ]
    prompt_lower = prompt.lower()
    has_intent  = any(w in prompt_lower for w in intent_words)
    has_format  = detect_format_from_prompt(prompt) is not None
    return has_intent and has_format


@router.get("/formats")
async def list_formats(current_user: User = Depends(get_current_user)):
    """List all supported export formats."""
    return {
        "formats": [
            {"key": k, "label": v["label"], "ext": v["ext"], "mime": v["mime"]}
            for k, v in EXPORT_FORMATS.items()
        ]
    }


@router.post("/detect")
async def detect_format(
    req: DetectFormatRequest,
    current_user: User = Depends(get_current_user),
):
    """Detect export format and intent from user message."""
    fmt    = detect_format_from_prompt(req.prompt)
    intent = detect_export_intent(req.prompt)
    return {
        "format":  fmt,
        "intent":  intent,
        "label":   EXPORT_FORMATS[fmt]["label"] if fmt else None,
    }


@router.post("/generate")
async def generate_export(
    req: GenerateRequest,
    current_user: User = Depends(get_current_user),
):
    """
    Generate a document from markdown content and return it as a file download.
    """
    if not req.content or len(req.content.strip()) < 10:
        raise HTTPException(400, "Content is too short to generate a document")

    if req.format.lower() not in EXPORT_FORMATS:
        raise HTTPException(400, f"Unsupported format '{req.format}'. "
                                  f"Choose from: {', '.join(EXPORT_FORMATS)}")

    try:
        file_bytes, mime_type, filename = generate_document(
            content=req.content,
            fmt=req.format,
            title=req.title or "Document",
        )
    except Exception as e:
        raise HTTPException(500, f"Document generation failed: {str(e)}")

    return Response(
        content=file_bytes,
        media_type=mime_type,
        headers={
            "Content-Disposition": f'attachment; filename="{filename}"',
            "Content-Length": str(len(file_bytes)),
            "X-Filename": filename,
        },
    )
