import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

function emptyPeriod() {
  return {
    runs: 0,
    rawTokens: 0,
    compactTokens: 0,
    savedTokens: 0,
    savedPercent: 0,
    rawBytes: 0,
    compactBytes: 0,
    estimatedUsdSaved: 0,
  };
}

export function emptyTokenCraftSummary() {
  return {
    available: false,
    source: 'token-craft-ccr',
    storageMode: 'uninitialized',
    ...emptyPeriod(),
    lastRunAtUtc: null,
    periods: {
      today: emptyPeriod(),
      week: emptyPeriod(),
      month: emptyPeriod(),
      allTime: emptyPeriod(),
    },
    byKind: {},
    recentRuns: [],
  };
}

export function resolveTokenCraftDbPath(explicitPath = '') {
  const cleanExplicit = String(explicitPath || '').trim();
  if (cleanExplicit) return path.resolve(cleanExplicit);
  const envPath = String(process.env.TOKEN_CRAFT_DB || '').trim();
  if (envPath) return path.resolve(envPath);
  const base = process.env.LOCALAPPDATA || process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share');
  return path.join(base, 'token-craft', 'ccr.sqlite');
}

function resolveFallbackTokenCraftDbPath() {
  return path.join(os.tmpdir(), 'token-craft', 'ccr.sqlite');
}

function toImmutableSqliteUri(filePath) {
  const normalized = path.resolve(filePath).replace(/\\/g, '/').replace(/^\/+/, '');
  const encoded = encodeURI(normalized).replace(/#/g, '%23').replace(/\?/g, '%3F');
  return `file:///${encoded}?immutable=1`;
}

function openReadOnlySqliteWithFallback(dbPath) {
  if (!dbPath || !fs.existsSync(dbPath)) return null;
  let plainDb = null;
  try {
    plainDb = new DatabaseSync(dbPath, { readOnly: true });
    plainDb.prepare('SELECT name FROM sqlite_master LIMIT 1').get();
    return { db: plainDb, mode: 'readonly' };
  } catch {
    try {
      plainDb?.close();
    } catch {
      // ignore
    }
    try {
      const uri = toImmutableSqliteUri(dbPath);
      const immDb = new DatabaseSync(uri, { readOnly: true });
      immDb.prepare('SELECT name FROM sqlite_master LIMIT 1').get();
      return { db: immDb, mode: 'immutable' };
    } catch {
      return null;
    }
  }
}

function tableExists(db, name) {
  const row = db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type IN ('table', 'view') AND name = ?").get(name);
  return Boolean(row?.ok);
}

function sanitizeLabel(text) {
  let out = String(text || '');
  const home = os.homedir();
  if (home && home.length > 3) {
    out = out.split(home).join('~').split(home.replace(/\\/g, '/')).join('~');
  }
  return out.slice(0, 80);
}

function finalizePeriod({ runs = 0, rawTokens = 0, compactTokens = 0, rawBytes = 0, compactBytes = 0, usdPer1MTokens = 2.0 }) {
  const cleanRuns = Math.max(0, Number(runs) || 0);
  const cleanRaw = Math.max(0, Number(rawTokens) || 0);
  const cleanCompact = Math.max(0, Number(compactTokens) || 0);
  const savedTokens = Math.max(0, cleanRaw - cleanCompact);
  const savedPercent = cleanRaw > 0 ? Math.round((savedTokens / cleanRaw) * 1000) / 10 : 0;
  const estimatedUsdSaved = Math.round(((savedTokens * usdPer1MTokens) / 1_000_000) * 10000) / 10000;
  return {
    runs: cleanRuns,
    rawTokens: cleanRaw,
    compactTokens: cleanCompact,
    savedTokens,
    savedPercent,
    rawBytes: Math.max(0, Number(rawBytes) || 0),
    compactBytes: Math.max(0, Number(compactBytes) || 0),
    estimatedUsdSaved,
  };
}

/**
 * Read-only, fail-open telemetry summary from Token Craft's SQLite CCR + savings_events store.
 * Supports `?immutable=1` fallback and sandbox-fallback DB merging without leaking local paths.
 */
export function readTokenCraftSummary({
  dbPath = '',
  usdPer1MTokens = 2.0,
  recentLimit = 5,
} = {}) {
  const explicitProvided = Boolean(String(dbPath || '').trim());
  const targetPath = resolveTokenCraftDbPath(dbPath);
  const candidates = [{ path: targetPath, tag: 'primary' }];

  if (!explicitProvided) {
    const fbPath = resolveFallbackTokenCraftDbPath();
    if (path.resolve(fbPath).toLowerCase() !== path.resolve(targetPath).toLowerCase()) {
      candidates.push({ path: fbPath, tag: 'fallback' });
    }
  }

  const byId = new Map();
  const storageModes = [];
  let anyDbOpened = false;

  for (const cand of candidates) {
    const opened = openReadOnlySqliteWithFallback(cand.path);
    if (!opened) continue;
    anyDbOpened = true;
    storageModes.push(`${cand.tag}:${opened.mode}`);

    try {
      const { db } = opened;
      if (tableExists(db, 'savings_events')) {
        const evRows = db.prepare(`
          SELECT id, kind, target, content_type, raw_bytes, out_bytes, raw_tokens, out_tokens, created_at
          FROM savings_events
          ORDER BY created_at DESC
        `).all();
        for (const r of evRows) {
          const id = String(r.id || '');
          if (!id || byId.has(id)) continue;
          byId.set(id, {
            id,
            kind: String(r.kind || 'ccr_run'),
            command: sanitizeLabel(r.target || 'stdin'),
            contentType: String(r.content_type || 'text'),
            exitCode: 0,
            rawBytes: Math.max(0, Number(r.raw_bytes) || 0),
            compactBytes: Math.max(0, Number(r.out_bytes) || 0),
            rawTokens: Math.max(0, Number(r.raw_tokens) || 0),
            compactTokens: Math.max(0, Number(r.out_tokens) || 0),
            createdAtUtc: r.created_at ? String(r.created_at) : null,
          });
        }
      }

      if (tableExists(db, 'ccr_entries')) {
        const ccrRows = db.prepare(`
          SELECT id, command, content_type, exit_code, raw_bytes, raw_tokens, compact_bytes, compact_tokens, created_at
          FROM ccr_entries
          ORDER BY created_at DESC
        `).all();
        for (const r of ccrRows) {
          const id = String(r.id || '');
          if (!id) continue;
          if (byId.has(id)) {
            const existing = byId.get(id);
            existing.exitCode = Number(r.exit_code || 0);
            continue;
          }
          byId.set(id, {
            id,
            kind: 'ccr_run',
            command: sanitizeLabel(r.command || ''),
            contentType: String(r.content_type || 'text'),
            exitCode: Number(r.exit_code || 0),
            rawBytes: Math.max(0, Number(r.raw_bytes) || 0),
            compactBytes: Math.max(0, Number(r.compact_bytes) || 0),
            rawTokens: Math.max(0, Number(r.raw_tokens) || 0),
            compactTokens: Math.max(0, Number(r.compact_tokens) || 0),
            createdAtUtc: r.created_at ? String(r.created_at) : null,
          });
        }
      }
    } catch {
      // fail-open
    } finally {
      try {
        opened.db.close();
      } catch {
        // ignore
      }
    }
  }

  if (!anyDbOpened) {
    return emptyTokenCraftSummary();
  }

  const nowMs = Date.now();
  const todayIso = `${new Date(nowMs).toISOString().slice(0, 10)}T00:00:00.000Z`;
  const weekIso = new Date(nowMs - 7 * 86400 * 1000).toISOString();
  const monthIso = new Date(nowMs - 30 * 86400 * 1000).toISOString();

  const accum = {
    today: { runs: 0, rawTokens: 0, compactTokens: 0, rawBytes: 0, compactBytes: 0 },
    week: { runs: 0, rawTokens: 0, compactTokens: 0, rawBytes: 0, compactBytes: 0 },
    month: { runs: 0, rawTokens: 0, compactTokens: 0, rawBytes: 0, compactBytes: 0 },
    allTime: { runs: 0, rawTokens: 0, compactTokens: 0, rawBytes: 0, compactBytes: 0 },
  };
  const kindAccum = {};

  const addAccum = (bucket, ev) => {
    bucket.runs += 1;
    bucket.rawTokens += ev.rawTokens;
    bucket.compactTokens += ev.compactTokens;
    bucket.rawBytes += ev.rawBytes;
    bucket.compactBytes += ev.compactBytes;
  };

  const events = [...byId.values()].sort((a, b) => String(b.createdAtUtc || '').localeCompare(String(a.createdAtUtc || '')));
  let lastRunAtUtc = null;

  for (const ev of events) {
    if (!lastRunAtUtc && ev.createdAtUtc) lastRunAtUtc = ev.createdAtUtc;
    addAccum(accum.allTime, ev);
    if (ev.createdAtUtc && ev.createdAtUtc >= todayIso) addAccum(accum.today, ev);
    if (ev.createdAtUtc && ev.createdAtUtc >= weekIso) addAccum(accum.week, ev);
    if (ev.createdAtUtc && ev.createdAtUtc >= monthIso) addAccum(accum.month, ev);

    if (!kindAccum[ev.kind]) {
      kindAccum[ev.kind] = { runs: 0, rawTokens: 0, compactTokens: 0, rawBytes: 0, compactBytes: 0 };
    }
    addAccum(kindAccum[ev.kind], ev);
  }

  const periods = {
    today: finalizePeriod({ ...accum.today, usdPer1MTokens }),
    week: finalizePeriod({ ...accum.week, usdPer1MTokens }),
    month: finalizePeriod({ ...accum.month, usdPer1MTokens }),
    allTime: finalizePeriod({ ...accum.allTime, usdPer1MTokens }),
  };

  const byKind = {};
  for (const [k, v] of Object.entries(kindAccum)) {
    byKind[k] = finalizePeriod({ ...v, usdPer1MTokens });
  }

  const limit = Math.max(0, Math.min(25, Number(recentLimit) || 5));
  const recentRuns = events.slice(0, limit).map((ev) => {
    const savedTokens = Math.max(0, ev.rawTokens - ev.compactTokens);
    const savedPercent = ev.rawTokens > 0 ? Math.round((savedTokens / ev.rawTokens) * 1000) / 10 : 0;
    return {
      id: ev.id,
      kind: ev.kind,
      command: ev.command,
      contentType: ev.contentType,
      exitCode: ev.exitCode,
      rawTokens: ev.rawTokens,
      compactTokens: ev.compactTokens,
      savedTokens,
      savedPercent,
      createdAtUtc: ev.createdAtUtc,
    };
  });

  return {
    available: true,
    source: 'token-craft-ccr',
    storageMode: storageModes.join('+') || 'readonly',
    ...periods.allTime,
    lastRunAtUtc,
    periods,
    byKind,
    recentRuns,
  };
}
