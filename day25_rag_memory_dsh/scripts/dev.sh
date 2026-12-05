#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
# Isolated from the user's main ~/.dsh installation and from Day 23/24 (:3084/:3086).
export DSH_HOME="${MEMORY_LAB_DSH_HOME:-$ROOT/.dsh-home}"
export MEMORY_RUNNER_HOME="${MEMORY_RUNNER_HOME:-$ROOT/runner}"
export MEMORY_SCENARIO_A_FILE="${MEMORY_SCENARIO_A_FILE:-$ROOT/datasets/scenario-a.json}"
export MEMORY_SCENARIO_B_FILE="${MEMORY_SCENARIO_B_FILE:-$ROOT/datasets/scenario-b.json}"
export MEMORY_INDEX_DIR_S1="${MEMORY_INDEX_DIR_S1:-$ROOT/data/index-s1}"
export MEMORY_INDEX_DIR_S2="${MEMORY_INDEX_DIR_S2:-$ROOT/data/index-s2}"
export PORT="${PORT:-3087}"
export MEMORY_API_BASE="${MEMORY_API_BASE:-http://127.0.0.1:$PORT}"

# Day 25 needs JDK 21 for Maven and the warm Java retrieval service.
pin_java21() {
  local candidate="${JAVA_HOME:-}"
  local version=""
  if [ -n "$candidate" ] && [ -x "$candidate/bin/java" ]; then
    version="$("$candidate/bin/java" -version 2>&1 || true)"
    case "$version" in
      *'version "21'*) return 0 ;;
    esac
  fi
  if [ -x /usr/libexec/java_home ]; then
    candidate="$(/usr/libexec/java_home -v 21 2>/dev/null || true)"
    if [ -n "$candidate" ] && [ -x "$candidate/bin/java" ]; then
      version="$("$candidate/bin/java" -version 2>&1 || true)"
      case "$version" in
        *'version "21'*)
          export JAVA_HOME="$candidate"
          return 0
          ;;
      esac
    fi
  fi
  echo "[dev] нужен JDK 21: задайте JAVA_HOME на JDK 21" \
    "(текущий: ${JAVA_HOME:-не задан}); Java 25 не поддерживается" >&2
  exit 1
}

pin_java21
export PATH="$JAVA_HOME/bin:$PATH"
echo "[dev] JAVA_HOME=$JAVA_HOME"
"$JAVA_HOME/bin/java" -version 2>&1 | head -1

cd "$ROOT"
"$ROOT/scripts/bootstrap.sh"
exec dsh --profile memory-lab --no-open --port "$PORT"
