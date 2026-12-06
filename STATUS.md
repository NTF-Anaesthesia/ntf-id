# ntf-id: status

## Now
- 6 Dec 2026: a throwaway sign-in test Worker runs at https://id.anantf.com (Google redirect flow with state and nonce,
  ID token checked, one test cookie for anantf.com). Stores nothing. The next step replaces it with the real service.

## Waiting on the owners
- Nothing recorded here yet.

## Next
1. Real service: D1, sessions, members, `session()` over the service binding, `tools/check.mjs` with unit tests.

## Recently done
- 6 Dec 2026: repo created and filled from the template.
- 6 Dec 2026: sign-in test Worker (`src/index.js`): desktop Chrome sign-in passed, cookie reached a second subdomain.

## Decisions
- Dated decisions go here, newest last.
