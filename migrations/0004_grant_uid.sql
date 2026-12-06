-- ntf-id: the Firebase user each grant's token was last made for (sign-in review, round 3, 7 Dec 2026).
-- When a member's Google address changes, the app's Firebase user is still found under the old address only, so the
-- bridge would make a second, empty user for the new one. fb_uid keeps the earlier user: it is used when no Firebase
-- user has the new address, so the person keeps their app data and app role. Filled at each token call.
ALTER TABLE grants ADD COLUMN fb_uid TEXT;
