#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
ROOT="$(cd .. && pwd)"

node --import tsx "$ROOT/output/generate-first-call-fixture.mjs"

FIXTURE="file://$(pwd)/_fixture.html"
CACHE="${PLAYWRIGHT_BROWSERS_PATH:-${HOME}/Library/Caches/ms-playwright}"
CHROME="$(find "$CACHE" -name 'chrome-headless-shell' -type f 2>/dev/null | sort | tail -1 || true)"

shot() {
  local w=$1 h=$2 out=$3
  if [[ -n "$CHROME" ]]; then
    "$CHROME" --headless --disable-gpu --window-size="${w},${h}" --screenshot="$out" "$FIXTURE" >/dev/null 2>&1 || true
    if [[ -f "$out" ]]; then return 0; fi
  fi
  PW="npx -y playwright@1.51.1"
  rm -rf "${HOME}/Library/Caches/ms-playwright/__dirlock" 2>/dev/null || true
  $PW install chromium-headless-shell
  $PW screenshot "$FIXTURE" "$out" --viewport-size="${w},${h}" --full-page
}

shot 360 2000 signup-first-call_360.png
shot 1440 2400 signup-first-call_1440.png
echo "wrote signup-first-call_360.png signup-first-call_1440.png"