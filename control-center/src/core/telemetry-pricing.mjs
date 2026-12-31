const DAY_MS = 24 * 60 * 60 * 1000;

function createEmptyBucket() {
  return {
    inputTokens: 0,
    uncachedInputTokens: 0,
    cachedInputTokens: 0,
    cacheWriteTokens: 0,
    outputTokens: 0,
    reasoningOutputTokens: 0,
    totalTokens: 0,
    sessions: 0,
    recordedCostUsd: 0,
    estimatedApiCostUsd: 0,
    cacheSavingsUsd: 0,
    cacheHitPercent: 0,
  };
}

export function createWindowedStats() {
  return {
    lastHour: createEmptyBucket(),
    today: createEmptyBucket(),
    week: createEmptyBucket(),
    month: createEmptyBucket(),
    allTime: createEmptyBucket(),
  };
}

function finalizeBucket(b) {
  const promptDenom = b.uncachedInputTokens + b.cachedInputTokens + b.cacheWriteTokens;
  b.cacheHitPercent = promptDenom > 0 ? Math.round((b.cachedInputTokens / promptDenom) * 1000) / 10 : 0;
  b.recordedCostUsd = Math.round(b.recordedCostUsd * 10000) / 10000;
  b.estimatedApiCostUsd = Math.round(b.estimatedApiCostUsd * 10000) / 10000;
  b.cacheSavingsUsd = Math.round((b.cacheSavingsUsd || 0) * 10000) / 10000;
  return b;
}

export function finalizeWindowed(w) {
  finalizeBucket(w.lastHour);
  finalizeBucket(w.today);
  finalizeBucket(w.week);
  finalizeBucket(w.month);
  finalizeBucket(w.allTime);
  return w;
}

function normalizeModelPricingAlias(pid, rawMid) {
  const s = String(rawMid || '').trim();
  const agMatch = pid === 'antigravity' ? /^(?:gemini\s+(neon|carbon|hydrogen|helium)|orchestrator)\b/i.exec(s) : null;
  return agMatch ? (agMatch[1] ? `gemini-4-${agMatch[1].toLowerCase()}` : 'orchestrator') : s;
}

const pricingIndexCache = new WeakMap();

function getProviderPricingPrefixes(rates, pid) {
  if (!rates || typeof rates !== 'object') return [];
  const allKeys = Object.keys(rates);
  const keyCount = allKeys.length;
  let cached = pricingIndexCache.get(rates);
  if (!cached || cached.keyCount !== keyCount) {
    cached = { keyCount, byProvider: new Map() };
    pricingIndexCache.set(rates, cached);
  }
  let list = cached.byProvider.get(pid);
  if (!list) {
    const prefix = `${pid}:`;
    list = allKeys
      .filter((k) => k.startsWith(prefix))
      .sort((a, b) => b.length - a.length)
      .map((k) => ({ key: k, suffix: k.slice(prefix.length).toLowerCase() }));
    cached.byProvider.set(pid, list);
  }
  return list;
}

export function resolvePricingRate({
  providerId,
  modelId,
  pricingCatalog,
  customPricing = {},
  allowPaidFallback = true,
  freeOnly = false,
}) {
  const pid = String(providerId || '').toLowerCase();
  const mid = String(modelId || 'default').trim() || 'default';
  const normalizedMid = normalizeModelPricingAlias(pid, mid);
  const rates = pricingCatalog?.rates || {};
  const exactCustomKey = `${pid}:${mid}`;
  if (customPricing[exactCustomKey]) return { ...customPricing[exactCustomKey], key: exactCustomKey, rateSource: 'custom_override' };
  if (customPricing[mid]) return { ...customPricing[mid], key: mid, rateSource: 'custom_override' };
  const normalizedKey = `${pid}:${normalizedMid}`;
  const catalogHit = rates[exactCustomKey]
    ? [exactCustomKey, rates[exactCustomKey]]
    : (normalizedMid !== mid && rates[normalizedKey] ? [normalizedKey, rates[normalizedKey]] : null);
  if (catalogHit) return { ...catalogHit[1], billingMode: catalogHit[1].billingModeDefault || 'subscription_included', key: catalogHit[0], rateSource: 'reference_catalog' };

  // Longest prefix match using cached per-provider prefix index; read live rate values to avoid stale references
  const sortedPrefixes = getProviderPricingPrefixes(rates, pid);
  const lowMid = normalizedMid.toLowerCase();
  for (const { key: k, suffix } of sortedPrefixes) {
    const r = rates[k];
    if (r && suffix !== 'default' && lowMid.startsWith(suffix)) {
      const resolved = {
        inputPer1M: Number(r.inputPer1M || 0),
        cachedInputPer1M: Number(r.cachedInputPer1M || 0),
        outputPer1M: Number(r.outputPer1M || 0),
        billingMode: r.billingModeDefault || 'subscription_included',
        key: k,
        rateSource: 'reference_catalog',
      };
      if (freeOnly && !allowPaidFallback && (resolved.inputPer1M > 0 || resolved.outputPer1M > 0)) {
        return { ...resolved, blockedPaidFallback: true, rateSource: 'paid_fallback_blocked' };
      }
      return resolved;
    }
  }

  const fb = rates[`${pid}:default`];
  if (fb) {
    const fallbackRate = {
      inputPer1M: Number(fb.inputPer1M || 0),
      cachedInputPer1M: Number(fb.cachedInputPer1M || 0),
      outputPer1M: Number(fb.outputPer1M || 0),
      billingMode: fb.billingModeDefault || 'subscription_included',
      key: `${pid}:default`,
      rateSource: 'provider_fallback',
    };
    if (freeOnly && !allowPaidFallback && (fallbackRate.inputPer1M > 0 || fallbackRate.outputPer1M > 0)) {
      return { ...fallbackRate, blockedPaidFallback: true, rateSource: 'paid_fallback_blocked' };
    }
    return fallbackRate;
  }

  return {
    inputPer1M: 0,
    cachedInputPer1M: 0,
    outputPer1M: 0,
    billingMode: 'api_payg',
    key: exactCustomKey,
    rateSource: 'unconfigured',
  };
}

export function estimateCostUsd(usage, rate) {
  if (!rate) return 0;
  const cached = Math.max(0, Number(usage.cachedInputTokens || 0));
  const rawInput = Math.max(0, Number(usage.inputTokens || 0));
  const hasExplicitUncached =
    usage.uncachedInputTokens !== undefined &&
    usage.uncachedInputTokens !== null &&
    Number.isFinite(Number(usage.uncachedInputTokens));
  const nonCached = hasExplicitUncached
    ? Math.max(0, Number(usage.uncachedInputTokens))
    : Math.max(0, rawInput >= cached ? rawInput - cached : rawInput);
  const cacheWrite = Math.max(0, Number(usage.cacheWriteTokens || 0));
  const output = Math.max(0, Number(usage.outputTokens || 0));

  const cost =
    ((nonCached + cacheWrite) * Number(rate.inputPer1M || 0) +
      cached * Number(rate.cachedInputPer1M || 0) +
      output * Number(rate.outputPer1M || 0)) /
    1_000_000;
  return Number.isFinite(cost) ? cost : 0;
}

export function estimateCacheSavingsUsd(usage, rate) {
  if (!rate) return 0;
  const cached = Math.max(0, Number(usage.cachedInputTokens || 0));
  const diffPer1M = Math.max(0, Number(rate.inputPer1M || 0) - Number(rate.cachedInputPer1M || 0));
  const saved = (cached * diffPer1M) / 1_000_000;
  return Number.isFinite(saved) ? saved : 0;
}

function addUsageToBucket(bucket, usage, estCost, cacheSaved = 0, isNewSession = false) {
  const rawIn = Number(usage.inputTokens || 0);
  const cachedIn = Number(usage.cachedInputTokens || 0);
  const uncachedIn = usage.uncachedInputTokens !== undefined
    ? Math.max(0, Number(usage.uncachedInputTokens || 0))
    : Math.max(0, rawIn >= cachedIn ? rawIn - cachedIn : rawIn);
  bucket.inputTokens += rawIn;
  bucket.uncachedInputTokens += uncachedIn;
  bucket.cachedInputTokens += cachedIn;
  bucket.cacheWriteTokens += Number(usage.cacheWriteTokens || 0);
  bucket.outputTokens += Number(usage.outputTokens || 0);
  bucket.reasoningOutputTokens += Number(usage.reasoningOutputTokens || 0);
  bucket.totalTokens += Number(usage.totalTokens || 0);
  if (isNewSession) bucket.sessions += 1;
  bucket.recordedCostUsd += Number(usage.recordedCostUsd || 0);
  bucket.estimatedApiCostUsd += Number(estCost || 0);
  bucket.cacheSavingsUsd += Number(cacheSaved || 0);
}

export function addUsageToWindows(windowed, tsMs, nowMs, todayStartMs, usage, estCost, cacheSaved = 0, isNewSession = false) {
  addUsageToBucket(windowed.allTime, usage, estCost, cacheSaved, isNewSession);
  if (tsMs >= nowMs - 60 * 60 * 1000 && tsMs <= nowMs + 60_000) addUsageToBucket(windowed.lastHour, usage, estCost, cacheSaved, isNewSession);
  if (tsMs >= todayStartMs) addUsageToBucket(windowed.today, usage, estCost, cacheSaved, isNewSession);
  if (tsMs >= nowMs - 7 * DAY_MS) addUsageToBucket(windowed.week, usage, estCost, cacheSaved, isNewSession);
  if (tsMs >= nowMs - 30 * DAY_MS) addUsageToBucket(windowed.month, usage, estCost, cacheSaved, isNewSession);
}

const IANA_PARTS_FORMATTER_CACHE = new Map();

function getIanaPartsFormatter(timeZone) {
  const tz = String(timeZone || 'UTC');
  let fmt = IANA_PARTS_FORMATTER_CACHE.get(tz);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    });
    IANA_PARTS_FORMATTER_CACHE.set(tz, fmt);
  }
  return fmt;
}

function getIanaDateParts(tsMs, timeZone) {
  const parts = getIanaPartsFormatter(timeZone).formatToParts(new Date(tsMs));
  const map = {};
  for (const p of parts) {
    if (p.type !== 'literal') map[p.type] = Number(p.value);
  }
  return {
    year: map.year,
    month: map.month,
    day: map.day,
    hour: map.hour === 24 ? 0 : map.hour,
    minute: map.minute,
    second: map.second,
  };
}

/**
 * Validates and pins an IANA timezone name (clean-room adaptation of Javis603/token-monitor BucketTimezone).
 * Falls back to the host resolved timezone or 'UTC' if invalid/empty.
 */
export function resolveBucketTimezone(preferredTz = '') {
  const candidate = String(preferredTz || '').trim();
  if (candidate) {
    try {
      Intl.DateTimeFormat('en-US', { timeZone: candidate });
      return candidate;
    } catch {
      // fall through to host timezone
    }
  }
  try {
    const sysTz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (sysTz) {
      Intl.DateTimeFormat('en-US', { timeZone: sysTz });
      return sysTz;
    }
  } catch {
    // fall through to UTC
  }
  return 'UTC';
}

/**
 * Formats an epoch timestamp into a DST-safe IANA local day key: YYYY-MM-DD.
 */
export function formatIanaDayKey(tsMs, timeZone = 'UTC') {
  const tz = resolveBucketTimezone(timeZone);
  const p = getIanaDateParts(tsMs, tz);
  return `${String(p.year).padStart(4, '0')}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
}

/**
 * Formats an epoch timestamp into a DST-safe IANA local hour key: YYYY-MM-DDTHH.
 */
export function formatIanaHourKey(tsMs, timeZone = 'UTC') {
  const tz = resolveBucketTimezone(timeZone);
  const p = getIanaDateParts(tsMs, tz);
  return `${String(p.year).padStart(4, '0')}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}T${String(p.hour).padStart(2, '0')}`;
}

/**
 * Computes the exact UTC epoch ms for local midnight (00:00:00) of `nowMs`'s calendar day
 * in the pinned IANA timezone, handling 23h spring-forward and 25h fall-back DST transitions.
 */
export function getIanaDayStartMs(nowMs, timeZone = 'UTC') {
  const tz = resolveBucketTimezone(timeZone);
  const p = getIanaDateParts(nowMs, tz);
  const targetUtcAsLocal = Date.UTC(p.year, p.month - 1, p.day, 0, 0, 0);
  let candidate = targetUtcAsLocal;
  for (let i = 0; i < 3; i += 1) {
    const local = getIanaDateParts(candidate, tz);
    const localAsUtc = Date.UTC(local.year, local.month - 1, local.day, local.hour, local.minute, local.second);
    const diff = localAsUtc - targetUtcAsLocal;
    if (diff === 0) break;
    candidate -= diff;
  }
  return candidate;
}

/**
 * Builds the last `count` unique ascending YYYY-MM-DD calendar day keys pinned to `timeZone`
 * without fixed 24h subtraction drift across DST transitions.
 */
export function buildRecentIanaDayKeys(nowMs, count = 14, timeZone = 'UTC') {
  const tz = resolveBucketTimezone(timeZone);
  const total = Math.max(1, Math.floor(Number(count) || 14));
  const p = getIanaDateParts(nowMs, tz);
  const keys = [];
  for (let offset = total - 1; offset >= 0; offset -= 1) {
    const dt = new Date(Date.UTC(p.year, p.month - 1, p.day - offset, 12, 0, 0));
    const y = dt.getUTCFullYear();
    const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
    const d = String(dt.getUTCDate()).padStart(2, '0');
    keys.push(`${y}-${m}-${d}`);
  }
  return keys;
}
