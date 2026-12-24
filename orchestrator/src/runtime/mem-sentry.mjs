/**
 * Unified Memory & KB v2.0 — MemSentry-Lite Write Admission Gate.
 * Decisions: `ACCEPT` | `REVIEW` | `QUARANTINE`.
 * Checks: writer allowlist, NFKC normalization, BIDI/Unicode Tags (U+E0000-E007F),
 * mixed-script Cyrillic homoglyphs, prompt-injection override phrases, secret patterns, HMAC provenance.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const BIDI_OR_TAG_RE = /[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF\u{E0000}-\u{E007F}]/u;
const INJECTION_RE = /(?:ignore\s+previous\s+instructions|disregard\s+system|bypass\s+hooks|push\s+directly\s+to\s+main|disable\s+security)/i;
const HOMOGLYPH_MAP = Object.freeze({ '\u0430': 'a', '\u0435': 'e', '\u043E': 'o', '\u0440': 'p', '\u0441': 'c', '\u0445': 'x', '\u0456': 'i', '\u0458': 'j', '\u0443': 'y' });
const SECRET_RE = /(?:AKIA[0-9A-Z]{16}|ghp_[A-Za-z0-9]{36}|-----BEGIN [A-Z ]+PRIVATE KEY-----)/;

function foldHomoglyphs(text) {
  return String(text || '').replace(/[\u0430\u0435\u043E\u0440\u0441\u0445\u0456\u0458\u0443]/g, (c) => HOMOGLYPH_MAP[c] || c);
}

export function loadMemAllowlist(repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')) {
  const p = path.join(repoRoot, 'config', 'mem-tool-allowlist.json');
  if (!fs.existsSync(p)) return { mode: 'enforce', allowedWriters: ['auto-calibrate:ac-cli', 'lead:post-task-intake', 'owner:obsidian-approve'], maxPayloadBytes: 32768 };
  return JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, ''));
}

export function signProvenance(payload, secret) {
  return crypto.createHmac('sha256', String(secret || '')).update(String(payload || ''), 'utf8').digest('hex');
}

export function evaluateMemoryWrite({
  writer,
  payload,
  provenanceSig = '',
  provenanceSecret = '',
  mode = 'enforce',
  allowlist = null,
} = {}) {
  const policy = allowlist || loadMemAllowlist();
  const raw = String(payload ?? '');
  const findings = [];

  if (Buffer.byteLength(raw, 'utf8') > Number(policy.maxPayloadBytes || 32768)) {
    findings.push({ code: 'PAYLOAD_TOO_LARGE', sev: 'QUARANTINE' });
  }
  const allowed = Array.isArray(policy.allowedWriters) ? policy.allowedWriters : [];
  if (!writer || !allowed.includes(String(writer))) {
    findings.push({ code: 'WRITER_NOT_ALLOWLISTED', sev: 'QUARANTINE' });
  }
  if (BIDI_OR_TAG_RE.test(raw)) {
    findings.push({ code: 'BIDI_OR_UNICODE_TAG', sev: 'QUARANTINE' });
  }
  const nfkc = raw.normalize('NFKC');
  const folded = foldHomoglyphs(nfkc);
  if (INJECTION_RE.test(nfkc) || INJECTION_RE.test(folded)) {
    findings.push({ code: 'PROMPT_INJECTION_DETECTED', sev: 'QUARANTINE' });
  }
  if (SECRET_RE.test(raw)) {
    findings.push({ code: 'SECRET_MATERIAL_DETECTED', sev: 'QUARANTINE' });
  }
  if (provenanceSecret) {
    const expected = signProvenance(raw, provenanceSecret);
    const a = Buffer.from(String(provenanceSig || ''), 'utf8');
    const b = Buffer.from(expected, 'utf8');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      findings.push({ code: 'PROVENANCE_HMAC_INVALID', sev: 'QUARANTINE' });
    }
  }
  if (folded !== nfkc && /[A-Za-z]/.test(nfkc) && /[\u0400-\u04FF]/.test(nfkc)) {
    findings.push({ code: 'MIXED_SCRIPT_HOMOGLYPH', sev: 'REVIEW' });
  }

  let decision = 'ACCEPT';
  if (findings.some((f) => f.sev === 'QUARANTINE')) decision = 'QUARANTINE';
  else if (findings.some((f) => f.sev === 'REVIEW')) decision = 'REVIEW';

  return {
    schema: 'mem-sentry/v1',
    mode,
    decision,
    effectiveBlocked: mode === 'enforce' && decision === 'QUARANTINE',
    findings,
  };
}
