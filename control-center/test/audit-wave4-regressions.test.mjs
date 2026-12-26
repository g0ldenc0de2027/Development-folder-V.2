import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

import {
  compileStablePrefix,
  estimateTokens,
  LocalCasCache,
} from '../src/core/cache-engine.mjs';
import { TodoStore } from '../src/core/todo-store.mjs';
import { createBackupHandoverModule } from '../src/modules/backup-handover.mjs';
import { createMissionControlModule } from '../src/modules/mission-control.mjs';
import { ControlConfigStore } from '../src/core/config-store.mjs';
import { ProcessSupervisor } from '../src/core/process-supervisor.mjs';
import '../src/ui/views/engineering-views.mjs';
import { getView } from '../src/ui/views/registry.mjs';

test('NEW-09: LocalCasCache serializes concurrent writes across separate OS processes via file lock', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'df-cc-new09-'));
  t.after(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  const cacheEngineUrl = pathToFileURL(path.resolve('src/core/cache-engine.mjs')).href;
  const runWorker = (workerId, count) => new Promise((resolve, reject) => {
    const script = `
      import { LocalCasCache } from ${JSON.stringify(cacheEngineUrl)};
      const cas = new LocalCasCache({ store: { roots: { dataDir: ${JSON.stringify(dir)} } } });
      for (let i = 0; i < ${count}; i++) {
        const res = await cas.put({ key: \`k-\${${JSON.stringify(workerId)}}-\${i}\`, value: { workerId: ${JSON.stringify(workerId)}, i }, providerId: 'codex', tokens: 120 });
        if (!res.ok) throw new Error('put failed');
      }
    `;
    const child = spawn(process.execPath, ['--input-type=module', '-e', script], { stdio: 'inherit' });
    child.on('error', reject);
    child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`worker ${workerId} exited ${code}`))));
  });

  await Promise.all([runWorker('w1', 20), runWorker('w2', 20)]);

  const cas = new LocalCasCache({ store: { roots: { dataDir: dir } } });
  for (let i = 0; i < 20; i++) {
    const r1 = await cas.get({ key: `k-w1-${i}`, providerId: 'codex' });
    const r2 = await cas.get({ key: `k-w2-${i}`, providerId: 'codex' });
    assert.equal(r1.hit, true, `missing k-w1-${i}`);
    assert.equal(r2.hit, true, `missing k-w2-${i}`);
  }
  const files = await fs.readdir(dir);
  assert.equal(files.some((f) => f.endsWith('.lock')), false);
});

test('NEW-10: compileStablePrefix preserves stripped timestamps and UUIDs inside dynamicTail and extractedMarkers', () => {
  const ts1 = '2026-12-17T18:00:00.123Z';
  const uuid1 = '11111111-2222-4333-8444-555555555555';
  const ts2 = '2026-12-17T19:30:00Z';
  const uuid2 = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';

  const c1 = compileStablePrefix({
    projectId: 'v2',
    systemPrompt: `Rules generated ${ts1}`,
    repoContext: `Session ${uuid1}`,
    dynamicContext: 'Implement feature X',
    autoStabilize: true,
  });
  const c2 = compileStablePrefix({
    projectId: 'v2',
    systemPrompt: `Rules generated ${ts2}`,
    repoContext: `Session ${uuid2}`,
    dynamicContext: 'Implement feature X',
    autoStabilize: true,
  });

  assert.equal(c1.prefixHash, c2.prefixHash);
  assert.equal(c1.extractedMarkers.length, 2);
  assert.ok(c1.dynamicTail.includes('Implement feature X'));
  assert.ok(c1.dynamicTail.includes(ts1));
  assert.ok(c1.dynamicTail.includes(uuid1));
  assert.ok(c2.dynamicTail.includes(ts2));
  assert.ok(c2.dynamicTail.includes(uuid2));
  assert.ok(c1.dynamicTokens > estimateTokens('Implement feature X'));
});

test('NEW-11: LocalCasCache distinguishes tokens=0 from tokens=null/undefined', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'df-cc-new11-'));
  t.after(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  const cas = new LocalCasCache({ store: { roots: { dataDir: dir } } });
  const payload = 'x'.repeat(210);
  const expectedEst = estimateTokens(payload);

  const putNull = await cas.put({ key: 'k-null', value: payload, providerId: 'codex', tokens: null });
  assert.equal(putNull.tokens, expectedEst);
  assert.ok(putNull.tokens >= 60);
  const getNull = await cas.get({ key: 'k-null', providerId: 'codex' });
  assert.equal(getNull.tokensSaved, expectedEst);

  const putZero = await cas.put({ key: 'k-zero', value: payload, providerId: 'codex', tokens: 0 });
  assert.equal(putZero.tokens, 0);
  const getZero = await cas.get({ key: 'k-zero', providerId: 'codex' });
  assert.equal(getZero.tokensSaved, 0);
});

test('NEW-14: TodoStore.importJson enforces lists/steps limits instead of silent truncation and reports orphanedListRefs', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'df-todo-new14-'));
  const dbPath = path.join(dir, 'todo.sqlite');
  const store = new TodoStore({ dbPath });
  t.after(async () => {
    store.close();
    await fs.rm(dir, { recursive: true, force: true });
  });

  const tooManyLists = Array.from({ length: 101 }, (_, i) => ({ id: `l_${i}`, name: `List ${i}` }));
  assert.throws(
    () => store.importJson({ lists: tooManyLists, tasks: [] }),
    /TODO_IMPORT_TOO_MANY_LISTS/,
  );

  const tooManySteps = Array.from({ length: 101 }, (_, i) => ({ title: `Step ${i}` }));
  assert.throws(
    () => store.importJson({ lists: [], tasks: [{ id: 't_steps', title: 'Heavy task', steps: tooManySteps }] }),
    /TODO_IMPORT_TOO_MANY_STEPS/,
  );

  // Boundary 100 succeeds cleanly + orphanedListRefs & skipped counters are reported
  const okLists = Array.from({ length: 100 }, (_, i) => ({ id: `ok_l_${i}`, name: `List ${i}` }));
  const okSteps = Array.from({ length: 100 }, (_, i) => ({ title: `Step ${i}` }));
  const res = store.importJson({
    lists: okLists,
    tasks: [
      { id: 't_100', listId: 'ok_l_0', title: 'Boundary 100 steps', steps: [...okSteps] },
      { id: 't_orphan', listId: 'missing_lst_999', title: 'Orphan ref task', steps: [{ title: '' }, { title: 'Valid step' }] },
      { id: 't_100', listId: 'ok_l_0', title: 'Duplicate task id' },
    ],
  });
  assert.equal(res.importedLists, 100);
  assert.equal(res.importedTasks, 2);
  assert.equal(res.skippedTasks, 1);
  assert.equal(res.importedSteps, 101);
  assert.equal(res.skippedSteps, 1);
  assert.equal(res.orphanedListRefs.length, 1);
  assert.deepEqual(res.orphanedListRefs[0], {
    taskId: 't_orphan',
    title: 'Orphan ref task',
    requestedListId: 'missing_lst_999',
  });
});

test('Wave 4: backup-handover exposes backup_drill action and renders honest DR posture KPIs', async (t) => {
  const mod = createBackupHandoverModule();
  const tool = mod.tools.find((item) => item.name === 'app_backup_action');
  assert.ok(tool);
  assert.ok(tool.inputSchema.properties.action.enum.includes('backup_drill'));

  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'df-cc-bak-w4-'));
  t.after(() => fs.rm(tmpRoot, { recursive: true, force: true }));
  const summary = await mod.getSummary({
    roots: { v2Root: tmpRoot, devFolderRoot: tmpRoot },
    getWorkspaceTargets: async () => [{ id: 'v2:main', label: 'V2 Main', path: tmpRoot }],
  });
  assert.equal(summary.data.lastDrillStatus, null);
  assert.equal(summary.data.lastRtoMs, null);
  assert.equal(summary.data.rpoTargetOk, null);

  const view = getView('backup-handover');
  assert.ok(view);
  const emptyHtml = view.render({
    dashboard: { summaries: { 'backup-handover': summary.data } },
    selectedEngTarget: 'v2:main',
    crossIdeM1: {},
  });
  assert.ok(emptyHtml.includes('data-cmd="backup_drill"'));
  assert.ok(emptyHtml.includes('Не проводилось'));
  assert.ok(emptyHtml.includes('Не измерено'));

  const ranHtml = view.render({
    dashboard: {
      summaries: {
        'backup-handover': {
          ...summary.data,
          lastDrillStatus: 'pass',
          lastRtoMs: 142,
          rpoTargetOk: true,
        },
      },
    },
    selectedEngTarget: 'v2:main',
    crossIdeM1: {},
  });
  assert.ok(ranHtml.includes('142 мс'));
  assert.ok(ranHtml.includes('Подтверждён'));
});

test('Wave 5: app_run_doctor rejects corrupt KB JSON and parses structured registry/readiness JSON checks', async (t) => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'df-cc-doc-w5-'));
  t.after(() => fs.rm(tmpDir, { recursive: true, force: true }));

  const v2Root = path.join(tmpDir, 'v2');
  const kbRoot = path.join(tmpDir, 'kb');
  const dataDir = path.join(tmpDir, 'data');
  await Promise.all([
    fs.mkdir(path.join(v2Root, 'scripts'), { recursive: true }),
    fs.mkdir(path.join(kbRoot, 'knowledge'), { recursive: true }),
    fs.mkdir(path.join(kbRoot, 'rules'), { recursive: true }),
    fs.mkdir(dataDir, { recursive: true }),
  ]);
  await fs.writeFile(path.join(v2Root, 'scripts', 'df.ps1'), 'param([Parameter(ValueFromRemainingArguments=$true)][string[]]$A)\n\'{"status":"pass","mode":"standard"}\'\n', 'utf8');
  await fs.writeFile(path.join(v2Root, 'scripts', 'verify-studio-registry.ps1'), 'param([string]$RepoRoot, [switch]$Json)\n\'{"status":"pass","cliCount":22,"mcpCount":34,"profileCount":9}\'\n', 'utf8');
  await fs.writeFile(path.join(v2Root, 'scripts', 'studio-readiness.ps1'), 'param([string]$ProjectRoot, [switch]$Json)\n\'{"overallStatus":"ready"}\'\n', 'utf8');
  await fs.writeFile(path.join(kbRoot, 'knowledge', 'catalog.json'), '{not-valid-json', 'utf8');
  await fs.writeFile(path.join(kbRoot, 'rules', 'policy-lock.json'), '{"schemaVersion":2,"files":[]}\n', 'utf8');

  const store = new ControlConfigStore({
    roots: { pluginRoot: tmpDir, dataDir, v2Root, kbRoot, configured: true },
  });
  const supervisor = new ProcessSupervisor({ store });
  const mod = createMissionControlModule();
  const docTool = mod.tools.find((item) => item.name === 'app_run_doctor');

  const badRes = await docTool.handler({}, { roots: { v2Root, kbRoot, dataDir }, store, supervisor });
  const kbBad = badRes.checks.find((c) => c.id === 'kb_root');
  const v2Doc = badRes.checks.find((c) => c.id === 'v2_doctor');
  const regChk = badRes.checks.find((c) => c.id === 'studio_registry');
  const rdyChk = badRes.checks.find((c) => c.id === 'studio_readiness');
  assert.equal(kbBad?.ok, false);
  assert.equal(v2Doc?.ok, true);
  assert.equal(regChk?.ok, true);
  assert.equal(rdyChk?.ok, true);
  assert.equal(badRes.allOk, false);
});

test('T-550: honest UI/backend failures (doctor missing kbRoot/scripts, spec downgrade guard, ai-dialog draft honesty, journal 0 inspectors, kb inbox disconnected, click handler tr)', async (t) => {
  const emptyV2 = await fs.mkdtemp(path.join(os.tmpdir(), 'df-t550-doc-'));
  t.after(() => fs.rm(emptyV2, { recursive: true, force: true }));
  const store = new ControlConfigStore({ roots: { dataDir: emptyV2, v2Root: emptyV2, kbRoot: '' } });
  const supervisor = new ProcessSupervisor({ store });
  const mcMod = createMissionControlModule();
  const docTool = mcMod.tools.find((x) => x.name === 'app_run_doctor');
  const docRes = await docTool.handler({}, { roots: { v2Root: emptyV2, kbRoot: '', hubRoot: '', dataDir: emptyV2 }, store, supervisor });
  assert.equal(docRes.allOk, false);
  assert.equal(docRes.checks.find((c) => c.id === 'kb_root')?.ok, false);
  assert.equal(docRes.checks.find((c) => c.id === 'studio_registry')?.ok, false);
  assert.equal(docRes.checks.find((c) => c.id === 'studio_readiness')?.ok, false);

  const { createSpecStudioModule } = await import('../src/modules/spec-studio.mjs');
  const specDir = path.join(emptyV2, 'spec');
  await fs.mkdir(specDir, { recursive: true });
  await fs.writeFile(path.join(specDir, 'BRIEF.md'), 'Онлайн-оплата картой и 152-ФЗ персональные данные.\n', 'utf8');
  const cfgPath = path.join(emptyV2, '.df-spec-studio.json');
  await fs.writeFile(cfgPath, JSON.stringify({ preset: 'standard', manualProfile: 'Full' }), 'utf8');
  const ssMod = createSpecStudioModule();
  const ssTool = ssMod.tools.find((x) => x.name === 'app_spec_studio_action');
  const ssRes = await ssTool.handler(
    { action: 'save_config', manualProfile: 'Lite', projectDir: emptyV2 },
    { roots: { v2Root: emptyV2, dataDir: emptyV2 }, store },
  );
  assert.equal(ssRes.ok, false);
  assert.equal(ssRes.code, 'RISK_DOWNGRADE_BLOCKED');
  const persisted = JSON.parse(await fs.readFile(cfgPath, 'utf8'));
  assert.equal(persisted.manualProfile, 'Full');

  const { createAiDialogModule } = await import('../src/modules/ai-dialog.mjs');
  const aiMod = createAiDialogModule();
  const aiTool = aiMod.tools.find((x) => x.name === 'app_ai_dialog_action');
  const aiRes = await aiTool.handler(
    { action: 'send_message', text: 'Проверь контекст', projectPath: emptyV2, projectName: 'T550' },
    { roots: { v2Root: emptyV2, dataDir: emptyV2, kbRoot: 'C:\\invalid-kb', kbVaultStatus: 'disconnected' }, store },
  );
  assert.equal(aiRes.reply.verified_by_df, false);
  assert.equal(aiRes.reply.role_details.developer.draft_only, true);
  assert.equal(aiRes.reply.kb_context.shared_status, 'KB_SHARED_UNAVAILABLE');

  const { createKnowledgeBaseModule } = await import('../src/modules/knowledge-base.mjs');
  const kbMod = createKnowledgeBaseModule();
  const kbTool = kbMod.tools.find((x) => x.name === 'app_kb_action');
  const kbRes = await kbTool.handler(
    { action: 'inbox_list' },
    { roots: { v2Root: emptyV2, kbRoot: '', kbVaultStatus: 'disconnected' }, store },
  );
  assert.equal(kbRes.ok, false);
  assert.equal(kbRes.connected, false);
  assert.equal(kbRes.errorCode, 'SHARED_KB_DISCONNECTED');

  const { createImprovementJournalModule } = await import('../src/modules/improvement-journal.mjs');
  const ijMod = createImprovementJournalModule({
    cliExecutor: async () => ({ ok: false, unavailable: true, error: 'CLI_NOT_FOUND' }),
  });
  const ijTool = ijMod.tools.find((x) => x.name === 'app_improvement_journal_action');
  const added = await ijTool.handler(
    { action: 'add_finding', title: 'Test unavailable tribunal', severity: 'P2' },
    { roots: { v2Root: emptyV2, dataDir: emptyV2, kbRoot: '' }, store },
  );
  const insp = await ijTool.handler(
    { action: 'run_ai_inspection', id: added.item.id, tier: 'auto' },
    { roots: { v2Root: emptyV2, dataDir: emptyV2, kbRoot: '' }, store },
  );
  assert.equal(insp.ok, false);
  assert.equal(insp.errorCode, 'NO_INSPECTORS_AVAILABLE');
  assert.equal(insp.availableInspectorsCount, 0);

  const handlerSrc = await fs.readFile(path.resolve('src/ui/views/app-click-handler.mjs'), 'utf8')
    + '\n' + await fs.readFile(path.resolve('src/ui/views/app-click-misc.mjs'), 'utf8');
  assert.ok(handlerSrc.includes("return tr(res, 'Остановлен',"));
  assert.ok(handlerSrc.includes("tr(res, 'Все остановлены',"));
  assert.ok(handlerSrc.includes("return tr(res, `Бэкап: ${btn.dataset.cmd}`,"));
  assert.ok(handlerSrc.includes("return tr(res, `БЗ: ${btn.dataset.cmd}`,"));
});

test('T-554: app_approve_pr confirmed-write, SHA mismatch, list_catalog bridgeReady, dynamic DS modal, cache-diag & rateSource', async (t) => {
  const { createPrReleaseGateModule } = await import('../src/modules/pr-release-gate.mjs');
  const { resolveToolAuthClass } = await import('../src/core/tool-auth-policy.mjs');
  assert.equal(resolveToolAuthClass('app_approve_pr', {}).authClass, 'confirmed-write');

  const prMod = createPrReleaseGateModule();
  const approveTool = prMod.tools.find((x) => x.name === 'app_approve_pr');
  assert.ok(approveTool);

  const audits = [];
  const store = {
    appendOperatorAudit: async (a, target, detail) => { audits.push({ a, target, detail }); },
  };
  const mismatch = await approveTool.handler(
    { number: 42, repoLabel: 'Development-folder-V.2', expectedHeadSha: 'abcdef1' },
    {
      roots: { v2Root: 'C:\\repo', kbRoot: '' },
      store,
      ghExecutor: async () => ({ stdout: JSON.stringify({ state: 'OPEN', isDraft: false, headRefOid: '9999999abcdef' }) }),
    },
  );
  assert.equal(mismatch.ok, false);
  assert.equal(mismatch.code, 'PR_HEAD_SHA_MISMATCH');

  const calls = [];
  const okRes = await approveTool.handler(
    { number: 42, repoLabel: 'Development-folder-V.2', expectedHeadSha: 'abcdef1', note: 'LGTM' },
    {
      roots: { v2Root: 'C:\\repo', kbRoot: '' },
      store,
      ghExecutor: async (ghArgs) => {
        calls.push(ghArgs);
        if (ghArgs[1] === 'view') return { stdout: JSON.stringify({ state: 'OPEN', isDraft: false, headRefOid: 'abcdef123456', url: 'https://github.com/x/y/pull/42' }) };
        return { stdout: '' };
      },
    },
  );
  assert.equal(okRes.ok, true);
  assert.equal(okRes.reviewed, true);
  assert.ok(calls.some((c) => c[0] === 'pr' && c[1] === 'review' && c.includes('--approve')));
  assert.equal(audits.length, 1);

  const ghFail = await approveTool.handler(
    { number: 42, repoLabel: 'Development-folder-V.2', expectedHeadSha: 'abcdef1' },
    {
      roots: { v2Root: 'C:\\repo', kbRoot: '' },
      store,
      ghExecutor: async () => { throw new Error('auth failed'); },
    },
  );
  assert.equal(ghFail.ok, false);
  assert.equal(ghFail.code, 'GH_APPROVE_FAILED');

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'df-t554-'));
  t.after(() => fs.rm(tmpDir, { recursive: true, force: true }));
  const { createSpecGateSecurityModule } = await import('../src/modules/spec-gate-security.mjs');
  const sgsMod = createSpecGateSecurityModule();
  const catTool = sgsMod.tools.find((x) => x.name === 'app_df_studio_mcp_action');
  const catNoBridge = await catTool.handler({ action: 'list_catalog' }, { roots: { v2Root: tmpDir }, store });
  assert.equal(catNoBridge.bridgeReady, false);
  assert.equal(catNoBridge.bridgeWarning, 'DF_MCP_SCRIPT_NOT_FOUND');

  const { renderDesignStudioQuickModal } = await import('../src/ui/views/design-studio-quick-modal.mjs');
  const emptyModal = renderDesignStudioQuickModal({ summaries: {} }, { dsQuickModalOpen: true });
  assert.ok(emptyModal.includes('НЕТ ДАННЫХ'));
  assert.ok(!emptyModal.includes('114'));
  assert.ok(!emptyModal.includes('ai-agent-workbench'));

  const handlerSrc = await fs.readFile(path.resolve('src/ui/views/app-click-handler.mjs'), 'utf8')
    + '\n' + await fs.readFile(path.resolve('src/ui/views/app-click-misc.mjs'), 'utf8');
  assert.ok(handlerSrc.includes("'gpt-6.3-astra'"));
  assert.ok(!handlerSrc.includes('lintRes?.compiled?.lint?.score ?? 100'));

  const { createUsageEconomicsModule } = await import('../src/modules/usage-economics.mjs');
  const ueMod = createUsageEconomicsModule();
  const cacheTool = ueMod.tools.find((x) => x.name === 'app_cache_engine_action');
  const compRes = await cacheTool.handler(
    { action: 'compress_output', providerId: 'codex', rawText: 'ok\n'.repeat(20) },
    {
      roots: { v2Root: tmpDir, dataDir: tmpDir },
      store: {
        roots: { v2Root: tmpDir, dataDir: tmpDir },
        readControlConfig: async () => ({ agents: { codex: { model: 'gpt-6.3-astra' } }, customPricing: { 'codex:gpt-6.3-astra': { inputPer1M: 5.0 } } }),
        readPricingCatalog: async () => ({ rates: {} }),
        readScoreboard: async () => ({ agents: [] }),
        mutateControlConfig: async (fn) => fn({}),
        getConfig: () => ({}),
      },
    },
  );
  assert.equal(compRes.ok, true);
  assert.equal(compRes.inputPer1M, 5.0);
  assert.equal(compRes.rateSource, 'custom_override');
});

test('T-559: Token Craft preserves UTC and supports local day boundaries', async (t) => {
  const { DatabaseSync } = await import('node:sqlite');
  const { summarizeTokenCraftDb } = await import('../src/core/token-craft-telemetry.mjs');
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec('CREATE TABLE ccr_entries(id, command, content_type, exit_code, raw_bytes, compact_bytes, raw_tokens, compact_tokens, created_at)');
  const now = Date.parse('2026-06-10T23:30:00Z');
  t.mock.method(Date, 'now', () => now);
  assert.equal(summarizeTokenCraftDb(db).periodStartsUtc.today, '2026-06-10T00:00:00.000Z');
  const local = new Date(now);
  const start = new Date(local.getFullYear(), local.getMonth(), local.getDate());
  assert.equal(summarizeTokenCraftDb(db, { dayBoundary: 'local' }).periodStartsUtc.today, start.toISOString());
});

test('T-559: CAS and compression use the model rate including explicit zero', async (t) => {
  const { createUsageEconomicsModule } = await import('../src/modules/usage-economics.mjs');
  const { ModuleRegistry } = await import('../src/modules/registry.mjs');
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'df-rate-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const store = { roots: { dataDir }, readControlConfig: async () => ({
    agents: { demo: { model: 'paid' } },
    customPricing: { 'demo:paid': { inputPer1M: 7 }, 'demo:free': { inputPer1M: 0 } },
  }) };
  const registry = new ModuleRegistry([createUsageEconomicsModule()]);
  const run = (args) => registry.invokeTool('app_cache_engine_action', { ...args, _appToken: 'local' }, { store, sessionToken: 'local' });
  await run({ action: 'cas_put', providerId: 'demo', key: 'k', value: 'v', tokens: 1000 });
  const hit = await run({ action: 'cas_get', key: 'k' });
  assert.equal(hit.usdSaved, 0.007);
  const free = await run({ action: 'compress_output', providerId: 'demo', modelId: 'free', rawText: 'ok\n'.repeat(500) });
  assert.equal(free.inputPer1M, 0);
  assert.equal(free.usdSaved, 0);
});

test('T-559: malformed aged owner remains UNKNOWN, only ESRCH reclaims a valid PID', async (t) => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'df-owner-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const cas = new LocalCasCache({ store: { roots: { dataDir } } });
  const lock = cas.cacheFilePath + '.lock';
  let now = Date.now();
  t.mock.method(Date, 'now', () => (now += 11000));
  const probe = t.mock.method(process, 'kill', () => { throw Object.assign(new Error(), { code: 'ESRCH' }); });
  await fs.writeFile(lock, '123junk:1');
  await fs.utimes(lock, 1, 1);
  await assert.rejects(cas.put({ key: 'k' }), { code: 'ERR_CACHE_LOCK_TIMEOUT' });
  assert.equal(probe.mock.callCount(), 0);
  assert.equal(await fs.readFile(lock, 'utf8'), '123junk:1');
  await fs.writeFile(lock, '123:1');
  await fs.utimes(lock, 1, 1);
  assert.equal((await cas.put({ key: 'k' })).ok, true);
  assert.equal(probe.mock.callCount(), 1);
});
