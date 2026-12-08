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

// A short PIN is only safe if the server can really count the guesses, and the
// first version of this could not. It kept the count in KV, and KV is the wrong
// tool for a threshold counter, for three independent reasons:
//
//  1. read-modify-write is not atomic. Five hundred parallel logins all read
//     the same value, all pass `tentativi >= MAX`, and all write "1". The
//     counter advances by ONE per round trip instead of one per attempt.
//  2. KV reads are served from a per-colo cache whose TTL defaults to 60s and
//     cannot be set below 60s, and a write takes up to 60s to propagate. The
//     read is stale by construction.
//  3. KV caps writes to the same key at about one per second. Hammering the
//     endpoint makes the `put` fail, so the attempts that matter most are the
//     ones that do not get counted.
//
// So the real limiter is now the Rate Limiting binding: atomic, in-memory at
// the edge, free, and immune to all three. KV stays as the long-window lockout
// on top, which it can do correctly once bursts are already capped.
//
// Two bindings, because they answer different questions:
//   PIN_IP  — this address is guessing          (stops one attacker)
//   PIN_TOT — somebody is guessing, anywhere    (stops a botnet, and an IPv6
//             /64, where one machine owns 2^64 source addresses and a per-IP
//             limit means nothing)
const MAX_TENTATIVI = 8;
const FINESTRA_SECONDI = 900;

async function limitiPin(env, ip) {
  // Fail CLOSED. Everything else in this project does: no Turnstile means no
  // orders, no ALLOWED_ORIGIN means no caller. The PIN guards thirty days of
  // customer names and phone numbers, so a missing limiter must refuse the
  // login rather than quietly serve an unlimited one — which is what the old
  // `if (env.RATE)` did.
  if (!env.PIN_IP || !env.PIN_TOT || !env.RATE) {
    console.error('limitatori del PIN non configurati: login rifiutato per sicurezza');
    return { ok: false, error: 'Il pannello non è configurato. Riprova più tardi.' };
  }

  // Per IP first, on purpose: a single flooding address burns its own quota
  // and never reaches the global counter, so it cannot lock the owner out.
  const perIp = await env.PIN_IP.limit({ key: `pin:${ip}` });
  if (!perIp.success) {
    return { ok: false, error: 'Troppi tentativi. Aspetta un minuto e riprova.' };
  }

  const globale = await env.PIN_TOT.limit({ key: 'pin' });
  if (!globale.success) {
    return {
      ok: false,
      error: 'Troppi tentativi sul pannello in questo momento. Riprova tra qualche minuto.',
      allarme: true,
    };
  }
  return { ok: true };
}

export async function checkPin(env, pin, ip) {
  const atteso = env.ADMIN_PIN;
  if (!atteso) return { ok: false, error: 'ADMIN_PIN non configurato sul server' };

  const limiti = await limitiPin(env, ip);
  if (!limiti.ok) return limiti;

  const chiave = `pin:${ip}`;
  // Now that bursts are capped at a few per minute, this counter converges: the
  // attempts arrive far enough apart for KV to keep up.
  const tentativi = Number((await env.RATE.get(chiave)) || 0);
  if (tentativi >= MAX_TENTATIVI) {
    return { ok: false, error: 'Troppi tentativi. Riprova tra un quarto d\'ora.' };
  }

  if (!timingSafeEqual(String(pin || ''), String(atteso))) {
    // A failed write must not hand out a free attempt, but it must not lock the
    // owner out either: the two atomic limiters above already held the line.
    try {
      await env.RATE.put(chiave, String(tentativi + 1), {
        expirationTtl: FINESTRA_SECONDI,
      });
    } catch (e) {
      console.error('contatore tentativi PIN non scritto', e);
    }
    return { ok: false, error: 'PIN errato' };
  }

  try {
    await env.RATE.delete(chiave);
  } catch (e) {
    console.error('azzeramento tentativi PIN fallito', e);
  }
  return { ok: true };
}
