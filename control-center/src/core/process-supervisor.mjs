import { execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fsSync from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { redactSecrets } from './redaction.mjs';

const execFileAsync = promisify(execFile);
const MAX_RING_CHARS = 128 * 1024;
export const MAX_RETAINED_JOBS = 100;
export const DISPATCH_STATES = Object.freeze([
  'DISPATCH_INTENT',
  'ADAPTER_STARTED',
  'COMPLETED',
  'FAILED',
  'OUTCOME_UNKNOWN',
  'RECONCILED_APPLIED',
  'RECONCILED_NOT_APPLIED',
  'RECONCILED_DIVERGED',
]);
const UNRESOLVED_DISPATCH_STATES = new Set(['DISPATCH_INTENT', 'ADAPTER_STARTED', 'OUTCOME_UNKNOWN']);

function needsStop(record) {
  return record.status === 'running' || record.status === 'stop_failed';
}

/**
 * Select verified descendant PIDs from a Win32_Process snapshot in bottom-up order.
 * Rejects PID-reused roots (`creationMs > rootBornMs + maxClockSkewMs`) and
 * PID-reused orphan children (`child.creationMs < parent.creationMs`).
 */
export function selectVerifiedDescendants(snapshotRows = [], rootPid, rootBornMs = null, { maxClockSkewMs = 2000 } = {}) {
  const numericRoot = Number(rootPid);
  if (!Number.isInteger(numericRoot) || numericRoot <= 0) return [];
  const byPid = new Map();
  const childrenByParent = new Map();

  for (const row of Array.isArray(snapshotRows) ? snapshotRows : []) {
    const pid = Number(row?.pid);
    const parentPid = Number(row?.parentPid);
    const creationMs = Number(row?.creationMs);
    if (!Number.isInteger(pid) || pid <= 0) continue;
    byPid.set(pid, {
      pid,
      parentPid: Number.isInteger(parentPid) ? parentPid : 0,
      creationMs: Number.isFinite(creationMs) ? creationMs : 0,
    });
    if (!childrenByParent.has(parentPid)) childrenByParent.set(parentPid, []);
    childrenByParent.get(parentPid).push(pid);
  }

  const root = byPid.get(numericRoot);
  if (!root) return [];
  if (rootBornMs !== null && Number.isFinite(Number(rootBornMs)) && root.creationMs > 0) {
    if (root.creationMs > Number(rootBornMs) + Math.max(0, Number(maxClockSkewMs) || 2000)) {
      // Root PID was reused by a newer unrelated process
      return [];
    }
  }

  const ordered = [];
  const visited = new Set();
  const visit = (cur) => {
    if (visited.has(cur.pid)) return;
    visited.add(cur.pid);
    const kids = childrenByParent.get(cur.pid) || [];
    for (const kPid of kids) {
      const child = byPid.get(kPid);
      if (!child) continue;
      if (child.creationMs > 0 && cur.creationMs > 0 && child.creationMs < cur.creationMs) {
        // Skip PID-reused orphan started earlier than its nominal parent
        continue;
      }
      visit(child);
    }
    ordered.push(cur.pid);
  };
  visit(root);
  return ordered;
}

/**
 * Build a pipe-held orphan watchdog specification (`<pid>@<born>` + owned cleanup dirs).
 */
export function buildOrphanWatchdogSpec({ parentPid, targetPid, bornMs = 0, cleanupDirs = [] } = {}) {
  const safeParent = Math.max(0, Math.trunc(Number(parentPid) || 0));
  const safeTarget = Math.max(0, Math.trunc(Number(targetPid) || 0));
  const safeBorn = Math.max(0, Math.trunc(Number(bornMs) || 0));
  const dirs = Array.isArray(cleanupDirs)
    ? cleanupDirs.map((d) => String(d || '').trim()).filter(Boolean).slice(0, 16)
    : [];
  return {
    token: `${safeTarget}@${safeBorn}`,
    parentPid: safeParent,
    targetPid: safeTarget,
    bornMs: safeBorn,
    cleanupDirs: dirs,
    killMode: 'verified_bottom_up_no_t',
  };
}

async function captureWin32ProcessSnapshot() {
  const cmd = 'Get-CimInstance Win32_Process | ForEach-Object { [pscustomobject]@{ pid=$_.ProcessId; parentPid=$_.ParentProcessId; creationMs=[int64]([DateTimeOffset]$_.CreationDate.ToUniversalTime()).ToUnixTimeMilliseconds() } } | ConvertTo-Json -Compress';
  const { stdout } = await execFileAsync('pwsh', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', cmd], {
    timeout: 4000,
    windowsHide: true,
  });
  const parsed = JSON.parse(String(stdout || '[]'));
  return Array.isArray(parsed) ? parsed : (parsed ? [parsed] : []);
}

/**
 * Kill a Windows process tree bottom-up using verified CreationDate snapshot (explicitly WITHOUT `/T`).
 */
export async function killPidTreeVerified(pid, {
  bornMs = null,
  snapshotFn = null,
  killSinglePidFn = null,
} = {}) {
  const numericPid = Number(pid);
  if (!Number.isInteger(numericPid) || numericPid <= 0) {
    throw new Error('INVALID_NUMERIC_PID');
  }
  const snapFn = typeof snapshotFn === 'function' ? snapshotFn : captureWin32ProcessSnapshot;
  const rows = await snapFn();
  const verifiedPids = selectVerifiedDescendants(rows, numericPid, bornMs);
  if (verifiedPids.length === 0) {
    return {
      killed: true,
      method: 'already_exited_or_pid_reused',
      result: 'already_exited',
      killedTree: false,
      killedPids: [],
      ownershipProof: 'none',
    };
  }
  const killer = typeof killSinglePidFn === 'function'
    ? killSinglePidFn
    : async (targetPid) => {
      await execFileAsync('taskkill', ['/F', '/PID', String(targetPid)], {
        timeout: 4000,
        windowsHide: true,
      });
    };
  const killedPids = [];
  for (const targetPid of verifiedPids) {
    try {
      await killer(targetPid);
      killedPids.push(targetPid);
    } catch (err) {
      const msg = `${err?.stderr || ''} ${err?.stdout || ''} ${err?.message || ''}`;
      if (!/not found|no running instance|не найден/i.test(msg)) {
        return {
          killed: false,
          method: 'win32_verified_kill_partial',
          result: 'partial',
          killedTree: false,
          killedPids,
          ownershipProof: 'win32_creation_time_snapshot',
          detail: msg.trim(),
        };
      }
    }
  }
  return {
    killed: true,
    method: 'win32_verified_bottom_up',
    result: 'ok',
    killedTree: true,
    killedPids,
    ownershipProof: 'win32_creation_time_snapshot',
  };
}

export function resolvePwshExecutable() {
  const envPwsh = String(process.env.DF_PWSH_PATH || '').trim();
  if (envPwsh && fsSync.existsSync(envPwsh)) {
    return envPwsh;
  }
  if (process.platform === 'win32') {
    const pf = process.env.ProgramFiles || path.join(process.env.SystemDrive || 'C:', 'Program Files');
    const fixed = path.join(pf, 'PowerShell', '7', 'pwsh.exe');
    if (fsSync.existsSync(fixed)) {
      return fixed;
    }
  }
  return 'pwsh';
}

export class ProcessSupervisor {
  constructor() {
    this.jobs = new Map();
    this._reconcilingJobs = new Set();
    this.pwshExe = resolvePwshExecutable();
  }

  launchPowershellJob({ kind, ticketId = '', agent = '', model = '', reasoningEffort = '', cwd, scriptPath, args = [] }) {
    const jobId = `job-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
    const fullArgs = ['-NoLogo', '-NoProfile', '-File', scriptPath, ...args];
    const child = spawn(this.pwshExe, fullArgs, {
      cwd,
      shell: false,
      windowsHide: true,
      env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' },
    });

    const record = {
      jobId,
      kind,
      ticketId,
      agent,
      model,
      reasoningEffort,
      pid: child.pid || null,
      bornMs: Date.now(),
      status: 'running',
      dispatchState: child.pid ? 'ADAPTER_STARTED' : 'DISPATCH_INTENT',
      stateRev: 1,
      startedAtUtc: new Date().toISOString(),
      endedAtUtc: null,
      exitCode: null,
      reconciledAtUtc: null,
      reconciliationEvidence: null,
      output: '',
      child,
    };

    const appendOutput = (chunk) => {
      const cleaned = redactSecrets(chunk.toString('utf8'));
      record.output += cleaned;
      if (record.output.length > MAX_RING_CHARS) {
        record.output = record.output.slice(record.output.length - MAX_RING_CHARS);
      }
    };

    child.stdout?.on('data', appendOutput);
    child.stderr?.on('data', appendOutput);

    child.on('error', (err) => {
      appendOutput(`\n[SUPERVISOR ERROR] ${err.message}\n`);
      // A failed kill can emit error without terminating the child.
      if (record.pid) {
        if (UNRESOLVED_DISPATCH_STATES.has(record.dispatchState)) {
          record.dispatchState = 'OUTCOME_UNKNOWN';
        }
        return;
      }
      record.status = 'failed';
      record.dispatchState = 'FAILED';
      record.endedAtUtc = new Date().toISOString();
      this.pruneCompletedJobs();
    });

    child.on('close', (code) => {
      record.exitCode = typeof code === 'number' ? code : -1;
      record.endedAtUtc = new Date().toISOString();
      if (needsStop(record)) {
        record.status = record.exitCode === 0 ? 'completed' : 'failed';
        if (record.dispatchState !== 'OUTCOME_UNKNOWN') {
          record.dispatchState = record.exitCode === 0 ? 'COMPLETED' : 'FAILED';
        }
      }
      this.pruneCompletedJobs();
    });

    this.jobs.set(jobId, record);
    this.pruneCompletedJobs();
    return this.serializeJob(record);
  }

  pruneCompletedJobs(maxRetained = MAX_RETAINED_JOBS) {
    const cap = Math.max(1, Number(maxRetained) || MAX_RETAINED_JOBS);
    if (this.jobs.size <= cap) return 0;
    const completed = [...this.jobs.values()]
      // Never evict unresolved operations (P1-07).
      .filter((r) => !needsStop(r) && !UNRESOLVED_DISPATCH_STATES.has(r.dispatchState))
      .sort((a, b) => (a.startedAtUtc < b.startedAtUtc ? -1 : (a.startedAtUtc > b.startedAtUtc ? 1 : 0)));
    let evicted = 0;
    for (const rec of completed) {
      if (this.jobs.size <= cap) break;
      this.jobs.delete(rec.jobId);
      evicted += 1;
    }
    return evicted;
  }

  serializeJob(record) {
    return {
      jobId: record.jobId,
      kind: record.kind,
      ticketId: record.ticketId,
      agent: record.agent,
      model: record.model,
      reasoningEffort: record.reasoningEffort,
      pid: record.pid,
      status: record.status,
      dispatchState: record.dispatchState || 'COMPLETED',
      startedAtUtc: record.startedAtUtc,
      endedAtUtc: record.endedAtUtc,
      exitCode: record.exitCode,
      reconciledAtUtc: record.reconciledAtUtc || null,
      reconciliationEvidence: record.reconciliationEvidence || null,
      tail: record.output.slice(Math.max(0, record.output.length - 1200)),
    };
  }

  listJobs() {
    return [...this.jobs.values()]
      .sort((a, b) => (a.startedAtUtc < b.startedAtUtc ? 1 : -1))
      .map((rec) => this.serializeJob(rec));
  }

  hasUnresolvedOperations() {
    for (const rec of this.jobs.values()) {
      if (UNRESOLVED_DISPATCH_STATES.has(rec.dispatchState)) return true;
    }
    return false;
  }

  canCheckpoint() {
    return !this.hasUnresolvedOperations();
  }

  async reconcileJobOutcome(jobId, probeFn) {
    const rec = this.jobs.get(jobId);
    if (!rec) throw new Error('JOB_NOT_FOUND');
    // Only reconcile OUTCOME_UNKNOWN after verified non-running state (P1-06).
    if (rec.dispatchState !== 'OUTCOME_UNKNOWN' || needsStop(rec)) {
      throw new Error('JOB_NOT_RECONCILABLE');
    }
    if (typeof probeFn !== 'function') {
      throw new Error('RECONCILE_PROBE_REQUIRED');
    }
    if (this._reconcilingJobs.has(jobId)) {
      throw new Error('RECONCILE_IN_PROGRESS');
    }
    const expectedRev = Number(rec.stateRev || 0);
    this._reconcilingJobs.add(jobId);
    try {
      const result = await probeFn(this.serializeJob(rec));
      // Revalidate record identity, state and revision after async probe (CAS transition, P1-06).
      const current = this.jobs.get(jobId);
      if (!current || current !== rec || current.dispatchState !== 'OUTCOME_UNKNOWN' || needsStop(current) || Number(current.stateRev || 0) !== expectedRev) {
        throw new Error('RECONCILE_STALE_STATE');
      }
      const verdict = result?.verdict;
      const verdictToState = new Map([
        ['APPLIED', 'RECONCILED_APPLIED'],
        ['NOT_APPLIED', 'RECONCILED_NOT_APPLIED'],
        ['DIVERGED', 'RECONCILED_DIVERGED'],
      ]);
      const nextState = verdictToState.get(verdict);
      if (!nextState) throw new Error('RECONCILE_VERDICT_INVALID');
      current.dispatchState = nextState;
      current.stateRev = expectedRev + 1;
      current.status = verdict === 'APPLIED' ? 'completed' : 'failed';
      current.reconciledAtUtc = new Date().toISOString();
      current.reconciliationEvidence = result?.evidence ?? null;
      if (!current.endedAtUtc) current.endedAtUtc = current.reconciledAtUtc;
      this.pruneCompletedJobs();
      return this.serializeJob(current);
    } finally {
      this._reconcilingJobs.delete(jobId);
    }
  }

  getJobOutput(jobId) {
    const rec = this.jobs.get(jobId);
    if (!rec) return null;
    return {
      ...this.serializeJob(rec),
      output: rec.output,
    };
  }

  async killPidTree(pid, bornMs = null) {
    const numericPid = Number(pid);
    if (!Number.isInteger(numericPid) || numericPid <= 0) {
      throw new Error('INVALID_NUMERIC_PID');
    }
    if (process.platform === 'win32') {
      try {
        return await killPidTreeVerified(numericPid, { bornMs });
      } catch (snapErr) {
        try {
          await execFileAsync('taskkill', ['/PID', String(numericPid), '/F'], {
            timeout: 5000,
            windowsHide: true,
          });
          return {
            killed: true,
            method: 'win32_taskkill_single',
            result: 'partial',
            killedTree: false,
            ownershipProof: 'pid_only_fallback',
            detail: snapErr?.message || '',
          };
        } catch (err) {
          const msg = `${err?.stderr || ''} ${err?.stdout || ''} ${err?.message || ''}`.trim();
          if (/not found|no running instance|не найден/i.test(msg)) {
            return {
              killed: true,
              method: 'already_exited',
              result: 'already_exited',
              killedTree: false,
              ownershipProof: 'none',
              detail: msg,
            };
          }
          try {
            process.kill(numericPid, 'SIGKILL');
            return {
              killed: true,
              method: 'node_sigkill_fallback',
              result: 'partial',
              killedTree: false,
              ownershipProof: 'pid_only_fallback',
              detail: msg,
            };
          } catch (innerErr) {
            if (innerErr?.code === 'ESRCH') {
              return {
                killed: true,
                method: 'already_exited',
                result: 'already_exited',
                killedTree: false,
                ownershipProof: 'none',
                detail: msg,
              };
            }
            return {
              killed: false,
              method: 'win32_kill_failed',
              result: 'failed',
              killedTree: false,
              ownershipProof: 'none',
              detail: innerErr?.message || msg,
            };
          }
        }
      }
    }
    try {
      process.kill(numericPid, 'SIGKILL');
      return {
        killed: true,
        method: 'posix_sigkill',
        result: 'partial',
        killedTree: false,
        ownershipProof: 'posix_pid_only',
      };
    } catch (err) {
      if (err?.code === 'ESRCH') {
        return {
          killed: true,
          method: 'already_exited',
          result: 'already_exited',
          killedTree: false,
          ownershipProof: 'none',
        };
      }
      return {
        killed: false,
        method: 'posix_kill_failed',
        result: 'failed',
        killedTree: false,
        ownershipProof: 'none',
        detail: err?.message || 'kill failed',
      };
    }
  }

  async stopJob(jobId) {
    const rec = this.jobs.get(jobId);
    if (!rec) {
      return { stopped: false, reason: 'JOB_NOT_FOUND', result: 'failed', killedTree: false, ownershipProof: 'none' };
    }
    if (!needsStop(rec)) {
      return {
        stopped: true,
        method: 'already_exited',
        result: 'already_exited',
        killedTree: false,
        ownershipProof: 'none',
        job: this.serializeJob(rec),
      };
    }
    let killResult = { killed: true, method: 'no_pid', result: 'already_exited', killedTree: false, ownershipProof: 'none' };
    if (rec.pid) {
      killResult = await this.killPidTree(rec.pid, rec.bornMs ?? null);
      // A close event may have confirmed exit during the tree kill.
      if (!needsStop(rec)) {
        return {
          stopped: true,
          method: 'already_exited',
          result: 'already_exited',
          killedTree: Boolean(killResult.killedTree),
          ownershipProof: killResult.ownershipProof || 'none',
          job: this.serializeJob(rec),
        };
      }
    }
    try {
      rec.child?.kill('SIGKILL');
    } catch (err) {
      if (err?.code !== 'ESRCH' && !killResult.killed) {
        killResult.detail = `${killResult.detail || ''} ${err?.message || ''}`.trim();
      }
    }
    let stillAlive = false;
    if (rec.pid && !killResult.killed) {
      try {
        process.kill(Number(rec.pid), 0);
        stillAlive = true;
      } catch (err) {
        if (err?.code !== 'ESRCH') {
          stillAlive = true;
        }
      }
    }
    if (!killResult.killed || stillAlive) {
      rec.status = 'stop_failed';
      return {
        stopped: false,
        reason: 'KILL_FAILED',
        result: 'failed',
        killedTree: false,
        ownershipProof: killResult.ownershipProof || 'none',
        detail: killResult.detail || 'Process termination could not be verified',
        job: this.serializeJob(rec),
      };
    }
    rec.status = 'stopped';
    if (UNRESOLVED_DISPATCH_STATES.has(rec.dispatchState)) {
      // Interrupted operations stay OUTCOME_UNKNOWN until read-only reconciliation verifies effect (P2-09).
      rec.dispatchState = 'OUTCOME_UNKNOWN';
      rec.stateRev = Number(rec.stateRev || 0) + 1;
    }
    rec.endedAtUtc = new Date().toISOString();
    this.pruneCompletedJobs();
    return {
      stopped: true,
      method: killResult.method,
      result: killResult.result || 'partial',
      killedTree: Boolean(killResult.killedTree),
      ownershipProof: killResult.ownershipProof || 'none',
      job: this.serializeJob(rec),
    };
  }

  async emergencyStopAll() {
    const active = [...this.jobs.values()].filter((r) => needsStop(r));
    const stoppedIds = [];
    const failedJobs = [];
    for (const rec of active) {
      const res = await this.stopJob(rec.jobId);
      if (res.stopped) {
        stoppedIds.push(rec.jobId);
      } else {
        failedJobs.push({ jobId: rec.jobId, reason: res.reason || 'KILL_FAILED', detail: res.detail || '' });
      }
    }
    return {
      allStopped: failedJobs.length === 0,
      stoppedCount: stoppedIds.length,
      stoppedIds,
      failedCount: failedJobs.length,
      failedJobs,
    };
  }

  async discoverExternalProcesses() {
    if (process.platform !== 'win32') return [];
    const script = [
      'Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -and ($_.CommandLine -match "Invoke-AutoOrchestrator|@openai\\\\codex|codex\\.js" -or ($_.Name -eq "claude.exe" -and $_.CommandLine -match "--permission-mode")) } |',
      'Select-Object ProcessId, Name, CreationDate, @{n="Cmd";e={ ($_.CommandLine -replace "\\s+", " ").Substring(0, [Math]::Min(160, $_.CommandLine.Length)) }} | ConvertTo-Json -Compress',
    ].join(' ');
    try {
      const { stdout } = await execFileAsync(this.pwshExe, ['-NoLogo', '-NoProfile', '-Command', script], {
        timeout: 4500,
        windowsHide: true,
      });
      const trimmed = String(stdout || '').trim();
      if (!trimmed) return [];
      const parsed = JSON.parse(trimmed);
      const list = Array.isArray(parsed) ? parsed : [parsed];
      return list.map((p) => ({
        pid: p.ProcessId,
        name: p.Name,
        cmd: redactSecrets(p.Cmd || ''),
      }));
    } catch {
      return [];
    }
  }
}
