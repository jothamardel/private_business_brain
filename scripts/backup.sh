#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

if [ -f "$ROOT_DIR/.env" ]; then
  set -a
  # shellcheck disable=SC1091
  . "$ROOT_DIR/.env"
  set +a
fi

POSTGRES_USER="${POSTGRES_USER:-pbb_admin}"
POSTGRES_DB="${POSTGRES_DB:-private_business_brain}"
DATABASE_URL="${DATABASE_URL:-postgresql://${POSTGRES_USER}:change_me_in_production@localhost:5432/${POSTGRES_DB}}"
BACKUP_DIR="$ROOT_DIR/backups"
TIMESTAMP="$(date +%Y%m%d_%H%M%S)"
DUMP_FILE="$BACKUP_DIR/pbb_${TIMESTAMP}.dump"

mkdir -p "$BACKUP_DIR"

compute_sha256() {
  local file="$1"
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$file" | awk '{print $1}'
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$file" | awk '{print $1}'
  else
    openssl dgst -sha256 "$file" | awk '{print $NF}'
  fi
}

use_docker_db() {
  command -v docker >/dev/null 2>&1 \
    && docker compose ps --status running --services 2>/dev/null | grep -qx "db"
}

echo "[pbb-backup] Starting PostgreSQL custom-format backup..."
if use_docker_db; then
  echo "[pbb-backup] Using running Docker Compose 'db' service..."
  docker compose exec -T db pg_dump -Fc -U "$POSTGRES_USER" -d "$POSTGRES_DB" > "$DUMP_FILE"
elif command -v pg_dump >/dev/null 2>&1; then
  echo "[pbb-backup] Using local pg_dump via DATABASE_URL..."
  pg_dump -Fc "$DATABASE_URL" > "$DUMP_FILE"
else
  echo "[pbb-backup] ERROR: Neither running Docker 'db' service nor local pg_dump found." >&2
  exit 1
fi

ARTIFACT="$DUMP_FILE"
if [ -n "${BACKUP_PASSPHRASE:-}" ]; then
  echo "[pbb-backup] Encrypting backup with AES-256-CBC (PBKDF2)..."
  ENC_FILE="${DUMP_FILE}.enc"
  export BACKUP_PASSPHRASE
  openssl enc -aes-256-cbc -pbkdf2 -iter 100000 -salt \
    -pass env:BACKUP_PASSPHRASE \
    -in "$DUMP_FILE" \
    -out "$ENC_FILE"
  rm -f "$DUMP_FILE"
  ARTIFACT="$ENC_FILE"
fi

HASH="$(compute_sha256 "$ARTIFACT")"
ARTIFACT_NAME="$(basename "$ARTIFACT")"
CHECKSUM_FILE="${ARTIFACT}.sha256"
printf "%s  %s\n" "$HASH" "$ARTIFACT_NAME" > "$CHECKSUM_FILE"

echo "[pbb-backup] Backup complete:"
echo "  Artifact : $ARTIFACT"
echo "  Checksum : $CHECKSUM_FILE ($HASH)"

