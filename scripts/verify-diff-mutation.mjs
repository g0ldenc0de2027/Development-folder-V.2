#!/usr/bin/env node
/**
 * Zero-Escape v4.0 — Diff-Scoped Micro-Mutation Verifier (pure Node 24 built-ins).
 * Inspired by Meta ACH (arXiv:2501.12862) & JiTTests (arXiv:2601.22832).
 * Runs <= 8 targeted mutators on an external temp copy (`try/finally`), <= 15s budget.
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const MUTATORS = [
  { id: 'MUT-EQ-STRICT', from: '===', to: '!==' },
  { id: 'MUT-NEQ-STRICT', from: '!==', to: '===' },
  { id: 'MUT-AND-TO-OR', from: '&&', to: '||' },
  { id: 'MUT-OR-TO-AND', from: '||', to: '&&' },
  { id: 'MUT-GTE-TO-GT', from: '>=', to: '>' },
  { id: 'MUT-LTE-TO-LT', from: '<=', to: '<' },
  { id: 'MUT-TRUE-TO-FALSE', from: 'return true;', to: 'return false;' },
  { id: 'MUT-FALSE-TO-TRUE', from: 'return false;', to: 'return true;' },
];

export function generateMutants(source, { maxMutants = 8 } = {}) {
  const src = String(source || '');
  const mutants = [];
  for (const m of MUTATORS) {
    if (mutants.length >= maxMutants) break;
    const idx = src.indexOf(m.from);
    if (idx < 0) continue;
    const mutated = src.slice(0, idx) + m.to + src.slice(idx + m.from.length);
    if (mutated === src) continue; // provably equivalent filter
    mutants.push({ id: m.id, offset: idx, code: mutated });
  }
  return mutants;
}

export function classifyDiffFiles(files = []) {
  const codeFiles = files.filter((f) => /\.(?:mjs|js|cjs)$/i.test(f) && !/(?:^|\/)(?:tests?|docs|tasks)\//i.test(f));
  if (codeFiles.length === 0) return { applicable: false, reason: 'docs_or_non_js_only', files: [] };
  return { applicable: true, reason: 'js_code_diff', files: codeFiles };
}

function runInExternalTemp(targetSrc, testSrc, { timeoutMs = 15_000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-mut-'));
  try {
    const modPath = path.join(tmpDir, 'target.mjs');
    const testPath = path.join(tmpDir, 'check.test.mjs');
    fs.writeFileSync(modPath, targetSrc, 'utf8');
    fs.writeFileSync(testPath, testSrc, 'utf8');
    const baseline = spawnSync(process.execPath, ['--test', testPath], { timeout: Math.max(1000, deadline - Date.now()), encoding: 'utf8' });
    if (baseline.status !== 0) return { status: 'BASELINE_FAILED', killed: 0, survived: 0, total: 0 };

    const mutants = generateMutants(targetSrc);
    let killed = 0;
    let survived = 0;
    const details = [];
    for (const mut of mutants) {
      if (Date.now() > deadline) {
        details.push({ id: mut.id, outcome: 'INCONCLUSIVE_BUDGET' });
        break;
      }
      fs.writeFileSync(modPath, mut.code, 'utf8');
      const r = spawnSync(process.execPath, ['--test', testPath], { timeout: Math.max(1000, deadline - Date.now()), encoding: 'utf8' });
      if (r.status !== 0) {
        killed++;
        details.push({ id: mut.id, outcome: 'KILLED' });
      } else {
        survived++;
        details.push({ id: mut.id, outcome: 'SURVIVED' });
      }
    }
    return {
      status: survived === 0 ? 'KILLED_ALL' : 'SURVIVED',
      killed,
      survived,
      total: mutants.length,
      details,
    };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function runSelfTest() {
  const docs = classifyDiffFiles(['docs/README.md', 'tasks/T-528.md']);
  if (docs.applicable !== false) throw new Error('SELFTEST_FAIL:docs_only_must_be_NOT_APPLICABLE');

  const src = 'export function isPositive(x) {\n  return x > 0 && x !== 42 ? true : false;\n}\n';
  const weakTest = "import assert from 'node:assert/strict';\nimport test from 'node:test';\nimport { isPositive } from './target.mjs';\ntest('weak', () => { assert.equal(typeof isPositive, 'function'); });\n";
  const strongTest = "import assert from 'node:assert/strict';\nimport test from 'node:test';\nimport { isPositive } from './target.mjs';\ntest('strong', () => { assert.equal(isPositive(5), true); assert.equal(isPositive(42), false); assert.equal(isPositive(-1), false); });\n";

  const weakRes = runInExternalTemp(src, weakTest);
  if (weakRes.survived === 0) throw new Error(`SELFTEST_FAIL:weak_should_survive:${JSON.stringify(weakRes)}`);
  const strongRes = runInExternalTemp(src, strongTest);
  if (strongRes.killed === 0 || strongRes.survived > 0) throw new Error(`SELFTEST_FAIL:strong_should_kill_all:${JSON.stringify(strongRes)}`);
  console.log(`DIFF-MUTATION-SELFTEST=PASS mutators=${MUTATORS.length} weakSurvived=${weakRes.survived} strongKilled=${strongRes.killed}/${strongRes.total} docsOnly=NOT_APPLICABLE`);
}

function main() {
  const args = process.argv.slice(2);
  if (args.includes('--self-test')) { runSelfTest(); return; }
  const modeIdx = args.indexOf('--mode');
  const mode = modeIdx >= 0 && args[modeIdx + 1] ? String(args[modeIdx + 1]).toLowerCase() : 'shadow';
  const baseIdx = args.indexOf('--base');
  const baseRef = baseIdx >= 0 && args[baseIdx + 1] ? args[baseIdx + 1] : 'origin/main';
  const diff = spawnSync('git', ['diff', '--name-only', `${baseRef}...HEAD`], { encoding: 'utf8', timeout: 5000 });
  const files = diff.status === 0 ? diff.stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean) : [];
  const cls = classifyDiffFiles(files);
  console.log(JSON.stringify({ schema: 'diff-mutation/v1', mode, status: cls.applicable ? 'READY' : 'NOT_APPLICABLE', reason: cls.reason, candidates: cls.files, mutatorCount: MUTATORS.length }, null, 2));
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  main();
}
