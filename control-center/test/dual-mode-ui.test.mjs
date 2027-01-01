import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { createAiDialogModule } from '../src/modules/ai-dialog.mjs';
import { createWorkspacePickerModule, inspectWorkspaceFolder } from '../src/modules/workspace-picker.mjs';
import { createModuleRegistry } from '../src/modules/registry.mjs';
import { BUILTIN_TOOL_AUTH_MANIFEST } from '../src/core/tool-auth-policy.mjs';
import {
  computeLiveLimitAlerts,
  renderGlobalLimitAlertRibbon,
  renderQuotaActionModal,
  renderQuotaThresholdChartSvg,
  renderTokenShareDonutSvg,
} from '../src/ui/views/fleet-limit-alerts.mjs';
import { renderWorkspacePickerModal } from '../src/ui/views/workspace-picker-modal.mjs';
import { renderAiDialogPanel } from '../src/ui/views/ai-dialog-view.mjs';
import { MINIMAL_TABS, renderMinimalWorkspace, renderModeHeaderControls } from '../src/ui/views/minimal-mode-view.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CC_ROOT = path.resolve(HERE, '..');
const REPO_ROOT = process.env.DF_CONTROL_V2_ROOT
  ? path.resolve(process.env.DF_CONTROL_V2_ROOT)
  : path.resolve(HERE, '../..');
const { assertAriaValid, assertNoRawScriptOrHandler } = await import(
  pathToFileURL(path.join(REPO_ROOT, 'scripts', 'lib', 'dom-contract.mjs')).href
);

function createMockStore() {
  let cfg = { schemaVersion: 3, recentWorkspaces: [], fleetAccounts: [] };
  const audit = [];
  return {
    audit,
    getConfig: () => cfg,
    readControlConfig: async () => structuredClone(cfg),
    mutateControlConfig: async (fn) => {
      const next = structuredClone(cfg);
      await fn(next);
      cfg = next;
      return structuredClone(cfg);
    },
    appendOperatorAudit: async (action, target, detail) => { audit.push({ action, target, detail }); },
  };
}

test('T-532: Default-Deny manifest covers app_workspace_action and app_ai_dialog_action', () => {
  assert.equal(typeof BUILTIN_TOOL_AUTH_MANIFEST.app_workspace_action, 'function');
  assert.equal(typeof BUILTIN_TOOL_AUTH_MANIFEST.app_ai_dialog_action, 'function');
  assert.equal(BUILTIN_TOOL_AUTH_MANIFEST.app_workspace_action({ action: 'pick_folder' }), 'public-read');
  assert.equal(BUILTIN_TOOL_AUTH_MANIFEST.app_workspace_action({ action: 'inspect_folder' }), 'public-read');
  assert.equal(BUILTIN_TOOL_AUTH_MANIFEST.app_workspace_action({ action: 'create_project', dryRun: true }), 'public-read');
  assert.equal(BUILTIN_TOOL_AUTH_MANIFEST.app_workspace_action({ action: 'create_project', dryRun: false }), 'confirmed-write');
  assert.equal(BUILTIN_TOOL_AUTH_MANIFEST.app_workspace_action({ action: 'open_folder' }), 'authenticated-write');
  assert.equal(BUILTIN_TOOL_AUTH_MANIFEST.app_ai_dialog_action({ action: 'list_threads' }), 'public-read');
  assert.equal(BUILTIN_TOOL_AUTH_MANIFEST.app_ai_dialog_action({ action: 'delete_thread' }), 'confirmed-write');
  assert.equal(BUILTIN_TOOL_AUTH_MANIFEST.app_ai_dialog_action({ action: 'send_message' }), 'authenticated-write');
});

test('T-532: workspace-picker inspects folders, warns on cloud paths, opens folder, and creates project dry-run', async (t) => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'df-ws-picker-'));
  t.after(() => fs.rm(tmpDir, { recursive: true, force: true }));

  const projDir = path.join(tmpDir, 'demo-app');
  await fs.mkdir(path.join(projDir, '.git'), { recursive: true });
  await fs.writeFile(path.join(projDir, 'AGENTS.md'), '# Agents\n', 'utf8');

  const cloudCheck = inspectWorkspaceFolder(path.join(tmpDir, 'OneDrive', 'missing'));
  assert.equal(cloudCheck.ok, false);
  assert.ok(cloudCheck.warnings.includes('CLOUD_SYNC_FOLDER_RISK'));

  const mod = createWorkspacePickerModule();
  const registry = createModuleRegistry([mod]);
  const store = createMockStore();
  const ctx = { roots: { devFolderRoot: tmpDir, v2Root: projDir, pluginRoot: tmpDir, dataDir: tmpDir }, store, sessionToken: 'tok-test-123456' };

  await assert.rejects(
    () => registry.invokeTool('app_workspace_action', { action: 'open_folder', folderPath: projDir }, ctx),
    /WRITE_ACTION_UNAUTHORIZED/,
  );

  const inspected = await registry.invokeTool('app_workspace_action', { action: 'inspect_folder', folderPath: projDir }, ctx);
  assert.equal(inspected.ok, true);
  assert.equal(inspected.markers.hasGit, true);
  assert.equal(inspected.markers.hasDf, true);

  const opened = await registry.invokeTool('app_workspace_action', { action: 'open_folder', folderPath: projDir, _appToken: ctx.sessionToken }, ctx);
  assert.equal(opened.ok, true);
  assert.equal(store.getConfig().activeWorkspacePath, projDir);
  assert.equal(store.getConfig().recentWorkspaces.length, 1);

  const dry = await registry.invokeTool('app_workspace_action', { action: 'create_project', parentDir: tmpDir, name: 'new-site', preset: 'site', dryRun: true }, ctx);
  assert.equal(dry.ok, true);
  assert.equal(dry.dryRun, true);
  assert.deepEqual(dry.profiles, ['ts-web']);

  await assert.rejects(
    () => registry.invokeTool('app_workspace_action', { action: 'create_project', parentDir: tmpDir, name: 'new-empty', preset: 'empty', dryRun: false, _appToken: ctx.sessionToken }, ctx),
    /CONFIRMATION_REQUIRED/,
  );

  const created = await registry.invokeTool('app_workspace_action', { action: 'create_project', parentDir: tmpDir, name: 'new-empty', preset: 'empty', dryRun: false, _appToken: ctx.sessionToken, confirmAction: true }, ctx);
  assert.equal(created.ok, true);
  assert.equal(store.getConfig().activeWorkspacePath, path.join(tmpDir, 'new-empty'));
});

test('T-532: ai-dialog persists dialog.v1 threads, computes body_sha256, records decisions, and enforces auth', async (t) => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'df-ai-dlg-'));
  t.after(() => fs.rm(tmpDir, { recursive: true, force: true }));

  const mod = createAiDialogModule();
  const registry = createModuleRegistry([mod]);
  const store = createMockStore();
  const ctx = { roots: { dataDir: tmpDir, pluginRoot: tmpDir, v2Root: tmpDir, kbRoot: tmpDir, kbVaultStatus: 'connected' }, store, sessionToken: 'test-session-dlg' };

  await assert.rejects(
    () => registry.invokeTool('app_ai_dialog_action', { action: 'send_message', text: 'Hi' }, ctx),
    /WRITE_ACTION_UNAUTHORIZED/,
  );

  const sent = await registry.invokeTool('app_ai_dialog_action', {
    action: 'send_message',
    text: 'План <script>alert(1)</script>',
    intent: 'spec_intake',
    dispatchMode: 'council_blind',
    projectName: 'DemoProj',
    _appToken: ctx.sessionToken,
  }, ctx);
  assert.equal(sent.ok, true);
  assert.equal(sent.reply.schema_id, 'dialog.v1');
  assert.match(sent.reply.body_sha256, /^[0-9a-f]{64}$/);
  assert.equal(sent.reply.kb_context.shared_status, 'AVAILABLE');

  const decided = await registry.invokeTool('app_ai_dialog_action', {
    action: 'apply_action',
    threadId: sent.thread.thread_id,
    msgId: sent.reply.msg_id,
    decision: 'approved',
    _appToken: ctx.sessionToken,
  }, ctx);
  assert.equal(decided.message.operator_decision.decision, 'approved');

  const listed = await registry.invokeTool('app_ai_dialog_action', { action: 'list_threads' }, ctx);
  assert.equal(listed.threads.length, 1);

  await assert.rejects(
    () => registry.invokeTool('app_ai_dialog_action', { action: 'delete_thread', threadId: sent.thread.thread_id, _appToken: ctx.sessionToken }, ctx),
    /CONFIRMATION_REQUIRED/,
  );
  const del = await registry.invokeTool('app_ai_dialog_action', { action: 'delete_thread', threadId: sent.thread.thread_id, _appToken: ctx.sessionToken, confirmAction: true }, ctx);
  assert.equal(del.threads.length, 0);
});

test('T-532: fleet limit alerts, SVG charts, modals, and all 6 minimal mode tabs render cleanly without XSS or dangling ARIA', async () => {
  const dashboard = {
    summaries: {
      'workspace-picker': { activeProject: { name: 'MyApp', path: 'I:\\MyApp' }, activeWorkspacePath: 'I:\\MyApp', discoveredProjects: [], recentWorkspaces: [], presets: [] },
      'knowledge-base': { sharedKb: { vaultStatus: 'connected' } },
      'mission-control': { activeJobs: [{ id: 'j1', label: 'Build' }] },
      'pr-release-gate': { totalOpen: 1, totalReady: 1, pullRequests: [{ number: 10, title: 'PR test', headSha: 'abcdef123456' }] },
      'backup-handover': { lastDrillStatus: 'pass' },
      'ai-dialog': { threads: [{ thread_id: 't1', title: 'Test', messages: [{ thread_id: 't1', msg_id: 'm1', role: 'user', author: 'Ты', summary_for_operator: '<b>hi</b>' }] }] },
      'usage-economics': {
        limitAlertThresholds: { warnPct: 20, critPct: 10 },
        activeWorkerProviders: [{ providerId: 'qoder', task: 'Build' }],
        totals: { today: { totalTokens: 15000000 } },
        hourlySeries: [{ label: '12', totalTokens: 2000000 }],
        multiAccountPool: {
          poolSummary: { avgRemainingPercent: 45 },
          totals: { today: 15000000 },
          byProvider: {
            qoder: { providerId: 'qoder', displayName: 'Qoder AI', avgRemainingPercent: 8.5, tokens: { today: 5000000 } },
            kimi: { providerId: 'kimi', displayName: 'Kimi CLI', avgRemainingPercent: 18, tokens: { today: 10000000 } },
          },
          accounts: [
            { id: 'qd-1', providerId: 'qoder', label: '#1', enabled: true, limitPct: 8.5 },
            { id: 'qd-2', providerId: 'qoder', label: '#2', enabled: false, limitPct: 92 },
          ],
        },
      },
    },
  };

  const alerts = computeLiveLimitAlerts(dashboard, {});
  assert.equal(alerts.length, 2);
  assert.equal(alerts[0].providerId, 'qoder');
  assert.equal(alerts[0].level, 'crit');
  assert.equal(alerts[0].hasBackupAccount, true);
  assert.equal(alerts[1].level, 'warn');

  const ribbon = renderGlobalLimitAlertRibbon(dashboard, {});
  assert.match(ribbon, /Qoder AI/);
  assert.match(ribbon, /Kimi CLI/);
  assert.equal(assertNoRawScriptOrHandler(ribbon).ok, true);

  const donut = renderTokenShareDonutSvg(dashboard.summaries['usage-economics'], 'today');
  assert.match(donut, /<svg /);
  const qChart = renderQuotaThresholdChartSvg(dashboard.summaries['usage-economics'], { warnPct: 20, critPct: 10 });
  assert.match(qChart, /10% крит/);
  assert.match(qChart, /20% мин/);

  const hdr = renderModeHeaderControls(dashboard, { viewMode: 'minimal' });
  assert.match(hdr, /Минимальный/);
  assert.match(hdr, /Расширенный/);
  assert.match(hdr, /Лимиты: 2/);

  const wsModal = renderWorkspacePickerModal(dashboard, { workspaceModalOpen: true, wsModalTab: 'open' });
  assert.equal(assertAriaValid(wsModal).ok, true);
  assert.equal(assertNoRawScriptOrHandler(wsModal).ok, true);

  const qModal = renderQuotaActionModal(dashboard, { quotaModalProviderId: 'qoder' });
  assert.equal(assertAriaValid(qModal).ok, true);
  assert.equal(assertNoRawScriptOrHandler(qModal).ok, true);

  const dlg = renderAiDialogPanel(dashboard, {}, { compact: false });
  assert.match(dlg, /&lt;b&gt;hi&lt;\/b&gt;/);
  assert.equal(assertNoRawScriptOrHandler(dlg).ok, true);

  for (const tab of MINIMAL_TABS) {
    const html = renderMinimalWorkspace(dashboard, { viewMode: 'minimal', minimalTab: tab.id, dashboard });
    assert.ok(html.length > 200, `Minimal tab ${tab.id} rendered too short`);
    assert.equal(assertNoRawScriptOrHandler(html).ok, true, `XSS check failed on minimal tab ${tab.id}`);
    assert.equal(assertAriaValid(html).ok, true, `ARIA check failed on minimal tab ${tab.id}`);
  }

  const appJs = await fs.readFile(path.join(CC_ROOT, 'src', 'ui', 'app.mjs'), 'utf8');
  const lineCount = appJs.replace(/\r?\n$/, '').split(/\r?\n/).length;
  assert.ok(lineCount <= 1500, `app.mjs exceeds 1500 LOC (${lineCount})`);
});

test('WorkBuddy AI catalog and pricing include free hy4.1-flash', async () => {
  const providersCatalog = JSON.parse(await fs.readFile(path.join(CC_ROOT, 'providers-catalog.json'), 'utf8'));
  const wb = providersCatalog.providers.find((p) => p.id === 'workbuddy-ai');
  assert.ok(wb, 'workbuddy-ai provider must exist');
  assert.ok(wb.freeOffer?.freeModelsHint?.includes('hy4.1-flash'));
  const hy41 = wb.models.find((m) => m.id === 'hy4.1-flash');
  assert.ok(hy41, 'hy4.1-flash model must exist in workbuddy-ai catalog');
  assert.match(hy41.label, /Free now • 0\.00x/);

  const pricingCatalog = JSON.parse(await fs.readFile(path.join(CC_ROOT, 'pricing-catalog.json'), 'utf8'));
  const price = pricingCatalog.rates['workbuddy-ai:hy4.1-flash'];
  assert.ok(price, 'workbuddy-ai:hy4.1-flash pricing must exist');
  assert.equal(price.inputPer1M, 0);
  assert.equal(price.cachedInputPer1M, 0);
  assert.equal(price.outputPer1M, 0);
  assert.equal(price.billingModeDefault, 'free_promo');
});

test('T-532 polish: config persistence, confirmModal priority, XSS escape, repo PR flatten, donut tail, dynamic chat models & modal wiring', async () => {
  const { normalizeControlConfig } = await import('../src/core/config-store.mjs');
  const { renderAppModals } = await import('../src/ui/views/app-modals.mjs');

  // 1. normalizeControlConfig preserves activeWorkspacePath, deduped recentWorkspaces, and clamped limitAlertThresholds
  const norm = normalizeControlConfig({
    activeWorkspacePath: '  I:\\Projects\\demo  ',
    recentWorkspaces: [
      { path: 'I:\\Projects\\demo', name: 'Demo', markers: { hasGit: true, hasDf: true } },
      { path: 'i:\\projects\\demo', name: 'Dup' },
      { path: 'I:\\Projects\\site', name: 'Site', warnings: ['CLOUD_SYNC_FOLDER_RISK'] },
    ],
    limitAlertThresholds: { warnPct: 12, critPct: 30 },
  });
  assert.equal(norm.activeWorkspacePath, 'I:\\Projects\\demo');
  assert.equal(norm.recentWorkspaces.length, 2);
  assert.equal(norm.recentWorkspaces[0].markers.hasGit, true);
  assert.equal(norm.limitAlertThresholds.warnPct, 12);
  assert.equal(norm.limitAlertThresholds.critPct, 11);

  // 2. confirmModal renders ON TOP of workspaceModalOpen
  const topConfirm = renderAppModals({
    workspaceModalOpen: true,
    confirmModal: { title: 'ConfirmCreate', message: 'Are you sure?' },
  });
  assert.match(topConfirm, /ConfirmCreate/);
  assert.doesNotMatch(topConfirm, /modal-title-workspace/);

  // 3. Minimal Today escapes XSS in alert displayName; Minimal Review flattens prs.repos[].prs
  const dash = {
    summaries: {
      'usage-economics': {
        limitAlertThresholds: { warnPct: 20, critPct: 10 },
        multiAccountPool: {
          byProvider: {
            p1: { providerId: 'p1', displayName: '<script>x()</script>', avgRemainingPercent: 5, tokens: { today: 100 } },
            p2: { providerId: 'p2', displayName: 'P2', avgRemainingPercent: 80, tokens: { today: 200 } },
            p3: { providerId: 'p3', displayName: 'P3', avgRemainingPercent: 80, tokens: { today: 300 } },
            p4: { providerId: 'p4', displayName: 'P4', avgRemainingPercent: 80, tokens: { today: 400 } },
            p5: { providerId: 'p5', displayName: 'P5', avgRemainingPercent: 80, tokens: { today: 500 } },
            p6: { providerId: 'p6', displayName: 'P6', avgRemainingPercent: 80, tokens: { today: 600 } },
            p7: { providerId: 'p7', displayName: 'P7', avgRemainingPercent: 80, tokens: { today: 700 } },
            p8: { providerId: 'p8', displayName: 'P8', avgRemainingPercent: 80, tokens: { today: 800 } },
          },
          accounts: [
            { id: 'p1-a', providerId: 'p1', label: '#1', enabled: true, limitPct: 5 },
            { id: 'p1-b', providerId: 'p1', label: '#2', enabled: false, limitPct: 95 },
          ],
        },
      },
      'pr-release-gate': {
        totalOpen: 2,
        repos: [
          { repo: 'V2', prs: [{ number: 42, title: 'Nested V2 PR', headSha: 'deadbeef0000' }] },
          { repo: 'KB', prs: [{ number: 42, title: 'Nested KB PR', headSha: 'cafebabe1111' }] },
        ],
      },
      'fleet-models': {
        primary: [{ providerId: 'antigravity', displayName: 'Antigravity', config: { enabled: true, model: 'gemini-4' } }],
        extended: [{ providerId: 'workbuddy-ai', displayName: 'WorkBuddy AI', config: { enabled: true, model: 'hy4.1-flash' } }],
      },
      'ai-dialog': { threads: [{ thread_id: 'thr1', title: 'T1', messages: [] }] },
    },
  };

  const todayHtml = renderMinimalWorkspace(dash, { viewMode: 'minimal', minimalTab: 'today', dashboard: dash });
  assert.doesNotMatch(todayHtml, /<script>x\(\)<\/script>/);
  assert.match(todayHtml, /&lt;script&gt;x\(\)&lt;\/script&gt;/);

  const reviewHtml = renderMinimalWorkspace(dash, { viewMode: 'minimal', minimalTab: 'review', dashboard: dash });
  assert.match(reviewHtml, /V2 #42 Nested V2 PR/);
  assert.match(reviewHtml, /KB #42 Nested KB PR/);
  assert.match(reviewHtml, /data-pr="V2#42"/);
  assert.match(reviewHtml, /data-pr="KB#42"/);
  assert.match(reviewHtml, /refresh-pr-digest/);

  // 4. Alert ribbon renders 1-click quick-switch-account; donut aggregates tail >7 into Остальные
  const ribbon = renderGlobalLimitAlertRibbon(dash, {});
  assert.match(ribbon, /quick-switch-account/);
  const donut = renderTokenShareDonutSvg(dash.summaries['usage-economics'], 'today');
  assert.match(donut, /Остальные \(1\)/);

  // 5. AI Dialog renders dynamic fleet models (no stale Hy4-Flash-Free), starter chips, and delete button
  const dlg = renderAiDialogPanel(dash, {}, { compact: false });
  assert.match(dlg, /workbuddy-ai|WorkBuddy AI/);
  assert.match(dlg, /hy4\.1-flash/);
  assert.doesNotMatch(dlg, /Hy4-Flash-Free/);
  assert.match(dlg, /aidlg-starter/);
  assert.match(dlg, /aidlg-delete-thread/);

  // 6. Static checks for modal Escape/close-modal/hasOpenModal/hasOpenFormModal wiring
  const appJs = await fs.readFile(path.join(CC_ROOT, 'src', 'ui', 'app.mjs'), 'utf8')
    + '\n' + await fs.readFile(path.join(CC_ROOT, 'src', 'ui', 'app-helpers.mjs'), 'utf8');
  const clickJs = await fs.readFile(path.join(CC_ROOT, 'src', 'ui', 'views', 'app-click-handler.mjs'), 'utf8');
  assert.match(clickJs, /closeTransientAppModals\(state\);/);
  assert.match(appJs, /state\.workspaceModalOpen = false;/);
  assert.match(appJs, /state\.quotaModalProviderId = '';/);
  assert.match(clickJs, /if \(state\.confirmModal\) \{ state\.confirmModal = null; return render\(\); \}/);
  assert.match(appJs, /if \(state\.quotaModalProviderId\)/);
  assert.match(appJs, /if \(state\.workspaceModalOpen\)/);
  assert.match(appJs, /state\.workspaceModalOpen \|\| state\.quotaModalProviderId/);
});

test('T-532 DF Design Studio integration: DNA/UISpec 7-pass validation, PREMIUM 10/10 lint on all 5 views, quick modal, and .df-design-dna.json project seed', async (t) => {
  const { validateUiSpec } = await import('../design-system/uispec-validator.mjs');
  const { lintFiles } = await import('../design-system/validate.mjs');
  const { renderDesignStudioQuickModal } = await import('../src/ui/views/design-studio-quick-modal.mjs');

  const dna = JSON.parse(await fs.readFile(path.join(CC_ROOT, 'design-system', 'dual-mode.dna.json'), 'utf8'));
  const spec = JSON.parse(await fs.readFile(path.join(CC_ROOT, 'design-system', 'dual-mode.uispec.json'), 'utf8'));
  const val = validateUiSpec(spec, { dna });
  assert.equal(val.pass, true, `validateUiSpec failed: ${JSON.stringify(val.issues)}`);
  assert.equal(val.passesChecked, 7);
  assert.equal(val.blockerCount, 0);
  assert.equal(val.issues.length, 0);

  const viewFiles = [
    path.join(CC_ROOT, 'src', 'ui', 'views', 'minimal-mode-view.mjs'),
    path.join(CC_ROOT, 'src', 'ui', 'views', 'fleet-limit-alerts.mjs'),
    path.join(CC_ROOT, 'src', 'ui', 'views', 'workspace-picker-modal.mjs'),
    path.join(CC_ROOT, 'src', 'ui', 'views', 'ai-dialog-view.mjs'),
    path.join(CC_ROOT, 'src', 'ui', 'views', 'design-studio-quick-modal.mjs'),
  ];
  const lint = lintFiles(viewFiles);
  assert.equal(lint.pass, true, `lintFiles failed: ${JSON.stringify(lint.findings)}`);
  assert.equal(lint.verdict, 'PREMIUM');
  assert.equal(lint.score, 10);
  assert.equal(lint.blockerCount, 0);
  assert.equal(lint.findings.length, 0);

  const dsDash = {
    summaries: {
      'design-system': {
        preferences: { enabled: true, theme: 'dark', density: 'comfortable', accentId: 'blue', previewRtl: false },
        stats: { contrastPairs: 114, multiAccentSchemes: 18 },
      },
    },
  };
  const quickHtml = renderDesignStudioQuickModal(dsDash, { dsQuickModalOpen: true });
  assert.equal(assertAriaValid(quickHtml).ok, true);
  assert.equal(assertNoRawScriptOrHandler(quickHtml).ok, true);
  for (const token of ['high-contrast', 'compact', 'teal', 'open-design-studio-tab', 'df-stroke-24']) {
    assert.ok(quickHtml.includes(token), `quick modal missing token: ${token}`);
  }

  const hdr = renderModeHeaderControls(dsDash, { viewMode: 'minimal' });
  assert.match(hdr, /data-action="open-ds-quick"/);
  assert.match(hdr, /<svg [^>]*class="df-icon"/);

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'df-ws-dna-'));
  t.after(() => fs.rm(tmpDir, { recursive: true, force: true }));
  const mod = createWorkspacePickerModule();
  const registry = createModuleRegistry([mod]);
  const store = createMockStore();
  const ctx = { roots: { devFolderRoot: tmpDir, v2Root: tmpDir, pluginRoot: tmpDir, dataDir: tmpDir }, store, sessionToken: 'tok-dna-seed-123' };

  const dry = await registry.invokeTool('app_workspace_action', {
    action: 'create_project', parentDir: tmpDir, name: 'finops-app', preset: 'empty', designArchetype: 'telemetry-finops', dryRun: true,
  }, ctx);
  assert.equal(dry.designArchetype, 'telemetry-finops');

  const created = await registry.invokeTool('app_workspace_action', {
    action: 'create_project', parentDir: tmpDir, name: 'finops-app', preset: 'empty', designArchetype: 'telemetry-finops', dryRun: false, _appToken: ctx.sessionToken, confirmAction: true,
  }, ctx);
  assert.equal(created.ok, true);
  const seedRaw = await fs.readFile(path.join(tmpDir, 'finops-app', '.df-design-dna.json'), 'utf8');
  const seed = JSON.parse(seedRaw);
  assert.equal(seed.schema_id, 'design.dna.v1');
  assert.equal(seed.archetype, 'telemetry-finops');
  assert.equal(seed.project_id, 'finops-app');
});

test('T-532 fleet enhancements: refresh button, manual model select, dual hourly/weekly bottleneck, subscription alerts, and account name XSS safety', async () => {
  const { computeSubscriptionAlerts } = await import('../src/ui/views/fleet-limit-alerts.mjs');
  const now = Date.now();
  const dayIso = (d) => new Date(now + d * 86_400_000).toISOString().slice(0, 10);
  const xssName = '<script>alert(1)</script> work@example.com';

  const dash = {
    summaries: {
      'fleet-models': {
        primary: [
          {
            providerId: 'codex',
            displayName: 'OpenAI Codex',
            config: { enabled: true, model: 'gpt-6.2-sol' },
            models: [
              { id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol' },
              { id: 'gpt-6.3-astra', label: 'GPT-6.3 Astra' },
            ],
          },
        ],
        extended: [
          {
            providerId: 'zcode',
            displayName: 'ZCode / GLM',
            config: { enabled: true, model: 'GLM-5.3-Flash' },
            models: [{ id: 'GLM-5.3-Flash', label: 'GLM-5.3-Flash', isFree: false }],
          },
        ],
      },
      'usage-economics': {
        limitAlertThresholds: { warnPct: 20, critPct: 10, subWarnDays: 7, subCritDays: 3 },
        multiAccountPool: {
          byProvider: {
            codex: {
              providerId: 'codex',
              displayName: 'OpenAI Codex',
              accountName: xssName,
              avgRemainingPercent: 8,
              hourlyRemainingPercent: 85,
              weeklyRemainingPercent: 8,
              hourlyResetIso: new Date(now + 3 * 3600_000).toISOString(),
              weeklyResetIso: new Date(now + 4 * 86_400_000).toISOString(),
              bottleneckWindow: 'weekly',
              subscriptionExpiresAt: dayIso(2),
              daysUntilExpiry: 2,
              subscriptionStatus: 'crit',
              tokens: { today: 15000 },
              enabledAccountCount: 1,
            },
            zcode: {
              providerId: 'zcode',
              displayName: 'ZCode / GLM',
              accountName: 'glm.dev@example.com',
              avgRemainingPercent: 90,
              hourlyRemainingPercent: 90,
              weeklyRemainingPercent: 88,
              subscriptionExpiresAt: dayIso(-1),
              daysUntilExpiry: -1,
              subscriptionStatus: 'expired',
              tokens: { today: 3000 },
              enabledAccountCount: 1,
            },
          },
          accounts: [
            {
              id: 'codex-primary',
              providerId: 'codex',
              providerName: 'OpenAI Codex',
              accountName: xssName,
              label: 'Codex live',
              enabled: true,
              primary: true,
              hourlyLimitPct: 85,
              weeklyLimitPct: 8,
              limitPct: 8,
              subscriptionExpiresAt: dayIso(2),
              daysUntilExpiry: 2,
              subscriptionStatus: 'crit',
            },
            {
              id: 'zcode-primary',
              providerId: 'zcode',
              providerName: 'ZCode / GLM',
              accountName: 'glm.dev@example.com',
              label: 'ZCode live',
              enabled: true,
              primary: true,
              hourlyLimitPct: 90,
              weeklyLimitPct: 88,
              limitPct: 88,
              subscriptionExpiresAt: dayIso(-1),
              daysUntilExpiry: -1,
              subscriptionStatus: 'expired',
            },
          ],
          totals: { today: 18000 },
          poolSummary: { avgRemainingPercent: 48, expiringSubscriptionsCount: 2 },
        },
      },
      'ai-dialog': { threads: [] },
    },
  };

  // 1. Dual-window alert picks weekly bottleneck even when hourly is 85%
  const qAlerts = computeLiveLimitAlerts(dash, {});
  assert.equal(qAlerts.length, 1);
  assert.equal(qAlerts[0].providerId, 'codex');
  assert.equal(qAlerts[0].remainingPct, 8);
  assert.equal(qAlerts[0].bottleneckWindow, 'weekly');
  assert.equal(qAlerts[0].weeklyBottleneck, true);
  assert.equal(qAlerts[0].level, 'crit');

  // 2. Subscription alerts flag expired and crit accounts sorted ascending
  const subAlerts = computeSubscriptionAlerts(dash, {});
  assert.equal(subAlerts.length, 2);
  assert.equal(subAlerts[0].providerId, 'zcode');
  assert.equal(subAlerts[0].expired, true);
  assert.equal(subAlerts[1].providerId, 'codex');
  assert.equal(subAlerts[1].level, 'crit');

  // 3. Global alert ribbon shows dual window, subscription expiry, escaped account name
  const ribbon = renderGlobalLimitAlertRibbon(dash, {});
  assert.ok(ribbon.includes('7д: 8%'));
  assert.ok(ribbon.includes('5ч: 85%'));
  assert.ok(ribbon.includes('истекла'));
  assert.ok(ribbon.includes('подписка'));
  assert.equal(ribbon.includes('<script>alert(1)</script>'), false);
  assert.ok(ribbon.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.equal(assertAriaValid(ribbon).ok, true);
  assert.equal(assertNoRawScriptOrHandler(ribbon).ok, true);

  // 4. Header + Minimal Fleet tab expose refresh button, account name, manual model select, dual bars, and weekly bottleneck banner
  const hdr = renderModeHeaderControls(dash, { viewMode: 'minimal' });
  assert.ok(hdr.includes('data-action="probe-fleet"'));
  assert.ok(hdr.includes('Лимиты / Подп.: 3'));
  assert.equal(assertAriaValid(hdr).ok, true);

  const minHtml = renderMinimalWorkspace(dash, { viewMode: 'minimal', minimalTab: 'fleet' });
  assert.ok(minHtml.includes('data-action="probe-fleet"'));
  assert.ok(minHtml.includes('data-change-action="quick-select-model"'));
  assert.ok(minHtml.includes('gpt-6.3-astra'));
  assert.ok(minHtml.includes('Недельный на минимуме!'));
  assert.ok(minHtml.includes('glm.dev@example.com'));
  assert.equal(minHtml.includes('<script>alert(1)</script>'), false);
  assert.equal(assertAriaValid(minHtml).ok, true);
  assert.equal(assertNoRawScriptOrHandler(minHtml).ok, true);

  // 5. Quota modal includes manual model picker, custom model input, profile/expiry editor, dual bars, and refresh button
  const modalHtml = renderQuotaActionModal(dash, { quotaModalProviderId: 'codex' });
  for (const id of ['qm-model-select', 'qm-custom-model', 'qm-account-name', 'qm-sub-expires', 'qm-hourly-pct', 'qm-weekly-pct', 'la-sub-warn-days', 'la-sub-crit-days']) {
    assert.ok(modalHtml.includes(`id="${id}"`), `quota modal missing #${id}`);
  }
  assert.ok(modalHtml.includes('data-action="apply-provider-model"'));
  assert.ok(modalHtml.includes('data-action="save-provider-meta"'));
  assert.ok(modalHtml.includes('data-action="probe-fleet"'));
  assert.equal(modalHtml.includes('<script>alert(1)</script>'), false);
  assert.equal(assertAriaValid(modalHtml).ok, true);
  assert.equal(assertNoRawScriptOrHandler(modalHtml).ok, true);

  // 6. AI Dialog exposes separate provider (with accountName) and model selectors + refresh button
  const dlgHtml = renderAiDialogPanel(dash, { aiDialog: { providerId: 'codex', modelId: 'gpt-6.3-astra' } });
  assert.ok(dlgHtml.includes('id="aidlg-provider"'));
  assert.ok(dlgHtml.includes('id="aidlg-model"'));
  assert.ok(dlgHtml.includes('value="gpt-6.3-astra" selected'));
  assert.ok(dlgHtml.includes('glm.dev@example.com'));
  assert.ok(dlgHtml.includes('data-action="probe-fleet"'));
  assert.equal(dlgHtml.includes('<script>alert(1)</script>'), false);
  assert.equal(assertAriaValid(dlgHtml).ok, true);
  assert.equal(assertNoRawScriptOrHandler(dlgHtml).ok, true);
});

test('T-532 Antigravity model discovery: normalizes placeholder IDs, prefers newest cache, and keeps full baseline fallback', async (t) => {
  const { discoverAntigravityCatalog } = await import('../src/core/adapters/primary-providers.mjs');
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'df-ag-cache-'));
  t.after(() => fs.rm(tmpDir, { recursive: true, force: true }));

  const oldPath = path.join(tmpDir, 'old-runtime-antigravity-models.json');
  const newPath = path.join(tmpDir, 'new-runtime-antigravity-models.json');
  await fs.writeFile(oldPath, JSON.stringify({
    capturedAtUtc: '2026-12-20T00:00:00Z',
    accountName: 'OldUser',
    models: [{ id: 'MODEL_PLACEHOLDER_M1', label: 'Old Model (Low)', quotaInfo: { remainingFraction: 0.5, resetTime: '2026-12-25T00:00:00Z' } }],
  }), 'utf8');
  await fs.writeFile(newPath, JSON.stringify({
    capturedAtUtc: '2026-12-24T14:00:00Z',
    accountName: 'Rosita',
    planStatus: { planName: 'Pro' },
    models: [
      { id: 'MODEL_PLACEHOLDER_M532', label: 'Gemini Neon (High)', quotaInfo: { remainingFraction: 0.138, resetTime: '2026-12-24T18:00:00Z' } },
      { id: 'MODEL_PLACEHOLDER_M401', label: 'Claude Opus 5.5 (Medium)', quotaInfo: { remainingFraction: 1, resetTime: '2026-12-24T20:00:00Z' } },
    ],
  }), 'utf8');

  // Picks newest cache (dataDir over older pluginRoot) and normalizes MODEL_PLACEHOLDER_* -> human label
  const cached = await discoverAntigravityCatalog({
    lsAddress: '',
    csrfToken: '',
    store: { antigravityModelsCachePath: oldPath, antigravityModelsDataCachePath: newPath },
  });
  assert.equal(cached.source, 'antigravity_cached_catalog');
  assert.equal(cached.accountName, 'Rosita');
  assert.ok(cached.models.some((m) => m.id === 'Gemini Neon (High)' && m.internalId === 'MODEL_PLACEHOLDER_M532' && m.quotaInfo?.remainingPercent === 13.8));
  assert.ok(cached.models.some((m) => m.id === 'Claude Opus 5.5 (Medium)' && m.quotaInfo?.remainingPercent === 100));
  assert.equal(cached.models.some((m) => m.id === 'Old Model (Low)'), false);
  assert.ok(cached.models.some((m) => m.id === 'pro'));
  assert.ok(cached.models.some((m) => m.id === 'flash'));
  assert.ok(cached.models.some((m) => m.id === 'flash_lite'));

  // Without live LS or cache, still exposes full Antigravity IDE baseline models alongside subagent tiers
  const fallback = await discoverAntigravityCatalog({ lsAddress: '', csrfToken: '', store: null });
  assert.equal(fallback.source, 'fallback_aliases');
  for (const label of ['Gemini Neon (High)', 'Gemini Carbon (Medium)', 'Gemini Helium (Medium)', 'Gemini Hydrogen (Medium)', 'Orchestrator (Neon)', 'Claude Opus 5.5 (Medium)', 'Claude Sonnet 5.5 (Medium)', 'pro', 'flash', 'flash_lite']) {
    assert.ok(fallback.models.some((m) => m.id === label), `fallback missing model: ${label}`);
  }
});

test('T-532 fleet-wide model discovery: Qoder CLI merge, Codex baseline catalog labeling, ZCode future models, and cache clearing', async (t) => {
  const { clearAllAdapterCaches, discoverCodexCatalog, discoverQoderCatalog, discoverZCodeCatalog } = await import('../src/core/adapters.mjs');
  assert.equal(typeof clearAllAdapterCaches, 'function');
  assert.doesNotThrow(() => clearAllAdapterCaches());

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'df-fleet-disc-'));
  t.after(() => fs.rm(tmpDir, { recursive: true, force: true }));

  // 1. Qoder merges live CLI models with catalog metadata without case-insensitive duplicates
  const qoder = await discoverQoderCatalog(
    {
      id: 'qoder',
      models: [
        { id: 'MiniMax-M4', label: 'MiniMax-M4 (Free • 0.0x)', isFree: true },
        { id: 'auto', label: 'Auto (Smart Routing • credits)', isFree: false },
      ],
    },
    {
      qoderHomeOverride: path.join(tmpDir, 'qoder-home'),
      qoderProgramsOverride: path.join(tmpDir, 'qoder-prog'),
      qoderModelsOverride: ['Auto', 'Ultimate', 'Fast', 'Sonus', 'Cantus', 'Kimi-K3.2-Flash', 'MiniMax-M4'],
    },
  );
  assert.equal(qoder.models.filter((m) => m.id.toLowerCase() === 'auto').length, 1);
  assert.equal(qoder.models.find((m) => m.id.toLowerCase() === 'minimax-m4')?.label, 'MiniMax-M4 (Free • 0.0x)');
  for (const name of ['Ultimate', 'Fast', 'Sonus', 'Cantus', 'Kimi-K3.2-Flash']) {
    assert.ok(qoder.models.some((m) => m.id === name), `Qoder missing live CLI model: ${name}`);
  }

  // 2. Codex keeps live models_cache.json entries first and appends full baseline catalog tagged transparently
  const codexHome = path.join(tmpDir, 'codex-home');
  await fs.mkdir(codexHome, { recursive: true });
  await fs.writeFile(path.join(codexHome, 'models_cache.json'), JSON.stringify({
    models: [{ slug: 'gpt-6-luna', display_name: 'GPT-6-Luna', visibility: 'list', context_window: 272000 }],
  }), 'utf8');
  const codex = await discoverCodexCatalog({ codexHomeOverride: codexHome, codexJsOverride: path.join(tmpDir, 'missing-codex.js') });
  assert.equal(codex.models.find((m) => m.id === 'gpt-6-luna')?.label, 'GPT-6-Luna');
  assert.equal(codex.models.find((m) => m.id === 'gpt-6-luna')?.catalogFallback, undefined);
  assert.match(codex.models.find((m) => m.id === 'gpt-6.3-astra')?.label || '', /каталог \/ Pro-API/);
  assert.match(codex.models.find((m) => m.id === 'gpt-6.2-sol')?.label || '', /каталог \/ Pro-API/);
  assert.ok(codex.models.some((m) => m.id === 'o3'));

  // 3. ZCode preserves unknown future model IDs from cli provider_config.json
  const zCliData = path.join(tmpDir, 'zcode-cli-data');
  await fs.mkdir(path.join(zCliData, '.zcode', 'v2'), { recursive: true });
  await fs.writeFile(path.join(zCliData, '.zcode', 'v2', 'provider_config.json'), JSON.stringify({
    schemaVersion: 1,
    config: {
      defaultModelSelection: { modelId: 'GLM-6.0-Preview' },
      modelConfigRules: { providerModelRules: [{ modelId: 'GLM-5.9-Experimental' }] },
    },
  }), 'utf8');
  const zcode = await discoverZCodeCatalog(
    { id: 'zcode' },
    {
      zcodeHomeOverride: path.join(tmpDir, 'zcode-home'),
      zcodeProgramsOverride: path.join(tmpDir, 'zcode-prog'),
      zcodeCliDataOverride: zCliData,
    },
  );
  assert.ok(zcode.models.some((m) => m.id === 'GLM-6.0-Preview'), 'ZCode dropped defaultModelSelection model');
  assert.ok(zcode.models.some((m) => m.id === 'GLM-5.9-Experimental'), 'ZCode dropped providerModelRules model');
});

test('T-532 Create Project tab & per-project GitHub repo binding: normalize, create_project metadata/brief/origin, bind_github_repo auth, UI contract & PREMIUM lint', async (t) => {
  const { normalizeGithubRepo, detectGitOriginRepo } = await import('../src/modules/workspace-picker.mjs');
  const { renderCreateProjectView } = await import('../src/ui/views/create-project-view.mjs');
  const { lintFiles } = await import('../design-system/validate.mjs');

  // 1. normalizeGithubRepo validation
  assert.deepEqual(normalizeGithubRepo(''), { ok: true, empty: true, slug: '', url: '', webUrl: '' });
  assert.equal(normalizeGithubRepo('g0ldenc0de2027/my-app').slug, 'g0ldenc0de2027/my-app');
  assert.equal(normalizeGithubRepo('https://github.com/g0ldenc0de2027/my-app').url, 'https://github.com/g0ldenc0de2027/my-app.git');
  assert.equal(normalizeGithubRepo('https://github.com/g0ldenc0de2027/my-app.git/').slug, 'g0ldenc0de2027/my-app');
  assert.equal(normalizeGithubRepo('git@github.com:g0ldenc0de2027/my-app.git').webUrl, 'https://github.com/g0ldenc0de2027/my-app');
  for (const bad of ['not-a-repo', 'https://evil.com/a/b', 'a/b;rm -rf /', '../evil/repo', 'a/<script>']) {
    assert.equal(normalizeGithubRepo(bad).ok, false, `should reject: ${bad}`);
  }

  // 2. create_project writes DNA, project meta, BRIEF.md, initializes git origin, persists projectRepos
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'df-cp-gh-'));
  t.after(() => fs.rm(tmpDir, { recursive: true, force: true }));
  const mod = createWorkspacePickerModule();
  const registry = createModuleRegistry([mod]);
  const store = createMockStore();
  const ctx = { roots: { devFolderRoot: tmpDir, v2Root: tmpDir, pluginRoot: tmpDir, dataDir: tmpDir }, store, sessionToken: 'tok-cp-gh-123' };

  const dry = await registry.invokeTool('app_workspace_action', {
    action: 'create_project', parentDir: tmpDir, name: 'gh-demo', preset: 'empty',
    designArchetype: 'ai-agent-workbench', githubRepo: 'g0ldenc0de2027/gh-demo',
    leadProviderId: 'codex', leadModelId: 'gpt-6.2-sol', brief: 'Тестовый бриф', dryRun: true,
  }, ctx);
  assert.equal(dry.ok, true);
  assert.equal(dry.githubRepo.slug, 'g0ldenc0de2027/gh-demo');
  assert.equal(dry.hasBrief, true);

  const decoyDir = path.join(tmpDir, 'decoy-parent');
  await fs.mkdir(path.join(decoyDir, '.git'), { recursive: true });
  await fs.writeFile(path.join(decoyDir, '.git', 'config'), '[core]\n\trepositoryformatversion = 0\n[remote "origin"]\n\turl = https://github.com/decoy/untouched.git\n', 'utf8');
  const prevGitDir = process.env.GIT_DIR;
  let created;
  try {
    process.env.GIT_DIR = path.join(decoyDir, '.git');
    created = await registry.invokeTool('app_workspace_action', {
      action: 'create_project', parentDir: tmpDir, name: 'gh-demo', preset: 'empty',
      designArchetype: 'ai-agent-workbench', githubRepo: 'g0ldenc0de2027/gh-demo',
      initGitRemote: true, leadProviderId: 'codex', leadModelId: 'gpt-6.2-sol',
      brief: 'Создать MVP с API и тестами.', dryRun: false, _appToken: ctx.sessionToken, confirmAction: true,
    }, ctx);
  } finally {
    if (prevGitDir === undefined) delete process.env.GIT_DIR;
    else process.env.GIT_DIR = prevGitDir;
  }
  assert.equal(created.ok, true);
  assert.equal(detectGitOriginRepo(decoyDir)?.slug, 'decoy/untouched');
  const projPath = path.join(tmpDir, 'gh-demo');
  const meta = JSON.parse(await fs.readFile(path.join(projPath, '.df-project-meta.json'), 'utf8'));
  assert.equal(meta.schema_id, 'project.meta.v1');
  assert.equal(meta.githubRepo.slug, 'g0ldenc0de2027/gh-demo');
  assert.equal(meta.leadModelId, 'gpt-6.2-sol');
  const brief = await fs.readFile(path.join(projPath, 'spec', 'BRIEF.md'), 'utf8');
  assert.match(brief, /Создать MVP/);
  assert.equal(detectGitOriginRepo(projPath)?.slug, 'g0ldenc0de2027/gh-demo');
  assert.equal(store.getConfig().projectRepos[projPath.toLowerCase()].slug, 'g0ldenc0de2027/gh-demo');

  // 3. bind_github_repo enforces auth, rejects invalid URL, updates binding & git origin
  await assert.rejects(
    () => registry.invokeTool('app_workspace_action', { action: 'bind_github_repo', folderPath: projPath, githubRepo: 'owner/new-repo' }, { roots: ctx.roots, store }),
    /WRITE_ACTION_UNAUTHORIZED/,
  );
  await assert.rejects(
    () => registry.invokeTool('app_workspace_action', { action: 'bind_github_repo', folderPath: projPath, githubRepo: 'https://evil.example/a/b', _appToken: ctx.sessionToken }, ctx),
    /INVALID_GITHUB_REPO/,
  );
  const bound = await registry.invokeTool('app_workspace_action', {
    action: 'bind_github_repo', folderPath: projPath, githubRepo: 'https://github.com/g0ldenc0de2027/renamed-repo',
    initGitRemote: false, _appToken: ctx.sessionToken,
  }, ctx);
  assert.equal(bound.ok, true);
  assert.equal(bound.githubRepo.slug, 'g0ldenc0de2027/renamed-repo');
  assert.equal(detectGitOriginRepo(projPath)?.slug, 'g0ldenc0de2027/renamed-repo');

  // 4. Create Project view DOM contract, XSS safety, and PREMIUM 10/10 lint
  assert.ok(MINIMAL_TABS.some((tab) => tab.id === 'create-project'));
  const xss = '<script>alert(1)</script>';
  const html = renderCreateProjectView({
    summaries: {
      'workspace-picker': {
        defaultParentDir: tmpDir,
        discoveredProjects: [{ name: xss, path: projPath, githubRepo: { slug: 'g0ldenc0de2027/renamed-repo' } }],
      },
      'fleet-models': { primary: [{ providerId: 'codex', displayName: 'Codex', config: { enabled: true, model: 'gpt-6.2-sol' }, models: [{ id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol' }] }] },
      'knowledge-base': { sharedKb: { vaultStatus: 'connected' } },
    },
  }, { cp: { name: 'my-app', githubRepo: 'g0ldenc0de2027/my-app', brief: xss } });
  for (const id of ['cp-parent-input', 'cp-name-input', 'cp-github-repo', 'cp-init-git', 'cp-design-archetype', 'cp-lead-provider', 'cp-lead-model', 'cp-brief']) {
    assert.ok(html.includes(`id="${id}"`), `create-project-view missing #${id}`);
  }
  assert.ok(html.includes('origin → https://github.com/g0ldenc0de2027/my-app.git'));
  assert.ok(html.includes('g0ldenc0de2027/renamed-repo'));
  assert.equal(html.includes(xss), false);
  assert.equal(assertAriaValid(html).ok, true);
  assert.equal(assertNoRawScriptOrHandler(html).ok, true);

  const lint = lintFiles([path.join(CC_ROOT, 'src', 'ui', 'views', 'create-project-view.mjs')]);
  assert.equal(lint.pass, true, `create-project-view lint failed: ${JSON.stringify(lint.findings)}`);
  assert.equal(lint.verdict, 'PREMIUM');
  assert.equal(lint.score, 10);
  assert.equal(lint.blockerCount, 0);
});

test('T-532 Create Project is 1-click accessible in both Minimal and Advanced modes', async () => {
  const { buildCommandPaletteItems } = await import('../src/ui/command-palette.mjs');
  const dash = {
    groups: [{ id: 'projects', title: 'Проекты и Сроки', shortTitle: 'Проекты' }],
    modules: [{ id: 'mission-control', group: 'projects', title: 'Командный центр' }],
    summaries: { 'workspace-picker': { activeProject: { name: 'Demo' } } },
  };
  for (const mode of ['minimal', 'advanced']) {
    const hdr = renderModeHeaderControls(dash, { viewMode: mode });
    assert.ok(hdr.includes('data-action="open-create-project"'), `${mode} header missing open-create-project`);
    assert.ok(hdr.includes('Создать проект'), `${mode} header missing Создать проект label`);
    assert.equal(assertAriaValid(hdr).ok, true);
    assert.equal(assertNoRawScriptOrHandler(hdr).ok, true);
  }
  const cmdItems = buildCommandPaletteItems(dash, '');
  assert.ok(cmdItems.some((it) => it.id === 'act:create-project' && it.kind === 'open-create-project'));

  const appSrc = await fs.readFile(path.join(CC_ROOT, 'src', 'ui', 'app.mjs'), 'utf8');
  const clickSrc = await fs.readFile(path.join(CC_ROOT, 'src', 'ui', 'views', 'app-click-handler.mjs'), 'utf8');
  const dualClickSrc = await fs.readFile(path.join(CC_ROOT, 'src', 'ui', 'views', 'dual-mode-click-actions.mjs'), 'utf8');
  const telSrc = await fs.readFile(path.join(CC_ROOT, 'src', 'core', 'telemetry-collector.mjs'), 'utf8');
  assert.match(appSrc, /renderCreateProjectView/);
  assert.match(appSrc, /createProjectMode/);
  assert.match(appSrc, /data-action="open-create-project"/);
  assert.match(dualClickSrc, /action === 'open-create-project'/);
  assert.match(clickSrc, /handleDualModeClickAction/);
  assert.ok(appSrc.split(/\r?\n/).length <= 1500, `app.mjs exceeds 1500 LOC: ${appSrc.split(/\r?\n/).length}`);
  assert.ok(clickSrc.split(/\r?\n/).length <= 1500, `app-click-handler.mjs exceeds 1500 LOC: ${clickSrc.split(/\r?\n/).length}`);
  assert.ok(telSrc.split(/\r?\n/).length <= 1500, `telemetry-collector.mjs exceeds 1500 LOC: ${telSrc.split(/\r?\n/).length}`);
});

test('T-544: Ctrl+K shortcuts, MiMo Gateway panel, and Desktop host ↔ Minimal UI parity', async () => {
  const { pathToFileURL } = await import('node:url');
  const { buildCommandPaletteItems } = await import('../src/ui/command-palette.mjs');
  const { handleDualModeCmdkAction } = await import('../src/ui/views/dual-mode-click-actions.mjs');
  const { renderMimoGatewayPanel, handleMimoGatewayAction } = await import('../src/ui/views/mimo-gateway-panel.mjs');

  const dash = { groups: [], modules: [], summaries: {} };
  const cmd = buildCommandPaletteItems(dash, '');
  for (const kind of ['open-code-graph', 'open-mcp-installer', 'open-improvement-journal', 'run-nightly-audit', 'run-shelfware-audit']) {
    assert.ok(cmd.some((it) => it.kind === kind), `Missing Ctrl+K item for ${kind}`);
  }

  let activeTab = '';
  const st = { viewMode: 'minimal', minimalTab: 'fleet' };
  assert.equal(await handleDualModeCmdkAction('open-code-graph', {}, { state: st, render: () => {}, setActiveTab: (t) => { activeTab = t; } }), true);
  assert.equal(st.minimalTab, 'spec-studio');
  assert.equal(await handleDualModeCmdkAction('open-mcp-installer', {}, { state: st, render: () => {}, setActiveTab: (t) => { activeTab = t; } }), true);
  assert.equal(activeTab, 'fleet-models');
  assert.equal(st.viewMode, 'advanced');
  assert.equal(await handleDualModeCmdkAction('open-improvement-journal', {}, { state: st, render: () => {}, setActiveTab: (t) => { activeTab = t; } }), true);
  assert.equal(activeTab, 'improvement-journal');

  // MiMo Desktop Gateway panel XSS safety, zero inline styles, and all 4 actions
  const gwHtml = renderMimoGatewayPanel({
    mimoGateway: {
      contacts: [{ name: '<script>alert(1)</script>SessionA' }],
      lastResult: { ok: true, requestId: 'req-7', reply: '<img src=x onerror=alert(2)>ok' },
    },
  });
  assert.equal(gwHtml.includes('<script>'), false);
  assert.equal(gwHtml.includes('<img src=x'), false);
  assert.equal(gwHtml.includes('style='), false);
  assert.equal(assertAriaValid(gwHtml).ok, true);

  const gwCalls = [];
  const gwState = { mimoGateway: { contact: 'SessionA', message: 'ping', requestId: 'req-7' } };
  const gwDeps = {
    state: gwState,
    transport: {
      async callTool(name, args) {
        gwCalls.push({ name, action: args.action });
        return { ok: true, contacts: [{ name: 'SessionA' }], requestId: 'req-8' };
      },
    },
    render: () => {},
    addToast: () => {},
  };
  await handleMimoGatewayAction('mimo-gw-contacts', {}, gwDeps);
  await handleMimoGatewayAction('mimo-gw-talk', {}, gwDeps);
  await handleMimoGatewayAction('mimo-gw-reply', {}, gwDeps);
  await handleMimoGatewayAction('mimo-gw-report', {}, gwDeps);
  assert.deepEqual(gwCalls.map((c) => c.action), ['contacts', 'talk', 'reply', 'report_event']);
  assert.ok(gwCalls.every((c) => c.name === 'app_mimo_desktop_gateway'));

  // Desktop host ↔ Minimal UI parity guard (uses DF_CONTROL_V2_ROOT per T-524)
  const repoRoot = process.env.DF_CONTROL_V2_ROOT ? path.resolve(process.env.DF_CONTROL_V2_ROOT) : path.resolve(CC_ROOT, '..');
  const { DESKTOP_ALLOWED_UI_TOOLS, DESKTOP_SUPPORTED_MINIMAL_TABS } = await import(pathToFileURL(path.join(repoRoot, 'desktop', 'src', 'main.mjs')).href);
  const desktopDash = {
    hostMode: 'desktop',
    hostCapabilities: {
      allowedTools: DESKTOP_ALLOWED_UI_TOOLS,
      supportedMinimalTabs: DESKTOP_SUPPORTED_MINIMAL_TABS,
    },
    groups: [],
    modules: [],
    summaries: {
      'knowledge-base': { sharedKb: { vaultStatus: 'connected' } },
      'project-analytics': { projects: [{ id: 'p1', name: 'Demo', weightedProgress: { percent: 50 } }] },
    },
  };
  const dHdr = renderModeHeaderControls(desktopDash, { viewMode: 'minimal' });
  const dToday = renderMinimalWorkspace(desktopDash, { viewMode: 'minimal', minimalTab: 'fleet' });
  const dProj = renderMinimalWorkspace(desktopDash, { viewMode: 'minimal', minimalTab: 'projects' });
  const combined = `${dHdr}\n${dToday}\n${dProj}`;
  for (const forbiddenAction of ['probe-fleet', 'open-create-project', 'open-spec-studio', 'open-workspace-modal', 'open-fleet-limits', 'open-ds-quick', 'run-doctor', 'open-project-plan']) {
    assert.equal(combined.includes(`data-action="${forbiddenAction}"`), false, `Desktop UI leaked unsupported action: ${forbiddenAction}`);
  }
  assert.ok(dToday.includes('data-tab="today"'));
  assert.ok(dToday.includes('data-tab="projects"'));
  assert.equal(dToday.includes('data-tab="spec-studio"'), false);
  assert.equal(dToday.includes('data-tab="fleet"'), false);

  const dCmd = buildCommandPaletteItems(desktopDash, '');
  for (const blockedKind of ['open-code-graph', 'open-mcp-installer', 'open-improvement-journal', 'run-nightly-audit', 'run-shelfware-audit', 'open-create-project', 'open-spec-studio', 'open-workspace-modal', 'open-backup-folder-modal', 'open-commercial-ideas', 'open-ds-quick']) {
    assert.equal(dCmd.some((it) => it.kind === blockedKind), false, `Desktop Ctrl+K leaked unsupported action: ${blockedKind}`);
  }
  const liveDesktopDash = {
    ...desktopDash,
    hostCapabilities: { ...desktopDash.hostCapabilities, hasWorkspacePicker: true, hasLocalKb: true },
  };
  assert.ok(renderModeHeaderControls(liveDesktopDash, { viewMode: 'minimal' }).includes('data-action="open-workspace-modal"'));
  assert.ok(renderModeHeaderControls(liveDesktopDash, { viewMode: 'minimal' }).includes('Desktop · Live'));
  assert.ok(renderMinimalWorkspace(liveDesktopDash, { viewMode: 'minimal', minimalTab: 'projects' }).includes('data-action="open-workspace-modal"'));
  assert.equal(buildCommandPaletteItems(liveDesktopDash, '').some((it) => it.kind === 'open-workspace-modal'), true);

  const fullDesktopDash = {
    ...desktopDash,
    hostCapabilities: {
      ...desktopDash.hostCapabilities,
      fullControlCenter: true,
      hasWorkspacePicker: true,
      hasLocalKb: true,
      supportedMinimalTabs: ['fleet', 'chat', 'today', 'todo', 'projects', 'create-project', 'spec-studio', 'improvements', 'review'],
    },
  };
  const fHdr = renderModeHeaderControls(fullDesktopDash, { viewMode: 'minimal' });
  assert.ok(fHdr.includes('Desktop · Full'));
  for (const act of ['probe-fleet', 'open-workspace-modal', 'open-create-project', 'open-spec-studio', 'open-ds-quick']) {
    assert.ok(fHdr.includes(`data-action="${act}"`), `Full Desktop header missing ${act}`);
  }
  const fMin = renderMinimalWorkspace(fullDesktopDash, { viewMode: 'minimal', minimalTab: 'today' });
  for (const tabId of ['fleet', 'chat', 'today', 'todo', 'projects', 'create-project', 'spec-studio', 'improvements', 'review']) {
    assert.ok(fMin.includes(`data-tab="${tabId}"`), `Full Desktop minimal missing tab ${tabId}`);
  }
  const fCmd = buildCommandPaletteItems(fullDesktopDash, '');
  for (const allowedKind of ['open-code-graph', 'open-mcp-installer', 'open-improvement-journal', 'run-nightly-audit']) {
    assert.equal(fCmd.some((it) => it.kind === allowedKind), true, `Full Desktop Ctrl+K missing ${allowedKind}`);
  }
  const blockedToast = [];
  assert.equal(await handleDualModeCmdkAction('run-nightly-audit', {}, { state: { dashboard: desktopDash }, addToast: (m) => blockedToast.push(m) }), true);
  assert.equal(blockedToast.length, 1);
});

test('Deep polish regressions: adapters TTL cache & override bypass, _archive skipped, spec-studio worktree label', async (t) => {
  const { clearAllAdapterCaches, discoverAllAdapters } = await import('../src/core/adapters.mjs');
  const { discoverWorkspaceTargets } = await import('../src/core/df-runner.mjs');
  const { createSpecStudioModule } = await import('../src/modules/spec-studio.mjs');

  clearAllAdapterCaches();
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'df-polish-reg-'));
  t.after(() => fs.rm(tmpDir, { recursive: true, force: true }));

  // 1. discoverAllAdapters returns cached object on warm call and bypasses cache for *Override options
  const mockStore = {
    roots: { dataDir: tmpDir },
    readControlConfig: async () => ({ customProviders: [], customModels: {} }),
    readProvidersCatalog: async () => ({ providers: [] }),
  };
  const first = await discoverAllAdapters({ store: mockStore });
  const second = await discoverAllAdapters({ store: mockStore });
  assert.strictEqual(first, second, 'warm discoverAllAdapters should reuse TTL cache');
  const overridden = await discoverAllAdapters({ store: mockStore, codexHomeOverride: path.join(tmpDir, 'override-codex') });
  assert.notStrictEqual(overridden, first, '*Override options must bypass shared adapters cache');
  clearAllAdapterCaches();

  // 2. discoverWorkspaceTargets skips Projects/_archive (and temp/backup dirs) while keeping real projects
  const projectsDir = path.join(tmpDir, 'Projects');
  await fs.mkdir(path.join(projectsDir, '_archive'), { recursive: true });
  await fs.mkdir(path.join(projectsDir, '_tmp'), { recursive: true });
  await fs.mkdir(path.join(projectsDir, 'real-app'), { recursive: true });
  const targets = await discoverWorkspaceTargets({ devFolderRoot: tmpDir, v2Root: '' });
  assert.deepEqual(targets.map((x) => x.name), ['real-app']);

  // 3. spec-studio displays "RepoName (worktree)" instead of bare "main"
  const wtDir = path.join(tmpDir, 'MyRepo', '.worktrees', 'main');
  await fs.mkdir(wtDir, { recursive: true });
  const specMod = createSpecStudioModule();
  const specSum = await specMod.getSummary({
    roots: { v2Root: wtDir },
    store: { getConfig: () => ({ activeWorkspacePath: wtDir }) },
  });
  assert.equal(specSum.data.projectName, 'MyRepo (main)');
});
