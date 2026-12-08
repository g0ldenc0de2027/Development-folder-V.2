import fs from 'node:fs/promises';
import path from 'node:path';
import { runDfCli } from '../core/df-runner.mjs';
import { assertPathWithinRoots } from '../core/redaction.mjs';

async function readInboxBucket(bucketDir) {
  try {
    const entries = await fs.readdir(bucketDir, { withFileTypes: true });
    const files = entries
      .filter((e) => e.isFile() && e.name.startsWith('IMP-') && e.name.endsWith('.json'))
      .sort((a, b) => b.name.localeCompare(a.name));
    const items = [];
    for (const f of files.slice(0, 40)) {
      try {
        const raw = await fs.readFile(path.join(bucketDir, f.name), 'utf8');
        const parsed = JSON.parse(raw);
        items.push({
          id: String(parsed.id || f.name.replace(/\.json$/i, '')),
          title: String(parsed.title || f.name),
          category: String(parsed.category || 'general'),
          severity: String(parsed.severity || 'p2'),
          createdAtUtc: String(parsed.createdAtUtc || ''),
          sourceLabel: String(parsed.sourceProjectName || parsed.originId || 'workspace'),
          filesCount: Array.isArray(parsed.files) ? parsed.files.length : 0,
        });
      } catch {
        items.push({
          id: f.name.replace(/\.json$/i, ''),
          title: f.name,
          category: 'unreadable',
          severity: 'p2',
          createdAtUtc: '',
          sourceLabel: 'unknown',
          filesCount: 0,
        });
      }
    }
    return { count: files.length, items };
  } catch {
    return { count: 0, items: [] };
  }
}

export function createTemplateEvolutionModule() {
  let lastActionResult = null;

  return {
    id: 'template-evolution',
    tools: [
      {
        name: 'app_template_action',
        title: 'Run Template Evolution & Upstream Feedback Action',
        description: 'Inspect template drift, check upstream updates, triage inbox list, or preview/apply df template upgrade.',
        inputSchema: {
          type: 'object',
          properties: {
            action: {
              type: 'string',
              enum: ['diff', 'check_updates', 'inbox_list', 'upgrade_dryrun', 'upgrade_apply'],
            },
            targetRoot: { type: 'string', maxLength: 320 },
          },
          required: ['action'],
        },
        visibility: ['app'],
        async handler(args, ctx) {
          const { roots, store } = ctx;
          if (!roots.v2Root) throw new Error('V2_ROOT_NOT_CONFIGURED');
          const action = String(args?.action || '');
          const rawTarget = String(args?.targetRoot || '').trim();
          const target = rawTarget
            ? assertPathWithinRoots(
                path.isAbsolute(rawTarget) ? rawTarget : path.join(roots.v2Root, rawTarget),
                [roots.v2Root, roots.hubRoot, roots.devFolderRoot],
              )
            : roots.v2Root;

          let subcmd = [];
          if (action === 'diff') subcmd = ['template', 'diff', '-ProjectRoot', target, '-Json'];
          else if (action === 'check_updates') subcmd = ['template', 'check-updates', '-ProjectRoot', target, '-Json'];
          else if (action === 'inbox_list') subcmd = ['template', 'inbox', 'list', '-ProjectRoot', roots.v2Root, '-Json'];
          else if (action === 'upgrade_dryrun') subcmd = ['template', 'upgrade', '-ProjectRoot', target, '-DryRun', '-Json'];
          else if (action === 'upgrade_apply') subcmd = ['template', 'upgrade', '-ProjectRoot', target, '-Json'];
          else throw new Error(`UNSUPPORTED_TEMPLATE_ACTION:${action}`);

          const res = await runDfCli(roots.v2Root, subcmd, { timeoutMs: 30000 });
          lastActionResult = {
            atUtc: new Date().toISOString(),
            action,
            ok: res.ok,
            exitCode: res.exitCode,
            data: res.json || res.stdout,
            stderr: res.stderr,
          };
          if (action === 'upgrade_apply') {
            await store.appendOperatorAudit('template_upgrade', path.basename(target), `ok=${res.ok}`);
          }
          return lastActionResult;
        },
      },
    ],

    async getSummary(ctx) {
      const v2Root = ctx?.roots?.v2Root || '';
      const inboxDir = v2Root ? path.join(v2Root, 'data', 'template-inbox') : '';
      const [pending, accepted, rejected] = inboxDir
        ? await Promise.all([
            readInboxBucket(path.join(inboxDir, 'pending')),
            readInboxBucket(path.join(inboxDir, 'accepted')),
            readInboxBucket(path.join(inboxDir, 'rejected')),
          ])
        : [{ count: 0, items: [] }, { count: 0, items: [] }, { count: 0, items: [] }];

      return {
        descriptor: {
          id: 'template-evolution',
          group: 'system',
          title: 'Эволюция Эталона (df template)',
          shortTitle: 'Эталон',
          icon: '🧬',
          order: 90,
          status: 'active',
          badge: pending.count > 0 ? `${pending.count} вх.` : 'Clean',
        },
        alerts: [],
        data: {
          configured: Boolean(v2Root),
          counts: {
            pending: pending.count,
            accepted: accepted.count,
            rejected: rejected.count,
          },
          pendingItems: pending.items,
          acceptedItems: accepted.items.slice(0, 10),
          lastActionResult,
        },
      };
    },
  };
}
