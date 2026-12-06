import { test, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { handle, session, sessionAndCookie, ROUTE_LIST } from '../src/app.js';
import { createSession, hashToken, memberForSignIn, DAY_MS, SESSION_TTL_MS } from '../src/store.js';
import { cookieValue, goodClaims, makeKey, setCookies, signJwt, stubGoogle, testEnv } from './helpers.mjs';

const ID = 'https://id.anantf.com';
let key;
let env;
let google;

before(async () => { key = await makeKey('k1'); });
beforeEach(() => { env = testEnv(); google = stubGoogle([key]); });

function req(path, { method = 'GET', headers = {}, body } = {}) {
  return new Request(`${ID}${path}`, { method, headers, body, redirect: 'manual' });
}

// Runs /signin, then /callback with a token Google "returned"; returns the callback response.
async function signIn({ claims = {}, ret, tamper } = {}) {
  const q = ret ? `?return=${encodeURIComponent(ret)}` : '';
  const start = await handle(req(`/signin${q}`), env);
  assert.equal(start.status, 302);
  const loc = new URL(start.headers.get('Location'));
  const state = loc.searchParams.get('state');
  const nonce = loc.searchParams.get('nonce');
  const flow = cookieValue(start, '__Host-ntf_flow');
  google.idToken = await signJwt(goodClaims({ nonce, ...claims }), key);
  let cbState = state;
  let flowCookie = flow;
  if (tamper === 'state') cbState = 'x'.repeat(43);
  if (tamper === 'no-cookie') flowCookie = null;
  if (tamper === 'no-state') cbState = null;
  const qs = new URLSearchParams({ code: 'c-1' });
  if (cbState) qs.set('state', cbState);
  return handle(req(`/callback?${qs}`, { headers: flowCookie ? { Cookie: `__Host-ntf_flow=${flowCookie}` } : {} }), env);
}

function sid(res) { return cookieValue(res, '__Secure-ntf_sid'); }
const sameSite = { 'Sec-Fetch-Site': 'same-origin' };

async function invite(email, level, extra = {}) {
  env.DB.raw.prepare('INSERT INTO members (email, level, admin, created) VALUES (?, ?, ?, ?)')
    .run(email, level, extra.admin ? 1 : 0, Date.now());
  return env.DB.raw.prepare('SELECT id FROM members WHERE email = ? AND removed IS NULL').get(email).id;
}

test('signin redirects to Google with state, nonce and the right scope', async () => {
  const res = await handle(req('/signin'), env);
  const loc = new URL(res.headers.get('Location'));
  assert.equal(loc.origin + loc.pathname, 'https://accounts.google.com/o/oauth2/v2/auth');
  assert.equal(loc.searchParams.get('scope'), 'openid email profile');
  assert.equal(loc.searchParams.get('response_type'), 'code');
  assert.match(loc.searchParams.get('state'), /^[A-Za-z0-9_-]{43}$/);
  assert.match(loc.searchParams.get('nonce'), /^[A-Za-z0-9_-]{43}$/);
  const flow = setCookies(res).find((c) => c.startsWith('__Host-ntf_flow='));
  assert.match(flow, /Path=\/; Secure; HttpOnly; SameSite=Lax; Max-Age=600/);
  assert.doesNotMatch(flow, /Domain=/);
});

test('a full sign-in sets the session cookie for anantf.com and returns home', async () => {
  const res = await signIn();
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('Location'), `${ID}/`);
  const c = setCookies(res).find((x) => x.startsWith('__Secure-ntf_sid='));
  assert.match(c, /^__Secure-ntf_sid=[A-Za-z0-9_-]{43}; Domain=anantf.com; Path=\/; Secure; HttpOnly; SameSite=Lax; Max-Age=34560000$/);
  assert.ok(setCookies(res).some((x) => /^__Host-ntf_flow=; .*Max-Age=0/.test(x)), 'flow cookie cleared');
  assert.equal(res.headers.get('Cache-Control'), 'no-store, no-transform');
  // Google was asked with the secret, by POST to the token address.
  assert.match(google.calls.find((x) => x.url.includes('oauth2.googleapis.com/token')).body, /client_secret=not-a-real-secret/);
  // Only the hash is stored.
  const token = sid(res);
  const row = env.DB.raw.prepare('SELECT hash FROM sessions').get();
  assert.equal(row.hash, await hashToken(token));
  assert.ok(!JSON.stringify(env.DB.raw.prepare('SELECT * FROM sessions').all()).includes(token));
});

test('state missing or wrong is refused', async () => {
  for (const tamper of ['state', 'no-cookie', 'no-state']) {
    const res = await signIn({ tamper });
    assert.equal(sid(res), undefined, tamper);
    assert.match(decodeURIComponent(res.headers.get('Location')), /state missing or wrong/, tamper);
  }
  assert.equal(env.DB.raw.prepare('SELECT count(*) n FROM sessions').get().n, 0);
});

test('a token that fails its checks makes no session', async () => {
  for (const claims of [{ aud: 'x' }, { email_verified: false }, { iss: 'https://evil.example.com' }, { nonce: 'other' }]) {
    const res = await signIn({ claims });
    assert.equal(sid(res), undefined, JSON.stringify(claims));
  }
  google.tokenStatus = 400;
  assert.equal(sid(await signIn()), undefined);
  assert.equal(env.DB.raw.prepare('SELECT count(*) n FROM sessions').get().n, 0);
});

test('Google error answer is refused', async () => {
  const res = await handle(req('/callback?error=access_denied&state=x'), env);
  assert.match(decodeURIComponent(res.headers.get('Location')), /Google said access_denied/);
  assert.equal(sid(res), undefined);
});

test('return address: anantf.com pages are kept, anything else refused', async () => {
  const ok = await signIn({ ret: 'https://guides.anantf.com/resident?x=1' });
  assert.equal(ok.headers.get('Location'), 'https://guides.anantf.com/resident?x=1');
  const apex = await signIn({ ret: 'https://anantf.com/' });
  assert.equal(apex.headers.get('Location'), 'https://anantf.com/');
  for (const bad of ['https://evil.example.com/', 'https://anantf.com.evil.com/', 'https://evilanantf.com/',
    'http://guides.anantf.com/', 'javascript:alert(1)', '//evil.example.com/', 'https://u:p@guides.anantf.com/',
    'https://guides.anantf.com:8443/', '/relative', 'data:text/html,x']) {
    const res = await handle(req(`/signin?return=${encodeURIComponent(bad)}`), env);
    assert.equal(res.status, 400, bad);
    assert.equal(res.headers.get('Location'), null, bad);
  }
});

test('first sign-in binds sub to the invited, unbound, live row', async () => {
  const id = await invite('ana.tan@example.com', 'resident');
  const res = await signIn({ claims: { email: 'Ana.Tan@Example.com' } });
  const who = await session(env, `__Secure-ntf_sid=${sid(res)}`);
  assert.equal(who.id, id);
  assert.equal(who.level, 'resident');
  assert.equal(env.DB.raw.prepare('SELECT sub FROM members WHERE id = ?').get(id).sub, '1000001');
  // Next time it is found by sub even if the email changed at Google, and the row follows the new address.
  const again = await signIn({ claims: { email: 'ana.new@example.com' } });
  const who2 = await session(env, `__Secure-ntf_sid=${sid(again)}`);
  assert.equal(who2.id, id);
  assert.equal(who2.email, 'ana.new@example.com');
  // ...unless another live row holds that address.
  await invite('ana.other@example.com', 'none');
  const third = await signIn({ claims: { email: 'ana.other@example.com' } });
  assert.equal((await session(env, `__Secure-ntf_sid=${sid(third)}`)).email, 'ana.new@example.com');
});

test('first sign-in never binds a removed row or a row already bound to another account', async () => {
  const removed = await invite('ben.lim@example.com', 'consultant');
  env.DB.raw.prepare('UPDATE members SET removed = ? WHERE id = ?').run(Date.now(), removed);
  const r1 = await signIn({ claims: { sub: '2000002', email: 'ben.lim@example.com' } });
  const who1 = await session(env, `__Secure-ntf_sid=${sid(r1)}`);
  assert.notEqual(who1.id, removed);
  assert.equal(who1.level, 'none');
  assert.equal(env.DB.raw.prepare('SELECT sub FROM members WHERE id = ?').get(removed).sub, null);

  const bound = await invite('cara.ng@example.com', 'senior');
  env.DB.raw.prepare("UPDATE members SET sub = '3000003' WHERE id = ?").run(bound);
  const r2 = await signIn({ claims: { sub: '4000004', email: 'cara.ng@example.com' } });
  assert.equal(sid(r2), undefined);
  assert.match(decodeURIComponent(r2.headers.get('Location')), /linked to another Google account/);
  assert.equal(env.DB.raw.prepare('SELECT sub FROM members WHERE id = ?').get(bound).sub, '3000003');
});

test('an uninvited person is signed in with level none', async () => {
  const res = await signIn({ claims: { sub: '5000005', email: 'dan.ong@example.com', name: 'Dan Ong' } });
  const who = await session(env, `__Secure-ntf_sid=${sid(res)}`);
  assert.deepEqual(who, { id: who.id, name: 'Dan Ong', email: 'dan.ong@example.com', level: 'none', rank: 0, tags: [], admin: false });
});

test('session() returns the agreed shape with tags and admin', async () => {
  const id = await invite('eve.koh@example.com', 'consultant', { admin: true });
  env.DB.raw.prepare("INSERT INTO grants (member, tag, by, at) VALUES (?, 'journalclub', ?, 1), (?, 'babymo-faculty', ?, 1)").run(id, id, id, id);
  const res = await signIn({ claims: { sub: '6000006', email: 'eve.koh@example.com', name: 'Eve Koh' } });
  const cookie = `other=1; __Secure-ntf_sid=${sid(res)}; x=y`;
  assert.deepEqual(await session(env, cookie), {
    id, name: 'Eve Koh', email: 'eve.koh@example.com', level: 'consultant', rank: 3,
    tags: ['babymo-faculty', 'journalclub'], admin: true,
  });
  // A Request works as well as a Cookie header.
  assert.equal((await session(env, new Request('https://guides.anantf.com/', { headers: { Cookie: cookie } }))).id, id);
});

test('unknown, malformed, old test and expired cookies are signed out', async () => {
  assert.equal(await session(env, ''), null);
  assert.equal(await session(env, null), null);
  assert.equal(await session(env, '__Secure-ntf_sid=t1.1765000000.abcdef'), null);
  assert.equal(await session(env, `__Secure-ntf_sid=${'a'.repeat(43)}`), null);
  const { member } = await memberForSignIn(env.DB, { sub: '7', email: 'fay@example.com', name: 'Fay' });
  const token = await createSession(env.DB, member.id, { now: Date.now() - 2 * SESSION_TTL_MS });
  assert.equal(await session(env, `__Secure-ntf_sid=${token}`), null);
  assert.equal(env.DB.raw.prepare('SELECT count(*) n FROM sessions').get().n, 0, 'expired row deleted');
});

test('a removed member has no session', async () => {
  const res = await signIn();
  const cookie = `__Secure-ntf_sid=${sid(res)}`;
  assert.ok(await session(env, cookie));
  env.DB.raw.prepare('UPDATE members SET removed = 1').run();
  assert.equal(await session(env, cookie), null);
});

test('a session older than 30 days is renewed and the cookie sent again', async () => {
  const { member } = await memberForSignIn(env.DB, { sub: '8', email: 'gus@example.com', name: 'Gus' });
  const t0 = Date.now() - 31 * DAY_MS;
  const token = await createSession(env.DB, member.id, { now: t0 });
  const fresh = await sessionAndCookie(env, `__Secure-ntf_sid=${token}`, t0 + DAY_MS);
  assert.equal(fresh.setCookie, null);
  const old = await sessionAndCookie(env, `__Secure-ntf_sid=${token}`);
  assert.match(old.setCookie, new RegExp(`^__Secure-ntf_sid=${token}; Domain=anantf.com;.*Max-Age=34560000$`));
  const row = env.DB.raw.prepare('SELECT expires FROM sessions').get();
  assert.ok(row.expires > Date.now() + SESSION_TTL_MS - 60000);
});

test('sign-out removes the session server-side and clears the cookie', async () => {
  const res = await signIn();
  const token = sid(res);
  const out = await handle(req('/signout', { method: 'POST', headers: { ...sameSite, Cookie: `__Secure-ntf_sid=${token}` } }), env);
  assert.equal(out.status, 303);
  assert.ok(setCookies(out).some((c) => /^__Secure-ntf_sid=; Domain=anantf.com;.*Max-Age=0/.test(c)));
  assert.equal(env.DB.raw.prepare('SELECT count(*) n FROM sessions').get().n, 0);
  assert.equal(await session(env, `__Secure-ntf_sid=${token}`), null);
  assert.ok(env.DB.raw.prepare("SELECT 1 FROM audit WHERE action = 'signout'").get());
});

test('sign-out from a form keeps a safe return address only', async () => {
  const form = (ret) => req('/signout', { method: 'POST', headers: { ...sameSite, 'Content-Type': 'application/x-www-form-urlencoded' }, body: `return=${encodeURIComponent(ret)}` });
  assert.equal((await handle(form('https://guides.anantf.com/'), env)).headers.get('Location'), 'https://guides.anantf.com/');
  assert.equal((await handle(form('https://evil.example.com/'), env)).headers.get('Location'), `${ID}/`);
});

test('changing requests without same-origin are refused', async () => {
  const res = await signIn();
  const cookie = `__Secure-ntf_sid=${sid(res)}`;
  const cases = [
    {},
    { 'Sec-Fetch-Site': 'same-site' },
    { 'Sec-Fetch-Site': 'cross-site' },
    { 'Sec-Fetch-Site': 'none' },
    { Origin: 'https://guides.anantf.com' },
    { Origin: 'https://evil.example.com' },
    { 'Sec-Fetch-Site': 'cross-site', Origin: ID },
  ];
  for (const h of cases) {
    const out = await handle(req('/signout', { method: 'POST', headers: { ...h, Cookie: cookie } }), env);
    assert.equal(out.status, 403, JSON.stringify(h));
  }
  assert.equal(env.DB.raw.prepare('SELECT count(*) n FROM sessions').get().n, 1, 'session untouched');
  // An exact Origin with no Sec-Fetch-Site (older browsers) is accepted.
  const ok = await handle(req('/signout', { method: 'POST', headers: { Origin: ID, Cookie: cookie } }), env);
  assert.equal(ok.status, 303);
});

test('sign-out by GET only shows a button', async () => {
  const res = await signIn();
  const out = await handle(req('/signout', { headers: { Cookie: `__Secure-ntf_sid=${sid(res)}` } }), env);
  assert.equal(out.status, 200);
  assert.equal(env.DB.raw.prepare('SELECT count(*) n FROM sessions').get().n, 1);
});

test('/me answers allowed origins with credentials and refuses others', async () => {
  const res = await signIn();
  const cookie = `__Secure-ntf_sid=${sid(res)}`;
  const ok = await handle(req('/me', { headers: { Origin: 'https://guides.anantf.com', Cookie: cookie } }), env);
  assert.equal(ok.headers.get('Access-Control-Allow-Origin'), 'https://guides.anantf.com');
  assert.equal(ok.headers.get('Access-Control-Allow-Credentials'), 'true');
  assert.deepEqual(await ok.json(), { signedIn: true, name: 'Ana Tan', level: 'none', rank: 0 });
  const bad = await handle(req('/me', { headers: { Origin: 'https://evil.example.com', Cookie: cookie } }), env);
  assert.equal(bad.status, 403);
  assert.equal(bad.headers.get('Access-Control-Allow-Origin'), null);
  const out = await handle(req('/me', { headers: { Origin: 'https://guides.anantf.com' } }), env);
  assert.deepEqual(await out.json(), { signedIn: false });
});

test('every page has a CSP with no inline script, and no third-party script', async () => {
  const res = await signIn();
  const cookie = `__Secure-ntf_sid=${sid(res)}`;
  for (const [path, headers] of [['/', {}], ['/', { Cookie: cookie }], ['/signout', {}], ['/nope', {}],
    ['/signin', { 'User-Agent': 'Mozilla/5.0 (Linux; Android 14; wv) WhatsApp/2.24' }]]) {
    const r = await handle(req(path, { headers }), env);
    const csp = r.headers.get('Content-Security-Policy');
    assert.match(csp, /script-src 'self'/, path);
    assert.doesNotMatch(csp, /unsafe-inline/, path);
    // Sign-out may redirect back to any anantf.com page after the form POST; nothing else.
    assert.match(csp, /form-action 'self' https:\/\/anantf\.com https:\/\/\*\.anantf\.com;/, path);
    const html = await r.text();
    assert.doesNotMatch(html, /<script(?![^>]*src="\/app\.js")/, `${path}: inline script`);
    assert.doesNotMatch(html, /src="https?:/, `${path}: outside script`);
  }
});

test('in-app browsers get "open in your browser", keeping the return address', async () => {
  const r = await handle(req(`/signin?return=${encodeURIComponent('https://guides.anantf.com/x')}`, {
    headers: { 'User-Agent': 'Mozilla/5.0 Telegram-Android/11' } }), env);
  assert.equal(r.status, 200);
  assert.match(await r.text(), /return=https%3A%2F%2Fguides.anantf.com%2Fx/);
});

test('test door: refused without the secret, bot sessions with it', async () => {
  const door = (headers, body) => handle(req('/test/session', { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) }), env);
  assert.equal((await door({}, { bot: 'resident' })).status, 401);
  assert.equal((await door({ Authorization: 'Bearer wrong' }, { bot: 'resident' })).status, 401);
  const auth = { Authorization: `Bearer ${env.TEST_DOOR_SECRET}` };
  for (const bot of ['emperor', 'constructor', '__proto__', 'toString', 42, null]) {
    assert.equal((await door(auth, { bot })).status, 400, String(bot));
  }
  for (const [bot, level, admin] of [['none', 'none', false], ['resident', 'resident', false], ['senior', 'senior', false],
    ['consultant', 'consultant', false], ['admin', 'consultant', true]]) {
    const r = await door(auth, { bot });
    assert.equal(r.status, 200);
    const { cookie } = await r.json();
    const who = await session(env, cookie);
    assert.equal(who.level, level);
    assert.equal(who.admin, admin);
    assert.match(who.email, /@example\.com$/);
  }
  // Same bot twice: one member row.
  await door(auth, { bot: 'resident' });
  assert.equal(env.DB.raw.prepare("SELECT count(*) n FROM members WHERE sub = 'bot:resident'").get().n, 1);
  // No secret configured: the door does not exist.
  env = testEnv({ TEST_DOOR_SECRET: undefined });
  assert.equal((await door({ Authorization: 'Bearer ' }, { bot: 'resident' })).status, 404);
});

test('a missing REDIRECT_URI gives an error page, not a crash', async () => {
  env = testEnv({ REDIRECT_URI: undefined });
  assert.equal((await handle(req('/'), env)).status, 500);
});

test('unknown routes and methods', async () => {
  assert.equal((await handle(req('/nope'), env)).status, 404);
  assert.equal((await handle(req('/callback', { method: 'POST', headers: sameSite }), env)).status, 405);
  assert.deepEqual(ROUTE_LIST.sort(), ['/', '/app.css', '/app.js', '/callback', '/me', '/people', '/signin', '/signout', '/test/session']);
});
