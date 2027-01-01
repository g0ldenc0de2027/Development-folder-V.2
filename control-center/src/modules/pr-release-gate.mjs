import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { redactSecrets } from '../core/redaction.mjs';
import {
  evaluateSelfHostedRunnerSafety,
  formatRunnerInventory,
  resolveCiStrategy,
  validateRunnerRepoSlug,
} from '../core/self-hosted-runner-policy.mjs';
import {
  buildAlpLutClientEnvelope,
  evaluateReleasePassport,
} from '../core/alp-lut-release-passport.mjs';
import { analyzeRepoStructuralDiff } from '../core/pr-structural-diff.mjs';
import {
  computeDelimiterAwareStructuralDiff,
  getLanguageSyntaxConfig,
} from '../core/structural-ast-diff.mjs';

export function checkPrReleaseReadiness({ lhs = '', rhs = '', lang = 'js', exactSecurityMode = false, ignoreTrailingTokens = false } = {}) {
  return {
    syntaxConfig: getLanguageSyntaxConfig(lang),
    structuralDiff: computeDelimiterAwareStructuralDiff(lhs, rhs, { lang, exactSecurityMode, ignoreTrailingTokens }),
  };
}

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
  let cachedRunnerState = null;
  let cachedStructuralDiff = null;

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
      {
        name: 'app_self_hosted_runner_action',
        title: 'Adaptive CI Strategy & On-Demand Private Runner Manager',
        description: 'Inspects GitHub repository visibility and account plan, recommends cloud-public / cloud-lean / hybrid-private CI strategy, and manages on-demand self-hosted runners strictly on PRIVATE repositories.',
        authPolicy: (args) => {
          const act = String(args?.action || '').trim();
          if (act === 'status' || act === 'preflight') return 'authenticated-read';
          if (act === 'drain') return 'confirmed-write';
          return 'authenticated-write';
        },
        inputSchema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            action: { type: 'string', enum: ['status', 'preflight', 'drain'] },
            repoSlug: { type: 'string', minLength: 3, maxLength: 120 },
            runnerDir: { type: 'string', maxLength: 260 },
            billingBlocked: { type: 'boolean' },
            storageBlocked: { type: 'boolean' },
            idleTimeoutSec: { type: 'integer', minimum: 5, maximum: 120 },
            maxWaitSec: { type: 'integer', minimum: 30, maximum: 1200 },
          },
          required: ['action', 'repoSlug'],
        },
        visibility: ['app'],
        async handler(args, ctx) {
          const action = String(args?.action || '').trim();
          const slugCheck = validateRunnerRepoSlug(args?.repoSlug);
          if (!slugCheck.ok) {
            return {
              ok: false,
              recoverable: true,
              code: slugCheck.code,
              guidance: 'Укажите корректный репозиторий в формате owner/repo.',
            };
          }
          const repoSlug = slugCheck.normalized;
          const runGh = typeof ctx?.ghExecutor === 'function'
            ? ctx.ghExecutor
            : (ghArgs, cwd) => execFileAsync('gh', ghArgs, { cwd, timeout: 15000, windowsHide: true });
          const cwd = ctx?.roots?.v2Root || process.cwd();

          let isPrivate;
          let visibility = '';
          let githubPlan = 'unknown';
          try {
            const viewRes = await runGh(['repo', 'view', repoSlug, '--json', 'nameWithOwner,isPrivate,visibility'], cwd);
            const meta = JSON.parse(String(viewRes?.stdout || '{}'));
            isPrivate = meta?.isPrivate;
            visibility = String(meta?.visibility || '').toUpperCase();
          } catch (err) {
            const errMsg = redactSecrets(String(err?.stderr || err?.message || 'gh repo view failed')).slice(0, 240);
            const safety = evaluateSelfHostedRunnerSafety({ repoSlug, isPrivate: undefined, visibility: 'UNKNOWN', runnerDir: args?.runnerDir, action });
            const strategy = resolveCiStrategy({
              repoSlug,
              isPrivate: undefined,
              visibility: 'UNKNOWN',
              githubPlan: 'unknown',
              billingBlocked: args?.billingBlocked === true,
              storageBlocked: args?.storageBlocked === true,
            });
            cachedRunnerState = {
              repoSlug,
              checkedAtUtc: new Date().toISOString(),
              githubPlan,
              visibility: 'UNKNOWN',
              safety,
              strategy,
              runners: null,
              error: errMsg,
            };
            return {
              ok: false,
              recoverable: true,
              action,
              repoSlug,
              githubPlan,
              visibility: 'UNKNOWN',
              code: safety.code,
              guidance: `${safety.reason} (${errMsg})`,
              safety,
              strategy,
              runners: null,
            };
          }

          try {
            const owner = repoSlug.split('/')[0];
            const userRes = await runGh(['api', 'user', '--jq', '{login: .login, plan: .plan.name}'], cwd);
            const userMeta = JSON.parse(String(userRes?.stdout || '{}'));
            const login = String(userMeta?.login || '').trim().toLowerCase();
            if (login && login === owner.toLowerCase()) {
              const rawPlan = String(userMeta?.plan || '').trim().toLowerCase();
              if (rawPlan && rawPlan !== 'null') githubPlan = rawPlan;
            } else if (owner) {
              const orgRes = await runGh(['api', `orgs/${owner}`, '--jq', '.plan.name'], cwd);
              const orgPlan = String(orgRes?.stdout || '').trim().toLowerCase();
              if (orgPlan && orgPlan !== 'null') githubPlan = orgPlan;
            }
          } catch {
            githubPlan = 'unknown';
          }

          const safety = evaluateSelfHostedRunnerSafety({
            repoSlug,
            isPrivate,
            visibility,
            runnerDir: args?.runnerDir,
            action,
          });
          const strategy = resolveCiStrategy({
            repoSlug,
            isPrivate,
            visibility,
            githubPlan,
            billingBlocked: args?.billingBlocked === true,
            storageBlocked: args?.storageBlocked === true,
          });
          const nowIso = new Date().toISOString();

          if (action === 'preflight') {
            cachedRunnerState = { repoSlug, checkedAtUtc: nowIso, githubPlan, visibility, safety, strategy, runners: null };
            if (!safety.allowed) {
              return {
                ok: false,
                recoverable: true,
                action,
                repoSlug,
                isPrivate,
                visibility,
                githubPlan,
                code: safety.code,
                guidance: safety.reason,
                safety,
                strategy,
              };
            }
            return { ok: true, action, repoSlug, isPrivate, visibility, githubPlan, safety, strategy };
          }

          if (action === 'status') {
            let runners = formatRunnerInventory([], { nowIso });
            let runnerError = '';
            if (safety.allowed) {
              try {
                const runnersRes = await runGh(['api', `repos/${repoSlug}/actions/runners`], cwd);
                const parsed = JSON.parse(String(runnersRes?.stdout || '{}'));
                runners = formatRunnerInventory(parsed?.runners || [], { nowIso });
              } catch (err) {
                runnerError = redactSecrets(String(err?.stderr || err?.message || 'runner inventory failed')).slice(0, 200);
              }
            }
            cachedRunnerState = { repoSlug, checkedAtUtc: nowIso, githubPlan, visibility, safety, strategy, runners, error: runnerError };
            return {
              ok: true,
              action,
              repoSlug,
              isPrivate,
              visibility,
              githubPlan,
              safety,
              strategy,
              runners,
              ...(runnerError ? { warning: runnerError } : {}),
            };
          }

          // action === 'drain' — HARD FAIL-CLOSED before launching any runner process.
          if (!safety.allowed) {
            cachedRunnerState = { repoSlug, checkedAtUtc: nowIso, githubPlan, visibility, safety, strategy, runners: null };
            return {
              ok: false,
              recoverable: true,
              action,
              repoSlug,
              isPrivate,
              visibility,
              githubPlan,
              code: safety.code,
              guidance: safety.reason,
              safety,
              strategy,
            };
          }

          const idleTimeoutSec = Number.isInteger(args?.idleTimeoutSec) ? args.idleTimeoutSec : 25;
          const maxWaitSec = Number.isInteger(args?.maxWaitSec) ? args.maxWaitSec : 600;
          const runDrain = typeof ctx?.runnerExecutor === 'function'
            ? ctx.runnerExecutor
            : async (params) => {
              // Always execute ONLY the trusted fixed launcher inside the control-plane checkout.
              // Caller-supplied runnerDir is passed strictly as data (env), never as a script path.
              const trustedScript = path.join(cwd, 'scripts', 'runner-on-demand.ps1');
              if (!fs.existsSync(trustedScript)) {
                throw Object.assign(new Error('RUNNER_SCRIPT_NOT_FOUND'), { code: 'RUNNER_SCRIPT_NOT_FOUND' });
              }
              const childEnv = { ...process.env };
              if (params.runnerDir) childEnv.DF_RUNNER_DIR = params.runnerDir;
              return execFileAsync(
                'pwsh',
                [
                  '-NoProfile',
                  '-ExecutionPolicy',
                  'Bypass',
                  '-File',
                  trustedScript,
                  '-Repo',
                  params.repoSlug,
                  '-IdleTimeoutSec',
                  String(params.idleTimeoutSec),
                  '-MaxWaitSec',
                  String(params.maxWaitSec),
                ],
                { cwd, env: childEnv, timeout: (params.maxWaitSec + 30) * 1000, windowsHide: true },
              );
            };

          try {
            const drainRes = await runDrain({
              repoSlug,
              runnerDir: args?.runnerDir ? String(args.runnerDir).trim() : '',
              idleTimeoutSec,
              maxWaitSec,
            });
            const sameRepoInventory = cachedRunnerState?.repoSlug === repoSlug ? (cachedRunnerState.runners || null) : null;
            cachedRunnerState = { repoSlug, checkedAtUtc: nowIso, githubPlan, visibility, safety, strategy, runners: sameRepoInventory };
            await ctx?.store?.appendOperatorAudit?.('self_hosted_runner_drain', repoSlug, `plan=${githubPlan}, mode=${strategy.mode}`);
            return {
              ok: true,
              action,
              repoSlug,
              isPrivate,
              visibility,
              githubPlan,
              safety,
              strategy,
              output: redactSecrets(String(drainRes?.stdout || '')).slice(-600),
            };
          } catch (err) {
            return {
              ok: false,
              recoverable: true,
              code: err?.code === 'RUNNER_SCRIPT_NOT_FOUND' ? 'RUNNER_SCRIPT_NOT_FOUND' : 'RUNNER_DRAIN_FAILED',
              guidance: redactSecrets(String(err?.stderr || err?.message || 'Runner drain failed')).slice(0, 240),
              safety,
              strategy,
            };
          }
        },
      },
      {
        name: 'app_release_passport_action',
        title: 'ALP-LUT Client Envelope & Release Passport (IMP-0163)',
        description: 'Builds/validates an ALP-LUT client envelope (OCI-002 HPKE/P-256) or evaluates a Release Passport with G7!=G9!=G10 separation, Windows 2nd-PC QA, SQLite soak, and supply-chain pins.',
        authPolicy: (args) => {
          const act = String(args?.action || '').trim();
          return ['evaluate_passport', 'build_alp_lut_envelope'].includes(act)
            ? 'authenticated-read'
            : 'authenticated-write';
        },
        inputSchema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            action: { type: 'string', enum: ['evaluate_passport', 'build_alp_lut_envelope', 'analyze_structural_diff'] },
            payload: { type: 'object', additionalProperties: true },
          },
          required: ['action'],
        },
        visibility: ['app'],
        async handler(args, ctx) {
          const action = String(args?.action || '').trim();
          const payload = args?.payload && typeof args.payload === 'object' && !Array.isArray(args.payload)
            ? args.payload
            : {};
          if (action === 'build_alp_lut_envelope') {
            return buildAlpLutClientEnvelope(payload);
          }
          if (action === 'evaluate_passport') {
            const generatedAt = payload.generatedAt || new Date().toISOString();
            return evaluateReleasePassport({ ...payload, generatedAt });
          }
          if (action === 'analyze_structural_diff') {
            const repoRoot = payload.repoRoot || ctx?.roots?.v2Root || ctx?.workspaceRoot || '';
            return analyzeRepoStructuralDiff({
              repoRoot,
              baseRef: String(payload.baseRef || ''),
              headRef: String(payload.headRef || ''),
            });
          }
          return { ok: false, recoverable: true, code: 'INVALID_RELEASE_PASSPORT_ACTION', guidance: `Unsupported action: ${action}` };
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
      const fetchState = cachedPrs ? 'FETCHED' : 'NOT_FETCHED';
      const data = {
        ...(cachedPrs || {
          refreshedAtUtc: '',
          repos: [],
          totalOpen: 0,
          totalReady: 0,
          batchSummaryMarkdown: 'Нажмите «Обновить PR», чтобы загрузить статус GitHub.',
        }),
        fetchState,
        runnerManager: cachedRunnerState || {
          repoSlug: '',
          checkedAtUtc: '',
          githubPlan: '',
          visibility: '',
          safety: null,
          strategy: null,
          runners: null,
        },
      };
      const DIFF_CACHE_TTL_MS = 60_000;
      const diffRepoRoot = ctx?.roots?.v2Root || ctx?.workspaceRoot || '';
      const nowDiffMs = Date.now();
      if (!cachedStructuralDiff || cachedStructuralDiff.repoRoot !== diffRepoRoot || (nowDiffMs - cachedStructuralDiff.atMs) > DIFF_CACHE_TTL_MS) {
        const diffSummary = await analyzeRepoStructuralDiff({ repoRoot: diffRepoRoot });
        cachedStructuralDiff = { repoRoot: diffRepoRoot, atMs: nowDiffMs, summary: diffSummary };
      }
      data.structuralDiffSummary = {
        ...cachedStructuralDiff.summary,
        openPrs: data.totalOpen,
        checker: 'analyzeRepoStructuralDiff',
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
