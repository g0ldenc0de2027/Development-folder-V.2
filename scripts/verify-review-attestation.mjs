#!/usr/bin/env node
/**
 * Zero-Escape v4.0 — Pillar 6 Cross-Family Review Attestation Validator.
 * Validates `review-attestation.v1` JSON against schema + semantic rules:
 *   - `head_sha`, `base_sha`, `diff_sha256` format (and optional live `git diff` verification)
 *   - `author_model_family !== reviewer_model_family` (normalized) unless `decision === "owner_waiver"`
 *   - Tier-3 `approve` requires >=5 cited findings/probes with concrete `file:line` or probe refs
 *   - `owner_waiver` fallback prevents deadlock on provider quota exhaustion, requiring `reason`, `approver`, non-expired `expires_at`
 */

import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateSchemaLite } from './lib/json-schema-lite.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCHEMA_PATH = path.resolve(HERE, '../contracts/review-attestation.v1.schema.json');
const MIN_TIER3_FINDINGS = 5;

function loadSchema() {
  return JSON.parse(fs.readFileSync(SCHEMA_PATH, 'utf8'));
}

export function normalizeModelFamily(raw) {
  return String(raw || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '');
}

export function computeGitDiffSha256(baseSha, headSha, cwd = process.cwd()) {
  const res = spawnSync('git', ['--no-pager', 'diff', '--binary', `${baseSha}..${headSha}`], {
    cwd,
    encoding: 'buffer',
    maxBuffer: 32 * 1024 * 1024,
    timeout: 15000,
  });
  if (res.status !== 0) {
    throw new Error(`GIT_DIFF_FAILED:${res.status}:${(res.stderr || '').toString('utf8').trim()}`);
  }
  return crypto.createHash('sha256').update(res.stdout).digest('hex');
}

export function validateReviewAttestation(payload, { expectedDiffSha256 = null, nowMs = Date.now() } = {}) {
  const schema = loadSchema();
  const base = validateSchemaLite(schema, payload);
  const errors = [...base.errors];

  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { ok: false, errors };
  }

  if (expectedDiffSha256 && payload.diff_sha256 && payload.diff_sha256 !== expectedDiffSha256) {
    errors.push({ path: '$.diff_sha256', code: 'DIFF_SHA_MISMATCH', expected: expectedDiffSha256, got: payload.diff_sha256 });
  }

  const authorFam = normalizeModelFamily(payload.author_model_family);
  const reviewerFam = normalizeModelFamily(payload.reviewer_model_family);
  const isWaiver = payload.decision === 'owner_waiver';

  if (isWaiver) {
    if (!payload.waiver || typeof payload.waiver !== 'object') {
      errors.push({ path: '$.waiver', code: 'WAIVER_REQUIRED' });
    } else {
      const exp = Date.parse(payload.waiver.expires_at);
      if (!Number.isFinite(exp) || exp <= nowMs) {
        errors.push({ path: '$.waiver.expires_at', code: 'WAIVER_EXPIRED' });
      }
    }
  } else {
    if (!authorFam || !reviewerFam || authorFam === reviewerFam) {
      errors.push({ path: '$.reviewer_model_family', code: 'SAME_MODEL_FAMILY', author: authorFam, reviewer: reviewerFam });
    }
    if (payload.risk_tier === 'tier3' && payload.decision === 'approve') {
      const findings = Array.isArray(payload.findings) ? payload.findings : [];
      if (findings.length < MIN_TIER3_FINDINGS) {
        errors.push({ path: '$.findings', code: 'MIN_TIER3_FINDINGS', expected: MIN_TIER3_FINDINGS, got: findings.length });
      }
      const blockers = findings.filter((f) => f && (f.severity === 'p0' || f.severity === 'p1'));
      if (blockers.length > 0) {
        errors.push({ path: '$.findings', code: 'APPROVE_WITH_BLOCKERS', count: blockers.length });
      }
    }
  }

  return { ok: errors.length === 0, errors };
}

function makeSampleFindings(count = 5) {
  return Array.from({ length: count }, (_, i) => ({
    id: `F-${i + 1}`,
    severity: 'pass',
    location: `scripts/verify-review-attestation.mjs:${10 + i}`,
    probe: `node scripts/verify-review-attestation.mjs --self-test`,
    note: `Verified invariant #${i + 1} with deterministic negative control.`,
  }));
}

function runSelfTest() {
  const fixedNow = Date.parse('2026-12-24T12:00:00Z');
  const valid = {
    schema_id: 'review-attestation.v1',
    task_id: 'T-529',
    risk_tier: 'tier3',
    head_sha: 'a'.repeat(40),
    base_sha: 'b'.repeat(40),
    diff_sha256: 'c'.repeat(64),
    author_model_family: 'gemini',
    reviewer_model_family: 'deepseek',
    reviewer_agent: 'dsh-deepseek-flash',
    decision: 'approve',
    findings: makeSampleFindings(5),
    reviewed_at: '2026-12-24T11:55:00Z',
  };
  if (!validateReviewAttestation(valid, { nowMs: fixedNow }).ok) throw new Error('SELFTEST_FAIL:valid_approve');

  // Same model family rejected (including whitespace/case normalization)
  const exactSame = structuredClone(valid);
  exactSame.reviewer_model_family = ' GEMINI ';
  if (!validateReviewAttestation(exactSame, { nowMs: fixedNow }).errors.some((e) => e.code === 'SAME_MODEL_FAMILY')) {
    throw new Error('SELFTEST_FAIL:same_family_allowed');
  }

  // Tier-3 approve with <5 findings rejected
  const few = structuredClone(valid);
  few.findings = makeSampleFindings(3);
  if (!validateReviewAttestation(few, { nowMs: fixedNow }).errors.some((e) => e.code === 'MIN_TIER3_FINDINGS')) {
    throw new Error('SELFTEST_FAIL:few_findings_allowed');
  }

  // Diff SHA mismatch rejected
  if (!validateReviewAttestation(valid, { expectedDiffSha256: 'd'.repeat(64), nowMs: fixedNow }).errors.some((e) => e.code === 'DIFF_SHA_MISMATCH')) {
    throw new Error('SELFTEST_FAIL:diff_mismatch_allowed');
  }

  // Owner waiver works on quota exhaustion, expired waiver fails
  const waiver = {
    ...valid,
    reviewer_model_family: 'gemini',
    decision: 'owner_waiver',
    findings: [],
    waiver: {
      reason: 'All secondary model providers hit quota limit',
      approver: 'repo-owner',
      expires_at: '2026-12-31T23:59:59Z',
    },
  };
  if (!validateReviewAttestation(waiver, { nowMs: fixedNow }).ok) throw new Error('SELFTEST_FAIL:valid_waiver');

  const expiredWaiver = structuredClone(waiver);
  expiredWaiver.waiver.expires_at = '2026-12-20T00:00:00Z';
  if (!validateReviewAttestation(expiredWaiver, { nowMs: fixedNow }).errors.some((e) => e.code === 'WAIVER_EXPIRED')) {
    throw new Error('SELFTEST_FAIL:expired_waiver_allowed');
  }

  // Approve with P0 blocker rejected
  const withBlocker = structuredClone(valid);
  withBlocker.findings[0].severity = 'p0';
  if (!validateReviewAttestation(withBlocker, { nowMs: fixedNow }).errors.some((e) => e.code === 'APPROVE_WITH_BLOCKERS')) {
    throw new Error('SELFTEST_FAIL:blocker_approve_allowed');
  }

  console.log('REVIEW-ATTESTATION-SELFTEST=PASS cases=7');
}

function main() {
  const args = process.argv.slice(2);
  if (args.includes('--self-test')) {
    runSelfTest();
    return;
  }
  const vIdx = args.indexOf('--validate');
  const filePath = vIdx >= 0 ? args[vIdx + 1] : '';
  if (!filePath) {
    console.error('Usage: node scripts/verify-review-attestation.mjs --validate <file.json> [--check-diff] [--mode warn|block]');
    process.exit(2);
  }
  const modeIdx = args.indexOf('--mode');
  const mode = modeIdx >= 0 && args[modeIdx + 1] ? args[modeIdx + 1] : 'block';
  const payload = JSON.parse(fs.readFileSync(path.resolve(filePath), 'utf8').replace(/^\uFEFF/, ''));
  const expectedDiffSha256 = args.includes('--check-diff')
    ? computeGitDiffSha256(payload.base_sha, payload.head_sha, process.cwd())
    : null;
  const result = validateReviewAttestation(payload, { expectedDiffSha256 });
  console.log(JSON.stringify({ schema: 'review-attestation-check/v1', mode, ...result }, null, 2));
  if (!result.ok && mode === 'block') process.exit(1);
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  main();
}
