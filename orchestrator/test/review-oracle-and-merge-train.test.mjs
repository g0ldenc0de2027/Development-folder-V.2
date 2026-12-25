import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  BugOutbox,
  FIVE_ORACLE_STATES,
  evaluateFiveStateOracleResult,
  evaluateL2SecurityAndL3Ui,
  hashPreRunProtectedFiles,
  intakeProposedTest,
  verifyProtectedHashesUnchanged,
} from '../src/verify/sealed-vault.mjs';
import {
  runDiffScopedMutationCheck,
  scanWeakTestsAst,
  verifyRedFirstCheck,
} from '../src/verify/red-first-and-mutation.mjs';
import {
  assertCrossVendorReviewEligible,
  buildAnonymizedReviewBundle,
  computeFiveAxisIndependenceScore,
  evaluateReviewerCalibration,
} from '../src/review/cross-review-engine.mjs';
import { buildTargetedReturnPacket } from '../src/review/targeted-return.mjs';
import { DatabaseSync } from 'node:sqlite';
import {
  MergePermitRegistry,
  assertPrRevisionMatches,
  createDefaultBatchTestRunner,
  inspectPullRequestAntiToctou,
  runBisectingMergeTrain,
} from '../src/merge-train/refinery.mjs';
import { routeDeterministicReaction } from '../src/merge-train/reactions.mjs';

test('T-556: weak checks are evaluated independently in each test body', () => {
  const strict = "test('strict', () => { const r = compute(); assert.ok(r); assert.strictEqual(r.code, 200); });";
  assert.equal(scanWeakTestsAst(strict).clean, true);
  for (const [source, rule] of [
    ["test('weak truthy', () => { const res = compute(); assert.ok(res); });", 'TRUTHY_ONLY'],
    ["test('weak truthy msg', () => { const res = compute(); assert.ok(res, 'exists'); });", 'TRUTHY_ONLY'],
    ["test('opts no assert', { timeout: 1000 }, () => { doWork(); });", 'NO_ASSERTION_BODY'],
    ["test('weak expect', () => { expect(res)." + "toBeTruthy(); });", 'TRUTHY_ONLY'],
    ["test('no assert', () => { const x = doWork(); console.log(x); });", 'NO_ASSERTION_BODY'],
    ["it('nested', async () => { if (ready) { doWork(); } log('} assert(x)'); });", 'NO_ASSERTION_BODY'],
    ['expect(compute()).toBeDefined();', 'TRUTHY_ONLY'],
  ]) {
    for (const input of [source, strict + source]) {
      const result = scanWeakTestsAst(input);
      assert.equal(result.clean, false, input);
      assert.deepEqual(result.findings.map((finding) => finding.rule), [rule], input);
    }
  }
  assert.equal(scanWeakTestsAst("it('nested', () => { if (ready) { doWork(); } expect(compute()).toEqual({}); assert.ok(r); });").clean, true);
});

test('T-280 #1: Sealed Test Vault raw-byte hashing, blind spots, 5-state oracle (SKIP != PASS), Red-First, AST weak-test ban & mutation', (t) => {
  assert.deepEqual(FIVE_ORACLE_STATES, ['PASS', 'FAIL', 'SKIP', 'NOT_COVERED', 'NOT_APPLICABLE']);
  assert.equal(evaluateFiveStateOracleResult({ passedCount: 5, skippedCount: 1 }).status, 'FAIL');
  assert.equal(evaluateFiveStateOracleResult({ passedCount: 5 }).status, 'PASS');
  assert.equal(evaluateFiveStateOracleResult({ notCoveredCount: 1 }).status, 'NOT_COVERED');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 't280-vault-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(tmpDir, 'test'), { recursive: true });
  fs.mkdirSync(path.join(tmpDir, 'src'), { recursive: true });
  fs.writeFileSync(path.join(tmpDir, 'test', 'auth.test.mjs'), 'assert.equal(1, 1);\n', 'utf8');
  fs.writeFileSync(path.join(tmpDir, 'tsconfig.json'), '{"compilerOptions":{"strict":true}}\n', 'utf8');
  fs.writeFileSync(path.join(tmpDir, 'eslint.config.mjs'), 'export default [];\n', 'utf8');
  fs.writeFileSync(path.join(tmpDir, 'pyproject.toml'), '[project]\nname="x"\n', 'utf8');
  fs.writeFileSync(path.join(tmpDir, 'src', 'lib.rs'), '#[cfg(test)]\nmod tests {}\n', 'utf8');

  const baseline = hashPreRunProtectedFiles(
    tmpDir,
    ['test/auth.test.mjs', 'tsconfig.json', 'eslint.config.mjs', 'pyproject.toml', 'src/lib.rs'],
    ['.ignored/secret.test.mjs'],
  );
  assert.equal(baseline.hashes.length, 3);
  assert.equal(baseline.blindSpots.length, 3);
  assert.ok(baseline.blindSpots.every((b) => b.status === 'NOT_COVERED'));

  verifyProtectedHashesUnchanged(tmpDir, baseline.hashes);
  fs.writeFileSync(path.join(tmpDir, 'tsconfig.json'), '{"compilerOptions":{"strict":false}}\n', 'utf8');
  assert.throws(
    () => verifyProtectedHashesUnchanged(tmpDir, baseline.hashes),
    (err) => err.code === 'ERR_PROTECTED_TEST_OR_CONFIG_TAMPERED',
  );

  // Weak-test AST scanner blocks commented assert, assert True, .skip, and empty body
  assert.equal(scanWeakTestsAst('// assert.equal(a, b)\nconst x = 1;').clean, false);
  assert.equal(scanWeakTestsAst('assert True').clean, false);
  assert.equal(scanWeakTestsAst('test.' + 'skip("x", () => {})').clean, false);
  assert.equal(scanWeakTestsAst('test("x", () => {})').clean, false);

  // Red-First blocks test passing already on base_sha
  assert.throws(
    () => verifyRedFirstCheck({ testId: 'tests/proposed/T-1/a.test.mjs', baseRunPassed: true, headRunPassed: true }),
    (err) => err.code === 'ERR_RED_FIRST_VIOLATION',
  );
  assert.throws(
    () => intakeProposedTest({
      testPath: 'tests/proposed/T-280/fix.test.mjs',
      sourceCode: '// assert.equal(1, 2)\ntest("bad", () => {})',
      baseRunPassed: false,
      headRunPassed: true,
      reviewerApproved: true,
    }),
    (err) => err.code === 'ERR_WEAK_TEST_DETECTED',
  );
  const admitted = intakeProposedTest({
    testPath: 'tests/proposed/T-280/fix.test.mjs',
    sourceCode: 'import assert from "node:assert/strict"; test("real", () => { const sum = 2 + 2; assert.equal(sum, 4); });',
    baseRunPassed: false,
    headRunPassed: true,
    baseFailedAssertion: true,
    reviewerApproved: true,
  });
  assert.equal(admitted.accepted, true);
  assert.ok(admitted.sourceSha256);

  assert.throws(
    () => runDiffScopedMutationCheck({ mutants: [{ id: 'm1', inDiff: true, killed: false }], minKilled: 1, throwOnFail: true }),
    (err) => err.code === 'ERR_MUTATION_SURVIVED',
  );
  assert.equal(runDiffScopedMutationCheck({ mutants: [{ id: 'm1', inDiff: true, killed: true }], minKilled: 1 }).passed, true);
});

test('T-280 #2: Cross-Vendor Review blocks self_review/same vendorFamily/low independence, calibrates Rubber-Stamp, and filters noise', () => {
  assert.throws(
    () => assertCrossVendorReviewEligible({
      taskId: 'T-50',
      author: { providerId: 'codex', vendorFamily: 'openai' },
      reviewer: { providerId: 'codex', vendorFamily: 'openai' },
      selfReview: true,
    }),
    (err) => err.code === 'ERR_SELF_REVIEW_FORBIDDEN',
  );
  assert.throws(
    () => assertCrossVendorReviewEligible({
      taskId: 'T-51',
      author: { providerId: 'gpt-api', vendorFamily: 'openai', binaryId: 'api-1' },
      reviewer: { providerId: 'codex', vendorFamily: 'openai', binaryId: 'cli-1' },
      confidentialityLevel: 'C2',
      contextIsolated: true,
    }),
    (err) => err.code === 'ERR_SAME_VENDOR_FAMILY_FORBIDDEN',
  );
  assert.throws(
    () => assertCrossVendorReviewEligible({
      taskId: 'T-52',
      author: { providerId: 'antigravity', vendorFamily: 'google', binaryId: 'shared-bin' },
      reviewer: { providerId: 'codex', vendorFamily: 'openai', binaryId: 'shared-bin' },
      confidentialityLevel: 'C3',
      isLeadAuthored: true,
      contextIsolated: true,
      lineageShared: true, // drops score to 0.75 < 0.85
    }),
    (err) => err.code === 'ERR_INDEPENDENCE_SCORE_TOO_LOW',
  );

  const ok = assertCrossVendorReviewEligible({
    taskId: 'T-52',
    author: { providerId: 'antigravity', vendorFamily: 'google', binaryId: 'cli-g' },
    reviewer: { providerId: 'codex', vendorFamily: 'openai', binaryId: 'cli-o' },
    confidentialityLevel: 'C3',
    isLeadAuthored: true,
    contextIsolated: true,
    lineageShared: false,
  });
  assert.equal(ok.eligibleForTrainQueued, true);
  const scoreRes = computeFiveAxisIndependenceScore({
    author: { providerId: 'a', vendorFamily: 'g', binaryId: 'b1' },
    reviewer: { providerId: 'b', vendorFamily: 'o', binaryId: 'b2' },
    contextIsolated: true,
    lineageShared: false,
  });
  assert.equal(scoreRes.score, 1);
  assert.equal(scoreRes.axes.provider, 1);
  assert.equal(scoreRes.axes.context, 1);
  assert.equal(scoreRes.axes.providerFamily, 1);
  assert.equal(scoreRes.axes.contextIsolation, 1);

  const bundle = buildAnonymizedReviewBundle({ taskId: 'T-52', specText: 'Spec', diff: '+x' });
  assert.equal(bundle.authorChatTranscript, undefined);

  const cal = evaluateReviewerCalibration({ approvals: 19, totalReviews: 19 });
  assert.equal(cal.rubberStampAlert, true);

  const ret = buildTargetedReturnPacket({
    taskId: 'T-52',
    revision: 2,
    passedAc: ['AC-1'],
    findings: [
      { claimId: 'C1', requirementId: 'FR-01', file: 'src/a.mjs', line: 42, evidence: 'Missing null check' },
      { claimId: 'NOISE', file: 'src/a.mjs', evidence: 'Looks weird' }, // missing requirementId & line -> dropped
    ],
  });
  assert.equal(ret.failedFindings.length, 1);
  assert.equal(ret.droppedNoise.length, 1);
});

test('T-280 #3: Refinery bisects 1 bad PR out of 4, checks H/B/M/S + Anti-TOCTOU, Reactions use 0 LLM tokens, and BugOutbox + L2/L3 gates', async () => {
  const prs = [101, 102, 103, 104].map((n) => ({
    prNumber: n,
    headSha: `head-${n}`,
    baseSha: 'base-main',
    mergeResultSha: `merge-${n}`,
    squashSha: `squash-${n}`,
  }));

  const train = await runBisectingMergeTrain({
    prs,
    expectedBaseSha: 'base-main',
    testBatchFn: async (batch) => {
      if (batch.some((p) => p.prNumber === 103)) {
        return { ok: false, reason: 'CONFLICT_IN_PR_103' };
      }
      return { ok: true };
    },
  });
  assert.equal(train.greenCount, 3);
  assert.equal(train.isolatedFaultCount, 1);
  assert.equal(train.rejected[0].prNumber, 103);
  assert.deepEqual(train.permits.map((p) => p.prNumber).sort((a, b) => a - b), [101, 102, 104]);

  // Anti-TOCTOU catches >3000 files, head drift, and previous_filename rename into .github/workflows/
  assert.throws(
    () => inspectPullRequestAntiToctou({
      initialPr: { headSha: 'h1', baseSha: 'b1', changedFilesCount: 3001 },
      refetchedPr: { headSha: 'h1', baseSha: 'b1' },
      files: [],
    }),
    (err) => err.code === 'ERR_PR_FILES_CEILING_EXCEEDED',
  );
  const renameCheck = inspectPullRequestAntiToctou({
    initialPr: { headSha: 'h1', baseSha: 'b1', changedFilesCount: 1 },
    refetchedPr: { headSha: 'h1', baseSha: 'b1' },
    files: [{ filename: 'docs/ci.txt', previous_filename: '.github/workflows/ci.yml' }],
  });
  assert.equal(renameCheck.requiresProtectedReview, true);
  assert.throws(
    () => assertPrRevisionMatches({ expectedHeadSha: 'h1', expectedBaseSha: 'b1', currentHeadSha: 'h2', currentBaseSha: 'b1' }),
    (err) => err.code === 'ERR_PR_REVISION_MISMATCH_BEFORE_MUTATION',
  );

  // One-Shot Merge Permit cannot be replayed
  const registry = new MergePermitRegistry();
  const p101 = train.permits.find((p) => p.prNumber === 101);
  assert.equal(registry.consumeOneShotPermit(p101, { currentHeadSha: 'head-101', currentBaseSha: 'base-main' }).consumed, true);
  assert.throws(
    () => registry.consumeOneShotPermit(p101, { currentHeadSha: 'head-101', currentBaseSha: 'base-main' }),
    (err) => err.code === 'ERR_MERGE_PERMIT_ALREADY_CONSUMED',
  );

  // Deterministic 0-LLM Reactions: TRAIN_QUEUED requires review certificate
  assert.throws(
    () => routeDeterministicReaction({ eventType: 'ci_green_reviewed', runId: 'run-9', ownerAgent: 'codex' }),
    (err) => err.code === 'ERR_TRAIN_ADMISSION_REQUIRES_CROSS_REVIEW',
  );
  const react = routeDeterministicReaction({ eventType: 'ci_failure', runId: 'run-9', ownerAgent: 'codex', branch: 'task/T-103' });
  assert.equal(react.llmTokensUsed, 0);
  assert.equal(react.nextState, 'FIX_REQUIRED');

  // Persisted BugOutbox survives restart and enforces verifier + mergeResultSha + valid severity
  const outboxPath = path.join(os.tmpdir(), `t280-outbox-${Date.now()}.json`);
  const outbox = new BugOutbox({ persistFile: outboxPath });
  const bugId = '11111111-2222-4333-8444-555555555555';
  outbox.createBug({ id: bugId, severity: 'P0', title: 'Race in lock' });
  const reloadedOutbox = new BugOutbox({ persistFile: outboxPath });
  assert.equal(reloadedOutbox.isReleaseBlocked(), true);
  reloadedOutbox.transitionBug(bugId, 'TRIAGED');
  reloadedOutbox.transitionBug(bugId, 'ASSIGNED');
  reloadedOutbox.transitionBug(bugId, 'FIXED');
  assert.throws(
    () => reloadedOutbox.transitionBug(bugId, 'VERIFIED_CLOSED', { callerRole: 'worker', mergeResultSha: 'a'.repeat(40) }),
    (err) => err.code === 'ERR_BUG_CLOSE_REQUIRES_VERIFIER_AND_MERGE_SHA',
  );
  reloadedOutbox.transitionBug(bugId, 'VERIFIED_CLOSED', { callerRole: 'verifier', mergeResultSha: 'a'.repeat(40) });
  assert.equal(reloadedOutbox.isReleaseBlocked(), false);
  fs.rmSync(outboxPath, { force: true });

  // Weak-test scanner catches computed skip, empty function(){}, tautology 1===1, and malformed oracle counts
  assert.equal(scanWeakTestsAst('test["skip"]("x", () => {})').clean, false);
  assert.equal(scanWeakTestsAst('test("x", () => { const a = obj["foo"](); expect(a).toBe(1); })').clean, true);
  assert.equal(scanWeakTestsAst('test("x", function () {})').clean, false);
  assert.equal(scanWeakTestsAst('assert.equal(1, 1)').clean, false);
  assert.equal(evaluateFiveStateOracleResult({ passedCount: 5, skippedCount: -1 }).status, 'NOT_COVERED');

  const l2l3Empty = evaluateL2SecurityAndL3Ui({ syftSbom: {} });
  assert.equal(l2l3Empty.l2Status, 'NOT_RUN');
  assert.equal(l2l3Empty.l3Status, 'NOT_RUN');
  assert.equal(l2l3Empty.releaseAllowed, false);

  const l2l3 = evaluateL2SecurityAndL3Ui({
    syftSbom: { spdxVersion: 'SPDX-2.3', packages: [{ name: 'df-app' }] },
    trivyFindings: [],
    playwrightWcagViolations: [],
    themesChecked: 18,
    localesChecked: 10
  });
  assert.equal(l2l3.releaseAllowed, true);
});

test('T-555: MergePermitRegistry persists consumed permits in SQLite across instances & createDefaultBatchTestRunner normalizes failures', async () => {
  const db = new DatabaseSync(':memory:');
  try {
    const r1 = new MergePermitRegistry({ db });
    const permit = { permitId: 'MTP-persist-1', oneShot: true, headSha: 'a'.repeat(40), baseSha: 'b'.repeat(40) };
    const first = r1.consumeOneShotPermit(permit, { currentHeadSha: permit.headSha, currentBaseSha: permit.baseSha });
    assert.equal(first.consumed, true);
    assert.equal(first.persisted, true);

    // Simulate process restart with a brand new registry instance reading the same SQLite DB
    const r2 = new MergePermitRegistry({ db });
    assert.throws(
      () => r2.consumeOneShotPermit(permit, { currentHeadSha: permit.headSha, currentBaseSha: permit.baseSha }),
      (err) => err.code === 'ERR_MERGE_PERMIT_ALREADY_CONSUMED',
    );
  } finally {
    db.close();
  }

  const okRunner = createDefaultBatchTestRunner(async () => ({ exitCode: 0 }));
  assert.deepEqual(await okRunner([{ prNumber: 1 }]), { ok: true });
  const failRunner = createDefaultBatchTestRunner(async () => { throw new Error('BOOM'); });
  assert.deepEqual(await failRunner([{ prNumber: 1 }]), { ok: false, reason: 'BOOM' });
  const boolRunner = createDefaultBatchTestRunner(async () => false);
  assert.deepEqual(await boolRunner([{ prNumber: 1 }]), { ok: false, reason: 'BATCH_TEST_FAILED' });
  const explicitFailRunner = createDefaultBatchTestRunner(async () => ({ ok: false, exitCode: 0, reason: 'EXPLICIT_FAIL' }));
  assert.deepEqual(await explicitFailRunner([{ prNumber: 1 }]), { ok: false, reason: 'EXPLICIT_FAIL' });
});
