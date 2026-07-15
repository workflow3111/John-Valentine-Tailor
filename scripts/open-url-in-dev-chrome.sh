#!/usr/bin/env bash
set -euo pipefail

TARGET_URL="${1:-http://localhost:3000}"
DEV_CHROME_PORT="${DEV_CHROME_PORT:-9222}"
ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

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

open_via_devtools() {
  if ! curl -fsS "http://127.0.0.1:${DEV_CHROME_PORT}/json/version" >/dev/null 2>&1; then
    return 1
  fi

  local encoded_url
  encoded_url="$(node -e 'process.stdout.write(encodeURIComponent(process.argv[1]))' "$TARGET_URL")"
  curl -fsS -X PUT "http://127.0.0.1:${DEV_CHROME_PORT}/json/new?${encoded_url}" >/dev/null
}

if open_via_devtools; then
  exit 0
fi

if chrome_bin="$(find_chrome)"; then
  nohup "$chrome_bin" "$TARGET_URL" >/tmp/semi-auto-tailor-open-url.log 2>&1 &
  exit 0
fi

printf 'Could not find Chrome or Chromium. Set CHROME_BIN=/path/to/chrome and retry.\n' >&2
printf 'Tried to open: %s\n' "$TARGET_URL" >&2
printf 'Project root: %s\n' "$ROOT_DIR" >&2
exit 1
