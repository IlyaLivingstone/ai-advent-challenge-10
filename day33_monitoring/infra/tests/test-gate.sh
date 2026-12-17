#!/bin/sh
# Smoke test for the restricted day33-ci forced-command gate.
# The real gate is never invoked against sudo; only its single exec line is
# substituted in a temporary copy. No SSH, Docker, VPS, GitHub or secrets used.
set -eu
umask 077

gate_source=${1:-$(CDPATH= cd -- "$(dirname -- "$0")/../inplace" && pwd)/gate.sh}
tmp=$(mktemp -d "${TMPDIR:-/tmp}/day33-gate.XXXXXXXX")
trap 'status=$?; trap - EXIT; rm -f -- "$tmp/gate" "$tmp/stub" "$tmp/input" "$tmp/output" "$tmp/error"; rmdir -- "$tmp"; exit "$status"' EXIT
trap 'exit 1' HUP INT TERM

sudo_exec='exec /usr/bin/env -i /usr/bin/sudo -n -- /opt/second-brain/inplace/deploy.sh'
awk -v launcher="$sudo_exec" '
    $0 == launcher { print "exec /usr/bin/env -i /bin/sh ./stub -n -- /opt/second-brain/inplace/deploy.sh"; n++; next }
    { print }
    END { if (n != 1) exit 1 }
' "$gate_source" > "$tmp/gate"
/bin/sh -n "$tmp/gate"

cat > "$tmp/stub" <<'STUB'
set -eu
[ "$#" -eq 3 ]
[ "$1" = '-n' ] && [ "$2" = '--' ] && [ "$3" = /opt/second-brain/inplace/deploy.sh ] || exit 1
[ -z "${SSH_ORIGINAL_COMMAND+x}${DAY33_TEST_UNSAFE+x}${DOCKER_HOST+x}${BASH_ENV+x}" ] || exit 1
exec /bin/cat
STUB

cd -- "$tmp"
printf '%s\n' \
    'SECOND_BRAIN_DEPLOY_V1' \
    'SHA=0123456789abcdef0123456789abcdef01234567' \
    'RUN=123' \
    'DIGEST_API=sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' \
    'DIGEST_WEB=sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' \
    'DIGEST_CADDY=sha256:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc' \
    'DIGEST_PROMETHEUS=sha256:dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd' \
    'DIGEST_GRAFANA=sha256:eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee' \
    'DIGEST_OBSERVER=sha256:ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff' \
    'ACTOR=fixture-actor' \
    'TOKEN=fixture-not-a-token' > input
SSH_ORIGINAL_COMMAND=day33-deploy-v1 DAY33_TEST_UNSAFE=retained DOCKER_HOST=fixture BASH_ENV=fixture \
    /bin/sh ./gate < input > output 2> error
cmp input output
[ ! -s error ]

reject() {
    status=0
    "$@" < input > output 2> error || status=$?
    [ "$status" -eq 126 ] && [ ! -s output ] && [ ! -s error ]
}
reject /usr/bin/env -i /bin/sh ./gate
for command in '' ' day33-deploy-v1' 'day33-deploy-v1 ' 'day33-deploy-v1 --' 'day33-deploy-v1; false' 'sh' 'internal-sftp' 'scp -t /tmp' 'DAY33-DEPLOY-V1' 'day33-ci' 'day33-deploy-v1
'; do
    reject /usr/bin/env "SSH_ORIGINAL_COMMAND=$command" /bin/sh ./gate
done
reject /usr/bin/env SSH_ORIGINAL_COMMAND=day33-deploy-v1 /bin/sh ./gate extra
printf '%s\n' 'day33-ci gate smoke: OK (real sudo/SSH not invoked)'
