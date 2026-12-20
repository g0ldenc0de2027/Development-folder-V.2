import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import { ControlConfigStore, PLUGIN_ROOT, resolveWorkspaceRoots } from '../core/config-store.mjs';
import { tokenCraftChange, tokenCraftPercent } from '../core/token-craft-change.mjs';
import { ProcessSupervisor } from '../core/process-supervisor.mjs';
import { ProjectViewerBridge } from '../core/project-viewer-bridge.mjs';
import { redactSecrets, resolveScopedPath } from '../core/redaction.mjs';
import { createBackupHandoverModule } from '../modules/backup-handover.mjs';
import { createDesignSystemModule } from '../modules/design-system.mjs';
import { createExtensionsSystemModule } from '../modules/extensions-system.mjs';
import { createFleetModelsModule } from '../modules/fleet-models.mjs';
import { createKnowledgeBaseModule } from '../modules/knowledge-base.mjs';
import { createLogsScoreboardModule } from '../modules/logs-scoreboard.mjs';
import { createMissionControlModule } from '../modules/mission-control.mjs';
import { createPrReleaseGateModule } from '../modules/pr-release-gate.mjs';
import { createProjectAnalyticsModule } from '../modules/project-analytics.mjs';
import { createProjectsFactoryModule } from '../modules/projects-factory.mjs';
import { createQueueWorkbenchesModule } from '../modules/queue-workbenches.mjs';
import { createModuleRegistry, validateToolArgs } from '../modules/registry.mjs';
import { createSpecGateSecurityModule } from '../modules/spec-gate-security.mjs';
import { createTemplateEvolutionModule } from '../modules/template-evolution.mjs';
import { createTodoPlannerModule } from '../modules/todo-planner.mjs';
import { createUsageEconomicsModule } from '../modules/usage-economics.mjs';

export const UI_RESOURCE_URI = 'ui://df-control-center/app.html';

const INITIAL_TABS = [
  'mission-control', 'todo-planner', 'project-progress', 'project-cost', 'project-velocity', 'fleet-models',
  'usage-economics', 'queue-workbenches', 'pr-release-gate', 'logs-scoreboard', 'projects-factory',
  'spec-gate-security', 'knowledge-base', 'backup-handover', 'template-evolution', 'design-system', 'extensions-system',
];

const OPEN_CONTROL_CENTER_INPUT = {
  type: 'object',
  properties: {
    initialTab: {
      type: 'string',
      maxLength: 64,
      enum: INITIAL_TABS,
      description: 'Optional section to open. An explicit choice must be available in the current dashboard.',
    },
  },
};

function selectInitialTab(requested, modules) {
  // Older summaries did not include descriptors. Preserve the default only:
  // they cannot confirm that a specifically requested section exists.
  if (modules === undefined && requested === undefined) return 'mission-control';
  const available = Array.isArray(modules)
    ? modules.map(item => item?.id).filter(id => INITIAL_TABS.includes(id))
    : [];
  if (requested !== undefined) {
    if (!available.includes(requested)) throw new Error(`CONTROL_CENTER_TAB_UNAVAILABLE:${requested}`);
    return requested;
  }
  if (!available.length) throw new Error('CONTROL_CENTER_TABS_UNAVAILABLE');
  return available.includes('mission-control') ? 'mission-control' : available[0];
}

function parseCliArgs(argv) {
  let dataDir = '';
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--data-dir' && argv[i + 1]) {
      dataDir = argv[i + 1];
      i++;
    } else if (argv[i].startsWith('--data-dir=')) {
      dataDir = argv[i].slice('--data-dir='.length);
    }
  }
  return { dataDir };
}

export function createControlCenterContext(roots) {
  const store = new ControlConfigStore({ roots });
  const supervisor = new ProcessSupervisor();
  const projectViewer = new ProjectViewerBridge({ roots, supervisor });
  const registry = createModuleRegistry([
    createMissionControlModule(),
    createTodoPlannerModule(),
    createProjectAnalyticsModule(),
    createFleetModelsModule(),
    createUsageEconomicsModule(),
    createQueueWorkbenchesModule(),
    createLogsScoreboardModule(),
    createPrReleaseGateModule(),
    createProjectsFactoryModule(),
    createSpecGateSecurityModule(),
    createKnowledgeBaseModule(),
    createBackupHandoverModule(),
    createTemplateEvolutionModule(),
    createDesignSystemModule(),
    createExtensionsSystemModule(),
  ]);
  const sessionToken = crypto.randomBytes(24).toString('hex');
  return { roots, store, supervisor, projectViewer, registry, sessionToken };
}

function buildCompactStatusText(dashboard) {
  const fleet = dashboard.summaries['fleet-models'] || {};
  const usage = dashboard.summaries['usage-economics'] || {};
  const mission = dashboard.summaries['mission-control'] || {};
  const queue = dashboard.summaries['queue-workbenches'] || {};
  const prs = dashboard.summaries['pr-release-gate'] || {};

  const primary = (fleet.primary || []).map((p) => {
    const m = p.config?.model || 'default';
    const ef = p.config?.reasoningEffort || 'default';
    return `${p.providerId}:${p.config?.enabled ? 'ON' : 'OFF'}(${m}/${ef})`;
  });
  const tot = usage.totals || {};
  const tToday = tot.today?.totalTokens || 0;
  const tWeek = tot.week?.totalTokens || 0;
  const tMonth = tot.month?.totalTokens || 0;
  const tc = usage.tokenCraft || {};
  const change = tokenCraftChange(tc);
  const tcLine = tc.available && tc.runs > 0 && change.deltaTokens !== null
    ? `Token Craft: ${tc.rawTokens.toLocaleString('en-US')} -> ${tc.compactTokens.toLocaleString('en-US')} tok (${tokenCraftPercent(change, '-')}, delta ${change.deltaTokens.toLocaleString('en-US', { signDisplay: 'exceptZero' })}, ${tc.runs} runs; local estimate)`
    : tc.available && tc.runs === 0 ? 'Token Craft: 0 runs'
      : tc.sourceState ? 'Token Craft: data unavailable' : null;
  const ac = usage.autoCalibrate || {};
  const acLine = ac.available && ac.totalInstincts > 0
    ? `Auto-Calibrate: ${ac.totalInstincts} instincts (ACTIVE=${ac.stages?.ACTIVE || 0}, prevented=${ac.totalPrevented}, rate=${ac.preventionRatePct}%, tripped=${ac.trippedBreakersCount})`
    : null;

  return [
    `DF Control Center | Queue: ${mission.queuePaused ? 'PAUSED' : 'ACTIVE'} | Active jobs: ${(mission.activeJobs || []).length}`,
    `Primary fleet: ${primary.join(', ')}`,
    `Tokens — today: ${tToday.toLocaleString('en-US')}, 7d: ${tWeek.toLocaleString('en-US')}, 30d: ${tMonth.toLocaleString('en-US')}`,
    ...(tcLine ? [tcLine] : []),
    ...(acLine ? [acLine] : []),
    `Tickets: ${(queue.tickets || []).length} (collisions: ${(queue.collisions || []).length}) | Open PRs: ${prs.totalOpen || 0} (ready: ${prs.totalReady || 0})`,
  ].join('\n');
}

function redactDashboardForModel(dashboard) {
  if (!dashboard || typeof dashboard !== 'object') return dashboard;
  const summaries = dashboard.summaries;
  if (!summaries || typeof summaries !== 'object') return dashboard;

  let nextSummaries = null;
  const ensureCopy = () => {
    if (!nextSummaries) nextSummaries = { ...summaries };
  };

  const mc = summaries['mission-control'];
  if (mc?.projectViewer?.url) {
    ensureCopy();
    nextSummaries['mission-control'] = {
      ...mc,
      projectViewer: {
        ...mc.projectViewer,
        url: undefined,
        urlAvailable: true,
      },
    };
  }

  const pa = summaries['project-analytics'];
  if (pa?.url) {
    ensureCopy();
    nextSummaries['project-analytics'] = {
      ...pa,
      url: undefined,
      urlAvailable: true,
    };
  }

  return nextSummaries ? { ...dashboard, summaries: nextSummaries } : dashboard;
}

const READ_ONLY_SUBACTIONS = new Map([
  ['app_read_artifact', () => true],
  ['app_todo_action', (args) => ['query', 'export_json', 'export_markdown', 'format_df_draft', 'hotkey_status'].includes(args?.action)],
  ['app_kb_action', (args) => ['recall', 'vault_inspect', 'vault_discover', 'inbox_list'].includes(args?.action) || (args?.action === 'promote' && args?.dryRun === true)],
  ['app_project_viewer_action', (args) => args?.action === 'status'],
  ['app_design_system_action', (args) => [
    'get_catalog',
    'get_contrast_report',
    'get_token_listing',
    'get_themes_18',
    'get_registry',
    'search_catalog',
    'synthesize_concepts',
    'validate_uispec',
    'lint_snippet',
    'fix_snippet',
  ].includes(args?.action)],
  ['app_token_craft_guard_config', (args) => args?.action === 'get'],
]);

function isKnownReadOnlyTool(name, args) {
  const fn = READ_ONLY_SUBACTIONS.get(name);
  return fn ? fn(args) : false;
}

export function createControlCenterMcpServer(ctx) {
  const STATUS_CACHE_TTL_MS = 10_000;
  // A local-only request and one that includes external PRs are distinct
  // snapshots. Both maps have at most two entries per server.
  const snapshots = new Map();
  const pending = new Map();

  const invalidateDashboardCache = () => {
    snapshots.clear();
    pending.clear();
  };

  const getCachedDashboard = async ({ skipExternalPrFetch = true, forceRefresh = false } = {}) => {
    const current = pending.get(skipExternalPrFetch);
    // Explicit refresh can supersede an ordinary read. All readers join an
    // already-running refresh instead of returning an older snapshot.
    if (current && (!forceRefresh || current.forceRefresh)) return current.promise;
    const cached = snapshots.get(skipExternalPrFetch);
    if (!forceRefresh && cached) {
      // A partial clock rollback can leave a positive wall age. Neither
      // clock may extend the completed snapshot beyond its original TTL.
      const age = Date.now() - cached.completedAt;
      const elapsed = performance.now() - cached.completedTick;
      if (age >= 0 && age < STATUS_CACHE_TTL_MS && elapsed >= 0 && elapsed < STATUS_CACHE_TTL_MS) {
        return cached.value;
      }
    }

    const request = {
      forceRefresh,
      promise: Promise.resolve().then(() => ctx.registry.getDashboardSnapshot(ctx, { skipExternalPrFetch, forceRefresh })),
    };
    pending.set(skipExternalPrFetch, request);
    try {
      const value = await request.promise;
      // A newer read or a successful registry update may have detached us.
      if (pending.get(skipExternalPrFetch) === request) {
        snapshots.set(skipExternalPrFetch, { value, completedAt: Date.now(), completedTick: performance.now() });
      }
      return value;
    } finally {
      if (pending.get(skipExternalPrFetch) === request) pending.delete(skipExternalPrFetch);
    }
  };

  const server = new Server(
    { name: 'df-control-center', version: '1.0.0' },
    { capabilities: { tools: {}, resources: {} } },
  );

  server.setRequestHandler(ListResourcesRequestSchema, async () => ({
    resources: [
      {
        uri: UI_RESOURCE_URI,
        name: 'DF Control Center UI',
        description: 'Self-contained HTML UI bundle for DF Control Center.',
        mimeType: 'text/html;profile=mcp-app',
        _meta: {
          ui: {
            prefersBorder: false,
          },
        },
      },
    ],
  }));

  server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
    const uri = request.params?.uri;
    if (uri !== UI_RESOURCE_URI) {
      throw new Error(`UNKNOWN_RESOURCE_URI:${uri}`);
    }
    let htmlPath = path.join(ctx.roots.pluginRoot, 'dist', 'app.html');
    if (process.env.DF_CONTROL_CENTER_HTML) {
      const candidateAbs = path.resolve(process.env.DF_CONTROL_CENTER_HTML);
      const relToPlugin = path.relative(path.resolve(ctx.roots.pluginRoot), candidateAbs);
      htmlPath = resolveScopedPath(ctx.roots.pluginRoot, relToPlugin);
    }
    const html = await fs.readFile(htmlPath, 'utf8');
    return {
      contents: [
        {
          uri: UI_RESOURCE_URI,
          mimeType: 'text/html;profile=mcp-app',
          text: html,
          _meta: {
            ui: {
              prefersBorder: false,
            },
          },
        },
      ],
    };
  });

  server.setRequestHandler(ListToolsRequestSchema, async () => {
    const modelTools = [
      {
        name: 'open_control_center',
        title: 'DF Control Center',
        description: 'Opens the unified Development Folder V.2 & Multi-AI Fleet Control Center UI.',
        inputSchema: OPEN_CONTROL_CENTER_INPUT,
        _meta: {
          ui: {
            resourceUri: UI_RESOURCE_URI,
          },
          'com.google.antigravity/ui': {
            entrypoints: [
              { type: 'aux_pane', title: 'DF Control Center' },
              { type: 'global', title: 'DF Control Center' },
            ],
          },
        },
      },
      {
        name: 'get_control_center_status',
        title: 'Get DF Control Center Status',
        description: 'Returns current AI fleet configuration, live tokens/quotas summary, queue status, and open PR readiness.',
        inputSchema: {
          type: 'object',
          properties: {
            includeExternalPrs: {
              type: 'boolean',
              description: 'Include external PRs in this snapshot. Use forceRefresh to skip the cached result.',
            },
            forceRefresh: {
              type: 'boolean',
              description: 'Skip the 10-second status cache. Concurrent refreshes of the same kind share one request.',
            },
          },
        },
      },
      {
        name: 'app_get_dashboard',
        title: 'Get Full Control Center Dashboard',
        description: 'App-only hydrated dashboard payload across all registered modules.',
        inputSchema: {
          type: 'object',
          properties: {
            skipPrFetch: { type: 'boolean' },
            useCache: { type: 'boolean', description: 'Reuse a matching snapshot for up to 10 seconds. Defaults to a fresh request.' },
          },
        },
        _meta: {
          ui: {
            visibility: ['app'],
          },
        },
      },
    ];

    const moduleTools = ctx.registry.listTools().map((t) => ({
      name: t.name,
      title: t.title,
      description: t.description,
      inputSchema: t.inputSchema,
      _meta: {
        ui: {
          visibility: t.visibility || ['app'],
        },
      },
    }));

    return { tools: [...modelTools, ...moduleTools] };
  });

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const name = request.params?.name;
    const args = request.params?.arguments || {};

    try {
      if (name === 'open_control_center') {
        const cleanArgs = validateToolArgs(name, OPEN_CONTROL_CENTER_INPUT, args);
        const dashboard = await getCachedDashboard({ skipExternalPrFetch: true });
        const initialTab = selectInitialTab(cleanArgs.initialTab, dashboard.modules);
        const safeDashboard = redactDashboardForModel(dashboard);
        return {
          content: [{ type: 'text', text: buildCompactStatusText(safeDashboard) }],
          structuredContent: {
            initialTab,
            dashboard: safeDashboard,
          },
        };
      }

      if (name === 'get_control_center_status') {
        const cleanArgs = validateToolArgs(name, {
          type: 'object',
          properties: {
            includeExternalPrs: { type: 'boolean' },
            forceRefresh: { type: 'boolean' },
          },
        }, args);
        const dashboard = await getCachedDashboard({
          skipExternalPrFetch: cleanArgs?.includeExternalPrs !== true,
          forceRefresh: cleanArgs?.forceRefresh === true,
        });
        const mc = dashboard.summaries?.['mission-control'];
        const safeMc = mc?.projectViewer?.url
          ? {
              ...mc,
              projectViewer: {
                ...mc.projectViewer,
                url: undefined,
                urlAvailable: true,
              },
            }
          : mc;
        return {
          content: [{ type: 'text', text: buildCompactStatusText(dashboard) }],
          structuredContent: {
            generatedAtUtc: dashboard.generatedAtUtc,
            alerts: dashboard.alerts,
            missionControl: safeMc,
            usageTotals: dashboard.summaries['usage-economics']?.totals,
            tokenCraft: dashboard.summaries['usage-economics']?.tokenCraft || null,
            autoCalibrate: dashboard.summaries['usage-economics']?.autoCalibrate || null,
            prGate: dashboard.summaries['pr-release-gate'],
          },
        };
      }

      if (name === 'app_get_dashboard') {
        const cleanArgs = validateToolArgs(name, {
          type: 'object',
          properties: {
            skipPrFetch: { type: 'boolean' },
            useCache: { type: 'boolean' },
          },
        }, args);
        const dashboard = await getCachedDashboard({
          skipExternalPrFetch: cleanArgs?.skipPrFetch === true,
          forceRefresh: cleanArgs?.useCache !== true,
        });
        return {
          content: [{ type: 'text', text: 'dashboard_ok' }],
          structuredContent: {
            ...dashboard,
            sessionToken: ctx.sessionToken,
          },
        };
      }

      if (ctx.registry.hasTool(name)) {
        const result = await ctx.registry.invokeTool(name, args, ctx);
        if (!isKnownReadOnlyTool(name, args)) {
          invalidateDashboardCache();
        }
        return {
          content: [{ type: 'text', text: `${name}: ok` }],
          structuredContent: result,
        };
      }

      throw new Error(`UNKNOWN_TOOL:${name}`);
    } catch (err) {
      const msg = redactSecrets(err?.message || String(err));
      return {
        isError: true,
        content: [{ type: 'text', text: msg }],
        structuredContent: { ok: false, error: msg },
      };
    }
  });

  return server;
}

export function isDirectEntrypoint(argv1, metaUrl = import.meta.url) {
  if (!argv1 || !metaUrl) return false;
  try {
    const target = path.resolve(argv1);
    const self = path.resolve(fileURLToPath(metaUrl));
    return process.platform === 'win32'
      ? target.toLowerCase() === self.toLowerCase()
      : target === self;
  } catch {
    return false;
  }
}

const isEntrypoint = isDirectEntrypoint(process.argv[1], import.meta.url);

if (isEntrypoint) {
  const { dataDir } = parseCliArgs(process.argv.slice(2));
  const roots = await resolveWorkspaceRoots({ pluginRoot: PLUGIN_ROOT, dataDir });
  const ctx = createControlCenterContext(roots);
  const server = createControlCenterMcpServer(ctx);
  let cleaningUp = false;
  const cleanupOnExit = async () => {
    if (cleaningUp) return;
    cleaningUp = true;
    const hardExit = setTimeout(() => process.exit(0), 4000);
    hardExit.unref?.();
    await Promise.allSettled([
      server.close().catch(() => {}),
      ctx.supervisor.emergencyStopAll().catch(() => {}),
      ctx.projectViewer.stop().catch(() => {}),
    ]);
    process.exit(0);
  };
  process.on('SIGINT', () => { void cleanupOnExit(); });
  process.on('SIGTERM', () => { void cleanupOnExit(); });
  process.stdin.on('close', () => { void cleanupOnExit(); });
  process.stdin.on('end', () => { void cleanupOnExit(); });
  const transport = new StdioServerTransport();
  await server.connect(transport);
}
