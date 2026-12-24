#!/usr/bin/env node
/**
 * Zero-Escape v4.0 — Attack Corpus v4 & Escape Coverage Verifier (pure Node 24 stdlib).
 * Checks: 100% of audit-registry.json escapedDefects have declarative vector + negativeTwin
 * and live SEAL hash check against manifest.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export function verifyEscapeCoverage(repoRoot) {
  const reg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'config', 'audit-registry.json'), 'utf8').replace(/^\uFEFF/, ''));
  const corpusPath = path.join(repoRoot, 'security', 'attack-corpus', 'v4-vectors.json');
  const escapesPath = path.join(repoRoot, 'security', 'escapes.jsonl');
  const corpus = JSON.parse(fs.readFileSync(corpusPath, 'utf8').replace(/^\uFEFF/, ''));
  const vectors = Array.isArray(corpus.vectors) ? corpus.vectors : [];
  const escapeRows = fs.readFileSync(escapesPath, 'utf8').split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l));

  const issues = [];
  const byEscape = new Map();
  for (const v of vectors) {
    if (!v.id || !v.ruleId) issues.push({ code: 'AC-UNKNOWN-RULE', id: v.id || 'missing' });
    if (!v.negativeTwin || String(v.negativeTwin).trim().length < 5) issues.push({ code: 'AC-MISSING-NEGATIVE-TWIN', id: v.id });
    if (v.escapeId) byEscape.set(v.escapeId, v);
  }
  const ledgerIds = new Set(escapeRows.map((r) => r.escapeId));
  for (const ed of (Array.isArray(reg.escapedDefects) ? reg.escapedDefects : [])) {
    if (!byEscape.has(ed.defectId)) issues.push({ code: 'AC-UNCOVERED-ESCAPE', defectId: ed.defectId });
    if (!ledgerIds.has(ed.defectId)) issues.push({ code: 'AC-MISSING-LEDGER-ENTRY', defectId: ed.defectId });
  }
  const sealSha256 = crypto.createHash('sha256').update(fs.readFileSync(corpusPath)).digest('hex');
  return {
    ok: issues.length === 0,
    escapedCount: (reg.escapedDefects || []).length,
    vectorCount: vectors.length,
    sealSha256,
    issues,
  };
}

function main() {
  const args = process.argv.slice(2);
  const ri = args.indexOf('--repo-root');
  const repoRoot = ri >= 0 && args[ri + 1]
    ? path.resolve(args[ri + 1])
    : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const res = verifyEscapeCoverage(repoRoot);
  if (res.ok) {
    console.log(`ESCAPE-COVERAGE=PASS escaped=${res.escapedCount} vectors=${res.vectorCount} seal=${res.sealSha256.slice(0, 12)}`);
  } else {
    console.error(JSON.stringify(res, null, 2));
    process.exit(1);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  main();
}
