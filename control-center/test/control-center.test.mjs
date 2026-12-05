import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { discoverCodexCatalog } from '../src/core/adapters.mjs';
import { ControlConfigStore, isCtrl03ProtectedPath, PLUGIN_ROOT } from '../src/core/config-store.mjs';
import { redactSecrets, resolveScopedPath } from '../src/core/redaction.mjs';
import { collectAllTelemetry, estimateCostUsd, resolvePricingRate } from '../src/core/telemetry-collector.mjs';
import { createFleetModelsModule } from '../src/modules/fleet-models.mjs';
import { createLogsScoreboardModule } from '../src/modules/logs-scoreboard.mjs';
import { createMissionControlModule } from '../src/modules/mission-control.mjs';
import { createPrReleaseGateModule } from '../src/modules/pr-release-gate.mjs';
import { computeWriteSetCollisions, createQueueWorkbenchesModule } from '../src/modules/queue-workbenches.mjs';
import { createModuleRegistry } from '../src/modules/registry.mjs';
import { createRoadmapSlotsModule } from '../src/modules/roadmap-slots.mjs';
import { createUsageEconomicsModule } from '../src/modules/usage-economics.mjs';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const CC_ROOT = path.resolve(THIS_DIR, '..');

async function makeTempSandbox() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'df-cc-test-'));
  const hubRoot = path.join(dir, 'hub');
  const codexHome = path.join(dir, 'codex_home');
  const claudeHome = path.join(dir, 'claude_home');
  const dataDir = path.join(dir, 'data');
  await Promise.all([
    fs.mkdir(path.join(hubRoot, 'state'), { recursive: true }),
    fs.mkdir(path.join(hubRoot, 'logs'), { recursive: true }),
    fs.mkdir(path.join(hubRoot, 'workbenches'), { recursive: true }),
    fs.mkdir(path.join(codexHome, 'sessions', '2026', '12', '05'), { recursive: true }),
    fs.mkdir(path.join(claudeHome, 'projects', 'projA'), { recursive: true }),
    fs.mkdir(dataDir, { recursive: true }),
  ]);
  return { dir, hubRoot, codexHome, claudeHome, dataDir };
}

test('redaction masks secrets and resolveScopedPath rejects traversal', () => {
  const sample = 'Authorization: Bearer secret_token_123456 ghp_1234567890abcdef sk-proj-abcdef1234567890 x-codeium-csrf-token: abc987xyz';
  const masked = redactSecrets(sample);
  assert.ok(!masked.includes('secret_token_123456'));
  assert.ok(!masked.includes('ghp_1234567890abcdef'));
  assert.ok(!masked.includes('sk-proj-abcdef1234567890'));
  assert.ok(!masked.includes('abc987xyz'));

  assert.throws(() => resolveScopedPath('/tmp/root', '../escape.txt'), /PATH_OUTSIDE_ROOT/);
  assert.throws(() => resolveScopedPath('/tmp/root', '/etc/passwd'), /PATH_OUTSIDE_ROOT/);
});

test('config store enforces CTRL-03 immutability and collision matrix detects overlaps', async (t) => {
  const sb = await makeTempSandbox();
  t.after(() => fs.rm(sb.dir, { recursive: true, force: true }));

  const store = new ControlConfigStore({
    roots: { pluginRoot: CC_ROOT, dataDir: sb.dataDir, hubRoot: sb.hubRoot, v2Root: '', kbRoot: '', configured: false },
  });
  const saved = await store.writeControlConfig({
    queuePaused: true,
    ctrl03ProtectedPaths: [],
    agents: { codex: { model: 'gpt-6.2-sol', reasoningEffort: 'xhigh', maxConcurrent: 4 } },
  });
  assert.equal(saved.queuePaused, true);
  assert.ok(saved.ctrl03ProtectedPaths.includes('scripts/quality-gate.ps1'));
  assert.equal(isCtrl03ProtectedPath('rules/GLOBAL.md', saved.ctrl03ProtectedPaths), true);
  assert.equal(isCtrl03ProtectedPath('scripts/lib/DfMcp.psm1', saved.ctrl03ProtectedPaths), false);

  const { collisions, ctrl03Violations } = computeWriteSetCollisions([
    { id: 'T-1', repo: 'V2', status: 'QUEUED', writeSet: ['scripts/a.ps1', 'rules/oops.md'] },
    { id: 'T-2', repo: 'V2', status: 'PROVISIONED', writeSet: ['./scripts\\a.ps1'] },
    { id: 'T-3', repo: 'V2', status: 'QUEUED', writeSet: ['scripts/b.ps1'] },
  ], saved.ctrl03ProtectedPaths);

  assert.equal(collisions.length, 1);
  assert.equal(collisions[0].ticketA, 'T-1');
  assert.equal(collisions[0].ticketB, 'T-2');
  assert.equal(ctrl03Violations.length, 1);
  assert.equal(ctrl03Violations[0].ticketId, 'T-1');
});

test('telemetry collector aggregates today/week/month/allTime windows, deduplicates Claude messages, and prices costs', async (t) => {
  const sb = await makeTempSandbox();
  t.after(() => fs.rm(sb.dir, { recursive: true, force: true }));

  const nowMs = Date.parse('2026-12-05T12:00:00Z');
  const todayIso = '2026-12-05T10:00:00Z';
  const weekIso = '2026-12-01T10:00:00Z';
  const monthIso = '2026-11-15T10:00:00Z';

  // Codex models_cache.json
  await fs.writeFile(
    path.join(sb.codexHome, 'models_cache.json'),
    JSON.stringify({
      models: [
        {
          slug: 'gpt-6.2-sol',
          display_name: 'gpt-6.2-sol',
          visibility: 'list',
          context_window: 500000,
          supported_reasoning_levels: [{ effort: 'low' }, { effort: 'high' }, { effort: 'xhigh' }],
        },
      ],
    }),
  );

  // Two Codex session files (today + 20 days ago in month window)
  await fs.writeFile(
    path.join(sb.codexHome, 'sessions', '2026', '12', '05', 's1.jsonl'),
    [
      JSON.stringify({ timestamp: todayIso, type: 'turn_context', payload: { model: 'gpt-6.2-sol' } }),
      JSON.stringify({
        timestamp: todayIso,
        type: 'event_msg',
        payload: {
          type: 'token_count',
          info: {
            total_token_usage: { input_tokens: 100000, cached_input_tokens: 80000, cache_write_input_tokens: 0, output_tokens: 5000, reasoning_output_tokens: 1000, total_tokens: 105000 },
            model_context_window: 500000,
          },
          rate_limits: { plan_type: 'plus', primary: { used_percent: 42, window_minutes: 10080, resets_at: 1796888315 } },
        },
      }),
    ].join('\n'),
  );
  await fs.writeFile(
    path.join(sb.codexHome, 'sessions', '2026', '12', '05', 's2.jsonl'),
    [
      JSON.stringify({ timestamp: monthIso, type: 'turn_context', payload: { model: 'gpt-6.2-sol' } }),
      JSON.stringify({
        timestamp: monthIso,
        type: 'event_msg',
        payload: {
          type: 'token_count',
          info: { total_token_usage: { input_tokens: 200000, cached_input_tokens: 0, cache_write_input_tokens: 0, output_tokens: 10000, reasoning_output_tokens: 0, total_tokens: 210000 } },
        },
      }),
    ].join('\n'),
  );

  // Claude session with duplicate message.id (streaming update) + <synthetic> ignored + week window
  await fs.writeFile(
    path.join(sb.claudeHome, 'projects', 'projA', 'c1.jsonl'),
    [
      JSON.stringify({ timestamp: weekIso, type: 'assistant', message: { id: 'm1', model: '<synthetic>', usage: { input_tokens: 9999, output_tokens: 9999 } } }),
      JSON.stringify({ timestamp: weekIso, type: 'assistant', message: { id: 'm2', model: 'claude-sonnet-4-6', usage: { input_tokens: 1000, cache_read_input_tokens: 500, cache_creation_input_tokens: 0, output_tokens: 200 } } }),
      JSON.stringify({ timestamp: weekIso, type: 'assistant', message: { id: 'm2', model: 'claude-sonnet-4-6', usage: { input_tokens: 1000, cache_read_input_tokens: 500, cache_creation_input_tokens: 0, output_tokens: 800 } } }),
    ].join('\n'),
  );

  const codexAdapter = await discoverCodexCatalog({ codexHomeOverride: sb.codexHome });
  assert.equal(codexAdapter.models.find((m) => m.id === 'gpt-6.2-sol')?.contextWindow, 500000);

  const store = new ControlConfigStore({
    roots: { pluginRoot: CC_ROOT, dataDir: sb.dataDir, hubRoot: sb.hubRoot, v2Root: '', kbRoot: '', configured: false },
  });
  const snap = await collectAllTelemetry({
    store,
    adapters: { all: { codex: codexAdapter } },
    controlConfig: { customPricing: {} },
    codexHome: sb.codexHome,
    claudeHome: sb.claudeHome,
    nowMs,
  });

  // Today: only Codex s1 (105,000)
  assert.equal(snap.totals.today.totalTokens, 105000);
  // Week (7d): Codex s1 (105,000) + Claude m2 final chunk (1000+500+800 = 2300)
  assert.equal(snap.totals.week.totalTokens, 107300);
  // Month (30d): Week + Codex s2 (210,000) = 317,300
  assert.equal(snap.totals.month.totalTokens, 317300);
  assert.equal(snap.totals.allTime.totalTokens, 317300);
  assert.equal(snap.byProvider.codex.quota.primary.usedPercent, 42);
  assert.ok(snap.totals.month.estimatedApiCostUsd > 0);

  const rate = resolvePricingRate({ providerId: 'codex', modelId: 'gpt-6.2-sol', pricingCatalog: await store.readPricingCatalog() });
  assert.equal(rate.inputPer1M, 3);
  assert.ok(estimateCostUsd({ inputTokens: 1_000_000, cachedInputTokens: 0, outputTokens: 0 }, rate) === 3);
});

test('module registry enforces uniqueness and exposes capabilities', async () => {
  const reg = createModuleRegistry([
    createMissionControlModule(),
    createFleetModelsModule(),
    createUsageEconomicsModule(),
    createQueueWorkbenchesModule(),
    createLogsScoreboardModule(),
    createPrReleaseGateModule(),
    createRoadmapSlotsModule(),
  ]);
  const tools = reg.listTools();
  const names = new Set(tools.map((t) => t.name));
  assert.equal(names.size, tools.length);
  assert.ok(names.has('app_register_provider'));
  assert.ok(names.has('app_update_model_pricing'));
});

test('MCP stdio server exposes UI resource, entrypoints, visibility, and handles tool calls E2E', async (t) => {
  const sb = await makeTempSandbox();
  t.after(() => fs.rm(sb.dir, { recursive: true, force: true }));

  const seedCfg = {
    schemaVersion: 2,
    queuePaused: false,
    agents: {
      codex: { enabled: true, model: 'gpt-6.2-sol', reasoningEffort: 'high', maxConcurrent: 2 },
    },
  };
  await fs.writeFile(path.join(sb.hubRoot, 'control-plane-config.json'), JSON.stringify(seedCfg));
  await fs.writeFile(path.join(sb.hubRoot, 'agent-scoreboard.json'), JSON.stringify({ schemaVersion: 1, calibrationMinRuns: 3, agents: [] }));
  await fs.writeFile(
    path.join(sb.hubRoot, 'tickets-manifest.json'),
    JSON.stringify({ tickets: [{ id: 'T-TEST-1', title: 'Sample ticket', repo: 'V2', priority: 'P1', writeSet: ['scripts/sample.ps1'] }] }),
  );

  const serverPath = path.join(CC_ROOT, 'src', 'server', 'mcp-server.mjs');
  const child = spawn(process.execPath, [serverPath, '--data-dir', sb.dataDir], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: {
      ...process.env,
      DF_CONTROL_HUB_ROOT: sb.hubRoot,
      DF_CONTROL_V2_ROOT: '',
      DF_CONTROL_KB_ROOT: '',
    },
  });
  t.after(() => {
    try { child.kill('SIGKILL'); } catch {}
  });

  const pending = new Map();
  let buf = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    buf += chunk;
    let idx;
    while ((idx = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      if (msg.id !== undefined && pending.has(msg.id)) {
        pending.get(msg.id)(msg);
        pending.delete(msg.id);
      }
    }
  });

  let nextId = 1;
  const rpc = (method, params = {}) => new Promise((resolve, reject) => {
    const id = nextId++;
    const timer = setTimeout(() => reject(new Error(`RPC timeout for ${method}`)), 8000);
    pending.set(id, (msg) => {
      clearTimeout(timer);
      if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
      else resolve(msg.result);
    });
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
  });

  const initRes = await rpc('initialize', {
    protocolVersion: '2025-03-26',
    capabilities: {},
    clientInfo: { name: 'test-harness', version: '1.0' },
  });
  assert.ok(initRes.capabilities?.tools);
  assert.ok(initRes.capabilities?.resources);
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);

  const toolsRes = await rpc('tools/list');
  const openTool = toolsRes.tools.find((x) => x.name === 'open_control_center');
  assert.equal(openTool._meta?.ui?.resourceUri, 'ui://df-control-center/app.html');
  assert.equal(openTool._meta?.['com.google.antigravity/ui']?.entrypoints?.length, 2);

  const appDashboardTool = toolsRes.tools.find((x) => x.name === 'app_get_dashboard');
  assert.deepEqual(appDashboardTool._meta?.ui?.visibility, ['app']);

  const readUiRes = await rpc('resources/read', { uri: 'ui://df-control-center/app.html' });
  const uiContent = readUiRes.contents[0];
  assert.equal(uiContent.mimeType, 'text/html;profile=mcp-app');
  assert.ok(uiContent.text.length > 5000 && Buffer.byteLength(uiContent.text, 'utf8') < 2 * 1024 * 1024);
  assert.ok(!/<script[^>]+src\s*=|<link[^>]+href\s*=\s*["']https?:/i.test(uiContent.text));

  // Register a brand-new future AI provider & verify it shows up in dashboard
  const regRes = await rpc('tools/call', {
    name: 'app_register_provider',
    arguments: {
      id: 'future-bot',
      displayName: 'Future Bot v1',
      vendor: 'future',
      executionMode: 'cli_headless',
      command: 'futurecli',
      models: ['future-1.0'],
      enabled: true,
    },
  });
  assert.equal(regRes.structuredContent.ok, true);

  // Update pricing for a model
  const priceRes = await rpc('tools/call', {
    name: 'app_update_model_pricing',
    arguments: {
      modelKey: 'codex:gpt-6.2-sol',
      inputPer1M: 4.5,
      cachedInputPer1M: 0.45,
      outputPer1M: 18.0,
      billingMode: 'api_payg',
    },
  });
  assert.equal(priceRes.structuredContent.rate.inputPer1M, 4.5);

  const dashRes = await rpc('tools/call', { name: 'app_get_dashboard', arguments: { skipPrFetch: true } });
  const dash = dashRes.structuredContent;
  assert.ok(dash.summaries['fleet-models'].extended.some((p) => p.providerId === 'future-bot'));
  assert.ok(dash.summaries['fleet-models'].extended.some((p) => p.providerId === 'minimax-code'));
  assert.ok(dash.summaries['fleet-models'].extended.some((p) => p.providerId === 'grok-bot'));
  assert.equal(dash.summaries['queue-workbenches'].tickets.length, 1);

  const remRes = await rpc('tools/call', { name: 'app_remove_provider', arguments: { providerId: 'future-bot' } });
  assert.equal(remRes.structuredContent.ok, true);
});
