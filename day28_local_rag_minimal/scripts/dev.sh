#!/usr/bin/env bash
# Start the minimal DSH runtime: own HTTP/SSE RAG gateway on 127.0.0.1:3096.
# Base profile has no cloud adapter; the cloud overlay is loaded only with
# DAY28_ALLOW_CLOUD=1 (credentials still required for a live cloud call).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
export DSH_HOME="${DAY28_MINIMAL_DSH_HOME:-$ROOT/.dsh-home}"
export OLLAMA_API_KEY="${OLLAMA_API_KEY:-ollama-local}"      # dummy for local route
export DAY28_MINIMAL_PORT="${DAY28_MINIMAL_PORT:-3096}"
export DAY28_MINIMAL_SCENARIOS="${DAY28_MINIMAL_SCENARIOS:-1}"
export DAY28_INDEX_DIR_S1="${DAY28_INDEX_DIR_S1:-$ROOT/public-index/data/index-s1}"
export DAY28_INDEX_DIR_S2="${DAY28_INDEX_DIR_S2:-$ROOT/public-index/data/index-s2}"
export DAY28_CONTROL_FILE="${DAY28_CONTROL_FILE:-$ROOT/public-index/datasets/control-questions.json}"
export DAY28_TRAP_FILE="${DAY28_TRAP_FILE:-$ROOT/public-index/datasets/trap-questions.json}"
export EMBEDDING_MODEL_PATH="${EMBEDDING_MODEL_PATH:-$HOME/project/sufler-rc-robot/models/bge-m3}"
if [ -z "${JAVA_HOME:-}" ]; then
  JAVA_HOME="$(/usr/libexec/java_home -v 21 2>/dev/null || true)"
  [ -n "$JAVA_HOME" ] && export JAVA_HOME
fi
if [ -z "${DAY28_MAVEN_REPO:-}" ] && [ ! -e "$ROOT/runner/.m2-local" ] \
   && [ -e "$ROOT/../day28_local_rag/runner/.m2-local" ]; then
  # Reuse the existing offline Maven cache read-only; nothing is copied.
  export DAY28_MAVEN_REPO="$ROOT/../day28_local_rag/runner/.m2-local"
fi

"$ROOT/scripts/bootstrap.sh"

ARGS=(--profile minimal)
if [ "${DAY28_ALLOW_CLOUD:-0}" = "1" ]; then
  ARGS+=(--patch "$ROOT/apps/dsh-profile-minimal-cloud/cordis.patch.yml")
  export DAY28_CLOUD_OVERLAY=1
  echo "[dev] cloud overlay enabled (gate open; live calls still need credentials)"
fi

echo "[dev] DSH_HOME=$DSH_HOME"
echo "[dev] port=$DAY28_MINIMAL_PORT ollama=http://127.0.0.1:11434"
exec dsh "${ARGS[@]}" "$@"
