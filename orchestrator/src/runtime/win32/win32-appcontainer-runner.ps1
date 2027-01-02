#Requires -Version 7.4
# Reviewed Win32 AppContainer runner (extracted from orchestrator/src/runtime/appcontainer-sandbox.mjs for G04/IMM-10 auditability).
# Enforces explicit UTF-16LE allowlisted lpEnvironment block (never IntPtr.Zero) and supports stdin pipe via base64.
param(
    [Parameter(Mandatory)]
    [ValidateSet('ensure', 'run', 'delete')]
    [string]$Action
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$profileName = [string][Environment]::GetEnvironmentVariable('DF_APPC_PROFILE')
$appPath = [string][Environment]::GetEnvironmentVariable('DF_APPC_APP')
$cmdLine = [string][Environment]::GetEnvironmentVariable('DF_APPC_CMD')
$cwd = [string][Environment]::GetEnvironmentVariable('DF_APPC_CWD')
$capSidsCsv = [string][Environment]::GetEnvironmentVariable('DF_APPC_CAPS')
$rawTimeout = [Environment]::GetEnvironmentVariable('DF_APPC_TIMEOUT')
$timeoutMs = if ($rawTimeout) { [int]$rawTimeout } else { 15000 }
$rawMax = [Environment]::GetEnvironmentVariable('DF_APPC_MAX_BYTES')
$maxBytes = if ($rawMax) { [long]$rawMax } else { 262144L }
$envJson = [string][Environment]::GetEnvironmentVariable('DF_APPC_ENV_JSON')
$stdinBase64 = [string][Environment]::GetEnvironmentVariable('DF_APPC_STDIN_B64')
$ephemeralFlag = ([string][Environment]::GetEnvironmentVariable('DF_APPC_EPHEMERAL')) -ne '0'
$allowSpawnFlag = ([string][Environment]::GetEnvironmentVariable('DF_APPC_ALLOW_SPAWN')) -ne '0'

Get-ChildItem Env:DF_APPC_* -ErrorAction SilentlyContinue | Remove-Item -ErrorAction SilentlyContinue

[string[]]$envEntries = @()
if ($Action -eq 'run' -and -not [string]::IsNullOrWhiteSpace($envJson)) {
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
}

if (-not ('DfV2Sandbox.AppContainerRunner' -as [type])) {
    Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading.Tasks;
using Microsoft.Win32.SafeHandles;

namespace DfV2Sandbox {
  public sealed class AppContainerResult {
    public bool Ok;
    public int ExitCode = -1;
    public bool TimedOut;
    public bool OutputLimitExceeded;
    public bool JobObjectUsed;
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
    static readonly IntPtr PROC_THREAD_ATTRIBUTE_CHILD_PROCESS_POLICY = (IntPtr)0x0002000E;
    const int PROCESS_CREATION_CHILD_PROCESS_RESTRICTED = 0x01;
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
      foreach (var item in list) {
        sb.Append(item).Append('\0');
      }
      if (sb.Length == 0) sb.Append('\0');
      sb.Append('\0');
      byte[] bytes = Encoding.Unicode.GetBytes(sb.ToString());
      IntPtr ptr = Marshal.AllocHGlobal(bytes.Length);
      Marshal.Copy(bytes, 0, ptr, bytes.Length);
      return ptr;
    }

    public static string EnsureProfile(string profileName, bool ephemeral) {
      IntPtr sidPtr = IntPtr.Zero;
      try {
        int hr = CreateAppContainerProfile(profileName, "DF V2 Sandbox", "Ephemeral DF AppContainer", IntPtr.Zero, 0, out sidPtr);
        if (hr == ERROR_ALREADY_EXISTS) {
          if (ephemeral) {
            throw new InvalidOperationException("PROFILE_COLLISION_EPHEMERAL");
          }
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
            if (combined + n > maxTotalBytes) {
              onOverflow();
            }
          }
        }
      });
    }

    public static AppContainerResult Run(
      string profileName, string appPath, string cmdLine, string cwd,
      string capSidsCsv, int timeoutMs, long maxBytes, string[] envEntries, string stdinBase64, bool allowProcessSpawn) {
      var res = new AppContainerResult();
      IntPtr acSid = IntPtr.Zero;
      IntPtr capArrayPtr = IntPtr.Zero;
      var capSidPtrs = new List<IntPtr>();
      IntPtr secCapPtr = IntPtr.Zero;
      IntPtr attrList = IntPtr.Zero;
      bool attrReady = false;
      IntPtr handlesPtr = IntPtr.Zero;
      IntPtr jobPtr = IntPtr.Zero;
      IntPtr childPolicyPtr = IntPtr.Zero;
      IntPtr job = IntPtr.Zero;
      IntPtr envBlockPtr = IntPtr.Zero;
      IntPtr rIn = IntPtr.Zero, wIn = IntPtr.Zero;
      IntPtr rOut = IntPtr.Zero, wOut = IntPtr.Zero, rErr = IntPtr.Zero, wErr = IntPtr.Zero, nul = IntPtr.Zero;
      PROCESS_INFORMATION pi = new PROCESS_INFORMATION();
      FileStream outStream = null, errStream = null;
      Task tIn = null;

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

        byte[] stdinBytes = string.IsNullOrEmpty(stdinBase64) ? null : Convert.FromBase64String(stdinBase64);
        IntPtr stdInHandle;
        if (stdinBytes != null && stdinBytes.Length > 0) {
          if (!CreatePipe(out rIn, out wIn, ref sa, 0)) {
            res.ErrorCode = "CREATE_STDIN_PIPE_FAILED_" + Marshal.GetLastWin32Error();
            return res;
          }
          SetHandleInformation(wIn, HANDLE_FLAG_INHERIT, 0);
          stdInHandle = rIn;
        } else {
          nul = CreateFileW("NUL", GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE, ref sa, OPEN_EXISTING, 0, IntPtr.Zero);
          if (!Valid(nul)) { res.ErrorCode = "OPEN_NUL_FAILED_" + Marshal.GetLastWin32Error(); return res; }
          stdInHandle = nul;
        }

        int attrCount = allowProcessSpawn ? 3 : 4;
        IntPtr attrSize = IntPtr.Zero;
        InitializeProcThreadAttributeList(IntPtr.Zero, attrCount, 0, ref attrSize);
        attrList = Marshal.AllocHGlobal(attrSize);
        if (!InitializeProcThreadAttributeList(attrList, attrCount, 0, ref attrSize)) {
          res.ErrorCode = "INIT_ATTR_FAILED_" + Marshal.GetLastWin32Error();
          return res;
        }
        attrReady = true;

        if (!UpdateProcThreadAttribute(attrList, 0, PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES, secCapPtr, (IntPtr)Marshal.SizeOf(typeof(SECURITY_CAPABILITIES)), IntPtr.Zero, IntPtr.Zero)) {
          res.ErrorCode = "ATTR_SECCAP_FAILED_" + Marshal.GetLastWin32Error();
          return res;
        }

        handlesPtr = Marshal.AllocHGlobal(IntPtr.Size * 3);
        Marshal.WriteIntPtr(handlesPtr, 0, stdInHandle);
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

        if (!allowProcessSpawn) {
          childPolicyPtr = Marshal.AllocHGlobal(sizeof(int));
          Marshal.WriteInt32(childPolicyPtr, PROCESS_CREATION_CHILD_PROCESS_RESTRICTED);
          if (!UpdateProcThreadAttribute(attrList, 0, PROC_THREAD_ATTRIBUTE_CHILD_PROCESS_POLICY, childPolicyPtr, (IntPtr)sizeof(int), IntPtr.Zero, IntPtr.Zero)) {
            res.ErrorCode = "ATTR_CHILD_POLICY_FAILED_" + Marshal.GetLastWin32Error();
            return res;
          }
        }

        envBlockPtr = BuildEnvBlock(envEntries);

        var si = new STARTUPINFOEX();
        si.StartupInfo.cb = Marshal.SizeOf(typeof(STARTUPINFOEX));
        si.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
        si.StartupInfo.hStdInput = stdInHandle;
        si.StartupInfo.hStdOutput = wOut;
        si.StartupInfo.hStdError = wErr;
        si.lpAttributeList = attrList;

        var sb = new StringBuilder(cmdLine);
        string effectiveCwd = string.IsNullOrWhiteSpace(cwd) ? null : cwd;
        uint flags = EXTENDED_STARTUPINFO_PRESENT | CREATE_NO_WINDOW | CREATE_UNICODE_ENVIRONMENT;
        if (!CreateProcessW(appPath, sb, IntPtr.Zero, IntPtr.Zero, true, flags, envBlockPtr, effectiveCwd, ref si, out pi)) {
          res.ErrorCode = "CREATE_PROCESS_FAILED_" + Marshal.GetLastWin32Error();
          return res;
        }
        res.JobObjectUsed = true;
        CloseHandle(wOut); wOut = IntPtr.Zero;
        CloseHandle(wErr); wErr = IntPtr.Zero;
        bool stdinWriteFailed = false;
        if (Valid(rIn)) { CloseHandle(rIn); rIn = IntPtr.Zero; }
        if (Valid(wIn) && stdinBytes != null) {
          var inHandle = new SafeFileHandle(wIn, true);
          wIn = IntPtr.Zero;
          tIn = Task.Run(() => {
            try {
              using (var inStream = new FileStream(inHandle, FileAccess.Write, 4096, false)) {
                inStream.Write(stdinBytes, 0, stdinBytes.Length);
                inStream.Flush();
              }
            } catch {
              stdinWriteFailed = true;
            }
          });
        }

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
        bool stdinFinished = tIn == null || tIn.Wait(1500);
        if (!drained && string.IsNullOrEmpty(res.ErrorCode)) {
          res.ErrorCode = "PIPE_DRAIN_TIMEOUT";
        } else if ((!stdinFinished || stdinWriteFailed) && !res.TimedOut && string.IsNullOrEmpty(res.ErrorCode)) {
          res.ErrorCode = stdinFinished ? "STDIN_WRITE_FAILED" : "STDIN_WRITE_TIMEOUT";
        }

        uint ec = 0;
        if (GetExitCodeProcess(pi.hProcess, out ec)) res.ExitCode = (int)ec;
        res.OutputLimitExceeded = overflow;
        res.Ok = drained && stdinFinished && !stdinWriteFailed && !res.TimedOut && !overflow && res.ExitCode == 0;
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
        if (Valid(wIn)) CloseHandle(wIn);
        if (Valid(rIn)) CloseHandle(rIn);
        if (Valid(wOut)) CloseHandle(wOut);
        if (Valid(wErr)) CloseHandle(wErr);
        if (Valid(rOut)) CloseHandle(rOut);
        if (Valid(rErr)) CloseHandle(rErr);
        if (Valid(nul)) CloseHandle(nul);
        if (envBlockPtr != IntPtr.Zero) Marshal.FreeHGlobal(envBlockPtr);
        if (attrReady) DeleteProcThreadAttributeList(attrList);
        if (attrList != IntPtr.Zero) Marshal.FreeHGlobal(attrList);
        if (handlesPtr != IntPtr.Zero) Marshal.FreeHGlobal(handlesPtr);
        if (jobPtr != IntPtr.Zero) Marshal.FreeHGlobal(jobPtr);
        if (childPolicyPtr != IntPtr.Zero) Marshal.FreeHGlobal(childPolicyPtr);
        if (secCapPtr != IntPtr.Zero) Marshal.FreeHGlobal(secCapPtr);
        if (capArrayPtr != IntPtr.Zero) Marshal.FreeHGlobal(capArrayPtr);
        foreach (var pCap in capSidPtrs) LocalFree(pCap);
        if (acSid != IntPtr.Zero) FreeSid(acSid);
      }
    }
  }
}
'@
}

switch ($Action) {
    'ensure' {
        [DfV2Sandbox.AppContainerRunner]::EnsureProfile($profileName, $ephemeralFlag)
    }
    'run' {
        $r = [DfV2Sandbox.AppContainerRunner]::Run(
            $profileName, $appPath, $cmdLine, $cwd,
            $capSidsCsv, $timeoutMs, $maxBytes, $envEntries, $stdinBase64, $allowSpawnFlag
        )
        $r | ConvertTo-Json -Compress
    }
    'delete' {
        [DfV2Sandbox.AppContainerRunner]::DeleteProfile($profileName)
    }
}
