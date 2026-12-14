import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';

const execFileAsync = promisify(execFile);

import {
  computeNextRecurrenceDate,
  formatDueLabel,
  parseTodoQuickInput,
  toLocalIsoDate,
} from '../src/core/todo-nlp.mjs';
import { TodoStore } from '../src/core/todo-store.mjs';
import { createControlCenterContext, createControlCenterMcpServer } from '../src/server/mcp-server.mjs';
import { renderTodoViewHtml } from '../src/ui/views/todo-view.mjs';

async function makeTempDbDir() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'df-todo-test-'));
  return { dir, dbPath: path.join(dir, 'todo-planner.sqlite') };
}

test('T-398 NLP: parses RU/EN natural language quick capture tokens', () => {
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

  const dueLbl = formatDueLabel('2026-12-10', now);
  assert.equal(dueLbl.kind, 'overdue');
});

test('T-398 Recurrence: daily, weekdays Fri->Mon, weekly, and monthly rollover', () => {
  assert.equal(computeNextRecurrenceDate('2026-12-11', 'daily'), '2026-12-12');
  // 2026-12-11 is Friday -> next weekday must be Monday 2026-12-14
  assert.equal(computeNextRecurrenceDate('2026-12-11', 'weekdays'), '2026-12-14');
  assert.equal(computeNextRecurrenceDate('2026-12-11', 'weekly'), '2026-12-18');
  // End-of-month clamping: Jan 31 -> Feb 28 (2027 is non-leap)
  assert.equal(computeNextRecurrenceDate('2027-01-31', 'monthly'), '2027-02-28');
});

test('T-398 Store: SQLite WAL + FTS5 CRUD, steps cascade, My Day suggestions, recurrence, focus, undo, exports', async (t) => {
  const { dir, dbPath } = await makeTempDbDir();
  const store = new TodoStore({ dbPath });
  t.after(async () => {
    store.close();
    await fs.rm(dir, { recursive: true, force: true });
  });

  // Seeded lists exist
  const initialSnap = store.query({ smartList: 'all' });
  assert.equal(initialSnap.lists.length, 2);

  // Create custom list & tasks
  const customList = store.createList({ name: 'Бэклог V2', icon: '🚀', color: '#10b981' });
  assert.equal(customList.name, 'Бэклог V2');

  const today = toLocalIsoDate();
  const t1 = store.createTask({
    rawInput: 'Написать интеграцию SQLite !1 * @мойдень #db #v2',
    notes: 'Использовать FTS5 и WAL режим',
    listId: customList.id,
    today,
  });
  const t2 = store.createTask({
    title: 'Еженедельная уборка веток',
    dueDate: '2026-12-11',
    recurrence: 'weekdays',
    important: true,
    inMyDay: false,
    tags: ['git', 'cleanup'],
    today,
  });

  store.addStep(t1.id, 'Создать таблицу todo_fts');
  const t1WithSteps = store.addStep(t1.id, 'Проверить каскад удаления');
  assert.equal(t1WithSteps.steps.length, 2);

  // FTS5 search across title, notes, steps, and tags (plus punctuation fallback)
  assert.equal(store.query({ smartList: 'all', search: 'FTS5', today }).tasks.length, 1);
  assert.equal(store.query({ smartList: 'all', search: 'каскад', today }).tasks.length, 1);
  assert.equal(store.query({ smartList: 'all', search: 'cleanup', today }).tasks.length, 1);
  assert.equal(store.query({ smartList: 'all', search: 'fts5-wal!', today }).tasks.length, 1);

  // My Day suggestions include t2 (not in My Day and not due today)
  const myDaySnap = store.query({ smartList: 'my_day', today });
  assert.ok(myDaySnap.tasks.some((x) => x.id === t1.id));
  assert.ok(myDaySnap.suggestions.some((x) => x.id === t2.id));

  // Complete recurring task -> spawns next weekday occurrence with unchecked steps
  store.addStep(t2.id, 'Проверить git worktree list');
  const firstStepId = store.getTask(t2.id).steps[0].id;
  store.toggleStep(firstStepId);
  const completedRes = store.toggleComplete(t2.id, { today });
  assert.equal(completedRes.task.status, 'done');
  assert.ok(completedRes.nextRecurringTask);
  assert.equal(completedRes.nextRecurringTask.dueDate, '2026-12-14');
  assert.equal(completedRes.nextRecurringTask.status, 'todo');
  assert.equal(completedRes.nextRecurringTask.steps.length, 1);
  assert.equal(completedRes.nextRecurringTask.steps[0].completed, false);

  // Undo reverts completion and cleans spawned recurring task
  const undoToggle = store.undo();
  assert.equal(undoToggle.undone, true);
  assert.equal(store.getTask(t2.id).status, 'todo');
  assert.equal(store.getTask(completedRes.nextRecurringTask.id), null);

  // Pomodoro logging updates task focus_minutes and daily stats
  store.logFocusSession({ taskId: t1.id, mode: 'pomodoro', minutes: 25 });
  assert.equal(store.getTask(t1.id).focusMinutes, 25);
  assert.equal(store.query({ smartList: 'all', today }).focusStats.todayMinutes, 25);

  // Delete task and undo restores task + all its steps
  store.deleteTask(t1.id);
  assert.equal(store.getTask(t1.id), null);
  const undoDel = store.undo();
  assert.equal(undoDel.undone, true);
  assert.equal(store.getTask(t1.id).steps.length, 2);

  // Exports & DF idea formatter
  const jsonExp = store.exportJson();
  assert.ok(jsonExp.tasks.length >= 2);
  const mdExp = store.exportMarkdown();
  assert.match(mdExp, /Написать интеграцию SQLite/);
  const dfIdea = store.formatDfIdea(t1.id);
  assert.match(dfIdea.taskCardMarkdown, /^# T-XXX — Написать интеграцию SQLite/m);
  assert.equal(dfIdea.kbDraft.source, 'control-center-todo');

  // Delete list moves tasks to Inbox (listId = null) without deleting tasks
  store.deleteList(customList.id);
  assert.equal(store.getTask(t1.id).listId, null);
});

test('T-398 MCP & Security: _appToken write auth, confirmAction gate, tab open, and XSS escaping', async (t) => {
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

  // open_control_center supports initialTab: 'todo-planner'
  const openRes = await client.callTool({ name: 'open_control_center', arguments: { initialTab: 'todo-planner' } });
  assert.equal(openRes.structuredContent.initialTab, 'todo-planner');

  const dashRes = await client.callTool({ name: 'app_get_dashboard', arguments: { skipPrFetch: true } });
  const token = dashRes.structuredContent.sessionToken;
  assert.ok(token);

  // Read-only query works without _appToken
  const qRes = await client.callTool({ name: 'app_todo_action', arguments: { action: 'query' } });
  assert.notEqual(qRes.isError, true);

  // Mutating create_task rejects missing _appToken
  const unauthRes = await client.callTool({
    name: 'app_todo_action',
    arguments: { action: 'create_task', rawInput: 'Unauthorized task' },
  });
  assert.equal(unauthRes.isError, true);
  assert.match(unauthRes.structuredContent.error, /WRITE_ACTION_UNAUTHORIZED/);

  // Authorized create_task succeeds with XSS payload and todo-view escapes all fields
  const xssTitle = '<script>alert("xss-title")</script> Задача';
  const createRes = await client.callTool({
    name: 'app_todo_action',
    arguments: {
      _appToken: token,
      action: 'create_task',
      title: xssTitle,
      notes: '<img src=x onerror=alert("xss-notes")>',
      tags: ['<b onclick=alert(1)>tag</b>'],
      inMyDay: true,
    },
  });
  assert.notEqual(createRes.isError, true);
  const createdTask = createRes.structuredContent.result;
  assert.ok(createdTask.id);

  // send_to_df_kb requires confirmAction: true
  const unconfKb = await client.callTool({
    name: 'app_todo_action',
    arguments: { _appToken: token, action: 'send_to_df_kb', taskId: createdTask.id },
  });
  assert.equal(unconfKb.isError, true);
  assert.match(unconfKb.structuredContent.error, /CONFIRMATION_REQUIRED/);

  // hotkey_start requires confirmAction: true and hotkey_status is readable without token
  const hkStatusRes = await client.callTool({ name: 'app_todo_action', arguments: { action: 'hotkey_status' } });
  assert.notEqual(hkStatusRes.isError, true);
  assert.equal(hkStatusRes.structuredContent.hotkeyStatus.running, false);

  const unconfHk = await client.callTool({
    name: 'app_todo_action',
    arguments: { _appToken: token, action: 'hotkey_start', hotkey: 'Ctrl+Alt+Space' },
  });
  assert.equal(unconfHk.isError, true);
  assert.match(unconfHk.structuredContent.error, /CONFIRMATION_REQUIRED/);

  // UI view rendering strictly escapes user strings
  const html = renderTodoViewHtml({
    todo: {
      smartList: 'my_day',
      selectedTaskId: createdTask.id,
      captureText: '<script>alert("cap")</script>',
      search: '<script>alert("srch")</script>',
      data: createRes.structuredContent.snapshot,
    },
  });
  assert.doesNotMatch(html, /<script>alert\(/);
  assert.doesNotMatch(html, /<img src=x onerror=/);
  assert.match(html, /&lt;script&gt;alert\(&quot;xss-title&quot;\)&lt;\/script&gt;/);
});

test('T-398 CLI & Windows Overlay: todo-cli.mjs persists UTF-8 Cyrillic tasks and win-quick-capture.ps1 DryRun validates hotkey', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'df-todo-cli-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const cliPath = path.resolve('scripts', 'todo-cli.mjs');
  const rawCyrillic = 'Вброс идеи из оверлея !1 * #идеи';
  const b64 = Buffer.from(rawCyrillic, 'utf8').toString('base64');

  const addOut = await execFileAsync(process.execPath, [
    cliPath,
    'add',
    '--data-dir', dir,
    '--input-b64', b64,
    '--my-day',
  ]);
  const added = JSON.parse(addOut.stdout);
  assert.equal(added.ok, true);
  assert.equal(added.task.title, 'Вброс идеи из оверлея');
  assert.equal(added.task.priority, 1);
  assert.equal(added.task.important, true);
  assert.equal(added.task.inMyDay, true);
  assert.deepEqual(added.task.tags, ['идеи']);

  const listsOut = await execFileAsync(process.execPath, [cliPath, 'lists', '--data-dir', dir]);
  const listsParsed = JSON.parse(listsOut.stdout);
  assert.equal(listsParsed.ok, true);
  assert.equal(listsParsed.lists.length, 2);

  const queryOut = await execFileAsync(process.execPath, [cliPath, 'query', '--data-dir', dir, '--smart', 'my_day']);
  const queryParsed = JSON.parse(queryOut.stdout);
  assert.equal(queryParsed.snapshot.tasks.length, 1);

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
