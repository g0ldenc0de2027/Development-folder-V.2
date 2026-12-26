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
      if (action === 'cycle-theme') {
        const next = state.themeMode === 'auto' ? 'light' : (state.themeMode === 'light' ? 'dark' : 'auto');
        state.themeMode = next;
        state.dsPreviewTheme = next;
        applyThemeMode(next);
        return render();
      }
      if (action === 'ds-set-theme') {
        const nextTheme = btn.dataset.theme || 'light';
        state.dsPreviewTheme = nextTheme;
        if (nextTheme === 'auto' || nextTheme === 'light' || nextTheme === 'dark') state.themeMode = nextTheme;
        else if (nextTheme === 'high-contrast') state.themeMode = 'light';
        applyThemeMode(nextTheme);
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
          ? '<style>.box { color: #151A21; background: #FFFFFF; margin-left: 12px; transition: all .2s; }</style><div class="box">🚀 Lorem ipsum $1,234/mo</div>'
          : '<section class="panel" dir="auto"><button class="btn btn-primary" type="button">Сохранить отчёт</button></section>';
        state.dsLintSnippet = snippet;
        state.dsFixResult = null;
        const res = await transport.callTool('app_design_system_action', { action: 'lint_snippet', snippet });
        state.dsLintResult = res?.report || null;
        return render();
      }
      if (action === 'ds-run-lint') {
        const snippet = document.getElementById('ds-lint-snippet')?.value || state.dsLintSnippet || '';
        state.dsLintSnippet = snippet;
        state.dsFixResult = null;
        const res = await transport.callTool('app_design_system_action', { action: 'lint_snippet', snippet });
        state.dsLintResult = res?.report || null;
        return render();
      }
      if (action === 'ds-fix-lint') {
        const snippet = document.getElementById('ds-lint-snippet')?.value || state.dsLintSnippet || '';
        const res = await transport.callTool('app_design_system_action', { action: 'fix_snippet', snippet });
        state.dsLintSnippet = res?.fixed?.content ?? snippet;
        state.dsFixResult = res?.fixed || null;
        state.dsLintResult = res?.report || null;
        const editsCount = Number(res?.fixed?.totalEdits || 0);
        addToast(editsCount > 0 ? `Авто-исправлено: ${editsCount} правок (--fix)` : 'Безопасных авто-правок не требуется');
        return render();
      }
      if (action === 'ds-advisor-open') {
        state.dsAdvisorModalOpen = true;
        return render();
      }
      if (action === 'ds-advisor-close') {
        if (ev.target && ev.target.closest?.('.ds-advisor-modal') && btn.classList?.contains?.('ds-advisor-backdrop')) return;
        state.dsAdvisorModalOpen = false;
        return render();
      }
      if (action === 'ds-advisor-decide') {
        const findingId = btn.dataset.findingId || '';
        const decision = btn.dataset.decision || 'deferred';
        await transport.callTool('app_design_system_action', { action: 'set_advisor_decision', findingId, decision });
        await refreshDashboard(true);
        return;
      }

      if (action === 'open-project-analytics') {
        state.selectedAnalyticsProjectId = btn.dataset.project || '';
        state.createProjectMode = false; state.specStudioMode = false;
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
        const res = await transport.callTool('app_template_action', { action: cmd });
        await refreshDashboard(true);
        return tr(res, `Эталон: ${cmd}`, `Ошибка: ${cmd}`);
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
            modelId: 'gpt-6.3-astra',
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
        const lSc = lintRes?.structuredContent || lintRes;
        const cSc = compRes?.structuredContent || compRes;
        if (lSc?.ok === false || lSc?.compiled?.lint?.score == null) {
          return addToast(lSc?.guidance || 'Ошибка теста кэша', 'err');
        }
        return addToast(`Cache: ${lSc.compiled.lint.score}/100 · -${cSc?.compressed?.savingsPercent ?? 0}%`);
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
        const res = await transport.callTool('app_wave_action', {
          action: 'run_wave',
          manifestName: state.selectedManifest || 'tickets-manifest.json',
          confirmAction: true,
        });
        await refreshDashboard(true);
        return res?.ok !== false && !res?.isError ? addToast(`Волна запущена (${res?.job?.jobId || 'ok'})`) : tr(res);
      }
      if (action === 'stop-job') {
        const res = await transport.callTool('app_wave_action', { action: 'stop_process', jobId: btn.dataset.job, confirmAction: true });
        await refreshDashboard(true);
        return tr(res, 'Остановлен', 'Ошибка стопа');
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
        if (state.confirmModal) { state.confirmModal = null; return render(); }
        closeCmdPalette({ restoreFocus: true });
        state.pricingModal = null; state.addProviderModal = false;
        state.createAiTicketModal = false; state.newV2TaskModal = false; state.projectPlanModal = null;
        state.addExtensionModal = false; state.todoImportModal = false; state.artifactModal = null;
        state.workspaceModalOpen = false; state.quotaModalProviderId = ''; state.dsQuickModalOpen = false;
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
        state.createProjectMode = false; state.specStudioMode = false;
        setActiveTab('logs-scoreboard');
        return render();
      }
      if (action === 'open-ide-file') {
        const ok = await transport.openWorkspaceFile(btn.dataset.path);
        return addToast(ok ? 'Открыто во вкладке IDE' : 'В текущем окне вкладка файла недоступна', ok ? 'ok' : 'err');
      }
      if (action === 'ask-coordinator-ticket') {
        const ok = await transport.sendCoordinatorMessage(`Проверь тикет ${btn.dataset.ticket} через DF Control Center.`);
        return addToast(ok ? 'Отправлено Координатору' : 'Недоступно здесь', ok ? 'ok' : 'err');
      }
      if (action === 'set-log-filter') { state.logFilter = btn.dataset.filter; return render(); }
      if (action === 'refresh-prs') {
        const res = await transport.callTool('app_refresh_prs', {});
        await refreshDashboard(true);
        return tr(res, 'PR обновлены', 'Ошибка PR');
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
        return addToast(ok ? 'Отправлено Координатору' : 'Недоступно здесь', ok ? 'ok' : 'err');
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
