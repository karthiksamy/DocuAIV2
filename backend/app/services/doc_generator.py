"""
DocuAI — Document Generator Service
Converts AI-generated markdown content into professional DOCX, PPTX, XLSX, PDF files.
"""
import io
import re
import json
import tempfile
from pathlib import Path
from typing import List, Dict, Optional, Tuple
from datetime import datetime
import structlog

logger = structlog.get_logger()

# ── Colour palette (consistent across all formats) ────────────────────────────
BRAND_PURPLE   = "7C6AF5"
BRAND_DARK     = "0D0F1A"
BRAND_SURFACE  = "131629"
BRAND_TEXT     = "E8E9F0"
BRAND_MUTED    = "8B8FA8"
BRAND_SUCCESS  = "34D399"
BRAND_WARNING  = "FBBF24"

# ── PPTX Theme Templates ───────────────────────────────────────────────────────
PPTX_TEMPLATES: dict = {
    "dark_purple": {
        "name": "Executive Dark",
        "bg_title": "0D0F1A",
        "bg_slide": "131629",
        "accent":   "7C6AF5",
        "text":     "E8E9F0",
        "muted":    "8B8FA8",
        "subhead":  "7C6AF5",
        "code":     "34D399",
    },
    "corporate_blue": {
        "name": "Corporate Blue",
        "bg_title": "0A1628",
        "bg_slide": "0D1F3C",
        "accent":   "2563EB",
        "text":     "E2E8F0",
        "muted":    "94A3B8",
        "subhead":  "60A5FA",
        "code":     "34D399",
    },
    "clean_light": {
        "name": "Clean Light",
        "bg_title": "FFFFFF",
        "bg_slide": "F4F5F7",
        "accent":   "7C6AF5",
        "text":     "1A1A2E",
        "muted":    "6B7280",
        "subhead":  "7C6AF5",
        "code":     "059669",
    },
    "ocean_teal": {
        "name": "Ocean Teal",
        "bg_title": "0B1E2D",
        "bg_slide": "0F2537",
        "accent":   "0EA5E9",
        "text":     "E0F2FE",
        "muted":    "7DD3FC",
        "subhead":  "38BDF8",
        "code":     "34D399",
    },
    "forest_green": {
        "name": "Forest Green",
        "bg_title": "0A1F0A",
        "bg_slide": "0F2A0F",
        "accent":   "22C55E",
        "text":     "F0FDF4",
        "muted":    "86EFAC",
        "subhead":  "4ADE80",
        "code":     "FCD34D",
    },
    "crimson_pro": {
        "name": "Crimson Pro",
        "bg_title": "1A0808",
        "bg_slide": "1F0F0F",
        "accent":   "EF4444",
        "text":     "FEF2F2",
        "muted":    "FCA5A5",
        "subhead":  "F87171",
        "code":     "34D399",
    },
}

# ── Markdown parser helpers ───────────────────────────────────────────────────

def parse_markdown(text: str) -> List[Dict]:
    """
    Parse markdown into a list of blocks:
    {"type": "h1"|"h2"|"h3"|"bullet"|"numbered"|"table"|"code"|"paragraph", "text": ..., "rows": ...}
    """
    blocks = []
    lines  = text.strip().splitlines()
    i = 0
    while i < len(lines):
        line = lines[i]

        # Headings
        if line.startswith("### "):
            blocks.append({"type": "h3", "text": line[4:].strip()})
        elif line.startswith("## "):
            blocks.append({"type": "h2", "text": line[3:].strip()})
        elif line.startswith("# "):
            blocks.append({"type": "h1", "text": line[2:].strip()})

        # Bullet list
        elif line.startswith(("- ", "* ", "• ")):
            blocks.append({"type": "bullet", "text": line[2:].strip()})

        # Numbered list
        elif re.match(r"^\d+\.\s", line):
            text_part = re.sub(r"^\d+\.\s", "", line).strip()
            blocks.append({"type": "numbered", "text": text_part})

        # Table (pipe-delimited)
        elif "|" in line and line.strip().startswith("|"):
            table_lines = []
            while i < len(lines) and "|" in lines[i]:
                if not re.match(r"^\|[-| :]+\|$", lines[i].strip()):
                    table_lines.append([c.strip() for c in lines[i].strip().strip("|").split("|")])
                i += 1
            if table_lines:
                blocks.append({"type": "table", "rows": table_lines})
            continue

        # Code block
        elif line.startswith("```"):
            code_lines = []
            i += 1
            while i < len(lines) and not lines[i].startswith("```"):
                code_lines.append(lines[i])
                i += 1
            blocks.append({"type": "code", "text": "\n".join(code_lines)})

        # Horizontal rule → skip
        elif line.strip() in ("---", "***", "___"):
            blocks.append({"type": "divider"})

        # Non-empty paragraph
        elif line.strip():
            blocks.append({"type": "paragraph", "text": line.strip()})

        i += 1

    return blocks


def strip_markdown_inline(text: str) -> str:
    """Remove inline markdown: **bold**, *italic*, `code`, [link](url)"""
    text = re.sub(r"\*\*(.+?)\*\*", r"\1", text)
    text = re.sub(r"\*(.+?)\*",     r"\1", text)
    text = re.sub(r"`(.+?)`",        r"\1", text)
    text = re.sub(r"\[(.+?)\]\(.+?\)", r"\1", text)
    return text


def extract_title(blocks: List[Dict], fallback: str = "Document") -> str:
    for b in blocks:
        if b["type"] == "h1":
            return strip_markdown_inline(b["text"])
    for b in blocks:
        if b["type"] in ("h2", "h3"):
            return strip_markdown_inline(b["text"])
    return fallback


# ── DOCX Generator ────────────────────────────────────────────────────────────

def generate_docx(content: str, title: str = "Document", author: str = "DocuAI") -> bytes:
    from docx import Document
    from docx.shared import Pt, RGBColor, Inches, Cm
    from docx.enum.text import WD_ALIGN_PARAGRAPH
    from docx.oxml.ns import qn
    from docx.oxml import OxmlElement
    import lxml.etree as etree

    doc   = Document()
    blocks = parse_markdown(content)
    doc_title = extract_title(blocks, title)

    # Page margins
    for section in doc.sections:
        section.top_margin    = Inches(1)
        section.bottom_margin = Inches(1)
        section.left_margin   = Inches(1.2)
        section.right_margin  = Inches(1.2)

    # ── Cover page ────────────────────────────────────────────────────────────
    cover_para = doc.add_paragraph()
    cover_para.alignment = WD_ALIGN_PARAGRAPH.CENTER
    run = cover_para.add_run(doc_title)
    run.font.size  = Pt(28)
    run.font.bold  = True
    run.font.color.rgb = RGBColor(0x7C, 0x6A, 0xF5)

    meta = doc.add_paragraph()
    meta.alignment = WD_ALIGN_PARAGRAPH.CENTER
    meta_run = meta.add_run(f"Generated by DocuAI  ·  {datetime.now().strftime('%B %d, %Y')}")
    meta_run.font.size  = Pt(10)
    meta_run.font.color.rgb = RGBColor(0x8B, 0x8F, 0xA8)

    doc.add_paragraph()  # spacer

    # ── Content ───────────────────────────────────────────────────────────────
    def add_inline_runs(para, text: str):
        """Split text on **bold** and *italic* markers, add styled runs."""
        parts = re.split(r"(\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`)", text)
        for part in parts:
            if part.startswith("**") and part.endswith("**"):
                run = para.add_run(part[2:-2])
                run.bold = True
            elif part.startswith("*") and part.endswith("*"):
                run = para.add_run(part[1:-1])
                run.italic = True
            elif part.startswith("`") and part.endswith("`"):
                run = para.add_run(part[1:-1])
                run.font.name = "Courier New"
                run.font.size = Pt(9)
            else:
                if part:
                    para.add_run(part)

    num_counter = 0
    for block in blocks:
        t = block.get("type")

        if t == "h1":
            p = doc.add_heading(strip_markdown_inline(block["text"]), level=1)
            p.runs[0].font.color.rgb = RGBColor(0x7C, 0x6A, 0xF5)

        elif t == "h2":
            p = doc.add_heading(strip_markdown_inline(block["text"]), level=2)
            p.runs[0].font.color.rgb = RGBColor(0x7C, 0x6A, 0xF5)

        elif t == "h3":
            p = doc.add_heading(strip_markdown_inline(block["text"]), level=3)

        elif t == "bullet":
            p = doc.add_paragraph(style="List Bullet")
            p.paragraph_format.left_indent = Inches(0.25)
            add_inline_runs(p, block["text"])

        elif t == "numbered":
            num_counter += 1
            p = doc.add_paragraph(style="List Number")
            add_inline_runs(p, block["text"])

        elif t == "paragraph":
            p = doc.add_paragraph()
            add_inline_runs(p, block["text"])
            p.paragraph_format.space_after = Pt(6)

        elif t == "code":
            p = doc.add_paragraph()
            run = p.add_run(block["text"])
            run.font.name = "Courier New"
            run.font.size = Pt(9)
            p.paragraph_format.left_indent  = Inches(0.3)
            p.paragraph_format.right_indent = Inches(0.3)

        elif t == "table" and block.get("rows"):
            rows = block["rows"]
            if not rows:
                continue
            cols = max(len(r) for r in rows)
            tbl  = doc.add_table(rows=len(rows), cols=cols)
            tbl.style = "Table Grid"
            for r_idx, row in enumerate(rows):
                for c_idx, cell_text in enumerate(row):
                    if c_idx >= cols:
                        break
                    cell = tbl.rows[r_idx].cells[c_idx]
                    cell.text = strip_markdown_inline(cell_text)
                    if r_idx == 0:
                        for run in cell.paragraphs[0].runs:
                            run.bold = True
                            run.font.color.rgb = RGBColor(0xFF, 0xFF, 0xFF)
                        # Purple header background
                        tc = cell._tc
                        tcPr = tc.get_or_add_tcPr()
                        shd = OxmlElement("w:shd")
                        shd.set(qn("w:fill"), BRAND_PURPLE)
                        shd.set(qn("w:color"), "auto")
                        shd.set(qn("w:val"), "clear")
                        tcPr.append(shd)
            doc.add_paragraph()

        elif t == "divider":
            p = doc.add_paragraph("─" * 60)
            p.runs[0].font.color.rgb = RGBColor(0x8B, 0x8F, 0xA8)
            p.runs[0].font.size = Pt(8)

    # Footer
    for section in doc.sections:
        footer = section.footer
        fp = footer.paragraphs[0]
        fp.alignment = WD_ALIGN_PARAGRAPH.CENTER
        run = fp.add_run(f"Generated by DocuAI · {datetime.now().strftime('%Y-%m-%d')}")
        run.font.size = Pt(8)
        run.font.color.rgb = RGBColor(0x8B, 0x8F, 0xA8)

    buf = io.BytesIO()
    doc.save(buf)
    return buf.getvalue()


# ── PPTX Generator ────────────────────────────────────────────────────────────

def _darken_or_lighten(hex_color: str, delta: int) -> str:
    """Shift each RGB channel by delta (positive = lighter, negative = darker). Clamps 0-255."""
    h = hex_color.lstrip("#")
    r, g, b = int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16)
    r = max(0, min(255, r + delta))
    g = max(0, min(255, g + delta))
    b = max(0, min(255, b + delta))
    return f"{r:02X}{g:02X}{b:02X}"


def generate_pptx(content: str, title: str = "Presentation", author: str = "DocuAI",
                   template: str = "dark_purple") -> bytes:
    from pptx import Presentation
    from pptx.util import Inches, Pt
    from pptx.dml.color import RGBColor as PptxRGB
    from pptx.enum.text import PP_ALIGN

    theme = PPTX_TEMPLATES.get(template, PPTX_TEMPLATES["dark_purple"])
    T_BG_TITLE  = theme["bg_title"]
    T_BG_SLIDE  = theme["bg_slide"]
    T_ACCENT    = theme["accent"]
    T_TEXT      = theme["text"]
    T_MUTED     = theme["muted"]
    T_SUBHEAD   = theme["subhead"]
    T_CODE      = theme["code"]
    # table alternating rows — derive from slide bg
    T_ROW_ODD   = _darken_or_lighten(T_BG_SLIDE, -10)
    T_ROW_EVEN  = _darken_or_lighten(T_BG_SLIDE, 8)

    prs = Presentation()
    blocks = parse_markdown(content)
    doc_title = extract_title(blocks, title)

    prs.slide_width  = Inches(13.33)
    prs.slide_height = Inches(7.5)
    W = prs.slide_width

    def hex_rgb(h: str) -> PptxRGB:
        h = h.lstrip("#")
        return PptxRGB(int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16))

    def add_bg(slide, color_hex: str):
        bg = slide.background
        fill = bg.fill
        fill.solid()
        fill.fore_color.rgb = hex_rgb(color_hex)

    def add_textbox(slide, text, x, y, w, h, size=18, bold=False,
                    color="E8E9F0", align=PP_ALIGN.LEFT, wrap=True):
        txBox = slide.shapes.add_textbox(x, y, w, h)
        tf    = txBox.text_frame
        tf.word_wrap = wrap
        p  = tf.paragraphs[0]
        p.alignment = align
        run = p.add_run()
        run.text = strip_markdown_inline(text)
        run.font.size  = Pt(size)
        run.font.bold  = bold
        run.font.color.rgb = hex_rgb(color)
        return txBox

    # ── Slide 1: Title slide ──────────────────────────────────────────────────
    blank_layout = prs.slide_layouts[6]
    slide = prs.slides.add_slide(blank_layout)
    add_bg(slide, T_BG_TITLE)

    bar = slide.shapes.add_shape(1, 0, Inches(3.2), W, Inches(0.06))
    bar.fill.solid(); bar.fill.fore_color.rgb = hex_rgb(T_ACCENT)
    bar.line.fill.background()

    add_textbox(slide, doc_title, Inches(1), Inches(1.5), Inches(11.33), Inches(2.5),
                size=40, bold=True, color=T_TEXT, align=PP_ALIGN.CENTER)
    add_textbox(slide, f"Generated by DocuAI  ·  {datetime.now().strftime('%B %d, %Y')}",
                Inches(1), Inches(4.5), Inches(11.33), Inches(0.8),
                size=16, color=T_MUTED, align=PP_ALIGN.CENTER)

    # ── Build slides from content ─────────────────────────────────────────────
    slides_data: List[Dict] = []
    current: Dict = {"heading": doc_title, "items": [], "table": None, "code": None}

    for block in blocks:
        t = block.get("type")
        if t == "h1":
            continue
        elif t == "h2":
            if current["items"] or current["table"] or current["code"]:
                slides_data.append(current)
            current = {"heading": strip_markdown_inline(block["text"]),
                       "items": [], "table": None, "code": None}
        elif t == "h3":
            current["items"].append({"kind": "subhead", "text": strip_markdown_inline(block["text"])})
        elif t in ("bullet", "numbered", "paragraph"):
            current["items"].append({"kind": t, "text": block["text"]})
        elif t == "table":
            current["table"] = block.get("rows", [])
        elif t == "code":
            current["code"] = block["text"]

    if current["items"] or current["table"] or current["code"]:
        slides_data.append(current)

    # Render each slide
    for s_idx, slide_data in enumerate(slides_data):
        slide = prs.slides.add_slide(blank_layout)
        add_bg(slide, T_BG_SLIDE)

        strip = slide.shapes.add_shape(1, 0, 0, W, Inches(0.08))
        strip.fill.solid(); strip.fill.fore_color.rgb = hex_rgb(T_ACCENT)
        strip.line.fill.background()

        add_textbox(slide, slide_data["heading"],
                    Inches(0.6), Inches(0.15), Inches(11.5), Inches(0.9),
                    size=26, bold=True, color=T_TEXT)

        line = slide.shapes.add_shape(1, Inches(0.6), Inches(1.1), Inches(11.5), Inches(0.02))
        line.fill.solid(); line.fill.fore_color.rgb = hex_rgb(T_ACCENT)
        line.line.fill.background()

        content_top = Inches(1.2)

        if slide_data["table"]:
            rows = slide_data["table"]
            if rows:
                cols = max(len(r) for r in rows)
                tbl_shape = slide.shapes.add_table(
                    len(rows), cols, Inches(0.5), content_top,
                    Inches(12.3), Inches(0.45 * len(rows))
                )
                tbl = tbl_shape.table
                for r_idx, row in enumerate(rows):
                    for c_idx in range(cols):
                        cell = tbl.cell(r_idx, c_idx)
                        cell_val = row[c_idx] if c_idx < len(row) else ""
                        cell.text = strip_markdown_inline(cell_val)
                        p = cell.text_frame.paragraphs[0]
                        run = p.runs[0] if p.runs else p.add_run()
                        run.font.size = Pt(13)
                        run.font.bold = (r_idx == 0)
                        if r_idx == 0:
                            run.font.color.rgb = hex_rgb("FFFFFF")
                            cell.fill.solid()
                            cell.fill.fore_color.rgb = hex_rgb(T_ACCENT)
                        else:
                            run.font.color.rgb = hex_rgb(T_TEXT)
                            cell.fill.solid()
                            cell.fill.fore_color.rgb = hex_rgb(T_ROW_ODD if r_idx % 2 else T_ROW_EVEN)

        elif slide_data["items"]:
            items = slide_data["items"][:20]
            txBox = slide.shapes.add_textbox(Inches(0.7), content_top, Inches(11.6), Inches(6.0))
            tf = txBox.text_frame
            tf.word_wrap = True
            for b_idx, item in enumerate(items):
                p = tf.paragraphs[0] if b_idx == 0 else tf.add_paragraph()
                p.level = 0
                run = p.add_run()
                if item["kind"] == "subhead":
                    p.space_before = Pt(6)
                    run.text = f"  ▪  {item['text']}"
                    run.font.size = Pt(13)
                    run.font.bold = True
                    run.font.color.rgb = hex_rgb(T_SUBHEAD)
                elif item["kind"] == "paragraph":
                    p.space_before = Pt(3)
                    run.text = f"    {strip_markdown_inline(item['text'])}"
                    run.font.size = Pt(12)
                    run.font.color.rgb = hex_rgb(T_MUTED)
                else:
                    p.space_before = Pt(3)
                    run.text = f"▸  {strip_markdown_inline(item['text'])}"
                    run.font.size = Pt(13)
                    run.font.color.rgb = hex_rgb(T_TEXT)

        elif slide_data["code"]:
            code_box = slide.shapes.add_textbox(Inches(0.5), content_top, Inches(12.3), Inches(5))
            tf = code_box.text_frame
            tf.word_wrap = True
            p = tf.paragraphs[0]
            p.text = slide_data["code"][:1500]
            run = p.runs[0]
            run.font.name = "Courier New"
            run.font.size = Pt(12)
            run.font.color.rgb = hex_rgb(T_CODE)
            code_box.fill.solid()
            code_box.fill.fore_color.rgb = hex_rgb("0D0F1A")

        add_textbox(slide, str(s_idx + 2),
                    Inches(12.5), Inches(7.1), Inches(0.5), Inches(0.3),
                    size=11, color=T_MUTED, align=PP_ALIGN.RIGHT)

    buf = io.BytesIO()
    prs.save(buf)
    return buf.getvalue()


# ── XLSX Generator ────────────────────────────────────────────────────────────

def generate_xlsx(content: str, title: str = "Report") -> bytes:
    import openpyxl
    from openpyxl.styles import (Font, PatternFill, Alignment,
                                  Border, Side, GradientFill)
    from openpyxl.utils import get_column_letter

    wb     = openpyxl.Workbook()
    ws     = wb.active
    ws.title = title[:31]
    blocks = parse_markdown(content)

    PURPLE = "7C6AF5"
    DARK   = "131629"
    LIGHT  = "1A1D2E"
    TEXT   = "E8E9F0"
    MUTED  = "8B8FA8"
    SUCCESS= "34D399"

    def fill(hex_color): return PatternFill("solid", fgColor=hex_color)
    def font(bold=False, size=11, color="E8E9F0", italic=False):
        return Font(bold=bold, size=size, color=color, italic=italic,
                    name="Calibri")
    def border():
        s = Side(style="thin", color="2A2D3E")
        return Border(left=s, right=s, top=s, bottom=s)
    def center(): return Alignment(horizontal="center", vertical="center", wrap_text=True)
    def left():   return Alignment(horizontal="left",   vertical="center", wrap_text=True)

    row = 1

    # Title row
    ws.merge_cells(f"A{row}:H{row}")
    c = ws.cell(row, 1, title)
    c.font      = font(bold=True, size=18, color=TEXT)
    c.fill      = fill(PURPLE)
    c.alignment = center()
    ws.row_dimensions[row].height = 36
    row += 1

    # Subtitle
    ws.merge_cells(f"A{row}:H{row}")
    c = ws.cell(row, 1, f"Generated by DocuAI  ·  {datetime.now().strftime('%Y-%m-%d %H:%M')}")
    c.font      = font(size=10, color=MUTED, italic=True)
    c.fill      = fill(DARK)
    c.alignment = center()
    ws.row_dimensions[row].height = 20
    row += 1
    row += 1  # blank

    for block in blocks:
        t = block.get("type")

        if t == "h1":
            ws.merge_cells(f"A{row}:H{row}")
            c = ws.cell(row, 1, strip_markdown_inline(block["text"]))
            c.font      = font(bold=True, size=15, color=TEXT)
            c.fill      = fill(PURPLE)
            c.alignment = left()
            ws.row_dimensions[row].height = 28
            row += 1

        elif t == "h2":
            ws.merge_cells(f"A{row}:H{row}")
            c = ws.cell(row, 1, strip_markdown_inline(block["text"]))
            c.font      = font(bold=True, size=13, color=TEXT)
            c.fill      = fill("212438")
            c.alignment = left()
            ws.row_dimensions[row].height = 24
            row += 1

        elif t == "h3":
            ws.merge_cells(f"A{row}:H{row}")
            c = ws.cell(row, 1, "   " + strip_markdown_inline(block["text"]))
            c.font      = font(bold=True, size=11, color=SUCCESS)
            c.fill      = fill(LIGHT)
            c.alignment = left()
            ws.row_dimensions[row].height = 20
            row += 1

        elif t in ("bullet", "numbered"):
            prefix = "▸" if t == "bullet" else "○"
            ws.merge_cells(f"A{row}:H{row}")
            c = ws.cell(row, 1, f"   {prefix}  {strip_markdown_inline(block['text'])}")
            c.font      = font(size=11, color="C8CADE")
            c.fill      = fill(DARK if row % 2 == 0 else LIGHT)
            c.alignment = left()
            ws.row_dimensions[row].height = 18
            row += 1

        elif t == "paragraph":
            ws.merge_cells(f"A{row}:H{row}")
            c = ws.cell(row, 1, "   " + strip_markdown_inline(block["text"]))
            c.font      = font(size=11, color="C8CADE")
            c.fill      = fill(DARK)
            c.alignment = left()
            ws.row_dimensions[row].height = 18
            row += 1

        elif t == "table" and block.get("rows"):
            tbl_rows = block["rows"]
            if not tbl_rows:
                continue
            cols = max(len(r) for r in tbl_rows)
            for r_idx, tbl_row in enumerate(tbl_rows):
                for c_idx, val in enumerate(tbl_row):
                    col = c_idx + 1
                    if col > 26:
                        break
                    cell = ws.cell(row, col, strip_markdown_inline(val))
                    if r_idx == 0:
                        cell.font      = font(bold=True, size=11, color="FFFFFF")
                        cell.fill      = fill(PURPLE)
                        cell.alignment = center()
                    else:
                        cell.font      = font(size=10, color=TEXT)
                        cell.fill      = fill(DARK if r_idx % 2 == 0 else LIGHT)
                        cell.alignment = left()
                    cell.border = border()
                    # Auto column width
                    col_letter = get_column_letter(col)
                    cur_w = ws.column_dimensions[col_letter].width
                    needed = min(max(len(str(val)) + 2, 12), 40)
                    if needed > cur_w:
                        ws.column_dimensions[col_letter].width = needed
                ws.row_dimensions[row].height = 20
                row += 1
            row += 1

        elif t == "code":
            ws.merge_cells(f"A{row}:H{row}")
            c = ws.cell(row, 1, block["text"][:500])
            c.font      = Font(name="Courier New", size=9, color=SUCCESS)
            c.fill      = fill("0D0F1A")
            c.alignment = left()
            ws.row_dimensions[row].height = 14 * (block["text"].count("\n") + 1)
            row += 1

        elif t == "divider":
            row += 1

    # Set default column widths
    for col_idx in range(1, 9):
        col_letter = get_column_letter(col_idx)
        if ws.column_dimensions[col_letter].width < 15:
            ws.column_dimensions[col_letter].width = 22

    # Freeze header rows
    ws.freeze_panes = "A4"

    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


# ── PDF Generator ─────────────────────────────────────────────────────────────

def generate_pdf(content: str, title: str = "Document") -> bytes:
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.styles import getSampleStyleSheet, ParagraphStyle
    from reportlab.lib.units import cm, mm
    from reportlab.lib import colors
    from reportlab.platypus import (SimpleDocTemplate, Paragraph, Spacer,
                                     Table, TableStyle, HRFlowable,
                                     PageBreak, Preformatted)
    from reportlab.lib.enums import TA_LEFT, TA_CENTER, TA_RIGHT

    buf    = io.BytesIO()
    blocks = parse_markdown(content)
    doc_title = extract_title(blocks, title)

    PURPLE = colors.HexColor("#7C6AF5")
    DARK   = colors.HexColor("#0D0F1A")
    SURF   = colors.HexColor("#131629")
    TEXT   = colors.HexColor("#E8E9F0")
    MUTED  = colors.HexColor("#8B8FA8")
    SUCCESS= colors.HexColor("#34D399")
    WHITE  = colors.white

    doc = SimpleDocTemplate(
        buf, pagesize=A4,
        rightMargin=2*cm, leftMargin=2*cm,
        topMargin=2.5*cm, bottomMargin=2.5*cm,
        title=doc_title, author="DocuAI",
    )

    styles = getSampleStyleSheet()
    story  = []

    def make_style(name, parent="Normal", **kwargs):
        return ParagraphStyle(name, parent=styles[parent], **kwargs)

    S = {
        "title":   make_style("DocTitle",   fontSize=28, textColor=PURPLE,
                               spaceAfter=6, spaceBefore=0, alignment=TA_CENTER, fontName="Helvetica-Bold"),
        "meta":    make_style("Meta",        fontSize=9,  textColor=MUTED,
                               spaceAfter=20, alignment=TA_CENTER),
        "h1":      make_style("H1",          fontSize=20, textColor=PURPLE,
                               spaceBefore=14, spaceAfter=6, fontName="Helvetica-Bold"),
        "h2":      make_style("H2",          fontSize=16, textColor=PURPLE,
                               spaceBefore=10, spaceAfter=4, fontName="Helvetica-Bold"),
        "h3":      make_style("H3",          fontSize=13, textColor=SUCCESS,
                               spaceBefore=8,  spaceAfter=3, fontName="Helvetica-Bold"),
        "body":    make_style("Body",        fontSize=10, textColor=TEXT,
                               spaceAfter=4,  leading=15),
        "bullet":  make_style("Bullet",      fontSize=10, textColor=TEXT,
                               leftIndent=15, spaceAfter=3, leading=14,
                               bulletIndent=5),
        "code":    make_style("Code",        fontSize=8,  textColor=SUCCESS,
                               fontName="Courier", backColor=DARK,
                               leftIndent=10, spaceAfter=8, leading=12),
    }

    # Header
    story.append(Paragraph(doc_title, S["title"]))
    story.append(Paragraph(
        f"Generated by DocuAI  ·  {datetime.now().strftime('%B %d, %Y')}",
        S["meta"]))
    story.append(HRFlowable(width="100%", thickness=1, color=PURPLE))
    story.append(Spacer(1, 12))

    for block in blocks:
        t = block.get("type")
        txt = strip_markdown_inline(block.get("text", ""))

        if t == "h1":
            story.append(Paragraph(txt, S["h1"]))
        elif t == "h2":
            story.append(Paragraph(txt, S["h2"]))
        elif t == "h3":
            story.append(Paragraph(txt, S["h3"]))
        elif t == "bullet":
            story.append(Paragraph(f"▸  {txt}", S["bullet"]))
        elif t == "numbered":
            story.append(Paragraph(f"•  {txt}", S["bullet"]))
        elif t == "paragraph":
            story.append(Paragraph(txt, S["body"]))
        elif t == "code":
            story.append(Preformatted(block["text"][:2000], S["code"]))
        elif t == "divider":
            story.append(HRFlowable(width="100%", thickness=0.5, color=MUTED))
            story.append(Spacer(1, 6))
        elif t == "table" and block.get("rows"):
            rows = block["rows"]
            if not rows:
                continue
            tbl_data = [[strip_markdown_inline(c) for c in row] for row in rows]
            col_w = (A4[0] - 4*cm) / max(len(rows[0]), 1)
            col_widths = [col_w] * len(rows[0])
            tbl = Table(tbl_data, colWidths=col_widths, repeatRows=1)
            tbl.setStyle(TableStyle([
                ("BACKGROUND",  (0,0), (-1,0),  PURPLE),
                ("TEXTCOLOR",   (0,0), (-1,0),  WHITE),
                ("FONTNAME",    (0,0), (-1,0),  "Helvetica-Bold"),
                ("FONTSIZE",    (0,0), (-1,-1), 9),
                ("ROWBACKGROUNDS", (0,1), (-1,-1), [SURF, colors.HexColor("#1A1D2E")]),
                ("TEXTCOLOR",   (0,1), (-1,-1), TEXT),
                ("GRID",        (0,0), (-1,-1), 0.5, colors.HexColor("#2A2D3E")),
                ("ALIGN",       (0,0), (-1,-1), "LEFT"),
                ("VALIGN",      (0,0), (-1,-1), "MIDDLE"),
                ("PADDING",     (0,0), (-1,-1), 5),
            ]))
            story.append(tbl)
            story.append(Spacer(1, 8))

    # Page number footer
    def add_footer(canvas, doc):
        canvas.saveState()
        canvas.setFont("Helvetica", 8)
        canvas.setFillColor(MUTED)
        canvas.drawCentredString(A4[0]/2, 15*mm,
            f"DocuAI  ·  Page {doc.page}")
        canvas.restoreState()

    doc.build(story, onFirstPage=add_footer, onLaterPages=add_footer)
    return buf.getvalue()


# ── Dispatcher ────────────────────────────────────────────────────────────────

EXPORT_FORMATS = {
    "docx": {
        "label": "Word Document",
        "ext": ".docx",
        "mime": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "fn": generate_docx,
    },
    "pptx": {
        "label": "PowerPoint",
        "ext": ".pptx",
        "mime": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        "fn": generate_pptx,
    },
    "xlsx": {
        "label": "Excel Spreadsheet",
        "ext": ".xlsx",
        "mime": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "fn": generate_xlsx,
    },
    "pdf": {
        "label": "PDF Document",
        "ext": ".pdf",
        "mime": "application/pdf",
        "fn": generate_pdf,
    },
}


def generate_document(content: str, fmt: str, title: str = "Document",
                       pptx_template: str = "dark_purple") -> Tuple[bytes, str, str]:
    """
    Generate a document from markdown content.

    Returns:
        (file_bytes, mime_type, filename)
    """
    fmt = fmt.lower().strip(".")
    if fmt not in EXPORT_FORMATS:
        raise ValueError(f"Unsupported format: {fmt}. Choose from: {', '.join(EXPORT_FORMATS)}")

    meta = EXPORT_FORMATS[fmt]
    safe_title = re.sub(r'[^\w\s-]', '', title)[:50].strip().replace(" ", "_")
    filename = f"{safe_title}_{datetime.now().strftime('%Y%m%d_%H%M%S')}{meta['ext']}"

    if fmt == "pptx":
        file_bytes = generate_pptx(content, title=title, template=pptx_template)
    else:
        file_bytes = meta["fn"](content, title=title)
    return file_bytes, meta["mime"], filename
