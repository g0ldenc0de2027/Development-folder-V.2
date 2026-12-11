#Requires -Version 7.6
[CmdletBinding()]
param(
    [string]$RepositoryRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path,
    [string]$GitPath = (Get-Command git -ErrorAction Stop).Source,
    [string]$GitleaksPath,
    [string]$GitleaksArchivePath,
    [string]$TemporaryRoot = [System.IO.Path]::GetTempPath(),
    [string]$AttestationPath,
    [ValidateRange(1,3600)][int]$GitTimeoutSeconds = 600,
    [switch]$StagedOnly,
    [switch]$Quiet
)

if (-not ('Dfv2GitProcessWatchdog' -as [type])) {
    Add-Type -TypeDefinition @'
using System;
using System.Diagnostics;
using System.Threading;

public static class Dfv2GitProcessWatchdog
{
    public static CancellationTokenRegistration Register(Process process, CancellationToken cancellationToken)
    {
        return cancellationToken.Register(state =>
        {
            var trackedProcess = (Process)state;
            try { if (!trackedProcess.HasExited) { trackedProcess.Kill(true); } }
            catch { }
        }, process, false);
    }
}
'@
}

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Get-NormalizedDirectory([string]$Path) {
    return [IO.Path]::GetFullPath($Path).TrimEnd([char[]]@('\','/'))
}

function Assert-TemporaryBase([string]$Candidate, [string]$Repository, [string]$CommonGitDirectory) {
    $normalizedCandidate = Get-NormalizedDirectory $Candidate
    $normalizedRepository = Get-NormalizedDirectory $Repository
    $normalizedGitDirectory = Get-NormalizedDirectory $CommonGitDirectory
    $separator = [IO.Path]::DirectorySeparatorChar
    foreach ($blocked in @($normalizedRepository, $normalizedGitDirectory)) {
        if ($normalizedCandidate.Equals($blocked, [StringComparison]::OrdinalIgnoreCase) -or
            $normalizedCandidate.StartsWith($blocked + $separator, [StringComparison]::OrdinalIgnoreCase)) {
            throw 'GIT_OBJECT_SCAN_TEMP_INSIDE_REPOSITORY'
        }
    }
    if (-not [IO.Directory]::Exists($normalizedCandidate)) {
        throw 'GIT_OBJECT_SCAN_TEMP_MISSING'
    }
    $directory = [IO.DirectoryInfo]::new($normalizedCandidate)
    while ($null -ne $directory) {
        if ($directory.Exists) {
            $item = Get-Item -LiteralPath $directory.FullName -Force -ErrorAction Stop
            if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
                throw 'GIT_OBJECT_SCAN_TEMP_REPARSE_POINT'
            }
        }
        $directory = $directory.Parent
    }
}

function Wait-ProcessExit {
    param([Parameter(Mandatory)][Diagnostics.Process]$Process)
    [void]$process.WaitForExitAsync($script:GitCancellation.Token).GetAwaiter().GetResult()
}

function Invoke-GitProcess {
    param([Parameter(Mandatory)][string[]]$Arguments)
    $startInfo = [Diagnostics.ProcessStartInfo]::new()
    $startInfo.FileName = $script:GitExecutable
    $startInfo.UseShellExecute = $false
    $startInfo.RedirectStandardOutput = $true
    $startInfo.RedirectStandardError = $true
    $startInfo.StandardOutputEncoding = [Text.UTF8Encoding]::new($false)
    $startInfo.StandardErrorEncoding = [Text.UTF8Encoding]::new($false)
    $startInfo.CreateNoWindow = $true
    foreach ($argument in @('--no-replace-objects','-C',$script:RepositoryFull) + @($Arguments)) {
        $startInfo.ArgumentList.Add([string]$argument)
    }
    $process = [Diagnostics.Process]::new()
    $process.StartInfo = $startInfo
    $killRegistration = $null
    try {
        $null = $process.Start()
        $killRegistration = [Dfv2GitProcessWatchdog]::Register($process,$script:GitCancellation.Token)
        $stdoutTask = $process.StandardOutput.ReadToEndAsync($script:GitCancellation.Token)
        $stderrTask = $process.StandardError.ReadToEndAsync($script:GitCancellation.Token)
        Wait-ProcessExit $process
        $stdout = $stdoutTask.GetAwaiter().GetResult()
        $stderr = $stderrTask.GetAwaiter().GetResult()
        $lines = if ([string]::IsNullOrEmpty($stdout)) { @() } else { @($stdout.TrimEnd([char[]]@("`r","`n")) -split "\r?\n") }
        return [pscustomobject]@{ExitCode=$process.ExitCode;Output=@($lines);Error=$stderr}
    } finally {
        if ($null -ne $killRegistration) { $killRegistration.Dispose() }
        try { if (-not $process.HasExited) { $process.Kill($true); $process.WaitForExit() } } catch { }
        $process.Dispose()
    }
}

function Invoke-GitText {
    param([Parameter(Mandatory)][string[]]$Arguments)
    $result = Invoke-GitProcess -Arguments $Arguments
    if ($result.ExitCode -ne 0) {
        throw ('GIT_OBJECT_SCAN_GIT_FAILED: ' + ($Arguments -join ' '))
    }
    return $result.Output
}

function Get-StagedBlobInventory {
    param([string]$RepositoryRoot,[string]$IndexFile,[int]$OidLength)
    $arguments = @('diff','--cached','--raw','--no-abbrev','--no-renames','--no-ext-diff','--no-textconv',
        '--ignore-submodules=none','--ita-invisible-in-index','-z','--')
    $diff = Invoke-CleanGit -RepositoryRoot $RepositoryRoot -IndexFile $IndexFile -ErrorPrefix 'GIT_STAGED_SCAN' -Arguments $arguments
    if ($diff.ExitCode -ne 0) { throw 'GIT_STAGED_SCAN_DIFF_FAILED' }
    $raw = $diff.StdOut
    if ($raw.Length -eq 0) { return }
    $entries = $raw.Split([char]0)
    if ($entries.Count % 2 -ne 1 -or $entries[-1] -cne '') { throw 'GIT_STAGED_SCAN_DIFF_MALFORMED' }
    $pattern = '^:[0-7]{6} (?<mode>[0-7]{6}) [0-9a-f]{' + $OidLength + '} (?<oid>[0-9a-f]{' +
        $OidLength + '}) (?<status>[ADMTU])$'
    $seen = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
    for ($i = 0; $i -lt $entries.Count - 1; $i += 2) {
        if ($entries[$i] -cnotmatch $pattern -or $entries[$i + 1].Length -eq 0) { throw 'GIT_STAGED_SCAN_DIFF_MALFORMED' }
        if ($Matches.status -ceq 'U') { throw 'GIT_STAGED_SCAN_UNMERGED_INDEX' }
        if ($Matches.status -ceq 'D' -or $Matches.mode -ceq '160000') { continue }
        $oid = $Matches.oid
        if ($Matches.mode -cnotmatch '^(?:100644|100755|120000)$' -or $oid -cmatch '^0+$') {
            throw 'GIT_STAGED_SCAN_BLOB_INVALID'
        }
        if ($seen.Add($oid)) { [pscustomobject]@{Oid=$oid;Type='blob';Size=$null} }
    }
}

function Read-BatchBuffer {
    param([Parameter(Mandatory)][IO.Stream]$Stream)
    $task = $Stream.ReadAsync($script:BatchReadBuffer,0,$script:BatchReadBuffer.Length,$script:GitCancellation.Token)
    $script:BatchReadLength = $task.GetAwaiter().GetResult()
    $script:BatchReadPosition = 0
}

function Read-StreamByte {
    param([Parameter(Mandatory)][IO.Stream]$Stream)
    if ($script:BatchReadPosition -ge $script:BatchReadLength) {
        Read-BatchBuffer $Stream
        if ($script:BatchReadLength -eq 0) { return -1 }
    }
    $value = $script:BatchReadBuffer[$script:BatchReadPosition]
    $script:BatchReadPosition++
    return [int]$value
}

function Read-StreamBlock {
    param([Parameter(Mandatory)][IO.Stream]$Stream,[Parameter(Mandatory)][byte[]]$Buffer,[int]$Offset,[int]$Count)
    $copied = 0
    while ($copied -lt $Count -and $script:BatchReadPosition -lt $script:BatchReadLength) {
        $available = $script:BatchReadLength - $script:BatchReadPosition
        $take = [int][Math]::Min($available,$Count - $copied)
        [Array]::Copy($script:BatchReadBuffer,$script:BatchReadPosition,$Buffer,$Offset + $copied,$take)
        $script:BatchReadPosition += $take
        $copied += $take
    }
    if ($copied -eq $Count) { return $copied }
    $task = $Stream.ReadAsync($Buffer,$Offset + $copied,$Count - $copied,$script:GitCancellation.Token)
    return $copied + $task.GetAwaiter().GetResult()
}

function Write-StreamBytes {
    param([Parameter(Mandatory)][IO.Stream]$Stream,[Parameter(Mandatory)][byte[]]$Bytes)
    $task = $Stream.WriteAsync($Bytes,0,$Bytes.Length,$script:GitCancellation.Token)
    [void]$task.GetAwaiter().GetResult()
}

function Read-BinaryHeader([IO.Stream]$Stream) {
    $bytes = [Collections.Generic.List[byte]]::new()
    while ($true) {
        $value = Read-StreamByte $Stream
        if ($value -lt 0) { throw 'GIT_OBJECT_SCAN_BATCH_HEADER_TRUNCATED' }
        if ($value -eq 10) { break }
        $bytes.Add([byte]$value)
        if ($bytes.Count -gt 4096) { throw 'GIT_OBJECT_SCAN_BATCH_HEADER_TOO_LONG' }
    }
    return [Text.Encoding]::ASCII.GetString($bytes.ToArray())
}

function Get-GitleaksTool {
    $manifestPath = Join-Path (Split-Path $PSScriptRoot -Parent) 'config/security/tools.json'
    $manifest = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
    if ($manifest.schemaVersion -ne 1) { throw 'GIT_OBJECT_SCAN_TOOL_MANIFEST_UNSUPPORTED' }
    $tool = $manifest.tools.gitleaks
    if ($tool.version -notmatch '^\d+\.\d+\.\d+$' -or
        $tool.archive -ne 'zip' -or
        [IO.Path]::GetFileName([string]$tool.executable) -cne [string]$tool.executable -or
        $tool.sha256 -notmatch '^[0-9a-fA-F]{64}$') {
        throw 'GIT_OBJECT_SCAN_TOOL_MANIFEST_INVALID'
    }
    $uri = [uri]$tool.url
    if ($uri.Scheme -cne 'https' -or $uri.Host -cne 'github.com') { throw 'GIT_OBJECT_SCAN_TOOL_SOURCE_INVALID' }
    return $tool
}

function Expand-VerifiedGitleaksArchive {
    param([Parameter(Mandatory)][string]$Archive,[Parameter(Mandatory)]$Tool,[Parameter(Mandatory)][string]$Destination)
    $actualHash = (Get-FileHash -LiteralPath $Archive -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($actualHash -ne ([string]$Tool.sha256).ToLowerInvariant()) { throw 'GIT_OBJECT_SCAN_TOOL_HASH_MISMATCH' }
    [void][IO.Directory]::CreateDirectory($Destination)
    Expand-Archive -LiteralPath $Archive -DestinationPath $Destination -Force
    $executables = @(Get-ChildItem -LiteralPath $Destination -Filter ([string]$Tool.executable) -File -Recurse)
    if ($executables.Count -ne 1) { throw 'GIT_OBJECT_SCAN_TOOL_EXECUTABLE_INVALID' }
    return $executables[0].FullName
}

function Find-GitleaksArchive([string]$Executable) {
    $directory = [IO.DirectoryInfo]::new([IO.Path]::GetDirectoryName($Executable))
    for ($index = 0; $index -lt 4 -and $null -ne $directory; $index++) {
        $candidate = Join-Path $directory.FullName 'download.zip'
        if ([IO.File]::Exists($candidate)) { return $candidate }
        $directory = $directory.Parent
    }
    return $null
}

function Assert-VerifiedGitleaksExecutable {
    param([Parameter(Mandatory)][string]$Executable,[Parameter(Mandatory)]$Tool,[Parameter(Mandatory)][string]$ScanDirectory)
    $archive = Find-GitleaksArchive $Executable
    if ($null -eq $archive) {
        $archiveCandidate = $null
        if (-not [string]::IsNullOrWhiteSpace($GitleaksArchivePath)) {
            $archiveCandidate = $GitleaksArchivePath
        } else {
            $archiveCandidate = [Environment]::GetEnvironmentVariable('GITLEAKS_ARCHIVE_PATH','Process')
        }
        if (-not [string]::IsNullOrWhiteSpace($archiveCandidate)) {
            $resolvedArchive = [IO.Path]::GetFullPath($archiveCandidate)
            if ([IO.File]::Exists($resolvedArchive)) {
                $archiveItem = Get-Item -LiteralPath $resolvedArchive -Force -ErrorAction Stop
                if (-not $archiveItem.PSIsContainer -and -not ($archiveItem.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
                    $archive = $resolvedArchive
                }
            }
        }
    }
    if ($null -eq $archive) { throw 'GIT_OBJECT_SCAN_GITLEAKS_UNVERIFIED' }
    $verifyDirectory = Join-Path $ScanDirectory ('verified-gitleaks-' + [guid]::NewGuid().ToString('N'))
    $verifiedExecutable = Expand-VerifiedGitleaksArchive -Archive $archive -Tool $Tool -Destination $verifyDirectory
    $actualHash = (Get-FileHash -LiteralPath $Executable -Algorithm SHA256).Hash
    $expectedHash = (Get-FileHash -LiteralPath $verifiedExecutable -Algorithm SHA256).Hash
    if ($actualHash -cne $expectedHash) { throw 'GIT_OBJECT_SCAN_GITLEAKS_HASH_MISMATCH' }
    return $verifiedExecutable
}

function Get-GitleaksExecutable {
    param([Parameter(Mandatory)][string]$ScanDirectory,[Parameter(Mandatory)]$Tool)
    if ($StagedOnly) {
        $cacheRoot = [IO.Path]::Combine([Environment]::GetFolderPath([Environment+SpecialFolder]::LocalApplicationData), 'DevelopmentFolderV2', 'tools', 'gitleaks')
        $cachedArchive = Join-Path $cacheRoot (([string]$Tool.sha256).ToLowerInvariant() + '.zip')
        $archive = if ($GitleaksArchivePath) { $GitleaksArchivePath } else { $cachedArchive }
        if (-not [IO.File]::Exists($archive)) {
            throw 'GIT_STAGED_SCAN_PINNED_TOOL_MISSING: run the full quality gate to populate the local Gitleaks cache'
        }
        $privateArchive = Join-Path $ScanDirectory 'pinned-gitleaks.zip'
        [IO.File]::Copy($archive,$privateArchive)
        return Expand-VerifiedGitleaksArchive -Archive $privateArchive -Tool $Tool -Destination (Join-Path $ScanDirectory 'gitleaks')
    }
    $candidate = $null
    if (-not [string]::IsNullOrWhiteSpace($GitleaksPath)) { $candidate = $GitleaksPath }
    elseif (-not [string]::IsNullOrWhiteSpace([Environment]::GetEnvironmentVariable('GITLEAKS_PATH','Process'))) {
        $candidate = [Environment]::GetEnvironmentVariable('GITLEAKS_PATH','Process')
    }
    if (-not [string]::IsNullOrWhiteSpace($candidate)) {
        $resolved = [IO.Path]::GetFullPath($candidate)
        if (-not [IO.File]::Exists($resolved)) { throw 'GIT_OBJECT_SCAN_GITLEAKS_MISSING' }
        return Assert-VerifiedGitleaksExecutable -Executable $resolved -Tool $Tool -ScanDirectory $ScanDirectory
    }

    $toolDirectory = Join-Path $ScanDirectory 'gitleaks'
    [void][IO.Directory]::CreateDirectory($toolDirectory)
    $archive = Join-Path $toolDirectory 'download.zip'
    Invoke-WebRequest -Uri ([uri]$Tool.url) -OutFile $archive -ConnectionTimeoutSeconds 30 -OperationTimeoutSeconds 60 -ErrorAction Stop
    return Expand-VerifiedGitleaksArchive -Archive $archive -Tool $Tool -Destination $toolDirectory
}

$repositoryFull = Get-NormalizedDirectory $RepositoryRoot
$gitExecutable = [IO.Path]::GetFullPath($GitPath)
if (-not [IO.File]::Exists($gitExecutable)) { throw 'GIT_OBJECT_SCAN_GIT_MISSING' }
$stagedIndexPath = $null
if ($StagedOnly) {
    if ($AttestationPath -or $GitleaksPath) { throw 'GIT_STAGED_SCAN_UNSUPPORTED_PARAMETER' }
    Import-Module (Join-Path $PSScriptRoot 'lib/GitIdentity.psm1') -Force
    $context = Assert-GitWorktreeEnvironment -RepositoryRoot $repositoryFull -HookContext
    $stagedIndexPath = $context.EffectiveIndex
    if ($stagedIndexPath -ine $context.Index -and -not [IO.File]::Exists($stagedIndexPath)) {
        throw 'GIT_STAGED_SCAN_COMMIT_INDEX_MISSING'
    }
}

$savedGitEnvironment = @{}
$gitEnvironmentNames = @([Environment]::GetEnvironmentVariables('Process').Keys | Where-Object { ([string]$_).StartsWith('GIT_', [StringComparison]::OrdinalIgnoreCase) })
$sanitizedEnvironmentNames = @($gitEnvironmentNames) + @('GITLEAKS_CONFIG','GITLEAKS_CONFIG_TOML')
$scanDirectory = $null
$scanOwnershipMarker = $null
$scanOwnershipValue = [guid]::NewGuid().ToString('N')
$primaryError = $null
$cleanupErrors = [Collections.Generic.List[Exception]]::new()
$script:GitCancellation = [Threading.CancellationTokenSource]::new()
$script:GitCancellation.CancelAfter([TimeSpan]::FromSeconds($GitTimeoutSeconds))
$script:BatchReadBuffer = [byte[]]::new(81920)
$script:BatchReadPosition = 0
$script:BatchReadLength = 0

try {
    foreach ($name in @('GIT_OBJECT_DIRECTORY','GIT_ALTERNATE_OBJECT_DIRECTORIES')) {
        if (-not [string]::IsNullOrEmpty([Environment]::GetEnvironmentVariable($name,'Process'))) {
            throw ('GIT_OBJECT_SCAN_OBJECT_STORE_OVERRIDE:' + $name)
        }
    }
    foreach ($name in @($sanitizedEnvironmentNames | Sort-Object -Unique)) {
        $savedGitEnvironment[[string]$name] = [Environment]::GetEnvironmentVariable([string]$name,'Process')
        if ($null -ne [Environment]::GetEnvironmentVariable([string]$name,'Process')) {
            Remove-Item -LiteralPath ('Env:' + [string]$name) -ErrorAction Stop
        }
        if ($null -ne [Environment]::GetEnvironmentVariable([string]$name,'Process')) {
            throw ('GIT_OBJECT_SCAN_ENVIRONMENT_SANITIZATION_FAILED:' + [string]$name)
        }
    }
    $insideWorkTree = Invoke-GitProcess -Arguments @('rev-parse','--is-inside-work-tree')
    if ($insideWorkTree.ExitCode -ne 0 -or ($insideWorkTree.Output -join '').Trim() -ne 'true') {
        throw 'GIT_OBJECT_SCAN_WORKTREE_REQUIRED'
    }
    $topLevel = Invoke-GitProcess -Arguments @('rev-parse','--show-toplevel')
    if ($topLevel.ExitCode -ne 0 -or $topLevel.Output.Count -ne 1) { throw 'GIT_OBJECT_SCAN_ROOT_UNVERIFIABLE' }
    $resolvedTopLevel = Get-NormalizedDirectory ([string]$topLevel.Output[0])
    if (-not $resolvedTopLevel.Equals($repositoryFull, [StringComparison]::OrdinalIgnoreCase)) {
        throw 'GIT_OBJECT_SCAN_ROOT_MISMATCH'
    }

    $objectFormatOutput = Invoke-GitProcess -Arguments @('rev-parse','--show-object-format')
    if ($objectFormatOutput.ExitCode -ne 0 -or $objectFormatOutput.Output.Count -ne 1) { throw 'GIT_OBJECT_SCAN_OBJECT_FORMAT_UNVERIFIABLE' }
    $objectFormat = ([string]$objectFormatOutput.Output[0]).Trim()
    if ($objectFormat -eq 'sha1') {
        $oidLength = 40
        $hashAlgorithm = [Security.Cryptography.HashAlgorithmName]::SHA1
    } elseif ($objectFormat -eq 'sha256') {
        $oidLength = 64
        $hashAlgorithm = [Security.Cryptography.HashAlgorithmName]::SHA256
    } else { throw 'GIT_OBJECT_SCAN_OBJECT_FORMAT_UNSUPPORTED' }
    $oidPattern = '^[0-9a-f]{' + $oidLength + '}$'
    $stagedInventory = @()
    if ($StagedOnly) {
        $stagedInventory = @(Get-StagedBlobInventory -RepositoryRoot $repositoryFull -IndexFile $stagedIndexPath -OidLength $oidLength)
        if ($stagedInventory.Count -eq 0) { return }
    }

    $commonDirectoryOutput = Invoke-GitProcess -Arguments @('rev-parse','--git-common-dir')
    if ($commonDirectoryOutput.ExitCode -ne 0 -or $commonDirectoryOutput.Output.Count -ne 1) { throw 'GIT_OBJECT_SCAN_COMMON_DIR_UNVERIFIABLE' }
    $commonDirectory = [string]$commonDirectoryOutput.Output[0]
    if (-not [IO.Path]::IsPathRooted($commonDirectory)) { $commonDirectory = Join-Path $repositoryFull $commonDirectory }
    $commonDirectory = [IO.Path]::GetFullPath($commonDirectory)

    $temporaryBase = Get-NormalizedDirectory $TemporaryRoot
    Assert-TemporaryBase -Candidate $temporaryBase -Repository $repositoryFull -CommonGitDirectory $commonDirectory
    $scanDirectory = Join-Path $temporaryBase ('git-object-scan-' + [guid]::NewGuid().ToString('N'))
    if ([IO.Directory]::Exists($scanDirectory) -or [IO.File]::Exists($scanDirectory)) { throw 'GIT_OBJECT_SCAN_TEMP_COLLISION' }
    [void][IO.Directory]::CreateDirectory($scanDirectory)
    if ($IsWindows) {
        $acl = [Security.AccessControl.DirectorySecurity]::new()
        $acl.SetAccessRuleProtection($true, $false)
        $currentUser = [Security.Principal.WindowsIdentity]::GetCurrent().User
        $systemSid = [Security.Principal.SecurityIdentifier]::new('S-1-5-18')
        $inheritance = [Security.AccessControl.InheritanceFlags]::ContainerInherit -bor [Security.AccessControl.InheritanceFlags]::ObjectInherit
        $propagation = [Security.AccessControl.PropagationFlags]::None
        foreach ($sid in @($currentUser, $systemSid)) {
            $rule = [Security.AccessControl.FileSystemAccessRule]::new($sid, [Security.AccessControl.FileSystemRights]::FullControl, $inheritance, $propagation, [Security.AccessControl.AccessControlType]::Allow)
            $acl.AddAccessRule($rule)
        }
        [System.IO.FileSystemAclExtensions]::SetAccessControl([IO.DirectoryInfo]::new($scanDirectory), $acl)
    }
    $scanOwnershipMarker = Join-Path $scanDirectory '.dfv2-scan-owned'
    [IO.File]::WriteAllText($scanOwnershipMarker,$scanOwnershipValue,[Text.UTF8Encoding]::new($false))
    $scanStreamPath = Join-Path $scanDirectory 'scan-stream.txt'
    $ignorePath = Join-Path $scanDirectory 'gitleaks-ignore'
    [IO.File]::WriteAllText($ignorePath,[string]::Empty,[Text.UTF8Encoding]::new($false))

    $inventory = [Collections.Generic.List[object]]::new()
    $counts = [ordered]@{blob=0;tree=0;commit=0;tag=0}
    $unreachableCount = 0
    if ($StagedOnly) {
        $inventory.AddRange([object[]]$stagedInventory)
        $counts.blob = $inventory.Count
    } else {
        $inventoryLines = @(Invoke-GitText -Arguments @('cat-file','--batch-all-objects','--batch-check=%(objectname) %(objecttype) %(objectsize)','--unordered'))
        foreach ($line in $inventoryLines) {
            $text = [string]$line
            if ($text -notmatch ('^(?<oid>[0-9a-f]{' + $oidLength + '}) (?<type>blob|tree|commit|tag) (?<size>[0-9]+)$')) {
                throw 'GIT_OBJECT_SCAN_INVENTORY_MALFORMED'
            }
            $oid = $Matches.oid
            $type = $Matches.type
            $size = [long]$Matches.size
            if ($size -lt 0) { throw 'GIT_OBJECT_SCAN_INVENTORY_SIZE_INVALID' }
            $inventory.Add([pscustomobject]@{Oid=$oid;Type=$type;Size=$size})
            $counts[$type]++
        }

        $reachable = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
        $headOutput = Invoke-GitProcess -Arguments @('rev-parse','--verify','HEAD^{commit}')
        $headExit = $headOutput.ExitCode
        $reachabilityArguments = @('rev-list','--objects','--all','--reflog')
        if ($headExit -eq 0 -and $headOutput.Output.Count -eq 1) { $reachabilityArguments += 'HEAD' }
        elseif ($headExit -ne 0 -and $headExit -ne 1 -and $headExit -ne 128) {
            throw 'GIT_OBJECT_SCAN_HEAD_UNVERIFIABLE'
        }
        $reachableLines = @(Invoke-GitText -Arguments $reachabilityArguments)
        foreach ($line in $reachableLines) {
            $oid = (([string]$line) -split ' ',2)[0]
            if ($oid -match $oidPattern) { $null = $reachable.Add($oid) }
        }
        $indexLines = @(Invoke-GitText -Arguments @('ls-files','--stage','-z'))
        $indexText = ($indexLines -join "`n")
        foreach ($entry in ($indexText -split "`0")) {
            if ($entry -match ('^[0-7]+ (?<oid>[0-9a-f]{' + $oidLength + '}) [0-9]+')) {
                $null = $reachable.Add($Matches.oid)
            }
        }
        foreach ($object in $inventory) {
            if (-not $reachable.Contains($object.Oid)) { $unreachableCount++ }
        }
    }

    $startInfo = [Diagnostics.ProcessStartInfo]::new()
    $startInfo.FileName = $gitExecutable
    $startInfo.UseShellExecute = $false
    $startInfo.RedirectStandardInput = $true
    $startInfo.RedirectStandardOutput = $true
    $startInfo.RedirectStandardError = $true
    $startInfo.StandardErrorEncoding = [Text.UTF8Encoding]::new($false)
    $startInfo.CreateNoWindow = $true
    foreach ($argument in @('--no-replace-objects','-C',$repositoryFull,'cat-file','--batch')) {
        $startInfo.ArgumentList.Add($argument)
    }
    $process = [Diagnostics.Process]::new()
    $process.StartInfo = $startInfo
    $batchKillRegistration = $null
    $batchError = $null
    $scanStream = $null
    $scanStreamExpectedLength = 0L
    try {
        $null = $process.Start()
        $batchKillRegistration = [Dfv2GitProcessWatchdog]::Register($process,$script:GitCancellation.Token)
        $scanStream = [IO.File]::Open($scanStreamPath,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
        $inputStream = $process.StandardInput.BaseStream
        $outputStream = $process.StandardOutput.BaseStream
        $errorTask = $process.StandardError.ReadToEndAsync($script:GitCancellation.Token)
        $buffer = [byte[]]::new(81920)
        foreach ($object in $inventory) {
            $requestBytes = [Text.Encoding]::ASCII.GetBytes($object.Oid + "`n")
            Write-StreamBytes -Stream $inputStream -Bytes $requestBytes
            $header = Read-BinaryHeader $outputStream
            if ($header -notmatch ('^(?<oid>[0-9a-f]{' + $oidLength + '}) (?<type>blob|tree|commit|tag) (?<size>[0-9]+)$')) {
                throw 'GIT_OBJECT_SCAN_BATCH_HEADER_MALFORMED'
            }
            $size = [long]$Matches.size
            if ($Matches.oid -cne $object.Oid -or $Matches.type -cne $object.Type -or
                ($null -ne $object.Size -and $size -ne $object.Size)) {
                throw 'GIT_OBJECT_SCAN_BATCH_HEADER_MISMATCH'
            }
            $scanHeaderBytes = [Text.Encoding]::ASCII.GetBytes(("`n---DFV2-OBJECT:" + $object.Oid + ':' + $object.Type + ':' + $size + "---`n"))
            $scanStream.Write($scanHeaderBytes,0,$scanHeaderBytes.Length)
            $scanStreamExpectedLength += $scanHeaderBytes.Length
            $hasher = [Security.Cryptography.IncrementalHash]::CreateHash($hashAlgorithm)
            try {
                $headerBytes = [Text.Encoding]::ASCII.GetBytes(($object.Type + ' ' + $size + [char]0))
                $hasher.AppendData($headerBytes)
                $remaining = $size
                while ($remaining -gt 0) {
                    $requested = [int][Math]::Min([long]$buffer.Length,$remaining)
                    $read = Read-StreamBlock -Stream $outputStream -Buffer $buffer -Offset 0 -Count $requested
                    if ($read -le 0) { throw 'GIT_OBJECT_SCAN_BATCH_PAYLOAD_TRUNCATED' }
                    $hasher.AppendData($buffer,0,$read)
                    for ($index = 0; $index -lt $read; $index++) {
                        if ($buffer[$index] -eq 0) { $buffer[$index] = 10 }
                    }
                    $scanStream.Write($buffer,0,$read)
                    $scanStreamExpectedLength += $read
                    $remaining -= $read
                }
                $actualOid = [Convert]::ToHexString($hasher.GetHashAndReset()).ToLowerInvariant()
                if ($actualOid -cne $object.Oid) { throw 'GIT_OBJECT_SCAN_OBJECT_HASH_MISMATCH' }
                if ((Read-StreamByte $outputStream) -ne 10) { throw 'GIT_OBJECT_SCAN_BATCH_PAYLOAD_TERMINATOR_INVALID' }
                $scanStream.WriteByte(10)
                $scanStreamExpectedLength++
            } finally {
                $hasher.Dispose()
            }
        }
        $inputStream.Close()
        $scanStream.Flush($true)
        $scanStream.Dispose()
        $scanStream = $null
        Wait-ProcessExit $process
        $batchStdErr = $errorTask.GetAwaiter().GetResult()
        if ($process.ExitCode -ne 0) { throw 'GIT_OBJECT_SCAN_BATCH_FAILED' }
        if ((Get-Item -LiteralPath $scanStreamPath -Force).Length -ne $scanStreamExpectedLength) {
            throw 'GIT_OBJECT_SCAN_PROJECTION_LENGTH_MISMATCH'
        }
        $script:GitCancellation.Dispose()
        $script:GitCancellation = $null
    } catch {
        $batchError = $_
        throw
    } finally {
        if ($null -ne $batchKillRegistration) { $batchKillRegistration.Dispose() }
        try { if ($null -ne $process -and -not $process.HasExited) { $process.Kill($true); $process.WaitForExit() } } catch { }
        if ($null -ne $scanStream) { $scanStream.Dispose() }
        if ($null -ne $process) { $process.Dispose() }
    }

    $gitleaksTool = Get-GitleaksTool
    $gitleaksExecutable = Get-GitleaksExecutable -ScanDirectory $scanDirectory -Tool $gitleaksTool
    $reportPath = Join-Path $scanDirectory 'gitleaks-report.json'
    $maximumTargetMegabytes = [long][Math]::Ceiling($scanStreamExpectedLength / 1000000.0)
    if ($maximumTargetMegabytes -gt [int]::MaxValue) { throw 'GIT_OBJECT_SCAN_PROJECTION_TOO_LARGE' }
    if (($maximumTargetMegabytes * 1000000L) -lt $scanStreamExpectedLength) { throw 'GIT_OBJECT_SCAN_PROJECTION_LIMIT_INVALID' }
    Push-Location -LiteralPath $scanDirectory
    try {
        $gitleaksOutput = @(& $gitleaksExecutable dir --redact=100 --no-banner --ignore-gitleaks-allow --gitleaks-ignore-path $ignorePath --max-archive-depth 100 --max-target-megabytes $maximumTargetMegabytes --timeout 600 --report-format json --report-path $reportPath $scanStreamPath 2>&1)
        $gitleaksExit = $LASTEXITCODE
    } finally { Pop-Location }
    if ($gitleaksExit -notin @(0,1)) {
        if ($StagedOnly) { throw 'GIT_STAGED_SCAN_GITLEAKS_FAILED' }
        throw ('GIT_OBJECT_SCAN_GITLEAKS_FAILED: ' + (($gitleaksOutput | ForEach-Object { [string]$_ }) -join ' '))
    }
    if (-not [IO.File]::Exists($reportPath)) { throw 'GIT_OBJECT_SCAN_GITLEAKS_REPORT_MISSING' }
    $reportText = [IO.File]::ReadAllText($reportPath)
    if ([string]::IsNullOrWhiteSpace($reportText)) { throw 'GIT_OBJECT_SCAN_GITLEAKS_REPORT_EMPTY' }
    $report = $reportText | ConvertFrom-Json
    $findings = @()
    if ($reportText.Trim() -cne '[]') {
        if ($null -eq $report) { throw 'GIT_OBJECT_SCAN_GITLEAKS_REPORT_INVALID' }
        $findings = @($report)
        foreach ($finding in $findings) {
            if ($finding -isnot [pscustomobject] -or
                $finding.RuleID -isnot [string] -or [string]::IsNullOrWhiteSpace($finding.RuleID) -or
                $finding.File -isnot [string] -or [string]::IsNullOrWhiteSpace($finding.File)) {
                throw 'GIT_OBJECT_SCAN_GITLEAKS_REPORT_INVALID'
            }
        }
    }
    $findingCount = $findings.Count
    if (($gitleaksExit -eq 1 -and $findingCount -eq 0) -or ($gitleaksExit -eq 0 -and $findingCount -gt 0)) {
        throw 'GIT_OBJECT_SCAN_GITLEAKS_RESULT_INCONSISTENT'
    }
    if ($StagedOnly) {
        if ($findingCount -gt 0) { throw "GIT_STAGED_SECRETS_FOUND: $findingCount" }
        return
    }
    if ($findingCount -gt 0) { throw "GIT_OBJECT_SECRETS_FOUND: $findingCount" }

    $attestation = [ordered]@{
        schemaVersion = 1
        command = 'scan-git-objects'
        scannedAtUtc = [DateTimeOffset]::UtcNow.ToString('O')
        objectFormat = $objectFormat
        objects = [ordered]@{
            total = $inventory.Count
            blobs = [int]$counts.blob
            trees = [int]$counts.tree
            commits = [int]$counts.commit
            tags = [int]$counts.tag
            unreachable = $unreachableCount
        }
        scanned = $inventory.Count
        scanProjection = 'combined-nul-to-lf'
        secretFindings = 0
        result = 'pass'
    }
    $attestationJson = ($attestation | ConvertTo-Json -Depth 5) -replace "`r`n","`n"
    if (-not [string]::IsNullOrWhiteSpace($AttestationPath)) {
        $attestationFullPath = [IO.Path]::GetFullPath($AttestationPath)
        $attestationParent = [IO.Path]::GetDirectoryName($attestationFullPath)
        if (-not [IO.Directory]::Exists($attestationParent)) { throw 'GIT_OBJECT_SCAN_ATTESTATION_PARENT_MISSING' }
        [IO.File]::WriteAllText($attestationFullPath,$attestationJson + "`n",[Text.UTF8Encoding]::new($false))
    }
    if (-not $Quiet) { Write-Output $attestationJson }
} catch {
    if ($null -ne $script:GitCancellation -and $script:GitCancellation.IsCancellationRequested) {
        $primaryError = [InvalidOperationException]::new('GIT_OBJECT_SCAN_GIT_TIMEOUT')
        throw $primaryError
    }
    $primaryError = $_
    throw
} finally {
    if ($null -ne $script:GitCancellation) { $script:GitCancellation.Dispose() }
    if ($null -ne $scanDirectory -and [IO.Directory]::Exists($scanDirectory)) {
        $owned = $false
        try {
            $directoryItem = Get-Item -LiteralPath $scanDirectory -Force -ErrorAction Stop
            if (($directoryItem.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'GIT_OBJECT_SCAN_TEMP_OWNERSHIP_REPARSE_POINT' }
            if (-not [IO.File]::Exists($scanOwnershipMarker)) { throw 'GIT_OBJECT_SCAN_TEMP_OWNERSHIP_MARKER_MISSING' }
            if ([IO.File]::Exists($scanOwnershipMarker)) {
                $markerItem = Get-Item -LiteralPath $scanOwnershipMarker -Force -ErrorAction Stop
                if ($markerItem.PSIsContainer -or ($markerItem.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0 -or
                    [IO.File]::ReadAllText($scanOwnershipMarker) -cne $scanOwnershipValue) {
                    throw 'GIT_OBJECT_SCAN_TEMP_OWNERSHIP_MISMATCH'
                }
                $owned = $true
            }
        } catch { $cleanupErrors.Add($_.Exception) }
        if ($owned) {
            try {
                Remove-Item -LiteralPath $scanDirectory -Recurse -Force -ErrorAction Stop
                if ([IO.Directory]::Exists($scanDirectory) -or [IO.File]::Exists($scanDirectory)) { throw 'GIT_OBJECT_SCAN_TEMP_CLEANUP_INCOMPLETE' }
            } catch { $cleanupErrors.Add($_.Exception) }
        }
    }
    foreach ($name in $savedGitEnvironment.Keys) {
        try {
            $value = $savedGitEnvironment[$name]
            if ($null -eq $value) {
                if ($null -ne [Environment]::GetEnvironmentVariable([string]$name,'Process')) {
                    Remove-Item -LiteralPath ('Env:' + $name) -ErrorAction Stop
                }
            } else { [Environment]::SetEnvironmentVariable([string]$name,[string]$value,'Process') }
        } catch { $cleanupErrors.Add($_.Exception) }
    }
    if ($cleanupErrors.Count -gt 0) {
        if ($null -ne $primaryError) {
            $combinedErrors = [Collections.Generic.List[Exception]]::new()
            $primaryEx = if ($primaryError -is [System.Management.Automation.ErrorRecord]) {
                $primaryError.Exception
            } elseif ($primaryError -is [Exception]) {
                $primaryError
            } else {
                [InvalidOperationException]::new([string]$primaryError)
            }
            $combinedErrors.Add($primaryEx)
            foreach ($cleanupError in $cleanupErrors) { $combinedErrors.Add($cleanupError) }
            throw [AggregateException]::new('GIT_OBJECT_SCAN_FAILED_WITH_CLEANUP_ERRORS',$combinedErrors)
        }
        throw [AggregateException]::new('GIT_OBJECT_SCAN_CLEANUP_FAILED',$cleanupErrors)
    }
}
