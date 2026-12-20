ARG LIBRARY=docker.io/library
FROM ${LIBRARY}/node:22-bookworm-slim AS build
WORKDIR /src/web
COPY web/package.json web/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY contract/generated/ts/ /src/contract/generated/ts/
COPY web/ ./
ARG BRAIN_VERSION=local
RUN npm run build && printf '%s\n' "$BRAIN_VERSION" > dist/release.txt

FROM ${LIBRARY}/caddy:2.10.2-alpine
ARG BRAIN_VERSION=local
LABEL org.opencontainers.image.revision=$BRAIN_VERSION
COPY infra/web.Caddyfile /etc/caddy/Caddyfile
COPY --from=build /src/web/dist/ /srv/
EXPOSE 8081
