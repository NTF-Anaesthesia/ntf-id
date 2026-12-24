// Who may add whom (Decision 5), and the People page. Made-up people at example.com only.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { handle, session } from '../src/app.js';
import { createSession, memberForSignIn } from '../src/store.js';
import {
  invite, inviteLevels, removeMember, setAdmin, setLevel, setTag, undoInvite,
} from '../src/people.js';
import { inviteMessage } from '../src/peoplePage.js';
import { testEnv } from './helpers.mjs';

const ID = 'https://id.anantf.com';
let env;
let db;
beforeEach(() => { env = testEnv(); db = env.DB; });

const raw = (sql, ...a) => db.raw.prepare(sql).get(...a);
const all = (sql, ...a) => db.raw.prepare(sql).all(...a);

// A live member with a session; returns { id, cookie, actor() } where actor() is their current session shape.
async function member(email, level, { admin = false, tags = [], sub } = {}) {
  db.raw.prepare('INSERT INTO members (email, sub, level, admin, created) VALUES (?, ?, ?, ?, ?)')
    .run(email, sub || `sub-${email}`, level, admin ? 1 : 0, 1);
  const id = raw('SELECT id FROM members WHERE email = ? AND removed IS NULL', email).id;
  for (const t of tags) db.raw.prepare('INSERT INTO grants (member, tag, by, at) VALUES (?, ?, ?, 1)').run(id, t, id);
  const token = await createSession(db, id);
  const cookie = `__Secure-ntf_sid=${token}`;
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

test('invites: own level or below only; admins any; level none cannot invite', async () => {
  const res = await member('rita@example.com', 'resident');
  const sen = await member('sam@example.com', 'senior');
  const con = await member('cole@example.com', 'consultant');
  const adm = await member('ada@example.com', 'consultant', { admin: true });
  const none = await member('nell@example.com', 'none');
  const mop = await member('mo@example.com', 'mopex');
  assert.deepEqual(inviteLevels(await mop.actor()), ['mopex']);
  assert.deepEqual(inviteLevels(await res.actor()), ['mopex', 'resident']);
  assert.deepEqual(inviteLevels(await sen.actor()), ['mopex', 'resident', 'senior']);
  assert.deepEqual(inviteLevels(await con.actor()), ['mopex', 'resident', 'senior', 'consultant']);
  assert.deepEqual(inviteLevels(await none.actor()), []);
  assert.match((await invite(db, await mop.actor(), { email: 'x0@example.com', level: 'resident' })).error, /own level or below/);

  assert.match((await invite(db, await res.actor(), { email: 'x1@example.com', level: 'senior' })).error, /own level or below/);
  assert.match((await invite(db, await sen.actor(), { email: 'x1@example.com', level: 'consultant' })).error, /own level or below/);
  assert.match((await invite(db, await none.actor(), { email: 'x1@example.com', level: 'resident' })).error, /Only members/);
  assert.match((await invite(db, await res.actor(), { email: 'x1@example.com', level: 'none' })).error, /own level or below/);
  assert.match((await invite(db, await res.actor(), { email: 'x1@example.com', level: 'emperor' })).error, /own level or below/);
  assert.match((await invite(db, await res.actor(), { email: 'not an email', level: 'resident' })).error, /email/);
  assert.ok((await invite(db, await sen.actor(), { email: 'x2@example.com', level: 'senior' })).member);
  assert.ok((await invite(db, await adm.actor(), { email: 'x3@example.com', level: 'consultant' })).member);
  assert.equal(raw("SELECT count(*) n FROM members WHERE email = 'x1@example.com'").n, 0);
});

test('invites: emails lower case, one live row per email, no self-invite, members not re-levelled', async () => {
  const sen = await member('sam@example.com', 'senior');
  const a = await sen.actor();
  const out = await invite(db, a, { email: '  Tia.Lee@Example.COM ', level: 'resident' });
  assert.equal(out.member.email, 'tia.lee@example.com');
  assert.equal(out.member.invited_by, sen.id);
  assert.match((await invite(db, a, { email: 'tia.lee@example.com', level: 'senior' })).error, /already a member/);
  assert.match((await invite(db, a, { email: 'SAM@example.com', level: 'resident' })).error, /your own email/);
  assert.equal(raw("SELECT count(*) n FROM members WHERE email = 'tia.lee@example.com'").n, 1);
  const log = all("SELECT actor, action, target, detail FROM audit WHERE action = 'invite'");
  assert.deepEqual(log.map((r) => ({ ...r })), [{ actor: sen.id, action: 'invite', target: out.member.id, detail: 'resident' }]);
});

test('invites: a signed-in "none" row is raised, never a second row', async () => {
  const sen = await member('sam@example.com', 'senior');
  const { member: lone } = await memberForSignIn(db, { sub: 'g-9', email: 'uma@example.com', name: 'Uma' });
  assert.equal(lone.level, 'none');
  const out = await invite(db, await sen.actor(), { email: 'uma@example.com', level: 'senior' });
  assert.equal(out.member.id, lone.id);
  assert.equal(raw('SELECT level FROM members WHERE id = ?', lone.id).level, 'senior');
  assert.equal(raw("SELECT count(*) n FROM members WHERE email = 'uma@example.com'").n, 1);
});

test('invites: a removed member who signs in again is raised on the new row; the removed row stays removed', async () => {
  const adm = await member('ada@example.com', 'consultant', { admin: true });
  const old = await member('vic@example.com', 'resident', { sub: 'g-vic' });
  assert.ok((await removeMember(db, await adm.actor(), old.id)).ok);
  // Signs in again: a fresh "none" row.
  const { member: again } = await memberForSignIn(db, { sub: 'g-vic', email: 'vic@example.com', name: 'Vic' });
  assert.notEqual(again.id, old.id);
  const out = await invite(db, await adm.actor(), { email: 'vic@example.com', level: 'resident' });
  assert.equal(out.member.id, again.id);
  assert.ok(raw('SELECT removed FROM members WHERE id = ?', old.id).removed);
  assert.equal(raw("SELECT count(*) n FROM members WHERE email = 'vic@example.com' AND removed IS NULL").n, 1);
  // And with no new sign-in, inviting a removed email makes a new row too.
  const w = await member('wes@example.com', 'resident');
  await removeMember(db, await adm.actor(), w.id);
  const out2 = await invite(db, await adm.actor(), { email: 'wes@example.com', level: 'senior' });
  assert.notEqual(out2.member.id, w.id);
  assert.ok(raw('SELECT removed FROM members WHERE id = ?', w.id).removed);
});

test('undo: only by its maker, only while unused', async () => {
  const sen = await member('sam@example.com', 'senior');
  const other = await member('oli@example.com', 'consultant');
  const adm = await member('ada@example.com', 'consultant', { admin: true });
  const { member: m } = await invite(db, await sen.actor(), { email: 'yan@example.com', level: 'resident' });
  assert.match((await undoInvite(db, await other.actor(), m.id)).error, /Only the person who made/);
  assert.match((await undoInvite(db, await adm.actor(), m.id)).error, /Only the person who made/);
  assert.ok((await undoInvite(db, await sen.actor(), m.id)).ok);
  assert.ok(raw('SELECT removed FROM members WHERE id = ?', m.id).removed);

  // Used: the colleague signed in after the invite.
  const { member: m2 } = await invite(db, await sen.actor(), { email: 'zoe@example.com', level: 'resident' });
  await memberForSignIn(db, { sub: 'g-zoe', email: 'zoe@example.com', name: 'Zoe' });
  await db.prepare("INSERT INTO audit (actor, action, target, at) VALUES (?, 'signin', ?, ?)").bind(m2.id, m2.id, Date.now()).run();
  assert.match((await undoInvite(db, await sen.actor(), m2.id)).error, /already signed in/);

  // A raised "none" row goes back to "none" (the person keeps their account).
  const { member: lone } = await memberForSignIn(db, { sub: 'g-al', email: 'al@example.com', name: 'Al' }, Date.now() - 5000);
  await db.prepare("INSERT INTO audit (actor, action, target, at) VALUES (?, 'signin', ?, ?)").bind(lone.id, lone.id, Date.now() - 5000).run();
  await invite(db, await sen.actor(), { email: 'al@example.com', level: 'senior' });
  assert.ok((await undoInvite(db, await sen.actor(), lone.id)).ok);
  const back = raw('SELECT level, removed, invited_by FROM members WHERE id = ?', lone.id);
  assert.deepEqual({ ...back }, { level: 'none', removed: null, invited_by: null });
  assert.ok(all("SELECT 1 FROM audit WHERE action = 'undo-invite'").length === 2);
});

test('remove, level and admin are admin-only; no one changes their own access', async () => {
  const con = await member('cole@example.com', 'consultant');
  const adm = await member('ada@example.com', 'consultant', { admin: true });
  const res = await member('rita@example.com', 'resident');
  const c = await con.actor();
  const a = await adm.actor();
  assert.match((await setLevel(db, c, res.id, 'senior')).error, /Only admins/);
  assert.match((await setAdmin(db, c, res.id, true)).error, /Only admins/);
  assert.match((await removeMember(db, c, res.id)).error, /Only admins/);
  assert.match((await setLevel(db, c, con.id, 'consultant')).error, /Only admins/);
  assert.match((await setAdmin(db, a, adm.id, false)).error, /your own access/);
  assert.match((await setLevel(db, a, adm.id, 'resident')).error, /your own access/);
  assert.match((await removeMember(db, a, adm.id)).error, /your own access/);
  assert.match((await setLevel(db, a, res.id, 'emperor')).error, /Unknown level/);
  assert.ok((await setLevel(db, a, res.id, 'senior')).ok);
  assert.ok((await setAdmin(db, a, res.id, true)).ok);
  const who = await res.actor();
  assert.equal(who.level, 'senior');
  assert.equal(who.admin, true);
  const acts = all('SELECT action, detail FROM audit WHERE target = ? ORDER BY id', res.id);
  assert.deepEqual(acts.map((r) => `${r.action}:${r.detail}`), ['set-level:resident -> senior', 'set-admin:on']);
});

test('removing a member ends their sessions and tags at once', async () => {
  const adm = await member('ada@example.com', 'consultant', { admin: true });
  const res = await member('rita@example.com', 'resident', { tags: ['journalclub'] });
  await createSession(db, res.id);
  assert.ok(await res.actor());
  assert.ok((await removeMember(db, await adm.actor(), res.id)).ok);
  assert.equal(await res.actor(), null);
  assert.equal(raw('SELECT count(*) n FROM sessions WHERE member = ?', res.id).n, 0);
  assert.equal(raw('SELECT count(*) n FROM grants WHERE member = ?', res.id).n, 0);
  assert.equal(raw("SELECT detail FROM audit WHERE action = 'remove'").detail, 'resident; sessions 2; tags 1');
  assert.match((await removeMember(db, await adm.actor(), res.id)).error, /No such member/);
});

test('tags: Journal club by admins only; Baby MO faculty by any holder', async () => {
  const adm = await member('ada@example.com', 'consultant', { admin: true });
  const fac = await member('fion@example.com', 'senior', { tags: ['babymo-faculty'] });
  const con = await member('cole@example.com', 'consultant');
  const res = await member('rita@example.com', 'resident');
  assert.match((await setTag(db, await con.actor(), res.id, 'journalclub', true)).error, /Only admins/);
  assert.match((await setTag(db, await fac.actor(), res.id, 'journalclub', true)).error, /Only admins/);
  assert.match((await setTag(db, await con.actor(), res.id, 'babymo-faculty', true)).error, /Baby MO faculty or admins/);
  assert.match((await setTag(db, await adm.actor(), res.id, 'emperor', true)).error, /Baby MO faculty or admins/);
  assert.ok((await setTag(db, await fac.actor(), res.id, 'babymo-faculty', true)).ok);
  assert.ok((await setTag(db, await adm.actor(), res.id, 'journalclub', true)).ok);
  assert.deepEqual((await res.actor()).tags, ['babymo-faculty', 'journalclub']);
  // The new holder can now give and take the faculty tag too.
  assert.ok((await setTag(db, await res.actor(), con.id, 'babymo-faculty', true)).ok);
  assert.ok((await setTag(db, await res.actor(), fac.id, 'babymo-faculty', false)).ok);
  assert.deepEqual((await fac.actor()).tags, []);
  assert.deepEqual(all("SELECT action || ':' || detail a FROM audit WHERE action LIKE 'tag-%' ORDER BY id").map((r) => r.a),
    ['tag-add:babymo-faculty', 'tag-add:journalclub', 'tag-add:babymo-faculty', 'tag-remove:babymo-faculty']);
});

const EDITOR_TAGS = [
  ['mo-editor', 'MO guide editor'],
  ['handbook-editor', 'Handbook editor'],
];

test('admins can give and remove editor tags on People, with audit and current session tags', async () => {
  const admin = await member('admin@example.com', 'consultant', { admin: true });
  const editor = await member('editor@example.com', 'resident');
  const page = async () => (await handle(req('/people', { cookie: admin.cookie }), env)).text();
  const change = async (action, tag) => {
    const res = await handle(req('/people', {
      method: 'POST', cookie: admin.cookie, form: { do: action, id: editor.id, tag },
    }), env);
    assert.equal(res.headers.get('Location'), `${ID}/people?ok=tag`);
    assert.equal(res.status, 303);
  };

  const before = await page();
  for (const [tag, label] of EDITOR_TAGS) {
    assert.ok(before.includes(`Give ${label}</button>`));
    await change('tag-on', tag);
  }
  assert.deepEqual((await editor.actor()).tags, ['handbook-editor', 'mo-editor']);

  const after = await page();
  for (const [tag, label] of EDITOR_TAGS) {
    assert.ok(after.includes(`Remove ${label}</button>`));
    assert.ok(after.includes(`app-badge--ok">${label}</span>`));
    await change('tag-off', tag);
  }
  assert.deepEqual((await editor.actor()).tags, []);
  const logs = all('SELECT actor, target, action, detail FROM audit ORDER BY id');
  const expected = ['tag-add', 'tag-remove'].flatMap((action) => EDITOR_TAGS.map(([detail]) => ({
    actor: admin.id, target: editor.id, action, detail,
  })));
  assert.deepEqual(logs.map((row) => ({ ...row })), expected);
});

test('non-admins at every level, including Baby MO faculty, cannot give or remove editor tags', async () => {
  const editor = await member('editor@example.com', 'resident', { tags: EDITOR_TAGS.map(([tag]) => tag) });
  const colleague = await member('colleague@example.com', 'resident');
  for (const level of ['consultant', 'senior', 'resident', 'mopex', 'none']) {
    for (const faculty of [false, true]) {
      const person = await member(`${level}-${faculty}@example.com`, level, {
        tags: faculty ? ['babymo-faculty'] : [],
      });
      const actor = await person.actor();
      for (const [tag] of EDITOR_TAGS) {
        assert.match((await setTag(db, actor, colleague.id, tag, true)).error, /Only admins/);
        assert.match((await setTag(db, actor, editor.id, tag, false)).error, /Only admins/);
      }
    }
  }
  const truthyAdmin = { ...await colleague.actor(), admin: 1 };
  for (const [tag] of EDITOR_TAGS) {
    assert.match((await setTag(db, truthyAdmin, editor.id, tag, false)).error, /Only admins/);
  }
  assert.deepEqual((await editor.actor()).tags, ['handbook-editor', 'mo-editor']);
  assert.deepEqual((await colleague.actor()).tags, []);
  assert.equal(all('SELECT * FROM audit').length, 0);
});

test('the WhatsApp message names the level, the address and the Google account', () => {
  const msg = inviteMessage({ name: 'Sam Teo', email: 'sam@example.com' }, { email: 'tia@example.com', level: 'senior' });
  assert.match(msg, /Senior resident/);
  assert.match(msg, /https:\/\/guides\.anantf\.com/);
  assert.match(msg, /tia@example\.com/);
  assert.match(msg, /Sam Teo$/);
});

test('People page: signed out, not yet a member, member, admin', async () => {
  const out = await handle(req('/people'), env);
  assert.equal(out.status, 200);
  assert.match(await out.text(), /signin\?return=https%3A%2F%2Fid\.anantf\.com%2Fpeople/);

  const none = await member('nell@example.com', 'none');
  const t1 = await (await handle(req('/people', { cookie: none.cookie }), env)).text();
  assert.match(t1, /not yet a member/);
  assert.doesNotMatch(t1, /Add a colleague/);

  const sen = await member('sam@example.com', 'senior');
  const t2 = await (await handle(req('/people', { cookie: sen.cookie }), env)).text();
  assert.match(t2, /Add a colleague/);
  assert.match(t2, /<option value="senior"/);
  assert.doesNotMatch(t2, /<option value="consultant"/);
  assert.doesNotMatch(t2, /Everyone \(/);

  const adm = await member('ada@example.com', 'consultant', { admin: true });
  const t3 = await (await handle(req('/people', { cookie: adm.cookie }), env)).text();
  assert.match(t3, /Everyone \(3\)/);
  assert.match(t3, /Baby MO faculty \(0\)/);
  assert.match(t3, /This is you/);
});

test('People page: add, see the message, undo; refusals show the reason', async () => {
  const sen = await member('sam@example.com', 'senior');
  const r = await handle(req('/people', { method: 'POST', cookie: sen.cookie, form: { do: 'invite', email: 'Tia@Example.com', level: 'resident' } }), env);
  assert.equal(r.status, 303);
  const loc = r.headers.get('Location');
  assert.match(loc, /^https:\/\/id\.anantf\.com\/people\?added=\d+$/);
  const page = await (await handle(req(new URL(loc).pathname + new URL(loc).search, { cookie: sen.cookie }), env)).text();
  assert.match(page, /Added tia@example\.com/);
  assert.match(page, /id="msg"/);
  assert.match(page, /https:\/\/wa\.me\/\?text=/);
  assert.match(page, /waiting for their first sign-in/);
  // Another member cannot see that message card.
  const other = await member('oli@example.com', 'consultant');
  const otherPage = await (await handle(req(new URL(loc).pathname + new URL(loc).search, { cookie: other.cookie }), env)).text();
  assert.doesNotMatch(otherPage, /Added tia@example\.com/);

  const bad = await handle(req('/people', { method: 'POST', cookie: sen.cookie, form: { do: 'invite', email: 'u@example.com', level: 'consultant' } }), env);
  assert.equal(bad.status, 400);
  assert.match(await bad.text(), /own level or below/);
  const id = new URL(loc).searchParams.get('added');
  const undo = await handle(req('/people', { method: 'POST', cookie: sen.cookie, form: { do: 'undo', id } }), env);
  assert.equal(undo.headers.get('Location'), `${ID}/people?ok=undone`);
});

test('People page: POSTs from another site are refused, signed-out POSTs go to sign-in', async () => {
  const adm = await member('ada@example.com', 'consultant', { admin: true });
  const res = await member('rita@example.com', 'resident');
  for (const h of [{ 'Sec-Fetch-Site': 'cross-site' }, { 'Sec-Fetch-Site': 'same-site' }]) {
    const r = await handle(req('/people', { method: 'POST', cookie: adm.cookie, headers: h, form: { do: 'remove', id: String(res.id) } }), env);
    assert.equal(r.status, 403);
  }
  assert.equal(raw('SELECT removed FROM members WHERE id = ?', res.id).removed, null);
  const anon = await handle(req('/people', { method: 'POST', form: { do: 'remove', id: String(res.id) } }), env);
  assert.equal(anon.status, 303);
  assert.match(anon.headers.get('Location'), /\/signin\?return=/);
  // Admin, same origin: works, and the faculty tag by email.
  const ok = await handle(req('/people', { method: 'POST', cookie: adm.cookie, form: { do: 'tag-on-email', tag: 'babymo-faculty', email: 'RITA@example.com' } }), env);
  assert.equal(ok.status, 303);
  assert.deepEqual((await res.actor()).tags, ['babymo-faculty']);
  const gone = await handle(req('/people', { method: 'POST', cookie: adm.cookie, form: { do: 'remove', id: String(res.id) } }), env);
  assert.equal(gone.headers.get('Location'), `${ID}/people?ok=removed`);
  assert.equal(await res.actor(), null);
});

test('People page: CSP allows only the NTF kit from elsewhere; no outside script; no-transform', async () => {
  const adm = await member('ada@example.com', 'consultant', { admin: true });
  const r = await handle(req('/people', { cookie: adm.cookie }), env);
  const csp = r.headers.get('Content-Security-Policy');
  assert.match(csp, /script-src 'self';/);
  assert.match(csp, /style-src 'self' https:\/\/design\.anantf\.com;/);
  assert.match(r.headers.get('Cache-Control'), /no-store, no-transform/);
  const html = await r.text();
  assert.match(html, /<link rel="stylesheet" href="https:\/\/design\.anantf\.com\/v1\/app\.css">/);
  assert.doesNotMatch(html, /<script(?![^>]*src="\/app\.js")/);
});

test('two admins acting on each other: the second write fails, one admin always remains; bots are not changed', async () => {
  const a = await member('ada@example.com', 'consultant', { admin: true });
  const b = await member('bea@example.com', 'consultant', { admin: true });
  const aWho = await a.actor();
  const bWho = await b.actor();
  assert.ok((await setAdmin(db, aWho, b.id, false)).ok);
  // b's session shape was read before the change; the write checks again.
  assert.match((await setAdmin(db, bWho, a.id, false)).error, /at least one admin|Only admins/);
  assert.match((await removeMember(db, bWho, a.id)).error, /Not removed/);
  assert.match((await setLevel(db, bWho, a.id, 'resident')).error, /Only admins/);
  assert.equal(raw('SELECT admin FROM members WHERE id = ?', a.id).admin, 1);
  db.raw.prepare("INSERT INTO members (email, sub, level, admin, bot, created) VALUES ('bot-x@example.com', 'bot:x', 'resident', 0, 1, 1)").run();
  const bot = raw("SELECT id FROM members WHERE sub = 'bot:x'").id;
  for (const r of [await setLevel(db, aWho, bot, 'senior'), await setAdmin(db, aWho, bot, true), await removeMember(db, aWho, bot)]) {
    assert.match(r.error, /Test members/);
  }
});

test('People page: unknown ?ok= values show nothing', async () => {
  const sen = await member('sam@example.com', 'senior');
  for (const k of ['constructor', '__proto__', 'toString']) {
    const t = await (await handle(req(`/people?ok=${k}`, { cookie: sen.cookie }), env)).text();
    assert.doesNotMatch(t, /id-note--ok|native code|object Object/, k);
  }
});
