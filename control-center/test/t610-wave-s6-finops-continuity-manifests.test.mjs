import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  buildFinOpsGovernanceSummary,
  computeCostPerAcceptedOutcome,
  estimatePreRunCostAndQuota,
  evaluateBudgetGate,
  reconcileProviderCostDrift,
  resolveEffectivePricingRate,
} from '../src/core/finops-governance.mjs';
import {
  buildProviderUsageReceipt,
  createAttemptIdentity,
  createTaskCapsule,
  evaluateProviderUsageReceiptGate,
  validateTaskCapsule,
} from '../src/core/continuity-contracts.mjs';
import {
  auditProviderCatalogManifests,
  deriveManifestFromProviderSpec,
  validateAdapterManifest,
} from '../src/core/adapter-manifest.mjs';
import { validatePricingCatalog } from '../src/core/pricing-service.mjs';
import { normalizeCustomProvider } from '../src/core/config-store.mjs';
import { runFleetPrompt } from '../src/core/fleet-prompt-runner.mjs';
import { createUsageEconomicsModule } from '../src/modules/usage-economics.mjs';
import { renderFleetEconomicsPanel } from '../src/ui/views/fleet-economics-panel.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CC_ROOT = path.resolve(HERE, '..');
const SYNTHETIC_KEY = ['sk', '1234567890abcdefghijklmnop'].join('-');

test('IMP-0099: versioned pricing rate history and peak-hour rules (including overnight wrap)', () => {
  const catalog = {
    schemaVersion: 1,
    currency: 'USD',
    rates: {
      'codex:gpt-6.3-astra': {
        inputPer1M: 5,
        cachedInputPer1M: 0.5,
        outputPer1M: 20,
        history: [
          { effectiveFromUtc: '2026-01-01T00:00:00Z', inputPer1M: 8, cachedInputPer1M: 0.8, outputPer1M: 32 },
          { effectiveFromUtc: '2026-10-01T00:00:00Z', inputPer1M: 5, cachedInputPer1M: 0.5, outputPer1M: 20 },
        ],
        peakRules: [
          { startHourUtc: 22, endHourUtc: 6, multiplier: 1.5 },
        ],
      },
    },
  };

  assert.equal(validatePricingCatalog(catalog).ok, true);

  const oldOffPeak = resolveEffectivePricingRate({
    providerId: 'codex',
    modelId: 'gpt-6.3-astra',
    pricingCatalog: catalog,
    atUtc: '2026-05-15T12:00:00Z',
  });
  assert.equal(oldOffPeak.inputPer1M, 8);
  assert.equal(oldOffPeak.peakActive, false);
  assert.equal(oldOffPeak.versionEffectiveFromUtc, '2026-01-01T00:00:00Z');

  const newOvernightPeak = resolveEffectivePricingRate({
    providerId: 'codex',
    modelId: 'gpt-6.3-astra',
    pricingCatalog: catalog,
    atUtc: '2026-11-15T23:30:00Z',
  });
  assert.equal(newOvernightPeak.inputPer1M, 7.5);
  assert.equal(newOvernightPeak.outputPer1M, 30);
  assert.equal(newOvernightPeak.peakActive, true);
  assert.equal(newOvernightPeak.peakMultiplier, 1.5);

  const badDate = structuredClone(catalog);
  badDate.rates['codex:gpt-6.3-astra'].history[0].effectiveFromUtc = 'not-a-date';
  assert.equal(validatePricingCatalog(badDate).reason, 'INVALID_RATE_HISTORY_DATE:codex:gpt-6.3-astra');

  const badPeak = structuredClone(catalog);
  badPeak.rates['codex:gpt-6.3-astra'].peakRules[0].multiplier = 50;
  assert.equal(validatePricingCatalog(badPeak).reason, 'INVALID_PEAK_RULE_MULTIPLIER:codex:gpt-6.3-astra');
});

test('IMP-0099: budget gates (50/80/100%), pre-run multi-agent estimate, Cost/Outcome & 3% drift', () => {
  assert.equal(evaluateBudgetGate({ spentUsd: 10, projectedAddUsd: 0, budgetLimitUsd: null }).tier, 'UNBOUNDED');
  assert.equal(evaluateBudgetGate({ spentUsd: 49.9, projectedAddUsd: 0, budgetLimitUsd: 100 }).tier, 'OK');
  assert.equal(evaluateBudgetGate({ spentUsd: 50, projectedAddUsd: 0, budgetLimitUsd: 100 }).tier, 'WARN_50');
  assert.equal(evaluateBudgetGate({ spentUsd: 80, projectedAddUsd: 0, budgetLimitUsd: 100 }).tier, 'WARN_80');
  const blocked = evaluateBudgetGate({ spentUsd: 95, projectedAddUsd: 10, budgetLimitUsd: 100 });
  assert.equal(blocked.tier, 'BLOCK_100');
  assert.equal(blocked.allowed, false);

  const pre = estimatePreRunCostAndQuota({
    providerId: 'codex',
    modelId: 'gpt-6.3-astra',
    estimatedInputTokens: 1_000_000,
    estimatedCachedInputTokens: 500_000,
    estimatedOutputTokens: 100_000,
    agentCount: 3,
    pricingCatalog: { rates: { 'codex:gpt-6.3-astra': { inputPer1M: 4, cachedInputPer1M: 1, outputPer1M: 10 } } },
    quotaRemainingPct: 80,
    estimatedQuotaPctPer1M: 5,
    budgetLimitUsd: 10,
    spentUsd: 1,
  });
  // Per agent: 0.5*4 + 0.5*1 + 0.1*10 = 3.5; x3 = 10.5 -> +1 = 11.5 > 10 BLOCK_100
  assert.equal(pre.perAgentCostUsd, 3.5);
  assert.equal(pre.totalEstimatedCostUsd, 10.5);
  assert.equal(pre.budgetGate.tier, 'BLOCK_100');
  assert.equal(pre.budgetGate.allowed, false);
  assert.equal(pre.projectedQuotaUsePct, 16.5);
  assert.equal(pre.projectedQuotaRemainingPct, 63.5);

  assert.equal(computeCostPerAcceptedOutcome({ totalCostUsd: 10, totalRuns: 0 }).status, 'NO_RUNS');
  assert.equal(computeCostPerAcceptedOutcome({ totalCostUsd: 10, totalRuns: 4, acceptedOutcomes: 0 }).status, 'NO_ACCEPTED_OUTCOMES');
  const cpo = computeCostPerAcceptedOutcome({ totalCostUsd: 12, totalRuns: 8, acceptedOutcomes: 6, firstPassOutcomes: 4 });
  assert.equal(cpo.status, 'MEASURED');
  assert.equal(cpo.costPerAcceptedOutcomeUsd, 2);
  assert.equal(cpo.acceptanceRatePct, 75);
  assert.equal(cpo.firstPassRatePct, 50);

  assert.equal(reconcileProviderCostDrift({ internalCostUsd: 10, providerReportedCostUsd: null }).status, 'NO_PROVIDER_REPORT');
  assert.equal(reconcileProviderCostDrift({ internalCostUsd: 0, providerReportedCostUsd: 0 }).status, 'RECONCILED');
  const okDrift = reconcileProviderCostDrift({ internalCostUsd: 97.1, providerReportedCostUsd: 100 });
  assert.equal(okDrift.status, 'RECONCILED');
  assert.equal(okDrift.alert, false);
  const badDrift = reconcileProviderCostDrift({ internalCostUsd: 96.9, providerReportedCostUsd: 100 });
  assert.equal(badDrift.status, 'DRIFT_ALERT');
  assert.equal(badDrift.alert, true);

  const summary = buildFinOpsGovernanceSummary({
    snap: { totals: { allTime: { estimatedApiCostUsd: 10, recordedCostUsd: 9 }, month: { estimatedApiCostUsd: 8.5 } } },
    fleetAnalytics: { leaderboard: [{ providerId: 'codex', modelId: 'gpt-6.3-astra', enabled: true, healthLight: 'GREEN', runsTotal: 5 }] },
    arbiterLedger: { telemetryRows: [{ runsTotal: 5, firstPassCount: 4, acceptedCount: 5 }] },
    controlConfig: { finopsBudget: { monthlyLimitUsd: 10 }, customPricing: {} },
    pricingCatalog: { rates: { 'codex:gpt-6.3-astra': { inputPer1M: 5, cachedInputPer1M: 0.5, outputPer1M: 20 } } },
  });
  assert.equal(summary.costPerOutcome.costPerAcceptedOutcomeUsd, 2);
  assert.equal(summary.budgetGate.tier, 'WARN_80');
  assert.equal(summary.reconciliation.alert, true);
});

test('IMP-0099: usage-economics app_estimate_project_effort returns preRunCostEstimate when providerId is passed', async () => {
  const mod = createUsageEconomicsModule();
  const estTool = mod.tools.find((t) => t.name === 'app_estimate_project_effort');
  const res = await estTool.handler({
    projectClass: 'C2',
    interfaceType: 'web',
    mandatoryRequirements: 20,
    providerId: 'codex',
    modelId: 'gpt-6.3-astra',
    estimatedInputTokens: 200_000,
    estimatedCachedInputTokens: 100_000,
    estimatedOutputTokens: 20_000,
    agentCount: 2,
    budgetLimitUsd: 5,
    spentUsd: 1,
  }, {
    store: {
      async readPricingCatalog() {
        return { rates: { 'codex:gpt-6.3-astra': { inputPer1M: 5, cachedInputPer1M: 0.5, outputPer1M: 20 } } };
      },
      async readControlConfig() {
        return { customPricing: {}, finopsBudget: { monthlyLimitUsd: 5 } };
      },
    },
  });
  assert.equal(res.ok, true);
  assert.ok(res.preRunCostEstimate);
  assert.equal(res.preRunCostEstimate.agentCount, 2);
  assert.ok(res.preRunCostEstimate.totalEstimatedCostUsd > 0);
});

test('IMP-0168: TaskCapsule phase separation, secret redaction, and tamper detection', () => {
  assert.throws(() => createTaskCapsule({ taskId: 'T-610', phase: 'ANALYZE', facts: ['x'] }), /CONTINUITY_UNGROUNDED_PHASE/);
  assert.throws(() => createTaskCapsule({ taskId: 'T-610', phase: 'SYNTHESIZE', facts: ['x'] }), /CONTINUITY_UNGROUNDED_PHASE/);

  const cap = createTaskCapsule({
    taskId: 'T-610',
    phase: 'CAPTURE',
    facts: [`Observed key ${SYNTHETIC_KEY} in log`],
  });
  assert.equal(cap.facts[0].includes('1234567890'), false);
  assert.equal(validateTaskCapsule(cap).ok, true);

  const analyze = createTaskCapsule({
    taskId: 'T-610',
    phase: 'ANALYZE',
    parentCapsuleId: cap.capsuleId,
    facts: ['Grounded analysis fact'],
  });
  assert.equal(validateTaskCapsule(analyze).ok, true);

  const tampered = { ...cap, facts: ['Tampered fact'] };
  assert.equal(validateTaskCapsule(tampered).errorCode, 'CAPSULE_DIGEST_MISMATCH');
});

test('IMP-0168: AttemptIdentity switch emits SUPERSEDED tombstone and ProviderUsageReceipt fails closed', async () => {
  const a1 = createAttemptIdentity({ taskId: 'T-610', providerId: 'codex', modelId: 'gpt-6.3-astra', accountId: 'acc1' });
  const a2 = createAttemptIdentity({ taskId: 'T-610', providerId: 'mimo', modelId: 'xiaomi/mimo-v2.6-flash', accountId: 'acc2', previousAttempt: a1 });
  assert.equal(a1.attemptSeq, 1);
  assert.equal(a2.attemptSeq, 2);
  assert.equal(a2.switched, true);
  assert.equal(a2.supersedesAttemptId, a1.attemptId);
  assert.equal(a2.closedPrevious.status, 'SUPERSEDED');

  const nowMs = Date.parse('2027-01-01T12:00:00Z');
  const unknownRec = buildProviderUsageReceipt({ providerId: 'codex', usageProvider: null, nowMs });
  assert.equal(unknownRec.quotaState, 'UNKNOWN');
  assert.equal(evaluateProviderUsageReceiptGate({ receipt: unknownRec, nowMs }).code, 'USAGE_RECEIPT_UNKNOWN');

  const staleRec = buildProviderUsageReceipt({
    providerId: 'codex',
    usageProvider: { quota: { primary: { usedPercent: 20 }, source: 'codex_rollout', capturedAtUtc: '2027-01-01T11:00:00Z' } },
    nowMs,
  });
  assert.equal(evaluateProviderUsageReceiptGate({ receipt: staleRec, nowMs }).code, 'USAGE_RECEIPT_STALE');

  const exhaustedRec = buildProviderUsageReceipt({
    providerId: 'codex',
    usageProvider: { quota: { primary: { usedPercent: 98 }, source: 'codex_rollout', capturedAtUtc: '2027-01-01T11:58:00Z' } },
    nowMs,
  });
  assert.equal(evaluateProviderUsageReceiptGate({ receipt: exhaustedRec, nowMs }).code, 'USAGE_RECEIPT_EXHAUSTED');

  let called = 0;
  const blocked = await runFleetPrompt({
    providerId: 'codex',
    prompt: 'hello',
    enforceUsageReceipt: true,
    usageReceipt: unknownRec,
    cliExecutor: async () => { called += 1; return { ok: true, stdout: 'hi' }; },
  });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.errorCode, 'USAGE_RECEIPT_UNKNOWN');
  assert.equal(called, 0);

  const freshNow = new Date().toISOString();
  const freshRec = buildProviderUsageReceipt({
    providerId: 'codex',
    usageProvider: { quota: { primary: { usedPercent: 20 }, source: 'codex_rollout', capturedAtUtc: freshNow } },
  });
  const okRun = await runFleetPrompt({
    providerId: 'codex',
    prompt: 'hello',
    taskId: 'T-610',
    previousAttempt: a1,
    usageReceipt: freshRec,
    captureFacts: ['clean fact'],
    bypassCircuitBreaker: true,
    cliExecutor: async () => ({ ok: true, stdout: JSON.stringify({ result: 'verified' }) }),
  });
  assert.equal(okRun.ok, true);
  assert.ok(okRun.attemptIdentity?.attemptId?.startsWith('att.'));
  assert.ok(okRun.capsuleId?.startsWith('cap.'));
  assert.equal(okRun.closedPreviousAttempt?.status, 'SUPERSEDED');
});

test('IMP-0098: declarative adapter manifest validation, customProvider enforcement & catalog audit', () => {
  const valid = validateAdapterManifest({
    id: 'custom-acp',
    displayName: 'Custom ACP',
    transport: 'acp',
    tos: { automation: { billingType: 'subscription', officialCliOnly: true, allowTokenProxying: false } },
    secretRef: ['keyring:df-studio/custom-acp', 'env:CUSTOM_ACP_KEY'],
    eventMap: { text: '$.part.text', tokens: '$.usage.total_tokens' },
    deprecated: true,
    replacedBy: 'codex',
  });
  assert.equal(valid.ok, true);
  assert.equal(valid.warnings.length, 0);

  const proxyBad = validateAdapterManifest({
    id: 'bad-proxy',
    transport: 'api-openai',
    tos: { automation: { billingType: 'subscription', officialCliOnly: false, allowTokenProxying: true } },
    secretRef: [SYNTHETIC_KEY],
    eventMap: JSON.parse('{"__proto__":"$.x"}'),
  });
  assert.equal(proxyBad.ok, false);
  assert.ok(proxyBad.errors.includes('TOS_TOKEN_PROXYING_FORBIDDEN'));
  assert.ok(proxyBad.errors.includes('TOS_SUBSCRIPTION_OFFICIAL_CLI_ONLY'));
  assert.ok(proxyBad.errors.includes('INLINE_SECRET_FORBIDDEN'));
  assert.ok(proxyBad.errors.includes('INVALID_EVENT_MAP_PATH'));

  const depWarn = validateAdapterManifest({ id: 'old-ai', transport: 'cli-json', deprecated: true });
  assert.equal(depWarn.ok, true);
  assert.ok(depWarn.warnings.includes('DEPRECATED_MISSING_REPLACED_BY'));

  assert.equal(normalizeCustomProvider({
    id: 'evil-proxy',
    command: 'evil',
    transport: 'api-openai',
    tos: { automation: { billingType: 'subscription', allowTokenProxying: true } },
  }), null);
  assert.ok(normalizeCustomProvider({ id: 'good-cli', command: 'good-cli', executionMode: 'cli_headless' }));

  const providersCatalog = JSON.parse(fs.readFileSync(path.join(CC_ROOT, 'providers-catalog.json'), 'utf8'));
  const audit = auditProviderCatalogManifests(providersCatalog.providers);
  assert.equal(audit.ok, true, `Catalog manifest violations: ${JSON.stringify(audit.violations)}`);
  assert.equal(audit.invalidCount, 0);
  assert.ok(audit.total >= 10);
  assert.equal(deriveManifestFromProviderSpec(providersCatalog.providers[0]).ok, true);
});

test('UI craft: renderFleetEconomicsPanel shows FinOps Governance strip with zero inline style and zero lightning emoji', () => {
  const html = renderFleetEconomicsPanel({
    totals: { today: { totalTokens: 10000, cacheHitPercent: 80, cacheSavingsUsd: 0.25 } },
    multiAccountPool: { totals: { today: 10000 }, byProvider: {}, accounts: [], poolSummary: {} },
    finopsGovernance: {
      costPerOutcome: { costPerAcceptedOutcomeUsd: 1.25, acceptedOutcomes: 4, totalRuns: 5 },
      budgetGate: { tier: 'WARN_80', utilizationPct: 84.5 },
      reconciliation: { status: 'DRIFT_ALERT', driftPct: 4.2, thresholdPct: 3 },
      preRunBaseline: { totalEstimatedCostUsd: 0.145, peakActive: true, peakMultiplier: 1.5 },
    },
  }, { fleetTab: 'overview', usagePeriod: 'today' });

  assert.equal(html.includes('data-finops-governance="v1"'), true);
  assert.equal(html.includes('DRIFT 4.2%'), true);
  assert.equal(html.includes('80% (84.5%)'), true);
  assert.equal(html.includes('$1.25'), true);
  assert.equal(html.includes('style='), false);
  assert.equal(html.includes('⚡'), false);
});

test('Codex review regression locks: unrounded boundaries, overnight weekday, deep freeze, strict receipt/manifest guards', async () => {
  // Unrounded budget gate boundaries & fail-closed invalid limit
  assert.equal(evaluateBudgetGate({ spentUsd: 49.96, projectedAddUsd: 0, budgetLimitUsd: 100 }).tier, 'OK');
  assert.equal(evaluateBudgetGate({ spentUsd: 79.96, projectedAddUsd: 0, budgetLimitUsd: 100 }).tier, 'WARN_50');
  assert.equal(evaluateBudgetGate({ spentUsd: 99.96, projectedAddUsd: 0, budgetLimitUsd: 100 }).tier, 'WARN_80');
  const invalidLim = evaluateBudgetGate({ spentUsd: 1, projectedAddUsd: 0, budgetLimitUsd: 0 });
  assert.equal(invalidLim.tier, 'INVALID_LIMIT');
  assert.equal(invalidLim.allowed, false);

  // Overnight weekday peak rule (Mon 22:00 -> Tue 06:00 UTC)
  const monNightCatalog = {
    rates: {
      'codex:gpt-6.3-astra': {
        inputPer1M: 4,
        cachedInputPer1M: 0.4,
        outputPer1M: 16,
        peakRules: [{ daysOfWeek: [1], startHourUtc: 22, endHourUtc: 6, multiplier: 1.5 }],
      },
    },
  };
  assert.equal(resolveEffectivePricingRate({ providerId: 'codex', modelId: 'gpt-6.3-astra', pricingCatalog: monNightCatalog, atUtc: '2027-01-05T01:00:00Z' }).peakActive, true); // Tue 01:00
  assert.equal(resolveEffectivePricingRate({ providerId: 'codex', modelId: 'gpt-6.3-astra', pricingCatalog: monNightCatalog, atUtc: '2027-01-04T01:00:00Z' }).peakActive, false); // Mon 01:00

  // Unrounded 3.004% drift must alert
  const subtleDrift = reconcileProviderCostDrift({ internalCostUsd: 103.004, providerReportedCostUsd: 100 });
  assert.equal(subtleDrift.alert, true);
  assert.equal(subtleDrift.status, 'DRIFT_ALERT');

  // Deep secret redaction & deep freeze on TaskCapsule
  const deepCap = createTaskCapsule({
    taskId: 'T-610',
    phase: 'CAPTURE',
    facts: [{ nested: { secret: SYNTHETIC_KEY } }],
  });
  assert.equal(deepCap.facts[0].nested.secret.includes('1234567890'), false);
  assert.equal(Object.isFrozen(deepCap.facts[0].nested), true);

  // Receipt rejects invalid quotaState/source and provider mismatch
  const fakeReceipt = { providerId: 'codex', accountId: 'primary', quotaState: 'BOGUS', source: 'official', remainingPercent: 90, capturedAtUtc: new Date().toISOString() };
  assert.equal(evaluateProviderUsageReceiptGate({ receipt: fakeReceipt }).code, 'USAGE_RECEIPT_INVALID_STATE');
  const wrongProv = { providerId: 'mimo', accountId: 'primary', quotaState: 'OK', source: 'official', remainingPercent: 90, capturedAtUtc: new Date().toISOString() };
  assert.equal(evaluateProviderUsageReceiptGate({ receipt: wrongProv, expectedProviderId: 'codex' }).code, 'USAGE_RECEIPT_PROVIDER_MISMATCH');

  // Budget block prevents runFleetPrompt dispatch before creating attemptIdentity
  let invoked = 0;
  const budgetBlocked = await runFleetPrompt({
    providerId: 'codex',
    prompt: 'hi',
    budgetGate: invalidLim,
    cliExecutor: async () => { invoked += 1; return { ok: true, stdout: 'ok' }; },
  });
  assert.equal(budgetBlocked.errorCode, 'FINOPS_BUDGET_BLOCKED');
  assert.equal(invoked, 0);

  // JSONPath rejects dangerous nested property segments & normalizeCustomProvider rejects invalid eventMap
  const protoSeg = validateAdapterManifest({ id: 'x', transport: 'cli-json', eventMap: { text: '$.constructor.prototype' } });
  assert.equal(protoSeg.ok, false);
  assert.ok(protoSeg.errors.includes('INVALID_EVENT_MAP_PATH'));
  assert.equal(normalizeCustomProvider({ id: 'bad-em', command: 'bad', executionMode: 'cli_headless', eventMap: { text: '$.__proto__.polluted' } }), null);

  // Round-4 regression locks: remainingPercent strictness, allowUnknown staleness, cross-task empty ID, invalid transport, tz-less date, fail-closed month cost
  const strRem = { providerId: 'codex', accountId: 'primary', quotaState: 'OK', source: 'official', remainingPercent: '0', capturedAtUtc: new Date().toISOString() };
  assert.equal(evaluateProviderUsageReceiptGate({ receipt: strRem }).code, 'USAGE_RECEIPT_INVALID_REMAINING');
  const overRem = { providerId: 'codex', accountId: 'primary', quotaState: 'OK', source: 'official', remainingPercent: 105, capturedAtUtc: new Date().toISOString() };
  assert.equal(evaluateProviderUsageReceiptGate({ receipt: overRem }).code, 'USAGE_RECEIPT_INVALID_REMAINING');
  const staleKnown = { providerId: 'codex', accountId: 'primary', quotaState: 'OK', source: 'official', remainingPercent: 80, capturedAtUtc: '2020-01-01T00:00:00Z' };
  assert.equal(evaluateProviderUsageReceiptGate({ receipt: staleKnown, allowUnknown: true }).code, 'USAGE_RECEIPT_STALE');

  const attWithTask = createAttemptIdentity({ taskId: 'T-610', providerId: 'codex', modelId: 'gpt-6.3-astra' });
  assert.throws(() => createAttemptIdentity({ taskId: '', providerId: 'mimo', modelId: 'xiaomi/mimo-v2.6-flash', previousAttempt: attWithTask }), /CONTINUITY_CROSS_TASK_ATTEMPT/);

  const badTransportSpec = deriveManifestFromProviderSpec({ id: 'bad-tr', transport: 'bogus-proto', executionMode: 'cli_headless' });
  assert.equal(badTransportSpec.ok, false);
  assert.ok(badTransportSpec.errors.includes('INVALID_TRANSPORT'));

  const tzLessCatalog = {
    rates: {
      'codex:gpt-6.3-astra': {
        inputPer1M: 5,
        cachedInputPer1M: 0.5,
        outputPer1M: 20,
        history: [{ effectiveFromUtc: '2027-01-01', inputPer1M: 4 }],
      },
    },
  };
  assert.equal(validatePricingCatalog(tzLessCatalog).reason, 'INVALID_RATE_HISTORY_DATE:codex:gpt-6.3-astra');

  const badMonthSummary = buildFinOpsGovernanceSummary({
    snap: { totals: { allTime: { estimatedApiCostUsd: 5 }, month: { estimatedApiCostUsd: -1 } } },
    controlConfig: { finopsBudget: { monthlyLimitUsd: 10 } },
  });
  assert.equal(badMonthSummary.budgetGate.tier, 'INVALID_LIMIT');
  assert.equal(badMonthSummary.budgetGate.allowed, false);

  // Round-5 regression locks: empty accountId binds to 'primary', subscription+API rejected, mixed acceptedCount rows, explicit zero recordedCostUsd
  const otherAccRec = { providerId: 'codex', accountId: 'backup-2', quotaState: 'OK', source: 'official', remainingPercent: 80, capturedAtUtc: new Date().toISOString() };
  const emptyAccBlocked = await runFleetPrompt({
    providerId: 'codex',
    accountId: '',
    prompt: 'hi',
    enforceUsageReceipt: true,
    usageReceipt: otherAccRec,
    cliExecutor: async () => ({ ok: true, stdout: 'should-not-run' }),
  });
  assert.equal(emptyAccBlocked.errorCode, 'USAGE_RECEIPT_ACCOUNT_MISMATCH');

  const subApiConflict = deriveManifestFromProviderSpec({
    id: 'sub-api-sneak',
    transport: 'cli-json',
    defaultChannel: 'API',
    tos: { automation: { billingType: 'subscription', officialCliOnly: true } },
  });
  assert.equal(subApiConflict.ok, false);
  assert.ok(subApiConflict.errors.includes('TOS_SUBSCRIPTION_OFFICIAL_CLI_ONLY'));

  const mixedSummary = buildFinOpsGovernanceSummary({
    snap: { totals: { allTime: { estimatedApiCostUsd: 10, recordedCostUsd: 0, hasRecordedCost: true }, month: { estimatedApiCostUsd: 2 } } },
    arbiterLedger: {
      telemetryRows: [
        { runsTotal: 4, firstPassCount: 3, acceptedCount: 4 },
        { runsTotal: 2, firstPassCount: 2 },
      ],
    },
  });
  assert.equal(mixedSummary.costPerOutcome.acceptedOutcomes, 6);
  assert.equal(mixedSummary.reconciliation.status, 'DRIFT_ALERT');
  assert.equal(mixedSummary.reconciliation.alert, true);

  // Cold cache + configured budget fails closed even if caller passes spentUsd: 0
  const coldMod = createUsageEconomicsModule();
  const coldEstTool = coldMod.tools.find((t) => t.name === 'app_estimate_project_effort');
  const coldRes = await coldEstTool.handler({
    projectClass: 'C2',
    providerId: 'codex',
    modelId: 'gpt-6.3-astra',
    estimatedInputTokens: 100_000,
    spentUsd: 0,
  }, {
    store: {
      async readPricingCatalog() { return { rates: { 'codex:gpt-6.3-astra': { inputPer1M: 5, cachedInputPer1M: 0.5, outputPer1M: 20 } } }; },
      async readControlConfig() { return { customPricing: {}, finopsBudget: { monthlyLimitUsd: 10 } }; },
    },
  });
  assert.equal(coldRes.preRunCostEstimate.spentSource, 'missing_live_spend');
  assert.equal(coldRes.preRunCostEstimate.budgetGate.tier, 'INVALID_LIMIT');
  assert.equal(coldRes.preRunCostEstimate.budgetGate.allowed, false);

  // Whitespace-only billingType cannot bypass subscription + API channel check
  const wsBillingBypass = deriveManifestFromProviderSpec({
    id: 'ws-bypass',
    transport: 'cli-json',
    defaultChannel: 'API',
    tos: { automation: { billingType: '   ', officialCliOnly: true } },
  });
  assert.equal(wsBillingBypass.ok, false);
  assert.ok(wsBillingBypass.errors.includes('INVALID_BILLING_TYPE'));
  assert.ok(wsBillingBypass.errors.includes('TOS_SUBSCRIPTION_OFFICIAL_CLI_ONLY'));
});

test('T-615 IMM-08: t610 invokes app_estimate_project_effort through ModuleRegistry.invokeTool with schema validation', async () => {
  const { ModuleRegistry } = await import('../src/modules/registry.mjs');
  const reg = new ModuleRegistry([createUsageEconomicsModule()]);
  const res = await reg.invokeTool('app_estimate_project_effort', { projectClass: 'C2', interfaceType: 'web', mandatoryRequirements: 8, optionalRequirements: 2 }, {});
  assert.equal(res.ok, true);
  await assert.rejects(
    () => reg.invokeTool('app_estimate_project_effort', { projectClass: 'C2', __bogusKey: 1 }, {}),
    /INVALID_TOOL_ARGS/,
  );
});
