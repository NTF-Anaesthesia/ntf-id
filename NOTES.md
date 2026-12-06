# ntf-id: notes

Lasting rules live in `AGENTS.md`. Points worth remembering (how to test, gotchas, why something is the way it is) go here.

- Installable web apps stay installable but are never prompted (see `AGENTS.md`).
- Worker secrets (`wrangler secret put`, never in a file): `GOOGLE_CLIENT_SECRET`, `TEST_DOOR_SECRET` (at least 32
  characters; the maintainers keep copies in their secret store). The client ID is public and sits in `wrangler.jsonc`.
- Google's sign-in cannot be scripted from CI. Real test: open https://id.anantf.com/, tap Sign in; the page then
  shows your name, and any other anantf.com page receives the `__Secure-ntf_sid` cookie.
- Scripted live check: `TEST_DOOR_SECRET=... node tools/live-check.mjs` mints a session for each bot (`none`,
  `resident`, `senior`, `consultant`, `admin`; made-up `bot-*@example.com` members, 1-day sessions, never renewed),
  checks `/me`, refuses a cross-origin sign-out, signs out and checks the session is gone. To check the binding itself,
  deploy a throwaway Worker with `"services": [{ "binding": "ID", "service": "ntf-id" }]` that answers
  `Response.json(await env.ID.session(request.headers.get('Cookie')))`, pass its address as the second argument,
  then delete it (`wrangler delete --name <it>`).
- Until the People page exists, members are added with `tools/seed-member.mjs` (prints SQL for
  `wrangler d1 execute ntf-id --remote --command ...`). Never commit the emails used.
- The ID token is checked with WebCrypto, not a library: no `npm install` is needed to build or deploy (the deploy
  workflow runs `wrangler deploy` straight from the checkout). Google's keys are cached for an hour and fetched again
  when an unknown key id turns up.
- Sessions: 256-bit random cookie value, only its SHA-256 hash in D1. 400 days; pushed out again when the last
  renewal is over 30 days old (the cookie is re-sent by `/`, `/me`, or a caller using `sessionAndCookie`). `seen` is
  written at most once a day. A removed member's sessions stop working at once (the lookup skips removed rows).
- A person nobody has added gets a member row with level `none` on first sign-in, so an invite later just raises the
  level of that row. A member found by `sub` whose Google address changed gets the new address, unless another live row
  holds it. Removed rows are kept (for the log); a removed person who signs in again gets a fresh `none` row.
