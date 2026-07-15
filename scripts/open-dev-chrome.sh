#!/usr/bin/env bash
set -euo pipefail

START_URL="${1:-https://chatgpt.com/}"
DEV_CHROME_PORT="${DEV_CHROME_PORT:-9222}"
DEV_CHROME_PROFILE_DIR="${DEV_CHROME_PROFILE_DIR:-$HOME/.cache/semi-auto-tailor/dev-chrome-profile}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

find_chrome() {
  if [[ -n "${CHROME_BIN:-}" ]]; then
    printf '%s\n' "$CHROME_BIN"
    return 0
  fi

  for candidate in /opt/google/chrome/chrome /usr/bin/google-chrome /usr/bin/google-chrome-stable; do
    if [[ -x "$candidate" ]]; then
      printf '%s\n' "$candidate"
      return 0
    fi
  done

  for candidate in google-chrome google-chrome-stable chromium-browser chromium; do
    if command -v "$candidate" >/dev/null 2>&1; then
      command -v "$candidate"
      return 0
    fi
  done

  return 1
}

if curl -fsS "http://127.0.0.1:${DEV_CHROME_PORT}/json/version" >/dev/null 2>&1; then
  "$SCRIPT_DIR/open-url-in-dev-chrome.sh" "$START_URL"
  exit 0
fi

chrome_bin="$(find_chrome)" || {
  printf 'Could not find Chrome or Chromium. Set CHROME_BIN=/path/to/chrome and retry.\n' >&2
  exit 1
}

mkdir -p "$DEV_CHROME_PROFILE_DIR"

nohup "$chrome_bin" \
  --user-data-dir="$DEV_CHROME_PROFILE_DIR" \
  --remote-debugging-port="$DEV_CHROME_PORT" \
  --no-first-run \
  --no-default-browser-check \
  --new-window \
  "$START_URL" \
  >/tmp/semi-auto-tailor-dev-chrome.log 2>&1 &

printf 'Dev Chrome started on remote debugging port %s\n' "$DEV_CHROME_PORT"
printf 'Profile: %s\n' "$DEV_CHROME_PROFILE_DIR"
