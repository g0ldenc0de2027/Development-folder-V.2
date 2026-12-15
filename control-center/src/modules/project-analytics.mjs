import path from 'node:path';
import { computeProjectLifecycleModel, normalizeProjectPlan, normalizeStoredProjectPlan } from '../core/project-lifecycle.mjs';
import { readJsonSafe, writeJsonAtomic } from '../core/config-store.mjs';
import { discoverWorkspaceTargets } from '../core/df-runner.mjs';

async function scanProjectTasks(projDir) {
  const counts = {
    total: 0,
    completed: 0,
    remaining: 0,
    inWork: 0,
    reviewAcceptance: 0,
    unknown: 0,
    blockers: 0,
    actionsRequired: 0,
    other: 0,
  };
  const compactTasks = [];
  const tasksDir = path.join(projDir, 'tasks');
  let entries = [];
  try {
    const fs = await import('node:fs/promises');
    entries = await fs.readdir(tasksDir, { withFileTypes: true });
    for (const ent of entries) {
      if (!ent.isFile() || !/^T-\d+.*\.md$/i.test(ent.name)) continue;
      const mId = /^(T-\d+)/i.exec(ent.name);
      const tid = mId ? mId[1].toUpperCase() : ent.name;
      const raw = await fs.readFile(path.join(tasksDir, ent.name), 'utf8').catch(() => '');
      const h1 = /^#\s+(.+)$/m.exec(raw);
      const st = /^(?:##\s*Статус\s*[\r\n]+|\*{0,2}Статус\s*:\*{0,2}\s*(?:\*\*|`)?)([a-z0-9_-]+)/im.exec(raw);
      const status = String(st ? st[1] : 'queued').trim();
      const sLow = status.toLowerCase();
      counts.total += 1;
      if (['done', 'merged', 'completed', 'завершено'].includes(sLow)) {
        counts.completed += 1;
      } else if (['in_progress', 'в работе', 'working'].includes(sLow)) {
        counts.inWork += 1;
        counts.remaining += 1;
      } else if (['review', 'acceptance', 'ревью', 'приёмка', 'ready_for_review'].includes(sLow)) {
        counts.reviewAcceptance += 1;
        counts.remaining += 1;
      } else if (['blocked', 'блокер'].includes(sLow)) {
        counts.blockers += 1;
        counts.remaining += 1;
      } else if (['queued', 'pending', 'open', 'todo', 'not_run', 'в очереди'].includes(sLow)) {
        counts.remaining += 1;
      } else {
        counts.other += 1;
      }
      if (compactTasks.length < 150) {
        compactTasks.push({
          id: tid,
          title: h1 ? h1[1].trim() : tid,
          status,
          hash: '',
          priority: '',
          blocker: sLow === 'blocked',
          actionRequired: false,
          actionReason: '',
          actionText: '',
          assignmentsCount: 0,
          unreadableCount: 0,
        });
      }
    }
  } catch {}
  return { counts, compactTasks };
}

function selectStoredEstimate(disk, cached) {
  if (!disk) return cached;
  // A verified edit supersedes snapshots held in other windows.
  if (!cached || disk.source === 'control-center' || cached.source === 'df-new-baseline') return disk;
  if (disk.source !== 'df-new-baseline') return cached;
  // Before this fix, the cache only held the editable projection (50,000 h).
  // A genuinely different local estimate must not be replaced by the original.
  const projection = normalizeProjectPlan(disk);
  return Object.entries(projection).every(([key, value]) => cached[key] === value) ? disk : cached;
}

function selectStoredPlan(disk, cached) {
  const plan = selectStoredEstimate(disk, cached);
  if (!disk?.pessimisticEndDate || !plan || plan === disk) return plan;
  // The editable cache omits the saved buffer. A changed schedule must
  // be recalculated, not paired with a date from another plan.
  const input = normalizeProjectPlan(plan);
  const fields = ['startDate', 'plannedHours', 'hoursPerDay', 'workDaysPerWeek', 'riskBufferPct'];
  return input && fields.every(key => input[key] === disk[key])
    ? { ...plan, pessimisticEndDate: disk.pessimisticEndDate }
    : plan;
}

async function discoverLocalWorkspaceProjects(roots) {
  if (!roots?.devFolderRoot) return [];
  const targets = await discoverWorkspaceTargets(roots).catch(() => []);
  const projTargets = targets.filter((t) => t.kind === 'project');
  const results = [];
  for (const t of projTargets) {
    const etalon = await readJsonSafe(path.join(t.path, '.etalon.json'), null);
    const rawPlan = await readJsonSafe(path.join(t.path, 'plan', 'project-plan.json'), null);
    const diskPlan = normalizeStoredProjectPlan(rawPlan);
    // Keep the recorded buffer with its own plan, never on the Viewer forecast.
    if (diskPlan) diskPlan.pessimisticEndDate = rawPlan.pessimisticEndDate || null;
    const { counts, compactTasks } = await scanProjectTasks(t.path);
    const pct = counts.total > 0 ? Math.round((counts.completed / counts.total) * 1000) / 10 : 0;
    const rubPerUsd = Number(rawPlan?.rubPerUsdBaseline) > 0 ? Number(rawPlan.rubPerUsdBaseline) : 85;
    results.push({
      id: t.name,
      name: etalon?.name || t.name,
      projectPath: t.path,
      diskPlan,
      synthesizedProject: {
        id: t.name,
        name: etalon?.name || t.name,
        origin: 'workspace_auto',
        tier: etalon?.tier || t.tier || '',
        riskProfile: etalon?.riskProfile || t.riskProfile || '',
        profiles: Array.isArray(etalon?.profiles) ? etalon.profiles : (t.profiles || []),
        stale: false,
        historyConfigured: false,
        snapshotAt: null,
        sources: [{ label: t.name, error: null, updated: null }],
        queue: null,
        evidence: null,
        journal: null,
        frame: null,
        weightedProgress: {
          state: counts.total > 0 ? 'tasks' : 'planned',
          percent: pct,
          acceptedWeight: counts.completed,
          totalWeight: counts.total,
          remainingWeight: Math.max(0, counts.total - counts.completed),
          acceptedCount: counts.completed,
          totalItems: counts.total,
          scopeVersion: null,
          asOf: diskPlan?.startDate || null,
          localDate: null,
        },
        dateForecast: {
          state: diskPlan ? 'planned' : 'unset',
          expectedDate: diskPlan?.targetEndDate || null,
          medianDate: diskPlan?.targetEndDate || null,
          optimisticDate: null,
          pessimisticDate: null,
          completedAt: null,
          remainingWorkDays: rawPlan?.baseWorkDays ?? null,
        },
        cost: {
          state: diskPlan ? 'planned' : 'unset',
          asOf: diskPlan?.startDate || null,
          scopeVersion: null,
          values: rawPlan ? {
            planHours: diskPlan?.plannedHours ?? null,
            rateRub: diskPlan?.rateRub ?? null,
            planTotalRub: rawPlan?.initialTotalRub ?? null,
          } : null,
          exchange: {
            plan: {
              rubPerUsd,
              source: 'baseline',
              effectiveDate: diskPlan?.startDate || '',
              state: 'manual',
            },
          },
        },
        timeline: {
          startDate: diskPlan?.startDate || null,
          timeZone: 'UTC',
          today: null,
          stages: [],
        },
        taskCounts: counts,
        tasks: compactTasks,
        unlinkedAssignmentsCount: 0,
      },
    });
  }
  return results;
}

export function createProjectAnalyticsModule() {
  return {
    id: 'project-analytics',
    tools: [
      {
        name: 'app_project_analytics_query',
        title: 'Query Embedded Project Progress, Forecast, Cost & Velocity Analytics',
        description: 'Reads or refreshes project timelines, PERT completion forecast, RUB/USD cost, SDD health, and Worklog & Velocity metrics via ProjectViewerBridge.',
        inputSchema: {
          type: 'object',
          properties: {
            action: {
              type: 'string',
              enum: ['sync', 'refresh', 'velocity', 'period', 'sdd', 'card'],
            },
            projectId: { type: 'string', maxLength: 64 },
            window: { type: 'string', enum: ['1h', '3h', '12h', '24h', '48h', '3d', '7d', '30d', 'all'] },
            days: { type: 'integer', minimum: 1, maximum: 30 },
            taskId: { type: 'string', maxLength: 32 },
            version: { type: 'string', maxLength: 128 },
            autoStart: { type: 'boolean' },
            port: { type: 'integer', minimum: 1024, maximum: 65535 },
          },
          required: ['action'],
        },
        visibility: ['app'],
        async handler(args, ctx) {
          const pv = ctx?.projectViewer;
          if (!pv) throw new Error('PROJECT_VIEWER_BRIDGE_UNAVAILABLE');

          const action = String(args?.action || 'sync');
          const port = Number(args?.port) || 8765;

          if (!pv.isConfigured()) {
            return {
              ok: true,
              configured: false,
              projectViewer: await pv.getStatus({ fetchLive: false }),
            };
          }

          if (action === 'refresh') {
            const st = await pv.refreshSnapshot();
            const firstId = args?.projectId || st.lastFullProjects?.[0]?.id || '';
            if (firstId && st.running) {
              const reqWin = args?.window || '24h';
              const calls = [
                pv.fetchPeriod(firstId, Number(args?.days) || 7),
                pv.fetchProjectSdd(firstId),
                pv.fetchVelocity(firstId, reqWin),
              ];
              if (reqWin !== 'all') calls.push(pv.fetchVelocity(firstId, 'all'));
              await Promise.allSettled(calls);
            }
            return { ok: true, action, projectViewer: await pv.getStatus({ fetchLive: false }) };
          }

          if (args?.autoStart || action === 'sync') {
            await pv.ensureRunning({ port });
          } else {
            await pv.hydrateSavedState();
          }

          const st = await pv.getStatus({ fetchLive: false });
          const viewerList = Array.isArray(st.lastFullProjects) ? st.lastFullProjects : [];
          const reqProjectId = String(args?.projectId || '').trim();
          const targetId = reqProjectId || viewerList[0]?.id || '';
          const isViewerProject = Boolean(targetId) && viewerList.some((p) => p.id === targetId);

          if (reqProjectId && !isViewerProject) {
            if (['sync', 'refresh', 'velocity', 'period', 'sdd'].includes(action)) {
              return { ok: true, action, projectId: targetId, workspaceAuto: true, projectViewer: st };
            }
          }

          if (action === 'sync') {
            if (targetId && st.running && isViewerProject) {
              const reqWin = args?.window || '24h';
              const calls = [
                pv.fetchPeriod(targetId, Number(args?.days) || 7),
                pv.fetchProjectSdd(targetId),
                pv.fetchVelocity(targetId, reqWin),
              ];
              if (reqWin !== 'all') calls.push(pv.fetchVelocity(targetId, 'all'));
              await Promise.allSettled(calls);
            }
            return { ok: true, action, projectViewer: await pv.getStatus({ fetchLive: false }) };
          }

          if (action === 'velocity') {
            const velocity = targetId && st.running && isViewerProject
              ? await pv.fetchVelocity(targetId, args?.window || '24h')
              : null;
            return { ok: true, action, projectId: targetId, window: args?.window || '24h', velocity };
          }

          if (action === 'period') {
            const days = Number(args?.days) || 7;
            const period = targetId && st.running && isViewerProject ? await pv.fetchPeriod(targetId, days) : null;
            return { ok: true, action, projectId: targetId, days, period };
          }

          if (action === 'sdd') {
            const sdd = targetId && st.running && isViewerProject ? await pv.fetchProjectSdd(targetId) : null;
            return { ok: true, action, projectId: targetId, sdd };
          }

          if (action === 'card') {
            if (!targetId || !args?.taskId || !args?.version) {
              throw new Error('PROJECT_CARD_PARAMS_REQUIRED');
            }
            const card = await pv.fetchCard(targetId, args.taskId, args.version);
            return { ok: true, action, projectId: targetId, taskId: args.taskId, card };
          }

          throw new Error(`UNSUPPORTED_ANALYTICS_ACTION:${action}`);
        },
      },
      {
        name: 'app_save_project_plan',
        title: 'Save Project Schedule & Cost Baseline Plan',
        description: 'Saves start date, target completion, planned hours, hourly rate, AI budget, and risk buffer for a project to calculate Day-1 schedule and price.',
        inputSchema: {
          type: 'object',
          properties: {
            projectId: { type: 'string', minLength: 1, maxLength: 64 },
            startDate: { type: 'string', maxLength: 10 },
            targetEndDate: { type: 'string', maxLength: 10 },
            plannedTasks: { type: 'integer', minimum: 1, maximum: 10000 },
            plannedHours: { type: 'number', minimum: 1, maximum: 50000 },
            hoursPerDay: { type: 'number', minimum: 1, maximum: 16 },
            workDaysPerWeek: { type: 'integer', minimum: 5, maximum: 7 },
            rateRub: { type: 'number', minimum: 0, maximum: 1000000 },
            plannedAiUsd: { type: 'number', minimum: 0, maximum: 1000000 },
            riskBufferPct: { type: 'number', minimum: 0, maximum: 100 },
          },
          required: ['projectId'],
        },
        visibility: ['app'],
        async handler(args, ctx) {
          const { store, roots } = ctx;
          const pid = String(args?.projectId || '').trim();
          const plan = normalizeProjectPlan(args);
          if (!pid || !plan) throw new Error('INVALID_PROJECT_PLAN');
          const targets = await discoverWorkspaceTargets(roots);
          const projects = targets.filter(t => t.kind === 'project');
          const hit = projects.find(t => t.name === pid);
          if (ctx.projectViewer) {
            // A Viewer label can indicate a conflict, never a destination for writes.
            // Even a matching folder name is ambiguous when the source differs.
            const status = await ctx.projectViewer.getStatus({ fetchLive: false });
            const conflict = status?.lastFullProjects?.some(row => row.id === pid
              && row.sources?.some(({ label }) => label && label !== pid
                && (hit || projects.some(t => t.name === label))));
            if (conflict) throw new Error('План не сохранён: откройте исходный проект, а не его представление в Viewer.');
          }
          const computed = computeProjectLifecycleModel({ id: pid, name: pid }, { savedPlan: plan });
          if (!computed.schedule.forecastEndDate || !computed.schedule.pessimisticEndDate) {
            throw new Error('PLAN_DATE_OUT_OF_RANGE');
          }
          await store.mutateControlConfig((cfg) => {
            cfg.projectPlans = { ...(cfg.projectPlans || {}), [pid]: plan };
          });

          let syncedDiskPath = '';
          if (hit?.path) {
            const diskFile = path.join(hit.path, 'plan', 'project-plan.json');
            const existing = await readJsonSafe(diskFile, {});
            // Retain the original over-limit estimate only on edits of that
            // verified plan. Older ordinary C3 records keep their prior policy.
            const prior = normalizeStoredProjectPlan(existing);
            const factoryEstimate = prior?.source === 'df-new-baseline'
              ? { plannedTasks: prior.plannedTasks, plannedHours: prior.plannedHours }
              : prior?.factoryEstimate;
            const { factoryEstimate: _unchecked, ...preserved } = existing && typeof existing === 'object' ? existing : {};
            const nextDisk = {
              ...preserved,
              schemaVersion: 1,
              name: existing?.name || pid,
              ...plan,
              ...(factoryEstimate ? { factoryEstimate } : {}),
              targetEndDate: plan.targetEndDate || computed?.schedule?.plannedEndDate || '',
              pessimisticEndDate: computed?.schedule?.pessimisticEndDate || '',
              baseWorkDays: computed?.schedule?.baseWorkDays ?? 0,
              bufferedWorkDays: computed?.schedule?.bufferedWorkDays ?? 0,
              initialLaborRub: computed?.cost?.initialLaborRub ?? 0,
              initialAiRub: computed?.cost?.initialAiRub ?? 0,
              riskReserveRub: computed?.cost?.riskReserveRub ?? 0,
              initialTotalRub: computed?.cost?.initialTotalRub ?? 0,
              initialTotalUsd: computed?.cost?.initialTotalUsd ?? 0,
              rubPerUsdBaseline: computed?.cost?.rubPerUsd ?? 85,
              updatedAtUtc: new Date().toISOString(),
              source: 'control-center',
            };
            await writeJsonAtomic(diskFile, nextDisk);
            syncedDiskPath = 'plan/project-plan.json';
          }

          await store.appendOperatorAudit('save_project_plan', pid, `start=${plan.startDate}, hours=${plan.plannedHours}, rate=${plan.rateRub}`);
          return { ok: true, projectId: pid, plan, syncedDiskPath };
        },
      },
    ],

    async getSummary(ctx) {
      const pv = ctx?.projectViewer;
      const sharedStatus = typeof ctx.getProjectViewerStatus === 'function'
        ? await ctx.getProjectViewerStatus()
        : (pv ? await pv.getStatus({ fetchLive: false }) : null);
      const status = sharedStatus || {
        configured: false,
        running: false,
        externalPids: [],
        url: '',
        port: 8765,
        lastSummary: null,
        lastFullProjects: null,
        lastStudio: null,
        lastVelocityByKey: {},
        lastPeriodByKey: {},
        lastSddByProject: {},
        lastError: '',
      };

      const viewerProjects = Array.isArray(status.lastFullProjects) ? status.lastFullProjects : [];
      const localProjects = await discoverLocalWorkspaceProjects(ctx.roots);
      const diskPlanById = {};
      for (const lp of localProjects) {
        if (lp.diskPlan) diskPlanById[lp.id] = lp.diskPlan;
      }
      const fullProjects = [...viewerProjects];
      for (const lp of localProjects) {
        const alreadyPresent = viewerProjects.some((vp) =>
          vp.id === lp.id
          || (Array.isArray(vp.sources) && vp.sources.some((s) => s.label === lp.id))
        );
        if (!alreadyPresent) {
          fullProjects.push(lp.synthesizedProject);
        }
      }

      const firstProj = fullProjects[0] || null;
      const projectPlans = { ...diskPlanById, ...(ctx?.controlConfig?.projectPlans || {}) };
      for (const [id, disk] of Object.entries(diskPlanById)) {
        projectPlans[id] = selectStoredPlan(disk, projectPlans[id]);
      }
      const lifecycleByProject = {};
      for (const proj of fullProjects) {
        const velAll = status.lastVelocityByKey?.[`${proj.id}:all`]
          || Object.entries(status.lastVelocityByKey || {}).find(([k]) => k.startsWith(`${proj.id}:`))?.[1]
          || null;
        const periodMatch = Object.entries(status.lastPeriodByKey || {}).find(([k]) => k.startsWith(`${proj.id}:`))?.[1] || null;
        const matchedSourceId = proj.sources?.[0]?.label || '';
        const cached = projectPlans[proj.id] || (matchedSourceId ? projectPlans[matchedSourceId] : null);
        const disk = diskPlanById[proj.id] || diskPlanById[matchedSourceId];
        const resolvedSavedPlan = selectStoredPlan(disk, cached) || null;
        if (resolvedSavedPlan && disk?.source) projectPlans[proj.id] = resolvedSavedPlan;
        lifecycleByProject[proj.id] = computeProjectLifecycleModel(proj, {
          savedPlan: resolvedSavedPlan,
          velocityAll: velAll,
          periodData: periodMatch,
        });
      }

      let progressBadge = fullProjects.length > 0 ? '0%' : (status.configured ? (status.running ? 'Ready' : 'Sync') : 'Нет реестра');
      if (firstProj?.weightedProgress?.percent !== null && firstProj?.weightedProgress?.percent !== undefined) {
        progressBadge = `${firstProj.weightedProgress.percent}%`;
      } else if (firstProj?.taskCounts?.total > 0) {
        progressBadge = `${firstProj.taskCounts.completed}/${firstProj.taskCounts.total}`;
      }

      let costBadge = '₽ / $';
      const firstForecastRub = Number(
        firstProj?.cost?.values?.forecastTotalRub
        ?? (firstProj ? lifecycleByProject[firstProj.id]?.cost?.forecastTotalRub : NaN),
      );
      if (Number.isFinite(firstForecastRub) && firstForecastRub > 0) {
        costBadge = firstForecastRub >= 1000 ? `${Math.round(firstForecastRub / 1000)}k ₽` : `${Math.round(firstForecastRub)} ₽`;
      }

      let velocityBadge = 'Worklog';
      const velEntries = Object.values(status.lastVelocityByKey || {});
      const latestVel = velEntries[velEntries.length - 1] || null;
      if (latestVel?.kpi && Number.isFinite(Number(latestVel.kpi.prsPerActiveHour))) {
        velocityBadge = `${Number(latestVel.kpi.prsPerActiveHour).toFixed(1)} PR/ч`;
      }

      return {
        descriptors: [
          {
            id: 'project-progress',
            group: 'projects',
            title: 'Ход разработки и Сроки',
            shortTitle: 'Ход и Сроки',
            icon: '📈',
            order: 12,
            status: 'active',
            badge: progressBadge,
          },
          {
            id: 'project-cost',
            group: 'projects',
            title: 'Стоимость и Бюджет (₽ / $)',
            shortTitle: 'Стоимость ₽/$',
            icon: '💳',
            order: 14,
            status: 'active',
            badge: costBadge,
          },
          {
            id: 'project-velocity',
            group: 'projects',
            title: 'Темп и Velocity (Worklog)',
            shortTitle: 'Темп & Velocity',
            icon: '⚡',
            order: 16,
            status: 'active',
            badge: velocityBadge,
          },
        ],
        alerts: [],
        data: {
          configured: Boolean(status.configured),
          running: Boolean(status.running),
          url: status.url || '',
          port: status.port || 8765,
          lastError: status.lastError || '',
          projects: fullProjects,
          projectPlans,
          lifecycleByProject,
          studio: status.lastStudio || null,
          velocityByKey: status.lastVelocityByKey || {},
          periodByKey: status.lastPeriodByKey || {},
          sddByProject: status.lastSddByProject || {},
        },
      };
    },
  };
}
