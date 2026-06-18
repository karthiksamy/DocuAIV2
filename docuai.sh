#!/usr/bin/env bash
# ============================================================
#  DocuAI — Management Script
#  Usage:  ./docuai.sh                     (interactive menu)
#          ./docuai.sh start               (start full stack)
#          ./docuai.sh start core          (core only)
#          ./docuai.sh start ocr           (core + OCR services)
#          ./docuai.sh start pdf           (core + PDF services)
#          ./docuai.sh start anythingllm   (AnythingLLM — no GPU needed)
#          ./docuai.sh start vllm          (stop vLLM — frees GPU for Ollama)
#          ./docuai.sh start lmstudio      (LM Studio local server)
#          ./docuai.sh start localai       (LocalAI OpenAI-compatible server)
#          ./docuai.sh start llamacpp      (llama.cpp — native if installed, else Docker)
#          ./docuai.sh start ollama-embed  (dedicated embedding Ollama on port 11435)
#          ./docuai.sh stop
#          ./docuai.sh stop anythingllm
#          ./docuai.sh stop vllm
#          ./docuai.sh stop localai
#          ./docuai.sh stop llamacpp
#          ./docuai.sh stop lmstudio
#          ./docuai.sh restart
#          ./docuai.sh restart anythingllm
#          ./docuai.sh restart vllm
#          ./docuai.sh restart localai
#          ./docuai.sh restart llamacpp
#          ./docuai.sh status
#          ./docuai.sh urls
#          ./docuai.sh logs [service]
#          ./docuai.sh desktop
#          ./docuai.sh build
#          ./docuai.sh pull-embed-models  (pull nomic, granite, bge-m3, jina into Ollama)
#          ./docuai.sh install-llamacpp   (install llama.cpp with CUDA natively on the host)
#          ./docuai.sh configure-storage  (change where DocuAI stores data — default or custom drive)
# ============================================================
set -euo pipefail

# ── Paths ──────────────────────────────────────────────────────────────────────
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DESKTOP_DIR="$SCRIPT_DIR/desktop"

# ── Data directory — all persistent data (postgres, redis, uploads, models) ───
# Default: /DocuAI   Override: set DOCUAI_DATA_DIR in .env
# configure_storage writes DOCUAI_DATA_DIR to .env when a custom path is chosen.
DOCUAI_DATA_DIR=""
if [[ -f "${SCRIPT_DIR}/.env" ]]; then
    DOCUAI_DATA_DIR=$(grep '^DOCUAI_DATA_DIR=' "${SCRIPT_DIR}/.env" 2>/dev/null | cut -d'=' -f2- || true)
fi
export DOCUAI_DATA_DIR="${DOCUAI_DATA_DIR:-/DocuAI}"
_STORAGE_PATH="$DOCUAI_DATA_DIR"

# ── Custom daemon detection ────────────────────────────────────────────────────
# build.sh --all writes .docuai-config with the dedicated daemon socket path.
# When that daemon is running all DocuAI images live on the user-chosen drive;
# we must route every docker command through that socket or images won't be found.
_CUSTOM_SOCK=""
if [[ -f "${SCRIPT_DIR}/.docuai-config" ]]; then
    _CUSTOM_SOCK=$(grep '^DOCUAI_DOCKER_SOCK=' "${SCRIPT_DIR}/.docuai-config" 2>/dev/null | cut -d'=' -f2- || true)
fi

# _DCMD — docker command prefix
# Use the dedicated daemon when available; fall back to the system daemon.
if [[ -n "$_CUSTOM_SOCK" ]] && [[ -S "$_CUSTOM_SOCK" ]] && \
   sudo env DOCKER_HOST="unix://${_CUSTOM_SOCK}" docker info &>/dev/null 2>&1; then
    _DCMD="sudo env DOCKER_HOST=unix://${_CUSTOM_SOCK} docker"
    _DAEMON_LABEL="dedicated (${_CUSTOM_SOCK})"
else
    _DCMD="sudo docker"
    _DAEMON_LABEL="system default"
fi

# ── GPU hardware detection ────────────────────────────────────────────────────
_GPU_HARDWARE=0
if command -v nvidia-smi &>/dev/null && nvidia-smi &>/dev/null 2>&1 \
   && $_DCMD info 2>/dev/null | grep -qi "nvidia"; then
    _GPU_HARDWARE=1
fi

# Apply saved GPU/CPU preference from .env (written by configure_gpu_mode).
# If no preference is saved yet, _ensure_gpu_mode() will prompt on first start.
_GPU_PREF=$(grep '^DOCUAI_GPU_MODE=' "${SCRIPT_DIR}/.env" 2>/dev/null | cut -d'=' -f2- || true)
if [[ "$_GPU_PREF" == "1" && $_GPU_HARDWARE -eq 1 ]]; then
    GPU_MODE=1
elif [[ "$_GPU_PREF" == "0" ]]; then
    GPU_MODE=0
elif [[ $_GPU_HARDWARE -eq 1 ]]; then
    GPU_MODE=1   # GPU available, no saved pref yet — default on; _ensure_gpu_mode prompts
else
    GPU_MODE=0
fi

if [[ $GPU_MODE -eq 1 ]]; then
    _BASE_COMPOSE="$_DCMD compose"
else
    _BASE_COMPOSE="$_DCMD compose -f ${SCRIPT_DIR}/docker-compose.yml -f ${SCRIPT_DIR}/docker-compose.cpu.yml"
fi

# If build.sh --all created a storage override (bind-mount volumes to a custom
# drive), include it so containers actually land on the chosen location.
if [[ -f "${SCRIPT_DIR}/docker-compose.storage.yml" ]]; then
    _BASE_COMPOSE="$_BASE_COMPOSE -f ${SCRIPT_DIR}/docker-compose.storage.yml"
fi

COMPOSE="$_BASE_COMPOSE"

# ── Colors ─────────────────────────────────────────────────────────────────────
R='\033[0;31m'   # red
G='\033[0;32m'   # green
Y='\033[1;33m'   # yellow
B='\033[0;34m'   # blue
C='\033[0;36m'   # cyan
M='\033[0;35m'   # magenta
W='\033[1;37m'   # white bold
D='\033[2m'      # dim
N='\033[0m'      # reset
TICK="${G}✔${N}"
CROSS="${R}✖${N}"
ARROW="${C}▶${N}"
DOT="${Y}●${N}"

# ── Header ─────────────────────────────────────────────────────────────────────
header() {
  clear
  echo -e "${C}"
  echo "  ╔══════════════════════════════════════════╗"
  echo "  ║          DocuAI  —  Manager              ║"
  echo "  ╚══════════════════════════════════════════╝${N}"
  if [[ $GPU_MODE -eq 1 ]]; then
    echo -e "  ${G}GPU mode${N}  — CUDA-accelerated OCR & ML active"
  else
    echo -e "  ${Y}CPU mode${N}  — all services run on CPU  ${D}(use option 18 to switch if GPU is available)${N}"
  fi
  echo -e "  ${D}Data      — ${C}${_STORAGE_PATH}${N}${D}  (postgres · redis · uploads · models)${N}"
  echo -e "  ${D}Daemon    — ${C}${_DAEMON_LABEL}${N}"
  echo ""
}

# ── Spinner ────────────────────────────────────────────────────────────────────
_spin_pid=""
spin_start() {
  local msg="$1"
  printf "  ${C}⠋${N} %s" "$msg"
  (
    local frames=('⠋' '⠙' '⠹' '⠸' '⠼' '⠴' '⠦' '⠧' '⠇' '⠏')
    local i=0
    while true; do
      printf "\r  ${C}%s${N} %s" "${frames[$((i % 10))]}" "$msg"
      sleep 0.1
      (( i++ )) || true
    done
  ) &
  _spin_pid=$!
}
spin_ok()   { kill "$_spin_pid" 2>/dev/null; wait "$_spin_pid" 2>/dev/null; printf "\r  ${TICK} %s\n" "$1"; }
spin_fail() { kill "$_spin_pid" 2>/dev/null; wait "$_spin_pid" 2>/dev/null; printf "\r  ${CROSS} %s\n" "$1"; }

# ── Data directory setup ───────────────────────────────────────────────────────
# Creates all subdirectories needed under $DOCUAI_DATA_DIR (default: /DocuAI).
_setup_data_dirs() {
  local base="$DOCUAI_DATA_DIR"
  local dirs=(
    postgres redis uploads huggingface models
    ollama ollama_embed llamacpp
    easyocr surya doctr mineru docling
    vllm anythingllm localai
  )
  # Create the root dir with open permissions so Docker bind mounts work.
  # mkdir -p -m only sets mode on *newly created* directories — existing dirs
  # (including postgres data) are left untouched, which is critical: postgres
  # refuses to start if its data dir has world-writable permissions (>750).
  sudo mkdir -p -m 777 "$base"
  local d
  for d in "${dirs[@]}"; do
    sudo mkdir -p -m 777 "${base}/${d}"
  done
  # Do NOT chmod -R here — that would corrupt postgres data dir permissions.
}

# ── Legacy data migration ──────────────────────────────────────────────────────
# If an old ./data/ folder exists inside the project dir and the new location
# has no postgres data yet, move everything across automatically.
_migrate_legacy_data() {
  local old="${SCRIPT_DIR}/data"
  local new="$DOCUAI_DATA_DIR"
  local sentinel="${new}/.migrated_from_legacy"

  # One-time only — sentinel written at end of a successful migration
  [[ -f "$sentinel" ]]   && return 0
  # Nothing to migrate
  [[ ! -d "$old" ]]      && return 0
  # Destination already has data (previous run used old code without sentinel) — backfill it
  if [[ -d "${new}/postgres" && -n "$(ls -A "${new}/postgres" 2>/dev/null)" ]]; then
    sudo touch "$sentinel"
    return 0
  fi

  echo -e "  ${Y}►${N}  Existing data found at ${C}${old}${N} — migrating to ${C}${new}${N}…"
  sudo mkdir -p -m 777 "$new"
  sudo cp -a "${old}/." "${new}/"
  # Do NOT chmod -R — cp -a preserves original permissions; postgres data must stay ≤750.
  # Write sentinel so this block never runs again
  sudo touch "$sentinel"
  echo -e "  ${TICK} Migration complete."
  echo -e "  ${D}  Original data kept at ${old} as backup.${N}"
  echo -e "  ${D}  Remove when confirmed safe:  sudo rm -rf ${old}${N}"
}

# ── Docker daemon guard ────────────────────────────────────────────────────────
check_docker_storage() {
  if ! docker info &>/dev/null 2>&1; then
    echo -e "  ${R}✖${N}  Docker daemon is not running."
    echo -e "  ${D}  Start it:  sudo systemctl start docker${N}"
    return 1
  fi

  if [[ ! -d "$_STORAGE_PATH" ]]; then
    echo -e "  ${R}✖${N}  DocuAI data path not found: ${_STORAGE_PATH}"
    echo -e "  ${D}  Run:  ./docuai.sh configure-storage${N}"
    return 1
  fi

  local free_gb
  free_gb=$(df -BG "$_STORAGE_PATH" 2>/dev/null | awk 'NR==2 {gsub(/G/,""); print $4}')
  if [[ -n "$free_gb" ]] && (( free_gb < 10 )); then
    echo -e "  ${Y}⚠${N}  Low disk space on DocuAI storage (${_STORAGE_PATH}): ${free_gb} GB free."
  fi

  return 0
}

# ── Ollama mode detection ──────────────────────────────────────────────────────
# Returns "host"   — Ollama HTTP API reachable on localhost:11434 (native install
#                    or Windows Ollama accessible from WSL2).
# Returns "docker" — port not reachable; use Docker svc-ollama (profile: ollama).
detect_ollama_mode() {
  if curl -sf --connect-timeout 2 --max-time 3 \
       http://localhost:11434/api/version &>/dev/null 2>&1; then
    echo "host"
  else
    echo "docker"
  fi
}

# ── llama.cpp mode detection ───────────────────────────────────────────────────
# Returns "running" — llama-server already listening on :8081 (native or Docker)
# Returns "native"  — native binary at /opt/llamacpp/bin/llama-server (not running)
# Returns "docker"  — Docker CPU container is the mode (always available)
detect_llamacpp_mode() {
  # "running" — server is ready and serving models (port 8081 responds to /v1/models)
  if curl -sf --connect-timeout 2 --max-time 3 \
       http://localhost:8081/v1/models &>/dev/null 2>&1; then
    echo "running"
  # "container" — Docker container is already up (model loading, not yet serving)
  elif sudo docker inspect --format '{{.State.Status}}' docuai_svc_llamacpp 2>/dev/null \
       | grep -q "running"; then
    echo "container"
  elif [[ -x /opt/llamacpp/bin/llama-server ]]; then
    echo "native"
  else
    echo "docker"
  fi
}

_LCPP_LOG="/tmp/llamacpp.log"
_LCPP_NATIVE_SCRIPT="/opt/llamacpp/bin/llamacpp-start.sh"

# Start native llama-server (systemd or background)
_lcpp_start_native() {
  if command -v systemctl &>/dev/null \
     && systemctl is-system-running --quiet 2>/dev/null; then
    sudo systemctl start llamacpp 2>/dev/null && return 0
  fi
  sudo bash -c "nohup ${_LCPP_NATIVE_SCRIPT} >> ${_LCPP_LOG} 2>&1 &"
}

# Stop native llama-server (systemd or kill by port)
_lcpp_stop_native() {
  if command -v systemctl &>/dev/null \
     && systemctl is-system-running --quiet 2>/dev/null; then
    sudo systemctl stop llamacpp 2>/dev/null && return 0
  fi
  local pid
  pid=$(sudo lsof -ti:8081 2>/dev/null | head -1 || true)
  [[ -n "$pid" ]] && sudo kill "$pid" 2>/dev/null || true
}

# Start Docker CPU llamacpp container
_lcpp_start_docker() {
  cd "$SCRIPT_DIR"
  $COMPOSE --profile llamacpp up -d svc-llamacpp
}

# Stop Docker CPU llamacpp container
_lcpp_stop_docker() {
  cd "$SCRIPT_DIR"
  $COMPOSE --profile llamacpp stop svc-llamacpp 2>/dev/null || true
}

# Write or update a KEY=VALUE line in .env (creates .env if absent).
set_env_var() {
  local key="$1" val="$2" file="$SCRIPT_DIR/.env"
  if [[ -f "$file" ]] && grep -q "^${key}=" "$file"; then
    sed -i "s|^${key}=.*|${key}=${val}|" "$file"
  else
    echo "${key}=${val}" >> "$file"
  fi
}

# ── Container status helpers ───────────────────────────────────────────────────
container_state() {
  $_DCMD inspect --format='{{.State.Status}}' "$1" 2>/dev/null || echo "absent"
}

container_health() {
  local h
  h=$($_DCMD inspect --format='{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' "$1" 2>/dev/null)
  echo "${h:-absent}"
}

status_badge() {
  local state="$1" health="$2"
  if   [[ "$state" == "absent"  ]]; then echo -e "${D}  stopped ${N}"; return; fi
  if   [[ "$state" != "running" ]]; then echo -e "${R}  %-8s${N}" "$state"; return; fi
  case "$health" in
    healthy)   echo -e "${G}  running ${N}${D}(healthy)${N}" ;;
    unhealthy) echo -e "${Y}  running ${N}${R}(unhealthy)${N}" ;;
    starting)  echo -e "${Y}  starting…${N}" ;;
    *)         echo -e "${G}  running ${N}" ;;
  esac
}

# ── Status display ─────────────────────────────────────────────────────────────
show_status() {
  echo -e "  ${W}Service Status${N}"
  echo -e "  ${D}──────────────────────────────────────────${N}"

  declare -A NAMES=(
    [docuai_postgres]="PostgreSQL       "
    [docuai_redis]="Redis            "
    [docuai_ollama]="Ollama LLM       "
    [docuai_backend]="Backend API      "
    [docuai_worker]="Celery Worker    "
    [docuai_frontend]="Frontend         "
    [docuai_nginx]="Nginx (Web :80)  "
    [docuai_svc_surya]="Surya OCR        "
    [docuai_svc_tesseract]="Tesseract        "
    [docuai_svc_easyocr]="EasyOCR          "
    [docuai_svc_doctr]="DocTR            "
    [docuai_svc_docling]="Docling          "
    [docuai_svc_mineru]="MinerU           "
    [docuai_svc_pandoc]="Pandoc           "
    [docuai_anythingllm]="AnythingLLM      "
    [docuai_svc_vllm]="vLLM Server      "
    [docuai_svc_localai]="LocalAI          "
  )

  local core=(docuai_postgres docuai_redis docuai_ollama docuai_backend docuai_worker docuai_frontend docuai_nginx)
  local ocr=(docuai_svc_surya docuai_svc_tesseract docuai_svc_easyocr docuai_svc_doctr)
  local pdf=(docuai_svc_docling docuai_svc_mineru docuai_svc_pandoc)
  local ai=(docuai_anythingllm docuai_svc_vllm docuai_svc_localai)

  echo -e "  ${D}Core${N}"
  for c in "${core[@]}"; do
    local s h badge
    s=$(container_state "$c"); h=$(container_health "$c")
    # Special case: if Docker Ollama is absent but host Ollama is reachable,
    # show it as running (host mode) rather than stopped.
    if [[ "$c" == "docuai_ollama" && "$s" == "absent" ]]; then
      if curl -sf --connect-timeout 1 --max-time 2 \
           http://localhost:11434/api/version &>/dev/null 2>&1; then
        printf "    %-22s%b\n" "${NAMES[$c]}" "${G}  running ${N}${D}(host install)${N}"
        continue
      fi
    fi
    badge=$(status_badge "$s" "$h")
    printf "    %-22s%b\n" "${NAMES[$c]}" "$badge"
  done

  echo ""
  echo -e "  ${D}OCR Services${N}"
  for c in "${ocr[@]}"; do
    local s h badge
    s=$(container_state "$c"); h=$(container_health "$c")
    badge=$(status_badge "$s" "$h")
    printf "    %-22s%b\n" "${NAMES[$c]}" "$badge"
  done

  echo ""
  echo -e "  ${D}PDF Services${N}"
  for c in "${pdf[@]}"; do
    local s h badge
    s=$(container_state "$c"); h=$(container_health "$c")
    badge=$(status_badge "$s" "$h")
    printf "    %-22s%b\n" "${NAMES[$c]}" "$badge"
  done

  echo ""
  echo -e "  ${D}AI Backend Services${N}"
  for c in "${ai[@]}"; do
    local s h badge
    s=$(container_state "$c"); h=$(container_health "$c")
    badge=$(status_badge "$s" "$h")
    printf "    %-22s%b\n" "${NAMES[$c]}" "$badge"
  done
  # llama.cpp — native host process (not a Docker container)
  if curl -sf --connect-timeout 1 --max-time 2 \
       http://localhost:8081/v1/models &>/dev/null 2>&1; then
    printf "    %-22s%b\n" "llama.cpp        " "${G}  running ${N}${D}(host install :8081)${N}"
  elif [[ -x /opt/llamacpp/bin/llama-server ]]; then
    printf "    %-22s%b\n" "llama.cpp        " "${Y}  stopped ${N}${D}(installed — run: ./docuai.sh start llamacpp)${N}"
  else
    printf "    %-22s%b\n" "llama.cpp        " "${D}  not installed${N}${D}  (run: sudo bash build.sh --llamacpp)${N}"
  fi

  echo ""

  # Web app reachability
  local http_code
  http_code=$(curl -s -o /dev/null -w "%{http_code}" --max-time 3 http://localhost/ 2>/dev/null || echo "000")
  if [[ "$http_code" == "200" || "$http_code" == "301" || "$http_code" == "302" ]]; then
    echo -e "  ${TICK} Web app reachable at ${C}http://localhost${N}"
  else
    echo -e "  ${CROSS} Web app not reachable ${D}(http_code=${http_code})${N}"
  fi
  echo ""
}

# ── PostgreSQL password sync ──────────────────────────────────────────────────
# PostgreSQL only reads POSTGRES_PASSWORD on first init (empty data dir).
# If .env was changed after that, the DB keeps the old password and the backend
# crashes with "password authentication failed".
# This function connects via the container's Unix socket (always trust auth —
# no password needed) and resets the password to whatever .env says.
sync_pg_password() {
  local pg_pass pg_user
  pg_pass=$(grep -E '^POSTGRES_PASSWORD=' "$SCRIPT_DIR/.env" 2>/dev/null | cut -d= -f2-)
  pg_user=$(grep -E '^POSTGRES_USER='     "$SCRIPT_DIR/.env" 2>/dev/null | cut -d= -f2-)
  pg_user="${pg_user:-docuai}"

  [[ -z "$pg_pass" ]] && return

  # -U postgres uses Unix socket inside container — pg_hba 'local all all trust'
  # escaping: replace ' with '' in password (standard SQL escaping)
  local safe_pass="${pg_pass//\'/\'\'}"
  if $COMPOSE exec -T db \
       psql -U postgres -c "ALTER USER \"${pg_user}\" WITH PASSWORD '${safe_pass}';" \
       >/dev/null 2>&1; then
    echo -e "  ${TICK} PostgreSQL password synced"
  fi
}

# ── Wait for healthy ───────────────────────────────────────────────────────────
wait_healthy() {
  local name="$1" timeout="${2:-90}"
  local elapsed=0
  while (( elapsed < timeout )); do
    local h
    h=$(container_health "$name")
    [[ "$h" == "healthy" ]] && return 0
    [[ "$h" == "absent"  ]] && return 1
    sleep 3; (( elapsed += 3 )) || true
  done
  return 1
}

# ── Storage location selector ─────────────────────────────────────────────────
# Called on first start or explicitly via:  ./docuai.sh configure-storage
# Writes DOCUAI_DATA_DIR to .env; creates all subdirectories at chosen path.
_storage_list_mounts() {
  local skip="tmpfs|devtmpfs|squashfs|overlay|proc|sysfs|cgroupfs|udev|devpts|fuse|nfs|iso9660"
  df -BG --output=target,fstype,avail,size 2>/dev/null | tail -n +2 | \
  while read -r mnt fs avail total; do
    [[ "$fs"    =~ ^($skip) ]] && continue
    [[ "$mnt"   == none     ]] && continue
    [[ "$mnt"   =~ ^/snap/  ]] && continue
    local a="${avail//G/}" t="${total//G/}"
    [[ -n "$t" && "$t" -lt 5 ]] 2>/dev/null && continue
    printf "%s\t%s\t%s\n" "$mnt" "${a:-?}" "${t:-?}"
  done
}

configure_storage() {
  local -a mounts avails totals
  while IFS=$'\t' read -r m a t; do mounts+=("$m"); avails+=("$a"); totals+=("$t"); done \
    < <(_storage_list_mounts)

  echo ""
  echo "┌──────────────────────────────────────────────────────────────────────┐"
  echo "│      DocuAI — Storage Location                                       │"
  echo "│                                                                      │"
  echo "│  Choose where DocuAI stores its data:                               │"
  echo "│    • Database (PostgreSQL)   • User uploads                         │"
  echo "│    • AI models (Ollama, HuggingFace, llamacpp, OCR services)        │"
  echo "│                                                                      │"
  printf "│  Current location: %-52s│\n" "${DOCUAI_DATA_DIR}"
  echo "│                                                                      │"
  echo "│  Available mount points:                                             │"
  echo "│                                                                      │"
  local i
  for i in "${!mounts[@]}"; do
    local marker=""
    [[ "${DOCUAI_DATA_DIR}" == "${mounts[$i]}"* ]] && marker=" ◄ current"
    printf "│  %-70s│\n" "$(printf "[%d]  %-22s  %5s GB free / %5s GB total%s" \
      "$((i+1))" "${mounts[$i]}" "${avails[$i]}" "${totals[$i]}" "$marker")"
  done
  local cidx=$(( ${#mounts[@]} + 1 ))
  echo "│                                                                      │"
  printf "│  [%d]  Enter a custom path                                           │\n" "$cidx"
  echo "│                                                                      │"
  echo "│  Press Enter — keep current / use default (/DocuAI)                 │"
  echo "└──────────────────────────────────────────────────────────────────────┘"
  echo ""
  read -rp "  Your choice [1-${cidx}, Enter = /DocuAI]: " _sc

  # ── Resolve selected path ────────────────────────────────────────────────
  local sel="/DocuAI"
  if [[ -z "$_sc" ]]; then
    echo -e "  ${TICK} Using default storage: /DocuAI"
  elif [[ "$_sc" == "$cidx" ]]; then
    read -rp "  Enter full path for DocuAI data: " sel
    sel="${sel//\~/$HOME}"; sel="${sel%/}"
    [[ -z "$sel" ]] && { echo -e "  ${Y}No path entered — using /DocuAI.${N}"; sel="/DocuAI"; }
  elif [[ "$_sc" =~ ^[0-9]+$ ]] && (( _sc >= 1 && _sc <= ${#mounts[@]} )); then
    sel="${mounts[$(( _sc - 1 ))]}/DocuAI"
  else
    echo -e "  ${Y}Invalid choice — keeping current location.${N}"; return 1
  fi

  if [[ "$sel" != "/DocuAI" ]]; then
    echo ""
    echo "  Selected: $sel"
    read -rp "  Save DocuAI data here? [y/N]: " _confirm
    [[ "${_confirm,,}" != "y" ]] && { echo "  No change made."; return 1; }
  fi

  # ── Save to .env and create directories ─────────────────────────────────
  set_env_var "DOCUAI_DATA_DIR" "$sel"
  export DOCUAI_DATA_DIR="$sel"
  _STORAGE_PATH="$sel"
  _setup_data_dirs
  echo -e "  ${TICK} Storage location saved: ${C}${sel}${N}"
}

# ── GPU/CPU mode configuration ────────────────────────────────────────────────
# On first start with GPU hardware and no saved preference, ask the user.
# Also exposed as:  ./docuai.sh configure-gpu  and menu option 18.
configure_gpu_mode() {
  if [[ $_GPU_HARDWARE -eq 0 ]]; then
    echo -e "  ${Y}No NVIDIA GPU detected — CPU mode is the only option.${N}"
    set_env_var "DOCUAI_GPU_MODE" "0"
    GPU_MODE=0
    return
  fi

  echo ""
  echo "┌──────────────────────────────────────────────────────────────────────┐"
  echo "│  Choose compute mode for DocuAI:                                     │"
  echo "│                                                                      │"
  echo "│  [1]  GPU mode  — CUDA-accelerated OCR & ML  (recommended)          │"
  echo "│  [2]  CPU mode  — Works on any machine, OCR & ML tasks are slower   │"
  echo "│                                                                      │"
  printf "│  Current mode: %-54s│\n" "$([ $GPU_MODE -eq 1 ] && echo "GPU" || echo "CPU")"
  echo "└──────────────────────────────────────────────────────────────────────┘"
  echo ""
  read -rp "  Your choice [1=GPU / 2=CPU, Enter = keep current]: " _gsel
  case "${_gsel:-}" in
    2)
      GPU_MODE=0
      set_env_var "DOCUAI_GPU_MODE" "0"
      _BASE_COMPOSE="$_DCMD compose -f ${SCRIPT_DIR}/docker-compose.yml -f ${SCRIPT_DIR}/docker-compose.cpu.yml"
      if [[ -f "${SCRIPT_DIR}/docker-compose.storage.yml" ]]; then
          _BASE_COMPOSE="$_BASE_COMPOSE -f ${SCRIPT_DIR}/docker-compose.storage.yml"
      fi
      COMPOSE="$_BASE_COMPOSE"
      echo -e "  ${TICK} CPU mode saved. Restart services to apply: ./docuai.sh restart"
      ;;
    1)
      GPU_MODE=1
      set_env_var "DOCUAI_GPU_MODE" "1"
      _BASE_COMPOSE="$_DCMD compose"
      if [[ -f "${SCRIPT_DIR}/docker-compose.storage.yml" ]]; then
          _BASE_COMPOSE="$_BASE_COMPOSE -f ${SCRIPT_DIR}/docker-compose.storage.yml"
      fi
      COMPOSE="$_BASE_COMPOSE"
      echo -e "  ${TICK} GPU mode saved. Restart services to apply: ./docuai.sh restart"
      ;;
    "")
      echo -e "  ${TICK} Mode unchanged: $([ $GPU_MODE -eq 1 ] && echo "GPU" || echo "CPU")"
      ;;
    *)
      echo -e "  ${Y}Invalid choice — mode unchanged.${N}"
      ;;
  esac
}

_ensure_gpu_mode() {
  # If preference already saved, nothing to do.
  grep -q '^DOCUAI_GPU_MODE=' "${SCRIPT_DIR}/.env" 2>/dev/null && return
  # No GPU hardware — save CPU and move on silently.
  if [[ $_GPU_HARDWARE -eq 0 ]]; then
    set_env_var "DOCUAI_GPU_MODE" "0"
    return
  fi
  # GPU available but no preference yet — ask the user.
  echo -e "  ${Y}GPU detected — please choose compute mode (saved for future runs).${N}"
  configure_gpu_mode
}

# ── First-run storage guard ───────────────────────────────────────────────────
# Prompt for storage location when no choice has ever been saved to .env.
# Only called for commands that actually need storage (start, build).
_ensure_storage() {
  if ! grep -q '^DOCUAI_DATA_DIR=' "${SCRIPT_DIR}/.env" 2>/dev/null; then
    echo ""
    echo -e "  ${Y}First run — please choose where DocuAI will store its data.${N}"
    echo -e "  ${D}(database, uploads, AI models — needs several GB of free space)${N}"
    echo ""
    configure_storage
    # Reload the variable so the rest of the script uses the chosen path.
    DOCUAI_DATA_DIR=$(grep '^DOCUAI_DATA_DIR=' "${SCRIPT_DIR}/.env" 2>/dev/null | cut -d'=' -f2- || true)
    export DOCUAI_DATA_DIR="${DOCUAI_DATA_DIR:-/DocuAI}"
    _STORAGE_PATH="$DOCUAI_DATA_DIR"
  fi
}

# ── Start ──────────────────────────────────────────────────────────────────────
cmd_start() {
  local mode="${1:-full}"
  cd "$SCRIPT_DIR"

  # Prompt for GPU/CPU mode on first run (before any service starts).
  _ensure_gpu_mode
  # Prompt for storage location on first run (before any directory setup).
  _ensure_storage

  # ── Ensure data directories exist (first run creates /DocuAI; existing
  #    installs with ./data/ are migrated automatically). ────────────────────
  _migrate_legacy_data
  _setup_data_dirs

  # Verify Docker daemon is running and storage path is accessible.
  check_docker_storage || exit 1

  # vLLM monopolises GPU VRAM and prevents Ollama from loading models.
  # Always stop it before starting any profile so Ollama can use the full GPU.
  if [[ "$(container_state docuai_svc_vllm)" == "running" ]]; then
    echo -e "  ${Y}⚠${N}  vLLM is running — stopping it to free GPU memory for Ollama…"
    $COMPOSE --profile vllm stop svc-vllm >/dev/null 2>&1 || true
    echo -e "  ${TICK}  vLLM stopped."
  fi

  # ── Ollama: host vs Docker ──────────────────────────────────────────────────
  # If a host Ollama installation is detected (binary present + daemon running),
  # use it directly and skip the Docker svc-ollama container entirely.
  # Otherwise start svc-ollama via the [ollama] profile.
  local _ollama_mode _ollama_p _embed_ollama_p _current_embed_host
  _ollama_mode=$(detect_ollama_mode)
  if [[ "$_ollama_mode" == "host" ]]; then
    echo -e "  ${TICK} Host Ollama detected — using local installation (Docker svc-ollama skipped)"
    set_env_var "OLLAMA_HOST" "http://host.docker.internal:11434"
    _ollama_p=""
    # Check if user already configured svc-ollama-embed for dedicated embeddings.
    # If so, keep it running rather than falling back to host Ollama for embeddings.
    _current_embed_host=$(grep "^OLLAMA_EMBED_HOST=" "$SCRIPT_DIR/.env" 2>/dev/null | cut -d= -f2- || true)
    if echo "$_current_embed_host" | grep -q "svc-ollama-embed"; then
      echo -e "  ${TICK} svc-ollama-embed detected in .env — keeping dedicated embedding Ollama (port 11435)"
      _embed_ollama_p="--profile ollama-embed"
    else
      # Host Ollama handles both chat and embedding — no dedicated embed container needed.
      set_env_var "OLLAMA_EMBED_HOST" ""
      _embed_ollama_p=""
    fi
  else
    echo -e "  ${ARROW} No host Ollama found — Docker svc-ollama will be used"
    set_env_var "OLLAMA_HOST" "http://svc-ollama:11434"
    set_env_var "OLLAMA_EMBED_HOST" "http://svc-ollama-embed:11434"
    _ollama_p="--profile ollama"
    _embed_ollama_p="--profile ollama-embed"
    echo -e "  ${ARROW} Dedicated embedding Ollama (svc-ollama-embed) will also be started"
  fi

  # ── llama.cpp: auto-start (native if built, Docker CPU otherwise) ──────────
  local _lcpp_auto
  _lcpp_auto=$(detect_llamacpp_mode)
  if [[ "$_lcpp_auto" == "running" ]]; then
    echo -e "  ${TICK} llama.cpp already running at ${C}http://localhost:8081${N}"
  elif [[ "$_lcpp_auto" == "container" ]]; then
    echo -e "  ${TICK} llama.cpp container already running ${D}(waiting for model to load)${N}"
  elif [[ "$_lcpp_auto" == "native" ]]; then
    echo -e "  ${ARROW} Native llama-server found — starting in background…"
    set_env_var "LLAMACPP_HOST" "http://host.docker.internal:8081"
    _lcpp_start_native
    echo -e "  ${D}llama.cpp starting (log: ${_LCPP_LOG})${N}"
  else
    echo -e "  ${ARROW} Starting llama.cpp Docker CPU container…"
    set_env_var "LLAMACPP_HOST" "http://svc-llamacpp:8081"
    _lcpp_start_docker
  fi

  case "$mode" in
    core)
      echo -e "\n  ${ARROW} Starting ${W}core services${N} (db, redis, backend, worker, frontend, nginx)…\n"
      if [[ "$_ollama_mode" == "docker" ]]; then
        $COMPOSE $_ollama_p $_embed_ollama_p up -d db redis svc-ollama svc-ollama-embed backend worker frontend nginx
      elif [[ -n "$_embed_ollama_p" ]]; then
        # Host Ollama for chat + Docker svc-ollama-embed for embeddings
        $COMPOSE $_embed_ollama_p up -d db redis svc-ollama-embed backend worker frontend nginx
      else
        $COMPOSE up -d db redis backend worker frontend nginx
      fi
      ;;
    ocr)
      echo -e "\n  ${ARROW} Starting ${W}core + OCR services${N}…\n"
      $COMPOSE $_ollama_p $_embed_ollama_p --profile ocr up -d
      ;;
    pdf)
      echo -e "\n  ${ARROW} Starting ${W}core + PDF services${N}…\n"
      $COMPOSE $_ollama_p $_embed_ollama_p --profile pdf up -d
      ;;
    anythingllm)
      echo -e "\n  ${ARROW} Starting ${W}AnythingLLM service${N}…\n"
      $COMPOSE --profile anythingllm up -d svc-anythingllm
      echo -e "\n  ${TICK} AnythingLLM started — open ${C}http://localhost:3001${N} for first-time setup."
      return 0
      ;;
    vllm)
      # vLLM is already stopped above; nothing more to do.
      echo -e "\n  ${TICK} vLLM is stopped — GPU memory is free for Ollama.\n"
      echo -e "  ${D}To start vLLM explicitly: docker compose --profile vllm up -d svc-vllm${N}\n"
      return 0
      ;;
    lms|lmstudio)
      echo -e "\n  ${ARROW} Starting ${W}LM Studio server${N}…\n"
      LMS_BIN=""
      if   command -v lms               &>/dev/null; then LMS_BIN="lms"
      elif [[ -f ~/.lmstudio/bin/lms  ]];            then LMS_BIN="$HOME/.lmstudio/bin/lms"
      elif [[ -f ~/AppData/Local/LM-Studio/bin/lms ]]; then LMS_BIN="$HOME/AppData/Local/LM-Studio/bin/lms"
      fi
      if [[ -n "$LMS_BIN" ]]; then
          "$LMS_BIN" server start
          echo -e "\n  ${TICK} LM Studio server started"
          echo -e "  ${G}●${N} ${W}LM Studio${N}  ${C}http://localhost:1234${N}  ${D}(OpenAI-compatible /v1)${N}\n"
      else
          echo -e "\n  ${CROSS} LM Studio CLI (lms) not found."
          echo -e "  ${D}Install: bash build.sh --lmstudio${N}\n"
      fi
      return 0
      ;;
    ollama-embed)
      echo -e "\n  ${ARROW} Starting ${W}dedicated embedding Ollama${N} (port 11435)…\n"
      $COMPOSE --profile ollama-embed up -d svc-ollama-embed
      set_env_var "OLLAMA_EMBED_HOST" "http://svc-ollama-embed:11434"
      spin_start "Waiting for embedding Ollama to be ready"
      local _oe_wait=0
      until curl -sf --max-time 3 http://localhost:11435/api/version >/dev/null 2>&1 \
            || (( _oe_wait >= 60 )); do
        sleep 3; (( _oe_wait += 3 )) || true
      done
      if curl -sf --max-time 3 http://localhost:11435/api/version >/dev/null 2>&1; then
        spin_ok "Embedding Ollama ready"
        local _embed_model
        _embed_model=$(grep -E '^EMBEDDING_MODEL=' "$SCRIPT_DIR/.env" 2>/dev/null | cut -d= -f2-)
        _embed_model="${_embed_model:-nomic-embed-text}"
        echo -e "  ${ARROW} Pulling embedding model: ${C}${_embed_model}${N}"
        $_DCMD exec docuai_ollama_embed ollama pull "$_embed_model" || true
        echo -e "  ${G}●${N} ${W}Ollama Embed     ${N}  ${C}http://localhost:11435${N}  ${D}(dedicated embedding)${N}"
      else
        spin_fail "Embedding Ollama did not respond — check: ./docuai.sh logs svc-ollama-embed"
      fi
      echo ""
      return 0
      ;;
    localai)
      echo -e "\n  ${ARROW} Starting ${W}LocalAI service${N}…\n"
      $COMPOSE --profile localai up -d svc-localai
      # Wait up to 60 s for LocalAI HTTP to become reachable
      spin_start "Waiting for LocalAI to be ready (first run pulls 3.5 GB image — be patient)"
      local _lai_wait=0
      until curl -sf --max-time 3 http://localhost:8080/v1/models >/dev/null 2>&1 \
            || (( _lai_wait >= 120 )); do
        sleep 5; (( _lai_wait += 5 )) || true
      done
      if curl -sf --max-time 3 http://localhost:8080/v1/models >/dev/null 2>&1; then
        spin_ok "LocalAI ready"
        echo -e "  ${G}●${N} ${W}LocalAI${N}  ${C}http://localhost:8080/v1${N}  ${D}(OpenAI-compatible)${N}"
        echo -e "     ${D}└─ Models list:  ${N}${C}http://localhost:8080/v1/models${N}"
      else
        spin_fail "LocalAI did not respond — check logs: ${C}./docuai.sh logs svc-localai${N}"
      fi
      echo ""
      return 0
      ;;
    llamacpp)
      echo -e "\n  ${ARROW} Starting ${W}llama.cpp service${N}…\n"
      local _lcpp_mode
      _lcpp_mode=$(detect_llamacpp_mode)
      case "$_lcpp_mode" in
        running)
          echo -e "  ${TICK} llama.cpp already running at ${C}http://localhost:8081${N}"
          ;;
        container)
          echo -e "  ${TICK} llama.cpp container is running — waiting for a model to load…"
          echo -e "  ${D}  Place a .gguf file in ${C}${DOCUAI_DATA_DIR}/llamacpp/${D} or use Admin → Models → Download${N}"
          ;;
        native)
          echo -e "  ${ARROW} Native llama-server found — starting…"
          set_env_var "LLAMACPP_HOST" "http://host.docker.internal:8081"
          _lcpp_start_native
          spin_start "Waiting for llama.cpp to be ready"
          local _lcpp_wait=0
          until curl -sf --max-time 3 http://localhost:8081/v1/models >/dev/null 2>&1 \
                || (( _lcpp_wait >= 30 )); do
            sleep 2; (( _lcpp_wait += 2 )) || true
          done
          if curl -sf --max-time 3 http://localhost:8081/v1/models >/dev/null 2>&1; then
            spin_ok "llama.cpp ready"
            echo -e "  ${G}●${N} ${W}llama.cpp${N}  ${C}http://localhost:8081/v1${N}  ${D}(native host)${N}"
          else
            spin_fail "Waiting for model — place a .gguf in /opt/llamacpp/models"
          fi
          ;;
        docker)
          echo -e "  ${ARROW} Starting llama.cpp Docker CPU container…"
          set_env_var "LLAMACPP_HOST" "http://svc-llamacpp:8081"
          _lcpp_start_docker
          spin_start "Waiting for llama.cpp container to be ready"
          local _lcpp_wait=0
          until curl -sf --max-time 3 http://localhost:8081/v1/models >/dev/null 2>&1 \
                || (( _lcpp_wait >= 60 )); do
            sleep 3; (( _lcpp_wait += 3 )) || true
          done
          if curl -sf --max-time 3 http://localhost:8081/v1/models >/dev/null 2>&1; then
            spin_ok "llama.cpp ready"
            echo -e "  ${G}●${N} ${W}llama.cpp${N}  ${C}http://localhost:8081/v1${N}  ${D}(Docker CPU)${N}"
          else
            spin_fail "Container started — waiting for a .gguf model (Admin → Models → Download)"
          fi
          ;;
      esac
      echo ""
      return 0
      ;;
    full|*)
      echo -e "\n  ${ARROW} Starting ${W}all services${N} (core + OCR + PDF)…\n"
      $COMPOSE $_ollama_p $_embed_ollama_p --profile full up -d
      ;;
  esac

  echo ""
  spin_start "Waiting for database to be ready"
  if wait_healthy "docuai_postgres" 60; then
    spin_ok "Database ready"
    # Sync password in case .env changed since the data dir was first initialised.
    sync_pg_password
  else
    spin_fail "Database did not become healthy in time"
  fi

  # Wait for Ollama and pull models (Docker mode only; host Ollama manages its own models).
  if [[ "$_ollama_mode" == "docker" ]] && [[ "$(container_state docuai_ollama)" != "absent" ]]; then
    spin_start "Waiting for Docker Ollama server"
    if wait_healthy "docuai_ollama" 60; then
      spin_ok "Ollama ready"
      local _chat_model _embed_model
      _chat_model=$(grep -E '^DEFAULT_MODEL=' "$SCRIPT_DIR/.env" 2>/dev/null | cut -d= -f2-)
      _chat_model="${_chat_model:-llama3.2}"
      _embed_model=$(grep -E '^EMBEDDING_MODEL=' "$SCRIPT_DIR/.env" 2>/dev/null | cut -d= -f2-)
      _embed_model="${_embed_model:-nomic-embed-text}"
      echo -e "  ${ARROW} Ensuring Ollama models are present (first run may download)…"
      $_DCMD exec docuai_ollama ollama pull "$_chat_model" || true
      echo -e "  ${TICK} Chat model ready."
    else
      spin_fail "Ollama did not become healthy — check: sudo docker logs docuai_ollama"
    fi
  fi

  # Wait for dedicated embedding Ollama and pull embedding model.
  # Runs in docker mode OR when host Ollama is used for chat but embed Ollama is Docker.
  if [[ "$(container_state docuai_ollama_embed)" != "absent" ]]; then
    spin_start "Waiting for embedding Ollama server"
    if wait_healthy "docuai_ollama_embed" 60; then
      spin_ok "Embedding Ollama ready"
      local _embed_model
      _embed_model=$(grep -E '^EMBEDDING_MODEL=' "$SCRIPT_DIR/.env" 2>/dev/null | cut -d= -f2-)
      _embed_model="${_embed_model:-nomic-embed-text}"
      echo -e "  ${ARROW} Ensuring embedding model is present (first run may download)…"
      $_DCMD exec docuai_ollama_embed ollama pull "$_embed_model" || true
      echo -e "  ${TICK} Embedding model ready."
    else
      spin_fail "Embedding Ollama did not become healthy — check: sudo docker logs docuai_ollama_embed"
    fi
  fi

  # Force-restart backend + worker after DB and Ollama are confirmed healthy,
  # to break Docker's exponential restart backoff if either was unavailable at container start.
  $COMPOSE restart backend worker >/dev/null 2>&1 || true
  sleep 2

  spin_start "Waiting for backend API to be ready"
  local waited=0
  until curl -sf http://localhost/api/health >/dev/null 2>&1 || (( waited >= 90 )); do
    sleep 3; (( waited += 3 )) || true
  done
  if curl -sf http://localhost/api/health >/dev/null 2>&1; then
    spin_ok "Backend ready"
  else
    spin_fail "Backend did not respond"
    echo ""
    echo -e "  ${Y}Tip:${N} check backend logs with:  ${C}./docuai.sh logs backend${N}"
    # Show last 5 lines of backend log to surface the cause immediately
    echo -e "  ${D}Last backend log lines:${N}"
    $_DCMD compose logs --tail=5 backend 2>/dev/null | sed 's/^/    /' || true
  fi

  echo ""
  show_urls "$mode"
}

# ── Service URL summary ────────────────────────────────────────────────────────
show_urls() {
  local mode="${1:-full}"

  echo -e "  ${TICK} ${W}DocuAI is up!${N}"
  echo ""
  echo -e "  ${W}Service URLs${N}"
  echo -e "  ${D}──────────────────────────────────────────────────────${N}"

  # Core — always shown
  echo -e "  ${G}●${N} ${W}Web App          ${N}  ${C}http://localhost${N}"
  echo -e "  ${G}●${N} ${W}REST API         ${N}  ${C}http://localhost/api${N}"
  echo -e "  ${G}●${N} ${W}API Docs         ${N}  ${C}http://localhost/api/docs${N}"

  echo ""
  echo -e "  ${D}── AI Backends ────────────────────────────────────────${N}"

  # Ollama — port 11434 (Docker container OR host install)
  if [[ "$(container_state docuai_ollama)" == "running" ]]; then
    echo -e "  ${G}●${N} ${W}Ollama           ${N}  ${C}http://localhost:11434${N}  ${D}(Docker LLM server)${N}"
  elif curl -sf --connect-timeout 1 --max-time 2 \
         http://localhost:11434/api/version &>/dev/null 2>&1; then
    echo -e "  ${G}●${N} ${W}Ollama           ${N}  ${C}http://localhost:11434${N}  ${D}(host installation — Docker skipped)${N}"
  fi

  # Ollama Embed — dedicated embedding instance on port 11435
  if [[ "$(container_state docuai_ollama_embed)" == "running" ]]; then
    echo -e "  ${G}●${N} ${W}Ollama Embed     ${N}  ${C}http://localhost:11435${N}  ${D}(dedicated embedding Ollama)${N}"
  else
    echo -e "  ${D}○  Ollama Embed        not running${N}   ${D}→ ./docuai.sh start ollama-embed${N}"
  fi

  # AnythingLLM — port 3001
  if [[ "$(container_state docuai_anythingllm)" == "running" ]]; then
    echo -e "  ${G}●${N} ${W}AnythingLLM      ${N}  ${C}http://localhost:3001${N}  ${D}(first-time setup wizard)${N}"
  else
    echo -e "  ${D}○  AnythingLLM         not running${N}   ${D}→ ./docuai.sh start anythingllm${N}"
  fi

  # vLLM — port 8010 (maps container :8000)
  if [[ "$(container_state docuai_svc_vllm)" == "running" ]]; then
    echo -e "  ${G}●${N} ${W}vLLM             ${N}  ${C}http://localhost:8010${N}  ${D}(OpenAI-compatible /v1)${N}"
    echo -e "     ${D}└─ Models list:  ${N}  ${C}http://localhost:8010/v1/models${N}"
  else
    echo -e "  ${D}○  vLLM                not running${N}   ${D}→ ./docuai.sh start vllm${N}"
  fi

  # LocalAI — port 8080
  if [[ "$(container_state docuai_svc_localai)" == "running" ]]; then
    echo -e "  ${G}●${N} ${W}LocalAI          ${N}  ${C}http://localhost:8080${N}  ${D}(OpenAI-compatible /v1)${N}"
    echo -e "     ${D}└─ Models list:  ${N}  ${C}http://localhost:8080/v1/models${N}"
  else
    echo -e "  ${D}○  LocalAI             not running${N}   ${D}→ ./docuai.sh start localai${N}"
  fi

  # llama.cpp — Docker CPU (port 8081) or native
  local _lcpp_ctr_state _lcpp_ctr_health
  _lcpp_ctr_state=$(container_state "docuai_svc_llamacpp")
  _lcpp_ctr_health=$(container_health "docuai_svc_llamacpp")
  if curl -sf --connect-timeout 1 --max-time 2 \
       http://localhost:8081/v1/models &>/dev/null 2>&1; then
    if [[ "$_lcpp_ctr_state" == "running" ]]; then
      echo -e "  ${G}●${N} ${W}llama.cpp        ${N}  ${C}http://localhost:8081${N}  ${D}(Docker CPU)${N}"
    else
      echo -e "  ${G}●${N} ${W}llama.cpp        ${N}  ${C}http://localhost:8081${N}  ${D}(native host)${N}"
    fi
  elif [[ "$_lcpp_ctr_state" == "running" ]]; then
    echo -e "  ${Y}●${N} ${W}llama.cpp        ${N}  ${D}container running — waiting for model${N}"
  else
    echo -e "  ${D}○  llama.cpp           not running${N}   ${D}→ ./docuai.sh start llamacpp${N}"
  fi

  # LM Studio — external process, default port 1234
  if curl -sf --max-time 2 http://localhost:1234/v1/models >/dev/null 2>&1; then
    echo -e "  ${G}●${N} ${W}LM Studio        ${N}  ${C}http://localhost:1234${N}  ${D}(OpenAI-compatible /v1)${N}"
  else
    echo -e "  ${D}○  LM Studio           not running${N}   ${D}→ ./docuai.sh start lmstudio${N}"
  fi

  echo ""
  echo -e "  ${D}── Admin ───────────────────────────────────────────────${N}"
  echo -e "  ${D}○${N}  Default login:  ${W}admin${N} / ${W}admin123${N}  ${D}(change on first login)${N}"
  echo ""
}

# ── Stop ───────────────────────────────────────────────────────────────────────
cmd_stop() {
  cd "$SCRIPT_DIR"
  local mode="${1:-full}"
  case "$mode" in
    anythingllm)
      echo -e "\n  ${ARROW} Stopping ${W}AnythingLLM service${N}…\n"
      $COMPOSE --profile anythingllm stop svc-anythingllm
      echo -e "\n  ${TICK} AnythingLLM service stopped.\n"
      ;;
    vllm)
      echo -e "\n  ${ARROW} Stopping ${W}vLLM service${N}…\n"
      $COMPOSE --profile vllm stop svc-vllm
      echo -e "\n  ${TICK} vLLM service stopped.\n"
      ;;
    lms|lmstudio)
      echo -e "\n  ${ARROW} Stopping ${W}LM Studio server${N}…\n"
      LMS_BIN=""
      if   command -v lms               &>/dev/null; then LMS_BIN="lms"
      elif [[ -f ~/.lmstudio/bin/lms  ]];            then LMS_BIN="$HOME/.lmstudio/bin/lms"
      elif [[ -f ~/AppData/Local/LM-Studio/bin/lms ]]; then LMS_BIN="$HOME/AppData/Local/LM-Studio/bin/lms"
      fi
      if [[ -n "$LMS_BIN" ]]; then
          "$LMS_BIN" server stop
          echo -e "\n  ${TICK} LM Studio server stopped.\n"
      else
          echo -e "\n  ${CROSS} LM Studio CLI (lms) not found — server may still be running as a background process.\n"
      fi
      ;;
    localai)
      echo -e "\n  ${ARROW} Stopping ${W}LocalAI service${N}…\n"
      $COMPOSE --profile localai stop svc-localai
      echo -e "\n  ${TICK} LocalAI service stopped.\n"
      ;;
    llamacpp)
      echo -e "\n  ${ARROW} Stopping ${W}llama.cpp service${N}…\n"
      _lcpp_stop_native
      _lcpp_stop_docker
      echo -e "\n  ${TICK} llama.cpp stopped.\n"
      ;;
    ollama-embed)
      echo -e "\n  ${ARROW} Stopping ${W}embedding Ollama${N} (svc-ollama-embed)…\n"
      $COMPOSE --profile ollama-embed stop svc-ollama-embed
      echo -e "\n  ${TICK} Embedding Ollama stopped.\n"
      ;;
    ollama)
      echo -e "\n  ${ARROW} Stopping ${W}Ollama${N} (svc-ollama)…\n"
      $COMPOSE --profile ollama stop svc-ollama
      echo -e "\n  ${TICK} Ollama stopped.\n"
      ;;
    full|all|*)
      echo -e "\n  ${ARROW} Stopping ${W}all services${N}…\n"
      _lcpp_stop_native
      $COMPOSE --profile full --profile ollama --profile anythingllm --profile vllm \
               --profile localai --profile llamacpp --profile ollama-embed down
      echo -e "\n  ${TICK} All services stopped.\n"
      ;;
  esac
}

# ── Restart ────────────────────────────────────────────────────────────────────
cmd_restart() {
  local mode="${1:-full}"
  cmd_stop "$mode"
  cmd_start "$mode"
}

# ── Logs ───────────────────────────────────────────────────────────────────────
cmd_logs() {
  cd "$SCRIPT_DIR"
  local svc="${1:-}"
  if [[ -z "$svc" ]]; then
    echo -e "\n  Choose a service to view logs:\n"
    local services=("backend" "worker" "frontend" "nginx" "db" "redis" "svc-ollama"
                    "svc-surya" "svc-tesseract" "svc-easyocr" "svc-doctr"
                    "svc-docling" "svc-mineru" "svc-pandoc"
                    "svc-anythingllm" "svc-vllm" "svc-localai"
                    "ALL (all services)")
    select opt in "${services[@]}"; do
      if [[ "$opt" == "ALL (all services)" ]]; then
        $COMPOSE --profile full --profile ollama --profile anythingllm --profile vllm \
                 --profile localai logs -f --tail=80
      elif [[ -n "$opt" ]]; then
        $COMPOSE logs -f --tail=80 "$opt"
      fi
      break
    done
  else
    $COMPOSE logs -f --tail=100 "$svc"
  fi
}

# ── Build ──────────────────────────────────────────────────────────────────────
cmd_build() {
  cd "$SCRIPT_DIR"
  echo -e "\n  ${ARROW} What do you want to build?\n"
  local opts=("All services" "backend" "worker" "frontend"
              "svc-surya" "svc-tesseract" "svc-easyocr" "svc-doctr"
              "svc-docling" "svc-mineru" "svc-pandoc"
              "svc-anythingllm" "svc-vllm" "svc-localai" "Cancel")
  select opt in "${opts[@]}"; do
    case "$opt" in
      "All services") $COMPOSE --profile full build; break ;;
      "Cancel"|"")    break ;;
      *)              $COMPOSE build "$opt"; break ;;
    esac
  done
  echo -e "\n  ${TICK} Build complete.\n"
}

# ── Pull embedding models ──────────────────────────────────────────────────────
EMBED_MODELS=(
  "nomic-embed-text"
  "granite-embedding:107m-multilingual"
  "bge-m3"
  "hf.co/jinaai/jina-embeddings-v2-base-en-GGUF:F16"
)

cmd_pull_embed() {
  local ollama_host="${OLLAMA_HOST:-http://localhost:11434}"
  echo -e "\n  ${ARROW} Pulling embedding models into Ollama at ${ollama_host}...\n"
  for model in "${EMBED_MODELS[@]}"; do
    echo -e "  ${ARROW} Pulling ${C}${model}${N} ..."
    if OLLAMA_HOST="$ollama_host" ollama pull "$model"; then
      echo -e "  ${TICK} Done: ${model}"
    else
      echo -e "  ${R}✘ Failed: ${model} (skipping)${N}"
    fi
    echo ""
  done
  echo -e "  ${TICK} Embedding model pull complete.\n"
  echo -e "  ${D}Available models in Ollama:${N}"
  OLLAMA_HOST="$ollama_host" ollama list | grep -E "embed|bge|jina|nomic|granite" || true
}

# ── Desktop ────────────────────────────────────────────────────────────────────
cmd_desktop() {
  bash "$DESKTOP_DIR/launch.sh"
}

# ── Interactive menu ───────────────────────────────────────────────────────────
menu() {
  while true; do
    header
    show_status

    echo -e "  ${W}What would you like to do?${N}\n"
    echo -e "  ${D}── Start ─────────────────────────────────────${N}"
    echo -e "  ${C} 1${N}  🚀  Full stack      (core + OCR + PDF)"
    echo -e "  ${C} 2${N}  ⚡  Core only       (db, redis, api, worker, web)"
    echo -e "  ${C} 3${N}  🔧  Core + OCR      (surya, tesseract, easyocr, doctr)"
    echo -e "  ${C} 4${N}  📄  Core + PDF      (docling, mineru, pandoc)"
    echo -e "  ${D}── AI Backends ───────────────────────────────${N}"
    echo -e "  ${C} 5${N}  🤖  AnythingLLM     ${D}(OpenAI-compatible, no GPU needed)${N}"
    echo -e "  ${C} 6${N}  ⚙️   Stop vLLM       ${D}(free GPU memory for Ollama)${N}"
    echo -e "  ${C} 7${N}  🧠  LM Studio       ${D}(local desktop server)${N}"
    echo -e "  ${C} 8${N}  🔌  LocalAI         ${D}(OpenAI-compatible API server)${N}"
    echo -e "  ${C} 9${N}  💻  llama.cpp       ${D}(lightweight CPU/GPU inference)${N}"
    echo -e "  ${D}── Manage ────────────────────────────────────${N}"
    echo -e "  ${C}10${N}  ⏹   Stop   — all services"
    echo -e "  ${C}11${N}  🔄  Restart services"
    echo -e "  ${C}12${N}  🌐  Show service URLs"
    echo -e "  ${C}13${N}  📋  View logs"
    echo -e "  ${C}14${N}  🏗️   Build / Rebuild images"
    echo -e "  ${C}15${N}  🖥️   Launch Desktop App"
    echo -e "  ${C}16${N}  📥  Pull embedding models ${D}(nomic, granite, bge-m3, jina)${N}"
    echo -e "  ${C}17${N}  💾  Configure storage   ${D}(change data directory — current: ${_STORAGE_PATH})${N}"
    echo -e "  ${C}18${N}  ⚡  Configure GPU/CPU   ${D}(current: $([ $GPU_MODE -eq 1 ] && echo "GPU" || echo "CPU") mode)${N}"
    echo -e "  ${C} 0${N}  ✖   Exit"
    echo ""
    read -rp "  Enter choice [0-18]: " choice

    case "$choice" in
      1)  cmd_start full        ; pause ;;
      2)  cmd_start core        ; pause ;;
      3)  cmd_start ocr         ; pause ;;
      4)  cmd_start pdf         ; pause ;;
      5)  cmd_start anythingllm ; pause ;;
      6)  cmd_start vllm        ; pause ;;
      7)  cmd_start lmstudio    ; pause ;;
      8)  cmd_start localai     ; pause ;;
      9)  cmd_start llamacpp    ; pause ;;
      10) cmd_stop              ; pause ;;
      11)
        echo -e "\n  ${ARROW} Restart which profile? [full/core/ocr/pdf/anythingllm/vllm/lmstudio/localai/llamacpp] (default: full):"
        read -rp "  > " rmode
        cmd_restart "${rmode:-full}"; pause ;;
      12) show_urls        ; pause ;;
      13) cmd_logs         ; pause ;;
      14) cmd_build        ; pause ;;
      15) cmd_desktop      ; pause ;;
      16) cmd_pull_embed   ; pause ;;
      17) configure_storage; pause ;;
      18) configure_gpu_mode; pause ;;
      0)  echo -e "\n  ${D}Bye!${N}\n"; exit 0 ;;
      *)  echo -e "\n  ${R}Invalid choice.${N}"; sleep 1 ;;
    esac
  done
}

pause() {
  echo ""
  read -rp "  Press Enter to return to menu…" _
}

# ── Entrypoint ─────────────────────────────────────────────────────────────────
case "${1:-menu}" in
  start)              cmd_start   "${2:-full}" ;;
  stop)               cmd_stop    "${2:-}" ;;
  restart)            cmd_restart "${2:-full}" ;;
  status)             header; show_status ;;
  urls)               header; show_urls ;;
  logs)               cmd_logs    "${2:-}" ;;
  build)              cmd_build ;;
  desktop)            cmd_desktop ;;
  pull-embed-models)  cmd_pull_embed ;;
  configure-storage)  configure_storage ;;
  configure-gpu)      configure_gpu_mode ;;
  menu|*)             menu ;;
esac
