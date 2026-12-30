# syntax=docker/dockerfile:1

FROM node:20-bookworm-slim AS production
ENV NODE_ENV=production \
    AUTH_DIR=/app/auth \
    PAIRING_WEB_ENABLED=manual \
    NODE_OPTIONS="--max-old-space-size=384 --expose-gc"
WORKDIR /app

RUN apt-get update \
    && apt-get install -y --no-install-recommends ffmpeg ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && ffmpeg -version | head -n 1 \
    && ffprobe -version | head -n 1 \
    && mkdir -p /app/auth /app/data /app/temp /app/tmp \
    && chown -R node:node /app/auth /app/data /app/temp /app/tmp

COPY package*.json ./
RUN npm install --omit=dev --no-audit --no-fund \
    && npm cache clean --force
COPY --chown=node:node . .

# HostKB should keep this volume attached and writable for the node user.
VOLUME ["/app/auth"]
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=8s --start-period=45s --retries=3 \
    CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
USER node
CMD ["npm", "start"]
