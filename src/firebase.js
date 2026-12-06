// Firebase bridge: hands a signed-in member a Firebase custom token for their existing Firebase user (found by email)
// and keeps each app's Firestore member row in step with the ntf-id tag. Reached only through the service binding
// (RPC firebaseToken in index.js) and from the People page's own writes; there is no web route.
//
// Each app's project has its own service account (custom role: look up and create users, read and write documents),
// whose JSON key is a Worker secret. Nothing here needs firebase-admin: the OAuth grant, the custom token and the
// REST calls are signed with WebCrypto.

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const IDTK = 'https://identitytoolkit.googleapis.com/v1';
const FIRESTORE = 'https://firestore.googleapis.com/v1';
export const CUSTOM_TOKEN_AUD = 'https://identitytoolkit.googleapis.com/google.identity.identitytoolkit.v1.IdentityToolkit';
const SCOPES = 'https://www.googleapis.com/auth/identitytoolkit https://www.googleapis.com/auth/datastore';
export const TOKEN_TTL_S = 3600;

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

export async function uidFor(sa, email, name, { create = true } = {}) {
  const uid = await lookupUid(sa, email);
  if (uid || !create) return uid;
  return createUser(sa, email, name);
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
  const uid = await uidFor(sa, who.email, who.name);
  // A tag given before the member's first sign-in could not make their Journal club row (no proven email then):
  // it is made here, on their first visit. createDoc never overwrites, so this is a no-op for everyone else.
  // Here nobody else is acting, so a Baby MO row made at this point is always 'editor' (never 'admin').
  if (syncOn(env, app)) await writeRow(sa, a, { ...who, signedIn: true }, uid, now, { asAdmin: false });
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
// member: { email, name, admin }; actorAdmin: whether the person making the change is an ntf-id admin.
// Returns { done } | { skipped: reason }; throws when Firebase answers with an error.
export async function syncTag(env, app, member, on, { actorAdmin = false, now = Date.now() } = {}) {
  const a = APPS[app];
  if (!a) return { skipped: 'unknown-app' };
  if (!syncOn(env, app)) return { skipped: 'sync-off' };
  const sa = serviceAccount(env, app);
  if (!sa) return { skipped: 'not-configured' };
  const email = String(member.email).toLowerCase();
  if (a.rowBy === 'email') {
    // Baby MO: members/<lower-case email> = { role: admin | editor, name }.
    const path = `members/${email}`;
    if (on) return { done: (await writeRow(sa, a, member, null, now, { asAdmin: !!(actorAdmin && member.admin) })) ? 'created' : 'kept' };
    const row = await getDoc(sa, path);
    if (!row) return { done: 'none' };
    // Only an ntf-id admin may take away a Baby MO admin's row (in the app, editors cannot remove members).
    if (row.role === 'admin' && !actorAdmin) return { skipped: 'app-admin' };
    await deleteDoc(sa, path);
    return { done: 'deleted' };
  }
  // Journal club: members/<uid> = { email, name, role, inviteId, joinedAt }, keyed by the Firebase user.
  if (on) {
    // A Firebase user is made only for an email Google has proven; otherwise the row waits for their first visit.
    const uid = await uidFor(sa, email, member.name, { create: !!member.signedIn });
    if (!uid) return { skipped: 'not-signed-in' };
    return { done: (await writeRow(sa, a, member, uid, now)) ? 'created' : 'kept', uid };
  }
  const uid = await lookupUid(sa, email);
  if (!uid) return { done: 'none' };
  if (!(await getDoc(sa, `members/${uid}`))) return { done: 'none', uid };
  await deleteDoc(sa, `members/${uid}`);
  return { done: 'deleted', uid };
}
