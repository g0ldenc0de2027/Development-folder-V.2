import { execFile, spawn } from 'node:child_process';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { readJsonSafe, writeJsonAtomic } from '../core/config-store.mjs';
import { runDfCli } from '../core/df-runner.mjs';
import { resolvePwshExecutable } from '../core/process-supervisor.mjs';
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

export function createTodoPlannerModule() {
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
    ],

    async getSummary(ctx) {
      const snapshot = withStore(ctx, (s) => s.query({ smartList: 'my_day', includeCompleted: true }));
      const hotkeyStatus = await getHotkeyStatus(ctx);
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
        data: { ...snapshot, hotkeyStatus },
      };
    },
  };
}
