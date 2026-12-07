import { computeProviderHealth, discoverAllAdapters } from '../core/adapters.mjs';
import { readArbiterLedgerSnapshot } from '../core/arbiter-bridge.mjs';
import { checkAllCliFreshness, readCachedCliFreshness } from '../core/cli-freshness.mjs';
import { clampInt, normalizeCustomProvider, PRIMARY_PROVIDER_IDS } from '../core/config-store.mjs';

export function createFleetModelsModule() {
  let cachedAdapters = null;

  async function ensureAdapters(ctx, forceProbe = false) {
    if (!cachedAdapters || forceProbe) {
      cachedAdapters = await discoverAllAdapters({
        store: ctx.store,
        controlConfig: ctx.controlConfig || (await ctx.store.readControlConfig()),
      });
    }
    return cachedAdapters;
  }

  return {
    id: 'fleet-models',
    tools: [
      {
        name: 'app_probe_fleet',
        title: 'Probe AI & IDE Fleet Health and Refresh Live Models',
        description: 'Re-scans live Antigravity LS models, Codex models_cache.json, Claude CLI auth/version, and extended/custom CLI & IDE tools.',
        inputSchema: {
          type: 'object',
          properties: {},
        },
        visibility: ['app'],
        async handler(_args, ctx) {
          const controlConfig = await ctx.store.readControlConfig();
          cachedAdapters = await discoverAllAdapters({ store: ctx.store, controlConfig });
          await ctx.store.appendOperatorAudit('probe_fleet', 'all_providers', 'Refreshed live health and model catalogs');
          return {
            ok: true,
            probedAtUtc: new Date().toISOString(),
            providersCount: Object.keys(cachedAdapters.all).length,
          };
        },
      },
      {
        name: 'app_check_cli_freshness',
        title: 'Check Upstream CLI Versions and Freshness',
        description: 'Checks installed CLI binaries against npm latest releases, updates local freshness cache, and syncs ARBITER telemetry ledger.',
        inputSchema: {
          type: 'object',
          properties: {
            force: { type: 'boolean' },
          },
        },
        visibility: ['app'],
        async handler(args, ctx) {
          const controlConfig = await ctx.store.readControlConfig();
          const adapters = await discoverAllAdapters({ store: ctx.store, controlConfig });
          cachedAdapters = adapters;
          const v2Root = ctx.roots?.v2Root || ctx.store?.roots?.v2Root || '';
          const report = await checkAllCliFreshness({
            adapters,
            store: ctx.store,
            v2Root,
            force: args?.force !== false,
          });
          await ctx.store.appendOperatorAudit(
            'check_cli_freshness',
            'cli_fleet',
            `checked=${report.summary?.totalChecked || 0}, updates=${report.summary?.updateAvailableCount || 0}`,
          );
          return { ok: true, freshness: report };
        },
      },
      {
        name: 'app_update_agent_config',
        title: 'Update AI Provider / Agent Configuration',
        description: 'Updates model, reasoningEffort, fallbackModel, profile, executionMode, concurrency, timeout, domainWeights, cooldown, or custom models.',
        inputSchema: {
          type: 'object',
          properties: {
            agentId: { type: 'string' },
            enabled: { type: 'boolean' },
            model: { type: 'string' },
            reasoningEffort: { type: 'string' },
            fallbackModel: { type: 'string' },
            profile: { type: 'string' },
            executionMode: { type: 'string', enum: ['coordinator_native', 'cli_headless', 'relay_workbench'] },
            channel: { type: 'string', enum: ['IDE', 'API', 'CLI'] },
            leadWriteCapable: { type: 'boolean' },
            apiConfigured: { type: 'boolean' },
            command: { type: 'string' },
            argsTemplate: { type: 'array', items: { type: 'string' } },
            modelFlag: { type: 'string' },
            effortFlag: { type: 'string' },
            maxConcurrent: { type: 'integer', minimum: 1, maximum: 8 },
            timeoutMinutes: { type: 'integer', minimum: 5, maximum: 120 },
            maxAttempts: { type: 'integer', minimum: 1, maximum: 5 },
            clearCooldown: { type: 'boolean' },
            addCustomModel: { type: 'string' },
            domainWeights: { type: 'object' },
          },
          required: ['agentId'],
        },
        visibility: ['app'],
        async handler(args, ctx) {
          const agentId = String(args?.agentId || '').trim().toLowerCase();
          if (!agentId || !/^[a-z0-9][a-z0-9_-]{0,31}$/.test(agentId)) {
            throw new Error('INVALID_AGENT_ID');
          }

          const cfg = await ctx.store.readControlConfig();
          const cur = cfg.agents[agentId] || {
            enabled: false,
            role: 'worker_and_reviewer',
            channel: 'IDE',
            executionMode: 'relay_workbench',
            command: '',
            argsTemplate: [],
            modelFlag: '--model',
            effortFlag: '',
            model: '',
            reasoningEffort: '',
            fallbackModel: '',
            profile: '',
            leadWriteCapable: PRIMARY_PROVIDER_IDS.includes(agentId),
            apiConfigured: false,
            maxConcurrent: agentId === 'zcode' ? 2 : 1,
            timeoutMinutes: cfg.defaultTimeoutMinutes || 25,
            maxAttempts: cfg.defaultMaxAttempts || 2,
          };

          if (args.enabled !== undefined) cur.enabled = Boolean(args.enabled);
          if (typeof args.model === 'string') cur.model = args.model.trim();
          if (typeof args.reasoningEffort === 'string') cur.reasoningEffort = args.reasoningEffort.trim();
          if (typeof args.fallbackModel === 'string') cur.fallbackModel = args.fallbackModel.trim();
          if (typeof args.profile === 'string') cur.profile = args.profile.trim();
          if (typeof args.channel === 'string' && ['IDE', 'API', 'CLI'].includes(args.channel)) {
            cur.channel = args.channel;
            if (args.executionMode === undefined) {
              cur.executionMode = args.channel === 'CLI'
                ? 'cli_headless'
                : (agentId === 'antigravity' ? 'coordinator_native' : 'relay_workbench');
            }
          }
          if (typeof args.executionMode === 'string') cur.executionMode = args.executionMode;
          if (args.leadWriteCapable !== undefined) cur.leadWriteCapable = Boolean(args.leadWriteCapable);
          if (args.apiConfigured !== undefined) cur.apiConfigured = Boolean(args.apiConfigured);
          if (typeof args.command === 'string') cur.command = args.command.trim();
          if (Array.isArray(args.argsTemplate)) cur.argsTemplate = args.argsTemplate.map((x) => String(x));
          if (typeof args.modelFlag === 'string') cur.modelFlag = args.modelFlag.trim();
          if (typeof args.effortFlag === 'string') cur.effortFlag = args.effortFlag.trim();
          if (args.maxConcurrent !== undefined) cur.maxConcurrent = clampInt(args.maxConcurrent, 1, 8, cur.maxConcurrent);
          if (args.timeoutMinutes !== undefined) cur.timeoutMinutes = clampInt(args.timeoutMinutes, 5, 120, cur.timeoutMinutes);
          if (args.maxAttempts !== undefined) cur.maxAttempts = clampInt(args.maxAttempts, 1, 5, cur.maxAttempts);

          if (typeof args.addCustomModel === 'string' && args.addCustomModel.trim()) {
            const slug = args.addCustomModel.trim();
            if (!cfg.customModels[agentId]) cfg.customModels[agentId] = [];
            if (!cfg.customModels[agentId].includes(slug)) {
              cfg.customModels[agentId].push(slug);
            }
            if (args.model === undefined) {
              cur.model = slug;
            }
          }

          cfg.agents[agentId] = cur;
          const savedCfg = await ctx.store.writeControlConfig(cfg);

          // Sync relevant fields to agent-scoreboard.json if agent entry exists
          const sb = await ctx.store.readScoreboard();
          const sbEntry = sb.agents.find((a) => a.id === agentId);
          if (sbEntry) {
            sbEntry.enabled = cur.enabled;
            sbEntry.maxConcurrent = cur.maxConcurrent;
            if (args.clearCooldown) {
              sbEntry.cooldownUntilUtc = null;
            }
            if (args.domainWeights && typeof args.domainWeights === 'object') {
              sbEntry.domains = sbEntry.domains || {};
              for (const [dom, val] of Object.entries(args.domainWeights)) {
                const num = Number(val);
                if (Number.isFinite(num)) {
                  sbEntry.domains[dom] = Math.round(Math.max(0, Math.min(1, num)) * 10000) / 10000;
                }
              }
            }
            await ctx.store.writeScoreboard(sb);
          }

          cachedAdapters = null;
          await ctx.store.appendOperatorAudit(
            'update_agent_config',
            agentId,
            `enabled=${cur.enabled}, model=${cur.model || 'default'}, effort=${cur.reasoningEffort || 'default'}`,
          );
          return { ok: true, agentId, agentConfig: savedCfg.agents[agentId] };
        },
      },
      {
        name: 'app_register_provider',
        title: 'Register New AI CLI or IDE Provider',
        description: 'Registers a brand-new future AI model/CLI or IDE platform into the open Control Center registry.',
        inputSchema: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            displayName: { type: 'string' },
            vendor: { type: 'string' },
            category: { type: 'string', enum: ['cli', 'ide', 'hybrid'] },
            executionMode: { type: 'string', enum: ['cli_headless', 'relay_workbench'] },
            command: { type: 'string' },
            modelFlag: { type: 'string' },
            effortFlag: { type: 'string' },
            models: { type: 'array', items: { type: 'string' } },
            supportedEfforts: { type: 'array', items: { type: 'string' } },
            enabled: { type: 'boolean' },
          },
          required: ['id', 'displayName'],
        },
        visibility: ['app'],
        async handler(args, ctx) {
          const normalized = normalizeCustomProvider(args);
          if (!normalized) throw new Error('INVALID_PROVIDER_SPEC');

          const catalog = await ctx.store.readProvidersCatalog();
          const builtInIds = new Set((catalog.providers || []).map((p) => p.id));
          if (builtInIds.has(normalized.id)) {
            throw new Error(`PROVIDER_ID_RESERVED:${normalized.id}`);
          }

          const cfg = await ctx.store.readControlConfig();
          cfg.customProviders = cfg.customProviders.filter((p) => p.id !== normalized.id);
          cfg.customProviders.push(normalized);
          cfg.agents[normalized.id] = {
            enabled: Boolean(args?.enabled ?? true),
            role: 'worker_and_reviewer',
            executionMode: normalized.executionMode,
            command: normalized.defaultCommand,
            argsTemplate: normalized.defaultArgs,
            modelFlag: normalized.modelFlag,
            effortFlag: normalized.effortFlag,
            model: normalized.models[0]?.id || '',
            reasoningEffort: normalized.supportedEfforts[0] || '',
            fallbackModel: '',
            profile: '',
            maxConcurrent: 1,
            timeoutMinutes: cfg.defaultTimeoutMinutes || 25,
            maxAttempts: cfg.defaultMaxAttempts || 2,
          };
          await ctx.store.writeControlConfig(cfg);
          cachedAdapters = null;
          await ctx.store.appendOperatorAudit('register_provider', normalized.id, `${normalized.displayName} (${normalized.executionMode})`);
          return { ok: true, provider: normalized };
        },
      },
      {
        name: 'app_remove_provider',
        title: 'Remove Custom Registered AI/IDE Provider',
        description: 'Removes a user-registered custom provider from control-plane-config.json (built-in providers cannot be deleted).',
        inputSchema: {
          type: 'object',
          properties: {
            providerId: { type: 'string' },
          },
          required: ['providerId'],
        },
        visibility: ['app'],
        async handler(args, ctx) {
          const pid = String(args?.providerId || '').trim().toLowerCase();
          const cfg = await ctx.store.readControlConfig();
          const before = cfg.customProviders.length;
          cfg.customProviders = cfg.customProviders.filter((p) => p.id !== pid);
          if (cfg.customProviders.length === before) {
            throw new Error(`CUSTOM_PROVIDER_NOT_FOUND:${pid}`);
          }
          delete cfg.agents[pid];
          delete cfg.customModels[pid];
          await ctx.store.writeControlConfig(cfg);
          cachedAdapters = null;
          await ctx.store.appendOperatorAudit('remove_provider', pid, 'Removed custom provider');
          return { ok: true, providerId: pid };
        },
      },
      {
        name: 'app_update_policies',
        title: 'Update Routing & Guardrail Policies',
        description: 'Updates queuePaused, crossVendorRequired, enableFailover, failoverOrder, maxParallelWave, defaultTimeoutMinutes, defaultMaxAttempts (CTRL-03 protected paths remain immutable).',
        inputSchema: {
          type: 'object',
          properties: {
            queuePaused: { type: 'boolean' },
            crossVendorRequired: { type: 'boolean' },
            enableFailover: { type: 'boolean' },
            failoverOrder: { type: 'array', items: { type: 'string' } },
            maxParallelWave: { type: 'integer', minimum: 1, maximum: 32 },
            defaultTimeoutMinutes: { type: 'integer', minimum: 5, maximum: 120 },
            defaultMaxAttempts: { type: 'integer', minimum: 1, maximum: 5 },
          },
        },
        visibility: ['app'],
        async handler(args, ctx) {
          const cfg = await ctx.store.readControlConfig();
          if (args.queuePaused !== undefined) cfg.queuePaused = Boolean(args.queuePaused);
          if (args.crossVendorRequired !== undefined) cfg.crossVendorRequired = Boolean(args.crossVendorRequired);
          if (args.enableFailover !== undefined) cfg.enableFailover = Boolean(args.enableFailover);
          if (Array.isArray(args.failoverOrder) && args.failoverOrder.length > 0) {
            cfg.failoverOrder = args.failoverOrder.map((x) => String(x).trim()).filter(Boolean);
          }
          if (args.maxParallelWave !== undefined) cfg.maxParallelWave = clampInt(args.maxParallelWave, 1, 32, cfg.maxParallelWave);
          if (args.defaultTimeoutMinutes !== undefined) cfg.defaultTimeoutMinutes = clampInt(args.defaultTimeoutMinutes, 5, 120, cfg.defaultTimeoutMinutes);
          if (args.defaultMaxAttempts !== undefined) cfg.defaultMaxAttempts = clampInt(args.defaultMaxAttempts, 1, 5, cfg.defaultMaxAttempts);
          const saved = await ctx.store.writeControlConfig(cfg);
          await ctx.store.appendOperatorAudit('update_policies', 'guardrails', `crossVendor=${saved.crossVendorRequired}, failover=${saved.enableFailover}, maxParallel=${saved.maxParallelWave}`);
          return { ok: true, policies: saved };
        },
      },
    ],

    async getSummary(ctx) {
      const v2Root = ctx.roots?.v2Root || ctx.store?.roots?.v2Root || '';
      const [adapters, arbiterLedger, cachedFreshness] = await Promise.all([
        ensureAdapters(ctx, false),
        readArbiterLedgerSnapshot(v2Root),
        readCachedCliFreshness(ctx.store),
      ]);
      const sbById = new Map((ctx.scoreboard.agents || []).map((a) => [a.id, a]));
      const cfg = ctx.controlConfig;

      const arbiterByProvider = new Map();
      const freshnessFromArbiter = new Map();
      for (const row of arbiterLedger.telemetryRows || []) {
        if (!freshnessFromArbiter.has(row.providerId) && (row.cliVersion || row.cliFreshnessStatus !== 'NOT_CHECKED' || row.cliLastCheckedUtc)) {
          freshnessFromArbiter.set(row.providerId, {
            cliVersion: row.cliVersion,
            cliLatestVersion: row.cliLatestVersion,
            freshnessStatus: row.cliFreshnessStatus,
            lastCheckedUtc: row.cliLastCheckedUtc,
          });
        }
        const prev = arbiterByProvider.get(row.providerId) || {
          runsTotal: 0,
          runsSucceeded: 0,
          firstPassCount: 0,
          totalTokens: 0,
          costUsdTotal: 0,
          cacheSavingsTotal: 0,
          compositeScore: 0,
          modelsCount: 0,
        };
        prev.runsTotal += Number(row.runsTotal) || 0;
        prev.runsSucceeded += Number(row.runsSucceeded) || 0;
        prev.firstPassCount += Number(row.firstPassCount) || 0;
        prev.totalTokens += Number(row.totalTokens) || 0;
        prev.costUsdTotal = Math.round((prev.costUsdTotal + (Number(row.costUsdTotal) || 0)) * 10000) / 10000;
        prev.cacheSavingsTotal = Math.round((prev.cacheSavingsTotal + (Number(row.cacheSavingsTotal) || 0)) * 10000) / 10000;
        prev.compositeScore = Math.max(prev.compositeScore, Number(row.compositeScore) || 0);
        prev.modelsCount += 1;
        arbiterByProvider.set(row.providerId, prev);
      }

      const buildProviderCard = (adapter) => {
        const pid = adapter.providerId;
        const agCfg = cfg.agents[pid] || {
          enabled: false,
          role: 'worker_and_reviewer',
          channel: adapter.defaultChannel || (adapter.executionMode === 'cli_headless' ? 'CLI' : 'IDE'),
          executionMode: adapter.executionMode || 'relay_workbench',
          command: adapter.defaultCommand || '',
          argsTemplate: adapter.defaultArgs || [],
          modelFlag: adapter.modelFlag || '--model',
          effortFlag: adapter.effortFlag || '',
          model: adapter.models?.[0]?.id || '',
          reasoningEffort: adapter.supportedEfforts?.[0] || '',
          fallbackModel: '',
          profile: '',
          leadWriteCapable: Boolean(adapter.leadWriteCapable),
          apiConfigured: false,
          maxConcurrent: Number(adapter.defaultMaxConcurrent) || 1,
          timeoutMinutes: cfg.defaultTimeoutMinutes || 25,
          maxAttempts: cfg.defaultMaxAttempts || 2,
        };
        const sbEntry = sbById.get(pid) || null;
        const health = computeProviderHealth({ adapter, agentConfig: agCfg, scoreboardEntry: sbEntry });
        const arbStats = arbiterByProvider.get(pid) || null;
        const cachedProv = cachedFreshness?.providers?.[pid] || null;
        const arbFresh = freshnessFromArbiter.get(pid) || null;
        const cliFreshness = {
          cliVersion: cachedProv?.cliVersion || arbFresh?.cliVersion || adapter.cliVersion || null,
          cliLatestVersion: cachedProv?.cliLatestVersion || arbFresh?.cliLatestVersion || null,
          freshnessStatus: cachedProv?.freshnessStatus || arbFresh?.freshnessStatus || 'NOT_CHECKED',
          lastCheckedUtc: cachedProv?.lastCheckedUtc || arbFresh?.lastCheckedUtc || null,
        };
        return {
          ...adapter,
          config: agCfg,
          health,
          arbiterStats: arbStats,
          cliFreshness,
          scoreboard: sbEntry
            ? {
                tier: sbEntry.tier,
                compositeScore: sbEntry.compositeScore,
                calibrationStatus: sbEntry.calibrationStatus,
                cooldownUntilUtc: sbEntry.cooldownUntilUtc,
                domains: sbEntry.domains || {},
                stats: sbEntry.stats || {},
              }
            : null,
        };
      };

      const primary = PRIMARY_PROVIDER_IDS
        .map((id) => adapters.all[id])
        .filter(Boolean)
        .map(buildProviderCard);

      const extended = Object.values(adapters.extended || {}).map(buildProviderCard);
      const allProviders = [...primary, ...extended];
      const enabledCount = allProviders.filter((p) => p.config.enabled).length;
      const greenReadyCount = allProviders.filter((p) => p.health.light === 'GREEN').length;
      const redCount = allProviders.length - greenReadyCount;
      const parallelSlotsReady = allProviders
        .filter((p) => p.health.light === 'GREEN')
        .reduce((acc, p) => acc + (Number(p.config.maxConcurrent) || 1), 0);

      const alerts = [];
      for (const p of allProviders) {
        if (p.config.enabled && p.health.light === 'RED') {
          alerts.push({
            severity: 'warn',
            code: `PROVIDER_${p.health.code}`,
            title: `${p.displayName}: 🔴 ${p.health.label}`,
            message: p.health.reason,
          });
        }
      }

      return {
        descriptor: {
          id: 'fleet-models',
          title: 'AI Fleet & Models',
          shortTitle: 'AI Fleet',
          order: 20,
          sprint: 1,
          status: 'active',
          badge: `🟢 ${greenReadyCount}/${allProviders.length}`,
        },
        alerts,
        data: {
          primary,
          extended,
          fleetSummary: {
            totalCount: allProviders.length,
            enabledCount,
            greenReadyCount,
            redCount,
            parallelSlotsReady,
            strictEnabledGreenOnly: true,
          },
          arbiterLedger: {
            available: arbiterLedger.available,
            tasksTotal: arbiterLedger.tasksTotal,
            activeRunsCount: arbiterLedger.activeRunsCount,
            eventsCount: arbiterLedger.eventsCount,
            tasksByState: arbiterLedger.tasksByState,
          },
          cliFreshness: {
            checkedAtUtc: cachedFreshness?.checkedAtUtc || arbiterLedger.telemetrySummary?.lastCheckedUtc || null,
            autoCheckDue: Boolean(cachedFreshness?.autoCheckDue),
            upToDateCount: cachedFreshness?.summary?.upToDateCount ?? arbiterLedger.telemetrySummary?.upToDateCount ?? 0,
            updateAvailableCount: cachedFreshness?.summary?.updateAvailableCount ?? arbiterLedger.telemetrySummary?.updateAvailableCount ?? 0,
            notInstalledCount: cachedFreshness?.summary?.notInstalledCount ?? arbiterLedger.telemetrySummary?.notInstalledCount ?? 0,
            failedCount: cachedFreshness?.summary?.failedCount ?? 0,
          },
          policies: {
            queuePaused: cfg.queuePaused,
            crossVendorRequired: cfg.crossVendorRequired,
            enableFailover: cfg.enableFailover,
            failoverOrder: cfg.failoverOrder,
            maxParallelWave: cfg.maxParallelWave,
            defaultTimeoutMinutes: cfg.defaultTimeoutMinutes,
            defaultMaxAttempts: cfg.defaultMaxAttempts,
            ctrl03ProtectedPaths: cfg.ctrl03ProtectedPaths,
          },
        },
      };
    },
  };
}
