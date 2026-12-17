#!/usr/bin/env bash
# Regression test for Docker 29 bind/volume mount verification in deploy.sh.
#
# Run on a Docker 29 host (or an isolated NAS context) with a local image:
#   DOCKER_TEST_IMAGE=nginx:alpine bash test-docker29-mounts.sh /path/to/deploy.sh
#
# Creates two uniquely named containers, one uniquely named volume and one
# temporary bind directory; all are removed in the EXIT trap. No production
# container, volume, VPS, network or repository is modified.
set -euo pipefail
umask 077

fail() { printf 'Docker 29 mount regression: %s\n' "$1" >&2; exit 1; }

script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
deploy=${1:-$script_dir/../inplace/deploy.sh}
image=${DOCKER_TEST_IMAGE:-nginx:alpine}

server_version=$(docker version --format '{{.Server.Version}}' 2>/dev/null || true)
if [[ ${server_version%%.*} != 29 ]]; then
  printf 'Docker 29 mount regression: SKIP (requires Docker 29 server, found %s)\n' "${server_version:-unavailable}"
  exit 0
fi
docker image inspect "$image" >/dev/null 2>&1 ||
  fail "local image $image is unavailable (set DOCKER_TEST_IMAGE)"
[[ -f $deploy && ! -L $deploy ]] || fail 'deploy.sh is missing.'

tmp=$(mktemp -d "${TMPDIR:-/tmp}/day33-t19-mounts.XXXXXX")
bind_dir=$(mktemp -d "${TMPDIR:-/tmp}/day33-t19-bind.XXXXXX")
suffix="$(date +%s)-$$-${RANDOM:-0}"
cname="day33-t19-mount-$suffix"
cname2="day33-t19-nohealth-$suffix"
volume="day33_t19_volume_$suffix"
cleanup() {
  local status=$?
  trap '' HUP INT TERM PIPE
  docker rm -f "$cname" >/dev/null 2>&1 || true
  docker rm -f "$cname2" >/dev/null 2>&1 || true
  docker volume rm "$volume" >/dev/null 2>&1 || true
  rm -rf -- "$bind_dir" "$tmp"
  exit "$status"
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM PIPE

docker volume create --label day33.t19.test=1 "$volume" >/dev/null
docker run -d --name "$cname" --label day33.t19.test=1 \
  --health-cmd 'true' --health-interval 2s \
  --mount "type=bind,source=$bind_dir,target=/models,readonly" \
  --mount "type=volume,source=$volume,target=/state" \
  "$image" >/dev/null
ready=0
for _ in $(seq 1 15); do
  if [ "$(docker inspect --format '{{if .State.Health}}yes{{else}}no{{end}}' "$cname")" = yes ]; then
    ready=1
    break
  fi
  sleep 1
done
[ "$ready" = 1 ] || fail 'container healthcheck state did not initialize'

# 1. Reproduce the pre-fix Docker 29 failure with the old full template:
#    a running container with a healthcheck and a bind mount exposes no Name.
old_fmt='{{.Id}}|{{.Image}}|{{.State.Status}}|{{if .State.Health}}{{.State.Health.Status}}{{end}}|{{index .Config.Labels "com.docker.compose.project"}}|{{index .Config.Labels "com.docker.compose.service"}}|{{index .Config.Labels "com.docker.compose.project.working_dir"}}|{{index .Config.Labels "com.docker.compose.project.config_files"}}|{{range .Mounts}}{{.Type}}:{{.Name}}:{{.Destination}} {{end}}'
if docker inspect --format "$old_fmt" "$cname" >/dev/null 2>"$tmp/old.err"; then
  fail 'the old {{.Name}} template unexpectedly succeeded on a bind mount'
fi
grep -F 'map has no entry for key "Name"' "$tmp/old.err" >/dev/null ||
  fail 'old template failed, but not with the expected missing Name error'

# The old full template also fails for a container with no healthcheck
# (the observer has no healthcheck). The new template uses a safe index.
docker run -d --name "$cname2" --label day33.t19.test=1 "$image" >/dev/null
if docker inspect --format "$old_fmt" "$cname2" >/dev/null 2>"$tmp/nohealth.err"; then
  fail 'the old {{.State.Health}} template unexpectedly succeeded without a healthcheck'
fi
grep -F 'map has no entry for key "Health"' "$tmp/nohealth.err" >/dev/null ||
  fail 'old no-health template failed, but not with the expected missing Health error'
safe_fmt='{{.Id}}|{{.Image}}|{{.State.Status}}|{{with index .State "Health"}}{{.Status}}{{end}}|{{index .Config.Labels "com.docker.compose.project"}}|{{index .Config.Labels "com.docker.compose.service"}}'
safe=$(docker inspect --format "$safe_fmt" "$cname2" 2>/dev/null) ||
  fail 'new safe no-health template failed on Docker 29'
IFS='|' read -r _ _ safe_status safe_health _ _ <<<"$safe"
[ "$safe_status" = running ] && [ -z "$safe_health" ] ||
  fail 'new safe no-health template returned unexpected status/health'

# 2. The new path must read the real mount JSON and retain all four facts.
raw=$(docker inspect --format '{{json .Mounts}}' "$cname")
docker_root=$(docker info --format '{{.DockerRootDir}}')
printf '%s' "$raw" | python3 -c '
import json, sys
try:
    mounts = json.load(sys.stdin)
except Exception:
    sys.exit(1)
bind = [m for m in mounts if m.get("Type") == "bind" and m.get("Destination") == "/models"]
vol = [m for m in mounts if m.get("Type") == "volume" and m.get("Destination") == "/state"]
if len(bind) != 1 or len(vol) != 1:
    sys.exit(1)
if bind[0].get("Source") != sys.argv[1] or bind[0].get("Name") not in (None, ""):
    sys.exit(1)
if vol[0].get("Name") != sys.argv[2] or vol[0].get("Source") != sys.argv[3] + "/volumes/" + sys.argv[2] + "/_data":
    sys.exit(1)
' "$bind_dir" "$volume" "$docker_root" || fail 'actual Docker 29 mount JSON has unexpected Type/Source/Destination/Name'

# 3. Exercise the exact verifier extracted from deploy.sh.
sed -n '/^# BEGIN verify_mounts$/,/^# END verify_mounts$/p' "$deploy" |
  sed '1d;$d' > "$tmp/verify_mounts.sh"
[ -s "$tmp/verify_mounts.sh" ] || fail 'verify_mounts block is missing from deploy.sh'
# shellcheck disable=SC1090
. "$tmp/verify_mounts.sh"
command -v verify_mounts >/dev/null 2>&1 || fail 'verify_mounts was not extracted.'

required="bind|$bind_dir|/models;volume|$volume|/state"
verify_mounts "$cname" "$required" '' ||
  fail 'verify_mounts rejected the valid bind and named volume.'

reject() {
  local description=$1 required_spec=$2 forbidden_spec=$3
  if verify_mounts "$cname" "$required_spec" "$forbidden_spec"; then
    fail "verify_mounts accepted invalid case: $description"
  fi
}
reject 'wrong bind Source' "bind|/wrong/source|/models;volume|$volume|/state" ''
reject 'wrong bind Destination' "bind|$bind_dir|/wrong;volume|$volume|/state" ''
reject 'bind treated as volume' "volume|$bind_dir|/models;volume|$volume|/state" ''
reject 'wrong volume Name' "bind|$bind_dir|/models;volume|wrong_volume|/state" ''
reject 'wrong volume Destination' "bind|$bind_dir|/models;volume|$volume|/wrong" ''
reject 'missing required mount' "bind|$bind_dir|/models;volume|$volume|/state;volume|missing|/missing" ''
reject 'forbidden bind mount' "$required" 'bind|*|/models'
reject 'forbidden named volume' "$required" "volume|$volume|/state"

printf 'Docker 29 mount regression: OK (bind + named volume, old mount/health failures reproduced, 8 negative checks)\n'
