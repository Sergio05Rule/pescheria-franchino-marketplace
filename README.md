# Pescheria da Franchino — prenotazione pesce

Sito di prenotazione senza registrazione e senza pagamento: il cliente ordina,
ritira il prossimo giorno di apertura, paga al banco.

**Online in modalità demo**: <https://sergio05rule.github.io/pescheria-franchino-marketplace/>

Il catalogo arriva dal foglio Google vero, gli **ordini non vanno da nessuna
parte** e il sito lo dichiara a schermo. Perché: il Worker è scritto e testato
ma non deployato, e senza `TURNSTILE_SECRET` rifiuta ogni ordine per
costruzione. I passi che mancano sono in `backend/DEPLOY.md`.

Il pannello titolare **non è pubblicato**: in demo si aprirebbe senza PIN a
chiunque conosca l'indirizzo. Lo si pubblica con la variabile
`PUBBLICA_ADMIN = si`, dopo che il Worker ha `ADMIN_PIN`.

## Provarlo in locale

```bash
cd ~/Desktop/pescheria-franchino
./tools/serve.sh
```

Poi apri <http://127.0.0.1:8777>. Il server ascolta **solo su questo computer**.
Per provarlo dal telefono serve esporlo sulla rete locale:

```bash
./tools/serve.sh --lan      # stampa l'indirizzo da aprire sul telefono
```

Da fare solo su una rete di cui ti fidi: chi è sulla stessa Wi-Fi vede il sito.

## Com'è fatto

```
pescheria-franchino/
├── web/                  ← quello che va su GitHub Pages, e nient'altro
│   ├── index.html            app cliente: home, banco, carrello, ordine, conferma
│   ├── admin.html            pannello titolare: ordini, lista spesa, catalogo
│   ├── catalog.json          catalogo di fallback (copia di data/catalog.seed.json)
│   ├── manifest.webmanifest  installabile come app sul telefono
│   └── assets/
│       ├── css/app.css
│       ├── css/admin.css
│       ├── js/config.js      ← UNICO posto con URL, chiavi, sedi, orari
│       ├── js/app.js
│       ├── js/admin.js
│       └── img/              logo e derivati
│           └── products/     34 illustrazioni SVG, 64 KB in tutto
├── backend/worker/       ← Cloudflare Worker: ordini, admin, Telegram, Turnstile
│   ├── src/index.js          router e logica di business
│   ├── src/sheets.js         accesso a Google Sheets (service account)
│   ├── src/auth.js           PIN → token di sessione firmato
│   ├── src/lib.js            validazione input
│   ├── test/lib.test.mjs     34 test: `npm test`
│   └── wrangler.toml         configurazione (NESSUN segreto)
├── backend/DEPLOY.md     ← come metterlo online, passo per passo
├── data/catalog.seed.json    34 SKU: fonte del catalogo iniziale
├── tools/make_sheets.py      genera i 2 .xlsx da importare in Google Sheets
├── docs/DECISIONI.md     ← leggere prima di toccare l'architettura
└── tools/
```

**Frontend**: niente build, niente dipendenze, niente npm — file che il browser
apre così come sono. **Backend**: il Worker usa `wrangler` per il deploy, ed è
l'unico punto del progetto con una toolchain. Interfaccia in italiano, codice e
commenti in inglese.

## Catalogo

34 prodotti unici ricavati dalla lista vendite, con doppioni e refusi
normalizzati (`Pescatrice 109/250` → `100/250`, `Polipo`/`Polpo`,
`Razza`/`Razza pulita`, `Triglia`/`Triglie`, `Datterino`/`Cozze datterina`).

| Categoria | Prodotti |
|---|---|
| 🐟 Pesce | 16 |
| 🦑 Seppie e calamari | 5 |
| 🦐 Crostacei | 3 |
| 🐚 Frutti di mare | 6 |
| 🍣 Filetti e conservati | 4 |

Unità: 24 al kg (passo 0,5), 4 a pezzo (orata, spigola, polpo, polpo T8),
6 a confezione (cozze, lupini, vongole, ostriche).

> I prezzi attuali sono **segnaposto**. Finché `priceDemo` è `true` il sito
> mostra una barra rossa in cima. Non è possibile pubblicarlo per sbaglio con
> prezzi finti silenziosi.

## Quanto costa

Zero. GitHub Pages, Google Sheets, Apps Script, Turnstile e il bot Telegram
stanno tutti nei rispettivi piani gratuiti. L'unica spesa possibile è un
dominio personalizzato (~10 €/anno), non necessario: nel QR code l'indirizzo
non si vede.

## Limiti architetturali e quando scalare

Tutto gira su piani gratuiti. Questi sono i tetti reali e il segnale che dice
quando cambiare — scritti qui perché la decisione arrivi dai numeri e non
dall'intuito.

### I tetti di oggi

| Risorsa | Tetto gratuito | Consumo a 150 ordini/giorno | Margine |
|---|---|---|---|
| Richieste Worker | 100.000/giorno | ~1.500 | **66×** |
| CPU per richiesta | 10 ms | ~2 ms (l'attesa di rete non conta) | 5× |
| Lettura catalogo (`gviz`) | non contabilizzata | — | ∞ |
| Scritture su Sheets | ~300 richieste/min per progetto | ~1/min | **300×** |
| Banda GitHub Pages | 100 GB/mese | ~2 GB | 50× |
| Notifiche Telegram | 30 messaggi/s per bot | ~1/min | ampio |

**Il collo di bottiglia non è la quota, è Google Sheets come database.**

### Le soglie che impongono un cambio

| Segnale | Soglia | Cosa fare |
|---|---|---|
| Ordini al giorno | **> 500** | spostare gli **ordini** su D1. Il foglio diventa lento in lettura: il pannello legge tutte le righe a ogni apertura |
| Righe nel foglio ordini | **> 5.000** | idem. La retention a 30 giorni normalmente lo evita |
| Ordini simultanei | **> 20/secondo** | D1 per l'idempotenza transazionale (vedi sotto) |
| Prodotti in catalogo | **> 300** | il CSV `gviz` cresce: conviene cachearlo sul Worker |
| Richieste/giorno | **> 80.000** | piano Workers Paid, 5 $/mese |

A 50-150 ordini al giorno, che è il volume reale di una pescheria di paese,
siamo **uno o due ordini di grandezza sotto ogni soglia**.

### I limiti che non si risolvono con la quota

**L'idempotenza non è atomica.** Il controllo anti-duplicato legge il foglio e
poi scrive. Due retry simultanei dello stesso ordine possono passare entrambi
il controllo e creare due righe. La finestra è di poche centinaia di
millisecondi e `values.append` di Sheets impedisce almeno che finiscano sulla
stessa riga, ma la garanzia vera è un `UNIQUE(clientOrderId)` in un database.
**È il motivo tecnico principale per passare a D1.**

**Nessun inventario.** Due clienti possono prenotare lo stesso ultimo chilo: non
esiste decremento di stock. Accettabile perché è una prenotazione, non una
vendita — diventa un problema solo se si aggiunge il pagamento.

**Nessun pagamento online.** Per scelta, e comunque non c'è dove custodire una
chiave Stripe lato client.

**Consistenza debole.** Il catalogo che il cliente vede è uno snapshot di ~400 ms
prima. Irrilevante sui prezzi (dichiarati come stima), visibile sul campo
«disponibile»: un pesce esaurito pochi secondi prima resta ordinabile.

**Modifiche al foglio non sono validate.** Il titolare può scrivere `prezzo = ciao`
e il sito mostrerà «prezzo del giorno». Un database con tipi lo impedirebbe.

### Perché Sheets, nonostante tutto

Il titolare corregge prezzi e disponibilità ogni mattina **in uno strumento che
già sa usare**, dal telefone, senza deploy. È il piano B per qualunque campo per
cui non esiste ancora una schermata nel pannello. Passare a un database
significa che **ogni cosa modificabile deve avere una UI**: è il costo nascosto
più grosso della migrazione, più del codice.

La migrazione è comunque predisposta: `apiUrl` vive solo in
`web/assets/js/config.js` e il data layer è isolato in
`backend/worker/src/sheets.js`.

## Prossime slice

| Slice | Cosa | Stato |
|---|---|---|
| 1 | App cliente completa | ✅ fatta |
| 2 | Backend ordini + Telegram + Turnstile | ✅ scritta, **da deployare** |
| 3 | Catalogo dal foglio + pannello admin | ✅ fatta |
| 4 | Immagini prodotto | ⚠️ 34 illustrazioni SVG; foto vere da decidere |
| 5 | QR code col logo, PWA offline | ✅ fatta |
| **6** | **Ordini su database (D1)** | ⬜ **dopo aver dimostrato che il sito porta ordini** |

### Slice 6 — perché D1, e perché non adesso

Il motivo tecnico è uno e preciso: **`UNIQUE(clientOrderId)`**. Oggi
l'anti-duplicato legge il foglio e poi scrive, quindi due retry simultanei
possono creare due righe. È l'unico difetto di correttezza che l'architettura
attuale non può chiudere (vedi «Limiti architetturali» sopra).

Non adesso perché: a 150 ordini al giorno siamo **66× sotto** ogni tetto, il
titolare lavora in un foglio che già sa usare, e togliere il foglio significa
costruire una UI per **ogni** campo modificabile. Prima bisogna dimostrare che
il sito porta ordini; poi si spende il tempo su D1.

Quando farlo lo dicono le soglie nella tabella sopra — non l'intuito.

### Come si verifica

```bash
cd backend/worker && npm test     # 113 test: validazione, parità demo/produzione
./tools/check-browser.sh          # 81 controlli in Chrome headless
./tools/check-qr.sh               # decodifica il QR col lettore di Chrome
```

L'elenco completo di quello che manca è in fondo a `docs/DECISIONI.md`.
