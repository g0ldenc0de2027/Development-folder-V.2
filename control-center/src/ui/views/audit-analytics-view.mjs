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
  ux: 'UX/UI', shelfware: 'Неподключено', tech_debt: 'Техдолг', tests: 'Тесты', ci: 'CI',
};
const SUB_LBL = {
  reliability: 'Надёжность', security: 'Безопасность', wiring: 'Подключённость',
  uxDesign: 'UX / Дизайн', testsCi: 'Тесты и CI',
};
const STATE_LBL = {
  VERIFIED: 'Подтверждено', UNVERIFIED: 'Не проверено', DISPUTED: 'Спорно', REFUTED: 'Опровергнуто',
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
    ? (detail.latestRun || base.latestRun || scopedRuns[0] || effectivePortfolio[0]?.latest || {})
    : ((hasDetailForProject && detail.latestRun) || scopedRuns[0] || matchedPortfolio?.latest || {});
  const findings = projectId === 'all'
    ? arr(detail.activeFindings || detail.findings || latest.findings || scopedRuns[0]?.findings)
    : arr((hasDetailForProject ? (detail.activeFindings || detail.findings) : null) || latest.findings || scopedRuns[0]?.findings);
  const selectedPortfolio = matchedPortfolio || effectivePortfolio.find((p) => p.projectId === String(latest.projectId || projectId)) || {};
  const subIndices = (hasDetailForProject && detail.subIndices) || latest.subIndices || base.subIndices || null;
  const counterfactuals = arr((hasDetailForProject && detail.counterfactuals) || base.counterfactuals);
  const sla = (hasDetailForProject && detail.sla) || base.sla || null;
  return {
    base, detail: hasDetailForProject ? detail : {}, portfolio: effectivePortfolio,
    allRuns, scopedRuns, latest, findings, selectedPortfolio, projectId,
    subIndices, counterfactuals, sla,
  };
}

function safeChart(fn, data) {
  try {
    const svg = fn(data);
    return typeof svg === 'string' && svg.trim() ? svg : EMPTY_CHART;
  } catch {
    return EMPTY_CHART;
  }
}

function renderDeltaRows(rows = [], ui = {}) {
  if (!rows.length) return '<div class="df-audit-empty-line">Изменений с прошлого аудита не зафиксировано.</div>';
  const focusIdx = Number.isInteger(ui.triageIdx) ? ui.triageIdx : -1;
  const slice = rows.slice(0, 40);
  const projId = ui.auditProjectId && ui.auditProjectId !== 'all' ? ui.auditProjectId : 'v2:main';
  return slice.map((r, idx) => {
    const sev = String(r?.severity || r?.priority || 'P3').toUpperCase();
    const cat = String(r?.category || '');
    const title = String(r?.title || r?.message || r?.description || '');
    const filePath = String(r?.filePath || r?.file_path || r?.path || '');
    const lineStart = num(r?.lineStart, 0);
    const loc = filePath ? (lineStart > 0 ? `${filePath}:${lineStart}` : filePath) : '—';
    const fp = String(r?.fingerprint || '');
    const snippetHash = String(r?.snippetHash || '');
    const vState = String(r?.verificationState || 'UNVERIFIED').toUpperCase();
    const cls = SEV_CLASSES[sev] || SEV_CLASSES.P3;
    const isFocused = idx === focusIdx;
    const suppressBtn = fp
      ? `<button type="button" class="btn btn-sm" data-action="audit-suppress-finding" data-fp="${esc(fp)}" data-project-id="${esc(projId)}" data-vendor="${esc(r?.vendor || '')}" data-snippet-hash="${esc(snippetHash)}" title="Пометить как неполезное (Tricorder)">Неполезно</button>`
      : '';
    const receipt = `<span class="df-audit-receipt mono">${esc(STATE_LBL[vState] || vState)}${snippetHash ? ` · ${esc(snippetHash.slice(0, 12))}` : ''}</span>`;
    return `<div class="df-audit-delta-row ${isFocused ? 'is-triage-focus' : ''}" data-audit-triage-item="${idx}"><span class="df-audit-sev ${cls}">${esc(sev)}</span><span class="df-audit-delta-cat">${esc(CAT_LBL[cat] || cat || '—')}</span><span class="df-audit-delta-title">${esc(title || 'Без названия')} ${receipt}</span><span class="df-audit-delta-file mono">${esc(loc)}</span><span class="df-audit-row-act">${suppressBtn}</span></div>`;
  }).join('');
}

function renderSubIndicesAndCounterfactuals(subIndices, counterfactuals, ui) {
  if (!subIndices || typeof subIndices !== 'object') return '';
  const keys = Object.keys(SUB_LBL);
  const tiles = keys.map((k) => {
    const entry = subIndices[k];
    const val = num(typeof entry === 'object' ? entry?.score : entry, 100);
    const g = (typeof entry === 'object' && entry?.grade) ? String(entry.grade) : gradeOf(val);
    const cnt = typeof entry === 'object' ? num(entry?.count, 0) : 0;
    const active = ui.activeSubindex === k;
    return `<button type="button" class="df-audit-sub-btn ${active ? 'is-active' : ''}" data-action="audit-drill-subindex" data-subindex="${esc(k)}"><span class="df-audit-kpi-label">${esc(SUB_LBL[k])} (${esc(cnt)})</span><span class="df-audit-sub-val mono">${esc(val)} <span class="df-audit-grade ${esc(gradeClass(g))}">${esc(g)}</span></span></button>`;
  }).join('');
  const activeEntry = ui.activeSubindex && Object.hasOwn(subIndices, ui.activeSubindex) ? subIndices[ui.activeSubindex] : null;
  const drillNote = activeEntry && typeof activeEntry === 'object'
    ? `<div class="section-sub mono">Срез «${esc(SUB_LBL[ui.activeSubindex] || ui.activeSubindex)}»: находок ${esc(num(activeEntry.count))} · штраф ${esc(num(activeEntry.penalty))}${activeEntry.p0Blocked ? ' · потолок P0' : ''}</div>`
    : '';
  const cfList = counterfactuals.slice(0, 4).map((cf) => `<span class="pill pill-info mono">${esc(cf.label || cf.target || 'Fix')}: +${esc(num(cf.scoreGain ?? cf.deltaScore ?? cf.gain ?? cf.points, 0))} (→ ${esc(num(cf.projectedScore, 0))})</span>`).join('');
  return `<div class="df-audit-sub-section"><div class="df-audit-sub-strip">${tiles}</div>${drillNote}${cfList ? `<div class="df-audit-cf-row"><span class="df-audit-export-label">Если исправить:</span>${cfList}</div>` : ''}</div>`;
}

function renderDiffPanel(a, ui) {
  const runs = a.scopedRuns.length ? a.scopedRuns : a.allRuns;
  const selA = ui.diffRunIdA || runs[1]?.id || runs[0]?.id || '';
  const selB = ui.diffRunIdB || runs[0]?.id || '';
  const opts = (selected) => runs.slice(0, 30).map((r) => `<option value="${esc(r.id)}" ${r.id === selected ? 'selected' : ''}>${esc(r.id)} · ${esc(String(r.createdAtUtc || '').slice(0, 10))} (${esc(num(r.healthScoreV2 ?? r.healthScore))})</option>`).join('');
  const diff = ui.diffResult?.delta || null;
  const diffSummary = diff
    ? `<div class="df-audit-diff-summary mono"><span class="df-text-ok">Исправлено: ${esc(countOf(diff.fixed))}</span> · <span class="df-text-info">Новых: ${esc(countOf(diff.newFindings))}</span> · <span class="df-text-danger">Ухудшилось: ${esc(countOf(diff.regressed))}</span> · <span class="df-text-warn">Сохраняется: ${esc(countOf(diff.persisting))}</span></div>`
    : '<div class="section-sub">Выберите два любых запуска и нажмите «Сравнить», чтобы увидеть точную дельту между версиями.</div>';
  return `<div class="panel"><div class="panel-head"><div class="panel-title df-inline-ico">${dfIcon('repeat', { size: 12 })} Сравнение любых двух аудитов (Diff)</div><div class="df-row-gap df-wrap"><select class="select" id="audit-diff-a" aria-label="Аудит A">${opts(selA)}</select><span class="df-audit-export-label">к</span><select class="select" id="audit-diff-b" aria-label="Аудит B">${opts(selB)}</select><button type="button" class="btn btn-sm" data-action="audit-run-diff">Сравнить</button></div></div><div class="panel-body">${diffSummary}</div></div>`;
}

function renderVendorPanel(ui) {
  const board = ui.vendorScoreboard;
  const vendors = arr(board?.vendors);
  const evalInfo = board?.recallEval;
  const body = vendors.length
    ? `<div class="df-audit-mini-grid">${vendors.map((v) => {
      const cls = v.tricorderStatus === 'AUTO_DEMOTE' ? 'pill-danger' : v.tricorderStatus === 'WATCH' ? 'pill-warn' : 'pill-ok';
      return `<div class="df-audit-mini-card"><div class="df-between"><strong class="mono">${esc(v.vendor)}</strong><span class="pill ${cls}">${esc(v.tricorderStatus || 'OK')}</span></div><div class="section-sub mono">Precision: <b>${esc(v.precisionPct ?? 0)}%</b> · verified ${esc(v.verified ?? 0)} / refuted ${esc(v.refuted ?? 0)}</div></div>`;
    }).join('')}</div>${evalInfo ? `<div class="section-sub mono">Recall self-test (синтетика): ${esc(evalInfo.caughtCount ?? 0)}/${esc(evalInfo.totalDefects ?? 0)} (${esc(evalInfo.recallPct ?? 0)}%), FP: ${esc(evalInfo.falsePositives ?? 0)}</div>` : ''}`
    : '<div class="section-sub">Нажмите «Обновить рейтинг», чтобы посчитать Tricorder Precision Scoreboard по верифицированным находкам и подавлениям.</div>';
  return `<div class="panel"><div class="panel-head"><div class="panel-title df-inline-ico">${dfIcon('shield-check', { size: 12 })} Точность ИИ-вендоров (Tricorder)</div><button type="button" class="btn btn-sm" data-action="audit-load-vendors">${dfIcon('refresh', { size: 12 })} Обновить рейтинг</button></div><div class="panel-body df-stack-sm">${body}</div></div>`;
}

function renderRemediationFactoryPanel(ui) {
  const hs = arr(ui.hotspotMap?.hotspots);
  const waves = arr(ui.wavePlan?.waves);
  const trace = arr(ui.traceLinks?.links);
  const hsBody = hs.length
    ? `<div class="df-audit-mini-list">${hs.slice(0, 8).map((h) => `<div class="df-audit-mini-row mono"><span class="pill ${h.riskBand === 'critical' ? 'pill-danger' : h.riskBand === 'high' ? 'pill-warn' : 'pill-info'}">${esc(h.hotspotScore)}</span><span class="df-audit-delta-title">${esc(h.filePath)}</span><span class="section-sub">churn ${esc(h.churn)} · blast ${esc(h.blastRadius)} · P0/P1 ${esc(h.openP0P1)}</span></div>`).join('')}</div>`
    : '<div class="section-sub">Карта hotspot-ов (churn × blast × audit density) ещё не загружена.</div>';
  const waveBody = waves.length
    ? `<div class="df-audit-mini-list">${waves.slice(0, 6).map((w) => `<div class="df-audit-mini-row mono"><span class="pill ${w.priority === 'P0' ? 'pill-danger' : 'pill-info'}">${esc(w.waveId)} · ${esc(w.priority)}</span><span class="df-audit-delta-title">${esc(w.itemCount)} задач · ${esc(w.fileCount)} файлов${w.requiresHumanGate ? ' · L3 Gate' : ''}</span><span class="section-sub">${esc(w.files.slice(0, 2).join(', '))}</span></div>`).join('')}</div><div class="section-sub mono">Dry-Run: конфликтов разведено ${esc(ui.wavePlan?.conflictAvoidedCount ?? 0)} · файлов в охвате ${esc(ui.wavePlan?.estimatedScopeFiles ?? 0)}</div>`
    : '<div class="section-sub">Нажмите «План волн», чтобы собрать непересекающийся Dry-Run план исправлений.</div>';
  const traceBody = trace.length
    ? `<div class="df-audit-mini-list">${trace.slice(0, 6).map((t) => `<div class="df-audit-mini-row mono"><span class="pill">${esc(t.improvementId)}</span><span class="df-audit-delta-title">${esc(t.title)}</span><span class="section-sub">${esc(t.auditIds.join(','))}${t.prs.length ? ` · PR #${esc(t.prs.map((p) => p.number).join(',#'))}` : ''}</span></div>`).join('')}</div>`
    : '<div class="section-sub">Трассировка связей IMP ↔ PR ↔ AUD ещё не загружена.</div>';
  return `<div class="df-audit-charts"><div class="panel"><div class="panel-head"><div class="panel-title df-inline-ico">${dfIcon('alert-triangle', { size: 12 })} Карта Hotspot-ов</div><button type="button" class="btn btn-sm" data-action="audit-load-hotspots">Построить</button></div><div class="panel-body df-stack-sm">${hsBody}</div></div><div class="panel"><div class="panel-head"><div class="panel-title df-inline-ico">${dfIcon('git-pull-request', { size: 12 })} Auto-Wave Plan (Dry-Run)</div><div class="df-row-gap"><button type="button" class="btn btn-sm" data-action="audit-plan-waves">План волн</button><button type="button" class="btn btn-sm" data-action="audit-load-trace">IMP-PR-AUD</button></div></div><div class="panel-body df-stack-sm">${waveBody}${trace.length ? `<div class="df-audit-trace-sep">${traceBody}</div>` : ''}</div></div></div>`;
}

function summaryOf(a) {
  const latest = a.latest;
  const delta = a.detail.delta || a.selectedPortfolio.delta || latest.delta || a.base.delta || {};
  const scoreV2 = latest.healthScoreV2;
  const score = num(scoreV2 ?? latest.healthScore ?? latest.score, scoreFromCounts(latest.counts));
  const grade = gradeOf(score);
  const deltaValue = num(delta.healthDelta ?? a.selectedPortfolio.delta?.healthDelta, 0);
  const fixed = countOf(delta.fixed);
  const newFindings = countOf(delta.newFindings);
  const regressed = countOf(delta.regressed);
  const persisting = countOf(delta.persisting);
  const counts = latest.counts || {};
  const openP0 = num(counts.p0, 0) || a.findings.filter((f) => String(f.severity).toUpperCase() === 'P0').length;
  const openP0P1 = openP0 + (num(counts.p1, 0) || a.findings.filter((f) => String(f.severity).toUpperCase() === 'P1').length);
  const runCount = a.projectId === 'all'
    ? (a.portfolio.reduce((s, p) => s + num(p.totalRuns), 0) || a.allRuns.length || a.scopedRuns.length)
    : num(a.selectedPortfolio.totalRuns, a.scopedRuns.length);
  const rows = arr(delta.rows || delta.changes || delta.items);
  const deltaRows = rows.length ? rows : [...arr(delta.newFindings), ...arr(delta.regressed), ...arr(delta.persisting), ...arr(delta.fixed)];
  return { latest, delta, score, isV2: scoreV2 != null, grade, deltaValue, fixed, newFindings, regressed, persisting, openP0, openP0P1, runCount, deltaRows };
}

export function renderAuditAnalyticsView(dashboard = {}, state = {}) {
  const a = pickAnalytics(dashboard, state);
  const ui = state?.impJournal || {};
  const s = summaryOf(a);
  ui.triageRowCount = Math.min(40, s.deltaRows.length);
  const options = a.portfolio;
  const deltaTrend = s.deltaValue > 0 ? 'is-up' : s.deltaValue < 0 ? 'is-down' : 'is-flat';

  const launcher = `<div class="df-audit-launcher" role="group" aria-label="Запуск комбайна аудита"><button type="button" class="btn btn-sm btn-primary" data-action="audit-run-combine" data-profile="A1" ${ui.combineBusy ? 'disabled' : ''}>${dfIcon('play', { size: 12 })} A1 (0 ток.)</button><button type="button" class="btn btn-sm" data-action="audit-run-combine" data-profile="A2" ${ui.combineBusy ? 'disabled' : ''}>A2 (Шарды)</button><button type="button" class="btn btn-sm" data-action="audit-run-combine" data-profile="A3" ${ui.combineBusy ? 'disabled' : ''}>A3 (Полный)</button><button type="button" class="btn btn-sm" data-action="audit-run-hygiene" ${ui.hygieneBusy ? 'disabled' : ''}>${dfIcon('sparkles', { size: 12 })} Hygiene</button></div>`;
  const toolbar = `<div class="df-audit-toolbar"><div class="df-audit-toolbar-left"><label class="df-audit-select-wrap" for="audit-project-select">${dfIcon('file', { size: 12 })}<span class="sr-only">Проект</span><select class="select" id="audit-project-select"><option value="all" ${a.projectId === 'all' ? 'selected' : ''}>Все проекты</option>${options.map((p) => {
    const pid = String(p?.projectId || p?.id || '');
    return pid ? `<option value="${esc(pid)}" ${a.projectId === pid ? 'selected' : ''}>${esc(p?.projectName || p?.name || pid)}</option>` : '';
  }).join('')}</select></label><button type="button" class="btn btn-sm" data-action="audit-refresh-analytics" ${ui.auditBusy ? 'disabled' : ''}>${dfIcon('refresh', { size: 12, className: ui.auditBusy ? 'df-spin' : '' })} ${ui.auditBusy ? 'Обновляю…' : 'Обновить'}</button>${launcher}</div><div class="df-audit-toolbar-right"><span class="df-audit-export-label">Экспорт:</span><button type="button" class="btn btn-sm" data-action="audit-export-report" data-format="sarif">${dfIcon('shield-check', { size: 12 })} SARIF</button><button type="button" class="btn btn-sm" data-action="audit-export-report" data-format="html">${dfIcon('file-code', { size: 12 })} HTML</button><button type="button" class="btn btn-sm" data-action="audit-export-report" data-format="markdown">${dfIcon('file', { size: 12 })} MD</button><button type="button" class="btn btn-sm" data-action="audit-export-report" data-format="json">${dfIcon('clipboard-check', { size: 12 })} JSON</button></div></div>`;

  const cs = ui.combineStatus;
  const statusBar = cs
    ? `<div class="df-audit-status-bar is-${esc(cs.status === 'complete' ? 'ok' : cs.status === 'failed' ? 'danger' : 'warn')}" role="status"><span class="df-inline-ico">${dfIcon(cs.status === 'complete' ? 'check-circle' : cs.status === 'failed' ? 'alert-circle' : 'info', { size: 12 })} ${esc(cs.message)}</span></div>`
    : '';
  const undoBar = ui.lastSuppression?.id
    ? `<div class="df-audit-undo-bar" role="status"><span>Подавлена находка #${esc(ui.lastSuppression.id)}.</span><button type="button" class="btn btn-sm" data-action="audit-undo-suppression" data-suppression-id="${esc(ui.lastSuppression.id)}">Отменить (Undo)</button></div>`
    : '';

  const hasScopedData = a.projectId === 'all'
    ? (a.scopedRuns.length > 0 || a.allRuns.length > 0 || a.portfolio.length > 0)
    : (a.scopedRuns.length > 0 || Boolean(a.latest?.id));
  if (!hasScopedData) {
    return `<div class="df-audit-view" data-audit-analytics="empty"><div class="df-audit-head"><h3 class="df-audit-title df-inline-ico">${dfIcon('bar-chart')} Комбайн качества и динамика аудитов</h3><div class="section-sub">Health Score v2, верификация доказательств, Hotspot Map и Auto-Wave план.</div></div>${toolbar}${statusBar}${undoBar}<div class="df-audit-empty sub-box"><div class="df-audit-empty-ico">${dfIcon('bar-chart', { size: 24 })}</div><strong>Аудитов пока нет</strong><div class="section-sub">Запустите A1 (0 токенов) или внесите находки из отчёта ИИ — здесь появятся Health Score v2, 5 субиндексов, сравнение аудитов и карта hotspot-ов.</div><button type="button" class="btn btn-sm btn-primary" data-action="audit-run-combine" data-profile="A1">${dfIcon('play', { size: 12 })} Запустить A1 (0 ток.)</button></div></div>`;
  }

  const p0CeilingBadge = s.openP0 > 0 ? '<span class="pill pill-danger">Потолок P0 &lt;= 49</span>' : '';
  const kpis = `<div class="df-audit-kpi-strip"><div class="df-audit-kpi-card"><div class="df-audit-kpi-label">Health Score ${s.isV2 ? 'v2' : ''}</div><div class="df-audit-kpi-main"><span class="df-audit-kpi-value mono">${esc(s.score)}</span><span class="df-audit-kpi-unit">/100</span><span class="df-audit-grade ${esc(gradeClass(s.grade))}">${esc(s.grade)}</span>${p0CeilingBadge}</div></div><div class="df-audit-kpi-card"><div class="df-audit-kpi-label">Дельта к прошлому аудиту</div><div class="df-audit-kpi-value mono"><span class="df-audit-delta ${deltaTrend}">${esc(fmtDelta(s.deltaValue))}</span></div></div><div class="df-audit-kpi-card"><div class="df-audit-kpi-label">Открытые P0 / P1</div><div class="df-audit-kpi-value mono ${s.openP0P1 > 0 ? 'df-text-danger' : 'df-text-ok'}">${esc(s.openP0P1)}</div></div><div class="df-audit-kpi-card"><div class="df-audit-kpi-label">Проведено аудитов</div><div class="df-audit-kpi-value mono">${esc(s.runCount)}</div></div></div>`;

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

  const triageControls = `<div class="df-row-gap"><span class="df-audit-export-label">Триаж j/k:</span><button type="button" class="btn btn-sm" data-action="audit-triage-step" data-dir="-1" aria-label="Предыдущая находка">Пред. (k)</button><button type="button" class="btn btn-sm" data-action="audit-triage-step" data-dir="1" aria-label="Следующая находка">След. (j)</button></div>`;

  return `<div class="df-audit-view" data-audit-analytics="v2"><div class="df-audit-head"><h3 class="df-audit-title df-inline-ico">${dfIcon('bar-chart')} Комбайн качества и динамика аудитов</h3><div class="section-sub">Health Score v2, верификация доказательств, Diff, Hotspot Map и Auto-Wave Dry-Run план.</div></div>${toolbar}${statusBar}${undoBar}${kpis}${renderSubIndicesAndCounterfactuals(a.subIndices, a.counterfactuals, ui)}<div class="df-audit-charts">${chartCards}</div>${renderDiffPanel(a, ui)}<div class="panel"><div class="panel-head"><div class="panel-title df-inline-ico">${dfIcon('clipboard-check', { size: 12 })} Дельта находок и квитанции доказательств</div>${triageControls}</div><div class="panel-body df-stack-sm"><div class="df-audit-delta-strip">${deltaTiles}</div><div class="df-audit-delta-list">${renderDeltaRows(s.deltaRows, ui)}</div></div></div>${renderVendorPanel(ui)}${renderRemediationFactoryPanel(ui)}</div>`;
}

export function renderAuditAnalyticsMinimalCard(dashboard = {}) {
  const a = pickAnalytics(dashboard, {});
  const s = summaryOf(a);
  const hasAudits = a.allRuns.length > 0 || a.portfolio.length > 0;
  const jump = `<button type="button" class="btn btn-sm btn-primary" data-action="open-audit-analytics">Статистика ${dfIcon('arrow-right', { size: 12 })}</button>`;
  const body = hasAudits
    ? `<div class="df-audit-min-metrics"><div class="df-audit-min-metric"><div class="df-audit-kpi-label">Health Score ${s.isV2 ? 'v2' : ''}</div><div class="df-audit-min-value mono">${esc(s.score)}<span class="df-audit-kpi-unit">/100</span><span class="df-audit-grade ${esc(gradeClass(s.grade))}">${esc(s.grade)}</span></div></div><div class="df-audit-min-metric"><div class="df-audit-kpi-label">Дельта</div><div class="df-audit-min-value mono"><span class="df-audit-delta ${s.deltaValue > 0 ? 'is-up' : s.deltaValue < 0 ? 'is-down' : 'is-flat'}">${esc(fmtDelta(s.deltaValue))}</span></div></div><div class="df-audit-min-metric"><div class="df-audit-kpi-label">P0 / P1</div><div class="df-audit-min-value mono ${s.openP0P1 > 0 ? 'df-text-danger' : 'df-text-ok'}">${esc(s.openP0P1)}</div></div></div>`
    : `<div class="df-audit-min-empty df-inline-ico">${dfIcon('bar-chart', { size: 12 })} Аудиты ещё не проводились — перейдите в статистику, чтобы запустить или посмотреть отчёты.</div>`;
  return `<div class="df-audit-min-card"><div class="df-between df-wrap"><strong class="df-inline-ico">${dfIcon('shield-check', { size: 12 })} Статистика аудитов</strong>${jump}</div>${body}</div>`;
}
