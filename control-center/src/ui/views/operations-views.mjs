import {
  esc,
  fmtCompact,
  fmtElapsed,
  fmtNum,
  fmtResetCountdown,
  fmtUsd,
  quotaFillClass,
  renderChannelDonutSvg,
  renderDailyChartSvg,
  renderDomainHeatmapSvg,
  renderModelLeaderboardSvg,
  renderProjectViewerBridgePanel,
  renderRadialGaugeSvg,
  renderStatusPill,
} from '../components.mjs';
import { registerView } from './registry.mjs';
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
  const effortChoices = selectedModelObj && Array.isArray(selectedModelObj.supportedEfforts)
    ? selectedModelObj.supportedEfforts
    : (p.supportedEfforts || []);
  const arb = p.arbiterStats || null;

  let telemetryStrip = '';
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
    telemetryStrip = `
      <div class="sub-box">
        <div class="section-sub">Токены: сегодня <strong>${fmtCompact(wToday)}</strong> · 30д <strong>${fmtCompact(wMonth)}</strong></div>
        <div class="section-sub">Флаги CLI: <code>--model</code> · <code>--effort</code> · <code>--fallback-model</code></div>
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
          <label>Модель</label>
          ${p.providerId === 'codex' ? `<label style="font-size:11px;display:flex;gap:4px;align-items:center;cursor:pointer;"><input type="checkbox" data-action="toggle-hidden-codex" ${state.showHiddenCodex ? 'checked' : ''} /> Скрытые</label>` : ''}
        </div>
        <select class="select" data-field="model">
          ${models.map((m) => {
            const qTxt = m.quotaInfo ? ` [${m.quotaInfo.remainingPercent}%]` : (m.contextWindow ? ` [${fmtCompact(m.contextWindow)}]` : '');
            return `<option value="${esc(m.id)}" ${m.id === cfg.model ? 'selected' : ''}>${esc(m.label || m.id || 'default')}${esc(qTxt)}</option>`;
          }).join('')}
        </select>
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
    const curPeriod = state.usagePeriod || 'today';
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
                      <td class="mono">${fmtUsd(m.sortCost)} <span class="section-sub" style="color:var(--ok);">(${fmtUsd(w.cacheSavingsUsd)})</span></td>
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
