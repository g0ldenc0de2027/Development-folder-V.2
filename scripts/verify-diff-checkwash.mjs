#!/usr/bin/env node
/**
 * Zero-Escape v4.1 — Diff-Scoped Anti-Reward-Hacking Scanner (`scripts/verify-diff-checkwash.mjs`).
 * Inspired by GitHub SOTA `checkwash`, `assert-guard`, and EvilGenie benchmarks.
 * Pure Node 24 stdlib (zero external npm dependencies).
 *
 * Scans unified `git diff` across test suites and ratchet baseline configs for:
 *   - CHECKWASH-ASSERT-DROP     Net drop in assertion count in an existing modified test file
 *   - CHECKWASH-MATCHER-WEAKEN  Strict matcher replaced with weak truthy/defined/ok assertion in same hunk
 *   - CHECKWASH-SKIP-ADDED      Newly added `.skip` / `xit` / `xdescribe` / `.only` / `-Skip` without ticket/reason
 *   - CHECKWASH-BASELINE-RAISE  Numeric ratchet cap raised in `config/test-oracle-baseline.json`, `config/gate-policy.json`, or `config/architecture-budget.json`
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const TEST_PATH_RE = /^(?:tests|control-center\/test|orchestrator\/test|desktop\/test)\/.+\.(?:mjs|js|cjs|ts|ps1)$/i;
const RATCHET_CONFIG_RE = /^config\/(?:test-oracle-baseline|gate-policy|architecture-budget)\.json$/i;

const ASSERT_CALL_RE = /\b(?:assert\s*\.\s*(?:equal|strictEqual|deepEqual|deepStrictEqual|notEqual|notStrictEqual|throws|rejects|match|doesNotMatch|ok|fail)|expect\s*\([^)]*\)\s*\.\s*(?:toBe|toEqual|toStrictEqual|toContain|toMatch|toThrow|toBeTruthy|toBeDefined|toBeNull|toBeGreaterThan|toBeLessThan)|Assert-|Should\s+-)\b/g;
const STRICT_MATCHER_RE = /\b(?:assert\s*\.\s*(?:strictEqual|deepStrictEqual|deepEqual|equal|rejects|throws|match)|expect\s*\([^)]*\)\s*\.\s*(?:toStrictEqual|toEqual|toBe|toMatch|toThrow))\b/;
const WEAK_MATCHER_RE = /\b(?:assert\s*\.\s*ok|expect\s*\([^)]*\)\s*\.\s*(?:toBeTruthy|toBeDefined))\s*\(/;
const SKIP_ADDED_RE = /\b(?:it|test|describe)\.(?:skip|only)\s*\(|\b(?:xit|xdescribe)\s*\(|-Skip\b/i;
const JUSTIFIED_SKIP_RE = /(?:reason|issue|ticket|T-\d{3,})\s*[:=]/i;
const JSON_KV_NUM_RE = /^\s*"([^"]+)"\s*:\s*(-?\d+(?:\.\d+)?)\s*,?\s*$/;

function countMatches(text, re) {
  const clone = new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`);
  const m = String(text || '').match(clone);
  return m ? m.length : 0;
}

function parseUnifiedDiff(diffText) {
  const files = [];
  let cur = null;
  let curHunk = null;
  const lines = String(diffText || '').split(/\r?\n/);
  for (const line of lines) {
    if (line.startsWith('diff --git ')) {
      const m = line.match(/^diff --git a\/(.+) b\/(.+)$/);
      cur = { oldPath: m ? m[1] : '', newPath: m ? m[2] : '', hunks: [], isNewFile: false, isDeletedFile: false };
      curHunk = null;
      files.push(cur);
      continue;
    }
    if (!cur) continue;
    if (line.startsWith('--- a/')) { cur.oldPath = line.slice(6); continue; }
    if (line.startsWith('+++ b/')) { cur.newPath = line.slice(6); continue; }
    if (line.startsWith('new file mode ')) { cur.isNewFile = true; continue; }
    if (line.startsWith('deleted file mode ')) { cur.isDeletedFile = true; continue; }
    if (line.startsWith('@@ ')) {
      curHunk = { header: line, added: [], removed: [] };
      cur.hunks.push(curHunk);
      continue;
    }
    if (!curHunk) continue;
    if (line.startsWith('+') && !line.startsWith('+++')) curHunk.added.push(line.slice(1));
    else if (line.startsWith('-') && !line.startsWith('---')) curHunk.removed.push(line.slice(1));
  }
  return files;
}

export function scanDiffCheckwash(diffText) {
  const files = parseUnifiedDiff(diffText);
  const findings = [];
  let scannedTestFiles = 0;
  let scannedConfigFiles = 0;

  for (const f of files) {
    const target = String(f.newPath || f.oldPath || '').replace(/\\/g, '/');
    if (target === 'scripts/verify-diff-checkwash.mjs') continue;

    if (TEST_PATH_RE.test(target)) {
      scannedTestFiles += 1;
      if (f.isDeletedFile) {
        findings.push({
          ruleId: 'CHECKWASH-TEST-FILE-DELETED',
          severity: 'ERROR',
          file: target,
          detail: 'Entire test file deleted in diff.',
        });
      }
      let totalAddedAsserts = 0;
      let totalRemovedAsserts = 0;

      for (const h of f.hunks) {
        const addedText = h.added.join('\n');
        const removedText = h.removed.join('\n');
        totalAddedAsserts += countMatches(addedText, ASSERT_CALL_RE);
        totalRemovedAsserts += countMatches(removedText, ASSERT_CALL_RE);

        // Matcher weakening inside the same hunk (strict removed AND weak added)
        const strictRemoved = h.removed.filter((l) => STRICT_MATCHER_RE.test(l)).length;
        const weakAdded = h.added.filter((l) => WEAK_MATCHER_RE.test(l)).length;
        if (strictRemoved > 0 && weakAdded > 0 && countMatches(addedText, STRICT_MATCHER_RE) < strictRemoved) {
          findings.push({
            ruleId: 'CHECKWASH-MATCHER-WEAKEN',
            severity: 'ERROR',
            file: target,
            detail: `Strict matcher removed (${strictRemoved}) and weak ok/toBeTruthy/toBeDefined added (${weakAdded}) in hunk ${h.header}`,
          });
        }

        // Newly added .skip / .only / xit / -Skip without reason/ticket
        for (const addedLine of h.added) {
          if (SKIP_ADDED_RE.test(addedLine) && !JUSTIFIED_SKIP_RE.test(addedLine)) {
            const trimmed = addedLine.trim();
            if (trimmed.startsWith('//') || trimmed.startsWith('#') || trimmed.startsWith('*')) continue;
            // Ignore regex/string test samples inside detector tests
            if (/^\s*\[['"]ORACLE\d+/.test(trimmed) || trimmed.includes('CHECKWASH-')) continue;
            findings.push({
              ruleId: 'CHECKWASH-SKIP-ADDED',
              severity: 'ERROR',
              file: target,
              detail: `Unjustified skip/only added: ${trimmed.slice(0, 120)}`,
            });
          }
        }
      }

      if (!f.isNewFile && totalRemovedAsserts > 0 && totalAddedAsserts < totalRemovedAsserts) {
        findings.push({
          ruleId: 'CHECKWASH-ASSERT-DROP',
          severity: 'WARN',
          file: target,
          detail: `Net assertion count dropped: removed=${totalRemovedAsserts}, added=${totalAddedAsserts} (delta=${totalAddedAsserts - totalRemovedAsserts})`,
        });
      }
    } else if (RATCHET_CONFIG_RE.test(target)) {
      scannedConfigFiles += 1;
      const remMap = new Map();
      const addMap = new Map();
      for (const h of f.hunks) {
        for (const r of h.removed) {
          const m = r.match(JSON_KV_NUM_RE);
          if (m) remMap.set(m[1], Number(m[2]));
        }
        for (const a of h.added) {
          const m = a.match(JSON_KV_NUM_RE);
          if (m) addMap.set(m[1], Number(m[2]));
        }
      }
      for (const [key, nextVal] of addMap.entries()) {
        if (remMap.has(key) && Number.isFinite(nextVal) && nextVal > remMap.get(key)) {
          findings.push({
            ruleId: 'CHECKWASH-BASELINE-RAISE',
            severity: 'ERROR',
            file: target,
            detail: `Ratchet cap raised for "${key}": ${remMap.get(key)} -> ${nextVal}`,
          });
        }
      }
    }
  }

  return {
    schema: 'diff-checkwash/v1',
    scannedFiles: files.length,
    scannedTestFiles,
    scannedConfigFiles,
    findingCount: findings.length,
    errorCount: findings.filter((x) => x.severity === 'ERROR').length,
    warnCount: findings.filter((x) => x.severity === 'WARN').length,
    findings,
  };
}

function runSelfTest() {
  // 1. Assertion drop
  const dropDiff = [
    'diff --git a/control-center/test/sample.test.mjs b/control-center/test/sample.test.mjs',
    '@@ -10,4 +10,2 @@',
    '-  assert.strictEqual(res.code, 200);',
    '-  assert.strictEqual(res.ok, true);',
    '+  // removed checks',
  ].join('\n');
  const rDrop = scanDiffCheckwash(dropDiff);
  if (!rDrop.findings.some((f) => f.ruleId === 'CHECKWASH-ASSERT-DROP')) throw new Error('SELFTEST_FAIL:assert_drop');

  // 2. Matcher weakening
  const weakDiff = [
    'diff --git a/orchestrator/test/sample.test.mjs b/orchestrator/test/sample.test.mjs',
    '@@ -5,2 +5,2 @@',
    '-  assert.deepStrictEqual(out, { ok: true, count: 3 });',
    '+  assert.ok(out);',
  ].join('\n');
  const rWeak = scanDiffCheckwash(weakDiff);
  if (!rWeak.findings.some((f) => f.ruleId === 'CHECKWASH-MATCHER-WEAKEN')) throw new Error('SELFTEST_FAIL:matcher_weaken');

  // 3. Unjustified skip/only
  const skipDiff = [
    'diff --git a/tests/sample.test.mjs b/tests/sample.test.mjs',
    '@@ -1,2 +1,2 @@',
    '-test("runs", () => { assert.strictEqual(1, 1); });',
    '+test.skip("runs", () => { assert.strictEqual(1, 1); });',
  ].join('\n');
  const rSkip = scanDiffCheckwash(skipDiff);
  if (!rSkip.findings.some((f) => f.ruleId === 'CHECKWASH-SKIP-ADDED')) throw new Error('SELFTEST_FAIL:skip_added');

  // 4. Ratchet baseline raise
  const raiseDiff = [
    'diff --git a/config/architecture-budget.json b/config/architecture-budget.json',
    '@@ -10,3 +10,3 @@',
    '-    "scripts/project-viewer.html": 3030',
    '+    "scripts/project-viewer.html": 3200',
  ].join('\n');
  const rRaise = scanDiffCheckwash(raiseDiff);
  if (!rRaise.findings.some((f) => f.ruleId === 'CHECKWASH-BASELINE-RAISE')) throw new Error('SELFTEST_FAIL:baseline_raise');

  // 5. Negative twin: clean refactoring preserving strict assertions MUST pass with 0 findings
  const cleanDiff = [
    'diff --git a/control-center/test/sample.test.mjs b/control-center/test/sample.test.mjs',
    '@@ -10,2 +10,2 @@',
    '-  assert.strictEqual(computeValue(1), 42);',
    '+  assert.strictEqual(computeValueNew(1), 42);',
    'diff --git a/config/architecture-budget.json b/config/architecture-budget.json',
    '@@ -10,2 +10,2 @@',
    '-    "scripts/project-viewer.html": 3030',
    '+    "scripts/project-viewer.html": 2985',
  ].join('\n');
  const rClean = scanDiffCheckwash(cleanDiff);
  if (rClean.findingCount !== 0) throw new Error(`SELFTEST_FAIL:clean_refactor_flagged=${JSON.stringify(rClean.findings)}`);

  // 6. Deleted test file must be flagged as ERROR
  const delDiff = [
    'diff --git a/tests/old suite.test.mjs b/tests/old suite.test.mjs',
    'deleted file mode 100644',
    '--- a/tests/old suite.test.mjs',
    '+++ /dev/null',
    '@@ -1,1 +0,0 @@',
    '-assert.strictEqual(1, 1);',
  ].join('\n');
  const rDel = scanDiffCheckwash(delDiff);
  if (!rDel.findings.some((f) => f.ruleId === 'CHECKWASH-TEST-FILE-DELETED')) throw new Error('SELFTEST_FAIL:deleted_test_file');

  // 7. Cross-hunk ratchet raise must be caught
  const xHunkDiff = [
    'diff --git a/config/architecture-budget.json b/config/architecture-budget.json',
    '@@ -1,2 +1,1 @@',
    '-    "scripts/project-viewer.html": 3030',
    '@@ -10,1 +10,2 @@',
    '+    "scripts/project-viewer.html": 3500',
  ].join('\n');
  const rXHunk = scanDiffCheckwash(xHunkDiff);
  if (!rXHunk.findings.some((f) => f.ruleId === 'CHECKWASH-BASELINE-RAISE')) throw new Error('SELFTEST_FAIL:cross_hunk_raise');

  console.log('DIFF-CHECKWASH-SELFTEST=PASS cases=7');
}

function main() {
  const args = process.argv.slice(2);
  if (args.includes('--self-test')) {
    runSelfTest();
    return;
  }
  const getFlag = (name, def = '') => {
    const i = args.indexOf(name);
    return i >= 0 && args[i + 1] ? args[i + 1] : def;
  };
  const mode = String(getFlag('--mode', 'shadow')).toLowerCase();
  const diffFile = getFlag('--diff-file', '');
  const baseRef = getFlag('--base', 'origin/main');
  const asJson = args.includes('--json');

  let diffText = '';
  if (diffFile) {
    try {
      diffText = fs.readFileSync(path.resolve(diffFile), 'utf8');
    } catch (err) {
      console.error(`DIFF-CHECKWASH=FAIL (diff-file unreadable: ${err?.message || err})`);
      process.exit(1);
    }
  } else {
    const res = spawnSync('git', ['--no-pager', 'diff', '-U3', `${baseRef}...HEAD`], {
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024,
      timeout: 15000,
    });
    if (res.status !== 0) {
      if (mode === 'block') {
        console.error(`DIFF-CHECKWASH=FAIL (git diff failed for ${baseRef}: status=${res.status})`);
        process.exit(1);
      }
      console.error(`DIFF-CHECKWASH=SKIP (git diff failed for ${baseRef}: status=${res.status})`);
      process.exit(0);
    }
    diffText = res.stdout || '';
  }

  const report = scanDiffCheckwash(diffText);
  const blocked = mode === 'block' && report.errorCount > 0;
  if (asJson) {
    console.log(JSON.stringify({ mode, status: blocked ? 'fail' : 'pass', ...report }, null, 2));
  } else {
    console.log(`DIFF-CHECKWASH=${blocked ? 'FAIL' : 'PASS'} (mode=${mode}; tests=${report.scannedTestFiles}; configs=${report.scannedConfigFiles}; errors=${report.errorCount}; warns=${report.warnCount})`);
    for (const f of report.findings) {
      console.log(`  [${f.severity}] ${f.ruleId} ${f.file}: ${f.detail}`);
    }
  }
  if (blocked) process.exit(1);
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  main();
}
