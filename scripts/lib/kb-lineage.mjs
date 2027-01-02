/**
 * Unified Memory & KB v2.0 — Lineage Ledger & Targeted Withdraw (`kb_lineage`).
 * Uses Node 24 built-in `node:sqlite` with `secure_delete=ON`, FTS5 `optimize`, `VACUUM`,
 * `wal_checkpoint(TRUNCATE)`, and honest `gitHistoryImmutableNotice: true`.
 */

import { DatabaseSync } from 'node:sqlite';

export function openKbLineage(dbPath) {
  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA secure_delete = ON;
    CREATE TABLE IF NOT EXISTS kb_lineage (
      record_id TEXT PRIMARY KEY,
      source TEXT NOT NULL,
      content_sha256 TEXT NOT NULL,
      parent_id TEXT DEFAULT '',
      status TEXT NOT NULL DEFAULT 'active',
      created_at TEXT NOT NULL,
      withdrawn_at TEXT DEFAULT ''
    );
    CREATE VIRTUAL TABLE IF NOT EXISTS kb_lineage_fts USING fts5(record_id, summary);
  `);

  return {
    record({ recordId, source, contentSha256, parentId = '', summary = '' }) {
      const now = new Date().toISOString();
      db.prepare(
        `INSERT INTO kb_lineage (record_id, source, content_sha256, parent_id, status, created_at, withdrawn_at)
         VALUES (?, ?, ?, ?, 'active', ?, '')
         ON CONFLICT(record_id) DO UPDATE SET
           source = excluded.source,
           content_sha256 = excluded.content_sha256,
           parent_id = excluded.parent_id,
           status = excluded.status,
           created_at = excluded.created_at,
           withdrawn_at = excluded.withdrawn_at`,
      ).run(String(recordId), String(source), String(contentSha256), String(parentId), now);
      db.prepare(`DELETE FROM kb_lineage_fts WHERE record_id = ?`).run(String(recordId));
      db.prepare(`INSERT INTO kb_lineage_fts (record_id, summary) VALUES (?, ?)`).run(String(recordId), String(summary));
      return { ok: true, recordId, contentSha256 };
    },

    withdraw(recordId) {
      const id = String(recordId);
      const removed = db.prepare(`DELETE FROM kb_lineage WHERE record_id = ?`).run(id);
      db.prepare(`DELETE FROM kb_lineage_fts WHERE record_id = ?`).run(id);
      db.exec(`INSERT INTO kb_lineage_fts(kb_lineage_fts) VALUES('optimize');`);
      db.exec(`VACUUM;`);
      db.exec(`PRAGMA wal_checkpoint(TRUNCATE);`);
      return {
        ok: true,
        recordId: id,
        deletedRows: Number(removed.changes || 0),
        secureDeleted: true,
        ftsOptimized: true,
        gitHistoryImmutableNotice: true,
      };
    },

    verifyForget(recordId) {
      const id = String(recordId);
      const inMain = db.prepare(`SELECT COUNT(*) AS c FROM kb_lineage WHERE record_id = ?`).get(id);
      const inFts = db.prepare(`SELECT COUNT(*) AS c FROM kb_lineage_fts WHERE record_id = ?`).get(id);
      const forgotten = Number(inMain.c) === 0 && Number(inFts.c) === 0;
      return {
        ok: forgotten,
        recordId: id,
        mainCount: Number(inMain.c),
        ftsCount: Number(inFts.c),
        gitHistoryImmutableNotice: true,
      };
    },

    close() {
      db.close();
    },
  };
}
