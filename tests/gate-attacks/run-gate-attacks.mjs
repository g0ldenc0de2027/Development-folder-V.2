import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { scanPureModuleSource, discoverCoreLayerGraph } from '../../scripts/verify-layer-boundaries.mjs';
import { verifyGuardReachability } from '../../scripts/verify-guard-reachability.mjs';
import { validateToolExecution, signToolPolicyApproval } from '../../orchestrator/src/runtime/malfex-guard.mjs';
import { isBlockedSsrfAddress } from '../../control-center/src/core/platform-adapters.mjs';
import { validateUiSpec } from '../../control-center/design-system/uispec-validator.mjs';
import { extractLiteralClaims, rescueUncoveredProhibitions } from '../../control-center/src/core/claim-grounding.mjs';

/**
 * Zero-Escape v3.0 — RED Attack Corpus (pure Node 24 built-ins, zero node_modules).
 * Every attack vector below MUST be rejected by the live gates/guards.
 * Protected by CODEOWNERS. Removing or weakening a vector is a Tier-3 violation.
 */

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
let passed = 0;

function check(name, fn) {
  fn();
  passed++;
}

// 1. G-01 static bypass corpus (M2-P0-01, M2-P1-01)
const graph = discoverCoreLayerGraph(REPO_ROOT);
assert.ok(graph.ioModules.size >= 20, `Expected >=20 derived IO modules in core/, got ${graph.ioModules.size}`);

const g01Attacks = [
  ['[][k][k] + getBuiltinModule concat', `const k = 'constructor'; const g = [][k][k]('return this')(); const fs = g.process['get' + 'BuiltinModule']('node:fs');`],
  ['bracket concat constructor', `const f = ({})["con" + "structor"]("return 1")();`],
  ['destructure constructor', `const { constructor: C } = {}; const f = C("return 1")();`],
  ['parameterized key call', `function h(k){ return ({})[k]("return 1")(); } h("constructor");`],
  ['split-assign constructor escape (dsh review)', `const k='constructor'; const F=({})[k]; const g=F('return this')(); const pk='pro'+'cess'; const p=g[pk]; const mk='getBuiltin'+'Module'; const fs=p[mk]('node:fs');`],
  ['unicode constructor escape', `const f = ({}).\\u0063onstructor;`],
  ['unlisted L1b IO import cache-engine', `import { LocalCasCache } from './cache-engine.mjs';`],
  ['unlisted L1b IO import evidence-read-model', `import { buildEvidenceReadModel } from './evidence-read-model.mjs';`],
  ['unlisted L1b IO import context-xray', `import { inspectContext } from './context-xray.mjs';`],
];

for (const [label, src] of g01Attacks) {
  check(`G01 rejects ${label}`, () => {
    const findings = scanPureModuleSource(`attack/${label}.mjs`, src, undefined, graph.ioModules);
    assert.ok(findings.length > 0, `Attack vector was NOT blocked by G-01: ${label}`);
  });
}

// 2. malfex-guard forged policySignature & P0/P1 dangerous tools (M2-P1-03, M2-P1-04)
const secret = 'attack-corpus-hmac-key-minimum-32-chars!!';
check('malfex-guard rejects forged 64-hex signature', () => {
  assert.throws(
    () => validateToolExecution({
      toolName: 'shell_exec',
      permissionLevel: 'P3',
      policySecret: secret,
      args: { command: 'whoami', approvedByPolicy: true, policySignature: 'a'.repeat(64) },
    }),
    { code: 'ERR_TOOL_PERMISSION_DENIED' },
  );
});

check('malfex-guard rejects signature minted for a different tool', () => {
  const sig = signToolPolicyApproval({ toolName: 'powershell', permissionLevel: 'P3', args: { command: 'whoami' }, policySecret: secret });
  assert.throws(
    () => validateToolExecution({
      toolName: 'git_push',
      permissionLevel: 'P3',
      policySecret: secret,
      args: { command: 'whoami', approvedByPolicy: true, policySignature: sig },
    }),
    { code: 'ERR_TOOL_PERMISSION_DENIED' },
  );
});

check('malfex-guard accepts valid HMAC-SHA256 signature', () => {
  const sig = signToolPolicyApproval({ toolName: 'shell_exec', permissionLevel: 'P3', args: { command: 'echo ok' }, policySecret: secret });
  validateToolExecution({
    toolName: 'shell_exec',
    permissionLevel: 'P3',
    policySecret: secret,
    args: { command: 'echo ok', approvedByPolicy: true, policySignature: sig },
  });
});

// 3. Dead-guard detector rejects synthetic unwired guard export
check('guard-reachability catches dead test-only export', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'df-atk-gr-'));
  try {
    fs.writeFileSync(path.join(tmp, 'guard.mjs'), 'export function live() {} export function dead() {}', 'utf8');
    fs.writeFileSync(path.join(tmp, 'entry.mjs'), "import { live } from './guard.mjs'; live();", 'utf8');
    const res = verifyGuardReachability(tmp, {
      securityGuards: [{ module: 'guard.mjs', exports: ['live', 'dead'], entrypoints: ['entry.mjs'] }],
    });
    assert.equal(res.status, 'fail');
    assert.ok(res.findings.some((f) => f.code === 'GR-DEAD-EXPORT' && f.export === 'dead'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// 4. SSRF IPv4-compatible / Teredo / site-local / doc-range bypasses (M2-P2-06)
const ssrfTargets = ['::127.0.0.1', '::7f00:1', '::169.254.169.254', '::a9fe:a9fe', '::10.0.0.1', '::a00:1', '2001::1', 'fec0::1', '192.0.2.1', '192.88.99.1', '198.51.100.1', '203.0.113.1'];
for (const ip of ssrfTargets) {
  check(`SSRF blocks ${ip}`, () => {
    assert.equal(isBlockedSsrfAddress(ip), true, `Expected SSRF block for ${ip}`);
  });
}

// 5. Anti-fake-green rejects indirect -EncodedCommand & unlisted [bool] param (ZCD-A3-012/013)
check('anti-fake-green catches indirect EncodedCommand and unlisted [bool]', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'df-atk-afg-'));
  try {
    const scriptsDir = path.join(tmp, 'scripts');
    const cfgDir = path.join(tmp, 'config');
    fs.mkdirSync(scriptsDir, { recursive: true });
    fs.mkdirSync(cfgDir, { recursive: true });
    fs.writeFileSync(path.join(cfgDir, 'gate-policy.json'), JSON.stringify({ g04BoolParamBaseline: {} }), 'utf8');
    fs.writeFileSync(path.join(scriptsDir, 'atk1.ps1'), "Start-Process powershell -EncodedCommand 'QQ=='\n", 'utf8');
    fs.writeFileSync(path.join(scriptsDir, 'atk1b.ps1'), "Start-Process powershell -ArgumentList '-EncodedCommand','QQ=='\n", 'utf8');
    fs.writeFileSync(path.join(scriptsDir, 'atk2.ps1'), "param([bool]$Flag)\nWrite-Output $Flag\n", 'utf8');
    const listFile = path.join(tmp, 'targets.txt');
    fs.writeFileSync(listFile, 'scripts/atk1.ps1\nscripts/atk1b.ps1\nscripts/atk2.ps1\n', 'utf8');
    const verifier = path.join(REPO_ROOT, 'scripts', 'verify-anti-fake-green.ps1');
    const proc = spawnSync('pwsh', ['-NoLogo', '-NoProfile', '-File', verifier, '-RepoRoot', tmp, '-TargetListFile', listFile, '-Mode', 'Block', '-Json'], { encoding: 'utf8', timeout: 20_000 });
    assert.notEqual(proc.status, 0, 'anti-fake-green must fail closed on attack scripts');
    const json = JSON.parse(proc.stdout);
    const encFiles = new Set((json.findings || []).filter((f) => f.ruleId === 'G04-NO-ENCODED-CMD').map((f) => f.file));
    assert.ok(encFiles.has('scripts/atk1.ps1'), 'Expected G04-NO-ENCODED-CMD on atk1.ps1');
    assert.ok(encFiles.has('scripts/atk1b.ps1'), 'Expected G04-NO-ENCODED-CMD on atk1b.ps1 (-ArgumentList bypass)');
    const rules = new Set((json.findings || []).map((f) => f.ruleId));
    assert.ok(rules.has('G04-NO-ENCODED-CMD'), `Expected G04-NO-ENCODED-CMD, got ${[...rules]}`);
    assert.ok(rules.has('G04-NO-BOOL-PARAM'), `Expected G04-NO-BOOL-PARAM, got ${[...rules]}`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// 6. T-522 regressions: uispec-validator rejects float/bogus enum & claim-grounding scans past char 4096
check('uispec-validator rejects float nav_depth & bogus declared_states', () => {
  const bad = {
    schema_id: 'design.uispec.v1',
    project_id: 'atk',
    direction_lock_id: 'lock-1',
    declared_states: ['default', 'loading', 'empty', 'error', 'extra-bogus'],
    routes: [{ id: 'r1', path: '/', nav_depth: 1.5, zones: [{ zone_id: 'z1', primary_cta_count: 1, components: ['primary-button'] }] }],
  };
  const res = validateUiSpec(bad);
  assert.equal(res.pass, false);
  assert.ok(res.blockerCount >= 2);
});

check('claim-grounding rescues prohibition & duration past char 4096', () => {
  const longLine = `${'абвг '.repeat(1050)}никогда не удалять данные и лимит 14 дней`;
  assert.ok(extractLiteralClaims(longLine).has('duration:day:14'));
  assert.ok(rescueUncoveredProhibitions(longLine, 'ок').length >= 1);
});

console.log(`GATE-ATTACK-CORPUS=PASS vectors=${passed}`);
