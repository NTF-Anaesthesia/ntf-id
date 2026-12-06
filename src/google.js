// Google's server redirect flow: the sign-in address, the code swap and the ID token check.
// The ID token check uses WebCrypto (RS256 against Google's published keys); no library.

export const GOOGLE_AUTH = 'https://accounts.google.com/o/oauth2/v2/auth';
export const GOOGLE_TOKEN = 'https://oauth2.googleapis.com/token';
export const GOOGLE_JWKS = 'https://www.googleapis.com/oauth2/v3/certs';
const ISSUERS = ['https://accounts.google.com', 'accounts.google.com'];
const KEY_TTL_MS = 60 * 60 * 1000;
const SKEW_S = 60;

let keyCache = { at: 0, keys: [] };
export function resetKeyCache() { keyCache = { at: 0, keys: [] }; }

export function authUrl({ clientId, redirectUri, state, nonce }) {
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: 'openid email profile',
    state,
    nonce,
    prompt: 'select_account',
  });
  return `${GOOGLE_AUTH}?${params}`;
}

// Swaps the one-time code for tokens. Returns the ID token string, or an error word.
export async function swapCode({ code, clientId, clientSecret, redirectUri }) {
  const res = await fetch(GOOGLE_TOKEN, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code,
      client_id: clientId,
      client_secret: clientSecret,
      redirect_uri: redirectUri,
      grant_type: 'authorization_code',
    }),
  });
  if (!res.ok) return { error: `token swap ${res.status}` };
  const body = await res.json().catch(() => ({}));
  if (!body.id_token) return { error: 'no id token' };
  return { idToken: body.id_token };
}

export function b64urlDecode(s) {
  s = s.replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4) s += '=';
  return Uint8Array.from(atob(s), (ch) => ch.charCodeAt(0));
}

function decodeJson(part) {
  return JSON.parse(new TextDecoder().decode(b64urlDecode(part)));
}

async function googleKey(kid) {
  const fresh = Date.now() - keyCache.at < KEY_TTL_MS;
  let jwk = fresh && keyCache.keys.find((k) => k.kid === kid);
  if (!jwk) {
    const res = await fetch(GOOGLE_JWKS);
    if (!res.ok) return null;
    const { keys } = await res.json();
    keyCache = { at: Date.now(), keys: Array.isArray(keys) ? keys : [] };
    jwk = keyCache.keys.find((k) => k.kid === kid);
  }
  if (!jwk || jwk.kty !== 'RSA') return null;
  return crypto.subtle.importKey('jwk', { kty: 'RSA', n: jwk.n, e: jwk.e },
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
}

// Checks a Google ID token. Returns { claims } or { error }.
export async function verifyIdToken(jwt, { clientId, nonce, now = Date.now() }) {
  if (typeof jwt !== 'string') return { error: 'token shape' };
  const parts = jwt.split('.');
  if (parts.length !== 3) return { error: 'token shape' };
  let header;
  let claims;
  try {
    header = decodeJson(parts[0]);
    claims = decodeJson(parts[1]);
  } catch {
    return { error: 'token shape' };
  }
  if (!header || typeof header !== 'object' || !claims || typeof claims !== 'object') return { error: 'token shape' };
  if (header.alg !== 'RS256' || typeof header.kid !== 'string') return { error: 'token alg' };
  const key = await googleKey(header.kid);
  if (!key) return { error: 'token key unknown' };
  let ok = false;
  try {
    ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64urlDecode(parts[2]),
      new TextEncoder().encode(`${parts[0]}.${parts[1]}`));
  } catch {
    ok = false;
  }
  if (!ok) return { error: 'token signature' };
  if (claims.aud !== clientId) return { error: 'token aud' };
  if (!ISSUERS.includes(claims.iss)) return { error: 'token iss' };
  const nowS = now / 1000;
  if (typeof claims.exp !== 'number' || claims.exp + SKEW_S < nowS) return { error: 'token expired' };
  if (typeof claims.iat === 'number' && claims.iat - SKEW_S > nowS) return { error: 'token from the future' };
  if (!nonce || claims.nonce !== nonce) return { error: 'token nonce' };
  if (claims.email_verified !== true) return { error: 'email not verified' };
  if (typeof claims.sub !== 'string' || !claims.sub) return { error: 'token sub' };
  if (typeof claims.email !== 'string' || !claims.email.includes('@')) return { error: 'token email' };
  return { claims };
}
