// Who may add whom: invites, levels, admins, tags, removal. Every rule is checked here, on the server, against the
// actor's live session; the People page only shows what these functions would allow. Every change is audited.
// Each function takes the D1 binding and the actor (the session shape: { id, email, level, rank, tags, admin }).

import { audit, gmailTwins, LEVELS, TAGS } from './store.js';

export const INVITE_LEVELS = ['mopex', 'resident', 'senior', 'consultant'];
const EMAIL_RE = /^[^\s@<>"'(),;:\\]+@[^\s@<>"'(),;:\\]+\.[^\s@<>"'(),;:\\]+$/;

export function normEmail(value) {
  const e = String(value || '').trim().toLowerCase();
  return e.length <= 254 && EMAIL_RE.test(e) ? e : null;
}

const rankOf = (level) => LEVELS.indexOf(level);

// Test-door bots act only on made-up test addresses (bots and example.com invites), never on a real person, so a
// leaked door secret cannot change, tag or plant real members. People cannot change bots either.
const TEST_DOMAIN = '@example.com';
export const isTestAddress = (email) => String(email || '').toLowerCase().endsWith(TEST_DOMAIN);
export const BOT_ONLY = 'Test members can act only on test addresses.';
export const TAG_OFF_WHO = 'Ask an admin to remove Journal club, MO guide editor or Handbook editor. Baby MO faculty can also remove the faculty tag.';
function botRule(actor, row) {
  if (actor && actor.bot) return isTestAddress(row.email) ? null : BOT_ONLY;
  return row.bot ? 'Test members cannot be changed here.' : null;
}
const isMember = (actor) => !!actor && (actor.admin || actor.rank >= 1);

// Levels this actor may give in an invite: their own or below (admins: any).
export function inviteLevels(actor) {
  if (!isMember(actor)) return [];
  return INVITE_LEVELS.filter((l) => actor.admin || rankOf(l) <= actor.rank);
}

export function canGiveTag(actor, tag) {
  if (!actor || !TAGS.includes(tag)) return false;
  if (actor.admin === true) return true;
  return tag === 'babymo-faculty' && actor.tags.includes('babymo-faculty');
}

async function liveRow(db, id) {
  const n = Number(id);
  if (!Number.isSafeInteger(n) || n <= 0) return null;
  return db.prepare('SELECT * FROM members WHERE id = ? AND removed IS NULL').bind(n).first();
}

// Adds a colleague by Google email at a level the actor holds or below.
// A live "none" row (someone who signed in before being added) is raised; a removed row is never revived.
export async function invite(db, actor, { email, level }, now = Date.now()) {
  if (!isMember(actor)) return { error: 'Only members can add colleagues.' };
  const e = normEmail(email);
  if (!e) return { error: 'That does not look like an email address.' };
  if (!inviteLevels(actor).includes(level)) return { error: 'You can add colleagues at your own level or below.' };
  if (e === actor.email) return { error: 'That is your own email.' };
  if (actor.bot && !isTestAddress(e)) return { error: BOT_ONLY };
  // The same Gmail account typed in another form (dots, +tag, googlemail.com) counts as the same colleague.
  const existing = await db.prepare('SELECT * FROM members WHERE email = ? AND removed IS NULL').bind(e).first()
    || (await gmailTwins(db, e))[0];
  if (existing) {
    if (existing.bot) return { error: 'That address cannot be added.' };
    if (existing.level !== 'none') return { error: 'That colleague is already a member.' };
    const res = await db.prepare(
      "UPDATE members SET level = ?, invited_by = ?, invited_at = ? WHERE id = ? AND level = 'none' AND removed IS NULL",
    ).bind(level, actor.id, now, existing.id).run();
    if (!res.meta || res.meta.changes !== 1) return { error: 'Someone changed that member just now; try again.' };
    await audit(db, { actor: actor.id, action: 'invite', target: existing.id, detail: `${level} (raised from none)`, now });
    return { member: { ...existing, level, invited_by: actor.id, invited_at: now } };
  }
  let row;
  try {
    row = await db.prepare(
      'INSERT INTO members (email, level, admin, invited_by, invited_at, created) VALUES (?, ?, 0, ?, ?, ?) RETURNING *',
    ).bind(e, level, actor.id, now, now).first();
  } catch (err) {
    const raced = await db.prepare('SELECT 1 FROM members WHERE email = ? AND removed IS NULL').bind(e).first();
    if (raced) return { error: 'That colleague was added just now; try again.' };
    throw err;
  }
  await audit(db, { actor: actor.id, action: 'invite', target: row.id, detail: level, now });
  return { member: row };
}

// An invite counts as used once the colleague has signed in after it.
async function inviteUsed(db, row) {
  if (row.invited_at == null) return true;
  const signedIn = await db.prepare(
    "SELECT 1 FROM audit WHERE actor = ? AND action IN ('signin', 'bind') AND at >= ? LIMIT 1",
  ).bind(row.id, row.invited_at).first();
  return !!signedIn;
}

const NO_TAGS = 'NOT EXISTS (SELECT 1 FROM grants t WHERE t.member = members.id)';

async function holdsTag(db, id) {
  return !!(await db.prepare('SELECT 1 AS x FROM grants WHERE member = ? LIMIT 1').bind(id).first());
}

async function changedByAdmin(db, row) {
  const hit = await db.prepare(
    "SELECT 1 FROM audit WHERE target = ? AND action IN ('set-level', 'set-admin') AND at >= ? LIMIT 1",
  ).bind(row.id, row.invited_at).first();
  return !!hit;
}

// Undoes an invite that was never used, by its maker only. A new row is marked removed (kept for the log);
// a raised "none" row goes back to "none".
export async function undoInvite(db, actor, memberId, now = Date.now()) {
  if (!isMember(actor)) return { error: 'Only members can undo invites.' };
  const row = await liveRow(db, memberId);
  if (!row || row.invited_by !== actor.id || row.invited_at == null) return { error: 'Only the person who made an invite can undo it.' };
  const botWhy = botRule(actor, row);
  if (botWhy) return { error: botWhy };
  // Tags (and any app row that hangs on them) are taken off first, on purpose, by whoever may.
  if (await holdsTag(db, row.id)) {
    return { error: `That colleague holds a tag, so the invite cannot be undone: the tag comes off first. ${TAG_OFF_WHO}` };
  }
  if (await inviteUsed(db, row)) return { error: 'That colleague has already signed in; ask an admin.' };
  if (await changedByAdmin(db, row)) return { error: 'An admin has changed that member since; ask an admin.' };
  const fresh = row.created === row.invited_at;
  if (fresh) {
    const res = await db.prepare(`UPDATE members SET removed = ? WHERE id = ? AND removed IS NULL AND sub IS NULL AND ${NO_TAGS}`)
      .bind(now, row.id).run();
    if (res.meta.changes !== 1) return { error: 'That colleague has just signed in or been given a tag; ask an admin.' };
  } else {
    // Still the same invite, and no sign-in since (checked again in the write).
    const res = await db.prepare(
      `UPDATE members SET level = 'none', invited_by = NULL, invited_at = NULL
       WHERE id = ? AND removed IS NULL AND invited_by = ? AND invited_at = ?
         AND NOT EXISTS (SELECT 1 FROM audit WHERE actor = ? AND action IN ('signin', 'bind') AND at >= ?) AND ${NO_TAGS}`,
    ).bind(row.id, actor.id, row.invited_at, row.id, row.invited_at).run();
    if (res.meta.changes !== 1) return { error: 'That colleague has just signed in or been given a tag; ask an admin.' };
  }
  await audit(db, { actor: actor.id, action: 'undo-invite', target: row.id, detail: fresh ? 'removed' : 'back to none', now });
  return { ok: true };
}

function adminTarget(actor, row) {
  if (!actor || !actor.admin) return 'Only admins can do that.';
  if (!row) return 'No such member.';
  if (row.id === actor.id) return 'You cannot change your own access.';
  return botRule(actor, row);
}

// Guards for writes that could leave no admin: the actor must still be an admin at write time, and taking admin
// from someone (or removing an admin) needs another live admin to remain. Two admins acting on each other at the
// same moment cannot both win.
const ACTOR_STILL_ADMIN = 'EXISTS (SELECT 1 FROM members a WHERE a.id = ? AND a.admin = 1 AND a.removed IS NULL)';
const ANOTHER_ADMIN = `(SELECT count(*) FROM members o WHERE o.admin = 1 AND o.removed IS NULL AND o.bot = 0
  AND o.id != members.id) >= 1`;

export async function setLevel(db, actor, memberId, level, now = Date.now()) {
  const row = await liveRow(db, memberId);
  const why = adminTarget(actor, row);
  if (why) return { error: why };
  if (!LEVELS.includes(level)) return { error: 'Unknown level.' };
  if (row.level === level) return { ok: true };
  const res = await db.prepare(`UPDATE members SET level = ? WHERE id = ? AND removed IS NULL AND ${ACTOR_STILL_ADMIN}`)
    .bind(level, row.id, actor.id).run();
  if (res.meta.changes !== 1) return { error: 'Only admins can do that.' };
  await audit(db, { actor: actor.id, action: 'set-level', target: row.id, detail: `${row.level} -> ${level}`, now });
  return { ok: true };
}

export async function setAdmin(db, actor, memberId, on, now = Date.now()) {
  const row = await liveRow(db, memberId);
  const why = adminTarget(actor, row);
  if (why) return { error: why };
  const v = on ? 1 : 0;
  if (row.admin === v) return { ok: true };
  const res = await db.prepare(
    `UPDATE members SET admin = ? WHERE id = ? AND removed IS NULL AND ${ACTOR_STILL_ADMIN}${v ? '' : ` AND ${ANOTHER_ADMIN}`}`,
  ).bind(v, row.id, actor.id).run();
  if (res.meta.changes !== 1) return { error: v ? 'Only admins can do that.' : 'There must always be at least one admin.' };
  await audit(db, { actor: actor.id, action: 'set-admin', target: row.id, detail: on ? 'on' : 'off', now });
  return { ok: true };
}

// Removes a member: the row is kept (marked removed) for the log; their sessions and tags go at once.
// `before(member, tags)`, if given, runs once the actor may do this and before anything is written; an { error }
// from it stops the removal (the Firebase rows go first, so a failure there can simply be tried again).
export async function removeMember(db, actor, memberId, now = Date.now(), { before } = {}) {
  const row = await liveRow(db, memberId);
  const why = adminTarget(actor, row);
  if (why) return { error: why };
  if (before) {
    const { results: held } = await db.prepare('SELECT tag, row_keys, fb_uid FROM grants WHERE member = ?').bind(row.id).all();
    const stop = await before(memberShape(row, held), held.map((t) => t.tag));
    if (stop && stop.error) return stop;
  }
  const res = await db.prepare(
    `UPDATE members SET removed = ? WHERE id = ? AND removed IS NULL AND ${ACTOR_STILL_ADMIN}
       AND (admin = 0 OR ${ANOTHER_ADMIN})`,
  ).bind(now, row.id, actor.id).run();
  if (res.meta.changes !== 1) return { error: 'Not removed: only admins can remove, and one admin must remain.' };
  const ended = await db.prepare('DELETE FROM sessions WHERE member = ?').bind(row.id).run();
  const tags = await db.prepare('DELETE FROM grants WHERE member = ?').bind(row.id).run();
  await audit(db, {
    actor: actor.id, action: 'remove', target: row.id,
    detail: `${row.level}; sessions ${ended.meta.changes}; tags ${tags.meta.changes}`, now,
  });
  return { ok: true };
}

// `before(member, held)`, if given, runs once the actor may do this and before the grant is written (held: whether
// the member holds the tag now); an { error } from it leaves the tag as it was.
export async function setTag(db, actor, memberId, tag, on, now = Date.now(), { before } = {}) {
  if (!canGiveTag(actor, tag)) {
    if (TAGS.includes(tag) && tag !== 'babymo-faculty') {
      return { error: 'Only admins can give or remove this tag.' };
    }
    return { error: 'Only Baby MO faculty or admins can do that.' };
  }
  const row = await liveRow(db, memberId);
  if (!row) return { error: 'No such member.' };
  const botWhy = botRule(actor, row);
  if (botWhy) return { error: botWhy };
  if (!on && row.id === actor.id) return { error: 'You cannot take your own tag. Ask an admin or, for Baby MO faculty, another faculty member.' };
  if (!on && tag === 'babymo-faculty' && row.admin === 1 && !actor.admin) {
    return { error: 'Only an admin can take Baby MO faculty from an admin.' };
  }
  const grant = await db.prepare('SELECT row_keys, fb_uid FROM grants WHERE member = ? AND tag = ?').bind(row.id, tag).first();
  // What the app row needs from now on (see migrations/0003): with no word from the bridge, the row is checked again
  // at the member's next token call.
  let rows = { pending: true, key: null };
  if (before) {
    const stop = await before(memberShape(row, grant ? [{ tag, row_keys: grant.row_keys, fb_uid: grant.fb_uid }] : []), !!grant);
    if (stop && stop.error) return stop;
    if (stop && stop.rows && stop.rows[tag]) rows = stop.rows[tag];
  }
  if (on) {
    const keys = addKey(grant && grant.row_keys, rows.key);
    const res = await db.prepare(
      'INSERT OR IGNORE INTO grants (member, tag, by, at, row_pending, row_keys) VALUES (?, ?, ?, ?, ?, ?)',
    ).bind(row.id, tag, actor.id, now, rows.pending ? 1 : 0, keys).run();
    if (res.meta.changes) await audit(db, { actor: actor.id, action: 'tag-add', target: row.id, detail: tag, now });
    else {
      await db.prepare('UPDATE grants SET row_pending = ?, row_keys = ? WHERE member = ? AND tag = ?')
        .bind(rows.pending ? 1 : 0, keys, row.id, tag).run();
    }
  } else {
    const res = await db.prepare('DELETE FROM grants WHERE member = ? AND tag = ?').bind(row.id, tag).run();
    if (res.meta.changes) await audit(db, { actor: actor.id, action: 'tag-remove', target: row.id, detail: tag, now });
  }
  return { ok: true };
}

// Adds one address to a grant's comma-separated row_keys (Baby MO row addresses ntf-id wrote).
export function addKey(keys, key) {
  const list = String(keys || '').split(',').filter(Boolean);
  if (key && !list.includes(key)) list.push(key);
  return list.length ? list.join(',') : null;
}

// What the Firebase bridge needs to know about the member whose tags changed. grants: [{ tag, row_keys, fb_uid }].
function memberShape(row, grants = []) {
  const rowKeys = {};
  const fbUids = {};
  for (const g of grants) {
    rowKeys[g.tag] = String(g.row_keys || '').split(',').filter(Boolean);
    if (g.fb_uid) fbUids[g.tag] = g.fb_uid;
  }
  return { id: row.id, email: row.email, name: row.name || '', admin: row.admin === 1, signedIn: !!row.sub, rowKeys, fbUids };
}

// Finds a live member by email (for giving a tag by email).
export async function memberByEmail(db, email) {
  const e = normEmail(email);
  if (!e) return null;
  const exact = await db.prepare('SELECT * FROM members WHERE email = ? AND removed IS NULL').bind(e).first();
  if (exact) return exact;
  const twins = await gmailTwins(db, e);
  return twins.length === 1 ? twins[0] : null;
}

const LIST_COLS = `m.id, m.email, m.name, m.level, m.admin, m.sub, m.created, m.invited_at, m.invited_by,
  (SELECT group_concat(tag) FROM grants g WHERE g.member = m.id) AS tags,
  (SELECT COALESCE(NULLIF(i.name, ''), i.email) FROM members i WHERE i.id = m.invited_by) AS inviter`;

function listShape(r) {
  return { ...r, tags: r.tags ? String(r.tags).split(',').sort() : [], admin: r.admin === 1 };
}

// The actor's own invites that are still live, newest first, each with whether it has been used.
export async function myInvites(db, actor) {
  const { results } = await db.prepare(
    `SELECT ${LIST_COLS} FROM members m WHERE m.invited_by = ? AND m.removed IS NULL AND m.invited_at IS NOT NULL
     ORDER BY m.invited_at DESC LIMIT 200`,
  ).bind(actor.id).all();
  const out = [];
  for (const r of results) {
    const used = await inviteUsed(db, r);
    // raised: they had signed in before this invite (a "none" row raised); changed: an admin has changed them since,
    // so Undo would be refused.
    out.push({ ...listShape(r), used, raised: r.created !== r.invited_at, changed: !used && await changedByAdmin(db, r) });
  }
  return out;
}

// Who a list may show this viewer: real members for people; for a test bot, only test addresses (never a real person).
const listScope = (viewer) => (viewer && viewer.bot ? `m.email LIKE '%${TEST_DOMAIN}'` : 'm.bot = 0');
export const EVERYONE_CAP = 2000;

// Everyone live (admins' list), test bots left out; highest level first, then by name or email.
// The array carries `total`: the full count, which is more than its length when the list is capped.
// Whether the member's last app row change did not finish: a firebase-row-failed audit row (not a refusal, which
// changes nothing on purpose) with no later firebase-row for the same app. Shown to admins so someone presses again.
const ROW_UNFINISHED = `EXISTS (SELECT 1 FROM audit f WHERE f.target = m.id AND f.action = 'firebase-row-failed'
    AND f.detail NOT LIKE '%: app-admin%' AND f.detail NOT LIKE '%: account-conflict'
    AND NOT EXISTS (SELECT 1 FROM audit s WHERE s.target = m.id AND s.action = 'firebase-row' AND s.id > f.id
      AND substr(s.detail, 1, instr(s.detail, ' ')) = substr(f.detail, 1, instr(f.detail, ' ')))) AS row_unfinished`;

export async function everyone(db, viewer) {
  const scope = listScope(viewer);
  const { results } = await db.prepare(
    `SELECT ${LIST_COLS}, ${ROW_UNFINISHED} FROM members m WHERE m.removed IS NULL AND ${scope}
     ORDER BY CASE m.level WHEN 'consultant' THEN 0 WHEN 'senior' THEN 1 WHEN 'resident' THEN 2 WHEN 'mopex' THEN 3 ELSE 4 END,
       lower(COALESCE(NULLIF(m.name, ''), m.email)) LIMIT ${EVERYONE_CAP}`,
  ).all();
  const list = results.map(listShape);
  list.total = list.length < EVERYONE_CAP ? list.length
    : (await db.prepare(`SELECT count(*) AS n FROM members m WHERE m.removed IS NULL AND ${scope}`).first()).n;
  return list;
}

// Signed in, not yet added (admins' list, above Everyone): live level-none people who signed in themselves and
// were never invited (no invited_at) and hold no tag, not admins and never test bots, newest sign-in first. The same scope as
// everyone(), so a viewer sees here only rows Everyone already shows them. Carries `total` like everyone().
export const WAITING_CAP = 200;
const WAITING_WHERE = `m.removed IS NULL AND m.level = 'none' AND m.invited_at IS NULL AND m.sub IS NOT NULL
  AND m.admin = 0 AND m.bot = 0 AND NOT EXISTS (SELECT 1 FROM grants g WHERE g.member = m.id)`;

export async function waiting(db, viewer) {
  const scope = listScope(viewer);
  const { results } = await db.prepare(
    `SELECT ${LIST_COLS}, ${ROW_UNFINISHED},
       COALESCE((SELECT max(a.at) FROM audit a WHERE a.target = m.id AND a.action = 'signin'), m.created) AS last_signin
     FROM members m WHERE ${WAITING_WHERE} AND ${scope}
     ORDER BY last_signin DESC, m.id DESC LIMIT ${WAITING_CAP}`,
  ).all();
  const list = results.map(listShape);
  list.total = list.length < WAITING_CAP ? list.length
    : (await db.prepare(`SELECT count(*) AS n FROM members m WHERE ${WAITING_WHERE} AND ${scope}`).first()).n;
  return list;
}

export async function withTag(db, tag, viewer) {
  const { results } = await db.prepare(
    `SELECT ${LIST_COLS} FROM members m JOIN grants g ON g.member = m.id AND g.tag = ?
     WHERE m.removed IS NULL AND ${listScope(viewer)} ORDER BY lower(COALESCE(NULLIF(m.name, ''), m.email))`,
  ).bind(tag).all();
  return results.map(listShape);
}
