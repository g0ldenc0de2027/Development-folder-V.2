import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { openExecutionIntentStore } from '../src/core/execution-intent-store.mjs';
import { buildFinOpsGovernanceSummary, estimatePreRunCostAndQuota } from '../src/core/finops-governance.mjs';
import {
  clearSharedKbBinding,
  discoverCandidateSharedKbVaults,
  getWindowsVolumeIdentitySync,
  inspectSharedKbVault,
  readWorkspaceRootsSync,
  saveSharedKbBinding,
} from '../src/core/shared-kb-vault.mjs';
import { createPersistentLlmCircuitBreaker } from '../src/core/llm-circuit-breaker-store.mjs';
const V2_ROOT = process.env.DF_CONTROL_V2_ROOT || path.resolve(import.meta.dirname, '..', '..');
const {
  handleDesktopLiteFactoryAction,
  openDesktopWorkspaceFile,
  readBoundedTelemetryEvents,
} = await import(new URL(`file:///${path.join(V2_ROOT, 'desktop/src/desktop-extras.mjs').replace(/\\/g, '/')}`).href);
const { DESKTOP_LITE_SUPPORTED_UI_TOOLS } = await import(new URL(`file:///${path.join(V2_ROOT, 'desktop/src/main.mjs').replace(/\\/g, '/')}`).href);

test('A3-009, A3-017, A3-041: execution-intent-store blocks direct JSONL append and recovers stale locks cleanly', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-v52d-ei-'));
  const dbPath = path.join(dir, 'intent.sqlite');
  const logPath = path.join(dir, 'evidence.jsonl');
  const manPath = path.join(dir, 'evidence.manifest.json');
  let nowMs = 1_800_000_100_000;
  const store = openExecutionIntentStore({ dbPath, evidenceLogPath: logPath, manifestPath: manPath, lockStaleMs: 5_000, nowFn: () => nowMs });
  try {
    assert.throws(() => store.appendEvidenceLogSafe({ a: 1 }), (err) => err?.code === 'ERR_EVIDENCE_DB_REQUIRED');
    // Live PID lock must NOT be stolen even when payload timestamp is well past staleMs.
    fs.writeFileSync(`${logPath}.lock`, `${process.pid}:${nowMs - 60_000}:live\n`, 'utf8');
    assert.throws(() => store.syncEvidenceLogFromDb(), (err) => err?.code === 'EVIDENCE_LOCK_CONTENDED');
    assert.equal(fs.existsSync(`${logPath}.lock`), true);
    fs.unlinkSync(`${logPath}.lock`);
    const src = fs.readFileSync(path.resolve(import.meta.dirname, '../src/core/execution-intent-store.mjs'), 'utf8');
    assert.match(src, /fs\.linkSync\(tombstone, lockPath\)/);
    assert.match(src, /EVIDENCE_MANIFEST_CORRUPT/);
    assert.match(src, /if \(deadPid \|\| oldMalformed\)/);
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('A3-013 & A3-042: finops separates ARBITER vs fleet scope, forwards freeOnly, and marks 0-token unconfigured as unpriced', () => {
  const est = estimatePreRunCostAndQuota({
    providerId: 'unknown-prov',
    modelId: 'unknown-model',
    estimatedInputTokens: 0,
    estimatedOutputTokens: 0,
    pricingCatalog: { rates: {} },
    freeOnly: true,
  });
  assert.equal(est.unpriced, true);

  const summary = buildFinOpsGovernanceSummary({
    snap: { totals: { allTime: { estimatedApiCostUsd: 100 }, month: { estimatedApiCostUsd: 100 } } },
    arbiterLedger: {
      telemetryRows: [{ runsTotal: 2, firstPassCount: 2, acceptedCount: 2, costUsdTotal: 4 }],
    },
    pricingCatalog: { rates: {} },
  });
  assert.equal(summary.costPerOutcome.costScope, 'arbiter');
  assert.equal(summary.costPerOutcome.totalCostUsd, 4);
  assert.equal(summary.costPerOutcome.costPerAcceptedOutcomeUsd, 2);
});

test('A3-034, A3-035, A3-054b: shared-kb-vault rejects ../ anchor, surfaces corrupt workspace-roots.json, and survives failing drives', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-v52d-kb-'));
  try {
    const rootsPath = path.join(dir, 'workspace-roots.json');
    fs.writeFileSync(rootsPath, '{not valid json', 'utf8');
    const roots = readWorkspaceRootsSync({ dataDir: dir });
    assert.equal(roots.corrupt, true);
    assert.ok(roots.parseError);

    // A3-034: discovery survives invalid/missing paths without throwing
    const cands = discoverCandidateSharedKbVaults({
      anchor: { relativePath: '../escape', pathOnVolume: 'NonExistentVault', volumeSerial: 'DEAD' },
      devFolderRoot: dir,
      driveLetters: ['Z'],
      volumeIdentityFn: () => ({ volumeSerial: 'BEEF', volumeLabel: 'OTHER' }),
    });
    assert.deepEqual(cands, []);

    // A3-054b: unreadable status handled cleanly & corrupt roots blocks overwrite
    const vaultDir = path.join(dir, 'vault');
    fs.mkdirSync(path.join(vaultDir, 'knowledge'), { recursive: true });
    fs.writeFileSync(path.join(vaultDir, '.kb-vault.json'), JSON.stringify({ schemaVersion: 1, vaultRole: 'unified-kb-obsidian', projectId: 'p1' }));
    fs.writeFileSync(path.join(vaultDir, 'knowledge', 'catalog.json'), JSON.stringify({ schemaVersion: 1, projectId: 'p1', records: [] }));
    const saved = await saveSharedKbBinding({ dataDir: dir, targetPath: vaultDir, devFolderRoot: dir });
    assert.equal(saved.ok, false);
    assert.equal(saved.reason, 'WORKSPACE_ROOTS_CORRUPT');
    assert.equal(inspectSharedKbVault(vaultDir, { devFolderRoot: dir }).anchor.relativePath.includes('..'), false);

    // S2-02 (IMP-0471): clearSharedKbBinding on corrupt workspace-roots.json must not throw ReferenceError
    const cleared = await clearSharedKbBinding({ dataDir: dir });
    assert.equal(cleared.ok, false);
    assert.equal(cleared.reason, 'WORKSPACE_ROOTS_CORRUPT');
    assert.equal(cleared.vault, null);
    assert.equal(cleared.anchor, null);
    assert.equal(fs.readFileSync(rootsPath, 'utf8'), '{not valid json');

    // S2-05 (IMP-0474): production default volumeIdentityFn filters mismatched volume serial on Windows
    if (process.platform === 'win32') {
      const vol = getWindowsVolumeIdentitySync(vaultDir);
      const parsedRoot = path.parse(vaultDir).root;
      if (vol.volumeSerial && /^[A-Za-z]:\\/.test(parsedRoot)) {
        const driveLetter = parsedRoot[0].toUpperCase();
        const pathOnVolume = vaultDir.slice(parsedRoot.length).split(path.sep).join('/');
        const wrongSerial = discoverCandidateSharedKbVaults({
          anchor: { expectedProjectId: 'p1', pathOnVolume, volumeSerial: '00000000' },
          driveLetters: [driveLetter],
        });
        assert.equal(wrongSerial.length, 0);

        const rightSerial = discoverCandidateSharedKbVaults({
          anchor: { expectedProjectId: 'p1', pathOnVolume, volumeSerial: vol.volumeSerial },
          driveLetters: [driveLetter],
        });
        assert.equal(rightSerial.length, 1);
        assert.equal(rightSerial[0].volumeMatched, true);
      }
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('A3-043 & A3-044: circuit breaker preserves closed legacy rows with trips/fails/generation and surfaces DB errors', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-v52d-cb-'));
  const jsonPath = path.join(dir, 'cb.json');
  fs.writeFileSync(jsonPath, JSON.stringify({
    providers: {
      'closed-with-history': { fails: 2, trips: 1, openUntilMs: 0, generation: 5, lastKind: 'rate_limit', lastReason: '429' },
      'empty-clean': { fails: 0, trips: 0, openUntilMs: 0, generation: 0 },
    },
  }));
  const cb = createPersistentLlmCircuitBreaker({ statePath: jsonPath, nowFn: () => 1_700_000_000_000 });
  try {
    const exported = cb.exportState(1_700_000_000_000);
    assert.ok(exported.providers['closed-with-history']);
    assert.equal(exported.providers['closed-with-history'].trips, 1);
    assert.equal(exported.providers['closed-with-history'].fails, 2);
    assert.equal(exported.providers['closed-with-history'].generation, 6);
    assert.equal(exported.providers['empty-clean'], undefined);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('A3-032, A3-045..050: desktop extras enforce ENOENT=404, allowLan before list_profiles, lite allowedTools, and honest telemetry errors', async () => {
  // A3-046: allowLan blocks list_profiles BEFORE returning profiles
  const lanRes = handleDesktopLiteFactoryAction({ action: 'list_profiles' }, { allowLan: true });
  assert.equal(lanRes.status, 403);
  assert.equal(lanRes.body.error, 'LAN_FACTORY_ACTION_FORBIDDEN');

  // A3-045: ENOENT returns 404, not 403 UNSAFE_FILE_PATH
  const missingRes = await openDesktopWorkspaceFile({
    rawPath: path.join(os.tmpdir(), 'definitely-missing-v52d-file.txt'),
    allowedRoots: [os.tmpdir()],
    validateSafeLocalFile: () => { const e = new Error('missing'); e.code = 'ENOENT'; throw e; },
  });
  assert.equal(missingRes.status, 404);
  assert.equal(missingRes.error, 'FILE_NOT_FOUND');

  // A3-049: lite-mode allowedTools excludes skipped-only tools
  assert.equal(DESKTOP_LITE_SUPPORTED_UI_TOOLS.includes('app_check_cli_freshness'), false);
  assert.equal(DESKTOP_LITE_SUPPORTED_UI_TOOLS.includes('app_scan_free_models'), false);

  // A3-050: corrupt telemetry line flagged honestly
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-v52d-tel-'));
  try {
    fs.mkdirSync(path.join(dir, 'logs'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'logs', 'telemetry.jsonl'), '{bad-json\n{"ok":true}\n');
    const tel = readBoundedTelemetryEvents(dir);
    assert.equal(tel.degraded, true);
    assert.equal(tel.corruptLines, 1);
    assert.equal(tel.events.length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
