// Test helpers: a fake Google key set, signed ID tokens and a fetch stub. Made-up people only.
import { GOOGLE_JWKS, GOOGLE_TOKEN, resetKeyCache } from '../src/google.js';
import { fakeD1 } from './d1.mjs';

export const CLIENT_ID = 'test-client.apps.googleusercontent.com';

function b64url(input) {
  const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : new Uint8Array(input);
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export async function makeKey(kid) {
  const pair = await crypto.subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
    true, ['sign', 'verify']);
  const jwk = await crypto.subtle.exportKey('jwk', pair.publicKey);
  return { kid, privateKey: pair.privateKey, jwk: { kty: 'RSA', n: jwk.n, e: jwk.e, kid, alg: 'RS256', use: 'sig' } };
}

export async function signJwt(claims, key, header = {}) {
  const h = b64url(JSON.stringify({ alg: 'RS256', kid: key.kid, typ: 'JWT', ...header }));
  const p = b64url(JSON.stringify(claims));
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key.privateKey, new TextEncoder().encode(`${h}.${p}`));
  return `${h}.${p}.${b64url(sig)}`;
}

export function goodClaims(over = {}) {
  const now = Math.floor(Date.now() / 1000);
  return {
    iss: 'https://accounts.google.com', aud: CLIENT_ID, sub: '1000001', email: 'ana.tan@example.com',
    email_verified: true, name: 'Ana Tan', nonce: 'n-1', iat: now, exp: now + 3600, ...over,
  };
}

// Replaces global fetch: Google's key set, and the token address answering with `state.idToken`.
export function stubGoogle(keys) {
  const state = { idToken: null, tokenStatus: 200, calls: [] };
  globalThis.fetch = async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input.url;
    state.calls.push({ url, body: init.body ? String(init.body) : '' });
    if (url === GOOGLE_JWKS) return Response.json({ keys: keys.map((k) => k.jwk) });
    if (url === GOOGLE_TOKEN) {
      if (state.tokenStatus !== 200) return new Response('no', { status: state.tokenStatus });
      return Response.json({ id_token: state.idToken, access_token: 'x' });
    }
    throw new Error(`unexpected fetch ${url}`);
  };
  resetKeyCache();
  return state;
}

export function testEnv(over = {}) {
  return {
    DB: fakeD1(),
    GOOGLE_CLIENT_ID: CLIENT_ID,
    GOOGLE_CLIENT_SECRET: 'not-a-real-secret',
    REDIRECT_URI: 'https://id.anantf.com/callback',
    COOKIE_DOMAIN: 'anantf.com',
    ME_ORIGINS: 'https://guides.anantf.com,https://anantf.com',
    TEST_DOOR_SECRET: 'door-'.padEnd(40, 'x'),
    ...over,
  };
}

export function setCookies(res) {
  return typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [res.headers.get('Set-Cookie')];
}

export function cookieValue(res, name) {
  for (const c of setCookies(res)) {
    const m = c.match(new RegExp(`^${name.replace(/[-]/g, '\\-')}=([^;]*)`));
    if (m) return m[1];
  }
  return undefined;
}
