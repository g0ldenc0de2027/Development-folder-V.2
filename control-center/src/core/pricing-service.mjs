import fsSync from 'node:fs';
import { writeFileAtomicAclSafe } from './win-safe-io.mjs';

const EMPTY_CATALOG = Object.freeze({ schemaVersion: 1, currency: 'USD', rates: {} });
const ISO_WITH_TZ_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/i;

/**
 * Validates a pricing catalog object before accepting it as live or cached state.
 * Clean-room adaptation of Javis603/token-monitor pricing::refresh() safety rules.
 */
export function validatePricingCatalog(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, reason: 'CATALOG_NOT_OBJECT' };
  }
  if (!raw.rates || typeof raw.rates !== 'object' || Array.isArray(raw.rates)) {
    return { ok: false, reason: 'RATES_NOT_OBJECT' };
  }
  const keys = Object.keys(raw.rates);
  if (keys.length === 0) {
    return { ok: false, reason: 'RATES_EMPTY' };
  }
  for (const key of keys) {
    const entry = raw.rates[key];
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      return { ok: false, reason: `INVALID_RATE_ENTRY:${key}` };
    }
    for (const field of ['inputPer1M', 'cachedInputPer1M', 'outputPer1M']) {
      if (entry[field] !== undefined) {
        const val = entry[field];
        if (typeof val !== 'number' || !Number.isFinite(val) || val < 0) {
          return { ok: false, reason: `INVALID_RATE_VALUE:${key}.${field}` };
        }
      }
    }
    if (entry.history !== undefined) {
      if (!Array.isArray(entry.history)) {
        return { ok: false, reason: `INVALID_RATE_HISTORY:${key}` };
      }
      const seenDates = new Set();
      for (const h of entry.history) {
        if (!h || typeof h !== 'object' || Array.isArray(h)) {
          return { ok: false, reason: `INVALID_RATE_HISTORY_ENTRY:${key}` };
        }
        const dateStr = String(h.effectiveFromUtc || '').trim();
        const ts = ISO_WITH_TZ_RE.test(dateStr) ? Date.parse(dateStr) : NaN;
        if (!Number.isFinite(ts)) {
          return { ok: false, reason: `INVALID_RATE_HISTORY_DATE:${key}` };
        }
        if (seenDates.has(ts)) {
          return { ok: false, reason: `DUPLICATE_RATE_HISTORY_DATE:${key}` };
        }
        seenDates.add(ts);
        let hasRateField = false;
        for (const field of ['inputPer1M', 'cachedInputPer1M', 'outputPer1M']) {
          if (h[field] !== undefined) {
            hasRateField = true;
            if (typeof h[field] !== 'number' || !Number.isFinite(h[field]) || h[field] < 0) {
              return { ok: false, reason: `INVALID_RATE_HISTORY_VALUE:${key}.${field}` };
            }
          }
        }
        if (!hasRateField) {
          return { ok: false, reason: `EMPTY_RATE_HISTORY_ENTRY:${key}` };
        }
      }
    }
    if (entry.peakRules !== undefined) {
      if (!Array.isArray(entry.peakRules)) {
        return { ok: false, reason: `INVALID_PEAK_RULES:${key}` };
      }
      for (const rule of entry.peakRules) {
        if (!rule || typeof rule !== 'object' || Array.isArray(rule)) {
          return { ok: false, reason: `INVALID_PEAK_RULE_ENTRY:${key}` };
        }
        const start = rule.startHourUtc;
        const end = rule.endHourUtc;
        const mult = rule.multiplier;
        if (typeof start !== 'number' || typeof end !== 'number' || !Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start > 24 || end < 0 || end > 24 || start === end) {
          return { ok: false, reason: `INVALID_PEAK_RULE_WINDOW:${key}` };
        }
        if (typeof mult !== 'number' || !Number.isFinite(mult) || mult < 0.1 || mult > 10) {
          return { ok: false, reason: `INVALID_PEAK_RULE_MULTIPLIER:${key}` };
        }
        if (rule.daysOfWeek !== undefined) {
          if (!Array.isArray(rule.daysOfWeek) || !rule.daysOfWeek.every((d) => Number.isInteger(d) && d >= 0 && d <= 6)) {
            return { ok: false, reason: `INVALID_PEAK_RULE_DAYS:${key}` };
          }
        }
      }
    }
  }
  return { ok: true, reason: '', count: keys.length };
}

function readJsonFileSafe(filePath) {
  if (!filePath || !fsSync.existsSync(filePath)) return null;
  try {
    return JSON.parse(fsSync.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

/**
 * Creates a PricingService that preserves the last-known-good catalog on refresh failure,
 * malformed responses, or empty rate tables, and atomically persists valid updates with NTFS DACL.
 */
export function createPricingService({
  catalogPath = '',
  cachePath = '',
  initialCatalog = null,
} = {}) {
  let lastGoodCatalog = null;
  let lastRefreshedUtc = '';
  let lastError = '';
  let stale = false;
  let initialized = false;

  function hydrateSync() {
    if (initialized) return;
    initialized = true;
    if (initialCatalog && validatePricingCatalog(initialCatalog).ok) {
      lastGoodCatalog = initialCatalog;
      return;
    }
    const fromCache = readJsonFileSafe(cachePath);
    if (fromCache && validatePricingCatalog(fromCache).ok) {
      lastGoodCatalog = fromCache;
      return;
    }
    const fromCatalog = readJsonFileSafe(catalogPath);
    if (fromCatalog && validatePricingCatalog(fromCatalog).ok) {
      lastGoodCatalog = fromCatalog;
    }
  }

  return {
    getCatalog() {
      hydrateSync();
      return {
        catalog: lastGoodCatalog || EMPTY_CATALOG,
        stale,
        hasCatalog: Boolean(lastGoodCatalog),
        lastRefreshedUtc,
        lastError,
      };
    },

    async refresh({ fetcher = null } = {}) {
      hydrateSync();
      try {
        const candidate = typeof fetcher === 'function'
          ? await fetcher()
          : readJsonFileSafe(catalogPath);
        const check = validatePricingCatalog(candidate);
        if (!check.ok) {
          stale = true;
          lastError = check.reason;
          return {
            ok: false,
            stale: true,
            preservedPrevious: Boolean(lastGoodCatalog),
            error: check.reason,
            catalog: lastGoodCatalog || EMPTY_CATALOG,
          };
        }
        const nextRefreshedUtc = new Date().toISOString();
        if (cachePath) {
          await writeFileAtomicAclSafe(cachePath, `${JSON.stringify(candidate, null, 2)}\n`, {
            mode: 0o600,
            hardenWindowsAcl: true,
          });
        }
        lastGoodCatalog = candidate;
        lastRefreshedUtc = nextRefreshedUtc;
        lastError = '';
        stale = false;
        return {
          ok: true,
          stale: false,
          preservedPrevious: false,
          error: '',
          lastRefreshedUtc,
          rateCount: check.count,
          catalog: lastGoodCatalog,
        };
      } catch (err) {
        const msg = String(err?.message || err || 'PRICING_REFRESH_FAILED').slice(0, 200);
        stale = true;
        lastError = msg;
        return {
          ok: false,
          stale: true,
          preservedPrevious: Boolean(lastGoodCatalog),
          error: msg,
          catalog: lastGoodCatalog || EMPTY_CATALOG,
        };
      }
    },
  };
}
