import { createAntigravityTransport } from './transport.mjs';

const transport = createAntigravityTransport();

const state = {
  dashboard: null,
  activeTab: 'mission-control',
  hostCaps: {},
  autoRefresh: true,
  refreshTimer: null,
  loading: true,
  selectedManifest: '',
  queueFilter: 'all',
  extendedFilter: 'all',
  showHiddenCodex: false,
  usagePeriod: 'today',
  selectedTicketId: null,
  ticketOverrides: {},
  artifactModal: null,
  pricingModal: null,
  addProviderModal: false,
  confirmModal: null,
  selectedLogSource: '',
  logContent: '',
  logTitle: '',
  logFilter: 'ALL',
  logSearch: '',
  toasts: [],
};

function esc(val) {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function fmtNum(n) {
  const num = Number(n || 0);
  return Number.isFinite(num) ? Math.round(num).toLocaleString('ru-RU') : '0';
}

function fmtCompact(n) {
  const num = Number(n || 0);
  if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(2)}M`;
  if (num >= 1_000) return `${(num / 1_000).toFixed(1)}K`;
  return String(Math.round(num));
}

function fmtUsd(n) {
  const num = Number(n || 0);
  if (!Number.isFinite(num) || num === 0) return '$0.00';
  return num < 0.01 ? `$${num.toFixed(4)}` : `$${num.toFixed(2)}`;
}

function fmtResetCountdown(iso) {
  if (!iso) return '—';
  const target = Date.parse(iso);
  if (!Number.isFinite(target)) return iso;
  const diffMs = target - Date.now();
  if (diffMs <= 0) return 'сброшено / обновляется';
  const totalMin = Math.round(diffMs / 60000);
  if (totalMin < 60) return `через ${totalMin} мин`;
  const hrs = Math.floor(totalMin / 60);
  const mins = totalMin % 60;
  if (hrs >= 24) {
    const days = Math.floor(hrs / 24);
    return `через ${days}д ${hrs % 24}ч`;
  }
  return `через ${hrs}ч ${mins}м`;
}

function fmtElapsed(startedIso) {
  if (!startedIso) return '—';
  const sec = Math.max(0, Math.floor((Date.now() - Date.parse(startedIso)) / 1000));
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function quotaFillClass(remainingPct) {
  if (remainingPct === null || remainingPct === undefined) return 'fill-ok';
  if (remainingPct < 20) return 'fill-danger';
  if (remainingPct < 50) return 'fill-warn';
  return 'fill-ok';
}

function addToast(message, kind = 'ok') {
  const id = `${Date.now()}-${Math.random().toString(16).slice(2, 6)}`;
  state.toasts.push({ id, message, kind });
  renderToasts();
  setTimeout(() => {
    state.toasts = state.toasts.filter((t) => t.id !== id);
    renderToasts();
  }, 4200);
}

function renderToasts() {
  let stack = document.getElementById('toast-stack');
  if (!stack) return;
  stack.innerHTML = state.toasts
    .map((t) => `<div class="toast ${t.kind === 'err' ? 'toast-err' : 'toast-ok'}">${esc(t.message)}</div>`)
    .join('');
}

async function refreshDashboard(skipPrFetch = true) {
  try {
    const data = await transport.callTool('app_get_dashboard', { skipPrFetch });
    if (data) {
      state.dashboard = data;
      const manifests = data.summaries?.['queue-workbenches']?.manifests || [];
      if (!state.selectedManifest && manifests.length > 0) {
        state.selectedManifest = manifests[0];
      }
    }
  } catch (err) {
    addToast(err.message || 'Ошибка обновления данных', 'err');
  } finally {
    state.loading = false;
    render();
  }
}

function renderStatusPill(status) {
  const s = String(status || '').toUpperCase();
  if (['READY', 'READY_CLI', 'READY_LIVE_LS', 'READY_NATIVE', 'SUCCESS', 'CLEAN', 'CALIBRATED', 'APPROVED_FOR_CANONICAL_PR', 'COMPLETED'].includes(s)) {
    return `<span class="pill pill-ok">${esc(status)}</span>`;
  }
  if (['RUNNING', 'READY_FOR_CROSS_VENDOR_REVIEW', 'PENDING', 'RELAY_WORKBENCH'].includes(s)) {
    return `<span class="pill pill-info">${esc(status)}</span>`;
  }
  if (['AUTH_REQUIRED', 'WARN', 'REWORK_REQUIRED', 'PROVISIONED'].includes(s) || s.startsWith('CALIBRATING')) {
    return `<span class="pill pill-warn">${esc(status)}</span>`;
  }
  if (['FAILURE', 'FAILED', 'ESCALATED_TO_COORDINATOR', 'NOT_INSTALLED', 'STOPPED'].includes(s)) {
    return `<span class="pill pill-danger">${esc(status)}</span>`;
  }
  return `<span class="pill">${esc(status || '—')}</span>`;
}

function renderMissionControl() {
  const d = state.dashboard;
  const mc = d.summaries['mission-control'] || {};
  const fleet = d.summaries['fleet-models'] || {};
  const usage = d.summaries['usage-economics'] || {};
  const queue = d.summaries['queue-workbenches'] || {};
  const prs = d.summaries['pr-release-gate'] || {};

  const activeJobs = mc.activeJobs || [];
  const extProcs = mc.externalProcesses || [];
  const activeTotal = activeJobs.length + extProcs.length;

  const agQuota = usage.byProvider?.antigravity?.quota?.lowestQuotaPercent;
  const codexRem = usage.byProvider?.codex?.quota?.primary?.remainingPercent;
  const totToday = usage.totals?.today || {};
  const totMonth = usage.totals?.month || {};
  const tickets = queue.tickets || [];
  const reviewCount = tickets.filter((t) => t.status === 'READY_FOR_CROSS_VENDOR_REVIEW').length;

  const alertsHtml = (d.alerts || []).length > 0
    ? `<div class="alert-list">${d.alerts.map((a) => `
        <div class="alert-item ${a.severity === 'danger' ? 'alert-danger' : 'alert-warn'}">
          <div><strong>${esc(a.title)}</strong> — <span class="section-sub">${esc(a.message)}</span></div>
          <span class="pill">${esc(a.code)}</span>
        </div>`).join('')}</div>`
    : `<div class="section-sub">Критических предупреждений и коллизий не обнаружено.</div>`;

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
    : `<div class="section-sub">Внутренних фоновых процессов Control Center сейчас не запущено.</div>`;

  const extHtml = extProcs.length > 0
    ? `<div class="chips-row">${extProcs.map((p) => `<span class="pill pill-info">PID ${esc(p.pid)} · ${esc(p.name)}</span>`).join('')}</div>`
    : `<div class="section-sub">Внешних CLI-процессов не обнаружено.</div>`;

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
        <div class="kpi-label">Активные воркеры</div>
        <div class="kpi-value">${activeTotal}</div>
        <div class="kpi-sub">Управляемых: ${activeJobs.length} · Внешних: ${extProcs.length}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Токены сегодня / месяц</div>
        <div class="kpi-value">${fmtCompact(totToday.totalTokens)} / ${fmtCompact(totMonth.totalTokens)}</div>
        <div class="kpi-sub">API эквивалент: ${fmtUsd(totToday.estimatedApiCostUsd)} / ${fmtUsd(totMonth.estimatedApiCostUsd)}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Живые квоты (мин.)</div>
        <div class="kpi-value">${agQuota !== null && agQuota !== undefined ? `${agQuota}%` : '—'} · ${codexRem !== null && codexRem !== undefined ? `${codexRem}%` : '—'}</div>
        <div class="kpi-sub">Antigravity (мин. модель) · Codex (окно)</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Очередь и Ревью</div>
        <div class="kpi-value">${reviewCount} / ${tickets.length}</div>
        <div class="kpi-sub">На кросс-вендор ревью · Коллизий: ${(queue.collisions || []).length}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">GitHub PR Gate</div>
        <div class="kpi-value">${prs.totalReady || 0} / ${prs.totalOpen || 0}</div>
        <div class="kpi-sub">CI Green & CLEAN из открытых</div>
      </div>
    </div>

    <div class="panel">
      <div class="panel-head">
        <div class="panel-title">Оперативные действия и Алерты</div>
        <div class="inline-actions">
          <button class="btn btn-primary btn-sm" data-action="run-wave" ${mc.queuePaused ? 'disabled' : ''}>▶ Запустить волну (${esc(state.selectedManifest || 'tickets-manifest.json')})</button>
          <button class="btn btn-sm" data-action="run-doctor">🩺 Проверить Doctor</button>
          <button class="btn btn-sm" data-action="probe-fleet">🔄 Опросить модели и квоты</button>
        </div>
      </div>
      <div class="panel-body">
        ${alertsHtml}
        ${doctorHtml}
      </div>
    </div>

    <div class="panel">
      <div class="panel-head">
        <div class="panel-title">Живая матрица запусков</div>
        <span class="section-sub">Реестр процессов Control Center</span>
      </div>
      <div class="panel-body">
        ${jobsRows}
        <div>
          <div class="section-sub" style="margin-bottom:4px;">Внешние CLI-процессы в системе:</div>
          ${extHtml}
        </div>
      </div>
    </div>
  `;
}

function renderProviderCard(p, { isExtended = false } = {}) {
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

  // Mini quota / tokens strip inside provider card
  let telemetryStrip = '';
  if (p.providerId === 'antigravity') {
    const q = provUsage?.quota;
    const selQuota = selectedModelObj?.quotaInfo?.remainingPercent ?? q?.lowestQuotaPercent;
    const credits = q?.planStatus;
    telemetryStrip = `
      <div style="background:var(--bg-1);border:1px solid var(--border-1);border-radius:7px;padding:7px 9px;display:flex;flex-direction:column;gap:5px;">
        <div class="inline-actions" style="justify-content:space-between;">
          <span class="section-sub">Квота модели: <strong>${selQuota !== null && selQuota !== undefined ? `${selQuota}%` : '—'}</strong></span>
          <span class="section-sub">${credits ? `План ${esc(credits.planName)} · Prompt ${fmtNum(credits.availablePromptCredits)} / Flow ${fmtNum(credits.availableFlowCredits)}` : esc(p.source)}</span>
        </div>
        ${selQuota !== null && selQuota !== undefined ? `<div class="progress-track"><div class="progress-fill ${quotaFillClass(selQuota)}" style="width:${Math.max(0, Math.min(100, selQuota))}%"></div></div>` : ''}
      </div>`;
  } else if (p.providerId === 'codex') {
    const rl = provUsage?.quota?.primary;
    const rem = rl?.remainingPercent;
    const wToday = provUsage?.windows?.today?.totalTokens || 0;
    const wMonth = provUsage?.windows?.month?.totalTokens || 0;
    telemetryStrip = `
      <div style="background:var(--bg-1);border:1px solid var(--border-1);border-radius:7px;padding:7px 9px;display:flex;flex-direction:column;gap:5px;">
        <div class="inline-actions" style="justify-content:space-between;">
          <span class="section-sub">Лимит окна: <strong>${rl ? `${rem}% осталось (${rl.usedPercent}% исп.)` : 'нет данных'}</strong></span>
          <span class="section-sub">${rl?.resetsAtIso ? `Сброс ${fmtResetCountdown(rl.resetsAtIso)}` : ''}</span>
        </div>
        ${rl ? `<div class="progress-track"><div class="progress-fill ${quotaFillClass(rem)}" style="width:${Math.max(0, Math.min(100, rem))}%"></div></div>` : ''}
        <div class="section-sub">Токены: сегодня <strong>${fmtCompact(wToday)}</strong> · 30д <strong>${fmtCompact(wMonth)}</strong> · Контекст ${selectedModelObj?.contextWindow ? fmtCompact(selectedModelObj.contextWindow) : 'до 500K'}</div>
      </div>`;
  } else if (p.providerId === 'claude') {
    const wToday = provUsage?.windows?.today?.totalTokens || 0;
    const wMonth = provUsage?.windows?.month?.totalTokens || 0;
    telemetryStrip = `
      <div style="background:var(--bg-1);border:1px solid var(--border-1);border-radius:7px;padding:7px 9px;">
        <div class="section-sub">Токены: сегодня <strong>${fmtCompact(wToday)}</strong> · 30д <strong>${fmtCompact(wMonth)}</strong> · Режим: CLI (--model / --effort / --fallback-model)</div>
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
          ${p.providerId === 'codex' ? `<label style="font-size:11px;display:flex;gap:4px;align-items:center;cursor:pointer;"><input type="checkbox" data-action="toggle-hidden-codex" ${state.showHiddenCodex ? 'checked' : ''} /> Показать скрытые</label>` : ''}
        </div>
        <select class="select" data-field="model">
          ${models.map((m) => {
            const qTxt = m.quotaInfo ? ` [${m.quotaInfo.remainingPercent}%]` : (m.contextWindow ? ` [${fmtCompact(m.contextWindow)}]` : '');
            return `<option value="${esc(m.id)}" ${m.id === cfg.model ? 'selected' : ''}>${esc(m.label || m.id || 'default')}${esc(qTxt)}</option>`;
          }).join('')}
        </select>
      </div>

      <div class="inline-actions">
        <input class="input" style="flex:1;" placeholder="Добавить новый slug модели..." data-field="newCustomModel" />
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

function renderFleetModels() {
  const fleet = state.dashboard.summaries['fleet-models'] || {};
  const primary = fleet.primary || [];
  const extended = fleet.extended || [];
  const pol = fleet.policies || {};

  const filteredExt = extended.filter((p) => {
    if (state.extendedFilter === 'enabled') return Boolean(p.config?.enabled);
    if (state.extendedFilter === 'cli') return p.config?.executionMode === 'cli_headless';
    if (state.extendedFilter === 'ide') return p.config?.executionMode === 'relay_workbench';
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
          ${primary.map((p) => renderProviderCard(p, { isExtended: false })).join('')}
        </div>
      </div>
    </div>

    <div class="panel">
      <div class="panel-head">
        <div class="panel-title">Расширяемая экосистема ИИ и IDE (${extended.length})</div>
        <div class="inline-actions">
          <button class="btn btn-sm ${state.extendedFilter === 'all' ? 'btn-primary' : ''}" data-action="filter-extended" data-filter="all">Все (${extended.length})</button>
          <button class="btn btn-sm ${state.extendedFilter === 'enabled' ? 'btn-primary' : ''}" data-action="filter-extended" data-filter="enabled">Включены</button>
          <button class="btn btn-sm ${state.extendedFilter === 'cli' ? 'btn-primary' : ''}" data-action="filter-extended" data-filter="cli">CLI</button>
          <button class="btn btn-sm ${state.extendedFilter === 'ide' ? 'btn-primary' : ''}" data-action="filter-extended" data-filter="ide">IDE Relay</button>
        </div>
      </div>
      <div class="panel-body">
        <div class="cards-grid-compact">
          ${filteredExt.map((p) => renderProviderCard(p, { isExtended: true })).join('')}
        </div>
      </div>
    </div>

    <div class="panel" id="policies-panel">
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
          <div class="field">
            <label>Max Parallel Wave</label>
            <input class="input" type="number" id="pol-max-parallel" min="1" max="8" value="${esc(pol.maxParallelWave || 3)}" />
          </div>
          <div class="field">
            <label>Таймаут по умолчанию (мин)</label>
            <input class="input" type="number" id="pol-timeout" min="5" max="120" value="${esc(pol.defaultTimeoutMinutes || 25)}" />
          </div>
          <div class="field">
            <label>Попыток по умолчанию</label>
            <input class="input" type="number" id="pol-attempts" min="1" max="5" value="${esc(pol.defaultMaxAttempts || 2)}" />
          </div>
          <div class="field">
            <label>Порядок Failover (через запятую)</label>
            <input class="input" id="pol-failover-order" value="${esc((pol.failoverOrder || []).join(', '))}" />
          </div>
        </div>
        <div>
          <div class="section-sub" style="margin-bottom:6px;">Замок CTRL-03 (неизменяемая защита Control Plane — внешним воркбенчам запрещено):</div>
          <div class="chips-row">
            ${(pol.ctrl03ProtectedPaths || []).map((cp) => `<span class="chip-path">🔒 ${esc(cp)}</span>`).join('')}
          </div>
        </div>
      </div>
    </div>
  `;
}

function renderUsageEconomics() {
  const usage = state.dashboard.summaries['usage-economics'] || {};
  const tot = usage.totals || {};
  const byProv = usage.byProvider || {};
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
        <div class="panel-title">Расход токенов и расчётная стоимость по периодам</div>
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
              <div class="kpi-card" style="cursor:pointer;${curPeriod === p.key ? 'border-color:var(--accent);' : ''}" data-action="set-usage-period" data-period="${esc(p.key)}">
                <div class="kpi-label">${esc(p.label)}</div>
                <div class="kpi-value">${fmtCompact(b.totalTokens)} <span class="section-sub">ток.</span></div>
                <div class="kpi-sub">Кэш: ${b.cacheHitPercent || 0}% · Сессий: ${b.sessions || 0} · ~<strong>${fmtUsd(b.estimatedApiCostUsd)}</strong></div>
              </div>`;
          }).join('')}
        </div>
      </div>
    </div>

    <div class="cards-grid">
      <div class="panel">
        <div class="panel-head">
          <div class="panel-title">Antigravity — Квоты и Кредиты</div>
          <span class="pill pill-ok">${esc(ag?.planStatus?.planName || 'Pro')}</span>
        </div>
        <div class="panel-body">
          ${ag?.planStatus ? `
            <div class="field-row">
              <div class="kpi-card"><div class="kpi-label">Prompt Credits</div><div class="kpi-value">${fmtNum(ag.planStatus.availablePromptCredits)}</div><div class="kpi-sub">из ${fmtNum(ag.planStatus.monthlyPromptCredits)} / мес</div></div>
              <div class="kpi-card"><div class="kpi-label">Flow Credits</div><div class="kpi-value">${fmtNum(ag.planStatus.availableFlowCredits)}</div><div class="kpi-sub">из ${fmtNum(ag.planStatus.monthlyFlowCredits)} / мес</div></div>
            </div>` : '<div class="section-sub">Снимок плана недоступен — нажмите Обновить при запущенной IDE.</div>'}
          <div class="table-wrap" style="max-height:260px;overflow-y:auto;">
            <table class="cc-table">
              <thead><tr><th>Модель Antigravity</th><th>Остаток квоты</th><th>Сброс</th></tr></thead>
              <tbody>
                ${agModels.length > 0 ? agModels.map((m) => `
                  <tr>
                    <td>${esc(m.label)}</td>
                    <td style="min-width:130px;">
                      <div class="inline-actions" style="justify-content:space-between;"><span class="mono">${m.remainingPercent}%</span></div>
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
          <div class="panel-title">ChatGPT / Codex и Anthropic Claude — Лимиты и Токены</div>
          ${codexQ?.planType ? `<span class="pill pill-info">Codex ${esc(codexQ.planType)}</span>` : ''}
        </div>
        <div class="panel-body">
          ${codexQ?.primary ? `
            <div style="background:var(--bg-1);border:1px solid var(--border-1);border-radius:8px;padding:10px;">
              <div class="inline-actions" style="justify-content:space-between;margin-bottom:5px;">
                <strong>Codex Rate Limit (${esc(Math.round((codexQ.primary.windowMinutes || 0) / 60))}ч окно)</strong>
                <span class="mono">${codexQ.primary.remainingPercent}% свободно (${codexQ.primary.usedPercent}% занято)</span>
              </div>
              <div class="progress-track"><div class="progress-fill ${quotaFillClass(codexQ.primary.remainingPercent)}" style="width:${codexQ.primary.remainingPercent}%"></div></div>
              <div class="section-sub" style="margin-top:5px;">Сброс: ${fmtResetCountdown(codexQ.primary.resetsAtIso)} · Кредиты: ${codexQ.credits?.unlimited ? 'безлимит' : (codexQ.credits?.balance || '0')}</div>
            </div>` : '<div class="section-sub">Codex rate-limit ещё не зафиксирован в локальных сессиях.</div>'}

          <div class="table-wrap">
            <table class="cc-table">
              <thead><tr><th>Провайдер (${esc(periods.find((x) => x.key === curPeriod)?.label)})</th><th>Input</th><th>Cached</th><th>Output</th><th>Total</th><th>API эквив.</th></tr></thead>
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
        <div class="panel-title">Детализация по каждой модели (${esc(periods.find((x) => x.key === curPeriod)?.label)})</div>
        <span class="section-sub">Подписка vs API · Тарифы редактируются в 1 клик</span>
      </div>
      <div class="panel-body">
        <div class="table-wrap">
          <table class="cc-table">
            <thead>
              <tr><th>Провайдер</th><th>Модель</th><th>Контекст / Квота</th><th>Токены (In / Cached / Out)</th><th>Итого ток.</th><th>Тариф $/1M (In/Cache/Out)</th><th>Оценка $</th><th></th></tr>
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
                    <td class="mono section-sub">${fmtCompact(w.inputTokens)} / ${fmtCompact(w.cachedInputTokens)} / ${fmtCompact(w.outputTokens)}</td>
                    <td class="mono"><strong>${fmtCompact(w.totalTokens)}</strong></td>
                    <td class="mono section-sub">
                      ${m.rate.inputPer1M} / ${m.rate.cachedInputPer1M} / ${m.rate.outputPer1M}
                      <div><span class="pill">${m.rate.billingMode === 'api_payg' ? 'API' : 'Подписка'}</span></div>
                    </td>
                    <td class="mono">${fmtUsd(w.estimatedApiCostUsd)}</td>
                    <td><button class="btn btn-sm" data-action="edit-price" data-ratekey="${esc(rateKey)}" data-in="${m.rate.inputPer1M}" data-cached="${m.rate.cachedInputPer1M}" data-out="${m.rate.outputPer1M}" data-mode="${esc(m.rate.billingMode)}">Цена</button></td>
                  </tr>`;
              }).join('')}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  `;
}

function renderQueueWorkbenches() {
  const queue = state.dashboard.summaries['queue-workbenches'] || {};
  const manifests = queue.manifests || [];
  const allTickets = queue.tickets || [];
  const filtered = allTickets.filter((t) => {
    if (state.selectedManifest && t.manifestName !== state.selectedManifest) return false;
    if (state.queueFilter === 'review') return t.status === 'READY_FOR_CROSS_VENDOR_REVIEW';
    if (state.queueFilter === 'running') return t.status === 'RUNNING';
    if (state.queueFilter === 'approved') return t.status === 'APPROVED_FOR_CANONICAL_PR' || t.status === 'MERGED';
    if (state.queueFilter === 'pending') return ['QUEUED', 'PROVISIONED', 'REWORK_REQUIRED', 'ESCALATED_TO_COORDINATOR'].includes(t.status);
    return true;
  });

  const collisions = queue.collisions || [];

  return `
    ${collisions.length > 0 ? `
      <div class="alert-item alert-warn">
        <div>
          <strong>Коллизии WriteSet между тикетами (${collisions.length})</strong> — не запускайте эти пары параллельно:
          <div class="section-sub">${collisions.map((c) => `${c.ticketA} ↔ ${c.ticketB}: ${c.sharedPaths.join(', ')}`).join(' | ')}</div>
        </div>
      </div>` : ''}

    <div class="panel">
      <div class="panel-head">
        <div class="inline-actions">
          <div class="panel-title">Очередь и Воркбенчи</div>
          <select class="select" style="width:auto;" id="manifest-select">
            <option value="" ${!state.selectedManifest ? 'selected' : ''}>Все манифесты</option>
            ${manifests.map((m) => `<option value="${esc(m)}" ${m === state.selectedManifest ? 'selected' : ''}>${esc(m)}</option>`).join('')}
          </select>
        </div>
        <div class="inline-actions">
          ${['all', 'running', 'review', 'pending', 'approved'].map((f) => `
            <button class="btn btn-sm ${state.queueFilter === f ? 'btn-primary' : ''}" data-action="set-queue-filter" data-filter="${f}">
              ${f === 'all' ? 'Все' : f === 'running' ? 'В работе' : f === 'review' ? 'На ревью' : f === 'pending' ? 'Ожидают' : 'Готово'}
            </button>`).join('')}
        </div>
      </div>
      <div class="panel-body">
        <div class="table-wrap">
          <table class="cc-table">
            <thead><tr><th>Тикет</th><th>Приор. / Репо</th><th>Статус</th><th>Агент / Модель</th><th>WriteSet</th><th>Действия</th></tr></thead>
            <tbody>
              ${filtered.map((t) => `
                <tr>
                  <td><strong>${esc(t.id)}</strong><div class="section-sub">${esc(t.title)}</div></td>
                  <td><span class="pill">${esc(t.priority)}</span> <span class="pill">${esc(t.repo || '—')}</span></td>
                  <td>${renderStatusPill(t.status)}</td>
                  <td class="section-sub">${esc(t.assignedAgent)}<div class="mono">${esc(t.model || 'default')}</div></td>
                  <td class="section-sub">${(t.writeSet || []).length} файл(ов)</td>
                  <td class="inline-actions">
                    <button class="btn btn-sm btn-primary" data-action="inspect-ticket" data-ticket="${esc(t.id)}">Управление</button>
                  </td>
                </tr>`).join('')}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  `;
}

function renderLogsScoreboard() {
  const ls = state.dashboard.summaries['logs-scoreboard'] || {};
  const jobs = ls.jobs || [];
  const files = ls.logFiles || [];
  const agents = ls.scoreboard?.agents || [];
  const audit = ls.operatorAudit || [];

  const lines = String(state.logContent || '').split(/\r?\n/);
  const filteredLines = lines.filter((ln) => {
    if (state.logFilter !== 'ALL') {
      if (state.logFilter === 'FAIL' && !/\b(FAIL|ERROR|EXCEPTION)\b/i.test(ln)) return false;
      if (state.logFilter === 'WARN' && !/\b(WARN|WARNING)\b/i.test(ln)) return false;
      if (state.logFilter === 'PASS' && !/\b(PASS|OK|SUCCESS|APPROVE)\b/i.test(ln)) return false;
    }
    if (state.logSearch && !ln.toLowerCase().includes(state.logSearch.toLowerCase())) return false;
    return true;
  });

  const coloredHtml = filteredLines.length > 0
    ? filteredLines.map((ln) => {
        const cls = /\b(FAIL|ERROR)\b/i.test(ln) ? 'log-line-fail' : /\b(WARN|WARNING)\b/i.test(ln) ? 'log-line-warn' : /\b(PASS|APPROVE|SUCCESS)\b/i.test(ln) ? 'log-line-pass' : '';
        return `<div class="${cls}">${esc(ln)}</div>`;
      }).join('')
    : '<div class="section-sub">Выберите лог выше для просмотра.</div>';

  return `
    <div class="panel">
      <div class="panel-head">
        <div class="panel-title">Просмотрщик логов ${state.logTitle ? `· ${esc(state.logTitle)}` : ''}</div>
        <div class="inline-actions">
          <select class="select" style="width:auto;max-width:260px;" id="log-source-select">
            <option value="">-- Выберите лог --</option>
            ${jobs.map((j) => `<option value="job:${esc(j.jobId)}" ${state.selectedLogSource === `job:${j.jobId}` ? 'selected' : ''}>[LIVE] ${esc(j.kind)} · ${esc(j.ticketId)} (${esc(j.status)})</option>`).join('')}
            ${files.map((f) => `<option value="file:${esc(f.name)}" ${state.selectedLogSource === `file:${f.name}` ? 'selected' : ''}>${esc(f.name)} (${Math.round(f.sizeBytes / 1024)} KB)</option>`).join('')}
          </select>
          <input class="input" style="width:150px;" id="log-search-input" placeholder="Поиск..." value="${esc(state.logSearch)}" />
          ${['ALL', 'FAIL', 'WARN', 'PASS'].map((f) => `<button class="btn btn-sm ${state.logFilter === f ? 'btn-primary' : ''}" data-action="set-log-filter" data-filter="${f}">${f}</button>`).join('')}
        </div>
      </div>
      <div class="panel-body">
        <div class="log-viewer">${coloredHtml}</div>
      </div>
    </div>

    <div class="cards-grid">
      <div class="panel">
        <div class="panel-head"><div class="panel-title">Калибровка Scoreboard</div></div>
        <div class="panel-body">
          <div class="table-wrap">
            <table class="cc-table">
              <thead><tr><th>Агент</th><th>Score</th><th>Статус</th><th>Прогонов</th><th>FirstPass</th><th>Нарушения</th></tr></thead>
              <tbody>
                ${agents.map((a) => {
                  const runs = a.stats?.runs || 0;
                  const fp = runs > 0 ? `${Math.round(((a.stats?.firstPass || 0) / runs) * 100)}%` : 'n/a';
                  return `<tr><td><strong>${esc(a.id)}</strong></td><td class="mono">${esc(a.compositeScore)}</td><td>${renderStatusPill(a.calibrationStatus)}</td><td class="mono">${runs}</td><td class="mono">${fp}</td><td class="mono">${(a.stats?.scopeViolations || 0) + (a.stats?.hygieneViolations || 0)}</td></tr>`;
                }).join('')}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      <div class="panel">
        <div class="panel-head"><div class="panel-title">Журнал действий оператора</div></div>
        <div class="panel-body">
          <div class="table-wrap" style="max-height:240px;overflow-y:auto;">
            <table class="cc-table">
              <thead><tr><th>Время UTC</th><th>Действие</th><th>Цель</th><th>Детали</th></tr></thead>
              <tbody>
                ${audit.slice(0, 25).map((e) => `
                  <tr><td class="mono section-sub">${esc(String(e.timestampUtc || '').slice(11, 19))}</td><td><span class="pill">${esc(e.action)}</span></td><td class="mono">${esc(e.target)}</td><td class="section-sub">${esc(e.summary)}</td></tr>
                `).join('')}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  `;
}

function renderPrReleaseGate() {
  const prs = state.dashboard.summaries['pr-release-gate'] || {};
  const repos = prs.repos || [];
  const caps = state.hostCaps || {};

  return `
    <div class="panel">
      <div class="panel-head">
        <div class="panel-title">GitHub PR & Hosted CI Release Gate</div>
        <div class="inline-actions">
          <button class="btn btn-sm btn-primary" data-action="refresh-prs">🔄 Обновить PR</button>
          <button class="btn btn-sm" data-action="copy-batch-summary">📋 Копировать сводку</button>
          ${caps.message ? `<button class="btn btn-sm btn-ok" data-action="send-batch-coordinator">💬 В чат Координатору</button>` : ''}
        </div>
      </div>
      <div class="panel-body">
        ${repos.length === 0 ? '<div class="section-sub">Нажмите «Обновить PR», чтобы загрузить актуальные Pull Requests через GitHub CLI.</div>' : ''}
        ${repos.map((r) => `
          <div class="panel">
            <div class="panel-head">
              <div class="panel-title">${esc(r.repoLabel)} (${(r.prs || []).length})</div>
              ${r.error ? `<span class="pill pill-danger">${esc(r.error)}</span>` : '<span class="pill pill-ok">Synced</span>'}
            </div>
            <div class="panel-body">
              ${(r.prs || []).length === 0 ? '<div class="section-sub">Открытых PR нет.</div>' : `
                <div class="table-wrap">
                  <table class="cc-table">
                    <thead><tr><th>PR</th><th>Ветка / Заголовок</th><th>CI</th><th>Merge</th><th></th></tr></thead>
                    <tbody>
                      ${r.prs.map((p) => `
                        <tr>
                          <td class="mono"><strong>#${p.number}</strong></td>
                          <td><strong>${esc(p.title)}</strong><div class="section-sub mono">${esc(p.headRefName)}</div></td>
                          <td>${renderStatusPill(p.ciStatus)}</td>
                          <td>${renderStatusPill(p.mergeStateStatus)}</td>
                          <td>${caps.openLinks ? `<button class="btn btn-sm" data-action="open-link" data-url="${esc(p.url)}">GitHub ↗</button>` : `<span class="section-sub mono">${esc(p.url)}</span>`}</td>
                        </tr>`).join('')}
                    </tbody>
                  </table>
                </div>`}
            </div>
          </div>`).join('')}
      </div>
    </div>
  `;
}

function renderExtensionHub() {
  const hub = state.dashboard.summaries['extension-hub'] || {};
  const slots = hub.slots || [];
  return `
    <div class="panel">
      <div class="panel-head">
        <div class="panel-title">Модули расширения Спринта 2 (задекларированы в capabilities.json)</div>
        <span class="pill pill-info">Плагин-архитектура готова</span>
      </div>
      <div class="panel-body">
        <div class="section-sub">Каждый модуль ниже подключается через единый реестр <code>src/modules/registry.mjs</code> без переписывания оболочки.</div>
        <div class="cards-grid">
          ${slots.map((s) => `
            <div class="provider-card">
              <div class="provider-top">
                <div>
                  <div class="provider-name">${esc(s.title)}</div>
                  <div class="provider-meta">
                    <span class="pill">Sprint ${esc(s.sprint)}</span>
                    ${s.backendReady ? '<span class="pill pill-ok">Backend CLI Ready</span>' : '<span class="pill pill-warn">Backend Missing</span>'}
                  </div>
                </div>
              </div>
              <div class="section-sub">${esc(s.description)}</div>
              <div class="chips-row">${(s.commands || []).map((c) => `<span class="chip-path">${esc(c)}</span>`).join('')}</div>
            </div>`).join('')}
        </div>
      </div>
    </div>
  `;
}

function renderTicketDrawer() {
  if (!state.selectedTicketId || !state.dashboard) return '';
  const tickets = state.dashboard.summaries['queue-workbenches']?.tickets || [];
  const t = tickets.find((x) => x.id === state.selectedTicketId);
  if (!t) return '';

  const fleet = state.dashboard.summaries['fleet-models'] || {};
  const allProviders = [...(fleet.primary || []), ...(fleet.extended || [])];
  const ov = state.ticketOverrides[t.id] || { agent: 'auto', model: '', reasoningEffort: '' };
  const chosenProv = allProviders.find((p) => p.providerId === ov.agent) || null;
  const provModels = chosenProv ? chosenProv.models : [];
  const caps = state.hostCaps || {};

  return `
    <div class="backdrop" data-action="close-drawer-backdrop">
      <div class="drawer" onclick="event.stopPropagation()">
        <div class="drawer-head">
          <div>
            <strong>${esc(t.id)}</strong> · ${renderStatusPill(t.status)}
            <div class="section-sub">${esc(t.title)}</div>
          </div>
          <button class="btn btn-sm" data-action="close-drawer">✕</button>
        </div>
        <div class="drawer-body">
          <div class="field">
            <label>WriteSet (защищённая зона файлов)</label>
            <div class="chips-row">${(t.writeSet || []).map((w) => `<span class="chip-path">${esc(w)}</span>`).join('')}</div>
          </div>

          <div class="panel">
            <div class="panel-head"><div class="panel-title">Параметры запуска тикета</div></div>
            <div class="panel-body">
              <div class="field-row">
                <div class="field">
                  <label>ИИ / Агент</label>
                  <select class="select" id="drawer-agent">
                    <option value="auto" ${ov.agent === 'auto' ? 'selected' : ''}>auto (по Scoreboard)</option>
                    ${allProviders.map((p) => `<option value="${esc(p.providerId)}" ${ov.agent === p.providerId ? 'selected' : ''}>${esc(p.displayName)}${p.config?.enabled ? '' : ' [выкл]'}</option>`).join('')}
                  </select>
                </div>
                <div class="field">
                  <label>Переопределить модель</label>
                  <select class="select" id="drawer-model">
                    <option value="">По настройкам агента</option>
                    ${provModels.filter((m) => m.id).map((m) => `<option value="${esc(m.id)}" ${ov.model === m.id ? 'selected' : ''}>${esc(m.label || m.id)}</option>`).join('')}
                  </select>
                </div>
                <div class="field">
                  <label>Effort</label>
                  <select class="select" id="drawer-effort">
                    <option value="">По настройкам</option>
                    ${['low', 'medium', 'high', 'xhigh', 'max', 'ultra'].map((e) => `<option value="${e}" ${ov.reasoningEffort === e ? 'selected' : ''}>${e}</option>`).join('')}
                  </select>
                </div>
              </div>
              <div class="inline-actions">
                <button class="btn btn-sm" data-action="ticket-cmd" data-cmd="provision" data-ticket="${esc(t.id)}">📦 Provision</button>
                <button class="btn btn-sm btn-primary" data-action="ticket-cmd" data-cmd="run" data-ticket="${esc(t.id)}">▶ Запустить</button>
                <button class="btn btn-sm" data-action="ticket-cmd" data-cmd="audit" data-ticket="${esc(t.id)}">🔍 Audit</button>
                <button class="btn btn-sm btn-ok" data-action="ticket-cmd" data-cmd="approve" data-ticket="${esc(t.id)}">✓ Approve</button>
                <button class="btn btn-sm btn-danger" data-action="ticket-cmd" data-cmd="request_changes" data-ticket="${esc(t.id)}">↺ Доработка</button>
              </div>
            </div>
          </div>

          <div class="inline-actions">
            <button class="btn btn-sm" data-action="read-ticket-artifact" data-kind="hand-in-report" data-ticket="${esc(t.id)}" ${t.handInReportReady ? '' : 'disabled'}>📄 Читать HAND-IN-REPORT</button>
            <button class="btn btn-sm" data-action="read-ticket-artifact" data-kind="git-diff" data-ticket="${esc(t.id)}" ${t.workbenchProvisioned ? '' : 'disabled'}>± Смотреть git diff</button>
            ${t.reportPath ? `<button class="btn btn-sm" data-action="open-ide-file" data-path="${esc(t.reportPath)}">📂 Открыть в IDE</button>` : ''}
            ${caps.message ? `<button class="btn btn-sm" data-action="ask-coordinator-ticket" data-ticket="${esc(t.id)}">💬 Координатору</button>` : ''}
          </div>

          ${t.lastDiagnostics ? `<div class="log-viewer">${esc(t.lastDiagnostics)}</div>` : ''}
        </div>
      </div>
    </div>
  `;
}

function renderModals() {
  if (state.pricingModal) {
    const pm = state.pricingModal;
    return `
      <div class="backdrop center" data-action="close-modal">
        <div class="modal" onclick="event.stopPropagation()">
          <div class="modal-head"><strong>Тариф модели: ${esc(pm.modelKey)}</strong><button class="btn btn-sm" data-action="close-modal">✕</button></div>
          <div class="modal-body">
            <div class="field-row">
              <div class="field"><label>Input $/1M</label><input class="input" type="number" step="0.001" id="pm-in" value="${esc(pm.inputPer1M)}" /></div>
              <div class="field"><label>Cached $/1M</label><input class="input" type="number" step="0.001" id="pm-cached" value="${esc(pm.cachedInputPer1M)}" /></div>
              <div class="field"><label>Output $/1M</label><input class="input" type="number" step="0.001" id="pm-out" value="${esc(pm.outputPer1M)}" /></div>
            </div>
            <div class="field">
              <label>Режим биллинга</label>
              <select class="select" id="pm-mode">
                <option value="subscription_included" ${pm.billingMode === 'subscription_included' ? 'selected' : ''}>Включено в подписку (справочный API-эквивалент)</option>
                <option value="api_payg" ${pm.billingMode === 'api_payg' ? 'selected' : ''}>API Pay-As-You-Go</option>
              </select>
            </div>
          </div>
          <div class="modal-foot">
            <button class="btn btn-sm" data-action="close-modal">Отмена</button>
            <button class="btn btn-sm btn-primary" data-action="save-price">Сохранить тариф</button>
          </div>
        </div>
      </div>`;
  }

  if (state.addProviderModal) {
    return `
      <div class="backdrop center" data-action="close-modal">
        <div class="modal" onclick="event.stopPropagation()">
          <div class="modal-head"><strong>Добавить новый ИИ / IDE провайдер</strong><button class="btn btn-sm" data-action="close-modal">✕</button></div>
          <div class="modal-body">
            <div class="field-row">
              <div class="field"><label>ID (латиница)</label><input class="input" id="np-id" placeholder="my-new-ai" /></div>
              <div class="field"><label>Название</label><input class="input" id="np-name" placeholder="My New AI IDE" /></div>
            </div>
            <div class="field-row">
              <div class="field"><label>Вендор</label><input class="input" id="np-vendor" placeholder="openai / google / custom" /></div>
              <div class="field"><label>Режим</label><select class="select" id="np-mode"><option value="cli_headless">CLI Headless</option><option value="relay_workbench">IDE Relay Workbench</option></select></div>
            </div>
            <div class="field-row">
              <div class="field"><label>CLI команда</label><input class="input" id="np-cmd" placeholder="mycli" /></div>
              <div class="field"><label>Флаг модели</label><input class="input" id="np-mflag" value="--model" /></div>
            </div>
            <div class="field"><label>Модели (через запятую)</label><input class="input" id="np-models" placeholder="model-v1, model-pro" /></div>
          </div>
          <div class="modal-foot">
            <button class="btn btn-sm" data-action="close-modal">Отмена</button>
            <button class="btn btn-sm btn-primary" data-action="submit-add-provider">Зарегистрировать</button>
          </div>
        </div>
      </div>`;
  }

  if (state.artifactModal) {
    return `
      <div class="backdrop center" data-action="close-modal">
        <div class="modal" style="width:min(820px,100%);" onclick="event.stopPropagation()">
          <div class="modal-head"><strong>${esc(state.artifactModal.title)}</strong><button class="btn btn-sm" data-action="close-modal">✕</button></div>
          <div class="modal-body"><div class="log-viewer">${esc(state.artifactModal.content)}</div></div>
        </div>
      </div>`;
  }

  if (state.confirmModal) {
    return `
      <div class="backdrop center" data-action="close-modal">
        <div class="modal" onclick="event.stopPropagation()">
          <div class="modal-head"><strong>${esc(state.confirmModal.title)}</strong><button class="btn btn-sm" data-action="close-modal">✕</button></div>
          <div class="modal-body"><div>${esc(state.confirmModal.message)}</div></div>
          <div class="modal-foot">
            <button class="btn btn-sm" data-action="close-modal">Отмена</button>
            <button class="btn btn-sm btn-danger" data-action="confirm-modal-ok">Подтвердить</button>
          </div>
        </div>
      </div>`;
  }
  return '';
}

function render() {
  const root = document.getElementById('app-root');
  if (!root) return;
  if (!state.dashboard) {
    root.innerHTML = `<div class="boot-loader"><div class="boot-spinner"></div><div>Подключение к DF Control Center...</div></div>`;
    return;
  }

  const d = state.dashboard;
  const mc = d.summaries['mission-control'] || {};
  const modules = d.modules || [];

  let bodyHtml = '';
  if (state.activeTab === 'mission-control') bodyHtml = renderMissionControl();
  else if (state.activeTab === 'fleet-models') bodyHtml = renderFleetModels();
  else if (state.activeTab === 'usage-economics') bodyHtml = renderUsageEconomics();
  else if (state.activeTab === 'queue-workbenches') bodyHtml = renderQueueWorkbenches();
  else if (state.activeTab === 'logs-scoreboard') bodyHtml = renderLogsScoreboard();
  else if (state.activeTab === 'pr-release-gate') bodyHtml = renderPrReleaseGate();
  else bodyHtml = renderExtensionHub();

  root.innerHTML = `
    <div class="cc-shell">
      <header class="cc-header">
        <div class="cc-brand">
          <div class="cc-logo">DF</div>
          <div class="cc-title-wrap">
            <div class="cc-title">
              <span>${esc(d.product)}</span>
              ${mc.queuePaused ? '<span class="pill pill-warn">ПАУЗА</span>' : '<span class="pill pill-ok">ОНЛАЙН</span>'}
            </div>
            <div class="cc-subtitle">Единый центр управления ИИ и Папкой разработчика</div>
          </div>
        </div>
        <div class="cc-toolbar">
          <label class="inline-actions section-sub" style="cursor:pointer;">
            <input type="checkbox" data-action="toggle-auto-refresh" ${state.autoRefresh ? 'checked' : ''} />
            <span>Авто (5с)</span>
          </label>
          <button class="btn btn-sm" data-action="refresh-now">↻ Обновить</button>
          <button class="btn btn-sm ${mc.queuePaused ? 'btn-ok' : 'btn-warn'}" data-action="toggle-pause">
            ${mc.queuePaused ? '▶ Снять паузу' : '⏸ Пауза'}
          </button>
          <button class="btn btn-sm btn-danger" data-action="emergency-stop">⏹ Стоп всё</button>
        </div>
      </header>

      <nav class="cc-tabs">
        ${modules.map((m) => `
          <button class="cc-tab ${state.activeTab === m.id ? 'active' : ''}" data-action="switch-tab" data-tab="${esc(m.id)}">
            <span>${esc(m.shortTitle || m.title)}</span>
            ${m.badge ? `<span class="cc-tab-badge">${esc(m.badge)}</span>` : ''}
          </button>`).join('')}
      </nav>

      <main class="cc-main">${bodyHtml}</main>
    </div>
    ${renderTicketDrawer()}
    ${renderModals()}
    <div id="toast-stack" class="toast-stack"></div>
  `;
  renderToasts();
}

function readProviderForm(cardEl) {
  const getVal = (sel) => cardEl.querySelector(sel)?.value ?? '';
  const enabledEl = cardEl.querySelector('[data-field="enabled"]');
  return {
    enabled: Boolean(enabledEl?.checked),
    model: getVal('[data-field="model"]'),
    reasoningEffort: getVal('[data-field="reasoningEffort"]'),
    fallbackModel: getVal('[data-field="fallbackModel"]'),
    profile: getVal('[data-field="profile"]'),
    maxConcurrent: Number(getVal('[data-field="maxConcurrent"]') || 1),
    timeoutMinutes: Number(getVal('[data-field="timeoutMinutes"]') || 25),
    executionMode: getVal('[data-field="executionMode"]') || undefined,
    command: cardEl.querySelector('[data-field="command"]') ? getVal('[data-field="command"]') : undefined,
  };
}

document.addEventListener('click', async (ev) => {
  const btn = ev.target.closest('[data-action]');
  if (!btn) return;
  const action = btn.dataset.action;

  try {
    if (action === 'switch-tab') {
      state.activeTab = btn.dataset.tab;
      render();
      if (state.activeTab === 'pr-release-gate' && (state.dashboard?.summaries?.['pr-release-gate']?.repos || []).length === 0) {
        await transport.callTool('app_refresh_prs', {});
        await refreshDashboard(true);
      }
      return;
    }

    if (action === 'refresh-now') return await refreshDashboard(false);
    if (action === 'probe-fleet') {
      await transport.callTool('app_probe_fleet', {});
      await refreshDashboard(true);
      return addToast('Каталоги моделей и здоровье CLI обновлены');
    }
    if (action === 'refresh-usage') {
      await transport.callTool('app_refresh_usage', {});
      await refreshDashboard(true);
      return addToast('Телеметрия, квоты и расходы пересчитаны');
    }
    if (action === 'set-usage-period') {
      state.usagePeriod = btn.dataset.period;
      return render();
    }
    if (action === 'run-doctor') {
      await transport.callTool('app_run_doctor', {});
      await refreshDashboard(true);
      return addToast('Проверка Doctor завершена');
    }
    if (action === 'toggle-pause') {
      const paused = Boolean(state.dashboard?.summaries?.['mission-control']?.queuePaused);
      await transport.callTool('app_wave_action', { action: paused ? 'resume_queue' : 'pause_queue' });
      await refreshDashboard(true);
      return addToast(paused ? 'Очередь возобновлена' : 'Очередь поставлена на паузу');
    }
    if (action === 'run-wave') {
      const res = await transport.callTool('app_wave_action', {
        action: 'run_wave',
        manifestName: state.selectedManifest || 'tickets-manifest.json',
      });
      await refreshDashboard(true);
      return addToast(`Волна запущена (${res?.job?.jobId || 'ok'})`);
    }
    if (action === 'stop-job') {
      await transport.callTool('app_wave_action', { action: 'stop_process', jobId: btn.dataset.job });
      await refreshDashboard(true);
      return addToast('Процесс остановлен');
    }
    if (action === 'emergency-stop') {
      state.confirmModal = {
        title: 'Аварийная остановка всех воркеров',
        message: 'Остановить все запущенные Control Center процессы и поставить очередь на паузу?',
        onConfirm: async () => {
          await transport.callTool('app_wave_action', { action: 'emergency_stop_all' });
          await refreshDashboard(true);
          addToast('Все активные процессы остановлены, очередь на паузе');
        },
      };
      return render();
    }
    if (action === 'confirm-modal-ok') {
      const fn = state.confirmModal?.onConfirm;
      state.confirmModal = null;
      render();
      if (fn) await fn();
      return;
    }
    if (action === 'set-effort') {
      const card = btn.closest('[data-provider-card]');
      const input = card?.querySelector('[data-field="reasoningEffort"]');
      if (input) input.value = btn.dataset.effort;
      card?.querySelectorAll('[data-action="set-effort"]').forEach((b) => b.classList.toggle('active', b === btn));
      return;
    }
    if (action === 'add-custom-model') {
      const card = btn.closest('[data-provider-card]');
      const inp = card?.querySelector('[data-field="newCustomModel"]');
      const slug = inp?.value?.trim();
      if (!slug) return addToast('Введите slug модели', 'err');
      await transport.callTool('app_update_agent_config', { agentId: btn.dataset.provider, addCustomModel: slug });
      await refreshDashboard(true);
      return addToast(`Модель ${slug} добавлена`);
    }
    if (action === 'save-provider') {
      const card = btn.closest('[data-provider-card]');
      const payload = { agentId: btn.dataset.provider, ...readProviderForm(card) };
      await transport.callTool('app_update_agent_config', payload);
      await refreshDashboard(true);
      return addToast(`Настройки ${btn.dataset.provider} сохранены`);
    }
    if (action === 'clear-cooldown') {
      await transport.callTool('app_update_agent_config', { agentId: btn.dataset.provider, clearCooldown: true });
      await refreshDashboard(true);
      return addToast(`Cooldown сброшен для ${btn.dataset.provider}`);
    }
    if (action === 'remove-provider') {
      await transport.callTool('app_remove_provider', { providerId: btn.dataset.provider });
      await refreshDashboard(true);
      return addToast(`Провайдер ${btn.dataset.provider} удалён`);
    }
    if (action === 'filter-extended') {
      state.extendedFilter = btn.dataset.filter;
      return render();
    }
    if (action === 'open-add-provider') {
      state.addProviderModal = true;
      return render();
    }
    if (action === 'submit-add-provider') {
      const modelsRaw = document.getElementById('np-models')?.value || '';
      const payload = {
        id: document.getElementById('np-id')?.value?.trim(),
        displayName: document.getElementById('np-name')?.value?.trim(),
        vendor: document.getElementById('np-vendor')?.value?.trim() || 'custom',
        executionMode: document.getElementById('np-mode')?.value || 'relay_workbench',
        command: document.getElementById('np-cmd')?.value?.trim() || '',
        modelFlag: document.getElementById('np-mflag')?.value?.trim() || '--model',
        models: modelsRaw.split(',').map((s) => s.trim()).filter(Boolean),
        enabled: true,
      };
      await transport.callTool('app_register_provider', payload);
      state.addProviderModal = false;
      await refreshDashboard(true);
      return addToast(`Добавлен новый провайдер: ${payload.displayName}`);
    }
    if (action === 'save-policies') {
      const order = (document.getElementById('pol-failover-order')?.value || '')
        .split(',').map((s) => s.trim()).filter(Boolean);
      await transport.callTool('app_update_policies', {
        crossVendorRequired: Boolean(document.getElementById('pol-cross-vendor')?.checked),
        enableFailover: Boolean(document.getElementById('pol-failover')?.checked),
        maxParallelWave: Number(document.getElementById('pol-max-parallel')?.value || 3),
        defaultTimeoutMinutes: Number(document.getElementById('pol-timeout')?.value || 25),
        defaultMaxAttempts: Number(document.getElementById('pol-attempts')?.value || 2),
        failoverOrder: order.length ? order : ['codex', 'claude'],
      });
      await refreshDashboard(true);
      return addToast('Политики маршрутизации сохранены');
    }
    if (action === 'edit-price') {
      state.pricingModal = {
        modelKey: btn.dataset.ratekey,
        inputPer1M: Number(btn.dataset.in || 0),
        cachedInputPer1M: Number(btn.dataset.cached || 0),
        outputPer1M: Number(btn.dataset.out || 0),
        billingMode: btn.dataset.mode || 'subscription_included',
      };
      return render();
    }
    if (action === 'save-price') {
      await transport.callTool('app_update_model_pricing', {
        modelKey: state.pricingModal.modelKey,
        inputPer1M: Number(document.getElementById('pm-in')?.value || 0),
        cachedInputPer1M: Number(document.getElementById('pm-cached')?.value || 0),
        outputPer1M: Number(document.getElementById('pm-out')?.value || 0),
        billingMode: document.getElementById('pm-mode')?.value || 'subscription_included',
      });
      state.pricingModal = null;
      await refreshDashboard(true);
      return addToast('Тариф модели сохранён и пересчитан');
    }
    if (action === 'set-queue-filter') {
      state.queueFilter = btn.dataset.filter;
      return render();
    }
    if (action === 'inspect-ticket') {
      state.selectedTicketId = btn.dataset.ticket;
      return render();
    }
    if (action === 'close-drawer' || action === 'close-drawer-backdrop') {
      state.selectedTicketId = null;
      return render();
    }
    if (action === 'close-modal') {
      state.pricingModal = null;
      state.addProviderModal = false;
      state.artifactModal = null;
      state.confirmModal = null;
      return render();
    }
    if (action === 'ticket-cmd') {
      const tid = btn.dataset.ticket;
      const cmd = btn.dataset.cmd;
      const agent = document.getElementById('drawer-agent')?.value || 'auto';
      const model = document.getElementById('drawer-model')?.value || '';
      const reasoningEffort = document.getElementById('drawer-effort')?.value || '';
      const ticketObj = (state.dashboard?.summaries?.['queue-workbenches']?.tickets || []).find((x) => x.id === tid);
      const res = await transport.callTool('app_ticket_action', {
        action: cmd,
        ticketId: tid,
        manifestName: ticketObj?.manifestName || state.selectedManifest || 'tickets-manifest.json',
        agent,
        model,
        reasoningEffort,
      });
      await refreshDashboard(true);
      return addToast(`${cmd} для ${tid}: ${res?.job?.jobId || 'OK'}`);
    }
    if (action === 'read-ticket-artifact') {
      const res = await transport.callTool('app_read_artifact', {
        kind: btn.dataset.kind,
        ticketId: btn.dataset.ticket,
      });
      state.artifactModal = { title: res.title, content: res.content };
      return render();
    }
    if (action === 'view-job-log') {
      const res = await transport.callTool('app_read_artifact', { kind: 'job-log', jobId: btn.dataset.job });
      state.selectedLogSource = `job:${btn.dataset.job}`;
      state.logTitle = res.title;
      state.logContent = res.content;
      state.activeTab = 'logs-scoreboard';
      return render();
    }
    if (action === 'open-ide-file') {
      const ok = await transport.openWorkspaceFile(btn.dataset.path);
      return addToast(ok ? 'Файл открыт во вкладке IDE' : 'Предпросмотр файла недоступен в текущем окне', ok ? 'ok' : 'err');
    }
    if (action === 'ask-coordinator-ticket') {
      await transport.sendCoordinatorMessage(`Проверь тикет ${btn.dataset.ticket} через DF Control Center (статус, отчёт, приёмка).`);
      return addToast('Сообщение отправлено Координатору');
    }
    if (action === 'set-log-filter') {
      state.logFilter = btn.dataset.filter;
      return render();
    }
    if (action === 'refresh-prs') {
      await transport.callTool('app_refresh_prs', {});
      await refreshDashboard(true);
      return addToast('PR и Hosted CI статусы обновлены');
    }
    if (action === 'open-link') {
      await transport.openExternalLink(btn.dataset.url);
      return;
    }
    if (action === 'copy-batch-summary') {
      const md = state.dashboard?.summaries?.['pr-release-gate']?.batchSummaryMarkdown || '';
      await navigator.clipboard.writeText(md);
      return addToast('Сводка батча PR скопирована');
    }
    if (action === 'send-batch-coordinator') {
      const md = state.dashboard?.summaries?.['pr-release-gate']?.batchSummaryMarkdown || '';
      await transport.sendCoordinatorMessage(`Сверь готовность батча PR к squash-merge:\n\n${md}`);
      return addToast('Сводка отправлена Координатору');
    }
  } catch (err) {
    addToast(err.message || 'Ошибка выполнения действия', 'err');
  }
});

document.addEventListener('change', async (ev) => {
  const el = ev.target;
  if (el.dataset?.action === 'toggle-auto-refresh') {
    state.autoRefresh = Boolean(el.checked);
    return;
  }
  if (el.dataset?.action === 'toggle-hidden-codex') {
    state.showHiddenCodex = Boolean(el.checked);
    return render();
  }
  if (el.id === 'manifest-select') {
    state.selectedManifest = el.value;
    return render();
  }
  if (el.id === 'drawer-agent' && state.selectedTicketId) {
    state.ticketOverrides[state.selectedTicketId] = {
      agent: el.value,
      model: '',
      reasoningEffort: document.getElementById('drawer-effort')?.value || '',
    };
    return render();
  }
  if (el.id === 'log-source-select' && el.value) {
    state.selectedLogSource = el.value;
    try {
      if (el.value.startsWith('job:')) {
        const res = await transport.callTool('app_read_artifact', { kind: 'job-log', jobId: el.value.slice(4) });
        state.logTitle = res.title;
        state.logContent = res.content;
      } else if (el.value.startsWith('file:')) {
        const res = await transport.callTool('app_read_artifact', { kind: 'ticket-log', logFile: el.value.slice(5) });
        state.logTitle = res.title;
        state.logContent = res.content;
      }
      render();
    } catch (err) {
      addToast(err.message || 'Ошибка чтения лога', 'err');
    }
  }
});

document.addEventListener('input', (ev) => {
  if (ev.target.id === 'log-search-input') {
    state.logSearch = ev.target.value;
    render();
  }
});

transport.onToolResult((res) => {
  const sc = res?.structuredContent;
  if (sc?.dashboard) {
    state.dashboard = sc.dashboard;
    if (sc.initialTab) state.activeTab = sc.initialTab;
    state.loading = false;
    render();
  }
});

async function boot() {
  render();
  const hostInfo = await transport.init();
  state.hostCaps = hostInfo.capabilities || {};
  await refreshDashboard(true);
  state.refreshTimer = setInterval(() => {
    const activeCount = state.dashboard?.summaries?.['mission-control']?.activeJobs?.length || 0;
    if (state.autoRefresh && activeCount > 0) {
      refreshDashboard(true);
    }
  }, 5000);
}

boot().catch((err) => {
  const root = document.getElementById('app-root');
  if (root) {
    root.innerHTML = `<div class="boot-loader"><div class="pill pill-danger">Ошибка инициализации: ${esc(err.message)}</div></div>`;
  }
});
