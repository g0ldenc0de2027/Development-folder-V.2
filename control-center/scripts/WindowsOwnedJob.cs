using System;
using System.ComponentModel;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using Microsoft.Win32.SafeHandles;

public static class WindowsOwnedJob
{
    private const uint KillOnJobClose = 0x2000;
    private const uint ExtendedStartupInfoPresent = 0x00080000;
    private const uint CreateNoWindow = 0x08000000;
    private const uint UseStdHandles = 0x100;
    private static readonly UIntPtr HandleList = (UIntPtr)0x00020002;
    private static readonly UIntPtr JobList = (UIntPtr)0x0002000D;

    public static int Run(string executable, string[] arguments, string cwd)
    {
        var cancelPipe = GetStdHandle(-10);
        if (CancellationRequested(cancelPipe)) return 130;

        using var job = CreateJobObjectW(IntPtr.Zero, null);
        if (job.IsInvalid) throw LastError("CreateJobObjectW");
        var limits = new ExtendedLimits();
        limits.Basic.LimitFlags = KillOnJobClose;
        if (!SetInformationJobObject(job, 9, ref limits, Marshal.SizeOf<ExtendedLimits>()))
            throw LastError("SetInformationJobObject");

        using var input = CreateFileW("NUL", 0x80000000, 3, IntPtr.Zero, 3, 0, IntPtr.Zero);
        if (input.IsInvalid) throw LastError("Open NUL");
        using var inputForChild = InheritableCopy(input.DangerousGetHandle());
        using var outputForChild = InheritableCopy(GetStdHandle(-11));
        using var errorForChild = InheritableCopy(GetStdHandle(-12));

        using var root = Start(job, executable, arguments, cwd, inputForChild, outputForChild, errorForChild);
        // Neither the child nor any descendant inherits the job handle or the cancellation pipe.
        inputForChild.Close();
        outputForChild.Close();
        errorForChild.Close();

        Stopwatch cancellation = null;
        while (ActiveProcesses(job) != 0)
        {
            if (cancellation == null && CancellationRequested(cancelPipe))
            {
                if (!TerminateJobObject(job, 130))
                {
                    int error = Marshal.GetLastWin32Error();
                    if (ActiveProcesses(job) != 0) throw new Win32Exception(error, "TerminateJobObject");
                }
                cancellation = Stopwatch.StartNew();
            }
            if (cancellation?.ElapsedMilliseconds >= 5000)
                throw new InvalidOperationException("JOB_GROUP_EXIT_UNVERIFIED");
            Thread.Sleep(40);
        }

        // Group accounting can reach zero before the root handle becomes signaled.
        if (WaitForSingleObject(root, 5000) != 0) throw new InvalidOperationException("PROCESS_EXIT_UNVERIFIED");
        if (!GetExitCodeProcess(root, out uint exitCode)) throw LastError("GetExitCodeProcess");
        return cancellation != null ? 130 : unchecked((int)exitCode);
    }

    private static bool CancellationRequested(IntPtr pipe)
    {
        if (PeekNamedPipe(pipe, IntPtr.Zero, 0, IntPtr.Zero, out uint available, IntPtr.Zero))
            return available != 0;
        int error = Marshal.GetLastWin32Error();
        if (error == 109 || error == 232 || error == 233) return true;
        throw new Win32Exception(error, "OPERATOR_PIPE_UNAVAILABLE");
    }

    private static uint ActiveProcesses(SafeFileHandle job)
    {
        if (!QueryInformationJobObject(job, 1, out Accounting info, Marshal.SizeOf<Accounting>(), IntPtr.Zero))
            throw LastError("QueryInformationJobObject");
        return info.ActiveProcesses;
    }

    private static SafeFileHandle InheritableCopy(IntPtr handle)
    {
        var current = GetCurrentProcess();
        if (!DuplicateHandle(current, handle, current, out SafeFileHandle result, 0, true, 2))
            throw LastError("DuplicateHandle");
        return result;
    }

    private static SafeProcessHandle Start(SafeFileHandle job, string executable, string[] arguments, string cwd,
        SafeFileHandle input, SafeFileHandle output, SafeFileHandle error)
    {
        UIntPtr size = UIntPtr.Zero;
        InitializeProcThreadAttributeList(IntPtr.Zero, 2, 0, ref size);
        if (size == UIntPtr.Zero) throw LastError("Size of process attribute list");

        IntPtr list = IntPtr.Zero, jobEntry = IntPtr.Zero, handles = IntPtr.Zero;
        bool initialized = false;
        try
        {
            list = Marshal.AllocHGlobal(checked((int)size.ToUInt64()));
            jobEntry = Marshal.AllocHGlobal(IntPtr.Size);
            handles = Marshal.AllocHGlobal(3 * IntPtr.Size);
            if (!InitializeProcThreadAttributeList(list, 2, 0, ref size))
                throw LastError("InitializeProcThreadAttributeList");
            initialized = true;

            Marshal.WriteIntPtr(jobEntry, job.DangerousGetHandle());
            if (!UpdateProcThreadAttribute(list, 0, JobList, jobEntry, (UIntPtr)IntPtr.Size, IntPtr.Zero, IntPtr.Zero))
                throw LastError("Set process Job Object");
            Marshal.WriteIntPtr(handles, 0, input.DangerousGetHandle());
            Marshal.WriteIntPtr(handles, IntPtr.Size, output.DangerousGetHandle());
            Marshal.WriteIntPtr(handles, 2 * IntPtr.Size, error.DangerousGetHandle());
            if (!UpdateProcThreadAttribute(list, 0, HandleList, handles, (UIntPtr)(3 * IntPtr.Size), IntPtr.Zero, IntPtr.Zero))
                throw LastError("Set inherited streams");

            var startup = new StartupInfoEx { Attributes = list };
            startup.Info.Size = Marshal.SizeOf<StartupInfoEx>();
            startup.Info.Flags = UseStdHandles;
            startup.Info.Input = input.DangerousGetHandle();
            startup.Info.Output = output.DangerousGetHandle();
            startup.Info.Error = error.DangerousGetHandle();

            var commandLine = new StringBuilder(QuoteArgument(executable));
            foreach (var argument in arguments) commandLine.Append(' ').Append(QuoteArgument(argument));
            if (!CreateProcessW(executable, commandLine, IntPtr.Zero, IntPtr.Zero, true,
                ExtendedStartupInfoPresent | CreateNoWindow, IntPtr.Zero, cwd, ref startup, out ProcessInformation child))
                throw LastError("Launch process in Windows Job Object");
            CloseHandle(child.Thread);
            return new SafeProcessHandle(child.Process, true);
        }
        finally
        {
            if (initialized) DeleteProcThreadAttributeList(list);
            Marshal.FreeHGlobal(handles);
            Marshal.FreeHGlobal(jobEntry);
            Marshal.FreeHGlobal(list);
            GC.KeepAlive(job);
            GC.KeepAlive(input);
            GC.KeepAlive(output);
            GC.KeepAlive(error);
        }
    }

    // Windows C runtime argv rules double backslashes before a quote or the end of a quoted argument.
    private static string QuoteArgument(string value)
    {
        var result = new StringBuilder("\"");
        int slashes = 0;
        foreach (char ch in value)
        {
            if (ch == '\\') { slashes++; continue; }
            if (ch == '"') result.Append('\\', slashes + 1);
            result.Append('\\', slashes).Append(ch);
            slashes = 0;
        }
        return result.Append('\\', 2 * slashes).Append('"').ToString();
    }

    private static Win32Exception LastError(string operation) => new Win32Exception(Marshal.GetLastWin32Error(), operation);

    [StructLayout(LayoutKind.Sequential)]
    private struct BasicLimits
    {
        public long PerProcessCpuTime, PerJobCpuTime;
        public uint LimitFlags;
        public UIntPtr MinimumWorkingSet, MaximumWorkingSet;
        public uint MaxActiveProcesses;
        public UIntPtr Affinity;
        public uint PriorityClass, SchedulingClass;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct ExtendedLimits
    {
        public BasicLimits Basic;
        public ulong ReadOps, WriteOps, OtherOps, ReadBytes, WriteBytes, OtherBytes;
        public UIntPtr ProcessMemoryLimit, JobMemoryLimit, PeakProcessMemory, PeakJobMemory;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct Accounting
    {
        public long TotalUserTime, TotalKernelTime, PeriodUserTime, PeriodKernelTime;
        public uint PageFaults, TotalProcesses, ActiveProcesses, TerminatedProcesses;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct StartupInfo
    {
        public int Size;
        public IntPtr Reserved, Desktop, Title;
        public int X, Y, XSize, YSize, XCountChars, YCountChars, FillAttribute;
        public uint Flags;
        public short ShowWindow, ReservedBytes;
        public IntPtr ReservedBuffer, Input, Output, Error;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct StartupInfoEx { public StartupInfo Info; public IntPtr Attributes; }

    [StructLayout(LayoutKind.Sequential)]
    private struct ProcessInformation
    {
        public IntPtr Process, Thread;
        public uint ProcessId, ThreadId;
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern SafeFileHandle CreateJobObjectW(IntPtr security, string name);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool SetInformationJobObject(SafeFileHandle job, int infoClass, ref ExtendedLimits limits, int size);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool QueryInformationJobObject(SafeFileHandle job, int infoClass, out Accounting accounting, int size, IntPtr returned);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool TerminateJobObject(SafeFileHandle job, uint exitCode);
    [DllImport("kernel32.dll")]
    private static extern IntPtr GetStdHandle(int kind);
    [DllImport("kernel32.dll")]
    private static extern IntPtr GetCurrentProcess();
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool DuplicateHandle(IntPtr source, IntPtr handle, IntPtr target, out SafeFileHandle copy, uint access, bool inherit, uint flags);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern SafeFileHandle CreateFileW(string filename, uint access, uint share, IntPtr security, uint creation, uint flags, IntPtr template);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool PeekNamedPipe(IntPtr pipe, IntPtr buffer, uint size, IntPtr read, out uint available, IntPtr remaining);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool InitializeProcThreadAttributeList(IntPtr list, int count, uint flags, ref UIntPtr size);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool UpdateProcThreadAttribute(IntPtr list, uint flags, UIntPtr attribute, IntPtr value, UIntPtr size, IntPtr previous, IntPtr returned);
    [DllImport("kernel32.dll")]
    private static extern void DeleteProcThreadAttributeList(IntPtr list);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool CreateProcessW(string executable, StringBuilder commandLine, IntPtr processSecurity, IntPtr threadSecurity,
        bool inherit, uint flags, IntPtr environment, string cwd, ref StartupInfoEx startup, out ProcessInformation child);
    [DllImport("kernel32.dll")]
    private static extern bool CloseHandle(IntPtr handle);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern uint WaitForSingleObject(SafeProcessHandle process, uint timeoutMs);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool GetExitCodeProcess(SafeProcessHandle process, out uint exitCode);
}
