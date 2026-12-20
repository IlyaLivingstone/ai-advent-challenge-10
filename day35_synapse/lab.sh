#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")"

# Do not inherit a remote endpoint or .env/Compose overrides from another day.
context=${DAY35_DOCKER_CONTEXT:-desktop-linux}
unset DOCKER_HOST DOCKER_CONTEXT COMPOSE_FILE COMPOSE_ENV_FILES COMPOSE_PROFILES COMPOSE_PROJECT_NAME
unset DAY35_IMAGE_LIBRARY DAY35_VECTOR_IMAGE
endpoint=$(docker context inspect "$context" --format '{{.Endpoints.docker.Host}}')
[[ $endpoint == unix:///* ]] || { printf 'Day 35 requires a local Unix Docker endpoint\n' >&2; exit 2; }
files=(-f compose.yaml)
while true; do
  case ${1:-} in
    --bge) files+=(-f compose.bge.yaml) ;;
    --host-web) files+=(-f compose.host-web.yaml) ;;
    --mirror) export DAY35_IMAGE_LIBRARY=mirror.gcr.io/library DAY35_VECTOR_IMAGE=mirror.gcr.io/pgvector/pgvector:0.8.1-pg16 ;;
    *) break ;;
  esac
  shift
done
exec docker --context "$context" compose --env-file /dev/null -p day35-synapse "${files[@]}" "$@"
