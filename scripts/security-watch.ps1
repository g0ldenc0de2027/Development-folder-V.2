#Requires -Version 7.6
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Root,
    [string]$ApproveProjectPath,
    [string]$RevokeProjectPath,
    [string]$BaselineReportPath,
    [string]$ReportDir,
    [switch]$DryRun,
    [switch]$Json,
    [ValidateRange(1, 86400)][int]$CommandTimeoutSeconds = 300,
    [ValidateRange(1, 604500)][int]$OverallTimeoutSeconds = 1800
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$utf8 = [Text.UTF8Encoding]::new($false)

$rootFull = [IO.Path]::GetFullPath((Resolve-Path -LiteralPath $Root -ErrorAction Stop).ProviderPath).TrimEnd('\', '/')
if ([string]::IsNullOrWhiteSpace($ReportDir)) {
    $ReportDir = Join-Path $rootFull '!_Security_Reports'
}
$reportDirFull = [IO.Path]::GetFullPath($ReportDir)
$registryPath = Join-Path $reportDirFull 'approved-projects.json'

function Assert-NoReparseAncestors([string]$TargetPath, [string]$StopAt) {
    $full = [IO.Path]::GetFullPath($TargetPath)
    $pathRoot = [IO.Path]::GetPathRoot($full)
    if ([string]::IsNullOrWhiteSpace($pathRoot)) { throw "WATCH_PATH_INVALID:$full" }
    $cursor = $pathRoot
    foreach ($part in @($full.Substring($pathRoot.Length) -split '[\\/]')) {
        if ([string]::IsNullOrWhiteSpace($part)) { continue }
        $cursor = Join-Path $cursor $part
        $item = Get-Item -LiteralPath $cursor -Force -ErrorAction SilentlyContinue
        if ($null -eq $item) { break }
        if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
            throw "WATCH_REPARSE_FORBIDDEN:$cursor"
        }
        if ($StopAt -and [string]::Equals($cursor.TrimEnd('\', '/'), $StopAt.TrimEnd('\', '/'), [StringComparison]::OrdinalIgnoreCase)) {
            continue
        }
    }
}

function Get-CanonicalPathHash([string]$Path) {
    $canonical = [IO.Path]::GetFullPath($Path).TrimEnd('\', '/').ToUpperInvariant()
    [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($utf8.GetBytes($canonical))).ToLowerInvariant()
}

function Get-NormalizedFileHash([string]$Path) {
    $text = [IO.File]::ReadAllText($Path, $utf8).Replace("`r`n", "`n").Replace("`r", "`n")
    [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($utf8.GetBytes($text))).ToLowerInvariant()
}

function Read-ApprovalRegistry {
    Assert-NoReparseAncestors -TargetPath $reportDirFull -StopAt $rootFull
    if (Test-Path -LiteralPath $registryPath -PathType Leaf) {
        $regItem = Get-Item -LiteralPath $registryPath -Force
        if (($regItem.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
            throw 'WATCH_REGISTRY_REPARSE_FORBIDDEN'
        }
        $reg = [IO.File]::ReadAllText($registryPath, $utf8) | ConvertFrom-Json -ErrorAction Stop
        if ($reg.schema_version -ne 1 -or $reg.projects -isnot [array]) {
            throw 'WATCH_REGISTRY_INVALID_SCHEMA'
        }
        $seen = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
        foreach ($entry in $reg.projects) {
            $parsedId = [guid]::Empty
            if ($entry.path_sha256 -isnot [string] -or $entry.path_sha256 -cnotmatch '^[a-f0-9]{64}$' -or
                $entry.config_sha256 -isnot [string] -or $entry.config_sha256 -cnotmatch '^[a-f0-9]{64}$' -or
                -not [guid]::TryParse([string]$entry.project_id, [ref]$parsedId) -or
                -not $seen.Add($entry.path_sha256)) {
                throw 'WATCH_REGISTRY_CORRUPT_ENTRY'
            }
        }
        return $reg
    }
    return [pscustomobject]@{ schema_version = 1; projects = @() }
}

function Save-ApprovalRegistry($Registry) {
    Assert-NoReparseAncestors -TargetPath $reportDirFull -StopAt $rootFull
    [void][IO.Directory]::CreateDirectory($reportDirFull)
    $tmp = Join-Path $reportDirFull ('.approved-projects-' + [guid]::NewGuid().ToString('N') + '.tmp')
    try {
        [IO.File]::WriteAllText($tmp, (($Registry | ConvertTo-Json -Depth 5).Replace("`r`n", "`n") + "`n"), $utf8)
        [IO.File]::Move($tmp, $registryPath, $true)
    } finally {
        if (Test-Path -LiteralPath $tmp -PathType Leaf) { Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue }
    }
}

function Resolve-ProjectMetadata([string]$ProjectDir) {
    $metaPath = $null
    foreach ($candidate in @('.df-project.json', '.etalon.json')) {
        $p = Join-Path $ProjectDir $candidate
        if (Test-Path -LiteralPath $p -PathType Leaf) { $metaPath = $p; break }
    }
    if (-not $metaPath) { return $null }

    $cfgPath = $null
    foreach ($candidate in @('config/quality.json', 'config/project.json')) {
        $p = Join-Path $ProjectDir $candidate
        if (Test-Path -LiteralPath $p -PathType Leaf) { $cfgPath = $p; break }
    }
    if (-not $cfgPath) { return $null }

    Assert-NoReparseAncestors -TargetPath $metaPath -StopAt $rootFull
    Assert-NoReparseAncestors -TargetPath $cfgPath -StopAt $rootFull
    $meta = [IO.File]::ReadAllText($metaPath, $utf8) | ConvertFrom-Json -ErrorAction Stop
    $rawId = if ($meta.PSObject.Properties['project_id'] -and $meta.project_id) { [string]$meta.project_id } elseif ($meta.PSObject.Properties['projectId'] -and $meta.projectId) { [string]$meta.projectId } else { '' }
    $parsedId = [guid]::Empty
    if (-not [guid]::TryParse($rawId, [ref]$parsedId)) {
        throw "WATCH_PROJECT_ID_INVALID:$ProjectDir"
    }
    $null = [IO.File]::ReadAllText($cfgPath, $utf8) | ConvertFrom-Json -ErrorAction Stop
    return [pscustomobject]@{
        Path       = [IO.Path]::GetFullPath($ProjectDir)
        PathHash   = Get-CanonicalPathHash -Path $ProjectDir
        ProjectId  = $parsedId.ToString()
        ConfigPath = $cfgPath
        ConfigHash = Get-NormalizedFileHash -Path $cfgPath
    }
}

function Compare-SecurityWatchBaseline {
    param(
        [Parameter(Mandatory)][string]$BaselinePath,
        [Parameter(Mandatory)][AllowEmptyCollection()][array]$CurrentResults
    )
    if (-not (Test-Path -LiteralPath $BaselinePath -PathType Leaf)) {
        throw "WATCH_BASELINE_MISSING:$BaselinePath"
    }
    $base = [IO.File]::ReadAllText($BaselinePath, $utf8) | ConvertFrom-Json -ErrorAction Stop
    $baseMap = @{}
    foreach ($item in @($base.projects)) {
        $baseMap[[string]$item.label] = [string]$item.state
    }
    $curMap = @{}
    foreach ($item in $CurrentResults) {
        $curMap[[string]$item.label] = [string]$item.state
    }
    $newlyDegraded = [Collections.Generic.List[string]]::new()
    $newlyUnapproved = [Collections.Generic.List[string]]::new()
    $newlyMissing = [Collections.Generic.List[string]]::new()
    $recovered = [Collections.Generic.List[string]]::new()
    $greenStates = @('green', 'approved_dry_run')

    foreach ($label in ($curMap.Keys | Sort-Object)) {
        $curState = $curMap[$label]
        $prevState = if ($baseMap.ContainsKey($label)) { $baseMap[$label] } else { $null }
        if ($prevState -in $greenStates -and $curState -notin $greenStates) {
            if ($curState -ceq 'unapproved') { $newlyUnapproved.Add($label) }
            else { $newlyDegraded.Add($label) }
        } elseif ($prevState -and $prevState -notin $greenStates -and $curState -in $greenStates) {
            $recovered.Add($label)
        }
    }
    foreach ($label in ($baseMap.Keys | Sort-Object)) {
        if (-not $curMap.ContainsKey($label) -and $baseMap[$label] -in $greenStates) {
            $newlyMissing.Add($label)
        }
    }
    return [ordered]@{
        newlyDegraded   = @($newlyDegraded)
        newlyUnapproved = @($newlyUnapproved)
        newlyMissing    = @($newlyMissing)
        recovered       = @($recovered)
        hasDrift        = ($newlyDegraded.Count -gt 0 -or $newlyUnapproved.Count -gt 0 -or $newlyMissing.Count -gt 0)
    }
}

Assert-NoReparseAncestors -TargetPath $rootFull -StopAt $null

if ($ApproveProjectPath -or $RevokeProjectPath) {
    if ($ApproveProjectPath -and $RevokeProjectPath) {
        throw 'WATCH_CONFLICTING_ACTIONS'
    }
    if ($DryRun) {
        throw 'WATCH_DRYRUN_WITH_REGISTRY_MUTATION_FORBIDDEN'
    }
    Assert-NoReparseAncestors -TargetPath $reportDirFull -StopAt $rootFull
    [void][IO.Directory]::CreateDirectory($reportDirFull)
    $lockPath = Join-Path $reportDirFull '.approved-projects.lock'
    $regLock = $null
    try {
        $regLock = [IO.File]::Open($lockPath, [IO.FileMode]::OpenOrCreate, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None)
        $registry = Read-ApprovalRegistry
        if ($ApproveProjectPath) {
            $targetFull = [IO.Path]::GetFullPath((Resolve-Path -LiteralPath $ApproveProjectPath -ErrorAction Stop).ProviderPath).TrimEnd('\', '/')
            $rootPrefix = $rootFull + [IO.Path]::DirectorySeparatorChar
            if (-not [string]::Equals($targetFull, $rootFull, [StringComparison]::OrdinalIgnoreCase) -and
                -not $targetFull.StartsWith($rootPrefix, [StringComparison]::OrdinalIgnoreCase)) {
                throw 'WATCH_APPROVE_OUTSIDE_ROOT'
            }
            $meta = Resolve-ProjectMetadata -ProjectDir $targetFull
            if ($null -eq $meta) { throw 'WATCH_PROJECT_METADATA_MISSING' }
            $kept = @($registry.projects | Where-Object { $_.path_sha256 -cne $meta.PathHash })
            $kept += [ordered]@{
                path_sha256   = $meta.PathHash
                project_id    = $meta.ProjectId
                config_sha256 = $meta.ConfigHash
                approved_at   = [DateTime]::UtcNow.ToString('o')
            }
            $registry.projects = @($kept | Sort-Object path_sha256)
            Save-ApprovalRegistry -Registry $registry
            $res = [ordered]@{ status = 'approved'; label = ('Project-' + $meta.PathHash.Substring(0, 16)); configSha256 = $meta.ConfigHash }
            if ($Json) { $res | ConvertTo-Json -Depth 4 } else { Write-Output "SECURITY-WATCH=APPROVED $($res.label)" }
            exit 0
        } else {
            $targetFull = [IO.Path]::GetFullPath((Resolve-Path -LiteralPath $RevokeProjectPath -ErrorAction Stop).ProviderPath)
            $pathHash = Get-CanonicalPathHash -Path $targetFull
            $before = @($registry.projects).Count
            $registry.projects = @($registry.projects | Where-Object { $_.path_sha256 -cne $pathHash })
            Save-ApprovalRegistry -Registry $registry
            $removed = $before - @($registry.projects).Count
            $res = [ordered]@{ status = 'revoked'; removed = $removed; label = ('Project-' + $pathHash.Substring(0, 16)) }
            if ($Json) { $res | ConvertTo-Json -Depth 4 } else { Write-Output "SECURITY-WATCH=REVOKED $($res.label) removed=$removed" }
            exit 0
        }
    } finally {
        if ($null -ne $regLock) { $regLock.Dispose() }
    }
}

$skipNames = @('.git', '$RECYCLE.BIN', 'System Volume Information', '!_Security_Reports', 'node_modules', '.worktrees', '.venv', 'temp')
$script:discoveryWarnings = 0
function Find-WatchProjects([string]$Dir, [int]$Depth) {
    if ((Test-Path -LiteralPath (Join-Path $Dir '.df-project.json') -PathType Leaf) -or
        (Test-Path -LiteralPath (Join-Path $Dir '.etalon.json') -PathType Leaf)) {
        return ,@($Dir)
    }
    if ($Depth -ge 3) { return ,@() }
    $found = @()
    $errs = @()
    $dirs = @(Get-ChildItem -LiteralPath $Dir -Directory -ErrorAction SilentlyContinue -ErrorVariable +errs)
    $script:discoveryWarnings += $errs.Count
    foreach ($d in $dirs) {
        if ($d.Name -in $skipNames) { continue }
        if ([string]::Equals($d.FullName.TrimEnd('\', '/'), $reportDirFull.TrimEnd('\', '/'), [StringComparison]::OrdinalIgnoreCase)) { continue }
        if (($d.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { continue }
        $found += Find-WatchProjects -Dir $d.FullName -Depth ($Depth + 1)
    }
    return ,$found
}

$registry = Read-ApprovalRegistry
$approvedByHash = @{}
foreach ($e in $registry.projects) { $approvedByHash[[string]$e.path_sha256] = $e }

$projects = @((Find-WatchProjects -Dir $rootFull -Depth 0) | ForEach-Object { $_ } | Sort-Object)
$results = [Collections.Generic.List[object]]::new()
$watchClock = [Diagnostics.Stopwatch]::StartNew()

foreach ($projDir in $projects) {
    $pathHash = Get-CanonicalPathHash -Path $projDir
    $label = 'Project-' + $pathHash.Substring(0, 16)
    if ($watchClock.Elapsed.TotalSeconds -ge $OverallTimeoutSeconds) {
        $results.Add([ordered]@{ label = $label; state = 'unchecked'; reason = 'OVERALL_TIMEOUT' })
        continue
    }
    try {
        $meta = Resolve-ProjectMetadata -ProjectDir $projDir
    } catch {
        $results.Add([ordered]@{ label = $label; state = 'invalid_metadata'; reason = 'METADATA_INVALID' })
        continue
    }
    if ($null -eq $meta) {
        $results.Add([ordered]@{ label = $label; state = 'invalid_metadata'; reason = 'CONFIG_MISSING' })
        continue
    }
    if (-not $approvedByHash.ContainsKey($meta.PathHash)) {
        $results.Add([ordered]@{ label = $label; state = 'unapproved'; reason = 'APPROVAL_REQUIRED' })
        continue
    }
    $entry = $approvedByHash[$meta.PathHash]
    if ([string]$entry.project_id -cne $meta.ProjectId) {
        $results.Add([ordered]@{ label = $label; state = 'config_drifted'; reason = 'PROJECT_ID_MISMATCH' })
        continue
    }
    if ([string]$entry.config_sha256 -cne $meta.ConfigHash) {
        $results.Add([ordered]@{ label = $label; state = 'config_drifted'; reason = 'CONFIG_SHA256_CHANGED' })
        continue
    }
    $state = if ($DryRun) { 'approved_dry_run' } else { 'unchecked_hash_only' }
    $reason = if ($DryRun) { 'APPROVAL_AND_HASH_VERIFIED_DRY_RUN' } else { 'APPROVAL_AND_HASH_VERIFIED_SCAN_NOT_EXECUTED' }
    $results.Add([ordered]@{ label = $label; state = $state; reason = $reason })
}

$drift = $null
if (-not [string]::IsNullOrWhiteSpace($BaselineReportPath)) {
    $drift = Compare-SecurityWatchBaseline -BaselinePath $BaselineReportPath -CurrentResults @($results)
}

$date = Get-Date -Format 'yyyy-MM-dd'
$reportMdPath = Join-Path $reportDirFull "$date.md"
$reportJsonPath = Join-Path $reportDirFull "$date.json"
$unscannedCount = @($results | Where-Object { $_.state -ceq 'unchecked_hash_only' }).Count
$attentionCount = @($results | Where-Object { $_.state -notin @('green', 'approved_dry_run') }).Count

Assert-NoReparseAncestors -TargetPath $reportDirFull -StopAt $rootFull
[void][IO.Directory]::CreateDirectory($reportDirFull)

$payload = [ordered]@{
    schema            = 'df-security-watch/v1'
    date              = $date
    dryRun            = [bool]$DryRun
    projectsCount     = $results.Count
    unscannedCount    = $unscannedCount
    attentionCount    = $attentionCount
    discoveryWarnings = $script:discoveryWarnings
    projects          = @($results)
    drift             = $drift
}

$tmpJson = Join-Path $reportDirFull ('.watch-json-' + [guid]::NewGuid().ToString('N') + '.tmp')
$tmpMd = Join-Path $reportDirFull ('.watch-md-' + [guid]::NewGuid().ToString('N') + '.tmp')
try {
    [IO.File]::WriteAllText($tmpJson, (($payload | ConvertTo-Json -Depth 6).Replace("`r`n", "`n") + "`n"), $utf8)
    [IO.File]::Move($tmpJson, $reportJsonPath, $true)
    $mdLines = @(
        "# Security Watch Report — $date",
        '',
        "Projects: $($results.Count), Attention: $attentionCount, Discovery warnings: $script:discoveryWarnings.",
        '',
        'Projects are identified by redacted SHA-256 prefix only. Raw command output is never included.',
        '',
        '| Project | State | Reason |',
        '|---|---|---|'
    )
    foreach ($r in $results) {
        $safeState = ([string]$r.state).Replace('|', '/')
        $safeReason = ([string]$r.reason).Replace('|', '/')
        $mdLines += "| $($r.label) | $safeState | $safeReason |"
    }
    if ($results.Count -eq 0) { $mdLines += ''; $mdLines += 'No projects discovered.' }
    [IO.File]::WriteAllText($tmpMd, ($mdLines -join "`n") + "`n", $utf8)
    [IO.File]::Move($tmpMd, $reportMdPath, $true)
} finally {
    if (Test-Path -LiteralPath $tmpJson -PathType Leaf) { Remove-Item -LiteralPath $tmpJson -Force -ErrorAction SilentlyContinue }
    if (Test-Path -LiteralPath $tmpMd -PathType Leaf) { Remove-Item -LiteralPath $tmpMd -Force -ErrorAction SilentlyContinue }
}

if ($Json) {
    $payload | ConvertTo-Json -Depth 6
} else {
    $tag = if ($results.Count -gt 0 -and $attentionCount -eq 0 -and $script:discoveryWarnings -eq 0 -and ($null -eq $drift -or -not $drift.hasDrift)) { 'PASS' } else { 'ATTENTION' }
    Write-Output "SECURITY-WATCH=$tag (projects=$($results.Count); attention=$attentionCount; discoveryWarnings=$script:discoveryWarnings; report=$reportMdPath)"
}

if ($results.Count -eq 0 -or $attentionCount -gt 0 -or $script:discoveryWarnings -gt 0 -or ($null -ne $drift -and $drift.hasDrift)) {
    exit 1
}
exit 0
