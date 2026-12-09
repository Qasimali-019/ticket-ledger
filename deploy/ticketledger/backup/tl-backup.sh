#!/usr/bin/env bash
# TicketLedger nightly backup: pg_dump -> age (only the PUBLIC key is on this server) -> Google Drive.
# Touches only the TicketLedger Postgres container; Siratal is never involved.
#
# Install: /root/tl-backup/{tl-backup.sh, tl-restore-test.sh, backup.pub}, the rclone remote
# "gdrive" (scope drive.file: rclone sees only the files it created), packages `age` and `rclone`.
# Run: TL_STACK=<stack name> /root/tl-backup/tl-backup.sh
set -euo pipefail
umask 077
STACK="${TL_STACK:?set TL_STACK to the stack name (docker stack ls)}"
DB=ticketledger
OUT=/root/tl-backups
REMOTE="gdrive:TicketLedger-backups"
KEEP_DAYS=30
TS=$(date -u +%Y%m%dT%H%MZ)

C=$(docker ps -q -f "name=${STACK}_postgres" | head -n1)
[ -n "$C" ] || { echo "$(date -u +%FT%TZ) FAIL TicketLedger postgres is not running" >&2; exit 1; }

mkdir -p "$OUT"
F="$OUT/tl-${DB}-${TS}.dump.age"
docker exec "$C" pg_dump -U tl_admin -d "$DB" -Fc | age -R /root/tl-backup/backup.pub > "$F.part"
[ -s "$F.part" ] || { rm -f "$F.part"; echo "$(date -u +%FT%TZ) FAIL empty backup" >&2; exit 1; }
mv "$F.part" "$F"

rclone copy "$F" "$REMOTE" --retries 3
# Proof the upload is there with the same size, otherwise fail loudly
REMOTE_SIZE=$(rclone size "$REMOTE/$(basename "$F")" --json | sed -E 's/.*"bytes":([0-9]+).*/\1/')
LOCAL_SIZE=$(stat -c %s "$F")
[ "$REMOTE_SIZE" = "$LOCAL_SIZE" ] || { echo "$(date -u +%FT%TZ) FAIL upload size $REMOTE_SIZE != $LOCAL_SIZE" >&2; exit 1; }

# Retention: 30 days on Drive, 7 days of local copies (Drive is the real backup)
rclone delete "$REMOTE" --min-age "${KEEP_DAYS}d" --include "tl-${DB}-*.dump.age"
find "$OUT" -name "tl-${DB}-*.dump.age" -mtime +7 -delete
echo "$(date -u +%FT%TZ) OK $(basename "$F") ${LOCAL_SIZE} bytes -> $REMOTE"
