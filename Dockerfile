# syntax=docker/dockerfile:1
FROM node:22-bookworm-slim AS build
WORKDIR /app

# Compile native modules once. The browser server never launches Electron.
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates python3 make g++ git \
    && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
COPY scripts/check-lockfile.mjs ./scripts/check-lockfile.mjs
RUN npm run check:lockfile && ELECTRON_SKIP_BINARY_DOWNLOAD=1 npm ci
COPY scripts/clean-server.mjs ./scripts/clean-server.mjs
COPY tsconfig.server.json ./
COPY server ./server
COPY web ./web
RUN npm run build && npm prune --omit=dev

FROM node:22-bookworm-slim
WORKDIR /app
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates git python3 \
    && rm -rf /var/lib/apt/lists/*
COPY package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/web/dist ./web/dist
COPY assets/notebook ./assets/notebook
COPY README.md LICENSE ./
COPY .github/release-notes/v3.0.0.md ./.github/release-notes/
ENV NODE_ENV=production \
    PORT=8787 \
    PI_CODING_AGENT_DIR=/data/pi/agent \
    PI_WEB_DATA_DIR=/data/pi-harness \
    PI_WEB_CWD=/workspace
RUN mkdir -p /data/pi/agent /data/pi-harness /workspace \
    && chown -R node:node /data /workspace
EXPOSE 8787
VOLUME ["/data"]
USER node
CMD ["node", "dist/server/index.js"]
