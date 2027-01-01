import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  buildProviderCacheEnvelope,
  canonicalizeJson,
  compileStablePrefix,
  compressToolOutput,
  estimateTokens,
  lintPromptPrefix,
  sha256Hex,
} from './cache-prefix-tools.mjs';

export {
  buildProviderCacheEnvelope,
  compileStablePrefix,
  compressToolOutput,
  estimateTokens,
  lintPromptPrefix,
};

const CAS_DB_FILENAME = 'local-cas-cache.sqlite';
const LEGACY_CAS_FILENAME = 'local-cas-cache.json';
const LEGACY_STATS_FILENAME = 'cache-engine-stats.json';
const CAS_BUSY_DEADLINE_MS = 5000;
const CAS_BUSY_STEP_TIMEOUT_MS = 25;
const DEFAULT_CAS_IDLE_CLOSE_MS = 5000;
const DEFAULT_CAS_MAX_ENTRIES = 500;
const DEFAULT_CAS_TTL_MS = 6 * 3600 * 1000;
const MAX_CAS_ENTRY_BYTES = 256 * 1024;

export const CACHE_MODES = Object.freeze(['OFF', 'SHADOW', 'WRITE_ONLY', 'READ_ONLY', 'READ_WRITE']);
export const FORBIDDEN_CACHE_TYPES = Object.freeze([
  'effect',
  'approval',
  'capability',
  'nonce',
  'credential',
  'signature',
  'money_mutation',
]);
const FORBIDDEN_CACHE_KEYS = new Set([
  'approvaltoken',
  'sessioncapability',
  'nonce',
  'password',
  'pass',
  'apikey',
  'accesstoken',
  'refreshtoken',
  'authorization',
  'cookie',
  'apptoken',
  'secret',
  'privatekey',
  'leasetoken',
  'signature',
]);

function normalizeKeyForScan(k) {
  return String(k || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

function scanForbiddenCacheKeys(value, seen = new Set()) {
  if (!value || typeof value !== 'object') return null;
  if (seen.has(value)) return null;
  seen.add(value);
  if (Array.isArray(value)) {
    for (const item of value) {
      const hit = scanForbiddenCacheKeys(item, seen);
      if (hit) return hit;
    }
    return null;
  }
  for (const [k, v] of Object.entries(value)) {
    if (FORBIDDEN_CACHE_KEYS.has(normalizeKeyForScan(k))) return k;
    const hit = scanForbiddenCacheKeys(v, seen);
    if (hit) return hit;
  }
  return null;
}

export function assertCacheablePayload(payload, { payloadType = 'artifact' } = {}) {
  const normType = String(payloadType || 'artifact').trim().toLowerCase();
  if (FORBIDDEN_CACHE_TYPES.includes(normType)) {
    throw new Error(`ERR_CACHE_FORBIDDEN_TYPE:${normType}`);
  }
  // Serialize once and scan the parsed JSON snapshot to defeat toJSON()/TOCTOU mutation (P2-04).
  const serialized = JSON.stringify(payload ?? null);
  const snapshot = serialized === undefined ? null : JSON.parse(serialized);
  const badKey = scanForbiddenCacheKeys(snapshot);
  if (badKey) {
    throw new Error(`ERR_CACHE_FORBIDDEN_KEY:${badKey}`);
  }
  return snapshot;
}

export function evaluatePairedCachePromotion({
  onRun = {},
  offRun = {},
  maxQualityDrop = 0,
  maxPrivacyRegressions = 0,
} = {}) {
  const reqFields = [
    onRun?.qualityScore,
    offRun?.qualityScore,
    onRun?.costUsd,
    offRun?.costUsd,
    onRun?.privacyRegressions,
    onRun?.hits,
    onRun?.misses,
  ];
  const validRange = reqFields.every((v) => typeof v === 'number' && Number.isFinite(v))
    && Number.isFinite(Number(maxQualityDrop)) && Number(maxQualityDrop) >= 0
    && Number.isFinite(Number(maxPrivacyRegressions)) && Number(maxPrivacyRegressions) >= 0
    && onRun.privacyRegressions >= 0
    && onRun.hits >= 0
    && onRun.misses >= 0
    && onRun.costUsd >= 0
    && offRun.costUsd >= 0;
  if (!validRange) {
    return {
      promote: false,
      reasons: ['INVALID_METRICS'],
      qualityDelta: null,
      netSavingsUsd: null,
      hitRate: null,
    };
  }
  const rawQualityDelta = onRun.qualityScore - offRun.qualityScore;
  const rawNetSavingsUsd = offRun.costUsd - onRun.costUsd;
  const total = onRun.hits + onRun.misses;
  const hitRate = total > 0 ? Math.round((onRun.hits / total) * 1000) / 1000 : 0;

  const reasons = [];
  if (onRun.privacyRegressions > maxPrivacyRegressions) reasons.push('PRIVACY_REGRESSION');
  if (rawQualityDelta < -maxQualityDrop) reasons.push('QUALITY_REGRESSION');
  if (rawNetSavingsUsd <= 0) reasons.push('NO_NET_SAVINGS');
  return {
    promote: reasons.length === 0,
    reasons,
    qualityDelta: rawQualityDelta,
    netSavingsUsd: Math.round(rawNetSavingsUsd * 10000) / 10000,
    hitRate,
  };
}

function parseExplicitTokens(tokens) {
  if (tokens === null || tokens === undefined || typeof tokens === 'boolean') return null;
  if (typeof tokens === 'string' && tokens.trim() === '') return null;
  const n = Number(tokens);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round(n);
}

const initializedCasDbs = new Set();
const casDbPool = new Map();
const pendingCasAcquires = new Map();
let poolExitHookRegistered = false;

function isSqliteBusyError(err) {
  const msg = String(err?.message || err || '');
  return err?.errcode === 5 || err?.errcode === 6 || /SQLITE_BUSY|SQLITE_LOCKED|database is locked|database schema is locked/i.test(msg);
}

function sleepAsync(ms) {
  return new Promise((resolve) => setTimeout(resolve, Math.max(1, ms)));
}

function readLegacyJsonSync(filePath) {
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, 'utf8');
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

async function runWithBusyRetryAsync(fn, deadlineMs = CAS_BUSY_DEADLINE_MS) {
  const deadline = Date.now() + Math.max(100, deadlineMs);
  let attempt = 0;
  while (true) {
    try {
      return await fn();
    } catch (err) {
      attempt += 1;
      const remaining = deadline - Date.now();
      if (!isSqliteBusyError(err) || remaining <= 0) throw err;
      const delay = Math.min(remaining, 8 + Math.floor(Math.random() * 16) + Math.min(attempt * 6, 48));
      await sleepAsync(delay);
    }
  }
}

function initCasSchemaAndMigrate(db, dataDir) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS cas_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS cas_entries (
      provider_id TEXT NOT NULL,
      key TEXT NOT NULL,
      value_json TEXT NOT NULL,
      tokens INTEGER NOT NULL,
      hits INTEGER NOT NULL DEFAULT 0,
      created_at_ms INTEGER NOT NULL,
      last_hit_at_ms INTEGER NOT NULL,
      expires_at_ms INTEGER NOT NULL,
      PRIMARY KEY (provider_id, key)
    );
    CREATE INDEX IF NOT EXISTS idx_cas_entries_key ON cas_entries(key);
    CREATE INDEX IF NOT EXISTS idx_cas_entries_lru ON cas_entries(last_hit_at_ms ASC, created_at_ms ASC);
    CREATE INDEX IF NOT EXISTS idx_cas_entries_expires ON cas_entries(expires_at_ms);
    CREATE TABLE IF NOT EXISTS cas_stats (
      provider_id TEXT PRIMARY KEY,
      cas_hits INTEGER NOT NULL DEFAULT 0,
      cas_misses INTEGER NOT NULL DEFAULT 0,
      cas_tokens_saved INTEGER NOT NULL DEFAULT 0,
      compression_runs INTEGER NOT NULL DEFAULT 0,
      compression_tokens_saved INTEGER NOT NULL DEFAULT 0,
      prefix_lint_runs INTEGER NOT NULL DEFAULT 0,
      prefix_lint_score_sum REAL NOT NULL DEFAULT 0,
      prefix_lint_avg_score REAL NOT NULL DEFAULT 0,
      estimated_usd_saved REAL NOT NULL DEFAULT 0,
      updated_at_utc TEXT
    );
  `);

  const migratedRow = db.prepare("SELECT value FROM cas_meta WHERE key = 'legacy_json_migrated'").get();
  if (migratedRow?.value === '1') {
    return;
  }

  const entryCount = Number(db.prepare('SELECT COUNT(*) AS cnt FROM cas_entries').get()?.cnt || 0);
  if (entryCount === 0) {
    const legacyCas = readLegacyJsonSync(path.join(dataDir, LEGACY_CAS_FILENAME));
    if (Array.isArray(legacyCas?.entries) && legacyCas.entries.length > 0) {
      const nowMs = Date.now();
      const stmt = db.prepare(`
        INSERT OR IGNORE INTO cas_entries (
          provider_id, key, value_json, tokens, hits, created_at_ms, last_hit_at_ms, expires_at_ms
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const e of legacyCas.entries) {
        if (!e || typeof e.key !== 'string') continue;
        const expiresAt = Number(e.expiresAtMs || 0);
        if (expiresAt > 0 && expiresAt <= nowMs) continue;
        const prov = String(e.providerId || 'global').toLowerCase();
        const serialized = typeof e.value === 'string' ? e.value : JSON.stringify(e.value ?? null);
        const explicitTok = parseExplicitTokens(e.tokens);
        const tok = explicitTok !== null ? explicitTok : estimateTokens(serialized);
        stmt.run(
          prov,
          e.key,
          JSON.stringify(e.value ?? null),
          tok,
          Math.max(0, Number(e.hits) || 0),
          Number(e.createdAtMs) || nowMs,
          Number(e.lastHitAtMs) || nowMs,
          expiresAt > 0 ? expiresAt : nowMs + DEFAULT_CAS_TTL_MS,
        );
      }
    }
  }

  const statsCount = Number(db.prepare('SELECT COUNT(*) AS cnt FROM cas_stats').get()?.cnt || 0);
  if (statsCount === 0) {
    const legacyStats = readLegacyJsonSync(path.join(dataDir, LEGACY_STATS_FILENAME));
    if (legacyStats && legacyStats.byAgent && typeof legacyStats.byAgent === 'object') {
      const stmt = db.prepare(`
        INSERT OR IGNORE INTO cas_stats (
          provider_id, cas_hits, cas_misses, cas_tokens_saved,
          compression_runs, compression_tokens_saved,
          prefix_lint_runs, prefix_lint_score_sum, prefix_lint_avg_score,
          estimated_usd_saved, updated_at_utc
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const [pid, row] of Object.entries(legacyStats.byAgent)) {
        if (!row || typeof row !== 'object') continue;
        stmt.run(
          String(pid || 'unknown').toLowerCase(),
          Math.max(0, Number(row.casHits) || 0),
          Math.max(0, Number(row.casMisses) || 0),
          Math.max(0, Number(row.casTokensSaved) || 0),
          Math.max(0, Number(row.compressionRuns) || 0),
          Math.max(0, Number(row.compressionTokensSaved) || 0),
          Math.max(0, Number(row.prefixLintRuns) || 0),
          Number(row.prefixLintScoreSum) || 0,
          Number(row.prefixLintAvgScore) || 0,
          Number(row.estimatedUsdSaved) || 0,
          legacyStats.updatedAtUtc || null,
        );
      }
    }
  }

  db.prepare("INSERT INTO cas_meta (key, value) VALUES ('legacy_json_migrated', '1') ON CONFLICT(key) DO UPDATE SET value = excluded.value").run();
}

async function ensureCasInitialized(db, resolvedDir, dbPath) {
  const needsInit = !initializedCasDbs.has(dbPath)
    || !db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'cas_meta'").get();
  if (!needsInit) return;
  await runWithBusyRetryAsync(() => {
    db.exec('PRAGMA journal_mode = WAL;');
    db.exec('BEGIN IMMEDIATE;');
    try {
      initCasSchemaAndMigrate(db, resolvedDir);
      db.exec('COMMIT;');
    } catch (err) {
      try { db.exec('ROLLBACK;'); } catch { /* ignore */ }
      throw err;
    }
  });
  initializedCasDbs.add(dbPath);
}

function registerPoolExitHook() {
  if (poolExitHookRegistered) return;
  poolExitHookRegistered = true;
  process.once('exit', () => {
    closeCasDbPool();
  });
}

function closePoolEntry(entry, { force = false } = {}) {
  if (!entry) return;
  entry.retired = true;
  if (entry.idleTimer) {
    clearTimeout(entry.idleTimer);
    entry.idleTimer = null;
  }
  if (casDbPool.get(entry.dbPath) === entry) {
    casDbPool.delete(entry.dbPath);
  }
  if (force || entry.refs === 0) {
    if (entry.db) {
      try { entry.db.close(); } catch { /* ignore */ }
      entry.db = null;
    }
  }
}

export function closeCasDbPool(dataDir = '') {
  if (dataDir) {
    const targetPath = path.join(path.resolve(String(dataDir)), CAS_DB_FILENAME);
    const entry = casDbPool.get(targetPath);
    if (entry) closePoolEntry(entry);
    return;
  }
  for (const entry of [...casDbPool.values()]) {
    closePoolEntry(entry);
  }
}

function resolveDefaultIdleCloseMs(override) {
  if (override !== undefined && override !== null && Number.isFinite(Number(override))) {
    return Math.max(0, Math.floor(Number(override)));
  }
  return process.env.NODE_TEST_CONTEXT ? 0 : DEFAULT_CAS_IDLE_CLOSE_MS;
}

async function acquirePooledCasDb(dataDir, { createIfMissing = true, idleCloseMs = undefined } = {}) {
  const resolvedDir = path.resolve(String(dataDir));
  const dbPath = path.join(resolvedDir, CAS_DB_FILENAME);
  const ttlMs = resolveDefaultIdleCloseMs(idleCloseMs);

  // Serialize concurrent cold opens/init per dbPath to avoid duplicate handles & Windows EBUSY leaks.
  const prevAcquire = pendingCasAcquires.get(dbPath) || Promise.resolve();
  let releaseAcquire;
  const myTurn = new Promise((resolve) => { releaseAcquire = resolve; });
  const tail = prevAcquire.then(() => myTurn, () => myTurn);
  pendingCasAcquires.set(dbPath, tail);

  await prevAcquire;
  try {
    let entry = casDbPool.get(dbPath);
    if (entry && entry.db && !entry.retired) {
      if (entry.idleTimer) {
        clearTimeout(entry.idleTimer);
        entry.idleTimer = null;
      }
      if (!createIfMissing || entry.readWrite) {
        entry.refs += 1;
        entry.idleCloseMs = Math.max(entry.idleCloseMs, ttlMs);
        if (createIfMissing) {
          try {
            await ensureCasInitialized(entry.db, resolvedDir, dbPath);
          } catch (err) {
            releasePooledCasDb(entry);
            throw err;
          }
        }
        return entry;
      }
      // Upgrade idle read-only pooled handle to read-write; retire cleanly if still referenced.
      closePoolEntry(entry);
    }

    if (!createIfMissing && !fs.existsSync(dbPath)) {
      return null;
    }
    if (createIfMissing) {
      fs.mkdirSync(resolvedDir, { recursive: true });
    }
    const db = new DatabaseSync(dbPath, { readOnly: !createIfMissing });
    try {
      await runWithBusyRetryAsync(() => {
        db.exec(`PRAGMA busy_timeout = ${CAS_BUSY_STEP_TIMEOUT_MS};`);
        if (createIfMissing) {
          db.exec('PRAGMA synchronous = NORMAL;');
        }
      });
      if (createIfMissing) {
        await ensureCasInitialized(db, resolvedDir, dbPath);
      }
    } catch (err) {
      try { db.close(); } catch { /* ignore */ }
      throw err;
    }
    entry = {
      db,
      dbPath,
      readWrite: createIfMissing,
      refs: 1,
      retired: false,
      idleCloseMs: ttlMs,
      idleTimer: null,
    };
    if (ttlMs > 0) {
      registerPoolExitHook();
      casDbPool.set(dbPath, entry);
    }
    return entry;
  } finally {
    releaseAcquire();
    if (pendingCasAcquires.get(dbPath) === tail) pendingCasAcquires.delete(dbPath);
  }
}

function releasePooledCasDb(entry) {
  if (!entry) return;
  entry.refs = Math.max(0, entry.refs - 1);
  if (entry.refs > 0) return;
  const inPool = casDbPool.get(entry.dbPath) === entry;
  if (entry.retired || !inPool || entry.idleCloseMs <= 0) {
    closePoolEntry(entry, { force: true });
    return;
  }
  if (entry.idleTimer) clearTimeout(entry.idleTimer);
  entry.idleTimer = setTimeout(() => {
    if (entry.refs === 0) closePoolEntry(entry, { force: true });
  }, entry.idleCloseMs);
  entry.idleTimer.unref?.();
}

async function withCasDb(dataDir, fn, { createIfMissing = true, idleCloseMs = undefined } = {}) {
  const entry = await acquirePooledCasDb(dataDir, { createIfMissing, idleCloseMs });
  if (!entry) return null;
  try {
    return await fn(entry.db, entry.dbPath);
  } finally {
    releasePooledCasDb(entry);
  }
}

async function withImmediateCasTx(db, fn) {
  return runWithBusyRetryAsync(() => {
    db.exec('BEGIN IMMEDIATE;');
    try {
      const result = fn();
      db.exec('COMMIT;');
      return result;
    } catch (err) {
      try { db.exec('ROLLBACK;'); } catch { /* ignore */ }
      throw err;
    }
  });
}

function emptyStats() {
  return {
    schemaVersion: 1,
    updatedAtUtc: null,
    byAgent: {},
  };
}

function rowToAgentStat(r) {
  return {
    casHits: Number(r.cas_hits) || 0,
    casMisses: Number(r.cas_misses) || 0,
    casTokensSaved: Number(r.cas_tokens_saved) || 0,
    compressionRuns: Number(r.compression_runs) || 0,
    compressionTokensSaved: Number(r.compression_tokens_saved) || 0,
    prefixLintRuns: Number(r.prefix_lint_runs) || 0,
    prefixLintScoreSum: Number(r.prefix_lint_score_sum) || 0,
    prefixLintAvgScore: Number(r.prefix_lint_avg_score) || 0,
    estimatedUsdSaved: Number(r.estimated_usd_saved) || 0,
  };
}

export async function readCacheEngineStats(store) {
  if (!store?.roots?.dataDir) return { ...emptyStats(), entriesCount: 0 };
  const dataDir = store.roots.dataDir;
  const dbPath = path.join(path.resolve(String(dataDir)), CAS_DB_FILENAME);
  if (fs.existsSync(dbPath)) {
    const out = await withCasDb(dataDir, (db) => {
      const hasStats = db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'cas_stats'").get();
      const hasEntries = db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'cas_entries'").get();
      if (!hasStats || !hasEntries) return null;
      const rows = db.prepare('SELECT * FROM cas_stats').all();
      const byAgent = {};
      let updatedAtUtc = null;
      for (const r of rows) {
        byAgent[r.provider_id] = rowToAgentStat(r);
        if (r.updated_at_utc && (!updatedAtUtc || r.updated_at_utc > updatedAtUtc)) {
          updatedAtUtc = r.updated_at_utc;
        }
      }
      const entriesCount = Number(db.prepare('SELECT COUNT(*) AS cnt FROM cas_entries WHERE expires_at_ms > ?').get(Date.now())?.cnt || 0);
      return { schemaVersion: 1, updatedAtUtc, byAgent, entriesCount };
    }, { createIfMissing: false });
    if (out) return out;
  }

  const legacyStats = readLegacyJsonSync(path.join(dataDir, LEGACY_STATS_FILENAME));
  const legacyCas = readLegacyJsonSync(path.join(dataDir, LEGACY_CAS_FILENAME));
  const safeStats = legacyStats && typeof legacyStats.byAgent === 'object' ? legacyStats : emptyStats();
  const entriesCount = Array.isArray(legacyCas?.entries) ? legacyCas.entries.length : 0;
  return { ...safeStats, entriesCount };
}

function recordStatInTx(db, {
  providerId = 'global',
  kind = 'cas_hit',
  tokensSaved = 0,
  usdSaved = 0,
  lintScore = null,
} = {}) {
  const pid = String(providerId || 'unknown').toLowerCase();
  const tok = Math.max(0, Math.round(Number(tokensSaved) || 0));
  const usd = Math.max(0, Number(usdSaved) || 0);
  const nowIso = new Date().toISOString();
  const existing = db.prepare('SELECT * FROM cas_stats WHERE provider_id = ?').get(pid);
  const next = existing ? rowToAgentStat(existing) : {
    casHits: 0,
    casMisses: 0,
    casTokensSaved: 0,
    compressionRuns: 0,
    compressionTokensSaved: 0,
    prefixLintRuns: 0,
    prefixLintScoreSum: 0,
    prefixLintAvgScore: 0,
    estimatedUsdSaved: 0,
  };

  if (kind === 'cas_hit') {
    next.casHits += 1;
    next.casTokensSaved += tok;
  } else if (kind === 'cas_miss') {
    next.casMisses += 1;
  } else if (kind === 'compression') {
    next.compressionRuns += 1;
    next.compressionTokensSaved += tok;
  } else if (kind === 'prefix_lint' && Number.isFinite(Number(lintScore))) {
    next.prefixLintRuns += 1;
    next.prefixLintScoreSum += Number(lintScore);
    next.prefixLintAvgScore = Math.round((next.prefixLintScoreSum / next.prefixLintRuns) * 10) / 10;
  }
  next.estimatedUsdSaved = Math.round((next.estimatedUsdSaved + usd) * 10000) / 10000;

  db.prepare(`
    INSERT INTO cas_stats (
      provider_id, cas_hits, cas_misses, cas_tokens_saved,
      compression_runs, compression_tokens_saved,
      prefix_lint_runs, prefix_lint_score_sum, prefix_lint_avg_score,
      estimated_usd_saved, updated_at_utc
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(provider_id) DO UPDATE SET
      cas_hits = excluded.cas_hits,
      cas_misses = excluded.cas_misses,
      cas_tokens_saved = excluded.cas_tokens_saved,
      compression_runs = excluded.compression_runs,
      compression_tokens_saved = excluded.compression_tokens_saved,
      prefix_lint_runs = excluded.prefix_lint_runs,
      prefix_lint_score_sum = excluded.prefix_lint_score_sum,
      prefix_lint_avg_score = excluded.prefix_lint_avg_score,
      estimated_usd_saved = excluded.estimated_usd_saved,
      updated_at_utc = excluded.updated_at_utc
  `).run(
    pid,
    next.casHits,
    next.casMisses,
    next.casTokensSaved,
    next.compressionRuns,
    next.compressionTokensSaved,
    next.prefixLintRuns,
    next.prefixLintScoreSum,
    next.prefixLintAvgScore,
    next.estimatedUsdSaved,
    nowIso,
  );
  return nowIso;
}

export async function recordLocalCacheSaving(store, opts = {}) {
  if (!store?.roots?.dataDir) return null;
  return withCasDb(store.roots.dataDir, (db) => withImmediateCasTx(db, () => {
    const nowIso = recordStatInTx(db, opts);
    const rows = db.prepare('SELECT * FROM cas_stats').all();
    const byAgent = {};
    for (const r of rows) {
      byAgent[r.provider_id] = rowToAgentStat(r);
    }
    return { schemaVersion: 1, updatedAtUtc: nowIso, byAgent };
  }));
}

/**
 * Deterministic SHA-256 Content-Addressed Cache backed by indexed node:sqlite
 * with non-blocking async busy retry, idle-TTL pooling, LRU eviction, and TTL expiry.
 */
export class LocalCasCache {
  constructor({
    store = null,
    maxEntries = DEFAULT_CAS_MAX_ENTRIES,
    ttlMs = DEFAULT_CAS_TTL_MS,
    mode = 'READ_WRITE',
    keepOpen = false,
    idleCloseMs = undefined,
  } = {}) {
    this.store = store;
    this.maxEntries = maxEntries;
    this.ttlMs = ttlMs;
    this.keepOpen = Boolean(keepOpen);
    this.idleCloseMs = idleCloseMs;
    this._db = null;
    this._dbPath = '';
    this._initPromise = null;
    this._shadowEntries = new Map();
    this._memEntries = new Map();
    this.mode = 'OFF';
    this.setMode(mode);
  }

  close() {
    const dataDir = this.store?.roots?.dataDir;
    if (this._db) {
      try { this._db.close(); } catch { /* ignore */ }
      this._db = null;
      this._dbPath = '';
    }
    if (dataDir) {
      closeCasDbPool(dataDir);
    }
  }

  async _withDb(fn, { createIfMissing = true } = {}) {
    const dataDir = this.store?.roots?.dataDir;
    if (!this.keepOpen) {
      return withCasDb(dataDir, fn, { createIfMissing, idleCloseMs: this.idleCloseMs });
    }
    const resolvedDir = path.resolve(String(dataDir));
    const dbPath = path.join(resolvedDir, CAS_DB_FILENAME);
    if (!createIfMissing && (!this._db || this._dbPath !== dbPath)) {
      return withCasDb(dataDir, fn, { createIfMissing: false, idleCloseMs: this.idleCloseMs });
    }
    if (!this._db || this._dbPath !== dbPath) {
      if (!this._initPromise) {
        this._initPromise = (async () => {
          if (this._db) {
            try { this._db.close(); } catch { /* ignore */ }
            this._db = null;
            this._dbPath = '';
          }
          fs.mkdirSync(resolvedDir, { recursive: true });
          const db = new DatabaseSync(dbPath);
          try {
            await runWithBusyRetryAsync(() => {
              db.exec(`PRAGMA busy_timeout = ${CAS_BUSY_STEP_TIMEOUT_MS};`);
              db.exec('PRAGMA synchronous = NORMAL;');
            });
            await ensureCasInitialized(db, resolvedDir, dbPath);
          } catch (err) {
            try { db.close(); } catch { /* ignore */ }
            throw err;
          }
          this._db = db;
          this._dbPath = dbPath;
        })().finally(() => {
          this._initPromise = null;
        });
      }
      await this._initPromise;
    }
    return fn(this._db, this._dbPath);
  }

  getMode() {
    return this.mode;
  }

  setMode(mode) {
    if (!CACHE_MODES.includes(mode)) {
      throw new Error(`ERR_CACHE_MODE_INVALID:${mode}`);
    }
    this.mode = mode;
    return this.mode;
  }

  emergencyOff() {
    this.mode = 'OFF';
    return this.mode;
  }

  get cacheFilePath() {
    if (!this.store?.roots?.dataDir) return '';
    return path.join(this.store.roots.dataDir, CAS_DB_FILENAME);
  }

  static makeKey({ prefixHash = '', action = 'run', payload = '' } = {}) {
    const serialized = typeof payload === 'string' ? payload : canonicalizeJson(payload);
    return sha256Hex(`${prefixHash}::${action}::${serialized}`);
  }

  _getInMemory(key, normProvider, nowMs) {
    for (const [k, e] of this._memEntries.entries()) {
      if (e.expiresAtMs && Number(e.expiresAtMs) <= nowMs) this._memEntries.delete(k);
    }
    let hitEntry = null;
    if (normProvider) {
      hitEntry = this._memEntries.get(`${normProvider}::${key}`) || null;
    } else {
      for (const e of this._memEntries.values()) {
        if (e.key === key && (!hitEntry || e.lastHitAtMs >= hitEntry.lastHitAtMs)) hitEntry = e;
      }
    }
    if (!hitEntry) return { hit: false, value: null, tokensSaved: 0, miss: true };
    if (this.mode !== 'READ_ONLY') {
      hitEntry.hits = (Number(hitEntry.hits) || 0) + 1;
      hitEntry.lastHitAtMs = nowMs;
      const scopedKey = `${hitEntry.providerId}::${hitEntry.key}`;
      this._memEntries.delete(scopedKey);
      this._memEntries.set(scopedKey, hitEntry);
    }
    const entryTokens = parseExplicitTokens(hitEntry.tokens);
    const clonedValue = structuredClone(hitEntry.value);
    const tokensSaved = entryTokens !== null ? entryTokens : estimateTokens(JSON.stringify(clonedValue ?? ''));
    return { hit: true, value: clonedValue, tokensSaved, entry: { ...hitEntry, value: clonedValue } };
  }

  async get({ key, providerId = null, usdPer1MTokens = 2.0, resolveInputRate, nowMs = Date.now() } = {}) {
    if (this.mode === 'OFF' || this.mode === 'WRITE_ONLY' || this.mode === 'SHADOW') {
      return { hit: false, value: null, tokensSaved: 0, skipped: `CACHE_MODE_${this.mode}` };
    }
    const normProvider = providerId && String(providerId).toLowerCase() !== 'global'
      ? String(providerId).toLowerCase()
      : null;

    const hasStore = Boolean(this.store?.roots?.dataDir);
    const isReadOnly = this.mode === 'READ_ONLY';
    const out = hasStore
      ? await this._withDb(async (db) => {
          if (isReadOnly) {
            const hasTable = db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'cas_entries'").get();
            if (!hasTable) return { hit: false, value: null, tokensSaved: 0, miss: true, statsRecorded: true };
          }
          const selectRow = () => (normProvider
            ? db.prepare('SELECT * FROM cas_entries WHERE provider_id = ? AND key = ? AND expires_at_ms > ?').get(normProvider, key, nowMs)
            : db.prepare('SELECT * FROM cas_entries WHERE key = ? AND expires_at_ms > ? ORDER BY last_hit_at_ms DESC LIMIT 1').get(key, nowMs));

          // Always perform plain WAL read first — zero BEGIN IMMEDIATE on cache lookups.
          const found = await runWithBusyRetryAsync(selectRow);
          let row = found || null;
          let statsRecorded = isReadOnly;

          if (!found) {
            if (!isReadOnly) {
              await withImmediateCasTx(db, () => {
                recordStatInTx(db, { providerId, kind: 'cas_miss' });
              });
              statsRecorded = true;
            }
          } else if (!isReadOnly) {
            row = await withImmediateCasTx(db, () => {
              const updated = db.prepare(`
                UPDATE cas_entries
                SET hits = hits + 1, last_hit_at_ms = ?
                WHERE provider_id = ? AND key = ? AND expires_at_ms > ?
                RETURNING *
              `).get(nowMs, found.provider_id, found.key, nowMs) || null;
              if (!updated) {
                recordStatInTx(db, { providerId, kind: 'cas_miss' });
                return null;
              }
              if (!resolveInputRate) {
                const expTok = parseExplicitTokens(updated.tokens);
                const tokSaved = expTok !== null ? expTok : estimateTokens(updated.value_json);
                const hitPid = updated.provider_id && updated.provider_id !== 'global' ? updated.provider_id : providerId;
                const savedUsd = (tokSaved * Math.max(0, Number(usdPer1MTokens) || 0)) / 1_000_000;
                recordStatInTx(db, { providerId: hitPid, kind: 'cas_hit', tokensSaved: tokSaved, usdSaved: savedUsd });
                updated.__statsRecorded = true;
                updated.__usdSaved = savedUsd;
              }
              return updated;
            });
            if (!row) statsRecorded = true;
          }

          if (!row) {
            return { hit: false, value: null, tokensSaved: 0, miss: true, statsRecorded };
          }
          let parsedValue = null;
          try {
            parsedValue = JSON.parse(row.value_json);
          } catch {
            parsedValue = row.value_json;
          }
          const explicitTokens = parseExplicitTokens(row.tokens);
          const tokensSaved = explicitTokens !== null ? explicitTokens : estimateTokens(row.value_json);
          return {
            hit: true,
            value: parsedValue,
            tokensSaved,
            statsRecorded: Boolean(row.__statsRecorded),
            usdSavedPre: row.__usdSaved,
            entry: {
              key: row.key,
              providerId: row.provider_id,
              value: parsedValue,
              tokens: explicitTokens,
              hits: Number(row.hits) || 0,
              createdAtMs: Number(row.created_at_ms) || nowMs,
              lastHitAtMs: Number(row.last_hit_at_ms) || nowMs,
              expiresAtMs: Number(row.expires_at_ms) || nowMs,
            },
          };
        }, { createIfMissing: !isReadOnly })
      : this._getInMemory(key, normProvider, nowMs);

    if (!out || out.miss) {
      if (hasStore && out && !out.statsRecorded && !isReadOnly) {
        await recordLocalCacheSaving(this.store, { providerId, kind: 'cas_miss' });
      }
      return { hit: false, value: null, tokensSaved: 0 };
    }
    if (out.statsRecorded) {
      return { hit: true, value: out.value, tokensSaved: out.tokensSaved, entry: out.entry, usdSaved: out.usdSavedPre };
    }
    const hitProvider = out.entry.providerId && out.entry.providerId !== 'global' ? out.entry.providerId : providerId;
    const rate = await resolveInputRate?.(hitProvider);
    const usdSaved = (out.tokensSaved * Math.max(0, Number(rate?.inputPer1M ?? usdPer1MTokens) || 0)) / 1_000_000;
    if (hasStore && this.mode !== 'READ_ONLY') {
      await recordLocalCacheSaving(this.store, {
        providerId: hitProvider,
        kind: 'cas_hit',
        tokensSaved: out.tokensSaved,
        usdSaved,
      });
    }
    return { hit: true, value: out.value, tokensSaved: out.tokensSaved, entry: out.entry, usdSaved, ...rate };
  }

  async put({ key, value, providerId = 'global', payloadType = 'artifact', tokens = null, ttlMs = this.ttlMs, nowMs = Date.now() } = {}) {
    if (this.mode === 'OFF' || this.mode === 'READ_ONLY') {
      return { ok: false, skipped: `CACHE_MODE_${this.mode}`, key, tokens: 0 };
    }
    const snapshotValue = assertCacheablePayload(value, { payloadType });
    const normProvider = String(providerId || 'global').toLowerCase();
    const serialized = typeof snapshotValue === 'string' ? snapshotValue : JSON.stringify(snapshotValue ?? '');
    if (Buffer.byteLength(serialized, 'utf8') > MAX_CAS_ENTRY_BYTES) {
      return { ok: false, skipped: 'CAS_ENTRY_TOO_LARGE', key, tokens: 0 };
    }
    const explicitTokens = parseExplicitTokens(tokens);
    const tokCount = explicitTokens !== null ? explicitTokens : estimateTokens(serialized);

    if (this.mode === 'SHADOW') {
      const scopedKey = `${normProvider}::${key}`;
      this._shadowEntries.set(scopedKey, { key, providerId: normProvider, value: snapshotValue, tokens: tokCount, createdAtMs: nowMs });
      return { ok: true, shadow: true, key, tokens: tokCount, entriesCount: this._shadowEntries.size };
    }

    const expiresAtMs = nowMs + Math.max(1000, Number(ttlMs) || this.ttlMs);
    if (!this.store?.roots?.dataDir) {
      for (const [k, e] of this._memEntries.entries()) {
        if (e.expiresAtMs && Number(e.expiresAtMs) <= nowMs) this._memEntries.delete(k);
      }
      const scopedKey = `${normProvider}::${key}`;
      this._memEntries.delete(scopedKey);
      this._memEntries.set(scopedKey, {
        key,
        providerId: normProvider,
        value: snapshotValue,
        tokens: tokCount,
        hits: 0,
        createdAtMs: nowMs,
        lastHitAtMs: nowMs,
        expiresAtMs,
      });
      while (this._memEntries.size > this.maxEntries) {
        const oldestKey = this._memEntries.keys().next().value;
        if (oldestKey === undefined) break;
        this._memEntries.delete(oldestKey);
      }
      return { ok: true, key, tokens: tokCount, entriesCount: this._memEntries.size };
    }

    const valueJson = JSON.stringify(snapshotValue ?? null);
    return this._withDb((db) => withImmediateCasTx(db, () => {
      db.prepare('DELETE FROM cas_entries WHERE expires_at_ms <= ?').run(nowMs);
      db.prepare(`
        INSERT INTO cas_entries (
          provider_id, key, value_json, tokens, hits, created_at_ms, last_hit_at_ms, expires_at_ms
        ) VALUES (?, ?, ?, ?, 0, ?, ?, ?)
        ON CONFLICT(provider_id, key) DO UPDATE SET
          value_json = excluded.value_json,
          tokens = excluded.tokens,
          hits = 0,
          created_at_ms = excluded.created_at_ms,
          last_hit_at_ms = excluded.last_hit_at_ms,
          expires_at_ms = excluded.expires_at_ms
      `).run(normProvider, key, valueJson, tokCount, nowMs, nowMs, expiresAtMs);

      const countRow = db.prepare('SELECT COUNT(*) AS cnt FROM cas_entries').get();
      let entriesCount = Number(countRow?.cnt || 0);
      if (entriesCount > this.maxEntries) {
        const overflow = entriesCount - this.maxEntries;
        const delRes = db.prepare(`
          DELETE FROM cas_entries
          WHERE (provider_id, key) IN (
            SELECT provider_id, key FROM cas_entries
            ORDER BY last_hit_at_ms ASC, created_at_ms ASC
            LIMIT ?
          )
        `).run(overflow);
        entriesCount = Math.max(0, entriesCount - Number(delRes?.changes || 0));
      }
      return { ok: true, key, tokens: tokCount, entriesCount };
    }));
  }

  async prune(nowMs = Date.now()) {
    if (this.mode === 'READ_ONLY') {
      return { ok: false, skipped: 'CACHE_MODE_READ_ONLY', entriesCount: 0 };
    }
    if (!this.store?.roots?.dataDir) {
      for (const [k, e] of this._memEntries.entries()) {
        if (e.expiresAtMs && Number(e.expiresAtMs) <= nowMs) this._memEntries.delete(k);
      }
      return { entriesCount: this._memEntries.size };
    }
    return this._withDb((db) => withImmediateCasTx(db, () => {
      db.prepare('DELETE FROM cas_entries WHERE expires_at_ms <= ?').run(nowMs);
      const entriesCount = Number(db.prepare('SELECT COUNT(*) AS cnt FROM cas_entries').get()?.cnt || 0);
      return { entriesCount };
    }));
  }

  async clear() {
    if (this.mode === 'READ_ONLY') {
      return { ok: false, skipped: 'CACHE_MODE_READ_ONLY' };
    }
    this._memEntries.clear();
    if (!this.store?.roots?.dataDir) return { ok: true };
    const dataDir = this.store.roots.dataDir;
    await this._withDb((db) => withImmediateCasTx(db, () => {
      db.exec('DELETE FROM cas_entries; DELETE FROM cas_stats;');
    }));
    closeCasDbPool(dataDir);
    for (const legacyName of [LEGACY_CAS_FILENAME, LEGACY_STATS_FILENAME]) {
      try {
        await fs.promises.unlink(path.join(dataDir, legacyName));
      } catch {
        // ignore missing legacy file
      }
    }
    return { ok: true };
  }
}
