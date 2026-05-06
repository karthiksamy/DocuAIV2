"""
DocuAI — Web Crawler Service
Crawls websites using Playwright (JS-rendered) with readability extraction.
Supports: single pages, full site crawling with depth, robots.txt respect.
"""
import asyncio
import re
import hashlib
from urllib.parse import urljoin, urlparse, urldefrag
from typing import List, Dict, Set, Optional, AsyncGenerator
import json
import structlog
import httpx
from bs4 import BeautifulSoup


logger = structlog.get_logger()
HEADERS = {
    "User-Agent": "DocuAI-Crawler/1.0"
}
# ── Helpers ───────────────────────────────────────────────────────────────────

def normalize_url(url: str) -> str:
    """Strip fragment, trailing slash, lowercase scheme+host."""
    url, _ = urldefrag(url)
    parsed = urlparse(url)
    normalized = parsed._replace(
        scheme=parsed.scheme.lower(),
        netloc=parsed.netloc.lower(),
    )
    return normalized.geturl().rstrip("/")


def same_domain(base_url: str, target_url: str) -> bool:
    base_host   = urlparse(base_url).netloc.lower()
    target_host = urlparse(target_url).netloc.lower()
    # Allow www. variants
    return (base_host == target_host or
            base_host == f"www.{target_host}" or
            f"www.{base_host}" == target_host)


def is_crawlable_link(href: str) -> bool:
    """Filter out mailto, tel, javascript, anchors, assets."""
    if not href:
        return False
    href = href.strip()
    skip_prefixes = ("mailto:", "tel:", "javascript:", "data:", "#", "ftp:")
    skip_extensions = (".pdf", ".jpg", ".jpeg", ".png", ".gif", ".svg",
                       ".zip", ".gz", ".tar", ".mp4", ".mp3", ".css", ".js")
    if any(href.startswith(p) for p in skip_prefixes):
        return False
    if any(href.lower().endswith(e) for e in skip_extensions):
        return False
    return True


def extract_clean_text(html: str, url: str = "") -> tuple[str, str]:
    """
    Extract clean readable text from HTML using readability-lxml.
    Returns (title, clean_text).
    """
    try:
        from readability import Document as ReadDoc
        doc = ReadDoc(html)
        title = doc.title() or ""
        summary_html = doc.summary()
        # Strip remaining HTML tags
        from bs4 import BeautifulSoup
        soup = BeautifulSoup(summary_html, "lxml")
        text = soup.get_text(separator="\n", strip=True)
        return title, text
    except Exception:
        pass

    # Fallback: BeautifulSoup only
    try:
        from bs4 import BeautifulSoup
        soup = BeautifulSoup(html, "lxml")
        title = soup.title.string if soup.title else ""
        for tag in soup(["script", "style", "nav", "footer", "header",
                          "aside", "noscript", "iframe"]):
            tag.decompose()
        text = soup.get_text(separator="\n", strip=True)
        return title or "", text
    except Exception as e:
        logger.error("Text extraction failed", error=str(e))
        return "", ""


def extract_links(html: str, base_url: str) -> List[str]:
    """Extract all href links from HTML, resolved to absolute URLs."""
    try:
        from bs4 import BeautifulSoup
        soup = BeautifulSoup(html, "lxml")
        links = []
        for tag in soup.find_all("a", href=True):
            href = tag["href"].strip()
            if not is_crawlable_link(href):
                continue
            absolute = urljoin(base_url, href)
            links.append(normalize_url(absolute))
        return list(set(links))
    except Exception:
        return []


# ── Robots.txt ────────────────────────────────────────────────────────────────

_robots_cache: Dict[str, Set[str]] = {}


async def get_disallowed_paths(domain_url: str) -> Set[str]:
    """Fetch and parse robots.txt for a domain."""
    if domain_url in _robots_cache:
        return _robots_cache[domain_url]

    parsed = urlparse(domain_url)
    robots_url = f"{parsed.scheme}://{parsed.netloc}/robots.txt"
    disallowed: Set[str] = set()

    try:
        import aiohttp
        async with aiohttp.ClientSession() as session:
            async with session.get(robots_url, timeout=aiohttp.ClientTimeout(total=5)) as r:
                if r.status == 200:
                    text = await r.text()
                    user_agent_block = False
                    for line in text.splitlines():
                        line = line.strip()
                        if line.lower().startswith("user-agent:"):
                            agent = line.split(":", 1)[1].strip()
                            user_agent_block = agent in ("*", "docuai-bot")
                        elif user_agent_block and line.lower().startswith("disallow:"):
                            path = line.split(":", 1)[1].strip()
                            if path:
                                disallowed.add(path)
    except Exception:
        pass

    _robots_cache[domain_url] = disallowed
    return disallowed


def is_allowed_by_robots(url: str, disallowed: Set[str]) -> bool:
    path = urlparse(url).path
    return not any(path.startswith(d) for d in disallowed)


# ── Page fetcher ──────────────────────────────────────────────────────────────

async def fetch_page_playwright(url: str, timeout_ms: int = 15000) -> Optional[str]:
    """Fetch a URL using Playwright (handles JS-rendered pages)."""
    try:
        from playwright.async_api import async_playwright
        async with async_playwright() as p:
            browser = await p.chromium.launch(
                headless=True,
                args=["--no-sandbox", "--disable-setuid-sandbox",
                      "--disable-dev-shm-usage", "--disable-gpu"],
            )
            page = await browser.new_page(
                user_agent="DocuAI-Crawler/1.0 (compatible; +https://github.com/docuai)",
                viewport={"width": 1280, "height": 800},
            )
            await page.set_extra_http_headers({"Accept-Language": "en-US,en;q=0.9"})
            await page.goto(url, wait_until="domcontentloaded", timeout=timeout_ms)
            # Wait a bit for JS-heavy sites
            await page.wait_for_timeout(1500)
            html = await page.content()
            await browser.close()
            return html
    except Exception as e:
        logger.warning("Playwright fetch failed", url=url, error=str(e))
        return None


async def fetch_page(url: str):
    try:
        async with httpx.AsyncClient(
            timeout=15,
            follow_redirects=True,
            headers=HEADERS
        ) as client:
            res = await client.get(url)

        soup = BeautifulSoup(res.text, "html.parser")

        # Remove unwanted tags
        for tag in soup(["script", "style", "nav", "footer", "header", "aside"]):
            tag.decompose()

        # Extract text
        text = soup.get_text(separator=" ", strip=True)
        title = soup.title.string if soup.title else ""

        # Extract links (same domain only)
        links = []
        for a in soup.find_all("a", href=True):
            href = urljoin(url, a["href"])
            if urlparse(href).netloc == urlparse(url).netloc:
                links.append(href)

        return {
            "url": url,
            "title": title,
            "text": text,
            "links": list(set(links)),
            "word_count": len(text.split()),
            "http_status": res.status_code,
        }

    except Exception as e:
        return {"url": url, "error": str(e)}

async def fetch_page_aiohttp(url: str) -> Optional[tuple[str, int]]:
    """Fallback: simple aiohttp fetch. Returns (html, status)."""
    try:
        import aiohttp
        headers = {
            "User-Agent": "DocuAI-Crawler/1.0",
            "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        }
        async with aiohttp.ClientSession() as session:
            async with session.get(url, headers=headers,
                                   timeout=aiohttp.ClientTimeout(total=15),
                                   allow_redirects=True,
                                   ssl=False) as r:
                if r.status == 200:
                    html = await r.text(errors="replace")
                    return html, r.status
                return None, r.status
    except Exception as e:
        logger.warning("aiohttp fetch failed", url=url, error=str(e))
        return None, 0


# ── Main crawler ──────────────────────────────────────────────────────────────

async def crawl_website(seed_url: str, max_pages=20, depth=1):
    visited = set()
    queue = [(seed_url, 0)]

    while queue and len(visited) < max_pages:
        url, d = queue.pop(0)

        if url in visited or d > depth:
            continue

        visited.add(url)

        page = await fetch_page(url)

        if page.get("error"):
            yield page
            continue

        yield page

        # Follow links
        for link in page["links"][:10]:
            if link not in visited:
                queue.append((link, d + 1))


async def crawl_single_page(url: str, use_playwright: bool = True) -> Dict:
    """Crawl exactly one page — no link following."""
    async for page in crawl_website(url, max_pages=1, depth=0,
                                    use_playwright=use_playwright):
        return page
    return {"url": url, "title": "", "text": "", "word_count": 0,
            "http_status": 0, "error": "No content"}
