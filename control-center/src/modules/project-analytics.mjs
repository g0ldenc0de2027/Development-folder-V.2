import { createHash } from 'node:crypto';
import path from 'node:path';
import { calendarDaysBetween, computeProjectLifecycleModel, normalizeProjectPlan, normalizeStoredProjectPlan } from '../core/project-lifecycle.mjs';
import { readJsonSafe, readJsonStrict, withFileLock, writeJsonAtomic } from '../core/config-store.mjs';
import { discoverWorkspaceTargets } from '../core/df-runner.mjs';
import { localViewerSourceName } from '../core/project-viewer-bridge.mjs';
import { readTaskCardStatus } from '../core/task-card-status.mjs';

async function scanProjectTasks(projDir) {
  const counts = {
    total: 0,
    completed: 0,
    remaining: 0,
    inWork: 0,
    reviewAcceptance: 0,
    unknown: 0,
    blockers: 0,
    blockedByStatus: 0,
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
      const status = readTaskCardStatus(raw) || 'queued';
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
        counts.blockedByStatus += 1;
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
  return input && fields.every((key) => input[key] === disk[key])
    ? { ...plan, pessimisticEndDate: disk.pessimisticEndDate }
    : plan;
}

// One binding for the dashboard and the save handler. Every destination is
// a discovered local project; a Viewer label may veto a guess, never grant it.
function bindPlanTargets(roots, targets, viewerProjects) {
  const projects = targets.filter((t) => t.kind === 'project');
  const byId = new Map(projects.map((t) => [t.name, t]));
  const readById = new Map(byId);
  const viewerIds = new Set();
  const writeBlocked = new Set();
  const readBlocked = new Set();
  const owners = new Map();
  const key = (name) => process.platform === 'win32' ? name.toLowerCase() : name;
  const byName = new Map();
  for (const target of projects) {
    const name = key(target.name);
    byName.set(name, byName.has(name) ? null : target);
  }
  for (const viewer of viewerProjects) {
    const { id } = viewer;
    if (viewerIds.has(id)) {
      writeBlocked.add(id);
      readBlocked.add(id);
    }
    viewerIds.add(id);
    const matches = new Set();
    const sources = Array.isArray(viewer.sources) ? viewer.sources : [];
    const direct = byId.get(id);
    for (const source of sources) {
      const name = localViewerSourceName(source, roots?.devFolderRoot);
      if (name === null) {
        if (byName.has(key(source.label))) {
          writeBlocked.add(id);
          readBlocked.add(id);
        }
        continue;
      }
      const target = name && byName.get(key(name));
      if (!target) {
        writeBlocked.add(id);
        const labelTarget = name === undefined && sources.length === 1 && source?.label
          ? byName.get(key(String(source.label)))
          : null;
        if (labelTarget && (!direct || direct === labelTarget)) {
          readById.set(id, labelTarget);
        } else {
          readBlocked.add(id);
        }
        continue;
      }
      matches.add(target);
      if (owners.has(target) && owners.get(target) !== id) {
        writeBlocked.add(id);
        writeBlocked.add(owners.get(target));
        readBlocked.add(id);
        readBlocked.add(owners.get(target));
      }
      owners.set(target, id);
    }
    if (matches.size > 1 || (direct && !matches.has(direct))) {
      writeBlocked.add(id);
      readBlocked.add(id);
    }
    if (matches.size === 1) {
      const matched = matches.values().next().value;
      byId.set(id, matched);
      readById.set(id, matched);
    }
  }
  const covered = new Set(viewerIds);
  for (const [target, id] of owners) {
    if (!writeBlocked.has(id)) covered.add(target.name);
  }
  return { byId, readById, blocked: writeBlocked, writeBlocked, readBlocked, covered };
}

// Fingerprint the exact source used by the form, not the whole profile. Never
// return a local path to the panel. An absent plan differs from a new document.
function planVersion(kind, destination, pid, value) {
  return createHash('sha256')
    .update(JSON.stringify([kind, path.resolve(destination), pid, value ?? null]))
    .digest('hex');
}

function planConflict() {
  return new Error('План или место сохранения изменились. Правки не записаны. Скопируйте их, обновите панель и откройте план заново. (PLAN_CONFLICT)');
}

async function resolvePlanTarget(ctx, pid) {
  const targets = await discoverWorkspaceTargets(ctx.roots);
  // Only use the bridge's current snapshot. Do not launch or refresh Viewer.
  const viewer = ctx.projectViewer;
  const snapshot = viewer && 'lastFullProjects' in viewer
    ? viewer.lastFullProjects
    : (await viewer?.getStatus?.({ fetchLive: false }))?.lastFullProjects;
  const bindings = bindPlanTargets(ctx.roots, targets, Array.isArray(snapshot) ? snapshot : []);
  if (bindings.writeBlocked.has(pid)) {
    throw new Error('Не удалось однозначно определить исходный проект. Откройте исходный проект или проверьте источники Viewer. План не сохранён. (PLAN_TARGET_UNCONFIRMED)');
  }
  return bindings.byId.get(pid)?.path || '';
}

// Read once per discovered project. A missing or invalid file must never turn
// a stale profile mirror into a saved local plan.
async function readWorkspacePlan(file) {
  const missing = Symbol('missing');
  let rawPlan;
  try {
    rawPlan = await readJsonStrict(file, missing);
  } catch (err) {
    return { issue: err.message?.startsWith('CONFIG_CORRUPT:') ? 'invalid' : 'unreadable' };
  }
  if (rawPlan === missing) return { issue: 'missing' };
  const clampedPlan = normalizeProjectPlan(rawPlan);
  const diskPlan = normalizeStoredProjectPlan(rawPlan);
  if (!diskPlan || !clampedPlan || Array.isArray(rawPlan) || !Number.isFinite(rawPlan.plannedHours)) return { issue: 'invalid' };
  // Normalisation supplies defaults for omitted fields, but must not silently
  // clamp bad input, accept an impossible date or invent a currency rate.
  // Keep T-306 over-50,000h C3 baselines validated by normalizeStoredProjectPlan.
  for (const [key, value] of Object.entries(clampedPlan)) {
    if (key === 'plannedHours' && diskPlan.plannedHours > 50000) continue;
    if (Object.hasOwn(rawPlan, key) && rawPlan[key] !== value) return { issue: 'invalid' };
  }
  for (const date of [diskPlan.startDate, diskPlan.targetEndDate, rawPlan.pessimisticEndDate]) {
    if (date && calendarDaysBetween(date, date) === null) return { issue: 'invalid' };
  }
  if (rawPlan.pessimisticEndDate && diskPlan) {
    diskPlan.pessimisticEndDate = rawPlan.pessimisticEndDate;
  }
  if (typeof rawPlan.source === 'string' && rawPlan.source && diskPlan && !diskPlan.source) {
    diskPlan.source = rawPlan.source;
  }
  const rubPerUsd = rawPlan.rubPerUsdBaseline ?? 85;
  if (!Number.isFinite(rubPerUsd) || rubPerUsd <= 0) return { issue: 'invalid' };
  const statedTotalRub = rawPlan.initialTotalRub ?? null;
  if (statedTotalRub !== null && (!Number.isFinite(statedTotalRub) || statedTotalRub < 0)) return { issue: 'invalid' };
  return { rawPlan, diskPlan, baseline: { rubPerUsd, statedTotalRub } };
}

async function discoverLocalWorkspaceProjects(targets) {
  const projTargets = targets.filter((t) => t.kind === 'project');
  const results = [];
  for (const t of projTargets) {
    const etalon = await readJsonSafe(path.join(t.path, '.etalon.json'), null);
    const { rawPlan, diskPlan, baseline, issue } = await readWorkspacePlan(path.join(t.path, 'plan', 'project-plan.json'));
    const { counts, compactTasks } = await scanProjectTasks(t.path);
    const rubPerUsd = baseline?.rubPerUsd ?? 85;
    results.push({
      id: t.name,
      name: etalon?.name || t.name,
      projectPath: t.path,
      rawPlan, diskPlan, baseline, issue,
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
        // A workspace card is not a scope item or an owner decision.
        weightedProgress: {
          state: 'not_assessed',
          percent: null,
          acceptedWeight: null,
          totalWeight: null,
          remainingWeight: null,
          acceptedCount: null,
          totalItems: null,
          scopeVersion: null,
          asOf: null,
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

async function writeProjectPlan(projectPath, pid, plan, expected) {
  const diskFile = path.join(projectPath, 'plan', 'project-plan.json');
  const missing = Symbol('missing');
  const failed = (cause) => new Error('Не удалось сохранить файл плана. Профиль не изменён. Проверьте файл и доступ к нему. (PLAN_FILE_FAILED)', { cause });
  const raw = await readJsonStrict(diskFile, missing).catch((cause) => { throw failed(cause); });
  if (raw !== missing && (!raw || typeof raw !== 'object' || Array.isArray(raw))) {
    throw failed(new Error('INVALID_PROJECT_PLAN_DOCUMENT'));
  }
  if (expected !== undefined && expected !== planVersion('file', projectPath, pid, raw === missing ? null : raw)) {
    throw planConflict();
  }
  const existing = raw === missing ? {} : raw;
  try {
    const computed = computeProjectLifecycleModel({ id: pid, name: existing?.name || pid }, { savedPlan: plan });
    const prior = normalizeStoredProjectPlan(existing);
    const factoryEstimate = prior?.source === 'df-new-baseline'
      ? { plannedTasks: prior.plannedTasks, plannedHours: prior.plannedHours }
      : prior?.factoryEstimate;
    const { factoryEstimate: _unchecked, ...preserved } = existing;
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
      rubPerUsdBaseline: computed?.cost?.planRubPerUsd ?? computed?.cost?.rubPerUsd ?? 85,
      updatedAtUtc: new Date().toISOString(),
      source: 'control-center',
    };
    await writeJsonAtomic(diskFile, nextDisk);
  } catch (cause) {
    throw failed(cause);
  }
}

async function publishPlan(ctx, pid, plan, expected, syncedDiskPath) {
  const { store } = ctx;
  try {
    await store.mutateControlConfig(async (cfg) => {
      if (!syncedDiskPath && expected !== undefined) {
        if (await resolvePlanTarget(ctx, pid)) throw planConflict();
        if (expected !== planVersion('profile', store.controlConfigPath, pid, cfg.projectPlans?.[pid])) {
          throw planConflict();
        }
      }
      cfg.projectPlans = { ...(cfg.projectPlans || {}), [pid]: plan };
      return cfg;
    });
  } catch (cause) {
    if (!syncedDiskPath) throw cause;
    const code = /^CONFIG_[A-Z_]+(?=:|$)/.exec(cause?.message || '')?.[0];
    const detail = code ? ':' + code : '';
    throw new Error(`Файл плана сохранён. Обновление профиля не подтверждено. Сверьте обе версии перед повтором. (PLAN_PROFILE_UNCONFIRMED${detail})`, { cause });
  }

  try {
    await store.appendOperatorAudit('save_project_plan', pid, `start=${plan.startDate}, hours=${plan.plannedHours}, rate=${plan.rateRub}`);
  } catch (cause) {
    const saved = syncedDiskPath ? 'Файл плана и профиль сохранены.' : 'План сохранён только в профиле.';
    const destination = syncedDiskPath ? 'FILE_AND_PROFILE' : 'PROFILE_ONLY';
    throw new Error(`${saved} Запись в журнал не подтверждена. (PLAN_AUDIT_UNCONFIRMED:${destination})`, { cause });
  }
  return { ok: true, projectId: pid, plan, syncedDiskPath };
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
            frame: { type: 'string' },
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
              const refreshedFrame = st.lastFullProjects?.find((p) => p.id === firstId)?.frame || '';
              const reqWin = args?.window || '24h';
              const calls = [
                pv.fetchPeriod(firstId, Number(args?.days) || 7, refreshedFrame),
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
                pv.fetchPeriod(targetId, Number(args?.days) || 7, args?.frame || ''),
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
            const period = targetId && st.running && isViewerProject ? await pv.fetchPeriod(targetId, days, args?.frame || '') : null;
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
            const card = await pv.fetchCard(targetId, args.taskId, args.version, args?.frame || '');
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
            expectedPlanVersion: { type: 'string', minLength: 64, maxLength: 64 },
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
          const pid = String(args?.projectId || '').trim();
          const plan = normalizeProjectPlan(args);
          if (!pid || !plan) throw new Error('INVALID_PROJECT_PLAN');
          const computed = computeProjectLifecycleModel({ id: pid, name: pid }, { savedPlan: plan });
          if (!computed.schedule.forecastEndDate || !computed.schedule.pessimisticEndDate) {
            throw new Error('PLAN_DATE_OUT_OF_RANGE');
          }
          // The file, profile and audit are separate commits. Never publish a
          // profile change for a matched project whose file could not be saved.
          const projectPath = await resolvePlanTarget(ctx, pid);
          // Older programmatic callers can still issue an unconditional replacement.
          const expected = args.expectedPlanVersion;
          if (!projectPath) return publishPlan(ctx, pid, plan, expected, '');

          // All clients of this project, including Viewer aliases and other
          // profiles, take the project lock before the configuration lock.
          let entered = false;
          try {
            return await withFileLock(path.join(projectPath, '.project-plan.lock'), async () => {
              entered = true;
              // The binding may have changed while waiting for another writer.
              if (expected !== undefined && await resolvePlanTarget(ctx, pid) !== projectPath) throw planConflict();
              await writeProjectPlan(projectPath, pid, plan, expected);
              return publishPlan(ctx, pid, plan, expected, 'plan/project-plan.json');
            }, 'PLAN');
          } catch (cause) {
            if (!entered) {
              // A writer can still be publishing its profile after committing the file.
              // This unlocked snapshot is diagnostic only. Never retry a write from it.
              if (cause?.message === 'PLAN_LOCK_TIMEOUT' && expected !== undefined) {
                const snapshot = await readWorkspacePlan(path.join(projectPath, 'plan', 'project-plan.json'));
                if (snapshot.rawPlan && expected !== planVersion('file', projectPath, pid, snapshot.rawPlan)) {
                  throw planConflict();
                }
              }
              throw new Error('Не удалось заблокировать план для записи. План не сохранён. Проверьте, не занят ли проект. (PLAN_LOCK_UNAVAILABLE)', { cause });
            }
            if (cause.message === 'PLAN_LOCK_RELEASE_FAILED') {
              throw new Error('Файл плана, профиль и журнал сохранены. Не удалось снять блокировку проекта. Не повторяйте запись. (PLAN_LOCK_RELEASE_FAILED)', { cause });
            }
            throw cause;
          }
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
      const targets = ctx.roots?.devFolderRoot ? await discoverWorkspaceTargets(ctx.roots).catch(() => []) : [];
      const bindings = bindPlanTargets(ctx.roots, targets, viewerProjects);
      const localProjects = await discoverLocalWorkspaceProjects(targets);
      const localById = new Map(localProjects.map((lp) => [lp.id, lp]));
      const rawConfigPlans = { ...(ctx?.controlConfig?.projectPlans || {}) };
      const projectPlans = { ...rawConfigPlans };
      const fullProjects = [...viewerProjects];
      for (const lp of localProjects) {
        if (lp.issue) delete projectPlans[lp.id];
        else projectPlans[lp.id] = selectStoredPlan(lp.diskPlan, rawConfigPlans[lp.id]);
        if (!bindings.covered.has(lp.id)) {
          fullProjects.push(lp.synthesizedProject);
        }
      }

      const firstProj = fullProjects[0] || null;
      const lifecycleByProject = {};
      for (const proj of fullProjects) {
        const velAll = status.lastVelocityByKey?.[`${proj.id}:all`]
          || Object.entries(status.lastVelocityByKey || {}).find(([k]) => k.startsWith(`${proj.id}:`))?.[1]
          || null;
        const periodMatch = Object.entries(status.lastPeriodByKey || {}).find(([k]) => k.startsWith(`${proj.id}:`))?.[1] || null;
        const blocked = bindings.readBlocked.has(proj.id);
        const writeBlocked = bindings.writeBlocked.has(proj.id);
        const local = blocked ? null : localById.get(bindings.readById.get(proj.id)?.name);
        // Use the same snapshot under the Viewer ID and the local folder ID.
        // The revision and timestamp of the full profile are not plan versions.
        let useFileBaseline = false;
        if (blocked || local?.issue) {
          delete projectPlans[proj.id];
        } else if (local) {
          const cached = rawConfigPlans[proj.id] || rawConfigPlans[local.id] || null;
          const resolved = selectStoredPlan(local.diskPlan, cached);
          projectPlans[proj.id] = resolved;
          useFileBaseline = resolved === local.diskPlan;
        }
        const model = computeProjectLifecycleModel(proj, {
          savedPlan: projectPlans[proj.id] || null,
          projectBaseline: useFileBaseline ? local.baseline : null,
          velocityAll: velAll,
          periodData: periodMatch,
        });
        if (blocked || local?.issue) {
          model.planRead = { source: 'unavailable', issue: blocked ? 'ambiguous' : local.issue };
        } else if (local && useFileBaseline) {
          const { statedTotalRub } = local.baseline;
          const mismatch = statedTotalRub !== null && statedTotalRub !== model.cost.initialTotalRub;
          model.planRead = { source: 'file', issue: mismatch ? 'total' : null, statedTotalRub };
        }
        if (!writeBlocked) {
          if (local && (!local.issue || local.issue === 'missing')) {
            model.planVersion = planVersion('file', local.projectPath, proj.id, local.rawPlan);
          } else if (!local && ctx.store) {
            model.planVersion = planVersion('profile', ctx.store.controlConfigPath, proj.id, projectPlans[proj.id]);
          }
        }
        lifecycleByProject[proj.id] = model;
      }

      let progressBadge = fullProjects.length > 0 ? '—' : (status.configured ? (status.running ? 'Ready' : 'Sync') : 'Нет реестра');
      const acceptedPct = firstProj && lifecycleByProject[firstProj.id].schedule.acceptedPct;
      if (acceptedPct != null) {
        progressBadge = `${acceptedPct}%`;
      } else if (firstProj?.taskCounts?.total > 0) {
        progressBadge = `${firstProj.taskCounts.completed}/${firstProj.taskCounts.total}`;
      }

      let costBadge = '₽ / $';
      const firstForecastRub = firstProj ? lifecycleByProject[firstProj.id]?.cost?.forecastTotalRub : null;
      if (Number.isFinite(firstForecastRub)) {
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
