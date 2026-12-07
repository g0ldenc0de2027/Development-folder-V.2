import { ArbiterError } from '../ledger/db.mjs';

export const QUOTA_LEVELS = Object.freeze(['GREEN', 'AMBER', 'RED', 'BLACK']);

export class QuotaGuard {
  #channels = new Map();
  #cooldownMs;

  constructor({ cooldownMs = 15 * 60 * 1000 } = {}) {
    if (!Number.isFinite(cooldownMs) || cooldownMs < 0) {
      throw new ArbiterError('ERR_INVALID_COOLDOWN', 400, 'Cooldown must be a finite, nonnegative duration.');
    }
    this.#cooldownMs = cooldownMs;
  }

  updateQuota(channelId, remainingPercent, nowMs = Date.now()) {
    if (!Number.isFinite(remainingPercent) || remainingPercent < 0 || remainingPercent > 100) {
      throw new ArbiterError('ERR_INVALID_QUOTA', 400, 'Remaining quota must be between 0 and 100 percent.');
    }
    if (!Number.isFinite(nowMs)) {
      throw new ArbiterError('ERR_INVALID_QUOTA_TIME', 400, 'Quota timestamp must be finite.');
    }

    const observedTier = Number(remainingPercent <= 30)
      + Number(remainingPercent <= 10)
      + Number(remainingPercent === 0);
    const previous = this.#channels.get(channelId);
    let tier = observedTier;
    let inCooldownRecovery = false;
    let enteredMs = nowMs;

    if (previous) {
      if (observedTier > previous.tier) {
        // Escalation (e.g., AMBER -> RED or RED -> BLACK) resets cooldown window
        enteredMs = nowMs;
        tier = observedTier;
      } else {
        enteredMs = previous.enteredNonGreenMs;
        const canRecover = remainingPercent >= 35
          && nowMs - enteredMs >= this.#cooldownMs;
        if (!canRecover) {
          tier = Math.max(previous.tier, observedTier);
          inCooldownRecovery = observedTier === 0;
        }
      }
    }

    if (tier === 0) {
      this.#channels.delete(channelId);
    } else {
      this.#channels.set(channelId, {
        tier,
        enteredNonGreenMs: enteredMs,
      });
    }

    const level = QUOTA_LEVELS[tier];
    const enteredCriticalTransition = tier >= 2 && (!previous || previous.tier < 2);
    return { channelId, level, remainingPercent, relayTriggered: enteredCriticalTransition, inCooldownRecovery };
  }
}

const BREAKDOWN_KEYS = new Map([
  ['agent', 'agentComputeHours'],
  ['review', 'reviewAndGateHours'],
  ['human', 'humanReviewWaitHours'],
]);

export function estimateEmpiricalBayesEta({
  samples = [],
  criticalPathSteps = [],
  iterations = 2000,
  seed = 42,
} = {}) {
  if (!Array.isArray(samples) || !Array.isArray(criticalPathSteps)
      || !Number.isSafeInteger(iterations) || iterations < 1 || !Number.isSafeInteger(seed)) {
    throw new ArbiterError('ERR_INVALID_ETA_INPUT', 400, 'ETA requires arrays, a positive integer iteration count, and an integer seed.');
  }

  const sampleCount = samples.length;
  // Shrink the supplied uncertainty as calibration evidence accumulates.
  const uncertaintyScale = Math.sqrt(15 / (15 + sampleCount));
  const steps = criticalPathSteps.map(({ kind, baseHours, sigma = 0 }) => {
    if (!BREAKDOWN_KEYS.has(kind) || !Number.isFinite(baseHours) || baseHours < 0
        || !Number.isFinite(sigma) || sigma < 0) {
      throw new ArbiterError('ERR_INVALID_ETA_STEP', 400, 'ETA steps require a supported kind and nonnegative, finite hours and sigma.');
    }
    return { key: BREAKDOWN_KEYS.get(kind), baseHours, sigma: sigma * uncertaintyScale };
  });

  let state = seed >>> 0;
  const random = () => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return (state + 0.5) / 2 ** 32;
  };

  const breakdown = { agentComputeHours: 0, reviewAndGateHours: 0, humanReviewWaitHours: 0 };
  const totals = [];
  for (let iteration = 0; iteration < iterations; iteration += 1) {
    let total = 0;
    for (const { key, baseHours, sigma } of steps) {
      const normal = Math.sqrt(-2 * Math.log(random())) * Math.cos(2 * Math.PI * random());
      const hours = Math.max(0, baseHours + sigma * normal);
      total += hours;
      breakdown[key] += hours / iterations;
    }
    totals.push(total);
  }

  totals.sort((a, b) => a - b);
  const percentile = (fraction) => totals[Math.ceil(fraction * iterations) - 1];
  return {
    p50Hours: percentile(0.50),
    p80Hours: percentile(0.80),
    p95Hours: percentile(0.95),
    breakdown,
    statusBadge: sampleCount < 15 ? 'CALIBRATING (n < 15)' : 'CALIBRATED',
    sampleCount,
    iterations,
  };
}

export function checkHourlyBillingDrift({ estimatedUsd = 0, billedUsd = 0, toleranceRatio = 0.03 } = {}) {
  if (![estimatedUsd, billedUsd, toleranceRatio].every((value) => Number.isFinite(value) && value >= 0)) {
    throw new ArbiterError('ERR_INVALID_BILLING_INPUT', 400, 'Billing amounts and tolerance must be finite and nonnegative.');
  }

  const difference = Math.abs(billedUsd - estimatedUsd);
  const driftRatio = estimatedUsd === 0 ? (difference === 0 ? 0 : Infinity) : difference / estimatedUsd;
  const drifted = toleranceRatio === 0
    ? difference > 0
    : billedUsd > estimatedUsd * (1 + toleranceRatio) || billedUsd < estimatedUsd * (1 - toleranceRatio);
  return { drifted, severity: drifted ? 'P1' : 'OK', driftRatio };
}
