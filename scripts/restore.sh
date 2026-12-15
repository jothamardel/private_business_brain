#!/usr/bin/env bash
set -euo pipefail

if [ "$#" -lt 1 ]; then
  echo "Usage: $0 <path-to-backup.dump|backup.dump.enc>" >&2
  exit 1
fi

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TARGET_INPUT="$1"
if [ ! -f "$TARGET_INPUT" ] && [ -f "$ROOT_DIR/$TARGET_INPUT" ]; then
  TARGET_FILE="$ROOT_DIR/$TARGET_INPUT"
else
  TARGET_FILE="$TARGET_INPUT"
fi

if [ ! -f "$TARGET_FILE" ]; then
  echo "[pbb-restore] ERROR: Backup file not found: $TARGET_INPUT" >&2
  exit 1
fi

CHECKSUM_FILE="${TARGET_FILE}.sha256"
if [ ! -f "$CHECKSUM_FILE" ]; then
  echo "[pbb-restore] ERROR: Checksum file missing: $CHECKSUM_FILE" >&2
  exit 1
fi

if [ -f "$ROOT_DIR/.env" ]; then
  set -a
  # shellcheck disable=SC1091
  . "$ROOT_DIR/.env"
  set +a
fi

POSTGRES_USER="${POSTGRES_USER:-pbb_admin}"
POSTGRES_DB="${POSTGRES_DB:-private_business_brain}"
DATABASE_URL="${DATABASE_URL:-postgresql://${POSTGRES_USER}:change_me_in_production@localhost:5432/${POSTGRES_DB}}"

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

EXPECTED_HASH="$(awk '{print $1}' "$CHECKSUM_FILE")"
ACTUAL_HASH="$(compute_sha256 "$TARGET_FILE")"

if [ "$EXPECTED_HASH" != "$ACTUAL_HASH" ]; then
  echo "[pbb-restore] ERROR: SHA-256 verification failed!" >&2
  echo "  Expected: $EXPECTED_HASH" >&2
  echo "  Actual  : $ACTUAL_HASH" >&2
  exit 1
fi
echo "[pbb-restore] SHA-256 checksum verified ($ACTUAL_HASH)."

TEMP_DUMP=""
cleanup() {
  if [ -n "$TEMP_DUMP" ] && [ -f "$TEMP_DUMP" ]; then
    rm -f "$TEMP_DUMP"
  fi
}
trap cleanup EXIT

RESTORE_SOURCE="$TARGET_FILE"
if [[ "$TARGET_FILE" == *.enc ]]; then
  if [ -z "${BACKUP_PASSPHRASE:-}" ]; then
    echo "[pbb-restore] ERROR: Encrypted backup requires BACKUP_PASSPHRASE to be set." >&2
    exit 1
  fi
  echo "[pbb-restore] Decrypting AES-256-CBC backup..."
  TEMP_DUMP="$(mktemp "${TMPDIR:-/tmp}/pbb_restore_XXXXXX.dump")"
  export BACKUP_PASSPHRASE
  openssl enc -d -aes-256-cbc -pbkdf2 -iter 100000 \
    -pass env:BACKUP_PASSPHRASE \
    -in "$TARGET_FILE" \
    -out "$TEMP_DUMP"
  RESTORE_SOURCE="$TEMP_DUMP"
fi

use_docker_db() {
  command -v docker >/dev/null 2>&1 \
    && docker compose -f "$ROOT_DIR/docker-compose.yml" ps --status running --services 2>/dev/null | grep -qx "db"
}

echo "[pbb-restore] Restoring database from $RESTORE_SOURCE..."
if use_docker_db; then
  echo "[pbb-restore] Using running Docker Compose 'db' service..."
  docker compose -f "$ROOT_DIR/docker-compose.yml" exec -T db \
    pg_restore --clean --if-exists --no-owner --no-privileges -U "$POSTGRES_USER" -d "$POSTGRES_DB" < "$RESTORE_SOURCE"
  echo "[pbb-restore] Verifying restored row counts:"
  docker compose -f "$ROOT_DIR/docker-compose.yml" exec -T db \
    psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c \
    "SELECT (SELECT COUNT(*) FROM documents) AS documents, (SELECT COUNT(*) FROM document_chunks) AS document_chunks, (SELECT COUNT(*) FROM query_audit_logs) AS query_audit_logs;"
elif command -v pg_restore >/dev/null 2>&1 && command -v psql >/dev/null 2>&1; then
  echo "[pbb-restore] Using local pg_restore via DATABASE_URL..."
  pg_restore --clean --if-exists --no-owner --no-privileges -d "$DATABASE_URL" "$RESTORE_SOURCE"
  echo "[pbb-restore] Verifying restored row counts:"
  psql "$DATABASE_URL" -c \
    "SELECT (SELECT COUNT(*) FROM documents) AS documents, (SELECT COUNT(*) FROM document_chunks) AS document_chunks, (SELECT COUNT(*) FROM query_audit_logs) AS query_audit_logs;"
else
  echo "[pbb-restore] ERROR: Neither running Docker 'db' service nor local pg_restore/psql found." >&2
  exit 1
fi

echo "[pbb-restore] Restore completed and verified."

