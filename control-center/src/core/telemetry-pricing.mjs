export function resolvePricingRate({ providerId, modelId, pricingCatalog, customPricing = {} }) {
  const pid = String(providerId || '').toLowerCase();
  const mid = String(modelId || 'default').trim() || 'default';
  const rates = pricingCatalog?.rates || {};

  const exactCustomKey = `${pid}:${mid}`;
  if (customPricing[exactCustomKey]) {
    return { ...customPricing[exactCustomKey], key: exactCustomKey, rateSource: 'custom_override' };
  }
  if (customPricing[mid]) {
    return { ...customPricing[mid], key: mid, rateSource: 'custom_override' };
  }

  if (rates[exactCustomKey]) {
    return { ...rates[exactCustomKey], billingMode: rates[exactCustomKey].billingModeDefault || 'subscription_included', key: exactCustomKey, rateSource: 'reference_catalog' };
  }

  // Longest prefix match inside provider namespace
  const sortedKeys = Object.keys(rates)
    .filter((k) => k.startsWith(`${pid}:`))
    .sort((a, b) => b.length - a.length);
  const lowMid = mid.toLowerCase();
  for (const k of sortedKeys) {
    const suffix = k.slice(pid.length + 1).toLowerCase();
    if (suffix !== 'default' && lowMid.startsWith(suffix)) {
      const r = rates[k];
      return {
        inputPer1M: Number(r.inputPer1M || 0),
        cachedInputPer1M: Number(r.cachedInputPer1M || 0),
        outputPer1M: Number(r.outputPer1M || 0),
        billingMode: r.billingModeDefault || 'subscription_included',
        key: k,
        rateSource: 'reference_catalog',
      };
    }
  }

  const fb = rates[`${pid}:default`];
  if (fb) {
    return {
      inputPer1M: Number(fb.inputPer1M || 0),
      cachedInputPer1M: Number(fb.cachedInputPer1M || 0),
      outputPer1M: Number(fb.outputPer1M || 0),
      billingMode: fb.billingModeDefault || 'subscription_included',
      key: `${pid}:default`,
      rateSource: 'provider_fallback',
    };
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
  // Honor explicit uncachedInputTokens when provided instead of re-subtracting cachedInputTokens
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
