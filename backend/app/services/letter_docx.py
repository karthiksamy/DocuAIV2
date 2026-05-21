"""
Letterhead DOCX generator for LetterAssist.

Produces a government-style official letter on A4 with:
  - Three-logo header row (left / centre / right)
  - Bilingual organisation name + address block
  - Horizontal rule separating letterhead from body
  - Two-column File No / By Email / Date header row
  - Properly indented "To," address block
  - Bold Subject / Reference lines
  - Salutation and justified body paragraphs
  - Right-aligned signature block
  - Copy-to footer
"""
from __future__ import annotations

import re
from io import BytesIO
from pathlib import Path
from typing import Optional


# ── Content cleaner ───────────────────────────────────────────────────────────

_WRAPPER_RE      = re.compile(r"^===\s*(DRAFT DOCUMENT.*?|END OF DRAFT)\s*===\s*$", re.IGNORECASE)
_NOTE_RE         = re.compile(r"^Note\s*:", re.IGNORECASE)
_PLACEHOLDER_ONLY_RE = re.compile(r"^\[TO BE FILLED[^\]]*\]\s*$", re.IGNORECASE)
# Detects unfilled body-content placeholder — replace with user-visible notice
_BODY_PLACEHOLDER_RE = re.compile(
    r"^\[(?:LETTER[_\s]?BODY[_\s]?CONTENT|BODY|CONTENT)\]\s*$", re.IGNORECASE
)
_MD_HEADING_RE   = re.compile(r"^#{1,6}\s+")
_MD_BOLD_RE      = re.compile(r"\*\*(.+?)\*\*")
_MD_ITALIC_RE    = re.compile(r"\*(.+?)\*")
_MD_BOLD_UNDER_RE  = re.compile(r"__(.+?)__")
_MD_ITALIC_UNDER_RE = re.compile(r"_(.+?)_")
_MD_HR_RE        = re.compile(r"^[-*_]{3,}\s*$")
_MD_BULLET_RE    = re.compile(r"^[-*]\s+")
_MD_NUMBERED_RE  = re.compile(r"^\d+\.\s+")


def _clean_content(text: str) -> str:
    """Strip LLM artefacts and convert markdown to plain readable text."""
    lines = text.splitlines()
    cleaned: list[str] = []
    skip_note_block = False

    for line in lines:
        if _WRAPPER_RE.match(line.strip()):
            continue
        if _NOTE_RE.match(line.strip()):
            skip_note_block = True
        if skip_note_block:
            if line.strip() == "" and cleaned and cleaned[-1].strip() != "":
                skip_note_block = False
            continue
        if _MD_HR_RE.match(line.strip()):
            cleaned.append("")
            continue
        line = _MD_HEADING_RE.sub("", line)
        line = _MD_BULLET_RE.sub("• ", line)
        line = _MD_BOLD_RE.sub(r"\1", line)
        line = _MD_BOLD_UNDER_RE.sub(r"\1", line)
        line = _MD_ITALIC_RE.sub(r"\1", line)
        line = _MD_ITALIC_UNDER_RE.sub(r"\1", line)
        cleaned.append(line)

    return "\n".join(cleaned).strip()


# ── Line-type patterns ────────────────────────────────────────────────────────

_FILE_NO_RE      = re.compile(r"^File\s*No", re.IGNORECASE)
_TO_BLOCK_RE     = re.compile(r"^To\s*[,.]?\s*$", re.IGNORECASE)
_SUBJECT_RE      = re.compile(r"^(Subject|विषय)\s*[:\-]", re.IGNORECASE)
_REF_RE          = re.compile(r"^Ref(?:erence)?\s*[:\-]", re.IGNORECASE)
_SALUTATION_RE   = re.compile(r"^(Sir\b|Madam\b|Dear\b|Respected\b)", re.IGNORECASE)
_COPY_TO_RE      = re.compile(r"^Copy\s+to\s*[:\-]?", re.IGNORECASE)
_SIGN_BRACKET_RE = re.compile(r"^\s*\(.*\)\s*$")
_BULLET_RE       = re.compile(r"^(•\s+)")
_NUMBERED_RE     = re.compile(r"^\d+[\.\)]\s+")

# Number of leading whitespace chars that marks a signature/right-block line
_SIG_THRESHOLD = 14


# ── Low-level helpers ─────────────────────────────────────────────────────────

def _leading_ws(raw: str) -> int:
    return len(raw) - len(raw.lstrip())


def _split_two_col(raw: str) -> tuple[str, str] | None:
    """
    Detect 'left content          right content' (8+ spaces or 2+ tabs between them).
    Returns (left, right) or None.
    """
    parts = re.split(r"\t{2,}|\s{8,}", raw.strip(), maxsplit=1)
    if len(parts) == 2 and parts[0].strip() and parts[1].strip():
        return parts[0].strip(), parts[1].strip()
    return None


def _remove_borders(tbl) -> None:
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


def _set_tbl_full_width(tbl) -> None:
    from docx.oxml.ns import qn
    from docx.oxml import OxmlElement

    tbl_pr = tbl._tbl.find(qn("w:tblPr"))
    if tbl_pr is None:
        tbl_pr = OxmlElement("w:tblPr")
        tbl._tbl.insert(0, tbl_pr)
    tblW = OxmlElement("w:tblW")
    tblW.set(qn("w:w"), "5000")
    tblW.set(qn("w:type"), "pct")
    tbl_pr.append(tblW)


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


def _add_horizontal_rule(doc) -> None:
    from docx.oxml.ns import qn
    from docx.oxml import OxmlElement
    from docx.shared import Pt

    p = doc.add_paragraph()
    p.paragraph_format.space_before = Pt(2)
    p.paragraph_format.space_after  = Pt(4)
    pPr = p._p.get_or_add_pPr()
    pBdr = OxmlElement("w:pBdr")
    bottom = OxmlElement("w:bottom")
    bottom.set(qn("w:val"), "single")
    bottom.set(qn("w:sz"), "6")
    bottom.set(qn("w:space"), "1")
    bottom.set(qn("w:color"), "000000")
    pBdr.append(bottom)
    pPr.append(pBdr)


def _apply_font(run, size_pt: float = 11, bold: bool = False) -> None:
    from docx.shared import Pt
    run.font.name = "Times New Roman"
    run.font.size = Pt(size_pt)
    run.bold = bold


def _add_para(
    doc,
    text_val: str = "",
    align=None,
    bold: bool = False,
    size_pt: float = 11,
    left_indent=None,
    first_indent=None,
    space_before: float = 0,
    space_after: float = 4,
    justify: bool = False,
):
    from docx.shared import Pt, Inches
    from docx.enum.text import WD_ALIGN_PARAGRAPH

    if align is None:
        align = WD_ALIGN_PARAGRAPH.JUSTIFY if justify else WD_ALIGN_PARAGRAPH.LEFT

    p = doc.add_paragraph()
    p.alignment = align
    p.paragraph_format.space_before = Pt(space_before)
    p.paragraph_format.space_after  = Pt(space_after)
    if left_indent is not None:
        p.paragraph_format.left_indent = Inches(left_indent)
    if first_indent is not None:
        p.paragraph_format.first_line_indent = Inches(first_indent)
    if text_val:
        run = p.add_run(text_val)
        _apply_font(run, size_pt=size_pt, bold=bold)
    return p


# ── Header section (File No / By Email / Date) ────────────────────────────────

def _render_header_table(doc, header_lines: list[str]) -> None:
    """
    Render the pre-'To,' header as a two-column borderless table.
    Left column: File No, etc.   Right column: By Email/Post and Date.
    """
    from docx.shared import Pt
    from docx.enum.text import WD_ALIGN_PARAGRAPH

    rows: list[tuple[str, str]] = []
    for raw in header_lines:
        stripped = raw.strip()
        if not stripped:
            continue
        col = _split_two_col(raw)
        if col:
            rows.append(col)
        elif _leading_ws(raw) >= _SIG_THRESHOLD:
            rows.append(("", stripped))
        else:
            rows.append((stripped, ""))

    if not rows:
        return

    tbl = doc.add_table(rows=len(rows), cols=2)
    _remove_borders(tbl)
    _set_tbl_full_width(tbl)

    for r_idx, (left_text, right_text) in enumerate(rows):
        cells = tbl.rows[r_idx].cells
        _set_cell_margins(cells[0], left=0, right=50, top=0, bottom=0)
        _set_cell_margins(cells[1], left=50, right=0, top=0, bottom=0)

        lp = cells[0].paragraphs[0]
        lp.alignment = WD_ALIGN_PARAGRAPH.LEFT
        lp.paragraph_format.space_before = Pt(0)
        lp.paragraph_format.space_after  = Pt(3)
        if left_text:
            _apply_font(lp.add_run(left_text))

        rp = cells[1].paragraphs[0]
        rp.alignment = WD_ALIGN_PARAGRAPH.RIGHT
        rp.paragraph_format.space_before = Pt(0)
        rp.paragraph_format.space_after  = Pt(3)
        if right_text:
            _apply_font(rp.add_run(right_text))

    # Small gap after header row
    gap = doc.add_paragraph()
    gap.paragraph_format.space_after = Pt(2)


# ── Main letter body renderer ─────────────────────────────────────────────────

def _render_letter_body(doc, text: str) -> None:
    from docx.shared import Pt, Inches
    from docx.enum.text import WD_ALIGN_PARAGRAPH

    lines = text.splitlines()

    # ── Split into header block (before "To,") and rest ──────────────────────
    header_lines: list[str] = []
    body_start = 0
    found_to = False

    for idx, line in enumerate(lines):
        if _TO_BLOCK_RE.match(line.strip()):
            body_start = idx
            found_to = True
            break
        header_lines.append(line)

    # Only render header separately when we also found "To," — otherwise run
    # everything through the body state machine so nothing is double-rendered.
    if found_to and header_lines:
        has_file_no = any(_FILE_NO_RE.match(l.strip()) for l in header_lines[:6] if l.strip())
        if has_file_no:
            _render_header_table(doc, header_lines)
        else:
            for raw in header_lines:
                stripped = raw.strip()
                if not stripped:
                    doc.add_paragraph()
                    continue
                _add_para(doc, stripped, space_after=4)

    if not found_to:
        body_start = 0  # No "To," — run all lines through the state machine below

    # ── State machine for the body ────────────────────────────────────────────
    in_to_block  = False
    seen_subject = False
    in_body      = False
    in_signature = False
    in_copy_to   = False

    i = body_start
    while i < len(lines):
        raw      = lines[i]
        stripped = raw.strip()
        i       += 1

        # ── Blank line ────────────────────────────────────────────────────────
        if not stripped:
            if in_to_block:
                continue         # suppress blanks inside address block
            if not in_signature:
                doc.add_paragraph()
            continue

        # ── Drop bare [TO BE FILLED] placeholder lines ────────────────────────
        if _PLACEHOLDER_ONLY_RE.match(stripped):
            continue

        # ── Drop bare [LETTER_BODY_CONTENT] placeholder lines ────────────────
        # The LLM sometimes echoes the placeholder before writing the body — skip
        # it so only the real paragraphs appear. If the body was truly not generated
        # the section will simply be blank (no false warning injected).
        if _BODY_PLACEHOLDER_RE.match(stripped):
            continue

        ws = _leading_ws(raw)

        # ── Copy to (wins over everything) ────────────────────────────────────
        if _COPY_TO_RE.match(stripped):
            in_signature = False
            in_copy_to   = True
            _add_para(doc, stripped, bold=True, space_before=10, space_after=4)
            continue

        if in_copy_to:
            _add_para(doc, stripped, left_indent=0.4, space_after=2)
            continue

        # ── Signature block (heavily indented lines after body starts) ────────
        if in_body and not in_signature and ws >= _SIG_THRESHOLD:
            in_signature = True

        if in_signature:
            is_bold = bool(_SIGN_BRACKET_RE.match(raw))
            _add_para(
                doc, stripped,
                align=WD_ALIGN_PARAGRAPH.RIGHT,
                bold=is_bold,
                space_after=3,
            )
            continue

        # ── "To," line ────────────────────────────────────────────────────────
        if _TO_BLOCK_RE.match(stripped):
            in_to_block = True
            _add_para(doc, "To,", space_before=4, space_after=0)
            continue

        # ── Address lines inside "To," block ─────────────────────────────────
        if in_to_block and not _SUBJECT_RE.match(stripped) \
                       and not _REF_RE.match(stripped) \
                       and not _SALUTATION_RE.match(stripped):
            _add_para(doc, stripped, left_indent=0.4, space_after=0)
            continue

        # ── Subject line ──────────────────────────────────────────────────────
        if _SUBJECT_RE.match(stripped):
            in_to_block  = False
            seen_subject = True
            _add_para(doc, stripped, bold=True, space_before=8, space_after=4)
            continue

        # ── Reference line ────────────────────────────────────────────────────
        if _REF_RE.match(stripped):
            in_to_block = False
            _add_para(doc, stripped, space_after=4)
            continue

        # ── Salutation (Sir / Madam / Dear …) ────────────────────────────────
        if _SALUTATION_RE.match(stripped):
            in_to_block = False
            in_body     = True
            _add_para(doc, stripped, space_before=6, space_after=8)
            continue

        # ── Bullet point ──────────────────────────────────────────────────────
        if _BULLET_RE.match(stripped):
            in_body   = True
            item_text = _BULLET_RE.sub("", stripped)
            p = doc.add_paragraph(style="List Bullet")
            p.paragraph_format.left_indent = Inches(0.4)
            p.paragraph_format.space_after = Pt(2)
            _apply_font(p.add_run(item_text))
            continue

        # ── Numbered list ─────────────────────────────────────────────────────
        if _NUMBERED_RE.match(stripped):
            in_body = True
            p = doc.add_paragraph(style="List Number")
            p.paragraph_format.left_indent = Inches(0.4)
            p.paragraph_format.space_after = Pt(2)
            _apply_font(p.add_run(stripped))
            continue

        # ── Normal body paragraph ─────────────────────────────────────────────
        in_body = True
        p = doc.add_paragraph()
        p.alignment = WD_ALIGN_PARAGRAPH.JUSTIFY
        p.paragraph_format.space_after = Pt(6)
        # Indent first line if source had leading whitespace (tab-indented body)
        if ws >= 4:
            p.paragraph_format.first_line_indent = Inches(0.3)
        _apply_font(p.add_run(stripped))


# ── Public API ────────────────────────────────────────────────────────────────

def generate_letter_docx(
    content: str,
    logo_left: Optional[str] = None,
    logo_center: Optional[str] = None,
    logo_right: Optional[str] = None,
    org_header: Optional[str] = None,
    title: str = "Letter",
) -> bytes:
    """
    Generate a letterhead DOCX (A4).

    Parameters
    ----------
    content     : Plain-text / lightly-marked-up letter body from the LLM.
    logo_*      : Absolute paths to logo images (PNG/JPG). None = skip.
    org_header  : Multi-line bilingual organisation header text.
    title       : Document title metadata.
    """
    from docx import Document
    from docx.shared import Pt, Cm
    from docx.enum.text import WD_ALIGN_PARAGRAPH

    doc = Document()

    # ── A4 page setup ─────────────────────────────────────────────────────────
    for section in doc.sections:
        section.page_width    = Cm(21)
        section.page_height   = Cm(29.7)
        section.top_margin    = Cm(2.0)
        section.bottom_margin = Cm(2.0)
        section.left_margin   = Cm(2.54)
        section.right_margin  = Cm(2.0)

    doc.core_properties.title = title

    # Strip LLM artefacts and markdown
    content = _clean_content(content)

    # ── Logo row ──────────────────────────────────────────────────────────────
    has_logos = any(
        p and Path(p).exists()
        for p in (logo_left, logo_center, logo_right)
    )
    if has_logos:
        logo_tbl = doc.add_table(rows=1, cols=3)
        _remove_borders(logo_tbl)
        _set_tbl_full_width(logo_tbl)
        aligns = [
            WD_ALIGN_PARAGRAPH.LEFT,
            WD_ALIGN_PARAGRAPH.CENTER,
            WD_ALIGN_PARAGRAPH.RIGHT,
        ]
        for cell, lpath, align in zip(
            logo_tbl.rows[0].cells,
            [logo_left, logo_center, logo_right],
            aligns,
        ):
            _set_cell_margins(cell, top=0, bottom=0, left=0, right=0)
            para = cell.paragraphs[0]
            para.alignment = align
            if lpath and Path(lpath).exists():
                run = para.add_run()
                run.add_picture(lpath, height=Cm(1.6))

        doc.add_paragraph()  # gap after logos

    # ── Organisation header ───────────────────────────────────────────────────
    if org_header:
        org_lines = [l.strip() for l in org_header.splitlines() if l.strip()]
        for idx, line in enumerate(org_lines):
            p = doc.add_paragraph(line)
            p.alignment = WD_ALIGN_PARAGRAPH.CENTER
            p.paragraph_format.space_before = Pt(0)
            p.paragraph_format.space_after  = Pt(1)
            for run in p.runs:
                # First line = org name → bold, slightly larger
                if idx == 0:
                    run.font.size = Pt(11)
                    run.bold = True
                elif idx == 1:
                    run.font.size = Pt(10)
                    run.bold = False
                else:
                    run.font.size = Pt(9)
                    run.bold = False
                run.font.name = "Times New Roman"

    # ── Separator rule ────────────────────────────────────────────────────────
    _add_horizontal_rule(doc)

    # ── Letter body ───────────────────────────────────────────────────────────
    _render_letter_body(doc, content)

    buf = BytesIO()
    doc.save(buf)
    return buf.getvalue()
