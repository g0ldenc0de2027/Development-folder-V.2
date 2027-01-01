import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createSpecStudioModule } from '../src/modules/spec-studio.mjs';
import { createWorkspacePickerModule } from '../src/modules/workspace-picker.mjs';
import { createAiDialogModule } from '../src/modules/ai-dialog.mjs';
import { backupScriptArgs } from '../src/modules/backup-handover.mjs';
import { createPrReleaseGateModule } from '../src/modules/pr-release-gate.mjs';
import { FLEET_MCP_TARGETS } from '../src/core/mcp-installer-plan.mjs';
import { clearPendingCommercialHandoff, restorePendingCommercialHandoff } from '../src/ui/views/create-project-view.mjs';
import { handleCodeGraphAction, renderCodeGraphPanel } from '../src/ui/views/code-graph-panel.mjs';

async function makeTmp(t, prefix = 'T-568-') {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

const VALID_LITE_SPEC = `# SPEC — Golden App

## Цель и контекст

Система обработки заявок с прозрачной валидацией и экспортом.

## Требования

### REQ-001 — Приём заявки
- **Приоритет:** Must
- **Владелец:** Owner
- **Описание:** Когда пользователь отправляет форму заявки, система ДОЛЖНА сохранить запись не дольше 1500 мс.
- **Критерии приёмки:** AC-001

### REQ-002 — Ошибки валидации
- **Приоритет:** Should
- **Владелец:** Owner
- **Описание:** Если поле пустое, то система ДОЛЖНА вернуть сообщение об ошибке с указанием поля.
- **Критерии приёмки:** AC-002

## Out-of-Scope (Не входит в поставку)

- Внешний биллинг и SMS-рассылки.
`;

const VALID_FEATURE = `Feature: Заявки
  @REQ-001
  Scenario: Успешное сохранение заявки
    Given открыта форма

  @REQ-002 @negative
  Scenario: Ошибка при пустом поле
    Given пустое поле
`;

test('T-568: spec-studio fails closed strictly with BASELINE_CORRUPT on corrupt/mismatched latest baseline', async (t) => {
  const dir = await makeTmp(t, 'T-568-spec-');
  await fs.mkdir(path.join(dir, 'spec', 'baselines', 'BL-0005'), { recursive: true });
  await fs.mkdir(path.join(dir, 'spec', 'acceptance'), { recursive: true });
  await fs.writeFile(path.join(dir, 'spec', 'baselines', 'BL-0005', 'manifest.json'), JSON.stringify({ baselineId: 'BL-0002', specSha256: 'a'.repeat(64) }), 'utf8');
  await fs.writeFile(path.join(dir, 'spec', 'SPEC.md'), VALID_LITE_SPEC, 'utf8');
  await fs.writeFile(path.join(dir, 'spec', 'acceptance', 'main.feature'), VALID_FEATURE, 'utf8');

  const mod = createSpecStudioModule();
  const tool = mod.tools[0];
  const res = await tool.handler({ action: 'approve_g4', projectDir: dir }, { roots: { v2Root: dir }, store: { appendOperatorAudit: async () => {} } });
  assert.equal(res.ok, false);
  assert.equal(res.code, 'BASELINE_CORRUPT');
  const dirs = await fs.readdir(path.join(dir, 'spec', 'baselines'));
  assert.equal(dirs.includes('BL-0001'), false);
});

test('T-568: workspace-picker refuses overwriting non-empty directory on empty project', async (t) => {
  const parent = await makeTmp(t, 'T-568-ws-');
  const existing = path.join(parent, 'my-existing-app');
  await fs.mkdir(existing, { recursive: true });
  await fs.writeFile(path.join(existing, 'important.txt'), 'keep me', 'utf8');

  const mod = createWorkspacePickerModule();
  const wsTool = mod.tools.find((x) => x.name === 'app_workspace_action');
  assert.ok(wsTool);
  const res = await wsTool.handler(
    { action: 'create_project', parentDir: parent, name: 'my-existing-app', preset: 'empty', profiles: [] },
    { roots: { v2Root: parent, dataDir: parent }, store: { mutateControlConfig: async () => {}, appendOperatorAudit: async () => {} } },
  );
  assert.equal(res.ok, false);
  assert.equal(res.code, 'PROJECT_DIR_ALREADY_EXISTS');
  assert.equal(await fs.readFile(path.join(existing, 'important.txt'), 'utf8'), 'keep me');
});

test('T-568: ai-dialog fails closed on corrupt .df-ai-dialog.json, refuses empty path write & reports honest create_ticket', async (t) => {
  const dir = await makeTmp(t, 'T-568-dlg-');
  const file = path.join(dir, '.df-ai-dialog.json');
  await fs.writeFile(file, '{BROKEN', 'utf8');

  const mod = createAiDialogModule();
  const tool = mod.tools[0];
  await assert.rejects(
    () => tool.handler({ action: 'list_threads' }, { roots: { dataDir: dir }, store: { appendOperatorAudit: async () => {} } }),
    /DIALOG_STORE_CORRUPT/,
  );
  assert.equal(await fs.readFile(file, 'utf8'), '{BROKEN');

  await assert.rejects(
    () => tool.handler({ action: 'create_thread', title: 'Test' }, { roots: {}, store: { appendOperatorAudit: async () => {} } }),
    /DIALOG_STORE_PATH_UNAVAILABLE/,
  );

  const cleanDir = await makeTmp(t, 'T-568-dlg-ok-');
  const sent = await tool.handler(
    { action: 'send_message', text: 'Plan check', dispatchMode: 'host_draft' },
    { roots: { dataDir: cleanDir }, store: { appendOperatorAudit: async () => {} } },
  );
  assert.equal(sent.ok, true);
  assert.equal(sent.reply.proposed_actions[1].gate_type, 'permit');
  const act = await tool.handler(
    { action: 'apply_action', threadId: sent.thread.thread_id, msgId: sent.reply.msg_id, decision: 'create_ticket' },
    { roots: { dataDir: cleanDir }, store: { appendOperatorAudit: async () => {} } },
  );
  assert.equal(act.ok, true);
  assert.equal(act.ticketCreated, false);
  assert.equal(act.nextAction, 'app_create_ai_ticket');
});

test('T-568: backupScriptArgs rejects comma, blank, and >16 sqlitePaths instead of silently dropping DBs', () => {
  assert.throws(() => backupScriptArgs({ sqlitePaths: ['a,b.sqlite'] }), /BACKUP_SQLITE_PATH_COMMA_FORBIDDEN/);
  assert.throws(() => backupScriptArgs({ sqlitePaths: ['   '] }), /BACKUP_SQLITE_PATH_INVALID/);
  const seventeen = Array.from({ length: 17 }, (_, i) => `db${i}.sqlite`);
  assert.throws(() => backupScriptArgs({ sqlitePaths: seventeen }), /BACKUP_SQLITE_PATHS_LIMIT_EXCEEDED/);
  const ok = backupScriptArgs({ sqlitePaths: ['one.sqlite', 'two.sqlite'] });
  assert.deepEqual(ok, ['-SqlitePaths', 'one.sqlite,two.sqlite']);
});

test('T-568: pr-release-gate rejects all-SKIPPED/NEUTRAL as SUCCESS & fails closed on TOCTOU / empty post-SHA', async () => {
  const mod = createPrReleaseGateModule();
  const refresh = mod.tools.find((x) => x.name === 'app_refresh_prs');
  const approve = mod.tools.find((x) => x.name === 'app_approve_pr');

  const refRes = await refresh.handler({}, {
    roots: { v2Root: 'repo', kbRoot: '' },
    store: { appendOperatorAudit: async () => {} },
    ghExecutor: async () => ({
      stdout: JSON.stringify([{
        number: 99,
        title: 'Only skipped checks',
        headRefName: 'feat/x',
        headRefOid: '1111111aaaa',
        baseRefOid: '2222222bbbb',
        mergeStateStatus: 'CLEAN',
        isDraft: false,
        url: 'https://github.com/o/r/pull/99',
        statusCheckRollup: [{ status: 'COMPLETED', conclusion: 'SKIPPED' }],
      }]),
    }),
  });
  assert.equal(refRes.repos[0].prs[0].ciStatus, 'NEUTRAL');
  assert.equal(refRes.repos[0].prs[0].readyToSquashMerge, false);

  let viewCount = 0;
  const toctouRes = await approve.handler(
    { number: 99, repoLabel: 'Development-folder-V.2', expectedHeadSha: '1111111' },
    {
      roots: { v2Root: 'repo', kbRoot: '' },
      store: { appendOperatorAudit: async () => {} },
      ghExecutor: async (ghArgs) => {
        if (ghArgs[1] === 'view') {
          viewCount += 1;
          return { stdout: JSON.stringify({ state: 'OPEN', isDraft: false, headRefOid: viewCount === 1 ? '1111111aaaa' : '9999999cccc' }) };
        }
        return { stdout: '' };
      },
    },
  );
  assert.equal(toctouRes.ok, false);
  assert.equal(toctouRes.code, 'PR_HEAD_SHA_CHANGED_TOCTOU');

  viewCount = 0;
  const emptyPostRes = await approve.handler(
    { number: 99, repoLabel: 'Development-folder-V.2', expectedHeadSha: '1111111' },
    {
      roots: { v2Root: 'repo', kbRoot: '' },
      store: { appendOperatorAudit: async () => {} },
      ghExecutor: async (ghArgs) => {
        if (ghArgs[1] === 'view') {
          viewCount += 1;
          return { stdout: JSON.stringify(viewCount === 1 ? { state: 'OPEN', isDraft: false, headRefOid: '1111111aaaa' } : {}) };
        }
        return { stdout: '' };
      },
    },
  );
  assert.equal(emptyPostRes.ok, false);
  assert.equal(emptyPostRes.code, 'PR_HEAD_SHA_UNVERIFIED_AFTER_APPROVE');
});

test('T-568: mcp-installer-plan points Antigravity to .gemini/config/mcp_config.json', () => {
  const ag = FLEET_MCP_TARGETS.find((x) => x.id === 'antigravity');
  assert.equal(ag.relConfigPath, '.gemini/config/mcp_config.json');
  assert.equal(ag.detectDir, '.gemini/config');
});

test('T-568: commercial handoff persists/clears via localStorage & code-graph panel resolves workspace-picker', async () => {
  const prevWin = globalThis.window;
  const store = new Map();
  globalThis.window = {
    localStorage: {
      getItem: (k) => store.get(k) ?? null,
      setItem: (k, v) => store.set(k, v),
      removeItem: (k) => store.delete(k),
    },
  };
  try {
    store.set('df-cc-ci-handoff', JSON.stringify({ name: 'demo-app', brief: 'My brief', tier: 'C2', preset: 'webapp' }));
    const st = {};
    assert.equal(restorePendingCommercialHandoff(st), true);
    assert.equal(st.cp.name, 'demo-app');
    assert.equal(st.cp.brief, 'My brief');
    clearPendingCommercialHandoff();
    assert.equal(store.has('df-cc-ci-handoff'), false);
  } finally {
    if (prevWin === undefined) delete globalThis.window;
    else globalThis.window = prevWin;
  }

  let captured = null;
  const toasts = [];
  const state = {
    dashboard: { summaries: { 'workspace-picker': { activeWorkspacePath: '/repo/proj-wp', activeProject: { name: 'proj-wp' } } } },
    codeGraph: { query: 'foo' },
  };
  await handleCodeGraphAction('cg-explore', null, {
    state,
    transport: { callTool: async (_name, args) => { captured = args; return { ok: false, error: 'INDEX_BROKEN' }; } },
    addToast: (msg, level) => toasts.push({ msg, level }),
    render: () => {},
  });
  assert.equal(captured.projectDir, '/repo/proj-wp');
  assert.equal(toasts[0].level, 'err');
  const html = renderCodeGraphPanel(state);
  assert.match(html, /proj-wp/);
  assert.match(html, /INDEX_BROKEN/);
  assert.doesNotMatch(html, /style\s*=/i);
});

test('T-615 IMM-08: aud0003 invokes app_workspace_action through ModuleRegistry.invokeTool with schema validation', async () => {
  const { ModuleRegistry } = await import('../src/modules/registry.mjs');
  const reg = new ModuleRegistry([createWorkspacePickerModule()]);
  const res = await reg.invokeTool('app_workspace_action', { action: 'wizard_preflight' }, { roots: { dataDir: os.tmpdir(), v2Root: os.tmpdir() } });
  assert.equal(typeof res.ok, 'boolean');
  assert.ok(Array.isArray(res.checks) || res.preflight !== undefined || 'error' in res || 'ok' in res);
  await assert.rejects(
    () => reg.invokeTool('app_workspace_action', { action: 'wizard_preflight', __bogusKey: 1 }, { roots: { dataDir: os.tmpdir(), v2Root: os.tmpdir() } }),
    /INVALID_TOOL_ARGS/,
  );
});
