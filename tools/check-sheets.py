#!/usr/bin/env python3
"""Verifica l'accesso del service account ai due fogli, PRIMA del deploy.

Perché serve. Il `curl` di verifica in DEPLOY.md risponde dal ramo GET del
Worker, che non apre nessun foglio: torna `ok:true` anche con gli id sbagliati,
la chiave incollata male o il Catalogo condiviso in sola lettura. E `npm test`
prova i validatori, non Google. Senza questo script il primo segnale che
qualcosa non va arriva dal titolare che cambia un prezzo e vede «Sheets 403».

Fa esattamente quello che farà il Worker: firma un JWT con la chiave RSA del
service account, lo scambia per un access token, e poi legge e scrive.

    python3 -I tools/check-sheets.py ~/Downloads/<chiave>.json

La prova di SCRITTURA usa una cella fuori dall'area dei dati (AZ1000) e la
cancella subito: serve a far rispondere il permesso, non a toccare il catalogo.

Non stampa mai la chiave privata né l'id del foglio Ordini.
"""

import json
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import base64
import os
import re

TOKEN_URL = "https://oauth2.googleapis.com/token"
SHEETS = "https://sheets.googleapis.com/v4/spreadsheets"
SCOPE = "https://www.googleapis.com/auth/spreadsheets"

ok_tot = 0
ko_tot = 0


def check(nome, condizione, dettaglio=""):
    global ok_tot, ko_tot
    if condizione:
        ok_tot += 1
        print(f"  OK   {nome}")
    else:
        ko_tot += 1
        print(f"  FAIL {nome}" + (f" — {dettaglio}" if dettaglio else ""))


def b64url(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode()


def access_token(email: str, pem: str) -> str:
    """Lo stesso scambio che fa src/sheets.js: JWT firmato RS256 -> token."""
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import padding

    chiave = serialization.load_pem_private_key(pem.encode(), password=None)
    adesso = int(time.time())
    testata = b64url(json.dumps({"alg": "RS256", "typ": "JWT"}).encode())
    corpo = b64url(json.dumps({
        "iss": email, "scope": SCOPE, "aud": TOKEN_URL,
        "iat": adesso, "exp": adesso + 3600,
    }).encode())
    da_firmare = f"{testata}.{corpo}".encode()
    firma = chiave.sign(da_firmare, padding.PKCS1v15(), hashes.SHA256())
    jwt = f"{testata}.{corpo}.{b64url(firma)}"

    dati = urllib.parse.urlencode({
        "grant_type": "urn:ietf:params:oauth:grant-type:jwt-bearer",
        "assertion": jwt,
    }).encode()
    with urllib.request.urlopen(urllib.request.Request(TOKEN_URL, data=dati)) as r:
        return json.load(r)["access_token"]


def api(token: str, percorso: str, metodo="GET", corpo=None):
    """Ritorna (stato, dati|testo). Non solleva sugli errori HTTP: il codice
    di stato È il risultato che ci interessa (403 = condivisione sbagliata)."""
    req = urllib.request.Request(
        f"{SHEETS}/{percorso}",
        method=metodo,
        data=json.dumps(corpo).encode() if corpo is not None else None,
        headers={"Authorization": f"Bearer {token}",
                 "Content-Type": "application/json"},
    )
    try:
        with urllib.request.urlopen(req) as r:
            return r.status, json.load(r)
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode()[:300]


def leggi_segreto(nome: str) -> str:
    p = os.path.expanduser("~/.claude/pescheria-franchino.secrets.env")
    m = re.search(rf"(?m)^{nome}=(.*)$", open(p).read())
    return m.group(1).strip().strip("\"'") if m else ""


def main():
    if len(sys.argv) < 2:
        sys.exit(f"uso: python3 -I {sys.argv[0]} <chiave-service-account.json>")

    with open(sys.argv[1]) as f:
        sa = json.load(f)
    email = sa["client_email"]

    radice = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    cfg = open(os.path.join(radice, "web/assets/js/config.js")).read()
    id_catalogo = re.search(r"catalogSheetId: '([^']+)'", cfg).group(1)
    id_ordini = leggi_segreto("ORDERS_SHEET_ID")
    if not id_ordini:
        sys.exit("ORDERS_SHEET_ID non trovato nel file dei segreti")

    print(f"Service account: {email}")
    print(f"Progetto: {sa.get('project_id')}\n")

    try:
        token = access_token(email, sa["private_key"])
        check("la chiave RSA firma e Google restituisce un token", True)
    except urllib.error.HTTPError as e:
        check("la chiave RSA firma e Google restituisce un token", False,
              f"HTTP {e.code}: {e.read().decode()[:200]}")
        print("\nSe è 400 «invalid_grant», l'API Sheets non è abilitata sul progetto\n"
              "oppure l'orologio della macchina è sfasato.")
        return 1

    # --- Catalogo: lettura, cioè quello che fa il pannello all'apertura ---
    stato, dati = api(token, f"{id_catalogo}/values/{urllib.parse.quote('Catalogo!A1:J')}")
    check("legge il foglio Catalogo", stato == 200, f"HTTP {stato}: {dati}")
    if stato == 200:
        righe = dati.get("values", [])
        check("il Catalogo ha un'intestazione e dei prodotti", len(righe) > 1,
              f"{len(righe)} righe")
        if righe:
            print(f"       intestazione: {','.join(righe[0])}")
            print(f"       {len(righe) - 1} prodotti")

    # --- Catalogo: SCRITTURA. È il permesso che si sbaglia più spesso. ---
    # Z1000 e non AZ1000: un foglio nuovo ha 26 colonne e 1000 righe, e un
    # riferimento fuori griglia torna 400 — che somiglia a un problema di
    # permessi e non lo è.
    cella = urllib.parse.quote("Catalogo!Z1000")
    stato, dati = api(token, f"{id_catalogo}/values/{cella}?valueInputOption=RAW",
                      "PUT", {"values": [["prova"]]})
    scrive = stato == 200
    check("SCRIVE sul foglio Catalogo (serve «Editor», non «Visualizzatore»)",
          scrive, f"HTTP {stato}: {dati}")
    if scrive:
        stato_pulizia, _ = api(token, f"{id_catalogo}/values/{cella}:clear", "POST", {})
        check("e la cella di prova è stata ripulita", stato_pulizia == 200,
              f"HTTP {stato_pulizia}")
    elif stato == 403:
        print("       → Drive: apri il foglio Catalogo, Condividi, cerca la e-mail")
        print(f"         {email} e portala da «Visualizzatore» a «Editor».")

    # --- Ordini: lettura e scrittura ---
    stato, dati = api(token, f"{id_ordini}/values/{urllib.parse.quote('Ordini!A1:L1')}")
    check("legge il foglio Ordini", stato == 200, f"HTTP {stato}: {dati}")
    if stato == 200 and dati.get("values"):
        print(f"       intestazione: {','.join(dati['values'][0])}")

    # Una riga in append e poi via: è l'unico modo di provare il permesso di
    # scrittura sugli ordini, ed è la scrittura da cui dipende tutto il sito.
    stato, dati = api(
        token,
        f"{id_ordini}/values/{urllib.parse.quote('Ordini!A1')}:append"
        "?valueInputOption=RAW&insertDataOption=INSERT_ROWS",
        "POST",
        {"values": [["PROVA-CHECK-SHEETS"] + [""] * 11]},
    )
    scrive_ordini = stato == 200
    check("SCRIVE sul foglio Ordini", scrive_ordini, f"HTTP {stato}: {dati}")
    if scrive_ordini:
        # Ritrova la riga appena aggiunta e la cancella: una riga di prova
        # lasciata lì finirebbe nel pannello del titolare.
        intervallo = dati.get("updates", {}).get("updatedRange", "")
        n = re.search(r"!A(\d+)", intervallo)
        gid = None
        stato_meta, meta = api(token, f"{id_ordini}?fields=sheets.properties")
        if stato_meta == 200:
            for s in meta.get("sheets", []):
                if s["properties"]["title"] == "Ordini":
                    gid = s["properties"]["sheetId"]
        if n and gid is not None:
            riga = int(n.group(1))
            stato_del, _ = api(token, f"{id_ordini}:batchUpdate", "POST", {
                "requests": [{"deleteDimension": {"range": {
                    "sheetId": gid, "dimension": "ROWS",
                    "startIndex": riga - 1, "endIndex": riga}}}],
            })
            check("e la riga di prova è stata cancellata", stato_del == 200,
                  f"HTTP {stato_del} — CANCELLA A MANO la riga {riga}")
        else:
            check("e la riga di prova è stata cancellata", False,
                  f"riga non ritrovata, cancellala a mano: {intervallo}")

    print(f"\nTOTALE: {ok_tot + ko_tot} controlli, {ko_tot} falliti")
    return 1 if ko_tot else 0


if __name__ == "__main__":
    sys.exit(main())
