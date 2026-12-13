// Pure presentation and telemetry arithmetic. "Delta" is compact minus raw:
// an increase is positive. Legacy "saved" counters report only reductions.
export function tokenCraftChange({ rawTokens, compactTokens, usdPer1MTokens: input } = {}) {
  const valid = [rawTokens, compactTokens].every(v => Number.isSafeInteger(v) && v >= 0);
  const deltaTokens = valid ? compactTokens - rawTokens : null;
  const magnitude = valid && rawTokens > 0 ? Math.round(Math.abs(deltaTokens) / rawTokens * 1000) / 10 : null;
  const deltaPercent = magnitude && deltaTokens < 0 ? -magnitude : magnitude;
  const usdPer1MTokens = Number.isFinite(input) && input >= 0 ? input : null;
  const amount = valid && usdPer1MTokens !== null ? deltaTokens * usdPer1MTokens / 1_000_000 : null;
  const estimatedUsdDelta = Number.isFinite(amount) ? amount || 0 : null;
  return { deltaTokens, deltaPercent, usdPer1MTokens, estimatedUsdDelta };
}

export function tokenCraftPercent(change, minus = '−') {
  const { deltaTokens, deltaPercent } = change;
  if (deltaPercent === null) return '—';
  if (deltaTokens === 0) return '0%';
  const sign = deltaTokens > 0 ? '+' : minus;
  return sign + (deltaPercent === 0 ? '<0.1' : Math.abs(deltaPercent)) + '%';
}
