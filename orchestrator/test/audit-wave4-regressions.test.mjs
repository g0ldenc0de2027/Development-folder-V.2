import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { ArbiterError } from '../src/ledger/db.mjs';
import { ArbiterLedger, computeCurrentBootId } from '../src/ledger/state-machine.mjs';
import { settleReservationInTx } from '../src/ledger/budget-tx.mjs';
import { runCli } from '../src/cli.mjs';
import { evaluateL2SecurityAndL3Ui } from '../src/verify/sealed-vault.mjs';

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('R03: reserveBudgetInTx enforces wave_budget_cap and task_budget_cap inside SQLite', (t) => {
  const dir = makeTempDir('arbiter-r03-');
  const ledger = new ArbiterLedger(path.join(dir, 'runtime.sqlite'));
  t.after(() => {
    ledger.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  ledger.setProjectBudget({ projectId: 'P-R03', specEpoch: 'v1', approvedCapUsd: 100, maxConcurrentRuns: 8 });
  ledger.createWave({ waveId: 'W-R03', projectId: 'P-R03', repoRoot: 'D:/repo', budgetCapUsd: 4.0 });

  ledger.enqueueTask({ taskId: 'T-1', projectId: 'P-R03', waveId: 'W-R03', title: 'Task 1', writeSet: ['a.js'], baseSha: 'a'.repeat(40), budgetCapUsd: 2.5 });
  ledger.enqueueTask({ taskId: 'T-2', projectId: 'P-R03', waveId: 'W-R03', title: 'Task 2', writeSet: ['b.js'], baseSha: 'a'.repeat(40), budgetCapUsd: 3.0 });

  // Exceeding task_cap (3.0 > 2.5) must fail before reserving even when project/wave caps have headroom
  ledger.issuePermit({ permitId: 'prm-t1-over', operationKey: 'op-t1-over', projectId: 'P-R03', taskId: 'T-1' });
  assert.throws(
    () => ledger.dispatchTaskWithPermit({
      taskId: 'T-1', permitId: 'prm-t1-over', operationKey: 'op-t1-over', reservationId: 'res-t1-over',
      estimatedCapUsd: 3.0, providerId: 'codex', modelId: 'gpt-5.3-codex', channel: 'CLI', expectedVersion: 1,
      stdoutLogPath: path.join(dir, '1.out'), stderrLogPath: path.join(dir, '1.err')
    }),
    (err) => err instanceof ArbiterError && err.code === 'ERR_TASK_BUDGET_CAP_EXCEEDED' && err.statusCode === 402
  );

  // Reserve $2.50 on T-1 (within task cap 2.5 and wave cap 4.0), then $2.00 on T-2 would hit 4.50 > wave cap 4.0
  ledger.issuePermit({ permitId: 'prm-t1-ok', operationKey: 'op-t1-ok', projectId: 'P-R03', taskId: 'T-1' });
  ledger.dispatchTaskWithPermit({
    taskId: 'T-1', permitId: 'prm-t1-ok', operationKey: 'op-t1-ok', reservationId: 'res-t1-ok',
    estimatedCapUsd: 2.5, providerId: 'codex', modelId: 'gpt-5.3-codex', channel: 'CLI', expectedVersion: 1,
    stdoutLogPath: path.join(dir, '1ok.out'), stderrLogPath: path.join(dir, '1ok.err')
  });

  ledger.issuePermit({ permitId: 'prm-t2-wave', operationKey: 'op-t2-wave', projectId: 'P-R03', taskId: 'T-2' });
  assert.throws(
    () => ledger.dispatchTaskWithPermit({
      taskId: 'T-2', permitId: 'prm-t2-wave', operationKey: 'op-t2-wave', reservationId: 'res-t2-wave',
      estimatedCapUsd: 2.0, providerId: 'codex', modelId: 'gpt-5.3-codex', channel: 'CLI', expectedVersion: 1,
      stdoutLogPath: path.join(dir, '2.out'), stderrLogPath: path.join(dir, '2.err')
    }),
    (err) => err instanceof ArbiterError && err.code === 'ERR_WAVE_BUDGET_CAP_EXCEEDED' && err.statusCode === 402
  );
});

test('R04: idempotent replay rejects mismatched spendEventId payload and mismatched operationKey task/permit/cardHash', (t) => {
  const dir = makeTempDir('arbiter-r04-');
  const ledger = new ArbiterLedger(path.join(dir, 'runtime.sqlite'));
  t.after(() => {
    ledger.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  ledger.setProjectBudget({ projectId: 'P-R04', specEpoch: 'v1', approvedCapUsd: 20, maxConcurrentRuns: 4 });
  ledger.createWave({ waveId: 'W-R04', projectId: 'P-R04', repoRoot: 'D:/repo', budgetCapUsd: 20 });
  ledger.enqueueTask({ taskId: 'T-A', projectId: 'P-R04', waveId: 'W-R04', title: 'A', writeSet: ['a.js'], baseSha: 'a'.repeat(40), budgetCapUsd: 5 });
  ledger.enqueueTask({ taskId: 'T-B', projectId: 'P-R04', waveId: 'W-R04', title: 'B', writeSet: ['b.js'], baseSha: 'a'.repeat(40), budgetCapUsd: 5 });

  ledger.issuePermit({ permitId: 'prm-A', operationKey: 'op-A', projectId: 'P-R04', taskId: 'T-A' });
  ledger.issuePermit({ permitId: 'prm-B', operationKey: 'op-B', projectId: 'P-R04', taskId: 'T-B' });

  ledger.dispatchTaskWithPermit({
    taskId: 'T-A', permitId: 'prm-A', operationKey: 'op-A', reservationId: 'res-A',
    estimatedCapUsd: 2.0, providerId: 'codex', modelId: 'gpt-5.3-codex', channel: 'CLI', expectedVersion: 1,
    stdoutLogPath: path.join(dir, 'a.out'), stderrLogPath: path.join(dir, 'a.err')
  });

  // Reusing operationKey with different taskId or permitId or cardHash must return 409 conflict
  assert.throws(
    () => ledger.dispatchTaskWithPermit({
      taskId: 'T-B', permitId: 'prm-A', operationKey: 'op-A', reservationId: 'res-B',
      estimatedCapUsd: 2.0, providerId: 'codex', modelId: 'gpt-5.3-codex', channel: 'CLI', expectedVersion: 1,
      stdoutLogPath: path.join(dir, 'b.out'), stderrLogPath: path.join(dir, 'b.err')
    }),
    (err) => err instanceof ArbiterError && err.code === 'ERR_OPERATION_KEY_CONFLICT' && err.statusCode === 409
  );
  assert.throws(
    () => ledger.dispatchTaskWithPermit({
      taskId: 'T-A', permitId: 'prm-B', operationKey: 'op-A', reservationId: 'res-A',
      estimatedCapUsd: 2.0, providerId: 'codex', modelId: 'gpt-5.3-codex', channel: 'CLI', expectedVersion: 1,
      stdoutLogPath: path.join(dir, 'a.out'), stderrLogPath: path.join(dir, 'a.err')
    }),
    (err) => err instanceof ArbiterError && err.code === 'ERR_OPERATION_KEY_CONFLICT' && err.statusCode === 409
  );
  assert.throws(
    () => ledger.dispatchTaskWithPermit({
      taskId: 'T-A', permitId: 'prm-A', operationKey: 'op-A', cardHash: 'f'.repeat(64), reservationId: 'res-A',
      estimatedCapUsd: 2.0, providerId: 'codex', modelId: 'gpt-5.3-codex', channel: 'CLI', expectedVersion: 1,
      stdoutLogPath: path.join(dir, 'a.out'), stderrLogPath: path.join(dir, 'a.err')
    }),
    (err) => err instanceof ArbiterError && err.code === 'ERR_OPERATION_KEY_CARD_MISMATCH' && err.statusCode === 409
  );

  // Exact replay works idempotently
  const replay = ledger.dispatchTaskWithPermit({
    taskId: 'T-A', permitId: 'prm-A', operationKey: 'op-A', reservationId: 'res-A',
    estimatedCapUsd: 2.0, providerId: 'codex', modelId: 'gpt-5.3-codex', channel: 'CLI', expectedVersion: 1,
    stdoutLogPath: path.join(dir, 'a.out'), stderrLogPath: path.join(dir, 'a.err')
  });
  assert.equal(replay.duplicate, true);
  assert.equal(replay.task.task_id, 'T-A');

  // spendEventId: identical replay succeeds, conflicting deltaUsd throws ERR_SPEND_EVENT_CONFLICT
  const sp1 = ledger.recordIncrementalSpend({ reservationId: 'res-A', spendEventId: 'sp-1', deltaUsd: 0.4 });
  assert.equal(sp1.duplicate, false);
  const spDup = ledger.recordIncrementalSpend({ reservationId: 'res-A', spendEventId: 'sp-1', deltaUsd: 0.4 });
  assert.equal(spDup.duplicate, true);
  assert.throws(
    () => ledger.recordIncrementalSpend({ reservationId: 'res-A', spendEventId: 'sp-1', deltaUsd: 0.9 }),
    (err) => err instanceof ArbiterError && err.code === 'ERR_SPEND_EVENT_CONFLICT' && err.statusCode === 409
  );
});

test('R05 & R06: completeRun validates costUsdActual before DB mutation and accepted_outcomes increments once across UNRESOLVED->SETTLED', (t) => {
  const dir = makeTempDir('arbiter-r05-r06-');
  const ledger = new ArbiterLedger(path.join(dir, 'runtime.sqlite'));
  t.after(() => {
    ledger.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  ledger.setProjectBudget({ projectId: 'P-R05', specEpoch: 'v1', approvedCapUsd: 20, maxConcurrentRuns: 4 });
  ledger.createWave({ waveId: 'W-R05', projectId: 'P-R05', repoRoot: 'D:/repo', budgetCapUsd: 20 });
  ledger.enqueueTask({ taskId: 'T-1', projectId: 'P-R05', waveId: 'W-R05', title: 'R05', writeSet: ['a.js'], baseSha: 'a'.repeat(40), budgetCapUsd: 5 });
  ledger.enqueueTask({ taskId: 'T-2', projectId: 'P-R05', waveId: 'W-R05', title: 'R05-zero', writeSet: ['b.js'], baseSha: 'a'.repeat(40), budgetCapUsd: 5 });

  ledger.issuePermit({ permitId: 'prm-1', operationKey: 'op-1', projectId: 'P-R05', taskId: 'T-1' });
  const d1 = ledger.dispatchTaskWithPermit({
    taskId: 'T-1', permitId: 'prm-1', operationKey: 'op-1', reservationId: 'res-1',
    estimatedCapUsd: 2.0, providerId: 'codex', modelId: 'gpt-5.3-codex', channel: 'CLI', expectedVersion: 1,
    stdoutLogPath: path.join(dir, '1.out'), stderrLogPath: path.join(dir, '1.err')
  });

  for (const badValue of [Number.NaN, '1.50', true, -0.01]) {
    assert.throws(
      () => ledger.completeRun({
        runId: d1.run.run_id,
        fencingToken: d1.fencingToken,
        eventId: `evt-bad-${String(badValue)}`,
        outcome: 'SUCCEEDED',
        costUsdActual: badValue,
        acceptedOutcome: true
      }),
      (err) => err instanceof ArbiterError && err.code === 'ERR_INVALID_COST_USD' && err.statusCode === 400
    );
    // Run and task must remain untouched
    assert.equal(ledger.getRun(d1.run.run_id).state, 'STARTING');
    assert.equal(ledger.getTask('T-1').lifecycle_state, 'RUNNING');
  }

  // costUsdActual: null keeps cost_usd_actual null and books UNRESOLVED liability + 1 accepted outcome
  ledger.completeRun({
    runId: d1.run.run_id,
    fencingToken: d1.fencingToken,
    eventId: 'evt-null-1',
    outcome: 'SUCCEEDED',
    costUsdActual: null,
    acceptedOutcome: true
  });
  assert.equal(ledger.getRun(d1.run.run_id).cost_usd_actual, null);
  let snap = ledger.getBudgetSnapshot({ projectId: 'P-R05', specEpoch: 'v1' });
  assert.equal(snap.acceptedOutcomes, 1);
  assert.equal(snap.unresolvedLiabilityUsd, 2.0);

  // R06: Finalizing the UNRESOLVED reservation with actualUsd must NOT increment accepted_outcomes a second time
  settleReservationInTx(ledger.db, {
    reservationId: 'res-1',
    actualUsd: 1.25,
    usageUnknown: false,
    acceptedOutcome: true
  });
  snap = ledger.getBudgetSnapshot({ projectId: 'P-R05', specEpoch: 'v1' });
  assert.equal(snap.acceptedOutcomes, 1);
  assert.equal(snap.settledUsd, 1.25);
  assert.equal(snap.unresolvedLiabilityUsd, 0);

  // Zero actual cost is valid (not confused with null/unknown)
  ledger.issuePermit({ permitId: 'prm-2', operationKey: 'op-2', projectId: 'P-R05', taskId: 'T-2' });
  const d2 = ledger.dispatchTaskWithPermit({
    taskId: 'T-2', permitId: 'prm-2', operationKey: 'op-2', reservationId: 'res-2',
    estimatedCapUsd: 1.0, providerId: 'codex', modelId: 'gpt-5.3-codex', channel: 'CLI', expectedVersion: 1,
    stdoutLogPath: path.join(dir, '2.out'), stderrLogPath: path.join(dir, '2.err')
  });
  ledger.completeRun({
    runId: d2.run.run_id,
    fencingToken: d2.fencingToken,
    eventId: 'evt-zero-2',
    outcome: 'SUCCEEDED',
    costUsdActual: 0,
    acceptedOutcome: true
  });
  assert.equal(ledger.getRun(d2.run.run_id).cost_usd_actual, 0);
  snap = ledger.getBudgetSnapshot({ projectId: 'P-R05', specEpoch: 'v1' });
  assert.equal(snap.acceptedOutcomes, 2);
});

test('R07: dispatchTaskWithPermit default bootId matches cli reconcile so live processes are not falsely marked HOST_REBOOT', (t) => {
  const dir = makeTempDir('arbiter-r07-');
  const dbPath = path.join(dir, 'runtime.sqlite');
  const ledger = new ArbiterLedger(dbPath);
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  try {
    ledger.setProjectBudget({ projectId: 'P-R07', specEpoch: 'v1', approvedCapUsd: 10, maxConcurrentRuns: 4 });
    ledger.createWave({ waveId: 'W-R07', projectId: 'P-R07', repoRoot: 'D:/repo', budgetCapUsd: 10 });
    ledger.enqueueTask({ taskId: 'T-LIVE', projectId: 'P-R07', waveId: 'W-R07', title: 'Live', writeSet: ['a.js'], baseSha: 'a'.repeat(40), budgetCapUsd: 5 });
    ledger.issuePermit({ permitId: 'prm-live', operationKey: 'op-live', projectId: 'P-R07', taskId: 'T-LIVE' });

    const dispatched = ledger.dispatchTaskWithPermit({
      taskId: 'T-LIVE', permitId: 'prm-live', operationKey: 'op-live', reservationId: 'res-live',
      estimatedCapUsd: 1.0, providerId: 'codex', modelId: 'gpt-5.3-codex', channel: 'CLI', expectedVersion: 1,
      stdoutLogPath: path.join(dir, 'live.out'), stderrLogPath: path.join(dir, 'live.err')
    });
    assert.notEqual(dispatched.run.boot_id, 'boot-local');
    assert.equal(dispatched.run.boot_id, computeCurrentBootId());

    ledger.markRunSpawned({
      runId: dispatched.run.run_id,
      fencingToken: dispatched.fencingToken,
      osPid: process.pid,
      osPidStartUtc: new Date(Date.now() - 1000).toISOString()
    });
    ledger.close();

    const rec = runCli(['reconcile', '--db', dbPath]);
    assert.equal(rec.exitCode, 0);
    assert.equal(rec.data.reconciledCount, 0);
  } finally {
    try { ledger.close(); } catch { /* already closed */ }
  }
});

test('R08: evaluateL2SecurityAndL3Ui fails closed on empty/missing evidence instead of returning PASS', () => {
  const emptyRes = evaluateL2SecurityAndL3Ui();
  assert.equal(emptyRes.l2Status, 'NOT_RUN');
  assert.equal(emptyRes.l3Status, 'NOT_RUN');
  assert.equal(emptyRes.releaseAllowed, false);

  const emptySbom = evaluateL2SecurityAndL3Ui({ syftSbom: {} });
  assert.equal(emptySbom.l2Status, 'NOT_RUN');
  assert.equal(emptySbom.l3Status, 'NOT_RUN');
  assert.equal(emptySbom.releaseAllowed, false);

  const emptyComponents = evaluateL2SecurityAndL3Ui({
    syftSbom: { components: [] },
    trivyFindings: [],
    playwrightWcagViolations: [],
    themesChecked: 18,
    localesChecked: 10
  });
  assert.equal(emptyComponents.l2Status, 'NOT_RUN');
  assert.equal(emptyComponents.l3Status, 'PASS');
  assert.equal(emptyComponents.releaseAllowed, false);

  const valid = evaluateL2SecurityAndL3Ui({
    syftSbom: { bomFormat: 'CycloneDX', components: [{ name: 'df-core' }] },
    trivyFindings: [],
    playwrightWcagViolations: [],
    themesChecked: 18,
    localesChecked: 10
  });
  assert.equal(valid.l2Status, 'PASS');
  assert.equal(valid.l3Status, 'PASS');
  assert.equal(valid.releaseAllowed, true);
});
