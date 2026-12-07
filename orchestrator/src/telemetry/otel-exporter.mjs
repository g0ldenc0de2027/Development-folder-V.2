import crypto from 'node:crypto';
import { ArbiterError } from '../ledger/db.mjs';

export const SEVEN_CORRELATION_FIELDS = Object.freeze([
  'project_id',
  'task_id',
  'run_id',
  'assignment_id',
  'attempt_id',
  'provider_call_id',
  'commit_sha',
]);

export const OTEL_ATTRIBUTE_ALLOWLIST = Object.freeze([
  ...SEVEN_CORRELATION_FIELDS,
  'gen_ai.system',
  'gen_ai.request.model',
  'gen_ai.usage.input_tokens',
  'gen_ai.usage.output_tokens',
  'gen_ai.usage.cached_tokens',
  'df.effort_level',
  'df.channel',
  'df.duration_ms',
  'df.status',
]);

const LEAK_PATTERNS = [
  /\bsk-[A-Za-z0-9_-]{12,}\b/g,
  /\bghp_[A-Za-z0-9]{16,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{12,}/gi,
  /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
];

function sanitizeOtelString(val) {
  let str = typeof val === 'string' ? val : String(val ?? '');
  for (const re of LEAK_PATTERNS) {
    re.lastIndex = 0;
    str = str.replace(re, '<redacted>');
  }
  return str;
}

function sanitizeOtelValue(val) {
  if (val === null || val === undefined || typeof val === 'number' || typeof val === 'boolean') return val;
  if (Array.isArray(val)) return val.map(sanitizeOtelValue);
  if (typeof val === 'object') {
    const clean = {};
    for (const [k, v] of Object.entries(val)) clean[k] = sanitizeOtelValue(v);
    return clean;
  }
  return sanitizeOtelString(val);
}

/**
 * Exports sanitized OpenTelemetry `gen_ai.*` span honoring strict attribute allowlist & 7-tuple correlation.
 */
export function buildSanitizedGenAiSpan({ name = 'gen_ai.call', correlation = {}, attributes = {} } = {}) {
  for (const field of SEVEN_CORRELATION_FIELDS) {
    if (!correlation?.[field]) {
      throw new ArbiterError('ERR_OTEL_MISSING_CORRELATION_FIELD', 400, `Missing 7-tuple correlation field "${field}".`);
    }
  }
  const merged = { ...attributes, ...correlation };
  const safeAttrs = {};
  const droppedAttributes = [];

  for (const [k, v] of Object.entries(merged)) {
    if (!OTEL_ATTRIBUTE_ALLOWLIST.includes(k)) {
      droppedAttributes.push(sanitizeOtelString(k));
      continue;
    }
    safeAttrs[k] = sanitizeOtelValue(v);
  }

  return {
    spanName: sanitizeOtelString(name || 'gen_ai.call'),
    attributes: safeAttrs,
    droppedAttributes,
    emittedAtUtc: new Date().toISOString(),
  };
}

/**
 * Creates verifiable SHA-256 session receipt bound to sanitized correlation, outcome, and metrics.
 */
export function createVerifiableSessionReceipt({ correlation, outcome = 'completed', metrics = {} } = {}) {
  const span = buildSanitizedGenAiSpan({ name: 'receipt', correlation, attributes: metrics });
  const sanitizedCorrelation = {};
  for (const f of SEVEN_CORRELATION_FIELDS) sanitizedCorrelation[f] = span.attributes[f];
  const body = {
    correlation: sanitizedCorrelation,
    outcome: sanitizeOtelString(outcome),
    metrics: sanitizeOtelValue(metrics),
    issuedAtUtc: new Date().toISOString(),
  };
  const sha256 = crypto.createHash('sha256').update(JSON.stringify(body), 'utf8').digest('hex');
  return { ...body, receiptSha256: sha256 };
}
