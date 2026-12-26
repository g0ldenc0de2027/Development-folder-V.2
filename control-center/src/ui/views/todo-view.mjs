import { parseTodoQuickInput } from '../../core/todo-nlp.mjs';
import { barSvg, dotSvg, esc } from '../components.mjs';
import { dfIcon } from '../df-icons.mjs';
import { renderCommercialIdeasPanel } from './commercial-ideas-panel.mjs';
import { registerView } from './registry.mjs';

const SAFE_HEX_RE = /^#[0-9a-fA-F]{6}$/;

const SMART_LIST_META = [
  { id: 'my_day', title: 'Мой день', icon: '☀', accent: '#38bdf8', subtitle: 'Фокус на сегодня' },
  { id: 'inbox', title: 'Входящие / Идеи', icon: '📥', accent: '#a78bfa', subtitle: 'Быстрые мысли и входящие задачи' },
  { id: 'commercial_ideas', title: 'Коммерческие идеи', icon: '◈', accent: '#10b981', subtitle: 'Воронка идей ↔ Radar Scout Pro (GO / WATCH / NO-GO)' },
  { id: 'important', title: 'Важно', icon: '★', accent: '#f59e0b', subtitle: 'Ключевые приоритеты' },
  { id: 'planned', title: 'Запланировано', icon: '📅', accent: '#10b981', subtitle: 'Сроки по датам и повторения' },
  { id: 'all', title: 'Все задачи', icon: '📋', accent: '#60a5fa', subtitle: 'Единый реестр всех списков' },
  { id: 'completed', title: 'Выполнено', icon: '✅', accent: '#34d399', subtitle: 'Архив завершённых задач' },
];

const LIST_ICON_PRESETS = ['💡', '⚡', '📋', '🚀', '🧠', '🎯', '🛠', '📚'];
export const DEFAULT_LIST_ICON = LIST_ICON_PRESETS[0];
const LIST_COLOR_PRESETS = ['#38bdf8', '#f59e0b', '#10b981', '#a78bfa', '#f43f5e', '#60a5fa'];

const RECURRENCE_TEXT = {
  none: 'Без повтора',
  daily: 'Ежедневно',
  weekdays: 'По будням',
  weekly: 'Еженедельно',
  monthly: 'Ежемесячно',
};

const STATUS_TEXT = {
  todo: '📥 К работе',
  in_progress: '⚡ В работе',
  done: '✅ Готово',
};

const SORT_OPTIONS = [
  { id: 'smart', label: 'Порядок: Умный' },
  { id: 'due', label: 'По сроку' },
  { id: 'priority', label: 'По приоритету' },
  { id: 'newest', label: 'Сначала новые' },
  { id: 'alpha', label: 'По алфавиту' },
];

function safeColor(color, fallback = '#38bdf8') {
  return SAFE_HEX_RE.test(String(color || '')) ? String(color).toLowerCase() : fallback;
}

export function formatPomodoroClock(seconds) {
  const s = Math.max(0, Math.round(Number(seconds) || 0));
  const mm = String(Math.floor(s / 60)).padStart(2, '0');
  const ss = String(s % 60).padStart(2, '0');
  return `${mm}:${ss}`;
}

export function renderNlpPreviewHtml(rawInput) {
  const clean = String(rawInput || '').trim();
  if (!clean) return '';
  const parsed = parseTodoQuickInput(clean);
  if (!parsed.tokens || parsed.tokens.length === 0) return '';
  return parsed.tokens
    .map((tk) => `<span class="todo-nlp-chip todo-nlp-${esc(tk.kind)}">${esc(tk.label)}</span>`)
    .join('');
}

/**
 * Renders safe HTML preview from user notes.
 * Escapes ALL input via esc() first, then converts safe Markdown subset
 * (headings, bold/italic, inline code, checklists, bullets, and https?:// links only).
 */
export function renderSafeTodoMarkdown(rawText) {
  const source = String(rawText || '').replace(/\r\n/g, '\n');
  if (!source.trim()) {
    return '<div class="section-sub">Заметка пуста</div>';
  }

  const formatInline = (escapedLine) => {
    const protectedChunks = [];
    const stash = (html) => {
      const idx = protectedChunks.length;
      protectedChunks.push(html);
      return `\u0000P${idx}\u0000`;
    };
    let s = escapedLine.replace(/`([^`]+)`/g, (_, code) => stash(`<code>${code}</code>`));
    s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/gi, (_, lbl, url) => stash(`<a href="${url}" target="_blank" rel="noopener noreferrer">${lbl}</a>`));
    s = s
      .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
      .replace(/\*([^*\n]+)\*/g, '<em>$1</em>');
    return s.replace(/\u0000P(\d+)\u0000/g, (_, i) => protectedChunks[Number(i)] || '');
  };

  const out = [];
  let inList = false;
  const closeList = () => {
    if (inList) {
      out.push('</ul>');
      inList = false;
    }
  };

  for (const rawLine of source.split('\n')) {
    const line = esc(rawLine);
    const trimmed = line.trim();
    if (!trimmed) {
      closeList();
      continue;
    }
    const chk = /^-\s+\[(x| )\]\s+(.*)$/i.exec(trimmed);
    if (chk) {
      if (!inList) {
        out.push('<ul class="todo-md-list">');
        inList = true;
      }
      const checked = chk[1].toLowerCase() === 'x';
      out.push(`<li class="todo-md-chk ${checked ? 'done' : ''}">${checked ? '☑' : '☐'} ${formatInline(chk[2])}</li>`);
      continue;
    }
    const bul = /^[-*]\s+(.*)$/.exec(trimmed);
    if (bul) {
      if (!inList) {
        out.push('<ul class="todo-md-list">');
        inList = true;
      }
      out.push(`<li>${formatInline(bul[1])}</li>`);
      continue;
    }
    closeList();
    if (trimmed.startsWith('### ')) {
      out.push(`<h5>${formatInline(trimmed.slice(4))}</h5>`);
    } else if (trimmed.startsWith('## ')) {
      out.push(`<h4>${formatInline(trimmed.slice(3))}</h4>`);
    } else if (trimmed.startsWith('# ')) {
      out.push(`<h3>${formatInline(trimmed.slice(2))}</h3>`);
    } else if (trimmed.startsWith('&gt; ')) {
      out.push(`<blockquote>${formatInline(trimmed.slice(5))}</blockquote>`);
    } else {
      out.push(`<p>${formatInline(trimmed)}</p>`);
    }
  }
  closeList();
  return out.join('');
}

function renderTaskCard(task, selectedId, listsById, bulkUi) {
  const isDone = task.status === 'done';
  const isSelected = task.id === selectedId;
  const isBulkSelected = bulkUi.enabled && bulkUi.selectedSet.has(task.id);
  const doneSteps = task.steps.filter((s) => s.completed).length;
  const totalSteps = task.steps.length;
  const listObj = task.listId ? listsById.get(task.listId) : null;
  const dueMeta = task.dueMeta || { label: '', kind: 'none' };

  return `
    <div class="todo-card prio-${esc(task.priority)} ${isDone ? 'is-done' : ''} ${isSelected ? 'is-selected' : ''} ${isBulkSelected ? 'is-bulk-checked' : ''}"
         draggable="true"
         tabindex="0"
         role="button"
         aria-label="Задача: ${esc(task.title)}"
         data-action="todo-select-task"
         data-drag-task-id="${esc(task.id)}"
         data-task-id="${esc(task.id)}">
      ${bulkUi.enabled ? `
        <button type="button"
                class="todo-bulk-check ${isBulkSelected ? 'checked' : ''}"
                role="checkbox"
                aria-checked="${isBulkSelected ? 'true' : 'false'}"
                aria-label="Выбрать задачу: ${esc(task.title)}"
                data-action="todo-bulk-toggle-one"
                data-task-id="${esc(task.id)}">${isBulkSelected ? '✓' : ''}</button>
      ` : ''}

      <button type="button"
              class="todo-check ${isDone ? 'checked' : ''}"
              role="checkbox"
              aria-checked="${isDone ? 'true' : 'false'}"
              data-action="todo-toggle-complete"
              data-task-id="${esc(task.id)}"
              aria-label="${isDone ? 'Вернуть в работу' : 'Отметить выполненной'}: ${esc(task.title)}"
              title="${isDone ? 'Вернуть в работу' : 'Выполнено'}">
        ${isDone ? '✓' : ''}
      </button>

      <div class="todo-card-body">
        <div class="todo-card-title-row">
          <span class="todo-card-title">${esc(task.title)}</span>
          ${task.status === 'in_progress' ? '<span class="todo-pill todo-pill-progress">В работе</span>' : ''}
          ${task.priority <= 2 ? `<span class="todo-pill todo-pill-p${esc(task.priority)}">P${esc(task.priority)}</span>` : ''}
        </div>

        <div class="todo-card-meta">
          ${listObj ? `<span class="todo-meta-chip">${dotSvg(safeColor(listObj.color), 'todo-dot-svg')}${esc(listObj.icon)} ${esc(listObj.name)}</span>` : ''}
          ${task.inMyDay ? '<span class="todo-meta-chip todo-meta-myday">☀ Мой день</span>' : ''}
          ${dueMeta.label ? `<span class="todo-meta-chip todo-meta-${esc(dueMeta.kind)}">📅 ${esc(dueMeta.label)}${task.dueTime ? ` · ${esc(task.dueTime)}` : ''}</span>` : (task.dueTime ? `<span class="todo-meta-chip">⏰ ${esc(task.dueTime)}</span>` : '')}
          ${totalSteps > 0 ? `<span class="todo-meta-chip">✓ ${doneSteps}/${totalSteps}</span>` : ''}
          ${task.recurrence && task.recurrence !== 'none' ? `<span class="todo-meta-chip">🔁 ${esc(RECURRENCE_TEXT[task.recurrence] || task.recurrence)}</span>` : ''}
          ${task.notes ? '<span class="todo-meta-chip" title="Есть заметка">📝 Заметка</span>' : ''}
          ${task.focusMinutes > 0 ? `<span class="todo-meta-chip">🍅 ${esc(task.focusMinutes)}м</span>` : (task.estimatedMinutes > 0 ? `<span class="todo-meta-chip">⏱ ~${esc(task.estimatedMinutes)}м</span>` : '')}
          ${task.tags.map((tg) => `<button type="button" class="todo-tag-chip" data-action="todo-filter-tag" data-tag="${esc(tg)}">#${esc(tg)}</button>`).join('')}
        </div>
      </div>

      <button type="button"
              class="todo-star ${task.important ? 'active' : ''}"
              aria-pressed="${task.important ? 'true' : 'false'}"
              data-action="todo-toggle-important"
              data-task-id="${esc(task.id)}"
              data-important="${task.important ? '1' : '0'}"
              aria-label="Важно"
              title="${task.important ? 'Снять важность' : 'Отметить важным'}">
        ${task.important ? '★' : '☆'}
      </button>
    </div>
  `;
}

function renderTaskGroups(tasks, smartList, selectedId, listsById, completedCollapsed, bulkUi) {
  if (tasks.length === 0) {
    return `
      <div class="todo-empty">
        <div class="todo-empty-icon">✨</div>
        <div class="todo-empty-title">Здесь пока чисто</div>
        <div class="section-sub">Нажмите <span class="kbd">Q</span> или введите мысль выше. Поддержка RU/EN NLP: <code>Релиз завтра в 11:00 !2 #tech @мойдень</code></div>
      </div>
    `;
  }

  if (smartList === 'completed') {
    return `<div class="todo-list">${tasks.map((t) => renderTaskCard(t, selectedId, listsById, bulkUi)).join('')}</div>`;
  }

  const openTasks = tasks.filter((t) => t.status !== 'done');
  const doneTasks = tasks.filter((t) => t.status === 'done');

  let openHtml = '';
  if (smartList === 'planned' && openTasks.length > 0) {
    const groups = [
      { key: 'overdue', title: '⚠ Просрочено', items: openTasks.filter((t) => t.dueMeta?.kind === 'overdue') },
      { key: 'today', title: '☀ Сегодня', items: openTasks.filter((t) => t.dueMeta?.kind === 'today') },
      { key: 'tomorrow', title: '🌤 Завтра', items: openTasks.filter((t) => t.dueMeta?.kind === 'tomorrow') },
      { key: 'upcoming', title: '📅 Позже', items: openTasks.filter((t) => !['overdue', 'today', 'tomorrow'].includes(t.dueMeta?.kind)) },
    ].filter((g) => g.items.length > 0);

    openHtml = groups.map((g) => `
      <div class="todo-group">
        <div class="todo-group-head">${esc(g.title)} <span class="pill">${g.items.length}</span></div>
        <div class="todo-list">${g.items.map((t) => renderTaskCard(t, selectedId, listsById, bulkUi)).join('')}</div>
      </div>
    `).join('');
  } else {
    openHtml = `<div class="todo-list">${openTasks.map((t) => renderTaskCard(t, selectedId, listsById, bulkUi)).join('')}</div>`;
  }

  const doneHtml = doneTasks.length > 0 ? `
    <div class="todo-completed-section">
      <button type="button" class="todo-completed-toggle" aria-expanded="${completedCollapsed ? 'false' : 'true'}" data-action="todo-toggle-completed-group">
        <span>${completedCollapsed ? '▸' : '▾'} Выполнено (${doneTasks.length})</span>
      </button>
      ${completedCollapsed ? '' : `<div class="todo-list">${doneTasks.map((t) => renderTaskCard(t, selectedId, listsById, bulkUi)).join('')}</div>`}
    </div>
  ` : '';

  return `${openHtml}${doneHtml}`;
}

function renderKanbanView(tasks, selectedId, listsById, bulkUi = { enabled: false, selectedSet: new Set() }) {
  const columns = [
    { status: 'todo', title: '📥 К работе', items: tasks.filter((t) => t.status === 'todo') },
    { status: 'in_progress', title: '⚡ В работе', items: tasks.filter((t) => t.status === 'in_progress') },
    { status: 'done', title: '✅ Готово', items: tasks.filter((t) => t.status === 'done') },
  ];

  return `
    <div class="todo-kanban">
      ${columns.map((col) => `
        <div class="todo-kanban-col" data-drop-status="${esc(col.status)}">
          <div class="todo-kanban-head">
            <span>${esc(col.title)}</span>
            <span class="pill">${col.items.length}</span>
          </div>
          <div class="todo-kanban-list">
            ${col.items.length > 0 ? col.items.map((t) => {
              const listObj = t.listId ? listsById.get(t.listId) : null;
              const isSelected = t.id === selectedId;
              const isBulkSelected = bulkUi.enabled && bulkUi.selectedSet?.has(t.id);
              return `
                <div class="todo-kanban-card prio-${esc(t.priority)} ${isSelected ? 'is-selected' : ''} ${isBulkSelected ? 'is-bulk-checked' : ''}"
                     draggable="true"
                     tabindex="0"
                     role="button"
                     aria-label="Карточка: ${esc(t.title)}"
                     data-drag-task-id="${esc(t.id)}"
                     data-action="todo-select-task"
                     data-task-id="${esc(t.id)}">
                  <div class="todo-kanban-card-top">
                    <div class="inline-actions u-gap-2">
                      ${bulkUi.enabled ? `
                        <button type="button"
                                class="todo-bulk-check ${isBulkSelected ? 'checked' : ''}"
                                role="checkbox"
                                aria-checked="${isBulkSelected ? 'true' : 'false'}"
                                aria-label="Выбрать задачу: ${esc(t.title)}"
                                data-action="todo-bulk-toggle-one"
                                data-task-id="${esc(t.id)}">${isBulkSelected ? '✓' : ''}</button>
                      ` : ''}
                      <span class="todo-pill todo-pill-p${esc(t.priority)}">P${esc(t.priority)}</span>
                    </div>
                    <button type="button" class="todo-star ${t.important ? 'active' : ''}" aria-pressed="${t.important ? 'true' : 'false'}" data-action="todo-toggle-important" data-task-id="${esc(t.id)}" data-important="${t.important ? '1' : '0'}">${t.important ? '★' : '☆'}</button>
                  </div>
                  <div class="todo-kanban-card-title">${esc(t.title)}</div>
                  <div class="todo-card-meta">
                    ${listObj ? `<span class="todo-meta-chip">${esc(listObj.icon)} ${esc(listObj.name)}</span>` : ''}
                    ${t.dueMeta?.label ? `<span class="todo-meta-chip todo-meta-${esc(t.dueMeta.kind)}">${esc(t.dueMeta.label)}</span>` : ''}
                    ${t.steps.length ? `<span class="todo-meta-chip">✓ ${t.steps.filter((s) => s.completed).length}/${t.steps.length}</span>` : ''}
                  </div>
                  <div class="todo-kanban-actions">
                    ${col.status !== 'todo' ? `<button type="button" class="btn btn-sm" data-action="todo-set-status" data-task-id="${esc(t.id)}" data-status="todo">← В план</button>` : ''}
                    ${col.status !== 'in_progress' ? `<button type="button" class="btn btn-sm" data-action="todo-set-status" data-task-id="${esc(t.id)}" data-status="in_progress">⚡ В работу</button>` : ''}
                    ${col.status !== 'done' ? `<button type="button" class="btn btn-sm btn-ok" data-action="todo-set-status" data-task-id="${esc(t.id)}" data-status="done">✓ Готово</button>` : ''}
                  </div>
                </div>
              `;
            }).join('') : '<div class="section-sub u-p-3">Перетащите карточку сюда</div>'}
          </div>
        </div>
      `).join('')}
    </div>
  `;
}

function renderDetailsDrawer(task, lists, todoUi) {
  if (!task) return '';
  const isDone = task.status === 'done';
  const doneSteps = task.steps.filter((s) => s.completed).length;
  const totalSteps = task.steps.length;
  const stepPct = totalSteps > 0 ? Math.round((doneSteps / totalSteps) * 100) : 0;
  const pomo = todoUi.pomodoro || { mode: 'pomodoro', secondsLeft: 1500, running: false, taskId: null };
  const runningHere = pomo.running && (!pomo.taskId || pomo.taskId === task.id);
  const runningElsewhere = pomo.running && pomo.taskId && pomo.taskId !== task.id;
  const pomoMins = Math.max(1, Math.round((pomo.durationSeconds || 1500) / 60));

  return `
    <aside class="todo-detail" aria-label="Детали задачи">
      <div class="todo-detail-head">
        <button type="button" class="todo-check ${isDone ? 'checked' : ''}" role="checkbox" aria-checked="${isDone ? 'true' : 'false'}" data-action="todo-toggle-complete" data-task-id="${esc(task.id)}" aria-label="${isDone ? 'Вернуть в работу' : 'Отметить выполненной'}: ${esc(task.title)}">${isDone ? '✓' : ''}</button>
        <input class="todo-detail-title-input" id="todo-detail-title" maxlength="300" value="${esc(task.title)}" data-task-id="${esc(task.id)}" aria-label="Название задачи" />
        <button type="button" class="todo-star ${task.important ? 'active' : ''}" aria-pressed="${task.important ? 'true' : 'false'}" data-action="todo-toggle-important" data-task-id="${esc(task.id)}" data-important="${task.important ? '1' : '0'}">${task.important ? '★' : '☆'}</button>
        <button type="button" class="btn btn-sm" data-action="todo-close-detail" title="Закрыть (Esc)" aria-label="Закрыть карточку задачи">${dfIcon('close', { size: 12 })}</button>
      </div>

      <div class="todo-detail-scroll">
        <div class="todo-detail-quickrow">
          <button type="button" class="btn btn-sm ${task.inMyDay ? 'btn-primary' : ''}" aria-pressed="${task.inMyDay ? 'true' : 'false'}" data-action="todo-toggle-myday" data-task-id="${esc(task.id)}" data-myday="${task.inMyDay ? '1' : '0'}">
            ${task.inMyDay ? '☀ В Моём дне ✓' : '☀ Добавить в Мой день'}
          </button>
          <select class="select todo-compact-select" id="todo-detail-status" aria-label="Статус задачи" data-task-id="${esc(task.id)}">
            ${Object.entries(STATUS_TEXT).map(([k, lbl]) => `<option value="${esc(k)}" ${task.status === k ? 'selected' : ''}>${esc(lbl)}</option>`).join('')}
          </select>
          <select class="select todo-compact-select" id="todo-detail-list" aria-label="Список задачи" data-task-id="${esc(task.id)}">
            <option value="" ${!task.listId ? 'selected' : ''}>📥 Входящие / Идеи</option>
            ${lists.map((l) => `<option value="${esc(l.id)}" ${task.listId === l.id ? 'selected' : ''}>${esc(l.icon)} ${esc(l.name)}</option>`).join('')}
          </select>
        </div>

        <section class="todo-detail-block">
          <div class="todo-detail-block-head">
            <span>Шаги (${doneSteps}/${totalSteps})</span>
            ${totalSteps > 0 ? `<span class="section-sub">${stepPct}%</span>` : ''}
          </div>
          ${totalSteps > 0 ? `<div class="todo-progress">${barSvg(stepPct, 'todo-progress-fill')}</div>` : ''}
          <div class="todo-steps">
            ${task.steps.map((s) => `
              <div class="todo-step-row ${s.completed ? 'is-done' : ''}">
                <button type="button" class="todo-step-check ${s.completed ? 'checked' : ''}" role="checkbox" aria-checked="${s.completed ? 'true' : 'false'}" data-action="todo-toggle-step" data-step-id="${esc(s.id)}" aria-label="${s.completed ? 'Отметить шаг невыполненным' : 'Отметить шаг выполненным'}: ${esc(s.title)} (${esc(task.title)})">${s.completed ? '✓' : ''}</button>
                <span class="todo-step-title">${esc(s.title)}</span>
                <button type="button" class="todo-icon-del" data-action="todo-delete-step" data-step-id="${esc(s.id)}" title="Удалить шаг" aria-label="Удалить шаг">×</button>
              </div>
            `).join('')}
          </div>
          <div class="todo-step-add">
            <input class="input" id="todo-new-step-input" maxlength="240" data-task-id="${esc(task.id)}" aria-label="Новый шаг" placeholder="+ Следующий шаг (Enter)..." />
            <button type="button" class="btn btn-sm" data-action="todo-add-step" data-task-id="${esc(task.id)}" aria-label="Добавить шаг">+</button>
          </div>
        </section>

        <section class="todo-detail-block">
          <div class="todo-detail-block-head"><span>Срок, Повтор и Приоритет</span></div>
          <div class="todo-due-quick">
            <button type="button" class="btn btn-sm" data-action="todo-set-due-quick" data-task-id="${esc(task.id)}" data-offset="0">Сегодня</button>
            <button type="button" class="btn btn-sm" data-action="todo-set-due-quick" data-task-id="${esc(task.id)}" data-offset="1">Завтра</button>
            <button type="button" class="btn btn-sm" data-action="todo-set-due-quick" data-task-id="${esc(task.id)}" data-offset="7">+7 дней</button>
            ${task.dueDate ? `<button type="button" class="btn btn-sm" data-action="todo-set-due-quick" data-task-id="${esc(task.id)}" data-offset="clear">Сброс</button>` : ''}
          </div>
          <div class="field-row">
            <div class="field"><label for="todo-detail-due">Дата</label><input class="input" type="date" id="todo-detail-due" data-task-id="${esc(task.id)}" value="${esc(task.dueDate || '')}" /></div>
            <div class="field"><label for="todo-detail-time">Время</label><input class="input" type="time" id="todo-detail-time" data-task-id="${esc(task.id)}" value="${esc(task.dueTime || '')}" /></div>
          </div>
          <div class="field-row">
            <div class="field">
              <label for="todo-detail-recurrence">Повтор</label>
              <select class="select" id="todo-detail-recurrence" data-task-id="${esc(task.id)}">
                ${Object.entries(RECURRENCE_TEXT).map(([k, lbl]) => `<option value="${esc(k)}" ${task.recurrence === k ? 'selected' : ''}>${esc(lbl)}</option>`).join('')}
              </select>
            </div>
            <div class="field">
              <label for="todo-detail-est">Оценка (мин)</label>
              <input class="input" type="number" min="0" max="1440" id="todo-detail-est" data-task-id="${esc(task.id)}" value="${esc(task.estimatedMinutes || 0)}" />
            </div>
          </div>
          <div class="todo-prio-row">
            <span class="section-sub">Приоритет:</span>
            ${[1, 2, 3, 4].map((p) => `
              <button type="button" class="btn btn-sm ${task.priority === p ? 'btn-primary' : ''}" aria-pressed="${task.priority === p ? 'true' : 'false'}" data-action="todo-set-priority" data-task-id="${esc(task.id)}" data-priority="${p}">P${p}</button>
            `).join('')}
          </div>
          <div class="field u-mt-2">
            <label for="todo-detail-tags">Теги (через пробел или запятую)</label>
            <input class="input" id="todo-detail-tags" maxlength="350" data-task-id="${esc(task.id)}" value="${esc(task.tags.map((t) => `#${t}`).join(' '))}" placeholder="#идея #df #срочно" />
          </div>
        </section>

        <section class="todo-detail-block">
          <div class="todo-detail-block-head">
            <span>Заметка (Markdown)</span>
            <div class="inline-actions">
              <button type="button" class="btn btn-sm ${todoUi.notesPreview ? 'btn-primary' : ''}" data-action="todo-toggle-notes-preview">${todoUi.notesPreview ? `${dfIcon('edit')} Редактор` : `${dfIcon('file')} Просмотр`}</button>
              ${todoUi.notesPreview ? '' : `<button type="button" class="btn btn-sm" data-action="todo-save-notes" data-task-id="${esc(task.id)}">Сохранить</button>`}
            </div>
          </div>
          ${todoUi.notesPreview
            ? `<div class="todo-md-preview">${renderSafeTodoMarkdown(task.notes || '')}</div>`
            : `<textarea class="input todo-notes-area" rows="4" id="todo-detail-notes" maxlength="16000" aria-label="Markdown заметка" data-task-id="${esc(task.id)}" placeholder="Поддержка # заголовков, **жирный**, *курсив*, \`код\`, - [ ] чеклист, [ссылка](https://...)...">${esc(task.notes || '')}</textarea>`}
        </section>

        <section class="todo-detail-block todo-pomo">
          <div class="todo-detail-block-head">
            <span>🍅 Фокус-таймер${runningElsewhere ? ' (идёт на др. задаче)' : ''}</span>
            <span class="section-sub">Накоплено: ${esc(task.focusMinutes || 0)} мин</span>
          </div>
          <div class="todo-pomo-modes">
            <button type="button" class="btn btn-sm ${pomo.mode === 'pomodoro' ? 'btn-primary' : ''}" data-action="todo-pomo-mode" data-mode="pomodoro" data-minutes="25" data-task-id="${esc(task.id)}">25м Фокус</button>
            <button type="button" class="btn btn-sm ${pomo.mode === 'short_break' ? 'btn-primary' : ''}" data-action="todo-pomo-mode" data-mode="short_break" data-minutes="5" data-task-id="${esc(task.id)}">5м Пауза</button>
            <button type="button" class="btn btn-sm ${pomo.mode === 'deep_work' ? 'btn-primary' : ''}" data-action="todo-pomo-mode" data-mode="deep_work" data-minutes="45" data-task-id="${esc(task.id)}">45м Deep</button>
          </div>
          <div class="todo-pomo-clock-row">
            <div class="todo-pomo-clock mono" id="todo-pomo-clock">${formatPomodoroClock(pomo.secondsLeft)}</div>
            <div class="inline-actions">
              <button type="button" class="btn btn-sm btn-primary" data-action="todo-pomo-toggle" data-task-id="${esc(task.id)}">${runningHere ? '⏸ Пауза' : (runningElsewhere ? '▶ Перенести сюда' : '▶ Старт')}</button>
              <button type="button" class="btn btn-sm" data-action="todo-pomo-reset" data-task-id="${esc(task.id)}" title="Сброс">↺</button>
              <button type="button" class="btn btn-sm btn-ok" data-action="todo-pomo-log" data-task-id="${esc(task.id)}" title="Засчитать текущую длительность">+${pomoMins}м</button>
            </div>
          </div>
        </section>

        <section class="todo-detail-block">
          <div class="todo-detail-block-head"><span>🔗 Отправить идею в DF V.2</span></div>
          <div class="inline-actions">
            <button type="button" class="btn btn-sm" data-action="todo-df-card" data-task-id="${esc(task.id)}">${dfIcon('clipboard-check')} Шаблон карточки T-XXX</button>
            <button type="button" class="btn btn-sm btn-primary" data-action="todo-df-kb" data-task-id="${esc(task.id)}">${dfIcon('database')} В DF KB inbox</button>
          </div>
        </section>
      </div>

      <div class="todo-detail-foot">
        <span class="section-sub">Создано: ${esc(String(task.createdAt || '').slice(0, 10))}</span>
        <button type="button" class="btn btn-sm btn-danger" data-action="todo-delete-task" data-task-id="${esc(task.id)}">${dfIcon('trash')} Удалить</button>
      </div>
    </aside>
  `;
}

export function renderTodoViewHtml(state) {
  const todoUi = state.todo || {};
  const snap = todoUi.data || state.dashboard?.summaries?.['todo-planner'] || {
    today: '',
    lists: [],
    counts: { my_day: 0, inbox: 0, important: 0, planned: 0, overdue: 0, all: 0, completed: 0, byList: {} },
    tags: [],
    tasks: [],
    suggestions: [],
    focusStats: { todayMinutes: 0, todaySessions: 0, totalMinutes: 0 },
    stats: { completedToday: 0, completedWeek: 0, streakDays: 0, myDayTotal: 0, myDayDone: 0, myDayPct: 0 },
    undoCount: 0,
  };

  const lists = snap.lists || [];
  const listsById = new Map(lists.map((l) => [l.id, l]));
  const activeSmartList = todoUi.listId ? '' : (todoUi.smartList || 'my_day');
  const activeCustomList = todoUi.listId ? listsById.get(todoUi.listId) : null;
  const smartMeta = SMART_LIST_META.find((m) => m.id === activeSmartList) || SMART_LIST_META[0];

  const headerTitle = activeCustomList ? `${activeCustomList.icon} ${activeCustomList.name}` : `${smartMeta.icon} ${smartMeta.title}`;
  const headerAccent = activeCustomList ? safeColor(activeCustomList.color) : smartMeta.accent;
  const headerSub = activeCustomList
    ? `Пользовательский список · задач: ${snap.tasks.length}`
    : (activeSmartList === 'my_day' && snap.today
      ? `${smartMeta.subtitle} · ${snap.today}`
      : smartMeta.subtitle);

  const selectedTask = (snap.tasks || []).find((t) => t.id === todoUi.selectedTaskId) || null;
  const previewHtml = renderNlpPreviewHtml(todoUi.captureText || '');
  const selectedIds = Array.isArray(todoUi.selectedIds) ? todoUi.selectedIds : [];
  const bulkUi = {
    enabled: Boolean(todoUi.bulkMode),
    selectedSet: new Set(selectedIds),
  };
  const stats = snap.stats || { completedToday: 0, completedWeek: 0, streakDays: 0, myDayTotal: 0, myDayDone: 0, myDayPct: 0 };

  return `
    <div class="todo-layout ${selectedTask ? 'has-detail' : ''}">
      <aside class="todo-sidebar" aria-label="Списки задач">
        <div class="todo-sidebar-section">
          ${SMART_LIST_META.map((m) => {
            const cnt = m.id === 'commercial_ideas'
              ? (state.dashboard?.summaries?.['todo-planner']?.commercialIdeas?.stats?.total || 0)
              : (snap.counts?.[m.id] || 0);
            const isAct = !todoUi.listId && activeSmartList === m.id;
            return `
              <button type="button"
                      class="todo-nav-item ${isAct ? 'active' : ''}"
                      aria-current="${isAct ? 'page' : 'false'}"
                      ${m.id !== 'all' && m.id !== 'commercial_ideas' ? `data-drop-smart="${esc(m.id)}"` : ''}
                      data-action="todo-switch-smart"
                      data-smart="${esc(m.id)}">
                <span class="todo-nav-left"><span class="todo-nav-ic" data-accent="${esc(m.accent)}">${esc(m.icon)}</span><span>${esc(m.title)}</span></span>
                ${cnt > 0 ? `<span class="todo-nav-badge ${m.id === 'planned' && snap.counts?.overdue > 0 ? 'warn' : ''}">${cnt}</span>` : ''}
              </button>
            `;
          }).join('')}
        </div>

        <div class="todo-sidebar-divider"></div>

        <div class="todo-sidebar-section">
          <div class="todo-sidebar-heading">
            <span>Списки (${lists.length})</span>
            <button type="button" class="btn btn-sm" data-action="todo-toggle-new-list" title="Создать список">+ Список</button>
          </div>
          ${todoUi.newListOpen ? `
            <div class="todo-new-list-box">
              <input class="input" id="todo-new-list-name" maxlength="80" value="${esc(todoUi.newListName || '')}" placeholder="Название списка..." />
              <div class="todo-picker-row">
                ${LIST_ICON_PRESETS.map((ic) => `<button type="button" class="todo-icon-opt ${(todoUi.newListIcon || '📋') === ic ? 'active' : ''}" data-action="todo-pick-list-icon" data-icon="${esc(ic)}">${esc(ic)}</button>`).join('')}
              </div>
              <div class="todo-picker-row">
                ${LIST_COLOR_PRESETS.map((cl) => `<button type="button" class="todo-color-opt ${(todoUi.newListColor || '#38bdf8') === cl ? 'active' : ''}" data-action="todo-pick-list-color" data-color="${cl}" aria-label="${cl}"></button>`).join('')}
              </div>
              <div class="inline-actions">
                <button type="button" class="btn btn-sm btn-primary" data-action="todo-create-list">Создать</button>
                <button type="button" class="btn btn-sm" data-action="todo-toggle-new-list">Отмена</button>
              </div>
            </div>
          ` : ''}

          ${lists.map((l) => {
            const cnt = snap.counts?.byList?.[l.id] || 0;
            const isAct = todoUi.listId === l.id;
            const isEditing = todoUi.editingListId === l.id;
            return `
              <div class="todo-custom-list-wrap">
                <div class="todo-custom-list-row ${isAct ? 'active' : ''}">
                  <button type="button"
                          class="todo-nav-item ${isAct ? 'active' : ''}"
                          aria-current="${isAct ? 'page' : 'false'}"
                          data-drop-list-id="${esc(l.id)}"
                          data-action="todo-switch-list"
                          data-list-id="${esc(l.id)}">
                    <span class="todo-nav-left">${dotSvg(safeColor(l.color), 'todo-dot-svg')}<span>${esc(l.icon)} ${esc(l.name)}</span></span>
                    ${cnt > 0 ? `<span class="todo-nav-badge">${cnt}</span>` : ''}
                  </button>
                  <button type="button" class="todo-icon-edit" data-action="todo-start-edit-list" data-list-id="${esc(l.id)}" title="Переименовать список" aria-label="Переименовать список">✎</button>
                  <button type="button" class="todo-icon-del" data-action="todo-delete-list" data-list-id="${esc(l.id)}" data-list-name="${esc(l.name)}" title="Удалить список" aria-label="Удалить список">×</button>
                </div>
                ${isEditing ? `
                  <div class="todo-edit-list-box">
                    <input class="input" id="todo-edit-list-name" value="${esc(todoUi.editListName ?? l.name)}" placeholder="Новое имя..." />
                    <div class="todo-picker-row">
                      ${LIST_ICON_PRESETS.map((ic) => `<button type="button" class="todo-icon-opt ${(todoUi.editListIcon || l.icon) === ic ? 'active' : ''}" data-action="todo-pick-edit-icon" data-icon="${esc(ic)}">${esc(ic)}</button>`).join('')}
                    </div>
                    <div class="todo-picker-row">
                      ${LIST_COLOR_PRESETS.map((cl) => `<button type="button" class="todo-color-opt ${(todoUi.editListColor || l.color) === cl ? 'active' : ''}" data-action="todo-pick-edit-color" data-color="${cl}" aria-label="${cl}"></button>`).join('')}
                    </div>
                    <div class="inline-actions">
                      <button type="button" class="btn btn-sm btn-primary" data-action="todo-save-edit-list" data-list-id="${esc(l.id)}">Сохранить</button>
                      <button type="button" class="btn btn-sm" data-action="todo-cancel-edit-list">Отмена</button>
                    </div>
                  </div>
                ` : ''}
              </div>
            `;
          }).join('')}
        </div>

        ${(snap.tags || []).length > 0 ? `
          <div class="todo-sidebar-divider"></div>
          <div class="todo-sidebar-section">
            <div class="todo-sidebar-heading"><span>Теги</span></div>
            <div class="todo-tag-cloud">
              ${snap.tags.map((tg) => `
                <button type="button" class="todo-tag-chip ${todoUi.tag === tg.tag ? 'active' : ''}" aria-pressed="${todoUi.tag === tg.tag ? 'true' : 'false'}" data-action="todo-filter-tag" data-tag="${esc(tg.tag)}">
                  #${esc(tg.tag)} <span>${tg.count}</span>
                </button>
              `).join('')}
            </div>
          </div>
        ` : ''}

        <div class="todo-focus-summary">
          <div>🍅 Фокус сегодня: <strong>${snap.focusStats?.todayMinutes || 0} мин</strong></div>
          <div class="section-sub">Сессий: ${snap.focusStats?.todaySessions || 0} · Стрик: 🔥 ${stats.streakDays || 0} дн.</div>
          <div class="section-sub">Выполнено: ${stats.completedToday || 0} сег. / ${stats.completedWeek || 0} нед.</div>
        </div>

        <div class="todo-hotkey-card">
          <div class="todo-detail-block-head">
            <span>⌨ Вброс поверх окон</span>
            <span class="pill ${snap.hotkeyStatus?.running ? 'pill-ok' : ''}">${snap.hotkeyStatus?.running ? '🟢 Активен' : '⚪ Выкл'}</span>
          </div>
          ${(() => {
            const hkOpts = ['Ctrl+Alt+Space', 'Ctrl+Alt+T', 'Alt+Shift+Space'];
            const activeHk = todoUi.selectedHotkey || snap.hotkeyStatus?.hotkey || 'Ctrl+Alt+Space';
            return `
              <select class="select u-input-compact" id="todo-hotkey-select" aria-label="Глобальная клавиша" ${snap.hotkeyStatus?.running ? 'disabled' : ''}>
                ${hkOpts.map((opt) => `<option value="${esc(opt)}" ${activeHk === opt ? 'selected' : ''}>${esc(opt)}</option>`).join('')}
              </select>
              <div class="inline-actions u-wrap">
                ${snap.hotkeyStatus?.running
                  ? `<button type="button" class="btn btn-sm btn-danger" data-action="todo-hotkey-stop">⏹ Стоп</button>`
                  : `<button type="button" class="btn btn-sm btn-primary" data-action="todo-hotkey-start">▶ Запустить</button>`}
                <button type="button" class="btn btn-sm" data-action="todo-hotkey-cmd" title="Команда запуска и автозапуск Windows">${dfIcon('terminal')} Команда</button>
              </div>
            `;
          })()}
        </div>
      </aside>

      <section class="todo-main">
        ${activeSmartList === 'commercial_ideas' ? renderCommercialIdeasPanel(state.dashboard, state) : `
        <header class="todo-main-head" data-accent="${esc(headerAccent)}">
          <div>
            <h2 class="todo-main-title">${esc(headerTitle)}</h2>
            <div class="section-sub">${esc(headerSub)}</div>
            ${activeSmartList === 'my_day' && stats.myDayTotal > 0 ? `
              <div class="todo-day-progress">
                <div class="todo-day-bar">${barSvg(stats.myDayPct, 'todo-day-bar-fill')}</div>
                <span class="section-sub">${stats.myDayDone}/${stats.myDayTotal} (${stats.myDayPct}%)</span>
              </div>
            ` : ''}
          </div>
          <div class="inline-actions u-wrap">
            ${(snap.counts?.overdue || 0) > 0 ? `
              <button type="button" class="btn btn-sm btn-warn" data-action="todo-reschedule-overdue" title="Перенести все просроченные задачи на сегодня и добавить в Мой день">${dfIcon('calendar')} Просроченные (${snap.counts.overdue}) → Сегодня</button>
            ` : ''}
            ${activeSmartList === 'my_day' && (snap.suggestions || []).length > 0 ? `
              <button type="button" class="btn btn-sm ${todoUi.showSuggestions ? 'btn-primary' : ''}" data-action="todo-toggle-suggestions">✨ Предложения (${snap.suggestions.length})</button>
            ` : ''}
            <button type="button" class="btn btn-sm ${todoUi.viewMode !== 'kanban' ? 'btn-primary' : ''}" data-action="todo-set-viewmode" data-mode="list">☰ Список</button>
            <button type="button" class="btn btn-sm ${todoUi.viewMode === 'kanban' ? 'btn-primary' : ''}" data-action="todo-set-viewmode" data-mode="kanban">▦ Канбан</button>
            <button type="button" class="btn btn-sm ${todoUi.bulkMode ? 'btn-primary' : ''}" data-action="todo-toggle-bulk">☑ Выбор</button>
            <button type="button" class="btn btn-sm" data-action="todo-undo" ${snap.undoCount > 0 ? '' : 'disabled'} title="Отменить последнее действие (Ctrl+Z)">↶ Отменить (${snap.undoCount || 0})</button>
            <button type="button" class="btn btn-sm" data-action="todo-open-import" title="Импортировать задачи из JSON">⬆ Импорт</button>
            <button type="button" class="btn btn-sm" data-action="todo-export" data-format="json">⬇ JSON</button>
            <button type="button" class="btn btn-sm" data-action="todo-export" data-format="markdown">⬇ MD</button>
          </div>
        </header>

        <div class="todo-capture">
          <div class="todo-capture-row">
            <input class="input todo-capture-input" id="todo-capture-input" value="${esc(todoUi.captureText || '')}" aria-label="Быстрый ввод задачи или идеи" placeholder="+ Добавить мысль или задачу (Q)... Например: Проверить релиз завтра в 10:00 !1 #работа @мойдень" />
            <button type="button" class="btn btn-primary" data-action="todo-quick-add">+ Добавить</button>
          </div>
          <div class="todo-nlp-preview" id="todo-nlp-preview">${previewHtml}</div>
        </div>

        <div class="todo-toolbar">
          <input class="input todo-search-input" id="todo-search-input" value="${esc(todoUi.search || '')}" aria-label="Поиск по задачам" placeholder="🔎 FTS5 поиск по заголовкам, заметкам, шагам, #тегам..." />
          <div class="inline-actions">
            <select class="select todo-compact-select" id="todo-sort-select" aria-label="Сортировка задач">
              ${SORT_OPTIONS.map((so) => `<option value="${esc(so.id)}" ${(todoUi.sortBy || 'smart') === so.id ? 'selected' : ''}>${esc(so.label)}</option>`).join('')}
            </select>
            ${[0, 1, 2, 3, 4].map((p) => `
              <button type="button" class="btn btn-sm ${(todoUi.priority || 0) === p ? 'btn-primary' : ''}" data-action="todo-filter-priority" data-priority="${p}">${p === 0 ? 'Все' : `P${p}`}</button>
            `).join('')}
            ${todoUi.tag ? `<button type="button" class="btn btn-sm btn-warn" data-action="todo-clear-tag">#${esc(todoUi.tag)} ×</button>` : ''}
          </div>
        </div>

        ${todoUi.bulkMode ? `
          <div class="todo-bulk-bar">
            <span class="section-sub">Выбрано: <strong>${selectedIds.length}</strong></span>
            <div class="inline-actions u-wrap">
              <button type="button" class="btn btn-sm" data-action="todo-bulk-select-all">Выбрать все</button>
              <button type="button" class="btn btn-sm" data-action="todo-bulk-run" data-op="my_day" ${selectedIds.length === 0 ? 'disabled' : ''}>☀ В Мой день</button>
              <button type="button" class="btn btn-sm" data-action="todo-bulk-run" data-op="important" ${selectedIds.length === 0 ? 'disabled' : ''}>★ Важно</button>
              <button type="button" class="btn btn-sm btn-ok" data-action="todo-bulk-run" data-op="complete" ${selectedIds.length === 0 ? 'disabled' : ''}>✓ Готово</button>
              <button type="button" class="btn btn-sm btn-danger" data-action="todo-bulk-run" data-op="delete" ${selectedIds.length === 0 ? 'disabled' : ''}>${dfIcon('trash')} Удалить</button>
              <button type="button" class="btn btn-sm" data-action="todo-toggle-bulk" aria-label="Выйти из массового выбора">${dfIcon('close', { size: 12 })} Готово</button>
            </div>
          </div>
        ` : ''}

        ${activeSmartList === 'my_day' && todoUi.showSuggestions && (snap.suggestions || []).length > 0 ? `
          <div class="todo-suggestions">
            <div class="todo-detail-block-head">
              <span>✨ Предложения для «Моего дня»</span>
              <button type="button" class="btn btn-sm" data-action="todo-toggle-suggestions">Скрыть</button>
            </div>
            <div class="todo-suggestions-grid">
              ${snap.suggestions.map((sg) => `
                <div class="todo-suggestion-item">
                  <div>
                    <strong>${esc(sg.title)}</strong>
                    <div class="section-sub">P${esc(sg.priority)}${sg.dueMeta?.label ? ` · ${esc(sg.dueMeta.label)}` : ''}</div>
                  </div>
                  <button type="button" class="btn btn-sm btn-primary" data-action="todo-add-suggestion" data-task-id="${esc(sg.id)}">+ В Мой день</button>
                </div>
              `).join('')}
            </div>
          </div>
        ` : ''}

        <div class="todo-content-scroll">
          ${todoUi.viewMode === 'kanban'
            ? renderKanbanView(snap.tasks || [], todoUi.selectedTaskId, listsById, bulkUi)
            : renderTaskGroups(snap.tasks || [], activeSmartList, todoUi.selectedTaskId, listsById, Boolean(todoUi.completedCollapsed), bulkUi)}
        </div>
        `}
      </section>

      ${activeSmartList === 'commercial_ideas' ? '' : renderDetailsDrawer(selectedTask, lists, todoUi)}
    </div>
  `;
}

registerView({
  id: 'todo-planner',
  render: renderTodoViewHtml,
});
