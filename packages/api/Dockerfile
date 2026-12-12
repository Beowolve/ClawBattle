FROM node:26.14.0-bookworm-slim@sha256:c54438ba7af5c051f986abcbd084d07111a0c442343f3c27941806a4dddcb57c
COPY docker/debian-snapshot.sources /etc/apt/sources.list.d/debian.sources
RUN --mount=type=bind,source=docker/install-chromium.sh,target=/tmp/install-chromium.sh \
    sh /tmp/install-chromium.sh
ENV PUPPETEER_EXECUTABLE_PATH=/usr/bin/chromium
WORKDIR /app
COPY packages/api/package.json packages/api/package-lock.json ./packages/api/
COPY packages/core/package.json packages/core/package-lock.json ./packages/core/
RUN npm ci --prefix packages/api --omit=dev --ignore-scripts \
    && npm ci --prefix packages/core --omit=dev --ignore-scripts
COPY packages/ ./packages/
CMD ["node", "packages/api/server.js"]
