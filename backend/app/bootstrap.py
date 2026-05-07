"""
First-boot admin seeder.

Run once after the database tables are created:
    python -m app.bootstrap

Or call ensure_admin() from main.py lifespan if you want it to run
automatically every startup (safe — it is idempotent).

Environment variables (all optional — fall back to defaults shown):
    ADMIN_USERNAME   default: admin
    ADMIN_EMAIL      default: admin@docuai.local
    ADMIN_PASSWORD   default: Admin@1234!   ← change immediately after first login
    ADMIN_FULL_NAME  default: Administrator
"""

import asyncio
import hashlib
import os
import sys

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import AsyncSessionLocal, engine, Base
from app.core.security import get_password_hash
from app.models.user import User  # noqa: F401  (registers model with Base)
from app.models.document import Document, ChatSession, ChatMessage  # noqa: F401


def _hash_for_storage(plain: str) -> str:
    """Frontend sends SHA-512(password); mirror that before bcrypt."""
    sha = hashlib.sha512(plain.encode()).hexdigest()
    return get_password_hash(sha)


# ──────────────────────────────────────────────────────────────────────────────
# Config (from env, with safe defaults)
# ──────────────────────────────────────────────────────────────────────────────
ADMIN_USERNAME  = os.getenv("ADMIN_USERNAME",  "admin")
ADMIN_EMAIL     = os.getenv("ADMIN_EMAIL",     "admin@docuai.local")
ADMIN_PASSWORD  = os.getenv("ADMIN_PASSWORD",  "Admin@1234!")
ADMIN_FULL_NAME = os.getenv("ADMIN_FULL_NAME", "Administrator")


# ──────────────────────────────────────────────────────────────────────────────
# Core logic (idempotent — safe to call every startup)
# ──────────────────────────────────────────────────────────────────────────────
async def ensure_admin(db: AsyncSession | None = None) -> bool:
    """
    Create the default admin account if no admin user exists yet.
    Returns True if the account was created, False if it already existed.
    """
    own_session = db is None
    if own_session:
        db = AsyncSessionLocal()

    try:
        # Check if ANY admin already exists
        result = await db.execute(
            select(User).where(User.role == "admin").limit(1)
        )
        existing_admin = result.scalar_one_or_none()

        if existing_admin:
            return False   # already bootstrapped

        # Also guard against username/email collision from non-admin rows
        result2 = await db.execute(
            select(User).where(
                (User.username == ADMIN_USERNAME) | (User.email == ADMIN_EMAIL)
            )
        )
        collision = result2.scalar_one_or_none()
        if collision:
            print(
                f"[bootstrap] WARNING: user '{ADMIN_USERNAME}' / '{ADMIN_EMAIL}' "
                "already exists but is not an admin — skipping seed.",
                file=sys.stderr,
            )
            return False

        admin = User(
            email=ADMIN_EMAIL,
            username=ADMIN_USERNAME,
            full_name=ADMIN_FULL_NAME,
            hashed_password=_hash_for_storage(ADMIN_PASSWORD),
            role="admin",
            is_active=True,
        )
        db.add(admin)
        await db.commit()
        await db.refresh(admin)

        print("=" * 60)
        print("[bootstrap] ✅  Default admin account created")
        print(f"            Username : {ADMIN_USERNAME}")
        print(f"            Email    : {ADMIN_EMAIL}")
        print(f"            Password : {ADMIN_PASSWORD}")
        print("            ⚠️   Change this password immediately!")
        print("=" * 60)
        return True

    finally:
        if own_session:
            await db.close()


# ──────────────────────────────────────────────────────────────────────────────
# Stand-alone runner:  python -m app.bootstrap
# ──────────────────────────────────────────────────────────────────────────────
async def _main() -> None:
    # Ensure all tables exist (safe on an already-initialised DB)
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)

    created = await ensure_admin()
    if not created:
        print("[bootstrap] Admin user already exists — nothing to do.")

    await engine.dispose()


if __name__ == "__main__":
    asyncio.run(_main())
