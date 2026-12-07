import { computeProjectLifecycleModel, normalizeProjectPlan } from '../core/project-lifecycle.mjs';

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
          const targetId = String(args?.projectId || st.lastFullProjects?.[0]?.id || '').trim();

          if (action === 'sync') {
            if (targetId && st.running) {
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
            const velocity = targetId && st.running
              ? await pv.fetchVelocity(targetId, args?.window || '24h')
              : null;
            return { ok: true, action, projectId: targetId, window: args?.window || '24h', velocity };
          }

          if (action === 'period') {
            const days = Number(args?.days) || 7;
            const period = targetId && st.running ? await pv.fetchPeriod(targetId, days) : null;
            return { ok: true, action, projectId: targetId, days, period };
          }

          if (action === 'sdd') {
            const sdd = targetId && st.running ? await pv.fetchProjectSdd(targetId) : null;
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
          const { store } = ctx;
          const pid = String(args?.projectId || '').trim();
          const plan = normalizeProjectPlan(args);
          if (!pid || !plan) throw new Error('INVALID_PROJECT_PLAN');
          const cfg = await store.readControlConfig();
          cfg.projectPlans = { ...(cfg.projectPlans || {}), [pid]: plan };
          await store.writeControlConfig(cfg);
          await store.appendOperatorAudit('save_project_plan', pid, `start=${plan.startDate}, hours=${plan.plannedHours}, rate=${plan.rateRub}`);
          return { ok: true, projectId: pid, plan };
        },
      },
    ],

    async getSummary(ctx) {
      const pv = ctx?.projectViewer;
      const status = pv
        ? await pv.getStatus({ fetchLive: false })
        : {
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

      const fullProjects = Array.isArray(status.lastFullProjects) ? status.lastFullProjects : [];
      const firstProj = fullProjects[0] || null;
      const projectPlans = ctx?.controlConfig?.projectPlans || {};
      const lifecycleByProject = {};
      for (const proj of fullProjects) {
        const velAll = status.lastVelocityByKey?.[`${proj.id}:all`]
          || Object.entries(status.lastVelocityByKey || {}).find(([k]) => k.startsWith(`${proj.id}:`))?.[1]
          || null;
        const periodMatch = Object.entries(status.lastPeriodByKey || {}).find(([k]) => k.startsWith(`${proj.id}:`))?.[1] || null;
        lifecycleByProject[proj.id] = computeProjectLifecycleModel(proj, {
          savedPlan: projectPlans[proj.id] || null,
          velocityAll: velAll,
          periodData: periodMatch,
        });
      }

      let progressBadge = status.configured ? (status.running ? 'Ready' : 'Sync') : 'Нет реестра';
      if (firstProj?.weightedProgress?.percent !== null && firstProj?.weightedProgress?.percent !== undefined) {
        progressBadge = `${firstProj.weightedProgress.percent}%`;
      } else if (firstProj?.taskCounts?.total > 0) {
        progressBadge = `${firstProj.taskCounts.completed}/${firstProj.taskCounts.total}`;
      }

      let costBadge = '₽ / $';
      const forecastRub = Number(firstProj?.cost?.values?.forecastTotalRub);
      if (Number.isFinite(forecastRub) && forecastRub > 0) {
        costBadge = forecastRub >= 1000 ? `${Math.round(forecastRub / 1000)}k ₽` : `${Math.round(forecastRub)} ₽`;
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
