import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { SCHEMA_SQL, SCHEMA_VERSION } from './schema.mjs';

const activeTxs = new WeakSet();

const CLOUD_SYNC_SEGMENTS = Object.freeze([
  'onedrive',
  'dropbox',
  'google drive',
  'googledrive',
  'icloud',
  'icloud drive',
  'yandexdisk',
  'yandex.disk',
  'box sync'
]);

/**
 * Structured domain error for ARBITER ledger and state-machine invariants.
 */
export class ArbiterError extends Error {
  /**
   * @param {string} code
   * @param {number} statusCode
   * @param {string} message
   * @param {Record<string, unknown>} [details]
   */
  constructor(code, statusCode, message, details = {}) {
    super(message);
    this.name = 'ArbiterError';
    this.code = code;
    this.statusCode = statusCode;
    this.details = details;
  }

  toJSON() {
    return {
      error: {
        code: this.code,
        statusCode: this.statusCode,
        message: this.message,
        details: this.details
      }
    };
  }
}

/**
 * Deterministic canonical JSON serialization (sorted object keys) for SHA-256 event hashing.
 * @param {unknown} value
 * @returns {string}
 */
export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  }
  const keys = Object.keys(value).sort();
  const entries = [];
  for (const key of keys) {
    const val = value[key];
    if (val === undefined) continue;
    entries.push(`${JSON.stringify(key)}:${canonicalJson(val)}`);
  }
  return `{${entries.join(',')}}`;
}

/**
 * Computes SHA-256 hex digest of an input UTF-8 string.
 * @param {string} text
 * @returns {string}
 */
export function sha256Hex(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

/**
 * Computes canonical SHA-256 digest of a task/dispatch card for tamper-evident permit binding.
 * @param {unknown} card
 * @returns {string}
 */
export function computeCardHash(card) {
  return sha256Hex(canonicalJson(card ?? {}));
}

/**
 * Guards against placing SQLite WAL files inside cloud-synced folders that corrupt WAL/SHM.
 * @param {string} dbPath
 * @returns {string}
 */
export function assertSafeLedgerPath(dbPath) {
  if (typeof dbPath !== 'string' || dbPath.trim().length === 0) {
    throw new ArbiterError('ERR_INVALID_DB_PATH', 400, 'Ledger DB path must be a non-empty string.');
  }
  const trimmed = dbPath.trim();
  if (trimmed === ':memory:') {
    return trimmed;
  }
  const resolved = path.resolve(trimmed);
  const segments = resolved.split(/[\\/]+/).filter(Boolean).map((s) => s.toLowerCase());
  for (const seg of segments) {
    const isCloudSync = CLOUD_SYNC_SEGMENTS.some((blocked) => (
      seg === blocked ||
      seg.startsWith(`${blocked} `) ||
      seg.startsWith(`${blocked}-`)
    ));
    if (isCloudSync) {
      throw new ArbiterError(
        'ERR_CLOUD_SYNC_PATH_FORBIDDEN',
        422,
        `Refusing SQLite WAL ledger inside cloud-synced directory segment "${seg}".`,
        { dbPath: resolved, segment: seg }
      );
    }
  }
  return resolved;
}

function migrateLegacyLedgerIfNeeded(db) {
  const userVer = Number(db.prepare('PRAGMA user_version;').get()?.user_version ?? 0);
  const runsMaster = db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'runs'")
    .get();
  const runsCols = db.prepare('PRAGMA table_info(runs)').all().map((c) => c.name);
  const statsCols = db.prepare('PRAGMA table_info(model_telemetry_stats)').all().map((c) => c.name);
  const permitCols = db.prepare('PRAGMA table_info(permits)').all().map((c) => c.name);
  const permitNeedsWriteScopeDigest = permitCols.length > 0 && !permitCols.includes('write_scope_digest');
  const reviewCols = db.prepare('PRAGMA table_info(reviews)').all().map((c) => c.name);
  const reviewNeedsBaseSha = reviewCols.length > 0 && !reviewCols.includes('base_sha');
  const reviewNeedsSpecEpoch = reviewCols.length > 0 && !reviewCols.includes('spec_epoch');

  const runsNeedsRebuild =
    runsMaster &&
    runsMaster.sql &&
    (!runsMaster.sql.includes("'PAUSED'") ||
      !runsMaster.sql.includes("'INTERRUPTED'") ||
      !runsCols.includes('effort_level'));

  const statsMissingCols = [
    ['effort_level', "TEXT NOT NULL DEFAULT 'default'"],
    ['cli_version', 'TEXT'],
    ['cli_latest_version', 'TEXT'],
    ['cli_freshness_status', "TEXT NOT NULL DEFAULT 'NOT_CHECKED' CHECK (cli_freshness_status IN ('UP_TO_DATE','UPDATE_AVAILABLE','NOT_INSTALLED','CHECK_FAILED','NOT_CHECKED'))"],
    ['cli_last_checked_utc', 'TEXT']
  ].filter(([col]) => !statsCols.includes(col));

  if (!runsNeedsRebuild && statsMissingCols.length === 0 && !permitNeedsWriteScopeDigest && !reviewNeedsBaseSha && !reviewNeedsSpecEpoch && userVer >= SCHEMA_VERSION) {
    return;
  }

  if (runsNeedsRebuild) {
    db.exec('PRAGMA foreign_keys = OFF;');
    try {
      withImmediateTx(db, () => {
        const effortSelect = runsCols.includes('effort_level') ? 'effort_level' : "'default'";
        db.exec(`
          CREATE TABLE runs__v2_tmp (
            run_id              TEXT PRIMARY KEY,
            assignment_id       TEXT NOT NULL REFERENCES assignments(assignment_id),
            task_id             TEXT NOT NULL REFERENCES tasks(task_id),
            provider_id         TEXT NOT NULL,
            model_id            TEXT NOT NULL,
            channel             TEXT NOT NULL CHECK (channel IN ('CLI','API','IDE_RELAY','LOCAL')),
            effort_level        TEXT NOT NULL DEFAULT 'default',
            state               TEXT NOT NULL CHECK (state IN ('STARTING','RUNNING','PAUSED','INTERRUPTED','SUCCEEDED','FAILED','TIMED_OUT','KILLED','UNKNOWN_PROCESS')),
            os_pid              INTEGER,
            os_pid_start_utc    TEXT,
            boot_id             TEXT,
            external_session_id TEXT,
            stdout_log_path     TEXT NOT NULL,
            stderr_log_path     TEXT NOT NULL,
            progress_cursor     INTEGER NOT NULL DEFAULT 0,
            last_progress_utc   TEXT NOT NULL,
            last_probe_utc      TEXT NOT NULL,
            probe_fail_streak   INTEGER NOT NULL DEFAULT 0,
            tokens_in           INTEGER NOT NULL DEFAULT 0,
            tokens_cached       INTEGER NOT NULL DEFAULT 0,
            tokens_out          INTEGER NOT NULL DEFAULT 0,
            quota_units         REAL NOT NULL DEFAULT 0,
            cost_usd_actual     REAL,
            cost_usd_estimated  REAL NOT NULL DEFAULT 0,
            cache_savings_usd   REAL NOT NULL DEFAULT 0,
            duration_sec        REAL NOT NULL DEFAULT 0,
            loc_added           INTEGER NOT NULL DEFAULT 0,
            loc_deleted         INTEGER NOT NULL DEFAULT 0,
            waste_ratio         REAL NOT NULL DEFAULT 0,
            waste_signals_json  TEXT NOT NULL DEFAULT '[]',
            error_code          TEXT,
            result_json         TEXT,
            created_at_utc      TEXT NOT NULL,
            finished_at_utc     TEXT
          );
          INSERT INTO runs__v2_tmp (
            run_id, assignment_id, task_id, provider_id, model_id, channel, effort_level, state,
            os_pid, os_pid_start_utc, boot_id, external_session_id, stdout_log_path, stderr_log_path,
            progress_cursor, last_progress_utc, last_probe_utc, probe_fail_streak,
            tokens_in, tokens_cached, tokens_out, quota_units, cost_usd_actual, cost_usd_estimated,
            cache_savings_usd, duration_sec, loc_added, loc_deleted, waste_ratio, waste_signals_json,
            error_code, result_json, created_at_utc, finished_at_utc
          )
          SELECT
            run_id, assignment_id, task_id, provider_id, model_id, channel, ${effortSelect}, state,
            os_pid, os_pid_start_utc, boot_id, external_session_id, stdout_log_path, stderr_log_path,
            progress_cursor, last_progress_utc, last_probe_utc, probe_fail_streak,
            tokens_in, tokens_cached, tokens_out, quota_units, cost_usd_actual, cost_usd_estimated,
            cache_savings_usd, duration_sec, loc_added, loc_deleted, waste_ratio, waste_signals_json,
            error_code, result_json, created_at_utc, finished_at_utc
          FROM runs;
          DROP TABLE runs;
          ALTER TABLE runs__v2_tmp RENAME TO runs;
          CREATE INDEX IF NOT EXISTS idx_runs_model ON runs(provider_id, model_id, created_at_utc);
        `);
        const fkViolations = db.prepare('PRAGMA foreign_key_check;').all();
        if (fkViolations.length > 0) {
          throw new ArbiterError('ERR_MIGRATION_FK_VIOLATION', 500, 'Foreign key check failed during v1->v2 migration.', {
            violations: fkViolations
          });
        }
      });
    } finally {
      db.exec('PRAGMA foreign_keys = ON;');
    }
  }

  if (statsMissingCols.length > 0) {
    withImmediateTx(db, () => {
      for (const [col, def] of statsMissingCols) {
        db.exec(`ALTER TABLE model_telemetry_stats ADD COLUMN ${col} ${def};`);
      }
    });
  }

  if (permitNeedsWriteScopeDigest) {
    withImmediateTx(db, () => {
      db.exec('ALTER TABLE permits ADD COLUMN write_scope_digest TEXT;');
    });
  }

  if (reviewNeedsBaseSha) {
    withImmediateTx(db, () => {
      db.exec('ALTER TABLE reviews ADD COLUMN base_sha TEXT;');
    });
  }

  if (reviewNeedsSpecEpoch) {
    withImmediateTx(db, () => {
      db.exec('ALTER TABLE reviews ADD COLUMN spec_epoch TEXT;');
    });
  }

  if (userVer < SCHEMA_VERSION) {
    db.exec(`PRAGMA user_version = ${SCHEMA_VERSION};`);
  }
}

/**
 * Opens or initializes an ARBITER SQLite WAL database with strict pragmas and full DDL.
 * When `readOnly` is true, opens an existing database without creating directories or running DDL/migrations.
 * @param {string} dbPath
 * @param {{ allowMemory?: boolean, readOnly?: boolean }} [options]
 * @returns {{ db: DatabaseSync, dbPath: string, pragmas: Record<string, unknown> }}
 */
export function openLedgerDb(dbPath, { allowMemory = false, readOnly = false } = {}) {
  const safePath = assertSafeLedgerPath(dbPath);
  if (safePath === ':memory:' && !allowMemory) {
    throw new ArbiterError('ERR_MEMORY_DB_DISALLOWED', 400, 'In-memory DB requires allowMemory=true.');
  }

  if (readOnly) {
    if (safePath !== ':memory:' && !fs.existsSync(safePath)) {
      throw new ArbiterError('ERR_LEDGER_NOT_INITIALIZED', 404, `Ledger database does not exist at "${safePath}".`, {
        dbPath: safePath
      });
    }
    const db = new DatabaseSync(safePath, { readOnly: true });
    try {
      db.exec('PRAGMA busy_timeout = 5000;');
      const journalRow = db.prepare('PRAGMA journal_mode;').get();
      const syncRow = db.prepare('PRAGMA synchronous;').get();
      const fkRow = db.prepare('PRAGMA foreign_keys;').get();
      const busyRow = db.prepare('PRAGMA busy_timeout;').get();
      const userVersionRow = db.prepare('PRAGMA user_version;').get();

      const pragmas = {
        journalMode: journalRow?.journal_mode ?? null,
        synchronous: syncRow?.synchronous ?? null,
        foreignKeys: fkRow?.foreign_keys ?? null,
        busyTimeout: busyRow?.timeout ?? busyRow?.busy_timeout ?? null,
        schemaVersion: userVersionRow?.user_version ?? SCHEMA_VERSION
      };

      return { db, dbPath: safePath, pragmas };
    } catch (err) {
      try {
        db.close();
      } catch {
        // ignore close failure on read-only open error
      }
      throw err;
    }
  }

  if (safePath !== ':memory:') {
    fs.mkdirSync(path.dirname(safePath), { recursive: true });
  }

  const db = new DatabaseSync(safePath);
  try {
    db.exec('PRAGMA busy_timeout = 5000;');
    if (safePath !== ':memory:') {
      db.exec('PRAGMA journal_mode = WAL;');
    }
    db.exec('PRAGMA synchronous = FULL;');
    db.exec('PRAGMA foreign_keys = ON;');
    db.exec(SCHEMA_SQL);
    migrateLegacyLedgerIfNeeded(db);

    const journalRow = db.prepare('PRAGMA journal_mode;').get();
    const syncRow = db.prepare('PRAGMA synchronous;').get();
    const fkRow = db.prepare('PRAGMA foreign_keys;').get();
    const busyRow = db.prepare('PRAGMA busy_timeout;').get();
    const userVersionRow = db.prepare('PRAGMA user_version;').get();

    const pragmas = {
      journalMode: journalRow?.journal_mode ?? null,
      synchronous: syncRow?.synchronous ?? null,
      foreignKeys: fkRow?.foreign_keys ?? null,
      busyTimeout: busyRow?.timeout ?? busyRow?.busy_timeout ?? null,
      schemaVersion: userVersionRow?.user_version ?? SCHEMA_VERSION
    };

    return { db, dbPath: safePath, pragmas };
  } catch (err) {
    try {
      db.close();
    } catch {
      // ignore close failure on initialization error
    }
    throw err;
  }
}

/**
 * Executes a callback inside a single-writer BEGIN IMMEDIATE transaction (nested-safe).
 * @template T
 * @param {DatabaseSync} db
 * @param {() => T} fn
 * @returns {T}
 */
export function withImmediateTx(db, fn) {
  if (activeTxs.has(db)) {
    return fn();
  }
  db.exec('BEGIN IMMEDIATE;');
  activeTxs.add(db);
  try {
    const result = fn();
    db.exec('COMMIT;');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK;');
    } catch {
      // preserve original error
    }
    throw err;
  } finally {
    activeTxs.delete(db);
  }
}

/**
 * Appends an idempotent hash-chained event to the ledger inside an immediate transaction.
 * @param {DatabaseSync} db
 * @param {{ eventId: string, correlationId: string, taskId?: string | null, runId?: string | null, eventType: string, payload?: Record<string, unknown> }} params
 */
export function appendEvent(db, {
  eventId,
  correlationId,
  taskId = null,
  runId = null,
  eventType,
  payload = {}
}) {
  if (typeof eventId !== 'string' || eventId.trim().length === 0) {
    throw new ArbiterError('ERR_INVALID_EVENT_ID', 400, 'eventId must be a non-empty string.');
  }
  if (typeof correlationId !== 'string' || correlationId.trim().length === 0) {
    throw new ArbiterError('ERR_INVALID_CORRELATION_ID', 400, 'correlationId must be a non-empty string.');
  }
  if (typeof eventType !== 'string' || eventType.trim().length === 0) {
    throw new ArbiterError('ERR_INVALID_EVENT_TYPE', 400, 'eventType must be a non-empty string.');
  }

  return withImmediateTx(db, () => {
    const existing = db
      .prepare('SELECT seq, event_id, prev_hash, event_hash FROM events WHERE event_id = ?')
      .get(eventId);
    if (existing) {
      return {
        inserted: false,
        duplicate: true,
        seq: existing.seq,
        prevHash: existing.prev_hash,
        eventHash: existing.event_hash
      };
    }

    const last = db
      .prepare('SELECT seq, event_hash FROM events ORDER BY seq DESC LIMIT 1')
      .get();
    const prevHash = last ? last.event_hash : 'GENESIS';
    const payloadJson = canonicalJson(payload);
    const eventHash = sha256Hex(`${prevHash}|${eventId}|${correlationId ?? ''}|${taskId ?? ''}|${runId ?? ''}|${eventType}|${payloadJson}`);

    const info = db
      .prepare(`
        INSERT INTO events (event_id, correlation_id, task_id, run_id, event_type, payload_json, prev_hash, event_hash)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(eventId, correlationId, taskId, runId, eventType, payloadJson, prevHash, eventHash);

    return {
      inserted: true,
      duplicate: false,
      seq: Number(info.lastInsertRowid),
      prevHash,
      eventHash
    };
  });
}

/**
 * Recomputes and verifies the full SHA-256 event hash chain from GENESIS.
 * @param {DatabaseSync} db
 */
export function verifyHashChain(db) {
  const rows = db
    .prepare('SELECT seq, event_id, correlation_id, task_id, run_id, event_type, payload_json, prev_hash, event_hash FROM events ORDER BY seq ASC')
    .all();

  let expectedPrev = 'GENESIS';
  for (const row of rows) {
    if (row.prev_hash !== expectedPrev) {
      return {
        valid: false,
        checkedCount: rows.length,
        brokenSeq: row.seq,
        reason: 'PREV_HASH_MISMATCH',
        expectedHash: expectedPrev,
        actualHash: row.prev_hash,
        headHash: rows.at(-1)?.event_hash ?? 'GENESIS'
      };
    }
    const recomputedV2 = sha256Hex(
      `${row.prev_hash}|${row.event_id}|${row.correlation_id ?? ''}|${row.task_id ?? ''}|${row.run_id ?? ''}|${row.event_type}|${row.payload_json}`
    );
    const recomputedV1 = sha256Hex(`${row.prev_hash}|${row.event_id}|${row.event_type}|${row.payload_json}`);
    if (row.event_hash !== recomputedV2 && row.event_hash !== recomputedV1) {
      return {
        valid: false,
        checkedCount: rows.length,
        brokenSeq: row.seq,
        reason: 'EVENT_HASH_MISMATCH',
        expectedHash: recomputedV2,
        actualHash: row.event_hash,
        headHash: rows.at(-1)?.event_hash ?? 'GENESIS'
      };
    }
    expectedPrev = row.event_hash;
  }

  return {
    valid: true,
    checkedCount: rows.length,
    brokenSeq: null,
    reason: null,
    expectedHash: null,
    actualHash: null,
    headHash: expectedPrev
  };
}
