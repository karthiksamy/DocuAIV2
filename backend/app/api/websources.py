"""
DocuAI — Web Sources API
Endpoints for adding website URLs, triggering crawls, and managing crawled content.
"""
import asyncio
import json
from typing import List, Optional
from urllib.parse import urlparse
from fastapi import APIRouter, Depends, HTTPException, BackgroundTasks
from fastapi.responses import StreamingResponse
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select, func
from pydantic import BaseModel, HttpUrl
from datetime import datetime

from app.core.database import get_db
from app.core.security import get_current_user
from app.models.user import User
from app.models.document import WebSource, WebPage
from app.services.vector_store import WEB_TABLE, delete_by_metadata, upsert_chunks

router = APIRouter()


# ── Pydantic schemas ──────────────────────────────────────────────────────────

class AddUrlRequest(BaseModel):
    url: str
    crawl_depth: int = 1           # 0=single page, 1=all links on page, 2=deeper
    max_pages: int = 20
    tags: List[str] = []
    #use_playwright: bool = True    # JS rendering
    #respect_robots: bool = True


class WebSourceResponse(BaseModel):
    id: int
    url: str
    domain: Optional[str]
    title: Optional[str]
    description: Optional[str]
    crawl_depth: int
    max_pages: int
    pages_crawled: int
    status: str
    error: Optional[str]
    is_indexed: bool
    tags: list
    created_at: datetime
    recrawl_interval_hours: Optional[int] = None
    last_crawled_at: Optional[datetime] = None

    class Config:
        from_attributes = True


class WebPageResponse(BaseModel):
    id: int
    url: str
    title: Optional[str]
    word_count: int
    is_indexed: bool
    http_status: Optional[int]
    crawled_at: datetime

    class Config:
        from_attributes = True


# ── Helpers ───────────────────────────────────────────────────────────────────

def get_domain(url: str) -> str:
    return urlparse(url).netloc.lower().lstrip("www.")


async def _index_pages_to_pgvector(source_id: int, owner_id: int, pages: List[WebPage]):
    """Index crawled pages into pgvector (PostgreSQL)."""
    from app.services.pdf_service import chunk_text

    all_ids, all_chunks, all_metas = [], [], []
    for page in pages:
        if not page.content or len(page.content.strip()) < 50:
            continue
        chunks = chunk_text(page.content)
        for i, chunk in enumerate(chunks):
            all_ids.append(f"web_{source_id}_page_{page.id}_chunk_{i}")
            all_chunks.append(chunk)
            all_metas.append({
                "source_id":   str(source_id),
                "page_id":     str(page.id),
                "owner_id":    str(owner_id),
                "url":         page.url,
                "title":       page.title or "",
                "chunk_index": str(i),
            })

    if not all_chunks:
        return 0

    await asyncio.to_thread(delete_by_metadata, WEB_TABLE, "source_id", str(source_id))
    await asyncio.to_thread(upsert_chunks, WEB_TABLE, all_chunks, all_ids, all_metas)
    return len(all_ids)


# ── Background crawl task ─────────────────────────────────────────────────────

async def run_crawl_bg(source_id: int, owner_id: int):
    """Full crawl + index as a background task."""
    from app.core.database import AsyncSessionLocal
    from app.services.crawler import crawl_website

    async with AsyncSessionLocal() as db:
        result = await db.execute(
            select(WebSource).where(WebSource.id == source_id)
        )
        source = result.scalar_one_or_none()
        if not source:
            return

        source.status = "crawling"
        await db.commit()

        pages_saved = []

        try:
            async for page_data in crawl_website(
                seed_url=source.url,
                max_pages=source.max_pages,
                depth=source.crawl_depth,
            ):
                # ❌ Skip errors or empty pages
                if page_data.get("error") or not page_data.get("text"):
                    continue

                # ✅ Set title once
                if not source.title and page_data.get("title"):
                    source.title = page_data["title"][:500]

                page = WebPage(
                    source_id=source_id,
                    url=page_data["url"],
                    title=page_data.get("title", "")[:500],
                    content=page_data.get("text", ""),
                    word_count=page_data.get("word_count", 0),
                    http_status=page_data.get("http_status", 200),
                    is_indexed=False,
                )

                db.add(page)
                await db.flush()

                pages_saved.append(page)
                source.pages_crawled = len(pages_saved)

                # 🔥 Commit every few pages (better performance)
                if len(pages_saved) % 5 == 0:
                    await db.commit()

            # Final commit
            await db.commit()

            # ✅ Index into pgvector
            if pages_saved:
                await _index_pages_to_pgvector(source_id, owner_id, pages_saved)

                for p in pages_saved:
                    p.is_indexed = True

            source.status = "done"
            source.is_indexed = bool(pages_saved)

            await db.commit()

        except Exception as e:
            source.status = "error"
            source.error = str(e)[:1000]
            await db.commit()


# ── Routes ────────────────────────────────────────────────────────────────────

@router.post("/", response_model=WebSourceResponse, status_code=201)
async def add_url(
    req: AddUrlRequest,
    background_tasks: BackgroundTasks,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Add a URL to crawl. Crawling starts in the background immediately."""
    # Normalise
    url = req.url.strip().rstrip("/")
    if not url.startswith(("http://", "https://")):
        url = "https://" + url

    # Validate URL is reachable (quick check)
    domain = get_domain(url)

    # Check for duplicate
    existing = await db.execute(
        select(WebSource).where(
            WebSource.owner_id == current_user.id,
            WebSource.url == url,
        )
    )
    if existing.scalar_one_or_none():
        raise HTTPException(400, f"URL already added: {url}")

    source = WebSource(
        owner_id=current_user.id,
        url=url,
        domain=domain,
        crawl_depth=max(0, min(req.crawl_depth, 3)),    # cap at 3
        max_pages=max(1, min(req.max_pages, 200)),       # cap at 200
        tags=req.tags,
        status="pending",
    )
    db.add(source)
    await db.commit()
    await db.refresh(source)

    # Start crawl in background
    background_tasks.add_task(run_crawl_bg, source.id, current_user.id)

    return source


@router.get("/", response_model=List[WebSourceResponse])
async def list_sources(
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    result = await db.execute(
        select(WebSource)
        .where(WebSource.owner_id == current_user.id)
        .order_by(WebSource.created_at.desc())
    )
    return result.scalars().all()


@router.get("/stats")
async def web_stats(
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    total = await db.scalar(
        select(func.count(WebSource.id)).where(WebSource.owner_id == current_user.id)
    )
    done = await db.scalar(
        select(func.count(WebSource.id)).where(
            WebSource.owner_id == current_user.id,
            WebSource.status == "done"
        )
    )
    pages = await db.scalar(
        select(func.sum(WebSource.pages_crawled)).where(WebSource.owner_id == current_user.id)
    )
    return {"total_sources": total or 0, "completed": done or 0,
            "total_pages": pages or 0}


@router.get("/{source_id}", response_model=WebSourceResponse)
async def get_source(
    source_id: int,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    result = await db.execute(
        select(WebSource).where(WebSource.id == source_id, WebSource.owner_id == current_user.id)
    )
    source = result.scalar_one_or_none()
    if not source:
        raise HTTPException(404, "Web source not found")
    return source


@router.get("/{source_id}/pages", response_model=List[WebPageResponse])
async def list_pages(
    source_id: int,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    # Verify ownership
    src = await db.execute(
        select(WebSource).where(WebSource.id == source_id, WebSource.owner_id == current_user.id)
    )
    if not src.scalar_one_or_none():
        raise HTTPException(404, "Web source not found")

    result = await db.execute(
        select(WebPage).where(WebPage.source_id == source_id).order_by(WebPage.crawled_at)
    )
    return result.scalars().all()


@router.post("/{source_id}/recrawl")
async def recrawl_source(
    source_id: int,
    background_tasks: BackgroundTasks,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    result = await db.execute(
        select(WebSource).where(WebSource.id == source_id, WebSource.owner_id == current_user.id)
    )
    source = result.scalar_one_or_none()
    if not source:
        raise HTTPException(404, "Web source not found")

    # Delete old pages & reset
    pages_result = await db.execute(select(WebPage).where(WebPage.source_id == source_id))
    for page in pages_result.scalars().all():
        await db.delete(page)

    # Remove old vectors from pgvector
    try:
        await asyncio.to_thread(delete_by_metadata, WEB_TABLE, "source_id", str(source_id))
    except Exception:
        pass

    source.status       = "pending"
    source.pages_crawled = 0
    source.is_indexed   = False
    source.error        = None
    await db.commit()

    background_tasks.add_task(run_crawl_bg, source.id, current_user.id)
    return {"message": "Recrawl started"}


class WebSourceUpdate(BaseModel):
    recrawl_interval_hours: Optional[int] = None   # None = disable auto-recrawl


@router.patch("/{source_id}", response_model=WebSourceResponse)
async def update_source(
    source_id: int,
    payload: WebSourceUpdate,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Update web source settings (e.g. auto-recrawl interval)."""
    result = await db.execute(
        select(WebSource).where(WebSource.id == source_id, WebSource.owner_id == current_user.id)
    )
    source = result.scalar_one_or_none()
    if not source:
        raise HTTPException(404, "Web source not found")

    if payload.recrawl_interval_hours is not None:
        source.recrawl_interval_hours = payload.recrawl_interval_hours if payload.recrawl_interval_hours > 0 else None
    elif 'recrawl_interval_hours' in payload.model_fields_set:
        source.recrawl_interval_hours = None

    await db.commit()
    await db.refresh(source)
    return WebSourceResponse.model_validate(source)


@router.delete("/{source_id}", status_code=204)
async def delete_source(
    source_id: int,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    result = await db.execute(
        select(WebSource).where(WebSource.id == source_id, WebSource.owner_id == current_user.id)
    )
    source = result.scalar_one_or_none()
    if not source:
        raise HTTPException(404, "Web source not found")

    # Remove vectors from pgvector
    import asyncio
    try:
        await asyncio.to_thread(delete_by_metadata, WEB_TABLE, "source_id", str(source_id))
    except Exception:
        pass

    await db.delete(source)
    await db.commit()
