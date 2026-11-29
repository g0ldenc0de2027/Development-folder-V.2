[CmdletBinding()]
param(
    [string]$BaseRef,
    [string]$RemoteName,
    [string]$RemoteUrl,
    [string[]]$PushRange,
    [string]$TemporaryRoot = [System.IO.Path]::GetTempPath(),
    [switch]$PowerShellSyntaxOnly
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$repoRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$temporaryBaseRoot = [System.IO.Path]::GetFullPath($TemporaryRoot)
$runId = [guid]::NewGuid().ToString('N')
$temporaryRoot = Join-Path $temporaryBaseRoot ('gate-' + $runId)
$ownershipMarker = Join-Path $temporaryRoot '.gate-owner'
$temporaryRootCreated = $false
$gateExit = 0
$taskScopeGitDirByteBudget = 200

function Test-ProjectedFileSystemItem([string]$Path) {
    if (-not $IsWindows) { return $false }
    if (-not ('V2.QualityGateProjectedItem' -as [type])) {
        Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;

namespace V2 {
    public static class QualityGateProjectedItem {
        [StructLayout(LayoutKind.Sequential)]
        private struct TagInfo {
            public uint Attributes;
            public uint ReparseTag;
        }

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern SafeFileHandle CreateFile(
            string path, uint access, uint share, IntPtr security,
            uint creation, uint flags, IntPtr template);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool GetFileInformationByHandleEx(
            SafeFileHandle handle, int infoClass, out TagInfo info, uint size);

        public static bool IsProjected(string path) {
            const uint OpenExisting = 3;
            const uint OpenReparsePointWithBackupSemantics = 0x02200000;
            const int FileAttributeTagInfo = 9;
            const uint ReparsePointAttribute = 0x400;
            const uint ProjFsTag = 0x9000001c;
            using (var handle = CreateFile(path, 0, 7, IntPtr.Zero, OpenExisting,
                                          OpenReparsePointWithBackupSemantics, IntPtr.Zero)) {
                return !handle.IsInvalid &&
                    GetFileInformationByHandleEx(handle, FileAttributeTagInfo, out var info, 8) &&
                    (info.Attributes & ReparsePointAttribute) == ReparsePointAttribute &&
                    info.ReparseTag == ProjFsTag;
            }
        }
    }
}
"@
    }
    return [V2.QualityGateProjectedItem]::IsProjected($Path)
}

function Assert-DirectoryChainWithoutReparsePoints([string]$Path) {
    $directory = [IO.DirectoryInfo]::new($Path)
    while ($null -ne $directory) {
        try {
            $item = Get-Item -LiteralPath $directory.FullName -Force -ErrorAction Stop
            if (-not $item.PSIsContainer -or
                (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0 -and
                 -not (Test-ProjectedFileSystemItem $item.FullName))) {
                throw "QUALITY-GATE: temporary path must be a directory without reparse points: $($directory.FullName)"
            }
        }
        catch [System.Management.Automation.ItemNotFoundException] {
            # A missing leaf is allowed during preflight. Its ancestors still need checking.
        }
        $directory = $directory.Parent
    }
}

function Invoke-QualityGateGit {
    param([Parameter(Mandatory)][string[]]$Arguments)
    $start = [Diagnostics.ProcessStartInfo]::new()
    $start.FileName = (Get-Command git -ErrorAction Stop).Source
    $start.UseShellExecute = $false
    $start.WorkingDirectory = $repoRoot
    $start.RedirectStandardOutput = $true
    $start.RedirectStandardError = $true
    $start.StandardOutputEncoding = [Text.UTF8Encoding]::new($false)
    $start.StandardErrorEncoding = [Text.UTF8Encoding]::new($false)
    $null = $start.ArgumentList.Add('--no-pager')
    foreach ($argument in $Arguments) { $null = $start.ArgumentList.Add($argument) }
    foreach ($name in @($start.Environment.Keys | Where-Object { ([string]$_).StartsWith('GIT_',[StringComparison]::OrdinalIgnoreCase) })) {
        $null = $start.Environment.Remove([string]$name)
    }
    $start.Environment['GIT_CONFIG_NOSYSTEM'] = '1'
    $start.Environment['GIT_CONFIG_GLOBAL'] = Join-Path $repoRoot 'config/git-empty.config'
    if (-not [IO.File]::Exists($start.Environment['GIT_CONFIG_GLOBAL'])) { throw 'QUALITY-GATE: isolated Git config is missing' }
    $process = [Diagnostics.Process]::new()
    $cancellation = [Threading.CancellationTokenSource]::new()
    try {
        $process.StartInfo = $start
        if (-not $process.Start()) { throw 'QUALITY-GATE: Git process could not start' }
        $stdout = $process.StandardOutput.ReadToEndAsync($cancellation.Token)
        $stderr = $process.StandardError.ReadToEndAsync($cancellation.Token)
        $reads = [Threading.Tasks.Task[]]@($stdout,$stderr)
        $failure = if (-not $process.WaitForExit(30000)) {
            'QUALITY-GATE: Git process timed out'
        } elseif (-not [Threading.Tasks.Task]::WaitAll($reads,5000)) {
            'QUALITY-GATE: Git output timed out'
        }
        if ($failure) {
            try { $process.Kill($true) } catch { }
            if (-not $process.WaitForExit(1000)) { throw $failure }
            $cancellation.Cancel()
            try { $null = [Threading.Tasks.Task]::WaitAll($reads,1000) } catch { }
            throw $failure
        }
        return [pscustomobject]@{
            ExitCode = $process.ExitCode
            Output = @($stdout.GetAwaiter().GetResult() -split '\r?\n' | Where-Object { $_ })
            Error = $stderr.GetAwaiter().GetResult()
        }
    } finally {
        $cancellation.Cancel()
        $cancellation.Dispose()
        $process.Dispose()
    }
}

function Assert-TemporaryRootOutsideRepository {
    $separators = [char[]]@([IO.Path]::DirectorySeparatorChar, [IO.Path]::AltDirectorySeparatorChar)
    $repoFull = [IO.Path]::GetFullPath($repoRoot).TrimEnd($separators)
    $candidate = $temporaryBaseRoot.TrimEnd($separators)
    $repoPrefix = $repoFull + [IO.Path]::DirectorySeparatorChar
    if ([string]::Equals($candidate, $repoFull, [StringComparison]::OrdinalIgnoreCase) -or $candidate.StartsWith($repoPrefix, [StringComparison]::OrdinalIgnoreCase)) {
        throw 'QUALITY-GATE: temporary root must be outside the source repository and every Git repository'
    }

    Assert-DirectoryChainWithoutReparsePoints $temporaryBaseRoot
    $probe = $candidate
    while (-not [IO.Directory]::Exists($probe)) {
        $parent = Split-Path -Parent $probe
        if ([string]::IsNullOrWhiteSpace($parent) -or [string]::Equals($parent, $probe, [StringComparison]::OrdinalIgnoreCase)) { break }
        $probe = $parent
    }
    if (-not [IO.Directory]::Exists($probe)) { throw 'QUALITY-GATE: temporary root has no existing parent directory' }

    $gitEnvironmentNames = @(
        'GIT_DIR','GIT_WORK_TREE','GIT_INDEX_FILE','GIT_PREFIX','GIT_COMMON_DIR','GIT_OBJECT_DIRECTORY',
        'GIT_ALTERNATE_OBJECT_DIRECTORIES','GIT_NAMESPACE','GIT_CEILING_DIRECTORIES','GIT_DISCOVERY_ACROSS_FILESYSTEM'
        Get-ChildItem Env: | Where-Object { $_.Name -match '^GIT_' } | ForEach-Object Name
    ) | Sort-Object -Unique
    $savedEnvironment = @{}
    foreach ($name in $gitEnvironmentNames) {
        $savedEnvironment[$name] = [Environment]::GetEnvironmentVariable($name, 'Process')
        Remove-Item -LiteralPath "Env:$name" -ErrorAction SilentlyContinue
    }
    try {
        while ($probe) {
            $gitMarker = Join-Path $probe '.git'
            $bareRepositoryMarkers = (
                (Test-Path -LiteralPath (Join-Path $probe 'HEAD') -PathType Leaf) -and
                (Test-Path -LiteralPath (Join-Path $probe 'config') -PathType Leaf) -and
                (Test-Path -LiteralPath (Join-Path $probe 'objects') -PathType Container) -and
                (Test-Path -LiteralPath (Join-Path $probe 'refs') -PathType Container)
            )
            if ((Test-Path -LiteralPath $gitMarker) -or $bareRepositoryMarkers) {
                throw 'QUALITY-GATE: temporary root must be outside the source repository and every Git repository'
            }
            $gitRootResult = Invoke-QualityGateGit -Arguments @('-C', $probe, 'rev-parse', '--show-toplevel')
            $gitRoot = $gitRootResult.Output
            $gitRootExit = $gitRootResult.ExitCode
            $bareResult = Invoke-QualityGateGit -Arguments @('-C', $probe, 'rev-parse', '--is-bare-repository')
            $bareState = $bareResult.Output
            $bareStateExit = $bareResult.ExitCode
            if ($gitRootExit -eq 0 -or ($bareStateExit -eq 0 -and ($bareState -join '').Trim() -eq 'true')) {
                throw 'QUALITY-GATE: temporary root must be outside the source repository and every Git repository'
            }
            $parent = Split-Path -Parent $probe
            if ([string]::IsNullOrWhiteSpace($parent) -or [string]::Equals($parent, $probe, [StringComparison]::OrdinalIgnoreCase)) { break }
            $probe = $parent
        }
        $gitDirProbe = [IO.Path]::GetFullPath((Join-Path $temporaryRoot ('ts-' + ('0' * 32) + '\repo\.git\worktrees\wt')))
        $gitDirUtf8Bytes = [Text.Encoding]::UTF8.GetByteCount($gitDirProbe)
        if ($gitDirUtf8Bytes -gt $taskScopeGitDirByteBudget) {
            throw ("QUALITY-GATE: temporary root would exceed Git for Windows GIT_DIR limit ({0} UTF-8 bytes); choose a shorter TemporaryRoot." -f $taskScopeGitDirByteBudget)
        }
    } finally {
        foreach ($name in $gitEnvironmentNames) {
            $savedValue = [string]$savedEnvironment[$name]
            if ([string]::IsNullOrEmpty($savedValue)) {
                Remove-Item -LiteralPath "Env:$name" -ErrorAction SilentlyContinue
            } else {
                [Environment]::SetEnvironmentVariable($name, $savedValue, 'Process')
            }
        }
    }
}

function Invoke-NativeChecked {
    param(
        [Parameter(Mandatory)][string]$Executable,
        [Parameter(Mandatory)][string[]]$Arguments,
        [Parameter(Mandatory)][string]$Label
    )
    & $Executable @Arguments
    $code = $LASTEXITCODE
    if ($code -ne 0) {
        throw "$Label failed with exit code $code"
    }
}

function Invoke-NativeGitConsumer {
    param(
        [Parameter(Mandatory)][string]$Executable,
        [Parameter(Mandatory)][string[]]$Arguments,
        [Parameter(Mandatory)][string]$Label
    )
    $names = @('GIT_CONFIG_COUNT','GIT_CONFIG_KEY_0','GIT_CONFIG_VALUE_0','GIT_CONFIG_GLOBAL','GIT_CONFIG_SYSTEM','GIT_CONFIG_NOSYSTEM')
    $names += @(Get-ChildItem Env: | Where-Object { $_.Name -like 'GIT_*' } | ForEach-Object Name)
    $saved = @{}
    foreach ($name in ($names | Sort-Object -Unique)) {
        $saved[$name] = [Environment]::GetEnvironmentVariable($name, 'Process')
        Remove-Item -LiteralPath "Env:$name" -ErrorAction SilentlyContinue
    }
    try {
        $env:GIT_CONFIG_NOSYSTEM = '1'
        $env:GIT_CONFIG_GLOBAL = Join-Path $repoRoot 'config/git-empty.config'
        Invoke-NativeChecked -Executable $Executable -Arguments $Arguments -Label $Label
    } finally {
        foreach ($name in $saved.Keys) {
            $value = [string]$saved[$name]
            if ([string]::IsNullOrEmpty($value)) {
                Remove-Item -LiteralPath "Env:$name" -ErrorAction SilentlyContinue
            } else {
                [Environment]::SetEnvironmentVariable($name, $value, 'Process')
            }
        }
    }
}

function Get-IsolatedProjectFiles {
    $names = @(Get-ChildItem Env: | Where-Object { $_.Name -like 'GIT_*' } | ForEach-Object Name)
    $saved = @{}
    foreach ($name in $names) {
        $saved[$name] = [Environment]::GetEnvironmentVariable($name, 'Process')
        Remove-Item -LiteralPath "Env:$name" -ErrorAction SilentlyContinue
    }
    try {
        $env:GIT_CONFIG_NOSYSTEM = '1'
        $env:GIT_CONFIG_GLOBAL = Join-Path $repoRoot 'config/git-empty.config'
        . (Join-Path $repoRoot 'scripts/ide-cache.ps1')
        Get-ProjectFiles $repoRoot
    } finally {
        foreach ($name in $saved.Keys) {
            $value = [string]$saved[$name]
            if ([string]::IsNullOrEmpty($value)) {
                Remove-Item -LiteralPath "Env:$name" -ErrorAction SilentlyContinue
            } else {
                [Environment]::SetEnvironmentVariable($name, $value, 'Process')
            }
        }
    }
}

function Get-PinnedExecutable {
    param(
        [Parameter(Mandatory)]$Tool,
        [Parameter(Mandatory)][string]$Name
    )
    if ($Tool.sha256 -notmatch '^[0-9a-fA-F]{64}$') {
        throw "$Name has an invalid SHA-256 pin"
    }
    $toolRoot = Join-Path $temporaryRoot $Name
    [void][IO.Directory]::CreateDirectory($toolRoot)
    $archive = Join-Path $toolRoot 'download.zip'
    $retryableStatus = @(408, 429, 500, 502, 503, 504)
    for ($attempt = 1; $attempt -le 3; $attempt++) {
        try {
            Invoke-WebRequest -Uri $Tool.url -OutFile $archive -ConnectionTimeoutSeconds 30 -OperationTimeoutSeconds 60 -ErrorAction Stop
            break
        } catch [Microsoft.PowerShell.Commands.HttpResponseException] {
            $status = [int]$_.Exception.Response.StatusCode
            if ($attempt -eq 3 -or $status -notin $retryableStatus) { throw }
            if ([IO.File]::Exists($archive)) { [IO.File]::Delete($archive) }
            Write-Warning "$Name download returned HTTP $status (attempt $attempt/3); retrying"
            Start-Sleep -Seconds $attempt
        }
    }
    $actualHash = (Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($actualHash -ne $Tool.sha256.ToLowerInvariant()) {
        throw "$Name archive SHA-256 did not match the pinned value"
    }
    Expand-Archive -LiteralPath $archive -DestinationPath $toolRoot -Force
    $executable = Get-ChildItem -LiteralPath $toolRoot -Filter $Tool.executable -File -Recurse | Select-Object -First 1
    if (-not $executable) {
        throw "$Name executable was not found in the verified archive"
    }
    return $executable.FullName
}

try {
    Assert-TemporaryRootOutsideRepository
    & (Join-Path $PSScriptRoot 'verify-runtime.ps1')
    $null = Get-Command git -ErrorAction Stop
    if (-not [IO.Directory]::Exists($temporaryBaseRoot)) {
        throw "QUALITY-GATE: TemporaryRoot must be an existing directory: $temporaryBaseRoot"
    }
    Assert-DirectoryChainWithoutReparsePoints $temporaryBaseRoot
    if (Test-Path -LiteralPath $temporaryRoot) {
        throw 'Temporary run directory already exists.'
    }
    [void][IO.Directory]::CreateDirectory($temporaryRoot)
    $temporaryRootCreated = $true
    [IO.File]::WriteAllText($ownershipMarker, $runId)
    Set-Location -LiteralPath $repoRoot
    Import-Module (Join-Path $PSScriptRoot 'lib/GitIdentity.psm1') -Force
    $null = Assert-GitWorktreeEnvironment -RepositoryRoot $repoRoot -HookContext

    Write-Output 'QUALITY-GATE: validating configuration and PowerShell syntax'
    $jsonFiles = @(
        'config/github/repository.json',
        'config/github/main-ruleset.json',
        'config/github/actions-policy.json',
        'config/security/tools.json'
    )
    # Проверяем все версионируемые конфигурации, включая вложенные.
    $trackedJsonResult = Invoke-QualityGateGit -Arguments @('-C', $repoRoot, '-c', 'core.quotePath=false', 'ls-files', '--', ':(icase,glob)**/*.json')
    $trackedJson = $trackedJsonResult.Output
    if ($trackedJsonResult.ExitCode -ne 0) { throw 'Cannot enumerate tracked JSON files' }
    $seenConfig = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
    foreach ($relative in ($jsonFiles + $trackedJson)) {
        if (!$seenConfig.Add($relative)) { continue }
        $path = Join-Path $repoRoot $relative
        if (-not [IO.File]::Exists($path)) { throw "Missing required JSON configuration: $relative" }
        Assert-DirectoryChainWithoutReparsePoints (Split-Path -Parent $path)
        $item = Get-Item -LiteralPath $path -Force -ErrorAction Stop
        if ($item.PSIsContainer -or
            (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0 -and
             -not (Test-ProjectedFileSystemItem $item.FullName))) {
            throw "Invalid JSON configuration file: $relative"
        }
        $jsonBytes = [IO.File]::ReadAllBytes($path)
        try {
            $json = [Text.UTF8Encoding]::new($false, $true).GetString($jsonBytes)
        }
        catch {
            throw "Invalid UTF-8 JSON configuration ${relative}: $($_.Exception.Message)"
        }
        if ($jsonBytes.Length -ge 3 -and $jsonBytes[0] -eq 0xef -and $jsonBytes[1] -eq 0xbb -and $jsonBytes[2] -eq 0xbf) {
            throw "Invalid UTF-8 JSON configuration ${relative}: BOM is not permitted"
        }
        if ([string]::IsNullOrWhiteSpace($json)) { throw "Empty JSON configuration: $relative" }
        try {
            $document = [System.Text.Json.JsonDocument]::Parse($json)
            $document.Dispose()
        } catch {
            throw "Invalid JSON configuration ${relative}: $($_.Exception.Message)"
        }
    }

    $null = Get-IsolatedProjectFiles
    $trackedScriptsResult = Invoke-QualityGateGit -Arguments @('-C', $repoRoot, '-c', 'core.quotePath=false', 'ls-files', '--', ':(icase,glob)**/*.ps1', ':(icase,glob)**/*.psm1')
    $trackedScriptPaths = $trackedScriptsResult.Output
    if ($trackedScriptsResult.ExitCode -ne 0 -or $trackedScriptPaths.Count -eq 0) {
        throw 'Cannot enumerate tracked PowerShell scripts'
    }
    $scriptFiles = @(
        foreach ($relativePath in $trackedScriptPaths) {
            $path = Join-Path $repoRoot $relativePath
            Assert-DirectoryChainWithoutReparsePoints (Split-Path -Parent $path)
            $item = Get-Item -LiteralPath $path -Force -ErrorAction Stop
            if ($item.PSIsContainer -or
                (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0 -and
                 -not (Test-ProjectedFileSystemItem $item.FullName))) {
                throw "Invalid PowerShell script file: $relativePath"
            }
            $item
        }
    )
    if ($scriptFiles.Count -eq 0) {
        throw 'PowerShell syntax scan found no repository scripts'
    }
    foreach ($file in $scriptFiles) {
        $tokens = $null
        $parseErrors = $null
        [System.Management.Automation.Language.Parser]::ParseFile($file.FullName, [ref]$tokens, [ref]$parseErrors) | Out-Null
        if ($parseErrors.Count -gt 0) {
            $summary = ($parseErrors | ForEach-Object { $_.Message }) -join '; '
            throw "PowerShell parse error in $($file.FullName): $summary"
        }
    }
    Write-Output ("PASS: JSON manifests and {0} PowerShell files parsed" -f $scriptFiles.Count)
    if ($PowerShellSyntaxOnly) {
        $jsonScanManifest = @($seenConfig | Sort-Object -CaseSensitive)
        Write-Output ('JSON-SCAN-MANIFEST=' + (ConvertTo-Json -InputObject $jsonScanManifest -Compress))
        $scanManifest = @($scriptFiles | ForEach-Object { [System.IO.Path]::GetRelativePath($repoRoot, $_.FullName).Replace('\','/') })
        Write-Output ('POWERSHELL-SCAN-MANIFEST=' + (ConvertTo-Json -InputObject $scanManifest -Compress))
    } else {
        Write-Output 'QUALITY-GATE: running regression checks'
        $pwsh = (Get-Command pwsh -ErrorAction Stop).Source
        & $pwsh -NoLogo -NoProfile -File (Join-Path $repoRoot 'tests/quality-gate-regressions.ps1') -TempRoot $temporaryRoot
        $testExit = $LASTEXITCODE
        if ($testExit -ne 0) {
            throw "quality-gate-regressions.ps1 failed with exit code $testExit"
        }
        & $pwsh -NoLogo -NoProfile -File (Join-Path $repoRoot 'tests/git-identity-regressions.ps1') -TempRoot $temporaryRoot
        if ($LASTEXITCODE -ne 0) { throw 'Git identity regressions failed' }
        & $pwsh -NoLogo -NoProfile -File (Join-Path $repoRoot 'tests/task-worktree-regressions.ps1') -TempRoot $temporaryRoot
        if ($LASTEXITCODE -ne 0) { throw 'Task worktree regressions failed' }

        Write-Output 'QUALITY-GATE: validating IDE cache isolation'
        & $pwsh -NoLogo -NoProfile -File (Join-Path $repoRoot 'tests/ide-cache-regressions.ps1') -TempRoot $temporaryRoot
        if ($LASTEXITCODE -ne 0) { throw 'IDE cache regressions failed' }

        if ($env:GITHUB_EVENT_NAME -ne 'pull_request') {
            Write-Output 'NOT APPLICABLE: hosted PR merge-result assertion requires pull_request event'
        }
        Write-Output 'QUALITY-GATE: running PR merge-result regressions'
        & $pwsh -NoLogo -NoProfile -File (Join-Path $repoRoot 'tests/pr-merge-result-regressions.ps1') -TempRoot $temporaryRoot
        if ($LASTEXITCODE -ne 0) { throw 'PR merge-result regressions failed' }
        Write-Output 'QUALITY-GATE: checking local knowledge and pinned rules'
        & $pwsh -NoLogo -NoProfile -File (Join-Path $repoRoot 'scripts/kb.ps1') check
        if ($LASTEXITCODE -ne 0) { throw 'Knowledge integrity check failed' }
        & $pwsh -NoLogo -NoProfile -File (Join-Path $repoRoot 'tests/kb-regressions.ps1') -TempRoot $temporaryRoot
        if ($LASTEXITCODE -ne 0) { throw 'Knowledge regressions failed' }

        Write-Output 'QUALITY-GATE: running task-scope regression fixtures'
        & $pwsh -NoLogo -NoProfile -File (Join-Path $repoRoot 'tests/task-scope-regressions.ps1') -TempRoot $temporaryRoot
        if ($LASTEXITCODE -ne 0) { throw 'Task-scope regressions failed' }

        $manifest = Get-Content -LiteralPath (Join-Path $repoRoot 'config/security/tools.json') -Raw | ConvertFrom-Json
        Write-Output 'QUALITY-GATE: checking automatic project exchange rate'
        & $pwsh -NoLogo -NoProfile -File (Join-Path $repoRoot 'tests/project-cbr-fx-regressions.ps1')
        if ($LASTEXITCODE -ne 0) { throw "project-cbr-fx-regressions.ps1 failed with exit code $LASTEXITCODE" }
        Write-Output 'QUALITY-GATE: running project cost regressions'
        & $pwsh -NoLogo -NoProfile -File (Join-Path $repoRoot 'tests/project-cost-regressions.ps1')
        if ($LASTEXITCODE -ne 0) { throw "project-cost-regressions.ps1 failed with exit code $LASTEXITCODE" }

        & $pwsh -NoLogo -NoProfile -File (Join-Path $repoRoot 'tests/project-viewer-regressions.ps1') -TempRoot $temporaryRoot
        if ($LASTEXITCODE -ne 0) { throw "project-viewer-regressions.ps1 failed with exit code $LASTEXITCODE" }

        Write-Output 'QUALITY-GATE: validating result identity in period reports'
        & $pwsh -NoLogo -NoProfile -File (Join-Path $repoRoot 'tests/project-period-result-regressions.ps1')
        if ($LASTEXITCODE -ne 0) { throw "project-period-result-regressions.ps1 failed with exit code $LASTEXITCODE" }

        Write-Output 'QUALITY-GATE: running weighted progress regressions'
        & $pwsh -NoLogo -NoProfile -File (Join-Path $repoRoot 'tests/project-progress-regressions.ps1')
        if ($LASTEXITCODE -ne 0) { throw "project-progress-regressions.ps1 failed with exit code $LASTEXITCODE" }

        Write-Output 'QUALITY-GATE: running project merge history regressions'
        & $pwsh -NoLogo -NoProfile -File (Join-Path $repoRoot 'tests/project-merge-history-regressions.ps1')
        if ($LASTEXITCODE -ne 0) { throw "project-merge-history-regressions.ps1 failed with exit code $LASTEXITCODE" }

        Write-Output 'QUALITY-GATE: running project remaining work regressions'
        & $pwsh -NoLogo -NoProfile -File (Join-Path $repoRoot 'tests/project-remaining-work-regressions.ps1')
        if ($LASTEXITCODE -ne 0) { throw "project-remaining-work-regressions.ps1 failed with exit code $LASTEXITCODE" }

        Write-Output 'QUALITY-GATE: running owner decision journal regressions'
        & $pwsh -NoLogo -NoProfile -File (Join-Path $repoRoot 'tests/project-decision-journal-regressions.ps1')
        if ($LASTEXITCODE -ne 0) { throw "project-decision-journal-regressions.ps1 failed with exit code $LASTEXITCODE" }

        Write-Output 'QUALITY-GATE: running project date forecast regressions'
        & $pwsh -NoLogo -NoProfile -File (Join-Path $repoRoot 'tests/project-forecast-regressions.ps1')
        if ($LASTEXITCODE -ne 0) { throw "project-forecast-regressions.ps1 failed with exit code $LASTEXITCODE" }

        $actionlint = Get-PinnedExecutable -Tool $manifest.tools.actionlint -Name 'actionlint'
        $gitleaks = Get-PinnedExecutable -Tool $manifest.tools.gitleaks -Name 'gitleaks'

        Write-Output 'QUALITY-GATE: validating GitHub Actions workflow'
        Invoke-NativeChecked -Executable $actionlint -Arguments @('-no-color') -Label 'actionlint'
        Write-Output 'PASS: actionlint'

        Write-Output 'QUALITY-GATE: scanning current files and Git history for secrets'
        Invoke-NativeChecked -Executable $gitleaks -Arguments @('dir', '--redact=100', '--no-banner', $repoRoot) -Label 'Gitleaks working-tree scan'

        $repositoryConfig = Get-Content -LiteralPath (Join-Path $repoRoot 'config/github/repository.json') -Raw | ConvertFrom-Json
        if ($RemoteName) {
            $expectedRemoteUrl = 'https://github.com/' + $repositoryConfig.repository + '.git'
            if ($RemoteName -cne 'origin' -or $RemoteUrl -cne $expectedRemoteUrl) {
                throw 'Push destination does not match the configured origin repository'
            }
        }

        $insideWorkTreeResult = Invoke-QualityGateGit -Arguments @('rev-parse', '--is-inside-work-tree')
        $insideWorkTree = $insideWorkTreeResult.Output
        $insideWorkTreeExit = $insideWorkTreeResult.ExitCode
        if ($insideWorkTreeExit -ne 0 -or ($insideWorkTree -join '').Trim() -ne 'true') {
            throw 'Git history scan requires a valid non-bare worktree'
        }
        $headResult = Invoke-QualityGateGit -Arguments @('rev-parse', '--verify', 'HEAD^{commit}')
        $head = $headResult.Output
        $headExit = $headResult.ExitCode
        $refsResult = Invoke-QualityGateGit -Arguments @('for-each-ref', '--count=1', '--format=%(refname)')
        $refs = $refsResult.Output
        $refsExit = $refsResult.ExitCode
        if ($refsExit -ne 0) { throw 'Could not enumerate Git refs for secret scanning' }
        if ($headExit -eq 0 -and $head) {
            $historyResult = Invoke-QualityGateGit -Arguments @('log', '--format=', '--max-count=1', '--all', 'HEAD')
            if ($historyResult.ExitCode -ne 0) { throw 'Git could not enumerate HEAD and ref history for secret scanning' }
            Invoke-NativeGitConsumer -Executable $gitleaks -Arguments @('git', '--redact=100', '--no-banner', '--log-opts=--all HEAD', $repoRoot) -Label 'Gitleaks reachable-history scan'
        } elseif ($refs.Count -gt 0) {
            $historyResult = Invoke-QualityGateGit -Arguments @('log', '--format=', '--max-count=1', '--all')
            if ($historyResult.ExitCode -ne 0) { throw 'Git could not enumerate ref history for secret scanning' }
            Invoke-NativeGitConsumer -Executable $gitleaks -Arguments @('git', '--redact=100', '--no-banner', $repoRoot) -Label 'Gitleaks ref-history scan'
        } else {
            $headRefResult = Invoke-QualityGateGit -Arguments @('symbolic-ref', '--quiet', 'HEAD')
            $headRef = $headRefResult.Output
            $symbolicExit = $headRefResult.ExitCode
            if ($symbolicExit -ne 0 -or ($headRef -join '') -notmatch '^refs/heads/[A-Za-z0-9._/-]+$') {
                throw 'Git history is unavailable and HEAD is not a valid unborn branch'
            }
            $headRefResult = Invoke-QualityGateGit -Arguments @('show-ref', '--verify', '--quiet', ($headRef -join ''))
            if ($headRefResult.ExitCode -ne 1) { throw 'HEAD could not be resolved and is not a clean unborn branch' }
            Write-Output 'NOT APPLICABLE: no commits or refs exist yet on the valid unborn branch.'
        }

        $normalizedPushRanges = [System.Collections.Generic.List[string]]::new()
        $pushRangeLines = foreach ($rangeArgument in @($PushRange | Where-Object { -not [string]::IsNullOrWhiteSpace($_) })) {
            $rangeArgument -split '\r?\n'
        }
        foreach ($range in @($pushRangeLines | Where-Object { -not [string]::IsNullOrWhiteSpace($_) })) {
            if ($range -match '^(?<head>(?:[0-9a-f]{40}|[0-9a-f]{64}))$') {
                $headInput = $Matches.head
                $baseInput = $null
            } elseif ($range -match '^(?<base>(?:[0-9a-f]{40}|[0-9a-f]{64}))\.\.(?<head>(?:[0-9a-f]{40}|[0-9a-f]{64}))$') {
                $headInput = $Matches.head
                $baseInput = $Matches.base
            } else {
                throw 'Pre-push supplied an invalid commit range for secret scanning'
            }

            $headCommitResult = Invoke-QualityGateGit -Arguments @('rev-parse', '--verify', ($headInput + '^{commit}'))
            $headCommit = $headCommitResult.Output
            if ($headCommitResult.ExitCode -ne 0 -or -not $headCommit) { throw 'Pushed object does not resolve to a commit for secret scanning' }
            if ($baseInput) {
                $baseCommitResult = Invoke-QualityGateGit -Arguments @('rev-parse', '--verify', ($baseInput + '^{commit}'))
                $baseCommit = $baseCommitResult.Output
                if ($baseCommitResult.ExitCode -ne 0 -or -not $baseCommit) { throw 'Remote base object is unavailable; fetch it before pushing' }
                $normalizedRange = ($baseCommit -join '') + '..' + ($headCommit -join '')
            } else {
                $normalizedRange = $headCommit -join ''
            }
            $rangeResult = Invoke-QualityGateGit -Arguments @('rev-list', '--max-count=1', $normalizedRange)
            if ($rangeResult.ExitCode -ne 0) { throw 'Git could not enumerate a pushed commit range for secret scanning' }
            if (-not $normalizedPushRanges.Contains($normalizedRange)) { $normalizedPushRanges.Add($normalizedRange) }
        }
        if ($normalizedPushRanges.Count -gt 0) {
            $pushLogOptions = '--no-textconv --full-history ' + ($normalizedPushRanges -join ' ')
            Invoke-NativeGitConsumer -Executable $gitleaks -Arguments @('git', '--redact=100', '--no-banner', ('--log-opts=' + $pushLogOptions), $repoRoot) -Label 'Gitleaks pushed-history scan'
        }
        Write-Output 'PASS: Gitleaks working tree, reachable history and supplied push ranges'

        if (-not $BaseRef -and $env:PR_BASE_BRANCH) {
            $BaseRef = 'origin/' + $env:PR_BASE_BRANCH
        }
        if ($BaseRef) {
            $mergeBaseResult = Invoke-QualityGateGit -Arguments @('merge-base', $BaseRef, 'HEAD')
            if ($mergeBaseResult.ExitCode -ne 0) {
                throw "Base ref is unavailable or unrelated: $BaseRef"
            }
            Invoke-NativeGitConsumer -Executable (Get-Command git).Source -Arguments @('--no-pager','diff', '--check', "$BaseRef...HEAD") -Label 'git diff check'
        }
        Invoke-NativeGitConsumer -Executable (Get-Command git).Source -Arguments @('--no-pager','diff', '--check') -Label 'unstaged diff check'
        Invoke-NativeGitConsumer -Executable (Get-Command git).Source -Arguments @('--no-pager','diff', '--cached', '--check') -Label 'staged diff check'

        Write-Output 'NOT COVERED: no application stack is selected in the template; stack build and dependency audit do not apply to this baseline.'
    }
}
catch {
    [Console]::Error.WriteLine('QUALITY-GATE=FAIL: ' + $_.Exception.Message)
    $gateExit = 1
}
finally {
    if ($temporaryRootCreated) {
        try {
            Set-Location -LiteralPath $repoRoot
            Assert-DirectoryChainWithoutReparsePoints $temporaryRoot
            $marker = Get-Item -LiteralPath $ownershipMarker -Force -ErrorAction Stop
            if ($marker.PSIsContainer -or ($marker.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
                $marker.Length -ne $runId.Length -or [IO.File]::ReadAllText($ownershipMarker) -cne $runId) {
                throw 'Temporary directory ownership could not be verified.'
            }
            Remove-Item -LiteralPath $temporaryRoot -Recurse -Force -ErrorAction Stop
            if (Test-Path -LiteralPath $temporaryRoot -ErrorAction Stop) {
                throw 'Temporary directory still exists after cleanup.'
            }
        }
        catch {
            [Console]::Error.WriteLine("QUALITY-GATE=FAIL: cleanup of '$temporaryRoot': $($_.Exception.Message)")
            $gateExit = 1
        }
    }
}
if ($gateExit -eq 0) {
    if ($PowerShellSyntaxOnly) {
        Write-Output 'QUALITY-GATE-SYNTAX=PASS'
    } else {
        Write-Output 'QUALITY-GATE=PASS'
    }
}
exit $gateExit
