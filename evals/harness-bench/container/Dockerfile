# Build from the explicit file list in build-image.mjs, never the host checkout.
FROM node:22.19.0@sha256:afff6d8c97964a438d2e6a9c96509367e45d8bf93f790ad561a1eaea926303d9 AS dependencies
WORKDIR /opt/pi
COPY package.json package-lock.json ./
COPY scripts/check-lockfile.mjs scripts/
RUN npm run check:lockfile && npm_config_nodedir=/usr/local npm ci --omit=dev --no-fund --no-audit && npm cache clean --force
FROM dependencies AS runtime
ENV NODE_ENV=production PI_OFFLINE=1 PI_SKIP_VERSION_CHECK=1 GIT_CONFIG_NOSYSTEM=1     GIT_TERMINAL_PROMPT=0 NPM_CONFIG_OFFLINE=true PIP_NO_INDEX=1 PYTHONDONTWRITEBYTECODE=1
COPY tests/lib/isolated-server.mjs tests/lib/test-env.mjs tests/lib/
COPY dist/server/ dist/server/
COPY web/dist/ web/dist/
COPY evals/harness-bench/container/*.mjs container/
USER node
CMD ["node", "-e", "setInterval(() => {}, 60000)"]

FROM runtime AS benchmark
COPY evals/harness-bench/lib/build-profile.mjs dist/server/pi/build-profile.mjs
COPY evals/harness-bench/container/profile.mjs dist/server/pi/runtime-profile.js
