import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { redactSecrets } from './redaction.mjs';

export function emptyAutoCalibrateSummary(sourceState = 'missing') {
  return {
    available: false,
    sourceState,
    source: 'auto-calibrate',
    storageMode: 'uninitialized',
    totalInstincts: 0,
    stages: {
      QUARANTINE: 0,
      CANDIDATE: 0,
      ACTIVE: 0,
      DEPRECATED: 0,
    },
    blockedCount: 0,
    totalHits: 0,
    totalPrevented: 0,
    totalFalsePositives: 0,
    preventionRatePct: 0,
    preventionRateDefined: false,
    falsePositiveRatePct: 0,
    trippedBreakersCount: 0,
    episodesCount: 0,
    pendingCount: 0,
    avgTokenCost: 0,
    topInstincts: [],
  };
}

export function resolveAutoCalibrateDbPath(explicitPath = '') {
  const cleanExplicit = String(explicitPath || '').trim();
  if (cleanExplicit) return path.resolve(cleanExplicit);
  const envPath = String(process.env.AUTO_CALIBRATE_DB || process.env.TOKEN_CRAFT_AC_DB || '').trim();
  if (envPath) return path.resolve(envPath);
  const base = process.env.LOCALAPPDATA || process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share');
  return path.join(base, 'auto-calibrate', 'memory.sqlite');
}

function resolveFallbackAutoCalibrateDbPath() {
  return path.join(os.tmpdir(), 'auto-calibrate', 'memory.sqlite');
}

function toImmutableSqliteUri(filePath) {
  const normalized = path.resolve(filePath).replace(/\\/g, '/').replace(/^\/+/, '');
  const encoded = encodeURI(normalized).replace(/#/g, '%23').replace(/\?/g, '%3F');
  return `file:///${encoded}?immutable=1`;
}

function openReadOnlySqliteWithFallback(dbPath) {
  if (!dbPath) return { state: 'missing' };
  let st;
  try {
    st = fs.lstatSync(dbPath);
  } catch (error) {
    return { state: error?.code === 'ENOENT' ? 'missing' : 'unreadable' };
  }
  if (st.isSymbolicLink() || !st.isFile()) return { state: 'unreadable' };

  let plainDb = null;
  try {
    plainDb = new DatabaseSync(dbPath, { readOnly: true });
    plainDb.prepare('SELECT name FROM sqlite_master LIMIT 1').get();
    return { state: 'ready', db: plainDb, mode: 'readonly' };
  } catch {
    try {
      plainDb?.close();
    } catch {
      // ignore close error on fallback retry
    }
    try {
      const uri = toImmutableSqliteUri(dbPath);
      const immDb = new DatabaseSync(uri, { readOnly: true });
      immDb.prepare('SELECT name FROM sqlite_master LIMIT 1').get();
      return { state: 'ready', db: immDb, mode: 'immutable' };
    } catch {
      return { state: 'unreadable' };
    }
  }
}

function tableExists(db, name) {
  const row = db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type IN ('table', 'view') AND name = ?").get(name);
  return Boolean(row?.ok);
}

function sanitizeSnippet(text, maxLen = 110) {
  let out = String(text || '').replace(/\s+/g, ' ').trim();
  const home = os.homedir();
  if (home && home.length > 3) {
    out = out.split(home).join('~').split(home.replace(/\\/g, '/')).join('~');
  }
  return redactSecrets(out).slice(0, maxLen);
}

/**
 * Read-only, fail-open telemetry summary from Auto-Calibrate's SQLite FTS5 memory store.
 */
export function readAutoCalibrateSummary({ dbPath = '', topLimit = 6 } = {}) {
  const explicitProvided = Boolean(String(dbPath || '').trim() || String(process.env.AUTO_CALIBRATE_DB || process.env.TOKEN_CRAFT_AC_DB || '').trim());
  const targetPath = resolveAutoCalibrateDbPath(dbPath);
  const candidates = [{ path: targetPath, tag: 'primary' }];

  if (!explicitProvided) {
    const fbPath = resolveFallbackAutoCalibrateDbPath();
    if (path.resolve(fbPath).toLowerCase() !== path.resolve(targetPath).toLowerCase()) {
      candidates.push({ path: fbPath, tag: 'fallback' });
    }
  }

  const byId = new Map();
  const breakersMap = new Map();
  const storageModes = [];
  const schemaErrors = [];
  let hasInstinctsTable = false;
  let hasBreakersTable = false;
  let anyDbOpened = false;
  let lastErrorState = 'missing';

  for (const cand of candidates) {
    const opened = openReadOnlySqliteWithFallback(cand.path);
    if (opened.state !== 'ready' || !opened.db) {
      if (opened.state === 'unreadable') lastErrorState = 'unreadable';
      continue;
    }
    const candHasInst = tableExists(opened.db, 'instincts');
    const candHasBreak = tableExists(opened.db, 'attempt_breakers');
    if (!candHasInst || !candHasBreak) {
      anyDbOpened = true;
      storageModes.push(`${cand.tag}:${opened.mode}`);
      if (candHasInst) hasInstinctsTable = true;
      if (candHasBreak) hasBreakersTable = true;
      const missing = [];
      if (!candHasInst) missing.push('instincts');
      if (!candHasBreak) missing.push('attempt_breakers');
      schemaErrors.push(`${cand.tag}:incomplete_schema:${missing.join(',')}`);
      try { opened.db.close(); } catch { /* ignore */ }
      continue;
    }
    anyDbOpened = true;
    storageModes.push(`${cand.tag}:${opened.mode}`);

    try {
      const { db } = opened;
      hasInstinctsTable = true;
      const instCols = new Set(db.prepare('PRAGMA table_info(instincts)').all().map((c) => c.name));
      if (!instCols.has('id') || !instCols.has('stage')) {
        schemaErrors.push(`${cand.tag}:instincts:missing_columns`);
      } else {
        for (const r of db.prepare('SELECT * FROM instincts').all()) {
          const id = String(r.id || '');
          if (id && !byId.has(id)) byId.set(id, r);
        }
      }
      hasBreakersTable = true;
      for (const b of db.prepare('SELECT scope, fingerprint, status FROM attempt_breakers').all()) {
        const k = `${b.scope}|${b.fingerprint}`;
        if (!breakersMap.has(k)) breakersMap.set(k, b);
      }
      // Prefer a healthy authoritative primary database over temp fallback.
      if (cand.tag === 'primary' && schemaErrors.filter((e) => e.startsWith('primary:')).length === 0) {
        break;
      }
    } catch (err) {
      schemaErrors.push(`${cand.tag}:query_failed:${String(err?.message || 'error').slice(0, 80)}`);
    } finally {
      try {
        opened.db.close();
      } catch {
        // ignore close failure
      }
    }
  }

  if (!anyDbOpened) {
    return emptyAutoCalibrateSummary(lastErrorState);
  }

  const missingTables = [];
  if (!hasInstinctsTable) missingTables.push('instincts');
  if (!hasBreakersTable) missingTables.push('attempt_breakers');
  const schemaComplete = missingTables.length === 0 && schemaErrors.length === 0;
  if (!schemaComplete) {
    const state = (!hasInstinctsTable && !hasBreakersTable && schemaErrors.length > 0) ? 'unreadable' : 'incomplete';
    return {
      ...emptyAutoCalibrateSummary(state),
      storageMode: storageModes.join('+') || 'readonly',
      schemaComplete: false,
      missingTables,
      incompleteReasons: [...missingTables.map((t) => `missing_table:${t}`), ...schemaErrors],
    };
  }

  const rows = [...byId.values()];
  const stages = { QUARANTINE: 0, CANDIDATE: 0, ACTIVE: 0, DEPRECATED: 0 };
  let blockedCount = 0;
  let totalHits = 0;
  let totalPrevented = 0;
  let totalFalsePositives = 0;
  let tokenSum = 0;

  for (const r of rows) {
    const st = String(r.stage || 'QUARANTINE');
    if (Object.hasOwn(stages, st)) stages[st] += 1;
    if (Number(r.blocked || 0) === 1) blockedCount += 1;
    totalHits += Math.max(0, Number(r.hits || 0));
    totalPrevented += Math.max(0, Number(r.prevented_count || 0));
    totalFalsePositives += Math.max(0, Number(r.false_positive_count || 0));
    tokenSum += Math.max(0, Number(r.token_cost || 0));
  }

  const totalInstincts = rows.length;
  const denom = totalHits + totalPrevented;
  const preventionRateDefined = stages.ACTIVE > 0 && denom > 0;
  const preventionRatePct = denom > 0 ? Number(((totalPrevented / denom) * 100).toFixed(1)) : 0;
  const fpDenom = totalPrevented + totalFalsePositives;
  const falsePositiveRatePct = fpDenom > 0 ? Number(((totalFalsePositives / fpDenom) * 100).toFixed(1)) : 0;
  const avgTokenCost = totalInstincts > 0 ? Number((tokenSum / totalInstincts).toFixed(1)) : 0;
  const trippedBreakersCount = [...breakersMap.values()].filter((b) => b.status === 'TRIPPED').length;
  const acDir = path.dirname(targetPath);
  const countJsonl = (file) => {
    try {
      const p = path.join(acDir, file);
      if (!fs.existsSync(p)) return 0;
      const raw = fs.readFileSync(p, 'utf8').trim();
      return raw ? raw.split(/\r?\n/).filter((l) => l.trim()).length : 0;
    } catch {
      return 0;
    }
  };
  const episodesCount = countJsonl('episodes.jsonl');
  const pendingCount = countJsonl('pending.jsonl');

  const parsedLimit = (topLimit === null || topLimit === undefined || topLimit === '') ? 6 : Number(topLimit);
  const limit = Number.isFinite(parsedLimit) ? Math.max(0, Math.min(20, Math.trunc(parsedLimit))) : 6;
  const topInstincts = rows
    .filter((r) => Number(r.blocked || 0) === 0 && r.stage !== 'DEPRECATED')
    .sort((a, b) => (Number(b.prevented_count || 0) - Number(a.prevented_count || 0)) || (Number(b.confidence || 0) - Number(a.confidence || 0)) || (Number(b.hits || 0) - Number(a.hits || 0)))
    .slice(0, limit)
    .map((r) => ({
      id: String(r.id || ''),
      fingerprint: String(r.fingerprint || ''),
      scope: String(r.scope || 'global'),
      category: String(r.category || 'tool'),
      stage: String(r.stage || 'QUARANTINE'),
      confidence: Number(r.confidence || 0),
      hits: Number(r.hits || 0),
      preventedCount: Number(r.prevented_count || 0),
      tokenCost: Number(r.token_cost || 0),
      trigger: sanitizeSnippet(r.trigger_text || '', 80),
      guard: sanitizeSnippet(r.guard_text || '', 110),
    }));

  return {
    available: true,
    sourceState: 'ready',
    schemaComplete: true,
    source: 'auto-calibrate',
    storageMode: storageModes.join('+') || 'readonly',
    totalInstincts,
    stages,
    blockedCount,
    totalHits,
    totalPrevented,
    totalFalsePositives,
    preventionRatePct,
    preventionRateDefined,
    falsePositiveRatePct,
    trippedBreakersCount,
    episodesCount,
    pendingCount,
    avgTokenCost,
    topInstincts,
  };
}
