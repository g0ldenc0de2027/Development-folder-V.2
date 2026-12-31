import { computeChiefScore } from '../adapters/models-sync.mjs';
import { ArbiterError } from '../ledger/db.mjs';

export const DATA_CLASSES = Object.freeze(['PUBLIC', 'INTERNAL', 'CONFIDENTIAL', 'NDA', 'SECRET_LOCAL_ONLY']);

const DOMAINS = new Set([
  'backend', 'frontend', 'fullstack', 'devops', 'data', 'security', 'testing', 'documentation', 'other'
]);

function normalizeDataClass(dataClass) {
  return DATA_CLASSES.includes(dataClass) ? dataClass : 'SECRET_LOCAL_ONLY';
}

function normalizeCount(value) {
  return Number.isFinite(value) ? Math.min(Number.MAX_SAFE_INTEGER, Math.max(0, Math.floor(value))) : 0;
}

export function buildAnonymizedRoutingVector({
  dataClass = 'INTERNAL',
  domain = 'backend',
  estimatedTokens = 0,
  fileCount = 0,
  requiresWrite = true,
  supportsImages = false
} = {}) {
  estimatedTokens = normalizeCount(estimatedTokens);
  fileCount = normalizeCount(fileCount);

  let complexityBucket = 'S';
  if (estimatedTokens > 32000 || fileCount > 20) {
    complexityBucket = 'L';
  } else if (estimatedTokens > 8000 || fileCount > 5) {
    complexityBucket = 'M';
  }

  return {
    dataClass: normalizeDataClass(dataClass),
    domain: DOMAINS.has(domain) ? domain : 'other',
    complexityBucket,
    estimatedTokens,
    fileCount,
    requiresWrite: requiresWrite === true,
    supportsImages: supportsImages === true
  };
}

function passesPrivacyFirewall(candidate, dataClass) {
  if (candidate.consumerOauthProxy === true) return false;
  if (dataClass === 'SECRET_LOCAL_ONLY') return candidate.channel === 'LOCAL';
  if (dataClass === 'CONFIDENTIAL' || dataClass === 'NDA') {
    return candidate.channel === 'LOCAL' || (candidate.channel === 'API' && candidate.zdrCompliant === true);
  }
  return true;
}

export function routeTaskAcrossFleet(candidates = [], task = {}) {
  const vector = buildAnonymizedRoutingVector(task);
  const rejected = [];

  function filter(entries, predicate, reason) {
    return entries.filter(candidate => {
      if (predicate(candidate)) return true;
      rejected.push({ providerId: candidate.providerId, modelId: candidate.modelId, reason });
      return false;
    });
  }

  // 1. Availability and capacity.
  const available = filter(candidates, candidate =>
    candidate.enabled === true && candidate.healthLight === 'GREEN'
      && (candidate.activeRuns ?? 0) < (candidate.maxConcurrent ?? 1), 'unavailable');

  // 2. Privacy and consumer OAuth restrictions.
  const privateEnough = filter(available, candidate =>
    passesPrivacyFirewall(candidate, vector.dataClass), 'privacy');

  // 3. Capabilities, context window, and vendor exclusions.
  const required = Array.isArray(task.requiredCapabilities) ? task.requiredCapabilities : [];
  const excluded = new Set(Array.isArray(task.excludeVendors) ? task.excludeVendors : []);
  const capable = filter(privateEnough, candidate => !excluded.has(candidate.vendor)
    && required.every(capability => (candidate.capabilities ?? []).includes(capability)), 'capabilities-or-vendor');
  const eligible = filter(capable, candidate => {
    const ctxWin = Number(candidate.contextWindow);
    if (vector.estimatedTokens > 0 && Number.isFinite(ctxWin) && ctxWin > 0 && ctxWin < vector.estimatedTokens) {
      return false;
    }
    return true;
  }, 'context-window');

  // 4. Give prepaid and local routes priority for PUBLIC and INTERNAL tasks.
  const preferPrepaid = vector.dataClass === 'PUBLIC' || vector.dataClass === 'INTERNAL';
  const prioritized = eligible.map(candidate => ({
    candidate,
    tierPriority: Number(preferPrepaid && (candidate.tier === 'local' || candidate.tier === 'subscription'))
  }));

  // 5. Score each eligible candidate including complexityBucket fit when effortLevel is declared.
  const computeComplexityFitBonus = (candidate, bucket) => {
    const effort = String(candidate.effortLevel || candidate.complexityFit || '').trim().toLowerCase();
    if (!effort) return 0;
    if (bucket === 'L') {
      if (effort === 'high' || effort === 'xhigh' || effort === 'max') return 4;
      if (effort === 'low' || effort === 'flash') return -2;
      return 0;
    }
    if (bucket === 'M') {
      if (effort === 'medium' || effort === 'high') return 2;
      return 0;
    }
    if (bucket === 'S') {
      if (effort === 'low' || effort === 'medium' || effort === 'default') return 3;
      if (effort === 'xhigh' || effort === 'max') return -2;
      return 0;
    }
    return 0;
  };
  const scored = prioritized.map(({ candidate, tierPriority }) => {
    const chiefScore = computeChiefScore(candidate);
    const complexityFitBonus = computeComplexityFitBonus(candidate, vector.complexityBucket);
    const effectiveScore = Number((chiefScore + complexityFitBonus).toFixed(2));
    return {
      candidate: { ...candidate, chiefScore, complexityFitBonus, effectiveScore },
      tierPriority
    };
  });

  // 6. Stable sort preserves fleet order for exact ties.
  const ranked = scored.sort((left, right) =>
    right.tierPriority - left.tierPriority
      || right.candidate.effectiveScore - left.candidate.effectiveScore
      || right.candidate.chiefScore - left.candidate.chiefScore
      || (right.candidate.localScore ?? 0) - (left.candidate.localScore ?? 0)
  ).map(({ candidate }) => candidate);

  if (ranked.length === 0 && task.allowEmptyResult !== true) {
    throw new ArbiterError('ERR_NO_ELIGIBLE_ROUTABLE_AGENT', 403, 'No eligible agent is available.', {
      rejected,
      dataClass: task.dataClass
    });
  }
  return { selected: ranked[0] ?? null, ranked, rejected, vector };
}

/**
 * Single-pass pre-computed multi-signal routing with explainable boolean decision traces (DF-TOK-15, AP-096).
 * Emits retryable 429 backpressure when the guard runtime is overloaded instead of failing open.
 */
export function evaluateMultiSignalRoutingDecision({
  signals = {},
  decisions = [],
  strategy = 'priority',
  trace = false,
  guardOverloaded = false,
} = {}) {
  if (guardOverloaded === true) {
    return { ok: false, statusCode: 429, retryable: true, reasonCode: 'GUARD_RUNTIME_OVERLOADED', selected: null, decisionTraces: [] };
  }
  const list = Array.isArray(decisions) ? decisions : [];
  if (list.length === 0) {
    return { ok: false, statusCode: 400, retryable: false, reasonCode: 'NO_DECISIONS_CONFIGURED', selected: null, decisionTraces: [] };
  }
  const norm = (arr) => new Set((Array.isArray(arr) ? arr : []).map((v) => String(v || '').trim().toLowerCase()).filter(Boolean));
  const buckets = {
    domain: norm(signals.domains),
    keyword: norm(signals.keywords),
    complexity: norm(signals.complexity),
    modality: norm(signals.modalities),
    safety: norm(signals.safety),
  };
  const matched = [];
  const decisionTraces = [];
  for (const dec of list) {
    const rules = Array.isArray(dec?.rules) ? dec.rules : [];
    const op = String(dec?.operator || 'AND').toUpperCase();
    const priority = Number.isFinite(Number(dec?.priority)) ? Number(dec.priority) : 0;
    let hits = 0;
    let all = rules.length > 0;
    const checks = [];
    for (const r of rules) {
      const t = String(r?.type || '').toLowerCase();
      const v = String(r?.value || '').trim().toLowerCase();
      const hit = Boolean(Object.prototype.hasOwnProperty.call(buckets, t) && v && buckets[t].has(v));
      if (hit) hits += 1;
      else all = false;
      if (trace) checks.push({ type: t, value: v, matched: hit });
    }
    const ok = op === 'OR' ? hits > 0 : all;
    const confidence = rules.length > 0 ? Number((hits / rules.length).toFixed(4)) : 0;
    if (ok) matched.push({ name: String(dec?.name || 'unnamed'), modelTier: String(dec?.modelTier || 'default'), priority, confidence, matchedRules: hits });
    if (trace) decisionTraces.push({ name: String(dec?.name || 'unnamed'), operator: op, priority, matched: ok, confidence, rules: checks });
  }
  matched.sort((a, b) => (strategy === 'confidence'
    ? (b.confidence - a.confidence || b.priority - a.priority)
    : (b.priority - a.priority || b.confidence - a.confidence)));
  return {
    ok: true,
    statusCode: 200,
    retryable: false,
    reasonCode: matched.length > 0 ? 'DECISION_MATCHED' : 'NO_MATCH_FALLBACK',
    selected: matched.at(0) || null,
    decisionTraces: trace ? decisionTraces : [],
  };
}
