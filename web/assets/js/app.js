/* Pescheria da Franchino — customer app.
 * Vanilla JS, no build step. UI copy is Italian on purpose (customer facing),
 * code and comments are English.
 *
 * Catalogue read path : gviz CSV straight from the public sheet (~200ms), or
 *                       ./catalog.json when no sheet is configured (demo mode).
 * Order  write path   : POST to the Apps Script /exec with Content-Type
 *                       text/plain, which is the only shape that avoids a CORS
 *                       preflight Apps Script cannot answer.
 */
(function () {
  'use strict';

  var CFG = window.FRANCHINO_CONFIG;
  var LS = { cart: 'franchino.cart.v1', cliente: 'franchino.cliente.v1',
             last: 'franchino.lastOrderAt.v1', chiave: 'franchino.chiaveOrdine.v1',
             // Shared with admin.js: in demo mode the owner panel IS the server.
             demo: 'franchino.demoAdmin.v1' };

  var catalogo = { prodotti: [], categorie: CFG.categorie, prepOptions: {}, priceDemo: false };
  var carrello = [];            // [{ pid, qty, prep }] — one line per product
  var catAttiva = null;
  var schermataAttuale = 'home';
  var invioInCorso = false;

  // Set by the first real keystroke or tap. Used to tell a bot (fills the
  // honeypot, never interacts) from a password manager (fills it, then the
  // human types). Headless bots do not generate these events.
  var interazioneUmana = false;

  // Answer of the Worker's ping. The owner's switch lives server-side, so until
  // the ping comes back the site assumes it is open — see sondaOrdini().
  var ordiniChiusiServer = false;

  /* ------------------------------------------------------------------ utils */

  var $ = function (id) { return document.getElementById(id); };

  function euro(n) {
    return (n || 0).toLocaleString('it-IT', { style: 'currency', currency: 'EUR' });
  }

  function numIt(n) {
    return Number(n).toLocaleString('it-IT', { maximumFractionDigits: 2 });
  }

  function etichettaUnita(unit) {
    return unit === 'kg' ? 'kg' : unit === 'pz' ? 'pz' : 'conf.';
  }

  function qtaTesto(qty, unit) {
    return numIt(qty) + ' ' + etichettaUnita(unit);
  }

  function prezzoProdotto(p) {
    if (p.price == null) return 'prezzo del giorno';
    return euro(p.price) + '/' + etichettaUnita(p.unit);
  }

  function iconaCategoria(catId) {
    var c = catalogo.categorie.filter(function (x) { return x.id === catId; })[0];
    return c ? c.icon : '🐟';
  }

  function prodotto(pid) {
    return catalogo.prodotti.filter(function (p) { return p.id === pid; })[0];
  }

  /* L'immagine di un prodotto, con tre livelli di riserva dietro.
   *
   * Un <picture> invece di un <img>: il foglio contiene UN nome (orata.jpg) e
   * il browser sceglie da sé fra WebP e JPEG. WebP pesa la metà su queste foto
   * — ghiaccio tritato, tutto dettaglio fine, 80 KB contro 164 — ma chi ha un
   * telefono che non lo legge deve ricevere una fotografia, non un disegno.
   *
   * Poi: l'illustrazione .svg con lo stesso nome, che resta nel repo. Serve
   * mentre le foto arrivano una alla volta, e il giorno che il titolare
   * aggiunge un pesce dal pannello senza avere la foto. Il disegno giusto vale
   * la riga in più, perché l'emoji della categoria è la stessa per sedici
   * prodotti: «🐟» non distingue un'alice da un branzino.
   *
   * Dentro un <picture> il browser NON prova la sorgente successiva quando
   * quella scelta risponde 404 — sceglie per tipo supportato, non per
   * esistenza. Quindi il <source> webp va rimosso a mano prima di ripiegare,
   * o continuerebbe a vincere lui.
   */
  function immagineProdotto(p, alt, contenitore, pigra) {
    var base = 'assets/img/products/';
    var nudo = String(p.img).replace(/\.[a-z0-9]+$/i, '');
    var pic = document.createElement('picture');

    var sorgente = document.createElement('source');
    sorgente.type = 'image/webp';
    sorgente.srcset = base + nudo + '.webp';
    pic.appendChild(sorgente);

    var im = document.createElement('img');
    im.src = base + p.img;
    im.alt = alt;
    if (pigra) im.loading = 'lazy';
    im.onerror = function () {
      if (!im.getAttribute('data-riserva')) {
        im.setAttribute('data-riserva', '1');
        if (sorgente.parentNode) sorgente.parentNode.removeChild(sorgente);
        im.src = base + nudo + '.svg';
        return;      // una sola riprova: un .svg mancante girerebbe a vuoto
      }
      contenitore.textContent = iconaCategoria(p.cat);
    };
    pic.appendChild(im);
    return pic;
  }

  function leggiLS(key, fallback) {
    try {
      var v = localStorage.getItem(key);
      return v ? JSON.parse(v) : fallback;
    } catch (e) { return fallback; }
  }

  function scriviLS(key, val) {
    try { localStorage.setItem(key, JSON.stringify(val)); } catch (e) { /* private mode */ }
  }

  function uuid() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    return 'x' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
  }

  // Two switches, and in demo mode the second one has to be honoured here.
  // CFG.ordiniAperti is the local kill switch; the owner's switch lives in KV
  // and the Worker enforces it — but with no apiUrl there is no Worker, so the
  // panel writes it into the shared demo store. Reading only CFG meant the
  // owner flipped "Prenotazioni aperte" off in demo, ordered anyway, and
  // concluded the switch was broken — or worse, trusted it in production.
  function ordiniAperti() {
    if (!CFG.ordiniAperti) return false;
    if (!CFG.apiUrl) {
      var db = leggiLS(LS.demo, null);
      if (db && db.ordiniAperti === false) return false;
    } else if (ordiniChiusiServer) {
      return false;
    }
    return true;
  }

  // In production the switch lives in the Worker's KV, so asking is the only
  // way to know BEFORE the customer has filled a cart, a form and an anti-bot
  // challenge only to be told no. One GET, no personal data, no token.
  //
  // A failed ping counts as OPEN, deliberately: the server refuses anyway at
  // submit, and a flaky connection must not close a shop that is open.
  function sondaOrdini() {
    if (!CFG.apiUrl) return;
    fetch(CFG.apiUrl, { method: 'GET' })
      .then(function (r) { return r.json(); })
      .then(function (out) {
        if (!out || out.ordiniAperti !== false) return;
        ordiniChiusiServer = true;
        mostraChiuso();
      })
      .catch(function (err) { console.warn('ping prenotazioni', err); });
  }

  function mostraChiuso() {
    $('btn-spesa').disabled = true;
    $('avviso-chiuso').hidden = false;
  }

  /* --------------------------------------------------------- service worker */

  // Registered on the real site only. On 127.0.0.1 a cache-first shell would
  // serve yesterday's app.js over today's edit, and tools/serve.py exists
  // precisely so a reload shows the change — so local development stays as it
  // is unless you ask for the worker with ?sw=1.
  function registraSW() {
    if (!('serviceWorker' in navigator)) return;
    var locale = location.hostname === '127.0.0.1' || location.hostname === 'localhost';
    if (locale && location.search.indexOf('sw=1') < 0) return;
    navigator.serviceWorker.register('sw.js')
      .catch(function (err) { console.warn('service worker non registrato', err); });
  }

  // The service worker marks a response it had to take from the cache. On the
  // catalogue that is not a detail: the owner retypes prices every morning, so
  // a price read offline may be yesterday's and the customer has to be told,
  // or the site is quietly lying about the one number that matters.
  function avvisaSeDaCache(r) {
    if (r && r.headers && r.headers.get('X-Da-Cache')) {
      $('barra-offline').hidden = false;
    }
    return r;
  }

  /* ------------------------------------------------------------ pickup days */

  var GIORNI = ['domenica', 'lunedì', 'martedì', 'mercoledì', 'giovedì', 'venerdì', 'sabato'];
  var MESI = ['gen', 'feb', 'mar', 'apr', 'mag', 'giu', 'lug', 'ago', 'set', 'ott', 'nov', 'dic'];

  function dataISO(d) {
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') +
           '-' + String(d.getDate()).padStart(2, '0');
  }

  // Which shop is open on a given weekday, or null when none is.
  function sedeDelGiorno(weekday) {
    return (CFG.sedi || []).filter(function (s) {
      return (s.giorni || []).indexOf(weekday) >= 0;
    })[0] || null;
  }

  // The next opening days a pickup can be booked on, each already carrying its
  // shop. Today counts only before the cutoff hour: the fish for today was
  // bought this morning.
  function giorniRitiro() {
    var out = [];
    var straord = CFG.chiusureStraordinarie || [];
    var max = CFG.ritiroGiorniMax || 4;
    var d = new Date();
    if (d.getHours() >= (CFG.ritiroCutoffOra == null ? 10 : CFG.ritiroCutoffOra)) {
      d.setDate(d.getDate() + 1);
    }
    for (var guard = 0; out.length < max && guard < 28; guard++) {
      var sede = sedeDelGiorno(d.getDay());
      var giorno = dataISO(d);
      if (sede && straord.indexOf(giorno) === -1) {
        var oggi = dataISO(new Date()) === giorno;
        var t = new Date(); t.setDate(t.getDate() + 1);
        var domani = dataISO(t) === giorno;
        var nome = oggi ? 'Oggi' : domani ? 'Domani'
                   : GIORNI[d.getDay()][0].toUpperCase() + GIORNI[d.getDay()].slice(1);
        out.push({
          value: giorno,
          sede: sede.id,
          label: nome + ' ' + d.getDate() + ' ' + MESI[d.getMonth()] + ' — ' + sede.nome,
          sedeNome: sede.nome,
          orari: sede.orari
        });
      }
      d.setDate(d.getDate() + 1);
    }
    return out;
  }

  function giornoScelto() {
    var v = $('in-ritiro').value;
    return giorniRitiro().filter(function (g) { return g.value === v; })[0] || null;
  }

  function codiceOrdine() {
    var a = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';   // no look-alike characters
    var s = '';
    for (var i = 0; i < 5; i++) s += a[Math.floor(Math.random() * a.length)];
    return s;
  }

  /* ------------------------------------------------------- catalogue loading */

  // Minimal RFC4180 CSV parser: handles quotes, embedded commas and newlines.
  function parseCSV(text) {
    var rows = [], row = [], cur = '', q = false, i = 0;
    while (i < text.length) {
      var c = text[i];
      if (q) {
        if (c === '"') {
          if (text[i + 1] === '"') { cur += '"'; i += 2; continue; }
          q = false; i++; continue;
        }
        cur += c; i++; continue;
      }
      if (c === '"') { q = true; i++; continue; }
      if (c === ',') { row.push(cur); cur = ''; i++; continue; }
      if (c === '\r') { i++; continue; }
      if (c === '\n') { row.push(cur); rows.push(row); row = []; cur = ''; i++; continue; }
      cur += c; i++;
    }
    if (cur !== '' || row.length) { row.push(cur); rows.push(row); }
    return rows;
  }

  function vero(v) {
    var s = String(v || '').trim().toLowerCase();
    return s === 'si' || s === 'sì' || s === 'true' || s === 'vero' || s === 'x' || s === '1';
  }

  function numero(v) {
    var s = String(v == null ? '' : v).trim().replace(/[^\d,.\-]/g, '').replace(',', '.');
    if (s === '') return null;
    var n = parseFloat(s);
    return isNaN(n) ? null : n;
  }

  // Sheet "Catalogo" header: id, nome, categoria, unita, passo, minimo,
  // prezzo, disponibile, preparazioni, immagine  (see docs/DECISIONI.md)
  function daCSV(text) {
    var rows = parseCSV(text).filter(function (r) { return r.join('').trim() !== ''; });
    if (!rows.length) return [];
    var head = rows[0].map(function (h) { return h.trim().toLowerCase(); });
    var idx = function (name) { return head.indexOf(name); };
    var col = {
      id: idx('id'), nome: idx('nome'), cat: idx('categoria'), unit: idx('unita'),
      step: idx('passo'), min: idx('minimo'), price: idx('prezzo'),
      avail: idx('disponibile'), prep: idx('preparazioni'), img: idx('immagine')
    };
    var out = [];
    for (var r = 1; r < rows.length; r++) {
      var v = rows[r];
      var get = function (k) { return col[k] >= 0 ? (v[col[k]] || '').trim() : ''; };
      var id = get('id');
      if (!id) continue;
      out.push({
        id: id,
        name: get('nome') || id,
        cat: get('cat') || 'pesce',
        unit: get('unit') || 'kg',
        step: numero(get('step')) || 0.5,
        min: numero(get('min')) || 0.5,
        price: numero(get('price')),
        available: col.avail >= 0 ? vero(get('avail')) : true,
        prep: get('prep') ? get('prep').split(/[,;]/).map(function (s) { return s.trim(); }).filter(Boolean) : [],
        img: get('img')
      });
    }
    return out;
  }

  function caricaCatalogo() {
    if (CFG.catalogSheetId) {
      var url = 'https://docs.google.com/spreadsheets/d/' + CFG.catalogSheetId +
                '/gviz/tq?tqx=out:csv&sheet=' + encodeURIComponent(CFG.catalogSheetName || 'Catalogo') +
                '&_=' + Date.now();
      return fetch(url)
        .then(avvisaSeDaCache)
        .then(function (r) {
          if (!r.ok) throw new Error('HTTP ' + r.status);
          return r.text();
        })
        .then(function (t) {
          return { products: daCSV(t), priceDemo: false, prepOptions: null };
        });
    }
    return fetch('catalog.json?_=' + Date.now())
      .then(avvisaSeDaCache)
      .then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      });
  }

  /* ------------------------------------------------------------------- cart */

  function inCarrello(pid) {
    return carrello.filter(function (r) { return r.pid === pid; })[0];
  }

  function totaleCarrello() {
    var tot = 0, incerti = 0;
    carrello.forEach(function (r) {
      var p = prodotto(r.pid);
      if (!p) return;
      if (p.price == null) { incerti++; return; }
      tot += p.price * r.qty;
    });
    return { tot: tot, incerti: incerti };
  }

  function salvaCarrello() {
    scriviLS(LS.cart, carrello);
  }

  function aggiungi(pid) {
    var p = prodotto(pid);
    if (!p || !p.available) return;
    var r = inCarrello(pid);
    if (r) { r.qty = Math.round((r.qty + p.step) * 100) / 100; }
    else { carrello.push({ pid: pid, qty: p.min || p.step, prep: p.prep && p.prep.length ? p.prep[0] : '' }); }
    salvaCarrello();
    disegnaGriglia();
    aggiornaBarra();
  }

  function togli(pid) {
    var p = prodotto(pid), r = inCarrello(pid);
    if (!p || !r) return;
    var nuova = Math.round((r.qty - p.step) * 100) / 100;
    if (nuova < (p.min || p.step)) {
      carrello = carrello.filter(function (x) { return x.pid !== pid; });
    } else {
      r.qty = nuova;
    }
    salvaCarrello();
    disegnaGriglia();
    disegnaCarrello();
    aggiornaBarra();
  }

  function impostaPrep(pid, prepId) {
    var r = inCarrello(pid);
    if (r) { r.prep = prepId; salvaCarrello(); }
    else {
      var p = prodotto(pid);
      if (!p) return;
      carrello.push({ pid: pid, qty: p.min || p.step, prep: prepId });
      salvaCarrello();
      aggiornaBarra();
    }
    disegnaGriglia();
  }

  // Drop lines whose product disappeared or went out of stock while the cart
  // sat in localStorage. Returns the names that were removed.
  function ripulisciCarrello() {
    var persi = [];
    carrello = carrello.filter(function (r) {
      var p = prodotto(r.pid);
      if (!p || !p.available) { persi.push(r.pid); return false; }
      if (p.prep && p.prep.length && p.prep.indexOf(r.prep) === -1) r.prep = p.prep[0];
      if (!p.prep || !p.prep.length) r.prep = '';
      return true;
    });
    if (persi.length) salvaCarrello();
    return persi;
  }

  /* --------------------------------------------------------------- rendering */

  function disegnaTab() {
    var nav = $('tab-cat');
    nav.innerHTML = '';
    catalogo.categorie.forEach(function (c) {
      var quante = catalogo.prodotti.filter(function (p) { return p.cat === c.id; }).length;
      if (!quante) return;
      var b = document.createElement('button');
      b.type = 'button';
      b.setAttribute('role', 'tab');
      b.setAttribute('aria-selected', String(c.id === catAttiva));
      b.textContent = c.icon + ' ' + c.nome;
      b.onclick = function () {
        catAttiva = c.id;
        disegnaTab();
        disegnaGriglia();
        window.scrollTo({ top: 0, behavior: 'smooth' });
      };
      nav.appendChild(b);
    });
  }

  function disegnaGriglia() {
    var g = $('griglia');
    g.innerHTML = '';
    var lista = catalogo.prodotti.filter(function (p) { return p.cat === catAttiva; });

    lista.forEach(function (p) {
      var riga = inCarrello(p.id);
      var card = document.createElement('div');
      card.className = 'card' + (riga ? ' in-carrello' : '') + (p.available ? '' : ' esaurito');

      var foto = document.createElement('div');
      foto.className = 'foto';
      if (p.img) {
        foto.appendChild(immagineProdotto(p, p.name, foto, true));
      } else {
        foto.textContent = iconaCategoria(p.cat);
      }
      card.appendChild(foto);

      if (!p.available) {
        var tag = document.createElement('div');
        tag.className = 'tag-esaurito';
        tag.textContent = 'Non disponibile';
        card.appendChild(tag);
      }

      var corpo = document.createElement('div');
      corpo.className = 'corpo';

      var nome = document.createElement('div');
      nome.className = 'nome';
      nome.textContent = p.name;
      corpo.appendChild(nome);

      var prezzo = document.createElement('div');
      prezzo.className = 'prezzo';
      prezzo.textContent = prezzoProdotto(p);
      corpo.appendChild(prezzo);

      // Preparation chips: only when the product offers a real choice and the
      // customer has already put it in the cart.
      if (p.available && riga && p.prep && p.prep.length > 1) {
        var wrap = document.createElement('div');
        wrap.className = 'prep';
        p.prep.forEach(function (pid2) {
          var b = document.createElement('button');
          b.type = 'button';
          b.setAttribute('aria-pressed', String(riga.prep === pid2));
          b.textContent = catalogo.prepOptions[pid2] || pid2;
          b.onclick = function () { impostaPrep(p.id, pid2); };
          wrap.appendChild(b);
        });
        corpo.appendChild(wrap);
      }

      if (!p.available) {
        var vuoto = document.createElement('div');
        vuoto.style.marginTop = 'auto';
        corpo.appendChild(vuoto);
      } else if (!riga) {
        var add = document.createElement('button');
        add.type = 'button';
        add.className = 'aggiungi';
        add.style.marginTop = 'auto';
        add.textContent = '+ Aggiungi';
        add.onclick = function () { aggiungi(p.id); };
        corpo.appendChild(add);
      } else {
        var st = document.createElement('div');
        st.className = 'stepper';
        st.style.marginTop = 'auto';
        var meno = document.createElement('button');
        meno.type = 'button';
        meno.textContent = '−';
        meno.setAttribute('aria-label', 'Togli ' + p.name);
        meno.onclick = function () { togli(p.id); };
        var q = document.createElement('div');
        q.className = 'qta';
        q.textContent = qtaTesto(riga.qty, p.unit);
        var piu = document.createElement('button');
        piu.type = 'button';
        piu.textContent = '+';
        piu.setAttribute('aria-label', 'Aggiungi ' + p.name);
        piu.onclick = function () { aggiungi(p.id); };
        st.appendChild(meno); st.appendChild(q); st.appendChild(piu);
        corpo.appendChild(st);
      }

      card.appendChild(corpo);
      g.appendChild(card);
    });

    if (!lista.length) {
      g.innerHTML = '<div class="vuoto" style="grid-column:1/-1"><div class="faccia">🫗</div>' +
                    '<p>Niente in questa categoria.</p></div>';
    }
  }

  // The sticky bar is also the primary action: "see cart" on the catalogue,
  // "proceed" in the cart, and the actual submit button on the checkout screen,
  // which has no button of its own.
  function etichettaBarra() {
    if (schermataAttuale === 'checkout') return 'Invia la prenotazione';
    if (schermataAttuale === 'cart') return 'Procedi all\'ordine';
    return 'Vedi il carrello';
  }

  function aggiornaBarra() {
    var barra = $('barra-carrello');
    var n = carrello.length;
    var t = totaleCarrello();
    var visibile = n > 0 && ['shop', 'cart', 'checkout'].indexOf(schermataAttuale) >= 0;
    barra.hidden = !visibile;

    $('barra-articoli').textContent = n + (n === 1 ? ' articolo' : ' articoli');
    $('barra-totale').textContent = t.incerti ? euro(t.tot) + ' +' : euro(t.tot);
    if (!invioInCorso) $('btn-barra').textContent = etichettaBarra();
    $('totale-cart').textContent = t.incerti ? euro(t.tot) + ' + prezzo del giorno' : euro(t.tot);
    $('totale-check').textContent = t.incerti ? euro(t.tot) + ' + prezzo del giorno' : euro(t.tot);
  }

  function disegnaCarrello() {
    var box = $('righe-carrello');
    box.innerHTML = '';
    $('carrello-vuoto').hidden = carrello.length > 0;
    $('carrello-totale').hidden = carrello.length === 0;
    $('btn-svuota').hidden = carrello.length === 0;

    carrello.forEach(function (r) {
      var p = prodotto(r.pid);
      if (!p) return;

      var riga = document.createElement('div');
      riga.className = 'riga';

      var mini = document.createElement('div');
      mini.className = 'mini';
      if (p.img) {
        mini.appendChild(immagineProdotto(p, '', mini, false));
      } else {
        mini.textContent = iconaCategoria(p.cat);
      }
      riga.appendChild(mini);

      var info = document.createElement('div');
      info.className = 'info';
      var nome = document.createElement('div');
      nome.className = 'nome';
      nome.textContent = p.name;
      info.appendChild(nome);
      var dett = document.createElement('div');
      dett.className = 'dett';
      var pezzi = [qtaTesto(r.qty, p.unit)];
      if (r.prep && catalogo.prepOptions[r.prep]) pezzi.push(catalogo.prepOptions[r.prep]);
      pezzi.push(p.price == null ? 'prezzo del giorno' : euro(p.price) + '/' + etichettaUnita(p.unit));
      dett.textContent = pezzi.join(' · ');
      info.appendChild(dett);
      riga.appendChild(info);

      var st = document.createElement('div');
      st.className = 'stepper';
      var meno = document.createElement('button');
      meno.type = 'button'; meno.textContent = '−';
      meno.setAttribute('aria-label', 'Togli ' + p.name);
      meno.onclick = function () { togli(p.id); };
      var q = document.createElement('div');
      q.className = 'qta';
      q.textContent = numIt(r.qty);
      var piu = document.createElement('button');
      piu.type = 'button'; piu.textContent = '+';
      piu.setAttribute('aria-label', 'Aggiungi ' + p.name);
      piu.onclick = function () { aggiungi(p.id); disegnaCarrello(); };
      st.appendChild(meno); st.appendChild(q); st.appendChild(piu);
      riga.appendChild(st);

      box.appendChild(riga);
    });
  }

  /* ------------------------------------------------------------ navigation */

  var SCHERMATE = ['home', 'shop', 'cart', 'checkout', 'done'];

  // 'done' is deliberately NOT here: it says "Prenotazione ricevuta", so
  // reloading or sharing that URL would claim an order exists when none was
  // sent. Never let the address bar fake a confirmation.
  var SCHERMATE_LINKABILI = ['home', 'shop', 'cart', 'checkout'];

  // How many entries WE pushed. Back buttons can then rewind real history
  // instead of pushing a new entry, which otherwise grows forward forever and
  // turns "torna alla home" into a cart/shop loop.
  var profondita = 0;

  function indietro(fallback) {
    if (profondita > 0) history.back();
    else mostra(fallback, false);
  }

  function mostra(nome, push) {
    schermataAttuale = nome;
    SCHERMATE.forEach(function (s) { $('screen-' + s).hidden = s !== nome; });
    $('pie').hidden = nome === 'home';

    if (nome === 'cart') disegnaCarrello();
    if (nome === 'checkout') precompilaCliente();
    aggiornaBarra();
    window.scrollTo(0, 0);

    if (push !== false) {
      try {
        history.pushState({ screen: nome }, '', '#' + nome);
        profondita++;
      } catch (e) { /* ignore */ }
    }
  }

  window.addEventListener('popstate', function (e) {
    if (profondita > 0) profondita--;
    var s = (e.state && e.state.screen) || 'home';
    // Going "back" onto the confirmation of an order already cleared would show
    // a receipt for an empty cart; send the customer home instead.
    if (SCHERMATE.indexOf(s) === -1 || s === 'done') s = 'home';
    if (s === 'checkout' && !carrello.length) s = 'shop';
    mostra(s, false);
  });

  /* -------------------------------------------------------------- checkout */

  function precompilaCliente() {
    var c = leggiLS(LS.cliente, null);
    if (c) {
      if (c.nome) $('in-nome').value = c.nome;
      if (c.tel) $('in-tel').value = c.tel;
    }
    // Rebuilt on every visit: leaving the tab open past midnight (or past the
    // cutoff hour) must not let a stale day be submitted.
    var sel = $('in-ritiro');
    var scelto = sel.value;
    var giorni = giorniRitiro();
    sel.innerHTML = '';
    giorni.forEach(function (g) {
      var o = document.createElement('option');
      o.value = g.value;
      o.textContent = g.label;
      sel.appendChild(o);
    });
    var ancoraValido = giorni.some(function (g) { return g.value === scelto; });
    sel.value = ancoraValido ? scelto : (giorni[0] && giorni[0].value) || '';

    // Nothing bookable at all (long holiday in chiusureStraordinarie, or every
    // shop closed): say so and hide the submit bar, instead of asking the
    // customer to pick from an empty menu and blaming them for not choosing.
    var chiuso = giorni.length === 0;
    $('campo-ritiro').hidden = chiuso;
    $('avviso-chiuso-periodo').hidden = !chiuso;
    if (chiuso) $('barra-carrello').hidden = true;
  }

  function telValido(v) {
    var cifre = String(v || '').replace(/\D/g, '');
    return cifre.length >= 8 && cifre.length <= 15;
  }

  function validaForm() {
    var ok = true;
    var nome = $('in-nome').value.trim();
    var tel = $('in-tel').value.trim();

    var errN = nome.length < 2;
    $('err-nome').hidden = !errN;
    $('in-nome').classList.toggle('errore', errN);
    if (errN) ok = false;

    var errT = !telValido(tel);
    $('err-tel').hidden = !errT;
    $('in-tel').classList.toggle('errore', errT);
    if (errT) ok = false;

    var errR = !$('in-ritiro').value;
    $('err-ritiro').hidden = !errR;
    if (errR) ok = false;

    return ok;
  }

  // Idempotency key, STABLE across retries and page reloads until an order
  // actually goes through. Minting a fresh one per attempt would defeat the
  // server-side duplicate check in the one case it exists for: the write
  // succeeded but the response never came back, and the customer retries.
  function chiaveIdempotenza() {
    var k = leggiLS(LS.chiave, '');
    if (!k) {
      k = uuid();
      scriviLS(LS.chiave, k);
    }
    return k;
  }

  function payloadOrdine() {
    // Derived, never asked: the chosen day already determines the shop.
    var g = giornoScelto();
    var sede = g ? g.sede : '';
    return {
      action: 'order',
      clientOrderId: chiaveIdempotenza(),
      ritiro: $('in-ritiro').value,
      nome: $('in-nome').value.trim(),
      telefono: $('in-tel').value.trim(),
      sede: sede,
      note: $('in-note').value.trim(),
      esca: $('in-esca').value,         // honeypot travels so the server can ignore it too
      articoli: carrello.map(function (r) {
        var p = prodotto(r.pid);
        return {
          id: r.pid,
          nome: p ? p.name : r.pid,
          qta: r.qty,
          unita: p ? p.unit : '',
          prep: r.prep ? (catalogo.prepOptions[r.prep] || r.prep) : '',
          prezzoUnitario: p ? p.price : null
        };
      }),
      totaleStimato: totaleCarrello().tot,
      turnstileToken: tsToken
    };
  }

  /* --------------------------------------------------------------- turnstile */

  var tsToken = '';
  var tsWidget = null;

  // Loaded only when a site key exists: no key means demo or local preview, and
  // pulling a third-party script into those adds nothing.
  function caricaTurnstile() {
    // Both conditions, not just the key. The comment above used to read "no key
    // means demo", which was true only while the site key was unset: with a key
    // configured and apiUrl empty — a local preview, or the browser suite — the
    // widget would load from Cloudflare on a hostname it does not know, never
    // hand out a token, and the submit gate below would refuse every order with
    // no way out. Demo mode is `apiUrl` being empty, and nothing else.
    if (!CFG.apiUrl || !CFG.turnstileSiteKey) return;
    window.__tsReady = function () {
      if (!window.turnstile) return;
      tsWidget = window.turnstile.render('#turnstile', {
        sitekey: CFG.turnstileSiteKey,
        callback: function (t) { tsToken = t; },
        'expired-callback': function () { tsToken = ''; },
        'error-callback': function () { tsToken = ''; }
      });
    };
    var s = document.createElement('script');
    s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?onload=__tsReady';
    s.async = true;
    s.defer = true;
    document.head.appendChild(s);
  }

  // A token is single use: after a successful submit the widget must be reset,
  // or a second order in the same session is rejected by Cloudflare.
  function resetTurnstile() {
    tsToken = '';
    if (tsWidget !== null && window.turnstile) {
      try { window.turnstile.reset(tsWidget); } catch (e) { /* ignore */ }
    }
  }

  function invia(ev) {
    if (invioInCorso) return;

    // Honeypot, with a guard against false positives. A filled trap suggests a
    // bot — UNLESS a human really submitted, in which case it is a password
    // manager or autofill extension that walked the DOM like a bot would.
    // Chrome and Safari have ignored autocomplete="off" for years, so this
    // happens to real customers.
    //
    // `isTrusted` is the primitive that settles it: the browser sets it only on
    // events it generated itself. A tap, the Enter key AND an assistive
    // technology activating the button are all trusted; `element.click()` from
    // a script is not. Relying on a prior keydown would have locked out anyone
    // whose screen reader fires a synthetic click with no pointer event.
    //
    // Staying silent on a false positive is the worst outcome available: the
    // submit button becomes a permanent no-op with nothing on screen to explain
    // it. So on evidence of a human, clear the trap and let the order through.
    //
    // This check is belt and braces anyway: a bot crude enough to fill the trap
    // almost always POSTs straight to the endpoint without running any of this,
    // and the server keeps its own honeypot check for exactly that.
    if ($('in-esca').value) {
      var umano = (ev && ev.isTrusted === true) || interazioneUmana;
      if (!umano) return;                                 // scripted: say nothing
      $('in-esca').value = '';
      console.warn('honeypot riempito da un autofill, ignorato');
    }
    if (!carrello.length) {
      mostraErrore('Il carrello è vuoto: aggiungi qualcosa dal banco.');
      setTimeout(function () { mostra('shop'); }, 1200);
      return;
    }
    // Checked again at submit, not only at boot: in demo the owner can flip the
    // switch in the panel while this page is open, and in production the Worker
    // refuses anyway — saying it here spares the customer a useless round trip.
    if (!ordiniAperti()) {
      mostraErrore('In questo momento le prenotazioni sono chiuse. Chiamaci e risolviamo a voce.');
      return;
    }
    if (!validaForm()) return;

    // The pickup day must still be bookable NOW, not when the page was opened.
    // A checkout left open past the cutoff used to submit a closed day with an
    // empty shop, which then vanished from the owner's shopping list.
    var g = giornoScelto();
    if (!g) {
      precompilaCliente();            // rebuild the list around the current time
      mostraErrore('Quel giorno non è più prenotabile. Ne ho rimessi i prossimi: ricontrolla e reinvia.');
      return;
    }

    // Without a solved challenge the request is certain to be refused, and the
    // generic "controlla la connessione" would be a lie.
    if (CFG.apiUrl && CFG.turnstileSiteKey && !tsToken) {
      mostraErrore(tsWidget === null
        ? 'La verifica anti-bot non si è caricata. Disattiva eventuali blocchi e ricarica la pagina.'
        : 'Completa la verifica anti-bot qui sopra, poi reinvia.');
      return;
    }

    var ultimo = leggiLS(LS.last, 0);
    var attesa = CFG.rateLimitSeconds - Math.floor((Date.now() - ultimo) / 1000);
    if (ultimo && attesa > 0) {
      mostraErrore('Hai appena mandato una prenotazione. Aspetta ' + attesa + ' secondi.');
      return;
    }

    var p = payloadOrdine();
    scriviLS(LS.cliente, { nome: p.nome, tel: p.telefono, sede: p.sede });

    invioInCorso = true;
    $('btn-barra').disabled = true;
    $('btn-barra').textContent = 'Invio…';
    $('err-invio').hidden = true;

    var finito = function (codice, demo) {
      scriviLS(LS.last, Date.now());
      resetTurnstile();
      scriviLS(LS.chiave, '');          // order landed: the next one is a new order
      carrello = [];
      salvaCarrello();
      invioInCorso = false;
      $('btn-barra').disabled = false;
      $('codice-ordine').textContent = codice;
      var g = giorniRitiro().filter(function (x) { return x.value === p.ritiro; })[0];
      $('done-ritiro').textContent = demo
        ? 'MODALITÀ DEMO: questa prenotazione non è stata inviata a nessuno.'
        : g ? '🐟 Ti aspettiamo a ' + g.sedeNome + ', ' + g.label.split(' — ')[0].toLowerCase() +
              ', dalle ' + g.orari.replace(' - ', ' alle ') + '.'
            : 'Ritiro il ' + p.ritiro + '.';
      preparaWhatsApp(p, codice);
      mostra('done');
    };

    if (!CFG.apiUrl) {
      // Demo mode: nothing reaches a server, and the final screen says so. The
      // order is still written to the local demo store so it shows up in the
      // owner panel — otherwise the whole flow cannot be tried end to end.
      var codice = codiceOrdine();
      salvaOrdineDemo(p, codice);
      console.log('[DEMO] ordine non inviato, salvato solo in locale:', p);
      setTimeout(function () { finito(codice, true); }, 350);
      return;
    }

    fetch(CFG.apiUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },  // keeps it a CORS simple request
      body: JSON.stringify(p),
      redirect: 'follow'
    })
      .then(function (r) { return r.json(); })
      .then(function (out) {
        if (!out || !out.ok) {
          // A refusal from the server is NOT a connection problem, and the two
          // need different sentences. The Worker answers every application
          // refusal with HTTP 200 + {ok:false,error}, in Italian and aimed at
          // the customer: "In questo momento le prenotazioni sono chiuse",
          // "verifica anti-bot fallita, ricarica la pagina", "Quel giorno è
          // passato". Replacing all of them with "controlla la connessione"
          // sent people to reload the router while the shop had simply closed
          // the bookings — and the owner's switch looked broken.
          var e = new Error((out && out.error) || 'errore sconosciuto');
          e.dalServer = !!(out && out.error);
          throw e;
        }
        finito(out.codice || codiceOrdine(), false);
      })
      .catch(function (err) {
        invioInCorso = false;
        $('btn-barra').disabled = false;
        $('btn-barra').textContent = etichettaBarra();
        // A Turnstile token is single use. Without a fresh challenge every
        // retry would carry a token the server has already consumed, so the
        // customer could never succeed — which is exactly the case the
        // idempotency key exists to rescue.
        resetTurnstile();
        // The error box lives inside the checkout screen: if the customer
        // wandered off while the request was in flight, bring them back so the
        // failure is not written onto a hidden screen.
        if (schermataAttuale !== 'checkout') mostra('checkout');
        mostraErrore(err && err.dalServer
          ? String(err.message)
          : 'Non riesco a mandare la prenotazione. Controlla la connessione e riprova. ' +
            'Se continua, chiamaci.');
        console.error(err);
      });
  }

  // Shares one localStorage key with admin.js so a demo order placed here is
  // visible in the owner panel. Shape must match what admin.js reads.
  function salvaOrdineDemo(p, codice) {
    var KEY = LS.demo;
    var db = leggiLS(KEY, null) || { orders: [], catalog: [], ordiniAperti: true, seeded: false };
    if (!db.orders) db.orders = [];
    db.orders.push({
      quando: new Date().toISOString(),
      codice: codice,
      clientOrderId: p.clientOrderId,
      ritiro: p.ritiro,
      nome: p.nome,
      telefono: p.telefono,
      sede: p.sede,
      note: p.note,
      articoli: p.articoli,
      totaleStimato: p.totaleStimato,
      stato: 'attivo',
      origine: 'sito'
    });
    scriviLS(KEY, db);
  }

  function mostraErrore(msg) {
    var e = $('err-invio');
    e.textContent = msg;
    e.hidden = false;
    e.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  function preparaWhatsApp(p, codice) {
    var btn = $('btn-whatsapp');
    var num = (CFG.shop.whatsapp || '').replace(/\D/g, '');
    if (!num) { btn.hidden = true; return; }
    var righe = p.articoli.map(function (a) {
      return '• ' + a.nome + ' ' + numIt(a.qta) + ' ' + etichettaUnita(a.unita) + (a.prep ? ' (' + a.prep + ')' : '');
    });
    var testo = 'Prenotazione ' + codice + '\n' + p.nome + ' — ' + p.telefono + '\n' + righe.join('\n') +
                (p.note ? '\nNote: ' + p.note : '');
    btn.hidden = false;
    btn.onclick = function () {
      window.open('https://wa.me/' + num + '?text=' + encodeURIComponent(testo), '_blank', 'noopener');
    };
  }

  /* ------------------------------------------------------------------- boot */

  function collegaEventi() {
    $('btn-spesa').onclick = function () { mostra('shop'); };
    $('btn-shop-indietro').onclick = function () { indietro('home'); };
    $('btn-cart-indietro').onclick = function () { indietro('shop'); };
    $('btn-check-indietro').onclick = function () { indietro('cart'); };
    $('btn-torna-banco').onclick = function () { mostra('shop'); };
    $('btn-nuovo').onclick = function () { mostra('home'); };

    $('btn-svuota').onclick = function () {
      var n = carrello.length;
      if (!n) return;
      var avviso = n === 1
        ? 'Svuotare il carrello? Il prodotto verrà rimosso.'
        : 'Svuotare il carrello? Tutti i ' + n + ' prodotti verranno rimossi.';
      if (!confirm(avviso)) return;
      carrello = [];
      salvaCarrello();
      disegnaCarrello();
      disegnaGriglia();
      aggiornaBarra();
    };

    // Home button in every header except the home screen itself.
    Array.prototype.forEach.call(document.querySelectorAll('[data-home]'), function (b) {
      b.onclick = function () { mostra('home'); };
    });

    // The originating event travels into invia() so it can read isTrusted.
    $('btn-barra').onclick = function (e) {
      if (schermataAttuale === 'checkout') invia(e);
      else if (schermataAttuale === 'cart') mostra('checkout');
      else mostra('cart');
    };

    // On the checkout screen the sticky bar becomes the submit button.
    $('form-ordine').onsubmit = function (e) { e.preventDefault(); invia(e); };
    $('in-tel').addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); invia(e); }
    });
  }

  function riempiSedi() {
    $('ritiro-titolo').textContent = CFG.ritiroTitolo;
    $('ritiro-testo').textContent = CFG.ritiroTesto;

    // One line per shop with the weekdays it is open: the rhythm of the week is
    // the first thing a customer needs, and it is what decides their pickup day.
    var box = $('sedi-giorni');
    box.innerHTML = '';
    (CFG.sedi || []).forEach(function (s) {
      var giorni = (s.giorni || []).slice().sort().map(function (n) {
        return GIORNI[n][0].toUpperCase() + GIORNI[n].slice(1);
      });
      // An empty `giorni` is the documented way to close a shop: pop() on an
      // empty array would print "Grottole undefined".
      var elenco;
      if (!giorni.length) elenco = 'chiuso per ora';
      else if (giorni.length === 1) elenco = giorni[0];
      else elenco = giorni.slice(0, -1).join(', ') + ' e ' + giorni[giorni.length - 1];
      if (giorni.length) elenco += ' (' + s.orari + ')';

      var r = document.createElement('div');
      r.className = 'sede-riga';
      var n = document.createElement('b');
      n.textContent = '🐠 ' + s.nome;
      r.appendChild(n);
      var g = document.createElement('span');
      g.textContent = elenco;
      r.appendChild(g);
      box.appendChild(r);
    });
  }

  function avvia() {
    collegaEventi();
    riempiSedi();
    caricaTurnstile();

    // Evidence of a person. `once` so it costs nothing after the first event.
    ['keydown', 'pointerdown', 'touchstart'].forEach(function (ev) {
      window.addEventListener(ev, function () { interazioneUmana = true; },
                              { once: true, passive: true });
    });

    // A configured backend with no anti-bot key leaves the anonymous write
    // endpoint open. Say it on screen rather than in a console nobody reads.
    $('barra-insicura').hidden = !(CFG.apiUrl && !CFG.turnstileSiteKey);

    // No backend: say so NOW, not on the final screen. See the comment on this
    // element in index.html for what it cost to learn.
    $('barra-demo-ordini').hidden = !!CFG.apiUrl;

    // Promo only when orders actually reach a server.
    if (CFG.apiUrl && CFG.promo) {
      $('barra-promo').textContent = CFG.promo;
      $('barra-promo').hidden = false;
    }

    if (!ordiniAperti()) mostraChiuso();
    sondaOrdini();      // production: the switch is in the Worker, ask it
    registraSW();

    // Shape-validated, not just parsed: a stray non-array in localStorage used
    // to throw inside ripulisciCarrello, and the boot catch reported it to the
    // customer as a connection problem that reloading could never fix.
    var salvato = leggiLS(LS.cart, []);
    carrello = Array.isArray(salvato)
      ? salvato.filter(function (r) { return r && typeof r.pid === 'string'; })
      : [];
    if (!Array.isArray(salvato)) scriviLS(LS.cart, []);

    caricaCatalogo()
      .then(function (data) {
        catalogo.prodotti = data.products || [];
        catalogo.prepOptions = data.prepOptions || {
          intero: 'Intero', eviscerato: 'Pulito ed eviscerato',
          sfilettato: 'Sfilettato', pulito: 'Pulito', tranci: 'A tranci'
        };
        if (data.categories && data.categories.length) {
          catalogo.categorie = data.categories.map(function (c) {
            return { id: c.id, nome: c.nome || c.name, icon: c.icon };
          });
        }
        // Either source can raise the flag; only config can lower it.
        catalogo.priceDemo = !!data.priceDemo || !!CFG.prezziProvvisori;
        $('barra-demo').hidden = !catalogo.priceDemo;

        catAttiva = catalogo.categorie[0] && catalogo.categorie[0].id;

        // Lines whose product sold out overnight are dropped — but SAY so. The
        // total changing on its own, with no explanation, is worse than the
        // removal itself.
        var persi = ripulisciCarrello();
        if (persi.length) {
          $('avviso-rimossi').textContent = persi.length === 1
            ? 'Un prodotto del tuo carrello non è più disponibile ed è stato rimosso.'
            : persi.length + ' prodotti del tuo carrello non sono più disponibili e sono stati rimossi.';
          $('avviso-rimossi').hidden = false;
        }
        $('caricamento').hidden = true;
        disegnaTab();
        disegnaGriglia();
        // The screen was chosen from the hash before the catalogue arrived, so
        // anything already drawn had no products to look up. Redraw it now, or
        // a reload on #cart shows an empty list next to a non-zero total.
        if (schermataAttuale === 'cart') disegnaCarrello();
        aggiornaBarra();
      })
      .catch(function (err) {
        console.error(err);
        $('caricamento').innerHTML = 'Non riesco a caricare il banco.<br>Controlla la connessione e ricarica la pagina.';
      });

    // Deep link support: #shop opens the catalogue straight away. 'done' is not
    // linkable, and #checkout without a cart has no submit button (the sticky
    // bar IS the button and it hides when the cart is empty).
    var h = (location.hash || '').replace('#', '');
    var iniziale = SCHERMATE_LINKABILI.indexOf(h) >= 0 ? h : 'home';
    if (iniziale === 'checkout' && !carrello.length) iniziale = 'shop';
    if (!ordiniAperti()) iniziale = 'home';     // the switch must not be hash-bypassable
    mostra(iniziale, false);
    try { history.replaceState({ screen: schermataAttuale }, '', '#' + schermataAttuale); } catch (e) { /* ignore */ }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', avvia);
  else avvia();
})();
