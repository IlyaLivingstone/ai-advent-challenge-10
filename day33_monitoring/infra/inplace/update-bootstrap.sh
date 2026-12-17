#!/usr/bin/env bash
# Safe code-only update of an already installed in-place bootstrap.
#
# Usage (as root on the VPS, from a freshly extracted approved SHA):
#   bash update-bootstrap.sh [--target DIR] [--no-system]
#
# Unlike a first bootstrap:
#   * --ci-pubkey is refused: the existing day33-ci key/authorized_keys stay;
#   * runtime.env, transition.approved, previous, current, the legacy .env and
#     bootstrap files are fingerprinted before and after and must be identical;
#   * the shared deploy.lock is held, the old bootstrap manifest is verified,
#     and the new installed files are verified against this approved source;
#   * the legacy bootstrap compose/Caddy checks, gate/sudoers install and
#     visudo checks are still performed by bootstrap.sh; no check is skipped.
set -euo pipefail
umask 077

fail() { printf 'Day33 inplace bootstrap update: %s\n' "$1" >&2; exit 1; }
src=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
target=/opt/second-brain
no_system=0

while [[ $# -gt 0 ]]; do
  case $1 in
    --target)
      [[ $# -ge 2 && -n $2 ]] || fail '--target needs a directory.'
      target=$2
      shift 2
      ;;
    --no-system)
      no_system=1
      shift
      ;;
    --ci-pubkey)
      fail '--ci-pubkey is not accepted during update; preserve the existing day33-ci key.'
      ;;
    *)
      fail 'Unknown argument.'
      ;;
  esac
done

[[ $target == /* ]] || fail 'Target must be an absolute path.'
target=$(cd -- "$target" && pwd -P) || fail 'Target directory is missing.'
if [[ $target != /opt/second-brain && $no_system != 1 ]]; then
  fail 'A non-default target requires --no-system.'
fi
if [[ $no_system == 0 ]]; then
  [[ $(id -u) == 0 ]] || fail 'Run as root, or use --no-system for a local test tree.'
  [[ $target == /opt/second-brain ]] || fail 'System update only supports /opt/second-brain.'
fi

inplace=$target/inplace
for file in compose.yaml backup.sh deploy.sh gate.sh telegram_env.sh runtime.env.example bootstrap.sh day33-ci.sudoers; do
  [[ -f $src/$file && ! -L $src/$file ]] || fail "Missing source file: $file"
done
[[ -d $inplace && ! -L $inplace ]] || fail 'No installed inplace directory; use bootstrap.sh for the first installation.'
[[ ! -L $target/deploy.lock ]] || fail 'deploy.lock must not be a symlink.'

mode_of() {
  python3 -c 'import os,stat,sys; print(format(stat.S_IMODE(os.lstat(sys.argv[1]).st_mode),"03o"))' "$1"
}
sha256_file() {
  python3 -c 'import hashlib,sys; print(hashlib.sha256(open(sys.argv[1],"rb").read()).hexdigest())' "$1"
}

# Serialize with both the new deploy and any still-callable old deploy.
exec 9>"$target/deploy.lock"
flock -w 300 9 || fail 'Shared deployment lock unavailable.'

[[ -f $inplace/bootstrap.sha256 && ! -L $inplace/bootstrap.sha256 ]] ||
  fail 'The installed bootstrap.sha256 is missing.'
python3 - "$inplace" <<'PY' || fail 'Installed compose/backup files do not match bootstrap.sha256.'
import hashlib, pathlib, sys
base = pathlib.Path(sys.argv[1])
manifest = base / "bootstrap.sha256"
if manifest.is_symlink() or not manifest.is_file():
    sys.exit(1)
try:
    lines = manifest.read_text().splitlines()
except Exception:
    sys.exit(1)
if len(lines) != 2:
    sys.exit(1)
entries = {}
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
PY

[[ -f $inplace/runtime.env && ! -L $inplace/runtime.env ]] ||
  fail 'Installed runtime.env is missing.'
[[ $(mode_of "$inplace/runtime.env") == 600 ]] ||
  fail 'Installed runtime.env must remain mode 0600.'
[[ -f $target/current && ! -L $target/current ]] ||
  fail 'Missing current pointer; refusing an unknown installation.'

if [[ -e $inplace/transition.approved || -L $inplace/transition.approved ]]; then
  [[ -f $inplace/transition.approved && ! -L $inplace/transition.approved ]] ||
    fail 'transition.approved must be a regular file.'
  mapfile -t approved_lines < "$inplace/transition.approved"
  [[ ${#approved_lines[@]} == 1 && ${approved_lines[0]} =~ ^[0-9a-f]{40}$ ]] ||
    fail 'transition.approved has an invalid format.'
fi
if [[ -e $inplace/previous || -L $inplace/previous ]]; then
  [[ -f $inplace/previous && ! -L $inplace/previous ]] ||
    fail 'previous must be a regular file.'
fi

legacy_env_path=$target/runtime-env-path
[[ -f $legacy_env_path && ! -L $legacy_env_path ]] || fail 'Missing runtime-env-path.'
mapfile -t legacy_env_lines < "$legacy_env_path"
[[ ${#legacy_env_lines[@]} == 1 ]] || fail 'Invalid runtime-env-path.'
legacy_env=${legacy_env_lines[0]}
[[ $legacy_env == "$target/.env" || $legacy_env == "$target/bootstrap/.env" ]] ||
  fail 'Legacy runtime env path is not trusted.'
[[ -f $legacy_env && ! -L $legacy_env ]] || fail 'Legacy runtime env is missing.'

state_paths=(
  "$inplace/runtime.env"
  "$inplace/transition.approved"
  "$inplace/previous"
  "$target/current"
  "$target/runtime-env-path"
  "$legacy_env"
  "$target/bootstrap/compose.yaml"
  "$target/bootstrap/infra/Caddyfile"
)
if [[ $no_system == 0 ]]; then
  id day33-ci >/dev/null 2>&1 || fail 'Existing day33-ci user is missing.'
  groups=" $(id -nG day33-ci) "
  for privileged_group in docker sudo adm root wheel; do
    case $groups in
      *" $privileged_group "*) fail "day33-ci must not be a member of $privileged_group." ;;
    esac
  done
  unset groups
  [[ -f /var/lib/day33-ci/.ssh/authorized_keys && ! -L /var/lib/day33-ci/.ssh/authorized_keys ]] ||
    fail 'Existing day33-ci authorized_keys is missing.'
  [[ $(stat -c '%a %U:%G' /var/lib/day33-ci/.ssh/authorized_keys) == '644 root:root' ]] ||
    fail 'day33-ci authorized_keys has unexpected ownership or mode.'
  state_paths+=(/var/lib/day33-ci/.ssh/authorized_keys)
fi
snapshot() {
  local path
  for path in "${state_paths[@]}"; do
    if [[ -e $path || -L $path ]]; then
      [[ -f $path && ! -L $path ]] || {
        printf 'NONREGULAR %s\n' "$path"
        continue
      }
      printf '%s  %s\n' "$(sha256_file "$path")" "$path"
    else
      printf 'ABSENT %s\n' "$path"
    fi
  done
}
before=$(snapshot)

if [[ $no_system == 1 ]]; then
  bootstrap_output=$(bash "$src/bootstrap.sh" --target "$target" --no-system 2>&1) ||
    { printf '%s\n' "$bootstrap_output" >&2 || true; fail 'bootstrap.sh failed; update not complete.'; }
else
  bootstrap_output=$(bash "$src/bootstrap.sh" --target "$target" 2>&1) ||
    { printf '%s\n' "$bootstrap_output" >&2 || true; fail 'bootstrap.sh failed; update not complete.'; }
fi
unset bootstrap_output

for file in compose.yaml backup.sh deploy.sh gate.sh telegram_env.sh runtime.env.example; do
  [[ $(sha256_file "$src/$file") == "$(sha256_file "$inplace/$file")" ]] ||
    fail "Installed $file does not match the approved source."
done
python3 - "$inplace" "$src" <<'PY' || fail 'New bootstrap.sha256 does not match the approved source.'
import hashlib, pathlib, sys
inplace = pathlib.Path(sys.argv[1])
src = pathlib.Path(sys.argv[2])
expected = {}
for name in ("compose.yaml", "backup.sh"):
    expected[name] = hashlib.sha256((src / name).read_bytes()).hexdigest()
manifest = (inplace / "bootstrap.sha256").read_text().splitlines()
if len(manifest) != 2:
    sys.exit(1)
for line in manifest:
    parts = line.split("  ")
    if len(parts) != 2 or parts[1] not in expected or parts[0] != expected[parts[1]]:
        sys.exit(1)
if {line.split("  ")[1] for line in manifest} != {"compose.yaml", "backup.sh"}:
    sys.exit(1)
PY

if [[ $no_system == 0 ]]; then
  [[ $(sha256_file /usr/local/libexec/day33-deploy-gate) == "$(sha256_file "$src/gate.sh")" ]] ||
    fail 'Installed gate does not match the approved source.'
  [[ $(sha256_file /etc/sudoers.d/day33-ci) == "$(sha256_file "$src/day33-ci.sudoers")" ]] ||
    fail 'Installed sudoers file does not match the approved source.'
  visudo -cf /etc/sudoers.d/day33-ci >/dev/null ||
    fail 'Installed sudoers file failed visudo.'
fi

after=$(snapshot)
[[ $before == "$after" ]] ||
  fail 'runtime.env, approval, previous/current, legacy files or authorized_keys changed during update.'
[[ $(mode_of "$inplace/runtime.env") == 600 ]] ||
  fail 'runtime.env mode changed during update.'

printf 'Day33 bootstrap update applied from %s.\n' "$src"
printf 'Preserved: runtime.env, transition.approved, previous, current, legacy .env/bootstrap files'
if [[ $no_system == 0 ]]; then printf ', day33-ci authorized_keys'; fi
printf '.\n'
