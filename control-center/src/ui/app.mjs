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
import { handleAuditKeyboardTriage } from './views/audit-analytics-actions.mjs';
import './views/design-system-view.mjs';
import { renderGlobalSignalRibbon, renderGlobalSignalsDrawer } from './views/operations-views.mjs';
import { shouldShowSharedKbGate } from './views/shared-kb-gate.mjs';
import { taskContext } from './views/skills-rules.mjs';
import { OPERATOR_SCREENS, renderOperatorWorkbench } from './views/operator-desk-view.mjs';
import { renderGlobalLimitAlertRibbon } from './views/fleet-limit-alerts.mjs';
import { renderCreateProjectView, renderMinimalWorkspace, renderModeHeaderControls, renderSpecStudioView } from './views/minimal-mode-view.mjs';
import './views/ai-dialog-view.mjs';
import { getView } from './views/registry.mjs';
import { DEFAULT_LIST_ICON, formatPomodoroClock, renderNlpPreviewHtml } from './views/todo-view.mjs';
import { createCrossIdeHandoffSession } from '../core/cross-ide-handoff.mjs';
import {
  addLocalIsoOffsetDays,
  applyDesignSystemAttrs,
  applyThemeMode,
  bindAppChangeListeners,
  bindAppDragListeners,
  bindAppInputListeners,
  closeTransientAppModals,
  describeFocusTarget,
  focusFirstInAppModal,
  getViewerPort as resolveViewerPort,
  hasOpenModal as hasAnyOpenModal,
  isUserEditingInput,
  mountTrustedHtml,
  normalizeMinimalTab,
  openAppModalKey,
  pushToast,
  readInitialRouteFromLocation,
  readSavedOperatorDraft,
  readSavedTheme,
  readSavedViewMode,
  renderBootError,
  renderBootLoading,
  renderToasts,
  resolveFocusTarget,
  syncTabToLocationHash,
} from './app-helpers.mjs';

const crossIdeSession = createCrossIdeHandoffSession();

const transport = createAntigravityTransport();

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
    newListIcon: DEFAULT_LIST_ICON,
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
  return pushToast(state, message, kind);
}

function hasOpenModal() {
  return Boolean(state.backupFolderModalOpen || hasAnyOpenModal(state));
}

let refreshInFlight = null;
let refreshSeq = 0;
let lastDashboardRefreshAt = 0;
let idleRefreshTicks = 0;
let dashboardFocusRefreshTimer = null;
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
  return resolveViewerPort(state);
}

function setActiveTab(tabId, { syncUrl = true } = {}) {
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
  if (syncUrl) syncTabToLocationHash(mod.id);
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
    syncTabToLocationHash(target.id);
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

async function refreshDashboard(skipPrFetch = true, { background = false, forceFresh = false } = {}) {
  if (background && refreshInFlight) {
    return refreshInFlight;
  }
  idleRefreshTicks = 0;
  const seq = ++refreshSeq;
  const run = (async () => {
    try {
      const data = await transport.callTool('app_get_dashboard', {
        skipPrFetch,
        ...(background && !forceFresh ? { useCache: true } : {}),
      });
      if (data && seq === refreshSeq) {
        state.dashboard = data;
        state.loadError = '';
        lastDashboardRefreshAt = Date.now();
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
        if (background && (isUserEditingInput() || hasOpenModal())) {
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

function render() {
  const root = document.getElementById('app-root');
  if (!root) return;
  if (!state.dashboard) {
    if (state.loadError) {
      mountTrustedHtml(root, renderBootError(state.loadError));
      return;
    }
    mountTrustedHtml(root, renderBootLoading());
    return;
  }
  const nextModalId = openAppModalKey(state);
  const prevModalId = activeAppModalId;
  const prevActiveEl = typeof document !== 'undefined' ? document.activeElement : null;
  const prevFocusInRoot = Boolean(prevActiveEl && prevActiveEl !== document.body && root.contains?.(prevActiveEl));
  const prevFocusDesc = prevFocusInRoot ? describeFocusTarget(prevActiveEl) : null;
  if (nextModalId && !prevModalId) {
    const opener = describeFocusTarget(prevActiveEl);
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
  normalizeMinimalTab(state);
  applyDesignSystemAttrs(state, d);
  const mc = d.summaries['mission-control'] || {};
  const pa = d.summaries['project-analytics'] || {};
  const te = d.summaries['template-evolution'] || {};
  const modules = d.modules || [];
  const GROUP_ICONS = {
    projects: 'bar-chart',
    fleet: 'bot',
    delivery: 'git-pull-request',
    engineering: 'sliders',
    system: 'sparkles',
  };
  const groups = d.groups?.length ? d.groups : [
    { id: 'projects', title: 'Проекты и Сроки', shortTitle: 'Проекты', icon: 'bar-chart' },
    { id: 'fleet', title: 'ИИ-Флот и Квоты', shortTitle: 'ИИ-Флот', icon: 'bot' },
    { id: 'delivery', title: 'Конвейер и PR', shortTitle: 'Конвейер', icon: 'git-pull-request' },
    { id: 'engineering', title: 'Инженерия V2', shortTitle: 'Инженерия', icon: 'sliders' },
    { id: 'system', title: 'Эталон и Расширения', shortTitle: 'Эталон', icon: 'sparkles' },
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
  const isLimitedDesktop = d.hostMode === 'desktop' && d.hostCapabilities?.fullControlCenter !== true;
  const desktopAllowedTools = isLimitedDesktop && Array.isArray(d.hostCapabilities?.allowedTools)
    ? new Set(d.hostCapabilities.allowedTools)
    : null;
  const canCreateProject = !isLimitedDesktop || (d.hostCapabilities?.hasWorkspacePicker === true && (!desktopAllowedTools || (desktopAllowedTools.has('app_workspace_action') && desktopAllowedTools.has('app_factory_action'))));
  const canOpenSpecStudio = !isLimitedDesktop || (desktopAllowedTools ? desktopAllowedTools.has('app_engineering_check') : false);
  const canOpenSkillsRules = !isLimitedDesktop || (desktopAllowedTools ? desktopAllowedTools.has('app_ticket_action') : false);
  const cmdkHint = (typeof navigator !== 'undefined' && /mac|iphone|ipad|ipod/i.test(String(navigator.platform || navigator.userAgent || ''))) ? '⌘K' : 'Ctrl+K';
  const genTimeMs = Date.parse(String(d.generatedAtUtc || ''));
  const updatedTimeLabel = Number.isFinite(genTimeMs) ? new Date(genTimeMs).toLocaleTimeString('ru-RU') : '—';
  const hasOverlayOpen = Boolean(state.cmdPaletteOpen || hasOpenModal());
  if (state.cmdPaletteOpen && Number(state.cmdSelectedIdx || 0) < 0) state.cmdSelectedIdx = 0;

  mountTrustedHtml(root, `
    <div class="cc-shell">
      <div class="cc-top-chrome">
      <header class="cc-primary-header${isCalmMin ? ' is-minimal' : ''}">
        <div class="cc-header-left">
          <div class="cc-brand">
            <div class="cc-logo">DF</div>
            <div><div class="cc-brand-title">DF Control Center</div><div class="cc-brand-ver">v${esc(d.version || '1.0.0-v3.27')}</div></div>
          </div>
          ${isCalmMin ? '' : `<nav class="cc-top-nav" aria-label="Главное горизонтальное меню">
            ${groups.map((g) => { const badge = groupBadge(g.id); const isAct = g.id === activeGroupId && !state.operatorMode && !state.createProjectMode && !state.specStudioMode; return `<button class="cc-top-tab ${isAct ? 'active' : ''}" data-action="switch-group" data-group="${esc(g.id)}">${dfIcon(GROUP_ICONS[g.id] || 'info', { size: 13 })}<span>${esc(g.title)}</span>${badge ? `<span class="cc-top-badge">${esc(badge)}</span>` : ''}</button>`; }).join('')}
            ${canOpenSkillsRules ? `<button type="button" class="cc-top-tab ${state.operatorMode && state.operatorScreen === 'skills-rules' ? 'active' : ''}" data-action="open-skills-rules" title="Навыки и правила DF">${dfIcon('file-code', { size: 13 })}<span>SKILLS &amp; RULES</span></button>` : ''}
          </nav>`}
        </div>
        <div class="cc-toolbar">
          ${renderModeHeaderControls(d, state)}
          ${isCalmMin ? '' : `<button type="button" class="btn btn-sm ${state.operatorMode ? 'btn-primary' : ''}" data-action="toggle-operator-mode" aria-pressed="${state.operatorMode ? 'true' : 'false'}" title="Переключить режим: Оператор (6 экранов) / Инженер">${dfIcon('sliders', { size: 13 })} ${state.operatorMode ? 'Режим оператора' : 'Инженер'}</button>`}
          <button class="btn btn-sm" data-action="cycle-theme" aria-label="Переключить тему оформления" title="Переключить тему оформления">${themeLabels[state.themeMode] || themeLabels.auto}</button>
          <button class="btn btn-sm" data-action="open-cmdk" aria-label="Открыть командную палитру (${esc(cmdkHint)})" title="Поиск и команды (${esc(cmdkHint)})">${esc(cmdkHint)}</button>
          ${isCalmMin ? '' : `<label class="inline-actions section-sub df-cursor-pointer"><input type="checkbox" data-action="toggle-auto-refresh" ${state.autoRefresh ? 'checked' : ''} /><span>Авто</span></label>`}
          <button class="btn btn-sm" data-action="refresh-now">${dfIcon('refresh', { size: 12 })} Обновить</button>
          ${isCalmMin || isLimitedDesktop ? '' : `<button class="btn btn-sm ${mc.queuePaused ? 'btn-ok' : 'btn-warn'}" data-action="toggle-pause">${dfIcon(mc.queuePaused ? 'play' : 'pause', { size: 12 })} ${mc.queuePaused ? 'Снять паузу' : 'Пауза'}</button>`}
          ${isLimitedDesktop ? '' : `<button class="btn btn-sm btn-danger" data-action="emergency-stop">${dfIcon('stop', { size: 12 })} Стоп всё</button>`}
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

          <button class="cmdk-trigger" data-action="open-cmdk"><span class="df-inline-ico">${dfIcon('search', { size: 13 })} Поиск...</span><span class="kbd">${esc(cmdkHint)}</span></button>
          <div class="nav-group">
            <div class="nav-group-label">Подразделы (${groupModules.length})</div>
            ${groupModules.map((m) => { const isNavActive = state.activeTab === m.id && !state.operatorMode && !state.createProjectMode && !state.specStudioMode; return `<button class="nav-item ${isNavActive ? 'active' : ''}" ${isNavActive ? 'aria-current="page"' : ''} data-action="switch-tab" data-tab="${esc(m.id)}"><span class="nav-item-left"><span class="nav-icon">${esc(m.icon || '•')}</span><span>${esc(m.title)}</span></span>${m.badge ? `<span class="nav-badge">${esc(m.badge)}</span>` : ''}</button>`; }).join('')}
            ${canCreateProject ? `<button type="button" class="nav-item ${state.createProjectMode && !state.operatorMode ? 'active' : ''}" data-action="open-create-project"><span class="nav-item-left"><span class="nav-icon">${dfIcon('plus')}</span><span>Создать проект</span></span></button>` : ''}
            ${canOpenSpecStudio ? `<button type="button" class="nav-item ${state.specStudioMode && !state.operatorMode ? 'active' : ''}" data-action="open-spec-studio"><span class="nav-item-left"><span class="nav-icon">${dfIcon('file-code')}</span><span>Spec Studio (ТЗ)</span></span></button>` : ''}
            ${canOpenSkillsRules ? `<button type="button" class="nav-item ${state.operatorMode && state.operatorScreen === 'skills-rules' ? 'active' : ''}" data-action="open-skills-rules"><span class="nav-item-left"><span class="nav-icon">${dfIcon('file-code', { size: 13 })}</span><span>SKILLS and RULES</span></span></button>` : ''}
          </div>

          <div class="sidebar-foot">
            <div>Очередь ИИ: <strong>${mc.queuePaused ? 'НА ПАУЗЕ' : 'АКТИВНА'}</strong></div>
            <div>Аналитика: <strong>${pa.running ? `LIVE :${esc(pa.port || 8765)}` : (pa.configured ? 'Готова' : 'Не задана')}</strong></div>
            <div>Обновлено: ${esc(updatedTimeLabel)}</div>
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
            ${canCreateProject ? `<button type="button" class="btn btn-sm ${state.createProjectMode && !state.operatorMode ? 'btn-primary' : ''}" data-action="open-create-project">+ Создать проект</button>` : ''}
            ${canOpenSpecStudio ? `<button type="button" class="btn btn-sm ${state.specStudioMode && !state.operatorMode ? 'btn-primary' : ''}" data-action="open-spec-studio">Spec Studio</button>` : ''}
          </nav>

          <main class="cc-content" role="main">${bodyHtml}</main>
        </div>
      </div>`}
    </div>
    ${renderTicketDrawer(state)}
    ${renderGlobalSignalsDrawer(d, state)}
    ${renderAppModals(state)}
  `);

  const bgShell = root.querySelector?.('.cc-shell');
  if (bgShell) {
    if (hasOverlayOpen) bgShell.setAttribute?.('inert', '');
    else bgShell.removeAttribute?.('inert');
  }
  const bgDrawers = root.querySelectorAll?.('.backdrop[data-action="close-drawer-backdrop"], .backdrop[data-action="close-signals-drawer"]') || [];
  for (const drawerBackdrop of bgDrawers) {
    if (hasOverlayOpen) drawerBackdrop.setAttribute?.('inert', '');
    else drawerBackdrop.removeAttribute?.('inert');
  }
  const syncTopH = () => { const h = document.querySelector?.('.cc-top-chrome')?.offsetHeight; if (h) document.documentElement?.style?.setProperty?.('--cc-top-chrome-h', `${h}px`); };
  syncTopH();
  if (!window.__dfChromeResizeBound) { window.__dfChromeResizeBound = true; window.addEventListener?.('resize', syncTopH, { passive: true }); }
  const chromeEl = root.querySelector?.('.cc-top-chrome');
  if (typeof ResizeObserver === 'function' && chromeEl && window.__dfChromeResizeTarget !== chromeEl) {
    try { window.__dfChromeResizeObserver?.disconnect?.(); } catch {}
    window.__dfChromeResizeObserver = new ResizeObserver(syncTopH);
    window.__dfChromeResizeObserver.observe(chromeEl);
    window.__dfChromeResizeTarget = chromeEl;
  }
  renderToasts(state);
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
    const targetEl = resolveFocusTarget(lastCmdkFocusDesc);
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
  } else if (!state.cmdPaletteOpen && prevFocusDesc) {
    const curActive = typeof document !== 'undefined' ? document.activeElement : null;
    const lostFocus = !curActive || curActive === document.body || !root.contains?.(curActive);
    if (lostFocus) {
      const target = resolveFocusTarget(prevFocusDesc);
      if (typeof target?.focus === 'function') {
        try { target.focus({ preventScroll: true }); } catch { target.focus(); }
        if (prevFocusDesc.selectionStart !== null && typeof target.setSelectionRange === 'function') {
          try { target.setSelectionRange(prevFocusDesc.selectionStart, prevFocusDesc.selectionEnd ?? prevFocusDesc.selectionStart); } catch {}
        }
      }
    }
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

let todoCallSeq = 0;
let todoPomoInterval = null;
let todoFocusRefreshTimer = null;
const todoSubmitBusy = { capture: false, step: false, list: false, notes: false };
const lastNotesSave = { taskId: '', notes: '', atMs: 0 };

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
    const doneLabel = isBreak ? `Пауза завершена (${mins} мин)` : `Фокус-сессия завершена (+${mins} мин)`;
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

function closeCmdPalette({ restoreFocus = true } = {}) {
  if (state.cmdPaletteOpen) {
    restoreFocusAfterCmdk = Boolean(restoreFocus);
  }
  state.cmdPaletteOpen = false;
}

document.addEventListener('keydown', (ev) => {
  const key = String(ev.key || '').toLowerCase();
  const isKeyK = ev.code === 'KeyK' || key === 'k';
  const isKeyJ = ev.code === 'KeyJ' || key === 'j';
  const isKeyQ = ev.code === 'KeyQ' || key === 'q';
  const isKeyZ = ev.code === 'KeyZ' || key === 'z';

  if (ev.target?.getAttribute?.('role') === 'tab' && ['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(ev.key)) {
    if (ev.target?.dataset?.action === 'set-operator-screen' && (ev.key === 'ArrowLeft' || ev.key === 'ArrowRight')) {
      ev.preventDefault();
      const ids = OPERATOR_SCREENS.map((s) => s.id);
      const curIdx = Math.max(0, ids.indexOf(state.operatorScreen));
      const nextIdx = ev.key === 'ArrowRight' ? (curIdx + 1) % ids.length : (curIdx - 1 + ids.length) % ids.length;
      state.operatorScreen = ids[nextIdx];
      render();
      document.getElementById(`op-tab-${ids[nextIdx]}`)?.focus?.();
      return;
    }
    const tablist = ev.target.closest?.('[role="tablist"]');
    if (tablist) {
      const tabs = [...tablist.querySelectorAll('[role="tab"]:not([disabled])')];
      const curIdx = tabs.indexOf(ev.target);
      if (curIdx >= 0 && tabs.length > 1) {
        ev.preventDefault();
        let nextIdx = curIdx;
        if (ev.key === 'ArrowRight') nextIdx = (curIdx + 1) % tabs.length;
        else if (ev.key === 'ArrowLeft') nextIdx = (curIdx - 1 + tabs.length) % tabs.length;
        else if (ev.key === 'Home') nextIdx = 0;
        else if (ev.key === 'End') nextIdx = tabs.length - 1;
        tabs.forEach((tb, idx) => tb.setAttribute?.('tabindex', idx === nextIdx ? '0' : '-1'));
        const nextTab = tabs[nextIdx];
        const nextDesc = describeFocusTarget(nextTab);
        nextTab.click?.();
        const refreshed = resolveFocusTarget(nextDesc);
        (refreshed || nextTab)?.focus?.();
        return;
      }
    }
  }

  if ((ev.ctrlKey || ev.metaKey) && isKeyK) {
    ev.preventDefault();
    if (state.cmdPaletteOpen) {
      closeCmdPalette({ restoreFocus: true });
      render();
    } else {
      openCmdPalette();
    }
    return;
  }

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
        if (!dialog.contains?.(document.activeElement)) { ev.preventDefault(); (ev.shiftKey ? last : first).focus(); }
        else if (ev.shiftKey && document.activeElement === first) { ev.preventDefault(); last.focus(); }
        else if (!ev.shiftKey && document.activeElement === last) { ev.preventDefault(); first.focus(); }
      }
    }
  }
  if (ev.altKey && key === 'm') {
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
    } else if (!isUserEditingInput() && !hasOpenModal() && state.activeTab === 'improvement-journal' && (isKeyJ || isKeyK) && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
      handleAuditKeyboardTriage(ev, { state, render });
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
      callTodo('create_list', { name, icon: state.todo.newListIcon || DEFAULT_LIST_ICON, color: state.todo.newListColor || '#38bdf8' }, { renderAfter: false }).then(async (res) => {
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
          icon: state.todo.editListIcon || DEFAULT_LIST_ICON,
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
      if (state.createProjectMode) { state.createProjectMode = false; return render(); }
      if (state.specStudioMode) { state.specStudioMode = false; return render(); }
      if (state.operatorMode) { state.operatorMode = false; return render(); }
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

bindAppChangeListeners({
  state,
  transport,
  render,
  addToast,
  callTodo,
  syncCardFreeModelHighlight,
  lastNotesSave,
  todoSubmitBusy,
  ensureAnalyticsHydrated,
});

bindAppInputListeners({
  state,
  render,
  callTodo,
  renderNlpPreviewHtml,
  taskContext,
});

bindAppDragListeners({ state, callTodo, addToast });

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
  transport.onCoordinatorMessage?.((text) => {
    if (state.dashboard?.hostCapabilities?.fullControlCenter === true) {
      state.aiDialog = state.aiDialog || {};
      state.aiDialog.draft = text;
      state.selectedTicketId = null;
      state.operatorMode = false;
      state.createProjectMode = false;
      state.specStudioMode = false;
      if (state.viewMode === 'minimal') state.minimalTab = 'chat';
      else setActiveTab('ai-dialog');
      render();
      document.getElementById('aidlg-input')?.focus?.();
    } else {
      navigator.clipboard?.writeText?.(text).catch(() => {});
    }
  });
  await refreshDashboard(true);
  const initialRoute = readInitialRouteFromLocation(
    globalThis.location,
    (id) => (state.dashboard?.modules || []).some((m) => m.id === id) && Boolean(getView(id)),
  );
  let initialRouteChanged = false;
  if (initialRoute.mode === 'minimal' || initialRoute.mode === 'advanced') {
    if (state.viewMode !== initialRoute.mode) {
      state.viewMode = initialRoute.mode;
      initialRouteChanged = true;
    }
  } else if (initialRoute.tab && state.viewMode === 'minimal') {
    state.viewMode = 'advanced';
    initialRouteChanged = true;
  }
  if (initialRoute.tab) {
    setActiveTab(initialRoute.tab, { syncUrl: false });
    initialRouteChanged = true;
  }
  if (initialRouteChanged) render();
  ensureAnalyticsHydrated();
  maybeAutoCheckCliFreshness();
  maybeAutoScanFreeModels();
  state.refreshTimer = setInterval(() => {
    if (typeof document !== 'undefined' && document.hidden === true) return;
    const activeCount = state.dashboard?.summaries?.['mission-control']?.activeJobs?.length || 0;
    if (state.autoRefresh) {
      if (activeCount > 0) {
        refreshDashboard(true, { background: true });
      } else if (document.visibilityState === 'visible' && !isUserEditingInput() && !hasOpenModal()) {
        idleRefreshTicks += 1;
        if (idleRefreshTicks >= 6) {
          refreshDashboard(true, { background: true });
        }
      }
    }
    maybeAutoCheckCliFreshness();
    maybeAutoScanFreeModels();
  }, 5000);

  window.addEventListener('hashchange', () => {
    const nextRoute = readInitialRouteFromLocation(
      globalThis.location,
      (id) => (state.dashboard?.modules || []).some((m) => m.id === id) && Boolean(getView(id)),
    );
    let changed = false;
    if ((nextRoute.mode === 'minimal' || nextRoute.mode === 'advanced') && state.viewMode !== nextRoute.mode) {
      state.viewMode = nextRoute.mode;
      changed = true;
    } else if (nextRoute.tab && state.viewMode === 'minimal' && nextRoute.mode !== 'minimal') {
      state.viewMode = 'advanced';
      changed = true;
    }
    if (nextRoute.tab && nextRoute.tab !== state.activeTab) {
      setActiveTab(nextRoute.tab, { syncUrl: false });
      changed = true;
    }
    if (changed) render();
  });

  const refreshDashboardOnFocus = () => {
    if (!state.autoRefresh || isUserEditingInput() || hasOpenModal()) return;
    if (Date.now() - lastDashboardRefreshAt < 3000) return;
    if (dashboardFocusRefreshTimer) clearTimeout(dashboardFocusRefreshTimer);
    dashboardFocusRefreshTimer = setTimeout(() => {
      dashboardFocusRefreshTimer = null;
      if (state.autoRefresh && !isUserEditingInput() && !hasOpenModal()) {
        refreshDashboard(true, { background: true, forceFresh: true });
      }
    }, 350);
  };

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
  window.addEventListener('focus', () => {
    refreshDashboardOnFocus();
    refreshTodoIfVisible();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      if (Date.now() - lastDashboardRefreshAt >= 15_000) {
        refreshDashboardOnFocus();
      }
      refreshTodoIfVisible();
    }
  });
  document.addEventListener('focusout', () => {
    setTimeout(() => {
      if (state.pendingBackgroundRender && !isUserEditingInput() && !hasOpenModal()) {
        state.pendingBackgroundRender = false;
        render();
      }
    }, 0);
  });
}

boot().catch((err) => {
  const root = document.getElementById('app-root');
  if (root) mountTrustedHtml(root, renderBootError(err));
});
