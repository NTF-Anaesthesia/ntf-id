// ntf-id: request handling and the session lookup behind the service binding.
// Kept free of `cloudflare:workers` so the tests run under plain Node; src/index.js wires it up.

import { authUrl, swapCode, verifyIdToken } from './google.js';
import {
  audit, b64url, botMember, BOT_TTL_MS, createSession, deleteSession, hashToken, lookupSession, memberForSignIn,
  randomToken, SESSION_TTL_MS,
} from './store.js';
import {
  asset, CLEAR_FLOW, clearSessionCookie, cookieHeaderOf, esc, FLOW_COOKIE, flowCookie, inAppBrowser, json, page,
  parseCookies, redirect, safeReturn, sameOrigin, SESSION_COOKIE, sessionCookie,
} from './http.js';
import { peopleGet, peoplePost } from './peoplePage.js';
import { APP_CSS, APP_JS } from './ui.js';

const LEVEL_NAMES = { none: 'Signed in, not yet added', resident: 'Resident', senior: 'Senior resident', consultant: 'Consultant' };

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

export async function handle(request, env) {
  const url = new URL(request.url);
  const route = ROUTES[url.pathname];
  if (!route) return page('Not found', '<p>Not found.</p>', { status: 404 });
  const fn = route[request.method];
  if (!fn) return page('Not allowed', '<p>Not allowed.</p>', { status: 405 });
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
  const err = url.searchParams.get('e');
  const notice = err ? `<p class="no">Sign-in stopped: ${esc(err)}</p>` : '';
  let body;
  if (who) {
    body = `${notice}<p class="ok">Signed in as <b>${esc(who.name || who.email)}</b> (${esc(who.email)}).</p>
      <p>Level: ${esc(LEVEL_NAMES[who.level] || who.level)}${who.admin ? ' · admin' : ''}</p>
      ${who.level === 'none' && !who.admin ? '<p>Ask a member to add your Google email to see the members-only pages.</p>' : ''}
      ${who.rank >= 1 || who.admin || who.tags.includes('babymo-faculty') ? '<p><a class="app-btn app-btn--secondary" href="/people">People: add a colleague</a></p>' : ''}
      <form method="post" action="/signout"><button type="submit" class="app-btn app-btn--outline">Sign out</button></form>`;
  } else {
    body = `${notice}<p>One sign-in for the anantf.com members' pages.</p>
      <p><a class="app-btn app-btn--primary" href="/signin">Sign in with Google</a></p>`;
  }
  body += `<p class="small">Signing in keeps your name and Google email so members' pages know you.
    <a href="https://anantf.com/privacy">Privacy</a></p>`;
  return page('anantf sign-in', body, { cookies: setCookie ? [setCookie] : [] });
}

function signin(request, env, url, cfg) {
  const raw = url.searchParams.get('return');
  const ret = raw ? safeReturn(raw, cfg.domain) : cfg.home;
  if (!ret) return page('Refused', '<p>That return address is not an anantf.com page.</p>', { status: 400 });
  if (inAppBrowser(request.headers.get('User-Agent')) && url.searchParams.get('force') !== '1') {
    const link = `${cfg.self}/signin?return=${encodeURIComponent(ret)}`;
    return page('Open in your browser', `
      <p>Google does not allow sign-in inside this app's built-in browser.</p>
      <p>Open this page in Chrome or Safari: tap the menu and choose "Open in browser", or copy the link.</p>
      <p><button type="button" class="app-btn app-btn--primary" id="copy" data-link="${esc(link)}">Copy link</button></p>
      <p class="small"><a href="/signin?force=1&amp;return=${esc(encodeURIComponent(ret))}">Try here anyway</a></p>`);
  }
  const state = randomToken();
  const nonce = randomToken();
  const flow = `${state}.${nonce}.${b64url(new TextEncoder().encode(ret))}`;
  return redirect(authUrl({ clientId: env.GOOGLE_CLIENT_ID, redirectUri: env.REDIRECT_URI, state, nonce }),
    { cookies: [flowCookie(flow)] });
}

function stopped(cfg, why) {
  return redirect(`${cfg.home}?e=${encodeURIComponent(why)}`, { cookies: [CLEAR_FLOW] });
}

async function callback(request, env, url, cfg) {
  const cookies = parseCookies(request.headers.get('Cookie'));
  const [state, nonce, retEnc] = String(cookies[FLOW_COOKIE] || '').split('.');
  if (url.searchParams.get('error')) return stopped(cfg, `Google said ${url.searchParams.get('error').slice(0, 60)}`);
  if (!state || !nonce || url.searchParams.get('state') !== state) return stopped(cfg, 'state missing or wrong');
  const ret = safeReturn(textDecode(retEnc || ''), cfg.domain) || cfg.home;
  const code = url.searchParams.get('code');
  if (!code) return stopped(cfg, 'no code');

  const swapped = await swapCode({
    code, clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET, redirectUri: env.REDIRECT_URI,
  });
  if (swapped.error) return stopped(cfg, swapped.error);
  const checked = await verifyIdToken(swapped.idToken, { clientId: env.GOOGLE_CLIENT_ID, nonce });
  if (checked.error) return stopped(cfg, checked.error);
  const { sub, email, name } = checked.claims;

  const found = await memberForSignIn(env.DB, { sub, email, name });
  if (found.error) return stopped(cfg, found.error);
  const old = cookies[SESSION_COOKIE];
  if (old) await deleteSession(env.DB, old);
  const token = await createSession(env.DB, found.member.id);
  await audit(env.DB, { actor: found.member.id, action: 'signin', target: found.member.id });
  return redirect(ret, { cookies: [CLEAR_FLOW, sessionCookie(token, cfg.domain, SESSION_TTL_MS / 1000)] });
}

function signoutPage(request, env, url, cfg) {
  const ret = safeReturn(url.searchParams.get('return') || '', cfg.domain) || cfg.home;
  return page('Sign out', `<form method="post" action="/signout">
    <input type="hidden" name="return" value="${esc(ret)}">
    <button type="submit" class="app-btn app-btn--primary">Sign out of anantf.com</button></form>`);
}

async function signout(request, env, url, cfg) {
  let ret = cfg.home;
  const type = request.headers.get('Content-Type') || '';
  if (type.startsWith('application/x-www-form-urlencoded')) {
    const form = await request.formData().catch(() => null);
    ret = safeReturn(form && form.get('return') || '', cfg.domain) || cfg.home;
  }
  const token = parseCookies(request.headers.get('Cookie'))[SESSION_COOKIE];
  const member = await deleteSession(env.DB, token);
  if (member) await audit(env.DB, { actor: member, action: 'signout', target: member });
  return redirect(ret, { status: 303, cookies: [clearSessionCookie(cfg.domain)] });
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
  if (!member) return json({ error: 'bot must be one of none, resident, senior, consultant, admin' }, { status: 400 });
  const token = await createSession(env.DB, member.id, { ttl: BOT_TTL_MS });
  await audit(env.DB, { actor: member.id, action: 'test-door', target: member.id });
  return json({ token, cookie: `${SESSION_COOKIE}=${token}`, member: member.id, expiresInS: BOT_TTL_MS / 1000 });
}
