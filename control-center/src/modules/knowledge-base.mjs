import fs from 'node:fs/promises';
import path from 'node:path';
import { readJsonSafe } from '../core/config-store.mjs';
import { runDfCli } from '../core/df-runner.mjs';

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
        title: 'Knowledge Base Search, Index, or Reflect',
        description: 'Executes df kb recall (local or federated), df kb index, or df kb reflect.',
        inputSchema: {
          type: 'object',
          properties: {
            action: { type: 'string', enum: ['recall', 'reflect', 'rebuild_index'] },
            query: { type: 'string' },
            includeDrafts: { type: 'boolean' },
            includeShared: { type: 'boolean' },
            limit: { type: 'integer', minimum: 1, maximum: 30 },
          },
          required: ['action'],
        },
        visibility: ['app'],
        async handler(args, ctx) {
          const { roots, store } = ctx;
          const action = String(args?.action || '');

          if (action === 'recall') {
            const q = String(args?.query || '').trim();
            if (!q) throw new Error('KB_QUERY_REQUIRED');
            const cliArgs = ['kb', 'recall', '-Query', q, '-Limit', String(args?.limit || 10), '-Json'];
            if (args?.includeDrafts) cliArgs.push('-IncludeDrafts');
            if (args?.includeShared && roots.kbRoot) {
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

      const sharedRecordsCount = roots.kbRoot
        ? await countFilesInDir(path.join(roots.kbRoot, 'knowledge', 'records'), '.md')
        : 0;
      const sharedInboxCount = roots.kbRoot
        ? await countFilesInDir(path.join(roots.kbRoot, 'knowledge', 'inbox'), '.json')
        : 0;

      return {
        descriptor: {
          id: 'knowledge-base',
          group: 'engineering',
          title: 'База Знаний (KB + KB2)',
          shortTitle: 'База Знаний',
          icon: '◈',
          order: 80,
          status: 'active',
          badge: `${acceptedCount + sharedRecordsCount} зап.`,
        },
        alerts: [],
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
            recordsCount: sharedRecordsCount,
            inboxPendingCount: sharedInboxCount,
          },
          lastKbResult,
        },
      };
    },
  };
}
