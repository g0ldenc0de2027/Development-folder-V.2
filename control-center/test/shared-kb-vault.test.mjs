import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  clearSharedKbBinding,
  discoverCandidateSharedKbVaults,
  inspectSharedKbVault,
  saveSharedKbBinding,
} from '../src/core/shared-kb-vault.mjs';
import { resolveWorkspaceRoots } from '../src/core/config-store.mjs';
import { createKnowledgeBaseModule } from '../src/modules/knowledge-base.mjs';
import { renderSharedKbGateModal, renderSharedKbLocationCard, shouldShowSharedKbGate } from '../src/ui/views/shared-kb-gate.mjs';

async function makeTempVault(rootDir, name, { projectId = '7c85d01f-3de1-4fe6-b090-960e41c20cf1', role = 'unified-kb-obsidian', withManifest = true, records = 3, withPolicyLock = true } = {}) {
  const dir = path.join(rootDir, name);
  await fs.mkdir(path.join(dir, 'knowledge'), { recursive: true });
  await fs.mkdir(path.join(dir, 'data', 'knowledge', 'inbox'), { recursive: true });
  if (withManifest) {
    await fs.writeFile(path.join(dir, '.kb-vault.json'), JSON.stringify({
      schemaVersion: 1,
      vaultRole: role,
      projectId,
      engineRepo: 'g0ldenc0de2027/Knowledge_Base',
    }), 'utf8');
  }
  const recs = Array.from({ length: records }, (_, i) => ({ id: `kb-${i + 1}`, status: 'accepted' }));
  await fs.writeFile(path.join(dir, 'knowledge', 'catalog.json'), JSON.stringify({
    schemaVersion: 2,
    records: recs,
  }), 'utf8');
  await fs.writeFile(path.join(dir, 'data', 'knowledge', 'inbox', 'pending-1.json'), '{"id":"pending-1"}', 'utf8');
  if (withPolicyLock) {
    await fs.mkdir(path.join(dir, 'rules'), { recursive: true });
    await fs.writeFile(path.join(dir, 'rules', 'policy-lock.json'), '{"version":"0.6.0","files":[]}', 'utf8');
  }
  return dir;
}

test('T-439: inspectSharedKbVault validates .kb-vault.json, catalog, inbox, policy-lock, and rejects invalid/mismatch', async (t) => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'df-shared-kb-'));
  t.after(() => fs.rm(tmp, { recursive: true, force: true }));

  const devRoot = path.join(tmp, 'dev');
  await fs.mkdir(devRoot, { recursive: true });

  const valid = await makeTempVault(devRoot, '0. OBSIDIAN', { records: 5 });
  const okRes = inspectSharedKbVault(valid, {
    expectedProjectId: '7c85d01f-3de1-4fe6-b090-960e41c20cf1',
    devFolderRoot: devRoot,
  });
  assert.equal(okRes.ok, true);
  assert.equal(okRes.status, 'connected');
  assert.equal(okRes.vault.recordsCount, 5);
  assert.equal(okRes.vault.inboxPendingCount, 1);
  assert.equal(okRes.vault.policyLockPresent, true);
  assert.equal(okRes.anchor.relativePath, '0. OBSIDIAN');

  const missing = inspectSharedKbVault(path.join(tmp, 'missing-drive'));
  assert.equal(missing.ok, false);
  assert.equal(missing.status, 'disconnected');
  assert.equal(missing.reason, 'CONFIGURED_KB_ROOT_MISSING');

  const noManifest = await makeTempVault(tmp, 'not-a-vault', { withManifest: false });
  const nmRes = inspectSharedKbVault(noManifest);
  assert.equal(nmRes.ok, false);
  assert.equal(nmRes.status, 'invalid');
  assert.equal(nmRes.reason, 'MISSING_VAULT_MANIFEST');

  const mismatch = await makeTempVault(tmp, 'other-vault', { projectId: 'other-id-9999' });
  const mmRes = inspectSharedKbVault(mismatch, { expectedProjectId: '7c85d01f-3de1-4fe6-b090-960e41c20cf1' });
  assert.equal(mmRes.ok, false);
  assert.equal(mmRes.status, 'vault_id_mismatch');
  assert.equal(mmRes.reason, 'VAULT_PROJECT_ID_MISMATCH');

  const cloudWarn = inspectSharedKbVault(path.join(tmp, 'OneDrive', 'KB'));
  assert.ok(cloudWarn.warnings.includes('CLOUD_SYNC_FOLDER_RISK'));
});

test('T-439: save/clear binding persists recentSharedKbs, discovers moved vault without auto-binding, and resolves via workspace-roots.json', async (t) => {
  const prevKbEnv = process.env.DF_CONTROL_KB_ROOT;
  delete process.env.DF_CONTROL_KB_ROOT;
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'df-shared-kb-bind-'));
  t.after(async () => {
    if (prevKbEnv === undefined) delete process.env.DF_CONTROL_KB_ROOT;
    else process.env.DF_CONTROL_KB_ROOT = prevKbEnv;
    await fs.rm(tmp, { recursive: true, force: true });
  });

  const dataDir = path.join(tmp, 'plugin-data');
  const devRoot = path.join(tmp, 'dev');
  await fs.mkdir(dataDir, { recursive: true });
  await fs.mkdir(devRoot, { recursive: true });

  const vaultA = await makeTempVault(devRoot, '0. OBSIDIAN', { records: 4 });
  const badDir = path.join(tmp, 'empty');
  await fs.mkdir(badDir, { recursive: true });

  const rejected = await saveSharedKbBinding({ dataDir, targetPath: badDir, devFolderRoot: devRoot });
  assert.equal(rejected.ok, false);
  assert.equal(rejected.reason, 'MISSING_VAULT_MANIFEST');

  const saved = await saveSharedKbBinding({
    dataDir,
    targetPath: vaultA,
    devFolderRoot: devRoot,
    preserveExistingRoots: { v2Root: tmp },
  });
  assert.equal(saved.ok, true);
  assert.equal(saved.recentSharedKbs.length, 1);

  const resolved = await resolveWorkspaceRoots({ pluginRoot: dataDir, dataDir });
  assert.equal(resolved.kbVaultStatus, 'connected');
  assert.equal(resolved.kbRoot, path.resolve(vaultA));
  assert.equal(resolved.kbVault.recordsCount, 4);

  const cleared = await clearSharedKbBinding({ dataDir });
  assert.equal(cleared.ok, true);
  assert.equal(cleared.recentSharedKbs.length, 1);

  const afterClear = await resolveWorkspaceRoots({ pluginRoot: dataDir, dataDir });
  assert.equal(afterClear.kbRoot, '');
  assert.equal(afterClear.kbVaultStatus, 'disconnected');
  assert.equal(afterClear.kbUnavailableReason, 'KB_ROOT_NOT_CONFIGURED');
  assert.equal(afterClear.kbCandidates.length, 1);
  assert.equal(afterClear.kbCandidates[0].path, path.resolve(vaultA));

  const cands = discoverCandidateSharedKbVaults({
    anchor: saved.anchor,
    devFolderRoot: devRoot,
    recent: cleared.recentSharedKbs,
    driveLetters: [],
  });
  assert.equal(cands.length, 1);
});

test('T-439: knowledge-base module blocks federated recall when disconnected and Shared KB Gate overlay toggles cleanly', async (t) => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'df-shared-kb-ui-'));
  t.after(() => fs.rm(tmp, { recursive: true, force: true }));

  const kbMod = createKnowledgeBaseModule();
  const actionTool = kbMod.tools.find((x) => x.name === 'app_kb_action');
  const ctx = {
    roots: {
      dataDir: tmp,
      pluginRoot: tmp,
      v2Root: tmp,
      kbRoot: '',
      kbStatus: 'unavailable',
      kbVaultStatus: 'disconnected',
      kbUnavailableReason: 'KB_ROOT_NOT_CONFIGURED',
      kbVault: null,
      sharedKbAnchor: null,
      recentSharedKbs: [],
      kbCandidates: [],
      devFolderRoot: tmp,
    },
    store: { appendOperatorAudit: async () => {} },
  };

  await assert.rejects(
    () => actionTool.handler({ action: 'recall', query: 'rules', includeShared: true }, ctx),
    /KB_SHARED_UNAVAILABLE/,
  );

  const sumDisconnected = await kbMod.getSummary(ctx);
  assert.equal(sumDisconnected.data.sharedKb.vaultStatus, 'disconnected');
  assert.equal(shouldShowSharedKbGate({ dashboard: { summaries: { 'knowledge-base': sumDisconnected.data } } }), true);
  assert.equal(shouldShowSharedKbGate({
    sharedKbDismissed: true,
    dashboard: { summaries: { 'knowledge-base': sumDisconnected.data } },
  }), false);

  const modalHtml = renderSharedKbGateModal({
    dashboard: { summaries: { 'knowledge-base': sumDisconnected.data } },
  });
  assert.match(modalHtml, /role="dialog"/);
  assert.match(modalHtml, /Продолжить без общей БЗ/);
  assert.match(modalHtml, /shared-kb-browse/);
  assert.match(modalHtml, /shared-kb-connect/);

  const vault = await makeTempVault(tmp, 'vault-ok', { records: 7 });
  const conn = await actionTool.handler({ action: 'vault_connect', path: vault }, ctx);
  assert.equal(conn.ok, true);
  assert.equal(ctx.roots.kbVaultStatus, 'connected');

  const sumConnected = await kbMod.getSummary(ctx);
  assert.equal(shouldShowSharedKbGate({ dashboard: { summaries: { 'knowledge-base': sumConnected.data } } }), false);
  const locHtml = renderSharedKbLocationCard(sumConnected.data.sharedKb);
  assert.match(locHtml, /Подключена/);
  assert.match(locHtml, /Сменить \/ Проверить/);
});
