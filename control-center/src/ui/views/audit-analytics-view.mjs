import { esc } from '../components.mjs';
import { dfIcon } from '../df-icons.mjs';
import {
  renderHealthTrendSvg,
  renderSeverityStackedSvg,
  renderCategoryBarsSvg,
  renderPortfolioCompareSvg,
} from '../../core/audit-analytics-logic.mjs';

const SEV_CLASSES = { P0: 'is-p0', P1: 'is-p1', P2: 'is-p2', P3: 'is-p3' };
const CAT_LBL = {
  bug: 'Баг', security: 'Безопасность', performance: 'Производ.', architecture: 'Архитектура',
  ux: 'UX/UI', shelfware: 'Неподключено', tech_debt: 'Техдолг', tests: 'Тесты',
};
const EMPTY_CHART = '<div class="df-audit-chart-empty">Нет данных для графика.</div>';

const num = (v, fb = 0) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : fb;
};
const arr = (v) => (Array.isArray(v) ? v : []);
const countOf = (v) => (Array.isArray(v) ? v.length : num(v));
const fmtDelta = (v) => (num(v) > 0 ? `+${num(v)}` : String(num(v)));
const gradeOf = (score) => (score >= 90 ? 'A' : score >= 75 ? 'B' : score >= 60 ? 'C' : score >= 40 ? 'D' : 'F');
const gradeClass = (grade) => (['A', 'B'].includes(grade) ? 'is-ok' : grade === 'C' ? 'is-info' : 'is-warn');

function scoreFromCounts(counts = {}) {
  if (!counts || typeof counts !== 'object') return 0;
  const penalty = num(counts.p0) * 25 + num(counts.p1) * 7 + num(counts.p2) * 2 + num(counts.p3) * 0.5;
  return Math.max(0, Math.min(100, Math.round(100 - penalty)));
}

function derivePortfolio(runs = []) {
  const groups = new Map();
  for (const run of runs) {
    const pid = String(run?.projectId || '');
    if (!pid) continue;
    if (!groups.has(pid)) groups.set(pid, []);
    groups.get(pid).push(run);
  }
  return [...groups].map(([projectId, list]) => {
    list.sort((a, b) => String(a.createdAtUtc || '').localeCompare(String(b.createdAtUtc || '')));
    return { projectId, projectName: list.at(-1)?.projectName || projectId, totalRuns: list.length, latest: list.at(-1) };
  });
}

function pickAnalytics(dashboard = {}, state = {}) {
  const base = dashboard?.summaries?.['improvement-journal']?.auditAnalytics || {};
  const ui = state?.impJournal || {};
  const rawDetail = ui.auditDetail || {};
  const detail = rawDetail.analytics && typeof rawDetail.analytics === 'object' ? rawDetail.analytics : rawDetail;
  const portfolio = arr(detail.portfolio || base.portfolio);
  const allRuns = arr(base.recentRuns);
  const projectId = String(ui.auditProjectId || 'all');
  const runs = arr(detail.runs);
  const effectivePortfolio = portfolio.length ? portfolio : derivePortfolio(allRuns);
  const matchedPortfolio = projectId === 'all' ? null : effectivePortfolio.find((p) => p.projectId === projectId);
  const hasDetailForProject = projectId === 'all' || String(detail.selectedProjectId || '') === projectId;
  const scopedRuns = projectId === 'all'
    ? (allRuns.length ? allRuns : runs)
    : (hasDetailForProject && runs.length ? runs : allRuns.filter((r) => String(r?.projectId || '') === projectId));
  const latest = projectId === 'all'
    ? (detail.latestRun || scopedRuns[0] || effectivePortfolio[0]?.latest || {})
    : ((hasDetailForProject && detail.latestRun) || scopedRuns[0] || matchedPortfolio?.latest || {});
  const findings = projectId === 'all'
    ? arr(detail.findings || latest.findings || scopedRuns[0]?.findings)
    : arr((hasDetailForProject ? detail.findings : null) || latest.findings || scopedRuns[0]?.findings);
  const selectedPortfolio = matchedPortfolio || effectivePortfolio.find((p) => p.projectId === String(latest.projectId || projectId)) || {};
  return { base, detail: hasDetailForProject ? detail : {}, portfolio: effectivePortfolio, allRuns, scopedRuns, latest, findings, selectedPortfolio, projectId };
}

function safeChart(fn, data) {
  try {
    const svg = fn(data);
    return typeof svg === 'string' && svg.trim() ? svg : EMPTY_CHART;
  } catch {
    return EMPTY_CHART;
  }
}

function renderDeltaRows(rows = []) {
  if (!rows.length) return '<div class="df-audit-empty-line">Изменений с прошлого аудита не зафиксировано.</div>';
  return rows.slice(0, 40).map((r) => {
    const sev = String(r?.severity || r?.priority || 'P3');
    const cat = String(r?.category || '');
    const title = String(r?.title || r?.message || r?.description || '');
    const filePath = String(r?.filePath || r?.file_path || r?.path || '');
    const cls = SEV_CLASSES[sev] || SEV_CLASSES.P3;
    return `<div class="df-audit-delta-row"><span class="df-audit-sev ${cls}">${esc(sev)}</span><span class="df-audit-delta-cat">${esc(CAT_LBL[cat] || cat || '—')}</span><span class="df-audit-delta-title">${esc(title || 'Без названия')}</span><span class="df-audit-delta-file mono">${esc(filePath || '—')}</span></div>`;
  }).join('');
}

function summaryOf(a) {
  const latest = a.latest;
  const delta = a.detail.delta || a.selectedPortfolio.delta || latest.delta || {};
  const score = num(latest.healthScore ?? latest.score, scoreFromCounts(latest.counts));
  const grade = gradeOf(score);
  const deltaValue = num(delta.healthDelta ?? a.selectedPortfolio.delta?.healthDelta, 0);
  const fixed = countOf(delta.fixed);
  const newFindings = countOf(delta.newFindings);
  const regressed = countOf(delta.regressed);
  const persisting = countOf(delta.persisting);
  const counts = latest.counts || {};
  const openP0P1 = num(counts.p0, 0) + num(counts.p1, 0)
    || a.findings.filter((f) => ['P0', 'P1'].includes(String(f.severity).toUpperCase())).length;
  const runCount = a.projectId === 'all'
    ? (a.portfolio.reduce((s, p) => s + num(p.totalRuns), 0) || a.allRuns.length || a.scopedRuns.length)
    : num(a.selectedPortfolio.totalRuns, a.scopedRuns.length);
  const rows = arr(delta.rows || delta.changes || delta.items);
  const deltaRows = rows.length ? rows : [...arr(delta.newFindings), ...arr(delta.regressed), ...arr(delta.persisting), ...arr(delta.fixed)];
  return { latest, delta, score, grade, deltaValue, fixed, newFindings, regressed, persisting, openP0P1, runCount, deltaRows };
}

export function renderAuditAnalyticsView(dashboard = {}, state = {}) {
  const a = pickAnalytics(dashboard, state);
  const ui = state?.impJournal || {};
  const s = summaryOf(a);
  const options = a.portfolio;
  const deltaTrend = s.deltaValue > 0 ? 'is-up' : s.deltaValue < 0 ? 'is-down' : 'is-flat';

  const toolbar = `<div class="df-audit-toolbar"><div class="df-audit-toolbar-left"><label class="df-audit-select-wrap" for="audit-project-select">${dfIcon('file', { size: 12 })}<span class="sr-only">Проект</span><select class="select" id="audit-project-select"><option value="all" ${a.projectId === 'all' ? 'selected' : ''}>Все проекты</option>${options.map((p) => {
    const pid = String(p?.projectId || p?.id || '');
    return pid ? `<option value="${esc(pid)}" ${a.projectId === pid ? 'selected' : ''}>${esc(p?.projectName || p?.name || pid)}</option>` : '';
  }).join('')}</select></label><button type="button" class="btn btn-sm" data-action="audit-refresh-analytics" ${ui.auditBusy ? 'disabled' : ''}>${dfIcon('refresh', { size: 12, className: ui.auditBusy ? 'df-spin' : '' })} ${ui.auditBusy ? 'Обновляю…' : 'Обновить'}</button></div><div class="df-audit-toolbar-right"><span class="df-audit-export-label">Экспорт:</span><button type="button" class="btn btn-sm btn-primary" data-action="audit-export-report" data-format="html">${dfIcon('file-code', { size: 12 })} HTML / PDF</button><button type="button" class="btn btn-sm" data-action="audit-export-report" data-format="markdown">${dfIcon('file', { size: 12 })} Markdown</button><button type="button" class="btn btn-sm" data-action="audit-export-report" data-format="json">${dfIcon('clipboard-check', { size: 12 })} JSON</button></div></div>`;

  const hasScopedData = a.projectId === 'all'
    ? (a.scopedRuns.length > 0 || a.allRuns.length > 0 || a.portfolio.length > 0)
    : (a.scopedRuns.length > 0 || Boolean(a.latest?.id));
  if (!hasScopedData) {
    return `<div class="df-audit-view" data-audit-analytics="empty"><div class="df-audit-head"><h3 class="df-audit-title df-inline-ico">${dfIcon('bar-chart')} Статистика и динамика аудитов</h3><div class="section-sub">История запусков, Health Score и дельта находок по проектам.</div></div>${toolbar}<div class="df-audit-empty sub-box"><div class="df-audit-empty-ico">${dfIcon('bar-chart', { size: 24 })}</div><strong>Аудитов пока нет</strong><div class="section-sub">Запустите ночной аудит или внесите находки из отчёта ИИ — здесь появятся динамика Health Score, критичность, категории и сравнение проектов.</div><button type="button" class="btn btn-sm btn-primary" data-action="audit-refresh-analytics">${dfIcon('refresh', { size: 12 })} Проверить данные аудитов</button></div></div>`;
  }

  const kpis = `<div class="df-audit-kpi-strip"><div class="df-audit-kpi-card"><div class="df-audit-kpi-label">Health Score</div><div class="df-audit-kpi-main"><span class="df-audit-kpi-value mono">${esc(s.score)}</span><span class="df-audit-kpi-unit">/100</span><span class="df-audit-grade ${esc(gradeClass(s.grade))}">${esc(s.grade)}</span></div></div><div class="df-audit-kpi-card"><div class="df-audit-kpi-label">Дельта к прошлому аудиту</div><div class="df-audit-kpi-value mono"><span class="df-audit-delta ${deltaTrend}">${esc(fmtDelta(s.deltaValue))}</span></div></div><div class="df-audit-kpi-card"><div class="df-audit-kpi-label">Открытые P0 / P1</div><div class="df-audit-kpi-value mono ${s.openP0P1 > 0 ? 'df-text-danger' : 'df-text-ok'}">${esc(s.openP0P1)}</div></div><div class="df-audit-kpi-card"><div class="df-audit-kpi-label">Проведено аудитов</div><div class="df-audit-kpi-value mono">${esc(s.runCount)}</div></div></div>`;

  const chartCards = [
    ['Динамика Health Score', 'История оценок по запускам', 'bar-chart', renderHealthTrendSvg, a.scopedRuns],
    ['Находки по критичности P0–P3', 'Распределение открытых находок', 'alert-triangle', renderSeverityStackedSvg, a.scopedRuns],
    ['Распределение по категориям', 'Баги, безопасность, техдолг и др.', 'file-code', renderCategoryBarsSvg, a.findings],
    ['Сравнение проектов', 'Health Score по портфелю', 'shield-check', renderPortfolioCompareSvg, a.portfolio],
  ].map(([title, sub, icon, fn, data]) => `<div class="df-audit-chart-card"><div class="df-audit-chart-head"><div><strong class="df-inline-ico">${dfIcon(icon, { size: 12 })} ${esc(title)}</strong><div class="section-sub">${esc(sub)}</div></div></div><div class="df-audit-chart-body">${safeChart(fn, data)}</div></div>`).join('');

  const deltaTiles = [
    ['Исправлено', s.fixed, 'is-ok', 'check-circle'],
    ['Новых', s.newFindings, 'is-info', 'info'],
    ['Ухудшилось', s.regressed, 'is-danger', 'alert-circle'],
    ['Сохраняется', s.persisting, 'is-warn', 'alert-triangle'],
  ].map(([label, value, cls, icon]) => `<div class="df-audit-delta-tile"><div class="df-audit-delta-tile-label df-inline-ico">${dfIcon(icon, { size: 12 })} ${esc(label)}</div><div class="df-audit-delta-tile-value mono">${esc(value)}</div></div>`).join('');

  return `<div class="df-audit-view" data-audit-analytics="v1"><div class="df-audit-head"><h3 class="df-audit-title df-inline-ico">${dfIcon('bar-chart')} Статистика и динамика аудитов</h3><div class="section-sub">Health Score, дельта находок и сравнение проектов по реальным запускам аудита.</div></div>${toolbar}${kpis}<div class="df-audit-charts">${chartCards}</div><div class="panel"><div class="panel-head"><div class="panel-title df-inline-ico">${dfIcon('clipboard-check', { size: 12 })} Что изменилось с прошлого аудита</div></div><div class="panel-body df-stack-sm"><div class="df-audit-delta-strip">${deltaTiles}</div><div class="df-audit-delta-list">${renderDeltaRows(s.deltaRows)}</div></div></div></div>`;
}

export function renderAuditAnalyticsMinimalCard(dashboard = {}) {
  const a = pickAnalytics(dashboard, {});
  const s = summaryOf(a);
  const hasAudits = a.allRuns.length > 0 || a.portfolio.length > 0;
  const jump = `<button type="button" class="btn btn-sm btn-primary" data-action="open-audit-analytics">Статистика ${dfIcon('arrow-right', { size: 12 })}</button>`;
  const body = hasAudits
    ? `<div class="df-audit-min-metrics"><div class="df-audit-min-metric"><div class="df-audit-kpi-label">Health Score</div><div class="df-audit-min-value mono">${esc(s.score)}<span class="df-audit-kpi-unit">/100</span><span class="df-audit-grade ${esc(gradeClass(s.grade))}">${esc(s.grade)}</span></div></div><div class="df-audit-min-metric"><div class="df-audit-kpi-label">Дельта</div><div class="df-audit-min-value mono"><span class="df-audit-delta ${s.deltaValue > 0 ? 'is-up' : s.deltaValue < 0 ? 'is-down' : 'is-flat'}">${esc(fmtDelta(s.deltaValue))}</span></div></div><div class="df-audit-min-metric"><div class="df-audit-kpi-label">P0 / P1</div><div class="df-audit-min-value mono ${s.openP0P1 > 0 ? 'df-text-danger' : 'df-text-ok'}">${esc(s.openP0P1)}</div></div></div>`
    : `<div class="df-audit-min-empty df-inline-ico">${dfIcon('bar-chart', { size: 12 })} Аудиты ещё не проводились — перейдите в статистику, чтобы запустить или посмотреть отчёты.</div>`;
  return `<div class="df-audit-min-card"><div class="df-between df-wrap"><strong class="df-inline-ico">${dfIcon('shield-check', { size: 12 })} Статистика аудитов</strong>${jump}</div>${body}</div>`;
}
