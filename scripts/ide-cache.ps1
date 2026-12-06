#Requires -Version 7.6
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

# Accept only the Windows ProjFS directory tag. Unknown tags and failed queries stay excluded.
$script:ProjectedDirectoryNativeType = $null
function Test-ProjectedDirectory([string]$Path) {
    if (-not $IsWindows) { return $false }
    if ($null -eq $script:ProjectedDirectoryNativeType) {
        $existing = 'V2.ProjectedDirectoryNative' -as [type]
        if ($null -ne $existing) {
            $script:ProjectedDirectoryNativeType = $existing
        } else {
            $asm = [Reflection.Emit.AssemblyBuilder]::DefineDynamicAssembly(
                [Reflection.AssemblyName]::new('V2ProjectedDirectoryNative'),
                [Reflection.Emit.AssemblyBuilderAccess]::Run
            )
            $mod = $asm.DefineDynamicModule('V2ProjectedDirectoryNative')
            $tb = $mod.DefineType(
                'V2.ProjectedDirectoryNative',
                [Reflection.TypeAttributes]::Public -bor [Reflection.TypeAttributes]::Abstract -bor [Reflection.TypeAttributes]::Sealed
            )
            $mCreate = $tb.DefinePInvokeMethod(
                'CreateFileW',
                'kernel32.dll',
                [Reflection.MethodAttributes]::Public -bor [Reflection.MethodAttributes]::Static -bor [Reflection.MethodAttributes]::PinvokeImpl,
                [Reflection.CallingConventions]::Standard,
                [Microsoft.Win32.SafeHandles.SafeFileHandle],
                [type[]]@([string], [uint32], [uint32], [IntPtr], [uint32], [uint32], [IntPtr]),
                [Runtime.InteropServices.CallingConvention]::Winapi,
                [Runtime.InteropServices.CharSet]::Unicode
            )
            $mCreate.SetImplementationFlags($mCreate.GetMethodImplementationFlags() -bor [Reflection.MethodImplAttributes]::PreserveSig)
            $mInfo = $tb.DefinePInvokeMethod(
                'GetFileInformationByHandleEx',
                'kernel32.dll',
                [Reflection.MethodAttributes]::Public -bor [Reflection.MethodAttributes]::Static -bor [Reflection.MethodAttributes]::PinvokeImpl,
                [Reflection.CallingConventions]::Standard,
                [bool],
                [type[]]@([Microsoft.Win32.SafeHandles.SafeFileHandle], [int], [byte[]], [uint32]),
                [Runtime.InteropServices.CallingConvention]::Winapi,
                [Runtime.InteropServices.CharSet]::Unicode
            )
            $mInfo.SetImplementationFlags($mInfo.GetMethodImplementationFlags() -bor [Reflection.MethodImplAttributes]::PreserveSig)
            $script:ProjectedDirectoryNativeType = $tb.CreateType()
        }
    }
    $handle = $script:ProjectedDirectoryNativeType::CreateFileW(
        $Path, [uint32]0, [uint32]7, [IntPtr]::Zero, [uint32]3, [uint32]0x02200000, [IntPtr]::Zero
    )
    try {
        if ($null -eq $handle -or $handle.IsInvalid) { return $false }
        $buf = [byte[]]::new(8)
        if (-not $script:ProjectedDirectoryNativeType::GetFileInformationByHandleEx($handle, 9, $buf, [uint32]8)) {
            return $false
        }
        $attrs = [BitConverter]::ToUInt32($buf, 0)
        $tag = [BitConverter]::ToUInt32($buf, 4)
        return ((($attrs -band 0x410u) -eq 0x410u) -and ($tag -eq 0x9000001cu))
    } finally {
        if ($null -ne $handle) { $handle.Dispose() }
    }
}

# Enumerate source files without descending into workspace caches.
function Get-ProjectFiles([string]$Root) {
    $gitCmd = Get-Command git -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($null -eq $gitCmd) { throw 'IDE_CACHE_GIT_UNAVAILABLE' }
    $psi = [Diagnostics.ProcessStartInfo]::new($gitCmd.Source)
    $psi.UseShellExecute = $false
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.StandardOutputEncoding = [Text.UTF8Encoding]::new($false)
    $psi.StandardErrorEncoding = [Text.UTF8Encoding]::new($false)
    foreach ($envKey in @($psi.Environment.Keys)) {
        if ($envKey.StartsWith('GIT_', [StringComparison]::OrdinalIgnoreCase)) { $null = $psi.Environment.Remove($envKey) }
    }
    $psi.Environment['GIT_CONFIG_NOSYSTEM'] = '1'
    $psi.Environment['GCM_INTERACTIVE'] = 'never'
    foreach ($arg in @('--no-pager', '--no-optional-locks', '-C', $Root, 'ls-files', '--', ':(icase,glob)**/.vs/**')) {
        $psi.ArgumentList.Add($arg)
    }
    $proc = [Diagnostics.Process]::Start($psi)
    try {
        $outTask = $proc.StandardOutput.ReadToEndAsync()
        $errTask = $proc.StandardError.ReadToEndAsync()
        $proc.WaitForExit()
        $trackedOut = $outTask.GetAwaiter().GetResult()
        $null = $errTask.GetAwaiter().GetResult()
        if ($proc.ExitCode -ne 0) { throw 'Cannot inspect tracked IDE cache paths' }
    } finally {
        $proc.Dispose()
    }
    $tracked = @($trackedOut -split "`r?`n" | Where-Object { -not [string]::IsNullOrWhiteSpace($_) })
    if ($tracked.Count -gt 0) { throw 'Tracked .vs cache files are not permitted' }
    $directories = [Collections.Generic.Stack[string]]::new()
    $directories.Push($Root)
    while ($directories.Count -gt 0) {
        $dir = $directories.Pop()
        foreach ($item in Get-ChildItem -LiteralPath $dir -Force -ErrorAction Stop) {
            if ($item.PSIsContainer) {
                if ($item.Name -iin @('.git', '.worktrees', '.work', '.manus', 'temp', '.vs', 'data', '.vscode', '.idea', '.index', 'node_modules')) { continue }
                if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0 -and
                    -not (Test-ProjectedDirectory $item.FullName)) { continue }
                $directories.Push($item.FullName)
            } else {
                if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { continue }
                $item
            }
        }
    }
}
