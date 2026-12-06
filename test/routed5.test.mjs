// Items routed from the guides review, round 5: people waiting to be added, the shared-computer line, the Copy link
// button, and iPhone in-app browsers. Made-up people at example.com only.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { handle } from '../src/app.js';
import { CSP, inAppKind } from '../src/http.js';
import { APP_JS } from '../src/ui.js';
import { createSession } from '../src/store.js';
import { testEnv } from './helpers.mjs';

const ID = 'https://id.anantf.com';
let env;
let db;
beforeEach(() => { env = testEnv(); db = env.DB; });

const get = (path, { cookie, headers = {} } = {}) => handle(new Request(`${ID}${path}`, {
  headers: { ...(cookie ? { Cookie: cookie } : {}), ...headers }, redirect: 'manual',
}), env);

// A live row; with a session cookie when `session` is set. `signedIn` gives a Google sub (they signed in once).
async function person(email, level, { admin = false, bot = false, created = 1, invitedAt = null, invitedBy = null,
  removed = null, signedIn = true, session = false, name = null } = {}) {
  db.raw.prepare(`INSERT INTO members (email, sub, name, level, admin, bot, created, invited_at, invited_by, removed)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(email, signedIn ? `sub-${email}` : null, name, level, admin ? 1 : 0, bot ? 1 : 0, created, invitedAt, invitedBy, removed);
  const id = db.raw.prepare('SELECT id FROM members WHERE email = ? ORDER BY id DESC').get(email).id;
  const cookie = session ? `__Secure-ntf_sid=${await createSession(db, id)}` : null;
  return { id, cookie };
}
const signedInAt = (id, at) => db.raw.prepare("INSERT INTO audit (actor, action, target, at) VALUES (?, 'signin', ?, ?)").run(id, id, at);

// The text of one section, from its header to the end of that section.
function section(html, header) {
  const i = html.indexOf(`<h2 class="app-section-header">${header}`);
  if (i < 0) return null;
  return html.slice(i, html.indexOf('</section>', i));
}

// --- 1. Signed in, not yet added ------------------------------------------------------------

test('admins see "Signed in, not yet added (N)" above Everyone: only self sign-ins, newest first', async () => {
  const owner = await person('owner@example.com', 'consultant', { admin: true, session: true });
  const early = await person('early.lim@example.com', 'none', { created: 1000 });
  const late = await person('late.ng@example.com', 'none', { created: 2000 });
  const back = await person('back.again@example.com', 'none', { created: 500 }); // signed in again most recently
  signedInAt(back.id, 3000);
  await person('invited.raised@example.com', 'none', { created: 100, invitedAt: 200, invitedBy: owner.id }); // set back to none by an admin
  await person('never.signed@example.com', 'none', { signedIn: false, created: 50 });
  await person('gone.wong@example.com', 'none', { removed: 9, created: 2500 });
  await person('bot-none@example.com', 'none', { bot: true, created: 2600 });
  await person('other.admin@example.com', 'none', { admin: true, created: 2700 });
  await person('resident.ho@example.com', 'resident', { created: 2800 });
  const tagged = await person('tagged.koh@example.com', 'none', { created: 2900 }); // given a tag: already added
  db.raw.prepare("INSERT INTO grants (member, tag, by, at) VALUES (?, 'journalclub', ?, 1)").run(tagged.id, owner.id);

  const html = await (await get('/people', { cookie: owner.cookie })).text();
  const waiting = section(html, 'Signed in, not yet added');
  assert.ok(waiting, 'section shown');
  assert.match(waiting, /Signed in, not yet added \(3\)/);
  const order = ['back.again', 'late.ng', 'early.lim'].map((e) => waiting.indexOf(`${e}@example.com`));
  assert.ok(order.every((i) => i > 0), 'all three listed');
  assert.deepEqual([...order].sort((a, b) => a - b), order, 'newest sign-in first');
  for (const left of ['invited.raised', 'never.signed', 'gone.wong', 'bot-none', 'other.admin', 'resident.ho', 'tagged.koh', 'owner']) {
    assert.ok(!waiting.includes(`${left}@example.com`), `${left} left out`);
  }
  assert.ok(html.indexOf('Signed in, not yet added (') < html.indexOf('Everyone ('), 'above Everyone');
  // Same row, same buttons as in Everyone; and they are still in Everyone.
  const everyone = section(html, 'Everyone');
  for (const m of [early, late, back]) assert.ok(everyone.includes(`name="id" value="${m.id}"`), 'still in Everyone');
  const buttons = (s, id) => [...s.matchAll(new RegExp(`name="do" value="([a-z-]+)">(?:<input type="hidden" name="[a-z]+" value="[^"]*">)*<input type="hidden" name="id" value="${id}"`, 'g'))].map((x) => x[1]).sort();
  for (const m of [early, late, back]) {
    assert.deepEqual(buttons(waiting, m.id), buttons(everyone, m.id));
    assert.ok(buttons(waiting, m.id).includes('level') && buttons(waiting, m.id).includes('remove'));
  }
});

test('no one waiting: the section is not shown', async () => {
  const owner = await person('owner@example.com', 'consultant', { admin: true, session: true });
  await person('cons.tay@example.com', 'consultant');
  const html = await (await get('/people', { cookie: owner.cookie })).text();
  assert.equal(section(html, 'Signed in, not yet added'), null);
  assert.match(html, /Everyone \(2\)/);
});

test('who sees it does not change: members who are not admins and level-none viewers see no such section', async () => {
  await person('owner@example.com', 'consultant', { admin: true });
  await person('waiting.koh@example.com', 'none', { created: 10 });
  const cons = await person('cons.tay@example.com', 'consultant', { session: true });
  const res = await person('res.lee@example.com', 'resident', { session: true });
  const none = await person('new.chan@example.com', 'none', { session: true, created: 20 });
  for (const v of [cons, res, none]) {
    const html = await (await get('/people', { cookie: v.cookie })).text();
    assert.equal(section(html, 'Signed in, not yet added'), null);
    assert.ok(!html.includes('waiting.koh@example.com'));
  }
});

test('the admin test bot sees only test-address people there, never a bot, as in Everyone', async () => {
  const adminBot = await person('bot-admin@example.com', 'consultant', { admin: true, bot: true, session: true });
  await person('bot-none@example.com', 'none', { bot: true });
  await person('test.waiting@example.com', 'none', { created: 5 });
  await person('real.person@hospital.test', 'none', { created: 6 });
  const html = await (await get('/people', { cookie: adminBot.cookie })).text();
  const waiting = section(html, 'Signed in, not yet added');
  assert.match(waiting, /\(1\)/);
  assert.ok(waiting.includes('test.waiting@example.com'));
  assert.ok(!html.includes('real.person@hospital.test'));
});

// --- 2. Shared computers ---------------------------------------------------------------------

const SHARED = 'On a shared computer, tap Sign out when you finish: you stay signed in on this device until you tap Sign out. Sign out of Google too if you used your own Google account.';

test('the signed-out sign-in page says what to do on a shared computer, next to the button, with no number of days', async () => {
  const html = await (await get('/')).text();
  assert.ok(html.includes(SHARED));
  assert.ok(html.indexOf('Sign in with Google') < html.indexOf(SHARED));
  assert.ok(!/\bdays?\b|\byear\b/i.test(html));
  const stopped = await (await get('/?e=cancelled')).text();
  assert.ok(stopped.includes(SHARED), 'also beside Try again');
});

// --- 3. Copy link ----------------------------------------------------------------------------

const WHATSAPP_IOS = 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0.1 Mobile/15E148 Safari/604.1 [WAiOS/2.25.31]';

test('"Open in your browser" holds the address in a read-only box; the Copy button starts hidden; CSP unchanged', async () => {
  const r = await get(`/signin?return=${encodeURIComponent('https://guides.anantf.com/ac')}`, { headers: { 'User-Agent': WHATSAPP_IOS } });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('Content-Security-Policy'), CSP);
  const html = await r.text();
  const link = `${ID}/signin?return=${encodeURIComponent('https://guides.anantf.com/ac')}`;
  const input = html.match(/<input[^>]*id="link"[^>]*>/)[0];
  assert.match(input, /readonly/);
  assert.match(input, /data-select/);
  assert.ok(input.includes(`value="${link}"`), 'the address is there as text, script or not');
  assert.match(html, /<button[^>]*data-copy-from="link"[^>]*hidden[^>]*>Copy link<\/button>/);
  assert.ok(!/<script>/.test(html), 'no inline script');
});

// Runs the served script against a small stand-in for the page: the address box and the Copy button.
function page(navigator) {
  const listeners = {};
  const box = {
    value: 'https://id.anantf.com/signin?return=x', selected: 0,
    focus() {}, select() { this.selected++; }, setSelectionRange() {},
    matches: (q) => q === '[data-select]', closest: (q) => (q === '[data-select]' ? box : null),
  };
  const button = {
    dataset: { copyFrom: 'link' }, textContent: 'Copy link', hidden: true,
    matches: () => false, closest: (q) => (q.includes('[data-copy-from]') ? button : null),
  };
  const document = {
    addEventListener: (type, fn) => { listeners[type] = fn; },
    getElementById: (id) => (id === 'link' ? box : null),
    querySelectorAll: (q) => (q === '[data-needs-script]' ? [button] : []),
  };
  new Function('document', 'navigator', 'setTimeout', APP_JS)(document, navigator, () => {});
  return { box, button, tap: async (el) => { listeners.click({ target: el }); await new Promise((r) => setImmediate(r)); } };
}

test('Copy link copies where the clipboard works', async () => {
  const copied = [];
  const p = page({ clipboard: { writeText: async (t) => { copied.push(t); } } });
  assert.equal(p.button.hidden, false, 'shown once script runs');
  await p.tap(p.button);
  assert.deepEqual(copied, [p.box.value]);
  assert.equal(p.button.textContent, 'Copied');
});

for (const [what, navigator] of [
  ['no clipboard at all', {}],
  ['a clipboard without writeText', { clipboard: {} }],
  ['a clipboard that refuses', { clipboard: { writeText: () => Promise.reject(new Error('NotAllowedError')) } }],
  ['a clipboard that throws', { clipboard: { writeText: () => { throw new Error('denied'); } } }],
  ['reading the clipboard throws', Object.defineProperty({}, 'clipboard', { get() { throw new Error('blocked'); } })],
]) {
  test(`Copy link with ${what}: selects the address and says "Press and hold to copy"`, async () => {
    const p = page(navigator);
    await p.tap(p.button);
    assert.ok(p.box.selected > 0, 'address selected');
    assert.equal(p.button.textContent, 'Press and hold to copy');
  });
}

test('tapping the address box selects it', async () => {
  const p = page({});
  await p.tap(p.box);
  assert.ok(p.box.selected > 0);
  assert.equal(p.button.textContent, 'Copy link');
});

// --- 4. In-app browsers on iPhone ------------------------------------------------------------
// Every string below is copied from a published source (none made up):
//  DA  = DeviceAtlas, "2025 list of mobile browser User-Agent strings", https://deviceatlas.com/blog/2025-list-mobile-browser-user-agent-strings
//  NL  = Niels Leenheer, "The User-Agent string of Safari on iOS 26 and macOS 26", https://nielsleenheer.com/articles/2025/the-user-agent-string-of-safari-on-ios-26-and-macos-26/
//  IS  = inapp-spy test strings, https://github.com/shalanah/inapp-spy/blob/main/src/tests/mobile.ts and tablet.ts
//        (its "{useragents: " prefix inside some strings is copied as it stands there)
//  AI  = "iOS Safari vs In-App Browser Detection for Add to Home Screen", https://andy.isd-group.com/inapp.php
//  MS  = Microsoft message MC219072 (Outlook for iOS web view user agent), https://app.cloudscout.one/2020/2020-cw-35-microsoft-365-message-center-changes/
// Expected: null = straight to Google; 'named' = the app names itself; 'guess' = iOS web view without Safari/.
const UA = [
  // Safari on iPhone and iPad (also what SFSafariViewController and ASWebAuthenticationSession send: they run in Safari)
  ['Safari 18.7 (DA)', null, 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.7.5 Mobile/15E148 Safari/604.1'],
  ['Safari 26, frozen 18_7 (DA)', null, 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.6.1 Mobile/15E148 Safari/604.1'],
  ['Safari 26, frozen 18_6 (NL)', null, 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1'],
  ['Safari 18.1 (IS)', null, 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1'],
  ['Safari 26.4 (IS)', null, 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.4 Mobile/15E148 Safari/604.1'],
  ['Safari 10 (IS)', null, 'Mozilla/5.0 (iPhone; CPU iPhone OS 10_2_1 like Mac OS X) AppleWebKit/602.4.6 (KHTML, like Gecko) Version/10.0 Mobile/14D27 Safari/602.1'],
  ['Safari on iPad (IS)', null, 'Mozilla/5.0 (iPad; CPU OS 10_3_1 like Mac OS X) AppleWebKit/603.1.30 (KHTML, like Gecko) Version/10.0 Mobile/14E304 Safari/602.1'],
  ['iPadOS 26 Safari, desktop mode (NL)', null, 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15'],
  ['iPadOS Safari, desktop mode (IS)', null, 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15'],
  // A home-screen web app in standalone mode: the same string as Safari, told apart only by navigator.standalone (AI)
  ['home-screen web app (AI)', null, 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_6_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.6 Mobile/15E148 Safari/604.1'],
  // Other browsers on iOS
  ['Chrome (DA)', null, 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_6_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/153.0.8010.24 Mobile/15E148 Safari/604.1'],
  ['Chrome 58 (IS)', null, 'Mozilla/5.0 (iPhone; CPU iPhone OS 10_2_1 like Mac OS X) AppleWebKit/602.1.50 (KHTML, like Gecko) CriOS/58.0.3029.113 Mobile/14D27 Safari/602.1'],
  ['Chrome on iPad (IS)', null, 'Mozilla/5.0 (iPad; CPU OS 10_3_1 like Mac OS X) AppleWebKit/602.1.50 (KHTML, like Gecko) CriOS/58.0.3029.83 Mobile/14E304 Safari/602.1'],
  ['Firefox (DA)', null, 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/155.0 Mobile/15E148 Safari/604.1'],
  ['Firefox 130 (IS)', null, 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/130.1  Mobile/15E148 Safari/605.1.15'],
  ['Edge (DA)', null, 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_6_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) EdgiOS/153.0.4234.32 Version/26.0 Mobile/15E148 Safari/604.1'],
  ['Edge 128 (IS)', null, 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) EdgiOS/128.0.2739.82 Version/18.0 Mobile/15E148 Safari/604.1'],
  ['Brave (DA)', null, 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.6 Mobile/15E148 Safari/604.1 Brave'],
  ['DuckDuckGo (DA)', null, 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.6 Mobile/15E148 Safari/604.1 Ddg/26.6'],
  ['Opera (DA)', null, 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.6 Mobile/15E148 Safari/604.1 OPT/6.7.2'],
  ['Opera 5 (IS)', null, 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1 OPT/5.0.7'],
  ['Google app (IS)', null, 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) GSA/334.0.674067880 Mobile/15E148 Safari/604.1'],
  ['Yandex (DA)', null, 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_6_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 YaBrowser/26.8.4.594.10 SA/3 Mobile/15E148 Safari/604.1'],
  ['Yandex 24 (IS)', null, 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 YaBrowser/24.7.7.799.10 SA/3 Mobile/15E148 Safari/604.1'],
  ['Ecosia (DA)', null, 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_6_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.6.1 Mobile/15E148 Safari/604.1 (Ecosia ios@12.5.0.3262)'],
  ['Aloha (DA)', null, 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_6_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Version/26.6.1 Safari/605.1.15 AlohaBrowser/8.9.0'],
  // Real browsers with no Safari/ token (AI Appendix 2; UP = ua-parser-js test/data/ua/browser/ecosia.json,
  // https://github.com/faisalman/ua-parser-js)
  ['Firefox Focus (AI)', null, 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_6_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/125 Mobile/15E148 Version/15.0'],
  ['Ecosia 3, old (UP)', null, 'Mozilla/5.0 (iPhone; CPU iPhone OS 10_3_3 like Mac OS X) AppleWebKit/603.3.8 (KHTML, like Gecko) Mobile/14G60 (Ecosia ios@3.0.1.533)'],
  // iPod touch (UM = https://www.useragents.me/); its web view string is Safari's minus Version/ and Safari/
  ['iPod touch Safari (UM)', null, 'Mozilla/5.0 (iPod touch; CPU iPhone 18_7_12 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.0 Mobile/15E148 Safari/604.1'],
  ['iPod touch web view (from UM)', 'guess', 'Mozilla/5.0 (iPod touch; CPU iPhone 18_7_12 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148'],
  // In-app browsers that send a Safari-like string with no name: not caught by the string (known misses)
  ['Telegram, Safari string (IS)', null, 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/22B5045g Safari/604.1'],
  ['Snapchat (IS)', null, 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_3_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.3.1 Mobile/15E148 Snapchat/12.72.0.39 (like Safari/8617.2.4.10.8, panda)'],
  // Android and desktop browsers
  ['Android Chrome (DA)', null, 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.0.0 Mobile Safari/537.36'],
  ['Android Chrome 58 (IS)', null, 'Mozilla/5.0 (Linux; Android 6.0.1; D6653 Build/23.5.A.0.575) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/58.0.3029.83 Mobile Safari/537.36'],
  ['Android Firefox (DA)', null, 'Mozilla/5.0 (Android 16; Mobile; rv:155.0) Gecko/155.0 Firefox/155.0'],
  // Named apps
  ['WhatsApp on iPhone (IS)', 'named', WHATSAPP_IOS],
  ['Facebook (DA)', 'named', 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_6_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/23G83 Safari/604.1 [FBAN/FBIOS;FBAV/577.1.0.69.74;FBBV/1058113930;FBDV/iPhone18,2;FBMD/iPhone;FBSN/iOS;FBSV/26.6.1;FBSS/3;FBID/phone;FBLC/en_US;FBOP/5;FBRV/1062855898;IABMV/1]'],
  ['Facebook, MetaIAB (IS)', 'named', 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/22G100 Safari/604.1 MetaIAB Facebook'],
  ['Facebook 488 (IS)', 'named', 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/22B83 [FBAN/FBIOS;FBAV/488.0.0.68.101;FBBV/658219612;FBDV/iPhone12,8;FBMD/iPhone;FBSN/iOS;FBSV/18.1;FBSS/2;FBID/phone;FBLC/en_US;FBOP/5;FBRV/0;IABMV/1]'],
  ['Facebook on iPad (IS)', 'named', 'Mozilla/5.0 (iPad; CPU OS 10_3_1 like Mac OS X) AppleWebKit/603.1.30 (KHTML, like Gecko) Mobile/14E304 {useragents: [FBAN/FBIOS;FBAV/92.0.0.46.70;FBBV/57733420;FBDV/iPad4,4;FBMD/iPad;FBSN/iOS;FBSV/10.3.1;FBSS/2;FBCR/;FBID/tablet;FBLC/zh_TW;FBOP/5;FBRV/0]'],
  ['Messenger (IS)', 'named', 'Mozilla/5.0 (iPhone; CPU iPhone OS 10_2_1 like Mac OS X) AppleWebKit/602.4.6 (KHTML, like Gecko) Mobile/14D27 {useragents: [FBAN/MessengerForiOS;FBAV/117.0.0.36.70;FBBV/57539258;FBDV/iPhone7,2;FBMD/iPhone;FBSN/iOS;FBSV/10.2.1;FBSS/2;FBCR/&#20013-&#33775-&#38651-&#20449-;FBID/phone;FBLC/zh_TW;FBOP/5;FBRV/0]'],
  ['Instagram 393 (IS)', 'named', 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/22F76 Instagram 393.1.0.36.70 (iPhone15,3; iOS 18_5; en_US; en; scale=3.00; 1290x2796; IABMV/1; 776538208) Safari/604.1)'],
  ['Instagram 354 (IS)', 'named', 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/22B83 Instagram 354.0.0.29.90 (iPhone12,8; iOS 18_1; en_US; en; scale=2.00; 750x1334; 654111336; IABMV/1)'],
  ['LinkedIn (IS)', 'named', 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 {useragents: [LinkedInApp]/9.30.1753'],
  ['Line (IS)', 'named', 'Mozilla/5.0 (iPhone; CPU iPhone OS 10_2_1 like Mac OS X) AppleWebKit/602.4.6 (KHTML, like Gecko) Mobile/14D27 Safari Line/7.3.2'],
  ['WeChat (IS)', 'named', 'Mozilla/5.0 (iPhone; CPU iPhone OS 10_2_1 like Mac OS X) AppleWebKit/602.4.6 (KHTML, like Gecko) Mobile/14D27 MicroMessenger/6.5.8 NetType/WIFI Language/zh_CN'],
  ['Outlook for iOS before 4.52 (MS)', 'named', 'Outlook-iOS/725.5057280.prod.iphone (4.45.0)'],
  ['TikTok, Safari string (IS)', 'named', 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Safari/604.1 musical_ly_41.9.0'],
  ['TikTok, trill_ (UP tiktok.json)', 'named', 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Safari/604.1 trill_43.0.0 BytedanceWebview/d8a21c6'],
  ['Android Facebook web view (IS)', 'named', 'Mozilla/5.0 (Linux; Android 14; Pixel 8 Build/AP2A.240905.003; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/130.0.6723.83 Mobile Safari/537.36 [FB_IAB/FB4A;FBAV/488.0.0.62.79;IABMV/1;]'],
  ['Android Instagram web view (IS)', 'named', 'Mozilla/5.0 (Linux; Android 11; Mi A3 Build/RKQ1.200903.002; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.6778.14 Mobile Safari/537.36 Instagram 355.0.0.37.103 Android (30/11; 320dpi; 720x1411; Xiaomi; Mi A3; laurel_sprout; qcom; pt_BR; 657300861)'],
  // iOS web views with no Safari/ and no name: the guess
  ['bare WKWebView, iPhone (DA)', 'guess', 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148'],
  ['bare WKWebView, iPad (DA)', 'guess', 'Mozilla/5.0 (iPad; CPU OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148'],
  ['Outlook for iOS 4.52+, native web view (MS)', 'guess', 'Mozilla/5.0 (iPhone; CPU iPhone OS 13_5_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148'],
  ['X (Twitter) (IS)', 'guess', 'Mozilla/5.0 (iPhone; CPU iPhone OS 10_2_1 like Mac OS X) AppleWebKit/602.3.12 (KHTML, like Gecko) Mobile/14D27 Twitter for iPhone'],
  ['TikTok web view (IS)', 'named', 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_3_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 BytedanceWebview/d8a21c6 musical_ly_33.2.1 JsSdk/2.0 NetType/WIFI Channel/App Store ByteLocale/en Region/US FalconTag/BDB55B46-0286-4504-847E-C8300CB9F79D'],
];

test('the user-agent table has at least 40 published strings', () => {
  assert.ok(UA.length >= 40, String(UA.length));
  assert.equal(new Set(UA.map(([n]) => n)).size, UA.length);
});

for (const [name, expected, ua] of UA) {
  test(`in-app check: ${name} -> ${expected || 'straight to Google'}`, () => {
    assert.equal(inAppKind(ua), expected);
  });
}

test('a guessed web view gets "Continue here anyway" first; a named app keeps "Try here anyway"', async () => {
  const ret = encodeURIComponent('https://guides.anantf.com/');
  const guess = await (await get(`/signin?return=${ret}`, { headers: { 'User-Agent': UA.find(([n]) => n.startsWith('bare WKWebView, iPhone'))[2] } })).text();
  const m = guess.match(/<a class="id-tap" href="([^"]+)">Continue here anyway<\/a>/);
  assert.ok(m, 'Continue here anyway shown');
  assert.equal(m[1].replace(/&amp;/g, '&'), `/signin?force=1&return=${ret}`);
  assert.ok(guess.indexOf('Continue here anyway') < guess.indexOf('Copy link'), 'before the copy box');
  const named = await (await get(`/signin?return=${ret}`, { headers: { 'User-Agent': WHATSAPP_IOS } })).text();
  assert.match(named, /Try here anyway/);
  assert.ok(!named.includes('Continue here anyway'));
  // The way on: force=1 goes to Google for both.
  const on = await get(`/signin?force=1&return=${ret}`, { headers: { 'User-Agent': UA[UA.length - 1][2] } });
  assert.equal(on.status, 302);
  assert.match(on.headers.get('Location'), /^https:\/\/accounts\.google\.com\//);
});

test('Safari and the Google app go straight to Google', async () => {
  for (const n of ['Safari 26, frozen 18_7 (DA)', 'Google app (IS)', 'home-screen web app (AI)', 'Chrome (DA)']) {
    const r = await get('/signin', { headers: { 'User-Agent': UA.find(([x]) => x === n)[2] } });
    assert.equal(r.status, 302, n);
  }
});
