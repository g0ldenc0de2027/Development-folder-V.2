import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  computeAdaptiveCosineFloor,
  cosineSimilarityInt16,
  decomposeLongPrompt,
  formatOnelineScan,
  fuseHybridRrf,
  hasRetrievalSubject,
  hybridRankCatalogRecords,
  quantizeUnitVectorInt16,
  quotaRoundRobinByBlockType,
  safeStemToken,
  tokenizeProtected,
} from '../src/core/kb-hybrid-search.mjs';
import {
  applySleepConsolidation,
  classifyMemorySentenceZeroLlm,
  combineDecisionSafe,
  computeVersionFreeStackSig,
  createPointerReceipt,
  orderAvailableEnginesIdleFirst,
  packIndependentBatches,
  planSleepConsolidation,
  reconcileDeathCondition,
  reconcileStagedByVersionKey,
  rescueCompactCoverage,
  selectMemoryModel,
  shouldTriggerSleepConsolidation,
  undoSleepConsolidation,
  verifyPointerReceipt,
} from '../src/core/kb-provenance-consolidation.mjs';
import { recallKbContext } from '../src/core/fleet-prompt-runner.mjs';
import { createKnowledgeBaseModule } from '../src/modules/knowledge-base.mjs';
import { createImprovementJournalModule } from '../src/modules/improvement-journal.mjs';
import { openImprovementJournalStore } from '../src/core/improvement-journal-store.mjs';

test('T-587 kb-hybrid-search: stemming, product protection, prompt decomposition & continuation guard', () => {
  assert.equal(safeStemToken('billing'), 'billing');
  assert.equal(safeStemToken('booking'), 'booking');
  assert.equal(safeStemToken('settings'), 'settings');
  assert.equal(safeStemToken('процессинга'), 'процессинг');

  const toks = tokenizeProtected('GitHub AutoCalibrate camelCaseToken DeepSeek');
  assert.ok(toks.includes('github'));
  assert.ok(toks.includes('autocalibrate'));
  assert.ok(toks.includes('deepseek'));
  assert.ok(toks.includes('camel'));
  assert.ok(toks.includes('case'));

  assert.equal(hasRetrievalSubject('давай дальше'), false);
  assert.equal(hasRetrievalSubject('ок'), false);
  assert.equal(hasRetrievalSubject('continue'), false);
  assert.equal(hasRetrievalSubject('проверь контракт kb-hybrid-search'), true);

  const longPrompt = Array.from({ length: 40 }, (_, i) => `Проверка подсистемы номер ${i + 1} для поиска в БЗ`).join('. ');
  const clauses = decomposeLongPrompt(longPrompt, { minChars: 95, maxClauses: 32 });
  assert.equal(clauses.length, 32);
  assert.deepEqual(decomposeLongPrompt('короткий запрос'), ['короткий запрос']);
});

test('T-587 kb-hybrid-search: int16 vectors, adaptive RRF fusion, diversity, round-robin & oneline scan', () => {
  const vA = quantizeUnitVectorInt16([3, 4, 0, 0]);
  const vB = quantizeUnitVectorInt16([3, 4, 0.01, 0]);
  const vOrth = quantizeUnitVectorInt16([0, 0, 1, 0]);
  assert.ok(Math.abs(cosineSimilarityInt16(vA, vB) - 1) < 1e-3);
  assert.ok(Math.abs(cosineSimilarityInt16(vA, vOrth)) < 1e-3);

  assert.equal(computeAdaptiveCosineFloor(0.8, { minCosine: 0.25, maxGapFromTop: 0.14 }), 0.66);
  assert.equal(computeAdaptiveCosineFloor(0.3, { minCosine: 0.25, maxGapFromTop: 0.14 }), 0.25);

  const fused = fuseHybridRrf({
    exactAndHits: [{ id: 'doc-1', title: 'Exact', conversationId: 'c1' }],
    softOrHits: [
      { id: 'doc-1', title: 'Exact', conversationId: 'c1' },
      { id: 'doc-2', title: 'Same conv dup', conversationId: 'c1' },
      { id: 'doc-3', title: 'Other conv', conversationId: 'c2' },
    ],
    vectorHits: [
      { id: 'doc-1', title: 'Exact', cosine: 0.85, conversationId: 'c1' },
      { id: 'doc-low', title: 'Tail noise', cosine: 0.4, conversationId: 'c3' },
    ],
    scope: 'all',
    maxPerConversation: 1,
    limit: 5,
  });
  assert.equal(fused.items[0].id, 'doc-1');
  assert.equal(fused.items.some((x) => x.id === 'doc-2'), false);
  assert.equal(fused.items.some((x) => x.id === 'doc-low'), false);

  const pool = [
    ...Array.from({ length: 10 }, (_, i) => ({ id: `tr-${i}`, blockType: 'tool_result' })),
    { id: 'p-1', blockType: 'prose' },
    { id: 'p-2', blockType: 'prose' },
    { id: 'p-3', blockType: 'prose' },
    { id: 'c-1', blockType: 'code' },
  ];
  const balanced = quotaRoundRobinByBlockType(pool, { limit: 6 });
  assert.ok(balanced.filter((x) => x.blockType === 'prose').length >= 3);

  const scan = formatOnelineScan(Array.from({ length: 25 }, (_, i) => ({ id: `r-${i}`, title: `Record ${i}`, score: 0.5 })), { cursor: 0, limit: 5 });
  assert.equal(scan.status, 'Resume');
  assert.equal(scan.crowded, true);
  assert.equal(scan.nextCursor, 5);
  assert.equal(scan.lines.length, 5);
});

test('T-587 kb-provenance-consolidation: receipts, batch packing, reversible sleep, Zero-LLM policy & death-condition', () => {
  const turns = [
    { role: 'user', text: 'First secret-free question about SQLite locks' },
    { role: 'assistant', text: 'Use immutable=1 fallback in read-only sandbox' },
    { role: 'user', text: 'Follow-up verification note' },
  ];
  const receipt = createPointerReceipt({
    sourceId: 'sess-42',
    startTurn: 0,
    endTurn: 1,
    startRole: turns[0].role,
    startText: turns[0].text,
    endRole: turns[1].role,
    endText: turns[1].text,
    createdAtIso: '2026-12-29T20:00:00Z',
  });
  const receiptJson = JSON.stringify(receipt);
  assert.ok(!receiptJson.includes('SQLite locks'));
  assert.ok(!receiptJson.includes('immutable=1'));
  const verified = verifyPointerReceipt(receipt, turns);
  assert.equal(verified.ok, true);
  assert.deepEqual(verified.windowIndices, [0, 1, 2]);
  const tampered = verifyPointerReceipt(receipt, [{ role: 'user', text: 'ALTERED' }, turns[1]]);
  assert.equal(tampered.ok, false);
  assert.equal(tampered.reason, 'START_HASH_MISMATCH');

  const batches = packIndependentBatches([
    { topicKey: 'a', targetIds: ['1'] },
    { topicKey: 'b', targetIds: ['2'] },
    { topicKey: 'a', targetIds: ['3'] },
  ]);
  assert.equal(batches.length, 2);
  assert.equal(batches[0].items.length, 2);

  assert.equal(shouldTriggerSleepConsolidation({ changedSinceTidy: 14 }), false);
  assert.equal(shouldTriggerSleepConsolidation({ changedSinceTidy: 15 }), true);

  const merged = combineDecisionSafe(
    { choice: 'Option A', pros: ['Old pro A'], cons: ['Old con A'] },
    { choice: 'Option B', pros: ['New pro B'], cons: [] },
  );
  assert.deepEqual(merged.pros, ['New pro B']);
  assert.equal(merged.supersededChoices[0].choice, 'Option A');
  assert.deepEqual(merged.supersededChoices[0].pros, ['Old pro A']);

  const versionBuckets = reconcileStagedByVersionKey([
    { id: '1', title: 'Wave 2 migration T-587' },
    { id: '2', title: 'Wave 3 security T-588' },
  ]);
  assert.equal(Object.keys(versionBuckets).length, 2);

  const recs = [
    { id: 'rec-a', kind: 'decision', title: 'Same Topic v2', status: 'accepted', decision: { choice: 'A', pros: ['proA'], cons: [] } },
    { id: 'rec-b', kind: 'decision', title: 'Same Topic v2', status: 'accepted', decision: { choice: 'B', pros: ['proB'], cons: [] } },
  ];
  const plan = planSleepConsolidation({ records: recs, runId: 'run-test' });
  assert.equal(plan.operations.length, 1);
  const applied = applySleepConsolidation(recs, plan, { nowIso: '2026-12-29T20:00:00Z' });
  assert.equal(applied.records[1].status, 'superseded');
  const undone = undoSleepConsolidation(applied.records, applied.revisions, 'run-test');
  assert.equal(undone.records[1].status, 'accepted');
  assert.equal(undone.restoredCount, 2);

  assert.equal(classifyMemorySentenceZeroLlm('Никогда не редактируй prod БД вручную').protected, true);
  assert.equal(classifyMemorySentenceZeroLlm('Просто информационная заметка').protected, false);

  const rescue = rescueCompactCoverage(
    [
      'Always keep threshold 0.6 and cap 32 clauses during retrieval',
      'Casual remark about weather',
    ],
    'Keep threshold during retrieval',
  );
  assert.equal(rescue.protectedTotal, 1);
  assert.equal(rescue.coveredCount, 0);
  assert.deepEqual(rescue.missingProtected[0].missingAnchors, ['0.6', '32']);

  const ordered = orderAvailableEnginesIdleFirst([
    { id: 'busy', circuitOpen: false, activeJobs: 2, avgLatencyMs: 100 },
    { id: 'open', circuitOpen: true, activeJobs: 0, avgLatencyMs: 10 },
    { id: 'idle', circuitOpen: false, activeJobs: 0, avgLatencyMs: 300 },
  ]);
  assert.equal(ordered[0].id, 'idle');
  assert.equal(selectMemoryModel({ ownerTier: 'pro', requestedTier: 'lite' }).tier, 'pro');
  assert.equal(selectMemoryModel({ ownerTier: 'pro', requestedTier: 'lite' }).downgradedPrevented, true);

  const sig1 = computeVersionFreeStackSig('Error at app.mjs:10:5 in v1.2.3 commit a1b2c3d4');
  const sig2 = computeVersionFreeStackSig('Error at app.mjs:99:1 in v9.8.7 commit deadbeef');
  assert.ok(sig1);
  assert.equal(sig1, sig2);
  assert.equal(computeVersionFreeStackSig('   '), '');

  const dcNonInv = reconcileDeathCondition({ id: 'F-1' }, [
    { id: 'F-1', outcome: 'valid', ts: '2026-12-29T10:00:00Z' },
    { id: 'F-1', outcome: 'timeout', ts: '2026-12-29T11:00:00Z' },
    { id: 'F-1', outcome: 'blocked', ts: '2026-12-29T12:00:00Z' },
  ], { nowMs: Date.parse('2026-12-29T13:00:00Z') });
  assert.equal(dcNonInv.status, 'live');
  assert.equal(dcNonInv.ignoredNonInvalidatingCount, 2);

  const dcTie = reconcileDeathCondition({ id: 'F-1' }, [
    { id: 'F-1', outcome: 'valid', ts: '2026-12-29T10:00:00Z' },
    { id: 'F-1', outcome: 'invalidated', ts: '2026-12-29T10:00:00Z' },
  ]);
  assert.equal(dcTie.status, 'invalidated');
  assert.equal(dcTie.tieInvalidated, true);

  const dcMal = reconcileDeathCondition({ id: 'F-1' }, [{ id: 'F-1', outcome: 'valid', ts: 'bad-ts' }]);
  assert.equal(dcMal.status, 'live_stale');
});

test('T-587 live runtime wiring: recallKbContext, app_kb_action Wave 2, and auto_promote_local_kb', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 't587-wave2-'));
  try {
    const v2Root = path.join(tmpDir, 'v2');
    const dataDir = path.join(tmpDir, 'data');
    await fs.mkdir(path.join(v2Root, 'knowledge'), { recursive: true });
    await fs.mkdir(dataDir, { recursive: true });
    await fs.writeFile(
      path.join(v2Root, 'knowledge', 'catalog.json'),
      JSON.stringify({
        schemaVersion: 1,
        records: [
          { id: 'rec-1', kind: 'decision', title: 'SQLite WAL billing lock policy', summary: 'Use immutable=1 for read-only billing sandbox', status: 'accepted' },
          { id: 'rec-2', kind: 'decision', title: 'SQLite WAL billing lock policy', summary: 'Duplicate policy record v2', status: 'accepted' },
        ],
      }),
      'utf8',
    );

    const skipped = await recallKbContext({ roots: { v2Root }, queryText: 'давай дальше' });
    assert.equal(skipped.skippedNoSubject, true);
    assert.equal(skipped.refs.length, 0);

    const recalled = await recallKbContext({ roots: { v2Root }, queryText: 'SQLite billing lock', limit: 3 });
    assert.ok(recalled.refs.length >= 1);
    assert.ok(recalled.refs[0].title.includes('billing'));

    const kbMod = createKnowledgeBaseModule();
    const kbTool = kbMod.tools.find((t) => t.name === 'app_kb_action');
    const ctx = { roots: { v2Root, dataDir }, store: { appendOperatorAudit: async () => {} } };

    const hyb = await kbTool.handler({ action: 'hybrid_recall', query: 'SQLite billing', format: 'oneline', limit: 5 }, ctx);
    assert.equal(hyb.ok, true);
    assert.ok(hyb.lines.length >= 1);

    const prev = await kbTool.handler({ action: 'sleep_consolidate', mode: 'preview', runId: 't587-r1', changedSinceTidy: 16 }, ctx);
    assert.equal(prev.ok, true);
    assert.equal(prev.shouldTrigger, true);
    assert.equal(prev.plan.operations.length, 1);

    const app = await kbTool.handler({ action: 'sleep_consolidate', mode: 'apply', runId: 't587-r1' }, ctx);
    assert.equal(app.ok, true);
    assert.equal(app.revisionsRecorded, 1);

    const und = await kbTool.handler({ action: 'sleep_consolidate', mode: 'undo', runId: 't587-r1' }, ctx);
    assert.equal(und.ok, true);
    assert.equal(und.restoredCount, 1);

    const rc = await kbTool.handler({ action: 'verify_receipt', sourceId: 's1', turns: [{ role: 'user', text: 'hello' }] }, ctx);
    assert.equal(rc.ok, true);
    const rv = await kbTool.handler({ action: 'verify_receipt', receipt: rc.receipt, turns: [{ role: 'user', text: 'hello' }] }, ctx);
    assert.equal(rv.ok, true);

    const resq = await kbTool.handler({ action: 'compact_rescue', clauses: ['Never drop limit 15'], compactedText: 'Drop limit' }, ctx);
    assert.equal(resq.ok, true);
    assert.equal(resq.missingProtected.length, 1);

    // Improvement Journal auto_promote_local_kb advances kb_tier from journal -> local_kb
    const journalStore = openImprovementJournalStore({ dataDir });
    const up = journalStore.upsertFinding({
      projectId: 'v2:main',
      projectName: 'Development folder V.2',
      title: 'Fix SQLite lock guard',
      description: 'Fixed lock handling with regression test',
      category: 'reliability',
      severity: 'P2',
    });
    journalStore.transitionStatus(up.item.id, {
      status: 'fixed',
      actor: 'owner',
      guardTest: 'control-center/test/t587-wave2-second-brain.test.mjs',
    });
    journalStore.close();

    const ijMod = createImprovementJournalModule();
    const ijTool = ijMod.tools.find((t) => t.name === 'app_improvement_journal_action');
    const ijCtx = { roots: { v2Root, dataDir }, store: { appendOperatorAudit: async () => {} } };

    const dry = await ijTool.handler({ action: 'auto_promote_local_kb', dryRun: true }, ijCtx);
    assert.equal(dry.ok, true);
    assert.equal(dry.candidateCount, 1);

    const prom = await ijTool.handler({ action: 'auto_promote_local_kb', limit: 5 }, ijCtx);
    assert.equal(prom.ok, true);
    assert.equal(prom.promotedCount, 1);

    const got = await ijTool.handler({ action: 'get', id: up.item.id }, ijCtx);
    assert.equal(got.item.kbTier, 'local_kb');
    assert.ok(got.deathCondition);
    assert.ok(got.memoryClass);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('T-587 hybridRankCatalogRecords handles exact AND vs soft-OR deterministically', () => {
  const res = hybridRankCatalogRecords(
    [
      { id: 'both', title: 'Alpha Beta Guide', summary: 'Complete guide' },
      { id: 'one', title: 'Alpha Only', summary: 'Partial guide' },
    ],
    'Alpha Beta',
    { limit: 5 },
  );
  assert.equal(res.items[0].id, 'both');
  assert.equal(res.items[0].exactMatched, true);
  assert.equal(res.items[1].id, 'one');
  assert.equal(res.items[1].exactMatched, false);
});

test('T-615 IMM-08: t587 invokes app_kb_action through ModuleRegistry.invokeTool with schema validation', async () => {
  const { ModuleRegistry } = await import('../src/modules/registry.mjs');
  const reg = new ModuleRegistry([createKnowledgeBaseModule()]);
  const res = await reg.invokeTool('app_kb_action', { action: 'contradiction_check' }, { roots: { v2Root: os.tmpdir(), kbRoot: '' } });
  assert.equal(res.ok, true);
  await assert.rejects(
    () => reg.invokeTool('app_kb_action', { action: 'contradiction_check', __bogusKey: 1 }, { roots: { v2Root: os.tmpdir(), kbRoot: '' } }),
    /INVALID_TOOL_ARGS/,
  );
});
