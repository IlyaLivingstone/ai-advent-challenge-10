ARG LIBRARY=docker.io/library
FROM ${LIBRARY}/caddy:2.10.2-alpine
COPY --chmod=0644 infra/Caddyfile /etc/caddy/Caddyfile
