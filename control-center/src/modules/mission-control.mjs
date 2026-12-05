import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { resolvePwshExecutable } from '../core/process-supervisor.mjs';
import { redactSecrets } from '../core/redaction.mjs';

const execFileAsync = promisify(execFile);

export function createMissionControlModule() {
  let cachedDoctor = null;

  return {
    id: 'mission-control',
    tools: [
      {
        name: 'app_wave_action',
        title: 'Execute Wave or Queue Control Action',
        description: 'Run wave, pause/resume queue, stop a specific process job, or emergency stop all active jobs.',
        inputSchema: {
          type: 'object',
          properties: {
            action: { type: 'string', enum: ['run_wave', 'pause_queue', 'resume_queue', 'stop_process', 'emergency_stop_all'] },
            manifestName: { type: 'string' },
            maxParallel: { type: 'integer', minimum: 1, maximum: 8 },
            enableFailover: { type: 'boolean' },
            jobId: { type: 'string' },
          },
          required: ['action'],
        },
        visibility: ['app'],
        async handler(args, ctx) {
          const action = String(args?.action || '');
          const { store, supervisor, roots } = ctx;

          if (action === 'pause_queue' || action === 'resume_queue') {
            const cfg = await store.readControlConfig();
            cfg.queuePaused = action === 'pause_queue';
            const saved = await store.writeControlConfig(cfg);
            await store.appendOperatorAudit(action, 'queue', `queuePaused=${saved.queuePaused}`);
            return { ok: true, action, queuePaused: saved.queuePaused };
          }

          if (action === 'stop_process') {
            const jobId = String(args?.jobId || '');
            const res = await supervisor.stopJob(jobId);
            await store.appendOperatorAudit('stop_process', jobId, res.stopped ? 'stopped' : res.reason);
            return { ok: res.stopped, ...res };
          }

          if (action === 'emergency_stop_all') {
            const res = await supervisor.emergencyStopAll();
            const cfg = await store.readControlConfig();
            cfg.queuePaused = true;
            await store.writeControlConfig(cfg);
            await store.appendOperatorAudit('emergency_stop_all', 'fleet', `Stopped ${res.stoppedCount} active jobs and paused queue`);
            return { ok: true, ...res, queuePaused: true };
          }

          if (action === 'run_wave') {
            if (!roots.hubRoot) throw new Error('HUB_ROOT_NOT_CONFIGURED');
            const cfg = await store.readControlConfig();
            if (cfg.queuePaused) {
              throw new Error('QUEUE_PAUSED_RESUME_BEFORE_RUN');
            }
            const manifestName = String(args?.manifestName || 'tickets-manifest.json');
            if (!/^tickets[a-zA-Z0-9._-]*\.json$/.test(manifestName)) {
              throw new Error('INVALID_MANIFEST_NAME');
            }
            const manifestPath = path.join(roots.hubRoot, manifestName);
            const scriptPath = path.join(roots.hubRoot, 'Invoke-AutoOrchestrator.ps1');
            const maxParallel = Number(args?.maxParallel) || cfg.maxParallelWave || 3;
            const jobArgs = [
              '-Action', 'RunWave',
              '-ManifestPath', manifestPath,
              '-MaxParallel', String(maxParallel),
              '-TimeoutMinutes', String(cfg.defaultTimeoutMinutes || 25),
              '-MaxAttempts', String(cfg.defaultMaxAttempts || 2),
              '-ControlConfigPath', store.controlConfigPath,
            ];
            if (args?.enableFailover ?? cfg.enableFailover) {
              jobArgs.push('-EnableFailover');
            }
            const job = supervisor.launchPowershellJob({
              kind: 'run_wave',
              ticketId: manifestName,
              agent: 'auto',
              cwd: roots.hubRoot,
              scriptPath,
              args: jobArgs,
            });
            await store.appendOperatorAudit('run_wave', manifestName, `Started job ${job.jobId} (maxParallel=${maxParallel})`);
            return { ok: true, job };
          }

          throw new Error(`UNSUPPORTED_WAVE_ACTION:${action}`);
        },
      },
      {
        name: 'app_run_doctor',
        title: 'Run Ecosystem Health Doctor',
        description: 'Checks V2 df doctor / worktree hygiene, KB availability, and Hub orchestrator health.',
        inputSchema: {
          type: 'object',
          properties: {},
        },
        visibility: ['app'],
        async handler(_args, ctx) {
          const { roots, store } = ctx;
          const checks = [];
          const pwsh = resolvePwshExecutable();

          if (roots.v2Root) {
            const dfScript = path.join(roots.v2Root, 'scripts', 'df.ps1');
            try {
              const { stdout } = await execFileAsync(pwsh, ['-NoLogo', '-NoProfile', '-File', dfScript, 'doctor'], {
                cwd: roots.v2Root,
                timeout: 10000,
                windowsHide: true,
              });
              const clean = redactSecrets(String(stdout || '').trim());
              checks.push({ id: 'v2_doctor', label: 'Development folder V.2 Doctor', ok: true, detail: clean.slice(0, 600) });
            } catch (err) {
              checks.push({ id: 'v2_doctor', label: 'Development folder V.2 Doctor', ok: false, detail: redactSecrets(err?.message || 'doctor failed') });
            }
          } else {
            checks.push({ id: 'v2_doctor', label: 'Development folder V.2 Doctor', ok: false, detail: 'v2Root not configured' });
          }

          if (roots.kbRoot) {
            try {
              await fs.access(path.join(roots.kbRoot, 'knowledge-base.json'));
              checks.push({ id: 'kb_root', label: 'Knowledge_Base Repository', ok: true, detail: 'knowledge-base.json present' });
            } catch {
              checks.push({ id: 'kb_root', label: 'Knowledge_Base Repository', ok: false, detail: 'knowledge-base.json missing' });
            }
          }

          if (roots.hubRoot) {
            try {
              await fs.access(path.join(roots.hubRoot, 'Invoke-AutoOrchestrator.ps1'));
              checks.push({ id: 'hub_orch', label: 'Release Hub Orchestrator', ok: true, detail: 'Invoke-AutoOrchestrator.ps1 ready' });
            } catch {
              checks.push({ id: 'hub_orch', label: 'Release Hub Orchestrator', ok: false, detail: 'Invoke-AutoOrchestrator.ps1 missing' });
            }
          }

          cachedDoctor = {
            checkedAtUtc: new Date().toISOString(),
            allOk: checks.every((c) => c.ok),
            checks,
          };
          await store.appendOperatorAudit('run_doctor', 'ecosystem', `allOk=${cachedDoctor.allOk}`);
          return cachedDoctor;
        },
      },
    ],

    async getSummary(ctx) {
      const jobs = ctx.supervisor.listJobs();
      const activeJobs = jobs.filter((j) => j.status === 'running');
      const externalProcesses = ctx.options?.includeExternal === false
        ? []
        : await ctx.supervisor.discoverExternalProcesses();
      const alerts = [];
      if (ctx.controlConfig.queuePaused) {
        alerts.push({
          severity: 'warn',
          code: 'QUEUE_PAUSED',
          title: 'Очередь на паузе',
          message: 'Новые тикеты и волны не запускаются до снятия паузы.',
        });
      }
      return {
        descriptor: {
          id: 'mission-control',
          title: 'Mission Control',
          shortTitle: 'Mission',
          order: 10,
          sprint: 1,
          status: 'active',
          badge: String(activeJobs.length + externalProcesses.length),
        },
        alerts,
        data: {
          queuePaused: ctx.controlConfig.queuePaused,
          activeJobs,
          recentJobs: jobs.slice(0, 12),
          externalProcesses,
          lastDoctor: cachedDoctor,
        },
      };
    },
  };
}
