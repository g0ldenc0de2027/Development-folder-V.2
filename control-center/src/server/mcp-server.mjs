import fs from 'node:fs/promises';
import path from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import { ControlConfigStore, PLUGIN_ROOT, resolveWorkspaceRoots } from '../core/config-store.mjs';
import { ideModuleReadTools, isIdeModuleRead } from '../core/ide-tool-policy.mjs';
import { ProcessSupervisor } from '../core/process-supervisor.mjs';
import { ProjectViewerBridge } from '../core/project-viewer-bridge.mjs';
import { redactSecrets, resolveScopedPath } from '../core/redaction.mjs';
import { createBackupHandoverModule } from '../modules/backup-handover.mjs';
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
import { createUsageEconomicsModule } from '../modules/usage-economics.mjs';

export const UI_RESOURCE_URI = 'ui://df-control-center/app.html';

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
    createExtensionsSystemModule(),
  ]);
  return { roots, store, supervisor, projectViewer, registry };
}

async function getHubStatus(hubRoot) {
  if (!hubRoot) return 'not_configured';
  try {
    const directory = await fs.opendir(hubRoot);
    await directory.close();
    return 'available';
  } catch {
    return 'unavailable';
  }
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
  const tcLine = tc.available && tc.runs > 0
    ? `Token Craft: ${tc.rawTokens.toLocaleString('en-US')} -> ${tc.compactTokens.toLocaleString('en-US')} tok (-${tc.savedPercent}%, saved ${tc.savedTokens.toLocaleString('en-US')}, ${tc.runs} runs)`
    : null;

  const queueStatus = dashboard.roots.hubStatus === 'available'
    ? (mission.queuePaused ? 'PAUSED' : 'ACTIVE')
    : 'UNAVAILABLE';
  return [
    `DF Control Center | Queue: ${queueStatus} | Active jobs: ${(mission.activeJobs || []).length}`,
    `Primary fleet: ${primary.join(', ')}`,
    `Tokens — today: ${tToday.toLocaleString('en-US')}, 7d: ${tWeek.toLocaleString('en-US')}, 30d: ${tMonth.toLocaleString('en-US')}`,
    ...(tcLine ? [tcLine] : []),
    `Tickets: ${(queue.tickets || []).length} (collisions: ${(queue.collisions || []).length}) | Open PRs: ${prs.totalOpen || 0} (ready: ${prs.totalReady || 0})`,
  ].join('\n');
}

function createLocalPathRedactor(roots) {
  const locations = [
    [roots.hubRoot, '[Hub]'],
    [roots.v2Root, '[V2]'],
    [roots.kbRoot, '[KB]'],
    [roots.devFolderRoot, '[Projects]'],
    [roots.pluginRoot, '[Plugin]'],
    [roots.dataDir, '[Data]'],
    [homedir(), '[Home]'],
  ].filter(([location]) => location && path.isAbsolute(location))
    .map(([location, label]) => [path.resolve(location), label])
    .filter(([location]) => location !== path.parse(location).root)
    .sort(([a], [b]) => b.length - a.length);
  const escapePattern = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const matcher = (pattern) => new RegExp(
    String.raw`(?<![\p{L}\p{N}_:\\/])(?:${pattern})(?=$|[\\/\s'"\x60<>()[\],;:])`,
    process.platform === 'win32' ? 'giu' : 'gu',
  );
  const replacements = locations.map(([location, label]) => {
    const nativePath = location.split(/[\\/]/).map(escapePattern).join(String.raw`[\\/]`);
    const uri = pathToFileURL(location).href;
    return [matcher(nativePath + '|' + escapePattern(uri)), label];
  });

  return function redactLocalPaths(value) {
    if (Array.isArray(value)) return value.map(redactLocalPaths);
    if (value && typeof value === 'object') {
      return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, redactLocalPaths(item)]));
    }
    if (typeof value !== 'string') return value;

    const localized = replacements.reduce((text, [pattern, label]) => text.replace(pattern, label), value);
    // Standalone unscoped paths can include external worktrees, custom CLI binaries, and UNC shares.
    if (!/[\r\n]/.test(localized) && /^(?:[a-z]:[\\/]|[\\/]|file:[\\/])/i.test(localized.trim())) {
      return '[local path]';
    }
    return localized;
  };
}

export function createControlCenterMcpServer(ctx) {
  const redactLocalPaths = createLocalPathRedactor(ctx.roots);
  const STATUS_CACHE_TTL_MS = 10_000;
  let cachedSnapshot = null;
  let cachedSnapshotAt = 0;
  let cachedIncludeExternalPrs = false;

  // Summary consumers need viewer telemetry, but the viewer URL is a local credential.
  const readContext = {
    ...ctx,
    projectViewer: ctx.projectViewer && {
      async getStatus() {
        const { url, ...status } = await ctx.projectViewer.getStatus({ fetchLive: false });
        return status;
      },
    },
  };

  const getCachedDashboard = async ({ skipExternalPrFetch = true, forceRefresh = false } = {}) => {
    const now = Date.now();
    const wantsExternalPrs = !skipExternalPrFetch;
    const hubStatus = await getHubStatus(ctx.roots.hubRoot);
    const cacheValid =
      !forceRefresh &&
      cachedSnapshot !== null &&
      cachedSnapshot.roots.hubStatus === hubStatus &&
      (now - cachedSnapshotAt) < STATUS_CACHE_TTL_MS &&
      (!wantsExternalPrs || cachedIncludeExternalPrs);
    if (cacheValid) {
      return cachedSnapshot;
    }
    let snapshotContext = readContext;
    if (hubStatus === 'unavailable') {
      const roots = { ...ctx.roots, hubRoot: '', configured: false };
      snapshotContext = { ...readContext, roots, store: new ControlConfigStore({ roots }) };
    }
    const fresh = await ctx.registry.getDashboardSnapshot(snapshotContext, { skipExternalPrFetch });
    fresh.roots = { ...fresh.roots, hubConfigured: Boolean(ctx.roots.hubRoot), hubStatus };
    cachedSnapshot = redactLocalPaths(fresh);
    cachedSnapshotAt = Date.now();
    cachedIncludeExternalPrs = wantsExternalPrs;
    return cachedSnapshot;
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
        inputSchema: {
          type: 'object',
          properties: {
            initialTab: {
              type: 'string',
              description: 'Optional initial section ID (mission-control, project-progress, project-cost, project-velocity, fleet-models, usage-economics, queue-workbenches, pr-release-gate, logs-scoreboard, projects-factory, spec-gate-security, knowledge-base, backup-handover, template-evolution, extensions-system).',
            },
          },
        },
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
              description: 'Optional flag to force live external PR fetch via gh instead of lightweight cached summary.',
            },
            forceRefresh: {
              type: 'boolean',
              description: 'Optional flag to bypass the 10-second status snapshot cache.',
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
            useCache: { type: 'boolean' },
          },
        },
        _meta: {
          ui: {
            visibility: ['app'],
          },
        },
      },
    ];

    const hubStatus = await getHubStatus(ctx.roots.hubRoot);
    const moduleTools = ctx.registry.listTools().filter((tool) => ideModuleReadTools.has(tool.name)).map((tool) => {
      const { property, values } = ideModuleReadTools.get(tool.name);
      const availableValues = tool.name === 'app_read_artifact' && hubStatus !== 'available'
        ? values.filter((value) => value === 'job-log')
        : values;
      return {
        name: tool.name,
        title: tool.name === 'app_df_task_action' ? 'Read V2 Task Card' : 'Read Ticket Report or Log',
        inputSchema: {
          ...tool.inputSchema,
          properties: {
            ...tool.inputSchema.properties,
            [property]: { ...tool.inputSchema.properties[property], enum: availableValues },
          },
        },
        _meta: { ui: { visibility: ['app'] } },
      };
    });

    return { tools: [...modelTools, ...moduleTools] };
  });

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const name = request.params?.name;
    const args = request.params?.arguments || {};

    try {
      if (name === 'open_control_center') {
        const cleanArgs = validateToolArgs(name, {
          type: 'object',
          properties: { initialTab: { type: 'string', maxLength: 64 } },
        }, args);
        const dashboard = await getCachedDashboard({ skipExternalPrFetch: true });
        return {
          content: [{ type: 'text', text: buildCompactStatusText(dashboard) }],
          structuredContent: {
            initialTab: typeof cleanArgs?.initialTab === 'string' ? cleanArgs.initialTab : 'mission-control',
            dashboard,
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
        return {
          content: [{ type: 'text', text: buildCompactStatusText(dashboard) }],
          structuredContent: {
            generatedAtUtc: dashboard.generatedAtUtc,
            roots: dashboard.roots,
            alerts: dashboard.alerts,
            missionControl: dashboard.summaries['mission-control'],
            usageTotals: dashboard.summaries['usage-economics']?.totals,
            tokenCraft: dashboard.summaries['usage-economics']?.tokenCraft || null,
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
          structuredContent: dashboard,
        };
      }

      if (ctx.registry.hasTool(name)) {
        if (!isIdeModuleRead(name, args)) {
          throw new Error(`WRITE_ACTION_UNAUTHORIZED:${name}`);
        }
        if (name === 'app_read_artifact' && args.kind !== 'job-log') {
          const hubStatus = await getHubStatus(ctx.roots.hubRoot);
          if (hubStatus === 'not_configured') throw new Error('HUB_ROOT_NOT_CONFIGURED');
          if (hubStatus === 'unavailable') throw new Error('HUB_ROOT_UNAVAILABLE');
        }
        const result = await ctx.registry.invokeTool(name, args, readContext);
        return {
          content: [{ type: 'text', text: `${name}: ok` }],
          structuredContent: redactLocalPaths(result),
        };
      }

      throw new Error(`UNKNOWN_TOOL:${name}`);
    } catch (err) {
      const msg = redactLocalPaths(redactSecrets(err?.message || String(err)));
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
  const transport = new StdioServerTransport();
  await server.connect(transport);
}
