"""Set each product's `img` to the photo that exists on disk, and clear it when
no photo does. Called by tools/photos.sh; safe to run on its own.

Edits only the `img` value on each product line so the diff stays one line per
product, and keeps data/catalog.seed.json and web/catalog.json identical.
"""
import json
import os
import re
import sys

root = sys.argv[1] if len(sys.argv) > 1 else os.getcwd()
products_dir = os.path.join(root, "web", "assets", "img", "products")
targets = [os.path.join(root, "data", "catalog.seed.json"),
           os.path.join(root, "web", "catalog.json")]

# A real photo wins over a drawing: tools/photos.sh writes .webp, while
# tools/make_illustrations.py writes .svg as the stand-in.
have = {}
if os.path.isdir(products_dir):
    for f in sorted(os.listdir(products_dir)):
        stem, dot, ext = f.rpartition(".")
        if ext == "svg":
            have.setdefault(stem, f)
        elif ext == "webp":
            have[stem] = f

seed = json.load(open(targets[0], encoding="utf-8"))
ids = [p["id"] for p in seed["products"]]

changes = []
for path in targets:
    text = open(path, encoding="utf-8").read()
    for pid in ids:
        want = have.get(pid, "")
        m = re.search(r'("id": "' + re.escape(pid) + r'",.*?"img": ")([^"]*)(")',
                      text, re.S)
        if not m or m.group(2) == want:
            continue
        text = text[:m.start(2)] + want + text[m.end(2):]
        if path == targets[0]:
            changes.append(f"{pid}: {m.group(2) or '(nessuna)'} -> {want or '(nessuna)'}")
    open(path, "w", encoding="utf-8").write(text)

# Fail loudly rather than ship a catalogue whose two copies disagree.
a, b = (json.load(open(p, encoding="utf-8")) for p in targets)
assert a == b, "data/catalog.seed.json e web/catalog.json sono diversi"

missing = [i for i in ids if i not in have]
print(f"immagini collegate: {len(ids) - len(missing)}/{len(ids)}")
for c in changes:
    print("   ", c)
if missing:
    print("   senza foto:", ", ".join(missing))
