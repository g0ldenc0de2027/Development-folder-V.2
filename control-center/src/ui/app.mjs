import { renderAppModals } from './views/app-modals.mjs';
import { handleTodoClickAction } from './views/app-todo-actions.mjs';
import { registerAppClickHandler } from './views/app-click-handler.mjs';
import { dfIcon } from './df-icons.mjs';
import { esc } from './components.mjs';
import { createAntigravityTransport } from './transport.mjs';
import { getProjectLifecycle, getSelectedAnalyticsProject } from './views/analytics-views.mjs';
import { renderTicketDrawer } from './views/delivery-views.mjs';
import { computeHbmsDigest, deriveCockpitState, evaluatePrApproveGate } from '../modules/fleet-cockpit.mjs';
import { buildAnalyticsExportRows, formatAnalyticsCsv } from './views/fleet-analytics.mjs';
import './views/engineering-views.mjs';
import './views/improvement-journal-view.mjs';
import './views/design-system-view.mjs';
import { renderGlobalSignalRibbon, renderGlobalSignalsDrawer } from './views/operations-views.mjs';
import { shouldShowSharedKbGate } from './views/shared-kb-gate.mjs';
import { taskContext } from './views/skills-rules.mjs';
import { OPERATOR_SCREENS, renderOperatorWorkbench } from './views/operator-desk-view.mjs';
import { renderGlobalLimitAlertRibbon } from './views/fleet-limit-alerts.mjs';
import { renderCreateProjectView, renderMinimalWorkspace, renderModeHeaderControls, renderSpecStudioView } from './views/minimal-mode-view.mjs';
import './views/ai-dialog-view.mjs';
import { getView } from './views/registry.mjs';
import { formatPomodoroClock, renderNlpPreviewHtml } from './views/todo-view.mjs';
import { createCrossIdeHandoffSession } from '../core/cross-ide-handoff.mjs';

const crossIdeSession = createCrossIdeHandoffSession();

const transport = createAntigravityTransport();

function readSavedTheme() { try { const v = window.localStorage?.getItem('df-cc-theme'); return v === 'light' || v === 'dark' ? v : 'auto'; } catch { return 'auto'; } }
function readSavedViewMode() { try { return window.localStorage?.getItem('df-cc-view-mode') === 'minimal' ? 'minimal' : 'advanced'; } catch { return 'advanced'; } }
function readSavedOperatorDraft() { try { return window.localStorage?.getItem('df-cc-operator-draft') || ''; } catch { return ''; } }

function applyThemeMode(mode) {
  const clean = mode === 'light' || mode === 'dark' || mode === 'high-contrast' ? mode : 'auto';
  if (typeof document !== 'undefined' && document.documentElement) {
    if (clean === 'auto') document.documentElement.removeAttribute('data-theme');
    else document.documentElement.setAttribute('data-theme', clean === 'high-contrast' ? 'light' : clean);
  }
  try {
    window.localStorage?.setItem('df-cc-theme', clean === 'high-contrast' ? 'light' : clean);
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
  if (theme === 'auto') {
    document.documentElement.removeAttribute('data-df-theme');
    if (state.themeMode === 'auto') document.documentElement.removeAttribute('data-theme');
    else document.documentElement.setAttribute('data-theme', state.themeMode);
  } else {
    document.documentElement.setAttribute('data-df-theme', theme);
    document.documentElement.setAttribute('data-theme', theme === 'dark' ? 'dark' : 'light');
  }
  const density = state.dsPreviewDensity || prefs.density || 'comfortable';
  document.documentElement.setAttribute('data-df-density', density);
  const accentId = state.dsPreviewAccent || prefs.accentId || 'blue';
  document.documentElement.setAttribute('data-df-accent', accentId);
}

const state = {
  dashboard: null,
  viewMode: readSavedViewMode(),
  minimalTab: 'fleet', createProjectMode: false, specStudioMode: false,
  workspaceModalOpen: false,
  quotaModalProviderId: '',
  dsQuickModalOpen: false,
  aiDialog: { activeThreadId: '', draft: '', dispatchMode: 'single', intent: 'task_dispatch', author: 'Antigravity · Lead' },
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
  loadError: '',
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
    .map((t) => `<div class="toast ${t.kind === 'err' ? 'toast-err' : (t.kind === 'warn' ? 'toast-warn' : 'toast-ok')}">${esc(t.message)}</div>`)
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
    state.pricingModal || state.addProviderModal || state.createAiTicketModal || state.newV2TaskModal
    || state.addExtensionModal || state.todoImportModal || state.projectPlanModal
    || state.dsAdvisorModalOpen || state.dsQuickModalOpen || state.workspaceModalOpen || state.quotaModalProviderId
    || shouldShowSharedKbGate(state),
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
  const requested = modules.find((m) => m.id === tabId);
  const mod = requested || modules[0];
  if (!mod) {
    state.activeTab = tabId || 'mission-control';
    return;
  }
  if (tabId && !requested) {
    addToast(`Раздел «${tabId}» недоступен в текущем режиме`, 'info');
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
      const data = await transport.callTool('app_get_dashboard', { skipPrFetch, ...(background ? { useCache: true } : {}) });
      if (data && seq === refreshSeq) {
        state.dashboard = data;
        state.loadError = '';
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
      if (seq === refreshSeq) {
        const msg = err?.message || 'Ошибка обновления данных';
        if (!state.dashboard) state.loadError = msg;
        if (!background) addToast(msg, 'err');
      }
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

let activeAppModalId = '';
let appModalReturnFocus = null;
const APP_MODAL_KEYS = ['pricingModal', 'addProviderModal', 'createAiTicketModal', 'newV2TaskModal', 'addExtensionModal', 'projectPlanModal', 'todoImportModal', 'artifactModal', 'confirmModal', 'dsAdvisorModalOpen', 'dsQuickModalOpen', 'sharedKbModalOpen', 'workspaceModalOpen', 'backupFolderModalOpen', 'quotaModalProviderId'];

function openAppModalKey(s) {
  return APP_MODAL_KEYS.find((k) => Boolean(s[k])) || (shouldShowSharedKbGate(s) ? 'sharedKbGate' : '');
}

function describeFocusTarget(el) {
  if (!el || el === document.body) return null;
  const id = el.id || '';
  const action = el.dataset?.action || el.closest?.('[data-action]')?.dataset?.action || '';
  const attrs = {};
  if (el.attributes) {
    for (const attr of el.attributes) {
      if (attr.name?.startsWith('data-') && attr.name !== 'action') attrs[attr.name] = attr.value;
    }
  }
  return (id || action || Object.keys(attrs).length) ? { id, action, attrs } : null;
}

function resolveFocusTarget(desc) {
  if (!desc) return null;
  if (desc.id) {
    const byId = document.getElementById?.(desc.id);
    if (byId) return byId;
  }
  if (desc.action) {
    const escaped = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(desc.action) : String(desc.action).replace(/"/g, '\\"');
    const sel = `[data-action="${escaped}"]`;
    if (typeof document.querySelectorAll !== 'function') return document.querySelector?.(sel) || null;
    const candidates = [...document.querySelectorAll(sel)];
    const attrs = Object.entries(desc.attrs || {});
    const matched = attrs.length ? candidates.find((el) => attrs.every(([k, v]) => el.getAttribute?.(k) === v)) : null;
    return matched || candidates[0] || null;
  }
  return null;
}

function focusFirstInAppModal() {
  const modal = typeof document.querySelectorAll === 'function'
    ? [...document.querySelectorAll('.modal[role="dialog"]')].pop()
    : document.querySelector?.('.modal[role="dialog"]');
  if (!modal) return;
  const pick = (sel) => (typeof modal.querySelectorAll === 'function' ? [...modal.querySelectorAll(sel)] : (modal.querySelector?.(sel) ? [modal.querySelector(sel)] : []));
  const fields = pick('input:not([type="hidden"]):not([disabled]), textarea:not([disabled]), select:not([disabled])');
  const controls = fields.length ? fields : pick('button:not([disabled]), [href], [tabindex]:not([tabindex="-1"])');
  const target = controls[0] || modal;
  if (typeof target.focus === 'function') target.focus();
}

function render() {
  const root = document.getElementById('app-root');
  if (!root) return;
  if (!state.dashboard) {
    if (state.loadError) {
      root.innerHTML = `<div class="boot-loader"><div class="panel" style="max-width:460px;width:100%;"><div class="panel-body" style="text-align:center;display:flex;flex-direction:column;gap:10px;"><strong>Не удалось загрузить DF Control Center</strong><div class="section-sub">${esc(state.loadError)}</div><div><button type="button" class="btn btn-primary" data-action="retry-dashboard">↻ Повторить</button></div></div></div></div>`;
      return;
    }
    root.innerHTML = `<div class="boot-loader"><div class="boot-spinner"></div><div>Подключение к DF Control Center...</div></div>`;
    return;
  }
  const nextModalId = openAppModalKey(state);
  const prevModalId = activeAppModalId;
  if (nextModalId && !prevModalId) {
    const opener = describeFocusTarget(document.activeElement);
    if (opener) appModalReturnFocus = opener;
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
  const prevDlgScrollEl = document.getElementById('aidlg-messages');
  const prevDlgScroll = prevDlgScrollEl ? prevDlgScrollEl.scrollTop : 0;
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
  const bodyHtml = state.operatorMode ? renderOperatorWorkbench(d, state) : (state.specStudioMode ? renderSpecStudioView(d, state) : (state.createProjectMode ? renderCreateProjectView(d, state) : (viewPlugin ? viewPlugin.render(state) : '<div class="section-sub">Раздел не зарегистрирован.</div>')));
  const themeLabels = {
    auto: `${dfIcon('contrast', { size: 13 })} Auto`,
    light: `${dfIcon('sun', { size: 13 })} Светлая`,
    dark: `${dfIcon('moon', { size: 13 })} Тёмная`,
  };
  const activeAnalyticsProj = getSelectedAnalyticsProject(state);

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

  const isCalmMin = state.viewMode === 'minimal' && !state.operatorMode;
  root.innerHTML = `
    <div class="cc-shell">
      <div class="cc-top-chrome">
      <header class="cc-primary-header${isCalmMin ? ' is-minimal' : ''}">
        <div class="cc-header-left">
          <div class="cc-brand">
            <div class="cc-logo">DF</div>
            <div><div class="cc-brand-title">DF Control Center</div><div class="cc-brand-ver">v${esc(d.version || '1.0.0-v3.27')}</div></div>
          </div>
          ${isCalmMin ? '' : `<nav class="cc-top-nav" aria-label="Главное горизонтальное меню">
            ${groups.map((g) => { const badge = groupBadge(g.id); const isAct = g.id === activeGroupId && !state.operatorMode && !state.createProjectMode && !state.specStudioMode; return `<button class="cc-top-tab ${isAct ? 'active' : ''}" data-action="switch-group" data-group="${esc(g.id)}"><span>${esc(g.icon || '•')}</span><span>${esc(g.title)}</span>${badge ? `<span class="cc-top-badge">${esc(badge)}</span>` : ''}</button>`; }).join('')}
            <button type="button" class="cc-top-tab ${state.operatorMode && state.operatorScreen === 'skills-rules' ? 'active' : ''}" data-action="open-skills-rules" title="Навыки и правила DF"><span>📜</span><span>SKILLS &amp; RULES</span></button>
          </nav>`}
        </div>
        <div class="cc-toolbar">
          ${renderModeHeaderControls(d, state)}
          ${isCalmMin ? '' : `<button type="button" class="btn btn-sm ${state.operatorMode ? 'btn-primary' : ''}" data-action="toggle-operator-mode" aria-pressed="${state.operatorMode ? 'true' : 'false'}" title="Переключить режим: Оператор (6 экранов) / Инженер">🧭 ${state.operatorMode ? 'Режим оператора' : 'Инженер'}</button>`}
          <button class="btn btn-sm" data-action="cycle-theme" aria-label="Переключить тему оформления" title="Переключить тему оформления">${themeLabels[state.themeMode] || themeLabels.auto}</button>
          <button class="btn btn-sm" data-action="open-cmdk" aria-label="Открыть командную палитру (Ctrl+K)" title="Поиск и команды (Ctrl+K)">⌘K</button>
          ${isCalmMin ? '' : `<label class="inline-actions section-sub" style="cursor:pointer;"><input type="checkbox" data-action="toggle-auto-refresh" ${state.autoRefresh ? 'checked' : ''} /><span>Авто</span></label>`}
          <button class="btn btn-sm" data-action="refresh-now">↻ Обновить</button>
          ${isCalmMin ? '' : `<button class="btn btn-sm ${mc.queuePaused ? 'btn-ok' : 'btn-warn'}" data-action="toggle-pause">${mc.queuePaused ? '▶ Снять паузу' : '⏸ Пауза'}</button>`}
          <button class="btn btn-sm btn-danger" data-action="emergency-stop">⏹ Стоп всё</button>
        </div>
      </header>
      ${renderGlobalLimitAlertRibbon(d, state)}
      ${renderGlobalSignalRibbon(d, state)}
      </div>

      ${state.viewMode === 'minimal' && !state.operatorMode ? renderMinimalWorkspace(d, state) : `<div class="cc-body-grid">
        <aside class="cc-sidebar" role="navigation" aria-label="Левое меню подразделов">
          <div class="cc-sidebar-section-head">
            <div class="cc-sidebar-section-title">${esc(activeGroupObj?.icon || '•')} ${esc(activeGroupObj?.title || activeGroupId)}</div>
            ${activeGroupObj?.description ? `<div class="cc-sidebar-section-desc">${esc(activeGroupObj.description)}</div>` : ''}
          </div>

          <button class="cmdk-trigger" data-action="open-cmdk"><span>🔎 Поиск...</span><span class="kbd">Ctrl+K</span></button>
          <div class="nav-group">
            <div class="nav-group-label">Подразделы (${groupModules.length})</div>
            ${groupModules.map((m) => `<button class="nav-item ${state.activeTab === m.id && !state.operatorMode && !state.createProjectMode && !state.specStudioMode ? 'active' : ''}" data-action="switch-tab" data-tab="${esc(m.id)}"><span class="nav-item-left"><span class="nav-icon">${esc(m.icon || '•')}</span><span>${esc(m.title)}</span></span>${m.badge ? `<span class="nav-badge">${esc(m.badge)}</span>` : ''}</button>`).join('')}
            <button type="button" class="nav-item ${state.createProjectMode && !state.operatorMode ? 'active' : ''}" data-action="open-create-project"><span class="nav-item-left"><span class="nav-icon">${dfIcon('plus')}</span><span>Создать проект</span></span></button>
            <button type="button" class="nav-item ${state.specStudioMode && !state.operatorMode ? 'active' : ''}" data-action="open-spec-studio"><span class="nav-item-left"><span class="nav-icon">${dfIcon('file-code')}</span><span>Spec Studio (ТЗ)</span></span></button>
            <button type="button" class="nav-item ${state.operatorMode && state.operatorScreen === 'skills-rules' ? 'active' : ''}" data-action="open-skills-rules"><span class="nav-item-left"><span class="nav-icon">📜</span><span>SKILLS and RULES</span></span></button>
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
                <span>${state.specStudioMode && !state.operatorMode ? `${dfIcon('file-code')} Spec Studio (ТЗ)` : (state.createProjectMode && !state.operatorMode ? `${dfIcon('plus')} Создать проект` : `${esc(activeMod?.icon || '•')} ${esc(activeMod?.title || d.product)}`)}</span>
                ${mc.queuePaused ? '<span class="pill pill-warn">ПАУЗА ОЧЕРЕДИ</span>' : '<span class="pill pill-ok">ОНЛАЙН</span>'}
              </div>
              <div class="cc-view-desc">${esc(state.specStudioMode && !state.operatorMode ? 'Бриф, 6 усилений (ВКЛ/ВЫКЛ), карантин TAMAS, Spec Linter v2, Baseline и CR' : (state.createProjectMode && !state.operatorMode ? 'Новый проект, GitHub-репозиторий, стек, Design Studio и план/бюджет' : (activeMod?.description || '')))}</div>
            </div>
          </div>

          <nav class="cc-compact-nav" aria-label="Подразделы">
            ${groupModules.map((m) => `<button class="btn btn-sm ${state.activeTab === m.id && !state.operatorMode && !state.createProjectMode && !state.specStudioMode ? 'btn-primary' : ''}" data-action="switch-tab" data-tab="${esc(m.id)}">${esc(m.shortTitle || m.title)} ${m.badge ? `(${esc(m.badge)})` : ''}</button>`).join('')}
            <button type="button" class="btn btn-sm ${state.createProjectMode && !state.operatorMode ? 'btn-primary' : ''}" data-action="open-create-project">+ Создать проект</button>
            <button type="button" class="btn btn-sm ${state.specStudioMode && !state.operatorMode ? 'btn-primary' : ''}" data-action="open-spec-studio">Spec Studio</button>
          </nav>

          <main class="cc-content" role="main">${bodyHtml}</main>
        </div>
      </div>`}
    </div>
    ${renderTicketDrawer(state)}
    ${renderGlobalSignalsDrawer(d, state)}
    ${renderAppModals(state)}
    <div id="toast-stack" class="toast-stack" role="status" aria-live="polite" aria-atomic="false"></div>
  `;

  const syncTopH = () => { const h = root.querySelector?.('.cc-top-chrome')?.offsetHeight; if (h) document.documentElement?.style?.setProperty?.('--cc-top-chrome-h', `${h}px`); };
  syncTopH();
  if (!window.__dfChromeResizeBound) { window.__dfChromeResizeBound = true; const cb = () => { const h = document.querySelector?.('.cc-top-chrome')?.offsetHeight; if (h) document.documentElement?.style?.setProperty?.('--cc-top-chrome-h', `${h}px`); }; window.addEventListener?.('resize', cb, { passive: true }); if (typeof ResizeObserver === 'function' && root.querySelector?.('.cc-top-chrome')) { new ResizeObserver(cb).observe(root.querySelector('.cc-top-chrome')); } }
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
  const nextDlgEl = document.getElementById('aidlg-messages');
  if (nextDlgEl) {
    if (state.aiDialog?.scrollToBottom) { nextDlgEl.scrollTop = nextDlgEl.scrollHeight; state.aiDialog.scrollToBottom = false; }
    else if (prevDlgScroll > 0) nextDlgEl.scrollTop = prevDlgScroll;
  }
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
  if (nextModalId) {
    if (nextModalId !== prevModalId) focusFirstInAppModal();
    activeAppModalId = nextModalId;
  } else if (prevModalId) {
    activeAppModalId = '';
    const target = resolveFocusTarget(appModalReturnFocus);
    appModalReturnFocus = null;
    if (typeof target?.focus === 'function') target.focus();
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
  if (badge) badge.hidden = !isFree;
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
const lastNotesSave = { taskId: '', notes: '', atMs: 0 };

function hasOpenModal() {
  return Boolean(
    state.cmdPaletteOpen || state.pricingModal || state.addProviderModal || state.createAiTicketModal
    || state.newV2TaskModal || state.addExtensionModal || state.todoImportModal || state.projectPlanModal
    || state.artifactModal || state.confirmModal || state.dsAdvisorModalOpen || state.dsQuickModalOpen || state.workspaceModalOpen || state.backupFolderModalOpen
    || state.quotaModalProviderId || shouldShowSharedKbGate(state),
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
  if (mySeq !== todoCallSeq) {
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
  if (ev.key === 'Tab' && (state.cmdPaletteOpen || hasOpenModal())) {
    const dialog = document.querySelector(state.cmdPaletteOpen ? '.cmdk-box' : '.modal[role="dialog"]');
    if (dialog) {
      const f = [...dialog.querySelectorAll('input:not([disabled]), textarea:not([disabled]), select:not([disabled]), button:not([disabled]), [href], [tabindex]:not([tabindex="-1"])')];
      if (f.length > 0) {
        const first = f[0], last = f[f.length - 1];
        if (ev.shiftKey && document.activeElement === first) { ev.preventDefault(); last.focus(); }
        else if (!ev.shiftKey && document.activeElement === last) { ev.preventDefault(); first.focus(); }
      }
    }
  }
  const isKeyK = ev.code === 'KeyK' || ev.key.toLowerCase() === 'k';
  const isKeyJ = ev.code === 'KeyJ' || ev.key.toLowerCase() === 'j';
  const isKeyQ = ev.code === 'KeyQ' || ev.key.toLowerCase() === 'q';
  const isKeyZ = ev.code === 'KeyZ' || ev.key.toLowerCase() === 'z';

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

  if ((ev.ctrlKey || ev.metaKey) && isKeyK) {
    ev.preventDefault();
    if (state.cmdPaletteOpen) {
      closeCmdPalette({ restoreFocus: true });
      render();
    } else {
      openCmdPalette();
    }
  } else if (ev.altKey && ev.key.toLowerCase() === 'm') {
    ev.preventDefault();
    state.viewMode = state.viewMode === 'minimal' ? 'advanced' : 'minimal';
    state.operatorMode = false;
    try { window.localStorage?.setItem('df-cc-view-mode', state.viewMode); } catch {}
    render();
  } else if (ev.key === 'Enter' && ev.target?.id === 'aidlg-input' && !ev.shiftKey) {
    ev.preventDefault();
    document.querySelector('[data-action="aidlg-send"]')?.click();
  } else if ((ev.ctrlKey || ev.metaKey) && isKeyJ) {
    ev.preventDefault();
    setActiveTab('mission-control');
    render();
    const el = document.getElementById('t282-exception-cockpit');
    if (el?.scrollIntoView) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    addToast('Переход к ближайшему блокеру (Exception Queue)', 'ok');
    } else if (!isUserEditingInput() && !hasOpenModal() && (state.activeTab === 'todo-planner' || (state.viewMode === 'minimal' && state.minimalTab === 'todo')) && isKeyQ && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
      ev.preventDefault();
      document.getElementById('todo-capture-input')?.focus();
    } else if (!isUserEditingInput() && !hasOpenModal() && (state.activeTab === 'todo-planner' || (state.viewMode === 'minimal' && state.minimalTab === 'todo')) && (ev.ctrlKey || ev.metaKey) && !ev.shiftKey && !ev.altKey && isKeyZ) {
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
        if (!hasOpenModal()) {
          ae.blur();
          return;
        }
      }
      if (state.cmdPaletteOpen) {
        closeCmdPalette({ restoreFocus: true });
        return render();
      }
      if (state.confirmModal) { state.confirmModal = null; return render(); }
      if (state.artifactModal) { state.artifactModal = null; return render(); }
      if (state.quotaModalProviderId) { state.quotaModalProviderId = ''; return render(); }
      if (state.dsQuickModalOpen) { state.dsQuickModalOpen = false; return render(); }
      if (state.workspaceModalOpen) { state.workspaceModalOpen = false; return render(); }
      if (state.backupFolderModalOpen) { state.backupFolderModalOpen = false; return render(); }
      if (state.todoImportModal) { state.todoImportModal = false; return render(); }
      if (state.projectPlanModal) { state.projectPlanModal = null; return render(); }
      if (state.addExtensionModal) { state.addExtensionModal = false; return render(); }
      if (state.newV2TaskModal) { state.newV2TaskModal = false; return render(); }
      if (state.createAiTicketModal) { state.createAiTicketModal = false; return render(); }
      if (state.addProviderModal) { state.addProviderModal = false; return render(); }
      if (state.pricingModal) { state.pricingModal = null; return render(); }
      if (state.dsAdvisorModalOpen) { state.dsAdvisorModalOpen = false; return render(); }
      if (shouldShowSharedKbGate(state)) { state.sharedKbModalOpen = false; state.sharedKbDismissed = true; return render(); }
      if (state.signalsDrawerOpen) { state.signalsDrawerOpen = false; return render(); }
      if (state.selectedTicketId) { state.selectedTicketId = null; return render(); }
      if (state.activeTab === 'todo-planner' && state.todo.selectedTaskId) {
        state.todo.selectedTaskId = null;
        return render();
      }
    }
});

registerAppClickHandler({
  crossIdeSession,
  transport,
  applyThemeMode,
  state,
  addToast,
  getViewerPort,
  setActiveTab,
  setActiveGroup,
  ensureAnalyticsHydrated,
  refreshDashboard,
  render,
  syncCardFreeModelHighlight,
  readProviderForm,
  openCmdPalette,
  todoSubmitBusy,
  lastNotesSave,
  callTodo,
  stopPomodoroInterval,
  startPomodoroInterval,
  addLocalIsoOffsetDays,
  closeCmdPalette,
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
          lastNotesSave.taskId = tid; lastNotesSave.notes = val; lastNotesSave.atMs = Date.now();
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
  else if (id === 'v2-task-search') { renderWithCaretPreserved(() => { state.v2TaskSearch = ev.target.value; }, id); }
  else if (id === 'sr-search') { renderWithCaretPreserved(() => { state.srSearch = ev.target.value; }, id); }
  else if (id === 'sr-editor') {
    state.srMessage = ''; state.srDrafts.set(ev.target.dataset.entry, ev.target.value);
    const status = document.getElementById('sr-status'); if (status) status.textContent = 'Есть несохранённые изменения';
  } else if (id === 'operator-task-draft') {
    state.operatorDraft = ev.target.value;
    const packet = document.getElementById('sr-package'); if (packet) packet.value = [state.operatorDraft, ...taskContext(state).map(i => i.text)].filter(Boolean).join('\n\n');
    try { window.localStorage?.setItem('df-cc-operator-draft', state.operatorDraft); } catch {}
  } else if (id === 'cmdk-search-input') {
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
  else if (id === 'kb-query-input') state.kbQuery = ev.target.value;
  else if (id === 'kb-promote-id') state.kbPromoteId = ev.target.value;
  else if (id === 'shared-kb-path-input') state.sharedKbPathDraft = ev.target.value;
  else if (id === 'ws-folder-input') state.wsPathDraft = ev.target.value;
  else if (id === 'ws-parent-input') state.wsParentDraft = ev.target.value;
  else if (id === 'ws-new-name-input') state.wsNewNameDraft = ev.target.value;
  else if (id === 'aidlg-input') state.aiDialog.draft = ev.target.value;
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
    const todoOpen = state.activeTab === 'todo-planner' || (state.viewMode === 'minimal' && state.minimalTab === 'todo');
    if (!todoOpen || isUserEditingInput() || hasOpenModal()) return;
    if (todoFocusRefreshTimer) clearTimeout(todoFocusRefreshTimer);
    todoFocusRefreshTimer = setTimeout(() => {
      todoFocusRefreshTimer = null;
      if ((state.activeTab === 'todo-planner' || (state.viewMode === 'minimal' && state.minimalTab === 'todo')) && !isUserEditingInput() && !hasOpenModal()) {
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
