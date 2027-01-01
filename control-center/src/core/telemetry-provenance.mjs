export const TELEMETRY_PROVENANCE_TIERS = Object.freeze([
  'official',
  'unofficial',
  'computed',
  'manual',
]);

const RELIABILITY_RANKS = Object.freeze({
  official: 1,
  computed: 2,
  unofficial: 3,
  manual: 4,
});

const BADGE_LABELS = Object.freeze({
  official: 'Official API',
  unofficial: 'Unofficial (fail-soft)',
  computed: 'Computed est.',
  manual: 'Manual input',
});

const CHANNEL_PRIORITY = Object.freeze([
  'subscription',
  'coding_plan',
  'free_tier',
  'oauth',
  'api_payg',
]);

const OFF_PEAK_WINDOWS_UTC = Object.freeze({
  deepseek: Object.freeze({ startMin: 16 * 60 + 30, endMin: 30, label: '16:30–00:30 UTC' }),
  glm: Object.freeze({ startMin: 18 * 60, endMin: 2 * 60, label: '18:00–02:00 UTC' }),
  zcode: Object.freeze({ startMin: 18 * 60, endMin: 2 * 60, label: '18:00–02:00 UTC' }),
});

/**
 * Classifies any cost/balance/quota metric into one of 4 provenance tiers (IMP-0101).
 */
export function classifyTelemetryProvenance({
  sourceKind = '',
  hasOfficialApi = false,
  isDerived = false,
  isManual = false,
} = {}) {
  const kind = String(sourceKind || '').trim().toLowerCase();
  let tier = 'computed';
  if (isManual === true || kind === 'manual' || kind === 'user_override') {
    tier = 'manual';
  } else if (hasOfficialApi === true || kind === 'official' || kind === 'official_api' || kind === 'provider_receipt') {
    tier = 'official';
  } else if (kind === 'unofficial' || kind === 'unofficial_plugin' || kind === 'scraped' || kind === 'private_endpoint') {
    tier = 'unofficial';
  } else if (isDerived === true || kind === 'computed' || kind === 'local_jsonl') {
    tier = 'computed';
  }
  return Object.freeze({
    tier,
    badgeLabel: BADGE_LABELS[tier],
    reliabilityRank: RELIABILITY_RANKS[tier],
    isFailSoft: tier === 'unofficial',
  });
}

/**
 * Isolates unofficial balance/quota endpoint failures and returns last-known value + timestamp (IMP-0101).
 */
export function evaluateFailSoftUnofficialQuota({
  pluginId,
  probeResult,
  lastKnown = null,
  nowUtc = '',
} = {}) {
  const pid = String(pluginId || 'unknown').trim();
  const hasGoodProbe = probeResult && typeof probeResult === 'object'
    && probeResult.ok === true
    && typeof probeResult.value === 'number'
    && Number.isFinite(probeResult.value);
  if (hasGoodProbe) {
    return {
      ok: true,
      degraded: false,
      stale: false,
      pluginId: pid,
      tier: 'unofficial',
      value: probeResult.value,
      atUtc: String(probeResult.atUtc || nowUtc || ''),
      errorCode: null,
    };
  }
  const hasLastKnown = lastKnown && typeof lastKnown === 'object'
    && typeof lastKnown.value === 'number'
    && Number.isFinite(lastKnown.value);
  return {
    ok: false,
    degraded: true,
    stale: true,
    pluginId: pid,
    tier: 'unofficial',
    value: hasLastKnown ? lastKnown.value : null,
    lastKnownAtUtc: hasLastKnown ? String(lastKnown.atUtc || '') : null,
    checkedAtUtc: String(nowUtc || ''),
    errorCode: String(probeResult?.errorCode || 'UNOFFICIAL_QUOTA_UNAVAILABLE'),
  };
}

function parseUtcMinutes(nowUtc) {
  if (typeof nowUtc !== 'string' || !nowUtc.trim()) return NaN;
  const ms = Date.parse(nowUtc.trim());
  if (!Number.isFinite(ms)) return NaN;
  const d = new Date(ms);
  return d.getUTCHours() * 60 + d.getUTCMinutes();
}

/**
 * Computes off-peak scheduling hint (handling overnight UTC wraparound) and prefers
 * subscriptions / coding plans before paid API (IMP-0101).
 */
export function computeOffPeakSchedulingHint({
  providerId,
  nowUtc = '',
  availableChannels = [],
} = {}) {
  const pid = String(providerId || '').trim().toLowerCase();
  const rule = OFF_PEAK_WINDOWS_UTC[pid] || null;
  const mins = parseUtcMinutes(nowUtc);
  let inOffPeak = false;
  if (rule && Number.isFinite(mins)) {
    inOffPeak = rule.startMin <= rule.endMin
      ? (mins >= rule.startMin && mins < rule.endMin)
      : (mins >= rule.startMin || mins < rule.endMin);
  }
  const normChannels = Array.isArray(availableChannels)
    ? availableChannels.map((c) => String(c || '').trim().toLowerCase()).filter(Boolean)
    : [];
  const preferredChannel = CHANNEL_PRIORITY.find((c) => normChannels.includes(c)) || normChannels[0] || null;
  return {
    providerId: pid,
    hasOffPeakWindow: Boolean(rule),
    offPeakWindowUtc: rule ? rule.label : null,
    inOffPeakNow: inOffPeak,
    preferredChannel,
    prefersSubscriptionOverApi: preferredChannel === 'subscription' || preferredChannel === 'coding_plan',
  };
}
