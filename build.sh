#!/bin/bash
# ─────────────────────────────────────────────────────────────────────────────
# build.sh — always use this instead of "docker compose build"
#
# Usage:
#   bash build.sh              → build backend + worker + frontend (normal)
#   bash build.sh --base       → build GPU base image only (run once / on ML changes)
#   bash build.sh --all        → build base + app + all OCR microservices + desktop
#   bash build.sh --ocr        → build image-OCR microservices (easyocr, tesseract, surya, doctr)
#   bash build.sh --pdf        → build PDF-extraction microservices (mineru, docling, pandoc)
#   bash build.sh --services   → build all OCR microservices (--ocr + --pdf)
#   bash build.sh --desktop    → build Electron desktop app (Windows .exe + Linux .AppImage/.deb)
#   bash build.sh --ollama     → install Ollama + pull required and optional models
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

# ── Desktop Electron app ──────────────────────────────────────────────────────
build_desktop() {
    echo "──────────────────────────────────────────────────────────────────────"
    echo "Building DocuAI Desktop Utility (Electron)"
    echo "  Outputs: Windows .exe, Linux .AppImage, Linux .deb"
    echo "──────────────────────────────────────────────────────────────────────"

    DESKTOP_DIR="$(cd "$(dirname "$0")/desktop" && pwd)"
    DOWNLOADS_DIR="$DESKTOP_DIR/dist/downloads"

    # ── 1. Node.js ─────────────────────────────────────────────────────────────
    if ! command -v node &>/dev/null; then
        echo "[desktop] Installing Node.js LTS..."
        curl -fsSL https://deb.nodesource.com/setup_lts.x | sudo -E bash - >/dev/null 2>&1
        sudo apt-get install -y nodejs >/dev/null 2>&1
        echo "[desktop] Node.js $(node --version) installed."
    else
        echo "[desktop] Node.js $(node --version) found."
    fi

    # ── 2. Wine (for Windows cross-build) ──────────────────────────────────────
    if ! command -v wine &>/dev/null; then
        echo "[desktop] Installing Wine for Windows cross-build..."
        sudo dpkg --add-architecture i386 >/dev/null 2>&1
        sudo apt-get update -qq >/dev/null 2>&1
        sudo apt-get install -y wine wine32 wine64 2>/dev/null || \
        sudo apt-get install -y wine wine64 2>/dev/null || \
        sudo apt-get install -y wine 2>/dev/null || true
        if command -v wine &>/dev/null; then
            echo "[desktop] Wine $(wine --version) installed."
        else
            echo "[desktop] WARNING: Wine install failed — Windows build will be unsigned/skipped."
        fi
    else
        echo "[desktop] Wine $(wine --version) found."
    fi

    # ── 3. npm install ─────────────────────────────────────────────────────────
    cd "$DESKTOP_DIR"
    if [[ ! -d node_modules ]] || [[ package.json -nt node_modules/.package-lock.json ]]; then
        echo "[desktop] Installing npm dependencies..."
        npm install --silent || { echo "[desktop] ERROR: npm install failed"; exit 1; }
    else
        echo "[desktop] npm dependencies up to date."
    fi

    # ── 4. Build Linux (AppImage + deb) ────────────────────────────────────────
    echo "[desktop] Building Linux packages..."
    npm run build:linux || { echo "[desktop] ERROR: Linux build failed"; exit 1; }

    # ── 5. Build Windows installer ─────────────────────────────────────────────
    echo "[desktop] Building Windows installer..."
    if command -v wine &>/dev/null; then
        npm run build:win || echo "[desktop] WARNING: Windows build failed (non-fatal)"
    else
        echo "[desktop] Skipping Windows build (Wine not available)"
    fi

    # ── 6. Copy installers to downloads/ ───────────────────────────────────────
    echo "[desktop] Copying installers to downloads/..."
    mkdir -p "$DOWNLOADS_DIR"
    # Copy all installer formats, ignore errors for missing types
    find "$DESKTOP_DIR/dist" -maxdepth 1 \
        \( -name "*.exe" -o -name "*.AppImage" -o -name "*.deb" \) \
        -exec cp -f {} "$DOWNLOADS_DIR/" \; 2>/dev/null || true

    BUILT=$(ls -1 "$DOWNLOADS_DIR" 2>/dev/null | wc -l)
    if [[ $BUILT -eq 0 ]]; then
        echo "[desktop] WARNING: No installer files found in dist/"
    else
        echo "[desktop] $BUILT installer(s) ready in desktop/dist/downloads/:"
        ls -lh "$DOWNLOADS_DIR"
    fi

    # ── 7. Reload nginx to pick up new files ───────────────────────────────────
    if docker ps --format '{{.Names}}' 2>/dev/null | grep -q "docuai_nginx"; then
        echo "[desktop] Reloading nginx..."
        docker compose -f "$(dirname "$0")/docker-compose.yml" exec nginx nginx -s reload 2>/dev/null || \
        docker compose -f "$(dirname "$0")/docker-compose.yml" restart nginx || true
    fi

    echo "[desktop] ✓ Desktop build complete."
}

# ── Ollama install + model pulls ──────────────────────────────────────────────
setup_ollama() {
    echo "──────────────────────────────────────────────────────────────────────"
    echo "Setting up Ollama"
    echo "──────────────────────────────────────────────────────────────────────"

    # ── 1. Install Ollama if missing ───────────────────────────────────────────
    if ! command -v ollama &>/dev/null; then
        echo "[ollama] Installing Ollama..."
        curl -fsSL https://ollama.com/install.sh | sh || { echo "[ollama] ERROR: install failed"; exit 1; }
        echo "[ollama] Ollama $(ollama --version) installed."
    else
        echo "[ollama] Ollama $(ollama --version) found."
    fi

    # ── 2. Ensure Ollama service is running ────────────────────────────────────
    if ! ollama list &>/dev/null; then
        echo "[ollama] Starting Ollama service..."
        ollama serve &>/dev/null &
        sleep 3
    fi

    # ── Helper: pull a model only if not already present ──────────────────────
    pull_model() {
        local model="$1"
        local label="${2:-$model}"
        if ollama list 2>/dev/null | grep -q "^${model}"; then
            echo "[ollama] $label already present, skipping."
        else
            echo "[ollama] Pulling $label..."
            ollama pull "$model" || echo "[ollama] WARNING: failed to pull $label (non-fatal)"
        fi
    }

    # ── 3. Required models ─────────────────────────────────────────────────────
    echo "[ollama] Pulling required models..."
    pull_model "llama3.2"         "llama3.2 (default chat model ~2 GB)"
    pull_model "nomic-embed-text" "nomic-embed-text (RAG embeddings ~300 MB)"

    # ── 4. Optional models ─────────────────────────────────────────────────────
    echo "[ollama] Pulling optional models (failures are non-fatal)..."
    pull_model "mistral"          "mistral"
    pull_model "deepseek-r1:7b"   "deepseek-r1:7b"
    pull_model "qwen2.5:7b"       "qwen2.5:7b"
    pull_model "qwen2.5vl:7b"     "qwen2.5vl:7b (vision)"

    echo "[ollama] ✓ Ollama setup complete."
    echo "  Installed models:"
    ollama list 2>/dev/null || true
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
    --desktop)
        build_desktop
        ;;
    --ollama)
        setup_ollama
        ;;
    --all)
        build_base
        build_services
        build_ocr_services
        build_pdf_services
        build_desktop
        setup_ollama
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
