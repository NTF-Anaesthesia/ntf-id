// Small HTTP helpers: cookies, same-origin check, safe return addresses, pages.

export const SESSION_COOKIE = '__Secure-ntf_sid';
export const FLOW_COOKIE = '__Host-ntf_flow';
export const FLOW_TTL_S = 600;

// The NTF design kit (stylesheet and its fonts) is the only thing loaded from elsewhere; no outside script, ever.
export const KIT = 'https://design.anantf.com/v1/app.css';
export const CSP = "default-src 'none'; script-src 'self'; style-src 'self' https://design.anantf.com; " +
  "font-src https://design.anantf.com; img-src 'self' https://design.anantf.com; connect-src 'self'; " +
  "form-action 'self' https://anantf.com https://*.anantf.com; frame-ancestors 'none'; base-uri 'none'";

export function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) {
      const k = part.slice(0, i).trim();
      if (!(k in out)) out[k] = part.slice(i + 1).trim();
    }
  }
  return out;
}

export function cookieHeaderOf(input) {
  if (!input) return '';
  if (typeof input === 'string') return input;
  if (input.headers && typeof input.headers.get === 'function') return input.headers.get('Cookie') || '';
  return '';
}

export function sessionCookie(token, domain, maxAgeS) {
  return `${SESSION_COOKIE}=${token}; Domain=${domain}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${maxAgeS}`;
}

export function clearSessionCookie(domain) {
  return `${SESSION_COOKIE}=; Domain=${domain}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0`;
}

export function flowCookie(value) {
  return `${FLOW_COOKIE}=${value}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${FLOW_TTL_S}`;
}

export const CLEAR_FLOW = `${FLOW_COOKIE}=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0`;

// A changing request must come from a page on this same origin. Browsers send Sec-Fetch-Site;
// where one does not, the Origin header must match exactly. Neither present: refused.
export function sameOrigin(request, selfOrigin) {
  const site = request.headers.get('Sec-Fetch-Site');
  if (site) return site === 'same-origin';
  return request.headers.get('Origin') === selfOrigin;
}

// Only https addresses on the root domain or one of its subdomains, default port, no user info.
export function safeReturn(value, rootDomain) {
  if (typeof value !== 'string' || !value) return null;
  let u;
  try {
    u = new URL(value);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' || u.username || u.password || u.port) return null;
  const host = u.hostname;
  if (host !== rootDomain && !host.endsWith(`.${rootDomain}`)) return null;
  return u.href;
}

// Google refuses its sign-in inside an app's built-in web view (error disallowed_useragent), so those get the
// "Open in your browser" page first. Two kinds of match:
// - 'named': the app says who it is (WhatsApp, Telegram, Facebook and Messenger, Instagram, Line, WeChat, LinkedIn,
//   Outlook's older web view, Teams on iPhone or iPad, TikTok) or it is an Android web view ("; wv)").
//   WAiOS/ is WhatsApp's iPhone in-app browser, MetaIAB Facebook's newer one; both also keep Safari/ in the string.
// - 'guess': an iPhone, iPad or iPod string with AppleWebKit but no Safari/ token. Safari, every other browser on iOS
//   (Chrome, Firefox, Edge, Brave, DuckDuckGo, Opera, the Google app), SFSafariViewController and
//   ASWebAuthenticationSession all send Safari/; a bare WKWebView inside an app does not. It is a guess, so the page
//   offers "Continue here anyway" up front. iPadOS in desktop mode says Macintosh and is never matched.
//   Real browsers that name themselves are never a guess, even without Safari/ (Firefox Focus sends
//   "FxiOS/125 Mobile/15E148 Version/15.0"; old Ecosia "(Ecosia ios@3.0.1.533)").
const NAMED_IN_APP = /WhatsApp|WAiOS\/|Telegram|FBAN|FBAV|MetaIAB|Instagram|Line\/|MicroMessenger|LinkedInApp|Outlook-iOS|BytedanceWebview|musical_ly|\btrill_|; wv\)/i;
const IOS_DEVICE = /\((?:iPhone|iPad|iPod(?: touch)?)[;)]/;
const IOS_BROWSER = /\b(?:FxiOS|CriOS|EdgiOS|OPiOS|YaBrowser)\/|Ecosia/;
export function inAppKind(ua) {
  const s = String(ua || '');
  if (NAMED_IN_APP.test(s)) return 'named';
  if (!IOS_DEVICE.test(s)) return null;
  if (/\bTeams\//.test(s)) return 'named';
  if (IOS_BROWSER.test(s)) return null;
  if (/AppleWebKit\//.test(s) && !/Safari\//.test(s)) return 'guess';
  return null;
}


export function esc(s) {
  return String(s).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);
}

const BASE_HEADERS = {
  // no-transform also stops the zone's automatic Web Analytics beacon being injected into these pages.
  'Cache-Control': 'no-store, no-transform',
  'X-Robots-Tag': 'noindex',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
};

export function page(title, body, { status = 200, cookies = [], wide = false } = {}) {
  const html = `<!doctype html><html class="app" lang="en-GB" data-theme="light"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"><meta name="color-scheme" content="light">
<meta name="robots" content="noindex"><link rel="icon" href="https://design.anantf.com/v1/monogram.svg" type="image/svg+xml"><title>${esc(title)}</title>
<link rel="stylesheet" href="${KIT}"><link rel="stylesheet" href="/app.css"><script src="/app.js" defer></script></head>
<body class="app-body"><main class="app-main${wide ? ' id-wide' : ''}" id="main"><h1 class="app-large-title">${esc(title)}</h1>${body}</main></body></html>`;
  const h = new Headers({ ...BASE_HEADERS, 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': CSP });
  for (const c of cookies) h.append('Set-Cookie', c);
  return new Response(html, { status, headers: h });
}

export function redirect(location, { status = 302, cookies = [] } = {}) {
  const h = new Headers({ ...BASE_HEADERS, Location: location });
  for (const c of cookies) h.append('Set-Cookie', c);
  return new Response(null, { status, headers: h });
}

export function json(data, { status = 200, headers = {}, cookies = [] } = {}) {
  const h = new Headers({ ...BASE_HEADERS, 'Content-Type': 'application/json', ...headers });
  for (const c of cookies) h.append('Set-Cookie', c);
  return new Response(JSON.stringify(data), { status, headers: h });
}

export function asset(text, type) {
  return new Response(text, {
    headers: {
      'Content-Type': `${type}; charset=utf-8`,
      'Cache-Control': 'public, max-age=300',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}
