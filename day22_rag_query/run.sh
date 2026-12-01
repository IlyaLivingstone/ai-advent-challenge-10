#!/usr/bin/env bash
# Day 22 — воспроизводимый self-contained прогон первого RAG-запроса.
#
#   ./run.sh --offline        # CI: mvn test + synthetic fixture (hash-256 + fake LLM), без сети/модели/ключа
#   ./run.sh --live           # реальный S1 + bge-m3 + DeepSeek, 10 вопросов × 2 режима; resume не платит дважды
#   ./run.sh --live --resume  # повторить отчёт/добор ошибок, не повторяя успешные ответы
#   ./run.sh --skip-tests     # пропустить JUnit (быстрее для повтора)
#
# --offline (default) не требует EMBEDDING_MODEL_PATH, DEEPSEEK_API_KEY и сети.
# --live требует:
#   EMBEDDING_MODEL_PATH   каталог bge-m3 (или .onnx), вне Git
#   DEEPSEEK_API_KEY       только в env; ключ не печатается и не пишется в файлы
#   data/index-s1          готовый Lucene-индекс Day 21 (git-ignored)
#
# Скрипт использует только Maven (mvn test / mvn exec:java): без java -jar,
# donor JAR, SUFLER_HOME и сборки соседнего проекта. Пишет только в этот
# каталог (data/, logs/, reports/); приватный корпус/индексы/модель не коммитятся.
set -euo pipefail

DAY_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
cd "$DAY_DIR"

MODE="offline"
RESUME=0
SKIP_TESTS=0
MVN="${MAVEN:-mvn}"

# Java/Maven stdout в UTF-8 независимо от локали: иначе кириллица в exec:java
# превращается в '?'. exec:java работает в JVM Maven, поэтому MAVEN_OPTS
# достаточно; java -jar не используется.
export LANG="${LANG:-en_US.UTF-8}"
export LC_ALL="${LC_ALL:-en_US.UTF-8}"
MAVEN_OPTS="${MAVEN_OPTS:-} -Dfile.encoding=UTF-8 -Dstdout.encoding=UTF-8 -Dstderr.encoding=UTF-8"
export MAVEN_OPTS

usage() {
  sed -n '2,17p' "$0" | sed 's/^# \{0,1\}//'
}

for arg in "$@"; do
  case "$arg" in
    --offline) MODE="offline" ;;
    --live) MODE="live" ;;
    --resume) RESUME=1 ;;
    --skip-tests) SKIP_TESTS=1 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "[run] ошибка: неизвестный аргумент: $arg" >&2; exit 2 ;;
  esac
done

mkdir -p logs
log() {
  printf '[run] %s\n' "$*"
  printf '[run] %s\n' "$*" >> logs/run.log
}
die() {
  printf '[run] ошибка: %s\n' "$*" >&2
  printf '[run] ошибка: %s\n' "$*" >> logs/run.log
  exit 2
}

on_exit() {
  local status=$?
  if (( status != 0 )); then
    printf '[run] СБОЙ (код %s); последние строки logs/run.log:\n' "$status" >&2
    tail -n 40 logs/run.log >&2 || true
  fi
}
trap on_exit EXIT

run_step() {
  local name="$1"
  shift
  local started=$SECONDS
  log "=== $name"
  "$@"
  log "=== $name: готово за $((SECONDS - started)) с"
}

run_mvn_test() {
  log '$ mvn -q test'
  "$MVN" -q test 2>&1 | tee -a logs/run.log
}

run_cli() {
  local args="$1"
  log "\$ mvn -q exec:java -Dexec.args=\"$args\""
  set +e
  "$MVN" -q exec:java "-Dexec.args=$args" 2>&1 | tee -a logs/run.log
  local status=${PIPESTATUS[0]}
  set -e
  return "$status"
}

check_privacy_paths() {
  local path
  for path in data/ reports/raw/ reports/review.md models/ .env .env.local; do
    if ! git check-ignore -q -- "$path"; then
      die "git check-ignore не подтверждает игнор: $path"
    fi
  done
  log "git check-ignore: data/, reports/raw/, reports/review.md, models/, .env* игнорируются"
}

if (( SKIP_TESTS == 0 )); then
  run_step "JUnit: offline, без модели и сети" run_mvn_test
else
  log "JUnit пропущен (--skip-tests)"
fi

if [ "$MODE" = "offline" ]; then
  run_step "Проверка synthetic-набора (без модели/сети)" \
    bash tools/validate_questions.sh \
      --questions testdata/synthetic/questions.synthetic.json --expect 3 \
      --chunks testdata/synthetic/chunks.jsonl --index-key fixture

  OUT="data/raw/synthetic-e2e"
  REPORT_OUT="$OUT/reports"
  run_step "Synthetic RAG end-to-end: 3 вопроса × rag/no-rag (hash-256 + fake)" \
    run_cli "eval --questions testdata/synthetic/questions.synthetic.json --fixture-chunks testdata/synthetic/chunks.jsonl --index-key fixture --embedder hash-256 --allow-fixture-index --llm fake --modes rag,no-rag --top-k 5 --out-dir $OUT --experiment-id synthetic-e2e"

  run_step "Агрегаты synthetic-прогона + карточки" \
    run_cli "report --experiment $OUT --rubric testdata/synthetic/rubric.json --out $REPORT_OUT --cards-out $REPORT_OUT/review.md"

  log "offline готово: $REPORT_OUT/summary.md (synthetic, не приёмочный результат)"
  log "карточки: $REPORT_OUT/review.md (synthetic, полные fake-ответы; git-ignored)"
  check_privacy_paths
  exit 0
fi

# --- live -------------------------------------------------------------------
[ -n "${EMBEDDING_MODEL_PATH:-}" ] || die "для --live нужен EMBEDDING_MODEL_PATH=<каталог bge-m3>"
[ -e "$EMBEDDING_MODEL_PATH" ] || die "EMBEDDING_MODEL_PATH не существует: $EMBEDDING_MODEL_PATH"
[ -n "${DEEPSEEK_API_KEY:-}" ] || die "для --live нужен DEEPSEEK_API_KEY (ключ только в env; не печатайте его)"
[ -d data/index-s1 ] || die "нет data/index-s1; скопируйте готовый индекс Day 21: cp -R ../day21_document_indexing/data/index-s1 data/index-s1"

run_step "Проверка questions.json и gold S1 по локальным chunks" \
  bash tools/validate_questions.sh \
    --questions questions.json --expect 10 \
    --chunks data/index-s1/chunks.jsonl --index-key s1

OUT="${RAG_EXPERIMENT_DIR:-data/raw/experiment-live-s1-k5}"
EXPERIMENT_ID="${RAG_EXPERIMENT_ID:-2026-12-01-live-s1-k5}"

RESUME_FLAG=""
if (( RESUME == 1 )); then RESUME_FLAG="--resume"; fi

run_step "Live retrieval + DeepSeek: 10 вопросов × 2 режима (S1, top-k=5, temp=0)" \
  run_cli "eval --questions questions.json --index s1 --index-key s1 --top-k 5 --modes rag,no-rag --llm live --out-dir $OUT --experiment-id $EXPERIMENT_ID $RESUME_FLAG"

if [ -f reports/rubric.json ]; then
  run_step "Агрегаты live-прогона + карточки по reports/rubric.json" \
    run_cli "report --experiment $OUT --rubric reports/rubric.json --out reports --cards-out reports/review.md"
  log "live готово: reports/summary.md, reports/results.json, reports/manual_review.md"
  log "карточки: reports/review.md (полные ответы; git-ignored, только локально)"
else
  log "raw evidence сохранён в $OUT, но reports/rubric.json отсутствует."
  log "Заполните ручной rubric (20 вердиктов) и выполните:"
  log "  mvn -q exec:java -Dexec.args=\"report --experiment $OUT --rubric reports/rubric.json --out reports --cards-out reports/review.md\""
fi

check_privacy_paths
