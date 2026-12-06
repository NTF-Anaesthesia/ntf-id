// Members and sessions in D1. Every function takes the D1 binding first.

export const LEVELS = ['none', 'resident', 'senior', 'consultant'];
export const TAGS = ['journalclub', 'babymo-faculty'];
export const DAY_MS = 24 * 3600 * 1000;
export const SESSION_TTL_MS = 400 * DAY_MS;
export const RENEW_AFTER_MS = 30 * DAY_MS;
export const BOT_TTL_MS = DAY_MS;
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

export function b64url(bytes) {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function randomToken(bytes = 32) {
  return b64url(crypto.getRandomValues(new Uint8Array(bytes)));
}

export async function hashToken(token) {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token)));
  return [...d].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function isToken(value) {
  return typeof value === 'string' && TOKEN_RE.test(value);
}

export async function audit(db, { actor = null, action, target = null, detail = null, now = Date.now() }) {
  await db.prepare('INSERT INTO audit (actor, action, target, detail, at) VALUES (?, ?, ?, ?, ?)')
    .bind(actor, action, target, detail, now).run();
}

// Finds the member for a checked Google sign-in.
// 1. A live row with this Google account (sub).
// 2. Else the live row invited under this email, if it has no Google account bound yet: bind it.
// 3. Else, if no live row holds the email, a new row with level "none" (signed in, not invited).
// Returns { member } or { error }.
export async function memberForSignIn(db, { sub, email, name }, now = Date.now()) {
  email = String(email).trim().toLowerCase();
  name = name ? String(name).slice(0, 200) : null;
  let row = await db.prepare('SELECT * FROM members WHERE sub = ? AND removed IS NULL').bind(sub).first();
  if (row) {
    if (name && name !== row.name) {
      await db.prepare('UPDATE members SET name = ? WHERE id = ?').bind(name, row.id).run();
      row = { ...row, name };
    }
    if (email !== row.email) {
      // The person changed their address at Google: follow it, unless another live row holds it.
      const taken = await db.prepare('SELECT 1 FROM members WHERE email = ? AND removed IS NULL').bind(email).first();
      if (!taken) {
        await db.prepare('UPDATE members SET email = ? WHERE id = ?').bind(email, row.id).run();
        await audit(db, { actor: row.id, action: 'email-change', target: row.id, now });
        row = { ...row, email };
      }
    }
    return { member: row };
  }
  const byEmail = await db.prepare('SELECT * FROM members WHERE email = ? AND removed IS NULL').bind(email).first();
  if (byEmail) {
    if (byEmail.sub) return { error: 'this email is linked to another Google account' };
    const res = await db.prepare(
      'UPDATE members SET sub = ?, name = COALESCE(?, name) WHERE id = ? AND sub IS NULL AND removed IS NULL',
    ).bind(sub, name, byEmail.id).run();
    if (!res.meta || res.meta.changes !== 1) return { error: 'sign-in raced, try again' };
    await audit(db, { actor: byEmail.id, action: 'bind', target: byEmail.id, now });
    return { member: { ...byEmail, sub, name: name || byEmail.name } };
  }
  let created;
  try {
    created = await db.prepare(
      "INSERT INTO members (sub, email, name, level, admin, created) VALUES (?, ?, ?, 'none', 0, ?) RETURNING *",
    ).bind(sub, email, name, now).first();
  } catch (e) {
    // Only a lost race (another sign-in made the row first) is retried by the person; anything else is a real error.
    const now2 = await db.prepare('SELECT 1 FROM members WHERE (sub = ? OR email = ?) AND removed IS NULL')
      .bind(sub, email).first();
    if (now2) return { error: 'sign-in raced, try again' };
    throw e;
  }
  await audit(db, { actor: created.id, action: 'join-unlisted', target: created.id, now });
  return { member: created };
}

// Makes a session and returns the cookie value (only its hash is stored).
export async function createSession(db, memberId, { now = Date.now(), ttl = SESSION_TTL_MS } = {}) {
  const token = randomToken();
  await db.prepare('INSERT INTO sessions (hash, member, created, seen, expires) VALUES (?, ?, ?, ?, ?)')
    .bind(await hashToken(token), memberId, now, now, now + ttl).run();
  return token;
}

export async function deleteSession(db, token) {
  if (!isToken(token)) return null;
  const row = await db.prepare('DELETE FROM sessions WHERE hash = ? RETURNING member')
    .bind(await hashToken(token)).first();
  return row ? row.member : null;
}

function shape(row) {
  return {
    id: row.id,
    name: row.name || '',
    email: row.email,
    level: row.level,
    rank: LEVELS.indexOf(row.level),
    tags: row.tags ? String(row.tags).split(',').sort() : [],
    admin: row.admin === 1,
  };
}

// Looks up a cookie value. Returns { who, renewed } or null (signed out).
// The session is pushed out by SESSION_TTL_MS when its last renewal is over RENEW_AFTER_MS old
// (renewed: true tells the caller to send the cookie again); `seen` is written at most once a day.
export async function lookupSession(db, token, now = Date.now()) {
  if (!isToken(token)) return null;
  const hash = await hashToken(token);
  const row = await db.prepare(
    `SELECT s.hash, s.seen, s.expires, m.id, m.name, m.email, m.level, m.admin, m.bot,
       (SELECT group_concat(tag) FROM grants g WHERE g.member = m.id) AS tags
     FROM sessions s JOIN members m ON m.id = s.member
     WHERE s.hash = ? AND m.removed IS NULL`,
  ).bind(hash).first();
  if (!row) return null;
  if (row.expires <= now) {
    await db.prepare('DELETE FROM sessions WHERE hash = ?').bind(hash).run();
    return null;
  }
  let renewed = false;
  if (!row.bot && row.expires - now < SESSION_TTL_MS - RENEW_AFTER_MS) {
    await db.prepare('UPDATE sessions SET expires = ?, seen = ? WHERE hash = ?')
      .bind(now + SESSION_TTL_MS, now, hash).run();
    renewed = true;
  } else if (now - row.seen > DAY_MS) {
    await db.prepare('UPDATE sessions SET seen = ? WHERE hash = ?').bind(now, hash).run();
  }
  return { who: shape(row), renewed };
}

// Test door: one bot member per level (plus an admin bot), made on first use. Bots use example.com
// addresses and a sub no Google account can have, so no real sign-in can reach them.
export const BOTS = {
  none: { level: 'none', admin: 0 },
  resident: { level: 'resident', admin: 0 },
  senior: { level: 'senior', admin: 0 },
  consultant: { level: 'consultant', admin: 0 },
  admin: { level: 'consultant', admin: 1 },
};

export async function botMember(db, kind, now = Date.now()) {
  if (!Object.hasOwn(BOTS, kind)) return null;
  const bot = BOTS[kind];
  const sub = `bot:${kind}`;
  const find = () => db.prepare('SELECT * FROM members WHERE sub = ? AND removed IS NULL').bind(sub).first();
  const found = await find();
  if (found) return found;
  try {
    return await db.prepare(
      'INSERT INTO members (sub, email, name, level, admin, bot, created) VALUES (?, ?, ?, ?, ?, 1, ?) RETURNING *',
    ).bind(sub, `bot-${kind}@example.com`, `Test bot (${kind})`, bot.level, bot.admin, now).first();
  } catch (e) {
    const raced = await find();
    if (raced) return raced;
    throw e;
  }
}
