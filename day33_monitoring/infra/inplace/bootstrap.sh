#!/usr/bin/env bash
# Administrator-only installer for the in-place Day 33 deployment files.
#
# Usage (as root on the VPS):
#   bash bootstrap.sh [--ci-pubkey FILE] [--no-system] [--target DIR]
#
# It never edits /opt/second-brain/bootstrap, deploy.sh, .env, current,
# nginx, TLS, the Day 31 CI key/gate, Docker containers, volumes or images.
# The existing PostgreSQL container is used only by the deploy/backup helpers.
set -euo pipefail
umask 077

fail() { printf 'Day33 inplace bootstrap: %s\n' "$1" >&2; exit 1; }
src=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
target=/opt/second-brain
no_system=0
ci_pubkey=

while [[ $# -gt 0 ]]; do
  case $1 in
    --target)
      [[ $# -ge 2 && -n $2 ]] || fail '--target needs a directory.'
      target=$2
      shift 2
      ;;
    --ci-pubkey)
      [[ $# -ge 2 && -n $2 ]] || fail '--ci-pubkey needs a file.'
      ci_pubkey=$2
      shift 2
      ;;
    --no-system)
      no_system=1
      shift
      ;;
    *)
      fail 'Unknown argument.'
      ;;
  esac
done

[[ $target == /* ]] || fail 'Target must be an absolute path.'
target=$(cd -- "$target" && pwd -P) || fail 'Target directory is missing.'
if [[ $target != /opt/second-brain ]]; then
  [[ $no_system == 1 ]] || fail 'A non-default target requires --no-system.'
fi
if [[ $no_system == 0 ]]; then
  [[ $(id -u) == 0 ]] || fail 'Run as root, or use --no-system for a local test tree.'
  [[ $target == /opt/second-brain ]] || fail 'System installation only supports /opt/second-brain.'
fi

legacy_compose="$target/bootstrap/compose.yaml"
legacy_caddy="$target/bootstrap/infra/Caddyfile"
expected_legacy_compose=7916eb4cfaaeeea53b11bc61539efff75ff6854f4e5cc616bc681c689571c2d3
expected_legacy_caddy=509fb641ac366942febcc68dee4eca6889b57163811b458b4b9b692040d11293
sha256_file() {
  python3 -c 'import hashlib,sys; print(hashlib.sha256(open(sys.argv[1],"rb").read()).hexdigest())' "$1"
}
[[ -f $legacy_compose && ! -L $legacy_compose ]] || fail 'Legacy bootstrap compose.yaml is missing.'
[[ -f $legacy_caddy && ! -L $legacy_caddy ]] || fail 'Legacy bootstrap Caddyfile is missing.'
[[ $(sha256_file "$legacy_compose") == "$expected_legacy_compose" ]] ||
  fail 'Legacy bootstrap compose.yaml does not match the audited Day 31/32 file.'
[[ $(sha256_file "$legacy_caddy") == "$expected_legacy_caddy" ]] ||
  fail 'Legacy bootstrap Caddyfile does not match the audited Day 31/32 file.'

for file in compose.yaml backup.sh deploy.sh gate.sh telegram_env.sh runtime.env.example; do
  [[ -f $src/$file && ! -L $src/$file ]] || fail "Missing source file: $file"
done

[[ ! -L $target/inplace ]] || fail 'inplace must not be a symlink.'
mkdir -m 0700 -p -- "$target/inplace"
chmod 0700 "$target/inplace"

tmp=
cleanup() {
  local status=$?
  [[ -z $tmp ]] || rm -rf -- "$tmp"
  exit "$status"
}
trap cleanup EXIT
tmp=$(mktemp -d "$target/inplace/.install.XXXXXX")

install -m 0600 -- "$src/compose.yaml" "$tmp/compose.yaml"
install -m 0700 -- "$src/backup.sh" "$tmp/backup.sh"
install -m 0700 -- "$src/deploy.sh" "$tmp/deploy.sh"
install -m 0700 -- "$src/gate.sh" "$tmp/gate.sh"
install -m 0700 -- "$src/telegram_env.sh" "$tmp/telegram_env.sh"
install -m 0600 -- "$src/runtime.env.example" "$tmp/runtime.env.example"
{
  printf '%s  %s\n' "$(sha256_file "$tmp/compose.yaml")" compose.yaml
  printf '%s  %s\n' "$(sha256_file "$tmp/backup.sh")" backup.sh
} > "$tmp/bootstrap.sha256"
chmod 0600 "$tmp/bootstrap.sha256"

# Publish one file at a time without touching an existing operator runtime.env.
for file in compose.yaml backup.sh deploy.sh gate.sh telegram_env.sh runtime.env.example bootstrap.sha256; do
  python3 -c 'import os,sys; os.replace(sys.argv[1], sys.argv[2])' "$tmp/$file" "$target/inplace/$file" ||
    fail "Could not install $file"
done
rmdir -- "$tmp"
tmp=

if [[ -f $target/inplace/runtime.env && ! -L $target/inplace/runtime.env ]]; then
  [[ $(python3 -c 'import os,stat,sys; print(format(stat.S_IMODE(os.lstat(sys.argv[1]).st_mode),"03o"))' "$target/inplace/runtime.env") == 600 ]] ||
    fail 'Existing runtime.env must already be mode 0600.'
fi

if [[ $no_system == 1 ]]; then
  printf 'Day33 inplace files installed into %s/inplace (system access not installed).\n' "$target"
  exit 0
fi

gate_target=/usr/local/libexec/day33-deploy-gate
install -d -m 0755 -- /usr/local/libexec
install -m 0755 -o root -g root -- "$src/gate.sh" "$gate_target"
sudo_tmp=$(mktemp /etc/sudoers.d/.day33-ci.XXXXXX) ||
  fail 'Could not create a temporary sudoers check file.'
install -m 0440 -o root -g root -- "$src/day33-ci.sudoers" "$sudo_tmp"
visudo -cf "$sudo_tmp" >/dev/null || {
  rm -f -- "$sudo_tmp"
  fail 'day33-ci.sudoers failed visudo; nothing was installed in sudoers.d.'
}
install -m 0440 -o root -g root -- "$sudo_tmp" /etc/sudoers.d/day33-ci
rm -f -- "$sudo_tmp"

if [[ -n $ci_pubkey ]]; then
  [[ -f $ci_pubkey && ! -L $ci_pubkey ]] || fail 'CI public key file is missing.'
  key_line=$(python3 -c '
import re, sys
data = open(sys.argv[1], "r", encoding="utf-8").read().splitlines()
if len(data) != 1:
    sys.exit(1)
line = data[0].strip()
if not re.fullmatch(r"(ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp256|ecdsa-sha2-nistp384|ecdsa-sha2-nistp521|sk-[A-Za-z0-9-]+) [A-Za-z0-9+/=]+( [^\\r\\n]*)?", line):
    sys.exit(1)
print(line)
' "$ci_pubkey") || fail 'CI public key must be exactly one OpenSSH public key line.'
  if ! id day33-ci >/dev/null 2>&1; then
    useradd --system --user-group --create-home --home-dir /var/lib/day33-ci \
      --shell /bin/sh day33-ci || fail 'Could not create day33-ci.'
  fi
  groups=" $(id -nG day33-ci) "
  for privileged_group in docker sudo adm root wheel; do
    case $groups in
      *" $privileged_group "*) fail "day33-ci must not be a member of $privileged_group." ;;
    esac
  done
  unset groups
  passwd -l day33-ci >/dev/null 2>&1 || true
  home=$(getent passwd day33-ci | cut -d: -f6)
  [[ $home == /var/lib/day33-ci ]] || fail 'day33-ci home is not the dedicated directory.'
  install -d -m 0755 -o root -g root -- "$home" "$home/.ssh"
  key_tmp=$(mktemp "$home/.ssh/.authorized_keys.XXXXXX")
  printf 'restrict,command="%s" %s\n' "$gate_target" "$key_line" > "$key_tmp"
  chmod 0644 "$key_tmp"
  chown root:root "$key_tmp"
  python3 -c 'import os,sys; os.replace(sys.argv[1], sys.argv[2])' "$key_tmp" "$home/.ssh/authorized_keys" ||
    fail 'Could not install the day33-ci key.'
  unset key_line
fi

printf 'Day33 inplace files installed for %s. Gate: %s; sudoers: /etc/sudoers.d/day33-ci.\n' "$target" "$gate_target"
printf 'Next: operator creates %s/inplace/runtime.env mode 0600; do not run a deploy until the SHA approval step.\n' "$target"
