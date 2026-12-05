import { esc, renderStatusPill } from '../components.mjs';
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
      <div class="drawer" onclick="event.stopPropagation()">
        <div class="drawer-head">
          <div>
            <strong>${esc(t.id)}</strong> · ${renderStatusPill(t.status)}
            <div class="section-sub">${esc(t.title)}</div>
          </div>
          <button class="btn btn-sm" data-action="close-drawer">✕</button>
        </div>
        <div class="drawer-body">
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
                <button class="btn btn-sm" data-action="ticket-cmd" data-cmd="provision" data-ticket="${esc(t.id)}">📦 Provision</button>
                <button class="btn btn-sm btn-primary" data-action="ticket-cmd" data-cmd="run" data-ticket="${esc(t.id)}">▶ Запустить</button>
                <button class="btn btn-sm" data-action="ticket-cmd" data-cmd="audit" data-ticket="${esc(t.id)}">🔍 Audit</button>
                <button class="btn btn-sm btn-ok" data-action="ticket-cmd" data-cmd="approve" data-ticket="${esc(t.id)}">✓ Approve</button>
                <button class="btn btn-sm btn-danger" data-action="ticket-cmd" data-cmd="request_changes" data-ticket="${esc(t.id)}">↺ Доработка</button>
              </div>
            </div>
          </div>

          <div class="inline-actions">
            <button class="btn btn-sm" data-action="read-ticket-artifact" data-kind="hand-in-report" data-ticket="${esc(t.id)}" ${t.handInReportReady ? '' : 'disabled'}>📄 HAND-IN-REPORT</button>
            <button class="btn btn-sm" data-action="read-ticket-artifact" data-kind="git-diff" data-ticket="${esc(t.id)}" ${t.workbenchProvisioned ? '' : 'disabled'}>± git diff</button>
            ${t.reportPath ? `<button class="btn btn-sm" data-action="open-ide-file" data-path="${esc(t.reportPath)}">📂 Вкладка IDE</button>` : ''}
            ${caps.message ? `<button class="btn btn-sm" data-action="ask-coordinator-ticket" data-ticket="${esc(t.id)}">💬 Координатору</button>` : ''}
          </div>

          ${t.lastDiagnostics ? `<div class="log-viewer">${esc(t.lastDiagnostics)}</div>` : ''}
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
    const filtered = allTickets.filter((t) => {
      if (state.selectedManifest && t.manifestName !== state.selectedManifest) return false;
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
            <div class="section-sub">${collisions.map((c) => `${c.ticketA} ↔ ${c.ticketB}: ${c.sharedPaths.join(', ')}`).join(' | ')}</div>
          </div>
        </div>` : ''}

      <div class="panel">
        <div class="panel-head">
          <div class="inline-actions">
            <div class="panel-title">Очередь манифестов и воркбенчи</div>
            <select class="select" style="width:auto;" id="manifest-select">
              <option value="" ${!state.selectedManifest ? 'selected' : ''}>Все манифесты (${allTickets.length})</option>
              ${manifests.map((m) => `<option value="${esc(m)}" ${m === state.selectedManifest ? 'selected' : ''}>${esc(m)}</option>`).join('')}
            </select>
          </div>
          <div class="inline-actions">
            ${['all', 'running', 'review', 'pending', 'approved'].map((f) => `
              <button class="btn btn-sm ${state.queueFilter === f ? 'btn-primary' : ''}" data-action="set-queue-filter" data-filter="${f}">
                ${f === 'all' ? 'Все' : f === 'running' ? 'В работе' : f === 'review' ? 'На ревью' : f === 'pending' ? 'Ожидают' : 'Готово'}
              </button>`).join('')}
          </div>
        </div>
        <div class="panel-body">
          <div class="table-wrap">
            <table class="cc-table">
              <thead><tr><th>Тикет</th><th>Приор. / Репо</th><th>Статус</th><th>Агент / Модель</th><th>Попытки / Время</th><th>WriteSet</th><th></th></tr></thead>
              <tbody>
                ${filtered.map((t) => `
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
          </div>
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
            <select class="select" style="width:auto;max-width:270px;" id="log-source-select">
              <option value="">-- Выберите лог --</option>
              ${jobs.map((j) => `<option value="job:${esc(j.jobId)}" ${state.selectedLogSource === `job:${j.jobId}` ? 'selected' : ''}>[LIVE] ${esc(j.kind)} · ${esc(j.ticketId)} (${esc(j.status)})</option>`).join('')}
              ${files.map((f) => `<option value="file:${esc(f.name)}" ${state.selectedLogSource === `file:${f.name}` ? 'selected' : ''}>${esc(f.name)} (${Math.round(f.sizeBytes / 1024)} KB)</option>`).join('')}
            </select>
            <input class="input" style="width:150px;" id="log-search-input" placeholder="Фильтр текста..." value="${esc(state.logSearch)}" />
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
            <div class="table-wrap" style="max-height:250px;overflow-y:auto;">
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

    return `
      <div class="panel">
        <div class="panel-head">
          <div class="panel-title">Выходной шлюз PR & GitHub Hosted CI (V2 + Knowledge_Base)</div>
          <div class="inline-actions">
            <button class="btn btn-sm btn-primary" data-action="refresh-prs">🔄 Обновить статус GitHub</button>
            <button class="btn btn-sm" data-action="copy-batch-summary">📋 Копировать батч-сводку</button>
            ${caps.message ? `<button class="btn btn-sm btn-ok" data-action="send-batch-coordinator">💬 В чат Координатору</button>` : ''}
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
    `;
  },
});
