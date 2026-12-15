#!/usr/bin/env bash
# Source from another infra script. Compose always addresses the same project.
project_dir=$(cd -- "${BRAIN_COMPOSE_DIR:-$(dirname -- "${BASH_SOURCE[0]}")/..}" && pwd -P)

brain_compose() {
  local config=(--project-name second-brain --env-file "${BRAIN_ENV_FILE:-$project_dir/.env}" -f "$project_dir/compose.yaml")
  if [[ -n ${BRAIN_RELEASE_ENV:-} ]]; then
    config+=(--env-file "$BRAIN_RELEASE_ENV")
  fi
  # Do not let exported release identity override the manifest on disk.
  env -u BRAIN_VERSION -u API_IMAGE -u WEB_IMAGE -u COMPOSE_ENV_FILES -u COMPOSE_FILE \
    docker compose "${config[@]}" "$@"
}
