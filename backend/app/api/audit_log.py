"""
audit_log.py
------------
Audit Log — tracks every significant user action across the platform.

Public helper:
  await log_action(db, user, action, resource_type, resource_id, resource_name, details, request)

Admin endpoint:
  GET /api/audit  — filterable by user, action, resource_type, date range
"""

from datetime import datetime
from typing import List, Optional

import structlog
from fastapi import APIRouter, Depends, Query, Request
from pydantic import BaseModel
from sqlalchemy import select, func
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db
from app.core.security import get_current_admin, get_current_user
from app.models.audit import AuditLog
from app.models.user import User

logger = structlog.get_logger()
router = APIRouter()


# ── Helper called from other API handlers ─────────────────────────────────────

async def log_action(
    db: AsyncSession,
    user: Optional[User],
    action: str,
    resource_type: Optional[str] = None,
    resource_id: Optional[int] = None,
    resource_name: Optional[str] = None,
    details: Optional[dict] = None,
    request: Optional[Request] = None,
) -> None:
    """Fire-and-forget audit log writer. Errors are swallowed so they never break the caller."""
    try:
        ip = None
        if request:
            forwarded = request.headers.get("X-Forwarded-For")
            ip = forwarded.split(",")[0].strip() if forwarded else request.client.host if request.client else None

        entry = AuditLog(
            user_id=user.id if user else None,
            username=user.username if user else None,
            action=action,
            resource_type=resource_type,
            resource_id=resource_id,
            resource_name=resource_name,
            details=details,
            ip_address=ip,
        )
        db.add(entry)
        await db.commit()
    except Exception as e:
        logger.warning("audit log write failed", action=action, error=str(e))


# ── Pydantic response ─────────────────────────────────────────────────────────

class AuditLogResponse(BaseModel):
    id: int
    user_id: Optional[int]
    username: Optional[str]
    action: str
    resource_type: Optional[str]
    resource_id: Optional[int]
    resource_name: Optional[str]
    details: Optional[dict]
    ip_address: Optional[str]
    created_at: datetime

    class Config:
        from_attributes = True


# ── Admin endpoints ───────────────────────────────────────────────────────────

@router.get("", response_model=dict)
async def list_audit_logs(
    action: Optional[str] = None,
    resource_type: Optional[str] = None,
    username: Optional[str] = None,
    date_from: Optional[datetime] = None,
    date_to: Optional[datetime] = None,
    page: int = Query(1, ge=1),
    page_size: int = Query(50, ge=1, le=200),
    db: AsyncSession = Depends(get_db),
    _: User = Depends(get_current_admin),
):
    q = select(AuditLog).order_by(AuditLog.created_at.desc())
    if action:
        q = q.where(AuditLog.action.ilike(f"%{action}%"))
    if resource_type:
        q = q.where(AuditLog.resource_type == resource_type)
    if username:
        q = q.where(AuditLog.username.ilike(f"%{username}%"))
    if date_from:
        q = q.where(AuditLog.created_at >= date_from)
    if date_to:
        q = q.where(AuditLog.created_at <= date_to)

    total_result = await db.execute(select(func.count()).select_from(q.subquery()))
    total = total_result.scalar_one()

    q = q.offset((page - 1) * page_size).limit(page_size)
    result = await db.execute(q)
    logs = result.scalars().all()

    return {
        "total": total,
        "page": page,
        "page_size": page_size,
        "items": [AuditLogResponse.model_validate(l) for l in logs],
    }


@router.delete("/clear", status_code=204)
async def clear_audit_logs(
    older_than_days: int = Query(90, ge=1),
    db: AsyncSession = Depends(get_db),
    _: User = Depends(get_current_admin),
):
    """Delete audit logs older than N days (default 90)."""
    from sqlalchemy import text
    await db.execute(
        text("DELETE FROM audit_logs WHERE created_at < NOW() - (:days * INTERVAL '1 day')"),
        {"days": older_than_days},
    )
    await db.commit()


@router.get("/actions", response_model=List[str])
async def list_actions(
    db: AsyncSession = Depends(get_db),
    _: User = Depends(get_current_admin),
):
    """Return distinct action names for filter dropdowns."""
    result = await db.execute(
        select(AuditLog.action).distinct().order_by(AuditLog.action)
    )
    return result.scalars().all()
