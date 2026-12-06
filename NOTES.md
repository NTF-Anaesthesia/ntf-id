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
- Members add each other on https://id.anantf.com/people (rules in `src/people.js`, page in `src/peoplePage.js`):
  invite at your own level or below (admins: any); a live `none` row is raised, a removed row is never revived (one
  live row per email); an invite can be undone only by its maker and only until the colleague signs in after it
  (a fresh row is marked removed, a raised row goes back to `none`); level, admin and removal are admin-only and never
  on yourself; removal deletes the member's sessions and tags at once; Journal club tag by admins, Baby MO faculty by
  any holder or an admin. Every change is a row in `audit`. No mail is sent: the inviter copies a WhatsApp message.
  `tools/seed-member.mjs` stays for bootstrapping an admin. Never commit the emails used.
- Looks: the NTF kit `https://design.anantf.com/v1/app.css` (the only outside load: the CSP allows its styles, fonts
  and images; no outside script). `design.anantf.com` is the maintainers' own `ntf-design` Worker, already a trusted
  anantf.com host. `<html class="app">` is needed for the kit's box-sizing rule.
- HTML answers carry `Cache-Control: no-store, no-transform`; `no-transform` keeps the zone's automatic Web Analytics
  beacon out of these pages (the CSP would block it and log a console error).
- The ID token is checked with WebCrypto, not a library: no `npm install` is needed to build or deploy (the deploy
  workflow runs `wrangler deploy` straight from the checkout). Google's keys are cached for an hour and fetched again
  when an unknown key id turns up.
- Sessions: 256-bit random cookie value, only its SHA-256 hash in D1. 400 days; pushed out again when the last
  renewal is over 30 days old (the cookie is re-sent by `/`, `/me`, or a caller using `sessionAndCookie`). `seen` is
  written at most once a day. A removed member's sessions stop working at once (the lookup skips removed rows).
- A person nobody has added gets a member row with level `none` on first sign-in, so an invite later just raises the
  level of that row. A member found by `sub` whose Google address changed gets the new address, unless another live row
  holds it. Removed rows are kept (for the log); a removed person who signs in again gets a fresh `none` row.
- **Firebase bridge** (`src/firebase.js`, RPC `firebaseToken` in the README):
  - Each Firebase project (Baby MO's, Journal club's) has a service account `ntf-id-bridge` with a custom role
    `ntfIdBridge`: `firebaseauth.users.get` and `.create`, `datastore.entities.get`, `.create`, `.update`,
    `.delete`, nothing else. Its JSON key is the Worker secret `FIREBASE_MO_SA` / `FIREBASE_JC_SA` (maintainers keep
    copies in their secret store). No firebase-admin: the OAuth grant, custom tokens and REST calls use WebCrypto.
  - Checked live on both projects (6 Dec 2026): after `signInWithCustomToken` for an existing user, the ID token
    carries `email` and `email_verified: true` (from the user record) and `firebase.sign_in_provider: 'custom'`, so
    Baby MO's email-keyed rules and Journal club's `members/<uid>` rules work unchanged.
  - Row sync, per app listed in `FIREBASE_SYNC`: giving `journalclub` writes `members/<uid>` = `{ email, name,
    role: 'member', inviteId: 'ntf-id', joinedAt }`; giving `babymo-faculty` writes `members/<email>` = `{ role:
    'editor' (or 'admin' for an ntf-id admin), name }`. An existing row is never overwritten. Taking the tag from a
    holder, or removing the member, deletes the row; a Baby MO row with role `admin` only by an ntf-id admin. The
    Firebase user and its data always stay.
  - Order: the Firebase write runs first, after the permission check; if it fails, nothing changes in ntf-id either
    and the page says so, so the same button can be pressed again. Every outcome is an `audit` row (`firebase-row`,
    `firebase-row-failed`).
  - A Firebase user is made (with a verified email) only for an email Google has proven: a live session, or a member
    who has signed in. A Journal club tag given to an unused invite waits; `firebaseToken` writes the row on the
    person's first visit (it also re-makes any missing row for a tag holder).
  - Test: unit tests fake Google in memory (`test/firebase.test.mjs`). Live: deploy a throwaway Worker bound to
    `ntf-id` that answers `Response.json(await env.ID.firebaseToken(request.headers.get('Cookie'), app))`, give a
    test-door bot the tag with `wrangler d1 execute`, exchange the token at Identity Toolkit
    `accounts:signInWithCustomToken` with the app's public web API key, read the bot's own member document with the
    ID token (404 = rules let it in, 403 = refused); then delete the bot's Firebase user, the grant and the Worker.

