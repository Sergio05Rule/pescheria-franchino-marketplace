# Mettere online il backend

Da fare una volta sola. Finché non è fatto il sito gira in **modalità demo** e
lo dichiara a schermo: nessun ordine viene inviato a nessuno.

Serve circa un'ora. I passi 1-5 sono obbligatori, il 6 e il 7 si possono
aggiungere dopo.

Tutti i segreti vanno in `wrangler secret`, **mai** nel repo o in `config.js`,
che è pubblico su GitHub Pages.

---

## 1. I due fogli Google (DEVONO essere due file separati)

Non due schede dello stesso file. Il browser del cliente legge il catalogo con
l'endpoint `gviz`, che accetta l'id del **file** e serve **qualsiasi scheda**:
se gli ordini stessero accanto al catalogo, nome e telefono dei clienti
sarebbero scaricabili da chiunque legge il sorgente della pagina.

Genera i due file e importali:

```bash
python3 -I tools/make_sheets.py     # scrive i due .xlsx in data/
```

| File da importare | Scheda | Condivisione |
|---|---|---|
| `foglio-A-catalogo.xlsx` | `Catalogo` | **Chiunque abbia il link: Visualizzatore** |
| `foglio-B-ordini.xlsx` | `Ordini` | **Limitato** (nessuno) |

Su drive.google.com trascina **un file alla volta**, aprilo e fai
*File → Salva come Foglio Google*.

Copia i due id dall'URL: `docs.google.com/spreadsheets/d/`**`QUESTO`**`/edit`

Verifica di aver fatto bene: apri il link del foglio **Ordini** in una finestra
di navigazione anonima. Deve chiedere il login. Se lo mostra, la condivisione è
sbagliata.

## 2. Service account Google

Apps Script girava *come te* e aveva i fogli gratis. Un Worker non ha
un'identità Google, quindi gli diamo un utente di servizio.

1. [console.cloud.google.com](https://console.cloud.google.com) → crea un
   progetto, es. `pescheria-franchino`
2. *API e servizi → Libreria* → cerca **Google Sheets API** → **Abilita**
3. *API e servizi → Credenziali* → **Crea credenziali → Account di servizio**
   → nome `franchino-worker` → Crea
4. Apri l'account creato → scheda **Chiavi** → *Aggiungi chiave → Crea nuova
   chiave → JSON*. Scarica il file.
5. Nel JSON trovi `client_email` (del tipo
   `franchino-worker@...iam.gserviceaccount.com`) e `private_key`.
6. **Condividi entrambi i fogli con quella e-mail**, come farebbe con un
   collega: il foglio Catalogo in *Visualizzatore*, il foglio Ordini in
   **Editor** (ci deve scrivere gli ordini).

> Il JSON scaricato è una credenziale: tienilo fuori dal repo e cancellalo dai
> Download quando hai finito.

## 3. Cloudflare

Serve comunque per Turnstile, quindi non è un account in più.

```bash
cd backend/worker
npm install
npx wrangler login
```

Crea lo spazio KV (serve per il contatore dei tentativi PIN e per
l'interruttore «prenotazioni chiuse»):

```bash
npx wrangler kv namespace create RATE
```

Copia l'`id` che stampa dentro `wrangler.toml`, alla voce `kv_namespaces`.

## 4. Configurazione e segreti

In `wrangler.toml` (valori non segreti):

```toml
ORDERS_SHEET_ID  = "id del foglio B"
CATALOG_SHEET_ID = "id del foglio A"
TELEGRAM_CHAT_ID = "-100XXXXXXXXXX"   # id del gruppo (negativo), lista separata da virgole se più destinazioni
ALLOWED_ORIGIN   = "https://sergio05rule.github.io"   # schema + host, senza percorso
```

> **Il PIN del pannello** è già stato scelto e sta nel file dei segreti locale,
> fuori dal repo (`~/.claude/pescheria-franchino.secrets.env`): qui non si
> scrive, perché questa repo è pubblica. Si cambia in qualsiasi momento
> rilanciando `wrangler secret put ADMIN_PIN` e rifacendo il deploy.
>
> Sei cifre sono un milione di combinazioni, e `auth.js` chiude l'endpoint dopo
> 8 tentativi sbagliati per IP ogni 15 minuti: da un solo IP servirebbero anni.
> Un attacco distribuito su mille indirizzi ci metterebbe un paio di giorni, e
> dietro il PIN ci sono i nomi e i telefoni degli ordini degli ultimi 30 giorni:
> se un giorno vuoi alzare l'asticella, otto cifre costano uguale al titolare
> (il PIN si digita una volta per sessione da 8 ore) e moltiplicano lo spazio
> per cento.

I segreti, uno alla volta (li chiede da tastiera, non restano nella cronologia
della shell):

```bash
npx wrangler secret put ADMIN_PIN              # la password del pannello
npx wrangler secret put SESSION_SECRET         # stringa casuale lunga: openssl rand -hex 32
npx wrangler secret put TURNSTILE_SECRET       # dal passo 6
npx wrangler secret put TELEGRAM_TOKEN         # dal passo 7
npx wrangler secret put GOOGLE_SA_EMAIL        # client_email dal JSON
npx wrangler secret put GOOGLE_SA_PRIVATE_KEY  # private_key dal JSON, BEGIN/END compresi
```

## 5. Deploy e collegamento

```bash
npm test          # 34 test di validazione, devono passare
npm run deploy
```

Stampa l'URL, del tipo `https://franchino-api.TUO-SUBDOMAIN.workers.dev`.
Provalo:

```bash
curl https://franchino-api.TUO-SUBDOMAIN.workers.dev
# {"ok":true,"ping":"franchino"}
```

Poi in `web/assets/js/config.js`, e **in nessun altro posto**:

```js
apiUrl: 'https://franchino-api.TUO-SUBDOMAIN.workers.dev',
```

Ricarica il sito: la barra della demo sparisce, compare il banner promo, e da
«Area titolare» nel footer entri col PIN.

Per vedere i log in tempo reale mentre provi: `npm run tail`.

## 6. Turnstile — obbligatorio prima di dare il QR ai clienti

L'endpoint ordini è anonimo per costruzione. **Senza `TURNSTILE_SECRET` il
Worker rifiuta tutti gli ordini** (fail closed, di proposito): non si può
pubblicare per sbaglio un endpoint aperto.

1. [dash.cloudflare.com](https://dash.cloudflare.com) → **Turnstile** →
   *Add widget* → aggiungi il tuo dominio GitHub Pages
2. **Site key** → `turnstileSiteKey` in `config.js`
3. **Secret key** → `npx wrangler secret put TURNSTILE_SECRET`

Per uno smoke test prima di configurarlo esiste
`TURNSTILE_DISABILITATO_ACCETTO_IL_RISCHIO = "si"`. Si chiama così perché sia
impossibile metterlo per sbaglio e imbarazzante lasciarlo: **rimuovilo subito
dopo la prova.**

## 7. Notifiche Telegram

Email no: con un Gmail normale il tetto è **100 destinatari al giorno** e oltre
quello lo script va in errore.

1. Su Telegram scrivi a **@BotFather** → `/newbot` → copia il token
2. Crea un **gruppo** con il bot e le persone che devono ricevere gli ordini —
   una sola chiamata API raggiunge tutti, e aggiungere qualcuno si fa da
   Telegram senza toccare il server
3. Nel gruppo scrivi `/start` (nei gruppi i bot vedono solo i messaggi che
   iniziano con `/`), poi apri
   `https://api.telegram.org/botTOKEN/getUpdates` e copia `chat.id`
   (per un gruppo è **negativo**: è normale)

## 8. Pulizia automatica (privacy)

Già configurata: il cron in `wrangler.toml` gira ogni notte alle 02:30 e
cancella gli ordini più vecchi di 30 giorni (`RETENTION_DAYS` in
`src/index.js`). Non serve fare nulla, ma verifica dopo il primo deploy che
l'attivatore compaia in *Workers → franchino-api → Settings → Triggers*.

---

## 9. Dominio personalizzato (ultimo passo, ~10 €/anno)

Non serve per funzionare: oggi il sito sta su
`https://sergio05rule.github.io/pescheria-franchino-marketplace/`, che dentro un
QR code è invisibile e su WhatsApp è coperto dall'anteprima col logo. Serve
quando l'indirizzo va **detto al telefono o stampato**: a voce
«github punto io barra pescheria-franchino-marketplace» non è usabile.

Verificato il 03/12/2026: `dafranchino.it` è **occupato**; risultavano liberi
`pescheriafranchino.it`, `pescheriadafranchino.it`, `dafranchino.com`. La
disponibilità va ricontrollata al momento dell'acquisto.

L'hosting resta gratuito: GitHub Pages serve un dominio proprio senza costi, con
certificato HTTPS automatico. Si paga solo il dominio.

Quando lo compri, in ordine:

1. **Registra il dominio** (Namecheap, Porkbun, OVH: ~8-12 €/anno per un `.it`).
2. **DNS del registrar** → quattro record `A` per il dominio nudo:
   ```
   A  @  185.199.108.153
   A  @  185.199.109.153
   A  @  185.199.110.153
   A  @  185.199.111.153
   CNAME  www  sergio05rule.github.io.
   ```
3. **GitHub** → *Settings → Pages → Custom domain* → scrivi il dominio e salva.
   Aspetta che compaia «DNS check successful», poi spunta **Enforce HTTPS**: il
   certificato lo emette GitHub, ci vogliono da pochi minuti a un'ora.
4. **Variabile `BASE_URL`** → *Settings → Secrets and variables → Actions →
   Variables*: `BASE_URL = https://pescheriafranchino.it`. Serve per i meta
   `og:` dell'anteprima in chat, che vogliono un URL assoluto e non possono
   leggerlo da `config.js` (gli scraper non eseguono JavaScript). Senza la
   variabile il workflow continua a usare l'indirizzo `github.io`.
5. **`ALLOWED_ORIGIN`** in `backend/worker/wrangler.toml` → il nuovo dominio
   (schema + host, senza percorso), poi `npx wrangler deploy`. Senza questo il
   browser blocca ogni chiamata dal sito nuovo: è il fail-closed del CORS.
6. **Rigenera il QR** sull'indirizzo nuovo e verificalo:
   ```bash
   python3 -I tools/make_qr.py https://pescheriafranchino.it/
   ./tools/check-qr.sh web/assets/img/qr.svg https://pescheriafranchino.it/
   ```
7. Il vecchio indirizzo `github.io` continua a funzionare: GitHub lo reindirizza
   al dominio nuovo. I QR già stampati non diventano carta straccia.

---

## Se qualcosa non va

| Sintomo | Causa quasi certa |
|---|---|
| `Il sito non è ancora pronto a ricevere prenotazioni` | `TURNSTILE_SECRET` non impostato — è il fail-closed, funziona come previsto |
| `service account non configurato` | manca `GOOGLE_SA_EMAIL` o `GOOGLE_SA_PRIVATE_KEY` |
| `Sheets 403` | i fogli non sono condivisi con la e-mail del service account, o Ordini è in sola lettura invece di Editor |
| `Sheets 404` | id del foglio sbagliato, o scheda non chiamata esattamente `Catalogo`/`Ordini` |
| `token Google rifiutato: 400` | la `private_key` è stata incollata male: servono i `\n` o le righe reali, con `BEGIN`/`END` |
| CORS error nel browser | `ALLOWED_ORIGIN` non combacia con l'URL da cui apri il sito |
| `PIN errato` col PIN giusto | `ADMIN_PIN` non impostato, o deploy non rifatto dopo averlo messo |
| `Troppi tentativi` | 8 PIN sbagliati dallo stesso IP: si sblocca da sé in 15 minuti |
| Il catalogo non si carica | foglio A non in «Chiunque abbia il link», o `catalogSheetId` sbagliato in `config.js` |
| `sessione scaduta` dopo 8 ore | normale: il token admin dura una giornata di lavoro |

Il perché di ogni vincolo e i limiti dell'architettura stanno in `README.md`
(«Limiti architetturali e quando scalare») e in `docs/DECISIONI.md`.
