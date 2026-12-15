import { execFile } from 'node:child_process';
import fsSync from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { normalizeCustomExtension } from '../core/config-store.mjs';
import { discoverWorkspaceTargets, resolveTargetPathById, runDfCli } from '../core/df-runner.mjs';

const execFileAsync = promisify(execFile);

export function createExtensionsSystemModule() {
  let lastExtensionRun = null;

  async function listAllExtensions(ctx) {
    const repoExt = await ctx.store.readRepoExtensions();
    const cfg = ctx.controlConfig || (await ctx.store.readControlConfig());
    const builtIns = (repoExt.extensions || []).map((e) => ({ ...e, custom: false }));
    const customs = (cfg.customExtensions || []).map((e) => ({ ...e, custom: true }));
    const seen = new Set();
    const merged = [];
    for (const item of [...builtIns, ...customs]) {
      if (!item?.id || seen.has(item.id)) continue;
      seen.add(item.id);
      merged.push(item);
    }
    return merged;
  }

  return {
    id: 'extensions-system',
    tools: [
      {
        name: 'app_run_extension',
        title: 'Run Declarative Extension Command',
        description: 'Validates inputs against the extension schema and executes the bound df subcommand safely.',
        inputSchema: {
          type: 'object',
          properties: {
            extensionId: { type: 'string' },
            targetId: { type: 'string' },
            values: { type: 'object', additionalProperties: true },
          },
          required: ['extensionId'],
        },
        visibility: ['app'],
        async handler(args, ctx) {
          const extId = String(args?.extensionId || '').trim();
          const all = await listAllExtensions(ctx);
          const ext = all.find((e) => e.id === extId);
          if (!ext) throw new Error(`EXTENSION_NOT_FOUND:${extId}`);

          const cliArgs = [...(ext.subcommand || [])];
          if (ext.acceptsTargetProject && args?.targetId) {
            const targets = typeof ctx.getWorkspaceTargets === 'function'
        ? await ctx.getWorkspaceTargets()
        : await discoverWorkspaceTargets(ctx.roots);
            const targetPath = resolveTargetPathById(targets, args.targetId, ctx.roots.v2Root);
            cliArgs.push('-ProjectRoot', targetPath);
          }

          const values = args?.values && typeof args.values === 'object' ? args.values : {};
          for (const param of ext.parameters || []) {
            const rawVal = values[param.name] ?? param.default;
            if (param.type === 'boolean') {
              if (rawVal === true || rawVal === 'true') cliArgs.push(param.flag);
            } else if (rawVal !== undefined && rawVal !== null && String(rawVal).trim() !== '') {
              const sVal = String(rawVal).trim();
              if (/[&|;><`$()]/.test(sVal)) throw new Error(`UNSAFE_EXTENSION_PARAM:${param.name}`);
              cliArgs.push(param.flag, sVal);
            }
          }

          // Custom commands can return text or JSON, and flag-like values are allowed.
          const res = await runDfCli(ctx.roots, cliArgs, { timeoutMs: 25000, requireJson: !ext.custom });
          lastExtensionRun = {
            extensionId: ext.id,
            title: ext.title,
            timestampUtc: new Date().toISOString(),
            ...res,
          };
          await ctx.store.appendOperatorAudit('run_extension', ext.id, `ok=${res.ok}`);
          return lastExtensionRun;
        },
      },
      {
        name: 'app_register_extension',
        title: 'Register Zero-Code Custom Extension',
        description: 'Adds a new declarative df command card into control-plane-config.json without writing UI code.',
        inputSchema: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            title: { type: 'string' },
            category: { type: 'string' },
            description: { type: 'string' },
            subcommand: { type: 'array', items: { type: 'string' } },
            acceptsTargetProject: { type: 'boolean' },
            parameters: { type: 'array', items: { type: 'object', additionalProperties: true } },
          },
          required: ['id', 'title', 'subcommand'],
        },
        visibility: ['app'],
        async handler(args, ctx) {
          const norm = normalizeCustomExtension(args);
          if (!norm) throw new Error('INVALID_EXTENSION_SPEC');

          const repoExt = await ctx.store.readRepoExtensions();
          if ((repoExt.extensions || []).some((e) => e.id === norm.id)) {
            throw new Error(`EXTENSION_ID_RESERVED:${norm.id}`);
          }

          await ctx.store.mutateControlConfig((cfg) => {
            cfg.customExtensions = (cfg.customExtensions || []).filter((e) => e.id !== norm.id);
            cfg.customExtensions.push(norm);
          });
          await ctx.store.appendOperatorAudit('register_extension', norm.id, norm.title);
          return { ok: true, extension: norm };
        },
      },
      {
        name: 'app_remove_extension',
        title: 'Remove Custom Extension',
        description: 'Removes a user-registered custom extension (built-in repo extensions remain intact).',
        inputSchema: {
          type: 'object',
          properties: {
            extensionId: { type: 'string' },
          },
          required: ['extensionId'],
        },
        visibility: ['app'],
        async handler(args, ctx) {
          const extId = String(args?.extensionId || '').trim().toLowerCase();
          await ctx.store.mutateControlConfig((cfg) => {
            const before = (cfg.customExtensions || []).length;
            cfg.customExtensions = (cfg.customExtensions || []).filter((e) => e.id !== extId);
            if (cfg.customExtensions.length === before) {
              throw new Error(`CUSTOM_EXTENSION_NOT_FOUND:${extId}`);
            }
          });
          await ctx.store.appendOperatorAudit('remove_extension', extId, 'Removed custom extension');
          return { ok: true, extensionId: extId };
        },
      },
      {
        name: 'app_rebuild_panel',
        title: 'Hot-Rebuild Control Center UI Bundle',
        description: 'Re-bundles dist/app.html inside the deployed plugin folder so UI/extension updates take effect immediately on reload.',
        inputSchema: {
          type: 'object',
          properties: {},
        },
        visibility: ['app'],
        async handler(_args, ctx) {
          const esbuildDir = path.join(ctx.roots.pluginRoot, 'node_modules', 'esbuild');
          if (!fsSync.existsSync(esbuildDir)) {
            throw new Error('REBUILD_PANEL_ESBUILD_PRUNED: Re-run scripts/install-control-center.ps1 without -SkipNpmInstall to rebuild dist/app.html');
          }
          const buildScript = path.join(ctx.roots.pluginRoot, 'scripts', 'build-ui.mjs');
          const { stdout } = await execFileAsync(process.execPath, [buildScript], {
            cwd: ctx.roots.pluginRoot,
            timeout: 15000,
            windowsHide: true,
          });
          await ctx.store.appendOperatorAudit('rebuild_panel', 'ui_bundle', String(stdout || '').trim());
          return { ok: true, message: String(stdout || 'Rebuilt dist/app.html').trim() };
        },
      },
    ],

    async getSummary(ctx) {
      const extensions = await listAllExtensions(ctx);
      const targets = typeof ctx.getWorkspaceTargets === 'function'
        ? await ctx.getWorkspaceTargets()
        : await discoverWorkspaceTargets(ctx.roots);
      return {
        descriptor: {
          id: 'extensions-system',
          group: 'system',
          title: 'Студия Расширений',
          shortTitle: 'Расширения',
          icon: '✦',
          order: 100,
          status: 'active',
          badge: `${extensions.length}`,
        },
        alerts: [],
        data: {
          extensions,
          targets,
          lastExtensionRun,
          architecture: {
            pluginVersion: '1.0.0',
            registeredModulesCount: ctx.registry.modules.length,
            registeredToolsCount: ctx.registry.listTools().length + 3,
            rootsStatus: {
              hub: Boolean(ctx.roots.hubRoot),
              v2: Boolean(ctx.roots.v2Root),
              kb: Boolean(ctx.roots.kbRoot),
              devFolder: Boolean(ctx.roots.devFolderRoot),
            },
          },
        },
      };
    },
  };
}
