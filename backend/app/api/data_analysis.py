"""
data_analysis.py
----------------
AI-powered Excel / CSV data analysis for DGDE field-office reporting.

Endpoints:
  POST   /api/data-analysis/upload                        Upload & parse
  GET    /api/data-analysis/                              List datasets
  GET    /api/data-analysis/{id}                          Dataset + sheet list
  GET    /api/data-analysis/{id}/sheets/{name}/data       Paginated row preview
  GET    /api/data-analysis/{id}/sheets/{name}/stats      Column statistics
  POST   /api/data-analysis/{id}/analyze                  AI analysis (SSE stream)
  POST   /api/data-analysis/compare                       Side-by-side comparison
  DELETE /api/data-analysis/{id}                          Delete dataset
"""

from __future__ import annotations

import asyncio
import json
import os
import uuid
from typing import Any, Dict, List, Optional

import httpx
import structlog
from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from fastapi.responses import StreamingResponse
from pydantic import BaseModel
from sqlalchemy import and_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api._sse import err_event
from app.core.config import settings
from app.core.database import get_db
from app.core.runtime_config import runtime_cfg
from app.core.security import get_current_user
from app.models.data_analysis import ExcelDataset, ExcelSheet
from app.models.user import User
from app.services.excel_analyzer import build_analysis_prompt, parse_excel_file
from app.services.duckdb_analyzer import run_sql, build_sql_prompt
from app.services.code_executor import execute_code, build_code_prompt

router = APIRouter()
logger = structlog.get_logger()

_ALLOWED = {"xlsx", "xls", "csv"}


# ── Upload ────────────────────────────────────────────────────────────────────

@router.post("/upload")
async def upload_dataset(
    file: UploadFile = File(...),
    division_id: Optional[int] = Form(None),
    description: Optional[str] = Form(None),
    tags: Optional[str] = Form(None),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    ext = file.filename.rsplit(".", 1)[-1].lower() if "." in file.filename else ""
    if ext not in _ALLOWED:
        raise HTTPException(400, f"Unsupported format. Allowed: {', '.join(sorted(_ALLOWED))}")

    os.makedirs(settings.UPLOAD_DIR, exist_ok=True)
    safe_name = f"da_{uuid.uuid4().hex}.{ext}"
    file_path = os.path.join(settings.UPLOAD_DIR, safe_name)

    content = await file.read()
    with open(file_path, "wb") as fh:
        fh.write(content)

    try:
        sheets_data = await asyncio.to_thread(parse_excel_file, file_path)
    except Exception as exc:
        os.unlink(file_path)
        raise HTTPException(500, f"Parse error: {exc}")

    # Resolve tags
    tag_list: List[str] = []
    if tags:
        try:
            tag_list = json.loads(tags)
        except Exception:
            tag_list = [t.strip() for t in tags.split(",") if t.strip()]

    dataset = ExcelDataset(
        owner_id=current_user.id,
        division_id=division_id,
        original_filename=file.filename,
        file_path=file_path,
        file_size=len(content),
        sheet_count=len(sheets_data),
        description=description,
        tags=tag_list,
    )
    db.add(dataset)
    await db.flush()

    for sd in sheets_data:
        db.add(
            ExcelSheet(
                dataset_id=dataset.id,
                sheet_name=sd["sheet_name"],
                row_count=sd.get("row_count", 0),
                col_count=sd.get("col_count", 0),
                headers=sd.get("headers", []),
                stats=sd.get("stats", {}),
                sample_data=sd.get("sample_data", []),
                parse_error=sd.get("parse_error"),
            )
        )

    await db.commit()
    await db.refresh(dataset)

    return {
        "id": dataset.id,
        "original_filename": dataset.original_filename,
        "file_size": dataset.file_size,
        "sheet_count": dataset.sheet_count,
        "sheets": [
            {
                "sheet_name": sd["sheet_name"],
                "row_count": sd.get("row_count", 0),
                "col_count": sd.get("col_count", 0),
            }
            for sd in sheets_data
        ],
    }


# ── List ──────────────────────────────────────────────────────────────────────

@router.get("/")
async def list_datasets(
    division_id: Optional[int] = None,
    skip: int = 0,
    limit: int = 50,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    filters = [ExcelDataset.owner_id == current_user.id]
    if division_id:
        filters.append(ExcelDataset.division_id == division_id)

    result = await db.execute(
        select(ExcelDataset)
        .where(and_(*filters))
        .order_by(ExcelDataset.created_at.desc())
        .offset(skip)
        .limit(limit)
    )
    rows = result.scalars().all()
    return [
        {
            "id": d.id,
            "original_filename": d.original_filename,
            "file_size": d.file_size,
            "sheet_count": d.sheet_count,
            "division_id": d.division_id,
            "description": d.description,
            "tags": d.tags or [],
            "created_at": d.created_at.isoformat() if d.created_at else None,
        }
        for d in rows
    ]


# ── Get dataset ───────────────────────────────────────────────────────────────

@router.get("/{dataset_id}")
async def get_dataset(
    dataset_id: int,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    dataset = await _get_owned_dataset(dataset_id, current_user.id, db)
    sheets_res = await db.execute(
        select(ExcelSheet).where(ExcelSheet.dataset_id == dataset_id)
    )
    sheets = sheets_res.scalars().all()
    return {
        "id": dataset.id,
        "original_filename": dataset.original_filename,
        "file_size": dataset.file_size,
        "sheet_count": dataset.sheet_count,
        "division_id": dataset.division_id,
        "description": dataset.description,
        "tags": dataset.tags or [],
        "created_at": dataset.created_at.isoformat() if dataset.created_at else None,
        "sheets": [
            {
                "id": s.id,
                "sheet_name": s.sheet_name,
                "row_count": s.row_count,
                "col_count": s.col_count,
                "headers": s.headers or [],
                "parse_error": s.parse_error,
            }
            for s in sheets
        ],
    }


# ── Sheet data preview ────────────────────────────────────────────────────────

@router.get("/{dataset_id}/sheets/{sheet_name}/data")
async def get_sheet_data(
    dataset_id: int,
    sheet_name: str,
    page: int = 1,
    page_size: int = 50,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    await _get_owned_dataset(dataset_id, current_user.id, db)
    sheet = await _get_sheet(dataset_id, sheet_name, db)
    data = sheet.sample_data or []
    start = (page - 1) * page_size
    return {
        "total": sheet.row_count,
        "page": page,
        "page_size": page_size,
        "rows": data[start : start + page_size],
        "headers": sheet.headers or [],
    }


# ── Sheet statistics ──────────────────────────────────────────────────────────

@router.get("/{dataset_id}/sheets/{sheet_name}/stats")
async def get_sheet_stats(
    dataset_id: int,
    sheet_name: str,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    await _get_owned_dataset(dataset_id, current_user.id, db)
    sheet = await _get_sheet(dataset_id, sheet_name, db)
    return {
        "sheet_name": sheet.sheet_name,
        "row_count": sheet.row_count,
        "col_count": sheet.col_count,
        "headers": sheet.headers or [],
        "stats": sheet.stats or {},
    }


# ── AI Analysis (SSE streaming) ───────────────────────────────────────────────

class AnalyzeRequest(BaseModel):
    sheet_name: str
    question: Optional[str] = None
    context: Optional[str] = None
    model: Optional[str] = None


@router.post("/{dataset_id}/analyze")
async def analyze_dataset(
    dataset_id: int,
    req: AnalyzeRequest,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    await _get_owned_dataset(dataset_id, current_user.id, db)
    sheet = await _get_sheet(dataset_id, req.sheet_name, db)

    model = req.model or runtime_cfg.default_model or "llama3.2"
    prompt = build_analysis_prompt(
        sheet_name=req.sheet_name,
        headers=sheet.headers or [],
        stats=sheet.stats or {},
        sample_data=sheet.sample_data or [],
        question=req.question,
        context=req.context,
    )

    async def _stream():
        url = f"{settings.OLLAMA_HOST}/api/chat"
        payload = {
            "model": model,
            "messages": [{"role": "user", "content": prompt}],
            "stream": True,
        }
        try:
            async with httpx.AsyncClient(timeout=300) as client:
                async with client.stream("POST", url, json=payload) as resp:
                    if resp.status_code != 200:
                        yield err_event(f"LLM returned {resp.status_code}")
                        return
                    async for line in resp.aiter_lines():
                        if not line:
                            continue
                        try:
                            chunk = json.loads(line)
                            token = chunk.get("message", {}).get("content", "")
                            if token:
                                yield f"data: {json.dumps({'type': 'token', 'content': token})}\n\n"
                            if chunk.get("done"):
                                yield f"data: {json.dumps({'type': 'done'})}\n\n"
                                return
                        except Exception:
                            pass
        except Exception as exc:
            yield err_event(str(exc))

    return StreamingResponse(_stream(), media_type="text/event-stream")


# ── Cross-dataset comparison ──────────────────────────────────────────────────

class CompareRequest(BaseModel):
    dataset_ids: List[int]
    sheet_name: Optional[str] = None
    columns: Optional[List[str]] = None


@router.post("/compare")
async def compare_datasets(
    req: CompareRequest,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    if len(req.dataset_ids) < 2:
        raise HTTPException(400, "Provide at least 2 dataset IDs to compare.")

    items: List[Dict[str, Any]] = []
    for did in req.dataset_ids:
        ds_res = await db.execute(
            select(ExcelDataset).where(
                ExcelDataset.id == did, ExcelDataset.owner_id == current_user.id
            )
        )
        dataset = ds_res.scalar_one_or_none()
        if not dataset:
            continue

        sheet_q = select(ExcelSheet).where(ExcelSheet.dataset_id == did)
        if req.sheet_name:
            sheet_q = sheet_q.where(ExcelSheet.sheet_name == req.sheet_name)
        sheet_res = await db.execute(sheet_q.limit(1))
        sheet = sheet_res.scalar_one_or_none()
        if not sheet:
            continue

        headers = sheet.headers or []
        stats = sheet.stats or {}
        if req.columns:
            headers = [h for h in headers if h["name"] in req.columns]
            stats = {k: v for k, v in stats.items() if k in req.columns}

        items.append(
            {
                "dataset_id": did,
                "filename": dataset.original_filename,
                "sheet_name": sheet.sheet_name,
                "row_count": sheet.row_count,
                "headers": headers,
                "stats": stats,
            }
        )

    return {"comparisons": items}


# ── DuckDB SQL query ──────────────────────────────────────────────────────────

class QueryRequest(BaseModel):
    sheet_name: str
    sql: Optional[str] = None        # run directly if provided
    question: Optional[str] = None   # auto-generate SQL from NL if no sql
    model: Optional[str] = None
    row_limit: int = 500


@router.post("/{dataset_id}/query")
async def query_dataset(
    dataset_id: int,
    req: QueryRequest,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """
    Execute a SQL query against the full dataset using DuckDB.
    If `sql` is blank, auto-generate SQL from `question` via the LLM first.
    """
    dataset = await _get_owned_dataset(dataset_id, current_user.id, db)
    sheet = await _get_sheet(dataset_id, req.sheet_name, db)

    sql = req.sql

    # Generate SQL from natural language if no SQL was supplied
    if not sql:
        if not req.question:
            raise HTTPException(400, "Provide either `sql` or `question`.")
        model = req.model or runtime_cfg.default_model or "llama3.2"
        prompt = build_sql_prompt(sheet.headers or [], req.question)
        generated_sql = ""
        url = f"{settings.OLLAMA_HOST}/api/chat"
        payload = {
            "model": model,
            "messages": [{"role": "user", "content": prompt}],
            "stream": False,
        }
        try:
            async with httpx.AsyncClient(timeout=60) as client:
                resp = await client.post(url, json=payload)
                resp.raise_for_status()
                data = resp.json()
                generated_sql = data.get("message", {}).get("content", "").strip()
        except Exception as exc:
            raise HTTPException(502, f"LLM error: {exc}")

        # Strip markdown fences if the LLM wrapped them
        if generated_sql.startswith("```"):
            lines = generated_sql.splitlines()
            lines = [l for l in lines if not l.startswith("```")]
            generated_sql = "\n".join(lines).strip()
        sql = generated_sql

    result = await asyncio.to_thread(
        run_sql, dataset.file_path, req.sheet_name, sql, req.row_limit
    )
    result["generated_sql"] = None if req.sql else sql
    return result


# ── Code interpreter (pandas + matplotlib) ────────────────────────────────────

class ExecuteRequest(BaseModel):
    sheet_name: str
    instruction: Optional[str] = None  # NL description → LLM writes code
    code: Optional[str] = None         # run directly if provided
    model: Optional[str] = None


@router.post("/{dataset_id}/execute")
async def execute_dataset(
    dataset_id: int,
    req: ExecuteRequest,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """
    Generate (via LLM) and execute Python pandas/matplotlib code against the dataset.
    Returns: {output, charts (base64 PNGs), error, code}
    """
    dataset = await _get_owned_dataset(dataset_id, current_user.id, db)
    sheet = await _get_sheet(dataset_id, req.sheet_name, db)

    code = req.code

    # Generate code from instruction if no code was supplied
    if not code:
        if not req.instruction:
            raise HTTPException(400, "Provide either `code` or `instruction`.")
        model = req.model or runtime_cfg.default_model or "llama3.2"
        prompt = build_code_prompt(sheet.headers or [], req.sheet_name, req.instruction)
        url = f"{settings.OLLAMA_HOST}/api/chat"
        payload = {
            "model": model,
            "messages": [{"role": "user", "content": prompt}],
            "stream": False,
        }
        try:
            async with httpx.AsyncClient(timeout=90) as client:
                resp = await client.post(url, json=payload)
                resp.raise_for_status()
                data = resp.json()
                code = data.get("message", {}).get("content", "").strip()
        except Exception as exc:
            raise HTTPException(502, f"LLM error: {exc}")

        # Strip markdown fences
        if code.startswith("```"):
            lines = code.splitlines()
            lines = [l for l in lines if not l.startswith("```")]
            code = "\n".join(lines).strip()

    result = await execute_code(dataset.file_path, req.sheet_name, code)
    return result


# ── Delete ────────────────────────────────────────────────────────────────────

@router.delete("/{dataset_id}")
async def delete_dataset(
    dataset_id: int,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    dataset = await _get_owned_dataset(dataset_id, current_user.id, db)
    try:
        if os.path.exists(dataset.file_path):
            os.unlink(dataset.file_path)
    except Exception:
        pass
    await db.delete(dataset)
    await db.commit()
    return {"message": "Dataset deleted."}


# ── Helpers ───────────────────────────────────────────────────────────────────

async def _get_owned_dataset(
    dataset_id: int, owner_id: int, db: AsyncSession
) -> ExcelDataset:
    res = await db.execute(
        select(ExcelDataset).where(
            ExcelDataset.id == dataset_id, ExcelDataset.owner_id == owner_id
        )
    )
    dataset = res.scalar_one_or_none()
    if not dataset:
        raise HTTPException(404, "Dataset not found.")
    return dataset


async def _get_sheet(
    dataset_id: int, sheet_name: str, db: AsyncSession
) -> ExcelSheet:
    res = await db.execute(
        select(ExcelSheet).where(
            ExcelSheet.dataset_id == dataset_id,
            ExcelSheet.sheet_name == sheet_name,
        )
    )
    sheet = res.scalar_one_or_none()
    if not sheet:
        raise HTTPException(404, f"Sheet '{sheet_name}' not found.")
    return sheet
