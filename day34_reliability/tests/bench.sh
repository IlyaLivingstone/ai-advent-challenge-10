#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."

usage() {
  printf 'Usage: bash tests/bench.sh [--context nas] [--no-build] before|after > results.jsonl\n' >&2
  exit 2
}
lab=(bash lab.sh)
if [[ ${1:-} == --context ]]; then
  [[ ${2:-} == nas ]] || usage
  lab+=(--context nas)
  shift 2
fi
build=true
if [[ ${1:-} == --no-build ]]; then
  build=false
  shift
fi
[[ $# == 1 && ( $1 == before || $1 == after ) ]] || usage
variant=$1
lab+=("$variant" -f tests/compose.bench.yaml)
if [[ $variant == after ]]; then lab+=(-f infra/simple-route.compose.yaml); fi
if $build; then "${lab[@]}" build api mock caddy >&2; fi
"${lab[@]}" up --no-build --wait --wait-timeout 90 caddy >&2
restore_api() {
  "${lab[@]}" up --no-build --wait --wait-timeout 90 api >&2
}
run_phase() {
  "${lab[@]}" exec -T mock python /qa/bench.py "$variant" "$1"
}
ledger() {
  "${lab[@]}" exec -T db psql -U day34_lab -d "${2:-day34_reliability}" -At -v ON_ERROR_STOP=1 -c \
    "SELECT json_build_object('name','ledger_snapshot','point','$1','utc_day',(now() AT TIME ZONE 'UTC')::date,'charged_usd',COALESCE((SELECT charged_usd FROM llm_daily_budget WHERE utc_day=(now() AT TIME ZONE 'UTC')::date),0)::text)"
}
trap restore_api EXIT
if [[ $variant == after ]]; then
  ledger before_tiny_budget
  "${lab[@]}" -f tests/compose.budget.yaml up --no-build --wait --wait-timeout 90 api >&2
  run_phase budget
  ledger after_tiny_budget
  restore_api
  phases=(rate disabled)
else
  phases=(rate budget disabled)
fi
run_phase standard
for phase in "${phases[@]}"; do
  "${lab[@]}" -f "tests/compose.$phase.yaml" up --no-build --wait --wait-timeout 90 api >&2
  run_phase "$phase"
done
restore_api
run_phase recovery
if [[ $variant == after ]]; then
  ledger final_standard_budget
  # Errors without usage consume their own UTC ledger, not the normal comparison/day-of-demo budget.
  "${lab[@]}" exec -T db createdb -U day34_lab day34_faults
  "${lab[@]}" -f tests/compose.faults.yaml up --no-build --wait --wait-timeout 90 api >&2
  run_phase faults
  ledger final_fault_budget day34_faults
  restore_api
fi
trap - EXIT
