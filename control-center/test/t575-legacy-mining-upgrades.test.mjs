import test from 'node:test';
import assert from 'node:assert/strict';

import { ProcessSupervisor } from '../src/core/process-supervisor.mjs';
import {
  checkWriteSetConflicts,
  normalizeWriteSetPattern,
  writeSetPatternsOverlap,
} from '../src/core/worktree-guard.mjs';
import {
  buildFleetAnalytics,
  createUsageEconomicsModule,
  estimateProjectEffort,
} from '../src/modules/usage-economics.mjs';

test('T-575: ProcessSupervisor stopJob returns honest ADR-0013 receipt fields', async () => {
  const sup = new ProcessSupervisor();
  const missing = await sup.stopJob('job-does-not-exist');
  assert.equal(missing.stopped, false);
  assert.equal(missing.result, 'failed');
  assert.equal(missing.killedTree, false);
  assert.equal(missing.ownershipProof, 'none');

  const already = await sup.killPidTree(99999999);
  assert.equal(already.killed, true);
  assert.equal(already.result, 'already_exited');
  assert.equal(already.ownershipProof, 'none');
});

test('T-575: declarative write_set_locks detect glob overlaps and reject traversal', () => {
  assert.equal(normalizeWriteSetPattern('.\\src\\core\\index.mjs'), 'src/core/index.mjs');
  assert.throws(() => normalizeWriteSetPattern(''), /WRITE_SET_PATTERN_EMPTY/);
  assert.throws(() => normalizeWriteSetPattern('../escape.mjs'), /WRITE_SET_PATTERN_TRAVERSAL/);

  assert.equal(writeSetPatternsOverlap('src/core/', 'src/core/auth.mjs'), true);
  assert.equal(writeSetPatternsOverlap('src/core/*.mjs', 'src/core/auth.mjs'), true);
  assert.equal(writeSetPatternsOverlap('src/*/auth.mjs', 'src/core/*.mjs'), true);
  assert.equal(writeSetPatternsOverlap('src/**/*.mjs', 'src/ui/app.mjs'), true);
  assert.equal(writeSetPatternsOverlap('src/core/a.mjs', 'src/ui/b.mjs'), false);
  assert.equal(writeSetPatternsOverlap('src/core/*.mjs', 'src/ui/*.mjs'), false);

  const res = checkWriteSetConflicts(
    [
      { projectId: 'df-v2', taskId: 'T-100', writeSet: ['src/core/'] },
      { projectId: 'other-proj', taskId: 'T-101', writeSet: ['src/core/auth.mjs'] },
      { projectId: 'df-v2', taskId: 'T-200', writeSet: ['src/core/auth.mjs'] },
    ],
    { projectId: 'df-v2', taskId: 'T-200', writeSet: ['src/core/auth.mjs'] },
  );
  assert.equal(res.hasConflict, true);
  assert.deepEqual(res.conflictingTasks, ['df-v2:t-100']);
  assert.equal(res.overlaps.length, 1);

  const clean = checkWriteSetConflicts(
    [{ projectId: 'df-v2', taskId: 'T-100', writeSet: ['src/core/'] }],
    { projectId: 'df-v2', taskId: 'T-200', writeSet: ['docs/'] },
  );
  assert.equal(clean.ok, true);
  assert.equal(clean.hasConflict, false);

  const malformed = checkWriteSetConflicts(
    [{ projectId: 'df-v2', taskId: 'T-bad', writeSet: [] }],
    { projectId: 'df-v2', taskId: 'T-200', writeSet: ['docs/'] },
  );
  assert.equal(malformed.hasConflict, true);
  assert.equal(malformed.overlaps[0].reason, 'MALFORMED_WRITE_SET_LOCK');
});

test('T-575: FinOps costPerFirstPassSuccessUsd and estimateProjectEffort report honest empirical quantiles', async () => {
  const analytics = buildFleetAnalytics({
    adapters: { all: { codex: { displayName: 'Codex', defaultChannel: 'CLI', models: [{ id: 'gpt-6.3-astra' }] } } },
    controlConfig: { agents: { codex: { enabled: true, channel: 'CLI', model: 'gpt-6.3-astra' } } },
    scoreboard: { agents: [] },
    snap: { byProvider: { codex: { windows: { allTime: { totalTokens: 10000, estimatedApiCostUsd: 2.0, cacheSavingsUsd: 0.5 } } } } },
    arbiterLedger: {
      telemetryRows: [
        { providerId: 'codex', modelId: 'gpt-6.3-astra', channel: 'CLI', runsTotal: 10, firstPassCount: 8, costUsdTotal: 2.0, compositeScore: 88 },
      ],
    },
    cachedFreshness: {},
  });
  const row = analytics.leaderboard.find((r) => r.providerId === 'codex');
  assert.ok(row);
  // T-618 / IMP-0351: session (2.0) and ARBITER (2.0) are not double-counted -> 2.0 / 8 = 0.25
  assert.equal(row.costPerFirstPassSuccessUsd, 0.25);

  const illustrative = estimateProjectEffort({
    projectClass: 'C2',
    interfaceType: 'desktop',
    mandatoryRequirements: 30,
    optionalRequirements: 10,
    historicalProjects: [
      { effectiveRequirements: 20, calendarDays: 4, agentComputeHours: 8, humanReviewHours: 2 },
    ],
  });
  assert.equal(illustrative.percentilesAreEmpirical, false);
  assert.equal(illustrative.confidence, 'illustrative_scenarios');
  assert.equal(illustrative.effectiveRequirements, 33.5);
  assert.ok(illustrative.forecasts.p80.calendarDays > illustrative.forecasts.p50.calendarDays);
  assert.ok(illustrative.forecasts.p95.calendarDays > illustrative.forecasts.p80.calendarDays);

  const empirical = estimateProjectEffort({
    projectClass: 'C2',
    interfaceType: 'web',
    mandatoryRequirements: 20,
    optionalRequirements: 0,
    historicalProjects: [
      { effectiveRequirements: 10, calendarDays: 2, agentComputeHours: 5, humanReviewHours: 1 },
      { effectiveRequirements: 20, calendarDays: 4, agentComputeHours: 10, humanReviewHours: 2 },
      { effectiveRequirements: 10, calendarDays: 2, agentComputeHours: 5, humanReviewHours: 1 },
    ],
  });
  assert.equal(empirical.percentilesAreEmpirical, true);
  assert.equal(empirical.confidence, 'empirical');
  assert.equal(empirical.basedOnProjectsCount, 3);
  assert.equal(empirical.forecasts.p50.calendarDays, 4);
  assert.equal(empirical.forecasts.p80.calendarDays, 4);
  assert.equal(empirical.forecasts.p95.calendarDays, 4);
  assert.equal(empirical.forecasts.p50.agentComputeHours, 10);

  const spread = estimateProjectEffort({
    projectClass: 'C2',
    interfaceType: 'web',
    mandatoryRequirements: 10,
    optionalRequirements: 0,
    historicalProjects: [
      { effectiveRequirements: 10, calendarDays: 1, agentComputeHours: 2, humanReviewHours: 1 },
      { effectiveRequirements: 10, calendarDays: 3, agentComputeHours: 6, humanReviewHours: 2 },
      { effectiveRequirements: 10, calendarDays: 9, agentComputeHours: 18, humanReviewHours: 5 },
    ],
  });
  assert.equal(spread.forecasts.p50.calendarDays, 3);
  assert.ok(spread.forecasts.p80.calendarDays > spread.forecasts.p50.calendarDays);
  assert.ok(spread.forecasts.p95.calendarDays > spread.forecasts.p80.calendarDays);

  const mod = createUsageEconomicsModule();
  const estTool = mod.tools.find((t) => t.name === 'app_estimate_project_effort');
  assert.ok(estTool);
  assert.deepEqual(estTool.visibility, ['app', 'model']);
  const toolOut = await estTool.handler({ projectClass: 'C1', interfaceType: 'cli', mandatoryRequirements: 10, optionalRequirements: 0 });
  assert.equal(toolOut.ok, true);
  assert.equal(toolOut.estimate.projectClass, 'C1');
});

test('T-615 IMM-08: t575 invokes app_estimate_project_effort through ModuleRegistry.invokeTool with schema validation', async () => {
  const { ModuleRegistry } = await import('../src/modules/registry.mjs');
  const reg = new ModuleRegistry([createUsageEconomicsModule()]);
  const res = await reg.invokeTool('app_estimate_project_effort', { projectClass: 'C1', interfaceType: 'cli', mandatoryRequirements: 10, optionalRequirements: 0 }, {});
  assert.equal(res.ok, true);
  await assert.rejects(
    () => reg.invokeTool('app_estimate_project_effort', { projectClass: 'C1', __bogusKey: 1 }, {}),
    /INVALID_TOOL_ARGS/,
  );
});
