# Mettere online il backend

Da fare una volta sola. Finché non è fatto il sito gira in **modalità demo** e
lo dichiara a schermo: nessun ordine viene inviato a nessuno.

Serve circa un'ora. **I passi 1-6 sono obbligatori**: il 6 è Turnstile, e senza
`TURNSTILE_SECRET` il Worker rifiuta il 100% degli ordini (fail closed, voluto —
l'endpoint ordini è anonimo e non si deve poter pubblicare aperto per sbaglio).
Il 7, le notifiche Telegram, si può aggiungere dopo: senza di esso gli ordini si
salvano comunque sul foglio, solo che nessuno riceve l'avviso.

Tutti i segreti vanno in `wrangler secret`, **mai** nel repo o in `config.js`,
che è pubblico su GitHub Pages.

---

## 0. Prima di aprire un solo account: la prova in locale

`wrangler dev` esegue il Worker **vero** in workerd — lo stesso runtime di
Cloudflare — con KV emulata su disco, in ascolto solo su `127.0.0.1`. Nessun
account, nessun deploy, niente online:

```bash
cd backend/worker && npm test     # 139 controlli di validazione
cd ../.. && ./tools/check-worker.sh   # 46 controlli sul Worker in esecuzione
```

Il secondo prova login col PIN, limitatore anti-forza-bruta (anche in
parallelo, che è la forma che un ciclo sequenziale non vede), token manomessi,
CORS, interruttore delle prenotazioni e messaggi d'errore senza stack trace.

E appena hai la chiave del service account (passo 2), **prima** del deploy:

```bash
python3 -I tools/check-sheets.py ~/Downloads/<chiave>.json
```

Fa quello che farà il Worker — firma il JWT, prende il token, legge e scrive su
entrambi i fogli — e dice subito quale permesso manca. La scrittura sul Catalogo
usa una cella fuori dai dati (`Z1000`) e la ripulisce; quella sugli Ordini
aggiunge una riga di prova e la cancella. È l'unico controllo che smaschera il
Catalogo condiviso in sola lettura, perché con quello il sito funziona
perfettamente e solo il primo cambio di prezzo fallisce.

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

La console Google è spesso in inglese anche con Chrome in italiano, e i menù
non si trovano per tentativi: i link diretti sotto portano alla pagina giusta.
Controlla che il selettore di progetto in alto mostri il progetto appena creato.

1. [console.cloud.google.com](https://console.cloud.google.com) → crea un
   progetto (il nome non conta: lo vedi solo tu)
2. **Abilita l'API** →
   [console.cloud.google.com/apis/library/sheets.googleapis.com](https://console.cloud.google.com/apis/library/sheets.googleapis.com)
   → **Enable** · *a menù: ☰ APIs & Services → Library → «Google Sheets API»*
3. **Crea l'account di servizio** →
   [console.cloud.google.com/iam-admin/serviceaccounts](https://console.cloud.google.com/iam-admin/serviceaccounts)
   → **+ Create service account** → nome `franchino-worker` → *Create and
   continue* · *a menù: ☰ IAM & Admin → Service Accounts*

   Ai due passi facoltativi che seguono (*Grant this service account access to
   the project* e *Grant users access*) **non dare niente**: premi *Continue* e
   poi *Done*. Questo account non deve avere alcun ruolo sul progetto — ai fogli
   arriva perché glieli condividi tu per e-mail, come a un collega. Dargli
   «Editor» sul progetto gli darebbe accesso a tutto il resto senza servire a
   nulla qui.
4. Apri l'account creato → scheda **Keys** → *Add key → Create new key → JSON*
   → **Create**. Il file si scarica da sé.
5. Nel JSON trovi `client_email` (del tipo
   `franchino-worker@...iam.gserviceaccount.com`) e `private_key`.
6. **Condividi entrambi i fogli con quella e-mail**, come farebbe con un
   collega, **entrambi in «Editor»**:
   - foglio **Ordini** → Editor: ci scrive gli ordini;
   - foglio **Catalogo** → **Editor**, non Visualizzatore. Il pannello
     titolare scrive sul catalogo: prezzo (colonna G), disponibilità
     (colonna H), aggiunta ed eliminazione di prodotti. In sola lettura il
     sito funziona e il pannello mostra tutto, ma il primo cambio di prezzo
     torna `Sheets 403` e sembra un problema del pannello.

   Attenzione a non confondere questa condivisione con quella del passo 1: il
   Catalogo è **anche** «Chiunque abbia il link: Visualizzatore», perché lo
   legge il browser dei clienti. Sono due cose diverse e servono entrambe.

> Il JSON scaricato è una credenziale: tienilo fuori dal repo e cancellalo dai
> Download quando hai finito.

## 3. Cloudflare

Serve comunque per Turnstile, quindi non è un account in più.

```bash
cd backend/worker
wrangler login          # wrangler è già installato (brew, 4.67)
```

> **Guarda il tuo sottodominio `workers.dev` prima di deployare.** Cloudflare
> lo genera dal nome dell'account, quindi può contenere il tuo cognome: l'URL
> del Worker finisce in `web/assets/js/config.js`, che è pubblico su GitHub, e
> da lì nella history per sempre. Si cambia da
> *Workers & Pages → Overview → Subdomain → Change* (pagina diretta:
> `dash.cloudflare.com/<account-id>/workers/subdomain`), e va fatto **prima**
> che qualcosa punti a quell'indirizzo, perché il vecchio muore subito.
>
> Dopo il cambio servono un `wrangler deploy` per riattaccare la rotta e qualche
> minuto perché Cloudflare emetta il certificato del nuovo sottodominio: nel
> frattempo il DNS risolve già ma HTTPS dà errore di verifica. Non è un guasto,
> si aspetta.

Crea lo spazio KV (serve per il contatore dei tentativi PIN e per
l'interruttore «prenotazioni chiuse»):

```bash
wrangler kv namespace create RATE
```

Copia l'`id` che stampa dentro `wrangler.toml`, alla voce `kv_namespaces`.
Finché è vuoto wrangler **non parte affatto**, nemmeno in locale: è l'unico
valore che non si può lasciare indietro.

## 4. Configurazione e segreti

In `wrangler.toml` ci sono solo i valori **non** segreti, e sono già compilati:
`ALLOWED_ORIGIN` (l'origine di GitHub Pages), `CATALOG_SHEET_ID` (l'id del
foglio Catalogo, che è pubblico per costruzione — lo legge il browser del
cliente), i tetti del circuit breaker e le sedi.

> **Non aggiungere mai un segreto a `[vars]`, nemmeno vuoto.** `wrangler deploy`
> confronta `[vars]` con i segreti già presenti sul Worker e, quando i nomi
> coincidono, **sostituisce il segreto col valore della configurazione**
> («This deployment will replace these remote secrets with the configuration
> values»). Un `ORDERS_SHEET_ID = ""` nel toml cancellerebbe il segreto al
> deploy successivo e il Worker risponderebbe con id vuoti.

I segreti sono otto. Invialli tutti con lo script, che li legge dal file locale
fuori dal repo e li passa a wrangler su stdin: così non compaiono a schermo, non
restano nella cronologia della shell e non finiscono negli argomenti di un
processo che un altro utente può leggere.

```bash
./tools/push-secrets.sh --dry-run   # cosa c'è e cosa manca, non invia niente
./tools/push-secrets.sh             # invia
```

| Segreto | Da dove viene | Cosa blocca se manca |
|---|---|---|
| `ADMIN_PIN` | scelto dal titolare, già nel file locale | il titolare non entra nel pannello |
| `SESSION_SECRET` | **lo genera lo script** (`openssl rand -hex 32`) | nessun login possibile |
| `ORDERS_SHEET_ID` | URL del foglio B (passo 1) | nessun ordine viene salvato |
| `TELEGRAM_TOKEN` | @BotFather (passo 7) | ordini salvati, nessuna notifica |
| `TELEGRAM_CHAT_ID` | `getUpdates`, negativo per i gruppi (passo 7) | come sopra |
| `GOOGLE_SA_EMAIL` | `client_email` del JSON (passo 2) | il Worker non scrive sui fogli |
| `GOOGLE_SA_PRIVATE_KEY` | `private_key` dello stesso JSON (passo 2) | come sopra |
| `TURNSTILE_SECRET` | widget Turnstile (passo 6) | **tutti** gli ordini rifiutati |

Per il service account non serve copiare la chiave RSA a mano: metti nel file
dei segreti la riga `GOOGLE_SA_JSON="/percorso/della/chiave.json"` e lo script
estrae da sé `client_email` e `private_key`. È la riga dove il deploy va storto
più spesso, e l'errore che torna (`token Google rifiutato: 400`) non lo dice.

Se preferisci farlo a mano, uno alla volta (li chiede da tastiera, non restano
nella cronologia della shell):

```bash
wrangler secret put ADMIN_PIN
wrangler secret put SESSION_SECRET
# ...e così via
```

> **Il PIN del pannello** è già stato scelto e sta nel file dei segreti locale,
> fuori dal repo (`~/.claude/pescheria-franchino.secrets.env`): qui non si
> scrive, perché questa repo è pubblica. Si cambia in qualsiasi momento
> rilanciando `wrangler secret put ADMIN_PIN` e rifacendo il deploy.
>
> **Quanto regge, con i numeri veri.** Sei cifre sono un milione di
> combinazioni. La prima versione le difendeva con un contatore in KV, e quella
> difesa non funzionava: KV non è atomico e le sue letture arrivano da una cache
> da 60 secondi, quindi N login *in parallelo* leggevano tutti lo stesso valore,
> passavano tutti il controllo e facevano avanzare il contatore di uno in tutto.
> La stima «da un solo IP servirebbero anni», scritta qui in precedenza, era
> sbagliata: erano giorni.
>
> Oggi il limite sta su `[[ratelimits]]`, che è atomico, e su due livelli:
> **5 tentativi al minuto per indirizzo** e **20 al minuto in tutto**, più il
> vecchio blocco a 8 per quarto d'ora in KV, che ora converge perché le raffiche
> sono già tagliate. Il tetto globale è quello che conta, perché è l'unico che
> un attacco distribuito non aggira — e nemmeno una sola macchina con un /64
> IPv6, che ha 2^64 indirizzi sorgente e rende il limite per IP decorativo.
>
> 20 al minuto fanno ~29.000 tentativi al giorno. Un milione di combinazioni
> cade in **circa 35 giorni** di attacco continuo (mediana ~17). Con otto cifre
> diventano ~9.500 anni. Il titolare digita il PIN una volta per sessione da 8
> ore, quindi due cifre in più non gli costano nulla.
>
> Il titolare viene avvisato su Telegram quando scatta il tetto globale, non più
> di una volta all'ora.

## 5. Deploy e collegamento

**L'ordine conta**: Cloudflare rifiuta di modificare i segreti di un Worker che
non è mai stato deployato. Quindi prima si deploya a vuoto — e il Worker nasce
chiuso: senza `TURNSTILE_SECRET` rifiuta ogni ordine, senza service account non
scrive niente — poi si mandano i segreti, poi si rideploya.

```bash
cd backend/worker
npm test                  # 139 controlli di validazione, devono passare
wrangler deploy           # 1. il Worker esiste, chiuso
cd ../.. && ./tools/push-secrets.sh   # 2. i segreti
cd backend/worker && wrangler deploy  # 3. ora funziona
```

Il primo deploy stampa l'URL, del tipo
`https://franchino-api.TUO-SUBDOMAIN.workers.dev`. Provalo:

```bash
curl https://franchino-api.TUO-SUBDOMAIN.workers.dev
# {"ok":true,"ping":"franchino","ordiniAperti":true}
```

> **Quel `curl` non prova quasi niente.** Risponde dal ramo GET, che non apre
> nessun foglio e non usa il service account: torna `ok:true` anche con gli id
> dei fogli sbagliati, la chiave RSA incollata male e il Catalogo condiviso in
> sola lettura. Anche `npm test` resta verde: prova i validatori, non Google.
>
> Il percorso Google si verifica una volta sola, così (serve il PIN):
>
> ```bash
> API=https://franchino-api.TUO-SUBDOMAIN.workers.dev
> # 1. login: deve tornare un token
> TOKEN=$(curl -s -X POST "$API" -d '{"action":"adminLogin","pin":"IL-TUO-PIN"}' \
>         | sed -n 's/.*"token":"\([^"]*\)".*/\1/p'); echo "${TOKEN:0:12}…"
> # 2. LETTURA del foglio Ordini
> curl -s -X POST "$API" -d "{\"action\":\"adminOrders\",\"token\":\"$TOKEN\"}" | head -c 200
> # 3. LETTURA del foglio Catalogo
> curl -s -X POST "$API" -d "{\"action\":\"adminCatalog\",\"token\":\"$TOKEN\"}" | head -c 200
> ```
>
> `service account non configurato` → mancano i segreti Google. `Sheets 403` →
> i fogli non sono condivisi con la e-mail del service account. `Sheets 404` →
> id sbagliato o scheda con un altro nome.
>
> La **scrittura** sul catalogo si prova dal pannello: cambia un prezzo dalla
> lista e rimettilo. Se torna `Sheets 403` il foglio Catalogo è condiviso in
> *Visualizzatore* invece di **Editor** (passo 2.6): è l'errore più facile da
> fare, perché il sito continua a funzionare benissimo.
>
> La **scrittura** sul foglio Ordini si prova mandando un ordine vero dal sito,
> dopo il passo 6: compare la riga sul foglio, arriva la notifica Telegram, e il
> codice a schermo è lo stesso della riga. Poi archivialo dal pannello.
>
> **Aspetta un paio di minuti dopo l'invio dei segreti prima di verificare.**
> Non sono istantanei su tutti i nodi: l'08/12/2026, trenta secondi dopo il
> push, il login col PIN funzionava già (era fra i primi inviati) e la lettura
> dei fogli tornava `errore interno` (il service account era fra gli ultimi).
> Lo stesso comando, qualche minuto dopo, ha risposto senza che niente fosse
> cambiato. Un `errore interno` subito dopo il push non è una diagnosi: ripeti.

Il rate limiting non va configurato: i tre `[[ratelimits]]` in `wrangler.toml`
non sono risorse da creare, il `namespace_id` è solo un numero scelto lì.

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
| «This deployment will replace these remote secrets» | hai un segreto e una voce `[vars]` con lo **stesso nome**: rispondi no, togli la voce da `wrangler.toml` |
| `Secret edit failed … isn't currently deployed` | stai mandando i segreti prima del primo `wrangler deploy`: deploya a vuoto e riprova |
| wrangler non parte, `kv_namespaces[0] … "id"` | l'`id` del KV in `wrangler.toml` è vuoto (passo 3) |
| `Troppi tentativi. Aspetta un minuto` | più di 5 login al minuto da quell'indirizzo: è il limitatore atomico, si sblocca da sé |
| `Troppi tentativi` (quarto d'ora) | 8 PIN sbagliati dallo stesso IP: si sblocca da sé in 15 minuti |
| `Il pannello non è configurato` al login | mancano i binding `[[ratelimits]]` o quello KV: il login fallisce **chiuso** di proposito |
| Chiudo le prenotazioni e un cliente ordina comunque | l'interruttore sta in KV, che propaga in **fino a 60 secondi**. Normale, passa da sé |
| `origine non consentita` | stai chiamando l'API da un indirizzo diverso da `ALLOWED_ORIGIN` |
| Il catalogo non si carica | foglio A non in «Chiunque abbia il link», o `catalogSheetId` sbagliato in `config.js` |
| `sessione scaduta` dopo 8 ore | normale: il token admin dura una giornata di lavoro |

Il perché di ogni vincolo e i limiti dell'architettura stanno in `README.md`
(«Limiti architetturali e quando scalare») e in `docs/DECISIONI.md`.
