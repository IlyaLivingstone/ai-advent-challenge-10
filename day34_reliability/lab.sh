#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")"

usage() {
  printf 'Usage: bash lab.sh [--context nas] before|after [--profile demo|dashboard] <compose command>\n' >&2
  exit 2
}
nas=false
if [[ ${1:-} == --context ]]; then
  [[ ${2:-} == nas ]] || usage
  nas=true
  shift 2
fi
[[ $# -ge 2 && ( $1 == before || $1 == after ) ]] || usage
variant=$1
shift

# No remote endpoint through implicit settings; NAS requires the explicit option.
context=${DAY34_DOCKER_CONTEXT:-desktop-linux}
if $nas; then context=nas; fi
unset DOCKER_HOST DOCKER_CONTEXT COMPOSE_FILE COMPOSE_ENV_FILES COMPOSE_PROFILES COMPOSE_PROJECT_NAME
endpoint=$(docker context inspect "$context" --format '{{.Endpoints.docker.Host}}')
if $nas; then
  [[ $endpoint == ssh://nas-docker ]] || { printf 'Refusing unexpected NAS endpoint\n' >&2; exit 2; }
else
  [[ $endpoint == unix:///* ]] || { printf 'Refusing non-local Docker endpoint\n' >&2; exit 2; }
fi

project=day34-reliability
files=(-f compose.yaml)
if [[ $variant == before ]]; then
  project=day34-before
  files+=(-f baseline/compose.before.yaml)
fi
if $nas; then
  project="day34-nas-${project#day34-}"
fi
exec docker --context "$context" compose --env-file /dev/null -p "$project" "${files[@]}" "$@"
