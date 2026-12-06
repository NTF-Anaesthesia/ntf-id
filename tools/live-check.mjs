// Scripted live check with the test-door bots (Google's own sign-in cannot be scripted).
// Usage: TEST_DOOR_SECRET=... node tools/live-check.mjs [https://id.anantf.com] [probe-url]
// probe-url (optional): a throwaway Worker with a service binding to ntf-id that answers
// JSON.stringify(await env.ID.session(request.headers.get('Cookie'))), to check the binding itself.
const base = process.argv[2] || 'https://id.anantf.com';
const probe = process.argv[3];
const secret = process.env.TEST_DOOR_SECRET;
if (!secret) { console.error('TEST_DOOR_SECRET missing'); process.exit(2); }

const EXPECT = {
  none: ['none', false], resident: ['resident', false], senior: ['senior', false],
  consultant: ['consultant', false], admin: ['consultant', true],
};
let failed = 0;
const ok = (cond, what) => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${what}`); if (!cond) failed++; };

for (const [bot, [level, admin]] of Object.entries(EXPECT)) {
  const r = await fetch(`${base}/test/session`, {
    method: 'POST', headers: { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ bot }),
  });
  ok(r.status === 200, `${bot}: test door gives a session`);
  if (r.status !== 200) continue;
  const { cookie } = await r.json();
  const me = await (await fetch(`${base}/me`, { headers: { Cookie: cookie } })).json();
  ok(me.signedIn && me.level === level, `${bot}: /me says ${me.level}`);
  if (probe) {
    const who = await (await fetch(probe, { headers: { Cookie: cookie } })).json();
    ok(who && who.level === level && who.admin === admin && Array.isArray(who.tags) && typeof who.id === 'number'
      && who.email === `bot-${bot}@example.com`, `${bot}: session() over the binding: ${JSON.stringify(who)}`);
  }
  if (bot === 'admin') {
    // Bots act only on test addresses: the admin bot's People page lists no real person.
    const html = await (await fetch(`${base}/people`, { headers: { Cookie: cookie } })).text();
    const emails = [...html.matchAll(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]+/g)].map((m) => m[0].toLowerCase()).filter((e) => e !== 'name@gmail.com'); // the Add box's placeholder
    ok(/Everyone \(/.test(html) && emails.every((e) => e.endsWith('@example.com')), `admin bot sees test addresses only (${emails.length})`);
  }
  const cross = await fetch(`${base}/signout`, { method: 'POST', redirect: 'manual',
    headers: { Cookie: cookie, 'Sec-Fetch-Site': 'same-site', Origin: 'https://guides.anantf.com' } });
  ok(cross.status === 403, `${bot}: sign-out from another origin refused (${cross.status})`);
  const out = await fetch(`${base}/signout`, { method: 'POST', redirect: 'manual',
    headers: { Cookie: cookie, 'Sec-Fetch-Site': 'same-origin' } });
  ok(out.status === 303, `${bot}: sign-out (${out.status})`);
  const after = await (await fetch(`${base}/me`, { headers: { Cookie: cookie } })).json();
  ok(after.signedIn === false, `${bot}: session gone after sign-out`);
  if (probe) {
    const who = await (await fetch(probe, { headers: { Cookie: cookie } })).json();
    ok(who === null, `${bot}: session() null after sign-out`);
  }
}
const bad = await fetch(`${base}/signin?return=${encodeURIComponent('https://evil.example.com/')}`, { redirect: 'manual' });
ok(bad.status === 400, 'return address outside anantf.com refused');
const spoof = await (await fetch(`${base}/?e=${encodeURIComponent('made-up words 4242')}`)).text();
ok(!spoof.includes('4242'), 'made-up text in ?e= is not shown');
const csp = (await fetch(`${base}/`)).headers.get('content-security-policy') || '';
ok(/script-src 'self'/.test(csp) && !/unsafe-inline/.test(csp), 'CSP with no inline script');
console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);
