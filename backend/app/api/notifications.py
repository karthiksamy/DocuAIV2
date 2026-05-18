"""
notifications.py
----------------
In-app notification system.

Users can list and mark their own notifications as read.
System/admin can push notifications to specific users or everyone.
"""

from datetime import datetime
from typing import List, Optional

import structlog
from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel
from sqlalchemy import select, func, update, delete
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db
from app.core.security import get_current_user, get_current_admin
from app.models.notification import Notification
from app.models.user import User

logger = structlog.get_logger()
router = APIRouter()


# ── Pydantic schemas ──────────────────────────────────────────────────────────

class NotificationResponse(BaseModel):
    id: int
    user_id: int
    type: str
    title: str
    message: str
    link: Optional[str]
    is_read: bool
    created_at: datetime

    class Config:
        from_attributes = True


class PushNotificationRequest(BaseModel):
    user_ids: Optional[List[int]] = None   # None = broadcast to all active users
    type: str = "system"
    title: str
    message: str
    link: Optional[str] = None


# ── User endpoints ────────────────────────────────────────────────────────────

@router.get("", response_model=dict)
async def list_notifications(
    unread_only: bool = False,
    page: int = Query(1, ge=1),
    page_size: int = Query(20, ge=1, le=100),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    q = (
        select(Notification)
        .where(Notification.user_id == current_user.id)
        .order_by(Notification.created_at.desc())
    )
    if unread_only:
        q = q.where(Notification.is_read == False)

    total_result = await db.execute(select(func.count()).select_from(q.subquery()))
    total = total_result.scalar_one()

    # Unread badge count
    unread_result = await db.execute(
        select(func.count()).where(
            Notification.user_id == current_user.id,
            Notification.is_read == False,
        )
    )
    unread_count = unread_result.scalar_one()

    q = q.offset((page - 1) * page_size).limit(page_size)
    result = await db.execute(q)
    notifications = result.scalars().all()

    return {
        "total": total,
        "unread_count": unread_count,
        "page": page,
        "page_size": page_size,
        "items": [NotificationResponse.model_validate(n) for n in notifications],
    }


@router.post("/{notification_id}/read", status_code=204)
async def mark_as_read(
    notification_id: int,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    n = await db.get(Notification, notification_id)
    if not n or n.user_id != current_user.id:
        raise HTTPException(404, "Notification not found.")
    n.is_read = True
    await db.commit()


@router.post("/read-all", status_code=204)
async def mark_all_read(
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    await db.execute(
        update(Notification)
        .where(Notification.user_id == current_user.id, Notification.is_read == False)
        .values(is_read=True)
    )
    await db.commit()


@router.delete("/{notification_id}", status_code=204)
async def delete_notification(
    notification_id: int,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    n = await db.get(Notification, notification_id)
    if not n or n.user_id != current_user.id:
        raise HTTPException(404, "Notification not found.")
    await db.delete(n)
    await db.commit()


# ── Admin endpoints ───────────────────────────────────────────────────────────

@router.post("/push", status_code=201)
async def push_notification(
    payload: PushNotificationRequest,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_admin),
):
    """Push a notification to specific users or broadcast to all active users."""
    from app.models.user import User as UserModel

    if payload.user_ids:
        target_ids = payload.user_ids
    else:
        result = await db.execute(
            select(UserModel.id).where(UserModel.is_active == True)
        )
        target_ids = result.scalars().all()

    notifications = [
        Notification(
            user_id=uid,
            type=payload.type,
            title=payload.title,
            message=payload.message,
            link=payload.link,
        )
        for uid in target_ids
    ]
    db.add_all(notifications)
    await db.commit()
    logger.info("notifications_pushed", count=len(notifications), pushed_by=current_user.username)
    return {"pushed": len(notifications)}


@router.delete("/clear-old", status_code=204)
async def clear_old_notifications(
    older_than_days: int = Query(30, ge=1),
    db: AsyncSession = Depends(get_db),
    _: User = Depends(get_current_admin),
):
    """Delete read notifications older than N days."""
    from sqlalchemy import text
    await db.execute(
        text("""
            DELETE FROM notifications
            WHERE is_read = TRUE
              AND created_at < NOW() - (:days * INTERVAL '1 day')
        """),
        {"days": older_than_days},
    )
    await db.commit()
