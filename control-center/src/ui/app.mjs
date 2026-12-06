import { renderCommandPaletteModal } from './command-palette.mjs';
import { esc } from './components.mjs';
import { createAntigravityTransport } from './transport.mjs';
import { renderTicketDrawer } from './views/delivery-views.mjs';
import './views/engineering-views.mjs';
import './views/operations-views.mjs';
import { getView } from './views/registry.mjs';

const transport = createAntigravityTransport();

const state = {
  dashboard: null,
  activeTab: 'mission-control',
  hostCaps: {},
  autoRefresh: true,
  refreshTimer: null,
  loading: true,
  selectedManifest: '',
  tasksViewMode: 'kanban',
  v2TaskSearch: '',
  v2TaskStatusFilter: 'all',
  createAiTicketModal: false,
  newV2TaskModal: false,
  queueFilter: 'all',
  extendedFilter: 'all',
  fleetSearch: '',
  showHiddenCodex: false,
  usagePeriod: 'today',
  selectedTicketId: null,
  ticketOverrides: {},
  selectedEngTarget: 'v2:main',
  factoryName: 'demo-app-v1',
  factorySelectedProfiles: ['ts-web'],
  kbQuery: '',
  cmdPaletteOpen: false,
  cmdQuery: '',
  artifactModal: null,
  pricingModal: null,
  addProviderModal: false,
  addExtensionModal: false,
  confirmModal: null,
  selectedLogSource: '',
  logContent: '',
  logTitle: '',
  logFilter: 'ALL',
  logSearch: '',
  toasts: [],
};

function addToast(message, kind = 'ok') {
  const id = `${Date.now()}-${Math.random().toString(16).slice(2, 6)}`;
  state.toasts.push({ id, message, kind });
  renderToasts();
  setTimeout(() => {
    state.toasts = state.toasts.filter((t) => t.id !== id);
    renderToasts();
  }, 4200);
}

function renderToasts() {
  const stack = document.getElementById('toast-stack');
  if (!stack) return;
  stack.innerHTML = state.toasts
    .map((t) => `<div class="toast ${t.kind === 'err' ? 'toast-err' : 'toast-ok'}">${esc(t.message)}</div>`)
    .join('');
}

function isUserEditingInput() {
  const active = document.activeElement;
  if (!active) return false;
  const tag = active.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
    const type = active.getAttribute('type') || '';
    if (type !== 'checkbox' && type !== 'radio') return true;
  }
  return false;
}

let refreshInFlight = null;
let refreshSeq = 0;

function getViewerPort() {
  const raw = Number(state.dashboard?.summaries?.['queue-workbenches']?.projectViewer?.port);
  return Number.isInteger(raw) && raw >= 1024 && raw <= 65535 ? raw : 8765;
}

async function refreshDashboard(skipPrFetch = true, { background = false } = {}) {
  if (background && refreshInFlight) {
    return refreshInFlight;
  }
  const seq = ++refreshSeq;
  const run = (async () => {
    try {
      const data = await transport.callTool('app_get_dashboard', { skipPrFetch });
      if (data && seq === refreshSeq) {
        state.dashboard = data;
        const manifests = data.summaries?.['queue-workbenches']?.manifests || [];
        if (!state.selectedManifest && manifests.length > 0) {
          state.selectedManifest = manifests[0];
        }
      }
    } catch (err) {
      if (!background && seq === refreshSeq) addToast(err.message || 'Ошибка обновления данных', 'err');
    } finally {
      if (refreshInFlight === run) refreshInFlight = null;
      if (seq === refreshSeq) {
        state.loading = false;
        if (!(background && isUserEditingInput())) {
          render();
        }
      }
    }
  })();
  refreshInFlight = run;
  return run;
}

function renderModals() {
  if (state.cmdPaletteOpen) {
    return renderCommandPaletteModal(state);
  }
  if (state.pricingModal) {
    const pm = state.pricingModal;
    return `
      <div class="backdrop center" data-action="close-modal">
        <div class="modal" onclick="event.stopPropagation()">
          <div class="modal-head"><strong>Тариф модели: ${esc(pm.modelKey)}</strong><button class="btn btn-sm" data-action="close-modal">✕</button></div>
          <div class="modal-body">
            <div class="field-row">
              <div class="field"><label>Input $/1M</label><input class="input" type="number" step="0.001" id="pm-in" value="${esc(pm.inputPer1M)}" /></div>
              <div class="field"><label>Cached $/1M</label><input class="input" type="number" step="0.001" id="pm-cached" value="${esc(pm.cachedInputPer1M)}" /></div>
              <div class="field"><label>Output $/1M</label><input class="input" type="number" step="0.001" id="pm-out" value="${esc(pm.outputPer1M)}" /></div>
            </div>
            <div class="field">
              <label>Режим биллинга</label>
              <select class="select" id="pm-mode">
                <option value="subscription_included" ${pm.billingMode === 'subscription_included' ? 'selected' : ''}>Включено в подписку (справочный API-эквивалент)</option>
                <option value="api_payg" ${pm.billingMode === 'api_payg' ? 'selected' : ''}>API Pay-As-You-Go</option>
              </select>
            </div>
          </div>
          <div class="modal-foot">
            <button class="btn btn-sm" data-action="close-modal">Отмена</button>
            <button class="btn btn-sm btn-primary" data-action="save-price">Сохранить тариф</button>
          </div>
        </div>
      </div>`;
  }
  if (state.addProviderModal) {
    return `
      <div class="backdrop center" data-action="close-modal">
        <div class="modal" onclick="event.stopPropagation()">
          <div class="modal-head"><strong>Добавить новый ИИ / IDE провайдер</strong><button class="btn btn-sm" data-action="close-modal">✕</button></div>
          <div class="modal-body">
            <div class="field-row">
              <div class="field"><label>ID (латиница)</label><input class="input" id="np-id" placeholder="new-ai-ide" /></div>
              <div class="field"><label>Название</label><input class="input" id="np-name" placeholder="New AI IDE" /></div>
            </div>
            <div class="field-row">
              <div class="field"><label>Вендор</label><input class="input" id="np-vendor" placeholder="custom" /></div>
              <div class="field"><label>Режим</label><select class="select" id="np-mode"><option value="cli_headless">CLI Headless</option><option value="relay_workbench">IDE Relay Workbench</option></select></div>
            </div>
            <div class="field-row">
              <div class="field"><label>CLI команда</label><input class="input" id="np-cmd" placeholder="mycli" /></div>
              <div class="field"><label>Флаг модели</label><input class="input" id="np-mflag" value="--model" /></div>
            </div>
            <div class="field"><label>Модели (через запятую)</label><input class="input" id="np-models" placeholder="model-v1, model-pro" /></div>
          </div>
          <div class="modal-foot">
            <button class="btn btn-sm" data-action="close-modal">Отмена</button>
            <button class="btn btn-sm btn-primary" data-action="submit-add-provider">Зарегистрировать</button>
          </div>
        </div>
      </div>`;
  }
  if (state.createAiTicketModal) {
    const fleet = state.dashboard?.summaries?.['fleet-models'] || {};
    const allProviders = [...(fleet.primary || []), ...(fleet.extended || [])];
    const manifests = state.dashboard?.summaries?.['queue-workbenches']?.manifests || [];
    return `
      <div class="backdrop center" data-action="close-modal">
        <div class="modal" style="width:min(620px,100%);" onclick="event.stopPropagation()">
          <div class="modal-head"><strong>Поставить новую задачу ИИ-оркестратору</strong><button class="btn btn-sm" data-action="close-modal">✕</button></div>
          <div class="modal-body">
            <div class="field-row">
              <div class="field"><label>ID задачи</label><input class="input mono" id="nt-id" placeholder="V2-T254-MY-FIX" /></div>
              <div class="field"><label>Task ID (карточка)</label><input class="input mono" id="nt-taskid" placeholder="T-254" /></div>
              <div class="field"><label>Репо</label><select class="select" id="nt-repo"><option value="V2">Development folder V.2</option><option value="KB">Knowledge_Base</option></select></div>
            </div>
            <div class="field"><label>Заголовок задачи</label><input class="input" id="nt-title" placeholder="Что нужно реализовать или исправить..." /></div>
            <div class="field-row">
              <div class="field"><label>Приоритет</label><select class="select" id="nt-prio"><option value="P0">P0 (Critical)</option><option value="P1" selected>P1 (Standard)</option><option value="P2">P2 (Normal)</option></select></div>
              <div class="field"><label>Risk Profile</label><select class="select" id="nt-risk"><option value="Lite">Lite</option><option value="Standard" selected>Standard</option><option value="Full">Full</option></select></div>
              <div class="field"><label>Манифест</label><input class="input mono" id="nt-manifest" value="${esc(state.selectedManifest || manifests[0] || 'tickets-custom.json')}" /></div>
            </div>
            <div class="field"><label>Зона файлов WriteSet (по одному пути на строку, кроме защищённых CTRL-03)</label><textarea class="input mono" rows="3" id="nt-writeset" placeholder="scripts/lib/MyModule.psm1&#10;tests/my-regressions.ps1&#10;tasks/T-254-my-fix.md"></textarea></div>
            <div class="field"><label>Критерии приёмки / ТЗ для ИИ (по одному пункту на строку)</label><textarea class="input" rows="3" id="nt-acc" placeholder="1. Добавить тест...&#10;2. Реализовать функцию..."></textarea></div>
            <div class="field"><label>Команда проверки тестов (опционально)</label><input class="input mono" id="nt-testcmd" placeholder="Оставьте пустым для дефолтного прогона" /></div>
            <div class="field-row">
              <label class="inline-actions" style="cursor:pointer;"><input type="checkbox" id="nt-run-now" /> <span>Сразу подготовить воркбенч и запустить ИИ</span></label>
              <select class="select" id="nt-agent">
                <option value="auto">auto (по Scoreboard)</option>
                ${allProviders.map((p) => `<option value="${esc(p.providerId)}">${esc(p.displayName)}</option>`).join('')}
              </select>
            </div>
          </div>
          <div class="modal-foot">
            <button class="btn btn-sm" data-action="close-modal">Отмена</button>
            <button class="btn btn-sm btn-primary" data-action="submit-create-ai-ticket">Создать задачу</button>
          </div>
        </div>
      </div>`;
  }
  if (state.newV2TaskModal) {
    return `
      <div class="backdrop center" data-action="close-modal">
        <div class="modal" onclick="event.stopPropagation()">
          <div class="modal-head"><strong>Создать канонический Git-ворктри V2 (df task new)</strong><button class="btn btn-sm" data-action="close-modal">✕</button></div>
          <div class="modal-body">
            <div class="field-row">
              <div class="field"><label>TaskId (T-NNN)</label><input class="input mono" id="vt-id" placeholder="T-254" /></div>
              <div class="field"><label>Slug (kebab-case)</label><input class="input mono" id="vt-slug" placeholder="feature-short-slug" /></div>
            </div>
            <div class="field"><label>Заголовок карточки</label><input class="input" id="vt-title" placeholder="Краткое название задачи" /></div>
          </div>
          <div class="modal-foot">
            <button class="btn btn-sm" data-action="submit-new-v2-task" data-mode="task_new_dryrun">🔍 Предпросмотр (Dry-Run)</button>
            <button class="btn btn-sm btn-primary" data-action="submit-new-v2-task" data-mode="task_new_create">🚀 Создать .worktrees/T-NNN</button>
          </div>
        </div>
      </div>`;
  }
  if (state.addExtensionModal) {
    return `
      <div class="backdrop center" data-action="close-modal">
        <div class="modal" onclick="event.stopPropagation()">
          <div class="modal-head"><strong>Добавить команду-расширение Папки разработчика</strong><button class="btn btn-sm" data-action="close-modal">✕</button></div>
          <div class="modal-body">
            <div class="field-row">
              <div class="field"><label>ID расширения</label><input class="input" id="ne-id" placeholder="df-my-check" /></div>
              <div class="field"><label>Категория</label><input class="input" id="ne-cat" value="Custom" /></div>
            </div>
            <div class="field"><label>Название кнопки/карточки</label><input class="input" id="ne-title" placeholder="Моя проверка df" /></div>
            <div class="field"><label>Описание</label><input class="input" id="ne-desc" placeholder="Запускает подкоманду df.ps1 с выводом JSON" /></div>
            <div class="field"><label>Аргументы df.ps1 (через пробел)</label><input class="input mono" id="ne-sub" placeholder="pr status -Json" /></div>
            <label class="inline-actions"><input type="checkbox" id="ne-target" /> Подставлять выбранный -ProjectRoot</label>
          </div>
          <div class="modal-foot">
            <button class="btn btn-sm" data-action="close-modal">Отмена</button>
            <button class="btn btn-sm btn-primary" data-action="submit-add-extension">Добавить в панель</button>
          </div>
        </div>
      </div>`;
  }
  if (state.artifactModal) {
    return `
      <div class="backdrop center" data-action="close-modal">
        <div class="modal" style="width:min(840px,100%);" onclick="event.stopPropagation()">
          <div class="modal-head"><strong>${esc(state.artifactModal.title)}</strong><button class="btn btn-sm" data-action="close-modal">✕</button></div>
          <div class="modal-body"><div class="log-viewer">${esc(state.artifactModal.content)}</div></div>
        </div>
      </div>`;
  }
  if (state.confirmModal) {
    return `
      <div class="backdrop center" data-action="close-modal">
        <div class="modal" onclick="event.stopPropagation()">
          <div class="modal-head"><strong>${esc(state.confirmModal.title)}</strong><button class="btn btn-sm" data-action="close-modal">✕</button></div>
          <div class="modal-body"><div>${esc(state.confirmModal.message)}</div></div>
          <div class="modal-foot">
            <button class="btn btn-sm" data-action="close-modal">Отмена</button>
            <button class="btn btn-sm btn-danger" data-action="confirm-modal-ok">Подтвердить</button>
          </div>
        </div>
      </div>`;
  }
  return '';
}

function render() {
  const root = document.getElementById('app-root');
  if (!root) return;
  if (!state.dashboard) {
    root.innerHTML = `<div class="boot-loader"><div class="boot-spinner"></div><div>Подключение к DF Control Center...</div></div>`;
    return;
  }

  const prevLogEl = document.getElementById('main-log-viewer');
  const prevLogScroll = prevLogEl ? prevLogEl.scrollTop : 0;
  const winScrollY = window.scrollY;

  const d = state.dashboard;
  const mc = d.summaries['mission-control'] || {};
  const modules = d.modules || [];
  const groups = d.groups?.length ? d.groups : [
    { id: 'operations', title: 'Пульт и ИИ-Флот' },
    { id: 'delivery', title: 'Конвейер и PR' },
    { id: 'engineering', title: 'Инженерия V2' },
    { id: 'system', title: 'Расширения' },
  ];

  const activeMod = modules.find((m) => m.id === state.activeTab) || modules[0];
  const viewPlugin = getView(activeMod?.id || 'mission-control');
  const bodyHtml = viewPlugin ? viewPlugin.render(state) : '<div class="section-sub">Раздел не зарегистрирован.</div>';

  root.innerHTML = `
    <div class="cc-layout">
      <aside class="cc-sidebar">
        <div class="cc-brand">
          <div class="cc-logo">DF</div>
          <div>
            <div class="cc-brand-title">Control Center</div>
            <div class="cc-brand-ver">v${esc(d.version || '1.0.0')} · Studio</div>
          </div>
        </div>

        <button class="cmdk-trigger" data-action="open-cmdk">
          <span>🔎 Поиск и команды...</span>
          <span class="kbd">Ctrl+K</span>
        </button>

        ${groups.map((g) => {
          const items = modules.filter((m) => (m.group || 'operations') === g.id);
          if (items.length === 0) return '';
          return `
            <div class="nav-group">
              <div class="nav-group-label">${esc(g.title)}</div>
              ${items.map((m) => `
                <button class="nav-item ${state.activeTab === m.id ? 'active' : ''}" data-action="switch-tab" data-tab="${esc(m.id)}">
                  <span class="nav-item-left"><span class="nav-icon">${esc(m.icon || '•')}</span><span>${esc(m.title)}</span></span>
                  ${m.badge ? `<span class="nav-badge">${esc(m.badge)}</span>` : ''}
                </button>`).join('')}
            </div>`;
        }).join('')}

        <div class="sidebar-foot">
          <div>Очередь: <strong>${mc.queuePaused ? 'НА ПАУЗЕ' : 'АКТИВНА'}</strong></div>
          <div>Обновлено: ${esc(new Date(d.generatedAtUtc).toLocaleTimeString('ru-RU'))}</div>
        </div>
      </aside>

      <div class="cc-workspace">
        <header class="cc-topbar">
          <div class="cc-view-heading">
            <div class="cc-view-title">
              <span>${esc(activeMod?.title || d.product)}</span>
              ${mc.queuePaused ? '<span class="pill pill-warn">ПАУЗА ОЧЕРЕДИ</span>' : '<span class="pill pill-ok">ОНЛАЙН</span>'}
            </div>
            <div class="cc-view-desc">${esc(activeMod?.description || '')}</div>
          </div>
          <div class="cc-toolbar">
            <button class="btn btn-sm" data-action="open-cmdk">⌘K</button>
            <label class="inline-actions section-sub" style="cursor:pointer;">
              <input type="checkbox" data-action="toggle-auto-refresh" ${state.autoRefresh ? 'checked' : ''} />
              <span>Авто</span>
            </label>
            <button class="btn btn-sm" data-action="refresh-now">↻ Обновить</button>
            <button class="btn btn-sm ${mc.queuePaused ? 'btn-ok' : 'btn-warn'}" data-action="toggle-pause">
              ${mc.queuePaused ? '▶ Снять паузу' : '⏸ Пауза'}
            </button>
            <button class="btn btn-sm btn-danger" data-action="emergency-stop">⏹ Стоп всё</button>
          </div>
        </header>

        <nav class="cc-compact-nav">
          ${modules.map((m) => `
            <button class="btn btn-sm ${state.activeTab === m.id ? 'btn-primary' : ''}" data-action="switch-tab" data-tab="${esc(m.id)}">
              ${esc(m.shortTitle || m.title)} ${m.badge ? `(${esc(m.badge)})` : ''}
            </button>`).join('')}
        </nav>

        <main class="cc-content">${bodyHtml}</main>
      </div>
    </div>
    ${renderTicketDrawer(state)}
    ${renderModals()}
    <div id="toast-stack" class="toast-stack"></div>
  `;

  renderToasts();
  const nextLogEl = document.getElementById('main-log-viewer');
  if (nextLogEl && prevLogScroll > 0) nextLogEl.scrollTop = prevLogScroll;
  if (winScrollY > 0) window.scrollTo(0, winScrollY);
  if (state.cmdPaletteOpen) {
    document.getElementById('cmdk-search-input')?.focus();
  }
}

function readProviderForm(cardEl) {
  const getVal = (sel) => cardEl.querySelector(sel)?.value ?? '';
  const enabledEl = cardEl.querySelector('[data-field="enabled"]');
  return {
    enabled: Boolean(enabledEl?.checked),
    model: getVal('[data-field="model"]'),
    reasoningEffort: getVal('[data-field="reasoningEffort"]'),
    fallbackModel: getVal('[data-field="fallbackModel"]'),
    profile: getVal('[data-field="profile"]'),
    maxConcurrent: Number(getVal('[data-field="maxConcurrent"]') || 1),
    timeoutMinutes: Number(getVal('[data-field="timeoutMinutes"]') || 25),
    executionMode: getVal('[data-field="executionMode"]') || undefined,
    command: cardEl.querySelector('[data-field="command"]') ? getVal('[data-field="command"]') : undefined,
  };
}

document.addEventListener('keydown', (ev) => {
  if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'k') {
    ev.preventDefault();
    state.cmdPaletteOpen = !state.cmdPaletteOpen;
    state.cmdQuery = '';
    render();
  } else if (ev.key === 'Escape') {
    if (state.cmdPaletteOpen || state.pricingModal || state.addProviderModal || state.addExtensionModal || state.artifactModal || state.confirmModal || state.selectedTicketId) {
      state.cmdPaletteOpen = false;
      state.pricingModal = null;
      state.addProviderModal = false;
      state.addExtensionModal = false;
      state.artifactModal = null;
      state.confirmModal = null;
      state.selectedTicketId = null;
      render();
    }
  }
});

document.addEventListener('click', async (ev) => {
  const btn = ev.target.closest('[data-action]');
  if (!btn) return;
  const action = btn.dataset.action;

  try {
    if (action === 'open-cmdk') {
      state.cmdPaletteOpen = true;
      state.cmdQuery = '';
      return render();
    }
    if (action === 'exec-cmdk') {
      const kind = btn.dataset.kind;
      state.cmdPaletteOpen = false;
      if (kind === 'switch-tab') {
        state.activeTab = btn.dataset.tab;
        return render();
      }
      if (kind === 'quick-tool') {
        await transport.callTool(btn.dataset.tool, {});
        await refreshDashboard(true);
        return addToast(`Выполнено: ${btn.dataset.tool}`);
      }
      if (kind === 'open-add-provider') {
        state.activeTab = 'fleet-models';
        state.addProviderModal = true;
        return render();
      }
      if (kind === 'open-add-extension') {
        state.activeTab = 'extensions-system';
        state.addExtensionModal = true;
        return render();
      }
      if (kind === 'open-ticket') {
        state.activeTab = 'queue-workbenches';
        state.selectedTicketId = btn.dataset.ticket;
        return render();
      }
      if (kind === 'jump-extension') {
        state.activeTab = 'extensions-system';
        return render();
      }
      if (kind === 'open-viewer-tab') {
        state.activeTab = 'queue-workbenches';
        state.tasksViewMode = 'viewer';
        await transport.callTool('app_project_viewer_action', { action: 'refresh_summary', port: getViewerPort() }).catch(() => {});
        await refreshDashboard(true);
        return render();
      }
      if (kind === 'viewer-restart') {
        await transport.callTool('app_project_viewer_action', { action: 'restart', port: getViewerPort(), confirmAction: true });
        await refreshDashboard(true);
        return addToast('Project Viewer V2 перезапущен с новым токеном');
      }
    }

    if (action === 'switch-tab') {
      state.activeTab = btn.dataset.tab;
      render();
      if (state.activeTab === 'pr-release-gate' && (state.dashboard?.summaries?.['pr-release-gate']?.repos || []).length === 0) {
        await transport.callTool('app_refresh_prs', {});
        await refreshDashboard(true);
      }
      return;
    }

    if (action === 'refresh-now') return await refreshDashboard(false);
    if (action === 'probe-fleet') {
      await transport.callTool('app_probe_fleet', {});
      await refreshDashboard(true);
      return addToast('Каталоги моделей и квоты обновлены');
    }
    if (action === 'refresh-usage') {
      await transport.callTool('app_refresh_usage', {});
      await refreshDashboard(true);
      return addToast('Телеметрия и стоимость пересчитаны');
    }
    if (action === 'set-usage-period') {
      state.usagePeriod = btn.dataset.period;
      return render();
    }
    if (action === 'run-doctor') {
      await transport.callTool('app_run_doctor', {});
      await refreshDashboard(true);
      return addToast('Проверка Doctor завершена');
    }
    if (action === 'toggle-pause') {
      const paused = Boolean(state.dashboard?.summaries?.['mission-control']?.queuePaused);
      await transport.callTool('app_wave_action', { action: paused ? 'resume_queue' : 'pause_queue' });
      await refreshDashboard(true);
      return addToast(paused ? 'Очередь возобновлена' : 'Очередь поставлена на паузу');
    }
    if (action === 'run-wave') {
      const res = await transport.callTool('app_wave_action', {
        action: 'run_wave',
        manifestName: state.selectedManifest || 'tickets-manifest.json',
        confirmAction: true,
      });
      await refreshDashboard(true);
      return addToast(`Волна запущена (${res?.job?.jobId || 'ok'})`);
    }
    if (action === 'stop-job') {
      await transport.callTool('app_wave_action', { action: 'stop_process', jobId: btn.dataset.job, confirmAction: true });
      await refreshDashboard(true);
      return addToast('Процесс остановлен');
    }
    if (action === 'emergency-stop') {
      state.confirmModal = {
        title: 'Аварийная остановка всех воркеров',
        message: 'Остановить все запущенные Control Center процессы и поставить очередь на паузу?',
        onConfirm: async () => {
          await transport.callTool('app_wave_action', { action: 'emergency_stop_all', confirmAction: true });
          await refreshDashboard(true);
          addToast('Все процессы остановлены, очередь на паузе');
        },
      };
      return render();
    }
    if (action === 'confirm-modal-ok') {
      const fn = state.confirmModal?.onConfirm;
      state.confirmModal = null;
      render();
      if (fn) await fn();
      return;
    }

    // Fleet actions
    if (action === 'set-effort') {
      const card = btn.closest('[data-provider-card]');
      const input = card?.querySelector('[data-field="reasoningEffort"]');
      if (input) input.value = btn.dataset.effort;
      card?.querySelectorAll('[data-action="set-effort"]').forEach((b) => b.classList.toggle('active', b === btn));
      return;
    }
    if (action === 'add-custom-model') {
      const card = btn.closest('[data-provider-card]');
      const slug = card?.querySelector('[data-field="newCustomModel"]')?.value?.trim();
      if (!slug) return addToast('Введите slug модели', 'err');
      await transport.callTool('app_update_agent_config', { agentId: btn.dataset.provider, addCustomModel: slug });
      await refreshDashboard(true);
      return addToast(`Модель ${slug} добавлена`);
    }
    if (action === 'save-provider') {
      const card = btn.closest('[data-provider-card]');
      await transport.callTool('app_update_agent_config', { agentId: btn.dataset.provider, ...readProviderForm(card) });
      await refreshDashboard(true);
      return addToast(`Настройки ${btn.dataset.provider} сохранены`);
    }
    if (action === 'clear-cooldown') {
      await transport.callTool('app_update_agent_config', { agentId: btn.dataset.provider, clearCooldown: true });
      await refreshDashboard(true);
      return addToast(`Cooldown сброшен для ${btn.dataset.provider}`);
    }
    if (action === 'remove-provider') {
      await transport.callTool('app_remove_provider', { providerId: btn.dataset.provider });
      await refreshDashboard(true);
      return addToast(`Провайдер ${btn.dataset.provider} удалён`);
    }
    if (action === 'filter-extended') {
      state.extendedFilter = btn.dataset.filter;
      return render();
    }
    if (action === 'open-add-provider') {
      state.addProviderModal = true;
      return render();
    }
    if (action === 'submit-add-provider') {
      const modelsRaw = document.getElementById('np-models')?.value || '';
      const payload = {
        id: document.getElementById('np-id')?.value?.trim(),
        displayName: document.getElementById('np-name')?.value?.trim(),
        vendor: document.getElementById('np-vendor')?.value?.trim() || 'custom',
        executionMode: document.getElementById('np-mode')?.value || 'relay_workbench',
        command: document.getElementById('np-cmd')?.value?.trim() || '',
        modelFlag: document.getElementById('np-mflag')?.value?.trim() || '--model',
        models: modelsRaw.split(',').map((s) => s.trim()).filter(Boolean),
        enabled: true,
      };
      await transport.callTool('app_register_provider', payload);
      state.addProviderModal = false;
      await refreshDashboard(true);
      return addToast(`Зарегистрирован: ${payload.displayName}`);
    }
    if (action === 'save-policies') {
      const order = (document.getElementById('pol-failover-order')?.value || '').split(',').map((s) => s.trim()).filter(Boolean);
      await transport.callTool('app_update_policies', {
        crossVendorRequired: Boolean(document.getElementById('pol-cross-vendor')?.checked),
        enableFailover: Boolean(document.getElementById('pol-failover')?.checked),
        maxParallelWave: Number(document.getElementById('pol-max-parallel')?.value || 3),
        defaultTimeoutMinutes: Number(document.getElementById('pol-timeout')?.value || 25),
        defaultMaxAttempts: Number(document.getElementById('pol-attempts')?.value || 2),
        failoverOrder: order.length ? order : ['codex', 'claude'],
      });
      await refreshDashboard(true);
      return addToast('Политики сохранены');
    }

    // Pricing actions
    if (action === 'edit-price') {
      state.pricingModal = {
        modelKey: btn.dataset.ratekey,
        inputPer1M: Number(btn.dataset.in || 0),
        cachedInputPer1M: Number(btn.dataset.cached || 0),
        outputPer1M: Number(btn.dataset.out || 0),
        billingMode: btn.dataset.mode || 'subscription_included',
      };
      return render();
    }
    if (action === 'save-price') {
      await transport.callTool('app_update_model_pricing', {
        modelKey: state.pricingModal.modelKey,
        inputPer1M: Number(document.getElementById('pm-in')?.value || 0),
        cachedInputPer1M: Number(document.getElementById('pm-cached')?.value || 0),
        outputPer1M: Number(document.getElementById('pm-out')?.value || 0),
        billingMode: document.getElementById('pm-mode')?.value || 'subscription_included',
      });
      state.pricingModal = null;
      await refreshDashboard(true);
      return addToast('Тариф обновлён');
    }

    // Queue & Logs & PR actions
    if (action === 'set-queue-filter') { state.queueFilter = btn.dataset.filter; return render(); }
    if (action === 'inspect-ticket') { state.selectedTicketId = btn.dataset.ticket; return render(); }
    if (action === 'close-drawer' || action === 'close-drawer-backdrop') { state.selectedTicketId = null; return render(); }
    if (action === 'close-modal') {
      state.cmdPaletteOpen = false; state.pricingModal = null; state.addProviderModal = false;
      state.createAiTicketModal = false; state.newV2TaskModal = false;
      state.addExtensionModal = false; state.artifactModal = null; state.confirmModal = null;
      return render();
    }
    if (action === 'set-tasks-mode') {
      state.tasksViewMode = btn.dataset.mode;
      return render();
    }
    if (action === 'open-create-ai-ticket') {
      state.createAiTicketModal = true;
      return render();
    }
    if (action === 'submit-create-ai-ticket') {
      const ws = (document.getElementById('nt-writeset')?.value || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
      const acc = (document.getElementById('nt-acc')?.value || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
      const runNow = Boolean(document.getElementById('nt-run-now')?.checked);
      const res = await transport.callTool('app_create_ai_ticket', {
        id: document.getElementById('nt-id')?.value?.trim(),
        taskId: document.getElementById('nt-taskid')?.value?.trim() || 'T-999',
        repo: document.getElementById('nt-repo')?.value || 'V2',
        title: document.getElementById('nt-title')?.value?.trim(),
        priority: document.getElementById('nt-prio')?.value || 'P1',
        riskProfile: document.getElementById('nt-risk')?.value || 'Standard',
        manifestName: document.getElementById('nt-manifest')?.value?.trim() || 'tickets-custom.json',
        writeSet: ws,
        acceptance: acc,
        testCommand: document.getElementById('nt-testcmd')?.value?.trim() || '',
        runImmediately: runNow,
        agent: document.getElementById('nt-agent')?.value || 'auto',
        confirmAction: runNow,
      });
      state.createAiTicketModal = false;
      state.selectedManifest = res.manifestName || state.selectedManifest;
      await refreshDashboard(true);
      return addToast(res?.job ? `Задача создана и запущена (${res.job.jobId})` : `Задача ${res.ticket?.id} добавлена на доску`);
    }
    if (action === 'delete-ai-ticket') {
      await transport.callTool('app_delete_ai_ticket', { ticketId: btn.dataset.ticket, manifestName: btn.dataset.manifest, confirmAction: true });
      state.selectedTicketId = null;
      await refreshDashboard(true);
      return addToast(`Задача ${btn.dataset.ticket} удалена из манифеста`);
    }
    if (action === 'open-new-v2-task') {
      state.newV2TaskModal = true;
      return render();
    }
    if (action === 'submit-new-v2-task') {
      const res = await transport.callTool('app_df_task_action', {
        action: btn.dataset.mode,
        taskId: document.getElementById('vt-id')?.value?.trim(),
        slug: document.getElementById('vt-slug')?.value?.trim(),
        title: document.getElementById('vt-title')?.value?.trim(),
        confirmAction: btn.dataset.mode === 'task_new_create',
      });
      state.newV2TaskModal = false;
      state.tasksViewMode = 'v2';
      await refreshDashboard(true);
      return addToast(res.ok ? `df task new (${btn.dataset.mode}): OK` : 'Проверьте результат ниже', res.ok ? 'ok' : 'err');
    }
    if (action === 'df-task-cmd') {
      await transport.callTool('app_df_task_action', { action: btn.dataset.cmd });
      await refreshDashboard(true);
      return addToast(`Выполнено: ${btn.dataset.cmd}`);
    }
    if (action === 'df-task-packet') {
      await transport.callTool('app_df_task_action', { action: 'task_packet', taskId: btn.dataset.taskid });
      await refreshDashboard(true);
      return addToast(`Собран TaskPacket для ${btn.dataset.taskid}`);
    }
    if (action === 'read-v2-card') {
      const res = await transport.callTool('app_df_task_action', { action: 'read_task_card', fileName: btn.dataset.file });
      state.artifactModal = { title: res.title, content: res.content };
      return render();
    }
    if (action === 'ticket-cmd') {
      const tid = btn.dataset.ticket;
      const cmd = btn.dataset.cmd;
      const ticketObj = (state.dashboard?.summaries?.['queue-workbenches']?.tickets || []).find((x) => x.id === tid);
      const res = await transport.callTool('app_ticket_action', {
        action: cmd,
        ticketId: tid,
        manifestName: ticketObj?.manifestName || state.selectedManifest || 'tickets-manifest.json',
        agent: document.getElementById('drawer-agent')?.value || 'auto',
        model: document.getElementById('drawer-model')?.value || '',
        reasoningEffort: document.getElementById('drawer-effort')?.value || '',
      });
      await refreshDashboard(true);
      return addToast(`${cmd} (${tid}): ${res?.job?.jobId || 'OK'}`);
    }
    if (action === 'read-ticket-artifact') {
      const res = await transport.callTool('app_read_artifact', { kind: btn.dataset.kind, ticketId: btn.dataset.ticket });
      state.artifactModal = { title: res.title, content: res.content };
      return render();
    }
    if (action === 'view-job-log') {
      const res = await transport.callTool('app_read_artifact', { kind: 'job-log', jobId: btn.dataset.job });
      state.selectedLogSource = `job:${btn.dataset.job}`;
      state.logTitle = res.title;
      state.logContent = res.content;
      state.activeTab = 'logs-scoreboard';
      return render();
    }
    if (action === 'open-ide-file') {
      const ok = await transport.openWorkspaceFile(btn.dataset.path);
      return addToast(ok ? 'Открыто во вкладке IDE' : 'В текущем окне вкладка файла недоступна', ok ? 'ok' : 'err');
    }
    if (action === 'ask-coordinator-ticket') {
      await transport.sendCoordinatorMessage(`Проверь тикет ${btn.dataset.ticket} через DF Control Center.`);
      return addToast('Отправлено Координатору');
    }
    if (action === 'set-log-filter') { state.logFilter = btn.dataset.filter; return render(); }
    if (action === 'refresh-prs') {
      await transport.callTool('app_refresh_prs', {});
      await refreshDashboard(true);
      return addToast('Статусы PR обоих репозиториев обновлены');
    }
    if (action === 'open-link') { await transport.openExternalLink(btn.dataset.url); return; }
    if (action === 'viewer-cmd') {
      const cmd = btn.dataset.cmd || 'status';
      const res = await transport.callTool('app_project_viewer_action', {
        action: cmd,
        port: getViewerPort(),
        confirmAction: ['start', 'restart', 'stop'].includes(cmd),
      });
      await refreshDashboard(true);
      const pv = res?.projectViewer;
      if (cmd === 'start') return addToast(pv?.url ? `Project Viewer V2 запущен (:${pv.port})` : 'Project Viewer V2 запущен');
      if (cmd === 'restart') return addToast(pv?.url ? 'Project Viewer V2 перезапущен (новый токен)' : 'Project Viewer V2 перезапущен');
      if (cmd === 'stop') return addToast('Project Viewer V2 остановлен');
      return addToast('Сводка Project Viewer V2 обновлена');
    }
    if (action === 'open-viewer-url') {
      const url = btn.dataset.url || '';
      const opened = await transport.openExternalLink(url);
      if (!opened && url) {
        await navigator.clipboard.writeText(url).catch(() => {});
        return addToast('Ссылка скопирована (откройте в браузере)');
      }
      return;
    }
    if (action === 'copy-viewer-url') {
      const url = btn.dataset.url || '';
      if (url) {
        await navigator.clipboard.writeText(url);
        return addToast('Ссылка Project Viewer V2 скопирована');
      }
      return;
    }
    if (action === 'copy-batch-summary') {
      await navigator.clipboard.writeText(state.dashboard?.summaries?.['pr-release-gate']?.batchSummaryMarkdown || '');
      return addToast('Батч-сводка PR скопирована');
    }
    if (action === 'send-batch-coordinator') {
      await transport.sendCoordinatorMessage(`Сверь готовность батча PR к squash-merge:\n\n${state.dashboard?.summaries?.['pr-release-gate']?.batchSummaryMarkdown || ''}`);
      return addToast('Отправлено Координатору');
    }

    // Engineering V2 actions: Factory, Spec/Gate, KB, Backup, Extensions
    if (action === 'toggle-fac-profile') {
      const pid = btn.dataset.profile;
      const set = new Set(state.factorySelectedProfiles);
      if (btn.checked) set.add(pid); else set.delete(pid);
      state.factorySelectedProfiles = [...set];
      return;
    }
    if (action === 'factory-run') {
      state.factoryName = document.getElementById('fac-name')?.value?.trim() || 'demo-app';
      await transport.callTool('app_factory_action', {
        action: btn.dataset.mode,
        name: state.factoryName,
        profiles: state.factorySelectedProfiles,
        tier: document.getElementById('fac-tier')?.value || 'C2',
        riskProfile: document.getElementById('fac-risk')?.value || 'Lite',
        ndaLevel: document.getElementById('fac-nda')?.value || 'private-cloud-ai-ok',
        clientContour: Boolean(document.getElementById('fac-client-contour')?.checked),
        confirmAction: btn.dataset.mode === 'scaffold_create',
      });
      await refreshDashboard(true);
      return addToast(btn.dataset.mode === 'scaffold_preview' ? 'Dry-Run предпросмотр готов' : `Проект ${state.factoryName} создан!`);
    }
    if (action === 'factory-sync-agents') {
      const targetId = document.getElementById('fac-sync-target')?.value || 'v2:main';
      state.selectedEngTarget = targetId;
      await transport.callTool('app_factory_action', { action: btn.dataset.mode, targetId });
      await refreshDashboard(true);
      return addToast('Операция AGENTS.md выполнена');
    }
    if (action === 'eng-check') {
      const targetId = document.getElementById('spec-target-select')?.value || 'v2:main';
      state.selectedEngTarget = targetId;
      const res = await transport.callTool('app_engineering_check', {
        check: btn.dataset.check,
        targetId,
        tier: document.getElementById('spec-tier-select')?.value || 'C2',
        strict: Boolean(document.getElementById('spec-strict-chk')?.checked),
      });
      await refreshDashboard(true);
      return addToast(res?.backgroundJob ? `Quality Gate запущен в фоне (${res.backgroundJob.jobId})` : `Проверка ${btn.dataset.check} завершена`);
    }
    if (action === 'kb-cmd') {
      const q = document.getElementById('kb-query-input')?.value || '';
      state.kbQuery = q;
      await transport.callTool('app_kb_action', {
        action: btn.dataset.cmd,
        query: q,
        includeShared: Boolean(document.getElementById('kb-inc-shared')?.checked),
        includeDrafts: Boolean(document.getElementById('kb-inc-drafts')?.checked),
      });
      await refreshDashboard(true);
      return addToast(`БЗ: ${btn.dataset.cmd} выполнено`);
    }
    if (action === 'verify-archive') {
      await transport.callTool('app_backup_action', { action: 'verify_archive', archiveName: btn.dataset.archive });
      await refreshDashboard(true);
      return addToast(`Архив ${btn.dataset.archive} проверен`);
    }
    if (action === 'backup-cmd') {
      const targetId = document.getElementById('bak-target-select')?.value || 'v2:main';
      state.selectedEngTarget = targetId;
      await transport.callTool('app_backup_action', {
        action: btn.dataset.cmd,
        targetId,
        confirmAction: btn.dataset.cmd === 'backup_run',
      });
      await refreshDashboard(true);
      return addToast(`Операция ${btn.dataset.cmd} завершена`);
    }
    if (action === 'run-extension') {
      const card = btn.closest('[data-ext-card]');
      const targetId = card?.querySelector('[data-ext-target]')?.value || '';
      const values = {};
      card?.querySelectorAll('[data-ext-param]').forEach((inp) => {
        values[inp.dataset.extParam] = inp.value;
      });
      await transport.callTool('app_run_extension', { extensionId: btn.dataset.ext, targetId, values, confirmAction: true });
      await refreshDashboard(true);
      return addToast(`Расширение ${btn.dataset.ext} выполнено`);
    }
    if (action === 'open-add-extension') { state.addExtensionModal = true; return render(); }
    if (action === 'submit-add-extension') {
      const sub = (document.getElementById('ne-sub')?.value || '').split(/\s+/).map((s) => s.trim()).filter(Boolean);
      await transport.callTool('app_register_extension', {
        id: document.getElementById('ne-id')?.value?.trim(),
        category: document.getElementById('ne-cat')?.value?.trim() || 'Custom',
        title: document.getElementById('ne-title')?.value?.trim(),
        description: document.getElementById('ne-desc')?.value?.trim() || '',
        subcommand: sub,
        acceptsTargetProject: Boolean(document.getElementById('ne-target')?.checked),
        parameters: [],
        confirmAction: true,
      });
      state.addExtensionModal = false;
      await refreshDashboard(true);
      return addToast('Команда-расширение добавлена в панель');
    }
    if (action === 'remove-extension') {
      await transport.callTool('app_remove_extension', { extensionId: btn.dataset.ext, confirmAction: true });
      await refreshDashboard(true);
      return addToast('Пользовательское расширение удалено');
    }
    if (action === 'rebuild-panel') {
      const res = await transport.callTool('app_rebuild_panel', { confirmAction: true });
      return addToast(res?.message || 'UI бандл пересобран');
    }
  } catch (err) {
    addToast(err.message || 'Ошибка выполнения', 'err');
  }
});

document.addEventListener('change', async (ev) => {
  const el = ev.target;
  if (el.dataset?.action === 'toggle-auto-refresh') { state.autoRefresh = Boolean(el.checked); return; }
  if (el.dataset?.action === 'toggle-hidden-codex') { state.showHiddenCodex = Boolean(el.checked); return render(); }
  if (el.id === 'manifest-select') { state.selectedManifest = el.value; return render(); }
  if (el.id === 'v2-task-status') { state.v2TaskStatusFilter = el.value; return render(); }
  if (el.id === 'spec-target-select' || el.id === 'bak-target-select' || el.id === 'fac-sync-target') {
    state.selectedEngTarget = el.value;
    return;
  }
  if (el.id === 'drawer-agent' && state.selectedTicketId) {
    state.ticketOverrides[state.selectedTicketId] = {
      agent: el.value,
      model: '',
      reasoningEffort: document.getElementById('drawer-effort')?.value || '',
    };
    return render();
  }
  if (el.id === 'log-source-select' && el.value) {
    state.selectedLogSource = el.value;
    try {
      if (el.value.startsWith('job:')) {
        const res = await transport.callTool('app_read_artifact', { kind: 'job-log', jobId: el.value.slice(4) });
        state.logTitle = res.title; state.logContent = res.content;
      } else if (el.value.startsWith('file:')) {
        const res = await transport.callTool('app_read_artifact', { kind: 'ticket-log', logFile: el.value.slice(5) });
        state.logTitle = res.title; state.logContent = res.content;
      }
      render();
    } catch (err) {
      addToast(err.message || 'Ошибка чтения лога', 'err');
    }
  }
});

document.addEventListener('input', (ev) => {
  const id = ev.target.id;
  if (id === 'log-search-input') { state.logSearch = ev.target.value; render(); }
  else if (id === 'fleet-search-input') { state.fleetSearch = ev.target.value; render(); }
  else if (id === 'v2-task-search') {
    state.v2TaskSearch = ev.target.value;
    render();
    const inp = document.getElementById('v2-task-search');
    if (inp) { inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length); }
  }
  else if (id === 'cmdk-search-input') {
    state.cmdQuery = ev.target.value;
    render();
    const inp = document.getElementById('cmdk-search-input');
    if (inp) { inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length); }
  }
});

transport.onToolResult((res) => {
  const sc = res?.structuredContent;
  if (sc?.dashboard) {
    state.dashboard = sc.dashboard;
    if (sc.initialTab) state.activeTab = sc.initialTab;
    state.loading = false;
    render();
  }
});

async function boot() {
  render();
  const hostInfo = await transport.init();
  state.hostCaps = hostInfo.capabilities || {};
  await refreshDashboard(true);
  state.refreshTimer = setInterval(() => {
    const activeCount = state.dashboard?.summaries?.['mission-control']?.activeJobs?.length || 0;
    if (state.autoRefresh && activeCount > 0) {
      refreshDashboard(true, { background: true });
    }
  }, 5000);
}

boot().catch((err) => {
  const root = document.getElementById('app-root');
  if (root) {
    root.innerHTML = `<div class="boot-loader"><div class="pill pill-danger">Ошибка инициализации: ${esc(err.message)}</div></div>`;
  }
});
