-- A MOPEX level below resident. SQLite cannot change a CHECK in place, so members is rebuilt with the same rows
-- (copy, drop, create, copy back: putting the rows back under the same name settles the deferred foreign keys from
-- sessions, grants and invited_by).
PRAGMA defer_foreign_keys = on;

CREATE TABLE members_copy AS SELECT * FROM members;
DROP TABLE members;

CREATE TABLE members (
  id INTEGER PRIMARY KEY,
  sub TEXT,                      -- Google's permanent account id; empty until the first sign-in
  email TEXT NOT NULL,           -- always lower case
  name TEXT,                     -- from Google, refreshed at each sign-in
  level TEXT NOT NULL DEFAULT 'none'
    CHECK (level IN ('none', 'mopex', 'resident', 'senior', 'consultant')),
  admin INTEGER NOT NULL DEFAULT 0 CHECK (admin IN (0, 1)),
  bot INTEGER NOT NULL DEFAULT 0 CHECK (bot IN (0, 1)),   -- test-door members, never real people
  invited_by INTEGER REFERENCES members(id),
  created INTEGER NOT NULL,
  removed INTEGER,               -- set when removed; the row is kept for the log
  invited_at INTEGER
);
INSERT INTO members (id, sub, email, name, level, admin, bot, invited_by, created, removed, invited_at)
  SELECT id, sub, email, name, level, admin, bot, invited_by, created, removed, invited_at FROM members_copy;
DROP TABLE members_copy;

CREATE UNIQUE INDEX members_live_email ON members(email) WHERE removed IS NULL;
CREATE UNIQUE INDEX members_live_sub ON members(sub) WHERE removed IS NULL AND sub IS NOT NULL;
CREATE INDEX members_invited_by ON members(invited_by) WHERE removed IS NULL;
