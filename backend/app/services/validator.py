"""
validator.py
Evaluates user-defined data validation rules against a full Excel/CSV dataset.
Rules are evaluated against the complete DataFrame (not just the 500-row sample).
"""
from __future__ import annotations

import re
from typing import Any, Dict, List, Optional

from app.services.excel_analyzer import parse_excel_file


# ── Rule types ────────────────────────────────────────────────────────────────

RULE_TYPES = {
    'not_null':       'No null / empty values',
    'min_value':      'Numeric value ≥ threshold',
    'max_value':      'Numeric value ≤ threshold',
    'allowed_values': 'Value must be one of a fixed list',
    'regex':          'Value must match a regular expression',
    'unique':         'All values must be unique (no duplicates)',
    'date_range':     'Date must fall within a start–end range',
}


def _describe_rule(rule: Dict) -> str:
    rt = rule['rule_type']
    p  = rule.get('params', {})
    if rt == 'not_null':       return 'No null values'
    if rt == 'min_value':      return f'≥ {p.get("threshold")}'
    if rt == 'max_value':      return f'≤ {p.get("threshold")}'
    if rt == 'allowed_values': return f'One of: {", ".join(str(v) for v in p.get("values",[]))}'
    if rt == 'regex':          return f'Matches /{p.get("pattern")}/'
    if rt == 'unique':         return 'Unique values only'
    if rt == 'date_range':     return f'{p.get("start")} → {p.get("end")}'
    return rt


# ── Per-rule evaluation ────────────────────────────────────────────────────────

def _eval_rule(series, rule_type: str, params: dict) -> Dict[str, Any]:
    """
    Evaluate a single rule against a pandas Series.
    Returns {pass_count, fail_count, fail_rows (first 20 0-based indices), sample_values}.
    """
    import pandas as pd

    total  = len(series)
    failed_mask = pd.Series([False] * total)

    if rule_type == 'not_null':
        failed_mask = series.isna() | (series.astype(str).str.strip() == '')

    elif rule_type == 'min_value':
        threshold = float(params.get('threshold', 0))
        num = pd.to_numeric(series, errors='coerce')
        failed_mask = num.isna() | (num < threshold)

    elif rule_type == 'max_value':
        threshold = float(params.get('threshold', 0))
        num = pd.to_numeric(series, errors='coerce')
        failed_mask = num.isna() | (num > threshold)

    elif rule_type == 'allowed_values':
        allowed = [str(v).strip().lower() for v in params.get('values', [])]
        if allowed:
            failed_mask = ~series.fillna('').astype(str).str.strip().str.lower().isin(allowed)

    elif rule_type == 'regex':
        pattern = params.get('pattern', '')
        try:
            rx = re.compile(pattern, re.IGNORECASE)
            failed_mask = ~series.fillna('').astype(str).str.match(rx)
        except re.error:
            return {'error': f'Invalid regex: {pattern}', 'pass_count': 0, 'fail_count': total, 'fail_rows': [], 'sample_values': []}

    elif rule_type == 'unique':
        dupes = series.duplicated(keep=False)
        failed_mask = dupes & series.notna()

    elif rule_type == 'date_range':
        start = params.get('start')
        end   = params.get('end')
        dates = pd.to_datetime(series, errors='coerce')
        failed_mask = dates.isna()
        if start:
            failed_mask |= dates < pd.to_datetime(start)
        if end:
            failed_mask |= dates > pd.to_datetime(end)

    fail_indices = failed_mask[failed_mask].index.tolist()
    fail_count   = len(fail_indices)
    pass_count   = total - fail_count
    sample_vals  = [str(series.iloc[i]) for i in fail_indices[:20]]

    return {
        'pass_count':    pass_count,
        'fail_count':    fail_count,
        'fail_rows':     [int(i) for i in fail_indices[:20]],
        'sample_values': sample_vals,
        'error':         None,
    }


# ── Full validation run ────────────────────────────────────────────────────────

def validate_sheet(
    file_path:  str,
    sheet_name: str,
    rules:      List[Dict[str, Any]],  # [{column_name, rule_type, params, id?}, ...]
) -> Dict[str, Any]:
    """
    Run all rules against the full dataset for `sheet_name`.
    Returns a validation report dict.
    """
    import pandas as pd
    from app.services.excel_analyzer import (
        _unmerge_ws, _detect_header_row, _combine_headers, _smart_ffill,
    )

    if not rules:
        return {'quality_score': 100.0, 'total_rows': 0, 'results': [], 'summary': 'No rules defined.'}

    # Load the full DataFrame using the merged-cell-aware parser
    if file_path.lower().endswith('.csv'):
        df = pd.read_csv(file_path, low_memory=False)
    else:
        from openpyxl import load_workbook
        wb     = load_workbook(file_path, read_only=False, data_only=True)
        ws     = wb[sheet_name]
        from app.services.excel_analyzer import _unmerge_ws, _detect_header_row, _combine_headers, _smart_ffill
        raw    = _unmerge_ws(ws)
        wb.close()
        hi     = _detect_header_row(raw)
        hdrs, ds = _combine_headers(raw, hi)
        data_rows = [r for r in raw[ds:] if any(v is not None for v in r)]
        n = len(hdrs)
        padded = [list(r[:n]) + [None]*max(0, n-len(r)) for r in data_rows]
        df = pd.DataFrame(padded, columns=hdrs)
        df = df.dropna(axis=1, how='all')
        df = _smart_ffill(df)

    total_rows = len(df)
    results    = []
    pass_total = 0
    check_total = 0

    for rule in rules:
        col   = rule.get('column_name', '')
        rt    = rule.get('rule_type', '')
        parms = rule.get('params', {})

        if col not in df.columns:
            results.append({
                'rule_id':     rule.get('id'),
                'column_name': col,
                'rule_type':   rt,
                'description': _describe_rule(rule),
                'error':       f'Column "{col}" not found in sheet',
                'pass_count':  0,
                'fail_count':  total_rows,
                'fail_rows':   [],
                'sample_values': [],
                'pass_pct':    0.0,
            })
            check_total += total_rows
            continue

        r = _eval_rule(df[col], rt, parms)
        pass_pct = round(r['pass_count'] / total_rows * 100, 1) if total_rows else 100.0
        results.append({
            'rule_id':     rule.get('id'),
            'column_name': col,
            'rule_type':   rt,
            'description': _describe_rule(rule),
            **r,
            'pass_pct':    pass_pct,
        })
        pass_total  += r['pass_count']
        check_total += total_rows

    quality_score = round(pass_total / check_total * 100, 1) if check_total else 100.0
    return {
        'quality_score': quality_score,
        'total_rows':    total_rows,
        'results':       results,
        'summary':       _summary_text(quality_score, results),
    }


def _summary_text(score: float, results: list) -> str:
    if score >= 95:
        verdict = 'Excellent data quality'
    elif score >= 80:
        verdict = 'Good data quality with minor issues'
    elif score >= 60:
        verdict = 'Moderate data quality — review flagged columns'
    else:
        verdict = 'Poor data quality — significant issues found'
    failing = [r for r in results if r.get('fail_count', 0) > 0]
    if not failing:
        return f'{verdict}. All rules passed.'
    top = sorted(failing, key=lambda x: x.get('fail_count', 0), reverse=True)[:3]
    cols = ', '.join(f'"{r["column_name"]}"' for r in top)
    return f'{verdict}. Most violations in: {cols}.'
