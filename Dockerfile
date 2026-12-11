# syntax=docker/dockerfile:1
# pi-harness — multi-stage build. Builds the server (tsc) + frontend (vite),
# then runs a slim runtime image. `docker compose up -d` = one-command deploy
# with auto-restart on boot (`restart: unless-stopped`).
#
FROM node:22-bookworm-slim AS base
WORKDIR /app
# Both dependency installs need node-gyp on Linux (node-pty has no Linux
# prebuild). git is also required by the runtime's SCM and native tools.
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates python3 make g++ git \
    && rm -rf /var/lib/apt/lists/*

FROM base AS build
COPY package.json package-lock.json ./
COPY scripts/check-lockfile.mjs ./scripts/check-lockfile.mjs
RUN npm run check:lockfile && npm ci
COPY . .
RUN npm run build

FROM base
ENV NODE_ENV=production
COPY package.json package-lock.json ./
COPY scripts/check-lockfile.mjs ./scripts/check-lockfile.mjs
RUN npm run check:lockfile && npm ci --omit=dev
COPY runtime ./runtime
ENV PI_WEB_OMP_CACHE_DIR=/opt/omp-runtime
RUN node --input-type=module -e 'import {ensureOmp} from "#omp-runtime"; await ensureOmp(process.env.PI_WEB_OMP_CACHE_DIR)' \
    && chown -R node:node /opt/omp-runtime
COPY --from=build /app/assets/notebook ./assets/notebook
COPY --from=build /app/dist ./dist
COPY --from=build /app/web/dist ./web/dist
ENV PORT=8787
# Persist OMP profiles and workbench data across image upgrades.
ENV PI_WEB_OMP_HOME=/data/omp-home \
    PI_WEB_DATA_DIR=/data/pi-harness \
    PI_WEB_CWD=/workspace
RUN mkdir -p /data/omp-home /data/pi-harness /workspace \
    && chown -R node:node /data /workspace
EXPOSE 8787
VOLUME ["/data"]
USER node
CMD ["node", "dist/server/index.js"]
