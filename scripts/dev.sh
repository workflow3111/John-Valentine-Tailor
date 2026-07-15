#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APP_PORT="${PORT:-3000}"
APP_URL_WAS_SET="${APP_URL+x}"
APP_URL="${APP_URL:-http://localhost:${APP_PORT}}"
CHATGPT_URL="${CHATGPT_URL:-https://chatgpt.com/}"
OPEN_DEV_CHROME="${OPEN_DEV_CHROME:-1}"
NEXT_BIN="${NEXT_BIN:-$ROOT_DIR/node_modules/.bin/next}"

if [[ ! -x "$NEXT_BIN" ]]; then
  NEXT_BIN="next"
fi

"$NEXT_BIN" dev "$@" &
NEXT_PID=$!

cleanup() {
  if kill -0 "$NEXT_PID" >/dev/null 2>&1; then
    kill "$NEXT_PID" >/dev/null 2>&1 || true
  fi
}

trap cleanup INT TERM EXIT

find_app_url() {
  local html
  local url

  if [[ -n "$APP_URL_WAS_SET" ]]; then
    html="$(curl -fsS "$APP_URL" 2>/dev/null)" || return 1
    if [[ "$html" == *"Dynamic Profile PDF Generator"* || "$html" == *"Dynamic Resume PDF Generator"* ]]; then
      printf '%s\n' "$APP_URL"
      return 0
    fi
    return 1
  fi

  local tested_ports=" "
  for port in "$APP_PORT" 3000 3001 3002 3003 3004 3005 3006 3007 3008 3009 3010; do
    if [[ "$tested_ports" == *" $port "* ]]; then
      continue
    fi
    tested_ports="${tested_ports}${port} "
    url="http://localhost:${port}"
    html="$(curl -fsS "$url" 2>/dev/null)" || continue
    if [[ "$html" == *"Dynamic Profile PDF Generator"* || "$html" == *"Dynamic Resume PDF Generator"* ]]; then
      printf '%s\n' "$url"
      return 0
    fi
  done

  return 1
}

for _ in {1..60}; do
  if detected_app_url="$(find_app_url)"; then
    if [[ "$OPEN_DEV_CHROME" == "1" ]]; then
      "$ROOT_DIR/scripts/open-url-in-dev-chrome.sh" "$detected_app_url" || true
    fi
    break
  fi

  if ! kill -0 "$NEXT_PID" >/dev/null 2>&1; then
    wait "$NEXT_PID"
    exit $?
  fi

  sleep 1
done

wait "$NEXT_PID"
