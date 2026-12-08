#!/usr/bin/env bash
# Cerca nel repo ogni valore segreto del progetto. Da lanciare PRIMA di ogni
# commit e prima di ogni push.
#
# Perché esiste: l'08/12/2026 il PIN del titolare è finito in un commento di
# web/admin.html — il file che viene pubblicato — mentre scrivevo una nota su
# come il PIN va trattato come stringa. Era un esempio, scritto con il valore
# vero sotto gli occhi. Il `.gitignore` non può proteggere da questo: il file
# era già tracciato, ed è giusto che lo sia.
#
# Guarda in due posti, perché cancellare la riga non basta:
#   - il working tree, dove il valore si può ancora togliere
#   - TUTTA la history di git, dove non si può più
#
# Non stampa mai un valore: solo quale segreto, in quale file, a quale riga.
#
#   ./tools/check-segreti.sh

set -uo pipefail

RADICE="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SEGRETI="${FRANCHINO_SECRETS:-$HOME/.claude/pescheria-franchino.secrets.env}"

cd "$RADICE"

if [[ ! -f "$SEGRETI" ]]; then
  echo "✗ File dei segreti non trovato: $SEGRETI" >&2
  exit 1
fi

# Valori troppo corti darebbero falsi positivi su qualunque cosa: un
# TELEGRAM_CHAT_ID di 11 cifre va benissimo, una soglia di 8 taglia solo il
# rumore. Il PIN è a 8 cifre proprio per questo limite.
MIN=8

TROVATI=0
CONTROLLATI=0

cerca() {   # cerca <etichetta> <valore>
  local nome="$1" valore="$2"
  [[ -z "$valore" || ${#valore} -lt $MIN ]] && return 0
  CONTROLLATI=$((CONTROLLATI + 1))

  # Working tree. --exclude-dir=.git: la history la guarda il blocco dopo, e
  # grep sugli oggetti compressi non troverebbe niente comunque.
  local colpi
  colpi="$(grep -rI -n -F -- "$valore" \
            --exclude-dir=.git --exclude-dir=node_modules . 2>/dev/null \
          | cut -d: -f1,2)"
  if [[ -n "$colpi" ]]; then
    echo "  ✗ $nome — nel working tree:"
    printf '      %s\n' $colpi
    TROVATI=$((TROVATI + 1))
  fi

  # History. -S cerca le modifiche che aggiungono o togliono quella stringa.
  local commit
  commit="$(git log --all --format='%h %ad %s' --date=short -S"$valore" 2>/dev/null | head -5)"
  if [[ -n "$commit" ]]; then
    echo "  ✗✗ $nome — NELLA HISTORY DI GIT:"
    printf '      %s\n' "$commit"
    echo "      Cancellarlo dal file non basta: va riscritta la history"
    echo "      (git filter-repo) e, se è già stato pushato, va cambiato il valore."
    TROVATI=$((TROVATI + 1))
  fi
}

# Ogni VARIABILE=valore del file dei segreti.
while IFS= read -r riga; do
  [[ "$riga" =~ ^[[:space:]]*# ]] && continue
  [[ "$riga" =~ ^[A-Za-z_][A-Za-z0-9_]*= ]] || continue
  nome="${riga%%=*}"
  valore="${riga#*=}"
  valore="${valore%\"}"; valore="${valore#\"}"
  valore="${valore%\'}"; valore="${valore#\'}"
  case "$nome" in
    # Un percorso, non un segreto: il contenuto lo apre il blocco dopo.
    # Cercare il percorso darebbe un falso positivo su DEPLOY.md.
    GOOGLE_SA_JSON) continue ;;
    # PUBBLICI PER COSTRUZIONE, e deve restare così: stanno nel repo di
    # proposito e trovarli lì non è una fuga.
    #  - CATALOG_SHEET_ID: il browser del cliente legge il catalogo con questo
    #    id via gviz, quindi è nel sorgente di ogni visita. Serve che
    #    config.js e wrangler.toml abbiano lo STESSO valore, o il titolare
    #    modificherebbe un foglio diverso da quello che i clienti leggono.
    #  - TURNSTILE_SITE_KEY: è la metà pubblica del widget, va nell'HTML.
    #    La metà da proteggere è TURNSTILE_SECRET, che resta in questa lista.
    #  - APPS_SCRIPT_EXEC_URL: residuo della versione Apps Script, non più usato.
    CATALOG_SHEET_ID|TURNSTILE_SITE_KEY|APPS_SCRIPT_EXEC_URL) continue ;;
  esac
  cerca "$nome" "$valore"
done < "$SEGRETI"

# La chiave del service account: non sta nel file dei segreti ma in un JSON a
# parte. Si cercano pezzi del PEM, non la chiave intera, perché nel repo
# potrebbe essere stata incollata con newline diverse.
JSON="$(grep -E '^GOOGLE_SA_JSON=' "$SEGRETI" | cut -d= -f2- | tr -d '"'"'"' ')"
JSON="${JSON/#\~/$HOME}"
if [[ -n "$JSON" && -f "$JSON" ]]; then
  while IFS= read -r pezzo; do
    cerca "GOOGLE_SA_PRIVATE_KEY" "$pezzo"
  done < <(python3 -I -c '
import json, sys
k = json.load(open(sys.argv[1]))["private_key"].replace("\n", "")
# tre finestre lontane fra loro: una sola potrebbe cadere su un a capo
for i in (60, 400, 900):
    if len(k) > i + 60:
        print(k[i:i + 60])
' "$JSON")
  cerca "GOOGLE_SA_EMAIL" "$(python3 -I -c 'import json,sys; print(json.load(open(sys.argv[1]))["client_email"])' "$JSON")"
fi

echo
if [[ $TROVATI -eq 0 ]]; then
  echo "✓ $CONTROLLATI valori cercati, nessuno compare nel repo né nella history."
  exit 0
fi
echo "✗ $TROVATI segreti trovati nel repo. NON committare."
exit 1
