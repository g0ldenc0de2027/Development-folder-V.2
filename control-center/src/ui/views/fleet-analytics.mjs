import {
  esc,
  fmtCompact,
  fmtUsd,
  renderChannelDonutSvg,
  renderDailyChartSvg,
  renderDomainHeatmapSvg,
  renderModelLeaderboardSvg,
} from '../components.mjs';
import { dfIcon } from '../df-icons.mjs';
import {
  STATUSLINE_MODES,
  formatSafeStatusline,
  renderPlainAsciiGainBar,
  stripAnsiControls,
} from '../../core/statusline-board.mjs';

export function buildAnalyticsExportRows(modelsBreakdown = [], periodKey = 'today') {
  return modelsBreakdown.map((m) => {
    const w = m.windows?.[periodKey] || m.windows?.today || {};
    const rawUsd = w.estimatedApiCostUsd;
    const hasUsd = typeof rawUsd === 'number' && Number.isFinite(rawUsd);
    return {
      providerId: m.providerId || '',
      modelId: m.modelId || '',
      displayName: m.displayName || m.modelId || '',
      period: periodKey,
      inputTokens: Number(w.inputTokens || 0),
      cachedInputTokens: Number(w.cachedInputTokens || 0),
      outputTokens: Number(w.outputTokens || 0),
      totalTokens: Number(w.totalTokens || 0),
      estimatedApiCostUsd: hasUsd ? rawUsd : null,
      cacheSavingsUsd: Number(w.cacheSavingsUsd || 0),
    };
  });
}

export function formatAnalyticsCsv(rows = []) {
  const headers = ['providerId', 'modelId', 'displayName', 'period', 'inputTokens', 'cachedInputTokens', 'outputTokens', 'totalTokens', 'estimatedApiCostUsd', 'cacheSavingsUsd'];
  const csvCell = (val) => {
    if (val === null || val === undefined) return '""';
    const str = String(val).replace(/[\r\n\t\u0000-\u001F]+/g, ' ').replace(/^\s+(?=[=+\-@])/, '');
    // Neutralize spreadsheet formula prefixes if opened in Excel.
    const safe = /^[=+\-@]/.test(str) ? `'${str}` : str;
    return `"${safe.replace(/"/g, '""')}"`;
  };
  return [
    headers.join(','),
    ...rows.map((r) => headers.map((h) => csvCell(r[h])).join(',')),
  ].join('\n');
}

export function renderFleetAnalyticsSummaryBar(usage = {}, state = {}) {
  const curPeriod = state.usagePeriod || 'today';
  const fa = usage.fleetAnalytics || {};
  const byChannel = fa.byChannel || {};
  const leaderboard = fa.leaderboard || [];
  const dailySeries = usage.dailySeries || [];
  const domMatrix = fa.domainMatrix || {};
  const rows = buildAnalyticsExportRows(usage.modelsBreakdown || [], curPeriod);
  const totalTok = rows.reduce((s, r) => s + r.totalTokens, 0);
  const pricedRows = rows.filter((r) => r.estimatedApiCostUsd !== null);
  const hasUnpriced = rows.some((r) => r.estimatedApiCostUsd === null);
  const totalUsd = pricedRows.length > 0 ? pricedRows.reduce((s, r) => s + r.estimatedApiCostUsd, 0) : null;
  const provTier = stripAnsiControls(usage.provenance?.badgeLabel || 'Computed est.');
  const statusMode = STATUSLINE_MODES.includes(state.statuslineMode) ? state.statuslineMode : 'compact';
  const statusline = formatSafeStatusline({
    mode: statusMode,
    label: curPeriod,
    tokens: totalTok,
    costUsd: totalUsd,
    noColor: true,
    ledgerReadFailed: Boolean(usage.ledgerReadFailed),
  });
  const cacheHitRatio = totalTok > 0
    ? rows.reduce((s, r) => s + r.cachedInputTokens, 0) / totalTok
    : 0;
  const asciiBar = renderPlainAsciiGainBar(cacheHitRatio, 12);

  const ledgerBanner = usage.ledgerReadFailed
    ? `<div class="sub-box u-mb-2 u-border-warn" role="alert">${dfIcon('alert-triangle')} Не удалось прочитать журнал стоимости (<code>ledgerReadFailed</code>) — показаны только доступные данные.</div>`
    : '';
  const costText = totalUsd === null
    ? 'N/A (unpriced)'
    : `${fmtUsd(totalUsd)}${hasUnpriced ? ' + unpriced' : ''}`;
  const periods = ['today', 'week', 'month', 'allTime'];

  return `
    <div class="panel df-glass-surface" id="t282-fleet-analytics-bar" data-statusline="${esc(statusline.text)}">
      <div class="panel-head">
        <div class="panel-title">Fleet SVG Analytics &amp; Export (${esc(curPeriod)})</div>
        <div class="inline-actions" role="group" aria-label="Выбор периода аналитики">
          ${periods.map((p) => `<button class="btn btn-sm" data-action="set-usage-period" data-period="${esc(p)}" aria-pressed="${curPeriod === p ? 'true' : 'false'}">${esc(p)}</button>`).join('')}
          <span class="df-prov-badge" title="Уровень достоверности телеметрии">${dfIcon('shield-check')} ${esc(provTier)}</span>
          <span class="df-kbd-tooltip-wrap">
            <button class="btn btn-sm" type="button" tabindex="0" aria-describedby="df-cost-tooltip-${esc(curPeriod)}">${dfIcon('bar-chart')} Токены: ${fmtCompact(totalTok)} · ${esc(costText)}</button>
            <span class="df-kbd-tooltip" role="tooltip" id="df-cost-tooltip-${esc(curPeriod)}">Cache ASCII: ${esc(asciiBar)}. Неоценённые модели отображаются как N/A, а не $0.</span>
          </span>
          <button class="btn btn-sm" data-action="export-analytics-csv">${dfIcon('file')} CSV</button>
          <button class="btn btn-sm" data-action="export-analytics-json">${dfIcon('file')} JSON</button>
        </div>
      </div>
      <div class="panel-body">
        ${ledgerBanner}
        <div class="u-grid-cards">
          <div class="sub-box">${renderModelLeaderboardSvg(leaderboard, state.leaderboardMetric || 'tokens')}</div>
          <div class="sub-box">${renderChannelDonutSvg(byChannel)}</div>
          <div class="sub-box">${renderDailyChartSvg(dailySeries)}</div>
          <div class="sub-box">${renderDomainHeatmapSvg(domMatrix)}</div>
        </div>
      </div>
    </div>
  `;
}
