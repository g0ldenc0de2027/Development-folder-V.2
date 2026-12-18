import { renderCommandPaletteModal } from './command-palette.mjs';
import { esc } from './components.mjs';
import { createAntigravityTransport } from './transport.mjs';
import { getProjectLifecycle, getSelectedAnalyticsProject } from './views/analytics-views.mjs';
import { renderTicketDrawer } from './views/delivery-views.mjs';
import { computeHbmsDigest, deriveCockpitState, evaluatePrApproveGate } from '../modules/fleet-cockpit.mjs';
import { buildAnalyticsExportRows, formatAnalyticsCsv } from './views/fleet-analytics.mjs';
import './views/engineering-views.mjs';
import './views/design-system-view.mjs';
import { renderGlobalSignalRibbon, renderGlobalSignalsDrawer } from './views/operations-views.mjs';
import { OPERATOR_SCREENS, renderOperatorWorkbench } from './views/operator-desk-view.mjs';
import { getView } from './views/registry.mjs';
import { formatPomodoroClock, renderNlpPreviewHtml } from './views/todo-view.mjs';
import { createCrossIdeHandoffSession } from '../core/cross-ide-handoff.mjs';

const crossIdeSession = createCrossIdeHandoffSession();

const transport = createAntigravityTransport();

function readSavedTheme() {
  try {
    const v = window.localStorage?.getItem('df-cc-theme');
    return v === 'light' || v === 'dark' ? v : 'auto';
  } catch {
    return 'auto';
  }
}

function readSavedOperatorDraft() {
  try {
    return window.localStorage?.getItem('df-cc-operator-draft') || '';
  } catch {
    return '';
  }
}

function applyThemeMode(mode) {
  const clean = mode === 'light' || mode === 'dark' ? mode : 'auto';
  if (typeof document !== 'undefined' && document.documentElement) {
    if (clean === 'auto') document.documentElement.removeAttribute('data-theme');
    else document.documentElement.setAttribute('data-theme', clean);
  }
  try {
    window.localStorage?.setItem('df-cc-theme', clean);
  } catch {}
}

function applyDesignSystemAttrs(dashboard) {
  if (typeof document === 'undefined' || !document.documentElement) return;
  const ds = dashboard?.summaries?.['design-system'];
  const prefs = ds?.preferences || {};
  const enabled = ds ? (ds.enabled !== false && prefs.enabled !== false) : true;
  if (!enabled) {
    document.documentElement.removeAttribute('data-df-theme');
    document.documentElement.removeAttribute('data-df-density');
    document.documentElement.removeAttribute('data-df-accent');
    return;
  }
  const theme = state.dsPreviewTheme || prefs.theme || state.themeMode || 'auto';
  if (theme === 'auto') document.documentElement.removeAttribute('data-df-theme');
  else document.documentElement.setAttribute('data-df-theme', theme);
  const density = state.dsPreviewDensity || prefs.density || 'comfortable';
  document.documentElement.setAttribute('data-df-density', density);
  const accentId = state.dsPreviewAccent || prefs.accentId || 'blue';
  document.documentElement.setAttribute('data-df-accent', accentId);
}

const state = {
  dashboard: null,
  operatorMode: false,
  operatorScreen: 'today',
  operatorDraft: readSavedOperatorDraft(),
  activeGroup: 'projects',
  activeTab: 'mission-control',
  lastTabByGroup: {},
  themeMode: readSavedTheme(),
  hostCaps: {},
  autoRefresh: true,
  refreshTimer: null,
  loading: true,
  selectedManifest: '',
  selectedAnalyticsProjectId: '',
  analyticsTaskFilter: 'all',
  analyticsTaskSearch: '',
  analyticsGranularity: 'day',
  analyticsVelocityWindow: '24h',
  analyticsPeriodDays: 7,
  analyticsSyncing: false,
  projectPlanModal: null,
  calibrator: { S: 2, M: 2, L: 1, XL: 0, rateRub: null },
  tasksViewMode: 'kanban',
  v2TaskSearch: '',
  v2TaskStatusFilter: 'all',
  createAiTicketModal: false,
  newV2TaskModal: false,
  queueFilter: 'all',
  extendedFilter: 'all',
  freeRadarFilter: 'all',
  signalRibbonCollapsed: false,
  signalsDrawerOpen: false,
  signalsDrawerTab: 'free',
  fleetSearch: '',
  showHiddenCodex: false,
  usagePeriod: 'today',
  leaderboardMetric: 'tokens',
  modelsSort: 'tokens',
  modelsSearch: '',
  selectedTicketId: null,
  ticketOverrides: {},
  selectedEngTarget: 'v2:main',
  factoryName: 'demo-app-v1',
  factoryTier: 'C2',
  factoryRisk: 'Lite',
  factoryNda: 'private-cloud-ai-ok',
  factoryStart: '',
  factoryTasks: '',
  factoryHours: '',
  factoryRate: '1500',
  factoryAi: '',
  factoryRiskBuf: '',
  factoryClientContour: false,
  factorySelectedProfiles: ['ts-web'],
  specStrict: true,
  specTier: 'C2',
  kbQuery: '',
  kbIncShared: null,
  kbIncDrafts: false,
  pendingBackgroundRender: false,
  cmdPaletteOpen: false,
  cmdQuery: '',
  cmdSelectedIdx: 0,
  artifactModal: null,
  pricingModal: null,
  addProviderModal: false,
  addExtensionModal: false,
  todoImportModal: false,
  confirmModal: null,
  selectedLogSource: '',
  logContent: '',
  logTitle: '',
  logFilter: 'ALL',
  logSearch: '',
  prDigests: {},
  prReviewedHeads: {},
  crossIdeM1: {
    enabled: false,
    projectId: '',
    repoId: '',
    worktreeId: '',
    taskId: '',
    branch: '',
    headSha: '',
    sourceIde: 'codex',
    targetIde: 'antigravity',
    targetProviderMode: 'unknown',
    strictLocalOnly: true,
    lang: 'ru',
    allowExtendedBudget: false,
    items: [],
    nextItemSeq: 1,
    preview: null,
    revealed: null,
    lastErrorCode: '',
    confirmWt: false,
    confirmMode: false,
    confirmRight: false,
  },
  todo: {
    smartList: 'my_day',
    listId: null,
    search: '',
    tag: '',
    priority: 0,
    viewMode: 'list',
    selectedTaskId: null,
    captureText: '',
    showSuggestions: false,
    completedCollapsed: true,
    newListOpen: false,
    newListName: '',
    newListIcon: '💡',
    newListColor: '#38bdf8',
    selectedHotkey: '',
    sortBy: 'smart',
    bulkMode: false,
    selectedIds: [],
    notesPreview: false,
    editingListId: '',
    editListName: '',
    editListIcon: '',
    editListColor: '',
    data: null,
    pomodoro: {
      mode: 'pomodoro',
      durationSeconds: 1500,
      secondsLeft: 1500,
      endsAtMs: 0,
      running: false,
      taskId: null,
    },
  },
  toasts: [],
};

applyThemeMode(state.themeMode);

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

function hasOpenFormModal() {
  return Boolean(
    state.pricingModal
    || state.addProviderModal
    || state.createAiTicketModal
    || state.newV2TaskModal
    || state.addExtensionModal
    || state.todoImportModal
    || state.projectPlanModal,
  );
}

let refreshInFlight = null;
let refreshSeq = 0;
let logLoadSeq = 0;
let analyticsSyncInFlight = null;
let cliFreshnessLastAttemptMs = 0;
let cliFreshnessInFlight = null;
let freeScanLastAttemptMs = 0;
let freeScanInFlight = null;

function maybeAutoCheckCliFreshness() {
  const cf = state.dashboard?.summaries?.['fleet-models']?.cliFreshness;
  if (!cf?.autoCheckDue || cliFreshnessInFlight) return;
  if (Date.now() - cliFreshnessLastAttemptMs < 60_000) return;
  cliFreshnessLastAttemptMs = Date.now();
  cliFreshnessInFlight = transport.callTool('app_check_cli_freshness', { force: false })
    .then(() => refreshDashboard(true, { background: true }))
    .catch(() => {})
    .finally(() => { cliFreshnessInFlight = null; });
}

function maybeAutoScanFreeModels() {
  const radar = state.dashboard?.summaries?.['fleet-models']?.freeModelsRadar;
  if (!radar?.autoCheckDue || freeScanInFlight) return;
  if (Date.now() - freeScanLastAttemptMs < 60_000) return;
  freeScanLastAttemptMs = Date.now();
  freeScanInFlight = transport.callTool('app_scan_free_models', { force: false })
    .then(() => refreshDashboard(true, { background: true }))
    .catch(() => {})
    .finally(() => { freeScanInFlight = null; });
}

function getViewerPort() {
  const summaries = state.dashboard?.summaries || {};
  const candidates = [
    summaries['queue-workbenches']?.projectViewer,
    summaries['project-analytics']?.projectViewer,
    state.dashboard?.projectViewer,
  ];
  for (const pv of candidates) {
    const raw = Number(pv?.port);
    if (Number.isInteger(raw) && raw >= 1024 && raw <= 65535) return raw;
    if (typeof pv?.url === 'string' && pv.url) {
      try {
        const parsedPort = Number(new URL(pv.url).port);
        if (Number.isInteger(parsedPort) && parsedPort >= 1024 && parsedPort <= 65535) return parsedPort;
      } catch {}
    }
  }
  return 8765;
}

function setActiveTab(tabId) {
  const modules = state.dashboard?.modules || [];
  const mod = modules.find((m) => m.id === tabId) || modules[0];
  if (!mod) {
    state.activeTab = tabId || 'mission-control';
    return;
  }
  state.activeTab = mod.id;
  state.activeGroup = mod.group || 'projects';
  state.lastTabByGroup[state.activeGroup] = mod.id;
}

function setActiveGroup(groupId) {
  const modules = state.dashboard?.modules || [];
  const groupModules = modules.filter((m) => (m.group || 'projects') === groupId);
  const remembered = state.lastTabByGroup[groupId];
  const target = groupModules.find((m) => m.id === remembered) || groupModules[0];
  state.activeGroup = groupId;
  if (target) {
    state.activeTab = target.id;
    state.lastTabByGroup[groupId] = target.id;
  }
}

async function ensureAnalyticsHydrated({ forceRefresh = false } = {}) {
  const pa = state.dashboard?.summaries?.['project-analytics'] || {};
  if (!pa.configured) return;
  if (!forceRefresh && (pa.projects?.length > 0 || analyticsSyncInFlight)) return;

  if (analyticsSyncInFlight) return analyticsSyncInFlight;
  state.analyticsSyncing = true;
  render();
  analyticsSyncInFlight = (async () => {
    try {
      const selProj = getSelectedAnalyticsProject(state);
      await transport.callTool('app_project_analytics_query', {
        action: forceRefresh ? 'refresh' : 'sync',
        projectId: selProj?.id || undefined,
        window: state.analyticsVelocityWindow || '24h',
        days: Number(state.analyticsPeriodDays) || 7,
        autoStart: true,
        port: getViewerPort(),
      });
      await refreshDashboard(true);
    } catch (err) {
      addToast(err.message || 'Не удалось загрузить аналитику проекта', 'err');
    } finally {
      analyticsSyncInFlight = null;
      state.analyticsSyncing = false;
      render();
    }
  })();
  return analyticsSyncInFlight;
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
        const todoSummary = data.summaries?.['todo-planner'];
        const hasCustomFilter = Boolean(
          state.todo.listId
          || state.todo.search
          || state.todo.tag
          || state.todo.priority
          || (state.todo.smartList && state.todo.smartList !== 'my_day')
          || (state.todo.sortBy && state.todo.sortBy !== 'smart'),
        );
        if (todoSummary && (!state.todo.data || !hasCustomFilter)) {
          state.todo.data = todoSummary;
        }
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
        if (background && (isUserEditingInput() || hasOpenFormModal())) {
          state.pendingBackgroundRender = true;
        } else {
          state.pendingBackgroundRender = false;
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
        <div class="modal">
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
        <div class="modal">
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
        <div class="modal" style="width:min(620px,100%);">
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
        <div class="modal">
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
        <div class="modal">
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
  if (state.projectPlanModal) {
    const pp = state.projectPlanModal;
    return `
      <div class="backdrop center" data-action="close-modal">
        <div class="modal" style="width:min(560px,100%);">
          <div class="modal-head"><strong>Параметры сроков и бюджета: ${esc(pp.name || pp.projectId)}</strong><button class="btn btn-sm" data-action="close-modal">✕</button></div>
          <div class="modal-body">
            <div class="field-row">
              <div class="field"><label>Начало разработки</label><input class="input" type="date" id="pp-start" value="${esc(pp.startDate || '')}" /></div>
              <div class="field"><label>Плановая дата сдачи (необяз.)</label><input class="input" type="date" id="pp-end" value="${esc(pp.targetEndDate || '')}" /></div>
            </div>
            <div class="field-row">
              <div class="field"><label>Объём (задач)</label><input class="input" type="number" min="1" id="pp-tasks" value="${esc(pp.plannedTasks ?? 12)}" /></div>
              <div class="field"><label>План трудозатрат (ч)</label><input class="input" type="number" min="1" step="0.5" id="pp-hours" value="${esc(pp.plannedHours ?? 48)}" /></div>
              <div class="field"><label>Часов / раб. день</label><input class="input" type="number" min="1" max="16" step="0.5" id="pp-hpd" value="${esc(pp.hoursPerDay ?? 6)}" /></div>
            </div>
            <div class="field-row">
              <div class="field"><label>Раб. дней / нед.</label><select class="select" id="pp-wpw"><option value="5" ${Number(pp.workDaysPerWeek) === 5 ? 'selected' : ''}>5 (Пн–Пт)</option><option value="6" ${Number(pp.workDaysPerWeek) === 6 ? 'selected' : ''}>6</option><option value="7" ${Number(pp.workDaysPerWeek) === 7 ? 'selected' : ''}>7</option></select></div>
              <div class="field"><label>Ставка (₽/ч)</label><input class="input" type="number" min="0" id="pp-rate" value="${esc(pp.rateRub ?? 1500)}" /></div>
              <div class="field"><label>Бюджет ИИ ($)</label><input class="input" type="number" min="0" step="10" id="pp-ai" value="${esc(pp.plannedAiUsd ?? 200)}" /></div>
              <div class="field"><label>Резерв риска (%)</label><input class="input" type="number" min="0" max="100" id="pp-risk" value="${esc(pp.riskBufferPct ?? 20)}" /></div>
            </div>
          </div>
          <div class="modal-foot">
            <button class="btn btn-sm" data-action="close-modal">Отмена</button>
            <button class="btn btn-sm btn-primary" data-action="submit-project-plan">Сохранить план и пересчитать</button>
          </div>
        </div>
      </div>`;
  }
  if (state.todoImportModal) {
    return `
      <div class="backdrop center" data-action="close-modal">
        <div class="modal" style="width:min(620px,100%);">
          <div class="modal-head"><strong>Импорт задач из JSON (экспорт DF To-Do)</strong><button class="btn btn-sm" data-action="close-modal">✕</button></div>
          <div class="modal-body">
            <div class="field">
              <label for="todo-import-json">Вставьте JSON (формат <code>{"lists":[...],"tasks":[...]}</code>)</label>
              <textarea class="input mono" rows="8" id="todo-import-json" placeholder="{ &quot;lists&quot;: [], &quot;tasks&quot;: [...] }"></textarea>
            </div>
          </div>
          <div class="modal-foot">
            <button class="btn btn-sm" data-action="close-modal">Отмена</button>
            <button class="btn btn-sm btn-primary" data-action="todo-submit-import">Импортировать</button>
          </div>
        </div>
      </div>`;
  }
  if (state.artifactModal) {
    return `
      <div class="backdrop center" data-action="close-modal">
        <div class="modal" style="width:min(840px,100%);">
          <div class="modal-head"><strong>${esc(state.artifactModal.title)}</strong><button class="btn btn-sm" data-action="close-modal">✕</button></div>
          <div class="modal-body"><div class="log-viewer">${esc(state.artifactModal.content)}</div></div>
        </div>
      </div>`;
  }
  if (state.confirmModal) {
    return `
      <div class="backdrop center" data-action="close-modal">
        <div class="modal">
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
  const prevDrawerBodyEl = document.querySelector('.drawer-body');
  const prevDrawerScroll = prevDrawerBodyEl ? prevDrawerBodyEl.scrollTop : 0;
  const prevModalBodyEl = document.querySelector('.modal-body');
  const prevModalScroll = prevModalBodyEl ? prevModalBodyEl.scrollTop : 0;
  const prevModalLogEl = document.querySelector('.modal .log-viewer');
  const prevModalLogScroll = prevModalLogEl ? prevModalLogEl.scrollTop : 0;
  const prevTodoScrollEl = document.querySelector('.todo-content-scroll');
  const prevTodoScroll = prevTodoScrollEl ? prevTodoScrollEl.scrollTop : 0;
  const prevTodoDetailScrollEl = document.querySelector('.todo-detail-scroll');
  const prevTodoDetailScroll = prevTodoDetailScrollEl ? prevTodoDetailScrollEl.scrollTop : 0;
  const winScrollY = window.scrollY;

  const d = state.dashboard;
  applyDesignSystemAttrs(d);
  const mc = d.summaries['mission-control'] || {};
  const pa = d.summaries['project-analytics'] || {};
  const te = d.summaries['template-evolution'] || {};
  const modules = d.modules || [];
  const groups = d.groups?.length ? d.groups : [
    { id: 'projects', title: 'Проекты и Сроки', shortTitle: 'Проекты', icon: '📊' },
    { id: 'fleet', title: 'ИИ-Флот и Квоты', shortTitle: 'ИИ-Флот', icon: '🤖' },
    { id: 'delivery', title: 'Конвейер и PR', shortTitle: 'Конвейер', icon: '🚀' },
    { id: 'engineering', title: 'Инженерия V2', shortTitle: 'Инженерия', icon: '🛠' },
    { id: 'system', title: 'Эталон и Расширения', shortTitle: 'Эталон', icon: '🧬' },
  ];

  const activeMod = modules.find((m) => m.id === state.activeTab) || modules[0];
  const activeGroupId = activeMod?.group || state.activeGroup || groups[0]?.id || 'projects';
  state.activeGroup = activeGroupId;
  const activeGroupObj = groups.find((g) => g.id === activeGroupId) || groups[0];
  const groupModules = modules.filter((m) => (m.group || 'projects') === activeGroupId);
  const viewPlugin = getView(activeMod?.id || 'mission-control');
  const bodyHtml = state.operatorMode
    ? renderOperatorWorkbench(d, state)
    : (viewPlugin ? viewPlugin.render(state) : '<div class="section-sub">Раздел не зарегистрирован.</div>');

  const analyticsProjects = Array.isArray(pa.projects) ? pa.projects : [];
  const activeAnalyticsProj = getSelectedAnalyticsProject(state);
  const themeLabels = { auto: '🌓 Auto', light: '☀ Светлая', dark: '🌙 Тёмная' };

  const groupBadge = (gid) => {
    if (gid === 'projects') {
      const pct = activeAnalyticsProj?.weightedProgress?.percent;
      return pct !== null && pct !== undefined ? `${pct}%` : (mc.alerts?.length ? `${mc.alerts.length}!` : '');
    }
    if (gid === 'fleet') {
      const qCnt = (d.summaries?.['queue-workbenches']?.tickets || []).length;
      return qCnt > 0 ? String(qCnt) : '';
    }
    if (gid === 'delivery') {
      const prs = d.summaries?.['pr-release-gate'];
      return prs ? `${prs.totalReady || 0}/${prs.totalOpen || 0}` : '';
    }
    if (gid === 'system') {
      return (te.counts?.pending || 0) > 0 ? `${te.counts.pending} вх.` : '';
    }
    return '';
  };

  root.innerHTML = `
    <div class="cc-shell">
      <div class="cc-top-chrome">
      <header class="cc-primary-header">
        <div class="cc-header-left">
          <div class="cc-brand">
            <div class="cc-logo">DF</div>
            <div>
              <div class="cc-brand-title">DF Control Center</div>
              <div class="cc-brand-ver">v${esc(d.version || '1.0.0-v3.22')}</div>
            </div>
          </div>

          <nav class="cc-top-nav" aria-label="Главное горизонтальное меню">
            ${groups.map((g) => {
              const badge = groupBadge(g.id);
              const isAct = g.id === activeGroupId;
              return `
                <button class="cc-top-tab ${isAct ? 'active' : ''}" data-action="switch-group" data-group="${esc(g.id)}">
                  <span>${esc(g.icon || '•')}</span>
                  <span>${esc(g.title)}</span>
                  ${badge ? `<span class="cc-top-badge">${esc(badge)}</span>` : ''}
                </button>`;
            }).join('')}
          </nav>
        </div>

        <div class="cc-toolbar">
          ${analyticsProjects.length > 0 ? `
            <select class="select" style="width:auto;max-width:190px;padding:4px 8px;font-size:11.5px;" id="analytics-project-select" title="Активный проект">
              ${analyticsProjects.map((p) => `<option value="${esc(p.id)}" ${p.id === activeAnalyticsProj?.id ? 'selected' : ''}>📁 ${esc(p.name)}</option>`).join('')}
            </select>` : ''}
          <button type="button" class="btn btn-sm ${state.operatorMode ? 'btn-primary' : ''}" data-action="toggle-operator-mode" aria-pressed="${state.operatorMode ? 'true' : 'false'}" title="Переключить режим: Оператор (5 экранов) / Инженер">🧭 ${state.operatorMode ? 'Режим оператора' : 'Инженер'}</button>
          <button class="btn btn-sm" data-action="cycle-theme" aria-label="Переключить тему оформления" title="Переключить тему оформления">${esc(themeLabels[state.themeMode] || '🌓 Auto')}</button>
          <button class="btn btn-sm" data-action="open-cmdk" aria-label="Открыть командную палитру (Ctrl+K)" title="Поиск и команды (Ctrl+K)">⌘K</button>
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
      ${renderGlobalSignalRibbon(d, state)}
      </div>

      <div class="cc-body-grid">
        <aside class="cc-sidebar" role="navigation" aria-label="Левое меню подразделов">
          <div class="cc-sidebar-section-head">
            <div class="cc-sidebar-section-title">${esc(activeGroupObj?.icon || '•')} ${esc(activeGroupObj?.title || activeGroupId)}</div>
            ${activeGroupObj?.description ? `<div class="cc-sidebar-section-desc">${esc(activeGroupObj.description)}</div>` : ''}
          </div>

          <button class="cmdk-trigger" data-action="open-cmdk">
            <span>🔎 Поиск...</span>
            <span class="kbd">Ctrl+K</span>
          </button>

          <div class="nav-group">
            <div class="nav-group-label">Подразделы (${groupModules.length})</div>
            ${groupModules.map((m) => `
              <button class="nav-item ${state.activeTab === m.id ? 'active' : ''}" data-action="switch-tab" data-tab="${esc(m.id)}">
                <span class="nav-item-left"><span class="nav-icon">${esc(m.icon || '•')}</span><span>${esc(m.title)}</span></span>
                ${m.badge ? `<span class="nav-badge">${esc(m.badge)}</span>` : ''}
              </button>`).join('')}
          </div>

          <div class="sidebar-foot">
            <div>Очередь ИИ: <strong>${mc.queuePaused ? 'НА ПАУЗЕ' : 'АКТИВНА'}</strong></div>
            <div>Аналитика: <strong>${pa.running ? `LIVE :${esc(pa.port || 8765)}` : (pa.configured ? 'Готова' : 'Не задана')}</strong></div>
            <div>Обновлено: ${esc(new Date(d.generatedAtUtc).toLocaleTimeString('ru-RU'))}</div>
          </div>
        </aside>

        <div class="cc-workspace">
          <div class="cc-subbar">
            <div class="cc-view-heading">
              <div class="cc-view-title">
                <span>${esc(activeMod?.icon || '•')} ${esc(activeMod?.title || d.product)}</span>
                ${mc.queuePaused ? '<span class="pill pill-warn">ПАУЗА ОЧЕРЕДИ</span>' : '<span class="pill pill-ok">ОНЛАЙН</span>'}
              </div>
              <div class="cc-view-desc">${esc(activeMod?.description || '')}</div>
            </div>
          </div>

          <nav class="cc-compact-nav" aria-label="Подразделы">
            ${groupModules.map((m) => `
              <button class="btn btn-sm ${state.activeTab === m.id ? 'btn-primary' : ''}" data-action="switch-tab" data-tab="${esc(m.id)}">
                ${esc(m.shortTitle || m.title)} ${m.badge ? `(${esc(m.badge)})` : ''}
              </button>`).join('')}
          </nav>

          <main class="cc-content" role="main">${bodyHtml}</main>
        </div>
      </div>
    </div>
    ${renderTicketDrawer(state)}
    ${renderGlobalSignalsDrawer(d, state)}
    ${renderModals()}
    <div id="toast-stack" class="toast-stack" role="status" aria-live="polite" aria-atomic="false"></div>
  `;

  renderToasts();
  const nextLogEl = document.getElementById('main-log-viewer');
  if (nextLogEl && prevLogScroll > 0) nextLogEl.scrollTop = prevLogScroll;
  const nextDrawerBodyEl = document.querySelector('.drawer-body');
  if (nextDrawerBodyEl && prevDrawerScroll > 0) nextDrawerBodyEl.scrollTop = prevDrawerScroll;
  const nextModalBodyEl = document.querySelector('.modal-body');
  if (nextModalBodyEl && prevModalScroll > 0) nextModalBodyEl.scrollTop = prevModalScroll;
  const nextModalLogEl = document.querySelector('.modal .log-viewer');
  if (nextModalLogEl && prevModalLogScroll > 0) nextModalLogEl.scrollTop = prevModalLogScroll;
  const nextTodoScrollEl = document.querySelector('.todo-content-scroll');
  if (nextTodoScrollEl && prevTodoScroll > 0) nextTodoScrollEl.scrollTop = prevTodoScroll;
  const nextTodoDetailScrollEl = document.querySelector('.todo-detail-scroll');
  if (nextTodoDetailScrollEl && prevTodoDetailScroll > 0) nextTodoDetailScrollEl.scrollTop = prevTodoDetailScroll;
  if (winScrollY > 0) window.scrollTo(0, winScrollY);
  if (state.cmdPaletteOpen) {
    document.getElementById('cmdk-search-input')?.focus();
  } else if (restoreFocusAfterCmdk && lastCmdkFocusDesc) {
    let targetEl = lastCmdkFocusDesc.id ? document.getElementById(lastCmdkFocusDesc.id) : null;
    if (!targetEl && lastCmdkFocusDesc.action) {
      targetEl = document.querySelector(`[data-action="${CSS.escape(lastCmdkFocusDesc.action)}"]`);
    }
    if (targetEl && typeof targetEl.focus === 'function') targetEl.focus();
    restoreFocusAfterCmdk = false;
    lastCmdkFocusDesc = null;
  } else {
    restoreFocusAfterCmdk = false;
    lastCmdkFocusDesc = null;
  }
}

function syncCardFreeModelHighlight(cardEl) {
  if (!cardEl) return;
  const sel = cardEl.querySelector('[data-field="model"]');
  if (!sel) return;
  const opt = sel.selectedOptions?.[0] || [...(sel.options || [])].find((o) => o.value === sel.value);
  const isFree = opt?.dataset?.free === '1';
  sel.classList.toggle('select-free', isFree);
  const badge = cardEl.querySelector('[data-free-selected-badge]');
  if (badge) badge.style.display = isFree ? '' : 'none';
  cardEl.querySelectorAll('[data-action="pick-free-model"]').forEach((chip) => {
    chip.classList.toggle('active', chip.dataset.model === sel.value);
  });
}

function readProviderForm(cardEl) {
  const getVal = (sel) => cardEl.querySelector(sel)?.value ?? '';
  const enabledEl = cardEl.querySelector('[data-field="enabled"]');
  const leadEl = cardEl.querySelector('[data-field="leadWriteCapable"]');
  const apiEl = cardEl.querySelector('[data-field="apiConfigured"]');
  return {
    enabled: Boolean(enabledEl?.checked),
    channel: getVal('[data-field="channel"]') || undefined,
    model: getVal('[data-field="model"]'),
    reasoningEffort: getVal('[data-field="reasoningEffort"]'),
    fallbackModel: getVal('[data-field="fallbackModel"]'),
    profile: getVal('[data-field="profile"]'),
    leadWriteCapable: leadEl
      ? (leadEl.type === 'checkbox' ? Boolean(leadEl.checked) : leadEl.value === '1')
      : undefined,
    apiConfigured: apiEl
      ? (apiEl.type === 'checkbox' ? Boolean(apiEl.checked) : apiEl.value === '1')
      : undefined,
    maxConcurrent: Number(getVal('[data-field="maxConcurrent"]') || 1),
    timeoutMinutes: Number(getVal('[data-field="timeoutMinutes"]') || 25),
    executionMode: getVal('[data-field="executionMode"]') || undefined,
    command: cardEl.querySelector('[data-field="command"]') ? getVal('[data-field="command"]') : undefined,
  };
}

let lastCmdkFocusDesc = null;
let restoreFocusAfterCmdk = false;

function openCmdPalette() {
  if (!state.cmdPaletteOpen) {
    const ae = document.activeElement;
    lastCmdkFocusDesc = ae ? { id: ae.id || '', action: ae.dataset?.action || '' } : null;
    restoreFocusAfterCmdk = false;
  }
  state.cmdPaletteOpen = true;
  state.cmdQuery = '';
  state.cmdSelectedIdx = 0;
  render();
}

let todoSearchTimer = null;
let todoSearchSeq = 0;
let todoCallSeq = 0;
let todoPomoInterval = null;
let draggingTodoTaskId = '';
let todoFocusRefreshTimer = null;
const todoSubmitBusy = { capture: false, step: false, list: false, notes: false };
let lastNotesSave = { taskId: '', notes: '', atMs: 0 };

function hasOpenModal() {
  return Boolean(
    state.cmdPaletteOpen
    || state.pricingModal
    || state.addProviderModal
    || state.createAiTicketModal
    || state.newV2TaskModal
    || state.addExtensionModal
    || state.todoImportModal
    || state.projectPlanModal
    || state.artifactModal
    || state.confirmModal,
  );
}

function buildTodoFilterArgs() {
  return {
    filterSmartList: state.todo.listId ? 'all' : (state.todo.smartList || 'my_day'),
    filterListId: state.todo.listId || '',
    filterSearch: state.todo.search || '',
    filterTag: state.todo.tag || '',
    filterPriority: Number(state.todo.priority) || 0,
    filterSortBy: state.todo.sortBy || 'smart',
    filterIncludeCompleted: true,
  };
}

async function callTodo(action, payload = {}, { renderAfter = true } = {}) {
  const mySeq = ++todoCallSeq;
  const res = await transport.callTool('app_todo_action', {
    action,
    ...buildTodoFilterArgs(),
    ...payload,
  });
  if (mySeq !== todoCallSeq && action === 'query') {
    return res;
  }
  const hasNarrowFilter = Boolean(
    state.todo.listId || state.todo.search || state.todo.tag || state.todo.priority
    || (state.todo.smartList && state.todo.smartList !== 'my_day' && state.todo.smartList !== 'all'),
  );
  if (res?.snapshot) {
    state.todo.data = res.snapshot;
    if (state.dashboard?.summaries && !hasNarrowFilter) {
      state.dashboard.summaries['todo-planner'] = res.snapshot;
    }
  } else if (res?.hotkeyStatus) {
    const base = state.todo.data || state.dashboard?.summaries?.['todo-planner'] || null;
    if (base) {
      state.todo.data = { ...base, hotkeyStatus: res.hotkeyStatus };
      if (state.dashboard?.summaries) {
        state.dashboard.summaries['todo-planner'] = state.todo.data;
      }
    }
  }
  if (renderAfter) render();
  return res;
}

function stopPomodoroInterval() {
  if (todoPomoInterval) {
    clearInterval(todoPomoInterval);
    todoPomoInterval = null;
  }
  if (state.todo.pomodoro.running && state.todo.pomodoro.endsAtMs > 0) {
    state.todo.pomodoro.secondsLeft = Math.max(0, Math.ceil((state.todo.pomodoro.endsAtMs - Date.now()) / 1000));
  }
  state.todo.pomodoro.running = false;
  state.todo.pomodoro.endsAtMs = 0;
}

function startPomodoroInterval() {
  stopPomodoroInterval();
  const p = state.todo.pomodoro;
  p.running = true;
  if (!p.secondsLeft || p.secondsLeft <= 0) {
    p.secondsLeft = p.durationSeconds || 1500;
  }
  p.endsAtMs = Date.now() + p.secondsLeft * 1000;
  todoPomoInterval = setInterval(async () => {
    const pm = state.todo.pomodoro;
    if (!pm.running) return stopPomodoroInterval();
    const remain = Math.max(0, Math.ceil((pm.endsAtMs - Date.now()) / 1000));
    pm.secondsLeft = remain;
    if (remain > 0) {
      const clockEl = document.getElementById('todo-pomo-clock');
      if (clockEl) clockEl.textContent = formatPomodoroClock(remain);
      return;
    }
    stopPomodoroInterval();
    const mins = Math.max(1, Math.round((pm.durationSeconds || 1500) / 60));
    const isBreak = pm.mode === 'short_break' || pm.mode === 'long_break';
    const doneLabel = isBreak ? `☕ Пауза завершена (${mins} мин)` : `🍅 Фокус-сессия завершена (+${mins} мин)`;
    try {
      await callTodo('log_focus', { taskId: pm.taskId || '', mode: pm.mode || 'pomodoro', minutes: mins }, { renderAfter: false });
      addToast(doneLabel);
    } catch (err) {
      if (String(err?.message || '').includes('TODO_TASK_NOT_FOUND')) {
        try {
          await callTodo('log_focus', { taskId: '', mode: pm.mode || 'pomodoro', minutes: mins }, { renderAfter: false });
          addToast(doneLabel);
        } catch (err2) {
          addToast(err2?.message || 'Ошибка записи фокус-сессии', 'err');
        }
      } else {
        addToast(err?.message || 'Ошибка записи фокус-сессии', 'err');
      }
    } finally {
      pm.secondsLeft = pm.durationSeconds || 1500;
      if (!isUserEditingInput()) render();
    }
  }, 500);
}

function addLocalIsoOffsetDays(offsetDays) {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function closeCmdPalette({ restoreFocus = true } = {}) {
  if (state.cmdPaletteOpen) {
    restoreFocusAfterCmdk = Boolean(restoreFocus);
  }
  state.cmdPaletteOpen = false;
}

document.addEventListener('keydown', (ev) => {
  if (state.cmdPaletteOpen) {
    const cmdItems = [...document.querySelectorAll('.cmdk-item')];
    if (ev.key === 'ArrowDown' && cmdItems.length > 0) {
      ev.preventDefault();
      state.cmdSelectedIdx = (Number(state.cmdSelectedIdx || 0) + 1) % cmdItems.length;
      cmdItems.forEach((it, idx) => it.classList.toggle('selected', idx === state.cmdSelectedIdx));
      cmdItems[state.cmdSelectedIdx]?.scrollIntoView?.({ block: 'nearest' });
      return;
    }
    if (ev.key === 'ArrowUp' && cmdItems.length > 0) {
      ev.preventDefault();
      state.cmdSelectedIdx = (Number(state.cmdSelectedIdx || 0) - 1 + cmdItems.length) % cmdItems.length;
      cmdItems.forEach((it, idx) => it.classList.toggle('selected', idx === state.cmdSelectedIdx));
      cmdItems[state.cmdSelectedIdx]?.scrollIntoView?.({ block: 'nearest' });
      return;
    }
    if (ev.key === 'Enter' && ev.target?.id === 'cmdk-search-input' && cmdItems.length > 0) {
      ev.preventDefault();
      const idx = Math.max(0, Math.min(cmdItems.length - 1, Number(state.cmdSelectedIdx) || 0));
      cmdItems[idx].click();
      return;
    }
  }
  if (state.cmdPaletteOpen && ev.key === 'Tab') {
    const dialog = document.querySelector('.cmdk-box');
    if (dialog) {
      const focusables = [...dialog.querySelectorAll('input, button:not([disabled]), [tabindex]:not([tabindex="-1"])')];
      if (focusables.length > 0) {
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (ev.shiftKey && document.activeElement === first) {
          ev.preventDefault();
          last.focus();
        } else if (!ev.shiftKey && document.activeElement === last) {
          ev.preventDefault();
          first.focus();
        }
      }
    }
  }
  const isKeyK = ev.code === 'KeyK' || ev.key.toLowerCase() === 'k';
  const isKeyJ = ev.code === 'KeyJ' || ev.key.toLowerCase() === 'j';
  const isKeyQ = ev.code === 'KeyQ' || ev.key.toLowerCase() === 'q';
  const isKeyZ = ev.code === 'KeyZ' || ev.key.toLowerCase() === 'z';

  if ((ev.ctrlKey || ev.metaKey) && isKeyK) {
    ev.preventDefault();
    if (ev.target?.getAttribute?.('role') === 'tab' && ev.target?.dataset?.action === 'set-operator-screen' && (ev.key === 'ArrowLeft' || ev.key === 'ArrowRight')) {
      ev.preventDefault();
      const ids = OPERATOR_SCREENS.map((s) => s.id);
      const curIdx = Math.max(0, ids.indexOf(state.operatorScreen));
      const nextIdx = ev.key === 'ArrowRight' ? (curIdx + 1) % ids.length : (curIdx - 1 + ids.length) % ids.length;
      state.operatorScreen = ids[nextIdx];
      render();
      document.getElementById(`op-tab-${ids[nextIdx]}`)?.focus?.();
      return;
    }
    if (state.cmdPaletteOpen) {
      closeCmdPalette({ restoreFocus: true });
      render();
    } else {
      openCmdPalette();
    }
  } else if ((ev.ctrlKey || ev.metaKey) && isKeyJ) {
    ev.preventDefault();
    setActiveTab('mission-control');
    render();
    const el = document.getElementById('t282-exception-cockpit');
    if (el?.scrollIntoView) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    addToast('Переход к ближайшему блокеру (Exception Queue)', 'ok');
    } else if (!isUserEditingInput() && !hasOpenModal() && state.activeTab === 'todo-planner' && isKeyQ && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
      ev.preventDefault();
      document.getElementById('todo-capture-input')?.focus();
    } else if (!isUserEditingInput() && !hasOpenModal() && state.activeTab === 'todo-planner' && (ev.ctrlKey || ev.metaKey) && !ev.shiftKey && !ev.altKey && isKeyZ) {
      ev.preventDefault();
      callTodo('undo').then((res) => {
        if (res?.result?.undone) addToast(`Отменено: ${res.result.label || 'действие'}`);
      }).catch((err) => addToast(err.message || 'Ошибка отмены', 'err'));
    } else if (ev.key === 'Enter' && ev.target?.id === 'todo-capture-input') {
      ev.preventDefault();
      const raw = ev.target.value.trim();
      if (!raw || todoSubmitBusy.capture) return;
      todoSubmitBusy.capture = true;
      const presetListId = state.todo.listId || '';
      const presetMyDay = !state.todo.listId && (state.todo.smartList === 'my_day');
      const presetImportant = !state.todo.listId && (state.todo.smartList === 'important');
      callTodo('create_task', {
        rawInput: raw,
        ...(presetListId ? { listId: presetListId } : {}),
        ...(presetMyDay ? { inMyDay: true } : {}),
        ...(presetImportant ? { important: true } : {}),
      }, { renderAfter: false }).then((res) => {
        state.todo.captureText = '';
        if (res?.result?.id) state.todo.selectedTaskId = res.result.id;
        render();
        document.getElementById('todo-capture-input')?.focus();
      }).catch((err) => addToast(err.message || 'Ошибка добавления задачи', 'err'))
        .finally(() => { todoSubmitBusy.capture = false; });
    } else if (ev.key === 'Enter' && ev.target?.id === 'todo-new-step-input') {
      ev.preventDefault();
      const taskId = ev.target.dataset.taskId;
      const stepTitle = ev.target.value.trim();
      if (!taskId || !stepTitle || todoSubmitBusy.step) return;
      todoSubmitBusy.step = true;
      callTodo('add_step', { taskId, title: stepTitle }).then(() => {
        const inp = document.getElementById('todo-new-step-input');
        if (inp) inp.focus();
      }).catch((err) => addToast(err.message || 'Ошибка добавления шага', 'err'))
        .finally(() => { todoSubmitBusy.step = false; });
    } else if (ev.key === 'Enter' && ev.target?.id === 'todo-new-list-name') {
      ev.preventDefault();
      const name = ev.target.value.trim();
      if (!name || todoSubmitBusy.list) return;
      todoSubmitBusy.list = true;
      callTodo('create_list', { name, icon: state.todo.newListIcon || '📋', color: state.todo.newListColor || '#38bdf8' }, { renderAfter: false }).then(async (res) => {
        state.todo.newListOpen = false;
        state.todo.newListName = '';
        if (res?.result?.id) {
          state.todo.listId = res.result.id;
          state.todo.selectedIds = [];
          await callTodo('query', {});
        } else {
          render();
        }
      }).catch((err) => addToast(err.message || 'Ошибка создания списка', 'err'))
        .finally(() => { todoSubmitBusy.list = false; });
    } else if (!isUserEditingInput() && ev.target?.classList?.contains('todo-card') && (ev.key === 'Enter' || ev.key === ' ')) {
      ev.preventDefault();
      state.todo.selectedTaskId = ev.target.dataset.taskId || null;
      render();
    } else if (!isUserEditingInput() && ev.target?.classList?.contains('todo-kanban-card') && (ev.key === 'Enter' || ev.key === ' ')) {
      ev.preventDefault();
      state.todo.selectedTaskId = ev.target.dataset.taskId || null;
      render();
    } else if (ev.key === 'Enter' && ev.target?.id === 'todo-edit-list-name') {
      ev.preventDefault();
      const lid = state.todo.editingListId;
      const cleanName = ev.target.value.trim();
      if (lid && cleanName) {
        callTodo('update_list', {
          listId: lid,
          name: cleanName,
          icon: state.todo.editListIcon || '📋',
          color: state.todo.editListColor || '#38bdf8',
        }, { renderAfter: false }).then(() => {
          state.todo.editingListId = '';
          render();
        }).catch((err) => addToast(err.message || 'Ошибка переименования', 'err'));
      }
    } else if (ev.key === 'Escape') {
      const ae = document.activeElement;
      if (ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA' || ae.tagName === 'SELECT') && ae.id !== 'cmdk-search-input') {
        ae.blur();
        return;
      }
      if (ev.target?.getAttribute?.('role') === 'tab' && ev.target?.dataset?.action === 'set-operator-screen' && (ev.key === 'ArrowLeft' || ev.key === 'ArrowRight')) {
      ev.preventDefault();
      const ids = OPERATOR_SCREENS.map((s) => s.id);
      const curIdx = Math.max(0, ids.indexOf(state.operatorScreen));
      const nextIdx = ev.key === 'ArrowRight' ? (curIdx + 1) % ids.length : (curIdx - 1 + ids.length) % ids.length;
      state.operatorScreen = ids[nextIdx];
      render();
      document.getElementById(`op-tab-${ids[nextIdx]}`)?.focus?.();
      return;
    }
    if (state.cmdPaletteOpen) {
        closeCmdPalette({ restoreFocus: true });
        return render();
      }
      if (state.confirmModal) { state.confirmModal = null; return render(); }
      if (state.artifactModal) { state.artifactModal = null; return render(); }
      if (state.todoImportModal) { state.todoImportModal = false; return render(); }
      if (state.projectPlanModal) { state.projectPlanModal = null; return render(); }
      if (state.addExtensionModal) { state.addExtensionModal = false; return render(); }
      if (state.newV2TaskModal) { state.newV2TaskModal = false; return render(); }
      if (state.createAiTicketModal) { state.createAiTicketModal = false; return render(); }
      if (state.addProviderModal) { state.addProviderModal = false; return render(); }
      if (state.pricingModal) { state.pricingModal = null; return render(); }
      if (state.signalsDrawerOpen) { state.signalsDrawerOpen = false; return render(); }
      if (state.selectedTicketId) { state.selectedTicketId = null; return render(); }
      if (state.activeTab === 'todo-planner' && state.todo.selectedTaskId) {
        state.todo.selectedTaskId = null;
        return render();
      }
    }
});

document.addEventListener('click', async (ev) => {
  const btn = ev.target.closest('[data-action]');
  if (!btn) return;
  if (btn.classList.contains('backdrop') && ev.target !== btn) return;
  const action = btn.dataset.action;

  try {
    // To-Do Planner actions
    if (action.startsWith('todo-')) {
      if (action === 'todo-switch-smart') {
        state.todo.listId = null;
        state.todo.smartList = btn.dataset.smart || 'my_day';
        state.todo.selectedTaskId = null;
        state.todo.selectedIds = [];
        await callTodo('query', {});
        return;
      }
      if (action === 'todo-switch-list') {
        state.todo.listId = btn.dataset.listId || null;
        state.todo.selectedTaskId = null;
        state.todo.selectedIds = [];
        await callTodo('query', {});
        return;
      }
      if (action === 'todo-toggle-new-list') {
        state.todo.newListOpen = !state.todo.newListOpen;
        return render();
      }
      if (action === 'todo-pick-list-icon') {
        state.todo.newListIcon = btn.dataset.icon || '📋';
        return render();
      }
      if (action === 'todo-pick-list-color') {
        state.todo.newListColor = btn.dataset.color || '#38bdf8';
        return render();
      }
      if (action === 'todo-create-list') {
        const name = (document.getElementById('todo-new-list-name')?.value || state.todo.newListName || '').trim();
        if (!name) return addToast('Введите название списка', 'err');
        const res = await callTodo('create_list', {
          name,
          icon: state.todo.newListIcon || '📋',
          color: state.todo.newListColor || '#38bdf8',
        });
        state.todo.newListOpen = false;
        state.todo.newListName = '';
        if (res?.result?.id) {
          state.todo.listId = res.result.id;
          await callTodo('query', {});
        }
        return addToast(`Список «${name}» создан`);
      }
      if (action === 'todo-delete-list') {
        ev.stopPropagation();
        const lid = btn.dataset.listId;
        const lname = btn.dataset.listName || 'список';
        if (!lid) return;
        state.confirmModal = {
          title: `Удалить список «${lname}»?`,
          message: 'Задачи из этого списка останутся во «Входящих» (действие можно отменить через Ctrl+Z).',
          onConfirm: async () => {
            await callTodo('delete_list', { listId: lid });
            if (state.todo.listId === lid) {
              state.todo.listId = null;
              await callTodo('query', {});
            }
            addToast(`Список «${lname}» удалён`);
          },
        };
        return render();
      }
      if (action === 'todo-start-edit-list') {
        ev.stopPropagation();
        const lid = btn.dataset.listId || '';
        const listObj = (state.todo.data?.lists || []).find((l) => l.id === lid);
        if (!listObj) return;
        state.todo.editingListId = state.todo.editingListId === lid ? '' : lid;
        state.todo.editListName = listObj.name;
        state.todo.editListIcon = listObj.icon;
        state.todo.editListColor = listObj.color;
        return render();
      }
      if (action === 'todo-cancel-edit-list') {
        state.todo.editingListId = '';
        return render();
      }
      if (action === 'todo-pick-edit-icon') {
        state.todo.editListIcon = btn.dataset.icon || '📋';
        return render();
      }
      if (action === 'todo-pick-edit-color') {
        state.todo.editListColor = btn.dataset.color || '#38bdf8';
        return render();
      }
      if (action === 'todo-save-edit-list') {
        const lid = btn.dataset.listId;
        const cleanName = (document.getElementById('todo-edit-list-name')?.value || state.todo.editListName || '').trim();
        if (!lid || !cleanName) return addToast('Введите название списка', 'err');
        await callTodo('update_list', {
          listId: lid,
          name: cleanName,
          icon: state.todo.editListIcon || '📋',
          color: state.todo.editListColor || '#38bdf8',
        }, { renderAfter: false });
        state.todo.editingListId = '';
        render();
        return addToast(`Список «${cleanName}» обновлён`);
      }
      if (action === 'todo-filter-tag') {
        ev.stopPropagation();
        const tg = btn.dataset.tag || '';
        state.todo.tag = state.todo.tag === tg ? '' : tg;
        state.todo.selectedIds = [];
        if (state.todo.tag && !state.todo.listId && state.todo.smartList === 'my_day') {
          state.todo.smartList = 'all';
        }
        await callTodo('query', {});
        return;
      }
      if (action === 'todo-clear-tag') {
        state.todo.tag = '';
        state.todo.selectedIds = [];
        await callTodo('query', {});
        return;
      }
      if (action === 'todo-filter-priority') {
        state.todo.priority = Number(btn.dataset.priority) || 0;
        state.todo.selectedIds = [];
        await callTodo('query', {});
        return;
      }
      if (action === 'todo-set-viewmode') {
        state.todo.viewMode = btn.dataset.mode === 'kanban' ? 'kanban' : 'list';
        return render();
      }
      if (action === 'todo-toggle-suggestions') {
        state.todo.showSuggestions = !state.todo.showSuggestions;
        return render();
      }
      if (action === 'todo-toggle-completed-group') {
        state.todo.completedCollapsed = !state.todo.completedCollapsed;
        return render();
      }
      if (action === 'todo-quick-add') {
        const inp = document.getElementById('todo-capture-input');
        const raw = (inp?.value ?? state.todo.captureText ?? '').trim();
        if (!raw) return addToast('Введите текст задачи или идеи', 'err');
        if (todoSubmitBusy.capture) return;
        todoSubmitBusy.capture = true;
        try {
          const presetListId = state.todo.listId || '';
          const presetMyDay = !state.todo.listId && (state.todo.smartList === 'my_day');
          const presetImportant = !state.todo.listId && (state.todo.smartList === 'important');
          const res = await callTodo('create_task', {
            rawInput: raw,
            ...(presetListId ? { listId: presetListId } : {}),
            ...(presetMyDay ? { inMyDay: true } : {}),
            ...(presetImportant ? { important: true } : {}),
          }, { renderAfter: false });
          state.todo.captureText = '';
          if (res?.result?.id) state.todo.selectedTaskId = res.result.id;
          render();
        } finally {
          todoSubmitBusy.capture = false;
        }
        return;
      }
      if (action === 'todo-select-task') {
        state.todo.selectedTaskId = btn.dataset.taskId || null;
        return render();
      }
      if (action === 'todo-close-detail') {
        state.todo.selectedTaskId = null;
        return render();
      }
      if (action === 'todo-toggle-complete') {
        ev.stopPropagation();
        const res = await callTodo('toggle_complete', { taskId: btn.dataset.taskId });
        if (res?.result?.nextRecurringTask) {
          addToast(`Создан следующий повтор: ${res.result.nextRecurringTask.dueDate || 'по расписанию'}`);
        }
        return;
      }
      if (action === 'todo-toggle-important') {
        ev.stopPropagation();
        const curr = btn.dataset.important === '1';
        await callTodo('update_task', { taskId: btn.dataset.taskId, important: !curr });
        return;
      }
      if (action === 'todo-toggle-myday') {
        const curr = btn.dataset.myday === '1';
        await callTodo('update_task', { taskId: btn.dataset.taskId, inMyDay: !curr });
        return;
      }
      if (action === 'todo-add-suggestion') {
        await callTodo('update_task', { taskId: btn.dataset.taskId, inMyDay: true });
        return addToast('Добавлено в «Мой день»');
      }
      if (action === 'todo-set-status') {
        ev.stopPropagation();
        await callTodo('update_task', { taskId: btn.dataset.taskId, status: btn.dataset.status });
        return;
      }
      if (action === 'todo-set-priority') {
        await callTodo('update_task', { taskId: btn.dataset.taskId, priority: Number(btn.dataset.priority) || 3 });
        return;
      }
      if (action === 'todo-set-due-quick') {
        const off = btn.dataset.offset;
        const dueDate = off === 'clear' ? '' : addLocalIsoOffsetDays(Number(off) || 0);
        await callTodo('update_task', { taskId: btn.dataset.taskId, dueDate });
        return;
      }
      if (action === 'todo-add-step') {
        const inp = document.getElementById('todo-new-step-input');
        const stepTitle = inp?.value?.trim();
        if (!stepTitle) return addToast('Введите текст шага', 'err');
        await callTodo('add_step', { taskId: btn.dataset.taskId, title: stepTitle });
        document.getElementById('todo-new-step-input')?.focus();
        return;
      }
      if (action === 'todo-toggle-step') {
        await callTodo('toggle_step', { stepId: btn.dataset.stepId });
        return;
      }
      if (action === 'todo-delete-step') {
        await callTodo('delete_step', { stepId: btn.dataset.stepId });
        return;
      }
      if (action === 'todo-save-notes') {
        const el = document.getElementById('todo-detail-notes');
        if (!el) return;
        const tid = btn.dataset.taskId;
        const notes = el.value ?? '';
        const currentTask = (state.todo.data?.tasks || []).find((t) => t.id === tid);
        if ((currentTask && currentTask.notes === notes) || (lastNotesSave.taskId === tid && lastNotesSave.notes === notes && Date.now() - lastNotesSave.atMs < 1500)) {
          return addToast('Заметка уже актуальна');
        }
        if (todoSubmitBusy.notes) return;
        todoSubmitBusy.notes = true;
        try {
          lastNotesSave = { taskId: tid, notes, atMs: Date.now() };
          await callTodo('update_task', { taskId: tid, notes });
          return addToast('Заметка сохранена');
        } finally {
          todoSubmitBusy.notes = false;
        }
      }
      if (action === 'todo-toggle-notes-preview') {
        state.todo.notesPreview = !state.todo.notesPreview;
        return render();
      }
      if (action === 'todo-toggle-bulk') {
        state.todo.bulkMode = !state.todo.bulkMode;
        if (!state.todo.bulkMode) state.todo.selectedIds = [];
        return render();
      }
      if (action === 'todo-bulk-toggle-one') {
        ev.stopPropagation();
        const tid = btn.dataset.taskId;
        if (!tid) return;
        const set = new Set(state.todo.selectedIds || []);
        if (set.has(tid)) set.delete(tid); else set.add(tid);
        state.todo.selectedIds = [...set];
        return render();
      }
      if (action === 'todo-bulk-select-all') {
        const allTasks = state.todo.data?.tasks || [];
        const hideDone = state.todo.viewMode !== 'kanban' && state.todo.completedCollapsed && state.todo.smartList !== 'completed';
        const visibleIds = (hideDone ? allTasks.filter((t) => t.status !== 'done') : allTasks).map((t) => t.id);
        state.todo.selectedIds = visibleIds.length > 0 && visibleIds.every((id) => state.todo.selectedIds.includes(id)) ? [] : visibleIds;
        return render();
      }
      if (action === 'todo-bulk-run') {
        const op = btn.dataset.op;
        const ids = [...(state.todo.selectedIds || [])];
        if (!op || ids.length === 0) return;
        const res = await callTodo('bulk_action', { taskIds: ids, bulkOperation: op }, { renderAfter: false });
        state.todo.selectedIds = [];
        state.todo.bulkMode = false;
        render();
        return addToast(`Пакетно обработано: ${res?.result?.affectedCount ?? ids.length}`);
      }
      if (action === 'todo-reschedule-overdue') {
        const res = await callTodo('bulk_action', { bulkOperation: 'reschedule_overdue_today' });
        return addToast(`Перенесено на сегодня: ${res?.result?.affectedCount ?? 0}`);
      }
      if (action === 'todo-open-import') {
        state.todoImportModal = true;
        return render();
      }
      if (action === 'todo-submit-import') {
        const rawJson = (document.getElementById('todo-import-json')?.value || '').trim();
        if (!rawJson) return addToast('Вставьте JSON для импорта', 'err');
        state.todoImportModal = false;
        state.confirmModal = {
          title: 'Подтвердить импорт задач JSON',
          message: 'Импортировать списки и задачи из вставленного JSON в локальную базу планировщика?',
          onConfirm: async () => {
            const res = await callTodo('import_json', { importPayload: rawJson, confirmAction: true });
            const r = res?.result || {};
            addToast(`Импортировано: ${r.importedTasks || 0} зад., ${r.importedLists || 0} списк. (пропущено ${r.skippedTasks || 0})`);
          },
        };
        return render();
      }
      if (action === 'todo-delete-task') {
        const tid = btn.dataset.taskId;
        await callTodo('delete_task', { taskId: tid }, { renderAfter: false });
        if (state.todo.selectedTaskId === tid) state.todo.selectedTaskId = null;
        state.todo.selectedIds = (state.todo.selectedIds || []).filter((id) => id !== tid);
        render();
        return addToast('Задача удалена (можно вернуть через ↶ Отменить)');
      }
      if (action === 'todo-undo') {
        const res = await callTodo('undo', {});
        return addToast(res?.result?.undone ? `Отменено: ${res.result.label || 'действие'}` : 'Нечего отменять');
      }
      if (action === 'todo-export') {
        const fmt = btn.dataset.format === 'markdown' ? 'markdown' : 'json';
        const res = await transport.callTool('app_todo_action', {
          action: fmt === 'markdown' ? 'export_markdown' : 'export_json',
        });
        const payload = fmt === 'markdown' ? (res?.markdown || '') : JSON.stringify(res?.exportData || {}, null, 2);
        const mime = fmt === 'markdown' ? 'text/markdown;charset=utf-8' : 'application/json;charset=utf-8';
        const ext = fmt === 'markdown' ? 'md' : 'json';
        const blob = new Blob([payload], { type: mime });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `df-todo-planner.${ext}`;
        a.click();
        URL.revokeObjectURL(url);
        return addToast(`Экспортировано в ${ext.toUpperCase()}`);
      }
      if (action === 'todo-pomo-mode') {
        const mins = Number(btn.dataset.minutes) || 25;
        stopPomodoroInterval();
        state.todo.pomodoro = {
          mode: btn.dataset.mode || 'pomodoro',
          durationSeconds: mins * 60,
          secondsLeft: mins * 60,
          running: false,
          taskId: btn.dataset.taskId || null,
        };
        return render();
      }
      if (action === 'todo-pomo-toggle') {
        const p = state.todo.pomodoro;
        const targetTaskId = btn.dataset.taskId || null;
        if (p.running && p.taskId === targetTaskId) {
          stopPomodoroInterval();
          return render();
        }
        // If switching from another task while running, reassign cleanly without stopping.
        p.taskId = targetTaskId;
        if (!p.running) {
          startPomodoroInterval();
        }
        return render();
      }
      if (action === 'todo-pomo-reset') {
        stopPomodoroInterval();
        state.todo.pomodoro.secondsLeft = state.todo.pomodoro.durationSeconds || 1500;
        return render();
      }
      if (action === 'todo-pomo-log') {
        const p = state.todo.pomodoro;
        const mins = Math.max(1, Math.round((p.durationSeconds || 1500) / 60));
        await callTodo('log_focus', {
          taskId: btn.dataset.taskId || '',
          mode: p.mode || 'pomodoro',
          minutes: mins,
        });
        const isBreak = p.mode === 'short_break' || p.mode === 'long_break';
        return addToast(isBreak ? `☕ Записана пауза (${mins} мин)` : `🍅 Засчитано +${mins} мин фокуса`);
      }
      if (action === 'todo-df-card') {
        const res = await transport.callTool('app_todo_action', { action: 'format_df_draft', taskId: btn.dataset.taskId });
        state.artifactModal = {
          title: `Шаблон карточки DF для: ${res?.idea?.title || ''}`,
          content: res?.idea?.taskCardMarkdown || '',
        };
        return render();
      }
      if (action === 'todo-df-kb') {
        const tid = btn.dataset.taskId;
        state.confirmModal = {
          title: 'Отправить идею в DF Knowledge Base Inbox',
          message: 'Создать локальный черновик знания в DF через df kb capture для выбранной задачи?',
          onConfirm: async () => {
            const res = await callTodo('send_to_df_kb', { taskId: tid, confirmAction: true });
            addToast(res?.ok ? 'Идея отправлена в DF KB inbox' : 'Создать черновик KB не удалось (см. настройки окружения)', res?.ok ? 'ok' : 'err');
          },
        };
        return render();
      }
      if (action === 'todo-hotkey-start') {
        const hotkey = document.getElementById('todo-hotkey-select')?.value || state.todo.selectedHotkey || 'Ctrl+Alt+Space';
        state.todo.selectedHotkey = hotkey;
        state.confirmModal = {
          title: `Запустить системный вброс (${hotkey})`,
          message: `Будет запущен фоновый процесс Windows-трея с глобальной клавишей ${hotkey}, который открывает всплывающее окно быстрого вброса поверх любых приложений.`,
          onConfirm: async () => {
            const res = await callTodo('hotkey_start', { hotkey, confirmAction: true });
            addToast(res?.hotkeyStatus?.running ? `Глобальный хоткей ${hotkey} активен (PID ${res.hotkeyStatus.pid})` : `Запуск хоткея ${hotkey} выполнен`);
          },
        };
        return render();
      }
      if (action === 'todo-hotkey-stop') {
        await callTodo('hotkey_stop', {});
        return addToast('Системный хоткей вброса остановлен');
      }
      if (action === 'todo-hotkey-cmd') {
        const res = await transport.callTool('app_todo_action', { action: 'hotkey_status' });
        const hs = res?.hotkeyStatus || state.todo.data?.hotkeyStatus || {};
        state.artifactModal = {
          title: 'Команды системного вброса Windows',
          content: [
            '# Запуск всплывающего окна вброса (Windows 10/11, PowerShell 7 -STA):',
            hs.launchCommand || '',
            '',
            '# Установить в автозапуск Windows (Startup folder):',
            hs.startupCommand || '',
          ].join('\n'),
        };
        return render();
      }
      return;
    }

    if (action === 'jump-next-blocker') {
      const q = state.dashboard?.summaries?.['queue-workbenches'] || {};
      const cState = deriveCockpitState({
        tasks: (q.tickets || []).map((t) => ({ id: t.ticketId || t.id, effectState: t.effectState, budgetExceeded: Boolean(t.budgetExceeded), reviewOverdue: Boolean(t.reviewOverdue), hasConflict: Boolean(t.hasConflict) })),
        events: q.arbiterEvents || [],
        bugItems: q.bugItems || [],
      });
      setActiveTab('mission-control');
      render();
      const first = cState.blockers[0];
      addToast(first ? `Блокер: ${first.id || first.bugId} (${first.blockerPriority || first.priority || 'P1'})` : 'Активных блокеров не обнаружено');
      return;
    }
    if (action === 'refresh-pr-digest' || action === 'approve-pr-gated') {
      const prId = String(btn.dataset.pr || '');
      const prsSummary = state.dashboard?.summaries?.['pr-release-gate'] || {};
      const queuePrs = state.dashboard?.summaries?.['queue-workbenches']?.pullRequests || [];
      const allPrs = [...(prsSummary.pullRequests || []), ...(prsSummary.repos || []).flatMap((r) => r.prs || []), ...queuePrs];
      const match = allPrs.find((p) => String(p.number || p.id || '') === prId);
      if (!match) {
        return addToast(`PR #${prId} не найден в актуальном снимке`, 'err');
      }
      if (action === 'refresh-pr-digest') {
        const tuple = {
          headSha: match.headSha || match.headRefOid || '',
          baseSha: match.baseSha || match.baseRefOid || '',
          mergeResultSha: match.mergeResultSha || '',
          suiteRunId: match.suiteRunId || '',
        };
        state.prDigests[prId] = computeHbmsDigest(tuple);
        state.prReviewedHeads[prId] = tuple.headSha;
        addToast(`Дайджест H/B/M/S для PR #${prId} обновлён (${state.prDigests[prId].slice(0, 12)})`);
        return render();
      }
      const gate = evaluatePrApproveGate(
        {
          headSha: match.headSha || match.headRefOid || '',
          reviewedHeadSha: state.prReviewedHeads?.[prId] || match.reviewedHeadSha || '',
          baseSha: match.baseSha || match.baseRefOid || '',
          mergeResultSha: match.mergeResultSha || '',
          suiteRunId: match.suiteRunId || '',
        },
        state.prDigests?.[prId] || match.visibleDigest || '',
      );
      if (!gate.allowed) {
        return addToast(`Блокировка Approve для PR #${prId}: ${gate.reason}`, 'err');
      }
      addToast(`Approve PR #${prId} подтверждён (digest ${gate.expectedDigest.slice(0, 12)})`);
      return render();
    }
    if (action === 'export-analytics-csv' || action === 'export-analytics-json') {
      const usage = state.dashboard?.summaries?.['usage-economics'] || {};
      const rows = buildAnalyticsExportRows(usage.modelsBreakdown || [], state.usagePeriod || 'today');
      const payload = action === 'export-analytics-csv' ? formatAnalyticsCsv(rows) : JSON.stringify(rows, null, 2);
      const mime = action === 'export-analytics-csv' ? 'text/csv;charset=utf-8' : 'application/json;charset=utf-8';
      const ext = action === 'export-analytics-csv' ? 'csv' : 'json';
      const blob = new Blob([payload], { type: mime });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `df-fleet-analytics-${state.usagePeriod || 'today'}.${ext}`;
      a.click();
      URL.revokeObjectURL(url);
      return addToast(`Экспортировано (${rows.length} строк) в ${ext.toUpperCase()}`);
    }
    if (action === 'open-cmdk') {
      return openCmdPalette();
    }
    if (action === 'exec-cmdk') {
      const kind = btn.dataset.kind;
      closeCmdPalette({ restoreFocus: false });
      if (kind === 'switch-tab') {
        setActiveTab(btn.dataset.tab);
        render();
        if (['project-progress', 'project-cost', 'project-velocity'].includes(state.activeTab)) {
          ensureAnalyticsHydrated();
        }
        return;
      }
      if (kind === 'quick-tool') {
        const toolName = btn.dataset.tool;
        render();
        const selProj = getSelectedAnalyticsProject(state);
        const toolArgs = toolName === 'app_project_analytics_query'
          ? {
              action: 'sync',
              autoStart: true,
              projectId: selProj?.id || undefined,
              window: state.analyticsVelocityWindow,
              days: state.analyticsPeriodDays,
              port: getViewerPort(),
            }
          : {};
        await transport.callTool(toolName, toolArgs);
        await refreshDashboard(true);
        return addToast(`Выполнено: ${toolName}`);
      }
      if (kind === 'open-add-provider') {
        setActiveTab('fleet-models');
        state.addProviderModal = true;
        return render();
      }
      if (kind === 'open-add-extension') {
        setActiveTab('extensions-system');
        state.addExtensionModal = true;
        return render();
      }
      if (kind === 'open-ticket') {
        setActiveTab('queue-workbenches');
        state.selectedTicketId = btn.dataset.ticket;
        return render();
      }
      if (kind === 'jump-extension') {
        setActiveTab('extensions-system');
        return render();
      }
      if (kind === 'todo-quick-add') {
        const rawInput = btn.dataset.rawInput || '';
        if (!rawInput) return render();
        state.todo.listId = null;
        state.todo.smartList = 'my_day';
        state.todo.search = '';
        state.todo.tag = '';
        state.todo.priority = 0;
        const res = await callTodo('create_task', { rawInput, inMyDay: true }, { renderAfter: false });
        if (res?.result?.id) state.todo.selectedTaskId = res.result.id;
        setActiveTab('todo-planner');
        render();
        return addToast(`Создано в To-Do: ${res?.result?.title || rawInput}`);
      }
      if (kind === 'todo-jump-task') {
        const targetId = btn.dataset.todoId || null;
        state.todo.selectedTaskId = targetId;
        setActiveTab('todo-planner');
        if (targetId && !(state.todo.data?.tasks || []).some((t) => t.id === targetId)) {
          state.todo.listId = null;
          state.todo.smartList = 'all';
          state.todo.search = '';
          state.todo.tag = '';
          state.todo.priority = 0;
          await callTodo('query', {});
          return;
        }
        return render();
      }
    }

    if (action === 'switch-group') {
      state.signalsDrawerOpen = false;
      state.selectedTicketId = null;
      setActiveGroup(btn.dataset.group);
      render();
      if (['project-progress', 'project-cost', 'project-velocity'].includes(state.activeTab)) {
        ensureAnalyticsHydrated();
      }
      if (state.activeTab === 'pr-release-gate' && (state.dashboard?.summaries?.['pr-release-gate']?.repos || []).length === 0) {
        await transport.callTool('app_refresh_prs', {});
        await refreshDashboard(true);
      }
      return;
    }

    if (action === 'switch-tab') {
      state.signalsDrawerOpen = false;
      state.selectedTicketId = null;
      setActiveTab(btn.dataset.tab);
      render();
      if (['project-progress', 'project-cost', 'project-velocity'].includes(state.activeTab)) {
        ensureAnalyticsHydrated();
      }
      if (state.activeTab === 'pr-release-gate' && (state.dashboard?.summaries?.['pr-release-gate']?.repos || []).length === 0) {
        await transport.callTool('app_refresh_prs', {});
        await refreshDashboard(true);
      }
      return;
    }

    if (action === 'toggle-operator-mode') {
      state.operatorMode = !state.operatorMode;
      return render();
    }
    if (action === 'set-operator-screen') {
      const nextScreen = btn.dataset.screen || 'today';
      if (OPERATOR_SCREENS.some((s) => s.id === nextScreen)) {
        state.operatorScreen = nextScreen;
      }
      return render();
    }
    if (action === 'cycle-theme') {
      const next = state.themeMode === 'auto' ? 'light' : (state.themeMode === 'light' ? 'dark' : 'auto');
      state.themeMode = next;
      applyThemeMode(next);
      return render();
    }
    if (action === 'ds-set-theme') {
      const nextTheme = btn.dataset.theme || 'light';
      state.dsPreviewTheme = nextTheme;
      await transport.callTool('app_design_system_action', { action: 'set_preferences', theme: nextTheme });
      await refreshDashboard(true);
      return;
    }
    if (action === 'ds-set-density') {
      const nextDensity = btn.dataset.density || 'comfortable';
      state.dsPreviewDensity = nextDensity;
      await transport.callTool('app_design_system_action', { action: 'set_preferences', density: nextDensity });
      await refreshDashboard(true);
      return;
    }
    if (action === 'ds-toggle-rtl') {
      const dsPrefs = state.dashboard?.summaries?.['design-system']?.preferences || {};
      const nextRtl = !Boolean(state.dsPreviewRtl ?? dsPrefs.previewRtl);
      state.dsPreviewRtl = nextRtl;
      await transport.callTool('app_design_system_action', { action: 'set_preferences', previewRtl: nextRtl });
      await refreshDashboard(true);
      return;
    }
    if (action === 'ds-toggle-enabled') {
      const enable = btn.dataset.enabled === '1';
      await transport.callTool('app_design_system_action', { action: 'set_preferences', enabled: enable });
      await refreshDashboard(true);
      return addToast(enable ? 'Слой дизайн-системы включён' : 'Слой дизайн-системы отключён (AC-13)');
    }
    if (action === 'ds-subtab') {
      state.dsSubtab = btn.dataset.subtab || 'tokens';
      return render();
    }
    if (action === 'ds-reg-cat') {
      state.dsRegistryCat = btn.dataset.cat || 'all';
      return render();
    }
    if (action === 'ds-set-accent') {
      const nextAccent = btn.dataset.accent || 'blue';
      state.dsPreviewAccent = nextAccent;
      await transport.callTool('app_design_system_action', { action: 'set_preferences', accentId: nextAccent });
      await refreshDashboard(true);
      return;
    }
    if (action === 'ds-synthesize') {
      const domain = document.getElementById('ds-synth-domain')?.value || state.dsSynthDomain || 'saas analytics workbench';
      const identityMode = document.getElementById('ds-synth-identity')?.value || state.dsSynthIdentity || 'bespoke';
      state.dsSynthDomain = domain;
      state.dsSynthIdentity = identityMode;
      const res = await transport.callTool('app_design_system_action', { action: 'synthesize_concepts', domain, identityMode });
      state.dsSynthResult = res;
      state.dsUiSpecResult = null;
      return render();
    }
    if (action === 'ds-validate-uispec') {
      const topDna = state.dsSynthResult?.concepts?.[0];
      const uiSpec = {
        schema_id: 'design.uispec.v1',
        project_id: topDna?.project_id || 'studio-product',
        direction_lock_id: topDna?.archetype || 'industrial-precision',
        archetype: topDna?.archetype || 'industrial-precision',
        locales: ['ru', 'en', 'ar'],
        declared_states: ['default', 'loading', 'empty', 'error', 'success'],
        routes: [{
          id: 'overview',
          path: '/',
          nav_depth: topDna?.axes?.grid?.max_nav_depth || 2,
          card_nesting_depth: topDna?.axes?.surfaces?.max_card_nesting_depth || 2,
          zones: [{ zone_id: 'main', primary_cta_count: 1, primary_cta_label: 'Создать проект', components: ['app-shell', 'primary-button', 'virtualized-table'] }],
        }],
      };
      const res = await transport.callTool('app_design_system_action', { action: 'validate_uispec', uiSpec });
      state.dsUiSpecResult = res?.validation || null;
      return render();
    }
    if (action === 'ds-lint-preset') {
      const preset = btn.dataset.preset === 'slop' ? 'slop' : 'clean';
      const snippet = preset === 'slop'
        ? '<div class="box" style="color: #8b5cf6; margin-left: 12px; transition: all .2s;">🚀 Lorem ipsum $1,234/mo</div>'
        : '<section class="panel" dir="auto"><button class="btn btn-primary" type="button">Сохранить отчёт</button></section>';
      state.dsLintSnippet = snippet;
      const res = await transport.callTool('app_design_system_action', { action: 'lint_snippet', snippet });
      state.dsLintResult = res?.report || null;
      return render();
    }
    if (action === 'ds-run-lint') {
      const snippet = document.getElementById('ds-lint-snippet')?.value || state.dsLintSnippet || '';
      state.dsLintSnippet = snippet;
      const res = await transport.callTool('app_design_system_action', { action: 'lint_snippet', snippet });
      state.dsLintResult = res?.report || null;
      return render();
    }

    if (action === 'open-project-analytics') {
      state.selectedAnalyticsProjectId = btn.dataset.project || '';
      setActiveTab('project-progress');
      render();
      ensureAnalyticsHydrated();
      return;
    }
    if (action === 'analytics-sync') {
      return await ensureAnalyticsHydrated({ forceRefresh: btn.dataset.refresh === '1' });
    }
    if (action === 'analytics-granularity') {
      state.analyticsGranularity = btn.dataset.granularity || 'day';
      return render();
    }
    if (action === 'open-project-plan') {
      const proj = getSelectedAnalyticsProject(state);
      if (!proj) return;
      const lc = getProjectLifecycle(state, proj);
      state.projectPlanModal = {
        projectId: proj.id,
        name: proj.name,
        ...(lc?.plan || {}),
        expectedPlanVersion: lc?.planVersion,
        startDate: lc?.plan?.startDate || lc?.startDate || '',
      };
      return render();
    }
    if (action === 'submit-project-plan') {
      const pp = state.projectPlanModal;
      if (!pp) return;
      if (!pp.expectedPlanVersion) {
        return addToast('Версия плана не подтверждена. Проверьте источник, обновите панель и откройте план заново. (PLAN_VERSION_UNAVAILABLE)', 'err');
      }
      const receipt = await transport.callTool('app_save_project_plan', {
        projectId: pp.projectId,
        expectedPlanVersion: pp.expectedPlanVersion,
        startDate: document.getElementById('pp-start')?.value || '',
        targetEndDate: document.getElementById('pp-end')?.value || '',
        plannedTasks: Number(document.getElementById('pp-tasks')?.value || 12),
        plannedHours: Number(document.getElementById('pp-hours')?.value || 48),
        hoursPerDay: Number(document.getElementById('pp-hpd')?.value || 6),
        workDaysPerWeek: Number(document.getElementById('pp-wpw')?.value || 5),
        rateRub: Number(document.getElementById('pp-rate')?.value || 1500),
        plannedAiUsd: Number(document.getElementById('pp-ai')?.value || 200),
        riskBufferPct: Number(document.getElementById('pp-risk')?.value || 20),
      });
      if (receipt?.ok !== true || receipt.projectId !== pp.projectId ||
          !['', 'plan/project-plan.json'].includes(receipt.syncedDiskPath)) {
        return addToast('Сохранение плана не подтверждено. Сверьте профиль и файл перед повтором.', 'err');
      }
      state.projectPlanModal = null;
      await refreshDashboard(true);
      return addToast(receipt.syncedDiskPath
        ? 'План сохранён в файле проекта и профиле.'
        : 'План сохранён только в профиле. Файл проекта не обновлён.');
    }
    if (action === 'analytics-period') {
      const days = Number(btn.dataset.days) || 7;
      state.analyticsPeriodDays = days;
      const proj = getSelectedAnalyticsProject(state);
      render();
      await transport.callTool('app_project_analytics_query', { action: 'period', projectId: proj?.id, days, autoStart: true, port: getViewerPort() });
      await refreshDashboard(true);
      return;
    }
    if (action === 'analytics-velocity') {
      const win = btn.dataset.window || '24h';
      state.analyticsVelocityWindow = win;
      const proj = getSelectedAnalyticsProject(state);
      render();
      await transport.callTool('app_project_analytics_query', { action: 'velocity', projectId: proj?.id, window: win, autoStart: true, port: getViewerPort() });
      await refreshDashboard(true);
      return;
    }
    if (action === 'analytics-task-filter') {
      state.analyticsTaskFilter = btn.dataset.filter || 'all';
      return render();
    }
    if (action === 'analytics-open-card') {
      const res = await transport.callTool('app_project_analytics_query', {
        action: 'card',
        projectId: btn.dataset.project,
        taskId: btn.dataset.task,
        version: btn.dataset.hash,
      });
      state.artifactModal = { title: `Карточка ${btn.dataset.task}`, content: res?.card?.text || '' };
      return render();
    }
    if (action === 'template-cmd') {
      const cmd = btn.dataset.cmd;
      if (cmd === 'upgrade_apply') {
        state.confirmModal = {
          title: 'Применить обновление Эталона (df template upgrade)',
          message: 'Будет выполнена проверка 3-way конфликтов, создан снимок отката и обновлены безопасные файлы управляемого слоя. Продолжить?',
          onConfirm: async () => {
            await transport.callTool('app_template_action', { action: 'upgrade_apply', confirmAction: true });
            await refreshDashboard(true);
            addToast('df template upgrade выполнен');
          },
        };
        return render();
      }
      await transport.callTool('app_template_action', { action: cmd });
      await refreshDashboard(true);
      return addToast(`Эталон: ${cmd} завершено`);
    }

    if (action === 'refresh-now') return await refreshDashboard(false);
    if (action === 'probe-fleet') {
      await transport.callTool('app_probe_fleet', {});
      await refreshDashboard(true);
      return addToast('Каталоги моделей и квоты обновлены');
    }
    if (action === 'check-cli-freshness') {
      const res = await transport.callTool('app_check_cli_freshness', { force: true });
      await refreshDashboard(true);
      const upd = res?.freshness?.summary?.updateAvailableCount ?? 0;
      const tot = res?.freshness?.summary?.totalChecked ?? 0;
      const fail = res?.freshness?.summary?.failedCount ?? 0;
      if (tot > 0 && fail === tot) {
        return addToast(`Не удалось проверить CLI (ошибок: ${fail})`, 'err');
      }
      return addToast(`Свежесть CLI проверена (${tot} пров., обновлений: ${upd}${fail ? `, ошибок: ${fail}` : ''})`);
    }
    if (action === 'refresh-usage') {
      await transport.callTool('app_refresh_usage', {});
      await refreshDashboard(true);
      return addToast('Телеметрия и стоимость пересчитаны');
    }
    if (action === 'run-cache-diagnostic') {
      const sampleLog = [
        '✔ PASS: suite 1 ok',
        '✔ PASS: suite 2 ok',
        '✔ PASS: suite 3 ok',
        '✘ FAIL: sample assertion error at line 42',
      ].join('\n');
      const [lintRes, compRes] = await Promise.all([
        transport.callTool('app_cache_engine_action', {
          action: 'lint_prefix',
          providerId: 'codex',
          modelId: 'gpt-6.2-sol',
          systemPrompt: 'Static system rules block',
          tools: [{ name: 'b_tool' }, { name: 'a_tool' }],
          repoContext: 'Stable repo context',
        }),
        transport.callTool('app_cache_engine_action', {
          action: 'compress_output',
          providerId: 'codex',
          rawText: sampleLog,
          mode: 'test',
        }),
      ]);
      await refreshDashboard(true);
      const score = lintRes?.compiled?.lint?.score ?? 100;
      const pct = compRes?.compressed?.savingsPercent ?? 0;
      return addToast(`4-Tier Cache Test: Prefix Score ${score}/100 · Сжатие тестов -${pct}%`);
    }
    if (action === 'clear-local-cas') {
      state.confirmModal = {
        title: 'Очистить локальный CAS и счётчики кэша?',
        message: 'Все сохранённые записи CAS и локальная статистика экономии токенов будут удалены.',
        onConfirm: async () => {
          await transport.callTool('app_cache_engine_action', { action: 'clear_local_cache', confirmAction: true });
          await refreshDashboard(true);
          addToast('Локальный CAS и счётчики очищены');
        },
      };
      return render();
    }
    if (action === 'set-tc-guard-mode') {
      const allowedModes = ['off', 'banner', 'hard_stop', 'auto_handoff'];
      const nextMode = allowedModes.includes(btn.dataset.mode) ? btn.dataset.mode : 'banner';
      await transport.callTool('app_token_craft_guard_config', { action: 'update', mode: nextMode });
      await refreshDashboard(true);
      return addToast(`Режим авто-защиты Token Craft: ${nextMode}`);
    }
    if (action === 'save-tc-guard') {
      const clampK = (id, fb) => {
        const n = Number(document.getElementById(id)?.value);
        return Math.max(50, Math.min(900, Number.isFinite(n) ? Math.round(n) : fb)) * 1000;
      };
      const w1 = clampK('tcg-warn1', 120);
      const w2 = clampK('tcg-warn2', 150);
      const stopTok = clampK('tcg-stop', 200);
      const handoffTok = clampK('tcg-handoff', 150);
      await transport.callTool('app_token_craft_guard_config', {
        action: 'update',
        warnThresholds: [w1, w2],
        hardStopThreshold: stopTok,
        autoHandoffThreshold: handoffTok,
        blockLongWaits: Boolean(document.getElementById('tcg-block-waits')?.checked),
        warnIdleTtl: Boolean(document.getElementById('tcg-idle-ttl')?.checked),
        warnModelSwitch: Boolean(document.getElementById('tcg-model-switch')?.checked),
        autoWrapNoisyCommands: Boolean(document.getElementById('tcg-auto-wrap')?.checked),
      });
      await refreshDashboard(true);
      return addToast('Настройки защиты контекста и KV-кэша сохранены');
    }
    if (action === 'set-usage-period') {
      state.usagePeriod = btn.dataset.period;
      return render();
    }
    if (action === 'set-leaderboard-metric') {
      state.leaderboardMetric = btn.dataset.metric || 'tokens';
      return render();
    }
    if (action === 'set-models-sort') {
      state.modelsSort = btn.dataset.sort || 'tokens';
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

    // Global Signal Ribbon & Drawer actions
    if (action === 'filter-free-radar') {
      state.freeRadarFilter = btn.dataset.filter || 'all';
      return render();
    }
    if (action === 'toggle-signal-ribbon') {
      state.signalRibbonCollapsed = !state.signalRibbonCollapsed;
      return render();
    }
    if (action === 'open-signals-drawer') {
      state.signalsDrawerOpen = true;
      state.signalsDrawerTab = btn.dataset.tab || 'free';
      if (btn.dataset.filter) state.freeRadarFilter = btn.dataset.filter;
      return render();
    }
    if (action === 'toggle-signals-drawer') {
      state.signalsDrawerOpen = !state.signalsDrawerOpen;
      return render();
    }
    if (action === 'close-signals-drawer') {
      state.signalsDrawerOpen = false;
      return render();
    }
    if (action === 'switch-signals-drawer-tab') {
      state.signalsDrawerTab = btn.dataset.tab || 'free';
      return render();
    }

    // Fleet actions
    if (action === 'scan-free-models') {
      const res = await transport.callTool('app_scan_free_models', { force: true });
      await refreshDashboard(true);
      const r = res?.freeModelsRadar || {};
      return addToast(`FREE Radar: ${r.freeCount ?? 0} бесплатных мод. (проверено ${r.providersChecked ?? 0} ИИ/IDE)`);
    }
    if (action === 'activate-free-model') {
      await transport.callTool('app_update_agent_config', {
        agentId: btn.dataset.provider,
        model: btn.dataset.model,
      });
      await refreshDashboard(true);
      return addToast(`${btn.dataset.provider}: выбрана бесплатная модель ${btn.dataset.model}`);
    }
    if (action === 'toggle-provider-enabled') {
      const nextEnabled = btn.dataset.nextEnabled === 'true';
      await transport.callTool('app_update_agent_config', {
        agentId: btn.dataset.provider,
        enabled: nextEnabled,
      });
      await refreshDashboard(true);
      return addToast(`${btn.dataset.provider}: ${nextEnabled ? '🟢 Включён' : '🔴 Выключен'}`);
    }
    if (action === 'set-channel') {
      const ch = btn.dataset.channel;
      await transport.callTool('app_update_agent_config', {
        agentId: btn.dataset.provider,
        channel: ch,
      });
      await refreshDashboard(true);
      return addToast(`${btn.dataset.provider}: канал переключён на ${ch}`);
    }
    if (action === 'set-effort') {
      const card = btn.closest('[data-provider-card]');
      const input = card?.querySelector('[data-field="reasoningEffort"]');
      if (input) input.value = btn.dataset.effort;
      card?.querySelectorAll('[data-action="set-effort"]').forEach((b) => b.classList.toggle('active', b === btn));
      return;
    }
    if (action === 'pick-free-model') {
      const card = btn.closest('[data-provider-card]');
      const sel = card?.querySelector('[data-field="model"]');
      if (sel) {
        sel.value = btn.dataset.model || '';
        syncCardFreeModelHighlight(card);
      }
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
      closeCmdPalette({ restoreFocus: true });
      state.pricingModal = null; state.addProviderModal = false;
      state.createAiTicketModal = false; state.newV2TaskModal = false; state.projectPlanModal = null;
      state.addExtensionModal = false; state.todoImportModal = false; state.artifactModal = null; state.confirmModal = null;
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
      const tid = btn.dataset.ticket;
      const manifestName = btn.dataset.manifest;
      state.confirmModal = {
        title: `Удалить тикет ${tid}?`,
        message: 'Задача будет удалена из выбранного JSON-манифеста оркестратора.',
        onConfirm: async () => {
          await transport.callTool('app_delete_ai_ticket', { ticketId: tid, manifestName, confirmAction: true });
          state.selectedTicketId = null;
          await refreshDashboard(true);
          addToast(`Задача ${tid} удалена из манифеста`);
        },
      };
      return render();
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
      setActiveTab('logs-scoreboard');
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
      const facMode = btn.dataset.mode;
      const facPayload = {
        action: facMode,
        name: state.factoryName,
        profiles: state.factorySelectedProfiles,
        tier: document.getElementById('fac-tier')?.value || 'C2',
        riskProfile: document.getElementById('fac-risk')?.value || 'Lite',
        ndaLevel: document.getElementById('fac-nda')?.value || 'private-cloud-ai-ok',
        clientContour: Boolean(document.getElementById('fac-client-contour')?.checked),
        confirmAction: facMode === 'scaffold_create',
      };
      const facStart = document.getElementById('fac-start')?.value?.trim();
      const facTasks = document.getElementById('fac-tasks')?.value?.trim();
      const facHours = document.getElementById('fac-hours')?.value?.trim();
      const facRate = document.getElementById('fac-rate')?.value?.trim();
      const facAi = document.getElementById('fac-ai')?.value?.trim();
      const facRiskBuf = document.getElementById('fac-risk-buf')?.value?.trim();
      if (facStart) facPayload.startDate = facStart;
      if (facTasks) facPayload.plannedTasks = Number(facTasks);
      if (facHours) facPayload.plannedHours = Number(facHours);
      if (facRate !== '' && facRate !== undefined) facPayload.rateRub = Number(facRate);
      if (facAi !== '' && facAi !== undefined) facPayload.plannedAiUsd = Number(facAi);
      if (facRiskBuf !== '' && facRiskBuf !== undefined) facPayload.riskBufferPct = Number(facRiskBuf);

      await transport.callTool('app_factory_action', facPayload);
      if (facMode === 'scaffold_create') {
        state.selectedAnalyticsProjectId = state.factoryName;
      }
      await refreshDashboard(true);
      return addToast(facMode === 'scaffold_preview' ? 'Dry-Run предпросмотр готов' : `Проект ${state.factoryName} создан с планом сроков и цены!`);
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
        confirmAction: btn.dataset.check === 'run_quality_gate',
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
      const extId = btn.dataset.ext;
      state.confirmModal = {
        title: `Удалить расширение «${extId}»?`,
        message: 'Пользовательская команда будет удалена из DF Control Center.',
        onConfirm: async () => {
          await transport.callTool('app_remove_extension', { extensionId: extId, confirmAction: true });
          await refreshDashboard(true);
          addToast('Пользовательское расширение удалено');
        },
      };
      return render();
    }
    if (action === 'rebuild-panel') {
      const res = await transport.callTool('app_rebuild_panel', { confirmAction: true });
      return addToast(res?.message || 'UI бандл пересобран');
    }
    if (action === 'cem-toggle') {
      const cem = state.crossIdeM1;
      if (cem.enabled) {
        crossIdeSession.disable();
        Object.assign(cem, { enabled: false, items: [], preview: null, revealed: null, lastErrorCode: '', confirmWt: false, confirmMode: false, confirmRight: false });
        render();
        return addToast('Cross-IDE M1 выключен, память сеанса очищена');
      }
      crossIdeSession.enable();
      cem.enabled = true;
      cem.lastErrorCode = '';
      render();
      return addToast('Cross-IDE M1 включён только в памяти сеанса');
    }
    if (action === 'cem-register-binding' || action === 'cem-add-item' || action === 'cem-remove-item' || action === 'cem-preview' || action === 'cem-confirm' || action === 'cem-reset') {
      const cem = state.crossIdeM1;
      if (!cem.enabled) return addToast('FEATURE_DISABLED', 'err');
      const val = (id) => document.getElementById(id)?.value ?? '';
      const chk = (id) => Boolean(document.getElementById(id)?.checked);
      cem.projectId = val('cem-project-id').trim();
      cem.repoId = val('cem-repo-id').trim();
      cem.worktreeId = val('cem-worktree-id').trim();
      cem.taskId = val('cem-task-id').trim();
      cem.branch = val('cem-branch').trim();
      cem.headSha = val('cem-head-sha').trim();
      cem.sourceIde = val('cem-source-ide') || 'codex';
      cem.targetIde = val('cem-target-ide') || 'antigravity';
      cem.targetProviderMode = val('cem-provider-mode') || 'unknown';
      cem.lang = val('cem-lang') || 'ru';
      cem.strictLocalOnly = chk('cem-strict-local');
      cem.allowExtendedBudget = chk('cem-ext-budget');
      if (document.getElementById('cem-conf-wt')) cem.confirmWt = chk('cem-conf-wt');
      if (document.getElementById('cem-conf-mode')) cem.confirmMode = chk('cem-conf-mode');
      if (document.getElementById('cem-conf-right')) cem.confirmRight = chk('cem-conf-right');

      if (action === 'cem-reset') {
        crossIdeSession.reset();
        Object.assign(cem, { items: [], preview: null, revealed: null, lastErrorCode: '', confirmWt: false, confirmMode: false, confirmRight: false });
        render();
        return addToast('Память сеанса M1 очищена');
      }
      if (action === 'cem-register-binding') {
        const regRes = crossIdeSession.registerBinding({
          projectId: cem.projectId,
          repoId: cem.repoId,
          worktreeId: cem.worktreeId,
          taskId: cem.taskId,
          branch: cem.branch,
          headSha: cem.headSha,
          allowedIdes: ['codex', 'antigravity'],
          strictLocalOnly: cem.strictLocalOnly,
        });
        cem.lastErrorCode = regRes.ok ? '' : regRes.errorCode;
        cem.preview = null;
        cem.revealed = null;
        render();
        return regRes.ok ? addToast('Привязка M1 зафиксирована в памяти') : addToast(regRes.errorCode, 'err');
      }
      if (action === 'cem-add-item') {
        const rawRef = val('cem-item-source').trim();
        let source = null;
        if (rawRef.startsWith('fragment:')) {
          const rest = rawRef.slice('fragment:'.length);
          const atIdx = rest.indexOf('@');
          if (atIdx > 0 && atIdx < rest.length - 1) {
            source = { type: 'fragment', fragmentId: rest.slice(0, atIdx), revision: rest.slice(atIdx + 1), content: val('cem-item-content') };
          }
        } else if (rawRef.startsWith('file:')) {
          const rest = rawRef.slice('file:'.length);
          const m = /^(.*?)(?:#L(\d+)-L(\d+))?$/.exec(rest);
          if (m && m[1]) {
            source = {
              type: 'repo_file',
              relPath: m[1],
              ...(m[2] && m[3] ? { startLine: Number(m[2]), endLine: Number(m[3]) } : {}),
              sha: cem.headSha,
              content: val('cem-item-content'),
            };
          }
        }
        if (!source) {
          cem.lastErrorCode = 'INVALID_SOURCE';
          render();
          return addToast('INVALID_SOURCE', 'err');
        }
        cem.items.push({
          id: `item-${cem.nextItemSeq++}`,
          kind: val('cem-item-kind') || 'observed_fact',
          action: val('cem-item-action') || 'keep',
          source,
          sourceLabel: rawRef,
          manualSummary: val('cem-item-summary'),
          verificationStatus: val('cem-item-vstatus') || 'UNKNOWN',
          checkedSha: cem.headSha,
        });
        cem.lastErrorCode = '';
        cem.preview = null;
        cem.revealed = null;
        render();
        return addToast('Пункт добавлен в выборку M1');
      }
      if (action === 'cem-remove-item') {
        const rmId = btn.dataset.cemId;
        cem.items = cem.items.filter((it) => it.id !== rmId);
        cem.preview = null;
        cem.revealed = null;
        cem.lastErrorCode = '';
        render();
        return addToast('Пункт удалён из выборки');
      }
      if (action === 'cem-preview') {
        const prevRes = await crossIdeSession.preparePreview({
          projectId: cem.projectId,
          worktreeId: cem.worktreeId,
          taskId: cem.taskId,
          branch: cem.branch,
          headSha: cem.headSha,
          sourceIde: cem.sourceIde,
          targetIde: cem.targetIde,
          targetProviderMode: cem.targetProviderMode,
          lang: cem.lang,
          allowExtendedBudget: cem.allowExtendedBudget,
          items: cem.items,
        });
        cem.preview = prevRes.ok ? prevRes.preview : null;
        cem.revealed = null;
        cem.confirmWt = false;
        cem.confirmMode = false;
        cem.confirmRight = false;
        cem.lastErrorCode = prevRes.ok ? '' : prevRes.errorCode;
        render();
        return prevRes.ok ? addToast('Предпросмотр брифа собран') : addToast(prevRes.errorCode, 'err');
      }
      if (action === 'cem-confirm') {
        const confRes = await crossIdeSession.confirmAndReveal({
          previewDigest: cem.preview?.briefSha256 || '',
          confirmedWorktreeId: cem.confirmWt ? cem.worktreeId : '',
          confirmedTargetIde: cem.confirmMode ? cem.targetIde : '',
          confirmedProviderMode: cem.confirmMode ? cem.targetProviderMode : '',
          confirmedRightToTransfer: cem.confirmRight,
        });
        cem.revealed = confRes.ok ? confRes : null;
        cem.lastErrorCode = confRes.ok ? '' : confRes.errorCode;
        render();
        return confRes.ok ? addToast('Бриф открыт только для ручного копирования') : addToast(confRes.errorCode, 'err');
      }
    }
  } catch (err) {
    addToast(err.message || 'Ошибка выполнения', 'err');
  }
});

document.addEventListener('change', async (ev) => {
  const el = ev.target;
  try {
    if (el.id === 'ds-token-filter') {
      state.dsTokenFilter = el.value || '';
      return render();
    }
    if (el.id === 'todo-sort-select') {
      state.todo.sortBy = el.value || 'smart';
      await callTodo('query', {});
      return;
    }
    if (el.id === 'todo-detail-title' && el.dataset.taskId) {
      const clean = el.value.trim();
      const cur = (state.todo.data?.tasks || []).find((t) => t.id === el.dataset.taskId);
      if (clean && (!cur || cur.title !== clean)) {
        await callTodo('update_task', { taskId: el.dataset.taskId, title: clean });
      }
      return;
    }
    if (el.id === 'todo-detail-status' && el.dataset.taskId) {
      await callTodo('update_task', { taskId: el.dataset.taskId, status: el.value });
      return;
    }
    if (el.id === 'todo-detail-list' && el.dataset.taskId) {
      await callTodo('update_task', { taskId: el.dataset.taskId, listId: el.value });
      return;
    }
    if (el.id === 'todo-detail-due' && el.dataset.taskId) {
      await callTodo('update_task', { taskId: el.dataset.taskId, dueDate: el.value });
      return;
    }
    if (el.id === 'todo-detail-time' && el.dataset.taskId) {
      await callTodo('update_task', { taskId: el.dataset.taskId, dueTime: el.value });
      return;
    }
    if (el.id === 'todo-detail-recurrence' && el.dataset.taskId) {
      await callTodo('update_task', { taskId: el.dataset.taskId, recurrence: el.value });
      return;
    }
    if (el.id === 'todo-detail-est' && el.dataset.taskId) {
      const clampedEst = Math.max(0, Math.min(1440, Math.round(Number(el.value) || 0)));
      el.value = String(clampedEst);
      await callTodo('update_task', { taskId: el.dataset.taskId, estimatedMinutes: clampedEst });
      return;
    }
    if (el.id === 'todo-detail-tags' && el.dataset.taskId) {
      const seen = new Set();
      const tags = [];
      for (const part of el.value.split(/[\s,;]+/)) {
        const clean = part.replace(/^#+/, '').trim().toLowerCase().slice(0, 32);
        if (!clean || seen.has(clean)) continue;
        seen.add(clean);
        tags.push(clean);
        if (tags.length >= 10) break;
      }
      await callTodo('update_task', { taskId: el.dataset.taskId, tags });
      return;
    }
    if (el.id === 'todo-detail-notes' && el.dataset.taskId) {
      const tid = el.dataset.taskId;
      const cur = (state.todo.data?.tasks || []).find((t) => t.id === tid);
      const val = el.value;
      if ((!cur || cur.notes !== val) && !(lastNotesSave.taskId === tid && lastNotesSave.notes === val && Date.now() - lastNotesSave.atMs < 1500) && !todoSubmitBusy.notes) {
        todoSubmitBusy.notes = true;
        try {
          lastNotesSave = { taskId: tid, notes: val, atMs: Date.now() };
          await callTodo('update_task', { taskId: tid, notes: val });
        } finally {
          todoSubmitBusy.notes = false;
        }
      }
      return;
    }
    if (el.id === 'todo-hotkey-select') {
      state.todo.selectedHotkey = el.value;
      return;
    }
  if (el.id === 'analytics-project-select') {
    state.selectedAnalyticsProjectId = el.value;
    render();
    ensureAnalyticsHydrated();
    return;
  }
  if (el.dataset?.action === 'toggle-auto-refresh') { state.autoRefresh = Boolean(el.checked); return; }
  if (el.dataset?.action === 'toggle-hidden-codex') { state.showHiddenCodex = Boolean(el.checked); return render(); }
  if (el.matches?.('[data-field="model"]')) {
    syncCardFreeModelHighlight(el.closest('[data-provider-card]'));
    return;
  }
  if (el.id === 'manifest-select') { state.selectedManifest = el.value; return render(); }
  if (el.id === 'v2-task-status') { state.v2TaskStatusFilter = el.value; return render(); }
  if (el.id === 'fac-name') { state.factoryName = el.value; return; }
  if (el.id === 'fac-tier') { state.factoryTier = el.value; return; }
  if (el.id === 'fac-risk') { state.factoryRisk = el.value; return; }
  if (el.id === 'fac-nda') { state.factoryNda = el.value; return; }
  if (el.id === 'fac-start') { state.factoryStart = el.value; return; }
  if (el.id === 'fac-tasks') { state.factoryTasks = el.value; return; }
  if (el.id === 'fac-hours') { state.factoryHours = el.value; return; }
  if (el.id === 'fac-rate') { state.factoryRate = el.value; return; }
  if (el.id === 'fac-ai') { state.factoryAi = el.value; return; }
  if (el.id === 'fac-risk-buf') { state.factoryRiskBuf = el.value; return; }
  if (el.id === 'fac-client-contour') { state.factoryClientContour = Boolean(el.checked); return; }
  if (el.id === 'spec-strict-chk') { state.specStrict = Boolean(el.checked); return; }
  if (el.id === 'spec-tier-select') { state.specTier = el.value; return; }
  if (el.id === 'kb-inc-shared') { state.kbIncShared = Boolean(el.checked); return; }
  if (el.id === 'kb-inc-drafts') { state.kbIncDrafts = Boolean(el.checked); return; }
  if (el.id === 'spec-target-select' || el.id === 'bak-target-select' || el.id === 'fac-sync-target') {
    state.selectedEngTarget = el.value;
    return;
  }
  if ((el.id === 'drawer-agent' || el.id === 'drawer-model' || el.id === 'drawer-effort') && state.selectedTicketId) {
    const prevOv = state.ticketOverrides[state.selectedTicketId] || { agent: 'auto', model: '', reasoningEffort: '' };
    if (el.id === 'drawer-agent') {
      state.ticketOverrides[state.selectedTicketId] = {
        agent: el.value,
        model: '',
        reasoningEffort: document.getElementById('drawer-effort')?.value ?? prevOv.reasoningEffort,
      };
      return render();
    }
    state.ticketOverrides[state.selectedTicketId] = {
      agent: document.getElementById('drawer-agent')?.value || prevOv.agent || 'auto',
      model: document.getElementById('drawer-model')?.value ?? prevOv.model ?? '',
      reasoningEffort: document.getElementById('drawer-effort')?.value ?? prevOv.reasoningEffort ?? '',
    };
    return;
  }
  if (el.id === 'log-source-select') {
    if (!el.value) {
      ++logLoadSeq;
      state.selectedLogSource = '';
      state.logTitle = '';
      state.logContent = '';
      return render();
    }
    state.selectedLogSource = el.value;
    const seq = ++logLoadSeq;
    try {
      if (el.value.startsWith('job:')) {
        const res = await transport.callTool('app_read_artifact', { kind: 'job-log', jobId: el.value.slice(4) });
        if (seq !== logLoadSeq) return;
        state.logTitle = res.title; state.logContent = res.content;
      } else if (el.value.startsWith('file:')) {
        const res = await transport.callTool('app_read_artifact', { kind: 'ticket-log', logFile: el.value.slice(5) });
        if (seq !== logLoadSeq) return;
        state.logTitle = res.title; state.logContent = res.content;
      }
      render();
    } catch (err) {
      if (seq === logLoadSeq) addToast(err.message || 'Ошибка чтения лога', 'err');
    }
  }
  } catch (err) {
    addToast(err?.message || 'Ошибка сохранения поля', 'err');
  }
});

function renderWithCaretPreserved(updateStateFn, targetId) {
  const active = document.activeElement;
  const keepFocus = active?.id === targetId;
  const sStart = keepFocus ? active.selectionStart : null;
  const sEnd = keepFocus ? active.selectionEnd : null;
  updateStateFn();
  render();
  if (keepFocus) {
    const inp = document.getElementById(targetId);
    if (inp) {
      inp.focus();
      if (sStart !== null && sEnd !== null && typeof inp.setSelectionRange === 'function') {
        try { inp.setSelectionRange(sStart, sEnd); } catch {}
      }
    }
  }
}

// Preserve the draft and its opening version when a dashboard refresh
// rebuilds the modal.
const planFields = {
  'pp-start': 'startDate', 'pp-end': 'targetEndDate', 'pp-tasks': 'plannedTasks',
  'pp-hours': 'plannedHours', 'pp-hpd': 'hoursPerDay', 'pp-wpw': 'workDaysPerWeek',
  'pp-rate': 'rateRub', 'pp-ai': 'plannedAiUsd', 'pp-risk': 'riskBufferPct',
};

document.addEventListener('input', (ev) => {
  const id = ev.target.id;
  if (state.projectPlanModal && Object.hasOwn(planFields, id)) {
    state.projectPlanModal[planFields[id]] = ev.target.value;
    return;
  }
  if (id === 'log-search-input') {
    renderWithCaretPreserved(() => { state.logSearch = ev.target.value; }, id);
  }
  else if (id === 'fleet-search-input') {
    renderWithCaretPreserved(() => { state.fleetSearch = ev.target.value; }, id);
  }
  else if (id === 'models-search-input') {
    renderWithCaretPreserved(() => { state.modelsSearch = ev.target.value; }, id);
  }
  else if (id === 'ds-token-filter') {
    renderWithCaretPreserved(() => { state.dsTokenFilter = ev.target.value; }, id);
  }
  else if (id === 'analytics-task-search') {
    renderWithCaretPreserved(() => { state.analyticsTaskSearch = ev.target.value; }, id);
  }
  else if (['cal-s', 'cal-m', 'cal-l', 'cal-xl', 'cal-rate'].includes(id)) {
    const kMap = { 'cal-s': 'S', 'cal-m': 'M', 'cal-l': 'L', 'cal-xl': 'XL', 'cal-rate': 'rateRub' };
    renderWithCaretPreserved(() => { state.calibrator[kMap[id]] = Math.max(0, Number(ev.target.value) || 0); }, id);
  }
  else if (id === 'v2-task-search') {
    renderWithCaretPreserved(() => { state.v2TaskSearch = ev.target.value; }, id);
  }
  else if (id === 'operator-task-draft') {
    state.operatorDraft = ev.target.value;
    try {
      window.localStorage?.setItem('df-cc-operator-draft', state.operatorDraft);
    } catch {}
  }
  else if (id === 'cmdk-search-input') {
    renderWithCaretPreserved(() => { state.cmdQuery = ev.target.value; state.cmdSelectedIdx = 0; }, id);
  }
  else if (id === 'todo-capture-input') {
    state.todo.captureText = ev.target.value;
    const prevEl = document.getElementById('todo-nlp-preview');
    if (prevEl) prevEl.innerHTML = renderNlpPreviewHtml(state.todo.captureText);
  }
  else if (id === 'todo-new-list-name') {
    state.todo.newListName = ev.target.value;
  }
  else if (id === 'todo-edit-list-name') {
    state.todo.editListName = ev.target.value;
  }
  else if (id === 'todo-search-input') {
    state.todo.search = ev.target.value;
    const mySeq = ++todoSearchSeq;
    if (todoSearchTimer) clearTimeout(todoSearchTimer);
    todoSearchTimer = setTimeout(async () => {
      try {
        await callTodo('query', {}, { renderAfter: false });
        if (mySeq !== todoSearchSeq) return;
        const active = document.activeElement;
        const wasSearchFocused = active?.id === 'todo-search-input';
        const selStart = wasSearchFocused ? active.selectionStart : null;
        const selEnd = wasSearchFocused ? active.selectionEnd : null;
        render();
        if (wasSearchFocused) {
          const inp = document.getElementById('todo-search-input');
          if (inp) {
            inp.focus();
            if (selStart !== null && selEnd !== null) inp.setSelectionRange(selStart, selEnd);
          }
        }
      } catch {}
    }, 180);
  }
});

// HTML5 Drag & Drop for To-Do cards -> Kanban columns & Sidebar lists
document.addEventListener('dragstart', (ev) => {
  const card = ev.target?.closest?.('[data-drag-task-id]');
  if (!card) return;
  draggingTodoTaskId = card.dataset.dragTaskId || '';
  if (ev.dataTransfer) {
    ev.dataTransfer.effectAllowed = 'move';
    ev.dataTransfer.setData('text/plain', draggingTodoTaskId);
  }
  card.classList.add('is-dragging');
});

document.addEventListener('dragend', () => {
  draggingTodoTaskId = '';
  document.querySelectorAll('.is-dragging, .is-drop-target').forEach((el) => {
    el.classList.remove('is-dragging', 'is-drop-target');
  });
});

document.addEventListener('dragover', (ev) => {
  if (!draggingTodoTaskId) return;
  const target = ev.target?.closest?.('[data-drop-status], [data-drop-list-id], [data-drop-smart]');
  if (!target) return;
  ev.preventDefault();
  if (ev.dataTransfer) ev.dataTransfer.dropEffect = 'move';
  if (!target.classList.contains('is-drop-target')) {
    document.querySelectorAll('.is-drop-target').forEach((el) => {
      if (el !== target) el.classList.remove('is-drop-target');
    });
    target.classList.add('is-drop-target');
  }
});

document.addEventListener('dragleave', (ev) => {
  const target = ev.target?.closest?.('[data-drop-status], [data-drop-list-id], [data-drop-smart]');
  if (target && (!ev.relatedTarget || !target.contains(ev.relatedTarget))) {
    target.classList.remove('is-drop-target');
  }
});

document.addEventListener('drop', async (ev) => {
  const target = ev.target?.closest?.('[data-drop-status], [data-drop-list-id], [data-drop-smart]');
  if (!target) return;
  ev.preventDefault();
  target.classList.remove('is-drop-target');
  const taskId = draggingTodoTaskId || ev.dataTransfer?.getData('text/plain') || '';
  draggingTodoTaskId = '';
  if (!taskId) return;

  const existingTask = (state.todo.data?.tasks || []).find((t) => t.id === taskId);

  try {
    if (target.dataset.dropStatus) {
      if (existingTask?.status === target.dataset.dropStatus) return;
      await callTodo('update_task', { taskId, status: target.dataset.dropStatus });
      return addToast('Статус обновлён');
    }
    if (target.dataset.dropListId) {
      if (existingTask?.listId === target.dataset.dropListId) return;
      await callTodo('update_task', { taskId, listId: target.dataset.dropListId });
      return addToast('Перенесено в список');
    }
    const sm = target.dataset.dropSmart;
    if (sm === 'my_day') {
      if (existingTask?.inMyDay) return;
      await callTodo('update_task', { taskId, inMyDay: true });
      return addToast('Добавлено в «Мой день»');
    }
    if (sm === 'important') {
      if (existingTask?.important) return;
      await callTodo('update_task', { taskId, important: true });
      return addToast('Отмечено важным');
    }
    if (sm === 'planned') {
      if (existingTask?.dueDate) return;
      await callTodo('update_task', { taskId, dueDate: addLocalIsoOffsetDays(0) });
      return addToast('Запланировано на сегодня');
    }
    if (sm === 'inbox') {
      if (existingTask && !existingTask.listId && existingTask.status !== 'done') return;
      await callTodo('update_task', { taskId, listId: '' });
      return addToast('Перенесено во «Входящие»');
    }
    if (sm === 'completed') {
      if (existingTask?.status === 'done') return;
      await callTodo('update_task', { taskId, status: 'done' });
      return addToast('Задача завершена');
    }
  } catch (err) {
    addToast(err?.message || 'Не удалось перенести задачу', 'err');
  }
});

transport.onToolResult((res) => {
  const sc = res?.structuredContent;
  if (sc?.dashboard) {
    state.dashboard = sc.dashboard;
    if (sc.dashboard?.summaries?.['todo-planner'] && !state.todo.data) {
      state.todo.data = sc.dashboard.summaries['todo-planner'];
    }
    if (sc.initialTab) setActiveTab(sc.initialTab);
    else setActiveTab(state.activeTab);
    state.loading = false;
    render();
  }
});

async function boot() {
  render();
  const hostInfo = await transport.init();
  state.hostCaps = hostInfo.capabilities || {};
  await refreshDashboard(true);
  ensureAnalyticsHydrated();
  maybeAutoCheckCliFreshness();
  maybeAutoScanFreeModels();
  state.refreshTimer = setInterval(() => {
    const activeCount = state.dashboard?.summaries?.['mission-control']?.activeJobs?.length || 0;
    if (state.autoRefresh && activeCount > 0) {
      refreshDashboard(true, { background: true });
    }
    maybeAutoCheckCliFreshness();
    maybeAutoScanFreeModels();
  }, 5000);

  // Sync To-Do planner on window focus so tasks added via Windows global hotkey overlay appear immediately.
  const refreshTodoIfVisible = () => {
    if (state.activeTab !== 'todo-planner' || isUserEditingInput() || hasOpenModal()) return;
    if (todoFocusRefreshTimer) clearTimeout(todoFocusRefreshTimer);
    todoFocusRefreshTimer = setTimeout(() => {
      todoFocusRefreshTimer = null;
      if (state.activeTab === 'todo-planner' && !isUserEditingInput() && !hasOpenModal()) {
        callTodo('query', {}, { renderAfter: true }).catch(() => {});
      }
    }, 350);
  };
  window.addEventListener('focus', refreshTodoIfVisible);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') refreshTodoIfVisible();
  });
  document.addEventListener('focusout', () => {
    setTimeout(() => {
      if (state.pendingBackgroundRender && !isUserEditingInput() && !hasOpenFormModal()) {
        state.pendingBackgroundRender = false;
        render();
      }
    }, 0);
  });
}

boot().catch((err) => {
  const root = document.getElementById('app-root');
  if (root) {
    root.innerHTML = `<div class="boot-loader"><div class="pill pill-danger">Ошибка инициализации: ${esc(err.message)}</div></div>`;
  }
});
