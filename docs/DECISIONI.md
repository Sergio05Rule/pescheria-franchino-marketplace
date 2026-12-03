# Decisioni di progetto — Pescheria da Franchino

Versione 1 · 25/11/2026

Questo file è la memoria del progetto: perché le cose sono fatte così e cosa
non si può cambiare senza rompere qualcosa.

---

## 1. Architettura

```
Cliente (telefono)
   │
   ├── GET catalogo ──► docs.google.com/.../gviz/tq?tqx=out:csv   (~200 ms, nessuna quota)
   │                     Foglio PUBBLICO "Catalogo"
   │
   └── POST ordine ──► script.google.com/macros/s/.../exec        (~1,5 s)
                         Apps Script  ──► Foglio PRIVATO "Ordini"
                                      ──► Telegram (notifica)
                                      ──► Turnstile (verifica anti-bot)
```

Frontend statico su GitHub Pages. Nessun server, nessun costo ricorrente.

### Perché il catalogo non passa da Apps Script

Misurato il 25/11/2026 su endpoint reali: una chiamata ad Apps Script costa
**1,5-2,4 s** perché si esegue su `script.google.com` e poi reindirizza a
`script.googleusercontent.com` per consegnare l'output. L'endpoint `gviz` di
Google Sheets risponde in **100-300 ms** con header CORS permissivi.

`gviz/tq` **non richiede** File → Condividi → Pubblica sul web: basta
"Chiunque abbia il link: visualizzatore". L'endpoint `/pub?output=csv` invece
lo richiede e risponde 401 senza. Usiamo `gviz/tq`.

### 30/11/2026 — il backend è passato ad Apps Script → Cloudflare Worker

Il backend Apps Script è stato **sostituito** prima di essere mai deployato. Lo
storage resta Google Sheets. I vincoli della sezione sotto restano documentati
perché spiegano la forma dell'API e del frontend, ma **non vincolano più il
codice**: il Worker non ha nessuno di quei problemi.

Cosa è cambiato, e perché:

| | Apps Script | Worker |
|---|---|---|
| Budget | 90 min runtime/giorno (**l'attesa di rete conta**) | 100.000 richieste/giorno, 10ms CPU (**l'attesa non conta**) |
| Concorrenza | 30 esecuzioni | praticamente illimitata |
| Cold start | 300-800ms | <5ms (isolate V8) |
| Header di risposta | nessuno | completi |
| Preflight `OPTIONS` | non gestibile | gestito |
| IP del chiamante | **non esposto** | `CF-Connecting-IP` |

**Le due ragioni che hanno deciso**, in ordine:

1. **Rate limiting per IP.** Apps Script non espone l'IP: era impossibile
   limitare i tentativi, su un endpoint anonimo. Era il buco di sicurezza
   strutturale del progetto.
2. **L'attesa di rete non consuma budget.** Un ordine fa tre chiamate esterne
   (Turnstile, Sheets, Telegram): ~1,3s di cui ~2ms di CPU. Su Apps Script
   quei 1,3s si pagavano tutti, da cui il tetto di ~2.700 ordini/giorno.

Conseguenze dirette sul codice:

- **`LockService` è spariito.** Lo sostituisce `values.append` dell'API Sheets,
  che risolve la riga di destinazione lato server. Due append concorrenti non
  possono collidere.
- **Il PIN admin si scambia una volta** per un token HMAC firmato (8 ore).
  Prima viaggiava nel corpo di *ogni* richiesta perché non si poteva usare
  l'header `Authorization`.
- **Tentativi PIN contati per IP** in KV, blocco a 8 per 15 minuti.
- **`Content-Type: application/json`** per il pannello admin. Il sito cliente
  usa ancora il contratto precedente: funziona e non valeva il rischio di
  toccarlo.

### Vincoli non negoziabili sul backend

| Vincolo | Perché |
|---|---|
| `executeAs: USER_DEPLOYING`, `access: ANYONE_ANONYMOUS` | Con `ANYONE` (= "chiunque abbia un account Google") la chiamata viene reindirizzata al login Google senza header CORS e il browser riporta solo un generico "Failed to fetch" |
| Solo `ContentService`, **mai** `HtmlService` nell'API | `HtmlService` serve direttamente da `script.google.com` senza alcun header CORS: la fetch cross-origin fallisce sempre |
| `Content-Type: text/plain;charset=utf-8` sul POST | `application/json` fa scattare un preflight `OPTIONS` che Apps Script **non sa gestire** (risponde 200 senza nessun header `Access-Control-Allow-*`). Definire `doOptions` non serve: la OPTIONS non arriva allo script |
| Nessun segmento di path dopo `/exec` | `/exec/qualcosa` reindirizza al login Google e rompe il CORS. Solo query string |
| `redirect: 'follow'` (default), mai `'manual'` | Con `'manual'` ottieni una risposta opaca illeggibile |
| Niente `credentials: 'include'` | L'header è `Access-Control-Allow-Origin: *` e il browser blocca la lettura se la richiesta porta credenziali |
| Errori **dentro** il JSON, non come status HTTP | `ContentService` ritorna sempre 200 e non espone API per gli header di risposta |
| `LockService.getScriptLock()` attorno al solo `appendRow` + `flush` | Fino a 30 esecuzioni simultanee girano come lo stesso utente. Google non documenta se `appendRow` sia atomico: il lock costa niente, un ordine perso costa molto. Turnstile e Telegram vanno chiamati **fuori** dal lock, altrimenti serializzi 300-800 ms per ogni richiesta in coda |
| Segreti in Script Properties | PIN admin, token Telegram, secret Turnstile. Mai nel codice del sito |

### Rischio accettato

**Google non documenta da nessuna parte il comportamento CORS delle web app
Apps Script.** Il wildcard `Access-Control-Allow-Origin: *` è comportamento
osservato, non un contratto, e può cambiare senza preavviso. Mitigazione:
l'URL `/exec` vive **solo** in `web/assets/js/config.js`, così la migrazione a
un Cloudflare Worker è una riga e non una riscrittura.

---

## 2. Sicurezza e privacy

### Il foglio ordini deve essere un file Google SEPARATO

Non una seconda scheda dello stesso file. Chi legge il sorgente della pagina
trova l'ID del foglio catalogo, e con quell'ID `gviz` lascia leggere
**qualsiasi scheda di quel file**. Se gli ordini stessero accanto al catalogo,
nome e telefono dei clienti sarebbero scaricabili da chiunque.

- Foglio **Catalogo** → "Chiunque abbia il link: visualizzatore". Dati pubblici.
- Foglio **Ordini** → privato. Lo tocca solo Apps Script, che gira come il proprietario.

### L'endpoint di scrittura è anonimo per costruzione

Apps Script non può accettare un header `Authorization` (farebbe scattare il
preflight che non sa gestire). Quindi non esiste modo di proteggere il POST con
una password. Difese in profondità, tutte già previste:

1. **Cloudflare Turnstile** — obbligatorio in produzione, non opzionale.
2. **Honeypot** — campo invisibile `#in-esca`: se arriva pieno, l'invio viene ignorato.
3. **Rate limit per browser** — `rateLimitSeconds` in config (60 s).
4. **Chiave di idempotenza** — `clientOrderId` generato dal client: un retry non duplica l'ordine.
5. **Interruttore "ordini chiusi"** — lato server, dal pannello admin.

### Privacy

Si raccolgono solo **nome e telefono**, scritti in chiaro nel footer a cosa
servono. Serve un trigger giornaliero che cancelli gli ordini più vecchi di N
giorni (da decidere, proposta: 30).

### Quote gratuite che contano (account Gmail normale)

| Risorsa | Limite | Conseguenza |
|---|---|---|
| Destinatari email / giorno | **100** | Una mail per ordine ti tappa a 100 ordini al giorno e poi lo script va in errore. **Per questo la notifica è Telegram, non email** |
| Chiamate UrlFetch / giorno | 20.000 | Turnstile + Telegram = 2 per ordine → ~10.000 ordini/giorno. Non è un problema |
| Esecuzioni simultanee / utente | 30 | È il vero limite di concorrenza |
| Runtime per esecuzione | 6 min | `tryLock(30000)` evita di bruciarlo in coda |

---

## 3. Modello dati

### Foglio "Catalogo" — intestazione esatta (riga 1)

```
id | nome | categoria | unita | passo | minimo | prezzo | disponibile | preparazioni | immagine
```

- `unita` → `kg` | `pz` | `conf`
- `passo` → incremento del bottone + (0,5 per il kg, 1 per pezzi e confezioni)
- `minimo` → quantità minima ordinabile
- `prezzo` → €/unità. **Vuoto = "prezzo del giorno"**: il prodotto resta ordinabile ed esce dal totale stimato
- `disponibile` → `SI` / `NO`
- `preparazioni` → id separati da virgola, es. `intero,eviscerato,sfilettato`. Il selettore compare solo da 2 opzioni in su
- `immagine` → nome file in `web/assets/img/products/`, vuoto = icona di categoria

Le **categorie** stanno in `config.js`, non nel foglio: sono 5 e non cambiano.

### Scelta esplicita: una riga di carrello per prodotto

Un prodotto ha **una sola** preparazione per ordine. Chi vuole 1 kg sfilettato
e 1 kg intero lo scrive nelle note. Semplifica molto il carrello e lo stepper
sulla card; se diventa un problema reale si passa a chiave `prodotto+prep`.

---

### La designazione non sta nel catalogo

Misurato sul foglio vendite del titolare (4.825 righe, 11/2025 → 11/2026): la
designazione **Mare / Allevamento / Congelato / Decongelato non è un attributo
del prodotto**. Non segue il prodotto e non segue nemmeno il fornitore.

| | Mare | Decongelato | Allevamento |
|---|---|---|---|
| Calamari | 204 | 122 | — |
| Gamberi | 180 | 118 | — |
| Palombo | 45 | 34 | — |
| Fornitore Meridional | 48% | 48% | 2% |

Dipende dal lotto del giorno. Una colonna fissa nel catalogo dichiarerebbe
"Mare" nei giorni in cui il pesce è decongelato, cioè un'informazione
obbligatoria per legge e sbagliata — peggio che assente.

**Decisione: il sito non mostra la designazione.** L'etichetta resta al banco,
dove la legge la richiede sul prodotto esposto. Il sito raccoglie prenotazioni,
non vende: non dichiara ciò che non può sapere il giorno prima.

Conseguenza: non aggiungere un campo `designazione`, `congelato` o simili al
foglio Catalogo. Se un giorno lo si volesse, deve essere un valore che il
titolare imposta **ogni mattina** insieme a prezzo e disponibilità, e vuoto
deve significare "nessuna dichiarazione", mai un valore di default.

### Pannello titolare: perché un file separato

`admin.html` + `admin.js` stanno fuori da `index.html` per tre motivi:
il cliente non scarica mai il codice dell'admin; `noindex` su una pagina sola
non tocca il SEO del sito; e il PIN non convive con il codice che gira su ogni
telefono.

- **Accesso**: link discreto «Area titolare» nel footer, PIN verificato
  **lato server** (`adminPing`). Mai un confronto nel browser: il PIN sarebbe
  leggibile nel sorgente. Il PIN sta in `sessionStorage`, quindi muore con la
  scheda.
- **Un solo canale**: ogni chiamata passa da `api()`. Con `apiUrl` vuoto il
  pannello gira in **demo su localStorage** con dati finti e barra rossa. È ciò
  che lo rende provabile prima che il titolare abbia un account Google.
- **`id` prodotto immutabile**: è la chiave di riga nel foglio. In modifica il
  campo è `readOnly`, altrimenti un rename orfanerebbe la riga e creerebbe un
  duplicato.
- **Archiviazione, non cancellazione**: la colonna `stato` passa a
  `archiviato`. Gli ordini si cancellano solo col trigger di retention.

### La sede non si chiede: la decide il giorno

Le due pescherie **si alternano per giorno della settimana**: Grassano lunedì,
mercoledì e venerdì; Grottole martedì e giovedì; 8:00-12:30; chiuso sabato e
domenica. Quindi scegliere il giorno **è già** scegliere il paese.

Il selettore sede è stato rimosso: un cliente non può più prenotare una
combinazione impossibile come «Grottole di lunedì». Ogni sede in `config.js`
porta i suoi `giorni` e un weekday assente da tutte le liste è un giorno di
chiusura — non esiste più una lista separata di chiusure settimanali.
`chiusureStraordinarie` resta per le chiusure una tantum (`YYYY-MM-DD`).

### Data di ritiro scelta dal cliente

Senza una data sugli ordini, una vista «giorni futuri» non esiste. Il checkout
propone i prossimi giorni di apertura (`giorniChiusura`, `ritiroGiorniMax`) e
**oggi solo prima di `ritiroCutoffOra`**: il pesce di oggi è già stato comprato
stamattina. La lista viene ricostruita a ogni visita del checkout, così una
scheda lasciata aperta oltre la mezzanotte non invia un giorno scaduto.

## 4. Decisioni di prodotto

- **L'avviso sul prezzo sta nelle etichette, non in una nota**: "Totale
  stimato", "prezzo del giorno", "il peso effettivo decide il prezzo". Le note
  lunghe non le legge nessuno.
- **Nessuna pagina prodotto.** Si aggiunge dalla griglia, lo stepper compare
  dentro la card. Minimo di tap per ordinare: 5.
- **Prezzi di esempio**: finché `priceDemo` è `true` nel catalogo, in cima al
  sito compare una barra rossa. Impossibile metterlo online per sbaglio.
- **Modalità demo**: se `apiUrl` è vuoto l'ordine non viene inviato e la
  schermata finale lo dice a lettere chiare. Mai simulare un successo.
- **Pulsante WhatsApp opzionale** sulla conferma: si attiva solo se in config
  c'è un numero.

---

## 5. Il foglio vendite del titolare

`Pescheria - Abascià.xlsx`, 5 schede. Fonte dei prezzi reali e dei volumi.
Non sta nel repo: è un file di lavoro del titolare, va riletto quando serve.

- **`Lavoro - Dataset Pesce`** — storico 11/2025 → 29/10/2026, 4.456 righe.
- **`AIPescheriaBot`** — foglio vivo, dal 29/10/2026 a oggi, 369 righe. Scritto
  da un bot, non a mano.
- Pescherie nel foglio: Grassano (3.149), Grottole (1.604), **Brigante (72)**.
  La terza non si sa cosa sia: chiedere prima di metterla fra le `sedi`.

### Due trappole in lettura

1. **Colonne sfalsate di una posizione.** 1.749 righe su 4.456 hanno il
   fornitore nella colonna `Pesce`, la designazione in `Fornitore` e un numero
   in `Categoria`. Si riconoscono perché in `Pesce` c'è un nome di fornitore
   (Meridional, Pinuccio, Franco, Brezza, Rimanenza, Ottavio): in quel caso
   leggere da `Pesce` − 1. Le pivot dentro il file sommano colonne sbagliate.
2. **I nomi prodotto non sono normalizzati.** 162 nomi distinti per ~60
   prodotti reali: `Polpo`/`Polipo`/`Polpo T8`/`Polipi t8`, `Spigola g`/
   `Spigole G`/`Spigola`, `Seppie Pulita`/`Seppie pulite 10/20`.

### Il foglio è tutto in €/kg

Anche per orata, spigola, polpo, cozze, lupini, vongole e ostriche, che nel
catalogo sono a pezzo o a confezione. Per quegli 11 SKU il foglio non dà un
prezzo utilizzabile.

## 6. Da chiudere

- [x] **Giorni, orari e sedi** — Grassano lun/mer/ven, Grottole mar/gio,
      8:00-12:30, chiuso sabato e domenica. In `config.js`
- [ ] Confermare `ritiroCutoffOra` (oggi 10:00: oltre quell'ora non si può più
      prenotare per il giorno stesso) e cosa è "Brigante" nel foglio vendite
- [ ] Compilare `data/merce-input-titolare.xlsx`: per ognuno dei 59 prodotti
      conferma unità di vendita, peso del pezzo/pacco, prezzo finale, minimo,
      massimo e se va sul sito
- [x] **Prezzi reali** — 22 SKU dalla mediana €/kg del foglio vendite,
      preferendo gli ultimi 3 mesi. `priceDemo` resta `true` finché non li
      conferma il titolare
- [ ] Prezzo degli 11 SKU a pezzo o a confezione, che il foglio non copre
- [ ] Quali prodotti hanno quali preparazioni (conferma del titolare)
- [ ] Varianti pezzatura: `Orata g`, `Spigola a` / `Spigola g`, `Polpo T8`,
      `Seppie 10/20`, `Merluzzo seconda`, `Lupini mega` sono SKU separate o
      varianti dello stesso prodotto?
- [x] ~~Quali prodotti sono surgelati o decongelati~~ → il sito non mostra la
      designazione, vedi §2
- [ ] Tetto massimo di quantità per prodotto o per giorno
- [ ] **Dominio personalizzato** — ultimo passo, ~10 €/anno. Non serve per
      funzionare (dentro un QR l'indirizzo non si legge), serve quando va detto
      al telefono o stampato. Il 03/12/2026 `dafranchino.it` era occupato,
      `pescheriafranchino.it` libero. Procedura completa: `backend/DEPLOY.md`
      passo 9
- [ ] Token del bot Telegram (il titolare ne ha già uno)
- [ ] Account Cloudflare per le due chiavi Turnstile
- [x] **Immagini prodotto** — 34 illustrazioni SVG generate da
      `tools/make_illustrations.py`, 64 KB in tutto. Otto restano debolucce
      (pescatrice, seppie, seppie pulite, ostriche, baccalà, merluzzo)
- [ ] Decidere se sostituirle con foto vere. Due strade: le scatta il titolare
      (`tools/photos.sh <cartella>`, i file `.webp` vincono sugli `.svg`),
      oppure immagini generate con AI, che richiedono una chiave o un
      abbonamento. **Wikimedia Commons è escluso**: le foto di bancarella
      portano cartellini, valute e insegne di altri negozi
