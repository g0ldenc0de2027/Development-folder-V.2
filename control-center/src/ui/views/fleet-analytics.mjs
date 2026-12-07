import {
  esc,
  fmtCompact,
  fmtUsd,
  renderChannelDonutSvg,
  renderDailyChartSvg,
  renderDomainHeatmapSvg,
  renderModelLeaderboardSvg,
} from '../components.mjs';

export function buildAnalyticsExportRows(modelsBreakdown = [], periodKey = 'today') {
  return modelsBreakdown.map((m) => {
    const w = m.windows?.[periodKey] || m.windows?.today || {};
    return {
      providerId: m.providerId || '',
      modelId: m.modelId || '',
      displayName: m.displayName || m.modelId || '',
      period: periodKey,
      inputTokens: Number(w.inputTokens || 0),
      cachedInputTokens: Number(w.cachedInputTokens || 0),
      outputTokens: Number(w.outputTokens || 0),
      totalTokens: Number(w.totalTokens || 0),
      estimatedApiCostUsd: Number(w.estimatedApiCostUsd || 0),
      cacheSavingsUsd: Number(w.cacheSavingsUsd || 0),
    };
  });
}

export function formatAnalyticsCsv(rows = []) {
  const headers = ['providerId', 'modelId', 'displayName', 'period', 'inputTokens', 'cachedInputTokens', 'outputTokens', 'totalTokens', 'estimatedApiCostUsd', 'cacheSavingsUsd'];
  const csvCell = (val) => {
    const str = String(val ?? '').replace(/[\r\n\t\u0000-\u001F]+/g, ' ').replace(/^\s+(?=[=+\-@])/, '');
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
  const totalUsd = rows.reduce((s, r) => s + r.estimatedApiCostUsd, 0);

  return `
    <div class="panel" id="t282-fleet-analytics-bar">
      <div class="panel-head">
        <div class="panel-title">Fleet SVG Analytics &amp; Export (${esc(curPeriod)})</div>
        <div class="inline-actions">
          <span class="pill">Токены: ${fmtCompact(totalTok)} · ${fmtUsd(totalUsd)}</span>
          <button class="btn btn-sm" data-action="export-analytics-csv">⬇ CSV</button>
          <button class="btn btn-sm" data-action="export-analytics-json">⬇ JSON</button>
        </div>
      </div>
      <div class="panel-body">
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:10px;">
          <div class="sub-box">${renderModelLeaderboardSvg(leaderboard, state.leaderboardMetric || 'tokens')}</div>
          <div class="sub-box">${renderChannelDonutSvg(byChannel)}</div>
          <div class="sub-box">${renderDailyChartSvg(dailySeries)}</div>
          <div class="sub-box">${renderDomainHeatmapSvg(domMatrix)}</div>
        </div>
      </div>
    </div>
  `;
}
