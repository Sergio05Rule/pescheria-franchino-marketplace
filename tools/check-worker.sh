#!/usr/bin/env bash
# Smoke test of the Worker, run entirely on this machine.
#
# `wrangler dev` runs the real Worker in workerd — the same runtime Cloudflare
# uses — with KV and the rate limiting bindings emulated. No Cloudflare account,
# no deploy, nothing published: so the login, the brute-force limiter, the CORS
# refusal and the kill switch can all be checked BEFORE the thing is online.
#
# Three instances, because they cannot share one process:
#   logica   production limits raised out of the way, so the logic can be
#            exercised without the limiter refusing the fourth login
#   limiti   production limits exactly as deployed, for the brute-force tests
#   aperto   the rate limiting bindings REMOVED, to prove the login fails closed
#
# What it cannot check: anything needing Google Sheets or Turnstile, which need
# real credentials. Those are the post-deploy checks in DEPLOY.md step 5.
#
#   ./tools/check-worker.sh
#
# Writes a throwaway backend/worker/.dev.vars (gitignored) with a test PIN that
# is NOT the owner's, and cleans up the emulated state at the end.

set -uo pipefail

RADICE="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WORKER="$RADICE/backend/worker"
ORIGINE="https://sergio05rule.github.io"
# Eight digits with TWO LEADING ZEROS, deliberately: the real PIN has them, and
# a single `Number(pin)` anywhere on the path would silently turn "00999111"
# into 999111 and lock the owner out. Every login check below now exercises it.
PIN_TEST="00999111"

OK=0
KO=0

check() {   # check <nome> <ok|ko> [dettaglio]
  if [[ "$2" == "ok" ]]; then
    printf '  OK   %s\n' "$1"; OK=$((OK + 1))
  else
    printf '  FAIL %s%s\n' "$1" "${3:+ — $3}"; KO=$((KO + 1))
  fi
}

vero() { [[ "$1" == "$2" ]] && echo ok || echo ko; }
contiene() { case "$1" in *"$2"*) echo ok ;; *) echo ko ;; esac; }
nonContiene() { case "$1" in *"$2"*) echo ko ;; *) echo ok ;; esac; }

cd "$WORKER"

cat > .dev.vars <<EOF
# Throwaway values for the local smoke test. NOT the production ones.
# This file is gitignored; the real secrets are Worker secrets (DEPLOY.md 4).
ADMIN_PIN = "$PIN_TEST"
SESSION_SECRET = "chiave-di-prova-solo-locale-0000000000000000"
ORDERS_SHEET_ID = "foglio-finto-che-non-esiste"
EOF

# wrangler refuses to start with an empty KV id, and the real one only exists
# once the owner has a Cloudflare account. Locally the id is never used — KV is
# emulated under the BINDING name — so the tests run on copies of the config,
# and wrangler.toml stays honest about what is still missing.
sed 's/^id = ""/id = "0000solo-locale-mai-usato-da-cloudflare"/' wrangler.toml > .conf-base.toml

# "logica": the limiter must not get in the way of twelve logins in a row.
sed -e 's/limit = 5, period = 60/limit = 500, period = 60/' \
    -e 's/limit = 20, period = 60/limit = 2000, period = 60/' \
    -e 's/limit = 6, period = 60/limit = 600, period = 60/' \
    .conf-base.toml > .conf-logica.toml

# "limiti": byte for byte what gets deployed.
cp .conf-base.toml .conf-limiti.toml

# "aperto": no rate limiting bindings at all, the way a half-finished
# wrangler.toml would look.
awk '/^\[\[ratelimits\]\]/{salta=1} /^\[\[kv_namespaces\]\]/{salta=0} !salta' \
    .conf-base.toml > .conf-aperto.toml

PID=""
PORTA=""
BASE=""

spegni() {
  [[ -n "$PID" ]] && { kill "$PID" 2>/dev/null; wait "$PID" 2>/dev/null; }
  PID=""
}
pulisci() {
  spegni
  rm -f "$WORKER/.dev.vars" "$WORKER"/.conf-*.toml
  rm -rf "$WORKER/.stato-test"
}
trap pulisci EXIT

avvia() {   # avvia <nome-config> <porta>
  spegni
  PORTA="$2"
  BASE="http://127.0.0.1:$PORTA"
  # Each instance gets its own persisted state, or the KV attempt counter from
  # one would trip the lockout in the next and mask what is being measured.
  # Local is the default in wrangler 4; this binds to loopback only.
  wrangler dev -c ".conf-$1.toml" --ip 127.0.0.1 --port "$PORTA" \
    --persist-to ".stato-test/$1" >"/tmp/franchino-dev-$1.log" 2>&1 &
  PID=$!
  if ! curl -s --retry 40 --retry-delay 1 --retry-connrefused --retry-all-errors \
       -o /tmp/franchino-ping.json "$BASE/" 2>/dev/null; then
    echo "✗ wrangler dev ($1) non ha risposto su $BASE"
    tail -20 "/tmp/franchino-dev-$1.log"
    exit 1
  fi
}

post() { curl -s -X POST -H 'Content-Type: application/json' -H "Origin: $ORIGINE" -d "$1" "$BASE/"; }

rm -rf .stato-test

# ============================================================== istanza logica

avvia logica 8789
echo "── logica ($BASE)"

# --- 1. ping ---

PING="$(cat /tmp/franchino-ping.json)"
check "GET risponde il ping" "$(contiene "$PING" '"ping":"franchino"')" "$PING"
check "il ping porta lo stato delle prenotazioni" "$(contiene "$PING" '"ordiniAperti":true')" "$PING"

# --- 2. CORS, e il rifiuto lato server ---

# Header names are case-insensitive on the wire, so compare in lower case.
HEAD="$(curl -s -D - -o /dev/null -X OPTIONS -H "Origin: $ORIGINE" "$BASE/" | tr 'A-Z' 'a-z')"
check "il preflight OPTIONS risponde 204" "$(contiene "$HEAD" '204')" ""
check "e concede l'origine configurata" \
  "$(contiene "$HEAD" "access-control-allow-origin: $ORIGINE")" "$(echo "$HEAD" | grep allow-origin || echo 'nessun header')"
check "Vary: Origin c'è (la risposta dipende dall'origine)" "$(contiene "$HEAD" 'vary: origin')" ""

HEAD2="$(curl -s -D - -o /dev/null -X OPTIONS -H "Origin: https://cattivo.example" "$BASE/")"
check "un'origine estranea NON viene riflessa nell'header" \
  "$(nonContiene "$HEAD2" 'cattivo.example')" "l'header rimanda l'origine della richiesta"

# Il CORS protegge la RISPOSTA, non la scrittura: una POST da un'origine
# estranea deve essere rifiutata qui, prima di toccare il foglio.
R="$(curl -s -X POST -H 'Content-Type: application/json' -H 'Origin: https://cattivo.example' \
     -d '{"action":"adminLogin","pin":"000000"}' "$BASE/")"
check "una POST da un'origine estranea è rifiutata dal server" \
  "$(contiene "$R" 'origine non consentita')" "$R"
check "e non arriva nemmeno al confronto del PIN" "$(nonContiene "$R" 'PIN errato')" "$R"

# curl e i controlli post-deploy non mandano Origin: devono passare.
R="$(curl -s -X POST -H 'Content-Type: application/json' -d '{"action":"inventata"}' "$BASE/")"
check "una richiesta senza Origin (curl) passa" "$(contiene "$R" 'azione sconosciuta')" "$R"

# --- 3. login col PIN ---

R="$(post '{"action":"adminLogin","pin":"000000"}')"
check "PIN sbagliato: rifiutato" "$(contiene "$R" '"PIN errato"')" "$R"
check "PIN sbagliato: nessun token nella risposta" "$(nonContiene "$R" 'token')" "$R"

# Lo stesso PIN letto come numero: gli zeri iniziali spariscono. Deve essere
# rifiutato, altrimenti il PIN vale 10^6 e non 10^8 — e un PIN con gli zeri non
# entrerebbe più da nessuna parte.
R="$(post "{\"action\":\"adminLogin\",\"pin\":\"${PIN_TEST#00}\"}")"
check "il PIN senza gli zeri iniziali è un PIN diverso: rifiutato" \
  "$(contiene "$R" '"PIN errato"')" "$R"
# Come numero JSON. "00999111" non è nemmeno JSON valido (gli zeri iniziali in
# un numero non sono ammessi), quindi il massimo che un attaccante può mandare è
# il valore numerico: deve restare un PIN diverso.
R="$(post "{\"action\":\"adminLogin\",\"pin\":${PIN_TEST#00}}")"
check "il PIN mandato come numero JSON e non come stringa: rifiutato" \
  "$(contiene "$R" '"PIN errato"')" "$R"

R="$(post "{\"action\":\"adminLogin\",\"pin\":\"$PIN_TEST\"}")"
check "PIN giusto, zeri iniziali compresi: arriva il token" "$(contiene "$R" '"token"')" "$R"
TOKEN="$(printf '%s' "$R" | sed -n 's/.*"token":"\([^"]*\)".*/\1/p')"
check "il token ha la forma scadenza.firma" \
  "$(vero "$(printf '%s' "$TOKEN" | grep -cE '^[0-9]+\.[0-9a-f]{64}$')" 1)" "$TOKEN"

# Il contatore KV a finestra lunga: 8 per quarto d'ora, anche col PIN giusto.
for i in 1 2 3 4 5 6 7 8; do post '{"action":"adminLogin","pin":"000001"}' >/dev/null; done
R="$(post "{\"action\":\"adminLogin\",\"pin\":\"$PIN_TEST\"}")"
check "dopo 8 tentativi sbagliati chiude anche al PIN GIUSTO" \
  "$(contiene "$R" 'quarto d')" "$R"

# --- 4. gli endpoint admin vogliono il token ---

R="$(post '{"action":"adminToggleOrders","aperti":false}')"
check "azione admin senza token: 'sessione scaduta'" "$(contiene "$R" '"scaduta":true')" "$R"

R="$(post '{"action":"adminToggleOrders","aperti":false,"token":"9999999999.0000000000000000000000000000000000000000000000000000000000000000"}')"
check "token con firma inventata: rifiutato" "$(contiene "$R" '"scaduta":true')" "$R"

SCADUTO="1700000000.$(printf '%s' "$TOKEN" | cut -d. -f2)"
R="$(post "{\"action\":\"adminToggleOrders\",\"aperti\":false,\"token\":\"$SCADUTO\"}")"
check "token scaduto con firma buona: rifiutato" "$(contiene "$R" '"scaduta":true')" "$R"

FUTURO="4000000000.$(printf '%s' "$TOKEN" | cut -d. -f2)"
R="$(post "{\"action\":\"adminToggleOrders\",\"aperti\":false,\"token\":\"$FUTURO\"}")"
check "scadenza allungata a mano: rifiutato (la firma la copre)" "$(contiene "$R" '"scaduta":true')" "$R"

# Il dispatch legge da un object literal: "constructor" e "__proto__" esistono
# sul prototipo e un lookup nudo li fa passare per azioni valide.
for A in constructor __proto__ toString valueOf; do
  R="$(post "{\"action\":\"$A\",\"token\":\"$TOKEN\"}")"
  # ${A} con le graffe: bash 3.2 in locale C legge i byte di «»» come parte del
  # nome della variabile, e "$A»" diventa un nome inesistente.
  check "azione ${A} (eredità dal prototipo): rifiutata" "$(contiene "$R" 'azione sconosciuta')" "$R"
done

# --- 5. l'interruttore delle prenotazioni, giro completo ---
# È l'unica azione admin che non tocca Google Sheets, quindi in locale si prova
# da un capo all'altro: pannello → KV → ping che il cliente legge.

ORDINE='{"action":"order","nome":"Mario Prova","telefono":"3331234567","ritiro":"2030-01-02","articoli":[{"id":"orata","nome":"Orata","qta":1,"unita":"kg","prezzoUnitario":16.2}]}'

R="$(post "{\"action\":\"adminToggleOrders\",\"aperti\":false,\"token\":\"$TOKEN\"}")"
check "il titolare chiude le prenotazioni" "$(contiene "$R" '"ok":true')" "$R"
P="$(curl -s "$BASE/")"
check "il cliente lo vede dal ping" "$(contiene "$P" '"ordiniAperti":false')" "$P"
R="$(post "$ORDINE")"
check "a prenotazioni chiuse l'ordine è rifiutato prima di toccare i fogli" \
  "$(contiene "$R" 'prenotazioni sono chiuse')" "$R"
R="$(post "{\"action\":\"adminToggleOrders\",\"aperti\":true,\"token\":\"$TOKEN\"}")"
P="$(curl -s "$BASE/")"
check "e si riaprono" "$(contiene "$P" '"ordiniAperti":true')" "$P"

# --- 6. richieste malformate ---

R="$(post 'non sono json')"
check "corpo non JSON: messaggio pulito" "$(contiene "$R" 'richiesta non valida')" "$R"
R="$(post '[1,2,3]')"
check "corpo che è un array: rifiutato" "$(contiene "$R" 'richiesta non valida')" "$R"
R="$(post 'null')"
check "corpo «null»: rifiutato" "$(contiene "$R" 'richiesta non valida')" "$R"
R="$(post '{"action":"inventata"}')"
check "azione sconosciuta: rifiutata" "$(contiene "$R" 'azione sconosciuta')" "$R"
R="$(curl -s -X PUT -H "Origin: $ORIGINE" "$BASE/")"
check "metodo non supportato: 405" "$(contiene "$R" 'metodo non supportato')" "$R"
R="$(post '{"action":"order","esca":"ciao"}')"
check "il campo esca riceve un grazie finto" "$(contiene "$R" '"codice":"GRAZIE"')" "$R"

# Un corpo enorme non deve arrivare a JSON.parse: il budget è ~10 ms di CPU.
GRANDE="$(python3 -I -c 'print("{\"action\":\"order\",\"note\":\"" + "x"*200000 + "\"}", end="")')"
R="$(curl -s -X POST -H 'Content-Type: application/json' -H "Origin: $ORIGINE" --data-binary "$GRANDE" "$BASE/")"
check "corpo da 200 KB: rifiutato come troppo grande" "$(contiene "$R" 'troppo grande')" "$R"

# --- 7. nessuna fuga di dettagli interni ---
# Senza service account la lettura del foglio fallisce: deve uscire un errore
# generico, non uno stack né il nome del foglio.

R="$(post "$ORDINE")"
check "Sheets irraggiungibile: errore generico al cliente" "$(contiene "$R" 'errore interno')" "$R"
check "nessuno stack trace nella risposta" "$(nonContiene "$R" 'at async')" "$R"
check "nessun id di foglio nella risposta" "$(nonContiene "$R" 'foglio-finto')" "$R"
# Lo stack deve finire nel log del server: verificato in fondo, perché wrangler
# scrive il log in modo asincrono e leggerlo subito lo trova ancora vuoto.

# ============================================================== istanza limiti
# Limiti identici a quelli deployati. Qui si misura la difesa, non la logica.

avvia limiti 8790
echo
echo "── limiti di produzione ($BASE)"

# Il difetto che questa suite esiste per impedire: il contatore in KV era un
# read-modify-write su letture in cache 60 s, quindi N login PARALLELI leggevano
# tutti 0, passavano tutti il controllo e avanzavano il contatore di 1 in tutto.
# Un ciclo sequenziale non lo vede: va sparato in parallelo.
RISPOSTE="$(for i in $(seq 1 30); do
  curl -s -X POST -H 'Content-Type: application/json' -H "Origin: $ORIGINE" \
       -d "{\"action\":\"adminLogin\",\"pin\":\"00000$i\"}" "$BASE/" &
done; wait)"
PASSATI="$(printf '%s' "$RISPOSTE" | grep -o 'PIN errato' | wc -l | tr -d ' ')"
RIFIUTATI="$(printf '%s' "$RISPOSTE" | grep -o 'Troppi tentativi' | wc -l | tr -d ' ')"
check "30 login IN PARALLELO: al massimo 5 arrivano al confronto del PIN" \
  "$(vero "$([[ $PASSATI -le 5 ]] && echo si || echo no)" si)" \
  "ne sono passati $PASSATI (il limite per IP è 5/minuto)"
check "e gli altri ~25 sono stati rifiutati dal limitatore" \
  "$(vero "$([[ $RIFIUTATI -ge 25 ]] && echo si || echo no)" si)" \
  "rifiutati $RIFIUTATI su 30"

# L'endpoint ordini: ogni chiamata legge tutto il foglio ordini PRIMA del gate
# anti-bot, quindi senza limite per IP uno sconosciuto con curl brucia la quota
# Google del negozio.
ORD="$(for i in $(seq 1 12); do
  curl -s -o /dev/null -w '%{http_code}\n' -X POST -H 'Content-Type: application/json' \
       -H "Origin: $ORIGINE" -d "$ORDINE" "$BASE/" &
done; wait)"
N429="$(printf '%s\n' "$ORD" | grep -c '^429$')"
check "12 ordini di fila da un solo IP: i sovrannumero prendono 429" \
  "$(vero "$([[ $N429 -ge 5 ]] && echo si || echo no)" si)" \
  "429 ricevuti: $N429 su 12 (il limite è 6/minuto)"

# ============================================================== istanza aperto
# Senza i limitatori il login deve CHIUDERE, non servirne uno illimitato.

avvia aperto 8792
echo
echo "── senza limitatori ($BASE)"

R="$(post "{\"action\":\"adminLogin\",\"pin\":\"$PIN_TEST\"}")"
check "senza i binding di rate limiting il login è rifiutato (fail closed)" \
  "$(contiene "$R" 'non è configurato')" "$R"
check "e nemmeno il PIN giusto ottiene un token" "$(nonContiene "$R" '"token"')" "$R"
check "il motivo finisce nel log, non nella risposta" \
  "$(contiene "$(cat /tmp/franchino-dev-aperto.log)" 'limitatori del PIN non configurati')" "non loggato"

# --- quello che è stato loggato dalle istanze precedenti ---
# Controllato qui in fondo: wrangler scrive il log in modo asincrono, e la
# riscontro subito dopo la richiesta lo trovava ancora vuoto.
LOG_LOGICA="$(cat /tmp/franchino-dev-logica.log)"
check "l'errore di Sheets ha lasciato uno stack nel log del server" \
  "$(contiene "$LOG_LOGICA" 'errore non gestito')" "non loggato"
check "e l'origine rifiutata è tracciata" \
  "$(contiene "$LOG_LOGICA" 'origine rifiutata')" "non loggata"

# --- esito ---

echo
echo "TOTALE: $((OK + KO)) controlli, $KO falliti"
if [[ $KO -ne 0 ]]; then
  echo
  echo "--- ultime righe del log ---"
  tail -25 "/tmp/franchino-dev-logica.log"
fi
exit $(( KO > 0 ? 1 : 0 ))
