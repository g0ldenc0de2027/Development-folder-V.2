import { esc } from '../components.mjs';
import { dfIcon } from '../df-icons.mjs';
import { IDEA_MARKETS, normalizeRadarThresholds, WTP_STAGES } from '../../core/commercial-ideas-logic.mjs';

const ST_LBL = {
  draft: 'Черновик', queued_radar: 'В очереди', scanning: 'Скан', verdict_ready: 'Вердикт',
  in_development: 'В разработке', watchlist: 'Watchlist', archived: 'Архив',
};
const VD_CLS = { GO: 'pill-ok', WATCH: 'pill-warn', NO_GO: 'pill-danger', PENDING: '' };
const MKT_LBL = { ru_intl: 'RU + Global', ru: 'RU', intl: 'Global' };

export function renderCommercialIdeasPanel(dashboard = {}, state = {}) {
  const ci = dashboard?.summaries?.['todo-planner']?.commercialIdeas || {};
  const stats = ci.stats || { total: 0, go: 0, watch: 0, inDevelopment: 0 };
  const items = Array.isArray(ci.items) ? ci.items : [];
  const th = normalizeRadarThresholds(ci.thresholds);
  const ui = state.commIdeas || {};
  const selId = ui.selectedId || items[0]?.id || '';
  const sel = items.find((x) => x.id === selId) || null;
  const rs = ui.radarStatus || null;
  const rsLabel = rs ? (rs.mode === 'live_api' ? `LIVE :${rs.port}` : (rs.mode === 'headless_cli' ? 'Headless CLI' : 'Не найден')) : 'Не проверен';
  const busy = Boolean(ui.busy);

  const formHtml = ui.openForm === 'add'
    ? `<div class="sub-box df-stack-sm"><div class="df-between"><strong>Новая коммерческая идея</strong><button type="button" class="btn btn-sm" data-action="ci-close-form">${dfIcon('close', { size: 12 })}</button></div><div class="field-row df-wrap"><div class="field"><label for="ci-title">Название</label><input class="input" id="ci-title" placeholder="SaaS для аудита контрактов" /></div><div class="field"><label for="ci-market">Рынок</label><select class="select" id="ci-market">${IDEA_MARKETS.map((m) => `<option value="${m}" ${m === th.market ? 'selected' : ''}>${esc(MKT_LBL[m])}</option>`).join('')}</select></div><div class="field"><label for="ci-mvp-weeks">MVP (нед.)</label><input class="input mono" id="ci-mvp-weeks" type="number" min="1" max="52" value="4" /></div></div><div class="field-row df-wrap"><div class="field"><label for="ci-audience">Целевая аудитория</label><input class="input" id="ci-audience" placeholder="Юристы SMB / фрилансеры" /></div><div class="field"><label for="ci-monetization">Монетизация</label><input class="input" id="ci-monetization" placeholder="Подписка 1990 ₽/мес" /></div></div><div class="field"><label for="ci-hypothesis">Гипотеза / боль</label><textarea class="input" rows="2" id="ci-hypothesis" placeholder="Какую боль решаем и почему готовы платить"></textarea></div><div><button type="button" class="btn btn-sm btn-primary" data-action="ci-submit-add">Добавить в воронку</button></div></div>`
    : (ui.openForm === 'edit' && sel
      ? `<div class="sub-box df-stack-sm"><div class="df-between"><strong class="mono">Редактирование ${esc(sel.id)}</strong><button type="button" class="btn btn-sm" data-action="ci-close-form">${dfIcon('close', { size: 12 })}</button></div><div class="field-row df-wrap"><div class="field"><label for="ci-edit-title">Название</label><input class="input" id="ci-edit-title" value="${esc(sel.title || '')}" /></div><div class="field"><label for="ci-edit-market">Рынок</label><select class="select" id="ci-edit-market">${IDEA_MARKETS.map((m) => `<option value="${m}" ${m === sel.market ? 'selected' : ''}>${esc(MKT_LBL[m])}</option>`).join('')}</select></div><div class="field"><label for="ci-edit-mvp-weeks">MVP (нед.)</label><input class="input mono" id="ci-edit-mvp-weeks" type="number" min="1" max="52" value="${esc(sel.estimatedMvpWeeks || 4)}" /></div></div><div class="field-row df-wrap"><div class="field"><label for="ci-edit-audience">Целевая аудитория</label><input class="input" id="ci-edit-audience" value="${esc(sel.targetAudience || '')}" /></div><div class="field"><label for="ci-edit-monetization">Монетизация</label><input class="input" id="ci-edit-monetization" value="${esc(sel.monetizationModel || '')}" /></div></div><div class="field"><label for="ci-edit-hypothesis">Гипотеза / боль</label><textarea class="input" rows="2" id="ci-edit-hypothesis">${esc(sel.hypothesis || '')}</textarea></div><div><button type="button" class="btn btn-sm btn-primary" data-action="ci-submit-edit" data-id="${esc(sel.id)}">Сохранить изменения</button></div></div>`
      : (ui.openForm === 'thresholds'
        ? `<div class="sub-box df-stack-sm"><div class="df-between"><strong>Пороги вердикта GO / WATCH / NO-GO</strong><button type="button" class="btn btn-sm" data-action="ci-close-form">${dfIcon('close', { size: 12 })}</button></div><div class="field-row df-wrap"><div class="field"><label for="ci-th-market">Рынок</label><select class="select" id="ci-th-market">${IDEA_MARKETS.map((m) => `<option value="${m}" ${m === th.market ? 'selected' : ''}>${esc(MKT_LBL[m])}</option>`).join('')}</select></div><div class="field"><label for="ci-th-go">GO мин. балл</label><input class="input mono" id="ci-th-go" type="number" min="40" max="95" value="${esc(th.goMinScore)}" /></div><div class="field"><label for="ci-th-watch">WATCH мин. балл</label><input class="input mono" id="ci-th-watch" type="number" min="20" max="90" value="${esc(th.watchMinScore)}" /></div><div class="field"><label for="ci-th-wtp">Мин. WTP</label><select class="select" id="ci-th-wtp">${WTP_STAGES.map((w) => `<option value="${w}" ${w === th.minWtpStage ? 'selected' : ''}>${w}</option>`).join('')}</select></div><div class="field"><label for="ci-th-risk">Макс. риск</label><input class="input mono" id="ci-th-risk" type="number" min="10" max="100" value="${esc(th.maxRiskScore)}" /></div><div class="field"><label for="ci-th-weeks">Макс. MVP (нед.)</label><input class="input mono" id="ci-th-weeks" type="number" min="1" max="52" value="${esc(th.maxMvpWeeks)}" /></div></div><div><button type="button" class="btn btn-sm btn-primary" data-action="ci-save-thresholds">Сохранить пороги</button></div></div>`
        : ''));

  const detailHtml = sel
    ? `<div class="panel"><div class="panel-head"><div class="panel-title mono">${esc(sel.id)} · ${esc(sel.title)}</div><div class="df-row-gap"><span class="pill ${VD_CLS[sel.verdict] || ''}">${esc(sel.verdict)} · ${esc(sel.score)}/100</span><span class="pill">${esc(ST_LBL[sel.stage] || sel.stage)}</span></div></div><div class="panel-body df-stack-md">`
      + `<div class="section-sub">${esc(sel.hypothesis || 'Гипотеза не указана.')}</div>`
      + `<div class="section-sub mono">ЦА: ${esc(sel.targetAudience || '—')} · Монетизация: ${esc(sel.monetizationModel || '—')} · Рынок: ${esc(MKT_LBL[sel.market] || sel.market)} · MVP: ${esc(sel.estimatedMvpWeeks)} нед. · WTP: ${esc(sel.wtpStage)} · Риск: ${esc(sel.riskScore)} · Конкуренты: ${esc(sel.competitorCount)}${sel.radarMode ? ` · Radar: ${esc(sel.radarMode)}` : ''}</div>`
      + (Array.isArray(sel.radarSummary?.reasons) && sel.radarSummary.reasons.length ? `<div class="sub-box df-stack-sm"><strong>Обоснование Radar Scout Pro</strong>${sel.radarSummary.reasons.map((r) => `<div class="section-sub">• ${esc(r)}</div>`).join('')}</div>` : '')
      + (sel.miniTzMarkdown ? `<div class="sub-box df-stack-sm"><strong>Черновик Mini-TZ</strong><div class="section-sub mono">${esc(sel.miniTzMarkdown.slice(0, 600))}</div></div>` : '')
      + `<div class="field"><label for="ci-refusal-input">Причина отказа (если в архив)</label><input class="input" id="ci-refusal-input" value="${esc(sel.refusalReason || '')}" placeholder="Слабый WTP / высокая конкуренция" /></div>`
      + `<div class="df-row-gap df-wrap"><button type="button" class="btn btn-sm btn-primary" data-action="ci-evaluate" data-id="${esc(sel.id)}" ${busy ? 'disabled' : ''}>${dfIcon('search', { size: 12 })} Оценить через Radar</button><button type="button" class="btn btn-sm btn-ok" data-action="ci-handoff-project" data-id="${esc(sel.id)}">${dfIcon('plus', { size: 12 })} В проект + Spec Studio</button><button type="button" class="btn btn-sm" data-action="ci-watchlist" data-id="${esc(sel.id)}">В Watchlist Radar</button><button type="button" class="btn btn-sm" data-action="ci-toggle-edit" data-id="${esc(sel.id)}">${dfIcon('edit', { size: 12 })} Изменить</button><button type="button" class="btn btn-sm" data-action="ci-archive" data-id="${esc(sel.id)}">В архив</button><button type="button" class="btn btn-sm btn-danger" data-action="ci-delete" data-id="${esc(sel.id)}">${dfIcon('trash', { size: 12 })} Удалить</button></div>`
      + `</div></div>`
    : '<div class="sub-box df-empty-box"><div class="section-sub">Добавьте коммерческую идею, чтобы оценить её через Radar Scout Pro.</div></div>';

  return `<div class="df-min-page" data-commercial-ideas="v1"><div class="df-min-head"><div><h2 class="df-h2 df-inline-ico">${dfIcon('sparkles')} Коммерческие идеи · Radar Scout Pro</h2><div class="section-sub">Гибридный мост (:4799 + Headless CLI) → GO / WATCH / NO-GO → проект и Spec Studio.</div></div><div class="df-row-gap df-wrap"><span class="pill ${rs?.mode === 'live_api' ? 'pill-ok' : (rs?.mode === 'headless_cli' ? 'pill-info' : '')}">Radar: ${esc(rsLabel)}</span><button type="button" class="btn btn-sm" data-action="ci-check-radar">${dfIcon('refresh', { size: 12 })}</button><button type="button" class="btn btn-sm" data-action="ci-toggle-thresholds">${dfIcon('sliders', { size: 12 })} Пороги</button><button type="button" class="btn btn-sm btn-primary" data-action="ci-toggle-add">${dfIcon('plus', { size: 12 })} Идея</button></div></div>`
    + `<div class="kpi-grid"><div class="kpi-card"><div class="kpi-label">Всего идей</div><div class="kpi-value mono">${esc(stats.total)}</div></div><div class="kpi-card"><div class="kpi-label">GO</div><div class="kpi-value mono df-text-ok">${esc(stats.go)}</div></div><div class="kpi-card"><div class="kpi-label">WATCH</div><div class="kpi-value mono">${esc(stats.watch)}</div></div><div class="kpi-card"><div class="kpi-label">В разработке</div><div class="kpi-value mono">${esc(stats.inDevelopment)}</div></div></div>`
    + formHtml
    + `<div class="split-2"><div class="panel"><div class="panel-body df-stack-sm">${items.length ? items.map((it) => `<button type="button" class="df-list-row df-between df-full-w ${it.id === selId ? 'is-active' : ''}" data-action="ci-select" data-id="${esc(it.id)}"><div><div class="mono"><strong>${esc(it.id)}</strong> ${esc(it.title)}</div><div class="section-sub">${esc(ST_LBL[it.stage] || it.stage)} · ${esc(MKT_LBL[it.market] || it.market)} · ${esc(it.score)}/100</div></div><span class="pill ${VD_CLS[it.verdict] || ''}">${esc(it.verdict)}</span></button>`).join('') : '<div class="section-sub">Список идей пуст.</div>'}</div></div><div>${detailHtml}</div></div></div>`;
}

export async function handleCommercialIdeaAction(action, btn, deps = {}) {
  const { state, transport, refreshDashboard, render, addToast } = deps;
  state.commIdeas = state.commIdeas || {};
  const ui = state.commIdeas;

  if (action === 'ci-toggle-add') { ui.openForm = ui.openForm === 'add' ? '' : 'add'; render?.(); return true; }
  if (action === 'ci-toggle-edit') {
    if (btn.dataset.id) ui.selectedId = btn.dataset.id;
    ui.openForm = ui.openForm === 'edit' ? '' : 'edit';
    render?.(); return true;
  }
  if (action === 'ci-toggle-thresholds') { ui.openForm = ui.openForm === 'thresholds' ? '' : 'thresholds'; render?.(); return true; }
  if (action === 'ci-close-form') { ui.openForm = ''; render?.(); return true; }
  if (action === 'ci-select') { ui.selectedId = btn.dataset.id || ''; render?.(); return true; }
  if (action === 'ci-check-radar') {
    const res = await transport.callTool('app_commercial_idea_action', { action: 'radar_status' });
    const sc = res?.structuredContent || res;
    if (sc?.ok) { ui.radarStatus = sc; addToast?.(`Radar Scout Pro: ${sc.mode}${sc.liveApiNeedsToken ? ' (нужен токен)' : ''}`); }
    else addToast?.(sc?.guidance || 'Не удалось проверить статус Radar Scout Pro', 'err');
    render?.(); return true;
  }
  const parseStrictInt = (id, label) => {
    const raw = String(document.getElementById(id)?.value ?? '').trim();
    if (!raw || !/^-?\d+$/.test(raw)) { addToast?.(`Введите целое число: ${label}`, 'err'); return null; }
    return Number(raw);
  };
  if (action === 'ci-submit-add') {
    const title = String(document.getElementById('ci-title')?.value || '').trim();
    if (!title) { addToast?.('Введите название идеи', 'err'); return true; }
    const mvpWeeks = parseStrictInt('ci-mvp-weeks', 'MVP (нед.)');
    if (mvpWeeks === null) return true;
    const res = await transport.callTool('app_commercial_idea_action', {
      action: 'create_idea',
      title,
      hypothesis: String(document.getElementById('ci-hypothesis')?.value || '').trim(),
      targetAudience: String(document.getElementById('ci-audience')?.value || '').trim(),
      monetizationModel: String(document.getElementById('ci-monetization')?.value || '').trim(),
      market: document.getElementById('ci-market')?.value || 'ru_intl',
      estimatedMvpWeeks: mvpWeeks,
    });
    const sc = res?.structuredContent || res;
    if (sc?.ok && sc?.item) { ui.openForm = ''; ui.selectedId = sc.item.id; await refreshDashboard?.(true); addToast?.(`Идея ${sc.item.id} добавлена`); }
    else addToast?.(sc?.guidance || 'Не удалось добавить идею', 'err');
    return true;
  }
  if (action === 'ci-submit-edit') {
    const id = String(btn.dataset.id || ui.selectedId || '').trim();
    const title = String(document.getElementById('ci-edit-title')?.value || '').trim();
    if (!id || !title) { addToast?.('Введите название идеи', 'err'); return true; }
    const estimatedMvpWeeks = parseStrictInt('ci-edit-mvp-weeks', 'MVP (нед.)');
    if (estimatedMvpWeeks === null) return true;
    try {
      const res = await transport.callTool('app_commercial_idea_action', {
        action: 'update_idea',
        id,
        title,
        hypothesis: String(document.getElementById('ci-edit-hypothesis')?.value || '').trim(),
        targetAudience: String(document.getElementById('ci-edit-audience')?.value || '').trim(),
        monetizationModel: String(document.getElementById('ci-edit-monetization')?.value || '').trim(),
        market: document.getElementById('ci-edit-market')?.value || 'ru_intl',
        estimatedMvpWeeks,
      });
      const sc = res?.structuredContent || res;
      if (sc?.ok && sc?.item) { ui.openForm = ''; ui.selectedId = sc.item.id; await refreshDashboard?.(true); addToast?.(`Идея ${sc.item.id} обновлена`); }
      else addToast?.(sc?.guidance || 'Не удалось обновить идею', 'err');
    } catch (err) {
      addToast?.(`Ошибка обновления идеи: ${err?.message || err}`, 'err');
    }
    return true;
  }
  if (action === 'ci-delete') {
    const id = String(btn.dataset.id || ui.selectedId || '').trim();
    if (!id) return true;
    state.confirmModal = {
      title: `Удалить коммерческую идею ${id}?`,
      message: 'Запись будет безвозвратно удалена из реестра коммерческих идей.',
      onConfirm: async () => {
        try {
          const res = await transport.callTool('app_commercial_idea_action', { action: 'delete_idea', id });
          const sc = res?.structuredContent || res;
          if (sc?.ok) {
            if (ui.selectedId === id) ui.selectedId = '';
            if (ui.openForm === 'edit') ui.openForm = '';
            await refreshDashboard?.(true);
            addToast?.(`Идея ${id} удалена`);
          } else addToast?.(sc?.guidance || 'Не удалось удалить идею', 'err');
        } catch (err) {
          addToast?.(`Ошибка удаления идеи: ${err?.message || err}`, 'err');
        }
      },
    };
    render?.();
    return true;
  }
  if (action === 'ci-save-thresholds') {
    const goMinScore = parseStrictInt('ci-th-go', 'GO мин. балл');
    const watchMinScore = parseStrictInt('ci-th-watch', 'WATCH мин. балл');
    const maxRiskScore = parseStrictInt('ci-th-risk', 'Макс. риск');
    const maxMvpWeeks = parseStrictInt('ci-th-weeks', 'Макс. MVP (нед.)');
    if ([goMinScore, watchMinScore, maxRiskScore, maxMvpWeeks].some((v) => v === null)) return true;
    const res = await transport.callTool('app_commercial_idea_action', {
      action: 'save_thresholds',
      market: document.getElementById('ci-th-market')?.value || 'ru_intl',
      goMinScore,
      watchMinScore,
      minWtpStage: document.getElementById('ci-th-wtp')?.value || 'W2',
      maxRiskScore,
      maxMvpWeeks,
    });
    const sc = res?.structuredContent || res;
    if (sc?.ok) { ui.openForm = ''; await refreshDashboard?.(true); addToast?.('Пороги GO / WATCH / NO-GO сохранены'); }
    else addToast?.(sc?.guidance || 'Не удалось сохранить пороги', 'err');
    return true;
  }
  if (action === 'ci-evaluate') {
    if (ui.busy) return true;
    const id = btn.dataset.id;
    ui.busy = true; render?.();
    try {
      const res = await transport.callTool('app_commercial_idea_action', { action: 'evaluate_idea', id });
      const sc = res?.structuredContent || res;
      if (sc?.ok && sc?.item) {
        ui.selectedId = id;
        await refreshDashboard?.(true);
        addToast?.(`${id}: ${sc.item.verdict} (${sc.item.score}/100 · ${sc.item.radarMode})`);
      } else addToast?.(sc?.guidance || 'Radar Scout Pro недоступен', 'err');
    } finally {
      ui.busy = false; render?.();
    }
    return true;
  }
  if (action === 'ci-watchlist') {
    const id = btn.dataset.id;
    const res = await transport.callTool('app_commercial_idea_action', { action: 'send_to_watchlist', id });
    const sc = res?.structuredContent || res;
    if (sc?.ok) { await refreshDashboard?.(true); addToast?.(`${id} добавлена в Watchlist Radar`); }
    else addToast?.(sc?.guidance || 'Ошибка Watchlist Radar', 'err');
    return true;
  }
  if (action === 'ci-archive') {
    const id = btn.dataset.id;
    const refusalReason = String(document.getElementById('ci-refusal-input')?.value || '').trim();
    const res = await transport.callTool('app_commercial_idea_action', { action: 'archive_idea', id, refusalReason });
    const sc = res?.structuredContent || res;
    if (sc?.ok) { await refreshDashboard?.(true); addToast?.(`${id} перемещена в архив`); }
    else addToast?.(sc?.guidance || 'Не удалось архивировать идею', 'err');
    return true;
  }
  if (action === 'ci-handoff-project') {
    const id = btn.dataset.id;
    state.confirmModal = {
      title: `Передать идею ${id} в «Создать проект + Spec Studio»?`,
      message: 'Идея перейдёт в статус «В разработке», а имя, бриф и черновик Mini-TZ предзаполнят форму нового проекта.',
      onConfirm: async () => {
        const res = await transport.callTool('app_commercial_idea_action', { action: 'launch_project_draft', id, confirmAction: true });
        const sc = res?.structuredContent || res;
        if (sc?.ok && sc?.handoff) {
          const handoffDraft = {
            ideaId: id,
            name: sc.handoff.suggestedName,
            brief: sc.handoff.brief,
            tier: sc.handoff.tier,
            preset: sc.handoff.preset,
          };
          state.cp = { ...(state.cp || {}), ...handoffDraft };
          state.specStudio = { ...(state.specStudio || {}), briefDraft: sc.handoff.brief };
          try {
            if (typeof window !== 'undefined' && window.localStorage) {
              window.localStorage.setItem('df-cc-ci-handoff', JSON.stringify(handoffDraft));
            }
          } catch { /* ignore storage quota/sandbox errors */ }
          state.operatorMode = false;
          state.specStudioMode = false;
          state.createProjectMode = state.viewMode !== 'minimal';
          if (state.viewMode === 'minimal') state.minimalTab = 'create-project';
          await refreshDashboard?.(true);
          addToast?.(`Черновик проекта «${sc.handoff.suggestedName}» готов`);
        } else addToast?.(sc?.guidance || 'Не удалось подготовить проект', 'err');
      },
    };
    render?.();
    return true;
  }
  return false;
}
