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

  const minSubstrateCoverage = typeof options.minSubstrateCoverage === 'number' && Number.isFinite(options.minSubstrateCoverage)
    ? options.minSubstrateCoverage : 1.0;
  const minCandidatePassRate = typeof options.minCandidatePassRate === 'number' && Number.isFinite(options.minCandidatePassRate)
    ? options.minCandidatePassRate : 0.80;
  const maxCostDeltaUsd = typeof options.maxCostDeltaUsd === 'number' && Number.isFinite(options.maxCostDeltaUsd)
    ? options.maxCostDeltaUsd : 0;
  const maxHumanReworkDeltaPerRunMinutes = typeof options.maxHumanReworkDeltaPerRunMinutes === 'number' && Number.isFinite(options.maxHumanReworkDeltaPerRunMinutes)
    ? options.maxHumanReworkDeltaPerRunMinutes : 5;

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

  const seenTaskIds = new Set();
  let duplicateTaskCount = 0;
  let missingTaskIdCount = 0;
  let costDeltaMicroUsd = 0;
  let humanReworkDeltaHundredths = 0;
  for (const run of realRuns) {
    if (run.taskId === null || !run.taskId.trim()) {
      missingTaskIdCount += 1;
    } else {
      const key = run.taskId.trim().toLowerCase();
      if (seenTaskIds.has(key)) duplicateTaskCount += 1;
      seenTaskIds.add(key);
    }
    if (run.baseline.passed) baselinePassed += 1;
    if (run.candidate.passed) candidatePassed += 1;
    costDeltaMicroUsd += Math.round((run.candidate.costUsd - run.baseline.costUsd) * 1e6);
    humanReworkDeltaHundredths += Math.round((run.candidate.humanReworkMinutes - run.baseline.humanReworkMinutes) * 100);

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

  costDeltaUsd = costDeltaMicroUsd / 1e6;
  humanReworkDeltaMinutes = humanReworkDeltaHundredths / 100;
  const substrateScoredCount = substrateValues.length;
  const rawSubstrateCoverage = n > 0 ? substrateScoredCount / n : 0;
  const substrateCoverage = n > 0 ? Number(rawSubstrateCoverage.toFixed(4)) : 0;
  const rawBaselinePassRate = n > 0 ? baselinePassed / n : 0;
  const rawCandidatePassRate = n > 0 ? candidatePassed / n : 0;
  const rawPassRateDelta = n > 0 ? (candidatePassed - baselinePassed) / n : 0;
  const baselinePassRate = n > 0 ? Number(rawBaselinePassRate.toFixed(4)) : 0;
  const candidatePassRate = n > 0 ? Number(rawCandidatePassRate.toFixed(4)) : 0;
  const passRateDelta = Number(rawPassRateDelta.toFixed(4));
  const rawMeanSubstrateScore = substrateValues.length > 0
    ? substrateValues.reduce((acc, v) => acc + v, 0) / substrateValues.length
    : null;
  const meanSubstrateScore = rawMeanSubstrateScore !== null
    ? Number(rawMeanSubstrateScore.toFixed(4))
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
  } else if (missingTaskIdCount > 0) {
    status = 'INSUFFICIENT_FOR_AUTONOMY';
    decision = 'HOLD_MISSING_TASK_ID';
    autonomyEligible = false;
    reasons.push(`Missing task IDs on ${missingTaskIdCount} real run(s).`);
  } else if (duplicateTaskCount > 0) {
    status = 'INSUFFICIENT_FOR_AUTONOMY';
    decision = 'HOLD_DUPLICATE_TASKS';
    autonomyEligible = false;
    reasons.push(`Repeated task IDs: ${duplicateTaskCount}.`);
  } else if (rawSubstrateCoverage + 1e-12 < minSubstrateCoverage) {
    status = 'INSUFFICIENT_FOR_AUTONOMY';
    decision = 'HOLD_INCOMPLETE_SUBSTRATE_COVERAGE';
    autonomyEligible = false;
    reasons.push(`Substrate coverage ${substrateCoverage} is below ${minSubstrateCoverage}.`);
  } else if (rawMeanSubstrateScore === null || rawMeanSubstrateScore + 1e-12 < minSubstrate) {
    status = 'INSUFFICIENT_FOR_AUTONOMY';
    decision = 'HOLD_LOW_SUBSTRATE';
    autonomyEligible = false;
    reasons.push(`Mean substrate score (${meanSubstrateScore ?? 'null'}) is below ${minSubstrate}.`);
  } else if (rawCandidatePassRate + 1e-12 < minCandidatePassRate) {
    status = 'INSUFFICIENT_FOR_AUTONOMY';
    decision = 'HOLD_LOW_PASS_RATE';
    autonomyEligible = false;
    reasons.push(`Candidate pass rate ${candidatePassRate} is below ${minCandidatePassRate}.`);
  } else if (candidatePassed < baselinePassed) {
    status = 'INSUFFICIENT_FOR_AUTONOMY';
    decision = 'HOLD_PASS_RATE_REGRESSION';
    autonomyEligible = false;
    reasons.push(`Candidate pass rate dropped by ${passRateDelta}.`);
  } else if (costDeltaUsd > maxCostDeltaUsd + 1e-9) {
    status = 'INSUFFICIENT_FOR_AUTONOMY';
    decision = 'HOLD_COST_REGRESSION';
    autonomyEligible = false;
    reasons.push(`Cost increase exceeds ${maxCostDeltaUsd} USD.`);
  } else if (n > 0 && humanReworkDeltaMinutes / n > maxHumanReworkDeltaPerRunMinutes + 1e-9) {
    status = 'INSUFFICIENT_FOR_AUTONOMY';
    decision = 'HOLD_REWORK_REGRESSION';
    autonomyEligible = false;
    reasons.push(`Additional rework exceeds ${maxHumanReworkDeltaPerRunMinutes} minutes per run.`);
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
    substrateScoredCount,
    substrateCoverage,
    duplicateTaskCount,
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
