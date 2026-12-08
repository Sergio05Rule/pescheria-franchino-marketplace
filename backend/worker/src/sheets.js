/* Google Sheets access from a Worker.
 *
 * Apps Script ran AS the owner and had the spreadsheet for free. A Worker has
 * no Google identity, so it authenticates as a service account: sign a JWT with
 * the account's RSA key, swap it for an access token, call the REST API. The
 * owner shares each sheet with the service account's e-mail — see DEPLOY.md.
 *
 * The access token is cached in module scope. An isolate is reused across
 * requests, so most calls skip the token exchange entirely; a cold isolate pays
 * it once (~200 ms) and only for order writes, never for catalogue reads, which
 * go straight to gviz from the browser.
 */

const SCOPE = 'https://www.googleapis.com/auth/spreadsheets';
let cached = { token: null, expires: 0 };

function b64url(bytes) {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function b64urlText(str) {
  return b64url(new TextEncoder().encode(str));
}

// PEM -> CryptoKey. The key arrives as a Worker secret, never from the repo.
async function importKey(pem) {
  const body = pem
    .replace(/-----BEGIN PRIVATE KEY-----/, '')
    .replace(/-----END PRIVATE KEY-----/, '')
    .replace(/\s+/g, '');
  const raw = Uint8Array.from(atob(body), (c) => c.charCodeAt(0));
  return crypto.subtle.importKey(
    'pkcs8', raw,
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false, ['sign'],
  );
}

async function accessToken(env) {
  const now = Math.floor(Date.now() / 1000);
  // 60 s of slack so a token never expires mid-request.
  if (cached.token && cached.expires - 60 > now) return cached.token;

  const email = env.GOOGLE_SA_EMAIL;
  const pem = env.GOOGLE_SA_PRIVATE_KEY;
  if (!email || !pem) throw new Error('service account non configurato');

  const header = b64urlText(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claims = b64urlText(JSON.stringify({
    iss: email,
    scope: SCOPE,
    aud: 'https://oauth2.googleapis.com/token',
    iat: now,
    exp: now + 3600,
  }));
  const key = await importKey(pem.replace(/\\n/g, '\n'));
  const sig = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(`${header}.${claims}`),
  );
  const jwt = `${header}.${claims}.${b64url(new Uint8Array(sig))}`;

  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: jwt,
    }),
  });
  if (!res.ok) throw new Error(`token Google rifiutato: ${res.status}`);
  const data = await res.json();
  cached = { token: data.access_token, expires: now + (data.expires_in || 3600) };
  return cached.token;
}

async function api(env, path, init = {}) {
  const token = await accessToken(env);
  const res = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${path}`, {
    ...init,
    headers: {
      ...(init.headers || {}),
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
  });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Sheets ${res.status}: ${body.slice(0, 200)}`);
  }
  return res.json();
}

export async function readRange(env, sheetId, range) {
  const out = await api(env, `${sheetId}/values/${encodeURIComponent(range)}`);
  return out.values || [];
}

// values.append resolves the target row SERVER side, so two concurrent appends
// cannot land on the same row. That is what replaces Apps Script's LockService.
// It does NOT make the duplicate check atomic — see the idempotency note in
// README.md and why D1 is the next step.
export async function appendRow(env, sheetId, sheetName, row) {
  return api(
    env,
    `${sheetId}/values/${encodeURIComponent(`${sheetName}!A1`)}:append`
      + '?valueInputOption=RAW&insertDataOption=INSERT_ROWS',
    { method: 'POST', body: JSON.stringify({ values: [row] }) },
  );
}

export async function updateCell(env, sheetId, range, value) {
  return api(
    env,
    `${sheetId}/values/${encodeURIComponent(range)}?valueInputOption=RAW`,
    { method: 'PUT', body: JSON.stringify({ values: [[value]] }) },
  );
}

export async function updateRow(env, sheetId, range, values) {
  return api(
    env,
    `${sheetId}/values/${encodeURIComponent(range)}?valueInputOption=RAW`,
    { method: 'PUT', body: JSON.stringify({ values: [values] }) },
  );
}

// Row deletion needs the numeric sheetId (gid), not the tab name.
export async function deleteRow(env, sheetId, gid, rowIndex1Based) {
  return deleteRows(env, sheetId, gid, [rowIndex1Based]);
}

// Many rows, ONE API call. The nightly retention sweep used to call deleteRow
// per row, which is two limits waiting to be hit at the same time: a Worker may
// make 50 subrequests (free plan), and Sheets allows 60 writes a minute. At
// 100 orders a day the thirty-day sweep deletes about a hundred rows, so it
// would throw halfway through — inside ctx.waitUntil, where nobody sees it —
// and the privacy promise would quietly stop being kept.
//
// Google applies the requests in order, so they are sorted DESCENDING: deleting
// row 5 shifts every row below it up by one, and an ascending list would delete
// the wrong rows.
export async function deleteRows(env, sheetId, gid, righe1Based) {
  if (!righe1Based.length) return null;
  const ordinate = [...righe1Based].sort((a, b) => b - a);
  return api(env, `${sheetId}:batchUpdate`, {
    method: 'POST',
    body: JSON.stringify({
      requests: ordinate.map((riga) => ({
        deleteDimension: {
          range: {
            sheetId: gid,
            dimension: 'ROWS',
            startIndex: riga - 1,
            endIndex: riga,
          },
        },
      })),
    }),
  });
}

export async function tabGid(env, sheetId, sheetName) {
  const meta = await api(env, `${sheetId}?fields=sheets.properties`);
  const tab = (meta.sheets || []).find((s) => s.properties.title === sheetName);
  if (!tab) throw new Error(`scheda "${sheetName}" non trovata`);
  return tab.properties.sheetId;
}
