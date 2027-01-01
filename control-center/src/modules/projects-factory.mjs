import path from 'node:path';
import { readJsonSafe } from '../core/config-store.mjs';
import { normalizeStoredProjectPlan } from '../core/project-lifecycle.mjs';
import { discoverWorkspaceTargets, resolveTargetPathById, runDfCli } from '../core/df-runner.mjs';
import { resolveScopedPath } from '../core/redaction.mjs';
import { applyGitOriginRemote, detectGitOriginRepo, normalizeGithubRepo } from './workspace-picker.mjs';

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
            action: { type: 'string', enum: ['list_profiles', 'scaffold_preview', 'scaffold_create', 'agents_sync_preview', 'agents_sync_apply'] },
            name: { type: 'string' },
            profiles: { type: 'array', items: { type: 'string' } },
            tier: { type: 'string', enum: ['C1', 'C2', 'C3'] },
            riskProfile: { type: 'string', enum: ['Lite', 'Full'] },
            ndaLevel: { type: 'string' },
            clientContour: { type: 'boolean' },
            startDate: { type: 'string' },
            plannedTasks: { type: 'integer', minimum: 1, maximum: 10000 },
            plannedHours: { type: 'number', minimum: 1, maximum: 50000 },
            hoursPerDay: { type: 'number', minimum: 1, maximum: 16 },
            workDaysPerWeek: { type: 'integer', minimum: 5, maximum: 7 },
            rateRub: { type: 'number', minimum: 0, maximum: 1000000 },
            plannedAiUsd: { type: 'number', minimum: 0, maximum: 1000000 },
            riskBufferPct: { type: 'number', minimum: 0, maximum: 100 },
            githubRepo: { type: 'string', maxLength: 200 },
            targetId: { type: 'string' },
          },
          required: ['action'],
        },
        visibility: ['app'],
        async handler(args, ctx) {
          const { roots, store } = ctx;
          const action = String(args?.action || '');

          if (action === 'list_profiles') {
            const catalog = roots.v2Root
              ? await readJsonSafe(path.join(roots.v2Root, 'config', 'project-profiles.json'), { profiles: [], tiers: {}, ndaLevels: [] })
              : { profiles: [], tiers: {}, ndaLevels: [] };
            return {
              ok: true,
              action: 'list_profiles',
              profiles: Array.isArray(catalog?.profiles) ? catalog.profiles : [],
              tiers: catalog?.tiers || {},
              ndaLevels: Array.isArray(catalog?.ndaLevels) ? catalog.ndaLevels : ['public', 'private-cloud-ai-ok', 'strict-local-only'],
            };
          }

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
            const targetPath = resolveScopedPath(projectsRoot, name);
            const normRepo = normalizeGithubRepo(args?.githubRepo || '');
            if (!normRepo.ok) throw new Error('INVALID_GITHUB_REPO');
            const repoEntry = normRepo.empty ? null : { slug: normRepo.slug, url: normRepo.url, webUrl: normRepo.webUrl };
            const cliArgs = [
              'new',
              '-Name', name,
              '-Destination', projectsRoot,
              '-Profiles', profiles.join(','),
              '-Tier', String(args?.tier || 'C2'),
              '-RiskProfile', String(args?.riskProfile || 'Lite'),
              '-NdaLevel', String(args?.ndaLevel || 'private-cloud-ai-ok'),
              '-Json',
            ];
            if (args?.clientContour) cliArgs.push('-ClientContour');
            if (args?.startDate) cliArgs.push('-StartDate', String(args.startDate));
            if (Number.isFinite(Number(args?.plannedTasks)) && Number(args?.plannedTasks) > 0) cliArgs.push('-PlannedTasks', String(Math.round(Number(args.plannedTasks))));
            if (Number.isFinite(Number(args?.plannedHours)) && Number(args?.plannedHours) > 0) cliArgs.push('-PlannedHours', String(Number(args.plannedHours)));
            if (Number.isFinite(Number(args?.hoursPerDay)) && Number(args?.hoursPerDay) >= 1) cliArgs.push('-HoursPerDay', String(Number(args.hoursPerDay)));
            if (Number.isFinite(Number(args?.workDaysPerWeek)) && [5, 6, 7].includes(Number(args.workDaysPerWeek))) cliArgs.push('-WorkDaysPerWeek', String(Number(args.workDaysPerWeek)));
            if (args?.rateRub !== undefined && args?.rateRub !== null && args?.rateRub !== '' && Number.isFinite(Number(args.rateRub))) cliArgs.push('-RateRub', String(Number(args.rateRub)));
            if (args?.plannedAiUsd !== undefined && args?.plannedAiUsd !== null && args?.plannedAiUsd !== '' && Number.isFinite(Number(args.plannedAiUsd))) cliArgs.push('-PlannedAiUsd', String(Number(args.plannedAiUsd)));
            if (args?.riskBufferPct !== undefined && args?.riskBufferPct !== null && args?.riskBufferPct !== '' && Number.isFinite(Number(args.riskBufferPct))) cliArgs.push('-RiskBufferPct', String(Number(args.riskBufferPct)));
            if (action === 'scaffold_preview') cliArgs.push('-DryRun');

            const res = await runDfCli(roots, cliArgs, { timeoutMs: 25000 });
            let gitRemote = null;
            if (action === 'scaffold_create' && res.ok) {
              if (repoEntry) {
                gitRemote = await applyGitOriginRemote(targetPath, repoEntry.url, { initGit: true });
              }
              await store.mutateControlConfig((cfg) => {
                if (res.data?.projectPlan) {
                  const normPlan = normalizeStoredProjectPlan(res.data.projectPlan);
                  if (normPlan) cfg.projectPlans = { ...(cfg.projectPlans || {}), [name]: normPlan };
                }
                if (repoEntry) {
                  cfg.projectRepos = {
                    ...(cfg.projectRepos || {}),
                    [targetPath.toLowerCase()]: { ...repoEntry, updatedAtUtc: new Date().toISOString() },
                  };
                }
              });
            }
            lastResult = { action, timestampUtc: new Date().toISOString(), ...res, ...(repoEntry ? { githubRepo: repoEntry } : {}), ...(gitRemote ? { gitRemote } : {}) };
            await store.appendOperatorAudit(action, name, `profiles=${profiles.join(',')}, ok=${res.ok}`);
            return lastResult;
          }

          if (action === 'agents_sync_preview' || action === 'agents_sync_apply') {
            const targets = typeof ctx.getWorkspaceTargets === 'function'
        ? await ctx.getWorkspaceTargets()
        : await discoverWorkspaceTargets(roots);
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
      const targets = typeof ctx.getWorkspaceTargets === 'function'
        ? await ctx.getWorkspaceTargets()
        : await discoverWorkspaceTargets(roots);
      const savedRepos = ctx.controlConfig?.projectRepos && typeof ctx.controlConfig.projectRepos === 'object' ? ctx.controlConfig.projectRepos : {};
      const projects = targets.filter((t) => t.kind === 'project').map((p) => {
        const key = String(p.path || '').trim().toLowerCase();
        const githubRepo = (key && savedRepos[key]?.slug)
          ? { slug: savedRepos[key].slug, url: savedRepos[key].url || '', webUrl: savedRepos[key].webUrl || '' }
          : (p.path ? detectGitOriginRepo(p.path) : null);
        return { ...p, githubRepo };
      });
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
