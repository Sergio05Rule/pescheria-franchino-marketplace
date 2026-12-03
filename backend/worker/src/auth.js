/* Admin authentication.
 *
 * Apps Script could not accept an Authorization header (a CORS preflight it
 * was unable to answer), so the PIN travelled in the body of EVERY admin
 * request. A Worker answers preflights, so the PIN is sent once and swapped
 * for a short-lived signed token.
 *
 * The token is an HMAC over "expiry" with a server-side secret: no session
 * storage, nothing to expire server side, and it cannot be forged without the
 * secret. It is not a JWT on purpose — there is one claim, and a format with
 * an `alg` field invites algorithm-confusion mistakes.
 */

const TTL_SECONDS = 8 * 3600;   // one working day

function enc(s) {
  return new TextEncoder().encode(s);
}

async function hmacKey(secret) {
  return crypto.subtle.importKey(
    'raw', enc(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'],
  );
}

function hex(buf) {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function issueToken(env) {
  const secret = env.SESSION_SECRET;
  if (!secret) throw new Error('SESSION_SECRET non configurato');
  const exp = Math.floor(Date.now() / 1000) + TTL_SECONDS;
  const sig = await crypto.subtle.sign('HMAC', await hmacKey(secret), enc(String(exp)));
  return `${exp}.${hex(sig)}`;
}

export async function verifyToken(env, token) {
  const secret = env.SESSION_SECRET;
  if (!secret || typeof token !== 'string') return false;
  const [expRaw, sig] = token.split('.');
  const exp = Number(expRaw);
  if (!Number.isFinite(exp) || exp * 1000 < Date.now()) return false;
  const expected = hex(
    await crypto.subtle.sign('HMAC', await hmacKey(secret), enc(expRaw)),
  );
  return timingSafeEqual(sig || '', expected);
}

// Constant-time compare so the signature cannot be guessed byte by byte.
function timingSafeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/* --------------------------------------------------------------- PIN check */

// A 6-digit PIN is a million guesses. Without a lockout a reviewer worked out
// the whole space falls in a few hours, and every wrong guess also occupies an
// execution slot. So failures are counted per IP in KV and the endpoint closes
// after a handful of attempts.
const MAX_TENTATIVI = 8;
const FINESTRA_SECONDI = 900;

export async function checkPin(env, pin, ip) {
  const atteso = env.ADMIN_PIN;
  if (!atteso) return { ok: false, error: 'ADMIN_PIN non configurato sul server' };

  const chiave = `pin:${ip}`;
  let tentativi = 0;
  if (env.RATE) {
    tentativi = Number((await env.RATE.get(chiave)) || 0);
    if (tentativi >= MAX_TENTATIVI) {
      return { ok: false, error: 'Troppi tentativi. Riprova tra un quarto d\'ora.' };
    }
  }

  if (!timingSafeEqual(String(pin || ''), String(atteso))) {
    if (env.RATE) {
      await env.RATE.put(chiave, String(tentativi + 1), {
        expirationTtl: FINESTRA_SECONDI,
      });
    }
    return { ok: false, error: 'PIN errato' };
  }

  if (env.RATE) await env.RATE.delete(chiave);
  return { ok: true };
}
