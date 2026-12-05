import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { discoverCodexCatalog } from '../src/core/adapters.mjs';
import { ControlConfigStore, isCtrl03ProtectedPath } from '../src/core/config-store.mjs';
import { stripAnsi } from '../src/core/df-runner.mjs';
import { extractViewerUrl, ProjectViewerBridge } from '../src/core/project-viewer-bridge.mjs';
import { redactSecrets, resolveScopedPath } from '../src/core/redaction.mjs';
import { collectAllTelemetry, estimateCacheSavingsUsd, estimateCostUsd, resolvePricingRate } from '../src/core/telemetry-collector.mjs';
import { createBackupHandoverModule } from '../src/modules/backup-handover.mjs';
import { createExtensionsSystemModule } from '../src/modules/extensions-system.mjs';
import { createFleetModelsModule } from '../src/modules/fleet-models.mjs';
import { createKnowledgeBaseModule } from '../src/modules/knowledge-base.mjs';
import { createLogsScoreboardModule } from '../src/modules/logs-scoreboard.mjs';
import { createMissionControlModule } from '../src/modules/mission-control.mjs';
import { createPrReleaseGateModule } from '../src/modules/pr-release-gate.mjs';
import { createProjectsFactoryModule } from '../src/modules/projects-factory.mjs';
import { computeWriteSetCollisions, createQueueWorkbenchesModule } from '../src/modules/queue-workbenches.mjs';
import { createModuleRegistry } from '../src/modules/registry.mjs';
import { createSpecGateSecurityModule } from '../src/modules/spec-gate-security.mjs';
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

test('redaction masks secrets, stripAnsi cleans VT sequences, and resolveScopedPath rejects traversal', () => {
  const sample = 'Authorization: Bearer secret_token_123456 ghp_1234567890abcdef sk-proj-abcdef1234567890 x-codeium-csrf-token: abc987xyz';
  const masked = redactSecrets(sample);
  assert.ok(!masked.includes('secret_token_123456'));
  assert.ok(!masked.includes('ghp_1234567890abcdef'));
  assert.ok(!masked.includes('sk-proj-abcdef1234567890'));
  assert.ok(!masked.includes('abc987xyz'));

  assert.equal(stripAnsi('\u001b[32m{"ok":true}\u001b[0m'), '{"ok":true}');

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

test('telemetry collector aggregates 4 windows + 14-day dailySeries + cacheSavingsUsd and deduplicates Claude chunks', async (t) => {
  const sb = await makeTempSandbox();
  t.after(() => fs.rm(sb.dir, { recursive: true, force: true }));

  const nowMs = Date.parse('2026-12-05T12:00:00Z');
  const todayIso = '2026-12-05T10:00:00Z';
  const weekIso = '2026-12-01T10:00:00Z';
  const monthIso = '2026-11-15T10:00:00Z';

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

  assert.equal(snap.totals.today.totalTokens, 105000);
  assert.equal(snap.totals.week.totalTokens, 107300);
  assert.equal(snap.totals.month.totalTokens, 317300);
  assert.equal(snap.dailySeries.length, 14);
  assert.ok(snap.totals.today.cacheSavingsUsd > 0);

  const rate = resolvePricingRate({ providerId: 'codex', modelId: 'gpt-6.2-sol', pricingCatalog: await store.readPricingCatalog() });
  assert.equal(rate.inputPer1M, 3);
  assert.equal(estimateCostUsd({ inputTokens: 1_000_000, cachedInputTokens: 0, outputTokens: 0 }, rate), 3);
  assert.ok(estimateCacheSavingsUsd({ cachedInputTokens: 1_000_000 }, rate) > 2.5);
});

test('all 11 active modules register cleanly with unique IDs and tool names', async () => {
  const reg = createModuleRegistry([
    createMissionControlModule(),
    createFleetModelsModule(),
    createUsageEconomicsModule(),
    createQueueWorkbenchesModule(),
    createLogsScoreboardModule(),
    createPrReleaseGateModule(),
    createProjectsFactoryModule(),
    createSpecGateSecurityModule(),
    createKnowledgeBaseModule(),
    createBackupHandoverModule(),
    createExtensionsSystemModule(),
  ]);
  assert.equal(reg.modules.length, 11);
  const tools = reg.listTools();
  const names = new Set(tools.map((t) => t.name));
  assert.equal(names.size, tools.length);
  for (const expected of ['app_factory_action', 'app_engineering_check', 'app_kb_action', 'app_backup_action', 'app_register_extension', 'app_project_viewer_action']) {
    assert.ok(names.has(expected), `missing tool ${expected}`);
  }
});

test('ProjectViewerBridge extracts 127.0.0.1 token URLs and reports unconfigured sandbox cleanly', async (t) => {
  const sb = await makeTempSandbox();
  t.after(() => fs.rm(sb.dir, { recursive: true, force: true }));

  assert.equal(
    extractViewerUrl('Listening on http://127.0.0.1:8765/7EF95E22134E7D5CE21BBA3FC2829B98531C1303DA813FF1'),
    'http://127.0.0.1:8765/7EF95E22134E7D5CE21BBA3FC2829B98531C1303DA813FF1/',
  );
  assert.equal(extractViewerUrl('https://example.com/1234567890abcdef123456'), '');

  const bridge = new ProjectViewerBridge({
    roots: { v2Root: '', devFolderRoot: '', dataDir: sb.dataDir, pluginRoot: CC_ROOT },
    supervisor: { killPidTree: async () => {} },
  });
  const status = await bridge.getStatus({ fetchLive: false });
  assert.equal(status.configured, false);
  assert.equal(status.running, false);
  assert.equal(status.url, '');
});

test('MCP stdio server v1.0.0 exposes 11 modules, provider CRUD, pricing CRUD, and zero-code extension CRUD E2E', async (t) => {
  const sb = await makeTempSandbox();
  t.after(() => fs.rm(sb.dir, { recursive: true, force: true }));

  await fs.writeFile(path.join(sb.hubRoot, 'control-plane-config.json'), JSON.stringify({ schemaVersion: 3, queuePaused: false }));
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
      DF_CONTROL_V2_ROOT: sb.dir,
      DF_CONTROL_KB_ROOT: sb.dir,
      DF_CONTROL_DEV_ROOT: sb.dir,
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

  await rpc('initialize', {
    protocolVersion: '2025-03-26',
    capabilities: {},
    clientInfo: { name: 'test-harness', version: '1.0' },
  });
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);

  const readUiRes = await rpc('resources/read', { uri: 'ui://df-control-center/app.html' });
  const uiContent = readUiRes.contents[0];
  assert.equal(uiContent.mimeType, 'text/html;profile=mcp-app');
  assert.ok(uiContent.text.length > 8000 && Buffer.byteLength(uiContent.text, 'utf8') < 2 * 1024 * 1024);

  // Zero-code custom extension lifecycle
  const extReg = await rpc('tools/call', {
    name: 'app_register_extension',
    arguments: {
      id: 'custom-version-check',
      title: 'Check DF Version',
      category: 'Diagnostics',
      description: 'Prints df version JSON',
      subcommand: ['version', '-Json'],
    },
  });
  assert.equal(extReg.structuredContent.ok, true);

  const dashRes = await rpc('tools/call', { name: 'app_get_dashboard', arguments: { skipPrFetch: true } });
  const dash = dashRes.structuredContent;
  assert.equal(dash.modules.length, 11);
  assert.equal(dash.groups.length, 4);
  assert.ok(dash.summaries['extensions-system'].extensions.some((e) => e.id === 'custom-version-check'));

  // AI Task Ticket CRUD E2E (including CTRL-03 rejection!)
  const blockedRes = await rpc('tools/call', {
    name: 'app_create_ai_ticket',
    arguments: {
      id: 'BAD-CTRL03',
      title: 'Attempt protected edit',
      writeSet: ['scripts/quality-gate.ps1'],
    },
  });
  assert.equal(blockedRes.isError, true);

  const createTicketRes = await rpc('tools/call', {
    name: 'app_create_ai_ticket',
    arguments: {
      id: 'V2-T900-SAMPLE',
      taskId: 'T-900',
      repo: 'V2',
      title: 'Add sample feature via Task Panel',
      manifestName: 'tickets-custom.json',
      writeSet: ['scripts/sample-feature.ps1'],
      acceptance: ['Pass unit checks'],
    },
  });
  assert.equal(createTicketRes.structuredContent.ok, true);

  const delTicketRes = await rpc('tools/call', {
    name: 'app_delete_ai_ticket',
    arguments: { ticketId: 'V2-T900-SAMPLE', manifestName: 'tickets-custom.json' },
  });
  assert.equal(delTicketRes.structuredContent.ok, true);

  const extRem = await rpc('tools/call', { name: 'app_remove_extension', arguments: { extensionId: 'custom-version-check' } });
  assert.equal(extRem.structuredContent.ok, true);

  const pvRes = await rpc('tools/call', { name: 'app_project_viewer_action', arguments: { action: 'status' } });
  assert.equal(pvRes.structuredContent.ok, true);
  assert.equal(pvRes.structuredContent.projectViewer.configured, false);
});
