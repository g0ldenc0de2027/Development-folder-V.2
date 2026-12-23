import { esc } from '../components.mjs';

import { renderSkillsRules, taskContextHtml } from './skills-rules.mjs';

export const OPERATOR_SCREENS = Object.freeze([
  { id: 'today', label: 'Сегодня', title: 'Сегодня: главный блокер и риски' },
  { id: 'task', label: 'Задача', title: 'Задача: диалог, результат и стоимость' },
  { id: 'decision', label: 'Решение', title: 'Решение: последствия и явные действия' },
  { id: 'verify', label: 'Проверка и сдача', title: 'Проверка и сдача: требования и G6/G9/G10' },
  { id: 'skills-rules', label: 'SKILLS and RULES', title: 'Навыки и правила DF' },
  { id: 'live', label: 'После выпуска', title: 'После выпуска: версия, бэкап и инциденты' },
]);

function activeScreenObj(screenId) {
  return OPERATOR_SCREENS.find((s) => s.id === screenId) || OPERATOR_SCREENS[0];
}

function summarizeBlockers(dashboard) {
  const alerts = Array.isArray(dashboard?.alerts) ? dashboard.alerts : [];
  const tickets = Array.isArray(dashboard?.summaries?.['queue-workbenches']?.tickets)
    ? dashboard.summaries['queue-workbenches'].tickets
    : [];
  const blockingTicket = tickets.find((t) => t.status === 'NEEDS_OWNER' || t.status === 'RECONCILING_UNKNOWN' || t.effectState === 'UNKNOWN_EFFECT');
  if (blockingTicket) {
    return {
      title: `Требуется решение по задаче ${blockingTicket.id || blockingTicket.ticketId}`,
      detail: blockingTicket.title || blockingTicket.lastDiagnostics || 'Статус требует подтверждения владельца.',
      severity: 'warn',
    };
  }
  if (alerts.length > 0) {
    return {
      title: alerts[0].title || alerts[0].code || 'Активное предупреждение',
      detail: alerts[0].message || 'Проверьте детали в разделе диагностики.',
      severity: alerts[0].severity || 'warn',
    };
  }
  return null;
}

function renderTodayScreen(dashboard) {
  const topBlocker = summarizeBlockers(dashboard);
  const pa = dashboard?.summaries?.['project-analytics'] || {};
  const projects = Array.isArray(pa.projects) ? pa.projects : [];
  const needDecision = projects.filter((p) => (p.riskFlags || []).length > 0 || p.weightedProgress?.status === 'AT_RISK');

  return `
    <div class="panel" data-operator-panel="today">
      <div class="panel-head"><div class="panel-title">Главный блокер</div></div>
      <div class="panel-body">
        ${topBlocker
          ? `<div class="alert-item alert-${esc(topBlocker.severity)}"><strong>${esc(topBlocker.title)}</strong><div class="section-sub">${esc(topBlocker.detail)}</div></div>`
          : '<div class="section-sub">Открытых блокеров не зафиксировано (не требует немедленного вмешательства).</div>'}
      </div>
    </div>
    <div class="panel">
      <div class="panel-head">
        <div class="panel-title">Проекты и задачи (${projects.length})</div>
        <span class="pill pill-info">Требует решения: ${needDecision.length}</span>
      </div>
      <div class="panel-body">
        ${projects.length > 0
          ? projects.slice(0, 8).map((p) => `<div class="alert-item"><strong>${esc(p.name || p.id)}</strong> <span class="pill">${esc(p.weightedProgress?.percent != null ? `${p.weightedProgress.percent}%` : 'Не измерено')}</span></div>`).join('')
          : '<div class="section-sub">Активных проектов в снимке нет.</div>'}
      </div>
    </div>`;
}

function renderTaskScreen(dashboard, state) {
  const tickets = Array.isArray(dashboard?.summaries?.['queue-workbenches']?.tickets)
    ? dashboard.summaries['queue-workbenches'].tickets
    : [];
  const selected = tickets[0] || null;
  const draft = typeof state?.operatorDraft === 'string' ? state.operatorDraft : '';
  return `
    <div class="panel" data-operator-panel="task">
      <div class="panel-head"><div class="panel-title">Рабочий диалог и постановка</div></div>
      <div class="panel-body" style="display:grid;grid-template-columns:1fr minmax(220px,300px);gap:12px;">
        <div>
          <label class="section-sub" for="operator-task-draft">Черновик задачи (сохраняется при переключении вкладок и рестарте)</label>
          <textarea id="operator-task-draft" class="input" rows="5" style="width:100%;margin-top:6px;" data-action="operator-draft-input" placeholder="Опишите ожидаемый результат своими словами...">${esc(draft)}</textarea>
          ${taskContextHtml(state)}
          <button type="button" class="btn btn-primary" data-action="prepare-operator-ticket">Подготовить задание для ИИ</button>
          <div class="inline-actions" style="margin-top:8px;">
            <button type="button" class="btn btn-sm btn-primary" data-action="set-operator-screen" data-screen="decision">Перейти к выбору решения</button>
          </div>
        </div>
        <div class="sub-box">
          <div><strong>Контекст задачи</strong></div>
          <div class="section-sub" style="margin-top:4px;">Активная задача: ${esc(selected ? `${selected.id}: ${selected.title}` : 'Не выбрана')}</div>
          <div class="section-sub">Стоимость / длительность: ${esc(selected?.durationMinutes != null ? `${selected.durationMinutes} мин` : 'Не измерено')}</div>
          <div class="section-sub">Источник истины: ${esc(selected?.provenance || 'Unknown')}</div>
        </div>
      </div>
    </div>`;
}

function renderDecisionScreen(dashboard, state) {
  const ev = state?.evidenceReadModel || dashboard?.summaries?.['operator-desk']?.evidenceReadModel || null;
  const reqSummary = ev ? `Проверено требований: ${ev.counts?.executedPass ?? 0}/${ev.counts?.defined ?? 0}` : 'Сводка доказательств не загружена';
  return `
    <div class="panel" data-operator-panel="decision">
      <div class="panel-head"><div class="panel-title">Утверждение конкретного действия</div></div>
      <div class="panel-body">
        <div class="sub-box">
          <div><strong>Параметры решения</strong></div>
          <div class="section-sub">Канал данных: локальная среда DF (без авто-публикации во внешние сервисы).</div>
          <div class="section-sub">Основание: ${esc(reqSummary)}</div>
          <div class="section-sub">Возврат: допустим откат через сохранённую копию до публикации пакета.</div>
        </div>
        <div class="inline-actions" style="margin-top:10px;flex-wrap:wrap;gap:8px;">
          <button type="button" class="btn btn-sm" data-action="set-operator-screen" data-screen="task">Уточнить постановку</button>
          <button type="button" class="btn btn-sm btn-info" data-action="set-operator-screen" data-screen="verify">Согласовать срез ТЗ (G4)</button>
          <button type="button" class="btn btn-sm btn-primary" data-action="set-operator-screen" data-screen="verify">Разрешить передачу пакета (G9)</button>
        </div>
      </div>
    </div>`;
}

function renderVerifyScreen(dashboard, state) {
  const ev = state?.evidenceReadModel || dashboard?.summaries?.['operator-desk']?.evidenceReadModel || null;
  const rows = Array.isArray(ev?.rows) ? ev.rows : [];
  const gs = ev?.gateStatus || {};
  return `
    <div class="panel" data-operator-panel="verify">
      <div class="panel-head">
        <div class="panel-title">Проверка и сдача (G6 ≠ G9 ≠ G10)</div>
        <div class="inline-actions">
          <span class="pill ${gs.g9Authorized ? 'pill-ok' : 'pill-warn'}">G9 Выдача: ${gs.g9Authorized ? 'Разрешена' : 'Ожидается'}</span>
          <span class="pill ${gs.g10Accepted ? 'pill-ok' : ''}">G10 Заказчик: ${gs.g10Accepted ? 'Принято' : 'Ожидает приёмки'}</span>
        </div>
      </div>
      <div class="panel-body">
        ${ev ? `
          <div class="section-sub" style="margin-bottom:8px;">Определено: ${esc(ev.counts.defined)} · Связано: ${esc(ev.counts.linked)} · Пройдено: ${esc(ev.counts.executedPass)} · Устарело SHA: ${esc(ev.counts.staleCount)} · Конфликты: ${esc(ev.counts.conflictCount)}</div>
          <table class="cc-table">
            <thead><tr><th>Требование</th><th>Связь</th><th>Выполнение</th><th>Статус</th><th>Следующий шаг</th></tr></thead>
            <tbody>
              ${rows.map((r) => `<tr><td class="mono">${esc(r.requirement)}</td><td>${r.scenarioLinked ? 'Да' : 'Нет'}</td><td>${esc(r.execution)}</td><td>${esc(r.decision)}</td><td>${esc(r.nextAction)}</td></tr>`).join('')}
            </tbody>
          </table>` : '<div class="section-sub">Подключите локальный срез проекта, чтобы рассчитать матрицу доказательств.</div>'}
      </div>
    </div>`;
}

function renderLiveScreen(dashboard) {
  const bh = dashboard?.summaries?.['backup-handover'] || {};
  const lastDrill = bh.lastDrillStatus || bh.integrity || null;
  const rtoMs = bh.lastRtoMs ?? null;
  const snapTxt = bh.snapshotMatch === false ? ` · Расхожд.: ${bh.rpoMismatchCount ?? '?'}` : (bh.snapshotMatch === true ? ' · Снимок: ok' : '');
  return `
    <div class="panel" data-operator-panel="live">
      <div class="panel-head"><div class="panel-title">После выпуска и восстановление</div></div>
      <div class="panel-body">
        <div class="kpi-grid">
          <div class="kpi-card"><div class="kpi-label">Версия среды</div><div class="kpi-value">${esc(dashboard?.version || 'Не измерено')}</div></div>
          <div class="kpi-card"><div class="kpi-label">Последнее учение DR</div><div class="kpi-value">${esc(lastDrill || 'Не проводилось')}</div><div class="kpi-sub">RTO: ${esc(rtoMs != null ? `${rtoMs} мс` : 'Не измерено')}${esc(snapTxt)}</div></div>
          <div class="kpi-card"><div class="kpi-label">Следующий шаг</div><div class="kpi-sub">${lastDrill === 'pass' && bh.snapshotMatch !== false ? 'Регулярная сверка по расписанию' : 'Выполнить df backup drill в изолированном каталоге'}</div></div>
        </div>
      </div>
    </div>`;
}

export function renderOperatorWorkbench(dashboard = {}, state = {}) {
  const active = activeScreenObj(state?.operatorScreen);
  let body = '';
  if (active.id === 'today') body = renderTodayScreen(dashboard);
  else if (active.id === 'task') body = renderTaskScreen(dashboard, state);
  else if (active.id === 'decision') body = renderDecisionScreen(dashboard, state);
  else if (active.id === 'verify') body = renderVerifyScreen(dashboard, state);
  else if (active.id === 'skills-rules') body = renderSkillsRules(state);
  else body = renderLiveScreen(dashboard);

  return `
    <section id="operator-workbench" aria-label="Единое окно оператора DF">
      <div class="panel" style="margin-bottom:10px;">
        <div class="panel-head" style="justify-content:space-between;flex-wrap:wrap;gap:8px;">
          <div>
            <div class="panel-title">Режим оператора · ${esc(active.title)}</div>
            <div class="section-sub" id="operator-live-status" aria-live="polite">Активный экран: ${esc(active.label)}</div>
          </div>
          <div role="tablist" aria-label="Экраны оператора" class="inline-actions" style="flex-wrap:wrap;gap:6px;">
            ${OPERATOR_SCREENS.map((s) => `
              <button type="button" role="tab" id="op-tab-${esc(s.id)}" aria-selected="${s.id === active.id ? 'true' : 'false'}" class="btn btn-sm ${s.id === active.id ? 'btn-primary' : ''}" data-action="set-operator-screen" data-screen="${esc(s.id)}">${esc(s.label)}</button>`).join('')}
          </div>
        </div>
      </div>
      ${body}
    </section>`;
}
