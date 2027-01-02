import { esc } from './components.mjs';
import { dfIcon } from './df-icons.mjs';
import { shouldShowSharedKbGate } from './views/shared-kb-gate.mjs';
import { MINIMAL_TABS } from './views/minimal-mode-view.mjs';

export function readSavedTheme() { try { const v = window.localStorage?.getItem('df-cc-theme'); return v === 'light' || v === 'dark' ? v : 'auto'; } catch { return 'auto'; } }
export function readSavedViewMode() { try { return window.localStorage?.getItem('df-cc-view-mode') === 'minimal' ? 'minimal' : 'advanced'; } catch { return 'advanced'; } }
export function readSavedOperatorDraft() { try { return window.localStorage?.getItem('df-cc-operator-draft') || ''; } catch { return ''; } }

export function applyThemeMode(mode) {
  const clean = mode === 'light' || mode === 'dark' || mode === 'high-contrast' ? mode : 'auto';
  if (typeof document !== 'undefined' && document.documentElement) {
    if (clean === 'auto') document.documentElement.removeAttribute('data-theme');
    else document.documentElement.setAttribute('data-theme', clean === 'high-contrast' ? 'light' : clean);
  }
  try {
    window.localStorage?.setItem('df-cc-theme', clean === 'high-contrast' ? 'light' : clean);
  } catch {}
}

export function applyDesignSystemAttrs(state, dashboard) {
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

export function renderToasts(state) {
  const stack = typeof document !== 'undefined' ? document.getElementById('toast-stack') : null;
  if (!stack) return;
  const toasts = Array.isArray(state.toasts) ? state.toasts : [];
  if (typeof stack.appendChild !== 'function') {
    const nodes = toasts.map((t) => {
      const tid = String(t.id);
      const el = document.createElement('div');
      el.className = `toast ${t.kind === 'err' ? 'toast-err' : (t.kind === 'warn' ? 'toast-warn' : 'toast-ok')}`;
      if (el.dataset) el.dataset.toastId = tid;
      el.setAttribute?.('data-toast-id', tid);
      el.textContent = String(t.message ?? '');
      return el;
    });
    stack.replaceChildren?.(...nodes);
    return;
  }
  const activeIds = new Set(toasts.map((t) => String(t.id)));
  const existing = [...(stack.children || [])];
  for (const child of existing) {
    const cid = child?.dataset?.toastId || child?.getAttribute?.('data-toast-id') || '';
    if (!activeIds.has(String(cid))) {
      if (typeof child.remove === 'function') child.remove();
      else stack.removeChild?.(child);
    }
  }
  const presentIds = new Set(
    [...(stack.children || [])].map((c) => String(c?.dataset?.toastId || c?.getAttribute?.('data-toast-id') || '')),
  );
  for (const t of toasts) {
    const tid = String(t.id);
    if (presentIds.has(tid)) continue;
    const el = document.createElement('div');
    el.className = `toast ${t.kind === 'err' ? 'toast-err' : (t.kind === 'warn' ? 'toast-warn' : 'toast-ok')}`;
    if (el.dataset) el.dataset.toastId = tid;
    el.setAttribute?.('data-toast-id', tid);
    el.textContent = String(t.message ?? '');
    if (typeof stack.appendChild === 'function') stack.appendChild(el);
    presentIds.add(tid);
  }
}

export function pushToast(state, message, kind = 'ok') {
  const id = `${Date.now()}-${Math.random().toString(16).slice(2, 6)}`;
  (state.toasts = state.toasts || []).push({ id, message, kind });
  renderToasts(state);
  setTimeout(() => {
    state.toasts = state.toasts.filter((t) => t.id !== id);
    renderToasts(state);
  }, 4200);
  return id;
}

export function isUserEditingInput() {
  const active = typeof document !== 'undefined' ? document.activeElement : null;
  if (!active) return false;
  const tag = active.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
    const type = active.getAttribute('type') || '';
    if (type !== 'checkbox' && type !== 'radio') return true;
  }
  return false;
}

export function hasOpenFormModal(state) {
  return Boolean(
    state.pricingModal || state.addProviderModal || state.createAiTicketModal || state.newV2TaskModal
    || state.addExtensionModal || state.todoImportModal || state.projectPlanModal
    || state.artifactModal || state.confirmModal
    || state.dsAdvisorModalOpen || state.dsQuickModalOpen || state.workspaceModalOpen || state.quotaModalProviderId
    || state.backupFolderModalOpen || shouldShowSharedKbGate(state),
  );
}

export function hasOpenModal(state) {
  return Boolean(
    state.cmdPaletteOpen || state.pricingModal || state.addProviderModal || state.createAiTicketModal
    || state.newV2TaskModal || state.addExtensionModal || state.todoImportModal || state.projectPlanModal
    || state.artifactModal || state.confirmModal || state.dsAdvisorModalOpen || state.dsQuickModalOpen || state.workspaceModalOpen || state.backupFolderModalOpen
    || state.quotaModalProviderId || shouldShowSharedKbGate(state),
  );
}

export function closeTransientAppModals(state) {
  state.cmdPaletteOpen = false;
  state.pricingModal = null;
  state.addProviderModal = false;
  state.createAiTicketModal = false;
  state.newV2TaskModal = false;
  state.projectPlanModal = null;
  state.addExtensionModal = false;
  state.todoImportModal = false;
  state.artifactModal = null;
  state.confirmModal = null;
  state.dsAdvisorModalOpen = false;
  state.dsQuickModalOpen = false;
  state.workspaceModalOpen = false;
  state.quotaModalProviderId = '';
  state.backupFolderModalOpen = false;
  state.sharedKbModalOpen = false;
  state.signalsDrawerOpen = false;
  return true;
}

export const APP_MODAL_KEYS = ['pricingModal', 'addProviderModal', 'createAiTicketModal', 'newV2TaskModal', 'addExtensionModal', 'projectPlanModal', 'todoImportModal', 'artifactModal', 'confirmModal', 'dsAdvisorModalOpen', 'dsQuickModalOpen', 'sharedKbModalOpen', 'workspaceModalOpen', 'backupFolderModalOpen', 'quotaModalProviderId'];

export function openAppModalKey(s) {
  return APP_MODAL_KEYS.find((k) => Boolean(s[k])) || (shouldShowSharedKbGate(s) ? 'sharedKbGate' : '');
}

export function describeFocusTarget(el) {
  if (!el || (typeof document !== 'undefined' && el === document.body)) return null;
  const id = el.id || '';
  const tagName = String(el.tagName || '').toUpperCase();
  const action = el.dataset?.action || el.closest?.('[data-action]')?.dataset?.action || '';
  const name = el.getAttribute?.('name') || '';
  const ariaLabel = el.getAttribute?.('aria-label') || '';
  const attrs = {};
  if (el.attributes) {
    for (const attr of el.attributes) {
      if (attr.name?.startsWith('data-') && attr.name !== 'data-action') attrs[attr.name] = attr.value;
    }
  }
  let selectionStart = null;
  let selectionEnd = null;
  if (tagName === 'INPUT' || tagName === 'TEXTAREA') {
    try {
      if (typeof el.selectionStart === 'number') selectionStart = el.selectionStart;
      if (typeof el.selectionEnd === 'number') selectionEnd = el.selectionEnd;
    } catch { /* input type without selection */ }
  }
  return (id || action || name || ariaLabel || Object.keys(attrs).length)
    ? { id, tagName, action, name, ariaLabel, attrs, selectionStart, selectionEnd }
    : null;
}

export function resolveFocusTarget(desc) {
  if (!desc || typeof document === 'undefined') return null;
  if (desc.id) {
    const byId = document.getElementById?.(desc.id);
    if (byId) return byId;
  }
  const escapeCss = (val) => (typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(val) : String(val).replace(/["\\]/g, '\\$&'));
  if (desc.action) {
    const sel = `[data-action="${escapeCss(desc.action)}"]`;
    if (typeof document.querySelectorAll !== 'function') return document.querySelector?.(sel) || null;
    const candidates = [...document.querySelectorAll(sel)];
    const attrs = Object.entries(desc.attrs || {});
    const matched = attrs.length
      ? candidates.find((el) => (!desc.tagName || String(el.tagName || '').toUpperCase() === desc.tagName)
        && attrs.every(([k, v]) => el.getAttribute?.(k) === v))
      : null;
    if (matched) return matched;
    const tagMatch = desc.tagName
      ? candidates.find((el) => String(el.tagName || '').toUpperCase() === desc.tagName)
      : null;
    return tagMatch || candidates[0] || null;
  }
  if (desc.name && typeof document.querySelectorAll === 'function') {
    const candidates = [...document.querySelectorAll(`[name="${escapeCss(desc.name)}"]`)];
    const matched = candidates.find((el) => !desc.tagName || String(el.tagName || '').toUpperCase() === desc.tagName);
    if (matched) return matched;
  }
  if (desc.ariaLabel && typeof document.querySelectorAll === 'function') {
    const candidates = [...document.querySelectorAll(`[aria-label="${escapeCss(desc.ariaLabel)}"]`)];
    const matched = candidates.find((el) => !desc.tagName || String(el.tagName || '').toUpperCase() === desc.tagName);
    if (matched) return matched;
  }
  return null;
}

export function focusFirstInAppModal() {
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

const KNOWN_MINIMAL_TABS = Array.isArray(MINIMAL_TABS) && MINIMAL_TABS.length
  ? MINIMAL_TABS.map((t) => t.id)
  : ['fleet', 'chat', 'today', 'todo', 'projects', 'create-project', 'spec-studio', 'improvements', 'review'];

export function normalizeMinimalTab(state) {
  if (!state || typeof state !== 'object') return '';
  const d = state.dashboard || {};
  const isDesktop = d.hostMode === 'desktop' && d.hostCapabilities?.fullControlCenter !== true;
  const allowed = isDesktop
    ? new Set(Array.isArray(d.hostCapabilities?.supportedMinimalTabs) ? d.hostCapabilities.supportedMinimalTabs : ['today', 'projects'])
    : null;
  const visible = allowed ? KNOWN_MINIMAL_TABS.filter((id) => allowed.has(id)) : KNOWN_MINIMAL_TABS;
  const fallback = visible[0] || 'today';
  if (!visible.includes(state.minimalTab)) state.minimalTab = fallback;
  return state.minimalTab;
}

export function renderBootError(message) {
  const detail = message && typeof message === 'object' ? (message.message || String(message)) : String(message || 'Неизвестная ошибка');
  return `<div class="boot-loader"><div class="panel df-boot-card"><div class="panel-body df-boot-body"><h1 class="df-boot-title">Не удалось загрузить DF Control Center</h1><div class="section-sub">${esc(detail)}</div><div><button type="button" class="btn btn-primary" data-action="retry-dashboard">${dfIcon('refresh', { size: 12 })} Повторить</button></div></div></div></div>`;
}

export function renderBootLoading() {
  return `<div class="boot-loader"><div class="boot-spinner"></div><h1 class="df-boot-title">Подключение к DF Control Center...</h1></div>`;
}

export function getViewerPort(state) {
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

export function addLocalIsoOffsetDays(offsetDays) {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function bindAppChangeListeners({
  state,
  transport,
  render,
  addToast,
  callTodo,
  syncCardFreeModelHighlight,
  lastNotesSave,
  todoSubmitBusy,
  ensureAnalyticsHydrated,
}) {
  let logLoadSeq = 0;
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
}

export function createUiDebounce(fn, delayMs = 120) {
  let timer = null;
  const ms = Math.max(0, Number(delayMs) || 0);
  const debounced = (...args) => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      fn(...args);
    }, ms);
  };
  debounced.cancel = () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
  };
  return debounced;
}

export function bindAppInputListeners({ state, render, callTodo, renderNlpPreviewHtml, taskContext }) {
  let todoSearchTimer = null;
  let todoSearchSeq = 0;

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
  const debouncedFilterRender = createUiDebounce((targetId) => {
    renderWithCaretPreserved(() => {}, targetId);
  }, 120);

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
      state.logSearch = ev.target.value; debouncedFilterRender(id);
    } else if (id === 'fleet-search-input') {
      state.fleetSearch = ev.target.value; debouncedFilterRender(id);
    } else if (id === 'models-search-input') {
      state.modelsSearch = ev.target.value; debouncedFilterRender(id);
    } else if (id === 'ds-token-filter') {
      state.dsTokenFilter = ev.target.value; debouncedFilterRender(id);
    } else if (id === 'analytics-task-search') {
      state.analyticsTaskSearch = ev.target.value; debouncedFilterRender(id);
    } else if (['cal-s', 'cal-m', 'cal-l', 'cal-xl', 'cal-rate'].includes(id)) {
      const kMap = { 'cal-s': 'S', 'cal-m': 'M', 'cal-l': 'L', 'cal-xl': 'XL', 'cal-rate': 'rateRub' };
      renderWithCaretPreserved(() => { state.calibrator[kMap[id]] = Math.max(0, Number(ev.target.value) || 0); }, id);
    } else if (id === 'v2-task-search') { state.v2TaskSearch = ev.target.value; debouncedFilterRender(id); }
    else if (id === 'sr-search') { state.srSearch = ev.target.value; debouncedFilterRender(id); }
    else if (id === 'sr-editor') {
      state.srMessage = ''; state.srDrafts.set(ev.target.dataset.entry, ev.target.value);
      const status = document.getElementById('sr-status'); if (status) status.textContent = 'Есть несохранённые изменения';
    } else if (id === 'operator-task-draft') {
      state.operatorDraft = ev.target.value;
      const packet = document.getElementById('sr-package'); if (packet) packet.value = [state.operatorDraft, ...taskContext(state).map(i => i.text)].filter(Boolean).join('\n\n');
      try { window.localStorage?.setItem('df-cc-operator-draft', state.operatorDraft); } catch {}
    } else if (id === 'cmdk-search-input') {
      renderWithCaretPreserved(() => { state.cmdQuery = ev.target.value; state.cmdSelectedIdx = 0; }, id);
    } else if (id === 'todo-capture-input') {
      state.todo.captureText = ev.target.value;
      const prevEl = document.getElementById('todo-nlp-preview');
      if (prevEl) mountTrustedHtml(prevEl, renderNlpPreviewHtml(state.todo.captureText));
    } else if (id === 'todo-new-list-name') {
      state.todo.newListName = ev.target.value;
    } else if (id === 'todo-edit-list-name') {
      state.todo.editListName = ev.target.value;
    } else if (id === 'kb-query-input') state.kbQuery = ev.target.value;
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
}

export function bindAppDragListeners({ state, callTodo, addToast }) {
  let draggingTodoTaskId = '';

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
}

export function mountTrustedHtml(el, html) {
  if (!el) return;
  const text = String(html ?? '');
  if (typeof DOMParser === 'function' && typeof el.replaceChildren === 'function') {
    const doc = new DOMParser().parseFromString(text, 'text/html');
    el.replaceChildren(...(doc?.body?.childNodes || []));
    return;
  }
  el.textContent = text;
}

const ROUTE_TAB_RE = /^[a-z0-9-]{2,48}$/;

export function readInitialRouteFromLocation(loc = globalThis.location, isValidTab = null) {
  try {
    if (!loc || typeof loc !== 'object') return { tab: '', mode: '' };
    const searchStr = typeof loc.search === 'string' ? loc.search.replace(/^\?/, '') : '';
    const hashStr = typeof loc.hash === 'string' ? loc.hash.replace(/^#/, '') : '';
    const searchParams = new URLSearchParams(searchStr);
    const hashParams = new URLSearchParams(hashStr.includes('=') ? hashStr : '');
    const rawTab = String(hashParams.get('tab') || searchParams.get('tab') || '').trim().toLowerCase();
    const rawMode = String(hashParams.get('mode') || searchParams.get('mode') || '').trim().toLowerCase();
    let tab = ROUTE_TAB_RE.test(rawTab) ? rawTab : '';
    if (tab && typeof isValidTab === 'function' && !isValidTab(tab)) {
      tab = '';
    }
    const mode = rawMode === 'minimal' || rawMode === 'advanced' ? rawMode : '';
    return { tab, mode };
  } catch {
    return { tab: '', mode: '' };
  }
}

export function syncTabToLocationHash(tabId, win = globalThis.window) {
  try {
    const clean = String(tabId || '').trim().toLowerCase();
    if (!ROUTE_TAB_RE.test(clean)) return false;
    if (!win || !win.history || typeof win.history.replaceState !== 'function') return false;
    const loc = win.location;
    if (!loc || loc.protocol === 'about:' || loc.protocol === 'data:') return false;
    const nextHash = `#tab=${clean}`;
    if (loc.hash === nextHash) return true;
    const baseUrl = `${String(loc.pathname || '')}${String(loc.search || '')}${nextHash}`;
    win.history.replaceState(null, '', baseUrl);
    return true;
  } catch {
    return false;
  }
}
