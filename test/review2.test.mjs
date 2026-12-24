// Fixes from the sign-in review, round 2 (7 Dec 2026): HEAD, sign-out wording, the database down at sign-out or
// sign-in, the bots' email check, invite wording. Made-up people at example.com only.
import { test, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { handle, session } from '../src/app.js';
import { botMember, createSession } from '../src/store.js';
import { cookieValue, goodClaims, makeKey, signJwt, stubGoogle, testEnv } from './helpers.mjs';

const ID = 'https://id.anantf.com';
let env;
let db;
let key;
let google;
before(async () => { key = await makeKey('k1'); });
beforeEach(() => { env = testEnv(); db = env.DB; google = stubGoogle([key]); });

const raw = (sql, ...a) => db.raw.prepare(sql).get(...a);

async function member(email, level, { admin = false, tags = [], sub } = {}) {
  db.raw.prepare('INSERT INTO members (email, sub, level, admin, created) VALUES (?, ?, ?, ?, ?)')
    .run(email, sub === undefined ? `sub-${email}` : sub, level, admin ? 1 : 0, 1);
  const id = raw('SELECT id FROM members WHERE email = ? AND removed IS NULL', email).id;
  for (const t of tags) db.raw.prepare('INSERT INTO grants (member, tag, by, at) VALUES (?, ?, ?, 1)').run(id, t, id);
  const cookie = `__Secure-ntf_sid=${await createSession(db, id)}`;
  return { id, cookie, actor: () => session(env, cookie) };
}

function req(path, { method = 'GET', cookie, form, headers = {} } = {}) {
  const h = { ...headers };
  if (cookie) h.Cookie = cookie;
  let body;
  if (form) {
    body = new URLSearchParams(form).toString();
    h['Content-Type'] = 'application/x-www-form-urlencoded';
    if (!('Sec-Fetch-Site' in h)) h['Sec-Fetch-Site'] = 'same-origin';
  }
  return new Request(`${ID}${path}`, { method, headers: h, body, redirect: 'manual' });
}

// A D1 stand-in that fails every statement whose SQL matches `re` (the database down, or failing mid-request).
function failing(re) {
  const real = env.DB;
  return {
    ...real,
    raw: real.raw,
    prepare(sql) {
      if (re.test(sql)) {
        const boom = { bind: () => boom, first: () => Promise.reject(new Error('D1 down')), all: () => Promise.reject(new Error('D1 down')), run: () => Promise.reject(new Error('D1 down')) };
        return boom;
      }
      return real.prepare(sql);
    },
  };
}

test('HEAD is answered like GET with no body: same status and headers, on every GET route', async () => {
  const ana = await member('ana@example.com', 'resident');
  for (const [path, cookie] of [['/', undefined], ['/', ana.cookie], ['/people', ana.cookie], ['/me', ana.cookie],
    ['/signout', undefined], ['/app.js', undefined], ['/app.css', undefined], ['/nope', undefined]]) {
    const g = await handle(req(path, { cookie }), env);
    const h = await handle(req(path, { method: 'HEAD', cookie }), env);
    assert.equal(h.status, g.status, `${path} status`);
    for (const name of ['content-type', 'cache-control', 'content-security-policy', 'x-robots-tag']) {
      assert.equal(h.headers.get(name), g.headers.get(name), `${path} ${name}`);
    }
    assert.equal(await h.text(), '', `${path} has no body`);
  }
  const post = await handle(req('/test/session', { method: 'HEAD' }), env);
  assert.equal(post.status, 405);
  assert.equal(post.headers.get('Allow'), 'POST');
  assert.equal((await handle(req('/signout', { method: 'PUT' }), env)).headers.get('Allow'), 'GET, HEAD, POST');
});

test('sign-out page: switching accounts says signing out comes first, then Google\'s account chooser', async () => {
  const sw = `${ID}/signin?return=${encodeURIComponent('https://guides.anantf.com/ac')}`;
  const html = await (await handle(req(`/signout?return=${encodeURIComponent(sw)}`), env)).text();
  assert.match(html, /<h1[^>]*>Use another Google account<\/h1>/);
  assert.match(html, /signs you out of anantf\.com first/);
  assert.match(html, /Google account chooser/);
  assert.match(html, />Sign out and choose an account<\/button>/);
  const plain = await (await handle(req(`/signout?return=${encodeURIComponent('https://guides.anantf.com/ac')}`), env)).text();
  assert.match(plain, />Sign out of anantf\.com<\/button>/);
  assert.doesNotMatch(plain, /account chooser/);
});

test('sign-out page: an anantf sign-in in Baby MO or Journal club ends on its next load; the app\'s own Google button needs its own Sign out', async () => {
  const html = await (await handle(req('/signout'), env)).text();
  assert.match(html, /next time you open/);
  assert.match(html, /own Google button/);
  assert.doesNotMatch(html, /keep their own sign-in on this device: use Sign out/);
});

test('signing out while the database is down still clears the cookie on this device', async () => {
  const ana = await member('ana@example.com', 'resident');
  env = { ...env, DB: failing(/sessions|audit/) };
  const out = await handle(req('/signout', { method: 'POST', cookie: ana.cookie, form: {} }), env);
  assert.equal(out.status, 303);
  assert.match(out.headers.get('Set-Cookie'), /__Secure-ntf_sid=;.*Max-Age=0/);
});

test('a sign-in that reaches a database that is down goes back with Try again, not an error page', async () => {
  const start = await handle(req('/signin'), env);
  const loc = new URL(start.headers.get('Location'));
  const flow = cookieValue(start, '__Host-ntf_flow');
  google.idToken = await signJwt(goodClaims({ nonce: loc.searchParams.get('nonce') }), key);
  env = { ...env, DB: failing(/members|sessions|audit/) };
  const qs = new URLSearchParams({ code: 'c-1', state: loc.searchParams.get('state') });
  const res = await handle(req(`/callback?${qs}`, { headers: { Cookie: `__Host-ntf_flow=${flow}` } }), env);
  assert.equal(res.status, 302);
  assert.match(res.headers.get('Location'), /\?e=raced/);
});

test('a bot learns nothing about real addresses from "add as faculty": the same refusal whether or not they are members', async () => {
  await member('rita@example.org', 'resident');
  const b = await botMember(db, 'admin');
  const cookie = `__Secure-ntf_sid=${await createSession(db, b.id)}`;
  const texts = [];
  for (const email of ['rita@example.org', 'nobody@example.org']) {
    const res = await handle(req('/people', { method: 'POST', cookie, form: { do: 'tag-on-email', tag: 'babymo-faculty', email } }), env);
    assert.equal(res.status, 400);
    texts.push((await res.text()).match(/role="alert">([^<]*)</)[1]);
  }
  assert.equal(texts[0], texts[1]);
  assert.match(texts[0], /Test members can act only on test addresses/);
});

test('an invite holding a tag says why it cannot be undone and who can take the tag off', async () => {
  const sam = await member('sam@example.com', 'senior', { tags: ['babymo-faculty'] });
  db.raw.prepare("INSERT INTO members (email, level, invited_by, invited_at, created) VALUES ('new@example.com', 'resident', ?, 5, 5)").run(sam.id);
  const nid = raw("SELECT id FROM members WHERE email = 'new@example.com'").id;
  db.raw.prepare("INSERT INTO grants (member, tag, by, at) VALUES (?, 'babymo-faculty', ?, 6)").run(nid, sam.id);
  const html = await (await handle(req('/people', { cookie: sam.cookie }), env)).text();
  assert.match(html, /holds a tag/);
  assert.match(html, /take the tag off first/);
  const res = await handle(req('/people', { method: 'POST', cookie: sam.cookie, form: { do: 'undo', id: String(nid) } }), env);
  const t = await res.text();
  assert.match(t, /Ask an admin to remove Journal club, MO guide editor or Handbook editor/);
  assert.match(t, /Baby MO faculty can also remove the faculty tag/);
});

test('the database failing in the middle of a People page change gives a press-again page, not a bare error', async () => {
  const adm = await member('ada@example.com', 'consultant', { admin: true });
  const jo = await member('jo@example.com', 'resident');
  env = { ...env, DB: failing(/INSERT OR IGNORE INTO grants/) };
  const res = await handle(req('/people', { method: 'POST', cookie: adm.cookie, form: { do: 'tag-on', id: String(jo.id), tag: 'journalclub' } }), env);
  assert.equal(res.status, 503);
  assert.match(await res.text(), /press the same button again/);
});
