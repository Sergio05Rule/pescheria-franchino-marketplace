#!/bin/bash
# Browser checks for the owner panel, the customer app and the service worker,
# in real Chrome.
#
# Why a harness and not a unit test: almost every defect this suite covers lives
# in the browser — a button that stays grey, a message written into a hidden
# element, a modal floating over the PIN screen, a double tap, a worker that
# serves yesterday's prices. None of it is reachable from node, and admin.js is
# an IIFE on purpose (no build step), so there is nothing to import.
#
# How it works: the driver pages drive the REAL web/admin.html and
# web/index.html inside same-origin iframes.
#   tools/harness/_check1.html      the ten panel defects (demo + fake backend)
#   tools/harness/_check3.html      the findings from the review of those fixes
#   tools/harness/_check4.html      service worker: cache, offline, never-cache
#   tools/harness/_check5.html      prices edited straight from the catalogue list
#   tools/harness/_check-admin.html admin.js with apiUrl set and fetch answered
#                                   by the driver: the only way to exercise a
#                                   lost connection, a hung request or an
#                                   expired token with no server running
#
# Each page sends its results as a request to /esito/<testo>, which serve.py
# logs. That channel, and not --dump-dom, because the DOM gets photographed
# when the virtual time budget expires, and virtual time waits for timers and
# network but not for a service worker activating or a barcode being decoded —
# so the dump caught a page still saying "in corso".
#
# The pages live OUTSIDE web/ because only web/ is published; they are copied in
# for the run and removed right after, pass or fail.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
PORT=$(( 8900 + RANDOM % 400 ))
LOG="$(mktemp)"
# The $# guard is needed: with macOS's bash 3.2 and `set -u`, an empty "$@"
# cannot be expanded inside an array assignment.
if [[ $# -gt 0 ]]; then
  PAGINE=("$@")
else
  PAGINE=(_check1.html _check3.html _check4.html _check5.html)
fi

[[ -x "$CHROME" ]] || { echo "Chrome not found at $CHROME"; exit 1; }

copiati=()
cleanup() {
  [[ -n "${CHROME_PID:-}" ]] && kill "$CHROME_PID" 2>/dev/null || true
  [[ -n "${SERVER_PID:-}" ]] && kill "$SERVER_PID" 2>/dev/null || true
  sleep 0.3
  for f in "${copiati[@]:-}"; do [[ -n "$f" ]] && rm -f "$ROOT/web/$f"; done
  rm -f "$LOG"
}
trap cleanup EXIT

for f in "$ROOT"/tools/harness/*.html; do
  cp "$f" "$ROOT/web/"
  copiati+=("$(basename "$f")")
done

python3 -I "$ROOT/tools/serve.py" "$PORT" 127.0.0.1 "$ROOT/web" >/dev/null 2>"$LOG" &
SERVER_PID=$!
# disown: without it bash prints "Terminated: 15" when the server is
# killed on exit, which reads like a failure.
disown "$SERVER_PID" 2>/dev/null || true
sleep 1

falliti=0
for pagina in "${PAGINE[@]}"; do
  echo "=== $pagina"
  profilo="$(mktemp -d)"
  # How many results were there before. The log is NOT truncated: the server
  # holds it open, and truncating it underneath lost every line that followed.
  # Waiting for a NEW one is enough.
  prima=$(grep -c 'GET /esito/' "$LOG" 2>/dev/null || true)
  prima=${prima:-0}
  "$CHROME" --headless=new --disable-gpu --no-first-run --user-data-dir="$profilo" \
            "http://127.0.0.1:$PORT/$pagina" >/dev/null 2>&1 &
  CHROME_PID=$!

  esito=""
  for _ in $(seq 1 120); do
    ora=$(grep -c 'GET /esito/' "$LOG" 2>/dev/null || true)
    if [[ "${ora:-0}" -gt "$prima" ]]; then
      esito="$(grep -o 'GET /esito/[^ ]*' "$LOG" | tail -1)"
      break
    fi
    sleep 0.5
  done
  kill "$CHROME_PID" 2>/dev/null || true
  sleep 0.3
  rm -rf "$profilo" 2>/dev/null || true

  if [[ -z "$esito" ]]; then
    echo "FAIL — no result within 60s (the page did not finish)"
    falliti=1
    continue
  fi
  testo="$(python3 -I -c '
import sys, urllib.parse
print(urllib.parse.unquote(sys.argv[1].split("/esito/", 1)[1]))
' "$esito")"
  echo "$testo"
  case "$testo" in
    *FAIL*) falliti=1 ;;
    *TOTALE*) ;;
    *) echo "FAIL — incomplete result"; falliti=1 ;;
  esac
done

exit $falliti
