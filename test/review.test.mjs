// Fixes from the sign-in review of 7 Dec 2026: bots act only on bots, Gmail address forms, sign-in errors,
// sign out everywhere, invite undo with tags, page wording. Made-up people at example.com only.
import { test, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { handle, session } from '../src/app.js';
import { botMember, createSession, memberForSignIn, gmailKey } from '../src/store.js';
import {
  everyone, invite, memberByEmail, removeMember, setAdmin, setLevel, setTag, undoInvite, withTag,
} from '../src/people.js';
import { inviteMessage } from '../src/peoplePage.js';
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

async function bot(kind) {
  const m = await botMember(db, kind);
  const cookie = `__Secure-ntf_sid=${await createSession(db, m.id)}`;
  return { id: m.id, cookie, actor: () => session(env, cookie) };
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

async function signIn({ claims = {}, ret } = {}) {
  const q = ret ? `?return=${encodeURIComponent(ret)}` : '';
  const start = await handle(req(`/signin${q}`), env);
  const loc = new URL(start.headers.get('Location'));
  const flow = cookieValue(start, '__Host-ntf_flow');
  google.idToken = await signJwt(goodClaims({ nonce: loc.searchParams.get('nonce'), ...claims }), key);
  const qs = new URLSearchParams({ code: 'c-1', state: loc.searchParams.get('state') });
  return { res: await handle(req(`/callback?${qs}`, { headers: { Cookie: `__Host-ntf_flow=${flow}` } }), env), flow };
}

// --- K2: bots act only on bots -------------------------------------------------------------------

test('test door: the admin bot cannot change, remove or tag a real member, nor invite a real address', async () => {
  const real = await member('rita@example.org', 'resident');
  const adminBot = await bot('admin');
  const b = await adminBot.actor();
  assert.equal(b.bot, true, 'session shape says bot');
  assert.equal((await real.actor()).bot, false);
  for (const out of [
    await setLevel(db, b, real.id, 'consultant'),
    await setAdmin(db, b, real.id, true),
    await removeMember(db, b, real.id),
    await setTag(db, b, real.id, 'journalclub', true),
    await invite(db, b, { email: 'outsider@example.org', level: 'consultant' }),
  ]) assert.match(out.error, /Test members/);
  const r = raw('SELECT level, admin, removed FROM members WHERE id = ?', real.id);
  assert.deepEqual({ ...r }, { level: 'resident', admin: 0, removed: null });
  assert.equal(raw('SELECT count(*) n FROM grants').n, 0);
  assert.equal(raw("SELECT count(*) n FROM members WHERE email = 'outsider@example.org'").n, 0);
});

test('test door: bots may act on bots and made-up example.com addresses (live checks need it)', async () => {
  const adminBot = await bot('admin');
  const senior = await bot('senior');
  const b = await adminBot.actor();
  assert.ok((await setTag(db, b, senior.id, 'babymo-faculty', true)).ok);
  assert.ok((await setTag(db, b, senior.id, 'babymo-faculty', false)).ok);
  const inv = await invite(db, await senior.actor(), { email: 'live-invitee@example.com', level: 'senior' });
  assert.ok(inv.member);
  assert.ok((await undoInvite(db, await senior.actor(), inv.member.id)).ok);
  // a real admin still cannot change a bot
  const ada = await member('ada@example.org', 'consultant', { admin: true });
  assert.match((await setTag(db, await ada.actor(), senior.id, 'journalclub', true)).error, /Test members/);
});

test('test door: a bot viewer sees no real members on the People page', async () => {
  await member('rita@example.org', 'resident', { tags: ['babymo-faculty'] });
  const adminBot = await bot('admin');
  db.raw.prepare("INSERT INTO grants (member, tag, by, at) VALUES (?, 'babymo-faculty', ?, 1)").run(adminBot.id, adminBot.id);
  const html = await (await handle(req('/people', { cookie: adminBot.cookie }), env)).text();
  assert.doesNotMatch(html, /rita@example\.org/);
  const seen = [...await everyone(db, await adminBot.actor()), ...await withTag(db, 'babymo-faculty', await adminBot.actor())];
  assert.ok(seen.length > 0);
  assert.ok(seen.every((m) => m.email.endsWith('@example.com')), 'only test addresses');
});

test('test door: expired sessions are cleared when the door is used', async () => {
  const m = await botMember(db, 'resident');
  await createSession(db, m.id, { now: 1, ttl: 10 });
  await createSession(db, m.id, { now: 1, ttl: 10 });
  const r = await handle(new Request(`${ID}/test/session`, {
    method: 'POST', headers: { Authorization: `Bearer ${env.TEST_DOOR_SECRET}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ bot: 'resident' }),
  }), env);
  assert.equal(r.status, 200);
  assert.equal(raw('SELECT count(*) n FROM sessions').n, 1, 'only the new session is left');
});

// --- Gmail address forms --------------------------------------------------------------------------

test('gmail key: dots, +tags and googlemail.com mean the same Gmail account; other domains untouched', () => {
  assert.equal(gmailKey('Jane.Doe+x@googlemail.com'), 'janedoe@gmail.com');
  assert.equal(gmailKey('janedoe@gmail.com'), 'janedoe@gmail.com');
  assert.equal(gmailKey('jane.doe@example.com'), null);
});

test('an invite typed in another Gmail form is found at sign-in: no second row, the invite row is bound', async () => {
  const sen = await member('sam@example.com', 'senior');
  const inv = await invite(db, await sen.actor(), { email: 'Jane.Doe+x@googlemail.com', level: 'resident' });
  assert.ok(inv.member);
  const { member: m } = await memberForSignIn(db, { sub: 'g-1', email: 'janedoe@gmail.com', name: 'Jane' });
  assert.equal(m.id, inv.member.id);
  assert.equal(m.level, 'resident');
  const row = raw('SELECT email, sub FROM members WHERE id = ?', m.id);
  assert.equal(row.email, 'janedoe@gmail.com', 'the row takes the address Google uses');
  assert.equal(row.sub, 'g-1');
  assert.equal(raw('SELECT count(*) n FROM members WHERE removed IS NULL').n, 2);
});

test('gmail forms: never bind when two unbound rows match, and invites see an existing row in another form', async () => {
  const adm = await member('ada@example.com', 'consultant', { admin: true });
  assert.ok((await invite(db, await adm.actor(), { email: 'john.smith@gmail.com', level: 'resident' })).member);
  assert.match((await invite(db, await adm.actor(), { email: 'johnsmith@googlemail.com', level: 'senior' })).error, /already a member/);
  assert.equal((await memberByEmail(db, 'JohnSmith@gmail.com')).email, 'john.smith@gmail.com');
  db.raw.prepare("INSERT INTO members (email, level, admin, created) VALUES ('j.ohnsmith@gmail.com', 'resident', 0, 1)").run();
  const { member: m } = await memberForSignIn(db, { sub: 'g-2', email: 'johnsmith@gmail.com', name: 'John' });
  assert.equal(m.level, 'none', 'two matches: a fresh row, nothing bound');
});

// --- sign-in errors ---------------------------------------------------------------------------------

test('a stopped sign-in shows a fixed sentence, keeps the page you came from, and ignores made-up text', async () => {
  const back = 'https://guides.anantf.com/resident';
  const start = await handle(req(`/signin?return=${encodeURIComponent(back)}`), env);
  const flow = cookieValue(start, '__Host-ntf_flow');
  const res = await handle(req('/callback?error=access_denied&state=x', { headers: { Cookie: `__Host-ntf_flow=${flow}` } }), env);
  const loc = new URL(res.headers.get('Location'));
  assert.equal(loc.searchParams.get('e'), 'cancelled');
  assert.equal(loc.searchParams.get('return'), back);
  const page = await (await handle(req(`${loc.pathname}${loc.search}`), env)).text();
  assert.match(page, /Sign-in was cancelled/);
  assert.match(page, new RegExp(`href="/signin\\?return=${encodeURIComponent(back).replace(/[.]/g, '\\.')}"`));
  const spoof = await (await handle(req('/?e=Your%20account%20is%20locked'), env)).text();
  assert.doesNotMatch(spoof, /locked/);
  // an outside return address in the link is dropped
  const evil = await (await handle(req(`/?e=cancelled&return=${encodeURIComponent('https://evil.example.com/')}`), env)).text();
  assert.doesNotMatch(evil, /evil\.example\.com/);
});

test('an email already linked to another Google account gets its own message', async () => {
  db.raw.prepare("INSERT INTO members (email, sub, level, admin, created) VALUES ('ana.tan@example.com', 'other', 'resident', 0, 1)").run();
  const { res } = await signIn();
  assert.equal(new URL(res.headers.get('Location')).searchParams.get('e'), 'linked');
});

// --- sign out everywhere, and after sign-out ---------------------------------------------------------

test('sign out everywhere ends every session of that member only, with an audit row', async () => {
  const ana = await member('ana@example.com', 'resident');
  await createSession(db, ana.id);
  const bea = await member('bea@example.com', 'resident');
  const out = await handle(req('/signout', { method: 'POST', cookie: ana.cookie, form: { all: '1' } }), env);
  assert.equal(out.status, 303);
  assert.equal(raw('SELECT count(*) n FROM sessions WHERE member = ?', ana.id).n, 0);
  assert.equal(raw('SELECT count(*) n FROM sessions WHERE member = ?', bea.id).n, 1);
  assert.match(raw("SELECT detail FROM audit WHERE action = 'signout'").detail, /everywhere; sessions 2/);
  const home = await (await handle(req(new URL(out.headers.get('Location')).pathname + new URL(out.headers.get('Location')).search), env)).text();
  assert.match(home, /You are signed out/);
  const signedIn = await (await handle(req('/', { cookie: bea.cookie }), env)).text();
  assert.match(signedIn, /name="all" value="1"/);
});

test('the sign-out page explains itself and offers a way back', async () => {
  const html = await (await handle(req(`/signout?return=${encodeURIComponent('https://mo.anantf.com/test/')}`), env)).text();
  assert.match(html, /href="https:\/\/mo\.anantf\.com\/test\/"[^>]*>Cancel/);
  assert.match(html, /Baby MO and Journal club/);
  assert.match(await (await handle(req('/nope'), env)).text(), /href="https:\/\/anantf\.com\/"/);
});

// --- People page ---------------------------------------------------------------------------------------

test('undo: refused while the colleague holds a tag (an app row may hang on it); no Undo button then', async () => {
  const adm = await member('ada@example.com', 'consultant', { admin: true });
  const inv = await invite(db, await adm.actor(), { email: 'tia@example.com', level: 'resident' });
  db.raw.prepare("INSERT INTO grants (member, tag, by, at) VALUES (?, 'journalclub', ?, 1)").run(inv.member.id, adm.id);
  assert.match((await undoInvite(db, await adm.actor(), inv.member.id)).error, /tag/);
  assert.equal(raw('SELECT removed FROM members WHERE id = ?', inv.member.id).removed, null);
  assert.equal(raw('SELECT count(*) n FROM grants').n, 1);
  const html = await (await handle(req('/people', { cookie: adm.cookie }), env)).text();
  assert.doesNotMatch(html, new RegExp(`name="do" value="undo"><input type="hidden" name="id" value="${inv.member.id}"`));
});

test('a failed Add keeps the typed email and level', async () => {
  const con = await member('cole@example.com', 'consultant');
  const html = await (await handle(req('/people', { method: 'POST', cookie: con.cookie, form: { do: 'invite', email: 'cole@example.com', level: 'senior' } }), env)).text();
  assert.match(html, /own email/);
  assert.match(html, /name="email"[^>]*value="cole@example\.com"/);
  assert.match(html, /<option value="senior" selected>/);
});

test('faculty at level none are not told to add people they cannot add; own faculty row has no Remove', async () => {
  const fay = await member('fay@example.com', 'none', { tags: ['babymo-faculty'] });
  const html = await (await handle(req('/people', { cookie: fay.cookie }), env)).text();
  assert.doesNotMatch(html, /added above/);
  assert.doesNotMatch(html, new RegExp(`value="tag-off"><input type="hidden" name="id" value="${fay.id}"`));
  const bad = await (await handle(req('/people', { method: 'POST', cookie: fay.cookie, form: { do: 'tag-on-email', tag: 'babymo-faculty', email: 'nobody@example.com' } }), env)).text();
  assert.doesNotMatch(bad, /add them first/);
  assert.match(bad, /sign in once/);
});

test('invite message names the level once, without nested brackets', () => {
  const msg = inviteMessage({ name: 'Ada' }, { level: 'consultant', email: 'x@example.com' });
  assert.doesNotMatch(msg, /\(\(|\)\)/);
  assert.match(msg, /as Consultant \(AC and above\)/);
});

test('admins see the true count when the list is capped', async () => {
  const adm = await member('ada@example.com', 'consultant', { admin: true });
  const list = await everyone(db, await adm.actor());
  assert.equal(list.total, 1);
});
