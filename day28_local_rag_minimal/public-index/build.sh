#!/usr/bin/env bash
# Build the public Day 21-style s1/s2 indexes for the educational project.
# Source corpus: tracked README/docs of AI Advent Challenge only.
# Private work indexes, day21/data, .dsh-home and generated data are never read.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
DAY21="${DAY21_ROOT:-$ROOT/../../day21_document_indexing}"
MODEL="${EMBEDDING_MODEL_PATH:-$HOME/project/sufler-rc-robot/models/bge-m3}"
JAVA_HOME="${JAVA_HOME:-$(/usr/libexec/java_home -v 21 2>/dev/null || true)}"
export JAVA_HOME
export EMBEDDING_MODEL_PATH="$MODEL"

[ -d "$DAY21" ] || { echo "Day21 project not found: $DAY21" >&2; exit 1; }
[ -d "$MODEL" ] || { echo "bge-m3 model not found: $MODEL" >&2; exit 1; }
[ -n "$JAVA_HOME" ] || { echo "JDK 21 not found" >&2; exit 1; }

MVN_ARGS=(-q -f "$DAY21/pom.xml")
if [ -d "$DAY21/.m2-local" ] && [ -z "${DAY28_MAVEN_REPO:-}" ]; then
  MVN_ARGS+=("-Dmaven.repo.local=$DAY21/.m2-local")
elif [ -n "${DAY28_MAVEN_REPO:-}" ]; then
  MVN_ARGS+=("-Dmaven.repo.local=$DAY28_MAVEN_REPO")
fi

cd "$ROOT"
mvn_run() {
  mvn "${MVN_ARGS[@]}" exec:java -Dexec.args="$1"
}

# The corpus and data are generated artifacts (git-ignored); remove only them.
rm -rf -- "$ROOT/corpus-public" "$ROOT/data"
mkdir -p "$ROOT/data"

mvn_run "ingest --config config/corpus.json --corpus-dir corpus-public --clean"
mvn_run "chunk-structured --manifest corpus-public/manifest.json --out data/s1-raw.jsonl"
mvn_run "add-meta --strategy s1 --in data/s1-raw.jsonl --out data/s1-chunks.jsonl --manifest corpus-public/manifest.json"
mvn_run "chunk-fixed --config config/fixed.json --manifest corpus-public/manifest.json --out data/s2-raw.jsonl"
mvn_run "add-meta --strategy s2 --in data/s2-raw.jsonl --out data/s2-chunks.jsonl --manifest corpus-public/manifest.json"
mvn_run "validate data/s1-chunks.jsonl --manifest corpus-public/manifest.json --config config/corpus.json --same-files data/s2-chunks.jsonl"
mvn_run "validate data/s2-chunks.jsonl --manifest corpus-public/manifest.json --config config/corpus.json --same-files data/s1-chunks.jsonl"
mvn_run "index --chunks data/s1-chunks.jsonl --index data/index-s1 --max-tokens 512 --batch 8"
mvn_run "index --chunks data/s2-chunks.jsonl --index data/index-s2 --max-tokens 512 --batch 8"
mvn_run "export-vectors --index data/index-s1 --chunks data/s1-chunks.jsonl --strict"
mvn_run "export-vectors --index data/index-s2 --chunks data/s2-chunks.jsonl --strict"
mvn_run "verify-index --index data/index-s1 --chunks data/s1-chunks.jsonl --require-export --report data/index-s1/verify-report.json"
mvn_run "verify-index --index data/index-s2 --chunks data/s2-chunks.jsonl --require-export --report data/index-s2/verify-report.json"

echo "[public-index] built $ROOT/data/index-s1 and data/index-s2"
