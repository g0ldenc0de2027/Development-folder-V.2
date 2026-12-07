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

  // 3. Capabilities and vendor exclusions.
  const required = Array.isArray(task.requiredCapabilities) ? task.requiredCapabilities : [];
  const excluded = new Set(Array.isArray(task.excludeVendors) ? task.excludeVendors : []);
  const eligible = filter(privateEnough, candidate => !excluded.has(candidate.vendor)
    && required.every(capability => (candidate.capabilities ?? []).includes(capability)), 'capabilities-or-vendor');

  // 4. Give prepaid and local routes priority for PUBLIC and INTERNAL tasks.
  const preferPrepaid = vector.dataClass === 'PUBLIC' || vector.dataClass === 'INTERNAL';
  const prioritized = eligible.map(candidate => ({
    candidate,
    tierPriority: Number(preferPrepaid && (candidate.tier === 'local' || candidate.tier === 'subscription'))
  }));

  // 5. Score each eligible candidate.
  const scored = prioritized.map(({ candidate, tierPriority }) => ({
    candidate: { ...candidate, chiefScore: computeChiefScore(candidate) },
    tierPriority
  }));

  // 6. Stable sort preserves fleet order for exact ties.
  const ranked = scored.sort((left, right) =>
    right.tierPriority - left.tierPriority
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
