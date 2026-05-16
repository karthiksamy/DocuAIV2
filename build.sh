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

# Set by check_requirements(); all build functions read this flag.
GPU_AVAILABLE=0

# ── System requirements check ────────────────────────────────────────────────
check_requirements() {
    local errors=0
    echo "──────────────────────────────────────────────────────────────────────"
    echo "Checking system requirements..."
    echo "──────────────────────────────────────────────────────────────────────"

    # ── Docker ─────────────────────────────────────────────────────────────────
    if ! command -v docker &>/dev/null; then
        echo "  [FAIL] Docker not found."
        echo "         Install: https://docs.docker.com/get-docker/"
        errors=$((errors + 1))
    else
        echo "  [OK]   Docker: $(docker --version)"
    fi

    # ── Docker Compose v2 ──────────────────────────────────────────────────────
    if ! docker compose version &>/dev/null 2>&1; then
        echo "  [FAIL] Docker Compose v2 not found."
        echo "         Update Docker Desktop or install the Compose plugin."
        errors=$((errors + 1))
    else
        echo "  [OK]   Docker Compose: $(docker compose version 2>/dev/null | head -1)"
    fi

    # ── RAM (minimum 16 GB) ────────────────────────────────────────────────────
    local ram_kb ram_gb
    ram_kb=$(grep MemTotal /proc/meminfo 2>/dev/null | awk '{print $2}')
    if [[ -n "$ram_kb" ]]; then
        ram_gb=$(( ram_kb / 1024 / 1024 ))
        if [[ $ram_gb -lt 16 ]]; then
            echo "  [WARN] RAM: ${ram_gb} GB — minimum 16 GB required; application may be unstable."
        else
            echo "  [OK]   RAM: ${ram_gb} GB"
        fi
    fi

    # ── Disk space (minimum 100 GB free, 1 TB recommended) ────────────────────
    # Docker images alone use ~60-80 GB (GPU base, worker, OCR microservices,
    # BuildKit cache). Ollama models add 2-20 GB. 1 TB gives comfortable room
    # for document uploads and database growth.
    local free_gb
    free_gb=$(df -BG "$(dirname "$0")" 2>/dev/null | awk 'NR==2 {gsub(/G/,""); print $4}')
    if [[ -n "$free_gb" ]]; then
        if [[ $free_gb -lt 100 ]]; then
            echo "  [WARN] Free disk: ${free_gb} GB — minimum 100 GB needed for Docker images + models."
            echo "         1 TB recommended: Docker images ~60-80 GB, Ollama models ~2-20 GB,"
            echo "         plus space for document uploads and database growth."
        else
            echo "  [OK]   Free disk: ${free_gb} GB"
        fi
    fi

    # ── OS / architecture ──────────────────────────────────────────────────────
    local arch
    arch=$(uname -m)
    if [[ "$arch" != "x86_64" ]]; then
        echo "  [WARN] Architecture: $arch — only x86_64 is fully tested."
    else
        echo "  [OK]   Architecture: $arch"
    fi

    # ── GPU detection ──────────────────────────────────────────────────────────
    if command -v nvidia-smi &>/dev/null && nvidia-smi &>/dev/null 2>&1; then
        local gpu_name
        gpu_name=$(nvidia-smi --query-gpu=name --format=csv,noheader 2>/dev/null | head -1)
        # Check NVIDIA Container Toolkit is configured in Docker
        if docker info 2>/dev/null | grep -qi "nvidia"; then
            GPU_AVAILABLE=1
            echo "  [OK]   GPU: ${gpu_name} (NVIDIA Container Toolkit configured)"
        else
            echo "  [WARN] GPU: ${gpu_name} found but NVIDIA Container Toolkit not configured in Docker."
            echo "         To enable GPU: sudo nvidia-ctk runtime configure --runtime=docker"
            echo "                        sudo systemctl restart docker"
            echo "         Proceeding in CPU-only mode."
        fi
    else
        echo "  [INFO] GPU: not detected — building in CPU-only mode."
        echo "         All services will function on CPU; OCR and ML tasks will be slower."
    fi

    echo "──────────────────────────────────────────────────────────────────────"

    if [[ $errors -gt 0 ]]; then
        echo "ERROR: $errors critical requirement(s) not met. Fix the above issues and re-run."
        exit 1
    fi

    if [[ $GPU_AVAILABLE -eq 0 ]]; then
        echo "CPU-only mode active:"
        echo "  - Worker will be built from Dockerfile.worker.cpu (requirements.gpu.txt + CPU torch)"
        echo "  - Use docker-compose.cpu.yml override for 'docker compose' commands:"
        echo "    docker compose -f docker-compose.yml -f docker-compose.cpu.yml up -d"
        echo ""
    fi
}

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
    if [[ $GPU_AVAILABLE -eq 1 ]]; then
        echo "[1/3] Building GPU-enabled backend image (Dockerfile.cpu + USE_GPU=1 → CUDA torch for reranker)..."
        docker build \
            -f backend/Dockerfile.cpu \
            --build-arg USE_GPU=1 \
            -t docuai-backend:latest \
            backend/ || exit 1
    else
        echo "[1/3] Building CPU backend image (Dockerfile.cpu + USE_GPU=0)..."
        docker build \
            -f backend/Dockerfile.cpu \
            --build-arg USE_GPU=0 \
            -t docuai-backend:latest \
            backend/ || exit 1
    fi

    if [[ $GPU_AVAILABLE -eq 1 ]]; then
        echo "[2/3] Building GPU worker image (FROM docuai-worker-base)..."
        # docker compose build would use the external buildx builder which cannot
        # resolve local images. Build directly with docker build instead.
        docker build \
            -f backend/Dockerfile.gpu \
            -t docuai-worker:latest \
            backend/ || exit 1
    else
        echo "[2/3] Building CPU worker image (no GPU — using Dockerfile.worker.cpu)..."
        # Dockerfile.worker.cpu installs requirements.gpu.txt on a plain Python
        # base so the Celery worker has all its ML packages (transformers,
        # sentence-transformers, LlamaIndex, reranker) running on CPU.
        docker build \
            -f backend/Dockerfile.worker.cpu \
            -t docuai-worker:latest \
            backend/ || exit 1
    fi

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
    DESKTOP_DIR="$(cd "$(dirname "$0")/desktop" && pwd)"
    DOWNLOADS_DIR="$DESKTOP_DIR/dist/downloads"

    # Skip if installers already exist — rebuilding takes several minutes and
    # is only needed when desktop source (main.js, renderer/, package.json) changes.
    # To force a rebuild: rm -rf desktop/dist/downloads && bash build.sh --desktop
    local existing
    existing=$(find "$DOWNLOADS_DIR" -maxdepth 1 \( -name "*.exe" -o -name "*.AppImage" -o -name "*.deb" \) 2>/dev/null | wc -l)
    if [[ $existing -gt 0 ]]; then
        echo "[desktop] Installers already built (${existing} file(s) in desktop/dist/downloads/) — skipping."
        echo "          To force rebuild: rm -rf desktop/dist/downloads && bash build.sh --desktop"
        return 0
    fi

    echo "──────────────────────────────────────────────────────────────────────"
    echo "Building DocuAI Desktop Utility (Electron)"
    echo "  Outputs: Windows .exe, Linux .AppImage, Linux .deb"
    echo "──────────────────────────────────────────────────────────────────────"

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

    # ── 1. Locate or install the Ollama binary ────────────────────────────────
    # `which ollama` searches PATH and the known system paths — more reliable
    # than `command -v` when /usr/local/bin is absent from PATH (e.g. sudo).
    local OLLAMA_BIN
    OLLAMA_BIN="$(which ollama 2>/dev/null || true)"

    if [[ -z "$OLLAMA_BIN" ]]; then
        echo "[ollama] Installing Ollama..."
        curl -fsSL https://ollama.com/install.sh | sh || { echo "[ollama] ERROR: install failed"; exit 1; }
        OLLAMA_BIN="$(which ollama 2>/dev/null || echo /usr/local/bin/ollama)"
        echo "[ollama] Ollama $("$OLLAMA_BIN" --version) installed at $OLLAMA_BIN."
    else
        echo "[ollama] Ollama $("$OLLAMA_BIN" --version) found at $OLLAMA_BIN."
    fi

    # ── 2. Ensure Ollama daemon is running and responsive ─────────────────────
    # `ollama list` makes an HTTP call to the daemon and returns locally
    # downloaded models — it is the correct probe for service readiness.
    if ! "$OLLAMA_BIN" list &>/dev/null 2>&1; then
        echo "[ollama] Daemon not responding — starting ollama serve..."
        "$OLLAMA_BIN" serve &>/dev/null 2>&1 &

        # Poll until the daemon responds or timeout
        local waited=0 timeout=30
        until "$OLLAMA_BIN" list &>/dev/null 2>&1; do
            if [[ $waited -ge $timeout ]]; then
                echo "[ollama] WARNING: daemon did not respond within ${timeout}s — model pulls may fail."
                break
            fi
            sleep 2
            waited=$(( waited + 2 ))
        done
        [[ $waited -lt $timeout ]] && echo "[ollama] Daemon ready."
    else
        echo "[ollama] Daemon already running."
    fi

    # ── Helper: pull only if not already downloaded ───────────────────────────
    # `ollama list` queries the daemon for locally stored models — the correct
    # check for whether a model needs to be pulled.
    pull_model() {
        local model="$1"
        local label="${2:-$model}"
        if "$OLLAMA_BIN" list 2>/dev/null | grep -q "^${model}"; then
            echo "[ollama] $label already present, skipping."
        else
            echo "[ollama] Pulling $label..."
            "$OLLAMA_BIN" pull "$model" || echo "[ollama] WARNING: failed to pull $label (non-fatal)"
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

# ── LM Studio installation ───────────────────────────────────────────────────
setup_lmstudio() {
    echo "──────────────────────────────────────────────────────────────────────"
    echo "Setting up LM Studio"
    echo "──────────────────────────────────────────────────────────────────────"
    
    if command -v lms &>/dev/null || [[ -f ~/.lmstudio/bin/lms ]] || [[ -d ~/.cache/lm-studio ]]; then
        echo "[lmstudio] LM Studio is already installed."
    else
        echo "[lmstudio] Installing LM Studio..."
        curl -fsSL https://lmstudio.ai/install.sh | bash
        echo "[lmstudio] ✓ LM Studio setup complete."
    fi
}

# ── Entry point ───────────────────────────────────────────────────────────────
echo "Building with BuildKit (docker driver) enabled..."
check_requirements

case "$1" in
    --base)
        if [[ $GPU_AVAILABLE -eq 0 ]]; then
            echo "Skipping GPU base image — no GPU detected (CPU-only mode)."
        else
            build_base
        fi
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
    --lmstudio)
        setup_lmstudio
        ;;
    --all)
        if [[ $GPU_AVAILABLE -eq 1 ]]; then
            build_base
        else
            echo "Skipping GPU base image — no GPU detected (CPU-only mode)."
        fi
        build_services
        build_ocr_services
        build_pdf_services
        build_desktop
        setup_ollama
        setup_lmstudio
        ;;
    "")
        if [[ $GPU_AVAILABLE -eq 1 ]]; then
            if ! docker image inspect docuai-worker-base:latest &>/dev/null; then
                echo "WARNING: docuai-worker-base not found — building base first..."
                build_base
            fi
        fi
        build_services
        ;;
    *)
        docker compose build "$@"
        ;;
esac

docker image prune -f
