import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { isCtrl03ProtectedPath, readJsonSafe, readJsonStrict, withFileLock, writeJsonAtomic } from '../core/config-store.mjs';
import { runDfCli } from '../core/df-runner.mjs';
import { resolvePwshExecutable } from '../core/process-supervisor.mjs';
import { normalizeRepoPath, redactSecrets, resolveScopedPath } from '../core/redaction.mjs';
import { buildPreTaskRecallBlock } from '../core/audit-immunity-logic.mjs';
import { sanitizeFindingId, sanitizeSessionName } from '../core/execution-intent.mjs';
import { openImprovementJournalStore } from '../core/improvement-journal-store.mjs';
import { runExecutionIntentAdmission } from './spec-gate-security.mjs';
import { readTaskCardStatus } from '../core/task-card-status.mjs';
import { checkWriteSetConflicts } from '../core/worktree-guard.mjs';
import {
  classifyAgentSeed,
  collectBranchSummaryEntries,
  createEpochStatusStreamState,
  createSessionRuntimeLifecycle,
  deriveDeterministicChildWorkflowId,
  evaluateExecdStreamOutcome,
  evaluateReplaySafeEnqueue,
  projectWorkflowListMetadata,
  serializeSafeEnvAssignment,
} from '../core/wave-c-cockpit-durable.mjs';

const execFileAsync = promisify(execFile);
const MAX_ARTIFACT_BYTES = 120 * 1024;

async function readBoundedUtf8(filePath, maxBytes = MAX_ARTIFACT_BYTES, { tail = false } = {}) {
  const fh = await fs.open(filePath, 'r');
  try {
    const st = await fh.stat();
    const len = Math.min(st.size, maxBytes);
    if (len <= 0) return '';
    const offset = tail && st.size > maxBytes ? st.size - maxBytes : 0;
    const buf = Buffer.allocUnsafe(len);
    let totalRead = 0;
    while (totalRead < len) {
      const { bytesRead } = await fh.read(buf, totalRead, len - totalRead, offset + totalRead);
      if (bytesRead <= 0) break;
      totalRead += bytesRead;
    }
    return buf.subarray(0, totalRead).toString('utf8');
  } finally {
    await fh.close();
  }
}

export function validateTicketTestCommand(rawCommand) {
  const cmd = String(rawCommand ?? '').trim();
  if (!cmd) return '';
  if (/[\r\n\0]/.test(cmd)) {
    throw new Error('UNSAFE_TEST_COMMAND');
  }
  const npmMatch = /^npm(?:\.cmd)?\s+(?:test|run\s+(?:build|test))(?:\s+--\s+[A-Za-z0-9._/=-]+)?$/i.exec(cmd);
  if (npmMatch) {
    return cmd;
  }
  const pwshMatch = /^pwsh(?:\.exe)?\s+(?:-NoLogo\s+)?(?:-NoProfile\s+)?-File\s+(?:"([^"\r\n]+)"|'([^'\r\n]+)'|([^\s"'\r\n;|&`$><()]+))(?:\s+(.*))?$/i.exec(cmd);
  if (!pwshMatch) {
    throw new Error('UNSAFE_TEST_COMMAND');
  }
  const rawScript = pwshMatch[1] || pwshMatch[2] || pwshMatch[3] || '';
  const trailingArgs = (pwshMatch[4] || '').trim();
  const normScript = normalizeRepoPath(rawScript);
  if (!normScript || normScript.startsWith('..') || normScript.startsWith('/') || /^[A-Za-z]:/.test(rawScript)) {
    throw new Error('UNSAFE_TEST_COMMAND');
  }
  if (!/^(?:tests|scripts)\/[A-Za-z0-9._/-]+\.ps1$/i.test(normScript)) {
    throw new Error('UNSAFE_TEST_COMMAND');
  }
  if (trailingArgs) {
    if (/[;&|`$><()'"\r\n]/.test(trailingArgs)) {
      throw new Error('UNSAFE_TEST_COMMAND');
    }
    const tokens = trailingArgs.split(/\s+/).filter(Boolean);
    for (const tok of tokens) {
      if (!/^[A-Za-z0-9._:/=-]+$/.test(tok)) {
        throw new Error('UNSAFE_TEST_COMMAND');
      }
    }
  }
  return cmd;
}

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

async function collectCanonicalV2Tasks(v2Root) {
  if (!v2Root) return { total: 0, counts: {}, items: [], worktrees: [] };
  const tasksDir = path.join(v2Root, 'tasks');
  const counts = {};
  const parsedCards = [];

  try {
    const entries = await fs.readdir(tasksDir, { withFileTypes: true });
    const cardFiles = entries.filter((e) => e.isFile() && /^T-\d+-.*\.md$/i.test(e.name));
    for (const cf of cardFiles) {
      const mId = /^(T-(\d+))-/.exec(cf.name);
      const taskId = mId ? mId[1] : cf.name;
      const num = mId ? Number(mId[2]) : 0;
      let raw = '';
      try {
        raw = await fs.readFile(path.join(tasksDir, cf.name), 'utf8');
      } catch {
        continue;
      }
      const status = readTaskCardStatus(raw).toLowerCase() || 'unknown';
      const h1Match = /^#\s+(.+)$/m.exec(raw);
      const title = h1Match ? h1Match[1].trim() : cf.name;
      counts[status] = (counts[status] || 0) + 1;
      parsedCards.push({ num, taskId, status, title, fileName: cf.name });
    }
  } catch {}

  parsedCards.sort((a, b) => b.num - a.num);

  // Also inspect linked worktrees quickly via git worktree list --porcelain
  const worktrees = [];
  try {
    const { stdout } = await execFileAsync('git', ['-C', v2Root, 'worktree', 'list', '--porcelain'], {
      timeout: 4000,
      windowsHide: true,
    });
    let cur = { path: '', head: '', branch: '', bare: false };
    for (const line of [...String(stdout || '').split(/\r?\n/), '']) {
      if (!line) {
        if (cur.path && !cur.bare) {
          worktrees.push({
            name: path.basename(cur.path),
            branch: cur.branch || '(detached)',
            headShort: cur.head ? cur.head.slice(0, 7) : '',
          });
        }
        cur = { path: '', head: '', branch: '', bare: false };
        continue;
      }
      if (line.startsWith('worktree ')) cur.path = line.slice(9);
      else if (line.startsWith('HEAD ')) cur.head = line.slice(5);
      else if (line.startsWith('branch refs/heads/')) cur.branch = line.slice(18);
      else if (line === 'bare') cur.bare = true;
    }
  } catch {}

  return {
    total: parsedCards.length,
    counts,
    items: parsedCards.slice(0, 80),
    worktrees,
  };
}

async function readTicketManifest(file) {
  const missing = Symbol('missing');
  let data;
  try {
    data = await readJsonStrict(file, missing);
  } catch (cause) {
    throw new Error('INVALID_TICKET_MANIFEST:READ_FAILED', { cause });
  }
  if (data === missing) return null;
  if (!Array.isArray(data?.tickets)) throw new Error('INVALID_TICKET_MANIFEST:SHAPE');
  const ids = new Set();
  for (const ticket of data.tickets) {
    const id = ticket?.id;
    if (typeof id !== 'string' || !id.trim() || ids.has(id.trim().toUpperCase())) {
      throw new Error('INVALID_TICKET_MANIFEST:ID');
    }
    ids.add(id.trim().toUpperCase());
  }
  return data;
}

export function createQueueWorkbenchesModule() {
  let lastDfTaskResult = null;
  const sessionLifecycle = createSessionRuntimeLifecycle(null);
  const cockpitStreamState = createEpochStatusStreamState(Date.now());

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
            executionIntent: { type: 'object', additionalProperties: true },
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

            const runningIds = supervisor.listJobs().filter((j) => j.status === 'running' && j.ticketId).map((j) => j.ticketId);
            const activeLocks = runningIds
              .filter((otherId) => otherId !== ticketId)
              .map((otherId) => manifest.tickets.find((t) => t.id === otherId))
              .filter((other) => other && Array.isArray(other.writeSet) && other.writeSet.length > 0)
              .map((other) => ({ projectId: other.repo || ticket.repo || 'default', taskId: other.id, writeSet: other.writeSet }));
            const wsCheck = checkWriteSetConflicts(activeLocks, {
              projectId: ticket.repo || 'default',
              taskId: ticketId,
              writeSet: ticket.writeSet || [],
            });
            if (wsCheck.hasConflict) {
              const firstTask = wsCheck.conflictingTasks[0] || '';
              const rawId = firstTask.includes(':') ? firstTask.split(':').slice(1).join(':') : firstTask;
              const matched = manifest.tickets.find((t) => String(t.id || '').toLowerCase() === rawId.toLowerCase());
              const otherId = matched?.id || rawId;
              throw new Error(`WRITESET_COLLISION_WITH_RUNNING:${otherId}`);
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

            let executionIntent = null;
            if (!roots.v2Root) {
              throw new Error('EXECUTION_INTENT_DENIED:V2_ROOT_NOT_CONFIGURED');
            }
            const rawCandidateDigest = `sha256:${crypto.createHash('sha256').update(JSON.stringify({
              ticketId,
              manifestName,
              writeSet: Array.isArray(ticket.writeSet) ? ticket.writeSet : [],
            }), 'utf8').digest('hex')}`;
            let admissionInput;
            if (args?.executionIntent && typeof args.executionIntent === 'object') {
              const incomingReq = args.executionIntent.request && typeof args.executionIntent.request === 'object'
                ? args.executionIntent.request
                : null;
              if (incomingReq && incomingReq.taskId !== undefined && incomingReq.taskId !== ticketId) {
                throw new Error('EXECUTION_INTENT_DENIED:TASK_ID_MISMATCH');
              }
              admissionInput = {
                ...args.executionIntent,
                nowUtc: typeof args.executionIntent.nowUtc === 'string' && args.executionIntent.nowUtc
                  ? args.executionIntent.nowUtc
                  : new Date().toISOString(),
                allowedWorkspaceRoot: roots.v2Root,
              };
            } else {
              const rawSession = `ticket-${ticketId}-${agent}`.replace(/[^A-Za-z0-9._-]+/g, '-').slice(0, 95);
              const sessionCheck = sanitizeSessionName(rawSession);
              if (!sessionCheck.ok) {
                throw new Error(`EXECUTION_INTENT_DENIED:${sessionCheck.code}`);
              }
              const findingIds = [];
              for (const fid of (Array.isArray(ticket.findings) ? ticket.findings : [])) {
                const chk = sanitizeFindingId(String(fid ?? ''));
                if (!chk.ok) {
                  throw new Error(`EXECUTION_INTENT_DENIED:${chk.code}`);
                }
                findingIds.push(chk.value);
              }
              const nowMs = Date.now();
              const windowMinutes = Math.max(5, Number(cfg.defaultTimeoutMinutes || 25));
              const windowStartUtc = new Date(nowMs - 60_000).toISOString();
              const windowEndUtc = new Date(nowMs + windowMinutes * 60_000).toISOString();
              const imageDigest = `sha256:${crypto.createHash('sha256').update(`node:${process.version}:${process.platform}:${agent}`, 'utf8').digest('hex')}`;
              const approvalId = `apr-${ticketId}-${crypto.randomBytes(6).toString('hex')}`;
              admissionInput = {
                request: {
                  idempotencyKey: `run-${ticketId}-${nowMs}-${crypto.randomBytes(6).toString('hex')}`,
                  taskId: ticketId,
                  sessionName: sessionCheck.value,
                  imageDigest,
                  candidateDigest: rawCandidateDigest,
                  approvalId,
                  windowStartUtc,
                  windowEndUtc,
                  blackouts: [],
                  findingIds,
                  workspaceSubpath: '',
                },
                nowUtc: new Date(nowMs).toISOString(),
                approval: {
                  approvalId,
                  taskId: ticketId,
                  candidateDigest: rawCandidateDigest,
                  status: 'ACTIVE',
                  revoked: false,
                  expiresAtUtc: windowEndUtc,
                },
                expectedCandidateDigest: rawCandidateDigest,
                allowedWorkspaceRoot: roots.v2Root,
              };
            }
            executionIntent = runExecutionIntentAdmission(roots.v2Root, admissionInput);
            if (!executionIntent?.ok) {
              throw new Error(`EXECUTION_INTENT_DENIED:${executionIntent?.code || 'ADMISSION_FAILED'}`);
            }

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
            return { ok: true, job, ...(executionIntent ? { executionIntent } : {}) };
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
        name: 'app_create_ai_ticket',
        title: 'Create New AI Orchestrator Task Ticket',
        description: 'Creates a new task ticket in a hub manifest (with CTRL-03 validation) and optionally launches it immediately.',
        inputSchema: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            repo: { type: 'string', enum: ['V2', 'KB'] },
            taskId: { type: 'string' },
            slug: { type: 'string' },
            title: { type: 'string' },
            priority: { type: 'string', enum: ['P0', 'P1', 'P2'] },
            riskProfile: { type: 'string', enum: ['Lite', 'Standard', 'Full'] },
            manifestName: { type: 'string' },
            writeSet: { type: 'array', items: { type: 'string' } },
            acceptance: { type: 'array', items: { type: 'string' } },
            testCommand: { type: 'string' },
            runImmediately: { type: 'boolean' },
            agent: { type: 'string' },
            model: { type: 'string' },
            reasoningEffort: { type: 'string' },
          },
          required: ['id', 'title', 'writeSet'],
        },
        visibility: ['app'],
        async handler(args, ctx) {
          const { roots, store, supervisor } = ctx;
          if (!roots.hubRoot) throw new Error('HUB_ROOT_NOT_CONFIGURED');

          const id = String(args?.id || '').trim().toUpperCase().replace(/[^A-Z0-9._-]/g, '-');
          if (!id || id.length < 3) throw new Error('INVALID_TICKET_ID');
          const title = String(args?.title || '').trim();
          if (!title) throw new Error('TICKET_TITLE_REQUIRED');

          const rawWriteSet = Array.isArray(args?.writeSet) ? args.writeSet : [];
          const writeSet = [];
          for (const rawEntry of rawWriteSet) {
            const rawStr = String(rawEntry ?? '').replace(/\\/g, '/').trim();
            if (!rawStr) continue;
            if (rawStr.startsWith('/') || /^[A-Za-z]:/.test(rawStr) || rawStr.includes('\0')) {
              throw new Error(`INVALID_WRITESET_PATH:${rawStr}`);
            }
            const norm = normalizeRepoPath(rawStr);
            if (!norm || norm === '.' || norm === '..' || norm.startsWith('../')) {
              throw new Error(`INVALID_WRITESET_PATH:${rawStr}`);
            }
            writeSet.push(norm);
          }
          if (writeSet.length === 0) throw new Error('WRITESET_REQUIRED');

          const cfg = await store.readControlConfig();
          for (const ws of writeSet) {
            if (isCtrl03ProtectedPath(ws, cfg.ctrl03ProtectedPaths)) {
              throw new Error(`CTRL03_PROTECTED_PATH_VIOLATION:${ws}`);
            }
          }

          const validatedCustomTestCmd = validateTicketTestCommand(args?.testCommand);

          let manifestName = String(args?.manifestName || 'tickets-custom.json').trim();
          if (!manifestName.endsWith('.json')) manifestName += '.json';
          if (!manifestName.startsWith('tickets')) manifestName = `tickets-${manifestName}`;
          if (!/^tickets[a-zA-Z0-9._-]*\.json$/.test(manifestName)) {
            throw new Error('INVALID_MANIFEST_NAME');
          }

          const manifestPath = path.join(roots.hubRoot, manifestName);
          const { newTicket, shouldRunImmediately, launchAgent } = await withFileLock(manifestPath + '.lock', async () => {
            let manifest = await readTicketManifest(manifestPath);
            if (!manifest) {
              manifest = {
                schemaVersion: 1,
                releaseTarget: '1.0.0-v3.27',
                wave: manifestName.replace(/\.json$/i, ''),
                repositories: {
                  V2: roots.v2Root || '',
                  KB: roots.kbRoot || '',
                },
                tickets: [],
              };
            }
            if (manifest.tickets.some((t) => t.id.trim().toUpperCase() === id)) {
              throw new Error(`DUPLICATE_TICKET_ID:${id}`);
            }

            const pwsh = resolvePwshExecutable();
            const defaultTest = (args?.repo || 'V2') === 'KB'
              ? `& '${pwsh}' -NoLogo -NoProfile -File scripts/kb.ps1 check`
              : `& '${pwsh}' -NoLogo -NoProfile -File tests/df-cli-regressions.ps1`;

            const shouldRunImmediately = Boolean(args?.runImmediately && !cfg.queuePaused);
            const launchAgent = String(args?.agent || 'auto').trim().toLowerCase();
            if (shouldRunImmediately) {
              if (!/^[a-z0-9][a-z0-9_-]{0,31}$/.test(launchAgent)) {
                throw new Error('INVALID_AGENT_ID');
              }
              const runningIds = supervisor.listJobs().filter((j) => j.status === 'running' && j.ticketId).map((j) => j.ticketId);
              const candidateSet = new Set(writeSet.map((p) => p.toLowerCase()));
              for (const otherId of runningIds) {
                const other = manifest.tickets.find((t) => t.id === otherId);
                const overlap = (other?.writeSet || []).some((p) => candidateSet.has(normalizeRepoPath(p).toLowerCase()));
                if (overlap) {
                  throw new Error(`WRITESET_COLLISION_WITH_RUNNING:${otherId}`);
                }
              }
            }

            if (shouldRunImmediately) {
              const runner = path.join(roots.hubRoot, 'Invoke-AutoOrchestrator.ps1');
              const stat = await fs.stat(runner).catch(() => null);
              if (!stat?.isFile()) throw new Error('Скрипт запуска недоступен. Задание не создано. (TICKET_RUNNER_UNAVAILABLE)');
            }

            const newTicket = {
              id,
              repo: args?.repo === 'KB' ? 'KB' : 'V2',
              taskId: String(args?.taskId || 'T-999').trim(),
              slug: String(args?.slug || id.toLowerCase()).trim().replace(/[^a-z0-9-]/g, '-'),
              title,
              priority: ['P0', 'P1', 'P2'].includes(args?.priority) ? args.priority : 'P1',
              riskProfile: ['Lite', 'Standard', 'Full'].includes(args?.riskProfile) ? args.riskProfile : 'Standard',
              recommendedAgents: ['Chat GPT', 'Antigravity', 'Claude Code'],
              findings: [],
              writeSet,
              acceptance: Array.isArray(args?.acceptance) && args.acceptance.length > 0
                ? args.acceptance.map((s) => String(s).trim()).filter(Boolean)
                : [title],
              testCommand: validatedCustomTestCmd || defaultTest,
            };

            manifest.tickets.push(newTicket);
            await writeJsonAtomic(manifestPath, manifest);
            return { newTicket, shouldRunImmediately, launchAgent };
          }, 'TICKET_MANIFEST');
          try {
            await store.appendOperatorAudit('create_ai_ticket', id, `manifest=${manifestName}, files=${writeSet.length}`);
          } catch (cause) {
            throw new Error(`Задание ${id} сохранено. Запись в журнал не подтверждена. Не создавайте задание повторно. (TICKET_SAVED_AUDIT_UNCONFIRMED)`, { cause });
          }

          let launchedJob = null;
          if (shouldRunImmediately) {
            const orchScript = path.join(roots.hubRoot, 'Invoke-AutoOrchestrator.ps1');
            const jobArgs = [
              '-Action', 'RunTicket',
              '-TicketId', id,
              '-ManifestPath', manifestPath,
              '-Agent', launchAgent,
              '-ControlConfigPath', store.controlConfigPath,
            ];
            if (args?.model) jobArgs.push('-Model', String(args.model).trim());
            if (args?.reasoningEffort) jobArgs.push('-ReasoningEffort', String(args.reasoningEffort).trim());
            try {
              launchedJob = supervisor.launchPowershellJob({
                kind: 'run_ticket',
                ticketId: id,
                agent: launchAgent,
                model: String(args?.model || 'default'),
                reasoningEffort: String(args?.reasoningEffort || 'default'),
                cwd: roots.hubRoot,
                scriptPath: orchScript,
                args: jobArgs,
              });
              if (!launchedJob?.jobId || !Number.isInteger(launchedJob.pid) || launchedJob.pid <= 0) throw new Error('NO_PROCESS');
            } catch (cause) {
              throw new Error(`Задание ${id} сохранено. Запуск не подтверждён. Проверьте очередь перед повтором. (TICKET_SAVED_LAUNCH_UNCONFIRMED)`, { cause });
            }
          }

          return { ok: true, manifestName, ticket: newTicket, job: launchedJob };
        },
      },
      {
        name: 'app_delete_ai_ticket',
        title: 'Delete Draft AI Ticket from Manifest',
        description: 'Removes a queued/draft ticket from its manifest if it is not currently running.',
        inputSchema: {
          type: 'object',
          properties: {
            ticketId: { type: 'string' },
            manifestName: { type: 'string' },
          },
          required: ['ticketId', 'manifestName'],
        },
        visibility: ['app'],
        async handler(args, ctx) {
          const { roots, store, supervisor } = ctx;
          if (!roots.hubRoot) throw new Error('HUB_ROOT_NOT_CONFIGURED');
          const ticketId = String(args?.ticketId || '').trim();
          const manifestName = String(args?.manifestName || '').trim();
          if (!/^tickets[a-zA-Z0-9._-]*\.json$/.test(manifestName)) throw new Error('INVALID_MANIFEST_NAME');

          const manifestPath = path.join(roots.hubRoot, manifestName);
          await withFileLock(manifestPath + '.lock', async () => {
            const isRunning = supervisor.listJobs().some((j) => j.status === 'running' && j.ticketId === ticketId);
            if (isRunning) throw new Error('CANNOT_DELETE_RUNNING_TICKET');

            const manifest = await readTicketManifest(manifestPath);
            if (!manifest) throw new Error('MANIFEST_NOT_FOUND');
            const before = manifest.tickets.length;
            manifest.tickets = manifest.tickets.filter((t) => t.id !== ticketId);
            if (manifest.tickets.length === before) throw new Error(`TICKET_NOT_FOUND:${ticketId}`);

            await writeJsonAtomic(manifestPath, manifest);
          }, 'TICKET_MANIFEST');
          try {
            await store.appendOperatorAudit('delete_ai_ticket', ticketId, `manifest=${manifestName}`);
          } catch (cause) {
            throw new Error('Задание удалено. Запись в журнал не подтверждена. (TICKET_REMOVED_AUDIT_UNCONFIRMED)', { cause });
          }
          return { ok: true, ticketId, manifestName };
        },
      },
      {
        name: 'app_df_task_action',
        title: 'Canonical V2 Task & Worktree Operations (df task)',
        description: 'Creates canonical linked worktrees (df task new), syncs with main, runs worktree audit, builds TaskPacket, or reads a task card.',
        inputSchema: {
          type: 'object',
          properties: {
            action: {
              type: 'string',
              enum: ['task_new_dryrun', 'task_new_create', 'task_sync', 'task_audit', 'task_packet', 'read_task_card'],
            },
            taskId: { type: 'string' },
            slug: { type: 'string' },
            title: { type: 'string' },
            fileName: { type: 'string' },
          },
          required: ['action'],
        },
        visibility: ['app'],
        async handler(args, ctx) {
          const { roots, store } = ctx;
          const action = String(args?.action || '');

          if (action === 'read_task_card') {
            if (!roots.v2Root) throw new Error('V2_ROOT_NOT_CONFIGURED');
            const fileName = String(args?.fileName || '').trim();
            if (!/^T-\d+-[A-Za-z0-9._-]+\.md$/.test(fileName)) throw new Error('INVALID_TASK_CARD_NAME');
            const fullPath = resolveScopedPath(path.join(roots.v2Root, 'tasks'), fileName);
            const raw = await readBoundedUtf8(fullPath, MAX_ARTIFACT_BYTES);
            return { ok: true, title: fileName, filePath: fullPath, content: redactSecrets(raw) };
          }

          let cliArgs = [];
          if (action === 'task_new_dryrun' || action === 'task_new_create') {
            const tid = String(args?.taskId || '').trim().toUpperCase();
            const slug = String(args?.slug || '').trim().toLowerCase();
            const title = String(args?.title || slug).trim();
            if (!/^T-\d{3,}$/.test(tid)) throw new Error('INVALID_TASK_ID_FORMAT: use T-NNN (e.g. T-254)');
            if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) throw new Error('INVALID_SLUG_FORMAT: use kebab-case (e.g. auth-fix)');
            cliArgs = ['task', 'new', '-TaskId', tid, '-Slug', slug, '-Title', title, '-Json'];
            if (action === 'task_new_dryrun') cliArgs.push('-DryRun');
          } else if (action === 'task_sync') {
            cliArgs = ['task', 'sync', '-Json'];
          } else if (action === 'task_audit') {
            cliArgs = ['task', 'audit'];
          } else if (action === 'task_packet') {
            const tid = String(args?.taskId || '').trim().toUpperCase();
            if (!/^T-\d{3,}$/.test(tid)) throw new Error('INVALID_TASK_ID_FORMAT');
            cliArgs = ['task', 'packet', '-TaskId', tid, '-Json'];
          } else {
            throw new Error(`UNSUPPORTED_DF_TASK_ACTION:${action}`);
          }

          const res = await runDfCli(roots, cliArgs, { timeoutMs: 25000, parseJson: action !== 'task_audit' });
          let preTaskRecall = null;
          if (action === 'task_packet' && res?.ok) {
            try {
              const journal = openImprovementJournalStore(roots);
              try {
                const pkt = res.data?.packet || res.data || {};
                const targetFiles = Array.isArray(pkt.allowedPaths)
                  ? pkt.allowedPaths
                  : (Array.isArray(pkt.scope) ? pkt.scope : []);
                const projectId = String(pkt.projectId || 'v2:main').trim() || 'v2:main';
                preTaskRecall = buildPreTaskRecallBlock(
                  journal.query({ projectId, limit: 200 }),
                  { targetFiles, maxTokens: 250, redactFn: redactSecrets },
                );
              } finally {
                journal.close();
              }
            } catch {
              preTaskRecall = null;
            }
          }
          lastDfTaskResult = {
            action,
            timestampUtc: new Date().toISOString(),
            ...res,
            ...(preTaskRecall ? { preTaskRecall } : {}),
          };
          await store.appendOperatorAudit(action, String(args?.taskId || 'v2_tasks'), `ok=${res.ok}`);
          return lastDfTaskResult;
        },
      },
      {
        name: 'app_read_artifact',
        title: 'Read Ticket Report, Diff, or Log',
        description: 'Reads HAND-IN-REPORT.md, git diff, workbench log, or live job log safely within configured roots.',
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
            const trimmed = await readBoundedUtf8(candidate, MAX_ARTIFACT_BYTES, { tail: true });
            return { kind, title: logFile, content: redactSecrets(trimmed) };
          }

          const ticketId = String(args?.ticketId || '').trim();
          if (!/^[A-Za-z0-9._-]+$/.test(ticketId)) throw new Error('INVALID_TICKET_ID');
          const wbDir = resolveScopedPath(path.join(roots.hubRoot, 'workbenches'), ticketId);

          if (kind === 'hand-in-report') {
            const reportPath = resolveScopedPath(wbDir, 'HAND-IN-REPORT.md');
            const raw = await readBoundedUtf8(reportPath, MAX_ARTIFACT_BYTES);
            return {
              kind,
              title: `${ticketId} / HAND-IN-REPORT.md`,
              filePath: reportPath,
              content: redactSecrets(raw),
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
      const [manifests, canonicalV2] = await Promise.all([
        listManifests(roots.hubRoot),
        collectCanonicalV2Tasks(roots.v2Root),
      ]);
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
            acceptance: Array.isArray(t.acceptance) ? t.acceptance : [],
            status: runningJob ? 'RUNNING' : (stateObj?.status || (workbenchProvisioned ? 'PROVISIONED' : 'QUEUED')),
            assignedAgent: runningJob?.agent || stateObj?.assignedAgent || 'auto',
            model: runningJob?.model || stateObj?.model || '',
            reasoningEffort: runningJob?.reasoningEffort || stateObj?.reasoningEffort || '',
            attemptsUsed: stateObj?.attemptsUsed ?? 0,
            durationMinutes: typeof stateObj?.durationMinutes === 'number' && Number.isFinite(stateObj.durationMinutes)
              ? stateObj.durationMinutes
              : null,
            crossVendorReview: stateObj?.crossVendorReview || null,
            provenance: stateObj?.provenance || null,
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
      const waveCCockpit = buildWaveCCockpitDiagnostics({
        nowMs: Date.now(),
        workflows: allTickets.slice(0, 50).map((t) => ({ id: t.id, status: t.status, title: t.title })),
        branch: { ticketsCount: allTickets.length, collisionsCount: collisions.length },
        runtimeState: sessionLifecycle.getState(),
        streamState: cockpitStreamState.getState(),
      });

      return {
        descriptor: {
          id: 'queue-workbenches',
          group: 'operations',
          title: 'Управление задачами',
          shortTitle: 'Задачи',
          icon: '▤',
          order: 15,
          status: 'active',
          badge: reviewCount > 0 ? `${reviewCount} ревью` : `${allTickets.length}`,
        },
        alerts,
        data: {
          manifests,
          tickets: allTickets,
          collisions,
          ctrl03Violations,
          canonicalV2,
          lastDfTaskResult,
          waveCCockpit,
        },
      };
    },
  };
}

export function buildWaveCCockpitDiagnostics(input = {}) {
  const notEvaluated = (reason) => ({ status: 'NOT_EVALUATED', evaluated: false, reason });
  const hasChild = Boolean(input.child && typeof input.child === 'object' && Object.keys(input.child).length > 0);
  const hasEnqueue = Boolean(input.enqueue && typeof input.enqueue === 'object' && Object.keys(input.enqueue).length > 0);
  const hasPanes = Array.isArray(input.panes) && input.panes.length > 0;
  const hasStreamEvents = Array.isArray(input.streamEvents) && input.streamEvents.length > 0;
  return {
    branchSummary: collectBranchSummaryEntries(input.branch || {}),
    runtimeState: input.runtimeState || (input.runtime ? { active: input.runtime, mode: 'provided' } : notEvaluated('RUNTIME_LIFECYCLE_NOT_ATTACHED')),
    streamState: input.streamState || notEvaluated('STREAM_STATE_NOT_ATTACHED'),
    agentSeed: hasPanes ? classifyAgentSeed(input.panes, input.instanceId || '') : notEvaluated('NO_PANES_SUPPLIED'),
    childIdSample: hasChild ? deriveDeterministicChildWorkflowId(input.child) : notEvaluated('NO_CHILD_WORKFLOW_SUPPLIED'),
    enqueueCheck: hasEnqueue ? evaluateReplaySafeEnqueue(input.enqueue) : notEvaluated('NO_ENQUEUE_INPUT_SUPPLIED'),
    workflowList: projectWorkflowListMetadata(input.workflows || [], { loadIo: input.loadIo === true }),
    streamOutcome: hasStreamEvents ? evaluateExecdStreamOutcome(input.streamEvents) : notEvaluated('NO_STREAM_EVENTS_SUPPLIED'),
    envCheck: input.envKey ? serializeSafeEnvAssignment(input.envKey, input.envValue) : null,
  };
}
