#!/usr/bin/env bash
# Hosted CI only. No VPS, real registry credentials, or shared Compose project.
set -Eeuo pipefail
trap 'printf "Day31 Compose fixture failed at line %s\n" "$LINENO" >&2' ERR
[[ ${GITHUB_ACTIONS:-} == true && ${RUNNER_ENVIRONMENT:-} == github-hosted && $(uname -m) == x86_64 ]] || {
  echo 'The disposable rollback test requires a hosted x86_64 GitHub runner.' >&2
  exit 1
}
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
docker_bin=$(command -v docker)
project=second-brain
baseline_sha=${GITHUB_SHA:?}
candidate_sha=$(printf '%040d' 1)
[[ $baseline_sha != "$candidate_sha" ]]
unset API_IMAGE WEB_IMAGE BRAIN_VERSION BRAIN_SITE BRAIN_BIND BRAIN_MODEL_HOST_DIR
unset POSTGRES_PASSWORD BRAIN_INVITE DEEPSEEK_API_KEY BRAIN_HTTP_PORT BRAIN_HTTPS_PORT
unset DOCKER_HOST DOCKER_CONTEXT DOCKER_TLS DOCKER_TLS_VERIFY DOCKER_CERT_PATH DOCKER_CONFIG
unset COMPOSE_ENV_FILES COMPOSE_FILE
# The trusted entry point requires this literal project label. Only use it on
# a hosted runner after the earlier smoke stack has removed all its resources.
filter="label=com.docker.compose.project=$project"
containers=$("$docker_bin" ps -aq --filter "$filter")
volumes=$("$docker_bin" volume ls -q --filter "$filter")
networks=$("$docker_bin" network ls -q --filter "$filter")
if [[ -n $containers || -n $volumes || -n $networks ]]; then
  echo 'Refusing to reuse a pre-existing Compose project.' >&2
  exit 1
fi
root=$(mktemp -d)
root=$(cd -- "$root" && pwd -P)
registry="day31-rollback-$(basename -- "$root" | tr '[:upper:]' '[:lower:]' | tr -cd 'a-z0-9')"
source_url=https://github.com/IlyaLivingstone/ai-advent-challenge-10
ghcr_prefix=ghcr.io/ilyalivingstone/ai-advent-challenge-10/
cleanup() {
  local result=$?
  if ((result != 0)); then
    "$docker_bin" compose -p "$project" --env-file "$root/.env" -f "$root/bootstrap/compose.yaml" ps || true
    "$docker_bin" compose -p "$project" --env-file "$root/.env" -f "$root/bootstrap/compose.yaml" logs --tail 50 || true
  fi
  "$docker_bin" compose -p "$project" --env-file "$root/.env" -f "$root/bootstrap/compose.yaml" \
    down --volumes --remove-orphans || true
  "$docker_bin" rm -fv "$registry" >/dev/null 2>&1 || true
  # mktemp gives this test its own absolute directory; do not touch the checkout.
  if [[ $root == /* && -d $root && -O $root && $root != / ]]; then rm -rf -- "$root"; fi
}
trap cleanup EXIT

read -r http_port https_port < <(python3 - <<'PY'
import socket
with socket.socket() as a, socket.socket() as b:
    for sock in (a, b):
        sock.bind(('127.0.0.1', 0))
    print(a.getsockname()[1], b.getsockname()[1])
PY
)
mkdir -p "$root/bootstrap/infra/models" "$root/infra" "$root/bin"
cp compose.yaml "$root/bootstrap/compose.yaml"
cp infra/Caddyfile "$root/bootstrap/infra/Caddyfile"
cp infra/{compose,backup}.sh "$root/infra/"
cp infra/deploy.sh "$root/deploy.sh"
printf '%s\n' day31.invalid > "$root/site-host"
printf '%s\n' ilyalivingstone/ai-advent-challenge-10 > "$root/repository"
printf '%s\n' "$root/.env" > "$root/runtime-env-path"
printf '%s\n' \
  POSTGRES_PASSWORD=ci-disposable-db BRAIN_INVITE=ci-disposable-invite \
  BRAIN_SITE=http://localhost BRAIN_BIND=127.0.0.1 \
  "BRAIN_HTTP_PORT=$http_port" "BRAIN_HTTPS_PORT=$https_port" \
  "BRAIN_VERSION=$baseline_sha" > "$root/.env"

compose() {
  "$docker_bin" compose -p "$project" --env-file "$root/.env" -f "$root/bootstrap/compose.yaml" "$@"
}
compose up -d --no-build --wait --wait-timeout 240
compose exec -T db psql -v ON_ERROR_STOP=1 -U brain -d second_brain <<'SQL'
CREATE TABLE ci_rollback_sentinel (value text NOT NULL);
INSERT INTO ci_rollback_sentinel VALUES ('synthetic-data-before-first-deploy');
SQL
db_before=$(compose ps -q db)
caddy_before=$(compose ps -q caddy)
api_before=$("$docker_bin" inspect -f '{{.Image}}' "$(compose ps -q api)")
web_before=$("$docker_bin" inspect -f '{{.Image}}' "$(compose ps -q web)")
printf '%s %s %s\n' "$baseline_sha" "$api_before" "$web_before" > "$root/baseline"
# Match the configured Caddy Host while routing only to IPv4 loopback.
base=http://localhost:$http_port
curl_local() {
  curl -fsS --noproxy '*' --resolve "localhost:$http_port:127.0.0.1" --max-time 10 "$base$1"
}
test "$(curl_local /release.txt)" = "$baseline_sha"
echo 'Day31 fixture: baseline Web version confirmed on loopback'

"$docker_bin" run -d --name "$registry" -p 127.0.0.1::5000 registry:2.8.3 >/dev/null
registry_addr=$("$docker_bin" port "$registry" 5000/tcp)
curl --silent --show-error --fail --noproxy '*' --retry 10 --retry-connrefused --max-time 3 \
  "http://$registry_addr/v2/" >/dev/null
api_tag="$registry_addr/api:$candidate_sha"
web_tag="$registry_addr/web:$candidate_sha"
"$docker_bin" build -t "$api_tag" - <<DOCKERFILE
FROM second-brain-api:local
ENV BRAIN_VERSION=$candidate_sha
LABEL org.opencontainers.image.source=$source_url org.opencontainers.image.revision=$candidate_sha
DOCKERFILE
"$docker_bin" build -t "$web_tag" - <<DOCKERFILE
FROM second-brain-web:local
LABEL org.opencontainers.image.source=$source_url org.opencontainers.image.revision=$candidate_sha
RUN echo intentionally-wrong-candidate-version > /srv/release.txt
DOCKERFILE
"$docker_bin" push "$api_tag"
"$docker_bin" push "$web_tag"
"$docker_bin" pull "$api_tag"
"$docker_bin" pull "$web_tag"
api_digest=$("$docker_bin" image inspect --format '{{index .RepoDigests 0}}' "$api_tag")
web_digest=$("$docker_bin" image inspect --format '{{index .RepoDigests 0}}' "$web_tag")
api_digest=${api_digest##*@}
web_digest=${web_digest##*@}
[[ $api_digest =~ ^sha256:[0-9a-f]{64}$ && $web_digest =~ ^sha256:[0-9a-f]{64}$ ]]
test_env=("PATH=$root/bin:$PATH" "CI_TEST_ROOT=$root" "CI_TEST_DOCKER=$docker_bin"
          "CI_TEST_LOCAL_REGISTRY=$registry_addr/" "CI_TEST_GHCR_PREFIX=$ghcr_prefix" "CI_TEST_HTTP_BASE=$base"
          "CI_TEST_CANDIDATE_SHA=$candidate_sha" "CI_TEST_HTTP_PORT=$http_port")

# Keep both adapters scoped to the child process. Docker still pulls candidate
# manifests by digest from the loopback registry and Compose runs real services.
cat > "$root/bin/docker" <<'PY'
#!/usr/bin/env python3
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile

docker = os.environ['CI_TEST_DOCKER']
local = os.environ['CI_TEST_LOCAL_REGISTRY']
ghcr = os.environ['CI_TEST_GHCR_PREFIX']
args = sys.argv[1:]
if args[0] == '--config':
    assert args[2:6] == ['pull', '--quiet', '--platform', 'linux/amd64'], args
    assert len(args) == 7 and re.fullmatch(re.escape(ghcr) + r'(api|web)@sha256:[0-9a-f]{64}', args[6]), args
if args[0] == 'compose':
    project = args.index('--project-name') + 1
    assert args[project] == 'second-brain', args
    with tempfile.TemporaryDirectory(dir=os.environ['CI_TEST_ROOT'], prefix='compose-env-') as name:
        for i, arg in enumerate(args[:-1]):
            if arg == '--env-file':
                original = Path(args[i+1])
                content = original.read_text()
                if ghcr in content:
                    adapted = Path(name) / f'{i}.env'
                    adapted.write_text(content.replace(ghcr, local))
                    args[i+1] = str(adapted)
        sys.exit(subprocess.call([docker, *args]))
mapped = [local + arg[len(ghcr):] if arg.startswith(ghcr) else arg for arg in args]
if mapped != args and ('inspect' in args[:2]):
    result = subprocess.run([docker, *mapped], stdout=subprocess.PIPE)
    sys.stdout.buffer.write(result.stdout.replace(local.encode(), ghcr.encode()))
    sys.exit(result.returncode)
os.execv(docker, [docker, *mapped])
PY
cat > "$root/bin/curl" <<'PY'
#!/usr/bin/env python3
import json
import os
from pathlib import Path
import subprocess
import sys
from urllib.parse import urlsplit

args = [arg for arg in sys.argv[1:] if arg.startswith('https://')]
assert len(args) == 1, sys.argv
url = urlsplit(args[0])
assert url.netloc == 'day31.invalid', url.netloc
reply = subprocess.run(['/usr/bin/curl', '-fsS', '--noproxy', '*', '--max-time', '10',
                        '--resolve', f'localhost:{os.environ["CI_TEST_HTTP_PORT"]}:127.0.0.1',
                        os.environ['CI_TEST_HTTP_BASE'] + url.path], stdout=subprocess.PIPE)
if reply.returncode == 0:
    root = Path(os.environ['CI_TEST_ROOT'])
    if url.path == '/api/v1/version' and json.loads(reply.stdout).get('version') == os.environ['CI_TEST_CANDIDATE_SHA']:
        (root / 'saw-candidate-api').touch()
    if url.path == '/release.txt' and reply.stdout.strip() == b'intentionally-wrong-candidate-version':
        (root / 'saw-bad-candidate-web').touch()
sys.stdout.buffer.write(reply.stdout)
sys.exit(reply.returncode)
PY
chmod 700 "$root/bin/"{docker,curl}

# Candidate deliberately has a healthy web service with the wrong release.txt.
# Success means a rejected deploy *after* observing it and a verified rollback.
if printf '%s 1 %s %s\nci-rollback ghs_synthetic_test\n' "$candidate_sha" "$api_digest" "$web_digest" |
  env "${test_env[@]}" bash "$root/deploy.sh" > "$root/deploy.log" 2>&1; then
  cat "$root/deploy.log" >&2
  echo 'Faulty candidate was accepted' >&2
  exit 1
fi
cat "$root/deploy.log"
grep -Fq 'Candidate failed version or health verification.' "$root/deploy.log"
grep -Fq "rolled back application to $baseline_sha; database not restored." "$root/deploy.log"
test ! -e "$root/current"
backup=("$root/backups/"*.dump)
test "${#backup[@]}" -eq 1
test -s "${backup[0]}"
test -f "$root/saw-candidate-api"
test -f "$root/saw-bad-candidate-web"
test "$(curl_local /release.txt)" = "$baseline_sha"
for path in health version; do
  curl_local "/api/v1/$path" |
    jq -e --arg sha "$baseline_sha" '.status == "UP" and .version == $sha' >/dev/null
done
test "$db_before" = "$(compose ps -q db)"
test "$caddy_before" = "$(compose ps -q caddy)"
test "$api_before" = "$("$docker_bin" inspect -f '{{.Image}}' "$(compose ps -q api)")"
test "$web_before" = "$("$docker_bin" inspect -f '{{.Image}}' "$(compose ps -q web)")"
test "$(compose exec -T db psql -At -U brain -d second_brain -c 'SELECT value FROM ci_rollback_sentinel')" = \
  synthetic-data-before-first-deploy
echo 'Day 31: first candidate rejected after serving traffic; previous images and synthetic DB data verified'
