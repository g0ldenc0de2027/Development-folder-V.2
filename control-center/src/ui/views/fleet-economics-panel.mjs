import { barSvg, dotSvg as svgDot, esc, fmtCompact, fmtNum, fmtUsd } from '../components.mjs';
import { dfIcon } from '../df-icons.mjs';
import {
  PROVIDER_COLORS,
  getProviderColor,
  getThresholds,
  renderQuotaThresholdChartSvg,
  renderTokenShareDonutSvg,
} from './fleet-limit-alerts.mjs';

export { PROVIDER_COLORS };

const PERIODS = [
  { key: 'lastHour', label: '1ч' },
  { key: 'today', label: 'День' },
  { key: 'week', label: '7д' },
  { key: 'month', label: 'Мес' },
  { key: 'allTime', label: 'Всё' },
];

const FLEET_TABS = [
  { key: 'overview', label: 'Обзор' },
  { key: 'tokens', label: 'Токены ИИ' },
  { key: 'limits', label: 'Лимиты' },
  { key: 'waves', label: 'Волны' },
  { key: 'accounts', label: 'Аккаунты' },
];

const PROVIDER_OPTIONS = [
  { id: 'antigravity', name: 'Antigravity' },
  { id: 'codex', name: 'Codex' },
  { id: 'zcode', name: 'ZCode / GLM' },
  { id: 'deepseek-harness', name: 'DeepSeek' },
  { id: 'xiaomi-mimo', name: 'MiMo' },
  { id: 'workbuddy', name: 'WorkBuddy' },
  { id: 'kimi', name: 'Kimi' },
  { id: 'qoder', name: 'Qoder / MiniMax' },
  { id: 'custom', name: 'Другой ИИ...' },
];

const pColor = getProviderColor;
const barWidthPct = (v, m, scale) => {
  const n = Number(v || 0);
  const mx = Number(m || 0);
  if (n <= 0 || mx <= 0) return 0;
  return scale === 'log'
    ? Math.max(2, (Math.log10(n + 1) / Math.log10(mx + 1)) * 100)
    : Math.max(1.5, (n / mx) * 100);
};
const isNum = (v) => v !== null && v !== undefined && Number.isFinite(Number(v));
const limitTone = (pct) => (!isNum(pct) ? '' : Number(pct) >= 50 ? 'ok' : Number(pct) >= 20 ? 'warn' : 'danger');
const limitClass = (pct) => (limitTone(pct) ? `fill-${limitTone(pct)}` : '');
const limitPillClass = (pct) => (limitTone(pct) ? `pill-${limitTone(pct)}` : '');
const shortReset = (iso) => {
  if (!iso || typeof iso !== 'string') return '';
  const ts = Date.parse(iso);
  return Number.isFinite(ts) ? `${new Date(ts).toISOString().replace('T', ' ').slice(5, 16)}Z` : iso.slice(0, 16);
};

export function renderPoolDonutSvg(pct, ariaLabel = 'Остаток пула лимитов') {
  const has = isNum(pct);
  const clamped = has ? Math.max(0, Math.min(100, Number(pct))) : 100;
  const r = 19;
  const circ = 2 * Math.PI * r;
  const dash = ((clamped / 100) * circ).toFixed(1);
  const tone = limitTone(pct);
  const stroke = has ? (tone === 'ok' ? 'var(--ok)' : tone === 'warn' ? 'var(--warn)' : 'var(--danger)') : 'var(--accent)';
  const txt = has ? `${Math.round(clamped)}%` : 'API';
  return `<svg width="46" height="46" viewBox="0 0 46 46" role="img" aria-label="${esc(`${ariaLabel}: ${txt}`)}"><circle cx="23" cy="23" r="${r}" fill="none" stroke="var(--border-1)" stroke-width="5"/><circle cx="23" cy="23" r="${r}" fill="none" stroke="${stroke}" stroke-width="5" stroke-linecap="round" stroke-dasharray="${dash} ${circ.toFixed(1)}" transform="rotate(-90 23 23)"/><text x="23" y="27" text-anchor="middle" fill="var(--fg-1)" font-size="11" font-weight="700">${esc(txt)}</text></svg>`;
}

function renderBarSeriesSvg(series = [], { labelEvery = 2, minBarW = 6, aria = '', emptyMsg = '', fallbackFill = 'var(--accent)', showCache = false } = {}) {
  const list = Array.isArray(series) ? series : [];
  if (!list.length) return `<div class="section-sub">${esc(emptyMsg)}</div>`;
  const maxVal = Math.max(1, ...list.map((d) => Number(d?.totalTokens || 0)));
  const W = 640; const H = 172; const padL = 54; const padR = 12; const padT = 12; const padB = 28;
  const iW = W - padL - padR; const iH = H - padT - padB;
  const step = iW / list.length;
  const bW = Math.max(minBarW, step * 0.68);
  const ticks = [0, 0.5, 1].map((t) => {
    const y = padT + iH * (1 - t);
    return `<line x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}" stroke="var(--border-1)" stroke-dasharray="3 3"/><text x="${padL - 6}" y="${(y + 4).toFixed(1)}" text-anchor="end" fill="var(--fg-2)" font-size="12">${esc(fmtCompact(maxVal * t))}</text>`;
  }).join('');
  const bars = list.map((d, i) => {
    const total = Number(d?.totalTokens || 0);
    const h = total > 0 ? Math.max(3, (total / maxVal) * iH) : 0;
    const x = padL + i * step + (step - bW) / 2;
    const y = padT + iH - h;
    const topProvs = Object.entries(d?.byProvider || {}).sort((a, b) => Number(b[1] || 0) - Number(a[1] || 0));
    const fill = total > 0 ? (topProvs.length ? pColor(topProvs[0][0]) : fallbackFill) : 'var(--border-1)';
    const pvTxt = topProvs.slice(0, 3).map(([k, v]) => `${k}: ${fmtCompact(v)}`).join(', ');
    const tip = `${d?.label || d?.date || i}: ${fmtNum(total)} ток.${showCache ? ` · кэш ${Number(d?.cacheHitPercent || 0)}%` : ''}${pvTxt ? ` (${pvTxt})` : ''}`;
    const lbl = (i % labelEvery === 0 || i === list.length - 1) ? `<text x="${(x + bW / 2).toFixed(1)}" y="${H - 7}" text-anchor="middle" fill="var(--fg-2)" font-size="12">${esc(d?.label || '')}</text>` : '';
    return `<g><title>${esc(tip)}</title><rect x="${(padL + i * step).toFixed(1)}" y="${padT}" width="${step.toFixed(1)}" height="${iH}" fill="transparent"/><rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${bW.toFixed(1)}" height="${h.toFixed(1)}" rx="2" fill="${fill}"/>${lbl}</g>`;
  }).join('');
  return `<svg viewBox="0 0 ${W} ${H}" class="u-svg-fluid" role="img" aria-label="${esc(aria)}">${ticks}${bars}</svg>`;
}

export function renderHourlyChartSvg(hourlySeries = []) {
  const list = Array.isArray(hourlySeries) ? hourlySeries : [];
  return renderBarSeriesSvg(list, {
    labelEvery: list.length > 16 ? 3 : 2,
    minBarW: 6,
    aria: 'Почасовая динамика токенов за 24 часа',
    emptyMsg: 'Почасовой ряд пока пуст — обновите метрики.',
    fallbackFill: 'var(--accent)',
  });
}

const renderMiniDailySvg = (dailySeries = []) => renderBarSeriesSvg(dailySeries, {
  labelEvery: 2,
  minBarW: 8,
  aria: 'Суточная динамика токенов за 14 дней',
  emptyMsg: 'Суточный ряд за 14 дней пока пуст.',
  fallbackFill: 'var(--ok)',
  showCache: true,
});

function buildProvRows(poolByProv, curPeriod) {
  return Object.values(poolByProv || {})
    .map((p) => {
      const bd = p?.breakdownByPeriod?.[curPeriod] || {
        uncached: Number(p?.uncached || 0),
        cached: Number(p?.cached || 0),
        output: Number(p?.output || 0),
        cacheHitPercent: Number(p?.cacheHitPercent || 0),
      };
      return { ...p, periodTokens: Number(p?.tokens?.[curPeriod] || 0), bd };
    })
    .sort((a, b) => (b.periodTokens - a.periodTokens) || String(a.providerId).localeCompare(String(b.providerId)));
}

function svgStack(segs, viewBoxW = 100) {
  let x = 0;
  const rects = segs.filter((s) => s.w > 0).map((s) => {
    const w = Math.max(0, Number(s.w) || 0);
    const r = `<rect x="${x.toFixed(2)}" width="${w.toFixed(2)}" height="8" fill="${esc(s.col)}">${s.tip ? `<title>${esc(s.tip)}</title>` : ''}</rect>`;
    x += w;
    return r;
  }).join('');
  return `<svg class="fc-stack" viewBox="0 0 ${viewBoxW} 8" preserveAspectRatio="none">${rects}</svg>`;
}

function renderProviderBars(provRows, periodTotal, scaleMode, barMode, limit = 0) {
  const rows = limit > 0 ? provRows.slice(0, limit) : provRows;
  if (!rows.length) return '<div class="section-sub">Пока нет данных по токенам за выбранный период.</div>';
  const maxT = Math.max(1, ...rows.map((p) => p.periodTokens));
  const comp = barMode === 'composition';
  const legend = comp ? `<div class="section-sub u-row u-gap-2"><span>${svgDot('#2563eb')} Uncached</span><span>${svgDot('#10b981')} Cached</span><span>${svgDot('#f59e0b')} Output</span></div>` : '';
  return legend + rows.map((p) => {
    const wPct = barWidthPct(p.periodTokens, maxT, scaleMode);
    const share = periodTotal > 0 ? ((p.periodTokens / periodTotal) * 100).toFixed(1) : '0.0';
    const col = pColor(p.providerId);
    const { uncached = 0, cacheWrite = 0, cached = 0, output = 0, cacheHitPercent = 0 } = p.bd || {};
    const effUncached = uncached + cacheWrite;
    const rawParts = effUncached + cached + output;
    const parts = rawParts > 0 ? rawParts : p.periodTokens;
    const uVal = rawParts > 0 ? effUncached : p.periodTokens;
    const barMarkup = comp && parts > 0
      ? `<svg class="df-bar-svg" viewBox="0 0 100 8" preserveAspectRatio="none" aria-hidden="true"><rect class="progress-fill" width="${wPct.toFixed(2)}" height="8" rx="4" fill="transparent"/><g><rect x="0" width="${((uVal / parts) * wPct).toFixed(2)}" height="8" fill="#2563eb"/><rect x="${((uVal / parts) * wPct).toFixed(2)}" width="${((cached / parts) * wPct).toFixed(2)}" height="8" fill="#10b981"/><rect x="${(((uVal + cached) / parts) * wPct).toFixed(2)}" width="${((output / parts) * wPct).toFixed(2)}" height="8" fill="#f59e0b"/></g></svg>`
      : barSvg(wPct.toFixed(2), 'progress-fill', col);
    const tip = `${p.displayName || p.providerId}: ${fmtNum(p.periodTokens)} ток. (uncached ${fmtCompact(uVal)}, cached ${fmtCompact(cached)}, output ${fmtCompact(output)}, кэш ${cacheHitPercent}%)`;
    return `<div class="fc-bar-row"><div class="fc-bar-name">${svgDot(col)}<strong>${esc(p.displayName || p.providerId)}</strong>${p.enabledAccountCount > 1 ? `<span class="pill mono">×${esc(p.enabledAccountCount)}</span>` : ''}</div><div class="progress-track fc-bar-track" role="progressbar" aria-label="${esc(tip)}" aria-valuenow="${Math.round(wPct)}" aria-valuemin="0" aria-valuemax="100" title="${esc(tip)}">${comp && parts > 0 ? `<span class="fc-stack">${barMarkup}</span>` : barMarkup}</div><div class="fc-bar-val mono">${esc(fmtCompact(p.periodTokens))} <span class="section-sub">(${esc(share)}%)</span></div></div>`;
  }).join('');
}

function renderSegBtns(items, activeKey, action, dataAttr, groupLabel = 'Переключатель') {
  return `<div class="fc-seg" role="group" aria-label="${esc(groupLabel)}">${items.map((it) => `<button type="button" aria-pressed="${activeKey === it.key ? 'true' : 'false'}" class="fc-seg-btn${activeKey === it.key ? ' is-active' : ''}" data-action="${esc(action)}" data-${esc(dataAttr)}="${esc(it.key)}">${esc(it.label)}</button>`).join('')}</div>`;
}

function renderContextXrayBar(xr) {
  if (!xr || !xr.totalTokens) return '';
  const cats = xr.categories || {};
  const total = Math.max(1, Number(xr.totalTokens || 0));
  const segs = [
    { w: (Math.max(0, Number(cats.base || 0)) / total) * 100, col: '#6366f1', tip: `Base: ${fmtCompact(cats.base || 0)}` },
    { w: (Math.max(0, Number(cats.chat || 0)) / total) * 100, col: '#2563eb', tip: `Chat: ${fmtCompact(cats.chat || 0)}` },
    { w: (Math.max(0, Number(cats.tools || 0)) / total) * 100, col: '#10b981', tip: `Tools: ${fmtCompact(cats.tools || 0)}` },
    { w: (Math.max(0, Number(cats.media || 0)) / total) * 100, col: '#f59e0b', tip: `Media: ${fmtCompact(cats.media || 0)}` },
  ];
  const fill = isNum(xr.fillPercent) ? Number(xr.fillPercent) : null;
  const pillCls = fill !== null ? (fill >= 85 ? 'pill-danger' : fill >= 65 ? 'pill-warn' : 'pill-ok') : 'pill-info';
  const aria = `Context X-Ray: ${fill !== null ? `${fill}%` : fmtCompact(xr.totalTokens)} (Base ${fmtCompact(cats.base || 0)}, Chat ${fmtCompact(cats.chat || 0)}, Tools ${fmtCompact(cats.tools || 0)}, Media ${fmtCompact(cats.media || 0)})`;
  return `<div class="sub-box" data-context-xray="live"><div class="fc-tb"><strong>Context X-Ray (${esc(xr.source || 'live')})</strong><span class="pill ${pillCls} mono">${fill !== null ? `${esc(fill)}%` : esc(fmtCompact(xr.totalTokens))}${xr.contextLimit ? ` / ${esc(fmtCompact(xr.contextLimit))}` : ''}</span></div><div class="progress-track fc-bar-track" role="progressbar" aria-label="${esc(aria)}" aria-valuenow="${Math.round(fill ?? 0)}" aria-valuemin="0" aria-valuemax="100">${svgStack(segs)}</div><div class="fc-ticker"><span>Base: <b>${esc(fmtCompact(cats.base || 0))}</b></span><span>Chat: <b>${esc(fmtCompact(cats.chat || 0))}</b></span><span>Tools: <b>${esc(fmtCompact(cats.tools || 0))}</b> (${esc(xr.toolSteps || 0)} шагов)</span><span>Media: <b>${esc(fmtCompact(cats.media || 0))}</b></span></div></div>`;
}

function renderFleetContextXrayStrip(fleet) {
  const list = Array.isArray(fleet?.adapters) ? fleet.adapters : [];
  if (!list.length) return '';
  const pills = list.map((a) => {
    const avail = String(a?.availability || 'needs-export');
    const cls = avail === 'ok' ? 'pill-ok' : (avail === 'api-only' ? 'pill-info' : '');
    const metric = avail === 'ok' && isNum(a?.fillPercent) ? `${a.fillPercent}%` : avail;
    return `<span class="pill ${cls} mono" title="${esc(a?.note || avail)}" data-xray-tool="${esc(a?.tool || '')}">${esc(a?.tool || '')}: ${esc(metric)}</span>`;
  }).join(' ');
  const sum = fleet?.summary || {};
  return `<div class="sub-box" data-fleet-context-xray="v2" role="region" aria-label="Статус Context X-Ray по флоту"><div class="fc-tb"><strong>Fleet Context X-Ray v2 (${esc(sum.totalTools ?? list.length)} ИИ)</strong><span class="section-sub mono">live: ${esc(sum.liveOk ?? 0)} · needs-export: ${esc(sum.needsExport ?? 0)} · api-only: ${esc(sum.apiOnly ?? 0)}</span></div><div class="u-row-wrap u-gap-2">${pills}</div></div>`;
}

function renderFinOpsGovernanceStrip(gov) {
  if (!gov || typeof gov !== 'object') return '';
  const cpo = gov.costPerOutcome || {};
  const gate = gov.budgetGate || {};
  const rec = gov.reconciliation || {};
  const pre = gov.preRunBaseline || {};

  const cpoVal = cpo.costPerAcceptedOutcomeUsd != null ? fmtUsd(cpo.costPerAcceptedOutcomeUsd) : '—';
  const gateTier = String(gate.tier || 'UNBOUNDED');
  const gateCls = (gateTier === 'BLOCK_100' || gateTier === 'INVALID_LIMIT') ? 'pill-danger' : (gateTier === 'WARN_80' ? 'pill-warn' : (gateTier === 'WARN_50' ? 'pill-info' : (gateTier === 'OK' ? 'pill-ok' : '')));
  const gateLabel = gateTier === 'BLOCK_100' ? `100% БЛОК (${gate.utilizationPct}%)`
    : (gateTier === 'INVALID_LIMIT' ? 'Некорректный лимит'
      : (gateTier === 'WARN_80' ? `80% (${gate.utilizationPct}%)`
        : (gateTier === 'WARN_50' ? `50% (${gate.utilizationPct}%)`
          : (gateTier === 'OK' ? `OK (${gate.utilizationPct}%)` : 'Без лимита'))));

  const recStatus = String(rec.status || 'NO_PROVIDER_REPORT');
  const recCls = recStatus === 'DRIFT_ALERT' ? 'pill-danger' : (recStatus === 'RECONCILED' ? 'pill-ok' : '');
  const recLabel = recStatus === 'DRIFT_ALERT' ? `DRIFT ${rec.driftPct}% (> ${rec.thresholdPct ?? 3}%)`
    : (recStatus === 'RECONCILED' ? `OK (${rec.driftPct}% <= ${rec.thresholdPct ?? 3}%)` : 'Нет отчёта провайдера');

  const preVal = pre.totalEstimatedCostUsd != null ? fmtUsd(pre.totalEstimatedCostUsd) : '—';
  return `<div class="sub-box" data-finops-governance="v1" role="region" aria-label="Сводка FinOps Governance"><div class="fc-tb"><strong>FinOps Governance</strong><span class="inline-actions u-gap-2"><span class="pill ${gateCls} mono">Бюджет: ${esc(gateLabel)}</span><span class="pill ${recCls} mono">Сверка: ${esc(recLabel)}</span></span></div><div class="fc-ticker"><span>Cost/Outcome: <b>${esc(cpoVal)}</b></span><span>Принято: <b>${esc(cpo.acceptedOutcomes ?? 0)}/${esc(cpo.totalRuns ?? 0)}</b></span><span>Pre-Run (100K/10K): <b>${esc(preVal)}</b>${pre.peakActive ? ` (×${esc(pre.peakMultiplier)})` : ''}</span></div></div>`;
}

export function renderFleetHeroCard(usage = {}, state = {}) {
  const hostCaps = state.dashboard?.hostCapabilities;
  if (state.dashboard?.hostMode === 'desktop' && hostCaps && hostCaps.hasUsageEconomics === false) {
    return `<div class="panel" id="fleet-hero-card"><div class="panel-body"><div class="fc-hero"><div class="fc-hero-l"><div><div class="panel-title">Флот и токены <span class="pill pill-info">Desktop</span></div><div class="section-sub">Сводка токенов и квот доступна в полной веб-панели DF Control Center.</div></div></div></div></div></div>`;
  }
  const pool = usage?.multiAccountPool || {};
  const poolSum = pool?.poolSummary || {};
  const waveSum = usage?.waveTelemetry?.summary || {};
  const xr = usage?.contextXray?.active || null;
  const curPeriod = PERIODS.some((p) => p.key === state.usagePeriod) ? state.usagePeriod : 'today';
  const scaleMode = state.fleetScale === 'linear' ? 'linear' : 'log';
  const periodTotal = Number(pool?.totals?.[curPeriod] ?? usage?.totals?.[curPeriod]?.totalTokens ?? 0);
  const cacheHit = Number(usage?.totals?.[curPeriod]?.cacheHitPercent ?? 0);
  const avgRem = poolSum.avgRemainingPercent;
  const provRows = buildProvRows(pool?.byProvider, curPeriod);
  const ctxSpan = xr && isNum(xr.fillPercent) ? `<span>Контекст: <b>${esc(xr.fillPercent)}%</b></span>` : '';
  return `<div class="panel" id="fleet-hero-card"><div class="panel-body"><div class="fc-hero"><div class="fc-hero-l">${renderPoolDonutSvg(avgRem)}<div><div class="panel-title">Флот и токены <span class="pill pill-info mono">${esc(poolSum.enabledAccounts ?? 0)} акк. · ${esc(provRows.length)} ИИ</span></div><div class="fc-ticker"><span>Токенов: <b>${esc(fmtCompact(periodTotal))}</b></span><span>Задача: <b>${esc(fmtCompact(waveSum.avgPerTask || 0))}</b></span><span>Кэш-хит: <b>${esc(cacheHit)}%</b></span><span>Пул: <b>${isNum(avgRem) ? `${esc(avgRem)}%` : 'API'}</b></span>${ctxSpan}</div></div></div><div class="inline-actions u-wrap u-gap-2">${renderSegBtns(PERIODS, curPeriod, 'set-usage-period', 'period', 'Период')}${renderSegBtns([{ key: 'linear', label: 'Лин' }, { key: 'log', label: 'Лог' }], scaleMode, 'set-fleet-scale', 'scale', 'Шкала')}<button type="button" class="btn btn-sm" data-action="switch-tab" data-tab="usage-economics">↗ Пульт</button></div></div>${renderProviderBars(provRows, periodTotal, scaleMode, 'provider', 6)}</div></div>`;
}

export function renderFleetEconomicsPanel(usage = {}, state = {}) {
  const pool = usage?.multiAccountPool || {};
  const accounts = Array.isArray(pool?.accounts) ? pool.accounts : [];
  const poolSum = pool?.poolSummary || {};
  const waveData = usage?.waveTelemetry || {};
  const waves = Array.isArray(waveData?.waves) ? waveData.waves : [];
  const waveSum = waveData?.summary || {};
  const bgDesktop = Array.isArray(waveData?.backgroundDesktopSessions) ? waveData.backgroundDesktopSessions : [];

  const curPeriod = PERIODS.some((p) => p.key === state.usagePeriod) ? state.usagePeriod : 'today';
  const curTab = FLEET_TABS.some((t) => t.key === state.fleetTab) ? state.fleetTab : 'overview';
  const scaleMode = state.fleetScale === 'linear' ? 'linear' : 'log';
  const barMode = state.fleetBarMode === 'composition' ? 'composition' : 'provider';
  const chartMode = state.usageChartMode === 'daily' ? 'daily' : 'hourly';
  const showAll = curTab === 'overview';
  const periodLabel = PERIODS.find((p) => p.key === curPeriod)?.label || curPeriod;
  const periodTotal = Number(pool?.totals?.[curPeriod] ?? usage?.totals?.[curPeriod]?.totalTokens ?? 0);
  const periodCacheHit = Number(usage?.totals?.[curPeriod]?.cacheHitPercent ?? 0);
  const periodSaved = Number(usage?.totals?.[curPeriod]?.cacheSavingsUsd ?? 0);
  const avgRem = poolSum.avgRemainingPercent;
  const provRows = buildProvRows(pool?.byProvider, curPeriod);

  const outputTotal = provRows.reduce((s, p) => s + Number(p.bd?.output || 0), 0);
  const outShare = periodTotal > 0 ? ((outputTotal / periodTotal) * 100).toFixed(1) : '0.0';

  const quotaRowsHtml = provRows.map((p) => {
    const h = isNum(p.hourlyRemainingPercent) ? Number(p.hourlyRemainingPercent) : null;
    const w = isNum(p.weeklyRemainingPercent) ? Number(p.weeklyRemainingPercent) : null;
    const vals = [h, w, isNum(p.avgRemainingPercent) ? Number(p.avgRemainingPercent) : null].filter((x) => x !== null);
    const pct = vals.length ? Math.min(...vals) : null;
    const hasQ = pct !== null;
    const rst = shortReset(p.resetIso);
    const accTxt = p.accountName ? ` <span class="section-sub">(${esc(p.accountName)})</span>` : '';
    const subPill = p.subscriptionExpiresAt ? ` <span class="pill ${p.subscriptionStatus === 'expired' || p.subscriptionStatus === 'crit' ? 'pill-danger' : (p.subscriptionStatus === 'warn' ? 'pill-warn' : '')}">${p.subscriptionStatus === 'expired' ? `ист. ${esc(p.subscriptionExpiresAt)}` : `до ${esc(p.subscriptionExpiresAt)}`}</span>` : '';
    const dualPills = (h !== null || w !== null)
      ? `${h !== null ? `<span class="pill ${limitPillClass(h)}">5ч ${esc(h)}%</span> ` : ''}${w !== null ? `<span class="pill ${limitPillClass(w)}">7д ${esc(w)}%</span>` : ''}`
      : `<span class="pill ${limitPillClass(pct)}">${hasQ ? `${esc(pct)}%` : 'API'}</span>`;
    return `<div class="fc-bar-row"><div class="fc-bar-name">${svgDot(pColor(p.providerId))}<strong>${esc(p.displayName || p.providerId)}</strong>${accTxt}${p.enabledAccountCount > 1 ? `<span class="pill mono">×${esc(p.enabledAccountCount)}</span>` : ''}</div><div class="progress-track fc-bar-track">${barSvg(hasQ ? pct.toFixed(1) : 0, `progress-fill ${limitClass(pct)}`)}</div><div class="fc-bar-val mono">${dualPills}${subPill}${rst ? ` <span class="section-sub">${esc(rst)}</span>` : ''}</div></div>`;
  }).join('');

  const maxWave = Math.max(1, ...waves.map((w) => Number(w.waveTokens || 0)));
  const waveBarsHtml = waves.slice(0, 8).map((w) => {
    const segs = Object.entries(w.byProvider || {}).filter(([, v]) => Number(v) > 0).sort((a, b) => Number(b[1]) - Number(a[1]))
      .map(([pid, v]) => ({ w: (Number(v) / maxWave) * 100, col: pColor(pid), tip: `${pid}: ${fmtCompact(v)}` }));
    return `<div class="fc-wbar"><span class="fc-wbar-id mono">${esc(w.id)}</span><div class="fc-wbar-tr">${svgStack(segs)}</div><span class="fc-wbar-v mono">${esc(fmtCompact(w.waveTokens || 0))} <span class="section-sub">(${esc(fmtCompact(w.avgTokensPerTask || 0))}/з)</span></span></div>`;
  }).join('');

  const waveRowsHtml = waves.length
    ? waves.slice(0, 12).map((w) => {
      const pv = Object.entries(w.byProvider || {}).sort((a, b) => Number(b[1]) - Number(a[1])).slice(0, 3).map(([k, v]) => `${k}: ${fmtCompact(v)}`).join(' · ');
      return `<tr><td class="mono fc-nw"><b>${esc(w.id)}</b></td><td>${esc(w.label || w.id)}</td><td class="mono r">${esc(w.itemsCount || 1)}</td><td class="mono r">${esc(fmtCompact(w.waveTokens || 0))}</td><td class="mono r">${esc(fmtCompact(w.avgTokensPerTask || 0))}</td><td class="mono r">${esc(w.runs || 0)}</td><td class="section-sub fc-nw">${esc(pv || '—')}</td></tr>`;
    }).join('')
    : '<tr><td colspan="7" class="section-sub">Атрибуция волн появится после запусков ARBITER или CLI-сессий с тегом волны.</td></tr>';

  const bgNoteHtml = bgDesktop.length ? `<div class="sub-box fc-note"><b>Фоновые desktop-монолиты (&gt;100M):</b> ${bgDesktop.map((s) => `<span class="mono">${esc(s.providerId)} (${esc(fmtCompact(s.tokens))})</span>`).join(' · ')} — учтены в графиках, исключены из «На задачу».</div>` : '';

  const accountRowsHtml = accounts.map((a) => {
    const t = a.tokens || {};
    const limText = (isNum(a.hourlyLimitPct) || isNum(a.weeklyLimitPct))
      ? `${isNum(a.hourlyLimitPct) ? `5ч:${a.hourlyLimitPct}%` : ''}${isNum(a.hourlyLimitPct) && isNum(a.weeklyLimitPct) ? ' · ' : ''}${isNum(a.weeklyLimitPct) ? `7д:${a.weeklyLimitPct}%` : ''}`
      : (isNum(a.limitPct) ? `${a.limitPct}%` : '—');
    const subTxt = a.subscriptionExpiresAt
      ? `<span class="pill ${a.subscriptionStatus === 'expired' || a.subscriptionStatus === 'crit' ? 'pill-danger' : (a.subscriptionStatus === 'warn' ? 'pill-warn' : 'pill-ok')}">${a.subscriptionStatus === 'expired' ? `Ист. ${esc(a.subscriptionExpiresAt)}` : `${esc(a.subscriptionExpiresAt)}${a.daysUntilExpiry != null ? ` (${esc(a.daysUntilExpiry)}д)` : ''}`}</span>`
      : '<span class="section-sub">—</span>';
    const live = Boolean(a.primary);
    return `<tr><td class="fc-nw">${live ? '<span class="pill pill-info">live</span>' : `<button type="button" class="btn btn-sm ${a.enabled ? 'btn-primary' : ''}" aria-pressed="${a.enabled ? 'true' : 'false'}" aria-label="${esc(`${a.enabled ? 'Отключить' : 'Включить'} ${a.label || a.id}`)}" data-action="toggle-fleet-account" data-account-id="${esc(a.id)}" data-enabled="${a.enabled ? 'false' : 'true'}">${a.enabled ? 'Вкл' : 'Выкл'}</button>`}</td><td class="fc-nw">${svgDot(pColor(a.providerId), 'df-dot-svg df-dot-end')}<b>${esc(a.providerName || a.providerId)}</b></td><td>${esc(a.accountName || a.label || a.id)}</td><td class="section-sub fc-nw">${esc(a.plan || 'Pro')}</td><td class="mono r">${esc(fmtCompact(t.lastHour || 0))}</td><td class="mono r">${esc(fmtCompact(t.today || 0))}</td><td class="mono r">${esc(fmtCompact(t.month || 0))}</td><td class="mono r"><span class="pill ${limitPillClass(a.limitPct)}">${esc(limText)}</span></td><td class="mono fc-nw">${subTxt}</td><td class="section-sub">${esc(a.limitNote || '—')}</td><td class="r">${live ? '<span class="section-sub">auto</span>' : `<button type="button" class="btn btn-sm" data-action="delete-fleet-account" data-account-id="${esc(a.id)}">Удалить</button>`}</td></tr>`;
  }).join('');

  const addFormHtml = state.fleetAddOpen ? `<div class="sub-box" id="fleet-add-account-form"><div class="section-sub"><b>Добавить аккаунт в общий пул</b></div><div class="field-row u-row-end"><div class="field"><label for="fa-provider">Провайдер</label><select class="input" id="fa-provider">${PROVIDER_OPTIONS.map((o) => `<option value="${esc(o.id)}">${esc(o.name)}</option>`).join('')}</select></div><div class="field"><label for="fa-custom-name">Свой ИИ</label><input class="input" id="fa-custom-name" type="text" placeholder="OpenRouter"/></div><div class="field"><label for="fa-label">Имя аккаунта</label><input class="input" id="fa-label" type="text" placeholder="work@example.com"/></div><div class="field"><label for="fa-plan">План</label><input class="input u-w-xs" id="fa-plan" type="text" value="Pro"/></div><div class="field"><label for="fa-hourly-limit">5ч %</label><input class="input u-w-xs" id="fa-hourly-limit" type="number" min="0" max="100" step="0.1" placeholder="100"/></div><div class="field"><label for="fa-weekly-limit">7д %</label><input class="input u-w-xs" id="fa-weekly-limit" type="number" min="0" max="100" step="0.1" placeholder="100"/></div><div class="field"><label for="fa-limit">Общий %</label><input class="input u-w-xs" id="fa-limit" type="number" min="0" max="100" step="0.1" value="100"/></div><div class="field"><label for="fa-sub-expires">Подписка до</label><input class="input" id="fa-sub-expires" type="date"/></div><div class="field"><label for="fa-last-hour">1ч</label><input class="input u-w-sm" id="fa-last-hour" type="number" min="0" step="1000" value="0"/></div><div class="field"><label for="fa-today">День</label><input class="input u-w-sm" id="fa-today" type="number" min="0" step="1000" value="0"/></div><div class="field"><label for="fa-month">Мес</label><input class="input u-w-sm" id="fa-month" type="number" min="0" step="1000" value="0"/></div><button type="button" class="btn btn-sm btn-primary" data-action="save-fleet-account">Сохранить</button><button type="button" class="btn btn-sm" data-action="toggle-fleet-add-account">Отмена</button></div></div>` : '';

  const tokensBlock = (showAll || curTab === 'tokens') ? `<div class="split-2"><div class="sub-box"><div class="fc-tb"><strong>Шкала токенов по ИИ (${scaleMode === 'log' ? 'лог' : 'лин.'})</strong><span class="section-sub">${barMode === 'composition' ? 'Uncached / Cached / Output' : 'По всем аккаунтам'}</span></div>${renderProviderBars(provRows, periodTotal, scaleMode, barMode)}</div><div class="sub-box"><div class="fc-tb"><strong>Динамика: ${chartMode === 'hourly' ? '24ч' : '14д'}</strong>${renderSegBtns([{ key: 'hourly', label: '24ч' }, { key: 'daily', label: '14д' }], chartMode, 'set-usage-chart-mode', 'mode', 'График динамики')}</div>${chartMode === 'hourly' ? renderHourlyChartSvg(usage?.hourlySeries || []) : renderMiniDailySvg(usage?.dailySeries || [])}</div></div>` : '';
  const thresholds = getThresholds(state.dashboard, state);
  const limitsBlock = (showAll || curTab === 'limits') ? `<div class="sub-box"><div class="fc-tb"><strong>Панель лимитов (пороги: ${esc(thresholds.warnPct)}% / ${esc(thresholds.critPct)}%)</strong><span class="section-sub">Мин: ${isNum(poolSum.lowestRemainingPercent) ? `${esc(poolSum.lowestRemainingPercent)}%` : '—'}</span></div>${renderQuotaThresholdChartSvg(usage, thresholds)}${quotaRowsHtml || '<div class="section-sub">Нет квот.</div>'}</div>` : '';
  const donutBlock = (showAll || curTab === 'tokens') ? `<div class="sub-box"><div class="fc-tb"><strong>Доли токенов по всем ИИ (${esc(periodLabel)})</strong><span class="mono section-sub">${esc(fmtCompact(periodTotal))}</span></div>${renderTokenShareDonutSvg(usage, curPeriod)}</div>` : '';
  const wavesBlock = (showAll || curTab === 'waves') ? `<div class="sub-box u-scroll-x" tabindex="0" role="region" aria-label="Таблица затрат по волнам"><div class="fc-tb"><strong>Волны и задачи</strong><span class="section-sub mono">${esc(fmtCompact(waveSum.totalTokens || 0))}</span></div>${waveBarsHtml}<table class="fc-tbl"><thead><tr><th scope="col">Волна</th><th scope="col">Контур</th><th scope="col" class="r">Зад.</th><th scope="col" class="r">Ток.</th><th scope="col" class="r">/зад.</th><th scope="col" class="r">Зап.</th><th scope="col">ИИ</th></tr></thead><tbody>${waveRowsHtml}</tbody></table>${bgNoteHtml}</div>` : '';
  const midRow = (limitsBlock && wavesBlock) ? `<div class="split-2">${limitsBlock}${wavesBlock}</div>` : (limitsBlock || wavesBlock);
  const accBlock = (showAll || curTab === 'accounts') ? `<div class="sub-box u-scroll-x" tabindex="0" role="region" aria-label="Таблица мультиаккаунтного пула"><div class="fc-tb"><strong>Мультиаккаунтный пул (${esc(accounts.length)})</strong><button type="button" class="btn btn-sm btn-primary" data-action="toggle-fleet-add-account">+ Аккаунт</button></div>${addFormHtml}<table class="fc-tbl"><thead><tr><th scope="col">Статус</th><th scope="col">ИИ</th><th scope="col">Аккаунт</th><th scope="col">План</th><th scope="col" class="r">1ч</th><th scope="col" class="r">День</th><th scope="col" class="r">Мес</th><th scope="col" class="r">Лимиты</th><th scope="col">Подписка</th><th scope="col">Сброс</th><th scope="col" class="r">Действ.</th></tr></thead><tbody>${accountRowsHtml || '<tr><td colspan="11" class="section-sub">Нет аккаунтов.</td></tr>'}</tbody></table></div>` : '';
  const kpis = `<div class="kpi-grid">${[
    ['Всего (пул)', fmtCompact(periodTotal), periodLabel],
    ['На задачу', fmtCompact(waveSum.avgPerTask || 0), `Волна: ${fmtCompact(waveSum.avgPerWave || 0)} (${waveSum.taskCount || 0})`],
    ['Кэш-хит', `${periodCacheHit}%`, `Out: ${fmtCompact(outputTotal)} (${outShare}%)`],
    ['Пул лимитов', isNum(avgRem) ? `${avgRem}%` : '—', `Мин: ${isNum(poolSum.lowestRemainingPercent) ? `${poolSum.lowestRemainingPercent}%` : '—'}`],
    ['Аккаунты', `${poolSum.enabledAccounts ?? accounts.filter((a) => a.enabled).length}/${poolSum.totalAccounts ?? accounts.length}`, `ИИ: ${provRows.length}`],
  ].map(([l, v, s]) => `<div class="kpi-card"><div class="kpi-label">${esc(l)}</div><div class="kpi-value mono">${esc(v)}</div><div class="kpi-sub">${esc(s)}</div></div>`).join('')}</div>`;

  const xrayHtml = (showAll || curTab === 'tokens') ? renderContextXrayBar(usage?.contextXray?.active) + renderFleetContextXrayStrip(usage?.fleetContextXray) : '';
  const finopsHtml = (showAll || curTab === 'tokens') ? renderFinOpsGovernanceStrip(usage?.finopsGovernance) : '';
  return `<div class="panel" id="fleet-economics-panel"><div class="panel-head"><div class="fc-hero u-w-full"><div class="fc-hero-l">${renderPoolDonutSvg(avgRem)}<div><div class="panel-title">${dfIcon('bar-chart')} Флот и токены</div><div class="fc-ticker"><span>(${esc(periodLabel)}): <b>${esc(fmtCompact(periodTotal))}</b></span><span>/зад: <b>${esc(fmtCompact(waveSum.avgPerTask || 0))}</b></span><span>Пул: <b>${isNum(avgRem) ? `${esc(avgRem)}%` : 'API'}</b></span><span>Кэш: <b>${esc(periodCacheHit)}%</b></span>${periodSaved > 0 ? `<span><b>${esc(fmtUsd(periodSaved))}</b></span>` : ''}</div></div></div>${renderSegBtns(FLEET_TABS, curTab, 'set-fleet-tab', 'tab', 'Разделы флота')}</div></div><div class="panel-body"><div class="fc-tb"><div class="inline-actions u-wrap u-gap-2">${renderSegBtns(PERIODS, curPeriod, 'set-usage-period', 'period', 'Период')}${renderSegBtns([{ key: 'linear', label: 'Лин.' }, { key: 'log', label: 'Лог' }], scaleMode, 'set-fleet-scale', 'scale', 'Шкала')}${renderSegBtns([{ key: 'provider', label: 'По ИИ' }, { key: 'composition', label: 'Кэш/Выход' }], barMode, 'set-fleet-bar-mode', 'mode', 'Режим шкалы')}</div><div class="inline-actions u-gap-2"><button type="button" class="btn btn-sm btn-primary" data-action="probe-fleet" ${state?.probingFleet ? 'disabled' : ''}>${state?.probingFleet ? 'Обновляю…' : 'Обновить модели и ИИ'}</button><button type="button" class="btn btn-sm" data-action="export-fleet-pool-json">${dfIcon('arrow-right')} Пул JSON</button></div></div>${kpis}${finopsHtml}${xrayHtml}${donutBlock}${tokensBlock}${midRow}${accBlock}</div></div>`;
}

export async function handleFleetEconomicsAction(action, btn, deps = {}) {
  const { state, transport, refreshDashboard, render, addToast } = deps;
  if (action === 'set-fleet-tab') { state.fleetTab = FLEET_TABS.some((t) => t.key === btn.dataset.tab) ? btn.dataset.tab : 'overview'; render?.(); return true; }
  if (action === 'set-fleet-bar-mode') { state.fleetBarMode = btn.dataset.mode === 'composition' ? 'composition' : 'provider'; render?.(); return true; }
  if (action === 'set-fleet-scale') { state.fleetScale = btn.dataset.scale === 'linear' ? 'linear' : 'log'; render?.(); return true; }
  if (action === 'set-usage-chart-mode') { state.usageChartMode = btn.dataset.mode === 'daily' ? 'daily' : 'hourly'; render?.(); return true; }
  if (action === 'toggle-fleet-add-account') { state.fleetAddOpen = !state.fleetAddOpen; render?.(); return true; }
  if (action === 'export-fleet-pool-json') {
    const pool = state.dashboard?.summaries?.['usage-economics']?.multiAccountPool || {};
    const payload = JSON.stringify({ exportedAtUtc: new Date().toISOString(), ...pool }, null, 2);
    if (typeof Blob !== 'undefined' && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function' && typeof document !== 'undefined') {
      const a = document.createElement('a');
      const url = URL.createObjectURL(new Blob([payload], { type: 'application/json' }));
      a.href = url; a.download = `fleet-pool-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 0);
      addToast?.('Снимок пула аккаунтов экспортирован в JSON');
    } else {
      addToast?.('Экспорт недоступен в этой среде', 'warn');
    }
    return true;
  }
  if (action === 'save-fleet-account') {
    const provRaw = String(document.getElementById('fa-provider')?.value || 'antigravity').trim().toLowerCase();
    const customName = String(document.getElementById('fa-custom-name')?.value || '').trim();
    const providerId = provRaw === 'custom' ? (customName.toLowerCase().replace(/[^a-z0-9_-]+/g, '-') || `custom-${Date.now()}`) : provRaw;
    const providerName = provRaw === 'custom' ? (customName || 'Custom AI') : (PROVIDER_OPTIONS.find((o) => o.id === provRaw)?.name || provRaw);
    const label = String(document.getElementById('fa-label')?.value || '').trim() || `${providerName} #2`;
    const plan = String(document.getElementById('fa-plan')?.value || 'Pro').trim() || 'Pro';
    const limitRaw = document.getElementById('fa-limit')?.value;
    const hRaw = document.getElementById('fa-hourly-limit')?.value;
    const wRaw = document.getElementById('fa-weekly-limit')?.value;
    const subExpiresRaw = String(document.getElementById('fa-sub-expires')?.value || '').trim();
    const limitPct = limitRaw !== '' && limitRaw !== undefined && Number.isFinite(Number(limitRaw)) ? Math.max(0, Math.min(100, Number(limitRaw))) : undefined;
    const hourlyLimitPct = hRaw !== '' && hRaw !== undefined && Number.isFinite(Number(hRaw)) ? Math.max(0, Math.min(100, Number(hRaw))) : null;
    const weeklyLimitPct = wRaw !== '' && wRaw !== undefined && Number.isFinite(Number(wRaw)) ? Math.max(0, Math.min(100, Number(wRaw))) : null;
    const lastHour = Math.max(0, Math.round(Number(document.getElementById('fa-last-hour')?.value || 0)));
    const today = Math.max(lastHour, Math.round(Number(document.getElementById('fa-today')?.value || 0)));
    const month = Math.max(today, Math.round(Number(document.getElementById('fa-month')?.value || 0)));
    const id = `${providerId}-${Date.now().toString(36)}`.replace(/[^a-z0-9_-]/g, '').slice(0, 64);
    await transport.callTool('app_fleet_accounts', { action: 'upsert', account: { id, providerId, providerName, label, accountName: label, plan, enabled: true, limitNote: 'добавлен вручную', tokens: { lastHour, today, week: today, month, allTime: month }, ...(limitPct !== undefined ? { limitPct } : {}), ...(hourlyLimitPct !== null ? { hourlyLimitPct } : {}), ...(weeklyLimitPct !== null ? { weeklyLimitPct } : {}), ...(subExpiresRaw ? { subscriptionExpiresAt: subExpiresRaw } : {}) } });
    state.fleetAddOpen = false;
    await refreshDashboard?.(true);
    addToast?.(`Аккаунт «${label}» добавлен в пул`);
    return true;
  }
  if (action === 'toggle-fleet-account') {
    const accountId = String(btn.dataset.accountId || '').trim();
    const enabled = btn.dataset.enabled === 'true';
    await transport.callTool('app_fleet_accounts', { action: 'toggle', accountId, enabled });
    await refreshDashboard?.(true);
    addToast?.(enabled ? 'Аккаунт включён в общий пул' : 'Аккаунт временно исключён из пула');
    return true;
  }
  if (action === 'delete-fleet-account') {
    await transport.callTool('app_fleet_accounts', { action: 'remove', accountId: String(btn.dataset.accountId || '').trim() });
    await refreshDashboard?.(true);
    addToast?.('Аккаунт удалён из общего пула');
    return true;
  }
  return false;
}
