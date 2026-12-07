import { ArbiterError } from '../ledger/db.mjs';

export const TWELVE_SRE_STOP_RULES = Object.freeze([
  'SR-01_REPEATED_ERROR_FINGERPRINT_X5',
  'SR-02_DIFF_OSCILLATION_ABA',
  'SR-03_BUDGET_PRESSURE_LOW_AC',
  'SR-04_ZERO_PROGRESS_8_STEPS',
  'SR-05_TOOL_FAILURE_ABOVE_20PCT',
  'SR-06_HARD_SILENCE_45M',
  'SR-07_CONTEXT_OVERFLOW_85PCT',
  'SR-08_STUCK_X4_ACTION_OBS',
  'SR-09_RETRY_STORM_STOP_EPOCH',
  'SR-10_RUBBER_STAMP_ABOVE_95PCT',
  'SR-11_BILLING_DRIFT_ABOVE_3PCT',
  'SR-12_UNVERIFIED_EXTERNAL_EFFECT',
]);

export function evaluateTwelveSreStopRules(signals = {}) {
  const triggered = [];
  if (signals.errorFingerprintCount >= 5) triggered.push('SR-01_REPEATED_ERROR_FINGERPRINT_X5');
  if (signals.diffOscillationPairs >= 2) triggered.push('SR-02_DIFF_OSCILLATION_ABA');
  if (signals.budgetPressure > 0.60 && signals.acCompletedRatio < 0.50) triggered.push('SR-03_BUDGET_PRESSURE_LOW_AC');
  if (signals.stepsSinceProgress >= 8) triggered.push('SR-04_ZERO_PROGRESS_8_STEPS');
  if (signals.toolFailureRate > 0.20) triggered.push('SR-05_TOOL_FAILURE_ABOVE_20PCT');
  if (signals.silentMinutes >= 45) triggered.push('SR-06_HARD_SILENCE_45M');
  if (signals.contextUsageRatio > 0.85) triggered.push('SR-07_CONTEXT_OVERFLOW_85PCT');
  if (signals.stuckPairRepeats >= 4) triggered.push('SR-08_STUCK_X4_ACTION_OBS');
  if (signals.retryStormDetected) triggered.push('SR-09_RETRY_STORM_STOP_EPOCH');
  if (signals.reviewerApprovalRate > 0.95 && signals.reviewsCount >= 10) triggered.push('SR-10_RUBBER_STAMP_ABOVE_95PCT');
  if (signals.billingDriftRatio > 0.03) triggered.push('SR-11_BILLING_DRIFT_ABOVE_3PCT');
  if (signals.unverifiedExternalEffect) triggered.push('SR-12_UNVERIFIED_EXTERNAL_EFFECT');

  for (const r of triggered) {
    if (!TWELVE_SRE_STOP_RULES.includes(r)) {
      throw new ArbiterError('ERR_UNKNOWN_STOP_RULE', 500, r);
    }
  }
  return {
    stopTriggered: triggered.length > 0,
    triggeredRules: triggered,
    totalRulesChecked: TWELVE_SRE_STOP_RULES.length,
  };
}
