-- SQLite cannot change a CHECK in place. Rebuild grants with both editor tags and all existing grant data.
PRAGMA defer_foreign_keys = on;

CREATE TABLE grants_copy AS SELECT * FROM grants;
DROP TABLE grants;

CREATE TABLE grants (
  member INTEGER NOT NULL REFERENCES members(id),
  tag TEXT NOT NULL CHECK (tag IN ('journalclub', 'babymo-faculty', 'mo-editor', 'handbook-editor')),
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
