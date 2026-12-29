import { esc, fmtCompact } from '../components.mjs';
import { dfIcon } from '../df-icons.mjs';
import { renderCodeGraphPanel } from './code-graph-panel.mjs';
import {
  PRODUCT_TYPES,
  SPEC_BOOSTERS,
  SPEC_PRESETS,
  SPEC_SPECIALISTS,
  TRAP_GALLERY,
  estimateSpecSession,
  normalizeSpecConfig,
} from '../../core/spec-studio-catalog.mjs';

const SUB_TABS = Object.freeze([
  { id: 'intake', icon: 'edit', label: 'Вход и Интервью' },
  { id: 'boosters', icon: 'sparkles', label: 'Усиления (TAMAS)' },
  { id: 'spec', icon: 'file-code', label: 'ТЗ, Линтер и Границы' },
  { id: 'trace', icon: 'git-pull-request', label: 'Трассировка и CR' },
]);

const LIFECYCLE_LABELS = Object.freeze({
  INTAKE: 'Сбор брифа',
  DISCOVERY: 'Разведка / TAMAS',
  SCOPE_BASELINE: 'Черновик SPEC.md',
  SPEC_READY: 'Baseline (G4)',
  CHANGE_REVIEW: 'На пересмотре (CR)',
});

function getSnap(dashboard = {}, state = {}) {
  const fromDash = dashboard?.summaries?.['spec-studio'];
  const s = state?.specStudio?.snapshot || fromDash || {};
  const config = normalizeSpecConfig({
    ...(s.config || {}),
    ...(state?.specStudio?.config || {}),
  });
  const presets = Array.isArray(s.presets) && s.presets.length ? s.presets : SPEC_PRESETS;
  const boosters = Array.isArray(s.boosters) && s.boosters.length ? s.boosters : SPEC_BOOSTERS;
  const specialists = Array.isArray(s.specialists) && s.specialists.length ? s.specialists : SPEC_SPECIALISTS;
  const productTypes = Array.isArray(s.productTypes) && s.productTypes.length ? s.productTypes : PRODUCT_TYPES;
  const traps = Array.isArray(s.traps) && s.traps.length ? s.traps : TRAP_GALLERY;
  const fleetSummary = dashboard?.summaries?.['usage-economics'] || null;
  const riskEval = s.riskEval || { manualProfile: config.manualProfile, riskFloor: config.manualProfile, effectiveProfile: config.manualProfile, downgradeBlocked: false, escalations: [], naViolations: [] };
  const estimate = estimateSpecSession({ config, riskEval, fleetSummary });
  return { ...s, config, presets, boosters, specialists, productTypes, traps, riskEval, estimate };
}

function renderStatusPill(status) {
  const st = String(status || '').toUpperCase();
  if (st === 'PASS') return `<span class="pill pill-ok">PASS</span>`;
  if (st === 'STALE') return `<span class="pill pill-danger">STALE</span>`;
  if (st === 'ORPHAN') return `<span class="pill pill-warn">ORPHAN</span>`;
  return `<span class="pill">${esc(status || '—')}</span>`;
}

function renderIntakeTab(snap, ss) {
  const briefVal = ss.briefDraft !== undefined ? ss.briefDraft : (snap.briefText || '');
  const sourceKind = ss.sourceKind || 'brief';
  const interview = snap.interview || { mode: 'adaptive_batch', questions: [], assumptions: [] };
  const trapCovById = new Map((Array.isArray(snap.trapCoverage?.traps) ? snap.trapCoverage.traps : []).map((t) => [t.id, t]));
  const trapSummary = snap.trapCoverage ? `${snap.trapCoverage.coveredCount}/${snap.trapCoverage.total}` : '';
  const trapStrip = `<div class="df-trap-strip" role="list" aria-label="Карта рисков B01–B12${trapSummary ? ` (${esc(trapSummary)})` : ''}">${snap.traps.map((t) => {
    const cov = trapCovById.get(t.id);
    const pillCls = cov ? (cov.status === 'covered' ? 'pill-ok' : 'pill-warn') : '';
    const title = cov ? `${t.label} · ${cov.status} · ${cov.epistemicTag} (${cov.evidence})` : t.label;
    return `<span class="pill ${pillCls}" role="listitem" title="${esc(title)}">${esc(t.id)} · ${esc(t.label)}</span>`;
  }).join('')}</div>`;
  const radarJsonVal = ss.radarBlueprintJson || '';
  const interviewHtml = interview.mode === 'lite_assumptions'
    ? `<div class="panel"><div class="panel-head"><div class="panel-title">Режим Lite — допущения по умолчанию (0 обязательных вопросов)</div></div><div class="panel-body df-stack-sm">${(interview.assumptions || []).map((a) => `<div class="sub-box df-between"><span><strong>${esc(a.id)}</strong> · ${esc(a.text)}</span><span class="pill pill-ok">Авто</span></div>`).join('')}</div></div>`
    : `<div class="panel"><div class="panel-head"><div class="panel-title">Адаптивное интервью (${(interview.questions || []).length})</div><span class="section-sub">Минимум кликов: рекомендованный вариант отмечен как «Авто».</span></div><div class="panel-body df-stack-sm">${(interview.questions || []).map((q) => {
      const curAns = q.answer || '';
      const opts = Array.isArray(q.options) ? q.options : [];
      return `<div class="sub-box df-stack-sm"><div class="df-between df-wrap"><span class="df-row-gap df-wrap"><span class="pill ${q.severity === 'Blocker' ? 'pill-danger' : 'pill-warn'}">${esc(q.trap)}</span><strong>${esc(q.id)}: ${esc(q.text)}</strong></span>${curAns ? `<span class="pill pill-ok">${esc(curAns.slice(0, 32))}</span>` : ''}</div><div class="section-sub">${esc(q.reason || '')}</div><div class="df-row-gap df-wrap">${opts.map((opt) => {
        const key = String(opt).slice(0, 1);
        const isRec = key === q.recommended;
        const isSel = curAns === opt;
        return `<button type="button" class="btn btn-sm ${isSel ? 'btn-primary' : ''}" data-action="ss-answer-q" data-question-id="${esc(q.id)}" data-answer="${esc(opt)}">${esc(opt)}${isRec ? ' · Авто' : ''}</button>`;
      }).join('')}<button type="button" class="btn btn-sm" data-action="ss-answer-q" data-question-id="${esc(q.id)}" data-answer="N/A">N/A</button></div></div>`;
    }).join('')}</div></div>`;

  return `<div class="df-stack-md">
    <div class="panel"><div class="panel-head"><div class="panel-title">Бриф, переписка или транскрипт</div><div class="df-row-gap df-wrap"><label class="sr-only" for="ss-source-kind">Источник</label><select class="select df-select-auto" id="ss-source-kind"><option value="brief" ${sourceKind === 'brief' ? 'selected' : ''}>Краткий бриф</option><option value="chat" ${sourceKind === 'chat' ? 'selected' : ''}>Переписка / чат</option><option value="transcript" ${sourceKind === 'transcript' ? 'selected' : ''}>Транскрипт созвона</option></select><label class="sr-only" for="ss-product-type">Тип продукта</label><select class="select df-select-auto" id="ss-product-type">${snap.productTypes.map((p) => `<option value="${esc(p.id)}" ${p.id === snap.config.productType ? 'selected' : ''}>${esc(p.label)}</option>`).join('')}</select></div></div>
    <div class="panel-body df-stack-sm"><label class="sr-only" for="ss-brief-input">Текст брифа или транскрипта</label><textarea class="input df-ss-textarea" id="ss-brief-input" rows="5" placeholder="Вставьте цель проекта, ключевой сценарий, ограничения или сырую переписку/транскрипт...">${esc(briefVal)}</textarea><div class="df-between df-wrap"><span class="section-sub">Триггеры риска (ПДн / 152-ФЗ, платежи, API) определяются автоматически по тексту.</span><div class="df-row-gap"><button type="button" class="btn btn-sm" data-action="ss-save-brief">Сохранить бриф</button><button type="button" class="btn btn-sm btn-primary" data-action="ss-generate-spec">${dfIcon('wand', { size: 12 })} Собрать SPEC.md</button></div></div></div></div>
    ${trapStrip}
    <div class="panel"><div class="panel-head"><div class="panel-title">Импорт из RadarScout Pro</div><span class="section-sub">JSON формата df.radarscout-blueprint.v1, opportunity-card или provenance.blueprint</span></div><div class="panel-body df-stack-sm"><label class="sr-only" for="ss-radar-json">JSON blueprint из RadarScout</label><textarea class="input mono df-ss-textarea" id="ss-radar-json" rows="3" placeholder='{"schemaVersion":"df.radarscout-blueprint.v1","title":"...","pain":"...","wtpStage":"W3"}'>${esc(radarJsonVal)}</textarea><div class="df-between df-wrap"><span class="section-sub">Создаст spec/SPEC.md, @negative/@positive Gherkin, IR и обновит карту B01–B12.</span><button type="button" class="btn btn-sm" data-action="ss-import-radarscout">${dfIcon('download', { size: 12 })} Импорт из RadarScout</button></div></div></div>
    ${interviewHtml}
  </div>`;
}

function renderBoostersTab(snap) {
  const items = Array.isArray(snap.reconItems) ? snap.reconItems : [];
  const quarantined = items.filter((i) => i.status === 'quarantined').length;
  const promoted = items.filter((i) => ['requirement', 'out_of_scope', 'assumption'].includes(i.status)).length;
  const rows = items.length ? `<div class="df-stack-sm">${items.map((it) => {
    const statusMap = { quarantined: 'В карантине', requirement: 'В требованиях', out_of_scope: 'В Out-of-Scope', assumption: 'В ASM', dismissed: 'Скрыто' };
    const pillCls = it.status === 'requirement' ? 'pill-ok' : (it.status === 'out_of_scope' ? 'pill-info' : (it.status === 'assumption' ? 'pill-warn' : ''));
    const safeUrl = /^https?:\/\//i.test(String(it.url || '')) ? String(it.url) : '';
    return `<article class="df-quarantine-card ${it.injectionSuspected ? 'is-flagged' : ''}"><div class="df-between df-wrap"><div class="df-row-gap df-wrap"><strong>${esc(it.title || 'Находка')}</strong><span class="section-sub mono">${esc(it.booster || 'recon')}${it.license ? ` · ${esc(it.license)}` : ''}</span><span class="pill ${pillCls}">${esc(statusMap[it.status] || it.status)}</span>${it.injectionSuspected ? `<span class="pill pill-danger df-inline-ico">${dfIcon('alert-triangle', { size: 12 })} injectionSuspected</span>` : ''}</div><span class="section-sub mono">${esc(it.source || '')}</span></div><div class="section-sub">${esc(it.quote || '')}</div>${safeUrl ? `<div class="section-sub mono">${esc(safeUrl)}</div>` : ''}<div class="df-row-gap df-wrap"><button type="button" class="btn btn-sm ${it.status === 'requirement' ? 'btn-primary' : ''}" data-action="ss-promote-recon" data-recon-id="${esc(it.id)}" data-target-status="requirement">+ В требования</button><button type="button" class="btn btn-sm ${it.status === 'out_of_scope' ? 'btn-primary' : ''}" data-action="ss-promote-recon" data-recon-id="${esc(it.id)}" data-target-status="out_of_scope">+ В Out-of-Scope</button><button type="button" class="btn btn-sm ${it.status === 'assumption' ? 'btn-primary' : ''}" data-action="ss-promote-recon" data-recon-id="${esc(it.id)}" data-target-status="assumption">+ В ASM</button><button type="button" class="btn btn-sm" data-action="ss-promote-recon" data-recon-id="${esc(it.id)}" data-target-status="dismissed">Скрыть</button></div></article>`;
  }).join('')}</div>` : `<div class="sub-box df-empty-box"><div class="section-sub">Карантин пуст. Включите нужные усиления выше и нажмите «Запустить усиления».</div><button type="button" class="btn btn-sm btn-primary" data-action="ss-run-boosters">${dfIcon('play', { size: 12 })} Запустить усиления</button></div>`;

  return `<div class="panel"><div class="panel-head"><div class="panel-title">Карантин находок (TAMAS)</div><div class="df-row-gap df-wrap"><span class="pill">Всего: ${esc(items.length)}</span><span class="pill pill-warn">Карантин: ${esc(quarantined)}</span><span class="pill pill-ok">Принято: ${esc(promoted)}</span></div></div><div class="panel-body df-stack-sm"><div class="section-sub">Внешние находки в карантине, пока вы не перенесёте их в требования, OOS или ASM.</div>${rows}</div></div>`;
}

function renderSpecTab(snap, ss) {
  const specVal = ss.specDraft !== undefined ? ss.specDraft : (snap.specText || '');
  const lint = snap.lint || { score: 0, minScore: 90, counts: { BLOCKER: 0, ERROR: 0, WARN: 0 }, findings: [], gateEligible: false };
  const boundaries = snap.boundaries || { count: 0, boundaries: [] };
  const irMeta = snap.irMeta || null;
  const findingsHtml = (lint.findings || []).length
    ? `<div class="df-stack-sm">${lint.findings.slice(0, 20).map((f) => `<div class="df-list-row df-between df-wrap"><span><span class="pill ${f.severity === 'BLOCKER' ? 'pill-danger' : (f.severity === 'ERROR' ? 'pill-warn' : '')}">${esc(f.severity)}</span> <strong>${esc(f.rule)}</strong>${f.id ? ` <span class="mono">${esc(f.id)}</span>` : ''} — ${esc(f.message)}</span><span class="section-sub mono">L${esc(f.line || 1)}</span></div>`).join('')}</div>`
    : `<div class="section-sub df-inline-ico">${dfIcon('check-circle', { size: 13 })} Замечаний нет — ТЗ готово к утверждению G4.</div>`;

  const boundHtml = (boundaries.boundaries || []).length
    ? `<div class="df-stack-sm">${boundaries.boundaries.slice(0, 12).map((b) => `<div class="df-list-row"><div><span class="pill pill-info">${esc(b.form)}</span> <strong>${esc(b.label)}</strong> <span class="section-sub mono">L${esc(b.line)}</span></div><div class="section-sub mono">${esc(b.snippet)}</div><div class="section-sub">${esc(b.suggestion)}</div></div>`).join('')}</div>`
    : `<div class="section-sub">Скрытые динамические границы (webhooks, feature-flags, очереди/retry, dispatch) не обнаружены.</div>`;

  return `<div class="df-stack-md">
    <div class="panel"><div class="panel-head"><div class="panel-title">Редактор spec/SPEC.md</div><div class="df-row-gap df-wrap">${irMeta ? `<span class="pill mono" title="Однонаправленный слепок spec-ir.v1.json">IR ${esc(irMeta.specSha256)} · REQ:${esc(irMeta.reqCount)}</span>` : ''}<button type="button" class="btn btn-sm" data-action="ss-generate-spec">${dfIcon('wand', { size: 12 })} Сгенерировать черновик</button><button type="button" class="btn btn-sm" data-action="ss-save-spec">Сохранить и проверить</button><button type="button" class="btn btn-sm btn-ok" data-action="ss-approve-g4" ${!snap.hasSpec ? 'disabled' : ''}>${dfIcon('shield-check', { size: 12 })} Утвердить Baseline (G4)</button></div></div>
    <div class="panel-body df-stack-sm"><label class="sr-only" for="ss-spec-editor">Содержимое SPEC.md</label><textarea class="input mono df-ss-editor" id="ss-spec-editor" rows="12" placeholder="Нажмите «Сгенерировать черновик» или вставьте готовый SPEC.md...">${esc(specVal)}</textarea>${snap.hasBaselineDrift ? `<div class="df-ss-warning df-inline-ico">${dfIcon('alert-triangle', { size: 13 })} Обнаружено расхождение с последним Baseline (${esc(snap.baseline?.baselineId || '')}). Оформите CR-NNN во вкладке «Трассировка и CR».</div>` : ''}</div></div>
    <div class="split-2">
      <div class="panel"><div class="panel-head"><div class="panel-title">Spec Linter v2</div><div class="df-row-gap"><span class="pill ${lint.gateEligible ? 'pill-ok' : 'pill-warn'}">${esc(lint.score)}/${esc(lint.minScore)}</span><span class="section-sub mono">B:${esc(lint.counts?.BLOCKER || 0)} · E:${esc(lint.counts?.ERROR || 0)} · W:${esc(lint.counts?.WARN || 0)}</span><button type="button" class="btn btn-sm" data-action="ss-lint-spec">${dfIcon('shield-check', { size: 12 })} Проверить линтером</button></div></div><div class="panel-body">${findingsHtml}</div></div>
      <div class="panel"><div class="panel-head"><div class="panel-title">Динамические границы (${esc(boundaries.count || 0)})</div><button type="button" class="btn btn-sm" data-action="ss-detect-boundaries">${dfIcon('search', { size: 12 })} Сканировать</button></div><div class="panel-body">${boundHtml}</div></div>
    </div>
  </div>`;
}

function renderTraceTab(snap, ss) {
  const rows = Array.isArray(snap.traceability) ? snap.traceability : [];
  const crs = Array.isArray(snap.crs) ? snap.crs : [];
  const tableHtml = rows.length
    ? `<div class="df-stack-sm">${rows.map((r) => `<div class="df-list-row df-between df-wrap"><div><strong class="mono">${esc(r.reqId)}</strong> · ${esc(r.title)} <span class="pill">${esc(r.priority)}</span></div><div class="df-row-gap"><span class="section-sub mono">${esc(r.acRef)}</span>${renderStatusPill(r.status)}</div></div>`).join('')}</div>`
    : `<div class="section-sub">Сначала соберите SPEC.md — здесь появится трассировка REQ → AC → Статус.</div>`;

  const crListHtml = crs.length
    ? `<div class="df-stack-sm">${crs.map((c) => `<div class="sub-box df-between df-wrap"><div><strong class="mono">${esc(c.changeId)}</strong> · ${esc(c.title)} <span class="pill ${c.status === 'applied' ? 'pill-ok' : 'pill-warn'}">${esc(c.status)}</span><div class="section-sub">Затронуто узлов STALE: <b>${esc(c.impact?.staleCount || 0)}</b> · база: ${esc(c.baseBaselineId || '—')}</div></div>${c.status === 'open' ? `<button type="button" class="btn btn-sm btn-primary" data-action="ss-apply-cr" data-change-id="${esc(c.changeId)}">Применить CR</button>` : ''}</div>`).join('')}</div>`
    : `<div class="section-sub">Запросов на изменение (CR-NNN) пока нет.</div>`;

  return `<div class="df-stack-md">
    <div class="panel"><div class="panel-head"><div class="panel-title">Трассировка требований (REQ → AC → Статус)</div>${snap.baseline ? `<span class="pill pill-ok mono">${esc(snap.baseline.baselineId)}</span>` : '<span class="pill">Baseline не утверждён</span>'}</div><div class="panel-body">${tableHtml}</div></div>
    <div class="panel"><div class="panel-head"><div class="panel-title">Изменения после G4 (CR-NNN → STALE)</div></div><div class="panel-body df-stack-md">
      <div class="df-grid-2"><div class="field"><label for="ss-cr-title">Заголовок CR</label><input class="input" id="ss-cr-title" value="${esc(ss.crTitle || '')}" placeholder="Например: Добавить экспорт PDF"/></div><div class="field"><label for="ss-cr-targets">Затронутые ID (через запятую)</label><input class="input mono" id="ss-cr-targets" value="${esc(ss.crTargets || '')}" placeholder="REQ-001, REQ-002"/></div></div>
      <div class="field"><label for="ss-cr-desc">Описание изменения</label><textarea class="input" id="ss-cr-desc" rows="2" placeholder="Что меняется и зачем...">${esc(ss.crDesc || '')}</textarea></div>
      <div class="df-between df-wrap"><span class="section-sub">После утверждения G4 любые правки проходят через CR с автоматическим расчётом STALE-узлов.</span><button type="button" class="btn btn-sm btn-primary" data-action="ss-create-cr" ${!snap.baseline ? 'disabled' : ''}>Оформить CR-NNN</button></div>
      ${crListHtml}
    </div></div>
  </div>`;
}

export function renderSpecStudioView(dashboard = {}, state = {}) {
  const ss = state.specStudio || {};
  const snap = getSnap(dashboard, state);
  const subTab = SUB_TABS.some((t) => t.id === ss.subTab) ? ss.subTab : 'intake';
  const wt = snap.worktree || {};
  const est = snap.estimate;
  const risk = snap.riskEval;
  const lcLabel = LIFECYCLE_LABELS[snap.lifecycleState] || snap.lifecycleState || 'Сбор брифа';
  const warnBanner = wt.mismatch ? `<div class="df-ss-warning df-inline-ico" role="alert">${dfIcon('alert-triangle', { size: 14 })} <span>${esc(wt.warning)}</span></div>` : '';
  const noProjBanner = snap.ok === false && snap.code === 'PROJECT_NOT_SELECTED'
    ? `<div class="df-ss-warning df-between df-wrap" role="status"><span class="df-inline-ico">${dfIcon('folder', { size: 14 })} ${esc(snap.guidance || 'Выберите папку проекта.')}</span><button type="button" class="btn btn-sm btn-primary" data-action="open-create-project">Создать / выбрать проект</button></div>`
    : '';
  const downgradeBanner = risk.downgradeBlocked
    ? `<div class="df-ss-warning df-inline-ico" role="alert">${dfIcon('shield-check', { size: 14 })} <span>Триггеры риска (${esc((risk.escalations || []).join('; '))}) не позволяют понизить профиль ниже <b>${esc(risk.riskFloor)}</b>.</span></div>`
    : '';

  const tabBody = subTab === 'boosters'
    ? renderBoostersTab(snap)
    : (subTab === 'spec' ? renderSpecTab(snap, ss) : (subTab === 'trace' ? renderTraceTab(snap, ss) : renderIntakeTab(snap, ss)));

  return `<div class="df-min-page" data-spec-studio="wave1">
    <div class="df-min-head">
      <div>
        <h2 class="df-h2">Spec Studio · ${esc(snap.projectName || 'Проект не выбран')}</h2>
        <div class="section-sub">Однонаправленный цикл: Бриф → 6 усилений (ВКЛ/ВЫКЛ) → TAMAS → SPEC.md → G4 Baseline → CR-NNN.</div>
      </div>
      <div class="df-row-gap df-wrap">
        <span class="pill pill-info">${esc(lcLabel)}</span>
        <span class="pill ${risk.effectiveProfile === 'Full' ? 'pill-danger' : (risk.effectiveProfile === 'Standard' ? 'pill-warn' : 'pill-ok')}">Профиль: ${esc(risk.effectiveProfile)}</span>
        ${wt.inGitRepo ? `<span class="pill mono">${esc(wt.branch || 'HEAD')}</span>` : ''}
        <button type="button" class="btn btn-sm" data-action="ss-check-worktree" aria-label="Проверить состояние git worktree">${dfIcon('git-pull-request', { size: 12 })} Worktree</button>
        <button type="button" class="btn btn-sm" data-action="ss-refresh" aria-label="Обновить состояние Spec Studio">${dfIcon('refresh', { size: 12 })} Обновить</button>
      </div>
    </div>
    ${noProjBanner}${warnBanner}${downgradeBanner}
    <div class="panel">
      <div class="panel-head">
        <div class="panel-title">Режим и усиления (ВКЛ / ВЫКЛ)</div>
        <div class="df-row-gap df-wrap" aria-live="polite">
          <span class="section-sub mono">${esc(est.activeCount)}/6 вкл · ~${esc(est.estimatedMinutes)} мин · ${esc((est.assignedWorkers || []).length)}/7 ИИ</span>
          <span class="pill ${est.overBudget ? 'pill-warn' : 'pill-ok'} mono">~${esc(fmtCompact(est.estimatedTokens))} ток.</span>
        </div>
      </div>
      <div class="panel-body df-stack-md">
        <div class="df-preset-grid" role="group" aria-label="Пресеты Spec Studio">
          ${snap.presets.map((pr) => `<button type="button" class="df-preset-card ${snap.config.preset === pr.id ? 'is-selected' : ''}" aria-pressed="${snap.config.preset === pr.id}" data-action="ss-select-preset" data-preset="${esc(pr.id)}"><strong>${esc(pr.label)}</strong><span class="section-sub">${esc(pr.desc)}</span></button>`).join('')}
        </div>
        <div class="df-booster-grid" role="group" aria-label="Переключатели усилений">
          ${snap.boosters.map((b) => {
            const on = Boolean(snap.config.boosters[b.id]);
            return `<button type="button" class="df-booster-card ${on ? 'is-on' : ''}" aria-pressed="${on}" data-action="ss-toggle-booster" data-booster-id="${esc(b.id)}"><div class="df-between"><span class="df-inline-ico">${dfIcon(b.icon, { size: 13 })} <strong>${esc(b.label)}</strong></span><span class="pill ${on ? 'pill-ok' : ''}">${on ? 'ВКЛ' : 'ВЫКЛ'}</span></div><span class="section-sub">${esc(b.desc)}</span><span class="section-sub mono">+${esc(b.minutes)} мин · ~${esc(fmtCompact(b.tokens))} ток.</span></button>`;
          }).join('')}
        </div>
        <details class="sub-box">
          <summary class="df-details-summary">Состав совета специалистов (${esc(snap.config.specialists.length)}/7 ИИ)</summary>
          <div class="df-row-gap df-wrap">${snap.specialists.map((s) => {
            const on = snap.config.specialists.includes(s.id);
            return `<button type="button" class="btn btn-sm ${on ? 'btn-primary' : ''}" aria-pressed="${on}" data-action="ss-toggle-specialist" data-specialist-id="${esc(s.id)}">${esc(s.name)} · ${esc(s.role)}</button>`;
          }).join('')}</div>
        </details>
        <div class="df-between df-wrap">
          <span class="section-sub">${est.quotaWarnings.length ? esc(est.quotaWarnings.join(' · ')) : (est.recommendedBoosters.length ? `Рекомендуется включить: ${esc(est.recommendedBoosters.join(', '))}` : 'Бюджет в норме — hard stop сохранит частичный результат.')}</span>
          <div class="df-row-gap df-wrap">
            <button type="button" class="btn btn-sm btn-primary" data-action="ss-run-boosters">${dfIcon('play', { size: 12 })} Запустить усиления</button>
            <button type="button" class="btn btn-sm" data-action="ss-generate-spec">${dfIcon('wand', { size: 12 })} Собрать SPEC.md</button>
          </div>
        </div>
      </div>
    </div>
    <div class="df-ss-tabs" role="tablist" aria-label="Разделы Spec Studio">
      ${SUB_TABS.map((t) => `<button type="button" role="tab" aria-selected="${subTab === t.id}" class="btn btn-sm ${subTab === t.id ? 'btn-primary' : ''}" data-action="ss-set-tab" data-ss-tab="${esc(t.id)}">${dfIcon(t.icon, { size: 12 })} ${esc(t.label)}</button>`).join('')}
    </div>
    ${tabBody}
    ${renderCodeGraphPanel(state)}
  </div>`;
}

function snapshotInputs(state) {
  state.specStudio = state.specStudio || {};
  if (typeof document === 'undefined') return;
  const read = (id) => document.getElementById(id)?.value;
  const b = read('ss-brief-input'); if (b !== undefined) state.specStudio.briefDraft = b;
  const sk = read('ss-source-kind'); if (sk !== undefined) state.specStudio.sourceKind = sk;
  const sp = read('ss-spec-editor'); if (sp !== undefined) state.specStudio.specDraft = sp;
  const ct = read('ss-cr-title'); if (ct !== undefined) state.specStudio.crTitle = ct;
  const cd = read('ss-cr-desc'); if (cd !== undefined) state.specStudio.crDesc = cd;
  const cg = read('ss-cr-targets'); if (cg !== undefined) state.specStudio.crTargets = cg;
  const rj = read('ss-radar-json'); if (rj !== undefined) state.specStudio.radarBlueprintJson = rj;
}

function applyResSnapshot(state, res) {
  const payload = res?.snapshot || (res?.presets ? res : null);
  if (payload) {
    state.specStudio = state.specStudio || {};
    state.specStudio.snapshot = payload;
    if (payload.config) state.specStudio.config = payload.config;
    if (payload.briefText !== undefined && state.specStudio.briefDraft === undefined) state.specStudio.briefDraft = payload.briefText;
    if (payload.specText !== undefined && state.specStudio.specDraft === undefined) state.specStudio.specDraft = payload.specText;
  }
}

export async function handleSpecStudioAction(action, btn, deps = {}) {
  const { state, transport, refreshDashboard, render, addToast } = deps;
  state.specStudio = state.specStudio || {};
  snapshotInputs(state);

  if (action === 'ss-set-tab') {
    state.specStudio.subTab = btn.dataset.ssTab || 'intake';
    render?.();
    return true;
  }

  const call = async (payload) => {
    const res = await transport.callTool('app_spec_studio_action', payload);
    return res?.structuredContent || res;
  };

  if (action === 'ss-refresh') {
    const res = await call({ action: 'get_state' });
    applyResSnapshot(state, res);
    render?.();
    if (res?.recoverable) addToast?.(res.guidance || res.code, 'warn');
    else addToast?.('Spec Studio обновлён');
    return true;
  }

  if (action === 'ss-select-preset') {
    const preset = btn.dataset.preset || 'standard';
    const nextCfg = normalizeSpecConfig({ preset });
    state.specStudio.config = nextCfg;
    const res = await call({ action: 'save_config', preset, boosters: nextCfg.boosters, specialists: nextCfg.specialists });
    applyResSnapshot(state, res);
    render?.();
    addToast?.(res?.recoverable ? res.guidance : `Пресет: ${preset}`);
    return true;
  }

  if (action === 'ss-toggle-booster') {
    const bid = btn.dataset.boosterId || '';
    const snap = getSnap(state.dashboard, state);
    const boosters = { ...snap.config.boosters, [bid]: !snap.config.boosters[bid] };
    state.specStudio.config = { ...snap.config, boosters };
    const res = await call({ action: 'save_config', boosters });
    applyResSnapshot(state, res);
    render?.();
    return true;
  }

  if (action === 'ss-toggle-specialist') {
    const sid = btn.dataset.specialistId || '';
    const snap = getSnap(state.dashboard, state);
    const cur = snap.config.specialists || [];
    const specialists = cur.includes(sid) ? cur.filter((x) => x !== sid) : [...cur, sid];
    state.specStudio.config = { ...snap.config, specialists };
    const res = await call({ action: 'save_config', specialists });
    applyResSnapshot(state, res);
    render?.();
    return true;
  }

  if (action === 'ss-save-brief') {
    const briefText = state.specStudio.briefDraft || '';
    const res = await call({ action: 'save_brief_intake', briefText, sourceKind: state.specStudio.sourceKind || 'brief' });
    applyResSnapshot(state, res);
    render?.();
    addToast?.(res?.ok ? 'Бриф сохранён в spec/BRIEF.md' : (res?.guidance || 'Ошибка сохранения'), res?.ok ? 'ok' : 'err');
    return true;
  }

  if (action === 'ss-answer-q') {
    const res = await call({ action: 'answer_interview', questionId: btn.dataset.questionId || '', answer: btn.dataset.answer || '' });
    applyResSnapshot(state, res);
    render?.();
    return true;
  }

  if (action === 'ss-run-boosters') {
    const snap = getSnap(state.dashboard, state);
    const res = await call({ action: 'run_boosters', preset: snap.config.preset, boosters: snap.config.boosters, live: true });
    applyResSnapshot(state, res);
    state.specStudio.subTab = 'boosters';
    render?.();
    if (res?.warning) addToast?.(res.warning, 'warn');
    else addToast?.(res?.ok ? `Находок: ${res.addedCount || 0}` : (res?.guidance || 'Ошибка усилений'), res?.ok ? 'ok' : 'err');
    return true;
  }

  if (action === 'ss-promote-recon') {
    const res = await call({ action: 'promote_recon_item', reconId: btn.dataset.reconId || '', targetStatus: btn.dataset.targetStatus || 'requirement' });
    applyResSnapshot(state, res);
    render?.();
    addToast?.(res?.ok ? 'Статус находки обновлён' : (res?.guidance || 'Ошибка'), res?.ok ? 'ok' : 'err');
    return true;
  }

  if (action === 'ss-import-radarscout') {
    const rawJson = String(state.specStudio.radarBlueprintJson || '').trim();
    if (!rawJson) {
      addToast?.('Вставьте JSON blueprint из RadarScout Pro', 'warn');
      return true;
    }
    let blueprint = null;
    try {
      blueprint = JSON.parse(rawJson);
    } catch {
      addToast?.('Некорректный JSON blueprint из RadarScout', 'err');
      return true;
    }
    const res = await call({ action: 'import_radarscout_blueprint', blueprint, persist: true });
    if (res?.ok) {
      applyResSnapshot(state, res);
      if (res.specMarkdown) state.specStudio.specDraft = res.specMarkdown;
      state.specStudio.subTab = 'spec';
      addToast?.(`Импортировано: ${res.projectName} · Linter ${res.lint?.score ?? 0}/${res.lint?.minScore ?? 90} · B01–B12 ${res.trapCoverage?.coveredCount ?? 0}/12`, res.lint?.gateEligible ? 'ok' : 'warn');
    } else {
      addToast?.(res?.guidance || res?.error || 'Не удалось импортировать blueprint из RadarScout', 'err');
    }
    render?.();
    return true;
  }

  if (action === 'ss-generate-spec') {
    const res = await call({ action: 'generate_spec' });
    applyResSnapshot(state, res);
    if (res?.snapshot?.specText !== undefined) state.specStudio.specDraft = res.snapshot.specText;
    state.specStudio.subTab = 'spec';
    render?.();
    addToast?.(res?.ok ? 'Черновик spec/SPEC.md сформирован' : (res?.guidance || 'Ошибка генерации'), res?.ok ? 'ok' : 'err');
    return true;
  }

  if (action === 'ss-save-spec') {
    const res = await call({ action: 'save_spec', specText: state.specStudio.specDraft || '' });
    applyResSnapshot(state, res);
    render?.();
    addToast?.(res?.ok ? 'SPEC.md сохранён и проверен' : (res?.guidance || 'Ошибка сохранения'), res?.ok ? 'ok' : 'err');
    return true;
  }

  if (action === 'ss-lint-spec') {
    try {
      const res = await call({ action: 'lint_spec', specText: state.specStudio.specDraft ?? '' });
      if (res?.ok && res?.lint) {
        state.specStudio.snapshot = { ...(state.specStudio.snapshot || {}), lint: res.lint };
        const errs = (res.lint.counts?.BLOCKER || 0) + (res.lint.counts?.ERROR || 0);
        addToast?.(`Linter (dry-run): ${res.lint.score}/${res.lint.minScore} · ошибок: ${errs}`, res.lint.gateEligible ? 'ok' : 'warn');
      } else {
        addToast?.(res?.guidance || 'Не удалось проверить черновик SPEC.md', 'err');
      }
    } catch (err) {
      addToast?.(`Ошибка линтера SPEC.md: ${err?.message || err}`, 'err');
    }
    render?.();
    return true;
  }

  if (action === 'ss-check-worktree') {
    try {
      const res = await call({ action: 'check_worktree' });
      if (res?.ok && res?.worktree) {
        state.specStudio.snapshot = { ...(state.specStudio.snapshot || {}), worktree: res.worktree };
        addToast?.(res.worktree.mismatch ? `Worktree mismatch: ${res.worktree.warning}` : `Worktree OK (${res.worktree.branch || 'no-git'})`, res.worktree.mismatch ? 'warn' : 'ok');
      } else {
        addToast?.(res?.guidance || 'Не удалось проверить worktree', 'err');
      }
    } catch (err) {
      addToast?.(`Ошибка проверки worktree: ${err?.message || err}`, 'err');
    }
    render?.();
    return true;
  }

  if (action === 'ss-detect-boundaries') {
    const res = await call({ action: 'detect_boundaries', specText: state.specStudio.specDraft });
    if (res?.ok && state.specStudio.snapshot) {
      state.specStudio.snapshot = { ...state.specStudio.snapshot, boundaries: { count: res.count, boundaries: res.boundaries } };
    }
    render?.();
    addToast?.(`Найдено динамических границ: ${res?.count ?? 0}`);
    return true;
  }

  if (action === 'ss-approve-g4') {
    state.confirmModal = {
      title: 'Утвердить Baseline (G4)?',
      message: 'Будет зафиксирован неизменяемый слепок BL-NNNN (spec/baselines) с хэшем spec-ir.v1.json. После этого изменения оформляются через CR-NNN.',
      onConfirm: async () => {
        const res = await call({ action: 'approve_g4', approver: 'owner', confirmAction: true });
        applyResSnapshot(state, res);
        await refreshDashboard?.(true);
        render?.();
        addToast?.(res?.ok ? `Baseline утверждён: ${res.baselineId}` : (res?.guidance || 'G4 заблокирован линтером'), res?.ok ? 'ok' : 'err');
      },
    };
    render?.();
    return true;
  }

  if (action === 'ss-create-cr') {
    const targetReqIds = String(state.specStudio.crTargets || '').split(/[,\s;]+/).map((s) => s.trim().toUpperCase()).filter(Boolean);
    const res = await call({ action: 'create_cr', crTitle: state.specStudio.crTitle || '', crDescription: state.specStudio.crDesc || '', targetReqIds });
    applyResSnapshot(state, res);
    if (res?.ok) {
      state.specStudio.crTitle = '';
      state.specStudio.crDesc = '';
      state.specStudio.crTargets = '';
    }
    render?.();
    addToast?.(res?.ok ? `Оформлен ${res.cr?.changeId} (STALE: ${res.cr?.impact?.staleCount || 0})` : (res?.guidance || 'Ошибка CR'), res?.ok ? 'ok' : 'err');
    return true;
  }

  if (action === 'ss-apply-cr') {
    const changeId = btn.dataset.changeId || '';
    state.confirmModal = {
      title: `Применить ${changeId}?`,
      message: 'Изменение будет отмечено как применённое; затронутые узлы останутся STALE до повторного G4.',
      onConfirm: async () => {
        const res = await call({ action: 'apply_cr', changeId, confirmAction: true });
        applyResSnapshot(state, res);
        await refreshDashboard?.(true);
        render?.();
        addToast?.(res?.ok ? `${changeId} применён` : (res?.guidance || 'Ошибка'), res?.ok ? 'ok' : 'err');
      },
    };
    render?.();
    return true;
  }

  return false;
}
