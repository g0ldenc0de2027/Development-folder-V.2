import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { ArbiterLedger } from '../src/ledger/state-machine.mjs';
import { consumePermitInTx, issuePermit } from '../src/ledger/permits.mjs';
import { recordIncrementalSpend, reserveBudgetInTx, setProjectBudget } from '../src/ledger/budget-tx.mjs';
import { buildOrchResultV1, buildOrchReviewV1 } from '../src/ledger/orch-contracts.mjs';
import { runMergeTrainCommandAsync } from '../src/runtime/cli-subcommands-extra.mjs';
import { runPlanWaveCommand } from '../src/runtime/cli-subcommands.mjs';
import { runArbiterDiagnostics } from '../src/ledger/diagnostics.mjs';

function makeTmpDir(prefix = 'df-v52c-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('A3-001 & A3-024: consumePermitInTx blocks cross-project permits and missing reservation rows', () => {
  const dir = makeTmpDir();
  const ledger = new ArbiterLedger(path.join(dir, 'ledger.sqlite'));
  try {
    setProjectBudget(ledger.db, { projectId: 'proj-A', specEpoch: 'v1', approvedCapUsd: 10 });
    setProjectBudget(ledger.db, { projectId: 'proj-B', specEpoch: 'v1', approvedCapUsd: 10 });
    issuePermit(ledger.db, { permitId: 'prm-projA', operationKey: 'op-a', projectId: 'proj-A' });
    reserveBudgetInTx(ledger.db, { reservationId: 'res-projB', projectId: 'proj-B', capUsd: 1 });

    // A3-024: missing reservation row rejected
    assert.throws(
      () => consumePermitInTx(ledger.db, { permitId: 'prm-projA', reservationId: 'res-missing' }),
      (e) => e?.code === 'ERR_PERMIT_RESERVATION_NOT_FOUND',
    );
    assert.equal(ledger.getPermit('prm-projA').state, 'ISSUED');

    // A3-001: cross-project reservation rejected
    assert.throws(
      () => consumePermitInTx(ledger.db, { permitId: 'prm-projA', projectId: 'proj-A', reservationId: 'res-projB' }),
      (e) => e?.code === 'ERR_PERMIT_PROJECT_MISMATCH',
    );
    assert.throws(
      () => consumePermitInTx(ledger.db, { permitId: 'prm-projA', projectId: 'proj-B', reservationId: 'res-projB' }),
      (e) => e?.code === 'ERR_PERMIT_PROJECT_MISMATCH',
    );
  } finally {
    ledger.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('A3-022 & A3-023: recordIncrementalSpend requires spendEventId; invalid scoped cap fails closed', () => {
  const dir = makeTmpDir();
  const ledger = new ArbiterLedger(path.join(dir, 'ledger.sqlite'));
  try {
    setProjectBudget(ledger.db, { projectId: 'proj-b', specEpoch: 'v1', approvedCapUsd: 10 });
    ledger.createWave({ waveId: 'W-BADCAP', projectId: 'proj-b', repoRoot: dir, budgetCapUsd: 0 });
    assert.throws(
      () => reserveBudgetInTx(ledger.db, { reservationId: 'res-bad', projectId: 'proj-b', waveId: 'W-BADCAP', capUsd: 1 }),
      (e) => e?.code === 'ERR_INVALID_SCOPED_BUDGET_CAP',
    );

    reserveBudgetInTx(ledger.db, { reservationId: 'res-ok', projectId: 'proj-b', capUsd: 2 });
    assert.throws(
      () => recordIncrementalSpend(ledger.db, { reservationId: 'res-ok', deltaUsd: 0.5 }),
      (e) => e?.code === 'ERR_SPEND_EVENT_ID_REQUIRED',
    );
  } finally {
    ledger.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('A3-005: orch-contracts never fabricates synthetic SHA-256 digests for missing evidence', () => {
  const res = buildOrchResultV1({ run: { run_id: 'r1', task_id: 'T-100' }, task: { task_id: 'T-100' }, outcome: 'SUCCEEDED' });
  assert.equal(res.head_sha, null);
  assert.equal(res.diff_digest, null);
  assert.ok(res.missing_evidence.includes('head_sha'));
  assert.ok(res.missing_evidence.includes('diff_digest'));

  const rev = buildOrchReviewV1({
    review: { task_id: 'T-100', reviewer_vendor_family: 'google', author_vendor_family: 'openai', reviewer_provider_id: 'ag', verdict: 'APPROVE', independence_score: 0.9 },
    task: { task_id: 'T-100' },
    assignment: { provider_id: 'codex' },
    contextIsolated: true,
  });
  assert.equal(rev.tuple.diff_digest, null);
  assert.equal(rev.tuple.spec_sha256, null);
  assert.ok(rev.not_checked.includes('spec_sha256'));
  assert.ok(rev.not_checked.includes('policy_sha256'));
});

test('A3-007 & A3-008: merge-train and plan-wave probes execute real positive paths without catch-as-true', async () => {
  const mt = await runMergeTrainCommandAsync();
  assert.equal(mt.ok, true);
  assert.equal(mt.bisectTrainReady, true);

  const pw = runPlanWaveCommand({
    dbPath: ':memory:',
    ledgerStatus: {
      tasks: [
        { task_id: 'T-101', lifecycle_state: 'QUEUED', write_set_json: '["a.mjs"]' },
        { task_id: 'T-102', lifecycle_state: 'QUEUED', write_set_json: '["b.mjs"]' },
      ],
    },
  });
  assert.equal(pw.ok, true);
  assert.equal(pw.pendingTaskCount, 2);
  assert.equal(pw.routingReady, true);
  assert.equal(pw.leadWriteGuardReady, true);
  assert.equal(pw.reviewHelpersReady, true);
});

test('A3-025: diagnostics surfaces coordinator_leases read failures instead of swallowing', () => {
  const dir = makeTmpDir();
  const dbPath = path.join(dir, 'diag.sqlite');
  const ledger = new ArbiterLedger(dbPath);
  ledger.close();
  // Drop expires_utc column by recreating a broken coordinator_leases table
  const raw = new DatabaseSync(dbPath);
  raw.exec('DROP TABLE coordinator_leases; CREATE TABLE coordinator_leases (id INTEGER PRIMARY KEY) STRICT;');
  raw.close();
  const diag = runArbiterDiagnostics(dbPath);
  assert.ok(diag.findings.some((f) => f.code === 'ARBITER_LEASE_READ_FAILED'));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('A3-002/006/018/019/020/021/026/027: cardHash check, merge_train gate, replay conflicts, canary task ID & stream cleanup', () => {
  const dir = makeTmpDir('df-v52c-extra-');
  const dbPath = path.join(dir, 'extra.sqlite');
  const ledger = new ArbiterLedger(dbPath);
  try {
    setProjectBudget(ledger.db, { projectId: 'proj-x', specEpoch: 'v1', approvedCapUsd: 20 });
    ledger.createWave({ waveId: 'W-X', projectId: 'proj-x', repoRoot: dir, budgetCapUsd: 20 });
    ledger.enqueueTask({ taskId: 'T-900', projectId: 'proj-x', waveId: 'W-X', title: 'Gate checks', writeSet: ['x.mjs'], baseSha: 'a'.repeat(40) });
    // A3-002: permit for a different cardHash cannot pass omitted cardHash dispatch
    ledger.issuePermit({ permitId: 'prm-mismatch', operationKey: 'op-mismatch', projectId: 'proj-x', taskId: 'T-900', card: { unrelated: true } });
    assert.throws(
      () => ledger.dispatchTaskWithPermit({
        taskId: 'T-900', permitId: 'prm-mismatch', operationKey: 'op-mismatch', reservationId: 'res-m1', estimatedCapUsd: 1,
        providerId: 'codex', modelId: 'm', channel: 'CLI', stdoutLogPath: path.join(dir, 'o'), stderrLogPath: path.join(dir, 'e'),
      }),
      (e) => e?.code === 'ERR_PERMIT_CARD_HASH_MISMATCH',
    );
    // Valid dispatch + A3-021 completeRun replay conflict on tokensIn/resultPayload
    ledger.issuePermit({ permitId: 'prm-ok', operationKey: 'op-ok', projectId: 'proj-x', taskId: 'T-900' });
    const d = ledger.dispatchTaskWithPermit({
      taskId: 'T-900', permitId: 'prm-ok', operationKey: 'op-ok', reservationId: 'res-ok', estimatedCapUsd: 1,
      providerId: 'codex', modelId: 'm', channel: 'CLI', stdoutLogPath: path.join(dir, 'o'), stderrLogPath: path.join(dir, 'e'),
    });
    const headSha = 'b'.repeat(40);
    ledger.completeRun({
      runId: d.run.run_id, fencingToken: d.fencingToken, eventId: 'evt-c1', outcome: 'SUCCEEDED',
      headSha, tokensIn: 100, resultPayload: { summary: 'a' },
    });
    assert.throws(
      () => ledger.completeRun({
        runId: d.run.run_id, fencingToken: d.fencingToken, eventId: 'evt-c1', outcome: 'SUCCEEDED',
        headSha, tokensIn: 999, resultPayload: { summary: 'a' },
      }),
      (e) => e?.code === 'ERR_IDEMPOTENCY_CONFLICT',
    );
    // A3-020 transitionTask replay conflict on headSha
    ledger.transitionTask({ taskId: 'T-900', toState: 'IN_REVIEW', eventId: 'evt-tr1', headSha });
    assert.throws(
      () => ledger.transitionTask({ taskId: 'T-900', toState: 'IN_REVIEW', eventId: 'evt-tr1', headSha: 'c'.repeat(40) }),
      (e) => e?.code === 'ERR_IDEMPOTENCY_CONFLICT',
    );
    // A3-019 review replay conflict on reviewId
    ledger.recordReview({
      reviewId: 'rev-1', taskId: 'T-900', assignmentId: d.assignment.assignment_id,
      reviewerProviderId: 'claude', reviewerModelId: 'c', reviewerVendorFamily: 'anthropic',
      authorVendorFamily: 'openai', independenceScore: 0.9, headSha, baseSha: 'a'.repeat(40),
      diffDigest: 'd'.repeat(64), verdict: 'APPROVE', contextIsolated: true, eventId: 'evt-rev1',
    });
    assert.throws(
      () => ledger.recordReview({
        reviewId: 'rev-different', taskId: 'T-900', assignmentId: d.assignment.assignment_id,
        reviewerProviderId: 'claude', reviewerModelId: 'c', reviewerVendorFamily: 'anthropic',
        authorVendorFamily: 'openai', independenceScore: 0.9, headSha, baseSha: 'a'.repeat(40),
        diffDigest: 'd'.repeat(64), verdict: 'APPROVE', contextIsolated: true, eventId: 'evt-rev1',
      }),
      (e) => e?.code === 'ERR_IDEMPOTENCY_CONFLICT',
    );
    // A3-006: READY_FOR_OWNER blocked without matching merge_train row
    assert.throws(
      () => ledger.transitionTask({ taskId: 'T-900', toState: 'READY_FOR_OWNER', headSha, eventId: 'evt-rfo-fail' }),
      (e) => e?.code === 'ERR_MERGE_TRAIN_REQUIRED',
    );
    ledger.db.prepare(`
      INSERT INTO merge_train (train_id, task_id, head_sha, base_sha, spec_epoch, status, position, created_at_utc, updated_at_utc)
      VALUES ('trn-x', 'T-900', ?, ?, 'v1', 'PASSED', 1, '2027-01-01T00:00:00Z', '2027-01-01T00:00:00Z')
    `).run(headSha, 'a'.repeat(40));
    ledger.transitionTask({ taskId: 'T-900', toState: 'READY_FOR_OWNER', headSha, eventId: 'evt-rfo-ok' });
    // A3-006: MERGED blocked without ownerApproved=true
    assert.throws(
      () => ledger.transitionTask({ taskId: 'T-900', toState: 'MERGED', headSha, eventId: 'evt-merge-no-owner' }),
      (e) => e?.code === 'ERR_OWNER_APPROVAL_REQUIRED',
    );
    // A3-018: stale merge_train head_sha does not derive MERGED
    ledger.db.prepare("UPDATE merge_train SET status = 'MERGED', head_sha = ? WHERE train_id = 'trn-x'").run('e'.repeat(40));
    assert.notEqual(ledger.computeDerivedTaskStatus('T-900').derivedState, 'MERGED');
    // A3-026 & A3-027 static invariants
    const canarySrc = fs.readFileSync(path.resolve(import.meta.dirname, '../src/runtime/canary.mjs'), 'utf8');
    assert.equal(canarySrc.includes('T-CANARY-1'), false);
    assert.match(canarySrc, /T-999001/);
    assert.match(canarySrc, /dispatchTaskWithPermit/);
    const runnerSrc = fs.readFileSync(path.resolve(import.meta.dirname, '../src/runtime/process-runner.mjs'), 'utf8');
    assert.match(runnerSrc, /onStreamFatal/);
  } finally {
    ledger.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('V5-2 residual: v3 legacy non-STRICT table is rebuilt to STRICT preserving rows', () => {
  const dir = makeTmpDir();
  const dbPath = path.join(dir, 'v3-legacy.sqlite');
  const raw = new DatabaseSync(dbPath);
  raw.exec(`
    CREATE TABLE coordinator_leases (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      principal_id TEXT NOT NULL,
      pid INTEGER NOT NULL,
      pid_start_utc TEXT NOT NULL,
      boot_id TEXT NOT NULL,
      lease_epoch INTEGER NOT NULL DEFAULT 1,
      heartbeat_utc TEXT NOT NULL,
      expires_utc TEXT NOT NULL
    );
    INSERT INTO coordinator_leases VALUES (1, 'legacy-owner', 1234, '2027-01-01T00:00:00Z', 'boot-1', 7, '2027-01-01T00:00:00Z', '2027-01-01T01:00:00Z');
    PRAGMA user_version = 3;
  `);
  raw.close();

  const ledger = new ArbiterLedger(dbPath);
  try {
    const tblSql = ledger.db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='coordinator_leases'").get().sql;
    assert.match(tblSql, /\bSTRICT\s*$/i);
    const row = ledger.getCoordinatorLease();
    assert.equal(row.principal_id, 'legacy-owner');
    assert.equal(row.lease_epoch, 7);
    assert.equal(Number(ledger.db.prepare('PRAGMA user_version').get().user_version), 4);
  } finally {
    ledger.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
