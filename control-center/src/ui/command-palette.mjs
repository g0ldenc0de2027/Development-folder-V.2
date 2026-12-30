import { parseTodoQuickInput } from '../core/todo-nlp.mjs';
import { esc } from './components.mjs';

export function buildCommandPaletteItems(dashboard, rawQuery = '') {
  if (!dashboard) return [];
  const items = [];
  const trimmed = String(rawQuery || '').trim();

  // Instant Ctrl+K quick capture when query starts with "+ " or "todo "
  const quickMatch = /^(?:\+\s*|todo\s+)(.+)$/i.exec(trimmed);
  if (quickMatch && quickMatch[1].trim()) {
    const captureText = quickMatch[1].trim();
    const parsed = parseTodoQuickInput(captureText);
    const metaParts = parsed.tokens.map((t) => t.label).slice(0, 4);
    items.push({
      id: 'todo:quick-add',
      label: `Создать задачу в To-Do: ${parsed.title || captureText}`,
      meta: metaParts.length ? metaParts.join(' · ') : 'Входящие / Идеи',
      kind: 'todo-quick-add',
      rawInput: captureText,
    });
  }

  const groupTitleById = new Map((dashboard.groups || []).map((g) => [g.id, g.shortTitle || g.title]));
  for (const mod of dashboard.modules || []) {
    const grpLabel = groupTitleById.get(mod.group) || mod.group || 'Раздел';
    items.push({
      id: `tab:${mod.id}`,
      label: `Перейти: ${mod.title}`,
      meta: `${grpLabel} → ${mod.shortTitle || mod.id}`,
      kind: 'switch-tab',
      tab: mod.id,
    });
  }

  items.push(
    { id: 'act:toggle-view-mode', label: 'Переключить режим: Минимальный ⇄ Расширенный (Alt+M)', meta: 'Режим', kind: 'toggle-view-mode' },
    { id: 'act:create-project', label: '+ Создать проект (папка, GitHub, стек, Design Studio)...', meta: 'Проект', kind: 'open-create-project' },
    { id: 'act:spec-studio', label: 'Spec Studio (ТЗ, 6 усилений, TAMAS, Baseline/CR)...', meta: 'ТЗ', kind: 'open-spec-studio' },
    { id: 'act:open-workspace', label: '📁 Выбрать или создать папку проекта...', meta: 'Проект', kind: 'open-workspace-modal' },
    { id: 'act:open-backup-folder', label: 'Папка бэкапов (выбор, диск, подпапки проектов, автопилот)...', meta: 'Бэкапы', kind: 'open-backup-folder-modal' },
    { id: 'act:commercial-ideas', label: 'Коммерческие идеи ↔ Radar Scout Pro (GO / WATCH / NO-GO)...', meta: 'Идеи', kind: 'open-commercial-ideas' },
    { id: 'act:code-graph', label: 'Локальный граф кода (DF Code Graph · Blast Radius)', meta: 'Граф', kind: 'open-code-graph' },
    { id: 'act:mcp-installer', label: 'Автоподключение DF MCP во все IDE и CLI', meta: 'ИИ-Флот', kind: 'open-mcp-installer' },
    { id: 'act:df-studio-mcp', label: 'DF Studio MCP Cockpit (все 41 инструмент df-studio)...', meta: 'MCP · 41', kind: 'open-df-studio-mcp' },
    { id: 'act:improvement-journal', label: 'Журнал улучшений (IMP-NNNN, трибунал ИИ, БЗ)', meta: 'Качество', kind: 'open-improvement-journal' },
    { id: 'act:nightly-audit', label: 'Запустить Ночной аудит (Free · WorkBuddy + MiMo)', meta: 'Аудит', kind: 'run-nightly-audit' },
    { id: 'act:shelfware-audit', label: 'Проверить спящие модули (No-Shelfware Audit)', meta: 'Аудит', kind: 'run-shelfware-audit' },
    { id: 'act:open-shared-kb', label: '📚 Подключить общую Базу Знаний...', meta: 'БЗ', kind: 'open-shared-kb' },
    { id: 'act:open-ds-quick', label: 'DF Design Studio — тема, плотность, акценты, RTL', meta: 'Studio', kind: 'open-ds-quick' },
    { id: 'act:ai-dialog', label: '💬 Открыть: Чат с ИИ (dialog.v1)', meta: 'Диалог', kind: 'switch-tab', tab: 'ai-dialog' },
    { id: 'act:analytics-sync', label: 'Проекты: Загрузить/обновить сроки, стоимость ₽/$ и Velocity', meta: 'Проекты', kind: 'quick-tool', tool: 'app_project_analytics_query', args: { action: 'sync', autoStart: true } },
    { id: 'act:probe', label: 'Команда: Опросить живые каталоги ИИ и квоты', meta: 'ИИ-Флот', kind: 'quick-tool', tool: 'app_probe_fleet' },
    { id: 'act:usage', label: 'Команда: Пересчитать токены и стоимость (Сегодня/7д/30д)', meta: 'ИИ-Флот', kind: 'quick-tool', tool: 'app_refresh_usage' },
    { id: 'act:doctor', label: 'Команда: Запустить диагностику среды (df doctor)', meta: 'Проекты', kind: 'quick-tool', tool: 'app_run_doctor' },
    { id: 'act:prs', label: 'Команда: Обновить открытые PR и Hosted CI', meta: 'Конвейер', kind: 'quick-tool', tool: 'app_refresh_prs' },
    { id: 'act:skills-rules', label: 'Перейти: SKILLS and RULES (навыки и правила DF)', meta: 'Оператор', kind: 'open-skills-rules' },
    { id: 'act:add-ai', label: 'Добавить новый ИИ / IDE провайдер...', meta: 'ИИ-Флот', kind: 'open-add-provider' },
    { id: 'act:add-ext', label: 'Добавить новую команду-расширение Папки разработчика...', meta: 'Эталон', kind: 'open-add-extension' },
  );

  if (dashboard?.hostMode === 'desktop' && dashboard?.hostCapabilities?.hasTokenWatch === true) {
    items.unshift({
      id: 'act:token-watch',
      label: 'Token Watch — светофор квоты и контекста (0 токенов)',
      meta: 'Квота',
      kind: 'open-token-watch',
    });
  }

  // Surface personal To-Do tasks in Ctrl+K for instant jump (filtered before slicing in renderCommandPaletteModal)
  const todoTasks = (dashboard.summaries?.['todo-planner']?.tasks || [])
    .filter((t) => t.status !== 'done');
  let addedTodoCount = 0;
  for (const td of todoTasks) {
    if (!trimmed && addedTodoCount >= 12) break;
    items.push({
      id: `todo:${td.id}`,
      label: `☑ To-Do: ${td.title}`,
      meta: `P${td.priority}${td.dueDate ? ` · ${td.dueDate}` : ''}`,
      kind: 'todo-jump-task',
      taskId: td.id,
    });
    addedTodoCount += 1;
  }

  const tickets = dashboard.summaries?.['queue-workbenches']?.tickets || [];
  for (const t of tickets) {
    items.push({
      id: `ticket:${t.id}`,
      label: `Тикет ${t.id}: ${t.title}`,
      meta: t.status,
      kind: 'open-ticket',
      ticketId: t.id,
    });
  }

  const exts = dashboard.summaries?.['extensions-system']?.extensions || [];
  for (const ext of exts) {
    items.push({
      id: `ext:${ext.id}`,
      label: `Расширение: ${ext.title}`,
      meta: ext.category,
      kind: 'jump-extension',
      extensionId: ext.id,
    });
  }

  const isDesktop = dashboard?.hostMode === 'desktop' && dashboard?.hostCapabilities?.fullControlCenter !== true;
  const desktopAllowedKinds = new Set(['switch-tab', 'toggle-view-mode', 'open-ticket']);
  if (dashboard?.hostCapabilities?.hasWorkspacePicker === true) {
    desktopAllowedKinds.add('open-workspace-modal');
  }
  if (dashboard?.hostCapabilities?.hasTokenWatch === true) {
    desktopAllowedKinds.add('open-token-watch');
  }
  if (dashboard?.hostCapabilities?.hasImprovementJournal === true) {
    desktopAllowedKinds.add('open-improvement-journal');
  }
  if (dashboard?.hostCapabilities?.hasCommercialIdeas === true) {
    desktopAllowedKinds.add('open-commercial-ideas');
  }
  const desktopAllowedTools = new Set(
    Array.isArray(dashboard?.hostCapabilities?.allowedTools)
      ? dashboard.hostCapabilities.allowedTools
      : ['app_get_dashboard', 'app_project_analytics_query', 'app_kb_action', 'app_read_log'],
  );
  if (isDesktop) {
    return items.filter((it) => (
      desktopAllowedKinds.has(it.kind)
      || (it.kind === 'quick-tool' && desktopAllowedTools.has(it.tool))
    ));
  }
  return items;
}

export function renderCommandPaletteModal(state) {
  if (!state.cmdPaletteOpen) return '';
  const q = String(state.cmdQuery || '').trim().toLowerCase();
  const all = buildCommandPaletteItems(state.dashboard, state.cmdQuery || '');
  const filtered = (q
    ? all.filter((it) => it.kind === 'todo-quick-add' || it.label.toLowerCase().includes(q) || String(it.meta || '').toLowerCase().includes(q))
    : all
  ).slice(0, 18);

  const selectedIdx = filtered.length > 0 ? Math.max(0, Math.min(filtered.length - 1, Number(state.cmdSelectedIdx) || 0)) : -1;
  const activeDescendantAttr = selectedIdx >= 0 ? `aria-activedescendant="cmdk-opt-${selectedIdx}"` : '';

  return `
    <div class="backdrop top" data-action="close-modal">
      <div class="cmdk-box" role="dialog" aria-modal="true" aria-label="Командная палитра">
        <input class="cmdk-input" id="cmdk-search-input" role="combobox" aria-expanded="true" aria-controls="cmdk-listbox" aria-autocomplete="list" ${activeDescendantAttr} aria-label="Поиск команд или + новая задача" placeholder="Поиск или «+ Задача завтра 15:00 !1 #тег»..." value="${esc(state.cmdQuery || '')}" autofocus />
        <div class="cmdk-list" id="cmdk-listbox" role="listbox" aria-label="Команды">
          ${filtered.length > 0 ? filtered.map((it, idx) => `
            <button id="cmdk-opt-${idx}" role="option" tabindex="-1" aria-selected="${idx === selectedIdx ? 'true' : 'false'}" class="cmdk-item ${idx === selectedIdx ? 'selected' : ''}" data-action="exec-cmdk"
              data-kind="${esc(it.kind)}" data-tab="${esc(it.tab || '')}" data-tool="${esc(it.tool || '')}"
              data-ticket="${esc(it.ticketId || '')}" data-ext="${esc(it.extensionId || '')}"
              data-todo-id="${esc(it.taskId || '')}" data-raw-input="${esc(it.rawInput || '')}">
              <span>${esc(it.label)}</span>
              <span class="pill">${esc(it.meta || '')}</span>
            </button>`).join('') : '<div class="section-sub df-pad-10">Ничего не найдено</div>'}
        </div>
      </div>
    </div>
  `;
}
