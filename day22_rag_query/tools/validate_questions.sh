#!/usr/bin/env bash
# Validate a Day 22 question set without Java, model, network or private corpus.
#
# Usage:
#   tools/validate_questions.sh --questions questions.json --expect 10
#   tools/validate_questions.sh --questions questions.json --expect 10 \
#       --chunks ../day21_document_indexing/data/index-s1/chunks.jsonl --index-key s1
#   tools/validate_questions.sh --questions testdata/synthetic/questions.synthetic.json \
#       --expect 3 --chunks testdata/synthetic/chunks.jsonl --index-key fixture
#
# Checks: JSON shape, unique ids, safe/relative paths, no long quotes or
# secret-like strings, required_chunk_ids ⊆ chunk_ids, and (with --chunks)
# that every gold chunk exists and overlaps its locator.
set -euo pipefail

QUESTIONS=""
EXPECT=""
CHUNKS=""
INDEX_KEY=""

die() { printf '[validate-questions] ERROR: %s\n' "$*" >&2; exit 1; }
note() { printf '[validate-questions] %s\n' "$*"; }

while [ $# -gt 0 ]; do
    case "$1" in
        --questions) QUESTIONS="${2:-}"; shift 2 ;;
        --expect) EXPECT="${2:-}"; shift 2 ;;
        --chunks) CHUNKS="${2:-}"; shift 2 ;;
        --index-key) INDEX_KEY="${2:-}"; shift 2 ;;
        -h|--help) sed -n '2,20p' "$0"; exit 0 ;;
        *) die "неизвестный аргумент: $1" ;;
    esac
done

[ -n "$QUESTIONS" ] || die "нужен --questions FILE"
[ -f "$QUESTIONS" ] || die "нет файла: $QUESTIONS"
command -v jq >/dev/null 2>&1 || die "нужен jq"

jq -e . "$QUESTIONS" >/dev/null || die "невалидный JSON: $QUESTIONS"

SCHEMA="$(jq -r '.schema_version // empty' "$QUESTIONS")"
[ "$SCHEMA" = "1" ] || die "schema_version должен быть 1, получено: ${SCHEMA:-<нет>}"

COUNT="$(jq -r '.questions | length' "$QUESTIONS")"
if [ -n "$EXPECT" ] && [ "$COUNT" != "$EXPECT" ]; then
    die "ожидалось вопросов: $EXPECT, найдено: $COUNT"
fi
[ "$COUNT" -gt 0 ] || die "пустой список вопросов"

jq -e '
  .questions
  | all(
      (.id | type == "string" and length > 0)
      and (.question | type == "string" and length >= 10 and length <= 400)
      and (.expected_answer | type == "string" and length >= 10 and length <= 700)
      and (.type | type == "string" and length > 0)
      and (.difficulty | IN("easy", "medium", "hard"))
      and (.required_facts | type == "array" and length >= 1)
      and (.required_facts | all(type == "string" and length >= 5 and length <= 300))
      and (.answer_documents | type == "array" and length >= 1)
      and (.answer_documents | all(type == "string" and length > 0))
      and (.locator as $l
           | ($l | type == "object")
             and ($l.path | type == "string" and length > 0)
             and ($l.start_line | type == "number" and . >= 1)
             and ($l.end_line | type == "number" and . >= $l.start_line))
      and (.gold | type == "object" and length >= 1)
    )
' "$QUESTIONS" >/dev/null || die "не выполнены обязательные поля/диапазоны вопросов"

# Unique ids.
DUPES="$(jq -r '.questions | group_by(.id)[] | select(length > 1) | .[0].id' "$QUESTIONS")"
[ -z "$DUPES" ] || die "дублируются id: $DUPES"

# Gold structure: non-empty ids, 16 lowercase hex, required ⊆ all.
jq -e '
  .questions[]
  | .id as $qid
  | .gold
  | to_entries[]
  | (.key | length > 0)
    and (.value.chunk_ids | type == "array" and length >= 1)
    and (.value.required_chunk_ids | type == "array" and length >= 1)
    and (.value.chunk_ids | all(test("^[0-9a-f]{16}$")))
    and (.value.required_chunk_ids | all(test("^[0-9a-f]{16}$")))
    and ((.value.required_chunk_ids - .value.chunk_ids) | length == 0)
' "$QUESTIONS" >/dev/null || die "некорректный gold: пустые/не-hex id или required не входит в chunk_ids"

# Relative, safe paths and no long quotes / secret-like strings anywhere.
jq -e '
  def safe_path:
    type == "string" and length > 0
    and (startswith("/") | not)
    and (startswith("~") | not)
    and (contains("\\") | not)
    and (split("/") | all(. != ".." and . != "."))
    and (startswith("raw/") | not)
    and (startswith("corpus-java/") | not);
  def no_leak:
    type == "string"
    and (length <= 700)
    and (test("(?i)/[U]sers/") | not)
    and (test("(?i)s[k]-[a-z0-9]{8,}") | not)
    and (test("(?i)begin (rsa |ec |openpgp )?private key") | not)
    and (test("(?i)authorization:\\s*bearer") | not)
    and (test("(?i)(api[_-]?key|password|secret)\\s*[=:]\\s*\\S{8,}") | not);
  .questions
  | all(
      (.locator.path | safe_path)
      and (.answer_documents | all(safe_path))
      and ([.question, .expected_answer, .type, .difficulty, .source_check?]
           | map(select(. != null)) | all(no_leak))
      and (.required_facts | all(no_leak))
    )
' "$QUESTIONS" >/dev/null || die "небезопасный путь/длинная цитата/похоже на секрет"

note "shape OK: $COUNT вопросов, schema_version=$SCHEMA"

# Optional: verify gold ids and locators against a real chunks.jsonl.
if [ -n "$CHUNKS" ]; then
    [ -f "$CHUNKS" ] || die "нет файла чанков: $CHUNKS"
    [ -n "$INDEX_KEY" ] || die "с --chunks нужен --index-key (например s1 или fixture)"
    command -v jq >/dev/null 2>&1 || die "нужен jq"
    MAP="$(mktemp)"
    trap 'rm -f "$MAP"' EXIT
    jq -s 'map({key: (.chunk_id // .id), value: {path: .path, s: .startLine, e: .endLine}}) | from_entries' \
        "$CHUNKS" > "$MAP"
    IDS="$(jq -r '.questions[] | [.id, .locator.path, .locator.start_line, .locator.end_line] | @tsv' "$QUESTIONS")"
    while IFS=$'\t' read -r qid lpath lstart lend; do
        GOLD=()
        while IFS= read -r cid; do
            if [ -n "$cid" ]; then
                GOLD+=("$cid")
            fi
        done < <(jq -r --arg k "$INDEX_KEY" --arg q "$qid" \
            '.questions[] | select(.id == $q) | .gold[$k].chunk_ids[]?' "$QUESTIONS")
        [ "${#GOLD[@]}" -gt 0 ] || die "$qid: нет gold для индекса $INDEX_KEY"
        for cid in "${GOLD[@]}"; do
            row="$(jq -r --arg id "$cid" '.[$id] // empty | [.path, .s, .e] | @tsv' "$MAP")"
            [ -n "$row" ] || die "$qid: gold chunk $cid отсутствует в $CHUNKS"
            IFS=$'\t' read -r cpath cs ce <<< "$row"
            [ "$cpath" = "$lpath" ] || die "$qid: chunk $cid в $cpath, а locator в $lpath"
            if [ "$cs" -gt "$lend" ] || [ "$ce" -lt "$lstart" ]; then
                die "$qid: chunk $cid ($cs-$ce) не пересекается с locator ($lstart-$lend)"
            fi
        done
        note "$qid: gold $INDEX_KEY OK ($(printf '%s ' "${GOLD[@]}"))"
    done <<< "$IDS"
    note "chunks OK: $CHUNKS, index-key=$INDEX_KEY"
fi

note "OK"
