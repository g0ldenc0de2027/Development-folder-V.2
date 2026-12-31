import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  buildWaveDSupplyChainDiagnostics,
  evaluateWaveBGovernanceCheck,
} from '../src/modules/spec-gate-security.mjs';
import { buildWaveAEconomyDiagnostics } from '../src/modules/usage-economics.mjs';
import { buildWaveCMemoryDiagnostics } from '../src/modules/knowledge-base.mjs';
import { buildWaveCCockpitDiagnostics } from '../src/modules/queue-workbenches.mjs';

const REPO_ROOT = process.env.DF_CONTROL_V2_ROOT
  ? path.resolve(process.env.DF_CONTROL_V2_ROOT)
  : path.resolve(import.meta.dirname, '..', '..');
const { scanDefectImmunity } = await import(pathToFileURL(path.join(REPO_ROOT, 'scripts', 'df-defect-immunity.mjs')).href);

test('T-603 DF-AUD-01: Wave D supply-chain returns NOT_EVALUATED (never fake PASS) when no live scan data supplied', () => {
  const res = buildWaveDSupplyChainDiagnostics({
    packages: [{ name: 'v2', path: '/repo' }],
    vulns: [],
    enabled: ['sdd_spec_lint'],
  });
  assert.equal(res.audit.ok, false);
  assert.equal(res.audit.evaluated, false);
  assert.equal(res.audit.verdict, 'NOT_EVALUATED');

  const policyOnly = buildWaveDSupplyChainDiagnostics({
    packages: [{ name: 'pkg-a', license: 'MIT' }],
    vulns: [],
    licenseAllowlist: ['MIT'],
  });
  assert.equal(policyOnly.audit.evaluated, false);
  assert.equal(policyOnly.audit.verdict, 'NOT_EVALUATED');

  const evaluated = buildWaveDSupplyChainDiagnostics({
    evaluated: true,
    packages: [{ name: 'pkg-a', license: 'MIT' }],
    vulns: [],
    licenseAllowlist: ['MIT'],
  });
  assert.equal(evaluated.audit.ok, true);
  assert.equal(evaluated.audit.verdict, 'PASS');
});

test('T-603 DF-AUD-02/04: Wave B returns NOT_EVALUATED for missing inputs and fixes mandatoryDenies.ok check', () => {
  const res = evaluateWaveBGovernanceCheck({ cwd: REPO_ROOT, targetsCount: 1, hasEvidence: true });
  assert.equal(res.transcriptSelfTest.ok, true);
  assert.equal(res.egressProxy.status, 'NOT_EVALUATED');
  assert.equal(res.regexPolicy.status, 'NOT_EVALUATED');
  assert.equal(res.trustGuard.status, 'NOT_EVALUATED');
  assert.equal(res.teamScope.status, 'NOT_EVALUATED');
  assert.equal(res.invalidationPlan.status, 'NOT_EVALUATED');
  assert.equal(res.scanCoverage.status, 'NOT_EVALUATED');
  assert.equal(res.otlpState.status, 'NOT_EVALUATED');
  assert.equal(res.limiterReady.status, 'NOT_EVALUATED');
});

test('T-603 DF-AUD-09: Wave A and Wave C diagnostics return NOT_EVALUATED instead of dummy empty calls', () => {
  const wa = buildWaveAEconomyDiagnostics({ projectId: 'v2:main', supportsCaching: true });
  assert.equal(wa.promptCachePlan.status, 'NOT_EVALUATED');
  assert.equal(wa.routingPreview.status, 'NOT_EVALUATED');
  assert.equal(wa.taskFingerprint.status, 'NOT_EVALUATED');

  const wcm = buildWaveCMemoryDiagnostics({});
  assert.equal(wcm.progressiveSearch.status, 'NOT_EVALUATED');
  assert.equal(wcm.compactProjection.status, 'NOT_EVALUATED');
  assert.equal(wcm.ownerRepair.status, 'NOT_EVALUATED');
  assert.equal(wcm.paginationState.status, 'NOT_EVALUATED');

  const wcc = buildWaveCCockpitDiagnostics({ workflows: [] });
  assert.equal(wcc.agentSeed.status, 'NOT_EVALUATED');
  assert.equal(wcc.childIdSample.status, 'NOT_EVALUATED');
  assert.equal(wcc.enqueueCheck.status, 'NOT_EVALUATED');
  assert.equal(wcc.streamOutcome.status, 'NOT_EVALUATED');
});

test('T-603 Defect Immunity Engine passes on live repo with zero findings', () => {
  const report = scanDefectImmunity({ repoRoot: REPO_ROOT, activeTask: 'T-603' });
  assert.equal(report.status, 'pass', JSON.stringify(report.findings, null, 2));
  assert.equal(report.findingCount, 0);
  assert.equal(report.rulesChecked, 7);
});
