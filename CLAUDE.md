# Contesto per Claude — Pescheria da Franchino

Leggere **`README.md`** per lo stato e come provare il sito, e **`docs/DECISIONI.md`**
prima di toccare l'architettura: è la fonte unica dei vincoli e contiene lo schema
esatto del foglio Google. Non duplicare qui quello che sta lì.

## Cos'è

Sito di prenotazione pesce senza registrazione e senza pagamento: il cliente ordina,
ritira il prossimo giorno di apertura, paga al banco. Accesso via QR code o link.
Tutto su piani gratuiti, nessuna spesa ricorrente.

## Regole di lavoro su questo progetto

- **Si parla italiano** con l'utente. **L'interfaccia del sito è in italiano**
  (clientela italiana, è un requisito funzionale). **Codice e commenti in inglese.**
- Niente build, niente npm, niente framework: file statici che il browser apre così
  come sono. Non introdurre un bundler.
- Solo `web/` va su GitHub Pages. `data/`, `docs/`, `tools/`, `backend/` restano fuori.
- **Ogni valore d'ambiente sta in `web/assets/js/config.js`** e in nessun altro posto:
  URL dell'API, ID del foglio, chiavi, sedi, orari. È ciò che rende sostituibile il
  backend in un'ora invece che in una riscrittura.
- Verificare le modifiche **pilotando Chrome**, non solo con `node --check`: servire
  con `./tools/serve.sh` e far cliccare al browser il flusso reale. `screencapture`
  non riesce a fotografare Chrome se c'è un'app a schermo intero su un altro Space.
- `./tools/check-browser.sh` è la suite di regressione del pannello e dell'app
  cliente in Chrome headless (68 controlli: doppio tocco, rete morta a metà di ogni
  passaggio, richiesta appesa, token scaduto, id ambigui nel foglio). I driver stanno
  in `tools/harness/` e vengono copiati in `web/` solo durante l'esecuzione, perché
  servono dalla stessa origine. Il backend ha `cd backend/worker && npm test`.
- Immagini: usare `sips` e `cwebp`. Su questo Mac non c'è Pillow né ImageMagick.

## Vincoli che non si possono violare

- Foglio **Catalogo** pubblico in lettura e foglio **Ordini** privato devono essere
  **due file Google separati**, non due schede: con l'ID del file pubblico `gviz`
  lascia leggere qualsiasi scheda, e lì dentro ci sono i telefoni dei clienti.
- Apps Script: solo `ContentService`, `access: ANYONE_ANONYMOUS`, POST con
  `Content-Type: text/plain`, nessun path dopo `/exec`, `LockService` stretto attorno
  alla sola scrittura. Il dettaglio e il perché sono in `docs/DECISIONI.md`.
- L'endpoint ordini è anonimo per costruzione e **non può portare una password**:
  Turnstile non è opzionale.
- Notifiche via **Telegram, non email**: con un Gmail normale il tetto è 100
  destinatari al giorno e oltre quello lo script va in errore.
- Se `apiUrl` è vuoto il sito è in **modalità demo** e lo dichiara a schermo.
  Non far mai credere che un ordine sia stato inviato quando non lo è.
- Finché `priceDemo` è `true` nel catalogo, la barra rossa dei prezzi di esempio
  deve restare visibile.

## Stato e cosa manca

Slice 1 completata e verificata end-to-end il 25/11/2026. Le slice successive e la
lista degli input che deve ancora dare il titolare stanno in fondo a
`docs/DECISIONI.md` e nel README.

Niente `git` ancora: inizializzare solo quando l'utente lo chiede.
**Mai committare o pushare senza approvazione esplicita.**
