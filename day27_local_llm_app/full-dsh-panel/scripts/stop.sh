#!/usr/bin/env bash
# Stop only the Day 27 DSH Web process and unload the models described by our
# profile. Other DSH servers (:3080/:3081) and their models are left alone.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
export DSH_HOME="${DAY27_DSH_HOME:-$ROOT/.dsh-home}"
PROFILE="${PROFILE:-day27-local}"
OLLAMA="${OLLAMA_BASE_URL:-http://127.0.0.1:11434}"

if command -v pgrep >/dev/null 2>&1; then
  PIDS="$(pgrep -f -- "--profile ${PROFILE}" || true)"
  if [ -n "${PIDS}" ]; then
    echo "[stop] SIGTERM Day 27 dsh: ${PIDS}"
    kill -TERM ${PIDS} 2>/dev/null || true
    for _ in 1 2 3 4 5 6 7 8 9 10; do
      if ! kill -0 ${PIDS} 2>/dev/null; then break; fi
      sleep 0.5
    done
  else
    echo "[stop] процесс DSH с профилем ${PROFILE} не найден"
  fi
else
  echo "[stop] pgrep недоступен; остановите процесс dev.sh вручную" >&2
fi

# Unload only the three profile models so the next prompt honestly shows the
# `loading` phase. Never touch other models (e.g. Day 26's qwen2.5:14b).
for MODEL in qwen2.5-coder:3b deepseek-r1:8b qwen:1.8b; do
  if curl --max-time 3 -sS -o /dev/null -X POST "${OLLAMA}/api/generate" \
      -H 'content-type: application/json' \
      -d "{\"model\":\"${MODEL}\",\"keep_alive\":0}" 2>/dev/null; then
    echo "[stop] unload ${MODEL}"
  fi
done

echo "[stop] готово; порт 3088 закрыт (если процесс был запущен)"
