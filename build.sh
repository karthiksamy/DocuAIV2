#!/bin/bash
# ─────────────────────────────────────────────────────────────────────────────
# build.sh — always use this instead of "docker compose build"
#
# Usage:
#   bash build.sh              → build backend + worker + frontend (normal)
#   bash build.sh --base       → build GPU base image only (run once / on ML changes)
#   bash build.sh --all        → build base + app + all OCR microservices
#   bash build.sh --ocr        → build image-OCR microservices (easyocr, tesseract, surya, doctr)
#   bash build.sh --pdf        → build PDF-extraction microservices (mineru, docling, pandoc)
#   bash build.sh --services   → build all OCR microservices (--ocr + --pdf)
#   bash build.sh backend      → build a specific compose service
#
# Optional AI backends (pre-built images — no build step):
#   docker compose --profile anythingllm up -d   → AnythingLLM (local, no GPU, all data stays on-machine)
#   docker compose --profile vllm up -d          → vLLM GPU inference server (GPU required)
# ─────────────────────────────────────────────────────────────────────────────
#
# NOTE: We intentionally use DOCKER_BUILDKIT=1 docker build (the built-in
# "docker" driver) rather than "docker buildx" with the docker-container driver.
# The docker-container driver runs BuildKit in an isolated container that:
#   1. Cannot see locally-built images (e.g. docuai-worker-base) — tries Docker Hub
#   2. Communicates over VSock which is broken on many WSL2 setups
# The built-in docker driver supports --mount=type=cache and all BuildKit
# features without any of those problems.
#
# Caching strategy:
#   --mount=type=cache in RUN steps — pip wheels and apt packages cached on
#   disk by BuildKit daemon; survive Docker Desktop restarts.
#   When to rebuild base (bash build.sh --base):
#     Only when Dockerfile.gpu.base changes (new system packages, new ML libs,
#     new model downloads). App code / requirements changes do NOT need --base.
# ─────────────────────────────────────────────────────────────────────────────

export DOCKER_BUILDKIT=1
export COMPOSE_DOCKER_CLI_BUILD=1
export BUILDKIT_PROGRESS=plain

echo "Building with BuildKit (docker driver) enabled..."

# ── Base image ────────────────────────────────────────────────────────────────
build_base() {
    echo "──────────────────────────────────────────────────────────────────────"
    echo "Building GPU base image (slow — run once or on ML dependency changes)"
    echo "  Includes: torch 2.6+cu124, yolov8, system packages"
    echo "  DO NOT run this for normal app / requirements changes."
    echo "  Optional: set HF_TOKEN env var to download gated HuggingFace models"
    echo "──────────────────────────────────────────────────────────────────────"
    docker build \
        -f backend/Dockerfile.gpu.base \
        -t docuai-worker-base:latest \
        ${HF_TOKEN:+--build-arg HF_TOKEN=$HF_TOKEN} \
        backend/ || exit 1
    echo "Base image built: docuai-worker-base:latest"
}

# ── Core app services ─────────────────────────────────────────────────────────
build_services() {
    echo "[1/3] Building CPU image (backend)..."
    docker build \
        -f backend/Dockerfile.cpu \
        -t docuai-backend:latest \
        backend/ || exit 1

    echo "[2/3] Building GPU worker image (FROM docuai-worker-base)..."
    # docker compose build would use the external buildx builder which cannot
    # resolve local images. Build directly with docker build instead.
    docker build \
        -f backend/Dockerfile.gpu \
        -t docuai-worker:latest \
        backend/ || exit 1

    echo "[3/3] Building frontend..."
    docker build \
        -f frontend/Dockerfile \
        -t docuai-frontend:latest \
        frontend/ || exit 1
    # nginx uses image: nginx:alpine (no build step needed)
}

# ── Image-OCR microservices (profile: ocr) ────────────────────────────────────
build_ocr_services() {
    echo "Building image-OCR microservices (easyocr, tesseract, surya, doctr)..."
    docker compose build svc-easyocr || exit 1
    docker compose build svc-tesseract || exit 1
    docker compose build svc-surya || exit 1
    docker compose build svc-doctr || exit 1
    echo "Image-OCR microservices built."
}

# ── PDF-extraction microservices (profile: pdf) ───────────────────────────────
build_pdf_services() {
    echo "Building PDF-extraction microservices (mineru, docling, pandoc)..."
    docker compose build svc-mineru || exit 1
    docker compose build svc-docling || exit 1
    docker compose build svc-pandoc || exit 1
    echo "PDF-extraction microservices built."
}

# ── Entry point ───────────────────────────────────────────────────────────────
case "$1" in
    --base)
        build_base
        ;;
    --ocr)
        build_ocr_services
        ;;
    --pdf)
        build_pdf_services
        ;;
    --services)
        build_ocr_services
        build_pdf_services
        ;;
    --all)
        build_base
        build_services
        build_ocr_services
        build_pdf_services
        ;;
    "")
        if ! docker image inspect docuai-worker-base:latest &>/dev/null; then
            echo "WARNING: docuai-worker-base not found — building base first..."
            build_base
        fi
        build_services
        ;;
    *)
        docker compose build "$@"
        ;;
esac

docker image prune -f
