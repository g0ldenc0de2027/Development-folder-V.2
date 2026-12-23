export const MAX_FLEET_ACCOUNTS = 64;
export const DESKTOP_MONOLITH_THRESHOLD = 100_000_000;

const SAFE_ID_RE = /^[a-z0-9_-]{1,64}$/;
const RESERVED_KEYS = new Set(['__proto__', 'constructor', 'prototype', 'tostring', 'valueof']);
const TOKEN_KEYS = ['lastHour', 'today', 'week', 'month', 'allTime'];

function toSafeInt(val) {
  const n = Number(val);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(Number.MAX_SAFE_INTEGER, Math.round(n));
}

function toSafeText(val, maxLen, fallback = '') {
  if (typeof val !== 'string') return fallback;
  const trimmed = val.trim();
  if (!trimmed) return fallback;
  return trimmed.slice(0, maxLen);
}

function safeIso(tsMs) {
  const n = Number(tsMs);
  if (!Number.isFinite(n) || Math.abs(n) > 8.64e15) return null;
  try {
    return new Date(n).toISOString();
  } catch {
    return null;
  }
}

function toSafeLimitPct(val) {
  if (val === null || val === undefined || val === '') return null;
  const n = Number(val);
  if (!Number.isFinite(n)) return null;
  const clamped = Math.max(0, Math.min(100, n));
  return Math.round(clamped * 10) / 10;
}

export function normalizeFleetAccount(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const rawId = typeof raw.id === 'string' ? raw.id.trim().toLowerCase() : '';
  if (!SAFE_ID_RE.test(rawId) || RESERVED_KEYS.has(rawId)) return null;

  const rawProvider = typeof raw.providerId === 'string' ? raw.providerId.trim().toLowerCase() : '';
  const providerId = SAFE_ID_RE.test(rawProvider) && !RESERVED_KEYS.has(rawProvider) ? rawProvider : 'custom';
  const providerName = toSafeText(raw.providerName, 80, providerId);
  const label = toSafeText(raw.label, 80, rawId);
  const plan = toSafeText(raw.plan, 40, 'Pro');
  const enabled = raw.enabled === undefined ? true : Boolean(raw.enabled);
  const rawTokens = raw.tokens && typeof raw.tokens === 'object' ? raw.tokens : {};
  const tokens = {};
  for (const key of TOKEN_KEYS) {
    tokens[key] = toSafeInt(rawTokens[key]);
  }
  const limitPct = toSafeLimitPct(raw.limitPct);
  const limitNote = toSafeText(raw.limitNote, 140, '');
  const resetIso = typeof raw.resetIso === 'string' && raw.resetIso.trim()
    ? raw.resetIso.trim().slice(0, 40)
    : null;

  return {
    id: rawId,
    providerId,
    providerName,
    label,
    plan,
    enabled,
    tokens,
    limitPct,
    limitNote,
    resetIso,
  };
}

export function normalizeFleetAccountsList(rawList) {
  if (!Array.isArray(rawList)) return [];
  const seen = new Set();
  const out = [];
  for (const item of rawList) {
    if (out.length >= MAX_FLEET_ACCOUNTS) break;
    const norm = normalizeFleetAccount(item);
    if (!norm || seen.has(norm.id)) continue;
    seen.add(norm.id);
    out.push(norm);
  }
  return out;
}

function makeLocalHourKey(dt) {
  const yyyy = dt.getFullYear();
  const mm = String(dt.getMonth() + 1).padStart(2, '0');
  const dd = String(dt.getDate()).padStart(2, '0');
  const hh = String(dt.getHours()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd} ${hh}`;
}

export function buildHourlySeries24(records = [], nowMs = Date.now()) {
  const refMs = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
  const buckets = [];
  const byKey = new Map();

  for (let offset = 23; offset >= 0; offset--) {
    const dt = new Date(refMs - offset * 3600_000);
    const key = makeLocalHourKey(dt);
    const label = `${String(dt.getHours()).padStart(2, '0')}:00`;
    const bucket = {
      key,
      label,
      totalTokens: 0,
      uncachedTokens: 0,
      cachedTokens: 0,
      outputTokens: 0,
      sessions: 0,
      byProvider: {},
    };
    buckets.push(bucket);
    byKey.set(key, bucket);
  }

  if (!Array.isArray(records)) return buckets;
  const earliestAllowedMs = refMs - 24 * 3600_000;
  for (const rec of records) {
    if (!rec || typeof rec !== 'object') continue;
    const tsMs = Number(rec.tsMs);
    if (!Number.isFinite(tsMs) || tsMs < earliestAllowedMs || tsMs > refMs + 60_000) continue;
    const key = makeLocalHourKey(new Date(tsMs));
    const bucket = byKey.get(key);
    if (!bucket) continue;
    const u = rec.usage || {};
    const total = toSafeInt(u.totalTokens);
    if (total <= 0) continue;
    const cached = toSafeInt(u.cachedInputTokens);
    const rawIn = toSafeInt(u.inputTokens);
    const uncached = u.uncachedInputTokens !== undefined && u.uncachedInputTokens !== null
      ? toSafeInt(u.uncachedInputTokens)
      : Math.max(0, rawIn >= cached ? rawIn - cached : rawIn);
    const output = toSafeInt(u.outputTokens);
    const pid = toSafeText(rec.providerId, 64, 'unknown');

    bucket.totalTokens += total;
    bucket.uncachedTokens += uncached;
    bucket.cachedTokens += cached;
    bucket.outputTokens += output;
    bucket.sessions += 1;
    bucket.byProvider[pid] = (bucket.byProvider[pid] || 0) + total;
  }

  return buckets;
}

export function buildWaveCostBreakdown({
  records = [],
  arbiterLedger = null,
  desktopMonolithThreshold = DESKTOP_MONOLITH_THRESHOLD,
} = {}) {
  const threshold = Number.isFinite(Number(desktopMonolithThreshold)) && Number(desktopMonolithThreshold) > 0
    ? Number(desktopMonolithThreshold)
    : DESKTOP_MONOLITH_THRESHOLD;
  const waveMap = new Map();
  const backgroundDesktopSessions = [];

  function ensureWave(id, label, itemsCount = 1) {
    let entry = waveMap.get(id);
    if (!entry) {
      entry = {
        id,
        label: label || id,
        itemsCount: Math.max(1, toSafeInt(itemsCount) || 1),
        _taskIds: new Set(),
        _untaggedRuns: 0,
        _arbiterRuns: 0,
        waveTokens: 0,
        avgTokensPerTask: 0,
        runs: 0,
        uncachedTokens: 0,
        cachedTokens: 0,
        outputTokens: 0,
        byProvider: {},
      };
      waveMap.set(id, entry);
    }
    return entry;
  }

  if (Array.isArray(records)) {
    for (const rec of records) {
      if (!rec || typeof rec !== 'object') continue;
      const u = rec.usage || {};
      const total = toSafeInt(u.totalTokens);
      if (total <= 0) continue;
      const pid = toSafeText(rec.providerId, 64, 'unknown');
      const mid = toSafeText(rec.modelId, 80, 'default');
      if (total > threshold) {
        backgroundDesktopSessions.push({
          providerId: pid,
          modelId: mid,
          tsIso: safeIso(rec.tsMs),
          tokens: total,
        });
        continue;
      }
      const waveId = toSafeText(rec.waveId, 64, '') || toSafeText(rec.taskId, 64, '') || 'local-cli';
      const label = waveId === 'local-cli' ? 'CLI / Локальные сессии' : waveId;
      const entry = ensureWave(waveId, label, 1);
      const taskKey = toSafeText(rec.taskId, 64, '');
      if (taskKey) entry._taskIds.add(taskKey);
      else entry._untaggedRuns += 1;
      const cached = toSafeInt(u.cachedInputTokens);
      const rawIn = toSafeInt(u.inputTokens);
      const uncached = u.uncachedInputTokens !== undefined && u.uncachedInputTokens !== null
        ? toSafeInt(u.uncachedInputTokens)
        : Math.max(0, rawIn >= cached ? rawIn - cached : rawIn);
      const output = toSafeInt(u.outputTokens);
      entry.waveTokens += total;
      entry.uncachedTokens += uncached;
      entry.cachedTokens += cached;
      entry.outputTokens += output;
      entry.runs += 1;
      entry.byProvider[pid] = (entry.byProvider[pid] || 0) + total;
    }
  }

  const arbRows = Array.isArray(arbiterLedger?.telemetryRows) ? arbiterLedger.telemetryRows : [];
  for (const row of arbRows) {
    const total = toSafeInt(row?.totalTokens);
    const runs = toSafeInt(row?.runsTotal);
    if (total <= 0 || runs <= 0) continue;
    const pid = toSafeText(row?.providerId, 64, 'arbiter');
    const waveId = toSafeText(row?.waveId, 64, '') || `arbiter:${pid}`;
    const entry = ensureWave(waveId, `ARBITER · ${pid}`, runs);
    entry._arbiterRuns += runs;
    entry.waveTokens += total;
    entry.runs += runs;
    entry.cachedTokens += toSafeInt(row?.tokensCachedTotal);
    entry.uncachedTokens += Math.max(0, toSafeInt(row?.tokensInTotal) - toSafeInt(row?.tokensCachedTotal));
    entry.outputTokens += toSafeInt(row?.tokensOutTotal);
    entry.byProvider[pid] = (entry.byProvider[pid] || 0) + total;
  }

  const waves = [...waveMap.values()]
    .map(({ _taskIds, _untaggedRuns, _arbiterRuns, ...w }) => {
      const itemsCount = Math.max(1, (_taskIds ? _taskIds.size : 0) + (_untaggedRuns || 0) + (_arbiterRuns || 0));
      return {
        ...w,
        itemsCount,
        avgTokensPerTask: Math.round(w.waveTokens / itemsCount),
      };
    })
    .sort((a, b) => (b.waveTokens - a.waveTokens) || a.id.localeCompare(b.id));

  const totalTokens = waves.reduce((s, w) => s + w.waveTokens, 0);
  const taskCount = waves.reduce((s, w) => s + w.itemsCount, 0);
  const waveCount = waves.length;

  return {
    waves,
    summary: {
      waveCount,
      taskCount,
      totalTokens,
      avgPerWave: waveCount > 0 ? Math.round(totalTokens / waveCount) : 0,
      avgPerTask: taskCount > 0 ? Math.round(totalTokens / taskCount) : 0,
    },
    backgroundDesktopSessions,
  };
}

export function extractLiveProviderQuota(providerId, provObj = {}) {
  const pid = String(providerId || '').toLowerCase();
  const q = provObj?.quota || null;

  if (pid === 'antigravity' && q) {
    const models = Array.isArray(q.modelsWithQuota) ? q.modelsWithQuota : [];
    const gemini = models.filter((m) => /gemini/i.test(String(m?.label || '')));
    const claude = models.filter((m) => /claude/i.test(String(m?.label || '')));
    const geminiNums = gemini.map((m) => toSafeLimitPct(m?.remainingPercent)).filter((v) => v !== null);
    const claudeNums = claude.map((m) => toSafeLimitPct(m?.remainingPercent)).filter((v) => v !== null);
    const gMin = geminiNums.length ? Math.min(...geminiNums) : null;
    const cMin = claudeNums.length ? Math.min(...claudeNums) : null;
    const low = toSafeLimitPct(q.lowestQuotaPercent ?? gMin ?? cMin);
    const parts = [];
    if (gMin !== null) parts.push(`Gemini ${gMin}%`);
    if (cMin !== null) parts.push(`Claude ${cMin}%`);
    return {
      limitPct: low,
      limitNote: parts.join(' · ') || 'antigravity live',
      resetIso: gemini[0]?.resetTime || models[0]?.resetTime || null,
    };
  }

  if (pid === 'codex' && q?.primary) {
    const pRem = toSafeLimitPct(q.primary.remainingPercent);
    const sRem = q.secondary ? toSafeLimitPct(q.secondary.remainingPercent) : null;
    const parts = [];
    if (pRem !== null) parts.push(`5ч: ${pRem}%`);
    if (sRem !== null) parts.push(`7д: ${sRem}%`);
    return {
      limitPct: pRem,
      limitNote: parts.join(' · ') || 'codex quota',
      resetIso: q.secondary?.resetsAtIso || q.primary?.resetsAtIso || null,
    };
  }

  if (pid === 'qoder') {
    const rem = q?.remainingPercent ?? q?.lowestQuotaPercent;
    if (rem !== undefined && rem !== null) {
      return {
        limitPct: toSafeLimitPct(rem),
        limitNote: toSafeText(q.planTier || q.source || 'qoder live', 140, 'qoder live'),
        resetIso: typeof q.resetTime === 'string' ? q.resetTime : null,
      };
    }
  }

  if (q && q.lowestQuotaPercent !== undefined && q.lowestQuotaPercent !== null) {
    return {
      limitPct: toSafeLimitPct(q.lowestQuotaPercent),
      limitNote: toSafeText(q.planTier || q.source || 'live quota', 140, 'live quota'),
      resetIso: typeof q.resetTime === 'string' ? q.resetTime : null,
    };
  }

  if (pid === 'workbuddy' || pid === 'workbuddy-ai') {
    return {
      limitPct: 100,
      limitNote: 'free 0.00x',
      resetIso: null,
    };
  }

  return {
    limitPct: null,
    limitNote: 'API / нет локальной квоты',
    resetIso: null,
  };
}

export function buildMultiAccountPoolSummary({ byProvider = {}, customAccounts = [] } = {}) {
  const accounts = [];
  const providerAgg = new Map();

  function ensureProv(pid, displayName) {
    let entry = providerAgg.get(pid);
    if (!entry) {
      entry = {
        providerId: pid,
        displayName: displayName || pid,
        tokens: { lastHour: 0, today: 0, week: 0, month: 0, allTime: 0 },
        breakdownByPeriod: Object.fromEntries(TOKEN_KEYS.map((k) => [k, { uncached: 0, cacheWrite: 0, cached: 0, output: 0, cacheHitPercent: 0 }])),
        uncached: 0,
        cached: 0,
        output: 0,
        cacheHitPercent: 0,
        accountCount: 0,
        enabledAccountCount: 0,
        _limitSum: 0,
        _limitCount: 0,
        avgRemainingPercent: null,
        lowestRemainingPercent: null,
        resetIso: null,
        limitNote: '',
      };
      providerAgg.set(pid, entry);
    }
    return entry;
  }

  // Primary live accounts discovered by Control Center
  for (const [rawPid, pObj] of Object.entries(byProvider || {})) {
    const pid = String(rawPid || '').trim().toLowerCase();
    if (!pid || RESERVED_KEYS.has(pid) || !pObj || typeof pObj !== 'object') continue;
    const wins = pObj.windows || {};
    const qInfo = extractLiveProviderQuota(pid, pObj);
    const displayName = toSafeText(pObj.displayName, 80, pid);
    const tokens = {
      lastHour: toSafeInt(wins.lastHour?.totalTokens),
      today: toSafeInt(wins.today?.totalTokens),
      week: toSafeInt(wins.week?.totalTokens),
      month: toSafeInt(wins.month?.totalTokens),
      allTime: toSafeInt(wins.allTime?.totalTokens),
    };
    const primaryAcc = {
      id: `${pid}-primary`,
      providerId: pid,
      providerName: displayName,
      label: `${displayName} #1 (live)`,
      plan: toSafeText(pObj?.quota?.planStatus?.planName || pObj?.quota?.planType || pObj?.quota?.planTier, 40, 'live'),
      enabled: true,
      primary: true,
      tokens,
      limitPct: qInfo.limitPct,
      limitNote: qInfo.limitNote,
      resetIso: qInfo.resetIso,
    };
    accounts.push(primaryAcc);

    const agg = ensureProv(pid, displayName);
    agg.accountCount += 1;
    agg.enabledAccountCount += 1;
    for (const k of TOKEN_KEYS) {
      agg.tokens[k] += tokens[k];
      const wk = wins[k] || {};
      const bd = agg.breakdownByPeriod[k];
      bd.uncached += toSafeInt(wk.uncachedInputTokens);
      bd.cacheWrite += toSafeInt(wk.cacheWriteTokens);
      bd.cached += toSafeInt(wk.cachedInputTokens);
      bd.output += toSafeInt(wk.outputTokens);
    }
    agg.uncached += toSafeInt(wins.today?.uncachedInputTokens);
    agg.cached += toSafeInt(wins.today?.cachedInputTokens);
    agg.output += toSafeInt(wins.today?.outputTokens);
    if (qInfo.limitPct !== null) {
      agg._limitSum += qInfo.limitPct;
      agg._limitCount += 1;
      agg.lowestRemainingPercent = agg.lowestRemainingPercent === null
        ? qInfo.limitPct
        : Math.min(agg.lowestRemainingPercent, qInfo.limitPct);
    }
    if (!agg.resetIso && qInfo.resetIso) agg.resetIso = qInfo.resetIso;
    if (!agg.limitNote && qInfo.limitNote) agg.limitNote = qInfo.limitNote;
  }

  // User-managed additional accounts (Antigravity #2, Codex #2, custom AIs)
  const cleanCustom = normalizeFleetAccountsList(customAccounts);
  for (const acc of cleanCustom) {
    accounts.push({ ...acc, primary: false });
    const agg = ensureProv(acc.providerId, acc.providerName);
    agg.accountCount += 1;
    if (!acc.enabled) continue;
    agg.enabledAccountCount += 1;
    for (const k of TOKEN_KEYS) {
      agg.tokens[k] += acc.tokens[k];
      agg.breakdownByPeriod[k].uncached += acc.tokens[k];
    }
    agg.uncached += acc.tokens.today;
    if (acc.limitPct !== null) {
      agg._limitSum += acc.limitPct;
      agg._limitCount += 1;
      agg.lowestRemainingPercent = agg.lowestRemainingPercent === null
        ? acc.limitPct
        : Math.min(agg.lowestRemainingPercent, acc.limitPct);
    }
    if (!agg.resetIso && acc.resetIso) agg.resetIso = acc.resetIso;
    if (!agg.limitNote && acc.limitNote) agg.limitNote = acc.limitNote;
  }

  const totals = { lastHour: 0, today: 0, week: 0, month: 0, allTime: 0 };
  const outByProvider = Object.create(null);
  let poolLimitSum = 0;
  let poolLimitCount = 0;
  let poolLowest = null;

  for (const [pid, agg] of providerAgg.entries()) {
    for (const k of TOKEN_KEYS) totals[k] += agg.tokens[k];
    const promptDenom = agg.uncached + agg.cached;
    agg.cacheHitPercent = promptDenom > 0 ? Math.round((agg.cached / promptDenom) * 1000) / 10 : 0;
    for (const k of TOKEN_KEYS) {
      const bd = agg.breakdownByPeriod[k];
      const denom = bd.uncached + bd.cached;
      bd.cacheHitPercent = denom > 0 ? Math.round((bd.cached / denom) * 1000) / 10 : 0;
    }
    if (agg._limitCount > 0) {
      agg.avgRemainingPercent = Math.round((agg._limitSum / agg._limitCount) * 10) / 10;
      poolLimitSum += agg.avgRemainingPercent;
      poolLimitCount += 1;
      poolLowest = poolLowest === null ? agg.lowestRemainingPercent : Math.min(poolLowest, agg.lowestRemainingPercent);
    }
    const { _limitSum, _limitCount, ...clean } = agg;
    outByProvider[pid] = clean;
  }

  return {
    accounts,
    byProvider: outByProvider,
    totals,
    poolSummary: {
      enabledAccounts: accounts.filter((a) => a.enabled).length,
      totalAccounts: accounts.length,
      providersWithQuota: poolLimitCount,
      avgRemainingPercent: poolLimitCount > 0 ? Math.round((poolLimitSum / poolLimitCount) * 10) / 10 : null,
      lowestRemainingPercent: poolLowest,
    },
  };
}
