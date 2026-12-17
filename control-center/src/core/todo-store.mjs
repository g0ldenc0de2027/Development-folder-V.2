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
const VALID_SORT_MODES = new Set(['smart', 'due', 'priority', 'newest', 'alpha']);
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

function normalizeSortBy(val) {
  const clean = String(val || '').trim().toLowerCase();
  return VALID_SORT_MODES.has(clean) ? clean : 'smart';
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

function parseTagsJsonSafe(raw) {
  try {
    const parsed = JSON.parse(raw || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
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
    // busy_timeout, synchronous, and foreign_keys are per-connection pragmas in SQLite and MUST run on every open.
    this.db.exec(`
      PRAGMA busy_timeout = 5000;
      PRAGMA synchronous = NORMAL;
      PRAGMA foreign_keys = ON;
    `);

    const uv = Number(this.db.prepare('PRAGMA user_version').get()?.user_version || 0);
    if (uv >= 2) {
      return;
    }

    this.db.exec('PRAGMA journal_mode = WAL;');

    this._withTx(() => {
      const uvLocked = Number(this.db.prepare('PRAGMA user_version').get()?.user_version || 0);
      if (uvLocked >= 2) {
        return;
      }

      this.db.exec(`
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
          completed_at TEXT NOT NULL,
          completed_date TEXT NULL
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
        CREATE INDEX IF NOT EXISTS idx_todo_tasks_my_day ON todo_tasks(in_my_day, my_day_date);
        CREATE INDEX IF NOT EXISTS idx_todo_steps_task_id ON todo_steps(task_id);
        CREATE INDEX IF NOT EXISTS idx_todo_focus_completed ON todo_focus_sessions(completed_at);
      `);

      // Upgrade existing DBs cleanly if v1 table lacked completed_date
      const cols = this.db.prepare('PRAGMA table_info(todo_focus_sessions)').all().map((c) => c.name);
      if (!cols.includes('completed_date')) {
        this.db.exec('ALTER TABLE todo_focus_sessions ADD COLUMN completed_date TEXT NULL;');
      }
      this.db.exec(`
        UPDATE todo_focus_sessions
        SET completed_date = substr(completed_at, 1, 10)
        WHERE completed_date IS NULL;
        CREATE INDEX IF NOT EXISTS idx_todo_focus_completed_date ON todo_focus_sessions(completed_date);
      `);

      const listCount = this.db.prepare('SELECT COUNT(*) AS cnt FROM todo_lists').get().cnt;
      const taskCount = this.db.prepare('SELECT COUNT(*) AS cnt FROM todo_tasks').get().cnt;
      if (listCount === 0 && taskCount === 0) {
        const nowIso = new Date().toISOString();
        const ins = this.db.prepare(`
          INSERT OR IGNORE INTO todo_lists (id, name, icon, color, sort_order, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?)
        `);
        ins.run('ideas', 'Идеи и заметки', '💡', '#f59e0b', 1, nowIso, nowIso);
        ins.run('work', 'Рабочие задачи', '⚡', '#38bdf8', 2, nowIso, nowIso);
      }

      this.db.exec('PRAGMA user_version = 2;');
    });
  }

  _withTx(fn) {
    this.db.exec('BEGIN IMMEDIATE');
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
    const tags = parseTagsJsonSafe(task.tags_json).join(' ');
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

  _fetchStepsMapForTaskIds(taskIds) {
    const stepsByTask = new Map();
    if (!taskIds || taskIds.length === 0) return stepsByTask;
    // Chunk IN (...) safely below SQLite parameter limit
    const CHUNK = 400;
    for (let i = 0; i < taskIds.length; i += CHUNK) {
      const slice = taskIds.slice(i, i + CHUNK);
      const placeholders = slice.map(() => '?').join(',');
      const stepRows = this.db
        .prepare(`SELECT id, task_id, title, completed, sort_order, created_at FROM todo_steps WHERE task_id IN (${placeholders}) ORDER BY sort_order ASC, created_at ASC`)
        .all(...slice);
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
    }
    return stepsByTask;
  }

  _hydrateTasks(rows, today = toLocalIsoDate(), { includeSteps = true } = {}) {
    if (!rows || rows.length === 0) return [];
    const stepsByTask = includeSteps
      ? this._fetchStepsMapForTaskIds(rows.map((r) => r.id))
      : new Map();
    const nowDate = parseIsoDateParts(today)?.date || new Date();

    return rows.map((row) => {
      const tags = row._parsedTags || parseTagsJsonSafe(row.tags_json);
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
    return this._hydrateTasks([row], toLocalIsoDate(), { includeSteps: true })[0];
  }

  _searchMatchingTaskIds(searchText, allRows) {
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

    // Infix Unicode-safe JS fallback (handles Cyrillic case folding cleanly where SQLite LOWER() is ASCII-only)
    if (matchedIds.size === 0) {
      const needle = clean.toLocaleLowerCase('ru-RU');
      const stepRows = this.db.prepare('SELECT task_id, title FROM todo_steps').all();
      const stepsTextByTask = new Map();
      for (const s of stepRows) {
        const prev = stepsTextByTask.get(s.task_id) || '';
        stepsTextByTask.set(s.task_id, prev ? `${prev}\n${s.title}` : s.title);
      }
      for (const row of allRows) {
        const tagsStr = (row._parsedTags || []).join(' ');
        const stepsStr = stepsTextByTask.get(row.id) || '';
        const haystack = `${row.title}\n${row.notes || ''}\n${tagsStr}\n${stepsStr}`.toLocaleLowerCase('ru-RU');
        if (haystack.includes(needle)) {
          matchedIds.add(row.id);
        }
      }
    }

    return matchedIds;
  }

  _computeStreakDays(today) {
    const activityDates = new Set();
    const doneRows = this.db
      .prepare('SELECT completed_at FROM todo_tasks WHERE status = ? AND completed_at IS NOT NULL')
      .all('done');
    for (const r of doneRows) {
      const d = new Date(r.completed_at);
      if (!Number.isNaN(d.getTime())) activityDates.add(toLocalIsoDate(d));
    }
    const focusRows = this.db
      .prepare("SELECT completed_date, completed_at FROM todo_focus_sessions WHERE mode IN ('pomodoro', 'deep_work')")
      .all();
    for (const r of focusRows) {
      if (r.completed_date) {
        activityDates.add(r.completed_date);
      } else if (r.completed_at) {
        const d = new Date(r.completed_at);
        if (!Number.isNaN(d.getTime())) activityDates.add(toLocalIsoDate(d));
      }
    }

    let cursor = today;
    if (!activityDates.has(cursor)) {
      const yesterday = addDaysToIsoDate(today, -1);
      if (!yesterday || !activityDates.has(yesterday)) return 0;
      cursor = yesterday;
    }
    let streak = 0;
    while (cursor && activityDates.has(cursor)) {
      streak += 1;
      cursor = addDaysToIsoDate(cursor, -1);
    }
    return streak;
  }

  query({
    smartList = 'my_day',
    listId = null,
    search = '',
    tag = '',
    priority = 0,
    sortBy = 'smart',
    includeCompleted = true,
    today = toLocalIsoDate(),
  } = {}) {
    const allRows = this.db
      .prepare('SELECT * FROM todo_tasks ORDER BY sort_order ASC, priority ASC, updated_at DESC')
      .all();
    for (const r of allRows) {
      r._parsedTags = parseTagsJsonSafe(r.tags_json);
    }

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
    for (const l of lists) counts.byList[l.id] = 0;

    let completedToday = 0;
    let completedWeek = 0;
    let myDayTotal = 0;
    let myDayDone = 0;
    const weekAgoIso = addDaysToIsoDate(today, -6) || today;

    for (const row of allRows) {
      const isDone = row.status === 'done';
      const inMyDayToday = Boolean(row.in_my_day) && row.my_day_date === today;
      const inMyDayView = inMyDayToday || row.due_date === today;

      if (inMyDayView) {
        myDayTotal += 1;
        if (isDone) myDayDone += 1;
      }

      for (const tg of row._parsedTags) {
        if (!isDone) tagMap.set(tg, (tagMap.get(tg) || 0) + 1);
      }

      if (isDone) {
        counts.completed += 1;
        if (row.completed_at) {
          const cd = new Date(row.completed_at);
          if (!Number.isNaN(cd.getTime())) {
            const cIso = toLocalIsoDate(cd);
            if (cIso === today) completedToday += 1;
            if (cIso >= weekAgoIso && cIso <= today) completedWeek += 1;
          }
        }
        continue;
      }

      counts.all += 1;
      if (inMyDayView) counts.my_day += 1;
      if (!row.list_id) counts.inbox += 1;
      if (row.important) counts.important += 1;
      if (row.due_date) {
        counts.planned += 1;
        if (row.due_date < today) counts.overdue += 1;
      }
      if (row.list_id) {
        counts.byList[row.list_id] = (counts.byList[row.list_id] || 0) + 1;
      }
    }

    const tags = [...tagMap.entries()]
      .map(([name, count]) => ({ tag: name, count }))
      .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));

    const cleanSearch = String(search || '').trim();
    const matchedSearchIds = cleanSearch ? this._searchMatchingTaskIds(cleanSearch, allRows) : null;
    const cleanTag = String(tag || '').trim().replace(/^#+/, '').toLowerCase();
    const cleanPriority = normalizePriority(priority, 0);
    const activeListId = listId && String(listId).trim() ? String(listId).trim() : null;
    const activeSort = normalizeSortBy(sortBy);

    const filteredRows = allRows.filter((row) => {
      if (matchedSearchIds && !matchedSearchIds.has(row.id)) return false;
      if (cleanTag && !row._parsedTags.includes(cleanTag)) return false;
      if (cleanPriority > 0 && row.priority !== cleanPriority) return false;
      if (!includeCompleted && row.status === 'done') return false;

      if (activeListId) return row.list_id === activeListId;
      const inMyDayToday = Boolean(row.in_my_day) && row.my_day_date === today;
      switch (smartList) {
        case 'my_day':
          return inMyDayToday || row.due_date === today;
        case 'inbox':
          return !row.list_id;
        case 'important':
          return Boolean(row.important);
        case 'planned':
          return Boolean(row.due_date);
        case 'completed':
          return row.status === 'done';
        case 'all':
        default:
          return true;
      }
    });

    const suggestionRows = allRows
      .filter((row) => {
        const inMyDayToday = Boolean(row.in_my_day) && row.my_day_date === today;
        return row.status !== 'done' && !inMyDayToday && row.due_date !== today;
      })
      .sort((a, b) => {
        const aOverdue = a.due_date && a.due_date < today ? 1 : 0;
        const bOverdue = b.due_date && b.due_date < today ? 1 : 0;
        if (aOverdue !== bOverdue) return bOverdue - aOverdue;
        if (Boolean(a.important) !== Boolean(b.important)) return a.important ? -1 : 1;
        if (a.priority !== b.priority) return a.priority - b.priority;
        return b.updated_at.localeCompare(a.updated_at);
      })
      .slice(0, 8);

    // Hydrate steps ONLY for the visible slices + suggestions (P1 #14 optimization)
    const hydratedVisible = this._hydrateTasks(filteredRows, today, { includeSteps: true });
    const hydratedSuggestions = this._hydrateTasks(suggestionRows, today, { includeSteps: true });

    const statusWeight = { in_progress: 0, todo: 1, done: 2 };
    hydratedVisible.sort((a, b) => {
      if (activeSort === 'alpha') {
        const sw = (a.status === 'done' ? 1 : 0) - (b.status === 'done' ? 1 : 0);
        if (sw !== 0) return sw;
        return a.title.localeCompare(b.title, 'ru');
      }
      if (activeSort === 'newest') {
        const sw = (a.status === 'done' ? 1 : 0) - (b.status === 'done' ? 1 : 0);
        if (sw !== 0) return sw;
        return b.createdAt.localeCompare(a.createdAt);
      }
      if (activeSort === 'due') {
        const sw = (a.status === 'done' ? 1 : 0) - (b.status === 'done' ? 1 : 0);
        if (sw !== 0) return sw;
        if (a.dueDate && b.dueDate && a.dueDate !== b.dueDate) return a.dueDate.localeCompare(b.dueDate);
        if (a.dueDate && !b.dueDate) return -1;
        if (!a.dueDate && b.dueDate) return 1;
        return a.priority - b.priority;
      }
      if (activeSort === 'priority') {
        const sw = (a.status === 'done' ? 1 : 0) - (b.status === 'done' ? 1 : 0);
        if (sw !== 0) return sw;
        if (a.priority !== b.priority) return a.priority - b.priority;
        return b.updatedAt.localeCompare(a.updatedAt);
      }
      // Default 'smart'
      const sw = (statusWeight[a.status] ?? 1) - (statusWeight[b.status] ?? 1);
      if (sw !== 0) return sw;
      if (a.status !== 'done') {
        if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
        if (a.important !== b.important) return a.important ? -1 : 1;
        if (a.priority !== b.priority) return a.priority - b.priority;
        if (a.dueDate && b.dueDate && a.dueDate !== b.dueDate) return a.dueDate.localeCompare(b.dueDate);
        if (a.dueDate && !b.dueDate) return -1;
        if (!a.dueDate && b.dueDate) return 1;
      }
      return b.updatedAt.localeCompare(a.updatedAt);
    });

    const todayRow = this.db
      .prepare(`
        SELECT COALESCE(SUM(minutes), 0) AS mins, COUNT(*) AS sessions
        FROM todo_focus_sessions
        WHERE completed_date = ? AND mode IN ('pomodoro', 'deep_work')
      `)
      .get(today);
    const totalRow = this.db
      .prepare("SELECT COALESCE(SUM(minutes), 0) AS mins FROM todo_focus_sessions WHERE mode IN ('pomodoro', 'deep_work')")
      .get();
    const undoRow = this.db.prepare('SELECT COUNT(*) AS cnt FROM todo_undo_log').get();

    return {
      today,
      lists,
      counts,
      tags,
      tasks: hydratedVisible,
      suggestions: hydratedSuggestions,
      focusStats: {
        todayMinutes: todayRow?.mins || 0,
        todaySessions: todayRow?.sessions || 0,
        totalMinutes: totalRow?.mins || 0,
      },
      stats: {
        completedToday,
        completedWeek,
        streakDays: this._computeStreakDays(today),
        myDayTotal,
        myDayDone,
        myDayPct: myDayTotal > 0 ? Math.round((myDayDone / myDayTotal) * 100) : 0,
      },
      undoCount: undoRow?.cnt || 0,
    };
  }

  _spawnNextRecurrenceUnlocked(existingRow, todayIso, nowIso) {
    if (!existingRow.recurrence || existingRow.recurrence === 'none') return null;
    const nextDue = computeNextRecurrenceDate(
      existingRow.due_date,
      existingRow.recurrence,
      parseIsoDateParts(todayIso)?.date || new Date(),
    );
    const spawnedTaskId = newId('td');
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
      .all(existingRow.id);
    const insStep = this.db.prepare(`
      INSERT INTO todo_steps (id, task_id, title, completed, sort_order, created_at)
      VALUES (?, ?, ?, 0, ?, ?)
    `);
    for (const st of existingSteps) {
      insStep.run(newId('st'), spawnedTaskId, st.title, st.sort_order, nowIso);
    }
    this.syncFts(spawnedTaskId);
    return spawnedTaskId;
  }

  createTask(input = {}) {
    const today = input.today || toLocalIsoDate();
    const todayDate = parseIsoDateParts(today)?.date || new Date();
    const parsed = input.rawInput ? parseTodoQuickInput(input.rawInput, todayDate) : null;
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
    const explicitPriority = Number(input.priority) > 0 ? input.priority : undefined;
    const priority = normalizePriority(explicitPriority ?? parsed?.priority, 3);
    const important = input.important !== undefined ? Boolean(input.important) : Boolean(parsed?.important);
    const inMyDay = Boolean(input.inMyDay) || Boolean(parsed?.inMyDay);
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
    this._withTx(() => {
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

      let spawnedTaskId = null;
      const transitioningToDone = existingRow.status !== 'done' && nextStatus === 'done';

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

      if (transitioningToDone && nextRecurrence !== 'none') {
        const updatedRow = this.db.prepare('SELECT * FROM todo_tasks WHERE id = ?').get(id);
        spawnedTaskId = this._spawnNextRecurrenceUnlocked(updatedRow, today, nowIso);
      }

      this.pushUndo('update_task', `Изменена задача: ${existingRow.title.slice(0, 40)}`, {
        taskRow: existingRow,
        spawnedTaskId,
      });
    });

    return this.getTask(id);
  }

  toggleComplete(id, { today = toLocalIsoDate() } = {}) {
    let spawnedTaskId = null;
    this._withTx(() => {
      const existingRow = this.db.prepare('SELECT * FROM todo_tasks WHERE id = ?').get(id);
      if (!existingRow) throw new Error(`TODO_TASK_NOT_FOUND:${id}`);

      const nowIso = new Date().toISOString();
      const markingDone = existingRow.status !== 'done';
      const nextStatus = markingDone ? 'done' : 'todo';
      const nextCompletedAt = markingDone ? nowIso : null;

      this.db
        .prepare('UPDATE todo_tasks SET status = ?, completed_at = ?, updated_at = ? WHERE id = ?')
        .run(nextStatus, nextCompletedAt, nowIso, id);

      if (markingDone && existingRow.recurrence && existingRow.recurrence !== 'none') {
        spawnedTaskId = this._spawnNextRecurrenceUnlocked(existingRow, today, nowIso);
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

  bulkAction({ taskIds = [], operation, listId = null, today = toLocalIsoDate() } = {}) {
    let affectedCount = 0;
    this._withTx(() => {
      const nowIso = new Date().toISOString();
      let targetIds = Array.isArray(taskIds) ? [...new Set(taskIds.map((x) => String(x || '').trim()).filter(Boolean))] : [];

      if (operation === 'reschedule_overdue_today') {
        const overdueRows = this.db
          .prepare("SELECT id FROM todo_tasks WHERE status != 'done' AND due_date IS NOT NULL AND due_date < ?")
          .all(today);
        targetIds = overdueRows.map((r) => r.id);
      }

      if (targetIds.length === 0) return;

      if (operation === 'move_list' && listId) {
        const exists = this.db.prepare('SELECT id FROM todo_lists WHERE id = ?').get(listId);
        if (!exists) throw new Error(`TODO_LIST_NOT_FOUND:${listId}`);
      }

      const prevTaskRows = [];
      const prevStepRows = [];
      for (let i = 0; i < targetIds.length; i += 400) {
        const chunk = targetIds.slice(i, i + 400);
        const placeholders = chunk.map(() => '?').join(',');
        prevTaskRows.push(...this.db.prepare(`SELECT * FROM todo_tasks WHERE id IN (${placeholders})`).all(...chunk));
        if (operation === 'delete') {
          prevStepRows.push(...this.db.prepare(`SELECT * FROM todo_steps WHERE task_id IN (${placeholders})`).all(...chunk));
        }
      }
      if (prevTaskRows.length === 0) return;

      const spawnedIds = [];
      for (const r of prevTaskRows) {
        if (operation === 'complete') {
          this.db
            .prepare("UPDATE todo_tasks SET status = 'done', completed_at = ?, updated_at = ? WHERE id = ?")
            .run(r.completed_at || nowIso, nowIso, r.id);
          if (r.status !== 'done' && r.recurrence && r.recurrence !== 'none') {
            const sp = this._spawnNextRecurrenceUnlocked(r, today, nowIso);
            if (sp) spawnedIds.push(sp);
          }
        } else if (operation === 'reopen') {
          this.db
            .prepare("UPDATE todo_tasks SET status = 'todo', completed_at = NULL, updated_at = ? WHERE id = ?")
            .run(nowIso, r.id);
        } else if (operation === 'my_day') {
          this.db
            .prepare('UPDATE todo_tasks SET in_my_day = 1, my_day_date = ?, updated_at = ? WHERE id = ?')
            .run(today, nowIso, r.id);
        } else if (operation === 'important') {
          this.db
            .prepare('UPDATE todo_tasks SET important = 1, updated_at = ? WHERE id = ?')
            .run(nowIso, r.id);
        } else if (operation === 'move_list') {
          const cleanList = listId && String(listId).trim() ? String(listId).trim() : null;
          this.db
            .prepare('UPDATE todo_tasks SET list_id = ?, updated_at = ? WHERE id = ?')
            .run(cleanList, nowIso, r.id);
        } else if (operation === 'reschedule_overdue_today') {
          this.db
            .prepare('UPDATE todo_tasks SET due_date = ?, in_my_day = 1, my_day_date = ?, updated_at = ? WHERE id = ?')
            .run(today, today, nowIso, r.id);
        } else if (operation === 'delete') {
          this.db.prepare('DELETE FROM todo_fts WHERE task_id = ?').run(r.id);
          this.db.prepare('DELETE FROM todo_tasks WHERE id = ?').run(r.id);
        } else {
          throw new Error(`TODO_UNSUPPORTED_BULK_OP:${operation}`);
        }
      }

      affectedCount = prevTaskRows.length;
      this.pushUndo('bulk_restore', `Пакетно (${operation}): ${prevTaskRows.length} зад.`, {
        taskRows: prevTaskRows,
        stepRows: prevStepRows,
        spawnedIds,
      });
    });

    return { affectedCount, operation };
  }

  deleteTask(id) {
    this._withTx(() => {
      const existingRow = this.db.prepare('SELECT * FROM todo_tasks WHERE id = ?').get(id);
      if (!existingRow) throw new Error(`TODO_TASK_NOT_FOUND:${id}`);
      const stepRows = this.db
        .prepare('SELECT * FROM todo_steps WHERE task_id = ? ORDER BY sort_order ASC, created_at ASC')
        .all(id);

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

    this._withTx(() => {
      const task = this.db.prepare('SELECT id, title FROM todo_tasks WHERE id = ?').get(taskId);
      if (!task) throw new Error(`TODO_TASK_NOT_FOUND:${taskId}`);

      const stepId = newId('st');
      const nowIso = new Date().toISOString();
      const maxSort = this.db
        .prepare('SELECT COALESCE(MAX(sort_order), 0) AS max_so FROM todo_steps WHERE task_id = ?')
        .get(taskId).max_so;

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
    let taskId = null;
    this._withTx(() => {
      const step = this.db.prepare('SELECT * FROM todo_steps WHERE id = ?').get(stepId);
      if (!step) throw new Error(`TODO_STEP_NOT_FOUND:${stepId}`);

      taskId = step.task_id;
      const nextCompleted = step.completed ? 0 : 1;
      const nowIso = new Date().toISOString();
      this.db.prepare('UPDATE todo_steps SET completed = ? WHERE id = ?').run(nextCompleted, stepId);
      this.db.prepare('UPDATE todo_tasks SET updated_at = ? WHERE id = ?').run(nowIso, taskId);
      this.pushUndo('step_toggle', `Шаг: ${step.title.slice(0, 35)}`, {
        stepId,
        taskId,
        prevCompleted: step.completed,
      });
    });

    return this.getTask(taskId);
  }

  deleteStep(stepId) {
    let taskId = null;
    this._withTx(() => {
      const step = this.db.prepare('SELECT * FROM todo_steps WHERE id = ?').get(stepId);
      if (!step) throw new Error(`TODO_STEP_NOT_FOUND:${stepId}`);
      taskId = step.task_id;
      const nowIso = new Date().toISOString();

      this.pushUndo('step_restore', `Удалён шаг: ${step.title.slice(0, 35)}`, { stepRow: step });
      this.db.prepare('DELETE FROM todo_steps WHERE id = ?').run(stepId);
      this.db.prepare('UPDATE todo_tasks SET updated_at = ? WHERE id = ?').run(nowIso, taskId);
      this.syncFts(taskId);
    });

    return this.getTask(taskId);
  }

  createList({ name, icon = '📋', color = '#38bdf8' } = {}) {
    const cleanName = String(name || '').trim();
    if (!cleanName) throw new Error('TODO_LIST_NAME_REQUIRED');
    const id = newId('lst');
    const nowIso = new Date().toISOString();
    const cleanIcon = String(icon || '📋').trim().slice(0, 8) || '📋';
    const cleanColor = normalizeColor(color, '#38bdf8');

    this._withTx(() => {
      const maxSort = this.db.prepare('SELECT COALESCE(MAX(sort_order), 0) AS max_so FROM todo_lists').get().max_so;
      this.db
        .prepare('INSERT INTO todo_lists (id, name, icon, color, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(id, cleanName.slice(0, 80), cleanIcon, cleanColor, maxSort + 1, nowIso, nowIso);
    });

    return this.db.prepare('SELECT * FROM todo_lists WHERE id = ?').get(id);
  }

  updateList(id, { name, icon, color } = {}) {
    this._withTx(() => {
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
    });

    return this.db.prepare('SELECT * FROM todo_lists WHERE id = ?').get(id);
  }

  deleteList(id) {
    this._withTx(() => {
      const existing = this.db.prepare('SELECT * FROM todo_lists WHERE id = ?').get(id);
      if (!existing) throw new Error(`TODO_LIST_NOT_FOUND:${id}`);
      const assignedTaskIds = this.db.prepare('SELECT id FROM todo_tasks WHERE list_id = ?').all(id).map((r) => r.id);

      this.pushUndo('restore_list', `Удалён список: ${existing.name.slice(0, 35)}`, {
        listRow: existing,
        taskIds: assignedTaskIds,
      });
      this.db.prepare('UPDATE todo_tasks SET list_id = NULL WHERE list_id = ?').run(id);
      this.db.prepare('DELETE FROM todo_lists WHERE id = ?').run(id);
    });
    return { deletedId: id };
  }

  logFocusSession({ taskId = null, mode = 'pomodoro', minutes = 25, today = toLocalIsoDate() } = {}) {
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
        .prepare('INSERT INTO todo_focus_sessions (id, task_id, mode, minutes, completed_at, completed_date) VALUES (?, ?, ?, ?, ?, ?)')
        .run(id, cleanTaskId, cleanMode, mins, nowIso, today);
      if (cleanTaskId && (cleanMode === 'pomodoro' || cleanMode === 'deep_work')) {
        this.db
          .prepare('UPDATE todo_tasks SET focus_minutes = focus_minutes + ?, updated_at = ? WHERE id = ?')
          .run(mins, nowIso, cleanTaskId);
      }
    });

    return { id, taskId: cleanTaskId, mode: cleanMode, minutes: mins, completedAt: nowIso, completedDate: today };
  }

  importJson(payloadInput) {
    let payload = payloadInput;
    if (typeof payloadInput === 'string') {
      try {
        payload = JSON.parse(payloadInput);
      } catch {
        throw new Error('TODO_IMPORT_INVALID_JSON');
      }
    }
    if (!payload || typeof payload !== 'object' || !Array.isArray(payload.tasks)) {
      throw new Error('TODO_IMPORT_INVALID_SCHEMA');
    }
    if (payload.tasks.length > 2000) {
      throw new Error('TODO_IMPORT_TOO_MANY_TASKS');
    }
    if (Array.isArray(payload.lists) && payload.lists.length > 100) {
      throw new Error('TODO_IMPORT_TOO_MANY_LISTS');
    }
    for (const rawTask of payload.tasks) {
      if (rawTask && Array.isArray(rawTask.steps) && rawTask.steps.length > 100) {
        throw new Error('TODO_IMPORT_TOO_MANY_STEPS');
      }
    }

    const nowIso = new Date().toISOString();
    const insertedListIds = [];
    const insertedTaskIds = [];
    let skippedLists = 0;
    let skippedTasks = 0;
    let importedSteps = 0;
    let skippedSteps = 0;
    const orphanedListRefs = [];

    this._withTx(() => {
      const existingListIds = new Set(this.db.prepare('SELECT id FROM todo_lists').all().map((r) => r.id));
      const existingTaskIds = new Set(this.db.prepare('SELECT id FROM todo_tasks').all().map((r) => r.id));
      const listRemap = new Map();

      if (Array.isArray(payload.lists)) {
        for (const rawList of payload.lists) {
          if (!rawList || typeof rawList !== 'object') {
            skippedLists += 1;
            continue;
          }
          const cleanName = String(rawList.name || '').trim().slice(0, 80);
          if (!cleanName) {
            skippedLists += 1;
            continue;
          }
          const rawId = String(rawList.id || '').trim().slice(0, 64);
          if (rawId && existingListIds.has(rawId)) {
            listRemap.set(rawId, rawId);
            skippedLists += 1;
            continue;
          }
          const targetId = rawId && /^[a-zA-Z0-9_-]{2,64}$/.test(rawId) ? rawId : newId('lst');
          const icon = String(rawList.icon || '📋').trim().slice(0, 8) || '📋';
          const color = normalizeColor(rawList.color, '#38bdf8');
          this.db
            .prepare('INSERT INTO todo_lists (id, name, icon, color, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
            .run(targetId, cleanName, icon, color, Number(rawList.sortOrder) || 0, rawList.createdAt || nowIso, nowIso);
          existingListIds.add(targetId);
          insertedListIds.push(targetId);
          if (rawId) listRemap.set(rawId, targetId);
        }
      }

      for (const rawTask of payload.tasks) {
        if (!rawTask || typeof rawTask !== 'object') {
          skippedTasks += 1;
          continue;
        }
        const cleanTitle = String(rawTask.title || '').trim().slice(0, 300);
        if (!cleanTitle) {
          skippedTasks += 1;
          continue;
        }
        const rawId = String(rawTask.id || '').trim().slice(0, 64);
        if (rawId && existingTaskIds.has(rawId)) {
          skippedTasks += 1;
          continue;
        }
        const taskId = rawId && /^[a-zA-Z0-9_-]{2,64}$/.test(rawId) ? rawId : newId('td');
        const requestedListId = typeof rawTask.listId === 'string' ? rawTask.listId.trim() : '';
        let mappedListId = null;
        if (requestedListId) {
          if (listRemap.has(requestedListId)) {
            mappedListId = listRemap.get(requestedListId);
          } else if (existingListIds.has(requestedListId)) {
            mappedListId = requestedListId;
          } else {
            orphanedListRefs.push({ taskId, title: cleanTitle, requestedListId });
          }
        }

        const status = normalizeStatus(rawTask.status, 'todo');
        const priority = normalizePriority(rawTask.priority, 3);
        const recurrence = normalizeRecurrence(rawTask.recurrence, 'none');
        const tags = normalizeTags(rawTask.tags);
        const dueDate = rawTask.dueDate && parseIsoDateParts(rawTask.dueDate) ? rawTask.dueDate : null;
        const dueTime = rawTask.dueTime && /^([01]\d|2[0-3]):([0-5]\d)$/.test(String(rawTask.dueTime)) ? String(rawTask.dueTime) : null;
        const notes = String(rawTask.notes || '').slice(0, 16000);

        this.db
          .prepare(`
            INSERT INTO todo_tasks (
              id, list_id, title, notes, status, priority, important, in_my_day, my_day_date,
              due_date, due_time, recurrence, tags_json, estimated_minutes, focus_minutes,
              sort_order, completed_at, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `)
          .run(
            taskId,
            mappedListId,
            cleanTitle,
            notes,
            status,
            priority,
            rawTask.important ? 1 : 0,
            rawTask.inMyDay ? 1 : 0,
            rawTask.myDayDate || null,
            dueDate,
            dueTime,
            recurrence,
            JSON.stringify(tags),
            Math.max(0, Math.min(1440, Math.round(Number(rawTask.estimatedMinutes) || 0))),
            Math.max(0, Math.round(Number(rawTask.focusMinutes) || 0)),
            Math.round(Number(rawTask.sortOrder) || 0),
            status === 'done' ? (rawTask.completedAt || nowIso) : null,
            rawTask.createdAt || nowIso,
            nowIso,
          );

        if (Array.isArray(rawTask.steps)) {
          const insStep = this.db.prepare('INSERT INTO todo_steps (id, task_id, title, completed, sort_order, created_at) VALUES (?, ?, ?, ?, ?, ?)');
          let idx = 0;
          for (const st of rawTask.steps) {
            const stTitle = String(st?.title || '').trim().slice(0, 240);
            if (!stTitle) {
              skippedSteps += 1;
              continue;
            }
            insStep.run(newId('st'), taskId, stTitle, st?.completed ? 1 : 0, Number(st?.sortOrder) || ++idx, st?.createdAt || nowIso);
            importedSteps += 1;
          }
        }

        this.syncFts(taskId);
        existingTaskIds.add(taskId);
        insertedTaskIds.push(taskId);
      }

      if (insertedListIds.length > 0 || insertedTaskIds.length > 0) {
        this.pushUndo('import_rollback', `Импорт JSON: ${insertedTaskIds.length} зад.`, {
          listIds: insertedListIds,
          taskIds: insertedTaskIds,
        });
      }
    });

    return {
      importedLists: insertedListIds.length,
      skippedLists,
      importedTasks: insertedTaskIds.length,
      skippedTasks,
      importedSteps,
      skippedSteps,
      orphanedListRefs,
    };
  }

  _restoreTaskRowUnlocked(r, stepRows = []) {
    const safeListId = r.list_id && this.db.prepare('SELECT id FROM todo_lists WHERE id = ?').get(r.list_id) ? r.list_id : null;
    // Use UPSERT (ON CONFLICT DO UPDATE) instead of INSERT OR REPLACE so updating an existing row in-place
    // NEVER deletes it first and therefore NEVER triggers ON DELETE CASCADE on todo_steps / SET NULL on todo_focus_sessions.
    this.db
      .prepare(`
        INSERT INTO todo_tasks (
          id, list_id, title, notes, status, priority, important, in_my_day, my_day_date,
          due_date, due_time, recurrence, tags_json, estimated_minutes, focus_minutes,
          sort_order, completed_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          list_id = excluded.list_id,
          title = excluded.title,
          notes = excluded.notes,
          status = excluded.status,
          priority = excluded.priority,
          important = excluded.important,
          in_my_day = excluded.in_my_day,
          my_day_date = excluded.my_day_date,
          due_date = excluded.due_date,
          due_time = excluded.due_time,
          recurrence = excluded.recurrence,
          tags_json = excluded.tags_json,
          estimated_minutes = excluded.estimated_minutes,
          focus_minutes = excluded.focus_minutes,
          sort_order = excluded.sort_order,
          completed_at = excluded.completed_at,
          created_at = excluded.created_at,
          updated_at = excluded.updated_at
      `)
      .run(
        r.id, safeListId, r.title, r.notes, r.status, r.priority, r.important,
        r.in_my_day, r.my_day_date, r.due_date, r.due_time, r.recurrence,
        r.tags_json, r.estimated_minutes, r.focus_minutes, r.sort_order,
        r.completed_at, r.created_at, new Date().toISOString(),
      );
    if (stepRows.length > 0) {
      const insStep = this.db.prepare(`
        INSERT INTO todo_steps (id, task_id, title, completed, sort_order, created_at)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          task_id = excluded.task_id,
          title = excluded.title,
          completed = excluded.completed,
          sort_order = excluded.sort_order,
          created_at = excluded.created_at
      `);
      for (const s of stepRows) {
        insStep.run(s.id, s.task_id, s.title, s.completed, s.sort_order, s.created_at);
      }
    }
    this.syncFts(r.id);
  }

  undo() {
    let outcome = { undone: false };

    this._withTx(() => {
      const entry = this.db
        .prepare('SELECT id, action_type, label, snapshot_json FROM todo_undo_log ORDER BY id DESC LIMIT 1')
        .get();
      if (!entry) return;

      let snap = {};
      try {
        snap = JSON.parse(entry.snapshot_json || '{}');
      } catch {
        snap = {};
      }

      if (entry.action_type === 'delete_task' && snap.taskId) {
        this.db.prepare('DELETE FROM todo_fts WHERE task_id = ?').run(snap.taskId);
        this.db.prepare('DELETE FROM todo_tasks WHERE id = ?').run(snap.taskId);
      } else if (entry.action_type === 'restore_task' && snap.taskRow) {
        this._restoreTaskRowUnlocked(snap.taskRow, snap.stepRows || []);
      } else if (entry.action_type === 'update_task' && snap.taskRow) {
        this._restoreTaskRowUnlocked(snap.taskRow, []);
        if (snap.spawnedTaskId) {
          this.db.prepare('DELETE FROM todo_fts WHERE task_id = ?').run(snap.spawnedTaskId);
          this.db.prepare('DELETE FROM todo_tasks WHERE id = ?').run(snap.spawnedTaskId);
        }
      } else if (entry.action_type === 'toggle_complete' && snap.taskId) {
        this.db
          .prepare('UPDATE todo_tasks SET status = ?, completed_at = ?, updated_at = ? WHERE id = ?')
          .run(snap.prevStatus || 'todo', snap.prevCompletedAt || null, new Date().toISOString(), snap.taskId);
        if (snap.spawnedTaskId) {
          this.db.prepare('DELETE FROM todo_fts WHERE task_id = ?').run(snap.spawnedTaskId);
          this.db.prepare('DELETE FROM todo_tasks WHERE id = ?').run(snap.spawnedTaskId);
        }
      } else if (entry.action_type === 'restore_list' && snap.listRow) {
        const l = snap.listRow;
        this.db
          .prepare(`
            INSERT INTO todo_lists (id, name, icon, color, sort_order, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
              name = excluded.name,
              icon = excluded.icon,
              color = excluded.color,
              sort_order = excluded.sort_order,
              created_at = excluded.created_at,
              updated_at = excluded.updated_at
          `)
          .run(l.id, l.name, l.icon, l.color, l.sort_order, l.created_at, new Date().toISOString());
        for (const tid of snap.taskIds || []) {
          this.db.prepare('UPDATE todo_tasks SET list_id = ? WHERE id = ?').run(l.id, tid);
        }
      } else if (entry.action_type === 'bulk_restore') {
        const stepsByTask = new Map();
        for (const s of snap.stepRows || []) {
          if (!stepsByTask.has(s.task_id)) stepsByTask.set(s.task_id, []);
          stepsByTask.get(s.task_id).push(s);
        }
        for (const r of snap.taskRows || []) {
          this._restoreTaskRowUnlocked(r, stepsByTask.get(r.id) || []);
        }
        for (const spId of snap.spawnedIds || []) {
          this.db.prepare('DELETE FROM todo_fts WHERE task_id = ?').run(spId);
          this.db.prepare('DELETE FROM todo_tasks WHERE id = ?').run(spId);
        }
      } else if (entry.action_type === 'import_rollback') {
        for (const tid of snap.taskIds || []) {
          this.db.prepare('DELETE FROM todo_fts WHERE task_id = ?').run(tid);
          this.db.prepare('DELETE FROM todo_tasks WHERE id = ?').run(tid);
        }
        for (const lid of snap.listIds || []) {
          this.db.prepare('DELETE FROM todo_lists WHERE id = ?').run(lid);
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
            .prepare(`
              INSERT INTO todo_steps (id, task_id, title, completed, sort_order, created_at)
              VALUES (?, ?, ?, ?, ?, ?)
              ON CONFLICT(id) DO UPDATE SET
                task_id = excluded.task_id,
                title = excluded.title,
                completed = excluded.completed,
                sort_order = excluded.sort_order,
                created_at = excluded.created_at
            `)
            .run(s.id, s.task_id, s.title, s.completed, s.sort_order, s.created_at);
          this.syncFts(s.task_id);
        }
      }
      this.db.prepare('DELETE FROM todo_undo_log WHERE id = ?').run(entry.id);
      outcome = { undone: true, actionType: entry.action_type, label: entry.label };
    });

    return outcome;
  }

  exportJson() {
    const snap = this.query({ smartList: 'all', includeCompleted: true });
    return {
      schemaVersion: 1,
      exportedAtUtc: new Date().toISOString(),
      lists: snap.lists,
      tasks: snap.tasks,
      focusStats: snap.focusStats,
      stats: snap.stats,
    };
  }

  exportMarkdown() {
    const snap = this.query({ smartList: 'all', includeCompleted: true });
    const groups = new Map([['__inbox__', '📥 Входящие и идеи']]);
    for (const l of snap.lists) groups.set(l.id, `${l.icon} ${l.name}`);

    const lines = [
      `# Планировщик и Идеи DF Control Center`,
      ``,
      `Экспорт: ${new Date().toISOString()} · Всего задач: ${snap.tasks.length} · Фокус сегодня: ${snap.focusStats.todayMinutes} мин · Стрик: ${snap.stats.streakDays} дн.`,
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
