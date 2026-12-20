ARG LIBRARY=docker.io/library
FROM ${LIBRARY}/caddy:2.10.2-alpine
ARG BRAIN_VERSION=local
LABEL org.opencontainers.image.revision=$BRAIN_VERSION
COPY infra/web.Caddyfile /etc/caddy/Caddyfile
COPY --from=day35_site / /srv/
RUN test -s /srv/index.html && test -s /srv/sw.js && printf '%s\n' "$BRAIN_VERSION" > /srv/release.txt
EXPOSE 8081
