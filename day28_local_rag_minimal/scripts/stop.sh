#!/usr/bin/env bash
# Stop only this minimal runtime on :3096 and its Java child. :3080, :3089,
# :3095, Ollama and other DSH processes are deliberately untouched.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
PORT="${DAY28_MINIMAL_PORT:-3096}"
JAVA_ROOT="$ROOT/runner"

PIDS="$(lsof -tiTCP:"$PORT" -sTCP:LISTEN 2>/dev/null || true)"
if [ -n "$PIDS" ]; then
  echo "[stop] SIGTERM gateway: $PIDS"
  kill -TERM $PIDS 2>/dev/null || true
  for _ in 1 2 3 4 5 6 7 8 9 10; do
    alive=0
    for pid in $PIDS; do kill -0 "$pid" 2>/dev/null && alive=1; done
    [ "$alive" = "0" ] && break
    sleep 0.5
  done
else
  echo "[stop] на :$PORT нет слушателя"
fi

# Grace period for the gateway's retrieval shutdown hook.
sleep 1

# Kill only Java processes whose cwd is this project's runner. This catches the
# Maven exec:java child even when its command line does not contain Day28Cli.
java_pids() {
  lsof -nP -c java 2>/dev/null | awk -v root="$JAVA_ROOT" '$4 == "cwd" && index($0, root) > 0 {print $2}' | sort -u
}
JAVA_PIDS="$(java_pids)"
if [ -n "$JAVA_PIDS" ]; then
  echo "[stop] SIGTERM Java child: $JAVA_PIDS"
  kill -TERM $JAVA_PIDS 2>/dev/null || true
  for _ in 1 2 3 4 5 6 7 8 9 10; do
    alive=0
    for pid in $JAVA_PIDS; do kill -0 "$pid" 2>/dev/null && alive=1; done
    [ "$alive" = "0" ] && break
    sleep 0.5
  done
  STILL="$(java_pids)"
  if [ -n "$STILL" ]; then
    echo "[stop] SIGKILL leftover Java child: $STILL"
    kill -KILL $STILL 2>/dev/null || true
  fi
else
  echo "[stop] Java child этого проекта не найден"
fi
