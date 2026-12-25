import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { runCli } from '../src/cli.mjs';
import { ArbiterError } from '../src/ledger/db.mjs';
import {
  ArbiterLedger,
  computeCurrentBootId,
  defaultVerifyPidStartTime,
} from '../src/ledger/state-machine.mjs';
import { settleReservationInTx } from '../src/ledger/budget-tx.mjs';

const tempDirs = [];

function makeTempDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

test.after(async () => {
  for (const dir of tempDirs) {
    try {
      await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    } catch (err) {
      if (err?.code !== 'ENOENT') throw err;
    }
  }
});

test('Audit A3 O01: openRevision preserves unresolved external effect debt and blocks blind redispatch', () => {
  const dir = makeTempDir('arbiter-a3-o01-');
  const ledger = new ArbiterLedger(path.join(dir, 'runtime.sqlite'));
  try {
    ledger.setProjectBudget({ projectId: 'P-O01', specEpoch: 'v1', approvedCapUsd: 20, maxConcurrentRuns: 4 });
    ledger.setProjectBudget({ projectId: 'P-O01', specEpoch: 'v2', approvedCapUsd: 20, maxConcurrentRuns: 4 });
    ledger.createWave({ waveId: 'W-O01', projectId: 'P-O01', repoRoot: 'D:/repo', specEpoch: 'v1', budgetCapUsd: 20 });
    ledger.enqueueTask({
      taskId: 'T-O01', projectId: 'P-O01', waveId: 'W-O01', title: 'External effect task',
      writeSet: ['src/o01.mjs'], specEpoch: 'v1', baseSha: '1'.repeat(40), budgetCapUsd: 10
    });

    let externalEffectCount = 0;
    ledger.issuePermit({ permitId: 'prm-o01-1', operationKey: 'op-o01-1', projectId: 'P-O01', taskId: 'T-O01', specEpoch: 'v1' });
    const d1 = ledger.dispatchTaskWithPermit({
      taskId: 'T-O01', permitId: 'prm-o01-1', operationKey: 'op-o01-1', reservationId: 'res-o01-1',
      estimatedCapUsd: 2, providerId: 'codex', modelId: 'gpt-6', channel: 'CLI', expectedVersion: 1,
      stdoutLogPath: path.join(dir, '1.out'), stderrLogPath: path.join(dir, '1.err')
    });
    externalEffectCount += 1;

    ledger.completeRun({
      runId: d1.run.run_id, fencingToken: d1.fencingToken, eventId: 'evt-o01-to',
      outcome: 'TIMED_OUT', costUsdActual: null
    });

    // Opening a new revision MUST NOT clear unresolved INDETERMINATE external effect debt
    ledger.openRevision({ taskId: 'T-O01', newSpecEpoch: 'v2', reason: 'Updated AC while timeout unresolved' });
    const taskRev = ledger.getTask('T-O01');
    assert.equal(taskRev.spec_epoch, 'v2');
    assert.equal(taskRev.lifecycle_state, 'QUEUED');

    ledger.issuePermit({ permitId: 'prm-o01-2', operationKey: 'op-o01-2', projectId: 'P-O01', taskId: 'T-O01', specEpoch: 'v2' });
    assert.throws(
      () => ledger.dispatchTaskWithPermit({
        taskId: 'T-O01', permitId: 'prm-o01-2', operationKey: 'op-o01-2', reservationId: 'res-o01-2',
        estimatedCapUsd: 2, providerId: 'codex', modelId: 'gpt-6', channel: 'CLI',
        stdoutLogPath: path.join(dir, '2.out'), stderrLogPath: path.join(dir, '2.err')
      }),
      (err) => err instanceof ArbiterError && err.code === 'ERR_INDETERMINATE_EFFECT_BLOCKS_RETRY' && err.details.unresolvedEffects.length === 1
    );
    assert.equal(externalEffectCount, 1);

    // Also block leaseTask while unresolved debt exists
    assert.throws(
      () => ledger.leaseTask({ taskId: 'T-O01', providerId: 'codex', modelId: 'gpt-6', channel: 'CLI' }),
      (err) => err instanceof ArbiterError && err.code === 'ERR_INDETERMINATE_EFFECT_BLOCKS_RETRY'
    );

    // Once read-back proves no effect, retry is allowed cleanly
    const resolved = ledger.resolveEffectReadBack({
      taskId: 'T-O01', runId: d1.run.run_id, noEffectProven: true, evidence: 'verified clean remote', eventId: 'evt-o01-rb'
    });
    assert.equal(resolved.remainingUnresolvedCount, 0);
    assert.equal(resolved.task.lifecycle_state, 'QUEUED');

    const d2 = ledger.dispatchTaskWithPermit({
      taskId: 'T-O01', permitId: 'prm-o01-2', operationKey: 'op-o01-2', reservationId: 'res-o01-2',
      estimatedCapUsd: 2, providerId: 'codex', modelId: 'gpt-6', channel: 'CLI',
      stdoutLogPath: path.join(dir, '2.out'), stderrLogPath: path.join(dir, '2.err')
    });
    assert.equal(d2.task.lifecycle_state, 'RUNNING');
  } finally {
    ledger.close();
  }
});

test('Audit A3 O02: late completeRun never resurrects CANCELLED task and records cost in both orderings', () => {
  const dir = makeTempDir('arbiter-a3-o02-');
  const ledger = new ArbiterLedger(path.join(dir, 'runtime.sqlite'));
  try {
    ledger.setProjectBudget({ projectId: 'P-O02A', specEpoch: 'v1', approvedCapUsd: 20, maxConcurrentRuns: 4 });
    ledger.setProjectBudget({ projectId: 'P-O02B', specEpoch: 'v1', approvedCapUsd: 20, maxConcurrentRuns: 4 });
    ledger.createWave({ waveId: 'W-O02A', projectId: 'P-O02A', repoRoot: 'D:/repo', budgetCapUsd: 20 });
    ledger.createWave({ waveId: 'W-O02B', projectId: 'P-O02B', repoRoot: 'D:/repo', budgetCapUsd: 20 });

    // Ordering A: cancel first, late SUCCEEDED second
    ledger.enqueueTask({ taskId: 'T-O02A', projectId: 'P-O02A', waveId: 'W-O02A', title: 'Cancel first', baseSha: '2'.repeat(40), budgetCapUsd: 5 });
    ledger.issuePermit({ permitId: 'prm-o02a', operationKey: 'op-o02a', projectId: 'P-O02A', taskId: 'T-O02A' });
    const dA = ledger.dispatchTaskWithPermit({
      taskId: 'T-O02A', permitId: 'prm-o02a', operationKey: 'op-o02a', reservationId: 'res-o02a',
      estimatedCapUsd: 2, providerId: 'codex', modelId: 'gpt-6', channel: 'CLI', expectedVersion: 1,
      stdoutLogPath: path.join(dir, 'a.out'), stderrLogPath: path.join(dir, 'a.err')
    });
    ledger.transitionTask({ taskId: 'T-O02A', toState: 'CANCELLED', cancelIntent: 'STOPPED', eventId: 'evt-o02a-cancel' });
    const lateA = ledger.completeRun({
      runId: dA.run.run_id, fencingToken: dA.fencingToken, eventId: 'evt-o02a-late',
      outcome: 'SUCCEEDED', costUsdActual: 0.75, acceptedOutcome: true
    });
    assert.equal(lateA.lateAfterCancel, true);
    assert.equal(lateA.taskMutated, false);
    assert.equal(ledger.getTask('T-O02A').lifecycle_state, 'CANCELLED');
    assert.equal(ledger.getTask('T-O02A').cancel_intent, 'STOPPED');
    assert.equal(ledger.getBudgetSnapshot({ projectId: 'P-O02A', specEpoch: 'v1' }).settledUsd, 0.75);
    assert.equal(ledger.getBudgetSnapshot({ projectId: 'P-O02A', specEpoch: 'v1' }).acceptedOutcomes, 0);

    // Ordering B: SUCCEEDED first, cancel second
    ledger.enqueueTask({ taskId: 'T-O02B', projectId: 'P-O02B', waveId: 'W-O02B', title: 'Complete first', baseSha: '2'.repeat(40), budgetCapUsd: 5 });
    ledger.issuePermit({ permitId: 'prm-o02b', operationKey: 'op-o02b', projectId: 'P-O02B', taskId: 'T-O02B' });
    const dB = ledger.dispatchTaskWithPermit({
      taskId: 'T-O02B', permitId: 'prm-o02b', operationKey: 'op-o02b', reservationId: 'res-o02b',
      estimatedCapUsd: 2, providerId: 'codex', modelId: 'gpt-6', channel: 'CLI', expectedVersion: 1,
      stdoutLogPath: path.join(dir, 'b.out'), stderrLogPath: path.join(dir, 'b.err')
    });
    ledger.completeRun({
      runId: dB.run.run_id, fencingToken: dB.fencingToken, eventId: 'evt-o02b-done',
      outcome: 'SUCCEEDED', costUsdActual: 0.75
    });
    ledger.transitionTask({ taskId: 'T-O02B', toState: 'CANCELLED', eventId: 'evt-o02b-cancel' });
    assert.equal(ledger.getTask('T-O02B').lifecycle_state, 'CANCELLED');
    assert.equal(ledger.getTask('T-O02B').cancel_intent, 'STOPPED');
    assert.equal(ledger.getBudgetSnapshot({ projectId: 'P-O02B', specEpoch: 'v1' }).settledUsd, 0.75);
  } finally {
    ledger.close();
  }
});

test('Audit A3 O03: single review-validity predicate guards TRAIN_QUEUED and detects single-field drift', () => {
  const dir = makeTempDir('arbiter-a3-o03-');
  const ledger = new ArbiterLedger(path.join(dir, 'runtime.sqlite'));
  try {
    const baseSha = 'a'.repeat(40);
    const headSha = 'b'.repeat(40);
    const otherHead = 'c'.repeat(40);
    const otherBase = 'd'.repeat(40);
    ledger.createWave({ waveId: 'W-O03', projectId: 'P-O03', repoRoot: 'D:/repo', specEpoch: 'v1' });
    ledger.enqueueTask({ taskId: 'T-O03', projectId: 'P-O03', waveId: 'W-O03', title: 'Review gate', baseSha, specEpoch: 'v1' });
    const lease = ledger.leaseTask({ taskId: 'T-O03', providerId: 'claude', modelId: 'opus', channel: 'CLI' });
    ledger.transitionTask({ taskId: 'T-O03', toState: 'RUNNING', eventId: 'evt-o03-run' });
    ledger.transitionTask({ taskId: 'T-O03', toState: 'VERIFYING', headSha, eventId: 'evt-o03-ver' });
    ledger.transitionTask({ taskId: 'T-O03', toState: 'IN_REVIEW', eventId: 'evt-o03-rev' });

    // 1. Direct transition IN_REVIEW -> TRAIN_QUEUED without review MUST fail
    assert.throws(
      () => ledger.transitionTask({ taskId: 'T-O03', toState: 'TRAIN_QUEUED', eventId: 'evt-o03-norev' }),
      (err) => err instanceof ArbiterError && err.code === 'ERR_REVIEW_REQUIRED_FOR_TRAIN'
    );

    // 2. Valid APPROVE transitions cleanly to TRAIN_QUEUED
    ledger.recordReview({
      reviewId: 'rev-o03-1', taskId: 'T-O03', assignmentId: lease.assignment.assignment_id,
      reviewerProviderId: 'codex', reviewerModelId: 'gpt-6', reviewerVendorFamily: 'openai',
      authorVendorFamily: 'anthropic', independenceScore: 0.95, headSha, baseSha,
      diffDigest: 'sha256:o03', verdict: 'APPROVE', eventId: 'evt-o03-app'
    });
    assert.equal(ledger.getTask('T-O03').lifecycle_state, 'TRAIN_QUEUED');

    // 3. Single-field mutation matrix: each mutation alone MUST invalidate review & trigger drift
    const mutations = [
      { label: 'head_sha', sql: 'UPDATE tasks SET head_sha = ? WHERE task_id = ?', val: otherHead, reason: 'HEAD_SHA_MISMATCH' },
      { label: 'base_sha', sql: 'UPDATE tasks SET base_sha = ? WHERE task_id = ?', val: otherBase, reason: 'BASE_SHA_MISMATCH' },
      { label: 'spec_epoch', sql: 'UPDATE tasks SET spec_epoch = ? WHERE task_id = ?', val: 'v2', reason: 'SPEC_EPOCH_MISMATCH' },
      { label: 'revision_count', sql: 'UPDATE tasks SET revision_count = ? WHERE task_id = ?', val: 1, reason: 'REVISION_MISMATCH' },
    ];
    for (const m of mutations) {
      ledger.db.prepare('UPDATE tasks SET head_sha = ?, base_sha = ?, spec_epoch = ?, revision_count = 0, lifecycle_state = ? WHERE task_id = ?')
        .run(headSha, baseSha, 'v1', 'TRAIN_QUEUED', 'T-O03');
      ledger.db.prepare(m.sql).run(m.val, 'T-O03');
      const derived = ledger.computeDerivedTaskStatus('T-O03');
      assert.equal(derived.derivedState, 'IN_REVIEW', `${m.label}: derivedState must be IN_REVIEW`);
      assert.equal(derived.driftDetected, true, `${m.label}: driftDetected must be true`);
      assert.equal(derived.latestReviewValid, false, `${m.label}: latestReviewValid must be false`);
      assert.equal(derived.latestReviewInvalidReason, m.reason, `${m.label}: unexpected reason`);
    }
  } finally {
    ledger.close();
  }
});

test('Audit A3 O04: immutable settled spend survives openRevision spec_epoch change for task cap', () => {
  const dir = makeTempDir('arbiter-a3-o04-');
  const ledger = new ArbiterLedger(path.join(dir, 'runtime.sqlite'));
  try {
    ledger.setProjectBudget({ projectId: 'P-O04', specEpoch: 'v1', approvedCapUsd: 10, maxConcurrentRuns: 4 });
    ledger.setProjectBudget({ projectId: 'P-O04', specEpoch: 'v2', approvedCapUsd: 10, maxConcurrentRuns: 4 });
    ledger.createWave({ waveId: 'W-O04', projectId: 'P-O04', repoRoot: 'D:/repo', specEpoch: 'v1', budgetCapUsd: 10 });
    ledger.enqueueTask({ taskId: 'T-O04', projectId: 'P-O04', waveId: 'W-O04', title: 'Cap task', baseSha: '4'.repeat(40), specEpoch: 'v1', budgetCapUsd: 5 });

    ledger.issuePermit({ permitId: 'prm-o04-1', operationKey: 'op-o04-1', projectId: 'P-O04', taskId: 'T-O04', specEpoch: 'v1' });
    ledger.dispatchTaskWithPermit({
      taskId: 'T-O04', permitId: 'prm-o04-1', operationKey: 'op-o04-1', reservationId: 'res-o04-1',
      estimatedCapUsd: 3, providerId: 'codex', modelId: 'gpt-6', channel: 'CLI', expectedVersion: 1,
      stdoutLogPath: path.join(dir, '1.out'), stderrLogPath: path.join(dir, '1.err')
    });
    ledger.recordIncrementalSpend({ reservationId: 'res-o04-1', spendEventId: 'sp-o04-1', deltaUsd: 2.8 });

    // Open revision to v2: unused $0.2 is released, spent $2.8 MUST remain counted against task cap $5
    ledger.openRevision({ taskId: 'T-O04', newSpecEpoch: 'v2', reason: 'Epoch bump after $2.8 spent' });

    // Audit A3 O01 now escalates active POSSIBLE effects on openRevision; resolve read-back before retry
    ledger.resolveEffectReadBack({ taskId: 'T-O04', noEffectProven: true, evidence: 'verified no overlap', eventId: 'evt-o04-rb' });

    ledger.issuePermit({ permitId: 'prm-o04-2', operationKey: 'op-o04-2', projectId: 'P-O04', taskId: 'T-O04', specEpoch: 'v2' });
    assert.throws(
      () => ledger.dispatchTaskWithPermit({
        taskId: 'T-O04', permitId: 'prm-o04-2', operationKey: 'op-o04-2', reservationId: 'res-o04-2',
        estimatedCapUsd: 4, providerId: 'codex', modelId: 'gpt-6', channel: 'CLI',
        stdoutLogPath: path.join(dir, '2.out'), stderrLogPath: path.join(dir, '2.err')
      }),
      (err) => err instanceof ArbiterError && err.code === 'ERR_TASK_BUDGET_CAP_EXCEEDED'
    );

    assert.throws(
      () => ledger.dispatchTaskWithPermit({
        taskId: 'T-O04', permitId: 'prm-o04-2', operationKey: 'op-o04-2', reservationId: 'res-o04-2',
        estimatedCapUsd: 2.21, providerId: 'codex', modelId: 'gpt-6', channel: 'CLI',
        stdoutLogPath: path.join(dir, '2.out'), stderrLogPath: path.join(dir, '2.err')
      }),
      (err) => err instanceof ArbiterError && err.code === 'ERR_TASK_BUDGET_CAP_EXCEEDED'
    );

    const ok = ledger.dispatchTaskWithPermit({
      taskId: 'T-O04', permitId: 'prm-o04-2', operationKey: 'op-o04-2', reservationId: 'res-o04-2',
      estimatedCapUsd: 2.2, providerId: 'codex', modelId: 'gpt-6', channel: 'CLI',
      stdoutLogPath: path.join(dir, '2.out'), stderrLogPath: path.join(dir, '2.err')
    });
    assert.equal(ok.task.lifecycle_state, 'RUNNING');
  } finally {
    ledger.close();
  }
});

test('Audit A3 O05: resolveEffectReadBack decouples cost settlement ($0 and $1.25) and rejects unknown runId', () => {
  const dir = makeTempDir('arbiter-a3-o05-');
  const ledger = new ArbiterLedger(path.join(dir, 'runtime.sqlite'));
  try {
    ledger.setProjectBudget({ projectId: 'P-O05', specEpoch: 'v1', approvedCapUsd: 20, maxConcurrentRuns: 4 });
    ledger.createWave({ waveId: 'W-O05', projectId: 'P-O05', repoRoot: 'D:/repo', budgetCapUsd: 20 });

    for (const [suffix, actualCost] of [['ZERO', 0], ['KNOWN', 1.25]]) {
      const taskId = `T-O05-${suffix}`;
      ledger.enqueueTask({ taskId, projectId: 'P-O05', waveId: 'W-O05', title: suffix, baseSha: '5'.repeat(40), budgetCapUsd: 5 });
      ledger.issuePermit({ permitId: `prm-${suffix}`, operationKey: `op-${suffix}`, projectId: 'P-O05', taskId });
      const d = ledger.dispatchTaskWithPermit({
        taskId, permitId: `prm-${suffix}`, operationKey: `op-${suffix}`, reservationId: `res-${suffix}`,
        estimatedCapUsd: 2, providerId: 'codex', modelId: 'gpt-6', channel: 'CLI', expectedVersion: 1,
        stdoutLogPath: path.join(dir, `${suffix}.out`), stderrLogPath: path.join(dir, `${suffix}.err`)
      });
      ledger.completeRun({
        runId: d.run.run_id, fencingToken: d.fencingToken, eventId: `evt-to-${suffix}`,
        outcome: 'TIMED_OUT', costUsdActual: actualCost
      });

      // Unknown runId MUST fail closed without clearing debt
      assert.throws(
        () => ledger.resolveEffectReadBack({ taskId, runId: 'run-does-not-exist', noEffectProven: true, eventId: `evt-bad-${suffix}` }),
        (err) => err instanceof ArbiterError && err.code === 'ERR_RUN_NOT_FOUND'
      );
      assert.equal(ledger.getTask(taskId).lifecycle_state, 'RECONCILING_UNKNOWN');

      // Settled reservation ($0 or $1.25) MUST still allow resolving effect to QUEUED while keeping immutable spend
      const rb = ledger.resolveEffectReadBack({
        taskId, runId: d.run.run_id, noEffectProven: true, evidence: 'no remote write', eventId: `evt-rb-${suffix}`
      });
      assert.equal(rb.costAlreadySettled, true);
      assert.equal(rb.settledUsd, actualCost);
      assert.equal(rb.task.lifecycle_state, 'QUEUED');

      // Exact replay is idempotent with zero additional spend
      const replay = ledger.resolveEffectReadBack({
        taskId, runId: d.run.run_id, noEffectProven: true, evidence: 'no remote write', eventId: `evt-rb-${suffix}`
      });
      assert.equal(replay.duplicate, true);
    }

    assert.equal(ledger.getBudgetSnapshot({ projectId: 'P-O05', specEpoch: 'v1' }).settledUsd, 1.25);
  } finally {
    ledger.close();
  }
});

test('Audit A3 O06: late settlement syncs project/wave/run/model totals identically and timeout sets RED health light', () => {
  const dir = makeTempDir('arbiter-a3-o06-');
  const ledger = new ArbiterLedger(path.join(dir, 'runtime.sqlite'));
  try {
    ledger.setProjectBudget({ projectId: 'P-O06', specEpoch: 'v1', approvedCapUsd: 20, maxConcurrentRuns: 4 });
    ledger.createWave({ waveId: 'W-O06', projectId: 'P-O06', repoRoot: 'D:/repo', budgetCapUsd: 20 });
    ledger.enqueueTask({ taskId: 'T-O06-LATE', projectId: 'P-O06', waveId: 'W-O06', title: 'Late settle', baseSha: '6'.repeat(40), budgetCapUsd: 5 });

    ledger.issuePermit({ permitId: 'prm-o06', operationKey: 'op-o06', projectId: 'P-O06', taskId: 'T-O06-LATE' });
    const d = ledger.dispatchTaskWithPermit({
      taskId: 'T-O06-LATE', permitId: 'prm-o06', operationKey: 'op-o06', reservationId: 'res-o06',
      estimatedCapUsd: 3, providerId: 'codex', modelId: 'gpt-6-o06', channel: 'CLI', expectedVersion: 1,
      stdoutLogPath: path.join(dir, 'o06.out'), stderrLogPath: path.join(dir, 'o06.err')
    });
    ledger.completeRun({
      runId: d.run.run_id, fencingToken: d.fencingToken, eventId: 'evt-o06-to',
      outcome: 'TIMED_OUT', costUsdActual: null
    });

    // First timeout marks provider RED and excludes it from onlyEnabledGreen
    const greenAfterTo = ledger.getStats({ providerId: 'codex', modelId: 'gpt-6-o06', onlyEnabledGreen: true });
    assert.equal(greenAfterTo.rows.length, 0);
    const allAfterTo = ledger.getStats({ providerId: 'codex', modelId: 'gpt-6-o06' });
    assert.equal(allAfterTo.rows[0].health_light, 'RED');
    assert.equal(allAfterTo.rows[0].lastFailureReason, 'RUN_TIMEOUT_OR_CRASH');

    // Late settlement + repeat syncs project, wave, run, and telemetry identically to $1.35
    settleReservationInTx(ledger.db, { reservationId: 'res-o06', actualUsd: 1.35 });
    const rep = settleReservationInTx(ledger.db, { reservationId: 'res-o06', actualUsd: 1.35 });
    assert.equal(rep.duplicate, true);

    const snap = ledger.getBudgetSnapshot({ projectId: 'P-O06', specEpoch: 'v1' });
    const wave = ledger.db.prepare('SELECT spent_usd FROM waves WHERE wave_id = ?').get('W-O06');
    const run = ledger.getRun(d.run.run_id);
    const stats = ledger.getStats({ providerId: 'codex', modelId: 'gpt-6-o06' });
    assert.equal(snap.settledUsd, 1.35);
    assert.equal(wave.spent_usd, 1.35);
    assert.equal(run.cost_usd_actual, 1.35);
    assert.equal(stats.rows[0].cost_usd_total, 1.35);
    assert.equal(stats.summary.healthPolicy.timeoutRedThreshold, 1);

    // Subsequent successful run recovers health light to GREEN
    ledger.resolveEffectReadBack({ taskId: 'T-O06-LATE', runId: d.run.run_id, noEffectProven: true, eventId: 'evt-o06-rb' });
    ledger.issuePermit({ permitId: 'prm-o06-2', operationKey: 'op-o06-2', projectId: 'P-O06', taskId: 'T-O06-LATE' });
    const d2 = ledger.dispatchTaskWithPermit({
      taskId: 'T-O06-LATE', permitId: 'prm-o06-2', operationKey: 'op-o06-2', reservationId: 'res-o06-2',
      estimatedCapUsd: 2, providerId: 'codex', modelId: 'gpt-6-o06', channel: 'CLI',
      stdoutLogPath: path.join(dir, 'o06-2.out'), stderrLogPath: path.join(dir, 'o06-2.err')
    });
    ledger.completeRun({
      runId: d2.run.run_id, fencingToken: d2.fencingToken, eventId: 'evt-o06-ok',
      outcome: 'SUCCEEDED', costUsdActual: 0.65
    });
    const statsOk = ledger.getStats({ providerId: 'codex', modelId: 'gpt-6-o06', onlyEnabledGreen: true });
    assert.equal(statsOk.rows.length, 1);
    assert.equal(statsOk.rows[0].cost_usd_total, 2.0);
  } finally {
    ledger.close();
  }
});

test('Audit A3 O07: completeRun payload idempotency, acceptedOutcome guard, and partial setProjectBudget update', () => {
  const dir = makeTempDir('arbiter-a3-o07-');
  const dbPath = path.join(dir, 'runtime.sqlite');
  let ledger = new ArbiterLedger(dbPath);
  try {
    ledger.setProjectBudget({ projectId: 'P-O07', specEpoch: 'v1', approvedCapUsd: 10, maxConcurrentRuns: 4 });
    ledger.createWave({ waveId: 'W-O07', projectId: 'P-O07', repoRoot: 'D:/repo', budgetCapUsd: 10 });
    ledger.enqueueTask({ taskId: 'T-O07', projectId: 'P-O07', waveId: 'W-O07', title: 'O07', baseSha: '7'.repeat(40), budgetCapUsd: 5 });
    ledger.issuePermit({ permitId: 'prm-o07', operationKey: 'op-o07', projectId: 'P-O07', taskId: 'T-O07' });
    const d = ledger.dispatchTaskWithPermit({
      taskId: 'T-O07', permitId: 'prm-o07', operationKey: 'op-o07', reservationId: 'res-o07',
      estimatedCapUsd: 3, providerId: 'codex', modelId: 'gpt-6', channel: 'CLI', expectedVersion: 1,
      stdoutLogPath: path.join(dir, 'o07.out'), stderrLogPath: path.join(dir, 'o07.err')
    });

    // FAILED with acceptedOutcome=true MUST be rejected
    assert.throws(
      () => ledger.completeRun({
        runId: d.run.run_id, fencingToken: d.fencingToken, eventId: 'evt-o07-bad',
        outcome: 'FAILED', acceptedOutcome: true
      }),
      (err) => err instanceof ArbiterError && err.code === 'ERR_INVALID_ACCEPTED_OUTCOME'
    );

    // Lowering cap from 10 to 1 without maxConcurrentRuns MUST preserve 4 and flag overBudget
    const updatedSnap = ledger.setProjectBudget({ projectId: 'P-O07', specEpoch: 'v1', approvedCapUsd: 1 });
    assert.equal(updatedSnap.maxConcurrentRuns, 4);
    assert.equal(updatedSnap.overBudget, true);
    assert.equal(updatedSnap.overBudgetUsd, 2);

    ledger.close();
    ledger = new ArbiterLedger(dbPath);
    assert.equal(ledger.getBudgetSnapshot({ projectId: 'P-O07', specEpoch: 'v1' }).maxConcurrentRuns, 4);

    // Explicit replacePolicy resets omitted maxConcurrentRuns to default 32
    assert.equal(
      ledger.setProjectBudget({ projectId: 'P-O07', specEpoch: 'v1', approvedCapUsd: 10, replacePolicy: true }).maxConcurrentRuns,
      32
    );

    // Complete run and replay with conflicting outcome / cost / headSha
    ledger.completeRun({
      runId: d.run.run_id, fencingToken: d.fencingToken, eventId: 'evt-o07-done',
      outcome: 'SUCCEEDED', costUsdActual: 1.0, headSha: '8'.repeat(40)
    });
    const exactReplay = ledger.completeRun({
      runId: d.run.run_id, fencingToken: d.fencingToken, eventId: 'evt-o07-done',
      outcome: 'SUCCEEDED', costUsdActual: 1.0, headSha: '8'.repeat(40)
    });
    assert.equal(exactReplay.duplicate, true);

    assert.throws(
      () => ledger.completeRun({
        runId: d.run.run_id, fencingToken: d.fencingToken, eventId: 'evt-o07-done',
        outcome: 'FAILED', costUsdActual: 1.0, headSha: '8'.repeat(40)
      }),
      (err) => err instanceof ArbiterError && err.code === 'ERR_IDEMPOTENCY_CONFLICT'
    );
    assert.throws(
      () => ledger.completeRun({
        runId: d.run.run_id, fencingToken: d.fencingToken, eventId: 'evt-o07-done',
        outcome: 'SUCCEEDED', costUsdActual: 2.0, headSha: '8'.repeat(40)
      }),
      (err) => err instanceof ArbiterError && err.code === 'ERR_IDEMPOTENCY_CONFLICT'
    );
  } finally {
    ledger.close();
  }
});

test('Audit A3 O08: reconcile detects spoofed PID start time and doctor validates full schema in fast & full modes', () => {
  const dir = makeTempDir('arbiter-a3-o08-');
  const dbPath = path.join(dir, 'runtime.sqlite');
  let ledgerClosed = false;
  const ledger = new ArbiterLedger(dbPath);
  try {
    ledger.setProjectBudget({ projectId: 'P-O08', specEpoch: 'v1', approvedCapUsd: 10, maxConcurrentRuns: 4 });
    ledger.createWave({ waveId: 'W-O08', projectId: 'P-O08', repoRoot: 'D:/repo', budgetCapUsd: 10 });
    ledger.enqueueTask({ taskId: 'T-O08', projectId: 'P-O08', waveId: 'W-O08', title: 'Spoofed PID', baseSha: '9'.repeat(40), budgetCapUsd: 5 });
    ledger.issuePermit({ permitId: 'prm-o08', operationKey: 'op-o08', projectId: 'P-O08', taskId: 'T-O08' });
    const d = ledger.dispatchTaskWithPermit({
      taskId: 'T-O08', permitId: 'prm-o08', operationKey: 'op-o08', reservationId: 'res-o08',
      estimatedCapUsd: 1, providerId: 'codex', modelId: 'gpt-6', channel: 'CLI', expectedVersion: 1,
      stdoutLogPath: path.join(dir, 'o08.out'), stderrLogPath: path.join(dir, 'o08.err'),
      bootId: computeCurrentBootId()
    });
    // Live PID, same bootId, impossible old start timestamp 2001-04-07
    ledger.markRunSpawned({
      runId: d.run.run_id, fencingToken: d.fencingToken, osPid: process.pid,
      osPidStartUtc: '2001-04-07T00:00:00.000Z', bootId: computeCurrentBootId()
    });
    ledger.close();
    ledgerClosed = true;

    const rec = runCli(['reconcile', '--db', dbPath]);
    assert.equal(rec.exitCode, 0);
    assert.equal(rec.data.reconciledCount, 1);
    assert.equal(rec.data.reconciled[0].finalState, 'NEEDS_OWNER');

    // Also unit-check post-boot PID reuse (recorded start earlier than actual process start by >5s)
    const fakeEarlier = new Date(Date.now() - 600_000).toISOString();
    const fakeActual = new Date(Date.now() - 60_000).toISOString();
    assert.equal(defaultVerifyPidStartTime({ os_pid: process.pid, os_pid_start_utc: fakeEarlier }, () => fakeActual), false);

    // Doctor on foreign WAL DB (full & --fast) -> corrupt exitCode 2
    const foreignDbPath = path.join(dir, 'foreign.sqlite');
    const foreign = new DatabaseSync(foreignDbPath);
    foreign.exec('PRAGMA journal_mode = WAL; CREATE TABLE unrelated (id INTEGER PRIMARY KEY);');
    foreign.close();
    for (const args of [['doctor', '--db', foreignDbPath, '--json'], ['doctor', '--db', foreignDbPath, '--fast', '--json']]) {
      const docForeign = runCli(args);
      assert.equal(docForeign.exitCode, 2);
      assert.equal(docForeign.data.status, 'corrupt');
      assert.equal(docForeign.data.schemaReady, false);
      assert.ok(docForeign.data.missingTables.includes('tasks'));
    }

    // Doctor on partial DB missing tasks -> corrupt exitCode 2
    const partialDbPath = path.join(dir, 'partial.sqlite');
    const partialInit = new ArbiterLedger(partialDbPath);
    partialInit.close();
    const partialRaw = new DatabaseSync(partialDbPath);
    partialRaw.exec('PRAGMA foreign_keys = OFF; DROP TABLE tasks;');
    partialRaw.close();
    const docPartial = runCli(['doctor', '--db', partialDbPath, '--json']);
    assert.equal(docPartial.exitCode, 2);
    assert.equal(docPartial.data.status, 'corrupt');
    assert.ok(docPartial.data.findings.some((f) => f.code === 'ARBITER_SCHEMA_INCOMPLETE'));

    // Doctor on outdated user_version=1 complete schema -> degraded exitCode 0
    const oldDbPath = path.join(dir, 'old-v1.sqlite');
    const oldInit = new ArbiterLedger(oldDbPath);
    oldInit.close();
    const oldRaw = new DatabaseSync(oldDbPath);
    oldRaw.exec('PRAGMA user_version = 1;');
    oldRaw.close();
    const docOld = runCli(['doctor', '--db', oldDbPath, '--json']);
    assert.equal(docOld.exitCode, 0);
    assert.equal(docOld.data.status, 'degraded');
    assert.equal(docOld.data.schemaReady, false);
    assert.ok(docOld.data.findings.some((f) => f.code === 'ARBITER_SCHEMA_VERSION_OUTDATED'));
  } finally {
    if (!ledgerClosed) ledger.close();
  }
});
