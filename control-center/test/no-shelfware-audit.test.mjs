import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolveToolAuthClass } from '../src/core/tool-auth-policy.mjs';
import { createBackupHandoverModule } from '../src/modules/backup-handover.mjs';
import { createImprovementJournalModule } from '../src/modules/improvement-journal.mjs';
import { createSpecGateSecurityModule } from '../src/modules/spec-gate-security.mjs';
import { renderImprovementJournalView } from '../src/ui/views/improvement-journal-view.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CC_ROOT = path.resolve(HERE, '..');
const REPO_ROOT = process.env.DF_CONTROL_V2_ROOT ? path.resolve(process.env.DF_CONTROL_V2_ROOT) : path.resolve(CC_ROOT, '..');

async function withTempDir(fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'df-t537-sw-'));
  try {
    return await fn(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

test('verify-no-shelfware detects injected orphan module and dead UI data-action', async () => {
  const modUrl = pathToFileURL(path.join(REPO_ROOT, 'scripts', 'verify-no-shelfware.mjs')).href;
  const { scanNoShelfware } = await import(modUrl);

  await withTempDir(async (tmp) => {
    await fs.mkdir(path.join(tmp, 'control-center', 'src', 'server'), { recursive: true });
    await fs.mkdir(path.join(tmp, 'control-center', 'src', 'ui'), { recursive: true });
    await fs.mkdir(path.join(tmp, 'control-center', 'src', 'core'), { recursive: true });
    await fs.mkdir(path.join(tmp, 'scripts'), { recursive: true });
    await fs.writeFile(path.join(tmp, 'control-center', 'src', 'server', 'mcp-server.mjs'), "import '../core/live.mjs';\n");
    await fs.writeFile(path.join(tmp, 'control-center', 'src', 'core', 'live.mjs'), 'export const live = true;\n');
    await fs.writeFile(path.join(tmp, 'control-center', 'src', 'core', 'orphan-shelfware.mjs'), 'export const dead = true;\n');
    await fs.writeFile(path.join(tmp, 'control-center', 'src', 'ui', 'app.mjs'), '<button data-action="ghost-click">X</button>\n');
    await fs.writeFile(path.join(tmp, 'control-center', 'capabilities.json'), JSON.stringify({ modules: [] }));
    await fs.writeFile(path.join(tmp, 'scripts', 'install-control-center.ps1'), "Copy-Item 'src'\n");

    const report = scanNoShelfware(tmp, '');
    assert.equal(report.status, 'fail');
    assert.ok(report.regressions.some((r) => r.id === 'control-center/src/core/orphan-shelfware.mjs'));
    assert.ok(report.regressions.some((r) => r.id === 'ui-action:ghost-click'));
    assert.equal(report.totals.deadUiActions, 1);
  });
});

test('verify-no-shelfware v2 catches dead script islands, self-test-only calls, unwired tools, and baseline ceiling growth', async () => {
  const modUrl = pathToFileURL(path.join(REPO_ROOT, 'scripts', 'verify-no-shelfware.mjs')).href;
  const { scanNoShelfware } = await import(modUrl);

  await withTempDir(async (tmp) => {
    await fs.mkdir(path.join(tmp, 'control-center', 'src', 'server'), { recursive: true });
    await fs.mkdir(path.join(tmp, 'control-center', 'src', 'modules'), { recursive: true });
    await fs.mkdir(path.join(tmp, 'control-center', 'src', 'ui'), { recursive: true });
    await fs.mkdir(path.join(tmp, 'scripts'), { recursive: true });
    await fs.writeFile(path.join(tmp, 'control-center', 'src', 'server', 'mcp-server.mjs'), "import '../modules/demo.mjs';\n");
    await fs.writeFile(path.join(tmp, 'control-center', 'src', 'modules', 'demo.mjs'), "export const t = { name: 'app_ghost_tool' };\n");
    await fs.writeFile(path.join(tmp, 'control-center', 'src', 'ui', 'app.mjs'), 'export const ok = true;\n');
    await fs.writeFile(path.join(tmp, 'control-center', 'capabilities.json'), JSON.stringify({ modules: [], modelOnlyTools: [] }));
    await fs.writeFile(path.join(tmp, 'scripts', 'install-control-center.ps1'), "Copy-Item 'src'\n");
    await fs.writeFile(path.join(tmp, 'scripts', 'quality-gate.ps1'), "node scripts/only-selftest.mjs --self-test\n");
    await fs.writeFile(path.join(tmp, 'scripts', 'only-selftest.mjs'), '// self-test only\n');
    await fs.writeFile(path.join(tmp, 'scripts', 'island-a.mjs'), "import './island-b.mjs';\n");
    await fs.writeFile(path.join(tmp, 'scripts', 'island-b.mjs'), "import './island-a.mjs';\n");
    const baseFile = path.join(tmp, 'baseline.json');
    await fs.writeFile(baseFile, JSON.stringify({ maxAllowedUnwired: 1, allowedUnwired: ['scripts/island-a.mjs', 'scripts/island-b.mjs'] }));

    const report = scanNoShelfware(tmp, baseFile);
    assert.equal(report.status, 'fail');
    assert.ok(report.regressions.some((r) => r.id === 'scripts/only-selftest.mjs'));
    assert.ok(report.regressions.some((r) => r.id === 'tool-undocumented:app_ghost_tool'));
    assert.ok(report.regressions.some((r) => r.id === 'tool-unwired:app_ghost_tool'));
    assert.ok(report.regressions.some((r) => r.id === 'baseline-ceiling-exceeded:2>1'));

    // Without baseline, dead island scripts must both be flagged as unwired
    const noBase = scanNoShelfware(tmp, '');
    assert.ok(noBase.regressions.some((r) => r.id === 'scripts/island-a.mjs'));
    assert.ok(noBase.regressions.some((r) => r.id === 'scripts/island-b.mjs'));
  });
});

test('real repo passes No-Shelfware ratchet and wires evidence-read-model + cross-ide-worktree-reader', async () => {
  const modUrl = pathToFileURL(path.join(REPO_ROOT, 'scripts', 'verify-no-shelfware.mjs')).href;
  const { scanNoShelfware } = await import(modUrl);
  const report = scanNoShelfware(REPO_ROOT, path.join(REPO_ROOT, 'config', 'shelfware-baseline.json'));
  assert.equal(report.status, 'pass');
  assert.equal(report.totals.unwired, 0);
  assert.equal(report.totals.deadUiActions, 0);
  assert.equal(report.totals.unwiredTools, 0);
  assert.equal(report.ratchetSuggestions.length, 0);
  assert.equal(report.bySubsystem['control-center']?.unwired ?? 0, 0);
  assert.equal(report.bySubsystem['control-center-tools']?.unwired ?? 0, 0);

  // T-546 absolute zero shelfware ratchet lock: baseline ceiling is permanently 0
  const baselineJson = JSON.parse(await fs.readFile(path.join(REPO_ROOT, 'config', 'shelfware-baseline.json'), 'utf8'));
  assert.equal(baselineJson.maxAllowedUnwired, 0, `Expected maxAllowedUnwired === 0, got ${baselineJson.maxAllowedUnwired}`);
  assert.equal(report.totals.sleeping, 0, `Expected 0 sleeping items, got ${report.totals.sleeping}`);
  assert.equal(report.totals.live, report.totals.scanned);

  // T-545 arbiter-bridge guardsSummary degrades safely without orchestrator/
  const { readArbiterLedgerSnapshot } = await import('../src/core/arbiter-bridge.mjs');
  const missingSnap = await readArbiterLedgerSnapshot(path.join(CC_ROOT, 'nonexistent-root-t545'));
  assert.deepEqual(missingSnap.guardsSummary, { available: false });

  const specMod = createSpecGateSecurityModule();
  const specSum = await specMod.getSummary({ roots: { v2Root: REPO_ROOT } });
  assert.ok(specSum.data.evidenceReadModel && typeof specSum.data.evidenceReadModel === 'object');

  const bakMod = createBackupHandoverModule();
  const bakSum = await bakMod.getSummary({ roots: { v2Root: REPO_ROOT, devFolderRoot: REPO_ROOT } });
  assert.equal(bakSum.data.crossIdeReaderAvailable, true);
});

test('Improvement Journal exposes audit_shelfware and seeds deduplicated shelfware findings', async () => {
  assert.equal(resolveToolAuthClass('app_improvement_journal_action', { action: 'audit_shelfware' }).authClass, 'authenticated-write');
  assert.equal(resolveToolAuthClass('app_improvement_journal_action', { action: 'seed_shelfware_findings' }).authClass, 'authenticated-write');

  await withTempDir(async (tmp) => {
    const mod = createImprovementJournalModule();
    const handler = mod.tools[0].handler;
    const ctx = {
      roots: { dataDir: tmp, v2Root: REPO_ROOT, kbRoot: '', kbVaultStatus: 'disconnected' },
      store: { async appendOperatorAudit() { return true; } },
    };

    const audit = await handler({ action: 'audit_shelfware' }, ctx);
    assert.equal(audit.ok, true);
    assert.equal(audit.status, 'pass');

    const firstSeed = await handler({ action: 'seed_shelfware_findings' }, ctx);
    assert.equal(firstSeed.ok, true);
    assert.equal(firstSeed.createdCount, 0);
    assert.equal(firstSeed.seededCount, 0);

    const secondSeed = await handler({ action: 'seed_shelfware_findings' }, ctx);
    assert.equal(secondSeed.ok, true);
    assert.equal(secondSeed.createdCount, 0);
    assert.equal(secondSeed.deduplicatedCount, 0);
    assert.equal(secondSeed.autoClosedCount, 0);

    // Real synthetic fixture with an unwired module proves seeding & deduplication (not vacuous 0/0!)
    const synRoot = path.join(tmp, 'syn-repo');
    await fs.mkdir(path.join(synRoot, 'control-center', 'src', 'core'), { recursive: true });
    await fs.mkdir(path.join(synRoot, 'control-center', 'src', 'server'), { recursive: true });
    await fs.mkdir(path.join(synRoot, 'control-center', 'src', 'ui'), { recursive: true });
    await fs.mkdir(path.join(synRoot, 'scripts', 'lib'), { recursive: true });
    await fs.mkdir(path.join(synRoot, 'config'), { recursive: true });
    await fs.copyFile(path.join(REPO_ROOT, 'scripts', 'verify-no-shelfware.mjs'), path.join(synRoot, 'scripts', 'verify-no-shelfware.mjs'));
    await fs.copyFile(path.join(REPO_ROOT, 'scripts', 'lib', 'gate-utils.mjs'), path.join(synRoot, 'scripts', 'lib', 'gate-utils.mjs'));
    await fs.copyFile(path.join(REPO_ROOT, 'scripts', 'lib', 'dom-contract.mjs'), path.join(synRoot, 'scripts', 'lib', 'dom-contract.mjs'));
    await fs.copyFile(path.join(REPO_ROOT, 'scripts', 'lib', 'esm-export-graph.mjs'), path.join(synRoot, 'scripts', 'lib', 'esm-export-graph.mjs'));
    await fs.writeFile(path.join(synRoot, 'control-center', 'src', 'server', 'mcp-server.mjs'), "export const ok = true;\n", 'utf8');
    await fs.writeFile(path.join(synRoot, 'control-center', 'src', 'core', 'orphan-demo.mjs'), "export const dead = 1;\n", 'utf8');
    await fs.writeFile(path.join(synRoot, 'control-center', 'src', 'ui', 'app.mjs'), "export const ui = true;\n", 'utf8');
    await fs.writeFile(path.join(synRoot, 'control-center', 'capabilities.json'), '{"modules":[]}\n', 'utf8');
    await fs.writeFile(path.join(synRoot, 'config', 'shelfware-baseline.json'), '{"maxAllowedUnwired":0,"allowedUnwired":[]}\n', 'utf8');
    const synCtx = {
      roots: { dataDir: path.join(tmp, 'syn-data'), v2Root: synRoot, kbRoot: '', kbVaultStatus: 'disconnected' },
      store: { async appendOperatorAudit() { return true; } },
    };
    const synSeed1 = await handler({ action: 'seed_shelfware_findings' }, synCtx);
    assert.equal(synSeed1.ok, true);
    assert.ok(synSeed1.createdCount >= 1, `Expected >=1 created finding on synthetic orphan repo, got ${synSeed1.createdCount}`);
    const synSeed2 = await handler({ action: 'seed_shelfware_findings' }, synCtx);
    assert.equal(synSeed2.ok, true);
    assert.equal(synSeed2.createdCount, 0);
    assert.ok(synSeed2.deduplicatedCount >= 1, `Expected >=1 deduplicated finding on second run, got ${synSeed2.deduplicatedCount}`);

    // T-548: stale open shelfware_audit finding is auto-closed when sleeping=0 & unwired=0
    const stale = await handler({
      action: 'add_finding',
      title: 'Спящий модуль (baseline): scripts/old-wired.mjs',
      description: 'Legacy baseline entry',
      category: 'shelfware',
      severity: 'P2',
      filePaths: ['scripts/old-wired.mjs'],
      sourceKind: 'shelfware_audit',
    }, ctx);
    assert.equal(stale.ok, true);
    const reconciled = await handler({ action: 'seed_shelfware_findings' }, ctx);
    assert.equal(reconciled.ok, true);
    assert.equal(reconciled.autoClosedCount, 1);
    const staleAfter = await handler({ action: 'get', id: stale.item.id }, ctx);
    assert.equal(staleAfter.item.status, 'fixed');

    const html = renderImprovementJournalView(
      { summaries: { 'improvement-journal': { stats: { total: 0, fastFixed: 0, awaitingDecision: 0, inspectionsCount: 0, byKbTier: {}, projects: [] }, items: [] } } },
      { impJournal: { shelfwareSummary: audit } },
    );
    assert.equal(html.includes('imp-run-shelfware'), true);
    assert.equal(html.includes('imp-seed-shelfware'), true);
    assert.equal(html.includes('No-Shelfware:'), true);
    assert.equal(html.includes('style='), false);
  });
});

test('verify-no-shelfware Wire 8 catches zero-call typeof-only core modules and dead named imports', async () => {
  const modUrl = pathToFileURL(path.join(REPO_ROOT, 'scripts', 'verify-no-shelfware.mjs')).href;
  const { scanNoShelfware } = await import(modUrl);

  await withTempDir(async (tmp) => {
    await fs.mkdir(path.join(tmp, 'control-center', 'src', 'server'), { recursive: true });
    await fs.mkdir(path.join(tmp, 'control-center', 'src', 'modules'), { recursive: true });
    await fs.mkdir(path.join(tmp, 'control-center', 'src', 'core'), { recursive: true });
    await fs.mkdir(path.join(tmp, 'control-center', 'src', 'ui'), { recursive: true });
    await fs.mkdir(path.join(tmp, 'scripts'), { recursive: true });
    await fs.writeFile(path.join(tmp, 'control-center', 'capabilities.json'), JSON.stringify({ modules: [], modelOnlyTools: [] }));
    await fs.writeFile(path.join(tmp, 'scripts', 'install-control-center.ps1'), "Copy-Item 'src'\n");
    await fs.writeFile(path.join(tmp, 'control-center', 'src', 'ui', 'app.mjs'), 'export const ok = true;\n');
    await fs.writeFile(path.join(tmp, 'control-center', 'src', 'server', 'mcp-server.mjs'), "import '../modules/demo.mjs';\n");
    await fs.writeFile(path.join(tmp, 'control-center', 'src', 'core', 'live.mjs'), 'export function realHelper() { return 1; }\nexport function unusedHelper() { return 2; }\n');
    await fs.writeFile(path.join(tmp, 'control-center', 'src', 'core', 'fake-wave.mjs'), 'export function buildFakeDiag() { return {}; }\n');
    await fs.writeFile(
      path.join(tmp, 'control-center', 'src', 'modules', 'demo.mjs'),
      "import { realHelper, unusedHelper } from '../core/live.mjs';\nimport { buildFakeDiag } from '../core/fake-wave.mjs';\nexport const ready = typeof buildFakeDiag === 'function' ? realHelper() : 0;\n",
    );

    const red = scanNoShelfware(tmp, '');
    assert.equal(red.status, 'fail');
    assert.ok(red.totals.semanticUnwired >= 3, `Expected >=3 semanticUnwired, got ${red.totals.semanticUnwired}`);
    assert.ok(red.regressions.some((r) => r.id === 'semantic-unwired:control-center/src/core/fake-wave.mjs'));
    assert.ok(red.regressions.some((r) => r.id === 'dead-import:control-center/src/modules/demo.mjs:buildFakeDiag'));
    assert.ok(red.regressions.some((r) => r.id === 'dead-import:control-center/src/modules/demo.mjs:unusedHelper'));

    // Green: remove unusedHelper and actually call buildFakeDiag()
    await fs.writeFile(
      path.join(tmp, 'control-center', 'src', 'modules', 'demo.mjs'),
      "import '../core/side-effect.mjs';\nexport const ready = { v: realHelper(), diag: buildFakeDiag() };\nimport { realHelper } from '../core/live.mjs';\nimport { buildFakeDiag } from '../core/fake-wave.mjs';\n",
    );
    await fs.writeFile(path.join(tmp, 'control-center', 'src', 'core', 'side-effect.mjs'), 'globalThis.__t597SideEffect = true;\n');
    const green = scanNoShelfware(tmp, '');
    assert.equal(green.status, 'pass');
    assert.equal(green.totals.semanticUnwired, 0);
  });
});
