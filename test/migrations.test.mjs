import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readdirSync, readFileSync } from 'node:fs';

test('migration 0006 preserves all grant columns and expands the tag CHECK', (t) => {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: true });
  t.after(() => db.close());
  const dir = new URL('../migrations/', import.meta.url);
  const migration = '0006_editor_tags.sql';
  const apply = (file) => db.exec(`BEGIN;\n${readFileSync(new URL(file, dir), 'utf8')}\nCOMMIT;`);
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.sql') && f < migration).sort()) apply(file);

  db.exec(`
    INSERT INTO members (id, email, level, admin, created) VALUES
      (1, 'admin@example.com', 'consultant', 1, 1),
      (2, 'editor@example.com', 'mopex', 0, 2);
    INSERT INTO grants (member, tag, by, at, row_pending, row_keys, fb_uid) VALUES
      (2, 'babymo-faculty', 1, 3, 0, 'prior@example.com,editor@example.com', 'fake-mo-uid'),
      (2, 'journalclub', NULL, 4, 1, NULL, 'fake-jc-uid');
  `);
  const grants = () => db.prepare('SELECT * FROM grants ORDER BY member, tag').all();
  const original = grants();
  const insert = db.prepare('INSERT INTO grants (member, tag, by, at) VALUES (?, ?, 1, 5)');
  assert.throws(() => insert.run(2, 'mo-editor'), /CHECK constraint failed/);

  apply(migration);
  assert.deepEqual(grants(), original);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  assert.equal(db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'grants_copy'").get(), undefined);

  const addGrant = db.prepare('INSERT INTO grants (member, tag, by, at) VALUES (?, ?, 1, 5)');
  for (const tag of ['mo-editor', 'handbook-editor']) {
    assert.equal(addGrant.run(2, tag).changes, 1);
  }
  assert.throws(() => addGrant.run(2, 'mo-editor'), /UNIQUE constraint failed/);
  assert.throws(() => addGrant.run(999, 'mo-editor'), /FOREIGN KEY constraint failed/);
  assert.throws(() => addGrant.run(2, 'unknown-tag'), /CHECK constraint failed/);
});
