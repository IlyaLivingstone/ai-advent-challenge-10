#!/usr/bin/env bash
# Stop the minimal runtime and unload the two profile models.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
export DSH_HOME="${MINIMAL_DSH_HOME:-$ROOT/.dsh-home}"
OLLAMA="${OLLAMA_BASE_URL:-http://127.0.0.1:11434}"

if command -v pgrep >/dev/null 2>&1; then
  PIDS="$(pgrep -f -- '--profile minimal' || true)"
  if [ -n "${PIDS}" ]; then
    echo "[stop] SIGTERM: ${PIDS}"
    kill -TERM ${PIDS} 2>/dev/null || true
    for _ in 1 2 3 4 5 6 7 8 9 10; do
      kill -0 ${PIDS} 2>/dev/null || break
      sleep 0.5
    done
  else
    echo "[stop] процесс с профилем minimal не найден"
  fi
fi

for MODEL in qwen2.5-coder:3b deepseek-r1:8b; do
  curl --max-time 3 -sS -o /dev/null -X POST "${OLLAMA}/api/generate" \
    -H 'content-type: application/json' \
    -d "{\"model\":\"${MODEL}\",\"keep_alive\":0}" 2>/dev/null \
    && echo "[stop] unload ${MODEL}" || true
done
