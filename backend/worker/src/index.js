/* Pescheria da Franchino — Cloudflare Worker backend.
 *
 * Replaces the Apps Script web app. What that buys, and what it costs, is in
 * README.md under "Limiti architetturali". The short version: real CORS, the
 * caller's IP, response headers, no cold start, ~100k requests/day instead of
 * 90 minutes of runtime.
 *
 * Storage stays Google Sheets on purpose: the owner edits prices every morning
 * in a tool he already knows. Moving orders to D1 is the planned next step.
 *
 * One endpoint, actions multiplexed on `action` — the frontend contract is
 * unchanged from the Apps Script version, so the site did not need rewriting.
 */

import {
  ORDER_HEAD, CATALOG_HEAD, makeCode, isValidDay, dayString, shopForDay,
  cleanItems, itemsJson, cleanCustomer, parseItems, toNumber,
  normalizeId, cleanProduct, cleanPrice, isTrue, findCatalogRow, sameRow,
} from './lib.js';
import {
  readRange, appendRow, updateCell, updateRow, deleteRow, deleteRows, tabGid,
} from './sheets.js';
import { issueToken, verifyToken, checkPin } from './auth.js';

const ORDERS_TAB = 'Ordini';
const CATALOG_TAB = 'Catalogo';

/* ------------------------------------------------------------------- setup */

function cors(env) {
  // Echoing a configured origin rather than '*' so a stolen admin token cannot
  // be replayed from an attacker's page. ALLOWED_ORIGIN is set at deploy time
  // (wrangler.toml, and DEPLOY.md step 4).
  //
  // No configured origin means NO header: the browser then blocks every
  // cross-origin read, which breaks the site loudly instead of quietly
  // accepting calls from any page on the internet. This endpoint hands out an
  // admin session token, so "*" is not a safe default to fall back to — and a
  // failure at deploy time, with "CORS error" in the console and a line in
  // DEPLOY.md's troubleshooting table, costs a minute.
  const origin = env.ALLOWED_ORIGIN || '';
  const h = {
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
  if (origin) h['Access-Control-Allow-Origin'] = origin;
  else console.warn('ALLOWED_ORIGIN non impostato: nessuna origine può chiamare questa API');
  return h;
}

function json(body, env, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...cors(env) },
  });
}

function tz(env) {
  return env.TIMEZONE || 'Europe/Rome';
}

// Which Rome day a stored UTC timestamp belongs to. An unreadable cell returns
// '' rather than today, so a malformed row is never counted as today's.
function giornoRoma(raw, env) {
  const t = Date.parse(String(raw || ''));
  return Number.isFinite(t) ? dayString(new Date(t), tz(env)) : '';
}

function sedi(env) {
  try {
    return JSON.parse(env.SEDI || '[]');
  } catch {
    return [];
  }
}

// The kill switch lives in KV, not in an env var: a Worker cannot rewrite its
// own variables, so the admin panel needs somewhere mutable to flip it.
async function ordiniChiusi(env) {
  if (!env.RATE) return false;
  return (await env.RATE.get('ordini_chiusi')) === '1';
}

// The biggest body worth parsing. A cart of 60 items with long names is a few
// kilobytes; 64 KB is a wide margin. Checked BEFORE request.json(), because
// parsing a multi-megabyte POST is itself the attack: a Worker gets ~10 ms of
// CPU, and JSON.parse on 10 MB spends all of it before any cap is consulted.
const MAX_CORPO = 64 * 1024;

export default {
  async fetch(request, env, ctx) {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: cors(env) });
    }
    // The ping carries the kill switch: it is the only way the customer app can
    // know the shop has closed the bookings BEFORE the customer has filled a
    // cart, a form and an anti-bot challenge. No token, no personal data, one
    // boolean — and it costs one request out of ~100k a day.
    if (request.method === 'GET') {
      return json({ ok: true, ping: 'franchino', ordiniAperti: !(await ordiniChiusi(env)) }, env);
    }
    if (request.method !== 'POST') {
      return json({ ok: false, error: 'metodo non supportato' }, env, 405);
    }

    // CORS protects the RESPONSE, not the write. With the wrong ALLOWED_ORIGIN
    // the browser hides the answer from the page, but the order has already
    // landed in the sheet and the customer is told "non riesco a mandare" — so
    // the refusal has to happen here, before anything is written.
    //
    // A request with no Origin at all is allowed through: that is curl, the
    // post-deploy checks and tools/check-worker.sh. Origin is set by the
    // browser and cannot be removed by page script, so this still refuses the
    // case it exists for — a page on another site calling this API.
    const origine = request.headers.get('Origin');
    if (origine && env.ALLOWED_ORIGIN && origine !== env.ALLOWED_ORIGIN) {
      console.warn(`origine rifiutata: ${origine}`);
      return json({ ok: false, error: 'origine non consentita' }, env, 403);
    }

    const lunghezza = Number(request.headers.get('Content-Length') || 0);
    if (lunghezza > MAX_CORPO) {
      return json({ ok: false, error: 'richiesta troppo grande' }, env, 413);
    }

    let body;
    try {
      // Content-Length can lie or be absent (chunked), so the cap is applied
      // again to what actually arrived. Reading is I/O and cheap in CPU terms;
      // JSON.parse is not, and this is what keeps it off a huge string.
      const testo = await request.text();
      if (testo.length > MAX_CORPO) {
        return json({ ok: false, error: 'richiesta troppo grande' }, env, 413);
      }
      body = JSON.parse(testo);
    } catch {
      return json({ ok: false, error: 'richiesta non valida' }, env, 400);
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return json({ ok: false, error: 'richiesta non valida' }, env, 400);
    }

    const ip = request.headers.get('CF-Connecting-IP') || 'sconosciuto';
    try {
      return await route(body, env, ip, ctx);
    } catch (err) {
      // Never leak a stack trace to a customer; the detail goes to the log.
      console.error('errore non gestito', err && err.stack ? err.stack : err);
      return json({ ok: false, error: 'errore interno, riprova' }, env, 500);
    }
  },

  // Nightly retention sweep (cron in wrangler.toml). Names and phone numbers
  // must not pile up, and a small sheet is also a fast one.
  async scheduled(event, env, ctx) {
    ctx.waitUntil(pulisciOrdiniVecchi(env));
  },
};

const RETENTION_DAYS = 30;

async function pulisciOrdiniVecchi(env) {
  const righe = await readRange(env, env.ORDERS_SHEET_ID, `${ORDERS_TAB}!A2:B`);
  const limite = Date.now() - RETENTION_DAYS * 86400000;

  // Collect first, delete from the bottom up: deleting top-down shifts every
  // index below the deleted row.
  const daCancellare = [];
  righe.forEach((r, i) => {
    const t = Date.parse(String(r[0] || ''));
    // A row whose date cannot be parsed is left alone rather than silently
    // kept forever OR silently deleted — it gets reported instead.
    if (Number.isFinite(t) && t < limite) daCancellare.push(i + 2);
  });
  if (!daCancellare.length) return;

  // One batchUpdate for the whole sweep: a call per row hits the 50-subrequest
  // ceiling at about 47 rows and dies inside waitUntil, where nothing reports
  // it. See deleteRows in sheets.js.
  const gid = await tabGid(env, env.ORDERS_SHEET_ID, ORDERS_TAB);
  await deleteRows(env, env.ORDERS_SHEET_ID, gid, daCancellare);
  console.log(`retention: cancellate ${daCancellare.length} righe oltre ${RETENTION_DAYS} giorni`);

  const senzaData = righe.filter((r) => r[1] && !Number.isFinite(Date.parse(String(r[0] || ''))));
  if (senzaData.length) {
    console.warn(`retention: ${senzaData.length} righe con data illeggibile, non toccate`);
  }
}

/* ------------------------------------------------------------------ router */

const AZIONI_ADMIN = {
  adminOrders, adminPivot, adminArchive, adminAddOrder,
  adminCatalog, adminUpsertProduct, adminSetAvailability, adminSetPrice,
  adminDeleteProduct, adminToggleOrders,
};

async function route(b, env, ip, ctx) {
  if (b.action === 'order') return actionOrder(b, env, ip, ctx);

  if (b.action === 'adminLogin') {
    const r = await checkPin(env, b.pin, ip);
    if (!r.ok) {
      // Somebody is working through the PIN space from many addresses. The
      // owner is the only person who can react (change the PIN, call someone),
      // and until now nothing told him.
      if (r.allarme) ctx.waitUntil(avvisaAttacco(env));
      return json({ ok: false, error: r.error }, env);
    }
    return json({ ok: true, token: await issueToken(env) }, env);
  }

  // hasOwnProperty, not a plain lookup: `action: "constructor"` on an object
  // literal returns a truthy value that walks straight past `if (!fn)`.
  const fn = Object.prototype.hasOwnProperty.call(AZIONI_ADMIN, b.action)
    ? AZIONI_ADMIN[b.action]
    : null;
  if (!fn) return json({ ok: false, error: 'azione sconosciuta' }, env, 400);

  // Fail closed: an unknown or expired token never reaches a handler.
  if (!(await verifyToken(env, b.token))) {
    return json({ ok: false, error: 'sessione scaduta', scaduta: true }, env, 401);
  }
  return json(await fn(b, env), env);
}

/* ---------------------------------------------------------- customer order */

async function actionOrder(b, env, ip, ctx) {
  if (b.esca) return json({ ok: true, codice: 'GRAZIE' }, env);   // honeypot: lie politely

  if (await ordiniChiusi(env)) {
    return json({ ok: false, error: 'In questo momento le prenotazioni sono chiuse.' }, env);
  }

  // Before the sheet read below, which is the expensive part and which happens
  // before the anti-bot gate. One customer sends one order; six a minute is
  // already generous for retries.
  //
  // This one fails OPEN, unlike the PIN limiter, and the asymmetry is the
  // point: a missing limiter on the login would expose the customer archive,
  // while a missing limiter here would close the shop. Losing quota is
  // recoverable; refusing every order of the morning is not.
  if (env.ORD_IP) {
    const q = await env.ORD_IP.limit({ key: `ord:${ip}` });
    if (!q.success) {
      return json({
        ok: false,
        error: 'Hai appena mandato una prenotazione. Aspetta un minuto e riprova.',
      }, env, 429);
    }
  } else {
    console.error('ORD_IP non configurato: endpoint ordini senza limite per IP');
  }

  const cliente = cleanCustomer(b);
  if (cliente.error) return json({ ok: false, error: cliente.error }, env);

  const ritiro = String(b.ritiro || '').trim();
  if (!isValidDay(ritiro)) {
    return json({ ok: false, error: 'data di ritiro non valida' }, env);
  }
  // The day must still be bookable when the request ARRIVES, not when the page
  // was opened: a checkout left open all day used to submit a closed day, which
  // then vanished from the shopping list.
  const oggi = dayString(new Date(), tz(env));
  if (ritiro < oggi) {
    return json({ ok: false, error: 'Quel giorno è passato. Scegli un altro giorno.' }, env);
  }
  const sede = shopForDay(ritiro, sedi(env));
  if (!sede) {
    return json({ ok: false, error: 'Quel giorno siamo chiusi. Scegli un altro giorno.' }, env);
  }

  const items = cleanItems(b.articoli);
  if (items.error) return json({ ok: false, error: items.error }, env);
  const payload = itemsJson(items.lista);
  if (payload.error) return json({ ok: false, error: payload.error }, env);

  const righe = await readRange(env, env.ORDERS_SHEET_ID, `${ORDERS_TAB}!A2:L`);

  // Idempotency FIRST, before the anti-bot gate and the counters. A Turnstile
  // token is single use, so a check placed after it is unreachable in exactly
  // the case it exists for: the write landed, the response did not come back,
  // the customer retried.
  const clientOrderId = String(b.clientOrderId || '').slice(0, 80);
  if (clientOrderId) {
    const esistente = righe.find((r) => String(r[2]) === clientOrderId);
    if (esistente) return json({ ok: true, codice: String(esistente[1]), ripetuto: true }, env);
  }

  const gate = await antiBot(b, env);
  if (!gate.ok) return json(gate, env);

  const cap = await circuitBreaker(righe, env, cliente.telefono, oggi);
  if (!cap.ok) return json(cap, env);

  const totale = items.lista.reduce(
    (s, a) => s + (a.prezzoUnitario || 0) * a.qta, 0,
  );
  const codice = await codiceLibero(righe);

  await appendRow(env, env.ORDERS_SHEET_ID, ORDERS_TAB, [
    new Date().toISOString(), codice, clientOrderId, ritiro,
    cliente.nome, cliente.telefono, sede.id,
    String(b.note || '').slice(0, 300),
    payload.json, Math.round(totale * 100) / 100, 'attivo', 'sito',
  ]);

  // The row is written: the order exists and the customer must be told NOW.
  // Telegram runs after the response, because it is a round trip to a third
  // party on the critical path of a customer standing in the street with one
  // bar of signal. waitUntil keeps the isolate alive until it finishes, so
  // nothing is dropped — it just stops being the customer's problem.
  const avviso = notifyTelegram(env, {
    codice, ritiro, sede, cliente, articoli: items.lista, note: b.note,
  });
  if (ctx && ctx.waitUntil) ctx.waitUntil(avviso);
  else await avviso;

  return json({ ok: true, codice }, env);
}

// A 5-char code is 1 in 28 million, but with a month of orders in the sheet the
// birthday bound makes a collision a matter of percent — and the code is what
// the customer quotes at the counter, so duplicates are ambiguous there too.
async function codiceLibero(righe) {
  const usati = new Set(righe.map((r) => String(r[1])));
  for (let i = 0; i < 12; i++) {
    const c = makeCode();
    if (!usati.has(c)) return c;
  }
  return `${makeCode()}X`;
}

async function antiBot(b, env) {
  const secret = env.TURNSTILE_SECRET;
  if (!secret) {
    // Fail CLOSED. An anonymous write endpoint with no gate is an invitation,
    // and the escape hatch is deliberately awkward to type.
    if (env.TURNSTILE_DISABILITATO_ACCETTO_IL_RISCHIO === 'si') return { ok: true };
    return {
      ok: false,
      error: 'Il sito non è ancora pronto a ricevere prenotazioni. Riprova più tardi o chiamaci.',
    };
  }
  const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ secret, response: String(b.turnstileToken || '') }),
  });
  if (!res.ok) return { ok: false, error: 'verifica anti-bot non disponibile, riprova' };
  const out = await res.json();
  if (!out.success) return { ok: false, error: 'verifica anti-bot fallita, ricarica la pagina' };
  return { ok: true };
}

// Bounds the damage of anything that gets past the gate. A real shop does
// 50-150 orders a day; these caps cost nothing legitimate.
async function circuitBreaker(righe, env, telefono, oggi) {
  const maxGiorno = Number(env.MAX_ORDINI_GIORNO || 300);
  const maxTel = Number(env.MAX_ORDINI_TELEFONO || 5);
  const cifre = telefono.replace(/\D/g, '');
  let totale = 0;
  let perTel = 0;
  for (const r of righe) {
    // Column A is an ISO timestamp in UTC; `oggi` is the date in Rome. Slicing
    // the first ten characters compares the two directly, so between midnight
    // and 01:00 Rome (02:00 in summer) every row still carries YESTERDAY in
    // UTC and counts toward nothing. Convert instead of slicing.
    if (giornoRoma(r[0], env) !== oggi) continue;
    totale++;
    if (cifre && String(r[5]).replace(/\D/g, '') === cifre) perTel++;
  }
  if (totale >= maxGiorno) {
    return { ok: false, error: 'Abbiamo già tante prenotazioni per oggi. Chiamaci e risolviamo a voce.' };
  }
  if (perTel >= maxTel) {
    return { ok: false, error: 'Hai già diverse prenotazioni attive. Chiamaci per aggiungere altro.' };
  }
  return { ok: true };
}

async function notifyTelegram(env, o) {
  const token = env.TELEGRAM_TOKEN;
  const chats = String(env.TELEGRAM_CHAT_ID || '')
    .split(',').map((s) => s.trim()).filter(Boolean);
  if (!token || !chats.length) return;

  const righe = o.articoli
    .map((a) => `• ${a.nome} ${a.qta} ${a.unita}${a.prep ? ` (${a.prep})` : ''}`)
    .join('\n');
  const testo = `🐟 Ordine ${o.codice} — ritiro ${o.ritiro} (${o.sede.nome})\n`
    + `${o.cliente.nome} · ${o.cliente.telefono}\n${righe}`
    + (o.note ? `\nNote: ${String(o.note).slice(0, 300)}` : '');

  // An order must never fail because Telegram hiccuped — but a failure must
  // never be invisible either. `.catch()` alone only sees network errors: a
  // wrong token, a bot removed from the group or a bad chat_id all come back as
  // a perfectly successful fetch carrying HTTP 400, and the owner simply never
  // hears about the order. That is the one failure that costs a sale.
  await Promise.all(chats.map(async (chat) => {
    try {
      const res = await fetch(
        `https://api.telegram.org/bot${token}/sendMessage`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ chat_id: chat, text: testo.slice(0, 4000) }),
        },
      );
      if (!res.ok) {
        // Telegram's own description says what is wrong ("chat not found",
        // "bot was kicked"). Worth logging; it is not worth 2 KB of it.
        const dettaglio = (await res.text().catch(() => '')).slice(0, 200);
        console.error(`telegram ${res.status} su chat ${chat}: ${dettaglio}`);
      }
    } catch (e) {
      console.error(`telegram non raggiungibile per chat ${chat}`, e);
    }
  }));
}

// Sent once an hour at most: under an attack this path runs on every refused
// request, and a thousand identical alerts would be its own denial of service
// on the one channel the owner reads.
async function avvisaAttacco(env) {
  const token = env.TELEGRAM_TOKEN;
  const chats = String(env.TELEGRAM_CHAT_ID || '')
    .split(',').map((s) => s.trim()).filter(Boolean);
  if (!token || !chats.length || !env.RATE) return;

  try {
    if (await env.RATE.get('allarme_pin')) return;
    await env.RATE.put('allarme_pin', '1', { expirationTtl: 3600 });
  } catch (e) {
    console.error('flag allarme PIN non scritto', e);
    return;             // better silent than a thousand messages
  }

  const testo = '⚠️ Qualcuno sta provando molti PIN diversi sull\'area titolare. '
    + 'Il pannello si sta difendendo da sé e nessuno è entrato. '
    + 'Se vuoi essere tranquillo, fammi cambiare il PIN.';
  await Promise.all(chats.map((chat) => fetch(
    `https://api.telegram.org/bot${token}/sendMessage`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chat, text: testo }),
    },
  ).catch((e) => console.error('telegram allarme', e))));
}

/* ------------------------------------------------------------------- admin */

async function leggiOrdini(env) {
  const righe = await readRange(env, env.ORDERS_SHEET_ID, `${ORDERS_TAB}!A2:L`);
  return righe
    .map((v, i) => ({
      riga: i + 2,
      quando: String(v[0] || ''),
      codice: String(v[1] || ''),
      clientOrderId: String(v[2] || ''),
      ritiro: String(v[3] || '').slice(0, 10),
      nome: String(v[4] || ''),
      telefono: String(v[5] || ''),
      sede: String(v[6] || ''),
      note: String(v[7] || ''),
      articoli: parseItems(v[8]),
      totaleStimato: toNumber(v[9]) || 0,
      stato: String(v[10] || 'attivo'),
      origine: String(v[11] || 'sito'),
    }))
    .filter((o) => o.codice);
}

async function adminOrders(b, env) {
  const day = isValidDay(String(b.date || '')) ? b.date : dayString(new Date(), tz(env));
  const tutti = await leggiOrdini(env);
  return {
    ok: true,
    date: day,
    ordiniAperti: !(await ordiniChiusi(env)),
    orders: tutti.filter((o) => o.ritiro === day),
  };
}

async function adminPivot(b, env) {
  const giorni = Math.max(1, Math.min(Number(b.days) || 3, 14));
  const from = isValidDay(String(b.from || '')) ? b.from : dayString(new Date(), tz(env));
  const per = new Map();

  for (const o of await leggiOrdini(env)) {
    if (o.stato !== 'attivo' || o.ritiro < from) continue;
    if (!per.has(o.ritiro)) per.set(o.ritiro, { ordini: 0, pesci: new Map() });
    const g = per.get(o.ritiro);
    g.ordini++;
    for (const a of o.articoli) {
      const nome = String(a && a.nome ? a.nome : '').trim();
      const qta = Number(a && a.qta);
      // Skip junk rather than let it poison the shopping list.
      if (!nome || !Number.isFinite(qta) || qta <= 0) continue;
      const k = `${nome}|${a.unita || ''}`;
      if (!g.pesci.has(k)) g.pesci.set(k, { nome, unita: a.unita || '', qta: 0 });
      g.pesci.get(k).qta += qta;
    }
  }

  const days = [...per.keys()].sort().slice(0, giorni).map((data) => ({
    data,
    ordini: per.get(data).ordini,
    pesci: [...per.get(data).pesci.values()].sort((a, z) => z.qta - a.qta),
  }));
  return { ok: true, days };
}

async function adminArchive(b, env) {
  const codice = String(b.codice || '');
  const ordini = await leggiOrdini(env);
  const match = ordini.filter((o) => o.codice === codice);
  if (!match.length) return { ok: false, error: 'ordine non trovato' };
  // Codes are now checked for uniqueness on write, but a sheet filled by the
  // old backend may still hold a collision: refuse rather than guess which one.
  if (match.length > 1) {
    return { ok: false, error: `codice ${codice} duplicato nel foglio, correggilo a mano` };
  }
  const target = match[0];

  // Re-read the code at that exact row before writing: the retention job may
  // have deleted rows since the list was built, which would shift every index
  // and archive a different customer's order.
  const check = await readRange(env, env.ORDERS_SHEET_ID, `${ORDERS_TAB}!B${target.riga}`);
  if (String((check[0] || [])[0] || '') !== codice) {
    return { ok: false, error: 'il foglio è cambiato, ricarica e riprova' };
  }
  await updateCell(env, env.ORDERS_SHEET_ID, `${ORDERS_TAB}!K${target.riga}`,
    b.archiviato ? 'archiviato' : 'attivo');
  return { ok: true };
}

async function adminAddOrder(b, env) {
  const items = cleanItems(b.articoli);
  if (items.error) return { ok: false, error: items.error };
  const payload = itemsJson(items.lista);
  if (payload.error) return { ok: false, error: payload.error };

  const ritiro = isValidDay(String(b.ritiro || '')) ? b.ritiro : dayString(new Date(), tz(env));
  const righe = await readRange(env, env.ORDERS_SHEET_ID, `${ORDERS_TAB}!A2:L`);

  // Same idempotency contract as the customer endpoint, and for the same
  // reason: the write can land while the response is lost. The panel mints one
  // key per draft, so a second tap on "Registra" returns the FIRST code
  // instead of writing a second order — a duplicate nobody notices, because
  // its code is on no parcel and it still shows up in the shopping list.
  const clientOrderId = String(b.clientOrderId || '').slice(0, 80);
  if (clientOrderId) {
    const esistente = righe.find((r) => String(r[2]) === clientOrderId);
    if (esistente) return { ok: true, codice: String(esistente[1]), ripetuto: true };
  }

  const codice = await codiceLibero(righe);
  // The counter can book any day, closed ones included: the weekday rule exists
  // to stop a CUSTOMER choosing a shut shop, not to stop the owner.
  const sede = shopForDay(ritiro, sedi(env));
  const totale = items.lista.reduce((s, a) => s + (a.prezzoUnitario || 0) * a.qta, 0);

  await appendRow(env, env.ORDERS_SHEET_ID, ORDERS_TAB, [
    new Date().toISOString(), codice, clientOrderId || `admin-${codice}`, ritiro,
    String(b.nome || '').trim().slice(0, 80) || '(banco)',
    String(b.telefono || '').slice(0, 24),
    sede ? sede.id : '', String(b.note || '').slice(0, 300),
    payload.json, Math.round(totale * 100) / 100, 'attivo', 'admin',
  ]);
  return { ok: true, codice };
}

async function adminCatalog(b, env) {
  const righe = await readRange(env, env.CATALOG_SHEET_ID, `${CATALOG_TAB}!A2:J`);
  const products = righe
    .map((v, i) => {
      const o = { riga: i + 2 };
      CATALOG_HEAD.forEach((h, c) => { o[h] = String(v[c] == null ? '' : v[c]); });
      return o;
    })
    .filter((p) => p.id.trim());
  return { ok: true, products };
}

async function adminUpsertProduct(b, env) {
  // Validated here and not only in the panel: "the client already checks" stops
  // being true the first time a request is replayed, and an unchecked price
  // goes straight onto the customer's screen.
  const pulito = cleanProduct(b.product);
  if (pulito.error) return { ok: false, error: pulito.error };
  const p = pulito.product;
  const id = p.id;

  const row = CATALOG_HEAD.map((h) => String(p[h] == null ? '' : p[h]));

  const righe = await readRange(env, env.CATALOG_SHEET_ID, `${CATALOG_TAB}!A2:J`);
  const t = findCatalogRow(righe, id);
  if (t.error) return { ok: false, error: t.error };
  if (t.riga) {
    // Optimistic concurrency. This write replaces all ten columns, and the
    // panel does not poll: the owner can have the product sheet open since
    // 7:30 while he raises a price from his phone at 9:00, and saving would
    // then put the old price back. `atteso` is the row as the panel last read
    // it; if the sheet has moved on, refuse and let him reload — the same
    // answer adminArchive gives when a row has shifted under it.
    if (b.atteso) {
      if (!sameRow(b.atteso, righe[t.riga - 2])) {
        return { ok: false, error: 'il foglio è cambiato da quando hai aperto la scheda, ricarica e riprova' };
      }
    } else {
      // Not fatal: refusing would lock the owner out of his own panel if a
      // cached copy of admin.js ever stops sending it. Logged so it is visible.
      console.warn(`adminUpsertProduct senza 'atteso' su ${id}: scrittura non verificata`);
    }
    await updateRow(env, env.CATALOG_SHEET_ID, `${CATALOG_TAB}!A${t.riga}:J${t.riga}`, row);
    return { ok: true, updated: true };
  }
  await appendRow(env, env.CATALOG_SHEET_ID, CATALOG_TAB, row);
  return { ok: true, created: true };
}

// One cell, not the whole row. "Esaurisci" used to send back the product as the
// last catalogue load saw it, so a price the owner had changed in the sheet
// meanwhile came back to its old value — a lost write with no version check,
// and the panel has no polling, so the copy in memory can be hours old.
// Availability is the one field that button is about.
async function adminSetAvailability(b, env) {
  const id = normalizeId(b.id);
  if (!id) return { ok: false, error: 'id mancante' };
  const righe = await readRange(env, env.CATALOG_SHEET_ID, `${CATALOG_TAB}!A2:J`);
  const t = findCatalogRow(righe, id);
  if (t.error) return { ok: false, error: t.error };
  if (!t.riga) return { ok: false, error: 'prodotto non trovato' };
  const valore = isTrue(b.disponibile) ? 'SI' : 'NO';
  await updateCell(env, env.CATALOG_SHEET_ID, `${CATALOG_TAB}!H${t.riga}`, valore);
  return { ok: true, disponibile: valore };
}

// One cell, column G, and nothing else. Changing prices is THE daily job: the
// owner retypes a handful of them every morning, standing at the counter. Doing
// it through adminUpsertProduct would mean sending the whole product back and
// overwriting nine other columns with whatever the panel last read — the lost
// write that adminSetAvailability exists to avoid, on the field that is most
// often stale precisely because it is the one that changes.
async function adminSetPrice(b, env) {
  const id = normalizeId(b.id);
  if (!id) return { ok: false, error: 'id mancante' };
  const prezzo = cleanPrice(b.prezzo);
  if (prezzo.error) return { ok: false, error: prezzo.error };

  const righe = await readRange(env, env.CATALOG_SHEET_ID, `${CATALOG_TAB}!A2:J`);
  const t = findCatalogRow(righe, id);
  if (t.error) return { ok: false, error: t.error };
  if (!t.riga) return { ok: false, error: 'prodotto non trovato' };
  await updateCell(env, env.CATALOG_SHEET_ID, `${CATALOG_TAB}!G${t.riga}`, prezzo.valore);
  return { ok: true, prezzo: prezzo.valore };
}

async function adminDeleteProduct(b, env) {
  const id = normalizeId(b.id);
  if (!id) return { ok: false, error: 'id mancante' };
  const righe = await readRange(env, env.CATALOG_SHEET_ID, `${CATALOG_TAB}!A2:J`);
  const t = findCatalogRow(righe, id);
  if (t.error) return { ok: false, error: t.error };
  if (!t.riga) return { ok: false, error: 'prodotto non trovato' };
  const gid = await tabGid(env, env.CATALOG_SHEET_ID, CATALOG_TAB);
  await deleteRow(env, env.CATALOG_SHEET_ID, gid, t.riga);
  return { ok: true };
}

async function adminToggleOrders(b, env) {
  if (!env.RATE) return { ok: false, error: 'storage KV non configurato' };
  await env.RATE.put('ordini_chiusi', b.aperti ? '0' : '1');
  return { ok: true, ordiniAperti: !!b.aperti };
}
