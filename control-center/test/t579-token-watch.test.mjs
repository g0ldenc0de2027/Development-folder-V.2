import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';

import {
  buildTokenWatchSummaryLine,
  clearTokenWatchCachesForTest,
  collectTokenWatchSnapshot,
  DEFAULT_TOKEN_WATCH_CONFIG,
  evaluateTokenWatchTrafficLight,
  formatModelDisplayName,
  normalizeTokenWatchConfig,
  readTokenWatchConfig,
  resetTokenWatchConfig,
  writeTokenWatchConfig,
} from '../src/core/token-watch.mjs';
import {
  createControlCenterContext,
  createControlCenterMcpServer,
  TOKEN_WATCH_RESOURCE_URI,
} from '../src/server/mcp-server.mjs';
import { renderTokenWatchMarkup } from '../src/ui/token-watch-app.mjs';
import { validateUiSpec } from '../design-system/uispec-validator.mjs';
import { resolveToolAuthClass } from '../src/core/tool-auth-policy.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CC_ROOT = path.resolve(HERE, '..');
const REPO_ROOT = process.env.DF_CONTROL_V2_ROOT
  ? path.resolve(process.env.DF_CONTROL_V2_ROOT)
  : path.resolve(CC_ROOT, '..');

function glogStamp(dateObj) {
  const mm = String(dateObj.getMonth() + 1).padStart(2, '0');
  const dd = String(dateObj.getDate()).padStart(2, '0');
  const hh = String(dateObj.getHours()).padStart(2, '0');
  const mi = String(dateObj.getMinutes()).padStart(2, '0');
  const ss = String(dateObj.getSeconds()).padStart(2, '0');
  return `I${mm}${dd} ${hh}:${mi}:${ss}.123456`;
}

async function withTempDir(fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'df-token-watch-'));
  try {
    return await fn(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

test('T-579: normalizeTokenWatchConfig clamps bounds and enforces warn/crit invariants', () => {
  const norm = normalizeTokenWatchConfig({
    windowMinutes: 999,
    pollIntervalSec: 1,
    warnBurn2h30Pct: 60,
    critBurn2h30Pct: 30,
    warnContextK: 300,
    critContextK: 200,
    warnNeonPct: 50,
    critNeonPct: 20,
    warnCacheHitPct: 80,
    critCacheHitPct: 95,
    alertOnXHigh: false,
  });
  assert.equal(norm.windowMinutes, 180);
  assert.equal(norm.pollIntervalSec, 5);
  assert.equal(norm.warnBurn2h30Pct, 60);
  assert.equal(norm.critBurn2h30Pct, 60);
  assert.equal(norm.warnContextK, 300);
  assert.equal(norm.critContextK, 300);
  assert.equal(norm.warnNeonPct, 50);
  assert.equal(norm.critNeonPct, 50);
  assert.equal(norm.warnCacheHitPct, 80);
  assert.equal(norm.critCacheHitPct, 80);
  assert.equal(norm.alertOnXHigh, false);
});

test('T-579: config read/write/reset roundtrip persists atomically', async () => {
  await withTempDir(async (dir) => {
    const def = readTokenWatchConfig({ dataDir: dir });
    assert.equal(def.source, 'default');
    assert.deepEqual(def.config, DEFAULT_TOKEN_WATCH_CONFIG);

    const saved = writeTokenWatchConfig({ warnBurn2h30Pct: 32, critBurn2h30Pct: 48, critContextK: 220 }, { dataDir: dir });
    assert.equal(saved.source, 'file');
    assert.equal(saved.config.warnBurn2h30Pct, 32);
    assert.equal(saved.config.critBurn2h30Pct, 48);
    assert.equal(saved.config.critContextK, 220);

    const loaded = readTokenWatchConfig({ dataDir: dir });
    assert.equal(loaded.source, 'file');
    assert.equal(loaded.config.critContextK, 220);

    const reset = resetTokenWatchConfig({ dataDir: dir });
    assert.equal(reset.config.critContextK, DEFAULT_TOKEN_WATCH_CONFIG.critContextK);
  });
});

test('T-579: traffic-light evaluator distinguishes healthy, high_work_tempo, context_or_model_heavy, and technical_anomaly', () => {
  const base = {
    windowMinutes: 30,
    calls: 12,
    activeChat: { shortId: 'a1730a0e', contextK: 110, modelLabel: 'Gemini Helium (High)' },
    burn: { weightedRawM: 1.0, estBurnWindowPct: 5.0, estBurn30mPct: 5.0, estBurn2h30Pct: 25.0 },
    models: { neonCalls: 2, heliumCalls: 10, hydrogenCalls: 0, xhighCalls: 0, otherCalls: 0, neonPct: 16.7, heliumPct: 83.3, xhighRecent: false },
    cache: { hitPct: 95.5, coldMisses: 0 },
    density: { callsPerHour: 24, activeMinutes: 8, activeMinutesPerHour: 16, userMessages: 2 },
    leak: { available: true, lsStreamCalls: 12, transcriptCallsInOverlap: 12, diff: 0, leakDetected: false },
  };

  const healthy = evaluateTokenWatchTrafficLight(base);
  assert.equal(healthy.level, 'ok');
  assert.equal(healthy.diagnosis, 'healthy');
  assert.equal(healthy.alertCount, 0);

  const highTempo = evaluateTokenWatchTrafficLight({
    ...base,
    burn: { ...base.burn, estBurn2h30Pct: 55.0, estBurn30mPct: 11.0, estBurnWindowPct: 11.0 },
    density: { ...base.density, callsPerHour: 140 },
  });
  assert.equal(highTempo.level, 'critical');
  assert.equal(highTempo.diagnosis, 'high_work_tempo');
  assert.ok(highTempo.alerts.some((a) => a.code === 'BURN_RATE_CRIT'));

  const xhigh = evaluateTokenWatchTrafficLight({
    ...base,
    models: { ...base.models, xhighCalls: 2, xhighRecent: true },
  });
  assert.equal(xhigh.level, 'critical');
  assert.equal(xhigh.diagnosis, 'technical_anomaly');
  assert.ok(xhigh.alerts.some((a) => a.code === 'XHIGH_ACTIVE'));

  const leak = evaluateTokenWatchTrafficLight({
    ...base,
    leak: { available: true, lsStreamCalls: 20, transcriptCallsInOverlap: 12, diff: 8, leakDetected: true },
  });
  assert.equal(leak.level, 'critical');
  assert.equal(leak.diagnosis, 'technical_anomaly');
  assert.ok(leak.alerts.some((a) => a.code === 'HIDDEN_API_LEAK'));

  const leakOnlyIdle = evaluateTokenWatchTrafficLight({
    ...base,
    calls: 0,
    activeChat: null,
    burn: { weightedRawM: 0, estBurnWindowPct: 0, estBurn30mPct: 0, estBurn2h30Pct: 0 },
    leak: { available: true, lsStreamCalls: 8, transcriptCallsInOverlap: 0, diff: 8, leakDetected: true },
  });
  assert.equal(leakOnlyIdle.level, 'critical');
  assert.equal(leakOnlyIdle.diagnosis, 'technical_anomaly');

  const cacheWarn = evaluateTokenWatchTrafficLight({
    ...base,
    cache: { hitPct: 87.5, coldMisses: 1 },
  });
  assert.equal(cacheWarn.level, 'warn');
  assert.equal(cacheWarn.diagnosis, 'technical_anomaly');

  const overheat = evaluateTokenWatchTrafficLight({
    ...base,
    activeChat: { ...base.activeChat, contextK: 265 },
  });
  assert.equal(overheat.level, 'critical');
  assert.equal(overheat.diagnosis, 'context_or_model_heavy');
  assert.ok(overheat.alerts.some((a) => a.code === 'CONTEXT_OVERHEAT_CRIT'));
});

test('T-579: collectTokenWatchSnapshot parses transcripts, ignores step-1 cold start, detects LS leak, and reads quota snapshot', async () => {
  clearTokenWatchCachesForTest();
  await withTempDir(async (dir) => {
    const nowMs = Date.UTC(2026, 11, 27, 19, 30, 0);
    const brainDir = path.join(dir, 'brain');
    const convDir = path.join(brainDir, 'a1730a0e-test-conv', '.system_generated', 'logs');
    await fs.mkdir(convDir, { recursive: true });

    const lines = [
      JSON.stringify({ type: 'USER_INPUT', step_index: 0, created_at: new Date(nowMs - 10 * 60_000).toISOString() }),
      // Step 1 cold start (cr=0) must NOT be counted as a mid-chat cold miss
      JSON.stringify({ type: 'PLANNER_RESPONSE', step_index: 1, model: 'gemini-4-neon-high', input_tokens: 22000, cache_read_tokens: 0, output_tokens: 1000, created_at: new Date(nowMs - 9 * 60_000).toISOString() }),
      JSON.stringify({ type: 'PLANNER_RESPONSE', step_index: 2, model: 'gemini-helium-high', input_tokens: 4000, cache_read_tokens: 160000, output_tokens: 900, created_at: new Date(nowMs - 6 * 60_000).toISOString() }),
      // Mid-chat cold miss (step 5, cr=0) MUST be counted
      JSON.stringify({ type: 'PLANNER_RESPONSE', step_index: 5, model: 'gemini-4-neon-xhigh', input_tokens: 265000, cache_read_tokens: 0, output_tokens: 1500, created_at: new Date(nowMs - 2 * 60_000).toISOString() }),
      // Malformed/valid-JSON non-object records must not drop valid telemetry
      'null',
      '[]',
      '"string-record"',
      '{truncated-json-tail',
    ];
    await fs.writeFile(path.join(convDir, 'transcript.jsonl'), `${lines.join('\n')}\n`, 'utf8');

    const lsLogPath = path.join(dir, 'language_server.log');
    const lsLines = [];
    // Write 10 valid streamGenerateContent lines + 2 invalid calendar/clock glog lines (must be ignored)
    lsLines.push('ERROR: logging before google.Init: I1399 25:61:99.000000 100 http_helpers.go:850] URL: https://daily-cloudcode-pa.googleapis.com/v1internal:streamGenerateContent?alt=sse');
    lsLines.push('ERROR: logging before google.Init: I0231 12:00:00.000000 100 http_helpers.go:850] URL: https://daily-cloudcode-pa.googleapis.com/v1internal:streamGenerateContent?alt=sse');
    for (let i = 0; i < 10; i++) {
      const d = new Date(nowMs - (12 - i) * 60_000);
      lsLines.push(`ERROR: logging before google.Init: ${glogStamp(d)} 100 http_helpers.go:850] URL: https://daily-cloudcode-pa.googleapis.com/v1internal:streamGenerateContent?alt=sse`);
    }
    await fs.writeFile(lsLogPath, `${lsLines.join('\n')}\n`, 'utf8');

    const dataDir = path.join(dir, 'data');
    await fs.mkdir(dataDir, { recursive: true });
    await fs.writeFile(path.join(dataDir, 'runtime-antigravity-models.json'), JSON.stringify({
      capturedAtUtc: new Date(nowMs - 60_000).toISOString(),
      planStatus: { planName: 'Pro' },
      models: [{ id: 'Orchestrator (Neon)', quotaInfo: { remainingFraction: 0.625, resetTime: '12/27/2026 23:00:00' } }],
    }), 'utf8');

    const snap = await collectTokenWatchSnapshot({
      brainDir,
      lsLogPath,
      dataDir,
      nowMs,
      allowLiveLs: false,
    });

    assert.equal(snap.metrics.calls, 3);
    assert.equal(snap.metrics.density.userMessages, 1);
    assert.equal(snap.metrics.cache.coldMisses, 1);
    assert.equal(snap.metrics.activeChat.shortId, 'a1730a0e');
    assert.equal(snap.metrics.activeChat.contextK, 265);
    assert.equal(snap.metrics.activeChat.modelLabel, 'Gemini Neon (XHigh)');
    assert.equal(snap.metrics.models.xhighRecent, true);
    assert.equal(snap.metrics.leak.available, true);
    assert.equal(snap.metrics.leak.lsStreamCalls, 10);
    assert.equal(snap.metrics.leak.transcriptCallsInOverlap, 3);
    assert.equal(snap.metrics.leak.diff, 7);
    assert.equal(snap.metrics.leak.leakDetected, true);
    assert.equal(snap.metrics.quota.available, true);
    assert.equal(snap.metrics.quota.remainingPct, 62.5);
    assert.equal(snap.metrics.buckets.length, 6);
    assert.equal(snap.status.level, 'critical');
    assert.equal(snap.status.diagnosis, 'technical_anomaly');
    assert.match(buildTokenWatchSummaryLine(snap), /Token Watch \[CRITICAL\]/);

    // Null remainingFraction must NOT be coerced to 0%
    await fs.writeFile(path.join(dataDir, 'runtime-antigravity-models.json'), JSON.stringify({
      capturedAtUtc: new Date(nowMs - 30_000).toISOString(),
      models: [{ id: 'Orchestrator (Neon)', quotaInfo: { remainingFraction: null } }],
    }), 'utf8');
    // Appended transcript line must be picked up incrementally
    await fs.appendFile(
      path.join(convDir, 'transcript.jsonl'),
      `\n${JSON.stringify({ type: 'PLANNER_RESPONSE', step_index: 6, model: 'gemini-helium-high', input_tokens: 3000, cache_read_tokens: 266000, output_tokens: 600, created_at: new Date(nowMs - 60_000).toISOString() })}\n`,
      'utf8',
    );
    const snap2 = await collectTokenWatchSnapshot({ brainDir, lsLogPath, dataDir, nowMs, allowLiveLs: false });
    assert.equal(snap2.metrics.calls, 4);
    assert.equal(snap2.metrics.quota.available, false);
  });
});

test('T-579: MCP server registers Token Watch resource & <=64-char tools with strict auth policy', async () => {
  await withTempDir(async (dir) => {
    const ctx = createControlCenterContext({
      pluginRoot: CC_ROOT,
      v2Root: REPO_ROOT,
      devFolderRoot: REPO_ROOT,
      dataDir: dir,
    });
    const server = createControlCenterMcpServer(ctx);
    const pluginManifest = JSON.parse(await fs.readFile(path.join(CC_ROOT, 'plugin.json'), 'utf8'));
    const mcpConfig = JSON.parse(await fs.readFile(path.join(CC_ROOT, 'mcp_config.json'), 'utf8'));
    const serverKeys = Object.keys(mcpConfig.mcpServers || {});
    assert.deepEqual(serverKeys, ['cc'], 'mcp_config.json server key must stay compact ("cc") for Antigravity 64-char tool name limit');
    const prefix = `mcp_${pluginManifest.name}_${serverKeys[0]}_`;

    // Validate tool auth policy classification directly
    assert.equal(resolveToolAuthClass('app_token_watch', { action: 'poll' }).authClass, 'public-read');
    assert.equal(resolveToolAuthClass('app_token_watch', { action: 'get_config' }).authClass, 'public-read');
    assert.equal(resolveToolAuthClass('app_token_watch', { action: 'save_config' }).authClass, 'authenticated-write');
    assert.equal(resolveToolAuthClass('app_token_watch', { action: 'reset_config' }).authClass, 'authenticated-write');
    assert.equal(resolveToolAuthClass('app_token_watch', { action: 'unknown_op' }).authClass, 'authenticated-write');

    // Validate live ListTools output: ALL tools must match Antigravity ^[a-zA-Z0-9_-]{1,64}$
    const client = new Client({ name: 't579-64char-guard', version: '1.0' });
    const [a, b] = InMemoryTransport.createLinkedPair();
    try {
      await server.connect(a);
      await client.connect(b);
      const listed = await client.listTools();
      assert.ok(listed.tools.length >= 53, `expected >=53 listed tools, got ${listed.tools.length}`);
      const namePattern = /^[a-zA-Z0-9_-]{1,64}$/;
      const overflowing = listed.tools
        .map((t) => ({ name: t.name, full: `${prefix}${t.name}` }))
        .filter((item) => !namePattern.test(item.full));
      assert.deepEqual(
        overflowing,
        [],
        `MCP tools violate ^[a-zA-Z0-9_-]{1,64}$: ${overflowing.map((x) => `${x.full}(${x.full.length})`).join(', ')}`,
      );
      const listedNames = new Set(listed.tools.map((t) => t.name));
      for (const criticalTool of [
        'open_token_watch',
        'app_token_watch',
        'app_improvement_journal_action',
        'df_import_radarscout_blueprint',
        'app_self_hosted_runner_action',
        'app_token_craft_guard_config',
      ]) {
        assert.ok(listedNames.has(criticalTool), `missing expected MCP tool: ${criticalTool}`);
      }
    } finally {
      await client.close();
      await server.close();
    }

    // Verify module tool exists, NEVER leaks sessionToken on public-read, and enforces _appToken on writes
    assert.equal(ctx.registry.hasTool('app_token_watch'), true);
    const pollRes = await ctx.registry.invokeTool('app_token_watch', { action: 'poll' }, ctx);
    assert.equal(pollRes.ok, true);
    assert.ok(pollRes.snapshot);
    assert.equal(pollRes.sessionToken, undefined, 'public-read poll must never disclose sessionToken');

    await assert.rejects(
      () => ctx.registry.invokeTool('app_token_watch', { action: 'save_config', config: { warnBurn2h30Pct: 30 } }, ctx),
      /APP_TOKEN|UNAUTHORIZED|AUTH/i,
    );

    const saveRes = await ctx.registry.invokeTool(
      'app_token_watch',
      { action: 'save_config', config: { warnBurn2h30Pct: 30 }, _appToken: ctx.sessionToken },
      ctx,
    );
    assert.equal(saveRes.ok, true);
    assert.equal(saveRes.config.warnBurn2h30Pct, 30);

    // Check resource URI export and built token-watch.html if present
    assert.equal(TOKEN_WATCH_RESOURCE_URI, 'ui://df-control-center/token-watch.html');
    const builtHtmlPath = path.join(CC_ROOT, 'dist', 'token-watch.html');
    const html = await fs.readFile(builtHtmlPath, 'utf8');
    assert.ok(html.includes('http-equiv="Content-Security-Policy"'));
    assert.equal(/<script[^>]+src=/i.test(html), false);
    assert.ok(server);
  });
});

test('T-579: renderTokenWatchMarkup renders states safely (no inline styles, no XSS, bdi isolation, df-stroke-24 icons)', () => {
  assert.match(renderTokenWatchMarkup({ loading: true, snapshot: null }), /tw-spinner/);
  assert.match(renderTokenWatchMarkup({ loading: false, snapshot: null, error: '<script>x</script>' }), /&lt;script&gt;x&lt;\/script&gt;/);

  const html = renderTokenWatchMarkup({
    loading: false,
    polling: false,
    settingsOpen: true,
    windowMinutes: 30,
    pollIntervalSec: 15,
    error: '',
    notice: '',
    noticeTone: 'info',
    snapshot: {
      generatedAtUtc: '2026-12-27T19:30:00Z',
      config: { ...DEFAULT_TOKEN_WATCH_CONFIG },
      status: {
        level: 'critical',
        diagnosis: 'technical_anomaly',
        headline: 'Перерасход токенов',
        summary: 'Включён XHigh',
        alertCount: 1,
        alerts: [{ severity: 'critical', code: 'XHIGH_ACTIVE', title: 'XHigh активен', detail: '100% шагов', actionHint: 'Смени на Orchestrator' }],
      },
      metrics: {
        windowMinutes: 30,
        calls: 10,
        activeChat: { shortId: '<img src=x>', contextK: 260, modelLabel: 'Gemini Neon (XHigh)' },
        burn: { weightedRawM: 2.5, estBurnWindowPct: 12.4, estBurn30mPct: 12.4, estBurn2h30Pct: 62.0, inputTokens: 900000, cacheReadTokens: 12000000, outputTokens: 50000 },
        models: { neonCalls: 6, heliumCalls: 4, hydrogenCalls: 0, xhighCalls: 2, otherCalls: 0, neonPct: 60, heliumPct: 40, xhighRecent: true },
        cache: { hitPct: 93.0, coldMisses: 1 },
        density: { callsPerHour: 20, activeMinutes: 10, activeMinutesPerHour: 20, userMessages: 4, avgOutputTokens: 5000 },
        leak: { available: true, lsStreamCalls: 10, transcriptCallsInOverlap: 10, diff: 0, leakDetected: false },
        quota: { available: true, remainingPct: 48.5 },
        buckets: [
          { label: '22:00', calls: 2, estBurnPct: 2.1, severity: 'ok' },
          { label: '22:05', calls: 3, estBurnPct: 4.5, severity: 'warn' },
          { label: '22:10', calls: 5, estBurnPct: 7.8, severity: 'critical' },
        ],
      },
    },
  });

  assert.equal(/style\s*=/i.test(html), false, 'Inline style= is forbidden by DF Design Studio v2.0');
  assert.equal(/\bon(?:click|submit|change)\s*=/i.test(html), false, 'Inline DOM event handlers are forbidden');
  assert.ok(html.includes('<bdi>&lt;img src=x&gt;</bdi>'), 'Dynamic chat ID must be XSS-escaped inside <bdi>');
  assert.ok(html.includes('id="tw-settings-form"'));
  assert.ok(html.includes('class="tw-spark-svg"'));
  assert.equal(formatModelDisplayName('gemini-4-neon-xhigh'), 'Gemini Neon (XHigh)');
});

test('T-579: Design DNA & UISpec pass 7-pass DF Design Engine validation with 0 blockers and 0 warnings', async () => {
  const dna = JSON.parse(await fs.readFile(path.join(CC_ROOT, 'design-system', 'token-watch.dna.json'), 'utf8'));
  const uispec = JSON.parse(await fs.readFile(path.join(CC_ROOT, 'design-system', 'token-watch.uispec.json'), 'utf8'));
  const res = validateUiSpec(uispec, { dna });
  assert.equal(res.pass, true);
  assert.equal(res.blockerCount, 0);
  assert.equal(res.warnCount, 0);
});

test('Token Watch & Desktop transport: desktop command palette entry, openWorkspaceFile, and coordinator handoff listener', async () => {
  const { createDesktopHttpTransport } = await import('../src/ui/transport.mjs');
  const { buildCommandPaletteItems } = await import('../src/ui/command-palette.mjs');

  const seenCalls = [];
  const transport = createDesktopHttpTransport({
    baseUrl: 'http://127.0.0.1:43210',
    fetchImpl: async (url, opts) => {
      seenCalls.push({ url, opts });
      return {
        ok: true,
        status: 200,
        async text() { return JSON.stringify({ ok: true, opened: true }); },
      };
    },
  });

  const info = transport.getHostInfo();
  assert.equal(info.capabilities.openWorkspaceFile, true);
  assert.equal(info.capabilities.message, true);

  const opened = await transport.openWorkspaceFile('I:\\repo\\report.md');
  assert.equal(opened, true);
  assert.match(seenCalls[0].url, /\/api\/desktop\/open-file$/);
  assert.equal(JSON.parse(seenCalls[0].opts.body).path, 'I:\\repo\\report.md');

  const received = [];
  assert.equal(await transport.sendCoordinatorMessage('No listener yet'), false);
  transport.onCoordinatorMessage((msg) => received.push(msg));
  assert.equal(await transport.sendCoordinatorMessage('Check ticket T-1'), true);
  assert.deepEqual(received, ['Check ticket T-1']);

  const itemsFull = buildCommandPaletteItems({
    hostMode: 'desktop',
    hostCapabilities: { fullControlCenter: true, hasTokenWatch: true, allowedTools: [] },
    groups: [],
    modules: [],
    summaries: {},
  });
  assert.equal(itemsFull.some((i) => i.kind === 'open-token-watch'), true);

  const itemsNoTw = buildCommandPaletteItems({
    hostMode: 'desktop',
    hostCapabilities: { fullControlCenter: true, hasTokenWatch: false, allowedTools: [] },
    groups: [],
    modules: [],
    summaries: {},
  });
  assert.equal(itemsNoTw.some((i) => i.kind === 'open-token-watch'), false);
});
