#!/usr/bin/env bash
# Prova DAL VIVO le scritture del pannello titolare, contro il Worker
# deployato e i fogli Google veri.
#
# Perché serve nonostante 104 controlli in Chrome e 139 unitari: quelli provano
# la logica, e il gemello demo è dimostrato equivalente dal banco di parità. Ma
# nessuno dei due vede il giro completo — pannello, Worker, service account,
# cella giusta del foglio giusto. Il permesso di scrittura sul Catalogo è
# proprio l'errore di configurazione più facile da fare, e il sito continua a
# funzionare benissimo mentre il titolare non riesce a cambiare un prezzo.
#
# OGNI PROVA RIPRISTINA LO STATO DI PARTENZA. Alla fine confronta la riga di
# prova con l'istantanea presa all'inizio, colonna per colonna, e fallisce se
# qualcosa è rimasto diverso.
#
#   ./tools/check-admin-prod.sh https://franchino-api.<sottodominio>.workers.dev
#
# Il prodotto di prova si chiama zz-prova e viene cancellato. L'ordine al banco
# viene archiviato e poi la riga viene rimossa dal foglio.

set -uo pipefail

RADICE="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SEGRETI="${FRANCHINO_SECRETS:-$HOME/.claude/pescheria-franchino.secrets.env}"
API="${1:-https://franchino-api.banco-del-pesce.workers.dev}"
PROVA_ID="zz-prova"
# Un prodotto che esiste di sicuro e su cui misuriamo le scritture a cella
# singola. Cambiare qui se un giorno sparisce dal catalogo.
BERSAGLIO="${BERSAGLIO:-orata}"

OK=0
KO=0
check() {
  if [[ "$2" == "ok" ]]; then printf '  OK   %s\n' "$1"; OK=$((OK + 1))
  else printf '  FAIL %s%s\n' "$1" "${3:+ — $3}"; KO=$((KO + 1)); fi
}
si() { [[ "$1" == "$2" ]] && echo ok || echo ko; }
# Non un `case` in linea: dentro $( ) la parentesi che chiude il pattern di un
# case termina la sostituzione di comando in bash 3.2 (macOS), e il controllo
# fallisce mentre il codice sotto esame funziona benissimo.
contiene() { case "$1" in *"$2"*) echo ok ;; *) echo ko ;; esac; }

PIN="$(grep -E '^ADMIN_PIN=' "$SEGRETI" | cut -d= -f2- | tr -d '"')"
[[ -z "$PIN" ]] && { echo "ADMIN_PIN non trovato in $SEGRETI" >&2; exit 1; }

post() { curl -s -X POST "$API" --data-binary "$1"; }

TOKEN="$(post "{\"action\":\"adminLogin\",\"pin\":\"$PIN\"}" | sed -n 's/.*"token":"\([^"]*\)".*/\1/p')"
[[ -z "$TOKEN" ]] && { echo "login rifiutato: niente token" >&2; exit 1; }
echo "Worker: $API"
echo

catalogo() { post "{\"action\":\"adminCatalog\",\"token\":\"$TOKEN\"}"; }

# Un campo di un prodotto, come lo legge il pannello.
campo() {
  catalogo | python3 -I -c "
import json, sys
d = json.load(sys.stdin)
for p in d.get('products', []):
    if p.get('id') == '$1':
        print(p.get('$2', ''))
        break
else:
    print('ASSENTE')"
}

# La riga intera, per il confronto finale.
istantanea() {
  catalogo | python3 -I -c "
import json, sys
d = json.load(sys.stdin)
for p in d.get('products', []):
    if p.get('id') == '$1':
        print(json.dumps({k: v for k, v in p.items() if k != 'riga'}, sort_keys=True))
        break
else:
    print('{}')"
}

PRIMA="$(istantanea "$BERSAGLIO")"
if [[ "$PRIMA" == "{}" ]]; then
  echo "prodotto «${BERSAGLIO}» non trovato nel catalogo" >&2; exit 1
fi
PREZZO_PRIMA="$(campo "$BERSAGLIO" prezzo)"
DISP_PRIMA="$(campo "$BERSAGLIO" disponibile)"
echo "istantanea di «${BERSAGLIO}»: prezzo=$PREZZO_PRIMA disponibile=$DISP_PRIMA"
echo

# ---------------------------------------------- prezzo, colonna G

echo "── prezzo (colonna G)"
post "{\"action\":\"adminSetPrice\",\"token\":\"$TOKEN\",\"id\":\"$BERSAGLIO\",\"prezzo\":\"99,99\"}" >/dev/null
check "il prezzo cambia sul foglio vero" "$(si "$(campo "$BERSAGLIO" prezzo)" '99.99')" \
  "ora $(campo "$BERSAGLIO" prezzo)"
check "e le altre nove colonne non si muovono" \
  "$(si "$(istantanea "$BERSAGLIO" | python3 -I -c '
import json, sys
d = json.loads(sys.stdin.read())
d.pop("prezzo", None)
print(json.dumps(d, sort_keys=True))')" "$(printf '%s' "$PRIMA" | python3 -I -c '
import json, sys
d = json.loads(sys.stdin.read())
d.pop("prezzo", None)
print(json.dumps(d, sort_keys=True))')")"

R="$(post "{\"action\":\"adminSetPrice\",\"token\":\"$TOKEN\",\"id\":\"$BERSAGLIO\",\"prezzo\":\"dieci euro\"}")"
check "un prezzo non numerico viene rifiutato" "$(contiene "$R" numero)" "$R"
check "e il foglio resta a 99,99" "$(si "$(campo "$BERSAGLIO" prezzo)" '99.99')"

post "{\"action\":\"adminSetPrice\",\"token\":\"$TOKEN\",\"id\":\"$BERSAGLIO\",\"prezzo\":\"$PREZZO_PRIMA\"}" >/dev/null
check "prezzo ripristinato a $PREZZO_PRIMA" "$(si "$(campo "$BERSAGLIO" prezzo)" "$PREZZO_PRIMA")" \
  "ora $(campo "$BERSAGLIO" prezzo)"

# ---------------------------------------------- disponibilità, colonna H

echo "── disponibilità (colonna H)"
post "{\"action\":\"adminSetAvailability\",\"token\":\"$TOKEN\",\"id\":\"$BERSAGLIO\",\"disponibile\":false}" >/dev/null
DOPO="$(campo "$BERSAGLIO" disponibile)"
check "«esaurisci» scrive sul foglio" "$(si "$([[ "$DOPO" != "$DISP_PRIMA" ]] && echo si || echo no)" si)" \
  "era $DISP_PRIMA, resta $DOPO"
check "e il prezzo non viene trascinato indietro" "$(si "$(campo "$BERSAGLIO" prezzo)" "$PREZZO_PRIMA")" \
  "ora $(campo "$BERSAGLIO" prezzo)"
post "{\"action\":\"adminSetAvailability\",\"token\":\"$TOKEN\",\"id\":\"$BERSAGLIO\",\"disponibile\":true}" >/dev/null
check "disponibilità ripristinata a $DISP_PRIMA" "$(si "$(campo "$BERSAGLIO" disponibile)" "$DISP_PRIMA")" \
  "ora $(campo "$BERSAGLIO" disponibile)"

# ---------------------------------------------- prodotto nuovo

echo "── aggiunta, modifica ed eliminazione di un prodotto"
NUOVO="{\"id\":\"$PROVA_ID\",\"nome\":\"Prova Temporanea\",\"categoria\":\"pesce\",\"unita\":\"kg\",\"passo\":\"0.5\",\"minimo\":\"0.5\",\"prezzo\":\"1\",\"disponibile\":\"SI\",\"preparazioni\":\"intero\",\"immagine\":\"\"}"
R="$(post "{\"action\":\"adminUpsertProduct\",\"token\":\"$TOKEN\",\"product\":$NUOVO}")"
check "aggiunge un prodotto nuovo" "$(si "$(campo "$PROVA_ID" nome)" 'Prova Temporanea')" "$R"

MOD="{\"id\":\"$PROVA_ID\",\"nome\":\"Prova Modificata\",\"categoria\":\"pesce\",\"unita\":\"pz\",\"passo\":\"1\",\"minimo\":\"1\",\"prezzo\":\"2\",\"disponibile\":\"SI\",\"preparazioni\":\"\",\"immagine\":\"\"}"
R="$(post "{\"action\":\"adminUpsertProduct\",\"token\":\"$TOKEN\",\"product\":$MOD}")"
check "lo modifica senza crearne un secondo" "$(si "$(campo "$PROVA_ID" nome)" 'Prova Modificata')" "$R"
check "e l'unità è cambiata a pz" "$(si "$(campo "$PROVA_ID" unita)" 'pz')"

R="$(post "{\"action\":\"adminDeleteProduct\",\"token\":\"$TOKEN\",\"id\":\"$PROVA_ID\"}")"
check "lo elimina" "$(si "$(campo "$PROVA_ID" nome)" 'ASSENTE')" "$R"

# ---------------------------------------------- ordine al banco

echo "── ordine al banco e idempotenza"
GIORNO="$(python3 -I -c "
import datetime
# Il primo giorno di apertura utile: Grassano lun/mer/ven, Grottole mar/gio.
g = datetime.date.today()
for i in range(1, 8):
    d = g + datetime.timedelta(days=i)
    if d.isoweekday() in (1, 2, 3, 4, 5):
        print(d.isoformat()); break")"
CID="prova-banco-$$"
CORPO="{\"action\":\"adminAddOrder\",\"token\":\"$TOKEN\",\"nome\":\"Prova Banco\",\"telefono\":\"3330000000\",\"ritiro\":\"$GIORNO\",\"note\":\"prova automatica\",\"clientOrderId\":\"$CID\",\"articoli\":[{\"id\":\"$BERSAGLIO\",\"nome\":\"Prova\",\"qta\":1,\"unita\":\"kg\",\"prezzoUnitario\":10}]}"
R="$(post "$CORPO")"
CODICE="$(printf '%s' "$R" | sed -n 's/.*"codice":"\([^"]*\)".*/\1/p')"
check "registra un ordine al banco per il $GIORNO" "$(si "$([[ -n "$CODICE" ]] && echo si || echo no)" si)" "$R"

R2="$(post "$CORPO")"
CODICE2="$(printf '%s' "$R2" | sed -n 's/.*"codice":"\([^"]*\)".*/\1/p')"
check "doppio invio: stesso codice, nessun duplicato" \
  "$(si "$([[ "$CODICE2" == "$CODICE" ]] && echo si || echo no)" si)" "primo $CODICE, secondo $CODICE2"
check "e il secondo invio è dichiarato ripetuto" \
  "$(contiene "$R2" ripetuto)" "$R2"

R="$(post "{\"action\":\"adminOrders\",\"token\":\"$TOKEN\",\"date\":\"$GIORNO\"}")"
check "l'ordine compare fra quelli del giorno" \
  "$(contiene "$R" "$CODICE")"

R="$(post "{\"action\":\"adminArchive\",\"token\":\"$TOKEN\",\"codice\":\"$CODICE\",\"archiviato\":true}")"
check "lo archivia" "$(contiene "$R" '"ok":true')" "$R"

# ---------------------------------------------- interruttore

echo "── interruttore delle prenotazioni"
post "{\"action\":\"adminToggleOrders\",\"token\":\"$TOKEN\",\"aperti\":false}" >/dev/null
check "chiude le prenotazioni (lo legge il ping del cliente)" \
  "$(contiene "$(curl -s "$API")" '"ordiniAperti":false')"
post "{\"action\":\"adminToggleOrders\",\"token\":\"$TOKEN\",\"aperti\":true}" >/dev/null
check "le riapre" \
  "$(contiene "$(curl -s "$API")" '"ordiniAperti":true')"

# ---------------------------------------------- pulizia e confronto finale

echo "── ripristino"
python3 -I "$RADICE/tools/cancella-ordine.py" "$CODICE" && \
  check "riga dell'ordine di prova rimossa dal foglio" ok || \
  check "riga dell'ordine di prova rimossa dal foglio" ko "cancella a mano il codice $CODICE"

DOPO_TUTTO="$(istantanea "$BERSAGLIO")"
check "«${BERSAGLIO}» è identico all'istantanea iniziale" "$(si "$DOPO_TUTTO" "$PRIMA")" \
  "prima: $PRIMA / dopo: $DOPO_TUTTO"
check "nessun residuo zz-prova nel catalogo" "$(si "$(campo "$PROVA_ID" nome)" 'ASSENTE')"

echo
echo "TOTALE: $((OK + KO)) controlli in produzione, $KO falliti"
exit $(( KO > 0 ? 1 : 0 ))
