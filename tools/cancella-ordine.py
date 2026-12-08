#!/usr/bin/env python3
"""Cancella dal foglio Ordini la riga di un ordine, dato il codice.

Esiste per le righe di PROVA. Il Worker non ha un'azione per cancellare un
ordine, e di proposito: il titolare archivia, non elimina, perché un ordine
sparito senza traccia è indistinguibile da un ordine mai arrivato, e al banco
la discussione la vince chi ha la riga. La cancellazione vera la fa solo la
pulizia notturna, dopo 30 giorni.

Quindi questo script non va usato per gli ordini dei clienti: serve a
`tools/check-admin-prod.sh` per non lasciare sporcizia nei dati veri dopo una
prova in produzione.

    python3 -I tools/cancella-ordine.py <CODICE>

Esce 0 se la riga è stata cancellata, 1 altrimenti. Non stampa mai dati del
cliente: solo il codice e il numero di riga.
"""

import base64
import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

TOKEN_URL = "https://oauth2.googleapis.com/token"
SHEETS = "https://sheets.googleapis.com/v4/spreadsheets"
SCOPE = "https://www.googleapis.com/auth/spreadsheets"
SCHEDA = "Ordini"


def segreto(nome):
    p = os.path.expanduser(
        os.environ.get("FRANCHINO_SECRETS",
                       "~/.claude/pescheria-franchino.secrets.env"))
    m = re.search(rf"(?m)^{nome}=(.*)$", open(p).read())
    return m.group(1).strip().strip("\"'") if m else ""


def b64(raw):
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode()


def token():
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import padding

    sa = json.load(open(os.path.expanduser(segreto("GOOGLE_SA_JSON"))))
    chiave = serialization.load_pem_private_key(sa["private_key"].encode(),
                                                password=None)
    adesso = int(time.time())
    testata = b64(json.dumps({"alg": "RS256", "typ": "JWT"}).encode())
    corpo = b64(json.dumps({"iss": sa["client_email"], "scope": SCOPE,
                            "aud": TOKEN_URL, "iat": adesso,
                            "exp": adesso + 3600}).encode())
    firma = b64(chiave.sign(f"{testata}.{corpo}".encode(),
                            padding.PKCS1v15(), hashes.SHA256()))
    dati = urllib.parse.urlencode({
        "grant_type": "urn:ietf:params:oauth:grant-type:jwt-bearer",
        "assertion": f"{testata}.{corpo}.{firma}",
    }).encode()
    with urllib.request.urlopen(urllib.request.Request(TOKEN_URL, data=dati)) as r:
        return json.load(r)["access_token"]


def api(tok, percorso, metodo="GET", corpo=None):
    req = urllib.request.Request(
        f"{SHEETS}/{percorso}", method=metodo,
        data=json.dumps(corpo).encode() if corpo is not None else None,
        headers={"Authorization": f"Bearer {tok}",
                 "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req) as r:
            return r.status, json.load(r)
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode()[:200]


def main():
    if len(sys.argv) < 2:
        sys.exit(f"uso: python3 -I {sys.argv[0]} <CODICE>")
    codice = sys.argv[1].strip().upper()
    foglio = segreto("ORDERS_SHEET_ID")
    if not foglio:
        sys.exit("ORDERS_SHEET_ID non trovato nel file dei segreti")

    tok = token()
    stato, dati = api(tok, f"{foglio}/values/{urllib.parse.quote(f'{SCHEDA}!A1:L')}")
    if stato != 200:
        sys.exit(f"lettura del foglio fallita: HTTP {stato}")
    righe = dati.get("values", [])[1:]

    # Il codice sta in colonna B. Si raccolgono tutte le corrispondenze: se ce
    # ne fossero due, cancellarne una a caso sarebbe peggio che fermarsi.
    bersagli = [i for i, r in enumerate(righe, start=2)
                if len(r) > 1 and str(r[1]).strip().upper() == codice]
    if not bersagli:
        print(f"codice {codice}: nessuna riga da cancellare")
        return 1
    if len(bersagli) > 1:
        print(f"codice {codice} presente su {len(bersagli)} righe "
              f"({bersagli}): non cancello niente, controlla a mano")
        return 1

    stato, meta = api(tok, f"{foglio}?fields=sheets.properties")
    if stato != 200:
        sys.exit(f"lettura delle schede fallita: HTTP {stato}")
    gid = next((s["properties"]["sheetId"] for s in meta.get("sheets", [])
                if s["properties"]["title"] == SCHEDA), None)
    if gid is None:
        sys.exit(f'scheda "{SCHEDA}" non trovata')

    riga = bersagli[0]
    stato, _ = api(tok, f"{foglio}:batchUpdate", "POST", {"requests": [
        {"deleteDimension": {"range": {
            "sheetId": gid, "dimension": "ROWS",
            "startIndex": riga - 1, "endIndex": riga}}}]})
    if stato != 200:
        print(f"cancellazione fallita: HTTP {stato}")
        return 1
    print(f"codice {codice}: riga {riga} cancellata")
    return 0


if __name__ == "__main__":
    sys.exit(main())
