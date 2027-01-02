import fsSync from 'node:fs';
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
import { PLUGIN_ROOT, resolveWorkspaceRoots } from '../core/config-store.mjs';
import { tokenCraftChange, tokenCraftPercent } from '../core/token-craft-change.mjs';
import { buildTokenWatchSummaryLine, collectTokenWatchSnapshot, readTokenWatchConfig } from '../core/token-watch.mjs';
import { redactSecrets, resolveScopedPath } from '../core/redaction.mjs';
import { attachProcessTeardown, startLivenessWatchdog, startPpidWatchdog } from '../core/mcp-hygiene.mjs';
import { validateToolArgs } from '../modules/registry.mjs';
import {
  assertToolVisibilityAllowed,
  isToolDestructiveByPolicy,
  resolveToolAuthClass,
  timingSafeTokenMatch,
} from '../core/tool-auth-policy.mjs';
import { createRetainedEvidenceStore, paginateToolsCatalog } from '../core/mcp-economy.mjs';
import { createControlCenterContext } from './engine-factory.mjs';

export { createControlCenterContext };

export function readModelOnlyTools(capabilitiesPath = path.join(PLUGIN_ROOT, 'capabilities.json')) {
  try {
    const raw = fsSync.readFileSync(capabilitiesPath, 'utf8').replace(/^\uFEFF/, '');
    const parsed = JSON.parse(raw);
    const list = Array.isArray(parsed?.modelOnlyTools) ? parsed.modelOnlyTools : [];
    return new Set(list.filter((n) => typeof n === 'string' && n.trim()).map((n) => n.trim()));
  } catch {
    return new Set();
  }
}

export const UI_RESOURCE_URI = 'ui://df-control-center/app.html';
export const TOKEN_WATCH_RESOURCE_URI = 'ui://df-control-center/token-watch.html';

const INITIAL_TABS = [
  'ai-dialog', 'mission-control', 'todo-planner', 'project-progress', 'project-cost', 'project-velocity', 'fleet-models',
  'usage-economics', 'queue-workbenches', 'pr-release-gate', 'logs-scoreboard', 'projects-factory',
  'spec-gate-security', 'knowledge-base', 'improvement-journal', 'backup-handover', 'template-evolution', 'design-system', 'extensions-system',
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
      : tc.sourceState === 'not_installed' ? 'Token Craft: not installed (optional)'
        : tc.sourceState === 'missing' ? 'Token Craft: not initialized'
          : tc.sourceState ? 'Token Craft: data unavailable' : null;
  const ac = usage.autoCalibrate || {};
  const acDegraded = ac.sourceState === 'degraded' ? ' [degraded: immutable snapshot]' : '';
  const acLine = ac.available && ac.totalInstincts > 0
    ? `Auto-Calibrate: ${ac.totalInstincts} instincts (ACTIVE=${ac.stages?.ACTIVE || 0}, prevented=${ac.totalPrevented}, rate=${ac.preventionRatePct}%, tripped=${ac.trippedBreakersCount})${acDegraded}`
    : null;

  return [
    `DF Control Center | Queue: ${mission.queuePaused ? 'PAUSED' : 'ACTIVE'} | Active jobs: ${(mission.activeJobs || []).length}`,
    `Primary fleet: ${primary.join(', ')}`,
    `Tokens — today: ${tToday.toLocaleString('en-US')}, 7d: ${tWeek.toLocaleString('en-US')}, 30d: ${tMonth.toLocaleString('en-US')}`,
    ...(tcLine ? [tcLine] : []),
    ...(acLine ? [acLine] : []),
    `Tickets: ${(queue.tickets || []).length} (collisions: ${(queue.collisions || []).length}) | ${prs.fetchState === 'NOT_FETCHED' ? 'Open PRs: not fetched (includeExternalPrs=false)' : `Open PRs: ${prs.totalOpen || 0} (ready: ${prs.totalReady || 0})`}`,
  ].join('\n');
}

function redactDashboardForModel(dashboard) {
  if (!dashboard || typeof dashboard !== 'object') return dashboard;
  const { sessionToken: _omittedSessionToken, ...withoutToken } = dashboard;
  const summaries = withoutToken.summaries;
  if (!summaries || typeof summaries !== 'object') return withoutToken;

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

  return nextSummaries ? { ...withoutToken, summaries: nextSummaries } : withoutToken;
}

const SAFE_APP_TOKEN_RE = /^[A-Za-z0-9._-]{16,256}$/;
const EXISTING_APP_TOKEN_META_RE = /[ \t]*<meta\s+name=(["'])df-app-token\1[^>]*>\r?\n?/gi;
const HEAD_OPEN_TAG_RE = /<head(?:\s[^>]*)?>/i;

/**
 * Injects `<meta name="df-app-token" content="..." />` right after `<head>`
 * for MCP App `ui://` HTML resources so IDE panels can authenticate write/L3 actions
 * without exposing `sessionToken` inside model tool responses.
 */
export function injectAppTokenMeta(html, sessionToken) {
  if (typeof html !== 'string' || typeof sessionToken !== 'string') return html;
  const token = sessionToken.trim();
  if (!SAFE_APP_TOKEN_RE.test(token)) return html;
  const stripped = html.replace(EXISTING_APP_TOKEN_META_RE, '');
  const metaTag = `<meta name="df-app-token" content="${token}" />`;
  if (!HEAD_OPEN_TAG_RE.test(stripped)) return stripped;
  return stripped.replace(HEAD_OPEN_TAG_RE, (openTag) => `${openTag}\n  ${metaTag}`);
}

export function createControlCenterMcpServer(ctx, options = {}) {
  const STATUS_CACHE_TTL_MS = 10_000;
  const transportAudience = options?.callerAudience === 'app' ? 'app' : 'model';
  const resolveMcpCallerAudience = (toolArgs) => (
    transportAudience === 'app' || timingSafeTokenMatch(ctx?.sessionToken, toolArgs?._appToken)
      ? 'app'
      : 'model'
  );
  const evidenceStore = createRetainedEvidenceStore();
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

  const touchLiveness = () => {
    try { ctx?.liveness?.touch?.(); } catch {}
  };

  server.setRequestHandler(ListResourcesRequestSchema, async () => {
    touchLiveness();
    return {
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
      {
        uri: TOKEN_WATCH_RESOURCE_URI,
        name: 'Token Watch Live Widget UI',
        description: 'Compact live traffic-light widget for Antigravity token quota, KV-cache health, and model mix.',
        mimeType: 'text/html;profile=mcp-app',
        _meta: {
          ui: {
            prefersBorder: false,
          },
        },
      },
      ...evidenceStore.listResources(Date.now(), { viewerAudience: transportAudience }),
    ],
    };
  });

  server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
    touchLiveness();
    const uri = request.params?.uri;
    if (typeof uri === 'string' && uri.startsWith('df://evidence/')) {
      const resourceAudience = transportAudience === 'app'
        || timingSafeTokenMatch(ctx?.sessionToken, request.params?._meta?._appToken)
        ? 'app'
        : 'model';
      const ev = evidenceStore.readResource(uri, { nowMs: Date.now(), viewerAudience: resourceAudience });
      return {
        contents: [
          {
            uri: ev.uri,
            mimeType: ev.mimeType,
            text: ev.text,
          },
        ],
      };
    }
    if (uri !== UI_RESOURCE_URI && uri !== TOKEN_WATCH_RESOURCE_URI) {
      throw new Error(`UNKNOWN_RESOURCE_URI:${uri}`);
    }
    const isTokenWatch = uri === TOKEN_WATCH_RESOURCE_URI;
    const defaultRel = isTokenWatch ? path.join('dist', 'token-watch.html') : path.join('dist', 'app.html');
    const overrideEnv = isTokenWatch ? process.env.DF_TOKEN_WATCH_HTML : process.env.DF_CONTROL_CENTER_HTML;
    let htmlPath = path.join(ctx.roots.pluginRoot, defaultRel);
    if (overrideEnv) {
      const candidateAbs = path.resolve(overrideEnv);
      const relToPlugin = path.relative(path.resolve(ctx.roots.pluginRoot), candidateAbs);
      htmlPath = resolveScopedPath(ctx.roots.pluginRoot, relToPlugin);
    }
    const html = await fs.readFile(htmlPath, 'utf8');
    const renderedHtml = injectAppTokenMeta(html, ctx?.sessionToken);
    return {
      contents: [
        {
          uri,
          mimeType: 'text/html;profile=mcp-app',
          text: renderedHtml,
          _meta: {
            ui: {
              prefersBorder: false,
            },
          },
        },
      ],
    };
  });

  server.setRequestHandler(ListToolsRequestSchema, async (request) => {
    touchLiveness();
    const READ_ONLY_ANNOTATIONS = Object.freeze({
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    });
    const OPEN_WORLD_TOOL_RE = /(?:refresh_prs|pr_action|probe_fleet|mimo_desktop|github|external|fetch|radar)/i;
    const buildAnnotations = (toolName) => {
      const policy = typeof ctx.registry.getToolAuthPolicy === 'function'
        ? ctx.registry.getToolAuthPolicy(toolName)
        : null;
      const { authClass } = resolveToolAuthClass(toolName, {}, policy);
      const isReadOnly = authClass === 'public-read' || authClass === 'authenticated-read';
      const isOpenWorld = OPEN_WORLD_TOOL_RE.test(toolName);
      if (isReadOnly) return { ...READ_ONLY_ANNOTATIONS, openWorldHint: isOpenWorld };
      const isDestructive = isToolDestructiveByPolicy(toolName, policy);
      return {
        readOnlyHint: false,
        destructiveHint: isDestructive,
        idempotentHint: false,
        openWorldHint: isOpenWorld,
      };
    };

    const modelTools = [
      {
        name: 'open_control_center',
        title: 'DF Control Center',
        description: 'Opens the unified Development Folder V.2 & Multi-AI Fleet Control Center UI.',
        inputSchema: OPEN_CONTROL_CENTER_INPUT,
        annotations: { ...READ_ONLY_ANNOTATIONS },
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
        name: 'open_token_watch',
        title: 'Token Watch',
        description: 'Opens the compact live Token Watch traffic-light side-pane widget for Antigravity quota, KV-cache health, and model mix.',
        inputSchema: {
          type: 'object',
          properties: {
            windowMinutes: {
              type: 'integer',
              minimum: 5,
              maximum: 180,
              description: 'Optional rolling observation window in minutes (default 30).',
            },
          },
        },
        annotations: { ...READ_ONLY_ANNOTATIONS },
        _meta: {
          ui: {
            resourceUri: TOKEN_WATCH_RESOURCE_URI,
          },
          'com.google.antigravity/ui': {
            entrypoints: [
              { type: 'aux_pane', title: 'Token Watch' },
              { type: 'global', title: 'Token Watch' },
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
        annotations: { ...READ_ONLY_ANNOTATIONS, openWorldHint: true },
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
        annotations: { ...READ_ONLY_ANNOTATIONS },
        _meta: {
          ui: {
            visibility: ['app'],
          },
        },
      },
    ];

    const modelOnlySet = readModelOnlyTools();
    const moduleTools = ctx.registry.listTools().map((t) => ({
      name: t.name,
      title: t.title,
      description: t.description,
      inputSchema: t.inputSchema,
      annotations: buildAnnotations(t.name),
      _meta: {
        ui: {
          visibility: t.visibility || ['app'],
        },
        ...(modelOnlySet.has(t.name) ? { df: { modelOnly: true } } : {}),
      },
    }));

    const allTools = [...modelTools, ...moduleTools];
    const paged = paginateToolsCatalog(allTools, {
      cursor: request?.params?.cursor || '',
      brief: process.env.DF_MCP_BRIEF === '1',
      progressive: process.env.DF_MCP_PROGRESSIVE === '1',
    });
    return {
      tools: paged.tools,
      ...(paged.nextCursor ? { nextCursor: paged.nextCursor } : {}),
    };
  });

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    touchLiveness();
    if (ctx?.stats) ctx.stats.toolCalls += 1;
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

      if (name === 'open_token_watch') {
        const cleanArgs = validateToolArgs(name, {
          type: 'object',
          properties: {
            windowMinutes: { type: 'integer', minimum: 5, maximum: 180 },
          },
        }, args);
        const baseCfg = readTokenWatchConfig({ dataDir: ctx.roots.dataDir }).config;
        const override = Number.isInteger(cleanArgs?.windowMinutes)
          ? { ...baseCfg, windowMinutes: cleanArgs.windowMinutes }
          : null;
        const snapshot = await collectTokenWatchSnapshot({
          dataDir: ctx.roots.dataDir,
          pluginRoot: ctx.roots.pluginRoot,
          configOverride: override,
        });
        return {
          content: [{ type: 'text', text: buildTokenWatchSummaryLine(snapshot) }],
          structuredContent: {
            ok: true,
            snapshot,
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
        const safeDashboard = redactDashboardForModel(dashboard);
        const safeMc = safeDashboard.summaries?.['mission-control'];
        return {
          content: [{ type: 'text', text: buildCompactStatusText(safeDashboard) }],
          structuredContent: {
            generatedAtUtc: safeDashboard.generatedAtUtc,
            alerts: safeDashboard.alerts,
            missionControl: safeMc,
            usageTotals: safeDashboard.summaries['usage-economics']?.totals,
            tokenCraft: safeDashboard.summaries['usage-economics']?.tokenCraft || null,
            autoCalibrate: safeDashboard.summaries['usage-economics']?.autoCalibrate || null,
            prGate: safeDashboard.summaries['pr-release-gate'],
          },
        };
      }

      if (name === 'app_get_dashboard') {
        const callerAudience = resolveMcpCallerAudience(args);
        assertToolVisibilityAllowed('app_get_dashboard', ['app'], callerAudience);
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
        const { sessionToken: _neverDiscloseSessionToken, ...safePayload } = dashboard && typeof dashboard === 'object' ? dashboard : {};
        return {
          content: [{ type: 'text', text: 'dashboard_ok' }],
          structuredContent: safePayload,
        };
      }

      if (ctx.registry.hasTool(name)) {
        const callerAudience = resolveMcpCallerAudience(args);
        const toolVisibility = typeof ctx.registry.getToolVisibility === 'function'
          ? ctx.registry.getToolVisibility(name)
          : ['app'];
        assertToolVisibilityAllowed(name, toolVisibility, callerAudience);
        const result = await ctx.registry.invokeTool(name, args, { ...ctx, callerAudience });
        const isReadOnly = typeof ctx.registry.isReadOnlyInvocation === 'function'
          ? ctx.registry.isReadOnlyInvocation(name, args)
          : false;
        if (!isReadOnly) {
          invalidateDashboardCache();
        }
        const failed = result?.ok === false || result?.success === false || Boolean(result?.error || result?.isError || result?.recoverable);
        let text = result?.recoverable && result?.guidance
          ? `${name} [${result.code || 'GUIDANCE'}]: ${redactSecrets(result.guidance)}`
          : `${name}: ${failed ? 'failed' : 'ok'}`;
        if (!failed && process.env.DF_MCP_RETAIN_EVIDENCE !== '0') {
          const serialized = JSON.stringify(result ?? null);
          const retained = evidenceStore.maybeRetain(serialized, {
            toolName: name,
            nowMs: Date.now(),
            visibility: toolVisibility,
            callerAudience,
          });
          if (retained.retained) {
            return {
              content: [{
                type: 'text',
                text: `${name}: ok (retained ${retained.byteLength} bytes at ${retained.uri})`,
              }],
              structuredContent: {
                ok: true,
                retainedEvidence: retained,
              },
            };
          }
        }
        return {
          content: [{ type: 'text', text }],
          structuredContent: failed ? { ...result, ok: false } : result,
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
  let ppidWatchdog = null;
  let teardown = null;
  const liveness = startLivenessWatchdog({ idleTimeoutMs: 0 });
  ctx.liveness = liveness;
  const cleanupOnExit = async () => {
    if (cleaningUp) return;
    cleaningUp = true;
    ppidWatchdog?.stop();
    liveness.stop();
    teardown?.detach();
    const hardExit = setTimeout(() => process.exit(0), 4000);
    hardExit.unref?.();
    await Promise.allSettled([
      server.close().catch(() => {}),
      ctx.supervisor.emergencyStopAll().catch(() => {}),
      ctx.projectViewer.stop().catch(() => {}),
    ]);
    process.exit(0);
  };
  teardown = attachProcessTeardown({ onShutdown: () => void cleanupOnExit() });
  ppidWatchdog = startPpidWatchdog({
    parentPid: process.ppid,
    intervalMs: 5000,
    onParentDead: () => void cleanupOnExit(),
  });
  const transport = new StdioServerTransport();
  await server.connect(transport);
}
