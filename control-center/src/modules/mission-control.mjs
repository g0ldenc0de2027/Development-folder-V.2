import os from 'node:os';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { resolvePwshExecutable } from '../core/process-supervisor.mjs';
import { redactSecrets } from '../core/redaction.mjs';

const execFileAsync = promisify(execFile);

async function countJsonPrefix(dirPath, prefix) {
  try {
    const entries = await fs.readdir(dirPath, { withFileTypes: true });
    return entries.filter((e) => e.isFile() && e.name.startsWith(prefix) && e.name.endsWith('.json')).length;
  } catch {
    return 0;
  }
}

async function readTemplateInboxSummary(v2Root) {
  if (!v2Root) {
    return { configured: false, pendingCount: 0, acceptedCount: 0, rejectedCount: 0 };
  }
  const inboxBase = path.join(v2Root, 'data', 'template-inbox');
  const [pendingCount, acceptedCount, rejectedCount] = await Promise.all([
    countJsonPrefix(path.join(inboxBase, 'pending'), 'IMP-'),
    countJsonPrefix(path.join(inboxBase, 'accepted'), 'IMP-'),
    countJsonPrefix(path.join(inboxBase, 'rejected'), 'IMP-'),
  ]);
  return { configured: true, pendingCount, acceptedCount, rejectedCount };
}

async function findBinaryOnPath(name) {
  const exts = process.platform === 'win32' ? ['.exe', '.cmd', ''] : [''];
  const pathDirs = String(process.env.PATH || '').split(path.delimiter).filter(Boolean);
  for (const dir of pathDirs) {
    for (const ext of exts) {
      const candidate = path.join(dir, `${name}${ext}`);
      try {
        const st = await fs.stat(candidate);
        if (!st.isFile()) continue;
        return true;
      } catch {}
    }
  }
  return false;
}

async function detectSupplyChainStatus() {
  const [trivy, syft] = await Promise.all([findBinaryOnPath('trivy'), findBinaryOnPath('syft')]);
  const cacheRoots = [];
  if (process.env.TRIVY_CACHE_DIR) cacheRoots.push(process.env.TRIVY_CACHE_DIR);
  if (process.env.LOCALAPPDATA) cacheRoots.push(path.join(process.env.LOCALAPPDATA, 'trivy'));
  if (process.env.XDG_CACHE_HOME) cacheRoots.push(path.join(process.env.XDG_CACHE_HOME, 'trivy'));
  if (process.platform === 'darwin') cacheRoots.push(path.join(os.homedir(), 'Library', 'Caches', 'trivy'));
  cacheRoots.push(path.join(os.homedir(), '.cache', 'trivy'));

  let trivyDbPresent = false;
  let trivyDbUpdatedAtUtc = null;
  let trivyDbSizeMb = null;
  for (const base of cacheRoots) {
    const dbPath = path.join(base, 'db', 'trivy.db');
    try {
      const st = await fs.stat(dbPath);
      if (st.isFile() && st.size > 0) {
        trivyDbPresent = true;
        trivyDbUpdatedAtUtc = st.mtime.toISOString();
        trivyDbSizeMb = Number((st.size / (1024 * 1024)).toFixed(1));
        break;
      }
    } catch {}
  }
  return { trivy, syft, trivyDbPresent, trivyDbUpdatedAtUtc, trivyDbSizeMb };
}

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
            const saved = await store.mutateControlConfig((cfg) => {
              cfg.queuePaused = action === 'pause_queue';
              return cfg;
            });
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
            let pauseError = null;
            try {
              await store.mutateControlConfig((cfg) => {
                cfg.queuePaused = true;
                return cfg;
              });
            } catch {
              // Never inspect an arbitrary rejection before attempting the stop.
              pauseError = 'QUEUE_PAUSE_FAILED';
            }
            const pauseSaved = pauseError === null;
            let res;
            try {
              res = await supervisor.emergencyStopAll();
            } catch {
              res = { allStopped: false, stoppedCount: 0, failedCount: 1, stopError: 'EMERGENCY_STOP_FAILED' };
            }
            let auditError = null;
            try {
              await store.appendOperatorAudit(
                'emergency_stop_all',
                'fleet',
                `pauseSaved=${pauseSaved}; stopped=${res.stoppedCount}, failed=${res.failedCount}`,
              );
            } catch {
              auditError = 'OPERATOR_AUDIT_FAILED';
            }
            return {
              ...res, ok: pauseSaved && res.allStopped && !auditError,
              queuePaused: pauseSaved, pauseSaved, pauseError, auditError,
            };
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
              const { stdout } = await execFileAsync(pwsh, ['-NoLogo', '-NoProfile', '-File', dfScript, 'doctor', '-Json'], {
                cwd: roots.v2Root,
                timeout: 30000,
                windowsHide: true,
              });
              const clean = redactSecrets(String(stdout || '').replace(/^\uFEFF/, '').trim());
              let docJson = null;
              try { docJson = JSON.parse(clean); } catch {}
              const docOk = Boolean(docJson && docJson.status === 'pass');
              const detail = docJson
                ? `status=${docJson.status}, mode=${docJson.mode || 'standard'}`
                : 'INVALID_DOCTOR_JSON';
              checks.push({ id: 'v2_doctor', label: 'Development folder V.2 Doctor', ok: docOk, detail, data: docJson });
            } catch (err) {
              checks.push({ id: 'v2_doctor', label: 'Development folder V.2 Doctor', ok: false, detail: redactSecrets(err?.message || 'doctor failed') });
            }
          } else {
            checks.push({ id: 'v2_doctor', label: 'Development folder V.2 Doctor', ok: false, detail: 'v2Root not configured' });
          }

          if (roots.kbRoot) {
            try {
              const [catRaw, lockRaw] = await Promise.all([
                fs.readFile(path.join(roots.kbRoot, 'knowledge', 'catalog.json'), 'utf8'),
                fs.readFile(path.join(roots.kbRoot, 'rules', 'policy-lock.json'), 'utf8'),
              ]);
              const catObj = JSON.parse(catRaw.replace(/^\uFEFF/, ''));
              const lockObj = JSON.parse(lockRaw.replace(/^\uFEFF/, ''));
              if (!catObj || typeof catObj !== 'object' || !lockObj || typeof lockObj !== 'object') {
                throw new Error('INVALID_KB_JSON');
              }
              checks.push({ id: 'kb_root', label: 'Knowledge_Base Repository', ok: true, detail: 'knowledge/catalog.json and rules/policy-lock.json parsed cleanly' });
            } catch {
              checks.push({ id: 'kb_root', label: 'Knowledge_Base Repository', ok: false, detail: 'knowledge/catalog.json or rules/policy-lock.json missing or invalid JSON' });
            }
          } else {
            checks.push({ id: 'kb_root', label: 'Knowledge_Base Repository', ok: false, detail: 'Shared KB not configured' });
          }

          if (roots.v2Root) {
            const inboxSummary = await readTemplateInboxSummary(roots.v2Root);
            checks.push({
              id: 'template_inbox',
              label: 'Template Feedback Inbox',
              ok: true,
              detail: `pending=${inboxSummary.pendingCount}, accepted=${inboxSummary.acceptedCount}, rejected=${inboxSummary.rejectedCount}`,
            });

            const regScript = path.join(roots.v2Root, 'scripts', 'verify-studio-registry.ps1');
            try {
              await fs.access(regScript);
              try {
                const { stdout } = await execFileAsync(pwsh, ['-NoLogo', '-NoProfile', '-File', regScript, '-RepoRoot', roots.v2Root, '-Json'], {
                  cwd: roots.v2Root,
                  timeout: 15000,
                  windowsHide: true,
                });
                const reg = JSON.parse(String(stdout || '').replace(/^\uFEFF/, '').trim());
                checks.push({
                  id: 'studio_registry',
                  label: 'Studio Capabilities Registry',
                  ok: reg.status === 'pass',
                  detail: `cli=${reg.cliCount}, mcp=${reg.mcpCount}, profiles=${reg.profileCount}`,
                });
              } catch (err) {
                checks.push({
                  id: 'studio_registry',
                  label: 'Studio Capabilities Registry',
                  ok: false,
                  detail: redactSecrets(err?.message || 'studio-registry check failed'),
                });
              }
            } catch {
              checks.push({ id: 'studio_registry', label: 'Studio Capabilities Registry', ok: false, detail: 'scripts/verify-studio-registry.ps1 missing' });
            }

            const readyScript = path.join(roots.v2Root, 'scripts', 'studio-readiness.ps1');
            try {
              await fs.access(readyScript);
              try {
                const { stdout } = await execFileAsync(pwsh, ['-NoLogo', '-NoProfile', '-File', readyScript, '-ProjectRoot', roots.v2Root, '-Json'], {
                  cwd: roots.v2Root,
                  timeout: 30000,
                  windowsHide: true,
                });
                const rdy = JSON.parse(String(stdout || '').replace(/^\uFEFF/, '').trim());
                checks.push({
                  id: 'studio_readiness',
                  label: 'Studio Readiness Scorecard',
                  ok: Boolean(rdy?.overallStatus && rdy.overallStatus !== 'blocked'),
                  detail: `overall=${rdy.overallStatus}`,
                  data: rdy,
                });
              } catch (err) {
                checks.push({
                  id: 'studio_readiness',
                  label: 'Studio Readiness Scorecard',
                  ok: false,
                  detail: redactSecrets(err?.message || 'studio-readiness check failed'),
                });
              }
            } catch {
              checks.push({ id: 'studio_readiness', label: 'Studio Readiness Scorecard', ok: false, detail: 'scripts/studio-readiness.ps1 missing' });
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
          const failedNames = checks.filter((c) => !c.ok).map((c) => c.id || c.name || c.title).filter(Boolean);
          return {
            ...cachedDoctor,
            ok: cachedDoctor.allOk,
            ...(cachedDoctor.allOk ? {} : { error: `DOCTOR_CHECKS_FAILED${failedNames.length ? `: ${failedNames.join(', ')}` : ''}` }),
          };
        },
      },
      {
        name: 'app_project_viewer_action',
        title: 'Control Project Viewer V2 Server & Snapshots',
        description: 'Status, start, restart, stop, or refresh live summary from local Project Viewer V2 daemon.',
        inputSchema: {
          type: 'object',
          properties: {
            action: { type: 'string', enum: ['status', 'start', 'restart', 'stop', 'refresh_summary'] },
            port: { type: 'integer', minimum: 1024, maximum: 65535 },
            includeExternal: { type: 'boolean' },
          },
          required: ['action'],
        },
        visibility: ['app'],
        async handler(args, ctx) {
          const action = String(args?.action || 'status');
          const port = Number(args?.port) || 8765;
          const pv = ctx.projectViewer;
          if (!pv) throw new Error('PROJECT_VIEWER_BRIDGE_UNAVAILABLE');

          let status;
          if (action === 'status' || action === 'refresh_summary') {
            status = await pv.getStatus({ fetchLive: action === 'refresh_summary' });
          } else if (action === 'start') {
            status = await pv.start({ port });
          } else if (action === 'restart') {
            status = await pv.restart({ port });
          } else if (action === 'stop') {
            status = await pv.stop({ includeExternal: Boolean(args?.includeExternal) });
          } else {
            throw new Error(`UNSUPPORTED_VIEWER_ACTION:${action}`);
          }

          await ctx.store.appendOperatorAudit(
            'project_viewer',
            action,
            `port=${status.port}, pid=${status.pid || 'none'}, running=${status.running}`,
          );
          return { ok: true, action, projectViewer: status };
        },
      },
    ],

    async getSummary(ctx) {
      const jobs = ctx.supervisor.listJobs();
      const activeJobs = jobs.filter((j) => j.status === 'running');
      const externalProcesses = ctx.options?.includeExternal === false
        ? []
        : await ctx.supervisor.discoverExternalProcesses();
      const projectViewer = typeof ctx.getProjectViewerStatus === 'function'
        ? await ctx.getProjectViewerStatus()
        : (ctx.projectViewer ? await ctx.projectViewer.getStatus({ fetchLive: false }) : null);
      const templateInbox = await readTemplateInboxSummary(ctx.roots?.v2Root);
      const supplyChain = await detectSupplyChainStatus();
      const alerts = [];
      if (ctx.controlConfig.queuePaused) {
        alerts.push({
          severity: 'warn',
          code: 'QUEUE_PAUSED',
          title: 'Очередь на паузе',
          message: 'Новые тикеты и волны не запускаются до снятия паузы.',
        });
      }
      if (templateInbox.pendingCount > 0) {
        alerts.push({
          severity: 'info',
          code: 'TEMPLATE_INBOX_PENDING',
          title: `Новые улучшения Эталона (${templateInbox.pendingCount})`,
          message: 'Выполните `df template inbox list` и `accept|reject` для разбора входящих предложений из рабочих копий.',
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
          projectViewer,
          templateInbox,
          supplyChain,
        },
      };
    },
  };
}
