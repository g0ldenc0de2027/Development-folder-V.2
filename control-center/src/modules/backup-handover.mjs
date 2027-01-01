import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  inspectAutopilotSync,
  inspectBackupFolder,
  normalizeBackupSettings,
  pickBackupFolderNativeWindows,
  planBackupBeforePurgeUninstall,
  resolveEffectiveBackupDir,
  syncAutopilotBackupsDir,
  writeBackupsDirToWorkspaceRoots,
  writeEnvFileAtomic0600,
} from '../core/backup-folder.mjs';
import { readJsonSafe, writeJsonAtomic } from '../core/config-store.mjs';
import { buildSessionSketchDigest } from '../core/cross-ide-handoff.mjs';
import { createWorktreeSourceReader } from '../core/cross-ide-worktree-reader.mjs';
import { discoverWorkspaceTargets, inspectBackupsFolder, resolveTargetPathById, runDfCli } from '../core/df-runner.mjs';
import { resolveScopedPath } from '../core/redaction.mjs';

const SUPPORTED_ACTIONS = [
  'verify_archive',
  'backup_dryrun',
  'backup_run',
  'backup_drill',
  'handover_dryrun',
  'pick_folder',
  'inspect_folder',
  'get_backup_config',
  'set_backup_folder',
  'reset_backup_folder',
  'sync_autopilot',
];

function collectProjectPaths(targets = []) {
  return targets.map((t) => String(t?.path || '').trim()).filter(Boolean);
}

function getBackupSettings(cfg) {
  const { sqlitePaths, signingKeyPath, requirePinnedKey } = cfg?.backupSettings || {};
  return {
    ...normalizeBackupSettings(cfg?.backupSettings),
    ...(sqlitePaths && { sqlitePaths }),
    ...(signingKeyPath && { signingKeyPath }),
    ...(requirePinnedKey && { requirePinnedKey }),
  };
}

export function backupScriptArgs(args = {}, settings = {}) {
  const flags = [];
  const rawPaths = Array.isArray(args.sqlitePaths) ? args.sqlitePaths : settings.sqlitePaths;
  if (Array.isArray(rawPaths)) {
    if (rawPaths.length > 16) {
      throw new Error('BACKUP_SQLITE_PATHS_LIMIT_EXCEEDED');
    }
    const paths = [];
    for (const raw of rawPaths) {
      const p = String(raw ?? '').trim();
      if (!p || p.length > 512 || p.includes('\0')) {
        throw new Error('BACKUP_SQLITE_PATH_INVALID');
      }
      if (p.includes(',')) {
        throw new Error('BACKUP_SQLITE_PATH_COMMA_FORBIDDEN');
      }
      paths.push(p);
    }
    if (paths.length) flags.push('-SqlitePaths', paths.join(','));
  }
  const pinnedKey = settings.requirePinnedKey === true && typeof settings.signingKeyPath === 'string' && settings.signingKeyPath.trim();
  const key = String((pinnedKey ? settings.signingKeyPath : (args.signingKeyPath ?? settings.signingKeyPath)) || '').trim();
  if (key && key.length <= 512 && !key.includes('\0')) flags.push('-SigningKeyPath', key);
  if (args.requirePinnedKey === true || settings.requirePinnedKey === true) flags.push('-RequirePinnedKey');
  return flags;
}

export function drillSucceeded({ ok, data }) {
  const integrityOk = data?.integrity === undefined || data?.integrity === null ||
    /^(pass|passed|ok|valid|verified)$/i.test(String(data.integrity).trim());
  return ok === true && data?.ok !== false && data?.drillOk !== false &&
    data?.snapshotMatch === true && data?.rpoTargetOk === true && integrityOk;
}

function buildPerTargetDirs(roots, backupSettings, targets) {
  const map = {};
  for (const t of targets) {
    if (!t?.id) continue;
    map[t.id] = resolveEffectiveBackupDir({
      roots,
      backupSettings,
      targetId: t.id,
      targetPath: t.path || '',
    });
  }
  return map;
}

const WIN_RESERVED_NAME_RE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i;

function assertSafeArchiveName(rawName) {
  const name = String(rawName || '').trim();
  if (!name || name.includes('/') || name.includes('\\') || name.includes('\0') || WIN_RESERVED_NAME_RE.test(name)) {
    throw new Error('INVALID_ARCHIVE_NAME');
  }
  return name;
}

export function createBackupHandoverModule() {
  let lastBackupResult = null;
  let lastDrillResult = null;

  return {
    id: 'backup-handover',
    tools: [
      {
        name: 'app_backup_action',
        title: 'Backup, Archive Verification, DR Drill, Folder Picker, and Handover Actions',
        description: 'Configures global or per-project backup folders, syncs studio-autopilot, verifies backup ZIP integrity/SHA-256, runs DryRun, live backup, restore DR drill, or previews Clean-Room handover.',
        inputSchema: {
          type: 'object',
          properties: {
            action: { type: 'string', enum: SUPPORTED_ACTIONS },
            archiveName: { type: 'string' },
            targetId: { type: 'string' },
            folderPath: { type: 'string', maxLength: 1024 },
            scope: { type: 'string', enum: ['global', 'project'] },
            useProjectSubfolders: { type: 'boolean' },
            sqlitePaths: { type: 'array', items: { type: 'string', minLength: 1 } },
            signingKeyPath: { type: 'string', minLength: 1 },
            requirePinnedKey: { type: 'boolean' },
            useLatestArchive: { type: 'boolean' },
          },
          required: ['action'],
        },
        visibility: ['app'],
        async handler(args, ctx) {
          const { roots, store } = ctx;
          const action = String(args?.action || '');
          const cfg = typeof store?.readControlConfig === 'function' ? await store.readControlConfig() : {};
          const backupSettings = getBackupSettings(cfg);
          const targets = await discoverWorkspaceTargets(roots);
          const projectPaths = collectProjectPaths(targets);
          const targetId = String(args?.targetId || 'v2:main').trim() || 'v2:main';
          const targetObj = targets.find((t) => t.id === targetId) || null;
          const effective = resolveEffectiveBackupDir({
            roots,
            backupSettings,
            targetId,
            targetPath: targetObj?.path || roots.v2Root || '',
          });
          const globalEffective = resolveEffectiveBackupDir({ roots, backupSettings, targetId: 'v2:main', targetPath: roots.v2Root || '' });
          const defaultBackupsDir = roots.devFolderRoot ? path.join(roots.devFolderRoot, 'Backups') : '';

          if (action === 'pick_folder') {
            const init = String(args?.folderPath || effective.dir || globalEffective.baseDir || '').trim();
            const picked = await pickBackupFolderNativeWindows(init);
            if (!picked.ok || picked.canceled || !picked.path) return picked;
            return {
              ...picked,
              inspected: inspectBackupFolder(picked.path, {
                projectPaths,
                devFolderRoot: roots.devFolderRoot,
                v2Root: roots.v2Root,
              }),
            };
          }

          if (action === 'inspect_folder') {
            return inspectBackupFolder(String(args?.folderPath || ''), {
              projectPaths,
              devFolderRoot: roots.devFolderRoot,
              v2Root: roots.v2Root,
            });
          }

          if (action === 'get_backup_config') {
            const folderInspection = globalEffective.baseDir
              ? inspectBackupFolder(globalEffective.baseDir, { projectPaths, devFolderRoot: roots.devFolderRoot, v2Root: roots.v2Root })
              : null;
            return {
              ok: true,
              backupSettings,
              defaultBackupsDir,
              effectiveGlobalDir: globalEffective.baseDir,
              perTargetDirs: buildPerTargetDirs(roots, backupSettings, targets),
              folderInspection,
              autopilotSync: inspectAutopilotSync(roots, globalEffective.baseDir),
            };
          }

          if (action === 'set_backup_folder') {
            const scope = args?.scope === 'project' ? 'project' : 'global';
            const rawFolder = typeof args?.folderPath === 'string' ? args.folderPath.trim() : '';
            const hasSubfolderToggle = typeof args?.useProjectSubfolders === 'boolean';

            if (!rawFolder && hasSubfolderToggle && scope === 'global') {
              let nextSettings = backupSettings;
              await store.mutateControlConfig((c) => {
                const cur = getBackupSettings(c);
                cur.useProjectSubfolders = args.useProjectSubfolders;
                c.backupSettings = cur;
                nextSettings = cur;
              });
              await store.appendOperatorAudit('set_backup_subfolders', 'global', `useProjectSubfolders=${args.useProjectSubfolders}`);
              return { ok: true, scope: 'global', backupSettings: nextSettings };
            }

            const inspected = inspectBackupFolder(rawFolder, {
              projectPaths,
              devFolderRoot: roots.devFolderRoot,
              v2Root: roots.v2Root,
            });
            if (!inspected.ok) {
              return { ok: false, errorCode: inspected.errorCode, inspected };
            }

            const normalizedPath = inspected.path;
            let nextSettings = backupSettings;
            await store.mutateControlConfig((c) => {
              const cur = getBackupSettings(c);
              if (scope === 'project') {
                if (!targetId) throw new Error('TARGET_ID_REQUIRED');
                cur.projectOverrides = {
                  ...cur.projectOverrides,
                  [targetId.toLowerCase()]: normalizedPath,
                };
              } else {
                cur.globalDir = normalizedPath;
                if (hasSubfolderToggle) cur.useProjectSubfolders = args.useProjectSubfolders;
              }
              const entry = {
                path: normalizedPath,
                label: scope === 'project' ? `${targetObj?.name || targetId}` : (path.basename(normalizedPath) || normalizedPath),
                updatedAtUtc: new Date().toISOString(),
              };
              cur.recentDirs = [
                entry,
                ...cur.recentDirs.filter((r) => String(r?.path || '').toLowerCase() !== normalizedPath.toLowerCase()),
              ].slice(0, 10);
              c.backupSettings = cur;
              nextSettings = cur;
            });

            if (scope === 'global') {
              await writeBackupsDirToWorkspaceRoots(roots, normalizedPath, { readJsonSafe, writeJsonAtomic });
              if (roots && typeof roots === 'object') roots.backupsDir = normalizedPath;
            }
            await store.appendOperatorAudit('set_backup_folder', scope === 'project' ? targetId : 'global', normalizedPath);
            return {
              ok: true,
              scope,
              targetId: scope === 'project' ? targetId : 'global',
              path: normalizedPath,
              inspected,
              backupSettings: nextSettings,
              autopilotSync: inspectAutopilotSync(roots, scope === 'global' ? normalizedPath : globalEffective.baseDir),
            };
          }

          if (action === 'reset_backup_folder') {
            const scope = args?.scope === 'project' ? 'project' : 'global';
            let nextSettings = backupSettings;
            await store.mutateControlConfig((c) => {
              const cur = getBackupSettings(c);
              if (scope === 'project') {
                const nextOv = { ...cur.projectOverrides };
                delete nextOv[targetId.toLowerCase()];
                cur.projectOverrides = nextOv;
              } else {
                cur.globalDir = '';
              }
              c.backupSettings = cur;
              nextSettings = cur;
            });
            if (scope === 'global') {
              await writeBackupsDirToWorkspaceRoots(roots, '', { readJsonSafe, writeJsonAtomic });
              if (roots && typeof roots === 'object') roots.backupsDir = '';
            }
            await store.appendOperatorAudit('reset_backup_folder', scope === 'project' ? targetId : 'global', defaultBackupsDir);
            return {
              ok: true,
              scope,
              defaultBackupsDir,
              backupSettings: nextSettings,
              autopilotSync: inspectAutopilotSync(roots, scope === 'global' ? defaultBackupsDir : globalEffective.baseDir),
            };
          }

          if (action === 'sync_autopilot') {
            const syncRes = await syncAutopilotBackupsDir(roots, globalEffective.baseDir);
            await store.appendOperatorAudit('sync_autopilot', 'global', `ok=${syncRes.ok} dir=${globalEffective.baseDir}`);
            return syncRes;
          }

          if (action === 'verify_archive') {
            if (!effective.dir) throw new Error('BACKUPS_DIR_NOT_CONFIGURED');
            const verifyCheck = inspectBackupFolder(effective.dir, {
              projectPaths,
              devFolderRoot: roots.devFolderRoot,
              v2Root: roots.v2Root,
            });
            if (!verifyCheck.ok) throw new Error(`INVALID_BACKUPS_DIR:${verifyCheck.errorCode}`);
            const name = assertSafeArchiveName(args?.archiveName);
            const fullZip = resolveScopedPath(effective.dir, name);
            const res = await runDfCli(roots, ['backup', 'verify', '-ArchivePath', fullZip, '-Json'], {
              timeoutMs: 25000,
              backupsDir: effective.dir,
            });
            lastBackupResult = { action, archiveName: name, backupsDir: effective.dir, timestampUtc: new Date().toISOString(), ...res };
            await store.appendOperatorAudit('verify_backup', name, `ok=${res.ok}`);
            return lastBackupResult;
          }

          if (action === 'backup_dryrun' || action === 'backup_run') {
            if (!effective.dir) throw new Error('BACKUPS_DIR_NOT_CONFIGURED');
            const destCheck = inspectBackupFolder(effective.dir, {
              projectPaths,
              devFolderRoot: roots.devFolderRoot,
              v2Root: roots.v2Root,
            });
            if (!destCheck.ok) {
              throw new Error(`INVALID_BACKUPS_DIR:${destCheck.errorCode}`);
            }
            if (action === 'backup_run' && !destCheck.exists) {
              await fs.mkdir(effective.dir, { recursive: true });
            }
            const targetPath = resolveTargetPathById(targets, args?.targetId, roots.v2Root);
            const cliArgs = ['backup', 'run', '-ProjectRoot', targetPath, '-OutDir', effective.dir, '-Json'];
            cliArgs.push(...backupScriptArgs(args, backupSettings));
            if (action === 'backup_dryrun') cliArgs.push('-DryRun');
            const res = await runDfCli(roots, cliArgs, { timeoutMs: 30000, backupsDir: effective.dir });
            lastBackupResult = { action, backupsDir: effective.dir, timestampUtc: new Date().toISOString(), ...res };
            await store.appendOperatorAudit(action, String(args?.targetId || 'v2:main'), `ok=${res.ok} dir=${effective.dir}`);
            return lastBackupResult;
          }

          if (action === 'handover_dryrun') {
            const targetPath = resolveTargetPathById(targets, args?.targetId, roots.v2Root);
            const previewOut = await fs.mkdtemp(path.join(os.tmpdir(), 'df-cc-handover-'));
            try {
              const cliArgs = ['handover', '-ProjectRoot', targetPath, '-OutDir', previewOut, '-DryRun', '-Json'];
              const res = await runDfCli(roots, cliArgs, { timeoutMs: 25000, backupsDir: effective.dir });
              const sessionSketchDigest = Array.isArray(args?.turns)
                ? buildSessionSketchDigest(args.turns, { maxChars: Number(args?.maxChars) || 4000 })
                : null;
              lastBackupResult = {
                action,
                timestampUtc: new Date().toISOString(),
                ...res,
                ...(sessionSketchDigest ? { sessionSketchDigest } : {}),
              };
              await store.appendOperatorAudit('handover_dryrun', String(args?.targetId || 'v2:main'), `ok=${res.ok}`);
              return lastBackupResult;
            } finally {
              await fs.rm(previewOut, { recursive: true, force: true }).catch(() => {});
            }
          }

          if (action === 'backup_drill') {
            const targetPath = resolveTargetPathById(targets, args?.targetId, roots.v2Root);
            const drillCliArgs = ['backup', 'drill', '-ProjectRoot', targetPath, '-Json'];
            drillCliArgs.push(...backupScriptArgs(args, backupSettings));
            const requestedArchive = String(args?.archiveName || '').trim();
            if (requestedArchive) {
              if (!effective.dir) throw new Error('BACKUPS_DIR_NOT_CONFIGURED');
              const drillCheck = inspectBackupFolder(effective.dir, {
                projectPaths,
                devFolderRoot: roots.devFolderRoot,
                v2Root: roots.v2Root,
              });
              if (!drillCheck.ok) throw new Error(`INVALID_BACKUPS_DIR:${drillCheck.errorCode}`);
              const safeReq = assertSafeArchiveName(requestedArchive);
              drillCliArgs.push('-ArchivePath', resolveScopedPath(effective.dir, safeReq));
            }
            const res = await runDfCli(roots, drillCliArgs, { timeoutMs: 60000, backupsDir: effective.dir });
            const drillData = res.data || null;
            const drillOk = drillSucceeded(res);
            const timestampUtc = new Date().toISOString();
            lastDrillResult = {
              status: drillOk ? (drillData.integrity || 'pass') : 'fail',
              snapshotMatch: typeof drillData?.snapshotMatch === 'boolean' ? drillData.snapshotMatch : null,
              archiveAgeSec: typeof drillData?.archiveAgeSec === 'number' ? drillData.archiveAgeSec : null,
              rpoMismatchCount: Array.isArray(drillData?.rpoMismatchPaths) ? drillData.rpoMismatchPaths.length : null,
              rtoMs: typeof drillData?.rtoMs === 'number' ? drillData.rtoMs : null,
              rpoTargetOk: typeof drillData?.rpoTargetOk === 'boolean' ? drillData.rpoTargetOk : null,
              restoredFileCount: typeof drillData?.restoredFileCount === 'number' ? drillData.restoredFileCount : null,
              backupsDir: effective.dir,
              timestampUtc,
              ok: drillOk,
            };
            lastBackupResult = { action, backupsDir: effective.dir, timestampUtc, ...res, ok: drillOk, drillOk };
            await store.appendOperatorAudit('backup_drill', String(args?.targetId || 'v2:main'), `ok=${drillOk} dir=${effective.dir}`);
            return lastBackupResult;
          }

          throw new Error(`UNSUPPORTED_BACKUP_ACTION:${action}`);
        },
      },
    ],

    async getSummary(ctx) {
      const cfg = typeof ctx.store?.readControlConfig === 'function' ? await ctx.store.readControlConfig() : {};
      const backupSettings = getBackupSettings(cfg);
      const targets = typeof ctx.getWorkspaceTargets === 'function'
        ? await ctx.getWorkspaceTargets()
        : await discoverWorkspaceTargets(ctx.roots);
      const projectPaths = collectProjectPaths(targets);
      const globalEffective = resolveEffectiveBackupDir({
        roots: ctx.roots,
        backupSettings,
        targetId: 'v2:main',
        targetPath: ctx.roots.v2Root || '',
      });
      const defaultBackupsDir = ctx.roots.devFolderRoot ? path.join(ctx.roots.devFolderRoot, 'Backups') : '';
      const info = await inspectBackupsFolder(ctx.roots.devFolderRoot, globalEffective.baseDir);
      const folderInspection = globalEffective.baseDir
        ? inspectBackupFolder(globalEffective.baseDir, {
            projectPaths,
            devFolderRoot: ctx.roots.devFolderRoot,
            v2Root: ctx.roots.v2Root,
          })
        : null;
      const autopilotSync = inspectAutopilotSync(ctx.roots, globalEffective.baseDir);
      const perTargetDirs = buildPerTargetDirs(ctx.roots, backupSettings, targets);
      const alerts = [];

      if (info.autopilotLastRun?.status === 'fail') {
        alerts.push({
          severity: 'warn',
          code: 'AUTOPILOT_LAST_RUN_FAIL',
          title: 'Последний автопилот бэкапа завершился с ошибкой',
          message: String(info.autopilotLastRun.error || 'Проверьте вкладку Бэкапы и Handover.'),
        });
      }
      if (folderInspection?.warnings?.includes('CRITICAL_DISK_SPACE')) {
        alerts.push({
          severity: 'warn',
          code: 'BACKUP_DISK_CRITICAL',
          title: 'Критически мало места на диске для бэкапов',
          message: `Свободно ${folderInspection.freeGb ?? '?'} ГБ на ${folderInspection.volumeRoot || 'диске'} (${folderInspection.path}).`,
        });
      } else if (folderInspection?.warnings?.includes('LOW_DISK_SPACE')) {
        alerts.push({
          severity: 'warn',
          code: 'BACKUP_DISK_LOW',
          title: 'Мало свободного места на диске бэкапов',
          message: `Свободно ${folderInspection.freeGb ?? '?'} ГБ на ${folderInspection.volumeRoot || 'диске'} (${folderInspection.path}).`,
        });
      }
      if (autopilotSync.found && !autopilotSync.inSync) {
        alerts.push({
          severity: 'warn',
          code: 'AUTOPILOT_DIR_MISMATCH',
          title: 'Автопилот бэкапов указывает на другую папку',
          message: `Скрипт пишет в ${autopilotSync.currentScriptDir || '—'}, а выбрана ${autopilotSync.targetDir || '—'}.`,
        });
      }

      const wtMap = new Map(targets.filter((t) => t?.id && t?.path).map((t) => [t.id, t.path]));
      const reader = createWorktreeSourceReader(wtMap);
      return {
        descriptor: {
          id: 'backup-handover',
          group: 'engineering',
          title: 'Бэкапы и Handover',
          shortTitle: 'Бэкапы',
          icon: '⛁',
          order: 90,
          status: 'active',
          badge: `${info.archives.length} арх.`,
        },
        alerts,
        data: {
          ...info,
          targets,
          backupSettings,
          defaultBackupsDir,
          effectiveGlobalDir: globalEffective.baseDir,
          perTargetDirs,
          folderInspection,
          autopilotSync,
          lastBackupResult,
          lastDrillStatus: lastDrillResult?.status ?? null,
          snapshotMatch: lastDrillResult?.snapshotMatch ?? null,
          archiveAgeSec: lastDrillResult?.archiveAgeSec ?? null,
          rpoMismatchCount: lastDrillResult?.rpoMismatchCount ?? null,
          lastRtoMs: lastDrillResult?.rtoMs ?? null,
          lastDrillAtUtc: lastDrillResult?.timestampUtc ?? null,
          rpoTargetOk: lastDrillResult?.rpoTargetOk ?? null,
          lastDrillResult,
          uninstallPlan: planBackupBeforePurgeUninstall({
            workspaceDir: ctx.roots?.v2Root || '',
            backupDir: globalEffective.baseDir || '',
            volumeDir: globalEffective.baseDir || '',
            backupDigestVerified: Boolean(lastDrillResult?.snapshotMatch),
          }),
          crossIdeReaderAvailable: typeof reader === 'function',
          crossIdeWorktreeCount: wtMap.size,
        },
      };
    },
  };
}

export function writeScopedEnvFileAtomic(filePath, envContent) {
  return writeEnvFileAtomic0600(filePath, envContent);
}
