import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluatePairedContextRuns } from '../src/eval/paired-context-eval.mjs';

function makeRun(idx, overrides = {}) {
  return {
    id: `run-${idx}`,
    taskId: `T-${idx}`,
    synthetic: false,
    baseline: {
      passed: true,
      constraintsKept: 4,
      constraintsTotal: 4,
      costUsd: 0.40,
      humanReworkMinutes: 5,
      substrateScore: 0.85,
      ...(overrides.baseline || {}),
    },
    candidate: {
      passed: true,
      constraintsKept: 4,
      constraintsTotal: 4,
      costUsd: 0.25,
      humanReworkMinutes: 8,
      substrateScore: 0.85,
      ...(overrides.candidate || {}),
    },
    ...('synthetic' in overrides ? { synthetic: overrides.synthetic } : {}),
  };
}

test('P12: synthetic runs are excluded from realSampleSize and calibration gates', () => {
  const runs = [
    ...Array.from({ length: 40 }, (_, i) => makeRun(i + 1, { synthetic: true })),
    ...Array.from({ length: 10 }, (_, i) => makeRun(i + 100, { synthetic: false })),
  ];
  const res = evaluatePairedContextRuns(runs);
  assert.equal(res.realSampleSize, 10);
  assert.equal(res.syntheticExcludedCount, 40);
  assert.equal(res.status, 'CALIBRATING');
  assert.equal(res.autonomyEligible, false);
});

test('P12: n=20 real runs reports INSUFFICIENT_FOR_AUTONOMY', () => {
  const runs = Array.from({ length: 20 }, (_, i) => makeRun(i + 1));
  const res = evaluatePairedContextRuns(runs);
  assert.equal(res.realSampleSize, 20);
  assert.equal(res.status, 'INSUFFICIENT_FOR_AUTONOMY');
  assert.equal(res.autonomyEligible, false);
});

test('P12: n=30 real runs with substrate < 0.70 reports INSUFFICIENT_FOR_AUTONOMY', () => {
  const runs = Array.from({ length: 30 }, (_, i) => makeRun(i + 1, { candidate: { substrateScore: 0.65 } }));
  const res = evaluatePairedContextRuns(runs);
  assert.equal(res.realSampleSize, 30);
  assert.equal(res.meanSubstrateScore, 0.65);
  assert.equal(res.status, 'INSUFFICIENT_FOR_AUTONOMY');
  assert.equal(res.autonomyEligible, false);
});

test('P12 (A23): single constraint regression triggers REJECT_CONSTRAINT_LOSS despite USD savings', () => {
  const runs = Array.from({ length: 30 }, (_, i) => (
    i === 7
      ? makeRun(i + 1, { candidate: { constraintsKept: 3, costUsd: 0.01 } })
      : makeRun(i + 1)
  ));
  const res = evaluatePairedContextRuns(runs);
  assert.equal(res.decision, 'REJECT_CONSTRAINT_LOSS');
  assert.equal(res.autonomyEligible, false);
  assert.equal(res.constraintRegressions.length, 1);
  assert.equal(res.constraintRegressions[0].runId, 'run-8');
});

test('P12: n=30 clean runs eligible and keeps USD vs rework minutes strictly separate', () => {
  const runs = Array.from({ length: 30 }, (_, i) => makeRun(i + 1));
  const res = evaluatePairedContextRuns(runs);
  assert.equal(res.status, 'ELIGIBLE_FOR_AUTONOMY');
  assert.equal(res.decision, 'PROMOTE_CANDIDATE');
  assert.equal(res.autonomyEligible, true);
  assert.equal(res.costDeltaUsd, -4.5);
  assert.equal(res.humanReworkDeltaMinutes, 90);
  assert.equal(Object.hasOwn(res, 'blendedCost'), false);
});
