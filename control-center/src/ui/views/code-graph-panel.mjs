import { esc, fmtCompact } from '../components.mjs';
import { dfIcon } from '../df-icons.mjs';

export function renderCodeGraphPanel(state = {}) {
  const cg = state?.codeGraph || {};
  const busy = Boolean(cg.busy);
  const query = String(cg.query || '');
  const stats = cg.stats || cg.lastResult?.stats || null;
  const res = cg.lastResult || null;

  const statsStrip = stats
    ? `<span class="section-sub mono">файлов:${esc(stats.files)} · узлов:${esc(stats.nodes)} · рёбер:${esc(stats.edges)} · unres:${esc(stats.unresolved)} · WAL:${esc(fmtCompact(stats.walBytes || 0))}B</span>`
    : '<span class="section-sub">Индекс ещё не запрашивался.</span>';

  let bodyHtml = '<div class="section-sub">Единый инструмент <code>df_code_explore</code> (SQLite + WAL valve) возвращает пронумерованный исходник, вызывающих/вызываемых и Blast Radius за 1 round-trip.</div>';
  if (res?.recoverable) {
    bodyHtml = `<div class="df-ss-warning df-inline-ico" role="status">${dfIcon('info', { size: 13 })} <span>${esc(res.guidance || res.code || 'Индекс не готов')}</span></div>`;
  } else if (res?.ok && Array.isArray(res.results)) {
    const br = res.blastRadius || { impactedNodeCount: 0, impactedFiles: [] };
    const itemsHtml = res.results.length
      ? res.results.slice(0, 6).map((r) => {
        const callers = Array.isArray(r.callers) ? r.callers.length : 0;
        const callees = Array.isArray(r.callees) ? r.callees.length : 0;
        const bounds = Array.isArray(r.dynamicBoundaries) ? r.dynamicBoundaries.length : 0;
        const snip = r.snippet ? `<pre class="code-box mono">${esc(r.snippet)}</pre>` : '';
        return `<div class="sub-box df-stack-sm"><div class="df-between df-wrap"><span class="df-row-gap df-wrap"><strong class="mono">${esc(r.name)}</strong><span class="section-sub mono">${esc(r.filePath)}:${esc(r.startLine)}–${esc(r.endLine)}</span></span><span class="section-sub mono">←${esc(callers)} · →${esc(callees)}${bounds ? ` · dyn:${esc(bounds)}` : ''}</span></div>${snip}</div>`;
      }).join('')
      : '<div class="section-sub">Совпадений по запросу не найдено.</div>';
    bodyHtml = `<div class="df-stack-sm"><div class="df-row-gap df-wrap"><span class="pill pill-info">Найдено: ${esc(res.matchCount ?? res.results.length)}</span><span class="pill ${br.impactedNodeCount > 0 ? 'pill-warn' : 'pill-ok'}">Blast Radius: ${esc(br.impactedNodeCount)} узл. / ${esc((br.impactedFiles || []).length)} файл.</span></div>${itemsHtml}</div>`;
  } else if (res?.indexedFiles !== undefined) {
    bodyHtml = `<div class="df-row-gap df-wrap"><span class="pill pill-ok">Индексировано: ${esc(res.indexedFiles)}</span><span class="section-sub mono">пропущено:${esc(res.skippedUnchanged)} · удалено:${esc(res.removedFiles)} · доразрешено:${esc(res.reResolved || 0)}</span></div>`;
  }

  return `<div class="panel" data-code-graph="panel">
    <div class="panel-head">
      <div class="panel-title df-inline-ico">${dfIcon('database', { size: 14 })} Локальный граф кода (DF Code Graph · SQLite WAL)</div>
      ${statsStrip}
    </div>
    <div class="panel-body df-stack-sm">
      <div class="df-row-gap df-wrap">
        <label class="sr-only" for="cg-query-input">Поиск символа или файла в графе кода</label>
        <input class="input mono df-flex-input" id="cg-query-input" value="${esc(query)}" placeholder="Символ или файл (например: compileSpecToIr, worktree-guard)..." />
        <button type="button" class="btn btn-sm" data-action="cg-index" ${busy ? 'disabled' : ''}>${dfIcon('refresh', { size: 12, className: busy ? 'df-spin' : '' })} Индексировать проект</button>
        <button type="button" class="btn btn-sm btn-primary" data-action="cg-explore" ${busy ? 'disabled' : ''}>${dfIcon('search', { size: 12 })} Исследовать (Blast Radius)</button>
      </div>
      ${bodyHtml}
    </div>
  </div>`;
}

export async function handleCodeGraphAction(action, _btn, deps = {}) {
  const { state, transport, render, addToast } = deps;
  state.codeGraph = state.codeGraph || {};
  const inputEl = typeof document !== 'undefined' ? document.getElementById('cg-query-input') : null;
  if (inputEl) state.codeGraph.query = inputEl.value;

  if (action === 'cg-index') {
    state.codeGraph.busy = true;
    render?.();
    try {
      const res = await transport.callTool('df_code_explore', { action: 'index' });
      const sc = res?.structuredContent || res;
      state.codeGraph.lastResult = sc;
      if (sc?.stats) state.codeGraph.stats = sc.stats;
      addToast?.(sc?.ok ? `Граф обновлён: ${sc.indexedFiles} файл., доразрешено ${sc.reResolved || 0}` : (sc?.guidance || 'Ошибка индексации'), sc?.ok ? 'ok' : 'err');
    } catch (err) {
      addToast?.(`Ошибка индексации графа: ${err?.message || err}`, 'err');
    } finally {
      state.codeGraph.busy = false;
      render?.();
    }
    return true;
  }

  if (action === 'cg-explore') {
    state.codeGraph.busy = true;
    render?.();
    try {
      const res = await transport.callTool('df_code_explore', {
        action: 'explore',
        query: state.codeGraph.query || '',
        maxDepth: 2,
        maxResults: 6,
      });
      const sc = res?.structuredContent || res;
      state.codeGraph.lastResult = sc;
      if (sc?.stats) state.codeGraph.stats = sc.stats;
      if (sc?.recoverable) addToast?.(sc.guidance || sc.code, 'warn');
    } catch (err) {
      addToast?.(`Ошибка поиска в графе: ${err?.message || err}`, 'err');
    } finally {
      state.codeGraph.busy = false;
      render?.();
    }
    return true;
  }

  return false;
}
