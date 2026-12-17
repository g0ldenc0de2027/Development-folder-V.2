import {
  esc,
  fmtCompact,
  fmtNum,
  fmtUsd,
  renderStatusPill,
} from '../components.mjs';
import { aggregateDailySeries, closedCardPercent, computeProjectLifecycleModel } from '../../core/project-lifecycle.mjs';
import { registerView } from './registry.mjs';

function fmtRub(n) {
  if (n == null) return '—';
  const num = Number(n);
  if (!Number.isFinite(num)) return '—';
  return `${Math.round(num).toLocaleString('ru-RU')} ₽`;
}

function fmtUsdOrDash(n) {
  if (n == null) return '—';
  const num = Number(n);
  if (!Number.isFinite(num)) return '—';
  return num.toLocaleString('ru-RU', { style: 'currency', currency: 'USD', maximumFractionDigits: 2 });
}

function fmtRange(range, format) {
  if (!range) return '—';
  return range[0] === range[2] ? format(range[1]) : range.map(format).join(' / ');
}

function forecastRate(c) {
  const source = c.fxSource === 'cbr' ? 'ЦБ РФ' : c.fxSource === 'manual' ? 'вручную' : c.fxSource;
  const value = !Number.isFinite(c.rubPerUsd) ? 'Курс недоступен' : `${c.rubPerUsd.toFixed(2)} ₽/$`;
  return [source, value, c.fxDate, c.fxState === 'stale' ? 'курс устарел' : ''].filter(Boolean).join(' · ');
}

function renderEstimateContext(c, project) {
  const lines = [];
  const missing = c.forecast?.missingInputs || [];
  if (c.plan || c.forecast) {
    lines.push('Оценки Viewer: минимум / центральная оценка / максимум. В итогах показана центральная оценка.');
    if (c.plan) lines.push(`План: ${fmtRange(c.plan.totalRub, fmtRub)} · ${fmtRange(c.plan.totalUsd, fmtUsdOrDash)}`);
    if (c.forecast) lines.push(`Прогноз: ${fmtRange(c.forecast.totalRub, fmtRub)} · ${fmtRange(c.forecast.totalUsd, fmtUsdOrDash)}`);
  }
  let notice = '';
  if (project.cost?.state === 'invalid') notice = 'Смета Viewer некорректна.';
  else if (missing.includes('confirmedCost')) notice = 'Неполные данные о подтверждённых расходах.';
  else if (missing.includes('hours') || missing.includes('ai')) notice = 'Не хватает данных об остатке труда или расходах на ИИ.';
  else if (missing.includes('exchangeRate')) notice = 'Курс недоступен. Суммы в разных валютах не складываются.';
  else if (c.forecastTotalRub === null && c.forecastTotalUsd === null) notice = 'Прогноз стоимости недоступен.';
  return lines.map((line) => `<div class="section-sub">${esc(line)}</div>`).join('')
    + (notice ? `<div class="alert-item alert-warn" role="status">${esc(notice)} Проверьте смету Viewer и обновите данные.</div>` : '');
}

function renderBudgetChart(c, showActual) {
  // The forecast already includes actuals. Do not add the plan reserve or
  // equate the remaining labour alone with the entire forecast balance.
  if (c.remainingTotalRub === null || c.confirmedLaborRub === null || c.confirmedLaborRub > c.confirmedTotalRub) {
    return `<div class="section-sub">Разбивка в рублях недоступна. Труд: ${fmtRub(c.confirmedLaborRub)} · ИИ: ${fmtRub(c.confirmedAiRub)} / ${fmtUsdOrDash(c.confirmedAiUsd)}</div>`;
  }
  const ai = c.confirmedTotalRub - c.confirmedLaborRub;
  return renderDonutChartSvg([
    { label: 'Подтверждённый труд', value: c.confirmedLaborRub, display: fmtRub(c.confirmedLaborRub), color: '#10b981' },
    { label: 'Расходы на ИИ', value: ai, display: fmtRub(ai), color: '#38bdf8' },
    { label: 'Остаток прогноза', value: c.remainingTotalRub, display: fmtRub(c.remainingTotalRub), color: '#6366f1' },
  ], fmtRub(showActual ? c.confirmedTotalRub : c.forecastTotalRub), showActual ? 'Подтв.' : 'Прогноз');
}

function renderPlanNotice(read) {
  if (!read?.issue) return '';
  const messages = {
    missing: 'Файл плана не найден. Проверьте папку проекта или создайте план.',
    invalid: 'Файл плана повреждён или содержит некорректные данные. Проверьте его перед сохранением.',
    unreadable: 'Не удалось прочитать файл плана. Проверьте доступ к проекту.',
    ambiguous: 'Не удалось однозначно определить проект. Проверьте источники Viewer.',
  };
  const message = read.issue === 'total'
    ? `Сумма в файле плана (${fmtRub(read.statedTotalRub)}) не совпадает с расчётом. Ниже показан пересчёт по параметрам файла.`
    : `${messages[read.issue]} Плановые показатели ниже — только расчётный ориентир.`;
  return `<div class="alert-item alert-warn" role="status">${esc(message)}</div>`;
}

const SOURCE_LABELS = {
  plan: 'задано в плане',
  registry: 'из реестра',
  git: '1-й коммит Git',
  asOf: 'дата среза',
  default: 'текущая дата',
};

export function getSelectedAnalyticsProject(state) {
  const pa = state?.dashboard?.summaries?.['project-analytics'] || {};
  const projects = Array.isArray(pa.projects) ? pa.projects : [];
  if (projects.length === 0) return null;
  const sel = String(state.selectedAnalyticsProjectId || '');
  return projects.find((p) => p.id === sel) || projects[0];
}

export function getProjectLifecycle(state, project) {
  if (!project) return null;
  const pa = state?.dashboard?.summaries?.['project-analytics'] || {};
  if (pa.lifecycleByProject?.[project.id]) {
    return pa.lifecycleByProject[project.id];
  }
  const savedPlan = pa.projectPlans?.[project.id] || null;
  const velAll = pa.velocityByKey?.[`${project.id}:all`]
    || Object.entries(pa.velocityByKey || {}).find(([k]) => k.startsWith(`${project.id}:`))?.[1]
    || null;
  const periodMatch = Object.entries(pa.periodByKey || {}).find(([k]) => k.startsWith(`${project.id}:`))?.[1] || null;
  return computeProjectLifecycleModel(project, { savedPlan, velocityAll: velAll, periodData: periodMatch });
}

function renderAnalyticsHeaderBanner(pa, project, syncing) {
  const hasAnyProjects = Array.isArray(pa.projects) && pa.projects.length > 0;
  if (!pa.configured && !hasAnyProjects) {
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
              <div class="panel-title">Подключение к расчётному движку проекта (Сроки, Бюджет ₽/$, Velocity)</div>
              <div class="section-sub">${syncing ? 'Загружаю живые данные сроков, бюджета ₽/$ и истории Git из реестра...' : 'Нажмите кнопку справа, чтобы загрузить живой срез сроков, стоимости ₽/$ и графиков хода разработки.'}</div>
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
  const isWorkspaceAuto = project.origin === 'workspace_auto';
  return `
    ${renderPlanNotice(pa.lifecycleByProject?.[project.id]?.planRead)}
    <div class="panel">
      <div class="panel-head">
        <div class="inline-actions">
          <span class="panel-title">📁 ${esc(project.name)}</span>
          ${isWorkspaceAuto
            ? `<span class="pill pill-info">Авто · Projects/</span>${project.tier ? `<span class="pill">${esc(project.tier)}</span>` : ''}${(project.profiles || []).length ? `<span class="pill">${esc(project.profiles.join(', '))}</span>` : ''}`
            : `<span class="pill pill-ok">LIVE · :${esc(pa.port || 8765)}</span>`}
          ${studio.studioVersion ? `<span class="pill pill-info">Studio v${esc(studio.studioVersion)}</span>` : ''}
          ${project.stale ? '<span class="pill pill-warn">STALE</span>' : ''}
        </div>
        <div class="inline-actions">
          <button class="btn btn-sm" data-action="open-project-plan" data-project="${esc(project.id)}">⚙ План сроков и цены</button>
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

function cardPercentLabel(pct) {
  return pct > 99.9 && pct < 100 ? '<100' : pct;
}

function renderLifecyclePassport(lc, project) {
  if (!lc) return '';
  const sch = lc.schedule;
  const c = lc.cost;
  const startHint = sch.startIsPlaceholder && lc.startSource === 'git' ? 'начало ряда'
    : SOURCE_LABELS[lc.startSource] || lc.startSource;
  const bufferLabel = sch.bufferDateSource === 'project_plan' ? 'План с резервом'
    : sch.bufferDateSource === 'calculated_plan' ? 'Расчёт с резервом' : 'Ориентир с резервом по умолчанию';
  const bufferDays = sch.bufferDateSource === 'project_plan' ? '' : ` · ${sch.bufferedWorkDays} раб. дн.`;
  const endLabel = sch.completedAt ? 'Факт завершения работ'
    : sch.forecastStartDate ? 'Сценарный прогноз'
      : sch.forecastEndSource === 'calculated_plan' ? 'Расчёт по плану'
        : sch.forecastEndSource === 'project_plan' ? 'Срок из плана'
          : sch.forecastEndDate ? 'Расчётный ориентир' : 'Прогноз не рассчитан';
  const forecast = sch.forecastStartDate ? `${sch.forecastStartDate} – ${sch.forecastEndDate}` : sch.forecastEndDate;
  const forecastNote = sch.scenarioLatestDate ? `Поздняя дата сценария: ${sch.scenarioLatestDate}`
    : sch.viewerEstimateDate ? `Оценка Viewer: ${sch.viewerEstimateDate} · метод не указан`
      : sch.pessimisticEndDate ? `С буфером: ${sch.pessimisticEndDate}`
        : sch.remainingDays === null ? 'Остаток дней неизвестен' : `Остаток: ${sch.remainingDays} дн.`;
  const spiTone = sch.status === 'DELAYED' ? 'pill-danger' : (['AT_RISK', 'NOT_ASSESSED'].includes(sch.status) ? 'pill-warn' : 'pill-ok');

  return `
    <div class="panel">
      <div class="panel-head">
        <div class="inline-actions">
          <span class="panel-title">🗓 Паспорт сроков и стоимости от приёмки до сдачи</span>
          <span class="pill ${spiTone}">${esc(sch.statusLabel)} · SPI ${sch.spi ?? '—'}</span>
        </div>
        <div class="inline-actions">
          <span class="section-sub">Модель: ${lc.plan.plannedTasks} зад. · ${lc.plan.plannedHours} ч · ${lc.plan.rateRub} ₽/ч · буфер ${lc.plan.riskBufferPct}%</span>
        </div>
      </div>
      <div class="panel-body">
        <div class="kpi-grid">
          <div class="kpi-card">
            <div class="kpi-label"><span>${sch.startIsPlaceholder ? 'Дата отсчёта' : 'Начало разработки'}</span><span class="pill">${esc(startHint)}</span></div>
            <div class="kpi-value" style="font-size:17px;">${esc(lc.startDate || '—')}</div>
            <div class="kpi-sub">Прошло: ${sch.elapsedDays} дн. · В плане: ${sch.totalPlannedDays} дн.</div>
          </div>
          <div class="kpi-card">
            <div class="kpi-label"><span>План сдачи</span><span class="pill">${sch.baseWorkDays} раб. дн.</span></div>
            <div class="kpi-value" style="font-size:17px;">${esc(sch.plannedEndDate || '—')}</div>
            <div class="kpi-sub">${esc(bufferLabel)}: ${esc(sch.planWithBufferEndDate || '—')}${esc(bufferDays)}</div>
          </div>
          <div class="kpi-card">
            <div class="kpi-label"><span>${esc(endLabel)}</span><span class="pill ${spiTone}">${esc(sch.statusLabel)}</span></div>
            <div class="kpi-value" style="font-size:17px;">${esc(forecast || '—')}</div>
            <div class="kpi-sub">${esc(forecastNote)}</div>
          </div>
          <div class="kpi-card">
            ${lc.planRead?.source === 'unavailable' || c.planSource === 'unavailable'
              ? '<div class="kpi-label">Начальная смета не подтверждена</div>'
              : `<div class="kpi-label"><span>Начальная цена проекта</span><span class="pill">${lc.planRead?.issue === 'total' ? 'Пересчёт' : 'План'}</span></div>
                 <div class="kpi-value" style="font-size:16px;">${fmtRub(c.initialTotalRub)}</div>
                 <div class="kpi-sub">${fmtUsdOrDash(c.initialTotalUsd)} · ${c.planSource === 'viewer' ? 'План Viewer' : `Резерв: ${fmtRub(c.riskReserveRub)}`}</div>`}
          </div>
          <div class="kpi-card">
            <div class="kpi-label"><span>Итоговый прогноз цены</span><span class="pill pill-info">${esc(forecastRate(c))}</span></div>
            <div class="kpi-value" style="font-size:16px;">${fmtRub(c.forecastTotalRub)}</div>
            <div class="kpi-sub">Факт: ${fmtRub(c.confirmedTotalRub)} / ${fmtUsdOrDash(c.confirmedTotalUsd)} · Прогноз: ${fmtUsdOrDash(c.forecastTotalUsd)}</div>
          </div>
        </div>

        ${renderEstimateContext(c, project)}
        <div class="sub-box">
          <div class="dual-bar-wrap">
            <div class="dual-bar-row">
              <span><strong>Время от старта до сдачи</strong></span>
              <div class="progress-track"><div class="progress-fill fill-warn" style="width:${sch.timeProgressPct}%"></div></div>
              <span class="mono" style="text-align:right;">${sch.timeProgressPct}%</span>
            </div>
            <div class="dual-bar-row">
              <span><strong>${esc(sch.progressLabel)}</strong></span>
              <div class="progress-track"><div class="progress-fill fill-ok" style="width:${sch.workProgressPct}%"></div></div>
              <span class="mono" style="text-align:right;">${esc(sch.acceptedPct === null ? cardPercentLabel(sch.workProgressPct) : sch.workProgressPct)}%</span>
            </div>
            <div class="section-sub">${sch.acceptedPct === null
              ? 'Приёмка не подтверждена. Проверьте объём и решения в Viewer, затем обновите данные.'
              : `Срез Viewer: ${esc(project.weightedProgress.localDate)}.${sch.acceptedPct === 100 && !sch.completedAt
                ? ' Дата завершения не подтверждена.' : ''}`}</div>
          </div>
        </div>

        <div>
          <div class="section-sub" style="margin-bottom:4px;">Дорожная карта этапов (${esc(project.name)}):</div>
          <div class="lifecycle-roadmap">
            ${(lc.stages || []).map((st) => `
              <div class="roadmap-step ${st.state === 'done' ? 'done' : (st.state === 'active' ? 'active' : '')}">
                <div class="roadmap-step-title">${st.state === 'done' ? '✓ ' : (st.state === 'active' ? '▶ ' : '○ ')}${esc(st.name)}</div>
                <div class="roadmap-step-date">План: ${esc(st.plannedDate || '—')}</div>
                <div class="roadmap-step-date">Факт: ${esc(st.actualDate || '—')}</div>
              </div>`).join('')}
          </div>
        </div>
      </div>
    </div>`;
}

function renderVerdictPanel(verdict) {
  if (!verdict) return '';
  return `
    <div class="verdict-box ${verdict.tone === 'warn' ? 'warn' : 'ok'}">
      <div class="verdict-headline">
        <span>${verdict.tone === 'warn' ? '⚠' : '✅'} Как идёт разработка: ${esc(verdict.headline)}</span>
      </div>
      <ul class="verdict-list">
        ${(verdict.bullets || []).map((b) => `<li>${esc(b)}</li>`).join('')}
      </ul>
    </div>`;
}

function renderProgressComboSvg(buckets = []) {
  if (!Array.isArray(buckets) || buckets.length === 0) {
    return '<div class="section-sub">Данных по периодам пока нет — нажмите «Пересчитать данные проекта».</div>';
  }
  const viewBuckets = buckets.slice(-24);
  const w = 680;
  const h = 195;
  const padL = 36;
  const padR = 36;
  const padT = 18;
  const padB = 34;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;
  const maxBar = Math.max(1, ...viewBuckets.map((b) => Math.max(Number(b.prs || 0), Number(b.commits || 0))));
  const maxCum = Math.max(1, ...viewBuckets.map((b) => Number(b.cumCommits || b.cumPrs || 0)));
  const stepX = plotW / Math.max(1, viewBuckets.length);
  const barW = Math.max(6, Math.min(28, stepX * 0.56));

  const gridLines = [0, 0.5, 1].map((f) => {
    const y = Math.round(padT + plotH * (1 - f));
    const val = Math.round(maxBar * f);
    return `
      <line x1="${padL}" y1="${y}" x2="${w - padR}" y2="${y}" stroke="rgba(148,163,184,0.18)" stroke-dasharray="3,3" />
      <text x="${padL - 5}" y="${y + 3}" text-anchor="end" fill="#94a3b8" font-size="9">${val}</text>`;
  }).join('');

  const barsAndLabels = viewBuckets.map((b, i) => {
    const cx = padL + stepX * i + stepX / 2;
    const commitsH = Math.max(2, Math.round((Number(b.commits || 0) / maxBar) * plotH));
    const prsH = Math.max(0, Math.round((Number(b.prs || 0) / maxBar) * plotH));
    const xBar = Math.round(cx - barW / 2);
    const labelStride = viewBuckets.length > 14 ? 2 : 1;
    const lbl = esc(b.label.slice(0, 11));
    return `
      <g>
        <rect x="${xBar}" y="${padT + plotH - commitsH}" width="${barW}" height="${commitsH}" rx="3" fill="#6366f1" opacity="0.45">
          <title>${lbl}: коммитов ${b.commits}, PR ${b.prs}, часов ${b.activeHours ?? '—'}</title>
        </rect>
        ${prsH > 0 ? `<rect x="${xBar}" y="${padT + plotH - prsH}" width="${barW}" height="${prsH}" rx="3" fill="#38bdf8" opacity="0.9">
          <title>${lbl}: PR ${b.prs} (накоп. ${b.cumPrs})</title>
        </rect>` : ''}
        ${i % labelStride === 0 ? `<text x="${cx}" y="${h - 10}" text-anchor="middle" fill="#94a3b8" font-size="9">${lbl}</text>` : ''}
      </g>`;
  }).join('');

  const linePoints = viewBuckets.map((b, i) => {
    const cx = Math.round(padL + stepX * i + stepX / 2);
    const cy = Math.round(padT + plotH * (1 - Number(b.cumCommits || 0) / maxCum));
    return `${cx},${cy}`;
  }).join(' ');

  return `
    <div class="chips-row" style="margin-bottom:4px;">
      <span class="pill" style="color:#38bdf8;">■ Задачи / PR за период</span>
      <span class="pill" style="color:#818cf8;">■ Коммиты</span>
      <span class="pill" style="color:#10b981;">━ Накопительный прогресс</span>
    </div>
    <div class="chart-wrap">
      <svg class="chart-svg" style="height:195px;" viewBox="0 0 ${w} ${h}">
        ${gridLines}
        ${barsAndLabels}
        <polyline fill="none" stroke="#10b981" stroke-width="2.4" points="${linePoints}" />
      </svg>
    </div>`;
}

function renderBurndownSvg(points = []) {
  if (!Array.isArray(points) || points.length < 2) {
    return '<div class="section-sub">Для диаграммы сгорания остатка нужно минимум 2 точки истории.</div>';
  }
  const viewPts = points.slice(-30);
  const measured = viewPts.filter((pt) => Number.isFinite(pt.actualRemaining)).length;
  if (measured === 0) {
    return '<div class="section-sub">Нет подтверждённой истории остатка. Проверьте покрытие приёмок и отзывов в Viewer.</div>';
  }
  const hasPlan = viewPts.every((pt) => Number.isFinite(pt.plannedRemaining));
  const w = 680;
  const h = 195;
  const padL = 38;
  const padR = 16;
  const padT = 18;
  const padB = 34;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;
  const maxVal = Math.max(1, ...viewPts.map((p) => Math.max(Number(p.plannedRemaining || 0), Number(p.actualRemaining || 0))));

  const coord = (value, i) => [
    Math.round(padL + (plotW * i) / (viewPts.length - 1)),
    Math.round(padT + plotH * (1 - value / maxVal)),
  ];
  // Never connect points across a gap in acceptance/revocation coverage.
  const runs = [[]];
  viewPts.forEach((pt, i) => {
    if (Number.isFinite(pt.actualRemaining)) runs.at(-1).push(coord(pt.actualRemaining, i));
    else if (runs.at(-1).length) runs.push([]);
  });
  const actual = runs.filter((run) => run.length).map((run) => run.length === 1
    ? `<circle cx="${run[0][0]}" cy="${run[0][1]}" r="3" fill="#f59e0b" />`
    : `<polyline fill="none" stroke="#f59e0b" stroke-width="2.6" points="${run.join(' ')}" />`).join('');

  const stride = Math.max(1, Math.ceil(viewPts.length / 8));
  const xLabels = viewPts.map((p, i) => {
    if (i % stride !== 0 && i !== viewPts.length - 1) return '';
    const x = Math.round(padL + (plotW * i) / Math.max(1, viewPts.length - 1));
    return `<text x="${x}" y="${h - 10}" text-anchor="middle" fill="#94a3b8" font-size="9">${esc(p.label)}</text>`;
  }).join('');

  return `
    <div class="chips-row" style="margin-bottom:4px;">
      ${hasPlan ? '<span class="pill">┄ Линейный ориентир</span>' : ''}
      ${measured < viewPts.length ? '<span class="section-sub">Пробелы: нет подтверждённых данных</span>' : ''}
      <span class="pill" style="color:#f59e0b;">━ Фактический остаток</span>
    </div>
    <div class="chart-wrap">
      <svg class="chart-svg" style="height:195px;" viewBox="0 0 ${w} ${h}">
        <line x1="${padL}" y1="${padT + plotH}" x2="${w - padR}" y2="${padT + plotH}" stroke="rgba(148,163,184,0.28)" />
        <text x="${padL - 5}" y="${padT + 5}" text-anchor="end" fill="#94a3b8" font-size="9">${Math.round(maxVal)}</text>
        <text x="${padL - 5}" y="${padT + plotH}" text-anchor="end" fill="#94a3b8" font-size="9">0</text>
        ${hasPlan ? `<polyline fill="none" stroke="#94a3b8" stroke-width="1.8" stroke-dasharray="5,4" points="${viewPts.map((pt, i) => coord(pt.plannedRemaining, i)).join(' ')}" />` : ''}
        ${actual}
        ${xLabels}
      </svg>
    </div>`;
}

export function renderDonutChartSvg(segments = [], centerLabel = '', centerSub = '') {
  const valid = segments.filter((s) => Number(s.value) > 0);
  const total = valid.reduce((acc, s) => acc + Number(s.value), 0);
  const r = 42;
  const circ = 2 * Math.PI * r;
  let offset = 0;

  const circles = total > 0
    ? valid.map((s) => {
        const pct = Number(s.value) / total;
        const dash = pct * circ;
        const el = `<circle cx="55" cy="55" r="${r}" fill="none" stroke="${esc(s.color)}" stroke-width="14" stroke-dasharray="${dash.toFixed(2)} ${(circ - dash).toFixed(2)}" stroke-dashoffset="${(-offset).toFixed(2)}" transform="rotate(-90 55 55)" />`;
        offset += dash;
        return el;
      }).join('')
    : `<circle cx="55" cy="55" r="${r}" fill="none" stroke="rgba(148,163,184,0.25)" stroke-width="14" />`;

  return `
    <div class="donut-wrap">
      <svg width="110" height="110" viewBox="0 0 110 110" style="flex-shrink:0;">
        ${circles}
        <text x="55" y="53" text-anchor="middle" fill="currentColor" font-size="13" font-weight="700">${esc(centerLabel)}</text>
        ${centerSub ? `<text x="55" y="67" text-anchor="middle" fill="#94a3b8" font-size="9.5">${esc(centerSub)}</text>` : ''}
      </svg>
      <div class="donut-legend">
        ${segments.map((s) => `
          <div class="donut-legend-row">
            <span class="inline-actions"><span class="donut-dot" style="background:${esc(s.color)};"></span><span>${esc(s.label)}</span></span>
            <span class="mono"><strong>${esc(s.display ?? fmtNum(s.value))}</strong></span>
          </div>`).join('')}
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

    const lc = getProjectLifecycle(state, project);
    const tc = project.taskCounts || {};
    const velAll = pa.velocityByKey?.[`${project.id}:all`]
      || Object.entries(pa.velocityByKey || {}).find(([k]) => k.startsWith(`${project.id}:`))?.[1]
      || null;
    const gran = String(state.analyticsGranularity || 'day');
    const laborLabel = (value) => value == null ? '—' : fmtRub(value);
    const seriesBuckets = aggregateDailySeries(velAll?.series?.daily || [], gran, {
      rateRub: lc?.plan?.rateRub,
      rubPerUsd: lc?.cost?.rubPerUsd,
    });

    const days = Number(state.analyticsPeriodDays || 7);
    const periodData = pa.periodByKey?.[`${project.id}:${days}`] || null;
    const sdd = pa.sddByProject?.[project.id] || null;

    const tasks = project.tasks || [];
    const total = tc.total ?? tasks.length;
    const partial = tasks.length < total;
    const pctTasks = cardPercentLabel(closedCardPercent(tc.completed || 0, total));

    const filter = String(state.analyticsTaskFilter || 'all');
    const q = String(state.analyticsTaskSearch || '').trim().toLowerCase();
    const matches = tasks.filter((t) => {
      const sLow = String(t.status || '').toLowerCase();
      if (filter === 'completed' && !['done', 'merged', 'completed', 'завершено'].includes(sLow)) return false;
      if (filter === 'inWork' && !['in_progress', 'в работе', 'working'].includes(sLow)) return false;
      if (filter === 'review' && !['review', 'acceptance', 'ревью', 'приёмка', 'ready_for_review'].includes(sLow)) return false;
      if (filter === 'blockers' && !t.blocker) return false;
      if (filter === 'actions' && !t.actionRequired) return false;
      return true;
    });
    const filteredTasks = q ? matches.filter((t) => `${t.id} ${t.title} ${t.status}`.toLowerCase().includes(q)) : matches;
    const rows = filteredTasks.slice(0, 60);
    const filterTotal = {
      all: total, completed: tc.completed, inWork: tc.inWork,
      review: tc.reviewAcceptance, blockers: tc.blockers, actions: tc.actionsRequired,
    }[filter];
    const outside = partial && !q ? Math.max(0, (filterTotal ?? 0) - matches.length) : 0;
    const openFullList = project.origin === 'workspace_auto'
      ? 'Проверьте остальные карточки в папке tasks проекта.'
      : 'Откройте полный список в Viewer.';
    const emptyText = partial ? 'В доступной части списка совпадений нет' : 'Нет задач по фильтру';

    // A card can have a blocker field while still being in progress.
    // Only the status partitions the chart; the filter counts all risks.
    const blockedByStatus = tc.blockedByStatus ?? tc.blockers ?? 0;
    const taskDonut = [
      { label: 'Завершено', value: tc.completed || 0, color: '#10b981' },
      { label: 'В работе', value: tc.inWork || 0, color: '#38bdf8' },
      { label: 'Ревью / Приёмка', value: tc.reviewAcceptance || 0, color: '#6366f1' },
      { label: 'В очереди / проч.', value: Math.max(0, (tc.remaining || 0) - (tc.inWork || 0) - (tc.reviewAcceptance || 0) - blockedByStatus + (tc.other || 0)), color: '#f59e0b' },
      { label: 'По статусу заблокировано', value: blockedByStatus, color: 'var(--danger)' },
      { label: 'Статус неизвестен', value: tc.unknown || 0, color: 'var(--fg-2)' },
    ];

    return `
      ${header}
      ${renderLifecyclePassport(lc, project)}
      ${renderVerdictPanel(lc?.verdict)}

      <div class="panel">
        <div class="panel-head">
          <div>
            <div class="panel-title">Визуализация хода разработки (PR, коммиты и остаток)</div>
            <div class="section-sub">Переключайте масштаб времени, чтобы видеть ход работы по дням, неделям, месяцам или за весь проект.</div>
          </div>
          <div class="seg-group">
            ${[
              ['day', 'По дням'],
              ['week', 'По неделям'],
              ['month', 'По месяцам'],
              ['all', 'Всё время'],
            ].map(([k, lbl]) => `<button class="seg-btn ${gran === k ? 'active' : ''}" data-action="analytics-granularity" data-granularity="${k}">${lbl}</button>`).join('')}
          </div>
        </div>
        <div class="panel-body">
          <div class="split-2">
            <div class="sub-box">
              <div class="panel-title" style="font-size:12px;">Динамика и накопительный прогресс</div>
              ${renderProgressComboSvg(seriesBuckets)}
            </div>
            <div class="sub-box">
              <div class="panel-title" style="font-size:12px;">Диаграмма сгорания остатка (Burndown)</div>
              ${renderBurndownSvg(lc?.burndown || [])}
            </div>
          </div>

          ${seriesBuckets.length ? `<div class="section-sub">
            Оценка труда по всему срезу: <strong>${laborLabel(seriesBuckets.at(-1).cumLaborRub)}</strong>.
            Расчёт по исходному времени, округление накопительным итогом.
            ${seriesBuckets.length > 60 ? `Показано периодов: 60 из ${fmtNum(seriesBuckets.length)}.` : ''}
          </div>` : ''}
          <div class="table-wrap" style="max-height:290px;overflow:auto;">
            <table class="cc-table">
              <thead>
                <tr>
                  <th>Период</th>
                  <th>PR</th>
                  <th>Коммиты</th>
                  <th>+LOC / -LOC</th>
                  <th>Активные ч</th>
                  <th>Темп PR/ч</th>
                  <th>Накоп. PR</th>
                  <th>Оценка труда</th>
                  <th>Статус</th>
                </tr>
              </thead>
              <tbody>
                ${seriesBuckets.slice().reverse().slice(0, 60).map((b) => `
                  <tr>
                    <td class="mono"><strong>${esc(b.label)}</strong></td>
                    <td class="mono">${fmtNum(b.prs)}</td>
                    <td class="mono">${fmtNum(b.commits)}</td>
                    <td class="mono section-sub">+${fmtNum(b.added)} / -${fmtNum(b.deleted)}</td>
                    <td class="mono">${b.activeHours == null ? '—' : `${b.activeHours} ч`}</td>
                    <td class="mono">${b.prsPerHour ?? '—'}</td>
                    <td class="mono"><strong>${fmtNum(b.cumPrs)}</strong></td>
                    <td class="mono">${laborLabel(b.estLaborRub)}</td>
                    <td>${b.paceStatus === 'high' ? '<span class="pill pill-ok">Высокий</span>' : (b.paceStatus === 'normal' ? '<span class="pill pill-info">Рабочий</span>' : '<span class="pill">Пауза</span>')}</td>
                  </tr>`).join('') || '<tr><td colspan="9" class="section-sub">Нажмите «Пересчитать данные проекта» для загрузки истории периодов.</td></tr>'}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      <div class="split-2">
        <div class="panel">
          <div class="panel-head"><div class="panel-title">Структура задач (${fmtNum(tc.total)} всего)</div></div>
          <div class="panel-body">${renderDonutChartSvg(taskDonut, `${pctTasks}%`, `${tc.completed}/${tc.total}`)}</div>
        </div>
        <div class="panel">
          <div class="panel-head"><div class="panel-title">Структура бюджета проекта (${fmtRub(lc?.cost?.forecastTotalRub)})</div></div>
          <div class="panel-body">${renderBudgetChart(lc.cost, true)}</div>
        </div>
      </div>

      <div class="split-2">
        <div class="panel">
          <div class="panel-head">
            <div class="panel-title">Срез активности за окно</div>
            <div class="seg-group">
              ${[1, 3, 7, 30].map((d) => `<button class="seg-btn ${days === d ? 'active' : ''}" data-action="analytics-period" data-days="${d}">${d}д</button>`).join('')}
            </div>
          </div>
          <div class="panel-body">
            ${periodData ? `
              <div class="chips-row">
                <span class="pill">${esc(periodData.period?.From)} → ${esc(periodData.period?.Through)}</span>
                <span class="pill">История: ${esc(periodData.historyState || '—')}</span>
                <span class="pill">SDD Oracle: ${esc(sdd?.oracle?.status || '—')}</span>
              </div>
              <div class="chips-row">
                ${Object.entries(periodData?.report?.totals || {}).map(([k, v]) => `<span class="pill pill-info">${esc(k)}: ${esc(v)}</span>`).join('') || '<span class="section-sub">Событий в окне нет.</span>'}
              </div>` : '<div class="section-sub">Выберите окно (1д/3д/7д/30д).</div>'}
          </div>
        </div>

        <div class="panel">
          <div class="panel-head">
            <div class="panel-title">Задачи проекта${rows.length ? ` · Показано ${fmtNum(rows.length)} из ${fmtNum(filteredTasks.length)}` : ''}</div>
            <input class="input" style="width:185px;" id="analytics-task-search" value="${esc(state.analyticsTaskSearch || '')}" placeholder="Поиск T-NNN..." />
          </div>
          <div class="panel-body">
            <div class="seg-group">
              ${[
                ['all', `Все (${total})`],
                ['completed', `Готово (${tc.completed || 0})`],
                ['inWork', `В работе (${tc.inWork || 0})`],
                ['blockers', `Блокеры (${tc.blockers || 0})`],
                ['actions', `Решения (${tc.actionsRequired || 0})`],
              ].map(([k, lbl]) => `<button class="seg-btn ${filter === k ? 'active' : ''}" data-action="analytics-task-filter" data-filter="${k}">${esc(lbl)}</button>`).join('')}
            </div>
            ${partial ? `<div class="section-sub" role="status">
              Поиск и фильтры: первые ${fmtNum(tasks.length)} из ${fmtNum(total)}. Счётчики учитывают все полученные задачи.
              ${outside ? `За пределами списка: ${fmtNum(outside)}. ${openFullList}` : ''}
            </div>` : ''}
            <div class="table-wrap" style="max-height:240px;overflow:auto;">
              <table class="cc-table">
                <thead><tr><th>ID</th><th>Задача</th><th>Статус</th><th></th></tr></thead>
                <tbody>
                  ${rows.map((t) => `
                    <tr>
                      <td class="mono"><strong>${esc(t.id)}</strong></td>
                      <td>${esc(t.title)}</td>
                      <td>${renderStatusPill(t.status)}</td>
                      <td>${t.hash ? `<button class="btn btn-sm" data-action="analytics-open-card" data-project="${esc(project.id)}" data-task="${esc(t.id)}" data-hash="${esc(t.hash)}">📄</button>` : ''}</td>
                    </tr>`).join('') || `<tr><td colspan="4" class="section-sub">${emptyText}</td></tr>`}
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
  id: 'project-cost',
  render(state) {
    const pa = state.dashboard?.summaries?.['project-analytics'] || {};
    const usage = state.dashboard?.summaries?.['usage-economics'] || {};
    const project = getSelectedAnalyticsProject(state);
    const syncing = Boolean(state.analyticsSyncing);

    const header = renderAnalyticsHeaderBanner(pa, project, syncing);
    if (!project) return header;

    const lc = getProjectLifecycle(state, project);
    const cost = project.cost || {};
    const c = lc?.cost || {};
    const usageTotals = usage.totals || {};

    return `
      ${header}
      ${renderLifecyclePassport(lc, project)}

      <div class="split-2">
        <div class="panel">
          <div class="panel-head">
            <div class="panel-title">Смета: Начальный план vs Факт vs Прогноз (Срез ${esc(cost.asOf || lc?.todayIso || '—')})</div>
            <span class="pill">${esc(cost.state || 'calculated')}</span>
          </div>
          <div class="panel-body">
            <div class="table-wrap">
              <table class="cc-table">
                <tbody>
                  ${lc.planRead?.source === 'unavailable' || c.planSource === 'unavailable'
                    ? '<tr><td colspan="2">Начальная смета не подтверждена</td></tr>'
                    : c.plan
                      ? `<tr><td>План Viewer · труд</td><td class="mono">${fmtRange(c.plan.laborRub, fmtRub)}</td></tr>
                  <tr><td>План Viewer · ИИ</td><td class="mono">${fmtRange(c.plan.aiRub, fmtRub)} · ${fmtRange(c.plan.aiUsd, fmtUsdOrDash)}</td></tr>
                  <tr><td>Курс плана Viewer</td><td class="mono">${c.planRubPerUsd === null ? '—' : `${c.planRubPerUsd.toFixed(2)} ₽/$`}</td></tr>`
                      : c.planSource === 'viewer'
                        ? `<tr><td>Итого начальная цена проекта</td><td class="mono">${fmtRub(c.initialTotalRub)} / ${fmtUsdOrDash(c.initialTotalUsd)}</td></tr>`
                        : `<tr><td><strong>Стартовая оценка труда</strong> (${lc.plan.plannedHours} ч × ${lc.plan.rateRub} ₽)</td><td class="mono">${fmtRub(c.initialLaborRub)}</td></tr>
                  <tr><td><strong>Стартовый бюджет ИИ</strong> ($${lc.plan.plannedAiUsd} × ${Number(c.planRubPerUsd ?? c.rubPerUsd).toFixed(2)} ₽)</td><td class="mono">${fmtRub(c.initialAiRub)} / ${fmtUsdOrDash(lc.plan.plannedAiUsd)}</td></tr>
                  <tr><td><strong>Резерв риска (${lc.plan.riskBufferPct}%)</strong></td><td class="mono">${fmtRub(c.riskReserveRub)}</td></tr>
                  <tr><td><strong>Итого начальная цена проекта</strong></td><td class="mono"><strong>${fmtRub(c.initialTotalRub)} / ${fmtUsdOrDash(c.initialTotalUsd)}</strong></td></tr>`}
                  <tr><td>Подтверждённый труд (факт)</td><td class="mono">${fmtRub(c.confirmedLaborRub)}</td></tr>
                  <tr><td>Подтверждённые расходы на ИИ</td><td class="mono">${fmtRub(c.confirmedAiRub)} / ${fmtUsdOrDash(c.confirmedAiUsd)}</td></tr>
                  ${c.forecast ? `<tr><td>Остаток · труд</td><td class="mono">${fmtRange(c.forecast.laborRub, fmtRub)}</td></tr>
                  <tr><td>Остаток · ИИ</td><td class="mono">${fmtRange(c.forecast.aiRub, fmtRub)} · ${fmtRange(c.forecast.aiUsd, fmtUsdOrDash)}</td></tr>` : ''}
                  <tr><td>Остаток прогноза</td><td class="mono">${fmtRub(c.remainingTotalRub)}</td></tr>
                  <tr><td><strong>Прогноз итого</strong></td><td class="mono"><strong>${fmtRub(c.forecastTotalRub)} / ${fmtUsdOrDash(c.forecastTotalUsd)}</strong></td></tr>
                </tbody>
              </table>
            </div>
          </div>
        </div>

        <div class="panel">
          <div class="panel-head">
            <div class="panel-title">Структура стоимости и расхода токенов ИИ</div>
            <button class="btn btn-sm" data-action="switch-tab" data-tab="usage-economics">Тарифы моделей →</button>
          </div>
          <div class="panel-body">
            ${renderBudgetChart(c, false)}
            <div class="table-wrap">
              <table class="cc-table">
                <thead><tr><th>Период (ИИ-флот)</th><th>Токены</th><th>API экв.</th><th>Экономия кэша</th></tr></thead>
                <tbody>
                  <tr><td>Сегодня</td><td class="mono">${fmtCompact(usageTotals.today?.totalTokens)}</td><td class="mono">${fmtUsd(usageTotals.today?.estimatedApiCostUsd ?? usageTotals.today?.costUsd)}</td><td class="mono">${fmtUsd(usageTotals.today?.cacheSavingsUsd)}</td></tr>
                  <tr><td>7 дней</td><td class="mono">${fmtCompact(usageTotals.week?.totalTokens)}</td><td class="mono">${fmtUsd(usageTotals.week?.estimatedApiCostUsd ?? usageTotals.week?.costUsd)}</td><td class="mono">${fmtUsd(usageTotals.week?.cacheSavingsUsd)}</td></tr>
                  <tr><td>30 дней</td><td class="mono">${fmtCompact(usageTotals.month?.totalTokens)}</td><td class="mono">${fmtUsd(usageTotals.month?.estimatedApiCostUsd ?? usageTotals.month?.costUsd)}</td><td class="mono">${fmtUsd(usageTotals.month?.cacheSavingsUsd)}</td></tr>
                  <tr><td>Всё время</td><td class="mono">${fmtCompact((usageTotals.allTime || usageTotals.all)?.totalTokens)}</td><td class="mono">${fmtUsd((usageTotals.allTime || usageTotals.all)?.estimatedApiCostUsd ?? (usageTotals.allTime || usageTotals.all)?.costUsd)}</td><td class="mono">${fmtUsd((usageTotals.allTime || usageTotals.all)?.cacheSavingsUsd)}</td></tr>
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
    const minsRaw = baseline.minutesBySize || {};
    const mins = {
      S: Number(minsRaw.S?.p50 ?? minsRaw.S ?? 15) || 15,
      M: Number(minsRaw.M?.p50 ?? minsRaw.M ?? 35) || 35,
      L: Number(minsRaw.L?.p50 ?? minsRaw.L ?? 75) || 75,
      XL: Number(minsRaw.XL?.p50 ?? minsRaw.XL ?? 150) || 150,
    };
    const cal = state.calibrator || { S: 2, M: 2, L: 1, XL: 0, rateRub: null };
    const rateRub = Number(cal.rateRub ?? baseline.rateRub ?? 1500) || 1500;
    const rubPerUsd = Number(baseline.rubPerUsd || 85) || 85;

    const totalTaskCount = (Number(cal.S) || 0) + (Number(cal.M) || 0) + (Number(cal.L) || 0) + (Number(cal.XL) || 0);
    const estActiveMin =
      (Number(cal.S) || 0) * mins.S +
      (Number(cal.M) || 0) * mins.M +
      (Number(cal.L) || 0) * mins.L +
      (Number(cal.XL) || 0) * mins.XL;
    const estCiMin = totalTaskCount * (Number(baseline.avgCiMinutesPerPr) || 9.5);
    const estHours = estActiveMin / 60;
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
          ` : `<div class="section-sub">${project.origin === 'workspace_auto'
            ? 'Проект обнаружен автоматически в Projects/. Почасовой Worklog и теплокарта 24×7 появятся после первых коммитов и подключения к реестру project-viewer.'
            : 'Выберите окно (24h / 7d / 30d / all) или нажмите «Пересчитать данные проекта».'}</div>`}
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
                      <div class="section-sub mono">${esc(r.day || r.dayLabel || '')}</div>
                      ${(r.cells || []).map((c) => {
                        const cnt = Number(c.count || c || 0);
                        const lvl = cnt <= 0 ? 0 : cnt === 1 ? 1 : cnt <= 3 ? 2 : cnt <= 6 ? 3 : 4;
                        return `<div class="heatmap-cell heat-${lvl}" title="${esc(r.day || r.dayLabel || '')} ${c.hour ?? ''}:00 — ${cnt}">${cnt > 0 ? cnt : ''}</div>`;
                      }).join('')}
                    `).join('')}
                  </div>
                </div>` : '<div class="section-sub">Данных теплокарты за окно нет.</div>'}
            </div>
          </div>
        </div>` : ''}

        <div class="split-2">
          <div class="panel">
            <div class="panel-head"><div class="panel-title">Эталоны задач S / M / L / XL</div></div>
            <div class="panel-body">
              <div class="table-wrap">
                <table class="cc-table">
                  <thead><tr><th>Размер</th><th>Кол-во</th><th>P50 мин</th><th>P80 мин</th><th>Ср. LOC</th></tr></thead>
                  <tbody>
                    ${(vel?.bySize || []).map((s) => `
                      <tr>
                        <td><strong>${esc(s.size || s.bucket)}</strong></td>
                        <td class="mono">${fmtNum(s.count)}</td>
                        <td class="mono">${s.p50Minutes ?? s.medianMinutes ?? '—'}</td>
                        <td class="mono">${s.p80Minutes ?? '—'}</td>
                        <td class="mono">${fmtNum(s.avgLoc ?? s.medianLoc ?? 0)}</td>
                      </tr>`).join('') || '<tr><td colspan="5" class="section-sub">Пока нет истории завершённых PR — используется базовый эталон калибратора</td></tr>'}
                  </tbody>
                </table>
              </div>
            </div>
          </div>

          <div class="panel">
            <div class="panel-head"><div class="panel-title">Калибратор планирования (Факт → План)</div><span class="pill pill-info">Офлайн-расчёт</span></div>
            <div class="panel-body">
              <div class="calibrator-grid">
                <div class="field"><label>S (${mins.S}м)</label><input class="input" type="number" min="0" id="cal-s" value="${esc(cal.S)}" /></div>
                <div class="field"><label>M (${mins.M}м)</label><input class="input" type="number" min="0" id="cal-m" value="${esc(cal.M)}" /></div>
                <div class="field"><label>L (${mins.L}м)</label><input class="input" type="number" min="0" id="cal-l" value="${esc(cal.L)}" /></div>
                <div class="field"><label>XL (${mins.XL}м)</label><input class="input" type="number" min="0" id="cal-xl" value="${esc(cal.XL)}" /></div>
                <div class="field"><label>Ставка (₽/ч)</label><input class="input" type="number" min="0" id="cal-rate" value="${esc(rateRub)}" /></div>
              </div>
              <div class="sub-box">
                <div><strong>Оценка трудозатрат:</strong> ${estHours.toFixed(1)} ч · CI: ${Math.round(estCiMin)} мин</div>
                <div><strong>Оценка стоимости:</strong> ${fmtRub(estRub)} / ${fmtUsdOrDash(estUsd)}</div>
              </div>
            </div>
          </div>
        </div>
    `;
  },
});
