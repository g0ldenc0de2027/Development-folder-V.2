import fs from 'node:fs';
import { assertSafeLedgerPath } from './db.mjs';
import { ArbiterLedger } from './state-machine.mjs';

function queryCount(db, sql, ...params) {
  try {
    const row = db.prepare(sql).get(...params);
    return Number(row?.c || 0);
  } catch {
    return null;
  }
}

/**
 * Run strictly read-only integrity and operational health diagnostics against ARBITER SQLite ledger.
 * Never creates missing directories or DB files when the ledger has not been initialized yet (P1-12).
 */
export function runArbiterDiagnostics(dbPath, { verifyChain = true, checkIntegrity = true, nowUtc = new Date().toISOString() } = {}) {
  const safeDbPath = assertSafeLedgerPath(dbPath);
  if (safeDbPath !== ':memory:' && !fs.existsSync(safeDbPath)) {
    return {
      schemaVersion: 1,
      command: 'doctor',
      initialized: false,
      status: 'not_initialized',
      dbPath: safeDbPath,
      journalMode: null,
      sqliteIntegrityOk: null,
      foreignKeyErrors: 0,
      hashChain: { valid: true, checkedCount: 0, headHash: 'GENESIS' },
      metrics: {
        tasksCount: 0,
        activeRunsCount: 0,
        expiredIssuedPermitsCount: 0,
        eventsCount: 0,
      },
      findings: [],
      nextActions: ['Run df orch init to initialize the ARBITER SQLite ledger.'],
    };
  }

  const ledger = new ArbiterLedger(dbPath, { readOnly: true });
  try {
    const db = ledger.db;
    const journalRow = db.prepare('PRAGMA journal_mode').get();
    const journalMode = String(journalRow?.journal_mode || '').toLowerCase();

    let sqliteIntegrityOk = null;
    if (checkIntegrity) {
      const quickRows = db.prepare('PRAGMA quick_check').all();
      sqliteIntegrityOk = quickRows.length === 1 && String(quickRows[0]?.quick_check || '').toLowerCase() === 'ok';
    }

    const fkRows = db.prepare('PRAGMA foreign_key_check').all();
    const foreignKeyErrors = fkRows.length;
    const hashChain = verifyChain
      ? ledger.verifyChain()
      : { skipped: true, reason: 'FAST_DOCTOR_MODE', valid: null, checkedCount: null };

    const tasksCount = queryCount(db, 'SELECT COUNT(*) AS c FROM tasks') ?? 0;
    const activeRunsCount = queryCount(db, "SELECT COUNT(*) AS c FROM runs WHERE state IN ('STARTING', 'RUNNING')") ?? 0;
    const expiredIssuedPermitsCount = queryCount(
      db,
      "SELECT COUNT(*) AS c FROM permits WHERE state = 'ISSUED' AND expires_utc < ?",
      nowUtc
    ) ?? 0;
    const eventsCount = queryCount(db, 'SELECT COUNT(*) AS c FROM events') ?? 0;

    let leaseExpired = false;
    try {
      const lease = db.prepare('SELECT expires_utc FROM coordinator_leases WHERE id = 1').get();
      if (lease && typeof lease.expires_utc === 'string' && lease.expires_utc < nowUtc) {
        leaseExpired = true;
      }
    } catch {}

    const findings = [];
    const nextActions = [];

    if (sqliteIntegrityOk === false) {
      findings.push({ severity: 'ERROR', code: 'ARBITER_SQLITE_INTEGRITY_FAILED', message: 'PRAGMA quick_check failed.' });
      nextActions.push('Restore ARBITER ledger from verified backup snapshot (df backup restore).');
    }
    if (foreignKeyErrors > 0) {
      findings.push({ severity: 'ERROR', code: 'ARBITER_FOREIGN_KEY_ERRORS', message: `${foreignKeyErrors} foreign key constraint violation(s) found.` });
    }
    if (verifyChain && hashChain.valid === false) {
      findings.push({
        severity: 'ERROR',
        code: 'ARBITER_HASH_CHAIN_BROKEN',
        message: `Event hash chain broken at seq=${hashChain.brokenSeq ?? 'unknown'} (${hashChain.reason || 'mismatch'}).`,
      });
      nextActions.push('Investigate tamper or partial write; do not settle or train-queue affected tasks.');
    }
    if (journalMode !== 'wal') {
      findings.push({ severity: 'WARN', code: 'ARBITER_NON_WAL_JOURNAL', message: `Expected journal_mode=wal, found '${journalMode}'.` });
    }
    if (activeRunsCount > 0 || leaseExpired) {
      findings.push({
        severity: 'WARN',
        code: 'ARBITER_RECONCILE_RECOMMENDED',
        message: `activeRuns=${activeRunsCount}, leaseExpired=${leaseExpired}.`,
      });
      nextActions.push('Run df orch reconcile to recover stale runs/leases if no workers are currently executing.');
    }
    if (expiredIssuedPermitsCount > 0) {
      findings.push({
        severity: 'WARN',
        code: 'ARBITER_EXPIRED_ISSUED_PERMITS',
        message: `${expiredIssuedPermitsCount} permit(s) remain in ISSUED state past expires_utc.`,
      });
      nextActions.push('Reconcile or revoke expired permits before dispatching new actions.');
    }

    const hasError = findings.some((f) => f.severity === 'ERROR');
    const hasWarn = findings.some((f) => f.severity === 'WARN');
    const status = hasError ? 'corrupt' : (hasWarn ? 'degraded' : 'healthy');

    return {
      schemaVersion: 1,
      command: 'doctor',
      initialized: true,
      status,
      dbPath: ledger.dbPath,
      journalMode,
      sqliteIntegrityOk,
      foreignKeyErrors,
      hashChain,
      metrics: {
        tasksCount,
        activeRunsCount,
        expiredIssuedPermitsCount,
        eventsCount,
      },
      findings,
      nextActions,
    };
  } finally {
    ledger.close();
  }
}
