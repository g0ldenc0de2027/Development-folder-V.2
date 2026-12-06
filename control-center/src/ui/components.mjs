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
  const sec = Math.max(0, Math.floor((Date.now() - Date.parse(startedIso)) / 1000));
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
  if (['READY', 'READY_CLI', 'READY_LIVE_LS', 'READY_NATIVE', 'SUCCESS', 'CLEAN', 'CALIBRATED', 'APPROVED_FOR_CANONICAL_PR', 'COMPLETED', 'PASS', 'OK'].includes(s)) {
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
    return `<div style="width:${size}px;height:${size}px;display:grid;place-items:center;" class="section-sub mono">—</div>`;
  }
  const p = Math.max(0, Math.min(100, Number(percent)));
  const r = (size - 6) / 2;
  const c = 2 * Math.PI * r;
  const offset = c * (1 - p / 100);
  const color = p < 20 ? '#ef4444' : p < 50 ? '#f59e0b' : '#10b981';
  return `
    <svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" style="flex-shrink:0;">
      <circle cx="${size / 2}" cy="${size / 2}" r="${r}" fill="none" stroke="rgba(148,163,184,0.18)" stroke-width="4"/>
      <circle cx="${size / 2}" cy="${size / 2}" r="${r}" fill="none" stroke="${color}" stroke-width="4"
        stroke-dasharray="${c.toFixed(1)}" stroke-dashoffset="${offset.toFixed(1)}"
        stroke-linecap="round" transform="rotate(-90 ${size / 2} ${size / 2})"/>
      <text x="50%" y="53%" text-anchor="middle" dominant-baseline="middle" fill="currentColor" font-size="10" font-weight="700">${Math.round(p)}%</text>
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
        <rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${h.toFixed(1)}" rx="4"
          fill="${val > 0 ? 'url(#ccBarGrad)' : 'rgba(148,163,184,0.15)'}" />
        ${val > 0 ? `<text x="${(x + barW / 2).toFixed(1)}" y="${Math.max(11, y - 4).toFixed(1)}" text-anchor="middle" fill="var(--fg-2)" font-size="9.5">${esc(fmtCompact(val))}</text>` : ''}
        <text x="${(x + barW / 2).toFixed(1)}" y="${height - 8}" text-anchor="middle" fill="var(--fg-3)" font-size="10">${esc(d.label)}</text>
      </g>`;
  }).join('');

  return `
    <div class="chart-wrap">
      <svg class="chart-svg" viewBox="0 0 ${width} ${height}" preserveAspectRatio="none">
        <defs>
          <linearGradient id="ccBarGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="#38bdf8"/>
            <stop offset="100%" stop-color="#6366f1"/>
          </linearGradient>
        </defs>
        <line x1="0" y1="${padTop + chartH}" x2="${width}" y2="${padTop + chartH}" stroke="rgba(148,163,184,0.2)" stroke-width="1"/>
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
      <div class="inline-actions" style="justify-content:space-between;">
        <div><strong>Результат: ${esc(resultObj.action || resultObj.check || resultObj.title || 'CLI')}</strong></div>
        <div class="inline-actions">
          ${ok ? '<span class="pill pill-ok">EXIT 0 · OK</span>' : `<span class="pill pill-danger">EXIT ${esc(resultObj.exitCode ?? 1)}</span>`}
          <span class="section-sub mono">${esc(String(resultObj.timestampUtc || '').slice(11, 19))}</span>
        </div>
      </div>
      <div class="log-viewer" style="max-height:280px;">${esc(body)}</div>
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
              <div class="progress-track"><div class="progress-fill fill-ok" style="width:${barW}%"></div></div>
              <div class="kpi-sub">Остаток: ${p.remainingWeight ?? '—'} · ETA: ${esc(p.medianDate || p.forecastState || '—')}</div>
              <div class="kpi-sub">Факт / Прогноз: ${esc(spentTxt)} / ${esc(forecastTxt)} · К решению: ${p.actionsCount || 0}</div>
            </div>`;
        }).join('')}
      </div>`
    : `<div class="section-sub">${hasLiveUrl ? 'Нажмите «Обновить сводку», чтобы подтянуть живой прогресс проектов из Project Viewer V2.' : hasExternal ? 'Обнаружен внешний процесс Project Viewer V2; нажмите «Перезапустить (новый токен)», чтобы панель подхватила его URL и сводку.' : 'Сервер Project Viewer V2 не запущен. Нажмите «Запустить Project Viewer V2» для получения актуальной ссылки.'}</div>`;

  const studioHtml = !compact && studio
    ? `<div class="chips-row">
        <span class="pill pill-info">Studio: v${esc(studio.studioVersion || '?')}</span>
        <span class="pill">Локальная БЗ: ${esc(studio.localRecords ?? '—')}</span>
        <span class="pill">Общая БЗ: ${esc(studio.sharedRecords ?? '—')} (inbox: ${esc(studio.sharedInboxPending ?? 0)})</span>
        <span class="pill">MCP Tools: ${esc(studio.mcpToolsCount ?? '—')}</span>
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
          ${hasLiveUrl ? `<button class="btn btn-sm" data-action="copy-viewer-url" data-url="${esc(viewer.url)}">📋 Копировать ссылку</button>` : ''}
          <button class="btn btn-sm ${!hasLiveUrl ? 'btn-primary' : ''}" data-action="viewer-cmd" data-cmd="${hasLiveUrl || hasExternal ? 'restart' : 'start'}" ${!viewer.configured ? 'disabled' : ''}>
            ${hasLiveUrl || hasExternal ? '🔄 Перезапустить (новый токен)' : '▶ Запустить Project Viewer V2'}
          </button>
          ${hasLiveUrl ? '<button class="btn btn-sm" data-action="viewer-cmd" data-cmd="refresh_summary">↻ Сводка</button>' : ''}
          ${hasLiveUrl ? '<button class="btn btn-sm btn-danger" data-action="viewer-cmd" data-cmd="stop">⏹ Стоп</button>' : ''}
        </div>
      </div>
      <div class="panel-body">
        ${hasLiveUrl ? `<div class="sub-box"><div class="mono" style="font-size:11.5px;user-select:all;word-break:break-all;">${esc(viewer.url)}</div></div>` : ''}
        ${viewer.lastError ? `<div class="alert-item alert-danger"><div>${esc(viewer.lastError)}</div></div>` : ''}
        ${!viewer.configured ? '<div class="section-sub">Реестр <code>project-viewer-v2-registry.json</code> или <code>scripts/project-viewer.ps1</code> не обнаружены.</div>' : ''}
        ${studioHtml}
        ${projectsHtml}
      </div>
    </div>
  `;
}
