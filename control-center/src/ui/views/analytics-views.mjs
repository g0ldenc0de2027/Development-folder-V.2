import {
  esc,
  fmtCompact,
  fmtNum,
  fmtUsd,
  renderStatusPill,
} from '../components.mjs';
import { registerView } from './registry.mjs';

function fmtRub(n) {
  const num = Number(n);
  if (!Number.isFinite(num)) return '—';
  return `${Math.round(num).toLocaleString('ru-RU')} ₽`;
}

function fmtUsdOrDash(n) {
  const num = Number(n);
  if (!Number.isFinite(num)) return '—';
  return num.toLocaleString('ru-RU', { style: 'currency', currency: 'USD', maximumFractionDigits: 2 });
}

export function getSelectedAnalyticsProject(state) {
  const pa = state?.dashboard?.summaries?.['project-analytics'] || {};
  const projects = Array.isArray(pa.projects) ? pa.projects : [];
  if (projects.length === 0) return null;
  const sel = String(state.selectedAnalyticsProjectId || '');
  return projects.find((p) => p.id === sel) || projects[0];
}

function renderAnalyticsHeaderBanner(pa, project, syncing) {
  if (!pa.configured) {
    return `
      <div class="alert-item alert-warn">
        <div>
          <strong>Реестр проекта (project-viewer-v2-registry.json) не найден или devFolderRoot не настроен.</strong>
          <div class="section-sub">Укажите <code>devFolderRoot</code> при установке плагина или создайте <code>project-viewer-v2-registry.json</code> в корне папки разработки.</div>
        </div>
      </div>`;
  }

  if (!project) {
    return `
      <div class="panel">
        <div class="panel-body">
          <div class="inline-actions" style="justify-content:space-between;">
            <div>
              <div class="panel-title">Подключение к расчётному движку проекта (ProjectProgress / Forecast / Cost / Velocity)</div>
              <div class="section-sub">${syncing ? 'Загружаю живые данные сроков, бюджета ₽/$ и темпа из реестра...' : 'Нажмите кнопку справа, чтобы загрузить живой срез сроков, стоимости ₽/$ и темпа разработки прямо в Control Center.'}</div>
            </div>
            <button class="btn btn-sm btn-primary" data-action="analytics-sync" ${syncing ? 'disabled' : ''}>
              ${syncing ? '⏳ Загрузка...' : '⚡ Загрузить данные проекта'}
            </button>
          </div>
          ${pa.lastError ? `<div class="alert-item alert-danger">${esc(pa.lastError)}</div>` : ''}
        </div>
      </div>`;
  }

  const studio = pa.studio || {};
  return `
    <div class="panel">
      <div class="panel-head">
        <div class="inline-actions">
          <span class="panel-title">📁 ${esc(project.name)}</span>
          <span class="pill pill-ok">LIVE · :${esc(pa.port || 8765)}</span>
          ${studio.studioVersion ? `<span class="pill pill-info">Studio v${esc(studio.studioVersion)}</span>` : ''}
          ${project.stale ? '<span class="pill pill-warn">STALE</span>' : ''}
        </div>
        <div class="inline-actions">
          <button class="btn btn-sm btn-primary" data-action="analytics-sync" data-refresh="1" ${syncing ? 'disabled' : ''}>
            ${syncing ? '⏳ Пересчёт...' : '↻ Пересчитать данные проекта'}
          </button>
        </div>
      </div>
      <div class="panel-body">
        <div class="chips-row">
          ${(project.sources || []).map((s) => `<span class="pill ${s.error ? 'pill-danger' : 'pill-ok'}">${esc(s.label)}: ${s.error ? esc(s.error) : 'OK'}</span>`).join('')}
          ${project.queue ? `<span class="pill ${project.queue.stale ? 'pill-warn' : 'pill-ok'}">Очередь ${esc(project.queue.id)}: ${project.queue.stale ? 'stale' : 'актуальна'}</span>` : ''}
          ${project.evidence ? `<span class="pill">Evidence: ${esc(project.evidence.state)}</span>` : ''}
          ${project.journal ? `<span class="pill">Журнал решений: ${esc(project.journal.state)}</span>` : ''}
        </div>
      </div>
    </div>`;
}

function renderHourlyChartSvg(hourly = []) {
  if (!Array.isArray(hourly) || hourly.length === 0) {
    return '<div class="section-sub">Почасовая серия ещё не загружена (выберите окно 24h или 7d).</div>';
  }
  const maxVal = Math.max(1, ...hourly.map((h) => Number(h.prs || h.commits || 0)));
  const w = 680;
  const height = 135;
  const barW = Math.max(8, Math.floor((w - 20) / Math.max(hourly.length, 1)) - 4);
  const bars = hourly.map((h, idx) => {
    const val = Number(h.prs || h.commits || 0);
    const barH = Math.max(2, Math.round((val / maxVal) * 90));
    const x = 10 + idx * (barW + 4);
    const y = 102 - barH;
    const lbl = esc(String(h.label || h.hour || idx).slice(-5));
    return `
      <g>
        <rect class="chart-bar" x="${x}" y="${y}" width="${barW}" height="${barH}" rx="3" fill="#38bdf8" opacity="0.88">
          <title>${lbl}: ${val} PR / ${Number(h.commits || 0)} комм.</title>
        </rect>
        ${idx % 2 === 0 ? `<text x="${x + barW / 2}" y="120" text-anchor="middle" fill="#94a3b8" font-size="9">${lbl}</text>` : ''}
      </g>`;
  }).join('');
  return `<div class="chart-wrap"><svg class="chart-svg" viewBox="0 0 ${w} ${height}">${bars}</svg></div>`;
}

registerView({
  id: 'project-progress',
  render(state) {
    const pa = state.dashboard?.summaries?.['project-analytics'] || {};
    const project = getSelectedAnalyticsProject(state);
    const syncing = Boolean(state.analyticsSyncing);

    const header = renderAnalyticsHeaderBanner(pa, project, syncing);
    if (!project) return header;

    const tc = project.taskCounts || {};
    const wp = project.weightedProgress || {};
    const df = project.dateForecast || {};
    const tl = project.timeline || {};
    const stages = Array.isArray(tl.stages) ? tl.stages : [];
    const days = Number(state.analyticsPeriodDays || 7);
    const periodData = pa.periodByKey?.[`${project.id}:${days}`] || null;
    const sdd = pa.sddByProject?.[project.id] || null;

    const pctTasks = tc.total > 0 ? Math.round((tc.completed / tc.total) * 100) : 0;
    const pctWeighted = wp.percent !== null && wp.percent !== undefined ? wp.percent : null;
    const etaText = df.completedAt
      ? `Завершено ${df.completedAt}`
      : (df.medianDate || df.expectedDate || df.state || '—');

    const filter = String(state.analyticsTaskFilter || 'all');
    const q = String(state.analyticsTaskSearch || '').trim().toLowerCase();
    const filteredTasks = (project.tasks || []).filter((t) => {
      const sLow = String(t.status || '').toLowerCase();
      if (filter === 'completed' && !['done', 'merged', 'completed', 'завершено'].includes(sLow)) return false;
      if (filter === 'inWork' && !['in_progress', 'в работе', 'working'].includes(sLow)) return false;
      if (filter === 'review' && !['review', 'acceptance', 'ревью', 'приёмка'].includes(sLow)) return false;
      if (filter === 'blockers' && !t.blocker) return false;
      if (filter === 'actions' && !t.actionRequired) return false;
      if (q && !`${t.id} ${t.title} ${t.status}`.toLowerCase().includes(q)) return false;
      return true;
    });

    const periodTotals = periodData?.report?.totals || {};

    return `
      ${header}

      <div class="kpi-grid">
        <div class="kpi-card">
          <div class="kpi-label"><span>Ход разработки</span><span class="pill pill-ok">${pctTasks}%</span></div>
          <div class="kpi-value">${fmtNum(tc.completed)} / ${fmtNum(tc.total)}</div>
          <div class="progress-track"><div class="progress-fill fill-ok" style="width:${pctTasks}%"></div></div>
          <div class="kpi-sub">В работе: ${fmtNum(tc.inWork)} · Ревью: ${fmtNum(tc.reviewAcceptance)}</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label"><span>Готовность объёма</span><span class="pill">${esc(wp.scopeVersion || wp.state || '—')}</span></div>
          <div class="kpi-value">${pctWeighted !== null ? `${pctWeighted}%` : '—'}</div>
          <div class="progress-track"><div class="progress-fill fill-ok" style="width:${pctWeighted ?? 0}%"></div></div>
          <div class="kpi-sub">Принято ${wp.acceptedCount ?? '—'} из ${wp.totalItems ?? '—'} · Осталось: ${wp.remainingWeight ?? '—'}</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label"><span>Прогноз завершения</span><span class="pill pill-info">${esc(tl.timeZone || 'UTC')}</span></div>
          <div class="kpi-value" style="font-size:15.5px;">${esc(etaText)}</div>
          <div class="kpi-sub">${df.pessimisticDate ? `Пессимист.: ${esc(df.pessimisticDate)}` : `Состояние: ${esc(df.state || '—')}`}</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label"><span>Решения и Блокеры</span>${tc.actionsRequired > 0 ? '<span class="pill pill-warn">ACTION</span>' : '<span class="pill pill-ok">OK</span>'}</div>
          <div class="kpi-value">${fmtNum(tc.actionsRequired)} / ${fmtNum(tc.blockers)}</div>
          <div class="kpi-sub">К решению: ${fmtNum(tc.actionsRequired)} · Блокеров: ${fmtNum(tc.blockers)}</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label"><span>SDD и Oracle</span>${renderStatusPill(sdd?.oracle?.status || '—')}</div>
          <div class="kpi-value" style="font-size:15px;">${esc(sdd?.lifecycle?.currentState || 'uninitialized')}</div>
          <div class="kpi-sub">Oracle: ${esc(sdd?.oracle?.scannedFiles ?? '—')} файлов · ошибок: ${esc(sdd?.oracle?.errorCount ?? 0)}</div>
        </div>
      </div>

      <div class="split-2">
        <div class="panel">
          <div class="panel-head">
            <div class="panel-title">Этапы проекта и сроки (Timeline)</div>
            <span class="section-sub">Старт: ${esc(tl.startDate || 'не задан')} · Сегодня: ${esc(tl.today || '—')}</span>
          </div>
          <div class="panel-body">
            ${stages.length > 0 ? `
              <div class="table-wrap">
                <table class="cc-table">
                  <thead><tr><th>Этап</th><th>План</th><th>Факт</th><th>Задачи</th></tr></thead>
                  <tbody>
                    ${stages.map((st) => `
                      <tr>
                        <td><strong>${esc(st.name)}</strong><div class="mono section-sub">${esc(st.id)}</div></td>
                        <td class="mono">${esc(st.plannedDate || '—')}</td>
                        <td class="mono">${esc(st.actualDate || '—')}</td>
                        <td class="mono section-sub">${esc((st.taskIds || []).join(', ') || '—')}</td>
                      </tr>`).join('')}
                  </tbody>
                </table>
              </div>` : '<div class="section-sub">Этапы в реестре timeline пока не заданы.</div>'}
          </div>
        </div>

        <div class="panel">
          <div class="panel-head">
            <div class="panel-title">Работа за период и динамика остатка</div>
            <div class="seg-group">
              ${[1, 3, 7, 30].map((d) => `<button class="seg-btn ${days === d ? 'active' : ''}" data-action="analytics-period" data-days="${d}">${d}д</button>`).join('')}
            </div>
          </div>
          <div class="panel-body">
            ${periodData ? `
              <div class="chips-row">
                <span class="pill">${esc(periodData.period?.From)} → ${esc(periodData.period?.Through)}</span>
                <span class="pill">История: ${esc(periodData.historyState || '—')}</span>
                <span class="pill">Остаток точек: ${esc((periodData.remainingWork?.points || []).length)}</span>
              </div>
              <div class="chips-row">
                ${Object.entries(periodTotals).length > 0
                  ? Object.entries(periodTotals).map(([k, v]) => `<span class="pill pill-info">${esc(k)}: ${esc(v)}</span>`).join('')
                  : '<span class="section-sub">Событий в выбранном периоде нет.</span>'}
              </div>` : '<div class="section-sub">Нажмите период (1д/3д/7д/30д) для загрузки среза истории.</div>'}
          </div>
        </div>
      </div>

      <div class="panel">
        <div class="panel-head">
          <div class="panel-title">Задачи проекта (${fmtNum(filteredTasks.length)} из ${fmtNum(project.tasks?.length || 0)})</div>
          <div class="inline-actions">
            <input class="input" style="width:200px;" id="analytics-task-search" value="${esc(state.analyticsTaskSearch || '')}" placeholder="Поиск T-NNN или заголовок..." />
          </div>
        </div>
        <div class="panel-body">
          <div class="seg-group">
            ${[
              ['all', `Все (${project.tasks?.length || 0})`],
              ['completed', `Завершено (${tc.completed || 0})`],
              ['inWork', `В работе (${tc.inWork || 0})`],
              ['review', `Ревью (${tc.reviewAcceptance || 0})`],
              ['blockers', `Блокеры (${tc.blockers || 0})`],
              ['actions', `К решению (${tc.actionsRequired || 0})`],
            ].map(([k, lbl]) => `<button class="seg-btn ${filter === k ? 'active' : ''}" data-action="analytics-task-filter" data-filter="${k}">${esc(lbl)}</button>`).join('')}
          </div>
          <div class="table-wrap" style="max-height:360px;overflow:auto;">
            <table class="cc-table">
              <thead><tr><th>ID</th><th>Задача</th><th>Статус</th><th>Очередь / Действие</th><th></th></tr></thead>
              <tbody>
                ${filteredTasks.slice(0, 80).map((t) => `
                  <tr>
                    <td class="mono"><strong>${esc(t.id)}</strong></td>
                    <td>${esc(t.title)}</td>
                    <td>${renderStatusPill(t.status)}</td>
                    <td class="section-sub">${t.actionRequired ? `<span class="pill pill-warn">${esc(t.actionText || t.actionReason || 'Требует решения')}</span>` : `${t.assignmentsCount || 0} привяз.`}</td>
                    <td>${t.hash ? `<button class="btn btn-sm" data-action="analytics-open-card" data-project="${esc(project.id)}" data-task="${esc(t.id)}" data-hash="${esc(t.hash)}">📄 Карточка</button>` : ''}</td>
                  </tr>`).join('') || '<tr><td colspan="5" class="section-sub">Нет задач по фильтру</td></tr>'}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    `;
  },
});

registerView({
  id: 'project-cost',
  render(state) {
    const pa = state.dashboard?.summaries?.['project-analytics'] || {};
    const usage = state.dashboard?.summaries?.['usage-economics'] || {};
    const project = getSelectedAnalyticsProject(state);
    const syncing = Boolean(state.analyticsSyncing);

    const header = renderAnalyticsHeaderBanner(pa, project, syncing);
    if (!project) return header;

    const cost = project.cost || {};
    const v = cost.values || {};
    const ex = cost.exchange || {};
    const fx = ex.forecast || ex.plan || null;

    const usageTotals = usage.totals || {};

    return `
      ${header}

      <div class="kpi-grid">
        <div class="kpi-card">
          <div class="kpi-label"><span>Подтверждённый труд</span><span class="pill pill-ok">Труд</span></div>
          <div class="kpi-value">${fmtRub(v.confirmedLaborRub)}</div>
          <div class="kpi-sub">Ставка: ${v.rateRub ? `${fmtNum(v.rateRub)} ₽/ч` : 'не задана'} · Часы: ${v.confirmedHours ?? 'недостаточно данных'}</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label"><span>Расходы на ИИ (проект)</span><span class="pill pill-info">USD / RUB</span></div>
          <div class="kpi-value">${fmtRub(v.confirmedAiRub)}</div>
          <div class="kpi-sub">В USD: ${fmtUsdOrDash(v.confirmedAiUsd)}</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label"><span>Остаток прогноза</span><span class="pill">Остаток</span></div>
          <div class="kpi-value">${fmtRub(v.remainingLaborRub)}</div>
          <div class="kpi-sub">+ ИИ: ${fmtRub(v.remainingAiRub)} / ${fmtUsdOrDash(v.remainingAiUsd)}</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label"><span>Прогноз итого</span><span class="pill pill-info">${esc(cost.scopeVersion || cost.state || '—')}</span></div>
          <div class="kpi-value">${fmtRub(v.forecastTotalRub)}</div>
          <div class="kpi-sub">Эквивалент: ${fmtUsdOrDash(v.forecastTotalUsd)}</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label"><span>Курс прогноза (ЦБ РФ / План)</span><span class="pill ${fx?.state === 'current' ? 'pill-ok' : 'pill-warn'}">${esc(fx?.source || '—')}</span></div>
          <div class="kpi-value" style="font-size:15.5px;">${fx?.rubPerUsd ? `1 $ = ${Number(fx.rubPerUsd).toFixed(4)} ₽` : 'Курс не задан'}</div>
          <div class="kpi-sub">Дата: ${esc(fx?.effectiveDate || cost.asOf || '—')} (${esc(fx?.state || '—')})</div>
        </div>
      </div>

      <div class="split-2">
        <div class="panel">
          <div class="panel-head">
            <div class="panel-title">Сводка сметы проекта (Срез ${esc(cost.asOf || '—')})</div>
            <span class="pill">${esc(cost.state || 'unknown')}</span>
          </div>
          <div class="panel-body">
            <div class="table-wrap">
              <table class="cc-table">
                <tbody>
                  <tr><td>Исходный план (RUB / USD)</td><td class="mono">${fmtRub(v.planTotalRub)} / ${fmtUsdOrDash(v.planTotalUsd)}</td></tr>
                  <tr><td>План: труд + ИИ (RUB)</td><td class="mono">${fmtRub(v.planLaborRub)} + ${fmtRub(v.planAiRub)}</td></tr>
                  <tr><td>Подтверждено итого (RUB / USD)</td><td class="mono"><strong>${fmtRub(v.confirmedTotalRub)} / ${fmtUsdOrDash(v.confirmedTotalUsd)}</strong></td></tr>
                  <tr><td>Прогноз итого (RUB / USD)</td><td class="mono"><strong>${fmtRub(v.forecastTotalRub)} / ${fmtUsdOrDash(v.forecastTotalUsd)}</strong></td></tr>
                </tbody>
              </table>
            </div>
          </div>
        </div>

        <div class="panel">
          <div class="panel-head">
            <div class="panel-title">Расходы на ИИ-флот по телеметрии Control Center</div>
            <button class="btn btn-sm" data-action="switch-tab" data-tab="usage-economics">Открыть тарифы ИИ →</button>
          </div>
          <div class="panel-body">
            <div class="table-wrap">
              <table class="cc-table">
                <thead><tr><th>Период</th><th>Токены</th><th>API эквивалент</th><th>Экономия кэша</th></tr></thead>
                <tbody>
                  <tr><td>Сегодня</td><td class="mono">${fmtCompact(usageTotals.today?.totalTokens)}</td><td class="mono">${fmtUsd(usageTotals.today?.costUsd)}</td><td class="mono">${fmtUsd(usageTotals.today?.cacheSavingsUsd)}</td></tr>
                  <tr><td>7 дней</td><td class="mono">${fmtCompact(usageTotals.week?.totalTokens)}</td><td class="mono">${fmtUsd(usageTotals.week?.costUsd)}</td><td class="mono">${fmtUsd(usageTotals.week?.cacheSavingsUsd)}</td></tr>
                  <tr><td>30 дней</td><td class="mono">${fmtCompact(usageTotals.month?.totalTokens)}</td><td class="mono">${fmtUsd(usageTotals.month?.costUsd)}</td><td class="mono">${fmtUsd(usageTotals.month?.cacheSavingsUsd)}</td></tr>
                  <tr><td>Всё время</td><td class="mono">${fmtCompact(usageTotals.all?.totalTokens)}</td><td class="mono">${fmtUsd(usageTotals.all?.costUsd)}</td><td class="mono">${fmtUsd(usageTotals.all?.cacheSavingsUsd)}</td></tr>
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
  id: 'project-velocity',
  render(state) {
    const pa = state.dashboard?.summaries?.['project-analytics'] || {};
    const project = getSelectedAnalyticsProject(state);
    const syncing = Boolean(state.analyticsSyncing);

    const header = renderAnalyticsHeaderBanner(pa, project, syncing);
    if (!project) return header;

    const win = String(state.analyticsVelocityWindow || '24h');
    const vel = pa.velocityByKey?.[`${project.id}:${win}`] || null;
    const kpi = vel?.kpi || {};
    const baseline = vel?.plannerBaseline || {};
    const mins = baseline.minutesBySize || { S: 15, M: 35, L: 75, XL: 150 };
    const cal = state.calibrator || { S: 2, M: 2, L: 1, XL: 0, rateRub: null };
    const rateRub = Number(cal.rateRub ?? baseline.rateRub ?? 1500) || 1500;
    const rubPerUsd = Number(baseline.rubPerUsd || 85) || 85;

    const totalTaskCount = (Number(cal.S) || 0) + (Number(cal.M) || 0) + (Number(cal.L) || 0) + (Number(cal.XL) || 0);
    const estActiveMin =
      (Number(cal.S) || 0) * (Number(mins.S) || 15) +
      (Number(cal.M) || 0) * (Number(mins.M) || 35) +
      (Number(cal.L) || 0) * (Number(mins.L) || 75) +
      (Number(cal.XL) || 0) * (Number(mins.XL) || 150);
    const estCiMin = totalTaskCount * (Number(baseline.avgCiMinutesPerPr) || 9.5);
    const estHours = (estActiveMin / 60);
    const estRub = Math.round(estHours * rateRub);
    const estUsd = estRub / rubPerUsd;

    return `
      ${header}

      <div class="panel">
        <div class="panel-head">
          <div class="panel-title">Worklog & Velocity · Окно анализа</div>
          <div class="seg-group">
            ${['24h', '7d', '30d', 'all'].map((w) => `<button class="seg-btn ${win === w ? 'active' : ''}" data-action="analytics-velocity" data-window="${w}">${w}</button>`).join('')}
          </div>
        </div>
        <div class="panel-body">
          ${vel ? `
            <div class="kpi-grid">
              <div class="kpi-card">
                <div class="kpi-label"><span>PR / Коммиты</span></div>
                <div class="kpi-value">${fmtNum(kpi.mergedPrs)} PR · ${fmtNum(kpi.commits)}</div>
                <div class="kpi-sub">Файлов: ${fmtNum(kpi.filesChanged)} · +${fmtNum(kpi.addedLines)} / -${fmtNum(kpi.deletedLines)}</div>
              </div>
              <div class="kpi-card">
                <div class="kpi-label"><span>Активный темп</span><span class="pill pill-info">${esc(kpi.calibrationBadge || '—')}</span></div>
                <div class="kpi-value">${kpi.prsPerActiveHour ?? '—'} PR/ч</div>
                <div class="kpi-sub">Активное время: ~${kpi.activeHours ?? '—'} ч · ${fmtNum(kpi.locPerActiveHour)} LOC/ч</div>
              </div>
              <div class="kpi-card">
                <div class="kpi-label"><span>Стоимость 1 PR</span></div>
                <div class="kpi-value">${kpi.costPerPrRub !== null && kpi.costPerPrRub !== undefined ? `${fmtNum(kpi.costPerPrRub)} ₽` : '—'}</div>
                <div class="kpi-sub">ИИ на PR: ${fmtUsdOrDash(kpi.costPerPrUsd)}</div>
              </div>
              <div class="kpi-card">
                <div class="kpi-label"><span>CI и Owner OAR</span>${renderStatusPill(kpi.oarStatus || 'OK')}</div>
                <div class="kpi-value" style="font-size:15.5px;">CI ${kpi.ciPassRatePct ?? '—'}% · OAR ${kpi.oarMedianMinutes ?? '—'}м</div>
                <div class="kpi-sub">Цикл P50: ${kpi.cycleTimeP50Minutes ?? '—'} м · Прогонов CI: ${fmtNum(kpi.ciRunsCount)}</div>
              </div>
            </div>
          ` : '<div class="section-sub">Выберите окно (24h / 7d / 30d / all) или нажмите «Пересчитать данные проекта».</div>'}
        </div>
      </div>

      ${vel ? `
        <div class="split-2">
          <div class="panel">
            <div class="panel-head"><div class="panel-title">Почасовая активность PR</div></div>
            <div class="panel-body">${renderHourlyChartSvg(vel.series?.hourly || [])}</div>
          </div>

          <div class="panel">
            <div class="panel-head"><div class="panel-title">Теплокарта ритма 24×7</div></div>
            <div class="panel-body">
              ${(vel.heatmap?.rows || []).length > 0 ? `
                <div class="heatmap-wrap">
                  <div class="heatmap-grid">
                    <div></div>
                    ${(vel.heatmap.hours || []).map((h) => `<div style="text-align:center;" class="section-sub mono">${h}</div>`).join('')}
                    ${(vel.heatmap.rows || []).map((r) => `
                      <div class="section-sub mono">${esc(r.dayLabel || r.day || '')}</div>
                      ${(r.cells || []).map((c) => {
                        const cnt = Number(c.count || c || 0);
                        const lvl = cnt <= 0 ? 0 : cnt === 1 ? 1 : cnt <= 3 ? 2 : cnt <= 6 ? 3 : 4;
                        return `<div class="heatmap-cell heat-${lvl}" title="${esc(r.dayLabel || '')} ${c.hour ?? ''}:00 — ${cnt}">${cnt > 0 ? cnt : ''}</div>`;
                      }).join('')}
                    `).join('')}
                  </div>
                </div>` : '<div class="section-sub">Данных теплокарты за окно нет.</div>'}
            </div>
          </div>
        </div>

        <div class="split-2">
          <div class="panel">
            <div class="panel-head"><div class="panel-title">Эталоны задач S / M / L / XL</div></div>
            <div class="panel-body">
              <div class="table-wrap">
                <table class="cc-table">
                  <thead><tr><th>Размер</th><th>Кол-во</th><th>Медиана мин</th><th>P80 мин</th><th>LOC</th></tr></thead>
                  <tbody>
                    ${(vel.bySize || []).map((s) => `
                      <tr>
                        <td><strong>${esc(s.size || s.bucket)}</strong></td>
                        <td class="mono">${fmtNum(s.count)}</td>
                        <td class="mono">${s.medianMinutes ?? '—'}</td>
                        <td class="mono">${s.p80Minutes ?? '—'}</td>
                        <td class="mono">${fmtNum(s.medianLoc ?? 0)}</td>
                      </tr>`).join('') || '<tr><td colspan="5" class="section-sub">Нет данных</td></tr>'}
                  </tbody>
                </table>
              </div>
            </div>
          </div>

          <div class="panel">
            <div class="panel-head"><div class="panel-title">Калибратор планирования (Факт → План)</div><span class="pill pill-info">Офлайн-расчёт</span></div>
            <div class="panel-body">
              <div class="calibrator-grid">
                <div class="field"><label>S (${mins.S ?? 15}м)</label><input class="input" type="number" min="0" id="cal-s" value="${esc(cal.S)}" /></div>
                <div class="field"><label>M (${mins.M ?? 35}м)</label><input class="input" type="number" min="0" id="cal-m" value="${esc(cal.M)}" /></div>
                <div class="field"><label>L (${mins.L ?? 75}м)</label><input class="input" type="number" min="0" id="cal-l" value="${esc(cal.L)}" /></div>
                <div class="field"><label>XL (${mins.XL ?? 150}м)</label><input class="input" type="number" min="0" id="cal-xl" value="${esc(cal.XL)}" /></div>
                <div class="field"><label>Ставка (₽/ч)</label><input class="input" type="number" min="0" id="cal-rate" value="${esc(rateRub)}" /></div>
              </div>
              <div class="sub-box">
                <div><strong>Оценка трудозатрат:</strong> ${estHours.toFixed(1)} ч · CI: ${Math.round(estCiMin)} мин</div>
                <div><strong>Оценка стоимости:</strong> ${fmtRub(estRub)} / ${fmtUsdOrDash(estUsd)}</div>
              </div>
            </div>
          </div>
        </div>` : ''}
    `;
  },
});
