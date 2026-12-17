#!/usr/bin/env bash
# Never run against production: this script stops a synthetic API and deletes only its fresh project.
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
[[ $# == 1 && ( $1 == nas || $1 == desktop-linux || $1 == default ) ]] || {
  printf 'Usage: bash tests/monitoring_run.sh nas|desktop-linux|default\n' >&2
  exit 2
}
engine=(docker --context "$1")
project=day33-monitoring-qa
label="label=com.docker.compose.project=$project"
d=("${engine[@]}" compose --env-file /dev/null -p "$project" -f compose.yaml -f tests/monitoring.compose.yaml)
export POSTGRES_PASSWORD=synthetic-db BRAIN_INVITE=synthetic-invite BRAIN_MONITOR_TOKEN=synthetic-monitor GRAFANA_ADMIN_PASSWORD=synthetic-grafana
export BRAIN_HTTP_PORT=18033 BRAIN_HTTPS_PORT=18433 GRAFANA_PORT=13033 BRAIN_SITE=:80 BRAIN_DB_NAME=day33_monitoring_qa
export DB_IMAGE=pgvector/pgvector:0.8.1-pg16 BRAIN_VERSION=day33-qa BRAIN_MONITOR_RETENTION_DAYS=30
export API_IMAGE="$project-api:local" WEB_IMAGE="$project-web:local" CADDY_IMAGE="$project-caddy:local"
export PROMETHEUS_IMAGE="$project-prometheus:local" GRAFANA_IMAGE="$project-grafana:local" OBSERVER_IMAGE="$project-observer:local"
check_empty() {
  local result kind
  result=$("${engine[@]}" container ls -aq --filter "$label") || return 1
  [[ -z $result ]] || return 1
  for kind in volume network; do
    result=$("${engine[@]}" "$kind" ls -q --filter "$label") || return 1
    [[ -z $result ]] || return 1
  done
}
check_empty || { printf 'Refusing to reuse project %s\n' "$project" >&2; exit 1; }
cleanup() {
  local result=$?
  trap - EXIT
  "${d[@]}" down --volumes || result=1
  check_empty || result=1
  [[ $result != 0 ]] || printf 'PASS: тестовые контейнеры, сети и тома удалены\n'
  exit "$result"
}
trap cleanup EXIT
"${d[@]}" config --quiet
"${d[@]}" up -d --build --wait --wait-timeout 180
"${d[@]}" ps --format 'table {{.Service}}\t{{.Status}}\t{{.Ports}}'
"${d[@]}" exec -T monitoring-mocks python -u monitoring_check.py incident
"${d[@]}" stop api
"${d[@]}" exec -T monitoring-mocks python -u monitoring_check.py outage
"${d[@]}" restart observer
"${d[@]}" up -d --wait --wait-timeout 180
"${d[@]}" exec -T monitoring-mocks python -u monitoring_check.py restart
