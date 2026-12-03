#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
# Isolated from the user's main ~/.dsh installation.
export DSH_HOME="${RERANK_LAB_DSH_HOME:-$ROOT/.dsh-home}"
export RERANK_RUNNER_HOME="${RERANK_RUNNER_HOME:-$ROOT/runner}"
export RERANK_QUESTIONS_FILE="${RERANK_QUESTIONS_FILE:-$ROOT/runner/questions.json}"
export PORT="${PORT:-3084}"
export RERANK_API_BASE="${RERANK_API_BASE:-http://127.0.0.1:$PORT}"

cd "$ROOT"
"$ROOT/scripts/bootstrap.sh"
exec dsh --profile rerank-lab --no-open --port "$PORT"
