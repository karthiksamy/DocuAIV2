"""
Table-aware chunking for markdown produced by Docling.

A plain sentence splitter cuts tables mid-row and leaves the column headings in
the first chunk only, so a value can no longer be tied to its row or column.
Here each table row is written as "Heading: value; Heading: value", rows are never
shared between chunks, and every chunk repeats the table title and headings.
"""
import html
import re
from typing import Callable, List, Tuple

# Small enough that the reranker (2 000 chars) and the chat context (4 000 chars)
# always see a whole chunk.
TABLE_CHUNK_TOKENS = 400
# Prose shorter than this between tables is kept with the following prose.
_MIN_PROSE_TOKENS = 40

_ROW_RE = re.compile(r"^\s*\|.*\|\s*$")
_SEPARATOR_RE = re.compile(r"^\s*\|(\s*:?-+:?\s*\|)+\s*$")
_YEAR_RE = re.compile(r"^(19|20)\d\d([-/–]\d{2,4})?$")


def split_blocks(text: str) -> List[Tuple[str, str]]:
    """Split markdown into ("prose", text) and ("table", text) blocks, in order."""
    blocks: List[Tuple[str, str]] = []
    prose: List[str] = []
    lines = text.split("\n")
    i = 0
    while i < len(lines):
        is_table = (
            _ROW_RE.match(lines[i])
            and i + 1 < len(lines)
            and _SEPARATOR_RE.match(lines[i + 1])
        )
        if not is_table:
            prose.append(lines[i])
            i += 1
            continue
        if "\n".join(prose).strip():
            blocks.append(("prose", "\n".join(prose).strip("\n")))
        prose = []
        start = i
        while i < len(lines) and _ROW_RE.match(lines[i]):
            i += 1
        blocks.append(("table", "\n".join(lines[start:i])))
    if "\n".join(prose).strip():
        blocks.append(("prose", "\n".join(prose).strip("\n")))
    return blocks


def _cells(line: str) -> List[str]:
    parts = re.split(r"(?<!\\)\|", line.strip()[1:-1])
    return [
        re.sub(r"\s+", " ", html.unescape(p.replace("\\|", "|").replace("\\_", "_"))).strip()
        for p in parts
    ]


def _is_value(cell: str) -> bool:
    """Contains a digit and is not just a year (years are common headings)."""
    return any(c.isdigit() for c in cell) and not _YEAR_RE.match(cell)


def _is_continuation(header: List[str], previous: List[str]) -> bool:
    """The 'header' of a table continued on the next page is really a data row."""
    return (
        len(header) == len(previous)
        and header != previous
        and any(_is_value(h) and not _is_value(p) for h, p in zip(header, previous))
    )


def _format_row(headers: List[str], cells: List[str]) -> List[str]:
    """Row as ["Heading: value", ...]; empty and merged (repeated) cells are dropped."""
    out: List[str] = []
    for i, value in enumerate(cells):
        if not value:
            continue
        name = headers[i] if i < len(headers) and headers[i] else f"Column {i + 1}"
        part = f"{name}: {value}"
        if not out or out[-1] != part:
            out.append(part)
    return out


def _title_from(prose: str) -> str:
    """The last line before a table is normally its caption or section heading."""
    for line in reversed(prose.split("\n")):
        line = line.strip().lstrip("#").strip()
        if any(c.isalpha() for c in line):
            return line if len(line) <= 200 else ""
    return ""


def _chunk_rows(title: str, headers: List[str], rows: List[List[str]],
                limit: int, count: Callable[[str], int]) -> List[str]:
    named = [h for i, h in enumerate(headers) if h and (i == 0 or h != headers[i - 1])]
    prefix_lines = [f"Table: {title}"] if title else []
    if named:
        prefix_lines.append("Columns: " + " | ".join(named))
    prefix = "\n".join(prefix_lines)
    # A very long heading list must not crowd out the rows themselves
    if count(prefix) > limit // 2:
        prefix = f"Table: {title}" if title else ""

    # One entry per line; an oversized row is split between cells, and each part
    # repeats the first cell so it still says which row it belongs to.
    budget = max(limit - count(prefix), limit // 2)
    lines: List[str] = []
    for cells in rows:
        parts = _format_row(headers, cells)
        if not parts:
            continue
        line = parts[0]
        for part in parts[1:]:
            if count(f"{line}; {part}") > budget and line != parts[0]:
                lines.append(line)
                line = parts[0]
            line = f"{line}; {part}"
        lines.append(line)

    chunks: List[str] = []
    current: List[str] = []
    used = 0
    for line in lines:
        size = count(line) + 1
        if current and used + size > budget:
            chunks.append("\n".join(filter(None, [prefix, *current])))
            current, used = [], 0
        current.append(line)
        used += size
    if current:
        chunks.append("\n".join(filter(None, [prefix, *current])))
    return chunks


def chunk_document(text: str, split_prose: Callable[[str], List[str]],
                   count_tokens: Callable[[str], int], chunk_size: int) -> List[str]:
    """
    Chunk a document: prose through split_prose, tables row by row.
    split_prose must itself respect chunk_size.
    """
    blocks = split_blocks(text)
    if not any(kind == "table" for kind, _ in blocks):
        return split_prose(text)

    limit = min(chunk_size, TABLE_CHUNK_TOKENS)
    chunks: List[str] = []
    pending = ""             # prose not yet emitted
    since_table = ""         # prose since the previous table
    headers: List[str] = []
    title = ""

    for kind, block in blocks:
        if kind == "prose":
            pending = f"{pending}\n\n{block}".strip()
            since_table = block
            continue

        if pending and count_tokens(pending) >= _MIN_PROSE_TOKENS:
            chunks.extend(split_prose(pending))
            pending = ""

        lines = block.split("\n")
        header, rows = _cells(lines[0]), [_cells(line) for line in lines[2:]]
        # Only a page number or running header may sit between two halves of a table
        adjacent = bool(headers) and count_tokens(since_table) < _MIN_PROSE_TOKENS \
            and "#" not in since_table
        if adjacent and _is_continuation(header, headers):
            rows.insert(0, header)
        elif not (adjacent and header == headers):
            filled = [h for h in header if h]
            title = _title_from(since_table)
            if filled and sum(map(_is_value, filled)) > len(filled) / 2:
                rows.insert(0, header)          # table without a heading row
                headers = [""] * len(header)
            else:
                headers = header
        since_table = ""

        if rows:
            chunks.extend(_chunk_rows(title, headers, rows, limit, count_tokens))
        else:                                   # heading-only table: keep its text
            pending = f"{pending}\n\n{' | '.join(filter(None, header))}".strip()

    if pending:
        chunks.extend(split_prose(pending))
    return [c.strip() for c in chunks if c.strip()]
