#!/usr/bin/env bash
set -euo pipefail

BACKUP_DIR="/home/ubuntu/backups/money-tracker-db"
CONTAINER_NAME="money-tracker-db"
DB_NAME="money_tracker"
RETENTION_DAYS=14
TIMESTAMP=$(date +"%Y-%m-%d_%H-%M-%S")
BACKUP_FILE="${BACKUP_DIR}/${DB_NAME}_${TIMESTAMP}.sql.gz"

mkdir -p "${BACKUP_DIR}"

# Ambil MYSQL_ROOT_PASSWORD langsung dari environment container MySQL
docker exec "${CONTAINER_NAME}" sh -c 'exec mysqldump -uroot -p"$MYSQL_ROOT_PASSWORD" --single-transaction --routines --triggers "'"${DB_NAME}"'"' \
  | gzip > "${BACKUP_FILE}"

# Hapus backup lebih lama dari RETENTION_DAYS hari
find "${BACKUP_DIR}" -type f -name "*.sql.gz" -mtime +"${RETENTION_DAYS}" -delete

echo "[Backup] Sukses: ${BACKUP_FILE}"
