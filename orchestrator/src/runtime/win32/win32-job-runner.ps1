#Requires -Version 7.4
# Reviewed Win32 Job Object runner (extracted from orchestrator/src/runtime/job-object.mjs for G04/IMM-10 auditability).
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$appPath = [string][Environment]::GetEnvironmentVariable('DF_JOB_APP')
$cmdLine = [string][Environment]::GetEnvironmentVariable('DF_JOB_CMD')
$cwd = [string][Environment]::GetEnvironmentVariable('DF_JOB_CWD')
$rawTimeout = [Environment]::GetEnvironmentVariable('DF_JOB_TIMEOUT')
$timeoutMs = if ($rawTimeout) { [int]$rawTimeout } else { 30000 }
$rawMax = [Environment]::GetEnvironmentVariable('DF_JOB_MAX_BYTES')
$maxBytes = if ($rawMax) { [long]$rawMax } else { 1048576L }
$envJson = [string][Environment]::GetEnvironmentVariable('DF_JOB_ENV_JSON')

Remove-Item Env:DF_JOB_APP, Env:DF_JOB_CMD, Env:DF_JOB_CWD, Env:DF_JOB_TIMEOUT, Env:DF_JOB_MAX_BYTES, Env:DF_JOB_ENV_JSON -ErrorAction SilentlyContinue

[string[]]$envEntries = @()
if (-not [string]::IsNullOrWhiteSpace($envJson)) {
    $parsedEnv = $envJson | ConvertFrom-Json -AsHashtable
    $pairs = [Collections.Generic.List[string]]::new()
    if ($parsedEnv -is [Collections.IDictionary]) {
        foreach ($key in ($parsedEnv.Keys | Sort-Object -CaseSensitive:$false)) {
            $k = [string]$key
            if ([string]::IsNullOrEmpty($k) -or $k.Contains('=') -or $k.Contains([char]0)) { continue }
            $v = [string]$parsedEnv[$key]
            if ($v.Contains([char]0)) { continue }
            $pairs.Add("$k=$v")
        }
    }
    $envEntries = $pairs.ToArray()
} else {
    $pairs = [Collections.Generic.List[string]]::new()
    foreach ($entry in [Environment]::GetEnvironmentVariables().GetEnumerator()) {
        $k = [string]$entry.Key
        if ($k.StartsWith('DF_JOB_', [StringComparison]::OrdinalIgnoreCase)) { continue }
        if ([string]::IsNullOrEmpty($k) -or $k.Contains('=') -or $k.Contains([char]0)) { continue }
        $v = [string]$entry.Value
        if ($v.Contains([char]0)) { continue }
        $pairs.Add("$k=$v")
    }
    $envEntries = $pairs.ToArray()
}

if (-not ('DfV2Runtime.Win32JobRunner' -as [type])) {
    Add-Type -TypeDefinition @'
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

    static IntPtr BuildEnvBlock(string[] envEntries) {
      var list = new List<string>();
      if (envEntries != null) {
        foreach (var raw in envEntries) {
          if (string.IsNullOrEmpty(raw)) continue;
          int eq = raw.IndexOf('=');
          if (eq <= 0 || raw.IndexOf('\0') >= 0) continue;
          list.Add(raw);
        }
      }
      list.Sort(StringComparer.OrdinalIgnoreCase);
      var sb = new StringBuilder();
      foreach (var item in list) sb.Append(item).Append('\0');
      if (sb.Length == 0) sb.Append('\0');
      sb.Append('\0');
      byte[] bytes = Encoding.Unicode.GetBytes(sb.ToString());
      IntPtr ptr = Marshal.AllocHGlobal(bytes.Length);
      Marshal.Copy(bytes, 0, ptr, bytes.Length);
      return ptr;
    }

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

    public static JobResult Run(string appPath, string commandLine, string cwd, int timeoutMs, long maxOutputBytes, string[] envEntries) {
      IntPtr job = IntPtr.Zero, nul = IntPtr.Zero, attrs = IntPtr.Zero, handles = IntPtr.Zero, jobs = IntPtr.Zero, envBlockPtr = IntPtr.Zero;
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
        envBlockPtr = BuildEnvBlock(envEntries);
        StringBuilder sb = new StringBuilder(commandLine);
        if (!CreateProcess(appPath, sb, IntPtr.Zero, IntPtr.Zero, true, 0x08080400, envBlockPtr, string.IsNullOrEmpty(cwd) ? null : cwd, ref si, out pi)) {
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
        if (envBlockPtr != IntPtr.Zero) Marshal.FreeHGlobal(envBlockPtr);
        if (attrsReady) DeleteProcThreadAttributeList(attrs);
        if (attrs != IntPtr.Zero) Marshal.FreeHGlobal(attrs);
        if (handles != IntPtr.Zero) Marshal.FreeHGlobal(handles);
        if (jobs != IntPtr.Zero) Marshal.FreeHGlobal(jobs);
      }
    }
  }
}
'@
}

$r = [DfV2Runtime.Win32JobRunner]::Run($appPath, $cmdLine, $cwd, $timeoutMs, $maxBytes, $envEntries)
$r | ConvertTo-Json -Compress
