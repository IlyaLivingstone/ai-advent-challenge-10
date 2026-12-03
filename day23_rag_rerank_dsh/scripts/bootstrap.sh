#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
# Never inherit the global ~/.dsh profile home from the ambient environment.
export DSH_HOME="${RERANK_LAB_DSH_HOME:-$ROOT/.dsh-home}"
PROFILE="$DSH_HOME/profiles/rerank-lab"
PLUGIN="$ROOT/packages/dsh-rerank-lab"
CHAT_PLUGIN="$ROOT/packages/dsh-rerank-chat"

mkdir -p "$PROFILE" "$PROFILE/node_modules/@ilyalivingstone"

cp "$ROOT/apps/dsh-profile-rerank-lab/package.json" "$PROFILE/package.json"
cp "$ROOT/apps/dsh-profile-rerank-lab/cordis.patch.yml" "$PROFILE/cordis.patch.yml"

# Local source link: no registry install and no network are needed.
ln -sfn "$PLUGIN" "$PROFILE/node_modules/@ilyalivingstone/dsh-rerank-lab"
ln -sfn "$CHAT_PLUGIN" "$PROFILE/node_modules/@ilyalivingstone/dsh-rerank-chat"

echo "[bootstrap] DSH_HOME=$DSH_HOME"
echo "[bootstrap] profile=$PROFILE"
echo "[bootstrap] plugin=$PLUGIN"
echo "[bootstrap] chat plugin=$CHAT_PLUGIN"
echo "[bootstrap] next: DSH_HOME=$DSH_HOME dsh --profile rerank-lab --no-open --port 3084"
