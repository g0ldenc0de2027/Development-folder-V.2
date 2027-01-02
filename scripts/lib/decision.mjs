/**
 * Zero-Recurrence v5.1 — Opaque Decision token.
 * Prevents forging `{ status: 'PASS' }` literals outside trusted decision constructors.
 */

const DECISION_BRAND = Symbol('df.v51.decision.brand');
export const DECISION_KINDS = Object.freeze(['PASS', 'FAIL', 'UNKNOWN', 'NO_WORK']);

function requireNonEmptyString(value, field) {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`DECISION_INVALID_${field.toUpperCase()}`);
  }
  return value.trim();
}

export function decide(kind, payload = {}) {
  if (!DECISION_KINDS.includes(kind)) {
    throw new Error(`DECISION_INVALID_KIND:${String(kind)}`);
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('DECISION_INVALID_PAYLOAD');
  }

  let body;
  if (kind === 'PASS') {
    const evidenceId = requireNonEmptyString(payload.evidenceId, 'evidenceId');
    const subject = requireNonEmptyString(payload.subject, 'subject');
    body = {
      status: 'PASS',
      evidenceId,
      subject,
      ...(payload.details && typeof payload.details === 'object' ? { details: payload.details } : {}),
    };
  } else {
    const reason = requireNonEmptyString(payload.reason, 'reason');
    body = {
      status: kind,
      reason,
      ...(typeof payload.subject === 'string' && payload.subject.trim() ? { subject: payload.subject.trim() } : {}),
      ...(payload.details && typeof payload.details === 'object' ? { details: payload.details } : {}),
    };
  }

  Object.defineProperty(body, DECISION_BRAND, {
    value: true,
    enumerable: false,
    writable: false,
    configurable: false,
  });
  return Object.freeze(body);
}

export function isTrustedDecision(value) {
  return Boolean(
    value
    && typeof value === 'object'
    && !Array.isArray(value)
    && value[DECISION_BRAND] === true
    && DECISION_KINDS.includes(value.status),
  );
}

export function serializeDecision(value) {
  if (!isTrustedDecision(value)) {
    throw new Error('DECISION_UNTRUSTED_OBJECT');
  }
  const out = { status: value.status };
  if (value.status === 'PASS') {
    out.evidenceId = value.evidenceId;
    out.subject = value.subject;
  } else {
    out.reason = value.reason;
    if (value.subject) out.subject = value.subject;
  }
  if (value.details !== undefined) out.details = value.details;
  return out;
}
