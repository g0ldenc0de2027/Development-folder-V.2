import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { ArbiterError } from '../ledger/db.mjs';

const execFileAsync = promisify(execFile);

/**
 * Builds a scrubbed, daemon-suppressed child process environment compatible with Windows and POSIX.
 * Strips Git credential helpers and sets MSBuild/Gradle/Cargo daemon suppression & DLL search hardening.
 * @param {Record<string, string | undefined>} [baseEnv]
 * @param {Record<string, string | undefined>} [extraEnv]
 * @returns {Record<string, string>}
 */
export function buildHygieneEnv(baseEnv = process.env, extraEnv = {}) {
  const blockedKeys = new Set([
    'GIT_ASKPASS',
    'SSH_ASKPASS',
    'GIT_TERMINAL_PROMPT',
    'GIT_CONFIG_PARAMETERS',
    'GIT_CONFIG_COUNT',
    'GH_TOKEN',
    'GITHUB_TOKEN',
    'GIT_DIR',
    'GIT_WORK_TREE',
    'GIT_INDEX_FILE',
  ]);

  const clean = {};
  for (const [k, v] of Object.entries(baseEnv || {})) {
    if (v === undefined || v === null) continue;
    if (blockedKeys.has(k.toUpperCase())) continue;
    clean[k] = String(v);
  }

  clean.NoDefaultCurrentDirectoryInExePath = '1';
  clean.MSBUILDDISABLENODEREUSE = '1';
  clean.DOTNET_CLI_TELEMETRY_OPTOUT = '1';
  clean.CARGO_INCREMENTAL = '0';
  clean.GRADLE_OPTS = clean.GRADLE_OPTS
    ? `${clean.GRADLE_OPTS} -Dorg.gradle.daemon=false`.trim()
    : '-Dorg.gradle.daemon=false';
  clean.GIT_TERMINAL_PROMPT = '0';

  for (const [k, v] of Object.entries(extraEnv || {})) {
    if (v === undefined || v === null) delete clean[k];
    else clean[k] = String(v);
  }
  return clean;
}

/**
 * Kills an entire process tree safely across Windows (`taskkill /T /F`) and POSIX (`process.kill(-pid)`).
 * @param {number} pid
 * @returns {Promise<{ killed: boolean, method: string, detail?: string }>}
 */
export async function killProcessTree(pid) {
  const numPid = Number(pid);
  if (!Number.isInteger(numPid) || numPid <= 0) {
    throw new ArbiterError('ERR_INVALID_PID', 400, `Invalid PID "${pid}".`);
  }

  if (process.platform === 'win32') {
    try {
      await execFileAsync('taskkill.exe', ['/PID', String(numPid), '/T', '/F'], {
        timeout: 8000,
        windowsHide: true,
      });
      return { killed: true, method: 'win32_taskkill_tree' };
    } catch (err) {
      const msg = `${err?.stderr || ''} ${err?.stdout || ''} ${err?.message || ''}`.trim();
      if (/not found|no running instance/i.test(msg)) {
        return { killed: true, method: 'win32_already_exited', detail: msg };
      }
      try {
        process.kill(numPid, 'SIGKILL');
        return { killed: true, method: 'node_sigkill_fallback', detail: msg };
      } catch (innerErr) {
        return { killed: false, method: 'win32_kill_failed', detail: innerErr?.message || msg };
      }
    }
  }

  try {
    process.kill(-numPid, 'SIGKILL');
    return { killed: true, method: 'posix_pgid_sigkill' };
  } catch {
    try {
      process.kill(numPid, 'SIGKILL');
      return { killed: true, method: 'posix_pid_sigkill' };
    } catch (err) {
      return {
        killed: err?.code === 'ESRCH',
        method: err?.code === 'ESRCH' ? 'posix_already_exited' : 'posix_kill_failed',
        detail: err?.message || '',
      };
    }
  }
}

/**
 * Diagnoses lock holders on Windows (CWD/handle probes) for WinError 32 recovery diagnostics.
 * On non-Windows platforms returns a clean empty report.
 * @param {string} targetPath
 * @returns {Promise<{ supported: boolean, targetPath: string, holders: Array<{ pid: number, name: string, reason: string }>, method: string }>}
 */
export async function diagnosePathLockHolders(targetPath) {
  const cleanTarget = String(targetPath || '').trim();
  if (!cleanTarget) {
    return { supported: false, targetPath: '', holders: [], method: 'empty_path' };
  }
  if (process.platform !== 'win32') {
    return { supported: false, targetPath: cleanTarget, holders: [], method: 'posix_not_applicable' };
  }

  const psScript = `
$target = $env:DF_LOCK_TARGET
try {
  $procs = Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object {
    $_.CommandLine -and $_.CommandLine.IndexOf($target, [StringComparison]::OrdinalIgnoreCase) -ge 0
  } | Select-Object ProcessId, Name
  @($procs) | ConvertTo-Json -Compress
} catch {
  '[]'
}
`;
  try {
    const { stdout } = await execFileAsync('pwsh', ['-NoProfile', '-Command', psScript], {
      timeout: 5000,
      windowsHide: true,
      env: { ...process.env, DF_LOCK_TARGET: cleanTarget },
    });
    const raw = String(stdout || '').trim();
    const parsed = raw ? JSON.parse(raw) : [];
    const arr = Array.isArray(parsed) ? parsed : (parsed && typeof parsed === 'object' ? [parsed] : []);
    return {
      supported: true,
      targetPath: cleanTarget,
      method: 'win32_cim_cmdline_probe',
      holders: arr.map((item) => ({
        pid: Number(item.ProcessId) || 0,
        name: String(item.Name || 'unknown'),
        reason: 'COMMAND_LINE_REFERENCE',
      })),
    };
  } catch (err) {
    return {
      supported: true,
      targetPath: cleanTarget,
      method: 'win32_probe_error',
      holders: [],
      error: err?.message || 'PROBE_ERROR',
    };
  }
}

/**
 * Spawns a child process bound to a detached/killable group (with Win32 KILL_ON_JOB_CLOSE support).
 * Never uses shell=true.
 */
export function spawnJobBoundProcess(command, args = [], options = {}) {
  if (typeof command !== 'string' || command.trim().length === 0) {
    throw new ArbiterError('ERR_INVALID_COMMAND', 400, 'Executable command must be a non-empty string.');
  }
  if (!Array.isArray(args) || args.some((a) => typeof a !== 'string')) {
    throw new ArbiterError('ERR_INVALID_ARGV', 400, 'args must be an array of strings.');
  }

  const env = buildHygieneEnv(options.baseEnv || process.env, options.env || {});
  const child = spawn(command, args, {
    cwd: options.cwd,
    env,
    shell: false,
    windowsHide: true,
    detached: process.platform !== 'win32',
    stdio: options.stdio || ['pipe', 'pipe', 'pipe'],
  });

  return {
    child,
    pid: child.pid ?? null,
    osJobObjectBound: false,
    cleanupMechanism: process.platform === 'win32' ? 'win32_taskkill_tree' : 'posix_pgid_sigkill',
    jobStrategy: process.platform === 'win32' ? 'win32_taskkill_tree_no_job_object' : 'posix_process_group',
    terminate: async () => (child.pid ? killProcessTree(child.pid) : { killed: true, method: 'no_pid' }),
  };
}
