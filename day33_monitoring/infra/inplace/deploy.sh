#!/usr/bin/env bash
# In-place deployment for the single existing `second-brain` project.
#
# Installed root-only by infra/inplace/bootstrap.sh and invoked through the
# restricted SSH gate with no arguments. The only input is the bounded
# SECOND_BRAIN_DEPLOY_V1 protocol on stdin; no compose files, scripts, tags or
# arbitrary paths are accepted from CI.
#
# The deploy keeps the existing PostgreSQL container, volume and database,
# the existing Docker network, nginx/TLS, host port ownership, model mount and
# the single product API/Web. It only recreates api/web/caddy and adds
# prometheus/grafana/observer. The legacy Day32 release remains untouched in
# /opt/second-brain/bootstrap and in its pinned release images for rollback.
set +x
set -euo pipefail
umask 077

fail() { printf 'Day33 in-place: %s\n' "$1" >&2; exit 1; }

[[ $# == 0 ]] || fail 'Arguments are not accepted.'
inplace=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
root=$(cd -- "$inplace/.." && pwd -P)
[[ $root == */second-brain ]] || fail 'Unexpected installation path.'
bootstrap="$root/bootstrap"
legacy_compose="$bootstrap/compose.yaml"
legacy_caddy="$bootstrap/infra/Caddyfile"
legacy_deploy_env="$root/runtime-env-path"
release_pointer="$root/current"
previous_pointer="$inplace/previous"
runtime_env="$inplace/runtime.env"
expected_repo=ilyalivingstone/ai-advent-challenge-10
expected_legacy_compose=7916eb4cfaaeeea53b11bc61539efff75ff6854f4e5cc616bc681c689571c2d3
expected_legacy_caddy=509fb641ac366942febcc68dee4eca6889b57163811b458b4b9b692040d11293
expected_model_source=/opt/second-brain/models
expected_legacy_caddy_source=/opt/second-brain/bootstrap/infra/Caddyfile
roles=(API WEB CADDY PROMETHEUS GRAFANA OBSERVER)
declare -A role_repo=(
  [API]=day33-api
  [WEB]=day33-web
  [CADDY]=day33-caddy
  [PROMETHEUS]=day33-prometheus
  [GRAFANA]=day33-grafana
  [OBSERVER]=day33-observer
)
declare -A req_digest=()

# Never let exported release identity or Compose configuration override the
# pinned files and the operator-owned env files.
unset DOCKER_HOST DOCKER_CONTEXT DOCKER_TLS DOCKER_TLS_VERIFY DOCKER_CERT_PATH DOCKER_CONFIG
unset COMPOSE_FILE COMPOSE_PROJECT_NAME COMPOSE_ENV_FILES COMPOSE_PROFILES COMPOSE_CONVERT_WINDOWS_PATHS
unset API_IMAGE WEB_IMAGE CADDY_IMAGE PROMETHEUS_IMAGE GRAFANA_IMAGE OBSERVER_IMAGE DB_IMAGE
unset BRAIN_VERSION BRAIN_DB_NAME POSTGRES_DB POSTGRES_USER POSTGRES_PASSWORD
unset BRAIN_INVITE BRAIN_SITE BRAIN_BIND BRAIN_HTTP_PORT BRAIN_HTTPS_PORT GRAFANA_PORT
unset BRAIN_MODEL_HOST_DIR DEEPSEEK_API_KEY BRAIN_DEEPSEEK_BASE_URL BRAIN_DEEPSEEK_MODEL
unset BRAIN_MONITOR_TOKEN BRAIN_MONITOR_RETENTION_DAYS
unset BRAIN_LLM_TARIFF_VERSION BRAIN_LLM_INPUT_HIT_USD_PER_MTOK BRAIN_LLM_INPUT_MISS_USD_PER_MTOK BRAIN_LLM_OUTPUT_USD_PER_MTOK
unset PROMETHEUS_RETENTION_TIME PROMETHEUS_RETENTION_SIZE
unset GRAFANA_ADMIN_PASSWORD GF_SECURITY_ADMIN_PASSWORD GF_AUTH_ANONYMOUS_ENABLED
unset GF_USERS_ALLOW_SIGN_UP GF_ANALYTICS_REPORTING_ENABLED GF_ANALYTICS_CHECK_FOR_UPDATES
unset GF_ANALYTICS_CHECK_FOR_PLUGIN_UPDATES GF_PLUGINS_PREINSTALL_DISABLED
unset TELEGRAM_BOT_TOKEN TELEGRAM_OWNER_ID TELEGRAM_API_BASE_URL
unset OBSERVER_API_BASE_URL OBSERVER_PROMETHEUS_URL OBSERVER_STATE_DIR OBSERVER_REPORT_TZ OBSERVER_REPORT_TIME
unset OBSERVER_INTERVAL_SECONDS OBSERVER_ALERT_WINDOW_SECONDS OBSERVER_ALERT_MIN_ATTEMPTS
unset OBSERVER_ERROR_WARN_RATE OBSERVER_ERROR_CRIT_RATE OBSERVER_SLOW_P95_MS OBSERVER_OUTAGE_SECONDS OBSERVER_DAILY_BUDGET_USD

mode_of() {
  python3 -c 'import os,stat,sys; print(format(stat.S_IMODE(os.lstat(sys.argv[1]).st_mode),"03o"))' "$1"
}
sha256_file() {
  python3 -c 'import hashlib,sys; print(hashlib.sha256(open(sys.argv[1],"rb").read()).hexdigest())' "$1"
}
check_sha256_file() {
  local path=$1 expected=$2
  [[ -f $path && ! -L $path ]] || return 1
  [[ $(sha256_file "$path") == "$expected" ]]
}
check_outside_env_file() {
  local path=$1
  [[ -f $path && ! -L $path && -r $path ]] || return 1
  [[ $(mode_of "$path") =~ ^[0-7]*[07]0$ ]] || return 1
}
check_manifest() {
  python3 -c '
import hashlib, pathlib, sys
base = pathlib.Path(sys.argv[1])
manifest = base / "bootstrap.sha256"
if manifest.is_symlink() or not manifest.is_file():
    sys.exit(1)
entries = {}
try:
    lines = manifest.read_text().splitlines()
except Exception:
    sys.exit(1)
if len(lines) != 2:
    sys.exit(1)
for line in lines:
    parts = line.split("  ")
    if len(parts) != 2:
        sys.exit(1)
    digest, name = parts
    if name not in ("compose.yaml", "backup.sh") or name in entries:
        sys.exit(1)
    if len(digest) != 64 or any(c not in "0123456789abcdef" for c in digest):
        sys.exit(1)
    path = base / name
    if path.is_symlink() or not path.is_file():
        sys.exit(1)
    if hashlib.sha256(path.read_bytes()).hexdigest() != digest:
        sys.exit(1)
    entries[name] = digest
if set(entries) != {"compose.yaml", "backup.sh"}:
    sys.exit(1)
' "$inplace"
}
check_runtime_env_keys() {
  python3 -c '
import re, sys
bad = {
    "API_IMAGE", "WEB_IMAGE", "CADDY_IMAGE", "PROMETHEUS_IMAGE", "GRAFANA_IMAGE",
    "OBSERVER_IMAGE", "DB_IMAGE", "BRAIN_VERSION", "BRAIN_DB_NAME", "POSTGRES_DB",
    "POSTGRES_USER", "POSTGRES_PASSWORD", "BRAIN_INVITE", "BRAIN_SITE", "BRAIN_BIND",
    "BRAIN_HTTP_PORT", "BRAIN_HTTPS_PORT", "BRAIN_MODEL_HOST_DIR", "DEEPSEEK_API_KEY",
}
try:
    data = open(sys.argv[1], "rb").read().decode("utf-8")
except Exception:
    sys.exit(1)
for raw in data.splitlines():
    line = raw.strip()
    if not line or line.startswith("#"):
        continue
    if "=" not in line:
        sys.exit(1)
    key, _ = line.split("=", 1)
    key = key.strip()
    if not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", key):
        sys.exit(1)
    if key in bad or key.startswith("COMPOSE_") or key.startswith("DOCKER_"):
        sys.exit(1)
' "$runtime_env"
}

# Read exactly one bounded protocol record. The token is never placed in argv
# or environment variables and is not echoed on error.
request=$(python3 -c '
import re, signal, sys
signal.alarm(15)
data = sys.stdin.buffer.read(4097)
roles = [b"API", b"WEB", b"CADDY", b"PROMETHEUS", b"GRAFANA", b"OBSERVER"]
parts = [
    rb"SECOND_BRAIN_DEPLOY_V1",
    rb"SHA=([0-9a-f]{40})",
    rb"RUN=([1-9][0-9]{0,17})",
]
for role in roles:
    parts.append(rb"DIGEST_" + role + rb"=(sha256:[0-9a-f]{64})")
parts.append(rb"ACTOR=([A-Za-z0-9][A-Za-z0-9-]{0,99}(?:\[bot\])?)")
parts.append(rb"TOKEN=([A-Za-z0-9_.-]{1,2048})")
pattern = rb"\n".join(parts) + rb"\n"
if len(data) > 4096 or not re.fullmatch(pattern, data):
    sys.exit(1)
sys.stdout.buffer.write(data)
') || fail 'Invalid or incomplete deploy request.'
mapfile -t req <<<"$request"
unset request
[[ ${#req[@]} == 11 && ${req[0]} == SECOND_BRAIN_DEPLOY_V1 ]] ||
  fail 'Invalid or incomplete deploy request.'
sha=${req[1]#SHA=}
run=${req[2]#RUN=}
[[ $sha =~ ^[0-9a-f]{40}$ && $run =~ ^[1-9][0-9]{0,17}$ ]] ||
  fail 'Invalid SHA or run identifier.'
for i in 0 1 2 3 4 5; do
  role=${roles[$i]}
  line=${req[$((3 + i))]}
  prefix="DIGEST_${role}="
  [[ $line == "$prefix"* ]] || fail 'Invalid digest list.'
  digest=${line#"$prefix"}
  [[ $digest =~ ^sha256:[0-9a-f]{64}$ ]] || fail 'Invalid digest.'
  req_digest[$role]=$digest
done
actor=${req[9]#ACTOR=}
token=${req[10]#TOKEN=}
unset req
[[ $actor =~ ^[A-Za-z0-9][A-Za-z0-9-]{0,99}(\[bot\])?$ &&
   ${#token} -ge 1 && ${#token} -le 2048 && $token =~ ^[A-Za-z0-9_.-]+$ ]] ||
  fail 'Invalid actor or token.'

# Fixed filesystem trust anchors. Day 31/32 bootstrap files are not modified.
[[ -d $inplace && ! -L $inplace ]] || fail 'Missing in-place directory.'
if (( 8#$(mode_of "$inplace") & 8#022 )); then fail 'In-place directory is group/world writable.'; fi
check_manifest || fail 'Pinned in-place files do not match bootstrap.sha256.'
[[ -f $runtime_env && ! -L $runtime_env ]] || fail 'Missing operator runtime.env.'
[[ $(mode_of "$runtime_env") == 600 ]] || fail 'runtime.env must be mode 0600.'
check_runtime_env_keys || fail 'runtime.env contains a forbidden configuration override.'

mapfile -t repo_lines < "$root/repository"
[[ ${#repo_lines[@]} == 1 && ${repo_lines[0]} == "$expected_repo" ]] ||
  fail 'Unexpected repository identity on host.'
mapfile -t site_lines < "$root/site-host"
[[ ${#site_lines[@]} == 1 && ${site_lines[0]} =~ ^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$ && ${site_lines[0]} == *.* ]] ||
  fail 'Unexpected site-host on host.'
site_host=${site_lines[0]}
mapfile -t env_lines < "$legacy_deploy_env"
[[ ${#env_lines[@]} == 1 ]] || fail 'Invalid legacy runtime-env-path.'
legacy_env=${env_lines[0]}
[[ $legacy_env == "$root/.env" || $legacy_env == "$bootstrap/.env" ]] ||
  fail 'Legacy runtime env path is not trusted.'
check_outside_env_file "$legacy_env" || fail 'Legacy runtime env is missing or not private.'

exec 9>"$root/deploy.lock"
flock -w 300 9 || fail 'Shared deployment lock unavailable.'

[[ -f $release_pointer && ! -L $release_pointer ]] ||
  fail 'Missing current pointer; refusing an unknown production state.'
mapfile -t current_lines < "$release_pointer"
[[ ${#current_lines[@]} == 1 ]] || fail 'Invalid current pointer.'
current_line=${current_lines[0]}
previous_record=$current_line
if [[ $current_line =~ ^day33-inplace-v1\ ([0-9a-f]{40})\ ([1-9][0-9]{0,17})\ ([0-9a-f]{40}\.[A-Za-z0-9]+)$ ]]; then
  previous_kind=new
elif [[ $current_line =~ ^([0-9a-f]{40})\ ([1-9][0-9]{0,17})\ ([0-9a-f]{40}\.[A-Za-z0-9]+)$ ]]; then
  previous_kind=legacy
else
  fail 'Unknown current pointer format.'
fi
previous_sha=${BASH_REMATCH[1]}
previous_run=${BASH_REMATCH[2]}
previous_release=${BASH_REMATCH[3]}
[[ $previous_release == "$previous_sha".* ]] || fail 'Current pointer names the wrong release directory.'
[[ $previous_release =~ ^[0-9a-f]{40}\.[A-Za-z0-9]+$ ]] || fail 'Invalid release directory name.'
(( run > previous_run )) || {
  echo 'Day33 in-place: already deployed or stale run; skipping.'
  exit 0
}

if [[ $previous_kind == legacy ]]; then
  # The first transition is allowed only for the separately approved SHA.
  approved="$inplace/transition.approved"
  [[ -f $approved && ! -L $approved ]] || fail 'First transition is not approved for this SHA.'
  mapfile -t approved_lines < "$approved"
  [[ ${#approved_lines[@]} == 1 && ${approved_lines[0]} == "$sha" ]] ||
    fail 'First transition approval does not match the requested SHA.'
  check_sha256_file "$legacy_compose" "$expected_legacy_compose" ||
    fail 'Legacy bootstrap compose.yaml is missing or changed.'
  check_sha256_file "$legacy_caddy" "$expected_legacy_caddy" ||
    fail 'Legacy bootstrap Caddyfile is missing or changed.'
  previous_dir=$bootstrap
  previous_compose=$legacy_compose
  previous_release_env="$root/releases/$previous_release/release.env"
else
  previous_dir="$root/releases/$previous_release"
  previous_compose="$previous_dir/compose.yaml"
  previous_release_env="$previous_dir/release.env"
  [[ -f $previous_compose && ! -L $previous_compose ]] || fail 'Previous compose snapshot is missing.'
  [[ -f $previous_dir/compose.sha256 && ! -L $previous_dir/compose.sha256 ]] ||
    fail 'Previous compose checksum is missing.'
  [[ $(sha256_file "$previous_compose") == "$(tr -d '\r\n' < "$previous_dir/compose.sha256")" ]] ||
    fail 'Previous compose snapshot does not match its checksum.'
fi
[[ -f $previous_release_env && ! -L $previous_release_env ]] || fail 'Previous release manifest is missing.'

load_legacy_release_env() {
  local file=$1 expected=$2 line key val
  local -a lines
  LEGACY_API_REF= LEGACY_WEB_REF= LEGACY_VERSION=
  mapfile -t lines < "$file"
  [[ ${#lines[@]} == 3 ]] || return 1
  for line in "${lines[@]}"; do
    [[ $line == *=* ]] || return 1
    key=${line%%=*} val=${line#*=}
    case $key in
      API_IMAGE) [[ -z $LEGACY_API_REF ]] || return 1; LEGACY_API_REF=$val ;;
      WEB_IMAGE) [[ -z $LEGACY_WEB_REF ]] || return 1; LEGACY_WEB_REF=$val ;;
      BRAIN_VERSION) [[ -z $LEGACY_VERSION ]] || return 1; LEGACY_VERSION=$val ;;
      *) return 1 ;;
    esac
  done
  [[ $LEGACY_VERSION == "$expected" ]] || return 1
  [[ $LEGACY_API_REF =~ ^ghcr\.io/ilyalivingstone/ai-advent-challenge-10/api@sha256:[0-9a-f]{64}$ ]] || return 1
  [[ $LEGACY_WEB_REF =~ ^ghcr\.io/ilyalivingstone/ai-advent-challenge-10/web@sha256:[0-9a-f]{64}$ ]] || return 1
}
load_new_release_env() {
  local file=$1 expected=$2 line key val
  local -a lines
  REL_API_REF= REL_WEB_REF= REL_CADDY_REF= REL_PROMETHEUS_REF= REL_GRAFANA_REF= REL_OBSERVER_REF= NEW_VERSION=
  mapfile -t lines < "$file"
  [[ ${#lines[@]} == 7 ]] || return 1
  for line in "${lines[@]}"; do
    [[ $line == *=* ]] || return 1
    key=${line%%=*} val=${line#*=}
    case $key in
      BRAIN_VERSION) [[ -z $NEW_VERSION ]] || return 1; NEW_VERSION=$val ;;
      API_IMAGE) [[ -z $REL_API_REF ]] || return 1; REL_API_REF=$val ;;
      WEB_IMAGE) [[ -z $REL_WEB_REF ]] || return 1; REL_WEB_REF=$val ;;
      CADDY_IMAGE) [[ -z $REL_CADDY_REF ]] || return 1; REL_CADDY_REF=$val ;;
      PROMETHEUS_IMAGE) [[ -z $REL_PROMETHEUS_REF ]] || return 1; REL_PROMETHEUS_REF=$val ;;
      GRAFANA_IMAGE) [[ -z $REL_GRAFANA_REF ]] || return 1; REL_GRAFANA_REF=$val ;;
      OBSERVER_IMAGE) [[ -z $REL_OBSERVER_REF ]] || return 1; REL_OBSERVER_REF=$val ;;
      *) return 1 ;;
    esac
  done
  [[ $NEW_VERSION == "$expected" ]] || return 1
  [[ $REL_API_REF =~ ^ghcr\.io/ilyalivingstone/ai-advent-challenge-10/day33-api@sha256:[0-9a-f]{64}$ ]] || return 1
  [[ $REL_WEB_REF =~ ^ghcr\.io/ilyalivingstone/ai-advent-challenge-10/day33-web@sha256:[0-9a-f]{64}$ ]] || return 1
  [[ $REL_CADDY_REF =~ ^ghcr\.io/ilyalivingstone/ai-advent-challenge-10/day33-caddy@sha256:[0-9a-f]{64}$ ]] || return 1
  [[ $REL_PROMETHEUS_REF =~ ^ghcr\.io/ilyalivingstone/ai-advent-challenge-10/day33-prometheus@sha256:[0-9a-f]{64}$ ]] || return 1
  [[ $REL_GRAFANA_REF =~ ^ghcr\.io/ilyalivingstone/ai-advent-challenge-10/day33-grafana@sha256:[0-9a-f]{64}$ ]] || return 1
  [[ $REL_OBSERVER_REF =~ ^ghcr\.io/ilyalivingstone/ai-advent-challenge-10/day33-observer@sha256:[0-9a-f]{64}$ ]] || return 1
}
verify_image_ref() {
  local ref=$1 expected=$2 strict=${3:-1} info
  info=$(docker image inspect "$ref") || return 1
  printf '%s' "$info" | python3 -c '
import json, sys
try:
    data = json.load(sys.stdin)
except Exception:
    sys.exit(1)
if not isinstance(data, list) or len(data) != 1 or not isinstance(data[0], dict):
    sys.exit(1)
d = data[0]
if d.get("Os") != "linux" or d.get("Architecture") != "amd64":
    sys.exit(1)
ref, expected, strict = sys.argv[1], sys.argv[2], sys.argv[3] == "1"
if ref not in (d.get("RepoDigests") or []):
    sys.exit(1)
labels = (d.get("Config") or {}).get("Labels") or {}
if labels.get("org.opencontainers.image.revision") != expected:
    sys.exit(1)
source = labels.get("org.opencontainers.image.source", "")
if strict and source != "https://github.com/IlyaLivingstone/ai-advent-challenge-10":
    sys.exit(1)
if source and source != "https://github.com/IlyaLivingstone/ai-advent-challenge-10":
    sys.exit(1)
ident = d.get("Id")
if not isinstance(ident, str) or not ident.startswith("sha256:") or len(ident) != 71:
    sys.exit(1)
print(ident)
' "$ref" "$expected" "$strict" || return 1
}
resolve_new_images() {
  IMG_API=$(verify_image_ref "$REL_API_REF" "$NEW_VERSION" 1) || return 1
  IMG_WEB=$(verify_image_ref "$REL_WEB_REF" "$NEW_VERSION" 1) || return 1
  IMG_CADDY=$(verify_image_ref "$REL_CADDY_REF" "$NEW_VERSION" 1) || return 1
  IMG_PROMETHEUS=$(verify_image_ref "$REL_PROMETHEUS_REF" "$NEW_VERSION" 1) || return 1
  IMG_GRAFANA=$(verify_image_ref "$REL_GRAFANA_REF" "$NEW_VERSION" 1) || return 1
  IMG_OBSERVER=$(verify_image_ref "$REL_OBSERVER_REF" "$NEW_VERSION" 1) || return 1
}
compose_legacy() {
  local release_env=$1
  shift
  docker compose -p second-brain --project-directory "$bootstrap" -f "$legacy_compose" \
    --env-file "$legacy_env" --env-file "$release_env" "$@"
}
compose_new() {
  local dir=$1 file=$2 release_env=$3
  shift 3
  docker compose -p second-brain --project-directory "$dir" -f "$file" \
    --env-file "$legacy_env" --env-file "$runtime_env" --env-file "$release_env" "$@"
}
service_id() {
  local mode=$1 dir=$2 file=$3 release_env=$4 service=$5 cid
  if [[ $mode == legacy ]]; then
    cid=$(compose_legacy "$release_env" ps -q "$service" 2>/dev/null) || return 1
  else
    cid=$(compose_new "$dir" "$file" "$release_env" ps -q "$service" 2>/dev/null) || return 1
  fi
  cid=$(printf '%s' "$cid" | tr -d ' \n\r')
  [[ $cid =~ ^[0-9a-f]{12}$ || $cid =~ ^[0-9a-f]{64}$ ]] || return 1
  printf '%s\n' "$cid"
}
# BEGIN verify_mounts
verify_mounts() {
  local cid=$1 required=${2:-} forbidden=${3:-} mounts
  mounts=$(docker inspect --format '{{json .Mounts}}' -- "$cid" 2>/dev/null) || return 1
  printf '%s' "$mounts" | python3 -c '
import json, sys
try:
    mounts = json.load(sys.stdin)
except Exception:
    sys.exit(1)
if not isinstance(mounts, list):
    sys.exit(1)
required = [value for value in sys.argv[1].split(";") if value]
forbidden = [value for value in sys.argv[2].split(";") if value]
def spec(value):
    parts = value.split("|")
    if len(parts) != 3:
        raise ValueError("bad mount spec")
    typ, key, dest = parts
    if typ not in ("bind", "volume") or not key or not dest:
        raise ValueError("bad mount spec")
    return typ, key, dest
def matches(mount, typ, key, dest):
    if not isinstance(mount, dict):
        return False
    if mount.get("Type") != typ or mount.get("Destination") != dest:
        return False
    if typ == "bind":
        if mount.get("Name") not in (None, ""):
            return False
        return mount.get("Source") == key
    name = mount.get("Name")
    source = mount.get("Source")
    if name != key or not isinstance(source, str):
        return False
    return source.startswith("/") and source.endswith("/volumes/" + name + "/_data")
try:
    for item in required:
        typ, key, dest = spec(item)
        if not any(matches(mount, typ, key, dest) for mount in mounts):
            sys.exit(1)
    for item in forbidden:
        typ, key, dest = spec(item)
        for mount in mounts:
            if not isinstance(mount, dict):
                sys.exit(1)
            if mount.get("Type") != typ or mount.get("Destination") != dest:
                continue
            if key == "*":
                sys.exit(1)
            if typ == "bind" and mount.get("Source") == key:
                sys.exit(1)
            if typ == "volume" and mount.get("Name") == key:
                sys.exit(1)
except ValueError:
    sys.exit(1)
' "$required" "$forbidden"
}
# END verify_mounts
verify_service() {
  local mode=$1 dir=$2 file=$3 release_env=$4 service=$5 expected_image=$6
  local need_health=$7 required_mounts=${8:-} forbidden_mounts=${9:-}
  local cid info real_id image status health project svc workdir configs
  cid=$(service_id "$mode" "$dir" "$file" "$release_env" "$service") || return 1
  info=$(docker inspect --format '{{.Id}}|{{.Image}}|{{.State.Status}}|{{with index .State "Health"}}{{.Status}}{{end}}|{{index .Config.Labels "com.docker.compose.project"}}|{{index .Config.Labels "com.docker.compose.service"}}|{{index .Config.Labels "com.docker.compose.project.working_dir"}}|{{index .Config.Labels "com.docker.compose.project.config_files"}}' -- "$cid" 2>/dev/null) || return 1
  IFS='|' read -r real_id image status health project svc workdir configs <<<"$info"
  [[ $real_id == "$cid"* ]] || return 1
  [[ $image == "$expected_image" && $status == running ]] || return 1
  if [[ $need_health == 1 ]]; then
    [[ $health == healthy ]] || return 1
  fi
  [[ $project == second-brain && $svc == "$service" ]] || return 1
  [[ $workdir == "$dir" && $configs == "$file" ]] || return 1
  if [[ -n $required_mounts || -n $forbidden_mounts ]]; then
    verify_mounts "$cid" "$required_mounts" "$forbidden_mounts" || return 1
  fi
}
snapshot_db() {
  local ids short_id info
  mapfile -t ids < <(docker ps -q \
    --filter 'label=com.docker.compose.project=second-brain' \
    --filter 'label=com.docker.compose.service=db')
  [[ ${#ids[@]} == 1 ]] || return 1
  short_id=${ids[0]}
  [[ $short_id =~ ^[0-9a-f]{12}$ || $short_id =~ ^[0-9a-f]{64}$ ]] || return 1
  info=$(docker inspect --format '{{.Id}}|{{.Image}}' -- "$short_id" 2>/dev/null) || return 1
  IFS='|' read -r DB_ID DB_IMAGE_ID <<<"$info"
  [[ $DB_ID =~ ^[0-9a-f]{64}$ && $DB_ID == "$short_id"* ]] || return 1
  [[ $DB_IMAGE_ID == sha256:* && ${#DB_IMAGE_ID} == 71 ]] || return 1
}
verify_db_unchanged() {
  local info real_id image status health project svc
  info=$(docker inspect --format '{{.Id}}|{{.Image}}|{{.State.Status}}|{{with index .State "Health"}}{{.Status}}{{end}}|{{index .Config.Labels "com.docker.compose.project"}}|{{index .Config.Labels "com.docker.compose.service"}}' -- "$DB_ID" 2>/dev/null) || return 1
  IFS='|' read -r real_id image status health project svc <<<"$info"
  [[ $real_id == "$DB_ID" && $image == "$DB_IMAGE_ID" ]] || return 1
  [[ $status == running && $health == healthy ]] || return 1
  [[ $project == second-brain && $svc == db ]] || return 1
  verify_mounts "$DB_ID" 'volume|second-brain_db_data|/var/lib/postgresql/data' ''
}
fetch_url() {
  local url=$1
  curl -q --silent --fail --show-error --max-time 6 --max-filesize 16384 \
    --noproxy '*' --resolve "$site_host:443:127.0.0.1" "$url" 2>/dev/null
}
verify_endpoints() {
  local expected=$1 health version release
  health=$(fetch_url "https://$site_host/api/v1/health") || return 1
  version=$(fetch_url "https://$site_host/api/v1/version") || return 1
  release=$(fetch_url "https://$site_host/release.txt") || return 1
  printf '%s' "$health" | python3 -c '
import json, sys
expected = sys.argv[1]
try:
    d = json.load(sys.stdin)
except Exception:
    sys.exit(1)
sys.exit(0 if isinstance(d, dict) and d.get("status") == "UP" and d.get("version") == expected else 1)
' "$expected" || return 1
  printf '%s' "$version" | python3 -c '
import json, sys
expected = sys.argv[1]
try:
    d = json.load(sys.stdin)
except Exception:
    sys.exit(1)
sys.exit(0 if isinstance(d, dict) and d.get("status") == "UP" and d.get("version") == expected else 1)
' "$expected" || return 1
  [[ $release == "$expected" ]]
}
verify_endpoints_retry() {
  local expected=$1 i
  for ((i = 0; i < 10; i++)); do
    if verify_endpoints "$expected"; then return 0; fi
    (( i == 9 )) || sleep 3
  done
  return 1
}
public_code() {
  local path=$1
  curl -q --silent --output /dev/null --write-out '%{http_code}' --max-time 6 \
    --noproxy '*' --resolve "$site_host:443:127.0.0.1" "https://$site_host$path" 2>/dev/null
}
verify_protected_paths() {
  local path code
  for path in /internal/monitoring/v1/summary /actuator/prometheus /metrics '/%69nternal/monitoring/v1/summary'; do
    code=$(public_code "$path") || return 1
    [[ $code == 404 ]] || return 1
  done
}
verify_grafana() {
  local dir=$1 file=$2 release_env=$3 mapping hostport code
  mapping=$(compose_new "$dir" "$file" "$release_env" port grafana 3000 2>/dev/null) || return 1
  [[ $mapping =~ ^127\.0\.0\.1:([1-9][0-9]{0,4})$ ]] || return 1
  hostport=${BASH_REMATCH[1]}
  (( hostport <= 65535 )) || return 1
  code=$(curl -q --silent --output /dev/null --write-out '%{http_code}' --max-time 6 --noproxy '*' \
    "http://127.0.0.1:$hostport/api/dashboards/uid/day33-second-brain" 2>/dev/null) || return 1
  [[ $code == 401 ]]
}
verify_prometheus() {
  local dir=$1 file=$2 release_env=$3 i payload
  for ((i = 0; i < 20; i++)); do
    payload=$(compose_new "$dir" "$file" "$release_env" exec -T prometheus \
      wget -qO- 'http://127.0.0.1:9090/api/v1/targets' 2>/dev/null) || payload=
    if printf '%s' "$payload" | python3 -c '
import json, sys
try:
    d = json.load(sys.stdin)
except Exception:
    sys.exit(1)
targets = d.get("data", {}).get("activeTargets", []) if isinstance(d, dict) else []
if not isinstance(targets, list):
    sys.exit(1)
if not any(isinstance(t, dict) and t.get("labels", {}).get("job") == "second-brain" and t.get("health") == "up" for t in targets):
    sys.exit(1)
'; then
      return 0
    fi
    (( i == 19 )) || sleep 3
  done
  return 1
}
verify_legacy_stack() {
  local release_env=$1 expected_sha=$2 api_id=$3 web_id=$4 caddy_id=$5
  verify_service legacy "$bootstrap" "$legacy_compose" "$release_env" api "$api_id" 1 \
    "bind|$expected_model_source|/models" '' || return 1
  verify_service legacy "$bootstrap" "$legacy_compose" "$release_env" web "$web_id" 1 || return 1
  verify_service legacy "$bootstrap" "$legacy_compose" "$release_env" caddy "$caddy_id" 1 \
    "bind|$expected_legacy_caddy_source|/etc/caddy/Caddyfile;volume|second-brain_caddy_data|/data;volume|second-brain_caddy_config|/config" '' || return 1
  verify_db_unchanged || return 1
  verify_endpoints_retry "$expected_sha"
}
verify_new_stack() {
  local dir=$1 file=$2 release_env=$3 expected_sha=$4 check_hardened=${5:-1}
  load_new_release_env "$release_env" "$expected_sha" || return 1
  resolve_new_images || return 1
  verify_service new "$dir" "$file" "$release_env" api "$IMG_API" 1 \
    "bind|$expected_model_source|/models" '' || return 1
  verify_service new "$dir" "$file" "$release_env" web "$IMG_WEB" 1 || return 1
  verify_service new "$dir" "$file" "$release_env" caddy "$IMG_CADDY" 1 \
    'volume|second-brain_caddy_data|/data;volume|second-brain_caddy_config|/config' \
    'bind|*|/etc/caddy/Caddyfile' || return 1
  verify_service new "$dir" "$file" "$release_env" prometheus "$IMG_PROMETHEUS" 1 \
    'volume|second-brain_prometheus_data|/prometheus' '' || return 1
  verify_service new "$dir" "$file" "$release_env" grafana "$IMG_GRAFANA" 1 \
    'volume|second-brain_grafana_data|/var/lib/grafana' '' || return 1
  verify_service new "$dir" "$file" "$release_env" observer "$IMG_OBSERVER" 0 \
    'volume|second-brain_observer_data|/state' '' || return 1
  verify_db_unchanged || return 1
  verify_endpoints_retry "$expected_sha" || return 1
  if [[ $check_hardened == 1 ]]; then
    verify_protected_paths || return 1
    verify_grafana "$dir" "$file" "$release_env" || return 1
    verify_prometheus "$dir" "$file" "$release_env" || return 1
    [[ -n $(compose_new "$dir" "$file" "$release_env" ps --status running -q observer 2>/dev/null) ]] || return 1
  fi
}

previous_api_id= previous_web_id= previous_caddy_id=
if [[ $previous_kind == legacy ]]; then
  load_legacy_release_env "$previous_release_env" "$previous_sha" ||
    fail 'Legacy release manifest is invalid.'
  previous_api_id=$(verify_image_ref "$LEGACY_API_REF" "$previous_sha" 0) ||
    fail 'Legacy API image is missing or changed.'
  previous_web_id=$(verify_image_ref "$LEGACY_WEB_REF" "$previous_sha" 0) ||
    fail 'Legacy Web image is missing or changed.'
  legacy_caddy_ps=$(compose_legacy "$previous_release_env" ps -q caddy 2>/dev/null) ||
    fail 'Legacy caddy container is not identifiable.'
  legacy_caddy_ps=$(printf '%s' "$legacy_caddy_ps" | tr -d ' \n\r')
  previous_caddy_id=$(docker inspect --format '{{.Image}}' -- "$legacy_caddy_ps" 2>/dev/null) ||
    fail 'Legacy caddy image id is unavailable.'
  [[ $previous_caddy_id == sha256:* && ${#previous_caddy_id} == 71 ]] ||
    fail 'Legacy caddy image id is invalid.'
  caddy_tag_id=$(docker image inspect --format '{{.Id}}' caddy:2.10.2-alpine 2>/dev/null) ||
    fail 'The pinned legacy caddy image is unavailable.'
  [[ $caddy_tag_id == "$previous_caddy_id" ]] ||
    fail 'Legacy caddy tag no longer matches the running container.'
  snapshot_db || fail 'The existing second_brain db container is not identifiable.'
  verify_legacy_stack "$previous_release_env" "$previous_sha" "$previous_api_id" "$previous_web_id" "$previous_caddy_id" ||
    fail 'The active Day 32 stack is not healthy or does not match its release.'
else
  snapshot_db || fail 'The existing second_brain db container is not identifiable.'
  verify_new_stack "$previous_dir" "$previous_compose" "$previous_release_env" "$previous_sha" 1 ||
    fail 'The active in-place release is not healthy or does not match its manifest.'
fi

# The server-side check rejects stale/unknown main SHAs even if CI is stale.
ls_remote=$(GIT_TERMINAL_PROMPT=0 timeout 20 git ls-remote --exit-code \
  "https://github.com/$expected_repo.git" refs/heads/main 2>/dev/null) ||
  fail 'Could not verify main SHA with the repository.'
mapfile -t remote_lines <<<"$ls_remote"
[[ ${#remote_lines[@]} == 1 ]] || fail 'Unexpected main ref response.'
read -r remote_sha remote_ref <<<"${remote_lines[0]}"
[[ $remote_sha == "$sha" && $remote_ref == refs/heads/main ]] ||
  fail 'The requested SHA is not the current main tip.'

mkdir -p -- "$root/releases"
candidate=$(mktemp -d "$root/releases/$sha.XXXXXX") ||
  fail 'Could not create a release directory.'
release_name=${candidate##*/}
[[ $release_name =~ ^[0-9a-f]{40}\.[A-Za-z0-9]+$ ]] || fail 'Unexpected release directory name.'
cp -- "$inplace/compose.yaml" "$candidate/compose.yaml"
chmod 0600 "$candidate/compose.yaml"
printf '%s\n' "$(sha256_file "$candidate/compose.yaml")" > "$candidate/compose.sha256"
chmod 0600 "$candidate/compose.sha256"
candidate_env="$candidate/release.env"
{
  printf 'BRAIN_VERSION=%s\n' "$sha"
  printf 'API_IMAGE=ghcr.io/ilyalivingstone/ai-advent-challenge-10/day33-api@%s\n' "${req_digest[API]}"
  printf 'WEB_IMAGE=ghcr.io/ilyalivingstone/ai-advent-challenge-10/day33-web@%s\n' "${req_digest[WEB]}"
  printf 'CADDY_IMAGE=ghcr.io/ilyalivingstone/ai-advent-challenge-10/day33-caddy@%s\n' "${req_digest[CADDY]}"
  printf 'PROMETHEUS_IMAGE=ghcr.io/ilyalivingstone/ai-advent-challenge-10/day33-prometheus@%s\n' "${req_digest[PROMETHEUS]}"
  printf 'GRAFANA_IMAGE=ghcr.io/ilyalivingstone/ai-advent-challenge-10/day33-grafana@%s\n' "${req_digest[GRAFANA]}"
  printf 'OBSERVER_IMAGE=ghcr.io/ilyalivingstone/ai-advent-challenge-10/day33-observer@%s\n' "${req_digest[OBSERVER]}"
} > "$candidate_env"
chmod 0600 "$candidate_env"
compose_new "$candidate" "$candidate/compose.yaml" "$candidate_env" config --quiet >/dev/null 2>&1 ||
  fail 'Candidate Compose configuration is invalid; nothing was switched.'

auth_dir= scratch_current= scratch_previous= armed=0 deployed=0
finish() {
  local status=$?
  trap '' HUP INT TERM PIPE
  if [[ -n $auth_dir ]]; then
    rm -f -- "$auth_dir/config.json" 2>/dev/null || true
    rmdir -- "$auth_dir" 2>/dev/null || true
  fi
  [[ -z $scratch_current ]] || rm -f -- "$scratch_current"
  [[ -z $scratch_previous ]] || rm -f -- "$scratch_previous"
  if (( armed && ! deployed )); then
    if rollback_previous; then
      printf 'Day33 in-place: automatic rollback to %s succeeded; database was not restored.\n' "$previous_sha" >&2 || true
    else
      printf 'Day33 in-place: automatic rollback failed; database was not restored. Inspect state before further action.\n' >&2 || true
    fi
    exit 1
  fi
  exit "$status"
}
trap finish EXIT
trap 'exit 1' HUP INT TERM PIPE

auth_parent=$inplace
if [[ -d /dev/shm && -w /dev/shm ]]; then auth_parent=/dev/shm; fi
auth_dir=$(mktemp -d "$auth_parent/.day33-registry.XXXXXX") || fail 'Could not create registry auth directory.'
chmod 0700 "$auth_dir"
auth=$(printf '%s:%s' "$actor" "$token" | base64 | tr -d '\n') || fail 'Could not prepare GHCR auth.'
unset actor token
printf '{"auths":{"ghcr.io":{"auth":"%s"}}}\n' "$auth" > "$auth_dir/config.json" || fail 'Could not prepare GHCR auth.'
unset auth
for role in "${roles[@]}"; do
  ref="ghcr.io/ilyalivingstone/ai-advent-challenge-10/${role_repo[$role]}@${req_digest[$role]}"
  docker --config "$auth_dir" pull --quiet --platform linux/amd64 "$ref" >/dev/null 2>&1 ||
    fail "Could not pull the pinned $role image."
done
rm -f -- "$auth_dir/config.json" || fail 'Could not remove the temporary registry auth.'
rmdir -- "$auth_dir" || fail 'Could not remove the temporary registry auth directory.'
auth_dir=
load_new_release_env "$candidate_env" "$sha" || fail 'Candidate release manifest is invalid.'
resolve_new_images || fail 'A pulled image failed digest, platform or provenance validation.'

backup="$root/backups/before-$release_name.dump"
[[ -d $root/backups && ! -L $root/backups ]] || fail 'Missing backups directory.'
bash "$inplace/backup.sh" "$backup" >/dev/null ||
  fail 'Backup or restore rehearsal failed; refusing to switch.'
[[ -f $backup && ! -L $backup && -s $backup ]] || fail 'Backup is missing or empty.'
if [[ $previous_kind == legacy ]]; then
  verify_legacy_stack "$previous_release_env" "$previous_sha" "$previous_api_id" "$previous_web_id" "$previous_caddy_id" ||
    fail 'The previous Day 32 stack changed during preparation.'
else
  verify_new_stack "$previous_dir" "$previous_compose" "$previous_release_env" "$previous_sha" 1 ||
    fail 'The previous in-place stack changed during preparation.'
fi

rollback_previous() {
  local ok=1
  if [[ $previous_kind == legacy ]]; then
    compose_new "$candidate" "$candidate/compose.yaml" "$candidate_env" rm --stop --force \
      prometheus grafana observer >/dev/null 2>&1 || true
    if compose_legacy "$previous_release_env" up -d --no-deps --no-build --pull never \
      --wait --wait-timeout 240 api web caddy >/dev/null 2>&1; then
      if verify_legacy_stack "$previous_release_env" "$previous_sha" "$previous_api_id" "$previous_web_id" "$previous_caddy_id"; then
        ok=0
      fi
    fi
  else
    if compose_new "$previous_dir" "$previous_compose" "$previous_release_env" up -d --no-deps \
      --no-build --pull never --wait --wait-timeout 240 api web caddy prometheus grafana observer >/dev/null 2>&1; then
      if verify_new_stack "$previous_dir" "$previous_compose" "$previous_release_env" "$previous_sha" 1; then
        ok=0
      fi
    fi
  fi
  return "$ok"
}

armed=1
compose_new "$candidate" "$candidate/compose.yaml" "$candidate_env" up -d --no-deps --no-build \
  --pull never --wait --wait-timeout 240 api web caddy prometheus grafana observer >/dev/null 2>&1 ||
  fail 'Candidate did not start.'
verify_new_stack "$candidate" "$candidate/compose.yaml" "$candidate_env" "$sha" 1 ||
  fail 'Candidate failed health, version or isolation verification.'

scratch_previous=$(mktemp "$inplace/.previous.XXXXXX") || fail 'Could not prepare previous pointer.'
printf '%s\n' "$previous_record" > "$scratch_previous"
chmod 0600 "$scratch_previous"
python3 -c 'import os,sys; os.replace(sys.argv[1], sys.argv[2])' "$scratch_previous" "$previous_pointer" ||
  fail 'Could not publish previous pointer.'
scratch_previous=
scratch_current=$(mktemp "$root/.current.XXXXXX") || fail 'Could not prepare current pointer.'
printf 'day33-inplace-v1 %s %s %s\n' "$sha" "$run" "$release_name" > "$scratch_current"
chmod 0600 "$scratch_current"
python3 -c 'import os,sys; os.replace(sys.argv[1], sys.argv[2])' "$scratch_current" "$release_pointer" ||
  fail 'Could not publish current pointer.'
scratch_current=
deployed=1
armed=0
printf 'Day33 in-place: deployed %s run %s.\n' "$sha" "$run"
