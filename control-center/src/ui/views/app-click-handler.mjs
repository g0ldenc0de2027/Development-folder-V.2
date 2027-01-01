import { handleTodoClickAction } from './app-todo-actions.mjs';
import { getProjectLifecycle, getSelectedAnalyticsProject } from './analytics-views.mjs';
import { deriveCockpitState } from '../../modules/fleet-cockpit.mjs';
import { buildAnalyticsExportRows, formatAnalyticsCsv } from './fleet-analytics.mjs';
import { handleSkillsRules, prepareOperatorTicket } from './skills-rules.mjs';
import { OPERATOR_SCREENS } from './operator-desk-view.mjs';
import { handleFleetEconomicsAction } from './fleet-economics-panel.mjs';
import { bindDualModeFormListeners, handleDualModeClickAction, handleDualModeCmdkAction } from './dual-mode-click-actions.mjs';
import { bindLocalKbBrainListeners, handleLocalKbBrainAction } from './local-kb-brain.mjs';
import { openBackupFolderModalState } from './backup-folder-modal.mjs';
import { handleAppClickMiscAction } from './app-click-misc.mjs';
import { closeTransientAppModals } from '../app-helpers.mjs';

// Extracted from app.mjs (Wave 12 / T-438): delegated click action handler.
export function registerAppClickHandler({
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
}) {
  const tr = (r, ok, fb = 'Err') => { const s = r?.structuredContent ?? r; const b = s?.ok === false || r?.isError === true; addToast(b ? String(s?.error || s?.stderr || s?.message || s?.guidance || s?.code || fb).slice(0, 120) : ok, b ? 'err' : 'ok'); return !b; };
  bindLocalKbBrainListeners({ state, render });
  bindDualModeFormListeners({ state, transport, refreshDashboard, render, addToast });
  document.addEventListener('click', async (ev) => {
    const btn = ev.target.closest('[data-action]');
    if (!btn) return;
    if (btn.classList.contains('backdrop') && ev.target !== btn) return;
    const action = btn.dataset.action;

    try {
      // To-Do Planner actions
      if (action.startsWith('todo-')) {
        const handled = await handleTodoClickAction(action, btn, ev, {
          state, callTodo, render, addToast, addLocalIsoOffsetDays,
          stopPomodoroInterval, startPomodoroInterval, todoSubmitBusy, lastNotesSave, transport,
        });
        if (handled) return;
      }

      if (await handleDualModeClickAction(action, btn, { state, transport, refreshDashboard, render, addToast, setActiveTab })) {
        return;
      }

      if (await handleAppClickMiscAction(action, btn, ev, {
        state, transport, applyThemeMode, getViewerPort, setActiveTab,
        ensureAnalyticsHydrated, refreshDashboard, render,
        syncCardFreeModelHighlight, readProviderForm, addToast,
      })) {
        return;
      }

      if (action === 'jump-next-blocker') {
        const q = state.dashboard?.summaries?.['queue-workbenches'] || {};
        const cState = deriveCockpitState({
          tasks: (q.tickets || []).map((t) => ({ id: t.ticketId || t.id, effectState: t.effectState, budgetExceeded: Boolean(t.budgetExceeded), reviewOverdue: Boolean(t.reviewOverdue), hasConflict: Boolean(t.hasConflict) })),
          events: q.arbiterEvents || [],
          bugItems: q.bugItems || [],
        });
        state.createProjectMode = false; state.specStudioMode = false;
        setActiveTab('mission-control');
        render();
        const first = cState.blockers[0];
        addToast(first ? `Блокер: ${first.id || first.bugId} (${first.blockerPriority || first.priority || 'P1'})` : 'Активных блокеров не обнаружено');
        return;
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
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        return addToast(`Экспортировано (${rows.length} строк) в ${ext.toUpperCase()}`);
      }
      if (action === 'open-cmdk') {
        return openCmdPalette();
      }
      if (action === 'exec-cmdk') {
        const kind = btn.dataset.kind;
        closeCmdPalette({ restoreFocus: false });
        if (kind === 'switch-tab') {
          state.signalsDrawerOpen = false;
          state.selectedTicketId = null;
          state.operatorMode = false;
          state.createProjectMode = false; state.specStudioMode = false;
          setActiveTab(btn.dataset.tab);
          render();
          if (['project-progress', 'project-cost', 'project-velocity'].includes(state.activeTab)) {
            ensureAnalyticsHydrated();
          }
          return;
        }
        if (kind === 'open-create-project') {
          state.signalsDrawerOpen = false;
          state.selectedTicketId = null;
          state.operatorMode = false; state.specStudioMode = false;
          if (state.viewMode === 'minimal') {
            state.minimalTab = 'create-project';
            state.createProjectMode = false;
          } else {
            state.createProjectMode = true;
          }
          return render();
        }
        if (kind === 'open-spec-studio') {
          state.signalsDrawerOpen = false; state.selectedTicketId = null; state.operatorMode = false; state.createProjectMode = false;
          if (state.viewMode === 'minimal') { state.minimalTab = 'spec-studio'; state.specStudioMode = false; } else state.specStudioMode = true;
          return render();
        }
        if (kind === 'open-skills-rules') {
          state.signalsDrawerOpen = false;
          state.selectedTicketId = null;
          state.operatorMode = true;
          state.createProjectMode = false; state.specStudioMode = false;
          state.operatorScreen = 'skills-rules';
          return render();
        }
        if (kind === 'toggle-view-mode') {
          state.viewMode = state.viewMode === 'minimal' ? 'advanced' : 'minimal';
          state.operatorMode = false;
          state.createProjectMode = false; state.specStudioMode = false;
          try { window.localStorage?.setItem('df-cc-view-mode', state.viewMode); } catch {}
          return render();
        }
        if (kind === 'open-workspace-modal') {
          state.workspaceModalOpen = true;
          return render();
        }
        if (kind === 'open-backup-folder-modal') {
          openBackupFolderModalState(state);
          return render();
        }
        if (kind === 'open-commercial-ideas') {
          state.todo = state.todo || {};
          state.todo.smartList = 'commercial_ideas';
          state.todo.listId = '';
          if (state.viewMode === 'minimal') state.minimalTab = 'todo';
          else setActiveTab('todo-planner');
          return render();
        }
        if (await handleDualModeCmdkAction(kind, btn, { state, transport, refreshDashboard, render, addToast, setActiveTab })) return;
        if (kind === 'open-shared-kb') {
          state.sharedKbModalOpen = true;
          return render();
        }
        if (kind === 'open-token-watch') {
          const url = new URL('/token-watch', window.location.href).href;
          const ok = await transport.openExternalLink(url);
          if (!ok) addToast('Не удалось открыть Token Watch', 'err');
          return;
        }
        if (kind === 'open-ds-quick') {
          state.dsQuickModalOpen = true;
          return render();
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
          const res = await transport.callTool(toolName, toolArgs);
          await refreshDashboard(true);
          return res?.ok !== false && !res?.isError ? addToast(`Выполнено: ${toolName}`) : tr(res);
        }
        if (kind === 'open-add-provider') {
          state.operatorMode = false;
          state.createProjectMode = false; state.specStudioMode = false;
          setActiveTab('fleet-models');
          state.addProviderModal = true;
          return render();
        }
        if (kind === 'open-add-extension') {
          state.operatorMode = false;
          state.createProjectMode = false; state.specStudioMode = false;
          setActiveTab('extensions-system');
          state.addExtensionModal = true;
          return render();
        }
        if (kind === 'open-ticket') {
          state.operatorMode = false;
          state.createProjectMode = false; state.specStudioMode = false;
          setActiveTab('queue-workbenches');
          state.selectedTicketId = btn.dataset.ticket;
          return render();
        }
        if (kind === 'jump-extension') {
          state.operatorMode = false;
          state.createProjectMode = false; state.specStudioMode = false;
          setActiveTab('extensions-system');
          return render();
        }
        if (kind === 'todo-quick-add') {
          const rawInput = btn.dataset.rawInput || '';
          if (!rawInput) return render();
          state.operatorMode = false;
          state.createProjectMode = false; state.specStudioMode = false;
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
          state.operatorMode = false;
          state.createProjectMode = false; state.specStudioMode = false;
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
        state.operatorMode = false;
        state.createProjectMode = false; state.specStudioMode = false;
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
        state.operatorMode = false;
        state.createProjectMode = false; state.specStudioMode = false;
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

      if (action === 'open-skills-rules') {
        state.signalsDrawerOpen = false;
        state.selectedTicketId = null;
        state.operatorMode = true;
        state.createProjectMode = false; state.specStudioMode = false;
        state.operatorScreen = 'skills-rules';
        return render();
      }

      if (action === 'toggle-operator-mode') {
        state.operatorMode = !state.operatorMode;
        state.createProjectMode = false; state.specStudioMode = false;
        return render();
      }
      if (action.startsWith('sr-')) {
        handleSkillsRules(action, btn.dataset.entry, state);
        render();
        document.getElementById(['sr-open', 'sr-create'].includes(action) ? 'sr-editor' : 'sr-status')?.focus();
        return;
      }
      if (action === 'set-operator-screen') {
        const nextScreen = btn.dataset.screen || 'today';
        if (OPERATOR_SCREENS.some((s) => s.id === nextScreen)) {
          state.operatorMode = true;
          state.createProjectMode = false; state.specStudioMode = false;
          state.operatorScreen = nextScreen;
        }
        return render();
      }
      if (action === 'refresh-now') return await refreshDashboard(false);
      if (action === 'retry-dashboard') {
        state.loadError = '';
        state.loading = true;
        render();
        return await refreshDashboard(true);
      }
      if (action === 'check-cli-freshness') {
        const res = await transport.callTool('app_check_cli_freshness', { force: true });
        await refreshDashboard(true);
        const s = res?.structuredContent ?? res;
        if (s?.ok === false || s?.skipped === true || res?.isError === true) {
          return tr(res, '', 'Не удалось проверить свежесть CLI');
        }
        const upd = s?.freshness?.summary?.updateAvailableCount ?? 0;
        const tot = s?.freshness?.summary?.totalChecked ?? 0;
        const fail = s?.freshness?.summary?.failedCount ?? 0;
        if (tot > 0 && fail === tot) {
          return addToast(`Не удалось проверить CLI (ошибок: ${fail})`, 'err');
        }
        return addToast(`Свежесть CLI проверена (${tot} пров., обновлений: ${upd}${fail ? `, ошибок: ${fail}` : ''})`);
      }
      if (action === 'refresh-usage') {
        const res = await transport.callTool('app_refresh_usage', {});
        await refreshDashboard(true);
        const s = res?.structuredContent ?? res;
        if (s?.ok === false || s?.skipped === true || res?.isError === true) {
          return tr(res, '', 'Не удалось пересчитать телеметрию');
        }
        return addToast('Телеметрия и стоимость пересчитаны');
      }
      if (action === 'set-usage-period') {
        state.usagePeriod = btn.dataset.period;
        return render();
      }
      if (await handleFleetEconomicsAction(action, btn, { state, transport, refreshDashboard, render, addToast })) {
        return;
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
        const res = await transport.callTool('app_run_doctor', {});
        await refreshDashboard(true);
        return res?.ok !== false && !res?.isError ? addToast('Проверка Doctor завершена') : tr(res);
      }
      if (action === 'toggle-pause') {
        const paused = Boolean(state.dashboard?.summaries?.['mission-control']?.queuePaused);
        const res = await transport.callTool('app_wave_action', { action: paused ? 'resume_queue' : 'pause_queue' });
        await refreshDashboard(true);
        return res?.ok !== false && !res?.isError ? addToast(paused ? 'Очередь возобновлена' : 'Очередь поставлена на паузу') : tr(res);
      }
      if (action === 'run-wave') {
        const manifestName = state.selectedManifest || 'tickets-manifest.json';
        state.confirmModal = {
          title: `Запустить волну (${manifestName})?`,
          message: 'Будут запущены воркеры согласно выбранному манифесту.',
          onConfirm: async () => {
            const res = await transport.callTool('app_wave_action', { action: 'run_wave', manifestName, confirmAction: true });
            await refreshDashboard(true);
            return res?.ok !== false && !res?.isError ? addToast(`Волна запущена (${res?.job?.jobId || 'ok'})`) : tr(res);
          },
        };
        return render();
      }
      if (action === 'stop-job') {
        const jobId = btn.dataset.job;
        state.confirmModal = {
          title: `Остановить процесс ${jobId}?`,
          message: 'Выбранный фоновый процесс Control Center будет принудительно завершён.',
          onConfirm: async () => {
            const res = await transport.callTool('app_wave_action', { action: 'stop_process', jobId, confirmAction: true });
            await refreshDashboard(true);
            return tr(res, 'Остановлен', 'Ошибка стопа');
          },
        };
        return render();
      }
      if (action === 'emergency-stop') {
        state.confirmModal = {
          title: 'Аварийная остановка всех воркеров',
          message: 'Остановить все запущенные Control Center процессы и поставить очередь на паузу?',
          onConfirm: async () => {
            const res = await transport.callTool('app_wave_action', { action: 'emergency_stop_all', confirmAction: true });
            await refreshDashboard(true);
            tr(res, 'Все остановлены', 'Стоп не подтверждён');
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

      // Queue & Logs & PR actions
      if (action === 'set-queue-filter') { state.queueFilter = btn.dataset.filter; return render(); }
      if (action === 'inspect-ticket') { state.selectedTicketId = btn.dataset.ticket; return render(); }
      if (action === 'close-drawer' || action === 'close-drawer-backdrop') { state.selectedTicketId = null; return render(); }
      if (action === 'close-modal') {
        if (state.confirmModal) { state.confirmModal = null; return render(); }
        closeCmdPalette({ restoreFocus: true });
        closeTransientAppModals(state);
        return render();
      }
      if (action === 'set-tasks-mode') {
        state.tasksViewMode = btn.dataset.mode;
        return render();
      }
      if (action === 'prepare-operator-ticket') {
        const ticket = prepareOperatorTicket(state);
        if (!ticket) return addToast('Сначала опишите задачу.', 'err');
        state.createAiTicketModal = ticket;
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
        if (!(res?.ok !== false && !res?.isError)) return tr(res);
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
        const res = await transport.callTool('app_df_task_action', { action: btn.dataset.cmd });
        await refreshDashboard(true);
        return tr(res, `OK: ${btn.dataset.cmd}`, `Ошибка: ${btn.dataset.cmd}`);
      }
      if (action === 'df-task-packet') {
        const res = await transport.callTool('app_df_task_action', { action: 'task_packet', taskId: btn.dataset.taskid });
        await refreshDashboard(true);
        return tr(res, `Packet: ${btn.dataset.taskid}`, 'Ошибка Packet');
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
        const s = res?.structuredContent ?? res;
        if (s?.ok === false || s?.skipped === true || res?.isError === true) {
          return tr(res, '', `Ошибка ${cmd} (${tid})`);
        }
        return addToast(`${cmd} (${tid}): ${s?.job?.jobId || 'OK'}`);
      }
      if (action === 'read-ticket-artifact') {
        const res = await transport.callTool('app_read_artifact', { kind: btn.dataset.kind, ticketId: btn.dataset.ticket });
        if (res?.ok === false || res?.skipped === true || res?.isError === true) return tr(res, '', 'Не удалось прочитать артефакт');
        state.artifactModal = { title: res.title, content: res.content };
        return render();
      }
      if (action === 'view-job-log') {
        const res = await transport.callTool('app_read_artifact', { kind: 'job-log', jobId: btn.dataset.job });
        state.selectedLogSource = `job:${btn.dataset.job}`;
        state.logTitle = res.title;
        state.logContent = res.content;
        state.createProjectMode = false; state.specStudioMode = false;
        setActiveTab('logs-scoreboard');
        return render();
      }
      if (action === 'open-ide-file') {
        const ok = await transport.openWorkspaceFile(btn.dataset.path);
        const isDesktop = state.dashboard?.hostMode === 'desktop';
        return addToast(ok ? (isDesktop ? 'Файл показан в Проводнике' : 'Открыто во вкладке IDE') : 'В текущем окне вкладка файла недоступна', ok ? 'ok' : 'err');
      }
      if (action === 'open-token-watch') {
        const url = new URL('/token-watch', window.location.href).href;
        const ok = await transport.openExternalLink(url);
        if (!ok) addToast('Не удалось открыть Token Watch', 'err');
        return;
      }
      if (action === 'ask-coordinator-ticket') {
        const ok = await transport.sendCoordinatorMessage(`Проверь тикет ${btn.dataset.ticket} через DF Control Center.`);
        const isDesktop = state.dashboard?.hostMode === 'desktop';
        const isFull = state.dashboard?.hostCapabilities?.fullControlCenter === true;
        return addToast(ok ? (isDesktop ? (isFull ? 'Перенесено в Чат с ИИ (черновик готов)' : 'Скопировано в буфер обмена') : 'Отправлено Координатору') : 'Недоступно здесь', ok ? 'ok' : 'err');
      }
      if (action === 'set-log-filter') { state.logFilter = btn.dataset.filter; return render(); }
      if (action === 'refresh-prs') {
        const res = await transport.callTool('app_refresh_prs', {});
        await refreshDashboard(true);
        return tr(res, 'PR обновлены', 'Ошибка PR');
      }
      if (action === 'runner-check-status') {
        const repoSlug = document.getElementById('runner-repo-slug')?.value?.trim() || '';
        if (!repoSlug) return addToast('Укажите репозиторий owner/repo', 'err');
        const res = await transport.callTool('app_self_hosted_runner_action', { action: 'status', repoSlug });
        await refreshDashboard(true);
        return tr(res, `Стратегия CI: ${res?.strategy?.mode || 'готово'}`, res?.guidance || 'Ошибка проверки раннера');
      }
      if (action === 'runner-drain') {
        const repoSlug = document.getElementById('runner-repo-slug')?.value?.trim() || '';
        if (!repoSlug) return addToast('Укажите репозиторий owner/repo', 'err');
        state.confirmModal = {
          title: `Выполнить drain раннера (${repoSlug})?`,
          message: 'On-demand раннер обработает очередь и завершит работу.',
          onConfirm: async () => {
            const res = await transport.callTool('app_self_hosted_runner_action', { action: 'drain', repoSlug, confirmAction: true });
            await refreshDashboard(true);
            return tr(res, 'On-demand drain выполнен', res?.guidance || 'Запуск раннера заблокирован');
          },
        };
        return render();
      }
      if (action === 'open-link') { const ok = await transport.openExternalLink(btn.dataset.url); if (!ok) addToast('Ссылка недоступна', 'err'); return; }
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
        const md = state.dashboard?.summaries?.['pr-release-gate']?.batchSummaryMarkdown || '';
        if (!md) return addToast('Сводка пуста', 'err');
        await navigator.clipboard.writeText(md);
        return addToast('Сводка скопирована');
      }
      if (action === 'send-batch-coordinator') {
        const ok = await transport.sendCoordinatorMessage(`Сверь готовность батча PR к squash-merge:\n\n${state.dashboard?.summaries?.['pr-release-gate']?.batchSummaryMarkdown || ''}`);
        const isDesktop = state.dashboard?.hostMode === 'desktop';
        const isFull = state.dashboard?.hostCapabilities?.fullControlCenter === true;
        return addToast(ok ? (isDesktop ? (isFull ? 'Перенесено в Чат с ИИ (черновик готов)' : 'Скопировано в буфер обмена') : 'Отправлено Координатору') : 'Недоступно здесь', ok ? 'ok' : 'err');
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
        state.factoryGithubRepo = document.getElementById('fac-github-repo')?.value?.trim() || '';
        const facMode = btn.dataset.mode;
        const facPayload = {
          action: facMode,
          name: state.factoryName,
          githubRepo: state.factoryGithubRepo,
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

        const res = await transport.callTool('app_factory_action', facPayload);
        if (facMode === 'scaffold_create' && (res?.structuredContent ?? res)?.ok !== false) state.selectedAnalyticsProjectId = state.factoryName;
        await refreshDashboard(true);
        return tr(res, facMode === 'scaffold_preview' ? 'Dry-Run OK' : `Создан ${state.factoryName}`, 'Ошибка фабрики');
      }
      if (action === 'factory-sync-agents') {
        const targetId = document.getElementById('fac-sync-target')?.value || 'v2:main';
        state.selectedEngTarget = targetId;
        const res = await transport.callTool('app_factory_action', { action: btn.dataset.mode, targetId });
        await refreshDashboard(true);
        return tr(res, 'AGENTS.md OK', 'Ошибка AGENTS.md');
      }
      if (action === 'eng-check') {
        const targetId = document.getElementById('spec-target-select')?.value || 'v2:main';
        state.selectedEngTarget = targetId;
        const scanVulns = Boolean(document.getElementById('spec-trivy-chk')?.checked);
        state.specScanVulns = scanVulns;
        const res = await transport.callTool('app_engineering_check', {
          check: btn.dataset.check,
          targetId,
          tier: document.getElementById('spec-tier-select')?.value || 'C2',
          strict: Boolean(document.getElementById('spec-strict-chk')?.checked),
          scanVulnerabilities: btn.dataset.check === 'deps_audit' ? scanVulns : false,
          confirmAction: btn.dataset.check === 'run_quality_gate',
        });
        await refreshDashboard(true);
        return res?.backgroundJob ? addToast(`Gate запущен (${res.backgroundJob.jobId})`) : tr(res?.lastCheck ?? res, `${btn.dataset.check}: OK`, `Ошибка ${btn.dataset.check}`);
      }
      if (action === 'kb-promote') {
        const recordId = String(document.getElementById('kb-promote-id')?.value || '').trim();
        if (!recordId) return addToast('Укажите ID принятой записи KB2', 'err');
        state.kbPromoteId = recordId;
        const dryRun = btn.dataset.dryrun !== '0';
        const execPromote = async () => {
          const res = await transport.callTool('app_kb_action', { action: 'promote', recordId, dryRun, ...(dryRun ? {} : { confirmAction: true }) });
          const sc = res?.structuredContent || res;
          await refreshDashboard(true);
          const errDetail = sc?.error || sc?.stderr || sc?.gateStatus || 'Ошибка promote';
          return addToast(sc?.ok ? `Promote (${dryRun ? 'dry-run' : 'inbox'}): ${recordId}` : String(errDetail).slice(0, 140), sc?.ok ? 'ok' : 'err');
        };
        if (!dryRun) {
          state.confirmModal = {
            title: `Отправить запись «${recordId}» в inbox общей БЗ?`,
            message: 'Будет создан proposal-файл в data/knowledge/inbox общей БЗ.',
            onConfirm: execPromote,
          };
          return render();
        }
        return await execPromote();
      }
      if (await handleLocalKbBrainAction(action, btn, { transport, state, addToast, refreshDashboard, render })) return;
      if (action === 'kb-cmd') {
        const q = document.getElementById('kb-query-input')?.value || '';
        state.kbQuery = q;
        const res = await transport.callTool('app_kb_action', {
          action: btn.dataset.cmd,
          query: q,
          includeShared: Boolean(document.getElementById('kb-inc-shared')?.checked),
          includeDrafts: Boolean(document.getElementById('kb-inc-drafts')?.checked),
        });
        await refreshDashboard(true);
        return tr(res, `БЗ: ${btn.dataset.cmd}`, `Ошибка БЗ: ${btn.dataset.cmd}`);
      }
      if (action === 'verify-archive') {
        const archiveTargetId = btn.dataset.targetId || document.getElementById('bak-target-select')?.value || state.selectedEngTarget || 'v2:main';
        const res = await transport.callTool('app_backup_action', { action: 'verify_archive', archiveName: btn.dataset.archive, targetId: archiveTargetId });
        await refreshDashboard(true);
        return tr(res, `Архив OK: ${btn.dataset.archive}`, 'Ошибка архива');
      }
      if (action === 'backup-cmd') {
        const targetId = document.getElementById('bak-target-select')?.value || 'v2:main';
        state.selectedEngTarget = targetId;
        const res = await transport.callTool('app_backup_action', {
          action: btn.dataset.cmd,
          targetId,
          confirmAction: btn.dataset.cmd === 'backup_run',
        });
        await refreshDashboard(true);
        return tr(res, `Бэкап: ${btn.dataset.cmd}`, 'Ошибка бэкапа');
      }
      if (action === 'run-extension') {
        const card = btn.closest('[data-ext-card]');
        const targetId = card?.querySelector('[data-ext-target]')?.value || '';
        const values = {};
        card?.querySelectorAll('[data-ext-param]').forEach((inp) => {
          values[inp.dataset.extParam] = inp.value;
        });
        const res = await transport.callTool('app_run_extension', { extensionId: btn.dataset.ext, targetId, values, confirmAction: true });
        await refreshDashboard(true);
        return tr(res, `Расш. OK: ${btn.dataset.ext}`, `Ошибка ${btn.dataset.ext}`);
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
      if (action === 'shared-kb-open-gate') {
        state.sharedKbModalOpen = true;
        state.sharedKbPathDraft = state.dashboard?.summaries?.['knowledge-base']?.sharedKb?.path || '';
        state.sharedKbPreview = null;
        render();
        return;
      }
      if (action === 'shared-kb-dismiss') {
        state.sharedKbModalOpen = false;
        state.sharedKbDismissed = true;
        render();
        return;
      }
      if (action === 'shared-kb-use-path') {
        const picked = btn.dataset.path || '';
        state.sharedKbPathDraft = picked;
        const res = await transport.callTool('app_kb_action', { action: 'vault_inspect', path: picked, allowProjectSwitch: true });
        state.sharedKbPreview = res?.structuredContent || res;
        render();
        return;
      }
      if (action === 'shared-kb-browse') {
        const cur = document.getElementById('shared-kb-path-input')?.value || state.sharedKbPathDraft || '';
        const res = await transport.callTool('app_kb_action', { action: 'vault_pick_folder', path: cur });
        const sc = res?.structuredContent || res;
        if (sc?.ok && !sc.canceled && sc.path) {
          state.sharedKbPathDraft = sc.path;
          state.sharedKbPreview = sc.preview || null;
          render();
        } else if (sc && !sc.ok) {
          addToast(sc.reason || 'Не удалось открыть диалог выбора папки', 'err');
        }
        return;
      }
      if (action === 'shared-kb-inspect') {
        const target = String(document.getElementById('shared-kb-path-input')?.value || '').trim();
        state.sharedKbPathDraft = target;
        const res = await transport.callTool('app_kb_action', { action: 'vault_inspect', path: target, allowProjectSwitch: true });
        state.sharedKbPreview = res?.structuredContent || res;
        render();
        return;
      }
      if (action === 'shared-kb-connect') {
        const target = String(document.getElementById('shared-kb-path-input')?.value || state.sharedKbPathDraft || '').trim();
        state.sharedKbPathDraft = target;
        const res = await transport.callTool('app_kb_action', { action: 'vault_connect', path: target, allowProjectSwitch: true });
        const sc = res?.structuredContent || res;
        state.sharedKbPreview = sc;
        if (!sc?.ok) {
          render();
          return addToast(sc?.reason || 'Не удалось подключить общую БЗ', 'err');
        }
        state.sharedKbModalOpen = false;
        state.sharedKbDismissed = false;
        state.inboxCursorHistory = ['']; state.inboxPageIdx = 0; state.inboxPageReqGen = (Number(state.inboxPageReqGen) || 0) + 1;
        await refreshDashboard(true);
        return addToast(sc.envOverrideActive ? 'Сохранено (но активна DF_CONTROL_KB_ROOT)' : `Общая БЗ подключена (${sc.vault?.recordsCount || 0} зап.)`);
      }
      if (action === 'shared-kb-disconnect') {
        state.confirmModal = {
          title: 'Отключить общую Базу знаний?',
          message: 'Привязка к переносному vault будет сброшена; федеративный поиск и inbox станут недоступны до повторного подключения.',
          onConfirm: async () => {
            await transport.callTool('app_kb_action', { action: 'vault_disconnect', confirmAction: true });
            state.sharedKbPreview = null;
            state.sharedKbPathDraft = '';
            state.sharedKbModalOpen = false;
            state.sharedKbDismissed = true;
            state.inboxCursorHistory = ['']; state.inboxPageIdx = 0; state.inboxPageReqGen = (Number(state.inboxPageReqGen) || 0) + 1;
            await refreshDashboard(true);
            addToast('Общая БЗ отключена');
          },
        };
        return render();
      }
      if (action === 'shared-kb-rebind') {
        state.confirmModal = {
          title: 'Перепривязать общий vault (rebind-vault.ps1)?',
          message: 'Будет выполнен локальный скрипт scripts/rebind-vault.ps1 внутри подключённого vault (обновит указатель MCP-лаунчера и индекс).',
          onConfirm: async () => {
            const res = await transport.callTool('app_kb_action', { action: 'vault_rebind', confirmAction: true });
            const sc = res?.structuredContent || res;
            await refreshDashboard(true);
            addToast(sc?.ok ? 'Vault успешно перепривязан (rebind-vault.ps1)' : (sc?.error || 'Не удалось перепривязать vault'), sc?.ok ? 'ok' : 'err');
          },
        };
        return render();
      }
      if (action === 'shared-kb-inbox-page') {
        const dashRef = state.dashboard;
        const sh = dashRef?.summaries?.['knowledge-base']?.sharedKb;
        if (sh) {
          const hist = Array.isArray(state.inboxCursorHistory) ? [...state.inboxCursorHistory] : [''];
          let pageIdx = Number(state.inboxPageIdx) || 0;
          if (btn.dataset.dir === 'prev' && pageIdx > 0) pageIdx -= 1;
          else if (btn.dataset.dir === 'next' && sh.inboxNextCursor) { hist[pageIdx + 1] = sh.inboxNextCursor; pageIdx += 1; }
          const cursor = hist[pageIdx] || '';
          const reqGen = (state.inboxPageReqGen = (Number(state.inboxPageReqGen) || 0) + 1);
          sh.inboxLoading = true; render();
          try {
            const res = await transport.callTool('app_kb_action', { action: 'inbox_list', limit: 50, cursor });
            const sc = res?.structuredContent || res;
            if (state.dashboard === dashRef && state.inboxPageReqGen === reqGen) {
              if (sc?.ok) {
                Object.assign(sh, { inboxItems: sc.items, inboxNextCursor: sc.nextCursor, inboxTotalMatching: sc.totalMatching, inboxDisplayedCount: sc.displayedCount, inboxPendingCount: sc.totalMatching, inboxOffset: Number(cursor) || 0 });
                state.inboxCursorHistory = hist; state.inboxPageIdx = pageIdx;
              } else { addToast(sc?.error || 'Ошибка загрузки inbox', 'err'); }
            }
          } catch (err) {
            if (state.dashboard === dashRef && state.inboxPageReqGen === reqGen) addToast(err?.message || 'Ошибка загрузки inbox', 'err');
          } finally {
            sh.inboxLoading = false;
            if (state.dashboard === dashRef) render();
          }
        }
        return;
      }
      if (action === 'shared-kb-inbox-triage') {
        const id = btn.dataset.id || '';
        const decision = btn.dataset.decision || '';
        const res = await transport.callTool('app_kb_action', { action: 'inbox_triage', id, decision });
        const sc = res?.structuredContent || res;
        state.inboxCursorHistory = ['']; state.inboxPageIdx = 0; state.inboxPageReqGen = (Number(state.inboxPageReqGen) || 0) + 1;
        await refreshDashboard(true);
        return addToast(
          sc?.ok
            ? `Inbox «${id}»: ${decision === 'accept' ? 'принято' : 'отклонено'}`
            : (sc?.error || 'Ошибка триажа inbox'),
          sc?.ok ? 'ok' : 'err',
        );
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
}
