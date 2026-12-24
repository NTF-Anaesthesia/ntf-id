# ntf-id

Shared sign-in service for the anantf.com apps, at https://id.anantf.com. A person signs in with Google once; every
anantf.com Worker can then ask who they are.

Rules for assistants and contributors: [AGENTS.md](AGENTS.md). State: [STATUS.md](STATUS.md). How to test: [NOTES.md](NOTES.md).

## How it works

1. An app sends a signed-out person to `https://id.anantf.com/signin?return=<the page they were on>`.
   `return` must be an `https://` address on `anantf.com` or one of its subdomains (anything else gets a 400).
2. `ntf-id` redirects to Google (server redirect flow: `state` and `nonce` kept in a 10-minute `__Host-ntf_flow`
   cookie), swaps the code at Google using the client secret, checks the ID token (RS256 signature against Google's
   published keys, `aud`, `iss`, `exp`, `nonce`, `email_verified`), finds the member and sets one session cookie:
   `__Secure-ntf_sid` (Domain=anantf.com, HttpOnly, Secure, SameSite=Lax, 400 days). Then it redirects back to `return`.
3. The app's Worker asks `ntf-id` over a **service binding** who the cookie belongs to.

Finding the member: by Google's permanent account id (`sub`). On a first sign-in, by the invited email (lower case),
binding `sub` only to a live row that has none yet. A person nobody has added is still signed in, with level `none`.

## Binding contract (for other anantf Workers)

In the calling Worker's `wrangler.jsonc`:

```jsonc
"services": [{ "binding": "ID", "service": "ntf-id" }]
```

Then, in its fetch handler:

```js
const who = await env.ID.session(request.headers.get('Cookie'));   // or pass the Request itself
// who is null (signed out), or:
// { id: 12, name: 'Ana Tan', email: 'ana.tan@example.com',
//   level: 'resident', rank: 2, tags: ['journalclub'], admin: false, bot: false }
```

- `level`: `none` (signed in, not added), `mopex` (MOPEX MO, below resident), `resident`, `senior` (senior resident),
  `consultant` (AC and above). `rank` is the level's place in that list and shifts when a level is added: apps
  should check `level` by name, e.g. "Senior resident and above" is `['senior', 'consultant'].includes(who?.level)`.
- `tags`: extra access beside the level, sorted alphabetically. Supported tags are `journalclub`,
  `babymo-faculty`, `mo-editor` (MO guide editor) and `handbook-editor` (Handbook editor).
- `admin`: true for the site's admins.
- `bot`: true only for the test door's bot members (made-up `example.com` addresses).
- `env.ID.sessionAndCookie(cookie)` returns `{ who, setCookie }`. `setCookie` is a `Set-Cookie` value when the
  session was just renewed (once it is over 30 days old), else `null`; a Worker that wants long-lived sign-ins
  appends it to its response: `if (setCookie) response.headers.append('Set-Cookie', setCookie)`.
- `env.ID.firebaseToken(cookie, app)` (Firebase bridge, `src/firebase.js`), `app` = `babymo` or `journalclub`: for
  a signed-in member holding that app's tag (`babymo-faculty`, `journalclub`) it returns `{ token, uid, email,
  expiresIn: 3600, setCookie }`, where `token` is a Firebase custom token for the member's existing Firebase user in
  that app's project (found by lower-case email; made with a verified email if there is none). The page then calls
  `signInWithCustomToken(auth, token)`; the Firebase ID token carries `email` and `email_verified: true` (checked
  live on both projects), so rules that key on the email or on `members/<uid>` work unchanged. Otherwise
  `{ error, setCookie }` with `error` one of `signed-out`, `no-tag`, `unknown-app`, `not-configured`,
  `firebase-unavailable`. The calling Worker serves this on its own same-origin route and never caches it.
- These methods exist only over the binding; they cannot be reached from the internet.
- Sign-out: link to `https://id.anantf.com/signout?return=<page>` (a page with one button; the sign-out itself is a
  same-origin POST that removes the session on the server and clears the cookie). When its return address is this
  service's own `/signin` (a "Use another Google account" link), the page says it signs out first and then opens
  Google's account chooser. In Baby MO and Journal club, a sign-in made through anantf.com ends the next time the app
  is opened; a sign-in made with the app's own Google button (or an MO login) needs Sign out inside the app.
- `HEAD` is answered like `GET` with no body, on every route; other methods a route does not take get 405 with `Allow`.
- Answers for a locked page must be `Cache-Control: private, no-store`.

## Web routes

| Route | What |
| --- | --- |
| `GET /` | Signed-in status, sign-in link or sign-out button. |
| `GET /signin?return=` | Starts the Google redirect. In-app browsers (WhatsApp, LinkedIn, iPhone web views, ...) get "open in your browser" first (`NOTES.md`). |
| `GET /callback` | Google comes back here. |
| `GET /signout?return=`, `POST /signout` | Sign out (the POST must come from this origin); `all=1` in the form ends every session of that member. |
| `GET /people`, `POST /people` | People page: add a colleague (own level or below), my invites, Baby MO faculty, admins' list. |
| `GET /me` | `{ signedIn, name, level, rank }` for static pages; CORS with credentials for the origins in `ME_ORIGINS` only. |
| `POST /test/session` | Test door: bot sessions for scripted checks, with the `TEST_DOOR_SECRET` bearer. 404 when the secret is not set. |

Every changing request is a POST checked with `Sec-Fetch-Site: same-origin` (or an exact `Origin` where a browser sends
no such header). Every page carries a Content-Security-Policy with no inline script; the only thing loaded from elsewhere is the NTF
design kit's stylesheet and fonts (https://design.anantf.com/v1/).

## Data

D1 database `ntf-id` (binding `DB`), schema in `migrations/`: `members`, `grants` (tags), `sessions` (only a
SHA-256 hash of the cookie value is stored), `audit` (every sign-in, invite, undo, level, admin, tag and removal).

## Firebase member rows

The Baby MO and Journal club Firestore rules stay as they are, so ntf-id keeps those apps' member rows true to its
tags (for the apps listed in the `FIREBASE_SYNC` var; empty = off). How it works, the service accounts and how to
test: `NOTES.md`, "Firebase bridge".
