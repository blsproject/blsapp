#!/usr/bin/env bash
set -eu
cd "$(dirname "$0")"
APP_PORT="${APP_PORT:-3001}"
BACKEND_PORT=$((APP_PORT + 100))
export APP_PORT
if [ -f /usr/local/lib/workshop-devguard.sh ]; then
    source /usr/local/lib/workshop-devguard.sh
    devguard_acquire "$APP_PORT" "$BACKEND_PORT"
fi
(
  flock -x 9
  fingerprint=$({ sha256sum package.json package-lock.json; node --version; npm --version; uname -sm; } | sha256sum | cut -d ' ' -f 1)
  installed=$(cat node_modules/.workshop-arena-dependencies 2>/dev/null || true)
  if [ "$installed" != "$fingerprint" ] || [ ! -x node_modules/.bin/vite ]; then
    seed=/opt/workshop-arena-dependencies
    seeded=$(cat "$seed/node_modules/.workshop-arena-dependencies" 2>/dev/null || true)
    if [ "$seeded" = "$fingerprint" ] && [ ! -e node_modules ]; then
      cp -R "$seed/node_modules" ./node_modules
      chmod -R u+w node_modules
    else
      npm ci --ignore-scripts --no-audit --no-fund
    fi
    printf '%s\n' "$fingerprint" > node_modules/.workshop-arena-dependencies
  fi
) 9>.workshop-arena-install.lock
if [ "${WORKSHOP_ARENA_PREPARE_ONLY:-}" = "1" ]; then exit 0; fi
if [ ! -d .venv ]; then uv sync; fi
if [ ! -f data/complete.zip ]; then
  mkdir -p data
  curl --fail --location --retry 2 https://library.ldraw.org/library/updates/complete.zip --output data/complete.zip.download
  mv data/complete.zip.download data/complete.zip
fi
for dataset in parts part_categories part_relationships; do
  case "$dataset" in
    parts) target=data/rebrickable-parts.csv.gz ;;
    part_categories) target=data/rebrickable-categories.csv.gz ;;
    part_relationships) target=data/rebrickable-relationships.csv.gz ;;
  esac
  if [ ! -f "$target" ]; then
    mkdir -p data
    curl --fail --location --retry 2 "https://cdn.rebrickable.com/media/downloads/$dataset.csv.gz" --output "$target.download"
    mv "$target.download" "$target"
  fi
done
uv run uvicorn main:app --host 127.0.0.1 --port "$BACKEND_PORT" &
backend_pid=$!
trap 'kill "$backend_pid" "${frontend_pid:-}" 2>/dev/null || true' EXIT INT TERM
npm run dev -- --host 0.0.0.0 --port "$APP_PORT" --strictPort &
frontend_pid=$!
wait -n "$backend_pid" "$frontend_pid"
