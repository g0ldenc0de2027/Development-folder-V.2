import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { redactSecrets } from '../core/redaction.mjs';

const execFileAsync = promisify(execFile);

function summarizeCheckRollup(rollup = []) {
  if (!Array.isArray(rollup) || rollup.length === 0) return 'NONE';
  const conclusions = rollup.map((c) => String(c?.conclusion || '').toUpperCase());
  const statuses = rollup.map((c) => String(c?.status || '').toUpperCase());
  if (conclusions.some((c) => ['FAILURE', 'TIMED_OUT', 'CANCELLED', 'ACTION_REQUIRED'].includes(c))) {
    return 'FAILURE';
  }
  if (statuses.some((s) => s && s !== 'COMPLETED')) {
    return 'PENDING';
  }
  if (conclusions.every((c) => c === 'SUCCESS' || c === 'SKIPPED' || c === 'NEUTRAL')) {
    return conclusions.some((c) => c === 'SUCCESS') ? 'SUCCESS' : 'NEUTRAL';
  }
  return 'PENDING';
}

async function queryRepoPrs(repoLabel, repoDir, ghExecutor) {
  if (!repoDir) {
    return { repoLabel, configured: false, ok: false, error: 'Repository root not configured', prs: [] };
  }
  try {
    const runGh = ghExecutor || ((args, cwd) => execFileAsync('gh', args, { cwd, timeout: 10000, windowsHide: true }));
    const { stdout } = await runGh(
      [
        'pr',
        'list',
        '--state',
        'open',
        '--limit',
        '30',
        '--json',
        'number,title,headRefName,headRefOid,baseRefOid,mergeCommit,url,mergeStateStatus,statusCheckRollup,updatedAt,isDraft',
      ],
      repoDir,
    );
    const rawPrs = JSON.parse(String(stdout || '[]'));
    const prs = (Array.isArray(rawPrs) ? rawPrs : []).map((pr) => {
      const ciStatus = summarizeCheckRollup(pr.statusCheckRollup);
      const checks = pr.statusCheckRollup || [];
      const runs = checks.map((c) => c?.runId || (typeof c?.detailsUrl === 'string' ? c.detailsUrl.match(/\/actions\/runs\/(\d+)/)?.[1] : undefined));
      const suiteRunId = checks.length && checks.every((c) => c?.status === 'COMPLETED' || (c?.state && c.state !== 'PENDING' && c.state !== 'EXPECTED')) && runs.every(Boolean)
        ? [...new Set(runs.map(String))].sort().join(',') : '';
      const mergeState = String(pr.mergeStateStatus || 'UNKNOWN').toUpperCase();
      return {
        repoLabel,
        number: pr.number,
        title: pr.title,
        headRefName: pr.headRefName,
        headRefOid: pr.headRefOid || '',
        baseRefOid: pr.baseRefOid || '',
        mergeResultSha: pr.mergeCommit?.oid || '',
        mergeResultSource: pr.mergeCommit?.oid ? 'mergeCommit' : 'unavailable',
        suiteRunId,
        url: pr.url,
        isDraft: Boolean(pr.isDraft),
        mergeStateStatus: mergeState,
        ciStatus,
        readyToSquashMerge: !pr.isDraft && ciStatus === 'SUCCESS' && mergeState === 'CLEAN',
        updatedAt: pr.updatedAt,
      };
    });
    prs.sort((a, b) => a.number - b.number);
    return { repoLabel, configured: true, ok: true, error: '', prs };
  } catch (err) {
    return {
      repoLabel,
      configured: true,
      ok: false,
      error: redactSecrets(err?.message || 'gh pr list failed'),
      prs: [],
    };
  }
}

export function buildBatchMergeSummary(repos = []) {
  const lines = ['Пакет PR, готовых к squash-merge:', ''];
  let readyTotal = 0;
  for (const r of repos) {
    const ready = (r.prs || []).filter((p) => p.readyToSquashMerge);
    if (ready.length === 0) continue;
    readyTotal += ready.length;
    lines.push(`### ${r.repoLabel}`);
    for (const p of ready) {
      lines.push(`- PR #${p.number} (${p.headRefName}) — ${p.title} [CI: ${p.ciStatus}, ${p.mergeStateStatus}] ${p.url}`);
    }
    lines.push('');
  }
  if (readyTotal === 0) {
    return 'Пока нет PR со статусом CI=SUCCESS и CLEAN одновременно.';
  }
  lines.push(`Итого готово к подтверждению владельца («Сливай»): ${readyTotal} PR.`);
  return lines.join('\n');
}

export function createPrReleaseGateModule() {
  let cachedPrs = null;

  async function refreshAll(ctx) {
    const [v2, kb] = await Promise.all([
      queryRepoPrs('Development-folder-V.2', ctx.roots.v2Root, ctx.ghExecutor),
      queryRepoPrs('Knowledge_Base', ctx.roots.kbRoot, ctx.ghExecutor),
    ]);
    const repos = [v2, kb];
    const totalOpen = repos.reduce((acc, r) => acc + r.prs.length, 0);
    const totalReady = repos.reduce((acc, r) => acc + r.prs.filter((p) => p.readyToSquashMerge).length, 0);
    cachedPrs = {
      refreshedAtUtc: new Date().toISOString(),
      repos,
      totalOpen,
      totalReady,
      batchSummaryMarkdown: buildBatchMergeSummary(repos),
    };
    return cachedPrs;
  }

  return {
    id: 'pr-release-gate',
    tools: [
      {
        name: 'app_refresh_prs',
        title: 'Refresh Open PRs & Hosted CI Status',
        description: 'Queries GitHub open PRs and Hosted CI status rollup across Development-folder-V.2 and Knowledge_Base.',
        inputSchema: {
          type: 'object',
          properties: {},
        },
        visibility: ['app'],
        async handler(_args, ctx) {
          const data = await refreshAll(ctx);
          const failedRepos = (data.repos || [])
            .filter((r) => r.ok === false)
            .map((r) => ({ repo: r.repoLabel, error: r.error || 'PR_QUERY_FAILED' }));
          await ctx.store.appendOperatorAudit(
            'refresh_prs',
            'github',
            `open=${data.totalOpen}, ready=${data.totalReady}, failed=${failedRepos.length}`,
          );
          return {
            ok: failedRepos.length === 0,
            partial: failedRepos.length > 0,
            failedRepos,
            ...data,
          };
        },
      },
      {
        name: 'app_approve_pr',
        title: 'Approve Open GitHub PR (Confirmed Gate)',
        description: 'Verifies live PR headRefOid matches expectedHeadSha and submits gh pr review --approve with explicit confirmation.',
        authPolicy: () => 'confirmed-write',
        inputSchema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            number: { type: 'integer', minimum: 1 },
            repoLabel: { type: 'string', maxLength: 80 },
            expectedHeadSha: { type: 'string', minLength: 7, maxLength: 64 },
            note: { type: 'string', maxLength: 500 },
          },
          required: ['number', 'expectedHeadSha'],
        },
        visibility: ['app'],
        async handler(args, ctx) {
          const num = Number(args?.number);
          const repoLabel = String(args?.repoLabel || 'Development-folder-V.2').trim();
          const expectedSha = String(args?.expectedHeadSha || '').trim().toLowerCase();
          if (!Number.isInteger(num) || num < 1 || !/^[0-9a-f]{7,64}$/.test(expectedSha)) {
            return { ok: false, recoverable: true, code: 'INVALID_PR_APPROVE_ARGS', guidance: 'Укажите корректный номер PR и hex headSha (≥7 символов).' };
          }
          const repoDir = repoLabel === 'Knowledge_Base' ? ctx?.roots?.kbRoot : ctx?.roots?.v2Root;
          if (!repoDir) {
            return { ok: false, recoverable: true, code: 'REPO_NOT_CONFIGURED', guidance: `Корень репозитория ${repoLabel} не настроен.` };
          }
          const runGh = typeof ctx?.ghExecutor === 'function'
            ? ctx.ghExecutor
            : (ghArgs, cwd) => execFileAsync('gh', ghArgs, { cwd, timeout: 15000, windowsHide: true });
          try {
            const viewRes = await runGh(['pr', 'view', String(num), '--json', 'headRefOid,state,isDraft,url'], repoDir);
            const pr = JSON.parse(String(viewRes?.stdout || '{}'));
            const liveSha = String(pr?.headRefOid || '').trim().toLowerCase();
            if (String(pr?.state || '').toUpperCase() !== 'OPEN' || pr?.isDraft) {
              return { ok: false, recoverable: true, code: 'PR_NOT_APPROVABLE', guidance: `PR #${num} не открыт или является черновиком.` };
            }
            if (!liveSha || !liveSha.startsWith(expectedSha)) {
              return { ok: false, recoverable: true, code: 'PR_HEAD_SHA_MISMATCH', guidance: `headSha изменился (${liveSha.slice(0, 12)} != ${expectedSha.slice(0, 12)}). Обновите дайджест.` };
            }
            const revArgs = ['pr', 'review', String(num), '--approve'];
            const note = redactSecrets(String(args?.note || '').trim()).slice(0, 500);
            if (note) revArgs.push('--body', note);
            await runGh(revArgs, repoDir);
            // Post-review TOCTOU check: fail closed if headRefOid is unreadable or changed mid-flight.
            const postViewRes = await runGh(['pr', 'view', String(num), '--json', 'headRefOid'], repoDir);
            const postSha = String(JSON.parse(String(postViewRes?.stdout || '{}'))?.headRefOid || '').trim().toLowerCase();
            if (!postSha || postSha !== liveSha) {
              cachedPrs = null;
              return {
                ok: false,
                recoverable: true,
                code: postSha ? 'PR_HEAD_SHA_CHANGED_TOCTOU' : 'PR_HEAD_SHA_UNVERIFIED_AFTER_APPROVE',
                guidance: postSha
                  ? `headSha изменился во время отправки approve (${liveSha.slice(0, 12)} -> ${postSha.slice(0, 12)}). Повторно проверьте новый коммит!`
                  : 'Не удалось подтвердить неизменность headSha после approve. Проверьте PR вручную.',
                reviewed: true,
                previousHeadSha: liveSha,
                currentHeadSha: postSha,
              };
            }
            cachedPrs = null;
            await ctx?.store?.appendOperatorAudit?.('approve_pr', `${repoLabel}#${num}`, `sha=${liveSha.slice(0, 12)}`);
            return { ok: true, number: num, repoLabel, headRefOid: liveSha, boundHeadSha: liveSha, url: String(pr?.url || ''), reviewed: true };
          } catch (err) {
            return {
              ok: false,
              recoverable: true,
              code: 'GH_APPROVE_FAILED',
              guidance: redactSecrets(String(err?.stderr || err?.message || 'gh pr review failed')).slice(0, 240),
            };
          }
        },
      },
    ],

    async getSummary(ctx) {
      const PR_CACHE_TTL_MS = 120_000;
      const cacheAgeMs = cachedPrs?.refreshedAtUtc ? (Date.now() - Date.parse(cachedPrs.refreshedAtUtc)) : Infinity;
      const cacheExpired = !cachedPrs || !Number.isFinite(cacheAgeMs) || cacheAgeMs > PR_CACHE_TTL_MS;
      if (cacheExpired && ctx.options?.skipExternalPrFetch !== true) {
        cachedPrs = await refreshAll(ctx);
      }
      const data = cachedPrs || {
        refreshedAtUtc: '',
        repos: [],
        totalOpen: 0,
        totalReady: 0,
        batchSummaryMarkdown: 'Нажмите «Обновить PR», чтобы загрузить статус GitHub.',
      };
      return {
        descriptor: {
          id: 'pr-release-gate',
          title: 'PR & Release Gate',
          shortTitle: 'PR Gate',
          order: 50,
          sprint: 1,
          status: 'active',
          badge: `${data.totalReady}/${data.totalOpen}`,
        },
        alerts: data.repos.filter((r) => r.ok === false).map((r) => ({
          severity: 'danger', code: 'PR_QUERY_FAILED', title: 'Ошибка запроса PR · ' + r.repoLabel, message: r.error,
        })),
        data,
      };
    },
  };
}
