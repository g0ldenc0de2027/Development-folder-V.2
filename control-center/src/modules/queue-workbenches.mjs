import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { isCtrl03ProtectedPath, readJsonSafe } from '../core/config-store.mjs';
import { normalizeRepoPath, redactSecrets, resolveScopedPath } from '../core/redaction.mjs';

const execFileAsync = promisify(execFile);
const MAX_ARTIFACT_BYTES = 120 * 1024;

export function computeWriteSetCollisions(tickets = [], ctrl03Protected = []) {
  const collisions = [];
  const ctrl03Violations = [];
  const activeTickets = tickets.filter((t) => {
    const st = String(t.status || '');
    return st !== 'MERGED' && st !== 'APPROVED_FOR_CANONICAL_PR';
  });

  for (const t of tickets) {
    const hits = [];
    for (const p of t.writeSet || []) {
      if (isCtrl03ProtectedPath(p, ctrl03Protected)) {
        hits.push(normalizeRepoPath(p));
      }
    }
    if (hits.length > 0) {
      ctrl03Violations.push({ ticketId: t.id, paths: hits });
    }
  }

  for (let i = 0; i < activeTickets.length; i++) {
    for (let j = i + 1; j < activeTickets.length; j++) {
      const a = activeTickets[i];
      const b = activeTickets[j];
      if (a.repo && b.repo && a.repo !== b.repo) continue;
      const setA = new Set((a.writeSet || []).map((p) => normalizeRepoPath(p).toLowerCase()));
      const shared = [];
      for (const pB of b.writeSet || []) {
        const normB = normalizeRepoPath(pB).toLowerCase();
        if (setA.has(normB)) shared.push(normalizeRepoPath(pB));
      }
      if (shared.length > 0) {
        collisions.push({
          ticketA: a.id,
          ticketB: b.id,
          repo: a.repo || b.repo || '',
          sharedPaths: shared,
        });
      }
    }
  }

  return { collisions, ctrl03Violations };
}

async function listManifests(hubRoot) {
  if (!hubRoot) return [];
  try {
    const entries = await fs.readdir(hubRoot, { withFileTypes: true });
    return entries
      .filter((e) => e.isFile() && /^tickets.*\.json$/i.test(e.name))
      .map((e) => e.name)
      .sort((a, b) => (a === 'tickets-manifest.json' ? -1 : b === 'tickets-manifest.json' ? 1 : a.localeCompare(b)));
  } catch {
    return [];
  }
}

export function createQueueWorkbenchesModule() {
  return {
    id: 'queue-workbenches',
    tools: [
      {
        name: 'app_ticket_action',
        title: 'Run Ticket / Workbench Lifecycle Action',
        description: 'Provision, Run, Audit, Approve, or Request Changes on a ticket workbench.',
        inputSchema: {
          type: 'object',
          properties: {
            action: { type: 'string', enum: ['provision', 'run', 'audit', 'approve', 'request_changes'] },
            ticketId: { type: 'string' },
            manifestName: { type: 'string' },
            agent: { type: 'string' },
            model: { type: 'string' },
            reasoningEffort: { type: 'string' },
            fallbackModel: { type: 'string' },
            profile: { type: 'string' },
            notes: { type: 'string' },
            force: { type: 'boolean' },
          },
          required: ['action', 'ticketId'],
        },
        visibility: ['app'],
        async handler(args, ctx) {
          const { roots, store, supervisor } = ctx;
          if (!roots.hubRoot) throw new Error('HUB_ROOT_NOT_CONFIGURED');

          const ticketId = String(args?.ticketId || '').trim();
          if (!/^[A-Za-z0-9._-]+$/.test(ticketId)) throw new Error('INVALID_TICKET_ID');

          const manifestName = String(args?.manifestName || 'tickets-manifest.json');
          if (!/^tickets[a-zA-Z0-9._-]*\.json$/.test(manifestName)) throw new Error('INVALID_MANIFEST_NAME');

          const manifestPath = path.join(roots.hubRoot, manifestName);
          const relayScript = path.join(roots.hubRoot, 'Invoke-RelayWorkbench.ps1');
          const orchScript = path.join(roots.hubRoot, 'Invoke-AutoOrchestrator.ps1');
          const cfg = await store.readControlConfig();

          const manifest = await readJsonSafe(manifestPath, null);
          const ticket = manifest?.tickets?.find((t) => t.id === ticketId);
          if (!ticket) throw new Error(`TICKET_NOT_FOUND:${ticketId}`);

          const action = String(args.action);

          if (action === 'provision' || action === 'audit') {
            const relayAction = action === 'provision' ? 'Provision' : 'Audit';
            const jobArgs = ['-Action', relayAction, '-TicketId', ticketId, '-ManifestPath', manifestPath];
            if (args.force && action === 'provision') jobArgs.push('-Force');
            const job = supervisor.launchPowershellJob({
              kind: action,
              ticketId,
              agent: 'coordinator',
              cwd: roots.hubRoot,
              scriptPath: relayScript,
              args: jobArgs,
            });
            await store.appendOperatorAudit(action, ticketId, `Launched ${relayAction} via ${manifestName}`);
            return { ok: true, job };
          }

          if (action === 'run') {
            if (cfg.queuePaused) throw new Error('QUEUE_PAUSED_RESUME_BEFORE_RUN');
            for (const wsPath of ticket.writeSet || []) {
              if (isCtrl03ProtectedPath(wsPath, cfg.ctrl03ProtectedPaths)) {
                throw new Error(`CTRL03_PROTECTED_PATH_VIOLATION:${wsPath}`);
              }
            }

            // Collision guard against currently running supervisor jobs
            const runningIds = supervisor.listJobs().filter((j) => j.status === 'running' && j.ticketId).map((j) => j.ticketId);
            const activeSet = new Set((ticket.writeSet || []).map((p) => normalizeRepoPath(p).toLowerCase()));
            for (const otherId of runningIds) {
              if (otherId === ticketId) continue;
              const other = manifest.tickets.find((t) => t.id === otherId);
              const overlap = (other?.writeSet || []).some((p) => activeSet.has(normalizeRepoPath(p).toLowerCase()));
              if (overlap) {
                throw new Error(`WRITESET_COLLISION_WITH_RUNNING:${otherId}`);
              }
            }

            const agent = String(args?.agent || 'auto').trim().toLowerCase();
            if (!/^[a-z0-9][a-z0-9_-]{0,31}$/.test(agent)) throw new Error('INVALID_AGENT_ID');
            const model = typeof args?.model === 'string' ? args.model.trim() : '';
            const effort = typeof args?.reasoningEffort === 'string' ? args.reasoningEffort.trim() : '';
            const fallbackModel = typeof args?.fallbackModel === 'string' ? args.fallbackModel.trim() : '';
            const profile = typeof args?.profile === 'string' ? args.profile.trim() : '';

            const jobArgs = [
              '-Action', 'RunTicket',
              '-TicketId', ticketId,
              '-ManifestPath', manifestPath,
              '-Agent', agent,
              '-TimeoutMinutes', String(cfg.defaultTimeoutMinutes || 25),
              '-MaxAttempts', String(cfg.defaultMaxAttempts || 2),
              '-ControlConfigPath', store.controlConfigPath,
            ];
            if (cfg.enableFailover) jobArgs.push('-EnableFailover');
            if (model) jobArgs.push('-Model', model);
            if (effort) jobArgs.push('-ReasoningEffort', effort);
            if (fallbackModel) jobArgs.push('-FallbackModel', fallbackModel);
            if (profile) jobArgs.push('-Profile', profile);

            const job = supervisor.launchPowershellJob({
              kind: 'run_ticket',
              ticketId,
              agent,
              model: model || cfg.agents[agent]?.model || 'default',
              reasoningEffort: effort || cfg.agents[agent]?.reasoningEffort || 'default',
              cwd: roots.hubRoot,
              scriptPath: orchScript,
              args: jobArgs,
            });
            await store.appendOperatorAudit('run_ticket', ticketId, `agent=${agent}, model=${model || 'config/default'}, effort=${effort || 'config/default'}`);
            return { ok: true, job };
          }

          if (action === 'approve' || action === 'request_changes') {
            const verdict = action === 'approve' ? 'APPROVE' : 'REQUEST_CHANGES';
            const notes = String(args?.notes || '');
            const job = supervisor.launchPowershellJob({
              kind: 'record_review',
              ticketId,
              agent: 'antigravity',
              cwd: roots.hubRoot,
              scriptPath: orchScript,
              args: [
                '-Action', 'RecordReview',
                '-TicketId', ticketId,
                '-ManifestPath', manifestPath,
                '-ReviewVerdict', verdict,
                '-ReviewNotes', notes,
              ],
            });
            await store.appendOperatorAudit(action, ticketId, `verdict=${verdict}`);
            return { ok: true, job };
          }

          throw new Error(`UNSUPPORTED_TICKET_ACTION:${action}`);
        },
      },
      {
        name: 'app_read_artifact',
        title: 'Read Ticket Report, Diff, or Log',
        description: 'Reads HAND-IN-REPORT.md, git diff, workbench log, or live job log safely within configured roots (secret-redacted).',
        inputSchema: {
          type: 'object',
          properties: {
            kind: { type: 'string', enum: ['hand-in-report', 'git-diff', 'ticket-log', 'job-log'] },
            ticketId: { type: 'string' },
            logFile: { type: 'string' },
            jobId: { type: 'string' },
          },
          required: ['kind'],
        },
        visibility: ['app'],
        async handler(args, ctx) {
          const { roots, supervisor } = ctx;
          const kind = String(args?.kind || '');

          if (kind === 'job-log') {
            const out = supervisor.getJobOutput(String(args?.jobId || ''));
            if (!out) throw new Error('JOB_NOT_FOUND');
            return { kind, title: `${out.kind} (${out.ticketId || out.jobId})`, content: out.output, status: out.status };
          }

          if (!roots.hubRoot) throw new Error('HUB_ROOT_NOT_CONFIGURED');

          if (kind === 'ticket-log') {
            const logFile = String(args?.logFile || '').trim();
            if (!logFile || logFile.includes('/') || logFile.includes('\\') || logFile.includes('..')) {
              throw new Error('INVALID_LOG_FILENAME');
            }
            const candidate = resolveScopedPath(path.join(roots.hubRoot, 'logs'), logFile);
            const raw = await fs.readFile(candidate, 'utf8');
            const trimmed = raw.length > MAX_ARTIFACT_BYTES ? raw.slice(raw.length - MAX_ARTIFACT_BYTES) : raw;
            return { kind, title: logFile, content: redactSecrets(trimmed) };
          }

          const ticketId = String(args?.ticketId || '').trim();
          if (!/^[A-Za-z0-9._-]+$/.test(ticketId)) throw new Error('INVALID_TICKET_ID');
          const wbDir = resolveScopedPath(path.join(roots.hubRoot, 'workbenches'), ticketId);

          if (kind === 'hand-in-report') {
            const reportPath = resolveScopedPath(wbDir, 'HAND-IN-REPORT.md');
            const raw = await fs.readFile(reportPath, 'utf8');
            return {
              kind,
              title: `${ticketId} / HAND-IN-REPORT.md`,
              filePath: reportPath,
              content: redactSecrets(raw.slice(0, MAX_ARTIFACT_BYTES)),
            };
          }

          if (kind === 'git-diff') {
            const { stdout } = await execFileAsync('git', ['-C', wbDir, 'diff'], { timeout: 5000, windowsHide: true });
            const { stdout: statusOut } = await execFileAsync('git', ['-C', wbDir, 'status', '--short'], { timeout: 5000, windowsHide: true });
            const combined = `=== git status --short ===\n${statusOut || '(clean)'}\n\n=== git diff ===\n${stdout || '(no diff)'}`;
            return {
              kind,
              title: `${ticketId} / git diff`,
              content: redactSecrets(combined.slice(0, MAX_ARTIFACT_BYTES)),
            };
          }

          throw new Error(`UNSUPPORTED_ARTIFACT_KIND:${kind}`);
        },
      },
    ],

    async getSummary(ctx) {
      const { roots, controlConfig } = ctx;
      const manifests = await listManifests(roots.hubRoot);
      const allTickets = [];
      const activeJobs = ctx.supervisor.listJobs().filter((j) => j.status === 'running');

      for (const mName of manifests) {
        const mObj = await readJsonSafe(path.join(roots.hubRoot, mName), null);
        if (!Array.isArray(mObj?.tickets)) continue;
        for (const t of mObj.tickets) {
          const stateFile = path.join(roots.hubRoot, 'state', `${t.id}.json`);
          const stateObj = await readJsonSafe(stateFile, null);
          const wbDir = path.join(roots.hubRoot, 'workbenches', t.id);
          let workbenchProvisioned = false;
          let handInReportReady = false;
          try {
            await fs.access(wbDir);
            workbenchProvisioned = true;
            await fs.access(path.join(wbDir, 'HAND-IN-REPORT.md'));
            handInReportReady = true;
          } catch {}

          const runningJob = activeJobs.find((j) => j.ticketId === t.id) || null;
          allTickets.push({
            id: t.id,
            title: t.title || t.id,
            repo: t.repo || '',
            priority: t.priority || 'P1',
            riskProfile: t.riskProfile || 'Lite',
            manifestName: mName,
            wave: t.wave || mName.replace('.json', ''),
            writeSet: Array.isArray(t.writeSet) ? t.writeSet : [],
            status: runningJob ? 'RUNNING' : (stateObj?.status || (workbenchProvisioned ? 'PROVISIONED' : 'QUEUED')),
            assignedAgent: runningJob?.agent || stateObj?.assignedAgent || 'auto',
            model: runningJob?.model || stateObj?.model || '',
            reasoningEffort: runningJob?.reasoningEffort || stateObj?.reasoningEffort || '',
            attemptsUsed: stateObj?.attemptsUsed || 0,
            durationMinutes: stateObj?.durationMinutes || 0,
            crossVendorReview: stateObj?.crossVendorReview || null,
            lastDiagnostics: redactSecrets(stateObj?.lastDiagnostics || ''),
            workbenchProvisioned,
            handInReportReady,
            reportPath: handInReportReady ? path.join(wbDir, 'HAND-IN-REPORT.md') : '',
            runningJobId: runningJob?.jobId || null,
          });
        }
      }

      const { collisions, ctrl03Violations } = computeWriteSetCollisions(allTickets, controlConfig.ctrl03ProtectedPaths);
      const alerts = [];
      if (collisions.length > 0) {
        alerts.push({
          severity: 'warn',
          code: 'WRITESET_COLLISIONS',
          title: `Обнаружены пересечения WriteSet (${collisions.length})`,
          message: collisions.map((c) => `${c.ticketA} ↔ ${c.ticketB}: ${c.sharedPaths.join(', ')}`).join(' | '),
        });
      }
      if (ctrl03Violations.length > 0) {
        alerts.push({
          severity: 'danger',
          code: 'CTRL03_VIOLATION',
          title: 'Защита CTRL-03: тикет затрагивает Control Plane',
          message: ctrl03Violations.map((v) => `${v.ticketId} (${v.paths.join(', ')})`).join('; '),
        });
      }

      const reviewCount = allTickets.filter((t) => t.status === 'READY_FOR_CROSS_VENDOR_REVIEW').length;

      return {
        descriptor: {
          id: 'queue-workbenches',
          title: 'Queue & Workbenches',
          shortTitle: 'Queue',
          order: 30,
          sprint: 1,
          status: 'active',
          badge: reviewCount > 0 ? `${reviewCount} review` : String(allTickets.length),
        },
        alerts,
        data: {
          manifests,
          tickets: allTickets,
          collisions,
          ctrl03Violations,
        },
      };
    },
  };
}
