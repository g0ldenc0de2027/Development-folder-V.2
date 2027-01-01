import { createHash, randomBytes } from 'node:crypto';
import { redactSecrets } from './redaction.mjs';

const VALID_CAPSULE_PHASES = Object.freeze(['CAPTURE', 'ANALYZE', 'SYNTHESIZE']);
const VALID_QUOTA_STATES = Object.freeze(['OK', 'LOW', 'EXHAUSTED', 'UNKNOWN']);
const VALID_RECEIPT_SOURCES = Object.freeze(['ide_ls', 'local_rollout', 'official', 'computed', 'manual', 'unknown']);
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const DEFAULT_MAX_STALE_MS = 15 * 60 * 1000;
const FUTURE_SKEW_LIMIT_MS = 60 * 1000;

function isPlainObject(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

function stableJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((v) => stableJson(v)).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableJson(value[k])}`).join(',')}}`;
}

function deepSanitizeAndFreeze(value, seen = new WeakSet(), depth = 0) {
  if (depth > 16) throw new Error('CONTINUITY_MAX_DEPTH_EXCEEDED');
  if (typeof value === 'string') return redactSecrets(value).slice(0, 2000);
  if (value === null || typeof value !== 'object') return value;
  if (seen.has(value)) throw new Error('CONTINUITY_CYCLIC_DATA');
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      return Object.freeze(value.slice(0, 128).map((item) => deepSanitizeAndFreeze(item, seen, depth + 1)));
    }
    const out = {};
    for (const k of Object.getOwnPropertyNames(value)) {
      if (FORBIDDEN_KEYS.has(k)) continue;
      out[k] = deepSanitizeAndFreeze(value[k], seen, depth + 1);
    }
    return Object.freeze(out);
  } finally {
    seen.delete(value);
  }
}

function computeCapsuleDigest({ taskId, phase, facts, sourceDigest, parentCapsuleId, metadata }) {
  return createHash('sha256')
    .update(stableJson({ taskId, phase, facts, sourceDigest, parentCapsuleId, metadata }))
    .digest('hex');
}

/**
 * Creates a deeply frozen, digest-pinned TaskCapsule separating CAPTURE from ANALYZE and SYNTHESIZE.
 * ANALYZE and SYNTHESIZE fail closed without `parentCapsuleId` or `sourceDigest` (prevents false-PASS).
 */
export function createTaskCapsule({
  taskId = '',
  phase = 'CAPTURE',
  facts = [],
  sourceDigest = '',
  parentCapsuleId = '',
  metadata = {},
} = {}) {
  const cleanTaskId = String(taskId || '').trim();
  if (!cleanTaskId) {
    throw new Error('CONTINUITY_TASK_ID_REQUIRED');
  }
  const cleanPhase = String(phase || 'CAPTURE').trim().toUpperCase();
  if (!VALID_CAPSULE_PHASES.includes(cleanPhase)) {
    throw new Error(`CONTINUITY_INVALID_PHASE:${cleanPhase}`);
  }
  const cleanSourceDigest = String(sourceDigest || '').trim();
  const cleanParentId = String(parentCapsuleId || '').trim();
  if ((cleanPhase === 'ANALYZE' || cleanPhase === 'SYNTHESIZE') && !cleanParentId && !cleanSourceDigest) {
    throw new Error('CONTINUITY_UNGROUNDED_PHASE');
  }

  const safeFacts = Array.isArray(facts)
    ? deepSanitizeAndFreeze(facts)
    : Object.freeze([]);
  const safeMeta = isPlainObject(metadata)
    ? deepSanitizeAndFreeze(metadata)
    : Object.freeze({});
  const capsuleDigest = computeCapsuleDigest({
    taskId: cleanTaskId,
    phase: cleanPhase,
    facts: safeFacts,
    sourceDigest: cleanSourceDigest,
    parentCapsuleId: cleanParentId,
    metadata: safeMeta,
  });

  return Object.freeze({
    schemaVersion: 1,
    capsuleId: `cap.${capsuleDigest.slice(0, 16)}`,
    taskId: cleanTaskId,
    phase: cleanPhase,
    facts: safeFacts,
    sourceDigest: cleanSourceDigest,
    parentCapsuleId: cleanParentId,
    metadata: safeMeta,
    capsuleDigest,
    createdAtUtc: new Date().toISOString(),
  });
}

/**
 * Verifies TaskCapsule schema, ownership, grounding, parent binding, and SHA-256 tamper integrity.
 */
export function validateTaskCapsule(capsule, { expectedTaskId = '', parentCapsule = null } = {}) {
  if (!capsule || typeof capsule !== 'object' || Array.isArray(capsule)) {
    return { ok: false, errorCode: 'CAPSULE_MISSING', capsuleId: '', phase: '' };
  }
  const taskId = String(capsule.taskId || '').trim();
  const phase = String(capsule.phase || '').trim().toUpperCase();
  const capsuleId = String(capsule.capsuleId || '').trim();
  if (capsule.schemaVersion !== 1 || !taskId || !VALID_CAPSULE_PHASES.includes(phase) || !isPlainObject(capsule.metadata)) {
    return { ok: false, errorCode: 'CAPSULE_INVALID_SCHEMA', capsuleId, phase };
  }
  if (expectedTaskId && taskId !== String(expectedTaskId).trim()) {
    return { ok: false, errorCode: 'CAPSULE_TASK_MISMATCH', capsuleId, phase };
  }
  const sourceDigest = String(capsule.sourceDigest || '').trim();
  const parentCapsuleId = String(capsule.parentCapsuleId || '').trim();
  if ((phase === 'ANALYZE' || phase === 'SYNTHESIZE') && !parentCapsuleId && !sourceDigest) {
    return { ok: false, errorCode: 'CONTINUITY_UNGROUNDED_PHASE', capsuleId, phase };
  }
  if (parentCapsule) {
    const parentCheck = validateTaskCapsule(parentCapsule, { expectedTaskId: taskId });
    if (!parentCheck.ok || (parentCapsuleId && parentCapsule.capsuleId !== parentCapsuleId)) {
      return { ok: false, errorCode: 'CAPSULE_PARENT_MISMATCH', capsuleId, phase };
    }
  }
  if (!Array.isArray(capsule.facts) || typeof capsule.capsuleDigest !== 'string' || !/^[a-f0-9]{64}$/.test(capsule.capsuleDigest)) {
    return { ok: false, errorCode: 'CAPSULE_INVALID_DIGEST', capsuleId, phase };
  }
  let expected;
  try {
    expected = computeCapsuleDigest({
      taskId,
      phase,
      facts: capsule.facts,
      sourceDigest,
      parentCapsuleId,
      metadata: capsule.metadata,
    });
  } catch {
    return { ok: false, errorCode: 'CAPSULE_INVALID_SCHEMA', capsuleId, phase };
  }
  if (expected !== capsule.capsuleDigest) {
    return { ok: false, errorCode: 'CAPSULE_DIGEST_MISMATCH', capsuleId, phase };
  }
  if (capsuleId !== `cap.${expected.slice(0, 16)}`) {
    return { ok: false, errorCode: 'CAPSULE_ID_MISMATCH', capsuleId, phase };
  }
  return { ok: true, errorCode: '', capsuleId, phase };
}

/**
 * Generates a unique AttemptIdentity. When provider, model, or account changes relative
 * to `previousAttempt`, explicitly emits a SUPERSEDED tombstone for the previous attempt.
 */
export function createAttemptIdentity({
  taskId = '',
  providerId = '',
  modelId = '',
  accountId = 'primary',
  previousAttempt = null,
  nowUtc = new Date().toISOString(),
} = {}) {
  const cleanProvider = String(providerId || '').trim().toLowerCase() || 'unknown';
  const cleanModel = String(modelId || '').trim() || 'default';
  const cleanAccount = String(accountId || '').trim() || 'primary';
  const cleanTask = String(taskId || '').trim();

  let prevSeq = 0;
  let switched = false;
  let supersedesAttemptId = '';
  let closedPrevious = null;

  if (previousAttempt && typeof previousAttempt === 'object') {
    const prevId = String(previousAttempt.attemptId || '').trim();
    const prevTask = String(previousAttempt.taskId || '').trim();
    if (!prevId || !/^att\.[a-f0-9]{16}$/.test(prevId)) {
      throw new Error('CONTINUITY_INVALID_PREVIOUS_ATTEMPT');
    }
    if (prevTask !== cleanTask) {
      throw new Error('CONTINUITY_CROSS_TASK_ATTEMPT');
    }
    if (!Number.isSafeInteger(previousAttempt.attemptSeq) || previousAttempt.attemptSeq < 1) {
      throw new Error('CONTINUITY_INVALID_ATTEMPT_SEQ');
    }
    prevSeq = previousAttempt.attemptSeq;

    const prevProv = String(previousAttempt.providerId || '').trim().toLowerCase();
    const prevModel = String(previousAttempt.modelId || '').trim();
    const prevAcc = String(previousAttempt.accountId || '').trim() || 'primary';
    if (prevProv !== cleanProvider || prevModel !== cleanModel || prevAcc !== cleanAccount) {
      switched = true;
      supersedesAttemptId = prevId;
      closedPrevious = Object.freeze({
        attemptId: supersedesAttemptId,
        providerId: prevProv,
        modelId: prevModel,
        accountId: prevAcc,
        status: 'SUPERSEDED',
        closedAtUtc: nowUtc,
        reason: 'MODEL_OR_ACCOUNT_SWITCH',
      });
    }
  }

  const attemptSeq = prevSeq + 1;
  if (!Number.isSafeInteger(attemptSeq)) {
    throw new Error('CONTINUITY_INVALID_ATTEMPT_SEQ');
  }
  const entropy = randomBytes(6).toString('hex');
  const attemptId = `att.${createHash('sha256').update(`${cleanTask}|${cleanProvider}|${cleanModel}|${cleanAccount}|${attemptSeq}|${nowUtc}|${entropy}`).digest('hex').slice(0, 16)}`;

  return Object.freeze({
    schemaVersion: 1,
    attemptId,
    attemptSeq,
    taskId: cleanTask,
    providerId: cleanProvider,
    modelId: cleanModel,
    accountId: cleanAccount,
    status: 'ACTIVE',
    createdAtUtc: nowUtc,
    switched,
    supersedesAttemptId,
    closedPrevious,
  });
}

function classifySource(usageProvider) {
  const raw = String(usageProvider?.quota?.source || usageProvider?.source || '').trim().toLowerCase();
  if (raw === 'ide_ls' || raw === 'antigravity_ls') return 'ide_ls';
  if (raw === 'local_rollout' || raw === 'codex_rollout') return 'local_rollout';
  if (raw === 'official' || raw === 'computed' || raw === 'manual') return raw;
  return 'unknown';
}

function normalizeUsedPercent(raw) {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0 || raw > 100) return null;
  return raw;
}

/**
 * Normalizes live provider telemetry into a governed ProviderUsageReceipt.
 */
export function buildProviderUsageReceipt({
  providerId = '',
  accountId = 'primary',
  usageProvider = null,
  nowMs = Date.now(),
} = {}) {
  const cleanProvider = String(providerId || '').trim().toLowerCase() || 'unknown';
  const cleanAccount = String(accountId || '').trim() || 'primary';
  const q = usageProvider?.quota || null;
  const agLow = normalizeUsedPercent(q?.lowestQuotaPercent);
  const primaryUsed = normalizeUsedPercent(q?.primary?.usedPercent);
  const secondaryUsed = normalizeUsedPercent(q?.secondary?.usedPercent);

  let remainingPercent = null;
  let windowKind = 'unknown';
  if (agLow !== null) {
    remainingPercent = Math.max(0, Math.min(100, Math.round(agLow * 10) / 10));
    windowKind = 'hourly';
  } else if (primaryUsed !== null || secondaryUsed !== null) {
    const pRem = primaryUsed !== null ? 100 - primaryUsed : 100;
    const sRem = secondaryUsed !== null ? 100 - secondaryUsed : 100;
    if (secondaryUsed !== null && sRem <= pRem) {
      remainingPercent = Math.max(0, Math.min(100, Math.round(sRem * 10) / 10));
      windowKind = 'weekly';
    } else {
      remainingPercent = Math.max(0, Math.min(100, Math.round(pRem * 10) / 10));
      windowKind = '5h';
    }
  }

  let quotaState = 'UNKNOWN';
  if (remainingPercent !== null) {
    if (remainingPercent <= 5) quotaState = 'EXHAUSTED';
    else if (remainingPercent <= 20) quotaState = 'LOW';
    else quotaState = 'OK';
  }

  const rawCaptured = q?.capturedAtUtc || usageProvider?.capturedAtUtc || usageProvider?.updatedAtUtc || '';
  const capturedMs = rawCaptured ? Date.parse(String(rawCaptured)) : NaN;
  const hasValidTs = Number.isFinite(capturedMs);
  const capturedAtUtc = hasValidTs ? new Date(capturedMs).toISOString() : '';

  let freshnessState = 'UNKNOWN';
  if (hasValidTs) {
    const ageMs = nowMs - capturedMs;
    freshnessState = ageMs >= -FUTURE_SKEW_LIMIT_MS && ageMs <= DEFAULT_MAX_STALE_MS ? 'FRESH' : 'STALE';
  }

  const source = remainingPercent === null ? 'unknown' : classifySource(usageProvider);

  return Object.freeze({
    schemaVersion: 1,
    providerId: cleanProvider,
    accountId: cleanAccount,
    quotaState,
    windowKind,
    remainingPercent,
    source,
    capturedAtUtc,
    freshnessState,
  });
}

/**
 * Fail-closed dispatch gate for ProviderUsageReceipt.
 * Blocks dispatch on missing, invalid state/source, provider/account mismatch, EXHAUSTED, UNKNOWN, or STALE.
 */
export function evaluateProviderUsageReceiptGate({
  receipt = null,
  expectedProviderId = '',
  expectedAccountId = '',
  nowMs = Date.now(),
  maxStaleMs = DEFAULT_MAX_STALE_MS,
  allowUnknown = false,
} = {}) {
  if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt)) {
    return {
      allowed: false,
      code: 'USAGE_RECEIPT_MISSING',
      reason: 'ProviderUsageReceipt отсутствует — dispatch заблокирован (fail-closed).',
    };
  }
  const receiptProv = String(receipt.providerId || '').trim().toLowerCase();
  const receiptAcc = String(receipt.accountId || 'primary').trim() || 'primary';
  if (expectedProviderId && receiptProv !== String(expectedProviderId).trim().toLowerCase()) {
    return {
      allowed: false,
      code: 'USAGE_RECEIPT_PROVIDER_MISMATCH',
      reason: `Receipt принадлежит провайдеру "${receiptProv}", ожидался "${expectedProviderId}".`,
    };
  }
  if (expectedAccountId && receiptAcc !== String(expectedAccountId).trim()) {
    return {
      allowed: false,
      code: 'USAGE_RECEIPT_ACCOUNT_MISMATCH',
      reason: `Receipt принадлежит аккаунту "${receiptAcc}", ожидался "${expectedAccountId}".`,
    };
  }

  const state = String(receipt.quotaState || 'UNKNOWN').toUpperCase();
  const source = String(receipt.source || 'unknown').toLowerCase();
  if (!VALID_QUOTA_STATES.includes(state)) {
    return {
      allowed: false,
      code: 'USAGE_RECEIPT_INVALID_STATE',
      reason: `Недопустимый quotaState "${state}".`,
    };
  }
  if (!VALID_RECEIPT_SOURCES.includes(source)) {
    return {
      allowed: false,
      code: 'USAGE_RECEIPT_INVALID_SOURCE',
      reason: `Недопустимый source "${source}".`,
    };
  }
  if (state !== 'UNKNOWN') {
    if (
      typeof receipt.remainingPercent !== 'number'
      || !Number.isFinite(receipt.remainingPercent)
      || receipt.remainingPercent < 0
      || receipt.remainingPercent > 100
    ) {
      return {
        allowed: false,
        code: 'USAGE_RECEIPT_INVALID_REMAINING',
        reason: `Некорректный remainingPercent (${String(receipt.remainingPercent)}) для состояния ${state}.`,
      };
    }
    if (state === 'EXHAUSTED' || receipt.remainingPercent <= 5) {
      return {
        allowed: false,
        code: 'USAGE_RECEIPT_EXHAUSTED',
        reason: `Квота провайдера ${receiptProv || ''} исчерпана.`,
      };
    }
  }
  if (!allowUnknown && (state === 'UNKNOWN' || source === 'unknown')) {
    return {
      allowed: false,
      code: 'USAGE_RECEIPT_UNKNOWN',
      reason: `Квота провайдера ${receiptProv || ''} имеет статус UNKNOWN — dispatch заблокирован (fail-closed).`,
    };
  }

  const limitMs = Number.isFinite(Number(maxStaleMs)) && Number(maxStaleMs) > 0
    ? Number(maxStaleMs)
    : DEFAULT_MAX_STALE_MS;
  const capturedMs = receipt.capturedAtUtc ? Date.parse(String(receipt.capturedAtUtc)) : NaN;
  const ageMs = Number.isFinite(capturedMs) ? nowMs - capturedMs : NaN;

  const mustCheckFreshness = state !== 'UNKNOWN' || !allowUnknown;
  if (mustCheckFreshness && (!Number.isFinite(ageMs) || ageMs > limitMs || ageMs < -FUTURE_SKEW_LIMIT_MS)) {
    return {
      allowed: false,
      code: 'USAGE_RECEIPT_STALE',
      ageMs: Number.isFinite(ageMs) ? ageMs : null,
      maxStaleMs: limitMs,
      reason: `ProviderUsageReceipt устарел или без валидной метки времени (ageMs=${Number.isFinite(ageMs) ? ageMs : 'NaN'}).`,
    };
  }

  return {
    allowed: true,
    code: 'RECEIPT_VERIFIED',
    quotaState: state,
    source,
    ageMs: Number.isFinite(ageMs) ? ageMs : null,
  };
}
