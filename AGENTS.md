# ntf-id

Instructions for every AI assistant working here (Claude Code reads this through `CLAUDE.md`).
Shared sign-in service for the anantf.com apps, at https://id.anantf.com. It sends a person to Google and
back (server redirect flow), keeps members, levels and sessions in a D1 database and sets one session cookie for
anantf.com and its subdomains; other apps' Workers ask it who is signed in over a service binding. Deployed by GitHub
Actions (`deploy.yml`) as the Worker `ntf-id`.

## Public here, private elsewhere

Anything merged here is public. Keep only code, docs, general rules and **made-up** sample data. Never commit
secrets, tokens, personal data, real names or patient details. Private notes belong in this repo's private pair
(`guides-private`, in the same organisation; it holds the notes for both `ntf-id` and `guides`) and the shared notes repo; never copy anything from there into this repo,
a PR or an issue (neutral pointers like "ask the owner" are fine).

## Rules that bite

- No real member data anywhere in this repo: tests and samples use made-up people at `example.com`.
- Secrets (the Google client secret, the test-door secret, service-account keys) are Worker secrets, never in a file.
- No third-party script on any page this Worker serves; a Content-Security-Policy with no inline script on every page.
- Every changing request is a POST checked for a same-origin request; the session cookie is set only by the server.
- Every host under anantf.com receives the session cookie, so every such host is trusted code: no new host goes up
  without both maintainers knowing.
- Read `NOTES.md` and `STATUS.md` before changing the app.
- Relative paths inside the app; links to other NTF pages are absolute, e.g. https://anantf.com/.
- Installable web apps cancel the browser's automatic install prompt: add
  `<script>addEventListener('beforeinstallprompt', e => e.preventDefault());</script>` to the `<head>` of every page
  that links a manifest. Keep the manifest, icons and service worker: installable, never prompted. No install buttons.

## Checks before merging

- `node tools/check.mjs`: syntax check of `src/` and `tools/`, then the unit tests (`node --test test/*.test.mjs`,
  Node 22.13 or newer; D1 is stood in for by `node:sqlite` with the real migrations).
- A change to the session lookup, sign-in or routes: also `node tools/live-check.mjs` against the deployed Worker
  (see `NOTES.md`).
- A new file in `migrations/`: apply it with `npx wrangler@4 d1 migrations apply ntf-id --remote` **before** merging
  (the deploy workflow does not apply migrations).

## Working with the maintainers

- Instructions mostly come from a phone. Work through a request to the end; ask only when a decision is genuinely
  the maintainers'. When asked to plan, plan and wait.
- Keep each PR small and finished on its own. Start PR titles with the app: "ntf-id: …".
- Merge your own PRs once the checks pass, then report with the PR link and call `unsubscribe_pr_activity`.
- Push once per finished step, not after every small commit (limited build minutes).
- Keep `NOTES.md` (lasting decisions, how to test) and `STATUS.md` (now, waiting, next, dated decisions) up to date.
- Plain words, short; explain technical terms briefly the first time.

## Token savers

- `.claude/settings.json` is only read when a session has exactly one repo attached; sessions usually attach the
  shared notes repo as well, so keep the environment's settings in step.
- Add generated and very large files to the `deny` list in `.claude/settings.json` and say so here.
- Run only the touched app's tests while iterating and the full run once before merge.

## Private notes and repo layout

Private notes: `NTF-Anaesthesia/ntf-hub-attach-always` (private, org members only). At the start of a session attach it
(`add_repo`) and read its `AGENTS.md`; save lasting notes there, never here. Repo layout: one repo per app or app
group, public code plus a `-private` pair; a new app gets its own repo (test in ntf-hub-attach-always `hub/new-repo.md`),
never a folder here.
