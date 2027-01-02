import fs from 'node:fs';
import { assertSafeLedgerPath } from './db.mjs';
import { SCHEMA_VERSION } from './schema.mjs';
import { ArbiterLedger } from './state-machine.mjs';
import { evaluateTwelveSreStopRules } from '../guards/stop-rules.mjs';
import { evaluateWasteSignals } from '../guards/waste-monitor.mjs';

const REQUIRED_ARBITER_TABLES = Object.freeze([
  'coordinator_leases',
  'waves',
  'tasks',
  'assignments',
  'runs',
  'model_telemetry_stats',
  'reviews',
  'events',
  'bus_messages',
  'merge_train',
  'permits',
  'reservations',
  'project_budgets',
  'dispatch_outbox',
  'pilot_submissions',
]);

function queryCountStrict(db, sql, ...params) {
  const row = db.prepare(sql).get(...params);
  return Number(row?.c ?? 0);
}

/**
 * Run strictly read-only integrity and operational health diagnostics against ARBITER SQLite ledger.
 * Never creates missing directories or DB files when the ledger has not been initialized yet (P1-12).
 * Verifies schema version, required tables, and minimal read probes in both full and fast modes (Audit A3 O08).
 */
export function runArbiterDiagnostics(dbPath, { verifyChain = true, checkIntegrity = true, nowUtc = new Date().toISOString() } = {}) {
  const safeDbPath = assertSafeLedgerPath(dbPath);
  if (safeDbPath !== ':memory:' && !fs.existsSync(safeDbPath)) {
    return {
      schemaVersion: 0,
      expectedSchemaVersion: SCHEMA_VERSION,
      command: 'doctor',
      initialized: false,
      sqliteAccessible: false,
      schemaReady: false,
      missingTables: [...REQUIRED_ARBITER_TABLES],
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
    const schemaVersion = Number(db.prepare('PRAGMA user_version').get()?.user_version ?? 0);

    const existingTables = new Set(
      db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => String(r.name))
    );
    const missingTables = REQUIRED_ARBITER_TABLES.filter((t) => !existingTables.has(t));

    let sqliteIntegrityOk = null;
    if (checkIntegrity) {
      const quickRows = db.prepare('PRAGMA quick_check').all();
      sqliteIntegrityOk = quickRows.length === 1 && String(quickRows[0]?.quick_check || '').toLowerCase() === 'ok';
    }

    const fkRows = db.prepare('PRAGMA foreign_key_check').all();
    const foreignKeyErrors = fkRows.length;

    const findings = [];
    const nextActions = [];
    let schemaReady = true;

    if (existingTables.size === 0 && schemaVersion === 0) {
      schemaReady = false;
      findings.push({
        severity: 'ERROR',
        code: 'ARBITER_SCHEMA_UNINITIALIZED',
        message: 'SQLite file exists but contains no ARBITER schema tables.',
      });
      nextActions.push('Run df orch init to initialize the ARBITER SQLite ledger.');
    } else if (missingTables.length > 0) {
      schemaReady = false;
      findings.push({
        severity: 'ERROR',
        code: 'ARBITER_SCHEMA_INCOMPLETE',
        message: `Missing required ARBITER table(s): ${missingTables.join(', ')}.`,
      });
      nextActions.push('Run df orch init to repair/migrate schema or restore from verified backup.');
    }

    if (schemaVersion !== SCHEMA_VERSION) {
      schemaReady = false;
      if (schemaVersion === 0 || schemaVersion > SCHEMA_VERSION || missingTables.length > 0) {
        findings.push({
          severity: 'ERROR',
          code: 'ARBITER_SCHEMA_VERSION_UNSUPPORTED',
          message: `Expected schema user_version=${SCHEMA_VERSION}, found ${schemaVersion}.`,
        });
        nextActions.push('Verify ledger provenance or upgrade CLI/schema before running orchestrator commands.');
      } else {
        findings.push({
          severity: 'WARN',
          code: 'ARBITER_SCHEMA_VERSION_OUTDATED',
          message: `Ledger schema user_version=${schemaVersion} is older than expected ${SCHEMA_VERSION}.`,
        });
        nextActions.push('Run df orch init to migrate ledger schema.');
      }
    }

    let hashChain = { skipped: true, reason: 'FAST_DOCTOR_MODE', valid: null, checkedCount: null };
    if (missingTables.includes('events')) {
      hashChain = { valid: false, checkedCount: 0, reason: 'EVENTS_TABLE_MISSING' };
    } else if (verifyChain) {
      hashChain = ledger.verifyChain();
    }

    let tasksCount = null;
    let activeRunsCount = null;
    let expiredIssuedPermitsCount = null;
    let eventsCount = null;
    if (missingTables.length === 0) {
      try {
        tasksCount = queryCountStrict(db, 'SELECT COUNT(*) AS c FROM tasks');
        activeRunsCount = queryCountStrict(db, "SELECT COUNT(*) AS c FROM runs WHERE state IN ('STARTING', 'RUNNING')");
        expiredIssuedPermitsCount = queryCountStrict(
          db,
          "SELECT COUNT(*) AS c FROM permits WHERE state = 'ISSUED' AND expires_utc < ?",
          nowUtc
        );
        eventsCount = queryCountStrict(db, 'SELECT COUNT(*) AS c FROM events');
      } catch (probeErr) {
        schemaReady = false;
        findings.push({
          severity: 'ERROR',
          code: 'ARBITER_READ_PROBE_FAILED',
          message: `Minimal read probe failed: ${probeErr?.message || String(probeErr)}.`,
        });
      }
    }

    let leaseExpired = false;
    if (!missingTables.includes('coordinator_leases')) {
      try {
        const lease = db.prepare('SELECT expires_utc FROM coordinator_leases WHERE id = 1').get();
        if (lease && typeof lease.expires_utc === 'string' && lease.expires_utc < nowUtc) {
          leaseExpired = true;
        }
      } catch (leaseErr) {
        leaseExpired = null;
        findings.push({
          severity: 'ERROR',
          code: 'ARBITER_LEASE_READ_FAILED',
          message: `Failed reading coordinator_leases: ${leaseErr?.message || String(leaseErr)}.`,
        });
      }
    }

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
    if ((activeRunsCount ?? 0) > 0 || leaseExpired) {
      findings.push({
        severity: 'WARN',
        code: 'ARBITER_RECONCILE_RECOMMENDED',
        message: `activeRuns=${activeRunsCount ?? 0}, leaseExpired=${leaseExpired}.`,
      });
      nextActions.push('Run df orch reconcile to recover stale runs/leases if no workers are currently executing.');
    }
    if ((expiredIssuedPermitsCount ?? 0) > 0) {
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

    const guards = evaluateTwelveSreStopRules({
      errorFingerprintCount: findings.filter((f) => f.severity === 'ERROR').length,
      budgetPressure: 0,
      acCompletedRatio: 1,
      stepsSinceProgress: 0,
      silentMinutes: 0,
      unverifiedExternalEffect: (activeRunsCount ?? 0) > 0 && leaseExpired,
    });
    const waste = evaluateWasteSignals({
      silentMinutes: leaseExpired ? 15 : 0,
    });
    return {
      schemaVersion,
      expectedSchemaVersion: SCHEMA_VERSION,
      command: 'doctor',
      initialized: existingTables.size > 0,
      sqliteAccessible: true,
      schemaReady,
      missingTables,
      status,
      dbPath: ledger.dbPath,
      journalMode,
      sqliteIntegrityOk,
      foreignKeyErrors,
      hashChain,
      guards: { ...guards, wasteHealthy: waste.healthy },
      metrics: {
        tasksCount: tasksCount ?? 0,
        activeRunsCount: activeRunsCount ?? 0,
        expiredIssuedPermitsCount: expiredIssuedPermitsCount ?? 0,
        eventsCount: eventsCount ?? 0,
      },
      findings,
      nextActions,
    };
  } finally {
    ledger.close();
  }
}
