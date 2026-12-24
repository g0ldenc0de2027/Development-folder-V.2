import {
  esc,
  fmtCompact,
  fmtNum,
  fmtUsd,
  renderCacheEfficiencyBarsSvg,
  renderCacheSavingsTrendSvg,
  renderRadialGaugeSvg,
} from '../components.mjs';
import { tokenCraftChange, tokenCraftPercent } from '../../core/token-craft-change.mjs';

export function formatCheckTimestamp(iso) {
  if (!iso || !Number.isFinite(Date.parse(iso))) return 'не проверялось';
  return new Date(iso).toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
}

function tokenCraftInstant(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|\+00:00)$/.test(value)) return NaN;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 19) === value.slice(0, 19) ? time : NaN;
}

export function craftIssue(tc) {
  switch (tc?.sourceState) {
    case 'missing': return 'Локальный источник не найден.';
    case 'unsupported': return 'Формат источника не поддерживается.';
    case 'unreadable': return 'Не удалось прочитать источник.';
    case 'incomplete': return 'Данные о числе токенов неполны.';
    default: return '';
  }
}

export function craftCount(value, format) {
  return Number.isSafeInteger(value) && value >= 0 ? format(value) : '—';
}

export function craftVolume(p) {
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
            <span class="pill">Эпизоды: ${esc(ac.episodesCount || 0)}</span>
            ${(ac.pendingCount || 0) > 0 ? `<span class="pill pill-warn">Pending: ${esc(ac.pendingCount)}</span>` : ''}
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
            <div class="kpi-label"><span>Предотвращено повторов</span><span class="pill ${ac.preventionRateDefined && ac.preventionRatePct > 0 ? 'pill-ok' : ''}">${ac.preventionRateDefined ? `${esc(ac.preventionRatePct || 0)}%` : 'н/д (Shadow)'}</span></div>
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
