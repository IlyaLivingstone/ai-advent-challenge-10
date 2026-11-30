#!/usr/bin/env bash
# Day 21 — воспроизводимый self-contained пайплайн на Java/Maven.
#
#   ./run.sh                 # ingest офлайн, векторы из кэша
#   ./run.sh --clean         # удалить data/, logs/ и файлы отчёта, пересобрать
#   ./run.sh --allow-download  # разрешить однократную загрузку PDF с Zenodo
#   ./run.sh --skip-ingest   # использовать corpus-java/ (приватные исходники не нужны)
#   ./run.sh --skip-tests    # пропустить этап JUnit (быстрее для повтора)
#
# Обязательное окружение:
#   RC_ROBOT_TRANSPORT_ROOT   локальный rc-robot-transport-srv (приватный, только чтение)
#   EMBEDDING_MODEL_PATH      каталог bge-m3 или файл .onnx (≈2.7 ГБ, вне Git)
# Необязательное:
#   RC_ROBOT_ROOT             корень документации rc-robot (по умолчанию: родитель транспорта)
#
# Используется только Maven: без java -jar, indexer.jar/sufler.jar и SUFLER_HOME.
# Пайплайн не пишет за пределы этого каталога. --clean удаляет только data/,
# logs/ и сгенерированные файлы сравнения Day 21.
set -euo pipefail

DAY_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
cd "$DAY_DIR"

CLEAN=0
SKIP_INGEST=0
ALLOW_DOWNLOAD=0
SKIP_TESTS=0
MVN="${MAVEN:-mvn}"

# Java stdout/stderr в UTF-8 независимо от локали: LC_ALL=C даёт
# stdout.encoding=US-ASCII, и кириллица превращается в '?'. exec:java работает
# в JVM Maven, поэтому MAVEN_OPTS достаточно (без java -jar).
MAVEN_OPTS="${MAVEN_OPTS:-}"
MAVEN_OPTS="$MAVEN_OPTS -Dfile.encoding=UTF-8 -Dstdout.encoding=UTF-8 -Dstderr.encoding=UTF-8"
export MAVEN_OPTS

usage() {
  sed -n '2,18p' "$0" | sed 's/^# \{0,1\}//'
}

for arg in "$@"; do
  case "$arg" in
    --clean) CLEAN=1 ;;
    --skip-ingest) SKIP_INGEST=1 ;;
    --allow-download) ALLOW_DOWNLOAD=1 ;;
    --skip-tests) SKIP_TESTS=1 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "[run] ошибка: неизвестный аргумент: $arg" >&2; exit 2 ;;
  esac
done

# Каждый шаг дублируется в консоль и в logs/run.log: глобального redirect нет,
# иначе пользователь не видит прогресс. Лог остаётся обычным UTF-8-текстом.
log() {
  printf '[run] %s\n' "$*"
  if [[ -d logs ]]; then printf '[run] %s\n' "$*" >> logs/run.log; fi
}
die() {
  printf '[run] ошибка: %s\n' "$*" >&2
  if [[ -d logs ]]; then printf '[run] ошибка: %s\n' "$*" >> logs/run.log; fi
  exit 2
}

# Remove only generated entries of this day. Absolute paths are resolved and
# compared against the exact expected location before rm -rf. The committed
# manual-audit files (comparison/manual_audit.md, audit_decisions.json) are kept.
safe_remove_generated() {
  local rel="$1"
  local target="$DAY_DIR/$rel"
  [[ -e "$target" || -L "$target" ]] || return 0
  local parent resolved
  parent="$(cd "$(dirname "$target")" && pwd -P)" || die "не удаётся разрешить путь $target"
  resolved="$parent/$(basename "$target")"
  case "$rel" in
    data|logs|target/smoke|comparison/report.md|comparison/report.json|comparison/violations_audit.csv|comparison/examples) ;;
    *) die "отказываюсь удалять неожиданный путь: $rel" ;;
  esac
  [[ "$resolved" == "$DAY_DIR/$rel" ]] || die "отказываюсь удалять неожиданный путь: $resolved"
  log "очистка: $resolved"
  rm -rf -- "$resolved"
}

mkdir -p logs

if (( CLEAN )); then
  safe_remove_generated data
  safe_remove_generated logs
  safe_remove_generated target/smoke
  safe_remove_generated comparison/report.md
  safe_remove_generated comparison/report.json
  safe_remove_generated comparison/violations_audit.csv
  safe_remove_generated comparison/examples
fi

# --clean мог удалить logs/ — пересоздаём каталог для текущего прогона.
mkdir -p logs
on_exit() {
  local status=$?
  if (( status != 0 )); then
    printf '[run] СБОЙ (код %s); последние строки logs/run.log:\n' "$status" >&2
    if [[ -f logs/run.log ]]; then tail -n 40 logs/run.log >&2; fi
  fi
}
trap on_exit EXIT

run_cli() {
  log "\$ mvn -q exec:java -Dexec.args=\"$*\""
  "$MVN" -q exec:java "-Dexec.args=$*" 2>&1 | tee -a logs/run.log
}

run_step() {
  local name="$1"
  shift
  local started=$SECONDS
  log "=== $name"
  "$@"
  log "=== $name: готово за $((SECONDS - started)) с"
}

# Шумный этап (JUnit/компиляция): его вывод идёт только в logs/run.log,
# а пользователь видит начало и окончание шага.
run_step_log_only() {
  local name="$1"
  shift
  local started=$SECONDS
  log "=== $name"
  "$@" >> logs/run.log 2>&1
  log "=== $name: готово за $((SECONDS - started)) с"
}

log "каталог дня: $DAY_DIR"
log "начало: $(date -u +%Y-%m-%dT%H:%M:%SZ)"
log "maven: $("$MVN" -v 2>/dev/null | head -1)"

[[ -n "${EMBEDDING_MODEL_PATH:-}" ]] || die "переменная EMBEDDING_MODEL_PATH не задана (каталог bge-m3 или файл .onnx)"
[[ -e "$EMBEDDING_MODEL_PATH" ]] || die "EMBEDDING_MODEL_PATH не существует: $EMBEDDING_MODEL_PATH"

if (( ! SKIP_INGEST )); then
  [[ -n "${RC_ROBOT_TRANSPORT_ROOT:-}" ]] || die "переменная RC_ROBOT_TRANSPORT_ROOT не задана (приватный checkout transport-srv)"
  [[ -d "$RC_ROBOT_TRANSPORT_ROOT" ]] || die "RC_ROBOT_TRANSPORT_ROOT не каталог: $RC_ROBOT_TRANSPORT_ROOT"
else
  [[ -f corpus-java/manifest.json ]] || die "нет corpus-java/manifest.json; запустите без --skip-ingest"
fi

# --- 0. Unit tests ----------------------------------------------------------
if (( ! SKIP_TESTS )); then
  run_step_log_only "тесты (mvn test)" "$MVN" -q test
else
  log "тесты mvn пропущены (--skip-tests)"
  # exec:java не компилирует: явно обновляем target/classes перед первым CLI.
  run_step_log_only "компиляция (mvn -q -o compile)" "$MVN" -q -o compile
fi

# --- 1. Corpus --------------------------------------------------------------
if (( ! SKIP_INGEST )); then
  INGEST_ARGS=(ingest --config config/corpus.json --corpus-dir corpus-java
    --transport-root "$RC_ROBOT_TRANSPORT_ROOT")
  if [[ -n "${RC_ROBOT_ROOT:-}" ]]; then
    INGEST_ARGS+=(--rc-robot-root "$RC_ROBOT_ROOT")
  fi
  if (( ALLOW_DOWNLOAD )); then
    log "ingest: разрешена сеть для первой загрузки PDF"
  else
    INGEST_ARGS+=(--offline)
  fi
  INGEST_ARGS+=(--clean)
  run_step "ingest: сбор корпуса" run_cli "${INGEST_ARGS[@]}"
else
  log "ingest пропущен (--skip-ingest); используем corpus-java/"
fi

# --- 2. S1: structure-aware --------------------------------------------------
stage_s1() {
  run_cli chunk-structured --manifest corpus-java/manifest.json --out data/s1-raw.jsonl
  run_cli add-meta --strategy s1 --in data/s1-raw.jsonl --out data/s1-chunks.jsonl \
    --manifest corpus-java/manifest.json
}

# --- 3. S2: fixed-size -------------------------------------------------------
stage_s2() {
  run_cli chunk-fixed --config config/fixed.json --manifest corpus-java/manifest.json \
    --out data/s2-raw.jsonl
  run_cli add-meta --strategy s2 --in data/s2-raw.jsonl --out data/s2-chunks.jsonl \
    --manifest corpus-java/manifest.json
}

# --- 4. Validation -----------------------------------------------------------
stage_validate() {
  run_cli validate data/s1-chunks.jsonl --manifest corpus-java/manifest.json \
    --config config/corpus.json --same-files data/s2-chunks.jsonl
  run_cli validate data/s2-chunks.jsonl --manifest corpus-java/manifest.json \
    --config config/corpus.json --same-files data/s1-chunks.jsonl
}

run_step "S1: нарезка по структуре (chunk-structured)" stage_s1
run_step "S2: фиксированные окна (chunk-fixed)" stage_s2
run_step "валидация S1/S2 (validate, одни файлы корпуса)" stage_validate

# --- 5. Two Lucene indexes, one embedding model, identical flags -------------
export EMBEDDING_MODEL_PATH
run_step "индексация S1 (index)" run_cli index --chunks data/s1-chunks.jsonl --index data/index-s1 \
  --max-tokens 512 --batch 8
run_step "индексация S2 (index)" run_cli index --chunks data/s2-chunks.jsonl --index data/index-s2 \
  --max-tokens 512 --batch 8

# --- 6. JSON export of the vectors ------------------------------------------
run_step "экспорт векторов S1 (export-vectors)" run_cli export-vectors --index data/index-s1 \
  --chunks data/s1-chunks.jsonl --strict
run_step "экспорт векторов S2 (export-vectors)" run_cli export-vectors --index data/index-s2 \
  --chunks data/s2-chunks.jsonl --strict

# --- 7. Independent index verification --------------------------------------
run_step "проверка индекса S1 (verify-index)" run_cli verify-index --index data/index-s1 \
  --chunks data/s1-chunks.jsonl --require-export --report data/index-s1/verify-report.json
run_step "проверка индекса S2 (verify-index)" run_cli verify-index --index data/index-s2 \
  --chunks data/s2-chunks.jsonl --require-export --report data/index-s2/verify-report.json

# --- 8. Comparison report ----------------------------------------------------
run_step "сравнение S1 и S2 (compare)" run_cli compare \
  --s1 data/s1-chunks.jsonl --s2 data/s2-chunks.jsonl --corpus corpus-java \
  --index-s1 data/index-s1 --index-s2 data/index-s2 --out comparison --strict

# --- 9. Final console summary ------------------------------------------------
for s in 1 2; do
  meta="data/index-s$s/index-meta.json"
  [[ -f "$meta" ]] || die "нет метаданных индекса: $meta"
  [[ -f "data/index-s$s/vectors.jsonl" ]] || die "нет vectors.jsonl для index-s$s"
  summary="$(grep -E '"(chunks|indexedDocuments|dim|embedder|maxTokens|embeddingContext|embedded|fromCache)"' "$meta" \
    | tr -d ' ' | tr '\n' ' ')"
  log "index-s$s: $summary"
done
log "отчёт: comparison/report.md, comparison/report.json, comparison/violations_audit.csv"
log "завершено: $(date -u +%Y-%m-%dT%H:%M:%SZ)"
log "Готово; полный лог: logs/run.log"
