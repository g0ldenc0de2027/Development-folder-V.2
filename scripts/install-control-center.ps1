#Requires -Version 7.6
[CmdletBinding()]
param(
    [string]$PluginDir = '',
    [string]$HubRoot = '',
    [string]$V2Root = '',
    [string]$KbRoot = '',
    [string]$DevFolderRoot = '',
    [switch]$SkipNpmInstall,
    [switch]$SkipTests,
    [switch]$Force,
    [switch]$StopRunningServer,
    [switch]$RegisterFleetClients
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$utf8NoBom = [Text.UTF8Encoding]::new($false, $true)
$repoRoot = Split-Path -Parent $PSScriptRoot
$sourceDir = Join-Path $repoRoot 'control-center'
$ownershipMarkerName = '.df-control-center-managed'

function Get-ControlCenterSourceRevision {
    $revision = [ordered]@{ commit = $null; state = 'unavailable' }
    $gitModule = Join-Path $repoRoot 'scripts/lib/GitIdentity.psm1'
    if (!(Test-Path -LiteralPath (Join-Path $repoRoot '.git')) -or
        !(Test-Path -LiteralPath $gitModule -PathType Leaf) -or
        $null -eq (Get-Command git -CommandType Application -ErrorAction SilentlyContinue)) { return $revision }

    Import-Module $gitModule -ErrorAction Stop
    $root = Invoke-CleanGit -RepositoryRoot $repoRoot -Arguments @('rev-parse', '--show-toplevel')
    if ($root.ExitCode -ne 0 -or [IO.Path]::GetFullPath($root.StdOut.Trim()) -ine [IO.Path]::GetFullPath($repoRoot)) { return $revision }
    $head = Invoke-CleanGit -RepositoryRoot $repoRoot -Arguments @('rev-parse', '--verify', 'HEAD')
    if ($head.ExitCode -ne 0 -or $head.StdOut.Trim() -cnotmatch '\A(?:[0-9a-f]{40}|[0-9a-f]{64})\z') { return $revision }

    $changes = Invoke-CleanGit -RepositoryRoot $repoRoot -Arguments @('status', '--porcelain=v1', '--untracked-files=all', '--', 'control-center', 'config/control-center/extensions.json', 'scripts/install-control-center.ps1', 'rules', 'skills-and-rules/skills.json')
    if ($changes.ExitCode -ne 0) { return $revision }
    $revision.commit = $head.StdOut.Trim()
    $revision.state = if ([string]::IsNullOrWhiteSpace($changes.StdOut)) { 'clean' } else { 'modified' }
    return $revision
}

function Test-LoopbackAddress {
    param([string]$Address)
    if ([string]::IsNullOrWhiteSpace($Address)) { return $false }
    $m = [regex]::Match($Address.Trim(), '^(?:127\.0\.0\.1|localhost|\[::1\]):(\d{1,5})$', 'IgnoreCase')
    if (-not $m.Success) { return $false }
    $port = 0
    if (-not [int]::TryParse($m.Groups[1].Value, [ref]$port)) { return $false }
    return ($port -ge 1 -and $port -le 65535)
}

if (-not [IO.Directory]::Exists($sourceDir)) {
    throw "CONTROL_CENTER_SOURCE_NOT_FOUND:$sourceDir"
}

if ([string]::IsNullOrWhiteSpace($PluginDir)) {
    $homeRoot = if (-not [string]::IsNullOrWhiteSpace($env:USERPROFILE)) { $env:USERPROFILE } else { [Environment]::GetFolderPath('UserProfile') }
    $PluginDir = Join-Path (Join-Path (Join-Path (Join-Path $homeRoot '.gemini') 'config') 'plugins') 'df-control-center'
}
$pluginDirFull = [IO.Path]::GetFullPath($PluginDir)
$pluginParentDir = Split-Path -Parent $pluginDirFull
$pluginLeaf = Split-Path -Leaf $pluginDirFull
[void][IO.Directory]::CreateDirectory($pluginParentDir)

$runId = [guid]::NewGuid().ToString('N')
$runLeaf = "$pluginLeaf.run.$runId"
$runDir = Join-Path $pluginParentDir $runLeaf
$runMarkerName = '.df-installer-run-owner'
$runMarkerPath = Join-Path $runDir $runMarkerName

function Assert-InstallerDirectoryChain([string]$Path) {
    for ($directory = [IO.DirectoryInfo]::new($Path); $null -ne $directory; $directory = $directory.Parent) {
        try {
            $item = Get-Item -LiteralPath $directory.FullName -Force
        } catch [Management.Automation.ItemNotFoundException] {
            continue
        }
        if (-not $item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            throw "INSTALL_UNSAFE_DIRECTORY:$($directory.FullName)"
        }
    }
}

function Test-InstallerManagedPlugin([string]$Path) {
    $marker = Get-Item -LiteralPath (Join-Path $Path $ownershipMarkerName) -Force -ErrorAction SilentlyContinue
    if (-not $marker -or $marker.PSIsContainer -or ($marker.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $marker.Length -gt 8192) {
        return $false
    }
    try {
        $metadata = Get-Content -LiteralPath $marker.FullName -Raw | ConvertFrom-Json -AsHashtable
        return ($metadata -is [Collections.IDictionary] -and $metadata['managedBy'] -ceq 'df-control-center-installer')
    } catch {
        return $false
    }
}

function Assert-OwnedInstallerRun {
    Assert-InstallerDirectoryChain $runDir
    $resolved = [IO.Path]::GetFullPath($runDir)
    if ([IO.Path]::GetDirectoryName($resolved) -ine $pluginParentDir -or
        [IO.Path]::GetFileName($resolved) -cne $runLeaf) {
        throw "INSTALL_UNEXPECTED_RUN_PATH:$resolved"
    }
    $marker = Get-Item -LiteralPath $runMarkerPath -Force
    if ($marker.PSIsContainer -or ($marker.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
        $marker.Length -ne $runId.Length -or [IO.File]::ReadAllText($marker.FullName) -cne $runId) {
        throw "INSTALL_RUN_OWNERSHIP_LOST:$resolved"
    }
}

function Get-PluginLockingProcesses {
    param([Parameter(Mandatory)][string]$TargetDir)
    $escaped = [IO.Path]::TrimEndingDirectorySeparator([IO.Path]::GetFullPath($TargetDir))
    if (-not [IO.Directory]::Exists($escaped)) { return @() }
    $escapedSegments = @($escaped -split '[\\/]+' | ForEach-Object { [regex]::Escape($_) })
    $escapedPattern = $escapedSegments -join '[\\/]+'
    $pathPattern = '(?i)(?:^|[\s"''])' + $escapedPattern + '(?:[\\/]+|$)'
    try {
        $allProcs = @(Get-CimInstance Win32_Process -ErrorAction Stop)
        $byPid = @{}
        foreach ($proc in $allProcs) {
            $byPid[[int]$proc.ProcessId] = $proc
        }
        $ancestorPids = [Collections.Generic.HashSet[int]]::new()
        $curPid = [int]$PID
        for ($depth = 0; $depth -lt 16; $depth++) {
            if (-not $ancestorPids.Add($curPid)) { break }
            if (-not $byPid.ContainsKey($curPid)) { break }
            $nextPid = [int]$byPid[$curPid].ParentProcessId
            if ($nextPid -le 0 -or $nextPid -eq $curPid) { break }
            $curPid = $nextPid
        }
        return @($allProcs | Where-Object {
            if ($ancestorPids.Contains([int]$_.ProcessId)) { return $false }
            if ($_.ExecutablePath -and $_.ExecutablePath.StartsWith($escaped + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) {
                return $true
            }
            if ($_.CommandLine -and ($_.CommandLine -match $pathPattern)) {
                $procExe = if ($_.ExecutablePath) { [IO.Path]::GetFileNameWithoutExtension($_.ExecutablePath) } elseif ($_.Name) { [IO.Path]::GetFileNameWithoutExtension($_.Name) } else { '' }
                return $procExe -match '^(?:node|pwsh|powershell|cmd)$'
            }
            return $false
        })
    } catch {
        throw ("PLUGIN_LOCK_SCAN_FAILED:{0}" -f $_.Exception.Message)
    }
}

function Stop-PluginLockingProcesses {
    param(
        [Parameter(Mandatory)][string]$TargetDir,
        [Parameter(Mandatory)][object[]]$LockProcs
    )
    foreach ($lp in $LockProcs) {
        $live = Get-Process -Id ([int]$lp.ProcessId) -ErrorAction SilentlyContinue
        if ($null -ne $live -and $null -ne $lp.CreationDate) {
            try {
                $cimStart = if ($lp.CreationDate -is [datetime]) {
                    [datetime]$lp.CreationDate
                } else {
                    [Management.ManagementDateTimeConverter]::ToDateTime([string]$lp.CreationDate)
                }
                if ([Math]::Abs(($live.StartTime - $cimStart).TotalSeconds) -le 2 -and $live.ProcessName -ieq 'node') {
                    Stop-Process -Id ([int]$lp.ProcessId) -Force -ErrorAction SilentlyContinue
                }
            } catch {}
        }
    }
    for ($w = 0; $w -lt 20; $w++) {
        Start-Sleep -Milliseconds 150
        if (@(Get-PluginLockingProcesses -TargetDir $TargetDir).Count -eq 0) { break }
    }
    $remaining = @(Get-PluginLockingProcesses -TargetDir $TargetDir)
    if ($remaining.Count -gt 0) {
        $pidList = ($remaining | ForEach-Object { "$($_.Name)($($_.ProcessId))" }) -join ', '
        throw "PLUGIN_DIR_LOCKED: Processes still hold handles in ${TargetDir}: $pidList"
    }
}

function Move-DirectoryWithRetry {
    param(
        [Parameter(Mandatory)][string]$SourcePath,
        [Parameter(Mandatory)][string]$DestPath,
        [int]$Attempts = 4
    )
    if ([IO.Directory]::Exists($DestPath)) {
        throw "INSTALL_MOVE_DEST_ALREADY_EXISTS:$DestPath"
    }
    for ($i = 1; $i -le $Attempts; $i++) {
        try {
            [IO.Directory]::Move($SourcePath, $DestPath)
            return
        } catch {
            if ($i -eq $Attempts) { throw }
            Start-Sleep -Milliseconds (120 * $i)
        }
    }
}

$installerMutex = $null
$installerMutexAcquired = $false
try {
    try {
        $installerMutex = [System.Threading.Mutex]::new($false, 'Global\DfControlCenterInstallerMutex')
    } catch [UnauthorizedAccessException] {
        $installerMutex = [System.Threading.Mutex]::new($false, 'Local\DfControlCenterInstallerMutex')
    }
    try {
        $installerMutexAcquired = $installerMutex.WaitOne(30000)
    } catch [System.Threading.AbandonedMutexException] {
        $installerMutexAcquired = $true
    }
    if (-not $installerMutexAcquired) {
        throw 'INSTALLER_MUTEX_TIMEOUT: Another df-control-center install is already running'
    }
} catch {
    if ($null -ne $installerMutex) {
        $installerMutex.Dispose()
        $installerMutex = $null
    }
    throw
}

Assert-InstallerDirectoryChain $pluginDirFull

if ([IO.Directory]::Exists($pluginDirFull) -and -not $Force) {
    if (-not (Test-InstallerManagedPlugin -Path $pluginDirFull)) {
        throw "PLUGIN_DIR_NOT_MANAGED:$pluginDirFull (missing or invalid $ownershipMarkerName; pass -Force to adopt)"
    }
    $srcFiles = @{}
    $sourceScanErrors = @()
    $sourceFileItems = @(Get-ChildItem -LiteralPath $sourceDir -Recurse -File -Include '*.mjs', '*.json' -ErrorAction SilentlyContinue -ErrorVariable sourceScanErrors | Where-Object { $_.FullName -notmatch '[\\/](?:node_modules|\.git|dist)[\\/]' })
    if ($null -ne $sourceScanErrors -and $sourceScanErrors.Count -gt 0) {
        $scanDetail = (@($sourceScanErrors) | ForEach-Object { $_.Exception.Message }) -join '; '
        throw "LIVE_PLUGIN_DRIFT_SOURCE_SCAN_FAILED:$sourceDir ($scanDetail)"
    }
    foreach ($rf in $sourceFileItems) {
        $rel = $rf.FullName.Substring($sourceDir.Length).TrimStart('\', '/')
        if ($rel -notmatch '^(?:runtime-|\.df-)') {
            try {
                $srcFiles[$rel] = (Get-FileHash -LiteralPath $rf.FullName -Algorithm SHA256 -ErrorAction Stop).Hash
            } catch {
                throw "LIVE_PLUGIN_DRIFT_SOURCE_UNREADABLE:$rel"
            }
        }
    }
    $drifted = [Collections.Generic.List[string]]::new()
    $pluginScanErrors = @()
    $pluginFileItems = @(Get-ChildItem -LiteralPath $pluginDirFull -Recurse -File -Include '*.mjs', '*.json' -ErrorAction SilentlyContinue -ErrorVariable pluginScanErrors | Where-Object { $_.FullName -notmatch '[\\/](?:node_modules|\.git|dist)[\\/]' })
    if ($null -ne $pluginScanErrors -and $pluginScanErrors.Count -gt 0) {
        $scanDetail = (@($pluginScanErrors) | ForEach-Object { $_.Exception.Message }) -join '; '
        throw "LIVE_PLUGIN_DRIFT_SCAN_FAILED:$pluginDirFull ($scanDetail)"
    }
    $seenPluginFiles = @{}
    foreach ($lf in $pluginFileItems) {
        $rel = $lf.FullName.Substring($pluginDirFull.Length).TrimStart('\', '/')
        if ($rel -match '^(?:runtime-|\.df-)' -or $rel -ceq 'install-manifest.json' -or $rel -ceq 'default-extensions.json') { continue }
        $seenPluginFiles[$rel] = $true
        if (-not $srcFiles.ContainsKey($rel)) {
            $drifted.Add("extra:$rel")
            continue
        }
        if (-not [IO.File]::Exists($lf.FullName)) {
            $drifted.Add("missing:$rel")
            continue
        }
        try {
            $lHash = (Get-FileHash -LiteralPath $lf.FullName -Algorithm SHA256 -ErrorAction Stop).Hash
        } catch {
            $drifted.Add("unreadable:$rel")
            continue
        }
        if ($lHash -cne $srcFiles[$rel]) {
            $drifted.Add("modified:$rel")
        }
    }
    foreach ($srcRel in $srcFiles.Keys) {
        if (-not $seenPluginFiles.ContainsKey($srcRel)) {
            $drifted.Add("missing:$srcRel")
        }
    }
    if ($drifted.Count -gt 0) {
        $sample = ($drifted | Select-Object -First 5) -join ', '
        throw "LIVE_PLUGIN_DRIFT_DETECTED:$($drifted.Count) file(s) differ in $pluginDirFull ($sample). Sync control-center/ in repo first or pass -Force."
    }
}

if ([IO.Directory]::Exists($pluginDirFull)) {
    $lockProcs = @(Get-PluginLockingProcesses -TargetDir $pluginDirFull)
    if ($lockProcs.Count -gt 0) {
        if ($StopRunningServer) {
            Stop-PluginLockingProcesses -TargetDir $pluginDirFull -LockProcs $lockProcs
        } else {
            $pidList = ($lockProcs | ForEach-Object { "$($_.Name)($($_.ProcessId))" }) -join ', '
            throw "PLUGIN_DIR_LOCKED: Stop df-control-center in Plugins Manager or pass -StopRunningServer ($pidList)"
        }
    }
}

$etalon = $null
$etalonCandidates = @(
    (Join-Path $repoRoot '.etalon.json'),
    (Join-Path (Split-Path -Parent $repoRoot) '.etalon.json')
)
foreach ($ec in $etalonCandidates) {
    if ([IO.File]::Exists($ec)) {
        try {
            $etalon = Get-Content -LiteralPath $ec -Raw | ConvertFrom-Json
            break
        } catch {
            Write-Warning ("Ignoring unreadable .etalon.json at {0}: {1}" -f $ec, $_.Exception.Message)
        }
    }
}

if ([string]::IsNullOrWhiteSpace($V2Root)) {
    if ($null -ne $etalon -and $etalon.PSObject.Properties['v2Root'] -and -not [string]::IsNullOrWhiteSpace([string]$etalon.v2Root)) {
        $V2Root = [string]$etalon.v2Root
    } else {
        $v2Parent = Split-Path -Parent $repoRoot
        if ((Split-Path -Leaf $v2Parent) -ceq '.worktrees') {
            $candidateMain = Join-Path $v2Parent 'main'
            $V2Root = if ([IO.Directory]::Exists($candidateMain)) { $candidateMain } else { $repoRoot }
        } else {
            $V2Root = $repoRoot
        }
    }
}

if ([string]::IsNullOrWhiteSpace($DevFolderRoot)) {
    if ($null -ne $etalon -and $etalon.PSObject.Properties['devFolderRoot'] -and -not [string]::IsNullOrWhiteSpace([string]$etalon.devFolderRoot)) {
        $DevFolderRoot = [string]$etalon.devFolderRoot
    } else {
        $v2Parent = Split-Path -Parent $V2Root
        $probe = if ((Split-Path -Leaf $v2Parent) -ceq '.worktrees') {
            Split-Path -Parent (Split-Path -Parent $v2Parent)
        } else {
            Split-Path -Parent $V2Root
        }
        $DevFolderRoot = if ([IO.Directory]::Exists((Join-Path $probe 'Projects'))) { $probe } else { '' }
    }
}

if ([string]::IsNullOrWhiteSpace($KbRoot)) {
    if ($null -ne $etalon -and $etalon.PSObject.Properties['kbRoot'] -and -not [string]::IsNullOrWhiteSpace([string]$etalon.kbRoot)) {
        $KbRoot = [string]$etalon.kbRoot
    } elseif (-not [string]::IsNullOrWhiteSpace($env:DF_CONTROL_KB_ROOT)) {
        $KbRoot = $env:DF_CONTROL_KB_ROOT
    }
}

if ([string]::IsNullOrWhiteSpace($HubRoot)) {
    if ($null -ne $etalon -and $etalon.PSObject.Properties['hubRoot'] -and -not [string]::IsNullOrWhiteSpace([string]$etalon.hubRoot)) {
        $HubRoot = [string]$etalon.hubRoot
    } elseif (-not [string]::IsNullOrWhiteSpace($env:DF_CONTROL_HUB_ROOT)) {
        $HubRoot = $env:DF_CONTROL_HUB_ROOT
    }
}

$stagingDir = Join-Path $runDir 'staging'
$backupDir = Join-Path $runDir 'prev'
if ([IO.Directory]::Exists($runDir)) { throw "INSTALL_RUN_ALREADY_EXISTS:$runDir" }
[void][IO.Directory]::CreateDirectory($runDir)
try {
    $ownerStream = [IO.File]::Open($runMarkerPath, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
    try {
        $ownerBytes = [Text.Encoding]::ASCII.GetBytes($runId)
        $ownerStream.Write($ownerBytes, 0, $ownerBytes.Length)
    } finally {
        $ownerStream.Dispose()
    }
    [void][IO.Directory]::CreateDirectory($stagingDir)
} catch {
    throw
}

$itemsToCopy = @(
    'plugin.json',
    'mcp_config.json',
    'hooks.json',
    'rules',
    'package.json',
    'package-lock.json',
    '.npmrc',
    'capabilities.json',
    'providers-catalog.json',
    'pricing-catalog.json',
    'assets',
    'design-system',
    'scripts',
    'src',
    'test'
)

$movedBackup = $false
$usedInPlaceFallback = $false
$inPlaceRollbackIncomplete = $false
try {
    $sourceBefore = Get-ControlCenterSourceRevision
    $extManifestIsIncluded = $true
    if (Test-Path -LiteralPath (Join-Path $repoRoot '.git')) {
        if ($null -eq $sourceBefore.commit) { throw 'CONTROL_CENTER_SOURCE_INVENTORY_UNAVAILABLE' }
        $fileList = Invoke-CleanGit -RepositoryRoot $repoRoot -Arguments @('-c', 'core.quotepath=false', 'ls-files', '--deduplicate', '--cached', '--others', '--exclude-standard', '--', 'control-center/', 'config/control-center/extensions.json')
        if ($fileList.ExitCode -ne 0) { throw 'CONTROL_CENTER_SOURCE_INVENTORY_FAILED' }
        $sourceFiles = @($fileList.StdOut -split "\r?\n")
        $extManifestIsIncluded = $sourceFiles -ccontains 'config/control-center/extensions.json'
        foreach ($file in $sourceFiles) {
            if (!$file.StartsWith('control-center/', [StringComparison]::Ordinal)) { continue }
            $rel = $file.Substring('control-center/'.Length)
            if ($itemsToCopy -cnotcontains $rel.Split('/')[0]) { continue }
            $srcPath = Join-Path $sourceDir $rel
            if (!(Test-Path -LiteralPath $srcPath -PathType Leaf)) { continue }
            $item = Get-Item -LiteralPath $srcPath -Force
            if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "CONTROL_CENTER_SOURCE_REPARSE_POINT:$rel" }
            $directory = $item.Directory
            while ($null -ne $directory -and $directory.FullName -ine $repoRoot) {
                if ($directory.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "CONTROL_CENTER_SOURCE_REPARSE_POINT:$rel" }
                $directory = $directory.Parent
            }
            $dstPath = Join-Path $stagingDir $rel
            [void][IO.Directory]::CreateDirectory((Split-Path -Parent $dstPath))
            [IO.File]::Copy($srcPath, $dstPath)
        }
    } else {
        foreach ($rel in $itemsToCopy) {
            $srcPath = Join-Path $sourceDir $rel
            $dstPath = Join-Path $stagingDir $rel
            if (!(Test-Path -LiteralPath $srcPath)) { continue }
            Copy-Item -LiteralPath $srcPath -Destination $dstPath -Recurse:$((Test-Path -LiteralPath $srcPath -PathType Container)) -Force
        }
    }

    $extManifestSrc = Join-Path (Join-Path (Join-Path $repoRoot 'config') 'control-center') 'extensions.json'
    if ($extManifestIsIncluded -and (Test-Path -LiteralPath $extManifestSrc -PathType Leaf)) {
        Copy-Item -LiteralPath $extManifestSrc -Destination (Join-Path $stagingDir 'default-extensions.json') -Force
    }

    $rootsPayload = [ordered]@{
        schemaVersion = 1
        deployedAtUtc = [DateTimeOffset]::UtcNow.ToString('o')
        hubRoot       = $HubRoot
        v2Root        = $V2Root
        kbRoot        = $KbRoot
        devFolderRoot = $DevFolderRoot
    } | ConvertTo-Json -Depth 4
    [IO.File]::WriteAllText((Join-Path $stagingDir 'runtime-roots.json'), ($rootsPayload.Replace("`r`n", "`n") + "`n"), $utf8NoBom)

    # Snapshot non-sensitive Antigravity LS model catalog & plan quota info if loopback LS env vars are active,
    # otherwise preserve the newest existing snapshot from plugin_data or the previous plugin install.
    $persistentAgDataDir = Join-Path (Join-Path $HOME '.gemini\antigravity\plugin_data') 'df-control-center'
    $persistentAgSnap = Join-Path $persistentAgDataDir 'runtime-antigravity-models.json'
    $prevPluginAgSnap = Join-Path $pluginDirFull 'runtime-antigravity-models.json'
    $stagingAgSnap = Join-Path $stagingDir 'runtime-antigravity-models.json'
    $wroteLiveAgSnap = $false

    if (-not [string]::IsNullOrWhiteSpace($env:ANTIGRAVITY_LS_ADDRESS) -and -not [string]::IsNullOrWhiteSpace($env:ANTIGRAVITY_CSRF_TOKEN)) {
        if (-not (Test-LoopbackAddress -Address $env:ANTIGRAVITY_LS_ADDRESS)) {
            Write-Warning 'Antigravity LS catalog snapshot skipped: ANTIGRAVITY_LS_ADDRESS must target loopback'
        } else {
            try {
                $headers = @{
                    'Content-Type'         = 'application/json'
                    'x-codeium-csrf-token' = $env:ANTIGRAVITY_CSRF_TOKEN
                }
                $mcResp = Invoke-RestMethod -Uri ("http://{0}/exa.language_server_pb.LanguageServerService/GetCascadeModelConfigData" -f $env:ANTIGRAVITY_LS_ADDRESS) `
                    -Method Post -Headers $headers -Body '{}' -TimeoutSec 3
                $usResp = Invoke-RestMethod -Uri ("http://{0}/exa.language_server_pb.LanguageServerService/GetUserStatus" -f $env:ANTIGRAVITY_LS_ADDRESS) `
                    -Method Post -Headers $headers -Body '{}' -TimeoutSec 3

                $models = @()
                foreach ($m in @($mcResp.clientModelConfigs)) {
                    $moa = $m.PSObject.Properties['modelOrAlias']?.Value
                    $aliasProp = if ($null -ne $moa) { $moa.PSObject.Properties['alias']?.Value } else { $null }
                    $modelProp = if ($null -ne $moa) { $moa.PSObject.Properties['model']?.Value } else { $null }
                    $lbl = [string]($m.PSObject.Properties['label']?.Value)
                    $rawId = if (-not [string]::IsNullOrWhiteSpace([string]$aliasProp)) { [string]$aliasProp } elseif (-not [string]::IsNullOrWhiteSpace([string]$modelProp)) { [string]$modelProp } else { $lbl }
                    $idVal = if ($rawId -like 'MODEL_PLACEHOLDER_*' -and -not [string]::IsNullOrWhiteSpace($lbl)) { $lbl } else { $rawId }
                    $qi = $m.PSObject.Properties['quotaInfo']?.Value
                    $models += [ordered]@{
                        id             = $idVal
                        internalId     = if ($rawId -ne $idVal) { $rawId } else { $null }
                        label          = $lbl
                        supportsImages = [bool]($m.PSObject.Properties['supportsImages']?.Value)
                        quotaInfo      = if ($null -ne $qi) {
                            [ordered]@{
                                remainingFraction = [double]($qi.PSObject.Properties['remainingFraction']?.Value)
                                resetTime         = [string]($qi.PSObject.Properties['resetTime']?.Value)
                            }
                        } else { $null }
                    }
                }

                $usObj = $usResp.PSObject.Properties['userStatus']?.Value
                $accountName = ''
                if ($null -ne $usObj) {
                    $accCand = [string]($usObj.PSObject.Properties['name']?.Value)
                    if ([string]::IsNullOrWhiteSpace($accCand)) { $accCand = [string]($usObj.PSObject.Properties['email']?.Value) }
                    $accountName = $accCand.Trim()
                }
                $ps = if ($null -ne $usObj) { $usObj.PSObject.Properties['planStatus']?.Value } else { $null }
                $pi = if ($null -ne $ps) { $ps.PSObject.Properties['planInfo']?.Value } else { $null }
                $planSummary = if ($null -ne $ps -and $null -ne $pi) {
                    [ordered]@{
                        planName               = [string]($pi.PSObject.Properties['planName']?.Value)
                        teamsTier              = [string]($pi.PSObject.Properties['teamsTier']?.Value)
                        monthlyPromptCredits   = [int]($pi.PSObject.Properties['monthlyPromptCredits']?.Value)
                        availablePromptCredits = [int]($ps.PSObject.Properties['availablePromptCredits']?.Value)
                        monthlyFlowCredits     = [int]($pi.PSObject.Properties['monthlyFlowCredits']?.Value)
                        availableFlowCredits   = [int]($ps.PSObject.Properties['availableFlowCredits']?.Value)
                        maxNumChatInputTokens  = [int]($pi.PSObject.Properties['maxNumChatInputTokens']?.Value)
                    }
                } else { $null }

                $snapshotText = ([ordered]@{
                    capturedAtUtc = [DateTimeOffset]::UtcNow.ToString('o')
                    accountName   = $accountName
                    planStatus    = $planSummary
                    models        = $models
                } | ConvertTo-Json -Depth 6).Replace("`r`n", "`n") + "`n"
                [IO.File]::WriteAllText($stagingAgSnap, $snapshotText, $utf8NoBom)
                if ([IO.Directory]::Exists($persistentAgDataDir)) {
                    [IO.File]::WriteAllText($persistentAgSnap, $snapshotText, $utf8NoBom)
                }
                $wroteLiveAgSnap = $true
            } catch {
                Write-Warning ("Antigravity LS catalog snapshot skipped: " + $_.Exception.Message)
            }
        }
    }
    if (-not $wroteLiveAgSnap) {
        $existingSnaps = @(@($persistentAgSnap, $prevPluginAgSnap) |
            Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } |
            ForEach-Object { Get-Item -LiteralPath $_ } |
            Sort-Object LastWriteTimeUtc -Descending)
        if ($existingSnaps.Count -gt 0) {
            Copy-Item -LiteralPath $existingSnaps[0].FullName -Destination $stagingAgSnap -Force
        }
    }

    $dependencyMode = 'skipped'
    $existingNodeModules = Join-Path $pluginDirFull 'node_modules'
    $prevNpmConfigPython = $env:npm_config_python
    Remove-Item Env:npm_config_python -ErrorAction SilentlyContinue
    Push-Location -LiteralPath $stagingDir
    try {
        if (-not $SkipNpmInstall) {
            if (Test-Path -LiteralPath (Join-Path $stagingDir 'package-lock.json') -PathType Leaf) {
                # Install lockfile-pinned devDependencies (esbuild) for UI build and tests, then prune after
                $dependencyMode = 'npm-ci'
                & npm ci --no-fund --no-audit
                if ($LASTEXITCODE -ne 0) { throw "NPM_CI_FAILED:$LASTEXITCODE" }
            } else {
                $dependencyMode = 'npm-install'
                & npm install --no-fund --no-audit
                if ($LASTEXITCODE -ne 0) { throw "NPM_INSTALL_FAILED:$LASTEXITCODE" }
            }
        } elseif ([IO.Directory]::Exists($existingNodeModules)) {
            $dependencyMode = 'reused'
            Copy-Item -LiteralPath $existingNodeModules -Destination (Join-Path $stagingDir 'node_modules') -Recurse -Force
            if ((Test-Path -LiteralPath (Join-Path $stagingDir 'package-lock.json') -PathType Leaf) -and
                -not (Test-Path -LiteralPath (Join-Path $stagingDir 'node_modules/esbuild'))) {
                & npm ci --offline --no-fund --no-audit
                if ($LASTEXITCODE -ne 0) {
                    throw 'SKIP_NPM_INSTALL_ESBUILD_PRUNED: Re-run install-control-center.ps1 without -SkipNpmInstall'
                }
                $dependencyMode = 'npm-ci-offline'
            }
        }
        if (Test-Path -LiteralPath (Join-Path $stagingDir 'design-system/generate.mjs') -PathType Leaf) {
            & npm run ds:generate
            if ($LASTEXITCODE -ne 0) { throw "DS_GENERATE_FAILED:$LASTEXITCODE" }
        }
        $previousCatalogRoot = $env:DF_CC_BUILD_CATALOG_ROOT
        try {
            $env:DF_CC_BUILD_CATALOG_ROOT = $repoRoot
            & npm run build
            if ($LASTEXITCODE -ne 0) { throw "UI_BUILD_FAILED:$LASTEXITCODE" }
        } finally {
            [Environment]::SetEnvironmentVariable('DF_CC_BUILD_CATALOG_ROOT', $previousCatalogRoot, 'Process')
        }

        if (-not $SkipTests) {
            $prevV2Root = $env:DF_CONTROL_V2_ROOT
            $prevDataDir = $env:DF_CONTROL_DATA_DIR
            $testDataDir = Join-Path $runDir 'test-data'
            [void][IO.Directory]::CreateDirectory($testDataDir)
            $env:DF_CONTROL_V2_ROOT = $repoRoot
            $env:DF_CONTROL_DATA_DIR = $testDataDir
            try {
                & npm test
                if ($LASTEXITCODE -ne 0) { throw "CONTROL_CENTER_TESTS_FAILED:$LASTEXITCODE" }
            } finally {
                if ($null -eq $prevV2Root) {
                    Remove-Item Env:DF_CONTROL_V2_ROOT -ErrorAction SilentlyContinue
                } else {
                    $env:DF_CONTROL_V2_ROOT = $prevV2Root
                }
                if ($null -eq $prevDataDir) {
                    Remove-Item Env:DF_CONTROL_DATA_DIR -ErrorAction SilentlyContinue
                } else {
                    $env:DF_CONTROL_DATA_DIR = $prevDataDir
                }
                if (Test-Path -LiteralPath $testDataDir) {
                    Remove-Item -LiteralPath $testDataDir -Recurse -Force -ErrorAction SilentlyContinue
                }
            }
        }
        if (-not $SkipNpmInstall -and (Test-Path -LiteralPath (Join-Path $stagingDir 'package-lock.json') -PathType Leaf)) {
            & npm prune --omit=dev --no-fund --no-audit
            if ($LASTEXITCODE -ne 0) { throw "NPM_PRUNE_FAILED:$LASTEXITCODE" }
        }
    } finally {
        Pop-Location
        if ($null -eq $prevNpmConfigPython) {
            Remove-Item Env:npm_config_python -ErrorAction SilentlyContinue
        } else {
            $env:npm_config_python = $prevNpmConfigPython
        }
    }

    $sourceAfter = Get-ControlCenterSourceRevision
    $sourceState = $sourceAfter.state
    if ($null -eq $sourceBefore.commit -or $sourceBefore.commit -cne $sourceAfter.commit) {
        $sourceState = 'unavailable'
    } elseif ($sourceBefore.state -eq 'modified') {
        $sourceState = 'modified'
    }
    $sourceCommit = if ($sourceState -eq 'unavailable') { $null } else { $sourceAfter.commit }
    # Collect shippedPaths AFTER build, tests, and prune so generated artifacts are hashed and stray DB/runtime files excluded.
    $shippedPaths = @(Get-ChildItem -LiteralPath $stagingDir -Recurse -File -Force |
        Where-Object {
            $r = [IO.Path]::GetRelativePath($stagingDir, $_.FullName).Replace('\', '/')
            -not $r.StartsWith('node_modules/', [StringComparison]::Ordinal) -and
            $r -cne 'install-manifest.json' -and
            $r -cne $ownershipMarkerName -and
            $r -notmatch '(?:^|/)runtime-[^/]*\.json$' -and
            $r -notmatch '\.sqlite(?:-wal|-shm|-journal)?$'
        } | ForEach-Object {
            [IO.Path]::GetRelativePath($stagingDir, $_.FullName).Replace('\', '/')
        })
    [Array]::Sort($shippedPaths, [StringComparer]::Ordinal)
    $fileHashes = [ordered]@{}
    foreach ($rel in $shippedPaths) {
        $fileHashes[$rel] = (Get-FileHash -LiteralPath (Join-Path $stagingDir $rel) -Algorithm SHA256).Hash.ToLowerInvariant()
    }
    $manifestName = 'install-manifest.json'
    $manifestPath = Join-Path $stagingDir $manifestName
    $manifestPayload = [ordered]@{
        schemaVersion = 1
        sourceCommit = $sourceCommit
        sourceState = $sourceState
        dependencyMode = $dependencyMode
        testsPassed = if ($SkipTests) { $null } else { $true }
        files = $fileHashes
    } | ConvertTo-Json -Depth 4
    [IO.File]::WriteAllText($manifestPath, ($manifestPayload.Replace("`r`n", "`n") + "`n"), $utf8NoBom)

    $markerPayload = [ordered]@{
        managedBy = 'df-control-center-installer'
        installedAt = [DateTimeOffset]::UtcNow.ToString('o')
        sourceCommit = $sourceCommit
        sourceState = $sourceState
        lockfileSha256 = $fileHashes['package-lock.json']
        manifest = $manifestName
        manifestSha256 = (Get-FileHash -LiteralPath $manifestPath -Algorithm SHA256).Hash.ToLowerInvariant()
    } | ConvertTo-Json -Depth 2
    [IO.File]::WriteAllText((Join-Path $stagingDir $ownershipMarkerName), ($markerPayload.Replace("`r`n", "`n") + "`n"), $utf8NoBom)

    Assert-OwnedInstallerRun
    function Invoke-PostSwapIntegrityGate {
        if ([IO.Directory]::Exists((Join-Path $pluginDirFull 'staging'))) {
            throw 'PLUGIN_POSTSWAP_STAGING_NESTED'
        }
        foreach ($rel in $fileHashes.Keys) {
            $installedPath = Join-Path $pluginDirFull $rel
            if (-not [IO.File]::Exists($installedPath)) {
                throw "PLUGIN_POSTSWAP_INTEGRITY_FAILED:missing:$rel"
            }
            $actualHash = (Get-FileHash -LiteralPath $installedPath -Algorithm SHA256).Hash.ToLowerInvariant()
            if ($actualHash -cne $fileHashes[$rel]) {
                throw "PLUGIN_POSTSWAP_INTEGRITY_FAILED:mismatch:$rel"
            }
        }
        $installedHooksPath = Join-Path $pluginDirFull 'hooks.json'
        if ([IO.File]::Exists($installedHooksPath)) {
            $hooksJsonText = [IO.File]::ReadAllText($installedHooksPath, $utf8NoBom)
            foreach ($hm in [regex]::Matches($hooksJsonText, '\./([A-Za-z0-9._/-]+\.(?:mjs|js|ps1|psm1))')) {
                $hookTarget = Join-Path $pluginDirFull ($hm.Groups[1].Value.Replace('/', [IO.Path]::DirectorySeparatorChar))
                if (-not [IO.File]::Exists($hookTarget)) {
                    throw "PLUGIN_POSTSWAP_HOOK_MISSING:$($hm.Groups[1].Value)"
                }
            }
        }
    }
    if ([IO.Directory]::Exists($pluginDirFull)) {
        if (-not $Force -and -not (Test-InstallerManagedPlugin -Path $pluginDirFull)) {
            throw "PLUGIN_DIR_NOT_MANAGED:$pluginDirFull"
        }
        if ($StopRunningServer) {
            $swapLockProcs = @(Get-PluginLockingProcesses -TargetDir $pluginDirFull)
            if ($swapLockProcs.Count -gt 0) {
                Stop-PluginLockingProcesses -TargetDir $pluginDirFull -LockProcs $swapLockProcs
            }
        }
        try {
            Move-DirectoryWithRetry -SourcePath $pluginDirFull -DestPath $backupDir
            $movedBackup = $true
        } catch [IO.IOException], [UnauthorizedAccessException] {
            if (-not $Force) { throw }
            Write-Warning 'PLUGIN_DIR_HANDLE_LOCKED: falling back to verified in-place sync'
            $usedInPlaceFallback = $true
        }
    }
    if (-not $usedInPlaceFallback) {
        Move-DirectoryWithRetry -SourcePath $stagingDir -DestPath $pluginDirFull
        # Post-swap integrity gate (Velopack pattern): any failure triggers automatic rollback from $backupDir.
        Invoke-PostSwapIntegrityGate
    } else {
        $prevManifestFiles = @()
        $prevManifestPath = Join-Path $pluginDirFull 'install-manifest.json'
        if ([IO.File]::Exists($prevManifestPath)) {
            try {
                $prevMan = [IO.File]::ReadAllText($prevManifestPath, $utf8NoBom) | ConvertFrom-Json
                if ($prevMan.PSObject.Properties['files'] -and $null -ne $prevMan.files) {
                    $prevManifestFiles = @($prevMan.files.PSObject.Properties.Name)
                }
            } catch {}
        }
        $nestedStaging = Join-Path $pluginDirFull 'staging'
        if ([IO.Directory]::Exists($nestedStaging)) {
            Remove-Item -LiteralPath $nestedStaging -Recurse -Force -ErrorAction Stop
        }
        $copyList = [Collections.Generic.List[string]]::new()
        foreach ($rel in $fileHashes.Keys) { $copyList.Add([string]$rel) }
        foreach ($extra in @($manifestName, $ownershipMarkerName, 'runtime-roots.json', 'runtime-antigravity-models.json')) {
            if ([IO.File]::Exists((Join-Path $stagingDir $extra)) -and -not $copyList.Contains($extra)) {
                $copyList.Add($extra)
            }
        }
        $inPlaceBakDir = Join-Path $runDir 'inplace-bak'
        $backedUpFiles = [Collections.Generic.List[string]]::new()
        $backedUpObsoleteFiles = [Collections.Generic.List[string]]::new()
        $createdFiles = [Collections.Generic.List[string]]::new()
        $nmBakDir = Join-Path $inPlaceBakDir '__node_modules_prev'
        $nmSwapped = $false
        $nmCreated = $false
        try {
            foreach ($rel in $copyList) {
                $srcFile = Join-Path $stagingDir ($rel.Replace('/', [IO.Path]::DirectorySeparatorChar))
                $dstFile = Join-Path $pluginDirFull ($rel.Replace('/', [IO.Path]::DirectorySeparatorChar))
                $dstParent = Split-Path -Parent $dstFile
                if (-not [IO.Directory]::Exists($dstParent)) {
                    [void][IO.Directory]::CreateDirectory($dstParent)
                }
                if ([IO.File]::Exists($dstFile)) {
                    $bakFile = Join-Path $inPlaceBakDir ($rel.Replace('/', [IO.Path]::DirectorySeparatorChar))
                    [void][IO.Directory]::CreateDirectory((Split-Path -Parent $bakFile))
                    [IO.File]::Copy($dstFile, $bakFile, $true)
                    $backedUpFiles.Add($rel)
                } else {
                    $createdFiles.Add($rel)
                }
                [IO.File]::Copy($srcFile, $dstFile, $true)
            }
            $stagingNm = Join-Path $stagingDir 'node_modules'
            $destNm = Join-Path $pluginDirFull 'node_modules'
            if ([IO.Directory]::Exists($stagingNm)) {
                [void][IO.Directory]::CreateDirectory($inPlaceBakDir)
                if ([IO.Directory]::Exists($destNm)) {
                    [IO.Directory]::Move($destNm, $nmBakDir)
                    $nmSwapped = $true
                } else {
                    $nmCreated = $true
                }
                [void][IO.Directory]::CreateDirectory($destNm)
                foreach ($nmChild in @(Get-ChildItem -LiteralPath $stagingNm -Force)) {
                    Copy-Item -LiteralPath $nmChild.FullName -Destination $destNm -Recurse -Force
                }
            }
            foreach ($oldRel in $prevManifestFiles) {
                $oldRelStr = [string]$oldRel
                if (-not $fileHashes.Contains($oldRelStr)) {
                    $obsolete = Join-Path $pluginDirFull ($oldRelStr.Replace('/', [IO.Path]::DirectorySeparatorChar))
                    if ([IO.File]::Exists($obsolete)) {
                        $bakObsolete = Join-Path $inPlaceBakDir ($oldRelStr.Replace('/', [IO.Path]::DirectorySeparatorChar))
                        [void][IO.Directory]::CreateDirectory((Split-Path -Parent $bakObsolete))
                        [IO.File]::Copy($obsolete, $bakObsolete, $true)
                        $backedUpObsoleteFiles.Add($oldRelStr)
                        Remove-Item -LiteralPath $obsolete -Force -ErrorAction Stop
                    }
                }
            }
            # Post-swap integrity gate runs inside the in-place rollback boundary so obsolete deletions and integrity failures restore completely.
            Invoke-PostSwapIntegrityGate
        } catch {
            $syncErr = $_
            $rollbackErrors = [Collections.Generic.List[string]]::new()
            foreach ($rel in $backedUpFiles) {
                $bakFile = Join-Path $inPlaceBakDir ($rel.Replace('/', [IO.Path]::DirectorySeparatorChar))
                $dstFile = Join-Path $pluginDirFull ($rel.Replace('/', [IO.Path]::DirectorySeparatorChar))
                try {
                    if ([IO.File]::Exists($bakFile)) { [IO.File]::Copy($bakFile, $dstFile, $true) }
                    else { $rollbackErrors.Add("missing-bak:$rel") }
                } catch { $rollbackErrors.Add("restore-file:${rel}:$($_.Exception.Message)") }
            }
            foreach ($rel in $backedUpObsoleteFiles) {
                if ($backedUpFiles.Contains($rel)) { continue }
                $bakFile = Join-Path $inPlaceBakDir ($rel.Replace('/', [IO.Path]::DirectorySeparatorChar))
                $dstFile = Join-Path $pluginDirFull ($rel.Replace('/', [IO.Path]::DirectorySeparatorChar))
                try {
                    $dstParent = Split-Path -Parent $dstFile
                    if (-not [IO.Directory]::Exists($dstParent)) {
                        [void][IO.Directory]::CreateDirectory($dstParent)
                    }
                    if ([IO.File]::Exists($bakFile)) { [IO.File]::Copy($bakFile, $dstFile, $true) }
                    else { $rollbackErrors.Add("missing-obsolete-bak:$rel") }
                } catch { $rollbackErrors.Add("restore-obsolete:${rel}:$($_.Exception.Message)") }
            }
            foreach ($rel in $createdFiles) {
                $dstFile = Join-Path $pluginDirFull ($rel.Replace('/', [IO.Path]::DirectorySeparatorChar))
                try { if ([IO.File]::Exists($dstFile)) { [IO.File]::Delete($dstFile) } }
                catch { $rollbackErrors.Add("delete-created:${rel}:$($_.Exception.Message)") }
            }
            if ($nmSwapped -or $nmCreated) {
                $destNm = Join-Path $pluginDirFull 'node_modules'
                try { if ([IO.Directory]::Exists($destNm)) { Remove-Item -LiteralPath $destNm -Recurse -Force -ErrorAction Stop } }
                catch { $rollbackErrors.Add("delete-nm:$($_.Exception.Message)") }
                if ($nmSwapped) {
                    try {
                        if ([IO.Directory]::Exists($nmBakDir)) { [IO.Directory]::Move($nmBakDir, $destNm) }
                        else { $rollbackErrors.Add('missing-nm-bak') }
                    } catch { $rollbackErrors.Add("restore-nm:$($_.Exception.Message)") }
                }
            }
            if ($rollbackErrors.Count -gt 0) {
                $inPlaceRollbackIncomplete = $true
                throw ("PLUGIN_INPLACE_SYNC_ROLLBACK_INCOMPLETE:{0};rollbackErrors={1}" -f $syncErr.Exception.Message, ($rollbackErrors -join '|'))
            }
            throw ("PLUGIN_INPLACE_SYNC_ROLLED_BACK:{0}" -f $syncErr.Exception.Message)
        }
    }
    if ($movedBackup -and [IO.Directory]::Exists($backupDir)) {
        try {
            Assert-OwnedInstallerRun
            Remove-Item -LiteralPath $backupDir -Recurse -Force -ErrorAction Stop
        } catch {
            Write-Warning ("Could not remove backup directory {0}: {1}" -f $backupDir, $_.Exception.Message)
        }
    }
    if ([IO.Directory]::Exists($runDir)) {
        try {
            Assert-OwnedInstallerRun
            Remove-Item -LiteralPath $runDir -Recurse -Force -ErrorAction Stop
        } catch {
            Write-Warning ("Could not remove run directory {0}: {1}" -f $runDir, $_.Exception.Message)
        }
    }
} catch {
    $installFailure = $_
    $rollbackFailed = [bool]$inPlaceRollbackIncomplete
    if ($movedBackup) {
        if (-not [IO.Directory]::Exists($backupDir)) {
            $rollbackFailed = $true
            Write-Warning ("Rollback backup directory missing: '{0}'. Manual recovery required; run directory '{1}' was preserved." -f $backupDir, $runDir)
        } else {
            try {
                Assert-OwnedInstallerRun
                if ([IO.Directory]::Exists($pluginDirFull)) {
                    $failedDir = Join-Path $runDir 'failed'
                    if (-not [IO.Directory]::Exists($failedDir)) {
                        try {
                            Move-DirectoryWithRetry -SourcePath $pluginDirFull -DestPath $failedDir
                        } catch {
                            Remove-Item -LiteralPath $pluginDirFull -Recurse -Force -ErrorAction Stop
                        }
                    } else {
                        Remove-Item -LiteralPath $pluginDirFull -Recurse -Force -ErrorAction Stop
                    }
                }
                Move-DirectoryWithRetry -SourcePath $backupDir -DestPath $pluginDirFull
            } catch {
                $rollbackFailed = $true
                Write-Warning ("Rollback restore failed: {0}. Manual recovery required: restore backup directory '{1}' to '{2}'; run directory '{3}' was preserved." -f $_.Exception.Message, $backupDir, $pluginDirFull, $runDir)
            }
        }
    } elseif ($usedInPlaceFallback -and $installFailure.Exception.Message -notmatch '^PLUGIN_INPLACE_SYNC_ROLLED_BACK:') {
        $rollbackFailed = $true
        Write-Warning ("In-place sync rollback incomplete or post-swap failure; preserving run directory '{0}' (including inplace-bak) for manual recovery." -f $runDir)
    }
    if (-not $rollbackFailed -and [IO.Directory]::Exists($runDir)) {
        try {
            Assert-OwnedInstallerRun
            Remove-Item -LiteralPath $runDir -Recurse -Force -ErrorAction SilentlyContinue
        } catch {
            Write-Warning ("Could not remove run directory {0}: {1}" -f $runDir, $_.Exception.Message)
        }
    }
    throw $installFailure
} finally {
    if ($null -ne $installerMutex) {
        if ($installerMutexAcquired) {
            try { $installerMutex.ReleaseMutex() } catch {}
        }
        $installerMutex.Dispose()
    }
}

Write-Output ("DF_CONTROL_CENTER_DEPLOYED: {0}" -f $pluginDirFull)
if ($RegisterFleetClients) {
    $fleetScript = Join-Path $pluginDirFull 'scripts/install-fleet-mcp.mjs'
    if (Test-Path -LiteralPath $fleetScript -PathType Leaf) {
        $nodeCmd = Get-Command node -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($null -ne $nodeCmd) {
            $fleetDataDir = if ($env:DF_CONTROL_DATA_DIR) { $env:DF_CONTROL_DATA_DIR } else { Join-Path $HOME '.gemini/antigravity/plugin_data/df-control-center' }
            $fleetOut = & $nodeCmd.Source $fleetScript --apply --plugin-root $pluginDirFull --v2-root $repoRoot --data-dir $fleetDataDir
            if ($LASTEXITCODE -ne 0) {
                Write-Warning ("FLEET_MCP_INSTALL_PARTIAL: exit={0}" -f $LASTEXITCODE)
            }
            Write-Output ($fleetOut -join "`n")
        }
    }
}
