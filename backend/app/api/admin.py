from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select, func
from pydantic import BaseModel, EmailStr
from typing import Optional, List
from datetime import datetime

from app.core.database import get_db
from app.core.security import get_current_admin, get_current_admin_or_division_admin, get_password_hash
from app.models.user import User
from app.models.document import Document, ChatSession, ChatMessage, Division, DocumentCategory, DocumentSubCategory

router = APIRouter()


class UserAdminResponse(BaseModel):
    id: int
    email: str
    username: str
    full_name: str | None
    role: str
    division_id: int | None
    is_active: bool
    last_login: datetime | None
    created_at: datetime

    class Config:
        from_attributes = True


class CreateUserRequest(BaseModel):
    email: EmailStr
    username: str
    full_name: str
    password: str
    role: str = "user"
    division_id: Optional[int] = None


class UpdateUserRequest(BaseModel):
    full_name: Optional[str] = None
    email: Optional[EmailStr] = None
    username: Optional[str] = None
    role: Optional[str] = None
    division_id: Optional[int] = None
    is_active: Optional[bool] = None


class ResetPasswordRequest(BaseModel):
    new_password: str


def _is_in_division(actor: User, target: User) -> bool:
    """Check whether actor (division_admin) may manage target user."""
    return actor.division_id is not None and target.division_id == actor.division_id


@router.get("/stats")
async def admin_stats(
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_admin_or_division_admin),
):
    is_admin = current_user.role == "admin"

    if is_admin:
        users_count = await db.scalar(select(func.count(User.id)))
        docs_count = await db.scalar(select(func.count(Document.id)))
        sessions_count = await db.scalar(select(func.count(ChatSession.id)))
        messages_count = await db.scalar(select(func.count(ChatMessage.id)))
        indexed_count = await db.scalar(
            select(func.count(Document.id)).where(Document.is_indexed == True)
        )
        total_size = await db.scalar(select(func.sum(Document.file_size))) or 0
    else:
        # division_admin: scope to their division
        div_id = current_user.division_id
        users_count = await db.scalar(
            select(func.count(User.id)).where(User.division_id == div_id)
        )
        docs_count = await db.scalar(
            select(func.count(Document.id)).where(Document.division_id == div_id)
        )
        sessions_count = await db.scalar(select(func.count(ChatSession.id)))
        messages_count = await db.scalar(select(func.count(ChatMessage.id)))
        indexed_count = await db.scalar(
            select(func.count(Document.id)).where(
                Document.division_id == div_id, Document.is_indexed == True
            )
        )
        total_size = await db.scalar(
            select(func.sum(Document.file_size)).where(Document.division_id == div_id)
        ) or 0

    return {
        "users": users_count,
        "documents": docs_count,
        "indexed_documents": indexed_count,
        "chat_sessions": sessions_count,
        "chat_messages": messages_count,
        "total_storage_mb": round(total_size / 1024 / 1024, 2),
    }


@router.get("/users", response_model=List[UserAdminResponse])
async def list_users(
    skip: int = 0,
    limit: int = 100,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_admin_or_division_admin),
):
    if current_user.role == "admin":
        query = select(User).order_by(User.created_at.desc()).offset(skip).limit(limit)
    else:
        query = (
            select(User)
            .where(User.division_id == current_user.division_id)
            .order_by(User.created_at.desc())
            .offset(skip)
            .limit(limit)
        )
    result = await db.execute(query)
    return result.scalars().all()


@router.post("/users", response_model=UserAdminResponse, status_code=201)
async def create_user(
    data: CreateUserRequest,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_admin_or_division_admin),
):
    is_admin = current_user.role == "admin"

    # division_admin can only create user/viewer in their own division
    if not is_admin:
        if data.role not in ("user", "viewer"):
            raise HTTPException(400, "Division Admin can only create users with role 'user' or 'viewer'")
        # Force division_id to admin's own division
        data = data.model_copy(update={"division_id": current_user.division_id})
    else:
        if data.role not in ("admin", "division_admin", "user", "viewer"):
            raise HTTPException(400, "Invalid role. Must be admin, division_admin, user, or viewer")

    # Check duplicate email/username
    result = await db.execute(
        select(User).where((User.email == data.email) | (User.username == data.username))
    )
    if result.scalar_one_or_none():
        raise HTTPException(400, "Email or username already taken")

    user = User(
        email=data.email,
        username=data.username,
        full_name=data.full_name,
        hashed_password=get_password_hash(data.password),
        role=data.role,
        division_id=data.division_id,
        is_active=True,
    )
    db.add(user)
    await db.commit()
    await db.refresh(user)
    return user


@router.patch("/users/{user_id}", response_model=UserAdminResponse)
async def update_user(
    user_id: int,
    data: UpdateUserRequest,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_admin_or_division_admin),
):
    is_admin = current_user.role == "admin"

    result = await db.execute(select(User).where(User.id == user_id))
    user = result.scalar_one_or_none()
    if not user:
        raise HTTPException(404, "User not found")

    # division_admin can only update users in their own division
    if not is_admin and not _is_in_division(current_user, user):
        raise HTTPException(403, "Cannot manage users outside your division")

    if data.role is not None:
        if is_admin:
            if data.role not in ("admin", "division_admin", "user", "viewer"):
                raise HTTPException(400, "Invalid role")
        else:
            if data.role not in ("user", "viewer"):
                raise HTTPException(400, "Division Admin can only assign 'user' or 'viewer' roles")
        user.role = data.role

    if data.division_id is not None and is_admin:
        user.division_id = data.division_id

    if data.is_active is not None:
        user.is_active = data.is_active
    if data.full_name is not None:
        user.full_name = data.full_name
    if data.email is not None:
        dup = await db.execute(select(User).where(User.email == data.email, User.id != user_id))
        if dup.scalar_one_or_none():
            raise HTTPException(400, "Email already taken")
        user.email = data.email
    if data.username is not None:
        dup = await db.execute(select(User).where(User.username == data.username, User.id != user_id))
        if dup.scalar_one_or_none():
            raise HTTPException(400, "Username already taken")
        user.username = data.username

    await db.commit()
    await db.refresh(user)
    return user


@router.post("/users/{user_id}/reset-password")
async def reset_password(
    user_id: int,
    data: ResetPasswordRequest,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_admin_or_division_admin),
):
    if len(data.new_password) < 8:
        raise HTTPException(400, "Password must be at least 8 characters")

    result = await db.execute(select(User).where(User.id == user_id))
    user = result.scalar_one_or_none()
    if not user:
        raise HTTPException(404, "User not found")

    if current_user.role != "admin" and not _is_in_division(current_user, user):
        raise HTTPException(403, "Cannot manage users outside your division")

    user.hashed_password = get_password_hash(data.new_password)
    await db.commit()
    return {"message": "Password reset successfully"}


@router.post("/users/{user_id}/force-logout")
async def force_logout_user(
    user_id: int,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_admin_or_division_admin),
):
    """Force-logout a user by adding them to the Redis blocklist for 24h."""
    if current_user.id == user_id:
        raise HTTPException(400, "Cannot force-logout your own account")

    result = await db.execute(select(User).where(User.id == user_id))
    user = result.scalar_one_or_none()
    if not user:
        raise HTTPException(404, "User not found")

    if current_user.role != "admin" and not _is_in_division(current_user, user):
        raise HTTPException(403, "Cannot manage users outside your division")

    from app.core.redis_client import block_user
    await block_user(user_id, ttl_seconds=86400)
    return {"message": f"User '{user.username}' has been force-logged out"}


@router.post("/users/{user_id}/unblock")
async def unblock_user_session(
    user_id: int,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_admin_or_division_admin),
):
    """Remove a user from the force-logout blocklist so they can log in again."""
    result = await db.execute(select(User).where(User.id == user_id))
    user = result.scalar_one_or_none()
    if not user:
        raise HTTPException(404, "User not found")

    if current_user.role != "admin" and not _is_in_division(current_user, user):
        raise HTTPException(403, "Cannot manage users outside your division")

    from app.core.redis_client import unblock_user
    await unblock_user(user_id)
    return {"message": "User unblocked"}


@router.delete("/users/{user_id}", status_code=204)
async def delete_user(
    user_id: int,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_admin_or_division_admin),
):
    if current_user.id == user_id:
        raise HTTPException(400, "Cannot delete your own account")

    result = await db.execute(select(User).where(User.id == user_id))
    user = result.scalar_one_or_none()
    if not user:
        raise HTTPException(404, "User not found")

    if current_user.role != "admin" and not _is_in_division(current_user, user):
        raise HTTPException(403, "Cannot manage users outside your division")

    await db.delete(user)
    await db.commit()


@router.get("/documents")
async def list_all_documents(
    skip: int = 0,
    limit: int = 100,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_admin_or_division_admin),
):
    if current_user.role == "admin":
        query = select(Document).order_by(Document.created_at.desc()).offset(skip).limit(limit)
    else:
        query = (
            select(Document)
            .where(Document.division_id == current_user.division_id)
            .order_by(Document.created_at.desc())
            .offset(skip)
            .limit(limit)
        )
    result = await db.execute(query)
    return result.scalars().all()


# ── Division schemas ──────────────────────────────────────────────────────────

class DivisionCreate(BaseModel):
    name: str
    description: Optional[str] = None
    color: str = "#7C6AF5"
    icon: Optional[str] = None


class DivisionUpdate(BaseModel):
    name: Optional[str] = None
    description: Optional[str] = None
    color: Optional[str] = None
    icon: Optional[str] = None
    is_active: Optional[bool] = None


class CategoryCreate(BaseModel):
    name: str
    description: Optional[str] = None
    color: str = "#34D399"


class CategoryUpdate(BaseModel):
    name: Optional[str] = None
    description: Optional[str] = None
    color: Optional[str] = None
    is_active: Optional[bool] = None


class SubCategoryCreate(BaseModel):
    name: str
    description: Optional[str] = None
    color: str = "#60A5FA"


class SubCategoryUpdate(BaseModel):
    name: Optional[str] = None
    description: Optional[str] = None
    color: Optional[str] = None
    is_active: Optional[bool] = None


# ── Division CRUD ─────────────────────────────────────────────────────────────

@router.get("/divisions")
async def list_divisions(
    db: AsyncSession = Depends(get_db),
    _: User = Depends(get_current_admin_or_division_admin),
):
    result = await db.execute(select(Division).order_by(Division.name))
    return result.scalars().all()


@router.post("/divisions", status_code=201)
async def create_division(
    data: DivisionCreate,
    db: AsyncSession = Depends(get_db),
    _: User = Depends(get_current_admin),
):
    dup = await db.execute(select(Division).where(Division.name == data.name))
    if dup.scalar_one_or_none():
        raise HTTPException(400, "Division name already exists")
    division = Division(**data.model_dump())
    db.add(division)
    await db.commit()
    await db.refresh(division)
    return division


@router.patch("/divisions/{division_id}")
async def update_division(
    division_id: int,
    data: DivisionUpdate,
    db: AsyncSession = Depends(get_db),
    _: User = Depends(get_current_admin),
):
    result = await db.execute(select(Division).where(Division.id == division_id))
    division = result.scalar_one_or_none()
    if not division:
        raise HTTPException(404, "Division not found")
    for field, value in data.model_dump(exclude_none=True).items():
        setattr(division, field, value)
    await db.commit()
    await db.refresh(division)
    return division


@router.delete("/divisions/{division_id}", status_code=204)
async def delete_division(
    division_id: int,
    db: AsyncSession = Depends(get_db),
    _: User = Depends(get_current_admin),
):
    result = await db.execute(select(Division).where(Division.id == division_id))
    division = result.scalar_one_or_none()
    if not division:
        raise HTTPException(404, "Division not found")
    await db.delete(division)
    await db.commit()


# ── Category CRUD ─────────────────────────────────────────────────────────────

@router.get("/divisions/{division_id}/categories")
async def list_categories(
    division_id: int,
    db: AsyncSession = Depends(get_db),
    _: User = Depends(get_current_admin_or_division_admin),
):
    result = await db.execute(
        select(DocumentCategory)
        .where(DocumentCategory.division_id == division_id)
        .order_by(DocumentCategory.name)
    )
    return result.scalars().all()


@router.post("/divisions/{division_id}/categories", status_code=201)
async def create_category(
    division_id: int,
    data: CategoryCreate,
    db: AsyncSession = Depends(get_db),
    _: User = Depends(get_current_admin),
):
    div = await db.execute(select(Division).where(Division.id == division_id))
    if not div.scalar_one_or_none():
        raise HTTPException(404, "Division not found")
    dup = await db.execute(
        select(DocumentCategory).where(
            DocumentCategory.division_id == division_id,
            DocumentCategory.name == data.name,
        )
    )
    if dup.scalar_one_or_none():
        raise HTTPException(400, "Category name already exists in this division")
    category = DocumentCategory(division_id=division_id, **data.model_dump())
    db.add(category)
    await db.commit()
    await db.refresh(category)
    return category


@router.patch("/categories/{category_id}")
async def update_category(
    category_id: int,
    data: CategoryUpdate,
    db: AsyncSession = Depends(get_db),
    _: User = Depends(get_current_admin),
):
    result = await db.execute(select(DocumentCategory).where(DocumentCategory.id == category_id))
    category = result.scalar_one_or_none()
    if not category:
        raise HTTPException(404, "Category not found")
    for field, value in data.model_dump(exclude_none=True).items():
        setattr(category, field, value)
    await db.commit()
    await db.refresh(category)
    return category


@router.delete("/categories/{category_id}", status_code=204)
async def delete_category(
    category_id: int,
    db: AsyncSession = Depends(get_db),
    _: User = Depends(get_current_admin),
):
    result = await db.execute(select(DocumentCategory).where(DocumentCategory.id == category_id))
    category = result.scalar_one_or_none()
    if not category:
        raise HTTPException(404, "Category not found")
    await db.delete(category)
    await db.commit()


# ── SubCategory CRUD ──────────────────────────────────────────────────────────

@router.get("/categories/{category_id}/subcategories")
async def list_subcategories(
    category_id: int,
    db: AsyncSession = Depends(get_db),
    _: User = Depends(get_current_admin_or_division_admin),
):
    result = await db.execute(
        select(DocumentSubCategory)
        .where(DocumentSubCategory.category_id == category_id)
        .order_by(DocumentSubCategory.name)
    )
    return result.scalars().all()


@router.post("/categories/{category_id}/subcategories", status_code=201)
async def create_subcategory(
    category_id: int,
    data: SubCategoryCreate,
    db: AsyncSession = Depends(get_db),
    _: User = Depends(get_current_admin),
):
    cat = await db.execute(select(DocumentCategory).where(DocumentCategory.id == category_id))
    if not cat.scalar_one_or_none():
        raise HTTPException(404, "Category not found")
    dup = await db.execute(
        select(DocumentSubCategory).where(
            DocumentSubCategory.category_id == category_id,
            DocumentSubCategory.name == data.name,
        )
    )
    if dup.scalar_one_or_none():
        raise HTTPException(400, "Sub-category name already exists in this category")
    subcat = DocumentSubCategory(category_id=category_id, **data.model_dump())
    db.add(subcat)
    await db.commit()
    await db.refresh(subcat)
    return subcat


@router.patch("/subcategories/{subcategory_id}")
async def update_subcategory(
    subcategory_id: int,
    data: SubCategoryUpdate,
    db: AsyncSession = Depends(get_db),
    _: User = Depends(get_current_admin),
):
    result = await db.execute(select(DocumentSubCategory).where(DocumentSubCategory.id == subcategory_id))
    subcat = result.scalar_one_or_none()
    if not subcat:
        raise HTTPException(404, "Sub-category not found")
    for field, value in data.model_dump(exclude_none=True).items():
        setattr(subcat, field, value)
    await db.commit()
    await db.refresh(subcat)
    return subcat


@router.delete("/subcategories/{subcategory_id}", status_code=204)
async def delete_subcategory(
    subcategory_id: int,
    db: AsyncSession = Depends(get_db),
    _: User = Depends(get_current_admin),
):
    result = await db.execute(select(DocumentSubCategory).where(DocumentSubCategory.id == subcategory_id))
    subcat = result.scalar_one_or_none()
    if not subcat:
        raise HTTPException(404, "Sub-category not found")
    await db.delete(subcat)
    await db.commit()
