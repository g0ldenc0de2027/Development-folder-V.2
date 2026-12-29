import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildSessionSketchDigest } from '../src/core/cross-ide-handoff.mjs';
import { runFleetPrompt } from '../src/core/fleet-prompt-runner.mjs';
import { inferProjectAttribution } from '../src/core/improvement-journal-logic.mjs';
import { openImprovementJournalStore } from '../src/core/improvement-journal-store.mjs';
import { classifyLlmFailure, createLlmCircuitBreaker } from '../src/core/llm-circuit-breaker.mjs';
import {
  createRetainedEvidenceStore,
  decodeCatalogCursor,
  digestCanonicalCatalog,
  formatBriefDescription,
  HOT_TOOL_NAMES,
  paginateToolsCatalog,
} from '../src/core/mcp-economy.mjs';
import {
  buildUsageReceiptV2,
  readCodexLocalQuotaSnapshot,
  readUsageReceiptsDir,
  reconcileUsageReceipts,
  writeUsageReceiptAtomic,
} from '../src/core/usage-receipts.mjs';

async function withTempDir(prefix, fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  try {
    return await fn(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

test('T-586 Wave 0: inferProjectAttribution routes RadarScout, DCF and VK Shops away from v2:main', () => {
  assert.deepEqual(
    inferProjectAttribution({ projectId: 'v2:main', title: 'RadarScout: SEC-001 fix', filePaths: [] }),
    { projectId: 'radarscout:main', projectName: 'RadarScout Pro' },
  );
  assert.deepEqual(
    inferProjectAttribution({ projectId: 'v2:main', title: 'Fix query', filePaths: ['src/engines/pain-opportunity.mjs'] }),
    { projectId: 'radarscout:main', projectName: 'RadarScout Pro' },
  );
  assert.deepEqual(
    inferProjectAttribution({ projectId: 'v2:main', title: 'Core fix', filePaths: ['control-center/src/core/db.mjs'] }),
    { projectId: 'v2:main', projectName: 'v2:main' },
  );
  assert.deepEqual(
    inferProjectAttribution({ projectId: 'radarscout:main', projectName: 'Development folder V.2', title: 'Any' }),
    { projectId: 'radarscout:main', projectName: 'RadarScout Pro' },
  );
  assert.deepEqual(
    inferProjectAttribution({ projectId: 'v2:main', title: 'DCF v3: pipeline retry' }),
    { projectId: 'dcf:main', projectName: 'Digital Content Factory' },
  );
  assert.deepEqual(
    inferProjectAttribution({ projectId: 'v2:main', title: 'VK Shops: ad compliance check' }),
    { projectId: 'vk-shops:main', projectName: 'VK Shops' },
  );
});

test('T-586 Wave 0: ImprovementJournalStore applies inferProjectAttribution on upsertFinding', async () => {
  await withTempDir('df-t586-journal-', async (dir) => {
    const store = openImprovementJournalStore(path.join(dir, 'journal.sqlite'));
    try {
      const res = store.upsertFinding({
        projectId: 'v2:main',
        projectName: 'Development folder V.2',
        title: 'RadarScout: missing busy_timeout in sqlite',
        filePaths: ['4. OSINT and DEEP RESEARCH PARSER/src/core/db.mjs'],
        category: 'bug',
        severity: 'P2',
      });
      assert.equal(res.item.projectId, 'radarscout:main');
      assert.equal(res.item.projectName, 'RadarScout Pro');
    } finally {
      store.close();
    }
  });
});

test('T-586 Wave 1.1: mcp-economy supports ?brief, progressive HOT_TOOL_NAMES, digest-bound cursors & stale rejection', () => {
  const shortTwoLine = 'First sentence.\nSecond sentence.\nThird verbose line dropped in brief mode.';
  const shortBrief = formatBriefDescription(shortTwoLine, 120);
  assert.equal(shortBrief, 'First sentence. — Second sentence.');
  assert.equal(shortBrief.includes('Third verbose line'), false);

  const longDesc = 'First sentence explaining tool behavior with lots of extra operational guidance for agents.\nSecond sentence with even more details.\nThird verbose line dropped in brief mode.\n' + 'x'.repeat(220);
  const brief = formatBriefDescription(longDesc, 120);
  assert.ok(brief.length <= 120);
  assert.ok(brief.endsWith('…'));
  assert.equal(brief.includes('Third verbose line'), false);

  const tools = [
    ...Array.from({ length: 18 }, (_, i) => ({ name: `app_extra_${String(i).padStart(2, '0')}`, description: longDesc, inputSchema: { type: 'object' } })),
    { name: 'open_control_center', description: longDesc, inputSchema: { type: 'object' } },
    { name: 'app_kb_action', description: longDesc, inputSchema: { type: 'object' } },
  ];

  // Default mode is 100% backwards compatible
  const full = paginateToolsCatalog(tools);
  assert.equal(full.tools.length, tools.length);
  assert.equal(full.nextCursor, null);

  // Progressive + brief returns only HOT tools first, then nextCursor walks the rest
  const page1 = paginateToolsCatalog(tools, { progressive: true, brief: true });
  assert.equal(page1.tools.length, 2);
  assert.ok(page1.tools.every((t) => HOT_TOOL_NAMES.has(t.name)));
  assert.ok(page1.tools.every((t) => t.description.length <= 160));
  assert.ok(page1.nextCursor);

  const decoded = decodeCatalogCursor(page1.nextCursor, page1.catalogDigest);
  assert.equal(decoded.offset, 2);

  const page2 = paginateToolsCatalog(tools, { progressive: true, brief: true, cursor: page1.nextCursor });
  assert.equal(page2.tools.length, 16);
  assert.ok(page2.nextCursor);

  const page3 = paginateToolsCatalog(tools, { progressive: true, brief: true, cursor: page2.nextCursor });
  assert.equal(page3.tools.length, 2);
  assert.equal(page3.nextCursor, null);

  // Stale catalog invalidates cursor
  const mutated = [...tools, { name: 'app_new_tool', description: 'New', inputSchema: { type: 'object' } }];
  assert.notEqual(digestCanonicalCatalog(tools), digestCanonicalCatalog(mutated));
  assert.throws(() => paginateToolsCatalog(mutated, { progressive: true, cursor: page1.nextCursor }), /INVALID_CURSOR_STALE_CATALOG/);
});

test('T-586 Wave 1.1: RetainedEvidenceStore retains oversized payloads with slicing, LRU and TTL', () => {
  const store = createRetainedEvidenceStore({ maxEntries: 2, inlineThresholdBytes: 200, ttlMs: 5000, defaultSliceLimit: 300 });
  const small = store.maybeRetain('short payload', { toolName: 'small', nowMs: 1000 });
  assert.equal(small.retained, false);

  const big = 'A'.repeat(250) + 'B'.repeat(250) + 'C'.repeat(100);
  const r1 = store.maybeRetain(big, { toolName: 'app_kb_action', nowMs: 1000 });
  assert.equal(r1.retained, true);
  assert.ok(r1.uri.startsWith('df://evidence/'));
  assert.equal(r1.byteLength, 600);

  const slice1 = store.readResource(`${r1.uri}?offset=0&limit=250`, { nowMs: 1100 });
  assert.equal(slice1.text, 'A'.repeat(250));
  assert.equal(slice1.hasMore, true);
  assert.equal(slice1.nextContinuation.offset, 250);

  const slice2 = store.readResource(`${r1.uri}?offset=250&limit=400`, { nowMs: 1200 });
  assert.equal(slice2.text, 'B'.repeat(250) + 'C'.repeat(100));
  assert.equal(slice2.hasMore, false);

  // LRU eviction when maxEntries=2 exceeded
  const r2 = store.maybeRetain('D'.repeat(250), { toolName: 't2', nowMs: 1300 });
  const r3 = store.maybeRetain('E'.repeat(250), { toolName: 't3', nowMs: 1400 });
  assert.equal(store.size(1500), 2);
  assert.throws(() => store.readResource(r1.uri, { nowMs: 1500 }), /UNKNOWN_EVIDENCE_URI/);
  assert.equal(store.readResource(r2.uri, { nowMs: 1500 }).text, 'D'.repeat(250));
  assert.equal(store.readResource(r3.uri, { nowMs: 1500 }).text, 'E'.repeat(250));

  // TTL expiry
  assert.equal(store.size(7000), 0);
});

test('T-586 Wave 1.2: usage-receipts v2.<sha256> rejects v1, redacts secrets, reconciles overlaps & preserves null cost', async () => {
  assert.throws(() => buildUsageReceiptV2({ providerId: 'codex', previousRef: 'v1.deadbeef' }), /UNHASHED_V1_RECEIPT_FORBIDDEN/);

  const r1 = buildUsageReceiptV2({
    providerId: 'codex',
    sessionId: 'sess-1',
    worktreeKey: 'wt-a',
    cursorStart: 0,
    cursorEnd: 100,
    tokens: { input: 1000, output: 200, cacheRead: 500 },
    costUsd: 0.05,
  });
  assert.match(r1.receiptId, /^v2\.[a-f0-9]{64}$/);
  assert.equal(r1.tokens.total, 1700);

  // Overlapping fork/worktree copy covering subset [10..90] must NOT double-count
  const rForkSub = buildUsageReceiptV2({
    providerId: 'codex',
    sessionId: 'sess-1',
    worktreeKey: 'wt-b',
    cursorStart: 10,
    cursorEnd: 90,
    previousRef: r1.receiptId,
    tokens: { input: 800, output: 100, cacheRead: 200 },
    costUsd: 0.03,
  });
  // Unpriced receipt preserves costUsd === null
  const rUnpriced = buildUsageReceiptV2({
    providerId: 'workbuddy',
    sessionId: 'sess-2',
    cursorStart: 0,
    cursorEnd: 50,
    tokens: { input: 300, output: 100, cacheRead: 0 },
    costUsd: null,
  });

  const rec = reconcileUsageReceipts([r1, r1, rForkSub, rUnpriced]);
  assert.equal(rec.receiptCount, 4);
  assert.equal(rec.uniqueIdCount, 3);
  assert.equal(rec.dedupedCount, 2);
  assert.equal(rec.droppedOverlapCount, 1);
  assert.equal(rec.totalTokens, 2100);
  assert.equal(rec.knownCostUsd, 0.05);
  assert.equal(rec.unpricedCount, 1);
  assert.equal(rec.totalCostUsd, null);

  await withTempDir('df-t586-receipts-', async (dir) => {
    const usageDir = path.join(dir, 'import-usage');
    const w1 = writeUsageReceiptAtomic(usageDir, r1);
    const w2 = writeUsageReceiptAtomic(usageDir, r1);
    assert.equal(w1.written, true);
    assert.equal(w2.deduplicated, true);
    writeUsageReceiptAtomic(usageDir, rUnpriced);

    const summary = readUsageReceiptsDir(dir);
    assert.equal(summary.available, true);
    assert.equal(summary.dedupedCount, 2);
    assert.equal(summary.totalTokens, 2100);
    assert.equal(summary.totalCostUsd, null);
  });
});

test('T-586 Wave 1.2: readCodexLocalQuotaSnapshot parses latest rate_limits from last 512 KB of rollout-*.jsonl', async () => {
  await withTempDir('df-t586-codex-', async (homeDir) => {
    const dayDir = path.join(homeDir, '.codex', 'sessions', '2026', '12', '29');
    await fs.mkdir(dayDir, { recursive: true });
    const rolloutPath = path.join(dayDir, 'rollout-2026-12-29T10-00-00-abc.jsonl');
    const lines = [
      JSON.stringify({ timestamp: '2026-12-29T10:00:00Z', payload: { rate_limits: { primary: { used_percent: 12, window_minutes: 300 } } } }),
      JSON.stringify({ type: 'noise', text: 'x'.repeat(200) }),
      JSON.stringify({
        timestamp: '2026-12-29T12:30:00Z',
        payload: {
          rate_limits: {
            primary: { used_percent: 64.5, window_minutes: 300, resets_at: 1798560000 },
            secondary: { used_percent: 88.2, window_minutes: 10080, resets_at: '2027-01-03T00:00:00Z' },
          },
        },
      }),
    ];
    await fs.writeFile(rolloutPath, lines.join('\n') + '\n', 'utf8');

    const snap = readCodexLocalQuotaSnapshot({ homeDir });
    assert.equal(snap.available, true);
    assert.equal(snap.source, 'codex_local_rollout');
    assert.equal(snap.primary.usedPercent, 64.5);
    assert.equal(snap.primary.windowMinutes, 300);
    assert.equal(snap.secondary.usedPercent, 88.2);
    assert.equal(snap.secondary.windowMinutes, 10080);
    assert.equal(snap.updatedAtUtc, '2026-12-29T12:30:00Z');
  });
});

test('T-586 Wave 1.3: LLM classifier & circuit breaker prevent concurrent escalation and misclassified 429/401/5xx', async () => {
  // 429 echoing "HTTP 402" MUST remain transient RATE_LIMIT
  assert.equal(classifyLlmFailure({ httpStatus: 429, stderr: 'upstream said HTTP 402' }).kind, 'RATE_LIMIT');
  // rpm/tpm/qps tokens MUST remain transient RATE_LIMIT
  assert.equal(classifyLlmFailure({ stderr: 'RESOURCE_EXHAUSTED: rpm limit exceeded quota_metric=foo' }).kind, 'RATE_LIMIT');
  // 401/403 and 5xx ignore quota phrases
  const auth = classifyLlmFailure({ httpStatus: 401, stderr: 'insufficient_quota fake phrase' });
  assert.equal(auth.kind, 'AUTH_ERROR');
  assert.equal(auth.tripBreaker, false);
  assert.equal(classifyLlmFailure({ httpStatus: 503, stderr: 'billing insufficient_quota' }).kind, 'SERVER_ERROR');
  // 413 and content refusal are neutral
  assert.equal(classifyLlmFailure({ httpStatus: 413, stderr: 'payload too large' }).tripBreaker, false);
  assert.equal(classifyLlmFailure({ stderr: 'content_policy refusal' }).tripBreaker, false);
  // Real 402 is hard billing
  assert.equal(classifyLlmFailure({ httpStatus: 402, stderr: 'payment required' }).kind, 'BILLING_EXHAUSTED');

  const breaker = createLlmCircuitBreaker({ cooldownLadderMs: [60_000, 300_000, 1_800_000] });
  const t0 = 1_000_000;
  // First outage trips to 60s
  const f1 = breaker.recordFailure('mimo', { httpStatus: 402 }, t0);
  assert.equal(f1.tripped, true);
  assert.equal(f1.cooldownMs, 60_000);
  // Concurrent in-flight failures hitting same 402 while OPEN must NOT escalate to 5m/30m
  const f2 = breaker.recordFailure('mimo', { httpStatus: 402 }, t0 + 100);
  const f3 = breaker.recordFailure('mimo', { httpStatus: 402 }, t0 + 200);
  assert.equal(f2.tripped, false);
  assert.equal(f3.tripped, false);
  assert.equal(breaker.getSnapshot(t0 + 500).mimo.trips, 1);
  assert.equal(breaker.canExecute('mimo', t0 + 500).allowed, false);

  // After 60s elapses, next failure escalates to 5m
  assert.equal(breaker.canExecute('mimo', t0 + 60_001).allowed, true);
  const f4 = breaker.recordFailure('mimo', { httpStatus: 429 }, t0 + 60_001);
  assert.equal(f4.cooldownMs, 300_000);
  assert.equal(f4.trips, 2);

  // Recovery resets ladder
  breaker.recordSuccess('mimo');
  assert.equal(breaker.getSnapshot(t0 + 60_001).mimo.trips, 0);

  // runFleetPrompt integration
  const runnerBreaker = createLlmCircuitBreaker({ cooldownLadderMs: [60_000] });
  const failRes = await runFleetPrompt({
    providerId: 'mimo',
    prompt: 'hi',
    circuitBreaker: runnerBreaker,
    cliExecutor: async () => ({ ok: false, stdout: '', stderr: 'HTTP 429 rate_limit', exitCode: 1 }),
  });
  assert.equal(failRes.ok, false);
  assert.equal(failRes.failureClass, 'RATE_LIMIT');
  assert.equal(failRes.circuitTripped, true);

  const blockedRes = await runFleetPrompt({
    providerId: 'mimo',
    prompt: 'hi again',
    circuitBreaker: runnerBreaker,
    cliExecutor: async () => { throw new Error('MUST_NOT_RUN'); },
  });
  assert.equal(blockedRes.errorCode, 'PROVIDER_CIRCUIT_OPEN');
});

test('T-586 Wave 1.4: buildSessionSketchDigest preserves anchors, respects maxChars & is deterministic', () => {
  const turns = [
    { role: 'user', text: 'Goal: migrate Desktop to full Control Center parity without stubs.' },
    { role: 'assistant', text: 'Chit chat filler '.repeat(40) },
    { role: 'assistant', text: 'Decision: ADR approved in tasks/T-583.md after exit=1 error in main.mjs.' },
    { role: 'assistant', text: 'More filler noise '.repeat(40) },
    { role: 'user', text: 'Ship PR #536 and confirm parity.' },
    { role: 'assistant', text: 'Merged f1b31cd, 3-way SHA-256 parity 100%, live E2E PASS.' },
  ];
  const d1 = buildSessionSketchDigest(turns, { maxChars: 900 });
  const d2 = buildSessionSketchDigest(turns, { maxChars: 900 });
  assert.deepEqual(d1, d2);
  assert.ok(d1.text.length <= 900);
  assert.ok(d1.text.includes('Goal: migrate Desktop'));
  assert.ok(d1.text.includes('Ship PR #536'));
  assert.ok(d1.text.includes('Merged f1b31cd'));
  assert.ok(d1.text.includes('ADR approved'));
  assert.equal(d1.anchors.firstUserIdx, 0);
  assert.equal(d1.anchors.lastUserIdx, 4);
  assert.equal(d1.anchors.lastAssistantIdx, 5);
  assert.ok(d1.omittedCount >= 1);
});
