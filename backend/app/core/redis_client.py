"""
Thin Redis wrapper for token blocklist and session management.
Falls back gracefully if Redis is unavailable.
"""
import redis.asyncio as aioredis
import structlog
from app.core.config import settings

logger = structlog.get_logger()

_pool: aioredis.Redis | None = None

BLOCKLIST_PREFIX = "blocklist:user:"   # key = blocklist:user:{user_id}
SESSION_EXT_PREFIX = "sess_ext:"       # key = sess_ext:{jti} → extension count


def _get_redis() -> aioredis.Redis:
    global _pool
    if _pool is None:
        _pool = aioredis.from_url(
            settings.REDIS_URL,
            encoding="utf-8",
            decode_responses=True,
            socket_connect_timeout=2,
            socket_timeout=2,
        )
    return _pool


async def block_user(user_id: int, ttl_seconds: int = 86400) -> bool:
    """Add user_id to blocklist for ttl_seconds (default 24 h)."""
    try:
        r = _get_redis()
        await r.setex(f"{BLOCKLIST_PREFIX}{user_id}", ttl_seconds, "1")
        return True
    except Exception as e:
        logger.warning("redis block_user failed", error=str(e))
        return False


async def unblock_user(user_id: int) -> bool:
    try:
        r = _get_redis()
        await r.delete(f"{BLOCKLIST_PREFIX}{user_id}")
        return True
    except Exception as e:
        logger.warning("redis unblock_user failed", error=str(e))
        return False


async def is_user_blocked(user_id: int) -> bool:
    try:
        r = _get_redis()
        return bool(await r.exists(f"{BLOCKLIST_PREFIX}{user_id}"))
    except BaseException as e:
        logger.warning("redis is_user_blocked failed", error=str(e))
        return False


async def get_extension_count(jti: str) -> int:
    try:
        r = _get_redis()
        val = await r.get(f"{SESSION_EXT_PREFIX}{jti}")
        return int(val) if val else 0
    except Exception:
        return 0


async def increment_extension(jti: str, ttl_seconds: int = 7200) -> int:
    """Increment extension count for a token JTI. Returns new count."""
    try:
        r = _get_redis()
        key = f"{SESSION_EXT_PREFIX}{jti}"
        count = await r.incr(key)
        if count == 1:
            await r.expire(key, ttl_seconds)
        return count
    except Exception:
        return 1
