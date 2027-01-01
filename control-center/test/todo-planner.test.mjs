import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';

import {
  computeNextRecurrenceDate,
  formatDueLabel,
  parseTodoQuickInput,
  toLocalIsoDate,
} from '../src/core/todo-nlp.mjs';
import { TodoStore } from '../src/core/todo-store.mjs';
import { createControlCenterContext, createControlCenterMcpServer } from '../src/server/mcp-server.mjs';
import { buildCommandPaletteItems } from '../src/ui/command-palette.mjs';
import { renderSafeTodoMarkdown, renderTodoViewHtml } from '../src/ui/views/todo-view.mjs';

const execFileAsync = promisify(execFile);

async function makeTempDbDir() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'df-todo-test-'));
  return { dir, dbPath: path.join(dir, 'todo-planner.sqlite') };
}

test('T-398/T-399 NLP: parses RU/EN natural language tokens safely without corrupting title or versions', () => {
  // Friday 2026-12-11
  const now = new Date(2026, 11, 11, 9, 30, 0);
  const ru = parseTodoQuickInput('Сверстать релиз завтра в 14:30 !1 * @мойдень #релиз #df ежедневно ~45м', now);
  assert.equal(ru.title, 'Сверстать релиз');
  assert.equal(ru.dueDate, '2026-12-12');
  assert.equal(ru.dueTime, '14:30');
  assert.equal(ru.priority, 1);
  assert.equal(ru.important, true);
  assert.equal(ru.inMyDay, true);
  assert.equal(ru.recurrence, 'daily');
  assert.equal(ru.estimatedMinutes, 45);
  assert.deepEqual(ru.tags, ['релиз', 'df']);

  const en = parseTodoQuickInput('Review architecture today 09:05 !high #backend weekdays ~1.5h', now);
  assert.equal(en.title, 'Review architecture');
  assert.equal(en.dueDate, '2026-12-11');
  assert.equal(en.dueTime, '09:05');
  assert.equal(en.priority, 2);
  assert.equal(en.recurrence, 'weekdays');
  assert.equal(en.estimatedMinutes, 90);
  assert.deepEqual(en.tags, ['backend']);

  const nextMon = parseTodoQuickInput('Созвон в пн 18.01.2027', now);
  assert.equal(nextMon.dueDate, '2027-01-18');

  // Audit P1 #9 regressions: unconsumed tokens & version strings stay intact; bare "будни" is not recurrence; time defaults date to today
  const rangeTime = parseTodoQuickInput('Созвон с 14:00 до 15:30', now);
  assert.equal(rangeTime.dueTime, '14:00');
  assert.equal(rangeTime.dueDate, '2026-12-11');
  assert.match(rangeTime.title, /15:30/);

  const versionTitle = parseTodoQuickInput('Обновить Python 3.12 и Спланировать будни', now);
  assert.equal(versionTitle.dueDate, null);
  assert.equal(versionTitle.recurrence, 'none');
  assert.match(versionTitle.title, /Python 3\.12/);
  assert.match(versionTitle.title, /будни/);

  // Leap year rollover after Feb 29 (on 2024-03-01, 29.02 advances to 2028-02-29)
  const leapRes = parseTodoQuickInput('Проверка 29.02', new Date(2024, 2, 1, 10, 0, 0));
  assert.equal(leapRes.dueDate, '2028-02-29');

  const dueLbl = formatDueLabel('2026-12-10', now);
  assert.equal(dueLbl.kind, 'overdue');
});

test('T-398/T-399 Recurrence: daily, weekdays Fri->Mon, weekly, monthly, and overdue anchor', () => {
  const sameDay = new Date(2026, 11, 11, 10, 0, 0);
  assert.equal(computeNextRecurrenceDate('2026-12-11', 'daily', sameDay), '2026-12-12');
  // 2026-12-11 is Friday -> next weekday must be Monday 2026-12-14
  assert.equal(computeNextRecurrenceDate('2026-12-11', 'weekdays', sameDay), '2026-12-14');
  assert.equal(computeNextRecurrenceDate('2026-12-11', 'weekly', sameDay), '2026-12-18');
  assert.equal(computeNextRecurrenceDate('2027-01-31', 'monthly', sameDay), '2027-02-28');

  // Overdue daily task completed today (2026-12-15) schedules 2026-12-16 instead of staying overdue
  assert.equal(computeNextRecurrenceDate('2026-12-01', 'daily', new Date(2026, 11, 15, 10, 0, 0)), '2026-12-16');
});

test('T-398/T-399 Store: SQLite WAL+FTS5, Cyrillic infix search, focusStats, updateTask recurrence, list/bulk undo, importJson, stats', async (t) => {
  const { dir, dbPath } = await makeTempDbDir();
  const store = new TodoStore({ dbPath });
  t.after(async () => {
    store.close();
    await fs.rm(dir, { recursive: true, force: true });
  });

  const initialSnap = store.query({ smartList: 'all' });
  assert.equal(initialSnap.lists.length, 2);

  const customList = store.createList({ name: 'Бэклог V2', icon: '🚀', color: '#10b981' });
  const today = toLocalIsoDate();

  const t1 = store.createTask({
    rawInput: 'РеФакторинг модулей !1 * @мойдень #db #v2',
    notes: 'Использовать FTS5 и WAL режим',
    listId: customList.id,
    today,
  });
  const t2 = store.createTask({
    title: 'Ежедневная уборка веток',
    dueDate: today,
    recurrence: 'daily',
    important: true,
    inMyDay: false,
    tags: ['git', 'cleanup'],
    today,
  });
  const t3 = store.createTask({
    title: 'Альфа задача',
    dueDate: '2026-12-10',
    inMyDay: false,
    today,
  });

  store.addStep(t1.id, 'Создать таблицу todo_fts');
  const t1WithSteps = store.addStep(t1.id, 'Проверить каскад удаления');
  assert.equal(t1WithSteps.steps.length, 2);

  // FTS5 + Cyrillic infix fallback (P1 #10)
  assert.equal(store.query({ smartList: 'all', search: 'FTS5', today }).tasks.length, 1);
  assert.equal(store.query({ smartList: 'all', search: 'каскад', today }).tasks.length, 1);
  assert.equal(store.query({ smartList: 'all', search: 'cleanup', today }).tasks.length, 1);
  assert.equal(store.query({ smartList: 'all', search: 'fts5-wal!', today }).tasks.length, 1);
  assert.equal(store.query({ smartList: 'all', search: 'факторинг', today }).tasks.length, 1);

  // my_day includes due-today tasks & counts match visible tasks (P1 #7)
  const myDaySnap = store.query({ smartList: 'my_day', today });
  assert.equal(myDaySnap.counts.my_day, myDaySnap.tasks.length);
  assert.ok(myDaySnap.tasks.some((x) => x.id === t2.id));
  assert.ok(myDaySnap.suggestions.some((x) => x.id === t3.id));

  // updateTask status='done' spawns recurring occurrence & undo deletes it (P1 #8)
  store.updateTask(t2.id, { status: 'done', today });
  const afterRecUpdate = store.query({ smartList: 'all', today });
  const spawned = afterRecUpdate.tasks.find((x) => x.id !== t2.id && x.title === t2.title);
  assert.ok(spawned);
  assert.equal(spawned.status, 'todo');
  assert.equal(store.undo().undone, true);
  assert.equal(store.getTask(spawned.id), null);
  assert.equal(store.getTask(t2.id).status, 'todo');

  // focusStats uses local date & excludes short_break from focus total (P1 #6)
  store.logFocusSession({ taskId: t1.id, mode: 'pomodoro', minutes: 25, today });
  store.logFocusSession({ taskId: t1.id, mode: 'short_break', minutes: 5, today });
  const fSnap = store.query({ smartList: 'all', today });
  assert.equal(fSnap.focusStats.todayMinutes, 25);
  assert.equal(fSnap.focusStats.todaySessions, 1);
  assert.equal(store.getTask(t1.id).focusMinutes, 25);

  // bulkAction + atomic undo (P2)
  const bulkRes = store.bulkAction({ taskIds: [t2.id, t3.id], operation: 'complete', today });
  assert.equal(bulkRes.affectedCount, 2);
  assert.equal(store.getTask(t2.id).status, 'done');
  assert.equal(store.getTask(t3.id).status, 'done');
  assert.ok(store.query({ smartList: 'my_day', today }).stats.streakDays >= 1);
  assert.equal(store.undo().undone, true);
  assert.equal(store.getTask(t2.id).status, 'todo');
  assert.equal(store.getTask(t3.id).status, 'todo');

  // deleteList + undo restores list AND task list_id assignments (P1 #13)
  store.deleteList(customList.id);
  assert.equal(store.getTask(t1.id).listId, null);
  assert.equal(store.undo().undone, true);
  assert.equal(store.getTask(t1.id).listId, customList.id);

  // importJson + rollback undo
  const imp = store.importJson({
    lists: [{ id: 'imp_lst', name: 'Импорт', icon: '📦', color: '#a78bfa' }],
    tasks: [{ id: 'imp_t1', listId: 'imp_lst', title: 'Импортированная задача', priority: 2, tags: ['import'] }],
  });
  assert.equal(imp.importedLists, 1);
  assert.equal(imp.importedTasks, 1);
  assert.equal(store.getTask('imp_t1').listId, 'imp_lst');
  assert.equal(store.undo().undone, true);
  assert.equal(store.getTask('imp_t1'), null);

  // sortBy: alpha puts 'Альфа задача' first
  const alphaSnap = store.query({ smartList: 'all', sortBy: 'alpha', today });
  assert.equal(alphaSnap.tasks[0].title, 'Альфа задача');

  // Exports & DF idea formatter
  const jsonExp = store.exportJson();
  assert.ok(jsonExp.tasks.length >= 3);
  assert.match(store.exportMarkdown(), /РеФакторинг модулей/);
  const dfIdea = store.formatDfIdea(t1.id);
  assert.match(dfIdea.taskCardMarkdown, /^# T-XXX — РеФакторинг модулей/m);
});

test('T-398/T-399 MCP & Security: filter/mutation isolation (P0 #1), confirmAction gates, safe Markdown & Ctrl+K XSS', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'df-todo-mcp-'));
  const dataDir = path.join(dir, 'data');
  await fs.mkdir(dataDir, { recursive: true });

  const pluginRoot = path.resolve('.');
  const ctx = createControlCenterContext({ pluginRoot, dataDir, hubRoot: '', v2Root: '', kbRoot: '' });
  const server = createControlCenterMcpServer(ctx);
  const client = new Client({ name: 'todo-mcp-test', version: '1.0' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  t.after(async () => {
    await client.close();
    await server.close();
    await fs.rm(dir, { recursive: true, force: true });
  });
  await server.connect(a);
  await client.connect(b);

  const openRes = await client.callTool({ name: 'open_control_center', arguments: { initialTab: 'todo-planner' } });
  assert.equal(openRes.structuredContent.initialTab, 'todo-planner');

  // Z2-001: unauthenticated model caller must not harvest sessionToken or call visibility=['app'] tools
  const dashRes = await client.callTool({ name: 'app_get_dashboard', arguments: { skipPrFetch: true } });
  assert.equal(dashRes.isError, true);
  assert.match(dashRes.structuredContent.error, /TOOL_VISIBILITY_DENIED:app_get_dashboard/);
  assert.equal(Object.hasOwn(dashRes.structuredContent, 'sessionToken'), false);

  const unauthRes = await client.callTool({
    name: 'app_todo_action',
    arguments: { action: 'create_task', rawInput: 'Unauthorized task' },
  });
  assert.equal(unauthRes.isError, true);
  assert.match(unauthRes.structuredContent.error, /TOOL_VISIBILITY_DENIED:app_todo_action/);

  const token = ctx.sessionToken;

  // P0 #1: filterPriority: 0 must NOT override NLP !1, and update_task with filterListId: '' must NOT wipe task.listId
  const nlpCreate = await client.callTool({
    name: 'app_todo_action',
    arguments: {
      _appToken: token,
      action: 'create_task',
      rawInput: 'Критичный баг !1 * #urgent',
      listId: 'work',
      filterSmartList: 'my_day',
      filterListId: '',
      filterPriority: 0,
    },
  });
  const createdTask = nlpCreate.structuredContent.result;
  assert.equal(createdTask.priority, 1);
  assert.equal(createdTask.listId, 'work');

  const starUpdate = await client.callTool({
    name: 'app_todo_action',
    arguments: {
      _appToken: token,
      action: 'update_task',
      taskId: createdTask.id,
      important: false,
      filterSmartList: 'my_day',
      filterListId: '',
      filterPriority: 0,
    },
  });
  assert.equal(starUpdate.structuredContent.result.listId, 'work');
  assert.equal(starUpdate.structuredContent.result.priority, 1);

  // Confirmation gates for send_to_df_kb, hotkey_start, and import_json
  for (const act of [
    { action: 'send_to_df_kb', taskId: createdTask.id },
    { action: 'hotkey_start', hotkey: 'Ctrl+Alt+Space' },
    { action: 'import_json', importPayload: '{"tasks":[]}' },
  ]) {
    const unconf = await client.callTool({ name: 'app_todo_action', arguments: { _appToken: token, ...act } });
    assert.equal(unconf.isError, true);
    assert.match(unconf.structuredContent.error, /CONFIRMATION_REQUIRED/);
  }

  // XSS safety in todo-view & renderSafeTodoMarkdown
  const mdHtml = renderSafeTodoMarkdown('# Заголовок\n- [x] **Готово** [bad](javascript:alert(1)) [ok](https://example.com) <script>alert(1)</script>');
  assert.doesNotMatch(mdHtml, /<script>/i);
  assert.doesNotMatch(mdHtml, /href\s*=\s*["']?javascript:/i);
  assert.match(mdHtml, /<strong>Готово<\/strong>/);
  assert.match(mdHtml, /href="https:\/\/example\.com"/);

  const viewHtml = renderTodoViewHtml({
    todo: {
      smartList: 'my_day',
      selectedTaskId: createdTask.id,
      captureText: '<script>alert("cap")</script>',
      search: '<script>alert("srch")</script>',
      data: starUpdate.structuredContent.snapshot,
    },
  });
  assert.doesNotMatch(viewHtml, /<script>alert\(/);

  // Command palette quick-capture & My Day task jump
  const paletteItems = buildCommandPaletteItems(dashRes.structuredContent, '+ Купить молоко завтра !1');
  assert.equal(paletteItems[0].kind, 'todo-quick-add');
});

test('T-398/T-399 CLI & Windows Overlay: todo-cli.mjs + win-quick-capture.ps1 DryRun', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'df-todo-cli-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const cliPath = path.resolve('scripts', 'todo-cli.mjs');
  const rawCyrillic = 'Вброс идеи из оверлея !1 * #идеи';
  const b64 = Buffer.from(rawCyrillic, 'utf8').toString('base64');

  const addOut = await execFileAsync(process.execPath, [
    cliPath,
    'add',
    '--my-day',
    '--data-dir', dir,
    '--input-b64', b64,
  ]);
  const added = JSON.parse(addOut.stdout);
  assert.equal(added.ok, true);
  assert.equal(added.task.title, 'Вброс идеи из оверлея');
  assert.equal(added.task.priority, 1);
  assert.equal(added.task.important, true);
  assert.equal(added.task.inMyDay, true);
  assert.deepEqual(added.task.tags, ['идеи']);

  const listsOut = await execFileAsync(process.execPath, [cliPath, 'lists', '--data-dir', dir]);
  assert.equal(JSON.parse(listsOut.stdout).lists.length, 2);

  if (process.platform === 'win32') {
    const ps1Path = path.resolve('scripts', 'win-quick-capture.ps1');
    const dryOut = await execFileAsync('pwsh', [
      '-NoProfile',
      '-STA',
      '-File', ps1Path,
      '-Hotkey', 'Ctrl+Alt+Space',
      '-DataDir', dir,
      '-DryRun',
    ]);
    const dry = JSON.parse(dryOut.stdout);
    assert.equal(dry.ok, true);
    assert.equal(dry.hotkey, 'Ctrl+Alt+Space');
    assert.equal(dry.vkCode, 32);
  }
});

test('T-400 UI Modal & Drawer Click Propagation: no inline onclick handlers swallow delegated clicks', async () => {
  const uiDir = path.resolve('src', 'ui');
  const viewsDir = path.join(uiDir, 'views');
  const uiFiles = [
    ...(await fs.readdir(uiDir)).filter((f) => f.endsWith('.mjs')).map((f) => path.join(uiDir, f)),
    ...(await fs.readdir(viewsDir)).filter((f) => f.endsWith('.mjs')).map((f) => path.join(viewsDir, f)),
  ];
  assert.ok(uiFiles.length > 0);
  for (const file of uiFiles) {
    const src = await fs.readFile(file, 'utf8');
    assert.doesNotMatch(src, /\bonclick\s*=/i, `Inline onclick= in ${path.basename(file)} swallows bubbling clicks before document handler`);
  }
  const appSrc = (await fs.readFile(path.join(uiDir, 'app.mjs'), 'utf8'))
    + '\n'
    + (await fs.readFile(path.join(uiDir, 'views', 'app-click-handler.mjs'), 'utf8'));
  assert.match(appSrc, /btn\.classList\.contains\('backdrop'\)\s*&&\s*ev\.target\s*!==\s*btn/);
});

test('T-401 Regressions: undo preserves steps (ON CONFLICT UPSERT), Markdown protects inline code, and 29.02 resolves', async (t) => {
  const { dir, dbPath } = await makeTempDbDir();
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const store = new TodoStore({ dbPath });
  const task = store.createTask({ title: 'Задача с шагами и фокусом' });
  store.addStep(task.id, 'Шаг 1 — важный');
  store.addStep(task.id, 'Шаг 2 — контрольный');
  store.logFocusSession({ taskId: task.id, mode: 'pomodoro', minutes: 25 });

  // Undo updateTask must NOT cascade-delete todo_steps or orphan focus sessions (P0-1)
  store.updateTask(task.id, { title: 'Переименованная задача', priority: 1 });
  store.undo();
  const afterUpdateUndo = store.getTask(task.id);
  assert.equal(afterUpdateUndo.title, 'Задача с шагами и фокусом');
  assert.equal(afterUpdateUndo.steps.length, 2);

  // Undo non-delete bulkAction must NOT cascade-delete todo_steps (P0-1)
  store.bulkAction({ taskIds: [task.id], operation: 'important' });
  store.undo();
  const afterBulkUndo = store.getTask(task.id);
  assert.equal(afterBulkUndo.important, false);
  assert.equal(afterBulkUndo.steps.length, 2);
  store.close();

  // Leap-day 29.02 on non-leap year 2026 must resolve to 2028-02-29 + prepositions "во"/"до" stripped (P2-5)
  const leapParsed = parseTodoQuickInput('Поздравить 29.02', new Date(2026, 2, 1, 10, 0, 0));
  assert.equal(leapParsed.dueDate, '2028-02-29');
  const prepParsed = parseTodoQuickInput('Созвон во вторник до завтра', new Date(2026, 11, 14, 10, 0, 0));
  assert.doesNotMatch(prepParsed.title, /\bво\s*$|\bдо\s*$/);

  // Markdown preview hides save button & protects inline code `*` (P0-2, P2-5)
  const mdCode = renderSafeTodoMarkdown('Вычислить `a * b * c` и [ссылка](https://example.com/?x=1*2)');
  assert.match(mdCode, /<code>a \* b \* c<\/code>/);
  assert.doesNotMatch(mdCode, /<em>.*b.*<\/em>/);

  const previewHtml = renderTodoViewHtml({
    todo: {
      smartList: 'my_day',
      selectedTaskId: afterBulkUndo.id,
      notesPreview: true,
      data: {
        today: '2026-12-15',
        lists: [],
        counts: { my_day: 1, inbox: 1, important: 0, planned: 0, overdue: 0, all: 1, completed: 0, byList: {} },
        tags: [],
        tasks: [afterBulkUndo],
        suggestions: [],
        focusStats: { todayMinutes: 25, todaySessions: 1, totalMinutes: 25 },
        stats: { completedToday: 0, completedWeek: 0, streakDays: 0, myDayTotal: 1, myDayDone: 0, myDayPct: 0 },
        undoCount: 0,
      },
    },
  });
  assert.doesNotMatch(previewHtml, /data-action="todo-save-notes"/);
});

test('T-401/T-463 Quick Capture preserves Unicode labels across Windows code pages', {
  skip: process.platform !== 'win32',
}, async () => {
  // Load only the chip parser. Starting the WPF overlay would register a global hotkey.
  const source = new URL('../scripts/win-quick-capture.ps1', import.meta.url);
  for (const codePage of [866, 1251, 65001]) {
    const cmd = `
      $ErrorActionPreference = 'Stop'
      $original = [Console]::OutputEncoding
      try {
        [Console]::OutputEncoding = [Text.Encoding]::GetEncoding(${codePage})
        $tokens = $errors = $null
        $ast = [Management.Automation.Language.Parser]::ParseFile($env:DF_TEST_CAPTURE, [ref]$tokens, [ref]$errors)
        $fn = $ast.Find({ param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Get-TodoNlpChips' }, $false)
        if ($errors.Count -or !$fn) { throw 'Quick Capture parser unavailable' }
        Set-Item Function:Get-TodoNlpChips -Value $fn.Body.GetScriptBlock()
        $none = @(Get-TodoNlpChips -Text 'Купить 2 яблока')
        $timeOnly = @(Get-TodoNlpChips -Text 'Созвон в 15:00')
        $chips = @(Get-TodoNlpChips -Text 'Созвон завтра в 15:00 #Команда #東京 #مرحبا')
        if ($chips[1].Label -cne '⏰ 15:00') { throw 'In-memory time label mismatch' }
        [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
        [PSCustomObject]@{ empty = $none; timeOnly = @($timeOnly.Label); labels = @($chips.Label) } | ConvertTo-Json -Compress
      } finally { [Console]::OutputEncoding = $original }
    `;
    const { stdout } = await execFileAsync('pwsh', ['-NoProfile', '-NonInteractive', '-Command', cmd], {
      env: { ...process.env, DF_TEST_CAPTURE: fileURLToPath(source) },
      encoding: 'utf8',
      timeout: 30_000,
    });
    assert.deepEqual(JSON.parse(stdout), {
      empty: [],
      timeOnly: ['⏰ 15:00'],
      labels: ['📅 завтра', '⏰ 15:00', '#команда', '#東京', '#مرحبا'],
    }, `PowerShell output with initial code page ${codePage}`);
  }
});

test('T-516 CDX-005: TodoStore.undo preserves corrupt snapshot_json row and returns undone:false', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 't516-undo-'));
  const store = new TodoStore({ dbPath: path.join(dir, 'todo.sqlite') });
  try {
    store.db
      .prepare('INSERT INTO todo_undo_log (action_type, label, snapshot_json, created_at) VALUES (?, ?, ?, ?)')
      .run('restore_task', 'broken', '{not-json', new Date().toISOString());
    const res = store.undo();
    assert.equal(res.undone, false);
    assert.equal(res.error, 'CORRUPT_UNDO_SNAPSHOT');
    const left = store.db.prepare('SELECT COUNT(*) AS cnt FROM todo_undo_log').get().cnt;
    assert.equal(left, 1);
  } finally {
    store.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('T-522 M2-P1-05: TodoStore.undo rejects incomplete {} snapshots for all 10 action types and unknown action_type without deleting log row', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 't522-undo-'));
  const store = new TodoStore({ dbPath: path.join(dir, 'todo.sqlite') });
  try {
    const actions = [
      'delete_task', 'restore_task', 'update_task', 'toggle_complete',
      'restore_list', 'bulk_restore', 'import_rollback',
      'step_delete', 'step_toggle', 'step_restore',
    ];
    for (const actionType of actions) {
      store.db.prepare('DELETE FROM todo_undo_log').run();
      store.db
        .prepare('INSERT INTO todo_undo_log (action_type, label, snapshot_json, created_at) VALUES (?, ?, ?, ?)')
        .run(actionType, `empty-${actionType}`, '{}', new Date().toISOString());
      const res = store.undo();
      assert.equal(res.undone, false, `Expected undone:false for empty snapshot on ${actionType}`);
      assert.equal(res.error, 'INVALID_UNDO_SNAPSHOT', `Expected INVALID_UNDO_SNAPSHOT for ${actionType}`);
      const left = store.db.prepare('SELECT COUNT(*) AS cnt FROM todo_undo_log').get().cnt;
      assert.equal(left, 1, `Undo log row must be preserved on invalid snapshot for ${actionType}`);
    }

    store.db.prepare('DELETE FROM todo_undo_log').run();
    store.db
      .prepare('INSERT INTO todo_undo_log (action_type, label, snapshot_json, created_at) VALUES (?, ?, ?, ?)')
      .run('bogus_op', 'unknown', '{"taskId":"x"}', new Date().toISOString());
    const unk = store.undo();
    assert.equal(unk.undone, false);
    assert.equal(unk.error, 'UNKNOWN_UNDO_ACTION');
    assert.equal(store.db.prepare('SELECT COUNT(*) AS cnt FROM todo_undo_log').get().cnt, 1);
  } finally {
    store.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});
