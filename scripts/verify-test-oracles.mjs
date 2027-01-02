#!/usr/bin/env node
/**
 * Zero-Escape v4.0 — Test Oracle Auditor (`ORACLE001–012`, pure Node 24 built-ins).
 * Scans ALL 4 test roots (`tests/`, `control-center/test/`, `orchestrator/test/`, `desktop/test/`),
 * emits read-only ratchetSuggestions, and enforces `--mode shadow|block` with `--baseline`.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readJsonSafe, relPosix, walkRepoFiles } from './lib/gate-utils.mjs';

const TEST_ROOTS = ['tests', 'control-center/test', 'orchestrator/test', 'desktop/test'];
const TEST_EXTS = new Set(['.ps1', '.mjs', '.js', '.cjs']);

function countRegexMatches(text, re) {
  const clone = new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`);
  return [...String(text || '').matchAll(clone)].length;
}

function lineAt(text, index) {
  const start = text.lastIndexOf('\n', index - 1) + 1;
  let end = text.indexOf('\n', index);
  if (end === -1) end = text.length;
  return text.slice(start, end);
}

function countUnjustifiedSkippedTests(text) {
  const re = /\b(?:it|test|describe|t)\.skip\s*\(/gi;
  const justificationRe = /(?:reason|issue|ticket)\s*[:=]/i;
  let count = 0;
  for (const match of text.matchAll(re)) {
    const lineStart = text.lastIndexOf('\n', match.index - 1) + 1;
    const prevLineEnd = lineStart > 0 ? lineStart - 1 : 0;
    const prevLineStart = prevLineEnd > 0 ? text.lastIndexOf('\n', prevLineEnd - 1) + 1 : 0;
    const currentLine = lineAt(text, match.index);
    const prevLine = lineStart > 0 ? text.slice(prevLineStart, prevLineEnd) : '';
    if (justificationRe.test(currentLine) || justificationRe.test(prevLine)) continue;
    count += 1;
  }
  return count;
}

function countUnawaitedRejects(text, ext) {
  if (ext === '.ps1') return 0;
  const re = /\bassert\s*\.\s*rejects\s*\(/g;
  let count = 0;
  for (const match of text.matchAll(re)) {
    const prefix = text.slice(Math.max(0, match.index - 40), match.index);
    if (!/\b(?:await|return)\s+$/.test(prefix)) count += 1;
  }
  return count;
}

function hasLiveModuleOrExec(s) {
  return /(?:^|\n)\s*import\s+[\s\S]*?\bfrom\s+['"]\.\.?\//.test(s)
    || /\bimport\s*\(\s*['"]\.\.?\//.test(s)
    || /\bpathToFileURL\s*\(/.test(s)
    || /\brequire\s*\(\s*['"]\.\.?\//.test(s)
    || /\bvm\.runIn(?:New)?Context\s*\(/.test(s)
    || /\b(?:spawn|spawnSync|execFile|execFileSync)\s*\(/.test(s);
}

const RULES = [
  { id: 'ORACLE001', sev: 'ERROR', count: (s) => countUnjustifiedSkippedTests(s), msg: 'Unjustified skipped test' },
  { id: 'ORACLE002', sev: 'ERROR', count: (s) => countRegexMatches(s, /\b(?:xit|xdescribe)\s*\(/gi), msg: 'Disabled test via xit/xdescribe' },
  { id: 'ORACLE003', sev: 'ERROR', count: (s) => countRegexMatches(s, /catch\s*(?:\([^)]*\))?\s*\{\s*\}/g), msg: 'Empty catch block silently swallows failure' },
  { id: 'ORACLE004', sev: 'ERROR', count: (s) => countRegexMatches(s, new RegExp('--pass' + 'WithNoTests', 'gi')), msg: 'Masks empty suites via passWithNoTests flag' },
  { id: 'ORACLE005', sev: 'ERROR', count: (s) => countRegexMatches(s, /\bassert\s*\.\s*(?:equal|strictEqual)\s*\(\s*true\s*,\s*true\s*\)|expect\(\s*true\s*\)\.toBe\(\s*true\s*\)/gi), msg: 'Tautological constant assertion' },
  { id: 'ORACLE006', sev: 'ERROR', count: (s, ext) => countUnawaitedRejects(s, ext), msg: 'Unawaited assert.rejects()' },
  { id: 'ORACLE007', sev: 'ERROR', count: (s, ext) => (ext === '.ps1' && /Write-Output\s+['"]PASS:/i.test(s) && !/\b(?:throw|Assert-|if\s*\(|exit\s+[1-9])/i.test(s) ? 1 : 0), msg: 'Fake Write-Output PASS without assertion' },
  { id: 'ORACLE008', sev: 'WARN', count: (s, ext) => (ext !== '.ps1' && /\btest\s*\(/.test(s) && !/\bassert\s*[.(]|\bexpect\s*\(/.test(s) ? 1 : 0), msg: 'JS test file contains no assert/expect' },
  { id: 'ORACLE009', sev: 'WARN', count: (s) => countRegexMatches(s, /\b(?:test|it)\.only\s*\(/gi), msg: 'Focused .only test hides remaining suite' },
  { id: 'ORACLE010', sev: 'WARN', count: (s) => countRegexMatches(s, /expect\([^)]+\)\.toBeTruthy\(\s*\)/g), msg: 'Weak toBeTruthy assertion' },
  {
    id: 'ORACLE011',
    sev: 'WARN',
    count: (s, ext) => (
      ext !== '.ps1'
      && /readFileSync\(/.test(s)
      && !hasLiveModuleOrExec(s)
        ? 1 : 0
    ),
    msg: 'Source-regex-only check without module import or live execution',
  },
  { id: 'ORACLE012', sev: 'WARN', count: (s) => countRegexMatches(s, new RegExp('\\|\\|\\s*' + 'true\\b', 'gi')), msg: 'Test masks failure via exit-code swallow' },
];

export function scanOracleSource(relPath, raw) {
  const ext = path.extname(relPath).toLowerCase();
  const s = String(raw || '');
  const hits = [];
  for (const r of RULES) {
    const matches = Number(r.count(s, ext)) || 0;
    for (let i = 0; i < matches; i++) {
      hits.push({ ruleId: r.id, severity: r.sev, file: relPath, message: r.msg });
    }
  }
  return hits;
}

export function collectTestFiles(repoRoot) {
  const out = [];
  for (const relRoot of TEST_ROOTS) {
    const absRoot = path.join(repoRoot, relRoot);
    if (!fs.existsSync(absRoot)) continue;
    for (const full of walkRepoFiles(absRoot, (_p, n) => TEST_EXTS.has(path.extname(n).toLowerCase()), { skipDirs: new Set() })) {
      out.push(relPosix(repoRoot, full));
    }
  }
  return out.sort();
}

export function auditTestOracles({ repoRoot, mode = 'block', baselinePath = '' } = {}) {
  const normMode = String(mode || 'shadow').toLowerCase();
  const files = collectTestFiles(repoRoot);
  const findings = [];
  for (const rel of files) {
    if (rel === 'scripts/verify-test-oracles.mjs') continue;
    const raw = fs.readFileSync(path.join(repoRoot, rel), 'utf8');
    findings.push(...scanOracleSource(rel, raw));
  }

  let baseline = {};
  if (baselinePath && fs.existsSync(path.resolve(repoRoot, baselinePath))) {
    const parsed = readJsonSafe(path.resolve(repoRoot, baselinePath), {});
    baseline = parsed?.counts || {};
  }

  const countsByKey = {};
  for (const f of findings) {
    const k = `${f.file}::${f.ruleId}`;
    countsByKey[k] = (countsByKey[k] || 0) + 1;
  }
  const regressions = [];
  const ratchetSuggestions = [];
  for (const [k, cnt] of Object.entries(countsByKey)) {
    const allowed = Number(baseline[k] || 0);
    if (cnt > allowed) regressions.push({ key: k, count: cnt, allowed });
  }
  for (const [k, allowed] of Object.entries(baseline)) {
    const cnt = Number(countsByKey[k] || 0);
    if (cnt < Number(allowed)) ratchetSuggestions.push({ key: k, baseline: Number(allowed), current: cnt });
  }

  const blockErrors = normMode === 'block' ? regressions.length : 0;
  return {
    schema: 'test-oracle-audit/v1',
    mode: normMode,
    scannedFiles: files.length,
    roots: TEST_ROOTS,
    findingCount: findings.length,
    regressionCount: regressions.length,
    regressions,
    ratchetSuggestions,
    status: blockErrors > 0 ? 'fail' : 'pass',
  };
}

function runSelfTest() {
  const samples = [
    ['ORACLE001', 'a.test.mjs', "test.skip('x', () => {});"],
    ['ORACLE002', 'a.test.mjs', "xit('x', () => {});"],
    ['ORACLE003', 'a.test.mjs', "try { f(); } catch (e) {}"],
    ['ORACLE004', 'a.test.mjs', '// --pass' + 'WithNoTests'],
    ['ORACLE005', 'a.test.mjs', "assert.equal(true, true);"],
    ['ORACLE006', 'a.test.mjs', "test('x', async () => { assert.rejects(() => f()); });"],
    ['ORACLE007', 'a.ps1', "Write-Output 'PASS: fake'"],
    ['ORACLE008', 'a.test.mjs', "test('empty', () => {});"],
    ['ORACLE009', 'a.test.mjs', "test.only('focus', () => { assert.equal(1, 1); });"],
    ['ORACLE010', 'a.test.mjs', "expect(x).toBeTruthy();"],
    ['ORACLE011', 'a.test.mjs', "const s = fs.readFileSync('x');"],
    ['ORACLE012', 'a.test.mjs', "exec('npm test || " + "true');"],
  ];
  for (const [expected, file, src] of samples) {
    const ids = scanOracleSource(file, src).map((h) => h.ruleId);
    if (!ids.includes(expected)) {
      console.error(`ORACLE_SELFTEST_FAIL: expected ${expected}, got [${ids.join(',')}]`);
      process.exit(1);
    }
  }

  // Multi-hit counting: two empty catch blocks must yield two ORACLE003 findings (not one).
  const multiCatch = scanOracleSource('multi.test.mjs', "try { a(); } catch {}\ntry { b(); } catch (e) {}");
  const catchHits = multiCatch.filter((h) => h.ruleId === 'ORACLE003').length;
  if (catchHits !== 2) {
    throw new Error(`ORACLE_SELFTEST_FAIL: expected 2 ORACLE003 hits, got ${catchHits}`);
  }

  // Justified skip is ignored; multiple unjustified skips are all counted.
  const justifiedSkip = scanOracleSource('justified.test.mjs', "// ticket: T-123\ntest.skip('x', () => {});");
  if (justifiedSkip.some((h) => h.ruleId === 'ORACLE001')) {
    throw new Error('ORACLE_SELFTEST_FAIL: justified skip was flagged');
  }
  const doubleSkip = scanOracleSource('double.test.mjs', "test.skip('a', () => {});\ntest.skip('b', () => {});");
  const skipHits = doubleSkip.filter((h) => h.ruleId === 'ORACLE001').length;
  if (skipHits !== 2) {
    throw new Error(`ORACLE_SELFTEST_FAIL: expected 2 ORACLE001 hits, got ${skipHits}`);
  }
  // A single justified skip at the top must NOT exempt a later unjustified skip.
  const mixedSkip = scanOracleSource('mixed.test.mjs', "// ticket: T-123\ntest.skip('a', () => {});\nconst x = 1;\n\ntest.skip('b', () => {});");
  const mixedHits = mixedSkip.filter((h) => h.ruleId === 'ORACLE001').length;
  if (mixedHits !== 1) {
    throw new Error(`ORACLE_SELFTEST_FAIL: expected 1 ORACLE001 hit for mixed skip file, got ${mixedHits}`);
  }

  // ORACLE006 counts only unawaited assert.rejects calls.
  const awaitedRejects = scanOracleSource('awaited.test.mjs', "await assert.rejects(() => f());");
  if (awaitedRejects.some((h) => h.ruleId === 'ORACLE006')) {
    throw new Error('ORACLE_SELFTEST_FAIL: awaited assert.rejects was flagged');
  }

  // ORACLE011 recognizes vm.runInContext / vm.runInNewContext and local CJS require('./...') while still flagging pure readFileSync regex checks.
  const pureReadOnly = scanOracleSource('pure.test.cjs', "const fs = require('node:fs'); const s = fs.readFileSync('x');");
  if (!pureReadOnly.some((h) => h.ruleId === 'ORACLE011')) {
    throw new Error('ORACLE_SELFTEST_FAIL: pure readFileSync without import/vm was not flagged by ORACLE011');
  }
  const vmExecuted = scanOracleSource('vm.test.cjs', "const fs = require('node:fs'); const vm = require('node:vm'); const s = fs.readFileSync('x'); vm.runInContext(s, ctx);");
  if (vmExecuted.some((h) => h.ruleId === 'ORACLE011')) {
    throw new Error('ORACLE_SELFTEST_FAIL: vm.runInContext execution was falsely flagged by ORACLE011');
  }
  const localCjsReq = scanOracleSource('req.test.cjs', "const fs = require('node:fs'); const mod = require('./mod.cjs'); const s = fs.readFileSync('x');");
  if (localCjsReq.some((h) => h.ruleId === 'ORACLE011')) {
    throw new Error('ORACLE_SELFTEST_FAIL: local require(./...) was falsely flagged by ORACLE011');
  }
  // A3-011 adversarial GASS test: stdlib ESM imports (node:test / node:assert / node:fs) must NOT disable ORACLE011.
  const stdlibOnlyEsm = scanOracleSource(
    'fake.test.mjs',
    "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport fs from 'node:fs';\ntest('fake', () => { assert.ok(/foo/.test(fs.readFileSync('a.mjs', 'utf8'))); });",
  );
  if (!stdlibOnlyEsm.some((h) => h.ruleId === 'ORACLE011')) {
    throw new Error('ORACLE_SELFTEST_FAIL: A3-011 node:test import bypassed ORACLE011');
  }
  const relativeEsm = scanOracleSource('real.test.mjs', "import test from 'node:test';\nimport { x } from '../src/x.mjs';\nimport fs from 'node:fs';\nconst s = fs.readFileSync('a.mjs', 'utf8');");
  if (relativeEsm.some((h) => h.ruleId === 'ORACLE011')) {
    throw new Error('ORACLE_SELFTEST_FAIL: relative ESM import was falsely flagged by ORACLE011');
  }

  // Negative meta-test: 2 findings against baseline=1 must be a regression in --mode block.
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'test-oracle-meta-'));
  try {
    fs.mkdirSync(path.join(tmp, 'tests'), { recursive: true });
    fs.mkdirSync(path.join(tmp, 'config'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'tests', 'regression.test.mjs'), "try { a(); } catch {}\ntry { b(); } catch {}\n", 'utf8');
    fs.writeFileSync(path.join(tmp, 'config', 'baseline.json'), JSON.stringify({
      counts: { 'tests/regression.test.mjs::ORACLE003': 1 },
    }), 'utf8');
    const negative = auditTestOracles({ repoRoot: tmp, mode: 'block', baselinePath: 'config/baseline.json' });
    if (negative.regressionCount !== 1 || negative.status !== 'fail') {
      throw new Error(`ORACLE_SELFTEST_FAIL: negative meta-test status=${negative.status} regressions=${negative.regressionCount}`);
    }
    const shadow = auditTestOracles({ repoRoot: tmp, mode: 'shadow', baselinePath: 'config/baseline.json' });
    if (shadow.status !== 'pass') {
      throw new Error(`ORACLE_SELFTEST_FAIL: shadow meta-test status=${shadow.status}`);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  console.log(`TEST-ORACLE-SELFTEST=PASS rules=${samples.length} multiHit=2 negative=block_fail`);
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
  const tSkipHits = scanOracleSource('tskip.test.mjs', "t.skip('flaky');").filter((h) => h.ruleId === 'ORACLE001').length;
  if (tSkipHits !== 1) {
    throw new Error(`ORACLE_SELFTEST_FAIL: expected 1 ORACLE001 hit for t.skip, got ${tSkipHits}`);
  }
  const repoRoot = path.resolve(getFlag('--repo-root', path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')));
  const mode = String(getFlag('--mode', 'block')).toLowerCase();
  const baselinePath = getFlag('--baseline', '');
  const asJson = args.includes('--json');

  const result = auditTestOracles({ repoRoot, mode, baselinePath });
  if (asJson) console.log(JSON.stringify(result, null, 2));
  else console.log(`TEST-ORACLE=${result.status.toUpperCase()} (mode=${result.mode}; scanned=${result.scannedFiles}; findings=${result.findingCount}; regressions=${result.regressionCount}; ratchetSuggestions=${result.ratchetSuggestions.length})`);
  if (result.status === 'fail') process.exit(1);
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  main();
}
