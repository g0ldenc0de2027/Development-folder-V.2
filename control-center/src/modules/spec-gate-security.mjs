import path from 'node:path';
import { discoverWorkspaceTargets, resolveTargetPathById, runDfCli } from '../core/df-runner.mjs';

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
        alerts: [],
        data: {
          targets,
          lastCheck,
        },
      };
    },
  };
}
