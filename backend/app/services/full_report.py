"""
Full-report mode: answer from every chunk of one document instead of the best matches.

The chunks are read in order, in parts that fit the model. Notes are taken from each
part, condensed if they are too long, and the answer is written from the notes.
A short document skips the notes and is given to the model whole.
"""
import asyncio
import json
import re
import time
from typing import AsyncGenerator, Dict, List, Optional, Tuple

import structlog

from app.core.runtime_config import runtime_cfg
from app.services import ai_service as ai

logger = structlog.get_logger()

# Small models overlook details in long inputs, so parts stay below this
MAX_PART_TOKENS = 5000
MAX_CONDENSE_ROUNDS = 4

_DOC = r"(?:pdf|document|report|file|book|manual|circular)"
_WHOLE = re.compile(
    rf"\b(?:entire|complete|whole|full)\s+(?:[\w-]+\s+){{0,2}}{_DOC}\b"
    rf"|\b(?:brief|summary|synopsis|gist|overview)\s+(?:of|on)\s+(?:the|this)\s+(?:[\w-]+\s+)?{_DOC}\b"
    rf"|\bsummari[sz]e\s+(?:the|this)\s+(?:[\w-]+\s+)?{_DOC}\b"
    r"|^\s*summari[sz]e(?:\s+(?:it|this))?\s*[.!]?\s*$",
    re.IGNORECASE,
)

_NOTES_PROMPT = (
    "You take notes from one part of an official document. Someone else will write the final "
    "answer from your notes alone and will not see the document, so nothing important may be lost.\n"
    "- Record every fact, figure, date, name, amount, area, finding, problem, recommendation and decision.\n"
    "- Copy figures exactly. Keep table data as Markdown tables with all rows.\n"
    "- End each note with its page, such as (p. 12), when the page is given.\n"
    "- Say which table or section a figure comes from. Mark anything unclear or contradictory.\n"
    "- No introduction, no opinion, nothing that is not in the text."
)
_CONDENSE_PROMPT = (
    "Shorten these notes from an official document. Merge repeats and cut wording, but keep every "
    "figure, date, name, table row, finding and recommendation, with its page reference. "
    "Output only the notes."
)
_ANSWER_PROMPT = (
    "You write for senior government officers. Below is {source} the document \"{filename}\". "
    "Carry out the user's request from it.\n"
    "- Follow the user's headings, order and instructions. Where they ask for something the document "
    "does not contain, say so under that heading.\n"
    "- Use only what is given. Never invent or estimate figures, dates, pages or recommendations.\n"
    "- Give page references such as (p. 12) where they are available."
)


def wants_full_report(message: str) -> bool:
    """True when the request is about the document as a whole, e.g. a brief of the report."""
    return bool(_WHOLE.search(message))


def read_document(document_id: int) -> List[Dict]:
    """All chunks of a document in order: [{"text", "page"}]. Page is None if not known."""
    from app.services.vector_store import DOC_TABLE, _db
    with _db() as conn:
        with conn.cursor() as cur:
            cur.execute(
                f"""SELECT content, metadata->>'page' FROM {DOC_TABLE}
                    WHERE metadata @> %s::jsonb
                    ORDER BY (metadata->>'chunk_index')::int""",
                (json.dumps({"document_id": str(document_id)}),),
            )
            return [{"text": text, "page": page} for text, page in cur.fetchall()]


def _render(chunks: List[Dict]) -> str:
    out, page = [], None
    for c in chunks:
        if c["page"] and c["page"] != page:
            page = c["page"]
            out.append(f"[Page {page}]")
        out.append(c["text"])
    return "\n\n".join(out)


def _pages(chunks: List[Dict]) -> str:
    numbers = [int(n) for c in chunks if c["page"] for n in re.findall(r"\d+", c["page"])]
    if not numbers:
        return ""
    return f"{min(numbers)}-{max(numbers)}" if min(numbers) != max(numbers) else str(numbers[0])


def _group(texts: List[str], limit: int) -> List[List[int]]:
    """Consecutive indexes grouped so each group stays within limit tokens."""
    groups: List[List[int]] = []
    used = 0
    for i, text in enumerate(texts):
        size = ai._estimate_tokens(text) + 8
        if groups and used + size <= limit:
            groups[-1].append(i)
            used += size
        else:
            groups.append([i])
            used = size
    return groups


def _status(text: str) -> str:
    return json.dumps({"type": "status", "content": text})


async def _complete(model: str, system: str, user: str, max_tokens: int) -> Tuple[str, str, str]:
    """(text, finish reason, error)"""
    text, reason, error = "", "", ""
    messages = [{"role": "system", "content": system}, {"role": "user", "content": user}]
    async for event in ai.generate(model, messages, 0.1, max_tokens):
        if event["type"] == "token":
            text += event["content"]
        elif event["type"] == "finish":
            reason = event["reason"]
        elif event["type"] == "error":
            error = event["content"]
    # Reasoning models may put their thinking into the reply
    text = re.sub(r"<think>.*?(?:</think>|$)", "", text, flags=re.DOTALL).strip()
    return text, reason, error


async def full_report_stream(
    request: str, document_id: int, filename: str, model: Optional[str] = None,
) -> AsyncGenerator[str, None]:
    """Same events as ai_service.chat_stream."""
    start = time.time()
    model = model or runtime_cfg.default_model
    ctx = runtime_cfg.llm_context_size
    chunks = await asyncio.to_thread(read_document, document_id)
    if not chunks:
        yield json.dumps({"type": "error", "content": "This document has no indexed text yet. Reindex it and try again."})
        return

    answer_system = _ANSWER_PROMPT + ai.ANSWER_FORMAT
    answer_tokens = ctx // 3
    room = ctx - answer_tokens - ai._estimate_tokens(answer_system) - ai._estimate_tokens(request) - 100
    if room < 1000:
        yield json.dumps({"type": "error", "content":
            f"The LLM Context Size ({ctx}) is too small to read a whole report with this request. "
            "Set it to 16384 in Admin and try again."})
        return

    missed: List[str] = []      # pages that could not be read
    cut_short = False
    whole = _render(chunks)
    if ai._estimate_tokens(whole) <= room:
        source, material = "the full text of", whole
    else:
        source = "a complete set of notes on"
        notes_tokens = min(2000, ctx // 4)
        focus = request[:1500]
        part_limit = max(800, min(MAX_PART_TOKENS, ctx - notes_tokens
                                  - ai._estimate_tokens(_NOTES_PROMPT + focus) - 200))
        queue = [[chunks[i] for i in g] for g in _group([c["text"] for c in chunks], part_limit)]
        notes: List[str] = []
        done = 0
        while queue:
            part = queue.pop(0)
            pages = _pages(part)
            where = f"pages {pages}" if pages else f"part {done + 1}"
            yield _status(f"Reading the whole report: {done * 100 // len(chunks)}% ({where})")
            user = (f"{_render(part)}\n\n---\nThe notes will be used for this request:\n{focus}\n\n"
                    f"Write the notes for {where} now.")
            text, reason, error = await _complete(model, _NOTES_PROMPT, user, notes_tokens)
            if error and not notes and not missed:
                # Failing on the very first part: the model or service is not usable
                yield json.dumps({"type": "error", "content": error})
                return
            if error or not text:
                await asyncio.sleep(5)
                text, reason, error = await _complete(model, _NOTES_PROMPT, user, notes_tokens)
            if reason == "length" and len(part) > 1:
                # Notes were cut off: take them again from two smaller parts
                half = len(part) // 2
                queue[:0] = [part[:half], part[half:]]
                continue
            cut_short = cut_short or reason == "length"
            done += len(part)
            if text:
                notes.append(f"## Notes on {where}\n{text}")
            else:
                missed.append(where)
                logger.warning("Full report: part not read", document_id=document_id, part=where, error=error)

        rounds = 0
        while ai._estimate_tokens("\n\n".join(notes)) > room and rounds < MAX_CONDENSE_ROUNDS:
            rounds += 1
            groups = _group(notes, part_limit)
            shorter: List[str] = []
            for n, group in enumerate(groups, 1):
                yield _status(f"Combining notes: {n} of {len(groups)}")
                joined = "\n\n".join(notes[i] for i in group)
                # Aim for a size that fits, leaving some room for uneven groups
                target = max(300, int(room * 0.9 / len(groups)))
                text, reason, error = await _complete(
                    model, _CONDENSE_PROMPT, f"{joined}\n\n---\nUse at most about {target * 3 // 4} words.",
                    min(notes_tokens, target))
                cut_short = cut_short or reason == "length"
                shorter.append(text or joined)
            notes = shorter
        # Last resort, reported below the answer
        while len(notes) > 1 and ai._estimate_tokens("\n\n".join(notes)) > room:
            dropped = notes.pop()
            cut_short = True
            logger.warning("Full report: notes did not fit", document_id=document_id, chars=len(dropped))
        material = "\n\n".join(notes)
        if not notes:
            yield json.dumps({"type": "error", "content": "The model returned no notes for this report. Try another chat model."})
            return

    yield _status("Writing the answer")
    messages = [
        {"role": "system", "content": answer_system.replace("{source}", source).replace("{filename}", filename)},
        {"role": "user", "content": f"{material}\n\n---\nREQUEST:\n{request}"},
    ]
    used = sum(ai._estimate_tokens(m["content"]) for m in messages)
    reason = ""
    async for event in ai.generate(model, messages, 0.1, max(500, ctx - used)):
        if event["type"] == "finish":
            reason = event["reason"]
        elif event["type"] != "status":
            yield json.dumps(event)
            if event["type"] == "error":
                return

    pages = _pages(chunks)
    footer = f"\n\n---\n*Read in full: {filename}" + (f", pages {pages}" if pages else "") + ".*"
    if missed:
        footer += f"\n\n**Not read because of errors:** {', '.join(missed)}."
    if cut_short:
        footer += "\n\n**Some notes were shortened to fit the model**, so details may be missing. A larger LLM Context Size in Admin helps."
    if reason == "length":
        footer += "\n\n**The answer was cut off** because the model ran out of space. Ask for the remaining sections separately."
    elif reason == "interrupted":
        footer += "\n\n**The answer was interrupted** because the AI service stopped responding. Please try again."
    if not pages:
        footer += "\n\n*Page references are not available until this document is reindexed.*"
    yield json.dumps({"type": "token", "content": footer})
    yield json.dumps({
        "type": "done",
        "response_time_ms": int((time.time() - start) * 1000),
        "sources": [{"type": "document", "content": f"Whole document, {len(chunks)} sections",
                     "document_id": str(document_id), "filename": filename, "score": 1.0}],
    })
