"""
analytics.py
------------
Usage Analytics Dashboard — admin-only aggregate stats.
"""

from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends
from sqlalchemy import select, func, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db
from app.core.security import get_current_admin
from app.models.user import User

router = APIRouter()


@router.get("/summary")
async def get_summary(
    db: AsyncSession = Depends(get_db),
    _: User = Depends(get_current_admin),
):
    """High-level counts for the dashboard cards."""
    rows = await db.execute(text("""
        SELECT
            (SELECT COUNT(*) FROM documents WHERE is_expired = FALSE)          AS total_documents,
            (SELECT COUNT(*) FROM documents WHERE created_at >= NOW() - INTERVAL '7 days')  AS docs_this_week,
            (SELECT COUNT(*) FROM users WHERE is_active = TRUE)                AS total_users,
            (SELECT COUNT(*) FROM chat_sessions WHERE is_active = TRUE)        AS total_chat_sessions,
            (SELECT COUNT(*) FROM chat_messages WHERE role = 'user')           AS total_queries,
            (SELECT COUNT(*) FROM letter_sessions WHERE is_active = TRUE)      AS total_letter_sessions,
            (SELECT COUNT(*) FROM letter_messages WHERE role = 'assistant')    AS total_letters_generated,
            (SELECT COUNT(*) FROM doc_gen_history)                             AS total_docs_generated,
            (SELECT COUNT(*) FROM kb_articles WHERE is_active = TRUE)         AS total_kb_articles,
            (SELECT COUNT(*) FROM knowledge_gaps WHERE is_resolved = FALSE)    AS open_knowledge_gaps,
            (SELECT COUNT(*) FROM documents WHERE expires_at IS NOT NULL
                AND expires_at < NOW() + INTERVAL '30 days'
                AND is_expired = FALSE)                                         AS expiring_soon
    """))
    row = rows.mappings().first()
    return dict(row) if row else {}


@router.get("/documents-over-time")
async def documents_over_time(
    days: int = 30,
    db: AsyncSession = Depends(get_db),
    _: User = Depends(get_current_admin),
):
    """Documents uploaded per day for the last N days."""
    result = await db.execute(text("""
        SELECT DATE(created_at AT TIME ZONE 'UTC') AS day, COUNT(*) AS count
        FROM documents
        WHERE created_at >= NOW() - (:days * INTERVAL '1 day')
        GROUP BY day
        ORDER BY day
    """), {"days": days})
    return [{"day": str(r.day), "count": r.count} for r in result]


@router.get("/chats-over-time")
async def chats_over_time(
    days: int = 30,
    db: AsyncSession = Depends(get_db),
    _: User = Depends(get_current_admin),
):
    result = await db.execute(text("""
        SELECT DATE(created_at AT TIME ZONE 'UTC') AS day, COUNT(*) AS count
        FROM chat_messages
        WHERE role = 'user' AND created_at >= NOW() - (:days * INTERVAL '1 day')
        GROUP BY day
        ORDER BY day
    """), {"days": days})
    return [{"day": str(r.day), "count": r.count} for r in result]


@router.get("/top-documents")
async def top_documents(
    limit: int = 10,
    db: AsyncSession = Depends(get_db),
    _: User = Depends(get_current_admin),
):
    """Documents with the most chat sessions."""
    result = await db.execute(text("""
        SELECT d.id, d.original_filename AS filename, d.doc_type,
               COUNT(cs.id) AS session_count
        FROM documents d
        LEFT JOIN chat_sessions cs ON cs.document_id = d.id
        GROUP BY d.id, d.original_filename, d.doc_type
        ORDER BY session_count DESC
        LIMIT :limit
    """), {"limit": limit})
    return [dict(r._mapping) for r in result]


@router.get("/top-users")
async def top_users(
    limit: int = 10,
    db: AsyncSession = Depends(get_db),
    _: User = Depends(get_current_admin),
):
    result = await db.execute(text("""
        SELECT u.id, u.username, u.full_name, u.role,
               COUNT(DISTINCT cs.id) AS chat_sessions,
               COUNT(DISTINCT ls.id) AS letter_sessions
        FROM users u
        LEFT JOIN chat_sessions cs ON cs.user_id = u.id
        LEFT JOIN letter_sessions ls ON ls.user_id = u.id
        GROUP BY u.id, u.username, u.full_name, u.role
        ORDER BY (COUNT(DISTINCT cs.id) + COUNT(DISTINCT ls.id)) DESC
        LIMIT :limit
    """), {"limit": limit})
    return [dict(r._mapping) for r in result]


@router.get("/knowledge-gaps")
async def top_knowledge_gaps(
    limit: int = 20,
    db: AsyncSession = Depends(get_db),
    _: User = Depends(get_current_admin),
):
    result = await db.execute(text("""
        SELECT query, max_score, result_count, is_resolved, created_at
        FROM knowledge_gaps
        ORDER BY is_resolved ASC, created_at DESC
        LIMIT :limit
    """), {"limit": limit})
    return [dict(r._mapping) for r in result]


@router.get("/storage")
async def storage_stats(
    db: AsyncSession = Depends(get_db),
    _: User = Depends(get_current_admin),
):
    result = await db.execute(text("""
        SELECT
            COUNT(*) AS total_files,
            COALESCE(SUM(file_size), 0) AS total_bytes,
            COALESCE(SUM(page_count), 0) AS total_pages,
            COALESCE(SUM(chunk_count), 0) AS total_chunks
        FROM documents WHERE is_expired = FALSE
    """))
    row = result.mappings().first()
    return dict(row) if row else {}


@router.get("/doc-types")
async def doc_type_breakdown(
    db: AsyncSession = Depends(get_db),
    _: User = Depends(get_current_admin),
):
    result = await db.execute(text("""
        SELECT COALESCE(doc_type, 'unknown') AS doc_type, COUNT(*) AS count
        FROM documents WHERE is_expired = FALSE
        GROUP BY doc_type ORDER BY count DESC
    """))
    return [dict(r._mapping) for r in result]
