"""
ai_service.py
-------------
Streaming chat with unified RAG over PostgreSQL + pgvector.

RAG pipeline per query:
  1. Query rewriting  — abbreviation expansion + vague follow-up enrichment
  2. Unified search   — pgvector ANN → BM25 → cross-encoder rerank (docs + web, parallel)
  3. Context build    — assemble ranked chunks into LLM context block
  4. Ollama stream    — full history + context → LLM → token stream
"""

import time
import json
import asyncio
import re
import httpx
from typing import AsyncGenerator, Dict, List, Optional

import structlog

from app.core.config import settings
from app.services.pdf_service import (
    search_documents,
    extract_reference_number,
    DOC_SCORE_THRESHOLD,
    SOURCE_SCORE_THRESHOLD,
)
from app.services.web_search import search_web_content
from app.services.embedding import embed_texts

logger = structlog.get_logger()


def _make_streaming_transport() -> httpx.AsyncHTTPTransport:
    """
    httpx transport with TCP SO_KEEPALIVE enabled for all LLM backends.

    Any long-running streaming connection can be silently dropped by:
      • WSL2 (dev)     — Hyper-V virtual NIC NATs idle flows away
      • Ubuntu+Docker  — iptables conntrack expires idle Docker bridge flows
      • Network gear   — firewalls / load balancers with idle-timeout rules
    This applies to Ollama AND every OpenAI-compat backend (vLLM, LocalAI,
    LM Studio, llama.cpp, AnythingLLM).
    Keepalive probes (every 15 s, up to 6 missed probes) let the OS detect a
    dead socket quickly so we get a real exception instead of hanging until the
    httpx read-timeout fires.
    """
    import socket
    opts: list = []
    try:
        opts = [
            (socket.SOL_SOCKET,  socket.SO_KEEPALIVE,   1),
            (socket.IPPROTO_TCP, socket.TCP_KEEPIDLE,   5),
            (socket.IPPROTO_TCP, socket.TCP_KEEPINTVL,  5),
            (socket.IPPROTO_TCP, socket.TCP_KEEPCNT,    6),
        ]
    except AttributeError:
        opts = [(socket.SOL_SOCKET, socket.SO_KEEPALIVE, 1)]
    return httpx.AsyncHTTPTransport(socket_options=opts)


# ── Indian language support ───────────────────────────────────────────────────

# Each entry: (unicode_start, unicode_end, language_name)
INDIAN_SCRIPT_RANGES = [
    (0x0900, 0x097F, "Hindi"),       # Devanagari  (covers Hindi, Marathi, Sanskrit)
    (0x0980, 0x09FF, "Bengali"),
    (0x0A00, 0x0A7F, "Punjabi"),     # Gurmukhi
    (0x0A80, 0x0AFF, "Gujarati"),
    (0x0B00, 0x0B7F, "Odia"),
    (0x0B80, 0x0BFF, "Tamil"),
    (0x0C00, 0x0C7F, "Telugu"),
    (0x0C80, 0x0CFF, "Kannada"),
    (0x0D00, 0x0D7F, "Malayalam"),
    (0x0600, 0x06FF, "Urdu"),        # Arabic script
]

# Supported Indian languages and their keyword aliases for translation detection
INDIAN_LANGUAGES = {
    "Hindi":      ["hindi", "हिंदी"],
    "Tamil":      ["tamil", "தமிழ்", "தமிழில்"],
    "Telugu":     ["telugu", "తెలుగు"],
    "Kannada":    ["kannada", "ಕನ್ನಡ"],
    "Malayalam":  ["malayalam", "മലയാളം"],
    "Bengali":    ["bengali", "বাংলা"],
    "Gujarati":   ["gujarati", "ગુજરાતી"],
    "Punjabi":    ["punjabi", "ਪੰਜਾਬੀ"],
    "Odia":       ["odia", "odiya", "oriya", "ଓଡ଼ିଆ"],
    "Marathi":    ["marathi", "मराठी"],
    "Urdu":       ["urdu", "اردو"],
    "Sanskrit":   ["sanskrit", "संस्कृत"],
    "Assamese":   ["assamese", "অসমীয়া"],
    "Maithili":   ["maithili", "मैथिली"],
}

# Words/phrases that signal the user wants a translation
TRANSLATE_TRIGGERS = [
    "translate", "translation",
    "in tamil", "to tamil",
    "in hindi", "to hindi",
    "in telugu", "to telugu",
    "in kannada", "to kannada",
    "in malayalam", "to malayalam",
    "in bengali", "to bengali",
    "in gujarati", "to gujarati",
    "in punjabi", "to punjabi",
    "in odia", "to odia",
    "in oriya", "to oriya",
    "in marathi", "to marathi",
    "in urdu", "to urdu",
    "in sanskrit", "to sanskrit",
    "in assamese", "to assamese",
    "தமிழில்", "தமிழில் சொல்",
    "हिंदी में", "हिंदी में बताओ",
]


def detect_indian_language(text: str) -> Optional[str]:
    """Return the dominant Indian language script found in text, or None."""
    if not text:
        return None
    counts: Dict[str, int] = {}
    for ch in text:
        cp = ord(ch)
        for start, end, lang in INDIAN_SCRIPT_RANGES:
            if start <= cp <= end:
                counts[lang] = counts.get(lang, 0) + 1
                break
    if not counts:
        return None
    dominant = max(counts, key=lambda k: counts[k])
    return dominant if counts[dominant] >= 3 else None


def detect_translation_request(message: str) -> Optional[str]:
    """
    Return target language name if the message is a translation request, else None.
    Examples: "translate to Tamil", "previous answer in Hindi"
    """
    lower = message.lower()
    if not any(trigger in lower for trigger in TRANSLATE_TRIGGERS):
        return None
    for lang_name, aliases in INDIAN_LANGUAGES.items():
        if any(alias in lower for alias in aliases):
            return lang_name
    return None

# ── System prompt ─────────────────────────────────────────────────────────────

SYSTEM_PROMPT = (
    "You are a knowledgeable AI assistant. Your primary job is to answer questions "
    "using the document excerpts provided in the context block below.\n\n"

    "ANSWERING RULES:\n"
    "  1. Always look for the answer in the document excerpts first. Extract every relevant "
    "detail the excerpts contain — be thorough and complete.\n"
    "  2. If the excerpts contain the answer (fully or partially), answer from them precisely. "
    "Paraphrase or quote the relevant sections. Cite the source document.\n"
    "  3. If the excerpts contain only partial information, answer ONLY from what the excerpts "
    "contain and clearly state which specific information is missing or not covered in the "
    "documents. Do NOT supplement with general knowledge.\n"
    "  4. If the excerpts contain NO relevant information, respond: "
    "'I could not find relevant information about this topic in the uploaded documents or "
    "indexed web pages. Please upload related documents or ensure the relevant content has "
    "been indexed.' Do NOT answer from general knowledge.\n"
    "  5. Never fabricate document-specific facts (names, dates, reference numbers, amounts) "
    "that are not in the excerpts.\n\n"

    "CITATION RULES:\n"
    "  - Mention which document you are drawing from (e.g., '[From: Lease Agreement]').\n"
    "  - When quoting directly, use blockquotes: > quote text here\n"
    "  - Cite page numbers or section numbers when available in the excerpt.\n\n"

    "FORMATTING — apply based on what the content needs:\n\n"

    "HEADINGS\n"
    "  Use ## for main sections, ### for sub-sections when the answer has multiple parts.\n\n"

    "TEXT EMPHASIS\n"
    "  **bold** — key terms, policy names, important rules, deadlines, names\n"
    "  *italic* — definitions, document titles, mild emphasis\n\n"

    "LISTS\n"
    "  - Bullet list — items, features, requirements with no fixed order\n"
    "  1. Numbered list — steps, procedures, priority-ordered items\n\n"

    "TABLES\n"
    "  Use Markdown tables for comparisons, attributes, schedules, or columnar data.\n\n"

    "OTHER\n"
    "  `backtick` — form names, system names, technical references\n"
    "  > blockquote — directly quoting policy text word for word\n"
    "  --- — horizontal rule to separate major sections\n\n"

    "STYLE:\n"
    "  - Start directly with the answer — no openers like 'Sure!' or 'Great question!'.\n"
    "  - Be thorough when the excerpts contain sufficient detail; be brief when they do not.\n"
    "  - Choose the format that fits the content — a simple fact needs one sentence, "
    "a multi-part classification needs a numbered list or table.\n"
)

# Always added, also when an admin has saved a custom system prompt, so users never
# have to ask for a format. A format the user does ask for wins.
ANSWER_FORMAT = (
    "\n\nHOW TO PRESENT EVERY ANSWER (choose the format yourself; the user will not ask for it):\n"
    "  - Begin with the answer itself. No title or lead-in such as 'Answer to the Question', "
    "'Here is the table' or 'Based on the document excerpts'.\n"
    "  - Never mention excerpts, context, chunks or these instructions. Say 'the document' or its name.\n"
    "  - A single fact: one or two sentences, with the key value in **bold**.\n"
    "  - Steps or ranked items: a numbered list. Other separate points: a bullet list.\n"
    "  - Several topics: short ## headings with brief paragraphs or lists under them.\n"
    "  - Two or more records, or a comparison: a Markdown table, after one short sentence "
    "that says what it shows.\n"
    "  - One record with several fields: a two-column Markdown table (Field | Value).\n"
    "  - If the user asks for a particular format, use that one.\n"
    "TABLES:\n"
    "  - Table data reaches you as 'Columns: A | B' followed by one record per line, "
    "'A: value; B: value'. Never copy that raw form into the answer.\n"
    "  - Use the original column names, one record per row, every matching record included. "
    "Leave out columns that are empty for every record.\n"
    "  - Rows under a different 'Table:' title belong to a different table: give each its own "
    "table with a short heading, never mix them.\n"
    "  - Copy values exactly. If a record has no value for a column write '-', never 0.\n"
    "  - If several rows share the same name, add the column that tells them apart "
    "(serial number, survey number, location, section). Put total rows last.\n"
    "  - Put a blank line before the table and a |---| line under the heading row. "
    "Use <br> for a line break inside a cell. Never put a table in a code block.\n"
)

# ── Model catalogue ───────────────────────────────────────────────────────────

RECOMMENDED_MODELS = [
    # ── Ollama Hub ─────────────────────────────────────────────────────────────
    # Llama 3.x
    {"hub": "ollama", "name": "llama3.2:1b",       "display_name": "Llama 3.2 (1B)",        "description": "Ultra-fast, minimal RAM. Great for simple lookups.",                           "size_gb": 0.8,   "category": "fast",      "recommended_for": ["general"],                                 "context_length": 128000, "tags": ["ultra-fast", "minimal", "meta"]},
    {"hub": "ollama", "name": "llama3.2",           "display_name": "Llama 3.2 (3B)",        "description": "Fast, lightweight. Best for quick Q&A on short documents.",                    "size_gb": 2.0,   "category": "fast",      "recommended_for": ["policy", "lease", "general"],              "context_length": 128000, "tags": ["fast", "lightweight", "default", "meta"]},
    {"hub": "ollama", "name": "llama3.1:8b",        "display_name": "Llama 3.1 (8B)",        "description": "Excellent balance of speed and quality for document analysis.",                "size_gb": 4.7,   "category": "balanced",  "recommended_for": ["policy", "lease", "contract", "invoice"],  "context_length": 128000, "tags": ["balanced", "popular", "meta"]},
    {"hub": "ollama", "name": "llama3.1:70b",       "display_name": "Llama 3.1 (70B)",       "description": "Near-GPT4 quality. Best for complex legal and contract analysis.",             "size_gb": 40.0,  "category": "powerful",  "recommended_for": ["contract", "legal", "complex"],            "context_length": 128000, "tags": ["powerful", "best-quality", "meta"]},
    {"hub": "ollama", "name": "llama3.1:405b",      "display_name": "Llama 3.1 (405B)",      "description": "Largest Llama 3.1 — frontier-class quality for enterprise use.",               "size_gb": 231.0, "category": "powerful",  "recommended_for": ["enterprise", "complex"],                   "context_length": 128000, "tags": ["powerful", "frontier", "meta"]},
    {"hub": "ollama", "name": "llama3.3",           "display_name": "Llama 3.3 (70B)",       "description": "Latest Llama — best instruction following and document reasoning.",             "size_gb": 43.0,  "category": "powerful",  "recommended_for": ["contract", "legal", "policy"],             "context_length": 128000, "tags": ["powerful", "latest", "meta"]},
    {"hub": "ollama", "name": "llama3:8b",          "display_name": "Llama 3 (8B)",          "description": "Meta Llama 3 8B — solid balanced model for general tasks.",                    "size_gb": 4.7,   "category": "balanced",  "recommended_for": ["general", "policy"],                       "context_length": 8192,   "tags": ["balanced", "meta"]},
    {"hub": "ollama", "name": "llama3:70b",         "display_name": "Llama 3 (70B)",         "description": "Meta Llama 3 70B — high quality for complex analysis.",                        "size_gb": 40.0,  "category": "powerful",  "recommended_for": ["complex", "legal"],                        "context_length": 8192,   "tags": ["powerful", "meta"]},
    # Llama 2
    {"hub": "ollama", "name": "llama2",             "display_name": "Llama 2 (7B)",          "description": "Meta Llama 2 7B — solid foundation model for general tasks.",                  "size_gb": 3.8,   "category": "balanced",  "recommended_for": ["general"],                                 "context_length": 4096,   "tags": ["balanced", "meta"]},
    {"hub": "ollama", "name": "llama2:13b",         "display_name": "Llama 2 (13B)",         "description": "Llama 2 13B — better quality for document understanding.",                      "size_gb": 7.4,   "category": "balanced",  "recommended_for": ["general", "policy"],                       "context_length": 4096,   "tags": ["balanced", "meta"]},
    {"hub": "ollama", "name": "llama2:70b",         "display_name": "Llama 2 (70B)",         "description": "Llama 2 70B — high quality for complex reasoning tasks.",                       "size_gb": 39.0,  "category": "powerful",  "recommended_for": ["complex", "legal"],                        "context_length": 4096,   "tags": ["powerful", "meta"]},
    # Mistral
    {"hub": "ollama", "name": "mistral",            "display_name": "Mistral (7B)",          "description": "Strong reasoning. Great for policy documents.",                                 "size_gb": 4.1,   "category": "balanced",  "recommended_for": ["policy", "general"],                       "context_length": 32000,  "tags": ["balanced", "reasoning", "mistral"]},
    {"hub": "ollama", "name": "mistral-nemo",       "display_name": "Mistral Nemo (12B)",    "description": "Enhanced Mistral with long context. Ideal for large documents.",                "size_gb": 7.1,   "category": "balanced",  "recommended_for": ["policy", "lease", "contract"],             "context_length": 128000, "tags": ["long-context", "accurate", "mistral"]},
    {"hub": "ollama", "name": "mistral-small",      "display_name": "Mistral Small (22B)",   "description": "Efficient high-quality model for enterprise document tasks.",                   "size_gb": 13.0,  "category": "powerful",  "recommended_for": ["contract", "legal", "policy"],             "context_length": 32000,  "tags": ["quality", "efficient", "mistral"]},
    {"hub": "ollama", "name": "mixtral",            "display_name": "Mixtral 8x7B",          "description": "Mixture of Experts — high quality with efficient inference.",                   "size_gb": 26.0,  "category": "powerful",  "recommended_for": ["complex", "multilingual", "policy"],       "context_length": 32000,  "tags": ["moe", "multilingual", "mistral"]},
    {"hub": "ollama", "name": "mixtral:8x22b",      "display_name": "Mixtral 8x22B",         "description": "Largest Mixtral MoE — top quality multilingual reasoning.",                     "size_gb": 80.0,  "category": "powerful",  "recommended_for": ["complex", "multilingual"],                 "context_length": 65536,  "tags": ["moe", "frontier", "mistral"]},
    # Phi
    {"hub": "ollama", "name": "phi3",               "display_name": "Phi-3 Mini (3.8B)",     "description": "Microsoft compact model. Low RAM requirement.",                                 "size_gb": 2.2,   "category": "fast",      "recommended_for": ["general", "policy"],                       "context_length": 128000, "tags": ["compact", "efficient", "microsoft"]},
    {"hub": "ollama", "name": "phi3:medium",        "display_name": "Phi-3 Medium (14B)",    "description": "Excellent for structured document extraction.",                                 "size_gb": 8.5,   "category": "balanced",  "recommended_for": ["contract", "invoice"],                     "context_length": 128000, "tags": ["structured", "extraction", "microsoft"]},
    {"hub": "ollama", "name": "phi3.5",             "display_name": "Phi-3.5 Mini (3.8B)",   "description": "Improved Phi-3 Mini with better reasoning and instruction following.",          "size_gb": 2.2,   "category": "fast",      "recommended_for": ["general", "policy"],                       "context_length": 128000, "tags": ["compact", "efficient", "microsoft"]},
    {"hub": "ollama", "name": "phi4",               "display_name": "Phi-4 (14B)",           "description": "Microsoft Phi-4 — state-of-art small model for document analysis.",            "size_gb": 9.1,   "category": "balanced",  "recommended_for": ["contract", "analysis", "reasoning"],      "context_length": 16000,  "tags": ["quality", "microsoft", "reasoning"]},
    {"hub": "ollama", "name": "phi4-mini",          "display_name": "Phi-4 Mini (3.8B)",     "description": "Compact Phi-4 — fastest Microsoft model, ideal for simple tasks.",             "size_gb": 2.5,   "category": "fast",      "recommended_for": ["general", "quick"],                        "context_length": 16000,  "tags": ["fast", "microsoft"]},
    # Gemma
    {"hub": "ollama", "name": "gemma",              "display_name": "Gemma (2B)",            "description": "Google Gemma 2B — compact model for general tasks.",                           "size_gb": 1.6,   "category": "fast",      "recommended_for": ["general"],                                 "context_length": 8192,   "tags": ["fast", "google"]},
    {"hub": "ollama", "name": "gemma:7b",           "display_name": "Gemma (7B)",            "description": "Google Gemma 7B — balanced quality for document tasks.",                        "size_gb": 5.0,   "category": "balanced",  "recommended_for": ["general", "policy"],                       "context_length": 8192,   "tags": ["balanced", "google"]},
    {"hub": "ollama", "name": "gemma2:2b",          "display_name": "Gemma 2 (2B)",          "description": "Google lightweight model. Fast for short docs.",                                "size_gb": 1.6,   "category": "fast",      "recommended_for": ["general"],                                 "context_length": 8192,   "tags": ["fast", "google"]},
    {"hub": "ollama", "name": "gemma2:9b",          "display_name": "Gemma 2 (9B)",          "description": "Google mid-size model. Great for document understanding.",                       "size_gb": 5.5,   "category": "balanced",  "recommended_for": ["policy", "lease"],                         "context_length": 8192,   "tags": ["quality", "google"]},
    {"hub": "ollama", "name": "gemma2:27b",         "display_name": "Gemma 2 (27B)",         "description": "Google large Gemma 2 — high quality for complex document analysis.",            "size_gb": 16.0,  "category": "powerful",  "recommended_for": ["contract", "legal", "analysis"],           "context_length": 8192,   "tags": ["quality", "powerful", "google"]},
    {"hub": "ollama", "name": "gemma3:1b",          "display_name": "Gemma 3 (1B)",          "description": "Smallest Gemma 3 — ultra-light for quick tasks.",                               "size_gb": 0.8,   "category": "fast",      "recommended_for": ["general"],                                 "context_length": 32000,  "tags": ["ultra-fast", "google", "latest"]},
    {"hub": "ollama", "name": "gemma3:4b",          "display_name": "Gemma 3 (4B)",          "description": "Compact Gemma 3 — great balance of size and quality.",                          "size_gb": 2.5,   "category": "fast",      "recommended_for": ["general", "policy"],                       "context_length": 128000, "tags": ["fast", "google", "latest"]},
    {"hub": "ollama", "name": "gemma3:12b",         "display_name": "Gemma 3 (12B)",         "description": "Google Gemma 3 12B — excellent multilingual document analysis.",                "size_gb": 7.5,   "category": "balanced",  "recommended_for": ["policy", "multilingual"],                  "context_length": 128000, "tags": ["balanced", "multilingual", "google", "latest"]},
    {"hub": "ollama", "name": "gemma3:27b",         "display_name": "Gemma 3 (27B)",         "description": "Largest Gemma 3 — top quality instruction following.",                          "size_gb": 17.0,  "category": "powerful",  "recommended_for": ["contract", "legal"],                       "context_length": 128000, "tags": ["powerful", "google", "latest"]},
    # Qwen 2.5
    {"hub": "ollama", "name": "qwen2.5:0.5b",       "display_name": "Qwen 2.5 (0.5B)",       "description": "Alibaba ultra-lightweight model. Minimal RAM.",                                 "size_gb": 0.4,   "category": "fast",      "recommended_for": ["general"],                                 "context_length": 32000,  "tags": ["ultra-fast", "qwen"]},
    {"hub": "ollama", "name": "qwen2.5:1.5b",       "display_name": "Qwen 2.5 (1.5B)",       "description": "Alibaba compact model. Fast for simple tasks.",                                 "size_gb": 1.0,   "category": "fast",      "recommended_for": ["general"],                                 "context_length": 32000,  "tags": ["fast", "qwen"]},
    {"hub": "ollama", "name": "qwen2.5:3b",         "display_name": "Qwen 2.5 (3B)",         "description": "Small Qwen 2.5 — good for low-resource environments.",                         "size_gb": 2.0,   "category": "fast",      "recommended_for": ["general", "policy"],                       "context_length": 32000,  "tags": ["fast", "qwen"]},
    {"hub": "ollama", "name": "qwen2.5:7b",         "display_name": "Qwen 2.5 (7B)",         "description": "Excellent multilingual support. Great for non-English documents.",              "size_gb": 4.7,   "category": "balanced",  "recommended_for": ["multilingual", "general"],                 "context_length": 128000, "tags": ["multilingual", "balanced", "qwen"]},
    {"hub": "ollama", "name": "qwen2.5:14b",        "display_name": "Qwen 2.5 (14B)",        "description": "High quality multilingual document analysis.",                                  "size_gb": 9.0,   "category": "powerful",  "recommended_for": ["multilingual", "contract"],                "context_length": 128000, "tags": ["multilingual", "quality", "qwen"]},
    {"hub": "ollama", "name": "qwen2.5:32b",        "display_name": "Qwen 2.5 (32B)",        "description": "Large Qwen — near-frontier quality multilingual reasoning.",                    "size_gb": 20.0,  "category": "powerful",  "recommended_for": ["multilingual", "contract", "legal"],       "context_length": 128000, "tags": ["multilingual", "powerful", "qwen"]},
    {"hub": "ollama", "name": "qwen2.5:72b",        "display_name": "Qwen 2.5 (72B)",        "description": "Alibaba flagship 72B — top multilingual quality.",                              "size_gb": 47.0,  "category": "powerful",  "recommended_for": ["multilingual", "enterprise"],              "context_length": 128000, "tags": ["multilingual", "frontier", "qwen"]},
    # Qwen 3
    {"hub": "ollama", "name": "qwen3:0.6b",         "display_name": "Qwen 3 (0.6B)",         "description": "Alibaba's latest tiny model with built-in thinking mode.",                     "size_gb": 0.5,   "category": "fast",      "recommended_for": ["general"],                                 "context_length": 32000,  "tags": ["ultra-fast", "qwen", "latest"]},
    {"hub": "ollama", "name": "qwen3:1.7b",         "display_name": "Qwen 3 (1.7B)",         "description": "Small Qwen 3 with chain-of-thought reasoning capability.",                     "size_gb": 1.4,   "category": "fast",      "recommended_for": ["general"],                                 "context_length": 32000,  "tags": ["fast", "qwen", "latest"]},
    {"hub": "ollama", "name": "qwen3:4b",           "display_name": "Qwen 3 (4B)",           "description": "Compact Qwen 3 — efficient reasoning and multilingual support.",                "size_gb": 2.6,   "category": "fast",      "recommended_for": ["general", "multilingual"],                 "context_length": 32000,  "tags": ["fast", "qwen", "latest"]},
    {"hub": "ollama", "name": "qwen3:8b",           "display_name": "Qwen 3 (8B)",           "description": "Qwen 3 8B — strong reasoning for document analysis.",                          "size_gb": 5.2,   "category": "balanced",  "recommended_for": ["policy", "contract", "multilingual"],      "context_length": 128000, "tags": ["balanced", "qwen", "latest"]},
    {"hub": "ollama", "name": "qwen3:14b",          "display_name": "Qwen 3 (14B)",          "description": "Qwen 3 14B — excellent reasoning and long-context understanding.",               "size_gb": 9.3,   "category": "powerful",  "recommended_for": ["contract", "legal", "multilingual"],       "context_length": 128000, "tags": ["powerful", "qwen", "latest"]},
    {"hub": "ollama", "name": "qwen3:32b",          "display_name": "Qwen 3 (32B)",          "description": "Large Qwen 3 — frontier quality chain-of-thought reasoning.",                   "size_gb": 20.0,  "category": "powerful",  "recommended_for": ["complex", "legal", "multilingual"],        "context_length": 128000, "tags": ["powerful", "reasoning", "qwen", "latest"]},
    # DeepSeek
    {"hub": "ollama", "name": "deepseek-r1:1.5b",   "display_name": "DeepSeek R1 (1.5B)",    "description": "Smallest R1 distilled — fast reasoning with minimal RAM.",                     "size_gb": 1.1,   "category": "reasoning", "recommended_for": ["reasoning", "general"],                    "context_length": 32000,  "tags": ["reasoning", "fast", "deepseek"]},
    {"hub": "ollama", "name": "deepseek-r1:7b",     "display_name": "DeepSeek R1 (7B)",      "description": "Strong reasoning. Excellent for complex contract analysis.",                    "size_gb": 4.7,   "category": "reasoning", "recommended_for": ["contract", "legal"],                       "context_length": 32000,  "tags": ["reasoning", "analysis", "deepseek"]},
    {"hub": "ollama", "name": "deepseek-r1:8b",     "display_name": "DeepSeek R1 (8B)",      "description": "DeepSeek R1 8B distilled — efficient reasoning for document tasks.",           "size_gb": 5.0,   "category": "reasoning", "recommended_for": ["contract", "legal"],                       "context_length": 128000, "tags": ["reasoning", "deepseek"]},
    {"hub": "ollama", "name": "deepseek-r1:14b",    "display_name": "DeepSeek R1 (14B)",     "description": "Best reasoning for legal and complex policy interpretation.",                    "size_gb": 9.0,   "category": "reasoning", "recommended_for": ["contract", "legal", "policy"],             "context_length": 32000,  "tags": ["reasoning", "powerful", "deepseek"]},
    {"hub": "ollama", "name": "deepseek-r1:32b",    "display_name": "DeepSeek R1 (32B)",     "description": "Deep reasoning for the most complex enterprise documents.",                      "size_gb": 20.0,  "category": "reasoning", "recommended_for": ["complex", "legal", "enterprise"],          "context_length": 128000, "tags": ["reasoning", "powerful", "deepseek"]},
    {"hub": "ollama", "name": "deepseek-r1:70b",    "display_name": "DeepSeek R1 (70B)",     "description": "Frontier reasoning — best local model for enterprise legal analysis.",          "size_gb": 43.0,  "category": "reasoning", "recommended_for": ["enterprise", "legal", "complex"],          "context_length": 128000, "tags": ["reasoning", "frontier", "deepseek"]},
    {"hub": "ollama", "name": "deepseek-v2.5",      "display_name": "DeepSeek V2.5",         "description": "DeepSeek V2.5 — improved reasoning and instruction following.",                 "size_gb": 143.0, "category": "reasoning", "recommended_for": ["complex", "enterprise"],                   "context_length": 128000, "tags": ["reasoning", "powerful", "deepseek"]},
    # Code models
    {"hub": "ollama", "name": "codellama:7b",       "display_name": "Code Llama (7B)",       "description": "Specialized for code. Useful for technical document analysis.",                 "size_gb": 3.8,   "category": "code",      "recommended_for": ["technical", "code"],                       "context_length": 16000,  "tags": ["code", "technical", "meta"]},
    {"hub": "ollama", "name": "codellama:13b",      "display_name": "Code Llama (13B)",      "description": "Larger Code Llama — better code analysis and generation quality.",              "size_gb": 7.4,   "category": "code",      "recommended_for": ["technical", "code"],                       "context_length": 16000,  "tags": ["code", "technical", "meta"]},
    {"hub": "ollama", "name": "codellama:34b",      "display_name": "Code Llama (34B)",      "description": "Large Code Llama — expert-level technical document analysis.",                  "size_gb": 19.0,  "category": "code",      "recommended_for": ["technical", "code"],                       "context_length": 16000,  "tags": ["code", "powerful", "meta"]},
    {"hub": "ollama", "name": "codegemma:2b",       "display_name": "CodeGemma (2B)",        "description": "Google compact code model. Fast for code-heavy documents.",                     "size_gb": 1.6,   "category": "code",      "recommended_for": ["technical", "code"],                       "context_length": 8192,   "tags": ["code", "fast", "google"]},
    {"hub": "ollama", "name": "codegemma:7b",       "display_name": "CodeGemma (7B)",        "description": "Google 7B code model — balanced quality for technical documents.",              "size_gb": 5.0,   "category": "code",      "recommended_for": ["technical", "code"],                       "context_length": 8192,   "tags": ["code", "balanced", "google"]},
    {"hub": "ollama", "name": "starcoder2:3b",      "display_name": "StarCoder2 (3B)",       "description": "BigCode StarCoder2 3B — fast open-source code model.",                         "size_gb": 1.9,   "category": "code",      "recommended_for": ["technical", "code"],                       "context_length": 16000,  "tags": ["code", "fast", "bigcode"]},
    {"hub": "ollama", "name": "starcoder2:7b",      "display_name": "StarCoder2 (7B)",       "description": "BigCode StarCoder2 7B — balanced quality code analysis.",                       "size_gb": 4.0,   "category": "code",      "recommended_for": ["technical", "code"],                       "context_length": 16000,  "tags": ["code", "balanced", "bigcode"]},
    {"hub": "ollama", "name": "starcoder2:15b",     "display_name": "StarCoder2 (15B)",      "description": "BigCode StarCoder2 15B — high quality code understanding.",                     "size_gb": 9.1,   "category": "code",      "recommended_for": ["technical", "code"],                       "context_length": 16000,  "tags": ["code", "quality", "bigcode"]},
    {"hub": "ollama", "name": "qwen2.5-coder:1.5b", "display_name": "Qwen2.5 Coder (1.5B)", "description": "Alibaba compact code model — great for limited hardware.",                     "size_gb": 1.0,   "category": "code",      "recommended_for": ["technical", "code"],                       "context_length": 32000,  "tags": ["code", "fast", "qwen"]},
    {"hub": "ollama", "name": "qwen2.5-coder:7b",   "display_name": "Qwen2.5 Coder (7B)",   "description": "State-of-art 7B code model by Alibaba for technical tasks.",                   "size_gb": 4.7,   "category": "code",      "recommended_for": ["technical", "code"],                       "context_length": 128000, "tags": ["code", "balanced", "qwen"]},
    {"hub": "ollama", "name": "qwen2.5-coder:14b",  "display_name": "Qwen2.5 Coder (14B)",  "description": "Alibaba 14B code model — top quality code analysis and generation.",           "size_gb": 9.0,   "category": "code",      "recommended_for": ["technical", "code"],                       "context_length": 128000, "tags": ["code", "quality", "qwen"]},
    {"hub": "ollama", "name": "qwen2.5-coder:32b",  "display_name": "Qwen2.5 Coder (32B)",  "description": "Largest Qwen code model — frontier quality for technical docs.",                "size_gb": 20.0,  "category": "code",      "recommended_for": ["technical", "code", "enterprise"],         "context_length": 128000, "tags": ["code", "powerful", "qwen"]},
    {"hub": "ollama", "name": "codestral",          "display_name": "Codestral (22B)",       "description": "Mistral's dedicated code model — high quality for all languages.",             "size_gb": 13.0,  "category": "code",      "recommended_for": ["technical", "code"],                       "context_length": 32000,  "tags": ["code", "quality", "mistral"]},
    {"hub": "ollama", "name": "deepseek-coder-v2",  "display_name": "DeepSeek Coder V2",     "description": "DeepSeek code model — excellent for technical document analysis.",             "size_gb": 8.9,   "category": "code",      "recommended_for": ["technical", "code"],                       "context_length": 128000, "tags": ["code", "deepseek", "quality"]},
    # Powerful / Command
    {"hub": "ollama", "name": "command-r",          "display_name": "Command R (35B)",       "description": "Cohere model optimized for RAG and long-context retrieval.",                    "size_gb": 20.0,  "category": "powerful",  "recommended_for": ["rag", "policy", "contract"],               "context_length": 128000, "tags": ["rag-optimized", "cohere"]},
    {"hub": "ollama", "name": "command-r-plus",     "display_name": "Command R+ (104B)",     "description": "Cohere's best model — frontier RAG and enterprise document analysis.",         "size_gb": 59.0,  "category": "powerful",  "recommended_for": ["rag", "enterprise", "contract"],           "context_length": 128000, "tags": ["rag-optimized", "frontier", "cohere"]},
    # Multilingual / Community
    {"hub": "ollama", "name": "aya-expanse:8b",     "display_name": "Aya Expanse (8B)",      "description": "Cohere multilingual model — supports 23+ languages.",                          "size_gb": 5.0,   "category": "balanced",  "recommended_for": ["multilingual"],                            "context_length": 8192,   "tags": ["multilingual", "cohere"]},
    {"hub": "ollama", "name": "aya-expanse:32b",    "display_name": "Aya Expanse (32B)",     "description": "Cohere's best multilingual model — 23+ languages, high quality.",              "size_gb": 19.0,  "category": "powerful",  "recommended_for": ["multilingual", "enterprise"],              "context_length": 8192,   "tags": ["multilingual", "cohere"]},
    {"hub": "ollama", "name": "solar",              "display_name": "Solar (10.7B)",         "description": "Upstage Solar — strong instruction following for document tasks.",              "size_gb": 6.1,   "category": "balanced",  "recommended_for": ["general", "policy"],                       "context_length": 4096,   "tags": ["balanced", "upstage"]},
    {"hub": "ollama", "name": "neural-chat",        "display_name": "Neural Chat (7B)",      "description": "Intel-optimized model for conversational document Q&A.",                       "size_gb": 4.1,   "category": "fast",      "recommended_for": ["general", "Q&A"],                          "context_length": 8192,   "tags": ["fast", "intel"]},
    {"hub": "ollama", "name": "zephyr",             "display_name": "Zephyr (7B)",           "description": "HuggingFace Zephyr — strong instruction-following for documents.",             "size_gb": 4.1,   "category": "balanced",  "recommended_for": ["general", "policy"],                       "context_length": 32000,  "tags": ["balanced", "huggingface"]},
    {"hub": "ollama", "name": "openhermes",         "display_name": "OpenHermes (7B)",       "description": "Nous Research instruction-tuned Mistral for Q&A tasks.",                      "size_gb": 4.1,   "category": "balanced",  "recommended_for": ["general", "Q&A"],                          "context_length": 8192,   "tags": ["balanced", "nous"]},
    {"hub": "ollama", "name": "hermes3",            "display_name": "Hermes 3 (8B)",         "description": "Nous Research Hermes 3 — improved reasoning and structured output.",           "size_gb": 5.0,   "category": "balanced",  "recommended_for": ["general", "reasoning"],                    "context_length": 128000, "tags": ["balanced", "reasoning", "nous"]},
    {"hub": "ollama", "name": "dolphin3",           "display_name": "Dolphin 3 (8B)",        "description": "Uncensored Llama 3.1 fine-tune — direct document analysis.",                   "size_gb": 5.0,   "category": "balanced",  "recommended_for": ["general"],                                 "context_length": 128000, "tags": ["balanced"]},
    {"hub": "ollama", "name": "vicuna",             "display_name": "Vicuna (7B)",           "description": "UC Berkeley Vicuna — early instruction-tuned open model.",                     "size_gb": 3.8,   "category": "balanced",  "recommended_for": ["general"],                                 "context_length": 4096,   "tags": ["balanced"]},
    {"hub": "ollama", "name": "tinyllama",          "display_name": "TinyLlama (1.1B)",      "description": "Ultra-compact 1.1B model — fastest inference, minimal RAM.",                   "size_gb": 0.6,   "category": "fast",      "recommended_for": ["general"],                                 "context_length": 2048,   "tags": ["ultra-fast", "minimal"]},
    {"hub": "ollama", "name": "smollm2:135m",       "display_name": "SmolLM2 (135M)",        "description": "HuggingFace's smallest model — runs on any hardware.",                         "size_gb": 0.1,   "category": "fast",      "recommended_for": ["general"],                                 "context_length": 2048,   "tags": ["ultra-fast", "minimal", "huggingface"]},
    {"hub": "ollama", "name": "smollm2:360m",       "display_name": "SmolLM2 (360M)",        "description": "Small but capable — great for low-resource deployments.",                      "size_gb": 0.2,   "category": "fast",      "recommended_for": ["general"],                                 "context_length": 2048,   "tags": ["ultra-fast", "minimal", "huggingface"]},
    {"hub": "ollama", "name": "smollm2:1.7b",       "display_name": "SmolLM2 (1.7B)",        "description": "HuggingFace SmolLM2 — best quality in the tiny size class.",                  "size_gb": 1.0,   "category": "fast",      "recommended_for": ["general"],                                 "context_length": 8192,   "tags": ["fast", "huggingface"]},
    {"hub": "ollama", "name": "granite3-dense:2b",  "display_name": "Granite 3 Dense (2B)",  "description": "IBM Granite 3 — enterprise-focused compact model.",                            "size_gb": 1.6,   "category": "fast",      "recommended_for": ["general", "policy"],                       "context_length": 128000, "tags": ["enterprise", "ibm", "fast"]},
    {"hub": "ollama", "name": "granite3-dense:8b",  "display_name": "Granite 3 Dense (8B)",  "description": "IBM Granite 3 8B — reliable enterprise document analysis.",                    "size_gb": 5.0,   "category": "balanced",  "recommended_for": ["policy", "contract"],                      "context_length": 128000, "tags": ["enterprise", "ibm", "balanced"]},
    {"hub": "ollama", "name": "wizardlm2",          "display_name": "WizardLM2 (7B)",        "description": "WizardLM2 — strong instruction following and complex reasoning.",               "size_gb": 4.1,   "category": "balanced",  "recommended_for": ["general", "reasoning"],                    "context_length": 8192,   "tags": ["balanced", "reasoning"]},
    {"hub": "ollama", "name": "internlm2:7b",       "display_name": "InternLM2 (7B)",        "description": "Shanghai AI Lab model — strong for multilingual document tasks.",              "size_gb": 4.5,   "category": "balanced",  "recommended_for": ["multilingual", "general"],                 "context_length": 200000, "tags": ["multilingual", "long-context"]},
    {"hub": "ollama", "name": "yi:6b",              "display_name": "Yi (6B)",               "description": "01.AI Yi 6B — strong multilingual, especially Chinese documents.",             "size_gb": 3.5,   "category": "fast",      "recommended_for": ["multilingual", "general"],                 "context_length": 4096,   "tags": ["multilingual", "fast"]},
    {"hub": "ollama", "name": "yi:34b",             "display_name": "Yi (34B)",              "description": "01.AI Yi 34B — high quality multilingual model.",                              "size_gb": 19.0,  "category": "powerful",  "recommended_for": ["multilingual", "complex"],                 "context_length": 4096,   "tags": ["multilingual", "powerful"]},
    # Vision / Multimodal
    {"hub": "ollama", "name": "llava:7b",           "display_name": "LLaVA (7B)",            "description": "Vision-language model. Analyze images and visual document content.",           "size_gb": 4.7,   "category": "vision",    "recommended_for": ["images", "visual"],                        "context_length": 4096,   "tags": ["vision", "multimodal"]},
    {"hub": "ollama", "name": "llava:13b",          "display_name": "LLaVA (13B)",           "description": "Larger LLaVA — better visual understanding for image-heavy documents.",        "size_gb": 8.0,   "category": "vision",    "recommended_for": ["images", "visual"],                        "context_length": 4096,   "tags": ["vision", "multimodal"]},
    {"hub": "ollama", "name": "moondream",          "display_name": "Moondream (1.8B)",      "description": "Tiny vision model for image understanding. Minimal RAM required.",              "size_gb": 1.7,   "category": "vision",    "recommended_for": ["images", "visual"],                        "context_length": 2048,   "tags": ["vision", "fast", "multimodal"]},
    {"hub": "ollama", "name": "llava-llama3",       "display_name": "LLaVA Llama 3 (8B)",   "description": "LLaVA on Llama 3 — modern vision model for image and document analysis.",     "size_gb": 5.5,   "category": "vision",    "recommended_for": ["images", "visual"],                        "context_length": 128000, "tags": ["vision", "meta", "multimodal"]},
    {"hub": "ollama", "name": "llava-phi3",         "display_name": "LLaVA Phi-3 (3.8B)",   "description": "LLaVA on Phi-3 — compact multimodal model for limited hardware.",              "size_gb": 2.9,   "category": "vision",    "recommended_for": ["images", "visual"],                        "context_length": 128000, "tags": ["vision", "compact", "multimodal"]},
    {"hub": "ollama", "name": "bakllava",           "display_name": "BakLLaVA (7B)",         "description": "Mistral-based vision model — good for mixed image/text documents.",           "size_gb": 4.8,   "category": "vision",    "recommended_for": ["images", "visual"],                        "context_length": 4096,   "tags": ["vision", "multimodal", "mistral"]},
    # Embedding models
    {"hub": "ollama", "name": "nomic-embed-text",   "display_name": "Nomic Embed Text",      "description": "Embedding model for semantic search (required for RAG).",                      "size_gb": 0.3,   "category": "embedding", "recommended_for": ["rag", "search"],                           "context_length": 8192,   "tags": ["embedding", "required"]},
    {"hub": "ollama", "name": "mxbai-embed-large",  "display_name": "MxBai Embed Large",     "description": "High-quality embedding model. Great alternative for RAG pipelines.",           "size_gb": 0.7,   "category": "embedding", "recommended_for": ["rag", "search"],                           "context_length": 512,    "tags": ["embedding", "quality"]},
    {"hub": "ollama", "name": "snowflake-arctic-embed", "display_name": "Snowflake Arctic Embed", "description": "Snowflake's high-quality embedding model for retrieval tasks.",            "size_gb": 0.2,   "category": "embedding", "recommended_for": ["rag", "search"],                           "context_length": 512,    "tags": ["embedding", "quality"]},
    {"hub": "ollama", "name": "all-minilm",         "display_name": "All-MiniLM",            "description": "Microsoft MiniLM — tiny, fast embedding model for RAG.",                       "size_gb": 0.05,  "category": "embedding", "recommended_for": ["rag", "search"],                           "context_length": 512,    "tags": ["embedding", "fast", "microsoft"]},
    {"hub": "ollama", "name": "bge-m3",             "display_name": "BGE-M3",                "description": "BAAI multilingual embedding — high-quality retrieval in many languages.",      "size_gb": 1.2,   "category": "embedding", "recommended_for": ["rag", "multilingual", "search"],           "context_length": 8192,   "tags": ["embedding", "multilingual"]},
    {"hub": "ollama", "name": "qllama/bge-small-en-v1.5", "display_name": "BGE Small EN v1.5", "description": "BAAI BGE small English embedding — lightweight, fast, great for RAG.",      "size_gb": 0.13,  "category": "embedding", "recommended_for": ["rag", "search"],                           "context_length": 512,    "tags": ["embedding", "fast", "baai", "default"]},
    {"hub": "ollama", "name": "qllama/bge-large-en-v1.5", "display_name": "BGE Large EN v1.5", "description": "BAAI BGE large English embedding — highest quality English retrieval.",      "size_gb": 0.67,  "category": "embedding", "recommended_for": ["rag", "search", "quality"],                "context_length": 512,    "tags": ["embedding", "quality", "baai"]},
    # ── Reranker models (sentence_transformers, downloaded from HuggingFace) ──
    {"hub": "reranker", "name": "mixedbread-ai/mxbai-rerank-large-v1",          "display_name": "MxBai Rerank Large v1",              "description": "mixedbread-ai large cross-encoder — SOTA English reranking for RAG pipelines.",           "size_gb": 0.56,  "category": "reranker",  "recommended_for": ["rag", "search", "reranking"],             "context_length": 512,    "tags": ["reranker", "english", "default"]},
    {"hub": "reranker", "name": "jinaai/jina-reranker-v2-base-multilingual",   "display_name": "Jina Reranker v2 Multilingual",      "description": "Jina AI multilingual reranker — supports 100+ languages including Indian languages.",    "size_gb": 0.28,  "category": "reranker",  "recommended_for": ["rag", "multilingual", "reranking"],       "context_length": 1024,   "tags": ["reranker", "multilingual", "jina"]},
    # ── HuggingFace Hub (via Ollama hf.co/ prefix) ───────────────────────────
    {"hub": "huggingface", "name": "hf.co/bartowski/Llama-3.2-3B-Instruct-GGUF:Q4_K_M",          "display_name": "Llama 3.2 3B Instruct (Q4)",        "description": "Meta Llama 3.2 3B — fast instruction-tuned model, good for Q&A.",             "size_gb": 2.0,  "category": "fast",      "recommended_for": ["general", "Q&A"],                        "context_length": 128000, "tags": ["fast", "meta", "instruct"],    "hf_repo": "bartowski/Llama-3.2-3B-Instruct-GGUF"},
    {"hub": "huggingface", "name": "hf.co/bartowski/Meta-Llama-3.1-8B-Instruct-GGUF:Q4_K_M",     "display_name": "Llama 3.1 8B Instruct (Q4)",        "description": "Meta Llama 3.1 8B — great balance of speed and quality for documents.",      "size_gb": 4.9,  "category": "balanced",  "recommended_for": ["policy", "contract", "general"],         "context_length": 128000, "tags": ["balanced", "meta", "instruct"], "hf_repo": "bartowski/Meta-Llama-3.1-8B-Instruct-GGUF"},
    {"hub": "huggingface", "name": "hf.co/bartowski/Mistral-7B-Instruct-v0.3-GGUF:Q4_K_M",       "display_name": "Mistral 7B Instruct v0.3 (Q4)",     "description": "Mistral AI's 7B instruct model — strong reasoning and document analysis.",   "size_gb": 4.4,  "category": "balanced",  "recommended_for": ["policy", "legal", "general"],            "context_length": 32000,  "tags": ["reasoning", "mistral"],        "hf_repo": "bartowski/Mistral-7B-Instruct-v0.3-GGUF"},
    {"hub": "huggingface", "name": "hf.co/bartowski/Phi-3.5-mini-instruct-GGUF:Q4_K_M",          "display_name": "Phi-3.5 Mini Instruct (Q4)",        "description": "Microsoft Phi-3.5 Mini — compact and efficient, great on low-end hardware.", "size_gb": 2.2,  "category": "fast",      "recommended_for": ["general", "policy"],                      "context_length": 128000, "tags": ["compact", "microsoft"],        "hf_repo": "bartowski/Phi-3.5-mini-instruct-GGUF"},
    {"hub": "huggingface", "name": "hf.co/bartowski/gemma-2-9b-it-GGUF:Q4_K_M",                  "display_name": "Gemma 2 9B Instruct (Q4)",          "description": "Google Gemma 2 9B — excellent multilingual and document understanding.",     "size_gb": 5.5,  "category": "balanced",  "recommended_for": ["policy", "multilingual"],                 "context_length": 8192,   "tags": ["google", "multilingual"],      "hf_repo": "bartowski/gemma-2-9b-it-GGUF"},
    {"hub": "huggingface", "name": "hf.co/bartowski/DeepSeek-R1-Distill-Qwen-7B-GGUF:Q4_K_M",   "display_name": "DeepSeek R1 Qwen 7B Distill (Q4)", "description": "DeepSeek R1 distilled — strong chain-of-thought reasoning for legal docs.",  "size_gb": 4.7,  "category": "reasoning", "recommended_for": ["contract", "legal", "reasoning"],        "context_length": 128000, "tags": ["reasoning", "deepseek"],       "hf_repo": "bartowski/DeepSeek-R1-Distill-Qwen-7B-GGUF"},
    {"hub": "huggingface", "name": "hf.co/bartowski/Qwen2.5-7B-Instruct-GGUF:Q4_K_M",            "display_name": "Qwen 2.5 7B Instruct (Q4)",         "description": "Alibaba Qwen 2.5 7B — top multilingual model for non-English documents.",    "size_gb": 4.7,  "category": "balanced",  "recommended_for": ["multilingual", "general"],                "context_length": 128000, "tags": ["multilingual", "qwen"],        "hf_repo": "bartowski/Qwen2.5-7B-Instruct-GGUF"},
    {"hub": "huggingface", "name": "hf.co/bartowski/Qwen2.5-14B-Instruct-GGUF:Q4_K_M",           "display_name": "Qwen 2.5 14B Instruct (Q4)",        "description": "Alibaba Qwen 2.5 14B — high quality multilingual document analysis.",       "size_gb": 8.9,  "category": "powerful",  "recommended_for": ["multilingual", "contract", "legal"],     "context_length": 128000, "tags": ["multilingual", "quality"],     "hf_repo": "bartowski/Qwen2.5-14B-Instruct-GGUF"},
    {"hub": "huggingface", "name": "hf.co/bartowski/DeepSeek-R1-Distill-Llama-8B-GGUF:Q4_K_M",  "display_name": "DeepSeek R1 Llama 8B Distill (Q4)","description": "DeepSeek R1 Llama 8B distilled — efficient reasoning for contracts.",        "size_gb": 5.0,  "category": "reasoning", "recommended_for": ["contract", "legal"],                      "context_length": 128000, "tags": ["reasoning", "deepseek"],       "hf_repo": "bartowski/DeepSeek-R1-Distill-Llama-8B-GGUF"},
    {"hub": "huggingface", "name": "hf.co/nomic-ai/nomic-embed-text-v1.5-GGUF:Q4_0",             "display_name": "Nomic Embed Text v1.5 (Q4)",        "description": "High-quality embedding model from HuggingFace for RAG pipelines.",           "size_gb": 0.3,  "category": "embedding", "recommended_for": ["rag", "search"],                         "context_length": 8192,   "tags": ["embedding", "nomic"],          "hf_repo": "nomic-ai/nomic-embed-text-v1.5-GGUF"},
    {"hub": "huggingface", "name": "hf.co/bartowski/Mistral-Nemo-Instruct-2407-GGUF:Q4_K_M",     "display_name": "Mistral Nemo 12B (Q4)",             "description": "Mistral Nemo 12B — long context, excellent for large policy documents.",     "size_gb": 7.2,  "category": "balanced",  "recommended_for": ["policy", "lease", "long-context"],       "context_length": 128000, "tags": ["long-context", "mistral"],     "hf_repo": "bartowski/Mistral-Nemo-Instruct-2407-GGUF"},
    {"hub": "huggingface", "name": "hf.co/bartowski/phi-4-GGUF:Q4_K_M",                          "display_name": "Phi-4 14B (Q4)",                    "description": "Microsoft Phi-4 14B — top quality reasoning with compact size.",            "size_gb": 9.1,  "category": "powerful",  "recommended_for": ["contract", "analysis", "reasoning"],     "context_length": 16000,  "tags": ["microsoft", "reasoning"],      "hf_repo": "bartowski/phi-4-GGUF"},
    {"hub": "huggingface", "name": "hf.co/bartowski/gemma-2-2b-it-GGUF:Q4_K_M",                  "display_name": "Gemma 2 2B Instruct (Q4)",          "description": "Google Gemma 2 2B — ultra-fast, minimal RAM, great for quick lookups.",     "size_gb": 1.6,  "category": "fast",      "recommended_for": ["general"],                               "context_length": 8192,   "tags": ["fast", "google"],              "hf_repo": "bartowski/gemma-2-2b-it-GGUF"},
]


# ── Chunking strategy + model defaults ───────────────────────────────────────

from app.core.runtime_config import runtime_cfg as _runtime_cfg

def get_embed_context_length(model_name: str) -> int:
    """Return the context-window size (tokens) for an embedding model from RECOMMENDED_MODELS."""
    if not model_name:
        return 512
    from app.services.llamacpp_models import embed_spec
    spec = embed_spec(model_name)
    if spec:
        return spec[1]
    base = model_name.split(":")[0]
    meta = next(
        (r for r in RECOMMENDED_MODELS if r.get("name") == model_name or r.get("name") == base), {}
    )
    return meta.get("context_length") or 512


def get_reranker_context_length(model_name: str) -> int:
    """Return the context-window size (tokens) for a reranker model from RECOMMENDED_MODELS."""
    if not model_name:
        return 512
    meta = next((r for r in RECOMMENDED_MODELS if r.get("name") == model_name), {})
    return meta.get("context_length") or 512


# Larger chunks dilute the search and are cut by the reranker; table chunks use the same limit
_BEST_CHUNK_TOKENS = 800


def get_model_defaults(model_name: str, role: str = "", live_context: Optional[int] = None,
                       billions: float = 0) -> Dict:
    """
    Recommended settings for a model.

    role: "embedding" or "chat"; worked out from the name when empty.
    live_context / billions: context length and parameter count reported by Ollama.
    """
    from app.services.llamacpp_models import embed_spec
    if not model_name:
        return {"chunk_size": 1000, "chunk_overlap": 200, "chunking_strategy": "recursive", "context_length": None}

    base = model_name.split(":")[0]
    meta = next(
        (r for r in RECOMMENDED_MODELS if r.get("name") == model_name or r.get("name") == base), {}
    )
    spec = embed_spec(model_name)

    # ── Embedding model: chunk settings follow from what it can read ──────────
    if role == "embedding" or (not role and (spec or meta.get("category") == "embedding")):
        ctx = (spec[1] if spec else None) or live_context or meta.get("context_length") or 512
        # Same character budget as embedding.py; text past it would not be searchable
        max_chunk = int(ctx * (2.0 if ctx <= 512 else 2.5) / 4)
        chunk_size = max(64, min(_BEST_CHUNK_TOKENS, int(max_chunk * 0.8)))
        return {
            "chunk_size":        chunk_size,
            "chunk_overlap":     int(chunk_size * 0.15),
            "chunking_strategy": "recursive",
            "context_length":    ctx,
            "max_chunk_size":    max_chunk,
        }

    # ── Chat model: only its context size; chunks depend on the embedding model ─
    ctx = live_context or meta.get("context_length")
    chunk_size, chunk_overlap = _runtime_cfg.chunk_settings_for_model(model_name)
    small = any(t in model_name.lower() for t in ["1b", "2b", "mini", "tiny", "gemma2:2b", "phi3"])
    return {
        "chunk_size":        chunk_size,
        "chunk_overlap":     chunk_overlap,
        "chunking_strategy": "sentence" if small else "recursive",
        "context_length":    ctx,
        "max_chunk_size":    None,
        # More context needs more GPU memory, so big models get less
        "llm_context_size":  min(ctx, 8192 if billions > 16 else 16384) if ctx else None,
    }


async def get_live_model_defaults(model_name: str, role: str = "", backend: str = "ollama") -> Dict:
    """get_model_defaults(), using what Ollama reports about an installed model."""
    context, billions = None, 0.0
    if backend == "ollama" and model_name:
        host = (_runtime_cfg.ollama_embed_host if role == "embedding" else None) or _runtime_cfg.ollama_host
        try:
            async with httpx.AsyncClient(timeout=httpx.Timeout(8, connect=3)) as client:
                r = await client.post(f"{host}/api/show", json={"model": model_name})
            if r.status_code == 200:
                info = r.json().get("model_info") or {}
                context = next((int(v) for k, v in info.items() if k.endswith(".context_length")), None)
                billions = (info.get("general.parameter_count") or 0) / 1e9
        except Exception as e:
            logger.warning("Model details not available", model=model_name, error=repr(e))
    return get_model_defaults(model_name, role, context, billions)


# ── Live Hub browsing ─────────────────────────────────────────────────────────

def is_installed(name: str, installed_names: set) -> bool:
    """Exact match: qwen3:8b does not count as qwen3:14b. No tag means ":latest"."""
    return name in installed_names or (":" not in name and f"{name}:latest" in installed_names) \
        or (name.endswith(":latest") and name[:-len(":latest")] in installed_names)


_OLLAMA_LIBRARY_TTL = 6 * 3600
_ollama_library: Dict = {"at": 0.0, "models": []}
_SIZE_TAG = re.compile(r"^(?:(\d+)x)?(\d+(?:\.\d+)?)(b|m)$")


def parse_ollama_library(page: str) -> List[Dict]:
    """
    Every locally runnable model and size on ollama.com/library, most popular first.

    Models offered only in Ollama's cloud are left out: using one would send the
    documents to an outside service.
    """
    from bs4 import BeautifulSoup
    known = {m["name"]: m for m in RECOMMENDED_MODELS if m.get("hub") == "ollama"}
    models: List[Dict] = []
    for link in BeautifulSoup(page, "html.parser").select('a[href^="/library/"]'):
        base = link["href"].removeprefix("/library/").strip("/").lower()
        if not base or ":" in base or "/" in base:
            continue
        text = link.find("p")
        description = text.get_text(" ", strip=True) if text else ""
        badges = [b.get_text(strip=True).lower() for b in link.select("span.rounded-md")]
        sizes = [b for b in badges if b[:1].isdigit() or re.match(r"^e\d", b)]
        abilities = [b for b in badges if b not in sizes]
        if "cloud" in abilities and not sizes:
            continue
        pulls = next((n.find_previous_sibling("span").get_text(strip=True)
                      for n in link.find_all("span")
                      if n.get_text(strip=True) == "Pulls" and n.find_previous_sibling("span")), "")
        for size in sizes or [""]:
            name = f"{base}:{size}" if size else base
            meta = known.get(name, {})
            # Billions of parameters, and from that the usual 4-bit download size
            m = _SIZE_TAG.match(size)
            billions = (int(m[1] or 1) * float(m[2]) / (1000 if m[3] == "m" else 1)) if m else 0
            if "embedding" in abilities:
                category = "embedding"
            elif "vision" in abilities:
                category = "vision"
            elif billions and _infer_category(base, []) == "balanced":
                category = "fast" if billions <= 4 else "balanced" if billions <= 14 else "powerful"
            else:
                category = _infer_category(name, [])
            estimated = not meta.get("size_gb") and billions >= 1 and category != "embedding"
            models.append({
                "hub": "ollama",
                "name": name,
                "display_name": meta.get("display_name") or (f"{base} ({size.upper()})" if size else base),
                "description": description or meta.get("description", ""),
                "size_gb": meta.get("size_gb") or (round(billions * 0.63, 1) if estimated else 0),
                "size_estimated": estimated,
                "category": meta.get("category") or category,
                "tags": abilities,
                "recommended_for": meta.get("recommended_for", []),
                "context_length": meta.get("context_length"),
                "pull_count": pulls,
                "live": True,
            })
    return models


async def _get_ollama_library() -> List[Dict]:
    """The live library, kept for a few hours; the last good copy if the site is down."""
    if _ollama_library["models"] and time.time() - _ollama_library["at"] < _OLLAMA_LIBRARY_TTL:
        return _ollama_library["models"]
    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(20, connect=5), follow_redirects=True) as client:
            r = await client.get("https://ollama.com/library", params={"sort": "popular"})
            r.raise_for_status()
        models = await asyncio.to_thread(parse_ollama_library, r.text)
        if models:
            _ollama_library.update(at=time.time(), models=models)
        else:
            logger.warning("Ollama library page could not be read: its layout may have changed")
    except Exception as e:
        logger.warning("Ollama library not reachable", error=repr(e))
    return _ollama_library["models"]


async def browse_ollama_hub(
    query: str = "",
    page: int = 1,
    limit: int = 30,
    installed_names: Optional[set] = None,
) -> List[Dict]:
    """Models from the live Ollama library; the built-in list when it cannot be reached."""
    installed_names = installed_names or set()
    library = await _get_ollama_library()
    if library:
        q = query.strip().lower()
        words = q.split()       # "qwen 14b" finds qwen3:14b
        found = [m for m in library
                 if all(w in f'{m["name"]} {m["description"].lower()}' for w in words)]
        if words:   # names before descriptions, popular first within each
            found.sort(key=lambda m: (not m["name"].startswith(words[0]),
                                      not all(w in m["name"] for w in words)))
        start = (max(page, 1) - 1) * limit
        return [{**m, "installed": is_installed(m["name"], installed_names)}
                for m in found[start:start + limit]]

    # Fallback: static list filtered by hub
    static = [m for m in RECOMMENDED_MODELS if m.get("hub") == "ollama"]
    if query:
        q = query.lower()
        static = [m for m in static if q in m["name"].lower() or q in m.get("display_name", "").lower()]
    result = []
    for m in static:
        m_copy = dict(m)
        m_copy["installed"] = is_installed(m["name"], installed_names)
        result.append(m_copy)
    return result[:limit]


async def browse_huggingface_hub(
    query: str = "",
    page: int = 1,
    limit: int = 30,
    installed_names: Optional[set] = None,
) -> List[Dict]:
    """Fetch GGUF models from HuggingFace Hub API; falls back to static list."""
    installed_names = installed_names or set()
    installed_base = {n.split(":")[0] for n in installed_names}
    try:
        params: Dict = {
            "filter": "gguf",
            "sort": "downloads",
            "limit": limit,
            "full": "false",
            "p": page - 1,
        }
        if query:
            params["search"] = query
        async with httpx.AsyncClient(timeout=10) as client:
            r = await client.get(
                "https://huggingface.co/api/models",
                params=params,
                headers={"User-Agent": "DocuAI/1.0"},
            )
            if r.status_code == 200:
                raw = r.json()
                result = []
                for m in raw[:limit]:
                    repo = m.get("modelId", "")
                    ollama_name = f"hf.co/{repo}"
                    is_installed = any(n.startswith(f"hf.co/{repo}") for n in installed_names)
                    downloads = m.get("downloads", 0)
                    result.append({
                        "hub": "huggingface",
                        "name": ollama_name,
                        "display_name": repo.split("/")[-1].replace("-GGUF", ""),
                        "description": f"GGUF model from HuggingFace. Downloads: {downloads:,}",
                        "size_gb": 0,
                        "category": _infer_category(repo, []),
                        "tags": m.get("tags", [])[:6],
                        "recommended_for": [],
                        "context_length": None,
                        "hf_repo": repo,
                        "installed": is_installed,
                        "downloads": downloads,
                    })
                if result:
                    return result
    except Exception as e:
        logger.info("HuggingFace hub live fetch failed, using static", error=str(e))

    # Fallback: static HF list
    static = [m for m in RECOMMENDED_MODELS if m.get("hub") == "huggingface"]
    if query:
        q = query.lower()
        static = [m for m in static if q in m["name"].lower() or q in m.get("display_name", "").lower()]
    for m in static:
        m["installed"] = m["name"] in installed_names or any(
            n.startswith(m["name"].split(":")[0]) for n in installed_names
        )
    return static[:limit]


def _infer_category(name: str, tags: list) -> str:
    n = name.lower()
    if "embed" in n or ("bge" in n and "coder" not in n):
        return "embedding"
    if "rerank" in n:
        return "reranker"
    if any(t in n for t in ["llava", "moondream", "bakllava", "vision", "minicpm-v"]):
        return "vision"
    if any(t in n for t in ["codellama", "codegemma", "starcoder", "codestral", "deepseek-coder", "qwen2.5-coder", "qwen-coder"]):
        return "code"
    if any(t in n for t in ["deepseek-r1", "deepseek-r2", "reasoning", ":r1"]):
        return "reasoning"
    if any(t in n for t in ["70b", "72b", "34b", "32b", "27b", "command-r", "mixtral:8x", "405b", "671b"]):
        return "powerful"
    if any(t in n for t in ["0.5b", "0.6b", "1b", "1.1b", "1.5b", "1.7b", "1.8b", "2b", "3b", "3.8b", "4b", "mini", "tiny", "small", "135m", "360m"]):
        return "fast"
    return "balanced"


# ── Ollama helpers ────────────────────────────────────────────────────────────

def _eff_ollama_host() -> str:
    """Effective Ollama host: DB value (set via admin UI) → .env fallback."""
    from app.core.runtime_config import runtime_cfg as _rc
    return _rc.ollama_host


async def _ollama_get(path: str, timeout: int = 10, host: Optional[str] = None) -> Optional[dict]:
    url = f"{host or _eff_ollama_host()}{path}"
    try:
        async with httpx.AsyncClient(timeout=timeout) as c:
            r = await c.get(url)
            if r.status_code == 200:
                return r.json()
    except httpx.ConnectError:
        logger.error("Cannot connect to Ollama", url=url)
    except Exception as e:
        logger.error("Ollama request failed", error=str(e), url=url)
    return None


async def get_available_models(ollama_host: Optional[str] = None) -> List[Dict]:
    data = await _ollama_get("/api/tags", host=ollama_host)
    if not data:
        return []
    installed = []
    for m in data.get("models", []):
        name       = m["name"]
        size_bytes = m.get("size", 0)
        details    = m.get("details", {})
        base       = name.split(":")[0]
        meta       = next(
            (r for r in RECOMMENDED_MODELS if r["name"] == name or r["name"] == base), {}
        )
        hub = "huggingface" if name.startswith("hf.co/") else "ollama"
        installed.append({
            "name":            name,
            "display_name":    meta.get("display_name", name),
            "description":     meta.get("description", ""),
            "size_gb":         round(size_bytes / 1e9, 1),
            "size_bytes":      size_bytes,
            "category":        meta.get("category") or _infer_category(name, details.get("tags", [])),
            "tags":            meta.get("tags", []),
            "recommended_for": meta.get("recommended_for", []),
            "context_length":  meta.get("context_length"),
            "parameter_size":  details.get("parameter_size", ""),
            "quantization":    details.get("quantization_level", ""),
            "family":          details.get("family", ""),
            "modified_at":     m.get("modified_at", ""),
            "hub":             hub,
            "installed":       True,
        })
    return installed


async def get_model_names() -> List[str]:
    return [m["name"] for m in await get_available_models()]


def get_recommended_models(hub: Optional[str] = None) -> List[Dict]:
    if hub:
        return [m for m in RECOMMENDED_MODELS if m.get("hub") == hub]
    return RECOMMENDED_MODELS


async def pull_model_stream(model_name: str, ollama_host: Optional[str] = None) -> AsyncGenerator[str, None]:
    logger.info("Pulling model", model=model_name)
    host = ollama_host or _eff_ollama_host()
    try:
        async with httpx.AsyncClient(timeout=600) as client:
            async with client.stream(
                "POST",
                f"{host}/api/pull",
                json={"name": model_name, "stream": True},
                timeout=600,
            ) as response:
                if response.status_code != 200:
                    yield json.dumps({"type": "error", "message": f"HTTP {response.status_code}"})
                    return
                async for line in response.aiter_lines():
                    if line:
                        try:
                            data      = json.loads(line)
                            status    = data.get("status", "")
                            total     = data.get("total", 0)
                            completed = data.get("completed", 0)
                            pct       = round(completed / total * 100, 1) if total > 0 else 0
                            yield json.dumps({
                                "type":      "progress",
                                "status":    status,
                                "total":     total,
                                "completed": completed,
                                "percent":   pct,
                                "done":      status == "success",
                            })
                            if status == "success":
                                return
                        except json.JSONDecodeError:
                            continue
    except httpx.TimeoutException:
        yield json.dumps({"type": "error", "message": "Pull timed out"})
    except Exception as e:
        logger.error("Pull stream error", error=str(e))
        yield json.dumps({"type": "error", "message": str(e)})


async def delete_model(model_name: str, ollama_host: Optional[str] = None) -> bool:
    host = ollama_host or _eff_ollama_host()
    try:
        async with httpx.AsyncClient(timeout=30) as client:
            r = await client.delete(
                f"{host}/api/delete",
                json={"name": model_name},
            )
            return r.status_code == 200
    except Exception as e:
        logger.error("Failed to delete model", error=str(e))
        return False


# ── Query rewriting ───────────────────────────────────────────────────────────

def _expand_abbreviation(query: str, messages: List[Dict]) -> str:
    """
    If the query contains an abbreviation like CLAR, RTI, MPLAD,
    scan conversation history for its expanded form and append it
    so pgvector can match the full indexed text.

    Example:
      history has "Cantonment Land Administration Rules (CLAR) 1925"
      query = "what is CLAR 1925?"
      rewritten = "what is CLAR 1925? Cantonment Land Administration Rules 1925"
    """
    abbr_pattern = re.compile(r"\b[A-Z]{2,6}\b")
    abbreviations = abbr_pattern.findall(query)
    if not abbreviations:
        return query

    history_text = " ".join(
        msg.get("content", "")
        for msg in messages
        if msg.get("role") in ("user", "assistant")
    )

    expansions = []
    for abbr in abbreviations:
        pattern = re.compile(
            r"([A-Z][a-z]+(?:\s[A-Za-z]+){1,7})\s*\(" + re.escape(abbr) + r"\)"
            r"|" + re.escape(abbr) + r"\s*\(([^)]{5,80})\)",
            re.IGNORECASE,
        )
        match = pattern.search(history_text)
        if match:
            expansion = (match.group(1) or match.group(2) or "").strip()
            if expansion and expansion.lower() not in query.lower():
                expansions.append(expansion)
                logger.info("Abbreviation expanded", abbr=abbr, expansion=expansion)

    return (query + " " + " ".join(expansions)).strip() if expansions else query


def _rewrite_query_with_history(messages: List[Dict]) -> str:
    """
    Two-stage query rewriting before pgvector search:
      Stage 1 — Abbreviation expansion (CLAR → + Cantonment Land Administration Rules)
      Stage 2 — Vague follow-up enrichment ("highlight rules" → prepend topic context)
    """
    user_message = ""
    for msg in reversed(messages):
        if msg["role"] == "user":
            user_message = msg["content"]
            break

    if not user_message:
        return user_message

    # Stage 1 — abbreviation expansion
    query = _expand_abbreviation(user_message, messages)

    # Stage 2 — reference number normalisation
    # Legal documents use "204. Title—" format. Appending "204." to the query
    # boosts BM25 matching for section-header chunks in the RRF merged pool.
    ref_num = extract_reference_number(query)
    if ref_num:
        dot_form = f"{ref_num}."
        if dot_form not in query:
            query = query + f" {dot_form}"
            logger.info("Reference number dot-notation appended", number=ref_num, query=query[:80])

    # Stage 3 — a follow-up ("explain more", "and Kannur?") is searched together
    # with the question it follows. A question that names its own subject is not:
    # the added words would pull in chunks about the previous topic.
    if extract_reference_number(query) or not _is_follow_up(user_message):
        return query

    for msg in reversed(messages[:-1]):
        previous = (msg.get("content") or "").strip()
        if msg.get("role") != "user" or not previous or _is_follow_up(previous):
            continue
        if len(previous.split()) > 40:
            break       # a long instruction, not a topic: it would drown the question
        rewritten = f"{query} {previous}"
        logger.info("Follow-up searched with the previous question",
                    original=user_message, rewritten=rewritten[:150])
        return rewritten
    return query


_REFERS_BACK = re.compile(
    r"\b(this|these|those|it|its|they|them|above|previous|mentioned|same|more|else|"
    r"another|rest|elaborate|continue|go on)\b"
    r"|^(and|also|that|what about|how about)\b",
    re.IGNORECASE,
)


def _is_follow_up(text: str) -> bool:
    """True when a question needs the one before it to make sense."""
    words = text.split()
    return len(words) <= 2 or (len(words) <= 15 and bool(_REFERS_BACK.search(text.strip())))


# ── Unified RAG search ────────────────────────────────────────────────────────

async def _unified_search(
    query: str,
    owner_id: int,
    document_id: Optional[int] = None,
    division_id: Optional[int] = None,
    category_id: Optional[int] = None,
    subcategory_id: Optional[int] = None,
    doc_results: int = 15,
    web_results: int = 10,
) -> tuple[List[Dict], List[Dict], List[Dict]]:
    """
    Search docs and web in parallel via pgvector.
    Returns (doc_chunks, web_chunks, sources).
    """
    # Embed the query once so both doc and web searches reuse the same vector —
    # avoids two concurrent Ollama calls (Ollama is serial).
    query_vec = await asyncio.to_thread(embed_texts, [query])
    qv = query_vec[0]

    doc_chunks, web_chunks = await asyncio.gather(
        search_documents(
            query=query,
            document_id=document_id,
            owner_id=owner_id,
            division_id=division_id,
            category_id=category_id,
            subcategory_id=subcategory_id,
            n_results=doc_results,
            query_vector=qv,
        ),
        search_web_content(query=query, owner_id=owner_id, n_results=web_results, query_vector=qv),
    )

    logger.info(
        "RAG search complete",
        query=query[:60],
        doc_chunks=len(doc_chunks),
        web_chunks=len(web_chunks),
        doc_above_threshold=sum(1 for c in doc_chunks if c.get("score", 0) >= SOURCE_SCORE_THRESHOLD),
        web_above_threshold=sum(1 for c in web_chunks if c.get("score", 0) >= SOURCE_SCORE_THRESHOLD),
    )

    # Include top-10 doc sources and top-5 web sources (RRF already ranked by relevance)
    sources: List[Dict] = []
    for c in doc_chunks[:10]:
        sources.append({
            "type":        "document",
            "content":     c["content"][:200],
            "document_id": c["metadata"].get("document_id"),
            "filename":    c["metadata"].get("filename"),
            "score":       round(c["score"], 4),
        })
    for c in web_chunks[:5]:
        sources.append({
            "type":    "web",
            "content": c["content"][:200],
            "url":     c.get("url") or c["metadata"].get("url", ""),
            "title":   c.get("title") or c["metadata"].get("title", ""),
            "score":   round(c["score"], 4),
        })

    sources.sort(key=lambda x: x["score"], reverse=True)
    return doc_chunks, web_chunks, sources


# System prompt, answer rules and a normal question
_PROMPT_TOKENS = 2000


def _estimate_tokens(text: str) -> int:
    """Rough and on the high side. Tables need far more tokens per character than
    prose, because many models spend one token on every digit and separator."""
    return len(re.findall(r"[A-Za-z]{1,6}|[0-9]|[^\sA-Za-z0-9]", text))


def _fit_history(messages: List[Dict], token_budget: int) -> List[Dict]:
    """The last message plus as many earlier ones, newest first, as fit the budget."""
    kept = [messages[-1]] if messages else []
    for msg in reversed(messages[:-1]):
        size = _estimate_tokens(msg["content"])
        if size > token_budget:
            if token_budget > 100:      # keep the start of a long message
                share = token_budget / size
                kept.insert(0, {**msg, "content": msg["content"][:int(len(msg["content"]) * share)] + " ..."})
            break
        token_budget -= size
        kept.insert(0, msg)
    return kept


def _build_context_string(doc_chunks: List[Dict], web_chunks: List[Dict], question: str = "",
                          history_tokens: int = 0) -> str:
    """
    Assemble ranked chunks into the context block injected into the prompt.

    At most 15 document chunks are used (best first), and only as many as fit the
    model's context window next to the prompt and the answer. Anything beyond that
    would make the model silently lose part of the excerpts.
    """
    num_ctx = _runtime_cfg.llm_context_size
    long_question = max(0, _estimate_tokens(question) - 300)
    token_budget = max(2000, num_ctx - _PROMPT_TOKENS - long_question - history_tokens - max(1000, num_ctx // 5))

    parts: List[str] = []
    used_tokens = used_docs = 0

    # Doc chunks — already sorted by RRF score (best first); take top 15 then apply token budget
    relevant_docs = doc_chunks[:15]
    if relevant_docs:
        parts.append("=== DOCUMENT EXCERPTS ===")
        for i, c in enumerate(relevant_docs, 1):
            chunk_text = c["content"][:4000]
            fname = c["metadata"].get("filename", "Unknown document")
            score = c.get("score", 0)
            page = c["metadata"].get("page")
            page = f", page {page}" if page else ""
            header = f"\n[Excerpt {i} — {fname}{page} (relevance: {score:.2f})]"
            entry_tokens = _estimate_tokens(header + chunk_text)
            if used_tokens + entry_tokens > token_budget:
                break
            parts.append(header)
            parts.append(chunk_text)
            used_tokens += entry_tokens
            used_docs += 1

    # Web chunks — filtered by source threshold, same budget pool
    relevant_web = [c for c in web_chunks if c.get("score", 0) >= SOURCE_SCORE_THRESHOLD]
    if relevant_web:
        parts.append("\n=== WEB PAGE EXCERPTS ===")
        for i, c in enumerate(relevant_web, 1):
            url   = c.get("url") or c["metadata"].get("url", "Unknown URL")
            title = c.get("title") or c["metadata"].get("title", "")
            label = f"{title} ({url})" if title else url
            chunk_text = c["content"]
            header = f"\n[Web {i}: {label}]"
            entry_tokens = _estimate_tokens(header + chunk_text)
            if used_tokens + entry_tokens > token_budget:
                break
            parts.append(header)
            parts.append(chunk_text)
            used_tokens += entry_tokens

    if not parts:
        return ""

    logger.info(
        "Context built",
        doc_chunks_used=used_docs,
        doc_chunks_left_out=len(doc_chunks) - used_docs,
        tokens=used_tokens,
        token_budget=token_budget,
    )
    return "\n---CONTEXT START---\n" + "\n".join(parts) + "\n---CONTEXT END---"

async def _get_graph_context(query: str, owner_id: int, document_id: Optional[int] = None) -> List[str]:
    """Retrieve graph relationships for entities mentioned in the query."""
    import re
    from app.core.database import AsyncSessionLocal
    from sqlalchemy import text
    
    # Extract simple alphabetic words from query as potential entities
    words = [w for w in re.findall(r'\b[a-zA-Z]{4,}\b', query.lower())]
    if not words: return []
    
    context = []
    try:
        async with AsyncSessionLocal() as db:
            # Build a simple OR query for names
            conditions = " OR ".join(["e.name ILIKE :w" + str(i) for i in range(len(words))])
            params = {f"w{i}": f"%{w}%" for i, w in enumerate(words)}
            params["owner"] = owner_id
            
            doc_filter = "AND e.document_id = :doc_id" if document_id else ""
            if document_id: params["doc_id"] = document_id
            
            sql = f"""
                SELECT DISTINCT e.name, e.type, r.relation_type, e2.name, r.description 
                FROM entities e
                JOIN documents d ON e.document_id = d.id
                JOIN relationships r ON e.id = r.source_id OR e.id = r.target_id
                JOIN entities e2 ON (r.target_id = e2.id AND e.id = r.source_id) OR (r.source_id = e2.id AND e.id = r.target_id)
                WHERE ({conditions}) AND d.owner_id = :owner {doc_filter}
                LIMIT 20
            """
            
            result = await db.execute(text(sql), params)
            for row in result.fetchall():
                e1_name, e1_type, rel, e2_name, desc = row
                context.append(f"Graph Fact: {e1_name} ({e1_type}) is {rel} to {e2_name}. Context: {desc}")
    except Exception as e:
        pass
    
    return context


def _strip_api_version(host: str) -> str:
    """Strip trailing API version path (/v1, /v2, etc.) to avoid double-appending.

    Users sometimes save hosts with /v1 included (e.g. http://localhost:8080/v1).
    Code that calls /v1/chat/completions would then produce /v1/v1/chat/completions.
    """
    return re.sub(r'/v\d+/?$', '', host.rstrip('/'))


# ── Shared OpenAI-compatible streaming helper ─────────────────────────────────

async def _stream_openai_compat_chat(
    url: str,
    chat_model: str,
    messages: list,
    temperature: float,
    max_tokens: int,
    api_key: str = "",
    report_finish: bool = False,
) -> AsyncGenerator[str, None]:
    """
    report_finish: also yield {"type": "finish", "reason": ...} at the end.

    Stream SSE tokens from any /v1/chat/completions compatible endpoint.
    Applies TCP keepalive, per-operation timeouts, and connect-error retry so
    that all backends (vLLM, LocalAI, LM Studio, llama.cpp, AnythingLLM) are
    as resilient as the Ollama path.
    """
    headers: dict = {"Content-Type": "application/json"}
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"

    last_err: Exception | None = None
    tokens_yielded = False
    reason = ""
    for attempt in range(3):
        if attempt:
            await asyncio.sleep(2 ** attempt)   # 2 s → 4 s backoff
        try:
            async with httpx.AsyncClient(
                timeout=httpx.Timeout(connect=10, read=300, write=30, pool=10),
                transport=_make_streaming_transport(),
            ) as client:
                async with client.stream(
                    "POST", url,
                    headers=headers,
                    json={
                        "model":       chat_model,
                        "messages":    messages,
                        "stream":      True,
                        "temperature": temperature,
                        "max_tokens":  max_tokens,
                    },
                ) as response:
                    if response.status_code != 200:
                        body = await response.aread()
                        yield json.dumps({"type": "error",
                            "content": f"Backend returned HTTP {response.status_code}: {body[:200].decode()}"})
                        return
                    async for line in response.aiter_lines():
                        if not line or not line.startswith("data: "):
                            continue
                        raw = line[6:]
                        if raw.strip() == "[DONE]":
                            if report_finish:
                                yield json.dumps({"type": "finish", "reason": reason or "stop"})
                            return
                        try:
                            data = json.loads(raw)
                            reason = data["choices"][0].get("finish_reason") or reason
                            token = data["choices"][0].get("delta", {}).get("content", "")
                            if token:
                                tokens_yielded = True
                                yield json.dumps({"type": "token", "content": token})
                        except (json.JSONDecodeError, KeyError, IndexError):
                            continue
            last_err = None
            if report_finish:
                yield json.dumps({"type": "finish", "reason": reason or "interrupted"})
            break   # success
        except httpx.ConnectError as exc:
            last_err = exc
            logger.warning("LLM backend connect error, retrying",
                           url=url, attempt=attempt + 1, error=str(exc))
            continue
        except httpx.RemoteProtocolError as exc:
            logger.warning("LLM backend dropped connection mid-stream",
                           url=url, error=str(exc))
            if not tokens_yielded:
                last_err = exc
                continue
            yield json.dumps({"type": "error",
                "content": "The AI backend dropped the connection mid-generation. "
                           "The partial response above is what was received. "
                           "Try again or ask for the rest explicitly."})
            return

    if last_err is not None:
        yield json.dumps({"type": "error",
            "content": f"Cannot reach AI backend at {url} after 3 attempts. "
                       "Check that the service is running and try again."})


async def generate(model: str, messages: List[Dict], temperature: float,
                   max_tokens: int) -> AsyncGenerator[Dict, None]:
    """
    Stream one reply from the configured chat backend, without any document search.
    Events: token, status, error and, last, finish with its reason: "stop" (complete),
    "length" (out of space) or "interrupted".
    """
    chat_backend = _runtime_cfg.chat_backend

    try:
        if chat_backend in ("vllm", "localai", "lmstudio", "llamacpp"):
            # ── OpenAI-compatible /v1/chat/completions backends ──────────────
            if chat_backend == "vllm":
                _host = _runtime_cfg.vllm_host
                _chat_model = _runtime_cfg.vllm_chat_model or model
                _api_key = ""
            elif chat_backend == "localai":
                _host = _runtime_cfg.localai_host
                _chat_model = _runtime_cfg.localai_chat_model or model
                _api_key = _runtime_cfg.localai_api_key
            elif chat_backend == "lmstudio":
                _host = _runtime_cfg.lmstudio_host
                _chat_model = _runtime_cfg.lmstudio_chat_model or model
                _api_key = _runtime_cfg.lmstudio_api_key
            else:  # llamacpp
                _host = _runtime_cfg.llamacpp_host
                _chat_model = _runtime_cfg.llamacpp_chat_model or model
                _api_key = ""
            url = f"{_strip_api_version(_host)}/v1/chat/completions"
            async for chunk in _stream_openai_compat_chat(
                url, _chat_model, messages, temperature, max_tokens, _api_key, report_finish=True
            ):
                yield json.loads(chunk)
            return
        elif chat_backend == "anythingllm":
            # ── AnythingLLM — host already includes the API prefix ────────────
            # e.g. http://svc-anythingllm:3001/api/openai  → .../chat/completions
            any_model = _runtime_cfg.anythingllm_chat_model or model
            host = _runtime_cfg.anythingllm_host.rstrip('/')
            url = f"{host}/chat/completions"
            async for chunk in _stream_openai_compat_chat(
                url, any_model, messages, temperature, max_tokens,
                _runtime_cfg.anythingllm_api_key, report_finish=True
            ):
                yield json.loads(chunk)
            return
        else:
            # ── Ollama streaming ─────────────────────────────────────────────
            # Emit a status ping immediately so the browser/Nginx connection
            # doesn't time out during model loading or KV-cache prefill.
            yield {"type": "status", "content": "Thinking..."}

            # Pre-warm: if the model isn't yet loaded, a streaming request sits
            # idle for several seconds (load_duration).  That idle gap can be
            # killed by Docker's conntrack or WSL2's NAT before our keepalive
            # probes fire.  A quick non-streaming generate with an empty prompt
            # blocks here until the model is resident in VRAM, so the
            # subsequent streaming request sees the first token almost instantly.
            try:
                async with httpx.AsyncClient(
                    timeout=httpx.Timeout(120, connect=5),
                ) as wc:
                    ps_resp = await wc.get(f"{_eff_ollama_host()}/api/ps")
                    loaded = {m.get("name", "") for m in ps_resp.json().get("models", [])} \
                             if ps_resp.status_code == 200 else set()
                if model not in loaded:
                    async with httpx.AsyncClient(
                        timeout=httpx.Timeout(120, connect=5),
                        transport=_make_streaming_transport(),
                    ) as wc:
                        await wc.post(
                            f"{_eff_ollama_host()}/api/generate",
                            json={"model": model, "prompt": "", "keep_alive": -1, "stream": False,
                                  # same size as the chat below, or the model is loaded twice
                                  "options": {"num_ctx": _runtime_cfg.llm_context_size}},
                        )
            except Exception as e:  # best-effort — proceed even if warmup fails
                logger.warning("Model pre-load failed", model=model, error=repr(e))

            url = f"{_eff_ollama_host()}/api/chat"
            sent_at = time.time()
            first_token_at = 0.0
            last_err: Exception | None = None
            tokens_yielded = False
            for attempt in range(3):
                if attempt:
                    await asyncio.sleep(2 ** attempt)
                try:
                    async with httpx.AsyncClient(
                        timeout=httpx.Timeout(connect=10, read=300, write=30, pool=10),
                        transport=_make_streaming_transport(),
                    ) as client:
                        async with client.stream(
                            "POST", url,
                            json={
                                "model":      model,
                                "messages":   messages,
                                "stream":     True,
                                # Hidden reasoning counts against num_predict: a reply could end
                                # before its first visible word. Models without it ignore this.
                                "think":      False,
                                "keep_alive": -1,
                                "options":  {
                                    "temperature": temperature,
                                    "top_p":       0.9,
                                    "num_predict": max_tokens,
                                    "num_ctx":     _runtime_cfg.llm_context_size,
                                },
                            },
                        ) as response:
                            if response.status_code == 404:
                                logger.error("Ollama model not found", model=model)
                                yield {"type": "error",
                                    "content": f"Model '{model}' is not installed. Go to Models page to pull it."}
                                return
                            if response.status_code != 200:
                                body = await response.aread()
                                logger.error("Ollama returned error status",
                                             status=response.status_code, body=body[:300].decode(errors="replace"))
                                yield {"type": "error",
                                    "content": f"Ollama returned HTTP {response.status_code}."}
                                return
                            async for line in response.aiter_lines():
                                if line:
                                    try:
                                        data = json.loads(line)
                                        if "message" in data and "content" in data["message"]:
                                            token = data["message"]["content"]
                                            tokens_yielded = True
                                            first_token_at = first_token_at or time.time()
                                            yield {"type": "token", "content": token}
                                        if data.get("done"):
                                            reason = data.get("done_reason") or "stop"
                                            # waited: queue, loading and reading the prompt. A GPU writes
                                            # 20+ tokens a second; under 10 means part of it is on the CPU.
                                            write_seconds = (data.get("eval_duration") or 0) / 1e9
                                            logger.info("LLM reply finished", model=model, reason=reason,
                                                        waited_seconds=round((first_token_at or time.time()) - sent_at, 1),
                                                        load_seconds=round((data.get("load_duration") or 0) / 1e9, 1),
                                                        tokens_per_second=round((data.get("eval_count") or 0) / write_seconds, 1)
                                                        if write_seconds else None,
                                                        prompt_tokens=data.get("prompt_eval_count"),
                                                        reply_tokens=data.get("eval_count"),
                                                        context=_runtime_cfg.llm_context_size)
                                            yield {"type": "finish", "reason": reason}
                                            return
                                    except json.JSONDecodeError:
                                        continue
                    # The stream ended without Ollama's closing message
                    logger.warning("Ollama ended the reply early", model=model)
                    yield {"type": "finish", "reason": "interrupted"}
                    return
                except httpx.ConnectError as exc:
                    last_err = exc
                    logger.warning("Ollama connect error, retrying",
                                   attempt=attempt + 1, error=str(exc))
                    continue
                except httpx.RemoteProtocolError as exc:
                    logger.warning("Ollama dropped connection mid-stream", error=str(exc))
                    if not tokens_yielded:
                        last_err = exc
                        continue
                    yield {"type": "error",
                        "content": "Ollama dropped the connection mid-generation. "
                                   "The partial response above is what was received. "
                                   "Try again or ask for the rest explicitly."}
                    return
            if last_err is not None:
                yield {"type": "error",
                    "content": f"Cannot reach Ollama at {_eff_ollama_host()} after 3 attempts. "
                               "Check that Ollama is running and try again."}
                return

    except httpx.ConnectError as e:
        _backend_map = {
            "vllm":        ("vLLM",        _runtime_cfg.vllm_host),
            "anythingllm": ("AnythingLLM", _runtime_cfg.anythingllm_host),
            "localai":     ("LocalAI",     _runtime_cfg.localai_host),
            "lmstudio":    ("LM Studio",   _runtime_cfg.lmstudio_host),
            "llamacpp":    ("llama.cpp",   _runtime_cfg.llamacpp_host),
        }
        backend_label, host_label = _backend_map.get(chat_backend, ("Ollama", _eff_ollama_host()))
        logger.error("Chat backend unreachable", backend=backend_label, host=host_label, error=str(e))
        yield {"type": "error",
            "content": f"Cannot reach {backend_label} at {host_label}. Make sure the service is running."}
    except httpx.TimeoutException as e:
        logger.error("Chat backend timeout", backend=chat_backend, error=str(e))
        yield {"type": "error",
            "content": "Request timed out. The model may still be loading — try again."}
    except Exception as e:
        logger.error("Chat stream error", error=str(e))
        yield {"type": "error", "content": f"An error occurred: {str(e)}"}


# ── Main streaming chat ───────────────────────────────────────────────────────

async def chat_stream(
    messages: List[Dict],
    model: str,
    document_id: Optional[int] = None,
    document_ids: Optional[List[int]] = None,   # multi-doc focused chat
    owner_id: Optional[int] = None,
    division_id: Optional[int] = None,
    category_id: Optional[int] = None,
    subcategory_id: Optional[int] = None,
    user_id: Optional[int] = None,
    temperature: float = 0.1,
    max_tokens: Optional[int] = None,
) -> AsyncGenerator[str, None]:

    from app.core.runtime_config import runtime_cfg
    if max_tokens is None:
        max_tokens = runtime_cfg.llm_context_size
    # Use runtime default model if caller passed the sentinel value or empty string
    if not model:
        model = runtime_cfg.default_model

    start_time = time.time()

    # Latest user message (for display only)
    user_message = ""
    for msg in reversed(messages):
        if msg["role"] == "user":
            user_message = msg["content"]
            break

    # ── Language detection ─────────────────────────────────────────────────────
    translation_target = detect_translation_request(user_message)
    detected_language  = detect_indian_language(user_message) if not translation_target else None

    if translation_target:
        lang_instruction = (
            f"\n\nLANGUAGE INSTRUCTION: The user has requested a translation. "
            f"Translate the previous answer completely into {translation_target}. "
            f"Respond ONLY in {translation_target}. Do not include the English version."
        )
        logger.info("Translation request detected", target_language=translation_target)
    elif detected_language:
        lang_instruction = (
            f"\n\nLANGUAGE INSTRUCTION: The user is asking in {detected_language}. "
            f"Respond entirely in {detected_language}. "
            f"Quotes from documents may remain in their original language."
        )
        logger.info("Indian language question detected", language=detected_language)
    else:
        lang_instruction = ""

    active_system_prompt = (_runtime_cfg.system_prompt or SYSTEM_PROMPT) + ANSWER_FORMAT + lang_instruction

    # Rewrite query for RAG (abbreviation expansion + vague enrichment)
    rag_query = _rewrite_query_with_history(messages)

    # Unified RAG search
    doc_chunks, web_chunks, sources = [], [], []
    graph_context = []
    rag_error: str = ""
    if rag_query and owner_id:
        yield json.dumps({"type": "status", "content": "Searching your documents..."})
        try:
            # Multi-doc focused chat: run one search per pinned document and merge
            if document_ids and len(document_ids) > 1:
                all_doc_chunks, all_web_chunks, all_sources = [], [], []
                for did in document_ids[:10]:
                    dc, wc, src = await _unified_search(
                        query=rag_query, owner_id=owner_id,
                        document_id=did, doc_results=8, web_results=3,
                    )
                    all_doc_chunks.extend(dc)
                    all_web_chunks.extend(wc)
                    all_sources.extend(src)
                # Deduplicate and re-rank by score
                seen = set()
                doc_chunks = [c for c in sorted(all_doc_chunks, key=lambda x: x.get("score",0), reverse=True)
                              if not (c.get("chunk_id") in seen or seen.add(c.get("chunk_id")))]
                web_chunks = all_web_chunks[:6]
                sources    = sorted(all_sources, key=lambda x: x.get("score",0), reverse=True)[:15]
            else:
                doc_chunks, web_chunks, sources = await _unified_search(
                    query=rag_query,
                    owner_id=owner_id,
                    document_id=document_id or (document_ids[0] if document_ids else None),
                    division_id=division_id,
                    category_id=category_id,
                    subcategory_id=subcategory_id,
                    doc_results=20,
                    web_results=6,
                )

            # Knowledge gap detection: log queries with low-confidence results
            max_score = max((c.get("score", 0) for c in doc_chunks), default=0.0)
            if max_score < SOURCE_SCORE_THRESHOLD and len(doc_chunks) < 3:
                try:
                    import psycopg2 as _pg
                    from app.core.config import settings as _s
                    _gc = _pg.connect(host=_s.POSTGRES_HOST, port=int(_s.POSTGRES_PORT),
                                      dbname=_s.POSTGRES_DB, user=_s.POSTGRES_USER, password=_s.POSTGRES_PASSWORD)
                    with _gc:
                        with _gc.cursor() as _cur:
                            _cur.execute(
                                """INSERT INTO knowledge_gaps (query, user_id, division_id, max_score, result_count)
                                   VALUES (%s, %s, %s, %s, %s)""",
                                (rag_query[:500], user_id, division_id, round(max_score, 4), len(doc_chunks))
                            )
                    _gc.close()
                except Exception as _ge:
                    logger.debug("knowledge_gap insert failed (non-fatal)", error=str(_ge))

            # Add Graph context
            try:
                graph_context = await _get_graph_context(rag_query, owner_id, document_id)
            except Exception:
                pass

            logger.info("RAG context ready", doc_chunks=len(doc_chunks), web_chunks=len(web_chunks), graph_edges=len(graph_context),
                        search_seconds=round(time.time() - start_time, 1))
        except ValueError as e:
            rag_error = str(e)
            logger.error("RAG search config error", error=rag_error)
        except Exception as e:
            logger.warning("RAG search failed — answering without context", error=str(e))

    # Earlier messages get a share of the context window; a translation needs the whole previous answer
    history_tokens = 0
    if len(messages) > 1:
        history_tokens = _runtime_cfg.llm_context_size // (3 if translation_target else 8)
    context_str = _build_context_string(doc_chunks, web_chunks, user_message, history_tokens)
    if graph_context:
        context_str += "\n\n---KNOWLEDGE GRAPH RELATIONSHIPS---\n" + "\n".join(graph_context)

    # Build Ollama message list — cap history to last 20 messages, as far as they fit
    _MAX_HISTORY = 20
    recent_messages = _fit_history(messages[-_MAX_HISTORY:], history_tokens)

    ollama_messages = [{"role": "system", "content": active_system_prompt}]
    for i, msg in enumerate(recent_messages):
        if msg["role"] in ("user", "assistant"):
            content = msg["content"]
            # Inject context into the LAST user message only.
            # Question is placed AFTER the context so the model sees excerpts first.
            if msg["role"] == "user" and i == len(recent_messages) - 1 and context_str:
                content = (
                    f"{context_str}\n\n"
                    f"Question: {content}\n\n"
                    f"Answer ONLY using the document excerpts above. "
                    f"Extract EVERY relevant point the excerpts contain — be thorough and section-by-section if the excerpts include multiple sections. "
                    f"Do NOT use general knowledge — if the excerpts do not fully cover the question, "
                    f"state clearly what is covered and what specific information is not available in the documents. "
                    f"Answer the current question completely, regardless of previous conversation turns. "
                    f"Begin directly with the answer, without a title or lead-in, and show records as a Markdown table."
                )
            elif msg["role"] == "user" and i == len(recent_messages) - 1 and not context_str:
                content = (
                    f"Question: {content}\n\n"
                    f"No document excerpts were found for this query in the uploaded documents or indexed web pages. "
                    f"Do NOT answer from general knowledge. Respond only with: "
                    f"'I could not find relevant information about this topic in the uploaded documents or indexed web pages. "
                    f"Please upload related documents or ensure the relevant content has been indexed.'"
                )
            new_msg = {"role": msg["role"], "content": content}
            if "images" in msg:
                new_msg["images"] = msg["images"]
            ollama_messages.append(new_msg)

    # ── Surface RAG config errors immediately before streaming ────────────────
    if rag_error:
        yield json.dumps({
            "type": "error",
            "content": (
                f"⚠️ **Document retrieval failed** — your question cannot be answered from documents.\n\n"
                f"**Reason:** {rag_error}\n\n"
                f"Please check Admin → AI Backends and ensure the embedding service is running and configured correctly."
            ),
        })
        return

    full_response = ""
    reason = ""
    async for event in generate(model, ollama_messages, temperature, max_tokens):
        if event["type"] == "finish":
            reason = event["reason"]
            continue
        if event["type"] == "token":
            full_response += event["content"]
        yield json.dumps(event)
        if event["type"] == "error":
            return

    # Never stop mid-answer without saying why
    note = {
        "length": "**The answer stopped here because the model ran out of space.** Start a new chat, "
                  "ask for fewer sections at a time, or raise LLM Context Size in Admin.",
        "interrupted": "**The answer was interrupted** because the AI service stopped responding. Please try again.",
    }.get(reason) or ("" if full_response.strip() else
                      "The model returned an empty answer. Try again or choose another chat model.")
    if note:
        note = f"\n\n{note}"
        full_response += note
        yield json.dumps({"type": "token", "content": note})
    yield json.dumps({
        "type": "done",
        "response_time_ms": int((time.time() - start_time) * 1000),
        "total_content": full_response,
        "sources":   sources,
        "doc_count": len(doc_chunks),
        "web_count": len(web_chunks),
    })


async def chat_simple(
    messages: List[Dict],
    model: str,
    document_id: Optional[int] = None,
    owner_id: Optional[int] = None,
    max_tokens: Optional[int] = None,
) -> Dict:
    """Non-streaming wrapper around chat_stream."""
    full_text, sources, response_time_ms = "", [], 0
    async for chunk in chat_stream(messages, model, document_id, owner_id=owner_id, max_tokens=max_tokens):
        try:
            data = json.loads(chunk)
            if data["type"] == "token":
                full_text += data["content"]
            elif data["type"] == "done":
                sources          = data.get("sources", [])
                response_time_ms = data.get("response_time_ms", 0)
        except Exception:
            pass
    return {"content": full_text, "sources": sources, "response_time_ms": response_time_ms}