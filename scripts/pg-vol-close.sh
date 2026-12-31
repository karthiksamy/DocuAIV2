#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
# pg-vol-close.sh — unmount and lock the encrypted PostgreSQL volume
#
# Usage: sudo bash scripts/pg-vol-close.sh
#
# Run this AFTER:  docker compose down
# ─────────────────────────────────────────────────────────────────────────────

set -euo pipefail

MAPPER="docuai_pgvol"
MOUNT_POINT="data/postgres"

if [[ "$(id -u)" -ne 0 ]]; then
    echo "ERROR: must run as root — sudo bash $0"; exit 1
fi

if mountpoint -q "$MOUNT_POINT" 2>/dev/null; then
    echo "Unmounting ${MOUNT_POINT} ..."
    umount "$MOUNT_POINT"
else
    echo "  ${MOUNT_POINT} is not mounted — skipping umount."
fi

if [[ -e "/dev/mapper/${MAPPER}" ]]; then
    echo "Locking LUKS container ..."
    cryptsetup close "$MAPPER"
else
    echo "  /dev/mapper/${MAPPER} not open — skipping close."
fi

echo "✓ Encrypted volume locked."
