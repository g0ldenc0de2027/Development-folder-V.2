import {
  esc,
  fmtCompact,
  fmtElapsed,
  fmtNum,
  fmtResetCountdown,
  fmtUsd,
  quotaFillClass,
  renderCacheEfficiencyBarsSvg,
  renderCacheSavingsTrendSvg,
  renderChannelDonutSvg,
  renderDailyChartSvg,
  renderDomainHeatmapSvg,
  renderModelLeaderboardSvg,
  renderProjectViewerBridgePanel,
  renderRadialGaugeSvg,
  renderStatusPill,
} from '../components.mjs';
import { registerView } from './registry.mjs';
import { tokenCraftChange, tokenCraftPercent } from '../../core/token-craft-change.mjs';
import { renderExceptionCockpitPanel } from './exception-queue.mjs';
import { renderSwarmBoardPanel } from './swarm-board.mjs';
import { renderFleetAnalyticsSummaryBar } from './fleet-analytics.mjs';

function formatCheckTimestamp(iso) {
  if (!iso || !Number.isFinite(Date.parse(iso))) return 'не проверялось';
  return new Date(iso).toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
}

function renderCliFreshnessPill(freshness = {}) {
  const status = freshness.cliFreshnessStatus || freshness.freshnessStatus || 'NOT_CHECKED';
  const latest = freshness.cliLatestVersion;
  if (status === 'UP_TO_DATE') {
    return '<span class="pill pill-ok">Актуален</span>';
  }
  if (status === 'UPDATE_AVAILABLE') {
    return `<span class="pill pill-warn">Обновить${latest ? ` -> ${esc(latest)}` : ''}</span>`;
  }
  if (status === 'NOT_INSTALLED') {
    return '<span class="pill">Не установлен</span>';
  }
  if (status === 'CHECK_FAILED') {
    return '<span class="pill pill-danger">Ошибка проверки</span>';
  }
  return '<span class="pill">Не проверен</span>';
}

const FREE_MODEL_RE = /(?:^|[\s(:_/-])free(?:$|[\s):_/-])|free\s*now|\b0\.00x\b|\b0x\b|бесплат/i;

export function isFreeModel(model) {
  if (!model || typeof model !== 'object') return false;
  if (model.isFree === true || model.free === true) return true;
  if (String(model.tier || '').trim().toLowerCase() === 'free') return true;
  return FREE_MODEL_RE.test(`${model.id || ''} ${model.label || ''}`);
}

function formatFreeChipLabel(model) {
  const raw = String(model?.label || model?.id || 'free')
    .replace(/\(\s*Free now\s*[•·-]\s*0\.00x\s*\)/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
  return raw || model?.id || 'free';
}

function normalizeRadarFallback(fleet = {}) {
  const existing = fleet?.freeModelsRadar;
  if (existing && Array.isArray(existing.items) && Array.isArray(existing.freeProvidersConnected) && Array.isArray(existing.freeProvidersDisconnected)) {
    return existing;
  }
  const combined = [...(fleet?.primary || []), ...(fleet?.extended || [])];
  const items = Array.isArray(existing?.items) ? existing.items : [];
  const freeProvidersConnected = [];
  const freeProvidersDisconnected = [];
  let totalModelsScanned = 0;

  for (const p of combined) {
    const models = Array.isArray(p?.models) ? p.models : [];
    totalModelsScanned += models.length;
    const liveFree = [];
    for (const m of models) {
      if (!isFreeModel(m) || !m?.id) continue;
      const entry = {
        key: `${p.providerId}::${m.id}`,
        providerId: p.providerId,
        providerName: p.displayName || p.providerId,
        supportedChannels: p.supportedChannels || ['IDE', 'API', 'CLI'],
        activeChannel: p.config?.channel || p.defaultChannel || 'IDE',
        providerReady: p.health?.light === 'GREEN',
        modelId: m.id,
        modelLabel: m.label || m.id,
        contextWindow: m.contextWindow || null,
        reason: 'Free model',
        selectedNow: Boolean(p.config?.model === m.id),
      };
      liveFree.push(entry);
      if (!existing?.items) items.push(entry);
    }
    const offer = p?.freeOffer || null;
    if (liveFree.length > 0 || offer?.available) {
      const isGreen = p.health?.light === 'GREEN';
      const statusBucket = isGreen
        ? 'connected_working'
        : (p.installed && !p.config?.enabled ? 'installed_disabled' : 'not_connected');
      const card = {
        providerId: p.providerId,
        providerName: p.displayName || p.providerId,
        activeChannel: p.config?.channel || p.defaultChannel || 'IDE',
        supportedChannels: p.supportedChannels || ['IDE', 'API', 'CLI'],
        installed: Boolean(p.installed),
        enabled: Boolean(p.config?.enabled),
        providerReady: isGreen,
        healthCode: p.health?.code || (isGreen ? 'READY' : 'DISABLED_BY_USER'),
        healthLabel: p.health?.label || (isGreen ? 'Готов' : 'Не работает'),
        healthReason: p.health?.reason || '',
        statusBucket,
        tierLabel: offer?.tierLabel || 'Free models',
        connectHint: offer?.connectHint || '',
        freeModelsHint: Array.isArray(offer?.freeModelsHint) ? offer.freeModelsHint : [],
        liveFreeModels: liveFree,
        selectedModel: p.config?.model || '',
      };
      if (statusBucket === 'connected_working') freeProvidersConnected.push(card);
      else freeProvidersDisconnected.push(card);
    }
  }

  return {
    checkedAtUtc: existing?.checkedAtUtc || null,
    ttlMs: existing?.ttlMs || 30 * 60 * 1000,
    providersChecked: existing?.providersChecked ?? combined.length,
    totalModelsScanned: existing?.totalModelsScanned ?? totalModelsScanned,
    freeCount: items.length,
    providersWithFreeCount: existing?.providersWithFreeCount ?? new Set(items.map((i) => i.providerId)).size,
    items,
    freeProvidersConnected,
    freeProvidersDisconnected,
    connectedFreeAiCount: freeProvidersConnected.length,
    disconnectedFreeAiCount: freeProvidersDisconnected.length,
    totalFreeAiCount: freeProvidersConnected.length + freeProvidersDisconnected.length,
    diff: existing?.diff || { added: [], removed: [] },
  };
}

function renderFreeProviderCard(ai, { connected }) {
  const live = Array.isArray(ai.liveFreeModels) ? ai.liveFreeModels : [];
  const hints = Array.isArray(ai.freeModelsHint) ? ai.freeModelsHint : [];
  const statusPill = connected
    ? '<span class="pill pill-ok">🟢 Работает</span>'
    : (ai.statusBucket === 'installed_disabled'
      ? '<span class="pill pill-warn">Установлен, выключен</span>'
      : `<span class="pill pill-danger">${esc(ai.healthLabel || (ai.installed ? 'Нужен вход / ключ' : 'Не установлен'))}</span>`);

  const modelsHtml = live.length > 0
    ? `<div class="free-quick-row">
        ${live.map((m) => (m.selectedNow || ai.selectedModel === m.modelId)
          ? `<span class="free-chip-btn active" title="Выбрана сейчас">✓ ${esc(formatFreeChipLabel({ id: m.modelId, label: m.modelLabel }))}</span>`
          : `<button type="button" class="free-chip-btn" data-action="activate-free-model" data-provider="${esc(ai.providerId)}" data-model="${esc(m.modelId)}" title="${esc(m.modelLabel)}">★ ${esc(formatFreeChipLabel({ id: m.modelId, label: m.modelLabel }))}</button>`).join('')}
      </div>`
    : (hints.length > 0
      ? `<div class="chips-row">${hints.map((h) => `<span class="pill pill-free">★ ${esc(h)}</span>`).join('')}</div>`
      : '');

  return `
    <div class="free-ai-card ${connected ? 'connected' : `disconnected ${ai.installed ? '' : 'not-installed'}`}">
      <div class="free-radar-provider">
        <span style="display:inline-flex;align-items:center;gap:6px;font-weight:700;font-size:12.5px;">
          <span class="status-lamp ${connected ? 'lamp-green' : 'lamp-red'}"></span>
          <span>${esc(ai.providerName)}</span>
        </span>
        <div class="inline-actions">
          ${statusPill}
          <span class="pill">${esc(ai.activeChannel)}</span>
        </div>
      </div>
      <div class="inline-actions" style="justify-content:space-between;">
        <span class="pill pill-free">${esc(ai.tierLabel || 'Free tier')}</span>
        ${connected
          ? (ai.selectedModel ? `<span class="mono section-sub">модель: ${esc(ai.selectedModel)}</span>` : '<span class="section-sub">IDE/CLI готов</span>')
          : (ai.installed && !ai.enabled
            ? `<button type="button" class="btn btn-sm btn-ok" data-action="toggle-provider-enabled" data-provider="${esc(ai.providerId)}" data-next-enabled="true">🟢 Включить</button>`
            : '<span class="section-sub">Не готов</span>')}
      </div>
      ${!connected && (ai.healthReason || ai.connectHint)
        ? `<div class="section-sub">${esc(ai.healthReason || '')}${ai.healthReason && ai.connectHint ? ' · ' : ''}${ai.connectHint ? `<strong>Как подключить:</strong> ${esc(ai.connectHint)}` : ''}</div>`
        : ''}
      ${modelsHtml}
    </div>`;
}

export function renderFreeModelsRadarPanel(fleet = {}, stateOrOpts = {}, maybeOpts = {}) {
  const isOptsObj = stateOrOpts && ('showFleetLink' in stateOrOpts) && !('freeRadarFilter' in stateOrOpts);
  const state = isOptsObj ? {} : (stateOrOpts || {});
  const opts = isOptsObj ? stateOrOpts : (maybeOpts || {});
  const showFleetLink = Boolean(opts.showFleetLink);
  const radar = normalizeRadarFallback(fleet);

  const filter = state.freeRadarFilter || 'all';
  const connected = radar.freeProvidersConnected || [];
  const disconnected = radar.freeProvidersDisconnected || [];
  const intervalMin = Math.max(1, Math.round((Number(radar.ttlMs) || 1800000) / 60000));
  const addedCount = radar.diff?.added?.length || 0;
  const removedCount = radar.diff?.removed?.length || 0;
  const diffHtml = (addedCount > 0 || removedCount > 0)
    ? `<div class="alert-item" style="margin-bottom:8px;border-color:var(--free-border);background:var(--free-bg);">
        <div><strong>Изменение раздачи:</strong> ${addedCount > 0 ? `+${addedCount} новых free` : ''}${addedCount > 0 && removedCount > 0 ? ' · ' : ''}${removedCount > 0 ? `-${removedCount} сняты с free` : ''}</div>
        <span class="pill pill-free">ОБНОВЛЕНО</span>
      </div>`
    : '';

  const showConnected = filter === 'all' || filter === 'connected';
  const showDisconnected = filter === 'all' || filter === 'disconnected';

  return `
    <div class="panel free-radar-panel" id="free-models-radar-panel">
      <div class="panel-head">
        <div>
          <div class="panel-title" style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <span>★ Бесплатные ИИ и модели сейчас (FREE Radar)</span>
            <span class="pill pill-ok">🟢 Работают: ${esc(connected.length)}</span>
            <span class="pill pill-danger">🔴 Не подкл.: ${esc(disconnected.length)}</span>
            <span class="pill pill-free">★ ${esc(radar.freeCount)} FREE мод.</span>
          </div>
          <div class="section-sub">Автопроверка каждые ${intervalMin} мин · Проверено: ${esc(radar.providersChecked)} ИИ/IDE (${esc(radar.totalModelsScanned)} мод.) · Обновлено: ${esc(formatCheckTimestamp(radar.checkedAtUtc))}</div>
        </div>
        <div class="inline-actions">
          <button type="button" class="btn btn-sm ${filter === 'all' ? 'btn-primary' : ''}" data-action="filter-free-radar" data-filter="all">Все (${esc(connected.length + disconnected.length)})</button>
          <button type="button" class="btn btn-sm ${filter === 'connected' ? 'btn-primary' : ''}" data-action="filter-free-radar" data-filter="connected">🟢 Работают (${esc(connected.length)})</button>
          <button type="button" class="btn btn-sm ${filter === 'disconnected' ? 'btn-primary' : ''}" data-action="filter-free-radar" data-filter="disconnected">🔴 Не подкл. (${esc(disconnected.length)})</button>
          <button type="button" class="btn btn-sm" data-action="scan-free-models">🔄 Проверить сейчас</button>
          ${showFleetLink ? '<button type="button" class="btn btn-sm" data-action="switch-tab" data-tab="fleet-models">→ Парк ИИ</button>' : ''}
        </div>
      </div>
      <div class="panel-body">
        ${diffHtml}
        ${showConnected ? `
          <div class="free-status-section">
            <div class="free-status-head">
              <span>🟢 Подключены и работают (${esc(connected.length)})</span>
              <span class="section-sub">Готовы к запуску прямо сейчас · можно выбрать бесплатную модель в 1 клик</span>
            </div>
            ${connected.length > 0
              ? `<div class="free-radar-grid">${connected.map((ai) => renderFreeProviderCard(ai, { connected: true })).join('')}</div>`
              : '<div class="section-sub">Ни один ИИ с бесплатным тарифом сейчас не активен в зелёном статусе.</div>'}
          </div>` : ''}
        ${showDisconnected ? `
          <div class="free-status-section" style="margin-top:12px;">
            <div class="free-status-head">
              <span>🔴 Не подключены / Не работают (${esc(disconnected.length)})</span>
              <span class="section-sub">Выключенные (уже на ПК) или требующие установки / входа / API-ключа</span>
            </div>
            ${disconnected.length > 0
              ? `<div class="free-radar-grid">${disconnected.map((ai) => renderFreeProviderCard(ai, { connected: false })).join('')}</div>`
              : '<div class="section-sub">Все известные бесплатные ИИ подключены и работают.</div>'}
          </div>` : ''}
      </div>
    </div>`;
}

export function renderGlobalSignalRibbon(d = {}, state = {}) {
  const summaries = d?.summaries || {};
  const fleet = summaries['fleet-models'] || {};
  const usage = summaries['usage-economics'] || {};
  const mc = summaries['mission-control'] || {};
  const prs = summaries['pr-release-gate'] || {};
  const radar = normalizeRadarFallback(fleet);

  const connectedCount = radar.connectedFreeAiCount ?? radar.freeProvidersConnected?.length ?? 0;
  const disconnectedCount = radar.disconnectedFreeAiCount ?? radar.freeProvidersDisconnected?.length ?? 0;
  const liveItems = radar.items || [];
  const alerts = d?.alerts || [];
  const alertsCount = alerts.length;
  const hasDanger = alerts.some((a) => a.severity === 'danger');

  const agQuota = usage.byProvider?.antigravity?.quota?.lowestQuotaPercent;
  const codexRem = usage.byProvider?.codex?.quota?.primary?.remainingPercent;
  const minQuota = [agQuota, codexRem].filter((x) => typeof x === 'number').reduce((a, b) => Math.min(a, b), 100);
  const quotaClass = (typeof agQuota === 'number' || typeof codexRem === 'number')
    ? (minQuota <= 15 ? 'signal-danger' : (minQuota <= 35 ? 'signal-warn' : 'signal-ok'))
    : 'signal-info';
  const cliUpdates = fleet.cliFreshness?.updateAvailableCount || 0;
  const activeWorkers = (mc.activeJobs || []).length + (mc.externalProcesses || []).length;
  const readyPrs = prs.totalReady || 0;
  const caAll = usage.cacheAnalytics?.totals?.allTime || {};
  const cacheHitPct = caAll.cacheHitPercent ?? usage.totals?.allTime?.cacheHitPercent ?? 0;
  const totalCachedTok = caAll.totalTokensSaved ?? usage.totals?.allTime?.cachedInputTokens ?? 0;
  const totalCacheUsd = caAll.totalSavingsUsd ?? usage.totals?.allTime?.cacheSavingsUsd ?? 0;
  const tc = usage.tokenCraft || {};
  const volume = craftVolume(tc);
  const tcPillHtml = tc.available && tc.runs > 0
    ? `<button type="button" class="signal-pill ${volume.reduction ? 'signal-ok' : ''}" data-action="switch-tab" data-tab="usage-economics" title="Локальный объём: ${esc(volume.kind)} · ${esc(volume.count)} ток.">✂ Token Craft: ${esc(craftCount(tc.rawTokens, fmtCompact))} → ${esc(craftCount(tc.compactTokens, fmtCompact))} (${esc(volume.percent)})</button>`
    : '';

  if (state.signalRibbonCollapsed) {
    return `
      <div class="cc-signal-ribbon" id="cc-global-signal-ribbon">
        <div class="signal-strip">
          <button type="button" class="signal-pill signal-free" data-action="open-signals-drawer" data-tab="free">★ FREE ИИ: 🟢 ${esc(connectedCount)} / 🔴 ${esc(disconnectedCount)} · ★ ${esc(radar.freeCount)} мод.</button>
          <button type="button" class="signal-pill signal-ok" data-action="switch-tab" data-tab="usage-economics">⚡ Кэш: ${esc(cacheHitPct)}% · ${esc(fmtCompact(totalCachedTok))} · ${esc(fmtUsd(totalCacheUsd))}</button>
          ${tcPillHtml}
          ${alertsCount > 0 ? `<button type="button" class="signal-pill ${hasDanger ? 'signal-danger' : 'signal-warn'}" data-action="open-signals-drawer" data-tab="alerts">⚠ Алерты: ${esc(alertsCount)}</button>` : ''}
        </div>
        <div class="inline-actions">
          <button type="button" class="btn btn-sm" data-action="toggle-signal-ribbon" title="Развернуть ленту важных сигналов">▼ Лента</button>
        </div>
      </div>`;
  }

  return `
    <div class="cc-signal-ribbon" id="cc-global-signal-ribbon">
      <div class="signal-strip">
        <button type="button" class="signal-pill signal-free" data-action="open-signals-drawer" data-tab="free" data-filter="all" title="Открыть полный список бесплатных ИИ (подключённые vs неподключённые)">
          <span>★ FREE ИИ:</span>
          <span>🟢 ${esc(connectedCount)} раб.</span>
          <span>· 🔴 ${esc(disconnectedCount)} не подкл.</span>
          <span>(★ ${esc(radar.freeCount)} мод.)</span>
        </button>

        ${liveItems.slice(0, 3).map((it) => `
          <button type="button" class="signal-pill signal-free" data-action="activate-free-model" data-provider="${esc(it.providerId)}" data-model="${esc(it.modelId)}" title="Бесплатно сейчас у ${esc(it.providerName)} (${esc(it.activeChannel)}) — нажать чтобы выбрать">
            <span>★ ${esc(formatFreeChipLabel({ id: it.modelId, label: it.modelLabel }))}</span>
            <span style="opacity:0.85;">(${esc(it.providerName)})${it.selectedNow ? ' ✓' : ''}</span>
          </button>`).join('')}

        <button type="button" class="signal-pill signal-ok" data-action="switch-tab" data-tab="usage-economics" title="Сводка по кэшированию токенов и экономии $ (перейти на вкладку Quotas & Cost)">
          ⚡ Кэш: ${esc(cacheHitPct)}% · ${esc(fmtCompact(totalCachedTok))} ток. · ${esc(fmtUsd(totalCacheUsd))}
        </button>
        ${tcPillHtml}

        <button type="button" class="signal-pill ${alertsCount > 0 ? (hasDanger ? 'signal-danger' : 'signal-warn') : 'signal-ok'}" data-action="open-signals-drawer" data-tab="alerts" title="Открыть системные предупреждения и блокеры">
          ${alertsCount > 0 ? `⚠ Алерты: ${esc(alertsCount)}` : '✓ 0 алертов'}
        </button>

        <button type="button" class="signal-pill ${quotaClass}" data-action="switch-tab" data-tab="usage-economics" title="Остатки квот IDE Antigravity и Codex">
          Квоты: AG ${typeof agQuota === 'number' ? `${esc(agQuota)}%` : '—'} · Codex ${typeof codexRem === 'number' ? `${esc(codexRem)}%` : '—'}
        </button>

        ${cliUpdates > 0 ? `
          <button type="button" class="signal-pill signal-warn" data-action="switch-tab" data-tab="fleet-models" title="Есть обновления глобальных CLI">
            ⬆ CLI обн.: ${esc(cliUpdates)}
          </button>` : ''}

        ${activeWorkers > 0 ? `
          <button type="button" class="signal-pill signal-info" data-action="switch-tab" data-tab="mission-control">
            ▶ Воркеры: ${esc(activeWorkers)}
          </button>` : ''}

        ${readyPrs > 0 ? `
          <button type="button" class="signal-pill signal-ok" data-action="switch-tab" data-tab="pr-release-gate">
            ✓ PR готовы: ${esc(readyPrs)}
          </button>` : ''}
      </div>

      <div class="inline-actions" style="flex-shrink:0;">
        <button type="button" class="btn btn-sm" data-action="scan-free-models" title="Обновить радар бесплатных моделей по всем ИИ/IDE">🔄</button>
        <button type="button" class="btn btn-sm" data-action="toggle-signals-drawer" title="Открыть панель важных сигналов поверх любого меню">📋 Сигналы</button>
        <button type="button" class="btn btn-sm" data-action="toggle-signal-ribbon" title="Свернуть ленту">▲</button>
      </div>
    </div>`;
}

export function renderGlobalSignalsDrawer(d = {}, state = {}) {
  if (!state.signalsDrawerOpen) return '';
  const summaries = d?.summaries || {};
  const fleet = summaries['fleet-models'] || {};
  const alerts = d?.alerts || [];
  const tab = state.signalsDrawerTab === 'alerts' ? 'alerts' : 'free';
  const radar = normalizeRadarFallback(fleet);

  const alertsBody = alerts.length > 0
    ? `<div class="alert-list">${alerts.map((a) => `
        <div class="alert-item ${a.severity === 'danger' ? 'alert-danger' : 'alert-warn'}">
          <div><strong>${esc(a.title)}</strong><div class="section-sub">${esc(a.message)}</div></div>
          <span class="pill">${esc(a.code)}</span>
        </div>`).join('')}</div>`
    : '<div class="section-sub">Системных предупреждений сейчас нет.</div>';

  return `
    <div class="backdrop" id="global-signals-backdrop" data-action="close-signals-drawer">
      <div class="drawer" style="width:min(760px, 100vw);">
        <div class="drawer-head">
          <div>
            <div class="panel-title">📋 Важные сигналы и Бесплатные ИИ</div>
            <div class="section-sub">Доступно из любого раздела DF Control Center</div>
          </div>
          <div class="inline-actions">
            <button type="button" class="btn btn-sm ${tab === 'free' ? 'btn-primary' : ''}" data-action="switch-signals-drawer-tab" data-tab="free">★ Бесплатные ИИ (🟢 ${esc(radar.connectedFreeAiCount)} / 🔴 ${esc(radar.disconnectedFreeAiCount)})</button>
            <button type="button" class="btn btn-sm ${tab === 'alerts' ? 'btn-primary' : ''}" data-action="switch-signals-drawer-tab" data-tab="alerts">⚠ Алерты (${esc(alerts.length)})</button>
            <button type="button" class="btn btn-sm" data-action="close-signals-drawer">✕ Закрыть</button>
          </div>
        </div>
        <div class="drawer-body">
          ${tab === 'free'
            ? renderFreeModelsRadarPanel(fleet, state, { showFleetLink: true })
            : `<div class="panel"><div class="panel-head"><div class="panel-title">Текущие системные оповещения (${esc(alerts.length)})</div><button type="button" class="btn btn-sm" data-action="switch-tab" data-tab="mission-control">Открыть Обзор</button></div><div class="panel-body">${alertsBody}</div></div>`}
        </div>
      </div>
    </div>`;
}

function renderProviderCard(p, state, { isExtended = false } = {}) {
  const cfg = p.config || {};
  const health = p.health || { light: cfg.enabled ? 'GREEN' : 'RED', label: cfg.enabled ? 'Готов' : 'Выключен', reason: '' };
  const isGreen = health.light === 'GREEN';
  const activeChannel = ['IDE', 'API', 'CLI'].includes(cfg.channel) ? cfg.channel : (p.defaultChannel || 'IDE');
  const channels = Array.isArray(p.supportedChannels) && p.supportedChannels.length > 0
    ? p.supportedChannels
    : ['IDE', 'API', 'CLI'];

  const usage = state.dashboard.summaries['usage-economics'] || {};
  const provUsage = usage.byProvider?.[p.providerId] || null;
  const models = (p.models || []).filter((m) => {
    if (p.providerId === 'codex' && !state.showHiddenCodex && m.visible === false && m.id !== cfg.model) {
      return false;
    }
    return true;
  });

  const selectedModelObj = (p.models || []).find((m) => m.id === cfg.model) || p.models?.[0] || null;
  const freeModels = models.filter(isFreeModel);
  const selectedIsFree = isFreeModel(selectedModelObj) || isFreeModel({ id: cfg.model });
  const effortChoices = selectedModelObj && Array.isArray(selectedModelObj.supportedEfforts)
    ? selectedModelObj.supportedEfforts
    : (p.supportedEfforts || []);
  const arb = p.arbiterStats || null;

  let telemetryStrip = '';
  const cacheW = usage.cacheAnalytics?.byAgent?.find((x) => x.providerId === p.providerId)?.windows?.allTime || provUsage?.windows?.allTime;
  const cacheStripHtml = cacheW && (cacheW.cachedInputTokens > 0 || cacheW.totalTokensSaved > 0)
    ? `<div class="sub-box" style="border-color:rgba(16,185,129,0.35);">
        <div class="section-sub">⚡ Кэш: <strong style="color:var(--ok);">${esc(cacheW.cacheHitPercent || 0)}%</strong> · закэш. <strong>${fmtCompact(cacheW.totalTokensSaved ?? cacheW.cachedInputTokens)}</strong> · экон. <strong style="color:var(--ok);">${fmtUsd(cacheW.totalSavingsUsd ?? cacheW.cacheSavingsUsd)}</strong></div>
      </div>`
    : '';
  if (p.providerId === 'antigravity') {
    const q = provUsage?.quota;
    const selQuota = selectedModelObj?.quotaInfo?.remainingPercent ?? q?.lowestQuotaPercent;
    const credits = q?.planStatus;
    telemetryStrip = `
      <div class="sub-box" style="flex-direction:row;align-items:center;gap:10px;">
        ${renderRadialGaugeSvg(selQuota, 42)}
        <div style="flex:1;min-width:0;">
          <div><strong>Остаток квоты модели: ${selQuota !== null && selQuota !== undefined ? `${selQuota}%` : '—'}</strong></div>
          <div class="section-sub">${credits ? `План ${esc(credits.planName)} · Prompt ${fmtNum(credits.availablePromptCredits)} / Flow ${fmtNum(credits.availableFlowCredits)}` : esc(p.source)}</div>
          ${selectedModelObj?.quotaInfo?.resetTime ? `<div class="section-sub">Сброс: ${fmtResetCountdown(selectedModelObj.quotaInfo.resetTime)}</div>` : ''}
        </div>
      </div>`;
  } else if (p.providerId === 'codex') {
    const rl = provUsage?.quota?.primary;
    const rem = rl?.remainingPercent;
    const wToday = provUsage?.windows?.today?.totalTokens || 0;
    const wMonth = provUsage?.windows?.month?.totalTokens || 0;
    telemetryStrip = `
      <div class="sub-box" style="flex-direction:row;align-items:center;gap:10px;">
        ${renderRadialGaugeSvg(rem, 42)}
        <div style="flex:1;min-width:0;">
          <div><strong>Окно Codex: ${rl ? `${rem}% свободно (${rl.usedPercent}% исп.)` : 'нет данных'}</strong></div>
          <div class="section-sub">${rl?.resetsAtIso ? `Сброс ${fmtResetCountdown(rl.resetsAtIso)} · ` : ''}Контекст ${selectedModelObj?.contextWindow ? fmtCompact(selectedModelObj.contextWindow) : 'до 500K'}</div>
          <div class="section-sub">Токены: сегодня <strong>${fmtCompact(wToday)}</strong> · 30д <strong>${fmtCompact(wMonth)}</strong></div>
        </div>
      </div>`;
  } else if (p.providerId === 'claude') {
    const wToday = provUsage?.windows?.today?.totalTokens || 0;
    const wMonth = provUsage?.windows?.month?.totalTokens || 0;
    const wAll = provUsage?.windows?.allTime?.totalTokens || 0;
    const cacheHit = provUsage?.windows?.allTime?.cacheHitPercent;
    const planTier = p.claudeMeta?.planTier || 'Claude CLI';
    const sessCount = provUsage?.scannedFiles || 0;
    const authHint = p.authReady ? 'Авторизован' : 'Нужен вход: <code>claude auth login</code>';
    telemetryStrip = `
      <div class="sub-box">
        <div><strong>${esc(planTier)}</strong> · ${authHint}</div>
        <div class="section-sub">Multi-Slot <strong>${esc(cfg.maxConcurrent || 2)}x</strong> · 1M ctx · <code>--exclude-dynamic-system-prompt-sections</code> · <code>--fallback-model</code> · <code>--worktree</code> · <code>ultrareview</code></div>
        <div class="section-sub">Токены: сегодня <strong>${fmtCompact(wToday)}</strong> · 30д <strong>${fmtCompact(wMonth)}</strong> · всего <strong>${fmtCompact(wAll)}</strong>${sessCount > 0 ? ` · Сессий: <strong>${sessCount}</strong>` : ''}${Number.isFinite(cacheHit) && cacheHit > 0 ? ` · KV Hit <strong>${cacheHit}%</strong>` : ''}</div>
      </div>`;
  } else if (p.providerId === 'github-copilot') {
    const q = provUsage?.quota || p.quota || null;
    const chatQ = q?.chat || null;
    const complQ = q?.completions || null;
    const rem = chatQ?.remainingPercentage ?? q?.lowestQuotaPercent;
    const wToday = provUsage?.windows?.today?.totalTokens || 0;
    const wAll = provUsage?.windows?.allTime?.totalTokens || 0;
    const planTier = q?.planTier || p.copilotMeta?.planTier || 'Copilot';
    const loginTxt = p.copilotMeta?.login ? ` · @${esc(p.copilotMeta.login)}` : '';
    const chatTxt = chatQ ? `Chat ${chatQ.usedRequests ?? 0}/${chatQ.entitlementRequests ?? 0}` : '';
    const complTxt = complQ?.hasQuota ? ` · Compl ${complQ.remainingPercentage}%` : '';
    const resetTxt = q?.resetTime ? ` · Сброс ${fmtResetCountdown(q.resetTime)}` : '';
    telemetryStrip = `
      <div class="sub-box" style="flex-direction:row;align-items:center;gap:10px;">
        ${renderRadialGaugeSvg(rem, 42)}
        <div style="flex:1;min-width:0;">
          <div><strong>${esc(planTier)}: ${rem !== null && rem !== undefined ? `${rem}% свободно` : 'готов'}</strong>${loginTxt}</div>
          <div class="section-sub">${[chatTxt + complTxt, resetTxt.replace(/^ · /, '')].filter(Boolean).join(' · ') || 'Токен-биллинг'}</div>
          <div class="section-sub">Токены: сегодня <strong>${fmtCompact(wToday)}</strong> · всего <strong>${fmtCompact(wAll)}</strong> · <code>--auto-tier</code> · <code>--fleet</code></div>
        </div>
      </div>`;
  } else if (p.providerId === 'zcode') {
    const q = provUsage?.quota || p.quota || null;
    const rem = q?.lowestQuotaPercent;
    const wToday = provUsage?.windows?.today?.totalTokens || 0;
    const wAll = provUsage?.windows?.allTime?.totalTokens || 0;
    const planTier = q?.planTier || p.zcodeMeta?.activePlan || 'Z.AI Coding Plan';
    const statusTxt = q?.rateLimited
      ? `Лимит исчерпан · сброс ${q?.resetTime ? fmtResetCountdown(q.resetTime) : 'скоро'}`
      : (rem !== null && rem !== undefined ? `${rem}% свободно` : 'готов');
    telemetryStrip = `
      <div class="sub-box" style="flex-direction:row;align-items:center;gap:10px;">
        ${renderRadialGaugeSvg(rem, 42)}
        <div style="flex:1;min-width:0;">
          <div><strong>${esc(planTier)} · ${esc(statusTxt)}</strong></div>
          <div class="section-sub">Multi-Slot <strong>${esc(cfg.maxConcurrent || 2)}x</strong> · 1M ctx · <code>app-server</code> / <code>-p --json</code></div>
          <div class="section-sub">Токены: сегодня <strong>${fmtCompact(wToday)}</strong> · всего <strong>${fmtCompact(wAll)}</strong></div>
        </div>
      </div>`;
  } else if (p.providerId === 'kiro') {
    const q = provUsage?.quota || p.quota || null;
    const rem = q?.lowestQuotaPercent;
    const planTier = q?.planTier || 'Kiro Free';
    const usedCr = q?.currentUsage ?? 0;
    const limCr = q?.usageLimit ?? 50;
    const remCr = q?.remainingCredits ?? Math.max(0, Math.round((limCr - usedCr) * 100) / 100);
    const resetTxt = q?.resetTime ? `Сброс ${fmtResetCountdown(q.resetTime)} · ` : '';
    const authProv = p.kiroMeta?.authProvider || 'AWS';
    const sessCount = provUsage?.scannedFiles || 0;
    const recCr = provUsage?.totalCredits ?? 0;
    const recUsd = provUsage?.windows?.allTime?.recordedCostUsd || 0;
    telemetryStrip = `
      <div class="sub-box" style="flex-direction:row;align-items:center;gap:10px;">
        ${renderRadialGaugeSvg(rem, 42)}
        <div style="flex:1;min-width:0;">
          <div><strong>${esc(planTier)}: ${rem !== null && rem !== undefined ? `${rem}% свободно` : 'готов'}</strong> · ${esc(usedCr)}/${esc(limCr)} cr (${esc(remCr)} ост.)</div>
          <div class="section-sub">${resetTxt}${esc(authProv)} · <code>--mode spec</code> · <code>acp</code> · Autopilot</div>
          <div class="section-sub">Сессий: <strong>${sessCount}</strong>${recCr > 0 ? ` · учт. ${esc(recCr)} cr (${fmtUsd(recUsd)})` : ''}</div>
        </div>
      </div>`;
  } else if (p.providerId === 'minimax-code') {
    const q = provUsage?.quota || p.quota || null;
    const rem = q?.lowestQuotaPercent ?? 100;
    const wToday = provUsage?.windows?.today?.totalTokens || 0;
    const wAll = provUsage?.windows?.allTime?.totalTokens || 0;
    const cacheHit = provUsage?.windows?.allTime?.cacheHitPercent;
    const planTier = q?.planTier || 'MiniMax Managed OAuth';
    const ptcTxt = p.minimaxMeta?.ptcEnabled !== false ? 'PTC' : 'Direct';
    const sessCount = provUsage?.scannedFiles || 0;
    telemetryStrip = `
      <div class="sub-box" style="flex-direction:row;align-items:center;gap:10px;">
        ${renderRadialGaugeSvg(rem, 42)}
        <div style="flex:1;min-width:0;">
          <div><strong>${esc(planTier)}</strong> · Free M3.1-Flash &amp; M3</div>
          <div class="section-sub">Multi-Slot <strong>${esc(cfg.maxConcurrent || 2)}x</strong> · 512K–1M ctx · <code>${esc(ptcTxt)}</code> · <code>acp</code> · <code>exec review</code></div>
          <div class="section-sub">Токены: сегодня <strong>${fmtCompact(wToday)}</strong> · всего <strong>${fmtCompact(wAll)}</strong>${sessCount > 0 ? ` · Сессий: <strong>${sessCount}</strong>` : ''}${Number.isFinite(cacheHit) && cacheHit > 0 ? ` · KV Hit <strong>${cacheHit}%</strong>` : ''}</div>
        </div>
      </div>`;
  } else if (p.providerId === 'kimi') {
    const q = provUsage?.quota || p.quota || null;
    const rem = q?.lowestQuotaPercent ?? 100;
    const wToday = provUsage?.windows?.today?.totalTokens || 0;
    const wAll = provUsage?.windows?.allTime?.totalTokens || 0;
    const planTier = q?.planTier || 'Kimi Plus (OAuth)';
    const statusTxt = q?.quotaExhausted
      ? 'Лимит цикла исчерпан (429)'
      : `${rem}% свободно`;
    const convs = provUsage?.desktopConversations || 0;
    const sess = provUsage?.cliSessions || 0;
    telemetryStrip = `
      <div class="sub-box" style="flex-direction:row;align-items:center;gap:10px;">
        ${renderRadialGaugeSvg(rem, 42)}
        <div style="flex:1;min-width:0;">
          <div><strong>${esc(planTier)}</strong> · ${esc(statusTxt)}</div>
          <div class="section-sub">Multi-Slot <strong>${esc(cfg.maxConcurrent || 2)}x</strong> · 1M ctx · <code>--auto</code> · <code>acp</code> · <code>web / rc</code> · K3.1 Pro</div>
          <div class="section-sub">Токены: сегодня <strong>${fmtCompact(wToday)}</strong> · всего <strong>${fmtCompact(wAll)}</strong>${(convs + sess) > 0 ? ` · Сессий/диалогов: <strong>${sess}/${convs}</strong>` : ''}</div>
        </div>
      </div>`;
  } else if (p.providerId === 'grok-bot') {
    const q = provUsage?.quota || p.quota || null;
    const wToday = provUsage?.windows?.today?.totalTokens || 0;
    const wAll = provUsage?.windows?.allTime?.totalTokens || 0;
    const cacheHit = provUsage?.windows?.allTime?.cacheHitPercent;
    const recUsd = provUsage?.windows?.allTime?.recordedCostUsd || 0;
    const sessCount = provUsage?.scannedFiles || 0;
    const desktopVer = p.grokMeta?.desktopVersion || '1.9.0';
    const desktopTxt = p.grokMeta?.desktopSignedIn
      ? `Desktop ${desktopVer} · Вход выполнен${p.grokMeta?.daemonServing ? ' (Daemon)' : ''}`
      : 'Desktop оффлайн';
    const cliHtml = p.grokMeta?.cliLoggedIn
      ? esc(`CLI ${p.grokMeta?.cliSemver || 'ready'}`)
      : 'CLI: нужен <code>grok login</code>';
    telemetryStrip = `
      <div class="sub-box">
        <div><strong>${esc(q?.planTier || `Grok Bot ${desktopVer}`)}</strong> · ${esc(desktopTxt)} · ${cliHtml}</div>
        <div class="section-sub">Multi-Slot <strong>${esc(cfg.maxConcurrent || 2)}x</strong> · 256K–500K ctx · <code>--reasoning-effort</code> · <code>--worktree</code> · <code>responses</code></div>
        <div class="section-sub">Токены: сегодня <strong>${fmtCompact(wToday)}</strong> · всего <strong>${fmtCompact(wAll)}</strong>${sessCount > 0 ? ` · Сессий: <strong>${sessCount}</strong>` : ''}${Number.isFinite(cacheHit) && cacheHit > 0 ? ` · KV Hit <strong>${cacheHit}%</strong>` : ''}${recUsd > 0 ? ` · <strong>${fmtUsd(recUsd)}</strong>` : ''}</div>
      </div>`;
  } else if (p.providerId === 'deepseek-harness') {
    const wToday = provUsage?.windows?.today?.totalTokens || 0;
    const wAll = provUsage?.windows?.allTime?.totalTokens || 0;
    const cacheHit = provUsage?.windows?.allTime?.cacheHitPercent;
    const estUsd = provUsage?.windows?.allTime?.estimatedApiCostUsd || 0;
    const sessCount = provUsage?.scannedFiles || 0;
    const desktopVer = p.dshMeta?.desktopVersion || '0.2.2-rc.5';
    const desktopTxt = p.dshMeta?.hasPlatformGrant
      ? `Desktop ${desktopVer} · Platform Grant`
      : (p.dshMeta?.desktopInstalled ? `Desktop ${desktopVer}` : 'Desktop не найден');
    const cliTxt = p.dshMeta?.cliInstalled
      ? (p.dshMeta?.apiKeyValid ? `CLI dsh ${p.dshMeta?.cliSemver || 'ready'}` : `CLI dsh ${p.dshMeta?.cliSemver || ''} (нужен валидный DEEPSEEK_API_KEY)`)
      : 'CLI не найден';
    telemetryStrip = `
      <div class="sub-box">
        <div><strong>DeepSeek Harness ${esc(desktopVer)}</strong> · ${esc(desktopTxt)} · ${esc(cliTxt)}</div>
        <div class="section-sub">Multi-Slot <strong>${esc(cfg.maxConcurrent || 2)}x</strong> · 1M ctx · 256K out · Disk KV <strong>90%</strong> · <code>--profile headless</code></div>
        <div class="section-sub">Токены (.zstd): сегодня <strong>${fmtCompact(wToday)}</strong> · всего <strong>${fmtCompact(wAll)}</strong>${sessCount > 0 ? ` · Сессий: <strong>${sessCount}</strong>` : ''}${Number.isFinite(cacheHit) && cacheHit > 0 ? ` · KV Hit <strong>${cacheHit}%</strong>` : ''}${estUsd > 0 ? ` · API экв. <strong>${fmtUsd(estUsd)}</strong>` : ''}</div>
      </div>`;
  } else if (p.providerId === 'cursor') {
    const q = provUsage?.quota || p.quota || null;
    const wToday = provUsage?.windows?.today?.totalTokens || 0;
    const wAll = provUsage?.windows?.allTime?.totalTokens || 0;
    const sessCount = provUsage?.scannedFiles || 0;
    const hashesCount = provUsage?.aiCodeHashes || 0;
    const ideVer = p.cursorMeta?.ideVersion || '3.29.15';
    const ideTxt = p.cursorMeta?.hasIdeToken
      ? `IDE ${ideVer} · ${p.cursorMeta?.email || 'вход выполнен'}`
      : `IDE ${ideVer} (требуется вход)`;
    const cliTxt = p.cursorMeta?.agentCliInstalled
      ? (p.cursorMeta?.cliLoggedIn ? `CLI ${p.cursorMeta?.agentCliVersion || 'ready'}` : `CLI ${p.cursorMeta?.agentCliVersion || ''} (нужен agent login)`)
      : 'CLI не установлен';
    telemetryStrip = `
      <div class="sub-box">
        <div><strong>${esc(q?.planTier || 'Cursor Hobby')}</strong> · ${esc(ideTxt)} · ${esc(cliTxt)}</div>
        <div class="section-sub">Multi-Slot <strong>${esc(cfg.maxConcurrent || 2)}x</strong> · 200K–1M Max · <strong>${esc(p.cursorMeta?.totalCatalogModels || models.length)}</strong> мод. · MCP <strong>${esc(p.cursorMeta?.mcpServerCount || 0)}</strong></div>
        <div class="section-sub">Токены (state.vscdb): сегодня <strong>${fmtCompact(wToday)}</strong> · всего <strong>${fmtCompact(wAll)}</strong>${sessCount > 0 ? ` · Диалогов: <strong>${sessCount}</strong>` : ''}${hashesCount > 0 ? ` · AI Hashes: <strong>${hashesCount}</strong>` : ''}</div>
      </div>`;
  } else if (arb) {
    const fpPct = arb.runsTotal > 0 ? Math.round((arb.firstPassCount / arb.runsTotal) * 100) : 0;
    telemetryStrip = `
      <div class="sub-box">
        <div class="section-sub">ARBITER: <strong>${arb.runsTotal}</strong> зап. · First-Pass <strong>${fpPct}%</strong> · Score <strong>${Math.round(arb.compositeScore)}</strong></div>
        <div class="section-sub">Токены: <strong>${fmtCompact(arb.totalTokens)}</strong> · Эффект.: <strong>${fmtUsd(arb.costUsdTotal)}</strong></div>
      </div>`;
  }

  const domainsHtml = p.scoreboard?.domains && !isExtended
    ? `<div class="domain-bars">
        ${Object.entries(p.scoreboard.domains).map(([dom, val]) => `
          <div class="domain-row">
            <span>${esc(dom)}</span>
            <div class="progress-track"><div class="progress-fill fill-ok" style="width:${Math.round(Number(val) * 100)}%"></div></div>
            <span class="mono">${Math.round(Number(val) * 100)}%</span>
          </div>`).join('')}
      </div>`
    : '';

  return `
    <div class="provider-card ${cfg.enabled ? 'enabled' : ''} ${isGreen ? 'health-green' : 'health-red'}" data-provider-card="${esc(p.providerId)}">
      <div class="provider-top">
        <div style="min-width:0;">
          <div class="provider-name" style="display:flex;align-items:center;gap:7px;">
            <span class="status-lamp ${isGreen ? 'lamp-green' : 'lamp-red'}" title="${esc(health.reason)}"></span>
            <span>${esc(p.displayName)}</span>
          </div>
          <div class="provider-meta">
            <span class="pill ${isGreen ? 'pill-ok' : 'pill-danger'}">${isGreen ? '🟢 Готов' : `🔴 ${esc(health.label)}`}</span>
            ${renderStatusPill(p.authStatus)}
            <span class="pill">${esc(p.vendor)}</span>
            <span class="pill">${models.length} мод.</span>
            ${freeModels.length > 0 ? `<span class="pill pill-free" title="Бесплатные модели этого ИИ">★ ${freeModels.length} FREE</span>` : ''}
          </div>
        </div>
        <div class="inline-actions" style="flex-shrink:0;">
          <button type="button"
            class="power-toggle ${cfg.enabled ? 'on' : 'off'}"
            data-action="toggle-provider-enabled"
            data-provider="${esc(p.providerId)}"
            data-next-enabled="${cfg.enabled ? 'false' : 'true'}"
            title="Мгновенное включение/выключение ИИ из параллельного запуска">
            ${cfg.enabled ? '🟢 Вкл' : '🔴 Выкл'}
          </button>
          <input type="checkbox" data-field="enabled" ${cfg.enabled ? 'checked' : ''} style="display:none;" />
          ${p.group === 'custom' ? `<button class="btn btn-sm btn-danger" data-action="remove-provider" data-provider="${esc(p.providerId)}">✕</button>` : ''}
        </div>
      </div>

      <div class="health-reason-bar ${isGreen ? 'green' : 'red'}">
        <span>${isGreen ? '✓' : '⚠'}</span>
        <span>${esc(health.reason)}</span>
      </div>

      ${telemetryStrip}
      ${cacheStripHtml}

      <div class="inline-actions" style="justify-content:space-between;">
        <span style="font-size:11px;font-weight:600;color:var(--fg-2);">Канал работы</span>
        <div class="channel-seg">
          ${channels.map((ch) => `
            <button type="button"
              class="channel-btn ${activeChannel === ch ? 'active' : ''}"
              data-action="set-channel"
              data-provider="${esc(p.providerId)}"
              data-channel="${esc(ch)}">${esc(ch)}</button>
          `).join('')}
        </div>
        <input type="hidden" data-field="channel" value="${esc(activeChannel)}" />
      </div>

      ${activeChannel === 'API' ? `
        <div class="sub-box">
          <label class="inline-actions" style="font-size:11.5px;cursor:pointer;">
            <input type="checkbox" data-field="apiConfigured" ${cfg.apiConfigured || p.apiKeyDetected ? 'checked' : ''} />
            <span>API-ключ настроен (ZDR / Env Vault)</span>
          </label>
          <div class="section-sub mono">Env: ${esc((p.apiEnvHints || ['API_KEY']).join(', '))}${p.apiKeyDetected ? ' (обнаружен в окружении)' : ''}</div>
        </div>` : `<input type="hidden" data-field="apiConfigured" value="${cfg.apiConfigured ? '1' : ''}" />`}

      ${!isExtended ? `
        <div class="sub-box">
          <label class="inline-actions" style="font-size:11.5px;cursor:pointer;">
            <input type="checkbox" data-field="leadWriteCapable" ${cfg.leadWriteCapable !== false ? 'checked' : ''} />
            <span><strong>Lead может писать код (LEAD_HYBRID)</strong></span>
          </label>
          <div class="section-sub">Изолированный write_set + обязательный Cross-Vendor Review другого ИИ.</div>
        </div>` : `<input type="hidden" data-field="leadWriteCapable" value="${cfg.leadWriteCapable ? '1' : ''}" />`}

      <div class="field">
        <div class="inline-actions" style="justify-content:space-between;">
          <label class="inline-actions" style="gap:6px;">
            <span>Модель</span>
            <span class="pill pill-free" data-free-selected-badge style="${selectedIsFree ? '' : 'display:none;'}">★ FREE</span>
          </label>
          ${p.providerId === 'codex' ? `<label style="font-size:11px;display:flex;gap:4px;align-items:center;cursor:pointer;"><input type="checkbox" data-action="toggle-hidden-codex" ${state.showHiddenCodex ? 'checked' : ''} /> Скрытые</label>` : ''}
        </div>
        <select class="select ${selectedIsFree ? 'select-free' : ''}" data-field="model">
          ${models.map((m) => {
            const qTxt = m.quotaInfo ? ` [${m.quotaInfo.remainingPercent}%]` : (m.contextWindow ? ` [${fmtCompact(m.contextWindow)}]` : '');
            const free = isFreeModel(m);
            const optText = `${free ? '★ FREE · ' : ''}${m.label || m.id || 'default'}${qTxt}`;
            return `<option value="${esc(m.id)}" ${free ? 'class="model-opt-free" data-free="1"' : ''} ${m.id === cfg.model ? 'selected' : ''}>${esc(optText)}</option>`;
          }).join('')}
        </select>
        ${freeModels.length > 0 ? `
          <div class="free-quick-row">
            ${freeModels.map((m) => `
              <button type="button"
                class="free-chip-btn ${m.id === cfg.model ? 'active' : ''}"
                data-action="pick-free-model"
                data-provider="${esc(p.providerId)}"
                data-model="${esc(m.id)}"
                title="${esc(m.label || m.id)}">★ ${esc(formatFreeChipLabel(m))}</button>
            `).join('')}
          </div>` : ''}
      </div>

      <div class="inline-actions">
        <input class="input" style="flex:1;" placeholder="Новый slug модели..." data-field="newCustomModel" />
        <button class="btn btn-sm" data-action="add-custom-model" data-provider="${esc(p.providerId)}">+ Модель</button>
      </div>

      ${effortChoices.length > 0 ? `
        <div class="field">
          <label>Reasoning Effort</label>
          <div class="seg-group">
            <button type="button" class="seg-btn ${!cfg.reasoningEffort ? 'active' : ''}" data-action="set-effort" data-provider="${esc(p.providerId)}" data-effort="">default</button>
            ${effortChoices.map((ef) => `
              <button type="button" class="seg-btn ${cfg.reasoningEffort === ef ? 'active' : ''}" data-action="set-effort" data-provider="${esc(p.providerId)}" data-effort="${esc(ef)}">${esc(ef)}</button>
            `).join('')}
          </div>
          <input type="hidden" data-field="reasoningEffort" value="${esc(cfg.reasoningEffort || '')}" />
        </div>` : '<input type="hidden" data-field="reasoningEffort" value="" />'}

      <div class="field-row">
        ${p.supportsFallbackModel ? `
          <div class="field">
            <label>Fallback Model</label>
            <input class="input" data-field="fallbackModel" value="${esc(cfg.fallbackModel || '')}" placeholder="haiku" />
          </div>` : ''}
        ${p.supportsProfile ? `
          <div class="field">
            <label>Profile (-p)</label>
            <input class="input" data-field="profile" value="${esc(cfg.profile || '')}" placeholder="опционально" />
          </div>` : ''}
        <div class="field">
          <label>Max Conc.</label>
          <input class="input" type="number" min="1" max="8" data-field="maxConcurrent" value="${esc(cfg.maxConcurrent || 1)}" />
        </div>
        <div class="field">
          <label>Timeout (м)</label>
          <input class="input" type="number" min="5" max="120" data-field="timeoutMinutes" value="${esc(cfg.timeoutMinutes || 25)}" />
        </div>
      </div>

      ${isExtended ? `
        <div class="field-row">
          <div class="field">
            <label>Режим запуска</label>
            <select class="select" data-field="executionMode">
              <option value="cli_headless" ${cfg.executionMode === 'cli_headless' ? 'selected' : ''}>CLI Headless</option>
              <option value="relay_workbench" ${cfg.executionMode === 'relay_workbench' ? 'selected' : ''}>IDE Relay Workbench</option>
            </select>
          </div>
          <div class="field">
            <label>CLI команда</label>
            <input class="input" data-field="command" value="${esc(cfg.command || p.defaultCommand || '')}" placeholder="binary" />
          </div>
        </div>` : ''}

      ${domainsHtml}

      <div class="inline-actions" style="justify-content:space-between;margin-top:auto;">
        <div class="section-sub">
          ${p.scoreboard?.cooldownUntilUtc
            ? `Cooldown до ${esc(p.scoreboard.cooldownUntilUtc)}`
            : `Усилие: <strong>${esc(cfg.reasoningEffort || 'default')}</strong> · CLI: <strong>${esc(p.cliVersion)}</strong> ${renderCliFreshnessPill(p.cliFreshness)}${p.cliFreshness?.lastCheckedUtc ? ` · ${esc(formatCheckTimestamp(p.cliFreshness.lastCheckedUtc))}` : ''}`}
        </div>
        <div class="inline-actions">
          ${p.scoreboard?.cooldownUntilUtc ? `<button class="btn btn-sm btn-warn" data-action="clear-cooldown" data-provider="${esc(p.providerId)}">Сброс Cooldown</button>` : ''}
          <button class="btn btn-sm btn-primary" data-action="save-provider" data-provider="${esc(p.providerId)}">Сохранить</button>
        </div>
      </div>
    </div>
  `;
}

registerView({
  id: 'mission-control',
  render(state) {
    const d = state.dashboard;
    const mc = d.summaries['mission-control'] || {};
    const usage = d.summaries['usage-economics'] || {};
    const queue = d.summaries['queue-workbenches'] || {};
    const prs = d.summaries['pr-release-gate'] || {};
    const backups = d.summaries['backup-handover'] || {};

    const activeJobs = mc.activeJobs || [];
    const extProcs = mc.externalProcesses || [];
    const activeTotal = activeJobs.length + extProcs.length;

    const agQuota = usage.byProvider?.antigravity?.quota?.lowestQuotaPercent;
    const codexRem = usage.byProvider?.codex?.quota?.primary?.remainingPercent;
    const totToday = usage.totals?.today || {};
    const totMonth = usage.totals?.month || {};
    const tc = usage.tokenCraft || {};
    const volume = craftVolume(tc);
    const tickets = queue.tickets || [];
    const reviewCount = tickets.filter((t) => t.status === 'READY_FOR_CROSS_VENDOR_REVIEW').length;
    const latestZip = backups.archives?.[0];

    const alertsHtml = (d.alerts || []).length > 0
      ? `<div class="alert-list">${d.alerts.map((a) => `
          <div class="alert-item ${a.severity === 'danger' ? 'alert-danger' : 'alert-warn'}">
            <div><strong>${esc(a.title)}</strong> — <span class="section-sub">${esc(a.message)}</span></div>
            <span class="pill">${esc(a.code)}</span>
          </div>`).join('')}</div>`
      : `<div class="section-sub">Критических предупреждений, коллизий и просадок квот не обнаружено.</div>`;

    const jobsRows = activeJobs.length > 0
      ? `<div class="table-wrap"><table class="cc-table">
          <thead><tr><th>Job ID</th><th>Тип / Тикет</th><th>Агент / Модель</th><th>Время</th><th>Статус</th><th>Действия</th></tr></thead>
          <tbody>
            ${activeJobs.map((j) => `
              <tr>
                <td class="mono">${esc(j.jobId)}</td>
                <td><strong>${esc(j.kind)}</strong> · ${esc(j.ticketId)}</td>
                <td>${esc(j.agent)} <span class="section-sub">(${esc(j.model || 'default')})</span></td>
                <td class="mono">${fmtElapsed(j.startedAtUtc)}</td>
                <td>${renderStatusPill(j.status)}</td>
                <td class="inline-actions">
                  <button class="btn btn-sm" data-action="view-job-log" data-job="${esc(j.jobId)}">Лог</button>
                  <button class="btn btn-sm btn-danger" data-action="stop-job" data-job="${esc(j.jobId)}">Стоп</button>
                </td>
              </tr>`).join('')}
          </tbody>
        </table></div>`
      : `<div class="section-sub">Управляемых фоновых джобов сейчас не запущено.</div>`;

    const doctor = mc.lastDoctor;
    const doctorHtml = doctor
      ? `<div class="alert-list" style="margin-top:8px;">
          ${(doctor.checks || []).map((c) => `
            <div class="alert-item">
              <div><strong>${esc(c.label)}</strong><div class="section-sub">${esc(c.detail)}</div></div>
              ${c.ok ? '<span class="pill pill-ok">OK</span>' : '<span class="pill pill-danger">FAIL</span>'}
            </div>`).join('')}
        </div>`
      : '';

    return `
      <div class="kpi-grid">
        <div class="kpi-card">
          <div class="kpi-label"><span>Активные воркеры</span><span class="pill pill-info">LIVE</span></div>
          <div class="kpi-value">${activeTotal}</div>
          <div class="kpi-sub">Управляемых: ${activeJobs.length} · Внешних CLI: ${extProcs.length}</div>
        </div>
        <div class="kpi-card interactive" data-action="switch-tab" data-tab="usage-economics">
          <div class="kpi-label"><span>Токены сегодня / 30д</span></div>
          <div class="kpi-value">${fmtCompact(totToday.totalTokens)} <span class="section-sub">/ ${fmtCompact(totMonth.totalTokens)}</span></div>
          <div class="kpi-sub">Оценка: ${fmtUsd(totToday.estimatedApiCostUsd)} / ${fmtUsd(totMonth.estimatedApiCostUsd)} · Кэш сберёг ${fmtUsd(totMonth.cacheSavingsUsd)}</div>
        </div>
        <div class="kpi-card interactive" data-action="switch-tab" data-tab="usage-economics">
          <div class="kpi-label"><span>Token Craft (Сжатие)</span><span class="pill ${volume.reduction ? 'pill-ok' : ''}">${tc.available && tc.runs > 0 ? esc(volume.percent) : '—'}</span></div>
          <div class="kpi-value">${tc.available && tc.runs > 0 ? `${craftCount(tc.rawTokens, fmtCompact)} → ${craftCount(tc.compactTokens, fmtCompact)}` : '—'}</div>
          <div class="kpi-sub">${tc.available && tc.runs > 0 ? `Локальный объём: ${esc(volume.count)} ток. · ${esc(tc.runs)} зап. · ${esc(volume.cost)} (${esc(volume.assumption)}, не списание)` : esc(craftIssue(tc) || (tc.available ? 'Запусков не было.' : 'Нет данных.'))}</div>
        </div>
        <div class="kpi-card interactive" data-action="switch-tab" data-tab="usage-economics">
          <div class="kpi-label"><span>Квоты (Antigravity / Codex)</span></div>
          <div class="inline-actions" style="gap:12px;margin-top:2px;">
            ${renderRadialGaugeSvg(agQuota, 36)}
            ${renderRadialGaugeSvg(codexRem, 36)}
          </div>
          <div class="kpi-sub">Мин. модель IDE · Свободно в окне Codex</div>
        </div>
        <div class="kpi-card interactive" data-action="switch-tab" data-tab="queue-workbenches">
          <div class="kpi-label"><span>Очередь и Ревью</span></div>
          <div class="kpi-value">${reviewCount} <span class="section-sub">на ревью из ${tickets.length}</span></div>
          <div class="kpi-sub">Коллизий WriteSet: ${(queue.collisions || []).length}</div>
        </div>
        <div class="kpi-card interactive" data-action="switch-tab" data-tab="pr-release-gate">
          <div class="kpi-label"><span>GitHub PR Gate</span></div>
          <div class="kpi-value">${prs.totalReady || 0} <span class="section-sub">готовы из ${prs.totalOpen || 0}</span></div>
          <div class="kpi-sub">V2 + Knowledge_Base (CI Green & CLEAN)</div>
        </div>
        <div class="kpi-card interactive" data-action="switch-tab" data-tab="backup-handover">
          <div class="kpi-label"><span>Сохранность и Бэкапы</span></div>
          <div class="kpi-value">${(backups.archives || []).length} <span class="section-sub">арх.</span></div>
          <div class="kpi-sub">${latestZip ? esc(latestZip.name) : 'Архивы не найдены'}</div>
        </div>
      </div>

      ${renderFreeModelsRadarPanel(d.summaries['fleet-models'] || {}, state, { showFleetLink: true })}

      ${renderExceptionCockpitPanel(d, state)}

      <div class="panel">
        <div class="panel-head">
          <div class="panel-title">Оперативный пульт и системные оповещения</div>
          <div class="inline-actions">
            <button class="btn btn-primary btn-sm" data-action="run-wave" ${mc.queuePaused ? 'disabled' : ''}>▶ Запустить волну (${esc(state.selectedManifest || 'tickets-manifest.json')})</button>
            <button class="btn btn-sm" data-action="run-doctor">🩺 Doctor</button>
            <button class="btn btn-sm" data-action="probe-fleet">🔄 Опросить ИИ и квоты</button>
            <button class="btn btn-sm" data-action="open-cmdk">⌘K Быстрые команды</button>
          </div>
        </div>
        <div class="panel-body">
          ${alertsHtml}
          ${doctorHtml}
        </div>
      </div>

      <div class="panel">
        <div class="panel-head">
          <div class="panel-title">Живые процессы и воркеры</div>
          <span class="section-sub">Автоматический трекинг PID деревьев</span>
        </div>
        <div class="panel-body">
          ${jobsRows}
          ${extProcs.length > 0 ? `<div class="chips-row">${extProcs.map((p) => `<span class="pill pill-info">Внешний PID ${esc(p.pid)} · ${esc(p.name)}</span>`).join('')}</div>` : ''}
        </div>
      </div>

      ${renderProjectViewerBridgePanel(mc.projectViewer, { compact: true })}
    `;
  },
});

registerView({
  id: 'fleet-models',
  render(state) {
    const fleet = state.dashboard.summaries['fleet-models'] || {};
    const primary = fleet.primary || [];
    const extended = fleet.extended || [];
    const fs = fleet.fleetSummary || {};
    const arb = fleet.arbiterLedger || {};
    const cliFresh = fleet.cliFreshness || {};
    const pol = fleet.policies || {};
    const search = String(state.fleetSearch || '').trim().toLowerCase();

    const filteredExt = extended.filter((p) => {
      if (state.extendedFilter === 'green' && p.health?.light !== 'GREEN') return false;
      if (state.extendedFilter === 'red' && p.health?.light !== 'RED') return false;
      if (state.extendedFilter === 'enabled' && !p.config?.enabled) return false;
      if (state.extendedFilter === 'ide' && (p.config?.channel || p.defaultChannel) !== 'IDE') return false;
      if (state.extendedFilter === 'api' && (p.config?.channel || p.defaultChannel) !== 'API') return false;
      if (state.extendedFilter === 'cli' && (p.config?.channel || p.defaultChannel) !== 'CLI') return false;
      if (state.extendedFilter === 'free' && !((p.models || []).some(isFreeModel) || p.freeOffer?.available)) return false;
      if (search && !`${p.displayName} ${p.vendor} ${p.providerId}`.toLowerCase().includes(search)) return false;
      return true;
    });

    return `
      <div class="swarm-banner">
        <div>
          <div style="font-weight:700;font-size:13.5px;display:flex;align-items:center;gap:8px;">
            <span class="status-lamp ${(fs.greenReadyCount || 0) > 0 ? 'lamp-green' : 'lamp-red'}"></span>
            <span>Готовность роя ARBITER: 🟢 ${fs.greenReadyCount ?? 0} из ${fs.totalCount ?? (primary.length + extended.length)} ИИ готовы (${fs.parallelSlotsReady ?? 0} паралл. слотов)</span>
          </div>
          <div class="section-sub">Запускаются ТОЛЬКО включённые 🟢 ИИ; выключенные и 🔴 красные (без CLI/API-ключа/квоты) никогда не стартуют. Lead с LEAD_HYBRID может писать код с независимым ревью.</div>
        </div>
        <div class="inline-actions">
          <span class="pill ${arb.available ? 'pill-ok' : ''}">WAL Ledger: ${arb.available ? `${arb.tasksTotal || 0} задач · ${arb.activeRunsCount || 0} актив.` : 'Не инициализирован'}</span>
          <span class="pill ${((cliFresh.failedCount || 0) > 0 || (cliFresh.updateAvailableCount || 0) > 0) ? 'pill-warn' : 'pill-ok'}">CLI обн.: ${cliFresh.updateAvailableCount || 0}${cliFresh.failedCount ? ` · ош.: ${cliFresh.failedCount}` : ''}${cliFresh.checkedAtUtc ? ` · ${esc(formatCheckTimestamp(cliFresh.checkedAtUtc))}` : ''}</span>
          <button class="btn btn-sm" data-action="check-cli-freshness">🔍 Проверить свежесть CLI</button>
          <span class="pill pill-danger">🔴 Выкл / Проблема: ${fs.redCount ?? 0}</span>
        </div>
      </div>

      ${renderFreeModelsRadarPanel(fleet, state, { showFleetLink: false })}

      ${renderSwarmBoardPanel(fleet)}

      <div class="panel">
        <div class="panel-head">
          <div class="panel-title">Главные ИИ (Lead / Coordinator — могут сами писать код + Cross-Vendor Review)</div>
          <div class="inline-actions">
            <button class="btn btn-sm" data-action="probe-fleet">🔄 Опросить живые каталоги</button>
            <button class="btn btn-sm btn-primary" data-action="open-add-provider">+ Добавить ИИ / IDE</button>
          </div>
        </div>
        <div class="panel-body">
          <div class="cards-grid">
            ${primary.map((p) => renderProviderCard(p, state, { isExtended: false })).join('')}
          </div>
        </div>
      </div>

      <div class="panel">
        <div class="panel-head">
          <div class="panel-title">Рабочий парк ИИ и IDE (${extended.length} провайдеров)</div>
          <div class="inline-actions">
            <input class="input" style="width:170px;" id="fleet-search-input" placeholder="Фильтр по названию..." value="${esc(state.fleetSearch || '')}" />
            <button class="btn btn-sm ${state.extendedFilter === 'all' ? 'btn-primary' : ''}" data-action="filter-extended" data-filter="all">Все (${extended.length})</button>
            <button class="btn btn-sm ${state.extendedFilter === 'green' ? 'btn-primary' : ''}" data-action="filter-extended" data-filter="green">🟢 Готовы</button>
            <button class="btn btn-sm ${state.extendedFilter === 'red' ? 'btn-primary' : ''}" data-action="filter-extended" data-filter="red">🔴 Проблема/Выкл</button>
            <button class="btn btn-sm ${state.extendedFilter === 'ide' ? 'btn-primary' : ''}" data-action="filter-extended" data-filter="ide">IDE</button>
            <button class="btn btn-sm ${state.extendedFilter === 'api' ? 'btn-primary' : ''}" data-action="filter-extended" data-filter="api">API</button>
            <button class="btn btn-sm ${state.extendedFilter === 'cli' ? 'btn-primary' : ''}" data-action="filter-extended" data-filter="cli">CLI</button>
            <button class="btn btn-sm ${state.extendedFilter === 'free' ? 'btn-primary' : ''}" data-action="filter-extended" data-filter="free">★ FREE</button>
          </div>
        </div>
        <div class="panel-body">
          <div class="cards-grid-compact">
            ${filteredExt.map((p) => renderProviderCard(p, state, { isExtended: true })).join('')}
          </div>
        </div>
      </div>

      <div class="panel">
        <div class="panel-head">
          <div class="panel-title">Маршрутизация, Параллелизм и Защитные Правила (Guardrails)</div>
          <button class="btn btn-sm btn-primary" data-action="save-policies">Сохранить политики</button>
        </div>
        <div class="panel-body">
          <div class="field-row">
            <label class="inline-actions" style="cursor:pointer;">
              <input type="checkbox" id="pol-cross-vendor" ${pol.crossVendorRequired ? 'checked' : ''} />
              <span>Строгий Cross-Vendor Review (вендор ревью ≠ вендор кода, в т.ч. для Lead)</span>
            </label>
            <label class="inline-actions" style="cursor:pointer;">
              <input type="checkbox" id="pol-failover" ${pol.enableFailover ? 'checked' : ''} />
              <span>Авто-Failover на следующий 🟢 ИИ при падении / таймауте</span>
            </label>
          </div>
          <div class="field-row">
            <div class="field"><label>Max Parallel Wave (до 32)</label><input class="input" type="number" id="pol-max-parallel" min="1" max="32" value="${esc(pol.maxParallelWave || 3)}" /></div>
            <div class="field"><label>Таймаут по умолчанию (мин)</label><input class="input" type="number" id="pol-timeout" min="5" max="120" value="${esc(pol.defaultTimeoutMinutes || 25)}" /></div>
            <div class="field"><label>Попыток по умолчанию</label><input class="input" type="number" id="pol-attempts" min="1" max="5" value="${esc(pol.defaultMaxAttempts || 2)}" /></div>
            <div class="field"><label>Порядок Failover</label><input class="input" id="pol-failover-order" value="${esc((pol.failoverOrder || []).join(', '))}" /></div>
          </div>
          <div>
            <div class="section-sub" style="margin-bottom:6px;">Замок CTRL-03 (неизменяемая защита Control Plane — внешним воркбенчам запрещено):</div>
            <div class="chips-row">${(pol.ctrl03ProtectedPaths || []).map((cp) => `<span class="chip-path">🔒 ${esc(cp)}</span>`).join('')}</div>
          </div>
        </div>
      </div>
    `;
  },
});

function tokenCraftInstant(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|\+00:00)$/.test(value)) return NaN;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 19) === value.slice(0, 19) ? time : NaN;
}

function craftIssue(tc) {
  switch (tc?.sourceState) {
    case 'missing': return 'Локальный источник не найден.';
    case 'unsupported': return 'Формат источника не поддерживается.';
    case 'unreadable': return 'Не удалось прочитать источник.';
    case 'incomplete': return 'Данные о числе токенов неполны.';
    default: return '';
  }
}

function craftCount(value, format) {
  return Number.isSafeInteger(value) && value >= 0 ? format(value) : '—';
}

function craftVolume(p) {
  const change = tokenCraftChange(p);
  const delta = change.deltaTokens;
  const sign = value => value < 0 ? '−' : value > 0 ? '+' : '';
  const usd = value => '$' + Math.abs(value).toLocaleString('en-US', { maximumSignificantDigits: 8 });
  const price = change.usdPer1MTokens;
  const amount = change.estimatedUsdDelta;
  return {
    count: delta === null ? '—' : sign(delta) + fmtNum(Math.abs(delta)),
    percent: tokenCraftPercent(change),
    kind: delta === null ? 'Нет данных' : delta < 0 ? 'Сокращение' : delta > 0 ? 'Рост' : 'Без изменений',
    reduction: change.deltaPercent < 0 ? -change.deltaPercent : 0,
    cost: amount === null ? '—' : sign(amount) + usd(amount),
    assumption: price === null ? 'Тариф не указан' : 'Допущение: ' + usd(price) + ' за 1 млн токенов',
  };
}

function craftRowChange(row) {
  const change = craftVolume(row);
  return esc(change.percent + ' (' + change.count + ')');
}

function clampUiK(val, fallback) {
  const k = Math.round(Number(val) / 1000);
  return Number.isFinite(k) && k > 0 ? Math.max(50, Math.min(900, k)) : fallback;
}

function renderTokenCraftGuardSubpanel(guardConfig) {
  const g = guardConfig && typeof guardConfig === 'object' ? guardConfig : {};
  const warn1K = clampUiK(g.warnThresholds?.[0] ?? 120_000, 120);
  const warn2K = clampUiK(g.warnThresholds?.[1] ?? 150_000, 150);
  const stopK = clampUiK(g.hardStopThreshold ?? 200_000, 200);
  const handoffK = clampUiK(g.autoHandoffThreshold ?? 150_000, 150);
  const activeMode = ['off', 'banner', 'hard_stop', 'auto_handoff'].includes(g.mode) ? g.mode : 'banner';
  const guardModes = [
    { id: 'off', label: 'Выкл' },
    { id: 'banner', label: 'Ур. 1: Баннеры' },
    { id: 'hard_stop', label: 'Ур. 2: Авто-стоп' },
    { id: 'auto_handoff', label: 'Ур. 3: Авто-переезд' },
  ];
  return `
        <div class="sub-box" id="token-craft-guard-panel" style="margin-top:10px;">
          <div class="inline-actions" style="justify-content:space-between;flex-wrap:wrap;gap:8px;margin-bottom:8px;">
            <div>
              <strong>🛡 Авто-защита контекста и KV-кэша (Live Hooks)</strong>
              <span class="pill pill-info">${esc(activeMode)}</span>
            </div>
            <div class="inline-actions" style="flex-wrap:wrap;gap:6px;">
              ${guardModes.map((m) => `<button type="button" class="btn btn-sm ${activeMode === m.id ? 'btn-primary' : ''}" data-action="set-tc-guard-mode" data-mode="${esc(m.id)}">${esc(m.label)}</button>`).join('')}
            </div>
          </div>
          <div class="field-row" style="gap:12px;margin-bottom:8px;flex-wrap:wrap;">
            <label class="inline-actions" style="cursor:pointer;"><input type="checkbox" id="tcg-block-waits" ${g.blockLongWaits !== false ? 'checked' : ''} /><span>Блок длинных ожиданий (&gt;3м при &gt;=150K)</span></label>
            <label class="inline-actions" style="cursor:pointer;"><input type="checkbox" id="tcg-idle-ttl" ${g.warnIdleTtl !== false ? 'checked' : ''} /><span>Предупр. о паузах TTL (&gt;3м)</span></label>
            <label class="inline-actions" style="cursor:pointer;"><input type="checkbox" id="tcg-model-switch" ${g.warnModelSwitch !== false ? 'checked' : ''} /><span>Предупр. о смене модели (&gt;=150K)</span></label>
            <label class="inline-actions" style="cursor:pointer;"><input type="checkbox" id="tcg-auto-wrap" ${g.autoWrapNoisyCommands ? 'checked' : ''} /><span>Авто-сжатие шумных команд (tc run)</span></label>
          </div>
          <div class="field-row" style="gap:8px;align-items:flex-end;flex-wrap:wrap;">
            <div class="field"><label>Баннер 1 (K)</label><input class="input" type="number" id="tcg-warn1" min="50" max="900" value="${esc(warn1K)}" style="width:90px;" /></div>
            <div class="field"><label>Баннер 2 (K)</label><input class="input" type="number" id="tcg-warn2" min="50" max="900" value="${esc(warn2K)}" style="width:90px;" /></div>
            <div class="field"><label>Авто-стоп (K)</label><input class="input" type="number" id="tcg-stop" min="50" max="900" value="${esc(stopK)}" style="width:95px;" /></div>
            <div class="field"><label>Авто-переезд (K)</label><input class="input" type="number" id="tcg-handoff" min="50" max="900" value="${esc(handoffK)}" style="width:105px;" /></div>
            <button type="button" class="btn btn-sm btn-primary" data-action="save-tc-guard">Сохранить настройки</button>
          </div>
        </div>`;
}

export function renderTokenCraftSummaryPanel(usage = {}, state = {}) {
  const tc = usage?.tokenCraft || {};
  const checked = tc.checkedAtUtc ? 'Проверено: ' + formatCheckTimestamp(tc.checkedAtUtc) : 'Время проверки неизвестно';
  const periodLabels = {
    today: 'Сегодня (UTC)',
    week: 'Неделя (7 дн.)',
    month: 'Месяц (30 дн.)',
    allTime: 'Всё время',
  };
  const requested = state.usagePeriod || 'allTime';
  const known = Object.hasOwn(periodLabels, requested);
  const periodLabel = known ? periodLabels[requested] : 'Неизвестный период';
  // Only a legacy all-time snapshot has counters outside the periods map.
  const p = tc.periods ? tc.periods[requested] : requested === 'allTime' ? tc : null;
  // Availability at the top level describes all time. A complete recent
  // window can still be used when an older pair lacks a measurement.
  const usableSource = tc.available !== false || (tc.sourceState === 'incomplete' && p?.available === true);
  const available = known && usableSource && p?.available !== false
    && Number.isSafeInteger(p?.runs) && p.runs >= 0;
  if (!available || p.runs === 0) {
    return `
      <div class="panel" id="token-craft-summary-panel">
        <div class="panel-head">
          <div class="panel-title">✂ Token Craft <span class="pill pill-info">${esc(periodLabel)}</span></div>
          ${available ? '<span class="pill">0 зап.</span>' : ''}
        </div>
        <div class="panel-body">${available ? 'За этот период запусков не было.' : 'Данные за этот период недоступны.'}
          ${!available ? esc(craftIssue(tc)) : ''}
          <div class="section-sub">${esc(checked)}</div>
          ${renderTokenCraftGuardSubpanel(tc.guardConfig)}
        </div>
      </div>`;
  }
  const volume = craftVolume(p);
  // Aggregate and recent rows may come from different reads. A count alone
  // cannot prove that a particular run belongs to the selected window.
  const from = requested === 'allTime' ? -Infinity : tokenCraftInstant(tc.periodStartsUtc?.[requested]);
  const until = tokenCraftInstant(tc.asOfUtc);
  const inPeriod = value => {
    const time = tokenCraftInstant(value);
    return time >= from && time <= until;
  };
  const recent = Array.isArray(tc.recentRuns)
    ? tc.recentRuns.filter(row => inPeriod(row?.createdAtUtc)).slice(0, Math.min(5, p.runs))
    : [];

  return `
    <div class="panel" id="token-craft-summary-panel">
      <div class="panel-head">
        <div>
          <div class="panel-title" style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <span>✂ Token Craft · объём локального вывода</span>
            <span class="pill ${volume.reduction ? 'pill-ok' : ''}">${esc(volume.percent)}</span>
            <span class="pill pill-info">${esc(periodLabel)}</span>
            <span class="pill">${esc(p.runs || 0)} зап.</span>
          </div>
          <div class="section-sub">Оценка числа токенов до и после обработки. Отправка провайдеру не подтверждена.</div>
          <div class="section-sub">${esc(checked)}</div>
        </div>
        <div class="inline-actions">
          ${inPeriod(tc.lastRunAtUtc) ? `<span class="section-sub">Последний запуск: ${esc(formatCheckTimestamp(tc.lastRunAtUtc))}</span>` : ''}
        </div>
      </div>
      <div class="panel-body">
        ${Object.keys(tc.byKind || {}).length > 0 ? `
          <div class="inline-actions" style="flex-wrap:wrap;gap:6px;margin-bottom:8px;">
            ${Object.entries(tc.byKind).map(([kind, stats]) => `<span class="pill">${esc(kind)}: ${esc(stats.runs || 0)}</span>`).join('')}
          </div>` : ''}
        <div class="kpi-grid">
          <div class="kpi-card">
            <div class="kpi-label"><span>Должно было быть без сжатия</span><span class="pill">Оценка</span></div>
            <div class="kpi-value">${craftCount(p.rawTokens, fmtNum)} <span class="section-sub">ток.</span></div>
            <div class="kpi-sub">${craftCount(p.rawBytes, fmtCompact)} B исходного вывода</div>
          </div>
          <div class="kpi-card">
            <div class="kpi-label"><span>Стало после обработки</span><span class="pill pill-info">Локально</span></div>
            <div class="kpi-value">${craftCount(p.compactTokens, fmtNum)} <span class="section-sub">ток.</span></div>
            <div class="kpi-sub">${craftCount(p.compactBytes, fmtCompact)} B обработанного вывода</div>
          </div>
          <div class="kpi-card">
            <div class="kpi-label"><span>Изменение объёма</span><span class="pill">${esc(volume.kind)}</span></div>
            <div class="kpi-value">${esc(volume.percent)}</div>
            <div class="kpi-sub"><strong>${esc(volume.count)}</strong> ток.</div>
          </div>
          <div class="kpi-card">
            <div class="kpi-label"><span>Оценка разницы в цене</span></div>
            <div class="kpi-value">${esc(volume.cost)}</div>
            <div class="kpi-sub">${esc(volume.assumption)} · не списание</div>
          </div>
        </div>
        <div class="sub-box" style="margin-top:8px;">
          <div class="inline-actions" style="justify-content:space-between;margin-bottom:4px;">
            <span><strong>${esc(volume.kind)}</strong></span>
            <span class="mono">${craftCount(p.rawTokens, fmtCompact)} → ${craftCount(p.compactTokens, fmtCompact)} ток. (${esc(volume.percent)})</span>
          </div>
          ${volume.reduction ? `<div class="progress-track"><div class="progress-fill fill-ok" style="width:${volume.reduction}%"></div></div>` : ''}
        </div>
        ${recent.length > 0 ? `
          <div class="table-wrap" style="margin-top:8px;">
            <table class="cc-table">
              <thead><tr><th>Команда (последние)</th><th>Тип</th><th>Было</th><th>Стало</th><th>Изменение</th></tr></thead>
              <tbody>
                ${recent.map((r) => `
                  <tr>
                    <td class="mono">${esc(r.command)}</td>
                    <td><span class="pill">${esc(r.contentType)}</span></td>
                    <td class="mono">${craftCount(r.rawTokens, fmtNum)}</td>
                    <td class="mono">${craftCount(r.compactTokens, fmtNum)}</td>
                    <td class="mono">${craftRowChange(r)}</td>
                  </tr>`).join('')}
              </tbody>
            </table>
          </div>` : '<div class="section-sub">Подробности запусков за этот период недоступны.</div>'}
        ${renderTokenCraftGuardSubpanel(tc.guardConfig)}
      </div>
    </div>`;
}

export function renderAutoCalibratePanel(usage = {}) {
  const ac = usage?.autoCalibrate || {};
  const stages = ac.stages || { ACTIVE: 0, CANDIDATE: 0, QUARANTINE: 0, DEPRECATED: 0 };
  const top = Array.isArray(ac.topInstincts) ? ac.topInstincts.slice(0, 6) : [];

  return `
    <div class="panel" id="auto-calibrate-panel">
      <div class="panel-head">
        <div>
          <div class="panel-title" style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <span>🛡 Auto-Calibrate — Иммунитет и самосовершенствование</span>
            <span class="pill ${stages.ACTIVE > 0 ? 'pill-ok' : ''}">ACTIVE: ${esc(stages.ACTIVE || 0)}</span>
            <span class="pill pill-info">CANDIDATE: ${esc(stages.CANDIDATE || 0)}</span>
            <span class="pill">QUARANTINE: ${esc(stages.QUARANTINE || 0)}</span>
            ${ac.blockedCount > 0 ? `<span class="pill pill-danger">BLOCKED: ${esc(ac.blockedCount)}</span>` : ''}
            ${ac.trippedBreakersCount > 0 ? `<span class="pill pill-warn">⚠ Breakers: ${esc(ac.trippedBreakersCount)}</span>` : ''}
          </div>
          <div class="section-sub">Замкнутый цикл иммунитета (<code>ac capture → recall → lock → quarantine → Pareto eval</code>)</div>
        </div>
        <div class="inline-actions">
          ${ac.storageMode && ac.storageMode !== 'uninitialized' ? `<span class="pill">${esc(ac.storageMode)}</span>` : '<span class="pill">Ожидание ac capture</span>'}
        </div>
      </div>
      <div class="panel-body">
        <div class="kpi-grid">
          <div class="kpi-card">
            <div class="kpi-label"><span>Инстинкты (всего)</span><span class="pill">${esc(ac.avgTokenCost || 0)} ток. ср.</span></div>
            <div class="kpi-value">${fmtNum(ac.totalInstincts || 0)}</div>
            <div class="kpi-sub">ACTIVE ${esc(stages.ACTIVE || 0)} · DEPRECATED ${esc(stages.DEPRECATED || 0)}</div>
          </div>
          <div class="kpi-card">
            <div class="kpi-label"><span>Предотвращено повторов</span><span class="pill ${ac.preventionRatePct > 0 ? 'pill-ok' : ''}">${esc(ac.preventionRatePct || 0)}%</span></div>
            <div class="kpi-value" style="color:var(--ok);">${fmtNum(ac.totalPrevented || 0)}</div>
            <div class="kpi-sub">Повторы (hits): ${fmtNum(ac.totalHits || 0)}</div>
          </div>
          <div class="kpi-card">
            <div class="kpi-label"><span>Ложные срабатывания</span><span class="pill ${ac.falsePositiveRatePct > 10 ? 'pill-warn' : ''}">${esc(ac.falsePositiveRatePct || 0)}%</span></div>
            <div class="kpi-value">${fmtNum(ac.totalFalsePositives || 0)}</div>
            <div class="kpi-sub">Порог отката (ratchet): авто-демоут</div>
          </div>
          <div class="kpi-card">
            <div class="kpi-label"><span>2-Attempt Breakers</span><span class="pill ${ac.trippedBreakersCount > 0 ? 'pill-warn' : 'pill-ok'}">${ac.trippedBreakersCount > 0 ? 'TRIPPED' : 'READY'}</span></div>
            <div class="kpi-value">${fmtNum(ac.trippedBreakersCount || 0)}</div>
            <div class="kpi-sub">Эскалация после 2 неудачных попыток</div>
          </div>
        </div>
        ${top.length > 0 ? `
          <div class="table-wrap" style="margin-top:8px;">
            <table class="cc-table">
              <thead><tr><th>ID / Fingerprint</th><th>Стадия</th><th>Conf</th><th>Prev / Hits</th><th>Защитный guard</th></tr></thead>
              <tbody>
                ${top.map((t) => `
                  <tr>
                    <td class="mono">${esc(t.id)} <span class="section-sub">${esc(t.fingerprint)}</span></td>
                    <td><span class="pill ${t.stage === 'ACTIVE' ? 'pill-ok' : 'pill-info'}">${esc(t.stage)}</span></td>
                    <td class="mono">${esc(t.confidence)}</td>
                    <td class="mono">${esc(t.preventedCount)} / ${esc(t.hits)}</td>
                    <td>${esc(t.guard)}</td>
                  </tr>`).join('')}
              </tbody>
            </table>
          </div>` : ''}
      </div>
    </div>`;
}

export function renderCacheIntelligencePanel(usage = {}, state = {}) {
  const curPeriod = state.usagePeriod || 'allTime';
  const ca = usage?.cacheAnalytics || {};
  const totAll = ca.totals?.[curPeriod] || ca.totals?.allTime || {
    totalPromptTokens: 0,
    cachedInputTokens: 0,
    uncachedInputTokens: 0,
    cacheWriteTokens: 0,
    cacheHitPercent: 0,
    providerCacheSavingsUsd: 0,
    localCasTokensSaved: 0,
    compressionTokensSaved: 0,
    localSavingsUsd: 0,
    totalTokensSaved: 0,
    totalSavingsUsd: 0,
    costReductionPercent: 0,
  };
  const loc = ca.localEngine || {};
  const agents = ca.byAgent || [];
  const dailySeries = usage.dailySeries || [];
  const stratLabels = {
    explicit_breakpoints: '4-Breakpoint TTL',
    implicit_sticky_key: 'Sticky prompt_cache_key',
    explicit_cached_content: 'Gemini CachedContent',
    implicit_prefix: 'Gemini Implicit Prefix',
    auto_disk_kv: 'Disk KV Prefix (64t+)',
  };

  return `
    <div class="panel cache-hero-panel" id="cache-intelligence-panel">
      <div class="panel-head">
        <div>
          <div class="panel-title" style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <span>⚡ Интеллектуальное 4-уровневое кэширование и экономия токенов</span>
            <span class="pill pill-ok">Hit Rate: ${esc(totAll.cacheHitPercent || 0)}%</span>
            <span class="pill pill-ok">Сэкономлено: ${esc(fmtUsd(totAll.totalSavingsUsd || 0))}</span>
          </div>
          <div class="section-sub">Tier 1: Стабильный префикс & Lint · Tier 2: Провайдер-директивы (4-breakpoint / prompt_cache_key / Disk KV) · Tier 3: SHA-256 CAS · Tier 4: CLI-сжатие</div>
        </div>
        <div class="inline-actions">
          <button type="button" class="btn btn-sm" data-action="run-cache-diagnostic">🧪 Тест префикса и сжатия</button>
          <button type="button" class="btn btn-sm" data-action="clear-local-cas">🧹 Сброс локального CAS</button>
        </div>
      </div>
      <div class="panel-body">
        <div class="kpi-grid">
          <div class="kpi-card">
            <div class="kpi-label"><span>Общий Cache Hit Rate</span><span class="pill">${esc(curPeriod)}</span></div>
            <div class="inline-actions" style="gap:10px;margin-top:2px;">
              ${renderRadialGaugeSvg(totAll.cacheHitPercent || 0, 44)}
              <div>
                <div class="kpi-value" style="font-size:18px;">${esc(totAll.cacheHitPercent || 0)}%</div>
                <div class="section-sub">Из ${fmtCompact(totAll.totalPromptTokens)} входных ток.</div>
              </div>
            </div>
          </div>
          <div class="kpi-card">
            <div class="kpi-label"><span>Всего закешировано</span><span class="pill pill-ok">KV + CAS + Сжатие</span></div>
            <div class="kpi-value">${fmtCompact(totAll.totalTokensSaved || 0)}</div>
            <div class="kpi-sub">KV Read: <strong>${fmtCompact(totAll.cachedInputTokens)}</strong> · CAS: <strong>${fmtCompact(totAll.localCasTokensSaved)}</strong> · Сжатие: <strong>${fmtCompact(totAll.compressionTokensSaved)}</strong></div>
          </div>
          <div class="kpi-card">
            <div class="kpi-label"><span>Общая экономия ($)</span><span class="pill pill-ok">-${esc(totAll.costReductionPercent || 0)}%</span></div>
            <div class="kpi-value" style="color:var(--ok);">${fmtUsd(totAll.totalSavingsUsd || 0)}</div>
            <div class="kpi-sub">KV провайдеров: <strong>${fmtUsd(totAll.providerCacheSavingsUsd)}</strong> · Лок. CAS/Сжатие: <strong>${fmtUsd(totAll.localSavingsUsd)}</strong></div>
          </div>
          <div class="kpi-card">
            <div class="kpi-label"><span>4-Tier Engine (CAS & Lint)</span></div>
            <div class="kpi-value">${esc(loc.entriesCount || 0)} <span class="section-sub">CAS зап.</span></div>
            <div class="kpi-sub">CAS Hits/Miss: <strong>${esc(loc.totalCasHits || 0)}/${esc(loc.totalCasMisses || 0)}</strong> · Lint: <strong>${esc(loc.prefixLintRuns || 0)}</strong></div>
          </div>
        </div>

        <div class="split-2">
          <div class="sub-box">
            <strong>Эффективность кэширования по каждому агенту ИИ</strong>
            ${renderCacheEfficiencyBarsSvg(agents, curPeriod)}
          </div>
          <div class="sub-box">
            <strong>Динамика закешированных токенов и экономии за 14 дней</strong>
            ${renderCacheSavingsTrendSvg(dailySeries)}
          </div>
        </div>

        <div class="table-wrap">
          <table class="cc-table">
            <thead>
              <tr>
                <th>Агент / ИИ</th>
                <th>Стратегия кэша</th>
                <th>Вход (всего)</th>
                <th>Закешировано</th>
                <th>Запись (Write)</th>
                <th>Hit %</th>
                <th>CAS / Сжатие</th>
                <th>Сэкономлено ($)</th>
                <th>Статус и рекомендация</th>
              </tr>
            </thead>
            <tbody>
              ${agents.length > 0 ? agents.map((a) => {
                const w = a.windows?.[curPeriod] || a.windows?.allTime || {};
                const casComp = (Number(w.casTokensSaved) || 0) + (Number(w.compressionTokensSaved) || 0);
                const badgeCls = a.healthBadge === 'OPTIMAL'
                  ? 'cache-badge-optimal'
                  : (a.healthBadge === 'GOOD' || a.healthBadge === 'LOCAL_ACTIVE' ? 'cache-badge-good' : (a.healthBadge === 'LOW_HIT' ? 'cache-badge-low' : ''));
                return `
                  <tr>
                    <td>
                      <div class="inline-actions">
                        <span class="status-lamp ${a.healthLight === 'GREEN' ? 'lamp-green' : 'lamp-red'}"></span>
                        <strong>${esc(a.displayName)}</strong>
                      </div>
                      <div class="section-sub mono">${esc(a.activeModel)} · ${esc(a.channel)}</div>
                    </td>
                    <td><span class="pill">${esc(stratLabels[a.strategy] || a.strategy)}</span></td>
                    <td class="mono">${fmtCompact(w.totalPromptTokens)}</td>
                    <td class="mono" style="color:var(--ok);font-weight:700;">${fmtCompact(w.cachedInputTokens)}</td>
                    <td class="mono">${fmtCompact(w.cacheWriteTokens)}</td>
                    <td class="mono"><strong>${esc(w.cacheHitPercent || 0)}%</strong></td>
                    <td class="mono">${fmtCompact(casComp)} <span class="section-sub">(${esc(a.localCasHits)}h)</span></td>
                    <td class="mono" style="color:var(--ok);font-weight:700;">${fmtUsd(w.totalSavingsUsd)}</td>
                    <td>
                      <span class="pill ${badgeCls}">${esc(a.healthBadge)}</span>
                      <div class="section-sub" style="margin-top:2px;">${esc(a.recommendation)}</div>
                    </td>
                  </tr>`;
              }).join('') : '<tr><td colspan="9" class="section-sub">Запустите любой агент или диагностику кэша для сбора статистики по моделям.</td></tr>'}
            </tbody>
          </table>
        </div>
      </div>
    </div>`;
}

registerView({
  id: 'usage-economics',
  render(state) {
    const usage = state.dashboard.summaries['usage-economics'] || {};
    const tot = usage.totals || {};
    const byProv = usage.byProvider || {};
    const dailySeries = usage.dailySeries || [];
    const fa = usage.fleetAnalytics || {};
    const arb = usage.arbiterLedger || {};
    const cliFresh = usage.cliFreshness || {};
    const periods = [
      { key: 'today', label: 'Сегодня' },
      { key: 'week', label: 'Неделя (7 дн.)' },
      { key: 'month', label: 'Месяц (30 дн.)' },
      { key: 'allTime', label: 'Всё время' },
    ];
    const curPeriod = state.usagePeriod || 'allTime';
    const lbMetric = state.leaderboardMetric || 'tokens';
    const ag = byProv.antigravity?.quota;
    const agModels = ag?.modelsWithQuota || [];
    const codexQ = byProv.codex?.quota;
    const models = usage.modelsBreakdown || [];
    const arbByKey = new Map((arb.telemetryRows || []).map((r) => [`${r.providerId}::${r.modelId}`, r]));

    const lbRows = fa.leaderboard || [];
    const sortKey = state.modelsSort || 'tokens';
    const mSearch = String(state.modelsSearch || '').trim().toLowerCase();
    const enrichedModels = models
      .map((m) => {
        const w = m.windows?.[curPeriod] || {};
        const a = arbByKey.get(`${m.providerId}::${m.modelId}`) || null;
        return {
          ...m,
          w,
          arb: a,
          sortTokens: Number(w.totalTokens || 0) + Number(a?.totalTokens || 0),
          sortCost: Number(w.estimatedApiCostUsd || 0) + Number(a?.costUsdTotal || 0),
          sortScore: Number(a?.compositeScore || 0),
          sortRuns: Number(a?.runsTotal || 0),
        };
      })
      .filter((m) => !mSearch || `${m.providerId} ${m.displayName} ${m.modelId}`.toLowerCase().includes(mSearch))
      .sort((a, b) => {
        if (sortKey === 'cost') return b.sortCost - a.sortCost;
        if (sortKey === 'score') return b.sortScore - a.sortScore;
        if (sortKey === 'runs') return b.sortRuns - a.sortRuns;
        return b.sortTokens - a.sortTokens;
      });

    return `
      ${renderTokenCraftSummaryPanel(usage, state)}

      ${renderAutoCalibratePanel(usage)}

      ${renderCacheIntelligencePanel(usage, state)}

      <div class="panel">
          <div class="panel-head">
          <div class="panel-title">Сводка токенов, кэша и расчётной стоимости</div>
          <div class="inline-actions">
            ${periods.map((p) => `<button class="btn btn-sm ${curPeriod === p.key ? 'btn-primary' : ''}" data-action="set-usage-period" data-period="${esc(p.key)}">${esc(p.label)}</button>`).join('')}
            <button class="btn btn-sm" data-action="check-cli-freshness">🔍 Проверить свежесть CLI</button>
            <button class="btn btn-sm" data-action="refresh-usage">🔄 Обновить метрики</button>
            <button class="btn btn-sm" data-action="export-analytics-csv">⬇ CSV</button>
            <button class="btn btn-sm" data-action="export-analytics-json">⬇ JSON</button>
          </div>
        </div>
        <div class="panel-body">
          ${usage.pricingMeta?.isTemplateEstimate || usage.pricingMeta?.referenceOnly
            ? `<div class="sub-box" style="margin-bottom:10px;border-left:3px solid var(--warn,#f59e0b);">Расчётные справочные оценки стоимости API-эквивалента (не выставленные счета${usage.pricingMeta?.verifiedOn ? `, каталог от ${esc(usage.pricingMeta.verifiedOn)}` : ''}).</div>`
            : ''}
          <div class="kpi-grid">
            ${periods.map((p) => {
              const b = tot[p.key] || {};
              return `
                <div class="kpi-card interactive ${curPeriod === p.key ? 'selected' : ''}" data-action="set-usage-period" data-period="${esc(p.key)}">
                  <div class="kpi-label"><span>${esc(p.label)}</span><span>${b.sessions || 0} сесс.</span></div>
                  <div class="kpi-value">${fmtCompact(b.totalTokens)} <span class="section-sub">ток.</span></div>
                  <div class="kpi-sub">API эквив.: <strong>${fmtUsd(b.estimatedApiCostUsd)}</strong> · Сберёг кэш (${b.cacheHitPercent || 0}%): <strong style="color:var(--ok);">${fmtUsd(b.cacheSavingsUsd)}</strong></div>
                </div>`;
            }).join('')}
          </div>

          <div class="sub-box">
            <div class="inline-actions" style="justify-content:space-between;">
              <strong>Динамика расхода токенов за последние 14 дней</strong>
              <span class="section-sub">Наведите курсор на столбец для точной стоимости и экономии кэша</span>
            </div>
            ${renderDailyChartSvg(dailySeries)}
          </div>
        </div>
      </div>

      <div class="split-2">
        <div class="panel">
          <div class="panel-head">
            <div class="panel-title">Рейтинг ИИ и моделей (SVG Leaderboard)</div>
            <div class="inline-actions">
              <button class="btn btn-sm ${lbMetric === 'tokens' ? 'btn-primary' : ''}" data-action="set-leaderboard-metric" data-metric="tokens">Токены</button>
              <button class="btn btn-sm ${lbMetric === 'cost' ? 'btn-primary' : ''}" data-action="set-leaderboard-metric" data-metric="cost">Цена $</button>
              <button class="btn btn-sm ${lbMetric === 'score' ? 'btn-primary' : ''}" data-action="set-leaderboard-metric" data-metric="score">Score</button>
              <button class="btn btn-sm ${lbMetric === 'cache' ? 'btn-primary' : ''}" data-action="set-leaderboard-metric" data-metric="cache">Кэш %</button>
              <button class="btn btn-sm ${lbMetric === 'runs' ? 'btn-primary' : ''}" data-action="set-leaderboard-metric" data-metric="runs">Запуски</button>
            </div>
          </div>
          <div class="panel-body">
            ${renderModelLeaderboardSvg(lbRows, lbMetric)}
          </div>
        </div>

        <div class="panel">
          <div class="panel-head">
            <div class="panel-title">Каналы IDE / API / CLI и ARBITER WAL Телеметрия</div>
            <span class="pill ${arb.available ? 'pill-ok' : ''}">${arb.available ? `SQLite WAL · ${arb.telemetrySummary?.totalRuns || 0} запусков` : 'Ожидание запусков ARBITER'}</span>
          </div>
          <div class="panel-body">
            ${renderChannelDonutSvg(fa.byChannel || {})}
            <div class="kpi-grid">
              <div class="kpi-card">
                <div class="kpi-label"><span>First-Pass % (ARBITER)</span></div>
                <div class="kpi-value">${arb.telemetrySummary?.totalRuns ? `${Math.round((arb.telemetrySummary.firstPassRate || 0) * 100)}%` : '—'}</div>
                <div class="kpi-sub">Успешных: ${arb.telemetrySummary?.totalSucceeded || 0} из ${arb.telemetrySummary?.totalRuns || 0}</div>
              </div>
              <div class="kpi-card">
                <div class="kpi-label"><span>🟢 / 🔴 Моделей в БД</span></div>
                <div class="kpi-value">${arb.telemetrySummary?.greenCount || 0} <span class="section-sub">/ ${arb.telemetrySummary?.redCount || 0} 🔴</span></div>
                <div class="kpi-sub">Событий hash-chain: ${arb.eventsCount || 0}</div>
              </div>
            </div>
          </div>
        </div>
      </div>

      <div class="panel">
        <div class="panel-head">
          <div class="panel-title">Матрица компетенций «Провайдер × Домен»</div>
          <span class="section-sub">Сила каждого ИИ по архитектуре, бэкенду, UI, тестам, безопасности и ревью</span>
        </div>
        <div class="panel-body">
          ${renderDomainHeatmapSvg(fa.domainMatrix || {})}
        </div>
      </div>

      <div class="split-2">
        <div class="panel">
          <div class="panel-head">
            <div class="panel-title">Antigravity — Живые квоты моделей и кредиты</div>
            <span class="pill pill-ok">${esc(ag?.planStatus?.planName || 'Pro')}</span>
          </div>
          <div class="panel-body">
            ${ag?.planStatus ? `
              <div class="field-row">
                <div class="kpi-card"><div class="kpi-label">Prompt Credits</div><div class="kpi-value">${fmtNum(ag.planStatus.availablePromptCredits)}</div><div class="kpi-sub">из ${fmtNum(ag.planStatus.monthlyPromptCredits)} / мес</div></div>
                <div class="kpi-card"><div class="kpi-label">Flow Credits</div><div class="kpi-value">${fmtNum(ag.planStatus.availableFlowCredits)}</div><div class="kpi-sub">из ${fmtNum(ag.planStatus.monthlyFlowCredits)} / мес</div></div>
              </div>` : '<div class="section-sub">Снимок кредитов недоступен.</div>'}
            <div class="table-wrap" style="max-height:270px;overflow-y:auto;">
              <table class="cc-table">
                <thead><tr><th>Модель Antigravity</th><th>Остаток квоты</th><th>Сброс окна</th></tr></thead>
                <tbody>
                  ${agModels.length > 0 ? agModels.map((m) => `
                    <tr>
                      <td>${esc(m.label)}</td>
                      <td style="min-width:135px;">
                        <div class="mono" style="font-size:11px;">${m.remainingPercent}%</div>
                        <div class="progress-track"><div class="progress-fill ${quotaFillClass(m.remainingPercent)}" style="width:${Math.max(0, Math.min(100, m.remainingPercent))}%"></div></div>
                      </td>
                      <td class="section-sub">${fmtResetCountdown(m.resetTime)}</td>
                    </tr>`).join('') : '<tr><td colspan="3" class="section-sub">Нет данных по квотам моделей</td></tr>'}
                </tbody>
              </table>
            </div>
          </div>
        </div>

        <div class="panel">
          <div class="panel-head">
            <div class="panel-title">ChatGPT / Codex, Claude и экосистема — Лимиты и Токены</div>
            ${codexQ?.planType ? `<span class="pill pill-info">Codex ${esc(codexQ.planType)}</span>` : ''}
          </div>
          <div class="panel-body">
            ${codexQ?.primary ? `
              <div class="sub-box" style="flex-direction:row;align-items:center;gap:12px;">
                ${renderRadialGaugeSvg(codexQ.primary.remainingPercent, 48)}
                <div style="flex:1;">
                  <div><strong>Codex Rate Limit (${esc(Math.round((codexQ.primary.windowMinutes || 0) / 60))}ч окно): ${codexQ.primary.remainingPercent}% свободно</strong></div>
                  <div class="section-sub">Использовано ${codexQ.primary.usedPercent}% · Сброс ${fmtResetCountdown(codexQ.primary.resetsAtIso)} · Кредиты: ${codexQ.credits?.unlimited ? 'безлимит' : esc(codexQ.credits?.balance ?? '0')}</div>
                </div>
              </div>` : '<div class="section-sub">Codex rate-limit ещё не зафиксирован в локальных сессиях.</div>'}

            <div class="table-wrap" style="max-height:260px;overflow-y:auto;">
              <table class="cc-table">
                <thead><tr><th>Провайдер (${esc(periods.find((x) => x.key === curPeriod)?.label)})</th><th>In</th><th>Cached</th><th>Out</th><th>Total</th><th>API $</th></tr></thead>
                <tbody>
                  ${Object.values(byProv).map((pv) => {
                    const w = pv.windows?.[curPeriod] || {};
                    if (!pv.telemetryAvailable && w.totalTokens === 0) {
                      return `<tr><td>${esc(pv.displayName)}</td><td colspan="5" class="section-sub">Нет локальной телеметрии (${esc(pv.authStatus)})</td></tr>`;
                    }
                    return `
                      <tr>
                        <td><strong>${esc(pv.displayName)}</strong><div class="section-sub">${esc(pv.source)}</div></td>
                        <td class="mono">${fmtCompact(w.inputTokens)}</td>
                        <td class="mono">${fmtCompact(w.cachedInputTokens)} (${w.cacheHitPercent || 0}%)</td>
                        <td class="mono">${fmtCompact(w.outputTokens)}</td>
                        <td class="mono"><strong>${fmtCompact(w.totalTokens)}</strong></td>
                        <td class="mono">${fmtUsd(w.estimatedApiCostUsd)}</td>
                      </tr>`;
                  }).join('')}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </div>

      <div class="panel">
        <div class="panel-head">
          <div class="panel-title">Рейтинг агентов и свежесть CLI (ИИ · Модель · Усилие · CLI · Проверка)</div>
          <div class="inline-actions">
            <span class="pill ${((cliFresh.failedCount || 0) > 0 || cliFresh.updateAvailableCount > 0) ? 'pill-warn' : 'pill-ok'}">CLI провер.: ${cliFresh.checkedAtUtc ? esc(formatCheckTimestamp(cliFresh.checkedAtUtc)) : 'ожидание автопроверки'}${cliFresh.failedCount ? ` · ош.: ${cliFresh.failedCount}` : ''}</span>
            <button class="btn btn-sm" data-action="check-cli-freshness">🔍 Проверить свежесть CLI</button>
          </div>
        </div>
        <div class="panel-body">
          <div class="table-wrap" style="max-height:290px;overflow-y:auto;">
            <table class="cc-table">
              <thead>
                <tr><th>ИИ</th><th>Модель</th><th>Усилие</th><th>Канал / Статус</th><th>Версия CLI / Свежесть</th><th>Последняя проверка</th><th>Запуски / Score</th></tr>
              </thead>
              <tbody>
                ${(lbRows.length > 0 ? lbRows : []).slice().sort((a, b) => (b.compositeScore - a.compositeScore) || (b.runsTotal - a.runsTotal) || (b.enabled ? 1 : 0) - (a.enabled ? 1 : 0) || a.providerId.localeCompare(b.providerId)).map((r) => `
                  <tr>
                    <td><strong>${esc(r.displayName || r.providerId)}</strong><div class="section-sub mono">${esc(r.providerId)}</div></td>
                    <td class="mono">${esc(r.modelId || 'default')}</td>
                    <td><span class="pill">${esc(r.effortLevel || 'default')}</span></td>
                    <td><span class="pill ${r.healthLight === 'GREEN' ? 'pill-ok' : 'pill-danger'}">${esc(r.channel)} · ${r.healthLight === 'GREEN' ? '🟢' : '🔴'}</span></td>
                    <td class="mono section-sub">${esc(r.cliVersion || '—')} ${renderCliFreshnessPill(r)}</td>
                    <td class="section-sub mono">${esc(formatCheckTimestamp(r.cliLastCheckedUtc))}</td>
                    <td class="mono"><strong>${r.runsTotal || 0}</strong> / <strong>${Math.round(r.compositeScore || 0)}</strong></td>
                  </tr>`).join('') || '<tr><td colspan="7" class="section-sub">Нет данных по агентам</td></tr>'}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      ${renderFleetAnalyticsSummaryBar(usage, state)}

      <div class="panel">
        <div class="panel-head">
          <div class="panel-title">Полная таблица по каждой модели (${esc(periods.find((x) => x.key === curPeriod)?.label)})</div>
          <div class="inline-actions">
            <input class="input" style="width:165px;" id="models-search-input" placeholder="Поиск модели..." value="${esc(state.modelsSearch || '')}" />
            <button class="btn btn-sm ${sortKey === 'tokens' ? 'btn-primary' : ''}" data-action="set-models-sort" data-sort="tokens">Сорт: Токены</button>
            <button class="btn btn-sm ${sortKey === 'cost' ? 'btn-primary' : ''}" data-action="set-models-sort" data-sort="cost">Сорт: $</button>
            <button class="btn btn-sm ${sortKey === 'score' ? 'btn-primary' : ''}" data-action="set-models-sort" data-sort="score">Сорт: Score</button>
            <button class="btn btn-sm ${sortKey === 'runs' ? 'btn-primary' : ''}" data-action="set-models-sort" data-sort="runs">Сорт: Запуски</button>
          </div>
        </div>
        <div class="panel-body">
          <div class="table-wrap">
            <table class="cc-table">
              <thead>
                <tr><th>Провайдер</th><th>Модель</th><th>Усилие</th><th>Версия CLI / Свежесть</th><th>Запуски / Score</th><th>Контекст / Квота</th><th>In / Cached / Out / Reas.</th><th>Итого ток.</th><th>Тариф $/1M</th><th>Оценка $ (Сберёг кэш)</th><th></th></tr>
              </thead>
              <tbody>
                ${enrichedModels.map((m) => {
                  const w = m.w || {};
                  const rateKey = `${m.providerId}:${m.modelId}`;
                  const lbEntry = lbRows.find((r) => r.providerId === m.providerId && r.modelId === m.modelId)
                    || lbRows.find((r) => r.providerId === m.providerId)
                    || {};
                  const effort = (m.arb?.effortLevel && m.arb.effortLevel !== 'default' ? m.arb.effortLevel : null)
                    || lbEntry.effortLevel
                    || m.arb?.effortLevel
                    || 'default';
                  const arbStatus = m.arb?.cliFreshnessStatus && m.arb.cliFreshnessStatus !== 'NOT_CHECKED' ? m.arb.cliFreshnessStatus : null;
                  const lbStatus = lbEntry.cliFreshnessStatus && lbEntry.cliFreshnessStatus !== 'NOT_CHECKED' ? lbEntry.cliFreshnessStatus : null;
                  const cliInfo = {
                    cliVersion: m.arb?.cliVersion || lbEntry.cliVersion || null,
                    cliLatestVersion: m.arb?.cliLatestVersion || lbEntry.cliLatestVersion || null,
                    cliFreshnessStatus: arbStatus || lbStatus || 'NOT_CHECKED',
                    cliLastCheckedUtc: m.arb?.cliLastCheckedUtc || lbEntry.cliLastCheckedUtc || null,
                  };
                  return `
                    <tr>
                      <td><span class="pill">${esc(m.providerId)}</span></td>
                      <td><strong>${esc(m.displayName)}</strong><div class="section-sub mono">${esc(m.modelId)}</div></td>
                      <td><span class="pill">${esc(effort)}</span></td>
                      <td class="mono section-sub">${esc(cliInfo.cliVersion || '—')} ${renderCliFreshnessPill(cliInfo)}<div class="section-sub">${esc(formatCheckTimestamp(cliInfo.cliLastCheckedUtc))}</div></td>
                      <td class="mono section-sub">${m.arb ? `${m.arb.runsTotal} зап. · Score ${Math.round(m.arb.compositeScore)}` : '—'}</td>
                      <td class="section-sub">
                        ${m.contextWindow ? `ctx ${fmtCompact(m.contextWindow)}` : '—'}
                        ${m.quotaInfo ? `<div>квота ${m.quotaInfo.remainingPercent}%</div>` : ''}
                      </td>
                      <td class="mono section-sub">${fmtCompact(w.inputTokens)} / ${fmtCompact(w.cachedInputTokens)} / ${fmtCompact(w.outputTokens)} / ${fmtCompact(w.reasoningOutputTokens)}</td>
                      <td class="mono"><strong>${fmtCompact(m.sortTokens)}</strong></td>
                      <td class="mono section-sub">
                        ${m.rate.inputPer1M} / ${m.rate.cachedInputPer1M} / ${m.rate.outputPer1M}
                        <div><span class="pill">${m.rate.billingMode === 'api_payg' ? 'API' : 'Подписка'}</span></div>
                      </td>
                      <td class="mono">${fmtUsd(m.sortCost)} <span class="section-sub" style="color:var(--ok);">(${fmtUsd(w.cacheSavingsUsd)})</span>${m.rate?.rateSource === 'unconfigured' ? '<div><span class="pill pill-warn">Тариф не задан</span></div>' : ''}</td>
                      <td><button class="btn btn-sm" data-action="edit-price" data-ratekey="${esc(rateKey)}" data-in="${m.rate.inputPer1M}" data-cached="${m.rate.cachedInputPer1M}" data-out="${m.rate.outputPer1M}" data-mode="${esc(m.rate.billingMode)}">Тариф</button></td>
                    </tr>`;
                }).join('')}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    `;
  },
});
