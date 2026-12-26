import { esc } from '../components.mjs';
import { dfIcon } from '../df-icons.mjs';

const SS = 'section-sub',
  BP = 'btn-primary',
  SB = 'sub-box df-stack-sm',
  RW = 'df-row-gap df-wrap',
  dv = (c, b) => `<div class="${c}">${b}</div>`,
  p = (t, c = '') => `<span class="pill ${c}">${esc(t)}</span>`,
  ic = (n, s = 12) => dfIcon(n, { size: s }),
  bt = (a, t, c = '', x = '') => `<button type="button" class="btn btn-sm ${c}" data-action="dfmcp-${a}"${x}>${t}</button>`,
  sr = (id, t) => `<label class="sr-only" for="${id}">${t}</label>`,
  ar = (a, b) => (Array.isArray(a) ? a : Array.isArray(b) ? b : []),
  sf = (k) => (k === 'write-gated' ? ['Write', 'pill-warn'] : k === 'preview' ? ['Dry', 'pill-info'] : ['Read', 'pill-ok']),
  at = (k, v) => ` ${k}="${esc(v)}"`,
  opt = (v, t, s) => `<option${at('value', v)}${s ? ' selected' : ''}>${esc(t)}</option>`,
  st = (S = {}) => {
    const u = S.dfMcp || {}, s = S?.dashboard?.summaries?.['spec-gate-security']?.dfStudioMcp || {}, t = ar(u.tools, s.tools);
    return { cats: ar(u.categories, s.categories), tools: t, total: +s.totalCount || t.length || 41, cat: String(u.category || 'all'), q: String(u.query || ''), sel: String(u.selectedTool || 'project_brief'), busy: !!u.busy, cfm: String(u.confirmTool || ''), pb: u.paramsByTool || {}, last: u.lastInvocation ?? s.lastInvocation, hist: ar(u.history, s.history) };
  },
  flt = (ts, c, q) => { const k = String(q || '').trim().toLowerCase(); return ts.filter((t) => (c === 'all' || t.category === c) && (!k || `${t.name} ${t.titleRu || ''} ${t.descriptionRu || ''}`.toLowerCase().includes(k))); },
  fld = (tn, f, vs) => {
    const id = `dfm-${tn}-${f.key}`, v = Object.hasOwn(vs, f.key) ? vs[f.key] : f.defaultValue ?? '', da = `${at('id', id)}${at('data-f', f.key)}${at('data-tool', tn)}`;
    if (f.type === 'boolean') return `<label class="df-row-gap"${at('for', id)}><input type="checkbox"${da}${v === true || v === 'true' ? ' checked' : ''}/>${esc(f.labelRu)}</label>`;
    const ph = at('placeholder', f.placeholder || ''), el = f.type === 'select'
      ? `<select class="select"${da}>${(f.options || []).map((o) => opt(o, o || '—', String(v) === String(o))).join('')}</select>`
      : f.type === 'textarea'
        ? `<textarea class="input mono" rows="2"${da}${ph}>${esc(v)}</textarea>`
        : `<input class="input mono"${at('type', f.type === 'number' ? 'number' : 'text')}${da}${ph}${at('value', v)}/>`;
    return dv('df-stack-sm', `<label class="${SS}"${at('for', id)}>${esc(f.labelRu)}${f.required ? '*' : ''}</label>${el}`);
  };

const boundMcpStates = new WeakSet();

export function syncDfStudioMcpField(state, target) {
  if (!state || !target) return false;
  const ui = (state.dfMcp = state.dfMcp || {});
  if (target.id === 'dfmcp-search') { ui.query = target.value; return true; }
  if (target.id === 'dfmcp-target') { ui.targetId = target.value; return true; }
  const key = target.dataset?.f;
  const toolName = target.dataset?.tool;
  if (!key || !toolName) return false;
  const pb = (ui.paramsByTool = ui.paramsByTool || {});
  const toolParams = (pb[toolName] = pb[toolName] || {});
  toolParams[key] = target.type === 'checkbox' ? !!target.checked : target.value;
  return true;
}

function ensureDfStudioMcpInputBinding(state) {
  if (typeof document === 'undefined' || !state || typeof state !== 'object' || boundMcpStates.has(state)) return;
  boundMcpStates.add(state);
  const onFieldEvent = (ev) => syncDfStudioMcpField(state, ev.target);
  document.addEventListener('input', onFieldEvent);
  document.addEventListener('change', onFieldEvent);
}

export function renderDfStudioMcpPanel(state = {}) {
  ensureDfStudioMcpInputBinding(state);
  const u = st(state), ts = state?.dashboard?.summaries?.['spec-gate-security']?.targets || [];
  const tgt = state.dfMcp?.targetId || state.selectedEngTarget || ts[0]?.id || 'v2:main';
  const list = flt(u.tools, u.cat, u.q), cur = u.tools.find((t) => t.name === u.sel) || list[0] || u.tools[0], cnt = {};
  for (const t of u.tools) cnt[t.category] = (cnt[t.category] || 0) + 1;
  const dis = u.busy ? ' disabled' : '', mn = (x) => `<strong class="mono">${esc(x)}</strong>`;
  const cats = bt('cat', `Все (${u.tools.length})`, u.cat === 'all' ? BP : '', ` data-cat="all" aria-pressed="${u.cat === 'all'}"`)
    + u.cats.map((c) => bt('cat', `${ic(c.icon)}${esc(c.titleRu)} (${cnt[c.id] || 0})`, `df-inline-ico${u.cat === c.id ? ` ${BP}` : ''}`, `${at('data-cat', c.id)} aria-pressed="${u.cat === c.id}"`)).join('');
  const rows = list.map((t) => { const [l, c] = sf(t.safety), a = cur && t.name === cur.name; return `<button type="button" class="df-list-row df-between df-full-w${a ? ' is-active' : ''}" data-action="dfmcp-select"${at('data-tool', t.name)} aria-pressed="${!!a}"><span>${mn(t.name)}<br/><span class="${SS}">${esc(t.titleRu)}</span></span>${p(l, c)}</button>`; }).join('') || dv(SS, '—');
  const r = u.last, rok = !!r?.ok, rb = r ? (r.data != null ? JSON.stringify(r.data, null, 2) : String(r.rawText || r.guidance || r.error || '')) : '';
  const rHtml = r ? dv(SB, `${dv('df-between', mn(r.tool) + p(rok ? 'PASS' : r.recoverable ? 'INFO' : 'ERR', rok ? 'pill-ok' : r.recoverable ? 'pill-warn' : 'pill-danger'))}${r.guidance ? dv(SS, esc(r.guidance)) : ''}${!rok && r.error ? dv(`${SS} mono`, esc(r.error)) : ''}<pre class="dfmcp-out mono">${esc(rb.slice(0, 6000))}</pre>`) : '';
  let det = dv(SB, bt('load', `${ic('refresh')}Загрузить (${u.total})`, BP, dis));
  if (cur) {
    const [l, c] = sf(cur.safety), wg = cur.safety === 'write-gated', fs = cur.fields || [], dt = at('data-tool', cur.name);
    const cfm = wg && u.cfm === cur.name ? `<div class="sub-box df-row-gap" data-dfmcp-confirm="true"><strong class="df-inline-ico">${ic('alert-triangle')}Ок?</strong>${bt('confirm-run', 'Да', BP, dt + dis)}${bt('cancel-confirm', 'Нет')}</div>` : '';
    det = dv(SB, dv('df-between', mn(cur.name) + p(l, c)) + dv(SS, esc(cur.descriptionRu)) + (fs.length ? dv('dfmcp-grid', fs.map((f) => fld(cur.name, f, u.pb[cur.name] || {})).join('')) : '') + dv('df-row-gap', bt('run', `${ic('play')}${u.busy ? '...' : wg ? 'Подготовить' : 'Запуск'}`, BP, dt + dis)) + cfm + rHtml);
  }
  const hist = u.hist.length ? dv(RW, u.hist.slice(0, 5).map((h) => bt('select', `${esc(h.tool)}·${h.ok ? 'OK' : '!'}`, 'mono', at('data-tool', h.tool))).join('')) : '';
  const opts = ts.map((t) => opt(t.id, t.label, t.id === tgt)).join('') || opt('v2:main', 'V.2', true);
  return `<section class="panel" data-df-studio-mcp="v1" role="region" aria-label="DF Studio MCP Cockpit">${dv('panel-head', dv('panel-title df-inline-ico', `${ic('terminal', 14)}DF Studio MCP Cockpit`) + dv(RW, p(u.total, 'pill-info mono') + sr('dfmcp-target', 'Проект') + `<select class="select" id="dfmcp-target">${opts}</select>` + bt('load', ic('refresh'), '', ` aria-label="Обновить"${dis}`) + bt('reset', 'Сброс', '', dis)))}${dv('panel-body df-stack-sm', `<div class="${RW}" role="group" aria-label="Категории">${cats}</div>${dv('df-row-gap', `${sr('dfmcp-search', 'Поиск')}<input class="input df-flex-input" id="dfmcp-search"${at('value', u.q)} placeholder="Поиск"/>${bt('apply-search', ic('search'), '', ' aria-label="Найти"')}`)}${dv('split-2', `<div class="df-stack-sm dfmcp-list" role="group" aria-label="df-studio">${rows}</div>${det}`)}${hist}`)}</section>`;
}

export async function handleDfStudioMcpAction(action, el, { state, transport, render, addToast } = {}) {
  ensureDfStudioMcpInputBinding(state);
  const ui = (state.dfMcp = state.dfMcp || {}), pb = (ui.paramsByTool = ui.paramsByTool || {}), u = st(state);
  if (typeof document !== 'undefined') {
    const q = document.getElementById('dfmcp-search'), t = document.getElementById('dfmcp-target');
    if (q) ui.query = q.value;
    if (t?.value) ui.targetId = t.value;
  }
  const pick = () => { const n = flt(u.tools, ui.category || 'all', ui.query || ''); if (n.length && !n.some((t) => t.name === ui.selectedTool)) ui.selectedTool = n[0].name; };
  const call = async (pl) => { const r = await transport.callTool('app_df_studio_mcp_action', pl); return r?.structuredContent || r || {}; };
  if (action === 'dfmcp-load') {
    if (ui.busy) return true;
    ui.busy = true; render?.();
    try { const sc = await call({ action: 'list_catalog' }); if (Array.isArray(sc.tools)) ui.tools = sc.tools; if (Array.isArray(sc.categories)) ui.categories = sc.categories; addToast?.(`MCP:${sc.totalCount ?? u.tools.length}`); }
    finally { ui.busy = false; render?.(); }
    return true;
  }
  const set = (fn) => { fn(); render?.(); return true; };
  if (action === 'dfmcp-cat') return set(() => { ui.category = String(el?.dataset?.cat || 'all'); ui.confirmTool = ''; pick(); });
  if (action === 'dfmcp-select') return set(() => { const n = String(el?.dataset?.tool || ''); if (u.tools.some((t) => t.name === n)) { ui.selectedTool = n; ui.confirmTool = ''; } });
  if (action === 'dfmcp-apply-search') return set(pick);
  if (action === 'dfmcp-reset') return set(() => { Object.assign(ui, { category: 'all', query: '', confirmTool: '', selectedTool: 'project_brief' }); });
  if (action === 'dfmcp-cancel-confirm') return set(() => { ui.confirmTool = ''; });
  if (action !== 'dfmcp-run' && action !== 'dfmcp-confirm-run') return false;
  const name = String(el?.dataset?.tool || ui.selectedTool || ''), tool = u.tools.find((t) => t.name === name);
  if (!tool) return true;
  if (typeof document !== 'undefined') {
    const fv = {};
    for (const f of tool.fields || []) { const i = document.getElementById(`dfm-${name}-${f.key}`); if (i) fv[f.key] = f.type === 'boolean' ? !!i.checked : i.value; }
    if (Object.keys(fv).length) pb[name] = fv;
  }
  if (tool.safety === 'write-gated' && action === 'dfmcp-run') { ui.confirmTool = name; render?.(); return true; }
  if (ui.busy) return true;
  ui.busy = true; ui.confirmTool = ''; render?.();
  try {
    const tid = ui.targetId || state.selectedEngTarget || 'v2:main';
    const sc = await call({ action: 'invoke_tool', tool: name, targetId: tid, params: pb[name] || {}, ...(tool.safety === 'write-gated' ? { confirmAction: true } : {}) });
    ui.lastInvocation = sc;
    ui.history = [{ tool: name, targetId: tid, ok: !!sc.ok, durationMs: +sc.durationMs || 0 }, ...u.hist].slice(0, 5);
    addToast?.(sc.ok ? `${name}: PASS` : (sc.guidance || sc.error || `${name}: ERR`), sc.ok ? 'ok' : sc.recoverable ? 'warn' : 'err');
  } catch (err) {
    ui.lastInvocation = { ok: false, tool: name, error: err?.message || String(err) };
    addToast?.(`${name}: ${err?.message || err}`, 'err');
  } finally { ui.busy = false; render?.(); }
  return true;
}
