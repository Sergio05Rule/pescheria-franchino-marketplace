#!/bin/bash
# Local preview server for the customer app.
#
# Default bind is 127.0.0.1: the site is reachable from this machine only.
# Pass --lan to bind every interface so a phone on the same Wi-Fi can open it;
# do that only on a network you trust, since anyone on it can reach the site.
set -euo pipefail

PORT=8777
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../web" && pwd)"
BIND=127.0.0.1

if [[ "${1:-}" == "--lan" ]]; then
  BIND=0.0.0.0
  IP=$(ipconfig getifaddr en0 2>/dev/null || ipconfig getifaddr en1 2>/dev/null || echo '')
  echo "⚠️  In ascolto su TUTTA la rete locale."
  [[ -n "$IP" ]] && echo "    Dal telefono apri:  http://$IP:$PORT"
else
  echo "In ascolto solo su questo computer:  http://127.0.0.1:$PORT"
  echo "(per provarlo dal telefono:  ./tools/serve.sh --lan)"
fi

# Keep data/ and docs/ out of reach: only web/ is served.
# serve.py instead of -m http.server: it sends no-store, so edits to app.css
# and app.js show up on a normal reload instead of being served from cache.
exec python3 -I "$(dirname "${BASH_SOURCE[0]}")/serve.py" "$PORT" "$BIND" "$ROOT"
