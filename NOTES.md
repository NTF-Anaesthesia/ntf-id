# ntf-id: notes

Lasting rules live in `AGENTS.md`. Points worth remembering (how to test, gotchas, why something is the way it is) go here.

- Installable web apps stay installable but are never prompted (see `AGENTS.md`).
- Secret `GOOGLE_CLIENT_SECRET` is a Worker secret (`wrangler secret put`), never in a file. The client ID is public
  and sits in `wrangler.jsonc`.
- Google's sign-in cannot be scripted from CI; a person (or the maintainers' own signed-in browser) does the real test:
  open https://id.anantf.com/, tap Sign in, then any other anantf.com page should receive the `__Secure-ntf_sid` cookie.
