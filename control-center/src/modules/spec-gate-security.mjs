import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import { discoverWorkspaceTargets, resolveTargetPathById, runDfCli } from '../core/df-runner.mjs';
import { buildProjectEvidenceReadModel } from '../core/evidence-read-model.mjs';

const execFileAsync = promisify(execFile);

async function readGitHeadSha(projectRoot) {
  const env = { ...process.env };
  for (const k of Object.keys(env)) {
    if (k.toUpperCase().startsWith('GIT_')) delete env[k];
  }
  env.GCM_INTERACTIVE = 'never';
  try {
    const { stdout } = await execFileAsync('git', ['-C', projectRoot, 'rev-parse', 'HEAD'], {
      env,
      timeout: 4000,
      windowsHide: true,
    });
    const sha = String(stdout || '').trim();
    return /^[0-9a-f]{40}$/i.test(sha) ? sha : '';
  } catch {
    return '';
  }
}

export function createSpecGateSecurityModule() {
  let lastCheck = null;

  return {
    id: 'spec-gate-security',
    tools: [
      {
        name: 'app_engineering_check',
        title: 'Run Spec, Deps, SBOM, or Quality Gate Check',
        description: 'Runs Spec Lint, Spec Converge, Deps Audit, CycloneDX SBOM, Task Audit, or background Quality Gate.',
        inputSchema: {
          type: 'object',
          properties: {
            check: {
              type: 'string',
              enum: ['spec_lint', 'spec_converge', 'deps_audit', 'deps_sbom', 'task_audit', 'run_quality_gate'],
            },
            targetId: { type: 'string' },
            tier: { type: 'string', enum: ['C1', 'C2', 'C3'] },
            strict: { type: 'boolean' },
            scanVulnerabilities: { type: 'boolean' },
          },
          required: ['check'],
        },
        visibility: ['app'],
        async handler(args, ctx) {
          const { roots, store, supervisor } = ctx;
          const check = String(args?.check || '');
          const targets = await discoverWorkspaceTargets(roots);
          const targetPath = resolveTargetPathById(targets, args?.targetId, roots.v2Root);

          if (check === 'run_quality_gate') {
            if (!roots.v2Root) throw new Error('V2_ROOT_NOT_CONFIGURED');
            const gateScript = path.join(targetPath, 'scripts', 'quality-gate.ps1');
            const job = supervisor.launchPowershellJob({
              kind: 'quality_gate',
              ticketId: String(args?.targetId || 'v2:main'),
              agent: 'local_gate',
              cwd: targetPath,
              scriptPath: gateScript,
              args: [],
            });
            await store.appendOperatorAudit('run_quality_gate', String(args?.targetId || 'v2:main'), `job=${job.jobId}`);
            return { ok: true, backgroundJob: job };
          }

          let cliArgs = [];
          if (check === 'spec_lint') {
            cliArgs = ['spec', 'lint', '-ProjectRoot', targetPath, '-Json'];
            if (args?.strict) cliArgs.push('-Strict');
          } else if (check === 'spec_converge') {
            cliArgs = ['spec', 'converge', '-ProjectRoot', targetPath, '-Json'];
          } else if (check === 'deps_audit') {
            cliArgs = ['deps', 'audit', '-ProjectRoot', targetPath, '-Tier', String(args?.tier || 'C2'), '-Json'];
            if (args?.scanVulnerabilities) cliArgs.push('-ScanVulnerabilities');
          } else if (check === 'deps_sbom') {
            cliArgs = ['deps', 'sbom', '-ProjectRoot', targetPath, '-Json'];
          } else if (check === 'task_audit') {
            cliArgs = ['task', 'audit', '-Json'];
          } else {
            throw new Error(`UNSUPPORTED_ENGINEERING_CHECK:${check}`);
          }

          const timeoutMs = check === 'deps_audit' && args?.scanVulnerabilities ? 90000 : 25000;
          const res = await runDfCli(roots, cliArgs, { cwd: targetPath, timeoutMs });
          lastCheck = {
            check,
            targetId: String(args?.targetId || 'v2:main'),
            timestampUtc: new Date().toISOString(),
            ...res,
          };
          await store.appendOperatorAudit(check, String(args?.targetId || 'v2:main'), `ok=${res.ok}`);
          return lastCheck;
        },
      },
    ],

    async getSummary(ctx) {
      const targets = typeof ctx.getWorkspaceTargets === 'function'
        ? await ctx.getWorkspaceTargets()
        : await discoverWorkspaceTargets(ctx.roots);
      let evidenceReadModel = null;
      const alerts = [];
      if (ctx.roots?.v2Root) {
        try {
          const currentHeadSha = await readGitHeadSha(ctx.roots.v2Root);
          evidenceReadModel = buildProjectEvidenceReadModel({
            projectRoot: ctx.roots.v2Root,
            projectId: 'v2:main',
            currentHeadSha: currentHeadSha || undefined,
          });
          if (evidenceReadModel?.counts?.staleCount > 0) {
            alerts.push({
              severity: 'warn',
              code: 'EVIDENCE_STALE',
              title: `Устаревшие доказательства ТЗ: ${evidenceReadModel.counts.staleCount}`,
              message: 'HEAD SHA изменился с момента последнего прогона приёмки.',
            });
          }
        } catch (err) {
          alerts.push({
            severity: 'warn',
            code: 'EVIDENCE_READ_FAILED',
            title: 'Не удалось прочитать модель доказательств ТЗ',
            message: String(err?.message || 'Ошибка чтения spec/traceability'),
          });
        }
      }
      if (lastCheck && lastCheck.ok === false) {
        alerts.push({
          severity: 'warn',
          code: 'SPEC_GATE_LAST_CHECK_FAIL',
          title: `Последняя проверка ${lastCheck.check} завершилась с ошибкой`,
          message: String(lastCheck.stderr || lastCheck.gateStatus || 'Проверьте вкладку ТЗ, Гейты и Deps.'),
        });
      }
      return {
        descriptor: {
          id: 'spec-gate-security',
          group: 'engineering',
          title: 'ТЗ, Гейты и Deps',
          shortTitle: 'ТЗ & Deps',
          icon: '⛨',
          order: 70,
          status: 'active',
          badge: lastCheck ? (lastCheck.ok ? 'PASS' : 'WARN') : 'Ready',
        },
        alerts,
        data: {
          targets,
          lastCheck,
          evidenceReadModel,
        },
      };
    },
  };
}
