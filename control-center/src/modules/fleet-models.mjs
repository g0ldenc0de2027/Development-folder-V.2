import { computeProviderHealth, discoverAllAdapters } from '../core/adapters.mjs';
import { clearTelemetryFileCache } from '../core/telemetry-collector.mjs';
import { readArbiterLedgerSnapshot } from '../core/arbiter-bridge.mjs';
import { checkAllCliFreshness, readCachedCliFreshness } from '../core/cli-freshness.mjs';
import { buildFreeModelsSnapshot, readCachedFreeModelsRadar, scanAllFreeModels } from '../core/free-models-radar.mjs';
import { getPersistentLlmCircuitBreaker } from '../core/llm-circuit-breaker-store.mjs';
import { auditProviderCatalogManifests } from '../core/adapter-manifest.mjs';
import {
  PRIVATE_CATALOG_PREFIXES,
  diffUpstreamModelCatalog,
  validateOfflineModelCatalog,
} from '../core/catalog-roe-policy.mjs';
import {
  TELEMETRY_PROVENANCE_TIERS,
  computeOffPeakSchedulingHint,
  evaluateFailSoftUnofficialQuota,
} from '../core/telemetry-provenance.mjs';
import { applyFleetMcpInstall, inspectFleetMcpClients } from '../core/mcp-client-installer.mjs';
import { clampInt, normalizeCustomProvider, PRIMARY_PROVIDER_IDS } from '../core/config-store.mjs';
import {
  getMimoDesktopSessionReply,
  listMimoDesktopContacts,
  reportMimoDesktopEvent,
  talkToMimoDesktopSession,
} from '../core/mimo-gateway-client.mjs';

export function createFleetModelsModule() {
  let cachedAdapters = null;

  async function ensureAdapters(ctx, forceProbe = false) {
    if (!cachedAdapters || forceProbe) {
      cachedAdapters = await discoverAllAdapters({
        store: ctx.store,
        controlConfig: ctx.controlConfig || (await ctx.store.readControlConfig()),
        forceRefresh: Boolean(forceProbe),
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
          clearTelemetryFileCache();
          const controlConfig = await ctx.store.readControlConfig();
          cachedAdapters = await discoverAllAdapters({ store: ctx.store, controlConfig, forceRefresh: true });
          const [pricingCatalog, providersCatalog] = await Promise.all([
            ctx.store.readPricingCatalog(),
            ctx.store.readProvidersCatalog(),
          ]);
          const freeModelsRadar = await scanAllFreeModels({
            adapters: cachedAdapters,
            controlConfig,
            pricingCatalog,
            providersCatalog,
            store: ctx.store,
            force: true,
          });
          const modelIds = new Set();
          for (const adapter of Object.values(cachedAdapters.all || {})) {
            for (const m of adapter?.models || []) {
              if (m?.id) modelIds.add(`${adapter.providerId}::${m.id}`);
            }
          }
          await ctx.store.appendOperatorAudit('probe_fleet', 'all_providers', `Refreshed live health, catalogs (${modelIds.size} models), and free models (${freeModelsRadar.freeCount})`);
          return {
            ok: true,
            probedAtUtc: new Date().toISOString(),
            providersCount: Object.keys(cachedAdapters.all).length,
            modelsCount: modelIds.size,
            freeModelsRadar,
          };
        },
      },
      {
        name: 'app_scan_free_models',
        title: 'Scan All AI & IDE Providers for Free Models',
        description: 'Periodically checks all installed and catalog AI/IDE providers for free (0.00x / $0 / promo) models and updates the cache.',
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
          const [pricingCatalog, providersCatalog] = await Promise.all([
            ctx.store.readPricingCatalog(),
            ctx.store.readProvidersCatalog(),
          ]);
          const freeModelsRadar = await scanAllFreeModels({
            adapters,
            controlConfig,
            pricingCatalog,
            providersCatalog,
            store: ctx.store,
            force: args?.force !== false,
          });
          await ctx.store.appendOperatorAudit(
            'scan_free_models',
            'free_radar',
            `free=${freeModelsRadar.freeCount}, connected=${freeModelsRadar.connectedFreeAiCount}/${freeModelsRadar.totalFreeAiCount}`,
          );
          return { ok: true, freeModelsRadar };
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
            domainWeights: { type: 'object', additionalProperties: true },
          },
          required: ['agentId'],
        },
        visibility: ['app'],
        async handler(args, ctx) {
          const agentId = String(args?.agentId || '').trim().toLowerCase();
          if (!agentId || !/^[a-z0-9][a-z0-9_-]{0,31}$/.test(agentId)) {
            throw new Error('INVALID_AGENT_ID');
          }

          const savedCfg = await ctx.store.mutateControlConfig((cfg) => {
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
            return cfg;
          });
          const cur = savedCfg.agents[agentId];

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

          await ctx.store.mutateControlConfig((c) => {
            c.customProviders = (c.customProviders || []).filter((p) => p.id !== normalized.id);
            c.customProviders.push(normalized);
            c.agents[normalized.id] = {
              enabled: Boolean(args?.enabled ?? true),
              role: 'worker_and_reviewer',
              channel: normalized.category === 'ide' ? 'IDE' : 'CLI',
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
              timeoutMinutes: c.defaultTimeoutMinutes || 25,
              maxAttempts: c.defaultMaxAttempts || 2,
            };
            return c;
          });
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
          await ctx.store.mutateControlConfig((cfg) => {
            const before = cfg.customProviders.length;
            cfg.customProviders = cfg.customProviders.filter((p) => p.id !== pid);
            if (cfg.customProviders.length === before) {
              throw new Error(`CUSTOM_PROVIDER_NOT_FOUND:${pid}`);
            }
            delete cfg.agents[pid];
            delete cfg.customModels[pid];
            return cfg;
          });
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
          const saved = await ctx.store.mutateControlConfig((cfg) => {
            if (args.queuePaused !== undefined) cfg.queuePaused = Boolean(args.queuePaused);
            if (args.crossVendorRequired !== undefined) cfg.crossVendorRequired = Boolean(args.crossVendorRequired);
            if (args.enableFailover !== undefined) cfg.enableFailover = Boolean(args.enableFailover);
            if (Array.isArray(args.failoverOrder) && args.failoverOrder.length > 0) {
              cfg.failoverOrder = args.failoverOrder.map((x) => String(x).trim()).filter(Boolean);
            }
            if (args.maxParallelWave !== undefined) cfg.maxParallelWave = clampInt(args.maxParallelWave, 1, 32, cfg.maxParallelWave);
            if (args.defaultTimeoutMinutes !== undefined) cfg.defaultTimeoutMinutes = clampInt(args.defaultTimeoutMinutes, 5, 120, cfg.defaultTimeoutMinutes);
            if (args.defaultMaxAttempts !== undefined) cfg.defaultMaxAttempts = clampInt(args.defaultMaxAttempts, 1, 5, cfg.defaultMaxAttempts);
            return cfg;
          });
          await ctx.store.appendOperatorAudit('update_policies', 'guardrails', `crossVendor=${saved.crossVendorRequired}, failover=${saved.enableFailover}, maxParallel=${saved.maxParallelWave}`);
          return { ok: true, policies: saved };
        },
      },
      {
        name: 'app_mimo_desktop_gateway',
        title: 'Invoke Xiaomi MiMo Desktop Agent Gateway',
        description: 'Sends prompts or queries contacts/replies directly through the running Xiaomi MiMo AI Desktop gateway without consuming separate platform API balance.',
        inputSchema: {
          type: 'object',
          properties: {
            action: { type: 'string', enum: ['contacts', 'talk', 'reply', 'report_event'] },
            message: { type: 'string' },
            contact: { type: 'string' },
            contactId: { type: 'string' },
            mode: { type: 'string', enum: ['sync', 'async'] },
            requestId: { type: 'string' },
            source: { type: 'string' },
            type: { type: 'string' },
            subject: { type: 'string' },
            summary: { type: 'string' },
            timeoutMs: { type: 'number' },
          },
          required: ['action'],
        },
        visibility: ['app'],
        async handler(args, ctx) {
          const action = String(args?.action || '').trim();
          const opts = ctx?.mimoGatewayOptions && typeof ctx.mimoGatewayOptions === 'object'
            ? { ...ctx.mimoGatewayOptions }
            : {};
          let result;
          if (action === 'contacts') {
            result = await listMimoDesktopContacts({ ...opts, timeoutMs: args?.timeoutMs || 15000 });
          } else if (action === 'talk') {
            result = await talkToMimoDesktopSession({
              ...opts,
              message: String(args?.message || ''),
              contact: args?.contact ? String(args.contact) : '',
              contactId: args?.contactId ? String(args.contactId) : '',
              mode: args?.mode === 'async' ? 'async' : 'sync',
              requestId: args?.requestId ? String(args.requestId) : '',
              timeoutMs: args?.timeoutMs || (args?.mode === 'async' ? 15000 : 135000),
            });
          } else if (action === 'reply') {
            result = await getMimoDesktopSessionReply({
              ...opts,
              requestId: String(args?.requestId || ''),
              timeoutMs: args?.timeoutMs || 15000,
            });
          } else if (action === 'report_event') {
            result = await reportMimoDesktopEvent({
              ...opts,
              source: args?.source ? String(args.source) : 'df-control-center',
              type: String(args?.type || 'task.event'),
              subject: String(args?.subject || ''),
              summary: String(args?.summary || ''),
              timeoutMs: args?.timeoutMs || 15000,
            });
          } else {
            return { ok: false, error: `Unknown action: ${action}` };
          }
          await ctx.store.appendOperatorAudit(
            'mimo_desktop_gateway',
            action,
            `ok=${Boolean(result?.ok)}${result?.error ? ` err=${String(result.error).slice(0, 120)}` : ''}`,
          );
          return result;
        },
      },
      {
        name: 'app_fleet_mcp_installer',
        title: 'Universal Fleet MCP Client Auto-Installer',
        description: 'Inspects or idempotently registers df-control-center and df-studio MCP servers across installed AI IDE/CLI clients.',
        authPolicy: (args) => {
          const a = String(args?.action || '');
          if (a === 'inspect') return 'public-read';
          if (a === 'apply') return 'confirmed-write';
          return 'authenticated-write';
        },
        inputSchema: {
          type: 'object',
          properties: {
            action: { type: 'string', enum: ['inspect', 'apply'] },
            targetIds: { type: 'array', items: { type: 'string' }, maxItems: 16 },
          },
          required: ['action'],
        },
        visibility: ['app'],
        async handler(args, ctx) {
          const action = String(args?.action || '');
          const pluginRoot = ctx?.roots?.pluginRoot || '';
          const v2Root = ctx?.roots?.v2Root || '';
          const dataDir = ctx?.roots?.dataDir || '';
          const targetIds = Array.isArray(args?.targetIds) ? args.targetIds : [];
          if (action === 'inspect') {
            return await inspectFleetMcpClients({ pluginRoot, v2Root, dataDir, targetIds });
          }
          if (action === 'apply') {
            const report = await applyFleetMcpInstall({ pluginRoot, v2Root, dataDir, targetIds });
            await ctx?.store?.appendOperatorAudit?.(
              'fleet_mcp_installer_apply',
              'fleet_clients',
              `installed=${report.summary.installed};updated=${report.summary.updated};failed=${report.summary.failed}`,
            );
            return report;
          }
          return { ok: false, recoverable: true, code: 'UNSUPPORTED_ACTION', guidance: 'Используйте action: "inspect" или "apply".' };
        },
      },
    ],

    async getSummary(ctx) {
      const v2Root = ctx.roots?.v2Root || ctx.store?.roots?.v2Root || '';
      const [adapters, arbiterLedger, cachedFreshness, cachedFreeRadar, pricingCatalog, providersCatalog] = await Promise.all([
        ensureAdapters(ctx, false),
        readArbiterLedgerSnapshot(v2Root),
        readCachedCliFreshness(ctx.store),
        readCachedFreeModelsRadar(ctx.store),
        ctx.store.readPricingCatalog(),
        ctx.store.readProvidersCatalog(),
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

      const freeModelsRadar = buildFreeModelsSnapshot({
        providerCards: allProviders,
        controlConfig: cfg,
        pricingCatalog,
        providersCatalog,
        prevItems: cachedFreeRadar.items || [],
        checkedAtUtc: cachedFreeRadar.checkedAtUtc,
        ttlMs: cachedFreeRadar.ttlMs,
        autoCheckDue: cachedFreeRadar.autoCheckDue,
      });

      const manifestAudit = auditProviderCatalogManifests([
        ...(providersCatalog?.providers || []),
        ...(cfg?.customProviders || []),
      ]);
      const circuitBreaker = getPersistentLlmCircuitBreaker().getSnapshot(Date.now());
      const alerts = [];
      if (manifestAudit.invalidCount > 0) {
        alerts.push({
          severity: 'warn',
          code: 'ADAPTER_MANIFEST_VIOLATION',
          title: `Нарушения манифестов адаптеров: ${manifestAudit.invalidCount}`,
          message: manifestAudit.violations.slice(0, 3).map((v) => `${v.id}: ${v.errors.join(', ')}`).join('; '),
        });
      }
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
      for (const [provId, cb] of Object.entries(circuitBreaker)) {
        if (cb?.open) {
          alerts.push({
            severity: 'warn',
            code: 'PROVIDER_CIRCUIT_OPEN',
            title: `${provId}: Circuit breaker OPEN`,
            message: `Cooldown active (${Math.ceil((cb.retryAfterMs || 0) / 1000)}s left, ${cb.lastKind || 'TRIPPED'}).`,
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
          freeModelsRadar,
          circuitBreaker,
          manifestAudit: {
            ok: manifestAudit.ok,
            total: manifestAudit.total,
            validCount: manifestAudit.validCount,
            invalidCount: manifestAudit.invalidCount,
            deprecatedCount: manifestAudit.deprecatedCount,
            violationsCount: manifestAudit.violations.length,
          },
          catalogIntegrityAudit: (() => {
            const localModels = allProviders.flatMap((p) => (p?.models || []).map((m) => ({ id: m?.id || '', endpoint: m?.endpoint || '' })));
            const validated = validateOfflineModelCatalog({ catalog: { models: localModels } });
            const diff = diffUpstreamModelCatalog(localModels, localModels);
            return { ok: validated.ok, modelCount: validated.modelCount, blockedPrefixes: PRIVATE_CATALOG_PREFIXES, hasDrift: diff.hasDrift };
          })(),
          telemetryProvenanceSummary: {
            tiers: TELEMETRY_PROVENANCE_TIERS,
            unofficialFailSoftSample: evaluateFailSoftUnofficialQuota({ pluginId: 'probe', probeResult: { ok: false, errorCode: 'NOT_CONFIGURED' }, nowUtc: new Date().toISOString() }),
            offPeakHints: ['deepseek', 'glm'].map((pid) => computeOffPeakSchedulingHint({ providerId: pid, nowUtc: new Date().toISOString(), availableChannels: ['subscription', 'api_payg'] })),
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
