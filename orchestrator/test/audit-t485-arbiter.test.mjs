import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { ArbiterError } from '../src/ledger/db.mjs';
import {
  ArbiterLedger,
  computeCurrentBootId,
  defaultVerifyPidStartTime,
} from '../src/ledger/state-machine.mjs';
import { settleReservationInTx } from '../src/ledger/budget-tx.mjs';
import { inspectPullRequestAntiToctou } from '../src/merge-train/refinery.mjs';
import {
  assertCrossVendorReviewEligible,
  computeFiveAxisIndependenceScore,
} from '../src/review/cross-review-engine.mjs';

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
    void err;
  }
  }
});

function expectArbiterError(fn, code, statusCode) {
  let caught = null;
  try {
    fn();
  } catch (err) {
    caught = err;
  }
  assert.ok(caught, `expected ArbiterError(${code ?? '*'}) but no error was thrown`);
  assert.ok(caught instanceof ArbiterError, `expected ArbiterError, got ${caught?.constructor?.name}`);
  if (code !== undefined) assert.equal(caught.code, code);
  if (statusCode !== undefined) assert.equal(caught.statusCode, statusCode);
  return caught;
}

function setupLedger(dir, tag, { specEpoch = 'v1', cap = 20, taskCap = 10, baseSha = 'a'.repeat(40), dbName = 'runtime.sqlite' } = {}) {
  const ledger = new ArbiterLedger(path.join(dir, dbName));
  const projectId = `P-${tag}`;
  const waveId = `W-${tag}`;
  const taskId = `T-${tag}`;
  ledger.setProjectBudget({ projectId, specEpoch, approvedCapUsd: cap, maxConcurrentRuns: 4 });
  ledger.createWave({ waveId, projectId, repoRoot: 'D:/repo', specEpoch, budgetCapUsd: cap });
  ledger.enqueueTask({ taskId, projectId, waveId, title: tag, baseSha, specEpoch, budgetCapUsd: taskCap });
  return { ledger, projectId, waveId, taskId };
}

function dispatchLedgerTask(ledger, dir, { taskId, projectId, specEpoch = 'v1', permitId, opKey, resId, suffix, modelId = 'gpt-6' }) {
  ledger.issuePermit({ permitId, operationKey: opKey, projectId, taskId, specEpoch });
  return ledger.dispatchTaskWithPermit({
    taskId,
    permitId,
    operationKey: opKey,
    reservationId: resId,
    estimatedCapUsd: 2,
    providerId: 'codex',
    modelId,
    channel: 'CLI',
    stdoutLogPath: path.join(dir, `${suffix}.out`),
    stderrLogPath: path.join(dir, `${suffix}.err`),
  });
}

function waveSpend(ledger, waveId) {
  return Number(ledger.db.prepare('SELECT spent_usd FROM waves WHERE wave_id = ?').get(waveId).spent_usd);
}

function telemetryRows(ledger, modelId) {
  return ledger.getStats({ providerId: 'codex', modelId }).rows;
}

// ---------------------------------------------------------------------------
// O01
// ---------------------------------------------------------------------------

test('T-485 O01: openRevision on an active RUNNING run escalates POSSIBLE effect to INDETERMINATE and blocks retry until read-back', () => {
  const dir = makeTempDir('t485-o01-');
  const { ledger, projectId, taskId } = setupLedger(dir, 'O01');
  ledger.setProjectBudget({ projectId, specEpoch: 'v2', approvedCapUsd: 20, maxConcurrentRuns: 4 });
  try {
    const d1 = dispatchLedgerTask(ledger, dir, {
      taskId, projectId, permitId: 'prm-o01-1', opKey: 'op-o01-1', resId: 'res-o01-1', suffix: 'o01-1',
    });
    assert.equal(ledger.getOutboxByRun(d1.run.run_id).effect_axis, 'POSSIBLE');

    ledger.openRevision({ taskId, newSpecEpoch: 'v2', reason: 'AC changed while effect unresolved', eventId: 'evt-o01-rev' });

    assert.equal(ledger.getOutboxByRun(d1.run.run_id).effect_axis, 'INDETERMINATE');
    assert.equal(ledger.getAssignment(d1.assignment.assignment_id).status, 'RECONCILING');
    assert.equal(ledger.getTask(taskId).spec_epoch, 'v2');
    assert.equal(ledger.getTask(taskId).lifecycle_state, 'QUEUED');

    ledger.issuePermit({ permitId: 'prm-o01-2', operationKey: 'op-o01-2', projectId, taskId, specEpoch: 'v2' });
    const blockedDispatch = expectArbiterError(() => ledger.dispatchTaskWithPermit({
      taskId,
      permitId: 'prm-o01-2',
      operationKey: 'op-o01-2',
      reservationId: 'res-o01-2',
      estimatedCapUsd: 2,
      providerId: 'codex',
      modelId: 'gpt-6',
      channel: 'CLI',
      stdoutLogPath: path.join(dir, 'o01-2.out'),
      stderrLogPath: path.join(dir, 'o01-2.err'),
    }), 'ERR_INDETERMINATE_EFFECT_BLOCKS_RETRY', 409);
    assert.equal(blockedDispatch.details.unresolvedEffects.length, 1);

    expectArbiterError(
      () => ledger.leaseTask({ taskId, providerId: 'codex', modelId: 'gpt-6', channel: 'CLI' }),
      'ERR_INDETERMINATE_EFFECT_BLOCKS_RETRY',
      409,
    );

    const rb = ledger.resolveEffectReadBack({
      taskId,
      runId: d1.run.run_id,
      noEffectProven: true,
      evidence: 'verified no remote write',
      eventId: 'evt-o01-rb',
    });
    assert.equal(rb.remainingUnresolvedCount, 0);
    assert.equal(rb.task.lifecycle_state, 'QUEUED');

    const d2 = ledger.dispatchTaskWithPermit({
      taskId,
      permitId: 'prm-o01-2',
      operationKey: 'op-o01-2',
      reservationId: 'res-o01-2',
      estimatedCapUsd: 2,
      providerId: 'codex',
      modelId: 'gpt-6',
      channel: 'CLI',
      stdoutLogPath: path.join(dir, 'o01-2.out'),
      stderrLogPath: path.join(dir, 'o01-2.err'),
    });
    assert.equal(d2.task.lifecycle_state, 'RUNNING');
  } finally {
    ledger.close();
  }
});

// ---------------------------------------------------------------------------
// O02 + O04
// ---------------------------------------------------------------------------

test('T-485 O02: exact replay of late SUCCEEDED after CANCEL is idempotent; a new eventId is 409 without double spend', () => {
  const dir = makeTempDir('t485-o02-');
  const { ledger, waveId, taskId } = setupLedger(dir, 'O02');
  try {
    const d = dispatchLedgerTask(ledger, dir, {
      taskId, projectId: 'P-O02', permitId: 'prm-o02', opKey: 'op-o02', resId: 'res-o02', suffix: 'o02',
    });
    ledger.transitionTask({ taskId, toState: 'CANCELLED', cancelIntent: 'STOPPED', eventId: 'evt-o02-cancel' });
    assert.equal(ledger.getTask(taskId).lifecycle_state, 'CANCELLED');

    const late = ledger.completeRun({
      runId: d.run.run_id,
      fencingToken: d.fencingToken,
      eventId: 'evt-o02-late',
      outcome: 'SUCCEEDED',
      costUsdActual: 0.75,
      acceptedOutcome: true,
    });
    assert.equal(late.lateAfterCancel, true);
    assert.equal(late.taskMutated, false);
    assert.equal(ledger.getTask(taskId).lifecycle_state, 'CANCELLED');
    assert.equal(waveSpend(ledger, waveId), 0.75);

    const replay = ledger.completeRun({
      runId: d.run.run_id,
      fencingToken: d.fencingToken,
      eventId: 'evt-o02-late',
      outcome: 'SUCCEEDED',
      costUsdActual: 0.75,
      acceptedOutcome: true,
    });
    assert.equal(replay.duplicate, true);
    assert.equal(waveSpend(ledger, waveId), 0.75);

    expectArbiterError(() => ledger.completeRun({
      runId: d.run.run_id,
      fencingToken: d.fencingToken,
      eventId: 'evt-o02-late-new',
      outcome: 'SUCCEEDED',
      costUsdActual: 0.75,
      acceptedOutcome: true,
    }), 'ERR_RUN_ALREADY_SETTLED', 409);
    assert.equal(waveSpend(ledger, waveId), 0.75);
  } finally {
    ledger.close();
  }
});

test('T-485 O04: interruptRun leaves assignment RECONCILING so a single late settlement succeeds', () => {
  const dir = makeTempDir('t485-o04-int-');
  const { ledger, taskId } = setupLedger(dir, 'O04I', { dbName: 'int.sqlite' });
  try {
    const d = dispatchLedgerTask(ledger, dir, {
      taskId, projectId: 'P-O04I', permitId: 'prm-o04i', opKey: 'op-o04i', resId: 'res-o04i', suffix: 'o04i',
    });
    const interrupted = ledger.interruptRun({
      runId: d.run.run_id,
      fencingToken: d.fencingToken,
      toolCallId: 'tc-o04i',
      eventId: 'evt-o04i-int',
    });
    assert.equal(interrupted.interrupted, true);
    assert.equal(ledger.getAssignment(d.assignment.assignment_id).status, 'RECONCILING');

    const late = ledger.completeRun({
      runId: d.run.run_id,
      fencingToken: d.fencingToken,
      eventId: 'evt-o04i-late',
      outcome: 'SUCCEEDED',
      costUsdActual: 0.5,
      acceptedOutcome: true,
    });
    assert.equal(late.lateAfterCancel, true);
    assert.equal(late.taskMutated, false);
  } finally {
    ledger.close();
  }
});

test('T-485 O04: computeDerivedTaskStatus keeps CANCELLED authoritative even when the latest run is KILLED', () => {
  const dir = makeTempDir('t485-o04-derived-');
  const { ledger, taskId } = setupLedger(dir, 'O04D', { dbName: 'derived.sqlite' });
  try {
    const d = dispatchLedgerTask(ledger, dir, {
      taskId, projectId: 'P-O04D', permitId: 'prm-o04d', opKey: 'op-o04d', resId: 'res-o04d', suffix: 'o04d',
    });
    ledger.transitionTask({ taskId, toState: 'CANCELLED', eventId: 'evt-o04d-cancel' });
    ledger.completeRun({
      runId: d.run.run_id,
      fencingToken: d.fencingToken,
      eventId: 'evt-o04d-late',
      outcome: 'SUCCEEDED',
      costUsdActual: 0.3,
      acceptedOutcome: true,
    });
    assert.equal(ledger.getRun(d.run.run_id).state, 'KILLED');

    const derived = ledger.computeDerivedTaskStatus(taskId);
    assert.equal(derived.derivedState, 'CANCELLED');
    assert.equal(derived.driftDetected, false);
  } finally {
    ledger.close();
  }
});

test('T-485 O04: settleReservationInTx is idempotent for identical actualUsd and rejects conflicting re-settlement', () => {
  const dir = makeTempDir('t485-o04-settle-');
  const { ledger, taskId } = setupLedger(dir, 'O04S', { dbName: 'settle.sqlite' });
  try {
    dispatchLedgerTask(ledger, dir, {
      taskId, projectId: 'P-O04S', permitId: 'prm-o04s', opKey: 'op-o04s', resId: 'res-o04s', suffix: 'o04s',
    });
    const first = settleReservationInTx(ledger.db, { reservationId: 'res-o04s', actualUsd: 0.75 });
    assert.equal(first.applied, true);
    const repeat = settleReservationInTx(ledger.db, { reservationId: 'res-o04s', actualUsd: 0.75 });
    assert.equal(repeat.duplicate, true);
    expectArbiterError(
      () => settleReservationInTx(ledger.db, { reservationId: 'res-o04s', actualUsd: 1.25 }),
      'ERR_RESERVATION_ALREADY_SETTLED',
      409,
    );
  } finally {
    ledger.close();
  }
});

// ---------------------------------------------------------------------------
// O03
// ---------------------------------------------------------------------------

test('T-485 O03: post-review transitions validate headSha before any task mutation', () => {
  const dir = makeTempDir('t485-o03-');
  const baseSha = 'a'.repeat(40);
  const headSha = 'b'.repeat(40);
  const evilHead = 'e'.repeat(40);
  const { ledger, taskId } = setupLedger(dir, 'O03', { baseSha });
  try {
    const lease = ledger.leaseTask({ taskId, providerId: 'claude', modelId: 'opus', channel: 'CLI' });
    ledger.transitionTask({ taskId, toState: 'RUNNING', eventId: 'evt-o03-run' });
    ledger.transitionTask({ taskId, toState: 'VERIFYING', headSha, eventId: 'evt-o03-ver' });
    ledger.transitionTask({ taskId, toState: 'IN_REVIEW', eventId: 'evt-o03-rev' });
    ledger.recordReview({
      reviewId: 'rev-o03',
      taskId,
      assignmentId: lease.assignment.assignment_id,
      reviewerProviderId: 'codex',
      reviewerModelId: 'gpt-6',
      reviewerVendorFamily: 'openai',
      authorVendorFamily: 'anthropic',
      independenceScore: 0.95,
      headSha,
      baseSha,
      diffDigest: 'sha256:o03',
      verdict: 'APPROVE',
      eventId: 'evt-o03-app',
    });
    assert.equal(ledger.getTask(taskId).lifecycle_state, 'TRAIN_QUEUED');
    assert.equal(ledger.getTask(taskId).head_sha, headSha);

    // Re-arm the IN_REVIEW -> TRAIN_QUEUED gate with the valid review still on file so that
    // the evil headSha is the only reason the transition can be rejected.
    ledger.db.prepare("UPDATE tasks SET lifecycle_state = 'IN_REVIEW' WHERE task_id = ?").run(taskId);
    expectArbiterError(
      () => ledger.transitionTask({ taskId, toState: 'TRAIN_QUEUED', headSha: evilHead, eventId: 'evt-o03-evil-tq' }),
      'ERR_REVIEW_REQUIRED_FOR_TRAIN',
      409,
    );
    assert.equal(ledger.getTask(taskId).head_sha, headSha);

    const tq = ledger.transitionTask({ taskId, toState: 'TRAIN_QUEUED', headSha, eventId: 'evt-o03-tq-ok' });
    assert.equal(tq.task.lifecycle_state, 'TRAIN_QUEUED');

    expectArbiterError(
      () => ledger.transitionTask({ taskId, toState: 'READY_FOR_OWNER', headSha: evilHead, eventId: 'evt-o03-evil-rfo' }),
      'ERR_REVIEW_REQUIRED_FOR_TRAIN',
      409,
    );
    assert.equal(ledger.getTask(taskId).head_sha, headSha);

    ledger.db.prepare(`
      INSERT INTO merge_train (train_id, task_id, head_sha, base_sha, spec_epoch, status, position, created_at_utc, updated_at_utc)
      VALUES ('trn-o03-1', ?, ?, ?, 'v1', 'PASSED', 1, '2027-01-01T00:00:00Z', '2027-01-01T00:00:00Z')
    `).run(taskId, headSha, '0'.repeat(40));
    const rfo = ledger.transitionTask({ taskId, toState: 'READY_FOR_OWNER', headSha, eventId: 'evt-o03-rfo-ok' });
    assert.equal(rfo.task.lifecycle_state, 'READY_FOR_OWNER');

    expectArbiterError(
      () => ledger.transitionTask({ taskId, toState: 'MERGED', headSha: evilHead, eventId: 'evt-o03-evil-merged' }),
      'ERR_REVIEW_REQUIRED_FOR_TRAIN',
      409,
    );
    assert.equal(ledger.getTask(taskId).head_sha, headSha);
  } finally {
    ledger.close();
  }
});

// ---------------------------------------------------------------------------
// O05
// ---------------------------------------------------------------------------

test('T-485 O05: resolveEffectReadBack rejects terminal tasks', () => {
  const dir = makeTempDir('t485-o05-terminal-');
  const { ledger, taskId } = setupLedger(dir, 'O05T');
  try {
    const d = dispatchLedgerTask(ledger, dir, {
      taskId, projectId: 'P-O05T', permitId: 'prm-o05t', opKey: 'op-o05t', resId: 'res-o05t', suffix: 'o05t',
    });
    ledger.transitionTask({ taskId, toState: 'CANCELLED', eventId: 'evt-o05t-cancel' });
    expectArbiterError(() => ledger.resolveEffectReadBack({
      taskId, runId: d.run.run_id, noEffectProven: true, eventId: 'evt-o05t-rb',
    }), 'ERR_TERMINAL_TASK', 409);
    assert.equal(ledger.getTask(taskId).lifecycle_state, 'CANCELLED');
  } finally {
    ledger.close();
  }
});

test('T-485 O05: resolveEffectReadBack rejects an outbox whose run is still RUNNING', () => {
  const dir = makeTempDir('t485-o05-active-');
  const { ledger, taskId } = setupLedger(dir, 'O05A', { dbName: 'active.sqlite' });
  try {
    const d = dispatchLedgerTask(ledger, dir, {
      taskId, projectId: 'P-O05A', permitId: 'prm-o05a', opKey: 'op-o05a', resId: 'res-o05a', suffix: 'o05a',
    });
    ledger.markRunSpawned({
      runId: d.run.run_id, fencingToken: d.fencingToken, osPid: process.pid,
      osPidStartUtc: new Date().toISOString(), bootId: computeCurrentBootId(),
    });
    expectArbiterError(() => ledger.resolveEffectReadBack({
      taskId, runId: d.run.run_id, noEffectProven: true, eventId: 'evt-o05a-rb',
    }), 'ERR_RUN_STILL_ACTIVE', 409);
    assert.equal(ledger.getRun(d.run.run_id).state, 'RUNNING');
    ledger.pauseRun({ runId: d.run.run_id, fencingToken: d.fencingToken, eventId: 'evt-o05a-pause' });
    expectArbiterError(() => ledger.resolveEffectReadBack({
      taskId, runId: d.run.run_id, noEffectProven: true, eventId: 'evt-o05a-rb-paused',
    }), 'ERR_RUN_STILL_ACTIVE', 409);
  } finally {
    ledger.close();
  }
});

// ---------------------------------------------------------------------------
// O06
// ---------------------------------------------------------------------------

test('T-485 O06: interruptRun writes a model_telemetry_stats row', () => {
  const dir = makeTempDir('t485-o06-int-');
  const modelId = 'gpt-6-o06-int';
  const { ledger, taskId } = setupLedger(dir, 'O06I', { dbName: 'int.sqlite' });
  try {
    const d = dispatchLedgerTask(ledger, dir, {
      taskId, projectId: 'P-O06I', permitId: 'prm-o06i', opKey: 'op-o06i', resId: 'res-o06i', suffix: 'o06i', modelId,
    });
    assert.equal(telemetryRows(ledger, modelId).length, 0);
    ledger.interruptRun({
      runId: d.run.run_id,
      fencingToken: d.fencingToken,
      toolCallId: 'tc-o06i',
      eventId: 'evt-o06i-int',
    });
    assert.ok(telemetryRows(ledger, modelId).length >= 1);
  } finally {
    ledger.close();
  }
});

test('T-485 O06: markExternalEffectTimeout writes a telemetry row and marks health RED', () => {
  const dir = makeTempDir('t485-o06-timeout-');
  const modelId = 'gpt-6-o06-timeout';
  const { ledger, taskId } = setupLedger(dir, 'O06T', { dbName: 'timeout.sqlite' });
  try {
    const d = dispatchLedgerTask(ledger, dir, {
      taskId, projectId: 'P-O06T', permitId: 'prm-o06t', opKey: 'op-o06t', resId: 'res-o06t', suffix: 'o06t', modelId,
    });
    ledger.markExternalEffectTimeout({
      runId: d.run.run_id,
      fencingToken: d.fencingToken,
      worstCaseUsd: 2,
      eventId: 'evt-o06t-timeout',
    });
    const rows = telemetryRows(ledger, modelId);
    assert.ok(rows.length >= 1);
    assert.equal(rows[0].health_light, 'RED');
  } finally {
    ledger.close();
  }
});

test('T-485 O06: reconcileOnBoot writes a telemetry row for a reconciled dead run', () => {
  const dir = makeTempDir('t485-o06-recon-');
  const modelId = 'gpt-6-o06-recon';
  const { ledger, taskId } = setupLedger(dir, 'O06R', { dbName: 'recon.sqlite' });
  try {
    const d = dispatchLedgerTask(ledger, dir, {
      taskId, projectId: 'P-O06R', permitId: 'prm-o06r', opKey: 'op-o06r', resId: 'res-o06r', suffix: 'o06r', modelId,
    });
    ledger.markRunSpawned({
      runId: d.run.run_id,
      fencingToken: d.fencingToken,
      osPid: process.pid,
      osPidStartUtc: '2001-04-07T00:00:00.000Z',
      bootId: computeCurrentBootId(),
    });
    const rec = ledger.reconcileOnBoot({ currentBootId: computeCurrentBootId() });
    assert.equal(rec.reconciledCount, 1);
    assert.ok(telemetryRows(ledger, modelId).length >= 1);
  } finally {
    ledger.close();
  }
});

// ---------------------------------------------------------------------------
// O07
// ---------------------------------------------------------------------------

test('T-485 O07: completeRun rejects acceptedOutcome=true for TIMED_OUT and leaves acceptedOutcomes at zero', () => {
  const dir = makeTempDir('t485-o07-');
  const { ledger, projectId, taskId } = setupLedger(dir, 'O07');
  try {
    const d = dispatchLedgerTask(ledger, dir, {
      taskId, projectId, permitId: 'prm-o07', opKey: 'op-o07', resId: 'res-o07', suffix: 'o07',
    });
    assert.equal(ledger.getBudgetSnapshot({ projectId, specEpoch: 'v1' }).acceptedOutcomes, 0);
    expectArbiterError(() => ledger.completeRun({
      runId: d.run.run_id,
      fencingToken: d.fencingToken,
      eventId: 'evt-o07-bad',
      outcome: 'TIMED_OUT',
      acceptedOutcome: true,
    }), 'ERR_INVALID_ACCEPTED_OUTCOME', 400);
    assert.equal(ledger.getBudgetSnapshot({ projectId, specEpoch: 'v1' }).acceptedOutcomes, 0);
  } finally {
    ledger.close();
  }
});

test('T-485 O07: setProjectBudget rejects null cap and out-of-range maxConcurrentRuns', () => {
  const dir = makeTempDir('t485-o07-budget-');
  const ledger = new ArbiterLedger(path.join(dir, 'runtime.sqlite'));
  try {
    expectArbiterError(
      () => ledger.setProjectBudget({ projectId: 'P', approvedCapUsd: null }),
      'ERR_INVALID_BUDGET_CAP',
      400,
    );
    for (const maxConcurrentRuns of [0, null, 65]) {
      expectArbiterError(
        () => ledger.setProjectBudget({ projectId: 'P', approvedCapUsd: 10, maxConcurrentRuns }),
        'ERR_INVALID_MAX_CONCURRENT_RUNS',
        400,
      );
    }
  } finally {
    ledger.close();
  }
});

// ---------------------------------------------------------------------------
// O08
// ---------------------------------------------------------------------------

test('T-485 O08: defaultVerifyPidStartTime uses a 2000ms tolerance and fails closed on unknown start time', () => {
  const recordedMs = Date.now() - 10_000;
  const run = { os_pid: process.pid, os_pid_start_utc: new Date(recordedMs).toISOString() };
  const actualMs = recordedMs + 2_500;
  assert.equal(defaultVerifyPidStartTime(run, () => new Date(actualMs).toISOString()), false);
  assert.equal(defaultVerifyPidStartTime(run, () => null), false);
});

test('T-485 O08: reconcileOnBoot catches a live reused PID even with boot-local', () => {
  const dir = makeTempDir('t485-o08-recon-');
  const { ledger, taskId } = setupLedger(dir, 'O08R');
  try {
    const d = dispatchLedgerTask(ledger, dir, {
      taskId, projectId: 'P-O08R', permitId: 'prm-o08r', opKey: 'op-o08r', resId: 'res-o08r', suffix: 'o08r',
    });
    ledger.markRunSpawned({
      runId: d.run.run_id,
      fencingToken: d.fencingToken,
      osPid: process.pid,
      osPidStartUtc: '2001-04-07T00:00:00.000Z',
      bootId: 'boot-local',
    });
    const rec = ledger.reconcileOnBoot({ currentBootId: 'boot-local' });
    assert.equal(rec.reconciledCount, 1);
    assert.equal(rec.reconciled[0].finalState, 'NEEDS_OWNER');
  } finally {
    ledger.close();
  }
});

// ---------------------------------------------------------------------------
// ARB-01
// ---------------------------------------------------------------------------

function prPair(changedFilesCount = 1) {
  const pr = { headSha: 'a'.repeat(40), baseSha: 'b'.repeat(40), changedFilesCount };
  return { initialPr: { ...pr }, refetchedPr: { ...pr } };
}

test('T-485 ARB-01: protected paths are canonicalized before prefix matching', () => {
  for (const filename of [
    './.github/workflows/ci.yml',
    '/.github/workflows/ci.yml',
    'src/../rules/RULES.md',
    '.\\contracts\\api.json',
  ]) {
    const { initialPr, refetchedPr } = prPair(1);
    const result = inspectPullRequestAntiToctou({
      initialPr,
      refetchedPr,
      files: [{ filename, status: 'modified' }],
    });
    assert.equal(result.ok, false, filename);
    assert.equal(result.requiresProtectedReview, true, filename);
  }
});

test('T-485 ARB-01: paths escaping the repo root or smuggling drive letters throw ERR_PR_UNSAFE_PATH', () => {
  for (const filename of [
    '../escape.yml',
    '/a/../../src/file.js',
    './C:/file.js',
    'a/../C:/file.js',
  ]) {
    const { initialPr, refetchedPr } = prPair(1);
    expectArbiterError(() => inspectPullRequestAntiToctou({
      initialPr,
      refetchedPr,
      files: [{ filename, status: 'modified' }],
    }), 'ERR_PR_UNSAFE_PATH', 400);
  }
});

test('T-485 ARB-01: duplicate detection uses canonical paths (src/a.js vs ./src/a.js)', () => {
  const { initialPr, refetchedPr } = prPair(2);
  expectArbiterError(() => inspectPullRequestAntiToctou({
    initialPr,
    refetchedPr,
    files: [
      { filename: 'src/a.js', status: 'modified' },
      { filename: './src/a.js', status: 'modified' },
    ],
  }), undefined, 409);
});

// ---------------------------------------------------------------------------
// ARB-P2-1
// ---------------------------------------------------------------------------

test('T-485 ARB-P2-1: vendor families are compared after trim/lowercase normalization', () => {
  const score = computeFiveAxisIndependenceScore({
    author: { vendorFamily: 'OpenAI' },
    reviewer: { vendorFamily: ' openai ' },
  });
  assert.equal(score.axes.providerFamily, 0);

  expectArbiterError(() => assertCrossVendorReviewEligible({
    taskId: 'T-ARB-P2-1',
    author: { providerId: 'p-a', binaryId: 'b-a', vendorFamily: 'OpenAI' },
    reviewer: { providerId: 'p-b', binaryId: 'b-b', vendorFamily: ' openai ' },
    confidentialityLevel: 'C2',
    contextIsolated: true,
    lineageShared: false,
  }), 'ERR_SAME_VENDOR_FAMILY_FORBIDDEN', 403);
});
