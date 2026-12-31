import { formatIanaHourKey } from './telemetry-pricing.mjs';

export const MAX_FLEET_ACCOUNTS = 64;
const DESKTOP_MONOLITH_THRESHOLD = 100_000_000;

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

function toSafeDateIso(val) {
  if (typeof val !== 'string') return null;
  const trimmed = val.trim();
  if (!trimmed) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    const ts = Date.parse(`${trimmed}T23:59:59Z`);
    return Number.isFinite(ts) ? trimmed : null;
  }
  const ts = Date.parse(trimmed);
  if (!Number.isFinite(ts)) return null;
  return trimmed.slice(0, 40);
}

export function computeSubscriptionExpiry(expiresAt, { warnDays = 7, critDays = 3, nowMs = Date.now() } = {}) {
  const clean = toSafeDateIso(expiresAt);
  if (!clean) {
    return { subscriptionExpiresAt: null, daysUntilExpiry: null, subscriptionStatus: null };
  }
  const expMs = /^\d{4}-\d{2}-\d{2}$/.test(clean)
    ? Date.parse(`${clean}T23:59:59Z`)
    : Date.parse(clean);
  if (!Number.isFinite(expMs)) {
    return { subscriptionExpiresAt: null, daysUntilExpiry: null, subscriptionStatus: null };
  }
  const diffMs = expMs - (Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now());
  const daysUntilExpiry = diffMs <= 0
    ? Math.floor(diffMs / 86_400_000)
    : Math.ceil(diffMs / 86_400_000);
  const wDays = Number.isFinite(Number(warnDays)) ? Math.max(1, Number(warnDays)) : 7;
  const cDays = Number.isFinite(Number(critDays)) ? Math.max(0, Math.min(wDays, Number(critDays))) : 3;
  let subscriptionStatus = 'ok';
  if (diffMs <= 0) subscriptionStatus = 'expired';
  else if (daysUntilExpiry <= cDays) subscriptionStatus = 'crit';
  else if (daysUntilExpiry <= wDays) subscriptionStatus = 'warn';
  const expiryLabel = diffMs > 0 && diffMs < 86_400_000
    ? Math.ceil(diffMs / 3_600_000) + 'ч'
    : daysUntilExpiry + 'д';
  return { subscriptionExpiresAt: clean, daysUntilExpiry, subscriptionStatus, expiryLabel };
}

function resolveBottleneck(hourlyLimitPct, weeklyLimitPct) {
  const hasH = hourlyLimitPct !== null;
  const hasW = weeklyLimitPct !== null;
  if (hasH && hasW) return weeklyLimitPct < hourlyLimitPct ? 'weekly' : 'hourly';
  if (hasW) return 'weekly';
  if (hasH) return 'hourly';
  return null;
}

function computeEffectiveLimit(hourlyLimitPct, weeklyLimitPct, fallbackLimitPct = null) {
  const vals = [hourlyLimitPct, weeklyLimitPct].filter((v) => v !== null);
  return vals.length > 0 ? Math.min(...vals) : fallbackLimitPct;
}

export function normalizeProviderMetaMap(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  let count = 0;
  for (const [rawPid, item] of Object.entries(raw)) {
    if (count >= MAX_FLEET_ACCOUNTS) break;
    const pid = String(rawPid || '').trim().toLowerCase();
    if (!SAFE_ID_RE.test(pid) || RESERVED_KEYS.has(pid) || !item || typeof item !== 'object' || Array.isArray(item)) continue;
    out[pid] = {
      accountName: toSafeText(item.accountName, 100, ''),
      plan: toSafeText(item.plan, 40, ''),
      subscriptionExpiresAt: toSafeDateIso(item.subscriptionExpiresAt),
      subscriptionAutoRenew: Boolean(item.subscriptionAutoRenew),
      hourlyLimitPct: toSafeLimitPct(item.hourlyLimitPct),
      weeklyLimitPct: toSafeLimitPct(item.weeklyLimitPct),
      hourlyResetIso: typeof item.hourlyResetIso === 'string' && item.hourlyResetIso.trim() ? item.hourlyResetIso.trim().slice(0, 40) : null,
      weeklyResetIso: typeof item.weeklyResetIso === 'string' && item.weeklyResetIso.trim() ? item.weeklyResetIso.trim().slice(0, 40) : null,
      note: toSafeText(item.note, 140, ''),
    };
    count += 1;
  }
  return out;
}

export function normalizeFleetAccount(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const rawId = typeof raw.id === 'string' ? raw.id.trim().toLowerCase() : '';
  if (!SAFE_ID_RE.test(rawId) || RESERVED_KEYS.has(rawId)) return null;

  const rawProvider = typeof raw.providerId === 'string' ? raw.providerId.trim().toLowerCase() : '';
  const providerId = SAFE_ID_RE.test(rawProvider) && !RESERVED_KEYS.has(rawProvider) ? rawProvider : 'custom';
  const providerName = toSafeText(raw.providerName, 80, providerId);
  const label = toSafeText(raw.label, 80, rawId);
  const accountName = toSafeText(raw.accountName, 100, '');
  const plan = toSafeText(raw.plan, 40, 'Pro');
  const enabled = raw.enabled === undefined ? true : Boolean(raw.enabled);
  const rawTokens = raw.tokens && typeof raw.tokens === 'object' ? raw.tokens : {};
  const tokens = {};
  for (const key of TOKEN_KEYS) {
    tokens[key] = toSafeInt(rawTokens[key]);
  }
  const hourlyLimitPct = toSafeLimitPct(raw.hourlyLimitPct);
  const weeklyLimitPct = toSafeLimitPct(raw.weeklyLimitPct);
  const hourlyResetIso = typeof raw.hourlyResetIso === 'string' && raw.hourlyResetIso.trim()
    ? raw.hourlyResetIso.trim().slice(0, 40)
    : null;
  const weeklyResetIso = typeof raw.weeklyResetIso === 'string' && raw.weeklyResetIso.trim()
    ? raw.weeklyResetIso.trim().slice(0, 40)
    : null;
  const limitPct = computeEffectiveLimit(hourlyLimitPct, weeklyLimitPct, toSafeLimitPct(raw.limitPct));
  const bottleneckWindow = resolveBottleneck(hourlyLimitPct, weeklyLimitPct);
  const limitNote = toSafeText(raw.limitNote, 140, '');
  const resetIso = typeof raw.resetIso === 'string' && raw.resetIso.trim()
    ? raw.resetIso.trim().slice(0, 40)
    : (bottleneckWindow === 'weekly' ? (weeklyResetIso || hourlyResetIso) : (hourlyResetIso || weeklyResetIso));
  const subscriptionExpiresAt = toSafeDateIso(raw.subscriptionExpiresAt);
  const subscriptionAutoRenew = Boolean(raw.subscriptionAutoRenew);

  return {
    id: rawId,
    providerId,
    providerName,
    label,
    accountName,
    plan,
    enabled,
    tokens,
    cacheHitPercent: toSafeLimitPct(raw.cacheHitPercent),
    limitPct,
    hourlyLimitPct,
    weeklyLimitPct,
    bottleneckWindow,
    limitNote,
    resetIso,
    hourlyResetIso,
    weeklyResetIso,
    subscriptionExpiresAt,
    subscriptionAutoRenew,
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

export function buildHourlySeries24(records = [], nowMs = Date.now(), timeZone = '') {
  const refMs = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
  const buckets = [];
  const byKey = new Map();

  for (let offset = 23; offset >= 0; offset--) {
    const dt = new Date(refMs - offset * 3600_000);
    const key = timeZone ? formatIanaHourKey(dt.getTime(), timeZone) : makeLocalHourKey(dt);
    const label = `${timeZone ? key.slice(11, 13) : String(dt.getHours()).padStart(2, '0')}:00`;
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
    const key = timeZone ? formatIanaHourKey(tsMs, timeZone) : makeLocalHourKey(new Date(tsMs));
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

function inferWindowFromReset(limitPct, resetIso, nowMs = Date.now()) {
  if (limitPct === null || !resetIso) return { hourlyLimitPct: null, weeklyLimitPct: null, hourlyResetIso: null, weeklyResetIso: null };
  const ts = Date.parse(resetIso);
  if (!Number.isFinite(ts)) return { hourlyLimitPct: null, weeklyLimitPct: null, hourlyResetIso: null, weeklyResetIso: null };
  const diffHours = (ts - nowMs) / 3600_000;
  if (diffHours >= 48) {
    return { hourlyLimitPct: null, weeklyLimitPct: limitPct, hourlyResetIso: null, weeklyResetIso: resetIso };
  }
  return { hourlyLimitPct: limitPct, weeklyLimitPct: null, hourlyResetIso: resetIso, weeklyResetIso: null };
}

export function extractLiveProviderQuota(providerId, provObj = {}, nowMs = Date.now()) {
  const pid = String(providerId || '').toLowerCase();
  const q = provObj?.quota || null;
  const subscriptionExpiresAt = toSafeDateIso(
    q?.subscriptionExpiresAt || q?.planStatus?.expiresAt || provObj?.subscriptionExpiresAt,
  );

  if (q && (q.primary || q.secondary)) {
    const hourlyLimitPct = q.primary ? toSafeLimitPct(q.primary.remainingPercent) : null;
    const weeklyLimitPct = q.secondary ? toSafeLimitPct(q.secondary.remainingPercent) : null;
    const hourlyResetIso = toSafeDateIso(q.primary?.resetsAtIso) || toSafeDateIso(q.primary?.resetTime);
    const weeklyResetIso = toSafeDateIso(q.secondary?.resetsAtIso) || toSafeDateIso(q.secondary?.resetTime);
    const bottleneckWindow = resolveBottleneck(hourlyLimitPct, weeklyLimitPct);
    const limitPct = computeEffectiveLimit(hourlyLimitPct, weeklyLimitPct, null);
    const parts = [];
    if (hourlyLimitPct !== null) parts.push(`5ч: ${hourlyLimitPct}%`);
    if (weeklyLimitPct !== null) parts.push(`7д: ${weeklyLimitPct}%`);
    return {
      limitPct,
      hourlyLimitPct,
      weeklyLimitPct,
      bottleneckWindow,
      limitNote: parts.join(' · ') || `${pid || 'provider'} quota`,
      resetIso: bottleneckWindow === 'weekly' ? (weeklyResetIso || hourlyResetIso) : (hourlyResetIso || weeklyResetIso),
      hourlyResetIso,
      weeklyResetIso,
      subscriptionExpiresAt,
    };
  }

  if (pid === 'antigravity' && q) {
    const models = Array.isArray(q.modelsWithQuota) ? q.modelsWithQuota : [];
    const gemini = models.filter((m) => /gemini/i.test(String(m?.label || '')));
    const claude = models.filter((m) => /claude/i.test(String(m?.label || '')));
    const geminiNums = gemini.map((m) => toSafeLimitPct(m?.remainingPercent)).filter((v) => v !== null);
    const claudeNums = claude.map((m) => toSafeLimitPct(m?.remainingPercent)).filter((v) => v !== null);
    const gMin = geminiNums.length ? Math.min(...geminiNums) : null;
    const cMin = claudeNums.length ? Math.min(...claudeNums) : null;
    const low = toSafeLimitPct(q.lowestQuotaPercent ?? gMin ?? cMin);
    const resetIso = toSafeDateIso(q.resetsAtIso) || toSafeDateIso(gemini[0]?.resetsAtIso || models[0]?.resetsAtIso) || gemini[0]?.resetTime || models[0]?.resetTime || null;
    const inferred = inferWindowFromReset(low, resetIso, nowMs);
    const hourlyLimitPct = toSafeLimitPct(q.hourlyRemainingPercent) ?? inferred.hourlyLimitPct;
    const weeklyLimitPct = toSafeLimitPct(q.weeklyRemainingPercent) ?? inferred.weeklyLimitPct;
    const parts = [];
    if (gMin !== null) parts.push(`Gemini ${gMin}%`);
    if (cMin !== null) parts.push(`Claude ${cMin}%`);
    return {
      limitPct: low,
      hourlyLimitPct,
      weeklyLimitPct,
      bottleneckWindow: resolveBottleneck(hourlyLimitPct, weeklyLimitPct),
      limitNote: parts.join(' · ') || 'antigravity live',
      resetIso,
      hourlyResetIso: inferred.hourlyResetIso,
      weeklyResetIso: inferred.weeklyResetIso,
      subscriptionExpiresAt,
    };
  }

  if (pid === 'qoder') {
    const rem = q?.remainingPercent ?? q?.lowestQuotaPercent;
    if (rem !== undefined && rem !== null) {
      const limitPct = toSafeLimitPct(rem);
      const resetIso = toSafeDateIso(q.resetsAtIso) || toSafeDateIso(q.resetTime);
      const inferred = inferWindowFromReset(limitPct, resetIso, nowMs);
      const hourlyLimitPct = toSafeLimitPct(q.hourlyRemainingPercent) ?? inferred.hourlyLimitPct;
      const weeklyLimitPct = toSafeLimitPct(q.weeklyRemainingPercent) ?? inferred.weeklyLimitPct;
      return {
        limitPct,
        hourlyLimitPct,
        weeklyLimitPct,
        bottleneckWindow: resolveBottleneck(hourlyLimitPct, weeklyLimitPct),
        limitNote: toSafeText(q.planTier || q.source || 'qoder live', 140, 'qoder live'),
        resetIso,
        hourlyResetIso: inferred.hourlyResetIso,
        weeklyResetIso: inferred.weeklyResetIso,
        subscriptionExpiresAt,
      };
    }
  }

  if (q && q.lowestQuotaPercent !== undefined && q.lowestQuotaPercent !== null) {
    const limitPct = toSafeLimitPct(q.lowestQuotaPercent);
    const resetIso = toSafeDateIso(q.resetsAtIso) || toSafeDateIso(q.resetTime);
    const inferred = inferWindowFromReset(limitPct, resetIso, nowMs);
    const hourlyLimitPct = toSafeLimitPct(q.hourlyRemainingPercent) ?? inferred.hourlyLimitPct;
    const weeklyLimitPct = toSafeLimitPct(q.weeklyRemainingPercent) ?? inferred.weeklyLimitPct;
    return {
      limitPct,
      hourlyLimitPct,
      weeklyLimitPct,
      bottleneckWindow: resolveBottleneck(hourlyLimitPct, weeklyLimitPct),
      limitNote: toSafeText(q.planTier || q.source || 'live quota', 140, 'live quota'),
      resetIso,
      hourlyResetIso: inferred.hourlyResetIso,
      weeklyResetIso: inferred.weeklyResetIso,
      subscriptionExpiresAt,
    };
  }

  if (pid === 'workbuddy' || pid === 'workbuddy-ai') {
    return {
      limitPct: 100,
      hourlyLimitPct: null,
      weeklyLimitPct: null,
      bottleneckWindow: null,
      limitNote: 'free 0.00x',
      resetIso: null,
      hourlyResetIso: null,
      weeklyResetIso: null,
      subscriptionExpiresAt,
    };
  }

  return {
    limitPct: null,
    hourlyLimitPct: null,
    weeklyLimitPct: null,
    bottleneckWindow: null,
    limitNote: 'API / нет локальной квоты',
    resetIso: null,
    hourlyResetIso: null,
    weeklyResetIso: null,
    subscriptionExpiresAt,
  };
}

export function buildMultiAccountPoolSummary({
  byProvider = {},
  customAccounts = [],
  providerMeta = {},
  subWarnDays = 7,
  subCritDays = 3,
  nowMs = Date.now(),
} = {}) {
  const accounts = [];
  const providerAgg = new Map();
  const explicitHits = new Map();
  const metaMap = normalizeProviderMetaMap(providerMeta);
  const expOpts = { warnDays: subWarnDays, critDays: subCritDays, nowMs };

  function ensureProv(pid, displayName) {
    let entry = providerAgg.get(pid);
    if (!entry) {
      entry = {
        providerId: pid,
        displayName: displayName || pid,
        accountName: '',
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
        hourlyRemainingPercent: null,
        weeklyRemainingPercent: null,
        hourlyResetIso: null,
        weeklyResetIso: null,
        bottleneckWindow: null,
        resetIso: null,
        limitNote: '',
        subscriptionExpiresAt: null,
        daysUntilExpiry: null,
        subscriptionStatus: null,
      };
      providerAgg.set(pid, entry);
    }
    return entry;
  }

  function applyDualWindowAndExpiry(agg, acc) {
    if (acc.accountName && !agg.accountName) agg.accountName = acc.accountName;
    if (acc.hourlyLimitPct !== null && acc.hourlyLimitPct !== undefined) {
      agg.hourlyRemainingPercent = agg.hourlyRemainingPercent === null
        ? acc.hourlyLimitPct
        : Math.min(agg.hourlyRemainingPercent, acc.hourlyLimitPct);
      if (!agg.hourlyResetIso && acc.hourlyResetIso) agg.hourlyResetIso = acc.hourlyResetIso;
    }
    if (acc.weeklyLimitPct !== null && acc.weeklyLimitPct !== undefined) {
      agg.weeklyRemainingPercent = agg.weeklyRemainingPercent === null
        ? acc.weeklyLimitPct
        : Math.min(agg.weeklyRemainingPercent, acc.weeklyLimitPct);
      if (!agg.weeklyResetIso && acc.weeklyResetIso) agg.weeklyResetIso = acc.weeklyResetIso;
    }
    if (acc.subscriptionExpiresAt) {
      if (agg.daysUntilExpiry === null || (acc.daysUntilExpiry !== null && acc.daysUntilExpiry < agg.daysUntilExpiry)) {
        agg.subscriptionExpiresAt = acc.subscriptionExpiresAt;
        agg.daysUntilExpiry = acc.daysUntilExpiry;
        agg.expiryLabel = acc.expiryLabel;
        agg.subscriptionStatus = acc.subscriptionStatus;
      }
    }
  }

  // Primary live accounts discovered by Control Center
  for (const [rawPid, pObj] of Object.entries(byProvider || {})) {
    const pid = String(rawPid || '').trim().toLowerCase();
    if (!pid || RESERVED_KEYS.has(pid) || !pObj || typeof pObj !== 'object') continue;
    const wins = pObj.windows || {};
    const qInfo = extractLiveProviderQuota(pid, pObj, nowMs);
    const meta = metaMap[pid] || null;
    const displayName = toSafeText(pObj.displayName, 80, pid);
    const accountName = toSafeText(meta?.accountName || pObj?.accountName, 100, '');
    const hourlyLimitPct = qInfo.hourlyLimitPct ?? meta?.hourlyLimitPct ?? null;
    const weeklyLimitPct = qInfo.weeklyLimitPct ?? meta?.weeklyLimitPct ?? null;
    const effLimitPct = computeEffectiveLimit(hourlyLimitPct, weeklyLimitPct, qInfo.limitPct);
    const bottleneckWindow = resolveBottleneck(hourlyLimitPct, weeklyLimitPct) || qInfo.bottleneckWindow;
    const hourlyResetIso = qInfo.hourlyResetIso || meta?.hourlyResetIso || null;
    const weeklyResetIso = qInfo.weeklyResetIso || meta?.weeklyResetIso || null;
    const resetIso = bottleneckWindow === 'weekly'
      ? (weeklyResetIso || hourlyResetIso || qInfo.resetIso)
      : (hourlyResetIso || weeklyResetIso || qInfo.resetIso);
    const expiry = computeSubscriptionExpiry(meta?.subscriptionExpiresAt || qInfo.subscriptionExpiresAt, expOpts);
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
      accountName,
      label: accountName ? `${accountName} (live)` : `${displayName} #1 (live)`,
      plan: toSafeText(meta?.plan || pObj?.quota?.planStatus?.planName || pObj?.quota?.planType || pObj?.quota?.planTier, 40, 'live'),
      enabled: true,
      primary: true,
      tokens,
      limitPct: effLimitPct,
      hourlyLimitPct,
      weeklyLimitPct,
      bottleneckWindow,
      limitNote: meta?.note || qInfo.limitNote,
      resetIso,
      hourlyResetIso,
      weeklyResetIso,
      subscriptionExpiresAt: expiry.subscriptionExpiresAt,
      daysUntilExpiry: expiry.daysUntilExpiry,
      expiryLabel: expiry.expiryLabel,
      subscriptionStatus: expiry.subscriptionStatus,
      subscriptionAutoRenew: Boolean(meta?.subscriptionAutoRenew),
    };
    accounts.push(primaryAcc);

    const agg = ensureProv(pid, displayName);
    agg.accountCount += 1;
    agg.enabledAccountCount += 1;
    for (const k of TOKEN_KEYS) {
      agg.tokens[k] += tokens[k];
      const wk = wins[k] || {};
      const bd = agg.breakdownByPeriod[k];
      const hit = toSafeLimitPct(wk.cacheHitPercent ?? pObj.cacheHitPercent);
      if (hit !== null) explicitHits.set(bd, hit);
      bd.uncached += toSafeInt(wk.uncachedInputTokens);
      bd.cacheWrite += toSafeInt(wk.cacheWriteTokens);
      bd.cached += toSafeInt(wk.cachedInputTokens);
      bd.output += toSafeInt(wk.outputTokens);
    }
    agg.uncached += toSafeInt(wins.today?.uncachedInputTokens);
    agg.cached += toSafeInt(wins.today?.cachedInputTokens);
    agg.output += toSafeInt(wins.today?.outputTokens);
    if (effLimitPct !== null) {
      agg._limitSum += effLimitPct;
      agg._limitCount += 1;
      agg.lowestRemainingPercent = agg.lowestRemainingPercent === null
        ? effLimitPct
        : Math.min(agg.lowestRemainingPercent, effLimitPct);
    }
    if (!agg.resetIso && resetIso) agg.resetIso = resetIso;
    if (!agg.limitNote && primaryAcc.limitNote) agg.limitNote = primaryAcc.limitNote;
    applyDualWindowAndExpiry(agg, primaryAcc);
  }

  // User-managed additional accounts (Antigravity #2, Codex #2, custom AIs)
  const cleanCustom = normalizeFleetAccountsList(customAccounts);
  for (const acc of cleanCustom) {
    const expiry = computeSubscriptionExpiry(acc.subscriptionExpiresAt, expOpts);
    const enriched = {
      ...acc,
      accountName: acc.accountName || acc.label,
      subscriptionExpiresAt: expiry.subscriptionExpiresAt,
      daysUntilExpiry: expiry.daysUntilExpiry,
      expiryLabel: expiry.expiryLabel,
      subscriptionStatus: expiry.subscriptionStatus,
      primary: false,
    };
    accounts.push(enriched);
    const agg = ensureProv(acc.providerId, acc.providerName);
    agg.accountCount += 1;
    if (!acc.enabled) continue;
    agg.enabledAccountCount += 1;
    for (const k of TOKEN_KEYS) {
      const count = acc.tokens[k];
      const cached = Math.round(count * (acc.cacheHitPercent ?? 0) / 100);
      if (acc.cacheHitPercent !== null) explicitHits.set(agg.breakdownByPeriod[k], acc.cacheHitPercent);
      agg.tokens[k] += count;
      agg.breakdownByPeriod[k].uncached += count - cached;
      agg.breakdownByPeriod[k].cached += cached;
      if (k === 'today') {
        agg.uncached += count - cached;
        agg.cached += cached;
      }
    }
    if (acc.limitPct !== null) {
      agg._limitSum += acc.limitPct;
      agg._limitCount += 1;
      agg.lowestRemainingPercent = agg.lowestRemainingPercent === null
        ? acc.limitPct
        : Math.min(agg.lowestRemainingPercent, acc.limitPct);
    }
    if (!agg.resetIso && acc.resetIso) agg.resetIso = acc.resetIso;
    if (!agg.limitNote && acc.limitNote) agg.limitNote = acc.limitNote;
    applyDualWindowAndExpiry(agg, enriched);
  }

  const totals = { lastHour: 0, today: 0, week: 0, month: 0, allTime: 0 };
  const outByProvider = Object.create(null);
  let poolLimitSum = 0;
  let poolLimitCount = 0;
  let poolLowest = null;
  let expiringSubscriptionsCount = 0;

  for (const [pid, agg] of providerAgg.entries()) {
    for (const k of TOKEN_KEYS) totals[k] += agg.tokens[k];
    for (const k of TOKEN_KEYS) {
      const bd = agg.breakdownByPeriod[k];
      const denom = bd.uncached + bd.cached;
      const explicit = agg.enabledAccountCount === 1 ? explicitHits.get(bd) : null;
      bd.cacheHitPercent = explicit ?? (denom > 0 ? Math.round((bd.cached / denom) * 1000) / 10 : 0);
    }
    agg.cacheHitPercent = agg.breakdownByPeriod.today.cacheHitPercent;
    agg.bottleneckWindow = resolveBottleneck(agg.hourlyRemainingPercent, agg.weeklyRemainingPercent);
    if (agg.bottleneckWindow === 'weekly' && agg.weeklyResetIso) {
      agg.resetIso = agg.weeklyResetIso;
    } else if (agg.bottleneckWindow === 'hourly' && agg.hourlyResetIso) {
      agg.resetIso = agg.hourlyResetIso;
    }
    if (agg.subscriptionStatus === 'expired' || agg.subscriptionStatus === 'crit' || agg.subscriptionStatus === 'warn') {
      expiringSubscriptionsCount += 1;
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
      expiringSubscriptionsCount,
    },
  };
}

export function extractAdapterAccountName(adapter) {
  const candidates = [
    adapter?.accountName,
    adapter?.claudeMeta?.displayName,
    adapter?.desktopMeta?.displayName,
    adapter?.copilotMeta?.login,
    adapter?.email,
    adapter?.grokMeta?.email,
    adapter?.cursorMeta?.email,
    adapter?.minimaxMeta?.userName,
    adapter?.userName,
    adapter?.dshMeta?.accountIssuer,
  ];
  for (const c of candidates) {
    if (typeof c === 'string' && c.trim()) return c.trim().slice(0, 100);
  }
  return '';
}

function clampNonNegativePercent(raw) {
  if (raw === null || raw === undefined || raw === '') return null;
  const n = Number(raw);
  if (!Number.isFinite(n)) return null;
  return Math.round(Math.max(0, Math.min(100, n)) * 10) / 10;
}

const SAFE_EXPORT_PROVIDERS = new Set([
  'antigravity', 'claude', 'codex', 'copilot', 'cursor', 'deepseek',
  'gemini', 'glm', 'grok', 'kimi', 'mimo', 'minimax', 'qoder', 'workbuddy', 'zcode', 'custom',
]);
const SAFE_EXPORT_PLAN_RE = /^[a-z0-9._-]{1,24}$/i;
const STRICT_ISO_TS_RE = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,6})?)?(?:Z|[+-]\d{2}:\d{2}))?$/;

function toStrictSafeTimestamp(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!STRICT_ISO_TS_RE.test(trimmed)) return null;
  const parsed = Date.parse(trimmed);
  if (!Number.isFinite(parsed)) return null;
  return new Date(parsed).toISOString();
}

function toAllowlistedProvider(raw) {
  const pid = String(raw || '').trim().toLowerCase();
  return SAFE_EXPORT_PROVIDERS.has(pid) ? pid : 'custom';
}

function toAllowlistedPlan(raw) {
  const p = String(raw || '').trim();
  return SAFE_EXPORT_PLAN_RE.test(p) ? p.toLowerCase() : null;
}

export function buildSafeAccountsExport({
  generatedAt = new Date().toISOString(),
  accounts = [],
  providerMeta = {},
  nowMs = Date.now(),
} = {}) {
  const safeAccounts = normalizeFleetAccountsList(accounts).map((acc, idx) => {
    const expiry = computeSubscriptionExpiry(toStrictSafeTimestamp(acc.subscriptionExpiresAt), { nowMs });
    return {
      alias: `acct-${String(idx + 1).padStart(3, '0')}`,
      providerId: toAllowlistedProvider(acc.providerId),
      plan: toAllowlistedPlan(acc.plan),
      enabled: Boolean(acc.enabled),
      tokens: { ...acc.tokens },
      cacheHitPercent: clampNonNegativePercent(acc.cacheHitPercent),
      hourlyLimitPct: clampNonNegativePercent(acc.hourlyLimitPct),
      weeklyLimitPct: clampNonNegativePercent(acc.weeklyLimitPct),
      limitPct: clampNonNegativePercent(acc.limitPct),
      hourlyResetIso: toStrictSafeTimestamp(acc.hourlyResetIso),
      weeklyResetIso: toStrictSafeTimestamp(acc.weeklyResetIso),
      bottleneckWindow: ['hourly', 'weekly'].includes(acc.bottleneckWindow) ? acc.bottleneckWindow : null,
      subscriptionExpiresAt: expiry.subscriptionExpiresAt,
      subscriptionStatus: expiry.subscriptionStatus,
    };
  });

  const metaMap = normalizeProviderMetaMap(providerMeta);
  const providerMetaSummary = Object.entries(metaMap).map(([providerId, meta]) => {
    const expiry = computeSubscriptionExpiry(toStrictSafeTimestamp(meta.subscriptionExpiresAt), { nowMs });
    return {
      providerId: toAllowlistedProvider(providerId),
      plan: toAllowlistedPlan(meta.plan),
      hourlyLimitPct: clampNonNegativePercent(meta.hourlyLimitPct),
      weeklyLimitPct: clampNonNegativePercent(meta.weeklyLimitPct),
      hourlyResetIso: toStrictSafeTimestamp(meta.hourlyResetIso),
      weeklyResetIso: toStrictSafeTimestamp(meta.weeklyResetIso),
      subscriptionExpiresAt: expiry.subscriptionExpiresAt,
      subscriptionStatus: expiry.subscriptionStatus,
    };
  });

  return {
    schemaVersion: '1.0.0',
    artifactClass: 'SAFE_METADATA_ONLY',
    generatedAt: toStrictSafeTimestamp(generatedAt) || new Date(nowMs).toISOString(),
    exclusions: ['credential_material', 'identity_metadata', 'display_strings'],
    accounts: safeAccounts,
    providerMetaSummary,
  };
}
