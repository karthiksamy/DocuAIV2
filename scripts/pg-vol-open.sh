#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
# pg-vol-open.sh — unlock and mount the encrypted PostgreSQL volume
#
# Usage: sudo bash scripts/pg-vol-open.sh
#
# Run this BEFORE:  docker compose up -d
# ─────────────────────────────────────────────────────────────────────────────

set -euo pipefail

ENC_FILE="data/postgres.enc"
MAPPER="docuai_pgvol"
MOUNT_POINT="data/postgres"

if [[ "$(id -u)" -ne 0 ]]; then
    echo "ERROR: must run as root — sudo bash $0"; exit 1
fi

if [[ ! -f "$ENC_FILE" ]]; then
    echo "ERROR: $ENC_FILE not found."
    echo "       Run pg-vol-create.sh first to set up the encrypted volume."
    exit 1
fi

# Already mounted — nothing to do
if mountpoint -q "$MOUNT_POINT" 2>/dev/null; then
    echo "✓ Volume already mounted at ${MOUNT_POINT} — nothing to do."
    exit 0
fi

# Open LUKS container if not already open
if [[ ! -e "/dev/mapper/${MAPPER}" ]]; then
    echo "Enter passphrase for ${ENC_FILE}:"
    cryptsetup open "$ENC_FILE" "$MAPPER"
fi

mkdir -p "$MOUNT_POINT"
mount /dev/mapper/"$MAPPER" "$MOUNT_POINT"

echo "✓ Encrypted volume mounted at ${MOUNT_POINT}"
echo "  You can now run:  docker compose up -d"
