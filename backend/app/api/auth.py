from datetime import datetime, timezone, timedelta
from fastapi import APIRouter, Depends, HTTPException, status
from fastapi.security import OAuth2PasswordRequestForm
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select, or_
from pydantic import BaseModel

import hashlib

from app.core.database import get_db
from app.core.security import (
    verify_password,
    create_access_token, create_refresh_token, get_current_user,
    decode_token_payload, MAX_SESSION_EXTENSIONS,
    oauth2_scheme,
)
from app.models.user import User
from app.models.settings import AppSettings

router = APIRouter()

SESSION_EXTENSION_MINUTES = 15


def _verify_login_password(received: str, stored_hash: str) -> bool:
    """
    Frontend always sends sha512(plain); stored = bcrypt(sha512(plain)).
    Legacy accounts (created before sha512 was added) stored bcrypt(plain) and
    cannot be verified this way — admin must reset their password.
    """
    return verify_password(received, stored_hash)


class TokenResponse(BaseModel):
    access_token: str
    refresh_token: str
    token_type: str = "bearer"
    must_change_password: bool = False
    needs_model_setup: bool = False


class UserResponse(BaseModel):
    id: int
    email: str
    username: str
    full_name: str | None
    role: str
    division_id: int | None = None
    is_active: bool
    created_at: datetime

    class Config:
        from_attributes = True


@router.post("/login", response_model=TokenResponse)
async def login(
    form_data: OAuth2PasswordRequestForm = Depends(),
    db: AsyncSession = Depends(get_db),
):
    result = await db.execute(
        select(User).where(
            or_(User.username == form_data.username, User.email == form_data.username)
        )
    )
    user = result.scalar_one_or_none()

    if not user or not _verify_login_password(form_data.password, user.hashed_password):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Incorrect username or password",
        )

    if not user.is_active:
        raise HTTPException(400, "Account is deactivated. Contact your administrator.")

    user.last_login = datetime.now(timezone.utc)
    await db.commit()

    # Check password expiry
    must_change = False
    settings_result = await db.execute(select(AppSettings).where(AppSettings.id == 1))
    app_settings = settings_result.scalar_one_or_none()
    if app_settings and app_settings.password_expiry_days > 0:
        ref = user.password_changed_at or user.created_at
        if ref:
            ref = ref.replace(tzinfo=timezone.utc) if ref.tzinfo is None else ref
            if datetime.now(timezone.utc) - ref > timedelta(days=app_settings.password_expiry_days):
                must_change = True

    # Detect if admin needs to complete model setup
    needs_model_setup = False
    if user.role == "admin":
        no_default = not (app_settings and app_settings.default_model)
        no_embed = not (app_settings and app_settings.embedding_model)
        if no_default or no_embed:
            # Double-check: see if Ollama has models available
            try:
                import httpx
                from app.core.config import settings as env_cfg
                async with httpx.AsyncClient(timeout=3) as client:
                    r = await client.get(f"{env_cfg.OLLAMA_HOST}/api/tags")
                    models = r.json().get("models", []) if r.status_code == 200 else []
            except Exception:
                models = []
            needs_model_setup = True  # always show setup if config is missing

    return TokenResponse(
        access_token=create_access_token({"sub": str(user.id)}),
        refresh_token=create_refresh_token({"sub": str(user.id)}),
        must_change_password=must_change,
        needs_model_setup=needs_model_setup,
    )


@router.get("/me", response_model=UserResponse)
async def get_me(current_user: User = Depends(get_current_user)):
    return current_user


@router.post("/logout")
async def logout(
    token: str = Depends(oauth2_scheme),
    current_user: User = Depends(get_current_user),
):
    """Invalidate the current access token via the Redis blocklist."""
    payload = decode_token_payload(token)
    jti = payload.get("jti")
    if jti:
        try:
            exp = payload.get("exp", 0)
            ttl = max(int(exp - datetime.now(timezone.utc).timestamp()), 60)
            from app.core.redis_client import _get_redis
            r = _get_redis()
            await r.setex(f"jti_blocklist:{jti}", ttl, "1")
        except Exception:
            pass
    return {"message": "Logged out successfully"}


@router.post("/extend-session")
async def extend_session(
    token: str = Depends(oauth2_scheme),
    current_user: User = Depends(get_current_user),
):
    """
    Extend the current session by SESSION_EXTENSION_MINUTES.
    Maximum MAX_SESSION_EXTENSIONS times; 401 on the (MAX+1)th attempt.
    """
    payload = decode_token_payload(token)
    current_ext: int = payload.get("ext", 0)

    if current_ext >= MAX_SESSION_EXTENSIONS:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Maximum session extensions reached. Please log in again.",
            headers={"WWW-Authenticate": "Bearer"},
        )

    new_token = create_access_token(
        {"sub": str(current_user.id)},
        expires_delta=timedelta(minutes=SESSION_EXTENSION_MINUTES),
        ext_count=current_ext + 1,
    )
    return {
        "access_token": new_token,
        "extensions_used": current_ext + 1,
        "extensions_remaining": MAX_SESSION_EXTENSIONS - (current_ext + 1),
    }
