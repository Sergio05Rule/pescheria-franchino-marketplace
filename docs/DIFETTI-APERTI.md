# Difetti aperti

Esito di tre revisioni indipendenti (29-30/11/2026) su backend, app cliente e
pannello admin. Ogni voce è stata **riprodotta**, non solo letta.

Tutti i difetti delle tre revisioni sono stati **corretti** (pannello admin il
30/11/2026). Questo file resta la lista di lavoro: se è vuota, è vuota.

---

## Aperti

Nessuno.

---

## Verificato pulito

**Admin:** tutti i ~52 id DOM esistono; date corrette su cambio mese, anno
bisestile ed entrambe le transizioni di ora legale; virgola decimale italiana
con round-trip corretto fino a 999,99 €; `bozzaArticoli`/`dataSel` non perdono
stato fra schede e modali; `adminLogin`, `adminArchive`, `adminPivot`,
`adminToggleOrders` in parità col Worker.

**Backend:** tutti gli indici di colonna corretti; nessun off-by-one nei range;
il `finally` rilascia sempre il lock.

**App cliente:** tutti i 42 id DOM esistono; doppio tap su «Invia» produce un
solo POST; aritmetica delle quantità esatta; `chiaveIdempotenza` stabile fra i
retry.

---

## Corretti (per memoria, non rifarli)

**Pannello admin (30/11/2026)** — ordine al banco con chiave di idempotenza
generata dal pannello e controllata dal Worker, bottone «Registra» disabilitato
durante l'invio e `.catch` che riabilita (prima: una risposta persa + un
ritocco = due ordini, e il primo restava nel foglio con un codice scritto su
nessun pacco); `.catch` su «Archivia», «Esaurisci» e «✕», che prima restavano
grigi per sempre dopo un istante di rete assente — sull'«Esaurisci» significava
continuare a vendere l'orata; `.catch` del login separato da quello del
caricamento dati con banner «Riprova» dentro il pannello, e nessun `esci()` per
errori di rete (prima: un blip buttava via un token valido per ore, o lasciava
un pannello vuoto e muto); `esci()` chiude tutte le `.velo` e azzera lo stato
(prima la scheda prodotto restava sopra la schermata del PIN, compilabile); id
normalizzati su **entrambi** i lati anche lato client (prima, con un `Orata `
scritto a mano nel foglio, creare `orata` **sovrascriveva** la riga dell'orata
senza un avviso); demo che valida con le stesse regole del Worker
(`validaArticoli`/`validaProdotto` specchiano `cleanItems`/`cleanProduct`, e
`npm test` confronta le due implementazioni caso per caso); passo e minimo che
seguono l'unità, interi per pezzo e confezione (prima «Ostriche a confezione»
nasceva con passo 0,5: mezza confezione ordinabile); sezione «Altre categorie»
per i prodotti con categoria fuori da `config.js` e `value` validati nelle
select (prima erano invisibili ma ordinabili, e modificare un `unita:"Kg"`
salvava unità vuota); l'interruttore «Prenotazioni aperte» letto anche
dall'app cliente in demo; `aggiungiRiga` che dice perché rifiuta; prezzo, passo
e minimo negativi rifiutati da entrambi i mondi; `numeroStretto` allineato a
`toNumber` del Worker (`parseFloat` leggeva `12,50 €` come 12,5 e il Worker no:
una cella, due cataloghi).

**Secondo giro, sulle correzioni stesse (30/11/2026)** — una revisione su
quattro lenti, con ogni rilievo verificato da uno scettico separato, ha trovato
otto difetti nelle correzioni qui sopra; tre li avevano introdotti proprio
loro. Corretti: il `.catch` che copriva anche il ricaricamento, così una
scrittura **riuscita** veniva annunciata come fallita e la riga restava
stantia (ora `dopoScrittura()` manda il fallimento del reload al banner
«Riprova», separato dal fallimento della scrittura); `ordineChiave` che
sopravviveva a una **modifica** della bozza, per cui dopo un invio fallito
aggiungere i gamberi e ritoccare «Registra» faceva rigiocare al Worker la
prima scrittura — «Ordine registrato» su un ordine che nel foglio conteneva
solo l'orata (ora la chiave segue l'impronta della bozza, e una risposta
`ripetuto` dice «Era già registrato», non «Ordine registrato»); la scheda che
si poteva chiudere **durante** l'invio, mandando il messaggio dentro una modale
nascosta, o sulla scheda di un altro prodotto riaperto nel frattempo, o
buttando la chiave di idempotenza (ora la scheda resta aperta e bloccata
durante l'invio, il bottone dice «Invio…», e `api()` ha un timeout di 20s
perché un blocco non può essere infinito); due righe del foglio che
normalizzano allo stesso id, dove `findIndex` colpiva sempre la prima — ✕
cancellava la riga completa e lasciava il doppione vuoto (ora
`findCatalogRow()` rifiuta l'ambiguità come già faceva `adminArchive` sui
codici ordine); «Esaurisci» che rimandava indietro **tutta** la riga come la
vedeva l'ultimo caricamento, riportando indietro un prezzo cambiato nel foglio
nel frattempo (ora c'è `adminSetAvailability`, che scrive la sola colonna H);
e, nell'app cliente, ogni rifiuto del Worker — compreso «In questo momento le
prenotazioni sono chiuse» — mostrato come problema di connessione, che è la
metà in produzione del difetto 9.

Verifica: 101 test in `backend/worker/test/lib.test.mjs` (inclusa la parità
demo/produzione, che confronta le due implementazioni caso per caso) e 68
controlli in Chrome headless con `./tools/check-browser.sh` — doppio tocco,
rete morta a metà di ogni passaggio, richiesta appesa, token scaduto, blip
alla ripresa, foglio scritto a mano, id ambigui, interruttore delle
prenotazioni.

**Backend** — idempotenza spostata **prima** di Turnstile (il token è monouso,
quindi il controllo dopo era irraggiungibile nel caso per cui esiste);
`articoli` validato come array vero (`!x.length` passava per una stringa, che poi
rompeva la lista della spesa per 30 giorni); `qta` positiva e limitata (una
negativa invertiva il pivot); JSON rifiutato invece di troncato a 4000 caratteri
(troncarlo salvava un ordine **vuoto** con codice di successo); codici senza la
lettera `E` (Sheets leggeva `234E5` come 23400000); unicità del codice
verificata; `adminArchive` rilegge la riga prima di scrivere; id normalizzati su
entrambi i lati; date validate sul calendario.

**App cliente** — `#done` non più deep-linkabile (mostrava «Prenotazione
ricevuta» per un ordine mai inviato); tasto indietro non più in loop
carrello↔banco; Turnstile resettato dopo un errore (senza, ogni retry era
condannato); token Turnstile controllato prima dell'invio; giorno di ritiro
rivalidato al submit (un checkout aperto oltre il cutoff mandava `sede` vuota);
errore mostrato anche se il cliente cambia schermata durante l'invio; prodotti
rimossi dal carrello ora annunciati; `localStorage` corrotto non blocca più il
sito; interruttore ordini non aggirabile con l'hash; nessun giorno disponibile
non è più un vicolo cieco; honeypot con guardia contro l'autofill
(`isTrusted` + flag di interazione).
