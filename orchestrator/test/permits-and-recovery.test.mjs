import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { ArbiterError, computeCardHash, sha256Hex } from '../src/ledger/db.mjs';
import { SCHEMA_VERSION } from '../src/ledger/schema.mjs';
import { releaseReservationNoEffectInTx, settleReservationInTx } from '../src/ledger/budget-tx.mjs';
import { consumePermitInTx } from '../src/ledger/permits.mjs';
import { ArbiterLedger } from '../src/ledger/state-machine.mjs';
import { recordPilotSubmission, validatePilotSubmission } from '../src/ledger/pilot-parser.mjs';

const tempDirs = [];

function makeTempDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

test.after(() => {
  for (const dir of tempDirs) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('T-276 #1: Safe v1 -> v2 migration preserves rows, CHECK constraints, telemetry cols, and hash chain', () => {
  const dir = makeTempDir('arbiter-mig-');
  const dbPath = path.join(dir, 'legacy-v1.sqlite');

  // Construct an authentic v1 database without user_version=2, PAUSED/INTERRUPTED CHECK, or effort/freshness cols
  const raw = new DatabaseSync(dbPath);
  raw.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    CREATE TABLE waves (wave_id TEXT PRIMARY KEY, project_id TEXT NOT NULL, repo_root TEXT NOT NULL, target_mode TEXT NOT NULL, spec_epoch TEXT NOT NULL, status TEXT NOT NULL, budget_cap_usd REAL NOT NULL, spent_usd REAL NOT NULL DEFAULT 0, created_at_utc TEXT NOT NULL, updated_at_utc TEXT NOT NULL);
    CREATE TABLE tasks (task_id TEXT PRIMARY KEY, project_id TEXT NOT NULL, wave_id TEXT REFERENCES waves(wave_id), title TEXT NOT NULL, owner_role TEXT DEFAULT 'WORKER', tier TEXT NOT NULL, risk_profile TEXT NOT NULL, data_class TEXT NOT NULL, autonomy_mode TEXT NOT NULL, spec_epoch TEXT NOT NULL, rules_pin TEXT NOT NULL, kb_pin_json TEXT NOT NULL, write_set_json TEXT NOT NULL, deny_set_json TEXT NOT NULL, task_packet_json TEXT NOT NULL, lifecycle_state TEXT NOT NULL, effect_state TEXT NOT NULL DEFAULT 'NONE', cancel_intent TEXT NOT NULL DEFAULT 'NONE', cancel_epoch INTEGER NOT NULL DEFAULT 0, base_sha TEXT NOT NULL, head_sha TEXT, worktree_path TEXT, branch_name TEXT, revision_count INTEGER NOT NULL DEFAULT 0, max_revisions INTEGER NOT NULL DEFAULT 3, budget_cap_usd REAL NOT NULL, expected_version INTEGER NOT NULL DEFAULT 1, created_at_utc TEXT NOT NULL, updated_at_utc TEXT NOT NULL);
    CREATE TABLE assignments (assignment_id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(task_id), revision_no INTEGER NOT NULL, attempt_no INTEGER NOT NULL DEFAULT 1, provider_id TEXT NOT NULL, model_id TEXT NOT NULL, channel TEXT NOT NULL, auth_mode_actual TEXT NOT NULL, fencing_token TEXT NOT NULL UNIQUE, lease_epoch INTEGER NOT NULL, status TEXT NOT NULL, routing_reason TEXT NOT NULL, fallback_chain_json TEXT NOT NULL DEFAULT '[]', started_at_utc TEXT NOT NULL, finished_at_utc TEXT);
    CREATE TABLE runs (
      run_id TEXT PRIMARY KEY, assignment_id TEXT NOT NULL REFERENCES assignments(assignment_id), task_id TEXT NOT NULL REFERENCES tasks(task_id),
      provider_id TEXT NOT NULL, model_id TEXT NOT NULL, channel TEXT NOT NULL CHECK (channel IN ('CLI','API','IDE_RELAY','LOCAL')),
      state TEXT NOT NULL CHECK (state IN ('STARTING','RUNNING','SUCCEEDED','FAILED','TIMED_OUT','KILLED','UNKNOWN_PROCESS')),
      os_pid INTEGER, os_pid_start_utc TEXT, boot_id TEXT, external_session_id TEXT,
      stdout_log_path TEXT NOT NULL, stderr_log_path TEXT NOT NULL, progress_cursor INTEGER NOT NULL DEFAULT 0,
      last_progress_utc TEXT NOT NULL, last_probe_utc TEXT NOT NULL, probe_fail_streak INTEGER NOT NULL DEFAULT 0,
      tokens_in INTEGER NOT NULL DEFAULT 0, tokens_cached INTEGER NOT NULL DEFAULT 0, tokens_out INTEGER NOT NULL DEFAULT 0,
      quota_units REAL NOT NULL DEFAULT 0, cost_usd_actual REAL, cost_usd_estimated REAL NOT NULL DEFAULT 0,
      cache_savings_usd REAL NOT NULL DEFAULT 0, duration_sec REAL NOT NULL DEFAULT 0, loc_added INTEGER NOT NULL DEFAULT 0,
      loc_deleted INTEGER NOT NULL DEFAULT 0, waste_ratio REAL NOT NULL DEFAULT 0, waste_signals_json TEXT NOT NULL DEFAULT '[]',
      error_code TEXT, result_json TEXT, created_at_utc TEXT NOT NULL, finished_at_utc TEXT
    );
    CREATE TABLE model_telemetry_stats (
      provider_id TEXT NOT NULL, model_id TEXT NOT NULL, channel TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1,
      health_light TEXT NOT NULL DEFAULT 'RED', health_reason TEXT NOT NULL DEFAULT 'NOT_PROBED',
      runs_total INTEGER NOT NULL DEFAULT 0, runs_succeeded INTEGER NOT NULL DEFAULT 0, first_pass_count INTEGER NOT NULL DEFAULT 0,
      reworks_count INTEGER NOT NULL DEFAULT 0, scope_violations INTEGER NOT NULL DEFAULT 0, oracle_failures INTEGER NOT NULL DEFAULT 0,
      timeouts_or_crashes INTEGER NOT NULL DEFAULT 0, tokens_in_total INTEGER NOT NULL DEFAULT 0, tokens_cached_total INTEGER NOT NULL DEFAULT 0,
      tokens_out_total INTEGER NOT NULL DEFAULT 0, cost_usd_total REAL NOT NULL DEFAULT 0, cache_savings_total REAL NOT NULL DEFAULT 0,
      avg_duration_sec REAL NOT NULL DEFAULT 0, avg_tokens_per_sec REAL NOT NULL DEFAULT 0, composite_score REAL NOT NULL DEFAULT 0,
      waste_ratio_avg REAL NOT NULL DEFAULT 0, domain_scores_json TEXT NOT NULL DEFAULT '{}', last_run_utc TEXT, updated_at_utc TEXT NOT NULL,
      PRIMARY KEY (provider_id, model_id, channel)
    );
    CREATE TABLE events (seq INTEGER PRIMARY KEY AUTOINCREMENT, event_id TEXT NOT NULL UNIQUE, correlation_id TEXT NOT NULL, task_id TEXT, run_id TEXT, event_type TEXT NOT NULL, payload_json TEXT NOT NULL, prev_hash TEXT NOT NULL, event_hash TEXT NOT NULL);
    INSERT INTO waves VALUES ('W-LEG', 'V2', 'D:/repo', 'HYBRID', 'v1', 'ACTIVE', 10, 0, '2026-12-07T00:00:00Z', '2026-12-07T00:00:00Z');
    INSERT INTO tasks VALUES ('T-LEG-1', 'V2', 'W-LEG', 'Legacy task', 'WORKER', 'C1', 'Lite', 'PUBLIC', 'A1', 'v1', 'r1', '{}', '["a.js"]', '[]', '{}', 'RUNNING', 'NONE', 'NONE', 0, '1111111111111111111111111111111111111111', NULL, NULL, NULL, 0, 3, 2, 1, '2026-12-07T00:00:00Z', '2026-12-07T00:00:00Z');
    INSERT INTO assignments VALUES ('asgn-leg', 'T-LEG-1', 0, 1, 'codex', 'gpt-5.3-codex', 'CLI', 'subscription', 'fence-leg', 1, 'ACTIVE', 'manual', '[]', '2026-12-07T00:00:00Z', NULL);
    INSERT INTO runs (run_id, assignment_id, task_id, provider_id, model_id, channel, state, stdout_log_path, stderr_log_path, last_progress_utc, last_probe_utc, created_at_utc)
      VALUES ('run-leg', 'asgn-leg', 'T-LEG-1', 'codex', 'gpt-5.3-codex', 'CLI', 'RUNNING', 'out.log', 'err.log', '2026-12-07T00:00:00Z', '2026-12-07T00:00:00Z', '2026-12-07T00:00:00Z');
    INSERT INTO model_telemetry_stats (provider_id, model_id, channel, enabled, health_light, health_reason, runs_total, runs_succeeded, composite_score, updated_at_utc)
      VALUES ('codex', 'gpt-5.3-codex', 'CLI', 1, 'GREEN', 'READY', 3, 3, 95, '2026-12-07T00:00:00Z');
  `);
  const evtHash = sha256Hex('GENESIS|evt-leg-1|TASK_QUEUED|{"id":"T-LEG-1"}');
  raw.prepare('INSERT INTO events (event_id, correlation_id, task_id, run_id, event_type, payload_json, prev_hash, event_hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run('evt-leg-1', 'W-LEG', 'T-LEG-1', 'run-leg', 'TASK_QUEUED', '{"id":"T-LEG-1"}', 'GENESIS', evtHash);
  raw.close();

  // Opening with v2 ArbiterLedger migrates cleanly and idempotently
  const ledger = new ArbiterLedger(dbPath);
  try {
    assert.equal(ledger.pragmas.schemaVersion, SCHEMA_VERSION);
    assert.equal(ledger.verifyChain().valid, true);

    const legacyRun = ledger.getRun('run-leg');
    assert.equal(legacyRun.effort_level, 'default');

    // Legacy run can now transition to PAUSED (proves CHECK constraint was rebuilt cleanly)
    const paused = ledger.pauseRun({
      runId: 'run-leg',
      fencingToken: 'fence-leg',
      activeToolCallId: 'tc-leg',
      observation: { ok: true }
    });
    assert.equal(paused.run.state, 'PAUSED');

    const stats = ledger.getStats({ providerId: 'codex' });
    assert.equal(stats.rows[0].effortLevel, 'default');
    assert.equal(stats.rows[0].cliFreshnessStatus, 'NOT_CHECKED');
    assert.equal(stats.rows[0].runs_total, 3);
  } finally {
    ledger.close();
  }

  // Re-opening a second time is strictly idempotent
  const ledger2 = new ArbiterLedger(dbPath);
  try {
    assert.equal(ledger2.pragmas.schemaVersion, SCHEMA_VERSION);
    assert.equal(ledger2.getRun('run-leg').state, 'PAUSED');
    assert.equal(ledger2.verifyChain().valid, true);
  } finally {
    ledger2.close();
  }
});

test('T-276 #2: Single-TX Permits, Rollback on Failure, Idempotent Operation Replay & CardHash Conflict', () => {
  const dir = makeTempDir('arbiter-permit-');
  const ledger = new ArbiterLedger(path.join(dir, 'runtime.sqlite'));
  try {
    ledger.createWave({ waveId: 'W-P1', projectId: 'V2', repoRoot: 'D:/repo' });
    ledger.setProjectBudget({ projectId: 'V2', specEpoch: 'v1', approvedCapUsd: 10, maxConcurrentRuns: 4 });
    const cardObj = { taskId: 'T-701', writeSet: ['src/p1.mjs'], baseSha: 'aaaa'.repeat(10) };
    const cardHash = computeCardHash(cardObj);

    ledger.enqueueTask({
      taskId: 'T-701',
      projectId: 'V2',
      waveId: 'W-P1',
      title: 'Permit dispatch task',
      writeSet: ['src/p1.mjs'],
      baseSha: 'aaaa'.repeat(10),
      budgetCapUsd: 4
    });

    // Tampered cardHash rejects atomically and rolls back reservation
    ledger.issuePermit({
      permitId: 'prm-701',
      operationKey: 'op-701',
      projectId: 'V2',
      taskId: 'T-701',
      cardHash,
      nowUtc: '2026-12-07T10:00:00.000Z',
      ttlSec: 300
    });

    assert.throws(
      () => ledger.dispatchTaskWithPermit({
        taskId: 'T-701',
        permitId: 'prm-701',
        operationKey: 'op-701',
        cardHash: 'badbad'.repeat(10).slice(0, 64),
        reservationId: 'res-701-fail',
        estimatedCapUsd: 4,
        providerId: 'codex',
        modelId: 'gpt-5.3-codex',
        channel: 'CLI',
        expectedVersion: 1,
        stdoutLogPath: path.join(dir, 'out.log'),
        stderrLogPath: path.join(dir, 'err.log'),
        nowUtc: '2026-12-07T10:01:00.000Z'
      }),
      (err) => err instanceof ArbiterError && err.code === 'ERR_PERMIT_CARD_HASH_MISMATCH'
    );

    // Zero leaked reservation or permit consumption on rollback
    assert.equal(ledger.getBudgetSnapshot({ projectId: 'V2', specEpoch: 'v1' }).activeReservationsUsd, 0);
    assert.equal(ledger.getPermit('prm-701').state, 'ISSUED');
    assert.equal(ledger.getTask('T-701').lifecycle_state, 'QUEUED');

    // Valid Single-TX Dispatch
    const first = ledger.dispatchTaskWithPermit({
      taskId: 'T-701',
      permitId: 'prm-701',
      operationKey: 'op-701',
      cardHash,
      reservationId: 'res-701-ok',
      estimatedCapUsd: 4,
      providerId: 'codex',
      modelId: 'gpt-5.3-codex',
      channel: 'CLI',
      effortLevel: 'high',
      expectedVersion: 1,
      stdoutLogPath: path.join(dir, 'out.log'),
      stderrLogPath: path.join(dir, 'err.log'),
      nowUtc: '2026-12-07T10:01:00.000Z'
    });
    assert.equal(first.applied, true);
    assert.equal(first.task.lifecycle_state, 'RUNNING');
    assert.equal(first.task.effect_state, 'POSSIBLE');
    assert.equal(first.run.effort_level, 'high');
    assert.equal(first.permit.state, 'CONSUMED');
    assert.equal(ledger.getBudgetSnapshot({ projectId: 'V2', specEpoch: 'v1' }).activeReservationsUsd, 4);

    // Idempotent retry on exact same operationKey + cardHash returns original dispatch without double charging
    const replay = ledger.dispatchTaskWithPermit({
      taskId: 'T-701',
      permitId: 'prm-701',
      operationKey: 'op-701',
      cardHash,
      reservationId: 'res-701-dup',
      estimatedCapUsd: 4,
      providerId: 'codex',
      modelId: 'gpt-5.3-codex',
      channel: 'CLI',
      expectedVersion: 1,
      stdoutLogPath: path.join(dir, 'out.log'),
      stderrLogPath: path.join(dir, 'err.log')
    });
    assert.equal(replay.duplicate, true);
    assert.equal(replay.applied, false);
    assert.equal(replay.run.run_id, first.run.run_id);
    assert.equal(ledger.getBudgetSnapshot({ projectId: 'V2', specEpoch: 'v1' }).activeReservationsUsd, 4);

    // Same operationKey with different cardHash fails with 409 conflict
    assert.throws(
      () => ledger.dispatchTaskWithPermit({
        taskId: 'T-701',
        permitId: 'prm-701',
        operationKey: 'op-701',
        cardHash: '1111'.repeat(16),
        reservationId: 'res-701-mismatch',
        estimatedCapUsd: 4,
        providerId: 'codex',
        modelId: 'gpt-5.3-codex',
        channel: 'CLI',
        expectedVersion: 2,
        stdoutLogPath: path.join(dir, 'out.log'),
        stderrLogPath: path.join(dir, 'err.log')
      }),
      (err) => err instanceof ArbiterError && err.code === 'ERR_OPERATION_KEY_CARD_MISMATCH'
    );

    // Expired & Revoked permits are rejected
    ledger.enqueueTask({ taskId: 'T-702', projectId: 'V2', waveId: 'W-P1', title: 'Exp task', writeSet: ['b.js'], baseSha: 'bbbb'.repeat(10), budgetCapUsd: 2 });
    ledger.issuePermit({ permitId: 'prm-exp', operationKey: 'op-exp', projectId: 'V2', taskId: 'T-702', nowUtc: '2026-12-07T09:00:00.000Z', ttlSec: 60 });
    assert.throws(
      () => ledger.dispatchTaskWithPermit({
        taskId: 'T-702', permitId: 'prm-exp', operationKey: 'op-exp', estimatedCapUsd: 2,
        providerId: 'codex', modelId: 'gpt-5.3-codex', channel: 'CLI', expectedVersion: 1,
        stdoutLogPath: path.join(dir, 'o2.log'), stderrLogPath: path.join(dir, 'e2.log'),
        nowUtc: '2026-12-07T10:00:00.000Z'
      }),
      (err) => err instanceof ArbiterError && err.code === 'ERR_PERMIT_EXPIRED'
    );

    ledger.issuePermit({ permitId: 'prm-rev', operationKey: 'op-rev', projectId: 'V2', taskId: 'T-702' });
    ledger.revokePermit({ permitId: 'prm-rev' });
    assert.throws(
      () => ledger.dispatchTaskWithPermit({
        taskId: 'T-702', permitId: 'prm-rev', operationKey: 'op-rev', estimatedCapUsd: 2,
        providerId: 'codex', modelId: 'gpt-5.3-codex', channel: 'CLI', expectedVersion: 1,
        stdoutLogPath: path.join(dir, 'o2.log'), stderrLogPath: path.join(dir, 'e2.log')
      }),
      (err) => err instanceof ArbiterError && err.code === 'ERR_PERMIT_REVOKED'
    );
  } finally {
    ledger.close();
  }
});

test('T-276 #3: Budget Invariant, UNKNOWN != 0, Incremental Spend, Spec-Epoch Preservation & CPAO', () => {
  const dir = makeTempDir('arbiter-budget-');
  const ledger = new ArbiterLedger(path.join(dir, 'runtime.sqlite'));
  try {
    ledger.createWave({ waveId: 'W-B1', projectId: 'V2', repoRoot: 'D:/repo' });
    ledger.setProjectBudget({ projectId: 'V2', specEpoch: 'v1', approvedCapUsd: 5.0, maxConcurrentRuns: 1 });

    ledger.enqueueTask({ taskId: 'T-801', projectId: 'V2', waveId: 'W-B1', title: 'Task 1', writeSet: ['a.js'], baseSha: 'aaaa'.repeat(10), budgetCapUsd: 3 });
    ledger.enqueueTask({ taskId: 'T-802', projectId: 'V2', waveId: 'W-B1', title: 'Task 2', writeSet: ['b.js'], baseSha: 'aaaa'.repeat(10), budgetCapUsd: 3 });
    ledger.enqueueTask({ taskId: 'T-803', projectId: 'V2', waveId: 'W-B1', title: 'Task 3', writeSet: ['c.js'], baseSha: 'aaaa'.repeat(10), budgetCapUsd: 1 });

    ledger.issuePermit({ permitId: 'prm-801', operationKey: 'op-801', projectId: 'V2', taskId: 'T-801' });
    const d1 = ledger.dispatchTaskWithPermit({
      taskId: 'T-801', permitId: 'prm-801', operationKey: 'op-801', reservationId: 'res-801', estimatedCapUsd: 3.0,
      providerId: 'codex', modelId: 'gpt-5.3-codex', channel: 'CLI', expectedVersion: 1,
      stdoutLogPath: path.join(dir, '1.out'), stderrLogPath: path.join(dir, '1.err')
    });

    // Project max_concurrent_runs=1 rejects 2nd active run with 429
    ledger.issuePermit({ permitId: 'prm-803', operationKey: 'op-803', projectId: 'V2', taskId: 'T-803' });
    assert.throws(
      () => ledger.dispatchTaskWithPermit({
        taskId: 'T-803', permitId: 'prm-803', operationKey: 'op-803', reservationId: 'res-803', estimatedCapUsd: 1.0,
        providerId: 'codex', modelId: 'gpt-5.3-codex', channel: 'CLI', expectedVersion: 1,
        stdoutLogPath: path.join(dir, '3.out'), stderrLogPath: path.join(dir, '3.err')
      }),
      (err) => err instanceof ArbiterError && err.code === 'ERR_MAX_CONCURRENT_RUNS' && err.statusCode === 429
    );

    // Unknown billing books worst-case liability (never 0) and prevents exceeding approved_cap
    ledger.recordIncrementalSpend({ reservationId: 'res-801', spendEventId: 'sp-801-1', deltaUsd: 1.0, usageUnknown: false });
    ledger.recordIncrementalSpend({ reservationId: 'res-801', spendEventId: 'sp-801-unk', usageUnknown: true, worstCaseEstimateUsd: 2.0 });
    const snapMid = ledger.getBudgetSnapshot({ projectId: 'V2', specEpoch: 'v1' });
    assert.equal(snapMid.settledUsd, 1.0);
    assert.equal(snapMid.unresolvedLiabilityUsd, 2.0);
    assert.equal(snapMid.committedTotalUsd, 3.0);

    // Idempotent spendEventId prevents double charging on duplicate incremental spend message
    ledger.recordIncrementalSpend({ reservationId: 'res-801', spendEventId: 'sp-dup-1', deltaUsd: 0.25 });
    ledger.recordIncrementalSpend({ reservationId: 'res-801', spendEventId: 'sp-dup-1', deltaUsd: 0.25 });
    assert.equal(ledger.getBudgetSnapshot({ projectId: 'V2', specEpoch: 'v1' }).settledUsd, 1.25);

    // Spec epoch invalidation preserves UNRESOLVED liabilities while cancelling ACTIVE reservations
    ledger.invalidateSpecEpochReservations({ projectId: 'V2', oldSpecEpoch: 'v1', newSpecEpoch: 'v2' });
    assert.equal(ledger.getBudgetSnapshot({ projectId: 'V2', specEpoch: 'v1' }).unresolvedLiabilityUsd, 2.0);

    // Raise concurrency and complete run with known actual cost (2.50) -> incremental 1.25 + delta 1.25 = 2.50 settled, unresolved cleared to 0
    ledger.setProjectBudget({ projectId: 'V2', specEpoch: 'v1', approvedCapUsd: 5.0, maxConcurrentRuns: 4 });
    ledger.completeRun({
      runId: d1.run.run_id,
      fencingToken: d1.fencingToken,
      eventId: 'evt-801-done',
      outcome: 'SUCCEEDED',
      costUsdActual: 2.5,
      acceptedOutcome: true
    });
    const snapFinal = ledger.getBudgetSnapshot({ projectId: 'V2', specEpoch: 'v1' });
    assert.equal(snapFinal.settledUsd, 2.5);
    assert.equal(snapFinal.unresolvedLiabilityUsd, 0);
    assert.equal(snapFinal.acceptedOutcomes, 1);
    assert.equal(snapFinal.cpaoUsd, 2.5);

    // Over-budget dispatch rejected with 402
    ledger.issuePermit({ permitId: 'prm-802', operationKey: 'op-802', projectId: 'V2', taskId: 'T-802' });
    assert.throws(
      () => ledger.dispatchTaskWithPermit({
        taskId: 'T-802', permitId: 'prm-802', operationKey: 'op-802', reservationId: 'res-802', estimatedCapUsd: 3.0,
        providerId: 'codex', modelId: 'gpt-5.3-codex', channel: 'CLI', expectedVersion: 1,
        stdoutLogPath: path.join(dir, '2.out'), stderrLogPath: path.join(dir, '2.err')
      }),
      (err) => err instanceof ArbiterError && err.code === 'ERR_BUDGET_CAP_EXCEEDED' && err.statusCode === 402
    );
  } finally {
    ledger.close();
  }
});

test('T-276 #4: Timeout -> INDETERMINATE blocks retry until no_effect_proven read-back; /pause vs /interrupt + SIGKILL server_restart', () => {
  const dir = makeTempDir('arbiter-ctrl-');
  const ledger = new ArbiterLedger(path.join(dir, 'runtime.sqlite'));
  try {
    ledger.createWave({ waveId: 'W-C1', projectId: 'V2', repoRoot: 'D:/repo' });
    ledger.setProjectBudget({ projectId: 'V2', specEpoch: 'v1', approvedCapUsd: 50, maxConcurrentRuns: 8 });

    // A: Timeout -> INDETERMINATE blocks blind retry -> no_effect_proven releases reservation cleanly
    ledger.enqueueTask({ taskId: 'T-810', projectId: 'V2', waveId: 'W-C1', title: 'Timeout task', writeSet: ['a.js'], baseSha: 'aaaa'.repeat(10), budgetCapUsd: 4 });
    ledger.issuePermit({ permitId: 'prm-810a', operationKey: 'op-810a', projectId: 'V2', taskId: 'T-810' });
    const dTimeout = ledger.dispatchTaskWithPermit({
      taskId: 'T-810', permitId: 'prm-810a', operationKey: 'op-810a', reservationId: 'res-810a', estimatedCapUsd: 4,
      providerId: 'codex', modelId: 'gpt-5.3-codex', channel: 'CLI', expectedVersion: 1,
      stdoutLogPath: path.join(dir, 'a.out'), stderrLogPath: path.join(dir, 'a.err')
    });
    const ind = ledger.markExternalEffectTimeout({
      runId: dTimeout.run.run_id, fencingToken: dTimeout.fencingToken, worstCaseUsd: 4
    });
    assert.equal(ind.run.state, 'TIMED_OUT');
    assert.equal(ind.task.lifecycle_state, 'RECONCILING_UNKNOWN');
    assert.equal(ind.task.effect_state, 'INDETERMINATE');
    assert.equal(ledger.getBudgetSnapshot({ projectId: 'V2', specEpoch: 'v1' }).unresolvedLiabilityUsd, 4);

    ledger.issuePermit({ permitId: 'prm-810b', operationKey: 'op-810b', projectId: 'V2', taskId: 'T-810' });
    assert.throws(
      () => ledger.dispatchTaskWithPermit({
        taskId: 'T-810', permitId: 'prm-810b', operationKey: 'op-810b', reservationId: 'res-810b', estimatedCapUsd: 4,
        providerId: 'codex', modelId: 'gpt-5.3-codex', channel: 'CLI', expectedVersion: ind.task.expected_version,
        stdoutLogPath: path.join(dir, 'a2.out'), stderrLogPath: path.join(dir, 'a2.err')
      }),
      (err) => err instanceof ArbiterError && err.code === 'ERR_INDETERMINATE_EFFECT_BLOCKS_RETRY'
    );

    const resolved = ledger.resolveEffectReadBack({
      taskId: 'T-810', runId: dTimeout.run.run_id, noEffectProven: true, evidence: 'git diff empty on remote'
    });
    assert.equal(resolved.task.lifecycle_state, 'QUEUED');
    assert.equal(resolved.task.effect_state, 'NO_EFFECT_PROVEN');
    assert.equal(ledger.getBudgetSnapshot({ projectId: 'V2', specEpoch: 'v1' }).unresolvedLiabilityUsd, 0);

    // B: Graceful /pause survives SIGKILL as PAUSED
    ledger.enqueueTask({ taskId: 'T-811', projectId: 'V2', waveId: 'W-C1', title: 'Pause task', writeSet: ['b.js'], baseSha: 'bbbb'.repeat(10), budgetCapUsd: 3 });
    ledger.issuePermit({ permitId: 'prm-811', operationKey: 'op-811', projectId: 'V2', taskId: 'T-811' });
    const dPause = ledger.dispatchTaskWithPermit({
      taskId: 'T-811', permitId: 'prm-811', operationKey: 'op-811', reservationId: 'res-811', estimatedCapUsd: 3,
      providerId: 'codex', modelId: 'gpt-5.3-codex', channel: 'CLI', expectedVersion: 1,
      stdoutLogPath: path.join(dir, 'b.out'), stderrLogPath: path.join(dir, 'b.err'), bootId: 'boot-1'
    });
    ledger.markRunSpawned({ runId: dPause.run.run_id, fencingToken: dPause.fencingToken, osPid: 4001, bootId: 'boot-1' });
    ledger.pauseRun({
      runId: dPause.run.run_id, fencingToken: dPause.fencingToken,
      activeToolCallId: 'tc-read-1', observation: { bytes: 128 }
    });

    // C: /interrupt emits paired InterruptEvent + AgentErrorEvent with same tool_call_id
    ledger.enqueueTask({ taskId: 'T-812', projectId: 'V2', waveId: 'W-C1', title: 'Interrupt task', writeSet: ['c.js'], baseSha: 'cccc'.repeat(10), budgetCapUsd: 3 });
    ledger.issuePermit({ permitId: 'prm-812', operationKey: 'op-812', projectId: 'V2', taskId: 'T-812' });
    const dInt = ledger.dispatchTaskWithPermit({
      taskId: 'T-812', permitId: 'prm-812', operationKey: 'op-812', reservationId: 'res-812', estimatedCapUsd: 3,
      providerId: 'codex', modelId: 'gpt-5.3-codex', channel: 'CLI', expectedVersion: 1,
      stdoutLogPath: path.join(dir, 'c.out'), stderrLogPath: path.join(dir, 'c.err'), bootId: 'boot-1'
    });
    const intRes = ledger.interruptRun({
      runId: dInt.run.run_id, fencingToken: dInt.fencingToken, toolCallId: 'tc-hang-99', elapsedMs: 1200
    });
    assert.equal(intRes.withinSla, true);
    assert.equal(intRes.run.state, 'INTERRUPTED');
    const intEvents = ledger.listEvents({ taskId: 'T-812', limit: 20 });
    const errEvt = intEvents.find((e) => e.event_type === 'AGENT_ERROR_EVENT');
    assert.ok(errEvt);
    assert.equal(JSON.parse(errEvt.payload_json).tool_call_id, 'tc-hang-99');

    // D: SIGKILL mid-run with Windows PID reuse + LastBootUpTime leaves PAUSED untouched and marks RUNNING as server_restart
    ledger.enqueueTask({ taskId: 'T-813', projectId: 'V2', waveId: 'W-C1', title: 'SIGKILL PID reuse', writeSet: ['d.js'], baseSha: 'dddd'.repeat(10), budgetCapUsd: 3 });
    ledger.issuePermit({ permitId: 'prm-813', operationKey: 'op-813', projectId: 'V2', taskId: 'T-813' });
    const dKill = ledger.dispatchTaskWithPermit({
      taskId: 'T-813', permitId: 'prm-813', operationKey: 'op-813', reservationId: 'res-813', estimatedCapUsd: 3,
      providerId: 'codex', modelId: 'gpt-5.3-codex', channel: 'CLI', expectedVersion: 1,
      stdoutLogPath: path.join(dir, 'd.out'), stderrLogPath: path.join(dir, 'd.err'), bootId: 'boot-1'
    });
    ledger.markRunSpawned({
      runId: dKill.run.run_id, fencingToken: dKill.fencingToken, osPid: 5555,
      osPidStartUtc: '2026-12-07T09:00:00.000Z', bootId: 'boot-1'
    });

    const rec = ledger.reconcileOnBoot({
      currentBootId: 'boot-1',
      lastBootUpTimeUtc: '2026-12-07T08:00:00.000Z',
      isProcessAliveFn: () => true,
      verifyPidStartTimeFn: () => false, // PID reused by another OS process!
      checkWorktreeEffectFn: () => ({ noEffectProven: false, reason: 'PARTIAL_DIFF' })
    });

    assert.equal(rec.reconciledCount, 1);
    assert.equal(ledger.getRun(dPause.run.run_id).state, 'PAUSED');
    assert.equal(ledger.getTask('T-811').lifecycle_state, 'PAUSED');
    assert.equal(ledger.getTask('T-813').lifecycle_state, 'NEEDS_OWNER');
    assert.equal(ledger.getOutboxByRun(dKill.run.run_id).recovery_reason, 'server_restart');
    assert.deepEqual(JSON.parse(ledger.getOutboxByRun(dKill.run.run_id).classification_json), {
      kind: 'internal',
      retryable: false
    });
    assert.equal(ledger.verifyChain().valid, true);
  } finally {
    ledger.close();
  }
});

test('T-276 #5: Codex Pilot Protocol (ACK, Citations, Speed Rejection, Revision Separation, Divergence Quarantine, Effort & CLI Freshness)', () => {
  const dir = makeTempDir('arbiter-pilot-');
  const ledger = new ArbiterLedger(path.join(dir, 'runtime.sqlite'));
  try {
    ledger.createWave({ waveId: 'W-PL', projectId: 'V2', repoRoot: 'D:/repo' });
    ledger.enqueueTask({
      taskId: 'T-820', projectId: 'V2', waveId: 'W-PL', title: 'Pilot protocol task',
      writeSet: ['x.js'], baseSha: 'eeee'.repeat(10), budgetCapUsd: 2
    });

    // Reject missing ACK
    assert.throws(
      () => validatePilotSubmission({
        rawText: 'C1: Fixed auth bug (S0)',
        expectedTaskId: 'T-820', expectedRevisionNo: 0, expectedAttemptNo: 1, expectedProviderId: 'codex'
      }),
      (e) => e instanceof ArbiterError && e.code === 'ERR_MISSING_ASSIGNMENT_ECHO_ACK'
    );

    // Reject uncited claim
    assert.throws(
      () => validatePilotSubmission({
        rawText: 'Назначение подтверждаю — T-820 / r0 / attempt 1 / codex\nC1: Fixed auth bug without artifact',
        expectedTaskId: 'T-820', expectedRevisionNo: 0, expectedAttemptNo: 1, expectedProviderId: 'codex'
      }),
      (e) => e instanceof ArbiterError && e.code === 'ERR_UNCITED_CLAIM'
    );

    // Reject unmeasured performance claim
    assert.throws(
      () => validatePilotSubmission({
        rawText: 'Назначение подтверждаю — T-820 / r0 / attempt 1 / codex\nC1: Оптимизация сделала запрос в 3 раза быстрее (S0)',
        expectedTaskId: 'T-820', expectedRevisionNo: 0, expectedAttemptNo: 1, expectedProviderId: 'codex',
        allowedSources: ['S0']
      }),
      (e) => e instanceof ArbiterError && e.code === 'ERR_UNMEASURED_PERFORMANCE_CLAIM'
    );

    // Valid measured claim accepted
    const validText = [
      'Назначение подтверждаю — T-820 / r0 / attempt 1 / codex',
      'C1: Добавлена проверка подписи (S0, sha:abcdef1), замер latency 12ms (bench)'
    ].join('\n');
    const subOk = ledger.recordPilotSubmission({
      submissionId: 'sub-820-1',
      rawText: validText,
      expectedTaskId: 'T-820', expectedRevisionNo: 0, expectedAttemptNo: 1, expectedProviderId: 'codex',
      allowedSources: ['S0', 'sha:abcdef1']
    });
    assert.equal(subOk.accepted, true);
    assert.equal(subOk.claims.length, 1);

    // Divergent text on exact same task+revision+attempt triggers QUARANTINED_DIVERGENCE -> NEEDS_OWNER
    const divRes = ledger.recordPilotSubmission({
      submissionId: 'sub-820-div',
      rawText: 'Назначение подтверждаю — T-820 / r0 / attempt 1 / codex\nC1: Совсем другой текст (S0)',
      expectedTaskId: 'T-820', expectedRevisionNo: 0, expectedAttemptNo: 1, expectedProviderId: 'codex'
    });
    assert.equal(divRes.quarantined, true);
    assert.equal(divRes.status, 'QUARANTINED_DIVERGENCE');
    assert.equal(ledger.getTask('T-820').lifecycle_state, 'NEEDS_OWNER');

    // Opening new revision increments revision_count; old revision submission logs LATE_AUDIT without mutating task
    const revTask = ledger.openRevision({ taskId: 'T-820', newSpecEpoch: 'v2', reason: 'AC updated' });
    assert.equal(revTask.revision_count, 1);
    assert.equal(revTask.lifecycle_state, 'QUEUED');

    const late = ledger.recordPilotSubmission({
      submissionId: 'sub-820-late',
      rawText: validText,
      expectedTaskId: 'T-820', expectedRevisionNo: 0, expectedAttemptNo: 1, expectedProviderId: 'codex'
    });
    assert.equal(late.lateAudit, true);
    assert.equal(late.status, 'LATE_AUDIT');
    assert.equal(ledger.getTask('T-820').lifecycle_state, 'QUEUED');

    // Effort level & CLI freshness tracking
    const f1 = ledger.updateCliFreshness({
      providerId: 'codex', modelId: 'gpt-5.3-codex', channel: 'CLI',
      cliVersion: '0.172.0', cliLatestVersion: '0.172.0', checkedAtUtc: '2026-12-07T19:00:00.000Z'
    });
    assert.equal(f1.cli_freshness_status, 'UP_TO_DATE');
    assert.equal(f1.cli_last_checked_utc, '2026-12-07T19:00:00.000Z');

    const f2 = ledger.updateCliFreshness({
      providerId: 'claude', modelId: 'opus', channel: 'CLI',
      cliVersion: '2.1.240', cliLatestVersion: '2.1.241', checkedAtUtc: '2026-12-07T19:00:00.000Z'
    });
    assert.equal(f2.cli_freshness_status, 'UPDATE_AVAILABLE');
    assert.equal(ledger.verifyChain().valid, true);
  } finally {
    ledger.close();
  }
});

test('A3-07: usageUnknown settlement never lowers unresolved liability below remaining cap, and consumePermitInTx verifies taskId/specEpoch/writeScopeDigest', () => {
  const dir = makeTempDir('arbiter-a307-');
  const ledger = new ArbiterLedger(path.join(dir, 'runtime.sqlite'));
  try {
    ledger.createWave({ waveId: 'W-07', projectId: 'P-07', repoRoot: 'D:/repo', specEpoch: 'v1' });
    ledger.setProjectBudget({ projectId: 'P-07', specEpoch: 'v1', approvedCapUsd: 20, maxConcurrentRuns: 4 });
    ledger.enqueueTask({
      taskId: 'T-07', projectId: 'P-07', waveId: 'W-07', title: 'Bounded write',
      writeSet: ['src/app.js'], specEpoch: 'v1', baseSha: 'bbbb'.repeat(10), budgetCapUsd: 10,
    });
    const scopeDigest = computeCardHash(['src/app.js']);
    ledger.issuePermit({
      permitId: 'prm-07', operationKey: 'op-07', projectId: 'P-07', taskId: 'T-07',
      specEpoch: 'v1', writeScopeDigest: scopeDigest,
    });

    // Reject wrong taskId / wrong specEpoch / wrong writeScopeDigest before consuming
    assert.throws(
      () => consumePermitInTx(ledger.db, { permitId: 'prm-07', reservationId: 'res-missing', taskId: 'T-OTHER', specEpoch: 'v1', writeScopeDigest: scopeDigest }),
      (e) => e instanceof ArbiterError && e.code === 'ERR_PERMIT_TASK_MISMATCH',
    );
    assert.throws(
      () => consumePermitInTx(ledger.db, { permitId: 'prm-07', reservationId: 'res-missing', taskId: 'T-07', specEpoch: 'v2', writeScopeDigest: scopeDigest }),
      (e) => e instanceof ArbiterError && e.code === 'ERR_PERMIT_EPOCH_MISMATCH',
    );
    assert.throws(
      () => consumePermitInTx(ledger.db, { permitId: 'prm-07', reservationId: 'res-missing', taskId: 'T-07', specEpoch: 'v1', writeScopeDigest: 'wrong-digest' }),
      (e) => e instanceof ArbiterError && e.code === 'ERR_PERMIT_SCOPE_MISMATCH',
    );

    const dispatched = ledger.dispatchTaskWithPermit({
      taskId: 'T-07', permitId: 'prm-07', operationKey: 'op-07', reservationId: 'res-07', estimatedCapUsd: 10,
      providerId: 'codex', modelId: 'gpt-5.3-codex', channel: 'CLI', expectedVersion: 1,
      stdoutLogPath: path.join(dir, 'out.log'), stderrLogPath: path.join(dir, 'err.log'),
    });
    assert.equal(dispatched.permit.state, 'CONSUMED');

    // usageUnknown with smaller worstCaseUsd=1 must hold full remainingCap=10 instead of releasing $9
    const settled = settleReservationInTx(ledger.db, {
      reservationId: 'res-07',
      usageUnknown: true,
      worstCaseUsd: 1,
    });
    assert.equal(settled.reservation.unresolved_usd, 10);
    assert.equal(settled.snapshot.unresolvedLiabilityUsd, 10);
  } finally {
    ledger.close();
  }
});

test('T-387 #3: P1-13 durable EXPIRED permits, durable REJECTED pilot logs, INDETERMINATE outbox, usageUnknown accepted_outcomes & SETTLED release block', () => {
  const dir = makeTempDir('arbiter-t387-inv-');
  const ledger = new ArbiterLedger(path.join(dir, 'runtime.sqlite'));
  try {
    ledger.createWave({ waveId: 'W-387', projectId: 'P-387', repoRoot: 'D:/repo', specEpoch: 'v1' });
    ledger.setProjectBudget({ projectId: 'P-387', specEpoch: 'v1', approvedCapUsd: 25, maxConcurrentRuns: 4 });
    ledger.enqueueTask({
      taskId: 'T-387-EXP', projectId: 'P-387', waveId: 'W-387', title: 'Expired permit task',
      writeSet: ['src/exp.mjs'], specEpoch: 'v1', baseSha: 'cccc'.repeat(10), budgetCapUsd: 5
    });

    // 1. Standalone consumePermitInTx commits EXPIRED state before throwing
    ledger.issuePermit({
      permitId: 'prm-exp-1', operationKey: 'op-exp-1', projectId: 'P-387', taskId: 'T-387-EXP',
      specEpoch: 'v1', nowUtc: '2020-01-01T00:00:00.000Z', ttlSec: 1
    });
    assert.throws(
      () => consumePermitInTx(ledger.db, {
        permitId: 'prm-exp-1', operationKey: 'op-exp-1', reservationId: 'res-none',
        nowUtc: '2026-12-14T00:00:00.000Z'
      }),
      (e) => e instanceof ArbiterError && e.code === 'ERR_PERMIT_EXPIRED'
    );
    assert.equal(ledger.getPermit('prm-exp-1').state, 'EXPIRED');

    // 2. dispatchTaskWithPermit rolls back reservation AND persists EXPIRED permit state
    ledger.issuePermit({
      permitId: 'prm-exp-2', operationKey: 'op-exp-2', projectId: 'P-387', taskId: 'T-387-EXP',
      specEpoch: 'v1', nowUtc: '2020-01-01T00:00:00.000Z', ttlSec: 1
    });
    assert.throws(
      () => ledger.dispatchTaskWithPermit({
        taskId: 'T-387-EXP', permitId: 'prm-exp-2', operationKey: 'op-exp-2', reservationId: 'res-exp-2',
        estimatedCapUsd: 5, providerId: 'codex', modelId: 'gpt-5.3-codex', channel: 'CLI',
        expectedVersion: 1, stdoutLogPath: path.join(dir, 'e.out'), stderrLogPath: path.join(dir, 'e.err'),
        nowUtc: '2026-12-14T00:00:00.000Z'
      }),
      (e) => e instanceof ArbiterError && e.code === 'ERR_PERMIT_EXPIRED'
    );
    assert.equal(ledger.getPermit('prm-exp-2').state, 'EXPIRED');
    assert.equal(ledger.db.prepare('SELECT * FROM reservations WHERE reservation_id = ?').get('res-exp-2'), undefined);

    // 3. Pilot rejection persists REJECTED row and event despite throwing ArbiterError
    assert.throws(
      () => recordPilotSubmission(ledger.db, {
        submissionId: 'sub-bad-387',
        rawText: 'INVALID ACK LINE',
        expectedTaskId: 'T-387-EXP',
        expectedRevisionNo: 0,
        expectedAttemptNo: 1,
        expectedProviderId: 'codex'
      }),
      (e) => e instanceof ArbiterError
    );
    const rejRow = ledger.db.prepare('SELECT status FROM pilot_submissions WHERE submission_id = ?').get('sub-bad-387');
    assert.equal(rejRow?.status, 'REJECTED');
    const rejEvt = ledger.db.prepare("SELECT event_type FROM events WHERE event_id = 'pilot-rejected-sub-bad-387'").get();
    assert.equal(rejEvt?.event_type, 'PILOT_SUBMISSION_REJECTED');

    // 4. completeRun TIMED_OUT rejects acceptedOutcome=true (Audit A3 O07), sets INDETERMINATE with acceptedOutcome=false,
    //    and usageUnknown settlement increments acceptedOutcomes once when explicitly accepted at reservation level.
    ledger.enqueueTask({
      taskId: 'T-387-TO', projectId: 'P-387', waveId: 'W-387', title: 'Timeout outbox task',
      writeSet: ['src/to.mjs'], specEpoch: 'v1', baseSha: 'dddd'.repeat(10), budgetCapUsd: 5
    });
    const lease = ledger.acquireCoordinatorLease({ principalId: 'coord', bootId: 'boot-387' });
    const scopeDigestTo = computeCardHash(['src/to.mjs']);
    ledger.issuePermit({
      permitId: 'prm-to', operationKey: 'op-to', projectId: 'P-387', taskId: 'T-387-TO',
      specEpoch: 'v1', writeScopeDigest: scopeDigestTo
    });
    const dispTo = ledger.dispatchTaskWithPermit({
      taskId: 'T-387-TO', permitId: 'prm-to', operationKey: 'op-to', reservationId: 'res-to',
      estimatedCapUsd: 5, providerId: 'codex', modelId: 'gpt-5.3-codex', channel: 'CLI',
      expectedVersion: 1, stdoutLogPath: path.join(dir, 'to.out'), stderrLogPath: path.join(dir, 'to.err')
    });
    assert.throws(
      () => ledger.completeRun({
        runId: dispTo.run.run_id, fencingToken: dispTo.fencingToken, eventId: 'evt-to-387-bad',
        outcome: 'TIMED_OUT', acceptedOutcome: true
      }),
      (e) => e instanceof ArbiterError && e.code === 'ERR_INVALID_ACCEPTED_OUTCOME'
    );
    ledger.completeRun({
      runId: dispTo.run.run_id, fencingToken: dispTo.fencingToken, eventId: 'evt-to-387',
      outcome: 'TIMED_OUT', acceptedOutcome: false
    });
    const outboxAfterTo = ledger.getOutboxByRun(dispTo.run.run_id);
    assert.equal(outboxAfterTo.effect_axis, 'INDETERMINATE');

    settleReservationInTx(ledger.db, {
      reservationId: 'res-to', usageUnknown: true, acceptedOutcome: true
    });
    const repeatUnresolved = settleReservationInTx(ledger.db, {
      reservationId: 'res-to', usageUnknown: true, acceptedOutcome: true
    });
    assert.equal(repeatUnresolved.snapshot.acceptedOutcomes, 1);

    // 5. Releasing an already SETTLED reservation fails with ERR_RESERVATION_ALREADY_SETTLED
    settleReservationInTx(ledger.db, {
      reservationId: 'res-to', actualUsd: 2.5, acceptedOutcome: true
    });
    assert.throws(
      () => releaseReservationNoEffectInTx(ledger.db, { reservationId: 'res-to' }),
      (e) => e instanceof ArbiterError && e.code === 'ERR_RESERVATION_ALREADY_SETTLED'
    );
  } finally {
    ledger.close();
  }
});
