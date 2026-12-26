import { dfIcon } from './df-icons.mjs';

export function esc(val) {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function fmtNum(n) {
  const num = Number(n || 0);
  return Number.isFinite(num) ? Math.round(num).toLocaleString('ru-RU') : '0';
}

export function fmtCompact(n) {
  const num = Number(n || 0);
  if (num >= 1_000_000_000) return `${(num / 1_000_000_000).toFixed(2)}B`;
  if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(2)}M`;
  if (num >= 1_000) return `${(num / 1_000).toFixed(1)}K`;
  return String(Math.round(num));
}

export function fmtBytes(bytes) {
  const b = Number(bytes || 0);
  if (b >= 1024 * 1024) return `${(b / (1024 * 1024)).toFixed(2)} MB`;
  if (b >= 1024) return `${Math.round(b / 1024)} KB`;
  return `${b} B`;
}

export function fmtUsd(n) {
  const num = Number(n || 0);
  if (!Number.isFinite(num) || num === 0) return '$0.00';
  return num < 0.01 ? `$${num.toFixed(4)}` : `$${num.toFixed(2)}`;
}

export function fmtResetCountdown(iso) {
  if (!iso) return '—';
  const target = Date.parse(iso);
  if (!Number.isFinite(target)) return esc(iso);
  const diffMs = target - Date.now();
  const localTime = new Date(target).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
  if (diffMs <= 0) return `сброшено (${localTime})`;
  const totalMin = Math.round(diffMs / 60000);
  if (totalMin < 60) return `через ${totalMin}м (${localTime})`;
  const hrs = Math.floor(totalMin / 60);
  const mins = totalMin % 60;
  if (hrs >= 24) {
    const days = Math.floor(hrs / 24);
    return `через ${days}д ${hrs % 24}ч`;
  }
  return `через ${hrs}ч ${mins}м (${localTime})`;
}

export function fmtElapsed(startedIso) {
  if (!startedIso) return '—';
  const startedMs = Date.parse(startedIso);
  if (!Number.isFinite(startedMs)) return '—';
  const sec = Math.max(0, Math.floor((Date.now() - startedMs) / 1000));
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function quotaFillClass(remainingPct) {
  if (remainingPct === null || remainingPct === undefined) return 'fill-ok';
  if (remainingPct < 20) return 'fill-danger';
  if (remainingPct < 50) return 'fill-warn';
  return 'fill-ok';
}

export function renderStatusPill(status) {
  const s = String(status || '').toUpperCase();
  if (['READY', 'READY_CLI', 'READY_IDE_GATEWAY', 'READY_IDE_DESKTOP', 'READY_LIVE_LS', 'READY_NATIVE', 'SUCCESS', 'CLEAN', 'CALIBRATED', 'APPROVED_FOR_CANONICAL_PR', 'COMPLETED', 'PASS', 'OK'].includes(s)) {
    return `<span class="pill pill-ok">${esc(status)}</span>`;
  }
  if (['RUNNING', 'READY_FOR_CROSS_VENDOR_REVIEW', 'PENDING', 'RELAY_WORKBENCH'].includes(s)) {
    return `<span class="pill pill-info">${esc(status)}</span>`;
  }
  if (['AUTH_REQUIRED', 'WARN', 'REWORK_REQUIRED', 'PROVISIONED'].includes(s) || s.startsWith('CALIBRATING')) {
    return `<span class="pill pill-warn">${esc(status)}</span>`;
  }
  if (['FAILURE', 'FAILED', 'FAIL', 'ESCALATED_TO_COORDINATOR', 'NOT_INSTALLED', 'STOPPED'].includes(s)) {
    return `<span class="pill pill-danger">${esc(status)}</span>`;
  }
  return `<span class="pill">${esc(status || '—')}</span>`;
}

/**
 * Crisp inline SVG Radial Gauge for quotas (0..100%).
 */
export function renderRadialGaugeSvg(percent, size = 42) {
  if (percent === null || percent === undefined || !Number.isFinite(Number(percent))) {
    return `<span class="section-sub mono df-inline-box"><svg class="df-svg-shrink" width="${esc(size)}" height="${esc(size)}" viewBox="0 0 ${esc(size)} ${esc(size)}" aria-hidden="true"><text x="50%" y="53%" text-anchor="middle" dominant-baseline="middle" fill="currentColor" font-size="10">—</text></svg></span>`;
  }
  const p = Math.max(0, Math.min(100, Number(percent)));
  const r = (size - 6) / 2;
  const c = 2 * Math.PI * r;
  const offset = c * (1 - p / 100);
  const color = p < 20 ? '#ef4444' : p < 50 ? '#f59e0b' : '#10b981';
  return `
    <svg width="${esc(size)}" height="${esc(size)}" viewBox="0 0 ${esc(size)} ${esc(size)}" class="df-svg-shrink">
      <circle cx="${esc(size / 2)}" cy="${esc(size / 2)}" r="${esc(r)}" fill="none" stroke="rgba(148,163,184,0.18)" stroke-width="4"/>
      <circle cx="${esc(size / 2)}" cy="${esc(size / 2)}" r="${esc(r)}" fill="none" stroke="${esc(color)}" stroke-width="4"
        stroke-dasharray="${esc(c.toFixed(1))}" stroke-dashoffset="${esc(offset.toFixed(1))}"
        stroke-linecap="round" transform="rotate(-90 ${esc(size / 2)} ${esc(size / 2)})"/>
      <text x="50%" y="53%" text-anchor="middle" dominant-baseline="middle" fill="currentColor" font-size="10" font-weight="700">${esc(Math.round(p))}%</text>
    </svg>
  `;
}

/**
 * Pure inline SVG 14-Day Daily Token & Cost Bar Chart.
 */
export function renderDailyChartSvg(dailySeries = []) {
  if (!Array.isArray(dailySeries) || dailySeries.length === 0) {
    return '<div class="section-sub">Нет данных по дням.</div>';
  }
  const width = 680;
  const height = 148;
  const padTop = 18;
  const padBottom = 26;
  const chartH = height - padTop - padBottom;
  const maxVal = Math.max(1, ...dailySeries.map((d) => Number(d.totalTokens || 0)));
  const slotW = width / dailySeries.length;
  const barW = Math.max(12, Math.min(32, slotW * 0.62));

  const bars = dailySeries.map((d, idx) => {
    const val = Number(d.totalTokens || 0);
    const h = val > 0 ? Math.max(4, (val / maxVal) * chartH) : 2;
    const x = idx * slotW + (slotW - barW) / 2;
    const y = padTop + chartH - h;
    const tip = `${d.date}: ${fmtCompact(val)} ток. · ~${fmtUsd(d.estimatedApiCostUsd)} (экономия кэша ${fmtUsd(d.cacheSavingsUsd)}) · сессий: ${d.sessions}`;
    return `
      <g class="chart-bar">
        <title>${esc(tip)}</title>
        <rect x="${esc(x.toFixed(1))}" y="${esc(y.toFixed(1))}" width="${esc(barW.toFixed(1))}" height="${esc(h.toFixed(1))}" rx="4"
          fill="${val > 0 ? 'url(#ccBarGrad)' : 'rgba(148,163,184,0.15)'}" />
        ${val > 0 ? `<text x="${esc((x + barW / 2).toFixed(1))}" y="${esc(Math.max(11, y - 4).toFixed(1))}" text-anchor="middle" fill="var(--fg-2)" font-size="9.5">${esc(fmtCompact(val))}</text>` : ''}
        <text x="${esc((x + barW / 2).toFixed(1))}" y="${esc(height - 8)}" text-anchor="middle" fill="var(--fg-3)" font-size="10">${esc(d.label)}</text>
      </g>`;
  }).join('');

  return `
    <div class="chart-wrap">
      <svg class="chart-svg" viewBox="0 0 ${width} ${height}">
        <defs>
          <linearGradient id="ccBarGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="#38bdf8"/>
            <stop offset="100%" stop-color="#6366f1"/>
          </linearGradient>
        </defs>
        <line x1="0" y1="${esc(padTop + chartH)}" x2="${esc(width)}" y2="${esc(padTop + chartH)}" stroke="rgba(148,163,184,0.2)" stroke-width="1"/>
        ${bars}
      </svg>
    </div>
  `;
}

/**
 * Structured JSON / CLI Result Panel for Engineering & Extension actions.
 */
export function renderStructuredResult(resultObj) {
  if (!resultObj) return '';
  const ok = Boolean(resultObj.ok);
  const body = resultObj.data !== null && resultObj.data !== undefined
    ? JSON.stringify(resultObj.data, null, 2)
    : (resultObj.stdout || resultObj.stderr || '(пустой ответ)');
  return `
    <div class="sub-box">
      <div class="inline-actions df-justify-between">
        <div><strong>Результат: ${esc(resultObj.action || resultObj.check || resultObj.title || 'CLI')}</strong></div>
        <div class="inline-actions">
          ${ok ? '<span class="pill pill-ok">EXIT 0 · OK</span>' : `<span class="pill pill-danger">EXIT ${esc(resultObj.exitCode ?? 1)}</span>`}
          <span class="section-sub mono">${esc(String(resultObj.timestampUtc || '').slice(11, 19))}</span>
        </div>
      </div>
      <div class="log-viewer df-max-h-280">${esc(body)}</div>
    </div>
  `;
}

/**
 * Shared Project Viewer V2 bridge panel (used in Mission Control & Tasks -> Project Viewer V2).
 */
export function renderProjectViewerBridgePanel(pv, { compact = false } = {}) {
  const viewer = pv || {};
  const extPids = Array.isArray(viewer.externalPids) ? viewer.externalPids : [];
  const hasExternal = extPids.length > 0;
  const hasLiveUrl = Boolean(viewer.running && viewer.url);
  const statusPill = hasLiveUrl
    ? `<span class="pill pill-ok">ONLINE · :${esc(viewer.port || 8765)}</span>`
    : hasExternal
      ? `<span class="pill pill-info">EXTERNAL PID ${esc(extPids[0])}</span>`
      : '<span class="pill pill-warn">OFFLINE</span>';

  const projects = viewer.lastSummary?.projects || [];
  const studio = viewer.lastStudio || null;

  const projectsHtml = projects.length > 0
    ? `<div class="kpi-grid">
        ${projects.map((p) => {
          const pct = p.percent !== null && p.percent !== undefined ? `${p.percent}%` : '—';
          const barW = p.percent !== null && p.percent !== undefined ? Math.max(0, Math.min(100, p.percent)) : 0;
          const spentTxt = p.confirmedTotalRub !== null ? `${fmtNum(p.confirmedTotalRub)} ₽` : '—';
          const forecastTxt = p.forecastTotalRub !== null ? `${fmtNum(p.forecastTotalRub)} ₽` : '—';
          return `
            <div class="kpi-card">
              <div class="kpi-label"><span>${esc(p.name)}</span><span class="pill">${esc(p.id)}</span></div>
              <div class="kpi-value">${esc(pct)}</div>
              <div class="progress-track">${barSvg(barW, 'progress-fill fill-ok')}</div>
              <div class="kpi-sub">Остаток: ${p.remainingWeight ?? '—'} · ETA: ${esc(p.medianDate || p.forecastState || '—')}</div>
              <div class="kpi-sub">Факт / Прогноз: ${esc(spentTxt)} / ${esc(forecastTxt)} · К решению: ${p.actionsCount || 0}</div>
            </div>`;
        }).join('')}
      </div>`
    : `<div class="section-sub">${hasLiveUrl ? 'Нажмите «Обновить сводку», чтобы подтянуть живой прогресс проектов из Project Viewer V2.' : hasExternal ? 'Обнаружен внешний процесс Project Viewer V2; нажмите «Перезапустить (новый токен)», чтобы панель подхватила его URL и сводку.' : 'Сервер Project Viewer V2 не запущен. Нажмите «Запустить Project Viewer V2» для получения актуальной ссылки.'}</div>`;

  const studioHtml = !compact && studio
    ? `<div class="chips-row">
        <span class="pill pill-info">Studio: v${esc(studio.studioVersion || '?')}</span>
        <span class="chip-path">Локальная БЗ: ${esc(studio.localRecords ?? '—')}</span>
        <span class="chip-path">Общая БЗ: ${esc(studio.sharedRecords ?? '—')} (inbox: ${esc(studio.sharedInboxPending ?? 0)})</span>
        <span class="chip-path">MCP Tools: ${esc(studio.mcpToolsCount ?? '—')}</span>
        <span class="pill">ТЗ: ${esc(studio.specStatus || '—')}</span>
      </div>`
    : '';

  return `
    <div class="panel">
      <div class="panel-head">
        <div class="inline-actions">
          <div class="panel-title">Project Viewer V2 — Единый браузерный мост</div>
          ${statusPill}
          ${viewer.pid ? `<span class="section-sub mono">PID ${esc(viewer.pid)}</span>` : ''}
        </div>
        <div class="inline-actions">
          ${hasLiveUrl ? `<button class="btn btn-sm btn-primary" data-action="open-viewer-url" data-url="${esc(viewer.url)}">↗ Открыть в браузере</button>` : ''}
          ${hasLiveUrl ? `<button class="btn btn-sm" data-action="copy-viewer-url" data-url="${esc(viewer.url)}">${dfIcon('clipboard-check', { size: 12 })} Копировать ссылку</button>` : ''}
          <button class="btn btn-sm ${!hasLiveUrl ? 'btn-primary' : ''}" data-action="viewer-cmd" data-cmd="${hasLiveUrl || hasExternal ? 'restart' : 'start'}" ${!viewer.configured ? 'disabled' : ''}>
            ${hasLiveUrl || hasExternal ? `${dfIcon('refresh', { size: 12 })} Перезапустить (новый токен)` : `${dfIcon('play', { size: 12 })} Запустить Project Viewer V2`}
          </button>
          ${hasLiveUrl ? '<button class="btn btn-sm" data-action="viewer-cmd" data-cmd="refresh_summary">↻ Сводка</button>' : ''}
          ${hasLiveUrl ? '<button class="btn btn-sm btn-danger" data-action="viewer-cmd" data-cmd="stop">⏹ Стоп</button>' : ''}
        </div>
      </div>
      <div class="panel-body">
        ${hasLiveUrl ? `<div class="sub-box"><div class="mono df-viewer-url">${esc(viewer.url)}</div></div>` : ''}
        ${viewer.lastError ? `<div class="alert-item alert-danger"><div>${esc(viewer.lastError)}</div></div>` : ''}
        ${!viewer.configured ? '<div class="section-sub">Реестр <code>project-viewer-v2-registry.json</code> или <code>scripts/project-viewer.ps1</code> не обнаружены.</div>' : ''}
        ${studioHtml}
        ${projectsHtml}
      </div>
    </div>
  `;
}

/**
 * Horizontal SVG bar chart leaderboard across AI providers/models (tokens, cost, composite score, cache hit, runs).
 */
export function renderModelLeaderboardSvg(rows = [], metricKey = 'tokens') {
  const cleanRows = (Array.isArray(rows) ? rows : [])
    .map((r) => {
      let val = 0;
      let valLabel = '0';
      if (metricKey === 'cost') {
        val = Number(r.costUsd || 0);
        valLabel = fmtUsd(val);
      } else if (metricKey === 'score') {
        val = Number(r.compositeScore || 0);
        valLabel = `${Math.round(val)}`;
      } else if (metricKey === 'cache') {
        val = Number(r.cacheHitPercent || 0);
        valLabel = `${val}%`;
      } else if (metricKey === 'runs') {
        val = Number(r.runsTotal || 0);
        valLabel = `${fmtNum(val)}`;
      } else {
        val = Number(r.totalTokens || 0);
        valLabel = fmtCompact(val);
      }
      return { ...r, metricVal: val, metricLabel: valLabel };
    })
    .sort((a, b) => (b.metricVal - a.metricVal) || a.providerId.localeCompare(b.providerId))
    .slice(0, 10);

  if (cleanRows.length === 0) {
    return '<div class="section-sub">Нет моделей для отображения рейтинга.</div>';
  }

  const maxVal = Math.max(1, ...cleanRows.map((r) => r.metricVal));
  const rowH = 24;
  const width = 620;
  const labelW = 195;
  const barAreaW = 325;
  const height = cleanRows.length * rowH + 14;

  const barsSvg = cleanRows.map((r, i) => {
    const y = 7 + i * rowH;
    const w = r.metricVal > 0 ? Math.max(6, (r.metricVal / maxVal) * barAreaW) : 3;
    const fill = r.healthLight === 'GREEN' ? '#10b981' : '#6366f1';
    const shortName = `${r.providerId} · ${r.modelId || 'default'}`;
    const trimmed = shortName.length > 28 ? `${shortName.slice(0, 27)}…` : shortName;
    const tip = `${r.displayName} (${r.modelId}) [${r.channel}] — ${r.metricLabel} | ${r.healthLight}`;
    return `
      <g class="chart-bar">
        <title>${esc(tip)}</title>
        <circle cx="8" cy="${esc(y + 9)}" r="4" fill="${r.healthLight === 'GREEN' ? '#10b981' : '#ef4444'}"/>
        <text x="17" y="${esc(y + 13)}" fill="var(--fg-1)" font-size="11" font-family="var(--mono)">${esc(trimmed)}</text>
        <rect x="${esc(labelW)}" y="${esc(y + 3)}" width="${esc(barAreaW)}" height="12" rx="4" fill="rgba(148,163,184,0.14)"/>
        <rect x="${esc(labelW)}" y="${esc(y + 3)}" width="${esc(w.toFixed(1))}" height="12" rx="4" fill="${esc(fill)}"/>
        <text x="${esc(labelW + barAreaW + 10)}" y="${esc(y + 13)}" fill="var(--fg-1)" font-size="11" font-weight="700" font-family="var(--mono)">${esc(r.metricLabel)}</text>
      </g>`;
  }).join('');

  return `
    <div class="chart-wrap">
      <svg class="df-svg-line" viewBox="0 0 ${esc(width)} ${esc(height)}" height="${esc(height)}">
        ${barsSvg}
      </svg>
    </div>
  `;
}

/**
 * Pure SVG Donut chart showing distribution of AI Fleet across IDE / API / CLI channels.
 */
export function renderChannelDonutSvg(byChannel = {}) {
  const items = [
    { key: 'IDE', label: 'IDE / Relay', color: '#38bdf8', data: byChannel.IDE || {} },
    { key: 'API', label: 'API (ZDR)', color: '#6366f1', data: byChannel.API || {} },
    { key: 'CLI', label: 'CLI Headless', color: '#10b981', data: byChannel.CLI || {} },
  ];

  const totalTokens = items.reduce((s, it) => s + (Number(it.data.totalTokens) || 0), 0);
  const useTokens = totalTokens > 0;
  const totalMetric = useTokens
    ? totalTokens
    : Math.max(1, items.reduce((s, it) => s + (Number(it.data.providers) || 0), 0));

  const size = 112;
  const r = 40;
  const c = 2 * Math.PI * r;
  let offset = 0;

  const segments = items.map((it) => {
    const val = useTokens ? (Number(it.data.totalTokens) || 0) : (Number(it.data.providers) || 0);
    const frac = val / totalMetric;
    const len = frac * c;
    const dash = `${len.toFixed(2)} ${(c - len).toFixed(2)}`;
    const seg = `<circle cx="${esc(size / 2)}" cy="${esc(size / 2)}" r="${esc(r)}" fill="none" stroke="${esc(it.color)}" stroke-width="14" stroke-dasharray="${esc(dash)}" stroke-dashoffset="${esc((-offset).toFixed(2))}" transform="rotate(-90 ${esc(size / 2)} ${esc(size / 2)})"><title>${esc(it.label)}: ${esc(useTokens ? fmtCompact(val) : `${val} ИИ`)}</title></circle>`;
    offset += len;
    return seg;
  }).join('');

  return `
    <div class="donut-wrap">
      <svg width="${esc(size)}" height="${esc(size)}" viewBox="0 0 ${esc(size)} ${esc(size)}" class="df-svg-shrink">
        <circle cx="${esc(size / 2)}" cy="${esc(size / 2)}" r="${esc(r)}" fill="none" stroke="rgba(148,163,184,0.16)" stroke-width="14"/>
        ${segments}
        <text x="50%" y="48%" text-anchor="middle" fill="var(--fg-1)" font-size="13" font-weight="700">${esc(useTokens ? fmtCompact(totalTokens) : `${totalMetric}`)}</text>
        <text x="50%" y="62%" text-anchor="middle" fill="var(--fg-3)" font-size="9">${useTokens ? 'токенов' : 'провайд.'}</text>
      </svg>
      <div class="donut-legend">
        ${items.map((it) => {
          const provs = Number(it.data.providers) || 0;
          const green = Number(it.data.greenProviders) || 0;
          const tok = Number(it.data.totalTokens) || 0;
          return `
            <div class="donut-legend-row">
              <div class="inline-actions"><svg class="donut-dot df-dot-color" width="9" height="9" viewBox="0 0 9 9" aria-hidden="true"><circle cx="4.5" cy="4.5" r="4.5" fill="${esc(it.color)}"/></svg><strong>${esc(it.label)}</strong></div>
              <div class="mono section-sub">🟢 ${green}/${provs} · ${tok > 0 ? fmtCompact(tok) : fmtUsd(it.data.costUsd)}</div>
            </div>`;
        }).join('')}
      </div>
    </div>
  `;
}

/**
 * Provider x Domain proficiency heatmap matrix (architecture, backend, ui, tests, security, review).
 */
export function renderDomainHeatmapSvg(domainMatrix = {}) {
  const domains = Array.isArray(domainMatrix?.domains) ? domainMatrix.domains : [];
  const rows = Array.isArray(domainMatrix?.rows) ? domainMatrix.rows : [];
  if (domains.length === 0 || rows.length === 0) {
    return '<div class="section-sub">Недостаточно данных по доменам.</div>';
  }
  const heatClass = (pct) => {
    if (pct === null || pct === undefined) return 'm-none';
    if (pct >= 85) return 'm-high';
    if (pct >= 70) return 'm-mid';
    return 'm-low';
  };
  return `
    <div class="table-wrap df-max-h-290">
      <table class="cc-table">
        <thead>
          <tr>
            <th>Провайдер</th>
            <th>Канал</th>
            ${domains.map((d) => `<th>${esc(d)}</th>`).join('')}
          </tr>
        </thead>
        <tbody>
          ${rows.map((r) => `
            <tr>
              <td>
                <div class="inline-actions">
                  <span class="status-lamp ${r.healthLight === 'GREEN' ? 'lamp-green' : 'lamp-red'}"></span>
                  <strong>${esc(r.displayName)}</strong>
                </div>
              </td>
              <td><span class="pill">${esc(r.channel)}</span></td>
              ${domains.map((d) => {
                const v = r.scores?.[d];
                return `<td><span class="matrix-cell ${heatClass(v)}">${v !== null && v !== undefined ? `${v}%` : '—'}</span></td>`;
              }).join('')}
            </tr>`).join('')}
        </tbody>
      </table>
    </div>
  `;
}

/**
 * Pure inline SVG Horizontal Stacked Cache Hit Efficiency Chart per AI / Agent.
 */
export function renderCacheEfficiencyBarsSvg(agentRows = [], period = 'allTime') {
  const rows = (Array.isArray(agentRows) ? agentRows : [])
    .map((a) => {
      const w = a?.windows?.[period] || a?.windows?.allTime || {};
      const cached = Number(w.cachedInputTokens || 0);
      const write = Number(w.cacheWriteTokens || 0);
      const uncached = Number(w.uncachedInputTokens || 0);
      const localSaved = Number(w.casTokensSaved || 0) + Number(w.compressionTokensSaved || 0);
      const denom = uncached + cached + write;
      return {
        providerId: a.providerId,
        displayName: a.displayName || a.providerId,
        cached,
        write,
        uncached,
        localSaved,
        denom,
        hitPct: Number(w.cacheHitPercent || 0),
        savedUsd: Number(w.totalSavingsUsd || 0),
      };
    })
    .filter((r) => r.denom > 0 || r.localSaved > 0)
    .slice(0, 10);

  if (rows.length === 0) {
    return '<div class="section-sub">Данных по кэшированию за выбранный период ещё нет.</div>';
  }

  const width = 640;
  const rowH = 30;
  const padTop = 18;
  const labelW = 152;
  const rightW = 148;
  const trackW = width - labelW - rightW;
  const height = padTop + rows.length * rowH + 14;

  const barsHtml = rows.map((r, idx) => {
    const y = padTop + idx * rowH;
    const total = Math.max(1, r.denom);
    const wCached = (r.cached / total) * trackW;
    const wWrite = (r.write / total) * trackW;
    const wUncached = Math.max(0, trackW - wCached - wWrite);
    const tip = `${r.displayName}: Hit ${r.hitPct}% · Cached ${fmtCompact(r.cached)} · Write ${fmtCompact(r.write)} · Uncached ${fmtCompact(r.uncached)} · Сэкономлено ${fmtUsd(r.savedUsd)}`;

    return `
      <g>
        <title>${esc(tip)}</title>
        <text x="4" y="${esc(y + 15)}" fill="var(--fg-1)" font-size="11" font-weight="600">${esc(r.displayName.slice(0, 21))}</text>
        <rect x="${esc(labelW)}" y="${esc(y + 5)}" width="${esc(trackW)}" height="14" rx="4" fill="rgba(148,163,184,0.14)"/>
        ${r.denom > 0 ? `
          <rect x="${esc(labelW)}" y="${esc(y + 5)}" width="${esc(wCached.toFixed(1))}" height="14" rx="4" fill="#10b981"/>
          ${wWrite > 0.5 ? `<rect x="${esc((labelW + wCached).toFixed(1))}" y="${esc(y + 5)}" width="${esc(wWrite.toFixed(1))}" height="14" fill="#f59e0b"/>` : ''}
          ${wUncached > 0.5 ? `<rect x="${esc((labelW + wCached + wWrite).toFixed(1))}" y="${esc(y + 5)}" width="${esc(wUncached.toFixed(1))}" height="14" rx="3" fill="rgba(148,163,184,0.32)"/>` : ''}
        ` : ''}
        <text x="${esc(labelW + trackW + 8)}" y="${esc(y + 15)}" fill="var(--fg-1)" font-size="10.5" font-weight="700">${esc(r.hitPct)}% · ${esc(fmtCompact(r.cached + r.localSaved))} · ${esc(fmtUsd(r.savedUsd))}</text>
      </g>`;
  }).join('');

  return `
    <div class="chart-wrap">
      <svg class="df-svg-line" height="${esc(height)}" viewBox="0 0 ${esc(width)} ${esc(height)}">
        <g font-size="9.5" fill="var(--fg-2)">
          <rect x="${esc(labelW)}" y="2" width="10" height="8" rx="2" fill="#10b981"/><text x="${esc(labelW + 14)}" y="9">Cache Read</text>
          <rect x="${esc(labelW + 86)}" y="2" width="10" height="8" rx="2" fill="#f59e0b"/><text x="${esc(labelW + 100)}" y="9">Cache Write</text>
          <rect x="${esc(labelW + 178)}" y="2" width="10" height="8" rx="2" fill="rgba(148,163,184,0.35)"/><text x="${esc(labelW + 192)}" y="9">Uncached</text>
        </g>
        ${barsHtml}
      </svg>
    </div>
  `;
}

/**
 * Pure inline SVG 14-Day Cache Read Tokens & Savings Trend Bar Chart.
 */
export function renderCacheSavingsTrendSvg(dailySeries = []) {
  if (!Array.isArray(dailySeries) || dailySeries.length === 0) {
    return '<div class="section-sub">Нет данных по дням для графика кэширования.</div>';
  }
  const width = 640;
  const height = 160;
  const padTop = 20;
  const padBottom = 26;
  const chartH = height - padTop - padBottom;
  const maxCached = Math.max(1, ...dailySeries.map((d) => Number(d.cachedTokens || 0)));
  const slotW = width / dailySeries.length;
  const barW = Math.max(12, Math.min(30, slotW * 0.62));

  const bars = dailySeries.map((d, idx) => {
    const val = Number(d.cachedTokens || 0);
    const saved = Number(d.cacheSavingsUsd || 0);
    const hitPct = Number(d.cacheHitPercent || 0);
    const h = val > 0 ? Math.max(4, (val / maxCached) * chartH) : 2;
    const x = idx * slotW + (slotW - barW) / 2;
    const y = padTop + chartH - h;
    const tip = `${d.date}: закэш. ${fmtCompact(val)} (${hitPct}%) · экономия ${fmtUsd(saved)} · сессий: ${d.sessions || 0}`;
    return `
      <g class="chart-bar">
        <title>${esc(tip)}</title>
        <rect x="${esc(x.toFixed(1))}" y="${esc(y.toFixed(1))}" width="${esc(barW.toFixed(1))}" height="${esc(h.toFixed(1))}" rx="4"
          fill="${val > 0 ? 'url(#ccCacheGrad)' : 'rgba(148,163,184,0.16)'}" />
        ${val > 0 ? `<text x="${esc((x + barW / 2).toFixed(1))}" y="${esc(Math.max(11, y - 4).toFixed(1))}" text-anchor="middle" fill="var(--ok)" font-size="9.5" font-weight="700">${esc(saved >= 0.01 ? fmtUsd(saved) : fmtCompact(val))}</text>` : ''}
        <text x="${esc((x + barW / 2).toFixed(1))}" y="${esc(height - 8)}" text-anchor="middle" fill="var(--fg-3)" font-size="10">${esc(d.label)}</text>
      </g>`;
  }).join('');

  return `
    <div class="chart-wrap">
      <svg class="df-svg-line" height="${esc(height)}" viewBox="0 0 ${esc(width)} ${esc(height)}">
        <defs>
          <linearGradient id="ccCacheGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="#34d399"/>
            <stop offset="100%" stop-color="#059669"/>
          </linearGradient>
        </defs>
        <line x1="0" y1="${esc(padTop + chartH)}" x2="${esc(width)}" y2="${esc(padTop + chartH)}" stroke="rgba(148,163,184,0.2)" stroke-width="1"/>
        ${bars}
      </svg>
    </div>
  `;
}

export function barSvg(pct, cls = 'progress-fill', fill = '') {
  const w = Math.max(0, Math.min(100, Number(pct) || 0));
  return `<svg class="df-bar-svg" viewBox="0 0 100 8" preserveAspectRatio="none" aria-hidden="true"><rect class="${esc(cls)}" width="${esc(w)}" height="8" rx="4"${fill ? ` fill="${esc(fill)}"` : ''}/></svg>`;
}

export function dotSvg(color, cls = 'df-dot-svg') {
  const s = cls.includes('todo-dot') ? 8 : 10;
  const r = s / 2;
  return `<svg class="${esc(cls)}" width="${esc(s)}" height="${esc(s)}" viewBox="0 0 ${esc(s)} ${esc(s)}" aria-hidden="true"><circle cx="${esc(r)}" cy="${esc(r)}" r="${esc(r)}" fill="${esc(color)}"/></svg>`;
}
