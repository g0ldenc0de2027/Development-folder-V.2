import { spawn, execFile } from 'node:child_process';
import fsSync from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { ArbiterError } from '../ledger/db.mjs';

const execFileAsync = promisify(execFile);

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
  ]);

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
    if (blockedKeys.has(k.toUpperCase())) continue;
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

  for (const [k, v] of Object.entries(extraEnv || {})) {
    if (v === undefined || v === null) delEnv(k);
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

const WIN32_JOB_CS = `
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.Win32.SafeHandles;

namespace DfV2Runtime {
  public sealed class JobResult {
    public bool Ok;
    public int ExitCode = -1;
    public bool TimedOut;
    public bool OutputLimitExceeded;
    public bool ForcedDescendantsTerminated;
    public bool PipeDrainTimedOut;
    public bool JobObjectUsed = true;
    public uint ActiveProcessesRemaining;
    public string ErrorCode = "";
    public string Stdout = "";
    public string Stderr = "";
  }
  public static class Win32JobRunner {
    [StructLayout(LayoutKind.Sequential)] struct SECURITY_ATTRIBUTES { public int Length; public IntPtr SecurityDescriptor; public int InheritHandle; }
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] struct STARTUPINFO { public int Cb; public string Reserved; public string Desktop; public string Title; public int X, Y, XSize, YSize, XCountChars, YCountChars, FillAttribute, Flags; public short ShowWindow, Reserved2; public IntPtr Reserved2Pointer, StandardInput, StandardOutput, StandardError; }
    [StructLayout(LayoutKind.Sequential)] struct STARTUPINFOEX { public STARTUPINFO StartupInfo; public IntPtr AttributeList; }
    [StructLayout(LayoutKind.Sequential)] struct PROCESS_INFORMATION { public IntPtr Process, Thread; public int ProcessId, ThreadId; }
    [StructLayout(LayoutKind.Sequential)] struct JOBOBJECT_BASIC_LIMIT_INFORMATION { public long PerProcessUserTimeLimit, PerJobUserTimeLimit; public uint LimitFlags; public UIntPtr MinimumWorkingSetSize, MaximumWorkingSetSize; public uint ActiveProcessLimit; public UIntPtr Affinity; public uint PriorityClass, SchedulingClass; }
    [StructLayout(LayoutKind.Sequential)] struct IO_COUNTERS { public ulong ReadOperationCount, WriteOperationCount, OtherOperationCount, ReadTransferCount, WriteTransferCount, OtherTransferCount; }
    [StructLayout(LayoutKind.Sequential)] struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION { public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation; public IO_COUNTERS IoInfo; public UIntPtr ProcessMemoryLimit, JobMemoryLimit, PeakProcessMemoryUsed, PeakJobMemoryUsed; }
    [StructLayout(LayoutKind.Sequential)] struct JOBOBJECT_BASIC_ACCOUNTING_INFORMATION { public long TotalUserTime, TotalKernelTime, ThisPeriodTotalUserTime, ThisPeriodTotalKernelTime; public uint TotalPageFaults, TotalProcesses, ActiveProcesses, TotalTerminatedProcesses; }

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)] static extern IntPtr CreateJobObject(IntPtr attrs, string name);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool SetInformationJobObject(IntPtr job, int cls, ref JOBOBJECT_EXTENDED_LIMIT_INFORMATION info, uint len);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool QueryInformationJobObject(IntPtr job, int cls, out JOBOBJECT_BASIC_ACCOUNTING_INFORMATION info, uint len, IntPtr retLen);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool TerminateJobObject(IntPtr job, uint code);
    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)] static extern IntPtr CreateFile(string name, uint access, uint share, ref SECURITY_ATTRIBUTES sa, uint disp, uint flags, IntPtr tmpl);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool CreatePipe(out IntPtr r, out IntPtr w, ref SECURITY_ATTRIBUTES sa, uint size);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool SetHandleInformation(IntPtr h, uint mask, uint flags);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool InitializeProcThreadAttributeList(IntPtr list, int count, int flags, ref IntPtr size);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool UpdateProcThreadAttribute(IntPtr list, uint flags, IntPtr attr, IntPtr val, IntPtr cbSize, IntPtr prev, IntPtr retSize);
    [DllImport("kernel32.dll")] static extern void DeleteProcThreadAttributeList(IntPtr list);
    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)] static extern bool CreateProcess(string app, StringBuilder cmdLine, IntPtr pa, IntPtr ta, bool inherit, uint flags, IntPtr env, string cwd, ref STARTUPINFOEX si, out PROCESS_INFORMATION pi);
    [DllImport("kernel32.dll", SetLastError = true)] static extern uint WaitForSingleObject(IntPtr h, uint ms);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool GetExitCodeProcess(IntPtr h, out uint code);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool CloseHandle(IntPtr h);

    static bool Valid(IntPtr h) { return h != IntPtr.Zero && h != new IntPtr(-1); }

    static Task Pump(FileStream stream, MemoryStream target, object gate, long maxBytes, Action onOverflow, Func<int, long> addTotal, Func<long, int, int> reserveRetained) {
      return Task.Run(() => {
        byte[] buf = new byte[8192];
        while (true) {
          int n = stream.Read(buf, 0, buf.Length);
          if (n <= 0) break;
          lock (gate) {
            long total = addTotal(n);
            if (total > maxBytes) onOverflow();
            int take = reserveRetained(maxBytes, n);
            if (take > 0) target.Write(buf, 0, take);
          }
        }
      });
    }

    public static JobResult Run(string appPath, string commandLine, string cwd, int timeoutMs, long maxOutputBytes) {
      IntPtr job = IntPtr.Zero, nul = IntPtr.Zero, attrs = IntPtr.Zero, handles = IntPtr.Zero, jobs = IntPtr.Zero;
      IntPtr rOut = IntPtr.Zero, wOut = IntPtr.Zero, rErr = IntPtr.Zero, wErr = IntPtr.Zero;
      bool attrsReady = false, overflow = false, timedOut = false, forcedDesc = false, queryFailed = false;
      PROCESS_INFORMATION pi = new PROCESS_INFORMATION();
      MemoryStream outBuf = new MemoryStream();
      MemoryStream errBuf = new MemoryStream();
      FileStream outStream = null, errStream = null;
      Task tOut = null, tErr = null;
      object gate = new object();
      long totalBytes = 0;
      long retainedBytes = 0;
      JobResult res = new JobResult();

      try {
        if (string.IsNullOrEmpty(appPath) || !File.Exists(appPath)) { res.ErrorCode = "APP_PATH_INVALID"; return res; }
        job = CreateJobObject(IntPtr.Zero, null);
        if (!Valid(job)) { res.ErrorCode = "CREATE_JOB_FAILED"; return res; }
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
        limits.BasicLimitInformation.LimitFlags = 0x2000; // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE (no breakaway)
        if (!SetInformationJobObject(job, 9, ref limits, (uint)Marshal.SizeOf(typeof(JOBOBJECT_EXTENDED_LIMIT_INFORMATION)))) {
          res.ErrorCode = "SET_JOB_LIMITS_FAILED"; return res;
        }
        SECURITY_ATTRIBUTES sa = new SECURITY_ATTRIBUTES { Length = Marshal.SizeOf(typeof(SECURITY_ATTRIBUTES)), InheritHandle = 1 };
        nul = CreateFile("NUL", 0xC0000000, 3, ref sa, 3, 0, IntPtr.Zero);
        if (!Valid(nul) || !CreatePipe(out rOut, out wOut, ref sa, 0) || !CreatePipe(out rErr, out wErr, ref sa, 0)) {
          res.ErrorCode = "PIPE_CREATE_FAILED"; return res;
        }
        SetHandleInformation(rOut, 1, 0);
        SetHandleInformation(rErr, 1, 0);

        IntPtr attrSize = IntPtr.Zero;
        InitializeProcThreadAttributeList(IntPtr.Zero, 2, 0, ref attrSize);
        attrs = Marshal.AllocHGlobal(attrSize);
        if (!InitializeProcThreadAttributeList(attrs, 2, 0, ref attrSize)) {
          res.ErrorCode = "ATTR_INIT_FAILED"; return res;
        }
        attrsReady = true;
        handles = Marshal.AllocHGlobal(IntPtr.Size * 3);
        Marshal.WriteIntPtr(handles, 0, nul);
        Marshal.WriteIntPtr(handles, IntPtr.Size, wOut);
        Marshal.WriteIntPtr(handles, IntPtr.Size * 2, wErr);
        jobs = Marshal.AllocHGlobal(IntPtr.Size);
        Marshal.WriteIntPtr(jobs, job);
        if (!UpdateProcThreadAttribute(attrs, 0, new IntPtr(0x20002), handles, new IntPtr(IntPtr.Size * 3), IntPtr.Zero, IntPtr.Zero) ||
            !UpdateProcThreadAttribute(attrs, 0, new IntPtr(0x2000D), jobs, new IntPtr(IntPtr.Size), IntPtr.Zero, IntPtr.Zero)) {
          res.ErrorCode = "ATTR_UPDATE_FAILED"; return res;
        }
        STARTUPINFOEX si = new STARTUPINFOEX();
        si.StartupInfo.Cb = Marshal.SizeOf(typeof(STARTUPINFOEX));
        si.StartupInfo.Flags = 0x100;
        si.StartupInfo.StandardInput = nul;
        si.StartupInfo.StandardOutput = wOut;
        si.StartupInfo.StandardError = wErr;
        si.AttributeList = attrs;
        StringBuilder sb = new StringBuilder(commandLine);
        if (!CreateProcess(appPath, sb, IntPtr.Zero, IntPtr.Zero, true, 0x08080400, IntPtr.Zero, string.IsNullOrEmpty(cwd) ? null : cwd, ref si, out pi)) {
          res.ErrorCode = "CREATE_PROCESS_FAILED_" + Marshal.GetLastWin32Error(); return res;
        }
        CloseHandle(wOut); wOut = IntPtr.Zero;
        CloseHandle(wErr); wErr = IntPtr.Zero;
        outStream = new FileStream(new SafeFileHandle(rOut, true), FileAccess.Read, 8192, false); rOut = IntPtr.Zero;
        errStream = new FileStream(new SafeFileHandle(rErr, true), FileAccess.Read, 8192, false); rErr = IntPtr.Zero;
        Func<long, int, int> reserve = (cap, n) => {
          if (retainedBytes >= cap) return 0;
          int take = (int)Math.Min(n, cap - retainedBytes);
          retainedBytes += take;
          return take;
        };
        tOut = Pump(outStream, outBuf, gate, maxOutputBytes, () => { overflow = true; }, (n) => { totalBytes += n; return totalBytes; }, reserve);
        tErr = Pump(errStream, errBuf, gate, maxOutputBytes, () => { overflow = true; }, (n) => { totalBytes += n; return totalBytes; }, reserve);

        uint acctLen = (uint)Marshal.SizeOf(typeof(JOBOBJECT_BASIC_ACCOUNTING_INFORMATION));
        Stopwatch sw = Stopwatch.StartNew();
        JOBOBJECT_BASIC_ACCOUNTING_INFORMATION acct = new JOBOBJECT_BASIC_ACCOUNTING_INFORMATION();
        while (true) {
          if (!QueryInformationJobObject(job, 1, out acct, acctLen, IntPtr.Zero)) {
            queryFailed = true;
            res.ErrorCode = "QUERY_JOB_FAILED_" + Marshal.GetLastWin32Error();
            TerminateJobObject(job, 125);
            break;
          }
          lock (gate) { if (overflow || totalBytes > maxOutputBytes) { overflow = true; } }
          if (overflow) {
            if (acct.ActiveProcesses > 0) TerminateJobObject(job, 124);
            break;
          }
          if (sw.ElapsedMilliseconds >= timeoutMs) {
            timedOut = true;
            if (acct.ActiveProcesses > 0) TerminateJobObject(job, 123);
            break;
          }
          if (WaitForSingleObject(pi.Process, 0) == 0) {
            Stopwatch grace = Stopwatch.StartNew();
            while (acct.ActiveProcesses > 0 && grace.ElapsedMilliseconds < 150) {
              Thread.Sleep(10);
              if (!QueryInformationJobObject(job, 1, out acct, acctLen, IntPtr.Zero)) {
                queryFailed = true;
                res.ErrorCode = "QUERY_JOB_FAILED_" + Marshal.GetLastWin32Error();
                TerminateJobObject(job, 125);
                break;
              }
            }
            if (!queryFailed && acct.ActiveProcesses > 0) {
              forcedDesc = true;
              TerminateJobObject(job, 126);
            }
            break;
          }
          Thread.Sleep(15);
        }
        bool drainQueryOk = false;
        Stopwatch drain = Stopwatch.StartNew();
        do {
          if (!QueryInformationJobObject(job, 1, out acct, acctLen, IntPtr.Zero)) {
            queryFailed = true;
            if (string.IsNullOrEmpty(res.ErrorCode)) res.ErrorCode = "QUERY_JOB_FAILED_" + Marshal.GetLastWin32Error();
            TerminateJobObject(job, 125);
            break;
          }
          drainQueryOk = true;
          if (acct.ActiveProcesses == 0) break;
          Thread.Sleep(10);
        } while (drain.ElapsedMilliseconds < 2000);
        res.ActiveProcessesRemaining = drainQueryOk ? acct.ActiveProcesses : 1u;
        bool drained = (tOut == null || tErr == null) || Task.WaitAll(new Task[] { tOut, tErr }, 1500);
        res.PipeDrainTimedOut = !drained;
        if (!drained && string.IsNullOrEmpty(res.ErrorCode)) res.ErrorCode = "PIPE_DRAIN_TIMEOUT";
        uint ec = 0;
        if (GetExitCodeProcess(pi.Process, out ec)) res.ExitCode = (int)ec;
        res.TimedOut = timedOut;
        res.OutputLimitExceeded = overflow;
        res.ForcedDescendantsTerminated = forcedDesc;
        res.Ok = !queryFailed && drainQueryOk && drained && !timedOut && !overflow && !forcedDesc && acct.ActiveProcesses == 0 && res.ExitCode == 0;
        lock (gate) {
          res.Stdout = Encoding.UTF8.GetString(outBuf.ToArray());
          res.Stderr = Encoding.UTF8.GetString(errBuf.ToArray());
        }
        return res;
      } finally {
        if (Valid(job)) { CloseHandle(job); job = IntPtr.Zero; }
        try { if (outStream != null) outStream.Dispose(); } catch {}
        try { if (errStream != null) errStream.Dispose(); } catch {}
        if (Valid(pi.Thread)) CloseHandle(pi.Thread);
        if (Valid(pi.Process)) CloseHandle(pi.Process);
        if (Valid(wOut)) CloseHandle(wOut);
        if (Valid(wErr)) CloseHandle(wErr);
        if (Valid(rOut)) CloseHandle(rOut);
        if (Valid(rErr)) CloseHandle(rErr);
        if (Valid(nul)) CloseHandle(nul);
        if (attrsReady) DeleteProcThreadAttributeList(attrs);
        if (attrs != IntPtr.Zero) Marshal.FreeHGlobal(attrs);
        if (handles != IntPtr.Zero) Marshal.FreeHGlobal(handles);
        if (jobs != IntPtr.Zero) Marshal.FreeHGlobal(jobs);
      }
    }
  }
}
`;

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
  const cleanEnv = buildHygieneEnv(process.env, env);
  const psScript = [
    '$ErrorActionPreference = "Stop"',
    'if (-not ("DfV2Runtime.Win32JobRunner" -as [type])) { Add-Type -TypeDefinition $env:DF_JOB_CS }',
    '$r = [DfV2Runtime.Win32JobRunner]::Run($env:DF_JOB_APP, $env:DF_JOB_CMD, $env:DF_JOB_CWD, [int]$env:DF_JOB_TIMEOUT, [long]$env:DF_JOB_MAX_BYTES)',
    '$r | ConvertTo-Json -Compress',
  ].join('; ');

  const { stdout } = await execFileAsync(
    pwshExe,
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', psScript],
    {
      timeout: safeTimeout + 15_000,
      maxBuffer: Math.max(16 * 1024 * 1024, safeCap * 8),
      windowsHide: true,
      env: {
        ...cleanEnv,
        DF_JOB_CS: WIN32_JOB_CS,
        DF_JOB_APP: appPath,
        DF_JOB_CMD: cmdLine,
        DF_JOB_CWD: String(cwd || ''),
        DF_JOB_TIMEOUT: String(safeTimeout),
        DF_JOB_MAX_BYTES: String(safeCap),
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
