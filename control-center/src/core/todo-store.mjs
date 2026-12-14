import crypto from 'node:crypto';
import fsSync from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  addDaysToIsoDate,
  computeNextRecurrenceDate,
  formatDueLabel,
  parseIsoDateParts,
  parseTodoQuickInput,
  toLocalIsoDate,
} from './todo-nlp.mjs';

const VALID_STATUSES = new Set(['todo', 'in_progress', 'done']);
const VALID_RECURRENCES = new Set(['none', 'daily', 'weekdays', 'weekly', 'monthly']);
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

function newId(prefix = 'td') {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
}

function normalizePriority(val, fallback = 3) {
  if (val === undefined || val === null || val === '') return fallback;
  const n = Number(val);
  if (!Number.isInteger(n) || n < 1 || n > 4) return fallback;
  return n;
}

function normalizeRecurrence(val, fallback = 'none') {
  const clean = String(val || '').trim().toLowerCase();
  return VALID_RECURRENCES.has(clean) ? clean : fallback;
}

function normalizeStatus(val, fallback = 'todo') {
  const clean = String(val || '').trim().toLowerCase();
  return VALID_STATUSES.has(clean) ? clean : fallback;
}

function normalizeTags(rawTags) {
  const arr = Array.isArray(rawTags)
    ? rawTags
    : typeof rawTags === 'string'
      ? rawTags.split(/[\s,;]+/)
      : [];
  const out = [];
  const seen = new Set();
  for (const item of arr) {
    const clean = String(item || '')
      .trim()
      .replace(/^#+/, '')
      .toLowerCase();
    if (!clean || clean.length > 32 || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
    if (out.length >= 10) break;
  }
  return out;
}

function normalizeColor(val, fallback = '#38bdf8') {
  const clean = String(val || '').trim();
  return HEX_COLOR_RE.test(clean) ? clean.toLowerCase() : fallback;
}

function normalizeNullableDate(val) {
  if (val === undefined) return undefined;
  const clean = String(val || '').trim();
  if (!clean) return null;
  if (!parseIsoDateParts(clean)) {
    throw new Error(`TODO_INVALID_DUE_DATE:${clean}`);
  }
  return clean;
}

function normalizeNullableTime(val) {
  if (val === undefined) return undefined;
  const clean = String(val || '').trim();
  if (!clean) return null;
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(clean);
  if (!m) {
    throw new Error(`TODO_INVALID_DUE_TIME:${clean}`);
  }
  return `${m[1]}:${m[2]}`;
}

function buildFtsMatchQuery(rawSearch) {
  const words = String(rawSearch || '')
    .replace(/[^\p{L}\p{N}_]+/gu, ' ')
    .trim()
    .split(/\s+/)
    .filter((w) => w.length >= 1)
    .slice(0, 8);
  if (words.length === 0) return null;
  return words.map((w) => `"${w}"*`).join(' ');
}

export class TodoStore {
  constructor({ dbPath }) {
    if (!dbPath) throw new Error('TODO_DB_PATH_REQUIRED');
    this.dbPath = dbPath;
    fsSync.mkdirSync(path.dirname(dbPath), { recursive: true });
    this.db = new DatabaseSync(dbPath);
    this._initSchema();
  }

  _initSchema() {
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA foreign_keys = ON;
      PRAGMA busy_timeout = 5000;

      CREATE TABLE IF NOT EXISTS todo_lists (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        icon TEXT NOT NULL DEFAULT '📋',
        color TEXT NOT NULL DEFAULT '#38bdf8',
        sort_order INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS todo_tasks (
        id TEXT PRIMARY KEY,
        list_id TEXT NULL REFERENCES todo_lists(id) ON DELETE SET NULL,
        title TEXT NOT NULL,
        notes TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'todo',
        priority INTEGER NOT NULL DEFAULT 3,
        important INTEGER NOT NULL DEFAULT 0,
        in_my_day INTEGER NOT NULL DEFAULT 0,
        my_day_date TEXT NULL,
        due_date TEXT NULL,
        due_time TEXT NULL,
        recurrence TEXT NOT NULL DEFAULT 'none',
        tags_json TEXT NOT NULL DEFAULT '[]',
        estimated_minutes INTEGER NOT NULL DEFAULT 0,
        focus_minutes INTEGER NOT NULL DEFAULT 0,
        sort_order INTEGER NOT NULL DEFAULT 0,
        completed_at TEXT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS todo_steps (
        id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL REFERENCES todo_tasks(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        completed INTEGER NOT NULL DEFAULT 0,
        sort_order INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS todo_focus_sessions (
        id TEXT PRIMARY KEY,
        task_id TEXT NULL REFERENCES todo_tasks(id) ON DELETE SET NULL,
        mode TEXT NOT NULL DEFAULT 'pomodoro',
        minutes INTEGER NOT NULL,
        completed_at TEXT NOT NULL
      );

      CREATE VIRTUAL TABLE IF NOT EXISTS todo_fts USING fts5(
        task_id UNINDEXED,
        title,
        notes,
        tags,
        steps,
        tokenize = 'unicode61'
      );

      CREATE TABLE IF NOT EXISTS todo_undo_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        action_type TEXT NOT NULL,
        label TEXT NOT NULL,
        snapshot_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_todo_tasks_list_id ON todo_tasks(list_id);
      CREATE INDEX IF NOT EXISTS idx_todo_tasks_status ON todo_tasks(status);
      CREATE INDEX IF NOT EXISTS idx_todo_tasks_due_date ON todo_tasks(due_date);
      CREATE INDEX IF NOT EXISTS idx_todo_steps_task_id ON todo_steps(task_id);
    `);

    const listCount = this.db.prepare('SELECT COUNT(*) AS cnt FROM todo_lists').get().cnt;
    const taskCount = this.db.prepare('SELECT COUNT(*) AS cnt FROM todo_tasks').get().cnt;
    if (listCount === 0 && taskCount === 0) {
      const nowIso = new Date().toISOString();
      const ins = this.db.prepare(`
        INSERT INTO todo_lists (id, name, icon, color, sort_order, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `);
      ins.run('ideas', 'Идеи и заметки', '💡', '#f59e0b', 1, nowIso, nowIso);
      ins.run('work', 'Рабочие задачи', '⚡', '#38bdf8', 2, nowIso, nowIso);
    }
  }

  _withTx(fn) {
    this.db.exec('BEGIN');
    try {
      const res = fn();
      this.db.exec('COMMIT');
      return res;
    } catch (err) {
      try {
        this.db.exec('ROLLBACK');
      } catch {}
      throw err;
    }
  }

  syncFts(taskId) {
    this.db.prepare('DELETE FROM todo_fts WHERE task_id = ?').run(taskId);
    const task = this.db.prepare('SELECT id, title, notes, tags_json FROM todo_tasks WHERE id = ?').get(taskId);
    if (!task) return;
    let tags = '';
    try {
      tags = JSON.parse(task.tags_json || '[]').join(' ');
    } catch {
      tags = '';
    }
    const steps = this.db
      .prepare('SELECT title FROM todo_steps WHERE task_id = ? ORDER BY sort_order ASC, created_at ASC')
      .all(taskId)
      .map((s) => s.title)
      .join(' ');

    this.db
      .prepare('INSERT INTO todo_fts (task_id, title, notes, tags, steps) VALUES (?, ?, ?, ?, ?)')
      .run(task.id, task.title, task.notes || '', tags, steps);
  }

  pushUndo(actionType, label, snapshot) {
    this.db
      .prepare('INSERT INTO todo_undo_log (action_type, label, snapshot_json, created_at) VALUES (?, ?, ?, ?)')
      .run(actionType, label, JSON.stringify(snapshot), new Date().toISOString());
    this.db
      .prepare('DELETE FROM todo_undo_log WHERE id NOT IN (SELECT id FROM todo_undo_log ORDER BY id DESC LIMIT 30)')
      .run();
  }

  _hydrateTasks(rows, today = toLocalIsoDate()) {
    if (!rows || rows.length === 0) return [];
    const stepsByTask = new Map();
    const stepRows = this.db
      .prepare('SELECT id, task_id, title, completed, sort_order, created_at FROM todo_steps ORDER BY sort_order ASC, created_at ASC')
      .all();
    for (const s of stepRows) {
      if (!stepsByTask.has(s.task_id)) stepsByTask.set(s.task_id, []);
      stepsByTask.get(s.task_id).push({
        id: s.id,
        taskId: s.task_id,
        title: s.title,
        completed: Boolean(s.completed),
        sortOrder: s.sort_order,
        createdAt: s.created_at,
      });
    }

    const nowDate = parseIsoDateParts(today)?.date || new Date();
    return rows.map((row) => {
      let tags = [];
      try {
        tags = JSON.parse(row.tags_json || '[]');
      } catch {
        tags = [];
      }
      const inMyDayToday = Boolean(row.in_my_day) && row.my_day_date === today;
      return {
        id: row.id,
        listId: row.list_id || null,
        title: row.title,
        notes: row.notes || '',
        status: row.status,
        priority: row.priority,
        important: Boolean(row.important),
        inMyDay: inMyDayToday,
        myDayDate: row.my_day_date || null,
        dueDate: row.due_date || null,
        dueTime: row.due_time || null,
        dueMeta: formatDueLabel(row.due_date, nowDate),
        recurrence: row.recurrence || 'none',
        tags,
        estimatedMinutes: row.estimated_minutes || 0,
        focusMinutes: row.focus_minutes || 0,
        sortOrder: row.sort_order || 0,
        completedAt: row.completed_at || null,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        steps: stepsByTask.get(row.id) || [],
      };
    });
  }

  getTask(id) {
    const row = this.db.prepare('SELECT * FROM todo_tasks WHERE id = ?').get(id);
    if (!row) return null;
    return this._hydrateTasks([row])[0];
  }

  _searchMatchingTaskIds(searchText) {
    const clean = String(searchText || '').trim();
    if (!clean) return null;

    const matchedIds = new Set();
    const ftsQuery = buildFtsMatchQuery(clean);
    if (ftsQuery) {
      try {
        const ftsRows = this.db
          .prepare('SELECT task_id FROM todo_fts WHERE todo_fts MATCH ?')
          .all(ftsQuery);
        for (const r of ftsRows) matchedIds.add(r.task_id);
      } catch {}
    }

    if (matchedIds.size === 0) {
      const needle = `%${clean.toLowerCase()}%`;
      const likeTaskRows = this.db
        .prepare(`
          SELECT id FROM todo_tasks
          WHERE LOWER(title) LIKE ? OR LOWER(notes) LIKE ? OR LOWER(tags_json) LIKE ?
        `)
        .all(needle, needle, needle);
      for (const r of likeTaskRows) matchedIds.add(r.id);

      const likeStepRows = this.db
        .prepare('SELECT DISTINCT task_id FROM todo_steps WHERE LOWER(title) LIKE ?')
        .all(needle);
      for (const r of likeStepRows) matchedIds.add(r.task_id);
    }

    return matchedIds;
  }

  query({
    smartList = 'my_day',
    listId = null,
    search = '',
    tag = '',
    priority = 0,
    includeCompleted = true,
    today = toLocalIsoDate(),
  } = {}) {
    const allRows = this.db
      .prepare('SELECT * FROM todo_tasks ORDER BY sort_order ASC, priority ASC, updated_at DESC')
      .all();
    const allTasks = this._hydrateTasks(allRows, today);
    const lists = this.db
      .prepare('SELECT id, name, icon, color, sort_order, created_at, updated_at FROM todo_lists ORDER BY sort_order ASC, created_at ASC')
      .all()
      .map((l) => ({
        id: l.id,
        name: l.name,
        icon: l.icon,
        color: l.color,
        sortOrder: l.sort_order,
        createdAt: l.created_at,
        updatedAt: l.updated_at,
      }));

    // Counts across open tasks (except completed count)
    const counts = {
      my_day: 0,
      inbox: 0,
      important: 0,
      planned: 0,
      overdue: 0,
      all: 0,
      completed: 0,
      byList: {},
    };
    const tagMap = new Map();

    for (const l of lists) {
      counts.byList[l.id] = 0;
    }

    for (const t of allTasks) {
      for (const tg of t.tags) {
        if (t.status !== 'done') {
          tagMap.set(tg, (tagMap.get(tg) || 0) + 1);
        }
      }
      if (t.status === 'done') {
        counts.completed += 1;
        continue;
      }
      counts.all += 1;
      if (t.inMyDay) counts.my_day += 1;
      if (!t.listId) counts.inbox += 1;
      if (t.important) counts.important += 1;
      if (t.dueDate) {
        counts.planned += 1;
        if (t.dueDate < today) counts.overdue += 1;
      }
      if (t.listId) {
        counts.byList[t.listId] = (counts.byList[t.listId] || 0) + 1;
      }
    }

    const tags = [...tagMap.entries()]
      .map(([name, count]) => ({ tag: name, count }))
      .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));

    const cleanSearch = String(search || '').trim();
    const matchedSearchIds = cleanSearch ? this._searchMatchingTaskIds(cleanSearch) : null;
    const cleanTag = String(tag || '').trim().replace(/^#+/, '').toLowerCase();
    const cleanPriority = normalizePriority(priority, 0);
    const activeListId = listId && String(listId).trim() ? String(listId).trim() : null;

    const filtered = allTasks.filter((t) => {
      if (matchedSearchIds && !matchedSearchIds.has(t.id)) return false;
      if (cleanTag && !t.tags.includes(cleanTag)) return false;
      if (cleanPriority > 0 && t.priority !== cleanPriority) return false;
      if (!includeCompleted && t.status === 'done') return false;

      if (activeListId) {
        return t.listId === activeListId;
      }
      switch (smartList) {
        case 'my_day':
          return t.inMyDay || (t.dueDate === today && t.status !== 'done');
        case 'inbox':
          return !t.listId;
        case 'important':
          return t.important;
        case 'planned':
          return Boolean(t.dueDate);
        case 'completed':
          return t.status === 'done';
        case 'all':
        default:
          return true;
      }
    });

    // Sort open tasks cleanly: status order -> priority -> dueDate -> sortOrder
    const statusWeight = { in_progress: 0, todo: 1, done: 2 };
    filtered.sort((a, b) => {
      const sw = (statusWeight[a.status] ?? 1) - (statusWeight[b.status] ?? 1);
      if (sw !== 0) return sw;
      if (a.status !== 'done') {
        if (a.important !== b.important) return a.important ? -1 : 1;
        if (a.priority !== b.priority) return a.priority - b.priority;
        if (a.dueDate && b.dueDate && a.dueDate !== b.dueDate) return a.dueDate.localeCompare(b.dueDate);
        if (a.dueDate && !b.dueDate) return -1;
        if (!a.dueDate && b.dueDate) return 1;
      }
      return b.updatedAt.localeCompare(a.updatedAt);
    });

    // My Day Suggestions: incomplete tasks not currently in My Day & not due today
    const suggestions = allTasks
      .filter((t) => t.status !== 'done' && !t.inMyDay && t.dueDate !== today)
      .sort((a, b) => {
        const aOverdue = a.dueDate && a.dueDate < today ? 1 : 0;
        const bOverdue = b.dueDate && b.dueDate < today ? 1 : 0;
        if (aOverdue !== bOverdue) return bOverdue - aOverdue;
        if (a.important !== b.important) return a.important ? -1 : 1;
        if (a.priority !== b.priority) return a.priority - b.priority;
        return b.updatedAt.localeCompare(a.updatedAt);
      })
      .slice(0, 8);

    const todayRow = this.db
      .prepare(`
        SELECT COALESCE(SUM(minutes), 0) AS mins, COUNT(*) AS sessions
        FROM todo_focus_sessions
        WHERE substr(completed_at, 1, 10) = ?
      `)
      .get(today);
    const totalRow = this.db
      .prepare('SELECT COALESCE(SUM(minutes), 0) AS mins FROM todo_focus_sessions')
      .get();
    const undoRow = this.db.prepare('SELECT COUNT(*) AS cnt FROM todo_undo_log').get();

    return {
      today,
      lists,
      counts,
      tags,
      tasks: filtered,
      suggestions,
      focusStats: {
        todayMinutes: todayRow?.mins || 0,
        todaySessions: todayRow?.sessions || 0,
        totalMinutes: totalRow?.mins || 0,
      },
      undoCount: undoRow?.cnt || 0,
    };
  }

  createTask(input = {}) {
    const today = input.today || toLocalIsoDate();
    const parsed = input.rawInput ? parseTodoQuickInput(input.rawInput) : null;
    const title = String(input.title || parsed?.title || '').trim();
    if (!title) throw new Error('TODO_TITLE_REQUIRED');

    const id = newId('td');
    const nowIso = new Date().toISOString();
    const rawListId = input.listId !== undefined ? input.listId : null;
    const listId = rawListId && String(rawListId).trim() ? String(rawListId).trim() : null;
    if (listId) {
      const listExists = this.db.prepare('SELECT id FROM todo_lists WHERE id = ?').get(listId);
      if (!listExists) throw new Error(`TODO_LIST_NOT_FOUND:${listId}`);
    }

    const status = normalizeStatus(input.status, 'todo');
    const priority = normalizePriority(input.priority ?? parsed?.priority, 3);
    const important = input.important !== undefined ? Boolean(input.important) : Boolean(parsed?.important);
    const inMyDay = input.inMyDay !== undefined ? Boolean(input.inMyDay) : Boolean(parsed?.inMyDay);
    const dueDate = input.dueDate !== undefined ? normalizeNullableDate(input.dueDate) : (parsed?.dueDate || null);
    const dueTime = input.dueTime !== undefined ? normalizeNullableTime(input.dueTime) : (parsed?.dueTime || null);
    const recurrence = normalizeRecurrence(input.recurrence ?? parsed?.recurrence, 'none');
    const tags = normalizeTags([...(parsed?.tags || []), ...(Array.isArray(input.tags) ? input.tags : [])]);
    const estimatedMinutes = Math.max(
      0,
      Math.min(1440, Math.round(Number(input.estimatedMinutes ?? parsed?.estimatedMinutes ?? 0) || 0)),
    );
    const notes = String(input.notes || '').slice(0, 16000);
    const completedAt = status === 'done' ? nowIso : null;

    this._withTx(() => {
      this.db
        .prepare(`
          INSERT INTO todo_tasks (
            id, list_id, title, notes, status, priority, important, in_my_day, my_day_date,
            due_date, due_time, recurrence, tags_json, estimated_minutes, focus_minutes,
            sort_order, completed_at, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `)
        .run(
          id,
          listId,
          title.slice(0, 300),
          notes,
          status,
          priority,
          important ? 1 : 0,
          inMyDay ? 1 : 0,
          inMyDay ? today : null,
          dueDate,
          dueTime,
          recurrence,
          JSON.stringify(tags),
          estimatedMinutes,
          0,
          Number(input.sortOrder) || 0,
          completedAt,
          nowIso,
          nowIso,
        );
      this.syncFts(id);
      this.pushUndo('delete_task', `Создана задача: ${title.slice(0, 40)}`, { taskId: id });
    });

    return this.getTask(id);
  }

  updateTask(id, patch = {}) {
    const existingRow = this.db.prepare('SELECT * FROM todo_tasks WHERE id = ?').get(id);
    if (!existingRow) throw new Error(`TODO_TASK_NOT_FOUND:${id}`);

    const today = patch.today || toLocalIsoDate();
    const nowIso = new Date().toISOString();

    const nextTitle = patch.title !== undefined ? String(patch.title || '').trim() : existingRow.title;
    if (!nextTitle) throw new Error('TODO_TITLE_REQUIRED');

    let nextListId = existingRow.list_id;
    if (patch.listId !== undefined) {
      nextListId = patch.listId && String(patch.listId).trim() ? String(patch.listId).trim() : null;
      if (nextListId) {
        const listExists = this.db.prepare('SELECT id FROM todo_lists WHERE id = ?').get(nextListId);
        if (!listExists) throw new Error(`TODO_LIST_NOT_FOUND:${nextListId}`);
      }
    }

    const nextNotes = patch.notes !== undefined ? String(patch.notes || '').slice(0, 16000) : existingRow.notes;
    const nextStatus = patch.status !== undefined ? normalizeStatus(patch.status, existingRow.status) : existingRow.status;
    const nextPriority = patch.priority !== undefined ? normalizePriority(patch.priority, existingRow.priority) : existingRow.priority;
    const nextImportant = patch.important !== undefined ? (patch.important ? 1 : 0) : existingRow.important;

    let nextInMyDay = existingRow.in_my_day;
    let nextMyDayDate = existingRow.my_day_date;
    if (patch.inMyDay !== undefined) {
      nextInMyDay = patch.inMyDay ? 1 : 0;
      nextMyDayDate = patch.inMyDay ? today : null;
    }

    const nextDueDate = patch.dueDate !== undefined ? normalizeNullableDate(patch.dueDate) : existingRow.due_date;
    const nextDueTime = patch.dueTime !== undefined ? normalizeNullableTime(patch.dueTime) : existingRow.due_time;
    const nextRecurrence = patch.recurrence !== undefined ? normalizeRecurrence(patch.recurrence, existingRow.recurrence) : existingRow.recurrence;
    const nextTagsJson = patch.tags !== undefined ? JSON.stringify(normalizeTags(patch.tags)) : existingRow.tags_json;
    const nextEstimated = patch.estimatedMinutes !== undefined
      ? Math.max(0, Math.min(1440, Math.round(Number(patch.estimatedMinutes) || 0)))
      : existingRow.estimated_minutes;
    const nextSortOrder = patch.sortOrder !== undefined ? Math.round(Number(patch.sortOrder) || 0) : existingRow.sort_order;
    const nextCompletedAt = nextStatus === 'done'
      ? (existingRow.completed_at || nowIso)
      : null;

    this._withTx(() => {
      this.pushUndo('update_task', `Изменена задача: ${existingRow.title.slice(0, 40)}`, {
        taskRow: existingRow,
      });
      this.db
        .prepare(`
          UPDATE todo_tasks SET
            list_id = ?, title = ?, notes = ?, status = ?, priority = ?,
            important = ?, in_my_day = ?, my_day_date = ?, due_date = ?, due_time = ?,
            recurrence = ?, tags_json = ?, estimated_minutes = ?, sort_order = ?,
            completed_at = ?, updated_at = ?
          WHERE id = ?
        `)
        .run(
          nextListId,
          nextTitle.slice(0, 300),
          nextNotes,
          nextStatus,
          nextPriority,
          nextImportant,
          nextInMyDay,
          nextMyDayDate,
          nextDueDate,
          nextDueTime,
          nextRecurrence,
          nextTagsJson,
          nextEstimated,
          nextSortOrder,
          nextCompletedAt,
          nowIso,
          id,
        );
      this.syncFts(id);
    });

    return this.getTask(id);
  }

  toggleComplete(id, { today = toLocalIsoDate() } = {}) {
    const existingRow = this.db.prepare('SELECT * FROM todo_tasks WHERE id = ?').get(id);
    if (!existingRow) throw new Error(`TODO_TASK_NOT_FOUND:${id}`);

    const nowIso = new Date().toISOString();
    const markingDone = existingRow.status !== 'done';
    const nextStatus = markingDone ? 'done' : 'todo';
    const nextCompletedAt = markingDone ? nowIso : null;
    let spawnedTaskId = null;

    this._withTx(() => {
      this.db
        .prepare('UPDATE todo_tasks SET status = ?, completed_at = ?, updated_at = ? WHERE id = ?')
        .run(nextStatus, nextCompletedAt, nowIso, id);

      if (markingDone && existingRow.recurrence && existingRow.recurrence !== 'none') {
        const nextDue = computeNextRecurrenceDate(
          existingRow.due_date,
          existingRow.recurrence,
          parseIsoDateParts(today)?.date || new Date(),
        );
        spawnedTaskId = newId('td');
        this.db
          .prepare(`
            INSERT INTO todo_tasks (
              id, list_id, title, notes, status, priority, important, in_my_day, my_day_date,
              due_date, due_time, recurrence, tags_json, estimated_minutes, focus_minutes,
              sort_order, completed_at, created_at, updated_at
            ) VALUES (?, ?, ?, ?, 'todo', ?, ?, 0, NULL, ?, ?, ?, ?, ?, 0, ?, NULL, ?, ?)
          `)
          .run(
            spawnedTaskId,
            existingRow.list_id,
            existingRow.title,
            existingRow.notes,
            existingRow.priority,
            existingRow.important,
            nextDue,
            existingRow.due_time,
            existingRow.recurrence,
            existingRow.tags_json,
            existingRow.estimated_minutes,
            existingRow.sort_order,
            nowIso,
            nowIso,
          );

        const existingSteps = this.db
          .prepare('SELECT title, sort_order FROM todo_steps WHERE task_id = ? ORDER BY sort_order ASC, created_at ASC')
          .all(id);
        const insStep = this.db.prepare(`
          INSERT INTO todo_steps (id, task_id, title, completed, sort_order, created_at)
          VALUES (?, ?, ?, 0, ?, ?)
        `);
        for (const st of existingSteps) {
          insStep.run(newId('st'), spawnedTaskId, st.title, st.sort_order, nowIso);
        }
        this.syncFts(spawnedTaskId);
      }

      this.pushUndo(
        'toggle_complete',
        `${markingDone ? 'Выполнена' : 'Возвращена'} задача: ${existingRow.title.slice(0, 35)}`,
        {
          taskId: id,
          prevStatus: existingRow.status,
          prevCompletedAt: existingRow.completed_at,
          spawnedTaskId,
        },
      );
    });

    return {
      task: this.getTask(id),
      nextRecurringTask: spawnedTaskId ? this.getTask(spawnedTaskId) : null,
    };
  }

  deleteTask(id) {
    const existingRow = this.db.prepare('SELECT * FROM todo_tasks WHERE id = ?').get(id);
    if (!existingRow) throw new Error(`TODO_TASK_NOT_FOUND:${id}`);
    const stepRows = this.db
      .prepare('SELECT * FROM todo_steps WHERE task_id = ? ORDER BY sort_order ASC, created_at ASC')
      .all(id);

    this._withTx(() => {
      this.pushUndo('restore_task', `Удалена задача: ${existingRow.title.slice(0, 40)}`, {
        taskRow: existingRow,
        stepRows,
      });
      this.db.prepare('DELETE FROM todo_fts WHERE task_id = ?').run(id);
      this.db.prepare('DELETE FROM todo_tasks WHERE id = ?').run(id);
    });

    return { deletedId: id };
  }

  addStep(taskId, title) {
    const clean = String(title || '').trim();
    if (!clean) throw new Error('TODO_STEP_TITLE_REQUIRED');
    const task = this.db.prepare('SELECT id, title FROM todo_tasks WHERE id = ?').get(taskId);
    if (!task) throw new Error(`TODO_TASK_NOT_FOUND:${taskId}`);

    const stepId = newId('st');
    const nowIso = new Date().toISOString();
    const maxSort = this.db
      .prepare('SELECT COALESCE(MAX(sort_order), 0) AS max_so FROM todo_steps WHERE task_id = ?')
      .get(taskId).max_so;

    this._withTx(() => {
      this.db
        .prepare('INSERT INTO todo_steps (id, task_id, title, completed, sort_order, created_at) VALUES (?, ?, ?, 0, ?, ?)')
        .run(stepId, taskId, clean.slice(0, 240), maxSort + 1, nowIso);
      this.db.prepare('UPDATE todo_tasks SET updated_at = ? WHERE id = ?').run(nowIso, taskId);
      this.syncFts(taskId);
      this.pushUndo('step_delete', `Добавлен шаг: ${clean.slice(0, 35)}`, { stepId, taskId });
    });

    return this.getTask(taskId);
  }

  toggleStep(stepId) {
    const step = this.db.prepare('SELECT * FROM todo_steps WHERE id = ?').get(stepId);
    if (!step) throw new Error(`TODO_STEP_NOT_FOUND:${stepId}`);

    const nextCompleted = step.completed ? 0 : 1;
    const nowIso = new Date().toISOString();
    this._withTx(() => {
      this.db.prepare('UPDATE todo_steps SET completed = ? WHERE id = ?').run(nextCompleted, stepId);
      this.db.prepare('UPDATE todo_tasks SET updated_at = ? WHERE id = ?').run(nowIso, step.task_id);
      this.pushUndo('step_toggle', `Шаг: ${step.title.slice(0, 35)}`, {
        stepId,
        taskId: step.task_id,
        prevCompleted: step.completed,
      });
    });

    return this.getTask(step.task_id);
  }

  deleteStep(stepId) {
    const step = this.db.prepare('SELECT * FROM todo_steps WHERE id = ?').get(stepId);
    if (!step) throw new Error(`TODO_STEP_NOT_FOUND:${stepId}`);
    const nowIso = new Date().toISOString();

    this._withTx(() => {
      this.pushUndo('step_restore', `Удалён шаг: ${step.title.slice(0, 35)}`, { stepRow: step });
      this.db.prepare('DELETE FROM todo_steps WHERE id = ?').run(stepId);
      this.db.prepare('UPDATE todo_tasks SET updated_at = ? WHERE id = ?').run(nowIso, step.task_id);
      this.syncFts(step.task_id);
    });

    return this.getTask(step.task_id);
  }

  createList({ name, icon = '📋', color = '#38bdf8' } = {}) {
    const cleanName = String(name || '').trim();
    if (!cleanName) throw new Error('TODO_LIST_NAME_REQUIRED');
    const id = newId('lst');
    const nowIso = new Date().toISOString();
    const maxSort = this.db.prepare('SELECT COALESCE(MAX(sort_order), 0) AS max_so FROM todo_lists').get().max_so;
    const cleanIcon = String(icon || '📋').trim().slice(0, 8) || '📋';
    const cleanColor = normalizeColor(color, '#38bdf8');

    this.db
      .prepare('INSERT INTO todo_lists (id, name, icon, color, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(id, cleanName.slice(0, 80), cleanIcon, cleanColor, maxSort + 1, nowIso, nowIso);

    return this.db.prepare('SELECT * FROM todo_lists WHERE id = ?').get(id);
  }

  updateList(id, { name, icon, color } = {}) {
    const existing = this.db.prepare('SELECT * FROM todo_lists WHERE id = ?').get(id);
    if (!existing) throw new Error(`TODO_LIST_NOT_FOUND:${id}`);
    const cleanName = name !== undefined ? String(name || '').trim() : existing.name;
    if (!cleanName) throw new Error('TODO_LIST_NAME_REQUIRED');
    const cleanIcon = icon !== undefined ? (String(icon || '').trim().slice(0, 8) || existing.icon) : existing.icon;
    const cleanColor = color !== undefined ? normalizeColor(color, existing.color) : existing.color;
    const nowIso = new Date().toISOString();

    this.db
      .prepare('UPDATE todo_lists SET name = ?, icon = ?, color = ?, updated_at = ? WHERE id = ?')
      .run(cleanName.slice(0, 80), cleanIcon, cleanColor, nowIso, id);

    return this.db.prepare('SELECT * FROM todo_lists WHERE id = ?').get(id);
  }

  deleteList(id) {
    const existing = this.db.prepare('SELECT * FROM todo_lists WHERE id = ?').get(id);
    if (!existing) throw new Error(`TODO_LIST_NOT_FOUND:${id}`);
    this._withTx(() => {
      this.db.prepare('UPDATE todo_tasks SET list_id = NULL WHERE list_id = ?').run(id);
      this.db.prepare('DELETE FROM todo_lists WHERE id = ?').run(id);
    });
    return { deletedId: id };
  }

  logFocusSession({ taskId = null, mode = 'pomodoro', minutes = 25 } = {}) {
    const mins = Math.max(1, Math.min(240, Math.round(Number(minutes) || 25)));
    const cleanMode = ['pomodoro', 'short_break', 'long_break', 'deep_work'].includes(mode) ? mode : 'pomodoro';
    const cleanTaskId = taskId && String(taskId).trim() ? String(taskId).trim() : null;
    if (cleanTaskId) {
      const exists = this.db.prepare('SELECT id FROM todo_tasks WHERE id = ?').get(cleanTaskId);
      if (!exists) throw new Error(`TODO_TASK_NOT_FOUND:${cleanTaskId}`);
    }
    const id = newId('foc');
    const nowIso = new Date().toISOString();

    this._withTx(() => {
      this.db
        .prepare('INSERT INTO todo_focus_sessions (id, task_id, mode, minutes, completed_at) VALUES (?, ?, ?, ?, ?)')
        .run(id, cleanTaskId, cleanMode, mins, nowIso);
      if (cleanTaskId && (cleanMode === 'pomodoro' || cleanMode === 'deep_work')) {
        this.db
          .prepare('UPDATE todo_tasks SET focus_minutes = focus_minutes + ?, updated_at = ? WHERE id = ?')
          .run(mins, nowIso, cleanTaskId);
      }
    });

    return { id, taskId: cleanTaskId, mode: cleanMode, minutes: mins, completedAt: nowIso };
  }

  undo() {
    const entry = this.db
      .prepare('SELECT id, action_type, label, snapshot_json FROM todo_undo_log ORDER BY id DESC LIMIT 1')
      .get();
    if (!entry) return { undone: false };

    let snap = {};
    try {
      snap = JSON.parse(entry.snapshot_json || '{}');
    } catch {
      snap = {};
    }

    this._withTx(() => {
      if (entry.action_type === 'delete_task' && snap.taskId) {
        this.db.prepare('DELETE FROM todo_fts WHERE task_id = ?').run(snap.taskId);
        this.db.prepare('DELETE FROM todo_tasks WHERE id = ?').run(snap.taskId);
      } else if (entry.action_type === 'restore_task' && snap.taskRow) {
        const r = snap.taskRow;
        const safeListId = r.list_id && this.db.prepare('SELECT id FROM todo_lists WHERE id = ?').get(r.list_id) ? r.list_id : null;
        this.db
          .prepare(`
            INSERT OR REPLACE INTO todo_tasks (
              id, list_id, title, notes, status, priority, important, in_my_day, my_day_date,
              due_date, due_time, recurrence, tags_json, estimated_minutes, focus_minutes,
              sort_order, completed_at, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `)
          .run(
            r.id, safeListId, r.title, r.notes, r.status, r.priority, r.important,
            r.in_my_day, r.my_day_date, r.due_date, r.due_time, r.recurrence,
            r.tags_json, r.estimated_minutes, r.focus_minutes, r.sort_order,
            r.completed_at, r.created_at, new Date().toISOString(),
          );
        const insStep = this.db.prepare(`
          INSERT OR REPLACE INTO todo_steps (id, task_id, title, completed, sort_order, created_at)
          VALUES (?, ?, ?, ?, ?, ?)
        `);
        for (const s of snap.stepRows || []) {
          insStep.run(s.id, s.task_id, s.title, s.completed, s.sort_order, s.created_at);
        }
        this.syncFts(r.id);
      } else if (entry.action_type === 'update_task' && snap.taskRow) {
        const r = snap.taskRow;
        const safeListId = r.list_id && this.db.prepare('SELECT id FROM todo_lists WHERE id = ?').get(r.list_id) ? r.list_id : null;
        this.db
          .prepare(`
            UPDATE todo_tasks SET
              list_id = ?, title = ?, notes = ?, status = ?, priority = ?,
              important = ?, in_my_day = ?, my_day_date = ?, due_date = ?, due_time = ?,
              recurrence = ?, tags_json = ?, estimated_minutes = ?, sort_order = ?,
              completed_at = ?, updated_at = ?
            WHERE id = ?
          `)
          .run(
            safeListId, r.title, r.notes, r.status, r.priority, r.important,
            r.in_my_day, r.my_day_date, r.due_date, r.due_time, r.recurrence,
            r.tags_json, r.estimated_minutes, r.sort_order, r.completed_at,
            new Date().toISOString(), r.id,
          );
        this.syncFts(r.id);
      } else if (entry.action_type === 'toggle_complete' && snap.taskId) {
        this.db
          .prepare('UPDATE todo_tasks SET status = ?, completed_at = ?, updated_at = ? WHERE id = ?')
          .run(snap.prevStatus || 'todo', snap.prevCompletedAt || null, new Date().toISOString(), snap.taskId);
        if (snap.spawnedTaskId) {
          this.db.prepare('DELETE FROM todo_fts WHERE task_id = ?').run(snap.spawnedTaskId);
          this.db.prepare('DELETE FROM todo_tasks WHERE id = ?').run(snap.spawnedTaskId);
        }
      } else if (entry.action_type === 'step_delete' && snap.stepId) {
        this.db.prepare('DELETE FROM todo_steps WHERE id = ?').run(snap.stepId);
        if (snap.taskId) this.syncFts(snap.taskId);
      } else if (entry.action_type === 'step_toggle' && snap.stepId) {
        this.db.prepare('UPDATE todo_steps SET completed = ? WHERE id = ?').run(snap.prevCompleted ? 1 : 0, snap.stepId);
      } else if (entry.action_type === 'step_restore' && snap.stepRow) {
        const s = snap.stepRow;
        if (this.db.prepare('SELECT id FROM todo_tasks WHERE id = ?').get(s.task_id)) {
          this.db
            .prepare('INSERT OR REPLACE INTO todo_steps (id, task_id, title, completed, sort_order, created_at) VALUES (?, ?, ?, ?, ?, ?)')
            .run(s.id, s.task_id, s.title, s.completed, s.sort_order, s.created_at);
          this.syncFts(s.task_id);
        }
      }
      this.db.prepare('DELETE FROM todo_undo_log WHERE id = ?').run(entry.id);
    });

    return { undone: true, actionType: entry.action_type, label: entry.label };
  }

  exportJson() {
    const snap = this.query({ smartList: 'all', includeCompleted: true });
    return {
      schemaVersion: 1,
      exportedAtUtc: new Date().toISOString(),
      lists: snap.lists,
      tasks: snap.tasks,
      focusStats: snap.focusStats,
    };
  }

  exportMarkdown() {
    const snap = this.query({ smartList: 'all', includeCompleted: true });
    const listNameById = new Map(snap.lists.map((l) => [l.id, `${l.icon} ${l.name}`]));
    const groups = new Map([['__inbox__', '📥 Входящие и идеи']]);
    for (const l of snap.lists) groups.set(l.id, `${l.icon} ${l.name}`);

    const lines = [
      `# Планировщик и Идеи DF Control Center`,
      ``,
      `Экспорт: ${new Date().toISOString()} · Всего задач: ${snap.tasks.length} · Фокус сегодня: ${snap.focusStats.todayMinutes} мин`,
      ``,
    ];

    for (const [gid, heading] of groups.entries()) {
      const subset = snap.tasks.filter((t) => (gid === '__inbox__' ? !t.listId : t.listId === gid));
      if (subset.length === 0) continue;
      lines.push(`## ${heading}`, ``);
      for (const t of subset) {
        const mark = t.status === 'done' ? 'x' : ' ';
        const meta = [
          `P${t.priority}`,
          t.important ? '★' : '',
          t.inMyDay ? '☀ Мой день' : '',
          t.dueDate ? `📅 ${t.dueDate}${t.dueTime ? ` ${t.dueTime}` : ''}` : '',
          t.recurrence !== 'none' ? `🔁 ${t.recurrence}` : '',
          t.tags.length ? t.tags.map((x) => `#${x}`).join(' ') : '',
        ].filter(Boolean).join(' · ');
        lines.push(`- [${mark}] **${t.title}**${meta ? ` (${meta})` : ''}`);
        for (const s of t.steps) {
          lines.push(`  - [${s.completed ? 'x' : ' '}] ${s.title}`);
        }
        if (t.notes) {
          lines.push(`  > ${t.notes.replace(/\r?\n/g, '\n  > ')}`);
        }
      }
      lines.push('');
    }
    return lines.join('\n');
  }

  formatDfIdea(taskId) {
    const task = this.getTask(taskId);
    if (!task) throw new Error(`TODO_TASK_NOT_FOUND:${taskId}`);
    const stepsMd = task.steps.length > 0
      ? task.steps.map((s) => `- [${s.completed ? 'x' : ' '}] ${s.title}`).join('\n')
      : '- [ ] Определить точные критерии приёмки и шаги';
    const tagsLine = task.tags.length ? task.tags.map((t) => `#${t}`).join(' ') : '#idea';
    const kbText = [
      `Задача/идея из планировщика DF Control Center (${task.id}).`,
      `Приоритет: P${task.priority}${task.important ? ' (Важно)' : ''}. Теги: ${tagsLine}.`,
      task.dueDate ? `Срок: ${task.dueDate}${task.dueTime ? ` ${task.dueTime}` : ''}.` : '',
      task.notes ? `\nЗаметки:\n${task.notes}` : '',
      task.steps.length ? `\nШаги:\n${stepsMd}` : '',
    ].filter(Boolean).join('\n');

    const taskCardMarkdown = [
      `# T-XXX — ${task.title}`,
      ``,
      `Статус: open`,
      ``,
      `## Контекст`,
      ``,
      task.notes || `Перенесено из личного планировщика идей (источник: \`${task.id}\`, приоритет: \`P${task.priority}\`, теги: ${tagsLine}).`,
      ``,
      `## Зона файлов`,
      ``,
      `- \`tasks/T-XXX-slug.md\``,
      ``,
      `## Приёмка`,
      ``,
      stepsMd,
      ``,
    ].join('\n');

    return {
      taskId: task.id,
      title: task.title,
      kbDraft: {
        title: task.title.slice(0, 120),
        text: kbText,
        source: 'control-center-todo',
        scope: 'local',
        author: 'operator',
        runtime: 'control-center',
      },
      taskCardMarkdown,
    };
  }

  close() {
    try {
      this.db.close();
    } catch {}
  }
}
