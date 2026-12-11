#!/usr/bin/env bash
# Install the minimal Day 28 profile into an isolated DSH_HOME.
# No network, no npm install: a local source link only.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
export DSH_HOME="${DAY28_MINIMAL_DSH_HOME:-$ROOT/.dsh-home}"
PROFILE_SRC="$ROOT/apps/dsh-profile-minimal"
PLUGIN="$ROOT/packages/dsh-day28-minimal-gateway"

if ! command -v dsh >/dev/null 2>&1; then
  echo "[bootstrap] dsh не найден в PATH" >&2
  exit 1
fi
if [ ! -f "$PROFILE_SRC/cordis.patch.yml" ] || [ ! -f "$PROFILE_SRC/package.json" ]; then
  echo "[bootstrap] нет исходников профиля: $PROFILE_SRC" >&2
  exit 1
fi
if [ ! -f "$PLUGIN/package.json" ]; then
  echo "[bootstrap] нет пакета gateway: $PLUGIN" >&2
  exit 1
fi

TARGET="$DSH_HOME/profiles/minimal"
mkdir -p "$TARGET/node_modules/@ilyalivingstone"
cp "$PROFILE_SRC/package.json" "$TARGET/package.json"
cp "$PROFILE_SRC/cordis.patch.yml" "$TARGET/cordis.patch.yml"
ln -sfn "$PLUGIN" "$TARGET/node_modules/@ilyalivingstone/dsh-day28-minimal-gateway"

echo "[bootstrap] profile minimal -> $TARGET"
echo "[bootstrap] DSH_HOME=$DSH_HOME"
