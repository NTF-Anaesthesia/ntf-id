// ntf-id: request handling and the session lookup behind the service binding.
// Kept free of `cloudflare:workers` so the tests run under plain Node; src/index.js wires it up.

import { authUrl, swapCode, verifyIdToken } from './google.js';
import {
  audit, b64url, botMember, BOT_TTL_MS, clearExpiredSessions, createSession, deleteSession, hashToken, lookupSession, memberForSignIn,
  randomToken, SESSION_TTL_MS,
} from './store.js';
import {
  asset, CLEAR_FLOW, clearSessionCookie, cookieHeaderOf, esc, FLOW_COOKIE, flowCookie, inAppKind, json, page,
  parseCookies, redirect, safeReturn, sameOrigin, SESSION_COOKIE, sessionCookie,
} from './http.js';
import { peopleGet, peoplePost } from './peoplePage.js';
import { APP_CSS, APP_JS } from './ui.js';

// Why a sign-in stopped: short codes in the address, fixed sentences on the page. Unknown codes show nothing, so a
// link cannot put made-up words on this page.
const STOPPED = {
  cancelled: 'Sign-in was cancelled. Nothing was changed.',
  state: 'That sign-in ran out of time or was started in another tab. Please try again.',
  google: 'Google\'s answer could not be checked. Please try again.',
  linked: 'This email is already linked to a different Google account. Sign in with that account, or ask an admin.',
  raced: 'Sign-in was interrupted. Please try again.',
};
const SIGNED_OUT = {
  1: 'You are signed out.',
  all: 'You are signed out on every device.',
  device: 'Signed out on this device only: your other devices could not be signed out just now. Sign in again in a few'
    + ' minutes and press Sign out on every device once more.',
};
const GUIDES = 'https://guides.anantf.com/';

const LEVEL_NAMES = { none: 'Signed in, not yet added', mopex: 'MOPEX', resident: 'Resident', senior: 'Senior resident', consultant: 'Consultant' };

function config(env) {
  const self = new URL(env.REDIRECT_URI).origin;
  return {
    self,
    home: `${self}/`,
    domain: env.COOKIE_DOMAIN || 'anantf.com',
    meOrigins: String(env.ME_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean),
  };
}

function textDecode(s) {
  try {
    const bytes = Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
    return new TextDecoder().decode(bytes);
  } catch {
    return '';
  }
}

const ROUTES = {
  '/': { GET: home },
  '/signin': { GET: signin },
  '/callback': { GET: callback },
  '/signout': { GET: signoutPage, POST: signout },
  '/me': { GET: me, OPTIONS: mePreflight },
  '/people': { GET: people, POST: people },
  '/test/session': { POST: testSession },
  '/app.js': { GET: () => asset(APP_JS, 'text/javascript') },
  '/app.css': { GET: () => asset(APP_CSS, 'text/css') },
};
export const ROUTE_LIST = Object.keys(ROUTES);

// HEAD is answered as GET with no body: same checks, same status and headers.
export async function handle(request, env) {
  const res = await answer(request, env);
  if (request.method !== 'HEAD') return res;
  return new Response(null, { status: res.status, statusText: res.statusText, headers: res.headers });
}

async function answer(request, env) {
  const url = new URL(request.url);
  const route = ROUTES[url.pathname];
  if (!route) {
    return page('Not found', '<p>Not found.</p><p><a href="https://anantf.com/">anantf.com</a> · <a href="/">Sign-in page</a></p>',
      { status: 404 });
  }
  const fn = route[request.method === 'HEAD' ? 'GET' : request.method];
  if (!fn) {
    const allow = Object.keys(route).flatMap((m) => (m === 'GET' ? ['GET', 'HEAD'] : [m])).join(', ');
    const res = page('Not allowed', '<p>Not allowed.</p>', { status: 405 });
    res.headers.set('Allow', allow);
    return res;
  }
  return run(fn, request, env, url);
}

async function run(fn, request, env, url) {
  let cfg;
  try {
    cfg = config(env);
  } catch (e) {
    console.error('ntf-id config', e && e.message);
    return page('Error', '<p>Something went wrong. Please try again.</p>', { status: 500 });
  }
  // Every changing request: POST from this origin only. The test door is for scripts and checks its own secret.
  if (request.method === 'POST' && url.pathname !== '/test/session' && !sameOrigin(request, cfg.self)) {
    return page('Refused', '<p>Refused: this request did not come from this page.</p>', { status: 403 });
  }
  try {
    return await fn(request, env, url, cfg);
  } catch (e) {
    console.error('ntf-id error', e && e.stack || e);
    return page('Error', '<p>Something went wrong. Please try again.</p>', { status: 500 });
  }
}

// --- service binding -------------------------------------------------------------------------

// Who is signed in, for another Worker. `input` is the incoming request's Cookie header (or the Request).
// Returns { who, setCookie }: who is { id, name, email, level, rank, tags, admin } or null; setCookie is a
// Set-Cookie value the caller should pass on when the session was renewed, else null.
export async function sessionAndCookie(env, input, now = Date.now()) {
  const token = parseCookies(cookieHeaderOf(input))[SESSION_COOKIE];
  const found = await lookupSession(env.DB, token, now);
  if (!found) return { who: null, setCookie: null };
  const domain = env.COOKIE_DOMAIN || 'anantf.com';
  return {
    who: found.who,
    setCookie: found.renewed ? sessionCookie(token, domain, SESSION_TTL_MS / 1000) : null,
  };
}

export async function session(env, input, now = Date.now()) {
  return (await sessionAndCookie(env, input, now)).who;
}

// --- pages -----------------------------------------------------------------------------------

async function home(request, env, url, cfg) {
  const { who, setCookie } = await sessionAndCookie(env, request);
  const code = url.searchParams.get('e');
  const why = code && Object.hasOwn(STOPPED, code) ? STOPPED[code] : '';
  const ret = safeReturn(url.searchParams.get('return') || '', cfg.domain);
  const signinHref = ret ? `/signin?return=${encodeURIComponent(ret)}` : '/signin';
  const out = url.searchParams.get('out');
  let notice = why ? `<p class="no" role="alert">${esc(why)}</p>` : '';
  if (!who && out && Object.hasOwn(SIGNED_OUT, out)) notice += `<p class="ok" role="status">${SIGNED_OUT[out]}</p>`;
  let body;
  if (who) {
    body = `${notice}<p class="ok">Signed in as <b>${esc(who.name || who.email)}</b> (${esc(who.email)}).</p>
      <p>Level: ${esc(LEVEL_NAMES[who.level] || who.level)}${who.admin ? ' · admin' : ''}</p>
      ${who.level === 'none' && !who.admin ? '<p>To see the members-only pages, ask a colleague who is a member (or an admin) to add this Google email on their People page.</p>' : ''}
      ${who.rank >= 1 || who.admin || who.tags.includes('babymo-faculty') ? '<p><a class="app-btn app-btn--secondary" href="/people">People: add a colleague</a></p>' : ''}
      <p><a class="app-btn app-btn--plain" href="${GUIDES}">Guides</a></p>
      <form method="post" action="/signout"><button type="submit" class="app-btn app-btn--outline">Sign out</button></form>
      <form method="post" action="/signout" class="id-gap"><input type="hidden" name="all" value="1">
        <button type="submit" class="app-btn app-btn--plain">Sign out on every device</button></form>
      <p class="small">For a lost phone or a shared computer: ends every anantf.com sign-in you have.</p>`;
  } else {
    body = `${notice}<p>One sign-in for the anantf.com members' pages.</p>
      <p><a class="app-btn app-btn--primary" href="${esc(signinHref)}">${why ? 'Try again' : 'Sign in with Google'}</a></p>
      <p class="small">On a shared computer, tap Sign out when you finish: you stay signed in on this device until you tap Sign out. Sign out of Google too if you used your own Google account.</p>
      ${ret ? `<p><a href="${esc(ret)}">Back to the page you came from</a></p>` : ''}`;
  }
  body += `<p class="small">Signing in keeps your name and Google email so members' pages know you.
    <a class="id-tap" href="https://anantf.com/privacy">Privacy</a></p>`;
  return page('anantf sign-in', body, { cookies: setCookie ? [setCookie] : [] });
}

function signin(request, env, url, cfg) {
  const raw = url.searchParams.get('return');
  const ret = raw ? safeReturn(raw, cfg.domain) : cfg.home;
  if (!ret) return page('Refused', '<p>That return address is not an anantf.com page.</p>', { status: 400 });
  const kind = inAppKind(request.headers.get('User-Agent'));
  if (kind && url.searchParams.get('force') !== '1') return openInBrowser(kind, cfg, ret);
  const state = randomToken();
  const nonce = randomToken();
  const flow = `${state}.${nonce}.${b64url(new TextEncoder().encode(ret))}`;
  return redirect(authUrl({ clientId: env.GOOGLE_CLIENT_ID, redirectUri: env.REDIRECT_URI, state, nonce }),
    { cookies: [flowCookie(flow)] });
}

// "Open in your browser": the link is in a read-only box (visible and selectable with script blocked); Copy link
// copies it where the clipboard works and otherwise selects it (src/ui.js). A guess ('guess' from inAppKind) may be
// Safari or a home-screen app after all, so "Continue here anyway" comes first and costs one tap.
function openInBrowser(kind, cfg, ret) {
  const link = `${cfg.self}/signin?return=${encodeURIComponent(ret)}`;
  const anyway = `/signin?force=1&return=${encodeURIComponent(ret)}`;
  const lead = kind === 'guess'
    ? `<p>This looks like an app's built-in browser, where Google does not allow sign-in.</p>
      <p class="small">Is this Safari, or an app on your home screen? Then sign in here:</p>
      <p><a class="id-tap" href="${esc(anyway)}">Continue here anyway</a></p>`
    : '<p>Google does not allow sign-in inside this app\'s built-in browser.</p>';
  return page('Open in your browser', `${lead}
      <p>Open this page in Chrome or Safari: tap the menu and choose "Open in browser", or copy the link.</p>
      <label class="app-field"><span class="app-field-label">Link to this page</span>
        <input class="app-input" type="text" id="link" readonly data-select value="${esc(link)}"></label>
      <p><button type="button" class="app-btn app-btn--primary" id="copy" data-copy-from="link" hidden data-needs-script>Copy link</button></p>
      ${kind === 'guess' ? '' : `<p class="small"><a href="${esc(anyway)}">Try here anyway</a></p>`}`);
}

// Back to the sign-in page with a short reason code and, when the flow cookie had one, the page to return to
// (checked again by safeReturn). The detail goes to the Worker log only.
function stopped(cfg, code, ret, detail) {
  if (detail) console.log('ntf-id sign-in stopped', code, String(detail).slice(0, 80));
  const back = ret && ret !== cfg.home ? `&return=${encodeURIComponent(ret)}` : '';
  return redirect(`${cfg.home}?e=${code}${back}`, { cookies: [CLEAR_FLOW] });
}

async function callback(request, env, url, cfg) {
  const cookies = parseCookies(request.headers.get('Cookie'));
  const [state, nonce, retEnc] = String(cookies[FLOW_COOKIE] || '').split('.');
  const ret = safeReturn(textDecode(retEnc || ''), cfg.domain) || cfg.home;
  const gErr = url.searchParams.get('error');
  if (gErr) return stopped(cfg, gErr === 'access_denied' ? 'cancelled' : 'google', ret, gErr);
  if (!state || !nonce || url.searchParams.get('state') !== state) return stopped(cfg, 'state', ret);
  const code = url.searchParams.get('code');
  if (!code) return stopped(cfg, 'google', ret, 'no code');

  const swapped = await swapCode({
    code, clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET, redirectUri: env.REDIRECT_URI,
  });
  if (swapped.error) return stopped(cfg, 'google', ret, swapped.error);
  const checked = await verifyIdToken(swapped.idToken, { clientId: env.GOOGLE_CLIENT_ID, nonce });
  if (checked.error) return stopped(cfg, 'google', ret, checked.error);
  const { sub, email, name } = checked.claims;

  let token;
  try {
    const found = await memberForSignIn(env.DB, { sub, email, name });
    if (found.error) return stopped(cfg, Object.hasOwn(STOPPED, found.error) ? found.error : 'raced', ret);
    const old = cookies[SESSION_COOKIE];
    if (old) await deleteSession(env.DB, old);
    token = await createSession(env.DB, found.member.id);
    await audit(env.DB, { actor: found.member.id, action: 'signin', target: found.member.id });
  } catch (e) {
    // The database is down or failed mid-way: back to the sign-in page with Try again, never a bare error page.
    return stopped(cfg, 'raced', ret, (e && e.message) || e);
  }
  return redirect(ret, { cookies: [CLEAR_FLOW, sessionCookie(token, cfg.domain, SESSION_TTL_MS / 1000)] });
}

// The way back from a switch: a "Use another Google account" link sends people here with a return address that is
// this service's own /signin, so the page words it as one step: sign out, then Google's account chooser.
function isSwitch(ret, cfg) {
  try {
    const u = new URL(ret);
    return u.origin === cfg.self && u.pathname === '/signin';
  } catch {
    return false;
  }
}

const FIREBASE_APPS_NOTE = `<p class="small">Baby MO and Journal club: if you are in them through anantf.com, they sign you
    out too, the next time you open them. If you signed in there with the app's own Google button (or an MO login),
    use Sign out inside the app.</p>`;

function signoutPage(request, env, url, cfg) {
  const ret = safeReturn(url.searchParams.get('return') || '', cfg.domain) || cfg.home;
  const sw = isSwitch(ret, cfg);
  // Cancel goes back to the page the person came from: for a switch, the return address inside the /signin address
  // (checked by the same rule), never the /signin itself, which would open Google's account chooser.
  const back = sw ? safeReturn(new URL(ret).searchParams.get('return') || '', cfg.domain) || cfg.home : ret;
  const lead = sw
    ? `<p>To use another Google account, this signs you out of anantf.com first, then opens the Google account chooser
    so you can pick the other account.</p>`
    : `<p>This signs you out of the anantf.com members' pages (guides, SAQ marker, People) on this device.</p>`;
  return page(sw ? 'Use another Google account' : 'Sign out', `${lead}
    ${FIREBASE_APPS_NOTE}
    <form method="post" action="/signout">
    <input type="hidden" name="return" value="${esc(ret)}">
    <button type="submit" class="app-btn app-btn--primary">${sw ? 'Sign out and choose an account' : 'Sign out of anantf.com'}</button></form>
    <p><a class="id-tap" href="${esc(back)}">Cancel</a></p>`);
}

// Sign out: this session, or with all=1 every session of this member (a lost phone, a ward computer).
async function signout(request, env, url, cfg) {
  let ret = null;
  let all = false;
  const type = request.headers.get('Content-Type') || '';
  if (type.startsWith('application/x-www-form-urlencoded')) {
    const form = await request.formData().catch(() => null);
    ret = safeReturn(form && form.get('return') || '', cfg.domain);
    all = !!form && form.get('all') === '1';
  }
  const token = parseCookies(request.headers.get('Cookie'))[SESSION_COOKIE];
  // The cookie on this device is cleared even when the database cannot be reached. The server-side session then stays
  // valid until it runs out (and is renewed while someone uses it), though nothing on this device carries it any more;
  // for "every device" the page then says only this device was signed out.
  let reached = false;
  try {
    const member = await deleteSession(env.DB, token);
    if (member) {
      let detail = null;
      if (all) {
        const res = await env.DB.prepare('DELETE FROM sessions WHERE member = ?').bind(member).run();
        detail = `everywhere; sessions ${1 + (res.meta ? res.meta.changes : 0)}`;
      }
      await audit(env.DB, { actor: member, action: 'signout', target: member, detail });
    }
    reached = true;
  } catch (e) {
    console.error('ntf-id signout db', String((e && e.message) || e));
  }
  const to = all && !reached ? `${cfg.home}?out=device` : ret || `${cfg.home}?out=${all ? 'all' : '1'}`;
  return redirect(to, { status: 303, cookies: [clearSessionCookie(cfg.domain)] });
}

// --- People page: invites, levels, tags (rules in people.js) ------------------------------

async function people(request, env, url, cfg) {
  const { who, setCookie } = await sessionAndCookie(env, request);
  if (request.method === 'POST') return peoplePost(request, env, cfg, who);
  return peopleGet(env, cfg, who, url, setCookie);
}

// --- /me: for static pages that only want to show the name ---------------------------------

function corsHeaders(request, cfg) {
  const origin = request.headers.get('Origin');
  if (!origin || !cfg.meOrigins.includes(origin)) return null;
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Credentials': 'true',
    'Access-Control-Allow-Methods': 'GET',
    Vary: 'Origin',
  };
}

async function me(request, env, url, cfg) {
  const origin = request.headers.get('Origin');
  const cors = corsHeaders(request, cfg);
  if (origin && origin !== cfg.self && !cors) return json({ error: 'origin not allowed' }, { status: 403, headers: { Vary: 'Origin' } });
  const { who, setCookie } = await sessionAndCookie(env, request);
  const body = who ? { signedIn: true, name: who.name, level: who.level, rank: who.rank } : { signedIn: false };
  return json(body, { headers: { ...(cors || {}), Vary: 'Origin' }, cookies: setCookie ? [setCookie] : [] });
}

function mePreflight(request, env, url, cfg) {
  const cors = corsHeaders(request, cfg);
  if (!cors) return new Response(null, { status: 403, headers: { Vary: 'Origin' } });
  return new Response(null, { status: 204, headers: { ...cors, 'Access-Control-Max-Age': '600' } });
}

// --- test door: bot sessions for scripted live checks ----------------------------------------

async function sameSecret(a, b) {
  const [x, y] = await Promise.all([hashToken(String(a)), hashToken(String(b))]);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x.charCodeAt(i) ^ y.charCodeAt(i);
  return diff === 0;
}

async function testSession(request, env) {
  const secret = env.TEST_DOOR_SECRET;
  if (!secret || secret.length < 32) return page('Not found', '<p>Not found.</p>', { status: 404 });
  const auth = request.headers.get('Authorization') || '';
  if (!auth.startsWith('Bearer ') || !(await sameSecret(auth.slice(7), secret))) {
    return json({ error: 'refused' }, { status: 401 });
  }
  const body = await request.json().catch(() => ({}));
  const member = await botMember(env.DB, body && typeof body.bot === 'string' ? body.bot : '');
  if (!member) return json({ error: 'bot must be one of none, mopex, resident, senior, consultant, admin' }, { status: 400 });
  // Each check leaves a one-day session behind; the run-out ones (anyone's) are cleared here, 100 at a time.
  await clearExpiredSessions(env.DB);
  const token = await createSession(env.DB, member.id, { ttl: BOT_TTL_MS });
  await audit(env.DB, { actor: member.id, action: 'test-door', target: member.id });
  return json({ token, cookie: `${SESSION_COOKIE}=${token}`, member: member.id, expiresInS: BOT_TTL_MS / 1000 });
}
