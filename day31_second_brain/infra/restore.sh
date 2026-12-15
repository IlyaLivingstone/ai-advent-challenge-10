#!/usr/bin/env bash
set -euo pipefail
source "$(dirname -- "${BASH_SOURCE[0]}")/compose.sh"
if [[ $# != 2 || $1 != --replace-existing || ! -f $2 || ! -r $2 ]]; then
  echo 'Usage: bash infra/restore.sh --replace-existing /path/to/trusted.dump' >&2
  exit 2
fi
archive=$2
brain_compose up -d --wait --wait-timeout 120 db
brain_compose exec -T db pg_restore --list < "$archive" >/dev/null
umask 077
scratch=$(mktemp "${archive}.restore.XXXXXX")
trap 'rm -f -- "$scratch"' EXIT
# Render first; never let a truncated pipe commit a partial SQL restore.
# Both this temporary SQL file and the archive contain confidential data.
printf '%s\n' 'DROP SCHEMA public CASCADE;' 'CREATE SCHEMA public AUTHORIZATION brain;' > "$scratch"
brain_compose exec -T db pg_restore --no-owner --no-acl --file=- < "$archive" >> "$scratch"
brain_compose stop caddy api web
# Reset and restore in one database transaction. A SQL failure rolls back the reset.
brain_compose exec -T db psql --username=brain --dbname=second_brain \
  --no-psqlrc --quiet --single-transaction --set=ON_ERROR_STOP=on --file=- >/dev/null 2>&1 < "$scratch" || {
    echo 'Restore failed; application remains stopped. Review archive compatibility locally.' >&2
    exit 1
  }
echo 'Restore complete. Start the compatible release and verify its health and version.'
