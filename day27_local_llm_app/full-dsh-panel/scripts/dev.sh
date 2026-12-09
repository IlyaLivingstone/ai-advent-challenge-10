#!/usr/bin/env bash
# Start the Day 27 DSH Web app on the isolated port 3088 (never 3080/3081).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
export DSH_HOME="${DAY27_DSH_HOME:-$ROOT/.dsh-home}"
export OLLAMA_API_KEY="${OLLAMA_API_KEY:-ollama-local}"   # dummy; Ollama ignores it
PORT="${PORT:-3088}"
PROFILE="${PROFILE:-day27-local}"
export PORT PROFILE

if ! command -v dsh >/dev/null 2>&1; then
  echo "[dev] dsh не найден в PATH; установка ПО не выполняется автоматически" >&2
  exit 1
fi

# A busy port is a hard error: never silently pick another port, and never
# touch the user's main :3080 or the foreign project on :3081.
node -e '
const net = require("node:net");
const port = Number(process.argv[1]);
const socket = net.connect({ host: "127.0.0.1", port });
const finish = busy => { socket.destroy(); process.exit(busy ? 1 : 0); };
socket.setTimeout(500, () => finish(false));
socket.once("connect", () => finish(true));
socket.once("error", () => finish(false));
' "$PORT" || {
  echo "[dev] порт $PORT уже занят; Day 27 использует только $PORT и не ищет другой" >&2
  echo "[dev] занятые чужие порты (:3080 GUI, :3081 другой проект) не трогаем" >&2
  exit 1
}

"$ROOT/scripts/bootstrap.sh"

echo "[dev] DSH_HOME=$DSH_HOME"
echo "[dev] profile=$PROFILE port=$PORT"
echo "[dev] Ollama: http://127.0.0.1:11434/v1 (local provider only)"
echo "[dev] откройте http://127.0.0.1:$PORT после старта (токен DSH печатает сам)"
exec dsh --profile "$PROFILE" --no-open --port "$PORT" "$@"
