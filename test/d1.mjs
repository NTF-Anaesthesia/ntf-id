// A tiny stand-in for the D1 binding over node:sqlite, with the real migrations applied.
import { DatabaseSync } from 'node:sqlite';
import { readdirSync, readFileSync } from 'node:fs';

class Stmt {
  constructor(db, sql, args = []) { this.db = db; this.sql = sql; this.args = args; }
  bind(...args) { return new Stmt(this.db, this.sql, args); }
  async first() { return this.db.prepare(this.sql).get(...this.args) ?? null; }
  async all() { return { results: this.db.prepare(this.sql).all(...this.args) }; }
  async run() {
    const r = this.db.prepare(this.sql).run(...this.args);
    return { meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } };
  }
}

export function fakeD1() {
  const db = new DatabaseSync(':memory:');
  const dir = new URL('../migrations/', import.meta.url);
  for (const f of readdirSync(dir).filter((n) => n.endsWith('.sql')).sort()) {
    // D1 applies each migration file inside one transaction (PRAGMA defer_foreign_keys needs one).
    db.exec('BEGIN');
    db.exec(readFileSync(new URL(f, dir), 'utf8'));
    db.exec('COMMIT');
  }
  return {
    raw: db,
    prepare: (sql) => new Stmt(db, sql),
    async batch(stmts) { return Promise.all(stmts.map((s) => s.run())); },
    async exec(sql) { db.exec(sql); },
  };
}
