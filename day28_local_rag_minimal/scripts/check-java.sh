#!/usr/bin/env bash
# Offline Java test. Reuses an existing Maven cache read-only; never downloads.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
cd "$ROOT/runner"
export JAVA_HOME="${JAVA_HOME:-$(/usr/libexec/java_home -v 21)}"
REPO="${DAY28_MAVEN_REPO:-}"
if [ -z "$REPO" ]; then
  if [ -d "$ROOT/runner/.m2-local" ]; then
    REPO="$ROOT/runner/.m2-local"
  elif [ -d "$ROOT/../day28_local_rag/runner/.m2-local" ]; then
    REPO="$ROOT/../day28_local_rag/runner/.m2-local"
  else
    REPO="$HOME/.m2/repository"
  fi
fi
echo "[check-java] JAVA_HOME=$JAVA_HOME repo=$REPO"
mvn -o -q -Dmaven.repo.local="$REPO" test
echo "[check-java] ok"
