#!/bin/sh
# entrypoint.sh — fixes volume-mount ownership then drops to appuser.
# Runs as root so it can chown directories created by Docker or other users.
# Works on any machine regardless of host user UID/GID.
set -e

fix_dir() {
    dir="$1"
    mkdir -p "$dir"
    chown -R appuser:appuser "$dir" 2>/dev/null \
        || chmod -R 777 "$dir"
}

# Fix every directory that Docker may have created as root via bind-mounts.
# Order matters: fix parent before child so traversal works.
fix
fix_dir "/app/models"
fix_dir "${HF_HOME:-/app/models/huggingface}"
fix_dir "${UPLOAD_DIR:-/app/uploads}"
fix_dir "/models"

# Drop privileges and hand off to the service command (CMD).
# Prefer gosu (clean exec); fall back to su (always available on Linux).
if command -v gosu >/dev/null 2>&1; then
    exec gosu appuser "$@"
else
    exec su -s /bin/sh appuser -c 'exec "$0" "$@"' -- "$@"
fi
