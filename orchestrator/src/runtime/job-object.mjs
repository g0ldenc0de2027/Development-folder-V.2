import { spawn, execFile } from 'node:child_process';
import fsSync from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { ArbiterError } from '../ledger/db.mjs';

const execFileAsync = promisify(execFile);
const WIN32_JOB_RUNNER_PS1 = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  'win32',
  'win32-job-runner.ps1',
);

/**
 * Normalizes a Windows semicolon-separated PATH string:
 * - deduplicates case-insensitively while preserving order
 * - drops non-existent local directories
 * - preserves UNC paths (\\server\share...) WITHOUT probing the network
 * - fails closed if resulting length exceeds maxLength (default 8191 cmd.exe limit)
 */
export function normalizeWindowsPath(rawPath, { maxLength = 8191, existsSync = fsSync.existsSync } = {}) {
  const text = String(rawPath ?? '');
  if (!text) return '';
  const limit = Number(maxLength);
  if (!Number.isFinite(limit) || limit <= 0) {
    throw new ArbiterError('ERR_INVALID_PATH_LIMIT', 400, `Invalid maxLength "${maxLength}".`);
  }
  const seen = new Set();
  const kept = [];
  for (const part of text.split(';')) {
    const trimmed = part.trim().replace(/^"+|"+$/g, '');
    if (!trimmed) continue;
    const key = trimmed.replace(/[\\/]+$/, '').toLowerCase();
    if (!key || seen.has(key)) continue;
    const isUnc = trimmed.startsWith('\\\\') || trimmed.startsWith('//');
    if (!isUnc) {
      let exists = false;
      try {
        exists = Boolean(existsSync(trimmed));
      } catch {
        exists = false;
      }
      if (!exists) continue;
    }
    seen.add(key);
    kept.push(trimmed);
  }
  const joined = kept.join(';');
  if (joined.length > limit) {
    throw new ArbiterError(
      'ERR_PATH_TOO_LONG',
      400,
      `Normalized Windows PATH length (${joined.length}) exceeds limit (${limit}).`,
      { length: joined.length, maxLength: limit },
    );
  }
  return joined;
}

/**
 * Builds a scrubbed, daemon-suppressed child process environment compatible with Windows and POSIX.
 * Strips Git credential helpers and sets MSBuild/Gradle/Cargo/Go daemon suppression & DLL search hardening.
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
    'NODE_OPTIONS',
    'DOCKER_AUTH_CONFIG',
    'DATABASE_URL',
  ]);
  const sensitiveKeyRe = /(?:^|_)(?:API_KEY|ACCESS_KEY|SECRET|TOKEN|PASSWORD|PASSWD|PWD|CREDENTIALS?|AUTH_CONFIG|AUTH_TOKEN|PRIVATE_KEY|CONNSTR|CONNECTION_STRING|DATABASE_URL|REDIS_URL|MONGO(?:DB)?_URL|POSTGRES(?:QL)?_URL|MYSQL_URL|AMQP_URL|NODE_OPTIONS)(?:_|$)/i;
  const isBlockedKey = (k) => {
    const upper = String(k || '').toUpperCase();
    return blockedKeys.has(upper) || upper.startsWith('DF_JOB_') || upper.startsWith('DF_APPC_') || sensitiveKeyRe.test(upper);
  };

  const isWin = process.platform === 'win32';
  const clean = {};
  const keyMap = new Map();
  const setEnv = (k, v) => {
    const canon = isWin ? k.toLowerCase() : k;
    const prevKey = keyMap.get(canon);
    if (prevKey && prevKey !== k) delete clean[prevKey];
    keyMap.set(canon, k);
    clean[k] = String(v);
  };
  const delEnv = (k) => {
    const canon = isWin ? k.toLowerCase() : k;
    const prevKey = keyMap.get(canon);
    if (prevKey) {
      delete clean[prevKey];
      keyMap.delete(canon);
    }
    delete clean[k];
  };

  for (const [k, v] of Object.entries(baseEnv || {})) {
    if (v === undefined || v === null) continue;
    if (isBlockedKey(k)) continue;
    setEnv(k, v);
  }

  setEnv('NoDefaultCurrentDirectoryInExePath', '1');
  setEnv('MSBUILDDISABLENODEREUSE', '1');
  setEnv('DOTNET_CLI_TELEMETRY_OPTOUT', '1');
  setEnv('DOTNET_ADD_GLOBAL_TOOLS_TO_PATH', '0');
  setEnv('DOTNET_NOLOGO', 'true');
  setEnv('GOTOOLCHAIN', 'local');
  setEnv('CARGO_INCREMENTAL', '0');
  const existingGradle = clean[keyMap.get(isWin ? 'gradle_opts' : 'GRADLE_OPTS') || 'GRADLE_OPTS'];
  setEnv('GRADLE_OPTS', existingGradle
    ? `${existingGradle} -Dorg.gradle.daemon=false`.trim()
    : '-Dorg.gradle.daemon=false');
  setEnv('GIT_TERMINAL_PROMPT', '0');

  const leasePlaceholderRe = /^__DF_LEASE_[0-9a-f]{16}__$/;
  for (const [k, v] of Object.entries(extraEnv || {})) {
    if (v === undefined || v === null) delEnv(k);
    else if (isBlockedKey(k) && !(typeof v === 'string' && leasePlaceholderRe.test(v))) continue;
    else setEnv(k, v);
  }

  if (isWin) {
    const pathKey = keyMap.get('path');
    if (pathKey && clean[pathKey]) {
      clean[pathKey] = normalizeWindowsPath(clean[pathKey]);
    }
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

function quoteWin32Arg(arg) {
  const s = String(arg ?? '');
  if (s.length > 0 && !/[\s"]/.test(s)) return s;
  let out = '"';
  let bs = 0;
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (ch === '\\') {
      bs += 1;
    } else if (ch === '"') {
      out += '\\'.repeat(bs * 2 + 1) + '"';
      bs = 0;
    } else {
      out += '\\'.repeat(bs) + ch;
      bs = 0;
    }
  }
  out += '\\'.repeat(bs * 2) + '"';
  return out;
}

function resolveWin32Executable(command, searchPath = '', cwd = '') {
  const raw = String(command || '').trim();
  if (!raw) throw new ArbiterError('ERR_INVALID_COMMAND', 400, 'Executable command must be a non-empty string.');
  if (path.isAbsolute(raw)) {
    if (!fsSync.existsSync(raw)) throw new ArbiterError('ERR_COMMAND_NOT_FOUND', 404, `Executable not found: ${raw}`);
    return raw;
  }
  const hasSep = raw.includes('\\') || raw.includes('/');
  if (hasSep) {
    const resolved = path.resolve(cwd || process.cwd(), raw);
    if (!fsSync.existsSync(resolved)) throw new ArbiterError('ERR_COMMAND_NOT_FOUND', 404, `Executable not found: ${resolved}`);
    return resolved;
  }
  const exts = path.extname(raw) ? [''] : ['.exe', '.cmd', '.bat', ''];
  for (const dir of String(searchPath || '').split(';').filter(Boolean)) {
    const cleanDir = dir.trim().replace(/^"+|"+$/g, '');
    if (!cleanDir || !path.isAbsolute(cleanDir)) continue;
    for (const ext of exts) {
      const candidate = path.join(cleanDir, `${raw}${ext}`);
      try {
        if (fsSync.existsSync(candidate) && fsSync.statSync(candidate).isFile()) return candidate;
      } catch {}
    }
  }
  throw new ArbiterError('ERR_COMMAND_NOT_FOUND', 404, `Executable not found in trusted PATH: ${raw}`);
}

/**
 * Executes a process directly inside an unnamed Win32 Job Object (KILL_ON_JOB_CLOSE, zero breakaway,
 * PROC_THREAD_ATTRIBUTE_JOB_LIST + PROC_THREAD_ATTRIBUTE_HANDLE_LIST, bounded shared stdout+stderr cap,
 * verified QueryInformationJobObject accounting, and ActiveProcesses == 0 confirmation).
 */
export async function runWithWin32JobObject({
  command,
  args = [],
  cwd = process.cwd(),
  baseEnv = process.env,
  env = {},
  timeoutMs = 30_000,
  maxOutputBytes = 1024 * 1024,
} = {}) {
  if (process.platform !== 'win32') {
    throw new ArbiterError('ERR_WIN32_JOB_OBJECT_UNSUPPORTED', 501, 'Win32 Job Object runner requires Windows.');
  }
  if (typeof command !== 'string' || command.trim().length === 0) {
    throw new ArbiterError('ERR_INVALID_COMMAND', 400, 'Executable command must be a non-empty string.');
  }
  if (!Array.isArray(args) || args.some((a) => typeof a !== 'string')) {
    throw new ArbiterError('ERR_INVALID_ARGV', 400, 'args must be an array of strings.');
  }
  const trustedPath = process.env.PATH || process.env.Path || '';
  const pwshExe = resolveWin32Executable('pwsh.exe', trustedPath);
  const appPath = resolveWin32Executable(command, trustedPath, cwd);
  const cmdLine = [appPath, ...args].map(quoteWin32Arg).join(' ');
  const safeTimeout = Math.max(100, Math.min(600_000, Math.floor(Number(timeoutMs) || 30_000)));
  const safeCap = Math.max(1024, Math.min(16 * 1024 * 1024, Math.floor(Number(maxOutputBytes) || 1024 * 1024)));
  const cleanEnv = buildHygieneEnv(baseEnv, env);
  const { stdout } = await execFileAsync(
    pwshExe,
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-File', WIN32_JOB_RUNNER_PS1],
    {
      timeout: safeTimeout + 15_000,
      maxBuffer: Math.max(16 * 1024 * 1024, safeCap * 8),
      windowsHide: true,
      env: {
        ...cleanEnv,
        DF_JOB_APP: appPath,
        DF_JOB_CMD: cmdLine,
        DF_JOB_CWD: String(cwd || ''),
        DF_JOB_TIMEOUT: String(safeTimeout),
        DF_JOB_MAX_BYTES: String(safeCap),
        DF_JOB_ENV_JSON: JSON.stringify(cleanEnv),
      },
    },
  );
  const parsed = JSON.parse(String(stdout || '').trim());
  if (parsed.ErrorCode) {
    throw new ArbiterError('ERR_WIN32_JOB_RUNNER', 500, `Win32 Job Object runner failed: ${parsed.ErrorCode}`, parsed);
  }
  return {
    ok: Boolean(parsed.Ok),
    exitCode: Number(parsed.ExitCode),
    timedOut: Boolean(parsed.TimedOut),
    outputLimitExceeded: Boolean(parsed.OutputLimitExceeded),
    forcedDescendantsTerminated: Boolean(parsed.ForcedDescendantsTerminated),
    pipeDrainTimedOut: Boolean(parsed.PipeDrainTimedOut),
    jobObjectUsed: Boolean(parsed.JobObjectUsed),
    activeProcessesRemaining: Number(parsed.ActiveProcessesRemaining || 0),
    stdout: String(parsed.Stdout || ''),
    stderr: String(parsed.Stderr || ''),
  };
}
