import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  DEFAULT_FP_BENCHMARK_CASES,
  evaluateFailClosedCiAggregator,
  evaluateFpDisciplineBenchmark,
  evaluateHistoricalNegativeControl,
  evaluateRatchetingBaseline,
  parseFinalVerdictLine,
  validateEvalConditions,
} from '../src/core/anti-theatre-evals.mjs';
import {
  checkPrivacyCleanReflow320,
  compareSemanticElements,
  evaluateCalmColourBudget,
  lintPurposeAwareTokens,
} from '../src/core/design-studio-craft.mjs';
import {
  computeJitteredBackoffMs,
  createWidgetStateMachine,
} from '../src/core/widget-state-machine.mjs';
import { createDesktopHttpTransport } from '../src/ui/transport.mjs';
import { createSpecGateSecurityModule } from '../src/modules/spec-gate-security.mjs';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const V2_ROOT = path.resolve(process.env.DF_CONTROL_V2_ROOT || path.resolve(THIS_DIR, '..', '..'));

test('T-589 anti-theatre-evals: FP discipline benchmark, typo rejection, negative-control, ratchet & CI aggregator', () => {
  assert.equal(validateEvalConditions(['baseline', 'treatment']).ok, true);
  const bad = validateEvalConditions(['baseline', 'skils']);
  assert.equal(bad.ok, false);
  assert.deepEqual(bad.invalid, ['skils']);

  assert.deepEqual(parseFinalVerdictLine('Analysis line\nVERDICT: SAFE'), { ok: true, reason: '', verdict: 'SAFE' });
  assert.equal(parseFinalVerdictLine('VERDICT: VULN\nExtra trailing chatter').ok, false);

  const baselineResults = DEFAULT_FP_BENCHMARK_CASES.map((c) => ({
    id: c.id,
    verdict: c.id === 'fp-1' || c.id === 'fp-2' ? 'VULN' : c.expectedVerdict,
  }));
  const treatmentResults = DEFAULT_FP_BENCHMARK_CASES.map((c) => ({
    id: c.id,
    verdict: c.expectedVerdict,
  }));
  const bench = evaluateFpDisciplineBenchmark({ baselineResults, treatmentResults });
  assert.equal(bench.passed, true);
  assert.equal(bench.equalCoverage, true);
  assert.ok(bench.treatment.fpr < bench.baseline.fpr);
  assert.equal(bench.treatment.tpr, 1);

  assert.equal(evaluateHistoricalNegativeControl({ brokenBaselinePassed: false, fixedTargetPassed: true }).ok, true);
  assert.equal(evaluateHistoricalNegativeControl({ brokenBaselinePassed: true, fixedTargetPassed: true }).theatreDetected, true);

  const ratchet = evaluateRatchetingBaseline({
    actualCounts: { 'a.mjs': 3, 'b.mjs': 0, 'owner.mjs': 10 },
    baselineCounts: { 'a.mjs': 2, 'b.mjs': 2, 'owner.mjs': 1 },
    ownerFiles: ['owner.mjs'],
  });
  assert.equal(ratchet.ok, false);
  assert.equal(ratchet.regressions.length, 1);
  assert.equal(ratchet.regressions[0].file, 'a.mjs');
  assert.equal(ratchet.staleAllowances.length, 1);
  assert.equal(ratchet.staleAllowances[0].file, 'b.mjs');

  const aggOk = evaluateFailClosedCiAggregator({
    needsResults: { 'quality-gate-core': { result: 'success' }, 'quality-gate-suites': { result: 'success' } },
    expectedJobs: ['quality-gate-core', 'quality-gate-suites'],
  });
  assert.equal(aggOk.ok, true);
  const aggSkip = evaluateFailClosedCiAggregator({
    needsResults: { 'quality-gate-core': { result: 'success' } },
    expectedJobs: ['quality-gate-core', 'quality-gate-suites'],
  });
  assert.equal(aggSkip.ok, false);
  assert.deepEqual(aggSkip.missingJobs, ['quality-gate-suites']);
});

test('T-589 design-studio-craft: OKLCH calm-colour budget, privacy-clean 320px reflow, semantic compare & token lint', () => {
  const calmOk = evaluateCalmColourBudget({
    swatches: [{ name: 'brand', role: 'brand-ground', l: 0.55, c: 0.08 }],
    brandGroundScreens: 1.0,
    hasWarmImagery: true,
    accentHueDeg: 35,
  });
  assert.equal(calmOk.ok, true);

  const calmBad = evaluateCalmColourBudget({
    swatches: [{ name: 'neon', role: 'accent', l: 0.85, c: 0.25 }],
    brandGroundScreens: 1.5,
    hasWarmImagery: true,
    accentHueDeg: 240,
  });
  assert.equal(calmBad.ok, false);
  assert.ok(calmBad.violations.some((v) => v.code === 'BRAND_GROUND_BUDGET_EXCEEDED'));
  assert.ok(calmBad.violations.some((v) => v.code === 'NEON_CHROMA_FORBIDDEN'));
  assert.ok(calmBad.violations.some((v) => v.code === 'ACCENT_WARMTH_MISMATCH'));

  const reflow = checkPrivacyCleanReflow320({
    viewportWidth: 320,
    boxes: [
      { sectionIndex: 1, tag: 'header', x: 0, y: 12, width: 320, secretText: 'CONFIDENTIAL_CLIENT' },
      { sectionIndex: 2, tag: 'table', x: 0, y: 420, width: 410, secretText: 'CONFIDENTIAL_CLIENT' },
    ],
  });
  assert.equal(reflow.ok, false);
  assert.equal(reflow.overflows.length, 1);
  assert.equal(reflow.overflows[0].location, 'section 2, table near 420px');
  assert.ok(!JSON.stringify(reflow).includes('CONFIDENTIAL_CLIENT'));

  const cmpOk = compareSemanticElements(
    [{ dataName: 'cta', x: 10, y: 20, width: 120, height: 40, color: 'rgb(10, 20, 30)', fontSize: 14, radius: 8 }],
    [{ dataName: 'cta', x: 11, y: 21, width: 121, height: 40, color: 'rgb(12, 20, 32)', fontSize: 14.2, radius: 8 }],
  );
  assert.equal(cmpOk.ok, true);

  const cmpBad = compareSemanticElements(
    [{ dataName: 'cta', x: 10, width: 120, radius: 8 }],
    [{ dataName: 'cta', x: 25, width: 120, radius: 14 }],
  );
  assert.equal(cmpBad.ok, false);
  assert.equal(cmpBad.diffs.length, 2);

  assert.equal(lintPurposeAwareTokens([
    { name: 'r1', purpose: 'radius', value: '8px' },
    { name: 'free', purpose: 'custom', value: '', metadata: { lint: 'free' } },
  ]).ok, true);
  assert.equal(lintPurposeAwareTokens([{ name: 'rBad', purpose: 'radius', value: 'huge' }]).ok, false);
});

test('T-589 widget-state-machine, transport, temp-hygiene wrapper & spec-gate-security wave4 wiring', async () => {
  const sm = createWidgetStateMachine();
  assert.equal(sm.getSnapshot().state, 'idle');
  const r1 = sm.beginRefresh();
  const r2 = sm.beginRefresh();
  assert.equal(sm.resolveSuccess(r1.requestId, { data: 'old', nowIso: '2026-12-29T20:00:00Z' }).applied, false);
  assert.equal(sm.resolveSuccess(r2.requestId, { data: 'fresh', nowIso: '2026-12-29T20:00:01Z' }).applied, true);
  assert.equal(sm.getSnapshot().state, 'ready');

  const r3 = sm.beginRefresh();
  sm.resolveFailure(r3.requestId, { code: 'NET_ERR', retryable: true });
  assert.equal(sm.getSnapshot().state, 'stale');
  assert.equal(sm.getSnapshot().lastGoodAt, '2026-12-29T20:00:01Z');

  assert.equal(computeJitteredBackoffMs(0, { seedUnit: 0.5 }), 2000);
  assert.equal(computeJitteredBackoffMs(1, { seedUnit: 0.5 }), 4000);
  assert.equal(computeJitteredBackoffMs(2, { seedUnit: 0.5 }), 8000);
  assert.equal(computeJitteredBackoffMs(10, { seedUnit: 0.5 }), 30000);

  const transport = createDesktopHttpTransport({
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ ok: true, engineMode: 'full-control-center' }),
    }),
  });
  await transport.init();
  assert.equal(transport.getConnectionState().state, 'ready');
  assert.equal(transport.nextReconnectDelayMs(), 2000);

  // Isolated TEMP hygiene check via DF_CONTROL_V2_ROOT-aware dynamic import
  const { runWithIsolatedTemp } = await import(pathToFileURL(path.join(V2_ROOT, 'scripts', 'verify-test-temp-hygiene.mjs')).href);
  const dirty = runWithIsolatedTemp(process.execPath, [
    '-e',
    'const fs=require("fs"),p=require("path").join(process.env.TEMP,"leftover.tmp");fs.writeFileSync(p,"1");',
  ]);
  assert.equal(dirty.ok, false);
  assert.ok(dirty.residue.includes('leftover.tmp'));

  // Live spec-gate-security wave4_quality_eval action
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 't589-w4-'));
  try {
    const mod = createSpecGateSecurityModule();
    const tool = mod.tools.find((t) => t.name === 'app_engineering_check');
    const out = await tool.handler({
      check: 'wave4_quality_eval',
      conditions: ['baseline', 'treatment'],
      verdictOutput: 'VERDICT: SAFE',
      brokenBaselinePassed: false,
      fixedTargetPassed: true,
      needsResults: { 'quality-gate-core': { result: 'success' } },
      expectedJobs: ['quality-gate-core'],
      swatches: [{ name: 'b', role: 'brand-ground', l: 0.5, c: 0.07 }],
      brandGroundScreens: 0.8,
      reflowBoxes: [{ sectionIndex: 1, tag: 'div', x: 0, y: 0, width: 320 }],
      expectedElements: [{ dataName: 'hero', width: 300 }],
      actualElements: [{ dataName: 'hero', width: 300 }],
      designTokens: [{ name: 'sp-2', purpose: 'space', value: '8px' }],
    }, {
      roots: { v2Root: tmpDir, devFolderRoot: tmpDir },
      store: { appendOperatorAudit: async () => {} },
      supervisor: {},
    });
    assert.equal(out.ok, true);
    assert.equal(out.conditionsCheck.ok, true);
    assert.equal(out.ciAggregator.ok, true);
    assert.equal(out.calmColour.ok, true);
    assert.equal(out.reflow320.ok, true);
    assert.equal(out.semanticCompare.ok, true);
    assert.equal(out.tokenLint.ok, true);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('T-615 IMM-08: t589 invokes app_engineering_check through ModuleRegistry.invokeTool with schema validation', async () => {
  const { ModuleRegistry } = await import('../src/modules/registry.mjs');
  const reg = new ModuleRegistry([createSpecGateSecurityModule()]);
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'df-imm08-t589-'));
  const cryptoMod = await import('node:crypto');
  const token = cryptoMod.randomBytes(16).toString('hex');
  try {
    const res = await reg.invokeTool('app_engineering_check', { check: 'wave4_quality_eval', targetId: 'v2:main', _appToken: token }, { roots: { v2Root: tmpDir, devFolderRoot: tmpDir }, sessionToken: token });
    assert.equal(typeof res.ok, 'boolean');
    await assert.rejects(
      () => reg.invokeTool('app_engineering_check', { check: 'wave4_quality_eval', __bogusKey: 1, _appToken: token }, { roots: { v2Root: tmpDir, devFolderRoot: tmpDir }, sessionToken: token }),
      /INVALID_TOOL_ARGS/,
    );
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
