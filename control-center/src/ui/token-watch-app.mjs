import { App, applyDocumentTheme, applyHostStyleVariables } from '@modelcontextprotocol/ext-apps';
import { dfIcon } from './df-icons.mjs';
import { createDesktopHttpTransport, detectRuntimeMode } from './transport.mjs';

const state = {
  snapshot: null,
  sessionToken: '',
  loading: true,
  polling: false,
  error: '',
  notice: '',
  noticeTone: 'info',
  settingsOpen: false,
  settingsInitializedFromConfig: false,
  pollIntervalSec: 15,
  paused: false,
  windowMinutes: 30,
  lastUpdatedLabel: '',
};

let appClient = null;
let desktopTransport = null;
let pollTimer = null;
let requestSeq = 0;
let queuedWindowRefresh = false;

function esc(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function formatClock(iso) {
  if (!iso) return '--:--:--';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '--:--:--';
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
}

function formatCompactTokens(n) {
  const v = Number(n) || 0;
  if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(2)}M`;
  if (v >= 1_000) return `${Math.round(v / 1_000)}K`;
  return String(Math.round(v));
}

function syncDocumentTheme(ctx) {
  if (!ctx || typeof document === 'undefined') return;
  if (ctx.theme) {
    applyDocumentTheme(ctx.theme);
    document.documentElement.dataset.dfTheme = ctx.theme === 'light' ? 'light' : 'dark';
  }
  if (ctx.styles?.variables) {
    applyHostStyleVariables(ctx.styles.variables);
  }
}

function pickTone(val, warn, crit, invert = false) {
  if (invert) {
    if (val < crit) return 'critical';
    if (val < warn) return 'warn';
    return 'ok';
  }
  if (val >= crit) return 'critical';
  if (val >= warn) return 'warn';
  return 'ok';
}

function renderSparklineSvg(buckets = []) {
  if (!Array.isArray(buckets) || buckets.length === 0) return '';
  const maxVal = Math.max(2, ...buckets.map((b) => Number(b.estBurnPct) || 0));
  const width = 300;
  const chartTop = 8;
  const chartBottom = 60;
  const chartHeight = chartBottom - chartTop;
  const step = width / buckets.length;
  const barW = Math.max(16, Math.round(step * 0.56));

  const bars = buckets.map((b, idx) => {
    const val = Math.max(0, Number(b.estBurnPct) || 0);
    const ratio = Math.min(1, val / maxVal);
    const h = val > 0 ? Math.max(4, Math.round(ratio * chartHeight)) : 2;
    const x = Math.round(idx * step + (step - barW) / 2);
    const y = chartBottom - h;
    const cls = b.severity === 'critical'
      ? 'tw-bar-critical'
      : b.severity === 'warn'
        ? 'tw-bar-warn'
        : 'tw-bar-ok';
    const labelX = Math.round(idx * step + step / 2);
    const title = `${b.label}: ${b.calls} выз., ~${b.estBurnPct}% квоты`;
    return `<g><title>${esc(title)}</title><rect class="${cls}" x="${x}" y="${y}" width="${barW}" height="${h}" rx="3" /><text class="tw-spark-label" x="${labelX}" y="76" text-anchor="middle">${esc(b.label)}</text></g>`;
  }).join('');

  return `<svg class="tw-spark-svg" viewBox="0 0 ${width} 84" role="img" aria-label="Темп расхода квоты по 6 интервалам"><line class="tw-spark-axis" x1="0" y1="${chartBottom}" x2="${width}" y2="${chartBottom}" />${bars}</svg>`;
}

export function renderSettingsFormMarkup(cfg) {
  return `<section class="tw-panel" aria-label="Настройки порогов светофора">
    <div class="tw-panel-head">
      <span class="tw-panel-title">${dfIcon('sliders', { size: 14 })}Пороги светофора</span>
      <button type="button" class="tw-btn tw-btn-quiet" data-action="tw-toggle-settings" aria-label="Закрыть настройки">${dfIcon('close', { size: 14 })}</button>
    </div>
    <form id="tw-settings-form" data-action="tw-save-config">
      <div class="tw-settings-grid">
        <div class="tw-field">
          <label for="tw-warn-burn">Жёлтый темп (% / 2.5ч)</label>
          <input id="tw-warn-burn" name="warnBurn2h30Pct" type="number" class="tw-input" min="10" max="150" step="1" value="${esc(cfg.warnBurn2h30Pct)}" />
        </div>
        <div class="tw-field">
          <label for="tw-crit-burn">Красный темп (% / 2.5ч)</label>
          <input id="tw-crit-burn" name="critBurn2h30Pct" type="number" class="tw-input" min="15" max="200" step="1" value="${esc(cfg.critBurn2h30Pct)}" />
        </div>
        <div class="tw-field">
          <label for="tw-warn-ctx">Жёлтый контекст (K ток.)</label>
          <input id="tw-warn-ctx" name="warnContextK" type="number" class="tw-input" min="50" max="900" step="10" value="${esc(cfg.warnContextK)}" />
        </div>
        <div class="tw-field">
          <label for="tw-crit-ctx">Красный контекст (K ток.)</label>
          <input id="tw-crit-ctx" name="critContextK" type="number" class="tw-input" min="60" max="1000" step="10" value="${esc(cfg.critContextK)}" />
        </div>
        <div class="tw-field">
          <label for="tw-warn-neon">Жёлтая доля Neon (%)</label>
          <input id="tw-warn-neon" name="warnNeonPct" type="number" class="tw-input" min="5" max="95" step="5" value="${esc(cfg.warnNeonPct)}" />
        </div>
        <div class="tw-field">
          <label for="tw-crit-neon">Красная доля Neon (%)</label>
          <input id="tw-crit-neon" name="critNeonPct" type="number" class="tw-input" min="10" max="100" step="5" value="${esc(cfg.critNeonPct)}" />
        </div>
        <div class="tw-field">
          <label for="tw-warn-cache">Жёлтый KV-Cache (%)</label>
          <input id="tw-warn-cache" name="warnCacheHitPct" type="number" class="tw-input" min="50" max="99" step="1" value="${esc(cfg.warnCacheHitPct)}" />
        </div>
        <div class="tw-field">
          <label for="tw-crit-cold">Красные промахи (cr=0)</label>
          <input id="tw-crit-cold" name="critColdMisses" type="number" class="tw-input" min="1" max="30" step="1" value="${esc(cfg.critColdMisses)}" />
        </div>
      </div>
      <label class="tw-checkbox-row" for="tw-alert-xhigh">
        <input id="tw-alert-xhigh" name="alertOnXHigh" type="checkbox"${cfg.alertOnXHigh ? ' checked' : ''} />
        <span>Красная тревога при активном режиме XHigh</span>
      </label>
      <div class="tw-form-actions">
        <button type="button" class="tw-btn" data-action="tw-reset-config">Сбросить</button>
        <button type="submit" class="tw-btn tw-btn-primary">Сохранить пороги</button>
      </div>
    </form>
  </section>`;
}

function renderTelemetrySections(viewState) {
  if (viewState.loading && !viewState.snapshot) {
    return `<div class="tw-boot" role="status" aria-live="polite"><div class="tw-spinner" aria-hidden="true"></div><h1 class="tw-boot-title">Считываю локальные транскрипты и статус квоты...</h1></div>`;
  }

  const snap = viewState.snapshot;
  if (!snap) {
    return `<section class="tw-panel" role="alert">
      <h1 class="tw-boot-title">${dfIcon('alert-circle', { size: 20 })}Не удалось загрузить Token Watch</h1>
      <p class="tw-summary">${esc(viewState.error || 'Нет связи с MCP-сервером DF Control Center.')}</p>
      <div class="tw-form-actions">
        <button type="button" class="tw-btn tw-btn-primary" data-action="tw-refresh">${dfIcon('refresh', { size: 14 })}Повторить</button>
      </div>
    </section>`;
  }

  const { status, metrics, config } = snap;
  const level = status?.level || 'idle';
  const burnTone = metrics.calls === 0 ? 'neutral' : pickTone(metrics.burn.estBurn2h30Pct, config.warnBurn2h30Pct, config.critBurn2h30Pct);
  const ctxK = metrics.activeChat?.contextK ?? 0;
  const ctxTone = !metrics.activeChat ? 'neutral' : pickTone(ctxK, config.warnContextK, config.critContextK);
  const neonTone = metrics.models.xhighRecent
    ? 'critical'
    : metrics.calls < 6
      ? 'neutral'
      : pickTone(metrics.models.neonPct, config.warnNeonPct, config.critNeonPct);
  const cacheTone = metrics.leak?.leakDetected
    ? 'critical'
    : metrics.calls < 3
      ? 'neutral'
      : (metrics.cache.coldMisses >= config.critColdMisses
          ? 'critical'
          : pickTone(metrics.cache.hitPct, config.warnCacheHitPct, config.critCacheHitPct, true));

  const quotaSub = metrics.quota?.available
    ? `5h остаток: ${metrics.quota.remainingPct}% • окно ${metrics.windowMinutes}м: ~${metrics.burn.estBurnWindowPct}%`
    : `~${metrics.burn.estBurn30mPct}% / 30м • ${metrics.burn.weightedRawM}M взвеш.`;

  const activeChatSub = metrics.activeChat
    ? `Чат <bdi>${esc(metrics.activeChat.shortId)}</bdi> • ${esc(metrics.activeChat.modelLabel)}`
    : 'Нет активного чата за последние 2ч';

  const neonSub = metrics.models.xhighRecent
    ? `XHigh активен (${metrics.models.xhighCalls}) • Neon ${metrics.models.neonCalls} / Hel ${metrics.models.heliumCalls}`
    : `Neon ${metrics.models.neonCalls} / Helium ${metrics.models.heliumCalls} / др. ${metrics.models.hydrogenCalls + metrics.models.otherCalls}`;

  const leakBadge = metrics.leak?.available
    ? (metrics.leak.leakDetected
        ? `LS +${metrics.leak.diff} утечка`
        : `LS ${metrics.leak.lsStreamCalls}:${metrics.leak.transcriptCallsInOverlap} OK`)
    : 'LS лог недоступен';

  const activeIntervalChoice = viewState.paused ? 0 : viewState.pollIntervalSec;
  const intervals = [
    { sec: 10, label: '10с' },
    { sec: 15, label: '15с' },
    { sec: 30, label: '30с' },
    { sec: 0, label: 'Пауза' },
  ];
  const windows = [15, 30, 60];

  const alertsHtml = Array.isArray(status?.alerts) && status.alerts.length > 0
    ? `<section class="tw-alerts" aria-label="Активные предупреждения" role="region">${status.alerts.map((a) => `
      <article class="tw-alert-card" data-severity="${esc(a.severity)}">
        <span class="tw-alert-icon">${dfIcon(a.severity === 'critical' ? 'alert-circle' : 'alert-triangle', { size: 16 })}</span>
        <div class="tw-alert-body">
          <div class="tw-alert-title">${esc(a.title)}</div>
          <div class="tw-alert-detail">${esc(a.detail)}</div>
          <div class="tw-alert-hint">${esc(a.actionHint)}</div>
        </div>
      </article>`).join('')}</section>`
    : '';

  const emptyHtml = metrics.calls === 0
    ? `<div class="tw-empty">${dfIcon('clock', { size: 20 })}<div>За последние ${esc(metrics.windowMinutes)} мин LLM-запросов не было. Виджет продолжит тихо следить локально (0 токенов).</div></div>`
    : '';

  return `<header class="tw-header" data-level="${esc(level)}">
      <div class="tw-header-top">
        <div class="tw-signal-row">
          <span class="tw-beacon" aria-hidden="true"></span>
          <div class="tw-title-block">
            <h1 class="tw-headline">${esc(status.headline)}</h1>
            <span class="tw-subtitle">DF Token Watch • 0 LLM токенов</span>
          </div>
        </div>
        <div class="tw-actions">
          <button type="button" class="tw-btn" data-action="tw-refresh" aria-label="Обновить сейчас"${viewState.polling ? ' disabled' : ''}>${dfIcon('refresh', { size: 14 })}Обновить</button>
          <button type="button" class="tw-btn${viewState.settingsOpen ? ' tw-btn-active' : ''}" data-action="tw-toggle-settings" aria-expanded="${viewState.settingsOpen ? 'true' : 'false'}" aria-label="Настроить пороги">${dfIcon('sliders', { size: 14 })}</button>
        </div>
      </div>
      <p class="tw-summary" role="status" aria-live="polite">${esc(status.summary)}</p>
      <div class="tw-toolbar">
        <div class="tw-seg-group" role="group" aria-label="Окно наблюдения">
          ${windows.map((m) => `<button type="button" class="tw-seg-btn" data-action="tw-set-window" data-window="${m}" aria-pressed="${viewState.windowMinutes === m ? 'true' : 'false'}">${m}м</button>`).join('')}
        </div>
        <div class="tw-seg-group" role="group" aria-label="Интервал автообновления">
          ${intervals.map((it) => `<button type="button" class="tw-seg-btn" data-action="tw-set-interval" data-interval="${it.sec}" aria-pressed="${activeIntervalChoice === it.sec ? 'true' : 'false'}">${esc(it.label)}</button>`).join('')}
        </div>
        <span class="tw-meta-line">${dfIcon('clock', { size: 12 })}${esc(viewState.lastUpdatedLabel || formatClock(snap.generatedAtUtc))}</span>
      </div>
    </header>

    ${alertsHtml}

    <section class="tw-kpi-grid" aria-label="Ключевые показатели расхода">
      <article class="tw-kpi-card" data-tone="${esc(burnTone)}">
        <div class="tw-kpi-head">
          <span class="tw-kpi-label">Прогноз за 2.5ч</span>
          <span class="tw-badge" data-tone="${esc(burnTone)}">&lt;= ${esc(config.warnBurn2h30Pct)}%</span>
        </div>
        <div class="tw-kpi-value">~${esc(metrics.burn.estBurn2h30Pct)}%</div>
        <div class="tw-kpi-sub">${esc(quotaSub)}</div>
      </article>

      <article class="tw-kpi-card" data-tone="${esc(ctxTone)}">
        <div class="tw-kpi-head">
          <span class="tw-kpi-label">Активный контекст</span>
          <span class="tw-badge" data-tone="${esc(ctxTone)}">&lt; ${esc(config.warnContextK)}K</span>
        </div>
        <div class="tw-kpi-value">${esc(ctxK)}K</div>
        <div class="tw-kpi-sub">${activeChatSub}</div>
      </article>

      <article class="tw-kpi-card" data-tone="${esc(neonTone)}">
        <div class="tw-kpi-head">
          <span class="tw-kpi-label">Доля Neon / XHigh</span>
          <span class="tw-badge" data-tone="${esc(neonTone)}">&lt;= ${esc(config.warnNeonPct)}%</span>
        </div>
        <div class="tw-kpi-value">${esc(metrics.models.neonPct)}%</div>
        <div class="tw-kpi-sub">${esc(neonSub)}</div>
      </article>

      <article class="tw-kpi-card" data-tone="${esc(cacheTone)}">
        <div class="tw-kpi-head">
          <span class="tw-kpi-label">KV-Cache и LS</span>
          <span class="tw-badge" data-tone="${esc(cacheTone)}">${esc(leakBadge)}</span>
        </div>
        <div class="tw-kpi-value">${esc(metrics.cache.hitPct)}%</div>
        <div class="tw-kpi-sub">Холодных (cr=0): ${esc(metrics.cache.coldMisses)} • in ${esc(formatCompactTokens(metrics.burn.inputTokens))} / cr ${esc(formatCompactTokens(metrics.burn.cacheReadTokens))}</div>
      </article>
    </section>

    <section class="tw-panel" aria-label="Динамика за окно">
      <div class="tw-panel-head">
        <span class="tw-panel-title">${dfIcon('bar-chart', { size: 14 })}Темп расхода (${esc(metrics.windowMinutes)} мин)</span>
        <button type="button" class="tw-btn tw-btn-quiet" data-action="tw-copy-summary">${dfIcon('clipboard-check', { size: 14 })}Копировать сводку</button>
      </div>
      ${metrics.calls > 0 ? renderSparklineSvg(metrics.buckets) : emptyHtml}
      <div class="tw-density-strip">
        <span>Плотность: <strong>${esc(metrics.density.callsPerHour)}</strong> выз./ч</span>
        <span>Активно: <strong>${esc(metrics.density.activeMinutesPerHour)}</strong> мин/ч</span>
        <span>Сообщений: <strong>${esc(metrics.density.userMessages)}</strong></span>
        <span>Средн. вывод: <strong>${esc(metrics.density.avgOutputTokens)}</strong> ток.</span>
      </div>
    </section>`;
}

function renderNoticeSection(viewState) {
  if (viewState.error && viewState.snapshot) {
    return `<div class="tw-notice" data-tone="error" role="alert">${esc(viewState.error)}</div>`;
  }
  if (viewState.notice) {
    return `<div class="tw-notice" data-tone="${esc(viewState.noticeTone)}" role="status" aria-live="polite">${esc(viewState.notice)}</div>`;
  }
  return '';
}

export function renderTokenWatchMarkup(viewState) {
  const settingsHtml = viewState.settingsOpen && viewState.snapshot?.config
    ? renderSettingsFormMarkup(viewState.snapshot.config)
    : '';
  return `<main class="tw-shell"><div id="tw-notice-slot">${renderNoticeSection(viewState)}</div><div id="tw-settings-slot">${settingsHtml}</div><div id="tw-telemetry-slot">${renderTelemetrySections(viewState)}</div></main>`;
}

function mountMarkup(el, html) {
  if (!el) return;
  const text = String(html ?? '');
  if (typeof DOMParser === 'function' && typeof el.replaceChildren === 'function') {
    const doc = new DOMParser().parseFromString(text, 'text/html');
    el.replaceChildren(...(doc?.body?.childNodes || []));
    return;
  }
  el.textContent = text;
}

function ensureShellMounted() {
  const root = typeof document !== 'undefined' ? document.getElementById('tw-root') : null;
  if (!root) return null;
  if (!document.getElementById('tw-telemetry-slot')) {
    mountMarkup(root, '<main class="tw-shell"><div id="tw-notice-slot"></div><div id="tw-settings-slot"></div><div id="tw-telemetry-slot"></div></main>');
  }
  return {
    noticeSlot: document.getElementById('tw-notice-slot'),
    settingsSlot: document.getElementById('tw-settings-slot'),
    telemetrySlot: document.getElementById('tw-telemetry-slot'),
  };
}

function renderTelemetryOnly() {
  const slots = ensureShellMounted();
  if (!slots) return;
  mountMarkup(slots.noticeSlot, renderNoticeSection(state));
  mountMarkup(slots.telemetrySlot, renderTelemetrySections(state));
}

function renderSettingsSlot() {
  const slots = ensureShellMounted();
  if (!slots) return;
  const html = state.settingsOpen && state.snapshot?.config
    ? renderSettingsFormMarkup(state.snapshot.config)
    : '';
  mountMarkup(slots.settingsSlot, html);
}

function applyPayload(sc, { adoptPersistedSettings = false } = {}) {
  if (!sc || typeof sc !== 'object') return;
  const snap = sc.snapshot || (sc.metrics && sc.status ? sc : null);
  if (snap) {
    state.snapshot = snap;
    state.loading = false;
    state.error = '';
    if ((!state.settingsInitializedFromConfig || adoptPersistedSettings) && snap.config) {
      state.settingsInitializedFromConfig = true;
      if (Number.isInteger(snap.config.windowMinutes)) {
        state.windowMinutes = snap.config.windowMinutes;
      }
      if (Number.isInteger(snap.config.pollIntervalSec) && snap.config.pollIntervalSec >= 5) {
        state.pollIntervalSec = snap.config.pollIntervalSec;
      }
    }
    state.lastUpdatedLabel = formatClock(snap.generatedAtUtc);
  }
}

function scheduleNextPoll() {
  if (pollTimer) {
    clearTimeout(pollTimer);
    pollTimer = null;
  }
  if (state.paused || !state.pollIntervalSec || state.pollIntervalSec <= 0) return;
  if (typeof document !== 'undefined' && document.hidden) return;
  pollTimer = setTimeout(() => {
    void pollNow({ silent: true });
  }, state.pollIntervalSec * 1000);
}

async function ensureAppSessionToken() {
  if (state.sessionToken) return state.sessionToken;
  const hostTok = appClient?.getHostContext?.()?.appSessionToken;
  if (typeof hostTok === 'string' && hostTok.trim()) {
    state.sessionToken = hostTok.trim();
    return state.sessionToken;
  }
  const metaTok = typeof document !== 'undefined'
    ? document.querySelector?.('meta[name="df-app-token"]')?.getAttribute?.('content')
    : '';
  if (typeof metaTok === 'string' && metaTok.trim()) {
    state.sessionToken = metaTok.trim();
    return state.sessionToken;
  }
  throw new Error('SESSION_TOKEN_UNAVAILABLE');
}

async function callWatchTool(args, { requireAuth = false } = {}) {
  if (desktopTransport) {
    return await desktopTransport.callTool('app_token_watch', args);
  }
  if (!appClient) throw new Error('MCP App client is not initialized');
  const payloadArgs = { ...args };
  if (requireAuth) {
    const token = await ensureAppSessionToken();
    payloadArgs._appToken = token;
  }
  const res = await appClient.callServerTool({ name: 'app_token_watch', arguments: payloadArgs });
  if (res?.isError) {
    const msg = res?.structuredContent?.error || res?.content?.[0]?.text || 'app_token_watch failed';
    throw new Error(msg);
  }
  return res?.structuredContent ?? null;
}

async function pollNow({ silent = false } = {}) {
  if (state.polling) {
    queuedWindowRefresh = true;
    return;
  }
  const mySeq = ++requestSeq;
  state.polling = true;
  if (!silent) {
    state.notice = '';
    renderTelemetryOnly();
  }
  try {
    const sc = await callWatchTool({ action: 'poll', windowMinutes: state.windowMinutes });
    if (mySeq !== requestSeq) return;
    applyPayload(sc);
  } catch (err) {
    if (mySeq !== requestSeq) return;
    state.loading = false;
    state.error = err?.message || String(err);
  } finally {
    if (mySeq === requestSeq) {
      state.polling = false;
      renderTelemetryOnly();
      if (queuedWindowRefresh) {
        queuedWindowRefresh = false;
        void pollNow({ silent: true });
      } else {
        scheduleNextPoll();
      }
    }
  }
}

async function handleSaveConfig(formEl) {
  const fd = new FormData(formEl);
  const config = {
    windowMinutes: state.windowMinutes,
    warnBurn2h30Pct: Number(fd.get('warnBurn2h30Pct')),
    critBurn2h30Pct: Number(fd.get('critBurn2h30Pct')),
    warnContextK: Number(fd.get('warnContextK')),
    critContextK: Number(fd.get('critContextK')),
    warnNeonPct: Number(fd.get('warnNeonPct')),
    critNeonPct: Number(fd.get('critNeonPct')),
    warnCacheHitPct: Number(fd.get('warnCacheHitPct')),
    critColdMisses: Number(fd.get('critColdMisses')),
    alertOnXHigh: fd.get('alertOnXHigh') === 'on',
  };
  if (!state.paused && state.pollIntervalSec >= 5) {
    config.pollIntervalSec = state.pollIntervalSec;
  }
  const mySeq = ++requestSeq;
  try {
    const sc = await callWatchTool({ action: 'save_config', config }, { requireAuth: true });
    if (mySeq !== requestSeq) return;
    applyPayload(sc, { adoptPersistedSettings: true });
    state.settingsOpen = false;
    state.notice = 'Пороги сохранены.';
    state.noticeTone = 'ok';
    state.error = '';
    renderSettingsSlot();
  } catch (err) {
    // Keep settings panel and user's typed draft intact on save failure.
    state.error = `Не удалось сохранить пороги: ${err?.message || String(err)}`;
  }
  renderTelemetryOnly();
  scheduleNextPoll();
}

async function handleResetConfig() {
  const mySeq = ++requestSeq;
  try {
    const sc = await callWatchTool({ action: 'reset_config' }, { requireAuth: true });
    if (mySeq !== requestSeq) return;
    applyPayload(sc, { adoptPersistedSettings: true });
    state.paused = false;
    state.notice = 'Пороги сброшены к стандартным.';
    state.noticeTone = 'ok';
    state.error = '';
    renderSettingsSlot();
  } catch (err) {
    state.error = `Не удалось сбросить пороги: ${err?.message || String(err)}`;
  }
  renderTelemetryOnly();
  scheduleNextPoll();
}

async function handleCopySummary() {
  const s = state.snapshot?.status;
  const m = state.snapshot?.metrics;
  if (!s || !m) return;
  const text = `Token Watch [${String(s.level).toUpperCase()}]: ~${m.burn.estBurn2h30Pct}%/2.5ч | ctx ${m.activeChat?.contextK ?? 0}K | Neon ${m.models.neonPct}% | Cache ${m.cache.hitPct}% | ${s.headline}`;
  try {
    if (navigator?.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      state.notice = 'Сводка скопирована в буфер обмена.';
      state.noticeTone = 'ok';
    } else {
      state.notice = text;
      state.noticeTone = 'info';
    }
  } catch {
    state.notice = text;
    state.noticeTone = 'info';
  }
  renderTelemetryOnly();
}

function attachEvents() {
  const root = document.getElementById('tw-root');
  if (!root) return;

  root.addEventListener('click', (ev) => {
    const btn = ev.target?.closest?.('[data-action]');
    if (!btn) return;
    const action = btn.getAttribute('data-action');
    if (action === 'tw-refresh') {
      void pollNow({ silent: false });
    } else if (action === 'tw-toggle-settings') {
      state.settingsOpen = !state.settingsOpen;
      state.notice = '';
      renderSettingsSlot();
      renderTelemetryOnly();
    } else if (action === 'tw-set-interval') {
      const nextSec = Math.max(0, Number(btn.getAttribute('data-interval')) || 0);
      if (nextSec === 0) {
        state.paused = true;
        state.notice = 'Автообновление на паузе.';
      } else {
        state.paused = false;
        state.pollIntervalSec = nextSec;
        state.notice = '';
      }
      state.noticeTone = 'info';
      renderTelemetryOnly();
      scheduleNextPoll();
    } else if (action === 'tw-set-window') {
      const nextWin = Number(btn.getAttribute('data-window')) || 30;
      if (nextWin !== state.windowMinutes) {
        state.windowMinutes = nextWin;
        requestSeq += 1;
        state.polling = false;
        void pollNow({ silent: false });
      }
    } else if (action === 'tw-reset-config') {
      void handleResetConfig();
    } else if (action === 'tw-copy-summary') {
      void handleCopySummary();
    }
  });

  root.addEventListener('submit', (ev) => {
    const form = ev.target?.closest?.('form[data-action]');
    if (!form || form.getAttribute('data-action') !== 'tw-save-config') return;
    ev.preventDefault();
    void handleSaveConfig(form);
  });

  document.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape' && state.settingsOpen) {
      state.settingsOpen = false;
      renderSettingsSlot();
      renderTelemetryOnly();
    }
  });

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      if (pollTimer) {
        clearTimeout(pollTimer);
        pollTimer = null;
      }
    } else if (!state.paused && state.pollIntervalSec > 0) {
      void pollNow({ silent: true });
    }
  });
}

async function boot() {
  if (typeof document === 'undefined') return;
  attachEvents();
  if (detectRuntimeMode() === 'desktop') {
    desktopTransport = createDesktopHttpTransport();
    try {
      await desktopTransport.init();
      const prefersLight = typeof window !== 'undefined'
        && typeof window.matchMedia === 'function'
        && window.matchMedia('(prefers-color-scheme: light)').matches;
      document.documentElement.dataset.dfTheme = prefersLight ? 'light' : 'dark';
      await pollNow({ silent: true });
    } catch (err) {
      state.loading = false;
      state.error = err?.message || String(err);
      renderTelemetryOnly();
    }
    return;
  }
  appClient = new App({ name: 'DF Token Watch', version: '1.0.0' }, {});

  appClient.ontoolresult = (result) => {
    applyPayload(result?.structuredContent);
    renderTelemetryOnly();
    scheduleNextPoll();
  };

  appClient.onhostcontextchanged = (ctx) => {
    syncDocumentTheme(ctx);
  };

  try {
    await appClient.connect();
    syncDocumentTheme(appClient.getHostContext());
    if (!state.snapshot) {
      await pollNow({ silent: true });
    } else {
      renderTelemetryOnly();
      scheduleNextPoll();
    }
  } catch (err) {
    state.loading = false;
    state.error = err?.message || String(err);
    renderTelemetryOnly();
  }
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  void boot();
}
