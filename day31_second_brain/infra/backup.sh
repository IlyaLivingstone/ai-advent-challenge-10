#!/usr/bin/env bash
set -euo pipefail
source "$(dirname -- "${BASH_SOURCE[0]}")/compose.sh"
umask 077
if [[ $# != 1 || $1 != *.dump ]]; then
  echo 'Usage: bash infra/backup.sh /path/to/NEW.dump' >&2
  exit 2
fi
archive=$1
if [[ -e $archive || -L $archive ]]; then
  echo 'Backup target already exists' >&2
  exit 2
fi
scratch=$(mktemp "${archive}.incomplete.XXXXXX")
trap 'rm -f -- "$scratch"' EXIT
brain_compose exec -T db pg_dump --username=brain --dbname=second_brain \
  --format=custom --no-owner --no-acl > "$scratch"
brain_compose exec -T db pg_restore --list < "$scratch" >/dev/null
# Publish only a validated archive, without overwriting an existing file.
ln -T -- "$scratch" "$archive" 2>/dev/null || {
  # BSD ln has no -T; avoid a directory target in that implementation.
  [[ ! -e $archive && ! -L $archive ]] && ln -h -- "$scratch" "$archive"
}
echo "Backup ready: $archive"
