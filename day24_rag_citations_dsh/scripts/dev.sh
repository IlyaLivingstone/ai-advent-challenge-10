#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
# Isolated from the user's main ~/.dsh installation and from Day 23 (:3084).
export DSH_HOME="${CITATION_LAB_DSH_HOME:-$ROOT/.dsh-home}"
export CITATION_RUNNER_HOME="${CITATION_RUNNER_HOME:-$ROOT/runner}"
export CITATION_CONTROL_FILE="${CITATION_CONTROL_FILE:-$ROOT/datasets/control-questions.json}"
export CITATION_TRAP_FILE="${CITATION_TRAP_FILE:-$ROOT/datasets/trap-questions.json}"
export CITATION_INDEX_DIR_S1="${CITATION_INDEX_DIR_S1:-$ROOT/data/index-s1}"
export CITATION_INDEX_DIR_S2="${CITATION_INDEX_DIR_S2:-$ROOT/data/index-s2}"
export PORT="${PORT:-3086}"
export CITATION_API_BASE="${CITATION_API_BASE:-http://127.0.0.1:$PORT}"

# Day 24 requires JDK 21 for Maven and the warm Java retrieval service.
# Java 25 + libonnxruntime showed an intermittent SIGSEGV (review F2/F3), so
# never hand Maven a non-21 JAVA_HOME: prefer an explicit JDK 21, then macOS
# /usr/libexec/java_home -v 21, and fail fast if neither is available.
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
exec dsh --profile citation-lab --no-open --port "$PORT"
