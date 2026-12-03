#!/bin/bash
# Decodes the generated QR with Chrome's own barcode reader.
#
# tools/make_qr.py writes the QR by hand, straight from the spec, so the only
# honest way to know it works is to read it back. Chrome on macOS exposes
# BarcodeDetector (the system Vision framework): the page renders the SVG into a
# canvas at print size — what a phone camera sees, not the vector — decodes it,
# and sends the text back.
#
# Why the result travels as a URL and not via --dump-dom: --virtual-time-budget
# only waits for timers and network, and BarcodeDetector is neither, so the DOM
# gets dumped before the decoder has answered. A request to /esito/<testo> is a
# network event, and serve.py logs every request line, so the answer is in the
# log and nothing is guessed from an empty page.
#
#   ./tools/check-qr.sh [file.svg] [url-atteso]
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
SVG="${1:-web/assets/img/qr.svg}"
ATTESO="${2:-}"
# Porta a caso: due esecuzioni ravvicinate non devono litigare sul bind,
# altrimenti la seconda non carica la pagina e sembra un QR illeggibile.
PORT=$(( 8800 + RANDOM % 400 ))
LOG="$(mktemp)"
PROFILO="$(mktemp -d)"
PAGINA="$ROOT/web/_check-qr.html"

[[ -x "$CHROME" ]] || { echo "Chrome non trovato in $CHROME"; exit 1; }
[[ -f "$ROOT/$SVG" ]] || { echo "manca $SVG: generalo con tools/make_qr.py"; exit 1; }

cleanup() {
  # Chrome prima, e gli si dà il tempo di chiudere i file: togliergli il
  # profilo sotto i piedi lascia una directory non vuota e un errore inutile.
  [[ -n "${CHROME_PID:-}" ]] && kill "$CHROME_PID" 2>/dev/null || true
  [[ -n "${SERVER_PID:-}" ]] && kill "$SERVER_PID" 2>/dev/null || true
  sleep 0.5
  rm -f "$PAGINA" "$LOG"
  rm -rf "$PROFILO" 2>/dev/null || true
}
trap cleanup EXIT

cat > "$PAGINA" <<HTML
<!DOCTYPE html><html lang="it"><head><meta charset="utf-8"><title>decodifica QR</title></head>
<body><img id="qr" src="${SVG#web/}" width="600" height="600" alt="">
<script>
function rimanda(testo) { new Image().src = '/esito/' + encodeURIComponent(testo); }
(async function () {
  try {
    if (!('BarcodeDetector' in window)) { rimanda('SALTATO: BarcodeDetector assente'); return; }
    var formati = await BarcodeDetector.getSupportedFormats();
    if (formati.indexOf('qr_code') < 0) { rimanda('SALTATO: qr_code non supportato'); return; }
    var img = document.getElementById('qr');
    await img.decode();
    var cv = document.createElement('canvas');
    cv.width = 600; cv.height = 600;
    var cx = cv.getContext('2d');
    cx.fillStyle = '#fff'; cx.fillRect(0, 0, 600, 600);
    cx.drawImage(img, 0, 0, 600, 600);
    var trovati = await new BarcodeDetector({ formats: ['qr_code'] }).detect(cv);
    rimanda(trovati.length ? 'LETTO ' + trovati[0].rawValue : 'NIENTE');
  } catch (e) { rimanda('ERRORE ' + (e && e.message ? e.message : e)); }
})();
</script></body></html>
HTML

python3 -I "$ROOT/tools/serve.py" "$PORT" 127.0.0.1 "$ROOT/web" >/dev/null 2>"$LOG" &
SERVER_PID=$!
sleep 1

"$CHROME" --headless=new --disable-gpu --no-first-run --user-data-dir="$PROFILO" \
          "http://127.0.0.1:$PORT/_check-qr.html" >/dev/null 2>&1 &
CHROME_PID=$!

esito=""
for _ in $(seq 1 60); do
  esito="$(grep -o 'GET /esito/[^ ]*' "$LOG" | head -1 || true)"
  [[ -n "$esito" ]] && break
  sleep 0.5
done

if [[ -z "$esito" ]]; then
  echo "FAIL — nessuna risposta dal decoder entro 30s"
  exit 1
fi

TESTO="$(python3 -I -c "
import sys, urllib.parse
print(urllib.parse.unquote(sys.argv[1].split('/esito/', 1)[1]))
" "$esito")"

case "$TESTO" in
  SALTATO*)
    echo "⚠️  $TESTO"
    echo "    Scansiona a mano $SVG col telefono prima di stamparlo."
    exit 0 ;;
  LETTO*)
    LETTO="${TESTO#LETTO }"
    echo "✅ decodificato: $LETTO"
    if [[ -n "$ATTESO" && "$LETTO" != "$ATTESO" ]]; then
      echo "FAIL — atteso: $ATTESO"
      exit 1
    fi
    [[ -n "$ATTESO" ]] && echo "   combacia con l'URL atteso"
    exit 0 ;;
  *)
    echo "FAIL — $TESTO"
    exit 1 ;;
esac
