#Requires -Version 7.6
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$TelemetryPath,
    [Parameter(Mandatory)][ValidatePattern('\A[a-zA-Z0-9_.-]+/[a-zA-Z0-9_.-]+\z')][string]$Repository,
    [Parameter(Mandatory)][ValidatePattern('\A[a-z0-9][a-z0-9-]{0,63}\z')][string]$ProjectId,
    [string]$WorkflowFile = 'quality-gate.yml',
    [ValidateRange(10, 500)][int]$MaxRuns = 100,
    [switch]$Apply
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot 'lib/ProjectVelocity.psm1')

function Read-TelemetryInstant($Value) {
    $instant = [DateTimeOffset]::MinValue
    if ($Value -isnot [string] -or $Value -cnotmatch '\A\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,7})?(?:Z|[+-]\d{2}:\d{2})\z' -or
        ![DateTimeOffset]::TryParse($Value, [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::None, [ref]$instant)) {
        throw 'CI_TELEMETRY_INVALID_TIMESTAMP'
    }
    return $instant.ToUniversalTime()
}

function Assert-TelemetryParentChain([string]$FullPath) {
    $parentPath = Split-Path -Path $FullPath -Parent
    if ([string]::IsNullOrWhiteSpace($parentPath) -or !(Test-Path -LiteralPath $parentPath)) {
        throw 'CI_TELEMETRY_PARENT_MISSING'
    }
    $cursor = Get-Item -LiteralPath $parentPath -Force
    if (!$cursor.PSIsContainer) { throw 'CI_TELEMETRY_INVALID_PARENT' }
    while ($null -ne $cursor) {
        if ($cursor.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'CI_TELEMETRY_REPARSE_POINT' }
        $cursor = $cursor.Parent
    }
}

if ($TelemetryPath -match '^[\\/]{2}') { throw 'CI_TELEMETRY_UNC_FORBIDDEN' }
$fullPath = [IO.Path]::GetFullPath($TelemetryPath)
if ($fullPath -notmatch '^[A-Za-z]:[\\/]') { throw 'CI_TELEMETRY_LOCAL_DRIVE_REQUIRED' }
Assert-TelemetryParentChain $fullPath

$targetExists = Test-Path -LiteralPath $fullPath
if ($targetExists) {
    $resolved = Get-Item -LiteralPath $fullPath -Force
    if ($resolved.PSIsContainer -or ($resolved.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw 'CI_TELEMETRY_INVALID_FILE'
    }
}

$pullsOutput = & gh api --method GET --paginate --slurp "repos/$Repository/pulls?state=closed&base=main&per_page=100"
if ($LASTEXITCODE -ne 0) { throw 'CI_TELEMETRY_PULLS_FETCH_FAILED' }
$pullPages = ConvertFrom-Json -InputObject ($pullsOutput -join "`n") -AsHashtable -DateKind String -NoEnumerate
if ($pullPages -isnot [array]) { throw 'CI_TELEMETRY_INVALID_PULL_PAGES' }

$seenPulls = [Collections.Generic.HashSet[long]]::new()
$pulls = [Collections.Generic.List[hashtable]]::new()
foreach ($page in $pullPages) {
    if ($page -isnot [array]) { throw 'CI_TELEMETRY_INVALID_PULL_PAGE' }
    foreach ($pull in $page) {
        if ($pull -isnot [Collections.IDictionary] -or ($pull['number'] -isnot [long] -and $pull['number'] -isnot [int]) -or
            [long]$pull['number'] -le 0 -or !$seenPulls.Add([long]$pull['number'])) {
            continue
        }
        $created = Read-TelemetryInstant $pull['created_at']
        $merged = if ($null -ne $pull['merged_at']) { Read-TelemetryInstant $pull['merged_at'] } else { $null }
        $taskId = $null
        if ($pull['head'] -is [Collections.IDictionary] -and $pull['head']['ref'] -is [string] -and
            $pull['head']['ref'] -cmatch '\Atask/(?<task>T-[0-9]{3,})(?:-|$)') {
            $taskId = $Matches.task
        } elseif ($pull['title'] -is [string] -and $pull['title'] -cmatch '\b(?<task>T-[0-9]{3,})\b') {
            $taskId = $Matches.task
        }
        $pulls.Add(@{
            number = [int]$pull['number']
            taskId = $taskId
            createdAt = $created.ToString('o')
            mergedAt = $(if ($null -ne $merged) { $merged.ToString('o') } else { $null })
        })
    }
}

$pageCount = [int][Math]::Ceiling($MaxRuns / 100.0)
$seenRuns = [Collections.Generic.HashSet[long]]::new()
$runs = [Collections.Generic.List[hashtable]]::new()
for ($pageNum = 1; $pageNum -le $pageCount -and $runs.Count -lt $MaxRuns; $pageNum++) {
    $encodedWf = [Uri]::EscapeDataString($WorkflowFile)
    $runOut = & gh api --method GET "repos/$Repository/actions/workflows/$encodedWf/runs?per_page=100&page=$pageNum"
    if ($LASTEXITCODE -ne 0) { throw 'CI_TELEMETRY_RUNS_FETCH_FAILED' }
    $runDoc = ConvertFrom-Json -InputObject ($runOut -join "`n") -AsHashtable -DateKind String -NoEnumerate
    if ($runDoc -isnot [Collections.IDictionary] -or $runDoc['workflow_runs'] -isnot [array]) {
        throw 'CI_TELEMETRY_INVALID_RUN_RESPONSE'
    }
    if ($runDoc['workflow_runs'].Count -eq 0) { break }
    foreach ($run in $runDoc['workflow_runs']) {
        if ($runs.Count -ge $MaxRuns) { break }
        if ($run -isnot [Collections.IDictionary] -or ($run['id'] -isnot [long] -and $run['id'] -isnot [int]) -or
            !$seenRuns.Add([long]$run['id'])) {
            continue
        }
        $created = Read-TelemetryInstant $run['created_at']
        $started = if ($run.Contains('run_started_at') -and -not [string]::IsNullOrWhiteSpace([string]$run['run_started_at'])) {
            Read-TelemetryInstant $run['run_started_at']
        } else { $created }
        $updated = Read-TelemetryInstant $run['updated_at']
        $dur = [Math]::Round([Math]::Max(0.0, ($updated - $started).TotalSeconds), 1)
        $sha = if ($run['head_sha'] -is [string] -and $run['head_sha'] -cmatch '\A[0-9a-f]{40}\z') {
            $run['head_sha']
        } else { $null }
        $prNums = @()
        if ($run['pull_requests'] -is [array]) {
            $prNums = @(foreach ($pr in $run['pull_requests']) {
                if ($pr -is [Collections.IDictionary] -and ($pr['number'] -is [long] -or $pr['number'] -is [int]) -and [int]$pr['number'] -gt 0) {
                    [int]$pr['number']
                }
            })
        }
        $conclusion = if ($run['conclusion'] -is [string] -and $run['conclusion']) { $run['conclusion'] }
                      elseif ($run['status'] -is [string] -and $run['status']) { $run['status'] }
                      else { 'unknown' }
        $runs.Add(@{
            id = [long]$run['id']
            name = [string]$run['name']
            conclusion = $conclusion
            createdAt = $created.ToString('o')
            updatedAt = $updated.ToString('o')
            durationSeconds = $dur
            headSha = $sha
            pullNumbers = $prNums
        })
    }
}

$syncedAt = [DateTimeOffset]::UtcNow.ToString('o')
$document = [ordered]@{
    schemaVersion = 1
    projectId = $ProjectId
    repository = $Repository
    workflowFile = $WorkflowFile
    syncedAt = $syncedAt
    pulls = @($pulls | Sort-Object { $_.number })
    workflowRuns = @($runs | Sort-Object { $_.createdAt } -Descending)
}

$published = $false
if ($Apply) {
    $pathKey = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData(
        [Text.Encoding]::UTF8.GetBytes($fullPath.ToUpperInvariant())))
    $writer = [Threading.Mutex]::new($false, "Local\V2CiTelemetry-$pathKey")
    $locked = $false
    try {
        try { $locked = $writer.WaitOne(0) }
        catch [Threading.AbandonedMutexException] { $locked = $true }
        if (!$locked) { throw 'CI_TELEMETRY_WRITER_BUSY' }
        Assert-TelemetryParentChain $fullPath
        $parentDir = Split-Path -Path $fullPath -Parent
        $temporary = Join-Path $parentDir ('.ci-telemetry-' + [guid]::NewGuid().ToString('N'))
        try {
            $json = ($document | ConvertTo-Json -Depth 12) + [char]10
            [IO.File]::WriteAllText($temporary, $json, [Text.UTF8Encoding]::new($false, $true))
            $null = Read-ProjectCiTelemetry -Path $temporary -ProjectId $ProjectId
            if (Test-Path -LiteralPath $fullPath) {
                $target = Get-Item -LiteralPath $fullPath -Force
                if ($target.PSIsContainer -or ($target.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
                    throw 'CI_TELEMETRY_INVALID_FILE'
                }
                [IO.File]::Replace($temporary, $fullPath, [NullString]::Value)
            } else {
                [IO.File]::Move($temporary, $fullPath)
            }
            $published = $true
        } finally {
            if (Test-Path -LiteralPath $temporary) { [IO.File]::Delete($temporary) }
        }
    } finally {
        if ($locked) { $writer.ReleaseMutex() }
        $writer.Dispose()
    }
}

[ordered]@{
    projectId = $ProjectId
    repository = $Repository
    workflowFile = $WorkflowFile
    published = $published
    syncedAt = $syncedAt
    pullsCount = $pulls.Count
    workflowRunsCount = $runs.Count
} | ConvertTo-Json -Depth 4 -Compress
