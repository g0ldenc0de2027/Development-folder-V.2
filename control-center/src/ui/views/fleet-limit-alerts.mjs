import { esc, fmtCompact } from '../components.mjs';
import { dfIcon } from '../df-icons.mjs';

export const PROVIDER_COLORS = Object.freeze({
  codex: '#2563eb', zcode: '#d97706', 'deepseek-harness': '#10b981', 'xiaomi-mimo': '#8b5cf6',
  workbuddy: '#e11d48', 'workbuddy-ai': '#e11d48', kimi: '#0284c7', antigravity: '#6366f1', qoder: '#f97316',
});
const PAL = ['#3b82f6', '#10b981', '#f59e0b', '#06b6d4', '#f97316', '#a855f7', '#ec4899', '#64748b'];
const PL = { lastHour: '1ч', today: 'День', week: '7д', month: 'Мес', allTime: 'Всё' };
const lc = (v) => String(v || '').toLowerCase();
const clamp = (v, lo, hi, fb) => { const n = Number(v); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, Math.round(n))) : fb; };
const numOrNull = (v) => (v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v))) ? Math.max(0, Math.min(100, Math.round(Number(v) * 10) / 10)) : null;

export function getProviderColor(pid) {
  const k = lc(pid);
  if (k === 'other') return 'var(--fg-3)';
  if (Object.hasOwn(PROVIDER_COLORS, k)) return PROVIDER_COLORS[k];
  let h = 0; for (let i = 0; i < k.length; i++) h = (h * 31 + k.charCodeAt(i)) >>> 0;
  return PAL[h % PAL.length];
}

export function renderSwatchSvg(color) {
  return `<svg class="df-swatch-svg" viewBox="0 0 10 10" width="10" height="10" aria-hidden="true"><rect width="10" height="10" rx="2.5" fill="${esc(color)}"/></svg>`;
}

export function getThresholds(dashboard, state) {
  const s = dashboard?.summaries?.['usage-economics']?.limitAlertThresholds || {};
  const warnPct = clamp(state?.limitWarnPct ?? s.warnPct ?? 20, 5, 80, 20);
  const critPct = clamp(state?.limitCritPct ?? s.critPct ?? 10, 1, Math.min(50, warnPct - 1), Math.min(10, warnPct - 1));
  const subWarnDays = clamp(state?.subWarnDays ?? s.subWarnDays ?? 7, 1, 60, 7);
  const subCritDays = clamp(state?.subCritDays ?? s.subCritDays ?? 3, 0, Math.min(30, subWarnDays - 1), Math.min(3, subWarnDays - 1));
  return { warnPct, critPct, subWarnDays, subCritDays };
}

export function formatResetCountdown(iso) {
  if (!iso || typeof iso !== 'string') return '';
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return iso.slice(0, 16);
  const m = Math.round((ts - Date.now()) / 60000);
  if (m <= 0) return 'скоро';
  if (m < 60) return `${m}м`;
  const h = Math.floor(m / 60), rm = m % 60;
  if (h < 24) return rm ? `${h}ч ${rm}м` : `${h}ч`;
  const d = Math.floor(h / 24), rh = h % 24;
  return rh ? `${d}д ${rh}ч` : `${d}д`;
}

export function formatSubBadge(expiresAt, daysUntilExpiry, status) {
  if (!expiresAt) return '';
  const cls = status === 'expired' || status === 'crit' ? 'pill-danger' : (status === 'warn' ? 'pill-warn' : 'pill-ok');
  const txt = status === 'expired'
    ? `Истекла ${expiresAt}`
    : (daysUntilExpiry != null ? `до ${expiresAt} (${daysUntilExpiry}д)` : `до ${expiresAt}`);
  return `<span class="pill df-sub-badge ${cls}">${dfIcon('calendar', { size: 12 })} ${esc(txt)}</span>`;
}

export function findFleetProviderEntry(dashboard, pid) {
  const t = lc(pid), fl = dashboard?.summaries?.['fleet-models'] || {};
  return [...(fl.primary || []), ...(fl.extended || [])].find((p) => {
    const k = lc(p?.providerId || p?.id);
    return k === t || (t === 'workbuddy' && k === 'workbuddy-ai') || (t === 'workbuddy-ai' && k === 'workbuddy');
  }) || null;
}

export function getProviderModels(dashboard, pid) {
  const fe = findFleetProviderEntry(dashboard, pid);
  const seen = new Set();
  const out = [];
  for (const m of fe?.models || []) {
    const id = String(m?.id || '').trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push({ id, label: String(m?.label || id), isFree: Boolean(m?.isFree) });
  }
  const active = String(fe?.config?.model || fe?.defaultModel || '').trim();
  if (active && !seen.has(active)) {
    out.unshift({ id: active, label: `${active} (активная)`, isFree: false });
  }
  return out;
}

export function findBestBackup(accounts, pid, warnPct) {
  const t = lc(pid);
  return (Array.isArray(accounts) ? accounts : [])
    .filter((a) => lc(a?.providerId) === t && !a.enabled && (a.limitPct === undefined || a.limitPct === null || Number(a.limitPct) > warnPct))
    .sort((a, b) => Number(b.limitPct ?? 100) - Number(a.limitPct ?? 100))[0] || null;
}

export function renderQuotaBar(pct, th, aria = '') {
  const v = Math.max(0, Math.min(100, Number(pct) || 0));
  const fill = v <= th.critPct ? 'var(--danger)' : (v <= th.warnPct ? 'var(--warn)' : 'var(--ok)');
  const w = (v * 2).toFixed(1), xC = (th.critPct * 2).toFixed(1), xW = (th.warnPct * 2).toFixed(1);
  return `<svg class="df-quota-svg" viewBox="0 0 200 8" role="img" aria-label="${esc(aria || `Остаток ${v}%`)}" preserveAspectRatio="none"><rect width="200" height="8" rx="4" fill="var(--bg-3)"/><rect width="${w}" height="8" rx="4" fill="${fill}"/><line x1="${xC}" y1="0" x2="${xC}" y2="8" stroke="var(--danger)" stroke-width="2"/><line x1="${xW}" y1="0" x2="${xW}" y2="8" stroke="var(--warn)" stroke-width="2"/></svg>`;
}

export function computeLiveLimitAlerts(dashboard = {}, state = {}) {
  const usage = dashboard?.summaries?.['usage-economics'] || {};
  const { warnPct, critPct } = getThresholds(dashboard, state);
  const pool = usage.multiAccountPool || {};
  const byProv = pool.byProvider && typeof pool.byProvider === 'object' ? Object.values(pool.byProvider) : [];
  if (!byProv.length && Array.isArray(usage.limitAlerts)) return usage.limitAlerts;
  const accounts = Array.isArray(pool.accounts) ? pool.accounts : [];
  const alerts = [];
  for (const p of byProv) {
    const hourly = numOrNull(p?.hourlyRemainingPercent);
    const weekly = numOrNull(p?.weeklyRemainingPercent);
    const avg = numOrNull(p?.avgRemainingPercent);
    const vals = [hourly, weekly, avg].filter((x) => x !== null);
    if (!vals.length) continue;
    const pct = Math.min(...vals);
    if (pct > warnPct) continue;
    const backup = findBestBackup(accounts, p.providerId, warnPct);
    const cnt = accounts.filter((a) => lc(a?.providerId) === lc(p.providerId)).length;
    const bottleneckWindow = (hourly !== null && weekly !== null)
      ? (weekly < hourly ? 'weekly' : 'hourly')
      : (weekly !== null ? 'weekly' : (hourly !== null ? 'hourly' : p.bottleneckWindow || null));
    alerts.push({
      providerId: p.providerId,
      displayName: p.displayName || p.providerId,
      accountName: p.accountName || '',
      remainingPct: Math.round(pct * 10) / 10,
      hourlyRemainingPercent: hourly,
      weeklyRemainingPercent: weekly,
      bottleneckWindow,
      weeklyBottleneck: hourly !== null && weekly !== null && hourly > warnPct && weekly <= warnPct,
      hourlyResetIso: p.hourlyResetIso || '',
      weeklyResetIso: p.weeklyResetIso || '',
      resetIso: (bottleneckWindow === 'weekly' ? (p.weeklyResetIso || p.resetIso) : (p.hourlyResetIso || p.resetIso)) || '',
      level: pct <= critPct ? 'crit' : 'warn',
      hasBackupAccount: Boolean(backup),
      bestBackupLabel: backup?.accountName || backup?.label || '',
      accountCount: cnt,
    });
  }
  return alerts.sort((a, b) => a.remainingPct - b.remainingPct);
}

function evalExpiryStatus(expiresAt, subWarnDays, subCritDays) {
  if (!expiresAt || typeof expiresAt !== 'string') return null;
  const clean = expiresAt.trim();
  const ts = /^\d{4}-\d{2}-\d{2}$/.test(clean) ? Date.parse(`${clean}T23:59:59Z`) : Date.parse(clean);
  if (!Number.isFinite(ts)) return null;
  const diffMs = ts - Date.now();
  const days = diffMs <= 0 ? Math.floor(diffMs / 86_400_000) : Math.ceil(diffMs / 86_400_000);
  if (diffMs <= 0) return { days, status: 'expired' };
  if (days <= subCritDays) return { days, status: 'crit' };
  if (days <= subWarnDays) return { days, status: 'warn' };
  return { days, status: 'ok' };
}

export function computeSubscriptionAlerts(dashboard = {}, state = {}) {
  const usage = dashboard?.summaries?.['usage-economics'] || {};
  const { subWarnDays, subCritDays } = getThresholds(dashboard, state);
  const pool = usage.multiAccountPool || {};
  const accounts = Array.isArray(pool.accounts) ? pool.accounts : [];
  const byProv = pool.byProvider && typeof pool.byProvider === 'object' ? Object.values(pool.byProvider) : [];
  if (!accounts.length && !byProv.length && Array.isArray(usage.subscriptionAlerts)) return usage.subscriptionAlerts;
  const seen = new Set();
  const out = [];
  const push = (row, accountId) => {
    const exp = row?.subscriptionExpiresAt;
    if (!exp) return;
    const ev = evalExpiryStatus(exp, subWarnDays, subCritDays);
    if (!ev || !['expired', 'crit', 'warn'].includes(ev.status)) return;
    const pid = String(row.providerId || '');
    const key = `${lc(pid)}::${lc(accountId)}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({
      providerId: pid,
      accountId,
      displayName: row.providerName || row.displayName || pid,
      accountName: row.accountName || row.label || '',
      subscriptionExpiresAt: exp,
      daysUntilExpiry: ev.days,
      level: ev.status === 'warn' ? 'warn' : 'crit',
      expired: ev.status === 'expired',
    });
  };
  for (const a of accounts) {
    if (a?.enabled === false) continue;
    push(a, a.id || `${a.providerId}-acc`);
  }
  if (!out.length) {
    for (const p of byProv) push(p, `${p.providerId}-primary`);
  }
  return out.sort((x, y) => Number(x.daysUntilExpiry ?? 999) - Number(y.daysUntilExpiry ?? 999));
}

export function renderGlobalLimitAlertRibbon(dashboard = {}, state = {}) {
  const alerts = computeLiveLimitAlerts(dashboard, state);
  const subAlerts = computeSubscriptionAlerts(dashboard, state);
  if (!alerts.length && !subAlerts.length) return '';
  const hasCrit = alerts.some((a) => a.level === 'crit') || subAlerts.some((s) => s.level === 'crit');
  const { warnPct, critPct, subWarnDays } = getThresholds(dashboard, state);
  const qChips = alerts.map((a) => {
    const rst = formatResetCountdown(a.resetIso);
    const acc = a.accountName ? ` <span class="section-sub">(${esc(a.accountName)})</span>` : '';
    const winTxt = a.bottleneckWindow === 'weekly'
      ? `7д: ${esc(a.remainingPct)}%${a.hourlyRemainingPercent !== null ? ` (5ч: ${esc(a.hourlyRemainingPercent)}%)` : ''}`
      : (a.bottleneckWindow === 'hourly' ? `5ч: ${esc(a.remainingPct)}%${a.weeklyRemainingPercent !== null ? ` (7д: ${esc(a.weeklyRemainingPercent)}%)` : ''}` : `${esc(a.remainingPct)}%`);
    const bk = a.hasBackupAccount ? `<button type="button" class="btn btn-sm btn-primary" data-action="quick-switch-account" data-provider-id="${esc(a.providerId)}">${dfIcon('repeat', { size: 12 })} Аккаунт</button>` : '';
    const fe = findFleetProviderEntry(dashboard, a.providerId);
    const pz = fe?.config?.enabled !== false ? `<button type="button" class="btn btn-sm" data-action="quick-toggle-provider" data-provider-id="${esc(fe?.providerId || fe?.id || a.providerId)}" data-enabled="false" title="Поставить ИИ на паузу" aria-label="Поставить ${esc(a.displayName)} на паузу">${dfIcon('pause', { size: 12 })}</button>` : '';
    return `<span class="df-limit-chip is-${a.level}"><span class="df-dot ${a.level === 'crit' ? 'is-danger' : 'is-warn'}" aria-hidden="true"></span><strong>${esc(a.displayName)}</strong>${acc}<span class="mono">${winTxt}</span>${rst ? `<span class="section-sub">${esc(rst)}</span>` : ''}${bk}${pz}<button type="button" class="btn btn-sm" data-action="open-quota-modal" data-provider-id="${esc(a.providerId)}">Лимиты</button></span>`;
  }).join('');
  const sChips = subAlerts.map((s) => {
    const acc = s.accountName ? ` (${esc(s.accountName)})` : '';
    const lbl = s.expired ? `истекла ${esc(s.subscriptionExpiresAt)}` : `подписка ${esc(s.daysUntilExpiry)}д`;
    return `<span class="df-limit-chip is-${s.level}">${dfIcon('calendar', { size: 12 })}<strong>${esc(s.displayName)}</strong>${acc ? `<span class="section-sub">${acc}</span>` : ''}<span class="mono">${lbl}</span><button type="button" class="btn btn-sm" data-action="open-quota-modal" data-provider-id="${esc(s.providerId)}">Подписка</button></span>`;
  }).join('');
  const head = alerts.length && subAlerts.length
    ? 'Лимиты и подписки ИИ:'
    : (subAlerts.length ? 'Окончание подписки ИИ:' : (hasCrit ? 'Минимальный лимит ИИ:' : 'Низкий лимит ИИ:'));
  return `<div class="df-limit-ribbon ${hasCrit ? 'is-crit' : 'is-warn'}" role="alert" data-limit-ribbon="active"><div class="df-limit-ribbon-items"><strong class="df-inline-ico">${dfIcon(hasCrit ? 'alert-circle' : 'alert-triangle')} ${head}</strong>${qChips}${sChips}<span class="section-sub">(${esc(warnPct)}% / ${esc(critPct)}% · ${esc(subWarnDays)}д)</span></div><button type="button" class="btn btn-sm" data-action="open-fleet-limits">Все ИИ ${dfIcon('arrow-right', { size: 12 })}</button></div>`;
}

export function renderTokenShareDonutSvg(usage = {}, period = 'today') {
  const byProv = usage?.multiAccountPool?.byProvider;
  const sorted = (byProv && typeof byProv === 'object' ? Object.values(byProv) : [])
    .map((p) => ({ providerId: p.providerId, name: p.displayName || p.providerId, tokens: Number(p?.tokens?.[period] || 0), color: getProviderColor(p.providerId) }))
    .sort((a, b) => b.tokens - a.tokens);
  let rows = sorted;
  if (sorted.length > 7) {
    const tail = sorted.slice(7).reduce((s, r) => s + r.tokens, 0);
    rows = tail > 0 ? [...sorted.slice(0, 7), { providerId: 'other', name: `Остальные (${sorted.length - 7})`, tokens: tail, color: 'var(--fg-3)' }] : sorted.slice(0, 7);
  }
  const total = rows.reduce((s, r) => s + r.tokens, 0), R = 54, C = 2 * Math.PI * R;
  let off = 0;
  const arcs = total > 0 ? rows.filter((r) => r.tokens > 0).map((r) => {
    const len = (r.tokens / total) * C, pct = ((r.tokens / total) * 100).toFixed(1);
    const s = `<circle cx="74" cy="74" r="${R}" fill="none" stroke="${r.color}" stroke-width="18" stroke-dasharray="${len.toFixed(2)} ${(C - len).toFixed(2)}" stroke-dashoffset="${(-off).toFixed(2)}" transform="rotate(-90 74 74)"><title>${esc(r.name)}: ${esc(fmtCompact(r.tokens))} (${pct}%)</title></circle>`;
    off += len; return s;
  }).join('') : '';
  const legend = rows.length ? rows.map((r) => {
    const pct = total > 0 ? ((r.tokens / total) * 100).toFixed(1) : '0.0';
    const inner = `${renderSwatchSvg(r.color)}<span class="df-donut-name">${esc(r.name)}</span><span class="mono section-sub">${pct}%</span><span class="mono"><b>${esc(fmtCompact(r.tokens))}</b></span>`;
    return r.providerId === 'other' ? `<div class="df-donut-row">${inner}</div>` : `<button type="button" class="df-donut-row df-donut-btn" data-action="open-quota-modal" data-provider-id="${esc(r.providerId)}">${inner}</button>`;
  }).join('') : '<div class="section-sub">Данных пока нет.</div>';
  return `<div class="df-donut-wrap"><svg viewBox="0 0 148 148" width="132" height="132" role="img" aria-label="Распределение токенов по ИИ"><circle cx="74" cy="74" r="${R}" fill="none" stroke="var(--border-1)" stroke-width="18"/>${arcs}<text x="74" y="70" text-anchor="middle" fill="var(--fg-1)" font-size="16" font-weight="700">${esc(fmtCompact(total))}</text><text x="74" y="88" text-anchor="middle" fill="var(--fg-2)" font-size="11">${esc(PL[period] || period)}</text></svg><div class="df-donut-legend">${legend}</div></div>`;
}

export function renderQuotaThresholdChartSvg(usage = {}, thresholds = { warnPct: 20, critPct: 10 }) {
  const byProv = usage?.multiAccountPool?.byProvider;
  const list = byProv && typeof byProv === 'object' ? Object.values(byProv) : [];
  if (!list.length) return '<div class="section-sub">Квоты появятся после опроса флота.</div>';
  const warn = Math.max(5, Math.min(80, Number(thresholds?.warnPct ?? 20)));
  const crit = Math.max(1, Math.min(50, Number(thresholds?.critPct ?? 10)));
  const W = 540, rowH = 28, pL = 136, pR = 68, pT = 24, pB = 22, H = pT + list.length * rowH + pB, iW = W - pL - pR;
  const grid = [0, 25, 50, 75, 100].map((t) => {
    const x = (pL + (t / 100) * iW).toFixed(1);
    return `<line x1="${x}" y1="${pT}" x2="${x}" y2="${H - pB}" stroke="var(--border-1)" stroke-dasharray="2 4"/><text x="${x}" y="${H - 6}" text-anchor="middle" fill="var(--fg-3)" font-size="10">${t}%</text>`;
  }).join('');
  const bars = list.map((p, i) => {
    const h = numOrNull(p?.hourlyRemainingPercent), w = numOrNull(p?.weeklyRemainingPercent), avg = numOrNull(p?.avgRemainingPercent);
    const vals = [h, w, avg].filter((x) => x !== null);
    const hasQ = vals.length > 0;
    const pct = hasQ ? Math.min(...vals) : 100;
    const y = pT + i * rowH + 6, fill = !hasQ ? 'var(--accent)' : (pct <= crit ? 'var(--danger)' : (pct <= warn ? 'var(--warn)' : 'var(--ok)'));
    const winTag = (h !== null && w !== null) ? (w < h ? '7д ' : '5ч ') : (w !== null ? '7д ' : (h !== null ? '5ч ' : ''));
    const txt = hasQ ? `${winTag}${Math.round(pct * 10) / 10}%` : 'API';
    const rst = formatResetCountdown(p.resetIso);
    const tipParts = [`${p.displayName || p.providerId}${p.accountName ? ` (${p.accountName})` : ''}: ${txt}`];
    if (h !== null) tipParts.push(`5ч: ${h}%`);
    if (w !== null) tipParts.push(`7д: ${w}%`);
    if (rst) tipParts.push(rst);
    return `<g><text x="${pL - 8}" y="${y + 12}" text-anchor="end" fill="var(--fg-1)" font-size="11" font-weight="600">${esc(String(p.displayName || p.providerId).slice(0, 18))}</text><rect x="${pL}" y="${y}" width="${iW}" height="14" rx="4" fill="var(--bg-3)"/><rect x="${pL}" y="${y}" width="${((pct / 100) * iW).toFixed(1)}" height="14" rx="4" fill="${fill}"><title>${esc(tipParts.join(' · '))}</title></rect><text x="${W - pR + 8}" y="${y + 12}" fill="${fill}" font-size="11" font-weight="700">${esc(txt)}</text></g>`;
  }).join('');
  const xCn = pL + (crit / 100) * iW, xWn = pL + (warn / 100) * iW;
  const xC = xCn.toFixed(1), xW = xWn.toFixed(1);
  const tight = Math.abs(xWn - xCn) < 62;
  const cLbl = tight ? `<text x="${(xCn - 4).toFixed(1)}" y="13" text-anchor="end" fill="var(--danger)" font-size="10" font-weight="700">${esc(crit)}% крит</text>` : `<text x="${xC}" y="13" text-anchor="middle" fill="var(--danger)" font-size="10" font-weight="700">${esc(crit)}% крит</text>`;
  const wLbl = tight ? `<text x="${(xWn + 4).toFixed(1)}" y="13" text-anchor="start" fill="var(--warn)" font-size="10" font-weight="700">${esc(warn)}% мин</text>` : `<text x="${xW}" y="13" text-anchor="middle" fill="var(--warn)" font-size="10" font-weight="700">${esc(warn)}% мин</text>`;
  return `<svg class="df-svg-fluid" viewBox="0 0 ${W} ${H}" role="img" aria-label="Остаток лимитов ИИ">${grid}${bars}<line x1="${xC}" y1="${pT - 6}" x2="${xC}" y2="${H - pB + 2}" stroke="var(--danger)" stroke-width="1.5" stroke-dasharray="3 3"/>${cLbl}<line x1="${xW}" y1="${pT - 6}" x2="${xW}" y2="${H - pB + 2}" stroke="var(--warn)" stroke-width="1.5" stroke-dasharray="3 3"/>${wLbl}</svg>`;
}

export function renderQuotaActionModal(dashboard = {}, state = {}) {
  const pid = String(state?.quotaModalProviderId || '').trim();
  if (!pid) return '';
  const usage = dashboard?.summaries?.['usage-economics'] || {};
  const accounts = (usage?.multiAccountPool?.accounts || []).filter((a) => lc(a?.providerId) === lc(pid));
  const prov = usage?.multiAccountPool?.byProvider?.[pid] || { displayName: pid, avgRemainingPercent: null };
  const fe = findFleetProviderEntry(dashboard, pid);
  const model = fe?.config?.model || fe?.defaultModel || '', enabled = fe?.config?.enabled !== false;
  const models = getProviderModels(dashboard, pid);
  const working = (usage.activeWorkerProviders || []).some((w) => lc(w?.providerId) === lc(pid));
  const th = getThresholds(dashboard, state);
  const hourly = numOrNull(prov.hourlyRemainingPercent), weekly = numOrNull(prov.weeklyRemainingPercent), avg = numOrNull(prov.avgRemainingPercent);
  const vals = [hourly, weekly, avg].filter((x) => x !== null);
  const rem = vals.length ? Math.min(...vals) : null;
  const weeklyBottleneck = hourly !== null && weekly !== null && hourly > th.warnPct && weekly <= th.warnPct;
  const low = rem !== null && rem <= th.warnPct;
  const rst = formatResetCountdown(prov.resetIso), hRst = formatResetCountdown(prov.hourlyResetIso), wRst = formatResetCountdown(prov.weeklyResetIso);
  const backup = findBestBackup(accounts, pid, th.warnPct);
  const statusPill = !enabled ? 'Пауза' : (working ? 'Работает' : 'Вкл');
  const accName = prov.accountName || '';
  const subBadge = formatSubBadge(prov.subscriptionExpiresAt, prov.daysUntilExpiry, prov.subscriptionStatus);
  const probing = Boolean(state?.probingFleet);
  const dualHtml = (hourly !== null || weekly !== null)
    ? `<div class="df-dual-quota">${hourly !== null ? `<div class="df-dual-quota-row"><span class="mono">5ч</span>${renderQuotaBar(hourly, th, `Часовой лимит ${hourly}%`)}<span class="mono"><b>${esc(hourly)}%</b>${hRst ? ` · ${esc(hRst)}` : ''}</span></div>` : ''}${weekly !== null ? `<div class="df-dual-quota-row"><span class="mono">7д</span>${renderQuotaBar(weekly, th, `Недельный лимит ${weekly}%`)}<span class="mono"><b>${esc(weekly)}%</b>${wRst ? ` · ${esc(wRst)}` : ''}</span></div>` : ''}</div>`
    : (rem !== null ? renderQuotaBar(rem, th) : '');
  const modelOpts = models.length
    ? models.map((m) => `<option value="${esc(m.id)}" ${m.id === model ? 'selected' : ''}>${esc(m.label || m.id)}${m.isFree ? ' · Free' : ''}</option>`).join('')
    : `<option value="${esc(model)}">${esc(model || 'По умолчанию')}</option>`;
  return `<div class="backdrop center" data-action="close-modal"><div class="modal df-modal-lg" role="dialog" aria-modal="true" aria-labelledby="modal-title-quota" tabindex="-1"><div class="modal-head"><div class="df-row-gap df-wrap"><strong id="modal-title-quota">Лимиты и модель: ${esc(prov.displayName || pid)}</strong>${accName ? `<span class="pill df-inline-ico">${dfIcon('user', { size: 12 })} ${esc(accName)}</span>` : ''}<span class="pill ${!enabled ? '' : (working ? 'pill-ok' : 'pill-info')}">${working ? '<span class="df-dot is-ok" aria-hidden="true"></span> ' : ''}${statusPill}</span>${subBadge}</div><div class="df-row-gap"><button type="button" class="btn btn-sm" data-action="probe-fleet" ${probing ? 'disabled' : ''}>${dfIcon('refresh', { size: 12, className: probing ? 'df-spin' : '' })} ${probing ? 'Обновляю…' : 'Обновить'}</button><button type="button" class="btn btn-sm" data-action="close-modal" aria-label="Закрыть">${dfIcon('close')}</button></div></div><div class="modal-body df-stack-sm"><div class="sub-box df-stack-sm"><div class="df-between df-wrap"><div><div class="section-sub">Эффективный остаток: <b>${rem !== null ? `${esc(rem)}%` : 'API'}</b>${rem !== null ? ` · исп. ${esc(Math.round((100 - rem) * 10) / 10)}%` : ''}${rst ? ` · ${esc(rst)}` : ''}</div></div><div class="df-row-gap">${backup ? `<button type="button" class="btn btn-sm btn-primary" data-action="quick-switch-account" data-provider-id="${esc(pid)}">${dfIcon('repeat', { size: 12 })} ${esc(backup.accountName || backup.label || 'Резерв')}</button>` : ''}${fe ? `<button type="button" class="btn btn-sm ${enabled ? 'btn-warn' : 'btn-ok'}" data-action="quick-toggle-provider" data-provider-id="${esc(fe.providerId || fe.id || pid)}" data-enabled="${enabled ? 'false' : 'true'}">${dfIcon(enabled ? 'pause' : 'play', { size: 12 })} ${enabled ? 'Пауза' : 'Вкл'}</button>` : ''}</div></div>${dualHtml}${weeklyBottleneck ? `<div class="df-bottleneck-tag">${dfIcon('alert-triangle', { size: 12 })} Часовой лимит в норме (${esc(hourly)}%), но недельный на минимуме (${esc(weekly)}%)!</div>` : ''}${low ? `<div class="section-sub df-inline-ico">${dfIcon('info', { size: 12 })} ${backup ? 'Рекомендуется включить резервный аккаунт.' : 'Пора увеличить лимит, доплатить или поставить ИИ на паузу.'}</div>` : ''}</div><div class="sub-box df-stack-sm"><div class="section-sub"><b>Ручной выбор модели</b></div><div class="df-row-gap df-wrap"><select class="select df-flex-input" id="qm-model-select" aria-label="Модель из каталога">${modelOpts}</select><input class="input mono df-flex-input" id="qm-custom-model" type="text" placeholder="Или введите ID новой модели вручную" aria-label="Свой ID модели"/><button type="button" class="btn btn-sm btn-primary" data-action="apply-provider-model" data-provider-id="${esc(fe?.providerId || fe?.id || pid)}">Применить модель</button></div></div><div class="sub-box df-stack-sm"><div class="section-sub"><b>Профиль аккаунта, подписка и ручная корректировка квот</b></div><div class="df-grid-4"><div class="field"><label for="qm-account-name">Имя аккаунта</label><input class="input" id="qm-account-name" type="text" value="${esc(accName)}" placeholder="work@example.com"/></div><div class="field"><label for="qm-sub-expires">Подписка до</label><input class="input mono" id="qm-sub-expires" type="date" value="${esc(prov.subscriptionExpiresAt ? String(prov.subscriptionExpiresAt).slice(0, 10) : '')}"/></div><div class="field"><label for="qm-hourly-pct">Час 5ч (%)</label><input class="input mono" id="qm-hourly-pct" type="number" min="0" max="100" step="0.1" value="${hourly !== null ? esc(hourly) : ''}" placeholder="авто"/></div><div class="field"><label for="qm-weekly-pct">Нед 7д (%)</label><input class="input mono" id="qm-weekly-pct" type="number" min="0" max="100" step="0.1" value="${weekly !== null ? esc(weekly) : ''}" placeholder="авто"/></div></div><div class="df-between"><span class="section-sub">Пустые поля квот используют автоданные провайдера.</span><button type="button" class="btn btn-sm btn-primary" data-action="save-provider-meta" data-provider-id="${esc(pid)}">Сохранить профиль</button></div></div><div class="df-grid-4"><div class="field"><label for="la-warn-pct">Лимит мин. (%)</label><input class="input mono" id="la-warn-pct" type="number" min="5" max="80" value="${esc(th.warnPct)}"/></div><div class="field"><label for="la-crit-pct">Лимит крит. (%)</label><input class="input mono" id="la-crit-pct" type="number" min="1" max="50" value="${esc(th.critPct)}"/></div><div class="field"><label for="la-sub-warn-days">Подп. мин. (дн)</label><input class="input mono" id="la-sub-warn-days" type="number" min="1" max="60" value="${esc(th.subWarnDays)}"/></div><div class="field"><label for="la-sub-crit-days">Подп. крит. (дн)</label><input class="input mono" id="la-sub-crit-days" type="number" min="0" max="30" value="${esc(th.subCritDays)}"/></div></div><div class="df-between"><span class="section-sub">Пороги глобальных алертов в шапке.</span><button type="button" class="btn btn-sm" data-action="save-limit-thresholds">Сохранить пороги</button></div><div class="section-sub"><b>Аккаунты (${accounts.length}):</b></div>${accounts.length ? accounts.map((a) => `<div class="sub-box df-between df-wrap"><div><strong>${esc(a.accountName || a.label || a.id)}</strong> <span class="pill ${a.enabled ? 'pill-ok' : ''}">${a.enabled ? 'Вкл' : 'Выкл'}</span> ${formatSubBadge(a.subscriptionExpiresAt, a.daysUntilExpiry, a.subscriptionStatus)}<div class="section-sub mono">${esc(a.plan || 'Pro')} · ${a.hourlyLimitPct != null ? `5ч: ${esc(a.hourlyLimitPct)}% ` : ''}${a.weeklyLimitPct != null ? `7д: ${esc(a.weeklyLimitPct)}% ` : ''}${a.hourlyLimitPct == null && a.weeklyLimitPct == null ? (a.limitPct != null ? `${esc(a.limitPct)}%` : 'API') : ''}</div></div>${a.primary ? '<span class="pill pill-info">live</span>' : `<button type="button" class="btn btn-sm ${a.enabled ? 'btn-warn' : 'btn-primary'}" data-action="toggle-fleet-account" data-account-id="${esc(a.id)}" data-enabled="${a.enabled ? 'false' : 'true'}">${a.enabled ? 'Отключить' : 'Включить'}</button>`}</div>`).join('') : '<div class="section-sub">Добавьте резервные аккаунты в разделе FinOps.</div>'}</div><div class="modal-foot"><button type="button" class="btn btn-sm" data-action="open-fleet-limits">Все ИИ</button><button type="button" class="btn btn-sm btn-primary" data-action="close-modal">Готово</button></div></div></div>`;
}

export async function handleFleetLimitAlertsAction(action, btn, deps = {}) {
  const { state, transport, refreshDashboard, render, addToast, setActiveTab } = deps;
  if (action === 'open-quota-modal') { state.quotaModalProviderId = String(btn.dataset.providerId || '').trim(); render?.(); return true; }
  if (action === 'open-fleet-limits') {
    state.quotaModalProviderId = '';
    if (state.viewMode === 'minimal') state.minimalTab = 'fleet';
    else { state.operatorMode = false; state.createProjectMode = false; state.specStudioMode = false; setActiveTab?.('usage-economics'); }
    render?.(); return true;
  }
  if (action === 'apply-provider-model') {
    const agentId = String(btn.dataset.providerId || state.quotaModalProviderId || '').trim();
    const customSlug = String(document.getElementById('qm-custom-model')?.value || '').trim();
    const selected = String(document.getElementById('qm-model-select')?.value || '').trim();
    const model = customSlug || selected;
    if (!agentId || !model) { addToast?.('Выберите или введите ID модели', 'err'); return true; }
    const payload = customSlug ? { agentId, model, addCustomModel: customSlug } : { agentId, model };
    await transport.callTool('app_update_agent_config', payload);
    await refreshDashboard?.(true);
    addToast?.(`${agentId}: модель → ${model}`);
    return true;
  }
  if (action === 'save-provider-meta') {
    const providerId = String(btn.dataset.providerId || state.quotaModalProviderId || '').trim().toLowerCase();
    if (!providerId) return true;
    const accountName = String(document.getElementById('qm-account-name')?.value || '').trim();
    const subRaw = String(document.getElementById('qm-sub-expires')?.value || '').trim();
    const hRaw = document.getElementById('qm-hourly-pct')?.value;
    const wRaw = document.getElementById('qm-weekly-pct')?.value;
    const providerMeta = {
      accountName,
      subscriptionExpiresAt: subRaw || null,
      hourlyLimitPct: hRaw !== '' && hRaw !== undefined && Number.isFinite(Number(hRaw)) ? Math.max(0, Math.min(100, Number(hRaw))) : null,
      weeklyLimitPct: wRaw !== '' && wRaw !== undefined && Number.isFinite(Number(wRaw)) ? Math.max(0, Math.min(100, Number(wRaw))) : null,
    };
    await transport.callTool('app_fleet_accounts', { action: 'set_provider_meta', providerId, providerMeta });
    await refreshDashboard?.(true);
    addToast?.(`Профиль ${providerId} сохранён`);
    return true;
  }
  if (action === 'save-limit-thresholds') {
    const warnPct = clamp(document.getElementById('la-warn-pct')?.value ?? state.limitWarnPct ?? 20, 5, 80, 20);
    const critPct = clamp(document.getElementById('la-crit-pct')?.value ?? state.limitCritPct ?? 10, 1, Math.min(50, warnPct - 1), Math.min(10, warnPct - 1));
    const subWarnDays = clamp(document.getElementById('la-sub-warn-days')?.value ?? state.subWarnDays ?? 7, 1, 60, 7);
    const subCritDays = clamp(document.getElementById('la-sub-crit-days')?.value ?? state.subCritDays ?? 3, 0, Math.min(30, subWarnDays - 1), Math.min(3, subWarnDays - 1));
    await transport.callTool('app_fleet_accounts', { action: 'set_thresholds', warnPct, critPct, subWarnDays, subCritDays });
    state.limitWarnPct = warnPct; state.limitCritPct = critPct; state.subWarnDays = subWarnDays; state.subCritDays = subCritDays;
    await refreshDashboard?.(true); addToast?.(`Пороги: мин ${warnPct}% / крит ${critPct}% · подп. ${subWarnDays}/${subCritDays}д`); return true;
  }
  if (action === 'quick-switch-account') {
    const { warnPct } = getThresholds(state.dashboard, state);
    const bk = findBestBackup(state.dashboard?.summaries?.['usage-economics']?.multiAccountPool?.accounts, btn.dataset.providerId, warnPct);
    if (!bk) { addToast?.('Свободный резервный аккаунт не найден', 'err'); return true; }
    await transport.callTool('app_fleet_accounts', { action: 'toggle', accountId: bk.id, enabled: true });
    await refreshDashboard?.(true); addToast?.(`Включён резервный: ${bk.accountName || bk.label || bk.id}`); return true;
  }
  if (action === 'quick-toggle-provider') {
    const agentId = String(btn.dataset.providerId || '').trim(), enabled = btn.dataset.enabled === 'true';
    if (!agentId) return true;
    await transport.callTool('app_update_agent_config', { agentId, enabled });
    await refreshDashboard?.(true); addToast?.(`${agentId}: ${enabled ? 'включён' : 'пауза'}`); return true;
  }
  return false;
}
