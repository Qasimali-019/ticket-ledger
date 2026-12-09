# TicketLedger API image. Build context: the repository root.
#   docker build -f apps/api/Dockerfile -t ticketledger-api:<sha> .
FROM node:24-bookworm-slim AS deps
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/venue-core/package.json apps/venue-core/
RUN npm ci -w apps/api --include-workspace-root=false
COPY apps/api/prisma apps/api/prisma
RUN cd apps/api && npx prisma generate

FROM node:24-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates tini && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
# The API imports ../../../venue-core/src, so the monorepo layout is kept
COPY apps/venue-core apps/venue-core
COPY apps/api/package.json apps/api/
COPY apps/api/prisma apps/api/prisma
COPY apps/api/src apps/api/src
COPY apps/api/scripts apps/api/scripts
USER node
WORKDIR /app/apps/api
EXPOSE 5000
ENTRYPOINT ["/usr/bin/tini", "--"]
# Migrations never run on start: they are a separate one-off (the stack's `migrate` service), after a verified backup
CMD ["node", "src/server.js"]
