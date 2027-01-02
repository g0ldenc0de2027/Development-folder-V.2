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
const RATCHET_CONFIG_RE = /^config\/(?:test-oracle-baseline|gate-policy|architecture-budget|remediation-debt-register|shelfware-baseline)\.json$/i;
const SUBTRACTION_RULE_CODE_RE = /\.(?:mjs|js|cjs|ps1|psm1|html|css)$/i;
const SUBTRACTION_RULE_EXCLUDED_RE = /^(?:tests|control-center\/test|orchestrator\/test|desktop\/test|docs|tasks|config)\//i;
const SUBTRACTION_RULE_LOC_THRESHOLD = 1100;

const ASSERT_CALL_RE = /\b(?:assert\s*\.\s*(?:equal|strictEqual|deepEqual|deepStrictEqual|notEqual|notStrictEqual|throws|rejects|match|doesNotMatch|ok|fail)|expect\s*\([^)]*\)\s*\.\s*(?:toBe|toEqual|toStrictEqual|toContain|toMatch|toThrow|toBeTruthy|toBeDefined|toBeNull|toBeGreaterThan|toBeLessThan)|Assert-|Should\s+-)\b/g;
const STRICT_MATCHER_RE = /\b(?:assert\s*\.\s*(?:strictEqual|deepStrictEqual|deepEqual|equal|rejects|throws|match)|expect\s*\([^)]*\)\s*\.\s*(?:toStrictEqual|toEqual|toBe|toMatch|toThrow))\b/;
const WEAK_MATCHER_RE = /\b(?:assert\s*\.\s*ok|expect\s*\([^)]*\)\s*\.\s*(?:toBeTruthy|toBeDefined))\s*\(/;
const SKIP_ADDED_RE = /\b(?:it|test|describe|t)\.(?:skip|only)\s*\(|\b(?:xit|xdescribe)\s*\(|-Skip\b/i;
const JUSTIFIED_SKIP_RE = /(?:reason|issue|ticket|T-\d{3,})\s*[:=]/i;
const JSON_KV_NUM_RE = /^\s*"([^"]+)"\s*:\s*(-?\d+(?:\.\d+)?)\s*,?\s*$/;

function countMatches(text, re) {
  const clone = new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`);
  const m = String(text || '').match(clone);
  return m ? m.length : 0;
}

function unquoteGitPath(raw) {
  const value = String(raw || '').trim();
  if (!(value.length >= 2 && value.startsWith('"') && value.endsWith('"'))) return value;
  const body = value.slice(1, -1);
  const bytes = [];
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (ch !== '\\') {
      bytes.push(...Buffer.from(ch, 'utf8'));
      continue;
    }
    const next = body[++i];
    if (next === undefined) break;
    if (next === 'n') bytes.push(0x0a);
    else if (next === 't') bytes.push(0x09);
    else if (next === 'r') bytes.push(0x0d);
    else if (next === '"') bytes.push(0x22);
    else if (next === '\\') bytes.push(0x5c);
    else if (next >= '0' && next <= '7') {
      let octal = next;
      for (let k = 0; k < 2 && i + 1 < body.length && body[i + 1] >= '0' && body[i + 1] <= '7'; k++) {
        octal += body[++i];
      }
      bytes.push(parseInt(octal, 8));
    } else {
      bytes.push(...Buffer.from(next, 'utf8'));
    }
  }
  return Buffer.from(bytes).toString('utf8');
}

function findClosingQuote(text, start) {
  for (let i = start + 1; i < text.length; i++) {
    if (text[i] === '\\') { i += 1; continue; }
    if (text[i] === '"') return i;
  }
  return -1;
}

function parseDiffGitPaths(line) {
  const rest = line.slice('diff --git '.length);
  let oldRaw = '';
  let newRaw = '';
  if (rest.startsWith('"')) {
    const end = findClosingQuote(rest, 0);
    if (end > 0) {
      oldRaw = rest.slice(0, end + 1);
      const remainder = rest.slice(end + 1).replace(/^ +/, '');
      if (remainder.startsWith('"')) {
        const end2 = findClosingQuote(remainder, 0);
        newRaw = end2 > 0 ? remainder.slice(0, end2 + 1) : remainder;
      } else {
        newRaw = remainder;
      }
    }
  } else {
    const mid = Math.floor(rest.length / 2);
    if (rest.startsWith('a/') && rest[mid] === ' ' && rest.slice(mid + 1).startsWith('b/') && rest.slice(2, mid) === rest.slice(mid + 3)) {
      oldRaw = rest.slice(0, mid);
      newRaw = rest.slice(mid + 1);
    } else {
      const m = rest.match(/^a\/(.+?) b\/(.+)$/);
      if (m) {
        oldRaw = `a/${m[1]}`;
        newRaw = `b/${m[2]}`;
      }
    }
  }
  const clean = (raw, prefix) => {
    const pathValue = unquoteGitPath(raw).replace(/\\/g, '/');
    return pathValue.startsWith(prefix) ? pathValue.slice(prefix.length) : pathValue;
  };
  return { oldPath: clean(oldRaw, 'a/'), newPath: clean(newRaw, 'b/') };
}

function parseUnifiedDiff(diffText) {
  const files = [];
  let cur = null;
  let curHunk = null;
  const lines = String(diffText || '').split(/\r?\n/);
  for (const line of lines) {
    if (line.startsWith('diff --git ')) {
      const { oldPath, newPath } = parseDiffGitPaths(line);
      cur = { oldPath, newPath, hunks: [], isNewFile: false, isDeletedFile: false };
      curHunk = null;
      files.push(cur);
      continue;
    }
    if (!cur) continue;
    if (!curHunk && line.startsWith('--- ')) {
      const raw = unquoteGitPath(line.slice(4)).replace(/\\/g, '/');
      if (raw !== '/dev/null') cur.oldPath = raw.startsWith('a/') ? raw.slice(2) : raw;
      continue;
    }
    if (!curHunk && line.startsWith('+++ ')) {
      const raw = unquoteGitPath(line.slice(4)).replace(/\\/g, '/');
      if (raw !== '/dev/null') cur.newPath = raw.startsWith('b/') ? raw.slice(2) : raw;
      continue;
    }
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

function readDebtRegisterAtBase(repoRoot, baseRef) {
  if (!repoRoot || !baseRef) return null;
  const res = spawnSync('git', ['--no-pager', '-C', repoRoot, 'show', `${baseRef}:config/remediation-debt-register.json`], {
    encoding: 'utf8',
    timeout: 5000,
    windowsHide: true,
  });
  if (res.status !== 0 || !res.stdout) return null;
  try { return JSON.parse(res.stdout); } catch { return null; }
}

export function compareDebtRegisterSnapshots(baseJson, headJson, file = 'config/remediation-debt-register.json') {
  const findings = [];
  if (!headJson || typeof headJson !== 'object' || !Array.isArray(headJson.entries)) {
    findings.push({ ruleId: 'CHECKWASH-BASELINE-RAISE', severity: 'ERROR', file, detail: 'Malformed HEAD remediation-debt-register.json (entries must be an array)' });
    return findings;
  }
  if (!baseJson || typeof baseJson !== 'object' || !Array.isArray(baseJson.entries)) {
    return findings;
  }
  if (Number.isFinite(headJson.maxEntries) && Number.isFinite(baseJson.maxEntries) && headJson.maxEntries > baseJson.maxEntries) {
    findings.push({ ruleId: 'CHECKWASH-BASELINE-RAISE', severity: 'ERROR', file, detail: `Ratchet cap raised for "maxEntries": ${baseJson.maxEntries} -> ${headJson.maxEntries}` });
  }
  if (Number.isFinite(headJson.maxTestOnlyUnreferencedExports) && Number.isFinite(baseJson.maxTestOnlyUnreferencedExports) && headJson.maxTestOnlyUnreferencedExports > baseJson.maxTestOnlyUnreferencedExports) {
    findings.push({ ruleId: 'CHECKWASH-BASELINE-RAISE', severity: 'ERROR', file, detail: `Ratchet cap raised for "maxTestOnlyUnreferencedExports": ${baseJson.maxTestOnlyUnreferencedExports} -> ${headJson.maxTestOnlyUnreferencedExports}` });
  }
  const baseById = new Map(baseJson.entries.map((e) => [e?.id, e]));
  for (const e of headJson.entries) {
    const id = e?.id;
    const prev = baseById.get(id);
    if (!prev) {
      findings.push({ ruleId: 'CHECKWASH-DEBT-ADDED', severity: 'ERROR', file, detail: `New debt entry forbidden in strictly decreasing register: "${id}"` });
      continue;
    }
    if (prev.ruleId !== e.ruleId || prev.file !== e.file || prev.code !== e.code || prev.impId !== e.impId) {
      findings.push({
        ruleId: 'CHECKWASH-DEBT-ADDED',
        severity: 'ERROR',
        file,
        detail: `Debt entry "${id}" identity mutated (immutable waiver): (${prev.ruleId}|${prev.file}|${prev.code}|${prev.impId}) -> (${e.ruleId}|${e.file}|${e.code}|${e.impId})`,
      });
    }
    if (Number.isFinite(prev.floorKillRatePct)) {
      if (!Number.isFinite(e.floorKillRatePct) || e.floorKillRatePct < prev.floorKillRatePct) {
        findings.push({
          ruleId: 'CHECKWASH-BASELINE-RAISE',
          severity: 'ERROR',
          file,
          detail: `Mutation floor ratchet lowered or deleted for "${id}": ${prev.floorKillRatePct}% -> ${e.floorKillRatePct}`,
        });
      }
    }
  }
  return findings;
}

export function scanDiffCheckwash(diffText, { repoRoot = '', baseRef = '', subtractionThreshold = SUBTRACTION_RULE_LOC_THRESHOLD } = {}) {
  const files = parseUnifiedDiff(diffText);
  const findings = [];
  let scannedTestFiles = 0;
  let scannedConfigFiles = 0;
  let scannedLargeFiles = 0;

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
          severity: 'ERROR',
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
        } else if (
          !remMap.has(key)
          && Number.isFinite(nextVal)
          && nextVal > 0
          && key !== 'schemaVersion'
          && !/^(?:target|min)/i.test(key)
        ) {
          findings.push({
            ruleId: 'CHECKWASH-BASELINE-RAISE',
            severity: 'ERROR',
            file: target,
            detail: `New non-zero ratchet baseline entry added for "${key}": ${nextVal}`,
          });
        }
      }
      if (!f.isNewFile && /remediation-debt-register\.json$/i.test(target)) {
        const baseSnap = repoRoot && baseRef ? readDebtRegisterAtBase(repoRoot, baseRef) : null;
        const headAbs = repoRoot ? path.resolve(repoRoot, target) : '';
        let headSnap = null;
        if (headAbs && fs.existsSync(headAbs)) {
          try { headSnap = JSON.parse(fs.readFileSync(headAbs, 'utf8')); } catch { headSnap = null; }
        }
        if (baseSnap && headSnap) {
          findings.push(...compareDebtRegisterSnapshots(baseSnap, headSnap, target));
        } else {
          const addedIds = new Set();
          const removedIds = new Set();
          const remFloors = new Map();
          const addFloors = new Map();
          const multilineFloorRe = /"id"\s*:\s*"(DEBT-[A-Za-z0-9_-]+)"[\s\S]{0,400}?"floorKillRatePct"\s*:\s*(-?\d+(?:\.\d+)?)/g;
          for (const h of f.hunks) {
            const remJoined = h.removed.join('\n');
            const addJoined = h.added.join('\n');
            for (const m of remJoined.matchAll(multilineFloorRe)) remFloors.set(m[1], Number(m[2]));
            for (const m of addJoined.matchAll(multilineFloorRe)) addFloors.set(m[1], Number(m[2]));
            for (const r of h.removed) {
              const m = r.match(/"id"\s*:\s*"(DEBT-[A-Za-z0-9_-]+)"/);
              if (m) removedIds.add(m[1]);
            }
            for (const a of h.added) {
              const m = a.match(/"id"\s*:\s*"(DEBT-[A-Za-z0-9_-]+)"/);
              if (m) addedIds.add(m[1]);
            }
          }
          for (const id of addedIds) {
            if (!removedIds.has(id)) {
              findings.push({
                ruleId: 'CHECKWASH-DEBT-ADDED',
                severity: 'ERROR',
                file: target,
                detail: `New debt entry forbidden in strictly decreasing register: "${id}"`,
              });
            }
          }
          for (const [id, nextFloor] of addFloors.entries()) {
            if (remFloors.has(id) && Number.isFinite(nextFloor) && nextFloor < remFloors.get(id)) {
              findings.push({
                ruleId: 'CHECKWASH-BASELINE-RAISE',
                severity: 'ERROR',
                file: target,
                detail: `Mutation floor ratchet lowered for "${id}": ${remFloors.get(id)}% -> ${nextFloor}%`,
              });
            }
          }
        }
      }
    } else if (
      repoRoot
      && !f.isNewFile
      && !f.isDeletedFile
      && SUBTRACTION_RULE_CODE_RE.test(target)
      && !SUBTRACTION_RULE_EXCLUDED_RE.test(target)
    ) {
      const absTarget = path.resolve(repoRoot, target);
      if (fs.existsSync(absTarget) && fs.statSync(absTarget).isFile()) {
        const currentLoc = fs.readFileSync(absTarget, 'utf8').replace(/\r?\n$/, '').split(/\r?\n/).length;
        const addedLines = f.hunks.reduce((s, h) => s + h.added.length, 0);
        const removedLines = f.hunks.reduce((s, h) => s + h.removed.length, 0);
        const baseLoc = currentLoc - addedLines + removedLines;
        if (Math.max(currentLoc, baseLoc) > subtractionThreshold) {
          scannedLargeFiles += 1;
          if (addedLines > removedLines) {
            findings.push({
              ruleId: 'CHECKWASH-SUBTRACTION-RULE',
              severity: 'ERROR',
              file: target,
              detail: `Subtraction Rule violated on >${subtractionThreshold} LOC file (base=${baseLoc}, current=${currentLoc}, delta=+${addedLines - removedLines}). Shrink LOC or extract to a clean module.`,
            });
          }
        }
      }
    }
  }

  return {
    schema: 'diff-checkwash/v1',
    scannedFiles: files.length,
    scannedTestFiles,
    scannedConfigFiles,
    scannedLargeFiles,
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
  const dropFinding = rDrop.findings.find((f) => f.ruleId === 'CHECKWASH-ASSERT-DROP');
  if (!dropFinding) throw new Error('SELFTEST_FAIL:assert_drop');
  if (dropFinding.severity !== 'ERROR') throw new Error(`SELFTEST_FAIL:assert_drop_severity=${dropFinding.severity}`);
  if (rDrop.errorCount < 1) throw new Error('SELFTEST_FAIL:assert_drop_not_counted_as_error');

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

  // 8. quoted Cyrillic path must be unquoted and matched by TEST_PATH_RE
  const cyrEscaped = 'tests/\\321\\202\\320\\265\\321\\201\\321\\202.test.mjs';
  const cyrPath = 'tests/тест.test.mjs';
  const cyrDiff = [
    `diff --git "a/${cyrEscaped}" "b/${cyrEscaped}"`,
    `--- "a/${cyrEscaped}"`,
    `+++ "b/${cyrEscaped}"`,
    '@@ -1,3 +1,1 @@',
    '-  assert.strictEqual(a, 1);',
    '-  assert.strictEqual(b, 2);',
    '+  // removed checks',
  ].join('\n');
  const rCyr = scanDiffCheckwash(cyrDiff);
  if (rCyr.scannedTestFiles !== 1) {
    throw new Error(`SELFTEST_FAIL:cyrillic_path_not_matched scannedTestFiles=${rCyr.scannedTestFiles}`);
  }
  const cyrDrop = rCyr.findings.find((f) => f.ruleId === 'CHECKWASH-ASSERT-DROP' && f.file === cyrPath);
  if (!cyrDrop || cyrDrop.severity !== 'ERROR') {
    throw new Error(`SELFTEST_FAIL:cyrillic_assert_drop=${JSON.stringify(rCyr.findings)}`);
  }

  // 9. remediation-debt-register.json forbids adding new DEBT-* entries, raising maxEntries, or lowering floorKillRatePct
  const debtDiff = [
    'diff --git a/config/remediation-debt-register.json b/config/remediation-debt-register.json',
    '@@ -5,3 +5,4 @@',
    '-  "maxEntries": 36,',
    '+  "maxEntries": 37,',
    '-    { "id": "DEBT-039", "ruleId": "IMM-13", "floorKillRatePct": 25 },',
    '+    { "id": "DEBT-039", "ruleId": "IMM-13", "floorKillRatePct": 10 },',
    '+    { "id": "DEBT-099", "ruleId": "IMM-10" }',
  ].join('\n');
  const rDebt = scanDiffCheckwash(debtDiff);
  const raiseHits = rDebt.findings.filter((f) => f.ruleId === 'CHECKWASH-BASELINE-RAISE');
  if (raiseHits.length < 2) {
    throw new Error(`SELFTEST_FAIL:debt_ratchet_weakening=${JSON.stringify(rDebt.findings)}`);
  }
  if (!rDebt.findings.some((f) => f.ruleId === 'CHECKWASH-DEBT-ADDED')) {
    throw new Error('SELFTEST_FAIL:debt_entry_added');
  }

  // 10. Subtraction Rule blocks net line growth in >1100 LOC files and allows shrinking edits
  const tmpSub = fs.mkdtempSync(path.join(process.env.TEMP || process.env.TMPDIR || '.', 'df-cw-sub-'));
  try {
    const bigRel = 'scripts/big-sample.mjs';
    const bigAbs = path.join(tmpSub, bigRel);
    fs.mkdirSync(path.dirname(bigAbs), { recursive: true });
    fs.writeFileSync(bigAbs, Array.from({ length: 1120 }, (_, i) => `export const v${i} = ${i};`).join('\n') + '\n', 'utf8');
    const growDiff = [
      `diff --git a/${bigRel} b/${bigRel}`,
      '@@ -10,1 +10,3 @@',
      '+const extra1 = 1;',
      '+const extra2 = 2;',
    ].join('\n');
    const rGrow = scanDiffCheckwash(growDiff, { repoRoot: tmpSub });
    if (!rGrow.findings.some((f) => f.ruleId === 'CHECKWASH-SUBTRACTION-RULE')) {
      throw new Error('SELFTEST_FAIL:subtraction_rule_grow');
    }
    const shrinkDiff = [
      `diff --git a/${bigRel} b/${bigRel}`,
      '@@ -10,3 +10,1 @@',
      '-const old1 = 1;',
      '-const old2 = 2;',
    ].join('\n');
    const rShrink = scanDiffCheckwash(shrinkDiff, { repoRoot: tmpSub });
    if (rShrink.findings.length !== 0) {
      throw new Error(`SELFTEST_FAIL:subtraction_rule_shrink=${JSON.stringify(rShrink.findings)}`);
    }
  } finally {
    fs.rmSync(tmpSub, { recursive: true, force: true });
  }

  const snapBase = { maxEntries: 2, entries: [
    { id: 'DEBT-001', ruleId: 'IMM-10', file: 'a.mjs', code: 'CMD_SLASH_C', impId: 'IMP-0342' },
    { id: 'DEBT-039', ruleId: 'IMM-13', file: 'b.mjs', code: 'MUTATION_BELOW_75', impId: 'IMP-0339', floorKillRatePct: 20 },
  ] };
  const snapMutated = { maxEntries: 2, entries: [
    { id: 'DEBT-001', ruleId: 'IMM-10', file: 'OTHER.mjs', code: 'CMD_SLASH_C', impId: 'IMP-0342' },
    { id: 'DEBT-039', ruleId: 'IMM-13', file: 'b.mjs', code: 'MUTATION_BELOW_75', impId: 'IMP-0339' },
  ] };
  const snapFindings = compareDebtRegisterSnapshots(snapBase, snapMutated);
  if (!snapFindings.some((f) => f.ruleId === 'CHECKWASH-DEBT-ADDED') || !snapFindings.some((f) => f.ruleId === 'CHECKWASH-BASELINE-RAISE')) {
    throw new Error(`SELFTEST_FAIL:debt_snapshot_immutability=${JSON.stringify(snapFindings)}`);
  }

  // A3-012: new non-zero key in ANY of the 5 ratchet configs must trigger CHECKWASH-BASELINE-RAISE.
  for (const cfgFile of ['config/shelfware-baseline.json', 'config/architecture-budget.json']) {
    const newKeyDiff = [
      `diff --git a/${cfgFile} b/${cfgFile}`,
      '@@ -2,2 +2,3 @@',
      '+  "maxExtraLoophole": 5,',
    ].join('\n');
    const rNew = scanDiffCheckwash(newKeyDiff);
    if (!rNew.findings.some((f) => f.ruleId === 'CHECKWASH-BASELINE-RAISE')) {
      throw new Error(`SELFTEST_FAIL:a3_012_new_key_not_caught:${cfgFile}`);
    }
  }

  // A3-040: multiline pretty-printed floorKillRatePct drop must trigger CHECKWASH-BASELINE-RAISE.
  const multiFloorDiff = [
    'diff --git a/config/remediation-debt-register.json b/config/remediation-debt-register.json',
    '@@ -10,4 +10,4 @@',
    '-    {',
    '-      "id": "DEBT-042",',
    '-      "ruleId": "IMM-13",',
    '-      "floorKillRatePct": 40',
    '-    },',
    '+    {',
    '+      "id": "DEBT-042",',
    '+      "ruleId": "IMM-13",',
    '+      "floorKillRatePct": 20',
    '+    },',
  ].join('\n');
  const rMultiFloor = scanDiffCheckwash(multiFloorDiff);
  if (!rMultiFloor.findings.some((f) => f.ruleId === 'CHECKWASH-BASELINE-RAISE')) {
    throw new Error(`SELFTEST_FAIL:a3_040_multiline_floor=${JSON.stringify(rMultiFloor.findings)}`);
  }

  console.log('DIFF-CHECKWASH-SELFTEST=PASS cases=13');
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
  const repoRoot = getFlag('--repo-root', '');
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
    const res = spawnSync('git', ['--no-pager', '-c', 'core.quotepath=false', 'diff', '-U3', `${baseRef}...HEAD`], {
      cwd: repoRoot ? path.resolve(repoRoot) : process.cwd(),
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

  const report = scanDiffCheckwash(diffText, { repoRoot: repoRoot ? path.resolve(repoRoot) : '', baseRef });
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
