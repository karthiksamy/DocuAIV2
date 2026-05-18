"""
knowledge_base.py
-----------------
Knowledge Base / FAQ Builder.

Admin users can create, edit, and delete KB articles.
All authenticated users can list and view articles.
Admin can "promote" a Q&A pair from a chat session into a KB article.
"""

from datetime import datetime
from typing import List, Optional

import structlog
from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel
from sqlalchemy import select, func, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db
from app.core.security import get_current_user, get_current_admin
from app.models.knowledge_base import KBArticle
from app.models.user import User

logger = structlog.get_logger()
router = APIRouter()


# ── Pydantic schemas ──────────────────────────────────────────────────────────

class KBArticleCreate(BaseModel):
    question: str
    answer: str
    tags: List[str] = []
    division_id: Optional[int] = None
    source_session_id: Optional[int] = None


class KBArticleUpdate(BaseModel):
    question: Optional[str] = None
    answer: Optional[str] = None
    tags: Optional[List[str]] = None
    division_id: Optional[int] = None
    is_active: Optional[bool] = None


class KBArticleResponse(BaseModel):
    id: int
    question: str
    answer: str
    tags: List[str]
    division_id: Optional[int]
    source_session_id: Optional[int]
    is_active: bool
    view_count: int
    created_by: int
    created_at: datetime
    updated_at: Optional[datetime]

    class Config:
        from_attributes = True


class PromoteRequest(BaseModel):
    session_id: int
    question: str
    answer: str
    tags: List[str] = []
    division_id: Optional[int] = None


# ── Read endpoints (all authenticated users) ──────────────────────────────────

@router.get("", response_model=dict)
async def list_kb_articles(
    search: Optional[str] = None,
    division_id: Optional[int] = None,
    tag: Optional[str] = None,
    active_only: bool = True,
    page: int = Query(1, ge=1),
    page_size: int = Query(20, ge=1, le=100),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    q = select(KBArticle).order_by(KBArticle.created_at.desc())

    if active_only:
        q = q.where(KBArticle.is_active == True)
    if division_id is not None:
        q = q.where(KBArticle.division_id == division_id)
    if search:
        term = f"%{search}%"
        from sqlalchemy import or_
        q = q.where(or_(
            KBArticle.question.ilike(term),
            KBArticle.answer.ilike(term),
        ))
    if tag:
        q = q.where(KBArticle.tags.contains([tag]))

    total_result = await db.execute(select(func.count()).select_from(q.subquery()))
    total = total_result.scalar_one()

    q = q.offset((page - 1) * page_size).limit(page_size)
    result = await db.execute(q)
    articles = result.scalars().all()

    return {
        "total": total,
        "page": page,
        "page_size": page_size,
        "items": [KBArticleResponse.model_validate(a) for a in articles],
    }


@router.get("/{article_id}", response_model=KBArticleResponse)
async def get_kb_article(
    article_id: int,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    article = await db.get(KBArticle, article_id)
    if not article or not article.is_active:
        raise HTTPException(404, "Article not found.")

    # Increment view count
    await db.execute(
        update(KBArticle)
        .where(KBArticle.id == article_id)
        .values(view_count=KBArticle.view_count + 1)
    )
    await db.commit()
    await db.refresh(article)
    return KBArticleResponse.model_validate(article)


# ── Write endpoints (admin only) ──────────────────────────────────────────────

@router.post("", response_model=KBArticleResponse, status_code=201)
async def create_kb_article(
    payload: KBArticleCreate,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_admin),
):
    article = KBArticle(
        question=payload.question.strip(),
        answer=payload.answer.strip(),
        tags=payload.tags,
        division_id=payload.division_id,
        source_session_id=payload.source_session_id,
        created_by=current_user.id,
    )
    db.add(article)
    await db.commit()
    await db.refresh(article)
    logger.info("kb_article_created", id=article.id, user=current_user.username)
    return KBArticleResponse.model_validate(article)


@router.put("/{article_id}", response_model=KBArticleResponse)
async def update_kb_article(
    article_id: int,
    payload: KBArticleUpdate,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_admin),
):
    article = await db.get(KBArticle, article_id)
    if not article:
        raise HTTPException(404, "Article not found.")

    updates = payload.model_dump(exclude_none=True)
    for key, val in updates.items():
        setattr(article, key, val)

    await db.commit()
    await db.refresh(article)
    return KBArticleResponse.model_validate(article)


@router.delete("/{article_id}", status_code=204)
async def delete_kb_article(
    article_id: int,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_admin),
):
    article = await db.get(KBArticle, article_id)
    if not article:
        raise HTTPException(404, "Article not found.")
    await db.delete(article)
    await db.commit()


@router.post("/promote", response_model=KBArticleResponse, status_code=201)
async def promote_from_chat(
    payload: PromoteRequest,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_admin),
):
    """Promote a Q&A pair from a chat session into a KB article."""
    article = KBArticle(
        question=payload.question.strip(),
        answer=payload.answer.strip(),
        tags=payload.tags,
        division_id=payload.division_id,
        source_session_id=payload.session_id,
        created_by=current_user.id,
    )
    db.add(article)
    await db.commit()
    await db.refresh(article)
    logger.info("kb_article_promoted", id=article.id, session_id=payload.session_id)
    return KBArticleResponse.model_validate(article)


@router.get("/tags/all", response_model=List[str])
async def list_all_tags(
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Return all distinct tags across active KB articles."""
    result = await db.execute(
        select(KBArticle.tags).where(KBArticle.is_active == True)
    )
    tag_set: set = set()
    for (tags,) in result:
        if tags:
            tag_set.update(tags)
    return sorted(tag_set)
