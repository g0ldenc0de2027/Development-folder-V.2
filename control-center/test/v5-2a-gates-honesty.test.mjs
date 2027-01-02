import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildAuditV1Report, loadContrastVerification, toSarif210 } from '../design-system/validate.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CC_ROOT = path.resolve(HERE, '..');
const REPO_ROOT = process.env.DF_CONTROL_V2_ROOT
  ? path.resolve(process.env.DF_CONTROL_V2_ROOT)
  : path.resolve(CC_ROOT, '..');

const { scanOracleSource } = await import(
  pathToFileURL(path.join(REPO_ROOT, 'scripts', 'verify-test-oracles.mjs')).href
);
const { scanDiffCheckwash } = await import(
  pathToFileURL(path.join(REPO_ROOT, 'scripts', 'verify-diff-checkwash.mjs')).href
);

test('V5-2A A3-011: ORACLE011 catches source-regex tests with stdlib-only ESM imports', () => {
  const hits = scanOracleSource(
    'control-center/test/fake-regex.test.mjs',
    [
      "import test from 'node:test';",
      "import assert from 'node:assert/strict';",
      "import fs from 'node:fs';",
      "test('fake', () => { assert.ok(/foo/.test(fs.readFileSync('src/a.mjs', 'utf8'))); });",
    ].join('\n'),
  );
  assert.equal(hits.some((h) => h.ruleId === 'ORACLE011'), true);

  const realHits = scanOracleSource(
    'control-center/test/real.test.mjs',
    "import test from 'node:test';\nimport { foo } from '../src/foo.mjs';\nimport fs from 'node:fs';\nconst s = fs.readFileSync('a.mjs','utf8');\nfoo(s);",
  );
  assert.equal(realHits.some((h) => h.ruleId === 'ORACLE011'), false);
});

test('V5-2A A3-012 & A3-040: checkwash catches new non-zero keys in all 5 ratchet configs and multiline floor drops', () => {
  for (const cfg of [
    'config/test-oracle-baseline.json',
    'config/gate-policy.json',
    'config/architecture-budget.json',
    'config/remediation-debt-register.json',
    'config/shelfware-baseline.json',
  ]) {
    const diff = [
      `diff --git a/${cfg} b/${cfg}`,
      '@@ -2,1 +2,2 @@',
      '+  "maxBypassCap": 3,',
    ].join('\n');
    const res = scanDiffCheckwash(diff);
    assert.equal(
      res.findings.some((f) => f.ruleId === 'CHECKWASH-BASELINE-RAISE'),
      true,
      `Expected CHECKWASH-BASELINE-RAISE for ${cfg}`,
    );
  }

  const multilineDiff = [
    'diff --git a/config/remediation-debt-register.json b/config/remediation-debt-register.json',
    '@@ -10,5 +10,5 @@',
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
  const multiRes = scanDiffCheckwash(multilineDiff);
  assert.equal(multiRes.findings.some((f) => f.ruleId === 'CHECKWASH-BASELINE-RAISE'), true);
});

test('V5-2A A3-033/051/052: validate.mjs fails closed on missing contrast, strips cross-drive SARIF, and honors --fix with --score/--sarif', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'df-v52a-ds-'));
  try {
    // A3-033: missing contrast report -> ERR_NO_CONTRAST_DATA and FAIL
    const missing = loadContrastVerification(path.join(tmp, 'absent.json'));
    assert.equal(missing.contrastChecked, false);
    assert.equal(missing.contrastPass, false);
    assert.equal(missing.reason, 'ERR_NO_CONTRAST_DATA');
    const auditMissing = buildAuditV1Report({ sourceSha: 'abc1234', lintReport: { score: 10, findings: [] } });
    assert.equal(auditMissing.status, 'FAIL');
    assert.equal(auditMissing.non_compensable_blockers.includes('CONTRAST_WCAG_APCA_FAILED'), true);

    const failingPath = path.join(tmp, 'contrast-fail.json');
    fs.writeFileSync(failingPath, JSON.stringify({ summary: { dark: { total: 10, passed: 9, failed: 1 } } }), 'utf8');
    const failCv = loadContrastVerification(failingPath);
    assert.equal(failCv.contrastChecked, true);
    assert.equal(failCv.contrastPass, false);

    // A3-051: cross-drive Windows path must collapse to basename in SARIF
    const sarif = toSarif210({
      findings: [{ rule: 'DS-SLOP-01', blocker: true, title: 'x', count: 1, fix: 'y', file: 'D:\\secret\\evil.css' }],
    }, 'C:\\project');
    const uri = sarif.runs[0].results[0].locations[0].physicalLocation.artifactLocation.uri;
    assert.equal(uri.includes(':'), false);
    assert.equal(uri, 'evil.css');

    // A3-052: --fix --score / --fix --audit-json emits requested format and exits non-zero when blockers remain
    const cssFile = path.join(tmp, 'bad.css');
    fs.writeFileSync(cssFile, '.box { color: #ff00ff !important; }\n', 'utf8');
    const validatePath = path.join(CC_ROOT, 'design-system', 'validate.mjs');
    const fixAudit = spawnSync(
      process.execPath,
      [validatePath, '--fix', '--dry-run', '--audit-json', '--contrast-report', path.join(tmp, 'absent.json'), cssFile],
      { encoding: 'utf8', timeout: 15000 },
    );
    assert.equal(fixAudit.status, 1);
    const parsed = JSON.parse(fixAudit.stdout);
    assert.equal(parsed.schema_id, 'design.audit.v1');
    assert.equal(parsed.non_compensable_blockers.includes('ERR_NO_CONTRAST_DATA'), true);

    // S2-01 (IMP-0469): default contrast report path (no --contrast-report) must not throw ReferenceError: HERE is not defined
    const defaultCv = loadContrastVerification();
    assert.equal(typeof defaultCv.contrastChecked, 'boolean');
    assert.equal(typeof defaultCv.contrastPass, 'boolean');
    const defaultAudit = spawnSync(
      process.execPath,
      [validatePath, '--audit-json', cssFile],
      { encoding: 'utf8', timeout: 15000 },
    );
    assert.equal((defaultAudit.stderr || '').includes('ReferenceError'), false);
    const parsedDefault = JSON.parse(defaultAudit.stdout);
    assert.equal(parsedDefault.schema_id, 'design.audit.v1');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
