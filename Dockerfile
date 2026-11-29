# syntax=docker/dockerfile:1
# Dependency stages can be prepared before the final source snapshot is ready.
FROM node:26.13.1-bookworm-slim AS runtime-base
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates chromium fonts-dejavu-core \
    && rm -rf /var/lib/apt/lists/*

# Build on the target architecture: native PDF/image dependencies are not portable.
FROM node:26.13.1-bookworm-slim AS build-deps
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1 \
    PUPPETEER_SKIP_DOWNLOAD=true \
    NODE_OPTIONS=--max-old-space-size=3072
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates python3 make g++ \
    && rm -rf /var/lib/apt/lists/*
FROM build-deps AS build
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run plugins:setup
RUN npm run build \
    && node scripts/smoke-provider-runtime.mjs \
    && node scripts/build-server.mjs

FROM runtime-base AS runtime
LABEL org.opencontainers.image.source="https://github.com/mmr94/learnharness" \
    org.opencontainers.image.licenses="AGPL-3.0-only"
WORKDIR /app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    HOSTNAME=0.0.0.0 \
    PORT=3000 \
    LH_DATA_DIR=/profile/data \
    LH_AUTH_FILE=/profile/auth.json \
    CHROME_PATH=/usr/bin/chromium \
    XDG_CACHE_HOME=/tmp/learnharness-cache \
    XDG_CONFIG_HOME=/tmp/learnharness-config
COPY --from=build --chown=node:node /app/.next/standalone ./
COPY --from=build --chown=node:node /app/LICENSE ./LICENSE
COPY --chown=node:node deploy/entrypoint.sh ./deploy/entrypoint.sh
COPY --from=build --chown=node:node /app/scripts/oauth-relay.mjs ./scripts/oauth-relay.mjs
USER node
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s --retries=3 \
    CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/settings').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["sh", "/app/deploy/entrypoint.sh"]
