#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
# Never inherit the global ~/.dsh profile home from the ambient environment.
export DSH_HOME="${MEMORY_LAB_DSH_HOME:-$ROOT/.dsh-home}"
PROFILE="$DSH_HOME/profiles/memory-lab"
PLUGIN="$ROOT/packages/dsh-memory-lab"
CORE_PLUGIN="$ROOT/packages/dsh-memory-core"
CHAT_PLUGIN="$ROOT/packages/dsh-memory-chat"

mkdir -p "$PROFILE" "$PROFILE/node_modules/@ilyalivingstone"

cp "$ROOT/apps/dsh-profile-memory-lab/package.json" "$PROFILE/package.json"
cp "$ROOT/apps/dsh-profile-memory-lab/cordis.patch.yml" "$PROFILE/cordis.patch.yml"

# Local source links: no registry install and no network are needed.
ln -sfn "$PLUGIN" "$PROFILE/node_modules/@ilyalivingstone/dsh-memory-lab"
ln -sfn "$CORE_PLUGIN" "$PROFILE/node_modules/@ilyalivingstone/dsh-memory-core"
ln -sfn "$CHAT_PLUGIN" "$PROFILE/node_modules/@ilyalivingstone/dsh-memory-chat"

echo "[bootstrap] DSH_HOME=$DSH_HOME"
echo "[bootstrap] profile=$PROFILE"
echo "[bootstrap] plugin=$PLUGIN"
echo "[bootstrap] core plugin=$CORE_PLUGIN"
echo "[bootstrap] chat plugin=$CHAT_PLUGIN"
echo "[bootstrap] next: DSH_HOME=$DSH_HOME dsh --profile memory-lab --no-open --port 3087"
