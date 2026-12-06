// S1 sign-in test (throwaway; replaced by the real service in the next step).
// Proves: Google's server redirect flow (code, state, nonce) works for this client, and a cookie set for
// anantf.com by a response header reaches the other anantf.com subdomains. Stores nothing.

const GOOGLE_AUTH = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN = 'https://oauth2.googleapis.com/token';
const GOOGLE_JWKS = 'https://www.googleapis.com/oauth2/v3/certs';
const FLOW_COOKIE = '__Host-ntf_flow';
const TEST_COOKIE = '__Secure-ntf_sid';
const YEAR_ISH = 400 * 24 * 3600;

const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; " +
  "form-action 'self' https://accounts.google.com; frame-ancestors 'none'; base-uri 'none'";

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    try {
      if (url.pathname === '/') return home(request, url);
      if (url.pathname === '/signin') return signin(request, url, env);
      if (url.pathname === '/callback') return callback(request, url, env);
      if (url.pathname === '/signout') return signout(request);
      if (url.pathname === '/app.js') return asset(APP_JS, 'text/javascript');
      if (url.pathname === '/app.css') return asset(APP_CSS, 'text/css');
      return page('Not found', '<p>Not found.</p>', 404);
    } catch (e) {
      return page('Error', `<p>Something went wrong: ${esc(String(e && e.message || e))}</p>`, 500);
    }
  },
};

function cookies(request) {
  const out = {};
  for (const part of (request.headers.get('Cookie') || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}

function inApp(ua) {
  return /WhatsApp|Telegram|FBAN|FBAV|Instagram|Line\/|MicroMessenger|; wv\)/i.test(ua || '');
}

function home(request, url) {
  const c = cookies(request)[TEST_COOKIE];
  let status = '<p class="no">No test cookie in this browser.</p>';
  if (c && /^t1\.\d+\.[A-Za-z0-9_-]+$/.test(c)) {
    const set = new Date(Number(c.split('.')[1]) * 1000);
    const days = ((Date.now() - set.getTime()) / 86400000).toFixed(1);
    status = `<p class="ok">Test cookie present. Set ${esc(set.toISOString())} (${days} days ago).</p>`;
  }
  const err = url.searchParams.get('e');
  const ua = request.headers.get('User-Agent') || '';
  const body = `
    ${err ? `<p class="no">Sign-in stopped: ${esc(err)}</p>` : ''}
    ${status}
    <p>Embedded in-app browser detected: <b>${inApp(ua) ? 'yes' : 'no'}</b></p>
    <p><a class="btn" href="/signin">Sign in with Google (test)</a></p>
    <p><button type="button" id="copy" data-link="https://id.anantf.com/">Copy this link</button></p>
    <form method="post" action="/signout"><button type="submit">Remove test cookie</button></form>
    <p class="small">Test page for the anantf sign-in. Nothing about you is stored.</p>
    <p class="small">UA: ${esc(ua)}</p>`;
  return page('anantf sign-in test', body);
}

function rand(bytes = 32) {
  const a = crypto.getRandomValues(new Uint8Array(bytes));
  return b64url(a);
}

function b64url(bytes) {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function b64urlDecode(s) {
  s = s.replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4) s += '=';
  return Uint8Array.from(atob(s), (ch) => ch.charCodeAt(0));
}

function signin(request, url, env) {
  const ua = request.headers.get('User-Agent') || '';
  if (inApp(ua) && url.searchParams.get('force') !== '1') {
    return page('Open in your browser', `
      <p>Google does not allow sign-in inside this app's built-in browser.</p>
      <p>Open this page in Chrome or Safari: tap the menu and choose "Open in browser", or copy the link.</p>
      <p><button type="button" id="copy" data-link="https://id.anantf.com/">Copy link</button></p>
      <p class="small"><a href="/signin?force=1">Try here anyway (test)</a></p>`);
  }
  const state = rand();
  const nonce = rand();
  const params = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID,
    redirect_uri: env.REDIRECT_URI,
    response_type: 'code',
    scope: 'openid email profile',
    state,
    nonce,
    prompt: 'select_account',
  });
  return new Response(null, {
    status: 302,
    headers: {
      Location: `${GOOGLE_AUTH}?${params}`,
      'Set-Cookie': `${FLOW_COOKIE}=${state}.${nonce}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=600`,
      'Cache-Control': 'no-store',
    },
  });
}

function back(err) {
  return new Response(null, {
    status: 302,
    headers: {
      Location: `/?e=${encodeURIComponent(err)}`,
      'Set-Cookie': `${FLOW_COOKIE}=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0`,
      'Cache-Control': 'no-store',
    },
  });
}

async function callback(request, url, env) {
  const flow = cookies(request)[FLOW_COOKIE] || '';
  const [state, nonce] = flow.split('.');
  if (url.searchParams.get('error')) return back(`google said ${url.searchParams.get('error')}`);
  if (!state || url.searchParams.get('state') !== state) return back('state missing or wrong');
  const code = url.searchParams.get('code');
  if (!code) return back('no code');

  const tokenRes = await fetch(GOOGLE_TOKEN, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code,
      client_id: env.GOOGLE_CLIENT_ID,
      client_secret: env.GOOGLE_CLIENT_SECRET,
      redirect_uri: env.REDIRECT_URI,
      grant_type: 'authorization_code',
    }),
  });
  if (!tokenRes.ok) return back(`token swap ${tokenRes.status}`);
  const { id_token: idToken } = await tokenRes.json();
  if (!idToken) return back('no id token');

  const claims = await verifyIdToken(idToken, env.GOOGLE_CLIENT_ID, nonce);
  if (typeof claims === 'string') return back(claims);
  console.log('S1 sign-in ok', JSON.stringify({ hd: claims.hd || null, at: new Date().toISOString() }));

  const value = `t1.${Math.floor(Date.now() / 1000)}.${rand(16)}`;
  const h = new Headers({ Location: '/', 'Cache-Control': 'no-store' });
  h.append('Set-Cookie', `${FLOW_COOKIE}=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0`);
  h.append('Set-Cookie',
    `${TEST_COOKIE}=${value}; Domain=anantf.com; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${YEAR_ISH}`);
  return new Response(null, { status: 302, headers: h });
}

async function verifyIdToken(jwt, clientId, nonce) {
  const parts = jwt.split('.');
  if (parts.length !== 3) return 'token shape';
  const header = JSON.parse(new TextDecoder().decode(b64urlDecode(parts[0])));
  const claims = JSON.parse(new TextDecoder().decode(b64urlDecode(parts[1])));
  if (header.alg !== 'RS256') return 'token alg';
  const { keys } = await (await fetch(GOOGLE_JWKS)).json();
  const jwk = keys.find((k) => k.kid === header.kid);
  if (!jwk) return 'token key unknown';
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false,
    ['verify']);
  const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64urlDecode(parts[2]),
    new TextEncoder().encode(`${parts[0]}.${parts[1]}`));
  if (!ok) return 'token signature';
  if (claims.aud !== clientId) return 'token aud';
  if (claims.iss !== 'https://accounts.google.com' && claims.iss !== 'accounts.google.com') return 'token iss';
  if (!(claims.exp * 1000 > Date.now())) return 'token expired';
  if (!nonce || claims.nonce !== nonce) return 'token nonce';
  if (claims.email_verified !== true) return 'email not verified';
  return claims;
}

function signout(request) {
  if (request.method !== 'POST') return page('Not allowed', '<p>Use the button.</p>', 405);
  const site = request.headers.get('Sec-Fetch-Site');
  const origin = request.headers.get('Origin');
  if (site ? site !== 'same-origin' : origin !== 'https://id.anantf.com') {
    return page('Refused', '<p>Refused: not from this page.</p>', 403);
  }
  return new Response(null, {
    status: 303,
    headers: {
      Location: '/',
      'Set-Cookie': `${TEST_COOKIE}=; Domain=anantf.com; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0`,
      'Cache-Control': 'no-store',
    },
  });
}

function esc(s) {
  return String(s).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);
}

function page(title, body, status = 200) {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex">
<title>${esc(title)}</title><link rel="stylesheet" href="/app.css"><script src="/app.js" defer></script></head>
<body><main><h1>${esc(title)}</h1>${body}</main></body></html>`;
  return new Response(html, {
    status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': CSP,
      'Cache-Control': 'no-store',
      'X-Robots-Tag': 'noindex',
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

function asset(text, type) {
  return new Response(text, {
    headers: { 'Content-Type': `${type}; charset=utf-8`, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
  });
}

const APP_JS = `document.addEventListener('click', (e) => {
  const b = e.target.closest('#copy');
  if (!b) return;
  navigator.clipboard.writeText(b.dataset.link).then(() => { b.textContent = 'Copied'; },
    () => { b.textContent = b.dataset.link; });
});`;

const APP_CSS = `body{font:16px/1.5 system-ui,sans-serif;margin:0;color:#1a1a1a;background:#fff}
main{max-width:34rem;margin:0 auto;padding:1.25rem}
h1{font-size:1.4rem}.ok{color:#0a6b2f;font-weight:600}.no{color:#a11}
.btn,button{display:inline-block;padding:.7rem 1rem;border:1px solid #888;border-radius:8px;background:#f4f4f4;
color:inherit;text-decoration:none;font:inherit}.small{font-size:.85rem;color:#555;word-break:break-all}`;
