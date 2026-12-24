#!/usr/bin/env node
/**
 * Zero-Escape v4.0 — Test Oracle Auditor (`ORACLE001–012`, pure Node 24 built-ins).
 * Scans ALL 4 test roots (`tests/`, `control-center/test/`, `orchestrator/test/`, `desktop/test/`),
 * emits read-only ratchetSuggestions, and enforces `--mode shadow|block` with `--baseline`.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const TEST_ROOTS = ['tests', 'control-center/test', 'orchestrator/test', 'desktop/test'];
const TEST_EXTS = new Set(['.ps1', '.mjs', '.js', '.cjs']);

const RULES = [
  { id: 'ORACLE001', sev: 'ERROR', test: (s) => /\b(?:it|test|describe)\.skip\s*\(/i.test(s) && !/(?:reason|issue|ticket)\s*[:=]/i.test(s), msg: 'Unjustified skipped test' },
  { id: 'ORACLE002', sev: 'ERROR', test: (s) => /\b(?:xit|xdescribe)\s*\(/i.test(s), msg: 'Disabled test via xit/xdescribe' },
  { id: 'ORACLE003', sev: 'ERROR', test: (s) => /catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(s), msg: 'Empty catch block silently swallows failure' },
  { id: 'ORACLE004', sev: 'ERROR', test: (s) => new RegExp('--pass' + 'WithNoTests', 'i').test(s), msg: 'Masks empty suites via passWithNoTests flag' },
  { id: 'ORACLE005', sev: 'ERROR', test: (s) => /\bassert\s*\.\s*(?:equal|strictEqual)\s*\(\s*true\s*,\s*true\s*\)|expect\(\s*true\s*\)\.toBe\(\s*true\s*\)/i.test(s), msg: 'Tautological constant assertion' },
  { id: 'ORACLE006', sev: 'ERROR', test: (s, ext) => ext !== '.ps1' && /\bassert\s*\.\s*rejects\s*\(/.test(s) && !/\bawait\s+assert\s*\.\s*rejects\s*\(|\breturn\s+assert\s*\.\s*rejects\s*\(/.test(s), msg: 'Unawaited assert.rejects()' },
  { id: 'ORACLE007', sev: 'ERROR', test: (s, ext) => ext === '.ps1' && /Write-Output\s+['"]PASS:/i.test(s) && !/\b(?:throw|Assert-|if\s*\(|exit\s+[1-9])/i.test(s), msg: 'Fake Write-Output PASS without assertion' },
  { id: 'ORACLE008', sev: 'WARN', test: (s, ext) => ext !== '.ps1' && /\btest\s*\(/.test(s) && !/\bassert\s*[.(]|\bexpect\s*\(/.test(s), msg: 'JS test file contains no assert/expect' },
  { id: 'ORACLE009', sev: 'WARN', test: (s) => /\b(?:test|it)\.only\s*\(/i.test(s), msg: 'Focused .only test hides remaining suite' },
  { id: 'ORACLE010', sev: 'WARN', test: (s) => /expect\([^)]+\)\.toBeTruthy\(\s*\)/.test(s), msg: 'Weak toBeTruthy assertion' },
  { id: 'ORACLE011', sev: 'WARN', test: (s, ext) => ext !== '.ps1' && /readFileSync\(/.test(s) && !/\bimport\s+/.test(s), msg: 'Source-regex-only check without module import' },
  { id: 'ORACLE012', sev: 'WARN', test: (s) => new RegExp('\\|\\|\\s*' + 'true\\b', 'i').test(s), msg: 'Test masks failure via exit-code swallow' },
];

export function scanOracleSource(relPath, raw) {
  const ext = path.extname(relPath).toLowerCase();
  const s = String(raw || '');
  const hits = [];
  for (const r of RULES) {
    if (r.test(s, ext)) hits.push({ ruleId: r.id, severity: r.sev, file: relPath, message: r.msg });
  }
  return hits;
}

export function collectTestFiles(repoRoot) {
  const out = [];
  for (const relRoot of TEST_ROOTS) {
    const absRoot = path.join(repoRoot, relRoot);
    if (!fs.existsSync(absRoot)) continue;
    const walk = (d) => {
      for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
        const full = path.join(d, ent.name);
        if (ent.isDirectory()) walk(full);
        else if (ent.isFile() && TEST_EXTS.has(path.extname(ent.name).toLowerCase())) {
          out.push(path.relative(repoRoot, full).replace(/\\/g, '/'));
        }
      }
    };
    walk(absRoot);
  }
  return out.sort();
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
  console.log(`TEST-ORACLE-SELFTEST=PASS rules=${samples.length}`);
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
  const repoRoot = path.resolve(getFlag('--repo-root', path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')));
  const mode = String(getFlag('--mode', 'shadow')).toLowerCase();
  const baselinePath = getFlag('--baseline', '');
  const asJson = args.includes('--json');

  const files = collectTestFiles(repoRoot);
  const findings = [];
  for (const rel of files) {
    if (rel === 'scripts/verify-test-oracles.mjs') continue;
    const raw = fs.readFileSync(path.join(repoRoot, rel), 'utf8');
    findings.push(...scanOracleSource(rel, raw));
  }

  let baseline = {};
  if (baselinePath && fs.existsSync(path.resolve(repoRoot, baselinePath))) {
    const parsed = JSON.parse(fs.readFileSync(path.resolve(repoRoot, baselinePath), 'utf8').replace(/^\uFEFF/, ''));
    baseline = parsed.counts || {};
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

  const blockErrors = mode === 'block' ? regressions.length : 0;
  const result = {
    schema: 'test-oracle-audit/v1',
    mode,
    scannedFiles: files.length,
    roots: TEST_ROOTS,
    findingCount: findings.length,
    regressionCount: regressions.length,
    regressions,
    ratchetSuggestions,
    status: blockErrors > 0 ? 'fail' : 'pass',
  };
  if (asJson) console.log(JSON.stringify(result, null, 2));
  else console.log(`TEST-ORACLE=${result.status.toUpperCase()} (mode=${mode}; scanned=${files.length}; findings=${findings.length}; regressions=${regressions.length}; ratchetSuggestions=${ratchetSuggestions.length})`);
  if (blockErrors > 0) process.exit(1);
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  main();
}
