import { policyValueDigest } from './policy-kernel.mjs';

export const EXECUTION_INTENT_STATES = Object.freeze([
  'pending',
  'reconciling',
  'admitted',
  'needs_attention',
]);

const ALLOWED_START_EXECUTION_FIELDS = Object.freeze([
  'idempotencyKey',
  'taskId',
  'sessionName',
  'imageDigest',
  'candidateDigest',
  'approvalId',
  'windowStartUtc',
  'windowEndUtc',
  'blackouts',
  'findingIds',
  'workspaceSubpath',
]);
const ALLOWED_START_FIELD_SET = new Set(ALLOWED_START_EXECUTION_FIELDS);
const FORBIDDEN_WORKSPACE_OVERRIDE_KEYS = new Set(['workspacePath', 'workspace_path']);
const ALLOWED_TRANSITIONS = Object.freeze({
  pending: Object.freeze(['reconciling']),
  reconciling: Object.freeze(['admitted', 'needs_attention']),
  admitted: Object.freeze([]),
  needs_attention: Object.freeze([]),
});

const FINDING_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const SESSION_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/;
const SHA256_DIGEST_RE = /^sha256:[0-9a-f]{64}$/;
const ISO_UTC_WITH_TZ_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$/;

function parseStrictIsoWithTz(raw) {
  if (typeof raw !== 'string') return NaN;
  const trimmed = raw.trim();
  const m = ISO_UTC_WITH_TZ_RE.exec(trimmed);
  if (!m) return NaN;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const hour = Number(m[4]);
  const minute = Number(m[5]);
  const second = Number(m[6]);
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) {
    return NaN;
  }
  const probeUtc = Date.UTC(year, month - 1, day);
  const probe = new Date(probeUtc);
  if (probe.getUTCFullYear() !== year || probe.getUTCMonth() !== month - 1 || probe.getUTCDate() !== day) {
    return NaN;
  }
  if (m[7] !== 'Z') {
    const [oh, om] = m[7].slice(1).split(':').map(Number);
    if (oh > 23 || om > 59) return NaN;
  }
  const ms = Date.parse(trimmed);
  return Number.isFinite(ms) ? ms : NaN;
}

function isSafeRelativeSubpath(raw) {
  if (typeof raw !== 'string') return false;
  const s = raw.trim();
  if (!s) return true;
  if (s.includes('\0') || s.startsWith('/') || s.startsWith('\\') || /^[A-Za-z]:/.test(s)) return false;
  const parts = s.split(/[\\/]+/);
  return parts.every((seg) => seg && seg !== '.' && seg !== '..');
}

export function sanitizeFindingId(rawId) {
  if (typeof rawId !== 'string') {
    return { ok: false, code: 'FINDING_ID_TRAVERSAL_BLOCKED', value: '' };
  }
  const s = rawId.trim();
  if (!s || s.includes('..') || s.includes('/') || s.includes('\\') || s.includes('\0') || !FINDING_ID_RE.test(s)) {
    return { ok: false, code: 'FINDING_ID_TRAVERSAL_BLOCKED', value: '' };
  }
  return { ok: true, code: 'OK', value: s };
}

export function sanitizeSessionName(rawName) {
  if (typeof rawName !== 'string') {
    return { ok: false, code: 'INVALID_SESSION_NAME', value: '' };
  }
  const s = rawName.trim();
  if (!s || s.includes('..') || s.includes('/') || s.includes('\\') || s.includes('\0') || !SESSION_NAME_RE.test(s)) {
    return { ok: false, code: 'INVALID_SESSION_NAME', value: '' };
  }
  return { ok: true, code: 'OK', value: s };
}

export function validateStartExecutionRequest(raw, { allowedWorkspaceRoot = '' } = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, code: 'INVALID_START_EXECUTION_REQUEST', reason: 'Request must be a plain object.' };
  }
  for (const key of Object.getOwnPropertyNames(raw)) {
    if (FORBIDDEN_WORKSPACE_OVERRIDE_KEYS.has(key)) {
      return { ok: false, code: 'ARBITRARY_WORKSPACE_OVERRIDE_FORBIDDEN', field: key };
    }
    if (!ALLOWED_START_FIELD_SET.has(key)) {
      return { ok: false, code: 'UNKNOWN_START_EXECUTION_FIELD', field: key };
    }
  }
  const idempotencyKey = typeof raw.idempotencyKey === 'string' ? raw.idempotencyKey.trim() : '';
  const taskId = typeof raw.taskId === 'string' ? raw.taskId.trim() : '';
  const approvalId = typeof raw.approvalId === 'string' ? raw.approvalId.trim() : '';
  if (!idempotencyKey || idempotencyKey.length > 128) {
    return { ok: false, code: 'INVALID_IDEMPOTENCY_KEY' };
  }
  if (!taskId || taskId.length > 128) {
    return { ok: false, code: 'INVALID_TASK_ID' };
  }
  if (!approvalId || approvalId.length > 128) {
    return { ok: false, code: 'INVALID_APPROVAL_ID' };
  }
  const sessionCheck = sanitizeSessionName(raw.sessionName);
  if (!sessionCheck.ok) {
    return { ok: false, code: sessionCheck.code };
  }
  if (typeof raw.imageDigest !== 'string' || !SHA256_DIGEST_RE.test(raw.imageDigest.trim())) {
    return { ok: false, code: 'IMAGE_DIGEST_NOT_PINNED' };
  }
  if (typeof raw.candidateDigest !== 'string' || !SHA256_DIGEST_RE.test(raw.candidateDigest.trim())) {
    return { ok: false, code: 'CANDIDATE_DIGEST_NOT_PINNED' };
  }
  const startMs = parseStrictIsoWithTz(raw.windowStartUtc);
  const endMs = parseStrictIsoWithTz(raw.windowEndUtc);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || startMs >= endMs) {
    return { ok: false, code: 'INVALID_EXECUTION_WINDOW' };
  }
  const rawBlackouts = raw.blackouts === undefined ? [] : raw.blackouts;
  if (!Array.isArray(rawBlackouts)) {
    return { ok: false, code: 'INVALID_BLACKOUT_LIST' };
  }
  const blackouts = [];
  for (const b of rawBlackouts) {
    if (!b || typeof b !== 'object' || Array.isArray(b)) {
      return { ok: false, code: 'INVALID_BLACKOUT_INTERVAL' };
    }
    const bs = parseStrictIsoWithTz(b.startUtc);
    const be = parseStrictIsoWithTz(b.endUtc);
    if (!Number.isFinite(bs) || !Number.isFinite(be) || bs >= be) {
      return { ok: false, code: 'INVALID_BLACKOUT_INTERVAL' };
    }
    blackouts.push({ startUtc: b.startUtc.trim(), endUtc: b.endUtc.trim() });
  }
  const rawFindings = raw.findingIds === undefined ? [] : raw.findingIds;
  if (!Array.isArray(rawFindings)) {
    return { ok: false, code: 'INVALID_FINDING_IDS' };
  }
  const findingIds = [];
  for (const fid of rawFindings) {
    const chk = sanitizeFindingId(fid);
    if (!chk.ok) return { ok: false, code: chk.code, findingId: String(fid ?? '') };
    findingIds.push(chk.value);
  }
  const workspaceSubpath = raw.workspaceSubpath === undefined ? '' : String(raw.workspaceSubpath).trim();
  if (!isSafeRelativeSubpath(workspaceSubpath)) {
    return { ok: false, code: 'ARBITRARY_WORKSPACE_OVERRIDE_FORBIDDEN', field: 'workspaceSubpath' };
  }
  const normalized = {
    idempotencyKey,
    taskId,
    sessionName: sessionCheck.value,
    imageDigest: raw.imageDigest.trim(),
    candidateDigest: raw.candidateDigest.trim(),
    approvalId,
    windowStartUtc: raw.windowStartUtc.trim(),
    windowEndUtc: raw.windowEndUtc.trim(),
    blackouts,
    findingIds,
    workspaceSubpath,
    ...(allowedWorkspaceRoot ? { allowedWorkspaceRoot: String(allowedWorkspaceRoot) } : {}),
  };
  return {
    ok: true,
    code: 'OK',
    normalized,
    requestDigest: policyValueDigest(normalized),
  };
}

export function evaluateIdempotentIntent(existingRecord, incomingDigest) {
  if (!existingRecord) {
    return { outcome: 'NEW', code: 'NEW' };
  }
  if (typeof incomingDigest === 'string' && incomingDigest && existingRecord.requestDigest === incomingDigest) {
    return { outcome: 'EXACT_REPLAY', code: 'EXACT_REPLAY', intent: existingRecord };
  }
  return { outcome: 'REQUEST_CONFLICT', code: 'REQUEST_CONFLICT' };
}

export function resampleExecutionAdmission({
  nowUtc,
  approval,
  expectedCandidateDigest,
  windowStartUtc,
  windowEndUtc,
  blackouts = [],
} = {}) {
  const nowMs = parseStrictIsoWithTz(nowUtc);
  const startMs = parseStrictIsoWithTz(windowStartUtc);
  const endMs = parseStrictIsoWithTz(windowEndUtc);
  if (!Number.isFinite(nowMs)) return { ok: false, code: 'INVALID_NOW_UTC' };
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || startMs >= endMs) {
    return { ok: false, code: 'INVALID_EXECUTION_WINDOW' };
  }
  // Half-open [windowStart, windowEnd)
  if (nowMs < startMs || nowMs >= endMs) {
    return { ok: false, code: 'OUTSIDE_EXECUTION_WINDOW' };
  }
  if (!Array.isArray(blackouts)) {
    return { ok: false, code: 'INVALID_BLACKOUT_LIST' };
  }
  for (const b of blackouts) {
    const bs = parseStrictIsoWithTz(b?.startUtc);
    const be = parseStrictIsoWithTz(b?.endUtc);
    if (!Number.isFinite(bs) || !Number.isFinite(be) || bs >= be) {
      return { ok: false, code: 'INVALID_BLACKOUT_INTERVAL' };
    }
    if (nowMs >= bs && nowMs < be) {
      return { ok: false, code: 'IN_BLACKOUT_WINDOW' };
    }
  }
  if (!approval || typeof approval !== 'object') {
    return { ok: false, code: 'APPROVAL_MISSING' };
  }
  if (approval.revoked === true || approval.status === 'REVOKED') {
    return { ok: false, code: 'APPROVAL_REVOKED' };
  }
  if (approval.status !== 'ACTIVE' && approval.status !== 'VALID') {
    return { ok: false, code: 'APPROVAL_NOT_ACTIVE' };
  }
  const expMs = parseStrictIsoWithTz(approval.expiresAtUtc);
  if (!Number.isFinite(expMs) || nowMs >= expMs) {
    return { ok: false, code: 'APPROVAL_EXPIRED' };
  }
  if (!SHA256_DIGEST_RE.test(String(expectedCandidateDigest || ''))
    || approval.candidateDigest !== expectedCandidateDigest) {
    return { ok: false, code: 'CANDIDATE_DIGEST_MISMATCH' };
  }
  return { ok: true, code: 'ADMITTED' };
}

export function transitionExecutionIntent(currentState, nextState) {
  const allowed = ALLOWED_TRANSITIONS[currentState];
  if (!Array.isArray(allowed) || !allowed.includes(nextState)) {
    return { ok: false, code: 'INVALID_INTENT_TRANSITION', from: currentState, to: nextState };
  }
  return { ok: true, code: 'OK', state: nextState };
}
