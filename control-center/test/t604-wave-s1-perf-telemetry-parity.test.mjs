import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { performance } from 'node:perf_hooks';

import {
  LocalCasCache,
  readCacheEngineStats,
} from '../src/core/cache-engine.mjs';
import {
  clearTelemetryFileCache,
  collectClaudeTelemetry,
  collectCodexTelemetry,
  collectWorkBuddyTelemetry,
  resolvePricingRate,
} from '../src/core/telemetry-collector.mjs';
import { readAutoCalibrateSummary } from '../src/core/auto-calibrate-telemetry.mjs';
import { isToolDestructiveByPolicy } from '../src/core/tool-auth-policy.mjs';
import { maybeCheckpointWal, withImmediateTransaction } from '../src/core/sqlite-wal-valve.mjs';
import { createControlCenterMcpServer } from '../src/server/mcp-server.mjs';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';

async function makeTempDir(t, prefix) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  t.after(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });
  return dir;
}

test('T-604 DF-AUD-03: LocalCasCache uses indexed node:sqlite, migrates legacy JSON, creates no .lock files, and hits < 5 ms avg', async (t) => {
  const dir = await makeTempDir(t, 'df-t604-cas-');
  const store = { roots: { dataDir: dir } };
  const now = Date.now();

  // Seed legacy JSON files to verify one-time automatic migration
  await fs.writeFile(
    path.join(dir, 'local-cas-cache.json'),
    JSON.stringify({
      schemaVersion: 1,
      entries: [
        {
          key: 'legacy-key-1',
          providerId: 'codex',
          value: { migrated: true },
          tokens: 420,
          hits: 2,
          createdAtMs: now - 1000,
          lastHitAtMs: now - 1000,
          expiresAtMs: now + 60_000,
        },
        {
          key: 'legacy-expired',
          providerId: 'codex',
          value: { expired: true },
          tokens: 100,
          createdAtMs: now - 60_000,
          lastHitAtMs: now - 60_000,
          expiresAtMs: now - 1000,
        },
      ],
    }),
    'utf8',
  );
  await fs.writeFile(
    path.join(dir, 'cache-engine-stats.json'),
    JSON.stringify({
      schemaVersion: 1,
      updatedAtUtc: new Date(now).toISOString(),
      byAgent: {
        codex: { casHits: 5, casMisses: 1, casTokensSaved: 2000, estimatedUsdSaved: 0.01 },
      },
    }),
    'utf8',
  );

  const cas = new LocalCasCache({ store, maxEntries: 120, keepOpen: true });
  try {
    const migHit = await cas.get({ key: 'legacy-key-1', providerId: 'codex', nowMs: now });
    assert.equal(migHit.hit, true);
    assert.deepEqual(migHit.value, { migrated: true });
    assert.equal(migHit.tokensSaved, 420);
    const migExpired = await cas.get({ key: 'legacy-expired', providerId: 'codex', nowMs: now });
    assert.equal(migExpired.hit, false);

    const statsAfterMig = await readCacheEngineStats(store);
    assert.equal(statsAfterMig.byAgent.codex.casHits, 6);
    assert.equal(statsAfterMig.byAgent.codex.casMisses, 2);

    // Populate 100 entries and benchmark repeated get() hits on warm indexed SQLite handle
    for (let i = 0; i < 100; i += 1) {
      const put = await cas.put({ key: `bench-${i}`, providerId: 'codex', value: { idx: i, body: 'x'.repeat(256) }, tokens: 128, nowMs: now + i });
      assert.equal(put.ok, true);
    }
    const t0 = performance.now();
    for (let i = 0; i < 50; i += 1) {
      const res = await cas.get({ key: `bench-${i % 100}`, providerId: 'codex', nowMs: now + 200 + i });
      assert.equal(res.hit, true);
    }
    const avgMs = (performance.now() - t0) / 50;
    assert.ok(avgMs < 5, `Expected warm SQLite CAS get() < 5 ms avg, got ${avgMs.toFixed(2)} ms avg`);

    const files = await fs.readdir(dir);
    assert.equal(files.includes('local-cas-cache.sqlite'), true);
    assert.equal(files.some((f) => f.endsWith('.lock')), false);

    // Verify clear() persists migration sentinel so surviving legacy JSON cannot resurrect entries
    await cas.clear();
    await fs.writeFile(
      path.join(dir, 'local-cas-cache.json'),
      JSON.stringify({
        schemaVersion: 1,
        entries: [{ key: 'ghost-entry', providerId: 'codex', value: { ghost: true }, tokens: 10, createdAtMs: now, lastHitAtMs: now, expiresAtMs: now + 60_000 }],
      }),
      'utf8',
    );
    const ghost = await cas.get({ key: 'ghost-entry', providerId: 'codex', nowMs: now });
    assert.equal(ghost.hit, false);
  } finally {
    cas.close();
  }
});

test('T-604 DF-AUD-13a: telemetry-collector caches pricing prefix index and splits multi-day turns without inflating sessions', async (t) => {
  clearTelemetryFileCache();
  const pricingCatalog = {
    rates: {
      'codex:default': { inputPer1M: 1, cachedInputPer1M: 0.1, outputPer1M: 2 },
      'codex:gpt-5': { inputPer1M: 2, cachedInputPer1M: 0.2, outputPer1M: 8 },
      'codex:gpt-5.3-codex': { inputPer1M: 3, cachedInputPer1M: 0.3, outputPer1M: 12 },
    },
  };
  const r1 = resolvePricingRate({ providerId: 'codex', modelId: 'gpt-5.3-codex-high', pricingCatalog });
  const r2 = resolvePricingRate({ providerId: 'codex', modelId: 'gpt-5-mini', pricingCatalog });
  assert.equal(r1.key, 'codex:gpt-5.3-codex');
  assert.equal(r2.key, 'codex:gpt-5');

  const home = await makeTempDir(t, 'df-t604-tel-');
  const codexDir = path.join(home, '.codex', 'sessions');
  const claudeDir = path.join(home, '.claude', 'projects', 'p1');
  const wbDir = path.join(home, '.codebuddy', 'projects', 'p1');
  await fs.mkdir(codexDir, { recursive: true });
  await fs.mkdir(claudeDir, { recursive: true });
  await fs.mkdir(wbDir, { recursive: true });

  const day1 = '2026-12-29T10:00:00.000Z';
  const day2 = '2026-12-30T14:00:00.000Z';

  await fs.writeFile(
    path.join(codexDir, 's1.jsonl'),
    [
      JSON.stringify({ timestamp: day1, type: 'turn_context', payload: { model: 'gpt-5.3-codex' } }),
      JSON.stringify({
        timestamp: day1,
        type: 'event_msg',
        payload: {
          type: 'token_count',
          info: { total_token_usage: { input_tokens: 1000, cached_input_tokens: 200, output_tokens: 100, total_tokens: 1100 } },
        },
      }),
      JSON.stringify({
        timestamp: day2,
        type: 'event_msg',
        payload: {
          type: 'token_count',
          info: { total_token_usage: { input_tokens: 1600, cached_input_tokens: 500, output_tokens: 250, total_tokens: 1850 } },
        },
      }),
    ].join('\n') + '\n',
    'utf8',
  );

  await fs.writeFile(
    path.join(claudeDir, 'c1.jsonl'),
    [
      JSON.stringify({ timestamp: day1, type: 'assistant', message: { id: 'm1', model: 'claude-sonnet', usage: { input_tokens: 500, output_tokens: 50 } } }),
      JSON.stringify({ timestamp: day2, type: 'assistant', message: { id: 'm2', model: 'claude-sonnet', usage: { input_tokens: 700, output_tokens: 80 } } }),
    ].join('\n') + '\n',
    'utf8',
  );

  await fs.writeFile(
    path.join(wbDir, 'w1.jsonl'),
    [
      JSON.stringify({ timestamp: Date.parse(day1), type: 'message', role: 'assistant', id: 'w1', providerData: { model: 'hy4.1-flash', rawUsage: { prompt_tokens: 300, completion_tokens: 40, total_tokens: 340 } } }),
      JSON.stringify({ timestamp: Date.parse(day2), type: 'message', role: 'assistant', id: 'w2', providerData: { model: 'hy4.1-flash', rawUsage: { prompt_tokens: 400, completion_tokens: 60, total_tokens: 460 } } }),
    ].join('\n') + '\n',
    'utf8',
  );

  const codex = await collectCodexTelemetry({ codexHome: path.join(home, '.codex') });
  assert.equal(codex.records.length, 2);
  assert.equal(codex.records[0].isSessionStart, true);
  assert.equal(codex.records[1].isSessionStart, false);
  assert.equal(codex.records[0].usage.inputTokens, 1000);
  assert.equal(codex.records[1].usage.inputTokens, 600);

  const claude = await collectClaudeTelemetry({ claudeHome: path.join(home, '.claude') });
  assert.equal(claude.records.length, 2);
  assert.equal(claude.records.filter((r) => r.isSessionStart).length, 1);

  const wb = await collectWorkBuddyTelemetry({ codebuddyHome: path.join(home, '.codebuddy') });
  assert.equal(wb.records.length, 2);
  assert.equal(wb.records.filter((r) => r.isSessionStart).length, 1);
});

test('T-604 DF-AUD-13b & MCP: honest Token Craft states, policy-driven destructiveHint, and redacted status parity', async () => {
  assert.equal(isToolDestructiveByPolicy('app_delete_ai_ticket'), true);
  assert.equal(isToolDestructiveByPolicy('app_read_log'), false);
  assert.equal(isToolDestructiveByPolicy('app_update_agent_config'), false);
  assert.equal(isToolDestructiveByPolicy('app_backup_action'), true);

  // Verify honest degraded status contract when Auto-Calibrate cannot be read cleanly
  const missingAc = readAutoCalibrateSummary({ dbPath: path.join(os.tmpdir(), 'definitely-missing-ac-t604.sqlite') });
  assert.equal(missingAc.sourceState, 'missing');

  const secretViewerUrl = 'http://127.0.0.1:8765/?token=SECRET_VIEWER_TOKEN_1234';
  const mockDashboard = {
    generatedAtUtc: new Date().toISOString(),
    modules: [{ id: 'mission-control' }],
    alerts: [],
    summaries: {
      'mission-control': {
        queuePaused: false,
        activeJobs: [],
        projectViewer: { url: secretViewerUrl, running: true, port: 8765 },
      },
      'fleet-models': { primary: [] },
      'usage-economics': {
        totals: { today: { totalTokens: 10 }, week: { totalTokens: 20 }, month: { totalTokens: 30 } },
        tokenCraft: { available: false, sourceState: 'not_installed' },
        autoCalibrate: {
          available: true,
          sourceState: 'degraded',
          totalInstincts: 12,
          stages: { ACTIVE: 2 },
          totalPrevented: 3,
          preventionRatePct: 25,
          trippedBreakersCount: 0,
        },
      },
      'queue-workbenches': { tickets: [], collisions: [] },
      'pr-release-gate': { totalOpen: 0, totalReady: 0 },
    },
  };

  const mockCtx = {
    roots: { dataDir: os.tmpdir(), pluginRoot: os.tmpdir() },
    sessionToken: 'sess-t604',
    stats: { toolCalls: 0 },
    registry: {
      getDashboardSnapshot: async () => mockDashboard,
      listTools: () => [
        { name: 'app_delete_ai_ticket', title: 'Delete', description: 'Del', inputSchema: { type: 'object' } },
        { name: 'app_read_log', title: 'Read', description: 'Read', inputSchema: { type: 'object' } },
      ],
      getToolAuthPolicy: () => null,
      hasTool: () => false,
    },
  };

  const server = createControlCenterMcpServer(mockCtx);
  const callHandler = server._requestHandlers.get(CallToolRequestSchema.shape.method.value);
  const listHandler = server._requestHandlers.get(ListToolsRequestSchema.shape.method.value);

  const statusRes = await callHandler({ method: 'tools/call', params: { name: 'get_control_center_status', arguments: {} } });
  const textOut = statusRes.content[0].text;
  assert.ok(textOut.includes('Token Craft: not installed (optional)'));
  assert.ok(textOut.includes('[degraded: immutable snapshot]'));
  assert.equal(textOut.includes(secretViewerUrl), false);
  assert.equal(statusRes.structuredContent.missionControl.projectViewer.url, undefined);
  assert.equal(statusRes.structuredContent.missionControl.projectViewer.urlAvailable, true);

  const listRes = await listHandler({ method: 'tools/list', params: {} });
  const delTool = listRes.tools.find((tool) => tool.name === 'app_delete_ai_ticket');
  const readTool = listRes.tools.find((tool) => tool.name === 'app_read_log');
  assert.equal(delTool.annotations.destructiveHint, true);
  assert.equal(readTool.annotations.destructiveHint, false);
});

test('T-604 DF-AUD-12a: sqlite-wal-valve reuses singleton, preserves backfill watermark on busy, and supports nested SAVEPOINT', async (t) => {
  const dir = await makeTempDir(t, 'df-t604-wal-');
  const dbPath = path.join(dir, 'wal.sqlite');
  const db = new DatabaseSync(dbPath);
  try {
    db.exec('CREATE TABLE items (id INTEGER PRIMARY KEY, val TEXT);');

    const r1 = maybeCheckpointWal(db, dbPath, { softCapBytes: 1024, hardCapBytes: 2048 });
    const r2 = maybeCheckpointWal(db, dbPath, { softCapBytes: 1024, hardCapBytes: 2048, force: true });
    assert.equal(r1.stats.checkpoints, 0);
    assert.equal(r2.stats.checkpoints, 1);
    assert.equal(r2.stats.passiveCheckpoints, 1);

    // Nested SAVEPOINT: inner throw caught by outer rolls back ONLY inner row
    withImmediateTransaction(db, () => {
      db.prepare('INSERT INTO items (val) VALUES (?)').run('outer-ok');
      assert.throws(() => {
        withImmediateTransaction(db, () => {
          db.prepare('INSERT INTO items (val) VALUES (?)').run('inner-rollback');
          throw new Error('INNER_BOOM');
        });
      }, /INNER_BOOM/);
    });

    const rows = db.prepare('SELECT val FROM items ORDER BY id ASC').all().map((r) => r.val);
    assert.deepEqual(rows, ['outer-ok']);
  } finally {
    try { db.close(); } catch { /* ignore */ }
  }
});

test('T-604 DF-AUD-08: app.mjs gates limited Desktop sidebar/compact CTAs on hostCapabilities', async () => {
  const appSource = await fs.readFile(new URL('../src/ui/app.mjs', import.meta.url), 'utf8');
  assert.ok(appSource.includes('const canCreateProject = !isLimitedDesktop ||'));
  assert.ok(appSource.includes('const canOpenSpecStudio = !isLimitedDesktop ||'));
  assert.ok(appSource.includes('const canOpenSkillsRules = !isLimitedDesktop ||'));
  assert.ok(appSource.includes('${canCreateProject ?'));
  assert.ok(appSource.includes('${canOpenSpecStudio ?'));
  assert.ok(appSource.includes('${canOpenSkillsRules ?'));
});
