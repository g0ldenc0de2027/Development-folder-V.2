import os from 'node:os';
import path from 'node:path';
import { discoverWorkspaceTargets, inspectBackupsFolder, resolveTargetPathById, runDfCli } from '../core/df-runner.mjs';
import { resolveScopedPath } from '../core/redaction.mjs';

export function createBackupHandoverModule() {
  let lastBackupResult = null;
  let lastDrillResult = null;

  return {
    id: 'backup-handover',
    tools: [
      {
        name: 'app_backup_action',
        title: 'Backup, Archive Verification, DR Drill, and Handover Actions',
        description: 'Verifies backup ZIP integrity/SHA-256, runs DryRun, live backup, restore DR drill, or previews Clean-Room handover.',
        inputSchema: {
          type: 'object',
          properties: {
            action: { type: 'string', enum: ['verify_archive', 'backup_dryrun', 'backup_run', 'backup_drill', 'handover_dryrun'] },
            archiveName: { type: 'string' },
            targetId: { type: 'string' },
          },
          required: ['action'],
        },
        visibility: ['app'],
        async handler(args, ctx) {
          const { roots, store } = ctx;
          const action = String(args?.action || '');
          const backupsDir = roots.devFolderRoot ? path.join(roots.devFolderRoot, 'Backups') : '';

          if (action === 'verify_archive') {
            if (!backupsDir) throw new Error('BACKUPS_DIR_NOT_CONFIGURED');
            const name = String(args?.archiveName || '').trim();
            if (!name || name.includes('/') || name.includes('\\')) throw new Error('INVALID_ARCHIVE_NAME');
            const fullZip = resolveScopedPath(backupsDir, name);
            const res = await runDfCli(roots, ['backup', 'verify', '-ArchivePath', fullZip, '-Json'], { timeoutMs: 25000 });
            lastBackupResult = { action, archiveName: name, timestampUtc: new Date().toISOString(), ...res };
            await store.appendOperatorAudit('verify_backup', name, `ok=${res.ok}`);
            return lastBackupResult;
          }

          if (action === 'backup_dryrun' || action === 'backup_run') {
            if (!backupsDir) throw new Error('BACKUPS_DIR_NOT_CONFIGURED');
            const targets = await discoverWorkspaceTargets(roots);
            const targetPath = resolveTargetPathById(targets, args?.targetId, roots.v2Root);
            const cliArgs = ['backup', 'run', '-ProjectRoot', targetPath, '-OutDir', backupsDir, '-Json'];
            if (action === 'backup_dryrun') cliArgs.push('-DryRun');
            const res = await runDfCli(roots, cliArgs, { timeoutMs: 30000 });
            lastBackupResult = { action, timestampUtc: new Date().toISOString(), ...res };
            await store.appendOperatorAudit(action, String(args?.targetId || 'v2:main'), `ok=${res.ok}`);
            return lastBackupResult;
          }

          if (action === 'handover_dryrun') {
            const targets = await discoverWorkspaceTargets(roots);
            const targetPath = resolveTargetPathById(targets, args?.targetId, roots.v2Root);
            const previewOut = path.join(os.tmpdir(), 'df-cc-handover-preview');
            const cliArgs = ['handover', '-ProjectRoot', targetPath, '-OutDir', previewOut, '-DryRun', '-Json'];
            const res = await runDfCli(roots, cliArgs, { timeoutMs: 25000 });
            lastBackupResult = { action, timestampUtc: new Date().toISOString(), ...res };
            await store.appendOperatorAudit('handover_dryrun', String(args?.targetId || 'v2:main'), `ok=${res.ok}`);
            return lastBackupResult;
          }

          if (action === 'backup_drill') {
            const targets = await discoverWorkspaceTargets(roots);
            const targetPath = resolveTargetPathById(targets, args?.targetId, roots.v2Root);
            const res = await runDfCli(roots, ['backup', 'drill', '-ProjectRoot', targetPath, '-Json'], { timeoutMs: 60000 });
            const drillData = res.data || null;
            const timestampUtc = new Date().toISOString();
            lastDrillResult = {
              status: drillData?.integrity || (res.ok ? 'pass' : 'fail'),
              snapshotMatch: typeof drillData?.snapshotMatch === 'boolean' ? drillData.snapshotMatch : null,
              archiveAgeSec: typeof drillData?.archiveAgeSec === 'number' ? drillData.archiveAgeSec : null,
              rpoMismatchCount: Array.isArray(drillData?.rpoMismatchPaths) ? drillData.rpoMismatchPaths.length : null,
              rtoMs: typeof drillData?.rtoMs === 'number' ? drillData.rtoMs : null,
              rpoTargetOk: typeof drillData?.rpoTargetOk === 'boolean' ? drillData.rpoTargetOk : null,
              restoredFileCount: typeof drillData?.restoredFileCount === 'number' ? drillData.restoredFileCount : null,
              timestampUtc,
              ok: Boolean(res.ok),
            };
            lastBackupResult = { action, timestampUtc, ...res };
            await store.appendOperatorAudit('backup_drill', String(args?.targetId || 'v2:main'), `ok=${res.ok}`);
            return lastBackupResult;
          }

          throw new Error(`UNSUPPORTED_BACKUP_ACTION:${action}`);
        },
      },
    ],

    async getSummary(ctx) {
      const info = await inspectBackupsFolder(ctx.roots.devFolderRoot);
      const targets = typeof ctx.getWorkspaceTargets === 'function'
        ? await ctx.getWorkspaceTargets()
        : await discoverWorkspaceTargets(ctx.roots);
      const alerts = [];

      if (info.autopilotLastRun?.status === 'fail') {
        alerts.push({
          severity: 'warn',
          code: 'AUTOPILOT_LAST_RUN_FAIL',
          title: 'Последний автопилот бэкапа завершился с ошибкой',
          message: String(info.autopilotLastRun.error || 'Проверьте вкладку Бэкапы и Handover.'),
        });
      }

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
          lastBackupResult,
          lastDrillStatus: lastDrillResult?.status ?? null,
          snapshotMatch: lastDrillResult?.snapshotMatch ?? null,
          archiveAgeSec: lastDrillResult?.archiveAgeSec ?? null,
          rpoMismatchCount: lastDrillResult?.rpoMismatchCount ?? null,
          lastRtoMs: lastDrillResult?.rtoMs ?? null,
          lastDrillAtUtc: lastDrillResult?.timestampUtc ?? null,
          rpoTargetOk: lastDrillResult?.rpoTargetOk ?? null,
          lastDrillResult,
        },
      };
    },
  };
}
