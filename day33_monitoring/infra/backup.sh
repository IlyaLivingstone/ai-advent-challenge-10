#!/usr/bin/env bash
# Save a custom-format snapshot of the Day 33 database only.
set -euo pipefail
if [[ $# != 1 || -z ${1:-} ]]; then
  printf 'Usage: bash infra/backup.sh /absolute/path/to/NEW.dump\n' >&2
  exit 2
fi
out=$1
if [[ $out != /* || -e $out || -L $out ]]; then
  printf 'Refusing to overwrite an existing archive or use a relative path.\n' >&2
  exit 2
fi
root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)
env_args=()
if [[ -n ${BRAIN_RUNTIME_ENV_FILE:-} ]]; then
  if [[ $BRAIN_RUNTIME_ENV_FILE != /* || ! -f $BRAIN_RUNTIME_ENV_FILE ]]; then
    printf 'BRAIN_RUNTIME_ENV_FILE must name an absolute path to a regular env file.\n' >&2
    exit 2
  fi
  env_args=(--env-file "$BRAIN_RUNTIME_ENV_FILE")
fi
compose() { docker compose --project-directory "$root" -f "$root/compose.yaml" -p day33-monitoring ${env_args[@]+"${env_args[@]}"} "$@"; }
umask 077
work=$(mktemp "${out}.tmp.XXXXXX")
trap 'rm -f -- "$work"' EXIT
compose exec -T db sh -euc 'test "${POSTGRES_DB:?}" != second_brain && test "$POSTGRES_DB" != product_agent && exec pg_dump -Fc -U "$POSTGRES_USER" "$POSTGRES_DB"' > "$work"
test -s "$work"
compose exec -T db pg_restore --list < "$work" >/dev/null
# Hard-link within the same parent directory: atomic, and refuses an existing target.
ln -- "$work" "$out"
printf 'Archive written: %s\n' "$out"
