"""
duckdb_analyzer.py
------------------
DuckDB-based full-dataset analytics for Excel / CSV files.

Key capabilities:
  - run_sql()        Execute any SQL against a sheet (full dataset, no row cap)
  - build_sql_prompt()  Build an LLM prompt for text-to-SQL conversion
  - column_schema()  Fast schema introspection via DuckDB DESCRIBE

The sheet is always exposed as the DuckDB table name `data`.
pandas is used only for the initial read; all analytics run through DuckDB.
"""
from __future__ import annotations

import json
from typing import Any, Dict, List

import duckdb
import pandas as pd


# ── Helpers ───────────────────────────────────────────────────────────────────

def _safe_val(v: Any) -> Any:
    if isinstance(v, float) and (v != v or v in (float("inf"), float("-inf"))):
        return None
    try:
        import numpy as np  # noqa: F401
        if isinstance(v, (np.integer,)):
            return int(v)
        if isinstance(v, (np.floating,)):
            return None if float(v) != float(v) else float(v)
        if isinstance(v, np.bool_):
            return bool(v)
    except ImportError:
        pass
    return v


def _load_df(file_path: str, sheet_name: str) -> pd.DataFrame:
    """
    Load a sheet into a DataFrame with full merged-cell resolution.
    Uses the same unmerge + header-detection logic as excel_analyzer.py so
    that SQL column names match what the Stats / Data tabs show.
    """
    if file_path.lower().endswith(".csv"):
        return pd.read_csv(file_path, low_memory=False)

    # Use the merged-cell-aware parser from excel_analyzer
    from app.services.excel_analyzer import (
        _unmerge_ws, _detect_header_row, _combine_headers, _smart_ffill,
    )
    from openpyxl import load_workbook

    wb = load_workbook(file_path, read_only=False, data_only=True)
    ws = wb[sheet_name]
    raw_rows = _unmerge_ws(ws)
    wb.close()

    if not raw_rows:
        return pd.DataFrame()

    header_idx, = (_detect_header_row(raw_rows),)
    headers, data_start = _combine_headers(raw_rows, header_idx)

    data_rows = [r for r in raw_rows[data_start:] if any(v is not None for v in r)]
    if not data_rows:
        return pd.DataFrame(columns=headers)

    n_cols = len(headers)
    padded = [list(r[:n_cols]) + [None] * max(0, n_cols - len(r)) for r in data_rows]

    df = pd.DataFrame(padded, columns=headers)
    df = df.dropna(axis=1, how='all')
    df = _smart_ffill(df)
    # Coerce obvious numeric columns
    for col in df.columns:
        df[col] = pd.to_numeric(df[col], errors='ignore')
    return df


# ── SQL execution ─────────────────────────────────────────────────────────────

def run_sql(
    file_path: str,
    sheet_name: str,
    sql: str,
    row_limit: int = 500,
) -> Dict[str, Any]:
    """
    Execute a SQL query against an Excel/CSV sheet.
    The sheet is registered as the DuckDB table `data`.
    Results are capped at `row_limit` rows.
    """
    try:
        df = _load_df(file_path, sheet_name)
    except Exception as exc:
        return {"columns": [], "rows": [], "row_count": 0, "error": f"File read error: {exc}"}

    try:
        with duckdb.connect(":memory:") as con:
            con.register("data", df)
            result_df = con.execute(sql).df()
    except Exception as exc:
        return {"columns": [], "rows": [], "row_count": 0, "error": str(exc)}

    total = len(result_df)
    result_df = result_df.head(row_limit)

    rows = [
        {k: _safe_val(v) for k, v in row.items()}
        for _, row in result_df.iterrows()
    ]
    return {
        "columns": list(result_df.columns),
        "rows": rows,
        "row_count": total,
        "truncated": total > row_limit,
        "error": None,
    }


# ── Schema introspection ──────────────────────────────────────────────────────

def column_schema(file_path: str, sheet_name: str) -> List[Dict[str, str]]:
    """Return DuckDB-inferred column names and types for the sheet."""
    try:
        df = _load_df(file_path, sheet_name)
        with duckdb.connect(":memory:") as con:
            con.register("data", df)
            rows = con.execute("DESCRIBE data").fetchall()
        return [{"name": r[0], "db_type": r[1]} for r in rows]
    except Exception:
        return []


# ── Text-to-SQL prompt builder ────────────────────────────────────────────────

def build_sql_prompt(headers: List[Dict[str, str]], question: str) -> str:
    """
    Build an LLM prompt that asks the model to generate a DuckDB SQL query
    for the given question.  The model should return only the raw SQL.
    """
    col_lines = "\n".join(
        f'  "{h["name"]}"  -- {h.get("dtype", "text")}'
        for h in headers
    )
    return (
        "You are a DuckDB SQL expert helping a government data analyst.\n"
        "The table is named `data` with these columns:\n"
        f"{col_lines}\n\n"
        f'Write a single DuckDB SQL query to answer:\n"{question}"\n\n'
        "Rules:\n"
        "- Double-quote column names that contain spaces or special characters\n"
        "- Use aggregations (SUM, AVG, COUNT, GROUP BY, ORDER BY) where appropriate\n"
        "- Do NOT add a LIMIT clause — it will be added automatically\n"
        "- Return ONLY the raw SQL query, no markdown code fences, no explanation\n\n"
        "SQL:"
    )


# ── Quick aggregate profile (used by the Charts endpoint) ────────────────────

def quick_profile(file_path: str, sheet_name: str, numeric_cols: List[str]) -> Dict[str, Any]:
    """
    Return a compact per-column aggregate summary for charting.
    Only numeric columns are included.
    """
    if not numeric_cols:
        return {}

    try:
        df = _load_df(file_path, sheet_name)
        with duckdb.connect(":memory:") as con:
            con.register("data", df)
            profile: Dict[str, Any] = {}
            for col in numeric_cols:
                qcol = f'"{col}"'
                row = con.execute(
                    f"SELECT COUNT({qcol}), AVG({qcol}), MIN({qcol}), MAX({qcol}), SUM({qcol}) "
                    f"FROM data WHERE {qcol} IS NOT NULL"
                ).fetchone()
                if row and row[0]:
                    profile[col] = {
                        "count": int(row[0]),
                        "mean": round(float(row[1] or 0), 2),
                        "min": _safe_val(row[2]),
                        "max": _safe_val(row[3]),
                        "sum": round(float(row[4] or 0), 2),
                    }
        return profile
    except Exception:
        return {}


# ── Cross-file aggregation ────────────────────────────────────────────────────

def aggregate_sheets(
    file_sheets: list,  # [{file_path, sheet_name, label}, ...]
    sql: str,
    row_limit: int = 500,
) -> dict:
    """
    Load multiple Excel/CSV sheets into a single DuckDB connection.
    Each sheet is registered as data_0, data_1, …  A combined view 'data' is
    created via UNION ALL (columns are aligned by name; missing columns → NULL).
    The SQL query runs against 'data' (or any data_N table directly).

    Every row has an extra column `_source` = the sheet label.
    """
    if not file_sheets:
        return {"columns": [], "rows": [], "row_count": 0, "error": "No datasets selected."}

    frames = []
    for entry in file_sheets:
        try:
            df = _load_df(entry["file_path"], entry["sheet_name"])
            df["_source"] = entry.get("label", entry["sheet_name"])
            frames.append(df)
        except Exception as exc:
            return {"columns": [], "rows": [], "row_count": 0,
                    "error": f"Could not load '{entry.get('label', entry['sheet_name'])}': {exc}"}

    # Align all frames to a common column set (outer join on columns)
    all_cols = []
    seen_cols: set = set()
    for df in frames:
        for c in df.columns:
            if c not in seen_cols:
                all_cols.append(c)
                seen_cols.add(c)

    aligned = []
    for df in frames:
        for c in all_cols:
            if c not in df.columns:
                df[c] = None
        aligned.append(df[all_cols])

    try:
        import duckdb
        with duckdb.connect(":memory:") as con:
            for i, df in enumerate(aligned):
                con.register(f"data_{i}", df)
            # Build UNION ALL view
            union_sql = " UNION ALL ".join(f"SELECT * FROM data_{i}" for i in range(len(aligned)))
            con.execute(f"CREATE VIEW data AS {union_sql}")
            result_df = con.execute(sql).df()
    except Exception as exc:
        return {"columns": [], "rows": [], "row_count": 0, "error": str(exc)}

    total     = len(result_df)
    result_df = result_df.head(row_limit)
    rows      = [{k: _safe_val(v) for k, v in row.items()} for _, row in result_df.iterrows()]
    return {
        "columns":   list(result_df.columns),
        "rows":      rows,
        "row_count": total,
        "truncated": total > row_limit,
        "error":     None,
        "source_count": len(frames),
    }


def build_aggregate_sql_prompt(shared_columns: list, labels: list, question: str) -> str:
    """Build an LLM prompt for text-to-SQL over the aggregated 'data' view."""
    col_lines = "\n".join(f'  "{c}"' for c in shared_columns)
    sources   = ", ".join(f'"{l}"' for l in labels)
    return (
        "You are a DuckDB SQL expert helping a DGDE government analyst.\n\n"
        "Multiple Excel files have been combined into a single DuckDB view named `data`.\n"
        f"The `_source` column identifies which file each row came from: {sources}\n\n"
        f"Shared columns:\n{col_lines}\n\n"
        f'Write a single DuckDB SQL query to answer:\n"{question}"\n\n'
        "Rules:\n"
        "- Use `_source` to group by division/file when comparing across files\n"
        "- Double-quote column names that contain spaces\n"
        "- Do NOT add a LIMIT clause\n"
        "- Return ONLY the raw SQL, no markdown fences, no explanation\n\n"
        "SQL:"
    )
