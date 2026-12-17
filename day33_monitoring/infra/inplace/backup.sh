#!/usr/bin/env bash
# Create, validate and rehearse-restore a backup of the existing second_brain
# database without touching the production database, container, image or volume.
#
# Usage: bash backup.sh /absolute/path/to/NEW.dump
# The archive is published only after pg_restore --list and a restore into a
# disposable database succeed. The existing `second-brain` project is located
# by Compose labels; the running PostgreSQL container is never recreated.
set +x
set -euo pipefail
umask 077

fail() { printf 'Day33 backup: %s\n' "$1" >&2; exit 1; }

[[ $# == 1 && $1 == /* && ! -e $1 && ! -L $1 ]] ||
  fail 'Usage: backup.sh /absolute/path/to/new.dump (target must not exist)'
archive=$1
case ${archive##*/} in
  ''|.*) fail 'Invalid archive file name.' ;;
esac

unset DOCKER_HOST DOCKER_CONTEXT DOCKER_TLS DOCKER_TLS_VERIFY DOCKER_CERT_PATH DOCKER_CONFIG

mapfile -t db_ids < <(docker ps -q \
  --filter 'label=com.docker.compose.project=second-brain' \
  --filter 'label=com.docker.compose.service=db')
[[ ${#db_ids[@]} == 1 ]] || fail 'Expected exactly one running second-brain db container.'
db_id=${db_ids[0]}
[[ $db_id =~ ^[0-9a-f]{12}$ || $db_id =~ ^[0-9a-f]{64}$ ]] || fail 'Unexpected db container id.'

info=$(docker inspect --format '{{.Id}}|{{.State.Status}}|{{with index .State "Health"}}{{.Status}}{{end}}|{{index .Config.Labels "com.docker.compose.project"}}|{{index .Config.Labels "com.docker.compose.service"}}|{{range .Mounts}}{{.Type}}:{{if eq .Type "volume"}}{{.Name}}{{else}}{{.Source}}{{end}}:{{.Destination}} {{end}}' -- "$db_id") ||
  fail 'Could not inspect the second-brain db container.'
IFS='|' read -r real_id status health project service mounts <<<"$info"
[[ $real_id == "$db_id"* && $status == running && $health == healthy ]] ||
  fail 'The second-brain db container is not running and healthy.'
[[ $project == second-brain && $service == db ]] ||
  fail 'The db container does not belong to project second-brain.'
[[ $mounts == *"second-brain_db_data:/var/lib/postgresql/data "* ]] ||
  fail 'The db container does not use the expected persistent volume.'

tmpdb=
work=
finish() {
  local status=$?
  trap '' HUP INT TERM PIPE
  if [[ -n $tmpdb ]]; then
    docker exec "$db_id" sh -euc 'exec dropdb --if-exists --username="$POSTGRES_USER" "$1"' _ "$tmpdb" >/dev/null 2>&1 || true
  fi
  [[ -z $work ]] || rm -f -- "$work"
  exit "$status"
}
trap finish EXIT
trap 'exit 1' HUP INT TERM PIPE

work=$(mktemp "${archive}.tmp.XXXXXX") || fail 'Could not create a temporary archive.'

# Dump only the existing production database. --no-owner/--no-acl keep the
# archive independent of cluster roles when it is rehearsed or restored.
docker exec "$db_id" sh -euc '
  test "${POSTGRES_DB:?}" = second_brain
  test "${POSTGRES_USER:?}" = brain
  exec pg_dump --format=custom --no-owner --no-acl \
    --username="$POSTGRES_USER" --dbname="$POSTGRES_DB"
' > "$work" || fail 'pg_dump failed; the switch must not continue.'
[[ -s $work ]] || fail 'Backup is empty.'
docker exec -i "$db_id" pg_restore --list < "$work" >/dev/null ||
  fail 'The new backup is not a readable custom-format archive.'

# Restore rehearsal into a brand-new disposable database on the same server.
# The production database and its volume are not modified; the temporary
# database is dropped in the EXIT trap and never reused.
tmpdb="second_brain_restorecheck_$(date -u +%Y%m%d%H%M%S)_${RANDOM}${RANDOM}"
[[ $tmpdb =~ ^second_brain_restorecheck_[0-9]{14}_[0-9]{1,10}$ && ${#tmpdb} -le 63 ]] ||
  fail 'Could not generate a safe temporary database name.'
docker exec "$db_id" sh -euc 'exec createdb --username="$POSTGRES_USER" "$1"' _ "$tmpdb" >/dev/null 2>&1 ||
  fail 'Could not create a disposable database for the restore rehearsal.'
docker exec -i "$db_id" sh -euc '
  exec pg_restore --exit-on-error --single-transaction --no-owner --no-acl \
    --username="$POSTGRES_USER" --dbname="$1"
' _ "$tmpdb" < "$work" >/dev/null 2>&1 ||
  fail 'Restore rehearsal failed; refusing to publish the backup or switch.'

db_schema_count() {
  local db=$1
  docker exec "$db_id" sh -euc '
    exec psql --no-psqlrc --quiet --tuples-only --no-align \
      --username="$POSTGRES_USER" --dbname="$1" \
      --command="SELECT count(*) FROM information_schema.tables WHERE table_schema='"'"'public'"'"'"
  ' _ "$db"
}
source_tables=$(docker exec "$db_id" sh -euc '
  exec psql --no-psqlrc --quiet --tuples-only --no-align \
    --username="$POSTGRES_USER" --dbname="second_brain" \
    --command="SELECT count(*) FROM information_schema.tables WHERE table_schema='"'"'public'"'"'"
') || fail 'Could not count schema objects in second_brain.'
restored_tables=$(db_schema_count "$tmpdb") || fail 'Could not count schema objects in the restore rehearsal.'
[[ $source_tables =~ ^[0-9]+$ && $source_tables == "$restored_tables" ]] ||
  fail 'Restore rehearsal schema object count mismatch.'
source_version=$(docker exec "$db_id" sh -euc '
  exec psql --no-psqlrc --quiet --tuples-only --no-align \
    --username="$POSTGRES_USER" --dbname="second_brain" \
    --command="SELECT coalesce(max(version), \$\$none\$\$) FROM flyway_schema_history"
') || fail 'Could not read the Flyway schema version.'
restored_version=$(docker exec "$db_id" sh -euc '
  exec psql --no-psqlrc --quiet --tuples-only --no-align \
    --username="$POSTGRES_USER" --dbname="$1" \
    --command="SELECT coalesce(max(version), \$\$none\$\$) FROM flyway_schema_history"
' _ "$tmpdb") || fail 'Could not read the restored Flyway schema version.'
[[ $source_version == "$restored_version" ]] ||
  fail 'Restore rehearsal Flyway version mismatch.'

# Publish atomically and never overwrite an existing archive.
ln -- "$work" "$archive" 2>/dev/null ||
  { [[ ! -e $archive && ! -L $archive ]] && ln -h -- "$work" "$archive"; } ||
  fail 'Could not publish the backup archive.'
rm -f -- "$work"
work=
printf 'Backup ready and restore rehearsal passed: %s\n' "$archive"
