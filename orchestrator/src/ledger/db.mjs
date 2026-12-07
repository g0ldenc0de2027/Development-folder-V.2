import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { SCHEMA_SQL } from './schema.mjs';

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

/**
 * Opens or initializes an ARBITER SQLite WAL database with strict pragmas and full DDL.
 * @param {string} dbPath
 * @param {{ allowMemory?: boolean }} [options]
 * @returns {{ db: DatabaseSync, dbPath: string, pragmas: Record<string, unknown> }}
 */
export function openLedgerDb(dbPath, { allowMemory = false } = {}) {
  const safePath = assertSafeLedgerPath(dbPath);
  if (safePath === ':memory:' && !allowMemory) {
    throw new ArbiterError('ERR_MEMORY_DB_DISALLOWED', 400, 'In-memory DB requires allowMemory=true.');
  }
  if (safePath !== ':memory:') {
    fs.mkdirSync(path.dirname(safePath), { recursive: true });
  }

  const db = new DatabaseSync(safePath);
  try {
    if (safePath !== ':memory:') {
      db.exec('PRAGMA journal_mode = WAL;');
    }
    db.exec('PRAGMA synchronous = FULL;');
    db.exec('PRAGMA foreign_keys = ON;');
    db.exec('PRAGMA busy_timeout = 5000;');
    db.exec(SCHEMA_SQL);

    const journalRow = db.prepare('PRAGMA journal_mode;').get();
    const syncRow = db.prepare('PRAGMA synchronous;').get();
    const fkRow = db.prepare('PRAGMA foreign_keys;').get();
    const busyRow = db.prepare('PRAGMA busy_timeout;').get();

    const pragmas = {
      journalMode: journalRow?.journal_mode ?? null,
      synchronous: syncRow?.synchronous ?? null,
      foreignKeys: fkRow?.foreign_keys ?? null,
      busyTimeout: busyRow?.timeout ?? busyRow?.busy_timeout ?? null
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
  activeTxs.add(db);
  db.exec('BEGIN IMMEDIATE;');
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
    const eventHash = sha256Hex(`${prevHash}|${eventId}|${eventType}|${payloadJson}`);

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
    .prepare('SELECT seq, event_id, event_type, payload_json, prev_hash, event_hash FROM events ORDER BY seq ASC')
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
    const recomputed = sha256Hex(`${row.prev_hash}|${row.event_id}|${row.event_type}|${row.payload_json}`);
    if (recomputed !== row.event_hash) {
      return {
        valid: false,
        checkedCount: rows.length,
        brokenSeq: row.seq,
        reason: 'EVENT_HASH_MISMATCH',
        expectedHash: recomputed,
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
