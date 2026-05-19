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
#   bash build.sh --llamacpp   → install llama.cpp server natively with CUDA (host, not Docker)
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

# ── Ollama setup ──────────────────────────────────────────────────────────────
# Priority:
#   1. Host Ollama installed + daemon running → use it, pull required models.
#   2. Host Ollama installed but daemon stopped → start it, pull models.
#   3. No host Ollama → use Docker svc-ollama; models are pulled automatically
#      by docuai.sh on first start. No host installation is performed.
setup_ollama() {
    echo "──────────────────────────────────────────────────────────────────────"
    echo "Setting up Ollama"
    echo "──────────────────────────────────────────────────────────────────────"

    local OLLAMA_BIN
    OLLAMA_BIN="$(which ollama 2>/dev/null || true)"

    # ── Helper: pull a model if not already present ───────────────────────────
    pull_model() {
        local model="$1" label="${2:-$1}"
        if "$OLLAMA_BIN" list 2>/dev/null | grep -q "^${model}"; then
            echo "[ollama] $label already present — skipping."
        else
            echo "[ollama] Pulling $label…"
            "$OLLAMA_BIN" pull "$model" || echo "[ollama] WARNING: failed to pull $label (non-fatal)"
        fi
    }

    if [[ -n "$OLLAMA_BIN" ]]; then
        # ── Host Ollama binary found ──────────────────────────────────────────
        echo "[ollama] Host Ollama found at $OLLAMA_BIN ($("$OLLAMA_BIN" --version 2>/dev/null))"
        echo "[ollama] Host Ollama detected — Docker svc-ollama will NOT be started by docuai.sh."

        # Ensure daemon is running
        if ! "$OLLAMA_BIN" list &>/dev/null 2>&1; then
            echo "[ollama] Daemon not responding — starting ollama serve…"
            "$OLLAMA_BIN" serve &>/dev/null 2>&1 &
            local waited=0
            until "$OLLAMA_BIN" list &>/dev/null 2>&1; do
                [[ $waited -ge 30 ]] && { echo "[ollama] WARNING: daemon did not respond in 30 s — model pulls may fail."; break; }
                sleep 2; waited=$(( waited + 2 ))
            done
            [[ $waited -lt 30 ]] && echo "[ollama] Daemon ready."
        else
            echo "[ollama] Daemon already running."
        fi

        # Pull required models
        echo "[ollama] Pulling required models…"
        pull_model "llama3.2"         "llama3.2 (default chat model ~2 GB)"
        pull_model "nomic-embed-text" "nomic-embed-text (RAG embeddings ~300 MB)"

        echo "[ollama] ✓ Host Ollama setup complete."
        echo "  Installed models:"
        "$OLLAMA_BIN" list 2>/dev/null || true

    else
        # ── No host Ollama — Docker svc-ollama will be used ───────────────────
        echo "[ollama] Host Ollama not found."
        echo "[ollama] DocuAI will use the Docker svc-ollama container (profile: ollama)."
        echo "[ollama] Models are pulled automatically by './docuai.sh start' on first run."
        echo "[ollama] ✓ No action needed — run './docuai.sh start' to launch the stack."
        echo ""
        echo "  To install host Ollama instead (optional):"
        echo "    curl -fsSL https://ollama.com/install.sh | sh"
        echo "    bash build.sh --ollama   # re-run to pull required models"
    fi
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

# ── llama.cpp native install ──────────────────────────────────────────────────
# Installs llama-server binary with CUDA support directly on the host (not Docker).
# The server is then started/stopped by docuai.sh (native-first, Docker fallback).
#
# Model directory: /opt/llamacpp/models  (bind-mounted into DocuAI containers via
#   LLAMACPP_MODELS_HOST_PATH in .env so Admin → Models download goes to same path)
# Start script:    /opt/llamacpp/bin/llamacpp-start.sh
# Systemd service: llamacpp  (if systemd is active in WSL2 or on Linux)
# ─────────────────────────────────────────────────────────────────────────────
setup_llamacpp() {
    # All DocuAI llama.cpp files live under /opt/llamacpp — isolated from any
    # system or Homebrew installation so they never interfere with each other.
    local BASE_INSTALL="/opt/llamacpp"
    local BIN_DIR="${BASE_INSTALL}/bin"
    local MODEL_DIR="${BASE_INSTALL}/models"
    local LLAMA_BIN="${BIN_DIR}/llama-server"
    local START_SCRIPT="${BIN_DIR}/llamacpp-start.sh"
    local SERVICE_FILE="/etc/systemd/system/llamacpp.service"
    local PORT=8081
    local NGL="${LLAMACPP_NGL:-99}"
    local SCRIPT_DIR
    SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"

    echo "──────────────────────────────────────────────────────────────────────"
    echo "Setting up llama.cpp (CUDA, isolated install at ${BASE_INSTALL})"
    echo "──────────────────────────────────────────────────────────────────────"

    sudo mkdir -p "$BIN_DIR" "$MODEL_DIR"
    sudo chmod 755 "$BIN_DIR"
    sudo chmod 777 "$MODEL_DIR"

    # ── Detect CUDA version ───────────────────────────────────────────────────
    local CUDA_VER=""
    if command -v nvcc &>/dev/null; then
        CUDA_VER=$(nvcc --version 2>/dev/null | grep -oP 'release \K[0-9]+\.[0-9]+' || true)
    fi
    if [[ -z "$CUDA_VER" ]] && command -v nvidia-smi &>/dev/null; then
        CUDA_VER=$(nvidia-smi 2>/dev/null | grep -oP 'CUDA Version: \K[0-9]+\.[0-9]+' || true)
    fi
    if [[ -n "$CUDA_VER" ]]; then
        echo "[llamacpp] Detected CUDA $CUDA_VER"
    else
        echo "[llamacpp] CUDA not detected — will install CPU build."
        echo "           For GPU: install NVIDIA WSL2 drivers: https://docs.nvidia.com/cuda/wsl-user-guide/"
    fi

    # ── Fetch release asset list from GitHub API ──────────────────────────────
    echo "[llamacpp] Fetching latest llama.cpp release info from GitHub…"
    local RELEASE_JSON
    RELEASE_JSON=$(curl -fsSL https://api.github.com/repos/ggml-org/llama.cpp/releases/latest)
    local LATEST
    LATEST=$(echo "$RELEASE_JSON" | grep '"tag_name"' | head -1 | cut -d'"' -f4)
    [[ -z "$LATEST" ]] && { echo "[llamacpp] ERROR: could not fetch release info"; return 1; }
    echo "[llamacpp] Latest release: $LATEST"

    # Skip if already installed at this version
    if [[ -x "$LLAMA_BIN" ]]; then
        local cur_build
        cur_build=$("$LLAMA_BIN" --version 2>&1 | grep -oP 'version: \K[0-9]+' || echo "0")
        if [[ "$cur_build" == "${LATEST#b}" ]]; then
            echo "[llamacpp] Already at $LATEST — skipping download."
            echo "[llamacpp] To force reinstall: sudo rm $LLAMA_BIN && bash build.sh --llamacpp"
            # still re-create start script / service below in case paths changed
        else
            echo "[llamacpp] Upgrading $(${LLAMA_BIN} --version 2>&1 | grep '^version:' | head -1)  →  $LATEST"
        fi
    fi

    if [[ ! -x "$LLAMA_BIN" ]] || \
       [[ "$("$LLAMA_BIN" --version 2>&1 | grep -oP 'version: \K[0-9]+' || echo 0)" != "${LATEST#b}" ]]; then

        # Get all download URLs from the release (all platforms)
        local ALL_URLS
        ALL_URLS=$(echo "$RELEASE_JSON" | grep '"browser_download_url"' | cut -d'"' -f4)

        if [[ -z "$ALL_URLS" ]]; then
            echo "[llamacpp] ERROR: GitHub API returned no assets (possible rate limit)"
            echo "           Try again in a minute, or download manually:"
            echo "           https://github.com/ggml-org/llama.cpp/releases/tag/${LATEST}"
            return 1
        fi

        # Filter to Linux/Ubuntu assets only
        local LINUX_URLS
        LINUX_URLS=$(echo "$ALL_URLS" | grep -iE "linux|ubuntu")

        # Filter by host architecture to avoid downloading ARM on x86_64 or vice versa
        local HOST_ARCH
        HOST_ARCH=$(uname -m)
        local ARCH_URLS
        if [[ "$HOST_ARCH" == "x86_64" ]]; then
            # Match x64 / x86_64 / amd64 — exclude aarch64 / arm64 / arm
            ARCH_URLS=$(echo "$LINUX_URLS" | grep -iE "x64|x86_64|amd64" | grep -ivE "aarch64|arm64|arm")
            [[ -z "$ARCH_URLS" ]] && ARCH_URLS=$(echo "$LINUX_URLS" | grep -ivE "aarch64|arm64|arm")
        elif [[ "$HOST_ARCH" == "aarch64" || "$HOST_ARCH" == "arm64" ]]; then
            ARCH_URLS=$(echo "$LINUX_URLS" | grep -iE "aarch64|arm64")
        else
            ARCH_URLS="$LINUX_URLS"
        fi
        echo "[llamacpp] Host arch: $HOST_ARCH — matched $(echo "$ARCH_URLS" | grep -c '^') candidate asset(s)"

        local TMPDIR
        TMPDIR=$(mktemp -d)
        trap 'rm -rf "$TMPDIR"' RETURN

        local EXTRACT_DIR="${TMPDIR}/extract"
        mkdir -p "$EXTRACT_DIR"
        local DOWNLOADED=0
        local DL_URL=""

        # Pick best CUDA build: match CUDA major version, then any CUDA, then CPU
        if [[ -n "$CUDA_VER" ]]; then
            local CUDA_MAJ="${CUDA_VER%%.*}"
            # cu12.x.x style (e.g. cuda-cu12.2.0)
            DL_URL=$(echo "$ARCH_URLS" | grep -iE "cuda-cu${CUDA_MAJ}" | grep -iE "\.tar\.gz$" | head -1)
            # cuda12 style (e.g. cuda12)
            [[ -z "$DL_URL" ]] && \
                DL_URL=$(echo "$ARCH_URLS" | grep -iE "cuda-?${CUDA_MAJ}" | grep -iE "\.tar\.gz$" | head -1)
            # Any CUDA Linux build
            [[ -z "$DL_URL" ]] && \
                DL_URL=$(echo "$ARCH_URLS" | grep -i "cuda" | grep -iE "\.tar\.gz$" | head -1)
        fi
        # CPU fallback (ubuntu zip or linux tar.gz without cuda)
        if [[ -z "$DL_URL" ]]; then
            DL_URL=$(echo "$ARCH_URLS" | grep -iv "cuda" | grep -iE "\.(zip|tar\.gz)$" | head -1)
        fi

        if [[ -z "$DL_URL" ]]; then
            echo "[llamacpp] ERROR: no suitable Linux/Ubuntu binary found in release $LATEST"
            echo "           All available assets:"
            echo "$ALL_URLS" | sed 's/^/             /'
            return 1
        fi

        echo "[llamacpp] Downloading: $(basename "$DL_URL")"

        if [[ "$DL_URL" == *.zip ]]; then
            curl -fsSL -o "${TMPDIR}/llamacpp.zip" "$DL_URL"
            sudo apt-get install -y --no-install-recommends unzip -q 2>/dev/null || true
            unzip -qo "${TMPDIR}/llamacpp.zip" -d "$EXTRACT_DIR"
            DOWNLOADED=1
        else
            curl -fsSL -o "${TMPDIR}/llamacpp.tar.gz" "$DL_URL"
            tar -xzf "${TMPDIR}/llamacpp.tar.gz" -C "$EXTRACT_DIR" 2>/dev/null
            DOWNLOADED=1
        fi

        [[ $DOWNLOADED -eq 0 ]] && { echo "[llamacpp] ERROR: download failed"; return 1; }

        local BINARY
        BINARY=$(find "$EXTRACT_DIR" -type f -name "llama-server" | head -1)
        [[ -z "$BINARY" ]] && \
            BINARY=$(find "$EXTRACT_DIR" -type f -name "server" | head -1)
        [[ -z "$BINARY" ]] && { echo "[llamacpp] ERROR: llama-server binary not found in archive"; return 1; }

        sudo install -m 755 "$BINARY" "$LLAMA_BIN"
        # Copy bundled shared libs (.so) into the same bin dir
        find "$EXTRACT_DIR" -name "*.so*" -exec sudo install -m 644 {} "$BIN_DIR/" \; 2>/dev/null || true
        # Register bundled libs so the dynamic linker finds them
        sudo ldconfig "$BIN_DIR" 2>/dev/null || true
        echo "[llamacpp] ✓ Installed: $LLAMA_BIN"
    fi

    # llama.cpp CUDA builds hard-link libggml-openvino.so.0 at startup.
    # That plugin needs libopenvino.so.* (system OpenVINO runtime) which is NOT
    # bundled in the release archive.  Install via pip and copy all .so files into
    # $BIN_DIR so llama-server is fully self-contained.
    if ls "$BIN_DIR"/libggml-openvino.so* &>/dev/null 2>&1; then
        if ! ls "$BIN_DIR"/libopenvino.so* &>/dev/null 2>&1 && \
           ! ldconfig -p 2>/dev/null | grep -q "libopenvino\.so"; then
            echo "[llamacpp] OpenVINO runtime not bundled — installing via pip…"
            local _pip_cmd=""
            command -v pip3 &>/dev/null && _pip_cmd="pip3"
            command -v pip  &>/dev/null && [[ -z "$_pip_cmd" ]] && _pip_cmd="pip"
            local _pip_ok=0
            if [[ -n "$_pip_cmd" ]]; then
                "$_pip_cmd" install --quiet openvino 2>/dev/null && _pip_ok=1
            fi
            if [[ $_pip_ok -eq 1 ]]; then
                local OV_LIBS
                OV_LIBS=$(python3 -c \
                    "import openvino, os; print(os.path.join(os.path.dirname(openvino.__file__), 'libs'))" \
                    2>/dev/null || true)
                # Fallback: search common user site-packages paths
                if [[ -z "$OV_LIBS" || ! -d "$OV_LIBS" ]]; then
                    OV_LIBS=$(find /usr /home "$HOME" -maxdepth 8 \
                        -name "libopenvino.so*" -not -type d 2>/dev/null | \
                        head -1 | xargs dirname 2>/dev/null || true)
                fi
                if [[ -n "$OV_LIBS" && -d "$OV_LIBS" ]]; then
                    # cp -P preserves symlinks so libopenvino.so.XXXX → libopenvino.so.X.X.X works
                    sudo find "$OV_LIBS" -maxdepth 1 -name "*.so*" \
                        -exec sudo cp -P {} "$BIN_DIR/" \; 2>/dev/null || true
                    sudo ldconfig "$BIN_DIR" 2>/dev/null || true
                    local _ov_count
                    _ov_count=$(ls "$BIN_DIR"/libopenvino*.so* 2>/dev/null | wc -l)
                    echo "[llamacpp] ✓ OpenVINO runtime: $_ov_count files copied to $BIN_DIR"
                else
                    echo "[llamacpp] WARNING: could not locate OpenVINO libs after pip install"
                    echo "           Manual fix: pip3 install openvino"
                    echo "           Then: sudo find \$(python3 -c 'import openvino,os;print(os.path.join(os.path.dirname(openvino.__file__),\"libs\"))') -maxdepth 1 -name '*.so*' -exec cp -P {} $BIN_DIR/ \\;"
                fi
            else
                echo "[llamacpp] WARNING: pip not found or openvino install failed"
                echo "           Manual fix: pip3 install openvino"
            fi
        else
            echo "[llamacpp] ✓ OpenVINO runtime already present"
        fi
    fi

    # ── Model directory ───────────────────────────────────────────────────────
    sudo mkdir -p "$MODEL_DIR"
    sudo chmod 777 "$MODEL_DIR"
    echo "[llamacpp] ✓ Model directory: $MODEL_DIR"

    # ── Start wrapper script ──────────────────────────────────────────────────
    local _tmp_start
    _tmp_start=$(mktemp)
    cat > "$_tmp_start" <<SCRIPT
#!/bin/bash
# llamacpp-start.sh — auto-find first .gguf model and start llama-server
LLAMA_BIN="${LLAMA_BIN}"
MODEL_DIR="\${LLAMACPP_MODEL_DIR:-${MODEL_DIR}}"
PORT="\${LLAMACPP_PORT:-${PORT}}"
NGL="\${LLAMACPP_NGL:-${NGL}}"
BIN_DIR="${BIN_DIR}"

# Bundled .so files live next to the binary — make the dynamic linker find them
export LD_LIBRARY_PATH="\${BIN_DIR}\${LD_LIBRARY_PATH:+:\$LD_LIBRARY_PATH}"

while true; do
    MODEL=\$(find "\$MODEL_DIR" -name "*.gguf" 2>/dev/null | head -1)
    if [[ -n "\$MODEL" ]]; then
        echo "==> Starting llama-server: \$MODEL (port=\$PORT ngl=\$NGL)"
        exec "\$LLAMA_BIN" \\
            --host 0.0.0.0 \\
            --port "\$PORT" \\
            --model "\$MODEL" \\
            --embedding \\
            -ngl "\$NGL" \\
            -c 8192
    fi
    echo "==> No .gguf model in \$MODEL_DIR — waiting (place model or use Admin → Models)…"
    sleep 15
done
SCRIPT
    sudo mv "$_tmp_start" "$START_SCRIPT"
    sudo chmod +x "$START_SCRIPT"
    echo "[llamacpp] ✓ Start script: $START_SCRIPT"

    # ── .env update ───────────────────────────────────────────────────────────
    local ENV_FILE="${SCRIPT_DIR}/.env"
    if [[ -f "$ENV_FILE" ]]; then
        if grep -q "^LLAMACPP_MODELS_HOST_PATH=" "$ENV_FILE"; then
            sed -i "s|^LLAMACPP_MODELS_HOST_PATH=.*|LLAMACPP_MODELS_HOST_PATH=${MODEL_DIR}|" "$ENV_FILE"
        else
            echo "LLAMACPP_MODELS_HOST_PATH=${MODEL_DIR}" >> "$ENV_FILE"
        fi
        if grep -q "^#\?LLAMACPP_HOST=" "$ENV_FILE"; then
            sed -i "s|^#\?LLAMACPP_HOST=.*|LLAMACPP_HOST=http://host.docker.internal:${PORT}|" "$ENV_FILE"
        fi
        echo "[llamacpp] ✓ .env updated (LLAMACPP_MODELS_HOST_PATH, LLAMACPP_HOST)"
    fi

    # ── Systemd service ───────────────────────────────────────────────────────
    if command -v systemctl &>/dev/null && systemctl is-system-running --quiet 2>/dev/null; then
        local _tmp_svc
        _tmp_svc=$(mktemp)
        cat > "$_tmp_svc" <<SVC
[Unit]
Description=llama.cpp server (native CUDA)
After=network.target

[Service]
Type=simple
Environment="LLAMACPP_MODEL_DIR=${MODEL_DIR}"
Environment="LLAMACPP_NGL=${NGL}"
Environment="LLAMACPP_PORT=${PORT}"
ExecStart=${START_SCRIPT}
Restart=on-failure
RestartSec=5
StandardOutput=journal
StandardError=journal

[Install]
WantedBy=multi-user.target
SVC
        sudo mv "$_tmp_svc" "$SERVICE_FILE"
        sudo systemctl daemon-reload
        sudo systemctl enable llamacpp
        sudo systemctl start llamacpp
        echo "[llamacpp] ✓ Systemd service enabled and started"
        echo "           sudo systemctl status llamacpp"
        echo "           sudo journalctl -u llamacpp -f"
    else
        echo "[llamacpp] systemd not active (typical for WSL2 without [boot] systemd=true)."
        echo "[llamacpp] Start/stop with:  ./docuai.sh start llamacpp"
        echo "           Runs as a background process; log → /tmp/llamacpp.log"
    fi

    echo ""
    echo "──────────────────────────────────────────────────────────────────────"
    echo "[llamacpp] ✓ Setup complete!"
    echo ""
    echo "  Next steps:"
    echo "  1. Install a GGUF model:"
    echo "     DocuAI Admin → Models → llama.cpp  (downloads to ${MODEL_DIR})"
    echo "  2. Start:  ./docuai.sh start llamacpp"
    echo "  3. In Admin → AI Backends → llama.cpp, set Host to:"
    echo "     http://host.docker.internal:${PORT}"
    echo "──────────────────────────────────────────────────────────────────────"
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
    --llamacpp)
        setup_llamacpp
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
        setup_llamacpp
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
