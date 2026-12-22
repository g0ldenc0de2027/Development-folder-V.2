import { esc, fmtCompact, fmtNum, quotaFillClass } from '../components.mjs';

const PERIODS = [
  { key: 'lastHour', label: '1 час' },
  { key: 'today', label: 'Сегодня' },
  { key: 'week', label: '7 дн.' },
  { key: 'month', label: '30 дн.' },
  { key: 'allTime', label: 'Всё время' },
];

const PROVIDER_OPTIONS = [
  { id: 'antigravity', name: 'Antigravity' },
  { id: 'codex', name: 'Codex' },
  { id: 'zcode', name: 'ZCode / GLM' },
  { id: 'deepseek-harness', name: 'DeepSeek' },
  { id: 'xiaomi-mimo', name: 'MiMo' },
  { id: 'workbuddy', name: 'WorkBuddy' },
  { id: 'kimi', name: 'Kimi' },
  { id: 'custom', name: 'Другой ИИ...' },
];

function computeBarWidthPct(value, maxValue, scaleMode) {
  const v = Number(value || 0);
  const m = Number(maxValue || 0);
  if (v <= 0 || m <= 0) return 0;
  if (scaleMode === 'log') {
    return Math.max(2, (Math.log10(v + 1) / Math.log10(m + 1)) * 100);
  }
  return Math.max(1.5, (v / m) * 100);
}

function limitClass(pct) {
  if (pct === null || pct === undefined || !Number.isFinite(Number(pct))) return '';
  const n = Number(pct);
  if (n >= 50) return 'fill-ok';
  if (n >= 20) return 'fill-warn';
  return 'fill-err';
}

function limitPillClass(pct) {
  if (pct === null || pct === undefined || !Number.isFinite(Number(pct))) return '';
  const n = Number(pct);
  if (n >= 50) return 'pill-ok';
  if (n >= 20) return 'pill-warn';
  return 'pill-err';
}

function formatShortReset(iso) {
  if (!iso || typeof iso !== 'string') return '';
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return iso.slice(0, 16);
  return new Date(ts).toISOString().replace('T', ' ').slice(5, 16) + 'Z';
}

export function renderHourlyChartSvg(hourlySeries = []) {
  const list = Array.isArray(hourlySeries) ? hourlySeries : [];
  if (!list.length) {
    return '<div class="section-sub" style="padding:12px 0;">Почасовой ряд пока пуст — выполните обновление метрик.</div>';
  }
  const maxVal = Math.max(1, ...list.map((d) => Number(d?.totalTokens || 0)));
  const W = 640;
  const H = 180;
  const padL = 54;
  const padR = 12;
  const padT = 14;
  const padB = 30;
  const innerW = W - padL - padR;
  const innerH = H - padT - padB;
  const step = innerW / list.length;
  const barW = Math.max(6, step * 0.68);
  const labelEvery = list.length > 16 ? 3 : 2;

  const ticks = [0, 0.5, 1].map((ratio) => {
    const y = padT + innerH * (1 - ratio);
    return `<line x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}" stroke="var(--border)" stroke-dasharray="3 3" />`
      + `<text x="${padL - 6}" y="${(y + 4).toFixed(1)}" text-anchor="end" fill="var(--muted)" font-size="12">${esc(fmtCompact(maxVal * ratio))}</text>`;
  }).join('');

  const bars = list.map((d, idx) => {
    const total = Number(d?.totalTokens || 0);
    const h = total > 0 ? Math.max(3, (total / maxVal) * innerH) : 0;
    const x = padL + idx * step + (step - barW) / 2;
    const y = padT + innerH - h;
    const topProvs = Object.entries(d?.byProvider || {})
      .sort((a, b) => Number(b[1] || 0) - Number(a[1] || 0))
      .slice(0, 3)
      .map(([k, v]) => `${k}: ${fmtCompact(v)}`)
      .join(', ');
    const tip = `${d?.label || idx}: ${fmtNum(total)} ток.` + (topProvs ? ` (${topProvs})` : '');
    const lbl = (idx % labelEvery === 0 || idx === list.length - 1)
      ? `<text x="${(x + barW / 2).toFixed(1)}" y="${H - 8}" text-anchor="middle" fill="var(--muted)" font-size="12">${esc(d?.label || '')}</text>`
      : '';
    return `<g>`
      + `<title>${esc(tip)}</title>`
      + `<rect x="${(padL + idx * step).toFixed(1)}" y="${padT}" width="${step.toFixed(1)}" height="${innerH}" fill="transparent" />`
      + `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${h.toFixed(1)}" rx="2" fill="${total > 0 ? 'var(--accent)' : 'var(--border)'}" />`
      + lbl
      + `</g>`;
  }).join('');

  return `<svg viewBox="0 0 ${W} ${H}" style="width:100%;height:auto;display:block;" role="img" aria-label="Почасовая динамика токенов за 24 часа">${ticks}${bars}</svg>`;
}

function renderMiniDailySvg(dailySeries = []) {
  const list = Array.isArray(dailySeries) ? dailySeries : [];
  if (!list.length) {
    return '<div class="section-sub" style="padding:12px 0;">Суточный ряд за 14 дней пока пуст.</div>';
  }
  const maxVal = Math.max(1, ...list.map((d) => Number(d?.totalTokens || 0)));
  const W = 640;
  const H = 180;
  const padL = 54;
  const padR = 12;
  const padT = 14;
  const padB = 30;
  const innerW = W - padL - padR;
  const innerH = H - padT - padB;
  const step = innerW / list.length;
  const barW = Math.max(8, step * 0.68);
  const ticks = [0, 0.5, 1].map((ratio) => {
    const y = padT + innerH * (1 - ratio);
    return `<line x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}" stroke="var(--border)" stroke-dasharray="3 3" />`
      + `<text x="${padL - 6}" y="${(y + 4).toFixed(1)}" text-anchor="end" fill="var(--muted)" font-size="12">${esc(fmtCompact(maxVal * ratio))}</text>`;
  }).join('');
  const bars = list.map((d, idx) => {
    const total = Number(d?.totalTokens || 0);
    const h = total > 0 ? Math.max(3, (total / maxVal) * innerH) : 0;
    const x = padL + idx * step + (step - barW) / 2;
    const y = padT + innerH - h;
    const tip = `${d?.label || d?.date || idx}: ${fmtNum(total)} ток. · кэш ${Number(d?.cacheHitPercent || 0)}%`;
    const lbl = (idx % 2 === 0 || idx === list.length - 1)
      ? `<text x="${(x + barW / 2).toFixed(1)}" y="${H - 8}" text-anchor="middle" fill="var(--muted)" font-size="12">${esc(d?.label || '')}</text>`
      : '';
    return `<g><title>${esc(tip)}</title><rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${h.toFixed(1)}" rx="2" fill="${total > 0 ? 'var(--ok)' : 'var(--border)'}" />${lbl}</g>`;
  }).join('');
  return `<svg viewBox="0 0 ${W} ${H}" style="width:100%;height:auto;display:block;" role="img" aria-label="Суточная динамика токенов за 14 дней">${ticks}${bars}</svg>`;
}

export function renderFleetEconomicsPanel(usage = {}, state = {}) {
  const pool = usage?.multiAccountPool || {};
  const poolByProv = pool?.byProvider || {};
  const accounts = Array.isArray(pool?.accounts) ? pool.accounts : [];
  const poolTotals = pool?.totals || {};
  const poolSum = pool?.poolSummary || {};
  const waveData = usage?.waveTelemetry || {};
  const waves = Array.isArray(waveData?.waves) ? waveData.waves : [];
  const waveSum = waveData?.summary || {};
  const bgDesktop = Array.isArray(waveData?.backgroundDesktopSessions) ? waveData.backgroundDesktopSessions : [];

  const curPeriod = PERIODS.some((p) => p.key === state.usagePeriod) ? state.usagePeriod : 'today';
  const scaleMode = state.fleetScale === 'linear' ? 'linear' : 'log';
  const chartMode = state.usageChartMode === 'daily' ? 'daily' : 'hourly';
  const addOpen = Boolean(state.fleetAddOpen);

  const periodTotal = Number(poolTotals[curPeriod] ?? usage?.totals?.[curPeriod]?.totalTokens ?? 0);
  const periodCacheHit = Number(usage?.totals?.[curPeriod]?.cacheHitPercent ?? 0);
  const avgRem = poolSum.avgRemainingPercent;
  const provRows = Object.values(poolByProv)
    .map((p) => ({
      ...p,
      periodTokens: Number(p?.tokens?.[curPeriod] || 0),
    }))
    .sort((a, b) => (b.periodTokens - a.periodTokens) || String(a.providerId).localeCompare(String(b.providerId)));
  const maxProvTokens = Math.max(1, ...provRows.map((p) => p.periodTokens));

  const provBarsHtml = provRows.length
    ? provRows.map((p) => {
      const wPct = computeBarWidthPct(p.periodTokens, maxProvTokens, scaleMode);
      const share = periodTotal > 0 ? ((p.periodTokens / periodTotal) * 100).toFixed(1) : '0.0';
      const fillCls = p.periodTokens > 0 ? (quotaFillClass ? 'fill-ok' : 'fill-ok') : '';
      const badge = p.enabledAccountCount > 1
        ? `<span class="pill mono">×${esc(p.enabledAccountCount)}</span>`
        : '';
      return `
        <div style="display:flex;align-items:center;gap:10px;margin-bottom:8px;">
          <div style="width:140px;flex:0 0 140px;display:flex;align-items:center;justify-content:space-between;gap:6px;min-width:0;">
            <span style="font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(p.displayName || p.providerId)}</span>
            ${badge}
          </div>
          <div class="progress-track" style="flex:1;min-width:60px;" title="${esc(p.displayName || p.providerId)}: ${esc(fmtNum(p.periodTokens))} ток. · кэш ${esc(p.cacheHitPercent || 0)}%">
            <div class="progress-fill ${fillCls}" style="width:${wPct.toFixed(2)}%;"></div>
          </div>
          <div class="mono" style="flex:0 0 auto;min-width:142px;text-align:right;white-space:nowrap;">
            ${esc(fmtCompact(p.periodTokens))} <span class="section-sub">(${esc(share)}%)</span>
          </div>
        </div>`;
    }).join('')
    : '<div class="section-sub">Пока нет данных по токенам за выбранный период.</div>';

  const quotaRowsHtml = provRows.map((p) => {
    const pct = p.avgRemainingPercent;
    const hasQ = pct !== null && pct !== undefined && Number.isFinite(Number(pct));
    const resetText = formatShortReset(p.resetIso);
    return `
      <div style="display:flex;align-items:center;gap:10px;margin-bottom:8px;">
        <div style="width:140px;flex:0 0 140px;display:flex;align-items:center;justify-content:space-between;gap:6px;min-width:0;">
          <span style="font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(p.displayName || p.providerId)}</span>
          ${p.enabledAccountCount > 1 ? `<span class="pill mono">${esc(p.enabledAccountCount)} акк.</span>` : ''}
        </div>
        <div class="progress-track" style="flex:1;min-width:60px;">
          <div class="progress-fill ${limitClass(pct)}" style="width:${hasQ ? Math.max(0, Math.min(100, Number(pct))).toFixed(1) : 0}%;"></div>
        </div>
        <div class="mono" style="flex:0 0 auto;min-width:148px;text-align:right;white-space:nowrap;">
          <span class="pill ${limitPillClass(pct)}">${hasQ ? `${esc(pct)}%` : 'API'}</span>
          ${resetText ? ` <span class="section-sub">${esc(resetText)}</span>` : ''}
        </div>
      </div>`;
  }).join('');

  const waveRowsHtml = waves.length
    ? waves.slice(0, 12).map((w) => {
      const provSummary = Object.entries(w.byProvider || {})
        .sort((a, b) => Number(b[1] || 0) - Number(a[1] || 0))
        .slice(0, 3)
        .map(([pid, tok]) => `${pid}: ${fmtCompact(tok)}`)
        .join(' · ');
      return `
        <tr>
          <td class="mono" style="white-space:nowrap;font-weight:600;">${esc(w.id)}</td>
          <td>${esc(w.label || w.id)}</td>
          <td class="mono" style="text-align:right;white-space:nowrap;">${esc(w.itemsCount || 1)}</td>
          <td class="mono" style="text-align:right;white-space:nowrap;">${esc(fmtCompact(w.waveTokens || 0))}</td>
          <td class="mono" style="text-align:right;white-space:nowrap;">${esc(fmtCompact(w.avgTokensPerTask || 0))}</td>
          <td class="mono" style="text-align:right;white-space:nowrap;">${esc(w.runs || 0)}</td>
          <td class="section-sub" style="white-space:nowrap;">${esc(provSummary || '—')}</td>
        </tr>`;
    }).join('')
    : '<tr><td colspan="7" class="section-sub">Атрибуция волн появится после запусков ARBITER или CLI-сессий с тегом волны.</td></tr>';

  const bgNoteHtml = bgDesktop.length > 0
    ? `<div class="sub-box" style="margin-top:8px;">
        <strong>Отдельно учтены фоновые desktop-монолиты (&gt;100M):</strong>
        ${bgDesktop.map((s) => `<span class="mono">${esc(s.providerId)} (${esc(fmtCompact(s.tokens))})</span>`).join(' · ')}
        — включены в общие графики, но исключены из среднего «На задачу».
      </div>`
    : '';

  const accountRowsHtml = accounts.map((a) => {
    const t = a.tokens || {};
    const limText = (a.limitPct !== null && a.limitPct !== undefined && Number.isFinite(Number(a.limitPct)))
      ? `${a.limitPct}%`
      : '—';
    const isPrimary = Boolean(a.primary);
    return `
      <tr>
        <td style="white-space:nowrap;">
          ${isPrimary
            ? '<span class="pill pill-info">live</span>'
            : `<button type="button" class="btn btn-sm ${a.enabled ? 'btn-primary' : ''}" data-action="toggle-fleet-account" data-account-id="${esc(a.id)}" data-enabled="${a.enabled ? 'false' : 'true'}">${a.enabled ? 'Вкл' : 'Выкл'}</button>`}
        </td>
        <td style="white-space:nowrap;font-weight:600;">${esc(a.providerName || a.providerId)}</td>
        <td>${esc(a.label || a.id)}</td>
        <td class="section-sub" style="white-space:nowrap;">${esc(a.plan || 'Pro')}</td>
        <td class="mono" style="text-align:right;white-space:nowrap;">${esc(fmtCompact(t.lastHour || 0))}</td>
        <td class="mono" style="text-align:right;white-space:nowrap;">${esc(fmtCompact(t.today || 0))}</td>
        <td class="mono" style="text-align:right;white-space:nowrap;">${esc(fmtCompact(t.month || 0))}</td>
        <td class="mono" style="text-align:right;white-space:nowrap;"><span class="pill ${limitPillClass(a.limitPct)}">${esc(limText)}</span></td>
        <td class="section-sub">${esc(a.limitNote || '—')}</td>
        <td style="text-align:right;white-space:nowrap;">
          ${isPrimary ? '<span class="section-sub">auto</span>' : `<button type="button" class="btn btn-sm" data-action="delete-fleet-account" data-account-id="${esc(a.id)}">Удалить</button>`}
        </td>
      </tr>`;
  }).join('');

  const addFormHtml = addOpen ? `
    <div class="sub-box" id="fleet-add-account-form" style="margin-bottom:10px;">
      <div class="section-sub" style="margin-bottom:8px;font-weight:600;">Добавить аккаунт в общий пул (Antigravity #2, Codex #2 или любой свой ИИ)</div>
      <div class="field-row" style="gap:8px;flex-wrap:wrap;align-items:flex-end;">
        <div class="field">
          <label for="fa-provider">Провайдер</label>
          <select class="input" id="fa-provider">
            ${PROVIDER_OPTIONS.map((o) => `<option value="${esc(o.id)}">${esc(o.name)}</option>`).join('')}
          </select>
        </div>
        <div class="field"><label for="fa-custom-name">Свой ИИ (если custom)</label><input class="input" id="fa-custom-name" type="text" placeholder="OpenRouter" /></div>
        <div class="field"><label for="fa-label">Метка аккаунта</label><input class="input" id="fa-label" type="text" placeholder="Аккаунт #2" /></div>
        <div class="field"><label for="fa-plan">План</label><input class="input" id="fa-plan" type="text" value="Pro" style="width:90px;" /></div>
        <div class="field"><label for="fa-limit">Лимит %</label><input class="input" id="fa-limit" type="number" min="0" max="100" step="0.1" value="100" style="width:90px;" /></div>
        <div class="field"><label for="fa-last-hour">1 час</label><input class="input" id="fa-last-hour" type="number" min="0" step="1000" value="0" style="width:105px;" /></div>
        <div class="field"><label for="fa-today">День</label><input class="input" id="fa-today" type="number" min="0" step="1000" value="0" style="width:110px;" /></div>
        <div class="field"><label for="fa-month">Месяц</label><input class="input" id="fa-month" type="number" min="0" step="1000" value="0" style="width:115px;" /></div>
        <button type="button" class="btn btn-sm btn-primary" data-action="save-fleet-account">Сохранить</button>
        <button type="button" class="btn btn-sm" data-action="toggle-fleet-add-account">Отмена</button>
      </div>
    </div>` : '';

  return `
    <div class="panel" id="fleet-economics-panel">
      <div class="panel-head">
        <div>
          <div class="panel-title">⚡ Флот · Токены, волны, лимиты и мультиаккаунты</div>
          <div class="section-sub">Совокупный учёт нескольких аккаунтов Antigravity, Codex и любых других ИИ</div>
        </div>
        <div class="inline-actions" style="flex-wrap:wrap;gap:6px;">
          ${PERIODS.map((p) => `<button type="button" class="btn btn-sm ${curPeriod === p.key ? 'btn-primary' : ''}" data-action="set-usage-period" data-period="${esc(p.key)}">${esc(p.label)}</button>`).join('')}
          <button type="button" class="btn btn-sm ${scaleMode === 'linear' ? 'btn-primary' : ''}" data-action="set-fleet-scale" data-scale="linear">Линейная</button>
          <button type="button" class="btn btn-sm ${scaleMode === 'log' ? 'btn-primary' : ''}" data-action="set-fleet-scale" data-scale="log">Лог</button>
        </div>
      </div>
      <div class="panel-body">
        <div class="kpi-grid" style="margin-bottom:10px;">
          <div class="kpi-card">
            <div class="kpi-label"><span>Всего (пул аккаунтов)</span><span class="pill pill-info">${esc(PERIODS.find((p) => p.key === curPeriod)?.label || curPeriod)}</span></div>
            <div class="kpi-value mono" style="white-space:nowrap;">${esc(fmtCompact(periodTotal))}</div>
            <div class="kpi-sub">Все включённые аккаунты</div>
          </div>
          <div class="kpi-card">
            <div class="kpi-label"><span>Среднее на задачу</span></div>
            <div class="kpi-value mono" style="white-space:nowrap;">${esc(fmtCompact(waveSum.avgPerTask || 0))}</div>
            <div class="kpi-sub">На волну: ${esc(fmtCompact(waveSum.avgPerWave || 0))} (${esc(waveSum.taskCount || 0)} зад.)</div>
          </div>
          <div class="kpi-card">
            <div class="kpi-label"><span>Кэш-хит</span></div>
            <div class="kpi-value mono" style="white-space:nowrap;">${esc(periodCacheHit)}%</div>
            <div class="kpi-sub">По локальным логам</div>
          </div>
          <div class="kpi-card">
            <div class="kpi-label"><span>Пул лимитов</span></div>
            <div class="kpi-value mono" style="white-space:nowrap;">${avgRem !== null && avgRem !== undefined ? `${esc(avgRem)}%` : '—'}</div>
            <div class="kpi-sub">По ${esc(poolSum.providersWithQuota || 0)} ИИ с квотами</div>
          </div>
          <div class="kpi-card">
            <div class="kpi-label"><span>Аккаунты в пуле</span></div>
            <div class="kpi-value mono" style="white-space:nowrap;">${esc(poolSum.enabledAccounts ?? accounts.filter((a) => a.enabled).length)} / ${esc(poolSum.totalAccounts ?? accounts.length)}</div>
            <div class="kpi-sub">Провайдеров: ${esc(provRows.length)}</div>
          </div>
        </div>

        <div class="split-2" style="margin-bottom:10px;">
          <div class="sub-box">
            <div class="inline-actions" style="justify-content:space-between;margin-bottom:8px;">
              <strong>Шкала токенов по ИИ (${scaleMode === 'log' ? 'логарифм' : 'линейная'})</strong>
              <span class="section-sub">Агрегация по всем аккаунтам</span>
            </div>
            ${provBarsHtml}
          </div>

          <div class="sub-box">
            <div class="inline-actions" style="justify-content:space-between;margin-bottom:8px;flex-wrap:wrap;gap:6px;">
              <strong>Динамика: ${chartMode === 'hourly' ? '24 часа' : '14 дней'}</strong>
              <div class="inline-actions" style="gap:4px;">
                <button type="button" class="btn btn-sm ${chartMode === 'hourly' ? 'btn-primary' : ''}" data-action="set-usage-chart-mode" data-mode="hourly">По часам (24ч)</button>
                <button type="button" class="btn btn-sm ${chartMode === 'daily' ? 'btn-primary' : ''}" data-action="set-usage-chart-mode" data-mode="daily">По дням (14д)</button>
              </div>
            </div>
            ${chartMode === 'hourly' ? renderHourlyChartSvg(usage?.hourlySeries || []) : renderMiniDailySvg(usage?.dailySeries || [])}
          </div>
        </div>

        <div class="split-2" style="margin-bottom:10px;">
          <div class="sub-box">
            <div class="inline-actions" style="justify-content:space-between;margin-bottom:8px;">
              <strong>Панель лимитов (% осталось)</strong>
              <span class="section-sub">Совокупный пул</span>
            </div>
            ${quotaRowsHtml || '<div class="section-sub">Нет данных по квотам.</div>'}
          </div>

          <div class="sub-box" style="overflow-x:auto;">
            <div class="inline-actions" style="justify-content:space-between;margin-bottom:8px;">
              <strong>Затраты по волнам и задачам</strong>
              <span class="section-sub mono">Всего: ${esc(fmtCompact(waveSum.totalTokens || 0))}</span>
            </div>
            <table style="width:100%;border-collapse:collapse;">
              <thead>
                <tr>
                  <th style="text-align:left;">Волна</th>
                  <th style="text-align:left;">Контур</th>
                  <th style="text-align:right;">Задач</th>
                  <th style="text-align:right;">Токены</th>
                  <th style="text-align:right;">На задачу</th>
                  <th style="text-align:right;">Зап.</th>
                  <th style="text-align:left;">ИИ</th>
                </tr>
              </thead>
              <tbody>${waveRowsHtml}</tbody>
            </table>
            ${bgNoteHtml}
          </div>
        </div>

        <div class="sub-box" style="overflow-x:auto;">
          <div class="inline-actions" style="justify-content:space-between;margin-bottom:8px;flex-wrap:wrap;gap:6px;">
            <strong>Мультиаккаунтный пул (${esc(accounts.length)})</strong>
            <button type="button" class="btn btn-sm btn-primary" data-action="toggle-fleet-add-account">+ Добавить аккаунт</button>
          </div>
          ${addFormHtml}
          <table style="width:100%;border-collapse:collapse;">
            <thead>
              <tr>
                <th style="text-align:left;">Статус</th>
                <th style="text-align:left;">ИИ</th>
                <th style="text-align:left;">Аккаунт</th>
                <th style="text-align:left;">План</th>
                <th style="text-align:right;">1ч</th>
                <th style="text-align:right;">День</th>
                <th style="text-align:right;">Мес</th>
                <th style="text-align:right;">Лимит</th>
                <th style="text-align:left;">Заметка / сброс</th>
                <th style="text-align:right;">Действие</th>
              </tr>
            </thead>
            <tbody>${accountRowsHtml || '<tr><td colspan="10" class="section-sub">Нет добавленных аккаунтов.</td></tr>'}</tbody>
          </table>
        </div>
      </div>
    </div>`;
}

export async function handleFleetEconomicsAction(action, btn, deps = {}) {
  const { state, transport, refreshDashboard, render, addToast } = deps;
  if (action === 'set-fleet-scale') {
    state.fleetScale = btn.dataset.scale === 'linear' ? 'linear' : 'log';
    render?.();
    return true;
  }
  if (action === 'set-usage-chart-mode') {
    state.usageChartMode = btn.dataset.mode === 'daily' ? 'daily' : 'hourly';
    render?.();
    return true;
  }
  if (action === 'toggle-fleet-add-account') {
    state.fleetAddOpen = !state.fleetAddOpen;
    render?.();
    return true;
  }
  if (action === 'save-fleet-account') {
    const provRaw = String(document.getElementById('fa-provider')?.value || 'antigravity').trim().toLowerCase();
    const customName = String(document.getElementById('fa-custom-name')?.value || '').trim();
    const providerId = provRaw === 'custom'
      ? (customName.toLowerCase().replace(/[^a-z0-9_-]+/g, '-') || `custom-${Date.now()}`)
      : provRaw;
    const providerName = provRaw === 'custom'
      ? (customName || 'Custom AI')
      : (PROVIDER_OPTIONS.find((o) => o.id === provRaw)?.name || provRaw);
    const label = String(document.getElementById('fa-label')?.value || '').trim() || `${providerName} #2`;
    const plan = String(document.getElementById('fa-plan')?.value || 'Pro').trim() || 'Pro';
    const limitRaw = document.getElementById('fa-limit')?.value;
    const limitPct = limitRaw !== '' && limitRaw !== undefined && Number.isFinite(Number(limitRaw))
      ? Math.max(0, Math.min(100, Number(limitRaw)))
      : undefined;
    const lastHour = Math.max(0, Math.round(Number(document.getElementById('fa-last-hour')?.value || 0)));
    const today = Math.max(lastHour, Math.round(Number(document.getElementById('fa-today')?.value || 0)));
    const month = Math.max(today, Math.round(Number(document.getElementById('fa-month')?.value || 0)));
    const id = `${providerId}-${Date.now().toString(36)}`.replace(/[^a-z0-9_-]/g, '').slice(0, 64);

    const account = {
      id,
      providerId,
      providerName,
      label,
      plan,
      enabled: true,
      limitNote: 'добавлен вручную',
      tokens: { lastHour, today, week: today, month, allTime: month },
      ...(limitPct !== undefined ? { limitPct } : {}),
    };
    await transport.callTool('app_fleet_accounts', { action: 'upsert', account });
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
    const accountId = String(btn.dataset.accountId || '').trim();
    await transport.callTool('app_fleet_accounts', { action: 'remove', accountId });
    await refreshDashboard?.(true);
    addToast?.('Аккаунт удалён из общего пула');
    return true;
  }
  return false;
}
