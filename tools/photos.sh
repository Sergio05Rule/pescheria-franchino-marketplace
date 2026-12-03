#!/bin/bash
# Turn a folder of raw product photos into the square WebP files the catalogue
# expects, then point the catalogue at the ones that actually exist.
#
#   ./tools/photos.sh ~/Desktop/foto-pesce
#
# Name each source file after the product id in data/catalog.seed.json, any
# common extension:  alici.jpg  polpo.HEIC  cozze-spagna.png
# Run with --list to print the ids the catalogue is waiting for.
#
# Cards are square with object-fit:cover, so every photo is centre-cropped to a
# square and written at 600px: enough for a ~200px card on a 3x phone screen.
# Output is WebP only on purpose; app.js falls back to the category icon when an
# image fails to load, which is what a browser too old for WebP will do.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DEST="$ROOT/web/assets/img/products"
SEED="$ROOT/data/catalog.seed.json"
SIZE=600
QUALITY=76

ids() { grep -o '"id": "[^"]*"' "$SEED" | sed 's/"id": "//;s/"//' | tail -n +6; }

if [[ "${1:-}" == "--list" ]]; then
  echo "Id prodotto attesi come nome file (es. alici.jpg):"
  ids | sed 's/^/  /'
  exit 0
fi

SRC="${1:-}"
if [[ -z "$SRC" || ! -d "$SRC" ]]; then
  echo "uso: ./tools/photos.sh <cartella-con-le-foto>   (oppure --list)" >&2
  exit 1
fi

for tool in sips cwebp; do
  command -v "$tool" >/dev/null || { echo "$tool is missing (brew install webp)" >&2; exit 1; }
done

mkdir -p "$DEST"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

made=0
skipped=0
while IFS= read -r id; do
  src=""
  for ext in jpg jpeg JPG JPEG png PNG heic HEIC webp WEBP; do
    [[ -f "$SRC/$id.$ext" ]] && { src="$SRC/$id.$ext"; break; }
  done
  if [[ -z "$src" ]]; then
    skipped=$((skipped + 1))
    continue
  fi

  w=$(sips -g pixelWidth "$src" | awk '/pixelWidth/{print $2}')
  h=$(sips -g pixelHeight "$src" | awk '/pixelHeight/{print $2}')
  side=$(( w < h ? w : h ))

  # Centre-crop to a square, then scale to SIZE. Two steps because sips -z on a
  # non-square source would squash the fish rather than crop it.
  sips -s format jpeg -c "$side" "$side" "$src" --out "$TMP/$id.jpg" >/dev/null
  sips -z "$SIZE" "$SIZE" "$TMP/$id.jpg" --out "$TMP/$id-sq.jpg" >/dev/null
  cwebp -quiet -q "$QUALITY" "$TMP/$id-sq.jpg" -o "$DEST/$id.webp"

  kb=$(( $(stat -f%z "$DEST/$id.webp") / 1024 ))
  printf '  %-20s %sx%s -> %dx%d  %d KB\n' "$id" "$w" "$h" "$SIZE" "$SIZE" "$kb"
  made=$((made + 1))
done < <(ids)

echo "$made images written, $skipped products still without a photo."

# Point the catalogue at the files that exist, and clear the ones that do not:
# a card must never ask for an image that is missing.
python3 -I "$ROOT/tools/sync_images.py" "$ROOT" || true
