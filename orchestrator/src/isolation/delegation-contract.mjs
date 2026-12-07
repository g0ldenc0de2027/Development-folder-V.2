import { createHmac, timingSafeEqual } from 'node:crypto';

export const FOUR_WAY_STATES = Object.freeze([
  'TASK_ACCEPTED', 'MERGED_RELEASED', 'DELIVERED', 'CUSTOMER_ACCEPTED'
]);

const irreversibleActions = new Set(['push_main', 'release', 'client_egress']);

function canonicalJson(value) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean'
      || Number.isFinite(value)) {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return '[' + Array.from(value, canonicalJson).join(',') + ']';
  }
  if (typeof value === 'object'
      && [Object.prototype, null].includes(Object.getPrototypeOf(value))) {
    const entries = Object.keys(value).sort().map((key) =>
      JSON.stringify(key) + ':' + canonicalJson(value[key]));
    return '{' + entries.join(',') + '}';
  }
  throw new Error('INVALID_DELEGATION_PAYLOAD');
}

function nonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

// taskId binds the grant to a task. expiresAt is epoch milliseconds or an ISO UTC timestamp.
function validateContract(contract) {
  if (!contract || !nonEmptyString(contract.taskId)) {
    throw new Error('UNBOUND_DELEGATION_CONTRACT');
  }
  const { maxCostUsd, wallClockSec, maxRevisions, writeSet, killSwitchArmed, rollbackConfigured } = contract;
  if (!Number.isFinite(maxCostUsd) || maxCostUsd <= 0
      || !Number.isFinite(wallClockSec) || wallClockSec <= 0
      || !Number.isSafeInteger(maxRevisions) || maxRevisions < 1
      || !Array.isArray(writeSet) || writeSet.length === 0 || !writeSet.every(nonEmptyString)
      || typeof killSwitchArmed !== 'boolean' || typeof rollbackConfigured !== 'boolean') {
    throw new Error('INVALID_DELEGATION_BOUNDS');
  }

  const { expiresAt } = contract;
  const isoUtc = typeof expiresAt === 'string'
    && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(expiresAt);
  const expiry = isoUtc ? Date.parse(expiresAt) : expiresAt;
  if (!Number.isSafeInteger(expiry) || expiry <= Date.now()) {
    throw new Error('EXPIRED_OR_INVALID_DELEGATION_CONTRACT');
  }
}

function sign(payload, hmacKey) {
  const key = typeof hmacKey === 'string' ? Buffer.from(hmacKey, 'utf8') : hmacKey;
  if (!(key instanceof Uint8Array) || key.byteLength === 0) {
    throw new Error('INVALID_DELEGATION_HMAC_KEY');
  }
  return createHmac('sha256', key).update(payload, 'utf8').digest();
}

export function createSignedDelegationContract(spec, hmacKey) {
  const payload = canonicalJson(spec);
  const contract = JSON.parse(payload);
  validateContract(contract);
  return { contract, signatureHex: sign(payload, hmacKey).toString('hex') };
}

function verifiedContract(signedObj, hmacKey) {
  try {
    const { contract, signatureHex } = signedObj;
    if (typeof signatureHex !== 'string' || signatureHex.length !== 64
        || !/^[a-f0-9]+$/i.test(signatureHex)) {
      return null;
    }
    const payload = canonicalJson(contract);
    const snapshot = JSON.parse(payload);
    validateContract(snapshot);
    return timingSafeEqual(sign(payload, hmacKey), Buffer.from(signatureHex, 'hex')) ? snapshot : null;
  } catch {
    return null;
  }
}

export function verifyDelegationContract(signedObj, hmacKey) {
  return verifiedContract(signedObj, hmacKey) !== null;
}

export function evaluateOvernightAutonomy({
  tier,
  expectedTaskId = '',
  spentCostUsd = 0,
  elapsedSec = 0,
  revisionCount = 0,
  signedContract,
  hmacKey,
  killSwitchActive = false,
}) {
  if (tier !== 'C1') {
    return { allowed: false, reason: 'OVERNIGHT_A3_REQUIRES_C1_TIER' };
  }
  if (killSwitchActive !== true) {
    return { allowed: false, reason: 'OVERNIGHT_A3_KILL_SWITCH_REQUIRED' };
  }
  if (!nonEmptyString(expectedTaskId)) {
    return { allowed: false, reason: 'OVERNIGHT_A3_TASK_ID_REQUIRED' };
  }
  const contract = verifiedContract(signedContract, hmacKey);
  if (!contract || contract.taskId !== expectedTaskId || contract.tier !== 'C1') {
    return { allowed: false, reason: 'INVALID_DELEGATION_CONTRACT' };
  }
  if (contract.killSwitchArmed !== true || contract.rollbackConfigured !== true) {
    return { allowed: false, reason: 'OVERNIGHT_A3_CONTRACT_SAFEGUARDS_REQUIRED' };
  }
  if (!Number.isFinite(spentCostUsd) || spentCostUsd < 0 || spentCostUsd > contract.maxCostUsd
      || !Number.isFinite(elapsedSec) || elapsedSec < 0 || elapsedSec > contract.wallClockSec
      || !Number.isSafeInteger(revisionCount) || revisionCount < 0 || revisionCount > contract.maxRevisions) {
    return { allowed: false, reason: 'OVERNIGHT_A3_NUMERIC_BOUNDS_EXCEEDED' };
  }
  return { allowed: true, reason: null };
}

export function buildMorningExceptionDigest({ runs = [], exceptions = [], budgetSpentUsd = 0 } = {}) {
  const unresolvedBlockers = exceptions.filter((exception) =>
    exception != null && exception.resolved !== true
    && (exception.blocking === true || exception.severity === 'blocker'));
  return {
    summary: { runCount: runs.length, exceptionCount: exceptions.length, blockerCount: unresolvedBlockers.length },
    budgetSpentUsd,
    unresolvedBlockers
  };
}

export function evaluateFourWayGate({
  state,
  ownerSigned = false,
  signerId = '',
  artifactSha256 = '',
  autoTimerExpired = false,
  irreversibleAction = null,
}) {
  const canonicalState = typeof state === 'string' ? state.trim().toUpperCase() : '';
  if (!FOUR_WAY_STATES.includes(canonicalState)) {
    return { allowed: false, reason: 'UNKNOWN_FOUR_WAY_STATE' };
  }
  if (irreversibleAction != null && !irreversibleActions.has(irreversibleAction)) {
    return { allowed: false, reason: 'UNKNOWN_IRREVERSIBLE_ACTION' };
  }
  const hasAttestedSigner = ownerSigned === true
    && nonEmptyString(signerId)
    && typeof artifactSha256 === 'string' && /^[0-9a-f]{64}$/i.test(artifactSha256);

  if (irreversibleActions.has(irreversibleAction) && !hasAttestedSigner) {
    return { allowed: false, reason: 'OWNER_SIGNATURE_REQUIRED' };
  }
  if (canonicalState === 'CUSTOMER_ACCEPTED' && !hasAttestedSigner) {
    return {
      allowed: false,
      reason: autoTimerExpired === true ? 'TIMER_AUTO_ACCEPTANCE_FORBIDDEN' : 'OWNER_SIGNATURE_REQUIRED'
    };
  }
  return { allowed: true, reason: null };
}
