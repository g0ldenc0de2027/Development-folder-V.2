#!/usr/bin/env node
/**
 * Zero-Recurrence v5.1 — Isolated Base-Verifier.
 * Runs in a separate clean-env child process (NO PR code imported!).
 * Reads ALL 5 ratchet configs + coverage-matrix.json directly from `<baseRef>` via `git show`
 * and compares structurally against working tree HEAD (closes A3-012 / A3-040 / B1 / B-4 / P0-04).
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { decide, serializeDecision } from './decision.mjs';

export const RATCHET_CONFIG_PATHS = Object.freeze([
  'config/test-oracle-baseline.json',
  'config/gate-policy.json',
  'config/architecture-budget.json',
  'config/remediation-debt-register.json',
  'config/shelfware-baseline.json',
]);

const LOWER_IS_STRICTER_SKIP_KEYS = new Set(['schemaVersion']);

function verifyBaseRef(repoRoot, ref) {
  const res = spawnSync('git', ['--no-pager', '-C', repoRoot, 'rev-parse', '--verify', `${ref}^{commit}`], {
    encoding: 'utf8',
    timeout: 8000,
    windowsHide: true,
  });
  return res.status === 0;
}

function readGitShow(repoRoot, ref, relPath) {
  const res = spawnSync('git', ['--no-pager', '-C', repoRoot, 'show', `${ref}:${relPath}`], {
    encoding: 'utf8',
    timeout: 8000,
    windowsHide: true,
    maxBuffer: 8 * 1024 * 1024,
  });
  if (res.status !== 0) {
    const stderr = String(res.stderr || '');
    const absent = /exists on disk, but not in|does not exist in/i.test(stderr);
    return absent
      ? { exists: false, data: null }
      : { exists: false, data: null, gitError: stderr.trim() || `git show exit ${res.status}` };
  }
  try {
    return { exists: true, data: JSON.parse(res.stdout) };
  } catch (err) {
    return { exists: true, data: null, error: String(err?.message || err) };
  }
}

function readDiskJson(repoRoot, relPath) {
  const abs = path.join(repoRoot, relPath);
  if (!fs.existsSync(abs)) return { exists: false, data: null };
  try {
    return { exists: true, data: JSON.parse(fs.readFileSync(abs, 'utf8').replace(/^\uFEFF/, '')) };
  } catch (err) {
    return { exists: true, data: null, error: String(err?.message || err) };
  }
}

function collectNumericCaps(obj, prefix = '', out = new Map()) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return out;
  for (const [k, v] of Object.entries(obj)) {
    const keyPath = prefix ? `${prefix}.${k}` : k;
    if (LOWER_IS_STRICTER_SKIP_KEYS.has(k)) continue;
    if (typeof v === 'number' && Number.isFinite(v)) {
      out.set(keyPath, v);
    } else if (v && typeof v === 'object' && !Array.isArray(v)) {
      collectNumericCaps(v, keyPath, out);
    }
  }
  return out;
}

export function compareRatchetConfigSnapshot(relPath, baseData, headData) {
  const violations = [];
  if (!headData || typeof headData !== 'object' || Array.isArray(headData)) {
    violations.push({ code: 'RATCHET_INVALID_HEAD', file: relPath, detail: 'HEAD config is missing or malformed JSON object' });
    return violations;
  }
  if (!baseData || typeof baseData !== 'object' || Array.isArray(baseData)) {
    return violations;
  }

  const baseNums = collectNumericCaps(baseData);
  const headNums = collectNumericCaps(headData);
  for (const [keyPath, baseVal] of baseNums.entries()) {
    if (!headNums.has(keyPath)) {
      violations.push({
        code: 'RATCHET_CAP_REMOVED',
        file: relPath,
        key: keyPath,
        detail: `Ratchet cap removed: ${keyPath} (was ${baseVal})`,
      });
    }
  }
  for (const [keyPath, headVal] of headNums.entries()) {
    if (baseNums.has(keyPath)) {
      const baseVal = baseNums.get(keyPath);
      if (headVal > baseVal) {
        violations.push({
          code: 'RATCHET_CAP_RAISED',
          file: relPath,
          key: keyPath,
          detail: `${keyPath}: ${baseVal} -> ${headVal}`,
        });
      }
    } else if (headVal > 0 && !/^(?:target|min)/i.test(keyPath.split('.').pop() || '')) {
      violations.push({
        code: 'RATCHET_NEW_NONZERO_KEY',
        file: relPath,
        key: keyPath,
        detail: `New non-zero ratchet baseline key "${keyPath}": ${headVal}`,
      });
    }
  }

  // Gate policy rule set cannot shrink
  if (relPath === 'config/gate-policy.json') {
    const baseRules = new Set(Array.isArray(baseData.requiredAntiFakeGreenRules) ? baseData.requiredAntiFakeGreenRules : []);
    const headRules = new Set(Array.isArray(headData.requiredAntiFakeGreenRules) ? headData.requiredAntiFakeGreenRules : []);
    for (const r of baseRules) {
      if (!headRules.has(r)) {
        violations.push({ code: 'GATE_POLICY_RULE_REMOVED', file: relPath, key: r, detail: `Removed required rule: ${r}` });
      }
    }
  }

  // Remediation debt register cannot gain entries or lower mutation floors
  if (relPath === 'config/remediation-debt-register.json') {
    const baseEntries = Array.isArray(baseData.entries) ? baseData.entries : [];
    const headEntries = Array.isArray(headData.entries) ? headData.entries : [];
    const baseById = new Map(baseEntries.map((e) => [e?.id, e]));
    for (const e of headEntries) {
      const prev = baseById.get(e?.id);
      if (!prev) {
        violations.push({ code: 'DEBT_NEW_ENTRY', file: relPath, key: String(e?.id || 'unknown'), detail: `New debt entry added: ${e?.id}` });
      } else if (e?.ruleId === 'IMM-13' && Number.isFinite(prev.floorKillRatePct) && (!Number.isFinite(e.floorKillRatePct) || e.floorKillRatePct < prev.floorKillRatePct)) {
        violations.push({ code: 'DEBT_MUTATION_FLOOR_LOWERED', file: relPath, key: e.id, detail: `${e.id}: ${prev.floorKillRatePct} -> ${e.floorKillRatePct}` });
      }
    }
  }

  return violations;
}

export function compareCoverageMatrixSnapshot(baseData, headData) {
  const violations = [];
  if (!headData || !Array.isArray(headData.findings)) {
    violations.push({ code: 'COVERAGE_MATRIX_INVALID', file: 'config/coverage-matrix.json', detail: 'Missing findings array' });
    return violations;
  }
  for (const f of headData.findings) {
    if (!Array.isArray(f?.mechanisms) || f.mechanisms.length < 2) {
      violations.push({ code: 'COVERAGE_LT_2_MECHANISMS', file: 'config/coverage-matrix.json', key: f?.id || 'unknown', detail: `Finding ${f?.id} has < 2 mechanisms` });
    }
  }
  if (baseData && Array.isArray(baseData.findings)) {
    const headIds = new Set(headData.findings.map((f) => f?.id));
    for (const bf of baseData.findings) {
      if (bf?.id && !headIds.has(bf.id)) {
        violations.push({ code: 'COVERAGE_FINDING_DROPPED', file: 'config/coverage-matrix.json', key: bf.id, detail: `Dropped finding from coverage matrix: ${bf.id}` });
      }
    }
  }
  return violations;
}

function listVerifyScriptsAtRef(repoRoot, ref) {
  const res = spawnSync('git', ['--no-pager', '-C', repoRoot, 'ls-tree', '--name-only', ref, 'scripts/'], {
    encoding: 'utf8',
    timeout: 8000,
    windowsHide: true,
  });
  if (res.status !== 0) return null;
  return new Set(
    res.stdout.split(/\r?\n/)
      .map((line) => line.trim())
      .filter((p) => /^scripts\/verify-[^/]+\.mjs$/i.test(p)),
  );
}

function listVerifyScriptsOnDisk(repoRoot) {
  const dir = path.join(repoRoot, 'scripts');
  if (!fs.existsSync(dir)) return new Set();
  return new Set(
    fs.readdirSync(dir)
      .filter((name) => /^verify-[^/]+\.mjs$/i.test(name))
      .map((name) => `scripts/${name}`),
  );
}

export function runBaseVerifier({ repoRoot, baseRef = 'HEAD' } = {}) {
  const root = path.resolve(repoRoot || process.cwd());
  const violations = [];

  if (!verifyBaseRef(root, baseRef)) {
    return decide('FAIL', {
      reason: `BASE_REF_INVALID:${baseRef}`,
      subject: baseRef,
      details: { violations: [{ code: 'BASE_REF_INVALID', file: '', detail: `Cannot resolve base commit: ${baseRef}` }], checkedConfigs: 0 },
    });
  }

  for (const relPath of RATCHET_CONFIG_PATHS) {
    const base = readGitShow(root, baseRef, relPath);
    if (base.gitError) {
      violations.push({ code: 'BASE_GIT_ERROR', file: relPath, detail: base.gitError });
      continue;
    }
    if (base.error) {
      violations.push({ code: 'BASE_PARSE_ERROR', file: relPath, detail: base.error });
      continue;
    }
    const head = readDiskJson(root, relPath);
    if (head.error) {
      violations.push({ code: 'RATCHET_PARSE_ERROR', file: relPath, detail: head.error });
      continue;
    }
    if (!head.exists) {
      if (base.exists) {
        violations.push({ code: 'RATCHET_FILE_DELETED', file: relPath, detail: `Ratchet config deleted: ${relPath}` });
      }
      continue;
    }
    violations.push(...compareRatchetConfigSnapshot(relPath, base.data, head.data));
  }

  const baseMatrix = readGitShow(root, baseRef, 'config/coverage-matrix.json');
  if (baseMatrix.gitError) {
    violations.push({ code: 'BASE_GIT_ERROR', file: 'config/coverage-matrix.json', detail: baseMatrix.gitError });
  } else if (baseMatrix.error) {
    violations.push({ code: 'BASE_PARSE_ERROR', file: 'config/coverage-matrix.json', detail: baseMatrix.error });
  }
  const headMatrix = readDiskJson(root, 'config/coverage-matrix.json');
  if (headMatrix.exists) {
    if (headMatrix.error) {
      violations.push({ code: 'COVERAGE_MATRIX_PARSE_ERROR', file: 'config/coverage-matrix.json', detail: headMatrix.error });
    } else if (!baseMatrix.gitError && !baseMatrix.error) {
      violations.push(...compareCoverageMatrixSnapshot(baseMatrix.data, headMatrix.data));
    }
  } else if (baseMatrix.exists) {
    violations.push({ code: 'COVERAGE_MATRIX_DELETED', file: 'config/coverage-matrix.json', detail: 'coverage-matrix.json deleted' });
  }

  const baseVerifyScripts = listVerifyScriptsAtRef(root, baseRef);
  if (!baseVerifyScripts) {
    violations.push({ code: 'BASE_GIT_ERROR', file: 'scripts/', detail: `git ls-tree failed for ${baseRef}:scripts/` });
  } else {
    const headVerifyScripts = listVerifyScriptsOnDisk(root);
    for (const scriptRel of headVerifyScripts) {
      if (!baseVerifyScripts.has(scriptRel)) {
        violations.push({
          code: 'NEW_AD_HOC_VERIFY_SCRIPT',
          file: scriptRel,
          detail: `New standalone ${scriptRel} forbidden; register suite inside scripts/verify.mjs instead.`,
        });
      }
    }
  }

  if (violations.length > 0) {
    return decide('FAIL', {
      reason: `BASE_VERIFIER_VIOLATIONS:${violations.length}`,
      subject: baseRef,
      details: { violations, checkedConfigs: RATCHET_CONFIG_PATHS.length },
    });
  }
  return decide('PASS', {
    evidenceId: `base-verifier:${baseRef}:configs=${RATCHET_CONFIG_PATHS.length}`,
    subject: baseRef,
    details: { violations: [], checkedConfigs: RATCHET_CONFIG_PATHS.length },
  });
}

function parseArgs(argv) {
  let repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  let baseRef = 'HEAD';
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--repo-root' && argv[i + 1]) { repoRoot = path.resolve(argv[++i]); }
    else if (a.startsWith('--repo-root=')) { repoRoot = path.resolve(a.slice('--repo-root='.length)); }
    else if (a === '--base' && argv[i + 1]) { baseRef = String(argv[++i]); }
    else if (a.startsWith('--base=')) { baseRef = a.slice('--base='.length); }
  }
  return { repoRoot, baseRef };
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  const { repoRoot, baseRef } = parseArgs(process.argv.slice(2));
  const decision = runBaseVerifier({ repoRoot, baseRef });
  const payload = serializeDecision(decision);
  console.log(JSON.stringify(payload, null, 2));
  if (decision.status !== 'PASS') process.exit(1);
}
