import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  EXECUTION_INTENT_STATES,
  evaluateIdempotentIntent,
  resampleExecutionAdmission,
  sanitizeFindingId,
  sanitizeSessionName,
  transitionExecutionIntent,
  validateStartExecutionRequest,
} from '../src/core/execution-intent.mjs';
import {
  openExecutionIntentStore,
  verifyExecutionIntentArtifactsReadOnly,
} from '../src/core/execution-intent-store.mjs';
import {
  evaluateExecutionIntentReadiness,
  runExecutionIntentAdmission,
} from '../src/modules/spec-gate-security.mjs';

const IMG_DIGEST = `sha256:${'1'.repeat(64)}`;
const CAND_DIGEST = `sha256:${'2'.repeat(64)}`;
const OTHER_DIGEST = `sha256:${'3'.repeat(64)}`;

function baseRequest(overrides = {}) {
  return {
    idempotencyKey: 'idem-001',
    taskId: 'T-611',
    sessionName: 'sess-alpha_1',
    imageDigest: IMG_DIGEST,
    candidateDigest: CAND_DIGEST,
    approvalId: 'apr-001',
    windowStartUtc: '2027-01-01T10:00:00Z',
    windowEndUtc: '2027-01-01T12:00:00Z',
    blackouts: [{ startUtc: '2027-01-01T11:00:00Z', endUtc: '2027-01-01T11:15:00Z' }],
    findingIds: ['IMP-0242', 'DF-AUD-01'],
    workspaceSubpath: 'packages/core',
    ...overrides,
  };
}

function activeApproval(overrides = {}) {
  return {
    approvalId: 'apr-001',
    taskId: 'T-611',
    status: 'ACTIVE',
    revoked: false,
    expiresAtUtc: '2027-01-01T15:00:00Z',
    candidateDigest: CAND_DIGEST,
    ...overrides,
  };
}

test('T-611 IMP-0242: deny-unknown-fields, finding-ID traversal, session_name & workspacePath override guards', () => {
  assert.deepEqual(EXECUTION_INTENT_STATES, ['pending', 'reconciling', 'admitted', 'needs_attention']);

  const ok = validateStartExecutionRequest(baseRequest());
  assert.equal(ok.ok, true);
  assert.match(ok.requestDigest, /^[0-9a-f]{64}$/);

  // Unknown field denied
  assert.equal(validateStartExecutionRequest(baseRequest({ extraField: true })).code, 'UNKNOWN_START_EXECUTION_FIELD');

  // Arbitrary workspace override denied (both camelCase & snake_case)
  assert.equal(validateStartExecutionRequest(baseRequest({ workspacePath: 'C:\\Windows' })).code, 'ARBITRARY_WORKSPACE_OVERRIDE_FORBIDDEN');
  assert.equal(validateStartExecutionRequest(baseRequest({ workspace_path: '/etc' })).code, 'ARBITRARY_WORKSPACE_OVERRIDE_FORBIDDEN');
  assert.equal(validateStartExecutionRequest(baseRequest({ workspaceSubpath: '../secret' })).code, 'ARBITRARY_WORKSPACE_OVERRIDE_FORBIDDEN');

  // Unpinned image/candidate digests denied
  assert.equal(validateStartExecutionRequest(baseRequest({ imageDigest: 'latest' })).code, 'IMAGE_DIGEST_NOT_PINNED');
  assert.equal(validateStartExecutionRequest(baseRequest({ candidateDigest: 'sha256:short' })).code, 'CANDIDATE_DIGEST_NOT_PINNED');

  // Finding ID traversal blocked (donor bug finding_epistemics.rs)
  assert.equal(sanitizeFindingId('../secret').ok, false);
  assert.equal(sanitizeFindingId('a/b').ok, false);
  assert.equal(sanitizeFindingId('a\\b').ok, false);
  assert.equal(validateStartExecutionRequest(baseRequest({ findingIds: ['../secret'] })).code, 'FINDING_ID_TRAVERSAL_BLOCKED');

  // Session name traversal blocked (donor bug evidence.rs)
  assert.equal(sanitizeSessionName('../escape').ok, false);
  assert.equal(sanitizeSessionName('bad/name').ok, false);
  assert.equal(sanitizeSessionName('good-session.v1').ok, true);
});

test('T-611 IMP-0242: half-open [start,end) window, blackout subtraction, approval binding & CAS state machine', () => {
  const baseArgs = {
    approval: activeApproval(),
    expectedCandidateDigest: CAND_DIGEST,
    windowStartUtc: '2027-01-01T10:00:00Z',
    windowEndUtc: '2027-01-01T12:00:00Z',
    blackouts: [{ startUtc: '2027-01-01T11:00:00Z', endUtc: '2027-01-01T11:15:00Z' }],
  };

  assert.equal(resampleExecutionAdmission({ ...baseArgs, nowUtc: '2027-01-01T10:00:00Z' }).ok, true);
  assert.equal(resampleExecutionAdmission({ ...baseArgs, nowUtc: '2027-01-01T12:00:00Z' }).code, 'OUTSIDE_EXECUTION_WINDOW'); // half-open end excluded
  assert.equal(resampleExecutionAdmission({ ...baseArgs, nowUtc: '2027-01-01T11:05:00Z' }).code, 'IN_BLACKOUT_WINDOW');
  assert.equal(resampleExecutionAdmission({ ...baseArgs, nowUtc: '2027-01-01T11:15:00Z' }).ok, true); // blackout end excluded
  assert.equal(resampleExecutionAdmission({ ...baseArgs, nowUtc: '2027-01-01T10:30:00Z', approval: activeApproval({ revoked: true }) }).code, 'APPROVAL_REVOKED');
  assert.equal(resampleExecutionAdmission({ ...baseArgs, nowUtc: '2027-01-01T10:30:00Z', expectedCandidateDigest: OTHER_DIGEST }).code, 'CANDIDATE_DIGEST_MISMATCH');

  // Strict CAS transitions
  assert.equal(transitionExecutionIntent('pending', 'reconciling').ok, true);
  assert.equal(transitionExecutionIntent('reconciling', 'admitted').ok, true);
  assert.equal(transitionExecutionIntent('reconciling', 'needs_attention').ok, true);
  assert.equal(transitionExecutionIntent('pending', 'admitted').ok, false);
  assert.equal(transitionExecutionIntent('admitted', 'reconciling').ok, false);
  assert.equal(evaluateIdempotentIntent(null, 'abc').outcome, 'NEW');
});

test('T-611 IMP-0242: transactional SQLite admission, immutability triggers, replay vs conflict, manifest & hardlink checks', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-t611-intent-'));
  const dbPath = path.join(tmpDir, 'intents.sqlite');
  const logPath = path.join(tmpDir, 'evidence.jsonl');
  const manPath = path.join(tmpDir, 'evidence.manifest.json');
  const store = openExecutionIntentStore({ dbPath, evidenceLogPath: logPath, manifestPath: manPath });
  try {
    // 1. Admitted intent
    const r1 = store.admitExecutionIntent({
      request: baseRequest(),
      nowUtc: '2027-01-01T10:30:00Z',
      approval: activeApproval(),
      expectedCandidateDigest: CAND_DIGEST,
    });
    assert.equal(r1.ok, true);
    assert.equal(r1.state, 'admitted');
    assert.equal(r1.ordinal, 1);

    // 2. Exact replay succeeds idempotently
    const r2 = store.admitExecutionIntent({
      request: baseRequest(),
      nowUtc: '2027-01-01T10:31:00Z',
      approval: activeApproval(),
      expectedCandidateDigest: CAND_DIGEST,
    });
    assert.equal(r2.outcome, 'EXACT_REPLAY');
    assert.equal(r2.state, 'admitted');

    // 3. Same key with mutated payload -> REQUEST_CONFLICT
    const r3 = store.admitExecutionIntent({
      request: baseRequest({ sessionName: 'different-session' }),
      nowUtc: '2027-01-01T10:32:00Z',
      approval: activeApproval(),
      expectedCandidateDigest: CAND_DIGEST,
    });
    assert.equal(r3.ok, false);
    assert.equal(r3.code, 'REQUEST_CONFLICT');

    // 4. Blackout-window admission lands in needs_attention
    const r4 = store.admitExecutionIntent({
      request: baseRequest({ idempotencyKey: 'idem-002' }),
      nowUtc: '2027-01-01T11:05:00Z',
      approval: activeApproval(),
      expectedCandidateDigest: CAND_DIGEST,
    });
    assert.equal(r4.ok, false);
    assert.equal(r4.state, 'needs_attention');
    assert.equal(r4.code, 'IN_BLACKOUT_WINDOW');

    // 5. SQLite immutability triggers abort UPDATE and DELETE
    assert.throws(() => {
      store.db.prepare("UPDATE execution_evidence_entries SET event_type = 'TAMPERED' WHERE ordinal = 1").run();
    }, /EVIDENCE_IMMUTABLE/);
    assert.throws(() => {
      store.db.prepare('DELETE FROM execution_evidence_entries WHERE ordinal = 1').run();
    }, /EVIDENCE_IMMUTABLE/);

    // 6. Manifest integrity passes cleanly
    assert.equal(store.verifyEvidenceLogIntegrity().ok, true);

    // 7. Donor v10 ordinal > 4096 overflow check
    store.db.prepare(`
      INSERT INTO execution_intents (
        ordinal, idempotency_key, task_id, session_name, request_digest, state,
        reason_code, approval_id, candidate_digest, image_digest, updated_at_utc
      ) VALUES (5000, 'idem-5000', 'T-5000', 'sess-5000', 'deadbeef', 'admitted', 'ADMITTED', 'apr', ?, ?, '2027-01-01T10:00:00Z')
    `).run(CAND_DIGEST, IMG_DIGEST);
    assert.equal(store.getIntent('idem-5000').ordinal, 5000);

    // 8. Tampering evidence log (extra appended line) detected by manifest
    fs.appendFileSync(logPath, '{"tampered":true}\n', 'utf8');
    const tampered = store.verifyEvidenceLogIntegrity();
    assert.equal(tampered.ok, false);
    assert.equal(tampered.code, 'EVIDENCE_LOG_LENGTH_MISMATCH');

    // 9. Truncated line detected
    const orig = fs.readFileSync(logPath, 'utf8');
    fs.writeFileSync(logPath, orig.slice(0, -5), 'utf8');
    assert.equal(store.verifyEvidenceLogIntegrity().code, 'EVIDENCE_LOG_TRUNCATED_LINE');

    // 10. Hardlink check blocks unsafe evidence log
    fs.writeFileSync(logPath, `${JSON.stringify({ clean: true })}\n`, 'utf8');
    const hlPath = path.join(tmpDir, 'evidence-hardlink.jsonl');
    fs.linkSync(logPath, hlPath);
    assert.throws(() => store.appendEvidenceLogSafe({ event: 'should-block', atUtc: '2027-01-01T10:00:00Z' }),
      (err) => err?.code === 'HARDLINK_EVIDENCE_BLOCKED');

    // 11. Live module readiness fail-closed checks (no T-PROBE / NOT_INITIALIZED ok:true)
    const emptyReadiness = evaluateExecutionIntentReadiness('');
    assert.equal(emptyReadiness.ok, false);
    assert.equal(emptyReadiness.code, 'V2_ROOT_NOT_CONFIGURED');
    const uninitDir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-t617-uninit-'));
    try {
      const uninitReadiness = evaluateExecutionIntentReadiness(uninitDir);
      assert.equal(uninitReadiness.ok, false);
      assert.equal(uninitReadiness.initialized, false);
      assert.equal(uninitReadiness.code, 'NOT_INITIALIZED');
      const roMissing = verifyExecutionIntentArtifactsReadOnly({
        dbPath: path.join(uninitDir, 'missing.sqlite'),
        evidenceLogPath: path.join(uninitDir, 'missing.jsonl'),
        manifestPath: path.join(uninitDir, 'missing.manifest.json'),
      });
      assert.equal(roMissing.ok, false);
      assert.equal(roMissing.code, 'NOT_INITIALIZED');

      const orphanLog = path.join(uninitDir, 'orphan.jsonl');
      fs.writeFileSync(orphanLog, '{}\n', 'utf8');
      const roOrphan = verifyExecutionIntentArtifactsReadOnly({
        dbPath: path.join(uninitDir, 'missing.sqlite'),
        evidenceLogPath: orphanLog,
        manifestPath: path.join(uninitDir, 'missing.manifest.json'),
      });
      assert.equal(roOrphan.ok, false);
      assert.equal(roOrphan.code, 'ORPHANED_EVIDENCE_WITHOUT_DB');

      const liveAdmit = runExecutionIntentAdmission(uninitDir, {
        request: baseRequest({ idempotencyKey: 'idem-live-readiness' }),
        nowUtc: '2027-01-01T10:30:00Z',
        approval: activeApproval(),
        expectedCandidateDigest: CAND_DIGEST,
      });
      assert.equal(liveAdmit.ok, true);
      const liveReady = evaluateExecutionIntentReadiness(uninitDir);
      assert.equal(liveReady.ok, true);
      assert.equal(liveReady.initialized, true);
      assert.equal(liveReady.code, 'OK');
    } finally {
      fs.rmSync(uninitDir, { recursive: true, force: true });
    }

    // 12. Codex Round 1 regression locks: digest & approval binding, malformed blackouts, orphaned evidence, append refuses tampered log
    assert.equal(store.admitExecutionIntent({
      request: baseRequest({ idempotencyKey: 'idem-mismatch' }),
      nowUtc: '2027-01-01T10:30:00Z',
      approval: activeApproval(),
      expectedCandidateDigest: OTHER_DIGEST,
    }).code, 'CANDIDATE_DIGEST_MISMATCH');
    assert.equal(store.admitExecutionIntent({
      request: baseRequest({ idempotencyKey: 'idem-aprid' }),
      nowUtc: '2027-01-01T10:30:00Z',
      approval: activeApproval({ approvalId: 'different-approval' }),
      expectedCandidateDigest: CAND_DIGEST,
    }).code, 'APPROVAL_ID_MISMATCH');
    assert.equal(resampleExecutionAdmission({
      ...{
        nowUtc: '2027-01-01T10:30:00Z',
        approval: activeApproval(),
        expectedCandidateDigest: CAND_DIGEST,
        windowStartUtc: '2027-01-01T10:00:00Z',
        windowEndUtc: '2027-01-01T12:00:00Z',
      },
      blackouts: 'not-an-array',
    }).code, 'INVALID_BLACKOUT_LIST');
    assert.throws(() => store.appendEvidenceLogSafe({ event: 'reset-attempt', atUtc: '2027-01-01T10:00:00Z' }),
      (err) => err?.code === 'HARDLINK_EVIDENCE_BLOCKED' || err?.code === 'EVIDENCE_LOG_HASH_MISMATCH' || err?.code === 'EVIDENCE_LOG_LENGTH_MISMATCH');
  } finally {
    store.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('T-617 IMM-13: symlink ancestry & evidence lock stale/live/dead PID recovery guards', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-t617-lock-'));
  try {
    // 1. Symlink/junction ancestry blocked in nested child path (kills parent === cur mutant)
    const realDir = path.join(tmpDir, 'real');
    const nestedDir = path.join(realDir, 'nested');
    fs.mkdirSync(nestedDir, { recursive: true });
    const linkDir = path.join(tmpDir, 'link');
    fs.symlinkSync(realDir, linkDir, process.platform === 'win32' ? 'junction' : 'dir');
    const linkDb = path.join(linkDir, 'nested', 'intents.sqlite');
    const linkLog = path.join(linkDir, 'nested', 'evidence.jsonl');
    const linkMan = path.join(linkDir, 'nested', 'evidence.manifest.json');
    assert.throws(
      () => openExecutionIntentStore({ dbPath: linkDb, evidenceLogPath: linkLog, manifestPath: linkMan }),
      (err) => err?.code === 'SYMLINK_EVIDENCE_BLOCKED',
    );
    const roSymlink = verifyExecutionIntentArtifactsReadOnly({ dbPath: linkDb, evidenceLogPath: linkLog, manifestPath: linkMan });
    assert.equal(roSymlink.ok, false);
    assert.equal(roSymlink.code, 'SYMLINK_EVIDENCE_BLOCKED');

    // 2. Evidence lock recovery: live PID contended, dead PID recovered, malformed fresh contended, malformed exact stale boundary recovered
    let nowMs = 1_800_000_000_000;
    const dbPath = path.join(tmpDir, 'store', 'intents.sqlite');
    const logPath = path.join(tmpDir, 'store', 'evidence.jsonl');
    const manPath = path.join(tmpDir, 'store', 'evidence.manifest.json');
    const lockPath = `${logPath}.lock`;
    const store = openExecutionIntentStore({
      dbPath,
      evidenceLogPath: logPath,
      manifestPath: manPath,
      lockStaleMs: 5_000,
      nowFn: () => nowMs,
    });
    try {
      // Live PID lock must NOT be stolen (kills isPidAlive return true->false mutant)
      fs.writeFileSync(lockPath, `${process.pid}:${nowMs}:foreign\n`, 'utf8');
      assert.throws(
        () => store.syncEvidenceLogFromDb(),
        (err) => err?.code === 'EVIDENCE_LOCK_CONTENDED',
      );
      assert.equal(fs.existsSync(lockPath), true);

      // Fresh empty/malformed lock must NOT be stolen
      fs.writeFileSync(lockPath, '', 'utf8');
      const baseTimeSec = Math.floor(nowMs / 1000);
      fs.utimesSync(lockPath, baseTimeSec, baseTimeSec);
      nowMs = baseTimeSec * 1000 + 4_999;
      assert.throws(
        () => store.syncEvidenceLogFromDb(),
        (err) => err?.code === 'EVIDENCE_LOCK_CONTENDED',
      );

      // Exact stale boundary (mtime + 5000ms) MUST recover lock (kills >= to > mutant)
      nowMs = baseTimeSec * 1000 + 5_000;
      const synced = store.syncEvidenceLogFromDb();
      assert.equal(synced.lineCount, 0);
      assert.equal(fs.existsSync(lockPath), false);

      // Non-empty malformed stale lock MUST recover (kills !raw || !Number.isInteger(ownerPid) -> && mutant)
      fs.writeFileSync(lockPath, 'garbage-owner-token\n', 'utf8');
      fs.utimesSync(lockPath, baseTimeSec, baseTimeSec);
      const syncedMalformed = store.syncEvidenceLogFromDb();
      assert.equal(syncedMalformed.lineCount, 0);
      assert.equal(fs.existsSync(lockPath), false);

      // Dead PID lock MUST recover immediately even if fresh
      fs.writeFileSync(lockPath, `99999999:${nowMs}:dead\n`, 'utf8');
      const syncedDead = store.syncEvidenceLogFromDb();
      assert.equal(syncedDead.lineCount, 0);
      assert.equal(fs.existsSync(lockPath), false);
    } finally {
      store.close();
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
