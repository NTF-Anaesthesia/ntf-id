# ntf-id: status

## Now
- 6 Dec 2026: the sign-in service runs at https://id.anantf.com: Google sign-in, members and sessions in D1,
  `session()` over the service binding, `/me`, sign-out, test-door bots.
- 6 Dec 2026: People page at https://id.anantf.com/people: add a colleague, my invites, Baby MO faculty, admins'
  list (level, admin, tags, remove). NTF kit looks.
- 6 Dec 2026: Firebase bridge: `firebaseToken(cookie, app)` over the binding for Baby MO faculty and Journal club;
  member-row sync built but off (`FIREBASE_SYNC` empty) until each app's own step turns it on.

## Waiting on the owners
- Apply `migrations/0006_saq_tag.sql` (`npx wrangler@4 d1 migrations apply ntf-id --remote`) before the SAQ marker
  tag PR is merged: until then giving the tag fails at the database.

## Next
1. Baby MO faculty page, then Journal club, sign in through `firebaseToken` and turn their row sync on.

## Recently done
- 6 Dec 2026: repo created and filled from the template.
- 6 Dec 2026: sign-in test Worker (`src/index.js`): desktop Chrome sign-in passed, cookie reached a second subdomain.
- 6 Dec 2026: real sign-in service replaces the test Worker (D1 `ntf-id`, unit tests, live check with bots).

- 7 Dec 2026: review round 4: one Firebase user per member after an address change (give again, tag-off, Remove);
  another member's Firebase user is refused (`account-conflict`); People page line for an unfinished app row change.

## Decisions
- Dated decisions go here, newest last.
- 15 Dec 2026: an SAQ marker tag (`saq`), given by admins only, lets a member below resident (MOPEX, or not yet
  added) use the SAQ marker; resident and above keep it by level.
