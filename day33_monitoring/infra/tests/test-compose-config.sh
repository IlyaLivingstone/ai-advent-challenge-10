#!/bin/sh
# Static validation of the in-place Compose file. Uses only synthetic fixture
# values and never starts a container or contacts Docker daemon.
set -eu
umask 077

if ! docker compose version >/dev/null 2>&1; then
  printf '%s\n' 'Day33 in-place compose config: SKIP (docker compose CLI unavailable)'
  exit 0
fi

here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
infra=$(CDPATH= cd -- "$here/.." && pwd)
compose="$infra/inplace/compose.yaml"
tmp=$(mktemp -d "${TMPDIR:-/tmp}/day33-compose.XXXXXXXX")
trap 'status=$?; trap - EXIT; rm -rf -- "$tmp"; exit "$status"' EXIT
trap 'exit 1' HUP INT TERM

cat > "$tmp/legacy.env" <<'EOF'
POSTGRES_PASSWORD=fixture-db-password
BRAIN_INVITE=fixture-invite
DEEPSEEK_API_KEY=fixture-deepseek-key
BRAIN_SITE=http://:80
BRAIN_BIND=127.0.0.1
BRAIN_HTTP_PORT=18031
BRAIN_HTTPS_PORT=18431
BRAIN_MODEL_HOST_DIR=/opt/second-brain/models
EOF
cat > "$tmp/runtime.env" <<'EOF'
BRAIN_MONITOR_TOKEN=fixture-monitor-token
GRAFANA_ADMIN_PASSWORD=fixture-grafana-password
GRAFANA_PORT=3033
EOF
cat > "$tmp/release.env" <<'EOF'
BRAIN_VERSION=0000000000000000000000000000000000000000
API_IMAGE=ghcr.io/ilyalivingstone/ai-advent-challenge-10/day33-api@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
WEB_IMAGE=ghcr.io/ilyalivingstone/ai-advent-challenge-10/day33-web@sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb
CADDY_IMAGE=ghcr.io/ilyalivingstone/ai-advent-challenge-10/day33-caddy@sha256:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc
PROMETHEUS_IMAGE=ghcr.io/ilyalivingstone/ai-advent-challenge-10/day33-prometheus@sha256:dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd
GRAFANA_IMAGE=ghcr.io/ilyalivingstone/ai-advent-challenge-10/day33-grafana@sha256:eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee
OBSERVER_IMAGE=ghcr.io/ilyalivingstone/ai-advent-challenge-10/day33-observer@sha256:ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff
EOF

project=second-brain
work=$infra/inplace
docker compose -p "$project" --project-directory "$work" -f "$compose" \
  --env-file "$tmp/legacy.env" --env-file "$tmp/runtime.env" --env-file "$tmp/release.env" \
  config --quiet
services=$(
  docker compose -p "$project" --project-directory "$work" -f "$compose" \
    --env-file "$tmp/legacy.env" --env-file "$tmp/runtime.env" --env-file "$tmp/release.env" \
    config --services | sort | tr '\n' ' '
)
[ "$services" = "api caddy db grafana observer prometheus web " ] || {
  printf 'Unexpected services: %s\n' "$services" >&2
  exit 1
}
printf '%s\n' 'Day33 in-place compose config: OK (fixtures only, no containers started)'
