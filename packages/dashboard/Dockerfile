FROM node:26.15.0-bookworm-slim@sha256:4a5807762790d6e489c993634938788d597859e636be4c5219f4f3690119ba2f AS build
WORKDIR /app
COPY packages/dashboard/package.json packages/dashboard/package-lock.json ./packages/dashboard/
RUN npm ci --prefix packages/dashboard --ignore-scripts
COPY packages/dashboard/ ./packages/dashboard/
COPY packages/core/match-format.js ./packages/core/
COPY prompts/ ./prompts/
COPY baselines/human_stats.json ./baselines/
COPY config/model-aliases.json ./config/
COPY package.json ./
WORKDIR /app/packages/dashboard
RUN npm run build

FROM nginx:1.31.11-alpine@sha256:25a0ee122bb000ec1286aa01f6dd34c8e01fb1a2c730e723398c513093cdc2c8
COPY --from=build /app/packages/dashboard/dist /usr/share/nginx/html
COPY packages/dashboard/nginx.conf /etc/nginx/conf.d/default.conf
EXPOSE 80
