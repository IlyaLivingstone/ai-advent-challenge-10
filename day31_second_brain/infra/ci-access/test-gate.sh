#!/bin/sh
set -eu
umask 077

cd -- "$(dirname -- "$0")"
tmp=$(mktemp -d "${TMPDIR:-/tmp}/day31-ci-gate.XXXXXXXX")
trap 'status=$?; trap - EXIT; rm -f -- "$tmp/gate" "$tmp/stub" "$tmp/input" "$tmp/output" "$tmp/error"; rmdir -- "$tmp"; exit "$status"' EXIT
trap 'exit 1' HUP INT TERM

# Only the single exact sudo exec is substituted; the real gate is never invoked against sudo.
sudo_exec='exec /usr/bin/env -i /usr/bin/sudo -n -- /opt/second-brain/deploy.sh'
awk -v launcher="$sudo_exec" '
    $0 == launcher { print "exec /usr/bin/env -i /bin/sh ./stub -n -- /opt/second-brain/deploy.sh"; n++; next }
    { print }
    END { if (n != 1) exit 1 }
' gate.sh > "$tmp/gate"
/bin/sh -n "$tmp/gate"

cat > "$tmp/stub" <<'STUB'
set -eu
[ "$#" -eq 3 ]
[ "$1" = '-n' ] && [ "$2" = '--' ] && [ "$3" = /opt/second-brain/deploy.sh ] || exit 1
[ -z "${SSH_ORIGINAL_COMMAND+x}${DAY31_TEST_UNSAFE+x}${DOCKER_HOST+x}${BASH_ENV+x}" ] || exit 1
exec /bin/cat
STUB

cd -- "$tmp"
printf '%s\n' \
    '0123456789abcdef0123456789abcdef01234567 123 sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' \
    'fake-actor fixture-not-a-token' > input
SSH_ORIGINAL_COMMAND=day31-deploy-v1 DAY31_TEST_UNSAFE=retained DOCKER_HOST=fixture BASH_ENV=fixture \
    /bin/sh ./gate < input > output 2> error
cmp input output
[ ! -s error ]

reject() {
    status=0
    "$@" < input > output 2> error || status=$?
    [ "$status" -eq 126 ] && [ ! -s output ] && [ ! -s error ]
}
reject /usr/bin/env -i /bin/sh ./gate
for command in '' ' day31-deploy-v1' 'day31-deploy-v1 ' 'day31-deploy-v1 --' 'day31-deploy-v1; false' 'sh' 'internal-sftp' 'scp -t /tmp' 'DAY31-DEPLOY-V1' 'day31-ci' 'day31-deploy-v1
'; do
    reject /usr/bin/env "SSH_ORIGINAL_COMMAND=$command" /bin/sh ./gate
done
reject /usr/bin/env SSH_ORIGINAL_COMMAND=day31-deploy-v1 /bin/sh ./gate extra
printf '%s\n' 'day31-ci gate smoke: OK (real sudo/SSH not invoked)'
