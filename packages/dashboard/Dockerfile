FROM node:22.23.5-bookworm-slim@sha256:e9f565d32859f0cbfb52125eafe8be39390f24dac302dc3cdf566e8ba3ab21ee AS build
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

FROM nginx:1.31.10-alpine@sha256:7fc0fb4af7bf006aeb31aea88069976060f8f0a0a86b667126742cc17f4e31ae
COPY --from=build /app/packages/dashboard/dist /usr/share/nginx/html
COPY packages/dashboard/nginx.conf /etc/nginx/conf.d/default.conf
EXPOSE 80
