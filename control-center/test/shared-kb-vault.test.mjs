import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  SHARED_KB_ALLOWED_CLASSIFICATIONS,
  SHARED_KB_ALLOWED_STATUSES,
  clearSharedKbBinding,
  discoverCandidateSharedKbVaults,
  inspectSharedKbVault,
  saveSharedKbBinding,
} from '../src/core/shared-kb-vault.mjs';
import { resolveWorkspaceRoots } from '../src/core/config-store.mjs';
import { createKnowledgeBaseModule } from '../src/modules/knowledge-base.mjs';
import { ModuleRegistry } from '../src/modules/registry.mjs';
import { renderSharedKbGateModal, renderSharedKbInboxCard, renderSharedKbLocationCard, shouldShowSharedKbGate } from '../src/ui/views/shared-kb-gate.mjs';
import { renderLocalKbSecondBrainPanel } from '../src/ui/views/local-kb-brain.mjs';
import { resolveToolAuthClass } from '../src/core/tool-auth-policy.mjs';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { listSharedKbInboxItems, listSharedKbInboxPage, recoverStaleInboxClaims, runSharedKbRebind, triageSharedKbInboxItem } from '../src/core/shared-kb-inbox.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = process.env.DF_CONTROL_V2_ROOT
  ? path.resolve(process.env.DF_CONTROL_V2_ROOT)
  : path.resolve(HERE, '../..');
const { assertAriaValid, assertHasControl, assertNoRawScriptOrHandler } = await import(
  pathToFileURL(path.join(REPO_ROOT, 'scripts', 'lib', 'dom-contract.mjs')).href
);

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
    projectId,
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
  assert.equal(String(saved.anchor.volumeLabel || '').includes('\uFFFD'), false);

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

test('T-440: Shared KB inbox triage handles accept/reject, mismatched filename/id, invalid inputs, and UI/module wiring', async (t) => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'df-shared-kb-inbox-'));
  t.after(() => fs.rm(tmp, { recursive: true, force: true }));

  const vault = await makeTempVault(tmp, 'vault-inbox', { records: 2 });
  const inboxDir = path.join(vault, 'data', 'knowledge', 'inbox');
  // Replace default stub with realistic inbox files (one where filename != internal id)
  await fs.unlink(path.join(inboxDir, 'pending-1.json'));
  await fs.writeFile(path.join(inboxDir, 'long-file-name-20261219.json'), JSON.stringify({
    id: 'prop-accept-1',
    title: 'Decision A',
    kind: 'promotion-proposal',
    status: 'draft',
    author: 'owner',
    createdAt: '2026-12-19T10:00:00Z',
    text: 'Useful architecture note.',
  }), 'utf8');
  await fs.writeFile(path.join(inboxDir, 'prop-reject-2.json'), JSON.stringify({
    id: 'prop-reject-2',
    title: 'Test artifact',
    kind: 'draft',
    status: 'pending',
    author: 'test',
    createdAt: '2026-12-19T09:00:00Z',
    text: 'Noise to reject.',
  }), 'utf8');

  const listed = await listSharedKbInboxItems(vault);
  assert.equal(listed.length, 2);
  assert.equal(listed[0].id, 'prop-accept-1');

  await assert.rejects(() => triageSharedKbInboxItem({ kbRoot: vault, id: '../escape', decision: 'accept' }), /INVALID_INBOX_ITEM_ID/);
  await assert.rejects(() => triageSharedKbInboxItem({ kbRoot: vault, id: 'prop-accept-1', decision: 'delete' }), /INVALID_INBOX_DECISION/);
  await assert.rejects(() => runSharedKbRebind(vault), /REBIND_SCRIPT_NOT_FOUND/);

  await fs.mkdir(path.join(vault, 'scripts'), { recursive: true });
  await fs.writeFile(path.join(vault, 'scripts', 'rebind-vault.ps1'), '# stub\n', 'utf8');

  const kbMod = createKnowledgeBaseModule();
  const actionTool = kbMod.tools.find((x) => x.name === 'app_kb_action');
  const ctx = {
    roots: {
      dataDir: tmp,
      pluginRoot: tmp,
      v2Root: tmp,
      kbRoot: vault,
      kbStatus: 'connected',
      kbVaultStatus: 'connected',
      kbUnavailableReason: '',
      kbVault: { projectId: '7c85d01f-3de1-4fe6-b090-960e41c20cf1', schemaVersion: 2, recordsCount: 2, inboxPendingCount: 2, rebindScriptPresent: true },
      sharedKbAnchor: null,
      recentSharedKbs: [],
      kbCandidates: [],
      devFolderRoot: tmp,
    },
    store: { appendOperatorAudit: async () => {} },
  };

  const sumBefore = await kbMod.getSummary(ctx);
  assert.equal(sumBefore.data.sharedKb.inboxPendingCount, 2);
  const locWithRebind = renderSharedKbLocationCard(sumBefore.data.sharedKb);
  assert.match(locWithRebind, /shared-kb-rebind/);
  const inboxHtml = renderSharedKbInboxCard(sumBefore.data.sharedKb);
  assert.match(inboxHtml, /Decision A/);
  assert.match(inboxHtml, /data-decision="accept"/);
  assert.match(inboxHtml, /data-decision="reject"/);

  const acc = await actionTool.handler({ action: 'inbox_triage', id: 'prop-accept-1', decision: 'accept' }, ctx);
  assert.equal(acc.ok, true);
  assert.equal(acc.status, 'accepted');
  assert.equal(acc.inboxPendingCount, 1);

  const rej = await actionTool.handler({ action: 'inbox_triage', id: 'prop-reject-2', decision: 'reject', reason: 'test noise' }, ctx);
  assert.equal(rej.ok, true);
  assert.equal(rej.status, 'rejected');
  assert.equal(rej.inboxPendingCount, 0);

  const sumAfter = await kbMod.getSummary(ctx);
  assert.equal(sumAfter.data.sharedKb.inboxPendingCount, 0);
  assert.equal(sumAfter.data.sharedKb.inboxItems.length, 0);
  const emptyHtml = renderSharedKbInboxCard(sumAfter.data.sharedKb);
  assert.match(emptyHtml, /Очередь входящих черновиков пуста/);

  // Verify archived files exist in _triaged/accepted and _triaged/rejected
  const accFile = JSON.parse(await fs.readFile(path.join(inboxDir, '_triaged', 'accepted', 'long-file-name-20261219.json'), 'utf8'));
  const rejFile = JSON.parse(await fs.readFile(path.join(inboxDir, '_triaged', 'rejected', 'prop-reject-2.json'), 'utf8'));
  assert.equal(accFile.status, 'accepted');
  assert.equal(rejFile.status, 'rejected');
  assert.equal(rejFile.triageReason, 'test noise');
});

test('T-442: knowledge-base promote validates recordId and requires connected shared KB', async (t) => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'df-kb-promote-'));
  t.after(() => fs.rm(tmp, { recursive: true, force: true }));

  const kbMod = createKnowledgeBaseModule();
  const actionTool = kbMod.tools.find((x) => x.name === 'app_kb_action');
  const ctx = {
    roots: { dataDir: tmp, pluginRoot: tmp, v2Root: tmp, kbRoot: '', kbVaultStatus: 'disconnected' },
    store: { appendOperatorAudit: async () => {} },
  };
  await assert.rejects(() => actionTool.handler({ action: 'promote', recordId: '../bad' }, ctx), /INVALID_PROMOTE_RECORD_ID/);
  await assert.rejects(() => actionTool.handler({ action: 'promote', recordId: 'valid-rec-1' }, ctx), /KB_SHARED_UNAVAILABLE/);
});

test('T-444: registry enforces _appToken auth and confirmAction on mutating/exec app_kb_action subactions', async () => {
  const kbMod = createKnowledgeBaseModule();
  const registry = new ModuleRegistry([kbMod]);
  const ctx = {
    roots: { dataDir: '', pluginRoot: '', v2Root: '', kbRoot: '', kbVaultStatus: 'disconnected' },
    store: { appendOperatorAudit: async () => {} },
    sessionToken: 'secret-token-value',
  };
  for (const act of ['vault_rebind', 'vault_connect', 'vault_disconnect', 'inbox_triage', 'vault_pick_folder']) {
    await assert.rejects(
      () => registry.invokeTool('app_kb_action', { action: act }, ctx),
      /WRITE_ACTION_UNAUTHORIZED/,
    );
  }
  await assert.rejects(
    () => registry.invokeTool('app_kb_action', { action: 'promote', recordId: 'r1', dryRun: false }, ctx),
    /WRITE_ACTION_UNAUTHORIZED/,
  );
  await assert.rejects(
    () => registry.invokeTool('app_kb_action', { action: 'vault_rebind', _appToken: 'secret-token-value' }, ctx),
    /CONFIRMATION_REQUIRED/,
  );
  await assert.rejects(
    () => registry.invokeTool('app_kb_action', { action: 'vault_disconnect', _appToken: 'secret-token-value' }, ctx),
    /CONFIRMATION_REQUIRED/,
  );
  await assert.rejects(
    () => registry.invokeTool('app_kb_action', { action: 'promote', recordId: 'r1', dryRun: false, _appToken: 'secret-token-value' }, ctx),
    /CONFIRMATION_REQUIRED/,
  );
});

test('Audit A3 Wave D (T-454) K02: inspectSharedKbVault rejects mismatched/missing catalog.projectId and unsupported schema', async (t) => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'df-shared-kb-k02-'));
  t.after(() => fs.rm(tmp, { recursive: true, force: true }));

  const mismatchDir = await makeTempVault(tmp, 'cat-mismatch', { projectId: 'demoA' });
  await fs.writeFile(path.join(mismatchDir, 'knowledge', 'catalog.json'), JSON.stringify({
    schemaVersion: 2,
    projectId: 'demoB',
    records: [],
  }), 'utf8');
  const mmRes = inspectSharedKbVault(mismatchDir);
  assert.equal(mmRes.ok, false);
  assert.equal(mmRes.status, 'vault_id_mismatch');
  assert.equal(mmRes.reason, 'CATALOG_PROJECT_ID_MISMATCH');

  const noIdDir = await makeTempVault(tmp, 'cat-noid', { projectId: 'demoA' });
  await fs.writeFile(path.join(noIdDir, 'knowledge', 'catalog.json'), JSON.stringify({
    schemaVersion: 2,
    records: [],
  }), 'utf8');
  const noIdRes = inspectSharedKbVault(noIdDir);
  assert.equal(noIdRes.ok, false);
  assert.equal(noIdRes.reason, 'CATALOG_PROJECT_ID_MISMATCH');

  const futureDir = await makeTempVault(tmp, 'cat-v99', { projectId: 'demoA' });
  await fs.writeFile(path.join(futureDir, 'knowledge', 'catalog.json'), JSON.stringify({
    schemaVersion: 99,
    projectId: 'demoA',
    records: [],
  }), 'utf8');
  const futRes = inspectSharedKbVault(futureDir);
  assert.equal(futRes.ok, false);
  assert.equal(futRes.reason, 'UNSUPPORTED_VAULT_SCHEMA');
});

test('T-452 recovery after decision close publishes one archive for the same event', async (t) => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'df-k03-close-'));
  t.after(() => fs.rm(tmp, { recursive: true, force: true }));
  const vault = await makeTempVault(tmp, 'race-vault', { records: 1 });
  const inbox = path.join(vault, 'data', 'knowledge', 'inbox');
  const item = JSON.parse(await fs.readFile(path.join(inbox, 'pending-1.json'), 'utf8'));
  const original = fs.open;
  let repaired = 0;
  t.mock.method(fs, 'open', async (...args) => {
    const handle = await original(...args);
    if (args[1] === 'wx' && path.basename(path.dirname(args[0])) === '_decisions') {
      const close = handle.close.bind(handle);
      handle.close = async () => {
        await close();
        repaired += (await recoverStaleInboxClaims(vault)).finalized;
      };
    }
    return handle;
  });
  await triageSharedKbInboxItem({kbRoot:vault,id:item.id,decision:'accept'});
  assert.equal(repaired, 1);
  const dir = path.join(inbox, '_triaged', 'accepted');
  assert.deepEqual(await fs.readdir(dir), ['pending-1.json']);
  const archive = JSON.parse(await fs.readFile(path.join(dir, 'pending-1.json'), 'utf8'));
  const decision = JSON.parse(await fs.readFile(path.join(inbox, '_triaged', '_decisions', item.id+'.json'), 'utf8'));
  assert.equal(archive.triageEventId, decision.eventId);
});

test('K03: recovery cannot steal a fresh claim on an old draft', async (t) => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'df-k03-old-'));
  t.after(() => fs.rm(tmp, { recursive: true, force: true }));
  const vault = await makeTempVault(tmp, 'claim-vault', { records: 1 });
  const inbox = path.join(vault, 'data', 'knowledge', 'inbox');
  const src = path.join(inbox, 'pending-1.json');
  const old = new Date(Date.now() - 86400000);
  await fs.utimes(src, old, old);
  const rename = fs.rename;
  let recovery;
  t.mock.method(fs, 'rename', async (from, to) => {
    await rename(from, to);
    if (from === src) recovery = await recoverStaleInboxClaims(vault);
  });
  const result = await triageSharedKbInboxItem({ kbRoot: vault, id: 'pending-1', decision: 'accept' });
  assert.deepEqual(recovery, { recovered: 0, finalized: 0 });
  assert.equal(result.status, 'accepted');
  assert.deepEqual(await fs.readdir(path.join(inbox, '_claiming')), []);
  await assert.rejects(fs.stat(src), { code: 'ENOENT' });
});

test('K03: recovery followed by another winner resolves a lost claim to 409', async (t) => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'df-k03-winner-'));
  t.after(() => fs.rm(tmp, { recursive: true, force: true }));
  const vault = await makeTempVault(tmp, 'resume-vault', { records: 1 });
  const inbox = path.join(vault, 'data', 'knowledge', 'inbox');
  const src = path.join(inbox, 'pending-1.json');
  const rename = fs.rename;
  const item = { kbRoot: vault, id: 'pending-1' };
  let interrupted = false;
  t.mock.method(fs, 'rename', async (from, to) => {
    await rename(from, to);
    if (from !== src || interrupted) return;
    interrupted = true;
    const old = new Date(Date.now() - 86400000);
    await fs.utimes(path.dirname(to), old, old);
    assert.equal((await recoverStaleInboxClaims(vault)).recovered, 1);
    await triageSharedKbInboxItem({ ...item, decision: 'reject' });
  });
  await assert.rejects(triageSharedKbInboxItem({ ...item, decision: 'accept' }),
    err => err.code === 'INBOX_TRIAGE_CONFLICT' && err.statusCode === 409);
  assert.equal((await triageSharedKbInboxItem({ ...item, decision: 'reject' })).idempotent, true);
  assert.deepEqual(await fs.readdir(path.join(inbox, '_claiming')), []);
  const journal = await fs.readFile(path.join(inbox, '_triaged', 'triage-journal.jsonl'), 'utf8');
  assert.equal(JSON.parse(journal).decision, 'reject');
});

test('Audit A3 Wave D (T-454) K03: 100 two-process races yield 1 outcome, idempotency, 409 conflict, and crash recovery', async (t) => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'df-shared-kb-k03-'));
  t.after(() => fs.rm(tmp, { recursive: true, force: true }));

  const vault = await makeTempVault(tmp, 'race-vault', { records: 1 });
  const inboxDir = path.join(vault, 'data', 'knowledge', 'inbox');
  await fs.unlink(path.join(inboxDir, 'pending-1.json'));

  const inboxModUrl = pathToFileURL(path.resolve('src/core/shared-kb-inbox.mjs')).href;
  const workerScript = `
    import { triageSharedKbInboxItem } from ${JSON.stringify(inboxModUrl)};
    const [kbRoot, id, decision] = process.argv.slice(2);
    try {
      const res = await triageSharedKbInboxItem({ kbRoot, id, decision });
      console.log(JSON.stringify({ ok: true, res }));
    } catch (err) {
      console.log(JSON.stringify({ ok: false, code: err.code || '', message: err.message }));
    }
  `;
  const workerPath = path.join(tmp, 'race-worker.mjs');
  await fs.writeFile(workerPath, workerScript, 'utf8');

  const runWorker = (id, decision) => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [workerPath, vault, id, decision], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0) return reject(new Error(`worker exit ${code}: ${err}`));
      resolve(JSON.parse(out.trim()));
    });
  });

  // 100 parallel 2-process races
  for (let i = 0; i < 100; i++) {
    const id = `race-${String(i).padStart(3, '0')}`;
    await fs.writeFile(path.join(inboxDir, `${id}.json`), JSON.stringify({ id, title: id, status: 'draft' }), 'utf8');
    const [r1, r2] = await Promise.all([
      runWorker(id, i % 2 === 0 ? 'accept' : 'reject'),
      runWorker(id, i % 2 === 0 ? 'reject' : 'accept'),
    ]);
    const oks = [r1, r2].filter((r) => r.ok);
    const conflicts = [r1, r2].filter((r) => !r.ok);
    assert.equal(oks.length, 1, `iteration ${i}: expected 1 winner, got ${JSON.stringify([r1, r2])}`);
    assert.equal(conflicts.length, 1, `iteration ${i}: expected 1 conflict, got ${JSON.stringify([r1, r2])}`);
    assert.equal(conflicts[0].code, 'INBOX_TRIAGE_CONFLICT', `iteration ${i}: ${JSON.stringify(conflicts[0])}`);
  }

  const accFiles = (await fs.readdir(path.join(inboxDir, '_triaged', 'accepted'))).filter((f) => f.endsWith('.json'));
  const rejFiles = (await fs.readdir(path.join(inboxDir, '_triaged', 'rejected'))).filter((f) => f.endsWith('.json'));
  const allArchived = [...accFiles, ...rejFiles];
  assert.equal(allArchived.length, 100);
  assert.equal(new Set(allArchived).size, 100, 'No item may appear in both accepted and rejected');

  const journalLines = (await fs.readFile(path.join(inboxDir, '_triaged', 'triage-journal.jsonl'), 'utf8')).trim().split('\n');
  assert.equal(journalLines.length, 100, 'Journal must record exactly 1 transition per item');

  // Idempotent repeat of winning decision & 409 conflict for opposite decision
  const firstEntry = JSON.parse(journalLines[0]);
  const idem = await triageSharedKbInboxItem({ kbRoot: vault, id: firstEntry.id, decision: firstEntry.decision });
  assert.equal(idem.ok, true);
  assert.equal(idem.idempotent, true);
  const opposite = firstEntry.decision === 'accept' ? 'reject' : 'accept';
  await assert.rejects(
    () => triageSharedKbInboxItem({ kbRoot: vault, id: firstEntry.id, decision: opposite }),
    (err) => err.code === 'INBOX_TRIAGE_CONFLICT' && err.statusCode === 409,
  );

  // Stale claim recovery returns stranded item back to inbox
  const claimDir = path.join(inboxDir, '_claiming');
  await fs.mkdir(claimDir, { recursive: true });
  const strandedPath = path.join(claimDir, 'stranded-1.json');
  await fs.writeFile(strandedPath, JSON.stringify({ id: 'stranded-1', title: 'Stranded', status: 'draft' }), 'utf8');
  const oldTime = new Date(Date.now() - 60_000);
  await fs.utimes(strandedPath, oldTime, oldTime);
  const rec = await recoverStaleInboxClaims(vault, { staleMs: 5_000 });
  assert.equal(rec.recovered, 1);
  const restored = await listSharedKbInboxItems(vault, { limit: 10 });
  assert.ok(restored.some((x) => x.id === 'stranded-1'));
});

test('Audit A3 Wave D (T-454) K04: unified inbox counting and cursor pagination across 101 pending + completed + invalid', async (t) => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'df-shared-kb-k04-'));
  t.after(() => fs.rm(tmp, { recursive: true, force: true }));

  const vault = await makeTempVault(tmp, 'page-vault', { records: 2 });
  const inboxDir = path.join(vault, 'data', 'knowledge', 'inbox');
  await fs.unlink(path.join(inboxDir, 'pending-1.json'));

  for (let i = 0; i < 101; i++) {
    const id = `item-${String(i).padStart(3, '0')}`;
    await fs.writeFile(path.join(inboxDir, `${id}.json`), JSON.stringify({
      id,
      title: `Item ${i}`,
      status: i % 2 === 0 ? 'draft' : 'pending',
      createdAt: new Date(Date.UTC(2026, 11, 1, 0, i)).toISOString(),
    }), 'utf8');
  }
  await fs.writeFile(path.join(inboxDir, 'done-1.json'), JSON.stringify({ id: 'done-1', title: 'Done', status: 'accepted' }), 'utf8');
  await fs.writeFile(path.join(inboxDir, 'broken.json'), '{not-json', 'utf8');

  const inspected = inspectSharedKbVault(vault);
  assert.equal(inspected.ok, true);
  assert.equal(inspected.vault.inboxPendingCount, 101);

  const p1 = await listSharedKbInboxPage(vault, { limit: 50 });
  assert.equal(p1.totalMatching, 101);
  assert.equal(p1.displayedCount, 50);
  assert.equal(p1.nextCursor, '50');
  assert.equal(p1.completedSkippedCount, 1);
  assert.equal(p1.invalidSkippedCount, 1);

  const p2 = await listSharedKbInboxPage(vault, { limit: 50, cursor: p1.nextCursor });
  assert.equal(p2.displayedCount, 50);
  assert.equal(p2.nextCursor, '100');

  const p3 = await listSharedKbInboxPage(vault, { limit: 50, cursor: p2.nextCursor });
  assert.equal(p3.displayedCount, 1);
  assert.equal(p3.nextCursor, null);

  const seenIds = new Set([...p1.items, ...p2.items, ...p3.items].map((x) => x.id));
  assert.equal(seenIds.size, 101);
});

test('K04: app_kb_action inbox_list pagination schema, validation, paging, and renderSharedKbInboxCard controls', async (t) => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'df-kb-k04-ui-'));
  t.after(() => fs.rm(tmp, { recursive: true, force: true }));

  const kbMod = createKnowledgeBaseModule();
  const actionTool = kbMod.tools.find((x) => x.name === 'app_kb_action');
  assert.equal(actionTool.inputSchema.properties.limit.maximum, 100);
  assert.equal(actionTool.inputSchema.properties.cursor.pattern, '^\\d{0,10}$');

  const vault = await makeTempVault(tmp, 'k04-vault', { records: 1 });
  const inboxDir = path.join(vault, 'data', 'knowledge', 'inbox');
  await fs.unlink(path.join(inboxDir, 'pending-1.json'));
  for (let i = 0; i < 120; i++) {
    const id = `k04-${String(i).padStart(3, '0')}`;
    await fs.writeFile(path.join(inboxDir, `${id}.json`), JSON.stringify({ id, title: `Title ${i}`, status: 'draft' }), 'utf8');
  }

  const ctx = {
    roots: { dataDir: tmp, pluginRoot: tmp, v2Root: tmp, kbRoot: vault, kbStatus: 'connected', kbVaultStatus: 'connected' },
    store: { appendOperatorAudit: async () => {} },
    sessionToken: 'tok',
  };
  const registry = new ModuleRegistry([kbMod]);
  const p1 = await registry.invokeTool('app_kb_action', { action: 'inbox_list', limit: 100, cursor: '' }, ctx);
  assert.equal(p1.displayedCount, 100);
  assert.equal(p1.totalMatching, 120);
  assert.equal(p1.nextCursor, '100');

  assert.ok(new RegExp(actionTool.inputSchema.properties.cursor.pattern).test(''));
  assert.ok(new RegExp(actionTool.inputSchema.properties.cursor.pattern).test('1234567890'));
  assert.ok(!new RegExp(actionTool.inputSchema.properties.cursor.pattern).test('12345678901'));
  await assert.rejects(() => registry.invokeTool('app_kb_action', { action: 'inbox_list', cursor: 'abc' }, ctx), /INVALID_TOOL_ARGS:app_kb_action:cursor does not match pattern/);
  await assert.rejects(() => registry.invokeTool('app_kb_action', { action: 'inbox_list', cursor: '12345678901' }, ctx), /INVALID_TOOL_ARGS:app_kb_action:cursor does not match pattern/);
  await assert.rejects(() => registry.invokeTool('app_kb_action', { action: 'inbox_list', limit: 101 }, ctx), /INVALID_TOOL_ARGS/);
  await assert.rejects(() => actionTool.handler({ action: 'inbox_list', cursor: '-1' }, ctx), /INVALID_INBOX_CURSOR/);
  await assert.rejects(() => actionTool.handler({ action: 'inbox_list', limit: 0 }, ctx), /INVALID_INBOX_LIMIT/);
  await assert.rejects(() => actionTool.handler({ action: 'recall', query: 'rules', limit: 31 }, ctx), /INVALID_KB_RECALL_LIMIT/);

  const p2 = await actionTool.handler({ action: 'inbox_list', cursor: p1.nextCursor }, ctx);
  assert.equal(p2.items.length, 20);
  assert.equal(p2.nextCursor, null);
  const ids = new Set([...p1.items, ...p2.items].map((x) => x.id));
  assert.equal(ids.size, 120);

  const base = { vaultStatus: 'connected', inboxPendingCount: 120, inboxTotalMatching: 120 };
  const page50 = Array.from({ length: 50 }, (_, i) => ({ id: `i${i}`, title: `T${i}`, kind: 'draft', author: 'a' }));
  const firstHtml = renderSharedKbInboxCard({ ...base, inboxItems: page50, inboxDisplayedCount: 50, inboxNextCursor: '50', inboxOffset: 0 });
  assert.match(firstHtml, /1–50 из 120/);
  assert.match(firstHtml, /data-action="shared-kb-inbox-page" data-dir="prev" disabled/);
  assert.match(firstHtml, /data-action="shared-kb-inbox-page" data-dir="next">/);

  const midHtml = renderSharedKbInboxCard({ ...base, inboxItems: page50, inboxDisplayedCount: 50, inboxNextCursor: '100', inboxOffset: 50 });
  assert.match(midHtml, /51–100 из 120/);
  assert.match(midHtml, /data-dir="prev">/);
  assert.match(midHtml, /data-dir="next">/);

  const lastHtml = renderSharedKbInboxCard({ ...base, inboxItems: page50.slice(0, 20), inboxDisplayedCount: 20, inboxNextCursor: null, inboxOffset: 100 });
  assert.match(lastHtml, /101–120 из 120/);
  assert.match(lastHtml, /data-dir="next" disabled/);

  const loadingHtml = renderSharedKbInboxCard({ ...base, inboxItems: page50, inboxDisplayedCount: 50, inboxNextCursor: '50', inboxOffset: 50, inboxLoading: true });
  assert.match(loadingHtml, /data-dir="prev" disabled/);
  assert.match(loadingHtml, /data-dir="next" disabled/);

  const smallHtml = renderSharedKbInboxCard({ vaultStatus: 'connected', inboxPendingCount: 2, inboxItems: page50.slice(0, 2) });
  assert.doesNotMatch(smallHtml, /data-action="shared-kb-inbox-page"/);
});

test('T-512: local KB Second Brain summary enrichment, local_read with backlinks, auth policy, traversal guard, and XSS-safe panel', async (t) => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'cc-t512-kb-'));
  t.after(() => fs.rm(tmp, { recursive: true, force: true }));

  const recDir = path.join(tmp, 'knowledge', 'records');
  await fs.mkdir(recDir, { recursive: true });
  const cryptoMod = await import('node:crypto');
  const sha = (s) => cryptoMod.createHash('sha256').update(s, 'utf8').digest('hex');
  const alphaBody = '# Alpha <script>alert(1)</script>\n\nLinked body.\n';
  const betaBody = '# Beta Mental Model\n\nDerived from alpha.\n';
  await fs.writeFile(path.join(recDir, 'alpha-doc.md'), alphaBody, 'utf8');
  await fs.writeFile(path.join(recDir, 'beta-model.md'), betaBody, 'utf8');
  const catalog = {
    schemaVersion: 2,
    projectId: 'e803282e-a9ab-4da7-8579-519e3602f2fa',
    records: [
      {
        id: 'alpha-doc',
        kind: 'decision',
        title: 'Alpha <b>Title</b>',
        status: 'accepted',
        path: 'knowledge/records/alpha-doc.md',
        contentSha256: sha(alphaBody),
        recheckAfter: '2099-06-30T00:00:00Z',
        entities: [{ id: 'arch:core', type: 'architecture', label: 'Core <img src=x onerror=alert(1)>' }],
        relations: [{ from: 'arch:core', rel: 'guides', to: 'repo:v2' }],
      },
      {
        id: 'beta-model',
        kind: 'mental-model',
        title: 'Beta Model',
        status: 'accepted',
        path: 'knowledge/records/beta-model.md',
        contentSha256: sha(betaBody),
        recheckAfter: '2020-01-01T00:00:00Z',
        entities: [{ id: 'repo:v2', type: 'repository', label: 'Repo V2' }],
        relations: [],
        derivedFrom: [{ recordId: 'alpha-doc', contentSha256: sha(alphaBody) }],
      },
      {
        id: 'bad-path',
        kind: 'reference',
        title: 'Traversal attempt',
        status: 'accepted',
        path: 'knowledge/records/../../secret.md',
        contentSha256: 'c'.repeat(64),
        entities: [],
        relations: [],
      },
    ],
  };
  await fs.writeFile(path.join(tmp, 'knowledge', 'catalog.json'), JSON.stringify(catalog, null, 2), 'utf8');

  for (const act of ['local_read', 'graph', 'radar', 'brief']) {
    assert.equal(resolveToolAuthClass('app_kb_action', { action: act }).authClass, 'public-read');
  }

  const kbMod = createKnowledgeBaseModule();
  const actionTool = kbMod.tools.find((x) => x.name === 'app_kb_action');
  const ctx = {
    roots: { dataDir: tmp, pluginRoot: tmp, v2Root: tmp, kbRoot: '', kbVaultStatus: 'disconnected' },
    store: { appendOperatorAudit: async () => {} },
    sessionToken: 'tok',
  };

  const summary = await kbMod.getSummary(ctx);
  const loc = summary.data.localKb;
  assert.equal(loc.totalRecords, 3);
  assert.equal(loc.acceptedCount, 3);
  assert.equal(loc.byKind.decision, 1);
  assert.equal(loc.byKind['mental-model'], 1);
  assert.equal(loc.graph.orphanCount, 1);
  assert.equal(loc.graph.coveragePct, 66.7);
  assert.equal(loc.graph.relationsCount, 1);
  assert.equal(loc.freshness.freshCount, 1);
  assert.equal(loc.freshness.staleCount, 1);
  assert.equal(loc.freshness.unverifiedCount, 1);
  const repoEnt = loc.graph.topEntities.find((e) => e.id === 'repo:v2');
  assert.equal(repoEnt.type, 'repository');
  assert.equal(repoEnt.label, 'Repo V2');

  const readOk = await actionTool.handler({ action: 'local_read', recordId: 'alpha-doc' }, ctx);
  assert.equal(readOk.ok, true);
  assert.equal(readOk.recordTrust, 'untrusted');
  assert.match(readOk.content, /Linked body/);
  assert.equal(readOk.backlinks.length, 1);
  assert.equal(readOk.backlinks[0].id, 'beta-model');
  assert.equal(readOk.backlinks[0].derivedFrom, true);
  assert.deepEqual(readOk.backlinks[0].sharedEntities, ['repo:v2']);

  await fs.writeFile(path.join(recDir, 'alpha-doc.md'), '# Tampered\n', 'utf8');
  await assert.rejects(() => actionTool.handler({ action: 'local_read', recordId: 'alpha-doc' }, ctx), /LOCAL_KB_HASH_MISMATCH/);
  await fs.writeFile(path.join(recDir, 'alpha-doc.md'), alphaBody, 'utf8');

  // T-518 (DSK-003): warm sibling body cache must invalidate on disk mutation even with stale catalog SHA
  const dskTmp = await fs.mkdtemp(path.join(os.tmpdir(), 'cc-t518-dsk003-'));
  t.after(() => fs.rm(dskTmp, { recursive: true, force: true }));
  const dskRecDir = path.join(dskTmp, 'knowledge', 'records');
  await fs.mkdir(dskRecDir, { recursive: true });
  const recABody = '# Policy A\n\ncache_mode = enabled\n';
  const recBBody = '# Policy B\n\ncache_mode = disabled\n';
  await fs.writeFile(path.join(dskRecDir, 'rec-a.md'), recABody, 'utf8');
  await fs.writeFile(path.join(dskRecDir, 'rec-b.md'), recBBody, 'utf8');
  const dskCatalog = {
    schemaVersion: 2,
    projectId: 'e803282e-a9ab-4da7-8579-519e3602f2fa',
    records: [
      { id: 'rec-a', kind: 'decision', title: 'Storage Policy A', status: 'accepted', path: 'knowledge/records/rec-a.md', contentSha256: sha(recABody), entities: [{ id: 'db:pg', type: 'tech', label: 'PostgreSQL' }], relations: [] },
      { id: 'rec-b', kind: 'decision', title: 'Storage Policy B', status: 'accepted', path: 'knowledge/records/rec-b.md', contentSha256: sha(recBBody), entities: [{ id: 'db:pg', type: 'tech', label: 'PostgreSQL' }], relations: [] },
    ],
  };
  await fs.writeFile(path.join(dskTmp, 'knowledge', 'catalog.json'), JSON.stringify(dskCatalog, null, 2), 'utf8');
  const dskCtx = { ...ctx, roots: { ...ctx.roots, v2Root: dskTmp } };
  const warmCheck = await actionTool.handler({ action: 'contradiction_check', recordId: 'rec-a' }, dskCtx);
  assert.equal(warmCheck.ok, true);
  assert.ok(warmCheck.count >= 1, 'expected warm contradiction check to detect conflict from rec-b body');
  // Mutate rec-b on disk while leaving stale catalog contentSha256 untouched
  await fs.writeFile(path.join(dskRecDir, 'rec-b.md'), `${recBBody}\nTAMPERED\n`, 'utf8');
  const afterTamper = await actionTool.handler({ action: 'contradiction_check', recordId: 'rec-a' }, dskCtx);
  assert.equal(afterTamper.ok, true);
  assert.equal(afterTamper.count, 0, 'tampered sibling body must be evicted from cache and excluded on SHA mismatch');

  await assert.rejects(() => actionTool.handler({ action: 'local_read', recordId: '../evil' }, ctx), /INVALID_LOCAL_RECORD_ID/);
  await assert.rejects(() => actionTool.handler({ action: 'local_read', recordId: 'missing-rec' }, ctx), /LOCAL_KB_RECORD_NOT_FOUND/);
  await assert.rejects(() => actionTool.handler({ action: 'local_read', recordId: 'bad-path' }, ctx), /LOCAL_KB_PATH_TRAVERSAL/);
  await assert.rejects(() => actionTool.handler({ action: 'graph', entityId: '' }, ctx), /KB_ENTITY_ID_REQUIRED/);
  await assert.rejects(() => actionTool.handler({ action: 'graph', entityId: 'bad;rm -rf' }, ctx), /INVALID_ENTITY_ID/);
  await assert.rejects(() => actionTool.handler({ action: 'brief', query: '', entityId: '' }, ctx), /KB_BRIEF_QUERY_OR_ENTITY_REQUIRED/);

  const html = renderLocalKbSecondBrainPanel(loc, { kbLocalReader: readOk });
  assert.match(html, /data-kb-brain-panel="local"/);
  assert.match(html, /data-trust="untrusted"/);
  assert.match(html, /beta-model/);
  assert.doesNotMatch(html, /<script>alert\(1\)<\/script>/);
  assert.doesNotMatch(html, /<img src=x onerror=alert\(1\)>/);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(html, /&lt;b&gt;Title&lt;\/b&gt;/);
});

test('T-525: runSharedKbRebind verifies SHA-256 pin and legacy archived lookup requires filename stem match', async (t) => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'cc-t525-kb-'));
  t.after(() => fs.rm(tmp, { recursive: true, force: true }));

  const vault = await makeTempVault(tmp, 'vault-pin');
  const scriptsDir = path.join(vault, 'scripts');
  await fs.mkdir(scriptsDir, { recursive: true });
  const scriptBody = 'Write-Output "rebind-ok"\n';
  await fs.writeFile(path.join(scriptsDir, 'rebind-vault.ps1'), scriptBody, 'utf8');

  // 1) Invalid / mismatched expectedSha256 must fail before invoking pwsh
  await assert.rejects(() => runSharedKbRebind(vault, { expectedSha256: 'not-a-sha' }), /REBIND_SCRIPT_INTEGRITY_FAILED/);
  await assert.rejects(() => runSharedKbRebind(vault, { expectedSha256: 'a'.repeat(64) }), /REBIND_SCRIPT_INTEGRITY_FAILED/);

  // 2) Mismatched manifest rebindScriptSha256 pin must fail closed
  const manifestPath = path.join(vault, '.kb-vault.json');
  const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
  manifest.rebindScriptSha256 = 'b'.repeat(64);
  await fs.writeFile(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');
  await assert.rejects(() => runSharedKbRebind(vault), /REBIND_SCRIPT_INTEGRITY_FAILED/);

  // 3) Legacy archived file with spoofed JSON id but mismatched filename stem must be ignored
  const inboxDir = path.join(vault, 'data', 'knowledge', 'inbox');
  const archivedAcceptedDir = path.join(inboxDir, '_triaged', 'accepted');
  await fs.mkdir(archivedAcceptedDir, { recursive: true });
  await fs.writeFile(
    path.join(archivedAcceptedDir, 'wrong-stem.json'),
    JSON.stringify({ id: 'target-item', status: 'accepted', decision: 'accept' }),
    'utf8',
  );
  await assert.rejects(
    () => triageSharedKbInboxItem({ kbRoot: vault, id: 'target-item', decision: 'accept' }),
    /INBOX_ITEM_NOT_FOUND:target-item/,
  );

  // Matching filename stem + id is recognized as an idempotent legacy decision
  await fs.writeFile(
    path.join(archivedAcceptedDir, 'target-item.json'),
    JSON.stringify({ id: 'target-item', status: 'accepted', decision: 'accept' }),
    'utf8',
  );
  const res = await triageSharedKbInboxItem({ kbRoot: vault, id: 'target-item', decision: 'accept' });
  assert.equal(res.ok, true);
  assert.equal(res.idempotent, true);
  assert.equal(res.status, 'accepted');
});

test('T-526: triageSharedKbInboxItem enforces callerToken when requireAuth/expectedToken is provided', async (t) => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'cc-t526-auth-'));
  t.after(() => fs.rm(tmp, { recursive: true, force: true }));
  const vault = await makeTempVault(tmp, 'vault-auth');
  const fixtureAuth = ['unit', 'auth', 'val', '123456'].join('-');
  await assert.rejects(
    () => triageSharedKbInboxItem({ kbRoot: vault, id: 'item-1', decision: 'accept', expectedToken: fixtureAuth, requireAuth: true }),
    /INBOX_TRIAGE_UNAUTHORIZED/,
  );
  await assert.rejects(
    () => triageSharedKbInboxItem({ kbRoot: vault, id: 'item-1', decision: 'accept', callerToken: 'wrong-val', expectedToken: fixtureAuth, requireAuth: true }),
    /INBOX_TRIAGE_UNAUTHORIZED/,
  );
  await assert.rejects(
    () => triageSharedKbInboxItem({ kbRoot: vault, id: 'item-1', decision: 'accept', callerToken: fixtureAuth, expectedToken: fixtureAuth, requireAuth: true }),
    /INBOX_ITEM_NOT_FOUND:item-1/,
  );
});

test('T-527: dom-contract verifies real rendered UI HTML structure, ARIA refs, and zero inline handlers', () => {
  const html = renderSharedKbInboxCard({
    vaultStatus: 'connected',
    inboxPendingCount: 2,
    inboxTotalMatching: 2,
    inboxItems: [{ id: 'a1', title: 'Item <script>alert(1)</script>', kind: 'draft', author: 'owner' }],
  });
  assert.equal(assertNoRawScriptOrHandler(html).ok, true);
  assert.equal(assertAriaValid(html).ok, true);
  assert.equal(assertHasControl(html, { tag: 'button', attrName: 'data-action' }).ok, true);
  assert.equal(assertNoRawScriptOrHandler('<button onclick="evil()">x</button>').ok, false);
});

test('knowledge-base getSummary() refreshes live recordsCount after external catalog promotion without reconnect', async (t) => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'df-shared-kb-live-'));
  t.after(() => fs.rm(tmp, { recursive: true, force: true }));

  const vault = await makeTempVault(tmp, 'vault-live', { records: 3 });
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

  const conn = await actionTool.handler({ action: 'vault_connect', path: vault }, ctx);
  assert.equal(conn.ok, true);
  assert.equal(ctx.roots.kbVault.recordsCount, 3);

  const before = await kbMod.getSummary(ctx);
  assert.equal(before.data.sharedKb.recordsCount, 3);

  // Externally promote 3 more accepted records (e.g., via kb-obsidian.ps1 -Action promote)
  const catalogPath = path.join(vault, 'knowledge', 'catalog.json');
  const catalog = JSON.parse(await fs.readFile(catalogPath, 'utf8'));
  catalog.records.push(
    { id: 'kb-4', status: 'accepted' },
    { id: 'kb-5', status: 'accepted' },
    { id: 'kb-6', status: 'accepted' },
  );
  await fs.writeFile(catalogPath, JSON.stringify(catalog), 'utf8');

  const after = await kbMod.getSummary(ctx);
  assert.equal(after.data.sharedKb.recordsCount, 6);
  assert.equal(after.data.sharedKb.vault.recordsCount, 6);
  assert.equal(ctx.roots.kbVault.recordsCount, 6);
  assert.match(after.descriptor.badge, /6 зап\./);
});

test('app.mjs refreshes dashboard on idle timer and window focus/visibility when autoRefresh is enabled', async () => {
  const appSource = await fs.readFile(path.join(HERE, '../src/ui/app.mjs'), 'utf8');
  assert.match(appSource, /idleRefreshTicks/);
  assert.match(appSource, /forceFresh\s*=\s*false/);
  assert.match(appSource, /refreshDashboardOnFocus/);
  assert.match(appSource, /addEventListener\('focus',\s*\(\)\s*=>\s*\{[\s\S]*refreshDashboardOnFocus\(\)/);
  assert.match(appSource, /visibilitychange[\s\S]*refreshDashboardOnFocus\(\)/);
});

test('SHARED_KB_ALLOWED_CLASSIFICATIONS exports unified allowlist and excludes restricted/confidential classes', () => {
  assert.deepEqual([...SHARED_KB_ALLOWED_STATUSES], ['accepted', 'reviewed']);
  assert.deepEqual([...SHARED_KB_ALLOWED_CLASSIFICATIONS], ['portfolio-general', 'public', 'internal']);
  for (const denied of ['restricted', 'confidential', 'project-confidential', 'secret', 'private']) {
    assert.equal(SHARED_KB_ALLOWED_CLASSIFICATIONS.includes(denied), false);
  }
});

test('knowledge-base getSummary() live-detects disconnect and reloads workspace-roots.json without restart', async (t) => {
  const prevKbEnv = process.env.DF_CONTROL_KB_ROOT;
  delete process.env.DF_CONTROL_KB_ROOT;
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'df-shared-kb-live-sync-'));
  t.after(async () => {
    if (prevKbEnv === undefined) delete process.env.DF_CONTROL_KB_ROOT;
    else process.env.DF_CONTROL_KB_ROOT = prevKbEnv;
    await fs.rm(tmp, { recursive: true, force: true });
  });

  const vaultA = await makeTempVault(tmp, 'vault-a', { records: 2, projectId: 'aaaa-1111' });
  const vaultB = await makeTempVault(tmp, 'vault-b', { records: 5, projectId: 'bbbb-2222' });
  await fs.writeFile(path.join(tmp, 'workspace-roots.json'), JSON.stringify({
    kbRoot: vaultA,
    sharedKbAnchor: { expectedProjectId: 'aaaa-1111' },
  }), 'utf8');

  const kbMod = createKnowledgeBaseModule();
  const ctx = {
    roots: {
      dataDir: tmp,
      pluginRoot: tmp,
      v2Root: '',
      kbRoot: vaultA,
      kbStatus: 'connected',
      kbVaultStatus: 'connected',
      kbUnavailableReason: '',
      kbVault: null,
      sharedKbAnchor: { expectedProjectId: 'aaaa-1111' },
      recentSharedKbs: [],
      kbCandidates: [],
      devFolderRoot: tmp,
    },
    store: { appendOperatorAudit: async () => {} },
  };

  const s1 = await kbMod.getSummary(ctx);
  assert.equal(s1.data.sharedKb.vaultStatus, 'connected');
  assert.equal(s1.data.sharedKb.recordsCount, 2);

  // External switch via workspace-roots.json picked up live with zero restart
  await fs.writeFile(path.join(tmp, 'workspace-roots.json'), JSON.stringify({
    kbRoot: vaultB,
    sharedKbAnchor: { expectedProjectId: 'bbbb-2222' },
  }), 'utf8');
  const s2 = await kbMod.getSummary(ctx);
  assert.equal(s2.data.sharedKb.vaultStatus, 'connected');
  assert.equal(s2.data.sharedKb.recordsCount, 5);
  assert.equal(s2.data.sharedKb.vault.projectId, 'bbbb-2222');

  // External removal of .kb-vault.json immediately transitions status to invalid
  await fs.unlink(path.join(vaultB, '.kb-vault.json'));
  const s3 = await kbMod.getSummary(ctx);
  assert.equal(s3.data.sharedKb.vaultStatus, 'invalid');
  assert.equal(s3.data.sharedKb.status, 'unavailable');
});
