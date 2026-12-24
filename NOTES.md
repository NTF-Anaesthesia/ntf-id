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
  any holder or an admin. Only admins give or remove the MO guide editor and Handbook editor tags. Those editor
  tags are returned by session lookup. Firebase sync and token calls use only the two app tags. Every change is
  recorded in `audit`. No mail is sent: the inviter copies a WhatsApp message.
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
- Test-door bots act only on test addresses: a bot may change, tag, invite or undo only rows and addresses ending
  `@example.com`, and its People page lists only those; people cannot change bots. So a leaked door secret cannot
  change, plant or tag a real member, nor learn whether an address belongs to a member. It still reads what a
  consultant admin can read, and in the other apps the consultant bot edits guide pages (on purpose: the guides
  checks use it) and the admin bot opened the SAQ marker settings until exams refused bots there (7 Dec 2026). So
  change the secret if it leaks (the steps are in the maintainers' private notes). The door also clears up to 100 run-out sessions per call, and hands back each bot at its own
  level and admin flag (a bot admin may change other bots, e.g. to give and take tags in a live check).
- Gmail addresses: dots, a `+tag` and `googlemail.com` mean nothing to Gmail, so an invite typed as
  `Jane.Doe+x@googlemail.com` matches the account `janedoe@gmail.com` (`gmailKey` in `src/store.js`). Used only as a
  fallback after the exact match, only for gmail.com and googlemail.com, and a sign-in binds only when exactly one
  unbound live row matches; the row then takes the address Google sends. Invites and "add as faculty" see the
  same account in another form too.
- A stopped sign-in sends a short code (`?e=cancelled|state|google|linked|raced`) and the page shows a fixed
  sentence plus "Try again" back to the page the person came from; unknown codes show nothing, so a link cannot
  put made-up words on the page. The technical reason goes to the Worker log.
- Sign out: `/signout` ends this device's session; the home page also offers "Sign out on every device" (`all=1`).
  The cookie is cleared even when the database cannot be reached; the server-side session then stays valid until it
  runs out (and is renewed while used), though nothing on this device carries it any more. "Every device" with the
  database down says "Signed out on this device only" (`?out=device`) and asks to try again later. In Baby MO and Journal club, a sign-in made
  through anantf.com ends the next time the app is opened (each app checks on load); a sign-in made with the app's
  own Google button or an MO login keeps going until Sign out inside the app; the sign-out page says so. A return
  address of this service's own `/signin` ("Use another Google account" on a guides padlock) gets its own wording,
  and its Cancel goes to the address inside that `/signin` (checked by `safeReturn`), the page the person came from.
- Accepted risk (review, 7 Dec 2026): the session cookie is `Domain=anantf.com`, so it is also sent to the hosts
  served by GitHub Pages (anantf.com, www, naps2026, edit). It is HttpOnly, so no page script can read it; GitHub
  already hosts those pages. Rule: never point an anantf.com subdomain at a host the maintainers do not run. Moving
  the apex to a Worker (later wiki work) ends this.
- An invite that holds a tag cannot be undone by its maker (an app row may hang on the tag): an admin takes the tag
  off first.
- **Firebase bridge** (`src/firebase.js`, RPC `firebaseToken` in the README):
  - Each Firebase project (Baby MO's, Journal club's) has a service account `ntf-id-bridge` with a custom role
    `ntfIdBridge`: `firebaseauth.users.get` and `.create`, `datastore.entities.get`, `.create`, `.update`,
    `.delete`, nothing else. Those six are project-wide and Firestore security rules do not apply to a service
    account, so the key can read, write and delete every document in that project and make users; it also signs
    custom tokens, so whoever holds it can sign in to that app as any user. Treat a leaked key as a full breach of
    that app: delete the key in the Cloud console and make a new one (steps in the maintainers' private notes). Its JSON key is the Worker secret `FIREBASE_MO_SA` / `FIREBASE_JC_SA` (maintainers keep
    copies in their secret store). No firebase-admin: the OAuth grant, custom tokens and REST calls use WebCrypto.
  - Checked live on both projects (6 Dec 2026): after `signInWithCustomToken` for an existing user, the ID token
    carries `email` and `email_verified: true` (from the user record) and `firebase.sign_in_provider: 'custom'`, so
    Baby MO's email-keyed rules and Journal club's `members/<uid>` rules work unchanged.
  - Sync is on for both apps since 7 Dec 2026 (`FIREBASE_SYNC: "babymo,journalclub"`). It acts only when a tag is
    given or taken or a member is removed on the People page, and at a tag holder's own token call while their
    grant still waits for its row (`grants.row_pending`: a tag given before their first sign-in, by hand, or while
    sync was off, or an address that changed since); once written, a row removed inside the app is not written
    back, so an app-side removal lasts (until the tag is given again). There is no sweep, so switching it on
    changed no row by itself. The tag stays the source of truth: to take access away for good, take the tag on the
    People page. Switch an app off by removing it from the var
    and deploying. A Baby MO faculty member who takes the tag from another faculty member deletes that person's
    Baby MO editor row (same as removing them in Baby MO, which faculty could not do before); only an ntf-id admin
    can take a Baby MO admin row.
  - Row sync, per app listed in `FIREBASE_SYNC`: giving `journalclub` writes `members/<uid>` = `{ email, name,
    role: 'member', inviteId: 'ntf-id', joinedAt }`; giving `babymo-faculty` writes `members/<email>` = `{ role:
    'editor' (or 'admin' when an ntf-id admin gives it to another ntf-id admin), name }`; a row made at a token
    call is always 'editor'. An existing row is never overwritten. Taking the tag from a
    holder, or removing the member, deletes the row (and any earlier Baby MO address ntf-id wrote for that grant,
    `grants.row_keys`, e.g. an invite typed in another Gmail form); a Baby MO row with role `admin` only by an
    ntf-id admin. A Journal club row with role `admin` is never deleted from here (taking the tag or removing the
    member is refused until the app makes them a plain member), because a row given back would lose the role.
    Nobody takes a tag from themselves. The audit row names the role of each row deleted. The Firebase user and its
    data always stay. A Baby MO address already in `row_keys` (written when the tag was given to an unused invite)
    is not written again at the first token call, so an app admin's removal before that first sign-in stays.
  - The Firebase user for a token: the one with the member's address; else the one this grant's token was last made
    for (`grants.fb_uid`, migration 0004), if it still exists; else a new one. So a member whose Google address
    changes (a Workspace rename, a Gmail form) keeps their app user, data and role instead of getting a second,
    empty user (and being signed out by the apps' follow check). The same order is used when a tag is given again
    and when it is taken (tag-off and Remove check and delete the row of the user found by address and of the
    `fb_uid` user). A user that another live member's grant for the same tag already holds is never handed out,
    written or deleted for someone else: the token answers `account-conflict` (audited) and the People page says
    "Nothing changed ... ask the owner" (an address given up by one colleague and later issued to another).
    Grants with an empty `fb_uid` (no token since 7 Dec 2026) are not covered by that check. The stored user lives
    in the grant row, so it is re-used only while the grant exists (a token call, or a tag given again while still
    held): after a real tag-off or a Remove the grant and its `fb_uid` are gone, and a tag given again to a member
    whose address changed finds no user by the new address and makes a second, empty one (their first user and data
    stay in the app). Keeping the user per member and tag in a table tag-off does not delete is a later change.
    A refused token (`account-conflict`) shows only in the audit table, not on the People page.
    The "did not finish" line also shows after a check pass that failed (nothing changed then); it clears with the
    next successful press for that app.
  - Admins see "An app row change (Remove or a tag) did not finish" beside a person whose last `firebase-row-failed`
    audit row for an app (refusals left out) has no later `firebase-row` for that app.
  - Order: a removal (tag-off, Remove) first checks every app (reads only): an app admin's row is refused and an app
    that cannot be reached stops it, before any row is deleted anywhere. Then the Firebase write runs, after the
    permission check; if it fails, nothing changes in ntf-id either
    and the page says so (naming any app row already changed), so the same button can be pressed again. Every call
    to Google stops waiting after 8 s; a timed-out write may still have happened, and every write is safe to repeat.
    If the database fails after the Firebase step, the page says to press the same button again. Every outcome is an `audit` row (`firebase-row`,
    `firebase-row-failed`).
  - A Firebase user is made (with a verified email) only for an email Google has proven: a live session, or a member
    who has signed in. A Journal club tag given to an unused invite waits; `firebaseToken` writes the row on the
    person's first visit (only while the grant waits for it, see above).
  - Test: unit tests fake Google in memory (`test/firebase.test.mjs`). Live: deploy a throwaway Worker bound to
    `ntf-id` that answers `Response.json(await env.ID.firebaseToken(request.headers.get('Cookie'), app))`, give a
    test-door bot the tag with `wrangler d1 execute`, exchange the token at Identity Toolkit
    `accounts:signInWithCustomToken` with the app's public web API key, read the bot's own member document with the
    ID token (404 = rules let it in, 403 = refused); then delete the bot's Firebase user, the grant and the Worker.

- In-app browsers (`inAppKind` in `src/http.js`): Google refuses its sign-in inside an app's built-in web view
  (`disallowed_useragent`), so `/signin` shows "Open in your browser" first. Named apps by their own token (WhatsApp
  `WAiOS/` on iPhone, Facebook `FBAN`/`MetaIAB`, Instagram, Line, WeChat, Telegram, `LinkedInApp`, old `Outlook-iOS`,
  `Teams/` on iPhone or iPad, TikTok `BytedanceWebview`/`musical_ly`/`trill_`, Android `; wv)`), plus a guess: an
  iPhone, iPad or iPod string with AppleWebKit and no `Safari/` (a bare WKWebView; Safari, the other iOS browsers, the
  Google app, SFSafariViewController and home-screen web apps all send `Safari/`). Browsers that name themselves
  (`FxiOS`, `CriOS`, `EdgiOS`, `OPiOS`, `YaBrowser`, Ecosia) are never a guess: Firefox Focus sends no `Safari/`. A guess shows "Continue here anyway" first, so a wrong one costs one tap. The table of
  published user-agent strings and their sources is in `test/routed5.test.mjs`. Telegram and Snapchat on iPhone send a
  Safari-like string with no name and are not caught.
- "Copy link" uses the clipboard only where it exists and agrees; otherwise it selects the address in its read-only
  box and says "Press and hold to copy". The button is hidden until the script runs; with script blocked the box is
  still there to select by hand.
