-- ntf-id: members, access tags, sessions, audit log.
-- Times are milliseconds since 1970 (Date.now()).

CREATE TABLE members (
  id INTEGER PRIMARY KEY,
  sub TEXT,                      -- Google's permanent account id; empty until the first sign-in
  email TEXT NOT NULL,           -- always lower case
  name TEXT,                     -- from Google, refreshed at each sign-in
  level TEXT NOT NULL DEFAULT 'none'
    CHECK (level IN ('none', 'resident', 'senior', 'consultant')),
  admin INTEGER NOT NULL DEFAULT 0 CHECK (admin IN (0, 1)),
  bot INTEGER NOT NULL DEFAULT 0 CHECK (bot IN (0, 1)),   -- test-door members, never real people
  invited_by INTEGER REFERENCES members(id),
  created INTEGER NOT NULL,
  removed INTEGER                -- set when removed; the row is kept for the log
);
-- One live row per email and per Google account.
CREATE UNIQUE INDEX members_live_email ON members(email) WHERE removed IS NULL;
CREATE UNIQUE INDEX members_live_sub ON members(sub) WHERE removed IS NULL AND sub IS NOT NULL;

CREATE TABLE grants (
  member INTEGER NOT NULL REFERENCES members(id),
  tag TEXT NOT NULL CHECK (tag IN ('journalclub', 'babymo-faculty')),
  by INTEGER REFERENCES members(id),
  at INTEGER NOT NULL,
  PRIMARY KEY (member, tag)
);

CREATE TABLE sessions (
  hash TEXT PRIMARY KEY,         -- SHA-256 of the cookie value, hex; the value itself is never stored
  member INTEGER NOT NULL REFERENCES members(id),
  created INTEGER NOT NULL,
  seen INTEGER NOT NULL,
  expires INTEGER NOT NULL
);
CREATE INDEX sessions_member ON sessions(member);

CREATE TABLE audit (
  id INTEGER PRIMARY KEY,
  actor INTEGER,                 -- member id, or empty for the system
  action TEXT NOT NULL,
  target INTEGER,
  detail TEXT,
  at INTEGER NOT NULL
);
CREATE INDEX audit_at ON audit(at);
