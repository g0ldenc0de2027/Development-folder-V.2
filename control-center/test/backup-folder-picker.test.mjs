import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  inspectAutopilotSync,
  inspectBackupFolder,
  normalizeBackupSettings,
  resolveEffectiveBackupDir,
  sanitizeProjectBackupSlug,
  syncAutopilotBackupsDir,
  writeBackupsDirToWorkspaceRoots,
} from '../src/core/backup-folder.mjs';
import { readJsonSafe, writeJsonAtomic } from '../src/core/config-store.mjs';
import { resolveToolAuthClass } from '../src/core/tool-auth-policy.mjs';
import { createBackupHandoverModule } from '../src/modules/backup-handover.mjs';
import { buildCommandPaletteItems } from '../src/ui/command-palette.mjs';
import { renderBackupFolderModal } from '../src/ui/views/backup-folder-modal.mjs';

async function withTempDir(fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'df-t536-bak-'));
  try {
    return await fn(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

test('normalizeBackupSettings guards prototype pollution and deduplicates recents', () => {
  const raw = JSON.parse('{"globalDir":"  D:\\\\Backups  ","useProjectSubfolders":false,"projectOverrides":{"__proto__":"bad","constructor":"bad","proj:Alpha":"  E:\\\\AlphaBak  ","":"empty"},"recentDirs":[{"path":"D:\\\\Backups","label":"Main"},{"path":"d:\\\\backups","label":"Dup"},{"path":"E:\\\\Other"}]}');
  const norm = normalizeBackupSettings(raw);
  assert.equal(norm.globalDir, 'D:\\Backups');
  assert.equal(norm.useProjectSubfolders, false);
  assert.equal(Object.hasOwn(norm.projectOverrides, 'proj:alpha'), true);
  assert.equal(norm.projectOverrides['proj:alpha'], 'E:\\AlphaBak');
  assert.equal(Object.hasOwn(norm.projectOverrides, 'constructor'), false);
  assert.equal(Object.hasOwn(norm.projectOverrides, '__proto__'), false);
  assert.equal(norm.recentDirs.length, 2);
});

test('resolveEffectiveBackupDir respects precedence: project_override > global_subfolder > global > default', () => {
  const roots = { devFolderRoot: path.resolve('I:\\DevFolder') };
  assert.equal(sanitizeProjectBackupSlug('proj:My App/1'), 'My-App-1');
  assert.equal(sanitizeProjectBackupSlug('proj:..'), 'project');
  assert.equal(sanitizeProjectBackupSlug('proj:.foo.'), 'foo');

  const defMain = resolveEffectiveBackupDir({ roots, backupSettings: {}, targetId: 'v2:main' });
  assert.equal(defMain.source, 'default');
  assert.equal(defMain.dir, path.resolve('I:\\DevFolder\\Backups'));

  const defProj = resolveEffectiveBackupDir({ roots, backupSettings: {}, targetId: 'proj:alpha' });
  assert.equal(defProj.source, 'default_subfolder');
  assert.equal(defProj.dir, path.resolve('I:\\DevFolder\\Backups\\alpha'));

  const globalNoSub = resolveEffectiveBackupDir({
    roots,
    backupSettings: { globalDir: 'I:\\CustomBak', useProjectSubfolders: false },
    targetId: 'proj:alpha',
  });
  assert.equal(globalNoSub.source, 'global');
  assert.equal(globalNoSub.dir, path.resolve('I:\\CustomBak'));

  const globalWithSub = resolveEffectiveBackupDir({
    roots,
    backupSettings: { globalDir: 'I:\\CustomBak', useProjectSubfolders: true },
    targetId: 'proj:alpha',
  });
  assert.equal(globalWithSub.source, 'global_subfolder');
  assert.equal(globalWithSub.dir, path.resolve('I:\\CustomBak\\alpha'));

  const ov = resolveEffectiveBackupDir({
    roots,
    backupSettings: {
      globalDir: 'I:\\CustomBak',
      useProjectSubfolders: true,
      projectOverrides: { 'proj:alpha': 'I:\\SpecialAlphaBak' },
    },
    targetId: 'proj:alpha',
  });
  assert.equal(ov.source, 'project_override');
  assert.equal(ov.dir, path.resolve('I:\\SpecialAlphaBak'));

  const uncfg = resolveEffectiveBackupDir({ roots: {}, backupSettings: {}, targetId: 'v2:main' });
  assert.equal(uncfg.source, 'unconfigured');
  assert.equal(uncfg.dir, '');
});

test('inspectBackupFolder enforces hard blockers and reports disk & risk warnings', async () => {
  await withTempDir(async (tmp) => {
    const validDir = path.join(tmp, 'valid-backups');
    const missingDir = path.join(tmp, 'nested', 'new-backups');
    const filePath = path.join(tmp, 'not-a-dir.txt');
    const repoDir = path.join(tmp, 'repo');
    const projDir = path.join(tmp, 'proj-alpha');
    const cloudDir = path.join(tmp, 'OneDrive', 'Backups');
    const linkPath = path.join(tmp, 'junction-backups');

    await fs.mkdir(validDir, { recursive: true });
    await fs.writeFile(path.join(validDir, 'studio-backup-1.zip'), 'zip');
    await fs.writeFile(path.join(validDir, 'autopilot-last-run.json'), '{}');
    await fs.mkdir(path.join(validDir, 'keys'), { recursive: true });
    await fs.writeFile(filePath, 'plain file');
    await fs.mkdir(path.join(repoDir, '.git'), { recursive: true });
    await fs.mkdir(projDir, { recursive: true });
    await fs.mkdir(cloudDir, { recursive: true });

    const okRes = inspectBackupFolder(validDir, { v2Root: repoDir, projectPaths: [projDir] });
    assert.equal(okRes.ok, true);
    assert.equal(okRes.exists, true);
    assert.equal(okRes.archiveCount, 1);
    assert.equal(okRes.hasAutopilotLog, true);
    assert.equal(okRes.hasSigningKeys, true);
    assert.equal(okRes.freeBytes > 0, true);
    assert.equal(okRes.warnings.includes('SAME_VOLUME_AS_PROJECT'), true);

    const newRes = inspectBackupFolder(missingDir, {});
    assert.equal(newRes.ok, true);
    assert.equal(newRes.exists, false);
    assert.equal(newRes.creatable, true);
    assert.equal(newRes.warnings.includes('DIR_WILL_BE_CREATED'), true);

    const cloudRes = inspectBackupFolder(cloudDir, {});
    assert.equal(cloudRes.ok, true);
    assert.equal(cloudRes.warnings.includes('CLOUD_SYNC_FOLDER_RISK'), true);

    assert.equal(inspectBackupFolder('', {}).errorCode, 'EMPTY_BACKUP_PATH');
    assert.equal(inspectBackupFolder('\\\\server\\share\\bak', {}).errorCode, 'UNC_NETWORK_PATH');
    assert.equal(inspectBackupFolder(filePath, {}).errorCode, 'PATH_NOT_DIRECTORY');
    assert.equal(inspectBackupFolder(path.join(repoDir, 'bak'), {}).errorCode, 'BACKUP_DIR_INSIDE_REPO');
    const siblingDotDot = path.join(tmp, '..sibling-bak');
    await fs.mkdir(siblingDotDot, { recursive: true });
    assert.equal(inspectBackupFolder(siblingDotDot, { v2Root: repoDir, projectPaths: [projDir] }).ok, true);
    assert.equal(inspectBackupFolder(path.join(projDir, 'bak'), { projectPaths: [projDir] }).errorCode, 'BACKUP_DIR_INSIDE_PROJECT');

    let linked = false;
    try {
      fsSync.symlinkSync(validDir, linkPath, process.platform === 'win32' ? 'junction' : 'dir');
      linked = true;
    } catch (err) {
      if (!['EPERM', 'EACCES', 'ENOTSUP'].includes(err?.code)) throw err;
    }
    if (linked) {
      assert.equal(inspectBackupFolder(linkPath, {}).errorCode, 'SYMLINK_OR_JUNCTION_PATH');
    }
  });
});

test('writeBackupsDirToWorkspaceRoots preserves existing keys and syncAutopilotBackupsDir creates .bak', async () => {
  await withTempDir(async (tmp) => {
    const dataDir = path.join(tmp, 'data');
    const devFolderRoot = path.join(tmp, 'dev');
    const autopilotDir = path.join(devFolderRoot, 'Backups');
    const targetBak = path.join(tmp, 'external-$1-backups');
    await fs.mkdir(autopilotDir, { recursive: true });
    await fs.mkdir(targetBak, { recursive: true });

    const wsFile = path.join(dataDir, 'workspace-roots.json');
    await writeJsonAtomic(wsFile, { kbRoot: 'I:\\KB', sharedKbAnchor: { expectedProjectId: 'kb-1' } });

    const writeRes = await writeBackupsDirToWorkspaceRoots({ dataDir }, targetBak, { readJsonSafe, writeJsonAtomic });
    assert.equal(writeRes.ok, true);
    const saved = await readJsonSafe(wsFile, {});
    assert.equal(saved.kbRoot, 'I:\\KB');
    assert.equal(saved.sharedKbAnchor.expectedProjectId, 'kb-1');
    assert.equal(saved.backupsDir, path.resolve(targetBak));

    await writeBackupsDirToWorkspaceRoots({ dataDir }, '', { readJsonSafe, writeJsonAtomic });
    const cleared = await readJsonSafe(wsFile, {});
    assert.equal(cleared.kbRoot, 'I:\\KB');
    assert.equal(Object.hasOwn(cleared, 'backupsDir'), false);

    const scriptPath = path.join(autopilotDir, 'studio-autopilot.ps1');
    await fs.writeFile(scriptPath, "$studioRoot = 'X:\\Studio'\n$backupsDir = 'X:\\OldBackups'\n", 'utf8');
    const before = inspectAutopilotSync({ devFolderRoot }, targetBak);
    assert.equal(before.found, true);
    assert.equal(before.inSync, false);

    const syncRes = await syncAutopilotBackupsDir({ devFolderRoot }, targetBak);
    assert.equal(syncRes.ok, true);
    assert.equal(syncRes.inSync, true);
    assert.equal(fsSync.existsSync(syncRes.backupCopyPath), true);

    const after = inspectAutopilotSync({ devFolderRoot }, targetBak);
    assert.equal(after.inSync, true);
    assert.equal(after.currentScriptDir, path.resolve(targetBak));
  });
});

test('backup-handover module enforces auth policy, persists global/project dirs, and emits alerts', async () => {
  assert.equal(resolveToolAuthClass('app_backup_action', { action: 'pick_folder' }).authClass, 'authenticated-write');
  assert.equal(resolveToolAuthClass('app_backup_action', { action: 'inspect_folder' }).authClass, 'authenticated-write');
  assert.equal(resolveToolAuthClass('app_backup_action', { action: 'get_backup_config' }).authClass, 'public-read');
  assert.equal(resolveToolAuthClass('app_backup_action', { action: 'set_backup_folder' }).authClass, 'authenticated-write');
  assert.equal(resolveToolAuthClass('app_backup_action', { action: 'reset_backup_folder' }).authClass, 'authenticated-write');
  assert.equal(resolveToolAuthClass('app_backup_action', { action: 'sync_autopilot' }).authClass, 'confirmed-write');
  assert.equal(resolveToolAuthClass('app_backup_action', { action: 'backup_run' }).authClass, 'confirmed-write');

  await withTempDir(async (tmp) => {
    const devFolderRoot = path.join(tmp, 'dev');
    const v2Root = path.join(devFolderRoot, 'v2');
    const dataDir = path.join(tmp, 'data');
    const customGlobal = path.join(tmp, 'custom-backups');
    const projBak = path.join(tmp, 'proj-backups');
    await fs.mkdir(path.join(devFolderRoot, 'Backups'), { recursive: true });
    await fs.mkdir(v2Root, { recursive: true });
    await fs.mkdir(customGlobal, { recursive: true });
    await fs.mkdir(projBak, { recursive: true });
    await fs.writeFile(
      path.join(devFolderRoot, 'Backups', 'studio-autopilot.ps1'),
      `$backupsDir = '${path.join(devFolderRoot, 'Backups')}'\n`,
      'utf8',
    );

    let cfg = {};
    const audits = [];
    const store = {
      async readControlConfig() { return cfg; },
      async mutateControlConfig(fn) { fn(cfg); return cfg; },
      async appendOperatorAudit(op, target, detail) { audits.push({ op, target, detail }); },
    };
    const ctx = { roots: { devFolderRoot, v2Root, dataDir }, store };
    const mod = createBackupHandoverModule();
    const handler = mod.tools[0].handler;

    const blocked = await handler({ action: 'set_backup_folder', scope: 'global', folderPath: '\\\\bad\\unc' }, ctx);
    assert.equal(blocked.ok, false);
    assert.equal(blocked.errorCode, 'UNC_NETWORK_PATH');

    const setGlobal = await handler({ action: 'set_backup_folder', scope: 'global', folderPath: customGlobal, useProjectSubfolders: true }, ctx);
    assert.equal(setGlobal.ok, true);
    assert.equal(setGlobal.path, path.resolve(customGlobal));
    assert.equal(setGlobal.autopilotSync.inSync, false);

    const wsSaved = await readJsonSafe(path.join(dataDir, 'workspace-roots.json'), {});
    assert.equal(wsSaved.backupsDir, path.resolve(customGlobal));

    const summary = await mod.getSummary(ctx);
    assert.equal(summary.data.effectiveGlobalDir, path.resolve(customGlobal));
    assert.equal(summary.alerts.some((a) => a.code === 'AUTOPILOT_DIR_MISMATCH'), true);

    const setProj = await handler({ action: 'set_backup_folder', scope: 'project', targetId: 'v2:main', folderPath: projBak }, ctx);
    assert.equal(setProj.ok, true);
    const cfgOut = await handler({ action: 'get_backup_config' }, ctx);
    assert.equal(cfgOut.perTargetDirs['v2:main'].source, 'project_override');
    assert.equal(cfgOut.perTargetDirs['v2:main'].dir, path.resolve(projBak));

    const resetProj = await handler({ action: 'reset_backup_folder', scope: 'project', targetId: 'v2:main' }, ctx);
    assert.equal(resetProj.ok, true);
    const resetGlob = await handler({ action: 'reset_backup_folder', scope: 'global' }, ctx);
    assert.equal(resetGlob.ok, true);
    assert.equal(ctx.roots.backupsDir, '');
    assert.equal(audits.length >= 4, true);
  });
});

test('renderBackupFolderModal escapes XSS, omits inline styles, and command palette exposes entrypoint', () => {
  const dash = {
    summaries: {
      'backup-handover': {
        defaultBackupsDir: 'I:\\Dev\\Backups',
        effectiveGlobalDir: 'I:\\Custom"<script>alert(1)</script>',
        targets: [{ id: 'v2:main', label: 'Main <img src=x>' }],
        perTargetDirs: { 'v2:main': { dir: 'I:\\Custom', source: 'global' } },
        backupSettings: {
          globalDir: 'I:\\Custom"<script>alert(1)</script>',
          useProjectSubfolders: true,
          projectOverrides: {},
          recentDirs: [{ path: 'I:\\Recent', label: 'Recent<1>' }],
        },
        folderInspection: { ok: true, path: 'I:\\Custom', exists: true, archiveCount: 2, freeGb: 120.5, totalGb: 500, volumeRoot: 'I:\\', warnings: ['SAME_VOLUME_AS_PROJECT'] },
        autopilotSync: { found: true, currentScriptDir: 'I:\\Dev\\Backups', targetDir: 'I:\\Custom', inSync: false },
      },
    },
  };

  const globalHtml = renderBackupFolderModal(dash, { backupFolderModalOpen: true, bakModalTab: 'global' });
  assert.equal(globalHtml.includes('<script>alert(1)</script>'), false);
  assert.equal(globalHtml.includes('style='), false);
  assert.equal(globalHtml.includes('bak-sync-autopilot'), true);
  assert.equal(globalHtml.includes('120.5 / 500'), true);
  assert.equal(globalHtml.includes('Тот же диск'), true);

  const projHtml = renderBackupFolderModal(dash, { backupFolderModalOpen: true, bakModalTab: 'project', bakOverrideTarget: 'v2:main' });
  assert.equal(projHtml.includes('<img src=x>'), false);
  assert.equal(projHtml.includes('style='), false);
  assert.equal(projHtml.includes('bak-save-project'), true);

  const cmdItems = buildCommandPaletteItems({ groups: [], modules: [], summaries: {} }, '');
  assert.equal(cmdItems.some((it) => it.id === 'act:open-backup-folder' && it.kind === 'open-backup-folder-modal'), true);
});

test('T-558: backup flags and positive drill evidence', async () => {
  const { backupScriptArgs, drillSucceeded } = await import('../src/modules/backup-handover.mjs');
  assert.deepEqual(backupScriptArgs({ sqlitePaths: ['a.db', 'b.db'] }, { signingKeyPath: 'key.pem', requirePinnedKey: true }),
    ['-SqlitePaths', 'a.db,b.db', '-SigningKeyPath', 'key.pem', '-RequirePinnedKey']);
  assert.equal(drillSucceeded({ ok: true }), false);
  const data = { snapshotMatch: true, rpoTargetOk: true };
  assert.equal(drillSucceeded({ ok: true, data }), true);
  assert.equal(drillSucceeded({ ok: true, data: { ...data, integrity: 'PASS' } }), true);
  assert.equal(drillSucceeded({ ok: true, data: { ...data, integrity: 'partial' } }), false);
  assert.equal(drillSucceeded({ ok: true, data: { ...data, drillOk: false } }), false);
});

test('T-558: release preserves a replacement lock', async () => {
  const { withFileLock } = await import('../src/core/config-store.mjs');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'df-t558-l-'));
  const lock = path.join(dir, 'test.lock');
  try {
    await withFileLock(lock, async () => {
      assert.ok(JSON.parse(await fs.readFile(lock, 'utf8')).token);
      await fs.writeFile(lock, 'replacement');
    }, 'TEST');
    assert.equal(await fs.readFile(lock, 'utf8'), 'replacement');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
