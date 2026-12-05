import path from 'node:path';
import { readJsonSafe } from '../core/config-store.mjs';
import { discoverWorkspaceTargets, resolveTargetPathById, runDfCli } from '../core/df-runner.mjs';
import { resolveScopedPath } from '../core/redaction.mjs';

export function createProjectsFactoryModule() {
  let lastResult = null;

  return {
    id: 'projects-factory',
    tools: [
      {
        name: 'app_factory_action',
        title: 'Project Factory & AGENTS.md Sync Actions',
        description: 'Executes df new (DryRun preview or create inside Projects/) or df agents sync.',
        inputSchema: {
          type: 'object',
          properties: {
            action: { type: 'string', enum: ['scaffold_preview', 'scaffold_create', 'agents_sync_preview', 'agents_sync_apply'] },
            name: { type: 'string' },
            profiles: { type: 'array', items: { type: 'string' } },
            tier: { type: 'string', enum: ['C1', 'C2', 'C3'] },
            riskProfile: { type: 'string', enum: ['Lite', 'Full'] },
            ndaLevel: { type: 'string' },
            clientContour: { type: 'boolean' },
            targetId: { type: 'string' },
          },
          required: ['action'],
        },
        visibility: ['app'],
        async handler(args, ctx) {
          const { roots, store } = ctx;
          const action = String(args?.action || '');

          if (action === 'scaffold_preview' || action === 'scaffold_create') {
            const name = String(args?.name || '').trim();
            if (!/^[a-z0-9][a-z0-9_-]{1,48}$/i.test(name)) {
              throw new Error('INVALID_PROJECT_NAME: use 2-49 alphanumeric, dash, or underscore characters');
            }
            const profiles = Array.isArray(args?.profiles)
              ? args.profiles.map((p) => String(p).trim()).filter((p) => /^[a-z0-9-]+$/.test(p))
              : [];
            if (profiles.length === 0) {
              throw new Error('SELECT_AT_LEAST_ONE_PROFILE');
            }
            if (!roots.devFolderRoot) throw new Error('DEV_FOLDER_ROOT_NOT_CONFIGURED');

            const projectsRoot = path.join(roots.devFolderRoot, 'Projects');
            const destPath = resolveScopedPath(projectsRoot, name);
            const cliArgs = [
              'new',
              '-Name', name,
              '-Destination', destPath,
              '-Profiles', profiles.join(','),
              '-Tier', String(args?.tier || 'C2'),
              '-RiskProfile', String(args?.riskProfile || 'Lite'),
              '-NdaLevel', String(args?.ndaLevel || 'private-cloud-ai-ok'),
              '-Json',
            ];
            if (args?.clientContour) cliArgs.push('-ClientContour');
            if (action === 'scaffold_preview') cliArgs.push('-DryRun');

            const res = await runDfCli(roots, cliArgs, { timeoutMs: 25000 });
            lastResult = { action, timestampUtc: new Date().toISOString(), ...res };
            await store.appendOperatorAudit(action, name, `profiles=${profiles.join(',')}, ok=${res.ok}`);
            return lastResult;
          }

          if (action === 'agents_sync_preview' || action === 'agents_sync_apply') {
            const targets = await discoverWorkspaceTargets(roots);
            const targetRoot = resolveTargetPathById(targets, args?.targetId, roots.v2Root);
            const cliArgs = ['agents', 'sync', '-ProjectRoot', targetRoot, '-Json'];
            if (action === 'agents_sync_preview') cliArgs.push('-DryRun');
            const res = await runDfCli(roots, cliArgs, { timeoutMs: 15000 });
            lastResult = { action, timestampUtc: new Date().toISOString(), ...res };
            await store.appendOperatorAudit(action, String(args?.targetId || 'v2:main'), `ok=${res.ok}`);
            return lastResult;
          }

          throw new Error(`UNSUPPORTED_FACTORY_ACTION:${action}`);
        },
      },
    ],

    async getSummary(ctx) {
      const { roots } = ctx;
      const catalog = roots.v2Root
        ? await readJsonSafe(path.join(roots.v2Root, 'config', 'project-profiles.json'), { profiles: [], tiers: {}, ndaLevels: [] })
        : { profiles: [], tiers: {}, ndaLevels: [] };
      const targets = await discoverWorkspaceTargets(roots);
      const projects = targets.filter((t) => t.kind === 'project');
      const worktrees = targets.filter((t) => t.kind === 'v2_worktree' || t.kind === 'v2_main');

      return {
        descriptor: {
          id: 'projects-factory',
          group: 'engineering',
          title: 'Проекты и Фабрика',
          shortTitle: 'Фабрика',
          icon: '⬡',
          order: 60,
          status: 'active',
          badge: `${projects.length} пр.`,
        },
        alerts: [],
        data: {
          profiles: Array.isArray(catalog?.profiles) ? catalog.profiles : [],
          tiers: catalog?.tiers || {},
          ndaLevels: Array.isArray(catalog?.ndaLevels) ? catalog.ndaLevels : ['public', 'private-cloud-ai-ok', 'strict-local-only'],
          projects,
          worktrees,
          targets,
          lastResult,
        },
      };
    },
  };
}
