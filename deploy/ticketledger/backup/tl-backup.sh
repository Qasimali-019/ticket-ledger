#!/usr/bin/env bash
# TicketLedger backup: pg_dump -> age (only the PUBLIC key is on the server) -> R2 bucket ticketledger-backups.
# Touches only the TicketLedger Postgres container; Siratal is never involved.
#
# Install (owner's approval): /root/tl-backup/{tl-backup.sh, backup.pub, rclone.env}, chmod 700 the folder,
# chmod 600 rclone.env. Requires: apt package `age`; the rclone container image (pinned below).
# Usage: tl-backup.sh <database>        e.g. tl-backup.sh ticketledger_staging
set -euo pipefail
umask 077
STACK="${TL_STACK:?set TL_STACK to the stack name (docker stack ls)}"
DB="${1:?database name}"
OUT=/root/tl-backups
RCLONE_IMAGE="rclone/rclone:1.68.2"     # pin; update deliberately
TS=$(date -u +%Y%m%dT%H%MZ)

case "$DB" in ticketledger_staging|ticketledger_prod) ;; *) echo "refusing: unknown database $DB" >&2; exit 2 ;; esac
C=$(docker ps -q -f "name=${STACK}_postgres" | head -n1)
[ -n "$C" ] || { echo "TicketLedger postgres is not running" >&2; exit 1; }

mkdir -p "$OUT"
F="$OUT/tl-${DB}-${TS}.dump.age"
docker exec "$C" pg_dump -U tl_admin -d "$DB" -Fc | age -R /root/tl-backup/backup.pub > "$F.part"
[ -s "$F.part" ] || { rm -f "$F.part"; echo "empty backup" >&2; exit 1; }
mv "$F.part" "$F"
sha256sum "$F" > "$F.sha256"

docker run --rm --env-file /root/tl-backup/rclone.env -v "$OUT":/data:ro "$RCLONE_IMAGE" \
  copy /data "r2:ticketledger-backups/postgres/${DB}" --include "tl-${DB}-${TS}.*"

# Local copies are a convenience only: R2 and the owner's PC hold the real backups
find "$OUT" -name "tl-${DB}-*.dump.age*" -mtime +7 -delete
echo "OK $F $(stat -c %s "$F") bytes, uploaded to r2:ticketledger-backups/postgres/${DB}"
