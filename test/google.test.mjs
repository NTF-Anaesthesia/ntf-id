import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { verifyIdToken } from '../src/google.js';
import { CLIENT_ID, goodClaims, makeKey, signJwt, stubGoogle } from './helpers.mjs';

let key;
let other;
before(async () => {
  key = await makeKey('k1');
  other = await makeKey('k2'); // signs but is not in Google's published set
});

async function check(claims, { signer = key, header, nonce = 'n-1', mangle } = {}) {
  stubGoogle([key]);
  let jwt = await signJwt(claims, signer, header);
  if (mangle) jwt = mangle(jwt);
  return verifyIdToken(jwt, { clientId: CLIENT_ID, nonce });
}

test('a good token passes', async () => {
  const r = await check(goodClaims());
  assert.equal(r.error, undefined);
  assert.equal(r.claims.sub, '1000001');
});

test('wrong aud is refused', async () => {
  assert.equal((await check(goodClaims({ aud: 'someone-else' }))).error, 'token aud');
});

test('wrong iss is refused', async () => {
  assert.equal((await check(goodClaims({ iss: 'https://evil.example.com' }))).error, 'token iss');
});

test('expired token is refused', async () => {
  const now = Math.floor(Date.now() / 1000);
  assert.equal((await check(goodClaims({ exp: now - 600, iat: now - 4200 }))).error, 'token expired');
  assert.equal((await check(goodClaims({ exp: undefined }))).error, 'token expired');
});

test('bad signature is refused', async () => {
  // Signed by a key Google never published, under a kid it did publish.
  assert.equal((await check(goodClaims(), { signer: { ...other, kid: 'k1' } })).error, 'token signature');
  // Payload changed after signing.
  const mangle = (jwt) => {
    const [h, , s] = jwt.split('.');
    const p = Buffer.from(JSON.stringify(goodClaims({ email: 'mallory@example.com' }))).toString('base64url');
    return `${h}.${p}.${s}`;
  };
  assert.equal((await check(goodClaims(), { mangle })).error, 'token signature');
});

test('unknown key id and other algorithms are refused', async () => {
  assert.equal((await check(goodClaims(), { signer: other })).error, 'token key unknown');
  assert.equal((await check(goodClaims(), { header: { alg: 'none' } })).error, 'token alg');
  assert.equal((await check(goodClaims(), { header: { alg: 'HS256' } })).error, 'token alg');
});

test('wrong or missing nonce is refused', async () => {
  assert.equal((await check(goodClaims({ nonce: 'n-2' }))).error, 'token nonce');
  assert.equal((await check(goodClaims({ nonce: undefined }))).error, 'token nonce');
  assert.equal((await check(goodClaims(), { nonce: '' })).error, 'token nonce');
});

test('unverified email is refused', async () => {
  assert.equal((await check(goodClaims({ email_verified: false }))).error, 'email not verified');
  assert.equal((await check(goodClaims({ email_verified: 'true' }))).error, 'email not verified');
});

test('garbage is refused', async () => {
  stubGoogle([key]);
  const nul = Buffer.from('null').toString('base64url');
  for (const bad of ['', 'a.b', 'a.b.c', null, '!!.??.**', `${nul}.${nul}.x`]) {
    const r = await verifyIdToken(bad, { clientId: CLIENT_ID, nonce: 'n-1' });
    assert.ok(r.error, `expected refusal for ${bad}`);
  }
});
