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
