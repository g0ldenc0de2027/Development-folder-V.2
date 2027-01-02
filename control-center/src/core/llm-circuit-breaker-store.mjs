import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { classifyLlmFailure, createLlmCircuitBreaker } from './llm-circuit-breaker.mjs';
import { hardenNtfsDaclSync } from './win-safe-io.mjs';

const DEFAULT_COOLDOWN_LADDER_MS = Object.freeze([60_000, 300_000, 1_800_000]);
const BREAKER_BUSY_TIMEOUT_MS = 2000;
const UNAVAILABLE_RETRY_MS = 5_000;
const initializedBreakerDbs = new Set();
const hardenedBreakerDbs = new Set();

export function resolveCircuitBreakerStatePath() {
  const override = String(process.env.DF_CIRCUIT_BREAKER_STATE_PATH || '').trim();
  if (override) return path.resolve(override);
  if (process.platform === 'win32') {
    const base = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    return path.join(base, 'df-control-center', 'llm-circuit-breaker.json');
  }
  return path.join(os.homedir(), '.local', 'share', 'df-control-center', 'llm-circuit-breaker.json');
}

function resolveSqlitePath(statePath) {
  const abs = path.resolve(String(statePath));
  if (/\.json$/i.test(abs)) return `${abs.slice(0, -5)}.sqlite`;
  return `${abs}.sqlite`;
}

function normalizeProviderKey(providerId) {
  return String(providerId || '').trim().toLowerCase() || 'unknown';
}

function normalizeLadder(cooldownLadderMs) {
  return Array.isArray(cooldownLadderMs) && cooldownLadderMs.length > 0
    ? cooldownLadderMs.map((ms) => Math.max(1000, Math.floor(Number(ms) || 60_000)))
    : [...DEFAULT_COOLDOWN_LADDER_MS];
}

function readLegacyJsonProviders(legacyJsonPath) {
  try {
    if (!legacyJsonPath || !fs.existsSync(legacyJsonPath)) return null;
    const raw = JSON.parse(fs.readFileSync(legacyJsonPath, 'utf8'));
    if (raw && typeof raw === 'object' && raw.providers && typeof raw.providers === 'object') {
      return raw.providers;
    }
  } catch {
    // Ignore corrupt legacy JSON; start clean
  }
  return null;
}

function hardenSidecarFilesIfPresent(dbPath) {
  if (process.platform !== 'win32') return;
  for (const suffix of ['-wal', '-shm']) {
    const sidecar = `${dbPath}${suffix}`;
    if (!fs.existsSync(sidecar)) continue;
    const aclRes = hardenNtfsDaclSync(sidecar, { isDir: false, strict: true, fresh: false });
    if (!aclRes?.ok) {
      throw new Error(`NTFS_ACL_HARDEN_FAILED:${suffix}:${aclRes?.error || 'UNKNOWN'}`);
    }
  }
}

function ensureDbFileHardenedBeforeOpen(dbPath) {
  const existed = fs.existsSync(dbPath);
  if (process.platform !== 'win32') return existed;

  if (!existed) {
    // Pre-create and harden empty DB file BEFORE SQLite writes schema/data.
    const fd = fs.openSync(dbPath, 'wx', 0o600);
    fs.closeSync(fd);
    const aclRes = hardenNtfsDaclSync(dbPath, { isDir: false, strict: true, fresh: true });
    if (!aclRes?.ok) {
      try { fs.rmSync(dbPath, { force: true }); } catch { /* ignore */ }
      throw new Error(`NTFS_ACL_HARDEN_FAILED:${aclRes?.error || 'UNKNOWN'}`);
    }
    hardenedBreakerDbs.add(dbPath);
    return false;
  }

  if (!hardenedBreakerDbs.has(dbPath)) {
    const aclRes = hardenNtfsDaclSync(dbPath, { isDir: false, strict: true, fresh: false });
    if (!aclRes?.ok) {
      throw new Error(`NTFS_ACL_HARDEN_FAILED:${aclRes?.error || 'UNKNOWN'}`);
    }
    hardenedBreakerDbs.add(dbPath);
  }
  return true;
}

function initBreakerSchemaAndMigrate(db, legacyJsonPath, nowMs) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS breaker_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS breaker_providers (
      provider_id TEXT PRIMARY KEY,
      fails INTEGER NOT NULL DEFAULT 0,
      trips INTEGER NOT NULL DEFAULT 0,
      open_until_ms INTEGER NOT NULL DEFAULT 0,
      generation INTEGER NOT NULL DEFAULT 0,
      last_kind TEXT NOT NULL DEFAULT '',
      last_reason TEXT NOT NULL DEFAULT '',
      updated_at_ms INTEGER NOT NULL DEFAULT 0
    );
  `);

  const migrated = db.prepare("SELECT value FROM breaker_meta WHERE key = 'legacy_json_migrated'").get();
  if (migrated?.value === '1') return;

  const legacyProviders = readLegacyJsonProviders(legacyJsonPath);
  if (legacyProviders) {
    const stmt = db.prepare(`
      INSERT OR IGNORE INTO breaker_providers (
        provider_id, fails, trips, open_until_ms, generation, last_kind, last_reason, updated_at_ms
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const [rawKey, entry] of Object.entries(legacyProviders)) {
      const key = String(rawKey || '').trim().toLowerCase();
      if (!key || !entry || typeof entry !== 'object') continue;
      const openUntilMs = Number(entry.openUntilMs || 0);
      const fails = Math.max(0, Math.floor(Number(entry.fails) || 0));
      const trips = Math.max(0, Math.floor(Number(entry.trips) || 0));
      const generation = Math.max(0, Math.floor(Number(entry.generation) || 0));
      const isOpen = Number.isFinite(openUntilMs) && openUntilMs > nowMs;
      // A3-043: Preserve closed rows that carry historical fails/trips/generation counters.
      if (!isOpen && fails === 0 && trips === 0 && generation === 0) continue;
      stmt.run(
        key,
        fails,
        trips,
        isOpen ? openUntilMs : 0,
        generation + 1,
        String(entry.lastKind || ''),
        String(entry.lastReason || ''),
        nowMs,
      );
    }
  }
  db.prepare("INSERT INTO breaker_meta (key, value) VALUES ('legacy_json_migrated', '1') ON CONFLICT(key) DO UPDATE SET value = excluded.value").run();
}

function withBreakerDb(dbPath, legacyJsonPath, fn, nowMs = Date.now(), { writeTx = false } = {}) {
  const dir = path.dirname(dbPath);
  fs.mkdirSync(dir, { recursive: true });
  const existed = ensureDbFileHardenedBeforeOpen(dbPath);
  const db = new DatabaseSync(dbPath);
  try {
    db.exec(`PRAGMA busy_timeout = ${BREAKER_BUSY_TIMEOUT_MS};`);
    db.exec('PRAGMA synchronous = NORMAL;');
    const needsInit = !existed
      || !initializedBreakerDbs.has(dbPath)
      || !db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'breaker_meta'").get();
    if (needsInit) {
      db.exec('PRAGMA journal_mode = WAL;');
      hardenSidecarFilesIfPresent(dbPath);
      db.exec('BEGIN IMMEDIATE;');
      try {
        initBreakerSchemaAndMigrate(db, legacyJsonPath, nowMs);
        db.exec('COMMIT;');
      } catch (err) {
        try { db.exec('ROLLBACK;'); } catch { /* ignore */ }
        throw err;
      }
      hardenSidecarFilesIfPresent(dbPath);
      initializedBreakerDbs.add(dbPath);
    }
    if (writeTx) {
      db.exec('BEGIN IMMEDIATE;');
      try {
        const result = fn(db);
        db.exec('COMMIT;');
        hardenSidecarFilesIfPresent(dbPath);
        return result;
      } catch (err) {
        try { db.exec('ROLLBACK;'); } catch { /* ignore */ }
        throw err;
      }
    }
    const result = fn(db);
    hardenSidecarFilesIfPresent(dbPath);
    return result;
  } finally {
    try { db.close(); } catch { /* ignore */ }
  }
}

function upsertProviderRow(db, row) {
  db.prepare(`
    INSERT INTO breaker_providers (
      provider_id, fails, trips, open_until_ms, generation, last_kind, last_reason, updated_at_ms
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(provider_id) DO UPDATE SET
      fails = excluded.fails,
      trips = excluded.trips,
      open_until_ms = excluded.open_until_ms,
      generation = excluded.generation,
      last_kind = excluded.last_kind,
      last_reason = excluded.last_reason,
      updated_at_ms = excluded.updated_at_ms
  `).run(
    row.provider_id,
    row.fails,
    row.trips,
    row.open_until_ms,
    row.generation,
    row.last_kind,
    row.last_reason,
    row.updated_at_ms,
  );
}

/**
 * Cross-process safe fail-closed LLM circuit breaker backed by node:sqlite WAL + BEGIN IMMEDIATE
 * per-provider UPSERTs, monotonic generation tombstones, one-time legacy JSON migration,
 * and pre-open NTFS DACL hardening (IMP-0352).
 */
export function createPersistentLlmCircuitBreaker({
  statePath = '',
  cooldownLadderMs = undefined,
  nowFn = Date.now,
} = {}) {
  const resolvedJsonPath = statePath ? path.resolve(statePath) : resolveCircuitBreakerStatePath();
  const dbPath = resolveSqlitePath(resolvedJsonPath);
  const ladder = normalizeLadder(cooldownLadderMs);
  const fallbackBreaker = createLlmCircuitBreaker({ cooldownLadderMs: ladder });
  const lastKnownGenerations = new Map();
  const fallbackGenerations = new Map();
  const seenCleanProviders = new Set();
  let lastPersistError = '';

  function observeGen(key, gen) {
    const clean = Math.max(0, Math.floor(Number(gen) || 0));
    const prev = lastKnownGenerations.get(key) || 0;
    if (clean > prev) lastKnownGenerations.set(key, clean);
    return Math.max(prev, clean, fallbackGenerations.get(key) || 0);
  }

  function runChecked(fn, ts, opts) {
    try {
      const value = withBreakerDb(dbPath, resolvedJsonPath, fn, ts, opts);
      lastPersistError = '';
      return { ok: true, value };
    } catch (err) {
      lastPersistError = String(err?.message || err).slice(0, 160);
      return { ok: false, error: lastPersistError };
    }
  }

  // Eagerly initialize & migrate legacy JSON without deleting historical generation/escalation rows.
  const initTs = nowFn();
  runChecked(() => undefined, initTs, { writeTx: false });

  function getGeneration(providerId) {
    const key = normalizeProviderKey(providerId);
    const ts = nowFn();
    const res = runChecked((db) => {
      const row = db.prepare('SELECT generation FROM breaker_providers WHERE provider_id = ?').get(key);
      return row ? Math.max(0, Math.floor(Number(row.generation) || 0)) : 0;
    }, ts, { writeTx: false });
    if (res.ok) return observeGen(key, res.value);
    return Math.max(lastKnownGenerations.get(key) || 0, fallbackGenerations.get(key) || 0, fallbackBreaker.getGeneration(key));
  }

  function canExecute(providerId, nowMs = nowFn()) {
    const ts = Number.isFinite(Number(nowMs)) ? Number(nowMs) : 0;
    const key = normalizeProviderKey(providerId);
    const res = runChecked((db) => {
      const row = db.prepare('SELECT * FROM breaker_providers WHERE provider_id = ?').get(key);
      const gen = row ? observeGen(key, row.generation) : observeGen(key, 0);
      if (row && Number(row.open_until_ms) > ts) {
        return {
          allowed: false,
          generation: gen,
          retryAfterMs: Math.max(0, Number(row.open_until_ms) - ts),
          openUntilMs: Number(row.open_until_ms),
          lastKind: String(row.last_kind || ''),
          lastReason: String(row.last_reason || ''),
        };
      }
      return {
        allowed: true,
        generation: gen,
        retryAfterMs: 0,
        openUntilMs: 0,
        lastKind: row ? String(row.last_kind || '') : '',
        lastReason: row ? String(row.last_reason || '') : '',
      };
    }, ts, { writeTx: false });

    if (!res.ok) {
      // Fail closed when persistent circuit breaker storage is unavailable.
      return {
        allowed: false,
        unavailable: true,
        dbError: res.error,
        generation: Math.max(lastKnownGenerations.get(key) || 0, fallbackGenerations.get(key) || 0),
        retryAfterMs: UNAVAILABLE_RETRY_MS,
        openUntilMs: ts + UNAVAILABLE_RETRY_MS,
        lastKind: 'STORAGE_UNAVAILABLE',
        lastReason: 'CIRCUIT_BREAKER_STORE_UNAVAILABLE',
      };
    }

    const fbGate = fallbackBreaker.canExecute(key, ts);
    if (!fbGate.allowed && res.value.allowed) {
      return {
        ...fbGate,
        generation: Math.max(res.value.generation, fallbackGenerations.get(key) || 0),
        persisted: false,
      };
    }
    if (res.value.allowed) seenCleanProviders.add(key);
    return res.value;
  }

  function recordFailure(providerId, failureInfo = {}, nowMs = nowFn()) {
    const ts = Number.isFinite(Number(nowMs)) ? Number(nowMs) : 0;
    const key = normalizeProviderKey(providerId);

    const res = runChecked((db) => {
      const existing = db.prepare('SELECT * FROM breaker_providers WHERE provider_id = ?').get(key);
      const txBreaker = createLlmCircuitBreaker({ cooldownLadderMs: ladder });
      if (existing && Number(existing.open_until_ms) > ts) {
        txBreaker.hydrateState({
          providers: {
            [key]: {
              fails: existing.fails,
              trips: existing.trips,
              openUntilMs: existing.open_until_ms,
              generation: Math.max(0, Number(existing.generation) - 1),
              lastKind: existing.last_kind,
              lastReason: existing.last_reason,
            },
          },
        }, ts);
      }
      const tr = txBreaker.recordFailure(key, failureInfo, ts);
      const cur = existing ? {
        provider_id: key,
        fails: Math.max(0, Math.floor(Number(existing.fails) || 0)),
        trips: Math.max(0, Math.floor(Number(existing.trips) || 0)),
        open_until_ms: Number(existing.open_until_ms) || 0,
        generation: Math.max(0, Math.floor(Number(existing.generation) || 0)),
        last_kind: tr.classification.kind,
        last_reason: tr.classification.reason,
        updated_at_ms: ts,
      } : {
        provider_id: key,
        fails: 0,
        trips: 0,
        open_until_ms: 0,
        generation: 0,
        last_kind: tr.classification.kind,
        last_reason: tr.classification.reason,
        updated_at_ms: ts,
      };

      if (!tr.tripped) {
        upsertProviderRow(db, cur);
        return {
          providerId: key,
          tripped: false,
          escalated: false,
          generation: cur.generation,
          classification: tr.classification,
          openUntilMs: cur.open_until_ms,
          trips: cur.trips,
          persisted: true,
        };
      }

      // Preserve monotonic escalation ladder across expired cooldowns.
      const prevTrips = cur.trips;
      cur.fails += 1;
      cur.trips += 1;
      cur.generation = Math.max(cur.generation, fallbackGenerations.get(key) || 0) + 1;
      observeGen(key, cur.generation);
      const cooldown = prevTrips > 0
        ? ladder[Math.min(cur.trips - 1, ladder.length - 1)]
        : tr.cooldownMs;
      cur.open_until_ms = ts + cooldown;
      seenCleanProviders.delete(key);
      upsertProviderRow(db, cur);
      return {
        providerId: key,
        tripped: true,
        escalated: cur.trips > 1,
        generation: cur.generation,
        cooldownMs: cooldown,
        openUntilMs: cur.open_until_ms,
        trips: cur.trips,
        classification: tr.classification,
        persisted: true,
      };
    }, ts, { writeTx: true });

    if (!res.ok) {
      // Preserve failures locally with monotonic generation above last known persistent generation.
      const fbRes = fallbackBreaker.recordFailure(key, failureInfo, ts);
      const baseGen = Math.max(lastKnownGenerations.get(key) || 0, fallbackGenerations.get(key) || 0);
      const nextGen = fbRes.tripped ? baseGen + 1 : baseGen;
      fallbackGenerations.set(key, nextGen);
      if (fbRes.tripped) seenCleanProviders.delete(key);
      return { ...fbRes, generation: nextGen, persisted: false, dbError: res.error };
    }
    return res.value;
  }

  function recordSuccess(providerId, expectedGeneration = null) {
    const key = normalizeProviderKey(providerId);
    const ts = nowFn();
    const res = runChecked((db) => {
      const existing = db.prepare('SELECT generation FROM breaker_providers WHERE provider_id = ?').get(key);
      const currentGen = Math.max(
        existing ? Math.max(0, Math.floor(Number(existing.generation) || 0)) : 0,
        lastKnownGenerations.get(key) || 0,
        fallbackGenerations.get(key) || 0,
      );
      if (expectedGeneration !== null && Number.isInteger(expectedGeneration) && expectedGeneration !== currentGen) {
        return false;
      }
      const nextGen = currentGen + 1;
      upsertProviderRow(db, {
        provider_id: key,
        fails: 0,
        trips: 0,
        open_until_ms: 0,
        generation: nextGen,
        last_kind: '',
        last_reason: '',
        updated_at_ms: ts,
      });
      observeGen(key, nextGen);
      fallbackGenerations.delete(key);
      seenCleanProviders.add(key);
      fallbackBreaker.reset(key);
      return true;
    }, ts, { writeTx: true });
    return res.ok ? res.value : false;
  }

  function getSnapshot(nowMs = nowFn()) {
    const ts = Number.isFinite(Number(nowMs)) ? Number(nowMs) : 0;
    const fbSnap = fallbackBreaker.getSnapshot(ts);
    const res = runChecked((db) => {
      const rows = db.prepare('SELECT * FROM breaker_providers').all();
      const out = {};
      for (const row of rows) {
        const key = String(row.provider_id);
        const openUntil = Number(row.open_until_ms) || 0;
        const isOpen = openUntil > ts;
        if (!isOpen && !seenCleanProviders.has(key)) continue;
        out[key] = {
          open: isOpen,
          retryAfterMs: isOpen ? openUntil - ts : 0,
          openUntilMs: openUntil,
          fails: Number(row.fails) || 0,
          trips: Number(row.trips) || 0,
          lastKind: String(row.last_kind || ''),
          lastReason: String(row.last_reason || ''),
        };
      }
      for (const key of seenCleanProviders) {
        if (!out[key]) {
          out[key] = {
            open: false,
            retryAfterMs: 0,
            openUntilMs: 0,
            fails: 0,
            trips: 0,
            lastKind: '',
            lastReason: '',
          };
        }
      }
      return out;
    }, ts, { writeTx: false });

    const merged = res.ok ? res.value : {};
    for (const [k, v] of Object.entries(fbSnap)) {
      if (v.open && !merged[k]?.open) merged[k] = v;
    }
    if (!res.ok) {
      Object.defineProperty(merged, '_storeError', { value: res.error || 'BREAKER_DB_READ_FAILED', enumerable: true });
      Object.defineProperty(merged, 'degraded', { value: true, enumerable: true });
    }
    return merged;
  }

  function reset(providerId = '') {
    const ts = nowFn();
    fallbackBreaker.reset(providerId);
    runChecked((db) => {
      if (!providerId) {
        // Generation-incrementing tombstones prevent stale successes from clearing future trips.
        db.prepare(`
          UPDATE breaker_providers
          SET fails = 0, trips = 0, open_until_ms = 0, generation = generation + 1,
              last_kind = '', last_reason = '', updated_at_ms = ?
        `).run(ts);
        seenCleanProviders.clear();
      } else {
        const key = normalizeProviderKey(providerId);
        const existing = db.prepare('SELECT generation FROM breaker_providers WHERE provider_id = ?').get(key);
        const nextGen = (existing ? Math.max(0, Math.floor(Number(existing.generation) || 0)) : 0) + 1;
        upsertProviderRow(db, {
          provider_id: key,
          fails: 0,
          trips: 0,
          open_until_ms: 0,
          generation: nextGen,
          last_kind: '',
          last_reason: '',
          updated_at_ms: ts,
        });
        seenCleanProviders.delete(key);
      }
    }, ts, { writeTx: true });
  }

  function exportState(nowMs = nowFn()) {
    const ts = Number.isFinite(Number(nowMs)) ? Number(nowMs) : 0;
    const res = runChecked((db) => {
      const rows = db.prepare('SELECT * FROM breaker_providers').all();
      const providers = {};
      for (const row of rows) {
        const openUntil = Number(row.open_until_ms) || 0;
        const fails = Number(row.fails) || 0;
        if (openUntil > ts || fails > 0) {
          providers[row.provider_id] = {
            fails,
            trips: Number(row.trips) || 0,
            openUntilMs: openUntil,
            generation: Number(row.generation) || 0,
            lastKind: String(row.last_kind || ''),
            lastReason: String(row.last_reason || ''),
          };
        }
      }
      return { schemaVersion: 1, savedAtMs: ts, providers };
    }, ts, { writeTx: false });
    return res.ok ? res.value : fallbackBreaker.exportState(ts);
  }

  function hydrateState(saved, nowMs = nowFn()) {
    const ts = Number.isFinite(Number(nowMs)) ? Number(nowMs) : 0;
    const providers = saved && typeof saved === 'object' && saved.providers && typeof saved.providers === 'object'
      ? saved.providers
      : null;
    if (!providers) return { restoredCount: 0, prunedCount: 0 };
    const res = runChecked((db) => {
      let restoredCount = 0;
      let prunedCount = 0;
      for (const [rawKey, entry] of Object.entries(providers)) {
        const key = String(rawKey || '').trim().toLowerCase();
        if (!key || !entry || typeof entry !== 'object') {
          prunedCount += 1;
          continue;
        }
        const openUntilMs = Number(entry.openUntilMs || 0);
        if (!Number.isFinite(openUntilMs) || openUntilMs <= ts) {
          prunedCount += 1;
          continue;
        }
        const cur = db.prepare('SELECT generation FROM breaker_providers WHERE provider_id = ?').get(key);
        const curGen = cur ? Math.max(0, Math.floor(Number(cur.generation) || 0)) : 0;
        const nextGen = Math.max(curGen, Math.max(0, Math.floor(Number(entry.generation) || 0))) + 1;
        upsertProviderRow(db, {
          provider_id: key,
          fails: Math.max(0, Math.floor(Number(entry.fails) || 0)),
          trips: Math.max(0, Math.floor(Number(entry.trips) || 0)),
          open_until_ms: openUntilMs,
          generation: nextGen,
          last_kind: String(entry.lastKind || ''),
          last_reason: String(entry.lastReason || ''),
          updated_at_ms: ts,
        });
        seenCleanProviders.delete(key);
        restoredCount += 1;
      }
      return { restoredCount, prunedCount };
    }, ts, { writeTx: true });
    return res.ok ? res.value : fallbackBreaker.hydrateState(saved, ts);
  }

  function flush(ts = nowFn()) {
    const res = runChecked((db) => {
      db.prepare('SELECT 1 AS ok FROM breaker_meta LIMIT 1').get();
      return true;
    }, ts, { writeTx: true });
    return res.ok;
  }

  return {
    statePath: resolvedJsonPath,
    dbPath,
    getGeneration,
    canExecute,
    recordFailure,
    recordSuccess,
    getSnapshot,
    reset,
    exportState,
    hydrateState,
    flush,
    getLastPersistError: () => lastPersistError,
  };
}

let cachedSingleton = null;
let cachedSingletonPath = '';

export function getPersistentLlmCircuitBreaker({ statePath = '' } = {}) {
  const hasExplicitPath = Boolean(statePath || String(process.env.DF_CIRCUIT_BREAKER_STATE_PATH || '').trim());
  const inNodeTest = Boolean(process.env.NODE_TEST_CONTEXT);
  if (inNodeTest && !hasExplicitPath) {
    if (!cachedSingleton || cachedSingletonPath !== '__node_test_memory__') {
      cachedSingleton = createPersistentLlmCircuitBreaker({
        statePath: path.join(os.tmpdir(), `df-cb-test-${process.pid}`, 'llm-circuit-breaker.json'),
      });
      cachedSingletonPath = '__node_test_memory__';
    }
    return cachedSingleton;
  }
  const target = statePath ? path.resolve(statePath) : resolveCircuitBreakerStatePath();
  if (!cachedSingleton || cachedSingletonPath !== target) {
    cachedSingleton = createPersistentLlmCircuitBreaker({ statePath: target });
    cachedSingletonPath = target;
  }
  return cachedSingleton;
}
