"""
Letterhead DOCX generator for LetterAssist.

Produces a government-style official letter with:
  - Three-logo header row (left / centre / right)
  - Bilingual organisation name + address block
  - Horizontal rule separating letterhead from body
  - Letter body rendered as plain paragraphs
"""
from __future__ import annotations

import re
from io import BytesIO
from pathlib import Path
from typing import Optional


# ── content cleaner ───────────────────────────────────────────────────────────

_WRAPPER_RE = re.compile(
    r"^===\s*(DRAFT DOCUMENT.*?|END OF DRAFT)\s*===\s*$", re.IGNORECASE
)
_NOTE_RE = re.compile(r"^Note\s*:", re.IGNORECASE)
_MD_HEADING_RE = re.compile(r"^#{1,6}\s+")
_MD_BOLD_RE = re.compile(r"\*\*(.+?)\*\*")
_MD_ITALIC_RE = re.compile(r"\*(.+?)\*")
_MD_BOLD_UNDER_RE = re.compile(r"__(.+?)__")
_MD_ITALIC_UNDER_RE = re.compile(r"_(.+?)_")
_MD_HR_RE = re.compile(r"^[-*_]{3,}\s*$")
_MD_BULLET_RE = re.compile(r"^[-*]\s+")
_MD_NUMBERED_RE = re.compile(r"^\d+\.\s+")


def _clean_content(text: str) -> str:
    """Strip LLM artefacts and convert markdown to plain readable text."""
    lines = text.splitlines()
    cleaned: list[str] = []
    skip_note_block = False

    for line in lines:
        # Drop === DRAFT DOCUMENT === / === END OF DRAFT === wrappers
        if _WRAPPER_RE.match(line.strip()):
            continue

        # Drop "Note: ..." trailing advisory paragraphs (and continuation lines)
        if _NOTE_RE.match(line.strip()):
            skip_note_block = True
        if skip_note_block:
            # A blank line after the note block ends it
            if line.strip() == "" and cleaned and cleaned[-1].strip() != "":
                skip_note_block = False
            continue

        # Markdown horizontal rule → keep as empty line (rule drawn by letterhead)
        if _MD_HR_RE.match(line.strip()):
            cleaned.append("")
            continue

        # Strip markdown heading markers (## Subject → Subject)
        line = _MD_HEADING_RE.sub("", line)

        # Convert markdown bullets (- / *) → unicode bullet • (preserve as list item)
        line = _MD_BULLET_RE.sub("• ", line)

        # Convert numbered list markers to plain numbered form (keep "1. text" as-is)
        # _MD_NUMBERED_RE matches "1. " etc — no change needed, already readable

        # Convert **bold** and __bold__ → plain text
        line = _MD_BOLD_RE.sub(r"\1", line)
        line = _MD_BOLD_UNDER_RE.sub(r"\1", line)

        # Convert *italic* and _italic_ → plain text
        line = _MD_ITALIC_RE.sub(r"\1", line)
        line = _MD_ITALIC_UNDER_RE.sub(r"\1", line)

        cleaned.append(line)

    # Trim leading/trailing blank lines
    result = "\n".join(cleaned).strip()
    return result


# ── helpers ───────────────────────────────────────────────────────────────────

def _remove_borders(tbl) -> None:
    """Remove all visible borders from a python-docx Table object."""
    from docx.oxml.ns import qn
    from docx.oxml import OxmlElement

    tbl_pr = tbl._tbl.find(qn("w:tblPr"))
    if tbl_pr is None:
        tbl_pr = OxmlElement("w:tblPr")
        tbl._tbl.insert(0, tbl_pr)
    tbl_borders = OxmlElement("w:tblBorders")
    for edge in ("top", "left", "bottom", "right", "insideH", "insideV"):
        el = OxmlElement(f"w:{edge}")
        el.set(qn("w:val"), "none")
        tbl_borders.append(el)
    tbl_pr.append(tbl_borders)


def _add_horizontal_rule(doc) -> None:
    """Add a paragraph whose bottom border acts as a full-width rule."""
    from docx.oxml.ns import qn
    from docx.oxml import OxmlElement
    from docx.shared import Pt

    p = doc.add_paragraph()
    p.paragraph_format.space_before = Pt(2)
    p.paragraph_format.space_after = Pt(4)
    pPr = p._p.get_or_add_pPr()
    pBdr = OxmlElement("w:pBdr")
    bottom = OxmlElement("w:bottom")
    bottom.set(qn("w:val"), "single")
    bottom.set(qn("w:sz"), "6")
    bottom.set(qn("w:space"), "1")
    bottom.set(qn("w:color"), "000000")
    pBdr.append(bottom)
    pPr.append(pBdr)


def _set_cell_margins(cell, top=0, bottom=0, left=100, right=100) -> None:
    from docx.oxml.ns import qn
    from docx.oxml import OxmlElement

    tc = cell._tc
    tcPr = tc.get_or_add_tcPr()
    tcMar = OxmlElement("w:tcMar")
    for side, val in (("top", top), ("bottom", bottom), ("left", left), ("right", right)):
        el = OxmlElement(f"w:{side}")
        el.set(qn("w:w"), str(val))
        el.set(qn("w:type"), "dxa")
        tcMar.append(el)
    tcPr.append(tcMar)


# ── main export ───────────────────────────────────────────────────────────────

def generate_letter_docx(
    content: str,
    logo_left: Optional[str] = None,
    logo_center: Optional[str] = None,
    logo_right: Optional[str] = None,
    org_header: Optional[str] = None,
    title: str = "Letter",
) -> bytes:
    """
    Generate a letterhead DOCX.

    Parameters
    ----------
    content     : Plain-text letter body produced by the LLM.
    logo_*      : Absolute file-system paths to logo images (PNG/JPG).
    org_header  : Multi-line bilingual organisation header text.
    title       : Used as the document title metadata.
    """
    from docx import Document
    from docx.shared import Pt, Inches, Cm, RGBColor
    from docx.enum.text import WD_ALIGN_PARAGRAPH

    doc = Document()

    # Page margins (A4 style)
    for section in doc.sections:
        section.page_width  = Cm(21)
        section.page_height = Cm(29.7)
        section.top_margin    = Cm(1.5)
        section.bottom_margin = Cm(2)
        section.left_margin   = Cm(2.54)
        section.right_margin  = Cm(2.54)

    doc.core_properties.title = title

    # Strip LLM artefacts and markdown from the content before rendering
    content = _clean_content(content)

    # ── Logo row ──────────────────────────────────────────────────────────────
    has_logos = any(
        p and Path(p).exists()
        for p in (logo_left, logo_center, logo_right)
    )
    if has_logos:
        logo_tbl = doc.add_table(rows=1, cols=3)
        _remove_borders(logo_tbl)
        aligns = [WD_ALIGN_PARAGRAPH.LEFT, WD_ALIGN_PARAGRAPH.CENTER, WD_ALIGN_PARAGRAPH.RIGHT]
        logo_paths = [logo_left, logo_center, logo_right]

        for col_idx, (cell, lpath, align) in enumerate(
            zip(logo_tbl.rows[0].cells, logo_paths, aligns)
        ):
            _set_cell_margins(cell)
            para = cell.paragraphs[0]
            para.alignment = align
            if lpath and Path(lpath).exists():
                run = para.add_run()
                run.add_picture(lpath, height=Cm(1.6))

        doc.add_paragraph()  # small gap after logos

    # ── Organisation header ───────────────────────────────────────────────────
    if org_header:
        for line in org_header.splitlines():
            line = line.strip()
            if not line:
                continue
            p = doc.add_paragraph(line)
            p.alignment = WD_ALIGN_PARAGRAPH.CENTER
            p.paragraph_format.space_before = Pt(0)
            p.paragraph_format.space_after  = Pt(1)
            for run in p.runs:
                run.font.size = Pt(9)
                run.font.name = "Times New Roman"

    # ── Separator rule ────────────────────────────────────────────────────────
    _add_horizontal_rule(doc)

    # ── Letter body ───────────────────────────────────────────────────────────
    _render_letter_body(doc, content)

    buf = BytesIO()
    doc.save(buf)
    return buf.getvalue()


# ── letter body renderer ──────────────────────────────────────────────────────

_RIGHT_LABEL_RE = re.compile(
    r"^(File\s*No[.:]*.*|By\s+Email.*|दिनांक.*|Date[.:]*.*|Copy\s+to[.:]*)",
    re.IGNORECASE,
)
_SUBJECT_RE    = re.compile(r"^(Subject|विषय)\s*[:\-]", re.IGNORECASE)
_SIGNATURE_RE  = re.compile(r"^\(.*\)$")
_BULLET_RE     = re.compile(r"^(•\s+|•\s+)")
_NUMBERED_RE   = re.compile(r"^\d+[\.\)]\s+")


def _apply_font(run, size_pt: float = 11, bold: bool = False) -> None:
    from docx.shared import Pt
    run.font.name = "Times New Roman"
    run.font.size = Pt(size_pt)
    run.bold = bold


def _render_letter_body(doc, text: str) -> None:
    from docx.shared import Pt, Inches
    from docx.enum.text import WD_ALIGN_PARAGRAPH

    lines = text.splitlines()
    i = 0
    while i < len(lines):
        raw = lines[i]
        stripped = raw.strip()
        i += 1

        if not stripped:
            doc.add_paragraph()
            continue

        # Subject line → bold
        if _SUBJECT_RE.match(stripped):
            p = doc.add_paragraph()
            _apply_font(p.add_run(stripped), bold=True)
            p.paragraph_format.space_after = Pt(6)
            continue

        # Signature block (bracketed name or right-aligned signature lines)
        if _SIGNATURE_RE.match(stripped) or raw.startswith("                "):
            p = doc.add_paragraph(stripped)
            p.alignment = WD_ALIGN_PARAGRAPH.RIGHT
            for run in p.runs:
                _apply_font(run, bold=bool(_SIGNATURE_RE.match(stripped)))
            continue

        # File No / date / copy-to header lines
        if _RIGHT_LABEL_RE.match(stripped):
            p = doc.add_paragraph(stripped)
            for run in p.runs:
                _apply_font(run)
            continue

        # Bullet point lines (• item)
        if _BULLET_RE.match(stripped):
            item_text = _BULLET_RE.sub("", stripped)
            p = doc.add_paragraph(style="List Bullet")
            p.paragraph_format.left_indent  = Inches(0.4)
            p.paragraph_format.space_after  = Pt(2)
            _apply_font(p.add_run(item_text))
            continue

        # Numbered list lines (1. item  or  1) item)
        if _NUMBERED_RE.match(stripped):
            p = doc.add_paragraph(style="List Number")
            p.paragraph_format.left_indent  = Inches(0.4)
            p.paragraph_format.space_after  = Pt(2)
            _apply_font(p.add_run(stripped))
            continue

        # Normal body paragraph
        p = doc.add_paragraph(stripped)
        p.paragraph_format.space_after = Pt(4)
        if raw.startswith("    ") or raw.startswith("\t"):
            p.paragraph_format.left_indent = Inches(0.5)
        for run in p.runs:
            _apply_font(run)
