/**
 * Unified Memory & KB v2.0 — Read-only providers for `compileContextPack()`.
 * Enforces deterministic ordering (byte-identical prompt prefix) and `wrapUntrustedMarkdownAsData`.
 */

import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { openStrictSqliteDb } from '../ledger/db.mjs';
import { wrapUntrustedMarkdownAsData } from '../runtime/malfex-guard.mjs';

function sha256Hex(text) {
  return createHash('sha256').update(String(text || ''), 'utf8').digest('hex');
}

export function createLessonsProvider({ acDbPath = '', scope = 'global', includeShadow = false, limit = 3 } = {}) {
  return {
    name: 'lessons',
    load() {
      if (!acDbPath || !fs.existsSync(acDbPath)) return [];
      let db = null;
      try {
        db = openStrictSqliteDb(acDbPath, { readOnly: true, requireForeignKeys: false });
        const hasTable = db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name='instincts'").get();
        if (!hasTable) return [];
        const stages = includeShadow ? ['ACTIVE', 'CANDIDATE'] : ['ACTIVE'];
        const placeholders = stages.map(() => '?').join(',');
        const rows = db.prepare(
          `SELECT id, fingerprint, scope, stage, guard_text, confidence
           FROM instincts
           WHERE blocked = 0 AND pareto_dominated = 0 AND stage IN (${placeholders}) AND (scope = ? OR scope = 'global')
           ORDER BY CASE stage WHEN 'ACTIVE' THEN 0 ELSE 1 END, confidence DESC, id ASC
           LIMIT ?`,
        ).all(...stages, scope, Math.max(1, Math.min(3, Number(limit) || 3)));
        return rows.map((r) => ({
          id: String(r.id),
          source: 'auto-calibrate',
          content: String(r.guard_text || ''),
          contentSha256: sha256Hex(`${r.id}:${r.stage}:${r.guard_text}`),
          shadow: r.stage !== 'ACTIVE',
          untrusted: true,
        }));
      } catch {
        return [];
      } finally {
        try { db?.close(); } catch { /* ignore */ }
      }
    },
  };
}

export function createCanonProvider({ repoRoot, maxRecords = 5 } = {}) {
  return {
    name: 'canon',
    load() {
      if (!repoRoot || !fs.existsSync(repoRoot)) return [];
      const catPath = path.join(repoRoot, 'knowledge', 'catalog.json');
      if (!fs.existsSync(catPath)) return [];
      try {
        const cat = JSON.parse(fs.readFileSync(catPath, 'utf8').replace(/^\uFEFF/, ''));
        const recs = (Array.isArray(cat.records) ? cat.records : [])
          .filter((r) => r.status === 'accepted')
          .sort((a, b) => String(a.id).localeCompare(String(b.id)))
          .slice(0, Math.max(1, Number(maxRecords) || 5));
        return recs.map((r) => {
          const text = `${r.title || r.id}`;
          return {
            id: String(r.id),
            source: 'local-kb',
            content: text,
            contentSha256: String(r.contentSha256 || sha256Hex(text)),
            untrusted: true,
          };
        });
      } catch {
        return [];
      }
    },
  };
}

export function createObsidianProvider({ sharedKbRoot = '', maxRecords = 3 } = {}) {
  return {
    name: 'obsidian',
    load() {
      if (!sharedKbRoot || !fs.existsSync(sharedKbRoot)) return [];
      const catPath = path.join(sharedKbRoot, 'knowledge', 'catalog.json');
      if (!fs.existsSync(catPath)) return [];
      try {
        const cat = JSON.parse(fs.readFileSync(catPath, 'utf8').replace(/^\uFEFF/, ''));
        const recs = (Array.isArray(cat.records) ? cat.records : [])
          .filter((r) => r.status === 'accepted')
          .sort((a, b) => String(a.id).localeCompare(String(b.id)))
          .slice(0, Math.max(1, Number(maxRecords) || 3));
        return recs.map((r) => {
          const wrapped = wrapUntrustedMarkdownAsData(String(r.path || r.id), String(r.title || r.id));
          return {
            id: String(r.id),
            source: 'shared-obsidian',
            content: wrapped.wrapped,
            contentSha256: String(r.contentSha256 || sha256Hex(wrapped.wrapped)),
            flagged: wrapped.flagged,
            untrusted: true,
          };
        });
      } catch {
        return [];
      }
    },
  };
}

export function buildProviderBundleDigest(items = []) {
  const canonical = [...items]
    .map((it) => `${it.source}:${it.id}:${it.contentSha256 || sha256Hex(it.content)}`)
    .sort()
    .join('\n');
  return sha256Hex(canonical);
}
