"""
DocuAI — Divisions & Document Categories API

Public read endpoints (all authenticated users):
  GET  /api/divisions/                        list all active divisions
  GET  /api/divisions/{id}/categories         list categories for a division
  GET  /api/divisions/categories/all          flat list of all categories

Admin write endpoints (admin only):
  POST   /api/admin/divisions                 create division
  PATCH  /api/admin/divisions/{id}            update division
  DELETE /api/admin/divisions/{id}            delete division
  POST   /api/admin/divisions/{id}/categories create category under division
  PATCH  /api/admin/categories/{id}           update category
  DELETE /api/admin/categories/{id}           delete category
"""

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select
from pydantic import BaseModel
from typing import Optional, List
from datetime import datetime

from app.core.database import get_db
from app.core.security import get_current_user
from app.models.user import User
from app.models.document import Division, DocumentCategory, DocumentSubCategory

router = APIRouter()


# ── Pydantic schemas ──────────────────────────────────────────────────────────

class DivisionResponse(BaseModel):
    id: int
    name: str
    description: str | None
    color: str
    icon: str | None
    is_active: bool
    created_at: datetime

    class Config:
        from_attributes = True


class CategoryResponse(BaseModel):
    id: int
    division_id: int
    name: str
    description: str | None
    color: str
    is_active: bool
    created_at: datetime

    class Config:
        from_attributes = True


class SubCategoryResponse(BaseModel):
    id: int
    category_id: int
    name: str
    description: str | None
    color: str
    is_active: bool
    created_at: datetime

    class Config:
        from_attributes = True


# ── Public read endpoints ─────────────────────────────────────────────────────

@router.get("/", response_model=List[DivisionResponse])
async def list_divisions(
    db: AsyncSession = Depends(get_db),
    _: User = Depends(get_current_user),
):
    result = await db.execute(
        select(Division)
        .where(Division.is_active == True)
        .order_by(Division.name)
    )
    return result.scalars().all()


@router.get("/categories/all", response_model=List[CategoryResponse])
async def list_all_categories(
    db: AsyncSession = Depends(get_db),
    _: User = Depends(get_current_user),
):
    result = await db.execute(
        select(DocumentCategory)
        .where(DocumentCategory.is_active == True)
        .order_by(DocumentCategory.division_id, DocumentCategory.name)
    )
    return result.scalars().all()


@router.get("/{division_id}/categories", response_model=List[CategoryResponse])
async def list_categories(
    division_id: int,
    db: AsyncSession = Depends(get_db),
    _: User = Depends(get_current_user),
):
    result = await db.execute(
        select(DocumentCategory)
        .where(
            DocumentCategory.division_id == division_id,
            DocumentCategory.is_active == True,
        )
        .order_by(DocumentCategory.name)
    )
    return result.scalars().all()


@router.get("/categories/{category_id}/subcategories", response_model=List[SubCategoryResponse])
async def list_subcategories(
    category_id: int,
    db: AsyncSession = Depends(get_db),
    _: User = Depends(get_current_user),
):
    result = await db.execute(
        select(DocumentSubCategory)
        .where(
            DocumentSubCategory.category_id == category_id,
            DocumentSubCategory.is_active == True,
        )
        .order_by(DocumentSubCategory.name)
    )
    return result.scalars().all()
