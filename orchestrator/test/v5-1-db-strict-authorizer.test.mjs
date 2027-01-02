import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { openLedgerDb, openStrictSqliteDb } from '../src/ledger/db.mjs';

test('V5-1 SQLite STRICT: every table in SCHEMA_SQL enforces STRICT typing and rejects wrong types', (t) => {
  const { db } = openLedgerDb(':memory:', { allowMemory: true });
  t.after(() => db.close());

  const tables = db.prepare("SELECT name, sql FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all();
  assert.ok(tables.length >= 14, `Expected >=14 tables, got ${tables.length}`);
  for (const row of tables) {
    assert.match(row.sql, /\bSTRICT\b/i, `Table ${row.name} must be declared STRICT`);
  }

  // Insert string 'abc' into numeric REAL column must fail under STRICT (no 'abc' > 0 SQLite trap)
  assert.throws(
    () => db.prepare(`
      INSERT INTO waves (wave_id, project_id, repo_root, target_mode, spec_epoch, status, budget_cap_usd, created_at_utc, updated_at_utc)
      VALUES ('w1', 'p1', '/tmp', 'AUTO_WAVE', 'v1', 'PLANNED', 'abc', '2027-01-01T00:00:00Z', '2027-01-01T00:00:00Z')
    `).run(),
    /cannot store TEXT value in REAL column/i,
  );
});

test('V5-1 SQLite setAuthorizer: blocks PRAGMA downgrades, ATTACH/DETACH, and OR REPLACE', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-v51-authz-'));
  const dbPath = path.join(dir, 'ledger.sqlite');
  const otherDb = path.join(dir, 'other.sqlite');
  const { db, pragmas } = openLedgerDb(dbPath);
  t.after(() => {
    try { db.close(); } catch { /* ignore */ }
    fs.rmSync(dir, { recursive: true, force: true });
  });

  assert.equal(Number(pragmas.foreignKeys), 1);

  for (const stmt of [
    'PRAGMA foreign_keys = OFF;',
    'PRAGMA foreign_keys = 0;',
    'PRAGMA defer_foreign_keys = ON;',
    'PRAGMA ignore_check_constraints = ON;',
    'PRAGMA writable_schema = ON;',
    `ATTACH DATABASE '${otherDb.replaceAll("'", "''")}' AS ext;`,
  ]) {
    assert.throws(() => db.exec(stmt), /not authorized/i, `Statement must be denied: ${stmt}`);
  }

  assert.throws(
    () => db.exec("INSERT OR REPLACE INTO coordinator_leases (id, principal_id, pid, pid_start_utc, boot_id, heartbeat_utc, expires_utc) VALUES (1, 'p', 1, 't', 'b', 't', 't')"),
    /ERR_SQLITE_REPLACE_FORBIDDEN|forbidden/i,
  );
  assert.throws(
    () => db.prepare("REPLACE INTO coordinator_leases (id, principal_id, pid, pid_start_utc, boot_id, heartbeat_utc, expires_utc) VALUES (1, 'p', 1, 't', 'b', 't', 't')"),
    /ERR_SQLITE_REPLACE_FORBIDDEN|forbidden/i,
  );

  // Read-only open must also enforce foreign_keys=1 and authorizer
  const ro = openLedgerDb(dbPath, { readOnly: true });
  try {
    assert.equal(Number(ro.pragmas.foreignKeys), 1);
    assert.throws(() => ro.db.exec('PRAGMA foreign_keys = OFF;'), /not authorized/i);
  } finally {
    ro.db.close();
  }

  // Auxiliary factory enforces authorizer too
  const aux = openStrictSqliteDb(path.join(dir, 'aux.sqlite'));
  try {
    assert.throws(() => aux.exec('PRAGMA defer_foreign_keys = ON;'), /not authorized/i);
  } finally {
    aux.close();
  }
});
