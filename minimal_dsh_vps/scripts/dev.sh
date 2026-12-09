#!/usr/bin/env bash
# Start the minimal DSH runtime (HTTP/SSE gateway on 127.0.0.1:3095).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
export DSH_HOME="${MINIMAL_DSH_HOME:-$ROOT/.dsh-home}"
export OLLAMA_API_KEY="${OLLAMA_API_KEY:-ollama-local}"   # dummy for the local route
# Fault-injection buttons in the panel; disable on a public VPS.
export MINIMAL_SCENARIOS="${MINIMAL_SCENARIOS:-1}"

"$ROOT/scripts/bootstrap.sh"

echo "[dev] DSH_HOME=$DSH_HOME"
echo "[dev] Ollama: http://127.0.0.1:11434/v1 (local route only)"
exec dsh --profile minimal "$@"
