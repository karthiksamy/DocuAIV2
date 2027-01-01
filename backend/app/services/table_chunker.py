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

# Bigger chunks hold more rows, so lists come out more complete. The character limit
# is what the reranker reads of a chunk; rows past it would not count in the ranking.
TABLE_CHUNK_TOKENS = 800
TABLE_CHUNK_CHARS = 2000
# Prose shorter than this between tables is kept with the following prose.
_MIN_PROSE_TOKENS = 40

_ROW_RE = re.compile(r"^\s*\|.*\|\s*$")
_SEPARATOR_RE = re.compile(r"^\s*\|(\s*:?-+:?\s*\|)+\s*$")
_YEAR_RE = re.compile(r"^(19|20)\d\d([-/–]\d{2,4})?$")


# Written into the text before each page so chunks know their page; never stored
_PAGE_RE = re.compile(r"\[\[page:(\d+)\]\]")


def mark_page(number: int, text: str) -> str:
    return f"[[page:{number}]]\n\n{text}" if text.strip() else ""


def strip_pages(text: str) -> str:
    return _PAGE_RE.sub("", text).strip()


def split_pages(text: str) -> List[str]:
    """Text cut at the page markers, with the markers as separate items."""
    return [part for part in re.split(r"(\[\[page:\d+\]\])", text) if part.strip()]


def is_page_mark(text: str) -> bool:
    return bool(_PAGE_RE.fullmatch(text.strip()))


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


def _is_numbering(cells: List[str]) -> bool:
    """The "(1) | (2) | (3)" line under the headings of many official tables."""
    numbers = [re.sub(r"[().\s]", "", c) for c in cells]
    return len(cells) > 2 and numbers == [str(i) for i in range(1, len(cells) + 1)]


def _section_name(cells: List[str]) -> str:
    """Text of a group row ("Air Force" across the table), a heading for the rows below.

    A merged cell arrives either repeated in every column or in the first column only.
    """
    if len(cells) < 3 or not (len(set(cells)) == 1 or not any(cells[1:])):
        return ""
    name = cells[0]
    return name if sum(c.isalpha() for c in name) > 3 and "total" not in name.lower() else ""


def _merge_subheadings(header: List[str], rows: List[List[str]]) -> List[str]:
    """Join a second heading row, left as the first data row by older Docling versions.

    Recognised by a merged heading above it (the same text in neighbouring columns)
    with different, non-numeric texts below. The row is removed from rows.
    """
    if not rows or len(rows[0]) != len(header):
        return header
    second = rows[0]
    split = any(
        a and a == b and x and y and x != y
        for a, b, x, y in zip(header, header[1:], second, second[1:])
    )
    if not split or any(map(_is_value, second)):
        return header
    # Every other column must be a heading that spans both rows, or have nothing below it
    for i, (top, low) in enumerate(zip(header, second)):
        merged = top in (header[i - 1] if i else None, header[i + 1] if i + 1 < len(header) else None)
        if not merged and low and top and low != top:
            return header
    rows.pop(0)
    return [top if not low or low == top else f"{top} - {low}" if top else low
            for top, low in zip(header, second)]


def _title_from(prose: str) -> str:
    """The last line before a table is normally its caption or section heading."""
    for line in reversed(prose.split("\n")):
        line = line.strip().lstrip("#").strip()
        if any(c.isalpha() for c in line):
            return line if len(line) <= 200 else ""
    return ""


def _chunk_rows(title: str, headers: List[str], rows: List[Tuple[str, List[str]]],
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
    for section, cells in rows:
        parts = _format_row(headers, cells)
        if not parts:
            continue
        if section:
            parts[0] = f"Section: {section}; {parts[0]}"
        line = parts[0]
        for part in parts[1:]:
            if count(f"{line}; {part}") > budget and line != parts[0]:
                lines.append(line)
                line = parts[0]
            line = f"{line}; {part}"
        lines.append(line)

    chunks: List[str] = []
    current: List[str] = []
    used, chars = 0, len(prefix)
    for line in lines:
        size = count(line) + 1
        if current and (used + size > budget or chars + len(line) + 1 > TABLE_CHUNK_CHARS):
            chunks.append("\n".join(filter(None, [prefix, *current])))
            current, used, chars = [], 0, len(prefix)
        current.append(line)
        used += size
        chars += len(line) + 1
    if current:
        chunks.append("\n".join(filter(None, [prefix, *current])))
    return chunks


def chunk_document(text: str, split_prose: Callable[[str], List[str]],
                   count_tokens: Callable[[str], int], chunk_size: int) -> List[str]:
    return [chunk for chunk, _ in chunk_with_pages(text, split_prose, count_tokens, chunk_size)]


def chunk_with_pages(text: str, split_prose: Callable[[str], List[str]],
                     count_tokens: Callable[[str], int], chunk_size: int) -> List[Tuple[str, str]]:
    """Chunks with their page ("12", "12-13", or "" when the text has no page markers)."""
    order = [int(n) for n in _PAGE_RE.findall(text)]
    out: List[Tuple[str, str]] = []
    current = None
    for chunk in _chunk_marked(text, split_prose, count_tokens, chunk_size):
        marks = [int(n) for n in _PAGE_RE.findall(chunk)]
        first = current
        if marks:
            at = order.index(marks[0])
            # Text before the first marker belongs to the page before it
            first = marks[0] if at == 0 or _PAGE_RE.match(chunk.strip()) else order[at - 1]
            current = marks[-1]
            if _PAGE_RE.search(chunk.strip()[-16:]) and chunk.strip().endswith("]]") and len(marks) > 1:
                last = marks[-2]        # nothing of the last page is in this chunk yet
            else:
                last = marks[-1]
        else:
            last = current
        body = strip_pages(chunk)
        if body:
            page = "" if first is None else str(first) if first >= last else f"{first}-{last}"
            out.append((body, page))
    return out


def _chunk_marked(text: str, split_prose: Callable[[str], List[str]],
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
    page = ""                # marker of the page being read
    section = ""             # carried over when a table continues on the next page

    for kind, block in blocks:
        if kind == "prose":
            pending = f"{pending}\n\n{block}".strip()
            since_table = strip_pages(block)
            marks = _PAGE_RE.findall(block)
            page = f"[[page:{marks[-1]}]]\n" if marks else page
            continue

        if pending and count_tokens(strip_pages(pending)) >= _MIN_PROSE_TOKENS:
            chunks.extend(split_prose(pending))
            pending = ""

        lines = block.split("\n")
        header, rows = _cells(lines[0]), [_cells(line) for line in lines[2:]]
        header = _merge_subheadings(header, rows)
        # Only a page number or running header may sit between two halves of a table
        adjacent = bool(headers) and count_tokens(since_table) < _MIN_PROSE_TOKENS \
            and "#" not in since_table
        if adjacent and _is_continuation(header, headers):
            rows.insert(0, header)
        elif not (adjacent and header == headers):
            filled = [h for h in header if h]
            title, section = _title_from(since_table), ""
            if filled and sum(map(_is_value, filled)) > len(filled) / 2:
                rows.insert(0, header)          # table without a heading row
                headers = [""] * len(header)
            else:
                headers = header
        since_table = ""

        labelled = []
        for i, cells in enumerate(rows):
            if _section_name(cells) and i + 1 < len(rows):
                section = _section_name(cells)
            elif not _is_numbering(cells):
                if "grand total" in " ".join(cells).lower():
                    section = ""        # covers the whole table, not the last group
                labelled.append((section, cells))

        if labelled:
            chunks.extend(page + c for c in _chunk_rows(title, headers, labelled, limit, count_tokens))
        else:                                   # heading-only table: keep its text
            pending = f"{pending}\n\n{' | '.join(filter(None, header))}".strip()

    if pending:
        chunks.extend(split_prose(pending))
    return [c.strip() for c in chunks if c.strip()]
