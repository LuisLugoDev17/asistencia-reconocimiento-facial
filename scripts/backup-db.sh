#!/usr/bin/env bash
set -euo pipefail

DB_PATH="${DB_PATH:-/var/lib/asistencia/asistencia.db}"
BACKUP_DIR="${BACKUP_DIR:-/var/backups/asistencia}"

mkdir -p "$BACKUP_DIR"
STAMP=$(date -u +"%Y%m%d_%H%M%S")
OUT_FILE="${BACKUP_DIR}/asistencia_${STAMP}.db"

sqlite3 "$DB_PATH" ".backup '${OUT_FILE}'"
gzip -f "$OUT_FILE"
find "$BACKUP_DIR" -name "*.db.gz" -mtime +30 -delete

echo "Backup completado: ${OUT_FILE}.gz"
