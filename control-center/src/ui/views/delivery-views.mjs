import { esc, renderProjectViewerBridgePanel, renderStatusPill, renderStructuredResult } from '../components.mjs';
import { dfIcon } from '../df-icons.mjs';
import { registerView } from './registry.mjs';

export function renderTicketDrawer(state) {
  if (!state.selectedTicketId || !state.dashboard) return '';
  const tickets = state.dashboard.summaries['queue-workbenches']?.tickets || [];
  const t = tickets.find((x) => x.id === state.selectedTicketId);
  if (!t) return '';

  const fleet = state.dashboard.summaries['fleet-models'] || {};
  const allProviders = [...(fleet.primary || []), ...(fleet.extended || [])];
  const ov = state.ticketOverrides[t.id] || { agent: 'auto', model: '', reasoningEffort: '' };
  const chosenProv = allProviders.find((p) => p.providerId === ov.agent) || null;
  const provModels = chosenProv ? chosenProv.models : [];
  const caps = state.hostCaps || {};

  return `
    <div class="backdrop" data-action="close-drawer-backdrop">
      <div class="drawer" role="dialog" aria-modal="false" aria-label="Детали тикета">
        <div class="drawer-head">
          <div>
            <strong>${esc(t.id)}</strong> · ${renderStatusPill(t.status)}
            <div class="section-sub">${esc(t.title)}</div>
          </div>
          <button class="btn btn-sm" data-action="close-drawer" aria-label="Закрыть">${dfIcon('close', { size: 12 })}</button>
        </div>
        <div class="drawer-body">
          ${(t.acceptance || []).length > 0 ? `
            <div class="field">
              <label>Критерии приёмки</label>
              <div class="sub-box u-scroll-y-sm">
                ${t.acceptance.map((ac) => `<div class="section-sub">• ${esc(ac)}</div>`).join('')}
              </div>
            </div>` : ''}

          <div class="field">
            <label>WriteSet (изолированная зона записи воркбенча)</label>
            <div class="chips-row">${(t.writeSet || []).map((w) => `<span class="chip-path">${esc(w)}</span>`).join('')}</div>
          </div>

          <div class="panel">
            <div class="panel-head"><div class="panel-title">Запуск и управление жизненным циклом</div></div>
            <div class="panel-body">
              <div class="field-row">
                <div class="field">
                  <label>ИИ / Агент</label>
                  <select class="select" id="drawer-agent">
                    <option value="auto" ${ov.agent === 'auto' ? 'selected' : ''}>auto (по Scoreboard)</option>
                    ${allProviders.map((p) => `<option value="${esc(p.providerId)}" ${ov.agent === p.providerId ? 'selected' : ''}>${esc(p.displayName)}${p.config?.enabled ? '' : ' [выкл]'}</option>`).join('')}
                  </select>
                </div>
                <div class="field">
                  <label>Оверрайд модели</label>
                  <select class="select" id="drawer-model">
                    <option value="">По настройкам агента</option>
                    ${provModels.filter((m) => m.id).map((m) => `<option value="${esc(m.id)}" ${ov.model === m.id ? 'selected' : ''}>${esc(m.label || m.id)}</option>`).join('')}
                  </select>
                </div>
                <div class="field">
                  <label>Effort</label>
                  <select class="select" id="drawer-effort">
                    <option value="">По настройкам</option>
                    ${['low', 'medium', 'high', 'xhigh', 'max', 'ultra'].map((e) => `<option value="${e}" ${ov.reasoningEffort === e ? 'selected' : ''}>${e}</option>`).join('')}
                  </select>
                </div>
              </div>
              <div class="inline-actions">
                <button class="btn btn-sm" data-action="ticket-cmd" data-cmd="provision" data-ticket="${esc(t.id)}">${dfIcon('folder')} Provision</button>
                <button class="btn btn-sm btn-primary" data-action="ticket-cmd" data-cmd="run" data-ticket="${esc(t.id)}">${dfIcon('play', { size: 12 })} Запустить ИИ</button>
                <button class="btn btn-sm" data-action="ticket-cmd" data-cmd="audit" data-ticket="${esc(t.id)}">${dfIcon('search')} Audit</button>
                <button class="btn btn-sm btn-ok" data-action="ticket-cmd" data-cmd="approve" data-ticket="${esc(t.id)}">${dfIcon('check', { size: 12 })} Approve</button>
                <button class="btn btn-sm btn-danger" data-action="ticket-cmd" data-cmd="request_changes" data-ticket="${esc(t.id)}">↺ Доработка</button>
              </div>
            </div>
          </div>

          <div class="inline-actions u-between">
            <div class="inline-actions">
              <button class="btn btn-sm" data-action="read-ticket-artifact" data-kind="hand-in-report" data-ticket="${esc(t.id)}" ${t.handInReportReady ? '' : 'disabled'}>${dfIcon('file')} HAND-IN-REPORT</button>
              <button class="btn btn-sm" data-action="read-ticket-artifact" data-kind="git-diff" data-ticket="${esc(t.id)}" ${t.workbenchProvisioned ? '' : 'disabled'}>± git diff</button>
              ${t.reportPath ? `<button class="btn btn-sm" data-action="open-ide-file" data-path="${esc(t.reportPath)}">${dfIcon('folder')} ${state.dashboard?.hostMode === 'desktop' ? 'Показать файл' : 'Вкладка IDE'}</button>` : ''}
              ${caps.message ? `<button class="btn btn-sm" data-action="ask-coordinator-ticket" data-ticket="${esc(t.id)}">${dfIcon('message')} Координатору</button>` : ''}
            </div>
            ${t.status !== 'RUNNING' ? `<button class="btn btn-sm btn-danger" data-action="delete-ai-ticket" data-ticket="${esc(t.id)}" data-manifest="${esc(t.manifestName)}">${dfIcon('trash')} Удалить</button>` : ''}
          </div>

          ${t.lastDiagnostics ? `<div class="log-viewer">${esc(t.lastDiagnostics)}</div>` : ''}
        </div>
      </div>
    </div>
  `;
}

function renderKanbanBoard(tickets) {
  const cols = [
    { id: 'todo', title: 'План / Очередь', match: (s) => ['QUEUED', 'PROVISIONED', 'REWORK_REQUIRED', 'ESCALATED_TO_COORDINATOR', 'NO_ENABLED_AGENT'].includes(s) },
    { id: 'running', title: 'В работе у ИИ', match: (s) => s === 'RUNNING' },
    { id: 'review', title: 'На ревью', match: (s) => s === 'READY_FOR_CROSS_VENDOR_REVIEW' },
    { id: 'done', title: 'Готово / К PR', match: (s) => s === 'APPROVED_FOR_CANONICAL_PR' || s === 'MERGED' },
  ];

  return `
    <div class="kanban-board">
      ${cols.map((col) => {
        const items = tickets.filter((t) => col.match(t.status));
        return `
          <div class="kanban-col">
            <div class="kanban-col-head">
              <span>${esc(col.title)}</span>
              <span class="pill">${items.length}</span>
            </div>
            ${items.map((t) => `
              <button type="button" class="kanban-card" data-action="inspect-ticket" data-ticket="${esc(t.id)}">
                <div class="inline-actions u-between">
                  <span class="mono u-bold u-fs-sm">${esc(t.id)}</span>
                  <span class="pill">${esc(t.priority)} · ${esc(t.repo || 'V2')}</span>
                </div>
                <div class="kanban-card-title">${esc(t.title)}</div>
                <div class="inline-actions u-between u-mt-1">
                  ${renderStatusPill(t.status)}
                  <span class="section-sub mono">${esc(t.assignedAgent)}</span>
                </div>
              </button>`).join('')}
            ${items.length === 0 ? '<div class="section-sub u-py-2">Пусто</div>' : ''}
          </div>`;
      }).join('')}
    </div>
  `;
}

function renderCanonicalV2TasksView(queue, state) {
  const cv2 = queue.canonicalV2 || { total: 0, counts: {}, items: [], worktrees: [] };
  const q = String(state.v2TaskSearch || '').trim().toLowerCase();
  const stFilter = state.v2TaskStatusFilter || 'all';
  const filtered = (cv2.items || []).filter((it) => {
    if (stFilter !== 'all' && it.status !== stFilter) return false;
    if (q && !`${it.taskId} ${it.title} ${it.fileName}`.toLowerCase().includes(q)) return false;
    return true;
  });

  return `
    <div class="kpi-grid">
      <div class="kpi-card"><div class="kpi-label">Всего карточек V2</div><div class="kpi-value">${cv2.total || 0}</div><div class="kpi-sub">tasks/T-*.md</div></div>
      <div class="kpi-card"><div class="kpi-label">В работе (in_progress)</div><div class="kpi-value">${cv2.counts?.in_progress || 0}</div><div class="kpi-sub">Активные задачи</div></div>
      <div class="kpi-card"><div class="kpi-label">Завершено (done)</div><div class="kpi-value">${cv2.counts?.done || 0}</div><div class="kpi-sub">В истории репо</div></div>
      <div class="kpi-card"><div class="kpi-label">Связанных Git Worktrees</div><div class="kpi-value">${(cv2.worktrees || []).length}</div><div class="kpi-sub">.worktrees/*</div></div>
    </div>

    <div class="split-2">
      <div class="panel">
        <div class="panel-head">
          <div class="panel-title">Активные Git-ворктри (.worktrees/*)</div>
          <div class="inline-actions">
            <button class="btn btn-sm" data-action="df-task-cmd" data-cmd="task_sync">${dfIcon('refresh')} Sync с main</button>
            <button class="btn btn-sm" data-action="df-task-cmd" data-cmd="task_audit">${dfIcon('search')} Аудит ворктри</button>
            <button class="btn btn-sm btn-primary" data-action="open-new-v2-task">+ Новая задача V2</button>
          </div>
        </div>
        <div class="panel-body">
          <div class="table-wrap">
            <table class="cc-table">
              <thead><tr><th>Worktree</th><th>Ветка</th><th>HEAD</th></tr></thead>
              <tbody>
                ${(cv2.worktrees || []).map((w) => `
                  <tr>
                    <td><strong>${esc(w.name)}</strong></td>
                    <td class="mono section-sub">${esc(w.branch)}</td>
                    <td class="mono">${esc(w.headShort)}</td>
                  </tr>`).join('')}
              </tbody>
            </table>
          </div>
          ${renderStructuredResult(queue.lastDfTaskResult)}
        </div>
      </div>

      <div class="panel">
        <div class="panel-head">
          <div class="panel-title">Реестр карточек задач V2 (tasks/T-*.md)</div>
          <div class="inline-actions">
            <input class="input u-w-md" id="v2-task-search" placeholder="Поиск T-NNN..." value="${esc(state.v2TaskSearch || '')}" />
            <select class="select u-w-auto" id="v2-task-status">
              <option value="all" ${stFilter === 'all' ? 'selected' : ''}>Все статусы</option>
              <option value="in_progress" ${stFilter === 'in_progress' ? 'selected' : ''}>in_progress</option>
              <option value="done" ${stFilter === 'done' ? 'selected' : ''}>done</option>
            </select>
          </div>
        </div>
        <div class="panel-body">
          <div class="table-wrap u-scroll-y-xl">
            <table class="cc-table">
              <thead><tr><th>ID</th><th>Статус</th><th>Заголовок</th><th></th></tr></thead>
              <tbody>
                ${filtered.map((it) => `
                  <tr>
                    <td class="mono"><strong>${esc(it.taskId)}</strong></td>
                    <td>${renderStatusPill(it.status)}</td>
                    <td>${esc(it.title)}</td>
                    <td class="inline-actions">
                      <button class="btn btn-sm" data-action="read-v2-card" data-file="${esc(it.fileName)}" aria-label="Открыть карточку">${dfIcon('file')}</button>
                      <button class="btn btn-sm" data-action="df-task-packet" data-taskid="${esc(it.taskId)}">${dfIcon('folder')} Packet</button>
                    </td>
                  </tr>`).join('')}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  `;
}

registerView({
  id: 'queue-workbenches',
  render(state) {
    const queue = state.dashboard.summaries['queue-workbenches'] || {};
    const manifests = queue.manifests || [];
    const allTickets = queue.tickets || [];
    const viewMode = state.tasksViewMode || 'kanban';

    const byManifest = allTickets.filter((t) => !state.selectedManifest || t.manifestName === state.selectedManifest);
    const filteredTable = byManifest.filter((t) => {
      if (state.queueFilter === 'review') return t.status === 'READY_FOR_CROSS_VENDOR_REVIEW';
      if (state.queueFilter === 'running') return t.status === 'RUNNING';
      if (state.queueFilter === 'approved') return t.status === 'APPROVED_FOR_CANONICAL_PR' || t.status === 'MERGED';
      if (state.queueFilter === 'pending') return ['QUEUED', 'PROVISIONED', 'REWORK_REQUIRED', 'ESCALATED_TO_COORDINATOR'].includes(t.status);
      return true;
    });
    const collisions = queue.collisions || [];

    return `
      ${collisions.length > 0 ? `
        <div class="alert-item alert-warn">
          <div>
            <strong>Коллизии WriteSet между тикетами (${collisions.length})</strong> — параллельный запуск заблокирован:
            <div class="section-sub">${collisions.map((c) => `${esc(c.ticketA)} ↔ ${esc(c.ticketB)}: ${esc((c.sharedPaths || []).join(', '))}`).join(' | ')}</div>
          </div>
        </div>` : ''}

      <div class="panel">
        <div class="panel-head">
          <div class="inline-actions">
            <button class="btn btn-sm ${viewMode === 'kanban' ? 'btn-primary' : ''}" data-action="set-tasks-mode" data-mode="kanban">▤ Канбан ИИ</button>
            <button class="btn btn-sm ${viewMode === 'table' ? 'btn-primary' : ''}" data-action="set-tasks-mode" data-mode="table">☰ Таблица ИИ (${byManifest.length})</button>
            <button class="btn btn-sm ${viewMode === 'v2' ? 'btn-primary' : ''}" data-action="set-tasks-mode" data-mode="v2">⑂ Задачи V2 & Ворктри (${queue.canonicalV2?.total || 0})</button>
            <button class="btn btn-sm ${viewMode === 'viewer' ? 'btn-primary' : ''}" data-action="set-tasks-mode" data-mode="viewer">${dfIcon('bar-chart')} Project Viewer V2</button>
            ${viewMode !== 'v2' && viewMode !== 'viewer' ? `
              <select class="select u-w-auto" id="manifest-select">
                <option value="" ${!state.selectedManifest ? 'selected' : ''}>Все манифесты (${allTickets.length})</option>
                ${manifests.map((m) => `<option value="${esc(m)}" ${m === state.selectedManifest ? 'selected' : ''}>${esc(m)}</option>`).join('')}
              </select>` : ''}
          </div>
          <div class="inline-actions">
            <button class="btn btn-sm btn-primary" data-action="open-create-ai-ticket">+ Поставить задачу ИИ</button>
            <button class="btn btn-sm" data-action="open-new-v2-task">+ Ворктри V2 (df task new)</button>
          </div>
        </div>

        <div class="panel-body">
          ${viewMode === 'kanban' ? renderKanbanBoard(byManifest) : ''}
          ${viewMode === 'v2' ? renderCanonicalV2TasksView(queue, state) : ''}
          ${viewMode === 'viewer' ? renderProjectViewerBridgePanel(state.dashboard.summaries['mission-control']?.projectViewer, { compact: false }) : ''}
          ${viewMode === 'table' ? `
            <div class="inline-actions u-mb-1">
              ${['all', 'running', 'review', 'pending', 'approved'].map((f) => `
                <button class="btn btn-sm ${state.queueFilter === f ? 'btn-primary' : ''}" data-action="set-queue-filter" data-filter="${f}">
                  ${f === 'all' ? 'Все' : f === 'running' ? 'В работе' : f === 'review' ? 'На ревью' : f === 'pending' ? 'Ожидают' : 'Готово'}
                </button>`).join('')}
            </div>
            <div class="table-wrap">
              <table class="cc-table">
                <thead><tr><th>Тикет</th><th>Приор. / Репо</th><th>Статус</th><th>Агент / Модель</th><th>Попытки / Время</th><th>WriteSet</th><th></th></tr></thead>
                <tbody>
                  ${filteredTable.map((t) => `
                    <tr>
                      <td><strong>${esc(t.id)}</strong><div class="section-sub">${esc(t.title)}</div></td>
                      <td><span class="pill">${esc(t.priority)}</span> <span class="pill">${esc(t.repo || '—')}</span></td>
                      <td>${renderStatusPill(t.status)}</td>
                      <td class="section-sub">${esc(t.assignedAgent)}<div class="mono">${esc(t.model || 'default')}</div></td>
                      <td class="mono section-sub">${t.attemptsUsed || 0} · ${t.durationMinutes ? `${t.durationMinutes}м` : '—'}</td>
                      <td class="section-sub">${(t.writeSet || []).length} ф.</td>
                      <td><button class="btn btn-sm btn-primary" data-action="inspect-ticket" data-ticket="${esc(t.id)}">Инспектор</button></td>
                    </tr>`).join('')}
                </tbody>
              </table>
            </div>` : ''}
        </div>
      </div>
    `;
  },
});

registerView({
  id: 'logs-scoreboard',
  render(state) {
    const ls = state.dashboard.summaries['logs-scoreboard'] || {};
    const jobs = ls.jobs || [];
    const files = ls.logFiles || [];
    const agents = ls.scoreboard?.agents || [];
    const audit = ls.operatorAudit || [];

    const lines = String(state.logContent || '').split(/\r?\n/);
    const filteredLines = lines.filter((ln) => {
      if (state.logFilter !== 'ALL') {
        if (state.logFilter === 'FAIL' && !/\b(FAIL|ERROR|EXCEPTION)\b/i.test(ln)) return false;
        if (state.logFilter === 'WARN' && !/\b(WARN|WARNING)\b/i.test(ln)) return false;
        if (state.logFilter === 'PASS' && !/\b(PASS|OK|SUCCESS|APPROVE)\b/i.test(ln)) return false;
      }
      if (state.logSearch && !ln.toLowerCase().includes(state.logSearch.toLowerCase())) return false;
      return true;
    });

    const coloredHtml = filteredLines.length > 0 && state.logContent
      ? filteredLines.map((ln) => {
          const cls = /\b(FAIL|ERROR)\b/i.test(ln) ? 'log-line-fail' : /\b(WARN|WARNING)\b/i.test(ln) ? 'log-line-warn' : /\b(PASS|APPROVE|SUCCESS)\b/i.test(ln) ? 'log-line-pass' : '';
          return `<div class="${cls}">${esc(ln)}</div>`;
        }).join('')
      : '<div class="section-sub">Выберите живой процесс или архивный лог в списке выше.</div>';

    return `
      <div class="panel">
        <div class="panel-head">
          <div class="panel-title">Терминал логов ${state.logTitle ? `· ${esc(state.logTitle)}` : ''}</div>
          <div class="inline-actions">
            <select class="select u-max-272" id="log-source-select">
              <option value="">-- Выберите лог --</option>
              ${jobs.map((j) => `<option value="job:${esc(j.jobId)}" ${state.selectedLogSource === `job:${j.jobId}` ? 'selected' : ''}>[LIVE] ${esc(j.kind)} · ${esc(j.ticketId)} (${esc(j.status)})</option>`).join('')}
              ${files.map((f) => `<option value="file:${esc(f.name)}" ${state.selectedLogSource === `file:${f.name}` ? 'selected' : ''}>${esc(f.name)} (${Math.round(f.sizeBytes / 1024)} KB)</option>`).join('')}
            </select>
            <input class="input u-w-md" id="log-search-input" placeholder="Фильтр текста..." value="${esc(state.logSearch)}" />
            ${['ALL', 'FAIL', 'WARN', 'PASS'].map((f) => `<button class="btn btn-sm ${state.logFilter === f ? 'btn-primary' : ''}" data-action="set-log-filter" data-filter="${f}">${f}</button>`).join('')}
          </div>
        </div>
        <div class="panel-body"><div class="log-viewer" id="main-log-viewer">${coloredHtml}</div></div>
      </div>

      <div class="split-2">
        <div class="panel">
          <div class="panel-head"><div class="panel-title">Байесовский рейтинг калибровки ИИ (Scoreboard)</div></div>
          <div class="panel-body">
            <div class="table-wrap">
              <table class="cc-table">
                <thead><tr><th>Агент</th><th>Score</th><th>Статус</th><th>Прогонов</th><th>FirstPass</th><th>Ср. мин</th></tr></thead>
                <tbody>
                  ${agents.map((a) => {
                    const runs = a.stats?.runs || 0;
                    const fp = runs > 0 ? `${Math.round(((a.stats?.firstPass || 0) / runs) * 100)}%` : 'n/a';
                    return `<tr><td><strong>${esc(a.id)}</strong></td><td class="mono"><strong>${esc(a.compositeScore)}</strong></td><td>${renderStatusPill(a.calibrationStatus)}</td><td class="mono">${runs}</td><td class="mono">${fp}</td><td class="mono">${esc(a.stats?.avgMinutes ?? 0)}</td></tr>`;
                  }).join('')}
                </tbody>
              </table>
            </div>
          </div>
        </div>

        <div class="panel">
          <div class="panel-head"><div class="panel-title">Журнал аудита оператора</div></div>
          <div class="panel-body">
            <div class="table-wrap u-scroll-y-md">
              <table class="cc-table">
                <thead><tr><th>Время UTC</th><th>Действие</th><th>Цель</th><th>Детали</th></tr></thead>
                <tbody>
                  ${audit.slice(0, 30).map((e) => `
                    <tr><td class="mono section-sub">${esc(String(e.timestampUtc || '').slice(11, 19))}</td><td><span class="pill">${esc(e.action)}</span></td><td class="mono">${esc(e.target)}</td><td class="section-sub">${esc(e.summary)}</td></tr>
                  `).join('')}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </div>
    `;
  },
});

registerView({
  id: 'pr-release-gate',
  render(state) {
    const prs = state.dashboard.summaries['pr-release-gate'] || {};
    const repos = prs.repos || [];
    const caps = state.hostCaps || {};
    const rm = prs.runnerManager || {};
    const safety = rm.safety || null;
    const strategy = rm.strategy || null;
    const inv = rm.runners || null;
    const safetyBadge = !safety
      ? '<span class="pill">Не проверялся</span>'
      : safety.allowed
        ? `<span class="pill pill-ok">${esc(safety.code)}</span>`
        : `<span class="pill pill-danger">${esc(safety.code)}</span>`;
    const modeBadge = strategy ? `<span class="pill pill-info">${esc(strategy.mode)}</span>` : '';
    const planBadge = rm.githubPlan ? `<span class="pill">plan: ${esc(rm.githubPlan)}</span>` : '';

    return `
      <div class="panel">
        <div class="panel-head">
          <div class="panel-title">Выходной шлюз PR & GitHub Hosted CI (V2 + Knowledge_Base)</div>
          <div class="inline-actions">
            <button class="btn btn-sm btn-primary" data-action="refresh-prs">${dfIcon('refresh')} Обновить статус GitHub</button>
            <button class="btn btn-sm" data-action="copy-batch-summary">${dfIcon('clipboard-check')} Копировать батч-сводку</button>
            ${caps.message ? `<button class="btn btn-sm btn-ok" data-action="send-batch-coordinator">${dfIcon('message')} В чат Координатору</button>` : ''}
          </div>
        </div>
        <div class="panel-body">
          ${repos.length === 0 ? '<div class="section-sub">Нажмите «Обновить статус GitHub», чтобы запросить открытые Pull Requests обоих репозиториев.</div>' : ''}
          ${repos.map((r) => `
            <div class="panel">
              <div class="panel-head">
                <div class="panel-title">${esc(r.repoLabel)} (${(r.prs || []).length} открытых)</div>
                ${r.error ? `<span class="pill pill-danger">${esc(r.error)}</span>` : '<span class="pill pill-ok">GitHub Synced</span>'}
              </div>
              <div class="panel-body">
                ${(r.prs || []).length === 0 ? '<div class="section-sub">Открытых PR нет.</div>' : `
                  <div class="table-wrap">
                    <table class="cc-table">
                      <thead><tr><th>PR</th><th>Ветка и Заголовок</th><th>Hosted CI</th><th>Merge State</th><th>Готовность</th><th></th></tr></thead>
                      <tbody>
                        ${r.prs.map((p) => `
                          <tr>
                            <td class="mono"><strong>#${p.number}</strong></td>
                            <td><strong>${esc(p.title)}</strong><div class="section-sub mono">${esc(p.headRefName)}</div></td>
                            <td>${renderStatusPill(p.ciStatus)}</td>
                            <td>${renderStatusPill(p.mergeStateStatus)}</td>
                            <td>${p.readyToSquashMerge ? '<span class="pill pill-ok">ГОТОВ К СЛИЯНИЮ</span>' : '<span class="pill">Ожидание</span>'}</td>
                            <td>${caps.openLinks ? `<button class="btn btn-sm" data-action="open-link" data-url="${esc(p.url)}">GitHub ↗</button>` : ''}</td>
                          </tr>`).join('')}
                      </tbody>
                    </table>
                  </div>`}
              </div>
            </div>`).join('')}
        </div>
      </div>

      <div class="panel u-mt-1">
        <div class="panel-head">
          <div class="panel-title">Адаптивный CI & On-Demand Runner (Private Guard)</div>
          <div class="inline-actions">
            ${safetyBadge}
            ${modeBadge}
            ${planBadge}
          </div>
        </div>
        <div class="panel-body">
          <div class="inline-actions">
            <input id="runner-repo-slug" class="input input-sm mono" type="text" aria-label="GitHub репозиторий owner/repo" placeholder="owner/private-repo" value="${esc(rm.repoSlug || '')}">
            <button type="button" class="btn btn-sm" data-action="runner-check-status">${dfIcon('search')} Проверить план и раннер</button>
            <button type="button" class="btn btn-sm btn-primary" data-action="runner-drain">${dfIcon('play')} Запустить drain</button>
          </div>
          ${strategy ? `<div class="section-sub u-mt-1">${esc(strategy.summary)}</div>` : '<div class="section-sub u-mt-1">Проверьте репозиторий, чтобы автоматически выбрать cloud-public, cloud-lean или hybrid-private (self-hosted разрешён строго для PRIVATE).</div>'}
          ${inv ? `<div class="section-sub mono u-mt-1">Раннеры: всего ${esc(inv.total)} · online ${esc(inv.online)} · offline ${esc(inv.offline)} · busy ${esc(inv.busy)}</div>` : ''}
          ${rm.error ? `<div class="section-sub u-mt-1"><span class="pill pill-danger">${esc(rm.error)}</span></div>` : ''}
        </div>
      </div>
    `;
  },
});
