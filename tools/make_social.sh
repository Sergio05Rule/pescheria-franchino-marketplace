#!/bin/bash
# Immagine di anteprima per WhatsApp e per i social: 1200x630.
#
# Serve perché il sito si diffonde per link e per QR, e un link senza anteprima
# in chat è un rettangolo grigio con un indirizzo dentro: la gente non lo apre.
# 1200x630 è il formato che WhatsApp, Telegram e Facebook ritagliano meglio ed è
# l'unica immagine del progetto che NON è quadrata — le schede prodotto sono 1:1
# (vedi tools/photos.sh), questa è l'anteprima del link.
#
# Niente librerie grafiche: la pagina viene disegnata in HTML e fotografata da
# Chrome headless, che è già quello che serve per le verifiche.
#
#   ./tools/make_social.sh
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
DEST="$ROOT/web/assets/img/social.jpg"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

[[ -x "$CHROME" ]] || { echo "Chrome non trovato in $CHROME"; exit 1; }

LOGO_B64="$(base64 -i "$ROOT/web/assets/img/logo.jpg" | tr -d '\n')"

cat > "$TMP/social.html" <<HTML
<!DOCTYPE html><html lang="it"><head><meta charset="utf-8"><style>
  * { margin: 0; padding: 0; box-sizing: border-box; }
  html, body { width: 1200px; height: 630px; }
  body {
    display: flex; align-items: center; gap: 56px; padding: 0 72px;
    background: linear-gradient(135deg, #013080 0%, #012259 60%, #1a56c4 100%);
    color: #fff; font-family: -apple-system, system-ui, sans-serif;
  }
  .logo {
    width: 300px; height: 300px; flex: 0 0 auto; border-radius: 36px;
    object-fit: cover; box-shadow: 0 18px 50px rgba(0,0,0,.35);
  }
  h1 { font-size: 72px; line-height: 1; letter-spacing: -.02em; }
  .claim { font-size: 34px; font-weight: 600; margin-top: 18px; opacity: .92; }
  .azione {
    display: inline-block; margin-top: 34px; padding: 18px 30px;
    background: #e8552f; border-radius: 18px; font-size: 30px; font-weight: 800;
  }
  .sedi { margin-top: 28px; font-size: 25px; opacity: .85; line-height: 1.45; }
</style></head><body>
  <img class="logo" src="data:image/jpeg;base64,$LOGO_B64" alt="">
  <div>
    <h1>da Franchino</h1>
    <div class="claim">Pesce fresco ogni giorno, dal 1963</div>
    <div class="azione">🐟 Prenota e ritiri al banco</div>
    <div class="sedi">Grassano lun · mer · ven &nbsp;—&nbsp; Grottole mar · gio<br>8:00 – 12:30</div>
  </div>
</body></html>
HTML

"$CHROME" --headless=new --disable-gpu --no-first-run \
          --user-data-dir="$TMP/profilo" --hide-scrollbars \
          --window-size=1200,630 --screenshot="$TMP/social.png" \
          "file://$TMP/social.html" >/dev/null 2>&1

[[ -f "$TMP/social.png" ]] || { echo "Chrome non ha prodotto lo screenshot"; exit 1; }
# JPEG e non PNG: un PNG di questo sfondo sfumato pesa ~350 KB, e l'anteprima
# la scarica ogni telefono a cui il link viene inoltrato, spesso su rete mobile.
sips -s format jpeg -s formatOptions 85 "$TMP/social.png" --out "$DEST" >/dev/null

dim="$(sips -g pixelWidth -g pixelHeight "$DEST" | awk '/pixel/{printf "%s ", $2}')"
peso="$(du -h "$DEST" | cut -f1)"
echo "✅ web/assets/img/social.jpg — ${dim}px, $peso"
echo "   Referenziata da index.html come og:image; l'URL assoluto lo mette la CI."
