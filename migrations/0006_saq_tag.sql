-- An SAQ marker tag ('saq'), beside Journal club and Baby MO faculty: SAQ marker access for a member below resident.
-- SQLite cannot change a CHECK in place, so grants is rebuilt with the same rows (copy, drop, create, copy back).
-- Nothing references grants, so no foreign key waits on it.
PRAGMA defer_foreign_keys = on;

CREATE TABLE grants_copy AS SELECT * FROM grants;
DROP TABLE grants;

CREATE TABLE grants (
  member INTEGER NOT NULL REFERENCES members(id),
  tag TEXT NOT NULL CHECK (tag IN ('journalclub', 'babymo-faculty', 'saq')),
  by INTEGER REFERENCES members(id),
  at INTEGER NOT NULL,
  row_pending INTEGER NOT NULL DEFAULT 1,
  row_keys TEXT,
  fb_uid TEXT,
  PRIMARY KEY (member, tag)
);
INSERT INTO grants (member, tag, by, at, row_pending, row_keys, fb_uid)
  SELECT member, tag, by, at, row_pending, row_keys, fb_uid FROM grants_copy;
DROP TABLE grants_copy;
