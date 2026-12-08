#!/usr/bin/env bash
# Pushes the Worker secrets from the local secrets file to Cloudflare.
#
# Why a script instead of eight `wrangler secret put` by hand:
#  - the values never appear on screen, in the shell history, or in an argv
#    another process could read: each one goes to wrangler over a pipe
#  - typing a 1700-character RSA key by hand is where the deploy goes wrong,
#    and the error you get back ("token Google rifiutato: 400") does not say so
#  - it says which secrets are still missing, and which DEPLOY.md step gets them
#
# The secrets file lives OUTSIDE the repo (this repo is public). Default path:
#   ~/.claude/pescheria-franchino.secrets.env      (mode 600)
#
# Usage:
#   tools/push-secrets.sh --dry-run        what is present, touches nothing
#   tools/push-secrets.sh                  pushes every non-empty secret
#   tools/push-secrets.sh --only ADMIN_PIN pushes one
#
# Run it AFTER the first `wrangler deploy`: Cloudflare refuses to edit the
# secrets of a Worker that was never deployed.

set -euo pipefail

RADICE="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WORKER="$RADICE/backend/worker"
SEGRETI="${FRANCHINO_SECRETS:-$HOME/.claude/pescheria-franchino.secrets.env}"

PROVA=no
SOLO=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --dry-run|-n) PROVA=si; shift ;;
    --only) SOLO="${2:-}"; shift 2 ;;
    # Print the comment header and stop at the first line of code, so the help
    # text cannot drift out of sync with a hard-coded line range.
    -h|--help) awk 'NR>1 && !/^#/{exit} NR>1{sub(/^# ?/, ""); print}' "${BASH_SOURCE[0]}"; exit 0 ;;
    *) echo "argomento sconosciuto: $1" >&2; exit 2 ;;
  esac
done

# --- the secrets file ---------------------------------------------------------

if [[ ! -f "$SEGRETI" ]]; then
  echo "✗ File dei segreti non trovato: $SEGRETI" >&2
  echo "  Creane uno con le chiavi elencate in backend/DEPLOY.md, poi chmod 600." >&2
  exit 1
fi

# Sourcing a file executes it, so refuse one that anyone else can write.
MODO="$(stat -f '%Lp' "$SEGRETI" 2>/dev/null || stat -c '%a' "$SEGRETI")"
if [[ "$MODO" != "600" && "$MODO" != "400" ]]; then
  echo "✗ $SEGRETI ha permessi $MODO. Deve essere 600 (solo tu)." >&2
  echo "  chmod 600 '$SEGRETI'" >&2
  exit 1
fi

set -a
# shellcheck disable=SC1090
. "$SEGRETI"
set +a

# A service-account JSON downloaded from Google Cloud can be pointed at
# directly: the two values the Worker needs get pulled out of it, so nobody has
# to copy a PEM block between windows.
if [[ -n "${GOOGLE_SA_JSON:-}" ]]; then
  if [[ ! -f "$GOOGLE_SA_JSON" ]]; then
    echo "✗ GOOGLE_SA_JSON punta a un file che non esiste: $GOOGLE_SA_JSON" >&2
    exit 1
  fi
  GOOGLE_SA_EMAIL="$(python3 -I -c 'import json,sys; print(json.load(open(sys.argv[1]))["client_email"])' "$GOOGLE_SA_JSON")"
  GOOGLE_SA_PRIVATE_KEY="$(python3 -I -c 'import json,sys; print(json.load(open(sys.argv[1]))["private_key"], end="")' "$GOOGLE_SA_JSON")"
  echo "ℹ︎ service account letto da $GOOGLE_SA_JSON (${GOOGLE_SA_EMAIL})"
fi

# SESSION_SECRET is the only one with no external source: it signs the admin
# session token and exists only to be long and random. Generate it once and
# keep it, because changing it logs the owner out.
if [[ -z "${SESSION_SECRET:-}" && "$PROVA" == "no" ]]; then
  SESSION_SECRET="$(openssl rand -hex 32)"
  printf '\n# Firma il token di sessione del pannello. Generato il %s.\n# Cambiarlo invalida le sessioni aperte (il titolare rifa il PIN).\nSESSION_SECRET="%s"\n' \
    "$(date '+%d/%m/%Y')" "$SESSION_SECRET" >> "$SEGRETI"
  echo "ℹ︎ SESSION_SECRET generato (32 byte casuali) e aggiunto a $SEGRETI"
fi

# --- which secrets, and where each one comes from -----------------------------

NOMI=(ADMIN_PIN SESSION_SECRET ORDERS_SHEET_ID TELEGRAM_TOKEN TELEGRAM_CHAT_ID
      GOOGLE_SA_EMAIL GOOGLE_SA_PRIVATE_KEY TURNSTILE_SECRET)

dove() {
  case "$1" in
    ADMIN_PIN)             echo "scelto dal titolare (DEPLOY.md passo 4)" ;;
    SESSION_SECRET)        echo "generato da questo script" ;;
    ORDERS_SHEET_ID)       echo "URL del foglio Ordini (passo 1)" ;;
    TELEGRAM_TOKEN)        echo "@BotFather (passo 7)" ;;
    TELEGRAM_CHAT_ID)      echo "getUpdates, negativo per i gruppi (passo 7)" ;;
    GOOGLE_SA_EMAIL)       echo "client_email del JSON del service account (passo 2)" ;;
    GOOGLE_SA_PRIVATE_KEY) echo "private_key dello stesso JSON (passo 2)" ;;
    TURNSTILE_SECRET)      echo "widget Turnstile, metà segreta (passo 6)" ;;
  esac
}

# What each one blocks while it is missing, so a partial deploy is legible.
blocca() {
  case "$1" in
    ADMIN_PIN)             echo "il titolare non entra nel pannello" ;;
    SESSION_SECRET)        echo "nessun login possibile" ;;
    ORDERS_SHEET_ID)       echo "nessun ordine viene salvato" ;;
    TELEGRAM_TOKEN|TELEGRAM_CHAT_ID) echo "ordini salvati ma nessuna notifica" ;;
    GOOGLE_SA_EMAIL|GOOGLE_SA_PRIVATE_KEY) echo "il Worker non scrive sui fogli" ;;
    TURNSTILE_SECRET)      echo "TUTTI gli ordini vengono rifiutati (fail-closed voluto)" ;;
  esac
}

cd "$WORKER"

# wrangler is usually installed globally (brew); fall back to the project copy.
if command -v wrangler >/dev/null 2>&1; then
  WR=(wrangler)
else
  WR=(npx wrangler)
fi

ERRFILE="$(mktemp -t franchino-secret)"
trap 'rm -f "$ERRFILE"' EXIT

PRESENTI=0
MANCANTI=""          # a string, not an array: bash 3.2 (macOS) trips over
NMANCANTI=0          # ${#arr[@]} on an empty array under `set -u`

for N in "${NOMI[@]}"; do
  if [[ -n "$SOLO" && "$N" != "$SOLO" ]]; then continue; fi
  V="${!N:-}"
  if [[ -z "$V" ]]; then
    MANCANTI="$MANCANTI $N"
    NMANCANTI=$((NMANCANTI + 1))
    printf '  ○ %-22s manca — %s\n     → %s\n' "$N" "$(blocca "$N")" "$(dove "$N")"
    continue
  fi
  PRESENTI=$((PRESENTI + 1))
  if [[ "$PROVA" == "si" ]]; then
    printf '  ● %-22s presente (%s caratteri)\n' "$N" "${#V}"
  else
    printf '  ↑ %-22s invio…' "$N"
    # The value travels on stdin: never an argument, never an echo.
    if printf '%s' "$V" | "${WR[@]}" secret put "$N" >/dev/null 2>"$ERRFILE"; then
      printf ' fatto\n'
    else
      printf ' FALLITO\n'
      sed 's/^/     /' "$ERRFILE" >&2
      exit 1
    fi
  fi
done

echo
if [[ "$PROVA" == "si" ]]; then
  echo "Prova a vuoto: $PRESENTI segreti pronti, $NMANCANTI da procurare. Niente è stato inviato."
else
  echo "$PRESENTI segreti inviati al Worker."
  [[ $NMANCANTI -gt 0 ]] && echo "Mancano ancora:$MANCANTI"
  echo "Ora: wrangler deploy"
fi

# Nothing above prints a secret value. The only numbers shown are lengths.
