# Releasing a new TicketLedger version

**Normal case (automatic):** push to the `deployment` branch. GitHub builds the images (tags `<sha>` and
`:deployment`) and calls Dokploy's deploy webhook for the TicketLedger stack only. Watch GitHub -> Actions and
Dokploy -> TicketLedger -> ticketledger -> Deployments. Siratal is never involved.

**Exception: the push adds a database migration** (new files under `apps/api/prisma/migrations`). Then the
workflow builds the images but does NOT deploy; do it by hand with the steps below (backup first).

The manual steps below are also the fallback when the webhook is not set up.
Stack name: `ticket-ledeger-ticketledger-ahcz1g` (below: `TL`). Siratal is never touched.

## 1. Build the images (GitHub)
On your PC, from the `deployment` branch with everything pushed:

    git tag tl-<n>            # next number: tl-2, tl-3, ...
    git push origin tl-<n>

Wait for the green run in GitHub -> Actions -> ticketledger-images. The image tag is the first 12 characters
of the commit: `git rev-parse --short=12 HEAD`.

## 2. Pull the images onto the server
Classic GitHub token with only `read:packages` (github.com/settings/tokens/new?scopes=read:packages), 7 days:

    read -rs GHCR_TOKEN                      # paste the token, Enter
    echo "$GHCR_TOKEN" | docker login ghcr.io -u Qasimali-019 --password-stdin
    docker pull ghcr.io/qasimali-019/ticketledger-api:<tag>
    docker pull ghcr.io/qasimali-019/ticketledger-web:<tag>
    docker logout ghcr.io; unset GHCR_TOKEN

## 3. Backup (always) and migration (only if the release adds files under apps/api/prisma/migrations)

    TL_STACK=$TL /root/tl-backup/tl-backup.sh          # must print OK
    # only with new migrations, and only after the OK above:
    docker service scale -d ${TL}_api=0
    # in Dokploy: change the migrate image tag to <tag>, Save, Deploy; then
    docker service scale -d ${TL}_migrate=1
    docker service logs --raw ${TL}_migrate | tail -15  # "All migrations have been successfully applied."
    docker service scale -d ${TL}_migrate=0

## 4. Deploy
In Dokploy (TicketLedger -> ticketledger -> General): change the three image tags (migrate, api, web) to
`<tag>`, Save, Deploy. Copy the same text into `deploy/ticketledger/docker-stack.yml` and push, so the repo
matches the server.

## 5. Check

    docker service ls --filter name=$TL                 # api 1/1, web 1/1, postgres 1/1, migrate 0/0
    docker service logs --raw ${TL}_api 2>&1 | tail -20 # "Deployment: production", no ❌
    free -h                                             # available stays above ~2 GB

## Roll back
Put the previous tag back in Dokploy and Deploy. If a migration ran, restore the backup from step 3 into a NEW
database first (never over the live one) and switch only after checking; ask before doing this.
