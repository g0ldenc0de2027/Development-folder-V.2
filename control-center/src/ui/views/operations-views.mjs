import {
  esc,
  fmtCompact,
  fmtElapsed,
  fmtNum,
  fmtResetCountdown,
  fmtUsd,
  quotaFillClass,
  renderDailyChartSvg,
  renderProjectViewerBridgePanel,
  renderRadialGaugeSvg,
  renderStatusPill,
} from '../components.mjs';
import { registerView } from './registry.mjs';

function renderProviderCard(p, state, { isExtended = false } = {}) {
  const cfg = p.config || {};
  const usage = state.dashboard.summaries['usage-economics'] || {};
  const provUsage = usage.byProvider?.[p.providerId] || null;
  const models = (p.models || []).filter((m) => {
    if (p.providerId === 'codex' && !state.showHiddenCodex && m.visible === false && m.id !== cfg.model) {
      return false;
    }
    return true;
  });

  const selectedModelObj = (p.models || []).find((m) => m.id === cfg.model) || p.models?.[0] || null;
  const effortChoices = (selectedModelObj?.supportedEfforts?.length ? selectedModelObj.supportedEfforts : p.supportedEfforts) || [];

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

  const modeBadge = cfg.executionMode === 'cli_headless'
    ? '<span class="pill pill-info">CLI Headless</span>'
    : cfg.executionMode === 'coordinator_native'
      ? '<span class="pill pill-ok">IDE Native</span>'
      : '<span class="pill">IDE Relay</span>';

  return `
    <div class="provider-card ${cfg.enabled ? 'enabled' : ''}" data-provider-card="${esc(p.providerId)}">
      <div class="provider-top">
        <div>
          <div class="provider-name">${esc(p.displayName)}</div>
          <div class="provider-meta">
            ${renderStatusPill(p.authStatus)}
            ${modeBadge}
            <span class="pill">${esc(p.vendor)}</span>
            <span class="pill">${models.length} мод.</span>
          </div>
        </div>
        <div class="inline-actions">
          <label class="inline-actions" style="font-size:12px;cursor:pointer;">
            <input type="checkbox" data-field="enabled" ${cfg.enabled ? 'checked' : ''} />
            <span>Вкл</span>
          </label>
          ${p.group === 'custom' ? `<button class="btn btn-sm btn-danger" data-action="remove-provider" data-provider="${esc(p.providerId)}">✕</button>` : ''}
        </div>
      </div>

      ${telemetryStrip}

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
        <div class="section-sub">${p.scoreboard?.cooldownUntilUtc ? `Cooldown до ${esc(p.scoreboard.cooldownUntilUtc)}` : `CLI: ${esc(p.cliVersion)}`}</div>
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
    const pol = fleet.policies || {};
    const search = String(state.fleetSearch || '').trim().toLowerCase();

    const filteredExt = extended.filter((p) => {
      if (state.extendedFilter === 'enabled' && !p.config?.enabled) return false;
      if (state.extendedFilter === 'cli' && p.config?.executionMode !== 'cli_headless') return false;
      if (state.extendedFilter === 'ide' && p.config?.executionMode !== 'relay_workbench') return false;
      if (search && !`${p.displayName} ${p.vendor} ${p.providerId}`.toLowerCase().includes(search)) return false;
      return true;
    });

    return `
      <div class="panel">
        <div class="panel-head">
          <div class="panel-title">Стартовое ядро ИИ (Antigravity · ChatGPT/Codex · Claude Code)</div>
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
          <div class="panel-title">Расширяемая экосистема ИИ и IDE (${extended.length})</div>
          <div class="inline-actions">
            <input class="input" style="width:170px;" id="fleet-search-input" placeholder="Фильтр по названию..." value="${esc(state.fleetSearch || '')}" />
            <button class="btn btn-sm ${state.extendedFilter === 'all' ? 'btn-primary' : ''}" data-action="filter-extended" data-filter="all">Все (${extended.length})</button>
            <button class="btn btn-sm ${state.extendedFilter === 'enabled' ? 'btn-primary' : ''}" data-action="filter-extended" data-filter="enabled">Включены</button>
            <button class="btn btn-sm ${state.extendedFilter === 'cli' ? 'btn-primary' : ''}" data-action="filter-extended" data-filter="cli">CLI</button>
            <button class="btn btn-sm ${state.extendedFilter === 'ide' ? 'btn-primary' : ''}" data-action="filter-extended" data-filter="ide">IDE Relay</button>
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
          <div class="panel-title">Маршрутизация и Защитные Правила (Guardrails)</div>
          <button class="btn btn-sm btn-primary" data-action="save-policies">Сохранить политики</button>
        </div>
        <div class="panel-body">
          <div class="field-row">
            <label class="inline-actions" style="cursor:pointer;">
              <input type="checkbox" id="pol-cross-vendor" ${pol.crossVendorRequired ? 'checked' : ''} />
              <span>Строгий Cross-Vendor Review (вендор ревью ≠ вендор кода)</span>
            </label>
            <label class="inline-actions" style="cursor:pointer;">
              <input type="checkbox" id="pol-failover" ${pol.enableFailover ? 'checked' : ''} />
              <span>Авто-Failover при падении / таймауте</span>
            </label>
          </div>
          <div class="field-row">
            <div class="field"><label>Max Parallel Wave</label><input class="input" type="number" id="pol-max-parallel" min="1" max="8" value="${esc(pol.maxParallelWave || 3)}" /></div>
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
    const periods = [
      { key: 'today', label: 'Сегодня' },
      { key: 'week', label: 'Неделя (7 дн.)' },
      { key: 'month', label: 'Месяц (30 дн.)' },
      { key: 'allTime', label: 'Всё время' },
    ];
    const curPeriod = state.usagePeriod || 'today';
    const ag = byProv.antigravity?.quota;
    const agModels = ag?.modelsWithQuota || [];
    const codexQ = byProv.codex?.quota;
    const models = usage.modelsBreakdown || [];

    return `
      <div class="panel">
        <div class="panel-head">
          <div class="panel-title">Сводка токенов, кэша и расчётной стоимости</div>
          <div class="inline-actions">
            ${periods.map((p) => `<button class="btn btn-sm ${curPeriod === p.key ? 'btn-primary' : ''}" data-action="set-usage-period" data-period="${esc(p.key)}">${esc(p.label)}</button>`).join('')}
            <button class="btn btn-sm" data-action="refresh-usage">🔄 Обновить метрики</button>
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
            <div class="panel-title">Antigravity — Живые квоты 20 моделей и кредиты</div>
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
                  <div class="section-sub">Использовано ${codexQ.primary.usedPercent}% · Сброс ${fmtResetCountdown(codexQ.primary.resetsAtIso)} · Кредиты: ${codexQ.credits?.unlimited ? 'безлимит' : (codexQ.credits?.balance || '0')}</div>
                </div>
              </div>` : '<div class="section-sub">Codex rate-limit ещё не зафиксирован в локальных сессиях.</div>'}

            <div class="table-wrap">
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
          <div class="panel-title">Полная таблица по каждой модели (${esc(periods.find((x) => x.key === curPeriod)?.label)})</div>
          <span class="section-sub">Токены, контекст, тарифы $/1M и экономия кэша</span>
        </div>
        <div class="panel-body">
          <div class="table-wrap">
            <table class="cc-table">
              <thead>
                <tr><th>Провайдер</th><th>Модель</th><th>Контекст / Квота</th><th>In / Cached / Out / Reas.</th><th>Итого ток.</th><th>Тариф $/1M</th><th>Оценка $ (Сберёг кэш)</th><th></th></tr>
              </thead>
              <tbody>
                ${models.map((m) => {
                  const w = m.windows?.[curPeriod] || {};
                  const rateKey = `${m.providerId}:${m.modelId}`;
                  return `
                    <tr>
                      <td><span class="pill">${esc(m.providerId)}</span></td>
                      <td><strong>${esc(m.displayName)}</strong><div class="section-sub mono">${esc(m.modelId)}</div></td>
                      <td class="section-sub">
                        ${m.contextWindow ? `ctx ${fmtCompact(m.contextWindow)}` : '—'}
                        ${m.quotaInfo ? `<div>квота ${m.quotaInfo.remainingPercent}%</div>` : ''}
                      </td>
                      <td class="mono section-sub">${fmtCompact(w.inputTokens)} / ${fmtCompact(w.cachedInputTokens)} / ${fmtCompact(w.outputTokens)} / ${fmtCompact(w.reasoningOutputTokens)}</td>
                      <td class="mono"><strong>${fmtCompact(w.totalTokens)}</strong></td>
                      <td class="mono section-sub">
                        ${m.rate.inputPer1M} / ${m.rate.cachedInputPer1M} / ${m.rate.outputPer1M}
                        <div><span class="pill">${m.rate.billingMode === 'api_payg' ? 'API' : 'Подписка'}</span></div>
                      </td>
                      <td class="mono">${fmtUsd(w.estimatedApiCostUsd)} <span class="section-sub" style="color:var(--ok);">(${fmtUsd(w.cacheSavingsUsd)})</span></td>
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
