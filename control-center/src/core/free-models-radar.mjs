import path from 'node:path';
import { computeProviderHealth } from './adapters.mjs';
import { readJsonSafe, writeJsonAtomic } from './config-store.mjs';

export const DEFAULT_FREE_MODELS_TTL_MS = 30 * 60 * 1000;
const CACHE_FILENAME = 'free-models-cache.json';
const FREE_MODEL_RE = /(?:^|[\s(:_/-])free(?:$|[\s):_/-])|free\s*now|\b0\.00x\b|\b0x\b|бесплат/i;

export function classifyFreeModel(model, pricingRates = {}) {
  if (!model || typeof model !== 'object') return { isFree: false, reason: '' };
  if (model.isFree === true || model.free === true) {
    return { isFree: true, reason: 'Free promo' };
  }
  if (String(model.tier || '').trim().toLowerCase() === 'free') {
    return { isFree: true, reason: 'Free tier' };
  }
  const combined = `${model.id || ''} ${model.label || ''}`;
  if (FREE_MODEL_RE.test(combined)) {
    return {
      isFree: true,
      reason: /\b0\.00x\b|\b0x\b/i.test(combined) ? '0.00x / Free promo' : 'Free model',
    };
  }
  const priceRow = pricingRates && model.id ? pricingRates[model.id] : null;
  if (priceRow && typeof priceRow === 'object') {
    const inVal = priceRow.inputPer1M !== undefined ? Number(priceRow.inputPer1M) : Number(priceRow.input);
    const outVal = priceRow.outputPer1M !== undefined ? Number(priceRow.outputPer1M) : Number(priceRow.output);
    if (Number.isFinite(inVal) && Number.isFinite(outVal) && inVal === 0 && outVal === 0) {
      return { isFree: true, reason: 'Zero API price ($0)' };
    }
  }
  return { isFree: false, reason: '' };
}

export async function readCachedFreeModelsRadar(store) {
  const empty = {
    checkedAtUtc: null,
    ttlMs: DEFAULT_FREE_MODELS_TTL_MS,
    autoCheckDue: true,
    providersChecked: 0,
    totalModelsScanned: 0,
    freeCount: 0,
    providersWithFreeCount: 0,
    items: [],
    freeProvidersConnected: [],
    freeProvidersDisconnected: [],
    connectedFreeAiCount: 0,
    disconnectedFreeAiCount: 0,
    totalFreeAiCount: 0,
    diff: { added: [], removed: [] },
  };
  if (!store?.roots?.dataDir) return empty;

  const data = await readJsonSafe(path.join(store.roots.dataDir, CACHE_FILENAME), null);
  const checkedAtUtc = data?.checkedAtUtc ?? null;
  const ttlMs = Number(data?.ttlMs) > 0 ? Number(data.ttlMs) : DEFAULT_FREE_MODELS_TTL_MS;
  const parsedAt = checkedAtUtc ? Date.parse(checkedAtUtc) : NaN;
  const validTimestamp = !checkedAtUtc || (typeof checkedAtUtc === 'string' && Number.isFinite(parsedAt));
  if (!data || !Array.isArray(data.items) || !validTimestamp) return { ...empty, ttlMs };

  const autoCheckDue = !checkedAtUtc || (Date.now() - parsedAt) > ttlMs;
  const items = data.items;
  const freeProvidersConnected = Array.isArray(data.freeProvidersConnected) ? data.freeProvidersConnected : [];
  const freeProvidersDisconnected = Array.isArray(data.freeProvidersDisconnected) ? data.freeProvidersDisconnected : [];
  return {
    checkedAtUtc,
    ttlMs,
    autoCheckDue,
    providersChecked: Number(data.providersChecked) || 0,
    totalModelsScanned: Number(data.totalModelsScanned) || 0,
    freeCount: items.length,
    providersWithFreeCount: Number(data.providersWithFreeCount) || new Set(items.map((i) => i.providerId)).size,
    items,
    freeProvidersConnected,
    freeProvidersDisconnected,
    connectedFreeAiCount: freeProvidersConnected.length,
    disconnectedFreeAiCount: freeProvidersDisconnected.length,
    totalFreeAiCount: freeProvidersConnected.length + freeProvidersDisconnected.length,
    diff: data.diff && typeof data.diff === 'object' ? data.diff : { added: [], removed: [] },
  };
}

export function buildFreeModelsSnapshot({
  adapters = null,
  controlConfig = null,
  pricingCatalog = null,
  providersCatalog = null,
  providerCards = null,
  prevItems = [],
  checkedAtUtc = null,
  ttlMs = DEFAULT_FREE_MODELS_TTL_MS,
  autoCheckDue = false,
} = {}) {
  const rates = {
    ...(pricingCatalog?.rates || {}),
    ...(controlConfig?.customPricing || {}),
  };
  const cfgAgents = controlConfig?.agents || {};
  const freeOfferById = new Map();
  for (const spec of providersCatalog?.providers || []) {
    if (spec?.id && spec?.freeOffer) freeOfferById.set(spec.id, spec.freeOffer);
  }

  let list = [];
  if (Array.isArray(providerCards) && providerCards.length > 0) {
    list = providerCards;
  } else if (adapters?.all) {
    list = Object.values(adapters.all).map((adapter) => {
      const agCfg = cfgAgents[adapter.providerId] || {
        enabled: false,
        channel: adapter.defaultChannel || (adapter.executionMode === 'cli_headless' ? 'CLI' : 'IDE'),
        model: adapter.models?.[0]?.id || '',
      };
      const health = computeProviderHealth({ adapter, agentConfig: agCfg });
      return { ...adapter, config: agCfg, health };
    });
  }

  let totalModelsScanned = 0;
  const items = [];
  const freeProvidersConnected = [];
  const freeProvidersDisconnected = [];

  for (const p of list) {
    const models = Array.isArray(p?.models) ? p.models : [];
    const agCfg = p?.config || cfgAgents[p?.providerId] || {};
    const health = p?.health || {
      light: agCfg.enabled ? 'GREEN' : 'RED',
      code: agCfg.enabled ? 'READY' : 'DISABLED_BY_USER',
      label: agCfg.enabled ? 'Готов' : 'Выкл',
      reason: '',
    };
    const supportedChannels = Array.isArray(p?.supportedChannels) && p.supportedChannels.length > 0
      ? p.supportedChannels
      : ['IDE', 'API', 'CLI'];
    const activeChannel = ['IDE', 'API', 'CLI'].includes(agCfg.channel)
      ? agCfg.channel
      : (p?.defaultChannel || 'IDE');

    const liveFreeModels = [];
    for (const m of models) {
      totalModelsScanned += 1;
      const cls = classifyFreeModel(m, rates);
      if (!cls.isFree || !m?.id) continue;
      const item = {
        key: `${p.providerId}::${m.id}`,
        providerId: p.providerId,
        providerName: p.displayName || p.providerId,
        vendor: p.vendor || 'custom',
        category: p.category || 'hybrid',
        supportedChannels,
        activeChannel,
        providerEnabled: Boolean(agCfg.enabled),
        providerReady: health.light === 'GREEN',
        healthLabel: health.label || (health.light === 'GREEN' ? 'Готов' : 'Выкл'),
        modelId: m.id,
        modelLabel: m.label || m.id,
        contextWindow: m.contextWindow || null,
        reason: cls.reason,
        source: p.source || 'catalog',
        selectedNow: Boolean(agCfg.model === m.id),
      };
      items.push(item);
      liveFreeModels.push(item);
    }

    const freeOffer = p?.freeOffer || freeOfferById.get(p?.providerId) || null;
    if (liveFreeModels.length > 0 || freeOffer?.available) {
      const statusBucket = health.light === 'GREEN'
        ? 'connected_working'
        : (p?.installed && !agCfg.enabled ? 'installed_disabled' : 'not_connected');
      const entry = {
        providerId: p.providerId,
        providerName: p.displayName || p.providerId,
        vendor: p.vendor || 'custom',
        category: p.category || 'hybrid',
        activeChannel,
        supportedChannels,
        installed: Boolean(p?.installed),
        enabled: Boolean(agCfg.enabled),
        authReady: Boolean(p?.authReady),
        authStatus: p?.authStatus || '',
        providerReady: health.light === 'GREEN',
        healthCode: health.code || (health.light === 'GREEN' ? 'READY' : 'UNKNOWN'),
        healthLabel: health.label || (health.light === 'GREEN' ? 'Готов' : 'Не работает'),
        healthReason: health.reason || '',
        statusBucket,
        tierLabel: freeOffer?.tierLabel || (liveFreeModels.length > 0 ? 'Free models' : 'Free tier'),
        connectHint: freeOffer?.connectHint || '',
        freeModelsHint: Array.isArray(freeOffer?.freeModelsHint) ? freeOffer.freeModelsHint : [],
        liveFreeModels,
        selectedModel: agCfg.model || '',
      };
      if (statusBucket === 'connected_working') {
        freeProvidersConnected.push(entry);
      } else {
        freeProvidersDisconnected.push(entry);
      }
    }
  }

  items.sort((a, b) => {
    if (a.providerReady !== b.providerReady) return a.providerReady ? -1 : 1;
    if (a.selectedNow !== b.selectedNow) return a.selectedNow ? -1 : 1;
    const pn = String(a.providerName).localeCompare(String(b.providerName));
    if (pn !== 0) return pn;
    return String(a.modelLabel).localeCompare(String(b.modelLabel));
  });

  freeProvidersConnected.sort((a, b) => {
    if (a.liveFreeModels.length !== b.liveFreeModels.length) {
      return b.liveFreeModels.length - a.liveFreeModels.length;
    }
    return String(a.providerName).localeCompare(String(b.providerName));
  });

  const bucketRank = { installed_disabled: 0, not_connected: 1 };
  freeProvidersDisconnected.sort((a, b) => {
    const ra = bucketRank[a.statusBucket] ?? 2;
    const rb = bucketRank[b.statusBucket] ?? 2;
    if (ra !== rb) return ra - rb;
    return String(a.providerName).localeCompare(String(b.providerName));
  });

  const hasBaseline = Array.isArray(prevItems) && (prevItems.length > 0 || Boolean(checkedAtUtc));
  const prevMap = new Map((Array.isArray(prevItems) ? prevItems : []).map((x) => [x.key, x]));
  const curMap = new Map(items.map((x) => [x.key, x]));
  const added = hasBaseline ? items.filter((x) => !prevMap.has(x.key)).map((x) => x.key) : [];
  const removed = hasBaseline ? [...prevMap.keys()].filter((k) => !curMap.has(k)) : [];

  return {
    checkedAtUtc,
    ttlMs,
    autoCheckDue,
    providersChecked: list.length,
    totalModelsScanned,
    freeCount: items.length,
    providersWithFreeCount: new Set(items.map((i) => i.providerId)).size,
    items,
    freeProvidersConnected,
    freeProvidersDisconnected,
    connectedFreeAiCount: freeProvidersConnected.length,
    disconnectedFreeAiCount: freeProvidersDisconnected.length,
    totalFreeAiCount: freeProvidersConnected.length + freeProvidersDisconnected.length,
    diff: { added, removed },
  };
}

export async function scanAllFreeModels({
  adapters,
  controlConfig,
  pricingCatalog = null,
  providersCatalog = null,
  store,
  force = false,
  ttlMs = DEFAULT_FREE_MODELS_TTL_MS,
  nowIso = new Date().toISOString(),
} = {}) {
  const cached = await readCachedFreeModelsRadar(store);
  if (!force && !cached.autoCheckDue && cached.checkedAtUtc) {
    return cached;
  }
  const resolvedCatalog = providersCatalog || (store?.readProvidersCatalog ? await store.readProvidersCatalog() : null);
  const report = buildFreeModelsSnapshot({
    adapters,
    controlConfig,
    pricingCatalog,
    providersCatalog: resolvedCatalog,
    prevItems: cached.items || [],
    checkedAtUtc: nowIso,
    ttlMs,
    autoCheckDue: false,
  });
  if (store?.roots?.dataDir) {
    await writeJsonAtomic(path.join(store.roots.dataDir, CACHE_FILENAME), report);
  }
  return report;
}
