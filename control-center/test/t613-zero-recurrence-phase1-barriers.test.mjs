import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const REPO_ROOT = process.env.DF_CONTROL_V2_ROOT
  ? path.resolve(process.env.DF_CONTROL_V2_ROOT)
  : path.resolve(import.meta.dirname, '..', '..');

const { scanDefectImmunity } = await import(pathToFileURL(path.join(REPO_ROOT, 'scripts', 'df-defect-immunity.mjs')).href);
const { scanOracleSource } = await import(pathToFileURL(path.join(REPO_ROOT, 'scripts', 'verify-test-oracles.mjs')).href);
const { scanDiffCheckwash } = await import(pathToFileURL(path.join(REPO_ROOT, 'scripts', 'verify-diff-checkwash.mjs')).href);
const { runOrchCanaryCommand } = await import(pathToFileURL(path.join(REPO_ROOT, 'orchestrator', 'src', 'runtime', 'canary.mjs')).href);
const { runCli: runOrchCli } = await import(pathToFileURL(path.join(REPO_ROOT, 'orchestrator', 'src', 'cli.mjs')).href);
const { runDesktopUiLiveCanary } = await import(pathToFileURL(path.join(REPO_ROOT, 'scripts', 'verify-desktop-ui-live-canary.mjs')).href);

test('T-613 IMM-01..13: repo passes with debt register and zero unwaived findings', () => {
  const rep = scanDefectImmunity({ repoRoot: REPO_ROOT, activeTask: 'T-613' });
  assert.equal(rep.schema, 'df-defect-immunity/v2');
  assert.equal(rep.rulesChecked, 13);
  assert.equal(rep.status, 'pass', JSON.stringify(rep.findings, null, 2));
  assert.equal(rep.findingCount, 0);
  assert.equal(rep.waivedDebtCount, 0, 'Wave R2 closed all pre-existing remediation debt (expected 0 waived findings)');
});

test('T-613 IMM-08..13: rejects injected violations when not in debt register', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'df-t613-imm-'));
  try {
    const w = (rel, body) => {
      const full = path.join(tmp, rel);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, body, 'utf8');
    };
    w('control-center/test/bad-handler.test.mjs', `const r = await tool.${'han' + 'dler'}({ x: 1 });\n`);
    w('control-center/src/modules/spec-gate-security.mjs', "export function runExecutionIntentAdmission() { return { taskId: 'T-PROBE', ok: true, code: 'NOT_INITIALIZED' }; }\n");
    w('orchestrator/src/runtime/cli-subcommands-extra.mjs', "const probeKey = 'k'; const p = go(); p.catch(() => {}); const ok = Boolean(p);\n");
    w('orchestrator/src/runtime/bad-sec.mjs', "const a = 'Add-Type -TypeDefinition \"class A {}\"';\nconst b = 'lpEnvironment = IntPtr.Zero';\nexec('cmd /c dir');\n");
    w('control-center/src/ui/bad.html', "<meta http-equiv=\"Content-Security-Policy\" content=\"script-src 'unsafe-inline'\" />");
    w('control-center/package.json', JSON.stringify({ scripts: { 'ds:audit': 'node validate.mjs', test: 'node --test' } }));
    w('config/shelfware-baseline.json', JSON.stringify({ maxAllowedTestOnlyUnreferencedExports: 99 }));
    w('scripts/quality-gate.ps1', "Write-Output 'QUALITY-GATE=PASS-PARTIAL'\n");
    w('scripts/verify-targeted-mutation.mjs', 'const MIN_KILL_RATE_PCT = 40;\n');

    const rep = scanDefectImmunity({ repoRoot: tmp, useDebtRegister: false });
    const hitRules = new Set(rep.findings.map((f) => f.ruleId));
    for (const r of ['IMM-08', 'IMM-09', 'IMM-10', 'IMM-11', 'IMM-12', 'IMM-13']) {
      assert.ok(hitRules.has(r), `Expected ${r} to fire, got [${[...hitRules].join(',')}]`);
    }
    assert.equal(rep.status, 'fail');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  }
});

test('T-613 IMM-12: ORACLE011 recognizes vm.runInContext and local CJS require while flagging pure readFileSync', () => {
  const bad = scanOracleSource('bad.cjs', "const fs = require('node:fs'); const txt = fs.readFileSync('a.html', 'utf8');");
  assert.ok(bad.some((h) => h.ruleId === 'ORACLE011'));

  const vmOk = scanOracleSource('vm.cjs', "const fs = require('node:fs'); const vm = require('node:vm'); const src = fs.readFileSync('a.html', 'utf8'); vm.runInContext(src, ctx);");
  assert.equal(vmOk.some((h) => h.ruleId === 'ORACLE011'), false);

  const reqOk = scanOracleSource('req.cjs', "const fs = require('node:fs'); const mod = require('./helper.cjs'); const src = fs.readFileSync('a.html', 'utf8');");
  assert.equal(reqOk.some((h) => h.ruleId === 'ORACLE011'), false);
});

test('T-613 checkwash: blocks new DEBT-* entries, maxEntries raise, floorKillRatePct drop, and >1100 LOC growth', () => {
  const debtDiff = [
    'diff --git a/config/remediation-debt-register.json b/config/remediation-debt-register.json',
    '@@ -1,4 +1,5 @@',
    '-  "maxEntries": 40,',
    '+  "maxEntries": 41,',
    '-    { "id": "DEBT-039", "ruleId": "IMM-13", "floorKillRatePct": 30 },',
    '+    { "id": "DEBT-039", "ruleId": "IMM-13", "floorKillRatePct": 15 },',
    '+    { "id": "DEBT-999", "ruleId": "IMM-10" }',
  ].join('\n');
  const dRep = scanDiffCheckwash(debtDiff);
  assert.ok(dRep.findings.some((f) => f.ruleId === 'CHECKWASH-DEBT-ADDED'));
  assert.equal(dRep.findings.filter((f) => f.ruleId === 'CHECKWASH-BASELINE-RAISE').length, 2);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'df-t613-sub-'));
  try {
    const rel = 'scripts/large-file.mjs';
    const abs = path.join(tmp, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, Array.from({ length: 1150 }, (_, i) => `export const n${i} = ${i};`).join('\n') + '\n', 'utf8');
    const grow = scanDiffCheckwash([`diff --git a/${rel} b/${rel}`, '@@ -1,1 +1,2 @@', '+export const extra = 1;'].join('\n'), { repoRoot: tmp });
    assert.ok(grow.findings.some((f) => f.ruleId === 'CHECKWASH-SUBTRACTION-RULE'));
    const shrink = scanDiffCheckwash([`diff --git a/${rel} b/${rel}`, '@@ -1,2 +1,1 @@', '-export const n0 = 0;'].join('\n'), { repoRoot: tmp });
    assert.equal(shrink.findingCount, 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  }
});

test('T-613 live canaries: df orch canary passes E2E and Desktop+UI canary separates known debt from --strict failure', async () => {
  const orch = await runOrchCanaryCommand({ repoRoot: REPO_ROOT });
  assert.equal(orch.ok, true);
  assert.ok(orch.tasksCount >= 1);
  assert.ok(orch.runsCount >= 1);
  assert.equal(orch.hashChain.valid, true);
  assert.equal(orch.executionIntent.evidenceOk, true);
  assert.equal(orch.credentialBroker.leaseIssued, true);
  assert.equal(orch.credentialBroker.redactedOk, true);
  assert.equal(orch.credentialBroker.ssrfBlocksMetadata, true);

  const uiBundle = path.join(REPO_ROOT, 'control-center', 'dist', 'app.html');
  if (fs.existsSync(uiBundle)) {
    const debtPath = path.join(REPO_ROOT, 'config', 'remediation-debt-register.json');
    const debtJson = JSON.parse(fs.readFileSync(debtPath, 'utf8'));
    const expectedCanaryDebt = (debtJson.entries || []).filter((e) => e.ruleId === 'CANARY-DESKTOP').length;
    const debtRep = await runDesktopUiLiveCanary({ repoRoot: REPO_ROOT, debtRegisterPath: debtPath, strict: false });
    assert.equal(debtRep.status, 'pass', JSON.stringify(debtRep.checks, null, 2));
    assert.equal(debtRep.failedCount, 0);

    const strictRep = await runDesktopUiLiveCanary({ repoRoot: REPO_ROOT, strict: true });
    if (expectedCanaryDebt > 0) {
      assert.equal(strictRep.status, 'fail', 'Strict Desktop+UI canary must fail for remaining CANARY-DESKTOP debt entries');
      assert.ok(strictRep.failedCount >= expectedCanaryDebt);
    } else {
      assert.equal(strictRep.status, 'pass');
      assert.equal(strictRep.failedCount, 0);
    }
  }
});

test('T-613 hardening: staged overrides, CSP multi-token unsafe-inline, Atomics.wait, and sync runCli canary fail-closed', () => {
  const syncRes = runOrchCli(['canary']);
  assert.equal(syncRes.exitCode, 2);
  assert.equal(syncRes.data.ok, false);
  assert.equal(syncRes.data.error, 'ERR_ASYNC_REQUIRED');

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'df-t613-harden-'));
  try {
    const cleanHtml = path.join(tmp, 'control-center', 'src', 'ui', 'ok.html');
    fs.mkdirSync(path.dirname(cleanHtml), { recursive: true });
    fs.writeFileSync(cleanHtml, '<meta http-equiv="Content-Security-Policy" content="script-src \'self\' \'nonce-abc\'" />', 'utf8');
    const stagedOverrides = new Map([
      ['control-center/src/ui/ok.html', '<meta http-equiv="Content-Security-Policy" content="script-src \'self\' \'unsafe-inline\'" />'],
      ['control-center/src/core/waiter.mjs', 'Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);\n'],
    ]);
    fs.mkdirSync(path.join(tmp, 'control-center', 'src', 'core'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'control-center', 'src', 'core', 'waiter.mjs'), 'export const x = 1;\n', 'utf8');
    const rep = scanDefectImmunity({ repoRoot: tmp, useDebtRegister: false, stagedOverrides });
    const codes = new Set(rep.findings.map((f) => f.code).filter(Boolean));
    assert.ok(codes.has('CSP_UNSAFE_INLINE_SCRIPT'), `Expected CSP_UNSAFE_INLINE_SCRIPT in ${[...codes].join(',')}`);
    assert.ok(codes.has('BLOCKING_ATOMICS_WAIT'), `Expected BLOCKING_ATOMICS_WAIT in ${[...codes].join(',')}`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  }
});
