#!/usr/bin/env bash
# Linux VPS entry point. Install once from an audited checkout, outside the releases.
set -euo pipefail
umask 077
root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
if [[ $# != 3 || ! $1 =~ ^[0-9a-f]{40}$ || ! $2 =~ ^[a-z0-9-]+/[a-z0-9._-]+$ || ! $3 =~ ^[1-9][0-9]{0,14}$ ]]; then
  echo 'Usage: deploy.sh GIT_SHA owner/repository GITHUB_RUN_NUMBER < release.tar' >&2
  exit 2
fi
sha=$1 repo=$2 run=$3
IFS= read -r host < "$root/site-host"
[[ $host =~ ^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$ && $host == *.* ]]
[[ -f "$root/.env" && -r "$root/.env" ]]
expected_repo=$(<"$root/repository")
[[ $repo == "$expected_repo" ]]
export BRAIN_ENV_FILE="$root/.env"

exec 9>"$root/deploy.lock"
flock -w 600 9
mkdir -p "$root/releases" "$root/backups"
previous= previous_dir=
if [[ -f "$root/current" ]]; then
  # Version, run number and release directory are published atomically together.
  read -r previous old_run old_release < "$root/current"
  [[ $previous =~ ^[0-9a-f]{40}$ && $old_run =~ ^[1-9][0-9]{0,14}$ ]]
  [[ $old_release =~ ^[0-9a-f]{40}\.[A-Za-z0-9]+$ && $old_release == "$previous".* ]]
  previous_dir="$root/releases/$old_release"
  if (( run <= old_run )); then
    echo 'Skip an already deployed or older workflow run.'
    exit 0
  fi
fi
candidate=$(mktemp -d "$root/releases/$sha.XXXXXX")
scratch="$root/current.new"
trap 'rm -f -- "$scratch"' EXIT
mkdir -p "$candidate/infra"
# Extract only the expected regular-file contents, never tar paths or symlinks.
cat > "$candidate/input.tar"
for path in compose.yaml infra/Caddyfile infra/compose.sh infra/backup.sh infra/restore.sh; do
  tar -xOf "$candidate/input.tar" "$path" > "$candidate/$path"
  [[ -s "$candidate/$path" ]]
done
rm -f -- "$candidate/input.tar"
# Use a unique release dir on every attempt; older manifests remain unchanged.
release_name=${candidate##*/}
for image in api web; do
  image_ref="ghcr.io/$repo/$image:$sha"
  docker pull "$image_ref"
  [[ $(docker image inspect --format '{{ index .Config.Labels "org.opencontainers.image.revision" }}' "$image_ref") == "$sha" ]]
  digest=$(docker image inspect --format '{{ index .RepoDigests 0 }}' "$image_ref")
  [[ $digest =~ ^ghcr.io/$repo/$image@sha256:[0-9a-f]{64}$ ]]
  printf '%s_IMAGE=%s\n' "${image^^}" "$digest" >> "$candidate/release.env"
done
printf 'BRAIN_VERSION=%s\n' "$sha" >> "$candidate/release.env"

compose_at() (
  export BRAIN_RELEASE_ENV="$1/release.env"
  source "$1/infra/compose.sh"
  shift
  brain_compose "$@"
)
verify_public() {
  local expected=$1 i health version web
  for ((i=0; i<30; i++)); do
    if health=$(curl --silent --fail --max-time 4 --resolve "$host:443:127.0.0.1" "https://$host/api/v1/health") \
      && version=$(curl --silent --fail --max-time 4 --resolve "$host:443:127.0.0.1" "https://$host/api/v1/version") \
      && web=$(curl --silent --fail --max-time 4 --resolve "$host:443:127.0.0.1" "https://$host/release.txt") \
      && jq -e --arg sha "$expected" '.status == "UP" and .version == $sha' <<< "$health" >/dev/null \
      && jq -e --arg sha "$expected" '.status == "UP" and .version == $sha' <<< "$version" >/dev/null \
      && [[ $web == "$expected" ]]; then
      return 0
    fi
    sleep 4
  done
  return 1
}

compose_at "$candidate" config --quiet
# An older manual stack may be running without a recorded release. Protect its
# database too before the first workflow deployment replaces the containers.
backup_dir=
if [[ -n $previous_dir ]]; then
  backup_dir=$previous_dir
else
  # A failed inspection must not look like "no database" and proceed without a backup.
  if ! running_db=$(compose_at "$candidate" ps --status running -q db); then
    echo 'Cannot inspect the database container; refusing to deploy without a backup.' >&2
    exit 1
  fi
  if [[ -n $running_db ]]; then
    backup_dir=$candidate
  fi
fi
if [[ -n $backup_dir ]]; then
  BRAIN_RELEASE_ENV="$backup_dir/release.env" bash "$backup_dir/infra/backup.sh" "$root/backups/before-$release_name.dump"
fi
printf '%s %s %s\n' "$sha" "$run" "$release_name" > "$scratch"
if compose_at "$candidate" up -d --no-build --wait --wait-timeout 240 && verify_public "$sha" && mv -f -- "$scratch" "$root/current"; then
  echo "Deployed $sha"
else
  echo "Candidate failed: $sha" >&2
  if [[ -n $previous_dir ]]; then
    if compose_at "$previous_dir" up -d --no-build --wait --wait-timeout 240 && verify_public "$previous"; then
      echo "Rolled back application to $previous" >&2
    else
      echo 'Automatic application rollback failed; inspect migration compatibility and the pre-deploy backup.' >&2
    fi
  else
    compose_at "$candidate" down --remove-orphans || true
    echo 'First deployment failed; services stopped, volumes kept.' >&2
  fi
  exit 1
fi
