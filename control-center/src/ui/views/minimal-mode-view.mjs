import { esc, fmtCompact } from '../components.mjs';
import { dfIcon } from '../df-icons.mjs';
import { renderAiDialogPanel } from './ai-dialog-view.mjs';
import { renderCreateProjectView } from './create-project-view.mjs';
import { renderSpecStudioView } from './spec-studio-view.mjs';
export { renderCreateProjectView, renderSpecStudioView };
import { renderHourlyChartSvg } from './fleet-economics-panel.mjs';
import { renderAuditAnalyticsMinimalCard } from './audit-analytics-view.mjs';
import {
  computeLiveLimitAlerts, computeSubscriptionAlerts, findBestBackup, findFleetProviderEntry,
  formatResetCountdown, formatSubBadge, getProviderColor, getProviderModels, getThresholds,
  renderQuotaBar, renderQuotaThresholdChartSvg, renderSwatchSvg, renderTokenShareDonutSvg,
} from './fleet-limit-alerts.mjs';
import { getView } from './registry.mjs';

export const MINIMAL_TABS = Object.freeze([
  { id: 'fleet', icon: 'bot', label: 'Работа ИИ и Лимиты' },
  { id: 'chat', icon: 'message', label: 'Чат с ИИ' },
  { id: 'today', icon: 'sun', label: 'Сегодня' },
  { id: 'todo', icon: 'clipboard-check', label: 'Планировщик' },
  { id: 'projects', icon: 'bar-chart', label: 'Проекты и сроки' },
  { id: 'create-project', icon: 'plus', label: 'Создать проект' },
  { id: 'spec-studio', icon: 'file-code', label: 'Spec Studio (ТЗ)' },
  { id: 'improvements', icon: 'sparkles', label: 'Журнал улучшений' },
  { id: 'review', icon: 'check-circle', label: 'Проверка и приёмка' },
]);
const PI = [['lastHour', '1ч'], ['today', 'День'], ['week', '7д'], ['month', 'Мес'], ['allTime', 'Всё']];
const PRU = { lastHour: '1 час', today: 'сегодня', week: '7 дней', month: 'месяц', allTime: 'всё время' };
const lc = (v) => String(v || '').toLowerCase();
const numOrNull = (v) => (v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v))) ? Math.max(0, Math.min(100, Math.round(Number(v) * 10) / 10)) : null;

function flattenAllPrs(prs = {}) {
  const seen = new Set();
  const top = (prs.pullRequests || []).map((p) => ({ ...p, _repo: p.repoLabel || p.repo || '' }));
  const nested = (prs.repos || []).flatMap((r) => (r.prs || []).map((p) => ({ ...p, _repo: p.repoLabel || r.repoLabel || r.repo || '' })));
  return [...top, ...nested].filter((p) => {
    const id = String(p?.number || p?.id || ''); if (!id) return false;
    const key = p._repo ? `${p._repo}#${id}` : id;
    if (seen.has(key)) return false; seen.add(key); return true;
  });
}

const isFullDesktop = (d) => d?.hostMode === 'desktop' && d?.hostCapabilities?.fullControlCenter === true;
const isRestrictedDesktop = (d) => d?.hostMode === 'desktop' && !isFullDesktop(d);

export function renderModeHeaderControls(dashboard = {}, state = {}) {
  const isMin = state.viewMode === 'minimal';
  const kbOk = dashboard?.summaries?.['knowledge-base']?.sharedKb?.vaultStatus === 'connected';
  const modeSwitch = `<div class="df-mode-switch" role="group" aria-label="Режим интерфейса"><button type="button" class="df-mode-opt ${isMin ? 'is-active' : ''}" aria-pressed="${isMin}" data-action="set-view-mode" data-mode="minimal">Минимальный</button><button type="button" class="df-mode-opt ${!isMin ? 'is-active' : ''}" aria-pressed="${!isMin}" data-action="set-view-mode" data-mode="advanced">Расширенный</button></div>`;
  if (isRestrictedDesktop(dashboard)) {
    const hasWs = Boolean(dashboard?.hostCapabilities?.hasWorkspacePicker);
    const isLive = hasWs || Boolean(dashboard?.hostCapabilities?.hasLocalKb);
    const proj = dashboard?.summaries?.['workspace-picker']?.activeProject?.name || 'Проект';
    const wsBtn = hasWs ? `<button type="button" class="btn btn-sm" data-action="open-workspace-modal">${dfIcon('folder')} ${esc(proj)}</button>` : '';
    return `<span class="pill pill-info">${dfIcon('shield-check', { size: 12 })} ${isLive ? 'Desktop · Live' : 'Desktop Read-Only'}</span>${wsBtn}<button type="button" class="btn btn-sm ${kbOk ? 'btn-ok' : 'btn-warn'}" data-action="set-view-mode" data-mode="advanced" data-target-tab="knowledge-base">${dfIcon('database')} ${kbOk ? 'БЗ: ON' : 'БЗ: OFF'}</button>${modeSwitch}`;
  }
  const deskFullBadge = isFullDesktop(dashboard) ? `<span class="pill pill-ok">${dfIcon('shield-check', { size: 12 })} Desktop · Full</span>` : '';
  const proj = dashboard?.summaries?.['workspace-picker']?.activeProject?.name || 'Проект';
  const qAlerts = computeLiveLimitAlerts(dashboard, state), subAlerts = computeSubscriptionAlerts(dashboard, state);
  const totalAlerts = qAlerts.length + subAlerts.length;
  const hasCrit = qAlerts.some((a) => a.level === 'crit') || subAlerts.some((s) => s.level === 'crit');
  const probing = Boolean(state?.probingFleet);
  const limLbl = totalAlerts ? (subAlerts.length ? `Лимиты / Подп.: ${totalAlerts}` : `Лимиты: ${totalAlerts}`) : 'Лимиты OK';
  const twBtn = (isFullDesktop(dashboard) && dashboard?.hostCapabilities?.hasTokenWatch === true)
    ? `<button type="button" class="btn btn-sm" data-action="open-token-watch" title="Открыть виджет Token Watch (0 LLM токенов)">${dfIcon('clock', { size: 12 })} Token Watch</button>`
    : '';
  return `${deskFullBadge}${twBtn}<button type="button" class="btn btn-sm" data-action="probe-fleet" ${probing ? 'disabled' : ''} title="Обновить модели, аккаунты и лимиты ИИ">${dfIcon('refresh', { size: 12, className: probing ? 'df-spin' : '' })} ${probing ? 'Обновляю…' : 'Обновить ИИ'}</button><button type="button" class="btn btn-sm" data-action="open-workspace-modal">${dfIcon('folder')} ${esc(proj)}</button><button type="button" class="btn btn-sm btn-primary" data-action="open-create-project" title="Создать новый проект, привязать GitHub-репозиторий и Design Studio">${dfIcon('plus')} Создать проект</button><button type="button" class="btn btn-sm" data-action="open-spec-studio" title="Spec Studio: бриф, 6 усилений (ВКЛ/ВЫКЛ), SPEC.md, Baseline/CR">${dfIcon('file-code')} Spec Studio</button><button type="button" class="btn btn-sm ${kbOk ? 'btn-ok' : 'btn-warn'}" data-action="shared-kb-open-gate">${dfIcon('database')} ${kbOk ? 'БЗ: ON' : 'БЗ: OFF'}</button><button type="button" class="btn btn-sm ${totalAlerts ? (hasCrit ? 'btn-danger' : 'btn-warn') : 'btn-ok'}" data-action="open-fleet-limits">${dfIcon(totalAlerts ? 'alert-triangle' : 'check')} ${limLbl}</button><button type="button" class="btn btn-sm" data-action="open-ds-quick" title="DF Design Studio: тема, плотность, акценты, RTL">${dfIcon('sliders')} Студия</button>${modeSwitch}`;
}

function renderMinimalFleetTab(d, state) {
  const u = d?.summaries?.['usage-economics'] || {}, fl = d?.summaries?.['fleet-models'] || {}, pool = u.multiAccountPool || {};
  const byProv = pool.byProvider && typeof pool.byProvider === 'object' ? Object.values(pool.byProvider) : [];
  const accs = Array.isArray(pool.accounts) ? pool.accounts : [];
  const workers = Array.isArray(u.activeWorkerProviders) ? u.activeWorkerProviders : [];
  const jobs = Array.isArray(d?.summaries?.['mission-control']?.activeJobs) ? d.summaries['mission-control'].activeJobs : [];
  const activeMap = new Map(workers.filter((w) => w?.providerId).map((w) => [lc(w.providerId), String(w.task || 'В работе')]));
  const period = PI.some(([k]) => k === state.usagePeriod) ? state.usagePeriod : 'today';
  const sumTok = byProv.reduce((s, p) => s + Number(p?.tokens?.[period] || 0), 0);
  const totalTok = Number(pool?.totals?.[period] ?? (sumTok || u?.totals?.[period]?.totalTokens || 0));
  const avgRem = pool?.poolSummary?.avgRemainingPercent, th = getThresholds(d, state);
  const qAlerts = computeLiveLimitAlerts(d, state), subAlerts = computeSubscriptionAlerts(d, state);
  const totalAlerts = qAlerts.length + subAlerts.length;
  const probing = Boolean(state?.probingFleet);
  const lastProbe = state?.lastFleetProbeIso ? new Date(state.lastFleetProbeIso).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '';
  const conn = [...(fl.primary || []), ...(fl.extended || [])].filter((p) => p?.config?.enabled).length || byProv.length;
  const strip = workers.length || jobs.length
    ? `<div class="df-active-workers-strip"><strong class="df-inline-ico"><span class="df-dot is-ok" aria-hidden="true"></span> В работе:</strong>${(workers.length ? workers.map((w) => `<span class="pill pill-ok">${esc(w.providerId)}${w.task ? `: ${esc(String(w.task).slice(0, 40))}` : ''}</span>`) : jobs.map((j) => `<span class="pill pill-ok">${esc(j.label || j.id)}</span>`)).join('')}</div>`
    : `<div class="df-active-workers-strip is-idle"><span class="section-sub df-inline-ico">${dfIcon('check-circle', { size: 13 })} Все ИИ свободны.</span></div>`;
  const cards = byProv.length ? `<div class="df-ai-grid">${byProv.map((p) => {
    const pid = String(p.providerId || ''), hourly = numOrNull(p.hourlyRemainingPercent), weekly = numOrNull(p.weeklyRemainingPercent), avg = numOrNull(p.avgRemainingPercent);
    const vals = [hourly, weekly, avg].filter((x) => x !== null);
    const v = vals.length ? Math.min(...vals) : null;
    const weeklyBottleneck = hourly !== null && weekly !== null && hourly > th.warnPct && weekly <= th.warnPct;
    const subBad = p.subscriptionStatus === 'expired' || p.subscriptionStatus === 'crit';
    const isCrit = (v !== null && v <= th.critPct) || subBad;
    const isWarn = !isCrit && ((v !== null && v <= th.warnPct) || p.subscriptionStatus === 'warn');
    const task = activeMap.get(lc(pid)) || '', fe = findFleetProviderEntry(d, pid), model = fe?.config?.model || fe?.defaultModel || '';
    const models = getProviderModels(d, pid);
    const rst = formatResetCountdown(p.resetIso), hRst = formatResetCountdown(p.hourlyResetIso), wRst = formatResetCountdown(p.weeklyResetIso);
    const ch = Number(p?.breakdownByPeriod?.[period]?.cacheHitPercent ?? p?.cacheHitPercent ?? 0);
    const bk = (isCrit || isWarn) ? findBestBackup(accs, pid, th.warnPct) : null;
    const accName = String(p.accountName || '').trim();
    const subBadge = formatSubBadge(p.subscriptionExpiresAt, p.daysUntilExpiry, p.subscriptionStatus);
    const selectId = `min-model-${pid.replace(/[^a-z0-9_-]/gi, '-')}`;
    const modelSelHtml = models.length
      ? `<select id="${esc(selectId)}" class="select df-model-select" data-change-action="quick-select-model" data-provider-id="${esc(fe?.providerId || fe?.id || pid)}" aria-label="Модель ${esc(p.displayName || pid)}">${models.map((m) => `<option value="${esc(m.id)}" ${m.id === model ? 'selected' : ''}>${esc(m.label || m.id)}${m.isFree ? ' · Free' : ''}</option>`).join('')}</select>`
      : (model ? `<div class="section-sub mono df-ai-model">${esc(model)}</div>` : '');
    const quotaHtml = (hourly !== null || weekly !== null)
      ? `<div class="df-dual-quota">${hourly !== null ? `<div class="df-dual-quota-row"><span class="mono">5ч</span>${renderQuotaBar(hourly, th, `Часовой лимит ${hourly}%`)}<span class="mono"><b>${esc(hourly)}%</b>${hRst ? ` · ${esc(hRst)}` : ''}</span></div>` : ''}${weekly !== null ? `<div class="df-dual-quota-row"><span class="mono">7д</span>${renderQuotaBar(weekly, th, `Недельный лимит ${weekly}%`)}<span class="mono"><b>${esc(weekly)}%</b>${wRst ? ` · ${esc(wRst)}` : ''}</span></div>` : ''}</div>${weeklyBottleneck ? `<div class="df-bottleneck-tag">${dfIcon('alert-triangle', { size: 12 })} Недельный на минимуме!</div>` : ''}`
      : (v !== null ? `${renderQuotaBar(v, th)}<div class="df-between section-sub mono"><span>Ост. <b>${esc(Math.round(v * 10) / 10)}%</b> / исп. ${esc(Math.round((100 - v) * 10) / 10)}%</span>${rst ? `<span>${esc(rst)}</span>` : ''}</div>` : '<div class="section-sub mono">API / без лимита %</div>');
    return `<div class="sub-box df-ai-card ${isCrit ? 'is-crit' : (isWarn ? 'is-warn' : '')}"><div class="df-between"><span class="df-row-gap">${renderSwatchSvg(getProviderColor(pid))}<strong>${esc(p.displayName || pid)}</strong>${p.enabledAccountCount > 1 ? `<span class="pill mono">×${esc(p.enabledAccountCount)}</span>` : ''}</span><span class="pill ${task ? 'pill-ok' : ''}">${task ? '<span class="df-dot is-ok" aria-hidden="true"></span> Работает' : 'Подключён'}</span></div><div class="df-ai-account">${dfIcon('user', { size: 12 })} <span>Аккаунт: <b>${esc(accName || 'не указан')}</b></span></div>${subBadge ? `<div>${subBadge}</div>` : ''}${modelSelHtml}${task ? `<div class="section-sub">Задача: <b>${esc(task)}</b></div>` : ''}<div class="section-sub mono">Ток.: <b>${esc(fmtCompact(p?.tokens?.[period] || 0))}</b>${ch > 0 ? ` · кэш ${esc(ch)}%` : ''}</div>${quotaHtml}<div class="df-row-gap df-wrap">${bk ? `<button type="button" class="btn btn-sm btn-primary" data-action="quick-switch-account" data-provider-id="${esc(pid)}">${dfIcon('repeat', { size: 12 })} Аккаунт</button>` : ''}<button type="button" class="btn btn-sm" data-action="open-quota-modal" data-provider-id="${esc(pid)}">Лимиты / Модель / Подписка</button></div></div>`;
  }).join('')}</div>` : `<div class="sub-box df-empty-box"><div class="section-sub">Нет данных по флоту.</div><button type="button" class="btn btn-sm btn-primary" data-action="probe-fleet">${dfIcon('refresh', { size: 12 })} Обновить модели и ИИ</button></div>`;
  return `<div class="df-min-page"><div class="df-min-head"><div><h2 class="df-h2">Работа ИИ, токены, модели и лимиты</h2><div class="section-sub">Аккаунты, ручной выбор моделей, часовые/недельные лимиты и подписки.${lastProbe ? ` Обновлено: ${esc(lastProbe)}.` : ''}</div></div><div class="df-row-gap df-wrap"><button type="button" class="btn btn-sm btn-primary" data-action="probe-fleet" ${probing ? 'disabled' : ''}>${dfIcon('refresh', { size: 12, className: probing ? 'df-spin' : '' })} ${probing ? 'Обновляю…' : 'Обновить модели и ИИ'}</button><div class="fc-seg" role="group" aria-label="Период">${PI.map(([k, l]) => `<button type="button" class="fc-seg-btn${period === k ? ' is-active' : ''}" aria-pressed="${period === k}" data-action="set-usage-period" data-period="${k}">${l}</button>`).join('')}</div><button type="button" class="btn btn-sm" data-action="set-view-mode" data-mode="advanced" data-target-tab="usage-economics">FinOps ${dfIcon('arrow-right', { size: 12 })}</button></div></div>${strip}<div class="kpi-grid"><div class="kpi-card"><div class="kpi-label">Подключено / В работе</div><div class="kpi-value mono">${esc(conn)} / ${esc(Math.max(activeMap.size, jobs.length))}</div></div><div class="kpi-card"><div class="kpi-label">Общие токены</div><div class="kpi-value mono">${esc(fmtCompact(totalTok))}</div><div class="kpi-sub">За ${esc(PRU[period] || period)}</div></div><div class="kpi-card"><div class="kpi-label">Средний остаток</div><div class="kpi-value mono">${avgRem != null ? `${esc(avgRem)}%` : 'API'}</div><div class="kpi-sub">${esc(th.warnPct)}% / ${esc(th.critPct)}%</div></div><div class="kpi-card"><div class="kpi-label">Лимиты / Подписки</div><div class="kpi-value mono ${totalAlerts ? 'df-text-danger' : 'df-text-ok'}">${esc(totalAlerts)}</div><div class="kpi-sub">${esc(qAlerts.length)} лим. · ${esc(subAlerts.length)} подп.</div></div></div><div class="split-2"><div class="panel"><div class="panel-head"><div class="panel-title">Доли токенов</div></div><div class="panel-body">${renderTokenShareDonutSvg(u, period)}</div></div><div class="panel"><div class="panel-head"><div class="panel-title">Лимиты (5ч / 7д) vs Пороги</div></div><div class="panel-body">${renderQuotaThresholdChartSvg(u, th)}</div></div></div><div class="panel"><div class="panel-head"><div class="panel-title">Динамика 24ч</div></div><div class="panel-body">${renderHourlyChartSvg(u.hourlySeries || [])}</div></div><div class="panel"><div class="panel-head"><div class="panel-title">Подключённые ИИ (${byProv.length})</div></div><div class="panel-body">${cards}</div></div></div>`;
}

function renderMinimalTodayTab(d, state) {
  const alerts = computeLiveLimitAlerts(d, state), subAlerts = computeSubscriptionAlerts(d, state);
  const totalAlerts = alerts.length + subAlerts.length;
  const ws = d?.summaries?.['workspace-picker'] || {};
  const jobs = d?.summaries?.['mission-control']?.activeJobs || [], tok = Number(d?.summaries?.['usage-economics']?.totals?.today?.totalTokens || 0);
  const alertDesc = totalAlerts
    ? [...alerts.map((a) => `${esc(a.displayName)}: ${esc(a.remainingPct)}%`), ...subAlerts.map((s) => `${esc(s.displayName)}: ${s.expired ? 'подписка истекла' : `подписка ${esc(s.daysUntilExpiry)}д`}`)].join(' · ')
    : `Задач: ${esc(jobs.length)} · Токены: ${esc(fmtCompact(tok))}`;
  const isDesktop = isRestrictedDesktop(d);
  const hasWs = Boolean(d?.hostCapabilities?.hasWorkspacePicker);
  const isLiveDesktop = hasWs || Boolean(d?.hostCapabilities?.hasLocalKb);
  const quickActionsHtml = isDesktop
    ? `<button type="button" class="btn btn-sm btn-primary" data-action="set-view-mode" data-mode="advanced" data-target-tab="mission-control">${dfIcon('shield-check')} Обзор студии</button>${hasWs ? `<button type="button" class="btn btn-sm" data-action="open-workspace-modal">${dfIcon('folder')} Открыть папку</button>` : ''}<button type="button" class="btn btn-sm" data-action="set-minimal-tab" data-tab="projects">${dfIcon('bar-chart')} Проекты</button><button type="button" class="btn btn-sm" data-action="set-view-mode" data-mode="advanced" data-target-tab="queue-workbenches">${dfIcon('clipboard-check')} Задачи ARBITER</button><button type="button" class="btn btn-sm" data-action="set-view-mode" data-mode="advanced" data-target-tab="logs-scoreboard">${dfIcon('file-code')} Логи</button><button type="button" class="btn btn-sm" data-action="set-view-mode" data-mode="advanced" data-target-tab="knowledge-base">${dfIcon('database')} База Знаний</button>`
    : `<button type="button" class="btn btn-sm btn-primary" data-action="set-minimal-tab" data-tab="create-project">${dfIcon('plus')} Создать проект</button><button type="button" class="btn btn-sm" data-action="set-minimal-tab" data-tab="chat">${dfIcon('message')} Чат с ИИ</button><button type="button" class="btn btn-sm" data-action="set-minimal-tab" data-tab="fleet">${dfIcon('bot')} Лимиты ИИ</button><button type="button" class="btn btn-sm" data-action="probe-fleet">${dfIcon('refresh')} Обновить модели</button><button type="button" class="btn btn-sm" data-action="open-workspace-modal">${dfIcon('folder')} Открыть папку</button><button type="button" class="btn btn-sm" data-action="shared-kb-open-gate">${dfIcon('database')} БЗ</button><button type="button" class="btn btn-sm" data-action="open-ds-quick">${dfIcon('sliders')} Design Studio</button><button type="button" class="btn btn-sm" data-action="run-doctor">${dfIcon('shield-check')} doctor</button>`;
  return `<div class="df-min-page"><div class="df-min-head"><div><h2 class="df-h2">Сегодня · ${esc(ws.activeProject?.name || 'Development folder V.2')}</h2><div class="section-sub">${isDesktop ? (isLiveDesktop ? 'Desktop режим поверх ARBITER, проектов и Базы Знаний.' : 'Read-only Desktop режим поверх ARBITER и Базы Знаний.') : 'Спокойный обзор состояния и быстрые действия.'}</div></div><button type="button" class="btn btn-sm" data-action="set-view-mode" data-mode="advanced" data-target-tab="mission-control">Подробнее ${dfIcon('arrow-right', { size: 12 })}</button></div><div class="alert-item ${totalAlerts ? 'alert-warn' : ''}"><strong class="df-inline-ico">${dfIcon(totalAlerts ? 'alert-triangle' : 'check-circle')} ${totalAlerts ? `Требуют внимания: ${esc(totalAlerts)} (лимиты/подписки)` : 'Всё спокойно — критических блокеров нет'}</strong><div class="section-sub">${alertDesc}</div></div><div class="kpi-grid"><div class="kpi-card"><div class="kpi-label">Задач</div><div class="kpi-value mono">${esc(jobs.length)}</div></div><div class="kpi-card"><div class="kpi-label">Токены / день</div><div class="kpi-value mono">${esc(fmtCompact(tok))}</div></div><div class="kpi-card"><div class="kpi-label">Открытых PR</div><div class="kpi-value mono">${esc(d?.summaries?.['pr-release-gate']?.totalOpen || 0)}</div></div><div class="kpi-card"><div class="kpi-label">Алерты</div><div class="kpi-value mono">${esc(totalAlerts)}</div></div></div>${renderAuditAnalyticsMinimalCard(d)}<div class="panel"><div class="panel-body df-row-gap df-wrap">${quickActionsHtml}</div></div></div>`;
}

function renderMinimalProjectsTab(d) {
  const isDesktop = isRestrictedDesktop(d);
  const hasWs = Boolean(d?.hostCapabilities?.hasWorkspacePicker);
  const list = Array.isArray(d?.summaries?.['project-analytics']?.projects) ? d.summaries['project-analytics'].projects : [];
  const ws = d?.summaries?.['workspace-picker'] || {};
  const wsByName = new Map([...(ws.discoveredProjects || []), ...(ws.recentWorkspaces || [])].map((w) => [lc(w.name), w]));
  const body = list.length ? `<div class="df-stack-sm">${list.slice(0, 8).map((p) => {
    const raw = p.weightedProgress?.percent, has = raw != null && Number.isFinite(Number(raw)), v = has ? Math.max(0, Math.min(100, Number(raw))) : 0;
    const flags = Array.isArray(p.riskFlags) ? p.riskFlags.slice(0, 3) : [];
    const repo = wsByName.get(lc(p.name || p.id))?.githubRepo?.slug || p.githubRepo?.slug || '';
    const repoPill = repo ? `<span class="pill pill-ok df-inline-ico">${dfIcon('git-pull-request', { size: 12 })} ${esc(repo)}</span>` : '<span class="pill">GitHub не привязан</span>';
    const actBtn = isDesktop
      ? `<button type="button" class="btn btn-sm" data-action="set-view-mode" data-mode="advanced" data-target-tab="project-progress">Прогресс</button>`
      : `<button type="button" class="btn btn-sm" data-action="open-project-plan" data-project-id="${esc(p.id)}">План</button>`;
    return `<div class="sub-box df-stack-sm"><div class="df-between df-wrap"><span class="df-row-gap df-wrap"><strong>${esc(p.name || p.id)}</strong> <span class="pill">${has ? `${esc(v)}%` : '—'}</span>${repoPill}${p.targetEndDate ? ` <span class="section-sub mono">до ${esc(p.targetEndDate)}</span>` : ''}</span>${actBtn}</div>${has ? renderQuotaBar(v, { critPct: 0, warnPct: 0 }, `Готовность ${v}%`) : ''}${flags.length ? `<div class="df-row-gap df-wrap">${flags.map((f) => `<span class="pill pill-warn">${esc(typeof f === 'string' ? f : (f?.label || f?.code || 'Риск'))}</span>`).join('')}</div>` : ''}</div>`;
  }).join('')}</div>` : `<div class="sub-box df-empty-box"><div class="section-sub">${isDesktop ? (hasWs ? 'Откройте папку проекта или создайте новый проект.' : 'В ARBITER пока нет активных проектов.') : 'Создайте новый проект или откройте существующую папку.'}</div>${isDesktop ? (hasWs ? `<div class="df-row-gap"><button type="button" class="btn btn-sm btn-primary" data-action="open-workspace-modal">${dfIcon('folder')} Открыть папку</button></div>` : '') : `<div class="df-row-gap"><button type="button" class="btn btn-sm btn-primary" data-action="set-minimal-tab" data-tab="create-project">${dfIcon('plus')} Создать проект</button><button type="button" class="btn btn-sm" data-action="open-workspace-modal">${dfIcon('folder')} Открыть папку</button></div>`}</div>`;
  const headBtns = isDesktop
    ? `${hasWs ? `<button type="button" class="btn btn-sm btn-primary" data-action="open-workspace-modal">${dfIcon('folder')} Открыть папку</button>` : ''}<button type="button" class="btn btn-sm" data-action="set-view-mode" data-mode="advanced" data-target-tab="project-progress">Ход разработки ${dfIcon('arrow-right', { size: 12 })}</button>`
    : `<button type="button" class="btn btn-sm btn-primary" data-action="set-minimal-tab" data-tab="create-project">${dfIcon('plus')} Создать проект</button><button type="button" class="btn btn-sm" data-action="open-workspace-modal">${dfIcon('folder')} Открыть папку</button><button type="button" class="btn btn-sm" data-action="set-view-mode" data-mode="advanced" data-target-tab="project-progress">Графики ${dfIcon('arrow-right', { size: 12 })}</button>`;
  return `<div class="df-min-page"><div class="df-min-head"><div><h2 class="df-h2">Проекты и сроки</h2></div><div class="df-row-gap df-wrap">${headBtns}</div></div><div class="panel"><div class="panel-body">${body}</div></div></div>`;
}

function renderMinimalReviewTab(d) {
  const prs = d?.summaries?.['pr-release-gate'] || {}, list = flattenAllPrs(prs), bh = d?.summaries?.['backup-handover'] || {};
  const body = list.length ? `<div class="df-stack-sm">${list.map((pr) => {
    const id = String(pr.number || pr.id || '');
    const key = pr._repo ? `${pr._repo}#${id}` : id;
    const lbl = pr._repo ? `${pr._repo} #${id}` : `#${id}`;
    return `<div class="sub-box df-between df-wrap"><div><strong>${esc(lbl)} ${esc(pr.title || '')}</strong><div class="section-sub mono">head: ${esc(String(pr.headSha || pr.headRefOid || '').slice(0, 10))}</div></div><div class="df-row-gap"><button type="button" class="btn btn-sm" data-action="refresh-pr-digest" data-pr="${esc(key)}">${dfIcon('refresh', { size: 12 })} Дайджест</button><button type="button" class="btn btn-sm btn-ok" data-action="approve-pr-gated" data-pr="${esc(key)}">Approve</button></div></div>`;
  }).join('')}</div>` : '<div class="section-sub">Открытых PR нет.</div>';
  return `<div class="df-min-page"><div class="df-min-head"><div><h2 class="df-h2">Проверка и приёмка</h2></div><button type="button" class="btn btn-sm" data-action="set-view-mode" data-mode="advanced" data-target-tab="pr-release-gate">PR Gate ${dfIcon('arrow-right', { size: 12 })}</button></div><div class="df-row-gap df-wrap"><span class="pill pill-info">Открыто PR: ${esc(prs.totalOpen ?? list.length)}</span><span class="pill pill-ok">Готово: ${esc(prs.totalReady || 0)}</span><span class="pill">DR: ${esc(bh.lastDrillStatus || bh.integrity || '—')}</span><button type="button" class="btn btn-sm" data-action="open-backup-folder-modal">${dfIcon('folder', { size: 12 })} Папка бэкапов</button><button type="button" class="btn btn-sm" data-action="set-view-mode" data-mode="advanced" data-target-tab="backup-handover">DR ${dfIcon('arrow-right', { size: 12 })}</button></div><div class="panel"><div class="panel-body">${body}</div></div></div>`;
}

export function renderMinimalWorkspace(d = {}, state = {}) {
  const isDesktop = isRestrictedDesktop(d);
  const allowedTabIds = isDesktop
    ? new Set(Array.isArray(d?.hostCapabilities?.supportedMinimalTabs) ? d.hostCapabilities.supportedMinimalTabs : ['today', 'projects'])
    : null;
  const visibleTabs = allowedTabIds ? MINIMAL_TABS.filter((t) => allowedTabIds.has(t.id)) : MINIMAL_TABS;
  const fallbackTab = visibleTabs[0]?.id || 'today';
  const tab = visibleTabs.some((t) => t.id === state.minimalTab) ? state.minimalTab : fallbackTab;
  const body = tab === 'fleet' ? renderMinimalFleetTab(d, state)
    : tab === 'chat' ? renderAiDialogPanel(d, state, { compact: false })
    : tab === 'today' ? renderMinimalTodayTab(d, state)
    : tab === 'todo' ? (getView('todo-planner')?.render(state) || '<div class="section-sub">Планировщик не зарегистрирован.</div>')
    : tab === 'projects' ? renderMinimalProjectsTab(d)
    : tab === 'create-project' ? renderCreateProjectView(d, state)
    : tab === 'spec-studio' ? renderSpecStudioView(d, state)
    : tab === 'improvements' ? (getView('improvement-journal')?.render(state) || '<div class="section-sub">Журнал улучшений не зарегистрирован.</div>')
    : renderMinimalReviewTab(d);
  const ac = computeLiveLimitAlerts(d, state).length + computeSubscriptionAlerts(d, state).length;
  const tc = (d?.summaries?.['ai-dialog']?.threads || []).length;
  const todoCnt = ((state.todo?.data?.tasks || d?.summaries?.['todo-planner']?.tasks || []).filter((t) => t.inMyDay && t.status !== 'done')).length;
  const pc = flattenAllPrs(d?.summaries?.['pr-release-gate'] || {}).length;
  const impCnt = Number(d?.summaries?.['improvement-journal']?.stats?.awaitingDecision || 0);
  const badges = { fleet: ac > 0 ? `${ac}!` : '', chat: tc > 0 ? String(tc) : '', todo: todoCnt > 0 ? String(todoCnt) : '', improvements: impCnt > 0 ? String(impCnt) : '', review: pc > 0 ? String(pc) : '' };
  const footerShortcuts = isDesktop
    ? ''
    : `<button type="button" class="nav-item" data-action="open-ds-quick"><span class="nav-item-left"><span class="nav-icon">${dfIcon('sliders')}</span><span>Design Studio</span></span></button><button type="button" class="nav-item" data-action="open-skills-rules"><span class="nav-item-left"><span class="nav-icon">${dfIcon('file-code')}</span><span>SKILLS &amp; RULES</span></span></button>`;
  return `<div class="df-min-shell" data-view-mode="minimal"><nav class="df-min-sidebar" aria-label="Минимальная навигация"><div class="nav-group-label">${isDesktop ? 'Desktop · Минимальный' : 'Минимальный режим'}</div>${visibleTabs.map((t) => `<button type="button" class="nav-item ${t.id === tab ? 'active' : ''}" ${t.id === tab ? 'aria-current="page"' : ''} data-action="set-minimal-tab" data-tab="${esc(t.id)}"><span class="nav-item-left"><span class="nav-icon">${dfIcon(t.icon)}</span><span>${esc(t.label)}</span></span>${badges[t.id] ? `<span class="nav-badge">${esc(badges[t.id])}</span>` : ''}</button>`).join('')}<div class="df-spacer"></div>${footerShortcuts}<button type="button" class="btn btn-sm" data-action="set-view-mode" data-mode="advanced">${dfIcon('sparkles', { size: 12 })} В Расширенный (Alt+M)</button></nav><main class="cc-content" role="main">${body}</main></div>`;
}
