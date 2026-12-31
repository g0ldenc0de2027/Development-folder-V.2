import fsSync from 'node:fs';
import { writeFileAtomicAclSafe } from './win-safe-io.mjs';

const EMPTY_CATALOG = Object.freeze({ schemaVersion: 1, currency: 'USD', rates: {} });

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
