// Firebase bridge (src/firebase.js): tokens only for a tagged member, for the user found by email; member rows follow
// the tags. Google, Identity Toolkit and Firestore are faked in memory. Made-up people at example.com only.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createPrivateKey } from 'node:crypto';
import { handle, session } from '../src/app.js';
import { createSession } from '../src/store.js';
import {
  APPS, CUSTOM_TOKEN_AUD, customToken, firebaseToken, lookupUid, resetAccessCache, syncTag,
} from '../src/firebase.js';
import { testEnv } from './helpers.mjs';

const ID = 'https://id.anantf.com';
const realFetch = globalThis.fetch;

// node:crypto writes the PEM armour, as Google's key files have it.
const pem = (der) => createPrivateKey({ key: Buffer.from(der), format: 'der', type: 'pkcs8' })
  .export({ type: 'pkcs8', format: 'pem' });

async function fakeServiceAccount(project) {
  const pair = await crypto.subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
    true, ['sign', 'verify']);
  const der = await crypto.subtle.exportKey('pkcs8', pair.privateKey);
  return {
    sa: {
      type: 'service_account', project_id: project, private_key_id: `kid-${project}`,
      private_key: pem(der), client_email: `bridge@${project}.iam.gserviceaccount.com`,
    },
    publicKey: pair.publicKey,
  };
}

// One fake Google for both projects: users per project, documents per project, and a log of calls.
function fakeGoogle() {
  const g = { users: {}, docs: {}, calls: [], fail: null, n: 0 };
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(typeof input === 'string' ? input : input.url);
    const method = init.method || 'GET';
    g.calls.push(`${method} ${url.pathname}`);
    if (g.fail && url.hostname.startsWith(g.fail)) return new Response('down', { status: 503 });
    if (url.href === 'https://oauth2.googleapis.com/token') {
      const p = new URLSearchParams(init.body);
      assert.equal(p.get('grant_type'), 'urn:ietf:params:oauth:grant-type:jwt-bearer');
      return Response.json({ access_token: 'at-1', expires_in: 3600 });
    }
    assert.equal(init.headers.Authorization, 'Bearer at-1');
    let m = url.pathname.match(/^\/v1\/projects\/([^/]+)\/accounts(:lookup)?$/);
    if (url.hostname === 'identitytoolkit.googleapis.com' && m) {
      const users = (g.users[m[1]] ||= []);
      const body = JSON.parse(init.body);
      if (m[2]) {
        const found = users.filter((u) => body.email.includes(u.email));
        return Response.json(found.length ? { users: found } : {});
      }
      const u = { localId: `uid-${++g.n}`, email: body.email, emailVerified: body.emailVerified, displayName: body.displayName };
      users.push(u);
      return Response.json(u);
    }
    m = url.pathname.match(/^\/v1\/projects\/([^/]+)\/databases\/\(default\)\/documents\/(.+)$/);
    if (url.hostname === 'firestore.googleapis.com' && m) {
      const docs = (g.docs[m[1]] ||= {});
      const path = m[2].split('/').map(decodeURIComponent).join('/');
      if (method === 'GET') return docs[path] ? Response.json({ fields: docs[path] }) : new Response('{}', { status: 404 });
      if (method === 'DELETE') { delete docs[path]; return Response.json({}); }
      if (method === 'PATCH') {
        if (url.searchParams.get('currentDocument.exists') === 'false' && docs[path]) {
          return Response.json({ error: { status: 'ALREADY_EXISTS' } }, { status: 409 });
        }
        docs[path] = JSON.parse(init.body).fields;
        return Response.json({});
      }
    }
    throw new Error(`unexpected fetch ${method} ${url.href}`);
  };
  return g;
}

const row = (g, project, path) => {
  const d = g.docs[project]?.[path];
  if (!d) return null;
  return Object.fromEntries(Object.entries(d).map(([k, v]) => [k, v.stringValue ?? v.timestampValue]));
};

let env;
let db;
let g;
let mo;
let jc;
beforeEach(async () => {
  resetAccessCache();
  mo = await fakeServiceAccount('mo-test');
  jc = await fakeServiceAccount('jc-test');
  env = testEnv({ FIREBASE_MO_SA: JSON.stringify(mo.sa), FIREBASE_JC_SA: JSON.stringify(jc.sa), FIREBASE_SYNC: 'babymo,journalclub' });
  db = env.DB;
  g = fakeGoogle();
});
afterEach(() => { globalThis.fetch = realFetch; });

const raw = (sql, ...a) => db.raw.prepare(sql).get(...a);
async function member(email, level, { admin = false, tags = [], name = '' } = {}) {
  db.raw.prepare('INSERT INTO members (email, sub, name, level, admin, created) VALUES (?, ?, ?, ?, ?, ?)')
    .run(email, `sub-${email}`, name, level, admin ? 1 : 0, 1);
  const id = raw('SELECT id FROM members WHERE email = ? AND removed IS NULL', email).id;
  for (const t of tags) db.raw.prepare('INSERT INTO grants (member, tag, by, at) VALUES (?, ?, ?, 1)').run(id, t, id);
  const cookie = `__Secure-ntf_sid=${await createSession(db, id)}`;
  return { id, cookie, who: () => session(env, cookie) };
}
const post = (cookie, form) => handle(new Request(`${ID}/people`, {
  method: 'POST', redirect: 'manual',
  headers: { Cookie: cookie, 'Content-Type': 'application/x-www-form-urlencoded', 'Sec-Fetch-Site': 'same-origin' },
  body: new URLSearchParams(form).toString(),
}), env);

function decode(jwt) {
  const [h, p] = jwt.split('.').slice(0, 2).map((s) => JSON.parse(Buffer.from(s, 'base64url').toString()));
  return { h, p };
}

test('token: refused with no session, without the tag, for an unknown app, or when no key is set', async () => {
  const plain = await member('rita@example.com', 'resident');
  const jcOnly = await member('jo@example.com', 'resident', { tags: ['journalclub'] });
  assert.deepEqual(await firebaseToken(env, null, 'babymo'), { error: 'signed-out' });
  assert.deepEqual(await firebaseToken(env, await plain.who(), 'babymo'), { error: 'no-tag' });
  assert.deepEqual(await firebaseToken(env, await plain.who(), 'journalclub'), { error: 'no-tag' });
  assert.deepEqual(await firebaseToken(env, await jcOnly.who(), 'babymo'), { error: 'no-tag' });
  assert.deepEqual(await firebaseToken(env, await jcOnly.who(), 'nope'), { error: 'unknown-app' });
  assert.deepEqual(await firebaseToken({ ...env, FIREBASE_JC_SA: '' }, await jcOnly.who(), 'journalclub'), { error: 'not-configured' });
  assert.deepEqual(await firebaseToken({ ...env, FIREBASE_JC_SA: '{"type":"x"}' }, await jcOnly.who(), 'journalclub'), { error: 'not-configured' });
  assert.equal(g.calls.length, 0, 'nothing asked of Google for a refusal');
});

test('token: RS256, one hour, for the existing user found by lower-case email, signed by that project', async () => {
  g.users['jc-test'] = [{ localId: 'old-uid-7', email: 'jo@example.com' }];
  const jo = await member('jo@example.com', 'resident', { tags: ['journalclub'] });
  const now = Date.UTC(2026, 11, 6, 12);
  const out = await firebaseToken(env, await jo.who(), 'journalclub', now);
  assert.equal(out.uid, 'old-uid-7');
  assert.equal(out.expiresIn, 3600);
  const { h, p } = decode(out.token);
  assert.equal(h.alg, 'RS256');
  assert.equal(h.kid, 'kid-jc-test');
  assert.deepEqual(p, {
    iss: jc.sa.client_email, sub: jc.sa.client_email, aud: CUSTOM_TOKEN_AUD,
    iat: now / 1000, exp: now / 1000 + 3600, uid: 'old-uid-7',
  });
  const [a, b, sig] = out.token.split('.');
  assert.ok(await crypto.subtle.verify('RSASSA-PKCS1-v1_5', jc.publicKey, Buffer.from(sig, 'base64url'), new TextEncoder().encode(`${a}.${b}`)));
  assert.equal(await lookupUid(jc.sa, 'JO@Example.com'), 'old-uid-7', 'lookup sends the email lower case');
  assert.equal(g.users['jc-test'].length, 1, 'no second user');
  await assert.rejects(customToken(jc.sa, ''), /bad uid/);
});

test('token: makes the Firebase user (verified email) when there is none', async () => {
  const ana = await member('ana@example.com', 'senior', { tags: ['babymo-faculty'], name: 'Ana Tan' });
  const out = await firebaseToken(env, await ana.who(), 'babymo');
  assert.equal(out.uid, 'uid-1');
  assert.deepEqual(g.users['mo-test'], [{ localId: 'uid-1', email: 'ana@example.com', emailVerified: true, displayName: 'Ana Tan' }]);
  assert.equal(decode(out.token).h.kid, 'kid-mo-test');
});

test('Journal club tag: writes members/<uid> (user made first if none); removing the tag deletes it', async () => {
  const adm = await member('ada@example.com', 'consultant', { admin: true });
  const jo = await member('jo@example.com', 'resident', { name: 'Jo Lim' });
  let res = await post(adm.cookie, { do: 'tag-on', id: String(jo.id), tag: 'journalclub' });
  assert.equal(res.status, 303);
  const uid = g.users['jc-test'][0].localId;
  assert.equal(g.users['jc-test'][0].email, 'jo@example.com');
  const r = row(g, 'jc-test', `members/${uid}`);
  assert.equal(r.email, 'jo@example.com');
  assert.equal(r.name, 'Jo Lim');
  assert.equal(r.role, 'member');
  assert.equal(r.inviteId, 'ntf-id');
  assert.match(r.joinedAt, /^\d{4}-\d\d-\d\dT/);
  assert.equal(raw("SELECT count(*) n FROM audit WHERE action = 'firebase-row' AND detail = 'journalclub on: created'").n, 1);
  res = await post(adm.cookie, { do: 'tag-off', id: String(jo.id), tag: 'journalclub' });
  assert.equal(res.status, 303);
  assert.equal(row(g, 'jc-test', `members/${uid}`), null);
  assert.equal(g.users['jc-test'].length, 1, 'the Firebase user itself stays (their library history is keyed to it)');
});

test('Journal club tag: an existing row (an app admin) is kept as it is, never overwritten', async () => {
  g.users['jc-test'] = [{ localId: 'u-admin', email: 'jo@example.com' }];
  g.docs['jc-test'] = { 'members/u-admin': { role: { stringValue: 'admin' }, email: { stringValue: 'jo@example.com' } } };
  const adm = await member('ada@example.com', 'consultant', { admin: true });
  const jo = await member('jo@example.com', 'resident');
  assert.equal((await post(adm.cookie, { do: 'tag-on', id: String(jo.id), tag: 'journalclub' })).status, 303);
  assert.equal(row(g, 'jc-test', 'members/u-admin').role, 'admin');
});

test('Baby MO tag: members/<email> by role; any faculty member gives it; removing it deletes the row', async () => {
  const fac = await member('fay@example.com', 'consultant', { tags: ['babymo-faculty'] });
  const adm = await member('ada@example.com', 'consultant', { admin: true, name: 'Ada' });
  const sam = await member('sam@example.com', 'senior', { name: 'Sam Ong' });
  assert.equal((await post(fac.cookie, { do: 'tag-on', id: String(sam.id), tag: 'babymo-faculty' })).status, 303);
  assert.deepEqual(row(g, 'mo-test', 'members/sam@example.com'), { role: 'editor', name: 'Sam Ong' });
  // an ntf-id admin gets the Baby MO admin role
  assert.equal((await post(adm.cookie, { do: 'tag-on', id: String(adm.id), tag: 'babymo-faculty' })).status, 303);
  assert.deepEqual(row(g, 'mo-test', 'members/ada@example.com'), { role: 'admin', name: 'Ada' });
  assert.equal((await post(fac.cookie, { do: 'tag-off', id: String(sam.id), tag: 'babymo-faculty' })).status, 303);
  assert.equal(row(g, 'mo-test', 'members/sam@example.com'), null);
  assert.equal(g.users['mo-test'], undefined, 'Baby MO rows need no Firebase user lookup');
});

test('Baby MO tag: a faculty member cannot take it from an admin, nor delete a Baby MO admin row', async () => {
  const fac = await member('fay@example.com', 'consultant', { tags: ['babymo-faculty'] });
  const adm = await member('ada@example.com', 'consultant', { admin: true, tags: ['babymo-faculty'] });
  const old = await member('olga@example.com', 'consultant', { tags: ['babymo-faculty'] });
  g.docs['mo-test'] = { 'members/olga@example.com': { role: { stringValue: 'admin' } } };
  let res = await post(fac.cookie, { do: 'tag-off', id: String(adm.id), tag: 'babymo-faculty' });
  assert.equal(res.status, 400);
  assert.match(await res.text(), /Only an admin can take Baby MO faculty from an admin/);
  res = await post(fac.cookie, { do: 'tag-off', id: String(old.id), tag: 'babymo-faculty' });
  assert.equal(res.status, 400);
  assert.match(await res.text(), /Nothing changed: the Baby MO faculty \(an app admin/);
  assert.equal(row(g, 'mo-test', 'members/olga@example.com').role, 'admin');
  assert.equal(raw("SELECT count(*) n FROM grants WHERE member = ?", old.id).n, 1, 'tag left as it was');
  assert.equal(raw("SELECT count(*) n FROM audit WHERE action = 'firebase-row-failed' AND detail = 'babymo off: app-admin'").n, 1);
  // an ntf-id admin may
  assert.equal((await post(adm.cookie, { do: 'tag-off', id: String(old.id), tag: 'babymo-faculty' })).status, 303);
  assert.equal(row(g, 'mo-test', 'members/olga@example.com'), null);
});

test('removing a member deletes their rows in both apps', async () => {
  const adm = await member('ada@example.com', 'consultant', { admin: true });
  const jo = await member('jo@example.com', 'resident');
  await post(adm.cookie, { do: 'tag-on', id: String(jo.id), tag: 'journalclub' });
  await post(adm.cookie, { do: 'tag-on', id: String(jo.id), tag: 'babymo-faculty' });
  const uid = g.users['jc-test'][0].localId;
  assert.ok(row(g, 'jc-test', `members/${uid}`));
  assert.ok(row(g, 'mo-test', 'members/jo@example.com'));
  assert.equal((await post(adm.cookie, { do: 'remove', id: String(jo.id) })).status, 303);
  assert.equal(row(g, 'jc-test', `members/${uid}`), null);
  assert.equal(row(g, 'mo-test', 'members/jo@example.com'), null);
});

test('sync off (FIREBASE_SYNC empty): tags change here only, nothing is written in Firebase', async () => {
  env.FIREBASE_SYNC = '';
  const adm = await member('ada@example.com', 'consultant', { admin: true });
  const jo = await member('jo@example.com', 'resident');
  assert.equal((await post(adm.cookie, { do: 'tag-on', id: String(jo.id), tag: 'journalclub' })).status, 303);
  assert.equal(raw("SELECT count(*) n FROM grants WHERE member = ? AND tag = 'journalclub'", jo.id).n, 1);
  assert.equal(g.calls.length, 0);
  assert.deepEqual(await syncTag(env, 'babymo', { email: 'jo@example.com' }, true), { skipped: 'sync-off' });
});

test('Firebase down: nothing changes on either side, and the same button can be pressed again', async () => {
  const adm = await member('ada@example.com', 'consultant', { admin: true });
  const jo = await member('jo@example.com', 'resident');
  await post(adm.cookie, { do: 'tag-on', id: String(jo.id), tag: 'babymo-faculty' });
  g.fail = 'firestore';
  let res = await post(adm.cookie, { do: 'tag-off', id: String(jo.id), tag: 'babymo-faculty' });
  assert.equal(res.status, 400);
  assert.match(await res.text(), /Nothing changed/);
  assert.equal(raw("SELECT count(*) n FROM grants WHERE member = ?", jo.id).n, 1, 'still holds the tag');
  res = await post(adm.cookie, { do: 'remove', id: String(jo.id) });
  assert.equal(res.status, 400);
  assert.equal(raw('SELECT removed FROM members WHERE id = ?', jo.id).removed, null, 'not removed while their app row stays');
  assert.equal(raw("SELECT count(*) n FROM audit WHERE action = 'firebase-row-failed'").n, 2);
  res = await post(adm.cookie, { do: 'tag-on', id: String(jo.id), tag: 'journalclub' });
  assert.equal(res.status, 400);
  assert.equal(raw("SELECT count(*) n FROM grants WHERE member = ? AND tag = 'journalclub'", jo.id).n, 0, 'not given');
  g.fail = null;
  assert.equal((await post(adm.cookie, { do: 'remove', id: String(jo.id) })).status, 303);
  assert.equal(row(g, 'mo-test', 'members/jo@example.com'), null);
});

test('taking a tag the member does not hold touches no app row', async () => {
  g.users['jc-test'] = [{ localId: 'u-9', email: 'jo@example.com' }];
  g.docs['jc-test'] = { 'members/u-9': { role: { stringValue: 'member' }, inviteId: { stringValue: 'link-1' } } };
  const adm = await member('ada@example.com', 'consultant', { admin: true });
  const jo = await member('jo@example.com', 'resident');
  assert.equal((await post(adm.cookie, { do: 'tag-off', id: String(jo.id), tag: 'journalclub' })).status, 303);
  assert.ok(row(g, 'jc-test', 'members/u-9'));
  assert.equal(g.calls.length, 0);
});

test('Journal club tag before the first sign-in: no Firebase user is made; the row comes with their first token', async () => {
  const adm = await member('ada@example.com', 'consultant', { admin: true });
  const jo = await member('jo@example.com', 'resident', { name: 'Jo Lim' });
  db.raw.prepare('UPDATE members SET sub = NULL WHERE id = ?').run(jo.id);  // an invite nobody has used yet
  assert.equal((await post(adm.cookie, { do: 'tag-on', id: String(jo.id), tag: 'journalclub' })).status, 303);
  assert.equal((g.users['jc-test'] || []).length, 0, 'no user for an unproven email');
  assert.equal(raw("SELECT count(*) n FROM audit WHERE action = 'firebase-row' AND detail = 'journalclub on: not-signed-in'").n, 1);
  // they sign in with Google (proven email) and open Journal club
  db.raw.prepare("UPDATE members SET sub = 'g-jo' WHERE id = ?").run(jo.id);
  const out = await firebaseToken(env, await jo.who(), 'journalclub');
  assert.equal(g.users['jc-test'][0].email, 'jo@example.com');
  assert.equal(row(g, 'jc-test', `members/${out.uid}`).role, 'member');
});

test('each app is wired to its own tag and secret', () => {
  assert.deepEqual(APPS.babymo, { tag: 'babymo-faculty', secret: 'FIREBASE_MO_SA', rowBy: 'email' });
  assert.deepEqual(APPS.journalclub, { tag: 'journalclub', secret: 'FIREBASE_JC_SA', rowBy: 'uid' });
});

test('Baby MO admin row only when an ntf-id admin gives the tag to an ntf-id admin; a token never makes one', async () => {
  const fac = await member('fay@example.com', 'consultant', { tags: ['babymo-faculty'] });
  const adm = await member('ada@example.com', 'consultant', { admin: true, name: 'Ada' });
  assert.equal((await post(fac.cookie, { do: 'tag-on', id: String(adm.id), tag: 'babymo-faculty' })).status, 303);
  assert.deepEqual(row(g, 'mo-test', 'members/ada@example.com'), { role: 'editor', name: 'Ada' });
  const bea = await member('bea@example.com', 'consultant', { admin: true, tags: ['babymo-faculty'], name: 'Bea' });
  await firebaseToken(env, await bea.who(), 'babymo');
  assert.deepEqual(row(g, 'mo-test', 'members/bea@example.com'), { role: 'editor', name: 'Bea' });
});
