/* Shared helpers: validation, codes, dates.
 *
 * Every validator here exists because a reviewer produced a concrete failure
 * scenario for its absence. Read the comments before relaxing one.
 */

export const ORDER_HEAD = ['quando', 'codice', 'clientOrderId', 'ritiro', 'nome',
  'telefono', 'sede', 'note', 'articoli', 'totaleStimato', 'stato', 'origine'];
export const CATALOG_HEAD = ['id', 'nome', 'categoria', 'unita', 'passo', 'minimo',
  'prezzo', 'disponibile', 'preparazioni', 'immagine'];

/* ------------------------------------------------------------------- codes */

// 'E' is excluded on purpose: Sheets reads "234E5" as scientific notation and
// stores 23400000, so the customer would quote a code the sheet does not hold.
// Also no look-alikes (I/O/0/1).
const ALPHABET = 'ABCDFGHJKLMNPQRSTUVWXYZ23456789';

export function makeCode() {
  const bytes = new Uint8Array(5);
  crypto.getRandomValues(bytes);
  let s = '';
  for (const b of bytes) s += ALPHABET[b % ALPHABET.length];
  return s;
}

/* ------------------------------------------------------------------- dates */

// Calendar-valid, not just regex-shaped: "2026-02-31" must not become a ghost
// day in the shopping list.
export function isValidDay(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  // Date.UTC maps years 0-99 onto 1900-1999, so a round-trip check would fail
  // for "0042-01-01" and report a valid date as invalid. Pin the year back.
  if (y < 100) dt.setUTCFullYear(y);
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export function dayString(date, tz) {
  // en-CA gives YYYY-MM-DD. The timezone is explicit so the Worker, the sheet
  // and the shop never disagree about which day an order belongs to.
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(date);
}

// Which shop serves a given day, from the same weekday map the site uses.
export function shopForDay(day, sedi) {
  const [y, m, d] = day.split('-').map(Number);
  const weekday = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return sedi.find((s) => s.giorni.includes(weekday)) || null;
}

/* -------------------------------------------------------------- validation */

// Exported because the browser cannot import this file (no build step, and the
// panel is a classic script): web/assets/js/admin.js keeps a mirror of these
// numbers so demo mode refuses exactly what the Worker refuses, and
// test/lib.test.mjs reads both files and fails if they ever drift apart.
export const MAX_ARTICOLI = 60;
export const MAX_QTA = 200;
export const MAX_JSON = 9000;
export const MAX_PREZZO = 9999;

export const UNITA = ['kg', 'pz', 'conf'];

// Returns {lista} or {error}. A non-array here used to reach the sheet and then
// throw inside the Telegram formatter, which left the order written, the
// notification unsent, and the shopping list broken for every day that row
// covered — until retention removed it.
export function cleanItems(raw) {
  if (!Array.isArray(raw)) return { error: 'carrello non valido' };
  if (raw.length === 0) return { error: 'carrello vuoto' };
  if (raw.length > MAX_ARTICOLI) return { error: 'troppi articoli' };

  const lista = [];
  for (const a of raw) {
    if (!a || typeof a !== 'object' || Array.isArray(a)) {
      return { error: 'articolo non valido' };
    }
    const nome = String(a.nome ?? '').trim().slice(0, 80);
    if (!nome) return { error: 'articolo senza nome' };

    // Must be a finite POSITIVE number. A negative quantity used to be summed
    // straight into the pivot, so one crafted order could make the owner's
    // shopping list say the opposite of reality.
    const qta = Number(a.qta);
    if (!Number.isFinite(qta) || qta <= 0 || qta > MAX_QTA) {
      return { error: `quantità non valida per ${nome}` };
    }

    const unita = UNITA.includes(a.unita) ? a.unita : 'kg';
    const prezzo = Number(a.prezzoUnitario);

    lista.push({
      id: String(a.id ?? '').trim().slice(0, 60),
      nome,
      qta: Math.round(qta * 100) / 100,
      unita,
      prep: String(a.prep ?? '').trim().slice(0, 60),
      prezzoUnitario: Number.isFinite(prezzo) && prezzo >= 0 ? prezzo : null,
    });
  }
  return { lista };
}

// Serialised size is capped in CHARACTERS. The old backend truncated the cell
// with slice(0, 4000), which cuts JSON mid-token: the parse then failed, was
// swallowed, and the order was stored with ZERO items while the customer got a
// success code. Silent data loss with a success response is the worst outcome
// available, so this rejects instead.
export function itemsJson(lista) {
  const json = JSON.stringify(lista);
  if (json.length > MAX_JSON) return { error: 'carrello troppo grande' };
  return { json };
}

export function cleanCustomer(b) {
  const nome = String(b.nome ?? '').trim().slice(0, 80);
  const telefono = String(b.telefono ?? '').replace(/[^\d+ ]/g, '').trim().slice(0, 24);
  if (nome.length < 2) return { error: 'nome mancante' };
  const cifre = telefono.replace(/\D/g, '');
  if (cifre.length < 8 || cifre.length > 15) return { error: 'telefono non valido' };
  return { nome, telefono };
}

export function parseItems(cell) {
  try {
    const v = JSON.parse(cell);
    // JSON.parse('"x"') returns a string, and `|| []` would not catch it.
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

export function toNumber(v) {
  const s = String(v ?? '').trim().replace(',', '.');
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

export function isTrue(v) {
  const s = String(v ?? '').trim().toLowerCase();
  return s === 'si' || s === 'sì' || s === 'true' || s === '1' || s === 'x';
}

/* --------------------------------------------------------------- catalogue */

// Normalisation goes on BOTH sides of every id comparison. Matching a
// normalised id against the sheet's raw value meant a hand-typed "Orata "
// never matched, so the panel appended a duplicate instead of updating.
export function normalizeId(v) {
  return String(v ?? '').trim().toLowerCase().replace(/[^a-z0-9-]/g, '-');
}

// The price the owner types in the catalogue list, which is the one thing he
// changes every single morning. Stricter than cleanProduct's price handling on
// purpose: cleanProduct also runs over rows the sheet already holds, where free
// text like "12,50 €" is passed through untouched, while this one is always a
// value somebody just typed into a field he is looking at — so garbage gets a
// sentence back instead of being silently stored or silently dropped.
// Mirrored by validaPrezzo() in web/assets/js/admin.js.
export function cleanPrice(raw) {
  const testo = String(raw ?? '').trim().slice(0, 20);
  const n = toNumber(testo);
  if (testo && n === null) {
    return { error: 'il prezzo deve essere un numero, per esempio 12,50, oppure vuoto per «prezzo del giorno»' };
  }
  if (n !== null && n < 0) return { error: 'il prezzo non può essere negativo' };
  if (n !== null && n > MAX_PREZZO) return { error: 'prezzo troppo alto' };
  // Empty stays empty: it is how the sheet says "prezzo del giorno".
  return { valore: n === null ? '' : String(n) };
}

// Which sheet row a product id refers to — or a refusal, because two rows can
// normalise to the SAME id ("orata" and "Orata ", both typed by hand on
// different mornings) and picking the first one silently is how the owner sells
// out one row while the panel rewrites the other, price column included.
// adminArchive already refuses the twin case on order codes; this is the same
// rule for the catalogue. Mirrored by trovaDemo() in web/assets/js/admin.js.
export function findCatalogRow(righe, id) {
  const trovate = [];
  righe.forEach((r, i) => { if (normalizeId(r[0]) === id) trovate.push(i + 2); });
  if (trovate.length > 1) {
    return { error: `id "${id}" duplicato nel foglio (righe ${trovate.join(', ')}), correggilo a mano` };
  }
  return { riga: trovate.length ? trovate[0] : 0 };
}

// Is the sheet row still what the panel read? Compared field by field, trimmed,
// because the panel holds the RAW cells adminCatalog handed it. Mirrored by
// stessaRiga() in web/assets/js/admin.js for demo mode.
export function sameRow(atteso, riga) {
  const a = CATALOG_HEAD.map((h) => String((atteso || {})[h] ?? '').trim());
  const b = CATALOG_HEAD.map((h, c) => String((riga || [])[c] ?? '').trim());
  return a.join('\u0000') === b.join('\u0000');
}

// Per unit, because the quantities mean different things: half a kilo is an
// ordinary order, half a box of oysters is not a thing.
export const PASSO_DEFAULT = { kg: 0.5, pz: 1, conf: 1 };

// Mirrored by validaProdotto() in web/assets/js/admin.js — demo mode has to
// refuse the same products this does. Until now NOBODY validated a product:
// the panel let the owner save a negative price and a step of -0.5, and the
// customer app would then offer a negative total.
//
// What is refused and what is coerced: refuse what can only be a mistake and
// would reach the customer as a wrong number (a negative price, a step of
// zero); coerce what the Catalogo tab may legitimately already hold, because
// it is typed by hand every morning and the owner must still be able to press
// "Esaurisci" on a row somebody fat-fingered — that write sends the whole row
// back, so a strict rejection here would make a sold-out fish unsellable AND
// unmarkable.
export function cleanProduct(raw) {
  const p = raw || {};
  const id = normalizeId(p.id);
  if (!id) return { error: 'id prodotto mancante' };

  const nome = String(p.nome ?? '').trim().slice(0, 80);
  if (!nome) return { error: 'nome prodotto mancante' };

  const chiesta = String(p.unita ?? '').trim().toLowerCase();
  const unita = UNITA.includes(chiesta) ? chiesta : 'kg';

  // An empty price is legitimate and common: "prezzo del giorno" on the board.
  // Free text the sheet already holds ("12,50 €") travels through untouched —
  // the customer app reads an unparsable price as price-of-the-day — but a
  // negative or absurd number is refused, because nothing downstream
  // questions it.
  const prezzoRaw = String(p.prezzo ?? '').trim().slice(0, 20);
  const prezzo = toNumber(prezzoRaw);
  if (prezzo !== null && prezzo < 0) return { error: 'prezzo negativo' };
  if (prezzo !== null && prezzo > MAX_PREZZO) return { error: 'prezzo troppo alto' };

  const dflt = PASSO_DEFAULT[unita];
  let passo = toNumber(p.passo);
  let minimo = toNumber(p.minimo);
  if (passo === null) passo = dflt;
  if (minimo === null) minimo = dflt;
  if (passo <= 0 || minimo <= 0) {
    return { error: 'passo e minimo devono essere maggiori di zero' };
  }
  if (passo > MAX_QTA || minimo > MAX_QTA) return { error: 'passo o minimo troppo grandi' };
  // Rounded up, not refused: see the coercion rule above. The panel refuses a
  // fractional step at typing time, where the owner can see what he is fixing.
  if (unita !== 'kg') {
    passo = Math.max(1, Math.ceil(passo));
    minimo = Math.max(1, Math.ceil(minimo));
  }

  return {
    product: {
      id,
      nome,
      categoria: String(p.categoria ?? '').trim().slice(0, 40),
      unita,
      passo: String(passo),
      minimo: String(minimo),
      prezzo: prezzo === null ? prezzoRaw : String(prezzo),
      disponibile: isTrue(p.disponibile) ? 'SI' : 'NO',
      preparazioni: String(p.preparazioni ?? '').split(',').map((s) => s.trim())
        .filter(Boolean).slice(0, 12).join(',').slice(0, 200),
      immagine: String(p.immagine ?? '').trim().slice(0, 200),
    },
  };
}
