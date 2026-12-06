-- ntf-id: what each tag's app row needs (sign-in review, round 2, 7 Dec 2026).
-- row_pending 1: the app row may still need writing at the member's next Firebase token call (the tag was given
-- before their first sign-in, by hand, or while sync was off, or their address changed since). 0: written once;
-- a row the app removes afterwards is not written back. Existing grants start at 1, so each holder's row is checked
-- once more (create-if-absent, never overwritten), exactly as before this change.
-- row_keys: Baby MO row addresses ntf-id wrote for this grant (comma-separated), so taking the tag removes each.
ALTER TABLE grants ADD COLUMN row_pending INTEGER NOT NULL DEFAULT 1;
ALTER TABLE grants ADD COLUMN row_keys TEXT;
