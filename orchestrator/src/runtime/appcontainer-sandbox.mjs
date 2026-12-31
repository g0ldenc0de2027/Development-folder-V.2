import crypto from 'node:crypto';
import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { ArbiterError } from '../ledger/db.mjs';
import { buildHygieneEnv } from './job-object.mjs';

const execFileAsync = promisify(execFile);

export const APPCONTAINER_CAPABILITY_KEYS = Object.freeze([
  'workspaceRead',
  'workspaceWrite',
  'networkInternet',
  'networkLoopback',
  'processSpawn',
]);

const CAPABILITY_SIDS = Object.freeze({
  networkInternet: 'S-1-15-3-1', // internetClient
  networkLoopback: 'S-1-15-3-3', // privateNetworkClientServer
});

const DEFAULT_DENY_CAPS = Object.freeze({
  workspaceRead: false,
  workspaceWrite: false,
  networkInternet: false,
  networkLoopback: false,
  processSpawn: false,
});

function resolveSystem32Binary(exeName) {
  if (process.platform !== 'win32') return exeName;
  const sysRoot = process.env.SystemRoot || process.env.WINDIR || 'C:\\Windows';
  const candidate = path.join(sysRoot, 'System32', exeName);
  return fs.existsSync(candidate) ? candidate : exeName;
}

function normalizeCapMap(input) {
  const out = { ...DEFAULT_DENY_CAPS };
  if (input && typeof input === 'object' && !Array.isArray(input)) {
    for (const key of APPCONTAINER_CAPABILITY_KEYS) {
      out[key] = input[key] === true;
    }
  }
  return out;
}

/**
 * Computes the strict intersection (default-deny for unknown keys) of two capability sets.
 * Clean-room adaptation of can1357/isobox capability algebra.
 */
export function intersectCapabilities(a = {}, b = {}) {
  const left = normalizeCapMap(a);
  const right = normalizeCapMap(b);
  const out = {};
  for (const key of APPCONTAINER_CAPABILITY_KEYS) {
    out[key] = Boolean(left[key] && right[key]);
  }
  return Object.freeze(out);
}

/**
 * Computes the union (default-deny for unknown keys) of two capability sets.
 */
export function unionCapabilities(a = {}, b = {}) {
  const left = normalizeCapMap(a);
  const right = normalizeCapMap(b);
  const out = {};
  for (const key of APPCONTAINER_CAPABILITY_KEYS) {
    out[key] = Boolean(left[key] || right[key]);
  }
  return Object.freeze(out);
}

const PERMISSION_CEILINGS = Object.freeze({
  P0: Object.freeze({
    workspaceRead: true,
    workspaceWrite: false,
    networkInternet: false,
    networkLoopback: false,
    processSpawn: true,
  }),
  P1: Object.freeze({
    workspaceRead: true,
    workspaceWrite: true,
    networkInternet: false,
    networkLoopback: false,
    processSpawn: true,
  }),
  P2: Object.freeze({
    workspaceRead: true,
    workspaceWrite: true,
    networkInternet: false,
    networkLoopback: true,
    processSpawn: true,
  }),
  P3: Object.freeze({
    workspaceRead: true,
    workspaceWrite: true,
    networkInternet: true,
    networkLoopback: true,
    processSpawn: true,
  }),
});

/**
 * Resolves effective AppContainer capabilities by intersecting requested capabilities
 * with both caller policy and permission-level ceiling.
 * Unknown capability keys are always denied and listed in `denied`.
 */
export function resolveAppContainerCapabilities({
  permissionLevel = 'P0',
  requested = {},
  policy = null,
} = {}) {
  const ceiling = Object.hasOwn(PERMISSION_CEILINGS, permissionLevel)
    ? PERMISSION_CEILINGS[permissionLevel]
    : PERMISSION_CEILINGS.P0;
  const effectivePolicy = policy && typeof policy === 'object' ? policy : ceiling;
  const reqObj = requested && typeof requested === 'object' && !Array.isArray(requested)
    ? requested
    : { workspaceRead: true };

  const afterPolicy = intersectCapabilities(reqObj, effectivePolicy);
  const effective = intersectCapabilities(afterPolicy, ceiling);
  const denied = [];

  for (const [key, val] of Object.entries(reqObj)) {
    if (!APPCONTAINER_CAPABILITY_KEYS.includes(key)) {
      denied.push(key);
    } else if (val === true && !effective[key]) {
      denied.push(key);
    }
  }

  const capabilitySids = [];
  if (effective.networkInternet) capabilitySids.push(CAPABILITY_SIDS.networkInternet);
  if (effective.networkLoopback) capabilitySids.push(CAPABILITY_SIDS.networkLoopback);

  return {
    permissionLevel: Object.hasOwn(PERMISSION_CEILINGS, permissionLevel) ? permissionLevel : 'P0',
    effective,
    denied,
    capabilitySids,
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

function sanitizeProfileName(raw, { ephemeralProfile = true } = {}) {
  const clean = String(raw || '').replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 48);
  const nonce = `${process.pid}.${crypto.randomBytes(4).toString('hex')}`;
  if (clean && !ephemeralProfile) return clean;
  if (clean && ephemeralProfile) return `${clean}.${nonce}`.slice(0, 64);
  return `DfV2.AppC.${nonce}`;
}

const WIN32_APPCONTAINER_CS = `
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.Win32.SafeHandles;

namespace DfV2Sandbox {
  public sealed class AppContainerResult {
    public bool Ok;
    public int ExitCode = -1;
    public bool TimedOut;
    public bool OutputLimitExceeded;
    public string AppContainerSid = "";
    public string ErrorCode = "";
    public string Stdout = "";
    public string Stderr = "";
  }

  public static class AppContainerRunner {
    const uint JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x2000;
    const int JobObjectExtendedLimitInformation = 9;
    const uint EXTENDED_STARTUPINFO_PRESENT = 0x00080000;
    const uint CREATE_NO_WINDOW = 0x08000000;
    const uint CREATE_UNICODE_ENVIRONMENT = 0x00000400;
    const uint STARTF_USESTDHANDLES = 0x00000100;
    const uint HANDLE_FLAG_INHERIT = 0x00000001;
    const uint GENERIC_READ = 0x80000000;
    const uint FILE_SHARE_READ = 1;
    const uint FILE_SHARE_WRITE = 2;
    const uint OPEN_EXISTING = 3;
    const uint WAIT_TIMEOUT = 0x00000102;
    const uint SE_GROUP_ENABLED = 0x00000004;
    const int ERROR_ALREADY_EXISTS = unchecked((int)0x800700B7);
    static readonly IntPtr PROC_THREAD_ATTRIBUTE_HANDLE_LIST = (IntPtr)0x00020002;
    static readonly IntPtr PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES = (IntPtr)0x00020009;
    static readonly IntPtr PROC_THREAD_ATTRIBUTE_JOB_LIST = (IntPtr)0x0002000D;
    static readonly IntPtr INVALID_HANDLE_VALUE = (IntPtr)(-1);

    [StructLayout(LayoutKind.Sequential)]
    struct SECURITY_ATTRIBUTES {
      public int nLength;
      public IntPtr lpSecurityDescriptor;
      public bool bInheritHandle;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct SID_AND_ATTRIBUTES {
      public IntPtr Sid;
      public uint Attributes;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct SECURITY_CAPABILITIES {
      public IntPtr AppContainerSid;
      public IntPtr Capabilities;
      public uint CapabilityCount;
      public uint Reserved;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct STARTUPINFO {
      public int cb;
      public string lpReserved;
      public string lpDesktop;
      public string lpTitle;
      public int dwX;
      public int dwY;
      public int dwXSize;
      public int dwYSize;
      public int dwXCountChars;
      public int dwYCountChars;
      public int dwFillAttribute;
      public uint dwFlags;
      public short wShowWindow;
      public short cbReserved2;
      public IntPtr lpReserved2;
      public IntPtr hStdInput;
      public IntPtr hStdOutput;
      public IntPtr hStdError;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct STARTUPINFOEX {
      public STARTUPINFO StartupInfo;
      public IntPtr lpAttributeList;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct PROCESS_INFORMATION {
      public IntPtr hProcess;
      public IntPtr hThread;
      public uint dwProcessId;
      public uint dwThreadId;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct JOBOBJECT_BASIC_LIMIT_INFORMATION {
      public long PerProcessUserTimeLimit;
      public long PerJobUserTimeLimit;
      public uint LimitFlags;
      public UIntPtr MinimumWorkingSetSize;
      public UIntPtr MaximumWorkingSetSize;
      public uint ActiveProcessLimit;
      public UIntPtr Affinity;
      public uint PriorityClass;
      public uint SchedulingClass;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct IO_COUNTERS {
      public ulong ReadOperationCount;
      public ulong WriteOperationCount;
      public ulong OtherOperationCount;
      public ulong ReadTransferCount;
      public ulong WriteTransferCount;
      public ulong OtherTransferCount;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION {
      public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation;
      public IO_COUNTERS IoInfo;
      public UIntPtr ProcessMemoryLimit;
      public UIntPtr JobMemoryLimit;
      public UIntPtr PeakProcessMemoryUsed;
      public UIntPtr PeakJobMemoryUsed;
    }

    [DllImport("userenv.dll", CharSet = CharSet.Unicode)]
    static extern int CreateAppContainerProfile(
      string pszAppContainerName, string pszDisplayName, string pszDescription,
      IntPtr pCapabilities, uint dwCapabilityCount, out IntPtr ppSidAppContainerSid);

    [DllImport("userenv.dll", CharSet = CharSet.Unicode)]
    static extern int DeriveAppContainerSidFromAppContainerName(
      string pszAppContainerName, out IntPtr ppSidAppContainerSid);

    [DllImport("userenv.dll", CharSet = CharSet.Unicode)]
    public static extern int DeleteAppContainerProfile(string pszAppContainerName);

    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool ConvertSidToStringSidW(IntPtr pSid, out IntPtr strSid);

    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool ConvertStringSidToSidW(string stringSid, out IntPtr pSid);

    [DllImport("advapi32.dll")]
    static extern IntPtr FreeSid(IntPtr pSid);

    [DllImport("kernel32.dll")]
    static extern IntPtr LocalFree(IntPtr hMem);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool CloseHandle(IntPtr hObject);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool CreatePipe(out IntPtr hRead, out IntPtr hWrite, ref SECURITY_ATTRIBUTES sa, uint size);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool SetHandleInformation(IntPtr hObject, uint dwMask, uint dwFlags);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern IntPtr CreateFileW(
      string lpFileName, uint dwDesiredAccess, uint dwShareMode,
      ref SECURITY_ATTRIBUTES lpSecurityAttributes, uint dwCreationDisposition,
      uint dwFlagsAndAttributes, IntPtr hTemplateFile);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern IntPtr CreateJobObjectW(IntPtr lpJobAttributes, string lpName);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool SetInformationJobObject(IntPtr hJob, int infoClass, ref JOBOBJECT_EXTENDED_LIMIT_INFORMATION info, int cbInfo);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool TerminateJobObject(IntPtr hJob, uint uExitCode);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool InitializeProcThreadAttributeList(IntPtr lpAttributeList, int dwAttributeCount, int dwFlags, ref IntPtr lpSize);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool UpdateProcThreadAttribute(
      IntPtr lpAttributeList, uint dwFlags, IntPtr attribute, IntPtr lpValue, IntPtr cbSize,
      IntPtr lpPreviousValue, IntPtr lpReturnSize);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern void DeleteProcThreadAttributeList(IntPtr lpAttributeList);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool CreateProcessW(
      string lpApplicationName, StringBuilder lpCommandLine, IntPtr lpProcessAttributes,
      IntPtr lpThreadAttributes, bool bInheritHandles, uint dwCreationFlags,
      IntPtr lpEnvironment, string lpCurrentDirectory, ref STARTUPINFOEX lpStartupInfo,
      out PROCESS_INFORMATION lpProcessInformation);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern uint WaitForSingleObject(IntPtr hHandle, uint dwMilliseconds);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool GetExitCodeProcess(IntPtr hProcess, out uint lpExitCode);

    static bool Valid(IntPtr h) { return h != IntPtr.Zero && h != INVALID_HANDLE_VALUE; }

    public static string EnsureProfile(string profileName) {
      IntPtr sidPtr = IntPtr.Zero;
      try {
        int hr = CreateAppContainerProfile(profileName, "DF V2 Sandbox", "Ephemeral DF AppContainer", IntPtr.Zero, 0, out sidPtr);
        if (hr == ERROR_ALREADY_EXISTS) {
          hr = DeriveAppContainerSidFromAppContainerName(profileName, out sidPtr);
        }
        if (hr != 0 || sidPtr == IntPtr.Zero) {
          throw new InvalidOperationException("PROFILE_CREATE_HR_" + hr.ToString("X8"));
        }
        IntPtr strPtr = IntPtr.Zero;
        if (!ConvertSidToStringSidW(sidPtr, out strPtr)) {
          throw new InvalidOperationException("SID_TO_STRING_FAILED_" + Marshal.GetLastWin32Error());
        }
        try {
          return Marshal.PtrToStringUni(strPtr) ?? "";
        } finally {
          LocalFree(strPtr);
        }
      } finally {
        if (sidPtr != IntPtr.Zero) FreeSid(sidPtr);
      }
    }

    public static void DeleteProfile(string profileName) {
      try { DeleteAppContainerProfile(profileName); } catch {}
    }

    static Task DrainPipeAsync(FileStream stream, MemoryStream target, MemoryStream other, long maxTotalBytes, object gate, Action onOverflow) {
      return Task.Run(() => {
        byte[] buf = new byte[4096];
        while (true) {
          int n = 0;
          try { n = stream.Read(buf, 0, buf.Length); } catch { break; }
          if (n <= 0) break;
          lock (gate) {
            long combined = target.Length + other.Length;
            long rem = maxTotalBytes - combined;
            if (rem > 0) {
              int take = (int)Math.Min(rem, n);
              target.Write(buf, 0, take);
            }
            if (target.Length + other.Length >= maxTotalBytes) {
              onOverflow();
            }
          }
        }
      });
    }

    public static AppContainerResult Run(
      string profileName, string appPath, string cmdLine, string cwd,
      string capSidsCsv, int timeoutMs, long maxBytes) {
      var res = new AppContainerResult();
      IntPtr acSid = IntPtr.Zero;
      IntPtr capArrayPtr = IntPtr.Zero;
      var capSidPtrs = new List<IntPtr>();
      IntPtr secCapPtr = IntPtr.Zero;
      IntPtr attrList = IntPtr.Zero;
      bool attrReady = false;
      IntPtr handlesPtr = IntPtr.Zero;
      IntPtr jobPtr = IntPtr.Zero;
      IntPtr job = IntPtr.Zero;
      IntPtr rOut = IntPtr.Zero, wOut = IntPtr.Zero, rErr = IntPtr.Zero, wErr = IntPtr.Zero, nul = IntPtr.Zero;
      PROCESS_INFORMATION pi = new PROCESS_INFORMATION();
      FileStream outStream = null, errStream = null;

      try {
        int hr = DeriveAppContainerSidFromAppContainerName(profileName, out acSid);
        if (hr != 0 || acSid == IntPtr.Zero) {
          res.ErrorCode = "DERIVE_SID_FAILED_" + hr.ToString("X8");
          return res;
        }
        IntPtr strSid = IntPtr.Zero;
        if (ConvertSidToStringSidW(acSid, out strSid)) {
          try { res.AppContainerSid = Marshal.PtrToStringUni(strSid) ?? ""; }
          finally { LocalFree(strSid); }
        }

        var capTokens = string.IsNullOrWhiteSpace(capSidsCsv)
          ? new string[0]
          : capSidsCsv.Split(new char[] { ',' }, StringSplitOptions.RemoveEmptyEntries);
        foreach (var sidText in capTokens) {
          IntPtr pCap = IntPtr.Zero;
          if (ConvertStringSidToSidW(sidText.Trim(), out pCap) && pCap != IntPtr.Zero) {
            capSidPtrs.Add(pCap);
          }
        }

        SECURITY_CAPABILITIES secCap = new SECURITY_CAPABILITIES();
        secCap.AppContainerSid = acSid;
        secCap.CapabilityCount = (uint)capSidPtrs.Count;
        secCap.Reserved = 0;
        if (capSidPtrs.Count > 0) {
          int elemSize = Marshal.SizeOf(typeof(SID_AND_ATTRIBUTES));
          capArrayPtr = Marshal.AllocHGlobal(elemSize * capSidPtrs.Count);
          for (int i = 0; i < capSidPtrs.Count; i++) {
            var entry = new SID_AND_ATTRIBUTES { Sid = capSidPtrs[i], Attributes = SE_GROUP_ENABLED };
            Marshal.StructureToPtr(entry, IntPtr.Add(capArrayPtr, i * elemSize), false);
          }
          secCap.Capabilities = capArrayPtr;
        }
        secCapPtr = Marshal.AllocHGlobal(Marshal.SizeOf(typeof(SECURITY_CAPABILITIES)));
        Marshal.StructureToPtr(secCap, secCapPtr, false);

        job = CreateJobObjectW(IntPtr.Zero, null);
        if (!Valid(job)) { res.ErrorCode = "CREATE_JOB_FAILED_" + Marshal.GetLastWin32Error(); return res; }
        var lim = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
        lim.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        if (!SetInformationJobObject(job, JobObjectExtendedLimitInformation, ref lim, Marshal.SizeOf(lim))) {
          res.ErrorCode = "SET_JOB_LIMIT_FAILED_" + Marshal.GetLastWin32Error();
          return res;
        }

        var sa = new SECURITY_ATTRIBUTES { nLength = Marshal.SizeOf(typeof(SECURITY_ATTRIBUTES)), bInheritHandle = true };
        if (!CreatePipe(out rOut, out wOut, ref sa, 0) || !CreatePipe(out rErr, out wErr, ref sa, 0)) {
          res.ErrorCode = "CREATE_PIPE_FAILED_" + Marshal.GetLastWin32Error();
          return res;
        }
        SetHandleInformation(rOut, HANDLE_FLAG_INHERIT, 0);
        SetHandleInformation(rErr, HANDLE_FLAG_INHERIT, 0);
        nul = CreateFileW("NUL", GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE, ref sa, OPEN_EXISTING, 0, IntPtr.Zero);
        if (!Valid(nul)) { res.ErrorCode = "OPEN_NUL_FAILED_" + Marshal.GetLastWin32Error(); return res; }

        IntPtr attrSize = IntPtr.Zero;
        InitializeProcThreadAttributeList(IntPtr.Zero, 3, 0, ref attrSize);
        attrList = Marshal.AllocHGlobal(attrSize);
        if (!InitializeProcThreadAttributeList(attrList, 3, 0, ref attrSize)) {
          res.ErrorCode = "INIT_ATTR_FAILED_" + Marshal.GetLastWin32Error();
          return res;
        }
        attrReady = true;

        if (!UpdateProcThreadAttribute(attrList, 0, PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES, secCapPtr, (IntPtr)Marshal.SizeOf(typeof(SECURITY_CAPABILITIES)), IntPtr.Zero, IntPtr.Zero)) {
          res.ErrorCode = "ATTR_SECCAP_FAILED_" + Marshal.GetLastWin32Error();
          return res;
        }

        handlesPtr = Marshal.AllocHGlobal(IntPtr.Size * 3);
        Marshal.WriteIntPtr(handlesPtr, 0, nul);
        Marshal.WriteIntPtr(handlesPtr, IntPtr.Size, wOut);
        Marshal.WriteIntPtr(handlesPtr, IntPtr.Size * 2, wErr);
        if (!UpdateProcThreadAttribute(attrList, 0, PROC_THREAD_ATTRIBUTE_HANDLE_LIST, handlesPtr, (IntPtr)(IntPtr.Size * 3), IntPtr.Zero, IntPtr.Zero)) {
          res.ErrorCode = "ATTR_HANDLES_FAILED_" + Marshal.GetLastWin32Error();
          return res;
        }

        jobPtr = Marshal.AllocHGlobal(IntPtr.Size);
        Marshal.WriteIntPtr(jobPtr, job);
        if (!UpdateProcThreadAttribute(attrList, 0, PROC_THREAD_ATTRIBUTE_JOB_LIST, jobPtr, (IntPtr)IntPtr.Size, IntPtr.Zero, IntPtr.Zero)) {
          res.ErrorCode = "ATTR_JOB_FAILED_" + Marshal.GetLastWin32Error();
          return res;
        }

        var si = new STARTUPINFOEX();
        si.StartupInfo.cb = Marshal.SizeOf(typeof(STARTUPINFOEX));
        si.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
        si.StartupInfo.hStdInput = nul;
        si.StartupInfo.hStdOutput = wOut;
        si.StartupInfo.hStdError = wErr;
        si.lpAttributeList = attrList;

        var sb = new StringBuilder(cmdLine);
        string effectiveCwd = string.IsNullOrWhiteSpace(cwd) ? null : cwd;
        uint flags = EXTENDED_STARTUPINFO_PRESENT | CREATE_NO_WINDOW | CREATE_UNICODE_ENVIRONMENT;
        if (!CreateProcessW(appPath, sb, IntPtr.Zero, IntPtr.Zero, true, flags, IntPtr.Zero, effectiveCwd, ref si, out pi)) {
          res.ErrorCode = "CREATE_PROCESS_FAILED_" + Marshal.GetLastWin32Error();
          return res;
        }
        CloseHandle(wOut); wOut = IntPtr.Zero;
        CloseHandle(wErr); wErr = IntPtr.Zero;

        outStream = new FileStream(new SafeFileHandle(rOut, false), FileAccess.Read);
        errStream = new FileStream(new SafeFileHandle(rErr, false), FileAccess.Read);
        var outBuf = new MemoryStream();
        var errBuf = new MemoryStream();
        var gate = new object();
        bool overflow = false;
        long totalCap = Math.Max(1024, maxBytes);
        Task tOut = DrainPipeAsync(outStream, outBuf, errBuf, totalCap, gate, () => { overflow = true; });
        Task tErr = DrainPipeAsync(errStream, errBuf, outBuf, totalCap, gate, () => { overflow = true; });

        uint waitRes = WaitForSingleObject(pi.hProcess, (uint)Math.Max(100, timeoutMs));
        if (waitRes == WAIT_TIMEOUT) {
          res.TimedOut = true;
          TerminateJobObject(job, 124);
          WaitForSingleObject(pi.hProcess, 2000);
        }
        bool drained = Task.WaitAll(new Task[] { tOut, tErr }, 1500);
        if (!drained && string.IsNullOrEmpty(res.ErrorCode)) {
          res.ErrorCode = "PIPE_DRAIN_TIMEOUT";
        }

        uint ec = 0;
        if (GetExitCodeProcess(pi.hProcess, out ec)) res.ExitCode = (int)ec;
        res.OutputLimitExceeded = overflow;
        res.Ok = drained && !res.TimedOut && !overflow && res.ExitCode == 0;
        lock (gate) {
          res.Stdout = Encoding.UTF8.GetString(outBuf.ToArray());
          res.Stderr = Encoding.UTF8.GetString(errBuf.ToArray());
        }
        return res;
      } finally {
        if (Valid(job)) CloseHandle(job);
        try { if (outStream != null) outStream.Dispose(); } catch {}
        try { if (errStream != null) errStream.Dispose(); } catch {}
        if (Valid(pi.hThread)) CloseHandle(pi.hThread);
        if (Valid(pi.hProcess)) CloseHandle(pi.hProcess);
        if (Valid(wOut)) CloseHandle(wOut);
        if (Valid(wErr)) CloseHandle(wErr);
        if (Valid(rOut)) CloseHandle(rOut);
        if (Valid(rErr)) CloseHandle(rErr);
        if (Valid(nul)) CloseHandle(nul);
        if (attrReady) DeleteProcThreadAttributeList(attrList);
        if (attrList != IntPtr.Zero) Marshal.FreeHGlobal(attrList);
        if (handlesPtr != IntPtr.Zero) Marshal.FreeHGlobal(handlesPtr);
        if (jobPtr != IntPtr.Zero) Marshal.FreeHGlobal(jobPtr);
        if (secCapPtr != IntPtr.Zero) Marshal.FreeHGlobal(secCapPtr);
        if (capArrayPtr != IntPtr.Zero) Marshal.FreeHGlobal(capArrayPtr);
        foreach (var pCap in capSidPtrs) LocalFree(pCap);
        if (acSid != IntPtr.Zero) FreeSid(acSid);
      }
    }
  }
}
`;

async function runPwshAppContainerScript(scriptBody, envVars, timeoutMs) {
  const pwshExe = 'pwsh';
  const { stdout } = await execFileAsync(
    pwshExe,
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', scriptBody],
    {
      timeout: Math.max(10_000, timeoutMs + 15_000),
      maxBuffer: 8 * 1024 * 1024,
      windowsHide: true,
      env: { ...buildHygieneEnv(process.env), ...envVars },
    },
  );
  return String(stdout || '').trim();
}

function grantWorkspaceAcl(workspaceDir, sid, allowWrite) {
  const icacls = resolveSystem32Binary('icacls.exe');
  const perm = allowWrite ? '(OI)(CI)M' : '(OI)(CI)RX';
  execFileSync(icacls, [workspaceDir, '/grant', `*${sid}:${perm}`], {
    encoding: 'utf8',
    timeout: 10_000,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function revokeWorkspaceAcl(workspaceDir, sid) {
  if (!workspaceDir || !sid) return { ok: true, error: '' };
  try {
    const icacls = resolveSystem32Binary('icacls.exe');
    execFileSync(icacls, [workspaceDir, '/remove:g', `*${sid}`], {
      encoding: 'utf8',
      timeout: 10_000,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { ok: true, error: '' };
  } catch (err) {
    return { ok: false, error: String(err?.message || err || 'ACL_REVOKE_FAILED').slice(0, 160) };
  }
}

/**
 * Executes a process inside a Windows AppContainer (no admin required) with JobObject
 * termination and scoped NTFS workspace grants. Clean-room adaptation of sandboxrs-windows.
 */
export async function runInWindowsAppContainer({
  command,
  args = [],
  rawCommandLine = '',
  cwd = '',
  workspaceDir = '',
  profileName = '',
  ephemeralProfile = true,
  capabilities = null,
  permissionLevel = 'P0',
  policy = null,
  timeoutMs = 15_000,
  maxOutputBytes = 262_144,
} = {}) {
  if (process.platform !== 'win32') {
    return {
      ok: false,
      supported: false,
      reason: 'WINDOWS_ONLY',
      exitCode: -1,
      timedOut: false,
      appContainerSid: '',
      capabilities: resolveAppContainerCapabilities({ permissionLevel, requested: capabilities || {}, policy }).effective,
      stdout: '',
      stderr: '',
      errorCode: 'WINDOWS_ONLY',
    };
  }
  if (typeof command !== 'string' || !command.trim()) {
    throw new ArbiterError('ERR_INVALID_COMMAND', 400, 'AppContainer command must be a non-empty string.');
  }
  if (!Array.isArray(args) || args.some((a) => typeof a !== 'string')) {
    throw new ArbiterError('ERR_INVALID_ARGV', 400, 'AppContainer args must be an array of strings.');
  }

  const resolvedCaps = resolveAppContainerCapabilities({
    permissionLevel,
    requested: capabilities || { workspaceRead: true, workspaceWrite: permissionLevel !== 'P0' },
    policy,
  });
  const effectiveProfile = sanitizeProfileName(profileName, { ephemeralProfile });
  const absWorkspace = workspaceDir ? path.resolve(workspaceDir) : '';
  const absCwd = cwd ? path.resolve(cwd) : absWorkspace;
  const resolvedCommand = path.isAbsolute(command)
    ? command
    : resolveSystem32Binary(command);
  const cmdLine = rawCommandLine
    ? String(rawCommandLine)
    : [resolvedCommand, ...args].map(quoteWin32Arg).join(' ');
  const safeTimeout = Math.max(100, Math.min(300_000, Math.floor(Number(timeoutMs) || 15_000)));
  const safeCap = Math.max(1024, Math.min(8 * 1024 * 1024, Math.floor(Number(maxOutputBytes) || 262_144)));

  let appContainerSid = '';
  let aclGranted = false;
  let aclRevokeWarning = '';
  let parsed = null;
  try {
    appContainerSid = await runPwshAppContainerScript(
      [
        '$ErrorActionPreference = "Stop"',
        'if (-not ("DfV2Sandbox.AppContainerRunner" -as [type])) { Add-Type -TypeDefinition $env:DF_APPC_CS }',
        '[DfV2Sandbox.AppContainerRunner]::EnsureProfile($env:DF_APPC_PROFILE)',
      ].join('; '),
      {
        DF_APPC_CS: WIN32_APPCONTAINER_CS,
        DF_APPC_PROFILE: effectiveProfile,
      },
      safeTimeout,
    );

    if (absWorkspace && fs.existsSync(absWorkspace) && (resolvedCaps.effective.workspaceRead || resolvedCaps.effective.workspaceWrite)) {
      grantWorkspaceAcl(absWorkspace, appContainerSid, resolvedCaps.effective.workspaceWrite);
      aclGranted = true;
    }

    const rawOut = await runPwshAppContainerScript(
      [
        '$ErrorActionPreference = "Stop"',
        'if (-not ("DfV2Sandbox.AppContainerRunner" -as [type])) { Add-Type -TypeDefinition $env:DF_APPC_CS }',
        '$r = [DfV2Sandbox.AppContainerRunner]::Run($env:DF_APPC_PROFILE, $env:DF_APPC_APP, $env:DF_APPC_CMD, $env:DF_APPC_CWD, $env:DF_APPC_CAPS, [int]$env:DF_APPC_TIMEOUT, [long]$env:DF_APPC_MAX_BYTES)',
        '$r | ConvertTo-Json -Compress',
      ].join('; '),
      {
        DF_APPC_CS: WIN32_APPCONTAINER_CS,
        DF_APPC_PROFILE: effectiveProfile,
        DF_APPC_APP: resolvedCommand,
        DF_APPC_CMD: cmdLine,
        DF_APPC_CWD: absCwd || '',
        DF_APPC_CAPS: resolvedCaps.capabilitySids.join(','),
        DF_APPC_TIMEOUT: String(safeTimeout),
        DF_APPC_MAX_BYTES: String(safeCap),
      },
      safeTimeout,
    );

    parsed = JSON.parse(rawOut);
  } finally {
    if (aclGranted) {
      const rev = revokeWorkspaceAcl(absWorkspace, appContainerSid);
      if (!rev.ok) aclRevokeWarning = rev.error;
    }
    if (ephemeralProfile) {
      await runPwshAppContainerScript(
        [
          '$ErrorActionPreference = "Stop"',
          'if (-not ("DfV2Sandbox.AppContainerRunner" -as [type])) { Add-Type -TypeDefinition $env:DF_APPC_CS }',
          '[DfV2Sandbox.AppContainerRunner]::DeleteProfile($env:DF_APPC_PROFILE)',
        ].join('; '),
        {
          DF_APPC_CS: WIN32_APPCONTAINER_CS,
          DF_APPC_PROFILE: effectiveProfile,
        },
        10_000,
      ).catch(() => {});
    }
  }
  return {
    ok: Boolean(parsed.Ok),
    supported: true,
    exitCode: Number(parsed.ExitCode),
    timedOut: Boolean(parsed.TimedOut),
    outputLimitExceeded: Boolean(parsed.OutputLimitExceeded),
    appContainerSid: String(parsed.AppContainerSid || appContainerSid),
    capabilities: resolvedCaps.effective,
    deniedCapabilities: resolvedCaps.denied,
    stdout: String(parsed.Stdout || ''),
    stderr: String(parsed.Stderr || ''),
    errorCode: String(parsed.ErrorCode || ''),
    aclRevoked: !aclRevokeWarning,
    ...(aclRevokeWarning ? { aclRevokeWarning } : {}),
  };
}

/**
 * Self-probe verifying Windows AppContainer actually blocks writes outside workspace
 * and blocks writes inside workspace under read-only P0, while allowing writes under P1.
 */
export async function probeAppContainerSandbox({
  workspaceDir = '',
  outsideProbeDir = '',
  timeoutMs = 15_000,
} = {}) {
  if (process.platform !== 'win32') {
    return {
      ok: false,
      supported: false,
      reason: 'WINDOWS_ONLY',
      outsideWriteBlocked: false,
      workspaceWriteAllowed: false,
      readOnlyWriteBlocked: false,
      appContainerSid: '',
      details: {},
    };
  }

  let ownTmpRoot = '';
  try {
    if (!workspaceDir || !outsideProbeDir) {
      ownTmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'df-appc-probe-'));
    }
    const wsDir = workspaceDir ? path.resolve(workspaceDir) : path.join(ownTmpRoot, 'workspace');
    const outDir = outsideProbeDir ? path.resolve(outsideProbeDir) : path.join(ownTmpRoot, 'outside');
    fs.mkdirSync(wsDir, { recursive: true });
    fs.mkdirSync(outDir, { recursive: true });

    const cmdExe = resolveSystem32Binary('cmd.exe');
    const token = crypto.randomBytes(6).toString('hex');
    const outsideTarget = path.join(outDir, `outside-${token}.txt`);
    const wsWriteTarget = path.join(wsDir, `ws-write-${token}.txt`);
    const wsRoTarget = path.join(wsDir, `ws-ro-${token}.txt`);

    const outsideRes = await runInWindowsAppContainer({
      command: cmdExe,
      rawCommandLine: `"${cmdExe}" /d /s /c "echo probe > "${outsideTarget}""`,
      cwd: wsDir,
      workspaceDir: wsDir,
      permissionLevel: 'P1',
      capabilities: { workspaceRead: true, workspaceWrite: true },
      timeoutMs,
    });
    const outsideFileExists = fs.existsSync(outsideTarget);
    const outsideWriteBlocked = !outsideFileExists && outsideRes.exitCode !== 0 && !outsideRes.errorCode;

    const wsWriteRes = await runInWindowsAppContainer({
      command: cmdExe,
      rawCommandLine: `"${cmdExe}" /d /s /c "echo probe > "${wsWriteTarget}""`,
      cwd: wsDir,
      workspaceDir: wsDir,
      permissionLevel: 'P1',
      capabilities: { workspaceRead: true, workspaceWrite: true },
      timeoutMs,
    });
    const workspaceWriteAllowed = fs.existsSync(wsWriteTarget) && wsWriteRes.ok;

    const wsRoRes = await runInWindowsAppContainer({
      command: cmdExe,
      rawCommandLine: `"${cmdExe}" /d /s /c "echo probe > "${wsRoTarget}""`,
      cwd: wsDir,
      workspaceDir: wsDir,
      permissionLevel: 'P0',
      capabilities: { workspaceRead: true, workspaceWrite: false },
      timeoutMs,
    });
    const wsRoExists = fs.existsSync(wsRoTarget);
    const readOnlyWriteBlocked = !wsRoExists && wsRoRes.exitCode !== 0 && !wsRoRes.errorCode;

    try { fs.rmSync(outsideTarget, { force: true }); } catch {}
    try { fs.rmSync(wsWriteTarget, { force: true }); } catch {}
    try { fs.rmSync(wsRoTarget, { force: true }); } catch {}

    return {
      ok: Boolean(outsideWriteBlocked && workspaceWriteAllowed && readOnlyWriteBlocked),
      supported: true,
      outsideWriteBlocked,
      workspaceWriteAllowed,
      readOnlyWriteBlocked,
      appContainerSid: wsWriteRes.appContainerSid || outsideRes.appContainerSid || '',
      details: {
        outsideExitCode: outsideRes.exitCode,
        outsideErrorCode: outsideRes.errorCode,
        outsideStderr: outsideRes.stderr.slice(0, 200),
        workspaceWriteExitCode: wsWriteRes.exitCode,
        workspaceWriteErrorCode: wsWriteRes.errorCode,
        workspaceWriteStderr: wsWriteRes.stderr.slice(0, 200),
        readOnlyExitCode: wsRoRes.exitCode,
        readOnlyErrorCode: wsRoRes.errorCode,
        readOnlyStderr: wsRoRes.stderr.slice(0, 200),
      },
    };
  } finally {
    if (ownTmpRoot) {
      try { fs.rmSync(ownTmpRoot, { recursive: true, force: true }); } catch {}
    }
  }
}
