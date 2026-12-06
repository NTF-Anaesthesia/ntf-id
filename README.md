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
//   level: 'resident', rank: 1, tags: ['journalclub'], admin: false }
```

- `level`: `none` (signed in, not added), `resident`, `senior` (senior resident), `consultant` (AC and above).
  `rank` is the same as a number (0 to 3), so "Senior resident and above" is `who && who.rank >= 2`.
- `tags`: extra access beside the level, sorted: `journalclub`, `babymo-faculty`.
- `admin`: true for the site's admins.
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
  same-origin POST that removes the session on the server and clears the cookie).
- Answers for a locked page must be `Cache-Control: private, no-store`.

## Web routes

| Route | What |
| --- | --- |
| `GET /` | Signed-in status, sign-in link or sign-out button. |
| `GET /signin?return=` | Starts the Google redirect. In-app browsers (WhatsApp, Telegram, ...) get "open in your browser" first. |
| `GET /callback` | Google comes back here. |
| `GET /signout?return=`, `POST /signout` | Sign out (the POST must come from this origin). |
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

The two Firebase apps keep their own Firestore rules, so ntf-id keeps their member rows true to its tags when the
app is listed in the `FIREBASE_SYNC` var (comma-separated; empty = off):

- Giving `journalclub` writes `members/<uid>` = `{ email, name, role: 'member', inviteId: 'ntf-id', joinedAt }` in
  the Journal club project (making the Firebase user first if there is none); giving `babymo-faculty` writes
  `members/<email>` = `{ role: 'editor' (or 'admin' for an ntf-id admin), name }` in the Baby MO project. An existing
  row is never overwritten.
- Taking the tag away, or removing the member, deletes that row (access ends at once; the Firebase user and its data
  stay). A Baby MO row with role `admin` is deleted only by an ntf-id admin.
- Each write is in `audit` (`firebase-row`, or `firebase-row-failed` with the reason); a failure is shown on the
  People page and the tag change itself stays.

Each project has a service account `ntf-id-bridge` with a custom role `ntfIdBridge` (look up and create users,
read, write and delete documents; nothing else). Its JSON key is the Worker secret `FIREBASE_MO_SA` or
`FIREBASE_JC_SA`.
