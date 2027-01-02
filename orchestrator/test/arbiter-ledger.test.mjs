import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  ArbiterError,
  appendEvent,
  assertSafeLedgerPath,
  verifyHashChain
} from '../src/ledger/db.mjs';
import { ArbiterLedger, writeSetsOverlap } from '../src/ledger/state-machine.mjs';
import { importLegacyScoreboard } from '../src/ledger/telemetry-store.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const CLI_PATH = path.resolve(__dirname, '../src/cli.mjs');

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

test('Schema, SQLite WAL pragmas, and Cloud-Sync folder guard', () => {
  assert.throws(
    () => assertSafeLedgerPath('C:/Users/owner/OneDrive/studio/runtime.sqlite'),
    (err) => err instanceof ArbiterError && err.code === 'ERR_CLOUD_SYNC_PATH_FORBIDDEN'
  );
  assert.throws(
    () => assertSafeLedgerPath('/Users/owner/Dropbox/work/runtime.sqlite'),
    (err) => err instanceof ArbiterError && err.code === 'ERR_CLOUD_SYNC_PATH_FORBIDDEN'
  );

  const dir = makeTempDir('arbiter-wal-');
  const dbPath = path.join(dir, 'runtime.sqlite');
  const ledger = new ArbiterLedger(dbPath);
  try {
    assert.equal(String(ledger.pragmas.journalMode).toLowerCase(), 'wal');
    assert.equal(Number(ledger.pragmas.synchronous), 2);
    assert.equal(Number(ledger.pragmas.foreignKeys), 1);
    assert.equal(Number(ledger.pragmas.busyTimeout), 5000);

    const tables = ledger.db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
      .all()
      .map((r) => r.name);

    for (const expectedTable of [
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
      'pilot_submissions'
    ]) {
      assert.ok(tables.includes(expectedTable), `Missing table ${expectedTable}`);
    }
  } finally {
    ledger.close();
  }
});

test('Chaos Test #1: Pre-spawn STARTING crash & reboot recovery reconcile cleanly', () => {
  const dir = makeTempDir('arbiter-chaos1-');
  const ledger = new ArbiterLedger(path.join(dir, 'runtime.sqlite'));
  try {
    ledger.acquireCoordinatorLease({
      principalId: 'claude:opus',
      pid: 1001,
      bootId: 'boot-A',
      nowUtc: '2026-12-07T10:00:00.000Z'
    });
    ledger.createWave({
      waveId: 'W-1',
      projectId: 'V2',
      repoRoot: 'D:/repos/V2',
      nowUtc: '2026-12-07T10:00:01.000Z'
    });

    // Task A crashes BEFORE OS spawn -> no_effect_proven -> returns to QUEUED
    ledger.enqueueTask({
      taskId: 'T-901',
      projectId: 'V2',
      waveId: 'W-1',
      title: 'Pre-spawn crash clean task',
      writeSet: ['src/alpha.mjs'],
      baseSha: '1111111111111111111111111111111111111111'
    });
    const leaseA = ledger.leaseTask({
      taskId: 'T-901',
      providerId: 'codex',
      modelId: 'gpt-5.3-codex',
      channel: 'CLI',
      expectedVersion: 1
    });
    const startA = ledger.beginPreSpawnRun({
      runId: 'run-pre-901',
      taskId: 'T-901',
      assignmentId: leaseA.assignment.assignment_id,
      fencingToken: leaseA.fencingToken,
      stdoutLogPath: path.join(dir, 'a.out.log'),
      stderrLogPath: path.join(dir, 'a.err.log'),
      bootId: 'boot-A'
    });
    assert.equal(startA.run.state, 'STARTING');
    assert.equal(startA.task.lifecycle_state, 'RUNNING');

    // Task B spawned, host reboots, unconfirmed effect -> transitions to NEEDS_OWNER
    ledger.enqueueTask({
      taskId: 'T-902',
      projectId: 'V2',
      waveId: 'W-1',
      title: 'Reboot crash dirty task',
      writeSet: ['src/beta.mjs'],
      baseSha: '1111111111111111111111111111111111111111'
    });
    const leaseB = ledger.leaseTask({
      taskId: 'T-902',
      providerId: 'claude',
      modelId: 'opus',
      channel: 'CLI',
      expectedVersion: 1
    });
    const startB = ledger.beginPreSpawnRun({
      runId: 'run-spawned-902',
      taskId: 'T-902',
      assignmentId: leaseB.assignment.assignment_id,
      fencingToken: leaseB.fencingToken,
      stdoutLogPath: path.join(dir, 'b.out.log'),
      stderrLogPath: path.join(dir, 'b.err.log'),
      bootId: 'boot-A'
    });
    ledger.markRunSpawned({
      runId: startB.run.run_id,
      fencingToken: leaseB.fencingToken,
      osPid: 999999,
      osPidStartUtc: '2026-12-07T10:01:00.000Z',
      bootId: 'boot-A'
    });

    const summary = ledger.reconcileOnBoot({
      currentBootId: 'boot-B',
      isProcessAliveFn: () => false,
      checkWorktreeEffectFn: (task) => ({
        noEffectProven: task.task_id === 'T-901',
        reason: task.task_id === 'T-901' ? 'CLEAN_WORKTREE' : 'DIRTY_DIFF_FOUND'
      })
    });

    assert.equal(summary.inspectedCount, 2);
    assert.equal(summary.reconciledCount, 2);

    const taskA = ledger.getTask('T-901');
    const taskB = ledger.getTask('T-902');
    assert.equal(taskA.lifecycle_state, 'QUEUED');
    assert.equal(taskA.effect_state, 'NO_EFFECT_PROVEN');
    assert.equal(taskB.lifecycle_state, 'NEEDS_OWNER');
    assert.equal(taskB.effect_state, 'UNCONFIRMED_EFFECT');
    assert.equal(ledger.getRun('run-pre-901').state, 'UNKNOWN_PROCESS');
    assert.equal(ledger.getRun('run-spawned-902').state, 'UNKNOWN_PROCESS');
  } finally {
    ledger.close();
  }
});

test('Chaos Test #2: 10x duplicate completeRun receipt is strictly idempotent', () => {
  const dir = makeTempDir('arbiter-chaos2-');
  const ledger = new ArbiterLedger(path.join(dir, 'runtime.sqlite'));
  try {
    ledger.createWave({ waveId: 'W-2', projectId: 'V2', repoRoot: 'D:/repos/V2' });
    ledger.enqueueTask({
      taskId: 'T-903',
      projectId: 'V2',
      waveId: 'W-2',
      title: 'Duplicate delivery guard',
      writeSet: ['src/gamma.mjs'],
      baseSha: '2222222222222222222222222222222222222222'
    });
    const lease = ledger.leaseTask({
      taskId: 'T-903',
      providerId: 'minimax-code',
      modelId: 'MiniMax-M2.5',
      channel: 'CLI',
      expectedVersion: 1
    });
    const start = ledger.beginPreSpawnRun({
      runId: 'run-903',
      taskId: 'T-903',
      assignmentId: lease.assignment.assignment_id,
      fencingToken: lease.fencingToken,
      stdoutLogPath: path.join(dir, '903.out.log'),
      stderrLogPath: path.join(dir, '903.err.log'),
      bootId: 'boot-A'
    });

    const dupEventId = 'evt-complete-903-1';
    for (let i = 0; i < 10; i += 1) {
      const res = ledger.completeRun({
        runId: start.run.run_id,
        fencingToken: lease.fencingToken,
        eventId: dupEventId,
        outcome: 'SUCCEEDED',
        headSha: '3333333333333333333333333333333333333333',
        tokensIn: 1200,
        tokensCached: 400,
        tokensOut: 300,
        costUsdActual: 0.42,
        cacheSavingsUsd: 0.12,
        durationSec: 15,
        domain: 'backend',
        domainScore: 0.94
      });
      if (i === 0) {
        assert.equal(res.applied, true);
        assert.equal(res.duplicate, false);
      } else {
        assert.equal(res.applied, false);
        assert.equal(res.duplicate, true);
      }
    }

    assert.equal(ledger.getTask('T-903').lifecycle_state, 'VERIFYING');
    const eventRows = ledger.db
      .prepare('SELECT COUNT(*) AS cnt FROM events WHERE event_id = ?')
      .get(dupEventId);
    assert.equal(Number(eventRows.cnt), 1);

    const stats = ledger.getStats({ providerId: 'minimax-code', modelId: 'MiniMax-M2.5' });
    assert.equal(stats.rows.length, 1);
    assert.equal(stats.rows[0].runs_total, 1);
    assert.equal(stats.rows[0].runs_succeeded, 1);
    assert.equal(stats.rows[0].first_pass_count, 1);
    assert.equal(stats.rows[0].tokens_in_total, 1200);
    assert.equal(stats.rows[0].tokens_cached_total, 400);
    assert.equal(stats.rows[0].tokens_out_total, 300);
    assert.equal(stats.rows[0].cost_usd_total, 0.42);
    assert.equal(stats.rows[0].cache_savings_total, 0.12);
    assert.equal(stats.rows[0].domainScores.backend, 0.94);

    const wave = ledger.db.prepare('SELECT spent_usd FROM waves WHERE wave_id = ?').get('W-2');
    assert.equal(wave.spent_usd, 0.42);
  } finally {
    ledger.close();
  }
});

test('Chaos Test #3: Sleep/Hibernate wall-clock jump extends coordinator lease cleanly', () => {
  const dir = makeTempDir('arbiter-chaos3-');
  const ledger = new ArbiterLedger(path.join(dir, 'runtime.sqlite'));
  try {
    const t0Iso = '2026-12-07T10:00:00.000Z';
    const t0Ms = Date.parse(t0Iso);
    const lease = ledger.acquireCoordinatorLease({
      principalId: 'codex:gpt-5.3-codex',
      pid: 2020,
      bootId: 'boot-A',
      ttlSec: 60,
      nowUtc: t0Iso
    });

    // Simulate 45 minutes in Windows Hibernate (wallDelta = 2,700,000ms, monotonicDelta = 5,000ms)
    const wakeIso = new Date(t0Ms + 2_700_000).toISOString();
    const hb = ledger.heartbeatCoordinatorLease({
      principalId: 'codex:gpt-5.3-codex',
      leaseEpoch: lease.lease_epoch,
      ttlSec: 60,
      nowUtc: wakeIso,
      prevMonotonicMs: 10_000,
      nowMonotonicMs: 15_000,
      prevWallMs: t0Ms
    });

    assert.equal(hb.sleepDetected, true);
    assert.equal(hb.driftMs, 2_695_000);
    assert.equal(hb.lease.heartbeat_utc, wakeIso);
    assert.ok(Date.parse(hb.lease.expires_utc) > Date.parse(wakeIso));

    const sleepEvents = ledger.listEvents({ limit: 10 }).filter((e) => e.event_type === 'SLEEP_HIBERNATE_EXTENDED');
    assert.equal(sleepEvents.length, 1);

    assert.throws(
      () => ledger.heartbeatCoordinatorLease({
        principalId: 'codex:gpt-5.3-codex',
        leaseEpoch: lease.lease_epoch + 99,
        nowUtc: wakeIso
      }),
      (err) => err instanceof ArbiterError && err.code === 'ERR_STALE_LEASE_EPOCH'
    );
  } finally {
    ledger.close();
  }
});

test('Chaos Test #4: Stale fencing token, CAS conflict, write_set collisions, and LEAD_HYBRID cross-vendor review', () => {
  const dir = makeTempDir('arbiter-chaos4-');
  const ledger = new ArbiterLedger(path.join(dir, 'runtime.sqlite'));
  try {
    ledger.enqueueTask({
      taskId: 'T-904',
      projectId: 'V2',
      title: 'Lead hybrid writes src/core module',
      ownerRole: 'LEAD_HYBRID',
      writeSet: ['src/core/engine.mjs'],
      baseSha: '4444444444444444444444444444444444444444'
    });
    ledger.enqueueTask({
      taskId: 'T-905',
      projectId: 'V2',
      title: 'Overlapping dir write_set',
      writeSet: ['src/core'],
      baseSha: '4444444444444444444444444444444444444444'
    });
    ledger.enqueueTask({
      taskId: 'T-906',
      projectId: 'V2',
      title: 'Disjoint parallel worker task',
      writeSet: ['src/ui/panel.mjs'],
      baseSha: '4444444444444444444444444444444444444444'
    });

    // CAS mismatch rejected
    assert.throws(
      () => ledger.leaseTask({
        taskId: 'T-904',
        providerId: 'claude',
        modelId: 'opus',
        channel: 'CLI',
        expectedVersion: 99
      }),
      (err) => err instanceof ArbiterError && err.code === 'ERR_CAS_CONFLICT'
    );

    const lease1 = ledger.leaseTask({
      taskId: 'T-904',
      providerId: 'claude',
      modelId: 'opus',
      channel: 'CLI',
      expectedVersion: 1
    });

    // Overlapping task T-905 blocked while T-904 is active
    assert.throws(
      () => ledger.leaseTask({
        taskId: 'T-905',
        providerId: 'cursor',
        modelId: 'cursor-auto',
        channel: 'CLI',
        expectedVersion: 1
      }),
      (err) => err instanceof ArbiterError && err.code === 'ERR_WRITE_SET_COLLISION'
    );

    // Disjoint task T-906 leases in parallel cleanly
    const leaseParallel = ledger.leaseTask({
      taskId: 'T-906',
      providerId: 'zcode',
      modelId: 'glm-5.3',
      channel: 'IDE_RELAY',
      expectedVersion: 1
    });
    assert.equal(leaseParallel.task.lifecycle_state, 'LEASED');

    // Fail first run -> REWORK -> second lease rotates fencing token
    const run1 = ledger.beginPreSpawnRun({
      runId: 'run-904-1',
      taskId: 'T-904',
      assignmentId: lease1.assignment.assignment_id,
      fencingToken: lease1.fencingToken,
      stdoutLogPath: path.join(dir, '904-1.out.log'),
      stderrLogPath: path.join(dir, '904-1.err.log'),
      bootId: 'boot-A'
    });
    ledger.completeRun({
      runId: run1.run.run_id,
      fencingToken: lease1.fencingToken,
      eventId: 'evt-904-fail',
      outcome: 'FAILED',
      errorCode: 'TEST_FAILURE'
    });
    assert.equal(ledger.getTask('T-904').lifecycle_state, 'REWORK');

    const lease2 = ledger.leaseTask({
      taskId: 'T-904',
      providerId: 'claude',
      modelId: 'opus',
      channel: 'CLI'
    });
    assert.notEqual(lease2.fencingToken, lease1.fencingToken);
    assert.equal(lease2.task.revision_count, 1);

    const run2 = ledger.beginPreSpawnRun({
      runId: 'run-904-2',
      taskId: 'T-904',
      assignmentId: lease2.assignment.assignment_id,
      fencingToken: lease2.fencingToken,
      stdoutLogPath: path.join(dir, '904-2.out.log'),
      stderrLogPath: path.join(dir, '904-2.err.log'),
      bootId: 'boot-A'
    });

    // Old worker's stale fencing token MUST be rejected with 409 ERR_STALE_FENCING_TOKEN
    assert.throws(
      () => ledger.recordRunProgress({
        runId: run2.run.run_id,
        fencingToken: lease1.fencingToken,
        progressCursor: 42
      }),
      (err) => err instanceof ArbiterError && err.code === 'ERR_STALE_FENCING_TOKEN' && err.statusCode === 409
    );

    // Complete run2 -> VERIFYING -> IN_REVIEW
    ledger.completeRun({
      runId: run2.run.run_id,
      fencingToken: lease2.fencingToken,
      eventId: 'evt-904-pass',
      outcome: 'SUCCEEDED',
      headSha: '5555555555555555555555555555555555555555'
    });
    ledger.transitionTask({
      taskId: 'T-904',
      toState: 'IN_REVIEW',
      eventId: 'evt-904-in-review'
    });

    // LEAD_HYBRID author (anthropic) CANNOT review own code
    assert.throws(
      () => ledger.recordReview({
        taskId: 'T-904',
        assignmentId: lease2.assignment.assignment_id,
        reviewerProviderId: 'claude',
        reviewerModelId: 'sonnet',
        reviewerVendorFamily: 'anthropic',
        authorVendorFamily: 'anthropic',
        independenceScore: 0.2,
        headSha: '5555555555555555555555555555555555555555',
        diffDigest: 'sha256:abc',
        verdict: 'APPROVE',
        eventId: 'evt-rev-self'
      }),
      (err) => err instanceof ArbiterError && err.code === 'ERR_SELF_REVIEW_FORBIDDEN'
    );

    // Independent vendor review (openai/codex) passes -> TRAIN_QUEUED
    const rev = ledger.recordReview({
      taskId: 'T-904',
      assignmentId: lease2.assignment.assignment_id,
      reviewerProviderId: 'codex',
      reviewerModelId: 'gpt-5.3-codex',
      reviewerVendorFamily: 'openai',
      authorVendorFamily: 'anthropic',
      independenceScore: 0.96,
      headSha: '5555555555555555555555555555555555555555',
      diffDigest: 'sha256:abc',
      verdict: 'APPROVE',
      eventId: 'evt-rev-codex'
    });
    assert.equal(rev.task.lifecycle_state, 'TRAIN_QUEUED');
  } finally {
    ledger.close();
  }
});

test('Chaos Test #5: Hash-chain tamper detection, Derived status drift, GREEN/RED filter & CLI E2E', () => {
  const dir = makeTempDir('arbiter-chaos5-');
  const dbPath = path.join(dir, 'runtime.sqlite');
  const legacyPath = path.join(dir, 'legacy-scoreboard.json');
  fs.writeFileSync(legacyPath, JSON.stringify({
    entries: [
      { providerId: 'cursor', modelId: 'cursor-auto', channel: 'CLI', runsTotal: 4, runsSucceeded: 4, healthLight: 'GREEN', enabled: true },
      { providerId: 'devin', modelId: 'devin-2.0', channel: 'API', runsTotal: 2, runsSucceeded: 1, healthLight: 'GREEN', enabled: false }
    ]
  }), 'utf8');

  // Black-box CLI init with legacy scoreboard import
  const initOut = JSON.parse(execFileSync(
    process.execPath,
    ['--disable-warning=ExperimentalWarning', CLI_PATH, 'init', '--db', dbPath, '--import-scoreboard', legacyPath, '--json'],
    { encoding: 'utf8' }
  ));
  assert.equal(initOut.initialized, true);
  assert.equal(initOut.importedScoreboard.importedCount, 2);

  const ledger = new ArbiterLedger(dbPath);
  try {
    // Verify enabled=false forces RED even if GREEN requested
    const disabledRow = ledger.upsertProviderHealth({
      providerId: 'manus',
      modelId: 'manus-1.6-max',
      channel: 'API',
      enabled: false,
      healthLight: 'GREEN'
    });
    assert.equal(disabledRow.enabled, 0);
    assert.equal(disabledRow.health_light, 'RED');
    assert.equal(disabledRow.health_reason, 'DISABLED_BY_USER');

    const onlyGreen = ledger.getStats({ onlyEnabledGreen: true });
    assert.equal(onlyGreen.rows.length, 1);
    assert.equal(onlyGreen.rows[0].provider_id, 'cursor');

    // Derived status drift detection
    ledger.enqueueTask({
      taskId: 'T-907',
      projectId: 'V2',
      title: 'Drift probe',
      writeSet: ['src/drift.mjs'],
      baseSha: '6666666666666666666666666666666666666666'
    });
    const lease = ledger.leaseTask({
      taskId: 'T-907',
      providerId: 'cursor',
      modelId: 'cursor-auto',
      channel: 'CLI'
    });
    const run = ledger.beginPreSpawnRun({
      runId: 'run-907',
      taskId: 'T-907',
      assignmentId: lease.assignment.assignment_id,
      fencingToken: lease.fencingToken,
      stdoutLogPath: path.join(dir, '907.out.log'),
      stderrLogPath: path.join(dir, '907.err.log'),
      bootId: 'boot-A'
    });
    ledger.completeRun({
      runId: run.run.run_id,
      fencingToken: lease.fencingToken,
      eventId: 'evt-907-done',
      outcome: 'SUCCEEDED'
    });
    // Force stale cached task state to simulate manual UI corruption
    ledger.db.prepare("UPDATE tasks SET lifecycle_state = 'RUNNING' WHERE task_id = 'T-907'").run();
    const derived = ledger.computeDerivedTaskStatus('T-907');
    assert.equal(derived.persistedState, 'RUNNING');
    assert.equal(derived.derivedState, 'VERIFYING');
    assert.equal(derived.driftDetected, true);

    // Clean chain check
    assert.equal(verifyHashChain(ledger.db).valid, true);

    // Append synthetic event and tamper payload
    appendEvent(ledger.db, {
      eventId: 'evt-extra',
      correlationId: 'corr-1',
      taskId: 'T-907',
      eventType: 'AUDIT_PROBE',
      payload: { ok: true }
    });
    const beforeTamper = verifyHashChain(ledger.db);
    assert.equal(beforeTamper.valid, true);

    //Tamper seq=2 directly
    ledger.db.prepare('UPDATE events SET payload_json = ? WHERE seq = 2').run('{"tampered":true}');
    const afterTamper = verifyHashChain(ledger.db);
    assert.equal(afterTamper.valid, false);
    assert.equal(afterTamper.brokenSeq, 2);
    assert.equal(afterTamper.reason, 'EVENT_HASH_MISMATCH');
  } finally {
    ledger.close();
  }

  // CLI status & stats work, while verify-chain returns exit code 2 on tampered DB
  const statusOut = JSON.parse(execFileSync(
    process.execPath,
    ['--disable-warning=ExperimentalWarning', CLI_PATH, 'status', '--db', dbPath, '--json'],
    { encoding: 'utf8' }
  ));
  assert.equal(statusOut.command, 'status');
  assert.equal(statusOut.hashChain.valid, false);

  const fastStatusOut = JSON.parse(execFileSync(
    process.execPath,
    ['--disable-warning=ExperimentalWarning', CLI_PATH, 'status', '--db', dbPath, '--fast', '--json'],
    { encoding: 'utf8' }
  ));
  assert.equal(fastStatusOut.command, 'status');
  assert.equal(fastStatusOut.hashChain.skipped, true);

  const statsOut = JSON.parse(execFileSync(
    process.execPath,
    ['--disable-warning=ExperimentalWarning', CLI_PATH, 'stats', '--db', dbPath, '--only-green', '--json'],
    { encoding: 'utf8' }
  ));
  assert.equal(statsOut.rows.length, 1);

  assert.throws(
    () => execFileSync(
      process.execPath,
      ['--disable-warning=ExperimentalWarning', CLI_PATH, 'verify-chain', '--db', dbPath, '--json'],
      { encoding: 'utf8', stdio: 'pipe' }
    ),
    (err) => err.status === 2
  );
});

test('T-389 #1: P2-09 computeDerivedTaskStatus ignores SUPERSEDED merge_train rows', () => {
  const dir = makeTempDir('arbiter-t389-train-');
  const ledger = new ArbiterLedger(path.join(dir, 'runtime.sqlite'));
  try {
    ledger.createWave({ waveId: 'W-389', projectId: 'P-389', repoRoot: 'D:/repo', specEpoch: 'v1' });
    ledger.enqueueTask({
      taskId: 'T-389-MT', projectId: 'P-389', waveId: 'W-389', title: 'Train supersede check',
      writeSet: ['src/mt.mjs'], baseSha: 'eeee'.repeat(10)
    });
    ledger.db.prepare("UPDATE tasks SET head_sha = '1111' WHERE task_id = 'T-389-MT'").run();
    ledger.db.prepare(`
      INSERT INTO merge_train (train_id, task_id, head_sha, base_sha, spec_epoch, high_trust_change, status, position, created_at_utc, updated_at_utc)
      VALUES ('tr-1', 'T-389-MT', '1111', '0000', 'v1', 0, 'MERGED', 1, '2026-12-14T00:00:00Z', '2026-12-14T00:00:00Z'),
             ('tr-2', 'T-389-MT', '2222', '0000', 'v1', 0, 'SUPERSEDED', 2, '2026-12-14T00:01:00Z', '2026-12-14T00:01:00Z')
    `).run();
    const derived = ledger.computeDerivedTaskStatus('T-389-MT');
    assert.equal(derived.latestTrainStatus, 'MERGED');
    assert.equal(derived.derivedState, 'MERGED');
  } finally {
    ledger.close();
  }
});

test('T-387 #1: P1-12 read-only CLI commands avoid creating missing DB/dirs, keep existing DB untouched, and bucket reconcile bootId', () => {
  const dir = makeTempDir('arbiter-ro-');
  const nestedMissingDir = path.join(dir, 'never-created-dir');
  const missingDb = path.join(nestedMissingDir, 'runtime.sqlite');

  for (const cmd of ['status', 'events', 'verify-chain', 'stats', 'lease-info']) {
    const out = JSON.parse(execFileSync(
      process.execPath,
      ['--disable-warning=ExperimentalWarning', CLI_PATH, cmd, '--db', missingDb, '--json'],
      { encoding: 'utf8' }
    ));
    assert.equal(out.command, cmd);
    assert.equal(out.initialized, false);
  }
  assert.equal(fs.existsSync(missingDb), false);
  assert.equal(fs.existsSync(nestedMissingDir), false);

  const realDb = path.join(dir, 'live.sqlite');
  const ledger = new ArbiterLedger(realDb);
  ledger.appendCustomEvent = appendEvent(ledger.db, {
    eventId: 'evt-t387-1',
    correlationId: 'corr-orig',
    taskId: 'T-387-A',
    runId: 'run-orig',
    eventType: 'CUSTOM_CHECK',
    payload: { ok: true }
  });
  ledger.close();

  const beforeStat = fs.statSync(realDb);
  const roStatus = JSON.parse(execFileSync(
    process.execPath,
    ['--disable-warning=ExperimentalWarning', CLI_PATH, 'status', '--db', realDb, '--json'],
    { encoding: 'utf8' }
  ));
  assert.equal(roStatus.command, 'status');
  assert.equal(roStatus.hashChain.valid, true);
  const afterStat = fs.statSync(realDb);
  assert.equal(afterStat.mtimeMs, beforeStat.mtimeMs);

  // Deterministic 60s-bucketed bootId in reconcile
  const rec1 = JSON.parse(execFileSync(
    process.execPath,
    ['--disable-warning=ExperimentalWarning', CLI_PATH, 'reconcile', '--db', realDb, '--json'],
    { encoding: 'utf8' }
  ));
  const rec2 = JSON.parse(execFileSync(
    process.execPath,
    ['--disable-warning=ExperimentalWarning', CLI_PATH, 'reconcile', '--db', realDb, '--json'],
    { encoding: 'utf8' }
  ));
  assert.match(rec1.bootId, /^.+:\d+$/);
  const bucketMs = Number(rec1.bootId.split(':').at(-1));
  assert.equal(bucketMs % 60_000, 0);
  assert.equal(rec1.bootId, rec2.bootId);
});

test('T-387 #2: P1-13 verifyHashChain detects tampered task_id/correlation_id/run_id and writeSetsOverlap normalizes dots/globs accurately', () => {
  const dir = makeTempDir('arbiter-hash-');
  const dbPath = path.join(dir, 'runtime.sqlite');
  const ledger = new ArbiterLedger(dbPath);
  try {
    appendEvent(ledger.db, {
      eventId: 'evt-bind-1',
      correlationId: 'corr-1',
      taskId: 'T-100',
      runId: 'run-1',
      eventType: 'BOUND_EVENT',
      payload: { step: 1 }
    });
    assert.equal(verifyHashChain(ledger.db).valid, true);

    ledger.db.prepare("UPDATE events SET task_id = 'T-999' WHERE event_id = 'evt-bind-1'").run();
    const tampered = verifyHashChain(ledger.db);
    assert.equal(tampered.valid, false);
    assert.equal(tampered.reason, 'EVENT_HASH_MISMATCH');
  } finally {
    ledger.close();
  }

  assert.deepEqual(writeSetsOverlap(['src/**'], ['src/cli.mjs']).length > 0, true);
  assert.deepEqual(writeSetsOverlap(['src/a/../b.mjs'], ['src/b.mjs']).length > 0, true);
  assert.deepEqual(writeSetsOverlap(['src/foo.mjs'], ['src/foobar.mjs']), []);
});

test('T-418 (F02 / A04-A05): recordReview & computeDerivedTaskStatus enforce headSha/baseSha binding, independence threshold, context isolation, idempotency conflict, and SUPERSEDED cleanup', () => {
  const dir = makeTempDir('arbiter-f02-');
  const dbPath = path.join(dir, 'runtime.sqlite');
  const ledger = new ArbiterLedger(dbPath);
  const baseSha = 'aaaa'.repeat(10);
  const headSha = 'bbbb'.repeat(10);
  const wrongHeadSha = 'cccc'.repeat(10);
  const wrongBaseSha = 'dddd'.repeat(10);

  try {
    ledger.createWave({ waveId: 'W-F02', projectId: 'P-F02', repoRoot: 'D:/repo', specEpoch: 'v1' });
    ledger.enqueueTask({
      taskId: 'T-F02-1',
      projectId: 'P-F02',
      waveId: 'W-F02',
      title: 'Revision bound review test',
      writeSet: ['src/f02.mjs'],
      baseSha,
      routingMode: 'LEAD_HYBRID',
      confidentialityLevel: 'C2'
    });

    const lease1 = ledger.leaseTask({ taskId: 'T-F02-1', providerId: 'claude', modelId: 'opus', channel: 'CLI' });
    const run1 = ledger.beginPreSpawnRun({
      runId: 'run-f02-1',
      taskId: 'T-F02-1',
      assignmentId: lease1.assignment.assignment_id,
      fencingToken: lease1.fencingToken,
      stdoutLogPath: path.join(dir, 'f02-1.out.log'),
      stderrLogPath: path.join(dir, 'f02-1.err.log'),
      bootId: 'boot-F02'
    });
    ledger.completeRun({
      runId: run1.run.run_id,
      fencingToken: lease1.fencingToken,
      eventId: 'evt-f02-done-1',
      outcome: 'SUCCEEDED',
      headSha
    });
    ledger.transitionTask({ taskId: 'T-F02-1', toState: 'IN_REVIEW', eventId: 'evt-f02-rev-1' });

    // 1. APPROVE on wrong headSha -> ERR_REVIEW_HEAD_SHA_MISMATCH
    assert.throws(
      () => ledger.recordReview({
        taskId: 'T-F02-1',
        assignmentId: lease1.assignment.assignment_id,
        reviewerProviderId: 'codex',
        reviewerModelId: 'gpt-6',
        reviewerVendorFamily: 'openai',
        authorVendorFamily: 'anthropic',
        independenceScore: 0.96,
        headSha: wrongHeadSha,
        baseSha,
        diffDigest: 'sha256:d1',
        verdict: 'APPROVE',
        eventId: 'evt-f02-wrong-head'
      }),
      (err) => err instanceof ArbiterError && err.code === 'ERR_REVIEW_HEAD_SHA_MISMATCH'
    );

    // 2. APPROVE on wrong baseSha -> ERR_REVIEW_BASE_SHA_MISMATCH
    assert.throws(
      () => ledger.recordReview({
        taskId: 'T-F02-1',
        assignmentId: lease1.assignment.assignment_id,
        reviewerProviderId: 'codex',
        reviewerModelId: 'gpt-6',
        reviewerVendorFamily: 'openai',
        authorVendorFamily: 'anthropic',
        independenceScore: 0.96,
        headSha,
        baseSha: wrongBaseSha,
        diffDigest: 'sha256:d1',
        verdict: 'APPROVE',
        eventId: 'evt-f02-wrong-base'
      }),
      (err) => err instanceof ArbiterError && err.code === 'ERR_REVIEW_BASE_SHA_MISMATCH'
    );

    // 3. APPROVE with independenceScore=0 -> ERR_INDEPENDENCE_SCORE_TOO_LOW
    assert.throws(
      () => ledger.recordReview({
        taskId: 'T-F02-1',
        assignmentId: lease1.assignment.assignment_id,
        reviewerProviderId: 'codex',
        reviewerModelId: 'gpt-6',
        reviewerVendorFamily: 'openai',
        authorVendorFamily: 'anthropic',
        independenceScore: 0,
        headSha,
        baseSha,
        diffDigest: 'sha256:d1',
        verdict: 'APPROVE',
        eventId: 'evt-f02-zero-ind'
      }),
      (err) => err instanceof ArbiterError && err.code === 'ERR_INDEPENDENCE_SCORE_TOO_LOW'
    );

    // 4. APPROVE without context isolation -> ERR_REVIEW_CONTEXT_NOT_ISOLATED
    assert.throws(
      () => ledger.recordReview({
        taskId: 'T-F02-1',
        assignmentId: lease1.assignment.assignment_id,
        reviewerProviderId: 'codex',
        reviewerModelId: 'gpt-6',
        reviewerVendorFamily: 'openai',
        authorVendorFamily: 'anthropic',
        independenceScore: 0.96,
        contextIsolated: false,
        headSha,
        baseSha,
        diffDigest: 'sha256:d1',
        verdict: 'APPROVE',
        eventId: 'evt-f02-unisolated'
      }),
      (err) => err instanceof ArbiterError && err.code === 'ERR_REVIEW_CONTEXT_NOT_ISOLATED'
    );

    // 5. Valid APPROVE passes -> TRAIN_QUEUED + idempotency conflict check
    const okRev = ledger.recordReview({
      reviewId: 'rev-f02-ok',
      taskId: 'T-F02-1',
      assignmentId: lease1.assignment.assignment_id,
      reviewerProviderId: 'codex',
      reviewerModelId: 'gpt-6',
      reviewerVendorFamily: 'openai',
      authorVendorFamily: 'anthropic',
      independenceScore: 0.96,
      headSha,
      baseSha,
      diffDigest: 'sha256:d1',
      verdict: 'APPROVE',
      eventId: 'evt-f02-ok'
    });
    assert.equal(okRev.task.lifecycle_state, 'TRAIN_QUEUED');

    const replaySame = ledger.recordReview({
      reviewId: 'rev-f02-ok',
      taskId: 'T-F02-1',
      assignmentId: lease1.assignment.assignment_id,
      reviewerProviderId: 'codex',
      reviewerModelId: 'gpt-6',
      reviewerVendorFamily: 'openai',
      authorVendorFamily: 'anthropic',
      independenceScore: 0.96,
      headSha,
      baseSha,
      diffDigest: 'sha256:d1',
      verdict: 'APPROVE',
      eventId: 'evt-f02-ok'
    });
    assert.equal(replaySame.duplicate, true);
    assert.equal(replaySame.applied, false);

    assert.throws(
      () => ledger.recordReview({
        reviewId: 'rev-f02-ok',
        taskId: 'T-F02-1',
        assignmentId: lease1.assignment.assignment_id,
        reviewerProviderId: 'codex',
        reviewerModelId: 'gpt-6',
        reviewerVendorFamily: 'openai',
        authorVendorFamily: 'anthropic',
        independenceScore: 0.96,
        headSha: wrongHeadSha,
        baseSha,
        diffDigest: 'sha256:d1',
        verdict: 'APPROVE',
        eventId: 'evt-f02-ok'
      }),
      (err) => err instanceof ArbiterError && err.code === 'ERR_IDEMPOTENCY_CONFLICT'
    );

    // 6. If task head_sha or base_sha changes later, computeDerivedTaskStatus MUST NOT keep deriving TRAIN_QUEUED
    ledger.db.prepare('UPDATE tasks SET lifecycle_state = ?, head_sha = ? WHERE task_id = ?').run('IN_REVIEW', wrongHeadSha, 'T-F02-1');
    const derivedHeadChanged = ledger.computeDerivedTaskStatus('T-F02-1');
    assert.equal(derivedHeadChanged.derivedState, 'IN_REVIEW');
    assert.equal(derivedHeadChanged.latestReviewValid, false);
    assert.equal(derivedHeadChanged.latestReviewInvalidReason, 'HEAD_SHA_MISMATCH');

    ledger.db.prepare('UPDATE tasks SET head_sha = ?, base_sha = ? WHERE task_id = ?').run(headSha, wrongBaseSha, 'T-F02-1');
    const derivedBaseChanged = ledger.computeDerivedTaskStatus('T-F02-1');
    assert.equal(derivedBaseChanged.derivedState, 'IN_REVIEW');
    assert.equal(derivedBaseChanged.latestReviewValid, false);
    assert.equal(derivedBaseChanged.latestReviewInvalidReason, 'BASE_SHA_MISMATCH');

    // 7. Re-work & new lease supersedes prior APPROVE review cleanly
    ledger.db.prepare('UPDATE tasks SET base_sha = ? WHERE task_id = ?').run(baseSha, 'T-F02-1');
    ledger.transitionTask({ taskId: 'T-F02-1', toState: 'REWORK', eventId: 'evt-f02-rework' });
    ledger.leaseTask({ taskId: 'T-F02-1', providerId: 'claude', modelId: 'opus', channel: 'CLI' });
    const oldRevRow = ledger.db.prepare('SELECT verdict FROM reviews WHERE review_id = ?').get('rev-f02-ok');
    assert.equal(oldRevRow.verdict, 'SUPERSEDED');
  } finally {
    ledger.close();
  }
});

test('T-600: listEventsPage supports taskId, runId, eventType, correlationId, beforeSeq, afterSeq and idx_events_type exists', () => {
  const dir = makeTempDir('t600-events-');
  const ledger = new ArbiterLedger(path.join(dir, 'events-page.sqlite'));
  try {
    const idx = ledger.db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_events_type'").get();
    assert.ok(idx, 'idx_events_type index must exist');
    for (let i = 1; i <= 5; i += 1) {
      ledger.db.prepare(`
        INSERT INTO events (event_id, correlation_id, task_id, run_id, event_type, payload_json, prev_hash, event_hash)
        VALUES (?, ?, ?, ?, ?, '{}', ?, ?)
      `).run(
        `evt-p-${i}`,
        i <= 3 ? 'corr-A' : 'corr-B',
        i % 2 === 1 ? 'T-ODD' : 'T-EVEN',
        `run-${i}`,
        i <= 3 ? 'TASK_UPDATED' : 'RUN_FINISHED',
        '0'.repeat(64),
        String(i).repeat(64).slice(0, 64),
      );
    }
    const page1 = ledger.listEventsPage({ limit: 2 });
    assert.equal(page1.items.length, 2);
    assert.equal(page1.hasMore, true);
    assert.ok(Number.isInteger(page1.nextBeforeSeq));

    const page2 = ledger.listEventsPage({ limit: 2, beforeSeq: page1.nextBeforeSeq });
    assert.equal(page2.items.length, 2);
    assert.ok(page2.items[0].seq < page1.items[1].seq);

    const byType = ledger.listEvents({ eventType: 'RUN_FINISHED', correlationId: 'corr-B' });
    assert.equal(byType.length, 2);
    assert.ok(byType.every((e) => e.event_type === 'RUN_FINISHED' && e.correlation_id === 'corr-B'));

    const byRun = ledger.listEvents({ runId: 'run-3' });
    assert.equal(byRun.length, 1);
    assert.equal(byRun[0].task_id, 'T-ODD');

    const after = ledger.listEvents({ afterSeq: page1.nextBeforeSeq - 1 });
    assert.ok(after.every((e) => e.seq > page1.nextBeforeSeq - 1));
  } finally {
    ledger.close();
  }
});

test('T-614 IMP-0350: markRunSpawned blocks PAUSED resurrection, strict eventId conflicts, lease/concurrency/SLA guards', () => {
  const dir = makeTempDir('t614-fsm-');
  const ledger = new ArbiterLedger(path.join(dir, 'fsm.sqlite'));
  try {
    // 1. Coordinator lease validation (principalId/bootId, held conflict, boot_id mismatch)
    assert.throws(
      () => ledger.acquireCoordinatorLease({ principalId: 'coord-1', bootId: '' }),
      (e) => e.code === 'ERR_INVALID_LEASE_ARGS',
    );
    const l1 = ledger.acquireCoordinatorLease({ principalId: 'coord-1', bootId: 'boot-1', ttlMs: 60_000, nowUtc: '2027-01-01T00:00:00Z' });
    assert.equal(l1.principal_id, 'coord-1');
    assert.throws(
      () => ledger.acquireCoordinatorLease({ principalId: 'coord-2', bootId: 'boot-2', ttlMs: 60_000, nowUtc: '2027-01-01T00:00:05Z' }),
      (e) => e.code === 'ERR_COORDINATOR_LEASE_HELD',
    );
    assert.throws(
      () => ledger.heartbeatCoordinatorLease({ principalId: 'coord-1', leaseEpoch: l1.lease_epoch, bootId: 'boot-wrong', ttlSec: 60, nowUtc: '2027-01-01T00:00:10Z' }),
      (e) => e.code === 'ERR_STALE_LEASE_BOOT_ID',
    );

    // 2. Setup project with maxConcurrentRuns=1 and two tasks
    ledger.setProjectBudget({ projectId: 'P-R0A', approvedCapUsd: 50, maxConcurrentRuns: 1 });
    ledger.upsertProviderHealth({ providerId: 'codex', modelId: 'm1', channel: 'CLI', enabled: true, healthLight: 'GREEN' });
    ledger.enqueueTask({ taskId: 'T-R0A-1', projectId: 'P-R0A', title: 'One', writeSet: ['a.js'], baseSha: '1'.repeat(40) });
    ledger.enqueueTask({ taskId: 'T-R0A-2', projectId: 'P-R0A', title: 'Two', writeSet: ['b.js'], baseSha: '2'.repeat(40) });

    const lease1 = ledger.leaseTask({ taskId: 'T-R0A-1', providerId: 'codex', modelId: 'm1', channel: 'CLI' });
    const pre1 = ledger.beginPreSpawnRun({
      runId: 'run-r0a-1', taskId: 'T-R0A-1', assignmentId: lease1.assignment.assignment_id,
      fencingToken: lease1.fencingToken, stdoutLogPath: path.join(dir, '1.out'), stderrLogPath: path.join(dir, '1.err'), bootId: 'boot-1',
    });

    const p2 = ledger.issuePermit({
      permitId: 'perm-r0a-2',
      operationKey: 'op-perm-r0a-2',
      taskId: 'T-R0A-2',
      projectId: 'P-R0A',
      specEpoch: 'v1',
      mode: 'MANUAL',
      allowedProviders: ['codex'],
      maxBudgetUsd: 5,
      issuedBy: 'owner',
    });
    assert.throws(
      () => ledger.dispatchTaskWithPermit({
        taskId: 'T-R0A-2',
        permitId: p2.permit_id || p2.permit?.permit_id || 'perm-r0a-2',
        operationKey: 'op-r0a-2-cap',
        estimatedCapUsd: 1,
        providerId: 'codex',
        modelId: 'm1',
        channel: 'CLI',
        stdoutLogPath: path.join(dir, '2.out'),
        stderrLogPath: path.join(dir, '2.err'),
        bootId: 'boot-1',
      }),
      (e) => e.code === 'ERR_MAX_CONCURRENT_RUNS',
    );

    // 3. Pause run-r0a-1, verify markRunSpawned CANNOT resurrect PAUSED run
    const paused = ledger.pauseRun({
      runId: pre1.run.run_id, fencingToken: lease1.fencingToken,
      activeToolCallId: 'tc-1', observation: 'hold', eventId: 'evt-pause-r0a-1',
    });
    assert.equal(paused.run.state, 'PAUSED');
    assert.throws(
      () => ledger.markRunSpawned({ runId: pre1.run.run_id, fencingToken: lease1.fencingToken, osPid: 12345, bootId: 'boot-1' }),
      (e) => e.code === 'ERR_INVALID_TRANSITION',
    );
    assert.equal(ledger.getRun(pre1.run.run_id).state, 'PAUSED');
    const lease2 = ledger.leaseTask({ taskId: 'T-R0A-2', providerId: 'codex', modelId: 'm1', channel: 'CLI' });

    // 4. Reusing eventId with different semantics throws ERR_IDEMPOTENCY_CONFLICT
    const dupOk = ledger.pauseRun({
      runId: pre1.run.run_id, fencingToken: lease1.fencingToken,
      activeToolCallId: 'tc-1', observation: 'hold', eventId: 'evt-pause-r0a-1',
    });
    assert.equal(dupOk.duplicate, true);
    assert.throws(
      () => ledger.pauseRun({
        runId: pre1.run.run_id, fencingToken: lease1.fencingToken,
        activeToolCallId: 'tc-DIFFERENT', observation: 'hold', eventId: 'evt-pause-r0a-1',
      }),
      (e) => e.code === 'ERR_IDEMPOTENCY_CONFLICT',
    );
    assert.throws(
      () => ledger.transitionTask({ taskId: 'T-R0A-2', toState: 'CANCELLED', eventId: 'evt-pause-r0a-1' }),
      (e) => e.code === 'ERR_IDEMPOTENCY_CONFLICT',
    );

    // 5. interruptRun withinSla boundary (5000 vs 5001)
    const int1 = ledger.interruptRun({
      runId: pre1.run.run_id, fencingToken: lease1.fencingToken,
      toolCallId: 'tc-stop-1', elapsedMs: 5000, eventId: 'evt-int-5000',
    });
    assert.equal(int1.withinSla, true);

    const pre2 = ledger.beginPreSpawnRun({
      runId: 'run-r0a-2b', taskId: 'T-R0A-2', assignmentId: lease2.assignment.assignment_id,
      fencingToken: lease2.fencingToken, stdoutLogPath: path.join(dir, '2b.out'), stderrLogPath: path.join(dir, '2b.err'), bootId: 'boot-1',
    });
    const int2 = ledger.interruptRun({
      runId: pre2.run.run_id, fencingToken: lease2.fencingToken,
      toolCallId: 'tc-stop-2', elapsedMs: 5001, eventId: 'evt-int-5001',
    });
    assert.equal(int2.withinSla, false);
  } finally {
    ledger.close();
  }
});
