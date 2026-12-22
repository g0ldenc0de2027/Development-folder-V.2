#Requires -Version 7.6
[CmdletBinding()]
param([string]$TempRoot = [IO.Path]::GetTempPath())

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

Import-Module (Join-Path $PSScriptRoot '..\scripts\lib\ProjectPeriod.psm1') -Force
Import-Module (Join-Path $PSScriptRoot '..\scripts\lib\ProjectVelocity.psm1') -Force
. (Join-Path $PSScriptRoot 'git-fixture-temp.ps1')

function Assert-VelocityEqual($Actual, $Expected, [string]$Message) {
    if ($Actual -ne $Expected) {
        throw "ASSERTION FAILED: $Message (expected '$Expected', actual '$Actual')"
    }
}

function Assert-VelocityTrue([bool]$Condition, [string]$Message) {
    if (!$Condition) {
        throw "ASSERTION FAILED: $Message"
    }
}

$utc = [TimeZoneInfo]::Utc
$msk = [TimeZoneInfo]::FindSystemTimeZoneById('Russian Standard Time')
$now = [DateTimeOffset]::Parse('2026-12-01T12:30:00Z', [Globalization.CultureInfo]::InvariantCulture)

# 1. Hourly ProjectPeriod & ProjectPeriodEvents backward compatibility
$h24 = Get-ProjectPeriod -TimeZone $msk -SnapshotAt $now -Hours 24 -Granularity hour
Assert-VelocityEqual $h24.Granularity 'hour' 'Get-ProjectPeriod sets Granularity=hour'
Assert-VelocityEqual $h24.Hours 24 'Get-ProjectPeriod records Hours=24'
Assert-VelocityEqual ($h24.EndUtc - $h24.StartUtc).TotalHours 24 'Get-ProjectPeriod hourly span is exact 24h'

foreach ($bad in @(
    { Get-ProjectPeriod -TimeZone $utc -SnapshotAt $now -Hours 5 },
    { Get-ProjectPeriod -TimeZone $utc -SnapshotAt $now -Hours 24 -Days 1 },
    { Get-ProjectPeriod -TimeZone $utc -SnapshotAt $now -Hours 24 -From ([DateOnly]::new(2026,12,1)) -Through ([DateOnly]::new(2026,12,1)) }
)) {
    $threw = $false
    try { & $bad | Out-Null } catch { $threw = $true }
    Assert-VelocityTrue $threw 'Invalid ProjectPeriod hourly combinations must throw'
}

$events = @(
    [pscustomobject]@{ ProjectId = 'vel'; SourceId = 'gh'; EventId = 'ev-1'; TaskId = 'T-101'; Type = 'merged'; At = $now.AddHours(-2) },
    [pscustomobject]@{ ProjectId = 'vel'; SourceId = 'gh'; EventId = 'ev-2'; TaskId = 'T-102'; Type = 'accepted'; At = $now.AddMinutes(-45) }
)
$evReport = Get-ProjectPeriodEvents -ProjectId 'vel' -Period $h24 -Events $events
Assert-VelocityEqual $evReport.totals.merged 1 'Hourly events preserve merged total'
Assert-VelocityEqual $evReport.totals.accepted 1 'Hourly events preserve accepted total'
Assert-VelocityTrue ($evReport.hours.Count -eq 2) 'Hourly events populate ordered hours dictionary'
Assert-VelocityTrue ([bool]$evReport.events[0].hour) 'Each event row includes local hour key'

# 2. Task size & category classification
Assert-VelocityEqual (Get-TaskSizeBucket -Added 20 -Deleted 10 -Files 2) 'S' 'Size S boundary'
Assert-VelocityEqual (Get-TaskSizeBucket -Added 30 -Deleted 10 -Files 4) 'M' 'Size M boundary by files > 3'
Assert-VelocityEqual (Get-TaskSizeBucket -Added 200 -Deleted 40 -Files 5) 'M' 'Size M boundary by LoC'
Assert-VelocityEqual (Get-TaskSizeBucket -Added 500 -Deleted 100 -Files 10) 'L' 'Size L boundary'
Assert-VelocityEqual (Get-TaskSizeBucket -Added 900 -Deleted 10 -Files 2) 'XL' 'Size XL by LoC > 800'
Assert-VelocityEqual (Get-TaskSizeBucket -Added 10 -Deleted 5 -Files 20) 'XL' 'Size XL by files > 15'

Assert-VelocityEqual (Get-TaskCategory -Subject 'fix: hook' -Paths @('.githooks/pre-push')) 'security/hooks' 'Security/hooks category priority'
Assert-VelocityEqual (Get-TaskCategory -Subject 'ci: gate' -Paths @('.github/workflows/quality-gate.yml')) 'ci' 'CI category'
Assert-VelocityEqual (Get-TaskCategory -Subject 'feat: ui' -Paths @('scripts/project-viewer.html')) 'viewer' 'Viewer category'
Assert-VelocityEqual (Get-TaskCategory -Subject 'feat: card' -Paths @('tasks/T-167.md', 'docs/note.md')) 'docs/tasks' 'Docs/tasks category'
Assert-VelocityEqual (Get-TaskCategory -Subject 'fix(core): null guard' -Paths @('scripts/kb.ps1')) 'fix' 'Conventional fix fallback'
Assert-VelocityEqual (Get-TaskCategory -Subject 'feat(cli): command' -Paths @('scripts/kb.ps1')) 'feat' 'Conventional feat fallback'

# 3. Session clustering & explicit worklog override
$emptySess = Measure-WorkSessions -TimestampsUtc @()
Assert-VelocityEqual $emptySess.status 'unavailable' 'Empty timestamps -> unavailable'
$t0 = $now.AddHours(-5)
$ts = @($t0, $t0.AddMinutes(20), $t0.AddMinutes(50), $t0.AddHours(3))
$estSess = Measure-WorkSessions -TimestampsUtc $ts -GapMinutes 35 -StartPadMinutes 15
Assert-VelocityEqual $estSess.status 'estimated' 'Clustered heuristic sessions report estimated'
Assert-VelocityEqual $estSess.sessionCount 2 'Gap > 35m splits timestamps into 2 sessions'
# Session 1: 50 + 15 = 65 min; Session 2: 15 min => 80 min
Assert-VelocityEqual $estSess.activeMinutes 80 'Active minutes sum (65 + 15 = 80)'

$exactOnly = Measure-WorkSessions -TimestampsUtc @($t0.AddMinutes(10)) -ExplicitIntervals @(
    @{ startUtc = $t0; endUtc = $t0.AddMinutes(40) }
)
Assert-VelocityEqual $exactOnly.status 'exact' 'Explicit interval covering all commits reports exact'
Assert-VelocityEqual $exactOnly.activeMinutes 40 'Explicit interval preserves exact 40 min'

$mixedSess = Measure-WorkSessions -TimestampsUtc @($t0.AddMinutes(10), $t0.AddHours(3)) -ExplicitIntervals @(
    @{ startUtc = $t0; endUtc = $t0.AddMinutes(40) }
)
Assert-VelocityEqual $mixedSess.status 'partial' 'Mixed explicit + uncovered timestamps reports partial'
Assert-VelocityEqual $mixedSess.activeMinutes 55 'Mixed active minutes = 40 + 15'

# 4. Temp Git fixture, Telemetry, Worklog & Security rejections
$savedGitEnv = @{}
foreach ($envName in @(Get-ChildItem Env: | Where-Object Name -like 'GIT_*' | ForEach-Object Name)) {
    $savedGitEnv[$envName] = [Environment]::GetEnvironmentVariable($envName, 'Process')
    Remove-Item -LiteralPath "Env:$envName"
}
$fixtureRoot = Join-Path ([IO.Path]::GetFullPath($TempRoot)) ('velocity-reg-' + [guid]::NewGuid().ToString('N'))
New-GitFixtureTempDirectory -Path $fixtureRoot
try {
    $env:GIT_CONFIG_NOSYSTEM = '1'
    $env:GIT_CONFIG_GLOBAL = Join-Path $PSScriptRoot '..\config\git-empty.config'
    $repoDir = Join-Path $fixtureRoot 'repo'
    [void][IO.Directory]::CreateDirectory($repoDir)
    & git -C $repoDir init -q
    & git -C $repoDir config user.name 'Test Bot'
    & git -C $repoDir config user.email 'test@users.noreply.github.com'
    & git -C $repoDir config core.quotepath false

    $tasksDir = Join-Path $repoDir 'tasks'
    $scriptsDir = Join-Path $repoDir 'scripts'
    [void][IO.Directory]::CreateDirectory($tasksDir)
    [void][IO.Directory]::CreateDirectory($scriptsDir)

    $env:GIT_AUTHOR_DATE = $now.AddHours(-30).ToString('o')
    $env:GIT_COMMITTER_DATE = $now.AddHours(-30).ToString('o')
    [IO.File]::WriteAllText((Join-Path $tasksDir 'T-100-init.md'), "# T-100`nInit doc`n", [Text.UTF8Encoding]::new($false))
    & git -C $repoDir add -A
    & git -C $repoDir commit -q -m 'docs(tasks): init T-100 (#10)'

    $env:GIT_AUTHOR_DATE = $now.AddHours(-3).ToString('o')
    $env:GIT_COMMITTER_DATE = $now.AddHours(-3).ToString('o')
    [IO.File]::WriteAllText((Join-Path $scriptsDir 'project-viewer.ps1'), "Write-Output 'v1'`nWrite-Output 'v2'`n", [Text.UTF8Encoding]::new($false))
    & git -C $repoDir add -A
    & git -C $repoDir commit -q -m 'feat(viewer): improve render for T-101 (#11)'

    $env:GIT_AUTHOR_DATE = $now.AddMinutes(-30).ToString('o')
    $env:GIT_COMMITTER_DATE = $now.AddMinutes(-30).ToString('o')
    [IO.File]::WriteAllBytes((Join-Path $scriptsDir 'asset.bin'), [byte[]]@(0, 1, 2, 3, 255))
    & git -C $repoDir add -A
    & git -C $repoDir commit -q -m 'fix(core): binary asset for T-102 (#12)'

    Remove-Item Env:GIT_AUTHOR_DATE -ErrorAction SilentlyContinue
    Remove-Item Env:GIT_COMMITTER_DATE -ErrorAction SilentlyContinue

    $gitLog = Get-ProjectGitWorklog -RepositoryRoot $repoDir
    Assert-VelocityEqual $gitLog.state 'available' 'Git fixture log is available'
    Assert-VelocityEqual $gitLog.commits.Count 3 'Git fixture captures all 3 commits'
    # Verify cache hit matches exact same HeadSha
    $gitLogCached = Get-ProjectGitWorklog -RepositoryRoot $repoDir -HeadSha $gitLog.headSha
    Assert-VelocityEqual $gitLogCached.commits.Count 3 'Cached git worklog returns same commit count'

    # Binary commit handling
    $binCommit = $gitLog.commits[0]
    Assert-VelocityEqual $binCommit.taskId 'T-102' 'Task ID parsed from commit subject'
    Assert-VelocityEqual $binCommit.prNumber 12 'PR number parsed from commit subject'
    Assert-VelocityEqual $binCommit.files 1 'Binary file counted as 1 changed file'
    Assert-VelocityEqual $binCommit.added 0 'Binary numstat - maps to 0 added lines'

    # Telemetry & Worklog JSON files + strict security checks
    $telemetryPath = Join-Path $fixtureRoot 'telemetry.json'
    @{
        schemaVersion = 1
        projectId = 'demo'
        pulls = @(
            @{ number = 11; taskId = 'T-101'; createdAt = $now.AddHours(-3).AddMinutes(-20).ToString('o'); mergedAt = $now.AddHours(-3).ToString('o') },
            @{ number = 12; taskId = 'T-102'; createdAt = $now.AddMinutes(-60).ToString('o'); mergedAt = $now.AddMinutes(-30).ToString('o') }
        )
        workflowRuns = @(
            @{ id = 5001; name = 'quality-gate'; conclusion = 'success'; createdAt = $now.AddHours(-3).AddMinutes(-10).ToString('o'); updatedAt = $now.AddHours(-3).AddMinutes(-1).ToString('o'); durationSeconds = 540; pullNumbers = @(11) },
            @{ id = 5002; name = 'quality-gate'; conclusion = 'success'; createdAt = $now.AddMinutes(-42).ToString('o'); updatedAt = $now.AddMinutes(-32).ToString('o'); durationSeconds = 600; pullNumbers = @(12) }
        )
    } | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $telemetryPath -Encoding utf8

    $worklogPath = Join-Path $fixtureRoot 'worklog.json'
    @{
        schemaVersion = 1
        projectId = 'demo'
        entries = @(
            @{ startAt = $now.AddHours(-4).ToString('o'); endAt = $now.AddHours(-3).ToString('o'); taskId = 'T-101'; note = 'Viewer block' }
        )
    } | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath $worklogPath -Encoding utf8

    $telObj = Read-ProjectCiTelemetry -Path $telemetryPath -ProjectId 'demo'
    $wlogObj = Read-ProjectWorklog -Path $worklogPath -ProjectId 'demo'
    Assert-VelocityEqual $telObj.pulls.Count 2 'Telemetry loads 2 PRs'
    Assert-VelocityEqual $wlogObj.entries.Count 1 'Worklog loads 1 explicit interval'

    # Reject bad projectId / duplicate properties / junctions
    $dupJson = Join-Path $fixtureRoot 'dup.json'
    [IO.File]::WriteAllText($dupJson, '{"schemaVersion":1,"schemaVersion":1,"projectId":"demo","entries":[]}')
    $dupRejected = $false
    try { $null = Read-ProjectWorklog -Path $dupJson -ProjectId 'demo' } catch { $dupRejected = $true }
    Assert-VelocityTrue $dupRejected 'Duplicate JSON properties rejected'

    $badProjRejected = $false
    try { $null = Read-ProjectCiTelemetry -Path $telemetryPath -ProjectId 'other' } catch { $badProjRejected = $true }
    Assert-VelocityTrue $badProjRejected 'Mismatched projectId telemetry rejected'

    $junctionDir = Join-Path $fixtureRoot 'junc-dir'
    $realSub = Join-Path $fixtureRoot 'real-sub'
    [void][IO.Directory]::CreateDirectory($realSub)
    [IO.File]::Copy($telemetryPath, (Join-Path $realSub 'tel.json'))
    [void](New-Item -ItemType Junction -Path $junctionDir -Target $realSub)
    $reparseRejected = $false
    try { $null = Read-ProjectCiTelemetry -Path (Join-Path $junctionDir 'tel.json') -ProjectId 'demo' } catch { $reparseRejected = $true }
    Assert-VelocityTrue $reparseRejected 'Reparse point directory in telemetry path rejected'

    # 5. Full report across 24h (with/without telemetry) and all-time
    $reportNoTel = Get-ProjectVelocityReport -ProjectId 'demo' -RepositoryRoots @($repoDir) -TimeZone $msk `
        -SnapshotAt $now -Window '24h' -GapMinutes 35
    Assert-VelocityEqual $reportNoTel.window.granularity 'hour' '24h window uses hour granularity'
    Assert-VelocityEqual $reportNoTel.kpi.mergedPrs 2 '24h window counts 2 recent PRs'
    Assert-VelocityEqual $reportNoTel.kpi.deltaMergedPct 100 'Prior 24h had 1 PR -> +100% delta'
    Assert-VelocityEqual $reportNoTel.kpi.cycleTimeStatus 'unavailable' 'Without telemetry cycleTimeStatus is unavailable'
    Assert-VelocityEqual $reportNoTel.kpi.ciStatus 'unavailable' 'Without telemetry ciStatus is unavailable'
    Assert-VelocityTrue ($reportNoTel.series.hourly.Count -ge 24) 'Hourly series populates >= 24 hourly buckets'
    Assert-VelocityEqual $reportNoTel.heatmap.rows.Count 7 'Heatmap has 7 weekday rows'
    Assert-VelocityEqual $reportNoTel.heatmap.rows[0].cells.Count 24 'Each heatmap row has 24 hour cells'
    Assert-VelocityTrue ($null -ne $reportNoTel.plannerBaseline.minutesBySize.S.p50) 'Planner baseline populates S P50'

    $costConfig = @{ rateRub = 2000; exchangeRateMode = 'manual'; rubPerUsd = 92 }
    $reportWithTel = Get-ProjectVelocityReport -ProjectId 'demo' -RepositoryRoots @($repoDir) -TimeZone $msk `
        -SnapshotAt $now -Window '24h' -GapMinutes 35 -HistoryEvents $events -HistoryState 'readable' `
        -Telemetry $telObj -TelemetryState 'readable' -Worklog $wlogObj -WorklogState 'readable' `
        -CostConfig $costConfig
    Assert-VelocityEqual $reportWithTel.kpi.cycleTimeStatus 'exact' 'With telemetry cycleTimeStatus is exact'
    Assert-VelocityEqual $reportWithTel.kpi.cycleTimeP50Minutes 25 'Cycle times (20, 30) give P50=25'
    Assert-VelocityEqual $reportWithTel.kpi.ciStatus 'exact' 'With telemetry ciStatus is exact'
    Assert-VelocityEqual $reportWithTel.kpi.ciRunsCount 2 'With telemetry counts 2 CI runs'
    Assert-VelocityEqual $reportWithTel.kpi.ciTotalMinutes 19 'Total CI minutes = 9 + 10 = 19'
    Assert-VelocityEqual $reportWithTel.kpi.ciPassRatePct 100 'Pass rate = 100%'
    Assert-VelocityEqual $reportWithTel.kpi.activeTimeStatus 'partial' 'Mixed worklog + heuristic -> partial'
    Assert-VelocityTrue ($null -ne $reportWithTel.kpi.costPerPrRub) 'Cost per PR RUB computed when rateRub provided'
    $hourlyCiSum = [Math]::Round((($reportWithTel.series.hourly | ForEach-Object { [double]$_.ciMinutes } | Measure-Object -Sum).Sum), 1)
    Assert-VelocityEqual $hourlyCiSum 19.0 'series.hourly ciMinutes matches kpi.ciTotalMinutes without double counting'

    $reportAll = Get-ProjectVelocityReport -ProjectId 'demo' -RepositoryRoots @($repoDir) -TimeZone $msk `
        -SnapshotAt $now -Window 'all'
    Assert-VelocityEqual $reportAll.kpi.commits 3 'All window includes all 3 commits'
    Assert-VelocityTrue ($null -eq $reportAll.kpi.deltaMergedPct) 'All window sets deltaMergedPct to null'

    # 6. T-204 Regressions: DST spring-forward grid alignment, in-session $diff, costPerPrUsd PR denom, bounded cache, custom <=366d cap
    $nyTz = [TimeZoneInfo]::FindSystemTimeZoneById('Eastern Standard Time')
    $dstSnap = [DateTimeOffset]::Parse('2026-03-08T10:00:00Z', [Globalization.CultureInfo]::InvariantCulture)
    $dstRepo = Join-Path $fixtureRoot 'dst-repo'
    [void][IO.Directory]::CreateDirectory($dstRepo)
    & git -C $dstRepo init -q
    & git -C $dstRepo config user.name 'Test Bot'
    & git -C $dstRepo config user.email 'test@users.noreply.github.com'
    foreach ($minOff in @(-100, -98, -96)) { # 08:20Z, 08:22Z, 08:24Z => 04:20..04:24 EDT after DST spring-forward (06:59Z -> 03:00 EDT)
        $tsCommit = $dstSnap.AddMinutes($minOff).ToString('o')
        $env:GIT_AUTHOR_DATE = $tsCommit
        $env:GIT_COMMITTER_DATE = $tsCommit
        $fn = Join-Path $dstRepo ("f_$minOff.txt")
        [IO.File]::WriteAllText($fn, "data $minOff`n", [Text.UTF8Encoding]::new($false))
        & git -C $dstRepo add -A
        & git -C $dstRepo commit -q -m "feat: dst step $minOff (#20)"
    }
    Remove-Item Env:GIT_AUTHOR_DATE, Env:GIT_COMMITTER_DATE -ErrorAction SilentlyContinue
    $fakeCostSnap = [pscustomobject]@{
        state = 'available'
        exchange = $null
        values = [pscustomobject]@{ confirmed = [pscustomobject]@{ aiUsd = 10.0 } }
    }
    $dstRep = Get-ProjectVelocityReport -ProjectId 'dst' -RepositoryRoots @($dstRepo) -TimeZone $nyTz `
        -SnapshotAt $dstSnap -Window '12h' -GapMinutes 45 -StartPadMinutes 15 -CostSnapshot $fakeCostSnap
    $b04 = @($dstRep.series.hourly | Where-Object { $_.key -ceq '2026-03-08T04' })
    Assert-VelocityTrue ($b04.Count -eq 1 -and $b04[0].commits -eq 3) 'DST spring-forward hourly grid aligns 2026-03-08T04 EDT bucket with commits'
    $estSum = [Math]::Round((($dstRep.items | ForEach-Object { [double]$_.estMinutes } | Measure-Object -Sum).Sum), 1)
    Assert-VelocityEqual $estSum 19.0 'In-session subsequent commits use exact diff without StartPadMinutes floor (15+2+2=19)'
    Assert-VelocityEqual $dstRep.kpi.costPerPrUsd 10.0 'costPerPrUsd divides confirmed AI USD by unique PR count rather than raw commits'

    # Bounded worklog cache retains 1 entry per repository root when HEAD moves
    $env:GIT_AUTHOR_DATE = $dstSnap.AddMinutes(-20).ToString('o')
    $env:GIT_COMMITTER_DATE = $dstSnap.AddMinutes(-20).ToString('o')
    [IO.File]::WriteAllText((Join-Path $dstRepo 'extra.txt'), "extra`n", [Text.UTF8Encoding]::new($false))
    & git -C $dstRepo add -A
    & git -C $dstRepo commit -q -m 'feat: advance head (#21)'
    Remove-Item Env:GIT_AUTHOR_DATE, Env:GIT_COMMITTER_DATE -ErrorAction SilentlyContinue
    $null = Get-ProjectGitWorklog -RepositoryRoot $dstRepo
    $cacheEntries = & (Get-Module ProjectVelocity) { param($r) @($script:GitWorklogCache.Keys | Where-Object { $_ -like "*$($r.ToUpperInvariant())*" }).Count } $dstRepo
    Assert-VelocityEqual $cacheEntries 1 'GitWorklogCache bounds to 1 entry per repository root when HEAD advances'

    $tooWide = $false
    try {
        $null = Get-ProjectVelocityReport -ProjectId 'dst' -RepositoryRoots @($dstRepo) -TimeZone $nyTz `
            -SnapshotAt $dstSnap -Window 'custom' -From '2024-01-01' -Through '2026-03-08'
    } catch {
        $tooWide = ($_.Exception.Message -ceq 'VELOCITY_INVALID_CUSTOM_RANGE')
    }
    Assert-VelocityTrue $tooWide 'Custom window rejects spans wider than 366 days fail-closed'

    Assert-VelocityTrue ($dstRep.kpi.calibrationStatus -ceq 'CALIBRATING' -and $dstRep.kpi.calibrationBadge.Contains('CALIBRATING') -and $dstRep.kpi.oarStatus -ceq 'UNAVAILABLE') 'T-236 ProjectVelocity attaches CALIBRATING (n<15) and OAR KPI metadata cleanly'
} finally {
    Remove-Item Env:GIT_AUTHOR_DATE, Env:GIT_COMMITTER_DATE, Env:GIT_CONFIG_NOSYSTEM, Env:GIT_CONFIG_GLOBAL -ErrorAction SilentlyContinue
    foreach ($envName in $savedGitEnv.Keys) {
        [Environment]::SetEnvironmentVariable($envName, $savedGitEnv[$envName], 'Process')
    }
    if (Test-Path -LiteralPath (Join-Path $fixtureRoot 'junc-dir')) {
        [IO.Directory]::Delete((Join-Path $fixtureRoot 'junc-dir'))
    }
    Remove-GitFixtureTempDirectory -Path $fixtureRoot
}

Write-Output 'PASS: project velocity regressions passed'

$t487Checks = Join-Path $PSScriptRoot 'df-t487-desk-workflow-mcp-checks.ps1'
& (Join-Path $PSHOME 'pwsh.exe') -NoLogo -NoProfile -File $t487Checks
if ($LASTEXITCODE -ne 0) {
    throw "T487_CHECKS_FAILED:exit=$LASTEXITCODE"
}
