# Separate account boundary. It never mounts a learning profile or Docker socket.
FROM node:26.13.1-bookworm-slim
LABEL org.opencontainers.image.source="https://github.com/mmr94/learnharness" \
    org.opencontainers.image.licenses="AGPL-3.0-only"
WORKDIR /app
ENV NODE_ENV=production \
    LH_GATEWAY_PORT=4110 \
    LH_PUBLIC_ORIGIN=https://learning.mimtech.fr \
    LH_USERS_FILE=/accounts/users.json \
    LH_SESSIONS_FILE=/state/sessions.json
COPY --chown=node:node gateway ./gateway
COPY --chown=node:node LICENSE ./LICENSE
COPY --chown=node:node app/manifest.ts ./app/manifest.ts
COPY --chown=node:node public/icons ./public/icons
COPY --chown=node:node public/learning-sw.js ./public/learning-sw.js
USER node
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD node -e "fetch('http://127.0.0.1:4110/auth/health',{headers:{Host:'learning.mimtech.fr'}}).then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "gateway/server.mjs"]
