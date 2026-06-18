"""
code_executor.py
----------------
Sandboxed execution of AI-generated pandas / matplotlib analysis code.

How it works:
  1. Caller passes a natural-language instruction (and optionally pre-written code).
  2. build_code_prompt() constructs an LLM prompt asking for executable Python.
  3. execute_code() wraps the code in a preamble that:
       - loads the DataFrame from the Excel/CSV file
       - patches plt.show() to capture figures as base64 PNGs
  4. The wrapped script runs in a subprocess with a hard timeout.
  5. Returns: {output, charts, error, code}

Security notes:
  - Runs in a subprocess (process-level isolation, not container-level).
  - Suitable for a trusted internal on-premises deployment like DGDE.
  - Do NOT expose this endpoint to untrusted users on a public network.
"""
from __future__ import annotations

import asyncio
import json
import os
import sys
import tempfile
from typing import Any, Dict, List

EXEC_TIMEOUT_S: int = 30
MAX_OUTPUT_CHARS: int = 20_000

# ── Script wrapper ────────────────────────────────────────────────────────────

_PREAMBLE = """\
import warnings; warnings.filterwarnings('ignore')
import pandas as pd
import numpy as np
import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt
import io, base64, json

_captured_figs: list = []

def _capture_fig(fig=None):
    _f = fig or plt.gcf()
    _buf = io.BytesIO()
    _f.savefig(_buf, format='png', dpi=130, bbox_inches='tight', facecolor='white')
    _buf.seek(0)
    _captured_figs.append(base64.b64encode(_buf.read()).decode('utf-8'))
    plt.close(_f)

plt.show = lambda: _capture_fig()
"""

_POSTAMBLE = """\

# Flush any figures that were never shown
for _fn in plt.get_fignums():
    _capture_fig(plt.figure(_fn))

import sys as _sys
_sys.stdout.write('\\n__FIGS__' + json.dumps(_captured_figs) + '\\n')
"""


def _df_load_stmt(file_path: str, sheet_name: str) -> str:
    """
    Emit a Python snippet that loads the DataFrame with full merged-cell
    resolution (same logic as excel_analyzer) so the `df` inside the
    execution sandbox matches what the UI shows.
    """
    if file_path.lower().endswith(".csv"):
        return f"df = pd.read_csv({file_path!r}, low_memory=False)"
    # Inline the unmerge steps rather than importing a service module,
    # so the subprocess is fully self-contained.
    return f"""\
import sys as _sys
_sys.path.insert(0, '/app')
from app.services.excel_analyzer import (
    _unmerge_ws, _detect_header_row, _combine_headers, _smart_ffill,
)
from openpyxl import load_workbook as _load_workbook
_wb = _load_workbook({file_path!r}, read_only=False, data_only=True)
_ws = _wb[{sheet_name!r}]
_raw = _unmerge_ws(_ws)
_wb.close()
_hi = _detect_header_row(_raw)
_headers, _ds = _combine_headers(_raw, _hi)
_rows = [r for r in _raw[_ds:] if any(v is not None for v in r)]
_n = len(_headers)
_padded = [list(r[:_n]) + [None]*max(0,_n-len(r)) for r in _rows]
df = pd.DataFrame(_padded, columns=_headers)
df = df.dropna(axis=1, how='all')
df = _smart_ffill(df)
for _c in df.columns:
    df[_c] = pd.to_numeric(df[_c], errors='ignore')
del _sys, _wb, _ws, _raw, _hi, _headers, _ds, _rows, _n, _padded, _c
"""


# ── Main executor ─────────────────────────────────────────────────────────────

async def execute_code(
    file_path: str,
    sheet_name: str,
    code: str,
) -> Dict[str, Any]:
    """
    Run `code` in a subprocess with a timeout.
    Returns: {output, charts (list of base64 PNG), error, code}
    """
    script = (
        _PREAMBLE
        + "\n"
        + _df_load_stmt(file_path, sheet_name)
        + "\n\n"
        + code
        + "\n\n"
        + _POSTAMBLE
    )

    fd, tmp_path = tempfile.mkstemp(suffix=".py", prefix="da_exec_")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            fh.write(script)

        proc = await asyncio.create_subprocess_exec(
            sys.executable, tmp_path,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )
        try:
            raw_out, raw_err = await asyncio.wait_for(
                proc.communicate(), timeout=EXEC_TIMEOUT_S
            )
        except asyncio.TimeoutError:
            proc.kill()
            return {
                "output": "",
                "charts": [],
                "error": f"Execution timed out after {EXEC_TIMEOUT_S} s.",
                "code": code,
            }
    finally:
        try:
            os.unlink(tmp_path)
        except OSError:
            pass

    stdout_text = raw_out.decode("utf-8", errors="replace")
    stderr_text = raw_err.decode("utf-8", errors="replace").strip()

    # Extract base64-encoded figures from the sentinel line
    charts: List[str] = []
    output_lines: List[str] = []
    for line in stdout_text.splitlines():
        if line.startswith("__FIGS__"):
            try:
                charts = json.loads(line[8:])
            except Exception:
                pass
        else:
            output_lines.append(line)

    output = "\n".join(output_lines).strip()[:MAX_OUTPUT_CHARS]
    error = stderr_text[:5000] if proc.returncode != 0 else None

    return {"output": output, "charts": charts, "error": error, "code": code}


# ── LLM prompt for code generation ───────────────────────────────────────────

def build_code_prompt(
    headers: List[Dict[str, str]],
    sheet_name: str,
    instruction: str,
) -> str:
    """
    Build a prompt asking the LLM to generate executable pandas analysis code.
    The DataFrame is available as `df` inside the execution environment.
    """
    col_desc = "\n".join(
        f"  df[{h['name']!r}]  # {h.get('dtype', 'text')}"
        for h in headers
    )
    return (
        "You are a Python data analyst writing code for DGDE (Defence Estates) field-office data.\n\n"
        f'The DataFrame `df` is loaded from sheet "{sheet_name}" with these columns:\n'
        f"{col_desc}\n\n"
        f"Task: {instruction}\n\n"
        "Rules:\n"
        "1. Use `df` directly — it is already loaded, do NOT call pd.read_excel() or pd.read_csv()\n"
        "2. Print results and summaries with print()\n"
        "3. Create charts with matplotlib — call plt.show() after each figure to capture it\n"
        "4. Do NOT import pandas, numpy, or matplotlib — they are already available\n"
        "5. Write concise, readable code with brief inline comments\n"
        "6. Return ONLY executable Python code — no markdown fences, no explanation text\n\n"
        "Code:"
    )
