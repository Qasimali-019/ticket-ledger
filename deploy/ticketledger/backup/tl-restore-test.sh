#!/usr/bin/env bash
# Restore test: takes the newest backup from Google Drive, decrypts it with the age PRIVATE key you paste (kept only
# in memory, never written to disk) and restores it into a THROWAWAY Postgres container with no network.
# The real TicketLedger database and Siratal are never touched. The throwaway container is removed at the end.
# Run: /root/tl-backup/tl-restore-test.sh
set -euo pipefail
umask 077
REMOTE="gdrive:TicketLedger-backups"
WORK=$(mktemp -d /root/tl-restore-test.XXXXXX)
NAME="tl-restore-test-$$"
cleanup() { docker rm -f "$NAME" >/dev/null 2>&1 || true; rm -rf "$WORK"; }
trap cleanup EXIT

LATEST=$(rclone lsf "$REMOTE" --include "tl-ticketledger-*.dump.age" | sort | tail -n1)
[ -n "$LATEST" ] || { echo "no backup found on $REMOTE" >&2; exit 1; }
echo "newest backup: $LATEST"
rclone copy "$REMOTE/$LATEST" "$WORK"

echo "Paste the age PRIVATE key line (AGE-SECRET-KEY-1...), then press Enter:"
read -rs AGE_KEY
docker run -d --name "$NAME" --network none -e POSTGRES_PASSWORD=restore-test postgres:16-alpine >/dev/null
age -d -i <(printf '%s\n' "$AGE_KEY") "$WORK/$LATEST" > "$WORK/restore.dump"
unset AGE_KEY
for i in $(seq 1 30); do docker exec "$NAME" pg_isready -U postgres >/dev/null 2>&1 && break; sleep 1; done
docker exec "$NAME" createdb -U postgres restored
docker exec -i "$NAME" pg_restore -U postgres -d restored --no-owner < "$WORK/restore.dump"
echo "tables restored: $(docker exec "$NAME" psql -U postgres -d restored -Atc "select count(*) from information_schema.tables where table_schema='public'")"
docker exec "$NAME" psql -U postgres -d restored -c 'select (select count(*) from "User") as users, (select count(*) from "Company") as companies, (select count(*) from "Event") as events, (select count(*) from "Ticket") as tickets'
echo "Restore test OK (throwaway container removed)."
