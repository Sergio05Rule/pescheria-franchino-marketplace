#!/usr/bin/env python3
"""Porta le foto dei prodotti dagli originali al sito.

    python3 -I tools/prepara-foto.py ~/Downloads/sergio-fishes
    python3 -I tools/prepara-foto.py ~/Downloads/sergio-fishes --scrivi

Senza `--scrivi` non modifica né il foglio né catalog.json: ridimensiona,
misura e dice cosa farebbe.

Perché ridimensionare. Gli originali sono 1024x1024 da circa 460 KB: 34 foto
fanno 16 MB, e il cliente le apre al banco con una barra di segnale. A 800 px
e qualità 78 una foto pesa circa 70 KB, il totale sta sotto i 3 MB e la
griglia carica solo quelle che si vedono (loading="lazy" in app.js). 800 px
non è un numero tondo a caso: è il doppio del lato con cui la scheda prodotto
mostra l'immagine su un telefono, quindi resta nitida sugli schermi a densità
doppia e non si paga niente oltre.

Le due fonti del campo immagine vanno aggiornate ENTRAMBE, o la demo e la
produzione mostrano cose diverse:
  - colonna `immagine` del foglio Catalogo, che il sito legge in produzione
  - campo `img` di web/catalog.json, che il sito legge in modalità demo

Gli originali non entrano nel repo (.gitignore): restano la riserva da cui
rigenerare se un domani servisse un'altra misura.
"""

import base64
import glob
import json
import os
import re
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

#   - 600 px e non 1024: il layout del sito è largo 480 px fissi, senza media
#     query, e la griglia è a due colonne. Una foto si vede quindi a circa
#     200 px, e 600 px la coprono anche su uno schermo a tripla densità. Oltre
#     si pagano byte che nessuno vede.
#   - WebP come formato primario, JPEG come riserva nel tag <picture>: a parità
#     di resa WebP pesa la metà (misurato su queste foto: 80 KB contro 164 KB),
#     e il browser scarica solo quello che sa leggere. Chi ha un telefono senza
#     WebP riceve il JPEG, non un disegno.
LATO = 600
Q_WEBP = 70
Q_JPEG = 62
SCHEDA = "Catalogo"
TOKEN_URL = "https://oauth2.googleapis.com/token"
SHEETS = "https://sheets.googleapis.com/v4/spreadsheets"
SCOPE = "https://www.googleapis.com/auth/spreadsheets"

RADICE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DEST = os.path.join(RADICE, "web/assets/img/products")
CATALOG_JSON = os.path.join(RADICE, "web/catalog.json")


def segreto(nome):
    p = os.path.expanduser(os.environ.get(
        "FRANCHINO_SECRETS", "~/.claude/pescheria-franchino.secrets.env"))
    m = re.search(rf"(?m)^{nome}=(.*)$", open(p).read())
    return m.group(1).strip().strip("\"'") if m else ""


def b64(raw):
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode()


def token():
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import padding
    sa = json.load(open(os.path.expanduser(segreto("GOOGLE_SA_JSON"))))
    k = serialization.load_pem_private_key(sa["private_key"].encode(), password=None)
    now = int(time.time())
    h = b64(json.dumps({"alg": "RS256", "typ": "JWT"}).encode())
    c = b64(json.dumps({"iss": sa["client_email"], "scope": SCOPE,
                        "aud": TOKEN_URL, "iat": now, "exp": now + 3600}).encode())
    s = b64(k.sign(f"{h}.{c}".encode(), padding.PKCS1v15(), hashes.SHA256()))
    d = urllib.parse.urlencode({
        "grant_type": "urn:ietf:params:oauth:grant-type:jwt-bearer",
        "assertion": f"{h}.{c}.{s}"}).encode()
    with urllib.request.urlopen(urllib.request.Request(TOKEN_URL, data=d)) as r:
        return json.load(r)["access_token"]


def api(tok, percorso, metodo="GET", corpo=None):
    req = urllib.request.Request(
        f"{SHEETS}/{percorso}", method=metodo,
        data=json.dumps(corpo).encode() if corpo is not None else None,
        headers={"Authorization": f"Bearer {tok}", "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req) as r:
            return r.status, json.load(r)
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode()[:300]


def kb(n):
    return f"{n / 1024:.0f} KB"


def main():
    if len(sys.argv) < 2:
        sys.exit(f"uso: python3 -I {sys.argv[0]} <cartella-originali> [--scrivi]")
    sorgente = os.path.expanduser(sys.argv[1])
    scrivi = "--scrivi" in sys.argv
    foglio = segreto("CATALOG_SHEET_ID") or re.search(
        r"catalogSheetId: '([^']+)'",
        open(os.path.join(RADICE, "web/assets/js/config.js")).read()).group(1)

    tok = token()
    stato, dati = api(tok, f"{foglio}/values/{urllib.parse.quote(f'{SCHEDA}!A1:J')}")
    if stato != 200:
        sys.exit(f"lettura del catalogo fallita: HTTP {stato}: {dati}")
    righe = dati["values"]
    testa, corpo = righe[0], righe[1:]
    ci, cimg = testa.index("id"), testa.index("immagine")

    # L'ordine delle righe del foglio è l'unico che conta: la colonna va
    # riscritta nello stesso ordine, o si assegna la foto sbagliata al pesce
    # sbagliato.
    prodotti = [(i + 2, r[ci].strip()) for i, r in enumerate(corpo)
                if len(r) > ci and r[ci].strip()]
    print(f"catalogo: {len(prodotti)} prodotti\n")

    # --- ridimensionamento ---

    os.makedirs(DEST, exist_ok=True)
    fatte, mancanti = [], []
    tot_webp = tot_jpeg = 0
    for _, pid in prodotti:
        src = os.path.join(sorgente, f"{pid}.jpg")
        if not os.path.isfile(src):
            mancanti.append(pid)
            continue
        out_jpg = os.path.join(DEST, f"{pid}.jpg")
        out_webp = os.path.join(DEST, f"{pid}.webp")
        rj = subprocess.run(
            ["sips", "-Z", str(LATO), "--setProperty", "format", "jpeg",
             "--setProperty", "formatOptions", str(Q_JPEG), src, "--out", out_jpg],
            capture_output=True, text=True)
        rw = subprocess.run(
            ["cwebp", "-q", str(Q_WEBP), "-resize", str(LATO), "0", src, "-o", out_webp],
            capture_output=True, text=True)
        if rj.returncode != 0 or not os.path.isfile(out_jpg):
            mancanti.append(f"{pid} (sips: {rj.stderr.strip()[:60]})")
            continue
        if rw.returncode != 0 or not os.path.isfile(out_webp):
            # Il JPEG c'è: il sito funziona, solo più pesante. Vale un avviso,
            # non un'interruzione.
            print(f"  ⚠︎ {pid}: webp non generato ({rw.stderr.strip()[:60]})")
        pj = os.path.getsize(out_jpg)
        pw = os.path.getsize(out_webp) if os.path.isfile(out_webp) else 0
        tot_jpeg += pj
        tot_webp += pw
        fatte.append((pid, pw or pj))

    print(f"ridimensionate: {len(fatte)} a {LATO}px")
    print(f"  webp (quello che scarica quasi tutti): {tot_webp / 1024 / 1024:.1f} MB "
          f"in tutto, media {kb(tot_webp / max(1, len(fatte)))}")
    print(f"  jpeg (riserva):                        {tot_jpeg / 1024 / 1024:.1f} MB "
          f"in tutto, media {kb(tot_jpeg / max(1, len(fatte)))}")
    # Sei card entrano nella prima schermata: è quello che il cliente paga
    # davvero all'apertura, perché il resto ha loading="lazy".
    media = tot_webp / max(1, len(fatte))
    print(f"  prima schermata (6 card visibili): ~{kb(media * 6)}")
    if fatte:
        pesanti = sorted(fatte, key=lambda x: -x[1])[:3]
        print("  le più pesanti: " + ", ".join(f"{p} {kb(n)}" for p, n in pesanti))
    if mancanti:
        print(f"  ✗ senza foto: {', '.join(mancanti)}")
        print("    il sito ripiega sull'illustrazione .svg, che resta nel repo")

    # --- le due fonti del campo immagine ---

    nuovi = {pid: f"{pid}.jpg" for pid, _ in fatte}
    da_cambiare = [(riga, pid, (corpo[riga - 2][cimg] if len(corpo[riga - 2]) > cimg else ""))
                   for riga, pid in prodotti if pid in nuovi
                   and (len(corpo[riga - 2]) <= cimg or corpo[riga - 2][cimg] != nuovi[pid])]
    print(f"\ncolonna «immagine» del foglio: {len(da_cambiare)} celle da aggiornare")
    for riga, pid, prima in da_cambiare[:3]:
        print(f"  riga {riga}: {pid}  {prima or '(vuota)'} -> {nuovi[pid]}")
    if len(da_cambiare) > 3:
        print(f"  ... e altre {len(da_cambiare) - 3}")

    cj = json.load(open(CATALOG_JSON))
    cambi_json = [p["id"] for p in cj["products"]
                  if p["id"] in nuovi and p.get("img") != nuovi[p["id"]]]
    print(f"catalog.json (demo): {len(cambi_json)} prodotti da aggiornare")

    if not scrivi:
        print("\nProva a vuoto: niente è stato scritto. Rilancia con --scrivi.")
        return 0

    # Una sola scrittura di intervallo per tutta la colonna, nell'ordine delle
    # righe del foglio: 34 chiamate separate costerebbero 34 round trip e
    # lascerebbero il catalogo a metà se una fallisse.
    colonna = []
    for riga, pid in prodotti:
        attuale = corpo[riga - 2][cimg] if len(corpo[riga - 2]) > cimg else ""
        colonna.append([nuovi.get(pid, attuale)])
    ultima = prodotti[-1][0]
    stato, _ = api(tok, f"{foglio}/values/"
                        f"{urllib.parse.quote(f'{SCHEDA}!J2:J{ultima}')}"
                        "?valueInputOption=RAW", "PUT", {"values": colonna})
    print(f"\nfoglio: scrittura colonna J2:J{ultima} -> HTTP {stato}")
    if stato != 200:
        return 1

    for p in cj["products"]:
        if p["id"] in nuovi:
            p["img"] = nuovi[p["id"]]
    with open(CATALOG_JSON, "w") as f:
        json.dump(cj, f, ensure_ascii=False, indent=2)
        f.write("\n")
    print("catalog.json: aggiornato")

    # --- verifica: il foglio dice il vero e i file esistono ---

    stato, dati = api(tok, f"{foglio}/values/{urllib.parse.quote(f'{SCHEDA}!A1:J')}")
    if stato != 200:
        print(f"rilettura fallita: HTTP {stato}")
        return 1
    ko = 0
    for r in dati["values"][1:]:
        if len(r) <= ci or not r[ci].strip():
            continue
        pid = r[ci].strip()
        img = r[cimg] if len(r) > cimg else ""
        if not img or not os.path.isfile(os.path.join(DEST, img)):
            print(f"  ✗ {pid}: il foglio dice «{img}» ma il file non c'è")
            ko += 1
    print(f"verifica: {ko} prodotti con un'immagine che non esiste")
    return 1 if ko else 0


if __name__ == "__main__":
    sys.exit(main())
