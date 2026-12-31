import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { computeSecretSafeTaskFingerprint } from '../src/core/wave-a-economy-cache.mjs';
import { deriveDeterministicChildWorkflowId, evaluateReplaySafeEnqueue } from '../src/core/wave-c-cockpit-durable.mjs';
import { resolvePricingRate } from '../src/core/telemetry-collector.mjs';
import { getToolConfirmedActions } from '../src/core/tool-auth-policy.mjs';
import { evaluateSharedKbPromotionGates } from '../src/core/improvement-journal-logic.mjs';
import { readAutoCalibrateSummary } from '../src/core/auto-calibrate-telemetry.mjs';

const CC_ROOT = path.resolve(import.meta.dirname, '..');

test('T-599 wave-a Outputs strategy requires output digests and differentiates them', () => {
  const missing = computeSecretSafeTaskFingerprint({
    taskId: 'build',
    depStates: [{ target: 'gen', type: 'required', cacheStrategy: 'Outputs', state: 'Passed' }],
  });
  assert.equal(missing.cacheable, false);
  assert.ok(missing.uncacheableReasons.includes('DEP_OUTPUTS_DIGEST_MISSING:gen'));

  const fp1 = computeSecretSafeTaskFingerprint({
    taskId: 'build',
    depStates: [{ target: 'gen', type: 'required', cacheStrategy: 'Outputs', state: 'Passed', outputDigests: ['sha-a'] }],
  });
  const fp2 = computeSecretSafeTaskFingerprint({
    taskId: 'build',
    depStates: [{ target: 'gen', type: 'required', cacheStrategy: 'Outputs', state: 'Passed', outputDigests: ['sha-b'] }],
  });
  assert.equal(fp1.cacheable, true);
  assert.equal(fp2.cacheable, true);
  assert.notEqual(fp1.fingerprint, fp2.fingerprint);
});

test('T-599 wave-c replay rejects bad deadlineMs and mismatched childWorkflowId', () => {
  const expectedId = deriveDeterministicChildWorkflowId({ parentWorkflowId: 'wf-1', stepSeq: 2 });
  const badId = evaluateReplaySafeEnqueue({
    requestedName: 'runChild',
    parentWorkflowId: 'wf-1',
    stepSeq: 2,
    recordedStep: { functionName: 'runChild', childWorkflowId: 'wf-child-tampered', deadlineMs: 1000 },
  });
  assert.equal(badId.ok, false);
  assert.equal(badId.errorCode, 'REPLAY_CHILD_WORKFLOW_ID_MISMATCH');

  const badDeadline = evaluateReplaySafeEnqueue({
    requestedName: 'runChild',
    expectedChildWorkflowId: expectedId,
    recordedStep: { functionName: 'runChild', childWorkflowId: expectedId, deadlineMs: -5 },
  });
  assert.equal(badDeadline.ok, false);
  assert.equal(badDeadline.errorCode, 'INVALID_REPLAY_DEADLINE_MS');

  const good = evaluateReplaySafeEnqueue({
    requestedName: 'runChild',
    expectedChildWorkflowId: expectedId,
    recordedStep: { functionName: 'runChild', childWorkflowId: expectedId, deadlineMs: 5000 },
  });
  assert.equal(good.ok, true);
  assert.equal(good.replayed, true);
  assert.equal(good.childWorkflowId, expectedId);
});

test('T-599 pricing-catalog matches gpt-6.3-astra, gpt-6-luna, k3.2-flash, and Antigravity labels', async () => {
  const catalog = JSON.parse(await fs.readFile(path.join(CC_ROOT, 'pricing-catalog.json'), 'utf8'));
  const cases = [
    ['codex', 'gpt-6.3-astra', 'codex:gpt-6.3-astra'],
    ['codex', 'gpt-6-luna', 'codex:gpt-6-luna'],
    ['kimi', 'kimi-code/k3.2-flash', 'kimi:kimi-code/k3.2-flash'],
    ['antigravity', 'Gemini Neon (High)', 'antigravity:gemini-4-neon'],
    ['antigravity', 'Gemini Carbon (Medium)', 'antigravity:gemini-4-carbon'],
    ['antigravity', 'Gemini Helium (Low)', 'antigravity:gemini-4-helium'],
    ['antigravity', 'Orchestrator (Neon)', 'antigravity:orchestrator'],
  ];
  for (const [providerId, modelId, expectedKey] of cases) {
    const r = resolvePricingRate({ providerId, modelId, pricingCatalog: catalog });
    assert.equal(r.rateSource, 'reference_catalog', `Expected exact catalog rate for ${providerId}:${modelId}, got ${r.rateSource}`);
    assert.equal(r.key, expectedKey);
  }
  const fb = resolvePricingRate({ providerId: 'codex', modelId: 'unknown-future-model', pricingCatalog: catalog });
  assert.equal(fb.rateSource, 'provider_fallback');
});

test('T-599 multi-action confirmed actions and stronger IJ G3 gate', () => {
  assert.ok(getToolConfirmedActions('app_wave_action').includes('emergency_stop_all'));
  assert.ok(getToolConfirmedActions('app_improvement_journal_action').includes('promote_to_shared_kb'));
  assert.ok(getToolConfirmedActions('app_cache_engine_action').includes('clear_local_cache'));

  const weak = evaluateSharedKbPromotionGates({
    title: 'Missing guard validation in parser',
    description: 'Needs stronger guard verification',
    severity: 'P1',
    status: 'fixed',
    guardTest: 'abcd',
  });
  assert.equal(weak.eligible, false);
  assert.ok(weak.failedGates.includes('G3_VERIFIED_FIX'));

  const strong = evaluateSharedKbPromotionGates({
    title: 'Missing guard validation in parser',
    description: 'Needs stronger guard verification',
    severity: 'P1',
    status: 'fixed',
    guardTest: 'control-center/test/parser.test.mjs',
  });
  assert.equal(strong.eligible, true);
});

test('T-599 auto-calibrate telemetry aggregates via SQL and counts JSONL in chunks', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'df-t599-ac-'));
  try {
    const dbPath = path.join(tmp, 'memory.sqlite');
    const db = new DatabaseSync(dbPath);
    try {
      db.exec(`
        CREATE TABLE instincts (
          id TEXT PRIMARY KEY, fingerprint TEXT, scope TEXT, category TEXT, stage TEXT,
          blocked INTEGER, confidence REAL, hits INTEGER, prevented_count INTEGER,
          false_positive_count INTEGER, token_cost REAL, trigger_text TEXT, guard_text TEXT
        );
        CREATE TABLE attempt_breakers (scope TEXT, fingerprint TEXT, status TEXT);
        INSERT INTO instincts VALUES
          ('i1','f1','global','tool','ACTIVE',0,0.9,2,5,0,40,'err1','fix1'),
          ('i2','f2','global','tool','QUARANTINE',1,0.5,1,0,1,20,'err2','fix2');
        INSERT INTO attempt_breakers VALUES ('global','f1','TRIPPED');
      `);
    } finally {
      db.close();
    }
    await fs.writeFile(path.join(tmp, 'episodes.jsonl'), '{"a":1}\n\n   \n{"a":2}\n', 'utf8');
    await fs.writeFile(path.join(tmp, 'pending.jsonl'), '{"p":1}\n{"p":2}\n{"p":3}', 'utf8');

    const s = readAutoCalibrateSummary({ dbPath, topLimit: 5 });
    assert.equal(s.available, true);
    assert.equal(s.totalInstincts, 2);
    assert.equal(s.stages.ACTIVE, 1);
    assert.equal(s.stages.QUARANTINE, 1);
    assert.equal(s.blockedCount, 1);
    assert.equal(s.totalHits, 3);
    assert.equal(s.totalPrevented, 5);
    assert.equal(s.trippedBreakersCount, 1);
    assert.equal(s.episodesCount, 2);
    assert.equal(s.pendingCount, 3);
    assert.equal(s.topInstincts.length, 1);
    assert.equal(s.topInstincts[0].id, 'i1');
    assert.equal(typeof s.walMayBeStale, 'boolean');
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});
