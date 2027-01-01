import { computeProviderHealth, discoverAllAdapters } from '../core/adapters.mjs';
import { readArbiterLedgerSnapshot } from '../core/arbiter-bridge.mjs';
import {
  buildProviderCacheEnvelope,
  compileStablePrefix,
  compressToolOutput,
  LocalCasCache,
  readCacheEngineStats,
  recordLocalCacheSaving,
} from '../core/cache-engine.mjs';
import { readCachedCliFreshness } from '../core/cli-freshness.mjs';
import { getPersistentLlmCircuitBreaker } from '../core/llm-circuit-breaker-store.mjs';
import { collectFleetContextXray, collectLiveContextXray } from '../core/context-xray.mjs';
import { collectAllTelemetry, resolvePricingRate } from '../core/telemetry-collector.mjs';
import { readAutoCalibrateSummary } from '../core/auto-calibrate-telemetry.mjs';
import { readTokenCraftGuardConfig, readTokenCraftSummary, writeTokenCraftGuardConfig } from '../core/token-craft-telemetry.mjs';
import { readUsageReceiptsDir } from '../core/usage-receipts.mjs';
import { buildFinOpsGovernanceSummary, estimatePreRunCostAndQuota } from '../core/finops-governance.mjs';
import { buildProviderUsageReceipt } from '../core/continuity-contracts.mjs';
import {
  computeSecretSafeTaskFingerprint,
  deriveLengthFramedCacheKey,
  evaluateMultiSignalRoute,
  injectPromptCacheBreakpoints,
} from '../core/wave-a-economy-cache.mjs';
import {
  collectTokenWatchSnapshot,
  readTokenWatchConfig,
  resetTokenWatchConfig,
  writeTokenWatchConfig,
} from '../core/token-watch.mjs';
import {
  buildMultiAccountPoolSummary,
  buildSafeAccountsExport,
  buildWaveCostBreakdown,
  MAX_FLEET_ACCOUNTS,
  normalizeFleetAccount,
  normalizeFleetAccountsList,
  normalizeProviderMetaMap,
} from '../core/multi-account-telemetry.mjs';

const STANDARD_DOMAINS = ['architecture', 'backend', 'ui', 'tests', 'security', 'review'];

function pickFreshnessForProvider(pid, adapter, arbExact, arbRows, cachedFreshness) {
  const c = cachedFreshness?.providers?.[pid] || null;
  const arbWithCli = arbExact?.cliLastCheckedUtc || arbExact?.cliVersion
    ? arbExact
    : arbRows.find((r) => r.cliLastCheckedUtc || r.cliVersion || (r.cliFreshnessStatus && r.cliFreshnessStatus !== 'NOT_CHECKED'));
  return {
    cliVersion: c?.cliVersion || arbWithCli?.cliVersion || adapter?.cliVersion || null,
    cliLatestVersion: c?.cliLatestVersion || arbWithCli?.cliLatestVersion || null,
    cliFreshnessStatus: c?.freshnessStatus || arbWithCli?.cliFreshnessStatus || 'NOT_CHECKED',
    cliLastCheckedUtc: c?.lastCheckedUtc || arbWithCli?.cliLastCheckedUtc || null,
  };
}

function normChannel(ch) {
  return ch === 'IDE_RELAY' ? 'IDE' : (ch || 'IDE');
}

export function buildFleetAnalytics({ adapters, controlConfig, scoreboard, snap, arbiterLedger, cachedFreshness }) {
  const sbById = new Map((scoreboard?.agents || []).map((a) => [a.id, a]));
  const arbiterMap = new Map();
  const arbiterByChMap = new Map();
  for (const row of arbiterLedger?.telemetryRows || []) {
    const ch = normChannel(row.channel);
    const chKey = `${row.providerId}::${row.modelId}::${ch}`;
    if (!arbiterByChMap.has(chKey)) arbiterByChMap.set(chKey, row);
    const key = `${row.providerId}::${row.modelId}`;
    const prev = arbiterMap.get(key);
    if (!prev || (Number(row.compositeScore) || 0) > (Number(prev.compositeScore) || 0)) {
      arbiterMap.set(key, row);
    }
  }

  const byChannel = {
    IDE: { providers: 0, greenProviders: 0, totalTokens: 0, costUsd: 0 },
    API: { providers: 0, greenProviders: 0, totalTokens: 0, costUsd: 0 },
    CLI: { providers: 0, greenProviders: 0, totalTokens: 0, costUsd: 0 },
  };

  const leaderboardMap = new Map();
  const domainRows = [];
  const activeArbiters = new Map();

  const modelSnapByKey = new Map((snap?.modelsBreakdown || []).map((m) => [`${m.providerId}::${m.modelId}`, m]));
  for (const [pid, adapter] of Object.entries(adapters?.all || {})) {
    const agCfg = controlConfig?.agents?.[pid] || { enabled: false, channel: adapter.defaultChannel || 'IDE', model: adapter.models?.[0]?.id || 'default', maxConcurrent: adapter.defaultMaxConcurrent || 1 };
    const sbEntry = sbById.get(pid) || null;
    const provUsage = snap?.byProvider?.[pid] || null;
    const health = computeProviderHealth({ adapter, agentConfig: agCfg, scoreboardEntry: sbEntry, usageProvider: provUsage });
    const ch = ['IDE', 'API', 'CLI'].includes(health.channel) ? health.channel : 'IDE';
    byChannel[ch].providers += 1; if (health.light === 'GREEN') byChannel[ch].greenProviders += 1;
    const wAll = provUsage?.windows?.allTime || {};
    byChannel[ch].totalTokens += Number(wAll.totalTokens || 0);
    byChannel[ch].costUsd = Math.round((byChannel[ch].costUsd + Number(wAll.estimatedApiCostUsd || 0)) * 10000) / 10000;
    const provArbRows = (arbiterLedger?.telemetryRows || []).filter((r) => r.providerId === pid);
    const totalArbRuns = provArbRows.reduce((s, r) => s + (Number(r.runsTotal) || 0), 0);
    const totalArbFirstPass = provArbRows.reduce((s, r) => s + (Number(r.firstPassCount) || 0), 0);
    const totalArbCostUsd = provArbRows.reduce((s, r) => s + (Number(r.costUsdTotal) || 0), 0);
    const maxArbScore = provArbRows.reduce((m, r) => Math.max(m, Number(r.compositeScore) || 0), 0);
    const activeModel = agCfg.model || adapter.models?.[0]?.id || 'default';
    const arbExact = arbiterByChMap.get(`${pid}::${activeModel}::${ch}`) || arbiterMap.get(`${pid}::${activeModel}`);
    const modelSnapAll = modelSnapByKey.get(`${pid}::${activeModel}`)?.windows?.allTime || null;
    const hasOtherModelRows = provArbRows.some((r) => r.modelId !== activeModel) || (snap?.modelsBreakdown || []).some((m) => m.providerId === pid && m.modelId !== activeModel);
    const scopedUsage = modelSnapAll || (!hasOtherModelRows ? wAll : {});
    const compositeScore = arbExact?.compositeScore ?? (maxArbScore || (sbEntry?.compositeScore ? Math.round(Number(sbEntry.compositeScore) * 100) : 0));
    const fresh = pickFreshnessForProvider(pid, adapter, arbExact, provArbRows, cachedFreshness);
    const effectiveTotalTokens = Math.max(Number(scopedUsage.totalTokens) || 0, Number(arbExact?.totalTokens) || 0);
    const effectiveCostUsd = Math.max(Number(scopedUsage.estimatedApiCostUsd) || 0, Number(arbExact?.costUsdTotal) || 0);
    const effectiveCacheSavingsUsd = Math.max(Number(scopedUsage.cacheSavingsUsd) || 0, Number(arbExact?.cacheSavingsTotal) || 0);
    let runsTotal = totalArbRuns || Number(sbEntry?.stats?.runs || 0);
    let firstPassRate = totalArbRuns > 0 ? Math.round((totalArbFirstPass / totalArbRuns) * 100) : (sbEntry?.stats?.firstPassRate ? Math.round(Number(sbEntry.stats.firstPassRate) * 100) : 0);
    let costPerFirstPassSuccessUsd = null;
    if (arbExact && Number(arbExact.runsTotal) > 0) {
      runsTotal = Number(arbExact.runsTotal); const exactFirstPass = Number(arbExact.firstPassCount) || 0;
      firstPassRate = Math.round((exactFirstPass / runsTotal) * 100);
      if (exactFirstPass > 0) costPerFirstPassSuccessUsd = Math.round((((Number(arbExact.costUsdTotal) || 0) > 0 ? Number(arbExact.costUsdTotal) : (Number(modelSnapAll?.estimatedApiCostUsd) || 0)) / exactFirstPass) * 10000) / 10000;
    } else if (totalArbFirstPass > 0) costPerFirstPassSuccessUsd = Math.round((totalArbCostUsd / totalArbFirstPass) * 10000) / 10000;
    activeArbiters.set(`${pid}::${activeModel}`, arbExact);
    leaderboardMap.set(`${pid}::${activeModel}`, {
      providerId: pid, displayName: adapter.displayName, modelId: activeModel, effortLevel: agCfg.reasoningEffort || arbExact?.effortLevel || 'default',
      channel: ch, enabled: Boolean(agCfg.enabled), healthLight: health.light, healthReason: health.reason,
      cliVersion: fresh.cliVersion, cliLatestVersion: fresh.cliLatestVersion, cliFreshnessStatus: fresh.cliFreshnessStatus, cliLastCheckedUtc: fresh.cliLastCheckedUtc,
      totalTokens: effectiveTotalTokens, costUsd: Math.round(effectiveCostUsd * 10000) / 10000, cacheSavingsUsd: Math.round(effectiveCacheSavingsUsd * 10000) / 10000,
      cacheHitPercent: Number(scopedUsage.cacheHitPercent || 0), runsTotal, firstPassRate, costPerFirstPassSuccessUsd, compositeScore: Number(compositeScore) || 0,
    });
    const scoresByDomain = {};
    for (const dom of STANDARD_DOMAINS) {
      const val = arbExact?.domainScores?.[dom] !== undefined ? Number(arbExact.domainScores[dom]) : (sbEntry?.domains?.[dom] !== undefined ? Number(sbEntry.domains[dom]) : null);
      scoresByDomain[dom] = val !== null && Number.isFinite(val) ? Math.round(val * 100) : null;
    }
    domainRows.push({ providerId: pid, displayName: adapter.displayName, channel: ch, healthLight: health.light, scores: scoresByDomain });
  }
  for (const m of snap?.modelsBreakdown || []) {
    const k = `${m.providerId}::${m.modelId}`, existing = leaderboardMap.get(k), wAll = m.windows?.allTime || {};
    const arb = activeArbiters.get(k) ?? arbiterMap.get(k);
    const mergedTokens = Math.max(Number(wAll.totalTokens) || 0, Number(arb?.totalTokens) || 0);
    const mergedCost = Math.max(Number(wAll.estimatedApiCostUsd) || 0, Number(arb?.costUsdTotal) || 0);
    const mergedSaved = Math.max(Number(wAll.cacheSavingsUsd) || 0, Number(arb?.cacheSavingsTotal) || 0);
    if (existing) {
      existing.totalTokens = Math.max(existing.totalTokens, mergedTokens); existing.costUsd = Math.max(existing.costUsd, Math.round(mergedCost * 10000) / 10000);
      existing.cacheSavingsUsd = Math.max(existing.cacheSavingsUsd, Math.round(mergedSaved * 10000) / 10000); existing.cacheHitPercent = Math.max(existing.cacheHitPercent, Number(wAll.cacheHitPercent) || 0);
    } else {
      const adapter = adapters?.all?.[m.providerId], agCfg = controlConfig?.agents?.[m.providerId] || {};
      const health = computeProviderHealth({ adapter, agentConfig: agCfg, scoreboardEntry: sbById.get(m.providerId) || null });
      const provArbRows = (arbiterLedger?.telemetryRows || []).filter((r) => r.providerId === m.providerId);
      const fresh = pickFreshnessForProvider(m.providerId, adapter, arb, provArbRows, cachedFreshness);
      const arbFirstPass = Number(arb?.firstPassCount) || 0, modelScopeCost = (Number(arb?.costUsdTotal) || 0) > 0 ? Number(arb.costUsdTotal) : mergedCost;
      leaderboardMap.set(k, {
        providerId: m.providerId, displayName: m.displayName || m.modelId, modelId: m.modelId, effortLevel: arb?.effortLevel || agCfg.reasoningEffort || 'default',
        channel: health.channel, enabled: Boolean(agCfg.enabled), healthLight: health.light, healthReason: health.reason,
        cliVersion: fresh.cliVersion, cliLatestVersion: fresh.cliLatestVersion, cliFreshnessStatus: fresh.cliFreshnessStatus, cliLastCheckedUtc: fresh.cliLastCheckedUtc,
        totalTokens: mergedTokens, costUsd: Math.round(mergedCost * 10000) / 10000, cacheSavingsUsd: Math.round(mergedSaved * 10000) / 10000,
        cacheHitPercent: Number(wAll.cacheHitPercent || 0), runsTotal: Number(arb?.runsTotal || 0),
        firstPassRate: arb?.runsTotal > 0 ? Math.round((arbFirstPass / arb.runsTotal) * 100) : 0,
        costPerFirstPassSuccessUsd: arbFirstPass > 0 ? Math.round((modelScopeCost / arbFirstPass) * 10000) / 10000 : null, compositeScore: Number(arb?.compositeScore || 0),
      });
    }
  }

  const leaderboard = [...leaderboardMap.values()].sort((a, b) => (
    (b.totalTokens - a.totalTokens) ||
    (b.compositeScore - a.compositeScore) ||
    a.providerId.localeCompare(b.providerId)
  ));

  return {
    byChannel,
    leaderboard,
    domainMatrix: {
      domains: STANDARD_DOMAINS,
      rows: domainRows,
    },
  };
}

function buildCacheAnalytics({ adapters, controlConfig, snap, arbiterLedger, localEngineStats, pricingCatalog }) {
  const customPricing = controlConfig?.customPricing || {};
  const periods = ['today', 'week', 'month', 'allTime'];
  const localByAgent = localEngineStats?.byAgent || {};

  let totalCasHits = 0;
  let totalCasMisses = 0;
  let totalCasTokensSaved = 0;
  let totalCompressionTokensSaved = 0;
  let totalLocalUsdSaved = 0;
  let totalPrefixLintRuns = 0;

  for (const row of Object.values(localByAgent)) {
    totalCasHits += Number(row?.casHits) || 0;
    totalCasMisses += Number(row?.casMisses) || 0;
    totalCasTokensSaved += Number(row?.casTokensSaved) || 0;
    totalCompressionTokensSaved += Number(row?.compressionTokensSaved) || 0;
    totalLocalUsdSaved += Number(row?.estimatedUsdSaved) || 0;
    totalPrefixLintRuns += Number(row?.prefixLintRuns) || 0;
  }

  const arbByPid = new Map();
  for (const row of arbiterLedger?.telemetryRows || []) {
    const cur = arbByPid.get(row.providerId) || { cachedTokens: 0, inputTokens: 0, cacheSavingsUsd: 0 };
    cur.cachedTokens += Number(row.tokensCachedTotal) || 0;
    cur.inputTokens += Number(row.tokensInTotal) || 0;
    cur.cacheSavingsUsd += Number(row.cacheSavingsTotal) || 0;
    arbByPid.set(row.providerId, cur);
  }

  const totalsByPeriod = {};
  for (const pKey of periods) {
    const b = snap?.totals?.[pKey] || {};
    const uncached = Number(b.uncachedInputTokens ?? Math.max(0, (Number(b.inputTokens) || 0) - (Number(b.cachedInputTokens) || 0)));
    const cached = Number(b.cachedInputTokens || 0);
    const write = Number(b.cacheWriteTokens || 0);
    const denom = uncached + cached + write;
    const hitPct = denom > 0 ? Math.round((cached / denom) * 1000) / 10 : 0;
    const providerSavedUsd = Number(b.cacheSavingsUsd || 0);
    const apiCostUsd = Number(b.estimatedApiCostUsd || 0);
    const includeLocal = pKey === 'allTime';
    const casTok = includeLocal ? totalCasTokensSaved : 0;
    const compTok = includeLocal ? totalCompressionTokensSaved : 0;
    const locUsd = includeLocal ? totalLocalUsdSaved : 0;
    const totalSavedUsd = Math.round((providerSavedUsd + locUsd) * 10000) / 10000;
    const hypotheticalFullUsd = apiCostUsd + totalSavedUsd;
    const costReductionPercent = hypotheticalFullUsd > 0 ? Math.round((totalSavedUsd / hypotheticalFullUsd) * 1000) / 10 : 0;

    totalsByPeriod[pKey] = {
      totalPromptTokens: denom,
      cachedInputTokens: cached,
      uncachedInputTokens: uncached,
      cacheWriteTokens: write,
      cacheHitPercent: hitPct,
      providerCacheSavingsUsd: Math.round(providerSavedUsd * 10000) / 10000,
      localCasTokensSaved: casTok,
      compressionTokensSaved: compTok,
      localSavingsUsd: Math.round(locUsd * 10000) / 10000,
      totalTokensSaved: cached + casTok + compTok,
      totalSavingsUsd: totalSavedUsd,
      estimatedApiCostUsd: Math.round(apiCostUsd * 10000) / 10000,
      costReductionPercent,
    };
  }

  const byAgent = [];
  for (const [pid, adapter] of Object.entries(adapters?.all || {})) {
    const agCfg = controlConfig?.agents?.[pid] || { enabled: false, channel: adapter.defaultChannel || 'IDE', model: adapter.models?.[0]?.id || 'default' };
    const health = computeProviderHealth({ adapter, agentConfig: agCfg });
    const provSnap = snap?.byProvider?.[pid] || null;
    const arbAgg = arbByPid.get(pid) || null;
    const loc = localByAgent[pid] || {};
    const activeModel = agCfg.model || adapter.models?.[0]?.id || 'default';
    const env = buildProviderCacheEnvelope({ providerId: pid, modelId: activeModel, staticTokens: 2048 });
    const rate = resolvePricingRate({ providerId: pid, modelId: activeModel, pricingCatalog, customPricing });

    const windows = {};
    let maxActivity = 0;
    for (const pKey of periods) {
      const wb = provSnap?.windows?.[pKey] || {};
      const arbCached = pKey === 'allTime' ? Math.max(0, Number(arbAgg?.cachedTokens || 0)) : 0;
      const arbInput = pKey === 'allTime' ? Math.max(0, Number(arbAgg?.inputTokens || 0)) : 0;
      const arbSaved = pKey === 'allTime' ? Math.max(0, Number(arbAgg?.cacheSavingsUsd || 0)) : 0;

      const sessCached = Number(wb.cachedInputTokens || 0);
      const sessUncached = Number(wb.uncachedInputTokens ?? Math.max(0, (Number(wb.inputTokens) || 0) - sessCached));
      const sessWrite = Number(wb.cacheWriteTokens || 0);

      // Avoid double counting if ARBITER also tracked same provider; take max of session logs vs ARBITER for allTime
      const cached = Math.max(sessCached, arbCached);
      const uncached = Math.max(sessUncached, Math.max(0, arbInput - arbCached));
      const write = sessWrite;
      const denom = uncached + cached + write;
      const hitPct = denom > 0 ? Math.round((cached / denom) * 1000) / 10 : 0;
      const fallbackRateUsd = cached > 0 && Number(wb.cacheSavingsUsd || 0) === 0 && arbSaved === 0
        ? (cached * Math.max(0, Number(rate.inputPer1M || 0) - Number(rate.cachedInputPer1M || 0))) / 1_000_000
        : 0;
      const provSavedUsd = Math.max(Number(wb.cacheSavingsUsd || 0), arbSaved, fallbackRateUsd);
      const includeLocal = pKey === 'allTime';
      const casTok = includeLocal ? Number(loc.casTokensSaved || 0) : 0;
      const compTok = includeLocal ? Number(loc.compressionTokensSaved || 0) : 0;
      const locUsd = includeLocal ? Number(loc.estimatedUsdSaved || 0) : 0;
      const totalSavedTok = cached + casTok + compTok;
      const totalSavedUsd = Math.round((provSavedUsd + locUsd) * 10000) / 10000;
      maxActivity = Math.max(maxActivity, denom + casTok + compTok);

      windows[pKey] = {
        totalPromptTokens: denom,
        cachedInputTokens: cached,
        uncachedInputTokens: uncached,
        cacheWriteTokens: write,
        cacheHitPercent: hitPct,
        casTokensSaved: casTok,
        compressionTokensSaved: compTok,
        providerCacheSavingsUsd: Math.round(provSavedUsd * 10000) / 10000,
        localSavingsUsd: Math.round(locUsd * 10000) / 10000,
        totalTokensSaved: totalSavedTok,
        totalSavingsUsd: totalSavedUsd,
      };
    }

    if (maxActivity <= 0 && !agCfg.enabled && health.light !== 'GREEN') continue;

    const allW = windows.allTime;
    let healthBadge = 'IDLE';
    if (allW.totalPromptTokens > 0) {
      healthBadge = allW.cacheHitPercent >= 70 ? 'OPTIMAL' : (allW.cacheHitPercent >= 40 ? 'GOOD' : 'LOW_HIT');
    } else if ((allW.casTokensSaved + allW.compressionTokensSaved) > 0) {
      healthBadge = 'LOCAL_ACTIVE';
    }

    byAgent.push({
      providerId: pid,
      displayName: adapter.displayName,
      activeModel,
      channel: health.channel,
      enabled: Boolean(agCfg.enabled),
      healthLight: health.light,
      strategy: env.mode,
      expectedDiscountPercent: env.expectedDiscountPercent,
      minTokens: env.minTokens,
      localCasHits: Number(loc.casHits || 0),
      localCasMisses: Number(loc.casMisses || 0),
      prefixLintAvgScore: Number(loc.prefixLintAvgScore || 0),
      healthBadge,
      recommendation: env.recommendation,
      windows,
    });
  }

  byAgent.sort((a, b) => (
    (b.windows.allTime.totalTokensSaved - a.windows.allTime.totalTokensSaved)
    || (b.windows.allTime.cacheHitPercent - a.windows.allTime.cacheHitPercent)
    || a.providerId.localeCompare(b.providerId)
  ));

  return {
    totals: totalsByPeriod,
    byAgent,
    localEngine: {
      scope: 'lifetime',
      entriesCount: Number(localEngineStats?.entriesCount || 0),
      totalCasHits,
      totalCasMisses,
      casTokensSaved: totalCasTokensSaved,
      compressionTokensSaved: totalCompressionTokensSaved,
      estimatedUsdSaved: Math.round(totalLocalUsdSaved * 10000) / 10000,
      prefixLintRuns: totalPrefixLintRuns,
      updatedAtUtc: localEngineStats?.updatedAtUtc || null,
    },
  };
}

export function createUsageEconomicsModule({ guardConfigPath = '' } = {}) {
  let cachedSnapshot = null;
  let cachedAtMs = 0;
  let snapshotInFlight = null;
  let snapshotGen = 0;

  function invalidateSnapshot() {
    snapshotGen += 1;
    cachedSnapshot = null;
    cachedAtMs = 0;
    snapshotInFlight = null;
  }

  function resolveGuardPath(ctx) {
    return String(guardConfigPath || ctx?.tokenCraftGuardPath || '').trim();
  }

  async function buildSnapshot(ctx, force = false) {
    const cacheAgeMs = Date.now() - cachedAtMs;
    if (cachedSnapshot && !force && cacheAgeMs >= 0 && cacheAgeMs < 8000) return cachedSnapshot;
    if (!force && snapshotInFlight) return snapshotInFlight;
    const gen = snapshotGen;
    const run = (async () => {
    const controlConfig = ctx.controlConfig || (await ctx.store.readControlConfig());
    const scoreboard = ctx.scoreboard || (await ctx.store.readScoreboard());
    const v2Root = ctx.roots?.v2Root || ctx.store?.roots?.v2Root || '';
    const [adapters, arbiterLedger, cachedFreshness, localEngineStats, pricingCatalog] = await Promise.all([
      discoverAllAdapters({ store: ctx.store, controlConfig, forceRefresh: Boolean(force) }),
      readArbiterLedgerSnapshot(v2Root),
      readCachedCliFreshness(ctx.store),
      readCacheEngineStats(ctx.store),
      ctx.store.readPricingCatalog(),
    ]);
    const baseSnap = await collectAllTelemetry({
      store: ctx.store,
      adapters,
      controlConfig,
      forceRefresh: Boolean(force),
    });
    const fleetAnalytics = buildFleetAnalytics({
      adapters,
      controlConfig,
      scoreboard,
      snap: baseSnap,
      arbiterLedger,
      cachedFreshness,
    });
    const cacheAnalytics = buildCacheAnalytics({
      adapters,
      controlConfig,
      snap: baseSnap,
      arbiterLedger,
      localEngineStats,
      pricingCatalog,
    });
    const tokenCraft = readTokenCraftSummary({ guardConfigPath: resolveGuardPath(ctx) });
    const autoCalibrate = readAutoCalibrateSummary();
    const thRaw = controlConfig?.limitAlertThresholds || {};
    const subWarnDays = Number.isFinite(Number(thRaw.subWarnDays)) ? Math.max(1, Math.min(60, Math.round(Number(thRaw.subWarnDays)))) : 7;
    const subCritDays = Number.isFinite(Number(thRaw.subCritDays)) ? Math.max(0, Math.min(Math.min(30, subWarnDays - 1), Math.round(Number(thRaw.subCritDays)))) : Math.min(3, subWarnDays - 1);
    const multiAccountPool = buildMultiAccountPoolSummary({
      byProvider: baseSnap.byProvider || {},
      customAccounts: controlConfig?.fleetAccounts || [],
      providerMeta: controlConfig?.providerMeta || {},
      subWarnDays,
      subCritDays,
    });
    const waveTelemetry = buildWaveCostBreakdown({
      records: baseSnap.recentSessionSamples || [],
      arbiterLedger,
    });
    let contextXray = { active: null, sessions: [] };
    let fleetContextXray = null;
    try { contextXray = collectLiveContextXray(); } catch { /* fail-soft */ }
    try { fleetContextXray = collectFleetContextXray(); } catch { /* fail-soft */ }
    const usageReceiptsSnap = readUsageReceiptsDir(ctx?.roots?.dataDir || '');
    const providerUsageReceipts = {};
    for (const [pid, provUsage] of Object.entries(baseSnap.byProvider || {})) {
      providerUsageReceipts[pid] = buildProviderUsageReceipt({ providerId: pid, usageProvider: provUsage });
    }
    const finopsGovernance = buildFinOpsGovernanceSummary({
      snap: baseSnap,
      fleetAnalytics,
      arbiterLedger,
      controlConfig,
      pricingCatalog,
      usageReceipts: usageReceiptsSnap,
      evaluatedAtUtc: new Date().toISOString(),
    });
    const nextSnapshot = {
      ...baseSnap,
      usageReceipts: usageReceiptsSnap,
      providerUsageReceipts,
      finopsGovernance,
      multiAccountPool,
      waveTelemetry,
      contextXray,
      fleetContextXray,
      pricingMeta: {
        isTemplateEstimate: Boolean(pricingCatalog?.isTemplateEstimate),
        referenceOnly: Boolean(pricingCatalog?.referenceOnly),
        verifiedOn: String(pricingCatalog?.verifiedOn || ''),
      },
      arbiterLedger,
      fleetAnalytics,
      cacheAnalytics,
      tokenCraft,
      autoCalibrate,
      cliFreshness: {
        checkedAtUtc: cachedFreshness?.checkedAtUtc || arbiterLedger.telemetrySummary?.lastCheckedUtc || null,
        autoCheckDue: Boolean(cachedFreshness?.autoCheckDue),
        upToDateCount: cachedFreshness?.summary?.upToDateCount ?? arbiterLedger.telemetrySummary?.upToDateCount ?? 0,
        updateAvailableCount: cachedFreshness?.summary?.updateAvailableCount ?? arbiterLedger.telemetrySummary?.updateAvailableCount ?? 0,
        notInstalledCount: cachedFreshness?.summary?.notInstalledCount ?? arbiterLedger.telemetrySummary?.notInstalledCount ?? 0,
        failedCount: cachedFreshness?.summary?.failedCount ?? 0,
      },
    };
    if (gen === snapshotGen) {
      cachedSnapshot = nextSnapshot;
      cachedAtMs = Date.now();
    }
    return nextSnapshot;
    })();
    if (!force) snapshotInFlight = run;
    try {
      return await run;
    } finally {
      if (snapshotInFlight === run) snapshotInFlight = null;
    }
  }

  return {
    id: 'usage-economics',
    tools: [
      {
        name: 'app_estimate_project_effort',
        title: 'Estimate Project Effort (P50/P80/P95)',
        description: 'Computes P50/P80/P95 calendar days, AI compute hours, human review hours, and task/run counts from project class, UI type, and requirements (explicitly marks illustrative vs empirical).',
        inputSchema: {
          type: 'object',
          properties: {
            projectClass: { type: 'string', enum: ['C1', 'C2', 'C3'] },
            interfaceType: { type: 'string', enum: ['none', 'cli', 'web', 'desktop'] },
            mandatoryRequirements: { type: 'integer', minimum: 1, maximum: 500 },
            optionalRequirements: { type: 'integer', minimum: 0, maximum: 500 },
            historicalProjects: { type: 'array', items: { type: 'object', additionalProperties: true } },
            providerId: { type: 'string' },
            modelId: { type: 'string' },
            estimatedInputTokens: { type: 'integer', minimum: 0 },
            estimatedCachedInputTokens: { type: 'integer', minimum: 0 },
            estimatedOutputTokens: { type: 'integer', minimum: 0 },
            agentCount: { type: 'integer', minimum: 1, maximum: 32 },
            budgetLimitUsd: { type: 'number', minimum: 0 },
            spentUsd: { type: 'number', minimum: 0 },
          },
        },
        visibility: ['app', 'model'],
        async handler(args, ctx) {
          const estimate = estimateProjectEffort(args || {});
          if (args?.providerId) {
            const [pricingCatalog, controlConfig] = ctx?.store
              ? await Promise.all([ctx.store.readPricingCatalog(), ctx.store.readControlConfig()])
              : [null, null];
            if (ctx?.store && (!cachedSnapshot || (Date.now() - cachedAtMs) >= 8000)) {
              try {
                await buildSnapshot(ctx, false);
              } catch {
                // Fail closed below via spentSource: 'missing_live_spend' when a budget limit is set
              }
            }
            const configuredLimit = controlConfig?.finopsBudget?.monthlyLimitUsd;
            const effectiveBudgetLimit = configuredLimit !== undefined && configuredLimit !== null && args.budgetLimitUsd !== undefined && args.budgetLimitUsd !== null
              ? Math.min(Number(configuredLimit), Number(args.budgetLimitUsd))
              : (configuredLimit ?? args.budgetLimitUsd ?? null);
            const rawLiveMonth = cachedSnapshot?.totals?.month?.estimatedApiCostUsd;
            const hasLiveMonth = typeof rawLiveMonth === 'number' && Number.isFinite(rawLiveMonth) && rawLiveMonth >= 0;
            const hasCallerSpent = args.spentUsd !== undefined && args.spentUsd !== null;
            const callerSpent = hasCallerSpent ? Number(args.spentUsd) : 0;
            const hasBudgetLimit = effectiveBudgetLimit !== null && effectiveBudgetLimit !== undefined && effectiveBudgetLimit !== '';
            let effectiveSpentUsd;
            let spentSource = 'live_cache';
            if (hasLiveMonth) {
              effectiveSpentUsd = Number.isFinite(callerSpent) && callerSpent >= 0
                ? Math.max(callerSpent, rawLiveMonth)
                : callerSpent;
            } else if (hasBudgetLimit) {
              effectiveSpentUsd = NaN;
              spentSource = 'missing_live_spend';
            } else {
              effectiveSpentUsd = hasCallerSpent ? callerSpent : 0;
              spentSource = hasCallerSpent ? 'caller_unverified' : 'unbounded';
            }
            const preRunCostEstimate = {
              ...estimatePreRunCostAndQuota({
                providerId: args.providerId,
                modelId: args.modelId || 'default',
                estimatedInputTokens: args.estimatedInputTokens || 0,
                estimatedCachedInputTokens: args.estimatedCachedInputTokens || 0,
                estimatedOutputTokens: args.estimatedOutputTokens || 0,
                agentCount: args.agentCount || 1,
                pricingCatalog,
                customPricing: controlConfig?.customPricing || {},
                budgetLimitUsd: effectiveBudgetLimit,
                spentUsd: effectiveSpentUsd,
                atUtc: new Date().toISOString(),
              }),
              spentSource,
            };
            return { ok: true, estimate, preRunCostEstimate };
          }
          return { ok: true, estimate };
        },
      },
      {
        name: 'app_refresh_usage',
        title: 'Refresh Token, Quota & Cost Telemetry',
        description: 'Re-scans local session telemetry (today, 7d week, 30d month, allTime), Antigravity quotas, Codex rate limits, Claude usage, and ARBITER SQLite WAL ledger.',
        inputSchema: {
          type: 'object',
          properties: {},
        },
        visibility: ['app', 'model'],
        async handler(_args, ctx) {
          const snap = await buildSnapshot(ctx, true);
          await ctx.store.appendOperatorAudit(
            'refresh_usage',
            'telemetry',
            `today=${snap.totals.today.totalTokens}, month=${snap.totals.month.totalTokens}`,
          );
          return { ok: true, usage: snap };
        },
      },
      {
        name: 'app_update_model_pricing',
        title: 'Update Model Token Pricing Rate',
        description: 'Updates per-1M USD input/cached/output rates and billingMode (subscription_included vs api_payg) for a model.',
        inputSchema: {
          type: 'object',
          properties: {
            modelKey: { type: 'string' },
            inputPer1M: { type: 'number', minimum: 0 },
            cachedInputPer1M: { type: 'number', minimum: 0 },
            outputPer1M: { type: 'number', minimum: 0 },
            billingMode: { type: 'string', enum: ['subscription_included', 'api_payg'] },
          },
          required: ['modelKey', 'inputPer1M', 'cachedInputPer1M', 'outputPer1M'],
        },
        visibility: ['app', 'model'],
        async handler(args, ctx) {
          const modelKey = String(args?.modelKey || '').trim();
          if (!modelKey) throw new Error('INVALID_MODEL_KEY');
          const inp = Number(args.inputPer1M);
          const cached = Number(args.cachedInputPer1M);
          const out = Number(args.outputPer1M);
          if (![inp, cached, out].every((n) => Number.isFinite(n) && n >= 0)) {
            throw new Error('INVALID_PRICING_VALUES');
          }
          const billingMode = args.billingMode === 'api_payg' ? 'api_payg' : 'subscription_included';

          const savedCfg = await ctx.store.mutateControlConfig((cfg) => {
            cfg.customPricing[modelKey] = {
              inputPer1M: Math.round(inp * 10000) / 10000,
              cachedInputPer1M: Math.round(cached * 10000) / 10000,
              outputPer1M: Math.round(out * 10000) / 10000,
              billingMode,
            };
          });
          invalidateSnapshot();
          await ctx.store.appendOperatorAudit(
            'update_model_pricing',
            modelKey,
            `in=${inp}, cached=${cached}, out=${out}, mode=${billingMode}`,
          );
          return { ok: true, modelKey, rate: savedCfg.customPricing[modelKey] };
        },
      },
      {
        name: 'app_cache_engine_action',
        title: '4-Tier Prompt, CAS & CLI-Compression Cache Engine',
        description: 'Inspects cache telemetry, lints & compiles stable prompts, compresses verbose CLI/test output, or reads/writes/clears deterministic local CAS.',
        inputSchema: {
          type: 'object',
          properties: {
            action: { type: 'string', enum: ['status', 'lint_prefix', 'compress_output', 'cas_put', 'cas_get', 'cas_prune', 'clear_local_cache'] },
            providerId: { type: 'string' },
            modelId: { type: 'string' },
            projectId: { type: 'string' },
            specEpoch: { type: 'integer', minimum: 1 },
            systemPrompt: { type: 'string' },
            tools: { type: 'array' },
            repoContext: { type: 'string' },
            dynamicContext: { type: 'string' },
            fuzzySemanticCacheRequested: { type: 'boolean' },
            rawText: { type: 'string' },
            mode: { type: 'string', enum: ['auto', 'test', 'build', 'git', 'generic'] },
            key: { type: 'string' },
            value: {},
            tokens: { type: 'number', minimum: 0 },
          },
          required: ['action'],
        },
        visibility: ['app', 'model'],
        async handler(args, ctx) {
          const action = String(args?.action || 'status');
          const cas = new LocalCasCache({ store: ctx.store });
          if (action === 'status') {
            const snap = await buildSnapshot(ctx, Boolean(args?.forceRefresh));
            return { ok: true, cacheAnalytics: snap.cacheAnalytics };
          }
          if (action === 'lint_prefix') {
            const compiled = compileStablePrefix({
              projectId: args.projectId || 'default',
              specEpoch: args.specEpoch || 1,
              modelId: args.modelId || 'default',
              providerId: args.providerId || 'codex',
              systemPrompt: args.systemPrompt || '',
              tools: Array.isArray(args.tools) ? args.tools : [],
              repoContext: args.repoContext || '',
              dynamicContext: args.dynamicContext || '',
              autoStabilize: true,
              fuzzySemanticCacheRequested: Boolean(args.fuzzySemanticCacheRequested),
            });
            await recordLocalCacheSaving(ctx.store, {
              providerId: args.providerId || 'global',
              kind: 'prefix_lint',
              lintScore: compiled.lint.score,
            });
            invalidateSnapshot();
            return { ok: true, compiled };
          }
          const resolveInputRate = async (providerId) => {
            let inputPer1M = 2.0;
            let rateSource = 'fallback_default';
            try {
              const [cfg, cat] = await Promise.all([
                ctx.store.readControlConfig?.(),
                ctx.store.readPricingCatalog?.(),
              ]);
              const activeModel = args.modelId || cfg?.agents?.[providerId]?.model || 'default';
              const resolved = resolvePricingRate({
                providerId,
                modelId: activeModel,
                pricingCatalog: cat || {},
                customPricing: cfg?.customPricing || {},
              });
              const rawRate = resolved?.inputPer1M;
              const r = (rawRate !== '' && rawRate !== null && rawRate !== undefined && typeof rawRate !== 'boolean') ? Number(rawRate) : NaN;
              if (Number.isFinite(r) && r >= 0 && resolved.rateSource !== 'unconfigured') {
                inputPer1M = r;
                rateSource = resolved?.rateSource || 'reference_catalog';
              }
            } catch {
              // Keep honest fallback_default marker
            }
            return { inputPer1M, rateSource };
          };
          if (action === 'compress_output') {
            const compressed = compressToolOutput(args.rawText || '', { mode: args.mode || 'auto' });
            const providerId = String(args.providerId || 'global');
            const { inputPer1M, rateSource } = await resolveInputRate(providerId);
            const usdSaved = (compressed.tokensSaved * inputPer1M) / 1_000_000;
            await recordLocalCacheSaving(ctx.store, {
              providerId,
              kind: 'compression',
              tokensSaved: compressed.tokensSaved,
              usdSaved,
            });
            invalidateSnapshot();
            return { ok: true, compressed, rateSource, inputPer1M, usdSaved };
          }
          if (action === 'cas_put') {
            const res = await cas.put({
              key: args.key || LocalCasCache.makeKey({ action: 'put', payload: args.value ?? '' }),
              value: args.value ?? '',
              providerId: args.providerId || 'global',
              tokens: args.tokens,
            });
            invalidateSnapshot();
            return res;
          }
          if (action === 'cas_get') {
            const res = await cas.get({ key: String(args.key || ''), providerId: args.providerId || 'global', resolveInputRate });
            invalidateSnapshot();
            return { ok: true, ...res };
          }
          if (action === 'cas_prune') {
            const res = await cas.prune();
            invalidateSnapshot();
            return { ok: true, ...res };
          }
          if (action === 'clear_local_cache') {
            const res = await cas.clear();
            invalidateSnapshot();
            await ctx.store.appendOperatorAudit('clear_local_cache', 'cache_engine', 'Cleared local CAS & engine counters');
            return res;
          }
          throw new Error(`UNSUPPORTED_CACHE_ACTION:${action}`);
        },
      },
      {
        name: 'app_token_craft_guard_config',
        title: 'Token Craft 3-Level Context & KV-Cache Guard Settings',
        description: 'Reads or updates the live Token Craft Context & KV-Cache Guard policy (off, banner, hard_stop, auto_handoff) shared with Antigravity hooks.',
        inputSchema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            action: { type: 'string', enum: ['get', 'update'] },
            mode: { type: 'string', enum: ['off', 'banner', 'hard_stop', 'auto_handoff'] },
            warnThresholds: { type: 'array', maxItems: 8, items: { type: 'number', minimum: 50_000, maximum: 900_000 } },
            hardStopThreshold: { type: 'number', minimum: 50_000, maximum: 900_000 },
            autoHandoffThreshold: { type: 'number', minimum: 50_000, maximum: 900_000 },
            blockLongWaits: { type: 'boolean' },
            longWaitContextThreshold: { type: 'number', minimum: 50_000, maximum: 900_000 },
            longWaitMinSec: { type: 'number', minimum: 60, maximum: 3600 },
            warnIdleTtl: { type: 'boolean' },
            idleTtlSec: { type: 'number', minimum: 60, maximum: 3600 },
            warnModelSwitch: { type: 'boolean' },
            autoWrapNoisyCommands: { type: 'boolean' },
          },
          required: ['action'],
        },
        visibility: ['app', 'model'],
        async handler(args, ctx) {
          const action = String(args?.action || 'get');
          const cfgPath = resolveGuardPath(ctx);
          if (action === 'get') {
            return { ok: true, guardConfig: readTokenCraftGuardConfig({ configPath: cfgPath }) };
          }
          if (action === 'update') {
            const patch = {};
            for (const k of [
              'mode',
              'warnThresholds',
              'hardStopThreshold',
              'autoHandoffThreshold',
              'blockLongWaits',
              'longWaitContextThreshold',
              'longWaitMinSec',
              'warnIdleTtl',
              'idleTtlSec',
              'warnModelSwitch',
              'autoWrapNoisyCommands',
            ]) {
              if (args?.[k] !== undefined) patch[k] = args[k];
            }
            const res = writeTokenCraftGuardConfig(patch, { configPath: cfgPath });
            invalidateSnapshot();
            await ctx.store?.appendOperatorAudit?.('update_tc_guard', 'token_craft_guard', `mode=${res.config.mode}`);
            return { ok: true, source: res.source, guardConfig: res.config };
          }
          throw new Error(`UNSUPPORTED_GUARD_ACTION:${action}`);
        },
      },
      {
        name: 'app_token_watch',
        title: 'Token Watch Live Telemetry & Thresholds',
        description: 'App-only polling and threshold configuration for the live Token Watch side-pane widget.',
        authPolicy: (args) => (['poll', 'get_config'].includes(args?.action) ? 'public-read' : 'authenticated-write'),
        inputSchema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            action: { type: 'string', enum: ['poll', 'get_config', 'save_config', 'reset_config'] },
            windowMinutes: { type: 'integer', minimum: 5, maximum: 180 },
            config: {
              type: 'object',
              additionalProperties: false,
              properties: {
                windowMinutes: { type: 'integer', minimum: 5, maximum: 180 },
                pollIntervalSec: { type: 'integer', minimum: 5, maximum: 120 },
                warnBurn2h30Pct: { type: 'number', minimum: 10, maximum: 150 },
                critBurn2h30Pct: { type: 'number', minimum: 15, maximum: 200 },
                warnContextK: { type: 'integer', minimum: 50, maximum: 900 },
                critContextK: { type: 'integer', minimum: 60, maximum: 1000 },
                warnNeonPct: { type: 'number', minimum: 5, maximum: 95 },
                critNeonPct: { type: 'number', minimum: 10, maximum: 100 },
                alertOnXHigh: { type: 'boolean' },
                warnCacheHitPct: { type: 'number', minimum: 50, maximum: 99 },
                critCacheHitPct: { type: 'number', minimum: 30, maximum: 98 },
                critColdMisses: { type: 'integer', minimum: 1, maximum: 30 },
                leakDiffThreshold: { type: 'integer', minimum: 2, maximum: 50 },
                quotaPctPerRawM: { type: 'number', minimum: 1, maximum: 20 },
              },
            },
          },
          required: ['action'],
        },
        visibility: ['app'],
        async handler(args, ctx) {
          const action = String(args?.action || 'poll');
          const dataDir = ctx?.roots?.dataDir || '';
          const pluginRoot = ctx?.roots?.pluginRoot || '';
          if (action === 'get_config') {
            const cfg = readTokenWatchConfig({ dataDir });
            return { ok: true, source: cfg.source, config: cfg.config };
          }
          if (action === 'save_config') {
            const saved = writeTokenWatchConfig(args?.config || {}, { dataDir });
            const snapshot = await collectTokenWatchSnapshot({ dataDir, pluginRoot });
            await ctx.store?.appendOperatorAudit?.('update_token_watch_config', 'token_watch', `burn=${saved.config.critBurn2h30Pct}% ctx=${saved.config.critContextK}K`);
            return { ok: true, source: saved.source, config: saved.config, snapshot };
          }
          if (action === 'reset_config') {
            const reset = resetTokenWatchConfig({ dataDir });
            const snapshot = await collectTokenWatchSnapshot({ dataDir, pluginRoot });
            await ctx.store?.appendOperatorAudit?.('reset_token_watch_config', 'token_watch', 'defaults');
            return { ok: true, source: reset.source, config: reset.config, snapshot };
          }
          if (action === 'poll') {
            const baseCfg = readTokenWatchConfig({ dataDir }).config;
            const override = Number.isInteger(args?.windowMinutes)
              ? { ...baseCfg, windowMinutes: args.windowMinutes }
              : null;
            const snapshot = await collectTokenWatchSnapshot({
              dataDir,
              pluginRoot,
              configOverride: override,
            });
            return { ok: true, snapshot };
          }
          throw new Error(`UNSUPPORTED_TOKEN_WATCH_ACTION:${action}`);
        },
      },
      {
        name: 'app_fleet_accounts',
        title: 'Manage Multi-Account AI Fleet Pool',
        description: 'Lists, upserts, toggles, removes additional AI accounts, sets provider account/subscription/dual-window metadata, or updates alert thresholds.',
        authPolicy: (args) => (args?.action === 'list' ? 'public-read' : (args?.action === 'safe_export' ? 'authenticated-read' : 'authenticated-write')),
        inputSchema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            action: { type: 'string', enum: ['list', 'safe_export', 'upsert', 'toggle', 'remove', 'set_thresholds', 'set_provider_meta'] },
            accountId: { type: 'string', maxLength: 64 },
            providerId: { type: 'string', maxLength: 64 },
            enabled: { type: 'boolean' },
            warnPct: { type: 'number', minimum: 5, maximum: 80 },
            critPct: { type: 'number', minimum: 1, maximum: 50 },
            subWarnDays: { type: 'number', minimum: 1, maximum: 60 },
            subCritDays: { type: 'number', minimum: 0, maximum: 30 },
            providerMeta: {
              type: 'object',
              additionalProperties: false,
              properties: {
                accountName: { type: 'string', maxLength: 100 },
                plan: { type: 'string', maxLength: 40 },
                subscriptionExpiresAt: { type: ['string', 'null'], maxLength: 40 },
                subscriptionAutoRenew: { type: 'boolean' },
                hourlyLimitPct: { type: ['number', 'null'], minimum: 0, maximum: 100 },
                weeklyLimitPct: { type: ['number', 'null'], minimum: 0, maximum: 100 },
                hourlyResetIso: { type: ['string', 'null'], maxLength: 40 },
                weeklyResetIso: { type: ['string', 'null'], maxLength: 40 },
                note: { type: 'string', maxLength: 140 },
              },
            },
            account: {
              type: 'object',
              additionalProperties: false,
              properties: {
                id: { type: 'string', minLength: 1, maxLength: 64 },
                providerId: { type: 'string', minLength: 1, maxLength: 64 },
                providerName: { type: 'string', maxLength: 80 },
                label: { type: 'string', maxLength: 80 },
                accountName: { type: 'string', maxLength: 100 },
                plan: { type: 'string', maxLength: 40 },
                enabled: { type: 'boolean' },
                limitPct: { type: 'number', minimum: 0, maximum: 100 },
                hourlyLimitPct: { type: ['number', 'null'], minimum: 0, maximum: 100 },
                weeklyLimitPct: { type: ['number', 'null'], minimum: 0, maximum: 100 },
                hourlyResetIso: { type: ['string', 'null'], maxLength: 40 },
                weeklyResetIso: { type: ['string', 'null'], maxLength: 40 },
                subscriptionExpiresAt: { type: ['string', 'null'], maxLength: 40 },
                subscriptionAutoRenew: { type: 'boolean' },
                limitNote: { type: 'string', maxLength: 140 },
                cacheHitPercent: { type: 'number', minimum: 0, maximum: 100 },
                resetIso: { type: 'string', maxLength: 40 },
                tokens: {
                  type: 'object',
                  additionalProperties: false,
                  properties: {
                    lastHour: { type: 'integer', minimum: 0 },
                    today: { type: 'integer', minimum: 0 },
                    week: { type: 'integer', minimum: 0 },
                    month: { type: 'integer', minimum: 0 },
                    allTime: { type: 'integer', minimum: 0 },
                  },
                },
              },
            },
          },
          required: ['action'],
        },
        visibility: ['app', 'model'],
        async handler(args, ctx) {
          const action = String(args?.action || 'list');
          if (action === 'list') {
            const cfg = await ctx.store.readControlConfig();
            return { ok: true, accounts: normalizeFleetAccountsList(cfg?.fleetAccounts || []) };
          }
          if (action === 'safe_export') {
            const cfg = await ctx.store.readControlConfig();
            return {
              ok: true,
              export: buildSafeAccountsExport({
                accounts: cfg?.fleetAccounts || [],
                providerMeta: cfg?.providerMeta || {},
              }),
            };
          }
          if (action === 'upsert') {
            const norm = normalizeFleetAccount(args?.account);
            if (!norm) throw new Error('INVALID_FLEET_ACCOUNT');
            if (norm.id.endsWith('-primary')) throw new Error('RESERVED_FLEET_ACCOUNT_ID');
            const saved = await ctx.store.mutateControlConfig((cfg) => {
              const cur = normalizeFleetAccountsList(cfg.fleetAccounts || []);
              const idx = cur.findIndex((a) => a.id === norm.id);
              if (idx >= 0) cur[idx] = norm;
              else {
                if (cur.length >= MAX_FLEET_ACCOUNTS) throw new Error('FLEET_ACCOUNTS_LIMIT_REACHED');
                cur.push(norm);
              }
              cfg.fleetAccounts = cur;
            });
            invalidateSnapshot();
            await ctx.store?.appendOperatorAudit?.('upsert_fleet_account', 'fleet_accounts', `${norm.providerId}:${norm.id}`);
            return { ok: true, account: norm, accounts: normalizeFleetAccountsList(saved?.fleetAccounts || []) };
          }
          if (action === 'toggle') {
            const targetId = String(args?.accountId || '').trim().toLowerCase();
            if (!targetId) throw new Error('INVALID_FLEET_ACCOUNT_ID');
            const saved = await ctx.store.mutateControlConfig((cfg) => {
              const cur = normalizeFleetAccountsList(cfg.fleetAccounts || []);
              const row = cur.find((a) => a.id === targetId);
              if (!row) throw new Error(`FLEET_ACCOUNT_NOT_FOUND:${targetId}`);
              row.enabled = args?.enabled === undefined ? !row.enabled : Boolean(args.enabled);
              cfg.fleetAccounts = cur;
            });
            invalidateSnapshot();
            await ctx.store?.appendOperatorAudit?.('toggle_fleet_account', 'fleet_accounts', targetId);
            return { ok: true, accounts: normalizeFleetAccountsList(saved?.fleetAccounts || []) };
          }
          if (action === 'set_thresholds') {
            const warnRaw = Number(args?.warnPct);
            const critRaw = Number(args?.critPct);
            const subWarnRaw = Number(args?.subWarnDays);
            const subCritRaw = Number(args?.subCritDays);
            let savedTh = null;
            await ctx.store.mutateControlConfig((cfg) => {
              const prev = cfg.limitAlertThresholds || {};
              const warnPct = Number.isFinite(warnRaw) ? Math.max(5, Math.min(80, Math.round(warnRaw))) : (Number(prev.warnPct) || 20);
              const critPct = Number.isFinite(critRaw) ? Math.max(1, Math.min(Math.min(50, warnPct - 1), Math.round(critRaw))) : Math.min(Number(prev.critPct) || 10, warnPct - 1);
              const subWarnDays = Number.isFinite(subWarnRaw) ? Math.max(1, Math.min(60, Math.round(subWarnRaw))) : (Number(prev.subWarnDays) || 7);
              const subCritDays = Number.isFinite(subCritRaw) ? Math.max(0, Math.min(Math.min(30, subWarnDays - 1), Math.round(subCritRaw))) : Math.min(Number(prev.subCritDays ?? 3), subWarnDays - 1);
              savedTh = { warnPct, critPct, subWarnDays, subCritDays };
              cfg.limitAlertThresholds = savedTh;
            });
            invalidateSnapshot();
            await ctx.store?.appendOperatorAudit?.('set_limit_thresholds', 'fleet_accounts', `warn=${savedTh.warnPct}, crit=${savedTh.critPct}, subWarn=${savedTh.subWarnDays}d, subCrit=${savedTh.subCritDays}d`);
            return { ok: true, limitAlertThresholds: savedTh };
          }
          if (action === 'set_provider_meta') {
            const pid = String(args?.providerId || '').trim().toLowerCase();
            if (!/^[a-z0-9_-]{1,64}$/.test(pid) || ['__proto__', 'constructor', 'prototype'].includes(pid)) {
              throw new Error('INVALID_PROVIDER_ID');
            }
            const patchObj = args?.providerMeta && typeof args.providerMeta === 'object' ? args.providerMeta : {};
            const saved = await ctx.store.mutateControlConfig((cfg) => {
              const curMap = normalizeProviderMetaMap(cfg.providerMeta || {});
              const prev = curMap[pid] || {};
              const mergedPatch = { ...prev, ...patchObj };
              const norm = normalizeProviderMetaMap({ [pid]: mergedPatch })[pid];
              curMap[pid] = norm;
              cfg.providerMeta = curMap;
            });
            invalidateSnapshot();
            await ctx.store?.appendOperatorAudit?.('set_provider_meta', 'fleet_accounts', `${pid}`);
            return { ok: true, providerId: pid, providerMeta: saved?.providerMeta?.[pid] || null };
          }
          if (action === 'remove') {
            const targetId = String(args?.accountId || '').trim().toLowerCase();
            if (!targetId) throw new Error('INVALID_FLEET_ACCOUNT_ID');
            const saved = await ctx.store.mutateControlConfig((cfg) => {
              const cur = normalizeFleetAccountsList(cfg.fleetAccounts || []);
              const next = cur.filter((a) => a.id !== targetId);
              if (next.length === cur.length) throw new Error(`FLEET_ACCOUNT_NOT_FOUND:${targetId}`);
              cfg.fleetAccounts = next;
            });
            invalidateSnapshot();
            await ctx.store?.appendOperatorAudit?.('remove_fleet_account', 'fleet_accounts', targetId);
            return { ok: true, accounts: normalizeFleetAccountsList(saved?.fleetAccounts || []) };
          }
          throw new Error(`UNSUPPORTED_FLEET_ACCOUNTS_ACTION:${action}`);
        },
      },
    ],

    async getSummary(ctx) {
      const snap = await buildSnapshot(ctx, ctx?.options?.forceRefresh === true);
      const alerts = [];

      const cfg = ctx?.controlConfig || (await ctx.store?.readControlConfig?.()) || {};
      const savedTh = cfg?.limitAlertThresholds || {};
      const warnPct = Number.isFinite(Number(savedTh.warnPct)) ? Math.max(5, Math.min(80, Math.round(Number(savedTh.warnPct)))) : 20;
      const critPct = Number.isFinite(Number(savedTh.critPct)) ? Math.max(1, Math.min(Math.min(50, warnPct - 1), Math.round(Number(savedTh.critPct)))) : 10;
      const subWarnDays = Number.isFinite(Number(savedTh.subWarnDays)) ? Math.max(1, Math.min(60, Math.round(Number(savedTh.subWarnDays)))) : 7;
      const subCritDays = Number.isFinite(Number(savedTh.subCritDays)) ? Math.max(0, Math.min(Math.min(30, subWarnDays - 1), Math.round(Number(savedTh.subCritDays)))) : Math.min(3, subWarnDays - 1);
      snap.limitAlertThresholds = { warnPct, critPct, subWarnDays, subCritDays };

      const activeJobs = typeof ctx?.supervisor?.listJobs === 'function' ? ctx.supervisor.listJobs() : [];
      snap.activeWorkerProviders = Array.isArray(activeJobs)
        ? activeJobs.map((j) => ({ providerId: j?.providerId || j?.agent || '', task: j?.label || j?.id || '' })).filter((j) => j.providerId)
        : [];

      const poolByProv = Object.values(snap?.multiAccountPool?.byProvider || {});
      const poolAccounts = Array.isArray(snap?.multiAccountPool?.accounts) ? snap.multiAccountPool.accounts : [];
      snap.limitAlerts = poolByProv
        .map((p) => {
          const vals = [p?.hourlyRemainingPercent, p?.weeklyRemainingPercent, p?.avgRemainingPercent]
            .filter((v) => v !== null && v !== undefined && Number.isFinite(Number(v)))
            .map(Number);
          if (!vals.length) return null;
          const pct = Math.min(...vals);
          if (!Number.isFinite(pct) || pct > warnPct) return null;
          const provAccounts = poolAccounts.filter((a) => String(a?.providerId || '').toLowerCase() === String(p?.providerId || '').toLowerCase());
          const hasBackupAccount = provAccounts.some((a) => !a.enabled && (a.limitPct === undefined || a.limitPct === null || Number(a.limitPct) > warnPct));
          const hourly = p?.hourlyRemainingPercent != null && Number.isFinite(Number(p.hourlyRemainingPercent)) ? Number(p.hourlyRemainingPercent) : null;
          const weekly = p?.weeklyRemainingPercent != null && Number.isFinite(Number(p.weeklyRemainingPercent)) ? Number(p.weeklyRemainingPercent) : null;
          return {
            providerId: p.providerId,
            displayName: p.displayName || p.providerId,
            accountName: p.accountName || '',
            remainingPct: Math.round(pct * 10) / 10,
            hourlyRemainingPercent: hourly,
            weeklyRemainingPercent: weekly,
            bottleneckWindow: (hourly !== null && weekly !== null) ? (weekly < hourly ? 'weekly' : 'hourly') : (weekly !== null ? 'weekly' : (hourly !== null ? 'hourly' : p.bottleneckWindow || null)),
            weeklyBottleneck: hourly !== null && weekly !== null && hourly > warnPct && weekly <= warnPct,
            hourlyResetIso: p.hourlyResetIso || '',
            weeklyResetIso: p.weeklyResetIso || '',
            resetIso: p.resetIso || '',
            level: pct <= critPct ? 'crit' : 'warn',
            hasBackupAccount,
            accountCount: provAccounts.length,
          };
        })
        .filter(Boolean)
        .sort((a, b) => a.remainingPct - b.remainingPct);

      for (const la of snap.limitAlerts) {
        const winTxt = la.bottleneckWindow === 'weekly'
          ? `недельный ${la.remainingPct}%${la.hourlyRemainingPercent !== null ? ` (часовой ${la.hourlyRemainingPercent}%)` : ''}`
          : (la.bottleneckWindow === 'hourly' ? `часовой ${la.remainingPct}%` : `${la.remainingPct}%`);
        alerts.push({
          severity: la.level === 'crit' ? 'danger' : 'warn',
          code: la.level === 'crit' ? 'PROVIDER_CRITICAL_QUOTA' : 'PROVIDER_LOW_QUOTA',
          title: `${la.level === 'crit' ? 'Критический' : 'Низкий'} лимит ${la.displayName}${la.accountName ? ` (${la.accountName})` : ''}: ${winTxt}`,
          message: la.hasBackupAccount
            ? 'Доступен резервный аккаунт — переключитесь или увеличьте лимит.'
            : 'Пора увеличить лимит, доплатить или подключить резервный аккаунт.',
        });
      }

      const subSeen = new Set();
      snap.subscriptionAlerts = [];
      for (const a of poolAccounts) {
        if (!a?.enabled || !a.subscriptionExpiresAt) continue;
        if (!['expired', 'crit', 'warn'].includes(a.subscriptionStatus)) continue;
        const key = `${String(a.providerId || '').toLowerCase()}::${String(a.id || '')}`;
        if (subSeen.has(key)) continue;
        subSeen.add(key);
        snap.subscriptionAlerts.push({
          providerId: a.providerId,
          accountId: a.id,
          displayName: a.providerName || a.providerId,
          accountName: a.accountName || a.label || '',
          plan: a.plan || '',
          subscriptionExpiresAt: a.subscriptionExpiresAt,
          daysUntilExpiry: a.daysUntilExpiry,
          expiryLabel: a.expiryLabel,
          level: a.subscriptionStatus === 'warn' ? 'warn' : 'crit',
          expired: a.subscriptionStatus === 'expired',
        });
      }
      snap.subscriptionAlerts.sort((x, y) => (Number(x.daysUntilExpiry ?? 999) - Number(y.daysUntilExpiry ?? 999)));

      for (const sa of snap.subscriptionAlerts) {
        const who = `${sa.displayName}${sa.accountName ? ` (${sa.accountName})` : ''}`;
        alerts.push({
          severity: sa.level === 'crit' ? 'danger' : 'warn',
          code: sa.expired ? 'SUBSCRIPTION_EXPIRED' : 'SUBSCRIPTION_EXPIRING_SOON',
          title: sa.expired ? `Подписка истекла: ${who}` : `Подписка истекает через ${sa.expiryLabel ?? (sa.daysUntilExpiry + "д")}: ${who}`,
          message: `Дата окончания: ${sa.subscriptionExpiresAt}. Продлите тариф или переключитесь на резервный аккаунт.`,
        });
      }

      const agLowest = snap.byProvider?.antigravity?.quota?.lowestQuotaPercent;
      if (typeof agLowest === 'number' && agLowest < 20) {
        alerts.push({
          severity: 'warn',
          code: 'ANTIGRAVITY_LOW_QUOTA',
          title: `Низкая квота модели Antigravity (${agLowest}%)`,
          message: 'Одна или несколько моделей Antigravity приближаются к лимиту окна сброса.',
        });
      }

      const codexUsed = snap.byProvider?.codex?.quota?.primary?.usedPercent;
      if (typeof codexUsed === 'number' && codexUsed >= 85) {
        alerts.push({
          severity: 'warn',
          code: 'CODEX_HIGH_USAGE',
          title: `Codex 5ч rate-limit заполнен на ${codexUsed}%`,
          message: 'При приближении к 100% подготовьте резервного агента или подождите сброс окна.',
        });
      }
      const codexWeeklyUsed = snap.byProvider?.codex?.quota?.secondary?.usedPercent;
      if (typeof codexWeeklyUsed === 'number' && codexWeeklyUsed >= 85) {
        alerts.push({
          severity: codexWeeklyUsed >= 95 ? 'danger' : 'warn',
          code: 'CODEX_HIGH_WEEKLY_USAGE',
          title: `Codex недельный лимит заполнен на ${codexWeeklyUsed}%`,
          message: 'Часовой лимит может быть свободным, но недельный почти исчерпан — подготовьте замену.',
        });
      }

      if (snap.finopsGovernance?.reconciliation?.alert) {
        const rec = snap.finopsGovernance.reconciliation;
        alerts.push({
          severity: 'warn',
          code: 'FINOPS_RECONCILIATION_DRIFT',
          title: `FinOps сверка: расхождение ${rec.driftPct}% (> ${rec.thresholdPct}%)`,
          message: `Внутренняя оценка $${rec.internalCostUsd} vs отчёт провайдера $${rec.providerReportedCostUsd} (Δ $${rec.deltaUsd}).`,
        });
      }
      const bgTier = snap.finopsGovernance?.budgetGate?.tier;
      if (bgTier === 'WARN_80' || bgTier === 'BLOCK_100') {
        const bg = snap.finopsGovernance.budgetGate;
        alerts.push({
          severity: bgTier === 'BLOCK_100' ? 'danger' : 'warn',
          code: 'FINOPS_BUDGET_GATE',
          title: bgTier === 'BLOCK_100'
            ? `Бюджет FinOps исчерпан (${bg.utilizationPct}%)`
            : `Бюджет FinOps близок к лимиту (${bg.utilizationPct}%)`,
          message: `Израсходовано $${bg.spentUsd} из лимита $${bg.budgetLimitUsd}.`,
        });
      }

      snap.usageReceipts = snap.usageReceipts || readUsageReceiptsDir(ctx?.roots?.dataDir || '');
      snap.circuitBreakerSnapshot = getPersistentLlmCircuitBreaker().getSnapshot(Date.now());
      snap.waveAEconomy = buildWaveAEconomyDiagnostics({
        projectId: ctx?.projectId || 'v2:main',
        supportsCaching: true,
        signals: {
          totalTokensToday: snap.totals?.today?.totalTokens || 0,
          modelsActive: (snap.modelsBreakdown || []).length,
          cacheHitPercent: snap.totals?.today?.cacheHitPercent || 0,
        },
        task: {
          taskId: 'usage-economics',
          args: [String(ctx?.projectId || 'v2:main')],
          depStates: [],
        },
      });

      return {
        descriptor: {
          id: 'usage-economics',
          title: 'Usage, Quotas & Cost',
          shortTitle: 'Quotas & Cost',
          order: 25,
          sprint: 1,
          status: 'active',
          badge: snap.totals.today.totalTokens > 0
            ? `${Math.round(snap.totals.today.totalTokens / 1000)}k today`
            : 'Live',
        },
        alerts,
        data: snap,
      };
    },
  };
}

const ESTIMATOR_CLASS_NORMS = {
  C1: { baseDaysPer10: 0.9, computeHoursPer10: 1.8, humanHoursPer10: 0.6 },
  C2: { baseDaysPer10: 1.65, computeHoursPer10: 3.6, humanHoursPer10: 1.15 },
  C3: { baseDaysPer10: 2.8, computeHoursPer10: 6.2, humanHoursPer10: 2.1 },
};

const ESTIMATOR_UI_MULT = {
  none: 0.85,
  cli: 0.9,
  web: 1.0,
  desktop: 1.15,
};

/**
 * Predictive P50/P80/P95 project effort & AI compute estimator (from 5. AIPANEL ADR-0010).
 * Reports `percentilesAreEmpirical: false` and `confidence: 'illustrative_scenarios'`
 * until >= 3 valid completed historical projects are supplied.
 */
export function estimateProjectEffort({
  projectClass = 'C2',
  interfaceType = 'desktop',
  mandatoryRequirements = 30,
  optionalRequirements = 10,
  historicalProjects = [],
} = {}) {
  const normClass = ['C1', 'C2', 'C3'].includes(String(projectClass).toUpperCase())
    ? String(projectClass).toUpperCase()
    : 'C2';
  const normUi = Object.hasOwn(ESTIMATOR_UI_MULT, String(interfaceType).toLowerCase())
    ? String(interfaceType).toLowerCase()
    : 'desktop';
  const mandatory = Math.max(1, Math.floor(Number(mandatoryRequirements) || 0));
  const optional = Math.max(0, Math.floor(Number(optionalRequirements) || 0));
  const effectiveRequirements = Math.round((mandatory + 0.35 * optional) * 100) / 100;
  const scale = effectiveRequirements / 10;
  const uiMult = ESTIMATOR_UI_MULT[normUi];

  const isPosFinite = (v) => Number.isFinite(Number(v)) && Number(v) > 0;
  const isNonNegFinite = (v) => Number.isFinite(Number(v)) && Number(v) >= 0;
  const validHistory = (Array.isArray(historicalProjects) ? historicalProjects : []).filter((p) => (
    p && isPosFinite(p.effectiveRequirements)
    && isPosFinite(p.calendarDays)
    && isPosFinite(p.agentComputeHours)
    && isNonNegFinite(p.humanReviewHours)
  ));
  const empirical = validHistory.length >= 3;

  const quantile = (sorted, q) => {
    if (sorted.length === 1) return sorted[0];
    const pos = (sorted.length - 1) * q;
    const lo = Math.floor(pos);
    const hi = Math.ceil(pos);
    return lo === hi ? sorted[lo] : sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
  };

  let daysRates = { p50: ESTIMATOR_CLASS_NORMS[normClass].baseDaysPer10 * uiMult, p80: ESTIMATOR_CLASS_NORMS[normClass].baseDaysPer10 * uiMult * 1.45, p95: ESTIMATOR_CLASS_NORMS[normClass].baseDaysPer10 * uiMult * 2.15 };
  let compRates = { p50: ESTIMATOR_CLASS_NORMS[normClass].computeHoursPer10 * uiMult, p80: ESTIMATOR_CLASS_NORMS[normClass].computeHoursPer10 * uiMult * 1.45, p95: ESTIMATOR_CLASS_NORMS[normClass].computeHoursPer10 * uiMult * 2.15 };
  let humRates = { p50: ESTIMATOR_CLASS_NORMS[normClass].humanHoursPer10 * uiMult, p80: ESTIMATOR_CLASS_NORMS[normClass].humanHoursPer10 * uiMult * 1.45, p95: ESTIMATOR_CLASS_NORMS[normClass].humanHoursPer10 * uiMult * 2.15 };
  if (empirical) {
    const toSortedRates = (fn) => validHistory.map((p) => (Number(fn(p)) / Number(p.effectiveRequirements)) * 10).sort((a, b) => a - b);
    const dArr = toSortedRates((p) => p.calendarDays);
    const cArr = toSortedRates((p) => p.agentComputeHours);
    const hArr = toSortedRates((p) => p.humanReviewHours);
    daysRates = { p50: quantile(dArr, 0.5), p80: quantile(dArr, 0.8), p95: quantile(dArr, 0.95) };
    compRates = { p50: quantile(cArr, 0.5), p80: quantile(cArr, 0.8), p95: quantile(cArr, 0.95) };
    humRates = { p50: quantile(hArr, 0.5), p80: quantile(hArr, 0.8), p95: quantile(hArr, 0.95) };
  }

  const tier = (key, taskMult) => {
    const estimatedTasks = Math.max(1, Math.round((effectiveRequirements / 3.5) * taskMult));
    return {
      calendarDays: Math.round(daysRates[key] * scale * 10) / 10,
      agentComputeHours: Math.round(compRates[key] * scale * 10) / 10,
      humanReviewHours: Math.round(humRates[key] * scale * 10) / 10,
      estimatedTasks,
      estimatedAgentRuns: estimatedTasks * 4,
    };
  };

  return {
    schemaVersion: '1.0',
    projectClass: normClass,
    interfaceType: normUi,
    mandatoryRequirements: mandatory,
    optionalRequirements: optional,
    effectiveRequirements,
    basedOnProjectsCount: validHistory.length,
    confidence: empirical ? 'empirical' : 'illustrative_scenarios',
    percentilesAreEmpirical: empirical,
    forecasts: {
      p50: tier('p50', 1.0),
      p80: tier('p80', 1.45),
      p95: tier('p95', 2.15),
    },
  };
}

export function buildWaveAEconomyDiagnostics(input = {}) {
  const hasMessages = Array.isArray(input.messages) && input.messages.length > 0;
  const hasDecisions = Array.isArray(input.decisions) && input.decisions.length > 0;
  const hasTask = Boolean(input.task && typeof input.task === 'object' && Object.keys(input.task).length > 0);
  return {
    cacheKeySample: deriveLengthFramedCacheKey('wave-a', [String(input.projectId || 'default')]),
    promptCachePlan: hasMessages
      ? injectPromptCacheBreakpoints({
          config: input.promptCacheConfig || null,
          messages: input.messages,
          supportsCaching: Boolean(input.supportsCaching),
        })
      : { status: 'NOT_EVALUATED', evaluated: false, reason: 'NO_MESSAGES_SUPPLIED', injectedCount: 0 },
    routingPreview: hasDecisions
      ? evaluateMultiSignalRoute({
          signals: input.signals || {},
          decisions: input.decisions,
          trace: true,
          guardOverloaded: Boolean(input.guardOverloaded),
        })
      : { status: 'NOT_EVALUATED', evaluated: false, reason: 'NO_DECISIONS_SUPPLIED', selected: null, decisionTraces: [] },
    taskFingerprint: hasTask
      ? computeSecretSafeTaskFingerprint(input.task)
      : { status: 'NOT_EVALUATED', evaluated: false, reason: 'NO_TASK_SUPPLIED' },
  };
}
