Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$script:GitWorklogCache = @{}

function Assert-VelocityPlainPath {
    param(
        [Parameter(Mandatory)][string]$Path,
        [bool]$Directory = $false
    )

    $cursor = Get-Item -LiteralPath $Path -Force -ErrorAction Stop
    if ($cursor.PSIsContainer -ne $Directory) { throw 'VELOCITY_WRONG_PATH_TYPE' }
    while ($null -ne $cursor) {
        if ($cursor.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'VELOCITY_REPARSE_POINT' }
        if ($cursor -is [IO.FileInfo]) { $cursor = $cursor.Directory }
        else { $cursor = $cursor.Parent }
    }
    return $cursor
}

function Read-VelocityStrictJson {
    param([Parameter(Mandatory)][string]$Path)

    $null = Assert-VelocityPlainPath -Path $Path -Directory $false
    $share = [IO.FileShare]::Read -bor [IO.FileShare]::Delete
    $stream = [IO.File]::Open($Path, [IO.FileMode]::Open, [IO.FileAccess]::Read, $share)
    try {
        if ($stream.Length -gt 4MB) { throw 'VELOCITY_FILE_TOO_LARGE' }
        $bytes = [byte[]]::new([int]$stream.Length)
        $stream.ReadExactly($bytes)
        if ($stream.ReadByte() -ne -1) { throw 'VELOCITY_FILE_CHANGED' }
    } finally {
        $stream.Dispose()
    }
    $utf8 = [Text.UTF8Encoding]::new($false, $true)
    $json = $utf8.GetString($bytes).TrimStart([char]0xFEFF)
    $options = [Text.Json.JsonDocumentOptions]::new()
    $options.AllowDuplicateProperties = $false
    $document = [Text.Json.JsonDocument]::Parse($json, $options)
    $document.Dispose()
    return (ConvertFrom-Json -InputObject $json -AsHashtable -DateKind String -Depth 24 -NoEnumerate)
}

function Read-VelocityInstant {
    param($Value)

    if ($Value -is [DateTimeOffset]) { return $Value.ToUniversalTime() }
    if ($Value -isnot [string]) { throw 'VELOCITY_INVALID_TIMESTAMP' }
    $instant = [DateTimeOffset]::MinValue
    if ($Value -cnotmatch '\A\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,7})?(?:Z|[+-]\d{2}:\d{2})\z' -or
        ![DateTimeOffset]::TryParse($Value, [Globalization.CultureInfo]::InvariantCulture,
            [Globalization.DateTimeStyles]::None, [ref]$instant)) {
        throw 'VELOCITY_INVALID_TIMESTAMP'
    }
    return $instant.ToUniversalTime()
}

function Get-TaskSizeBucket {
    param(
        [int]$Added = 0,
        [int]$Deleted = 0,
        [int]$Files = 0
    )

    $loc = [Math]::Max(0, $Added) + [Math]::Max(0, $Deleted)
    $fileCount = [Math]::Max(0, $Files)
    if ($loc -le 50 -and $fileCount -le 3) { return 'S' }
    if ($loc -le 250 -and $fileCount -le 8) { return 'M' }
    if ($loc -le 800 -and $fileCount -le 15) { return 'L' }
    return 'XL'
}

function Test-VelocityDocPath {
    param([string]$RelativePath)

    $norm = $RelativePath.Replace('\', '/').Trim()
    if ($norm -imatch '^(?:docs|tasks|spec|plans|notes)/' -or $norm -imatch '\.(?:md|txt)$') { return $true }
    return $false
}

function Test-VelocityCodePath {
    param([string]$RelativePath)

    $norm = $RelativePath.Replace('\', '/').Trim()
    if ($norm -imatch '^(?:scripts|tests|src|hooks|\.githooks|\.github)/' -or
        $norm -imatch '\.(?:ps1|psm1|psd1|html|css|js|ts|jsx|tsx|py|go|rs|cs|java|kt|sh|yml|yaml|json)$') {
        return $true
    }
    return $false
}

function Get-TaskCategory {
    param(
        [string]$Subject = '',
        [string[]]$Paths = @()
    )

    $normalized = @($Paths | Where-Object { $_ } | ForEach-Object { $_.Replace('\', '/') })
    if ($normalized.Count -gt 0) {
        if ($normalized | Where-Object { $_ -imatch '(?:^|/)(?:\.githooks|hooks)/|GitIdentity|verify-task-scope|verify-git-identity|policy-lock|verify-git-hook-context' }) {
            return 'security/hooks'
        }
        if ($normalized | Where-Object { $_ -imatch '(?:^|/)\.github/workflows/|quality-gate' }) {
            return 'ci'
        }
        if ($normalized | Where-Object { $_ -imatch 'project-viewer|ProjectPeriod|ProjectVelocity|ProjectRemainingWork|ProjectForecast|ProjectCost|ProjectCbrFx|ProjectProgress|ProjectDecision' }) {
            return 'viewer'
        }
        $nonDoc = @($normalized | Where-Object { !(Test-VelocityDocPath $_) })
        if ($nonDoc.Count -eq 0) {
            return 'docs/tasks'
        }
    }

    if ($Subject -match '^\s*(?<prefix>[a-zA-Z]+)(?:\([^)]+\))?!?:') {
        switch ($Matches['prefix'].ToLowerInvariant()) {
            'fix' { return 'fix' }
            'feat' { return 'feat' }
            'docs' { return 'docs/tasks' }
            'ci' { return 'ci' }
            'security' { return 'security/hooks' }
        }
    }
    return 'other'
}

function Get-Percentile {
    param(
        [AllowEmptyCollection()][double[]]$Values = @(),
        [ValidateRange(0, 100)][double]$Percentile = 50
    )

    if (!$Values -or $Values.Count -eq 0) { return $null }
    $sorted = @($Values | Sort-Object)
    if ($sorted.Count -eq 1) { return [Math]::Round([double]$sorted[0], 1) }
    $rank = ($Percentile / 100.0) * ($sorted.Count - 1)
    $low = [int][Math]::Floor($rank)
    $high = [int][Math]::Ceiling($rank)
    if ($low -eq $high) { return [Math]::Round([double]$sorted[$low], 1) }
    $fraction = $rank - $low
    $value = $sorted[$low] + ($sorted[$high] - $sorted[$low]) * $fraction
    return [Math]::Round($value, 1)
}

function Merge-VelocityIntervals {
    param([AllowEmptyCollection()][object[]]$Intervals = @())

    $valid = @(foreach ($item in $Intervals) {
        if ($null -eq $item) { continue }
        $s = if ($item -is [Collections.IDictionary]) { $item['startUtc'] } else { $item.startUtc }
        $e = if ($item -is [Collections.IDictionary]) { $item['endUtc'] } else { $item.endUtc }
        if ($s -isnot [DateTimeOffset] -or $e -isnot [DateTimeOffset] -or $s -ge $e) { continue }
        @{ startUtc = $s.ToUniversalTime(); endUtc = $e.ToUniversalTime() }
    })
    if ($valid.Count -eq 0) { return @() }
    $sorted = @($valid | Sort-Object { $_.startUtc }, { $_.endUtc })
    $merged = [Collections.Generic.List[hashtable]]::new()
    $current = @{ startUtc = $sorted[0].startUtc; endUtc = $sorted[0].endUtc }
    for ($i = 1; $i -lt $sorted.Count; $i++) {
        $next = $sorted[$i]
        if ($next.startUtc -le $current.endUtc) {
            if ($next.endUtc -gt $current.endUtc) { $current.endUtc = $next.endUtc }
        } else {
            $merged.Add($current)
            $current = @{ startUtc = $next.startUtc; endUtc = $next.endUtc }
        }
    }
    $merged.Add($current)
    return @($merged.ToArray())
}

function Measure-WorkSessions {
    param(
        [AllowEmptyCollection()][DateTimeOffset[]]$TimestampsUtc = @(),
        [ValidateRange(15, 120)][int]$GapMinutes = 35,
        [ValidateRange(0, 60)][int]$StartPadMinutes = 15,
        [AllowEmptyCollection()][object[]]$ExplicitIntervals = @()
    )

    $explicit = @(Merge-VelocityIntervals -Intervals $ExplicitIntervals)
    $exactMinutes = 0.0
    $sessionList = [Collections.Generic.List[hashtable]]::new()
    foreach ($interval in $explicit) {
        $minutes = ($interval.endUtc - $interval.startUtc).TotalMinutes
        $exactMinutes += $minutes
        $sessionList.Add(@{
            startUtc = $interval.startUtc
            endUtc = $interval.endUtc
            durationMinutes = [Math]::Round($minutes, 1)
            source = 'exact'
        })
    }

    $uncovered = @(foreach ($ts in ($TimestampsUtc | ForEach-Object { $_.ToUniversalTime() } | Sort-Object)) {
        $covered = $false
        foreach ($interval in $explicit) {
            if ($ts -ge $interval.startUtc -and $ts -le $interval.endUtc) {
                $covered = $true
                break
            }
        }
        if (!$covered) { $ts }
    })

    $estimatedMinutes = 0.0
    $estimatedCount = 0
    if ($uncovered.Count -gt 0) {
        $gapSpan = [TimeSpan]::FromMinutes($GapMinutes)
        $padSpan = [TimeSpan]::FromMinutes($StartPadMinutes)
        $clusterStart = $uncovered[0]
        $clusterLast = $uncovered[0]
        $eventCount = 1

        $estState = @{ total = 0.0 }
        $flushCluster = {
            param($s, $e, $cnt, $state, $list)
            $dur = [Math]::Max([double]$StartPadMinutes, ($e - $s).TotalMinutes + $StartPadMinutes)
            $state.total += $dur
            $list.Add(@{
                startUtc = $s.Subtract($padSpan)
                endUtc = $e
                durationMinutes = [Math]::Round($dur, 1)
                eventCount = $cnt
                source = 'estimated'
            })
        }

        for ($i = 1; $i -lt $uncovered.Count; $i++) {
            $cur = $uncovered[$i]
            if (($cur - $clusterLast) -le $gapSpan) {
                $clusterLast = $cur
                $eventCount++
            } else {
                & $flushCluster $clusterStart $clusterLast $eventCount $estState $sessionList
                $estimatedCount++
                $clusterStart = $cur
                $clusterLast = $cur
                $eventCount = 1
            }
        }
        & $flushCluster $clusterStart $clusterLast $eventCount $estState $sessionList
        $estimatedCount++
        $estimatedMinutes = $estState.total
    }

    $totalMinutes = [Math]::Round($exactMinutes + $estimatedMinutes, 1)
    $status = if ($explicit.Count -gt 0 -and $estimatedCount -eq 0) { 'exact' }
              elseif ($explicit.Count -gt 0 -and $estimatedCount -gt 0) { 'partial' }
              elseif ($estimatedCount -gt 0) { 'estimated' }
              else { 'unavailable' }

    return @{
        status = $status
        activeMinutes = $totalMinutes
        activeHours = [Math]::Round($totalMinutes / 60.0, 2)
        sessionCount = $sessionList.Count
        sessions = @($sessionList | Sort-Object { $_.startUtc })
    }
}

function Invoke-GitUtf8Lines {
    param(
        [Parameter(Mandatory)][string]$RepositoryRoot,
        [Parameter(Mandatory)][string[]]$Arguments
    )

    $psi = [Diagnostics.ProcessStartInfo]::new('git')
    $psi.UseShellExecute = $false
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.StandardOutputEncoding = [Text.UTF8Encoding]::new($false)
    $psi.StandardErrorEncoding = [Text.UTF8Encoding]::new($false)
    foreach ($envKey in @($psi.Environment.Keys)) {
        if ($envKey -like 'GIT_*') { [void]$psi.Environment.Remove($envKey) }
    }
    foreach ($arg in @('-c', 'core.quotepath=false', '--no-pager', '--no-replace-objects', '-C', $RepositoryRoot) + $Arguments) {
        $psi.ArgumentList.Add($arg)
    }
    $proc = [Diagnostics.Process]::Start($psi)
    try {
        $outTask = $proc.StandardOutput.ReadToEndAsync()
        $errTask = $proc.StandardError.ReadToEndAsync()
        if (!$proc.WaitForExit(30000)) {
            try { if (!$proc.HasExited) { $proc.Kill($true) } } catch {}
            try { $null = [Threading.Tasks.Task]::WaitAll(@($outTask, $errTask), 2000) } catch {}
            throw 'GIT_LOG_TIMEOUT'
        }
        $stdout = $outTask.GetAwaiter().GetResult()
        $stderr = $errTask.GetAwaiter().GetResult()
        return @{
            exitCode = $proc.ExitCode
            stdout = $stdout
            stderr = $stderr
        }
    } finally {
        $proc.Dispose()
    }
}

function ConvertFrom-GitNumstatLog {
    param([string]$Text)

    $commits = [Collections.Generic.List[hashtable]]::new()
    $current = $null
    $sep = [char]0x1f
    $tab = [char]0x09

    $finalizeCommit = {
        param($item)
        if ($null -eq $item) { return }
        $paths = @($item.paths.ToArray())
        $taskId = $null
        if ($item.subject -match '\b(T-[0-9]{3,})\b') { $taskId = $Matches[1] }
        $prNumber = $null
        if ($item.subject -match '\(#([1-9][0-9]*)\)\s*$') { $prNumber = [int]$Matches[1] }
        $commits.Add(@{
            sha = $item.sha
            shortSha = $item.sha.Substring(0, 7)
            authoredAt = $item.authoredAt
            committedAt = $item.committedAt
            subject = $item.subject
            taskId = $taskId
            prNumber = $prNumber
            files = $item.files
            added = $item.added
            deleted = $item.deleted
            codeFiles = $item.codeFiles
            codeAdded = $item.codeAdded
            codeDeleted = $item.codeDeleted
            docsFiles = $item.docsFiles
            docsAdded = $item.docsAdded
            docsDeleted = $item.docsDeleted
            size = Get-TaskSizeBucket -Added $item.added -Deleted $item.deleted -Files $item.files
            category = Get-TaskCategory -Subject $item.subject -Paths $paths
            paths = $paths
        })
    }

    foreach ($rawLine in ($Text -split "`r?`n")) {
        if ([string]::IsNullOrWhiteSpace($rawLine)) { continue }
        if ($rawLine.StartsWith("COMMIT$sep", [StringComparison]::Ordinal)) {
            & $finalizeCommit $current
            $parts = $rawLine.Split($sep, 5)
            if ($parts.Count -lt 5 -or $parts[1] -cnotmatch '\A[0-9a-f]{40}\z') {
                $current = $null
                continue
            }
            $authored = [DateTimeOffset]::Parse($parts[2], [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::None).ToUniversalTime()
            $committed = [DateTimeOffset]::Parse($parts[3], [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::None).ToUniversalTime()
            $current = @{
                sha = $parts[1]
                authoredAt = $authored
                committedAt = $committed
                subject = $parts[4]
                files = 0
                added = 0
                deleted = 0
                codeFiles = 0
                codeAdded = 0
                codeDeleted = 0
                docsFiles = 0
                docsAdded = 0
                docsDeleted = 0
                paths = [Collections.Generic.List[string]]::new()
            }
            continue
        }
        if ($null -eq $current) { continue }
        $cols = $rawLine.Split($tab, 3)
        if ($cols.Count -ne 3) { continue }
        $add = 0
        $del = 0
        if ($cols[0] -cne '-') { [void][int]::TryParse($cols[0], [ref]$add) }
        if ($cols[1] -cne '-') { [void][int]::TryParse($cols[1], [ref]$del) }
        $filePath = $cols[2]
        $current.files++
        $current.added += $add
        $current.deleted += $del
        $current.paths.Add($filePath)
        if (Test-VelocityDocPath $filePath) {
            $current.docsFiles++
            $current.docsAdded += $add
            $current.docsDeleted += $del
        } elseif (Test-VelocityCodePath $filePath) {
            $current.codeFiles++
            $current.codeAdded += $add
            $current.codeDeleted += $del
        }
    }
    & $finalizeCommit $current
    return @($commits.ToArray())
}

function Get-ProjectGitWorklog {
    param(
        [Parameter(Mandatory)][string]$RepositoryRoot,
        [Nullable[DateTimeOffset]]$SinceUtc,
        [Nullable[DateTimeOffset]]$UntilUtc,
        [string]$HeadSha
    )

    try {
        if (!(Test-Path -LiteralPath $RepositoryRoot)) {
            return @{ state = 'unavailable'; headSha = $null; commits = @() }
        }
        if ([string]::IsNullOrWhiteSpace($HeadSha)) {
            $headResult = Invoke-GitUtf8Lines -RepositoryRoot $RepositoryRoot -Arguments @('rev-parse', 'HEAD')
            if ($headResult.exitCode -ne 0) {
                return @{ state = 'unavailable'; headSha = $null; commits = @() }
            }
            $HeadSha = $headResult.stdout.Trim()
        }
        if ($HeadSha -cnotmatch '\A[0-9a-f]{40}\z') {
            return @{ state = 'unavailable'; headSha = $null; commits = @() }
        }
        $repoKey = $RepositoryRoot.ToUpperInvariant()
        if (!$script:GitWorklogCache.ContainsKey($repoKey) -or $script:GitWorklogCache[$repoKey].headSha -cne $HeadSha) {
            $logResult = Invoke-GitUtf8Lines -RepositoryRoot $RepositoryRoot -Arguments @(
                'log', '--first-parent', '--format=COMMIT%x1f%H%x1f%aI%x1f%cI%x1f%s', '--numstat'
            )
            if ($logResult.exitCode -ne 0) {
                return @{ state = 'unavailable'; headSha = $null; commits = @() }
            }
            $script:GitWorklogCache[$repoKey] = @{
                headSha = $HeadSha
                commits = @(ConvertFrom-GitNumstatLog -Text $logResult.stdout)
            }
        }
        $all = @($script:GitWorklogCache[$repoKey].commits)
        $filtered = @(foreach ($commit in $all) {
            if ($null -ne $SinceUtc -and $commit.committedAt -lt $SinceUtc.Value.ToUniversalTime()) { continue }
            if ($null -ne $UntilUtc -and $commit.committedAt -ge $UntilUtc.Value.ToUniversalTime()) { continue }
            $commit
        })
        return @{ state = 'available'; headSha = $HeadSha; commits = $filtered }
    } catch {
        return @{ state = 'unavailable'; headSha = $null; commits = @() }
    }
}

function Read-ProjectCiTelemetry {
    param(
        [Parameter(Mandatory)][string]$Path,
        [Parameter(Mandatory)][string]$ProjectId
    )

    $data = Read-VelocityStrictJson -Path $Path
    if ($data -isnot [Collections.IDictionary] -or
        ($data['schemaVersion'] -isnot [int] -and $data['schemaVersion'] -isnot [long]) -or
        $data['schemaVersion'] -ne 1 -or
        $data['projectId'] -cne $ProjectId) {
        throw 'VELOCITY_INVALID_TELEMETRY'
    }

    $pulls = [Collections.Generic.List[hashtable]]::new()
    if ($data.Contains('pulls') -and $null -ne $data['pulls']) {
        if ($data['pulls'] -isnot [array]) { throw 'VELOCITY_INVALID_TELEMETRY_PULLS' }
        foreach ($pull in $data['pulls']) {
            if ($pull -isnot [Collections.IDictionary] -or
                ($pull['number'] -isnot [int] -and $pull['number'] -isnot [long]) -or
                [long]$pull['number'] -le 0) {
                throw 'VELOCITY_INVALID_TELEMETRY_PULL'
            }
            $createdAt = Read-VelocityInstant $pull['createdAt']
            $mergedAt = if ($null -ne $pull['mergedAt']) { Read-VelocityInstant $pull['mergedAt'] } else { $null }
            $taskId = $null
            if ($pull.Contains('taskId') -and $null -ne $pull['taskId']) {
                if ($pull['taskId'] -isnot [string] -or $pull['taskId'] -cnotmatch '\AT-[0-9]{3,}\z') {
                    throw 'VELOCITY_INVALID_TELEMETRY_PULL'
                }
                $taskId = $pull['taskId']
            }
            $pulls.Add(@{
                number = [int]$pull['number']
                taskId = $taskId
                createdAt = $createdAt
                mergedAt = $mergedAt
            })
        }
    }

    $runs = [Collections.Generic.List[hashtable]]::new()
    if ($data.Contains('workflowRuns') -and $null -ne $data['workflowRuns']) {
        if ($data['workflowRuns'] -isnot [array]) { throw 'VELOCITY_INVALID_TELEMETRY_RUNS' }
        foreach ($run in $data['workflowRuns']) {
            if ($run -isnot [Collections.IDictionary] -or
                ($run['id'] -isnot [int] -and $run['id'] -isnot [long]) -or
                [long]$run['id'] -le 0 -or
                $run['name'] -isnot [string] -or !$run['name'].Trim()) {
                throw 'VELOCITY_INVALID_TELEMETRY_RUN'
            }
            $createdAt = Read-VelocityInstant $run['createdAt']
            $updatedAt = Read-VelocityInstant $run['updatedAt']
            if ($updatedAt -lt $createdAt) { throw 'VELOCITY_INVALID_TELEMETRY_RUN' }
            $dur = $run['durationSeconds']
            if ($dur -isnot [int] -and $dur -isnot [long] -and $dur -isnot [double] -and $dur -isnot [decimal]) {
                throw 'VELOCITY_INVALID_TELEMETRY_RUN'
            }
            if ([double]$dur -lt 0) { throw 'VELOCITY_INVALID_TELEMETRY_RUN' }
            $conclusion = if ($run.Contains('conclusion') -and $null -ne $run['conclusion']) {
                if ($run['conclusion'] -isnot [string]) { throw 'VELOCITY_INVALID_TELEMETRY_RUN' }
                $run['conclusion']
            } else { 'unknown' }
            $headSha = if ($run.Contains('headSha') -and $null -ne $run['headSha']) {
                if ($run['headSha'] -isnot [string] -or $run['headSha'] -cnotmatch '\A[0-9a-f]{40}\z') {
                    throw 'VELOCITY_INVALID_TELEMETRY_RUN'
                }
                $run['headSha']
            } else { $null }
            $prNumbers = @()
            if ($run.Contains('pullNumbers') -and $null -ne $run['pullNumbers']) {
                if ($run['pullNumbers'] -isnot [array]) { throw 'VELOCITY_INVALID_TELEMETRY_RUN' }
                $prNumbers = @(foreach ($num in $run['pullNumbers']) {
                    if ($num -isnot [int] -and $num -isnot [long]) { throw 'VELOCITY_INVALID_TELEMETRY_RUN' }
                    [int]$num
                })
            }
            $runs.Add(@{
                id = [long]$run['id']
                name = $run['name']
                conclusion = $conclusion
                createdAt = $createdAt
                updatedAt = $updatedAt
                durationSeconds = [double]$dur
                headSha = $headSha
                pullNumbers = $prNumbers
            })
        }
    }

    return @{
        schemaVersion = 1
        projectId = $ProjectId
        pulls = @($pulls.ToArray())
        workflowRuns = @($runs.ToArray())
    }
}

function Read-ProjectWorklog {
    param(
        [Parameter(Mandatory)][string]$Path,
        [Parameter(Mandatory)][string]$ProjectId
    )

    $data = Read-VelocityStrictJson -Path $Path
    if ($data -isnot [Collections.IDictionary] -or
        ($data['schemaVersion'] -isnot [int] -and $data['schemaVersion'] -isnot [long]) -or
        $data['schemaVersion'] -ne 1 -or
        $data['projectId'] -cne $ProjectId -or
        $data['entries'] -isnot [array]) {
        throw 'VELOCITY_INVALID_WORKLOG'
    }

    $entries = [Collections.Generic.List[hashtable]]::new()
    foreach ($entry in $data['entries']) {
        if ($entry -isnot [Collections.IDictionary]) { throw 'VELOCITY_INVALID_WORKLOG_ENTRY' }
        $startUtc = Read-VelocityInstant $entry['startAt']
        $endUtc = Read-VelocityInstant $entry['endAt']
        if ($startUtc -ge $endUtc) { throw 'VELOCITY_INVALID_WORKLOG_ENTRY' }
        $taskId = $null
        if ($entry.Contains('taskId') -and $null -ne $entry['taskId']) {
            if ($entry['taskId'] -isnot [string] -or $entry['taskId'] -cnotmatch '\AT-[0-9]{3,}\z') {
                throw 'VELOCITY_INVALID_WORKLOG_ENTRY'
            }
            $taskId = $entry['taskId']
        }
        $note = if ($entry.Contains('note') -and $null -ne $entry['note']) {
            if ($entry['note'] -isnot [string]) { throw 'VELOCITY_INVALID_WORKLOG_ENTRY' }
            $entry['note']
        } else { $null }
        $wlEntry = @{
            startUtc = $startUtc
            endUtc = $endUtc
            taskId = $taskId
            note = $note
        }
        if ($entry.Contains('ownerMinutes') -and $null -ne $entry['ownerMinutes']) {
            $rawOm = $entry['ownerMinutes']
            if ($rawOm -is [byte] -or $rawOm -is [int16] -or $rawOm -is [int] -or $rawOm -is [long] -or
                $rawOm -is [single] -or $rawOm -is [double] -or $rawOm -is [decimal]) {
                $omVal = [double]$rawOm
                if (-not [double]::IsNaN($omVal) -and -not [double]::IsInfinity($omVal) -and $omVal -ge 0) {
                    $wlEntry['ownerMinutes'] = $omVal
                }
            }
        }
        $entries.Add($wlEntry)
    }

    return @{
        schemaVersion = 1
        projectId = $ProjectId
        entries = @($entries.ToArray())
    }
}

function ConvertTo-VelocityLocalBoundary {
    param(
        [Parameter(Mandatory)][DateOnly]$Date,
        [Parameter(Mandatory)][TimeZoneInfo]$TimeZone
    )

    $local = $Date.ToDateTime([TimeOnly]::MinValue)
    while ($TimeZone.IsInvalidTime($local)) { $local = $local.AddMinutes(1) }
    $offset = if ($TimeZone.IsAmbiguousTime($local)) {
        $TimeZone.GetAmbiguousTimeOffsets($local) | Sort-Object -Descending | Select-Object -First 1
    } else { $TimeZone.GetUtcOffset($local) }
    return [DateTimeOffset]::new($local, $offset).ToUniversalTime()
}

function Resolve-VelocityWindow {
    param(
        [Parameter(Mandatory)][string]$Window,
        [Parameter(Mandatory)][TimeZoneInfo]$TimeZone,
        [Parameter(Mandatory)][DateTimeOffset]$SnapshotAt,
        $From,
        $Through,
        [AllowEmptyCollection()][object[]]$AllCommits = @(),
        [AllowEmptyCollection()][object[]]$HistoryEvents = @()
    )

    $endUtc = $SnapshotAt.ToUniversalTime()
    $startUtc = $null
    $prevStartUtc = $null
    $prevEndUtc = $null
    $granularity = 'day'

    switch ($Window) {
        { $_ -in '1h', '3h', '12h', '24h', '48h' } {
            $hours = [int]$Window.TrimEnd('h')
            $granularity = 'hour'
            $startUtc = $endUtc.AddHours(-$hours)
            $span = [TimeSpan]::FromHours($hours)
            $prevEndUtc = $startUtc
            $prevStartUtc = $startUtc.Subtract($span)
        }
        { $_ -in '3d', '7d', '30d' } {
            $days = [int]$Window.TrimEnd('d')
            $granularity = 'day'
            $today = [DateOnly]::FromDateTime([TimeZoneInfo]::ConvertTime($endUtc, $TimeZone).DateTime)
            $startUtc = ConvertTo-VelocityLocalBoundary -Date $today.AddDays(1 - $days) -TimeZone $TimeZone
            $span = $endUtc - $startUtc
            $prevEndUtc = $startUtc
            $prevStartUtc = $startUtc.Subtract($span)
        }
        'all' {
            $granularity = 'day'
            $earliest = $null
            foreach ($commit in $AllCommits) {
                if ($null -eq $earliest -or $commit.committedAt -lt $earliest) { $earliest = $commit.committedAt }
            }
            foreach ($ev in $HistoryEvents) {
                if ($null -eq $earliest -or $ev.At -lt $earliest) { $earliest = $ev.At }
            }
            if ($null -eq $earliest) {
                $startUtc = $endUtc.AddDays(-1)
            } else {
                $localEarliest = [DateOnly]::FromDateTime([TimeZoneInfo]::ConvertTime($earliest, $TimeZone).DateTime)
                $startUtc = ConvertTo-VelocityLocalBoundary -Date $localEarliest -TimeZone $TimeZone
            }
        }
        'custom' {
            if ($null -eq $From -or $null -eq $Through) { throw 'VELOCITY_CUSTOM_NEEDS_DATES' }
            $culture = [Globalization.CultureInfo]::InvariantCulture
            if ($From -is [DateOnly] -and $Through -is [DateOnly]) {
                if ($From -gt $Through) { throw 'VELOCITY_INVALID_CUSTOM_RANGE' }
                $today = [DateOnly]::FromDateTime([TimeZoneInfo]::ConvertTime($endUtc, $TimeZone).DateTime)
                if ($Through -gt $today) { throw 'VELOCITY_INVALID_CUSTOM_RANGE' }
                $startUtc = ConvertTo-VelocityLocalBoundary -Date $From -TimeZone $TimeZone
                if ($Through -lt $today) {
                    $endUtc = ConvertTo-VelocityLocalBoundary -Date $Through.AddDays(1) -TimeZone $TimeZone
                }
            } else {
                $fromStr = [string]$From
                $throughStr = [string]$Through
                $dFrom = [DateOnly]::MinValue
                $dThrough = [DateOnly]::MinValue
                if ([DateOnly]::TryParseExact($fromStr, 'yyyy-MM-dd', $culture, [Globalization.DateTimeStyles]::None, [ref]$dFrom) -and
                    [DateOnly]::TryParseExact($throughStr, 'yyyy-MM-dd', $culture, [Globalization.DateTimeStyles]::None, [ref]$dThrough)) {
                    if ($dFrom -gt $dThrough) { throw 'VELOCITY_INVALID_CUSTOM_RANGE' }
                    $today = [DateOnly]::FromDateTime([TimeZoneInfo]::ConvertTime($endUtc, $TimeZone).DateTime)
                    if ($dThrough -gt $today) { throw 'VELOCITY_INVALID_CUSTOM_RANGE' }
                    $startUtc = ConvertTo-VelocityLocalBoundary -Date $dFrom -TimeZone $TimeZone
                    if ($dThrough -lt $today) {
                        $endUtc = ConvertTo-VelocityLocalBoundary -Date $dThrough.AddDays(1) -TimeZone $TimeZone
                    }
                } else {
                    $dtFrom = [DateTimeOffset]::MinValue
                    $dtThrough = [DateTimeOffset]::MinValue
                    if (![DateTimeOffset]::TryParse($fromStr, $culture, [Globalization.DateTimeStyles]::AssumeUniversal, [ref]$dtFrom) -or
                        ![DateTimeOffset]::TryParse($throughStr, $culture, [Globalization.DateTimeStyles]::AssumeUniversal, [ref]$dtThrough)) {
                        throw 'VELOCITY_INVALID_CUSTOM_RANGE'
                    }
                    $startUtc = $dtFrom.ToUniversalTime()
                    $endUtc = $dtThrough.ToUniversalTime()
                    if ($startUtc -ge $endUtc) { throw 'VELOCITY_INVALID_CUSTOM_RANGE' }
                }
            }
            $span = $endUtc - $startUtc
            if ($span.TotalDays -gt 366.0) { throw 'VELOCITY_INVALID_CUSTOM_RANGE' }
            $granularity = if ($span.TotalHours -le 48.0) { 'hour' } else { 'day' }
            $prevEndUtc = $startUtc
            $prevStartUtc = $startUtc.Subtract($span)
        }
        default { throw 'VELOCITY_INVALID_WINDOW' }
    }

    return @{
        key = $Window
        granularity = $granularity
        startUtc = $startUtc
        endUtc = $endUtc
        prevStartUtc = $prevStartUtc
        prevEndUtc = $prevEndUtc
    }
}

function Get-ProjectVelocityReport {
    param(
        [Parameter(Mandatory)][string]$ProjectId,
        [Parameter(Mandatory)][string[]]$RepositoryRoots,
        [Parameter(Mandatory)][TimeZoneInfo]$TimeZone,
        [Parameter(Mandatory)][DateTimeOffset]$SnapshotAt,
        [ValidateSet('1h', '3h', '12h', '24h', '48h', '3d', '7d', '30d', 'all', 'custom')]
        [string]$Window = '24h',
        $From = $null,
        $Through = $null,
        [ValidateRange(15, 120)][int]$GapMinutes = 35,
        [ValidateRange(0, 60)][int]$StartPadMinutes = 15,
        [AllowEmptyCollection()][object[]]$HistoryEvents = @(),
        [ValidateSet('readable', 'partial', 'unavailable', 'unconfigured')]
        [string]$HistoryState = 'unconfigured',
        $Telemetry = $null,
        [ValidateSet('readable', 'unavailable', 'unconfigured')]
        [string]$TelemetryState = 'unconfigured',
        $Worklog = $null,
        [ValidateSet('readable', 'unavailable', 'unconfigured')]
        [string]$WorklogState = 'unconfigured',
        $CostSnapshot = $null,
        $CostConfig = $null
    )

    $culture = [Globalization.CultureInfo]::InvariantCulture
    $gitData = @{ state = 'unavailable'; headSha = $null; commits = @() }
    foreach ($root in $RepositoryRoots) {
        if ([string]::IsNullOrWhiteSpace($root)) { continue }
        $candidate = Get-ProjectGitWorklog -RepositoryRoot $root
        if ($candidate.state -ceq 'available') {
            $gitData = $candidate
            break
        }
    }

    $allCommits = @($gitData.commits)
    $resolvedWindow = Resolve-VelocityWindow -Window $Window -TimeZone $TimeZone -SnapshotAt $SnapshotAt `
        -From $From -Through $Through -AllCommits $allCommits -HistoryEvents $HistoryEvents

    $startUtc = $resolvedWindow.startUtc
    $endUtc = $resolvedWindow.endUtc
    $prevStartUtc = $resolvedWindow.prevStartUtc
    $prevEndUtc = $resolvedWindow.prevEndUtc

    $commits = @($allCommits | Where-Object { $_.committedAt -ge $startUtc -and $_.committedAt -lt $endUtc })
    $prevCommits = @(if ($null -ne $prevStartUtc) {
        $allCommits | Where-Object { $_.committedAt -ge $prevStartUtc -and $_.committedAt -lt $prevEndUtc }
    })

    $windowHistory = @($HistoryEvents | Where-Object { $_.At -ge $startUtc -and $_.At -lt $endUtc })
    $prevHistory = @(if ($null -ne $prevStartUtc) {
        $HistoryEvents | Where-Object { $_.At -ge $prevStartUtc -and $_.At -lt $prevEndUtc }
    })

    $worklogIntervals = @()
    $prevWorklogIntervals = @()
    if ($null -ne $Worklog -and $Worklog.entries) {
        foreach ($entry in $Worklog.entries) {
            $s = if ($entry.startUtc -lt $startUtc) { $startUtc } else { $entry.startUtc }
            $e = if ($entry.endUtc -gt $endUtc) { $endUtc } else { $entry.endUtc }
            if ($s -lt $e) { $worklogIntervals += @{ startUtc = $s; endUtc = $e } }
            if ($null -ne $prevStartUtc) {
                $ps = if ($entry.startUtc -lt $prevStartUtc) { $prevStartUtc } else { $entry.startUtc }
                $pe = if ($entry.endUtc -gt $prevEndUtc) { $prevEndUtc } else { $entry.endUtc }
                if ($ps -lt $pe) { $prevWorklogIntervals += @{ startUtc = $ps; endUtc = $pe } }
            }
        }
    }

    $timestamps = @($commits | ForEach-Object { $_.committedAt })
    $sessions = Measure-WorkSessions -TimestampsUtc $timestamps -GapMinutes $GapMinutes `
        -StartPadMinutes $StartPadMinutes -ExplicitIntervals $worklogIntervals

    $prevTimestamps = @($prevCommits | ForEach-Object { $_.committedAt })
    $prevSessions = if ($null -ne $prevStartUtc) {
        Measure-WorkSessions -TimestampsUtc $prevTimestamps -GapMinutes $GapMinutes `
            -StartPadMinutes $StartPadMinutes -ExplicitIntervals $prevWorklogIntervals
    } else { $null }

    # Pull & CI maps
    $pullByNumber = @{}
    $windowCycleMinutes = [Collections.Generic.List[double]]::new()
    if ($null -ne $Telemetry -and $Telemetry.pulls) {
        foreach ($pull in $Telemetry.pulls) {
            $pullByNumber[$pull.number] = $pull
            if ($null -ne $pull.mergedAt -and $pull.mergedAt -ge $startUtc -and $pull.mergedAt -lt $endUtc) {
                $cycle = [Math]::Max(0.0, ($pull.mergedAt - $pull.createdAt).TotalMinutes)
                $windowCycleMinutes.Add($cycle)
            }
        }
    }

    $windowRuns = @()
    $ciByPr = @{}
    $ciBySha = @{}
    if ($null -ne $Telemetry -and $Telemetry.workflowRuns) {
        foreach ($run in $Telemetry.workflowRuns) {
            if ($run.createdAt -ge $startUtc -and $run.createdAt -lt $endUtc) {
                $windowRuns += $run
            }
            $durMin = [double]$run.durationSeconds / 60.0
            if ($run.headSha) {
                if (!$ciBySha.ContainsKey($run.headSha)) { $ciBySha[$run.headSha] = 0.0 }
                $ciBySha[$run.headSha] += $durMin
            }
            foreach ($prNum in $run.pullNumbers) {
                if (!$ciByPr.ContainsKey($prNum)) { $ciByPr[$prNum] = 0.0 }
                $ciByPr[$prNum] += $durMin
            }
        }
    }

    $ciTotalMinutes = 0.0
    $ciPassCount = 0
    $ciCompletedCount = 0
    foreach ($run in $windowRuns) {
        $ciTotalMinutes += ([double]$run.durationSeconds / 60.0)
        if ($run.conclusion -cin @('success', 'failure', 'timed_out', 'cancelled')) {
            $ciCompletedCount++
            if ($run.conclusion -ceq 'success') { $ciPassCount++ }
        }
    }

    # Commit-level estimated minutes using session gap clustering
    $sortedCommits = @($commits | Sort-Object { $_.committedAt })
    $commitEstMinutes = @{}
    for ($i = 0; $i -lt $sortedCommits.Count; $i++) {
        $c = $sortedCommits[$i]
        $est = [double]$StartPadMinutes
        if ($i -gt 0) {
            $diff = ($c.committedAt - $sortedCommits[$i - 1].committedAt).TotalMinutes
            if ($diff -le $GapMinutes) { $est = $diff }
        }
        $commitEstMinutes[$c.sha] = [Math]::Round($est, 1)
    }

    # Build enriched items list (newest first, cap at 250)
    $allEnriched = [Collections.Generic.List[hashtable]]::new()
    foreach ($c in ($sortedCommits | Sort-Object { $_.committedAt } -Descending)) {
        $localTime = [TimeZoneInfo]::ConvertTime($c.committedAt, $TimeZone)
        $cycleMin = $null
        if ($null -ne $c.prNumber -and $pullByNumber.ContainsKey($c.prNumber)) {
            $pull = $pullByNumber[$c.prNumber]
            if ($null -ne $pull.mergedAt) {
                $cycleMin = [Math]::Round([Math]::Max(0.0, ($pull.mergedAt - $pull.createdAt).TotalMinutes), 1)
            }
        }
        $ciMin = $null
        if ($null -ne $c.prNumber -and $ciByPr.ContainsKey($c.prNumber)) {
            $ciMin = [Math]::Round($ciByPr[$c.prNumber], 1)
        } elseif ($ciBySha.ContainsKey($c.sha)) {
            $ciMin = [Math]::Round($ciBySha[$c.sha], 1)
        }
        $totalLoc = $c.added + $c.deleted
        $codeLoc = $c.codeAdded + $c.codeDeleted
        $codePct = if ($totalLoc -gt 0) { [Math]::Round(($codeLoc * 100.0) / $totalLoc, 1) } else { 0.0 }
        $allEnriched.Add(@{
            committedAt = $c.committedAt.ToString('o')
            localTime = $localTime.ToString('yyyy-MM-dd HH:mm', $culture)
            localDate = $localTime.ToString('yyyy-MM-dd', $culture)
            localHourKey = $localTime.ToString('yyyy-MM-ddTHH', $culture)
            dayOfWeek = [int]$localTime.DayOfWeek
            hourOfDay = [int]$localTime.Hour
            sha = $c.sha
            shortSha = $c.shortSha
            taskId = $c.taskId
            prNumber = $c.prNumber
            subject = $c.subject
            category = $c.category
            size = $c.size
            files = $c.files
            added = $c.added
            deleted = $c.deleted
            codeFiles = $c.codeFiles
            codeAdded = $c.codeAdded
            codeDeleted = $c.codeDeleted
            docsFiles = $c.docsFiles
            docsAdded = $c.docsAdded
            docsDeleted = $c.docsDeleted
            codeSharePct = $codePct
            estMinutes = $commitEstMinutes[$c.sha]
            cycleMinutes = $cycleMin
            ciMinutes = $ciMin
        })
    }

    # Aggregate KPIs
    $historyMerged = @($windowHistory | Where-Object { $_.Type -ceq 'merged' })
    $historyAccepted = @($windowHistory | Where-Object { $_.Type -ceq 'accepted' })
    $mergedPrCount = if ($commits.Count -gt 0) {
        $prNums = @($commits | Where-Object { $null -ne $_.prNumber } | ForEach-Object { $_.prNumber } | Select-Object -Unique)
        if ($prNums.Count -gt 0) { $prNums.Count } else { $commits.Count }
    } else {
        $historyMerged.Count
    }

    $prevMergedCount = if ($null -ne $prevStartUtc) {
        if ($prevCommits.Count -gt 0) {
            $prevPrs = @($prevCommits | Where-Object { $null -ne $_.prNumber } | ForEach-Object { $_.prNumber } | Select-Object -Unique)
            if ($prevPrs.Count -gt 0) { $prevPrs.Count } else { $prevCommits.Count }
        } else {
            @($prevHistory | Where-Object { $_.Type -ceq 'merged' }).Count
        }
    } else { $null }

    $deltaMergedPct = if ($null -ne $prevMergedCount -and $prevMergedCount -gt 0) {
        [Math]::Round((($mergedPrCount - $prevMergedCount) * 100.0) / $prevMergedCount, 1)
    } else { $null }

    $deltaActiveHoursPct = if ($null -ne $prevSessions -and $prevSessions.activeHours -gt 0) {
        [Math]::Round((($sessions.activeHours - $prevSessions.activeHours) * 100.0) / $prevSessions.activeHours, 1)
    } else { $null }

    $totalFiles = 0; $totalAdded = 0; $totalDeleted = 0
    $codeFiles = 0; $codeAdded = 0; $codeDeleted = 0
    $docsFiles = 0; $docsAdded = 0; $docsDeleted = 0
    foreach ($c in $commits) {
        $totalFiles += $c.files; $totalAdded += $c.added; $totalDeleted += $c.deleted
        $codeFiles += $c.codeFiles; $codeAdded += $c.codeAdded; $codeDeleted += $c.codeDeleted
        $docsFiles += $c.docsFiles; $docsAdded += $c.docsAdded; $docsDeleted += $c.docsDeleted
    }
    $totalLocAll = $totalAdded + $totalDeleted
    $codeLocAll = $codeAdded + $codeDeleted
    $codeSharePct = if ($totalLocAll -gt 0) { [Math]::Round(($codeLocAll * 100.0) / $totalLocAll, 1) } else { 0.0 }

    $prsPerHour = if ($sessions.activeHours -gt 0) { [Math]::Round($mergedPrCount / $sessions.activeHours, 2) } else { 0.0 }
    $locPerHour = if ($sessions.activeHours -gt 0) { [Math]::Round($totalLocAll / $sessions.activeHours, 0) } else { 0.0 }

    $cycleStatus = if ($TelemetryState -ceq 'readable' -and $windowCycleMinutes.Count -gt 0) { 'exact' } else { 'unavailable' }
    $cycleP50 = if ($windowCycleMinutes.Count -gt 0) { Get-Percentile -Values $windowCycleMinutes.ToArray() -Percentile 50 } else { $null }
    $cycleP80 = if ($windowCycleMinutes.Count -gt 0) { Get-Percentile -Values $windowCycleMinutes.ToArray() -Percentile 80 } else { $null }

    $ciStatus = if ($TelemetryState -ceq 'readable') { 'exact' } else { 'unavailable' }
    $ciAvg = if ($windowRuns.Count -gt 0) { [Math]::Round($ciTotalMinutes / $windowRuns.Count, 1) } else { $null }
    $ciPassRate = if ($ciCompletedCount -gt 0) { [Math]::Round(($ciPassCount * 100.0) / $ciCompletedCount, 1) } else { $null }

    # Cost per PR from cost snapshot / rate (if configured)
    $rateRub = $null
    $rubPerUsd = $null
    $costPerPrRub = $null
    $costPerPrUsd = $null
    $costStatus = 'unavailable'
    if ($null -ne $CostConfig -and $CostConfig -is [Collections.IDictionary]) {
        if ($CostConfig.Contains('rateRub') -and $null -ne $CostConfig['rateRub']) {
            $rateRub = [double]$CostConfig['rateRub']
        } elseif ($CostConfig.Contains('planRateRub') -and $null -ne $CostConfig['planRateRub']) {
            $rateRub = [double]$CostConfig['planRateRub']
        }
    }
    if ($null -ne $CostSnapshot -and $CostSnapshot.state -ceq 'available') {
        if ($CostSnapshot.exchange -and $CostSnapshot.exchange.forecast -and $CostSnapshot.exchange.forecast.rubPerUsd) {
            $rubPerUsd = [double]$CostSnapshot.exchange.forecast.rubPerUsd
        } elseif ($CostSnapshot.exchange -and $CostSnapshot.exchange.plan -and $CostSnapshot.exchange.plan.rubPerUsd) {
            $rubPerUsd = [double]$CostSnapshot.exchange.plan.rubPerUsd
        }
        $aiUsdTotal = if ($CostSnapshot.values -and $CostSnapshot.values.confirmed -and $null -ne $CostSnapshot.values.confirmed.aiUsd) {
            [double]$CostSnapshot.values.confirmed.aiUsd
        } else { $null }
        if ($null -ne $rateRub -and $mergedPrCount -gt 0 -and $sessions.activeHours -gt 0) {
            $costPerPrRub = [Math]::Round(($sessions.activeHours * $rateRub) / $mergedPrCount, 0)
            $costStatus = 'estimated'
        }
        $allPrNums = @($allCommits | Where-Object { $null -ne $_.prNumber } | ForEach-Object { $_.prNumber } | Select-Object -Unique)
        $allPrDenom = if ($allPrNums.Count -gt 0) { $allPrNums.Count } else { $allCommits.Count }
        if ($null -ne $aiUsdTotal -and $aiUsdTotal -gt 0 -and $allPrDenom -gt 0) {
            $costPerPrUsd = [Math]::Round($aiUsdTotal / $allPrDenom, 2)
            if ($costStatus -ceq 'unavailable') { $costStatus = 'estimated' }
        }
    } elseif ($null -ne $rateRub -and $mergedPrCount -gt 0 -and $sessions.activeHours -gt 0) {
        $costPerPrRub = [Math]::Round(($sessions.activeHours * $rateRub) / $mergedPrCount, 0)
        $costStatus = 'estimated'
    }

    # Hourly series when granularity == 'hour'
    $hourlySeries = @()
    if ($resolvedWindow.granularity -ceq 'hour') {
        $hourBuckets = [ordered]@{}
        $localStart = [TimeZoneInfo]::ConvertTime($startUtc, $TimeZone)
        $localHourStart = [DateTimeOffset]::new($localStart.Year, $localStart.Month, $localStart.Day, $localStart.Hour, 0, 0, $localStart.Offset)
        $utcCursor = $localHourStart.ToUniversalTime()
        while ($utcCursor -le $endUtc) {
            $localBucket = [TimeZoneInfo]::ConvertTime($utcCursor, $TimeZone)
            $key = $localBucket.ToString('yyyy-MM-ddTHH', $culture)
            if (!$hourBuckets.Contains($key)) {
                $hourBuckets[$key] = @{
                    key = $key
                    label = $localBucket.ToString('HH:00', $culture)
                    date = $localBucket.ToString('yyyy-MM-dd', $culture)
                    commits = 0
                    prs = 0
                    added = 0
                    deleted = 0
                    activeMinutes = 0.0
                    ciMinutes = 0.0
                    items = [Collections.Generic.List[hashtable]]::new()
                }
            }
            $utcCursor = $utcCursor.AddHours(1)
        }
        foreach ($item in $allEnriched) {
            if ($hourBuckets.Contains($item.localHourKey)) {
                $b = $hourBuckets[$item.localHourKey]
                $b.commits++
                if ($null -ne $item.prNumber) { $b.prs++ }
                $b.added += $item.added
                $b.deleted += $item.deleted
                $b.activeMinutes = [Math]::Round($b.activeMinutes + $item.estMinutes, 1)
                $b.items.Add(@{
                    shortSha = $item.shortSha
                    taskId = $item.taskId
                    prNumber = $item.prNumber
                    subject = $item.subject
                    size = $item.size
                    added = $item.added
                    deleted = $item.deleted
                    files = $item.files
                    ciMinutes = $item.ciMinutes
                })
            }
        }
        foreach ($run in $windowRuns) {
            $rLocal = [TimeZoneInfo]::ConvertTime($run.createdAt, $TimeZone)
            $rKey = $rLocal.ToString('yyyy-MM-ddTHH', $culture)
            if ($hourBuckets.Contains($rKey)) {
                $hourBuckets[$rKey].ciMinutes = [Math]::Round($hourBuckets[$rKey].ciMinutes + ($run.durationSeconds / 60.0), 1)
            }
        }
        $hourlySeries = @(foreach ($b in $hourBuckets.Values) {
            @{
                key = $b.key; label = $b.label; date = $b.date; commits = $b.commits; prs = $b.prs
                added = $b.added; deleted = $b.deleted; activeMinutes = $b.activeMinutes; ciMinutes = $b.ciMinutes
                items = @($b.items.ToArray())
            }
        })
    }

    # Daily series + MA-3d / MA-7d
    $dayBuckets = [ordered]@{}
    $startDay = [DateOnly]::FromDateTime([TimeZoneInfo]::ConvertTime($startUtc, $TimeZone).DateTime)
    $endDay = [DateOnly]::FromDateTime([TimeZoneInfo]::ConvertTime($endUtc.AddTicks(-1), $TimeZone).DateTime)
    $dCursor = $startDay
    while ($dCursor -le $endDay) {
        $dKey = $dCursor.ToString('yyyy-MM-dd', $culture)
        $dayBuckets[$dKey] = @{ date = $dKey; commits = 0; prs = 0; added = 0; deleted = 0; activeMinutes = 0.0; activeHours = 0.0 }
        $dCursor = $dCursor.AddDays(1)
    }
    foreach ($item in $allEnriched) {
        if ($dayBuckets.Contains($item.localDate)) {
            $db = $dayBuckets[$item.localDate]
            $db.commits++
            if ($null -ne $item.prNumber) { $db.prs++ }
            $db.added += $item.added
            $db.deleted += $item.deleted
            $db.activeMinutes += $item.estMinutes
        }
    }
    $dailyList = @($dayBuckets.Values)
    for ($i = 0; $i -lt $dailyList.Count; $i++) {
        $dailyList[$i].activeHours = [Math]::Round($dailyList[$i].activeMinutes / 60.0, 2)
        $s3 = [Math]::Max(0, $i - 2)
        $s7 = [Math]::Max(0, $i - 6)
        $sum3 = 0.0; for ($j = $s3; $j -le $i; $j++) { $sum3 += $dailyList[$j].commits }
        $sum7 = 0.0; for ($j = $s7; $j -le $i; $j++) { $sum7 += $dailyList[$j].commits }
        $dailyList[$i].ma3 = [Math]::Round($sum3 / ($i - $s3 + 1), 2)
        $dailyList[$i].ma7 = [Math]::Round($sum7 / ($i - $s7 + 1), 2)
    }

    # 24x7 Heatmap (Mon=0..Sun=6)
    $dayNames = @('Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс')
    $heatmapCounts = New-Object 'int[,]' 7, 24
    $heatmapMinutes = New-Object 'double[,]' 7, 24
    foreach ($item in $allEnriched) {
        # Convert DayOfWeek (Sun=0..Sat=6) -> Mon=0..Sun=6
        $row = ($item.dayOfWeek + 6) % 7
        $col = $item.hourOfDay
        $heatmapCounts[$row, $col]++
        $heatmapMinutes[$row, $col] += $item.estMinutes
    }
    $heatmapRows = @(for ($r = 0; $r -lt 7; $r++) {
        $cells = @(for ($h = 0; $h -lt 24; $h++) {
            @{ hour = $h; count = $heatmapCounts[$r, $h]; activeMinutes = [Math]::Round($heatmapMinutes[$r, $h], 0) }
        })
        @{ day = $dayNames[$r]; cells = $cells }
    })

    # Breakdown by Size (window) & project-wide fallback for plannerBaseline
    $computeSizeStats = {
        param([object[]]$SourceItems)
        $sizes = @('S', 'M', 'L', 'XL')
        $out = [ordered]@{}
        foreach ($sz in $sizes) {
            $subset = @($SourceItems | Where-Object { $_.size -ceq $sz })
            $durs = @($subset | ForEach-Object { [double]$(if ($null -ne $_.cycleMinutes) { $_.cycleMinutes } else { $_.estMinutes }) })
            $ciVals = @($subset | Where-Object { $null -ne $_.ciMinutes } | ForEach-Object { [double]$_.ciMinutes })
            $avgFiles = if ($subset.Count -gt 0) { [Math]::Round((($subset | Measure-Object files -Average).Average), 1) } else { 0.0 }
            $avgLoc = if ($subset.Count -gt 0) {
                $sumLoc = 0
                foreach ($x in $subset) { $sumLoc += ($x.added + $x.deleted) }
                [Math]::Round($sumLoc / $subset.Count, 0)
            } else { 0 }
            $avgCi = if ($ciVals.Count -gt 0) { [Math]::Round(($ciVals | Measure-Object -Average).Average, 1) } else { $null }
            $out[$sz] = @{
                size = $sz
                count = $subset.Count
                p50Minutes = Get-Percentile -Values $durs -Percentile 50
                p80Minutes = Get-Percentile -Values $durs -Percentile 80
                avgFiles = $avgFiles
                avgLoc = $avgLoc
                avgCiMinutes = $avgCi
            }
        }
        return $out
    }

    $windowBySizeMap = & $computeSizeStats $allEnriched

    # Build full-repo items strictly for plannerBaseline fallback when window lacks a bucket
    $defaultBaseline = @{
        S  = @{ p50 = 15.0; p80 = 25.0 }
        M  = @{ p50 = 28.0; p80 = 45.0 }
        L  = @{ p50 = 55.0; p80 = 90.0 }
        XL = @{ p50 = 110.0; p80 = 175.0 }
    }
    $allSorted = @($allCommits | Sort-Object { $_.committedAt })
    $allRepoEst = @{}
    for ($i = 0; $i -lt $allSorted.Count; $i++) {
        $c = $allSorted[$i]
        $est = [double]$StartPadMinutes
        if ($i -gt 0) {
            $diff = ($c.committedAt - $allSorted[$i - 1].committedAt).TotalMinutes
            if ($diff -le $GapMinutes) { $est = $diff }
        }
        $allRepoEst[$c.sha] = @{
            size = $c.size; files = $c.files; added = $c.added; deleted = $c.deleted
            estMinutes = [Math]::Round($est, 1); cycleMinutes = $null; ciMinutes = $null
        }
    }
    $repoBySizeMap = & $computeSizeStats @($allRepoEst.Values)
    $plannerMinutes = [ordered]@{}
    foreach ($sz in 'S', 'M', 'L', 'XL') {
        $winBucket = $windowBySizeMap[$sz]
        $repoBucket = $repoBySizeMap[$sz]
        if ($winBucket.count -ge 2 -and $null -ne $winBucket.p50Minutes) {
            $plannerMinutes[$sz] = @{ p50 = $winBucket.p50Minutes; p80 = $winBucket.p80Minutes; source = 'window'; sampleCount = $winBucket.count }
        } elseif ($repoBucket.count -ge 1 -and $null -ne $repoBucket.p50Minutes) {
            $plannerMinutes[$sz] = @{ p50 = $repoBucket.p50Minutes; p80 = $repoBucket.p80Minutes; source = 'project'; sampleCount = $repoBucket.count }
        } else {
            $plannerMinutes[$sz] = @{ p50 = $defaultBaseline[$sz].p50; p80 = $defaultBaseline[$sz].p80; source = 'default'; sampleCount = 0 }
        }
    }

    # Global avg CI across all synced workflow runs if window had none
    $baselineCiPerPr = $ciAvg
    if ($null -eq $baselineCiPerPr -and $null -ne $Telemetry -and $Telemetry.workflowRuns -and $Telemetry.workflowRuns.Count -gt 0) {
        $allRunMins = @($Telemetry.workflowRuns | ForEach-Object { [double]$_.durationSeconds / 60.0 })
        $baselineCiPerPr = [Math]::Round(($allRunMins | Measure-Object -Average).Average, 1)
    }

    $byCategory = @(foreach ($grp in ($allEnriched | Group-Object { $_.category } | Sort-Object Count -Descending)) {
        $sumAdd = 0; $sumDel = 0
        foreach ($g in $grp.Group) { $sumAdd += $g.added; $sumDel += $g.deleted }
        @{ category = $grp.Name; count = $grp.Count; added = $sumAdd; deleted = $sumDel }
    })

    $cappedItems = @($allEnriched | Select-Object -First 250)

    $calibrationBadge = if ($mergedPrCount -lt 15) { "CALIBRATING (n=$mergedPrCount < 15)" } else { "CALIBRATED (n=$mergedPrCount)" }
    $calibrationStatus = if ($mergedPrCount -lt 15) { 'CALIBRATING' } else { 'CALIBRATED' }
    $ownerMinutesList = [Collections.Generic.List[double]]::new()
    $wlRawItems = @()
    if ($null -ne $Worklog) {
        if ($Worklog -is [Collections.IDictionary] -and $Worklog.Contains('entries')) { $wlRawItems = @($Worklog['entries']) }
        elseif ($Worklog.PSObject.Properties['entries']) { $wlRawItems = @($Worklog.entries) }
        elseif ($Worklog -is [System.Collections.IEnumerable]) { $wlRawItems = @($Worklog) }
    }
    foreach ($we in $wlRawItems) {
        if ($null -eq $we) { continue }
        if ($we -is [Collections.IDictionary] -and $we.Contains('ownerMinutes') -and $null -ne $we['ownerMinutes']) {
            $ownerMinutesList.Add([double]$we['ownerMinutes'])
        } elseif ($we.PSObject.Properties['ownerMinutes'] -and $null -ne $we.ownerMinutes) {
            $ownerMinutesList.Add([double]$we.ownerMinutes)
        }
    }
    $oarMedian = Get-Percentile -Values $ownerMinutesList.ToArray() -Percentile 50
    $oarStatus = if ($null -eq $oarMedian) { 'UNAVAILABLE' } elseif ($oarMedian -le 8.0) { 'TARGET' } elseif ($oarMedian -le 20.0) { 'WATCH' } else { 'ALERT' }

    return @{
        projectId = $ProjectId
        generatedAt = [DateTimeOffset]::UtcNow.ToString('o')
        window = @{
            key = $resolvedWindow.key
            granularity = $resolvedWindow.granularity
            startUtc = $startUtc.ToString('o')
            endUtc = $endUtc.ToString('o')
            timeZone = $TimeZone.Id
            gapMinutes = $GapMinutes
        }
        sources = @{
            git = $gitData.state
            headSha = $gitData.headSha
            history = $HistoryState
            telemetry = $TelemetryState
            worklog = $WorklogState
        }
        kpi = @{
            mergedPrs = $mergedPrCount
            commits = $commits.Count
            acceptedTasks = $historyAccepted.Count
            deltaMergedPct = $deltaMergedPct
            filesChanged = $totalFiles
            addedLines = $totalAdded
            deletedLines = $totalDeleted
            codeFiles = $codeFiles
            codeLoc = $codeLocAll
            docsFiles = $docsFiles
            docsLoc = ($docsAdded + $docsDeleted)
            codeSharePct = $codeSharePct
            activeMinutes = $sessions.activeMinutes
            activeHours = $sessions.activeHours
            activeTimeStatus = $sessions.status
            sessionCount = $sessions.sessionCount
            deltaActiveHoursPct = $deltaActiveHoursPct
            prsPerActiveHour = $prsPerHour
            locPerActiveHour = $locPerHour
            cycleTimeP50Minutes = $cycleP50
            cycleTimeP80Minutes = $cycleP80
            cycleTimeStatus = $cycleStatus
            ciRunsCount = $windowRuns.Count
            ciTotalMinutes = [Math]::Round($ciTotalMinutes, 1)
            ciAvgMinutes = $ciAvg
            ciPassRatePct = $ciPassRate
            ciStatus = $ciStatus
            costPerPrRub = $costPerPrRub
            costPerPrUsd = $costPerPrUsd
            costStatus = $costStatus
            calibrationStatus = $calibrationStatus
            calibrationBadge = $calibrationBadge
            oarMedianMinutes = $oarMedian
            oarStatus = $oarStatus
        }
        series = @{
            hourly = $hourlySeries
            daily = $dailyList
        }
        heatmap = @{
            hours = @(0..23)
            rows = $heatmapRows
        }
        bySize = @($windowBySizeMap.Values)
        byCategory = $byCategory
        items = $cappedItems
        plannerBaseline = @{
            minutesBySize = $plannerMinutes
            avgCiMinutesPerPr = $(if ($null -ne $baselineCiPerPr) { $baselineCiPerPr } else { 9.5 })
            ciMinutesSource = $(if ($null -ne $baselineCiPerPr) { 'telemetry' } else { 'default' })
            recentPrsPerActiveHour = $prsPerHour
            rateRub = $rateRub
            rubPerUsd = $rubPerUsd
        }
    }
}

Export-ModuleMember -Function Get-TaskSizeBucket, Get-TaskCategory, Get-Percentile, Measure-WorkSessions, Get-ProjectGitWorklog, Read-ProjectCiTelemetry, Read-ProjectWorklog, Get-ProjectVelocityReport
