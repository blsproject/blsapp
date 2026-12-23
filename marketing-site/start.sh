#!/usr/bin/env bash
set -eu
cd "$(dirname "$0")"
APP_PORT="${APP_PORT:-3001}"
BACKEND_PORT=$((APP_PORT + 100))
export APP_PORT BACKEND_PORT
if [ -f /usr/local/lib/workshop-devguard.sh ]; then
    source /usr/local/lib/workshop-devguard.sh
    devguard_acquire "$APP_PORT" "$BACKEND_PORT"
fi
if [ ! -d .venv ]; then uv sync; fi
if [ ! -x node_modules/.bin/vite ]; then npm ci --ignore-scripts --no-audit --no-fund; fi
uv run uvicorn main:app --host 127.0.0.1 --port "$BACKEND_PORT" &
backend_pid=$!
trap 'kill "$backend_pid" "${frontend_pid:-}" 2>/dev/null || true' EXIT INT TERM
npm run dev -- --host 0.0.0.0 --port "$APP_PORT" --strictPort &
frontend_pid=$!
wait -n "$backend_pid" "$frontend_pid"
