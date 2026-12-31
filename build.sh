#!/bin/bash
# ─────────────────────────────────────────────────────────────────────────────
# build.sh — always use this instead of "docker compose build"
#
# Usage:
#   bash build.sh              → build backend + worker + frontend (normal)
#   bash build.sh --base       → build GPU base image only (run once / on ML changes)
#   bash build.sh --all        → choose storage location, then build everything
#   bash build.sh --ocr        → build image-OCR microservices (easyocr, tesseract, surya, doctr)
#   bash build.sh --pdf        → build PDF-extraction microservices (mineru, docling, pandoc)
#   bash build.sh --services   → build all OCR microservices (--ocr + --pdf)
#   bash build.sh --desktop    → build Electron desktop app (Windows .exe + Linux .AppImage/.deb)
#   bash build.sh --ollama     → install Ollama + pull required and optional models
#   bash build.sh --llamacpp   → (optional) install llama.cpp natively with CUDA; default mode is Docker CPU (--profile llamacpp)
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

# BuildKit layer caching is handled automatically by the daemon's internal
# cache (stored in its data-root on the user's chosen drive).
# Pip/apt caching is handled by --mount=type=cache in the Dockerfiles.
# No external cache directory is needed.

# ── env-var helper (write / update a KEY=VALUE in .env) ─────────────────────
_set_env_var() {
    local key="$1" val="$2" file="${SCRIPT_DIR}/.env"
    if [[ -f "$file" ]] && grep -q "^${key}=" "$file"; then
        sed -i "s|^${key}=.*|${key}=${val}|" "$file"
    else
        echo "${key}=${val}" >> "$file"
    fi
}

# ── GPU / CPU mode selection ───────────────────────────────────────────────────
# Called after check_requirements() sets GPU_AVAILABLE.
#  • If GPU hardware is present and no preference is saved → ask the user.
#  • If a preference is saved in .env (DOCUAI_GPU_MODE) → honour it silently.
#  • If no GPU hardware → stay CPU, no prompt.
select_gpu_mode() {
    # Honour saved preference when available.
    local saved
    saved=$(grep '^DOCUAI_GPU_MODE=' "${SCRIPT_DIR}/.env" 2>/dev/null | cut -d'=' -f2- || true)
    if [[ -n "$saved" ]]; then
        if [[ "$saved" == "0" ]]; then
            GPU_AVAILABLE=0
            echo "  [INFO] Using saved mode: CPU  (edit .env DOCUAI_GPU_MODE to change)"
        elif [[ "$saved" == "1" && $GPU_AVAILABLE -eq 1 ]]; then
            echo "  [INFO] Using saved mode: GPU"
        elif [[ "$saved" == "1" && $GPU_AVAILABLE -eq 0 ]]; then
            echo "  [WARN] Saved preference is GPU but no GPU detected — falling back to CPU."
            GPU_AVAILABLE=0
        fi
        return
    fi

    # No saved preference. Only ask when GPU hardware is actually present.
    if [[ $GPU_AVAILABLE -eq 0 ]]; then
        # No GPU — silently stay in CPU mode.
        _set_env_var "DOCUAI_GPU_MODE" "0"
        return
    fi

    echo ""
    echo "┌──────────────────────────────────────────────────────────────────────┐"
    echo "│  NVIDIA GPU detected. Choose build mode:                             │"
    echo "│                                                                      │"
    echo "│  [1]  GPU mode  — CUDA-accelerated OCR & ML  (recommended)          │"
    echo "│  [2]  CPU mode  — Works on any machine; OCR & ML tasks are slower   │"
    echo "│                                                                      │"
    echo "│  Your choice is saved and used for all future ./build.sh runs.      │"
    echo "└──────────────────────────────────────────────────────────────────────┘"
    echo ""
    read -rp "  Your choice [1=GPU / 2=CPU, Enter = GPU]: " _gsel
    echo ""
    case "${_gsel:-1}" in
        2)
            GPU_AVAILABLE=0
            _set_env_var "DOCUAI_GPU_MODE" "0"
            echo "  [OK] CPU mode selected and saved."
            ;;
        *)
            _set_env_var "DOCUAI_GPU_MODE" "1"
            echo "  [OK] GPU mode selected and saved."
            ;;
    esac
}

# Set by check_requirements(); all build functions read this flag.
GPU_AVAILABLE=0

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
_DOCUAI_SOCK="/var/run/docuai-docker.sock"

# ── Storage location selector (used by --all) ─────────────────────────────────
#
# Presents all writable mount points so the user can choose where Docker stores
# images, BuildKit cache, and volumes before a full build.  If the user just
# presses Enter the current Docker data-root is kept unchanged.
# ─────────────────────────────────────────────────────────────────────────────

_docker_data_root() {
    docker info 2>/dev/null | awk -F': ' '/Docker Root Dir/{print $2}'
}

_list_mounts() {
    # Print lines of: mountpoint  free_GB  total_GB
    # Only real block-device filesystems large enough to hold Docker images.
    local skip_fs="tmpfs|devtmpfs|squashfs|overlay|proc|sysfs|cgroupfs|udev|devpts|fuse|nfs|iso9660"
    df -BG --output=target,fstype,avail,size 2>/dev/null \
        | tail -n +2 \
        | while read -r mount fstype avail total; do
            [[ "$fstype" =~ ^($skip_fs) ]] && continue
            [[ "$mount" == none ]]         && continue
            [[ "$mount" =~ ^/snap/ ]]      && continue
            local avail_n total_n
            avail_n=${avail//G/}
            total_n=${total//G/}
            # skip mounts smaller than 5 GB total (read-only / pseudo mounts)
            [[ -n "$total_n" && "$total_n" -lt 5 ]] 2>/dev/null && continue
            printf "%s\t%s\t%s\n" "$mount" "${avail_n:-?}" "${total_n:-?}"
        done
}

generate_storage_override() {
    # Creates docker-compose.storage.yml that binds all DocuAI named volumes to
    # the chosen path.  This file is additive — it does NOT touch daemon.json and
    # does NOT affect any other Docker application on the same host.
    local base="$1"          # e.g. /media/ssd/docuai
    local out="${SCRIPT_DIR}/docker-compose.storage.yml"

    echo ""
    echo "  ► Preparing storage directories under: $base"

    # The volumes that hold persistent data — AI models, database, uploads.
    local vols=(
        postgres_data
        ollama_data
        ollama_embed_data
        pdf_uploads
        llamacpp_models
        svc_models_easyocr
        svc_models_surya
        svc_models_doctr
        svc_models_mineru
        svc_models_docling
        svc_models_vllm
        svc_models_anythingllm
        svc_models_localai
    )

    # Create the target directories (bind-mount volumes must exist on host).
    # Use sudo because the base path may be root-owned (created by the daemon setup).
    for v in "${vols[@]}"; do
        sudo mkdir -p "${base}/${v}" || { echo "  [FAIL] Cannot create ${base}/${v}"; return 1; }
        sudo chmod 777 "${base}/${v}"
    done

    # Write the override file (SCRIPT_DIR is the repo root, always user-writable)
    {
        printf "# Auto-generated by build.sh --all — DocuAI volume storage override\n"
        printf "# Volumes are stored at: %s\n" "$base"
        printf "# Safe to delete — DocuAI will revert to Docker-managed volumes.\n\n"
        printf "services: {}\n\nvolumes:\n"
        for v in "${vols[@]}"; do
            printf "  %s:\n    driver: local\n    driver_opts:\n      type: none\n      o: bind\n      device: %s/%s\n" \
                "$v" "$base" "$v"
        done
    } > "$out"

    # Write the config file that docuai.sh reads to locate the custom daemon
    {
        printf "DOCUAI_STORAGE_BASE=%s\n" "$base"
        printf "DOCUAI_DOCKER_SOCK=%s\n"  "$_DOCUAI_SOCK"
    } > "${SCRIPT_DIR}/.docuai-config"

    echo "  [OK] docker-compose.storage.yml written"
    echo "  [OK] .docuai-config written"
    echo "  [OK] DocuAI data will be stored at: $base"
    echo ""
}

# ── DocuAI dedicated Docker daemon ───────────────────────────────────────────
# Starts a second dockerd process whose data-root is on the user-chosen drive.
# This stores ALL DocuAI Docker images + layers on that drive without touching
# /etc/docker/daemon.json — other applications on the host are unaffected.
#
# The daemon listens on a separate Unix socket (/var/run/docuai-docker.sock).
# After this call, set DOCKER_HOST=unix:///var/run/docuai-docker.sock so every
# subsequent `docker build` / `docker compose build` writes into it.
# ─────────────────────────────────────────────────────────────────────────────

_install_docuai_daemon_service() {
    local base="$1" data_root="$2" cfg="$3" sock="$4" pid="$5"
    local unit="/etc/systemd/system/docuai-docker.service"
    sudo tee "$unit" > /dev/null <<UNIT
[Unit]
Description=DocuAI dedicated Docker daemon (data-root: ${data_root})
Documentation=https://docs.docker.com
After=network.target

[Service]
Type=notify
ExecStart=/usr/bin/dockerd --config-file ${cfg} --host unix://${sock} --pidfile ${pid} --log-level warn
ExecReload=/bin/kill -s HUP \$MAINPID
TimeoutSec=0
RestartSec=5
Restart=on-failure
KillMode=process

[Install]
WantedBy=multi-user.target
UNIT
    sudo systemctl daemon-reload
    sudo systemctl enable docuai-docker 2>/dev/null || true
    sudo systemctl start  docuai-docker 2>/dev/null || true
    echo "  [OK] Systemd service installed: docuai-docker"
    echo "       sudo systemctl status docuai-docker"
}

start_docuai_daemon() {
    local base="$1"
    local data_root="${base}/docker"
    local cfg="${base}/daemon.json"
    local sock="$_DOCUAI_SOCK"
    local pid="/var/run/docuai-dockerd.pid"
    local log="${base}/dockerd.log"

    sudo mkdir -p "$data_root" || { echo "  [FAIL] Cannot create ${data_root}"; return 1; }

    # Build daemon config: data-root + NVIDIA runtime if container toolkit is present
    local nvidia_block=""
    if command -v nvidia-container-runtime &>/dev/null; then
        nvidia_block=',
  "runtimes": {
    "nvidia": { "path": "nvidia-container-runtime", "runtimeArgs": [] }
  }'
    fi
    sudo tee "$cfg" > /dev/null <<EOF
{
  "data-root": "${data_root}"${nvidia_block}
}
EOF

    # Already running and healthy?
    if [[ -S "$sock" ]] && \
       sudo env DOCKER_HOST="unix://${sock}" docker info &>/dev/null 2>&1; then
        echo "  [OK] DocuAI Docker daemon already running"
        echo "       All DocuAI images stored at: ${data_root}"
        return 0
    fi

    sudo rm -f "$sock"
    echo "  ► Starting dedicated DocuAI Docker daemon…"
    echo "    data-root : $data_root"
    echo "    socket    : $sock"
    # Run dockerd + redirect entirely under sudo so the log write succeeds even
    # when $log is inside a root-owned directory (e.g. the custom data-root).
    sudo bash -c "dockerd \
        --config-file '$cfg' \
        --host 'unix://$sock' \
        --pidfile '$pid' \
        --log-level warn >> '$log' 2>&1 &"

    local waited=0
    until sudo env DOCKER_HOST="unix://$sock" docker info &>/dev/null 2>&1; do
        (( waited >= 30 )) && {
            echo "  [FAIL] Daemon did not start in 30 s — check: sudo tail $log"
            return 1
        }
        sleep 1; (( waited++ )) || true
    done
    echo "  [OK] DocuAI Docker daemon started"
    echo "       All DocuAI images will be stored at: ${data_root}"

    if command -v systemctl &>/dev/null && systemctl is-system-running --quiet 2>/dev/null; then
        _install_docuai_daemon_service "$base" "$data_root" "$cfg" "$sock" "$pid"
    else
        echo "  [INFO] systemd not active — daemon runs until next reboot."
        echo "         After reboot: run './docuai.sh start' (it will restart the daemon automatically)."
    fi
}

select_storage_location() {
    local current
    current=$(_docker_data_root)
    current=${current:-/var/lib/docker}

    # Build array of mount points from live filesystem list
    local -a mounts avails totals
    while IFS=$'\t' read -r mount avail total; do
        mounts+=("$mount")
        avails+=("$avail")
        totals+=("$total")
    done < <(_list_mounts)

    echo ""
    echo "┌──────────────────────────────────────────────────────────────────────┐"
    echo "│      DocuAI — Storage Location                                        │"
    echo "│                                                                      │"
    echo "│  Choose where DocuAI stores ALL its assets:                         │"
    echo "│    • Docker images (backend, worker, OCR services…)                 │"
    echo "│    • Named volumes (database, uploads, AI models)                   │"
    echo "│                                                                      │"
    echo "│  A dedicated Docker daemon is started on the selected drive.        │"
    echo "│  The main Docker daemon and all other apps are NOT affected.        │"
    echo "│                                                                      │"
    printf "│  Default Docker data-root: %-43s│\n" "$current"
    echo "│                                                                      │"
    echo "│  Available mount points:                                             │"
    echo "│                                                                      │"

    local i
    for i in "${!mounts[@]}"; do
        local marker=""
        [[ "$current" == "${mounts[$i]}/docker" || "$current" == "${mounts[$i]}" ]] && marker=" ◄ current"
        local row
        row=$(printf "[%d]  %-22s  %5s GB free / %5s GB total%s" \
            "$((i+1))" "${mounts[$i]}" "${avails[$i]}" "${totals[$i]}" "$marker")
        printf "│  %-70s│\n" "$row"
    done

    local custom_idx=$(( ${#mounts[@]} + 1 ))
    echo "│                                                                      │"
    printf "│  [%d]  Enter a custom path                                           │\n" "$custom_idx"
    echo "│                                                                      │"
    echo "│  Press Enter (or type nothing) to keep the current location.         │"
    echo "└──────────────────────────────────────────────────────────────────────┘"
    echo ""

    read -rp "  Your choice [1-${custom_idx}, Enter = keep current]: " choice

    # Default → use standard Docker daemon
    if [[ -z "$choice" ]]; then
        echo "  [OK] Using default Docker storage: $current"
        # Clear any previous custom daemon config so docuai.sh uses the default daemon
        local _cleared=0
        [[ -f "${SCRIPT_DIR}/.docuai-config"           ]] && rm -f "${SCRIPT_DIR}/.docuai-config"            && _cleared=1
        [[ -f "${SCRIPT_DIR}/docker-compose.storage.yml" ]] && rm -f "${SCRIPT_DIR}/docker-compose.storage.yml" && _cleared=1
        [[ $_cleared -eq 1 ]] && echo "  [OK] Cleared custom storage config — reverted to default Docker daemon."
        return
    fi

    local selected_path=""

    if [[ "$choice" == "$custom_idx" ]]; then
        read -rp "  Enter full path for DocuAI data: " selected_path
        selected_path="${selected_path//\~/$HOME}"
        selected_path="${selected_path%/}"
    elif [[ "$choice" =~ ^[0-9]+$ ]] && (( choice >= 1 && choice <= ${#mounts[@]} )); then
        local idx=$(( choice - 1 ))
        selected_path="${mounts[$idx]}/docuai-data"
    else
        echo "  [WARN] Invalid choice — using default Docker-managed volumes."
        return
    fi

    if [[ -z "$selected_path" ]]; then
        echo "  [WARN] No path entered — using default Docker-managed volumes."
        return
    fi

    # Check if the override already points here
    local existing_path=""
    if [[ -f "${SCRIPT_DIR}/docker-compose.storage.yml" ]]; then
        existing_path=$(grep "device:" "${SCRIPT_DIR}/docker-compose.storage.yml" \
            | head -1 | awk '{print $2}' | sed 's|/[^/]*$||')
    fi
    if [[ "$existing_path" == "$selected_path" ]]; then
        echo "  [OK] Storage already configured at: $selected_path — no change needed."
        return
    fi

    echo ""
    echo "  Selected: $selected_path"
    read -rp "  Save DocuAI data here? [y/N]: " confirm
    if [[ "${confirm,,}" != "y" ]]; then
        echo "  Using default Docker-managed volumes."
        return
    fi

    generate_storage_override "$selected_path"
    start_docuai_daemon "$selected_path" || \
        echo "  [WARN] Could not start DocuAI Docker daemon — images will use default Docker storage."
}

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
    echo "  Includes: torch 2.6+cu124, system packages"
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

# Build llama-server from source using CUDA. Called when pre-built binaries are
# unavailable for the installed CUDA version or have unresolved library deps.
# Args: BIN_DIR  LLAMA_BIN  NVCC_PATH
_llamacpp_build_from_source() {
    local BIN_DIR="$1" LLAMA_BIN="$2" NVCC_PATH="$3"
    local NVCC_DIR
    NVCC_DIR=$(dirname "$NVCC_PATH")

    echo "[llamacpp] Building from source with CUDA (no OpenVINO)…"

    sudo apt-get install -y --no-install-recommends \
        cmake git build-essential ninja-build libcurl4-openssl-dev 2>/dev/null || {
        echo "[llamacpp] ERROR: failed to install build deps (cmake git build-essential)"
        return 1
    }

    local SRC_DIR
    SRC_DIR=$(mktemp -d)
    # shellcheck disable=SC2064
    trap "sudo rm -rf '$SRC_DIR'" RETURN

    echo "[llamacpp] Cloning llama.cpp (shallow)…"
    git clone --depth=1 https://github.com/ggml-org/llama.cpp "$SRC_DIR" 2>&1 | tail -3 || {
        echo "[llamacpp] ERROR: git clone failed"
        return 1
    }

    export PATH="${NVCC_DIR}:${PATH}"
    export CUDACXX="$NVCC_PATH"

    echo "[llamacpp] Configuring (GGML_CUDA=ON, GGML_OPENVINO=OFF)…"
    cmake -B "$SRC_DIR/build" -S "$SRC_DIR" \
        -DGGML_CUDA=ON \
        -DGGML_OPENVINO=OFF \
        -DLLAMA_CURL=ON \
        -DCMAKE_BUILD_TYPE=Release \
        2>&1 | tail -5 || { echo "[llamacpp] ERROR: cmake configure failed"; return 1; }

    local JOBS
    JOBS=$(nproc 2>/dev/null || echo 4)
    echo "[llamacpp] Building with $JOBS jobs (this takes a few minutes)…"
    cmake --build "$SRC_DIR/build" --config Release -j"$JOBS" \
        --target llama-server 2>&1 | tail -5 || {
        echo "[llamacpp] ERROR: build failed"
        return 1
    }

    local BUILT_BIN
    BUILT_BIN=$(find "$SRC_DIR/build" -type f -name "llama-server" | head -1)
    [[ -z "$BUILT_BIN" ]] && { echo "[llamacpp] ERROR: binary not found after build"; return 1; }

    sudo install -m 755 "$BUILT_BIN" "$LLAMA_BIN"
    echo "[llamacpp] ✓ Built and installed: $LLAMA_BIN"
}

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

    # ── Detect CUDA version + nvcc path ──────────────────────────────────────
    local CUDA_VER="" NVCC_PATH=""
    # Search PATH first, then common non-PATH locations
    NVCC_PATH=$(command -v nvcc 2>/dev/null || \
        find /usr/local/cuda*/bin /usr/cuda*/bin -name nvcc 2>/dev/null | sort -V | tail -1 || true)
    if [[ -n "$NVCC_PATH" ]]; then
        CUDA_VER=$("$NVCC_PATH" --version 2>/dev/null | grep -oP 'release \K[0-9]+\.[0-9]+' || true)
    fi
    if [[ -z "$CUDA_VER" ]] && command -v nvidia-smi &>/dev/null; then
        CUDA_VER=$(nvidia-smi 2>/dev/null | grep -oP 'CUDA Version: \K[0-9]+\.[0-9]+' || true)
    fi
    local CUDA_MAJ=""
    [[ -n "$CUDA_VER" ]] && CUDA_MAJ="${CUDA_VER%%.*}"

    if [[ -n "$CUDA_VER" ]]; then
        echo "[llamacpp] Detected CUDA $CUDA_VER (nvcc: ${NVCC_PATH:-not found})"
    else
        echo "[llamacpp] CUDA not detected — will install CPU build."
        echo "           For GPU: install NVIDIA WSL2 drivers: https://docs.nvidia.com/cuda/wsl-user-guide/"
    fi

    # Pre-built llama.cpp CUDA releases only exist for CUDA ≤ 12.
    # CUDA 13+ (or any version where the binary fails ldd) → build from source.
    local USE_SOURCE=0
    if [[ -n "$CUDA_MAJ" && "$CUDA_MAJ" -ge 13 && -n "$NVCC_PATH" ]]; then
        echo "[llamacpp] CUDA $CUDA_VER — no pre-built release for this version; will build from source."
        USE_SOURCE=1
    fi

    # ── Fetch latest release tag (needed for version check even with source build) ─
    echo "[llamacpp] Fetching latest llama.cpp release info from GitHub…"
    local RELEASE_JSON
    RELEASE_JSON=$(curl -fsSL https://api.github.com/repos/ggml-org/llama.cpp/releases/latest)
    local LATEST
    LATEST=$(echo "$RELEASE_JSON" | grep '"tag_name"' | head -1 | cut -d'"' -f4)
    [[ -z "$LATEST" ]] && { echo "[llamacpp] ERROR: could not fetch release info"; return 1; }
    echo "[llamacpp] Latest release: $LATEST"

    # ── Pre-built download (CUDA ≤ 12 only) ─────────────────────────────────
    if [[ $USE_SOURCE -eq 0 ]]; then

        # Skip if already at this version and binary runs cleanly
        local _need_download=1
        if [[ -x "$LLAMA_BIN" ]]; then
            local cur_build
            cur_build=$("$LLAMA_BIN" --version 2>&1 | grep -oP 'version: \K[0-9]+' || echo "0")
            if [[ "$cur_build" == "${LATEST#b}" ]]; then
                echo "[llamacpp] Already at $LATEST — skipping download."
                echo "[llamacpp] To force reinstall: sudo rm $LLAMA_BIN && bash build.sh --llamacpp"
                _need_download=0
            else
                echo "[llamacpp] Upgrading $("$LLAMA_BIN" --version 2>&1 | grep '^version:' | head -1) → $LATEST"
            fi
        fi

        if [[ $_need_download -eq 1 ]]; then
            local ALL_URLS
            ALL_URLS=$(echo "$RELEASE_JSON" | grep '"browser_download_url"' | cut -d'"' -f4)

            if [[ -z "$ALL_URLS" ]]; then
                echo "[llamacpp] ERROR: GitHub API returned no assets (possible rate limit)"
                echo "           https://github.com/ggml-org/llama.cpp/releases/tag/${LATEST}"
                return 1
            fi

            local LINUX_URLS HOST_ARCH ARCH_URLS
            LINUX_URLS=$(echo "$ALL_URLS" | grep -iE "linux|ubuntu")
            HOST_ARCH=$(uname -m)
            if [[ "$HOST_ARCH" == "x86_64" ]]; then
                ARCH_URLS=$(echo "$LINUX_URLS" | grep -iE "x64|x86_64|amd64" | grep -ivE "aarch64|arm64|arm")
                [[ -z "$ARCH_URLS" ]] && ARCH_URLS=$(echo "$LINUX_URLS" | grep -ivE "aarch64|arm64|arm")
            elif [[ "$HOST_ARCH" == "aarch64" || "$HOST_ARCH" == "arm64" ]]; then
                ARCH_URLS=$(echo "$LINUX_URLS" | grep -iE "aarch64|arm64")
            else
                ARCH_URLS="$LINUX_URLS"
            fi
            echo "[llamacpp] Host arch: $HOST_ARCH — matched $(echo "$ARCH_URLS" | grep -c '^') candidate asset(s)"

            local DL_URL=""
            if [[ -n "$CUDA_VER" ]]; then
                DL_URL=$(echo "$ARCH_URLS" | grep -iE "cuda-cu${CUDA_MAJ}" | grep -iE "\.tar\.gz$" | head -1)
                [[ -z "$DL_URL" ]] && \
                    DL_URL=$(echo "$ARCH_URLS" | grep -iE "cuda-?${CUDA_MAJ}" | grep -iE "\.tar\.gz$" | head -1)
                [[ -z "$DL_URL" ]] && \
                    DL_URL=$(echo "$ARCH_URLS" | grep -i "cuda" | grep -iE "\.tar\.gz$" | head -1)
            fi
            [[ -z "$DL_URL" ]] && \
                DL_URL=$(echo "$ARCH_URLS" | grep -iv "cuda" | grep -iE "\.(zip|tar\.gz)$" | head -1)

            if [[ -z "$DL_URL" ]]; then
                echo "[llamacpp] ERROR: no suitable Linux/Ubuntu binary found in release $LATEST"
                echo "           All available assets:"
                echo "$ALL_URLS" | sed 's/^/             /'
                return 1
            fi

            local TMPDIR EXTRACT_DIR
            TMPDIR=$(mktemp -d)
            trap 'rm -rf "$TMPDIR"' RETURN
            EXTRACT_DIR="${TMPDIR}/extract"
            mkdir -p "$EXTRACT_DIR"

            echo "[llamacpp] Downloading: $(basename "$DL_URL")"
            if [[ "$DL_URL" == *.zip ]]; then
                curl -fsSL -o "${TMPDIR}/llamacpp.zip" "$DL_URL"
                sudo apt-get install -y --no-install-recommends unzip -q 2>/dev/null || true
                unzip -qo "${TMPDIR}/llamacpp.zip" -d "$EXTRACT_DIR"
            else
                curl -fsSL -o "${TMPDIR}/llamacpp.tar.gz" "$DL_URL"
                tar -xzf "${TMPDIR}/llamacpp.tar.gz" -C "$EXTRACT_DIR" 2>/dev/null
            fi

            local BINARY
            BINARY=$(find "$EXTRACT_DIR" -type f -name "llama-server" | head -1)
            [[ -z "$BINARY" ]] && BINARY=$(find "$EXTRACT_DIR" -type f -name "server" | head -1)
            [[ -z "$BINARY" ]] && { echo "[llamacpp] ERROR: llama-server binary not found in archive"; return 1; }

            sudo install -m 755 "$BINARY" "$LLAMA_BIN"
            find "$EXTRACT_DIR" -name "*.so*" -exec sudo install -m 644 {} "$BIN_DIR/" \; 2>/dev/null || true
            sudo ldconfig "$BIN_DIR" 2>/dev/null || true
            echo "[llamacpp] ✓ Installed: $LLAMA_BIN"
        fi

        # Check for unresolved shared libs after pre-built install.
        # If nvcc is available, a source build (GGML_OPENVINO=OFF) is cleaner than
        # chasing individual runtime deps.
        local _missing
        _missing=$(LD_LIBRARY_PATH="$BIN_DIR" ldd "$LLAMA_BIN" 2>/dev/null | grep "not found" || true)
        if [[ -n "$_missing" ]]; then
            if [[ -n "$NVCC_PATH" ]]; then
                echo "[llamacpp] Pre-built binary has unresolved libs — switching to source build:"
                echo "$_missing" | sed 's/^/           /'
                USE_SOURCE=1
                sudo rm -f "$LLAMA_BIN"
            else
                # No nvcc: try to resolve OpenVINO/TBB via pip as last resort
                echo "[llamacpp] Unresolved libs (no nvcc for source build) — trying pip openvino…"
                local _pip_cmd=""
                command -v pip3 &>/dev/null && _pip_cmd="pip3"
                command -v pip  &>/dev/null && [[ -z "$_pip_cmd" ]] && _pip_cmd="pip"
                if [[ -n "$_pip_cmd" ]] && "$_pip_cmd" install --quiet openvino 2>/dev/null; then
                    local OV_LIBS
                    OV_LIBS=$(python3 -c \
                        "import openvino, os; print(os.path.join(os.path.dirname(openvino.__file__), 'libs'))" \
                        2>/dev/null || true)
                    [[ -z "$OV_LIBS" || ! -d "$OV_LIBS" ]] && \
                        OV_LIBS=$(find /usr /home "$HOME" -maxdepth 8 \
                            -name "libopenvino.so*" -not -type d 2>/dev/null | \
                            head -1 | xargs dirname 2>/dev/null || true)
                    if [[ -n "$OV_LIBS" && -d "$OV_LIBS" ]]; then
                        sudo find "$OV_LIBS" -maxdepth 1 -name "*.so*" \
                            -exec sudo cp -P {} "$BIN_DIR/" \; 2>/dev/null || true
                        sudo ldconfig "$BIN_DIR" 2>/dev/null || true
                        echo "[llamacpp] ✓ OpenVINO/TBB runtime copied to $BIN_DIR"
                    fi
                fi
            fi
        fi
    fi

    # ── Source build (CUDA ≥ 13, or pre-built had unresolved libs) ──────────
    if [[ $USE_SOURCE -eq 1 ]]; then
        if [[ -z "$NVCC_PATH" ]]; then
            echo "[llamacpp] ERROR: source build required but nvcc not found"
            return 1
        fi
        _llamacpp_build_from_source "$BIN_DIR" "$LLAMA_BIN" "$NVCC_PATH" || return 1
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
    # Native install overrides LLAMACPP_HOST to host.docker.internal so Docker
    # containers can reach the native server.  LLAMACPP_MODELS_HOST_PATH is no
    # longer used (models live in the llamacpp_models Docker volume for Docker mode).
    local ENV_FILE="${SCRIPT_DIR}/.env"
    if [[ -f "$ENV_FILE" ]]; then
        if grep -q "^LLAMACPP_HOST=" "$ENV_FILE"; then
            sed -i "s|^LLAMACPP_HOST=.*|LLAMACPP_HOST=http://host.docker.internal:${PORT}|" "$ENV_FILE"
        else
            echo "LLAMACPP_HOST=http://host.docker.internal:${PORT}" >> "$ENV_FILE"
        fi
        echo "[llamacpp] ✓ .env updated (LLAMACPP_HOST=http://host.docker.internal:${PORT})"
        echo "[llamacpp]   Restart DocuAI containers to pick up the new host: ./docuai.sh restart"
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
select_gpu_mode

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
        select_storage_location
        # If the DocuAI Docker daemon is running, route ALL subsequent image builds
        # into it so images land on the selected drive (not the default data-root).
        if [[ -S "$_DOCUAI_SOCK" ]] && \
           sudo env DOCKER_HOST="unix://${_DOCUAI_SOCK}" docker info &>/dev/null 2>&1; then
            export DOCKER_HOST="unix://${_DOCUAI_SOCK}"
            echo ""
            echo "  [OK] All DocuAI images will be built into the dedicated daemon"
            echo "       DOCKER_HOST=${DOCKER_HOST}"
            echo ""
        fi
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
        # Note: llamacpp runs as Docker CPU container (docker compose --profile llamacpp up -d).
        # Native CUDA install is optional — run: bash build.sh --llamacpp
        ;;
    "")
        # Ask which drive/location to use for Docker image storage, then build.
        # Pressing Enter at the prompt keeps the current/default selection.
        select_storage_location
        if [[ -S "$_DOCUAI_SOCK" ]] &&            sudo env DOCKER_HOST="unix://${_DOCUAI_SOCK}" docker info &>/dev/null 2>&1; then
            export DOCKER_HOST="unix://${_DOCUAI_SOCK}"
            echo ""
            echo "  [OK] Building into dedicated DocuAI daemon"
            echo "       DOCKER_HOST=${DOCKER_HOST}"
            echo ""
        fi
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
