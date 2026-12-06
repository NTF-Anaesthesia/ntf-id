// Fixes from the sign-in review, round 4 (7 Dec 2026): a member whose Google address changed keeps one Firebase user,
// loses it on tag-off and Remove, and never shares it with another member. Google is faked in memory; made-up people
// at example.com only.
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
        const found = users.filter((u) => (body.email || []).includes(u.email) || (body.localId || []).includes(u.localId));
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



const { memberForSignIn } = await import('../src/store.js');
// Jo holds both tags; her Firebase users carry her old address; then her Google address changes.
async function setupJo({ jcRole = 'member' } = {}) {
  const adm = await member('ada@example.com', 'consultant', { admin: true });
  const jo = await member('jo@example.com', 'resident', { name: 'Jo', tags: ['journalclub', 'babymo-faculty'] });
  g.users['jc-test'] = [{ localId: 'u-jo', email: 'jo@example.com' }];
  g.users['mo-test'] = [{ localId: 'm-jo', email: 'jo@example.com' }];
  g.docs['jc-test'] = { 'members/u-jo': { role: { stringValue: jcRole }, email: { stringValue: 'jo@example.com' } } };
  g.docs['mo-test'] = { 'members/jo@example.com': { role: { stringValue: 'editor' } } };
  await firebaseToken(env, await jo.who(), 'journalclub');
  await firebaseToken(env, await jo.who(), 'babymo');
  await memberForSignIn(db, { sub: 'sub-jo@example.com', email: 'jo.new@example.com', name: 'Jo' });
  assert.equal((await firebaseToken(env, await jo.who(), 'journalclub')).uid, 'u-jo');
  return { adm, jo };
}

test('an old address issued to another Google account does not land on the earlier holder\'s Firebase user', async () => {
  const { adm, jo } = await setupJo();
  const r = await memberForSignIn(db, { sub: 'sub-yan', email: 'jo@example.com', name: 'Yan' });
  // Giving Yan Journal club is refused: that user is Jo's.
  const res = await post(adm.cookie, { do: 'tag-on-email', email: 'jo@example.com', tag: 'journalclub' });
  assert.equal(res.status, 400);
  assert.match(await res.text(), /already used by another member/);
  assert.equal(raw("SELECT count(*) AS n FROM grants WHERE member = ? AND tag = 'journalclub'", r.member.id).n, 0);
  // Even with the tag given by hand, no token for Jo's user, and Jo keeps hers.
  db.raw.prepare("INSERT INTO grants (member, tag, by, at) VALUES (?, 'journalclub', ?, 1), (?, 'babymo-faculty', ?, 1)")
    .run(r.member.id, adm.id, r.member.id, adm.id);
  const ycookie = `__Secure-ntf_sid=${await createSession(db, r.member.id)}`;
  assert.deepEqual(await firebaseToken(env, await session(env, ycookie), 'journalclub'), { error: 'account-conflict' });
  assert.equal((await firebaseToken(env, await jo.who(), 'journalclub')).uid, 'u-jo');
  assert.equal((await firebaseToken(env, await jo.who(), 'babymo')).uid, 'm-jo');
  assert.deepEqual(await firebaseToken(env, await session(env, ycookie), 'babymo'), { error: 'account-conflict' });
  assert.ok(raw("SELECT count(*) AS n FROM audit WHERE action = 'account-conflict' AND actor = ?", r.member.id).n >= 2);
  // Taking Yan's tag never deletes Jo's row.
  const off = await post(adm.cookie, { do: 'tag-off', id: String(r.member.id), tag: 'journalclub' });
  assert.equal(off.status, 303);
  assert.ok(row(g, 'jc-test', 'members/u-jo'));
});

test('Journal club tag-off and Remove after an address change delete the row of the user her tokens were for', async () => {
  const { adm, jo } = await setupJo();
  const res = await post(adm.cookie, { do: 'tag-off', id: String(jo.id), tag: 'journalclub' });
  assert.equal(res.status, 303);
  assert.equal(row(g, 'jc-test', 'members/u-jo'), null);
  // Remove the same way (tag given back by hand, row present again)
  const { jo: jo2, adm: adm2 } = { jo, adm };
  db.raw.prepare("INSERT INTO grants (member, tag, by, at, fb_uid) VALUES (?, 'journalclub', ?, 1, 'u-jo')").run(jo2.id, adm2.id);
  g.docs['jc-test']['members/u-jo'] = { role: { stringValue: 'member' } };
  const rm = await post(adm2.cookie, { do: 'remove', id: String(jo2.id) });
  assert.equal(rm.status, 303);
  assert.equal(row(g, 'jc-test', 'members/u-jo'), null);
});

test('a Journal club admin is still refused on tag-off after an address change, and nothing changes', async () => {
  const { adm, jo } = await setupJo({ jcRole: 'admin' });
  const res = await post(adm.cookie, { do: 'tag-off', id: String(jo.id), tag: 'journalclub' });
  assert.equal(res.status, 400);
  assert.match(await res.text(), /Journal club admin/);
  assert.equal(row(g, 'jc-test', 'members/u-jo').role, 'admin');
  const rm = await post(adm.cookie, { do: 'remove', id: String(jo.id) });
  assert.equal(rm.status, 400);
  assert.ok(row(g, 'mo-test', 'members/jo@example.com'), 'Baby MO row kept: nothing changed');
});

test('giving Journal club again after an address change keeps her user (no second, empty one)', async () => {
  const { adm, jo } = await setupJo();
  delete g.docs['jc-test']['members/u-jo'];
  const res = await post(adm.cookie, { do: 'tag-on', id: String(jo.id), tag: 'journalclub' });
  assert.equal(res.status, 303);
  assert.equal(g.users['jc-test'].length, 1);
  assert.ok(row(g, 'jc-test', 'members/u-jo'));
  assert.equal((await firebaseToken(env, await jo.who(), 'journalclub')).uid, 'u-jo');
});

test('K3: an admin sees a line next to a person whose last app row change did not finish', async () => {
  const { adm, jo } = await setupJo();
  g.fail = 'firestore';
  const res = await post(adm.cookie, { do: 'tag-off', id: String(jo.id), tag: 'babymo-faculty' });
  assert.equal(res.status, 400);
  g.fail = null;
  const html = () => handle(new Request(`${ID}/people`, { headers: { Cookie: adm.cookie } }), env).then((r) => r.text());
  assert.match(await html(), /did not finish/);
  const again = await post(adm.cookie, { do: 'tag-off', id: String(jo.id), tag: 'babymo-faculty' });
  assert.equal(again.status, 303);
  assert.doesNotMatch(await html(), /did not finish/);
  // a refusal changes nothing on purpose: no line
  g.docs['jc-test']['members/u-jo'].role = { stringValue: 'admin' };
  await post(adm.cookie, { do: 'tag-off', id: String(jo.id), tag: 'journalclub' });
  assert.doesNotMatch(await html(), /did not finish/);
});
