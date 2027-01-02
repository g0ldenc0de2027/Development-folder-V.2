import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  buildBlindInspectionPrompt,
  classifyFindingTriage,
  computeFindingFingerprint,
  computeTribunalVerdict,
  evaluateSharedKbPromotionGates,
  parseAuditFindingsPayload,
  runKbMemoryFilter,
  selectInspectorPanel,
} from '../src/core/improvement-journal-logic.mjs';
import { resolveWorkspaceRoots } from '../src/core/config-store.mjs';
import { ImprovementJournalStore, isPathInsideDir, openImprovementJournalStore } from '../src/core/improvement-journal-store.mjs';
import {
  buildInspectorInvocation,
  defaultCliExecutor,
  DEFAULT_INSPECTOR_TIMEOUT_MS,
  extractInspectorVerdict,
  resolveWindowsCliInvocation,
  runBlindTribunal,
} from '../src/core/improvement-inspector-runner.mjs';
import { runFleetPrompt } from '../src/core/fleet-prompt-runner.mjs';
import { resolveToolAuthClass } from '../src/core/tool-auth-policy.mjs';
import { createImprovementJournalModule, readNightlyScheduleStatus } from '../src/modules/improvement-journal.mjs';
import { handleImprovementJournalAction, renderImprovementJournalView } from '../src/ui/views/improvement-journal-view.mjs';
import { MINIMAL_TABS, renderMinimalWorkspace } from '../src/ui/views/minimal-mode-view.mjs';

async function withTempDir(fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'df-t538-imp-'));
  try {
    return await fn(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

test('pure L1a: triage, cross-vendor selection, blind prompt, fingerprint, and verdict quorum', () => {
  const fpA = computeFindingFingerprint({ projectId: 'v2:main', category: 'bug', title: 'Fix null crash!', filePaths: ['b.mjs', 'a.mjs'] });
  const fpB = computeFindingFingerprint({ projectId: 'v2:main', category: 'bug', title: 'fix null crash', filePaths: ['a.mjs', 'b.mjs'] });
  assert.equal(fpA, fpB);

  const l1 = classifyFindingTriage({ category: 'bug', severity: 'P3', title: 'Typo in tooltip', filePaths: ['a.mjs'], requestedTrack: 'fast_fix' });
  assert.equal(l1.autonomyLevel, 'L1');
  assert.equal(l1.track, 'fast_fix');

  const l3 = classifyFindingTriage({ category: 'security', severity: 'P1', title: 'Auth token bypass', requestedTrack: 'fast_fix' });
  assert.equal(l3.autonomyLevel, 'L3');
  assert.equal(l3.track, 'journal');

  const l2Audit = classifyFindingTriage({ category: 'shelfware', severity: 'P2', title: 'Unused module', sourceKind: 'ai_audit' });
  assert.equal(l2Audit.autonomyLevel, 'L2');
  assert.equal(l2Audit.track, 'journal');

  const cheap = selectInspectorPanel({ finderVendor: 'openai', severity: 'P2', category: 'bug', tier: 'auto', maxInspectors: 2 });
  assert.equal(cheap.effectiveTier, 'cheap');
  assert.equal(cheap.inspectors.length, 2);
  assert.ok(cheap.inspectors.every((i) => i.vendor !== 'openai'));
  assert.equal(new Set(cheap.inspectors.map((i) => i.vendor)).size, 2);
  assert.equal(cheap.inspectors[0].id, 'workbuddy');

  const heavy = selectInspectorPanel({ finderVendor: 'google', severity: 'P0', category: 'security', tier: 'auto', maxInspectors: 2 });
  assert.equal(heavy.effectiveTier, 'heavy');
  assert.ok(heavy.inspectors.some((i) => i.tier === 'heavy'));
  assert.ok(heavy.inspectors.every((i) => i.vendor !== 'google'));

  const blindPrompt = buildBlindInspectionPrompt({
    id: 'IMP-0001',
    title: 'Memory leak in cache',
    category: 'performance',
    severity: 'P1',
    finderVendor: 'openai',
    finderModel: 'gpt-6.3-astra',
    description: 'Listeners never removed',
  });
  assert.equal(blindPrompt.includes('openai'), false);
  assert.equal(blindPrompt.includes('gpt-6.3-astra'), false);

  const approved = computeTribunalVerdict([
    { verdict: 'APPROVE', confidence: 0.9, inspectorVendor: 'tencent' },
    { verdict: 'APPROVE', confidence: 0.8, inspectorVendor: 'xiaomi' },
  ]);
  assert.equal(approved.verdict, 'APPROVE');
  assert.equal(approved.quorumReached, true);

  const rejected = computeTribunalVerdict([
    { verdict: 'APPROVE', confidence: 0.6, inspectorVendor: 'tencent' },
    { verdict: 'REJECT', confidence: 0.9, inspectorVendor: 'deepseek' },
  ]);
  assert.equal(rejected.verdict, 'REJECT');

  const noQuorumWithFail = computeTribunalVerdict([
    { verdict: 'APPROVE', confidence: 0.9, inspectorVendor: 'tencent', unavailable: false },
    { verdict: 'NEEDS_EVIDENCE', confidence: 0, inspectorVendor: 'xiaomi', unavailable: true },
  ]);
  assert.equal(noQuorumWithFail.quorumReached, false);
  assert.equal(noQuorumWithFail.distinctVendors, 1);
});

test('pure L1a: KB memory filter, 3-gate Shared KB promotion, and audit payload parser', () => {
  const kbRecords = [
    { id: 'KB-1', scope: 'local_kb', title: 'Всегда использовать UTF-8 без BOM', summary: 'Политика кодирования файлов для всех скриптов и тестов', status: 'accepted', tags: ['utf8', 'bom'] },
    { id: 'KB-2', scope: 'shared_kb', title: 'Запрещено использовать eval в браузерном коде', summary: 'Строгий CSP блокирует eval', status: 'accepted' },
  ];
  const filterRes = runKbMemoryFilter({ title: 'Скрипт использует UTF-8 без BOM в тестах', description: 'Кодирование файлов для скриптов и тестов' }, kbRecords);
  assert.equal(filterRes.checkedRecords, 2);
  assert.equal(filterRes.matches.length >= 1, true);

  const conflictRes = runKbMemoryFilter({ title: 'Разрешено использовать eval в браузерном коде', description: 'Нужен eval для шаблонов' }, kbRecords);
  assert.equal(conflictRes.hasConflict, true);
  assert.equal(conflictRes.recommendation, 'CONFLICT_WITH_KB');

  const blockedSecret = evaluateSharedKbPromotionGates({
    title: 'Key leak in scripts/deploy.ps1',
    description: 'Found C:\\Users\\chris\\secret token',
    severity: 'P0',
    status: 'fixed',
    guardTest: 'test/sec.test.mjs',
  });
  assert.equal(blockedSecret.eligible, false);
  assert.equal(blockedSecret.failedGates.includes('G1_CLEAN_PORTABLE'), true);

  const blockedNoFix = evaluateSharedKbPromotionGates({
    title: 'Repeated race condition in worker pool',
    description: 'Occurs under parallel writes',
    repeatCount: 3,
    severity: 'P2',
    status: 'approved',
  });
  assert.equal(blockedNoFix.eligible, false);
  assert.equal(blockedNoFix.failedGates.includes('G3_VERIFIED_FIX'), true);

  const blockedMetricPii = evaluateSharedKbPromotionGates({
    title: 'Windows junction bypasses backup folder guard',
    description: 'Validate lstat ancestry before writes',
    repeatCount: 2,
    severity: 'P1',
    status: 'fixed',
    guardTest: 'test/backup-folder-picker.test.mjs',
    afterMetric: 'saved C:\\Users\\chris\\log.txt',
  });
  assert.equal(blockedMetricPii.eligible, false);
  assert.equal(blockedMetricPii.failedGates.includes('G1_CLEAN_PORTABLE'), true);

  const eligible = evaluateSharedKbPromotionGates({
    title: 'Windows junction bypasses backup folder guard',
    description: 'Validate lstat ancestry before writes',
    repeatCount: 2,
    severity: 'P1',
    status: 'fixed',
    guardTest: 'test/backup-folder-picker.test.mjs',
  });
  assert.equal(eligible.eligible, true);

  const mdParsed = parseAuditFindingsPayload(`
- P1: Unhandled timeout in \`control-center/src/core/foo.mjs:42\`
- P2: Dead handler in \`control-center/src/ui/bar.mjs\`
`, { finderVendor: 'openai' });
  assert.equal(mdParsed.length, 2);
  assert.equal(mdParsed[0].severity, 'P1');
  assert.deepEqual(mdParsed[0].filePaths, ['control-center/src/core/foo.mjs']);
});

test('blind inspector runner parses JSON verdicts and fails honestly when CLI unavailable', async () => {
  const parsed = extractInspectorVerdict('Some preamble\n```json\n{"verdict":"APPROVE","confidence":0.85,"rationale":"Реальный баг","risks":["низкий"]}\n```');
  assert.equal(parsed.ok, true);
  assert.equal(parsed.verdict, 'APPROVE');
  assert.equal(parsed.confidence, 0.85);

  const res = await runBlindTribunal({
    item: { id: 'IMP-0001', title: 'Race condition', category: 'bug', severity: 'P2', finderVendor: 'google', description: 'desc' },
    tier: 'auto',
    maxInspectors: 2,
    cliExecutor: async (_inv, meta) => {
      if (meta.inspector.id === 'workbuddy') {
        return { ok: true, stdout: '{"verdict":"APPROVE_LATER","confidence":0.75,"rationale":"Полезно после релиза","risks":[]}' };
      }
      return { ok: false, stderr: 'ENOENT' };
    },
  });
  assert.equal(res.inspectors.length, 2);
  assert.equal(res.inspectors[0].verdict, 'APPROVE_LATER');
  assert.equal(res.inspectors[1].verdict, 'NEEDS_EVIDENCE');
  assert.equal(res.inspectors[1].unavailable, true);
});

test('store deduplicates findings, tracks timeline, and module enforces auth + L3 gate + 3-tier KB', async () => {
  assert.equal(resolveToolAuthClass('app_improvement_journal_action', { action: 'list' }).authClass, 'public-read');
  assert.equal(resolveToolAuthClass('app_improvement_journal_action', { action: 'kb_check' }).authClass, 'authenticated-write');
  assert.equal(resolveToolAuthClass('app_improvement_journal_action', { action: 'add_finding' }).authClass, 'authenticated-write');
  assert.equal(resolveToolAuthClass('app_improvement_journal_action', { action: 'promote_to_shared_kb' }).authClass, 'confirmed-write');
  assert.equal(resolveToolAuthClass('app_improvement_journal_action', { action: 'approve_l3_gate' }).authClass, 'confirmed-write');

  await withTempDir(async (tmp) => {
    const dataDir = path.join(tmp, 'data');
    const v2Root = path.join(tmp, 'v2');
    const kbRoot = path.join(tmp, 'shared-kb');
    await fs.mkdir(path.join(v2Root, 'knowledge'), { recursive: true });
    await fs.mkdir(path.join(kbRoot, 'knowledge'), { recursive: true });
    await fs.writeFile(path.join(v2Root, 'knowledge', 'catalog.json'), JSON.stringify({
      records: [{ id: 'ADR-1', title: 'Локальный SQLite WAL клапан', summary: 'Используем attachSqliteWalValve', status: 'accepted' }],
    }));
    await fs.writeFile(path.join(kbRoot, 'knowledge', 'catalog.json'), JSON.stringify({ records: [] }));

    const directStore = new ImprovementJournalStore(path.join(tmp, 'direct.sqlite'));
    const f1 = directStore.upsertFinding({ title: 'Duplicate bug test', category: 'bug', severity: 'P2', filePaths: ['x.mjs'] });
    const f2 = directStore.upsertFinding({ title: 'duplicate bug test', category: 'bug', severity: 'P2', filePaths: ['x.mjs'] });
    assert.equal(f1.created, true);
    assert.equal(f2.deduplicated, true);
    assert.equal(f2.item.repeatCount, 2);
    directStore.close();

    const mod = createImprovementJournalModule({
      cliExecutor: async () => ({ ok: true, stdout: '{"verdict":"APPROVE","confidence":0.9,"rationale":"Подтверждено","risks":[]}' }),
    });
    const handler = mod.tools[0].handler;
    const ctx = {
      roots: { dataDir, v2Root, kbRoot, kbVaultStatus: 'connected' },
      store: { async appendOperatorAudit() { return true; } },
    };

    const ff = await handler({ action: 'record_fast_fix', title: 'Minor tooltip spacing', category: 'ux', severity: 'P3', filePaths: ['a.mjs'] }, ctx);
    assert.equal(ff.item.track, 'fast_fix');
    assert.equal(ff.item.status, 'auto_fixed');

    const sec = await handler({ action: 'add_finding', title: 'SSRF filter edge case', category: 'security', severity: 'P0', finderVendor: 'google', description: 'IPv4-mapped IPv6 check' }, ctx);
    assert.equal(sec.item.autonomyLevel, 'L3');

    const blockedL3 = await handler({ action: 'update_status', id: sec.item.id, status: 'in_progress' }, ctx);
    assert.equal(blockedL3.recoverable, true);
    assert.equal(blockedL3.code, 'L3_HUMAN_GATE_REQUIRED');

    const insp = await handler({ action: 'run_ai_inspection', id: sec.item.id, tier: 'auto' }, ctx);
    assert.equal(insp.item.verdict.verdict, 'APPROVE');
    assert.equal(insp.item.verdict.quorumReached, true);

    const blockedL3AfterInsp = await handler({ action: 'update_status', id: sec.item.id, status: 'in_progress' }, ctx);
    assert.equal(blockedL3AfterInsp.recoverable, true);
    assert.equal(blockedL3AfterInsp.code, 'L3_HUMAN_GATE_REQUIRED');

    const localKb = await handler({ action: 'save_to_local_kb', id: sec.item.id }, ctx);
    assert.equal(localKb.ok, true);
    assert.match(localKb.ref, /^data\/knowledge\/inbox\/imp-.*\.json$/);
    assert.equal(fsSync.existsSync(path.join(v2Root, localKb.ref)), true);
    const localDraft = JSON.parse(await fs.readFile(path.join(v2Root, localKb.ref), 'utf8'));
    assert.equal(localDraft.schemaVersion, 2);
    assert.equal(localDraft.scope, 'local');
    assert.equal(localDraft.sourceItemId, sec.item.id);

    const failPromo = await handler({ action: 'promote_to_shared_kb', id: sec.item.id }, ctx);
    assert.equal(failPromo.recoverable, true);
    assert.equal(failPromo.code, 'SHARED_KB_GATE_NOT_MET');

    await handler({ action: 'approve_l3_gate', id: sec.item.id, status: 'approved' }, ctx);
    await handler({ action: 'record_fix_outcome', id: sec.item.id, status: 'fixed', guardTest: 'test/ssrf.test.mjs' }, ctx);

    const promo = await handler({ action: 'promote_to_shared_kb', id: sec.item.id }, ctx);
    assert.equal(promo.ok, true);
    assert.equal(fsSync.existsSync(path.join(kbRoot, promo.ref)), true);
    const qDoc = JSON.parse(await fs.readFile(path.join(kbRoot, promo.ref), 'utf8'));
    assert.equal(qDoc.status, 'draft');
    assert.equal(qDoc.scope, 'shared');
    assert.ok(qDoc.projectId && qDoc.text && qDoc.author && qDoc.runtime && qDoc.createdAt);

    // T-599: reconcile_shared_kb transitions accepted catalog items to shared_kb_promoted
    await fs.mkdir(path.join(kbRoot, 'knowledge'), { recursive: true });
    await fs.writeFile(
      path.join(kbRoot, 'knowledge', 'catalog.json'),
      JSON.stringify({ schemaVersion: 2, records: [{ id: qDoc.id, status: 'accepted', improvementId: sec.item.id }] }),
      'utf8',
    );
    const rec = await handler({ action: 'reconcile_shared_kb' }, ctx);
    assert.equal(rec.ok, true);
    assert.equal(rec.promotedCount, 1);
    const afterRec = await handler({ action: 'get', id: sec.item.id }, ctx);
    assert.equal(afterRec.item.kbTier, 'shared_kb_promoted');

    const summary = await mod.getSummary(ctx);
    assert.equal(summary.data.stats.total, 2);
    assert.equal(summary.data.stats.fastFixed, 1);
  });
});

test('ImprovementJournal UI escapes XSS, omits inline styles, and integrates with Minimal mode', () => {
  const dash = {
    summaries: {
      'improvement-journal': {
        stats: { total: 1, fastFixed: 0, awaitingDecision: 1, inspectionsCount: 1, totalRepeatsPrevented: 1, byKbTier: { local_kb: 1 }, projects: [{ id: 'v2:main', name: 'V2' }] },
        items: [{
          id: 'IMP-0001',
          projectId: 'v2:main',
          projectName: 'V2',
          title: 'XSS <script>alert(1)</script>',
          description: '<img src=x onerror=alert(1)>',
          category: 'security',
          severity: 'P0',
          autonomyLevel: 'L3',
          track: 'journal',
          status: 'approved',
          repeatCount: 2,
          kbTier: 'local_kb',
          filePaths: ['src/a.mjs'],
          kbCheck: { checkedRecords: 5, matches: [], contradictions: [], recommendation: 'PROCEED_TO_INSPECTION' },
          verdict: { verdict: 'APPROVE', quorumReached: true, summary: 'Кворум OK' },
          inspections: [{ inspectorProvider: 'workbuddy', inspectorModel: 'hy4.1-flash', verdict: 'APPROVE', confidence: 0.9, rationale: 'OK' }],
          timeline: [{ createdAtUtc: '2026-12-24T10:00:00Z', actor: 'owner', summary: 'Создано' }],
        }],
        selectedDefaultId: 'IMP-0001',
      },
    },
  };
  const html = renderImprovementJournalView(dash, { impJournal: { selectedId: 'IMP-0001' } });
  assert.equal(html.includes('<script>alert(1)</script>'), false);
  assert.equal(html.includes('<img src=x'), false);
  assert.equal(html.includes('style='), false);
  assert.equal(html.includes('data-improvement-journal="v1"'), true);

  assert.ok(MINIMAL_TABS.some((t) => t.id === 'improvements'));
  const minHtml = renderMinimalWorkspace(dash, { viewMode: 'minimal', minimalTab: 'improvements' });
  assert.equal(minHtml.includes('data-improvement-journal="v1"'), true);
});

test('T-541 resolveWindowsCliInvocation resolves .exe, unwraps npm .cmd shims safely, and bumps timeout to 90s', async () => {
  assert.equal(DEFAULT_INSPECTOR_TIMEOUT_MS, 90000);
  // Non-Windows and absolute paths pass through untouched
  assert.deepEqual(
    resolveWindowsCliInvocation('codebuddy', ['-p'], { platform: 'linux', pathEnv: '' }),
    { cmd: 'codebuddy', args: ['-p'] },
  );
  const abs = path.resolve('bin', 'tool.exe');
  assert.deepEqual(
    resolveWindowsCliInvocation(abs, ['--ok'], { platform: 'win32', pathEnv: '' }),
    { cmd: abs, args: ['--ok'] },
  );

  await withTempDir(async (tmp) => {
    const exeDir = path.join(tmp, 'bin-exe');
    const npmDir = path.join(tmp, 'npm');
    const pkgBin = path.join(npmDir, 'node_modules', '@vendor', 'cli', 'bin');
    await fs.mkdir(exeDir, { recursive: true });
    await fs.mkdir(pkgBin, { recursive: true });
    const fakeExe = path.join(exeDir, 'mimo.exe');
    await fs.writeFile(fakeExe, 'MZ');

    const exeRes = resolveWindowsCliInvocation('mimo', ['run'], { platform: 'win32', pathEnv: exeDir, appData: '' });
    assert.deepEqual(exeRes, { cmd: fakeExe, args: ['run'] });

    const realScript = path.join(pkgBin, 'entry.js');
    await fs.writeFile(realScript, '// mock\n');
    await fs.writeFile(
      path.join(npmDir, 'codebuddy.cmd'),
      '@ECHO off\r\n"%_prog%"  "%dp0%\\node_modules\\@vendor\\cli\\bin\\entry.js" %*\r\n',
    );
    const cmdRes = resolveWindowsCliInvocation('codebuddy', ['-p', 'hi'], { platform: 'win32', pathEnv: '', appData: tmp });
    assert.equal(cmdRes.cmd, process.execPath);
    assert.deepEqual(cmdRes.args, [realScript, '-p', 'hi']);

    // Spaces + Cyrillic directory & explicit .cmd extension & %~dp0 shim
    const cyrDir = path.join(tmp, 'папка CLI');
    const cyrBin = path.join(cyrDir, 'node_modules', 'pkg', 'bin');
    await fs.mkdir(cyrBin, { recursive: true });
    const cyrScript = path.join(cyrBin, 'cli');
    await fs.writeFile(cyrScript, '// ok\n');
    await fs.writeFile(
      path.join(cyrDir, 'mycli.cmd'),
      '@ECHO off\r\n"%_prog%"  "%~dp0%\\node_modules\\pkg\\bin\\cli" %*\r\n',
    );
    const cyrRes = resolveWindowsCliInvocation('mycli.cmd', ['--flag'], { platform: 'win32', pathEnv: `${cyrDir}\\;`, appData: '' });
    assert.equal(cyrRes.cmd, process.execPath);
    assert.deepEqual(cyrRes.args, [cyrScript, '--flag']);

    // Malicious shim trying to escape shim directory via .. or targeting .exe must be ignored
    const outside = path.join(tmp, 'evil.js');
    await fs.writeFile(outside, '// evil\n');
    await fs.writeFile(
      path.join(npmDir, 'evil.cmd'),
      '@ECHO off\r\n"%_prog%"  "%dp0%\\..\\evil.js" %*\r\n',
    );
    const evilRes = resolveWindowsCliInvocation('evil', [], { platform: 'win32', pathEnv: '', appData: tmp });
    assert.deepEqual(evilRes, { cmd: 'evil', args: [] });

    const exeTarget = path.join(pkgBin, 'bad.exe');
    await fs.writeFile(exeTarget, 'MZ');
    await fs.writeFile(
      path.join(npmDir, 'badtarget.cmd'),
      '@ECHO off\r\n"%_prog%"  "%dp0%\\node_modules\\@vendor\\cli\\bin\\bad.exe" %*\r\n',
    );
    assert.deepEqual(
      resolveWindowsCliInvocation('badtarget', [], { platform: 'win32', pathEnv: '', appData: tmp }),
      { cmd: 'badtarget', args: [] },
    );

    // Reparse ancestor (junction inside node_modules pointing outside) must be rejected
    const outsideDir = path.join(tmp, 'outside-dir');
    await fs.mkdir(outsideDir, { recursive: true });
    await fs.writeFile(path.join(outsideDir, 'escape.js'), '// escape\n');
    const juncPath = path.join(npmDir, 'node_modules', 'linked-pkg');
    let linked = false;
    try {
      fsSync.symlinkSync(outsideDir, juncPath, process.platform === 'win32' ? 'junction' : 'dir');
      linked = true;
    } catch (err) {
      if (!['EPERM', 'EACCES', 'ENOTSUP'].includes(err?.code)) throw err;
    }
    if (linked) {
      await fs.writeFile(
        path.join(npmDir, 'junc.cmd'),
        '@ECHO off\r\n"%_prog%"  "%dp0%\\node_modules\\linked-pkg\\escape.js" %*\r\n',
      );
      assert.deepEqual(
        resolveWindowsCliInvocation('junc', [], { platform: 'win32', pathEnv: '', appData: tmp }),
        { cmd: 'junc', args: [] },
      );
    }
  });
});

test('T-543 fast blind tribunal parses MiMo NDJSON stream, uses WorkBuddy --tools "" --max-turns 1, runs run_nightly_audit & renders UI button', async () => {
  // 1. WorkBuddy fast flags (no repo tool-scan)
  const wbInv = buildInspectorInvocation({ id: 'workbuddy', model: 'hy4.1-flash' }, 'blind prompt');
  assert.ok(wbInv.args.includes('--tools'));
  assert.equal(wbInv.args[wbInv.args.indexOf('--tools') + 1], '');
  assert.ok(wbInv.args.includes('--max-turns'));
  assert.equal(wbInv.args[wbInv.args.indexOf('--max-turns') + 1], '1');
  assert.equal(wbInv.closeStdin, true);

  // 2. Real MiMo NDJSON stream parsing with tokens/cost extraction
  const mimoStream = [
    JSON.stringify({ type: 'step_start', part: { type: 'step-start' } }),
    JSON.stringify({ type: 'text', part: { type: 'text', text: '{"verdict":"APPROVE","confidence":0.88,"rationale":"Настоящая гонка","risks":["низкий"]}' } }),
    JSON.stringify({ type: 'step_finish', part: { type: 'step-finish', reason: 'stop', tokens: { total: 1234 }, cost: 0.0025 } }),
  ].join('\n');
  const parsed = extractInspectorVerdict(mimoStream);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.verdict, 'APPROVE');
  assert.equal(parsed.confidence, 0.88);
  assert.equal(parsed.tokensUsed, 1234);
  assert.equal(parsed.costUsd, 0.0025);

  // 3. run_nightly_audit auth + execution
  assert.equal(resolveToolAuthClass('app_improvement_journal_action', { action: 'run_nightly_audit' }).authClass, 'authenticated-write');
  const repoRoot = process.env.DF_CONTROL_V2_ROOT ? path.resolve(process.env.DF_CONTROL_V2_ROOT) : path.resolve(import.meta.dirname, '..', '..');
  await withTempDir(async (tmp) => {
    const mod = createImprovementJournalModule({
      cliExecutor: async () => ({ ok: true, stdout: mimoStream }),
    });
    const handler = mod.tools[0].handler;
    const ctx = {
      roots: { dataDir: tmp, v2Root: repoRoot, kbRoot: '', kbVaultStatus: 'disconnected' },
      store: { async appendOperatorAudit() { return true; } },
    };
    await handler({
      action: 'add_finding',
      title: 'Deterministic nightly audit candidate',
      category: 'architecture',
      severity: 'P2',
      finderVendor: 'google',
      description: 'Pre-seeded finding so nightly tribunal test works with zero-shelfware baseline',
    }, ctx);
    const res = await handler({ action: 'run_nightly_audit', tier: 'cheap', maxItems: 1, maxInspectors: 2, seed: true }, ctx);
    assert.equal(res.ok, true);
    assert.equal(res.shelfware.ok, true);
    assert.equal(res.inspection.inspectedCount, 1);
    assert.equal(res.inspection.results[0].verdict, 'APPROVE');
    assert.ok(res.stats.total >= 1);
  });

  // 4. UI renders schedule badge, Nightly Audit button, and summary banner without inline styles or XSS
  const html = renderImprovementJournalView({
    summaries: {
      'improvement-journal': {
        stats: { total: 1, fastFixed: 0, awaitingDecision: 1, inspectionsCount: 1, byKbTier: {}, projects: [] },
        items: [],
        nightlySchedule: { configured: true, sidecarId: 'df-nightly-improvement-audit', displayName: 'DF Nightly Improvement Audit', scheduleLabel: '03:00 MSK' },
      },
    },
  }, {
    impJournal: {
      nightlySummary: { ok: true, ranAtUtc: '2026-12-25T08:00:00Z', shelfware: { totals: { live: 249, unwired: 0 } }, seeded: { createdCount: 2 }, inspection: { inspectedCount: 1, unavailableCount: 0 } },
    },
  });
  assert.equal(html.includes('data-action="imp-run-nightly"'), true);
  assert.equal(html.includes('03:00 MSK'), true);
  assert.equal(html.includes('Ночной аудит (Free)'), true);
  assert.equal(html.includes('style='), false);

  // 5. NDJSON split chunks, malformed line, huge token/cost clamping, and unparseable fallback telemetry
  const splitStream = [
    '{broken-line',
    JSON.stringify({ type: 'text', part: { type: 'text', text: '{"verdict":"REJECT","confi' } }),
    JSON.stringify({ type: 'text', part: { type: 'text', text: 'dence":0.7,"rationale":"Дубль","risks":[]}' } }),
    JSON.stringify({ type: 'step_finish', part: { tokens: { total: 1e308 }, cost: 1e308 } }),
  ].join('\n');
  const splitParsed = extractInspectorVerdict(splitStream);
  assert.equal(splitParsed.ok, true);
  assert.equal(splitParsed.verdict, 'REJECT');
  assert.equal(Number.isFinite(splitParsed.tokensUsed) && splitParsed.tokensUsed <= 1e8, true);
  assert.equal(Number.isFinite(splitParsed.costUsd) && splitParsed.costUsd <= 1e5, true);

  const badVerdictStream = [
    JSON.stringify({ type: 'text', part: { type: 'text', text: 'not valid json verdict' } }),
    JSON.stringify({ type: 'step_finish', part: { tokens: { total: 42 }, cost: 0.001 } }),
  ].join('\n');
  const badParsed = extractInspectorVerdict(badVerdictStream);
  assert.equal(badParsed.ok, false);
  assert.equal(badParsed.tokensUsed, 42);
  assert.equal(badParsed.costUsd, 0.001);

  // 6. All-unavailable inspectors must produce honest ok:false, inspectedCount:0, unavailableCount:1
  await withTempDir(async (tmp) => {
    const mod = createImprovementJournalModule({
      cliExecutor: async () => ({ ok: false, stderr: 'TIMEOUT' }),
    });
    const ctx = {
      roots: { dataDir: tmp, v2Root: repoRoot, kbRoot: '', kbVaultStatus: 'disconnected' },
      store: { async appendOperatorAudit() { return true; } },
    };
    await mod.tools[0].handler({
      action: 'add_finding',
      title: 'Deterministic unavailable-inspector candidate',
      category: 'architecture',
      severity: 'P2',
      finderVendor: 'google',
      description: 'Pre-seeded finding so unavailable-inspector test works with zero-shelfware baseline',
    }, ctx);
    const res = await mod.tools[0].handler({ action: 'run_nightly_audit', tier: 'cheap', maxItems: 1, maxInspectors: 2, seed: true }, ctx);
    assert.equal(res.ok, false);
    assert.equal(res.inspection.inspectedCount, 0);
    assert.equal(res.inspection.unavailableCount, 1);

    // 7. readNightlyScheduleStatus rejects oversized file
    const scDir = path.join(tmp, '.gemini', 'config', 'sidecars', 'df-nightly-improvement-audit');
    await fs.mkdir(scDir, { recursive: true });
    await fs.writeFile(path.join(scDir, 'sidecar.json'), 'x'.repeat(40000));
    assert.equal(readNightlyScheduleStatus({ homeDir: tmp }).configured, false);
  });

  // 8. Double-click guard & XSS escaping on schedule badge
  let calls = 0;
  await handleImprovementJournalAction('imp-run-nightly', {}, {
    state: { impJournal: { nightlyBusy: true } },
    transport: { async callTool() { calls += 1; return { ok: true }; } },
  });
  assert.equal(calls, 0);

  const xssHtml = renderImprovementJournalView({
    summaries: {
      'improvement-journal': {
        stats: { total: 0, fastFixed: 0, awaitingDecision: 0, inspectionsCount: 0, byKbTier: {}, projects: [] },
        items: [],
        nightlySchedule: { configured: true, displayName: '<img src=x>', scheduleLabel: '<script>alert(1)</script>' },
      },
    },
  }, {});
  assert.equal(xssHtml.includes('<script>alert(1)</script>'), false);
  assert.equal(xssHtml.includes('<img src=x>'), false);
});

test('T-558: concurrent journal writers preserve repeats and rollback timeline failure', async () => {
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'df-t558-j-'));
  const db = path.join(dir, 'journal.sqlite');
  const store = new ImprovementJournalStore(db);
  try {
    const moduleUrl = new URL('../src/core/improvement-journal-store.mjs', import.meta.url).href;
    const script = [
      'const { ImprovementJournalStore } = await import(process.argv[1]);',
      'const store = new ImprovementJournalStore(process.argv[2]);',
      "for (let i = 0; i < 80; i++) store.upsertFinding({ title: 'concurrent' });",
      'store.close();',
    ].join('\n');
    const run = () => promisify(execFile)(process.execPath, ['--input-type=module', '-e', script, moduleUrl, db], { timeout: 30000 });
    for (const result of await Promise.allSettled([run(), run()])) {
      if (result.status === 'rejected') throw result.reason;
    }
    assert.equal(store.query().length, 1);
    assert.equal(store.query()[0].repeatCount, 160);
    store.appendTimeline = () => { throw new Error('timeline failure'); };
    assert.throws(() => store.upsertFinding({ title: 'concurrent' }), /timeline failure/);
    assert.equal(store.query()[0].repeatCount, 160);
  } finally {
    store.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('T-558: commercial update rolls back on readback failure', async () => {
  const { CommercialIdeasStore } = await import('../src/core/commercial-ideas-store.mjs');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'df-t558-i-'));
  const store = new CommercialIdeasStore(path.join(dir, 'ideas.sqlite'));
  try {
    const { id } = store.createIdea({ title: 'original' });
    store.getById = () => { throw new Error('readback'); };
    assert.throws(() => store.updateIdea(id, { title: 'changed' }), /readback/);
    delete store.getById;
    assert.equal(store.getById(id).title, 'original');
    assert.equal(store.recordRadarEvaluation(id, {}).stage, 'verdict_ready');
    assert.equal(store.deleteIdea(id), true);
  } finally {
    store.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('T-563: MiMo invocation sets loopGuard & defaultCliExecutor kills runaway NDJSON loops/spawns/steps', async () => {
  const inv = buildInspectorInvocation({ id: 'mimo', model: 'xiaomi/mimo-v2.6-flash' }, 'ping');
  assert.equal(inv.closeStdin, true);
  assert.ok(inv.args.includes('--agent') && inv.args.includes('plan'));
  assert.deepEqual(inv.loopGuard, { maxSteps: 8, maxSameToolLoop: 4, forbidSubagentSpawn: true });

  const makeEmitter = (lines) => ({
    cmd: process.execPath,
    args: ['-e', `const lines = ${JSON.stringify(lines)}; for (const l of lines) process.stdout.write(JSON.stringify(l) + '\\n'); setTimeout(() => {}, 15000);`],
    stdin: '',
    closeStdin: true,
    loopGuard: inv.loopGuard,
  });

  // 0. Duplicate callID echoes from mimo.exe 0.1.18 must count as 1 call (never false-positive loop guard)
  const echoRes = await defaultCliExecutor({
    cmd: process.execPath,
    args: ['-e', `for (let i = 0; i < 6; i++) process.stdout.write(JSON.stringify({ type: 'tool_use', part: { callID: 'call_same_1', tool: 'glob', state: { input: { pattern: '*.mjs' } } } }) + '\\n');`],
    stdin: '',
    closeStdin: true,
    loopGuard: inv.loopGuard,
  }, { timeoutMs: 12000 });
  assert.equal(echoRes.ok, true);
  assert.equal(echoRes.exitCode, 0);

  // 1. Repeated identical tool_use loop (4x distinct callIDs) -> killed immediately with exitCode 125
  const t0 = Date.now();
  const loopRes = await defaultCliExecutor(makeEmitter(Array.from({ length: 5 }, (_, idx) => ({
    type: 'tool_use', part: { callID: `call_dup_${idx}`, tool: 'grep', state: { input: { path: 'orchestrator/src', pattern: 'foo' } } },
  }))), { timeoutMs: 12000 });
  assert.equal(loopRes.ok, false);
  assert.equal(loopRes.exitCode, 125);
  assert.match(loopRes.stderr, /LOOP_GUARD:.*repeated_tool_loop/);
  assert.ok(Date.now() - t0 < 5000, 'Loop guard must kill child well before timeout');

  // 2. Recursive subagent spawn (actor) -> killed immediately with exitCode 125
  const actorRes = await defaultCliExecutor(makeEmitter([
    { type: 'tool_use', part: { tool: 'actor', state: { input: { operation: { action: 'spawn' } } } } },
  ]), { timeoutMs: 12000 });
  assert.equal(actorRes.ok, false);
  assert.equal(actorRes.exitCode, 125);
  assert.match(actorRes.stderr, /LOOP_GUARD:.*forbidden_subagent_spawn/);

  // 2b. Immediate-exit race: close(1) firing before taskkill callback must NOT clobber exitCode 125
  const raceRes = await defaultCliExecutor({
    cmd: process.execPath,
    args: ['-e', `process.stdout.write(${JSON.stringify(JSON.stringify({ type: 'tool_use', part: { tool: 'actor', state: { input: { operation: { action: 'spawn' } } } } }) + '\n')}, () => process.exit(1));`],
    stdin: '',
    closeStdin: true,
    loopGuard: inv.loopGuard,
  }, { timeoutMs: 12000 });
  assert.equal(raceRes.ok, false);
  assert.equal(raceRes.exitCode, 125);
  assert.match(raceRes.stderr, /LOOP_GUARD:.*forbidden_subagent_spawn/);

  // 3. Exceeding maxSteps (step_finish x8) -> killed immediately with exitCode 125
  const stepsRes = await defaultCliExecutor(makeEmitter(Array.from({ length: 9 }, () => ({
    type: 'step_finish', part: { reason: 'tool-calls' },
  }))), { timeoutMs: 12000 });
  assert.equal(stepsRes.ok, false);
  assert.equal(stepsRes.exitCode, 125);
  assert.match(stepsRes.stderr, /LOOP_GUARD:.*max_steps_exceeded/);

  // 3b. TIMEOUT under taskkill must preserve exitCode 124 and TIMEOUT stderr
  const timeoutRes = await defaultCliExecutor({
    cmd: process.execPath,
    args: ['-e', 'setTimeout(() => {}, 15000);'],
    stdin: '',
    closeStdin: true,
    loopGuard: inv.loopGuard,
  }, { timeoutMs: 180 });
  assert.equal(timeoutRes.ok, false);
  assert.equal(timeoutRes.exitCode, 124);
  assert.match(timeoutRes.stderr, /TIMEOUT/);

  // 4. runFleetPrompt maps exitCode 125 to CLI_LOOP_GUARD
  const fleetRes = await runFleetPrompt({
    providerId: 'xiaomi-mimo',
    prompt: 'audit orchestrator/src/',
    cliExecutor: async () => ({ ok: false, stdout: '', stderr: 'LOOP_GUARD: forbidden_subagent_spawn (actor)', exitCode: 125 }),
  });
  assert.equal(fleetRes.ok, false);
  assert.equal(fleetRes.errorCode, 'CLI_LOOP_GUARD');
});

test('T-582: ported fleet hotfixes enforce free WorkBuddy model, hardened CLI flags, and fleet-run --help', async () => {
  const { execFileSync } = await import('node:child_process');
  const wbInv = buildInspectorInvocation({ id: 'workbuddy', model: 'hy4.1-flash-paid' }, 'audit');
  const modelIdx = wbInv.args.indexOf('--model');
  assert.equal(wbInv.args[modelIdx + 1], 'hy4.1-flash');
  assert.ok(wbInv.args.includes('--strict-mcp-config'));
  assert.ok(wbInv.args.includes('--no-session-persistence'));

  const mimoInv = buildInspectorInvocation({ id: 'mimo', model: 'xiaomi/mimo-v2.6-flash' }, 'audit', { cwd: 'C:\\demo' });
  assert.ok(mimoInv.args.includes('--pure'));
  assert.ok(mimoInv.args.includes('--dir'));

  const dshInv = buildInspectorInvocation({ id: 'deepseek', model: 'deepseek-flash' }, 'audit-prompt');
  assert.equal(dshInv.args.at(-1), '-');
  assert.equal(dshInv.stdin, 'audit-prompt');
  assert.equal(dshInv.closeStdin, true);

  const qoderInv = buildInspectorInvocation({ id: 'qoder', model: 'MiniMax-M4' }, 'audit');
  assert.ok(qoderInv.args.includes('--strict-mcp-config'));
  assert.equal(qoderInv.closeStdin, true);

  const { fileURLToPath } = await import('node:url');
  const helpOut = execFileSync(process.execPath, [fileURLToPath(new URL('../scripts/fleet-run.mjs', import.meta.url)), '--help'], { encoding: 'utf8' });
  assert.match(helpOut, /strictly hy4\.1-flash free/);
});

test('T-598: openImprovementJournalStore refuses fallback to pluginRoot/cwd', () => {
  const prev = process.env.DF_CONTROL_DATA_DIR;
  const prevPluginData = process.env.PLUGIN_DATA;
  delete process.env.DF_CONTROL_DATA_DIR;
  delete process.env.PLUGIN_DATA;
  try {
    assert.throws(
      () => openImprovementJournalStore({ pluginRoot: '/tmp/plugin-should-not-write' }),
      /IJ_DATA_DIR_REQUIRED/,
    );
    assert.throws(
      () => openImprovementJournalStore({}),
      /IJ_DATA_DIR_REQUIRED/,
    );
  } finally {
    if (prev !== undefined) process.env.DF_CONTROL_DATA_DIR = prev;
    if (prevPluginData !== undefined) process.env.PLUGIN_DATA = prevPluginData;
  }
});

test('V5-0: openImprovementJournalStore forbids writing inside PLUGIN_ROOT or real plugin dir', async () => {
  const pluginRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const tmpFakePlugin = await fs.mkdtemp(path.join(os.tmpdir(), 'df-v50-fake-plugin-'));
  const tmpDataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'df-v50-valid-data-'));
  try {
    await fs.writeFile(path.join(tmpFakePlugin, 'mcp_config.json'), '{}', 'utf8');
    assert.throws(
      () => openImprovementJournalStore({ dataDir: pluginRoot, pluginRoot }),
      /IJ_PLUGIN_ROOT_FORBIDDEN/,
    );
    assert.throws(
      () => openImprovementJournalStore({ dataDir: path.join(pluginRoot, 'data'), pluginRoot }),
      /IJ_PLUGIN_ROOT_FORBIDDEN/,
    );
    assert.throws(
      () => openImprovementJournalStore({ dataDir: tmpFakePlugin, pluginRoot: tmpFakePlugin }),
      /IJ_PLUGIN_ROOT_FORBIDDEN/,
    );
    // S2-03 (IMP-0472): symlink/junction pointing into pluginRoot must also be rejected
    const junctionDir = path.join(path.dirname(tmpFakePlugin), `df-v50-junc-${process.pid}-${Date.now()}`);
    await fs.symlink(tmpFakePlugin, junctionDir, process.platform === 'win32' ? 'junction' : 'dir');
    try {
      assert.equal(isPathInsideDir(junctionDir, tmpFakePlugin), true);
      assert.equal(isPathInsideDir(path.join(junctionDir, 'sub'), tmpFakePlugin), true);
      assert.throws(
        () => openImprovementJournalStore({ dataDir: junctionDir, pluginRoot: tmpFakePlugin }),
        /IJ_PLUGIN_ROOT_FORBIDDEN/,
      );
      assert.throws(
        () => openImprovementJournalStore({ dataDir: path.join(junctionDir, 'sub'), pluginRoot: tmpFakePlugin }),
        /IJ_PLUGIN_ROOT_FORBIDDEN/,
      );
    } finally {
      await fs.rm(junctionDir, { recursive: true, force: true });
    }
    // S2-04 (IMP-0473): resolveWorkspaceRoots without dataDir honors DF_CONTROL_DATA_DIR and never falls back to pluginRoot
    const prevDataEnv = process.env.DF_CONTROL_DATA_DIR;
    const prevPluginDataEnv = process.env.PLUGIN_DATA;
    try {
      process.env.DF_CONTROL_DATA_DIR = tmpDataDir;
      delete process.env.PLUGIN_DATA;
      const envRoots = await resolveWorkspaceRoots({ pluginRoot });
      assert.equal(path.resolve(envRoots.dataDir), path.resolve(tmpDataDir));
      const envStore = openImprovementJournalStore(envRoots);
      envStore.close();

      delete process.env.DF_CONTROL_DATA_DIR;
      delete process.env.PLUGIN_DATA;
      const defaultRoots = await resolveWorkspaceRoots({ pluginRoot });
      assert.equal(isPathInsideDir(defaultRoots.dataDir, pluginRoot), false);
    } finally {
      if (prevDataEnv === undefined) delete process.env.DF_CONTROL_DATA_DIR;
      else process.env.DF_CONTROL_DATA_DIR = prevDataEnv;
      if (prevPluginDataEnv === undefined) delete process.env.PLUGIN_DATA;
      else process.env.PLUGIN_DATA = prevPluginDataEnv;
    }
    const store = openImprovementJournalStore({ dataDir: tmpDataDir, pluginRoot });
    try {
      const dbFile = path.join(tmpDataDir, 'improvement-journal.sqlite');
      assert.equal(path.resolve(store.dbPath), path.resolve(dbFile));
      assert.ok(fsSync.existsSync(dbFile));
      assert.equal(fsSync.existsSync(path.join(pluginRoot, 'improvement-journal.sqlite')), false);
      assert.equal(fsSync.existsSync(path.join(pluginRoot, 'data', 'improvement-journal.sqlite')), false);
    } finally {
      store.close();
    }
  } finally {
    await fs.rm(tmpFakePlugin, { recursive: true, force: true });
    await fs.rm(tmpDataDir, { recursive: true, force: true });
  }
});

test('T-615 IMM-08: improvement-journal invokes app_improvement_journal_action through ModuleRegistry.invokeTool with schema validation', async () => {
  const { ModuleRegistry } = await import('../src/modules/registry.mjs');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'df-imm08-ij-'));
  try {
    const reg = new ModuleRegistry([createImprovementJournalModule()]);
    const res = await reg.invokeTool('app_improvement_journal_action', { action: 'stats', projectId: 'v2:test' }, { roots: { dataDir: dir, v2Root: dir } });
    assert.equal(res.ok, true);
    await assert.rejects(
      () => reg.invokeTool('app_improvement_journal_action', { action: 'stats', __bogusKey: 1 }, { roots: { dataDir: dir, v2Root: dir } }),
      /INVALID_TOOL_ARGS/,
    );
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
