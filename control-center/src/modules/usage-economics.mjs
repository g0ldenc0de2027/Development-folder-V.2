import { computeProviderHealth, discoverAllAdapters } from '../core/adapters.mjs';
import { readArbiterLedgerSnapshot } from '../core/arbiter-bridge.mjs';
import { readCachedCliFreshness } from '../core/cli-freshness.mjs';
import { collectAllTelemetry } from '../core/telemetry-collector.mjs';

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

function buildFleetAnalytics({ adapters, controlConfig, scoreboard, snap, arbiterLedger, cachedFreshness }) {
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

  for (const [pid, adapter] of Object.entries(adapters?.all || {})) {
    const agCfg = controlConfig?.agents?.[pid] || {
      enabled: false,
      channel: adapter.defaultChannel || 'IDE',
      model: adapter.models?.[0]?.id || 'default',
      maxConcurrent: adapter.defaultMaxConcurrent || 1,
    };
    const sbEntry = sbById.get(pid) || null;
    const provUsage = snap?.byProvider?.[pid] || null;
    const health = computeProviderHealth({ adapter, agentConfig: agCfg, scoreboardEntry: sbEntry, usageProvider: provUsage });
    const ch = ['IDE', 'API', 'CLI'].includes(health.channel) ? health.channel : 'IDE';
    byChannel[ch].providers += 1;
    if (health.light === 'GREEN') {
      byChannel[ch].greenProviders += 1;
    }

    const wAll = provUsage?.windows?.allTime || {};
    byChannel[ch].totalTokens += Number(wAll.totalTokens || 0);
    byChannel[ch].costUsd = Math.round((byChannel[ch].costUsd + Number(wAll.estimatedApiCostUsd || 0)) * 10000) / 10000;

    // Aggregate ARBITER rows for this provider if present
    const provArbRows = (arbiterLedger?.telemetryRows || []).filter((r) => r.providerId === pid);
    const totalArbRuns = provArbRows.reduce((s, r) => s + (Number(r.runsTotal) || 0), 0);
    const totalArbFirstPass = provArbRows.reduce((s, r) => s + (Number(r.firstPassCount) || 0), 0);
    const maxArbScore = provArbRows.reduce((m, r) => Math.max(m, Number(r.compositeScore) || 0), 0);

    const activeModel = agCfg.model || adapter.models?.[0]?.id || 'default';
    const arbExact = arbiterByChMap.get(`${pid}::${activeModel}::${ch}`) || arbiterMap.get(`${pid}::${activeModel}`);
    const compositeScore = arbExact?.compositeScore ?? (maxArbScore || (sbEntry?.compositeScore ? Math.round(Number(sbEntry.compositeScore) * 100) : 0));
    const fresh = pickFreshnessForProvider(pid, adapter, arbExact, provArbRows, cachedFreshness);

    leaderboardMap.set(`${pid}::${activeModel}`, {
      providerId: pid,
      displayName: adapter.displayName,
      modelId: activeModel,
      effortLevel: agCfg.reasoningEffort || arbExact?.effortLevel || 'default',
      channel: ch,
      enabled: Boolean(agCfg.enabled),
      healthLight: health.light,
      healthReason: health.reason,
      cliVersion: fresh.cliVersion,
      cliLatestVersion: fresh.cliLatestVersion,
      cliFreshnessStatus: fresh.cliFreshnessStatus,
      cliLastCheckedUtc: fresh.cliLastCheckedUtc,
      totalTokens: (Number(wAll.totalTokens) || 0) + (Number(arbExact?.totalTokens) || 0),
      costUsd: Math.round(((Number(wAll.estimatedApiCostUsd) || 0) + (Number(arbExact?.costUsdTotal) || 0)) * 10000) / 10000,
      cacheSavingsUsd: Math.round(((Number(wAll.cacheSavingsUsd) || 0) + (Number(arbExact?.cacheSavingsTotal) || 0)) * 10000) / 10000,
      cacheHitPercent: Number(wAll.cacheHitPercent || 0),
      runsTotal: totalArbRuns || Number(sbEntry?.stats?.runs || 0),
      firstPassRate: totalArbRuns > 0
        ? Math.round((totalArbFirstPass / totalArbRuns) * 100)
        : (sbEntry?.stats?.firstPassRate ? Math.round(Number(sbEntry.stats.firstPassRate) * 100) : 0),
      compositeScore: Number(compositeScore) || 0,
    });

    const scoresByDomain = {};
    for (const dom of STANDARD_DOMAINS) {
      const arbDom = arbExact?.domainScores?.[dom];
      const sbDom = sbEntry?.domains?.[dom];
      const val = arbDom !== undefined ? Number(arbDom) : (sbDom !== undefined ? Number(sbDom) : null);
      scoresByDomain[dom] = val !== null && Number.isFinite(val) ? Math.round(val * 100) : null;
    }
    domainRows.push({
      providerId: pid,
      displayName: adapter.displayName,
      channel: ch,
      healthLight: health.light,
      scores: scoresByDomain,
    });
  }

  for (const m of snap?.modelsBreakdown || []) {
    const k = `${m.providerId}::${m.modelId}`;
    const existing = leaderboardMap.get(k);
    const wAll = m.windows?.allTime || {};
    const arb = arbiterMap.get(k);
    if (existing) {
      existing.totalTokens = Math.max(existing.totalTokens, (Number(wAll.totalTokens) || 0) + (Number(arb?.totalTokens) || 0));
      existing.costUsd = Math.max(existing.costUsd, Number(wAll.estimatedApiCostUsd) || 0);
      existing.cacheSavingsUsd = Math.max(existing.cacheSavingsUsd, Number(wAll.cacheSavingsUsd) || 0);
      existing.cacheHitPercent = Math.max(existing.cacheHitPercent, Number(wAll.cacheHitPercent) || 0);
    } else {
      const adapter = adapters?.all?.[m.providerId];
      const agCfg = controlConfig?.agents?.[m.providerId] || {};
      const health = computeProviderHealth({ adapter, agentConfig: agCfg, scoreboardEntry: sbById.get(m.providerId) || null });
      const provArbRows = (arbiterLedger?.telemetryRows || []).filter((r) => r.providerId === m.providerId);
      const fresh = pickFreshnessForProvider(m.providerId, adapter, arb, provArbRows, cachedFreshness);
      leaderboardMap.set(k, {
        providerId: m.providerId,
        displayName: m.displayName || m.modelId,
        modelId: m.modelId,
        effortLevel: arb?.effortLevel || agCfg.reasoningEffort || 'default',
        channel: health.channel,
        enabled: Boolean(agCfg.enabled),
        healthLight: health.light,
        healthReason: health.reason,
        cliVersion: fresh.cliVersion,
        cliLatestVersion: fresh.cliLatestVersion,
        cliFreshnessStatus: fresh.cliFreshnessStatus,
        cliLastCheckedUtc: fresh.cliLastCheckedUtc,
        totalTokens: (Number(wAll.totalTokens) || 0) + (Number(arb?.totalTokens) || 0),
        costUsd: Math.round(((Number(wAll.estimatedApiCostUsd) || 0) + (Number(arb?.costUsdTotal) || 0)) * 10000) / 10000,
        cacheSavingsUsd: Math.round(((Number(wAll.cacheSavingsUsd) || 0) + (Number(arb?.cacheSavingsTotal) || 0)) * 10000) / 10000,
        cacheHitPercent: Number(wAll.cacheHitPercent || 0),
        runsTotal: Number(arb?.runsTotal || 0),
        firstPassRate: arb?.runsTotal > 0 ? Math.round((arb.firstPassCount / arb.runsTotal) * 100) : 0,
        compositeScore: Number(arb?.compositeScore || 0),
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

export function createUsageEconomicsModule() {
  let cachedSnapshot = null;

  async function buildSnapshot(ctx, force = false) {
    if (cachedSnapshot && !force) return cachedSnapshot;
    const controlConfig = ctx.controlConfig || (await ctx.store.readControlConfig());
    const scoreboard = ctx.scoreboard || (await ctx.store.readScoreboard());
    const v2Root = ctx.roots?.v2Root || ctx.store?.roots?.v2Root || '';
    const [adapters, arbiterLedger, cachedFreshness] = await Promise.all([
      discoverAllAdapters({ store: ctx.store, controlConfig }),
      readArbiterLedgerSnapshot(v2Root),
      readCachedCliFreshness(ctx.store),
    ]);
    const baseSnap = await collectAllTelemetry({
      store: ctx.store,
      adapters,
      controlConfig,
    });
    const fleetAnalytics = buildFleetAnalytics({
      adapters,
      controlConfig,
      scoreboard,
      snap: baseSnap,
      arbiterLedger,
      cachedFreshness,
    });
    cachedSnapshot = {
      ...baseSnap,
      arbiterLedger,
      fleetAnalytics,
      cliFreshness: {
        checkedAtUtc: cachedFreshness?.checkedAtUtc || arbiterLedger.telemetrySummary?.lastCheckedUtc || null,
        autoCheckDue: Boolean(cachedFreshness?.autoCheckDue),
        upToDateCount: cachedFreshness?.summary?.upToDateCount ?? arbiterLedger.telemetrySummary?.upToDateCount ?? 0,
        updateAvailableCount: cachedFreshness?.summary?.updateAvailableCount ?? arbiterLedger.telemetrySummary?.updateAvailableCount ?? 0,
        notInstalledCount: cachedFreshness?.summary?.notInstalledCount ?? arbiterLedger.telemetrySummary?.notInstalledCount ?? 0,
        failedCount: cachedFreshness?.summary?.failedCount ?? 0,
      },
    };
    return cachedSnapshot;
  }

  return {
    id: 'usage-economics',
    tools: [
      {
        name: 'app_refresh_usage',
        title: 'Refresh Token, Quota & Cost Telemetry',
        description: 'Re-scans local session telemetry (today, 7d week, 30d month, allTime), Antigravity quotas, Codex rate limits, Claude usage, and ARBITER SQLite WAL ledger.',
        inputSchema: {
          type: 'object',
          properties: {},
        },
        visibility: ['app'],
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
        visibility: ['app'],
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

          const cfg = await ctx.store.readControlConfig();
          cfg.customPricing[modelKey] = {
            inputPer1M: Math.round(inp * 10000) / 10000,
            cachedInputPer1M: Math.round(cached * 10000) / 10000,
            outputPer1M: Math.round(out * 10000) / 10000,
            billingMode,
          };
          await ctx.store.writeControlConfig(cfg);
          cachedSnapshot = null;
          await ctx.store.appendOperatorAudit(
            'update_model_pricing',
            modelKey,
            `in=${inp}, cached=${cached}, out=${out}, mode=${billingMode}`,
          );
          return { ok: true, modelKey, rate: cfg.customPricing[modelKey] };
        },
      },
    ],

    async getSummary(ctx) {
      const snap = await buildSnapshot(ctx, true);
      const alerts = [];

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
          title: `Codex rate-limit заполнен на ${codexUsed}%`,
          message: 'При приближении к 100% подготовьте резервного агента или подождите сброс окна.',
        });
      }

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
