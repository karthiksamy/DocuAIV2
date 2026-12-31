"""
Helpers for GGUF models served by the svc-llamacpp container.

The backend and the container share one folder. The backend records the selected
embedding model in ACTIVE_MARKER; the container's start loop (docker-compose.yml)
reads it and switches models without a restart.
"""
import os
import re

MODELS_PATH = "/llamacpp-models"
ACTIVE_MARKER = ".active-embedding"

_FILENAME_RE = re.compile(r"[\w\-. ]+\.gguf")

# name fragment → (vector size, context length); first match wins
_EMBED_SPECS = [
    ("bge-m3",            (1024, 8192)),
    ("nomic-embed-text",  (768, 2048)),
    ("mxbai-embed-large", (1024, 512)),
    ("bge-large",         (1024, 512)),
    ("bge-base",          (768, 512)),
    ("bge-small",         (384, 512)),
    ("all-minilm",        (384, 512)),
]


def is_valid_filename(name: str) -> bool:
    """True for a plain .gguf file name (no folders)."""
    return bool(_FILENAME_RE.fullmatch(name or ""))


def embed_spec(model: str) -> tuple[int, int] | None:
    """(vector size, context length) for a known embedding model, else None."""
    name = (model or "").lower()
    return next((spec for key, spec in _EMBED_SPECS if key in name), None)


def _file_name(model: str) -> str:
    return model if model.lower().endswith(".gguf") else f"{model}.gguf"


def is_installed(model: str, models_path: str = MODELS_PATH) -> bool:
    name = _file_name(model)
    return is_valid_filename(name) and os.path.isfile(os.path.join(models_path, name))


def set_active(model: str, models_path: str = MODELS_PATH) -> bool:
    """
    Tell the container which model to serve. Returns False when the file is not in
    the shared folder (e.g. an external llama-server is used), changing nothing.
    """
    if not is_installed(model, models_path):
        return False
    name = _file_name(model)
    marker = os.path.join(models_path, ACTIVE_MARKER)
    with open(marker + ".tmp", "w", newline="\n") as f:
        f.write(name + "\n")
    os.replace(marker + ".tmp", marker)
    return True
