#Requires -Version 7.6
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

. (Join-Path $PSScriptRoot 'git-fixture-temp.ps1')

. (Join-Path $PSScriptRoot 'df-json-contracts.ps1')

function Assert-That([bool]$Condition, [string]$Name) {
    if (-not $Condition) { throw "FAIL: $Name" }
    Write-Host "PASS: $Name"
}

function Invoke-DfProcess {
    param(
        [Parameter(Mandatory)][string[]]$Arguments,
        [string]$DfScript = (Join-Path $PSScriptRoot '../scripts/df.ps1')
    )
    $pwshExe = (Get-Process -Id $PID).Path
    $dfScript = (Resolve-Path -LiteralPath $DfScript).Path
    $psi = [Diagnostics.ProcessStartInfo]::new($pwshExe)
    $psi.UseShellExecute = $false
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.StandardOutputEncoding = [Text.UTF8Encoding]::new($false)
    $psi.StandardErrorEncoding = $psi.StandardOutputEncoding
    foreach ($name in @($psi.Environment.Keys)) {
        if ($name.StartsWith('GIT_', [StringComparison]::OrdinalIgnoreCase)) {
            $null = $psi.Environment.Remove($name)
        }
    }
    $psi.Environment['GCM_INTERACTIVE'] = 'never'
    foreach ($arg in (@('-NoLogo', '-NoProfile', '-NonInteractive', '-File', $dfScript) + $Arguments)) {
        $psi.ArgumentList.Add($arg)
    }
    $proc = [Diagnostics.Process]::Start($psi)
    try {
        $stdout = $proc.StandardOutput.ReadToEndAsync()
        $stderr = $proc.StandardError.ReadToEndAsync()
        if (-not $proc.WaitForExit(180000)) {
            try { if (-not $proc.HasExited) { $proc.Kill($true) } } catch { $null = $_.Exception.Message }
            throw 'DF_TEST_TIMEOUT'
        }
        return [pscustomobject]@{
            ExitCode = $proc.ExitCode
            StdOut   = $stdout.GetAwaiter().GetResult()
            StdErr   = $stderr.GetAwaiter().GetResult()
        }
    } finally {
        $proc.Dispose()
    }
}

function Invoke-TestGit {
    param(
        [Parameter(Mandatory)][string]$Dir,
        [Parameter(Mandatory)][string[]]$Args,
        [string]$EmptyCfg
    )
    $gitExe = (Get-Command git -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
    $psi = [Diagnostics.ProcessStartInfo]::new($gitExe)
    $psi.UseShellExecute = $false
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.StandardOutputEncoding = [Text.UTF8Encoding]::new($false)
    $psi.StandardErrorEncoding = $psi.StandardOutputEncoding
    foreach ($name in @($psi.Environment.Keys)) {
        if ($name.StartsWith('GIT_', [StringComparison]::OrdinalIgnoreCase)) {
            $null = $psi.Environment.Remove($name)
        }
    }
    if (-not [string]::IsNullOrWhiteSpace($EmptyCfg)) {
        $psi.Environment['GIT_CONFIG_NOSYSTEM'] = '1'
        $psi.Environment['GIT_CONFIG_GLOBAL'] = $EmptyCfg
    }
    $psi.Environment['GCM_INTERACTIVE'] = 'never'
    $psi.Environment['LC_ALL'] = 'C'
    foreach ($a in (@('-C', $Dir) + $Args)) { $psi.ArgumentList.Add($a) }
    $proc = [Diagnostics.Process]::Start($psi)
    $out = $proc.StandardOutput.ReadToEnd()
    $err = $proc.StandardError.ReadToEnd()
    $null = $proc.WaitForExit(30000)
    if ($proc.ExitCode -ne 0) { throw "GIT_FIXTURE_FAILED ($($Args -join ' ')): $err" }
    $out.Trim()
}

$repoRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$emptyCfg = (Resolve-Path -LiteralPath (Join-Path $repoRoot 'config/git-empty.config')).Path
$utf8 = [Text.UTF8Encoding]::new($false, $true)

# Exercise unavailable rows without removing a directory or forcing a Git error.
$cliAst = [Management.Automation.Language.Parser]::ParseFile((Join-Path $repoRoot 'scripts/df.ps1'), [ref]$null, [ref]$null)
$helpersAst = [Management.Automation.Language.Parser]::ParseFile((Join-Path $repoRoot 'scripts/lib/DfCliHelpers.psm1'), [ref]$null, [ref]$null)
$itemBody = $helpersAst.Find({
    param($n)
    $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -ceq 'Get-DfTaskListItem'
}, $true).Body.GetScriptBlock()
$row = [ordered]@{ path = 'example'; branch = 'main'; head = 'abc'; bare = $false }
$missing = & $itemBody -Entry $row -GitStatus $null
$unknown = & $itemBody -Entry $row -GitStatus ([pscustomobject]@{ ExitCode = 1; StdOut = '' })
Assert-That ($missing.state -ceq 'missing' -and $missing.clean -is [bool] -and -not $missing.clean -and -not $missing.statusChecked) 'df task list does not report a missing worktree as clean'
Assert-That ($unknown.state -ceq 'unknown' -and -not $unknown.clean -and -not $unknown.statusChecked) 'df task list does not report a failed status as dirty'

# R-046: inspect the actual catch constants and render synthetic reports, without probing the host.
& {
    $feedbackCatch = $cliAst.Find({
        param($n)
        $n -is [Management.Automation.Language.CatchClauseAst] -and $n.Extent.Text.Contains('$checks.templateFeedback')
    }, $true)
    $entry = $feedbackCatch.Find({ param($n) $n -is [Management.Automation.Language.HashtableAst] }, $true)
    $feedback = [ordered]@{}
    foreach ($pair in $entry.KeyValuePairs) {
        if ($pair.Item1.Value -cin 'pass', 'mode') {
            $feedback[$pair.Item1.Value] = $pair.Item2.PipelineElements[0].Expression.SafeGetValue()
        }
    }
    Assert-That ($feedback.mode -ceq 'error' -and $feedback.pass -is [bool] -and -not $feedback.pass) 'R-046 feedback errors are not successful checks'

    $formatter = $helpersAst.Find({
        param($n)
        $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -ceq 'Write-DoctorReport'
    }, $true).Body.Find({ param($n) $n -is [Management.Automation.Language.ScriptBlockExpressionAst] }, $true).ScriptBlock.GetScriptBlock()
    $checks = [ordered]@{ longPaths = @{ pass = $true; status = 'warn' }; templateFeedback = $feedback }
    $report = [ordered]@{ mode = 'standard'; status = 'pass'; checks = $checks }
    $lines = @(& $formatter $report)
    Assert-That ($lines[0] -clike 'df doctor (standard) * PASS' -and $lines -ccontains '  [WARN] longPaths' -and
        $lines -ccontains '  [ERROR] templateFeedback') 'R-046 advisory labels preserve the overall verdict'
    $report.status = 'fail'
    $checks.runtime = @{ pass = $false }
    $checks.longPaths.status = 'enabled'
    $checks.templateFeedback = @{ pass = $true; mode = 'copy' }
    $lines = @(& $formatter $report)
    Assert-That ($lines[0] -clike 'df doctor (standard) * FAIL' -and $lines -ccontains '  [FAIL] runtime' -and
        $lines -ccontains '  [PASS] longPaths' -and $lines -ccontains '  [PASS] templateFeedback') 'R-046 required failures and healthy diagnostics keep their labels'

    foreach ($case in @(
        @{ mode = 'deep';    sync = @{ pass = $true;  checked = $false; status = 'no_remote_main' }; mark = 'SKIP' }
        @{ mode = 'release'; sync = @{ pass = $false; checked = $false; status = 'no_remote_main' }; mark = 'FAIL' }
        @{ mode = 'deep';    sync = @{ pass = $false; checked = $false; status = 'fetch_failed' }; mark = 'FAIL' }
        @{ mode = 'deep';    sync = @{ pass = $true;  checked = $true;  status = 'synced' }; mark = 'PASS' }
        @{ mode = 'deep';    sync = @{ pass = $false; checked = $true;  status = 'behind_origin_main' }; mark = 'FAIL' }
    )) {
        $status = if ($case.sync.pass) { 'pass' } else { 'fail' }
        $report = @{ mode = $case.mode; status = $status; checks = @{ baseSync = $case.sync } }
        $lines = @(& $formatter $report)
        Assert-That ($lines -ccontains "  [$($case.mark)] baseSync") "R-046 baseSync $($case.mode) $($case.sync.status)"
    }
    foreach ($incomplete in @(@{ pass = $true; status = 'no_remote_main' }, @{ pass = $true; checked = 0; status = 'no_remote_main' })) {
        $report = @{ mode = 'deep'; status = 'pass'; checks = @{ baseSync = $incomplete } }
        $lines = @(& $formatter $report)
        Assert-That ($lines -cnotcontains '  [SKIP] baseSync') 'R-046 only explicit Boolean checked=false can be skipped'
    }
}

# T-339: compare individual rows as well as totals so swapped statuses cannot pass.
$statusRoot = Join-Path ([IO.Path]::GetTempPath()) ('df-t339-' + [guid]::NewGuid().ToString('N'))
New-GitFixtureTempDirectory $statusRoot
try {
    $tasks = Join-Path $statusRoot 'tasks'
    [void][IO.Directory]::CreateDirectory($tasks)
    $cases = @(
        @('unknown',     '```md', '- Статус: blocked', '```'),
        @('done',        '~~~', '## Статус', 'blocked', '~~~', 'Статус: done'),
        @('blocked',     '```', 'Статус: done', '```', '- Статус: blocked'),
        @('review',      '   ~~~~text', '~~~', 'Статус: done', '~~~~~  ', '* **Статус:** `REVIEW`'),
        @('merged',      '```', '~~~', 'Статус: done', '``` extra', 'Статус: open', '```', '## Статус', '', 'merged'),
        @('unknown',     '## Статус', '~~~', 'Статус: done', '~~~', 'merged'),
        @('unknown',     '````', '```', 'Статус: blocked'),
        @('unknown',     'Статус:', 'blocked'),
        @('unknown',     '> Статус: blocked', 'Пример: Статус: done'),
        @('unknown',     'Раздел без статуса'),
        @('queued',      'Статус: queued', '- Статус: blocked'),
        @('blocked',     '* Статус: blocked'),
        @('blocked',     "-`t**Статус:** **blocked**"),
        @('in_progress', '**Статус:** `in_progress`'),
        @('custom-v2',   'статус: Custom-v2'),
        @('blocked_later', 'Статус: blocked_later'),
        @('done',        "~~~`r`nСтатус: blocked`r`n~~~`r`nСтатус: done"),
        @('review',      "~~~`rСтатус: done`r~~~`rСтатус: review")
    )
    $expectedCounts = @{}
    for ($i = 0; $i -lt $cases.Count; $i++) {
        $id = 'T-{0:000}' -f ($i + 1)
        $expected = $cases[$i][0]
        $expectedCounts[$expected] = 1 + [int]$expectedCounts[$expected]
        $body = $cases[$i][1..($cases[$i].Count - 1)] -join "`n"
        [IO.File]::WriteAllText((Join-Path $tasks "$id-card.md"), "# $id`n$body`n", $utf8)
    }
    $index = Invoke-DfProcess -Arguments @('task', 'index', '-DryRun', '-Json', '-ProjectRoot', $statusRoot)
    Assert-That ($index.ExitCode -eq 0 -and -not (Test-Path -LiteralPath (Join-Path $tasks 'INDEX.md'))) 'T-339: task index dry run does not write an index'
    $result = Read-DfJsonObject $index.StdOut 'task index' -AsHashtable
    Assert-That ($result.status -ceq 'dry_run' -and $null -eq $result.outPath -and $result.totalTasks -eq $cases.Count -and $result.skippedCount -eq 0) 'T-339: dry run covers all cards'
    $wrongRows = for ($i = 0; $i -lt $cases.Count; $i++) {
        $id = 'T-{0:000}' -f ($i + 1)
        if (-not $result.markdown.Contains("| $id | $($cases[$i][0]) |")) { $id }
    }
    Assert-That ($null -eq $wrongRows) "T-339: statuses outside code fences ($($cases.Count) cards); mismatches: $($wrongRows -join ', ')"
    Assert-That ($result.statusCounts.Count -eq $expectedCounts.Count) 'T-339: no extra statuses'
    foreach ($key in $expectedCounts.Keys) {
        Assert-That ($result.statusCounts[$key] -eq $expectedCounts[$key]) "T-339: exact count for $key"
    }
} finally {
    Remove-GitFixtureTempDirectory $statusRoot
}

# Ticket scenarios run before broader CLI smoke tests so their failures are reported independently.
$ticketRoot = Join-Path ([IO.Path]::GetTempPath()) ('df-t248-' + [guid]::NewGuid().ToString('N').Substring(0, 12))
New-GitFixtureTempDirectory $ticketRoot
try {
    $ticketFailures = [Collections.Generic.List[string]]::new()
    $projectRoot = Join-Path $ticketRoot 'synthetic-private-path'
    $configDir = Join-Path $projectRoot 'config'
    $fixtureScripts = Join-Path $ticketRoot 'scripts'
    $fixtureLib = Join-Path $fixtureScripts 'lib'
    [void][IO.Directory]::CreateDirectory($configDir)
    [void][IO.Directory]::CreateDirectory($fixtureScripts)
    [void][IO.Directory]::CreateDirectory($fixtureLib)

    # Exercise the real process timeout with short limits and deterministic fixture children.
    $helpersSource = [IO.File]::ReadAllText((Join-Path $repoRoot 'scripts/lib/DfCliHelpers.psm1'), $utf8)
    $shortTimeoutHelpers = $helpersSource.Replace('WaitForExit(180000)', 'WaitForExit(3000)')
    if ($shortTimeoutHelpers -ceq $helpersSource) { throw 'DF_TEST_TIMEOUT_FIXTURE_NOT_PATCHED' }
    [IO.File]::WriteAllText((Join-Path $fixtureLib 'DfCliHelpers.psm1'), $shortTimeoutHelpers, $utf8)
    [IO.File]::Copy((Join-Path $repoRoot 'scripts/lib/GitIdentity.psm1'), (Join-Path $fixtureLib 'GitIdentity.psm1'), $true)
    [void][IO.Directory]::CreateDirectory((Join-Path $ticketRoot 'config'))
    [IO.File]::Copy((Join-Path $repoRoot 'config/git-empty.config'), (Join-Path $ticketRoot 'config/git-empty.config'), $true)

    $source = [IO.File]::ReadAllText((Join-Path $repoRoot 'scripts/df.ps1'), $utf8)
    $fixtureDf = Join-Path $fixtureScripts 'df.ps1'
    $fixtureSource = $source.Replace("'task-worktree-audit.ps1'", "'worktree-check.fixture.ps1'")
    if ($fixtureSource -ceq $source) { throw 'DF_TEST_WORKTREE_AUDIT_FIXTURE_NOT_PATCHED' }
    [IO.File]::WriteAllText($fixtureDf, $fixtureSource, $utf8)
    [IO.File]::WriteAllText((Join-Path $fixtureScripts 'verify-runtime.ps1'), 'exit 0', $utf8)
    [IO.File]::WriteAllText((Join-Path $fixtureScripts 'worktree-check.fixture.ps1'), 'exit 1', $utf8)
    [IO.File]::WriteAllText((Join-Path $fixtureScripts 'kb.ps1'),
        'Start-Sleep -Seconds 60', $utf8)
    try {
        $timeout = Invoke-DfProcess -DfScript $fixtureDf -Arguments @('doctor', '-Release', '-Json', '-ProjectRoot', $projectRoot)
        $timeoutData = Read-DfJsonObject $timeout.StdOut 'doctor timeout' -AsHashtable
        Assert-That ($timeout.ExitCode -ne 0 -and $timeoutData['mode'] -ceq 'release' -and
            $timeoutData['status'] -ceq 'timeout' -and $timeoutData['errorCode'] -ceq 'DF_SUBPROCESS_TIMEOUT' -and
            $timeoutData['stage'] -ceq 'kbDoctor' -and $timeoutData['command'] -ceq 'pwsh -NoLogo -NoProfile -NonInteractive -File kb.ps1' -and
            $timeoutData['completedChecks'] -is [array] -and
            ($timeoutData['completedChecks'] -join ',') -ceq 'runtime,worktreeAudit' -and
            $timeoutData['checks']['runtime']['pass'] -eq $true -and $timeoutData['checks']['worktreeAudit']['pass'] -eq $false -and
            -not $timeoutData['checks'].Contains('kbDoctor')) 'A03-10 df doctor returns timeout JSON with partial results and a sanitized command'
    } catch {
        $ticketFailures.Add('A03-10 timeout JSON with partial results')
        Write-Host "FAIL: A03-10 timeout JSON with partial results ($($_.Exception.Message))"
    }

    $null = Invoke-TestGit -Dir $projectRoot -Args @('init', '--initial-branch=main') -EmptyCfg $emptyCfg
    $null = Invoke-TestGit -Dir $projectRoot -Args @('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
        'commit', '--allow-empty', '-m', 'seed') -EmptyCfg $emptyCfg
    $fixturePolicyDir = Join-Path $configDir 'github'
    [void][IO.Directory]::CreateDirectory($fixturePolicyDir)
    [IO.File]::Copy((Join-Path $repoRoot 'config/github/repository.json'), (Join-Path $fixturePolicyDir 'repository.json'))
    [IO.File]::Copy((Join-Path $repoRoot 'config/runtime-support.json'), (Join-Path $configDir 'runtime-support.json'))
    $syncRes = Invoke-DfProcess -Arguments @('task', 'sync', '-ProjectRoot', $projectRoot, '-Json')
    $syncObj = Read-DfJsonObject $syncRes.StdOut 'task sync'
    Assert-That ($syncRes.ExitCode -eq 0 -and $syncObj.PSObject.Properties.Name -ccontains 'isSynced') 'df task sync -Json reports base sync state'
    $listRes = Invoke-DfProcess -Arguments @('task', 'list', '-ProjectRoot', $projectRoot, '-Json')
    Assert-That ($listRes.ExitCode -eq 0) 'df task list -Json exits 0'
    $listData = Read-DfJsonObject $listRes.StdOut 'task list'
    Assert-That ($listData.count -ge 1) 'df task list enumerates worktrees'
    Assert-That ($listData.count -eq 1 -and -not $listData.worktrees[0].bare -and
        $listData.worktrees[0].statusChecked) 'df task list keeps the ordinary non-bare primary worktree'

    $verRes = Invoke-DfProcess -Arguments @('version', '-ProjectRoot', $projectRoot, '-Json')
    Assert-That ($verRes.ExitCode -eq 0) 'df version -Json exits 0'
    $ver = Read-DfJsonObject $verRes.StdOut 'version'
    Assert-That ($ver.cliVersion -ceq '1.0.0-v3.28' -and $ver.powerShell -and $ver.repository -ceq 'g0ldenc0de2027/Development-folder-V.2' -and $ver.headSha) 'df version returns structured metadata'

    foreach ($branch in 'task/T-456', 'task/T-456-recovery', 'task/T-4560', 'task/T-457-only', 'task/T-457-other', 'task/T-013-old') {
        $null = Invoke-TestGit -Dir $projectRoot -Args @('branch', $branch) -EmptyCfg $emptyCfg
    }
    $quarantinePath = Join-Path $configDir 'worktree-quarantine.json'
    $gcArgs = @('task', 'gc', '-DryRun', '-Json', '-BaseRef', 'main', '-ProjectRoot', $projectRoot)
    [IO.File]::WriteAllText($quarantinePath, '{"schemaVersion":1,"quarantines":[{"branch":"task/T-457-only"}],"readOnlyRecoveryBranches":[{"taskId":"T-456","branchPrefix":"task/T-456","reason":"fixture recovery"}]}', $utf8)
    try {
        $gc = Invoke-DfProcess -Arguments $gcArgs
        $gcData = Read-DfJsonObject $gc.StdOut 'task gc' -AsHashtable
        Assert-That ($gc.ExitCode -eq 0 -and
            ($gcData['skippedQuarantined'] -join ',') -ceq 'task/T-456,task/T-456-recovery,task/T-457-only' -and
            ($gcData['eligible'] -join ',') -ceq 'task/T-013-old,task/T-4560,task/T-457-other') 'CFG-03 df task gc uses exact quarantine branches and configured recovery prefixes'
    } catch {
        $ticketFailures.Add('CFG-03 configured quarantine and recovery branches')
        Write-Host "FAIL: CFG-03 configured quarantine and recovery branches ($($_.Exception.Message))"
    }
    [IO.File]::WriteAllText($quarantinePath, '{"schemaVersion":1,"quarantines":[],"readOnlyRecoveryBranches":[{"taskId":"T-456","branchPrefix":"task/T-457","reason":"mismatch"}]}', $utf8)
    $badGc = Invoke-DfProcess -Arguments $gcArgs
    try {
        Assert-That ($badGc.ExitCode -ne 0 -and $badGc.StdErr.Contains('DF_GC_QUARANTINE_CONFIG_INVALID') -and
            [string]::IsNullOrWhiteSpace($badGc.StdOut)) 'CFG-03 df task gc fails closed on an invalid recovery entry'
    } catch {
        $ticketFailures.Add('CFG-03 invalid recovery entry')
        Write-Host "FAIL: CFG-03 invalid recovery entry ($($_.Exception.Message))"
    }
    [IO.File]::WriteAllText($quarantinePath, '{"schemaVersion":1,"quarantines":[]}', $utf8)
    $legacyGc = Invoke-DfProcess -Arguments $gcArgs
    $legacyData = Read-DfJsonObject $legacyGc.StdOut 'task gc' -AsHashtable
    Assert-That ($legacyGc.ExitCode -eq 0 -and ($legacyData['skippedQuarantined'] -ccontains 'task/T-013-old')) 'CFG-03 legacy policy inherits recovery prefixes from the CLI installation config'
    if ($ticketFailures.Count) { throw "T-248 CLI regressions failed: $($ticketFailures -join ', ')" }
} finally {
    Remove-GitFixtureTempDirectory $ticketRoot
}

# df help -Json
$helpRes = Invoke-DfProcess -Arguments @('help', '-Json')
Assert-That ($helpRes.ExitCode -eq 0) 'df help -Json exits 0'
$help = Read-DfJsonObject $helpRes.StdOut 'help'
$cmdNames = @($help.commands | ForEach-Object name)
Assert-That (($cmdNames -join ',') -ceq 'help,version,doctor,task,kb,gate,spec,pr,viewer,mcp,agents,new,handover,backup,deps,profile,template,orch,design,desk,ask,approve') 'df help exposes all 22 commands'

# CLI discovery and Studio smoke
$mcpMan = Invoke-DfProcess -Arguments @('mcp', 'manifest', '-Json')
Assert-That ($mcpMan.ExitCode -eq 0 -and (Read-DfJsonObject $mcpMan.StdOut 'mcp manifest').mcpServers.'df-studio'.command -ceq 'pwsh') 'df mcp manifest returns IDE server config'
$mcpSmoke = Invoke-DfProcess -Arguments @('mcp', 'smoke', '-Json')
$smokeObj = Read-DfJsonObject $mcpSmoke.StdOut 'mcp smoke'
Assert-That ($mcpSmoke.ExitCode -eq 0 -and $smokeObj.status -ceq 'pass' -and $smokeObj.serverName -ceq 'df-mcp' -and $smokeObj.serverVersion -ceq '1.0.0-v3.28' -and $smokeObj.toolCount -eq 41) 'df mcp smoke -Json verifies live stdio MCP server'

# Run the real CLI in a disposable copy with only a synthetic cleanup lock added.
$cleanupFixture = Join-Path ([IO.Path]::GetTempPath()) ('df-lock-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
New-GitFixtureTempDirectory $cleanupFixture
$previousTemp = $env:TEMP
$previousTmp = $env:TMP
try {
    foreach ($folder in @('scripts', 'config')) {
        Copy-Item -LiteralPath (Join-Path $repoRoot $folder) -Destination (Join-Path $cleanupFixture $folder) -Recurse
    }
    $tempBase = Join-Path $cleanupFixture 'staging'
    $snapshotProject = Join-Path $cleanupFixture 'project'
    [void][IO.Directory]::CreateDirectory($tempBase)
    [void][IO.Directory]::CreateDirectory($snapshotProject)
    [IO.File]::WriteAllText((Join-Path $snapshotProject 'README.md'), "Synthetic handover project")
    $null = Invoke-TestGit -Dir $snapshotProject -Args @('init', '--initial-branch=main') -EmptyCfg $emptyCfg
    $null = Invoke-TestGit -Dir $snapshotProject -Args @('add', 'README.md') -EmptyCfg $emptyCfg
    $null = Invoke-TestGit -Dir $snapshotProject -Args @('-c', 'user.name=Fixture', '-c', 'user.email=fixture@studio.invalid',
        '-c', 'commit.gpgsign=false', 'commit', '-m', 'test: synthetic snapshot') -EmptyCfg $emptyCfg

    $guardPath = Join-Path $cleanupFixture 'scripts/lib/TempGuard.psm1'
    $guard = [IO.File]::ReadAllText($guardPath, $utf8)
    $anchor = '        [IO.File]::Delete($marker)'
    if ([regex]::Matches($guard, [regex]::Escape($anchor)).Count -ne 1) { throw 'Cleanup test anchor changed' }
    $hold = '        $script:fixtureMarkerHandle = [IO.File]::Open($marker, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)'
    [IO.File]::WriteAllText($guardPath, $guard.Replace($anchor, $hold + "`n" + $anchor), $utf8)
    $env:TEMP = $tempBase
    $env:TMP = $tempBase
    $fixtureDf = Join-Path $cleanupFixture 'scripts/df.ps1'
    $handoverOutput = Join-Path $cleanupFixture 'published'
    $scenarios = [ordered]@{
        'df-mcp-smoke-' = @('mcp', 'smoke', '-ProjectRoot', $repoRoot, '-Json')
        'df-handover-snap-' = @('handover', '-ProjectRoot', $snapshotProject, '-OutDir', $handoverOutput, '-TrackedOnly', '-SkipSbom', '-Json')
    }
    Import-Module (Join-Path $repoRoot 'scripts/lib/TempGuard.psm1') -ErrorAction Stop
    foreach ($scenario in $scenarios.GetEnumerator()) {
        $outcome = Invoke-DfProcess -DfScript $fixtureDf -Arguments $scenario.Value
        $remaining = @(Get-ChildItem -LiteralPath $tempBase -Directory -Filter ($scenario.Key + '*'))
        # PowerShell can fold a long diagnostic path across stderr lines.
        $stderr = $outcome.StdErr -replace '\r?\n[ \t]*', ''
        Assert-That ($remaining.Count -eq 1 -and $outcome.ExitCode -ne 0 -and !$outcome.StdOut.Trim() -and
            $stderr.Contains('TEMP_GUARD_CLEANUP_FAILED') -and
            $stderr.Contains("'$($remaining[0].FullName)'", [StringComparison]::OrdinalIgnoreCase)) "CLI returns failure and the exact retained path for $($scenario.Key)"
        $root = $remaining[0].FullName
        $token = [IO.File]::ReadAllText((Join-Path $root '.df-temp-owner'))
        Remove-DfOwnedTempDirectory -Directory ([pscustomobject]@{
            Root = $root; Parent = $tempBase; Name = $remaining[0].Name; Token = $token
        })
    }
    Assert-That (!(Test-Path -LiteralPath $handoverOutput) -and
        @(Get-ChildItem -LiteralPath $tempBase -Force).Count -eq 0) 'Snapshot cleanup refusal publishes no handover artifacts and leaves no test staging after handle release'
} finally {
    $env:TEMP = $previousTemp
    $env:TMP = $previousTmp
    Remove-GitFixtureTempDirectory $cleanupFixture
}

Test-DfJsonContracts
$quickRes = Invoke-DfProcess -Arguments @('gate', '-Quick', '-Json')
$quickObj = Read-DfContract $quickRes quick
Assert-That ($quickRes.ExitCode -eq 0 -and $quickObj.mode -ceq 'quick' -and $quickObj.status -ceq 'pass' -and $quickObj.parsedFiles -ge 70 -and $quickObj.parsedJson -ge 5 -and $quickObj.kbCheck -ceq 'pass' -and $quickObj.mcpSmoke -ceq 'pass' -and $quickObj.mcpTools -eq 41 -and $quickObj.elapsedMs -lt 30000) 'df gate -Quick -Json verifies AST, JSON, KB, and MCP smoke rapidly'
$agDry = Invoke-DfProcess -Arguments @('agents', 'sync', '-DryRun', '-Json')
$agData = Read-DfJsonObject $agDry.StdOut 'agents sync'
Assert-That ($agDry.ExitCode -eq 0 -and $agData.status -ceq 'dry_run' -and $agData.files.Count -eq 4) 'df agents sync -DryRun enumerates 4 adapters'
$profRes = Invoke-DfProcess -Arguments @('new', '-ListProfiles', '-Json')
Assert-That ($profRes.ExitCode -eq 0 -and (Read-DfJsonObject $profRes.StdOut 'new -ListProfiles').profiles.Count -eq 9) 'df new -ListProfiles lists all 9 stack profiles'

$kbDocRes = Invoke-DfProcess -Arguments @('kb', 'doctor')
$kbDocObj = Read-DfContract $kbDocRes doctor
Assert-That ($kbDocRes.ExitCode -eq 0 -and $kbDocObj.result.federation.engine -ceq 'KbIndex.psm1' -and $kbDocObj.result.federation.recallSupported -and $kbDocObj.result.federation.promoteSupported) 'df kb doctor exposes KbIndex.psm1 federation status while preserving kb.ps1 result'

# df handover -DryRun and df backup run -DryRun
$cliDryRoot = Join-Path ([IO.Path]::GetTempPath()) ('df-cli-hb-' + [guid]::NewGuid().ToString('N'))
New-GitFixtureTempDirectory $cliDryRoot
try {
    $sampleProd = Join-Path $cliDryRoot 'sample-prod'
    [void][IO.Directory]::CreateDirectory($sampleProd)
    [IO.File]::WriteAllText((Join-Path $sampleProd 'README.md'), "# Sample`n", $utf8)
    $handoverOut = Join-Path $cliDryRoot 'out-handover'
    $backupOut = Join-Path $cliDryRoot 'out-backup'
    $hDry = Invoke-DfProcess -Arguments @('handover', '-ProjectRoot', $sampleProd, '-OutDir', $handoverOut, '-DryRun', '-Json')
    $bDry = Invoke-DfProcess -Arguments @('backup', 'run', '-OutDir', $backupOut, '-DryRun', '-Json')
    $dAud = Invoke-DfProcess -Arguments @('deps', 'audit', '-ProjectRoot', $sampleProd, '-Json')
    $pVault = Join-Path $cliDryRoot 'profiles.json'
    $pLst = Invoke-DfProcess -Arguments @('profile', 'list', '-VaultPath', $pVault, '-Json')
    $pushRepo = Join-Path $cliDryRoot 'push-repo'
    [void][IO.Directory]::CreateDirectory($pushRepo)
    $null = Invoke-TestGit -Dir $pushRepo -Args @('init', '--initial-branch=main') -EmptyCfg $emptyCfg
    $fixtureCommit = @('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit')
    $null = Invoke-TestGit -Dir $pushRepo -Args ($fixtureCommit + @('--allow-empty', '-m', 'parent')) -EmptyCfg $emptyCfg
    [IO.File]::WriteAllText((Join-Path $pushRepo 'README.md'), "# Sample`n", $utf8)
    $null = Invoke-TestGit -Dir $pushRepo -Args @('add', 'README.md') -EmptyCfg $emptyCfg
    $null = Invoke-TestGit -Dir $pushRepo -Args ($fixtureCommit + @('-m', 'sample')) -EmptyCfg $emptyCfg
    $psCheck = Invoke-DfProcess -Arguments @('gate', '-PushSize', '-BaseRef', 'HEAD~1', '-ProjectRoot', $pushRepo, '-Json')
    Assert-That ($hDry.ExitCode -eq 0 -and (Read-DfJsonObject $hDry.StdOut 'handover').status -ceq 'dry_run' -and -not (Test-Path -LiteralPath $handoverOut)) 'df handover -DryRun succeeds cleanly'
    Assert-That ($bDry.ExitCode -eq 0 -and (Read-DfJsonObject $bDry.StdOut 'backup run').status -ceq 'dry_run' -and -not (Test-Path -LiteralPath $backupOut)) 'df backup run -DryRun succeeds cleanly'
    $dAudObj = Read-DfJsonObject $dAud.StdOut 'deps audit'
    Assert-That ($dAud.ExitCode -eq 0 -and $dAudObj.status -ceq 'NOT_COVERED' -and $dAudObj.policy.status -ceq 'NOT_COVERED' -and $dAudObj.vulnerabilities.status -ceq 'NOT_COVERED') 'df deps audit -Json succeeds cleanly with NOT_COVERED on stackless repo'
    Assert-That ($pLst.ExitCode -eq 0 -and (Read-DfJsonObject $pLst.StdOut 'profile list').count -eq 0) 'df profile list -Json succeeds cleanly'
    Assert-That ($psCheck.ExitCode -eq 0 -and (Read-DfJsonObject $psCheck.StdOut 'gate -PushSize').status -ceq 'pass') 'df gate -PushSize -Json passes cleanly'

    # df orch init/status/verify-chain/stats on temp SQLite WAL ledger
    $orchDb = Join-Path $cliDryRoot 'arbiter-runtime.sqlite'
    $oInit = Invoke-DfProcess -Arguments @('orch', 'init', '-DbPath', $orchDb, '-Json')
    $oStatus = Invoke-DfProcess -Arguments @('orch', 'status', '-DbPath', $orchDb, '-Json')
    $oChain = Invoke-DfProcess -Arguments @('orch', 'verify-chain', '-DbPath', $orchDb, '-Json')
    $oStats = Invoke-DfProcess -Arguments @('orch', 'stats', '-DbPath', $orchDb, '-Json')
    $oInitObj = Read-DfJsonObject $oInit.StdOut 'orch init'
    $oStatusObj = Read-DfJsonObject $oStatus.StdOut 'orch status'
    $oChainObj = Read-DfJsonObject $oChain.StdOut 'orch verify-chain'
    $oStatsObj = Read-DfJsonObject $oStats.StdOut 'orch stats'
    Assert-That (
        $oInit.ExitCode -eq 0 -and $oInitObj.initialized -eq $true -and
        $oStatus.ExitCode -eq 0 -and $oStatusObj.command -ceq 'status' -and
        $oChain.ExitCode -eq 0 -and $oChainObj.valid -eq $true -and
        $oStats.ExitCode -eq 0 -and $oStatsObj.command -ceq 'stats'
    ) 'df orch init/status/verify-chain/stats succeed cleanly on SQLite WAL ledger'

    $oBareStatus = Invoke-DfProcess -Arguments @('orch', 'status')
    $oBareChain = Invoke-DfProcess -Arguments @('orch', 'verify-chain')
    Assert-That (
        $oBareStatus.ExitCode -eq 0 -and
        $oBareChain.ExitCode -eq 0 -and
        ($oBareStatus.StdOut -notmatch 'Не удалось найти свойство "Count"|cannot be found on this object')
    ) 'df orch status/verify-chain with zero extra flags do not crash in StrictMode Parse-CliTokens'
} finally {
    Remove-GitFixtureTempDirectory $cliDryRoot
}

# Unknown command fails closed
$bogusRes = Invoke-DfProcess -Arguments @('bogus')
Assert-That ($bogusRes.ExitCode -ne 0) 'df bogus fails closed'

$missingKb = Invoke-DfProcess -Arguments @('kb', 'get', '-Id', 't460-absent-fixture')
Assert-That ($missingKb.ExitCode -eq 1 -and $missingKb.StdErr.Contains('KB_NOT_FOUND')) 'T-460 df kb get preserves missing record exit and diagnostic'

# df kb check delegates cleanly
$kbRes = Invoke-DfProcess -Arguments @('kb', 'check')
Assert-That ($kbRes.ExitCode -eq 0 -and (Read-DfContract $kbRes check).result.integrity -ceq 'pass') 'df kb check delegates and passes'

# df doctor -Json
$statusClean = [string]::IsNullOrWhiteSpace((Invoke-TestGit -Dir $repoRoot -Args @('status', '--porcelain') -EmptyCfg $emptyCfg))
$docRes = Invoke-DfProcess -Arguments @('doctor', '-Json')
$docJson = Read-DfJsonObject $docRes.StdOut 'doctor'
if ($statusClean) {
    Assert-That ($docRes.ExitCode -eq 0 -and $docJson.status -ceq 'pass' -and
        $docJson.checks.runtime.pass -and $docJson.checks.worktreeAudit.pass -and
        $docJson.checks.kbDoctor.pass -and $docJson.checks.kbCheck.pass) 'df doctor -Json passes all 4 subsystems on clean worktree'
} else {
    Assert-That ($docJson.checks.runtime.pass -and $docJson.checks.kbDoctor.pass -and
        $docJson.checks.kbCheck.pass) 'df doctor -Json validates runtime and KB even before commit'
}

$deepRes = Invoke-DfProcess -Arguments @('doctor', '-Deep', '-Json')
$deepJson = Read-DfJsonObject $deepRes.StdOut 'doctor -Deep'
if ($statusClean) {
    Assert-That ($deepRes.ExitCode -eq 0 -and $deepJson.status -ceq 'pass' -and $deepJson.mode -ceq 'deep' -and
        $deepJson.checks.mcpSmoke.pass -and $deepJson.checks.depsAudit.pass -and $deepJson.checks.agentsSync.pass) 'df doctor -Deep -Json passes all 7 Studio subsystems on clean worktree'
} else {
    Assert-That ($deepJson.mode -ceq 'deep' -and $deepJson.checks.mcpSmoke.pass -and
        $deepJson.checks.depsAudit.pass -and $deepJson.checks.agentsSync.pass -and
        ($deepJson.checks.PSObject.Properties.Name -ccontains 'baseSync')) 'df doctor -Deep -Json validates MCP, DepsAudit, AgentsSync, and baseSync even before commit'
}

$prevDocPluginDir = $env:DF_DOCTOR_PLUGIN_DIR
$prevDocAcDir = $env:DF_DOCTOR_AC_DIR
try {
    # Isolate host-installed plugin state so release-readiness reflects the repo itself.
    $env:DF_DOCTOR_PLUGIN_DIR = Join-Path ([IO.Path]::GetTempPath()) ('df-cli-no-plugin-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
    $env:DF_DOCTOR_AC_DIR = Join-Path ([IO.Path]::GetTempPath()) ('df-cli-no-ac-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
    $relRes = Invoke-DfProcess -Arguments @('doctor', '-Release', '-Json')
} finally {
    $env:DF_DOCTOR_PLUGIN_DIR = $prevDocPluginDir
    $env:DF_DOCTOR_AC_DIR = $prevDocAcDir
}
$relJson = Read-DfJsonObject $relRes.StdOut 'doctor -Release'
$relChecksOk = (
    $relJson.mode -ceq 'release' -and
    $relJson.checks.versionParity.pass -and
    $relJson.checks.versionParity.cliVersion -ceq '1.0.0-v3.28' -and
    $relJson.checks.versionParity.mcpVersion -ceq '1.0.0-v3.28' -and
    $relJson.checks.changelogEntry.pass -and
    $relJson.checks.changelogEntry.exists -and
    $relJson.checks.guidesParity.pass -and
    $relJson.checks.guidesParity.commandCount -eq 22 -and
    $relJson.checks.guidesParity.missingSectionsRu.Count -eq 0 -and
    $relJson.checks.guidesParity.missingSectionsEn.Count -eq 0 -and
    $relJson.checks.kbReleaseReady.pass -and
    $relJson.checks.kbReleaseReady.policyLockValid -and
    $relJson.checks.kbReleaseReady.draftCount -eq 0 -and
    $relJson.checks.kbReleaseReady.acceptedCount -ge 26 -and
    $relJson.checks.nodeRuntime.pass
)
if ($statusClean) {
    Assert-That ($relRes.ExitCode -eq 0 -and $relJson.status -ceq 'pass' -and $relChecksOk) 'df doctor -Release -Json passes all 12 release-readiness checks on clean worktree'
} else {
    Assert-That ($relJson.checks.mcpSmoke.pass -and $relJson.checks.depsAudit.pass -and $relJson.checks.agentsSync.pass -and $relChecksOk) 'df doctor -Release -Json validates all release parity and KB gates even before commit'
}

# Isolated bare + main linked-worktree fixture for df task new
$fixtureRoot = Join-Path ([IO.Path]::GetTempPath()) ('df-cli-' + [guid]::NewGuid().ToString('N'))
New-GitFixtureTempDirectory $fixtureRoot
try {
    $adminDir = Join-Path $fixtureRoot 'studio'
    $bareGit = Join-Path $adminDir '.git'
    $mainWt = Join-Path $adminDir '.worktrees/main'
    [void][IO.Directory]::CreateDirectory($bareGit)
    [void][IO.Directory]::CreateDirectory((Split-Path -Parent $mainWt))

    $null = Invoke-TestGit -Dir $bareGit -Args @('init', '--bare', '--initial-branch=main') -EmptyCfg $emptyCfg
    $null = Invoke-TestGit -Dir $bareGit -Args @('config', 'core.bare', 'true') -EmptyCfg $emptyCfg
    $null = Invoke-TestGit -Dir $bareGit -Args @('config', 'extensions.worktreeConfig', 'true') -EmptyCfg $emptyCfg

    # Bootstrap main worktree with an initial commit
    $seedDir = Join-Path $fixtureRoot 'seed'
    [void][IO.Directory]::CreateDirectory($seedDir)
    $null = Invoke-TestGit -Dir $seedDir -Args @('init', '--initial-branch=main') -EmptyCfg $emptyCfg
    $null = Invoke-TestGit -Dir $seedDir -Args @('config', 'user.name', 'g0ldenc0de2027') -EmptyCfg $emptyCfg
    $null = Invoke-TestGit -Dir $seedDir -Args @('config', 'user.email', ('351911852+g0ldenc0de2027@' + 'users.noreply.github.com')) -EmptyCfg $emptyCfg
    $policyDir = Join-Path $seedDir 'config/github'
    [void][IO.Directory]::CreateDirectory($policyDir)
    [IO.File]::WriteAllText((Join-Path $policyDir 'repository.json'), '{"repository":"g0ldenc0de2027/Development-folder-V.2","commitIdentity":{"login":"g0ldenc0de2027","userId":351911852}}' + "`n", $utf8)
    $null = Invoke-TestGit -Dir $seedDir -Args @('add', 'config/github/repository.json') -EmptyCfg $emptyCfg
    $null = Invoke-TestGit -Dir $seedDir -Args @('commit', '-m', 'seed') -EmptyCfg $emptyCfg
    $null = Invoke-TestGit -Dir $seedDir -Args @('push', $bareGit, 'main:main') -EmptyCfg $emptyCfg

    $null = Invoke-TestGit -Dir $adminDir -Args @('worktree', 'add', $mainWt, 'main') -EmptyCfg $emptyCfg
    $null = Invoke-TestGit -Dir $mainWt -Args @('config', '--worktree', 'core.bare', 'false') -EmptyCfg $emptyCfg

    # 7a. DryRun
    $dryRes = Invoke-DfProcess -Arguments @('task', 'new', '-TaskId', 'T-999', '-Slug', 'demo-cli', '-Title', 'Demo CLI', '-BaseRef', 'main', '-ProjectRoot', $mainWt, '-DryRun', '-Json')
    Assert-That ($dryRes.ExitCode -eq 0 -and -not (Test-Path -LiteralPath (Join-Path $adminDir '.worktrees/T-999'))) 'df task new -DryRun leaves disk untouched'
    $dryObj = Read-DfJsonObject $dryRes.StdOut 'task new'
    Assert-That ($dryObj.status -ceq 'dry_run' -and $dryObj.branch -ceq 'task/T-999-demo-cli') 'df task new -DryRun returns planned tuple'

    # 7b. Actual creation + worktreeConfig + LF/no-BOM card
    $newRes = Invoke-DfProcess -Arguments @('task', 'new', '-TaskId', 'T-999', '-Slug', 'demo-cli', '-Title', 'Demo CLI', '-BaseRef', 'main', '-ProjectRoot', $mainWt, '-Json')
    Assert-That ($newRes.ExitCode -eq 0) 'df task new creates worktree cleanly'
    $newWt = Join-Path $adminDir '.worktrees/T-999'
    $inside = Invoke-TestGit -Dir $newWt -Args @('rev-parse', '--is-inside-work-tree') -EmptyCfg $emptyCfg
    $wtAutocrlf = Invoke-TestGit -Dir $newWt -Args @('config', '--get', 'core.autocrlf') -EmptyCfg $emptyCfg
    $wtName = Invoke-TestGit -Dir $newWt -Args @('config', '--get', 'user.name') -EmptyCfg $emptyCfg
    $wtLogin = Invoke-TestGit -Dir $newWt -Args @('config', '--get', 'etalon.identity.login') -EmptyCfg $emptyCfg
    Assert-That ($inside -ceq 'true' -and $wtAutocrlf -ceq 'false' -and $wtName -ceq 'g0ldenc0de2027' -and $wtLogin -ceq 'g0ldenc0de2027') 'df task new sets worktreeConfig, core.autocrlf=false, and inside-work-tree'

    $fxListRes = Invoke-DfProcess -Arguments @('task', 'list', '-ProjectRoot', $mainWt, '-Json')
    $fxList = Read-DfJsonObject $fxListRes.StdOut 'task list'
    Assert-That ($fxListRes.ExitCode -eq 0 -and $fxList.count -ge 2 -and
        (@($fxList.worktrees | Where-Object { $_.branch -ceq 'main' }).Count -ge 1) -and
        (@($fxList.worktrees | Where-Object { $_.branch -ceq 'task/T-999-demo-cli' }).Count -eq 1)) 'df task list enumerates main and linked worktrees on bare+worktree fixture'

    $fxLinked = Invoke-DfProcess -Arguments @('task', 'list', '-ProjectRoot', $newWt, '-Json')
    Assert-That ($fxLinked.ExitCode -eq 0 -and $fxLinked.StdOut -ceq $fxListRes.StdOut) 'df task list returns the same inventory from both linked worktrees'
    $fxBare = @($fxList.worktrees | Where-Object bare)
    $fxMain = $fxList.worktrees | Where-Object branch -CEQ 'main'
    $fxTask = $fxList.worktrees | Where-Object branch -CEQ 'task/T-999-demo-cli'
    Assert-That ($fxList.count -eq 3 -and $fxBare.Count -eq 1 -and $fxBare[0].state -ceq 'bare' -and
        $fxBare[0].clean -and -not $fxBare[0].statusChecked) 'df task list counts bare but does not claim to have checked its status'
    Assert-That ($fxMain.state -ceq 'clean' -and $fxMain.statusChecked -and $fxMain.clean -and
        $fxTask.state -ceq 'dirty' -and $fxTask.statusChecked -and -not $fxTask.clean) 'df task list distinguishes clean main from a task with a new card'
    $fxText = Invoke-DfProcess -Arguments @('task', 'list', '-ProjectRoot', $mainWt)
    Assert-That ($fxText.ExitCode -eq 0 -and $fxText.StdOut.Contains('registered=3 bare=1 workingDirs=2 missing=0') -and
        $fxText.StdOut -match '(?m)^\s*bare\s+' -and $fxText.StdOut -match '(?m)^\s*dirty\s+task/T-999-demo-cli\s+') 'df task list labels the bare record and reconciles registered and working counts'

    $cardPath = Join-Path $newWt 'tasks/T-999-demo-cli.md'
    $cardBytes = [IO.File]::ReadAllBytes($cardPath)
    $hasBom = $cardBytes.Length -ge 3 -and $cardBytes[0] -eq 0xEF -and $cardBytes[1] -eq 0xBB -and $cardBytes[2] -eq 0xBF
    $cardText = $utf8.GetString($cardBytes)
    Assert-That (-not $hasBom -and ($cardText -notmatch "`r") -and $cardText.EndsWith("`n") -and
        $cardText.Contains('## Зона файлов') -and $cardText.Contains('## Приёмка')) 'df task new writes LF-only UTF-8 no-BOM card'

    # 7c. Duplicate fails closed
    $dupRes = Invoke-DfProcess -Arguments @('task', 'new', '-TaskId', 'T-999', '-Slug', 'demo-cli', '-BaseRef', 'main', '-ProjectRoot', $mainWt)
    Assert-That ($dupRes.ExitCode -ne 0) 'df task new refuses duplicate worktree'

    # 7d. Invalid TaskId / Slug fail closed
    $badIdRes = Invoke-DfProcess -Arguments @('task', 'new', '-TaskId', 'T-1', '-Slug', 'demo-cli', '-BaseRef', 'main', '-ProjectRoot', $mainWt)
    $badSlugRes = Invoke-DfProcess -Arguments @('task', 'new', '-TaskId', 'T-998', '-Slug', 'Upper_Case', '-BaseRef', 'main', '-ProjectRoot', $mainWt)
    Assert-That ($badIdRes.ExitCode -ne 0 -and $badSlugRes.ExitCode -ne 0) 'df task new refuses invalid TaskId and Slug'

    # 7e. df task gc -DryRun smoke check
    $gcDryRes = Invoke-DfProcess -Arguments @('task', 'gc', '-BaseRef', 'main', '-ProjectRoot', $mainWt, '-DryRun', '-Json')
    $gcDryObj = Read-DfJsonObject $gcDryRes.StdOut 'task gc'
    Assert-That ($gcDryRes.ExitCode -eq 0 -and $gcDryObj.status -ceq 'dry_run' -and (@($gcDryObj.skippedActiveWorktree) -ccontains 'task/T-999-demo-cli')) 'df task gc -DryRun protects active worktree branch'

    # 7f. df doctor -Release -Json fails closed on fixture lacking CHANGELOG, guides, and KB
    $relFailRes = Invoke-DfProcess -Arguments @('doctor', '-Release', '-ProjectRoot', $mainWt, '-Json')
    $relFailObj = Read-DfJsonObject $relFailRes.StdOut 'doctor -Release'
    Assert-That ($relFailRes.ExitCode -ne 0 -and $relFailRes.StdErr.Contains('DF_DOCTOR_FAILED') -and
        $relFailObj.mode -ceq 'release' -and $relFailObj.status -ceq 'fail' -and
        -not $relFailObj.checks.changelogEntry.pass -and
        -not $relFailObj.checks.guidesParity.pass -and
        -not $relFailObj.checks.kbReleaseReady.pass) 'df doctor -Release -Json fails closed when CHANGELOG, guides, or KB are missing'

    # 7g. df task audit verifies worktrees AND fails closed on merged in_progress task cards
    $auditAdmin = Join-Path $fixtureRoot 'audit-admin'
    $auditSeed = Join-Path $fixtureRoot 'audit-seed'
    $auditMain = Join-Path $auditAdmin '.worktrees/main'
    [void][IO.Directory]::CreateDirectory($auditAdmin)
    [void][IO.Directory]::CreateDirectory((Split-Path -Parent $auditMain))
    $null = Invoke-TestGit -Dir $auditAdmin -Args @('init', '--bare', '--initial-branch=main') -EmptyCfg $emptyCfg
    $null = Invoke-TestGit -Dir $auditAdmin -Args @('config', 'core.bare', 'true') -EmptyCfg $emptyCfg
    $null = Invoke-TestGit -Dir $auditAdmin -Args @('config', 'extensions.worktreeConfig', 'true') -EmptyCfg $emptyCfg
    [void][IO.Directory]::CreateDirectory((Join-Path $auditSeed 'config'))
    [void][IO.Directory]::CreateDirectory((Join-Path $auditSeed 'tasks'))
    [IO.File]::Copy((Join-Path $repoRoot 'config/worktree-quarantine.json'), (Join-Path $auditSeed 'config/worktree-quarantine.json'), $true)
    [IO.File]::WriteAllText((Join-Path $auditSeed 'tasks/T-004-code.md'), "# T-004 — Merged in_progress test`n`n~~~md`nСтатус: done`n~~~`n**Статус:** ``in_progress```n", $utf8)
    $closedCards = [ordered]@{
        'T-005-canonical.md' = "# T-005`nСтатус: merged`n`n## Приёмка`n`n- Проверка пройдена.`n"
        'T-006-historical.md' = "# T-006`nСтатус: done`n`n## Критерии приемки`n`nПроверка пройдена.`n"
        'T-007-empty.md' = "# T-007`nСтатус: merged`n`n## Приёмка`n`n## Доказательства`n`nСм. журнал.`n"
        'T-008-open.md' = "# T-008`nСтатус: draft`n"
        'T-009-qualified.md' = "# T-009`nСтатус: merged`n`n## Приёмка на синтетических данных`n`n- Сценарий принят.`n"
    }
    foreach ($name in $closedCards.Keys) {
        [IO.File]::WriteAllText((Join-Path $auditSeed "tasks/$name"), $closedCards[$name], $utf8)
    }
    $null = Invoke-TestGit -Dir $auditSeed -Args @('init', '--initial-branch=main') -EmptyCfg $emptyCfg
    $null = Invoke-TestGit -Dir $auditSeed -Args @('config', 'core.autocrlf', 'false') -EmptyCfg $emptyCfg
    $null = Invoke-TestGit -Dir $auditSeed -Args @('add', 'config/worktree-quarantine.json', 'tasks') -EmptyCfg $emptyCfg
    $null = Invoke-TestGit -Dir $auditSeed -Args @('-c', 'user.name=g0ldenc0de2027', '-c', 'user.email=351911852+g0ldenc0de2027@users.noreply.github.com', 'commit', '-m', 'add merged in_progress card') -EmptyCfg $emptyCfg
    $null = Invoke-TestGit -Dir $auditSeed -Args @('push', $auditAdmin, 'main:main') -EmptyCfg $emptyCfg
    $null = Invoke-TestGit -Dir $auditAdmin -Args @('worktree', 'add', $auditMain, 'main') -EmptyCfg $emptyCfg
    $null = Invoke-TestGit -Dir $auditMain -Args @('config', '--worktree', 'core.bare', 'false') -EmptyCfg $emptyCfg
    $null = Invoke-TestGit -Dir $auditMain -Args @('config', '--worktree', 'core.autocrlf', 'false') -EmptyCfg $emptyCfg
    $staleAud = Invoke-DfProcess -Arguments @('task', 'audit', '-ProjectRoot', $auditMain, '-Json')
    $staleAudObj = Read-DfContract $staleAud audit stale
    Assert-That ($staleAud.ExitCode -ne 0 -and $staleAud.StdErr.Contains('DF_TASK_AUDIT_STALE_CARDS') -and $null -ne $staleAudObj -and $staleAudObj.worktreeAuditOk -eq $true -and $staleAudObj.staleCount -eq 1 -and ($staleAudObj.staleCards -ccontains 'T-004')) 'df task audit detects merged in_progress cards on main and fails closed'

    [IO.File]::WriteAllText((Join-Path $auditMain 'tasks/T-004-code.md'), "# T-004 — Merged in_progress test`n`n~~~md`nСтатус: in_progress`n~~~`n**Статус:** done`n", $utf8)
    $null = Invoke-TestGit -Dir $auditMain -Args @('add', 'tasks/T-004-code.md') -EmptyCfg $emptyCfg
    $null = Invoke-TestGit -Dir $auditMain -Args @('-c', 'user.name=g0ldenc0de2027', '-c', 'user.email=351911852+g0ldenc0de2027@users.noreply.github.com', 'commit', '-m', 'close T-004 card to done') -EmptyCfg $emptyCfg
    $cleanAud = Invoke-DfProcess -Arguments @('task', 'audit', '-ProjectRoot', $auditMain, '-Json')
    $cleanAudObj = Read-DfContract $cleanAud audit
    Assert-That ($cleanAud.ExitCode -eq 0 -and $cleanAudObj.status -ceq 'pass' -and $cleanAudObj.worktreeAuditOk -eq $true -and $cleanAudObj.staleCount -eq 0) 'df task audit passes once merged cards are closed'
    Assert-That ($cleanAudObj.missingAcceptanceCount -eq 2 -and
        ($cleanAudObj.missingAcceptanceCards -join ',') -ceq 'T-004,T-007') 'REQ-12 audit reports missing and empty acceptance and accepts qualified headings'
    $textAud = Invoke-DfProcess -Arguments @('task', 'audit', '-ProjectRoot', $auditMain)
    Assert-That ($textAud.ExitCode -eq 0 -and $textAud.StdOut.Contains('MISSING-TASK-ACCEPTANCE: T-004') -and
        $textAud.StdOut.Contains('MISSING-TASK-ACCEPTANCE: T-007') -and !$textAud.StdOut.Contains('MISSING-TASK-ACCEPTANCE: T-006')) 'REQ-12 text audit lists advisory findings and accepts historical criteria'
} finally {
    Remove-GitFixtureTempDirectory $fixtureRoot
}

# scripts/df.cmd invocation and clean EOF exit of df mcp start
$cmdLauncher = (Resolve-Path -LiteralPath (Join-Path $repoRoot 'scripts/df.cmd')).Path
$cmdOut = (& cmd.exe /d /c "`"$cmdLauncher`" version -Json") -join "`n"
Assert-That ($LASTEXITCODE -eq 0 -and (Read-DfJsonObject $cmdOut 'df.cmd version').cliVersion -ceq '1.0.0-v3.28') 'scripts/df.cmd forwards to df.ps1 via cmd.exe'

$dfEntryPath = (Resolve-Path -LiteralPath (Join-Path $repoRoot 'scripts/df.ps1')).Path
$eofOut = "" | & (Get-Process -Id $PID).Path -NoLogo -NoProfile -NonInteractive -File $dfEntryPath mcp start -ProjectRoot $repoRoot 2>&1
Assert-That ($LASTEXITCODE -eq 0 -and ($eofOut | Out-String).Trim().Length -eq 0) 'df mcp start exits 0 cleanly on EOF without StrictMode stderr noise'

# 8. T-257 V319-RELEASE-01 + A-01: BaseRef option-injection guard, bold Status parser, int PR number, honest depsAudit coverage
$cliHardRoot = Join-Path ([IO.Path]::GetTempPath()) ('df-t257-cli-' + [guid]::NewGuid().ToString('N'))
New-GitFixtureTempDirectory $cliHardRoot
try {
    $a01Repo = Join-Path $cliHardRoot 'a01-repo'
    [void][IO.Directory]::CreateDirectory((Join-Path $a01Repo 'tasks'))
    [void][IO.Directory]::CreateDirectory((Join-Path $a01Repo 'config/github'))
    [IO.File]::Copy((Join-Path $repoRoot 'config/github/repository.json'), (Join-Path $a01Repo 'config/github/repository.json'))
    $null = Invoke-TestGit -Dir $a01Repo -Args @('init', '--initial-branch=main') -EmptyCfg $emptyCfg
    $null = Invoke-TestGit -Dir $a01Repo -Args @('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--allow-empty', '-m', 'seed') -EmptyCfg $emptyCfg

    $injGc = Invoke-DfProcess -Arguments @('task', 'gc', '-BaseRef', '--all', '-ProjectRoot', $a01Repo, '-DryRun', '-Json')
    Assert-That ($injGc.ExitCode -ne 0 -and $injGc.StdErr.Contains('DF_GC_INVALID_BASEREF')) 'A-01 df task gc rejects leading-dash BaseRef (--all) with DF_GC_INVALID_BASEREF'

    [IO.File]::WriteAllText((Join-Path $a01Repo 'tasks/T-001-bold.md'), "# T-001 — Bold`n`n**Статус:** done`n", $utf8)
    [IO.File]::WriteAllText((Join-Path $a01Repo 'tasks/T-003-bullet.md'), "# T-003 — Bullet`n`n- **Статус:** merged`n", $utf8)
    [IO.File]::WriteAllText((Join-Path $a01Repo 'tasks/T-004-code.md'), "# T-004 — Backtick`n`n**Статус:** ``in_progress```n", $utf8)
    [IO.File]::WriteAllText((Join-Path $a01Repo 'tasks/T-005-colon-outside-bold.md'), "# T-005 — Colon outside bold`n`n- **Статус**: done`n", $utf8)
    $idxCli = Invoke-DfProcess -Arguments @('task', 'index', '-DryRun', '-Json', '-ProjectRoot', $a01Repo)
    $idxObj = Read-DfJsonObject $idxCli.StdOut 'task index'
    Assert-That (
        $idxCli.ExitCode -eq 0 -and
        $idxObj.statusCounts.done -eq 2 -and
        $idxObj.statusCounts.merged -eq 1 -and
        $idxObj.statusCounts.in_progress -eq 1 -and
        (-not $idxObj.statusCounts.PSObject.Properties['unknown']) -and
        $idxObj.skippedCount -eq 1 -and
        ($idxObj.skippedTaskIds -ccontains 'T-002')
    ) 'df task index parses bold/bullet/backticked/colon-outside-bold statuses with 0 unknown and reports skipped historical IDs'

    Assert-That (
        $null -ne $docJson.checks.longPaths -and
        $docJson.checks.longPaths.pass -eq $true -and
        ($docJson.checks.longPaths.windowsLongPathsEnabled -is [bool]) -and
        ($docJson.checks.longPaths.gitCoreLongpaths -is [bool])
    ) 'df doctor -Json reports longPaths diagnostics (WIN-001)'

    $badPrNum = Invoke-DfProcess -Arguments @('pr', 'status', '-Number', 'notanint')
    Assert-That ($badPrNum.ExitCode -ne 0 -and $badPrNum.StdErr.Contains('DF_INVALID_PR_NUMBER')) 'df pr status rejects non-integer -Number with DF_INVALID_PR_NUMBER'

    Assert-That (
        $relJson.checks.depsAudit.vulnerabilityStatus -ceq 'NOT_COVERED' -and
        $relJson.checks.depsAudit.vulnerabilityCovered -eq $false -and
        ($relJson.checks.depsAudit.stacks -ccontains 'ts-web') -and
        $relJson.checks.nodeRuntime.pass
    ) 'df doctor -Release exposes honest depsAudit.vulnerabilityStatus=NOT_COVERED, nodeRuntime parity, and detects nested control-center ts-web'

    $ccDepsRes = Invoke-DfProcess -Arguments @('deps', 'audit', '-ProjectRoot', (Join-Path $repoRoot 'control-center'), '-Json')
    $ccDepsObj = Read-DfJsonObject $ccDepsRes.StdOut 'deps audit'
    Assert-That (
        $ccDepsRes.ExitCode -eq 0 -and
        $ccDepsObj.policy.status -ceq 'PASS' -and
        $ccDepsObj.spdxLicenseGuard.status -ceq 'PASS' -and
        ($ccDepsObj.resolution.source -ccontains 'package-lock.json')
    ) 'control-center package-lock.json feeds df deps audit resolution.source and passes SPDX license guard'

    # P2-07: Empty option value fails closed and df gate -Full executes against -ProjectRoot
    $emptyValRes = Invoke-DfProcess -Arguments @('doctor', '-ProjectRoot', '   ')
    Assert-That ($emptyValRes.ExitCode -ne 0 -and $emptyValRes.StdErr.Contains('DF_EMPTY_OPTION_VALUE')) 'P2-07: Parse-CliTokens rejects whitespace-only option values with DF_EMPTY_OPTION_VALUE'

    $gateProjRoot = Join-Path $cliHardRoot 'gate-full-target'
    [void][IO.Directory]::CreateDirectory((Join-Path $gateProjRoot 'scripts'))
    $null = & git -C $gateProjRoot init --initial-branch=main 2>&1
    [IO.File]::WriteAllText((Join-Path $gateProjRoot 'scripts/quality-gate.ps1'), "Set-Content -LiteralPath 'gate-full-ran.txt' -Value (Get-Location).Path -NoNewline`n", [Text.UTF8Encoding]::new($false))
    $gateFullRes = Invoke-DfProcess -Arguments @('gate', '-Full', '-ProjectRoot', $gateProjRoot)
    $ranMarkerPath = Join-Path $gateProjRoot 'gate-full-ran.txt'
    Assert-That (
        $gateFullRes.ExitCode -eq 0 -and
        [IO.File]::Exists($ranMarkerPath) -and
        ([IO.File]::ReadAllText($ranMarkerPath).Trim() -ieq (Resolve-Path -LiteralPath $gateProjRoot).Path)
    ) 'P2-07: df gate -Full executes quality-gate.ps1 in resolved ProjectRoot'

    # Audit A3 Wave D (T-454) K01: df kb doctor uses unified schema detection and passes -AllowSchema2
    $k01Root = Join-Path $cliHardRoot 'k01-shared'
    $k01Proj = Join-Path $cliHardRoot 'k01-proj'
    $k01Guid = '11111111-2222-3333-4444-555555555555'
    foreach ($d in @((Join-Path $k01Root 'knowledge/records'), (Join-Path $k01Proj 'knowledge'))) {
        [void][IO.Directory]::CreateDirectory($d)
    }
    Copy-Item -Path (Join-Path $repoRoot 'rules') -Destination (Join-Path $k01Root 'rules') -Recurse -Force
    [IO.File]::WriteAllText((Join-Path $k01Proj 'knowledge/catalog.json'), ('{"schemaVersion":1,"projectId":"' + $k01Guid + '","records":[]}'), $utf8)
    $prevSharedEnv = $env:ETALON_KNOWLEDGE_BASE
    $prevRootsPathEnv = $env:DF_WORKSPACE_ROOTS_PATH
    try {
        Remove-Item Env:DF_WORKSPACE_ROOTS_PATH -ErrorAction SilentlyContinue
        $env:ETALON_KNOWLEDGE_BASE = $k01Root
        # Empty schema 1
        [IO.File]::WriteAllText((Join-Path $k01Root 'knowledge/catalog.json'), ('{"schemaVersion":1,"projectId":"' + $k01Guid + '","records":[]}'), $utf8)
        $rEmpty = Invoke-DfProcess -Arguments @('kb', 'doctor', '-ProjectRoot', $k01Proj)
        $oEmpty = (Read-DfJsonObject $rEmpty.StdOut 'kb doctor').result.federation
        Assert-That ($rEmpty.ExitCode -eq 0 -and $oEmpty.sharedIntegrity -ceq 'pass' -and $oEmpty.sharedSchemaState -ceq 'empty' -and $oEmpty.sharedRecords -eq 0) 'K01: df kb doctor handles empty shared catalog cleanly'

        # Compatible schema 2 with 1 record
        $recBody = "# K01 Test`n`nValid schema-2 record.`n"
        $recBytes = $utf8.GetBytes($recBody)
        [IO.File]::WriteAllBytes((Join-Path $k01Root 'knowledge/records/k01-rec.md'), $recBytes)
        $recHash = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($recBytes)).ToLowerInvariant()
        $s2Cat = @{
            schemaVersion = 2
            projectId = $k01Guid
            records = @(@{
                id = 'k01-rec'
                kind = 'decision'
                title = 'K01 Schema 2 Decision'
                status = 'accepted'
                path = 'knowledge/records/k01-rec.md'
                contentSha256 = $recHash
            })
        } | ConvertTo-Json -Depth 6
        [IO.File]::WriteAllText((Join-Path $k01Root 'knowledge/catalog.json'), $s2Cat, $utf8)
        $rS2 = Invoke-DfProcess -Arguments @('kb', 'doctor', '-ProjectRoot', $k01Proj)
        $oS2 = (Read-DfJsonObject $rS2.StdOut 'kb doctor').result.federation
        Assert-That ($rS2.ExitCode -eq 0 -and $oS2.sharedIntegrity -ceq 'pass' -and $oS2.sharedSchemaState -ceq 'schema_2' -and $oS2.sharedRecords -eq 1 -and $oS2.trustNote -ceq 'integrity_verified_not_truth_or_identity') 'K01: df kb doctor verifies schema-2 shared KB with -AllowSchema2'

        # Unsupported future schema 99 -> null count
        [IO.File]::WriteAllText((Join-Path $k01Root 'knowledge/catalog.json'), ('{"schemaVersion":99,"projectId":"' + $k01Guid + '","records":[]}'), $utf8)
        $rFut = Invoke-DfProcess -Arguments @('kb', 'doctor', '-ProjectRoot', $k01Proj)
        $oFut = (Read-DfJsonObject $rFut.StdOut 'kb doctor').result.federation
        Assert-That ($rFut.ExitCode -eq 0 -and $oFut.sharedSchemaState -ceq 'unsupported_schema' -and $null -eq $oFut.sharedRecords -and $oFut.sharedReason -match 'UNSUPPORTED:99') 'K01: df kb doctor reports null count for unsupported future schema 99'

        # Corrupt JSON -> null count
        [IO.File]::WriteAllText((Join-Path $k01Root 'knowledge/catalog.json'), '{corrupt', $utf8)
        $rBad = Invoke-DfProcess -Arguments @('kb', 'doctor', '-ProjectRoot', $k01Proj)
        $oBad = (Read-DfJsonObject $rBad.StdOut 'kb doctor').result.federation
        Assert-That ($rBad.ExitCode -eq 0 -and $oBad.sharedSchemaState -ceq 'corrupt' -and $null -eq $oBad.sharedRecords -and $oBad.sharedReason -ceq 'CATALOG_JSON_INVALID') 'K01: df kb doctor reports null count for corrupt shared catalog'
    } finally {
        if ($null -eq $prevSharedEnv) { Remove-Item Env:ETALON_KNOWLEDGE_BASE -ErrorAction SilentlyContinue } else { $env:ETALON_KNOWLEDGE_BASE = $prevSharedEnv }
        if ($null -eq $prevRootsPathEnv) { Remove-Item Env:DF_WORKSPACE_ROOTS_PATH -ErrorAction SilentlyContinue } else { $env:DF_WORKSPACE_ROOTS_PATH = $prevRootsPathEnv }
    }
    [IO.File]::WriteAllText((Join-Path $gateProjRoot 'scripts/quality-gate.ps1'), 'exit 37')
    $failedGate = Invoke-DfProcess -Arguments @('gate', '-Full', '-ProjectRoot', $gateProjRoot)
    Assert-That ($failedGate.ExitCode -eq 37) 'T-460 df gate -Full preserves specific child exit after Pop-Location'

    # T-504 (WBD-002): df --help / -h normalize to help; help accepts -h/--help
    $rHelpDash = Invoke-DfProcess -Arguments @('--help', '-Json')
    $oHelpDash = $rHelpDash.StdOut | ConvertFrom-Json
    Assert-That ($rHelpDash.ExitCode -eq 0 -and $null -ne $oHelpDash.commands -and $oHelpDash.commands.Count -gt 10) 'T-504 WBD-002: df --help -Json exits 0 and returns valid JSON catalog'
    $rHelpH = Invoke-DfProcess -Arguments @('-h', '-Json')
    $oHelpH = $rHelpH.StdOut | ConvertFrom-Json
    Assert-That ($rHelpH.ExitCode -eq 0 -and $null -ne $oHelpH.commands) 'T-504 WBD-002: df -h -Json exits 0 and returns valid JSON catalog'
    $rHelpSub = Invoke-DfProcess -Arguments @('help', '--help')
    Assert-That ($rHelpSub.ExitCode -eq 0 -and $rHelpSub.StdOut -match 'help') 'T-504 WBD-002: df help --help exits 0'
    $rHelpSubH = Invoke-DfProcess -Arguments @('help', '-h')
    Assert-That ($rHelpSubH.ExitCode -eq 0 -and $rHelpSubH.StdOut -match 'help') 'T-504 WBD-002: df help -h exits 0'

    # T-519 (ANT-007 & WBD-004): df new --help works cleanly; YAML frontmatter status fallback works
    $rNewHelp = Invoke-DfProcess -Arguments @('new', '--help', '-Json')
    $oNewHelp = $null
    if ($rNewHelp.ExitCode -eq 0) {
        try { $oNewHelp = $rNewHelp.StdOut | ConvertFrom-Json } catch { $oNewHelp = $null }
    }
    Assert-That ($rNewHelp.ExitCode -eq 0 -and $null -ne $oNewHelp -and $oNewHelp.command -ceq 'df new') 'T-519 ANT-007: df new --help -Json exits 0'
    Import-Module (Join-Path $repoRoot 'scripts/lib/DfCliHelpers.psm1') -Force -DisableNameChecking
    Assert-That ((Get-DfTaskCardStatus -RawText "---`nstatus: done`n---`n# T-999`n") -ceq 'done') 'T-519 WBD-004: Get-DfTaskCardStatus parses YAML frontmatter fallback'
    Assert-That ((Get-DfTaskCardStatus -RawText "---`nstatus: draft`n---`n# T-999`nСтатус: done`n") -ceq 'done') 'T-519 WBD-004: explicit Russian Статус overrides frontmatter'

    # T-504/T-517 (KMI-001/KMI-004/KMI-010): sandbox resolves git toplevel dynamically for both source and installed layouts
    $sandboxSrc = [IO.File]::ReadAllText((Join-Path $repoRoot 'scripts/local-ci/sandbox.ps1'))
    $sandboxCloneLines = @($sandboxSrc -split "`n" | Where-Object { $_ -match '^\s*git\s+clone\b' })
    Assert-That ($sandboxSrc.Contains('scripts/local-ci') -and $sandboxSrc.Contains('2. INFO/Улучшения/Local-CI') -and $sandboxSrc.Contains('rev-parse --show-toplevel') -and $sandboxCloneLines.Count -eq 1 -and -not $sandboxCloneLines[0].Contains('--single-branch')) 'T-517 KMI-001/004/010: sandbox.ps1 supports source & installed Local-CI layouts, non-default branches, and cleanup'

    # T-504 (WBD-001): df pr safeguards reports honest degraded/warn instead of fake pass when gh is unavailable
    $prevPathEnv = $env:PATH
    try {
        $ghCmdObj = Get-Command gh -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($null -ne $ghCmdObj) {
            $ghDirNorm = (Split-Path -Parent $ghCmdObj.Source).TrimEnd('\', '/')
            $filteredPath = @($prevPathEnv -split ';' | Where-Object {
                -not [string]::IsNullOrWhiteSpace($_) -and
                $_.Trim().TrimEnd('\', '/') -ine $ghDirNorm
            })
            $env:PATH = ($filteredPath -join ';')
        }
        $goodSgProj = Join-Path $cliHardRoot 'good-sg-proj'
        foreach ($d in @('config/github', 'scripts', '.githooks', '.github/workflows', 'rules', 'docs')) {
            [void][IO.Directory]::CreateDirectory((Join-Path $goodSgProj $d))
        }
        Copy-Item -LiteralPath (Join-Path $repoRoot 'config/github/repository.json') -Destination (Join-Path $goodSgProj 'config/github/repository.json') -Force
        [IO.File]::WriteAllText((Join-Path $goodSgProj 'scripts/verify-push-size.ps1'), "# fixture`n", $utf8)
        [IO.File]::WriteAllText((Join-Path $goodSgProj '.githooks/pre-push'), "#!/bin/sh`n", $utf8)
        [IO.File]::WriteAllText((Join-Path $goodSgProj '.github/workflows/quality-gate.yml'), "name: quality-gate`n", $utf8)
        [IO.File]::WriteAllText((Join-Path $goodSgProj 'rules/policy-lock.json'), "{}`n", $utf8)
        [IO.File]::WriteAllText((Join-Path $goodSgProj 'docs/github-workflow.md'), "Владелец является корнем доверия.`n", $utf8)
        $null = Invoke-TestGit -Dir $goodSgProj -Args @('init', '-b', 'main') -EmptyCfg $emptyCfg
        $null = Invoke-TestGit -Dir $goodSgProj -Args @('config', 'user.name', 'g0ldenc0de2027') -EmptyCfg $emptyCfg
        $null = Invoke-TestGit -Dir $goodSgProj -Args @('config', 'user.email', ('351911852+g0ldenc0de2027@' + 'users.noreply.github.com')) -EmptyCfg $emptyCfg

        $rSgNoGh = Invoke-DfProcess -Arguments @('pr', 'safeguards', '-ProjectRoot', $goodSgProj, '-Json')
        $oSgNoGh = if ($rSgNoGh.ExitCode -eq 0 -and -not [string]::IsNullOrWhiteSpace($rSgNoGh.StdOut)) { $rSgNoGh.StdOut | ConvertFrom-Json } else { $null }
        $sgDiag = if ($null -ne $oSgNoGh) { "rc=$($rSgNoGh.ExitCode) status=$($oSgNoGh.status) scope=$($oSgNoGh.emailSafeguards.githubEmailApiScope) noreply=$($oSgNoGh.account.noreplyEmailConfigured) squash=$($oSgNoGh.mergeSafeguards.squashOnlyConfigured)" } else { "rc=$($rSgNoGh.ExitCode) err=$($rSgNoGh.StdErr.Trim())" }
        Assert-That ($rSgNoGh.ExitCode -eq 0 -and $null -ne $oSgNoGh -and $oSgNoGh.status -ceq 'degraded' -and $oSgNoGh.emailSafeguards.githubEmailApiScope -ceq 'gh_unavailable') "T-504 WBD-001: df pr safeguards reports degraded when gh is unavailable ($sgDiag)"

        $badSgProj = Join-Path $cliHardRoot 'bad-sg-proj'
        [void][IO.Directory]::CreateDirectory((Join-Path $badSgProj 'config/github'))
        Copy-Item -LiteralPath (Join-Path $repoRoot 'config/github/repository.json') -Destination (Join-Path $badSgProj 'config/github/repository.json') -Force
        $rSgWarn = Invoke-DfProcess -Arguments @('pr', 'safeguards', '-ProjectRoot', $badSgProj, '-Json')
        $oSgWarn = if ($rSgWarn.ExitCode -eq 0 -and -not [string]::IsNullOrWhiteSpace($rSgWarn.StdOut)) { $rSgWarn.StdOut | ConvertFrom-Json } else { $null }
        Assert-That ($rSgWarn.ExitCode -eq 0 -and $null -ne $oSgWarn -and $oSgWarn.status -ceq 'warn') "T-504 WBD-001: df pr safeguards reports warn when local safeguards fail (rc=$($rSgWarn.ExitCode))"
    } finally {
        $env:PATH = $prevPathEnv
    }
} finally {
    Remove-GitFixtureTempDirectory $cliHardRoot
}

& (Join-Path $PSScriptRoot 'df-spec-checks.ps1') -V2Root $repoRoot
& (Join-Path $PSScriptRoot 'df-workflow-checks.ps1') -V2Root $repoRoot
& (Join-Path $PSScriptRoot 'df-desk-checks.ps1') -V2Root $repoRoot
& (Join-Path $PSScriptRoot 't576-legacy-mining-wave2-checks.ps1') -RepoRoot $repoRoot
& (Join-Path $PSScriptRoot 't597-shift-left-guards-checks.ps1') -RepoRoot $repoRoot
& (Join-Path $PSScriptRoot 't598-installer-doctor-mcp-checks.ps1') -RepoRoot $repoRoot
& (Join-Path $PSScriptRoot 't599-anti-theatre-checks.ps1') -RepoRoot $repoRoot
& (Join-Path $PSScriptRoot 't595-cli-mcp-signing-checks.ps1')
& (Join-Path $PSScriptRoot 'df-defect-immunity-checks.ps1')
