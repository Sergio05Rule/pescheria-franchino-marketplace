/* Pescheria da Franchino — owner panel.
 *
 * Same rules as the customer app: vanilla JS, no build, Italian UI, English
 * code. Every call goes through api() so demo mode and the real Apps Script
 * backend share one interface: when CFG.apiUrl is empty the panel runs on
 * localStorage with seeded data, which is what makes it testable before the
 * owner has a Google account.
 *
 * The PIN is sent ONCE to adminLogin and exchanged for a short-lived signed
 * token; every later call carries the token. The old Apps Script backend could
 * not answer a CORS preflight, so the PIN had to travel in the body of every
 * single request — the Worker removes that.
 *
 * The token lives in sessionStorage: a reload does not ask again, closing the
 * tab ends the session, and it expires server-side after 8 hours.
 */
(function () {
  'use strict';

  var CFG = window.FRANCHINO_CONFIG;
  var $ = function (id) { return document.getElementById(id); };
  var DEMO = !CFG.apiUrl;
  var SS = 'franchino.adminToken';
  var DEMO_DB = 'franchino.demoAdmin.v1';

  var token = '';
  var catalogo = [];      // [{id, nome, categoria, unita, passo, minimo, prezzo, disponibile, preparazioni, immagine}]
  var dataSel = oggiISO();
  var bozzaArticoli = [];
  var pesceInModifica = null;
  var unitaPrec = 'kg';   // the unit the step/minimum fields were filled for
  var ordineChiave = '';  // idempotency key of the counter order being drafted
  var ordineInviato = ''; // fingerprint of the draft that key was used for
  var invioPesce = false; // a product save is in flight: the sheet stays locked
  var invioOrdine = false;

  /* These numbers MIRROR backend/worker/src/lib.js. The browser cannot import
   * that file (no build step, and this is a classic script), so demo mode has
   * to repeat its rules — otherwise the owner tries a flow in demo that the
   * Worker then refuses in production, which is how he concludes the thing is
   * broken. backend/worker/test/lib.test.mjs reads both files and fails if
   * these ever drift apart. */
  var MAX_ARTICOLI = 60;
  var MAX_QTA = 200;
  var MAX_PREZZO = 9999;
  var UNITA = ['kg', 'pz', 'conf'];
  var CAMPI = ['id', 'nome', 'categoria', 'unita', 'passo', 'minimo', 'prezzo',
               'disponibile', 'preparazioni', 'immagine'];
  var PASSO_DEFAULT = { kg: 0.5, pz: 1, conf: 1 };

  /* ------------------------------------------------------------------ utils */

  var GIORNI = ['domenica', 'lunedì', 'martedì', 'mercoledì', 'giovedì', 'venerdì', 'sabato'];
  var MESI = ['gennaio', 'febbraio', 'marzo', 'aprile', 'maggio', 'giugno', 'luglio',
              'agosto', 'settembre', 'ottobre', 'novembre', 'dicembre'];

  function iso(d) {
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') +
           '-' + String(d.getDate()).padStart(2, '0');
  }

  function oggiISO() { return iso(new Date()); }

  function spostaGiorno(isoStr, delta) {
    var p = isoStr.split('-');
    var d = new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]));
    d.setDate(d.getDate() + delta);
    return iso(d);
  }

  function etichettaData(isoStr) {
    var p = isoStr.split('-');
    var d = new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]));
    var pre = isoStr === oggiISO() ? 'Oggi — ' : isoStr === spostaGiorno(oggiISO(), 1) ? 'Domani — ' : '';
    var testo = pre + GIORNI[d.getDay()] + ' ' + d.getDate() + ' ' + MESI[d.getMonth()];
    // Only the first letter: in Italian weekdays and months are lower case, so
    // a CSS text-transform:capitalize would write "Giovedì 26 Novembre".
    return testo.charAt(0).toUpperCase() + testo.slice(1);
  }

  function euro(n) {
    return (Number(n) || 0).toLocaleString('it-IT', { style: 'currency', currency: 'EUR' });
  }

  function numIt(n) {
    return Number(n).toLocaleString('it-IT', { maximumFractionDigits: 2 });
  }

  // Reading, not validating: same implementation as numero() in app.js, so the
  // panel's catalogue shows the same price the customer sees for the same cell
  // (the site reads the sheet directly over gviz). Junk around the number is
  // stripped — "€ 12,50" is 12,50 on both screens or the owner is debugging a
  // difference that does not exist.
  function numero(v) {
    var s = String(v == null ? '' : v).trim().replace(/[^\d,.\-]/g, '').replace(',', '.');
    if (s === '') return null;
    var n = parseFloat(s);
    return isNaN(n) ? null : n;
  }

  // Writing: mirrors toNumber() in the Worker. Number(), not parseFloat.
  // reads "12,50 €" as 12.5 by stopping at the space, so the panel would have
  // stored a price the sheet never said while the Worker kept the text as
  // "prezzo del giorno" — two different catalogues from one cell.
  function numeroStretto(v) {
    var s = String(v == null ? '' : v).trim().replace(',', '.');
    if (s === '') return null;
    var n = Number(s);
    return isFinite(n) ? n : null;
  }

  function vero(v) {
    var s = String(v || '').trim().toLowerCase();
    return s === 'si' || s === 'sì' || s === 'true' || s === '1' || s === 'x';
  }

  function etichettaUnita(u) { return u === 'kg' ? 'kg' : u === 'pz' ? 'pz' : 'conf.'; }

  function svuota(el) { while (el.firstChild) el.removeChild(el.firstChild); }

  function uuid() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    return 'x' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
  }

  // Mirror of normalizeId() in the Worker. Used on BOTH sides of every id
  // comparison: the Catalogo tab is typed by hand, so "Orata " and "orata" are
  // the same row to the Worker and must be the same row here too.
  function normId(v) {
    return String(v == null ? '' : v).trim().toLowerCase().replace(/[^a-z0-9-]/g, '-');
  }

  function passoDefault(u) {
    return numIt(PASSO_DEFAULT[u] == null ? 1 : PASSO_DEFAULT[u]);
  }

  function opzioneEsiste(sel, v) {
    return Array.prototype.some.call(sel.options, function (o) { return o.value === v; });
  }

  // Marked as extra so the next open can strip it: an out-of-list value must be
  // visible and keepable, not accumulate options at every open.
  function aggiungiOpzione(sel, v, etichetta) {
    var o = document.createElement('option');
    o.value = v;
    o.textContent = etichetta;
    o.setAttribute('data-extra', '1');
    sel.appendChild(o);
  }

  /* While a submit is in flight its sheet stays open and locked, and the button
   * says what is happening. Closing it mid-flight was worse than waiting: the
   * answer then landed in an element inside a hidden modal (a silent failure),
   * or on the sheet of ANOTHER product reopened meanwhile, or it let the owner
   * start a new draft with a fresh key while the previous write may well have
   * landed — the duplicate order the key exists to prevent. api() times out
   * after 20s, so the lock is always temporary. */
  function inizioInvio(btn) {
    btn.setAttribute('data-etichetta', btn.textContent);
    btn.textContent = 'Invio…';
    btn.disabled = true;
  }

  function fineInvio(btn) {
    var e = btn.getAttribute('data-etichetta');
    if (e) btn.textContent = e;
    btn.disabled = false;
  }

  function togliOpzioniExtra(sel) {
    Array.prototype.slice.call(sel.querySelectorAll('option[data-extra]'))
      .forEach(function (o) { sel.removeChild(o); });
  }

  /* ------------------------------------------------------------ validation */

  /* Mirrors cleanItems() in backend/worker/src/lib.js. Demo mode used to
   * accept everything: 250 kg of mussels, 61 lines, a nameless product all
   * returned {ok:true} in demo and failed in production. */
  function validaArticoli(raw) {
    if (!Array.isArray(raw) || !raw.length) return { error: 'Aggiungi almeno un articolo.' };
    if (raw.length > MAX_ARTICOLI) return { error: 'Troppi articoli (massimo ' + MAX_ARTICOLI + ').' };
    for (var i = 0; i < raw.length; i++) {
      var a = raw[i] || {};
      var nome = String(a.nome == null ? '' : a.nome).trim();
      if (!nome) return { error: 'Un articolo è senza nome.' };
      var q = Number(a.qta);
      if (!isFinite(q) || q <= 0 || q > MAX_QTA) {
        return { error: 'Quantità non valida per ' + nome + ' (da 0 a ' + MAX_QTA + ').' };
      }
    }
    return { lista: raw };
  }

  /* Mirrors cleanPrice() in backend/worker/src/lib.js. Stricter than
   * validaProdotto on the price, and for the same reason: this value was just
   * typed into a field the owner is looking at, so a refusal he can read beats
   * a number nobody meant. */
  function validaPrezzo(raw) {
    var testo = String(raw == null ? '' : raw).trim().slice(0, 20);
    var n = numeroStretto(testo);
    if (testo && n === null) {
      return { error: 'Il prezzo deve essere un numero, per esempio 12,50, oppure vuoto per «prezzo del giorno».' };
    }
    if (n !== null && n < 0) return { error: 'Il prezzo non può essere negativo.' };
    if (n !== null && n > MAX_PREZZO) return { error: 'Prezzo troppo alto.' };
    return { valore: n === null ? '' : String(n) };
  }

  /* Mirrors cleanProduct() in backend/worker/src/lib.js: same rejections, same
   * coercions, same defaults. Read the comment there for why a bad price is
   * refused but a fractional step on a box is rounded up. */
  function validaProdotto(raw) {
    var p = raw || {};
    var id = normId(p.id);
    if (!id) return { error: 'Id prodotto mancante.' };
    var nome = String(p.nome == null ? '' : p.nome).trim().slice(0, 80);
    if (!nome) return { error: 'Nome prodotto mancante.' };

    var chiesta = String(p.unita == null ? '' : p.unita).trim().toLowerCase();
    var unita = UNITA.indexOf(chiesta) >= 0 ? chiesta : 'kg';

    var prezzoRaw = String(p.prezzo == null ? '' : p.prezzo).trim().slice(0, 20);
    var prezzo = numeroStretto(prezzoRaw);
    if (prezzo !== null && prezzo < 0) return { error: 'Il prezzo non può essere negativo.' };
    if (prezzo !== null && prezzo > MAX_PREZZO) return { error: 'Prezzo troppo alto.' };

    var dflt = PASSO_DEFAULT[unita];
    var passo = numeroStretto(p.passo);
    var minimo = numeroStretto(p.minimo);
    if (passo === null) passo = dflt;
    if (minimo === null) minimo = dflt;
    if (passo <= 0 || minimo <= 0) return { error: 'Passo e minimo devono essere maggiori di zero.' };
    if (passo > MAX_QTA || minimo > MAX_QTA) return { error: 'Passo o minimo troppo grandi.' };
    if (unita !== 'kg') {
      passo = Math.max(1, Math.ceil(passo));
      minimo = Math.max(1, Math.ceil(minimo));
    }

    return { product: {
      id: id, nome: nome,
      categoria: String(p.categoria == null ? '' : p.categoria).trim().slice(0, 40),
      unita: unita, passo: String(passo), minimo: String(minimo),
      prezzo: prezzo === null ? prezzoRaw : String(prezzo),
      disponibile: vero(p.disponibile) ? 'SI' : 'NO',
      preparazioni: String(p.preparazioni == null ? '' : p.preparazioni).split(',')
        .map(function (s) { return s.trim(); }).filter(Boolean).slice(0, 12).join(',').slice(0, 200),
      immagine: String(p.immagine == null ? '' : p.immagine).trim().slice(0, 200)
    } };
  }

  /* -------------------------------------------------------------- demo store */

  // Shape-validated, not just parsed, like the customer app's cart: this store
  // is written by two different pages, and a missing array here would throw
  // inside a handler and look like a dead button.
  function demoLoad() {
    try {
      var raw = localStorage.getItem(DEMO_DB);
      if (raw) {
        var db = JSON.parse(raw);
        if (db && typeof db === 'object' && !Array.isArray(db)) {
          if (!Array.isArray(db.orders)) db.orders = [];
          if (!Array.isArray(db.catalog)) db.catalog = [];
          return db;
        }
      }
    } catch (e) { /* fall through to seed */ }
    return demoSeed();
  }

  function demoSave(db) {
    try { localStorage.setItem(DEMO_DB, JSON.stringify(db)); } catch (e) { /* private mode */ }
  }

  // Seeded from the shipped catalogue so the panel has something to show.
  function demoSeed() {
    var db = { orders: [], catalog: [], ordiniAperti: true, seeded: false };
    demoSave(db);
    return db;
  }

  function demoSeedOrders(db) {
    if (db.seeded || !db.catalog.length) return db;
    var pick = function (i) { return db.catalog[i % db.catalog.length]; };
    var mk = function (n, giorno, nome, tel, idx, qta) {
      var p = pick(idx);
      return {
        quando: new Date().toISOString(), codice: 'DEMO' + n,
        clientOrderId: 'demo-' + n, ritiro: giorno, nome: nome, telefono: tel,
        sede: '', note: '', stato: 'attivo', origine: 'sito',
        totaleStimato: (numero(p.prezzo) || 0) * qta,
        articoli: [{ id: p.id, nome: p.nome, qta: qta, unita: p.unita, prep: '',
                     prezzoUnitario: numero(p.prezzo) }]
      };
    };
    // Append, never assign: app.js writes real demo orders into the same store
    // and replacing the array would silently delete them.
    db.orders = (db.orders || []).concat([
      mk(1, oggiISO(), 'Maria Rossi', '333 1234567', 0, 1.5),
      mk(2, oggiISO(), 'Giuseppe Lo Bianco', '340 7654321', 3, 2),
      mk(3, spostaGiorno(oggiISO(), 1), 'Anna Caruso', '347 1112223', 5, 1),
      mk(4, spostaGiorno(oggiISO(), 1), 'Franco Dessì', '338 9998887', 0, 3),
      mk(5, spostaGiorno(oggiISO(), 2), 'Lucia Mancini', '349 4445556', 8, 2.5)
    ]);
    db.seeded = true;
    demoSave(db);
    return db;
  }

  /* ------------------------------------------------------------------- api */

  // One call shape for both worlds. Errors always arrive as {ok:false,error}.
  // The Worker answers preflights, so this can be real application/json.
  function api(action, extra) {
    var body = extra || {};
    body.action = action;
    if (action !== 'adminLogin') body.token = token;
    // Wrapped: demoApi runs synchronously, so a throw inside it would escape
    // past every .then/.catch of the caller and leave a button dead. In demo
    // a failure has to arrive the same way it does in production.
    if (DEMO) {
      try {
        return Promise.resolve(demoApi(action, body));
      } catch (e) {
        console.error('demo ' + action, e);
        return Promise.reject(new Error('Errore nella modalità demo: ' + (e && e.message)));
      }
    }
    // Timed out, not left hanging. A request that never settles leaves the
    // button that disabled itself grey for the rest of the session and a modal
    // locked open: the shop's connection drops often enough that "eventually"
    // is not a plan. 20s is longer than any real answer from the Worker.
    var ctl = window.AbortController ? new AbortController() : null;
    var scaduto = false;
    var orologio = setTimeout(function () {
      scaduto = true;
      if (ctl) ctl.abort();
    }, 20000);

    return fetch(CFG.apiUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: ctl ? ctl.signal : undefined
    })
      .then(function (r) { return r.json(); })
      .then(function (out) {
        clearTimeout(orologio);
        return out;
      }, function (err) {
        clearTimeout(orologio);
        if (!scaduto) throw err;
        var e = new Error('Il server non ha risposto entro 20 secondi. Riprova.');
        e.detto = true;        // already an Italian sentence: do not rewrite it
        throw e;
      })
      .then(function (out) {
        // An expired session must send the owner back to the PIN screen rather
        // than show an alert for every panel that silently fails.
        if (out && out.scaduta) {
          esci();
          var e = new Error('Sessione scaduta, rientra col PIN.');
          e.scaduta = true;   // callers must tell this apart from a network blip
          throw e;
        }
        return out;
      })
      .catch(function (err) {
        // Every rejection leaves here with an Italian message the owner can
        // act on: a raw "Failed to fetch" in an alert tells a fishmonger
        // nothing, and the detail still reaches the console.
        if (err && (err.scaduta || err.detto)) throw err;
        console.error('api ' + action, err);
        throw new Error('Non riesco a parlare col server. Controlla la connessione e riprova.');
      });
  }

  // Mirrors trovaRigaCatalogo() in the Worker, refusal of ambiguity included:
  // two rows that normalise to the same id ("orata" and "Orata ") must not be
  // resolved by guessing the first one, here or there.
  // Mirrors sameRow() in the Worker: same fields, same trim, same verdict.
  // Demo compares two product objects where the Worker compares an object
  // against a sheet row, which is the only difference.
  function stessaRiga(atteso, attuale) {
    var a = CAMPI.map(function (h) {
      return String((atteso || {})[h] == null ? '' : (atteso || {})[h]).trim();
    });
    var b = CAMPI.map(function (h) {
      return String((attuale || {})[h] == null ? '' : (attuale || {})[h]).trim();
    });
    return a.join('\u0000') === b.join('\u0000');
  }

  function trovaDemo(db, id) {
    var trovate = [];
    db.catalog.forEach(function (p, i) { if (normId(p.id) === id) trovate.push(i); });
    if (trovate.length > 1) {
      return { error: 'id "' + id + '" duplicato nel foglio (righe ' +
        trovate.map(function (i) { return i + 2; }).join(', ') + '), correggilo a mano' };
    }
    return { i: trovate.length ? trovate[0] : -1 };
  }

  function demoApi(action, b) {
    var db = demoLoad();
    switch (action) {
      case 'adminLogin':
        // Demo mode has no server to verify against, so any PIN opens the
        // panel. The red bar makes it obvious this is not the real thing.
        return { ok: true, token: 'demo' };

      // `riga` is part of the Worker's answer (the sheet row), so demo returns
      // it too: a panel feature that silently depends on it must break in demo
      // as well, not only in production.
      case 'adminCatalog':
        return { ok: true, products: db.catalog.map(function (p, i) {
          return Object.assign({ riga: i + 2 }, p);
        }) };

      case 'adminOrders': {
        db = demoSeedOrders(db);
        var day = b.date || oggiISO();
        return { ok: true, date: day, ordiniAperti: db.ordiniAperti,
                 orders: db.orders.map(function (o, i) {
                   return Object.assign({ riga: i + 2 }, o);
                 }).filter(function (o) { return o.ritiro === day; }) };
      }

      case 'adminPivot': {
        db = demoSeedOrders(db);
        var per = {};
        db.orders.forEach(function (o) {
          if (o.stato !== 'attivo' || o.ritiro < (b.from || oggiISO())) return;
          var d = per[o.ritiro] = per[o.ritiro] || { ordini: 0, pesci: {} };
          d.ordini++;
          (o.articoli || []).forEach(function (a) {
            var k = a.nome + '|' + (a.unita || '');
            var p = d.pesci[k] = d.pesci[k] || { nome: a.nome, unita: a.unita || '', qta: 0 };
            p.qta += Number(a.qta) || 0;
          });
        });
        return { ok: true, days: Object.keys(per).sort().slice(0, b.days || 3).map(function (k) {
          return { data: k, ordini: per[k].ordini,
                   pesci: Object.keys(per[k].pesci).map(function (x) { return per[k].pesci[x]; })
                          .sort(function (a, z) { return z.qta - a.qta; }) };
        }) };
      }

      case 'adminArchive': {
        var o = db.orders.filter(function (x) { return x.codice === b.codice; })[0];
        if (!o) return { ok: false, error: 'ordine non trovato' };
        o.stato = b.archiviato ? 'archiviato' : 'attivo';
        demoSave(db);
        return { ok: true };
      }

      case 'adminAddOrder': {
        // Same validation as the Worker, same idempotency check, same shape of
        // answer: demo exists to let the owner rehearse, and a rehearsal that
        // accepts what the real thing refuses is worse than no rehearsal.
        var va = validaArticoli(b.articoli);
        if (va.error) return { ok: false, error: va.error };
        var chiave = String(b.clientOrderId || '').slice(0, 80);
        if (chiave) {
          var gia = db.orders.filter(function (o) { return o.clientOrderId === chiave; })[0];
          if (gia) return { ok: true, codice: gia.codice, ripetuto: true };
        }
        var cod = 'BANCO' + (db.orders.length + 1);
        db.orders.push({
          quando: new Date().toISOString(), codice: cod,
          clientOrderId: chiave || 'admin-' + cod,
          ritiro: b.ritiro, nome: b.nome || '(banco)', telefono: b.telefono || '',
          sede: '', note: b.note || '', articoli: b.articoli || [],
          totaleStimato: b.totaleStimato || 0, stato: 'attivo', origine: 'admin'
        });
        demoSave(db);
        return { ok: true, codice: cod };
      }

      case 'adminUpsertProduct': {
        var vp = validaProdotto(b.product);
        if (vp.error) return { ok: false, error: vp.error };
        var p = vp.product;
        // Normalised on both sides, like the Worker: otherwise demo creates a
        // duplicate exactly where production overwrites an existing row.
        var t = trovaDemo(db, p.id);
        if (t.error) return { ok: false, error: t.error };
        if (t.i >= 0) {
          // Same optimistic check as the Worker: the panel open in another tab
          // must not undo what this one just wrote.
          if (b.atteso && !stessaRiga(b.atteso, db.catalog[t.i])) {
            return { ok: false,
              error: 'il foglio è cambiato da quando hai aperto la scheda, ricarica e riprova' };
          }
          db.catalog[t.i] = p;
          demoSave(db);
          return { ok: true, updated: true };
        }
        db.catalog.push(p);
        demoSave(db);
        return { ok: true, created: true };
      }

      case 'adminSetPrice': {
        var idPr = normId(b.id);
        if (!idPr) return { ok: false, error: 'id mancante' };
        var vpr = validaPrezzo(b.prezzo);
        if (vpr.error) return { ok: false, error: vpr.error };
        var tpr = trovaDemo(db, idPr);
        if (tpr.error) return { ok: false, error: tpr.error };
        if (tpr.i < 0) return { ok: false, error: 'prodotto non trovato' };
        db.catalog[tpr.i].prezzo = vpr.valore;
        demoSave(db);
        return { ok: true, prezzo: vpr.valore };
      }

      case 'adminSetAvailability': {
        var idDisp = normId(b.id);
        if (!idDisp) return { ok: false, error: 'id mancante' };
        var td = trovaDemo(db, idDisp);
        if (td.error) return { ok: false, error: td.error };
        if (td.i < 0) return { ok: false, error: 'prodotto non trovato' };
        db.catalog[td.i].disponibile = vero(b.disponibile) ? 'SI' : 'NO';
        demoSave(db);
        return { ok: true, disponibile: db.catalog[td.i].disponibile };
      }

      case 'adminDeleteProduct': {
        var idDel = normId(b.id);
        if (!idDel) return { ok: false, error: 'id mancante' };
        var tDel = trovaDemo(db, idDel);
        if (tDel.error) return { ok: false, error: tDel.error };
        // An unknown id answered {ok:true} here and 'prodotto non trovato' in
        // production: the panel would have reported a clean delete of nothing.
        if (tDel.i < 0) return { ok: false, error: 'prodotto non trovato' };
        db.catalog.splice(tDel.i, 1);
        demoSave(db);
        return { ok: true };
      }

      case 'adminToggleOrders':
        db.ordiniAperti = !!b.aperti;
        demoSave(db);
        return { ok: true, ordiniAperti: db.ordiniAperti };

      default:
        return { ok: false, error: 'azione sconosciuta in demo' };
    }
  }

  // In demo the catalogue starts as a copy of the shipped catalog.json, mapped
  // onto the sheet's column names so both modes handle identical objects.
  function demoPrimeCatalog() {
    var db = demoLoad();
    if (db.catalog.length) return Promise.resolve();
    return fetch('catalog.json?_=' + Date.now())
      .then(function (r) { return r.json(); })
      .then(function (data) {
        db.catalog = (data.products || []).map(function (p) {
          return {
            id: p.id, nome: p.name, categoria: p.cat, unita: p.unit,
            passo: String(p.step), minimo: String(p.min),
            prezzo: p.price == null ? '' : String(p.price),
            disponibile: p.available ? 'SI' : 'NO',
            preparazioni: (p.prep || []).join(','), immagine: p.img || ''
          };
        });
        demoSave(db);
      })
      .catch(function () { /* an empty catalogue is still a usable panel */ });
  }

  /* ----------------------------------------------------------------- login */

  function entra(valorePin) {
    $('err-pin').hidden = true;
    $('btn-entra').disabled = true;
    return api('adminLogin', { pin: valorePin })
      .then(function (r) {
        if (!r || !r.ok || !r.token) throw new Error((r && r.error) || 'PIN errato');
        return r.token;
      })
      // Two-argument then on purpose: the failure handler covers the LOGIN leg
      // only. With one .catch at the end it also caught avviaPanel(), so a
      // network blip right after a correct PIN cleared the fresh token and
      // wrote "connessione" into #err-pin — which lives inside the login
      // screen, by then already hidden. The owner got a visible, empty panel,
      // no message, and a sessionStorage that still said "logged in".
      .then(function (nuovo) {
        token = nuovo;
        try { sessionStorage.setItem(SS, nuovo); } catch (e) { /* private mode */ }
        $('btn-entra').disabled = false;
        $('screen-login').hidden = true;
        $('screen-admin').hidden = false;
        return avviaPanel();
      }, function (err) {
        token = '';
        $('btn-entra').disabled = false;
        $('err-pin').textContent = String((err && err.message) || err);
        $('err-pin').hidden = false;
      });
  }

  // Resuming a stored token. A rejection here means one of two very different
  // things, and treating them alike cost the owner his session: an expired
  // token (401 `scaduta`, back to the PIN) versus one failed request on a
  // flaky shop connection, after which the token is still valid for hours.
  function riprendiSessione(salvato) {
    token = salvato;
    return api('adminOrders', { date: dataSel })
      .then(function (r) {
        if (!r || !r.ok) {
          var e = new Error((r && r.error) || 'sessione non valida');
          e.scaduta = !!(r && r.scaduta);
          throw e;
        }
        $('screen-login').hidden = true;
        $('screen-admin').hidden = false;
        return avviaPanel();
      })
      .catch(function (err) {
        if (err && err.scaduta) return;      // api() already called esci()
        // Keep the token: show the panel with a retry banner instead.
        $('screen-login').hidden = true;
        $('screen-admin').hidden = false;
        erroreCaricamento(err);
      });
  }

  function esci() {
    token = '';
    try { sessionStorage.removeItem(SS); } catch (e) { /* ignore */ }
    // Modals are position:fixed above the screens: hiding the panel alone left
    // the product sheet floating over the PIN screen, still filled in and
    // still submittable with a token that no longer existed.
    Array.prototype.forEach.call(document.querySelectorAll('.velo'), function (v) {
      v.hidden = true;
    });
    // And the state goes with it: the next person to type the PIN must not
    // inherit the previous session's catalogue, day or half-written order.
    catalogo = [];
    bozzaArticoli = [];
    pesceInModifica = null;
    ordineChiave = '';
    ordineInviato = '';
    // A request may still be in flight; its .catch will also clear these, but
    // the panel must not come back locked if the answer never arrives.
    invioPesce = false;
    invioOrdine = false;
    dataSel = oggiISO();
    ['lista-catalogo', 'ordini-attivi', 'ordini-archiviati', 'pivot', 'riepilogo-giorno']
      .forEach(function (id) { if ($(id)) svuota($(id)); });
    $('err-panel').hidden = true;
    $('screen-admin').hidden = true;
    $('screen-login').hidden = false;
    $('in-pin').value = '';
  }

  // A failed data load must say so INSIDE the panel it left empty, with a way
  // to retry. An expired session is the one case that belongs on the login
  // screen, because api() has already sent us back there.
  function erroreCaricamento(err) {
    if (err && err.scaduta) {
      $('err-pin').textContent = String(err.message);
      $('err-pin').hidden = false;
      return;
    }
    $('err-panel-testo').textContent = String((err && (err.error || err.message)) || err) ||
      'Non riesco a caricare i dati.';
    $('err-panel').hidden = false;
  }

  /* ------------------------------------------------------------ orders tab */

  // Turns a {ok:false,error} answer into a rejection: a refusal from the server
  // and a dead connection are the same event for the owner, so they take the
  // same path to the same banner instead of one alert and one empty screen.
  function rispostaErrore(r) {
    var e = new Error((r && r.error) || 'risposta non valida dal server');
    e.scaduta = !!(r && r.scaduta);
    return e;
  }

  // The reload that follows a successful write is a DIFFERENT event from the
  // write. Chained into the same .catch, its failure was announced with the
  // same sentence — "non riesco a parlare col server" — on a write that had
  // already landed: the owner saw «Esaurisci» still on the row, concluded the
  // fish was still on sale, and could undo a change that went through. So the
  // reload reports itself, in the banner that carries «Riprova», and the
  // button goes back to usable because the row on screen is now stale.
  function dopoScrittura(promessa, btn) {
    return promessa.catch(function (err) {
      if (btn) btn.disabled = false;
      erroreCaricamento(err);
    });
  }

  function caricaGiorno() {
    $('in-data').value = dataSel;
    return api('adminOrders', { date: dataSel }).then(function (r) {
      if (!r || !r.ok) throw rispostaErrore(r);
      $('err-panel').hidden = true;
      $('sw-ordini').checked = !!r.ordiniAperti;
      var attivi = r.orders.filter(function (o) { return o.stato !== 'archiviato'; });
      var arch = r.orders.filter(function (o) { return o.stato === 'archiviato'; });
      disegnaRiepilogo(attivi);
      disegnaOrdini($('ordini-attivi'), attivi, false);
      disegnaOrdini($('ordini-archiviati'), arch, true);
    });
  }

  function disegnaRiepilogo(attivi) {
    var box = $('riepilogo-giorno');
    svuota(box);
    var tot = attivi.reduce(function (s, o) { return s + (Number(o.totaleStimato) || 0); }, 0);
    var pezzi = attivi.reduce(function (s, o) { return s + (o.articoli || []).length; }, 0);
    var h = document.createElement('div');
    h.className = 'data-titolo';
    h.textContent = etichettaData(dataSel);
    box.appendChild(h);
    var s = document.createElement('div');
    s.className = 'data-numeri';
    s.textContent = attivi.length + (attivi.length === 1 ? ' ordine attivo' : ' ordini attivi') +
                    ' · ' + pezzi + (pezzi === 1 ? ' articolo' : ' articoli') +
                    ' · ' + euro(tot) + ' stimati';
    box.appendChild(s);
  }

  function disegnaOrdini(box, lista, archiviati) {
    svuota(box);
    if (!lista.length) {
      var v = document.createElement('p');
      v.className = 'aiuto';
      v.textContent = archiviati ? 'Nessun ordine archiviato per questo giorno.'
                                 : 'Nessun ordine attivo per questo giorno.';
      box.appendChild(v);
      return;
    }
    lista.forEach(function (o) {
      var card = document.createElement('div');
      card.className = 'ordine' + (archiviati ? ' archiviato' : '');

      var top = document.createElement('div');
      top.className = 'ordine-top';
      // Labelled, not just bold: the code is what the customer reads out at the
      // counter, so it has to be unmistakable at a glance.
      var et = document.createElement('span');
      et.className = 'codice-et';
      et.textContent = 'Codice';
      top.appendChild(et);
      var cod = document.createElement('b');
      cod.className = 'codice-val';
      cod.textContent = o.codice;
      top.appendChild(cod);
      if (o.origine === 'admin') {
        var tag = document.createElement('span');
        tag.className = 'tag';
        tag.textContent = 'banco';
        top.appendChild(tag);
      }
      var tot = document.createElement('span');
      tot.className = 'ordine-tot';
      tot.textContent = euro(o.totaleStimato);
      top.appendChild(tot);
      card.appendChild(top);

      var chi = document.createElement('div');
      chi.className = 'ordine-chi';
      chi.textContent = o.nome + (o.telefono ? ' · ' + o.telefono : '');
      card.appendChild(chi);

      var ul = document.createElement('ul');
      ul.className = 'ordine-righe';
      (o.articoli || []).forEach(function (a) {
        var li = document.createElement('li');
        li.textContent = numIt(a.qta) + ' ' + etichettaUnita(a.unita) + ' — ' + a.nome +
                         (a.prep ? ' (' + a.prep + ')' : '');
        ul.appendChild(li);
      });
      card.appendChild(ul);

      if (o.note) {
        var n = document.createElement('div');
        n.className = 'ordine-note';
        n.textContent = '📝 ' + o.note;
        card.appendChild(n);
      }

      var btn = document.createElement('button');
      btn.className = 'cta mini' + (archiviati ? ' vuota' : '');
      btn.textContent = archiviati ? 'Riattiva' : 'Archivia';
      // Every disabled-then-call button needs the .catch: without it one
      // instant of missing network left the button grey for good, with nothing
      // on screen to say why. And the RELOAD gets its own .catch, or a write
      // that landed is announced as a write that failed — see dopoScrittura().
      btn.onclick = function () {
        btn.disabled = true;
        api('adminArchive', { codice: o.codice, archiviato: !archiviati })
          .then(function (r) {
            if (!r || !r.ok) throw rispostaErrore(r);
            return dopoScrittura(caricaGiorno(), btn);
          })
          .catch(function (err) {
            btn.disabled = false;
            if (err && err.scaduta) return;      // the panel is gone: esci() ran
            mostraErrore(err);
          });
      };
      card.appendChild(btn);

      box.appendChild(card);
    });
  }

  /* ------------------------------------------------------------- pivot tab */

  function caricaPivot() {
    return api('adminPivot', { from: oggiISO(), days: 3 }).then(function (r) {
      if (!r || !r.ok) throw rispostaErrore(r);
      $('err-panel').hidden = true;
      var box = $('pivot');
      svuota(box);
      if (!r.days.length) {
        var v = document.createElement('p');
        v.className = 'aiuto';
        v.textContent = 'Nessuna prenotazione nei prossimi giorni.';
        box.appendChild(v);
        return;
      }
      r.days.forEach(function (g) {
        var sez = document.createElement('div');
        sez.className = 'pivot-giorno';

        var h = document.createElement('h3');
        h.textContent = etichettaData(g.data);
        sez.appendChild(h);

        var sub = document.createElement('div');
        sub.className = 'data-numeri';
        sub.textContent = g.ordini + (g.ordini === 1 ? ' ordine' : ' ordini');
        sez.appendChild(sub);

        var tb = document.createElement('table');
        tb.className = 'tabella';
        var thead = document.createElement('thead');
        thead.innerHTML = '<tr><th>Pesce</th><th class="num">Da comprare</th></tr>';
        tb.appendChild(thead);
        var tbody = document.createElement('tbody');
        g.pesci.forEach(function (p) {
          var tr = document.createElement('tr');
          var td1 = document.createElement('td');
          td1.textContent = p.nome;
          var td2 = document.createElement('td');
          td2.className = 'num';
          td2.textContent = numIt(p.qta) + ' ' + etichettaUnita(p.unita);
          tr.appendChild(td1); tr.appendChild(td2);
          tbody.appendChild(tr);
        });
        tb.appendChild(tbody);
        sez.appendChild(tb);
        box.appendChild(sez);
      });
    });
  }

  /* --------------------------------------------------------- catalogue tab */

  function caricaCatalogo() {
    return api('adminCatalog', {}).then(function (r) {
      if (!r || !r.ok) throw rispostaErrore(r);
      $('err-panel').hidden = true;
      catalogo = r.products || [];
      disegnaCatalogo();
      riempiSelectPesci();
    });
  }

  function disegnaCatalogo() {
    var box = $('lista-catalogo');
    svuota(box);
    var note = {};
    (CFG.categorie || []).forEach(function (c) {
      note[c.id] = true;
      var pesci = catalogo.filter(function (p) { return p.categoria === c.id; });
      if (!pesci.length) return;
      var h = document.createElement('h3');
      h.className = 'sezione';
      h.textContent = c.icon + ' ' + c.nome;
      box.appendChild(h);
      pesci.forEach(function (p) { disegnaRigaPesce(p, box); });
    });

    // Products whose category is not in config.js — a `molluschi` typed into
    // the sheet by hand. They used to be dropped here without a word: the
    // owner could not correct, sell out or delete them, while the counter
    // order select listed them as if nothing were wrong.
    var orfani = catalogo.filter(function (p) { return !note[p.categoria]; });
    if (orfani.length) {
      var ho = document.createElement('h3');
      ho.className = 'sezione';
      ho.textContent = '⚠️ Altre categorie';
      box.appendChild(ho);
      var nota = document.createElement('p');
      nota.className = 'aiuto';
      nota.textContent = 'Questi prodotti hanno una categoria che il sito non conosce: ' +
        'non appaiono sul sito, ma si possono ancora mettere in un ordine al banco. ' +
        'Apri «Modifica» e scegli una categoria dall\'elenco.';
      box.appendChild(nota);
      orfani.forEach(function (p) { disegnaRigaPesce(p, box); });
    }

    if (!catalogo.length) {
      var v = document.createElement('p');
      v.className = 'aiuto';
      v.textContent = 'Catalogo vuoto.';
      box.appendChild(v);
    }
  }

  /* Changing prices is THE daily job: the owner retypes a handful every morning
   * before opening. Through the product sheet that is four taps per fish — tab,
   * «Modifica», type, «Salva» — times thirty-four fish, on a phone, at seven in
   * the morning. So the price is editable right in the list, one field per row,
   * and only that field travels (adminSetPrice writes column G alone).
   *
   * The list is NOT redrawn after a save: the owner is working his way down it
   * and a redraw would throw away his scroll position and the focus he is about
   * to type into. The in-memory copy is updated instead, which is also what
   * keeps the optimistic-concurrency check of the full form correct. */
  function disegnaPrezzoRapido(p) {
    var riga = document.createElement('div');
    riga.className = 'prezzo-rapido';

    var campo = document.createElement('input');
    campo.type = 'text';
    campo.inputMode = 'decimal';
    campo.className = 'prezzo-campo';
    campo.placeholder = 'del giorno';
    campo.setAttribute('aria-label', 'Prezzo di ' + p.nome);
    // Shown as the sheet holds it when it is not a clean number, so the field
    // says what the sheet says instead of a reformatted guess.
    campo.value = numeroStretto(p.prezzo) != null ? numIt(numeroStretto(p.prezzo))
                : String(p.prezzo == null ? '' : p.prezzo);
    var partenza = campo.value;
    riga.appendChild(campo);

    var unita = document.createElement('span');
    unita.className = 'prezzo-unita';
    unita.textContent = '€/' + etichettaUnita(p.unita);
    riga.appendChild(unita);

    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'cta mini prezzo-salva';
    btn.textContent = 'Salva';
    btn.disabled = true;
    btn.setAttribute('aria-label', 'Salva il prezzo di ' + p.nome);
    riga.appendChild(btn);

    var esito = document.createElement('span');
    esito.className = 'prezzo-esito';
    esito.setAttribute('role', 'status');      // read out by a screen reader
    riga.appendChild(esito);

    var cambiato = function () {
      btn.disabled = campo.value.trim() === partenza.trim();
      esito.textContent = '';
    };
    campo.oninput = cambiato;

    var salva = function () {
      var v = validaPrezzo(campo.value);
      if (v.error) {
        esito.textContent = '';
        return mostraErrore({ error: v.error });
      }
      btn.disabled = true;
      campo.disabled = true;
      esito.textContent = '…';
      api('adminSetPrice', { id: p.id, prezzo: v.valore })
        .then(function (res) {
          if (!res || !res.ok) throw rispostaErrore(res);
          campo.disabled = false;
          // The sheet now holds this: keep the in-memory product in step, or the
          // next full save would send a stale price back as `atteso`.
          p.prezzo = res.prezzo == null ? v.valore : res.prezzo;
          campo.value = numeroStretto(p.prezzo) != null
            ? numIt(numeroStretto(p.prezzo)) : String(p.prezzo);
          partenza = campo.value;
          esito.textContent = '✓';
          btn.disabled = true;
        })
        .catch(function (err) {
          campo.disabled = false;
          btn.disabled = false;
          esito.textContent = '';
          if (err && err.scaduta) return;      // the panel is gone: esci() ran
          mostraErrore(err);
        });
    };

    btn.onclick = salva;
    // Enter saves: this input is not inside a form, so nothing else would.
    campo.onkeydown = function (e) {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      if (!btn.disabled) salva();
    };
    return riga;
  }

  function disegnaRigaPesce(p, box) {
    var r = document.createElement('div');
    r.className = 'pesce-riga' + (vero(p.disponibile) ? '' : ' non-disp');

    var info = document.createElement('div');
    info.className = 'info';
    var nome = document.createElement('div');
    nome.className = 'nome';
    nome.textContent = p.nome + (vero(p.disponibile) ? '' : ' · NON DISPONIBILE');
    info.appendChild(nome);
    info.appendChild(disegnaPrezzoRapido(p));
    r.appendChild(info);

    // The worst of the silently-dead buttons: with no .catch the owner saw
    // "Esaurisci" go grey, believed the sea bream was off the board, and the
    // site kept selling it all morning.
    //
    // One field, not the whole product: this used to send back the row as the
    // last catalogue load saw it, so a price the owner had meanwhile changed in
    // the sheet from his phone came back to its old value. The panel does not
    // poll, so that copy can be hours old.
    // The three actions share one row of their own, so the price field above
    // keeps its width whatever the product name is.
    var azioni = document.createElement('div');
    azioni.className = 'azioni';

    var sw = document.createElement('button');
    sw.className = 'cta mini vuota';
    sw.textContent = vero(p.disponibile) ? 'Esaurisci' : 'Rimetti';
    sw.onclick = function () {
      sw.disabled = true;
      api('adminSetAvailability', { id: p.id, disponibile: vero(p.disponibile) ? 'NO' : 'SI' })
        .then(function (res) {
          if (!res || !res.ok) throw rispostaErrore(res);
          return dopoScrittura(caricaCatalogo(), sw);
        })
        .catch(function (err) {
          sw.disabled = false;
          if (err && err.scaduta) return;
          mostraErrore(err);
        });
    };
    azioni.appendChild(sw);

    var ed = document.createElement('button');
    ed.className = 'cta mini';
    ed.textContent = 'Modifica';
    ed.onclick = function () { apriPesce(p); };
    azioni.appendChild(ed);

    var del = document.createElement('button');
    del.className = 'cta mini pericolo';
    del.textContent = '✕';
    del.setAttribute('aria-label', 'Rimuovi ' + p.nome);
    del.onclick = function () {
      if (!confirm('Rimuovere "' + p.nome + '" dal catalogo?')) return;
      del.disabled = true;
      api('adminDeleteProduct', { id: p.id })
        .then(function (res) {
          if (!res || !res.ok) throw rispostaErrore(res);
          // The product IS gone: leaving ✕ armed would only earn a second tap
          // and a "prodotto non trovato" on something still drawn on screen.
          return dopoScrittura(caricaCatalogo(), null);
        })
        .catch(function (err) {
          del.disabled = false;
          if (err && err.scaduta) return;
          mostraErrore(err);
        });
    };
    azioni.appendChild(del);

    r.appendChild(azioni);
    box.appendChild(r);
  }

  function apriPesce(p) {
    if (invioPesce) return;         // a save is in flight: do not reset under it
    $('btn-salva-pesce').disabled = false;
    pesceInModifica = p || null;
    $('titolo-pesce').textContent = p ? 'Modifica pesce' : 'Nuovo pesce';
    $('err-pesce').hidden = true;
    var sel = $('p-cat');
    svuota(sel);
    (CFG.categorie || []).forEach(function (c) {
      var o = document.createElement('option');
      o.value = c.id;
      o.textContent = c.icon + ' ' + c.nome;
      sel.appendChild(o);
    });
    $('p-nome').value = p ? p.nome : '';
    $('p-id').value = p ? p.id : '';
    $('p-id').readOnly = !!p;      // the id is the sheet key: changing it would orphan the row

    // Assigning a value with no matching <option> leaves a select EMPTY, and
    // saving then wrote an empty category or an empty unit: editing a product
    // the sheet holds as `unita:"Kg"` used to blank its unit. So anything out
    // of the list gets its own, flagged option — visible, kept, fixable.
    var cat = p ? String(p.categoria || '') : ((CFG.categorie[0] && CFG.categorie[0].id) || '');
    if (cat && !opzioneEsiste(sel, cat)) {
      aggiungiOpzione(sel, cat, '⚠️ ' + cat + ' (fuori elenco)');
    }
    sel.value = cat;

    var selU = $('p-unita');
    togliOpzioniExtra(selU);
    var unita = p ? String(p.unita || 'kg').trim().toLowerCase() : 'kg';
    if (!opzioneEsiste(selU, unita)) {
      aggiungiOpzione(selU, unita, '⚠️ ' + unita + ' (non valida)');
    }
    selU.value = unita;
    unitaPrec = unita;

    // A price the sheet holds as free text ("12,50 €") is shown AS IS, not
    // silently reformatted into 12,5: the field has to say what the sheet says,
    // and saving then refuses it where the owner can see the field.
    $('p-prezzo').value = !p ? ''
      : numeroStretto(p.prezzo) != null ? numIt(numeroStretto(p.prezzo))
      : String(p.prezzo == null ? '' : p.prezzo);
    // Step and minimum follow the unit: 0,5 is right for a kilo and wrong for
    // a box. A new product used to get 0,5 whatever the unit, so "Ostriche a
    // confezione" shipped with a step of half a box.
    $('p-passo').value = p ? p.passo : passoDefault(unita);
    $('p-minimo').value = p ? p.minimo : passoDefault(unita);
    $('p-prep').value = p ? (p.preparazioni || '') : '';
    $('p-disp').checked = p ? vero(p.disponibile) : true;
    $('velo-pesce').hidden = false;
  }

  // Only overwrites a value the owner has not deliberately changed — empty, or
  // still the previous unit's default. A hand-picked 0,25 kg step survives a
  // trip through the unit select.
  function cambiaUnita() {
    var nuova = $('p-unita').value;
    var prec = unitaPrec;
    unitaPrec = nuova;
    if (nuova === prec) return;
    ['p-passo', 'p-minimo'].forEach(function (id) {
      var v = $(id).value.trim();
      if (v === '' || numero(v) === numero(passoDefault(prec))) {
        $(id).value = passoDefault(nuova);
      }
    });
  }

  function errorePesce(msg) {
    $('err-pesce').textContent = msg;
    $('err-pesce').hidden = false;
  }

  function salvaPesce(e) {
    e.preventDefault();
    var nome = $('p-nome').value.trim();
    var id = normId($('p-id').value);
    if (nome.length < 2 || !id) return errorePesce('Serve almeno nome e id.');

    // Normalised on BOTH sides. Comparing the normalised new id against the
    // RAW ids of the sheet meant that with an "Orata " already in the catalogue
    // — capital letter or trailing space, it is typed by hand every morning —
    // creating "orata" passed without a warning, and the Worker, which does
    // normalise both sides, then OVERWROTE the sea bream's row: price,
    // preparations and picture gone.
    var scontro = catalogo.filter(function (p) { return normId(p.id) === id; })[0];
    if (scontro && (!pesceInModifica || normId(pesceInModifica.id) !== id)) {
      return errorePesce('Esiste già un pesce con id "' + id + '" (' + scontro.nome + ').');
    }

    var unita = $('p-unita').value;
    if (UNITA.indexOf(unita) < 0) {
      return errorePesce('Scegli un\'unità valida: al kg, a pezzo o a confezione.');
    }
    if (!$('p-cat').value) return errorePesce('Scegli una categoria.');

    // Typed-in numbers are checked HERE rather than coerced: the owner is
    // looking at the field and can fix it. validaProdotto/cleanProduct stay
    // forgiving on purpose, because they also run on rows the sheet already
    // holds — see the comment in lib.js.
    var passo = numeroStretto($('p-passo').value);
    var minimo = numeroStretto($('p-minimo').value);
    if (($('p-passo').value.trim() && passo === null) ||
        ($('p-minimo').value.trim() && minimo === null)) {
      return errorePesce('Passo e minimo devono essere numeri, per esempio 0,5.');
    }
    if ($('p-prezzo').value.trim() && numeroStretto($('p-prezzo').value) === null) {
      return errorePesce('Il prezzo deve essere un numero (12,50) o vuoto per «prezzo del giorno».');
    }
    if (unita !== 'kg' && ((passo !== null && passo !== Math.floor(passo)) ||
                           (minimo !== null && minimo !== Math.floor(minimo)))) {
      return errorePesce('A pezzo e a confezione passo e minimo devono essere numeri interi.');
    }

    var v = validaProdotto({
      id: id, nome: nome, categoria: $('p-cat').value, unita: unita,
      passo: $('p-passo').value, minimo: $('p-minimo').value,
      prezzo: $('p-prezzo').value,
      disponibile: $('p-disp').checked ? 'SI' : 'NO',
      preparazioni: $('p-prep').value,
      immagine: pesceInModifica ? (pesceInModifica.immagine || '') : ''
    });
    if (v.error) return errorePesce(v.error);

    var btn = $('btn-salva-pesce');
    invioPesce = true;
    inizioInvio(btn);
    // `atteso` is the row as it was when the sheet opened. The save replaces
    // all ten columns, so the Worker compares before writing and refuses if
    // the sheet changed meanwhile: otherwise a price raised from the phone at
    // 9:00 goes back to its old value when this form is saved at 9:10.
    api('adminUpsertProduct', { product: v.product, atteso: pesceInModifica || null })
      .then(function (r) {
        if (!r || !r.ok) throw rispostaErrore(r);
        invioPesce = false;
        fineInvio(btn);
        $('velo-pesce').hidden = true;
        return dopoScrittura(caricaCatalogo(), null);
      })
      .catch(function (err) {
        invioPesce = false;
        fineInvio(btn);
        if (err && err.scaduta) return;      // the panel is gone: esci() ran
        // If the sheet is no longer on screen the message must not be written
        // into it: nobody would read it.
        if ($('velo-pesce').hidden) return mostraErrore(err);
        errorePesce(String((err && (err.error || err.message)) || 'salvataggio fallito'));
      });
  }

  /* ------------------------------------------------------- counter order */

  function riempiSelectPesci() {
    var sel = $('o-pesce');
    if (!sel) return;
    svuota(sel);
    catalogo.forEach(function (p) {
      var o = document.createElement('option');
      o.value = p.id;
      o.textContent = p.nome + ' (' + etichettaUnita(p.unita) + ')';
      sel.appendChild(o);
    });
  }

  function apriOrdine() {
    if (invioOrdine) return;        // a submit is in flight: do not reset under it
    bozzaArticoli = [];
    // One key per draft, minted here and kept until the order lands: a retap
    // after a lost response then returns the first code instead of writing a
    // second order. Same contract as the customer app's chiaveIdempotenza().
    ordineChiave = 'admin-' + uuid();
    ordineInviato = '';
    $('btn-registra-ordine').disabled = false;
    $('o-nome').value = '';
    $('o-tel').value = '';
    $('o-note').value = '';
    $('o-qta').value = '';
    $('o-data').value = dataSel;
    $('err-ordine').hidden = true;
    disegnaBozza();
    $('velo-ordine').hidden = false;
  }

  function disegnaBozza() {
    var box = $('o-righe');
    svuota(box);
    if (!bozzaArticoli.length) {
      var v = document.createElement('p');
      v.className = 'aiuto';
      v.textContent = 'Nessun articolo.';
      box.appendChild(v);
      return;
    }
    bozzaArticoli.forEach(function (a, i) {
      var r = document.createElement('div');
      r.className = 'bozza-riga';
      var t = document.createElement('span');
      t.textContent = numIt(a.qta) + ' ' + etichettaUnita(a.unita) + ' — ' + a.nome;
      r.appendChild(t);
      var x = document.createElement('button');
      x.type = 'button';
      x.className = 'cta mini pericolo';
      x.textContent = '✕';
      x.onclick = function () { bozzaArticoli.splice(i, 1); disegnaBozza(); };
      r.appendChild(x);
      box.appendChild(r);
    });
  }

  function erroreOrdine(msg) {
    $('err-ordine').textContent = msg;
    $('err-ordine').hidden = false;
  }

  // Said out loud, every refusal. Typing "mezzo chilo" in the quantity box used
  // to do nothing at all: no line, no message, and the owner tapping again.
  function aggiungiRiga() {
    var p = catalogo.filter(function (x) { return x.id === $('o-pesce').value; })[0];
    var q = numero($('o-qta').value);
    if (!p) return erroreOrdine('Scegli un pesce dall\'elenco.');
    if (q === null) return erroreOrdine('Scrivi la quantità in cifre, per esempio 0,5.');
    if (q <= 0) return erroreOrdine('La quantità deve essere maggiore di zero.');
    if (q > MAX_QTA) return erroreOrdine('Quantità troppo alta: il massimo è ' + MAX_QTA + '.');
    if (bozzaArticoli.length >= MAX_ARTICOLI) {
      return erroreOrdine('Troppi articoli in un solo ordine: il massimo è ' + MAX_ARTICOLI + '.');
    }
    $('err-ordine').hidden = true;
    bozzaArticoli.push({ id: p.id, nome: p.nome, qta: q, unita: p.unita, prep: '',
                         prezzoUnitario: numero(p.prezzo) });
    $('o-qta').value = '';
    disegnaBozza();
  }

  // What the current key was used for. Change any of it and this is a
  // different order, not a retry.
  function improntaBozza() {
    return JSON.stringify([
      $('o-data').value, $('o-nome').value.trim(), $('o-tel').value.trim(),
      $('o-note').value.trim(),
      bozzaArticoli.map(function (a) { return [a.id, a.qta, a.unita, a.prep]; })
    ]);
  }

  function salvaOrdine(e) {
    e.preventDefault();
    if (invioOrdine) return;
    var v = validaArticoli(bozzaArticoli);
    if (v.error) return erroreOrdine(v.error);

    var tot = bozzaArticoli.reduce(function (s, a) {
      return s + (a.prezzoUnitario || 0) * a.qta;
    }, 0);

    // The key makes a RETRY safe; it must not make a CHANGED draft unsendable.
    // The Worker answers a known key with the first code and writes nothing —
    // so after a failed attempt, adding the forgotten line of prawns and
    // tapping again would have shown "Ordine registrato" for an order that in
    // the sheet holds only the sea bream. The prawns would be gone, silently.
    // A modified draft therefore gets a new key.
    var impronta = improntaBozza();
    if (!ordineChiave || (ordineInviato && ordineInviato !== impronta)) {
      ordineChiave = 'admin-' + uuid();
    }
    ordineInviato = impronta;

    // Locked while in flight, and a .catch at the end. Without either, a lost
    // response left the modal open, the cart intact and no message: the owner
    // retapped, got a SECOND order, and the modal showed only the second code
    // — the first stayed in the sheet and in the shopping list with a code
    // written on no parcel.
    var btn = $('btn-registra-ordine');
    invioOrdine = true;
    inizioInvio(btn);
    api('adminAddOrder', {
      clientOrderId: ordineChiave,
      ritiro: $('o-data').value || dataSel,
      nome: $('o-nome').value.trim(), telefono: $('o-tel').value.trim(),
      note: $('o-note').value.trim(), articoli: bozzaArticoli, totaleStimato: tot
    })
      .then(function (r) {
        if (!r || !r.ok) throw rispostaErrore(r);
        invioOrdine = false;
        fineInvio(btn);
        ordineChiave = '';            // landed: the next draft is a new order
        ordineInviato = '';
        $('velo-ordine').hidden = true;
        dataSel = $('o-data').value || dataSel;
        // Show the code back: the owner has to write it on the parcel, and an
        // order registered without ever seeing its code is useless at the
        // counter. `ripetuto` means the Worker recognised the key and wrote
        // NOTHING: saying "Ordine registrato" there would be a lie.
        if (r.codice) mostraCodice(r.codice, !!r.ripetuto);
        return dopoScrittura(Promise.all([caricaGiorno(), caricaPivot()]), null);
      })
      .catch(function (err) {
        invioOrdine = false;
        fineInvio(btn);
        if (err && err.scaduta) return;      // the panel is gone: esci() ran
        if ($('velo-ordine').hidden) return mostraErrore(err);
        erroreOrdine(String((err && (err.error || err.message)) || 'salvataggio fallito'));
      });
  }

  /* ------------------------------------------------------------------ misc */

  // Takes a {ok:false,error} answer OR a rejected Error: every handler has to
  // cope with both, and the owner needs the same Italian sentence either way.
  function mostraErrore(x) {
    alert((x && (x.error || x.message)) || 'Errore di comunicazione col server.');
  }

  function mostraCodice(codice, ripetuto) {
    $('titolo-codice').textContent = ripetuto ? 'Era già registrato' : 'Ordine registrato';
    $('nota-codice').textContent = ripetuto
      ? 'Questo invio era già arrivato: nel foglio non è stato aggiunto niente e ' +
        'questo è il codice di quella volta. Controlla la lista del giorno.'
      : 'Scrivi questo codice sul pacco.';
    $('codice-nuovo').textContent = codice;
    $('velo-codice').hidden = false;
  }

  function cambiaTab(nome) {
    ['ordini', 'spesa', 'catalogo'].forEach(function (t) {
      $('pane-' + t).hidden = t !== nome;
    });
    Array.prototype.forEach.call(document.querySelectorAll('[data-tab]'), function (b) {
      b.setAttribute('aria-selected', String(b.getAttribute('data-tab') === nome));
    });
    $('titolo-admin').textContent = nome === 'ordini' ? 'Ordini'
                                  : nome === 'spesa' ? 'Lista della spesa' : 'Catalogo';
    if (nome === 'spesa') caricaPivot().catch(erroreCaricamento);
    if (nome === 'catalogo') caricaCatalogo().catch(erroreCaricamento);
  }

  // Resolves even when a load fails: the banner says what happened and offers
  // "Riprova", so no caller is left guessing whether the panel is populated.
  function avviaPanel() {
    return caricaCatalogo().then(caricaGiorno).then(caricaPivot)
      .catch(erroreCaricamento);
  }

  function collega() {
    $('form-pin').onsubmit = function (e) {
      e.preventDefault();
      entra($('in-pin').value.trim());
    };
    $('btn-esci').onclick = esci;
    $('btn-riprova').onclick = function () {
      $('err-panel').hidden = true;
      avviaPanel();
    };

    Array.prototype.forEach.call(document.querySelectorAll('[data-tab]'), function (b) {
      b.onclick = function () { cambiaTab(b.getAttribute('data-tab')); };
    });

    var vaiAlGiorno = function () { caricaGiorno().catch(erroreCaricamento); };
    $('in-data').onchange = function () { dataSel = $('in-data').value || oggiISO(); vaiAlGiorno(); };
    $('giorno-prec').onclick = function () { dataSel = spostaGiorno(dataSel, -1); vaiAlGiorno(); };
    $('giorno-succ').onclick = function () { dataSel = spostaGiorno(dataSel, 1); vaiAlGiorno(); };
    $('btn-oggi').onclick = function () { dataSel = oggiISO(); vaiAlGiorno(); };

    // Reverted on failure: a switch that stays where it was tapped is a lie
    // about whether the site is still taking orders. (Assigning .checked does
    // not fire change, so this cannot loop.)
    $('sw-ordini').onchange = function () {
      var aperti = $('sw-ordini').checked;
      api('adminToggleOrders', { aperti: aperti })
        .then(function (r) { if (!r || !r.ok) throw rispostaErrore(r); })
        .catch(function (err) {
          $('sw-ordini').checked = !aperti;
          mostraErrore(err);
        });
    };

    $('btn-nuovo-pesce').onclick = function () { apriPesce(null); };
    $('form-pesce').onsubmit = salvaPesce;
    $('p-unita').onchange = cambiaUnita;
    $('btn-annulla-pesce').onclick = function () { if (!invioPesce) $('velo-pesce').hidden = true; };

    $('btn-chiudi-codice').onclick = function () { $('velo-codice').hidden = true; };

    $('btn-nuovo-ordine').onclick = apriOrdine;
    $('btn-add-riga').onclick = aggiungiRiga;
    $('form-ordine-admin').onsubmit = salvaOrdine;
    $('btn-annulla-ordine').onclick = function () { if (!invioOrdine) $('velo-ordine').hidden = true; };

    // Tapping the backdrop closes a sheet; tapping inside must not. And a
    // sheet with a submit in flight does not close at all: the dark strip above
    // the sheet is a wide target, and an impatient tap there used to throw away
    // both the message and the idempotency key.
    Array.prototype.forEach.call(document.querySelectorAll('.velo'), function (v) {
      v.onclick = function (e) {
        if (e.target !== v) return;
        if (v.id === 'velo-pesce' && invioPesce) return;
        if (v.id === 'velo-ordine' && invioOrdine) return;
        v.hidden = true;
      };
    });
  }

  function avvia() {
    $('barra-demo-admin').hidden = !DEMO;
    collega();
    var prep = DEMO ? demoPrimeCatalog() : Promise.resolve();
    prep.then(function () {
      // Demo mode has no real PIN to check, so skip straight in.
      if (DEMO) {
        $('screen-login').hidden = true;
        $('screen-admin').hidden = false;
        return avviaPanel();
      }
      var salvato = '';
      try { salvato = sessionStorage.getItem(SS) || ''; } catch (e) { /* ignore */ }
      if (salvato) return riprendiSessione(salvato);
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', avvia);
  else avvia();
})();
