import { estimateCostUsd, resolvePricingRate } from './telemetry-pricing.mjs';

const round1 = (n) => Math.round(n * 10) / 10;
const round2 = (n) => Math.round(n * 100) / 100;
const round4 = (n) => Math.round(n * 10000) / 10000;
const round6 = (n) => Math.round(n * 1e6) / 1e6;

const clampNonNeg = (val) => {
  const n = Number(val);
  return Number.isFinite(n) && n > 0 ? n : 0;
};

const clampNonNegInt = (val) => Math.floor(clampNonNeg(val));
const ISO_WITH_TZ_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/i;

function parseUtcMs(raw) {
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  const str = String(raw || '').trim();
  if (!str || !ISO_WITH_TZ_RE.test(str)) return NaN;
  const ms = Date.parse(str);
  return Number.isFinite(ms) ? ms : NaN;
}

function isPeakRuleActive(rule, atDate) {
  if (!rule || typeof rule !== 'object') return false;
  const mult = rule.multiplier;
  if (typeof mult !== 'number' || !Number.isFinite(mult) || mult < 0.1 || mult > 10) return false;
  const start = rule.startHourUtc;
  const end = rule.endHourUtc;
  if (
    typeof start !== 'number' || typeof end !== 'number'
    || !Number.isFinite(start) || !Number.isFinite(end)
    || start < 0 || start > 24 || end < 0 || end > 24 || start === end
  ) {
    return false;
  }
  const hour = atDate.getUTCHours() + atDate.getUTCMinutes() / 60;
  const day = atDate.getUTCDay();
  const hasDays = Array.isArray(rule.daysOfWeek) && rule.daysOfWeek.length > 0;
  if (start < end) {
    if (hasDays && !rule.daysOfWeek.includes(day)) return false;
    return hour >= start && hour < end;
  }
  // Overnight wraparound window (e.g. Mon 22 -> Tue 06 UTC)
  if (hour >= start) {
    return !hasDays || rule.daysOfWeek.includes(day);
  }
  if (hour < end) {
    const prevDay = (day + 6) % 7;
    return !hasDays || rule.daysOfWeek.includes(prevDay);
  }
  return false;
}

/**
 * Resolves the effective pricing rate for a provider/model at a given UTC timestamp,
 * honoring optional versioned `history` entries (`effectiveFromUtc`) and `peakRules`.
 */
export function resolveEffectivePricingRate({
  providerId,
  modelId,
  pricingCatalog,
  customPricing = {},
  atUtc = '',
  allowPaidFallback = true,
  freeOnly = false,
} = {}) {
  const base = resolvePricingRate({
    providerId,
    modelId,
    pricingCatalog,
    customPricing,
    allowPaidFallback,
    freeOnly,
  });

  const hasExplicitAtUtc = atUtc !== '' && atUtc !== null && atUtc !== undefined;
  const atMs = parseUtcMs(atUtc);
  const invalidAtUtc = hasExplicitAtUtc && !Number.isFinite(atMs);
  const atDate = Number.isFinite(atMs) ? new Date(atMs) : null;
  const effectiveAtMs = Number.isFinite(atMs) ? atMs : (invalidAtUtc ? -Infinity : Infinity);

  const rates = pricingCatalog?.rates || {};
  const catalogEntry = base.key && rates[base.key] && typeof rates[base.key] === 'object'
    ? rates[base.key]
    : null;
  const historyList = Array.isArray(catalogEntry?.history)
    ? catalogEntry.history
    : (base.key && Array.isArray(pricingCatalog?.rateHistory?.[base.key]) ? pricingCatalog.rateHistory[base.key] : []);

  let inputPer1M = clampNonNeg(base.inputPer1M);
  let cachedInputPer1M = clampNonNeg(base.cachedInputPer1M);
  let outputPer1M = clampNonNeg(base.outputPer1M);
  let versionEffectiveFromUtc = '';

  if (base.rateSource !== 'custom_override' && historyList.length > 0 && !invalidAtUtc) {
    const eligible = historyList
      .map((h) => ({ h, hMs: h && typeof h === 'object' ? parseUtcMs(h.effectiveFromUtc) : NaN }))
      .filter((x) => Number.isFinite(x.hMs) && x.hMs <= effectiveAtMs)
      .sort((a, b) => a.hMs - b.hMs);
    for (const { h } of eligible) {
      versionEffectiveFromUtc = String(h.effectiveFromUtc);
      if (typeof h.inputPer1M === 'number' && Number.isFinite(h.inputPer1M) && h.inputPer1M >= 0) {
        inputPer1M = h.inputPer1M;
      }
      if (typeof h.cachedInputPer1M === 'number' && Number.isFinite(h.cachedInputPer1M) && h.cachedInputPer1M >= 0) {
        cachedInputPer1M = h.cachedInputPer1M;
      }
      if (typeof h.outputPer1M === 'number' && Number.isFinite(h.outputPer1M) && h.outputPer1M >= 0) {
        outputPer1M = h.outputPer1M;
      }
    }
  }

  let peakMultiplier = 1;
  let peakActive = false;
  const peakRules = Array.isArray(catalogEntry?.peakRules) ? catalogEntry.peakRules : [];
  if (atDate) {
    for (const rule of peakRules) {
      if (isPeakRuleActive(rule, atDate)) {
        const m = Math.max(0.1, Math.min(10, Number(rule.multiplier)));
        peakMultiplier = m;
        peakActive = m !== 1;
        break;
      }
    }
  }

  return {
    ...base,
    inputPer1M: round6(inputPer1M * peakMultiplier),
    cachedInputPer1M: round6(cachedInputPer1M * peakMultiplier),
    outputPer1M: round6(outputPer1M * peakMultiplier),
    versionEffectiveFromUtc,
    peakMultiplier,
    peakActive,
    ...(invalidAtUtc ? { invalidAtUtc: true } : {}),
  };
}

/**
 * Evaluates 50% / 80% / 100% FinOps budget gates before or during runs.
 * Explicit `null`/`undefined`/`''` means unbounded; `<= 0` or invalid numbers fail closed as `INVALID_LIMIT`.
 */
export function evaluateBudgetGate({
  spentUsd = 0,
  projectedAddUsd = 0,
  budgetLimitUsd = null,
} = {}) {
  const spentRaw = Number(spentUsd);
  const addRaw = Number(projectedAddUsd);
  if (!Number.isFinite(spentRaw) || spentRaw < 0 || !Number.isFinite(addRaw) || addRaw < 0) {
    return {
      tier: 'INVALID_LIMIT',
      gate: 'BLOCK_100',
      allowed: false,
      utilizationPct: null,
      remainingUsd: 0,
      budgetLimitUsd: null,
      spentUsd: Number.isFinite(spentRaw) && spentRaw >= 0 ? round6(spentRaw) : null,
      projectedTotalUsd: null,
    };
  }
  const spent = round6(spentRaw);
  const add = round6(addRaw);
  const projectedTotalUsd = round6(spentRaw + addRaw);

  if (budgetLimitUsd === null || budgetLimitUsd === undefined || budgetLimitUsd === '') {
    return {
      tier: 'UNBOUNDED',
      gate: 'NONE',
      allowed: true,
      utilizationPct: null,
      remainingUsd: null,
      budgetLimitUsd: null,
      spentUsd: spent,
      projectedTotalUsd,
    };
  }

  const limitNum = Number(budgetLimitUsd);
  if (!Number.isFinite(limitNum) || limitNum <= 0) {
    return {
      tier: 'INVALID_LIMIT',
      gate: 'BLOCK_100',
      allowed: false,
      utilizationPct: null,
      remainingUsd: 0,
      budgetLimitUsd: null,
      spentUsd: spent,
      projectedTotalUsd,
    };
  }

  const limit = round6(limitNum);
  const rawUtilPct = ((spentRaw + addRaw) / limitNum) * 100;
  const utilizationPct = round1(rawUtilPct);
  const remainingUsd = round6(Math.max(0, limitNum - (spentRaw + addRaw)));

  if (rawUtilPct >= 100) {
    return { tier: 'BLOCK_100', gate: 'BLOCK_100', allowed: false, utilizationPct, remainingUsd: 0, budgetLimitUsd: limit, spentUsd: spent, projectedTotalUsd };
  }
  if (rawUtilPct >= 80) {
    return { tier: 'WARN_80', gate: 'WARN_80', allowed: true, utilizationPct, remainingUsd, budgetLimitUsd: limit, spentUsd: spent, projectedTotalUsd };
  }
  if (rawUtilPct >= 50) {
    return { tier: 'WARN_50', gate: 'WARN_50', allowed: true, utilizationPct, remainingUsd, budgetLimitUsd: limit, spentUsd: spent, projectedTotalUsd };
  }
  return { tier: 'OK', gate: 'NONE', allowed: true, utilizationPct, remainingUsd, budgetLimitUsd: limit, spentUsd: spent, projectedTotalUsd };
}

/**
 * Pre-run cost & quota-% estimate for single or multi-agent waves.
 */
export function estimatePreRunCostAndQuota({
  providerId = '',
  modelId = '',
  estimatedInputTokens = 0,
  estimatedCachedInputTokens = 0,
  estimatedOutputTokens = 0,
  agentCount = 1,
  pricingCatalog = null,
  customPricing = {},
  quotaRemainingPct = null,
  estimatedQuotaPctPer1M = null,
  budgetLimitUsd = null,
  spentUsd = 0,
  atUtc = '',
  freeOnly = false,
} = {}) {
  const safeAgents = Math.max(1, Math.min(32, Math.floor(Number(agentCount) || 1)));
  const inputTokens = clampNonNegInt(estimatedInputTokens);
  const cachedInputTokens = Math.min(inputTokens, clampNonNegInt(estimatedCachedInputTokens));
  const outputTokens = clampNonNegInt(estimatedOutputTokens);

  const effectiveRate = resolveEffectivePricingRate({
    providerId,
    modelId,
    pricingCatalog,
    customPricing,
    atUtc,
    freeOnly,
  });

  const perAgentRaw = estimateCostUsd({
    inputTokens,
    cachedInputTokens,
    outputTokens,
  }, effectiveRate);
  const totalRaw = perAgentRaw * safeAgents;
  const perAgentCostUsd = round6(perAgentRaw);
  const totalEstimatedCostUsd = round6(totalRaw);

  let projectedQuotaUsePct = null;
  let projectedQuotaRemainingPct = null;
  const qRemNum = quotaRemainingPct === null || quotaRemainingPct === undefined || quotaRemainingPct === ''
    ? NaN
    : Number(quotaRemainingPct);
  const qRateNum = estimatedQuotaPctPer1M === null || estimatedQuotaPctPer1M === undefined || estimatedQuotaPctPer1M === ''
    ? NaN
    : Number(estimatedQuotaPctPer1M);

  if (Number.isFinite(qRemNum) && Number.isFinite(qRateNum) && qRateNum >= 0) {
    const rawTotalTokens = (inputTokens + outputTokens) * safeAgents;
    projectedQuotaUsePct = round2((rawTotalTokens / 1_000_000) * qRateNum);
    projectedQuotaRemainingPct = round2(Math.max(0, Math.min(100, qRemNum - projectedQuotaUsePct)));
  }

  const isUnpriced = effectiveRate.rateSource === 'unconfigured';
  const hasBudgetLimit = budgetLimitUsd !== null && budgetLimitUsd !== undefined && budgetLimitUsd !== '';
  const budgetGate = isUnpriced && hasBudgetLimit
    ? {
      tier: 'UNPRICED_MODEL',
      gate: 'BLOCK_100',
      allowed: false,
      utilizationPct: null,
      remainingUsd: 0,
      budgetLimitUsd: Number.isFinite(Number(budgetLimitUsd)) && Number(budgetLimitUsd) > 0 ? round6(Number(budgetLimitUsd)) : null,
      spentUsd: Number.isFinite(Number(spentUsd)) && Number(spentUsd) >= 0 ? round6(Number(spentUsd)) : null,
      projectedTotalUsd: null,
    }
    : evaluateBudgetGate({
      spentUsd,
      projectedAddUsd: totalRaw,
      budgetLimitUsd,
    });

  return {
    providerId: String(providerId || '').toLowerCase(),
    modelId: String(modelId || 'default'),
    agentCount: safeAgents,
    estimatedTokensPerAgent: { inputTokens, cachedInputTokens, outputTokens },
    perAgentCostUsd,
    totalEstimatedCostUsd,
    peakMultiplier: effectiveRate.peakMultiplier,
    peakActive: effectiveRate.peakActive,
    versionEffectiveFromUtc: effectiveRate.versionEffectiveFromUtc,
    rateSource: effectiveRate.rateSource,
    unpriced: isUnpriced,
    projectedQuotaUsePct,
    projectedQuotaRemainingPct,
    budgetGate,
  };
}

/**
 * Primary FinOps KPI: Cost per Accepted Outcome (rather than raw price per token).
 */
export function computeCostPerAcceptedOutcome({
  totalCostUsd = 0,
  acceptedOutcomes = 0,
  totalRuns = 0,
  firstPassOutcomes = 0,
} = {}) {
  const cost = round6(clampNonNeg(totalCostUsd));
  const accepted = clampNonNegInt(acceptedOutcomes);
  const runs = Math.max(accepted, clampNonNegInt(totalRuns));
  const firstPass = Math.min(accepted, clampNonNegInt(firstPassOutcomes));

  if (runs === 0) {
    return {
      status: 'NO_RUNS',
      totalCostUsd: cost,
      acceptedOutcomes: 0,
      totalRuns: 0,
      firstPassOutcomes: 0,
      costPerAcceptedOutcomeUsd: null,
      acceptanceRatePct: null,
      firstPassRatePct: null,
      wasteRatioPct: null,
    };
  }
  if (accepted === 0) {
    return {
      status: 'NO_ACCEPTED_OUTCOMES',
      totalCostUsd: cost,
      acceptedOutcomes: 0,
      totalRuns: runs,
      firstPassOutcomes: 0,
      costPerAcceptedOutcomeUsd: null,
      acceptanceRatePct: 0,
      firstPassRatePct: 0,
      wasteRatioPct: 100,
    };
  }

  const acceptanceRatePct = round1((accepted / runs) * 100);
  const firstPassRatePct = round1((firstPass / runs) * 100);
  return {
    status: 'MEASURED',
    totalCostUsd: cost,
    acceptedOutcomes: accepted,
    totalRuns: runs,
    firstPassOutcomes: firstPass,
    costPerAcceptedOutcomeUsd: round4(cost / accepted),
    acceptanceRatePct,
    firstPassRatePct,
    wasteRatioPct: round1(Math.max(0, 100 - acceptanceRatePct)),
  };
}

/**
 * Reconciles internal cost estimation against provider-reported billing,
 * raising an alert when unrounded divergence exceeds `thresholdPct` (default: 3%).
 */
export function reconcileProviderCostDrift({
  internalCostUsd = 0,
  providerReportedCostUsd = null,
  thresholdPct = 3,
} = {}) {
  const safeThreshold = Number.isFinite(Number(thresholdPct)) && Number(thresholdPct) > 0
    ? Number(thresholdPct)
    : 3;
  const internalRaw = Number(internalCostUsd);
  const internal = Number.isFinite(internalRaw) && internalRaw >= 0 ? round6(internalRaw) : 0;

  if (providerReportedCostUsd === null || providerReportedCostUsd === undefined || providerReportedCostUsd === '') {
    return {
      status: 'NO_PROVIDER_REPORT',
      internalCostUsd: internal,
      providerReportedCostUsd: null,
      deltaUsd: null,
      driftPct: null,
      alert: false,
      thresholdPct: safeThreshold,
    };
  }

  const reportedRaw = Number(providerReportedCostUsd);
  if (!Number.isFinite(reportedRaw) || reportedRaw < 0) {
    return {
      status: 'NO_PROVIDER_REPORT',
      internalCostUsd: internal,
      providerReportedCostUsd: null,
      deltaUsd: null,
      driftPct: null,
      alert: false,
      thresholdPct: safeThreshold,
    };
  }

  const reported = round6(reportedRaw);
  const safeInternal = Number.isFinite(internalRaw) && internalRaw >= 0 ? internalRaw : 0;
  if (safeInternal === 0 && reportedRaw === 0) {
    return {
      status: 'RECONCILED',
      internalCostUsd: 0,
      providerReportedCostUsd: 0,
      deltaUsd: 0,
      driftPct: 0,
      alert: false,
      thresholdPct: safeThreshold,
    };
  }

  const rawDelta = safeInternal - reportedRaw;
  const denom = reportedRaw > 0 ? reportedRaw : Math.max(safeInternal, reportedRaw);
  const rawDriftPct = (Math.abs(rawDelta) / denom) * 100;
  const alert = rawDriftPct > safeThreshold;
  return {
    status: alert ? 'DRIFT_ALERT' : 'RECONCILED',
    internalCostUsd: internal,
    providerReportedCostUsd: reported,
    deltaUsd: round6(rawDelta),
    driftPct: round2(rawDriftPct),
    alert,
    thresholdPct: safeThreshold,
  };
}

/**
 * Builds the live FinOps Governance summary surfaced in `usage-economics` and the UI panel.
 */
export function buildFinOpsGovernanceSummary({
  snap = null,
  fleetAnalytics = null,
  arbiterLedger = null,
  controlConfig = null,
  pricingCatalog = null,
  usageReceipts = null,
  evaluatedAtUtc = '',
} = {}) {
  const leaderboard = Array.isArray(fleetAnalytics?.leaderboard) ? fleetAnalytics.leaderboard : [];
  const arbRows = Array.isArray(arbiterLedger?.telemetryRows) ? arbiterLedger.telemetryRows : [];

  const totalRunsFromArb = arbRows.reduce((s, r) => s + clampNonNegInt(r?.runsTotal), 0);
  const firstPassFromArb = arbRows.reduce((s, r) => s + clampNonNegInt(r?.firstPassCount), 0);
  const acceptedOutcomes = arbRows.reduce((s, r) => (
    s + clampNonNegInt(r?.acceptedCount !== undefined && r?.acceptedCount !== null ? r.acceptedCount : r?.firstPassCount)
  ), 0);
  const totalRunsFallback = leaderboard.reduce((s, row) => s + clampNonNegInt(row?.runsTotal), 0);
  const totalRuns = totalRunsFromArb > 0 ? totalRunsFromArb : totalRunsFallback;

  const allTimeCostUsd = clampNonNeg(snap?.totals?.allTime?.estimatedApiCostUsd);
  const hasArbCost = arbRows.some((r) => r?.costUsdTotal !== undefined || r?.costUsd !== undefined);
  const arbiterCostUsd = hasArbCost
    ? arbRows.reduce((s, r) => s + clampNonNeg(r?.costUsdTotal ?? r?.costUsd), 0)
    : 0;
  const costScope = totalRunsFromArb > 0 && hasArbCost ? 'arbiter' : 'fleet';
  const rawMonthCost = snap?.totals?.month?.estimatedApiCostUsd;
  const monthCostInput = rawMonthCost === undefined || rawMonthCost === null ? 0 : rawMonthCost;
  const rawRecorded = snap?.totals?.allTime?.recordedCostUsd;
  const explicitZeroRecorded = snap?.totals?.allTime?.hasRecordedCost === true;
  const hasRecordedCost = rawRecorded !== null && rawRecorded !== undefined && rawRecorded !== ''
    && Number.isFinite(Number(rawRecorded)) && Number(rawRecorded) >= 0
    && (Number(rawRecorded) > 0 || explicitZeroRecorded || allTimeCostUsd === 0);

  const rawCostPerOutcome = computeCostPerAcceptedOutcome({
    totalCostUsd: costScope === 'arbiter' ? arbiterCostUsd : allTimeCostUsd,
    acceptedOutcomes,
    totalRuns,
    firstPassOutcomes: firstPassFromArb,
  });
  const costPerOutcome = { ...rawCostPerOutcome, costScope };

  const monthlyLimitUsd = controlConfig?.finopsBudget?.monthlyLimitUsd ?? null;
  const budgetGate = evaluateBudgetGate({
    spentUsd: monthCostInput,
    projectedAddUsd: 0,
    budgetLimitUsd: monthlyLimitUsd,
  });

  const receiptsPresent = usageReceipts && clampNonNegInt(usageReceipts.dedupedCount) > 0;
  const receiptsFullyPriced = receiptsPresent
    && usageReceipts.unpricedCount === 0
    && usageReceipts.knownCostUsd !== null
    && usageReceipts.knownCostUsd !== undefined
    && Number.isFinite(Number(usageReceipts.knownCostUsd));
  const providerReportedCostUsd = receiptsFullyPriced
    ? Number(usageReceipts.knownCostUsd)
    : (receiptsPresent ? null : (hasRecordedCost ? Number(rawRecorded) : null));
  const reconciliation = reconcileProviderCostDrift({
    internalCostUsd: allTimeCostUsd,
    providerReportedCostUsd,
    thresholdPct: 3,
  });

  const primaryRow = leaderboard.find((r) => r?.enabled && r?.healthLight === 'GREEN')
    || leaderboard.find((r) => r?.enabled)
    || leaderboard[0]
    || null;
  const preRunBaseline = estimatePreRunCostAndQuota({
    providerId: primaryRow?.providerId || 'codex',
    modelId: primaryRow?.modelId || 'default',
    estimatedInputTokens: 100_000,
    estimatedCachedInputTokens: 80_000,
    estimatedOutputTokens: 10_000,
    agentCount: 1,
    pricingCatalog,
    customPricing: controlConfig?.customPricing || {},
    budgetLimitUsd: monthlyLimitUsd,
    spentUsd: monthCostInput,
    atUtc: evaluatedAtUtc,
  });

  return {
    schemaVersion: 1,
    costPerOutcome,
    budgetGate,
    reconciliation,
    preRunBaseline,
    evaluatedAtUtc: String(evaluatedAtUtc || ''),
  };
}
