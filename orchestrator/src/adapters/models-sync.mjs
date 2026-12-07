import { ArbiterError } from '../ledger/db.mjs';

export const DEFAULT_MODELS_DEV_URL = 'https://models.dev/api.json';

const RATE_FIELDS = ['inputPer1M', 'cachedInputPer1M', 'outputPer1M'];

function clampScore(score) {
  return typeof score === 'number' && !Number.isNaN(score)
    ? Math.min(100, Math.max(0, score))
    : 0;
}

export function computeChiefScore({ localScore = 0, arenaScore = 0 }) {
  return Math.round((0.60 * clampScore(localScore) + 0.40 * clampScore(arenaScore)) * 100) / 100;
}

export function validatePricingDiffWithCostMapGuard({
  trustedBaseSha,
  suppliedBaseSha,
  baselinePricing = {},
  nextPricing = {},
  maxFactorJump = 5,
  approvedAnomalyKeys = new Set()
}) {
  if (!trustedBaseSha || trustedBaseSha !== suppliedBaseSha) {
    throw new ArbiterError('ERR_COST_MAP_UNTRUSTED_BASE', 403, 'Pricing updates require the trusted base SHA.');
  }

  const approvedSet = approvedAnomalyKeys instanceof Set
    ? approvedAnomalyKeys
    : new Set(Array.isArray(approvedAnomalyKeys) ? approvedAnomalyKeys : []);

  const entries = Object.entries(nextPricing);
  for (const [key, rate] of entries) {
    const baseline = Object.hasOwn(baselinePricing, key) ? baselinePricing[key] : undefined;
    for (const field of RATE_FIELDS) {
      const value = rate?.[field];
      if (value === undefined) continue;
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
        throw new ArbiterError('ERR_COST_MAP_INVALID_RATE', 400, 'Rates must be finite and nonnegative.', { key, field });
      }

      const previous = baseline?.[field];
      if (!Number.isFinite(previous) || previous <= 0 || approvedSet.has(key)) continue;
      const factor = value / previous;
      if (factor > maxFactorJump || factor < 1 / maxFactorJump) {
        throw new ArbiterError('ERR_COST_MAP_ANOMALY_BLOCKED', 403, 'Rate change exceeds the allowed factor.', { key, field });
      }
    }
  }
  return { approved: true, keysCount: entries.length };
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function catalogValue(value) {
  if (value === undefined || value === null) return null;
  if (!Number.isFinite(value) || value < 0) throw new TypeError('Invalid catalog value.');
  return value;
}

export async function syncModelsDevCatalog({
  url = DEFAULT_MODELS_DEV_URL,
  fetchFn = null,
  timeoutMs = 5000
} = {}) {
  const parsedUrl = new URL(url);
  if (parsedUrl.protocol !== 'https:') {
    throw new ArbiterError('ERR_MODELS_SYNC_INSECURE_URL', 403, 'models.dev sync requires HTTPS.');
  }
  try {
    const response = await (fetchFn ?? globalThis.fetch)(url, {
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs)
    });
    if (!response.ok) throw new Error('Catalog request failed.');

    const catalog = await response.json();
    if (!isRecord(catalog)) throw new TypeError('Invalid provider catalog.');

    const models = [];
    for (const [providerId, provider] of Object.entries(catalog)) {
      if (!isRecord(provider?.models)) throw new TypeError('Invalid provider model map.');
      for (const [modelId, model] of Object.entries(provider.models)) {
        if (!isRecord(model)) throw new TypeError('Invalid model record.');
        models.push({
          providerId,
          modelId,
          contextWindow: catalogValue(model.limit?.context),
          inputPer1M: catalogValue(model.cost?.input),
          outputPer1M: catalogValue(model.cost?.output)
        });
      }
    }
    if (models.length === 0) throw new TypeError('Catalog contains no models.');
    return models;
  } catch (err) {
    if (err instanceof ArbiterError) throw err;
    throw new ArbiterError('ERR_MODELS_SYNC_FAILED', 502, 'Unable to fetch and normalize the model catalog.');
  }
}
