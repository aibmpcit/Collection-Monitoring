#!/bin/sh
# Daily database backups for the Compose deployment.
# - One backup when the container starts (so every deploy leaves a fresh copy), then one a day at
#   BACKUP_HOUR (server's TZ, default Asia/Manila 01:00).
# - Files: /backups/collection_monitoring-YYYYMMDD-HHMMSS.sql.gz; older than BACKUP_KEEP_DAYS are deleted.
# - A dump is written to a temporary name and renamed only when complete, so a failed run never
#   leaves a half file that looks like a backup.
# Restore: see docs/BACKUPS.md.
set -u

DB_HOST="${DB_HOST:-db}"
DB_NAME="${DB_NAME:-collection_monitoring}"
DB_USER="${DB_USER:-collection_app}"
BACKUP_DIR="${BACKUP_DIR:-/backups}"
BACKUP_HOUR="${BACKUP_HOUR:-1}"
BACKUP_KEEP_DAYS="${BACKUP_KEEP_DAYS:-14}"
MYSQLDUMP="${MYSQLDUMP:-mysqldump}"
: "${MYSQL_PWD?Set MYSQL_PWD (the database user's password)}"
export MYSQL_PWD

log() { echo "$(date '+%Y-%m-%d %H:%M:%S') backup: $*"; }

backup_once() {
  mkdir -p "$BACKUP_DIR"
  stamp="$(date '+%Y%m%d-%H%M%S')"
  final="$BACKUP_DIR/$DB_NAME-$stamp.sql.gz"
  partial="$final.partial"
  # --single-transaction: a consistent copy without locking the app out (InnoDB).
  # --no-tablespaces: the app user doesn't need the PROCESS privilege.
  status="$partial.status"
  # sh has no pipefail: mysqldump's exit code is saved to a file, and the dump must end with
  # mysqldump's "Dump completed" line, so a dump that failed or stopped halfway is never kept.
  { "$MYSQLDUMP" -h "$DB_HOST" -u "$DB_USER" --single-transaction --no-tablespaces --routines --triggers \
      --set-gtid-purged=OFF --default-character-set=utf8mb4 "$DB_NAME"; echo $? > "$status"; } | gzip -c > "$partial"
  code="$(cat "$status" 2>/dev/null || echo 1)"
  rm -f "$status"
  if [ "$code" = "0" ] && gzip -t "$partial" 2>/dev/null && gzip -dc "$partial" | tail -n 1 | grep -q "Dump completed"; then
    mv "$partial" "$final"
    log "saved $final ($(du -h "$final" | cut -f1))"
  else
    rm -f "$partial"
    log "FAILED: no backup was written"
    return 1
  fi
  # Keep the last BACKUP_KEEP_DAYS days, and never delete the newest backup.
  find "$BACKUP_DIR" -name "$DB_NAME-*.sql.gz" -type f -mtime +"$BACKUP_KEEP_DAYS" ! -path "$final" -print -delete \
    | while read -r old; do log "removed $old"; done
}

seconds_until_next_run() {
  now=$(date +%s)
  next=$(date -d "today $BACKUP_HOUR:00" +%s)
  [ "$next" -le "$now" ] && next=$(date -d "tomorrow $BACKUP_HOUR:00" +%s)
  echo $((next - now))
}

if [ "${1:-}" = "--once" ]; then backup_once; exit $?; fi

log "keeping $BACKUP_KEEP_DAYS days in $BACKUP_DIR; daily at $BACKUP_HOUR:00 ($(date +%Z))"
backup_once || true
while true; do
  sleep "$(seconds_until_next_run)"
  backup_once || true
done
