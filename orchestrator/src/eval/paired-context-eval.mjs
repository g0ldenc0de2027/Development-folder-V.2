function toFiniteNumber(value, label) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new TypeError(`PAIRED_EVAL_INVALID_NUMBER: ${label}`);
  }
  return value;
}

function normalizeArm(arm, runId, armName) {
  if (!arm || typeof arm !== 'object') {
    throw new TypeError(`PAIRED_EVAL_INVALID_ARM: ${runId}.${armName}`);
  }
  const constraintsTotal = toFiniteNumber(arm.constraintsTotal, `${runId}.${armName}.constraintsTotal`);
  const constraintsKept = toFiniteNumber(arm.constraintsKept, `${runId}.${armName}.constraintsKept`);
  if (constraintsTotal < 0 || constraintsKept < 0 || constraintsKept > constraintsTotal) {
    throw new RangeError(`PAIRED_EVAL_INVALID_CONSTRAINTS: ${runId}.${armName}`);
  }
  const costUsd = toFiniteNumber(arm.costUsd, `${runId}.${armName}.costUsd`);
  const humanReworkMinutes = toFiniteNumber(arm.humanReworkMinutes, `${runId}.${armName}.humanReworkMinutes`);
  if (costUsd < 0) throw new RangeError(`PAIRED_EVAL_NEGATIVE_COST: ${runId}.${armName}.costUsd`);
  if (humanReworkMinutes < 0) throw new RangeError(`PAIRED_EVAL_NEGATIVE_REWORK: ${runId}.${armName}.humanReworkMinutes`);
  const substrateScore = arm.substrateScore === undefined
    ? null
    : toFiniteNumber(arm.substrateScore, `${runId}.${armName}.substrateScore`);
  if (substrateScore !== null && (substrateScore < 0 || substrateScore > 1)) {
    throw new RangeError(`PAIRED_EVAL_INVALID_SUBSTRATE: ${runId}.${armName}.substrateScore`);
  }
  return {
    passed: Boolean(arm.passed),
    constraintsKept,
    constraintsTotal,
    costUsd,
    humanReworkMinutes,
    substrateScore,
  };
}

/**
 * Evaluate paired baseline vs candidate runs for context/autonomy promotions.
 * Enforces A23 fail-closed constraint loss rejection, synthetic run exclusion,
 * sample-size/substrate readiness gates, and strictly separated USD vs human minutes.
 */
export function evaluatePairedContextRuns(runs, options = {}) {
  if (!Array.isArray(runs)) {
    throw new TypeError('PAIRED_EVAL_RUNS_NOT_ARRAY');
  }
  const calibratingBelow = Number.isInteger(options.calibratingBelow) ? options.calibratingBelow : 15;
  const minSamples = Number.isInteger(options.minSamples) ? options.minSamples : 30;
  const minSubstrate = typeof options.minSubstrate === 'number' && Number.isFinite(options.minSubstrate)
    ? options.minSubstrate
    : 0.70;

  let syntheticExcludedCount = 0;
  const realRuns = [];
  for (let i = 0; i < runs.length; i += 1) {
    const run = runs[i];
    if (!run || typeof run !== 'object') {
      throw new TypeError(`PAIRED_EVAL_INVALID_RUN: index ${i}`);
    }
    if (run.synthetic === true) {
      syntheticExcludedCount += 1;
      continue;
    }
    const id = typeof run.id === 'string' && run.id.trim() ? run.id.trim() : `run-${i + 1}`;
    const baseline = normalizeArm(run.baseline, id, 'baseline');
    const candidate = normalizeArm(run.candidate, id, 'candidate');
    realRuns.push({
      id,
      taskId: typeof run.taskId === 'string' ? run.taskId : null,
      baseline,
      candidate,
    });
  }

  const n = realRuns.length;
  let baselinePassed = 0;
  let candidatePassed = 0;
  let costDeltaUsd = 0;
  let humanReworkDeltaMinutes = 0;
  const substrateValues = [];
  const constraintRegressions = [];

  for (const run of realRuns) {
    if (run.baseline.passed) baselinePassed += 1;
    if (run.candidate.passed) candidatePassed += 1;
    costDeltaUsd += run.candidate.costUsd - run.baseline.costUsd;
    humanReworkDeltaMinutes += run.candidate.humanReworkMinutes - run.baseline.humanReworkMinutes;

    const sVal = run.candidate.substrateScore;
    if (sVal !== null) substrateValues.push(sVal);

    const baselinePerfect = run.baseline.constraintsKept === run.baseline.constraintsTotal;
    const lostRelative = run.candidate.constraintsKept < run.baseline.constraintsKept;
    const lostAbsolute = baselinePerfect && run.candidate.constraintsKept < run.candidate.constraintsTotal;
    if (lostRelative || lostAbsolute) {
      constraintRegressions.push({
        runId: run.id,
        taskId: run.taskId,
        baselineKept: run.baseline.constraintsKept,
        candidateKept: run.candidate.constraintsKept,
        constraintsTotal: run.candidate.constraintsTotal,
      });
    }
  }

  const baselinePassRate = n > 0 ? Number((baselinePassed / n).toFixed(4)) : 0;
  const candidatePassRate = n > 0 ? Number((candidatePassed / n).toFixed(4)) : 0;
  const passRateDelta = Number((candidatePassRate - baselinePassRate).toFixed(4));
  const meanSubstrateScore = substrateValues.length > 0
    ? Number((substrateValues.reduce((acc, v) => acc + v, 0) / substrateValues.length).toFixed(4))
    : null;

  const reasons = [];
  let status = 'ELIGIBLE_FOR_AUTONOMY';
  let decision = 'PROMOTE_CANDIDATE';
  let autonomyEligible = true;

  if (constraintRegressions.length > 0) {
    status = 'REJECTED_CONSTRAINT_LOSS';
    decision = 'REJECT_CONSTRAINT_LOSS';
    autonomyEligible = false;
    reasons.push(`Constraint loss detected on ${constraintRegressions.length} real run(s) (A23 fail-closed).`);
  } else if (n < calibratingBelow) {
    status = 'CALIBRATING';
    decision = 'HOLD_CALIBRATING';
    autonomyEligible = false;
    reasons.push(`Real sample size n=${n} is below calibrating threshold (${calibratingBelow}).`);
  } else if (n < minSamples) {
    status = 'INSUFFICIENT_FOR_AUTONOMY';
    decision = 'HOLD_INSUFFICIENT_SAMPLES';
    autonomyEligible = false;
    reasons.push(`Real sample size n=${n} is below autonomy threshold (${minSamples}).`);
  } else if (meanSubstrateScore === null || meanSubstrateScore < minSubstrate) {
    status = 'INSUFFICIENT_FOR_AUTONOMY';
    decision = 'HOLD_LOW_SUBSTRATE';
    autonomyEligible = false;
    reasons.push(`Mean substrate score (${meanSubstrateScore ?? 'null'}) is below ${minSubstrate}.`);
  } else if (passRateDelta < 0) {
    status = 'INSUFFICIENT_FOR_AUTONOMY';
    decision = 'HOLD_PASS_RATE_REGRESSION';
    autonomyEligible = false;
    reasons.push(`Candidate pass rate dropped by ${passRateDelta}.`);
  } else {
    reasons.push(`Eligible: n=${n} real runs, substrate=${meanSubstrateScore}, zero constraint regressions.`);
  }

  return {
    schemaVersion: 1,
    status,
    decision,
    autonomyEligible,
    realSampleSize: n,
    syntheticExcludedCount,
    baselinePassRate,
    candidatePassRate,
    passRateDelta,
    meanSubstrateScore,
    costDeltaUsd: Number(costDeltaUsd.toFixed(6)),
    humanReworkDeltaMinutes: Number(humanReworkDeltaMinutes.toFixed(2)),
    constraintRegressions,
    reasons,
  };
}
