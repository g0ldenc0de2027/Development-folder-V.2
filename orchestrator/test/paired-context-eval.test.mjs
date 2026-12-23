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

function checkHold(runs, decision) {
  const result = evaluatePairedContextRuns(runs);
  assert.equal(result.autonomyEligible, false);
  assert.equal(result.status, 'INSUFFICIENT_FOR_AUTONOMY');
  assert.equal(result.decision, decision);
  return result;
}

test('E02: one scored failure cannot qualify 30 costly failures', () => {
  const runs = Array.from({ length: 30 }, (_, i) => makeRun(i + 1, {
    baseline: { passed: false },
    candidate: { passed: false, costUsd: 1.40, humanReworkMinutes: 605, substrateScore: i ? undefined : 1 },
  }));
  const result = checkHold(runs, 'HOLD_INCOMPLETE_SUBSTRATE_COVERAGE');
  assert.equal(result.substrateScoredCount, 1);
  assert.equal(result.substrateCoverage, 0.0333);
  assert.equal(result.costDeltaUsd, 30);
  assert.equal(result.humanReworkDeltaMinutes, 18000);
});

test('E02: 29 scored candidates out of 30 are insufficient', () => {
  const runs = Array.from({ length: 30 }, (_, i) => makeRun(i + 1));
  delete runs[0].candidate.substrateScore;
  const result = checkHold(runs, 'HOLD_INCOMPLETE_SUBSTRATE_COVERAGE');
  assert.equal(result.substrateScoredCount, 29);
  assert.equal(result.substrateCoverage, 0.9667);
});

test('E02: duplicate task IDs ignore case and surrounding whitespace', () => {
  const runs = Array.from({ length: 30 }, (_, i) => makeRun(i + 1));
  runs[1].taskId = ' t-1 ';
  assert.equal(checkHold(runs, 'HOLD_DUPLICATE_TASKS').duplicateTaskCount, 1);
});

test('E02: equal 50% pass rates are too low', () => {
  const runs = Array.from({ length: 30 }, (_, i) => makeRun(i + 1, {
    baseline: { passed: i < 15 }, candidate: { passed: i < 15 },
  }));
  assert.equal(checkHold(runs, 'HOLD_LOW_PASS_RATE').passRateDelta, 0);
});

test('E02: total cost increase of USD 0.50 blocks promotion', () => {
  const runs = Array.from({ length: 30 }, (_, i) => makeRun(i + 1, { candidate: { costUsd: i ? 0.40 : 0.90 } }));
  assert.equal(checkHold(runs, 'HOLD_COST_REGRESSION').costDeltaUsd, 0.50);
});

test('E02: six additional rework minutes per run block promotion', () => {
  const runs = Array.from({ length: 30 }, (_, i) => makeRun(i + 1, { candidate: { humanReworkMinutes: 11 } }));
  assert.equal(checkHold(runs, 'HOLD_REWORK_REGRESSION').humanReworkDeltaMinutes, 180);
});
