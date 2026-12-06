// Firebase bridge: hands a signed-in member a Firebase custom token for their existing Firebase user (found by email)
// and keeps each app's Firestore member row in step with the ntf-id tag. Reached only through the service binding
// (RPC firebaseToken in index.js) and from the People page's own writes; there is no web route.
//
// Each app's project has its own service account (custom role: look up and create users, read and write documents),
// whose JSON key is a Worker secret. Nothing here needs firebase-admin: the OAuth grant, the custom token and the
// REST calls are signed with WebCrypto.

import { addKey } from './people.js';
import { audit } from './store.js';

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const IDTK = 'https://identitytoolkit.googleapis.com/v1';
const FIRESTORE = 'https://firestore.googleapis.com/v1';
export const CUSTOM_TOKEN_AUD = 'https://identitytoolkit.googleapis.com/google.identity.identitytoolkit.v1.IdentityToolkit';
const SCOPES = 'https://www.googleapis.com/auth/identitytoolkit https://www.googleapis.com/auth/datastore';
export const TOKEN_TTL_S = 3600;
// Every call to Google stops waiting after this long. A write that timed out may still have been made; every write
// here is safe to repeat (create-if-absent, delete), so the page says "try again".
export const CALL_TIMEOUT_MS = 8000;
const timed = () => ({ signal: AbortSignal.timeout(CALL_TIMEOUT_MS) });

// App name -> the ntf-id tag that opens it, the Worker secret holding its key, and how its member row is keyed.
export const APPS = {
  babymo: { tag: 'babymo-faculty', secret: 'FIREBASE_MO_SA', rowBy: 'email' },
  journalclub: { tag: 'journalclub', secret: 'FIREBASE_JC_SA', rowBy: 'uid' },
};
export const APP_OF_TAG = Object.fromEntries(Object.entries(APPS).map(([app, a]) => [a.tag, app]));

function b64url(input) {
  const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : new Uint8Array(input);
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

// The service account key from its Worker secret, or null when it is not set or not a key.
export function serviceAccount(env, app) {
  const a = APPS[app];
  const raw = a && env[a.secret];
  if (!raw) return null;
  try {
    const sa = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (sa.type !== 'service_account' || !sa.client_email || !sa.private_key || !sa.project_id) return null;
    return sa;
  } catch {
    return null;
  }
}

const keyCache = new Map();
async function signingKey(sa) {
  let k = keyCache.get(sa.private_key);
  if (!k) {
    const body = sa.private_key.replace(/-----(BEGIN|END) PRIVATE KEY-----/g, '').replace(/\s+/g, '');
    const der = Uint8Array.from(atob(body), (c) => c.charCodeAt(0));
    k = await crypto.subtle.importKey('pkcs8', der, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
    keyCache.set(sa.private_key, k);
  }
  return k;
}

export async function signJwt(sa, claims) {
  const head = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: sa.private_key_id }));
  const body = b64url(JSON.stringify(claims));
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', await signingKey(sa), new TextEncoder().encode(`${head}.${body}`));
  return `${head}.${body}.${b64url(sig)}`;
}

// A Firebase custom token: RS256, signed by the project's service account, one hour, for exactly this uid.
export async function customToken(sa, uid, now = Date.now()) {
  if (typeof uid !== 'string' || uid.length < 1 || uid.length > 128) throw new Error('bad uid');
  const iat = Math.floor(now / 1000);
  return signJwt(sa, {
    iss: sa.client_email, sub: sa.client_email, aud: CUSTOM_TOKEN_AUD, iat, exp: iat + TOKEN_TTL_S, uid,
  });
}

// OAuth access token for the service account (JWT bearer grant), kept until a minute before it ends.
const accessCache = new Map();
export function resetAccessCache() { accessCache.clear(); keyCache.clear(); }
async function accessToken(sa, now = Date.now()) {
  const hit = accessCache.get(sa.client_email);
  if (hit && hit.until > now) return hit.token;
  const iat = Math.floor(now / 1000);
  const assertion = await signJwt(sa, { iss: sa.client_email, scope: SCOPES, aud: TOKEN_URL, iat, exp: iat + 3600 });
  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }).toString(),
    ...timed(),
  });
  if (!res.ok) throw new Error(`google token ${res.status}`);
  const data = await res.json();
  accessCache.set(sa.client_email, { token: data.access_token, until: now + (Number(data.expires_in || 3600) - 60) * 1000 });
  return data.access_token;
}

async function call(sa, url, { method = 'GET', body, okStatus = [] } = {}) {
  const res = await fetch(url, {
    method,
    headers: { Authorization: `Bearer ${await accessToken(sa)}`, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    ...timed(),
  });
  if (okStatus.includes(res.status)) return { status: res.status, data: null };
  if (!res.ok) throw new Error(`${method} ${new URL(url).pathname.split('/').slice(0, 6).join('/')} ${res.status}`);
  return { status: res.status, data: res.status === 204 ? null : await res.json() };
}

// The uid of the Firebase user with this email (emails are kept lower case), or null.
export async function lookupUid(sa, email) {
  const { data } = await call(sa, `${IDTK}/projects/${sa.project_id}/accounts:lookup`, {
    method: 'POST', body: { email: [String(email).toLowerCase()] },
  });
  const users = (data && data.users) || [];
  return users.length ? users[0].localId : null;
}

// Makes a Firebase user with this email, marked verified: callers pass only an email Google has proven (a live
// session, or a member who has signed in). A later Google sign-in with the same email lands on the
// same user, so their data stays in one place.
export async function createUser(sa, email, name) {
  const body = { email: String(email).toLowerCase(), emailVerified: true };
  if (name) body.displayName = String(name).slice(0, 100);
  const { data } = await call(sa, `${IDTK}/projects/${sa.project_id}/accounts`, { method: 'POST', body });
  return data.localId;
}

// Whether a Firebase user with this uid still exists.
export async function userExists(sa, uid) {
  const { data } = await call(sa, `${IDTK}/projects/${sa.project_id}/accounts:lookup`, {
    method: 'POST', body: { localId: [String(uid)] },
  });
  return !!(data && data.users && data.users.length);
}

// The member's Firebase user: the one with this email; else the one this grant's token was made for before (fbUid:
// the person's Google address changed since, so keep their user, their app data and role, rather than make a second,
// empty one); else, when create is set, a new one.
export async function uidFor(sa, email, name, { create = true, fbUid = null } = {}) {
  const uid = await lookupUid(sa, email);
  if (uid) return uid;
  if (fbUid && await userExists(sa, fbUid)) return fbUid;
  if (!create) return null;
  return createUser(sa, email, name);
}

// Whether another live member's grant for this tag already holds this Firebase user (grants.fb_uid). Then the user
// belongs to someone else (for example a Google address given up by one colleague and later issued to another), so
// nothing is handed out or written for it: an admin sorts it out by hand.
export async function heldByOther(env, tag, uid, memberId) {
  if (!env.DB || !uid) return false;
  const hit = await env.DB.prepare(
    `SELECT 1 AS x FROM grants g JOIN members m ON m.id = g.member
     WHERE g.tag = ? AND g.fb_uid = ? AND g.member != ? AND m.removed IS NULL LIMIT 1`,
  ).bind(tag, uid, memberId ?? -1).first();
  return !!hit;
}

// --- Firestore rows ------------------------------------------------------------------------------

const docUrl = (sa, path) => `${FIRESTORE}/projects/${sa.project_id}/databases/(default)/documents/${
  path.split('/').map(encodeURIComponent).join('/')}`;

function toFields(obj) {
  const f = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v instanceof Date) f[k] = { timestampValue: v.toISOString() };
    else if (typeof v === 'number') f[k] = Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
    else f[k] = { stringValue: String(v) };
  }
  return { fields: f };
}

export async function getDoc(sa, path) {
  const { status, data } = await call(sa, docUrl(sa, path), { okStatus: [404] });
  if (status === 404) return null;
  const out = {};
  for (const [k, v] of Object.entries(data.fields || {})) out[k] = v.stringValue ?? v.integerValue ?? v.timestampValue ?? v.booleanValue ?? null;
  return out;
}

// Creates the document only if there is none (an existing row, e.g. an app admin's, is never overwritten).
export async function createDoc(sa, path, obj) {
  const { status } = await call(sa, `${docUrl(sa, path)}?currentDocument.exists=false`, {
    method: 'PATCH', body: toFields(obj), okStatus: [409],
  });
  return status === 200;
}

export async function deleteDoc(sa, path) {
  await call(sa, docUrl(sa, path), { method: 'DELETE' });
}

// --- what the rest of ntf-id calls ---------------------------------------------------------------

// RPC firebaseToken: { token, uid, email, expiresIn } for a member holding the app's tag, or { error }.
export async function firebaseToken(env, who, app, now = Date.now()) {
  const a = APPS[app];
  if (!a) return { error: 'unknown-app' };
  if (!who) return { error: 'signed-out' };
  if (!who.tags.includes(a.tag)) return { error: 'no-tag' };
  const sa = serviceAccount(env, app);
  if (!sa) return { error: 'not-configured' };
  const g = env.DB ? await env.DB.prepare('SELECT row_pending, row_keys, fb_uid FROM grants WHERE member = ? AND tag = ?')
    .bind(who.id, a.tag).first() : null;
  const uid = await uidFor(sa, who.email, who.name, { fbUid: g && g.fb_uid });
  // Another member's user: refuse rather than guess which person is meant (the app shows its "unavailable" line and
  // its own Google button; the audit row tells an admin).
  if (await heldByOther(env, a.tag, uid, who.id)) {
    await audit(env.DB, { actor: who.id, action: 'account-conflict', target: who.id, detail: `${app} token refused`, now });
    return { error: 'account-conflict' };
  }
  if (g && g.fb_uid !== uid) {
    await env.DB.prepare('UPDATE grants SET fb_uid = ? WHERE member = ? AND tag = ?').bind(uid, who.id, a.tag).run();
  }
  // The row is written here only when the grant still waits for it (migrations/0003): a tag given before the
  // member's first sign-in (no proven email then), by hand, or while sync was off, or an address that changed since.
  // Once written it is not written again, so a removal made inside the app stays removed (the tag stays the source
  // of truth: taking it on the People page ends access for good). createDoc never overwrites, and nobody else is
  // acting here, so a Baby MO row made at this point is always 'editor' (never 'admin'). A Baby MO address already
  // in row_keys was written when the tag was given (an invite not yet used): if that row is gone now, an app admin
  // removed it, and it stays removed.
  if (syncOn(env, app) && g && g.row_pending === 1) {
    const email = String(who.email).toLowerCase();
    const written = a.rowBy === 'email' && String(g.row_keys || '').split(',').includes(email);
    if (!written) await writeRow(sa, a, { ...who, signedIn: true }, uid, now, { asAdmin: false });
    await env.DB.prepare('UPDATE grants SET row_pending = 0, row_keys = ? WHERE member = ? AND tag = ?')
      .bind(a.rowBy === 'email' ? addKey(g.row_keys, email) : null, who.id, a.tag).run();
  }
  return { token: await customToken(sa, uid, now), uid, email: who.email, expiresIn: TOKEN_TTL_S };
}

// Baby MO 'admin' only when an ntf-id admin gives the tag to another ntf-id admin; anyone else gets 'editor'.
async function writeRow(sa, a, member, uid, now, { asAdmin = false } = {}) {
  const email = String(member.email).toLowerCase();
  if (a.rowBy === 'email') {
    return createDoc(sa, `members/${email}`, { role: asAdmin ? 'admin' : 'editor', name: String(member.name || '').slice(0, 100) });
  }
  return createDoc(sa, `members/${uid}`, {
    email, name: String(member.name || email).slice(0, 100), role: 'member', inviteId: 'ntf-id', joinedAt: new Date(now),
  });
}

export function syncOn(env, app) {
  return String(env.FIREBASE_SYNC || '').split(',').map((s) => s.trim()).includes(app);
}

// Brings one app's member row in line with a tag that was just given (on) or taken away (off).
// member: { email, name, admin, signedIn, rowKeys }; actorAdmin: whether the person making the change is an ntf-id
// admin. Returns { done, pending, key } | { skipped: reason }; throws when Firebase answers with an error.
// pending: the row should be checked again at the member's next token call (their address may still change);
// key: the Baby MO row address written now.
// check: for a removal, do the reads and the refusals only, delete nothing (so every app can refuse before any app
// row is deleted).
export async function syncTag(env, app, member, on, { actorAdmin = false, now = Date.now(), check = false } = {}) {
  const a = APPS[app];
  if (!a) return { skipped: 'unknown-app' };
  if (!syncOn(env, app)) return { skipped: 'sync-off' };
  const sa = serviceAccount(env, app);
  if (!sa) return { skipped: 'not-configured' };
  const email = String(member.email).toLowerCase();
  if (a.rowBy === 'email') {
    // Baby MO: members/<lower-case email> = { role: admin | editor, name }. Written at once, even before the
    // first sign-in (faculty see it today); an address that then changes (another Gmail form) gets its row at the
    // first token call, and the earlier address is kept in row_keys so taking the tag removes both.
    if (on) {
      const made = await writeRow(sa, a, member, null, now, { asAdmin: !!(actorAdmin && member.admin) });
      return { done: made ? 'created' : 'kept', pending: !member.signedIn, key: email };
    }
    const keys = [...new Set([email, ...((member.rowKeys && member.rowKeys[a.tag]) || [])].map((e) => e.toLowerCase()))];
    const found = [];
    for (const k of keys) {
      const row = await getDoc(sa, `members/${k}`);
      if (row) found.push([k, row]);
    }
    if (!found.length) return { done: 'none' };
    // Only an ntf-id admin may take away a Baby MO admin's row (in the app, editors cannot remove members).
    if (found.some(([, r]) => r.role === 'admin') && !actorAdmin) return { skipped: 'app-admin' };
    if (check) return { done: 'checked' };
    const gone = [];
    try {
      for (const [k] of found) { await deleteDoc(sa, `members/${k}`); gone.push(k); }
    } catch (e) {
      // One of two addresses went: say so, so the page does not claim nothing changed.
      if (gone.length) e.partial = true;
      throw e;
    }
    return { done: `deleted (${found.map(([, r]) => r.role || 'no role').join(', ')})` };
  }
  // Journal club: members/<uid> = { email, name, role, inviteId, joinedAt }, keyed by the Firebase user.
  const fbUid = (member.fbUids && member.fbUids[a.tag]) || null;
  if (on) {
    // A Firebase user is made only for an email Google has proven; otherwise the row waits for their first visit.
    const uid = await uidFor(sa, email, member.name, { create: !!member.signedIn, fbUid });
    if (!uid) return { skipped: 'not-signed-in' };
    if (await heldByOther(env, a.tag, uid, member.id)) return { skipped: 'account-conflict' };
    return { done: (await writeRow(sa, a, member, uid, now)) ? 'created' : 'kept', uid, pending: false };
  }
  // Taking the tag: the row of the user found by email and the row of the user the member's tokens were made for
  // (fb_uid: their address may have changed since). A user another live member holds is never touched.
  const uids = [];
  for (const u of [await lookupUid(sa, email), fbUid]) {
    if (u && !uids.includes(u) && !(await heldByOther(env, a.tag, u, member.id))) uids.push(u);
  }
  const found = [];
  for (const u of uids) {
    const row = await getDoc(sa, `members/${u}`);
    if (row) found.push([u, row]);
  }
  if (!found.length) return { done: 'none', uid: uids[0] };
  // A Journal club admin's row is never deleted from here: only the app can make them a plain member again, and a
  // row given back later would be a plain member's (the admin role would be lost).
  if (found.some(([, r]) => r.role === 'admin')) return { skipped: 'app-admin-jc' };
  if (check) return { done: 'checked', uid: found[0][0] };
  const gone = [];
  try {
    for (const [u] of found) { await deleteDoc(sa, `members/${u}`); gone.push(u); }
  } catch (e) {
    if (gone.length) e.partial = true;
    throw e;
  }
  return { done: `deleted (${found.map(([, r]) => r.role || 'no role').join(', ')})`, uid: found[0][0] };
}
