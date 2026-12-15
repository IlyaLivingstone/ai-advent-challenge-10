#!/usr/bin/env bash
# Linux VPS entry point installed by an administrator. The SSH gate invokes it with no arguments.
set +x
set -euo pipefail
umask 077

fail() { printf 'Day31: %s\n' "$1" >&2; exit 1; }
[[ $# == 0 ]] || fail 'Arguments are not accepted.'
root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
bootstrap="$root/bootstrap"
source_url=https://github.com/IlyaLivingstone/ai-advent-challenge-10
expected_repo=ilyalivingstone/ai-advent-challenge-10
sha_re='[0-9a-f]{40}'
run_re='[1-9][0-9]{0,14}'
digest_re='sha256:[0-9a-f]{64}'
version_re='[A-Za-z0-9][A-Za-z0-9._-]{0,63}'

# Bound both time and bytes, and reject NULs, CRs, extra records and missing final LF.
# No credentials appear in argv, on the terminal, or in this program's error messages.
request=$(python3 -c '
import re, signal, sys
signal.alarm(15)
data = sys.stdin.buffer.read(4097)
if len(data) > 4096 or not re.fullmatch(
    rb"[0-9a-f]{40} [1-9][0-9]{0,14} sha256:[0-9a-f]{64} sha256:[0-9a-f]{64}\n"
    rb"[A-Za-z0-9][A-Za-z0-9-]{0,99}(?:\[bot\])? [A-Za-z0-9_.-]{1,2048}\n", data
):
    sys.exit(1)
sys.stdout.buffer.write(data)
') || fail 'Invalid or incomplete request.'
{ read -r sha run api_digest web_digest; read -r actor token; } <<< "$request"
unset request

read -r host < "$root/site-host"
read -r repo < "$root/repository"
read -r runtime_env < "$root/runtime-env-path"
[[ $host =~ ^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$ && $host == *.* && $repo == "$expected_repo" ]] || fail 'Invalid site or repository configuration.'
[[ $runtime_env == "$root/.env" || $runtime_env == "$bootstrap/.env" ]] || fail 'Invalid runtime env path.'
[[ -f $runtime_env && ! -L $runtime_env && -r $runtime_env ]] || fail 'Missing regular runtime env file.'
# Only this audited bootstrap generation is compatible with this entry point.
python3 - "$bootstrap" <<'CHECKSUMS' || fail 'Trusted bootstrap files do not match the audited checksums.'
import hashlib, pathlib, sys
base = pathlib.Path(sys.argv[1])
expected = {
    'compose.yaml': '7916eb4cfaaeeea53b11bc61539efff75ff6854f4e5cc616bc681c689571c2d3',
    'infra/Caddyfile': '509fb641ac366942febcc68dee4eca6889b57163811b458b4b9b692040d11293',
}
for name, digest in expected.items():
    path = base / name
    if path.is_symlink() or not path.is_file() or hashlib.sha256(path.read_bytes()).hexdigest() != digest:
        sys.exit(1)
CHECKSUMS

unset DOCKER_HOST DOCKER_CONTEXT DOCKER_TLS DOCKER_TLS_VERIFY DOCKER_CERT_PATH DOCKER_CONFIG
export BRAIN_ENV_FILE="$runtime_env" BRAIN_COMPOSE_DIR="$bootstrap"
source "$root/infra/compose.sh"
registry="ghcr.io/$repo"
api_ref="$registry/api@$api_digest"
web_ref="$registry/web@$web_digest"

exec 9>"$root/deploy.lock"
flock -w 120 9 || fail 'Deployment lock unavailable.'
mkdir -p -- "$root/releases" "$root/backups"

scratch= auth_dir= rollback_env= release_name= armed=0
finish() {
  local status=$?
  trap '' HUP INT TERM PIPE
  if (( armed )) && ! [[ -f $root/current && $(< "$root/current") == "$sha $run $release_name" ]]; then
    # Do not let a lost CI SSH connection prevent the recovery commands running.
    if rollback_images_available && switch_app "$previous_env" >/dev/null 2>&1 && verify_stack "$previous_env" "$previous" "$previous_api_id" "$previous_web_id" >/dev/null 2>&1; then
      printf 'Day31: rolled back application to %s; database not restored.\n' "$previous" >&2 || true
    else
      printf 'Day31: automatic application rollback failed; inspect the retained pre-deploy backup and migration compatibility.\n' >&2 || true
    fi
    status=1
  fi
  [[ -z $scratch ]] || rm -f -- "$scratch"
  [[ -z $rollback_env ]] || rm -f -- "$rollback_env"
  [[ -z $auth_dir ]] || { rm -f -- "$auth_dir/config.json"; rmdir -- "$auth_dir"; }
  exit "$status"
}
trap finish EXIT
trap 'exit 1' HUP INT TERM PIPE

manifest() {
  printf 'API_IMAGE=%s\nWEB_IMAGE=%s\nBRAIN_VERSION=%s\n' "$2" "$3" "$4" > "$1"
}
compose_at() (
  export BRAIN_RELEASE_ENV="$1"
  shift
  brain_compose "$@"
)
image_id() {
  local info
  info=$(docker image inspect --format '{{.Os}}/{{.Architecture}} {{.Id}}' -- "$1") || return 1
  [[ $info =~ ^linux/amd64\ ($digest_re)$ ]] || return 1
  printf '%s\n' "${BASH_REMATCH[1]}"
}
registry_image_id() {
  local info digests digest found=0
  info=$(docker image inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}} {{index .Config.Labels "org.opencontainers.image.source"}}' -- "$1") || return 1
  [[ $info == "$2 $source_url" ]] || return 1
  digests=$(docker image inspect --format '{{range .RepoDigests}}{{println .}}{{end}}' -- "$1") || return 1
  while IFS= read -r digest; do
    [[ $digest != "$1" ]] || found=1
  done <<< "$digests"
  (( found )) || return 1
  image_id "$1"
}

# Look up precisely one healthy container from this project, service and trusted workdir.
service_state() {
  local cid info
  cid=$(compose_at "$1" ps -q "$2") || return 1
  [[ $cid =~ ^([0-9a-f]{12}|[0-9a-f]{64})$ ]] || return 1
  info=$(docker inspect --format '{{.Id}}|{{.Image}}|{{.State.Status}}|{{if .State.Health}}{{.State.Health.Status}}{{end}}|{{index .Config.Labels "com.docker.compose.project"}}|{{index .Config.Labels "com.docker.compose.service"}}|{{index .Config.Labels "com.docker.compose.project.working_dir"}}|{{index .Config.Labels "com.docker.compose.project.config_files"}}' -- "$cid") || return 1
  local real_cid image status health project service dir files extra
  IFS='|' read -r real_cid image status health project service dir files extra <<< "$info"
  [[ $real_cid =~ ^[0-9a-f]{64}$ && $real_cid == "$cid"* && $image =~ ^$digest_re$ && $status == running && $health == healthy ]] || return 1
  [[ $project == second-brain && $service == "$2" && $dir == "$bootstrap" && $files == "$bootstrap/compose.yaml" && -z $extra ]] || return 1
  printf '%s %s\n' "$real_cid" "$image"
}
verify_public() {
  local expected=$1 health version web
  local -a allowed=(--silent --fail --max-time 4 --max-filesize 16384 --noproxy '*' --resolve "$host:443:127.0.0.1")
  health=$(curl -q "${allowed[@]}" "https://$host/api/v1/health") &&
    version=$(curl -q "${allowed[@]}" "https://$host/api/v1/version") &&
    web=$(curl -q "${allowed[@]}" "https://$host/release.txt") &&
    jq -e --arg sha "$expected" '.status == "UP" and .version == $sha' <<< "$health" >/dev/null &&
    jq -e --arg sha "$expected" '.status == "UP" and .version == $sha' <<< "$version" >/dev/null &&
    [[ $web == "$expected" ]]
}
matches_running() {
  local api web
  api=$(service_state "$1" api) && web=$(service_state "$1" web) && [[ ${api#* } == "$2" && ${web#* } == "$3" ]]
}
unchanged_infra() {
  local db caddy
  db=$(service_state "$1" db) && caddy=$(service_state "$1" caddy) && [[ $db == "$original_db" && $caddy == "$original_caddy" ]]
}
verify_stack() {
  local i
  for ((i=0; i<10; i++)); do
    if verify_public "$2" && matches_running "$1" "$3" "$4" && unchanged_infra "$1"; then return 0; fi
    (( i == 9 )) || sleep 3
  done
  return 1
}
switch_app() {
  compose_at "$1" up -d --no-deps --no-build --pull never --force-recreate --wait --wait-timeout 240 api web
}
rollback_images_available() {
  [[ $(image_id "$previous_api") == "$previous_api_id" && $(image_id "$previous_web") == "$previous_web_id" ]]
}

if [[ -e $root/current || -L $root/current ]]; then
  [[ -f $root/current && ! -L $root/current ]] || fail 'Invalid current pointer.'
  mapfile -t current < "$root/current"
  [[ ${#current[@]} == 1 && ${current[0]} =~ ^($sha_re)\ ($run_re)\ ($sha_re\.[a-zA-Z0-9]+)$ ]] || fail 'Invalid current pointer.'
  previous=${BASH_REMATCH[1]} old_run=${BASH_REMATCH[2]} old_release=${BASH_REMATCH[3]}
  [[ $old_release == "$previous".* ]] || fail 'Invalid current release directory.'
  if (( run <= old_run )); then
    echo 'Day31: already deployed or older workflow run; skip.'
    exit 0
  fi
  previous_env="$root/releases/$old_release/release.env"
  [[ -f $previous_env && ! -L $previous_env ]] || fail 'Missing preceding manifest.'
  mapfile -t pinned < "$previous_env"
  [[ ${#pinned[@]} == 3 && ${pinned[2]} == "BRAIN_VERSION=$previous" ]] || fail 'Invalid preceding manifest.'
  previous_api=${pinned[0]#API_IMAGE=}
  previous_web=${pinned[1]#WEB_IMAGE=}
  previous_api_digest=${previous_api##*@} previous_web_digest=${previous_web##*@}
  [[ ${pinned[0]} == "API_IMAGE=$registry/api@$previous_api_digest" && $previous_api_digest =~ ^$digest_re$ ]] || fail 'Invalid preceding API reference.'
  [[ ${pinned[1]} == "WEB_IMAGE=$registry/web@$previous_web_digest" && $previous_web_digest =~ ^$digest_re$ ]] || fail 'Invalid preceding Web reference.'
  previous_api_id=$(registry_image_id "$previous_api" "$previous") || fail 'Preceding API image unavailable or invalid.'
  previous_web_id=$(registry_image_id "$previous_web" "$previous") || fail 'Preceding Web image unavailable or invalid.'
else
  [[ -f $root/baseline && ! -L $root/baseline ]] || fail 'No attested baseline or current release; refusing to switch.'
  mapfile -t baseline < "$root/baseline"
  [[ ${#baseline[@]} == 1 && ${baseline[0]} =~ ^($version_re)\ ($digest_re)\ ($digest_re)$ ]] || fail 'Invalid baseline record.'
  previous=${BASH_REMATCH[1]} previous_api_id=${BASH_REMATCH[2]} previous_web_id=${BASH_REMATCH[3]}
  previous_api=second-brain-api:local previous_web=second-brain-web:local
  [[ $(image_id "$previous_api") == "$previous_api_id" && $(image_id "$previous_web") == "$previous_web_id" ]] || fail 'Baseline image references do not match the recorded IDs.'
  rollback_env=$(mktemp "$root/.baseline-env.XXXXXX")
  previous_env=$rollback_env
  manifest "$previous_env" "$previous_api" "$previous_web" "$previous"
fi

compose_at "$previous_env" config --quiet || fail 'Preceding Compose configuration is invalid.'
original_db=$(service_state "$previous_env" db) || fail 'Database is not an identifiable healthy Day31 service.'
original_caddy=$(service_state "$previous_env" caddy) || fail 'Caddy is not an identifiable healthy Day31 service.'
matches_running "$previous_env" "$previous_api_id" "$previous_web_id" && verify_public "$previous" || fail 'Active application does not match the recorded rollback release.'

# A private auth file consumes the short-lived job token; do not call `docker login`,
# which may use a credential helper and persist it. Only pull uses this config.
auth_parent="$root"
[[ ! -d /dev/shm || ! -w /dev/shm ]] || auth_parent=/dev/shm
auth_dir=$(mktemp -d "$auth_parent/.day31-registry.XXXXXX")
auth=$(printf '%s:%s' "$actor" "$token" | base64 | tr -d '\n')
unset actor token
printf '{"auths":{"ghcr.io":{"auth":"%s"}}}\n' "$auth" > "$auth_dir/config.json"
unset auth
docker --config "$auth_dir" pull --quiet --platform linux/amd64 "$api_ref" >/dev/null 2>&1 || fail 'Could not pull the pinned API image.'
docker --config "$auth_dir" pull --quiet --platform linux/amd64 "$web_ref" >/dev/null 2>&1 || fail 'Could not pull the pinned Web image.'
rm -f -- "$auth_dir/config.json"
rmdir -- "$auth_dir"
auth_dir=
candidate_api_id=$(registry_image_id "$api_ref" "$sha") || fail 'API image digest, platform, source or revision mismatch.'
candidate_web_id=$(registry_image_id "$web_ref" "$sha") || fail 'Web image digest, platform, source or revision mismatch.'

candidate=$(mktemp -d "$root/releases/$sha.XXXXXX")
release_name=${candidate##*/}
candidate_env="$candidate/release.env"
manifest "$candidate_env" "$api_ref" "$web_ref" "$sha"
compose_at "$candidate_env" config --quiet || fail 'Candidate Compose configuration is invalid.'
backup="$root/backups/before-$release_name.dump"
BRAIN_RELEASE_ENV="$previous_env" bash "$root/infra/backup.sh" "$backup" || fail 'Fresh database backup failed; refusing to switch.'
[[ -f $backup && ! -L $backup && -s $backup ]] || fail 'Fresh database backup is missing or empty; refusing to switch.'
rollback_images_available || fail 'Rollback images changed before switching.'
matches_running "$previous_env" "$previous_api_id" "$previous_web_id" && unchanged_infra "$previous_env" && verify_public "$previous" || fail 'Working stack changed before switching.'

scratch=$(mktemp "$root/.current.XXXXXX")
printf '%s %s %s\n' "$sha" "$run" "$release_name" > "$scratch"
armed=1
switch_app "$candidate_env" || fail 'Candidate did not start.'
verify_stack "$candidate_env" "$sha" "$candidate_api_id" "$candidate_web_id" || fail 'Candidate failed version or health verification.'
python3 -c 'import os, sys; os.replace(*sys.argv[1:])' "$scratch" "$root/current" || fail 'Could not publish current pointer.'
armed=0
printf 'Day31: deployed %s.\n' "$sha"
