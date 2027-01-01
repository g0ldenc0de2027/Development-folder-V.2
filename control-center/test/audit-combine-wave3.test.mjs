import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  buildAuditTraceLinks,
  computeHotspotMap,
  planRemediationWaves,
} from '../src/core/audit-remediation-logic.mjs';
import { collectGitChurnMap } from '../src/core/audit-harvester.mjs';
import { createImprovementJournalModule } from '../src/modules/improvement-journal.mjs';
import { resolveToolAuthClass } from '../src/core/tool-auth-policy.mjs';
import { renderAuditAnalyticsView } from '../src/ui/views/audit-analytics-view.mjs';
import {
  handleAuditAnalyticsAction,
  handleAuditKeyboardTriage,
} from '../src/ui/views/audit-analytics-actions.mjs';

const REPO_ROOT = process.env.DF_CONTROL_V2_ROOT || path.resolve(import.meta.dirname, '..', '..');

function makeTmpDir(t, prefix = 'T-566-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('T-566: pure L1a Hotspot Map, Auto-Wave conflict avoidance & IMP-PR-AUD trace links', () => {
  const map = computeHotspotMap(
    ['src/a.mjs', 'src/b.mjs', 'src/c.mjs'],
    {
      gitChurn: { 'src/a.mjs': 12, 'src/b.mjs': 1, '__proto__': 99 },
      graphEdges: [
        { fromFile: 'src/a.mjs', toFile: 'src/b.mjs' },
        { fromFile: 'src/a.mjs', toFile: 'src/d.mjs' },
        { fromFile: 'src/out-only.mjs', toFile: 'src/d.mjs' },
      ],
      findings: [
        { severity: 'P1', filePath: 'src/a.mjs', status: 'open', verificationState: 'VERIFIED' },
        { severity: 'P0', filePath: 'src/b.mjs', status: 'open', verificationState: 'REFUTED' },
        { severity: 'P2', filePath: 'src/c.mjs', status: 'open', verificationState: 'UNVERIFIED' },
      ],
    },
  );
  assert.equal(map.hotspots[0].filePath, 'src/a.mjs');
  assert.equal(map.hotspots[0].openP0P1, 1);
  assert.equal(map.hotspots.find((h) => h.filePath === 'src/b.mjs').openP0P1, 0);
  assert.equal(map.hotspots.some((h) => h.filePath === 'src/out-only.mjs'), true);
  assert.equal(map.hotspots.some((h) => h.filePath === '__proto__'), false);

  const plan = planRemediationWaves([
    { id: 'IMP-0001', severity: 'P1', category: 'security', filePaths: ['src/a.mjs'], status: 'new' }, // P1 security -> L3
    { id: 'IMP-0002', severity: 'P1', filePaths: ['src/a.mjs'], status: 'new' }, // same file conflict
    { id: 'IMP-0003', severity: 'P1', filePaths: ['src/b.mjs'], status: 'new' }, // graph edge conflict with a.mjs
    { id: 'IMP-0004', severity: 'P2', filePaths: ['src/isolated.mjs'], status: 'new' }, // safe in wave 1
    { id: 'IMP-0005', severity: 'P2', filePaths: [], status: 'new' }, // unassigned
    { id: 'IMP-0006', severity: 'P1', filePaths: ['src/x.mjs'], verificationState: 'REFUTED' }, // skipped
    { id: 'IMP-0007', severity: 'P2', filePaths: ['f1.mjs', 'f2.mjs', 'f3.mjs'], status: 'new' }, // exceeds maxFilesPerWave=2
  ], {
    graphEdges: [{ fromFile: 'src/a.mjs', toFile: 'src/b.mjs' }],
    maxFilesPerWave: 2,
    maxItemsPerWave: 5,
  });
  assert.equal(plan.dryRun, true);
  assert.ok(plan.conflictAvoidedCount >= 2);
  assert.equal(plan.skippedCount, 1);
  assert.equal(plan.unassigned.length, 2);
  assert.equal(plan.unassigned.some((u) => u.id === 'IMP-0007' && u.reason === 'exceeds_max_files'), true);
  assert.equal(plan.waves[0].requiresHumanGate, true);
  assert.deepEqual(plan.waves[0].items.map((x) => x.id), ['IMP-0001', 'IMP-0004']);

  const trace = buildAuditTraceLinks({
    runs: [
      { id: 'AUD-0003', projectId: 'v2:main', commitSha: '284f50a', findings: [{ filePath: 'src/a.mjs' }] },
      { id: 'AUD-0009', projectId: 'other:proj', commitSha: 'deadbee', findings: [{ filePath: 'src/a.mjs' }] },
    ],
    items: [{ id: 'IMP-0001', projectId: 'v2:main', title: 'Fix T-566 regression', filePaths: ['src/a.mjs'], severity: 'P1', status: 'fixed' }],
    prs: [{ number: 516, title: 'feat(T-566): fix IMP-0001', state: 'MERGED', url: 'https://example.invalid/pr/516' }],
  });
  assert.equal(trace.totalLinks, 1);
  assert.deepEqual(trace.links[0].auditIds, ['AUD-0003']);
  assert.deepEqual(trace.links[0].prs.map((p) => p.number), [516]);
});

test('T-566: MCP actions, auth matrix, git churn collector & Live Hygiene L3 guard', async (t) => {
  const dataDir = makeTmpDir(t, 'T-566-journal-');
  const mod = createImprovementJournalModule();
  const tool = mod.tools[0];

  assert.equal(resolveToolAuthClass(tool.name, { action: 'get_hotspot_map' }).authClass, 'public-read');
  assert.equal(resolveToolAuthClass(tool.name, { action: 'plan_remediation_waves' }).authClass, 'public-read');
  assert.equal(resolveToolAuthClass(tool.name, { action: 'get_audit_trace_links' }).authClass, 'public-read');
  assert.equal(resolveToolAuthClass(tool.name, { action: 'run_live_hygiene' }).authClass, 'authenticated-write');

  const churn = await collectGitChurnMap(REPO_ROOT, { maxCommits: 20 });
  assert.equal(churn.ok, true);
  assert.ok(churn.filesWithChurn > 0);

  const ctx = { roots: { dataDir, v2Root: REPO_ROOT } };
  const unreg = await tool.handler({ action: 'get_hotspot_map', projectDir: os.tmpdir() }, ctx);
  assert.equal(unreg.ok, false);
  assert.equal(unreg.code, 'UNREGISTERED_PROJECT_DIR');

  const badProjHyg = await tool.handler({ action: 'run_live_hygiene', projectId: 'other:proj', closeStaleBaseline: true }, ctx);
  assert.equal(badProjHyg.ok, false);
  assert.equal(badProjHyg.code, 'HYGIENE_PROJECT_UNSUPPORTED');

  const p1Rec = await tool.handler({
    action: 'add_finding',
    title: 'CI failure in demo-suite.ps1',
    description: 'Regression suite failed: demo-suite.ps1 (exit=1)',
    category: 'tests',
    severity: 'P1',
    sourceKind: 'ci_gate',
    filePaths: ['control-center/src/core/audit-remediation-logic.mjs'],
  }, ctx);
  const otherRec = await tool.handler({
    action: 'add_finding',
    title: 'CI failure in other-demo-suite.ps1',
    description: 'Regression suite failed: other-demo-suite.ps1 (exit=1)',
    category: 'tests',
    severity: 'P1',
    sourceKind: 'ci_gate',
    filePaths: ['control-center/src/core/audit-remediation-logic.mjs'],
  }, ctx);
  const l3Rec = await tool.handler({
    action: 'add_finding',
    title: 'Critical security L3 failure in demo-suite.ps1',
    description: 'Regression suite failed: demo-suite.ps1',
    category: 'security',
    severity: 'P0',
    sourceKind: 'ci_gate',
    filePaths: ['control-center/src/core/audit-remediation-logic.mjs'],
  }, ctx);

  const hs = await tool.handler({ action: 'get_hotspot_map', projectDir: REPO_ROOT }, ctx);
  assert.equal(hs.ok, true);
  assert.ok(hs.hotspots.length > 0);

  const wp = await tool.handler({ action: 'plan_remediation_waves', projectDir: REPO_ROOT }, ctx);
  assert.equal(wp.ok, true);
  assert.ok(wp.waves.length >= 1);

  const hyg = await tool.handler({
    action: 'run_live_hygiene',
    projectId: 'v2:main',
    passedSuites: ['demo-suite.ps1'],
  }, ctx);
  assert.equal(hyg.ok, true);
  // Only exact P1 demo-suite.ps1 closes; other-demo-suite.ps1 and P0/L3 must stay open
  assert.deepEqual(hyg.ciClosedIds, [p1Rec.item.id]);
  const reloadedOther = await tool.handler({ action: 'get', id: otherRec.item.id }, ctx);
  assert.notEqual(reloadedOther.item.status, 'fixed');
  const reloadedL3 = await tool.handler({ action: 'get', id: l3Rec.item.id }, ctx);
  assert.notEqual(reloadedL3.item.status, 'fixed');
  assert.ok(hyg.afterAwaiting < hyg.beforeAwaiting);
});

test('T-566: Design Studio v2 UI renders cleanly, handles negative ok:false toasts & j/k triage', async () => {
  const html = renderAuditAnalyticsView({
    summaries: {
      'improvement-journal': {
        auditAnalytics: {
          portfolio: [{ projectId: 'v2:main', projectName: 'DF V2', totalRuns: 2, latest: { id: 'AUD-0003', healthScoreV2: 28, counts: { p0: 1, p1: 2, p2: 3, p3: 1 } } }],
          recentRuns: [
            { id: 'AUD-0003', projectId: 'v2:main', createdAtUtc: '2026-12-26T10:00:00Z', healthScoreV2: 28, counts: { p0: 1, p1: 2, p2: 3, p3: 1 } },
          ],
          subIndices: {
            reliability: { score: 17, grade: 'F', penalty: 100, count: 5, p0Blocked: true },
            security: { score: 86, grade: 'B', penalty: 7, count: 1, p0Blocked: false },
            wiring: { score: 85, grade: 'B', penalty: 8, count: 2, p0Blocked: false },
            uxDesign: { score: 83, grade: 'B', penalty: 9, count: 2, p0Blocked: false },
            testsCi: { score: 81, grade: 'B', penalty: 10, count: 3, p0Blocked: false },
          },
          counterfactuals: [{ label: 'Закрыть все P0', target: 'severity:P0', count: 1, projectedScore: 62, scoreGain: 34 }],
          delta: {
            healthDelta: -5,
            newFindings: [{ severity: 'P0', category: 'security', title: '<script>xss</script>', filePath: 'src/a.mjs', lineStart: 12, fingerprint: 'fp-1', snippetHash: 'v2:abcdef1234567890', verificationState: 'VERIFIED' }],
          },
        },
      },
    },
  }, { impJournal: { activeSubindex: 'reliability', triageIdx: 0 } });

  assert.doesNotMatch(html, /style\s*=/i);
  assert.doesNotMatch(html, /<script>xss<\/script>/i);
  assert.match(html, /data-audit-analytics="v2"/);
  assert.match(html, /Потолок P0/);
  assert.match(html, /\+34 \(→ 62\)/);
  assert.match(html, /audit-run-combine/);
  assert.match(html, /audit-run-hygiene/);
  assert.match(html, /audit-suppress-finding/);
  assert.match(html, /v2:abcdef1234/);
  assert.match(html, /is-triage-focus/);

  // Negative toast contract: ok:false MUST emit err toast, never green
  const toasts = [];
  const state = { activeTab: 'improvement-journal', impJournal: { subtab: 'analytics', triageRowCount: 3, triageIdx: 0 } };
  const failingTransport = { callTool: async () => ({ ok: false, guidance: 'COMBINE_FAIL' }) };
  const deps = { state, transport: failingTransport, addToast: (msg, level) => toasts.push({ msg, level }), render: () => {}, refreshDashboard: async () => {} };

  for (const act of ['audit-run-combine', 'audit-run-diff', 'audit-suppress-finding', 'audit-load-vendors', 'audit-load-hotspots', 'audit-plan-waves', 'audit-load-trace', 'audit-run-hygiene']) {
    toasts.length = 0;
    await handleAuditAnalyticsAction(act, { dataset: { profile: 'A1', fp: 'fp-1', runA: 'AUD-0001', runB: 'AUD-0002' } }, deps);
    assert.equal(toasts.at(-1)?.level, 'err', `${act} must emit err toast on ok:false`);
  }

  // Keyboard triage j/k moves index, supports KeyJ/KeyK (Cyrillic layout), initial k -> last, ignores editable inputs
  assert.equal(handleAuditKeyboardTriage({ key: 'j', target: { tagName: 'INPUT' }, preventDefault() {} }, deps), false);
  assert.equal(state.impJournal.triageIdx, 0);
  state.impJournal.triageIdx = -1;
  assert.equal(handleAuditKeyboardTriage({ code: 'KeyK', key: 'л', target: { tagName: 'DIV' }, preventDefault() {} }, deps), true);
  assert.equal(state.impJournal.triageIdx, 2);
  assert.equal(handleAuditKeyboardTriage({ code: 'KeyJ', key: 'о', target: { tagName: 'DIV' }, preventDefault() {} }, deps), true);
  assert.equal(state.impJournal.triageIdx, 0);
});

test('T-615 IMM-08: audit-combine-wave3 invokes app_improvement_journal_action through ModuleRegistry.invokeTool with schema validation', async () => {
  const { ModuleRegistry } = await import('../src/modules/registry.mjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-imm08-acw3-'));
  try {
    const reg = new ModuleRegistry([createImprovementJournalModule()]);
    const res = await reg.invokeTool('app_improvement_journal_action', { action: 'stats', projectId: 'v2:test' }, { roots: { dataDir: dir, v2Root: REPO_ROOT } });
    assert.equal(res.ok, true);
    await assert.rejects(
      () => reg.invokeTool('app_improvement_journal_action', { action: 'stats', __bogusKey: 1 }, { roots: { dataDir: dir, v2Root: REPO_ROOT } }),
      /INVALID_TOOL_ARGS/,
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
