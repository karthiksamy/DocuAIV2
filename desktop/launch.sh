#!/usr/bin/env bash
# ============================================================
#  DocuAI Desktop — Launcher
#  Checks dependencies, installs if needed, then starts the app.
# ============================================================
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

G='\033[0;32m'; Y='\033[1;33m'; R='\033[0;31m'; C='\033[0;36m'
W='\033[1;37m'; D='\033[2m'; N='\033[0m'
TICK="${G}✔${N}"; CROSS="${R}✖${N}"; ARROW="${C}▶${N}"

echo ""
echo -e "  ${C}╔═══════════════════════════════╗${N}"
echo -e "  ${C}║     DocuAI Desktop Uploader   ║${N}"
echo -e "  ${C}╚═══════════════════════════════╝${N}"
echo ""

# ── 1. Node.js ─────────────────────────────────────────────────────────────────
if ! command -v node &>/dev/null; then
  echo -e "  ${CROSS} Node.js not found."
  echo -e "  ${ARROW} Installing Node.js LTS…\n"
  curl -fsSL https://deb.nodesource.com/setup_lts.x | sudo -E bash - >/dev/null 2>&1
  sudo apt-get install -y nodejs >/dev/null 2>&1
  echo -e "  ${TICK} Node.js $(node --version) installed."
else
  echo -e "  ${TICK} Node.js $(node --version)"
fi

# ── 2. System dependencies for Electron ────────────────────────────────────────
_missing_libs=false
for lib in libgtk-3-0 libgbm1 libnss3 libasound2; do
  dpkg -s "$lib" &>/dev/null || { _missing_libs=true; break; }
done

if $_missing_libs; then
  echo -e "  ${ARROW} Installing Electron display libraries…"
  sudo apt-get install -y -qq libgtk-3-0 libgconf-2-4 libxss1 libnss3 libasound2 libdrm2 libgbm1 2>/dev/null || true
  echo -e "  ${TICK} Display libraries ready."
fi

# ── 3. npm dependencies ────────────────────────────────────────────────────────
cd "$SCRIPT_DIR"

if [[ ! -d "node_modules" ]]; then
  echo -e "  ${ARROW} Installing npm packages (first run — may take a minute)…"
  npm install --silent
  echo -e "  ${TICK} Dependencies installed."
else
  # Quick check if package.json changed since last install
  if [[ "package.json" -nt "node_modules/.package-lock.json" ]] 2>/dev/null; then
    echo -e "  ${ARROW} package.json changed — updating dependencies…"
    npm install --silent
    echo -e "  ${TICK} Dependencies updated."
  else
    echo -e "  ${TICK} Dependencies up to date."
  fi
fi

# ── 4. Display server check ────────────────────────────────────────────────────
if [[ -z "${DISPLAY:-}" && -z "${WAYLAND_DISPLAY:-}" ]]; then
  # Try to set DISPLAY for X11 environments
  export DISPLAY="${DISPLAY:-:0}"
  echo -e "  ${Y}⚠${N}  No DISPLAY set — trying ${DISPLAY}. If the app doesn't open, run:"
  echo -e "     ${D}export DISPLAY=:0  &&  ./launch.sh${N}"
fi

# ── 5. Launch ──────────────────────────────────────────────────────────────────
echo ""
echo -e "  ${ARROW} Launching DocuAI Desktop…"
echo -e "  ${D}(Close this terminal or press Ctrl+C to quit)${N}"
echo ""

# Suppress Electron sandbox noise on some Linux distros
exec npm start 2>/dev/null || npm start
