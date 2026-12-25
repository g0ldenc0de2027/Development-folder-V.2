import { execFile, spawn } from 'node:child_process';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { readJsonSafe, writeJsonAtomic } from '../core/config-store.mjs';
import {
  buildProjectHandoffFromIdea,
  IDEA_MARKETS,
  IDEA_STAGES,
  IDEA_VERDICTS,
  normalizeRadarThresholds,
  WTP_STAGES,
} from '../core/commercial-ideas-logic.mjs';
import { openCommercialIdeasStore } from '../core/commercial-ideas-store.mjs';
import { runDfCli } from '../core/df-runner.mjs';
import { resolvePwshExecutable } from '../core/process-supervisor.mjs';
import { addIdeaToRadarWatchlist, evaluateIdeaWithRadar, getRadarBridgeStatus } from '../core/radar-scout-bridge.mjs';
import { TodoStore } from '../core/todo-store.mjs';

const execFileAsync = promisify(execFile);
const HOTKEY_RE = /^(Ctrl|Alt|Shift|Win)(\+(Ctrl|Alt|Shift|Win)){0,2}\+(Space|[A-Z0-9]|F([1-9]|1[0-2]))$/i;
const STOP_EVENT_NAME = 'Local\\DF_ControlCenter_TodoQuickCapture_Stop';

const TODO_ACTIONS = [
  'query',
  'create_task',
  'update_task',
  'toggle_complete',
  'delete_task',
  'bulk_action',
  'add_step',
  'toggle_step',
  'delete_step',
  'create_list',
  'update_list',
  'delete_list',
  'log_focus',
  'undo',
  'export_json',
  'export_markdown',
  'import_json',
  'format_df_draft',
  'send_to_df_kb',
  'hotkey_status',
  'hotkey_start',
  'hotkey_stop',
];

function psSingleQuote(value) {
  return `'${String(value ?? '').replace(/'/g, "''")}'`;
}

function buildQueryParams(args = {}) {
  // Isolate filter* fields from mutation fields (P0 #1), keeping legacy query-only fields for action === 'query'.
  const isPureQuery = args.action === 'query';
  return {
    smartList: typeof args.filterSmartList === 'string' && args.filterSmartList
      ? args.filterSmartList
      : (isPureQuery && typeof args.smartList === 'string' && args.smartList ? args.smartList : 'my_day'),
    listId: typeof args.filterListId === 'string'
      ? (args.filterListId || null)
      : (isPureQuery && typeof args.listId === 'string' && args.listId ? args.listId : null),
    search: typeof args.filterSearch === 'string'
      ? args.filterSearch
      : (isPureQuery && typeof args.search === 'string' ? args.search : ''),
    tag: typeof args.filterTag === 'string'
      ? args.filterTag
      : (isPureQuery && typeof args.tag === 'string' ? args.tag : ''),
    priority: typeof args.filterPriority === 'number'
      ? args.filterPriority
      : (isPureQuery && typeof args.priority === 'number' ? args.priority : 0),
    sortBy: typeof args.filterSortBy === 'string' && args.filterSortBy
      ? args.filterSortBy
      : (isPureQuery && typeof args.sortBy === 'string' && args.sortBy ? args.sortBy : 'smart'),
    includeCompleted: args.filterIncludeCompleted !== undefined
      ? args.filterIncludeCompleted !== false
      : args.includeCompleted !== false,
  };
}

function withStore(ctx, fn) {
  const dbPath = ctx?.store?.todoDbPath;
  if (!dbPath) throw new Error('TODO_STORE_PATH_UNAVAILABLE');
  const store = new TodoStore({ dbPath });
  try {
    return fn(store);
  } finally {
    store.close();
  }
}

function isPidAlive(pid) {
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 0 || n === process.pid) return false;
  try {
    process.kill(n, 0);
    return true;
  } catch {
    return false;
  }
}

function hotkeyMetaPath(ctx) {
  return path.join(ctx.roots.dataDir, 'todo-hotkey.json');
}

function overlayScriptPath(ctx) {
  return path.join(ctx.roots.pluginRoot, 'scripts', 'win-quick-capture.ps1');
}

async function stopVerifiedOverlayProcess(prevMeta) {
  if (process.platform !== 'win32') return;
  const pwshExe = resolvePwshExecutable();
  const pid = Number(prevMeta?.pid);

  // 1. Signal named EventWaitHandle so win-quick-capture.ps1 exits cleanly (unregisters hotkey + cleans tray + releases mutex).
  try {
    await execFileAsync(
      pwshExe,
      [
        '-NoLogo', '-NoProfile', '-Command',
        `$ev = $null; if ([System.Threading.EventWaitHandle]::TryOpenExisting(${psSingleQuote(STOP_EVENT_NAME)}, [ref]$ev)) { try { [void]$ev.Set() } finally { $ev.Dispose() } }`,
      ],
      { timeout: 4000, windowsHide: true },
    );
  } catch {}

  if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) {
    return;
  }

  // Wait up to ~1500ms for graceful shutdown before resorting to Stop-Process -Force (avoids ghost tray icons).
  for (let i = 0; i < 15; i++) {
    if (!isPidAlive(pid)) return;
    await new Promise((r) => setTimeout(r, 100));
  }

  // 2. Fallback: verify via Win32_Process CommandLine that PID actually belongs to win-quick-capture.ps1 before stopping.
  try {
    await execFileAsync(
      pwshExe,
      [
        '-NoLogo', '-NoProfile', '-Command',
        `$p = Get-CimInstance Win32_Process -Filter "ProcessId = ${pid}" -ErrorAction SilentlyContinue; if ($p -and $p.CommandLine -like '*win-quick-capture.ps1*') { Stop-Process -Id ${pid} -Force -ErrorAction SilentlyContinue }`,
      ],
      { timeout: 4000, windowsHide: true },
    );
  } catch {}
}

function hotkeyErrorPath(ctx) {
  return path.join(ctx.roots.dataDir, 'todo-hotkey-error.txt');
}

async function getHotkeyStatus(ctx) {
  const scriptPath = overlayScriptPath(ctx);
  const supported = process.platform === 'win32' && fsSync.existsSync(scriptPath);
  const meta = await readJsonSafe(hotkeyMetaPath(ctx), null);
  const running = Boolean(meta?.pid && isPidAlive(meta.pid));
  const hotkey = meta?.hotkey && HOTKEY_RE.test(meta.hotkey) ? meta.hotkey : 'Ctrl+Alt+Space';
  const dataDir = ctx.roots.dataDir;
  const launchCommand = `pwsh -NoProfile -STA -WindowStyle Hidden -File ${psSingleQuote(scriptPath)} -Hotkey ${psSingleQuote(hotkey)} -DataDir ${psSingleQuote(dataDir)}`;
  const startupCommand = `pwsh -NoProfile -STA -File ${psSingleQuote(scriptPath)} -Hotkey ${psSingleQuote(hotkey)} -DataDir ${psSingleQuote(dataDir)} -InstallStartup`;

  return {
    supported,
    running,
    pid: running ? meta.pid : null,
    hotkey,
    startedAtUtc: running ? meta.startedAtUtc || null : null,
    scriptPath,
    launchCommand,
    startupCommand,
  };
}

function withIdeasStore(roots, fn) {
  const s = openCommercialIdeasStore(roots);
  try {
    return fn(s);
  } finally {
    s.close();
  }
}

const COMMERCIAL_IDEA_ACTIONS = [
  'list', 'get', 'stats', 'get_thresholds',
  'create_idea', 'update_idea', 'delete_idea', 'save_thresholds',
  'radar_status', 'evaluate_idea', 'send_to_watchlist', 'archive_idea',
  'prepare_project_handoff', 'launch_project_draft',
];

export function createTodoPlannerModule({ radarHttpFetch = null, radarCliRunner = null } = {}) {
  return {
    id: 'todo-planner',
    tools: [
      {
        name: 'app_todo_action',
        title: 'Personal To-Do & Ideas Planner Action',
        description: 'Manages Microsoft To Do style personal tasks, ideas, My Day, steps, custom lists, FTS5 search, Pomodoro focus sessions, bulk ops, undo, JSON/MD exports & import, DF KB capture, and Windows global hotkey overlay.',
        inputSchema: {
          type: 'object',
          properties: {
            action: { type: 'string', enum: TODO_ACTIONS },
            // Separate snapshot filter arguments (never overwrite mutation payloads)
            filterSmartList: { type: 'string', enum: ['my_day', 'inbox', 'important', 'planned', 'all', 'completed'] },
            filterListId: { type: 'string', maxLength: 64 },
            filterSearch: { type: 'string', maxLength: 200 },
            filterTag: { type: 'string', maxLength: 64 },
            filterPriority: { type: 'integer', minimum: 0, maximum: 4 },
            filterSortBy: { type: 'string', enum: ['smart', 'due', 'priority', 'newest', 'alpha'] },
            filterIncludeCompleted: { type: 'boolean' },
            // Legacy query-only params
            smartList: { type: 'string', enum: ['my_day', 'inbox', 'important', 'planned', 'all', 'completed'] },
            search: { type: 'string', maxLength: 200 },
            tag: { type: 'string', maxLength: 64 },
            sortBy: { type: 'string', enum: ['smart', 'due', 'priority', 'newest', 'alpha'] },
            includeCompleted: { type: 'boolean' },
            // Task/list mutation params
            listId: { type: 'string', maxLength: 64 },
            priority: { type: 'integer', minimum: 0, maximum: 4 },
            taskId: { type: 'string', maxLength: 64 },
            taskIds: { type: 'array', maxItems: 500, items: { type: 'string', maxLength: 64 } },
            bulkOperation: { type: 'string', enum: ['complete', 'reopen', 'my_day', 'important', 'move_list', 'delete', 'reschedule_overdue_today'] },
            stepId: { type: 'string', maxLength: 64 },
            rawInput: { type: 'string', maxLength: 600 },
            title: { type: 'string', maxLength: 300 },
            notes: { type: 'string', maxLength: 16000 },
            status: { type: 'string', enum: ['todo', 'in_progress', 'done'] },
            important: { type: 'boolean' },
            inMyDay: { type: 'boolean' },
            dueDate: { type: 'string', maxLength: 32 },
            dueTime: { type: 'string', maxLength: 16 },
            recurrence: { type: 'string', enum: ['none', 'daily', 'weekdays', 'weekly', 'monthly'] },
            tags: { type: 'array', maxItems: 10, items: { type: 'string', maxLength: 32 } },
            estimatedMinutes: { type: 'integer', minimum: 0, maximum: 1440 },
            sortOrder: { type: 'integer', minimum: 0, maximum: 100000 },
            name: { type: 'string', maxLength: 80 },
            icon: { type: 'string', maxLength: 8 },
            color: { type: 'string', maxLength: 16 },
            mode: { type: 'string', enum: ['pomodoro', 'short_break', 'long_break', 'deep_work'] },
            minutes: { type: 'integer', minimum: 1, maximum: 240 },
            hotkey: { type: 'string', maxLength: 32 },
            importPayload: { type: 'string', maxLength: 2097152 },
          },
          required: ['action'],
        },
        visibility: ['app'],
        async handler(args, ctx) {
          const action = String(args?.action || '');
          const qParams = buildQueryParams(args);

          if (action === 'hotkey_status') {
            const hotkeyStatus = await getHotkeyStatus(ctx);
            return { ok: true, hotkeyStatus };
          }

          if (action === 'hotkey_start') {
            const hotkey = String(args.hotkey || 'Ctrl+Alt+Space').trim();
            if (!HOTKEY_RE.test(hotkey)) {
              throw new Error(`TODO_INVALID_HOTKEY:${hotkey}`);
            }
            const scriptPath = overlayScriptPath(ctx);
            if (process.platform !== 'win32' || !fsSync.existsSync(scriptPath)) {
              throw new Error('TODO_HOTKEY_WINDOWS_ONLY');
            }
            const prev = await readJsonSafe(hotkeyMetaPath(ctx), null);
            if (prev) {
              await stopVerifiedOverlayProcess(prev);
            }
            const errPath = hotkeyErrorPath(ctx);
            const metaPath = hotkeyMetaPath(ctx);
            await fs.rm(errPath, { force: true }).catch(() => {});
            const pwshExe = resolvePwshExecutable();
            const child = spawn(
              pwshExe,
              ['-NoProfile', '-STA', '-WindowStyle', 'Hidden', '-File', scriptPath, '-Hotkey', hotkey, '-DataDir', ctx.roots.dataDir],
              { cwd: ctx.roots.pluginRoot, detached: true, windowsHide: true, stdio: 'ignore', shell: false },
            );
            child.unref();

            // Wait up to ~3s for win-quick-capture.ps1 to register the hotkey and write todo-hotkey.json (or todo-hotkey-error.txt).
            const spawnedPid = Number(child.pid || 0);
            let verifiedReady = false;
            for (let i = 0; i < 25; i++) {
              const errMsg = await fs.readFile(errPath, 'utf8').catch(() => '');
              if (errMsg && errMsg.trim()) {
                throw new Error(`TODO_OVERLAY_START_FAILED:${errMsg.trim()}`);
              }
              const liveMeta = await readJsonSafe(metaPath, null);
              if (liveMeta && Number(liveMeta.pid) === spawnedPid && isPidAlive(spawnedPid)) {
                verifiedReady = true;
                break;
              }
              if (spawnedPid > 0 && !isPidAlive(spawnedPid)) {
                const postErr = await fs.readFile(errPath, 'utf8').catch(() => '');
                throw new Error(`TODO_OVERLAY_EXITED:${(postErr || 'HOTKEY_UNAVAILABLE_OR_BUSY').trim()}`);
              }
              await new Promise((r) => setTimeout(r, 120));
            }
            if (!verifiedReady && !(spawnedPid > 0 && isPidAlive(spawnedPid))) {
              throw new Error('TODO_OVERLAY_START_TIMEOUT');
            }
            await ctx.store?.appendOperatorAudit?.('todo_hotkey_start', hotkey, `pid=${spawnedPid || 'unknown'}`);
            const hotkeyStatus = await getHotkeyStatus(ctx);
            return { ok: Boolean(hotkeyStatus.running), hotkeyStatus };
          }

          if (action === 'hotkey_stop') {
            const metaPath = hotkeyMetaPath(ctx);
            const prev = await readJsonSafe(metaPath, null);
            await stopVerifiedOverlayProcess(prev);
            await fs.rm(metaPath, { force: true }).catch(() => {});
            await ctx.store?.appendOperatorAudit?.('todo_hotkey_stop', String(prev?.pid || 'none'), 'stopped');
            const hotkeyStatus = await getHotkeyStatus(ctx);
            return { ok: true, hotkeyStatus };
          }

          if (action === 'query') {
            const hotkeyStatus = await getHotkeyStatus(ctx);
            return {
              ok: true,
              snapshot: { ...withStore(ctx, (s) => s.query(qParams)), hotkeyStatus },
            };
          }
          if (action === 'export_json') {
            return { ok: true, exportData: withStore(ctx, (s) => s.exportJson()) };
          }
          if (action === 'export_markdown') {
            return { ok: true, markdown: withStore(ctx, (s) => s.exportMarkdown()) };
          }
          if (action === 'format_df_draft') {
            if (!args.taskId) throw new Error('TODO_TASK_ID_REQUIRED');
            return { ok: true, idea: withStore(ctx, (s) => s.formatDfIdea(args.taskId)) };
          }

          if (action === 'send_to_df_kb') {
            if (!args.taskId) throw new Error('TODO_TASK_ID_REQUIRED');
            const idea = withStore(ctx, (s) => s.formatDfIdea(args.taskId));
            const cliResult = await runDfCli(
              ctx.roots,
              [
                'kb', 'capture',
                '-Title', idea.kbDraft.title,
                '-Text', idea.kbDraft.text,
                '-Source', idea.kbDraft.source,
                '-Scope', idea.kbDraft.scope,
                '-Author', idea.kbDraft.author,
                '-Runtime', idea.kbDraft.runtime,
                '-Json',
              ],
              { timeoutMs: 15000 },
            );
            await ctx.store?.appendOperatorAudit?.('todo_send_to_df_kb', args.taskId, `ok=${cliResult.ok}`);
            const hotkeyStatus = await getHotkeyStatus(ctx);
            return {
              ok: Boolean(cliResult.ok),
              idea,
              cliResult,
              snapshot: { ...withStore(ctx, (s) => s.query(qParams)), hotkeyStatus },
            };
          }

          const out = withStore(ctx, (todoStore) => {
            let result = null;
            if (action === 'create_task') {
              result = todoStore.createTask({
                rawInput: args.rawInput,
                title: args.title,
                notes: args.notes,
                listId: args.listId,
                priority: args.priority,
                important: args.important,
                inMyDay: args.inMyDay,
                dueDate: args.dueDate,
                dueTime: args.dueTime,
                recurrence: args.recurrence,
                tags: args.tags,
                estimatedMinutes: args.estimatedMinutes,
                sortOrder: args.sortOrder,
                status: args.status,
              });
            } else if (action === 'update_task') {
              if (!args.taskId) throw new Error('TODO_TASK_ID_REQUIRED');
              const patch = {};
              for (const key of [
                'title', 'notes', 'listId', 'status', 'priority', 'important',
                'inMyDay', 'dueDate', 'dueTime', 'recurrence', 'tags',
                'estimatedMinutes', 'sortOrder',
              ]) {
                if (args[key] !== undefined) patch[key] = args[key];
              }
              result = todoStore.updateTask(args.taskId, patch);
            } else if (action === 'toggle_complete') {
              if (!args.taskId) throw new Error('TODO_TASK_ID_REQUIRED');
              result = todoStore.toggleComplete(args.taskId);
            } else if (action === 'delete_task') {
              if (!args.taskId) throw new Error('TODO_TASK_ID_REQUIRED');
              result = todoStore.deleteTask(args.taskId);
            } else if (action === 'bulk_action') {
              if (!args.bulkOperation) throw new Error('TODO_BULK_OPERATION_REQUIRED');
              result = todoStore.bulkAction({
                taskIds: args.taskIds || [],
                operation: args.bulkOperation,
                listId: args.listId ?? null,
              });
            } else if (action === 'import_json') {
              if (!args.importPayload) throw new Error('TODO_IMPORT_PAYLOAD_REQUIRED');
              result = todoStore.importJson(args.importPayload);
            } else if (action === 'add_step') {
              if (!args.taskId) throw new Error('TODO_TASK_ID_REQUIRED');
              result = todoStore.addStep(args.taskId, args.title);
            } else if (action === 'toggle_step') {
              if (!args.stepId) throw new Error('TODO_STEP_ID_REQUIRED');
              result = todoStore.toggleStep(args.stepId);
            } else if (action === 'delete_step') {
              if (!args.stepId) throw new Error('TODO_STEP_ID_REQUIRED');
              result = todoStore.deleteStep(args.stepId);
            } else if (action === 'create_list') {
              result = todoStore.createList({ name: args.name, icon: args.icon, color: args.color });
            } else if (action === 'update_list') {
              if (!args.listId) throw new Error('TODO_LIST_ID_REQUIRED');
              result = todoStore.updateList(args.listId, { name: args.name, icon: args.icon, color: args.color });
            } else if (action === 'delete_list') {
              if (!args.listId) throw new Error('TODO_LIST_ID_REQUIRED');
              result = todoStore.deleteList(args.listId);
            } else if (action === 'log_focus') {
              result = todoStore.logFocusSession({
                taskId: args.taskId || null,
                mode: args.mode || 'pomodoro',
                minutes: args.minutes || 25,
              });
            } else if (action === 'undo') {
              result = todoStore.undo();
            } else {
              throw new Error(`UNSUPPORTED_TODO_ACTION:${action}`);
            }

            return {
              result,
              snapshot: todoStore.query(qParams),
            };
          });

          const hotkeyStatus = await getHotkeyStatus(ctx);
          return {
            ok: true,
            result: out.result,
            snapshot: { ...out.snapshot, hotkeyStatus },
          };
        },
      },
      {
        name: 'app_commercial_idea_action',
        title: 'Commercial Ideas Funnel <-> Radar Scout Pro',
        description: 'Manages commercial ideas funnel in To-Do, evaluates ideas via hybrid Radar Scout Pro (loopback 127.0.0.1:4799 + headless CLI fallback) into GO/WATCH/NO_GO, adds WATCH ideas to Radar watchlists, and prepares Create Project / Spec Studio handoffs.',
        inputSchema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            action: { type: 'string', enum: COMMERCIAL_IDEA_ACTIONS },
            id: { type: 'string', maxLength: 32 },
            title: { type: 'string', maxLength: 200 },
            hypothesis: { type: 'string', maxLength: 2000 },
            targetAudience: { type: 'string', maxLength: 300 },
            monetizationModel: { type: 'string', maxLength: 300 },
            market: { type: 'string', enum: IDEA_MARKETS },
            estimatedMvpWeeks: { type: 'integer', minimum: 1, maximum: 52 },
            stage: { type: 'string', enum: IDEA_STAGES },
            verdict: { type: 'string', enum: IDEA_VERDICTS },
            refusalReason: { type: 'string', maxLength: 600 },
            quick: { type: 'boolean' },
            search: { type: 'string', maxLength: 160 },
            limit: { type: 'integer', minimum: 1, maximum: 200 },
            radarPort: { type: 'integer', minimum: 1024, maximum: 65535 },
            radarScoutPath: { type: 'string', maxLength: 1024 },
            goMinScore: { type: 'integer', minimum: 40, maximum: 95 },
            watchMinScore: { type: 'integer', minimum: 20, maximum: 90 },
            minWtpStage: { type: 'string', enum: WTP_STAGES },
            maxRiskScore: { type: 'integer', minimum: 10, maximum: 100 },
            maxMvpWeeks: { type: 'integer', minimum: 1, maximum: 52 },
          },
          required: ['action'],
        },
        visibility: ['model', 'app'],
        async handler(args, ctx) {
          const { roots, store: cfgStore } = ctx;
          const action = String(args?.action || '');
          const cfg = typeof cfgStore?.readControlConfig === 'function' ? await cfgStore.readControlConfig() : {};
          const radarSettings = cfg?.radarIdeaSettings || { radarScoutPath: '', radarPort: 4799, thresholds: normalizeRadarThresholds({}) };

          if (action === 'stats') {
            return withIdeasStore(roots, (s) => ({ ok: true, stats: s.getStats(), thresholds: normalizeRadarThresholds(radarSettings.thresholds) }));
          }
          if (action === 'get_thresholds') {
            return { ok: true, radarPort: radarSettings.radarPort || 4799, thresholds: normalizeRadarThresholds(radarSettings.thresholds) };
          }
          if (action === 'list') {
            return withIdeasStore(roots, (s) => ({
              ok: true,
              items: s.query({ stage: args?.stage, verdict: args?.verdict, market: args?.market, search: args?.search, limit: args?.limit || 60 }),
              stats: s.getStats(),
              thresholds: normalizeRadarThresholds(radarSettings.thresholds),
            }));
          }
          if (action === 'get') {
            const item = withIdeasStore(roots, (s) => s.getById(args?.id || ''));
            if (!item) return { ok: false, recoverable: true, code: 'IDEA_NOT_FOUND', guidance: 'Идея с таким ID не найдена.' };
            return { ok: true, item, handoff: buildProjectHandoffFromIdea(item) };
          }
          if (action === 'radar_status') {
            return await getRadarBridgeStatus({ radarSettings, roots, httpFetch: radarHttpFetch });
          }
          if (action === 'save_thresholds') {
            if (typeof cfgStore?.mutateControlConfig !== 'function') {
              return { ok: false, recoverable: true, code: 'CONFIG_STORE_UNAVAILABLE', guidance: 'Хранилище конфигурации недоступно для сохранения порогов.' };
            }
            const changingPath = typeof args?.radarScoutPath === 'string';
            let nextThresholds, nextPort;
            await cfgStore.mutateControlConfig((c) => {
              const current = c.radarIdeaSettings || {};
              nextThresholds = normalizeRadarThresholds({
                ...current.thresholds,
                market: args?.market ?? current.thresholds?.market,
                goMinScore: args?.goMinScore ?? current.thresholds?.goMinScore,
                watchMinScore: args?.watchMinScore ?? current.thresholds?.watchMinScore,
                minWtpStage: args?.minWtpStage ?? current.thresholds?.minWtpStage,
                maxRiskScore: args?.maxRiskScore ?? current.thresholds?.maxRiskScore,
                maxMvpWeeks: args?.maxMvpWeeks ?? current.thresholds?.maxMvpWeeks,
              });
              nextPort = Number.isInteger(args?.radarPort) ? args.radarPort : (current.radarPort || 4799);
              const nextPath = changingPath ? args.radarScoutPath.trim() : (current.radarScoutPath || '');
              c.radarIdeaSettings = { ...current, radarScoutPath: nextPath, radarPort: nextPort, thresholds: nextThresholds };
            });
            if (!nextThresholds) {
              return { ok: false, recoverable: true, code: 'CONFIG_MUTATION_SKIPPED', guidance: 'Хранилище конфигурации не применило обновление порогов Radar.' };
            }
            await cfgStore?.appendOperatorAudit?.('ci_save_thresholds', 'radar', `go=${nextThresholds.goMinScore} watch=${nextThresholds.watchMinScore}`);
            return { ok: true, radarPort: nextPort, thresholds: nextThresholds };
          }
          if (action === 'create_idea') {
            const res = withIdeasStore(roots, (s) => {
              const item = s.createIdea(args);
              return { ok: true, item, stats: s.getStats() };
            });
            await cfgStore?.appendOperatorAudit?.('ci_create_idea', res.item.id, res.item.title);
            return res;
          }
          if (action === 'update_idea') {
            return withIdeasStore(roots, (s) => {
              if (!s.getById(args?.id || '')) {
                return { ok: false, recoverable: true, code: 'IDEA_NOT_FOUND', guidance: 'Идея не найдена.' };
              }
              return { ok: true, item: s.updateIdea(args.id, args), stats: s.getStats() };
            });
          }
          if (action === 'delete_idea') {
            return withIdeasStore(roots, (s) => {
              const deleted = s.deleteIdea(args?.id || '');
              return { ok: deleted, deleted, code: deleted ? undefined : 'IDEA_NOT_FOUND', stats: s.getStats() };
            });
          }
          if (action === 'evaluate_idea') {
            const idea = withIdeasStore(roots, (s) => s.getById(args?.id || ''));
            if (!idea) return { ok: false, recoverable: true, code: 'IDEA_NOT_FOUND', guidance: 'Идея не найдена.' };
            const ev = await evaluateIdeaWithRadar({
              idea,
              radarSettings,
              roots,
              quick: Boolean(args?.quick),
              httpFetch: radarHttpFetch,
              cliRunner: radarCliRunner,
            });
            if (!ev.ok) return ev;
            const res = withIdeasStore(roots, (s) => ({
              ok: true,
              evaluation: ev,
              item: s.recordRadarEvaluation(idea.id, ev),
              stats: s.getStats(),
            }));
            await cfgStore?.appendOperatorAudit?.('ci_evaluate_idea', idea.id, `${ev.verdict}/${ev.score}/${ev.radarMode}`);
            return res;
          }
          if (action === 'send_to_watchlist') {
            const idea = withIdeasStore(roots, (s) => s.getById(args?.id || ''));
            if (!idea) return { ok: false, recoverable: true, code: 'IDEA_NOT_FOUND', guidance: 'Идея не найдена.' };
            const wl = await addIdeaToRadarWatchlist({ idea, radarSettings, roots, cliRunner: radarCliRunner });
            if (!wl.ok) return wl;
            const res = withIdeasStore(roots, (s) => ({
              ok: true,
              watchlistId: wl.watchlistId,
              item: s.transitionStage(idea.id, { stage: 'watchlist', watchlistId: wl.watchlistId }),
              stats: s.getStats(),
            }));
            await cfgStore?.appendOperatorAudit?.('ci_watchlist', idea.id, wl.watchlistId);
            return res;
          }
          if (action === 'archive_idea') {
            const res = withIdeasStore(roots, (s) => {
              if (!s.getById(args?.id || '')) {
                return { ok: false, recoverable: true, code: 'IDEA_NOT_FOUND', guidance: 'Идея не найдена.' };
              }
              const item = s.transitionStage(args.id, {
                stage: 'archived',
                refusalReason: args?.refusalReason || 'Отклонено владельцем',
              });
              return { ok: true, item, stats: s.getStats() };
            });
            if (res.ok) await cfgStore?.appendOperatorAudit?.('ci_archive', res.item.id, res.item.refusalReason);
            return res;
          }
          if (action === 'prepare_project_handoff') {
            const item = withIdeasStore(roots, (s) => s.getById(args?.id || ''));
            if (!item) return { ok: false, recoverable: true, code: 'IDEA_NOT_FOUND', guidance: 'Идея не найдена.' };
            return { ok: true, item, handoff: buildProjectHandoffFromIdea(item) };
          }
          if (action === 'launch_project_draft') {
            const res = withIdeasStore(roots, (s) => {
              if (!s.getById(args?.id || '')) {
                return { ok: false, recoverable: true, code: 'IDEA_NOT_FOUND', guidance: 'Идея не найдена.' };
              }
              const item = s.transitionStage(args.id, { stage: 'in_development' });
              return { ok: true, item, handoff: buildProjectHandoffFromIdea(item), stats: s.getStats() };
            });
            if (res.ok) await cfgStore?.appendOperatorAudit?.('ci_launch_project', res.item.id, 'in_development');
            return res;
          }

          throw new Error(`UNSUPPORTED_COMMERCIAL_IDEA_ACTION:${action}`);
        },
      },
    ],

    async getSummary(ctx) {
      const snapshot = withStore(ctx, (s) => s.query({ smartList: 'my_day', includeCompleted: true }));
      const hotkeyStatus = await getHotkeyStatus(ctx);
      const cfg = typeof ctx.store?.readControlConfig === 'function' ? await ctx.store.readControlConfig() : {};
      const radarSettings = cfg?.radarIdeaSettings || { radarPort: 4799, thresholds: normalizeRadarThresholds({}) };
      const commercialIdeas = withIdeasStore(ctx.roots, (s) => ({
        stats: s.getStats(),
        items: s.query({ limit: 60 }),
        thresholds: normalizeRadarThresholds(radarSettings.thresholds),
        radarPort: radarSettings.radarPort || 4799,
      }));
      const overdue = snapshot.counts.overdue || 0;
      const myDay = snapshot.counts.my_day || 0;
      const badge = overdue > 0
        ? `${myDay} / ${overdue}!`
        : myDay > 0
          ? `${myDay} сегодня`
          : snapshot.counts.all > 0
            ? `${snapshot.counts.all}`
            : '';

      return {
        descriptor: {
          id: 'todo-planner',
          group: 'projects',
          title: 'Планировщик и Идеи',
          shortTitle: 'To-Do',
          icon: '☑',
          order: 11,
          status: 'active',
          badge,
        },
        alerts: [],
        data: { ...snapshot, hotkeyStatus, commercialIdeas },
      };
    },
  };
}
