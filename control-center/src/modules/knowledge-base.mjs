import fs from 'node:fs/promises';
import path from 'node:path';
import { readJsonSafe } from '../core/config-store.mjs';
import { runDfCli } from '../core/df-runner.mjs';
import {
  clearSharedKbBinding,
  discoverCandidateSharedKbVaults,
  inspectSharedKbVault,
  pickFolderNativeWindows,
  saveSharedKbBinding,
} from '../core/shared-kb-vault.mjs';

async function countFilesInDir(dirPath, extFilter = '') {
  if (!dirPath) return 0;
  try {
    const entries = await fs.readdir(dirPath, { withFileTypes: true });
    return entries.filter((e) => e.isFile() && (!extFilter || e.name.toLowerCase().endsWith(extFilter))).length;
  } catch {
    return 0;
  }
}

export function createKnowledgeBaseModule() {
  let lastKbResult = null;

  return {
    id: 'knowledge-base',
    tools: [
      {
        name: 'app_kb_action',
        title: 'Knowledge Base Search, Index, Reflect, or Portable Shared Vault Management',
        description: 'Executes df kb recall/reflect/index and manages portable Shared KB vault (.kb-vault.json) connection.',
        inputSchema: {
          type: 'object',
          properties: {
            action: {
              type: 'string',
              enum: [
                'recall',
                'reflect',
                'rebuild_index',
                'vault_inspect',
                'vault_connect',
                'vault_disconnect',
                'vault_pick_folder',
                'vault_discover',
              ],
            },
            query: { type: 'string' },
            includeDrafts: { type: 'boolean' },
            includeShared: { type: 'boolean' },
            limit: { type: 'integer', minimum: 1, maximum: 30 },
            path: { type: 'string' },
            allowProjectSwitch: { type: 'boolean' },
          },
          required: ['action'],
        },
        visibility: ['app'],
        async handler(args, ctx) {
          const { roots, store } = ctx;
          const action = String(args?.action || '');

          if (action === 'vault_inspect') {
            const target = String(args?.path || '').trim();
            const expectedId = args?.allowProjectSwitch === true ? '' : String(roots.sharedKbAnchor?.expectedProjectId || '').trim();
            return inspectSharedKbVault(target, {
              expectedProjectId: expectedId,
              devFolderRoot: roots.devFolderRoot || '',
            });
          }

          if (action === 'vault_discover') {
            const candidates = discoverCandidateSharedKbVaults({
              anchor: roots.sharedKbAnchor || null,
              devFolderRoot: roots.devFolderRoot || '',
              currentRoot: roots.kbRoot || '',
              recent: roots.recentSharedKbs || [],
            });
            roots.kbCandidates = candidates;
            return { ok: true, candidates };
          }

          if (action === 'vault_pick_folder') {
            const picked = await pickFolderNativeWindows(String(args?.path || roots.kbRoot || roots.devFolderRoot || ''));
            if (picked.ok && !picked.canceled && picked.path) {
              const preview = inspectSharedKbVault(picked.path, {
                expectedProjectId: '',
                devFolderRoot: roots.devFolderRoot || '',
              });
              return { ...picked, preview };
            }
            return picked;
          }

          if (action === 'vault_connect') {
            const target = String(args?.path || '').trim();
            const saved = await saveSharedKbBinding({
              dataDir: roots.dataDir,
              pluginRoot: roots.pluginRoot,
              targetPath: target,
              expectedProjectId: String(roots.sharedKbAnchor?.expectedProjectId || '').trim(),
              allowProjectSwitch: args?.allowProjectSwitch !== false,
              devFolderRoot: roots.devFolderRoot || '',
              preserveExistingRoots: {
                hubRoot: roots.hubRoot || '',
                v2Root: roots.v2Root || '',
                devFolderRoot: roots.devFolderRoot || '',
              },
            });
            if (!saved.ok) {
              return saved;
            }
            roots.kbRoot = saved.path;
            roots.kbStatus = 'connected';
            roots.kbVaultStatus = 'connected';
            roots.kbUnavailableReason = '';
            roots.kbVault = saved.vault;
            roots.sharedKbAnchor = saved.anchor;
            roots.recentSharedKbs = saved.recentSharedKbs;
            roots.kbCandidates = [];
            await store.appendOperatorAudit('kb_vault_connect', saved.vault.projectId.slice(0, 12), `records=${saved.vault.recordsCount}`);
            return saved;
          }

          if (action === 'vault_disconnect') {
            const cleared = await clearSharedKbBinding({
              dataDir: roots.dataDir,
              pluginRoot: roots.pluginRoot,
            });
            roots.kbRoot = '';
            roots.kbStatus = 'unavailable';
            roots.kbVaultStatus = 'disconnected';
            roots.kbUnavailableReason = 'KB_ROOT_NOT_CONFIGURED';
            roots.kbVault = null;
            roots.recentSharedKbs = cleared.recentSharedKbs;
            roots.kbCandidates = discoverCandidateSharedKbVaults({
              anchor: roots.sharedKbAnchor || null,
              devFolderRoot: roots.devFolderRoot || '',
              currentRoot: '',
              recent: cleared.recentSharedKbs,
            });
            await store.appendOperatorAudit('kb_vault_disconnect', 'shared_kb', 'ok=true');
            return cleared;
          }

          if (action === 'recall') {
            const q = String(args?.query || '').trim();
            if (!q) throw new Error('KB_QUERY_REQUIRED');
            const cliArgs = ['kb', 'recall', '-Query', q, '-Limit', String(args?.limit || 10), '-Json'];
            if (args?.includeDrafts) cliArgs.push('-IncludeDrafts');
            if (args?.includeShared) {
              if (!roots.kbRoot || (roots.kbVaultStatus && roots.kbVaultStatus !== 'connected')) {
                throw new Error('KB_SHARED_UNAVAILABLE');
              }
              cliArgs.push('-IncludeShared', '-SharedRoot', roots.kbRoot);
            }
            const res = await runDfCli(roots, cliArgs, { timeoutMs: 15000 });
            lastKbResult = { action, query: q, timestampUtc: new Date().toISOString(), ...res };
            await store.appendOperatorAudit('kb_recall', q.slice(0, 40), `ok=${res.ok}`);
            return lastKbResult;
          }

          if (action === 'reflect') {
            const res = await runDfCli(roots, ['kb', 'reflect', '-Json'], { timeoutMs: 15000 });
            lastKbResult = { action, timestampUtc: new Date().toISOString(), ...res };
            return lastKbResult;
          }

          if (action === 'rebuild_index') {
            const res = await runDfCli(roots, ['kb', 'index', '-Json'], { timeoutMs: 20000 });
            lastKbResult = { action, timestampUtc: new Date().toISOString(), ...res };
            await store.appendOperatorAudit('kb_rebuild_index', 'v2_kb2', `ok=${res.ok}`);
            return lastKbResult;
          }

          throw new Error(`UNSUPPORTED_KB_ACTION:${action}`);
        },
      },
    ],

    async getSummary(ctx) {
      const { roots } = ctx;
      const localCatalog = roots.v2Root
        ? await readJsonSafe(path.join(roots.v2Root, 'knowledge', 'catalog.json'), null)
        : null;
      const localRecords = Array.isArray(localCatalog?.records) ? localCatalog.records : [];
      const acceptedCount = localRecords.filter((r) => r.status === 'accepted').length;
      const draftCount = localRecords.filter((r) => r.status === 'draft').length;

      const vault = roots.kbVault || null;
      const sharedRecordsCount = vault?.recordsCount ?? (roots.kbRoot
        ? await countFilesInDir(path.join(roots.kbRoot, 'knowledge', 'records'), '.md')
        : 0);
      const sharedInboxCount = vault?.inboxPendingCount ?? (roots.kbRoot
        ? await countFilesInDir(path.join(roots.kbRoot, 'data', 'knowledge', 'inbox'), '.json')
        : 0);
      const vaultStatus = roots.kbVaultStatus || (roots.kbRoot ? 'connected' : 'disconnected');

      return {
        descriptor: {
          id: 'knowledge-base',
          group: 'engineering',
          title: 'База Знаний (KB + KB2)',
          shortTitle: 'База Знаний',
          icon: '◈',
          order: 80,
          status: 'active',
          badge: vaultStatus === 'connected' ? `${acceptedCount + sharedRecordsCount} зап.` : '⚠ БЗ',
        },
        alerts: vaultStatus === 'connected'
          ? []
          : [{
            severity: 'warn',
            code: roots.kbUnavailableReason || 'SHARED_KB_DISCONNECTED',
            title: 'Общая База знаний не подключена',
            message: 'Укажите папку переносного vault (.kb-vault.json), чтобы включить федеративный поиск и inbox.',
          }],
        data: {
          localKb: {
            configured: Boolean(localCatalog),
            schemaVersion: localCatalog?.schemaVersion || 1,
            totalRecords: localRecords.length,
            acceptedCount,
            draftCount,
          },
          sharedKb: {
            configured: Boolean(roots.kbRoot),
            status: roots.kbStatus || (roots.kbRoot ? 'connected' : 'unavailable'),
            vaultStatus,
            unavailableReason: roots.kbUnavailableReason || '',
            path: roots.kbRoot || '',
            vault,
            anchor: roots.sharedKbAnchor || null,
            recent: Array.isArray(roots.recentSharedKbs) ? roots.recentSharedKbs : [],
            candidates: Array.isArray(roots.kbCandidates) ? roots.kbCandidates : [],
            envOverrideActive: Boolean(process.env.DF_CONTROL_KB_ROOT),
            recordsCount: sharedRecordsCount,
            inboxPendingCount: sharedInboxCount,
          },
          lastKbResult,
        },
      };
    },
  };
}
