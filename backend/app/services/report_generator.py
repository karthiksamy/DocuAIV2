"""
report_generator.py
Generates a formatted A4 PDF report for an Excel/CSV dataset.
Uses reportlab for layout and matplotlib/Agg for embedded charts.
"""
from __future__ import annotations

import io
from datetime import date
from typing import Any, Dict, List, Optional

import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt

from reportlab.lib import colors
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import cm
from reportlab.platypus import (
    SimpleDocTemplate, Paragraph, Spacer, Table, TableStyle,
    Image, PageBreak, HRFlowable,
)
from reportlab.lib.enums import TA_CENTER

# ── Palette ───────────────────────────────────────────────────────────────────

C_ACCENT  = colors.HexColor('#7c6af5')
C_GREEN   = colors.HexColor('#10b981')
C_AMBER   = colors.HexColor('#f59e0b')
C_RED     = colors.HexColor('#ef4444')
C_LIGHT   = colors.HexColor('#f8f9fc')
C_BORDER  = colors.HexColor('#e2e8f0')
C_TEXT    = colors.HexColor('#1e293b')
C_MUTED   = colors.HexColor('#64748b')
C_PURPLE_LIGHT = colors.HexColor('#ede9fe')

CHART_PALETTE = ['#7c6af5','#10b981','#f59e0b','#ef4444','#3b82f6','#ec4899','#14b8a6','#f97316']


def _styles() -> Dict[str, ParagraphStyle]:
    return {
        'title':    ParagraphStyle('rpt_title',    fontSize=20, textColor=C_ACCENT, spaceAfter=4,  alignment=TA_CENTER, fontName='Helvetica-Bold'),
        'subtitle': ParagraphStyle('rpt_subtitle', fontSize=10, textColor=C_MUTED,  spaceAfter=3,  alignment=TA_CENTER),
        'h1':       ParagraphStyle('rpt_h1',       fontSize=13, textColor=C_TEXT,   spaceBefore=10,spaceAfter=5, fontName='Helvetica-Bold'),
        'h2':       ParagraphStyle('rpt_h2',       fontSize=10, textColor=C_ACCENT, spaceBefore=7, spaceAfter=3, fontName='Helvetica-Bold'),
        'body':     ParagraphStyle('rpt_body',     fontSize=9,  textColor=C_TEXT,   spaceAfter=3,  leading=13),
        'bullet':   ParagraphStyle('rpt_bullet',   fontSize=9,  textColor=C_TEXT,   spaceAfter=2,  leading=13, leftIndent=12),
        'small':    ParagraphStyle('rpt_small',    fontSize=8,  textColor=C_MUTED,  spaceAfter=2),
    }


# ── Chart helpers (server-side matplotlib) ────────────────────────────────────

def _chart_bytes(fig) -> bytes:
    buf = io.BytesIO()
    fig.savefig(buf, format='png', dpi=130, bbox_inches='tight', facecolor='white')
    plt.close(fig)
    buf.seek(0)
    return buf.read()


def _completeness_chart(headers: list, stats: dict) -> bytes:
    names = [h['name'][:22] for h in headers]
    fills = []
    for h in headers:
        s = stats.get(h['name'], {})
        t = s.get('total', 0)
        n = s.get('null_count', 0)
        fills.append(round((t - n) / t * 100) if t else 0)

    clrs = [('#10b981' if f >= 90 else '#f59e0b' if f >= 70 else '#ef4444') for f in fills]
    h_count = max(3.5, min(9.0, len(names) * 0.42))
    fig, ax = plt.subplots(figsize=(7.5, h_count))
    ax.barh(range(len(names)), fills, color=clrs, height=0.65)
    ax.set_yticks(range(len(names)))
    ax.set_yticklabels(names, fontsize=8.5)
    ax.set_xlim(0, 108)
    ax.set_xlabel('Fill Rate (%)', fontsize=8)
    ax.axvline(90, color='#10b981', linewidth=0.9, linestyle='--', alpha=0.4)
    ax.set_title('Data Completeness', fontsize=11, fontweight='bold', pad=8)
    ax.spines['top'].set_visible(False); ax.spines['right'].set_visible(False)
    fig.tight_layout()
    return _chart_bytes(fig)


def _numeric_chart(headers: list, stats: dict, metric: str = 'mean', title: str = 'Column Means') -> Optional[bytes]:
    cols = [
        (h['name'][:20], stats[h['name']].get(metric))
        for h in headers
        if h['dtype'] in ('integer', 'decimal', 'numeric')
        and stats.get(h['name'], {}).get(metric) is not None
    ]
    if not cols:
        return None
    names, vals = zip(*cols)
    fig, ax = plt.subplots(figsize=(8, 3.5))
    clrs = [CHART_PALETTE[i % len(CHART_PALETTE)] for i in range(len(names))]
    ax.bar(range(len(names)), vals, color=clrs, width=0.65)
    ax.set_xticks(range(len(names)))
    ax.set_xticklabels(names, rotation=30, ha='right', fontsize=8.5)
    ax.set_title(title, fontsize=11, fontweight='bold', pad=8)
    ax.spines['top'].set_visible(False); ax.spines['right'].set_visible(False)
    fig.tight_layout()
    return _chart_bytes(fig)


def _categorical_chart(col_name: str, top_values: dict) -> bytes:
    items = list(top_values.items())[:7]
    labels = [str(k)[:22] for k, _ in items]
    sizes  = [v for _, v in items]
    clrs   = CHART_PALETTE[:len(sizes)]
    fig, ax = plt.subplots(figsize=(5, 3.5))
    wedges, _, autotexts = ax.pie(
        sizes, labels=None, autopct='%1.1f%%', colors=clrs,
        startangle=90, pctdistance=0.72, wedgeprops=dict(width=0.55),
    )
    for at in autotexts:
        at.set_fontsize(7.5)
    ax.legend(wedges, labels, loc='lower right', fontsize=7, frameon=False, ncol=1)
    ax.set_title(col_name[:28], fontsize=10, fontweight='bold', pad=8)
    fig.tight_layout()
    return _chart_bytes(fig)


# ── Main report builder ───────────────────────────────────────────────────────

def generate_report(
    filename:      str,
    division_name: Optional[str],
    sheets:        List[Dict[str, Any]],
    ai_analysis:   Optional[str] = None,
) -> bytes:
    """
    Generate an A4 PDF report for an Excel dataset.
    sheets: list of {sheet_name, headers, stats, row_count, col_count, parse_error?}
    Returns PDF bytes.
    """
    buf = io.BytesIO()
    doc = SimpleDocTemplate(
        buf, pagesize=A4,
        leftMargin=2*cm, rightMargin=2*cm,
        topMargin=2*cm, bottomMargin=2*cm,
        title=f'DGDE Report — {filename}',
    )
    S  = _styles()
    st = []   # story

    # ── Cover page ────────────────────────────────────────────────────────────
    st.append(Spacer(1, 2*cm))
    st.append(Paragraph('DGDE — Data Analysis Report', S['title']))
    st.append(Spacer(1, 0.2*cm))
    st.append(Paragraph(filename, S['subtitle']))
    if division_name:
        st.append(Paragraph(f'Division: {division_name}', S['subtitle']))
    st.append(Paragraph(f'Generated: {date.today().strftime("%d %B %Y")}', S['subtitle']))
    st.append(Spacer(1, 0.6*cm))
    st.append(HRFlowable(width='100%', thickness=2, color=C_ACCENT))
    st.append(Spacer(1, 0.5*cm))

    # ── Dataset summary table ─────────────────────────────────────────────────
    st.append(Paragraph('Dataset Summary', S['h1']))
    hdr = [['Sheet', 'Rows', 'Cols', 'Avg Completeness']]
    rows_data = []
    for sh in sheets:
        if sh.get('parse_error'):
            rows_data.append([sh['sheet_name'], '—', '—', 'Parse error'])
            continue
        hdrs  = sh.get('headers', [])
        stats = sh.get('stats', {})
        fills = []
        for h in hdrs:
            s = stats.get(h['name'], {})
            t = s.get('total', 0); n = s.get('null_count', 0)
            fills.append((t - n) / t * 100 if t else 0)
        avg = f'{sum(fills)/len(fills):.1f}%' if fills else '—'
        rows_data.append([sh['sheet_name'], f"{sh.get('row_count',0):,}", str(sh.get('col_count',0)), avg])

    tbl = Table(hdr + rows_data, colWidths=[7*cm, 3*cm, 2.5*cm, 4.5*cm])
    tbl.setStyle(TableStyle([
        ('BACKGROUND',   (0, 0), (-1,  0), C_ACCENT),
        ('TEXTCOLOR',    (0, 0), (-1,  0), colors.white),
        ('FONTNAME',     (0, 0), (-1,  0), 'Helvetica-Bold'),
        ('FONTSIZE',     (0, 0), (-1, -1), 9),
        ('ROWBACKGROUNDS',(0, 1), (-1, -1), [colors.white, C_LIGHT]),
        ('GRID',         (0, 0), (-1, -1), 0.4, C_BORDER),
        ('ALIGN',        (1, 0), (-1, -1), 'CENTER'),
        ('VALIGN',       (0, 0), (-1, -1), 'MIDDLE'),
        ('TOPPADDING',   (0, 0), (-1, -1), 5),
        ('BOTTOMPADDING',(0, 0), (-1, -1), 5),
    ]))
    st.append(tbl)

    # ── Per-sheet detail ──────────────────────────────────────────────────────
    for sh in sheets:
        if sh.get('parse_error') or not sh.get('headers'):
            continue
        hdrs  = sh['headers']
        stats = sh['stats']

        st.append(PageBreak())
        st.append(Paragraph(f'Sheet: {sh["sheet_name"]}', S['h1']))
        st.append(Paragraph(
            f'{sh.get("row_count",0):,} rows · {sh.get("col_count",0)} columns',
            S['small'],
        ))
        st.append(Spacer(1, 0.3*cm))

        # Completeness chart
        try:
            img = Image(io.BytesIO(_completeness_chart(hdrs, stats)),
                        width=15*cm, height=min(8*cm, max(4*cm, len(hdrs)*0.5*cm)))
            st.append(img); st.append(Spacer(1, 0.3*cm))
        except Exception:
            pass

        # Numeric means chart
        try:
            b = _numeric_chart(hdrs, stats, 'mean', 'Numeric Column Means')
            if b:
                st.append(Image(io.BytesIO(b), width=15*cm, height=5*cm))
                st.append(Spacer(1, 0.3*cm))
        except Exception:
            pass

        # Numeric sums chart
        try:
            b = _numeric_chart(hdrs, stats, 'sum', 'Numeric Column Totals (Sum)')
            if b:
                st.append(Image(io.BytesIO(b), width=15*cm, height=5*cm))
                st.append(Spacer(1, 0.3*cm))
        except Exception:
            pass

        # Column stats table
        st.append(Paragraph('Column Statistics', S['h2']))
        col_hdr  = [['Column', 'Type', 'Rows', 'Null %', 'Unique', 'Summary']]
        col_rows = []
        for h in hdrs:
            s     = stats.get(h['name'], {})
            dtype = h['dtype']
            if dtype in ('integer', 'decimal', 'numeric'):
                summary = f"min {s.get('min','—')}  mean {s.get('mean','—')}  max {s.get('max','—')}"
            elif dtype == 'categorical':
                top = s.get('top_values', {})
                summary = ' | '.join(f'{k}({v})' for k, v in list(top.items())[:3]) or '—'
            elif dtype == 'date':
                summary = f"{s.get('min_date','—')} → {s.get('max_date','—')}"
            else:
                summary = '—'
            col_rows.append([
                h['name'][:32], dtype,
                f"{s.get('total',0):,}",
                f"{s.get('null_pct',0):.1f}%",
                str(s.get('unique_count','—')),
                summary,
            ])
        ct = Table(col_hdr + col_rows, colWidths=[4.5*cm, 2*cm, 1.7*cm, 1.4*cm, 1.4*cm, 6*cm])
        ct.setStyle(TableStyle([
            ('BACKGROUND',    (0, 0), (-1,  0), C_PURPLE_LIGHT),
            ('FONTNAME',      (0, 0), (-1,  0), 'Helvetica-Bold'),
            ('FONTSIZE',      (0, 0), (-1, -1), 7.5),
            ('ROWBACKGROUNDS',(0, 1), (-1, -1), [colors.white, C_LIGHT]),
            ('GRID',          (0, 0), (-1, -1), 0.3, C_BORDER),
            ('ALIGN',         (2, 0), (-1, -1), 'CENTER'),
            ('VALIGN',        (0, 0), (-1, -1), 'MIDDLE'),
            ('TOPPADDING',    (0, 0), (-1, -1), 4),
            ('BOTTOMPADDING', (0, 0), (-1, -1), 4),
            ('WORDWRAP',      (0, 0), (-1, -1), True),
        ]))
        st.append(ct)

        # Categorical pie charts (max 4 per sheet)
        cat_cols = [
            h for h in hdrs
            if h['dtype'] == 'categorical' and stats.get(h['name'], {}).get('top_values')
        ][:4]
        if cat_cols:
            st.append(Spacer(1, 0.4*cm))
            st.append(Paragraph('Category Distributions', S['h2']))
            for h in cat_cols:
                try:
                    img = Image(io.BytesIO(_categorical_chart(h['name'], stats[h['name']]['top_values'])),
                                width=10*cm, height=7*cm)
                    st.append(img); st.append(Spacer(1, 0.2*cm))
                except Exception:
                    pass

    # ── AI Analysis ──────────────────────────────────────────────────────────
    if ai_analysis and ai_analysis.strip():
        st.append(PageBreak())
        st.append(Paragraph('AI Executive Analysis', S['h1']))
        st.append(HRFlowable(width='100%', thickness=1, color=C_ACCENT))
        st.append(Spacer(1, 0.3*cm))
        for line in ai_analysis.split('\n'):
            stripped = line.strip()
            if not stripped:
                st.append(Spacer(1, 0.12*cm))
            elif stripped.startswith('### ') or stripped.startswith('## '):
                st.append(Paragraph(stripped.lstrip('#').strip(), S['h2']))
            elif stripped.startswith('# '):
                st.append(Paragraph(stripped.lstrip('#').strip(), S['h1']))
            elif stripped.startswith(('- ', '* ', '• ')):
                st.append(Paragraph(f'• {stripped[2:]}', S['bullet']))
            else:
                st.append(Paragraph(stripped, S['body']))

    doc.build(st)
    return buf.getvalue()
