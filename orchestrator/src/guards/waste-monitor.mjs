import { isDeepStrictEqual } from 'node:util';
import { ArbiterError } from '../ledger/db.mjs';

export function evaluateWasteSignals({
  errorFingerprints = [],
  diffHashes = [],
  budgetUsedRatio = 0,
  acCompletedRatio = 1,
  stepsSinceProgress = 0,
  toolFailures = 0,
  totalToolCalls = 0,
  silentMinutes = 0,
  hardSilentMinutes = 45,
  softSilentMinutes = 15,
  contextUsageRatio = 0,
  actionObservationPairs = [],
} = {}) {
  if (![errorFingerprints, diffHashes, actionObservationPairs].every(Array.isArray)) {
    throw new ArbiterError('ERR_INVALID_WASTE_SIGNALS', 400, 'Waste signal histories must be arrays.');
  }

  const triggers = [];
  const trigger = (signal, action, detail) => triggers.push({ signal, action, detail });

  const errorCounts = new Map();
  let repeatedErrors = 0;
  for (const fingerprint of errorFingerprints) {
    const count = (errorCounts.get(fingerprint) ?? 0) + 1;
    errorCounts.set(fingerprint, count);
    repeatedErrors = Math.max(repeatedErrors, count);
  }
  if (repeatedErrors >= 3) {
    trigger('error_fingerprint', repeatedErrors >= 5 ? 'STOP_RCA' : 'SWITCH_CONTEXT_OR_TOOL', { count: repeatedErrors });
  }

  const recentDiffs = diffHashes.slice(-8);
  let oscillations = 0;
  for (let index = 2; index < recentDiffs.length; index += 1) {
    if (recentDiffs[index] === recentDiffs[index - 2] && recentDiffs[index] !== recentDiffs[index - 1]) {
      oscillations += 1;
    }
  }
  if (oscillations >= 2) {
    trigger('diff_oscillation', 'STOP_RCA', { count: oscillations });
  }

  if (budgetUsedRatio > 0.60 && acCompletedRatio < 0.50) {
    trigger('budget_pressure', 'STOP_BUDGET_PRESSURE', { budgetUsedRatio, acCompletedRatio });
  }
  if (stepsSinceProgress >= 8) {
    trigger('no_progress', 'STOP_NO_PROGRESS', { stepsSinceProgress });
  }
  if (totalToolCalls >= 5 && toolFailures / totalToolCalls > 0.20) {
    trigger('tool_failure_rate', 'STOP_TOOL_FAILURE_RATE', { toolFailures, totalToolCalls });
  }
  if (silentMinutes >= hardSilentMinutes) {
    trigger('silence', 'STOP_SILENCE_TIMEOUT', { silentMinutes });
  } else if (silentMinutes >= softSilentMinutes) {
    trigger('silence', 'WARN_SILENCE', { silentMinutes });
  }
  if (contextUsageRatio > 0.85) {
    trigger('context_usage', 'COMPACT_OR_HANDOFF', { contextUsageRatio });
  }

  const recentPairs = actionObservationPairs.slice(-8);
  const pairCounts = [];
  for (const pair of recentPairs) {
    const match = pairCounts.find((entry) => isDeepStrictEqual(entry.pair, pair));
    if (match) {
      match.count += 1;
      if (match.count === 4) {
        trigger('stuck_x4_loop', 'STOP_STUCK_X4_LOOP', { count: match.count });
        break;
      }
    } else {
      pairCounts.push({ pair, count: 1 });
    }
  }

  const stop = triggers.find(({ action }) => action.startsWith('STOP_'));
  const mitigation = triggers.find(({ action }) => action !== 'WARN_SILENCE');
  return {
    healthy: triggers.length === 0,
    shouldStop: Boolean(stop),
    recommendedAction: (stop ?? mitigation ?? triggers[0])?.action ?? null,
    triggers,
  };
}
