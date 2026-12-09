# TicketLedger web image (static build behind nginx). Build context: the repository root.
#   docker build -f apps/web/Dockerfile --build-arg VITE_API_URL=same-origin -t ticketledger-web:<sha> .
# Every VITE_* value ends up in the browser bundle: only public values here, never a secret.
FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/web/package.json apps/web/
COPY apps/venue-core/package.json apps/venue-core/
RUN npm ci -w apps/web --include-workspace-root=false
COPY apps/venue-core apps/venue-core
COPY apps/web apps/web
ARG VITE_API_URL=same-origin
ARG VITE_STRIPE_PUBLISHABLE_KEY
ARG VITE_GOOGLE_MAPS_API_KEY
ARG VITE_MEDIA_BASE_URL
RUN npm run build -w apps/web
# Videos are served from R2 when VITE_MEDIA_BASE_URL is set: keep them out of the image (282 MB -> about 4 MB)
RUN if [ -n "$VITE_MEDIA_BASE_URL" ]; then rm -rf "apps/web/dist/web visuals"; fi

FROM nginx:1.27-alpine
# The official image fills ${TRUSTED_PROXY_CIDR} into this template at start (see deploy/ticketledger/docker-stack.yml)
COPY deploy/ticketledger/nginx.conf.template /etc/nginx/templates/default.conf.template
COPY --from=build /app/apps/web/dist /usr/share/nginx/html
