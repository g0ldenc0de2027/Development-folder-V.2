import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCompactSearchProjection,
  planAndApplyOwnerRepair,
  reduceHybridSearchPaginationState,
  runProgressiveMemorySearch,
  validateStrictObservationEvent,
} from '../src/core/wave-c-progressive-memory.mjs';
import {
  classifyAgentSeed,
  collectBranchSummaryEntries,
  createEpochStatusStreamState,
  createSessionRuntimeLifecycle,
  deriveDeterministicChildWorkflowId,
  evaluateExecdStreamOutcome,
  evaluateReplaySafeEnqueue,
  projectWorkflowListMetadata,
  serializeSafeEnvAssignment,
} from '../src/core/wave-c-cockpit-durable.mjs';
import { buildWaveCMemoryDiagnostics } from '../src/modules/knowledge-base.mjs';
import { buildWaveCCockpitDiagnostics } from '../src/modules/queue-workbenches.mjs';
import { createEpochTransportCursor } from '../src/ui/transport.mjs';

test('T-592 progressive search, compact projection, repair & strict observation validator (DF-MEM-16,17, DF-OBS-34, AP-099,100)', () => {
  const rows = [
    { id: '1', kind: 'observation', title: 'noise entry', createdAtMs: 100 },
    { id: '2', kind: 'summary', title: 'hybrid router cache key', createdAtMs: 200 },
    { id: '3', kind: 'observation', title: 'exact token cache', createdAtMs: 300 },
  ];
  const idx = runProgressiveMemorySearch({ rows, query: 'router cache', limit: 2, stage: 'index' });
  assert.equal(idx.items[0].id, '2');
  const tl = runProgressiveMemorySearch({ rows, stage: 'timeline', anchorId: '2', depthBefore: 1, depthAfter: 1 });
  assert.equal(tl.items.length, 3);

  assert.equal(buildCompactSearchProjection(rows, {}, { aborted: true }).errorCode, 'CANCELLED');
  const proj = buildCompactSearchProjection([{ id: '2', body: 'x'.repeat(300) }], { '2': ['3'] }, { relationLookupFailed: true });
  assert.equal(proj.ok, true);
  assert.equal(proj.items[0].truncated, true);
  assert.equal(proj.items[0].relations, undefined);

  const denied = planAndApplyOwnerRepair({ mutations: [], sessions: {}, actorAuthorized: false, apply: true });
  assert.equal(denied.ok, false);
  assert.equal(planAndApplyOwnerRepair({ mutations: [], sessions: {}, actorAuthorized: false, apply: 'false' }).errorCode, 'INVALID_APPLY_FLAG');
  assert.equal(planAndApplyOwnerRepair({ mutations: [], sessions: {}, actorAuthorized: false, apply: 1 }).errorCode, 'INVALID_APPLY_FLAG');
  const noDir = planAndApplyOwnerRepair({
    mutations: [{ seq: 2, sessionId: 's1', project: '', payloadProject: 'p1', disposition: 'pending' }],
    sessions: { s1: { project: 'p1' } },
    actorAuthorized: true,
    apply: true,
  });
  assert.equal(noDir.actions.length, 0);
  const repaired = planAndApplyOwnerRepair({
    mutations: [{ seq: 1, sessionId: 's1', project: '', payloadProject: 'p1', directory: '/d', disposition: 'pending' }],
    sessions: { s1: { project: 'p1', directory: '/d' } },
    actorAuthorized: true,
    apply: true,
  });
  assert.equal(repaired.actions.length, 1);
  assert.equal(repaired.mutations[0].project, 'p1');
  assert.equal(planAndApplyOwnerRepair({
    mutations: repaired.mutations,
    sessions: { s1: { project: 'p1', directory: '/d' } },
    actorAuthorized: true,
    apply: true,
  }).actions.length, 0);

  assert.equal(validateStrictObservationEvent({ contentSessionId: 's1', projectId: 'p1', extra: 1 }).ok, false);
  assert.equal(validateStrictObservationEvent({ contentSessionId: 's1', projectId: 'p1', sourceAdapter: 'x'.repeat(65) }).ok, false);
  const inherited = Object.create({ contentSessionId: 's1', projectId: 'p1' });
  assert.equal(validateStrictObservationEvent(inherited).reasonCode, 'SCOPE_FIELDS_REQUIRED');
  const cyclic = { contentSessionId: 's1', projectId: 'p1' };
  cyclic.toolInput = cyclic;
  assert.equal(validateStrictObservationEvent(cyclic).reasonCode, 'UNSERIALIZABLE_PAYLOAD');
  assert.equal(validateStrictObservationEvent({ contentSessionId: 's1', projectId: 'p1', toolInput: 1n }).reasonCode, 'UNSERIALIZABLE_PAYLOAD');
  assert.equal(validateStrictObservationEvent({ contentSessionId: 's1', projectId: 'p1', toolInput: 'x'.repeat(50) }, { maxBytes: Number.NaN }).ok, true);
  assert.equal(validateStrictObservationEvent({ contentSessionId: 's1', projectId: 'p1', sourceAdapter: 'codex' }).ok, true);

  assert.equal(runProgressiveMemorySearch({ rows: [null, { id: 0, title: 'zero' }], query: 'zero', limit: Infinity, candidateWindow: Infinity }).items[0].id, '0');
  assert.equal(buildCompactSearchProjection([{ id: 0, body: 'zero' }], { '0': ['1', '2'] }).items[0].id, '0');

  const p1 = reduceHybridSearchPaginationState({ phase: 'ready', busy: true, offset: 20, limit: 20 }, { type: 'HYBRID_UNAVAILABLE' });
  assert.equal(p1.keywordOnly, true);
  assert.equal(p1.offset, 0);
  assert.equal(p1.limit, 40);
  const pMut = reduceHybridSearchPaginationState({ phase: 'loading', busy: true, refreshPending: true }, { type: 'RESOLVE', items: [{ id: '1' }] });
  assert.equal(pMut.phase, 'loading');
  assert.equal(pMut.busy, true);
  assert.equal(pMut.refreshPending, false);
});

test('T-592 branching tree, stage-before-teardown, WS epoch cursor, AgentSeed & durable enqueue (DF-AGT-43,47..49, DF-UI-25, DF-OBS-35)', () => {
  const nodes = {
    root: { id: 'root', parentId: null, readFiles: ['a.mjs'] },
    b1: { id: 'b1', parentId: 'root', readFiles: ['b.mjs'], modifiedFiles: ['b.mjs'] },
    b2: { id: 'b2', parentId: 'root', readFiles: ['c.mjs'] },
  };
  const sum = collectBranchSummaryEntries({ nodesById: nodes, oldLeafId: 'b1', newLeafId: 'b2' });
  assert.equal(sum.commonAncestorId, 'root');
  assert.deepEqual(sum.modifiedFiles, ['b.mjs']);

  const rt = createSessionRuntimeLifecycle({ name: 'old', pendingWriteId: 'w1' });
  assert.equal(rt.takeUnreportedDiagnostics([{ type: 'warn', message: 'm' }]).length, 1);
  assert.equal(rt.takeUnreportedDiagnostics([{ type: 'warn', message: 'm' }]).length, 0);
  assert.equal(rt.swapRuntime(null, { stageOk: false }).active.name, 'old');
  assert.equal(rt.swapRuntime({ name: 'bad' }, { stageOk: 'false' }).active.name, 'old');
  assert.equal(rt.swapRuntime(rt.getState().active, { stageOk: true }).reasonCode, 'IDENTITY_NOOP');
  assert.equal(rt.swapRuntime({ name: 'new' }, { stageOk: true }).active.name, 'new');

  const ws = createEpochStatusStreamState(100);
  assert.equal(ws.shouldAcceptProbeReply(0), false);
  assert.equal(ws.applyFrame({ kind: 'open' }).action, 'opened');
  assert.equal(ws.applyFrame({ kind: 'status', id: 'w1', status: 'running', epoch: 1, revision: '5' }).action, 'updated');
  assert.equal(ws.applyFrame({ kind: 'status', id: 'w1', status: 'idle', epoch: '1', revision: '4' }).action, 'ignored_stale');
  assert.equal(ws.applyFrame({ kind: 'status', id: 'w1', status: 'idle', epoch: '1', revision: Number.MAX_SAFE_INTEGER + 1 }).action, 'ignored_invalid');
  assert.equal(ws.applyFrame({ kind: 'status', id: 'w1', status: 'idle', epoch: '2', revision: '1' }).action, 'ignored_epoch_mismatch');
  assert.equal(ws.applyFrame({ kind: 'resync', epoch: '2' }).action, 'resync_required');
  assert.equal(ws.applyFrame({ kind: 'status', id: 'w1', status: 'idle', epoch: '1', revision: '99' }).action, 'ignored_retired_epoch');
  const s1 = ws.nextProbeSeq();
  const s2 = ws.nextProbeSeq();
  assert.equal(ws.shouldAcceptProbeReply(s1), false);
  assert.equal(ws.shouldAcceptProbeReply(s2), true);
  ws.applyFrame({ kind: 'close' }, 200);
  assert.equal(ws.shouldAcceptProbeReply(s2), false);

  assert.equal(classifyAgentSeed([], 'id1').allowTitleFallback, true);
  assert.equal(classifyAgentSeed([{ instanceId: 'id1', kind: 'agent', name: 'p1' }, { instanceId: 'id1', kind: 'agent', name: 'p2' }], 'id1').state, 'NO_UNIQUE_AGENT');
  assert.equal(classifyAgentSeed([{ instanceId: 'id1', kind: 'agent', name: 'p1' }], 'id1').state, 'AGENT');

  assert.equal(deriveDeterministicChildWorkflowId({ parentWorkflowId: 'p', stepSeq: 2, shardKey: 'a' }), deriveDeterministicChildWorkflowId({ parentWorkflowId: 'p', stepSeq: 2, shardKey: 'a' }));
  assert.notEqual(
    deriveDeterministicChildWorkflowId({ parentWorkflowId: 'a', stepSeq: 1, shardKey: '2|b' }),
    deriveDeterministicChildWorkflowId({ parentWorkflowId: 'a|1', stepSeq: 2, shardKey: 'b' }),
  );
  assert.throws(() => deriveDeterministicChildWorkflowId({ parentWorkflowId: 'p', stepSeq: Number.MAX_SAFE_INTEGER + 1, shardKey: 'a' }), RangeError);
  assert.equal(evaluateReplaySafeEnqueue({ inStep: true }).errorCode, 'INVALID_ENQUEUE_FROM_STEP');
  assert.equal(evaluateReplaySafeEnqueue({ recordedStep: {}, requestedName: '' }).errorCode, 'INVALID_REPLAY_RECORD');
  assert.equal(evaluateReplaySafeEnqueue({ recordedStep: { functionName: 'foo', childWorkflowId: 'wf-1' }, requestedName: 'bar' }).errorCode, 'UNEXPECTED_STEP_REPLAY_MISMATCH');
  assert.equal(evaluateReplaySafeEnqueue({ recordedStep: { functionName: 'foo', childWorkflowId: 'wf-1', deadlineMs: 777 }, requestedName: 'foo' }).deadlineMs, 777);
  assert.equal(evaluateReplaySafeEnqueue({ parentDeadlineMs: null, explicitTimeoutMs: undefined }).deadlineMs, null);
  assert.equal(evaluateReplaySafeEnqueue({ parentDeadlineMs: 999, explicitTimeoutMs: null }).deadlineMs, null);
  assert.equal(evaluateReplaySafeEnqueue({ explicitTimeoutMs: 500, nowMs: 1000 }).deadlineMs, 1500);
  assert.equal(projectWorkflowListMetadata([{ id: '1', name: 'wf', status: 'OK', input: 'secret' }])[0].input, undefined);

  assert.equal(evaluateExecdStreamOutcome([{ type: 'stdout' }]).errorCode, 'COMMAND_STREAM_INCOMPLETE');
  assert.equal(evaluateExecdStreamOutcome([{ type: 'complete' }]).errorCode, 'INVALID_EXIT_CODE');
  assert.equal(evaluateExecdStreamOutcome([{ type: 'complete', exitCode: 2 }]).ok, false);
  assert.equal(evaluateExecdStreamOutcome([{ type: 'complete', exitCode: 0 }]).ok, true);
  const envOut = serializeSafeEnvAssignment('TOKEN', "a'$HOME$(whoami)`id`");
  assert.equal(envOut.literalValue, "a'$HOME$(whoami)`id`");
  assert.equal(envOut.serialized, "TOKEN='a'\\''$HOME$(whoami)`id`'");
  assert.deepEqual(envOut.envEntry, { key: 'TOKEN', value: "a'$HOME$(whoami)`id`" });

  assert.equal(typeof buildWaveCMemoryDiagnostics, 'function');
  assert.equal(typeof buildWaveCCockpitDiagnostics, 'function');
  assert.equal(typeof createEpochTransportCursor, 'function');

  const memDiag = buildWaveCMemoryDiagnostics({
    search: { rows: [{ id: 'a', title: 'alpha cache' }], query: 'alpha', stage: 'index' },
    results: [{ id: 'a', body: 'hello' }],
    event: { contentSessionId: 's1', projectId: 'p1', sourceAdapter: 'codex' },
    paginationState: { phase: 'ready', busy: true, offset: 10, limit: 10 },
    paginationEvent: { type: 'HYBRID_UNAVAILABLE' },
  });
  assert.equal(memDiag.progressiveSearch.items[0].id, 'a');
  assert.equal(memDiag.compactProjection.ok, true);
  assert.equal(memDiag.observationValidation.ok, true);
  assert.equal(memDiag.paginationState.keywordOnly, true);

  const cockpitDiag = buildWaveCCockpitDiagnostics({
    branch: { nodesById: nodes, oldLeafId: 'b1', newLeafId: 'b2' },
    panes: [{ instanceId: 'id1', kind: 'agent', name: 'p1' }],
    instanceId: 'id1',
    workflows: [{ id: 'w1', name: 'sync', status: 'OK', input: 'secret' }],
    streamEvents: [{ type: 'complete', exitCode: 0 }],
    envKey: 'TOKEN',
    envValue: "v'$HOME",
  });
  assert.equal(cockpitDiag.branchSummary.commonAncestorId, 'root');
  assert.equal(cockpitDiag.agentSeed.state, 'AGENT');
  assert.equal(cockpitDiag.workflowList[0].input, undefined);
  assert.equal(cockpitDiag.streamOutcome.ok, true);
  assert.equal(cockpitDiag.envCheck.literalValue, "v'$HOME");

  const cursor = createEpochTransportCursor(1000);
  const f1 = cursor.applyServerFrame({ type: 'ready', epoch: 'e1', revision: '9007199254740993', nowMs: 1100 });
  assert.equal(f1.accepted, true);
  assert.equal(f1.action, 'epoch_reset');
  assert.equal(cursor.getState().outage.since, 1000);
  assert.equal(cursor.getState().outage.graceFrom, 1100);
  const fStale = cursor.applyServerFrame({ type: 'ready', epoch: 'e1', revision: '9007199254740992', nowMs: 1200 });
  assert.equal(fStale.accepted, false);
  assert.equal(fStale.action, 'ignored_stale');
  assert.equal(cursor.getState().outage.graceFrom, 1100);
  assert.equal(cursor.applyServerFrame({ type: 'ready', epoch: 'e2', revision: 'bad', nowMs: 1250 }).action, 'ignored_invalid_revision');
  assert.equal(cursor.getState().epoch, 'e1');
  const pPre = cursor.nextProbeSeq();
  const fResync = cursor.applyServerFrame({ type: 'resync', epoch: 'e2', nowMs: 1300 });
  assert.equal(fResync.action, 'resync_required');
  assert.equal(cursor.shouldAcceptProbeReply(pPre), false);
  assert.equal(cursor.getState().epoch, 'e2');
  assert.equal(cursor.getState().revision, null);
  const disc = cursor.markDisconnected(1400);
  assert.equal(disc.mode, 'disconnected');
  const pDisc = cursor.nextProbeSeq();
  const rec = cursor.markReconnected(1500);
  assert.equal(rec.mode, 'ready');
  assert.equal(cursor.shouldAcceptProbeReply(pDisc), false);
  assert.equal(rec.outage.since, 1000);
  assert.equal(rec.outage.graceFrom, 1500);
  const recClear = cursor.markReconnected(1600, { clearOutage: true });
  assert.equal(recClear.outage, null);
  const p1 = cursor.nextProbeSeq();
  const p2 = cursor.nextProbeSeq();
  assert.equal(cursor.shouldAcceptProbeReply(p1), false);
  assert.equal(cursor.shouldAcceptProbeReply(p2), true);
  assert.equal(cursor.shouldAcceptProbeReply(0), false);
});
