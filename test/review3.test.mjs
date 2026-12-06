// Fixes from the sign-in review, round 3 (7 Dec 2026): Cancel on the switch page, "every device" while the database
// is down, the test door's bots, People page labels. Made-up people at example.com only.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { handle } from '../src/app.js';
import { botMember, createSession } from '../src/store.js';
import { testEnv } from './helpers.mjs';

const ID = 'https://id.anantf.com';
let env;
let db;
beforeEach(() => { env = testEnv(); db = env.DB; });
const raw = (sql, ...a) => db.raw.prepare(sql).get(...a);

async function member(email, level, { admin = false, tags = [], sub, created = 1, invitedBy = null, invitedAt = null } = {}) {
  db.raw.prepare('INSERT INTO members (email, sub, level, admin, created, invited_by, invited_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(email, sub === undefined ? `sub-${email}` : sub, level, admin ? 1 : 0, created, invitedBy, invitedAt);
  const id = raw('SELECT id FROM members WHERE email = ? AND removed IS NULL', email).id;
  for (const t of tags) db.raw.prepare('INSERT INTO grants (member, tag, by, at) VALUES (?, ?, ?, 1)').run(id, t, id);
  return { id, cookie: `__Secure-ntf_sid=${await createSession(db, id)}` };
}

function req(path, { method = 'GET', cookie, form } = {}) {
  const h = {};
  if (cookie) h.Cookie = cookie;
  let body;
  if (form) {
    body = new URLSearchParams(form).toString();
    h['Content-Type'] = 'application/x-www-form-urlencoded';
    h['Sec-Fetch-Site'] = 'same-origin';
  }
  return new Request(`${ID}${path}`, { method, headers: h, body, redirect: 'manual' });
}

const cancelHref = (html) => html.match(/<a class="id-tap" href="([^"]*)">Cancel<\/a>/)[1].replace(/&amp;/g, '&');

test('K1: Cancel on "Use another Google account" goes back to the page the person came from, not to Google', async () => {
  const sw = `${ID}/signin?return=${encodeURIComponent('https://guides.anantf.com/ac#pec')}`;
  let html = await (await handle(req(`/signout?return=${encodeURIComponent(sw)}`), env)).text();
  assert.equal(cancelHref(html), 'https://guides.anantf.com/ac#pec');
  // an outside address inside the /signin is refused by the same rule: Cancel goes to the sign-in page
  const bad = `${ID}/signin?return=${encodeURIComponent('https://evil.example/x')}`;
  html = await (await handle(req(`/signout?return=${encodeURIComponent(bad)}`), env)).text();
  assert.equal(cancelHref(html), `${ID}/`);
  // a /signin with no return address: the sign-in page
  html = await (await handle(req(`/signout?return=${encodeURIComponent(`${ID}/signin`)}`), env)).text();
  assert.equal(cancelHref(html), `${ID}/`);
  // a plain sign-out still cancels to its return address
  html = await (await handle(req(`/signout?return=${encodeURIComponent('https://guides.anantf.com/resident')}`), env)).text();
  assert.equal(cancelHref(html), 'https://guides.anantf.com/resident');
});

test('K2: "Sign out on every device" while the database is down says only this device was signed out', async () => {
  const ana = await member('ana@example.com', 'resident');
  const real = env.DB;
  env.DB = { ...real, prepare: () => { throw new Error('D1 down'); } };
  const res = await handle(req('/signout', { method: 'POST', cookie: ana.cookie, form: { all: '1' } }), env);
  env.DB = real;
  assert.equal(res.status, 303);
  const to = res.headers.get('Location');
  assert.match(to, /\?out=device$/);
  assert.match(res.headers.get('Set-Cookie'), /Max-Age=0/);
  const html = await (await handle(req(new URL(to).pathname + new URL(to).search), env)).text();
  assert.match(html, /Signed out on this device only/);
  assert.doesNotMatch(html, /signed out on every device/i);
  // with the database up, every device it is
  const res2 = await handle(req('/signout', { method: 'POST', cookie: ana.cookie, form: { all: '1' } }), env);
  assert.match(res2.headers.get('Location'), /\?out=all$/);
});

test('the test door hands back each bot at its own level and admin flag, even after another bot changed it', async () => {
  const c = await botMember(db, 'consultant');
  const r = await botMember(db, 'resident');
  db.raw.prepare("UPDATE members SET level = 'none' WHERE id = ?").run(c.id);
  db.raw.prepare('UPDATE members SET admin = 1 WHERE id = ?').run(r.id);
  const c2 = await botMember(db, 'consultant');
  const r2 = await botMember(db, 'resident');
  assert.equal(c2.id, c.id);
  assert.equal(c2.level, 'consultant');
  assert.equal(r2.admin, 0);
  assert.equal(raw('SELECT level FROM members WHERE id = ?', c.id).level, 'consultant');
  assert.equal(raw('SELECT admin FROM members WHERE id = ?', r.id).admin, 0);
});

test('Baby MO faculty list: no Remove beside an anantf admin for a viewer who is not one; admins still see it', async () => {
  const fay = await member('fay@example.com', 'resident', { tags: ['babymo-faculty'] });
  const adm = await member('ada@example.com', 'consultant', { admin: true, tags: ['babymo-faculty'] });
  await member('bo@example.com', 'resident', { tags: ['babymo-faculty'] });
  let html = await (await handle(req('/people', { cookie: fay.cookie }), env)).text();
  const section = html.slice(html.indexOf('Baby MO faculty ('));
  const adaRow = section.slice(section.indexOf('ada@example.com'), section.indexOf('</li>', section.indexOf('ada@example.com')));
  assert.doesNotMatch(adaRow, /Remove/);
  assert.match(adaRow, />anantf admin</);
  const boRow = section.slice(section.indexOf('bo@example.com'), section.indexOf('</li>', section.indexOf('bo@example.com')));
  assert.match(boRow, /Remove/);
  html = await (await handle(req('/people', { cookie: adm.cookie }), env)).text();
  const s2 = html.slice(html.indexOf('Baby MO faculty ('), html.indexOf('Everyone ('));
  assert.equal((s2.match(/>Remove</g) || []).length, 2, 'admin sees Remove beside fay and bo');
});

test('My invites: a raised invite says they had signed in before; an invite an admin changed shows no Undo', async () => {
  const sam = await member('sam@example.com', 'senior');
  const adm = await member('ada@example.com', 'consultant', { admin: true });
  // raised: a "none" row made at 1, raised by sam at 10
  const raised = await member('ray@example.com', 'resident', { created: 1, invitedBy: sam.id, invitedAt: 10 });
  // fresh: made by the invite at 20, then an admin changed the level
  const fresh = await member('fin@example.com', 'resident', { sub: null, created: 20, invitedBy: sam.id, invitedAt: 20 });
  db.raw.prepare("INSERT INTO audit (actor, action, target, detail, at) VALUES (?, 'set-level', ?, 'resident -> senior', 30)").run(adm.id, fresh.id);
  const html = await (await handle(req('/people', { cookie: sam.cookie }), env)).text();
  const mine = html.slice(html.indexOf('My invites'));
  const rowOf = (e) => mine.slice(mine.indexOf(e), mine.indexOf('</li>', mine.indexOf(e)));
  assert.match(rowOf('ray@example.com'), /had signed in before you added them/);
  assert.match(rowOf('ray@example.com'), />Undo</);
  assert.match(rowOf('fin@example.com'), /changed by an admin/);
  assert.doesNotMatch(rowOf('fin@example.com'), />Undo</);
  void raised;
});

test('Add a colleague says what someone not added sees, and what a tag is', async () => {
  const sam = await member('sam@example.com', 'senior');
  const html = await (await handle(req('/people', { cookie: sam.cookie }), env)).text();
  assert.match(html, /sees only the open pages/);
  assert.match(html, /Tags \(Journal club, Baby MO faculty\) open those\s+apps/);
});
