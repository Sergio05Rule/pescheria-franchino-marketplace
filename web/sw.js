/* Pescheria da Franchino — service worker.
 *
 * What it is for, in order of how much it matters:
 *   1. The shop is in two villages with patchy mobile coverage. A customer who
 *      opens the site on the street and loses signal must still see the fish.
 *   2. Repeat visits start instantly: the shell comes from disk, not from the
 *      network.
 *   3. It makes the site installable, which is what turns a QR code into an
 *      icon on the home screen.
 *
 * What it must NOT do, and why each line of defence exists:
 *   - Never serve an order from cache. Only GET is intercepted, so the POST
 *     that books the fish always reaches the Worker, which is the only thing
 *     that can tell the customer the truth about it.
 *   - Never cache the owner panel. A cached catalogue there would show a
 *     sold-out fish as available, and every panel action needs the server
 *     anyway.
 *   - Never let a stale PRICE look fresh. The owner retypes prices every
 *     morning, so the catalogue is network-first; the cached copy is a
 *     fallback, and it comes back marked (X-Da-Cache) so the page can say out
 *     loud that those prices are the last ones it managed to read.
 *
 *   - config.js is network-first, not cache-first like the rest of the shell:
 *     it decides whether a backend exists at all, and a stale copy makes the
 *     app answer a real customer with a fake order code. See the comment at
 *     that branch in the fetch handler.
 *
 * Bump VERSIONE together with the ?v= cache buster in index.html: on activate
 * every other cache is deleted, which is how a deploy takes effect.
 *
 * But do NOT trust the ?v= alone to ship a change: cachePoiRete matches with
 * ignoreSearch, so the query string does not identify a cache entry here, and
 * a bumped VERSIONE only reaches the page on the SECOND visit — the first one
 * is what installs the new worker, after it has already loaded the old files.
 * Anything whose staleness would be worse than a slow load belongs on
 * retePoiCache instead.
 */
var VERSIONE = 'franchino-v14';
var CACHE_SHELL = VERSIONE + '-shell';
var CACHE_DATI = VERSIONE + '-dati';
var CACHE_IMG = VERSIONE + '-img';

// Relative on purpose: on GitHub Pages the site lives under /<repo>/, so an
// absolute '/index.html' would point outside the scope.
var SHELL = [
  './',
  './index.html',
  './manifest.webmanifest',
  './assets/css/app.css',
  './assets/js/config.js',
  './assets/js/app.js',
  './catalog.json',
  './assets/img/logo.jpg',
  './assets/img/icon-192.png',
  './assets/img/icon-512.png',
  './assets/img/favicon.png'
];

self.addEventListener('install', function (e) {
  e.waitUntil(
    caches.open(CACHE_SHELL)
      // addAll is all-or-nothing: one 404 would leave the worker uninstalled
      // and the site with no offline support at all, silently. One request at a
      // time, failures logged and skipped.
      .then(function (c) {
        return Promise.all(SHELL.map(function (u) {
          return c.add(new Request(u, { cache: 'reload' }))
            .catch(function (err) { console.warn('[sw] non in cache: ' + u, err); });
        }));
      })
      .then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener('activate', function (e) {
  e.waitUntil(
    caches.keys()
      .then(function (nomi) {
        return Promise.all(nomi.map(function (n) {
          if (n.indexOf(VERSIONE) === 0) return null;
          return caches.delete(n);
        }));
      })
      .then(function () { return self.clients.claim(); })
  );
});

// Marks a response that came out of the cache. The page shows a bar when it
// sees this on the catalogue: prices the customer reads must never look fresher
// than they are.
function daCache(res) {
  return res.blob().then(function (b) {
    var h = new Headers();
    res.headers.forEach(function (v, k) { h.set(k, v); });
    h.set('X-Da-Cache', '1');
    return new Response(b, { status: 200, statusText: 'OK', headers: h });
  });
}

// Prices and availability: the network is the authority, the cache is the
// consolation prize. `ignoreSearch` because every catalogue request carries a
// fresh &_=timestamp.
function retePoiCache(req, nomeCache) {
  return fetch(req)
    .then(function (res) {
      if (res && res.ok) {
        var copia = res.clone();
        caches.open(nomeCache).then(function (c) { c.put(chiave(req), copia); });
      }
      return res;
    })
    .catch(function () {
      return caches.open(nomeCache)
        .then(function (c) { return c.match(chiave(req), { ignoreSearch: true }); })
        .then(function (hit) {
          if (hit) return daCache(hit);
          throw new Error('offline e niente in cache');
        });
    });
}

// Query strings on the catalogue are cache busters, not identity: one entry per
// URL would fill the cache with copies of the same sheet.
function chiave(req) {
  var u = new URL(req.url);
  u.search = '';
  return u.toString();
}

function cachePoiRete(req, nomeCache) {
  return caches.match(req, { ignoreSearch: true })
    .then(function (hit) {
      if (hit) return daCache(hit);
      return fetch(req).then(function (res) {
        if (res && res.ok && res.type === 'basic') {
          var copia = res.clone();
          caches.open(nomeCache).then(function (c) { c.put(req, copia); });
        }
        return res;
      });
    });
}

// A navigation that fails must land on the site, not on the browser's dinosaur.
function navigazione(req) {
  return fetch(req).catch(function () {
    return caches.match('./index.html', { ignoreSearch: true })
      .then(function (hit) {
        if (hit) return daCache(hit);
        return new Response(
          '<!DOCTYPE html><meta charset="utf-8"><title>Senza connessione</title>' +
          '<p style="font:16px system-ui;padding:24px">Sei senza connessione e ' +
          'il sito non è ancora stato salvato sul telefono. Riprova quando torna il campo.',
          { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } }
        );
      });
  });
}

self.addEventListener('fetch', function (e) {
  var req = e.request;

  // The order POST, and anything else that is not a plain read, goes straight
  // to the network: a booking must never be answered by a cache.
  if (req.method !== 'GET') return;

  var url;
  try { url = new URL(req.url); } catch (err) { return; }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return;

  // The owner panel and the verification harness always talk to the network.
  if (/admin|_check/.test(url.pathname)) return;

  // The catalogue: Google's sheet, or catalog.json in demo. Fresh if possible.
  if (url.origin !== self.location.origin) {
    e.respondWith(retePoiCache(req, CACHE_DATI));
    return;
  }
  if (/catalog\.json$/.test(url.pathname)) {
    e.respondWith(retePoiCache(req, CACHE_DATI));
    return;
  }

  // config.js is network-first, unlike the rest of the shell, because it is the
  // file that decides WHERE AN ORDER GOES. Served from cache it is not a stale
  // style or an old button label: with an older copy the app believes there is
  // no backend, runs in demo, and answers the customer with an order code that
  // looks exactly like a real one while nothing was sent.
  //
  // That is not hypothetical — it happened to the first real test order, on
  // 08/12/2026. index.html already came from the network (see navigazione), so
  // the page asked for config.js?v=13, and cachePoiRete matched the cached copy
  // with ignoreSearch — which is what makes the ?v= cache buster powerless
  // here. Bumping VERSIONE does fix it, but only from the SECOND visit: the
  // page that triggers the update has already loaded the old files.
  //
  // Network-first costs one request for four kilobytes and still works offline,
  // because retePoiCache falls back to the cache when the fetch fails. There is
  // no reading of this trade-off where the cached copy is worth more.
  if (/\/assets\/js\/config\.js$/.test(url.pathname)) {
    e.respondWith(retePoiCache(req, CACHE_SHELL));
    return;
  }

  if (req.mode === 'navigate') {
    e.respondWith(navigazione(req));
    return;
  }

  // Product pictures: 34 files, 64 KB in all, and they change only when the
  // owner replaces one. Cached on first sight rather than listed above, so the
  // shell install does not depend on the catalogue's contents.
  if (/\/assets\/img\//.test(url.pathname)) {
    e.respondWith(cachePoiRete(req, CACHE_IMG));
    return;
  }

  e.respondWith(cachePoiRete(req, CACHE_SHELL));
});
