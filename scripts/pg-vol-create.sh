#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
# pg-vol-create.sh — one-time setup of the LUKS-encrypted PostgreSQL volume
#
# Usage: sudo bash scripts/pg-vol-create.sh [SIZE_MB]
#   SIZE_MB   Container file size in MB (default: 4096 = 4 GB)
#
# What it does:
#   1. Creates a sparse file at data/postgres.enc
#   2. Formats it as a LUKS2 container (you choose the passphrase)
#   3. Creates an ext4 filesystem inside
#   4. Mounts it at data/postgres (the PostgreSQL bind-mount path)
#   5. Sets ownership to UID/GID 999 (the postgres user inside the container)
#
# After this runs, start Docker normally:
#   docker compose up -d
#
# To lock the volume after stopping Docker:
#   sudo bash scripts/pg-vol-close.sh
# ─────────────────────────────────────────────────────────────────────────────

set -euo pipefail

ENC_FILE="data/postgres.enc"
MAPPER="docuai_pgvol"
MOUNT_POINT="data/postgres"
SIZE_MB="${1:-4096}"

# ── Pre-flight checks ─────────────────────────────────────────────────────────
if [[ "$(id -u)" -ne 0 ]]; then
    echo "ERROR: must run as root — sudo bash $0"; exit 1
fi

command -v cryptsetup >/dev/null 2>&1 || {
    echo "ERROR: cryptsetup not found."
    echo "       Install it:  sudo apt-get install -y cryptsetup"
    exit 1
}

if [[ -f "$ENC_FILE" ]]; then
    echo "ERROR: $ENC_FILE already exists."
    echo "       Remove it first if you want to recreate: sudo rm $ENC_FILE"
    exit 1
fi

# ── Create container file ─────────────────────────────────────────────────────
echo "Creating ${SIZE_MB} MB container at ${ENC_FILE} ..."
mkdir -p data
# fallocate is faster than dd when the filesystem supports it
fallocate -l "${SIZE_MB}M" "$ENC_FILE" 2>/dev/null \
    || dd if=/dev/urandom of="$ENC_FILE" bs=1M count="$SIZE_MB" status=progress

# ── LUKS format ───────────────────────────────────────────────────────────────
echo ""
echo "Formatting as LUKS2 container."
echo "You will be asked to choose and confirm a passphrase."
echo "Store it securely — there is no recovery without it."
echo ""
cryptsetup luksFormat \
    --type luks2 \
    --hash   sha512 \
    --key-size 512 \
    --iter-time 5000 \
    "$ENC_FILE"

# ── Open and format filesystem ────────────────────────────────────────────────
echo ""
echo "Opening container (enter passphrase again) ..."
cryptsetup open "$ENC_FILE" "$MAPPER"

echo "Creating ext4 filesystem ..."
mkfs.ext4 -q -L docuai-pgdata /dev/mapper/"$MAPPER"

# ── Mount ─────────────────────────────────────────────────────────────────────
mkdir -p "$MOUNT_POINT"
mount /dev/mapper/"$MAPPER" "$MOUNT_POINT"

# PostgreSQL inside the pgvector/pgvector:pg16 Docker image runs as UID 999
chown 999:999 "$MOUNT_POINT"
chmod 700 "$MOUNT_POINT"

echo ""
echo "✓ Encrypted volume ready at ${MOUNT_POINT}"
echo ""
echo "  Next steps:"
echo "    docker compose up -d          ← start services"
echo "    sudo bash scripts/pg-vol-close.sh  ← lock volume after docker compose down"
echo ""
echo "  Each subsequent start:"
echo "    sudo bash scripts/pg-vol-open.sh  ← unlock before docker compose up"
