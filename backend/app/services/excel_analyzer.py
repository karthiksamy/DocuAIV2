"""
excel_analyzer.py  (v2 — merged-cell aware)

Handles:
  • Merged cells (horizontal + vertical) — unmerged & values propagated
  • Multi-row / compound headers (title row + sub-header row)
  • Leading blank / title rows — skipped before header detection
  • Vertical merges in DATA rows — forward-filled automatically
  • Large files (10 000+ rows) — openpyxl unmerge + full pandas stats
  • CSV files
"""

from __future__ import annotations

import datetime as _dt
from typing import Any, Dict, List, Optional, Tuple

try:
    import pandas as pd
    import numpy as np
    _HAS_PANDAS = True
except ImportError:
    _HAS_PANDAS = False


# ── Safe JSON value ────────────────────────────────────────────────────────────

def _safe(val: Any) -> Any:
    if val is None:
        return None
    if isinstance(val, (_dt.datetime, _dt.date)):
        return val.isoformat()
    try:
        import numpy as np
        if isinstance(val, np.integer):
            return int(val)
        if isinstance(val, np.floating):
            f = float(val)
            return None if (f != f or f in (float('inf'), float('-inf'))) else f
        if isinstance(val, np.bool_):
            return bool(val)
        if isinstance(val, np.datetime64):
            ts = pd.Timestamp(val)
            return None if pd.isna(ts) else ts.isoformat()
    except ImportError:
        pass
    if isinstance(val, float) and (val != val or val in (float('inf'), float('-inf'))):
        return None
    return val


# ─────────────────────────────────────────────────────────────────────────────
# Step 1 — unmerge an openpyxl worksheet in place
#
#   Merged cells: pd.read_excel() writes the merge value only into the first
#   cell of the range; everything else becomes NaN.  We fix this before
#   converting to a DataFrame by propagating the top-left value to every cell
#   in each merged range.
# ─────────────────────────────────────────────────────────────────────────────

def _unmerge_ws(ws) -> List[List[Any]]:
    """
    Propagate merged-cell values and return the sheet as a 2-D list.
    Must be called on a worksheet opened with read_only=False.
    """
    # Snapshot ranges first — modifying merged_cells while iterating raises RuntimeError
    merge_ranges = list(ws.merged_cells.ranges)
    for rng in merge_ranges:
        fill_val = ws.cell(rng.min_row, rng.min_col).value
        ws.unmerge_cells(str(rng))
        for r in range(rng.min_row, rng.max_row + 1):
            for c in range(rng.min_col, rng.max_col + 1):
                ws.cell(r, c).value = fill_val
    return [[cell.value for cell in row] for row in ws.iter_rows()]


# ─────────────────────────────────────────────────────────────────────────────
# Step 2 — detect the actual header row
#
#   DGDE Excel files frequently have report titles, logos, or date stamps
#   in the first few rows.  We score each of the first 20 rows and pick the
#   one that looks most like a column-header row.
# ─────────────────────────────────────────────────────────────────────────────

def _header_score(row: List[Any], total_cols: int) -> float:
    non_null = [v for v in row if v is not None]
    if not non_null:
        return 0.0
    n = len(non_null)
    string_ratio = sum(1 for v in non_null if isinstance(v, str)) / n
    fill_ratio   = n / max(total_cols, 1)
    unique_ratio = len({str(v) for v in non_null}) / n

    # Section title rows (e.g. "Residential" unmerged across all cols) have very
    # low unique_ratio.  Penalise hard so they never outscore a real header row,
    # even when the real header contains numeric values (years, codes, etc.).
    if unique_ratio < 0.5 and n > 2:
        return unique_ratio * 0.3

    # Reduce string-ratio weight so numeric headers (years, codes) still rank well
    return string_ratio * 0.4 + fill_ratio * 0.3 + unique_ratio * 0.3


def _detect_header_row(rows: List[List[Any]]) -> int:
    if not rows:
        return 0
    total_cols = max((len(r) for r in rows[:20]), default=1)

    first_nonempty = next(
        (i for i, r in enumerate(rows[:20]) if any(v is not None for v in r)), 0
    )

    best_idx, best_score = first_nonempty, -1.0
    for i in range(first_nonempty, min(first_nonempty + 15, len(rows))):
        s = _header_score(rows[i], total_cols)
        if s > best_score:
            best_score, best_idx = s, i
    return best_idx


# ─────────────────────────────────────────────────────────────────────────────
# Step 3 — compound / multi-row header handling
#
#   Pattern:
#       Row A  | Land Details (merged 3 cols) | Financial (merged 2) |
#       Row B  | Field Office | Survey No | Area | Budget | Spent |
#
#   After unmerging, Row A shows repeated adjacent values.  We detect this
#   and combine the two rows:  "Land Details — Field Office", etc.
# ─────────────────────────────────────────────────────────────────────────────

def _has_horizontal_repeats(row: List[Any]) -> bool:
    """True when any two adjacent non-None cells share the same value."""
    prev = object()
    for v in row:
        if v is not None and v == prev:
            return True
        prev = v
    return False


def _is_numbering_row(row: List[Any]) -> bool:
    """True if this row is a sequential column-index row like 1, 2, 3 … 40.

    Requires at least 10 sequential integers starting from 0 or 1 so that
    small legitimate numeric headers (e.g. years "2020 2021 2022" or a
    3-column table with headers "1 2 3") are never misidentified.
    """
    non_null = [v for v in row if v is not None]
    if len(non_null) < 10:
        return False
    try:
        nums = [int(float(v)) for v in non_null]
        return nums[0] in (0, 1) and nums == list(range(nums[0], nums[0] + len(nums)))
    except (ValueError, TypeError):
        return False


def _combine_headers(
    rows: List[List[Any]], header_idx: int
) -> Tuple[List[str], int]:
    """
    Returns (normalised_column_names, data_start_row_index).
    Handles 2+ level compound headers and skips column-numbering rows.

    Government Excel files like RTRM/DGDE often have:
      Row A  — Main group headers (repeated values after unmerge)
      Row B  — Sub-column names
      Row C  — Another sub-level (e.g. "Yes/No", "If yes …")
      Row D  — Sequential column numbers (1 2 3 4 …)  ← must be skipped
    """
    total_cols = max((len(r) for r in rows[:header_idx + 6]), default=1)

    header_rows: List[List[Any]] = [rows[header_idx]]
    next_idx = header_idx + 1

    while next_idx < len(rows) and len(header_rows) < 5:
        candidate = rows[next_idx]
        non_null  = [v for v in candidate if v is not None]

        if not non_null:
            break

        # Always skip numbering rows; don't count them as a header level
        if _is_numbering_row(candidate):
            next_idx += 1
            continue

        string_ratio = sum(1 for v in non_null if isinstance(v, str)) / len(non_null)
        score        = _header_score(candidate, total_cols)

        # Stop when we hit what looks like actual data.
        # Data rows have a mix of a label string + numeric values → string_ratio ≤ 0.4.
        # True sub-header rows are mostly text (string_ratio > 0.5).
        # Purely numeric sub-headers (years, codes) have score > 0.5 and unique_ratio ≈ 1.
        if string_ratio < 0.5 and score < 0.5:
            break

        header_rows.append(candidate)
        next_idx += 1

    # Also skip a numbering row that directly precedes the data
    if next_idx < len(rows) and _is_numbering_row(rows[next_idx]):
        next_idx += 1

    if len(header_rows) == 1:
        return _normalise_headers(header_rows[0]), next_idx

    # Combine all collected header rows column-by-column
    n_cols = max(len(r) for r in header_rows)
    padded = [list(r) + [None] * (n_cols - len(r)) for r in header_rows]

    combined: List[Any] = []
    for col_idx in range(n_cols):
        parts: List[str] = []
        for level in padded:
            v = level[col_idx]
            if v is None:
                continue
            sv = str(v).strip()
            if sv in ('', 'None', 'nan'):
                continue
            # Skip duplicate adjacent parts (unmerge artefact)
            if parts and parts[-1] == sv:
                continue
            parts.append(sv)
        combined.append(' — '.join(parts) if parts else None)

    return _normalise_headers(combined), next_idx


def _normalise_headers(raw: List[Any]) -> List[str]:
    """Convert raw header values to clean, deduplicated strings."""
    seen: Dict[str, int] = {}
    out: List[str] = []
    for i, v in enumerate(raw):
        name = str(v).strip() if v is not None else ''
        if not name or name.lower() in ('none', 'nan'):
            name = f'Col{i + 1}'
        if name in seen:
            seen[name] += 1
            name = f'{name}.{seen[name]}'
        else:
            seen[name] = 0
        out.append(name)
    return out


# ─────────────────────────────────────────────────────────────────────────────
# Step 4 — forward-fill vertically merged data cells
#
#   A vertical merge looks like:
#       | Mumbai | 100 |
#       | NaN    | 200 |   ← "Mumbai" was merged across 3 rows
#       | NaN    | 300 |
#
#   We only ffill object/string columns with an isolated-NaN pattern
#   (5–90% nulls) to avoid corrupting genuinely sparse numeric columns.
# ─────────────────────────────────────────────────────────────────────────────

def _smart_ffill(df: "pd.DataFrame") -> "pd.DataFrame":
    for col in df.columns:
        s = df[col]
        total = len(s)
        if total == 0:
            continue
        null_pct = float(s.isna().sum()) / total
        if 0.05 < null_pct < 0.90 and str(s.dtype) == 'object':
            df[col] = s.ffill()
    return df


# ─────────────────────────────────────────────────────────────────────────────
# Column type inference + per-column statistics
# ─────────────────────────────────────────────────────────────────────────────

def _infer_dtype(series: "pd.Series") -> str:
    raw = str(series.dtype)
    if 'int'      in raw: return 'integer'
    if 'float'    in raw: return 'decimal'
    if 'datetime' in raw: return 'date'
    if 'bool'     in raw: return 'boolean'

    sample = series.dropna().head(30)
    try:
        pd.to_datetime(sample)
        if len(sample):
            return 'date'
    except Exception:
        pass
    try:
        pd.to_numeric(sample)
        if len(sample):
            return 'numeric'
    except Exception:
        pass
    n_valid = max(len(series.dropna()), 1)
    if series.nunique() / n_valid < 0.15 and series.nunique() < 60:
        return 'categorical'
    return 'text'


def _col_stats(series: "pd.Series", dtype: str) -> Dict[str, Any]:
    total      = len(series)
    null_count = int(series.isna().sum())
    out: Dict[str, Any] = {
        'total':        total,
        'null_count':   null_count,
        'null_pct':     round(null_count / total * 100, 1) if total else 0,
        'unique_count': int(series.nunique()),
    }
    if dtype in ('integer', 'decimal', 'numeric'):
        num = pd.to_numeric(series, errors='coerce').dropna()
        if len(num):
            out.update(
                mean=_safe(round(float(num.mean()), 2)),
                std=_safe(round(float(num.std()), 2)),
                min=_safe(num.min()), max=_safe(num.max()),
                q25=_safe(num.quantile(0.25)),
                median=_safe(num.quantile(0.50)),
                q75=_safe(num.quantile(0.75)),
                sum=_safe(round(float(num.sum()), 2)),
            )
    elif dtype in ('categorical', 'text'):
        top = series.value_counts().head(10)
        out['top_values'] = {str(k): int(v) for k, v in top.items()}
    elif dtype == 'date':
        dates = pd.to_datetime(series, errors='coerce').dropna()
        if len(dates):
            out['min_date'] = str(dates.min().date())
            out['max_date'] = str(dates.max().date())
    return out


# ─────────────────────────────────────────────────────────────────────────────
# Sheet parser — ties everything together
# ─────────────────────────────────────────────────────────────────────────────

def _parse_sheet(file_path: str, sheet_name: str) -> Dict[str, Any]:
    try:
        from openpyxl import load_workbook
        wb = load_workbook(file_path, read_only=False, data_only=True)
        ws = wb[sheet_name]
        raw_rows = _unmerge_ws(ws)
        wb.close()
    except Exception as exc:
        return _err_sheet(sheet_name, str(exc))

    if not raw_rows or all(all(v is None for v in r) for r in raw_rows):
        return _empty_sheet(sheet_name)

    header_idx          = _detect_header_row(raw_rows)
    headers, data_start = _combine_headers(raw_rows, header_idx)

    data_rows = [r for r in raw_rows[data_start:] if any(v is not None for v in r)]
    if not data_rows:
        return _empty_sheet(sheet_name)

    n_cols = len(headers)
    padded = [
        list(r[:n_cols]) + [None] * max(0, n_cols - len(r))
        for r in data_rows
    ]

    df = pd.DataFrame(padded, columns=headers)
    df = df.dropna(axis=1, how='all')       # remove pure-formatting empty columns
    headers = list(df.columns)

    df = _smart_ffill(df)                    # resolve vertical merges in data

    headers_info: List[Dict[str, str]] = []
    stats_map:    Dict[str, Any]       = {}
    for col in df.columns:
        dtype = _infer_dtype(df[col])
        if dtype in ('integer', 'decimal', 'numeric'):
            df[col] = pd.to_numeric(df[col], errors='coerce')
            dtype = 'integer' if 'int' in str(df[col].dtype) else 'decimal'
        headers_info.append({'name': str(col), 'dtype': dtype})
        stats_map[str(col)] = _col_stats(df[col], dtype)

    # 500-row preview; full-dataset queries use DuckDB (no row cap there)
    sample_data = [
        {str(c): _safe(row[c]) for c in df.columns}
        for _, row in df.head(500).iterrows()
    ]

    return {
        'sheet_name':  sheet_name,
        'row_count':   len(df),
        'col_count':   len(df.columns),
        'headers':     headers_info,
        'stats':       stats_map,
        'sample_data': sample_data,
        'parse_error': None,
    }


def _empty_sheet(name: str) -> Dict[str, Any]:
    return {'sheet_name': name, 'row_count': 0, 'col_count': 0,
            'headers': [], 'stats': {}, 'sample_data': [], 'parse_error': None}


def _err_sheet(name: str, msg: str) -> Dict[str, Any]:
    return {'sheet_name': name, 'row_count': 0, 'col_count': 0,
            'headers': [], 'stats': {}, 'sample_data': [], 'parse_error': msg}


# ─────────────────────────────────────────────────────────────────────────────
# CSV parser
# ─────────────────────────────────────────────────────────────────────────────

def _parse_csv(file_path: str) -> List[Dict[str, Any]]:
    try:
        df = pd.read_csv(file_path, low_memory=False)
        df = df.dropna(how='all').dropna(axis=1, how='all').reset_index(drop=True)

        headers_info: List[Dict[str, str]] = []
        stats_map:    Dict[str, Any]       = {}
        for col in df.columns:
            dtype = _infer_dtype(df[col])
            if dtype in ('integer', 'decimal', 'numeric'):
                df[col] = pd.to_numeric(df[col], errors='coerce')
                dtype = 'integer' if 'int' in str(df[col].dtype) else 'decimal'
            headers_info.append({'name': str(col), 'dtype': dtype})
            stats_map[str(col)] = _col_stats(df[col], dtype)

        sample_data = [
            {str(c): _safe(row[c]) for c in df.columns}
            for _, row in df.head(500).iterrows()
        ]
        return [{
            'sheet_name':  'Sheet1',
            'row_count':   len(df),
            'col_count':   len(df.columns),
            'headers':     headers_info,
            'stats':       stats_map,
            'sample_data': sample_data,
            'parse_error': None,
        }]
    except Exception as exc:
        return [_err_sheet('Sheet1', str(exc))]


# ─────────────────────────────────────────────────────────────────────────────
# Openpyxl-only fallback (no pandas installed)
# ─────────────────────────────────────────────────────────────────────────────

def _parse_openpyxl_fallback(file_path: str) -> List[Dict[str, Any]]:
    try:
        from openpyxl import load_workbook
        wb = load_workbook(file_path, read_only=False, data_only=True)
    except Exception as exc:
        return [_err_sheet('Error', str(exc))]

    results: List[Dict[str, Any]] = []
    for sn in wb.sheetnames:
        ws  = wb[sn]
        raw = _unmerge_ws(ws)
        if not raw:
            results.append(_empty_sheet(sn)); continue
        hi      = _detect_header_row(raw)
        headers = _normalise_headers(raw[hi])
        rows    = [r for r in raw[hi + 1:] if any(v is not None for v in r)]
        n       = len(headers)
        padded  = [list(r[:n]) + [None] * max(0, n - len(r)) for r in rows]
        sample  = [dict(zip(headers, [_safe(v) for v in row])) for row in padded[:500]]
        results.append({
            'sheet_name':  sn,
            'row_count':   len(padded),
            'col_count':   n,
            'headers':     [{'name': h, 'dtype': 'text'} for h in headers],
            'stats':       {},
            'sample_data': sample,
            'parse_error': None,
        })
    wb.close()
    return results


# ─────────────────────────────────────────────────────────────────────────────
# Public entry point
# ─────────────────────────────────────────────────────────────────────────────

def parse_excel_file(file_path: str) -> List[Dict[str, Any]]:
    """
    Parse all sheets of an Excel (.xlsx / .xls) or CSV file.

    Robustly handles real-world government Excel files that have:
      - Merged rows and columns  (horizontal + vertical merges)
      - Report titles / blank rows above the actual column headers
      - Two-level compound headers
      - Mixed data and subtotal rows
      - 10 000+ data rows (full-dataset stats; 500-row preview only)
    """
    if not _HAS_PANDAS:
        return _parse_openpyxl_fallback(file_path)

    if file_path.lower().endswith('.csv'):
        return _parse_csv(file_path)

    try:
        from openpyxl import load_workbook
        wb_peek     = load_workbook(file_path, read_only=True, data_only=True)
        sheet_names = wb_peek.sheetnames
        wb_peek.close()
    except Exception as exc:
        return [_err_sheet('Error', str(exc))]

    return [_parse_sheet(file_path, sn) for sn in sheet_names]


# ─────────────────────────────────────────────────────────────────────────────
# LLM prompt builder (used by the AI Insights tab)
# ─────────────────────────────────────────────────────────────────────────────

def build_analysis_prompt(
    sheet_name:  str,
    headers:     List[Dict[str, str]],
    stats:       Dict[str, Any],
    sample_data: List[Dict[str, Any]],
    question:    Optional[str] = None,
    context:     Optional[str] = None,
) -> str:
    col_summaries: List[str] = []
    for h in headers:
        name  = h['name']
        dtype = h['dtype']
        s     = stats.get(name, {})
        line  = (
            f"  • {name} [{dtype}]"
            f" — {s.get('null_pct', 0):.1f}% null,"
            f" {s.get('unique_count', '?')} unique"
        )
        if dtype in ('integer', 'decimal', 'numeric'):
            line += (
                f"; mean={s.get('mean', '?')}, min={s.get('min', '?')},"
                f" max={s.get('max', '?')}, sum={s.get('sum', '?')}"
            )
        elif dtype == 'categorical' and s.get('top_values'):
            top   = list(s['top_values'].items())[:5]
            line += '; top: ' + ', '.join(f'{k}({v})' for k, v in top)
        elif dtype == 'date':
            line += f"; {s.get('min_date', '?')} → {s.get('max_date', '?')}"
        col_summaries.append(line)

    first_col_stats = stats.get(headers[0]['name'], {}) if headers else {}
    total_rows      = first_col_stats.get('total', '?')
    sample_rows     = sample_data[:10]

    prompt = (
        f"You are an expert data analyst for DGDE (Directorate General of Defence Estates).\n\n"
        f"Sheet: {sheet_name}\n"
        f"Total rows: {total_rows}\n"
        f"Columns ({len(headers)}):\n"
        + '\n'.join(col_summaries)
        + f"\n\nSample data (first {len(sample_rows)} rows):\n{sample_rows}\n"
    )

    if context:
        prompt += f"\nContext: {context}\n"

    if question:
        prompt += f"\nQuestion: {question}\n\nProvide a precise, data-driven answer."
    else:
        prompt += (
            "\nProvide an executive-level analysis covering:\n"
            "1. Data quality (completeness, anomalies, merged-cell artefacts)\n"
            "2. Key findings and trends\n"
            "3. Field office comparisons (if applicable)\n"
            "4. Recommendations for DGDE decision-makers\n"
        )
    return prompt
