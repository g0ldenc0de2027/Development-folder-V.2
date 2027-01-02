import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  attachProcessTeardown,
  isProcessAlive,
  startLivenessWatchdog,
  startPpidWatchdog,
} from '../src/core/mcp-hygiene.mjs';
import {
  FLEET_MCP_TARGETS,
  buildDesiredDfMcpEntries,
  jsonDeepEqual,
  planJsonMcpUpdate,
  planTomlMcpUpdate,
  stripJsoncComments,
} from '../src/core/mcp-installer-plan.mjs';
import {
  applyFleetMcpInstall,
  inspectFleetMcpClients,
} from '../src/core/mcp-client-installer.mjs';
import { BUILTIN_TOOL_AUTH_MANIFEST } from '../src/core/tool-auth-policy.mjs';
import { cleanGitEnv, inspectGitWorktreeState } from '../src/core/worktree-guard.mjs';
import { createFleetModelsModule } from '../src/modules/fleet-models.mjs';
import { createKnowledgeBaseModule } from '../src/modules/knowledge-base.mjs';
import { createModuleRegistry } from '../src/modules/registry.mjs';
import { createControlCenterContext, createControlCenterMcpServer } from '../src/server/mcp-server.mjs';
import { renderMcpInstallerPanel } from '../src/ui/views/mcp-installer-panel.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = process.env.DF_CONTROL_V2_ROOT
  ? path.resolve(process.env.DF_CONTROL_V2_ROOT)
  : path.resolve(HERE, '../..');
const { assertAriaValid, assertNoRawScriptOrHandler } = await import(
  pathToFileURL(path.join(REPO_ROOT, 'scripts', 'lib', 'dom-contract.mjs')).href
);

test('T-534: PPID watchdog fires once on dead parent, liveness resets on touch, teardown coalesces events', () => {
  let alive = true;
  let deadCalls = 0;
  let cleared = false;
  const ppid = startPpidWatchdog({
    parentPid: 99999,
    intervalMs: 1000,
    isAliveFn: () => alive,
    setIntervalFn: () => ({ unref() {} }),
    clearIntervalFn: () => { cleared = true; },
    onParentDead: () => { deadCalls += 1; },
  });
  assert.equal(ppid.tick(), false);
  assert.equal(deadCalls, 0);
  alive = false;
  assert.equal(ppid.tick(), true);
  assert.equal(ppid.tick(), false);
  assert.equal(deadCalls, 1);
  assert.equal(cleared, true);
  assert.equal(isProcessAlive(process.pid), true);
  assert.equal(isProcessAlive(-1), false);

  let now = 1000;
  let staleCalls = 0;
  const live = startLivenessWatchdog({
    idleTimeoutMs: 500,
    checkIntervalMs: 1000,
    nowFn: () => now,
    setIntervalFn: () => ({ unref() {} }),
    clearIntervalFn: () => {},
    onStale: () => { staleCalls += 1; },
  });
  now = 1400;
  assert.equal(live.check(), false);
  live.touch();
  now = 1800;
  assert.equal(live.check(), false);
  now = 2000;
  assert.equal(live.check(), true);
  assert.equal(staleCalls, 1);
  live.stop();

  const fakeStdin = new EventEmitter();
  const fakeProc = new EventEmitter();
  const reasons = [];
  const td = attachProcessTeardown({
    stdin: fakeStdin,
    proc: fakeProc,
    onShutdown: (r) => reasons.push(r),
  });
  fakeStdin.emit('close');
  fakeStdin.emit('end');
  fakeProc.emit('SIGINT');
  td.detach();
  assert.deepEqual(reasons, ['stdin_close']);
});

test('T-534: MCP server context initializes lazily with zero eager tool calls', async (t) => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'df-mcp-lazy-'));
  t.after(() => fs.rm(tmpDir, { recursive: true, force: true }));
  const ctx = createControlCenterContext({
    pluginRoot: path.resolve(HERE, '..'),
    v2Root: tmpDir,
    devFolderRoot: tmpDir,
    dataDir: tmpDir,
  });
  assert.equal(ctx.stats.lazyInit, true);
  assert.equal(ctx.stats.toolCalls, 0);
  const srv = createControlCenterMcpServer(ctx);
  assert.ok(srv);
  assert.equal(ctx.stats.toolCalls, 0);
});

test('T-534: inspectGitWorktreeState detects missing & diverged KB files in linked worktree with cleanGitEnv', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'df-wt-kb-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));

  const mainDir = path.join(root, 'main');
  const wtDir = path.join(root, 'feature-kb');
  await fs.mkdir(path.join(mainDir, 'knowledge'), { recursive: true });
  await fs.mkdir(path.join(mainDir, '.index'), { recursive: true });
  await fs.writeFile(path.join(mainDir, 'knowledge', 'catalog.json'), '{"records":[]}\n', 'utf8');
  await fs.writeFile(path.join(mainDir, '.index', 'kb.sqlite'), 'idx-main', 'utf8');
  await fs.writeFile(path.join(mainDir, 'README.md'), 'init\n', 'utf8');

  const git = (cwd, args) => execFileSync('git', ['-C', cwd, ...args], { env: cleanGitEnv(), encoding: 'utf8', windowsHide: true });
  git(mainDir, ['init', '-b', 'main']);
  git(mainDir, ['config', 'user.email', 'test@example.invalid']);
  git(mainDir, ['config', 'user.name', 'Test User']);
  git(mainDir, ['add', 'README.md', 'knowledge/catalog.json']);
  git(mainDir, ['commit', '-m', 'init']);
  git(mainDir, ['worktree', 'add', '-b', 'feat-kb', wtDir]);
  await fs.writeFile(path.join(wtDir, 'knowledge', 'catalog.json'), '{"records":[{"id":"r1"}]}\n', 'utf8');

  const prevGitDir = process.env.GIT_DIR;
  process.env.GIT_DIR = path.join(root, 'decoy.git');
  try {
    const wt = inspectGitWorktreeState(wtDir, { checkRelPaths: ['knowledge/catalog.json', '.index/kb.sqlite'] });
    assert.equal(wt.inGitRepo, true);
    assert.equal(wt.isLinkedWorktree, true);
    assert.equal(wt.isSubmodule, false);
    assert.equal(wt.mismatch, true);
    assert.deepEqual(wt.missingPaths, ['.index/kb.sqlite']);
    assert.deepEqual(wt.divergedPaths, ['knowledge/catalog.json']);

    const kbMod = createKnowledgeBaseModule();
    const summary = await kbMod.getSummary({
      roots: { v2Root: wtDir, kbRoot: '', kbVaultStatus: 'disconnected' },
    });
    assert.equal(summary.data.localKb.worktree.mismatch, true);
    assert.ok(summary.alerts.some((a) => a.code === 'KB_WORKTREE_MISMATCH'));
  } finally {
    if (prevGitDir === undefined) delete process.env.GIT_DIR;
    else process.env.GIT_DIR = prevGitDir;
  }
});

test('T-534: pure installer plan (jsonDeepEqual, JSONC, TOML) and safe idempotent IO apply', async (t) => {
  assert.equal(FLEET_MCP_TARGETS.length, 8);
  assert.equal(jsonDeepEqual({ a: 1, b: [2, { c: 3 }] }, { b: [2, { c: 3 }], a: 1 }), true);
  assert.equal(jsonDeepEqual({ a: 1 }, { a: 2 }), false);

  const jsonc = '{\n  // comment\n  "mcpServers": { "keep": { "command": "x" }, },\n}\n';
  assert.deepEqual(JSON.parse(stripJsoncComments(jsonc)), { mcpServers: { keep: { command: 'x' } } });

  const desired = buildDesiredDfMcpEntries({ pluginRoot: 'C:\\df-plugin', v2Root: 'C:\\df-v2' });
  const p1 = planJsonMcpUpdate(jsonc, desired, { format: 'jsonc' });
  assert.equal(p1.status, 'would_install');
  assert.deepEqual(p1.changedKeys, ['df-control-center', 'df-studio']);
  assert.equal(JSON.parse(p1.nextContent).mcpServers.keep.command, 'x');
  assert.equal(planJsonMcpUpdate(p1.nextContent, desired, { format: 'json' }).status, 'already_configured');

  const t1 = planTomlMcpUpdate('[model]\nname = "gpt"\n', desired);
  assert.equal(t1.status, 'would_install');
  assert.ok(t1.nextContent.includes('[mcp_servers.df-control-center]'));
  assert.ok(t1.nextContent.includes('[model]'));
  assert.equal(planTomlMcpUpdate(t1.nextContent, desired).status, 'already_configured');

  const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), 'df-mcp-home-'));
  t.after(() => fs.rm(homeDir, { recursive: true, force: true }));
  await fs.mkdir(path.join(homeDir, '.gemini', 'config'), { recursive: true });
  await fs.writeFile(
    path.join(homeDir, '.gemini', 'config', 'mcp_config.json'),
    JSON.stringify({ mcpServers: { existing: { command: 'other' } } }, null, 2),
    'utf8',
  );
  await fs.mkdir(path.join(homeDir, '.codex'), { recursive: true });
  await fs.writeFile(path.join(homeDir, '.codex', 'config.toml'), 'model = "gpt-6.3-astra"\n', 'utf8');

  const dry = await inspectFleetMcpClients({ homeDir, pluginRoot: 'C:\\df-plugin', v2Root: 'C:\\df-v2' });
  assert.equal(dry.ok, true);
  assert.equal(dry.summary.needsAction, 7);

  const run1 = await applyFleetMcpInstall({ homeDir, pluginRoot: 'C:\\df-plugin', v2Root: 'C:\\df-v2' });
  assert.equal(run1.ok, true);
  // Creating .gemini/config also detects .gemini (gemini-cli) alongside codex.
  assert.equal(run1.summary.installed, 3);
  const bakExists = await fs.access(path.join(homeDir, '.gemini', 'config', 'mcp_config.json.df-bak')).then(() => true, () => false);
  assert.equal(bakExists, true);

  const run2 = await applyFleetMcpInstall({ homeDir, pluginRoot: 'C:\\df-plugin', v2Root: 'C:\\df-v2' });
  assert.equal(run2.summary.installed, 0);
  assert.equal(run2.summary.updated, 0);
  assert.equal(run2.summary.alreadyConfigured, 3);
});

test('T-534: app_fleet_mcp_installer enforces Default-Deny auth and UI panel passes ARIA/XSS checks', async () => {
  const fn = BUILTIN_TOOL_AUTH_MANIFEST.app_fleet_mcp_installer;
  assert.equal(fn({ action: 'inspect' }), 'public-read');
  assert.equal(fn({ action: 'apply' }), 'confirmed-write');
  assert.equal(fn({ action: 'unknown' }), 'authenticated-write');

  const mod = createFleetModelsModule();
  const reg = createModuleRegistry([mod]);
  await assert.rejects(
    () => reg.invokeTool('app_fleet_mcp_installer', { action: 'apply' }, { sessionToken: 'test-tok' }),
    /WRITE_ACTION_UNAUTHORIZED/,
  );

  const xss = '<script>alert(1)</script>';
  const html = renderMcpInstallerPanel({
    mcpInstaller: {
      report: {
        summary: { alreadyConfigured: 1, needsAction: 1, blockedOrError: 0 },
        clients: [{ id: 'codex', label: `Codex ${xss}`, format: 'toml', configPath: '~/cfg', status: 'would_update', changedKeys: ['df-studio'] }],
      },
    },
  });
  assertNoRawScriptOrHandler(html, 'mcp-installer-panel');
  assertAriaValid(html, 'mcp-installer-panel');
  assert.equal(html.includes('<script>'), false);
  assert.equal(html.includes('style='), false);
});

test('T-550: MiMo opencode-local schema, --data-dir, canonical df-studio flags, JSONC/TOML & target validation', async (t) => {
  // 1. JSONC preserves commas before }/] INSIDE string literals AND handles trailing comma before comments.
  const trickyJsonc = '{\n  // keep\n  "note": "x,}",\n  "arr": ["a,]"],\n  "mcpServers": { "df-control-center": { "command": "old" } }, // legacy comment\n}\n';
  assert.deepEqual(JSON.parse(stripJsoncComments(trickyJsonc)).note, 'x,}');
  assert.deepEqual(JSON.parse(stripJsoncComments(trickyJsonc)).arr, ['a,]']);
  const blockJsonc = '{ "a": 1, /* note */ }';
  assert.deepEqual(JSON.parse(stripJsoncComments(blockJsonc)), { a: 1 });

  // 2. Desired entries include --data-dir and canonical df-studio -NoLogo -NonInteractive -ProjectRoot.
  const desired = buildDesiredDfMcpEntries({ pluginRoot: 'C:\\df-plugin', v2Root: 'C:\\df-v2', dataDir: 'C:\\df-data' });
  assert.deepEqual(desired['df-control-center'].args, ['C:\\df-plugin\\src\\server\\mcp-server.mjs', '--data-dir', 'C:\\df-data']);
  assert.deepEqual(desired['df-studio'].args, ['-NoLogo', '-NoProfile', '-NonInteractive', '-File', 'C:\\df-v2\\scripts\\df-mcp.ps1', '-ProjectRoot', 'C:\\df-v2']);

  // 3. xiaomi-mimo uses rootKey="mcp" + opencode-local format and cleans stale mcpServers key.
  const mimoTarget = FLEET_MCP_TARGETS.find((x) => x.id === 'xiaomi-mimo');
  assert.equal(mimoTarget.rootKey, 'mcp');
  assert.equal(mimoTarget.entryFormat, 'opencode-local');
  const mimoPlan = planJsonMcpUpdate(trickyJsonc, desired, { format: 'jsonc', rootKey: mimoTarget.rootKey, entryFormat: mimoTarget.entryFormat });
  const mimoParsed = JSON.parse(mimoPlan.nextContent);
  assert.equal(mimoParsed.note, 'x,}');
  assert.equal(mimoParsed.mcpServers, undefined);
  assert.equal(mimoParsed.mcp['df-control-center'].type, 'local');
  assert.equal(mimoParsed.mcp['df-control-center'].command[0], 'node');
  assert.ok(mimoParsed.mcp['df-control-center'].command.includes('--data-dir'));
  assert.equal(planJsonMcpUpdate(mimoPlan.nextContent, desired, { format: 'jsonc', rootKey: 'mcp', entryFormat: 'opencode-local' }).status, 'already_configured');

  // 3b. Updating xiaomi-mimo MCP preserves hardened agent (steps, permission) and compaction blocks.
  const hardenedMimo = JSON.stringify({
    $schema: 'https://mimo.xiaomi.com/mimocode/config.json',
    model: 'xiaomi/mimo-v2.6-flash',
    compaction: { auto: true, prune: true, max_context: '250K' },
    agent: {
      plan: { steps: 16, permission: { bash: 'deny', actor: 'deny', task: 'deny', doom_loop: 'deny' } },
      inspector: { steps: 2, tool_allowlist: [] },
    },
    mcp: {},
  }, null, 2);
  const mimoKeepPlan = planJsonMcpUpdate(hardenedMimo, desired, { format: 'jsonc', rootKey: 'mcp', entryFormat: 'opencode-local' });
  const mimoKeepParsed = JSON.parse(mimoKeepPlan.nextContent);
  assert.equal(mimoKeepParsed.compaction.max_context, '250K');
  assert.equal(mimoKeepParsed.agent.plan.steps, 16);
  assert.equal(mimoKeepParsed.agent.plan.permission.actor, 'deny');
  assert.equal(mimoKeepParsed.agent.inspector.steps, 2);
  assert.equal(mimoKeepParsed.mcp['df-control-center'].type, 'local');

  // 4. TOML does not duplicate section headers with trailing comments or quoted names.
  const tomlCommented = 'model = "gpt-6.3-astra"\n\n[mcp_servers.df-studio] # existing\ncommand = "pwsh"\nargs = ["-File", "old.ps1"]\n';
  const tUpdate = planTomlMcpUpdate(tomlCommented, desired);
  assert.equal((tUpdate.nextContent.match(/\[mcp_servers\.df-studio/g) || []).length, 1);
  assert.ok(tUpdate.nextContent.includes('-ProjectRoot'));

  // 5. Unknown targetIds fail closed; uninstalled explicit targetIds do not create directories.
  const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), 'df-mcp-t550-'));
  t.after(() => fs.rm(homeDir, { recursive: true, force: true }));
  const badInsp = await inspectFleetMcpClients({ homeDir, targetIds: ['nonexistent-ide'] });
  assert.equal(badInsp.ok, false);
  assert.match(badInsp.error, /UNKNOWN_MCP_TARGET:nonexistent-ide/);
  const skipApp = await applyFleetMcpInstall({ homeDir, pluginRoot: 'C:\\df-plugin', v2Root: 'C:\\df-v2', dataDir: 'C:\\df-data', targetIds: ['codex'] });
  assert.equal(skipApp.ok, true);
  assert.equal(skipApp.clients[0].status, 'skipped_not_installed');
  const codexCreated = await fs.access(path.join(homeDir, '.codex')).then(() => true, () => false);
  assert.equal(codexCreated, false);
});

test('T-558: detached HEAD preserves repository and commit', async (t) => {
  const dir = os.tmpdir();
  const { default: cp } = await import('node:child_process');
  const { syncBuiltinESMExports } = await import('node:module');
  t.mock.method(cp, 'execFileSync', (_, args) => {
    if (args.includes('symbolic-ref')) throw new Error('detached');
    if (args.includes('--show-toplevel')) return dir;
    return args.includes('--git-common-dir') ? '.git' : 'abcdef0';
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  const state = inspectGitWorktreeState(dir);
  assert.equal(state.inGitRepo, true);
  assert.equal(state.branch, 'DETACHED');
  assert.equal(state.headSha, 'abcdef0');
});

test('T-558: MCP failures carry ok false and guidance stays recoverable', async () => {
  const { createControlCenterMcpServer } = await import('../src/server/mcp-server.mjs');
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { InMemoryTransport } = await import('@modelcontextprotocol/sdk/inMemory.js');
  const server = createControlCenterMcpServer({ registry: {
    hasTool: () => true,
    invokeTool: async name => name === 'guide' ? { recoverable: true, guidance: 'Index first' } : { error: 'failed' },
  } }, { callerAudience: 'app' });
  const client = new Client({ name: 'test', version: '1' });
  const [left, right] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(left);
    await client.connect(right);
    const guide = await client.callTool({ name: 'guide', arguments: {} });
    assert.equal(guide.structuredContent.ok, false);
    assert.notEqual(guide.isError, true);
    assert.match(guide.content[0].text, /Index first/);
    const failed = await client.callTool({ name: 'failure', arguments: {} });
    assert.equal(failed.structuredContent.ok, false);
  } finally {
    await client.close();
    await server.close();
  }
});
