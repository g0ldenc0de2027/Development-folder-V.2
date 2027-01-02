import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync, constants as SQLITE_CONSTANTS } from 'node:sqlite';
import { SCHEMA_SQL, SCHEMA_VERSION } from './schema.mjs';

const activeTxDepth = new WeakMap();
const FORBIDDEN_SQL_REPLACE_RE = /\b(?:INSERT|UPDATE)\s+OR\s+REPLACE\b|\bREPLACE\s+INTO\b/i;
const FORBIDDEN_OFF_VALUES = new Set(['off', '0', 'false', 'no']);
const ALWAYS_DENIED_PRAGMAS = new Set(['defer_foreign_keys', 'ignore_check_constraints', 'writable_schema']);

function assertNoReplaceSql(sql) {
  if (typeof sql === 'string' && FORBIDDEN_SQL_REPLACE_RE.test(sql)) {
    throw new ArbiterError(
      'ERR_SQLITE_REPLACE_FORBIDDEN',
      500,
      'SQLite REPLACE conflict-resolution syntax is forbidden; use INSERT ... ON CONFLICT DO UPDATE.',
    );
  }
}

/**
 * Attaches a fail-closed SQLite authorizer and statement guard preventing:
 * - ATTACH / DETACH
 * - PRAGMA defer_foreign_keys / ignore_check_constraints / writable_schema
 * - PRAGMA foreign_keys = OFF/0/false/no
 * - INSERT/UPDATE OR REPLACE and REPLACE INTO
 * @param {DatabaseSync} db
 * @returns {DatabaseSync}
 */
export function attachSqliteAuthorizer(db) {
  if (typeof db?.setAuthorizer !== 'function') {
    throw new ArbiterError(
      'ERR_SQLITE_AUTHORIZER_UNAVAILABLE',
      500,
      'Node.js node:sqlite DatabaseSync.setAuthorizer is required for fail-closed ledger security.',
    );
  }
  db.setAuthorizer((actionCode, arg1, arg2) => {
    if (actionCode === SQLITE_CONSTANTS.SQLITE_ATTACH || actionCode === SQLITE_CONSTANTS.SQLITE_DETACH) {
      return SQLITE_CONSTANTS.SQLITE_DENY;
    }
    if (actionCode === SQLITE_CONSTANTS.SQLITE_PRAGMA) {
      const pragmaName = String(arg1 || '').trim().toLowerCase();
      if (ALWAYS_DENIED_PRAGMAS.has(pragmaName)) {
        return SQLITE_CONSTANTS.SQLITE_DENY;
      }
      if (pragmaName === 'foreign_keys' && arg2 !== null && arg2 !== undefined) {
        const val = String(arg2).trim().toLowerCase();
        if (FORBIDDEN_OFF_VALUES.has(val)) {
          return SQLITE_CONSTANTS.SQLITE_DENY;
        }
      }
    }
    return SQLITE_CONSTANTS.SQLITE_OK;
  });

  if (!db.__dfSqlGuardAttached) {
    const origExec = db.exec.bind(db);
    const origPrepare = db.prepare.bind(db);
    db.exec = (sql) => {
      assertNoReplaceSql(sql);
      return origExec(sql);
    };
    db.prepare = (sql, ...rest) => {
      assertNoReplaceSql(sql);
      return origPrepare(sql, ...rest);
    };
    Object.defineProperty(db, '__dfSqlGuardAttached', { value: true, enumerable: false });
  }
  return db;
}

/**
 * Single sanctioned factory for opening auxiliary SQLite files in orchestrator/src/.
 * Enforces busy_timeout, foreign_keys=ON (when required), and attaches the V5-1 authorizer.
 * @param {string} dbPath
 * @param {{ readOnly?: boolean, requireForeignKeys?: boolean, busyTimeoutMs?: number }} [options]
 * @returns {DatabaseSync}
 */
export function openStrictSqliteDb(dbPath, {
  readOnly = false,
  requireForeignKeys = true,
  busyTimeoutMs = 5000,
} = {}) {
  const db = readOnly ? new DatabaseSync(dbPath, { readOnly: true }) : new DatabaseSync(dbPath);
  try {
    const timeout = Number.isInteger(busyTimeoutMs) && busyTimeoutMs >= 0 ? busyTimeoutMs : 5000;
    db.exec(`PRAGMA busy_timeout = ${timeout};`);
    if (requireForeignKeys) {
      db.exec('PRAGMA foreign_keys = ON;');
      const fkRow = db.prepare('PRAGMA foreign_keys;').get();
      if (Number(fkRow?.foreign_keys) !== 1) {
        throw new ArbiterError('ERR_SQLITE_FK_NOT_ENABLED', 500, 'SQLite foreign_keys pragma failed to enable.');
      }
    }
    attachSqliteAuthorizer(db);
    return db;
  } catch (err) {
    try { db.close(); } catch { /* ignore */ }
    throw err;
  }
}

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
  const statsColsInfo = db.prepare('PRAGMA table_info(model_telemetry_stats)').all();
  const statsCols = statsColsInfo.map((c) => c.name);
  const statsEffortPk = Number(statsColsInfo.find((c) => c.name === 'effort_level')?.pk || 0);
  const statsNeedsPkRebuild = statsColsInfo.length > 0 && statsEffortPk === 0;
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

  if (!runsNeedsRebuild && statsMissingCols.length === 0 && !statsNeedsPkRebuild && !permitNeedsWriteScopeDigest && !reviewNeedsBaseSha && !reviewNeedsSpecEpoch && userVer >= SCHEMA_VERSION) {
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
          ) STRICT;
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

  if (statsNeedsPkRebuild) {
    withImmediateTx(db, () => {
      db.exec(`
        CREATE TABLE model_telemetry_stats__v3_tmp (
          provider_id          TEXT NOT NULL,
          model_id             TEXT NOT NULL,
          channel              TEXT NOT NULL CHECK (channel IN ('CLI','API','IDE_RELAY','LOCAL')),
          effort_level         TEXT NOT NULL DEFAULT 'default',
          enabled              INTEGER NOT NULL DEFAULT 1,
          health_light         TEXT NOT NULL CHECK (health_light IN ('GREEN','RED')) DEFAULT 'RED',
          health_reason        TEXT NOT NULL DEFAULT 'NOT_PROBED',
          cli_version          TEXT,
          cli_latest_version   TEXT,
          cli_freshness_status TEXT NOT NULL DEFAULT 'NOT_CHECKED' CHECK (cli_freshness_status IN ('UP_TO_DATE','UPDATE_AVAILABLE','NOT_INSTALLED','CHECK_FAILED','NOT_CHECKED')),
          cli_last_checked_utc TEXT,
          runs_total           INTEGER NOT NULL DEFAULT 0,
          runs_succeeded       INTEGER NOT NULL DEFAULT 0,
          first_pass_count     INTEGER NOT NULL DEFAULT 0,
          reworks_count        INTEGER NOT NULL DEFAULT 0,
          scope_violations     INTEGER NOT NULL DEFAULT 0,
          oracle_failures      INTEGER NOT NULL DEFAULT 0,
          timeouts_or_crashes  INTEGER NOT NULL DEFAULT 0,
          tokens_in_total      INTEGER NOT NULL DEFAULT 0,
          tokens_cached_total  INTEGER NOT NULL DEFAULT 0,
          tokens_out_total     INTEGER NOT NULL DEFAULT 0,
          cost_usd_total       REAL NOT NULL DEFAULT 0,
          cache_savings_total  REAL NOT NULL DEFAULT 0,
          avg_duration_sec     REAL NOT NULL DEFAULT 0,
          avg_tokens_per_sec   REAL NOT NULL DEFAULT 0,
          composite_score      REAL NOT NULL DEFAULT 0,
          waste_ratio_avg      REAL NOT NULL DEFAULT 0,
          domain_scores_json   TEXT NOT NULL DEFAULT '{}',
          last_run_utc         TEXT,
          updated_at_utc       TEXT NOT NULL,
          PRIMARY KEY (provider_id, model_id, channel, effort_level)
        ) STRICT;
        INSERT INTO model_telemetry_stats__v3_tmp (
          provider_id, model_id, channel, effort_level, enabled, health_light, health_reason,
          cli_version, cli_latest_version, cli_freshness_status, cli_last_checked_utc,
          runs_total, runs_succeeded, first_pass_count, reworks_count,
          scope_violations, oracle_failures, timeouts_or_crashes,
          tokens_in_total, tokens_cached_total, tokens_out_total,
          cost_usd_total, cache_savings_total, avg_duration_sec, avg_tokens_per_sec,
          composite_score, waste_ratio_avg, domain_scores_json, last_run_utc, updated_at_utc
        )
        SELECT
          provider_id, model_id, channel,
          COALESCE(NULLIF(LOWER(TRIM(effort_level)), ''), 'default'),
          enabled, health_light, health_reason,
          cli_version, cli_latest_version, cli_freshness_status, cli_last_checked_utc,
          runs_total, runs_succeeded, first_pass_count, reworks_count,
          scope_violations, oracle_failures, timeouts_or_crashes,
          tokens_in_total, tokens_cached_total, tokens_out_total,
          cost_usd_total, cache_savings_total, avg_duration_sec, avg_tokens_per_sec,
          composite_score, waste_ratio_avg, domain_scores_json, last_run_utc, updated_at_utc
        FROM model_telemetry_stats;
        DROP TABLE model_telemetry_stats;
        ALTER TABLE model_telemetry_stats__v3_tmp RENAME TO model_telemetry_stats;
      `);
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

  // V5-2 residual: Rebuild any legacy non-STRICT tables created before schema v4 while preserving rows and indexes.
  const nonStrictTables = db
    .prepare("SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND sql IS NOT NULL")
    .all()
    .filter((row) => !/\bSTRICT\s*$/i.test(String(row.sql).trim()));
  if (nonStrictTables.length > 0) {
    const strictDdlByTable = new Map();
    for (const match of SCHEMA_SQL.matchAll(/CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+([a-zA-Z0-9_]+)\s*\([\s\S]*?\)\s*STRICT\s*;/gi)) {
      strictDdlByTable.set(match[1], match[0]);
    }
    const indexDefs = db
      .prepare("SELECT tbl_name, sql FROM sqlite_master WHERE type = 'index' AND sql IS NOT NULL")
      .all();
    const rebuildTargets = nonStrictTables.filter((t) => strictDdlByTable.has(t.name));
    if (rebuildTargets.length > 0) {
      db.exec('PRAGMA foreign_keys = OFF;');
      try {
        withImmediateTx(db, () => {
          for (const tbl of rebuildTargets) {
            const tmpName = `${tbl.name}__v4_strict`;
            const existingTmp = db
              .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?")
              .get(tmpName);
            if (existingTmp) {
              throw new ArbiterError('ERR_MIGRATION_TEMP_TABLE_EXISTS', 500, `Temporary migration table "${tmpName}" already exists; aborting to avoid data loss.`);
            }
            const targetCols = db.prepare(`PRAGMA table_info(${tbl.name})`).all().map((c) => c.name);
            const createSql = strictDdlByTable
              .get(tbl.name)
              .replace(new RegExp(`CREATE\\s+TABLE\\s+IF\\s+NOT\\s+EXISTS\\s+${tbl.name}\\b`, 'i'), `CREATE TABLE ${tmpName}`);
            db.exec(createSql);
            const newCols = new Set(db.prepare(`PRAGMA table_info(${tmpName})`).all().map((c) => c.name));
            const commonCols = targetCols.filter((c) => newCols.has(c));
            if (commonCols.length > 0) {
              const colList = commonCols.map((c) => `"${c}"`).join(', ');
              db.exec(`INSERT INTO ${tmpName} (${colList}) SELECT ${colList} FROM ${tbl.name};`);
            }
            db.exec(`DROP TABLE ${tbl.name};`);
            db.exec(`ALTER TABLE ${tmpName} RENAME TO ${tbl.name};`);
          }
          for (const idx of indexDefs) {
            if (rebuildTargets.some((t) => t.name === idx.tbl_name)) {
              db.exec(idx.sql);
            }
          }
          const fkViolations = db.prepare('PRAGMA foreign_key_check;').all();
          if (fkViolations.length > 0) {
            throw new ArbiterError('ERR_MIGRATION_FK_VIOLATION', 500, 'Foreign key check failed during v3->v4 STRICT migration.', {
              violations: fkViolations,
            });
          }
        });
      } finally {
        db.exec('PRAGMA foreign_keys = ON;');
      }
    }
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
      db.exec('PRAGMA foreign_keys = ON;');
      const fkRow = db.prepare('PRAGMA foreign_keys;').get();
      if (Number(fkRow?.foreign_keys) !== 1) {
        throw new ArbiterError('ERR_SQLITE_FK_NOT_ENABLED', 500, 'SQLite foreign_keys pragma failed to enable on read-only connection.');
      }
      attachSqliteAuthorizer(db);
      const journalRow = db.prepare('PRAGMA journal_mode;').get();
      const syncRow = db.prepare('PRAGMA synchronous;').get();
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
    db.exec('PRAGMA foreign_keys = ON;');
    const fkRow = db.prepare('PRAGMA foreign_keys;').get();
    if (Number(fkRow?.foreign_keys) !== 1) {
      throw new ArbiterError('ERR_SQLITE_FK_NOT_ENABLED', 500, 'SQLite foreign_keys pragma failed to enable.');
    }
    attachSqliteAuthorizer(db);

    const journalRow = db.prepare('PRAGMA journal_mode;').get();
    const syncRow = db.prepare('PRAGMA synchronous;').get();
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
  const depth = activeTxDepth.get(db) || 0;
  if (depth > 0) {
    const sp = `sp_arbiter_${depth}`;
    db.exec(`SAVEPOINT ${sp};`);
    activeTxDepth.set(db, depth + 1);
    try {
      const result = fn();
      db.exec(`RELEASE SAVEPOINT ${sp};`);
      return result;
    } catch (err) {
      try { db.exec(`ROLLBACK TO SAVEPOINT ${sp};`); } catch { /* ignore */ }
      try { db.exec(`RELEASE SAVEPOINT ${sp};`); } catch { /* ignore */ }
      throw err;
    } finally {
      activeTxDepth.set(db, depth);
    }
  }
  db.exec('BEGIN IMMEDIATE;');
  activeTxDepth.set(db, 1);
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
    activeTxDepth.delete(db);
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
  const HASH_CHAIN_CHUNK_SIZE = 1000;
  const ownsReadTx = (activeTxDepth.get(db) || 0) === 0;
  if (ownsReadTx) {
    db.exec('BEGIN;');
  }
  try {
    const totalCount = Number(db.prepare('SELECT COUNT(*) AS cnt FROM events').get()?.cnt || 0);
    const headHash = db.prepare('SELECT event_hash FROM events ORDER BY seq DESC LIMIT 1').get()?.event_hash ?? 'GENESIS';
    const firstPageStmt = db.prepare(
      'SELECT seq, event_id, correlation_id, task_id, run_id, event_type, payload_json, prev_hash, event_hash FROM events ORDER BY seq ASC LIMIT ?'
    );
    const nextPageStmt = db.prepare(
      'SELECT seq, event_id, correlation_id, task_id, run_id, event_type, payload_json, prev_hash, event_hash FROM events WHERE seq > ? ORDER BY seq ASC LIMIT ?'
    );

    let expectedPrev = 'GENESIS';
    let lastSeq = null;
    while (true) {
      const batch = lastSeq === null
        ? firstPageStmt.all(HASH_CHAIN_CHUNK_SIZE)
        : nextPageStmt.all(lastSeq, HASH_CHAIN_CHUNK_SIZE);
      if (batch.length === 0) break;
      for (const row of batch) {
        lastSeq = Number(row.seq);
        if (row.prev_hash !== expectedPrev) {
          return {
            valid: false,
            checkedCount: totalCount,
            brokenSeq: row.seq,
            reason: 'PREV_HASH_MISMATCH',
            expectedHash: expectedPrev,
            actualHash: row.prev_hash,
            headHash
          };
        }
        const recomputedV2 = sha256Hex(
          `${row.prev_hash}|${row.event_id}|${row.correlation_id ?? ''}|${row.task_id ?? ''}|${row.run_id ?? ''}|${row.event_type}|${row.payload_json}`
        );
        const recomputedV1 = sha256Hex(`${row.prev_hash}|${row.event_id}|${row.event_type}|${row.payload_json}`);
        if (row.event_hash !== recomputedV2 && row.event_hash !== recomputedV1) {
          return {
            valid: false,
            checkedCount: totalCount,
            brokenSeq: row.seq,
            reason: 'EVENT_HASH_MISMATCH',
            expectedHash: recomputedV2,
            actualHash: row.event_hash,
            headHash
          };
        }
        expectedPrev = row.event_hash;
      }
      if (batch.length < HASH_CHAIN_CHUNK_SIZE) break;
    }

    return {
      valid: true,
      checkedCount: totalCount,
      brokenSeq: null,
      reason: null,
      expectedHash: null,
      actualHash: null,
      headHash: expectedPrev
    };
  } finally {
    if (ownsReadTx) {
      try { db.exec('COMMIT;'); } catch { /* ignore */ }
    }
  }
}
