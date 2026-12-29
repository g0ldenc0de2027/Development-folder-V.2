import { esc, fmtNum } from '../components.mjs';
import { dfIcon } from '../df-icons.mjs';

const KIND_LABELS = Object.freeze({
  'mental-model': 'Модель', decision: 'ADR', lesson: 'Урок', reference: 'Справка',
  research: 'Обзор', observation: 'Наблюд.', fact: 'Факт', experience: 'Опыт', recipe: 'Рецепт',
});
const kLabel = (k) => KIND_LABELS[k] || String(k || 'прочее');
const freshPill = (s) => (s === 'fresh' ? '<span class="pill pill-ok">FRESH</span>' : s === 'stale' ? '<span class="pill pill-danger">STALE</span>' : '<span class="pill pill-warn">UNVERIFIED</span>');
const entityChips = (list, withCount) => list.map((e) => `<button class="btn btn-sm" data-action="kb-graph-entity" data-entity="${esc(e.id)}" title="${esc(e.label || e.id)}"><span class="mono">${esc(e.id)}</span>${withCount ? ` <span class="section-sub">×${fmtNum(e.recordCount)}</span>` : ''}</button>`).join('');

function renderReader(r, loading, err) {
  if (loading) return '<div class="panel" data-kb-reader="loading"><div class="panel-body section-sub">Загрузка записи…</div></div>';
  if (err) return `<div class="alert-item alert-warn"><strong>${esc(err)}</strong><button class="btn btn-sm" data-action="kb-local-reader-close">Закрыть</button></div>`;
  if (!r?.record) return '';
  const { record: rec, backlinks = [], contradictions = [] } = r;
  const ents = rec.entities || [];
  const rels = rec.relations || [];
  const clashTotal = Number(r.contradictionsTotal ?? contradictions.length);
  const clashMore = Boolean(r.contradictionsTruncated) ? '+' : '';
  const clashHtml = contradictions.length
    ? `<div class="alert-item alert-warn u-mb-2"><div><strong>Возможные противоречия (${fmtNum(clashTotal)}${clashMore}):</strong> ${contradictions.map((c) => `<button type="button" class="btn btn-sm" data-action="kb-local-read" data-record-id="${esc(c.id)}">${esc(c.id)}</button> (${esc(c.reason)})`).join(' · ')}</div></div>`
    : '';
  return `<div class="panel u-mt-3" data-kb-reader="open" data-trust="untrusted">
<div class="panel-head"><div><div class="panel-title">${esc(rec.title)}</div><div class="section-sub mono">${esc(rec.id)} · ${esc(kLabel(rec.kind))} · ${esc(rec.path)}${rec.contentSha256 ? ` · ${esc(String(rec.contentSha256).slice(0, 10))}` : ''}</div></div>
<div class="inline-actions">${freshPill(rec.freshnessStatus)}<span class="pill">untrusted</span><button class="btn btn-sm" data-action="kb-local-promote-fill" data-record-id="${esc(rec.id)}">↗ Promote</button><button class="btn btn-sm" data-action="kb-local-reader-close" aria-label="Закрыть">${dfIcon('close', { size: 12 })}</button></div></div>
<div class="panel-body">${clashHtml}${ents.length ? `<div class="inline-actions u-wrap u-gap-2 u-mb-2">${entityChips(ents)}</div>` : ''}
${rels.length ? `<div class="section-sub mono u-mb-2">${rels.map((x) => `${esc(x.from)} —[${esc(x.rel)}]→ ${esc(x.to)}`).join('<br />')}</div>` : ''}
${backlinks.length ? `<div class="inline-actions u-wrap u-gap-2 u-mb-2"><span class="kpi-label">Backlinks:</span>${backlinks.slice(0, 12).map((b) => `<button class="btn btn-sm" data-action="kb-local-read" data-record-id="${esc(b.id)}" title="${esc(`${b.title}${b.idfScore ? ` · IDF ${b.idfScore}` : ''}${b.sharedFiles?.length ? ` · файлы: ${b.sharedFiles.join(', ')}` : ''}`)}">${b.derivedFrom ? '★ ' : ''}${esc(b.id)}</button>`).join('')}</div>` : ''}
<pre class="mono u-pre-box">${esc(r.content || '')}</pre>${r.truncated ? '<div class="section-sub">Показаны первые 64 КиБ.</div>' : ''}</div></div>`;
}

export function renderLocalKbSecondBrainPanel(loc = {}, state = {}) {
  const g = loc.graph || {};
  const f = loc.freshness || {};
  const recs = Array.isArray(loc.records) ? loc.records : [];
  const activeKind = String(state.kbLocalKind || 'all');
  const q = String(state.kbLocalFilter || '').trim().toLowerCase();
  const activeId = state.kbLocalReader?.record?.id || '';
  const total = loc.totalRecords || recs.length;
  const filtered = recs.filter((r) => (activeKind === 'all' || r.kind === activeKind) && (!q || `${r.id} ${r.title} ${r.kind}`.toLowerCase().includes(q)));
  const kinds = Object.entries(loc.byKind || {}).sort((a, b) => (b[1] - a[1]) || a[0].localeCompare(b[0]));
  const chips = [['all', 'Все', total], ...kinds.map(([k, c]) => [k, kLabel(k), c])]
    .map(([k, l, c]) => `<button class="btn btn-sm ${activeKind === k ? 'btn-primary' : ''}" data-action="kb-local-kind" data-kind="${esc(k)}">${esc(l)} (${fmtNum(c)})</button>`).join('');
  const top = Array.isArray(g.topEntities) ? g.topEntities : [];

  const freshOk = (f.staleCount || 0) === 0 && (f.unverifiedCount || 0) === 0 && total > 0 && (f.freshCount || 0) === total;
  const freshBadge = (f.staleCount || 0) > 0
    ? `<span class="pill pill-danger">Устарело: ${fmtNum(f.staleCount)}</span>`
    : `<span class="pill ${freshOk ? 'pill-ok' : 'pill-warn'}">${freshOk ? `FRESH ${fmtNum(f.freshCount)}/${fmtNum(total)}` : `Не провер.: ${fmtNum(f.unverifiedCount || (total - (f.freshCount || 0)))}`}</span>`;
  const clashTotal = Number(loc.contradictions?.total ?? loc.contradictions?.count ?? 0);
  const clashTrunc = Boolean(loc.contradictions?.truncated);
  const clashPill = clashTotal > 0 ? `<span class="pill pill-warn">Конфликтов: ${fmtNum(clashTotal)}${clashTrunc ? '+' : ''}</span>` : '';
  return `<div class="panel" data-kb-brain-panel="local">
<div class="panel-head"><div><div class="panel-title">Второй мозг · Граф и свежесть KB2</div><div class="section-sub">Покрытие: <b>${esc(g.coveragePct ?? 0)}%</b> · Сирот: <b>${fmtNum(g.orphanCount || 0)}</b> · Узлов: <b>${fmtNum(g.entitiesCount || 0)}</b> · Связей: <b>${fmtNum(g.relationsCount || 0)}</b> · Пересмотр: <span class="mono">${esc(f.nextRecheckUtc ? String(f.nextRecheckUtc).slice(0, 10) : '—')}</span></div></div><div class="inline-actions">${clashPill}${freshBadge}</div></div>
<div class="panel-body">${top.length ? `<div class="inline-actions u-wrap u-gap-2 u-mb-2">${entityChips(top, true)}</div>` : ''}
<div class="inline-actions u-wrap u-gap-2 u-mb-2"><input class="input u-flex-200" id="kb-local-filter" placeholder="Фильтр записей..." value="${esc(state.kbLocalFilter || '')}" /><button class="btn btn-sm" data-action="kb-local-filter-apply">Найти</button>${chips}</div>
<div class="table-wrap u-scroll-y-lg"><table class="cc-table"><thead><tr><th>Запись</th><th>Тип</th><th>Свежесть</th><th>Граф</th><th></th></tr></thead><tbody>
${filtered.length ? filtered.map((r) => `<tr><td><b>${esc(r.title)}</b><div class="section-sub mono">${esc(r.id)}</div></td><td><span class="pill">${esc(kLabel(r.kind))}</span></td><td>${freshPill(r.freshnessStatus)}</td><td class="mono section-sub">${fmtNum(r.entitiesCount || 0)}/${fmtNum(r.relationsCount || 0)}</td><td><button class="btn btn-sm ${activeId === r.id ? 'btn-primary' : ''}" data-action="kb-local-read" data-record-id="${esc(r.id)}">Открыть</button></td></tr>`).join('') : '<tr><td colspan="5" class="section-sub">Ничего не найдено.</td></tr>'}
</tbody></table></div>${renderReader(state.kbLocalReader, state.kbLocalReaderLoading, state.kbLocalReaderError)}</div></div>`;
}

let bound = false;
let readSeq = 0;
export function bindLocalKbBrainListeners({ state, render }) {
  if (bound || typeof document === 'undefined') return;
  bound = true;
  document.addEventListener('input', (ev) => {
    const el = ev.target;
    if (el?.id !== 'kb-local-filter') return;
    const s = el.selectionStart;
    state.kbLocalFilter = el.value;
    render();
    const nx = document.getElementById('kb-local-filter');
    if (nx) { nx.focus(); if (typeof s === 'number') try { nx.setSelectionRange(s, s); } catch {} }
  });
  document.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Enter' || ev.shiftKey || ev.ctrlKey || ev.altKey || ev.metaKey) return;
    const id = ev.target?.id;
    if (id === 'kb-query-input') {
      ev.preventDefault();
      document.querySelector('[data-action="kb-cmd"][data-cmd="recall"]')?.click();
    } else if (id === 'kb-local-filter') {
      ev.preventDefault();
      state.kbLocalFilter = String(ev.target.value || '');
      render();
      document.getElementById('kb-local-filter')?.focus();
    }
  });
}

export async function handleLocalKbBrainAction(action, btn, { transport, state, addToast, refreshDashboard, render }) {
  if (action === 'kb-local-kind') { state.kbLocalKind = btn.dataset.kind || 'all'; render(); return true; }
  if (action === 'kb-local-filter-apply') { state.kbLocalFilter = String(document.getElementById('kb-local-filter')?.value || ''); render(); return true; }
  if (action === 'kb-local-reader-close') { readSeq += 1; Object.assign(state, { kbLocalReader: null, kbLocalReaderError: '', kbLocalReaderLoading: false }); render(); return true; }
  if (action === 'kb-local-promote-fill') {
    const id = btn.dataset.recordId || '';
    state.kbPromoteId = id; render();
    const el = document.getElementById('kb-promote-id');
    if (el) { el.value = id; el.focus(); }
    addToast(`Promote: ${id}`); return true;
  }
  if (action === 'kb-local-read') {
    const recordId = btn.dataset.recordId || '';
    if (!recordId) return true;
    const seq = ++readSeq;
    Object.assign(state, { kbLocalReaderLoading: true, kbLocalReaderError: '' }); render();
    try {
      const res = await transport.callTool('app_kb_action', { action: 'local_read', recordId });
      if (seq !== readSeq) return true;
      const sc = res?.structuredContent || res;
      if (sc?.ok) Object.assign(state, { kbLocalReader: sc, kbLocalReaderError: '' });
      else { Object.assign(state, { kbLocalReader: null, kbLocalReaderError: sc?.error || 'Ошибка чтения' }); addToast(state.kbLocalReaderError, 'err'); }
    } catch (e) {
      if (seq !== readSeq) return true;
      Object.assign(state, { kbLocalReader: null, kbLocalReaderError: e?.message || 'Ошибка чтения' }); addToast(state.kbLocalReaderError, 'err');
    }
    state.kbLocalReaderLoading = false; render(); return true;
  }
  if (action === 'kb-graph-entity') {
    const entityId = btn.dataset.entity || '';
    if (!entityId) return true;
    try {
      const res = await transport.callTool('app_kb_action', { action: 'graph', entityId, maxDepth: 2 });
      const sc = res?.structuredContent || res;
      await refreshDashboard(true); addToast(sc?.ok ? `Граф: ${entityId}` : (sc?.error || 'Ошибка графа'), sc?.ok ? 'ok' : 'err');
    } catch (e) { addToast(e?.message || 'Ошибка графа', 'err'); }
    return true;
  }
  if (action === 'kb-cmd' && btn.dataset.cmd === 'brief') {
    const q = String(document.getElementById('kb-query-input')?.value || '').trim();
    const ent = state.dashboard?.summaries?.['knowledge-base']?.localKb?.graph?.topEntities?.[0]?.id || '';
    if (!q && !ent) { addToast('Введите запрос', 'err'); return true; }
    state.kbQuery = q;
    try {
      const p = { action: 'brief', includeShared: Boolean(document.getElementById('kb-inc-shared')?.checked), ...(q ? { query: q } : { entityId: ent }) };
      const res = await transport.callTool('app_kb_action', p);
      const sc = res?.structuredContent || res;
      await refreshDashboard(true); addToast(sc?.ok ? 'Бриф собран' : (sc?.error || 'Ошибка брифа'), sc?.ok ? 'ok' : 'err');
    } catch (e) { addToast(e?.message || 'Ошибка брифа', 'err'); }
    return true;
  }
  return false;
}
