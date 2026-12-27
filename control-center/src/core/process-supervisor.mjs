import { execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fsSync from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { redactSecrets } from './redaction.mjs';

const execFileAsync = promisify(execFile);
const MAX_RING_CHARS = 128 * 1024;
export const MAX_RETAINED_JOBS = 100;

function needsStop(record) {
  return record.status === 'running' || record.status === 'stop_failed';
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
      status: 'running',
      startedAtUtc: new Date().toISOString(),
      endedAtUtc: null,
      exitCode: null,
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
      if (record.pid) return;
      record.status = 'failed';
      record.endedAtUtc = new Date().toISOString();
      this.pruneCompletedJobs();
    });

    child.on('close', (code) => {
      record.exitCode = typeof code === 'number' ? code : -1;
      record.endedAtUtc = new Date().toISOString();
      if (needsStop(record)) {
        record.status = record.exitCode === 0 ? 'completed' : 'failed';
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
      .filter((r) => !needsStop(r))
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
      startedAtUtc: record.startedAtUtc,
      endedAtUtc: record.endedAtUtc,
      exitCode: record.exitCode,
      tail: record.output.slice(Math.max(0, record.output.length - 1200)),
    };
  }

  listJobs() {
    return [...this.jobs.values()]
      .sort((a, b) => (a.startedAtUtc < b.startedAtUtc ? 1 : -1))
      .map((rec) => this.serializeJob(rec));
  }

  getJobOutput(jobId) {
    const rec = this.jobs.get(jobId);
    if (!rec) return null;
    return {
      ...this.serializeJob(rec),
      output: rec.output,
    };
  }

  async killPidTree(pid) {
    const numericPid = Number(pid);
    if (!Number.isInteger(numericPid) || numericPid <= 0) {
      throw new Error('INVALID_NUMERIC_PID');
    }
    if (process.platform === 'win32') {
      try {
        await execFileAsync('taskkill', ['/PID', String(numericPid), '/T', '/F'], {
          timeout: 5000,
          windowsHide: true,
        });
        // ADR-0013: PID-only taskkill cannot prove ownership of detached/re-parented descendants.
        return {
          killed: true,
          method: 'win32_taskkill',
          result: 'partial',
          killedTree: false,
          ownershipProof: 'pid_only_taskkill',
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
            ownershipProof: 'pid_only_taskkill',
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
      killResult = await this.killPidTree(rec.pid);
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
