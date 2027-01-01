import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildPromptCacheKey,
  compileContextPack,
  resolvePlaceholders,
} from '../src/context/context-compiler.mjs';
import {
  buildContractsLock,
  evaluateAmbiguityBreaker,
  extractRepoMap,
  verifyContractsLock,
} from '../src/context/repo-map.mjs';
import {
  evaluateScalingHeuristic,
  runWorkflowHooks,
  scheduleParallelDagWave,
  validateLeadWriteAssignment,
  writeSetsOverlap,
} from '../src/scheduler/dag-scheduler.mjs';
import { ResourceGovernor } from '../src/scheduler/resource-governor.mjs';
import { CrEngine } from '../src/scheduler/cr-engine.mjs';
import { ArtifactBus } from '../src/bus/artifact-bus.mjs';
import { spawnJobBoundProcess } from '../src/runtime/job-object.mjs';

test('T-279 #1: ContextCompiler preserves T_rules/AC never truncated, enforces W_context, logs dropped[], caps skills, and blocks fuzzy cache', () => {
  const resolved = resolvePlaceholders('Rule={{SPEC:R1}} Lock={{CONTRACT:API}} Hint={{LESSON:L1}} Missing={{SPEC:NOPE}}', {
    'SPEC:R1': 'StrictTypes',
    'CONTRACT:API': 'v2',
    'LESSON:L1': 'UseLF',
  });
  assert.equal(resolved, 'Rule=StrictTypes Lock=v2 Hint=UseLF Missing={{SPEC:NOPE}}');

  assert.throws(
    () => compileContextPack({ fuzzySemanticCacheRequested: true }),
    (err) => err.code === 'ERR_FUZZY_CACHE_FORBIDDEN_FOR_CODEGEN',
  );

  // T_rules + task + reserves > windowTokens -> BLOCKED_CONTEXT (never silently truncate T_rules)
  assert.throws(
    () => compileContextPack({
      windowTokens: 2048,
      rulesText: 'R'.repeat(4000),
      acceptanceCriteria: ['AC-1'],
      taskText: 'Implement module',
    }),
    (err) => err.code === 'BLOCKED_CONTEXT',
  );

  // Normal budget with overflow optional items + >3 skills -> T_rules kept intact, excess logged to dropped[]
  const pack = compileContextPack({
    projectId: 'proj-alpha',
    scope: 'wave-2',
    specEpoch: 3,
    modelId: 'gpt-6.2-sol',
    windowTokens: 4000,
    rulesText: 'Mandatory rules: {{SPEC:R1}}',
    acceptanceCriteria: ['AC-01: keep all rules', 'AC-02: audit'],
    taskText: 'Implement DAG scheduler',
    placeholders: { 'SPEC:R1': 'NEVER_TRUNCATE' },
    skills: [
      { id: 's1', tokens: 600, priority: 10 },
      { id: 's2', tokens: 600, priority: 8 },
      { id: 's3', tokens: 600, priority: 5 }, // exceeds 1500 skill token cap
      { id: 's4', tokens: 100, priority: 2 }, // fits within 1500 tokens (1300) and count 3
      { id: 's5', tokens: 50, priority: 1 },  // exceeds 3 count cap
    ],
    retrievalItems: [
      { id: 'ret-hi', tokens: 200, relevance: 0.9 },
      { id: 'ret-lo', tokens: 2500, relevance: 0.1 }, // exceeds W_context
    ],
  });

  assert.ok(pack.rulesText.includes('NEVER_TRUNCATE'));
  assert.equal(pack.acceptanceCriteria.length, 2);
  assert.ok(pack.totalTokens <= pack.windowTokens);
  assert.equal(pack.skills.length, 3);
  assert.ok(pack.dropped.some((d) => d.id === 's3' && d.reason === 'skill_token_cap'));
  assert.ok(pack.dropped.some((d) => d.id === 's5' && d.reason === 'skill_count_cap'));
  assert.ok(pack.dropped.some((d) => d.id === 'ret-lo' && d.reason === 'context_budget'));

  const k1 = buildPromptCacheKey({ projectId: 'p1', scope: 's1', specEpoch: 1, modelId: 'm1' });
  const k2 = buildPromptCacheKey({ projectId: 'p1', scope: 's1', specEpoch: 2, modelId: 'm1' });
  assert.notEqual(k1.hash, k2.hash);
});

test('T-279 #2: RepoMap, S2-AUTO Ambiguity Breaker, and T-000 Contracts Lock catch drift', () => {
  const map = extractRepoMap([
    { path: 'src/b.mjs', content: 'export class Engine {}\nexport const VERSION = 1;' },
    { path: 'src/a.mjs', content: 'export async function runTask() {}\nfunction internal() {}' },
  ]);
  assert.equal(map.filesCount, 2);
  assert.equal(map.symbolsCount, 3);
  assert.equal(map.entries[0].path, 'src/a.mjs');
  assert.equal(map.entries[0].symbols[0].name, 'runTask');

  const ambShort = evaluateAmbiguityBreaker({ text: 'Build quick auth endpoint with Stripe money flow' });
  assert.equal(ambShort.requiresAssumptionsCard, true);
  assert.equal(ambShort.allowSilentFreeze, false);
  assert.equal(ambShort.riskLevel, 'Standard/Full');

  const clearWords = Array.from({ length: 90 }, (_, i) => `spec${i}`).join(' ');
  const ambClear = evaluateAmbiguityBreaker({ structuredTokens: 90, text: clearWords });
  assert.equal(ambClear.requiresAssumptionsCard, false);
  assert.equal(ambClear.allowSilentFreeze, true);

  const lock = buildContractsLock([
    { path: 'contracts/openapi.yaml', content: 'openapi: 3.1.0\ninfo: {title: Demo, version: 1.0.0}' },
    { path: 'docs/ADR-001.md', content: '# ADR 1\nUse SQLite WAL.' },
  ]);
  assert.equal(verifyContractsLock(lock, [
    { path: 'docs/ADR-001.md', content: '# ADR 1\nUse SQLite WAL.' },
    { path: 'contracts/openapi.yaml', content: 'openapi: 3.1.0\ninfo: {title: Demo, version: 1.0.0}' },
  ]).ok, true);

  assert.throws(
    () => verifyContractsLock(lock, [
      { path: 'contracts/openapi.yaml', content: 'openapi: 3.1.0\ninfo: {title: Tampered}' },
      { path: 'docs/ADR-001.md', content: '# ADR 1\nUse SQLite WAL.' },
    ]),
    (err) => err.code === 'ERR_CONTRACT_DRIFT',
  );
});

test('T-279 #3: Parallel write_set DAG launches 12 enabled GREEN agents simultaneously, blocks disabled/RED, serializes overlaps, and enforces ResourceGovernor', async () => {
  assert.equal(writeSetsOverlap(['src/api/**'], ['src/api/users.mjs']), true);
  assert.equal(writeSetsOverlap(['src/api/users.mjs'], ['src/ui/app.mjs']), false);

  const agents = [];
  for (let i = 1; i <= 12; i += 1) {
    agents.push({ providerId: `green-${i}`, modelId: 'm1', enabled: true, healthLight: 'GREEN', maxConcurrent: 1, capabilities: ['code'] });
  }
  agents.push({ providerId: 'disabled-1', modelId: 'm1', enabled: false, healthLight: 'GREEN', capabilities: ['code'] });
  agents.push({ providerId: 'red-1', modelId: 'm1', enabled: true, healthLight: 'RED', capabilities: ['code'] });

  const tasks = [];
  for (let i = 1; i <= 12; i += 1) {
    tasks.push({ taskId: `T-${i}`, writeSet: [`src/mod-${i}/`], requiredCapabilities: ['code'] });
  }
  tasks.push({ taskId: 'T-overlap', writeSet: ['src/mod-1/index.mjs'], requiredCapabilities: ['code'] });
  tasks.push({ taskId: 'T-dep', dependsOn: ['T-2'], writeSet: ['src/mod-dep/'], requiredCapabilities: ['code'] });

  const gov = new ResourceGovernor({ freeRamMbFn: () => 32768, cpuCountFn: () => 24, reserveCpuCores: 2, ramPerWorkerMb: 512 });
  const wave = scheduleParallelDagWave({ tasks, agents, resourceGovernor: gov });

  assert.equal(wave.assigned.length, 12);
  assert.ok(wave.assigned.every((a) => a.providerId.startsWith('green-')));
  assert.equal(wave.waiting.find((w) => w.taskId === 'T-overlap').reason, 'WRITE_SET_CONFLICT');
  assert.equal(wave.waiting.find((w) => w.taskId === 'T-dep').reason, 'UNMET_DAG_DEPENDENCY');

  const tightGov = new ResourceGovernor({ freeRamMbFn: () => 180, cpuCountFn: () => 8 });
  assert.equal(tightGov.computeAvailableSlots().pressured, true);
  assert.throws(() => tightGov.assertDispatchCapacity(0), (err) => err.code === 'ERR_RESOURCE_PRESSURE');
});

test('T-279 #4: Lead Write-Capable, WORKFLOW.md sandbox-gated hooks, N=1 heuristic, CR-Engine, and bounded ArtifactBus', async () => {
  await assert.rejects(
    runWorkflowHooks('before_run', { before_run: async () => 'ran' }, { sandboxReady: false }),
    (err) => err.code === 'ERR_SANDBOX_REQUIRED_FOR_HOOK',
  );
  const hookOk = await runWorkflowHooks('before_run', { before_run: async () => 'ok' }, { sandboxReady: true });
  assert.equal(hookOk.ran, true);

  const lead = { providerId: 'antigravity', vendorFamily: 'google', enabled: true, healthLight: 'GREEN', isLead: true, leadWriteCapable: true };
  assert.throws(
    () => validateLeadWriteAssignment({ agent: lead, task: { taskId: 'T-L', writeSet: ['src/lead/'] }, reviewer: { providerId: 'codex', vendorFamily: 'google', selfReview: false } }),
    (err) => err.code === 'ERR_LEAD_REQUIRES_CROSS_VENDOR_REVIEW',
  );
  assert.equal(
    validateLeadWriteAssignment({
      agent: lead,
      task: { taskId: 'T-L', writeSet: ['src/lead/'] },
      activeAssignments: [{ taskId: 'T-W', writeSet: ['src/worker/'] }],
      reviewer: { providerId: 'codex', vendorFamily: 'openai', selfReview: false },
    }).mode,
    'LEAD_HYBRID',
  );

  const revertN1 = evaluateScalingHeuristic({
    taskClass: 'crud-endpoint',
    singleWorkerFirstPassRate: 0.80,
    swarmHistory: [{ workersCount: 3, firstPassRate: 0.85 }, { workersCount: 3, firstPassRate: 0.88 }],
  });
  assert.equal(revertN1.action, 'REVERT_TO_N1');
  assert.equal(revertN1.recommendedN, 1);

  const cr = new CrEngine({ currentSpecEpoch: 2 });
  const blast = cr.applyChangeRequest({
    title: 'Split auth contract',
    changedPaths: ['src/auth/'],
    breakingContract: true,
    activeTasks: [
      { taskId: 'T-10', writeSet: ['src/auth/login.mjs'], branch: 'task/T-10', headSha: 'deadbeef' },
      { taskId: 'T-11', writeSet: ['src/billing/invoice.mjs'], branch: 'task/T-11' },
    ],
  });
  assert.equal(blast.crId, 'CR-0001');
  assert.equal(blast.newEpoch, 3);
  assert.equal(blast.classifications[0].classification, 'INVALIDATED');
  assert.equal(blast.classifications[0].archiveRef, 'archive/T-10-epoch-2');
  assert.equal(blast.classifications[1].classification, 'UNAFFECTED');

  const bus = new ArtifactBus();
  const ref = bus.putArtifact({ kind: 'diff', content: '+ export const x = 1;' });
  assert.ok(bus.getArtifact(ref.sha256));
  assert.throws(
    () => bus.postMessage({ threadId: 'th-1', fromAgent: 'w1', toAgent: 'w2', cc: [], summary: 'hi' }),
    (err) => err.code === 'ERR_BUS_MISSING_CHIEF_CC',
  );
  assert.throws(
    () => bus.postMessage({ threadId: 'th-1', fromAgent: 'w1', toAgent: 'w2', cc: ['chief_ai'], binding: true, summary: 'hi' }),
    (err) => err.code === 'ERR_BUS_BINDING_FORBIDDEN',
  );
  const posted = bus.postMessage({ threadId: 'th-1', fromAgent: 'w1', toAgent: 'w2', cc: ['chief_ai'], hopCount: 2, summary: 'See artifact', artifactRefs: [ref.sha256] });
  assert.equal(posted.status, 'NON_BINDING_PROPOSAL');
});

test('T-279 #5: Codex security regressions (case/dot/wildcard overlap, Lead missing reviewer in DAG, negative reserves, tokens:0 spoof, NaN RAM, hop reset)', () => {
  // 1. writeSetsOverlap handles dot-segments, repeated slashes, interior wildcards, and Windows case aliases
  assert.equal(writeSetsOverlap(['src/api/../auth/login.mjs'], ['src/auth/*.mjs']), true);
  assert.equal(writeSetsOverlap(['src//api///users.mjs'], ['src/*/users.mjs']), true);
  if (process.platform === 'win32') {
    assert.equal(writeSetsOverlap(['SRC/Api/Users.mjs'], ['src/api/users.mjs']), true);
  }

  // 2. scheduleParallelDagWave refuses to assign Lead without valid cross-vendor reviewer
  const leadOnlyWave = scheduleParallelDagWave({
    tasks: [{ taskId: 'T-LEAD', writeSet: ['src/lead-only/'] }],
    agents: [{ providerId: 'antigravity', vendorFamily: 'google', enabled: true, healthLight: 'GREEN', isLead: true, leadWriteCapable: true }],
  });
  assert.equal(leadOnlyWave.assigned.length, 0);
  assert.equal(leadOnlyWave.waiting[0].reason, 'NO_ELIGIBLE_GREEN_ENABLED_AGENT');

  // 3. ContextCompiler rejects negative reserves and prevents tokens:0 content bloat bypass
  assert.throws(
    () => compileContextPack({ reserves: { safety: -500 } }),
    (err) => err.code === 'ERR_INVALID_CONTEXT_RESERVE',
  );
  const packSpoof = compileContextPack({
    windowTokens: 3000,
    skills: [{ id: 'bloated', tokens: 0, text: 'S'.repeat(8000) }],
  });
  assert.equal(packSpoof.skills.length, 0);
  assert.equal(packSpoof.dropped[0].reason, 'skill_token_cap');

  // 4. ResourceGovernor fails closed on NaN free RAM
  const nanGov = new ResourceGovernor({ freeRamMbFn: () => Number.NaN, cpuCountFn: () => 8 });
  assert.equal(nanGov.computeAvailableSlots().allowedSlots, 0);
  assert.equal(nanGov.computeAvailableSlots().pressured, true);

  // 5. RepoMap skips block comments & includes named re-exports cleanly
  const rmap = extractRepoMap([
    {
      path: 'src/index.mjs',
      content: '/*\nexport function fakeInComment() {}\n*/\nexport { alpha, beta as gamma } from "./lib.mjs";\nexport function realFn() {}',
    },
  ]);
  const names = rmap.entries[0].symbols.map((s) => s.name);
  assert.equal(names.includes('fakeInComment'), false);
  assert.ok(names.includes('alpha') && names.includes('gamma') && names.includes('realFn'));

  // 6. CrEngine commits atomically on failure without incrementing specEpoch
  const crAtomic = new CrEngine({ currentSpecEpoch: 5 });
  assert.throws(
    () => crAtomic.applyChangeRequest({ title: 'Broken CR', activeTasks: [{ missingTaskId: true }] }),
    (err) => err.code === 'ERR_CR_INVALID_TASK_ITEM',
  );
  assert.equal(crAtomic.specEpoch, 5);
  assert.equal(crAtomic.changeRequests.length, 0);

  // 7. ArtifactBus monotonic server-side hop count resists caller hop reset to 0
  const bus2 = new ArtifactBus({ maxHops: 2 });
  bus2.postMessage({ threadId: 't-sec', fromAgent: 'a', toAgent: 'b', cc: ['chief_ai'], hopCount: 0, summary: 'm0' });
  bus2.postMessage({ threadId: 't-sec', fromAgent: 'b', toAgent: 'a', cc: ['chief_ai'], hopCount: 0, summary: 'm1' });
  bus2.postMessage({ threadId: 't-sec', fromAgent: 'a', toAgent: 'b', cc: ['chief_ai'], hopCount: 0, summary: 'm2' });
  assert.throws(
    () => bus2.postMessage({ threadId: 't-sec', fromAgent: 'b', toAgent: 'a', cc: ['chief_ai'], hopCount: 0, summary: 'm3' }),
    (err) => err.code === 'ERR_BUS_MAX_HOPS_EXCEEDED',
  );
});

test('A3-06 / A3-12: MRV scheduler preserves scarce specialists and job-object reports honest OS cleanup semantics', async () => {
  const wave = scheduleParallelDagWave({
    tasks: [
      { taskId: 'T-GEN', writeSet: ['a.js'], requiredCapabilities: [] },
      { taskId: 'T-SPEC', writeSet: ['b.js'], requiredCapabilities: ['rust'] },
    ],
    agents: [
      { providerId: 'codex', modelId: 'gpt-5', enabled: true, healthLight: 'GREEN', capabilities: ['rust', 'sql'] },
      { providerId: 'claude', modelId: 'sonnet', enabled: true, healthLight: 'GREEN', capabilities: [] },
    ],
  });
  assert.equal(wave.assigned.length, 2, 'Both tasks must schedule in parallel when scarcity-first matching is used');
  assert.equal(wave.waiting.length, 0);
  const specAsgn = wave.assigned.find((a) => a.taskId === 'T-SPEC');
  const genAsgn = wave.assigned.find((a) => a.taskId === 'T-GEN');
  assert.equal(specAsgn.providerId, 'codex');
  assert.equal(genAsgn.providerId, 'claude');

  const spawned = spawnJobBoundProcess(process.execPath, ['-e', 'setTimeout(() => {}, 10000)']);
  assert.equal(spawned.osJobObjectBound, false);
  assert.ok(['win32_taskkill_tree', 'posix_pgid_sigkill'].includes(spawned.cleanupMechanism));
  const killRes = await spawned.terminate();
  assert.equal(killRes.killed, true);
});

test('T-614 IMP-0348: non-mutating MRV scan avoids splice index corruption, blocks non-write lead, enforces governorSlots & hook sandbox', async () => {
  // 1. Backward splice regression: earlier task blocked by writeSet / incompat agent must NOT shift bestTask selection
  const res = scheduleParallelDagWave({
    tasks: [
      { taskId: 'T-CONFLICT', writeSet: ['shared.js'], requiredCapabilities: [] },
      { taskId: 'T-NO-AGENT', writeSet: ['x.js'], requiredCapabilities: ['quantum'] },
      { taskId: 'T-OK-1', writeSet: ['a.js'], requiredCapabilities: ['js'] },
      { taskId: 'T-OK-2', writeSet: ['b.js'], requiredCapabilities: [] },
    ],
    activeTasks: [{ taskId: 'T-ACT', writeSet: ['shared.js'] }],
    agents: [
      { providerId: 'p1', modelId: 'm1', enabled: true, healthLight: 'GREEN', capabilities: ['js'] },
      { providerId: 'p2', modelId: 'm2', enabled: true, healthLight: 'GREEN', capabilities: [] },
    ],
    governorSlots: 4,
  });
  assert.deepEqual(res.assigned.map((a) => a.taskId).sort(), ['T-OK-1', 'T-OK-2']);
  assert.equal(res.waiting.find((w) => w.taskId === 'T-CONFLICT')?.reason, 'WRITE_SET_CONFLICT');
  assert.equal(res.waiting.find((w) => w.taskId === 'T-NO-AGENT')?.reason, 'NO_ELIGIBLE_GREEN_ENABLED_AGENT');

  // 2. Lead agent with leadWriteCapable=false must be rejected
  const leadRes = scheduleParallelDagWave({
    tasks: [{ taskId: 'T-LEAD', writeSet: ['src/core.mjs'], requiredCapabilities: [] }],
    agents: [{ providerId: 'lead', modelId: 'neon', enabled: true, healthLight: 'GREEN', isLead: true, leadWriteCapable: false, capabilities: [] }],
  });
  assert.equal(leadRes.assigned.length, 0);
  assert.equal(leadRes.waiting[0]?.reason, 'NO_ELIGIBLE_GREEN_ENABLED_AGENT');

  // 3. Exact governorSlots boundary (active + assigned === governorSlots blocks extra task)
  const capRes = scheduleParallelDagWave({
    tasks: [
      { taskId: 'T-CAP-1', writeSet: ['c1.js'], requiredCapabilities: [] },
      { taskId: 'T-CAP-2', writeSet: ['c2.js'], requiredCapabilities: [] },
    ],
    agents: [
      { providerId: 'a1', modelId: 'm1', enabled: true, healthLight: 'GREEN', capabilities: [] },
      { providerId: 'a2', modelId: 'm2', enabled: true, healthLight: 'GREEN', capabilities: [] },
    ],
    resourceGovernor: { computeAvailableSlots: () => ({ allowedSlots: 1 }) },
  });
  assert.equal(capRes.assigned.length, 1);
  assert.equal(capRes.waiting[0]?.reason, 'RESOURCE_GOVERNOR_LIMIT');

  // 4. before_run hook requires sandboxReady=true
  await assert.rejects(
    () => runWorkflowHooks('before_run', [], { sandboxReady: false }),
    (err) => err.code === 'ERR_SANDBOX_REQUIRED_FOR_HOOK',
  );
  await assert.rejects(
    () => runWorkflowHooks('after_create', [], { sandboxReady: false }),
    (err) => err.code === 'ERR_SANDBOX_REQUIRED_FOR_HOOK',
  );
});
