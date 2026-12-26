import { esc } from '../components.mjs';
import { dfIcon } from '../df-icons.mjs';
import { registerView } from './registry.mjs';
import { renderAuditAnalyticsView } from './audit-analytics-view.mjs';
import { handleAuditAnalyticsAction } from './audit-analytics-actions.mjs';
import {
  evaluateSharedKbPromotionGates,
  IMPROVEMENT_CATEGORIES,
  IMPROVEMENT_SEVERITIES,
} from '../../core/improvement-journal-logic.mjs';

const ST_LBL = {
  new: 'Новая', kb_filtered: 'Фильтр БЗ', inspecting: 'Инспекция', approved: 'Одобрена',
  approved_later: 'Позже', in_progress: 'В работе', auto_fixed: 'Авто-фикс',
  fixed: 'Исправлена', rejected: 'Отклонена', deferred: 'Отложена',
};
const KB_LBL = {
  journal: 'Журнал', local_kb: 'Локальная KB2',
  shared_kb_quarantine: 'Карантин БЗ', shared_kb_promoted: 'Общая БЗ',
};
const CAT_LBL = {
  bug: 'Баг', security: 'Безопасность', performance: 'Производ.',
  architecture: 'Архитектура', ux: 'UX/UI', shelfware: 'Неподключено',
  tech_debt: 'Техдолг', tests: 'Тесты',
};
const SEV_CLS = { P0: 'pill-danger', P1: 'pill-warn', P2: 'pill-info', P3: '' };

function filterItems(items, ui) {
  const proj = ui.filterProject || 'all';
  const st = ui.filterStatus || 'all';
  const tr = ui.filterTrack || 'all';
  const q = String(ui.search || '').trim().toLowerCase();
  return items.filter((it) => {
    if (proj !== 'all' && it.projectId !== proj) return false;
    if (st !== 'all' && it.status !== st) return false;
    if (tr !== 'all' && it.track !== tr) return false;
    if (q && !`${it.id} ${it.title} ${it.description} ${(it.filePaths || []).join(' ')}`.toLowerCase().includes(q)) return false;
    return true;
  });
}

function renderFormPanel(ui) {
  if (ui.openForm === 'add') {
    return `<div class="panel"><div class="panel-body df-stack-sm"><div class="df-between"><strong>Добавить находку</strong><button type="button" class="btn btn-sm" data-action="imp-close-form">${dfIcon('close', { size: 12 })}</button></div><div class="field-row df-wrap"><div class="field"><label for="imp-add-title">Заголовок</label><input class="input" id="imp-add-title" placeholder="Коротко: что улучшить или исправить" /></div><div class="field"><label for="imp-add-cat">Категория</label><select class="select" id="imp-add-cat">${IMPROVEMENT_CATEGORIES.map((c) => `<option value="${c}">${esc(CAT_LBL[c] || c)}</option>`).join('')}</select></div><div class="field"><label for="imp-add-sev">Приоритет</label><select class="select" id="imp-add-sev">${IMPROVEMENT_SEVERITIES.map((s) => `<option value="${s}" ${s === 'P2' ? 'selected' : ''}>${s}</option>`).join('')}</select></div></div><div class="field"><label for="imp-add-files">Файлы (через запятую)</label><input class="input mono" id="imp-add-files" placeholder="control-center/src/..." /></div><div class="field"><label for="imp-add-desc">Описание</label><textarea class="input" rows="2" id="imp-add-desc" placeholder="Контекст, риск и ожидаемый эффект"></textarea></div><div class="df-row-gap df-wrap"><button type="button" class="btn btn-sm btn-primary" data-action="imp-submit-add" data-track="journal">В Журнал (L2/L3)</button><button type="button" class="btn btn-sm" data-action="imp-submit-add" data-track="fast_fix">Логировать Fast-Fix (L1)</button></div></div></div>`;
  }
  if (ui.openForm === 'import') {
    return `<div class="panel"><div class="panel-body df-stack-sm"><div class="df-between"><strong>Импорт находок любого ИИ-аудита (JSON / Markdown)</strong><button type="button" class="btn btn-sm" data-action="imp-close-form">${dfIcon('close', { size: 12 })}</button></div><div class="field-row df-wrap"><div class="field"><label for="imp-imp-vendor">Автор аудита (для слепой проверки)</label><select class="select" id="imp-imp-vendor"><option value="openai">Codex / OpenAI</option><option value="google">Antigravity / Gemini</option><option value="tencent">WorkBuddy / Hy4.1</option><option value="xiaomi">Xiaomi MiMo</option><option value="deepseek">DeepSeek</option><option value="moonshot">Kimi</option><option value="zhipu">ZCode / GLM</option><option value="minimax">Qoder / MiniMax</option><option value="unknown">Другой / не указан</option></select></div><div class="field"><label for="imp-imp-source">Источник</label><input class="input mono" id="imp-imp-source" value="ai_audit" /></div></div><div class="field"><label for="imp-imp-payload">Вставьте JSON или Markdown-список (- ... / 1. ...)</label><textarea class="input mono" rows="4" id="imp-imp-payload" placeholder="- P1: описание находки в \`src/file.mjs\`"></textarea></div><div><button type="button" class="btn btn-sm btn-primary" data-action="imp-submit-import">Разобрать, дедуплицировать и проверить БЗ</button></div></div></div>`;
  }
  return '';
}

function renderDetail(item) {
  if (!item) return '<div class="sub-box df-empty-box"><div class="section-sub">Выберите запись слева или добавьте находку.</div></div>';
  const kb = item.kbCheck || {};
  const v = item.verdict || {};
  const gates = evaluateSharedKbPromotionGates(item);
  const inspList = Array.isArray(item.inspections) ? item.inspections : [];
  const timeline = Array.isArray(item.timeline) ? item.timeline : [];
  const busy = Boolean(item._busy);
  return `<div class="panel"><div class="panel-head"><div class="panel-title mono">${esc(item.id)} · ${esc(item.title)}</div><div class="df-row-gap"><span class="pill ${SEV_CLS[item.severity] || ''}">${esc(item.severity)}</span><span class="pill">${esc(item.autonomyLevel)}</span><span class="pill pill-info">${esc(ST_LBL[item.status] || item.status)}</span></div></div><div class="panel-body df-stack-md">`
    + `<div class="section-sub">${esc(item.description)}</div>`
    + `<div class="section-sub mono">Проект: <b>${esc(item.projectName || item.projectId)}</b> · Категория: ${esc(CAT_LBL[item.category] || item.category)} · Повторы: ×${esc(item.repeatCount || 1)} · Память: ${esc(KB_LBL[item.kbTier] || item.kbTier)}${item.filePaths?.length ? ` · Файлы: ${esc(item.filePaths.join(', '))}` : ''}</div>`
    + `<div class="sub-box df-stack-sm"><div class="df-between df-wrap"><strong class="df-inline-ico">${dfIcon('database', { size: 12 })} Фильтр БЗ (0 токенов)</strong><button type="button" class="btn btn-sm" data-action="imp-run-kb-check" data-id="${esc(item.id)}" ${busy ? 'disabled' : ''}>Перепроверить БЗ</button></div><div class="section-sub">Проверено: ${esc(kb.checkedRecords ?? 0)} · Совпадений: ${esc(kb.matches?.length || 0)} · Конфликтов: ${esc(kb.contradictions?.length || 0)} · Рекомендация: <span class="mono">${esc(kb.recommendation || '—')}</span></div>${(kb.contradictions || []).map((c) => `<div class="section-sub df-text-danger">Конфликт: ${esc(c.recordId)} — ${esc(c.title)} (${esc(c.reason)})</div>`).join('')}${(kb.matches || []).slice(0, 3).map((m) => `<div class="section-sub mono">• ${esc(m.id)} (${esc(m.scope)}): ${esc(m.title)}</div>`).join('')}</div>`
    + `<div class="sub-box df-stack-sm"><div class="df-between df-wrap"><strong class="df-inline-ico">${dfIcon('shield-check', { size: 12 })} Слепой трибунал ИИ-инспекторов</strong><div class="df-row-gap df-wrap"><button type="button" class="btn btn-sm btn-primary" data-action="imp-inspect" data-tier="auto" data-id="${esc(item.id)}" ${busy ? 'disabled' : ''}>Инспекция (Free/Cheap)</button><button type="button" class="btn btn-sm" data-action="imp-inspect" data-tier="heavy" data-id="${esc(item.id)}" ${busy ? 'disabled' : ''}>Глубокая (P0/Pro)</button></div></div><div class="section-sub">${esc(v.summary || 'Инспекция ещё не проводилась.')}${v.verdict ? ` Вердикт: <b class="mono">${esc(v.verdict)}</b>${v.quorumReached ? ' (кворум)' : ''}` : ''}</div>${inspList.map((ins) => `<div class="df-list-row section-sub"><strong>${esc(ins.inspectorProvider)} / ${esc(ins.inspectorModel)}</strong> · <span class="mono">${esc(ins.verdict)}</span> (${Math.round((ins.confidence || 0) * 100)}%) — ${esc(ins.rationale)}</div>`).join('')}</div>`
    + `<div class="sub-box df-stack-sm"><strong>Действия и 3-уровневая память</strong><div class="field"><label for="imp-guard-input">Защитный тест / метрика (нужно для Общей БЗ)</label><input class="input mono" id="imp-guard-input" value="${esc(item.guardTest || item.afterMetric || '')}" placeholder="test/my-guard.test.mjs или -40% latency" /></div><div class="df-row-gap df-wrap"><button type="button" class="btn btn-sm" data-action="imp-status" data-status="in_progress" data-id="${esc(item.id)}">В работу</button><button type="button" class="btn btn-sm btn-primary" data-action="imp-status" data-status="fixed" data-id="${esc(item.id)}">Исправлено</button><button type="button" class="btn btn-sm" data-action="imp-status" data-status="deferred" data-id="${esc(item.id)}">Отложить</button><button type="button" class="btn btn-sm" data-action="imp-status" data-status="rejected" data-id="${esc(item.id)}">Отклонить</button><button type="button" class="btn btn-sm" data-action="imp-save-local-kb" data-id="${esc(item.id)}">В локальную KB2</button><button type="button" class="btn btn-sm" data-action="imp-promote-shared-kb" data-id="${esc(item.id)}">В карантин Общей БЗ</button></div><div class="section-sub">${gates.gates.map((g) => `<span class="${g.ok ? 'df-text-ok' : 'df-text-warn'}">${g.ok ? 'OK' : 'НЕТ'} · ${esc(g.label)}</span>`).join(' | ')}</div></div>`
    + `<div class="sub-box df-stack-sm"><strong>Хронология действий (${timeline.length})</strong>${timeline.length ? timeline.slice(0, 12).map((ev) => `<div class="df-list-row section-sub"><span class="mono">${esc(String(ev.createdAtUtc || '').slice(0, 16).replace('T', ' '))}</span> · <b>${esc(ev.actor)}</b> — ${esc(ev.summary)}</div>`).join('') : '<div class="section-sub">Событий пока нет.</div>'}</div>`
    + `</div></div>`;
}

export function renderImprovementJournalView(dashboard = {}, state = {}) {
  const sum = dashboard?.summaries?.['improvement-journal'] || {};
  const stats = sum.stats || { total: 0, fastFixed: 0, awaitingDecision: 0, inspectionsCount: 0, totalRepeatsPrevented: 0, byKbTier: {}, projects: [] };
  const rawItems = Array.isArray(sum.items) ? sum.items : [];
  const ui = state.impJournal || {};
  const items = filterItems(rawItems, ui);
  const selectedId = ui.selectedId || items[0]?.id || sum.selectedDefaultId || '';
  const hydrated = ui.selectedDetail && ui.selectedDetail.id === selectedId ? ui.selectedDetail : items.find((x) => x.id === selectedId) || null;
  const projects = Array.isArray(stats.projects) ? stats.projects : [];
  const kbCount = (stats.byKbTier?.local_kb || 0) + (stats.byKbTier?.shared_kb_quarantine || 0) + (stats.byKbTier?.shared_kb_promoted || 0);
  const sched = sum.nightlySchedule || {};
  const ns = ui.nightlySummary || null;
  const nsTime = ns?.ranAtUtc ? String(ns.ranAtUtc).slice(11, 16) : '';
  const schedPill = sched.configured
    ? `<span class="pill pill-info df-inline-ico" title="${esc(sched.displayName || 'Ночной аудит')}">${dfIcon('clock', { size: 12 })} ${esc(sched.scheduleLabel || '03:00 MSK')}</span>`
    : '';
  const nightlyBanner = ns
    ? `<div class="sub-box df-between df-wrap"><div class="section-sub mono">Ночной аудит${nsTime ? ` (${esc(nsTime)} UTC)` : ''}: живые <b>${esc(ns.shelfware?.totals?.live ?? 0)}</b> · регрессии <b>${esc(ns.shelfware?.totals?.unwired ?? 0)}</b> · новых <b>${esc(ns.seeded?.createdCount ?? 0)}</b> · проверено ИИ <b>${esc(ns.inspection?.inspectedCount ?? 0)}</b>${(ns.inspection?.unavailableCount || 0) > 0 ? ` · недоступно <b>${esc(ns.inspection.unavailableCount)}</b>` : ''}</div><span class="pill ${ns.ok ? 'pill-ok' : 'pill-warn'}">${ns.ok ? 'OK' : 'CHECK'}</span></div>`
    : '';

  const subtab = ui.subtab === 'analytics' ? 'analytics' : 'journal';
  const subtabBar = `<div class="df-imp-subtabs" role="tablist" aria-label="Разделы журнала улучшений"><button type="button" class="df-imp-subtab ${subtab === 'journal' ? 'is-active' : ''}" role="tab" aria-selected="${subtab === 'journal'}" data-action="imp-subtab" data-subtab="journal">${dfIcon('clipboard-check', { size: 12 })} Журнал находок</button><button type="button" class="df-imp-subtab ${subtab === 'analytics' ? 'is-active' : ''}" role="tab" aria-selected="${subtab === 'analytics'}" data-action="imp-subtab" data-subtab="analytics">${dfIcon('bar-chart', { size: 12 })} Статистика аудитов</button></div>`;
  if (subtab === 'analytics') {
    return `<div class="df-min-page" data-improvement-journal="v1"><div class="df-min-head"><div><h2 class="df-h2 df-inline-ico">${dfIcon('sparkles')} Журнал улучшений</h2><div class="section-sub">Статистика и динамика аудитов по проектам.</div></div></div>${subtabBar}${renderAuditAnalyticsView(dashboard, state)}</div>`;
  }

  return `<div class="df-min-page" data-improvement-journal="v1"><div class="df-min-head"><div><h2 class="df-h2 df-inline-ico">${dfIcon('sparkles')} Журнал улучшений</h2><div class="section-sub">Fast-Fix сразу на месте · серьёзное и аудиты → фильтр БЗ (0 ток.) → слепой трибунал ИИ → память KB2 / Общая БЗ.</div></div><div class="df-row-gap df-wrap">${schedPill}<button type="button" class="btn btn-sm btn-primary" data-action="imp-run-nightly" ${ui.nightlyBusy ? 'disabled' : ''}>${dfIcon('moon', { size: 12 })} ${ui.nightlyBusy ? 'Аудит...' : 'Ночной аудит (Free)'}</button><button type="button" class="btn btn-sm" data-action="imp-run-shelfware">${dfIcon('search', { size: 12 })} Аудит модулей</button><button type="button" class="btn btn-sm" data-action="imp-seed-shelfware">${dfIcon('database', { size: 12 })} Внести в Журнал</button><button type="button" class="btn btn-sm" data-action="imp-toggle-add">${dfIcon('plus', { size: 12 })} Находка</button><button type="button" class="btn btn-sm" data-action="imp-toggle-import">${dfIcon('file-code', { size: 12 })} Импорт аудита ИИ</button></div></div>`
    + subtabBar
    + nightlyBanner
    + (ui.shelfwareSummary && !nightlyBanner ? `<div class="sub-box df-between df-wrap"><div class="section-sub mono">No-Shelfware: живые <b>${esc(ui.shelfwareSummary.totals?.live ?? 0)}</b> · спящие <b>${esc(ui.shelfwareSummary.totals?.sleeping ?? 0)}</b> · регрессии <b>${esc(ui.shelfwareSummary.totals?.unwired ?? 0)}</b> · мёртвые UI-кнопки <b>${esc(ui.shelfwareSummary.totals?.deadUiActions ?? 0)}</b></div><span class="pill ${ui.shelfwareSummary.status === 'pass' ? 'pill-ok' : 'pill-warn'}">${ui.shelfwareSummary.status === 'pass' ? 'PASS' : 'CHECK'}</span></div>` : '')
    + `<div class="kpi-grid"><div class="kpi-card"><div class="kpi-label">Всего записей</div><div class="kpi-value mono">${esc(stats.total)}</div></div><div class="kpi-card"><div class="kpi-label">Fast-Fix (L1)</div><div class="kpi-value mono df-text-ok">${esc(stats.fastFixed)}</div></div><div class="kpi-card"><div class="kpi-label">Ждут решения</div><div class="kpi-value mono">${esc(stats.awaitingDecision)}</div></div><div class="kpi-card"><div class="kpi-label">Инспекции / В БЗ</div><div class="kpi-value mono">${esc(stats.inspectionsCount)} / ${esc(kbCount)}</div></div></div>`
    + renderFormPanel(ui)
    + `<div class="panel"><div class="panel-body df-row-gap df-wrap"><select class="select" id="imp-filter-project" aria-label="Проект"><option value="all">Все проекты</option>${projects.map((p) => `<option value="${esc(p.id)}" ${ui.filterProject === p.id ? 'selected' : ''}>${esc(p.name || p.id)}</option>`).join('')}</select><select class="select" id="imp-filter-status" aria-label="Статус"><option value="all">Все статусы</option>${Object.entries(ST_LBL).map(([k, v]) => `<option value="${k}" ${ui.filterStatus === k ? 'selected' : ''}>${esc(v)}</option>`).join('')}</select><select class="select" id="imp-filter-track" aria-label="Трек"><option value="all">Оба трека</option><option value="journal" ${ui.filterTrack === 'journal' ? 'selected' : ''}>Журнал (L2/L3)</option><option value="fast_fix" ${ui.filterTrack === 'fast_fix' ? 'selected' : ''}>Fast-Fix (L1)</option></select><input class="input df-flex-input" id="imp-filter-search" aria-label="Поиск" placeholder="Поиск по ID, названию, файлу..." value="${esc(ui.search || '')}" /><button type="button" class="btn btn-sm" data-action="imp-apply-search">${dfIcon('search', { size: 12 })}</button></div></div>`
    + `<div class="split-2"><div class="panel"><div class="panel-body df-stack-sm">${items.length ? items.map((it) => `<button type="button" class="df-list-row df-between df-full-w ${it.id === selectedId ? 'is-active' : ''}" data-action="imp-select" data-id="${esc(it.id)}"><div><div class="mono"><strong>${esc(it.id)}</strong> ${esc(it.title)}</div><div class="section-sub">${esc(it.projectName || it.projectId)} · ×${esc(it.repeatCount || 1)} · ${esc(KB_LBL[it.kbTier] || it.kbTier)}</div></div><div class="df-row-gap"><span class="pill ${SEV_CLS[it.severity] || ''}">${esc(it.severity)}</span><span class="pill">${esc(ST_LBL[it.status] || it.status)}</span></div></button>`).join('') : '<div class="section-sub">Записей по текущим фильтрам нет.</div>'}</div></div><div>${renderDetail(hydrated)}</div></div></div>`;
}

registerView({
  id: 'improvement-journal',
  render(state) {
    return renderImprovementJournalView(state?.dashboard || {}, state || {});
  },
});

export async function handleImprovementJournalAction(action, btn, deps = {}) {
  const { state, transport, refreshDashboard, render, addToast } = deps;
  state.impJournal = state.impJournal || {};
  const ui = state.impJournal;
  const loadDetail = async (id) => {
    if (!id) return;
    const res = await transport.callTool('app_improvement_journal_action', { action: 'get', id });
    const sc = res?.structuredContent || res;
    if (sc?.item) { ui.selectedId = id; ui.selectedDetail = sc.item; }
  };

  if (action === 'imp-subtab') {
    ui.subtab = btn?.dataset?.subtab === 'analytics' ? 'analytics' : 'journal';
    render?.();
    return true;
  }
  if (await handleAuditAnalyticsAction(action, btn, deps)) return true;
  if (action === 'audit-select-project' || action === 'audit-refresh-analytics') {
    const doc = typeof document !== 'undefined' ? document : null;
    const projectId = String(btn?.dataset?.projectId || ui.auditProjectId || doc?.getElementById('audit-project-select')?.value || 'all');
    const changedProject = action === 'audit-select-project' && ui.auditProjectId !== projectId;
    ui.auditProjectId = projectId;
    const reqToken = (Number(ui.auditReqToken) || 0) + 1;
    ui.auditReqToken = reqToken;
    if (changedProject) {
      ui.hotspotMap = null;
      ui.wavePlan = null;
      ui.traceLinks = null;
      ui.diffResult = null;
      ui.vendorScoreboard = null;
      ui.triageIdx = -1;
    }
    if (action === 'audit-refresh-analytics') ui.auditBusy = true;
    render?.();
    try {
      if (!transport?.callTool) return true;
      const res = await transport.callTool('app_improvement_journal_action', { action: 'get_audit_analytics', projectId: projectId === 'all' ? '' : projectId });
      if (ui.auditReqToken !== reqToken) return true;
      const sc = res?.structuredContent || res;
      if (sc?.ok === false || res?.isError) {
        if (action === 'audit-select-project') ui.auditDetail = null;
        addToast?.(sc?.guidance || sc?.error || sc?.code || 'Не удалось загрузить статистику аудитов', 'err');
      } else {
        ui.auditDetail = sc;
        if (action === 'audit-refresh-analytics') {
          await refreshDashboard?.(true);
          addToast?.('Статистика аудитов обновлена');
        }
      }
    } catch (err) {
      if (ui.auditReqToken !== reqToken) return true;
      if (action === 'audit-select-project') ui.auditDetail = null;
      addToast?.(`Ошибка загрузки статистики аудитов: ${err?.message || err}`, 'err');
    } finally {
      if (action === 'audit-refresh-analytics' && ui.auditReqToken === reqToken) ui.auditBusy = false;
      render?.();
    }
    return true;
  }
  if (action === 'audit-export-report') {
    const projectId = String(btn?.dataset?.projectId || ui.auditProjectId || document.getElementById('audit-project-select')?.value || 'all');
    const format = String(btn?.dataset?.format || 'html');
    try {
      if (!transport?.callTool) { addToast?.('Транспорт недоступен для экспорта отчёта', 'err'); return true; }
      const res = await transport.callTool('app_improvement_journal_action', { action: 'export_audit_report', projectId: projectId === 'all' ? '' : projectId, format });
      const sc = res?.structuredContent || res;
      if (sc?.ok === false || res?.isError) {
        addToast?.(sc?.guidance || sc?.error || sc?.code || 'Ошибка экспорта отчёта', 'err');
        return true;
      }
      const report = sc?.report && typeof sc.report === 'object' ? sc.report : sc;
      const raw = report?.content ?? sc?.content ?? sc?.markdown ?? sc?.html ?? sc?.json ?? (Array.isArray(res?.content) ? res.content.find((c) => c?.type === 'text')?.text : undefined);
      const content = typeof raw === 'string' ? raw : (raw != null ? JSON.stringify(raw, null, 2) : '');
      if (!content) { addToast?.('Отчёт пуст', 'err'); return true; }
      const mime = report?.mime || ({ html: 'text/html;charset=utf-8', markdown: 'text/markdown;charset=utf-8', json: 'application/json;charset=utf-8' }[format] || 'text/plain;charset=utf-8');
      const ext = report?.ext || ({ html: 'html', markdown: 'md', json: 'json' }[format] || 'txt');
      const filename = String(report?.filename || sc?.filename || `audit-report.${ext}`).replace(/[\\/]/g, '_');
      const blob = new Blob([content], { type: mime });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      addToast?.(`Отчёт сформирован: ${filename}`);
    } catch (err) {
      addToast?.(`Ошибка экспорта отчёта: ${err?.message || err}`, 'err');
    }
    return true;
  }
  if (action === 'imp-toggle-add') { ui.openForm = ui.openForm === 'add' ? '' : 'add'; render?.(); return true; }
  if (action === 'imp-run-nightly') {
    if (ui.nightlyBusy) return true;
    ui.nightlyBusy = true;
    render?.();
    try {
      const res = await transport.callTool('app_improvement_journal_action', {
        action: 'run_nightly_audit',
        tier: 'cheap',
        maxItems: 3,
        maxInspectors: 2,
        seed: true,
      });
      const sc = res?.structuredContent || res;
      if (sc?.shelfware) {
        ui.nightlySummary = sc;
        ui.shelfwareSummary = sc.shelfware;
      }
      const firstId = sc?.inspection?.results?.[0]?.id;
      if (firstId) await loadDetail(firstId);
      await refreshDashboard?.(true);
      if (sc?.ok) {
        addToast?.(`Ночной аудит: внесено ${sc.seeded?.createdCount ?? 0}, проверено ИИ ${sc.inspection?.inspectedCount ?? 0}`);
      } else {
        const unavail = sc?.inspection?.unavailableCount || 0;
        addToast?.(sc?.guidance || (unavail > 0 ? `Ночной аудит завершён: недоступных проверок ИИ — ${unavail}` : 'Ошибка ночного аудита'), 'err');
      }
    } finally {
      ui.nightlyBusy = false;
      render?.();
    }
    return true;
  }
  if (action === 'imp-run-shelfware') {
    const res = await transport.callTool('app_improvement_journal_action', { action: 'audit_shelfware' });
    const sc = res?.structuredContent || res;
    if (sc?.ok) {
      ui.shelfwareSummary = sc;
      const isBad = sc.status === 'fail' || (sc.totals?.unwired || 0) > 0;
      addToast?.(`No-Shelfware: живые ${sc.totals?.live}, спящие ${sc.totals?.sleeping}, регрессии ${sc.totals?.unwired}`, isBad ? 'err' : 'ok');
    } else addToast?.(sc?.guidance || 'Ошибка аудита модулей', 'err');
    render?.(); return true;
  }
  if (action === 'imp-seed-shelfware') {
    const res = await transport.callTool('app_improvement_journal_action', { action: 'seed_shelfware_findings' });
    const sc = res?.structuredContent || res;
    if (sc?.ok) { ui.shelfwareSummary = { status: (sc.totals?.unwired || 0) === 0 ? 'pass' : 'fail', totals: sc.totals }; await refreshDashboard?.(true); addToast?.(`Внесено: ${sc.createdCount} новых, ${sc.deduplicatedCount} повторов`); }
    else addToast?.(sc?.guidance || 'Ошибка импорта находок модулей', 'err');
    render?.(); return true;
  }
  if (action === 'imp-toggle-import') { ui.openForm = ui.openForm === 'import' ? '' : 'import'; render?.(); return true; }
  if (action === 'imp-close-form') { ui.openForm = ''; render?.(); return true; }
  if (action === 'imp-apply-search') { ui.search = String(document.getElementById('imp-filter-search')?.value || ''); render?.(); return true; }
  if (action === 'imp-select') { await loadDetail(btn.dataset.id); render?.(); return true; }

  if (action === 'imp-submit-add') {
    const title = String(document.getElementById('imp-add-title')?.value || '').trim();
    const description = String(document.getElementById('imp-add-desc')?.value || '').trim();
    const category = document.getElementById('imp-add-cat')?.value || 'bug';
    const severity = document.getElementById('imp-add-sev')?.value || 'P2';
    const filePaths = String(document.getElementById('imp-add-files')?.value || '').split(',').map((s) => s.trim()).filter(Boolean);
    if (!title) { addToast?.('Введите заголовок находки', 'err'); return true; }
    const act = btn.dataset.track === 'fast_fix' ? 'record_fast_fix' : 'add_finding';
    const res = await transport.callTool('app_improvement_journal_action', { action: act, title, description, category, severity, filePaths });
    const sc = res?.structuredContent || res;
    if (sc?.ok === false || res?.isError) { addToast?.(sc?.guidance || sc?.error || sc?.code || 'Err', 'err'); return true; }
    if (sc?.item) { ui.openForm = ''; ui.selectedId = sc.item.id; ui.selectedDetail = sc.item; }
    await refreshDashboard?.(true);
    addToast?.(sc?.deduplicated ? `Повтор зафиксирован: ${sc.item.id}` : `Добавлено: ${sc?.item?.id || ''}`);
    return true;
  }

  if (action === 'imp-submit-import') {
    const payload = String(document.getElementById('imp-imp-payload')?.value || '').trim();
    const finderVendor = document.getElementById('imp-imp-vendor')?.value || 'unknown';
    const sourceKind = String(document.getElementById('imp-imp-source')?.value || 'ai_audit').trim();
    if (!payload) { addToast?.('Вставьте JSON или Markdown-список аудита', 'err'); return true; }
    const res = await transport.callTool('app_improvement_journal_action', { action: 'import_audit_findings', payload, finderVendor, sourceKind });
    const sc = res?.structuredContent || res;
    if (sc?.ok) {
      ui.openForm = '';
      if (sc.items?.[0]) { ui.selectedId = sc.items[0].id; ui.selectedDetail = sc.items[0]; }
      await refreshDashboard?.(true);
      addToast?.(`Импортировано: ${sc.createdCount} новых, ${sc.deduplicatedCount} повторов`);
    } else addToast?.(sc?.guidance || 'Не удалось разобрать отчёт', 'err');
    return true;
  }

  if (action === 'imp-run-kb-check') {
    const res = await transport.callTool('app_improvement_journal_action', { action: 'kb_check', id: btn.dataset.id });
    const sc = res?.structuredContent || res;
    if (sc?.item) ui.selectedDetail = sc.item;
    await refreshDashboard?.(true);
    addToast?.(`Фильтр БЗ: ${sc?.kbCheck?.recommendation || 'выполнено'}`);
    return true;
  }

  if (action === 'imp-inspect') {
    const id = btn.dataset.id;
    ui.busyIds = ui.busyIds instanceof Set ? ui.busyIds : new Set();
    if (ui.busyIds.has(id)) return true;
    ui.busyIds.add(id);
    const tier = btn.dataset.tier === 'heavy' ? 'heavy' : 'auto';
    if (ui.selectedDetail?.id === id) ui.selectedDetail._busy = true;
    render?.();
    try {
      const res = await transport.callTool('app_improvement_journal_action', { action: 'run_ai_inspection', id, tier });
      const sc = res?.structuredContent || res;
      if (sc?.item) ui.selectedDetail = sc.item;
      await refreshDashboard?.(true);
      if (sc?.ok === false) {
        addToast?.(sc?.errorCode === 'NO_INSPECTORS_AVAILABLE' ? `Нет ИИ-инспекторов (${id})` : (sc?.error || sc?.errorCode || 'Ошибка инспекции'), 'err');
      } else {
        addToast?.(`Инспекция ${id}: ${sc?.item?.verdict?.verdict || 'готово'}`);
      }
    } finally {
      ui.busyIds.delete(id);
      if (ui.selectedDetail?.id === id) ui.selectedDetail._busy = false;
      render?.();
    }
    return true;
  }

  if (action === 'imp-status') {
    const id = btn.dataset.id;
    const status = btn.dataset.status;
    const guardTest = String(document.getElementById('imp-guard-input')?.value || '').trim();
    const isL3 = ui.selectedDetail?.id === id && ui.selectedDetail?.autonomyLevel === 'L3' && ['in_progress', 'fixed'].includes(status) && !ui.selectedDetail?.l3Approved;
    const run = async (actName, extra = {}) => {
      const res = await transport.callTool('app_improvement_journal_action', { action: actName, id, status, guardTest, ...extra });
      const sc = res?.structuredContent || res;
      if (sc?.ok && sc?.item) { ui.selectedDetail = sc.item; await refreshDashboard?.(true); addToast?.(`${id} → ${status}`); }
      else addToast?.(sc?.guidance || 'Действие заблокировано', 'err');
    };
    if (isL3) {
      state.confirmModal = {
        title: `Подтвердить Human Gate L3 для ${id}?`,
        message: `Критичная запись (${ui.selectedDetail.severity} / ${ui.selectedDetail.category}) будет переведена в статус «${ST_LBL[status] || status}».`,
        onConfirm: async () => run('approve_l3_gate', { confirmAction: true }),
      };
      render?.();
      return true;
    }
    await run('update_status');
    return true;
  }

  if (action === 'imp-save-local-kb') {
    const res = await transport.callTool('app_improvement_journal_action', { action: 'save_to_local_kb', id: btn.dataset.id });
    const sc = res?.structuredContent || res;
    if (sc?.ok && sc?.item) { ui.selectedDetail = sc.item; await refreshDashboard?.(true); addToast?.(`Сохранено в локальную KB2: ${sc.ref}`); }
    else addToast?.(sc?.guidance || 'Ошибка записи в KB2', 'err');
    return true;
  }

  if (action === 'imp-promote-shared-kb') {
    const id = btn.dataset.id;
    state.confirmModal = {
      title: `Отправить ${id} в карантин Общей БЗ?`,
      message: 'Запись попадёт в data/knowledge/inbox Общей БЗ только если пройдены все 3 гейта (чистота, повтор/риск, тест/метрика).',
      onConfirm: async () => {
        const res = await transport.callTool('app_improvement_journal_action', { action: 'promote_to_shared_kb', id, confirmAction: true });
        const sc = res?.structuredContent || res;
        if (sc?.ok && sc?.item) { ui.selectedDetail = sc.item; await refreshDashboard?.(true); addToast?.(`Отправлено в карантин Общей БЗ: ${sc.ref}`); }
        else addToast?.(sc?.guidance || 'Не пройдены гейты Общей БЗ', 'err');
      },
    };
    render?.();
    return true;
  }
  return false;
}
