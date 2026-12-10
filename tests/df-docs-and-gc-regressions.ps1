#Requires -Version 7.6
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

. (Join-Path $PSScriptRoot 'git-fixture-temp.ps1')

function Assert-That([bool]$Condition, [string]$Name) {
    if (-not $Condition) { throw "FAIL: $Name" }
    Write-Host "PASS: $Name"
}

function Invoke-FixtureDf {
    param([Parameter(Mandatory)][string[]]$Arguments)
    $pwshExe = (Get-Process -Id $PID).Path
    $dfScript = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '../scripts/df.ps1')).Path
    $utf8NoBom = [Text.UTF8Encoding]::new($false)
    $psi = [Diagnostics.ProcessStartInfo]::new($pwshExe)
    $psi.UseShellExecute = $false
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.StandardOutputEncoding = $utf8NoBom
    $psi.StandardErrorEncoding = $utf8NoBom
    foreach ($name in @($psi.Environment.Keys)) {
        if ($name.StartsWith('GIT_', [StringComparison]::OrdinalIgnoreCase)) { $null = $psi.Environment.Remove($name) }
    }
    $psi.Environment['GCM_INTERACTIVE'] = 'never'
    foreach ($arg in (@('-NoLogo', '-NoProfile', '-NonInteractive', '-File', $dfScript) + $Arguments)) { $psi.ArgumentList.Add($arg) }
    $p = [Diagnostics.Process]::Start($psi)
    $out = $p.StandardOutput.ReadToEnd()
    $err = $p.StandardError.ReadToEnd()
    if (-not $p.WaitForExit(120000)) { try { if (-not $p.HasExited) { $p.Kill($true) } } catch {}; throw 'DF_FIXTURE_TIMEOUT' }
    return [pscustomobject]@{ ExitCode = $p.ExitCode; StdOut = $out; StdErr = $err }
}

function Invoke-FixtureGit {
    param([Parameter(Mandatory)][string]$Dir, [Parameter(Mandatory)][string[]]$Args, [Parameter(Mandatory)][string]$EmptyCfg)
    $gitExe = (Get-Command git -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
    $utf8NoBom = [Text.UTF8Encoding]::new($false)
    $psi = [Diagnostics.ProcessStartInfo]::new($gitExe)
    $psi.UseShellExecute = $false
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.StandardOutputEncoding = $utf8NoBom
    $psi.StandardErrorEncoding = $utf8NoBom
    foreach ($k in @($psi.Environment.Keys)) {
        if ($k.StartsWith('GIT_', [StringComparison]::OrdinalIgnoreCase)) { $null = $psi.Environment.Remove($k) }
    }
    $psi.Environment['GIT_CONFIG_NOSYSTEM'] = '1'
    $psi.Environment['GIT_CONFIG_GLOBAL'] = $EmptyCfg
    $psi.Environment['GCM_INTERACTIVE'] = 'never'
    $psi.Environment['LC_ALL'] = 'C'
    foreach ($a in (@('-C', $Dir) + $Args)) { $psi.ArgumentList.Add($a) }
    $p = [Diagnostics.Process]::Start($psi)
    $out = $p.StandardOutput.ReadToEnd()
    $err = $p.StandardError.ReadToEnd()
    $null = $p.WaitForExit(30000)
    if ($p.ExitCode -ne 0) { throw "GIT_FAILED ($($Args -join ' ')): $err" }
    return $out.Trim()
}

$repoRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$emptyCfg = (Resolve-Path -LiteralPath (Join-Path $repoRoot 'config/git-empty.config')).Path
$utf8 = [Text.UTF8Encoding]::new($false, $true)

# 1. Rule 16 bilingual guides validation against live df help -Json commands
$helpRes = Invoke-FixtureDf -Arguments @('help', '-Json')
Assert-That ($helpRes.ExitCode -eq 0) 'df help -Json runs for guide parity check'
$helpCmds = @(($helpRes.StdOut | ConvertFrom-Json).commands | ForEach-Object { [string]$_.name })
Assert-That ($helpCmds.Count -eq 18) 'df help reports 18 documented commands'

foreach ($docPair in @(
    @{ path = (Join-Path $repoRoot 'docs/studio-v3-guide.ru.md'); label = 'RU' },
    @{ path = (Join-Path $repoRoot 'docs/studio-v3-guide.en.md'); label = 'EN' }
)) {
    Assert-That (Test-Path -LiteralPath $docPair.path -PathType Leaf) "Rule 16 guide exists ($($docPair.label))"
    $bytes = [IO.File]::ReadAllBytes($docPair.path)
    $hasBom = $bytes.Length -ge 3 -and $bytes[0] -eq 0xEF -and $bytes[1] -eq 0xBB -and $bytes[2] -eq 0xBF
    $txt = $utf8.GetString($bytes)
    Assert-That (-not $hasBom -and ($txt -notmatch "`r") -and $txt.EndsWith("`n")) "Rule 16 guide is LF UTF-8 no-BOM ($($docPair.label))"
    Assert-That ($txt -notmatch '(?i)(?:[a-z]:\\|@[a-z0-9.-]+\.[a-z]{2,})') "Rule 16 guide leaks zero host paths or personal emails ($($docPair.label))"
    foreach ($secNum in 1..7) {
        Assert-That ($txt -match "(?m)^## $secNum\. ") "Rule 16 guide includes section ## $secNum ($($docPair.label))"
    }
    foreach ($cmdName in $helpCmds) {
        Assert-That ($txt -match ("df " + [regex]::Escape($cmdName) + "\b")) "Rule 16 guide documents command 'df $cmdName' ($($docPair.label))"
    }
}

# 2. Isolated df task gc fixture (eligible merged vs active worktree vs unmerged vs T-013/quarantine)
$fixtureRoot = Join-Path ([IO.Path]::GetTempPath()) ('df-gc-' + [guid]::NewGuid().ToString('N'))
New-GitFixtureTempDirectory $fixtureRoot
try {
    $adminDir = Join-Path $fixtureRoot 'studio'
    $bareGit = Join-Path $adminDir '.git'
    $mainWt = Join-Path $adminDir '.worktrees/main'
    [void][IO.Directory]::CreateDirectory($bareGit)
    [void][IO.Directory]::CreateDirectory((Split-Path -Parent $mainWt))

    $null = Invoke-FixtureGit -Dir $bareGit -Args @('init', '--bare', '--initial-branch=main') -EmptyCfg $emptyCfg
    $null = Invoke-FixtureGit -Dir $bareGit -Args @('config', 'core.bare', 'true') -EmptyCfg $emptyCfg
    $null = Invoke-FixtureGit -Dir $bareGit -Args @('config', 'extensions.worktreeConfig', 'true') -EmptyCfg $emptyCfg

    $seedDir = Join-Path $fixtureRoot 'seed'
    [void][IO.Directory]::CreateDirectory((Join-Path $seedDir 'config'))
    $null = Invoke-FixtureGit -Dir $seedDir -Args @('init', '--initial-branch=main') -EmptyCfg $emptyCfg
    $null = Invoke-FixtureGit -Dir $seedDir -Args @('config', 'user.name', 'g0ldenc0de2027') -EmptyCfg $emptyCfg
    $null = Invoke-FixtureGit -Dir $seedDir -Args @('config', 'user.email', ('351911852+g0ldenc0de2027@' + 'users.noreply.github.com')) -EmptyCfg $emptyCfg
    [IO.File]::WriteAllText((Join-Path $seedDir 'config/worktree-quarantine.json'), '{"schemaVersion":1,"quarantines":[]}' + "`n", $utf8)
    $null = Invoke-FixtureGit -Dir $seedDir -Args @('add', 'config/worktree-quarantine.json') -EmptyCfg $emptyCfg
    $null = Invoke-FixtureGit -Dir $seedDir -Args @('commit', '-m', 'seed') -EmptyCfg $emptyCfg
    $null = Invoke-FixtureGit -Dir $seedDir -Args @('push', $bareGit, 'main:main') -EmptyCfg $emptyCfg

    $null = Invoke-FixtureGit -Dir $adminDir -Args @('worktree', 'add', $mainWt, 'main') -EmptyCfg $emptyCfg
    $null = Invoke-FixtureGit -Dir $mainWt -Args @('config', '--worktree', 'core.bare', 'false') -EmptyCfg $emptyCfg
    $null = Invoke-FixtureGit -Dir $mainWt -Args @('config', '--worktree', 'user.name', 'g0ldenc0de2027') -EmptyCfg $emptyCfg
    $null = Invoke-FixtureGit -Dir $mainWt -Args @('config', '--worktree', 'user.email', ('351911852+g0ldenc0de2027@' + 'users.noreply.github.com')) -EmptyCfg $emptyCfg

    # Branch 1: merged & free -> eligible for deletion
    $null = Invoke-FixtureGit -Dir $mainWt -Args @('branch', 'task/T-201-merged-free', 'main') -EmptyCfg $emptyCfg
    # Branch 2: merged & checked out in active worktree -> protected
    $wt202 = Join-Path $adminDir '.worktrees/T-202'
    $null = Invoke-FixtureGit -Dir $adminDir -Args @('worktree', 'add', '-b', 'task/T-202-active-wt', $wt202, 'main') -EmptyCfg $emptyCfg
    $null = Invoke-FixtureGit -Dir $wt202 -Args @('config', '--worktree', 'core.bare', 'false') -EmptyCfg $emptyCfg
    # Branch 3: unmerged work -> protected
    $wt203 = Join-Path $adminDir '.worktrees/T-203'
    $null = Invoke-FixtureGit -Dir $adminDir -Args @('worktree', 'add', '-b', 'task/T-203-unmerged', $wt203, 'main') -EmptyCfg $emptyCfg
    [IO.File]::WriteAllText((Join-Path $wt203 'feature.txt'), "unmerged`n", $utf8)
    $null = Invoke-FixtureGit -Dir $wt203 -Args @('config', '--worktree', 'core.bare', 'false') -EmptyCfg $emptyCfg
    $null = Invoke-FixtureGit -Dir $wt203 -Args @('config', '--worktree', 'user.name', 'g0ldenc0de2027') -EmptyCfg $emptyCfg
    $null = Invoke-FixtureGit -Dir $wt203 -Args @('config', '--worktree', 'user.email', ('351911852+g0ldenc0de2027@' + 'users.noreply.github.com')) -EmptyCfg $emptyCfg
    $null = Invoke-FixtureGit -Dir $wt203 -Args @('add', 'feature.txt') -EmptyCfg $emptyCfg
    $null = Invoke-FixtureGit -Dir $wt203 -Args @('commit', '-m', 'wip') -EmptyCfg $emptyCfg
    $null = Invoke-FixtureGit -Dir $mainWt -Args @('worktree', 'remove', $wt203) -EmptyCfg $emptyCfg
    # Branch 4: T-013 quarantined -> always protected even when merged and detached
    $null = Invoke-FixtureGit -Dir $mainWt -Args @('branch', 'task/T-013-quarantined', 'main') -EmptyCfg $emptyCfg

    $dry = Invoke-FixtureDf -Arguments @('task', 'gc', '-BaseRef', 'main', '-ProjectRoot', $mainWt, '-DryRun', '-Json')
    Assert-That ($dry.ExitCode -eq 0) 'df task gc -DryRun exits 0'
    $dryData = $dry.StdOut | ConvertFrom-Json
    Assert-That (
        $dryData.status -ceq 'dry_run' -and
        $dryData.eligibleCount -eq 1 -and
        $dryData.eligible[0] -ceq 'task/T-201-merged-free' -and
        (@($dryData.skippedActiveWorktree) -ccontains 'task/T-202-active-wt') -and
        (@($dryData.skippedUnmerged) -ccontains 'task/T-203-unmerged') -and
        (@($dryData.skippedQuarantined) -ccontains 'task/T-013-quarantined')
    ) 'df task gc -DryRun classifies eligible, active, unmerged, and quarantined branches accurately'

    $realGc = Invoke-FixtureDf -Arguments @('task', 'gc', '-BaseRef', 'main', '-ProjectRoot', $mainWt, '-Json')
    Assert-That ($realGc.ExitCode -eq 0) 'df task gc exits 0'
    $realData = $realGc.StdOut | ConvertFrom-Json
    $remainingRefs = @((Invoke-FixtureGit -Dir $mainWt -Args @('for-each-ref', '--format=%(refname:short)', 'refs/heads/task/') -EmptyCfg $emptyCfg) -split "`r?`n")
    Assert-That (
        $realData.status -ceq 'cleaned' -and
        $realData.deletedCount -eq 1 -and
        $realData.deleted[0] -ceq 'task/T-201-merged-free' -and
        ($remainingRefs -cnotcontains 'task/T-201-merged-free') -and
        ($remainingRefs -ccontains 'task/T-202-active-wt') -and
        ($remainingRefs -ccontains 'task/T-203-unmerged') -and
        ($remainingRefs -ccontains 'task/T-013-quarantined')
    ) 'df task gc deletes ONLY eligible merged branch and preserves active/unmerged/quarantined'

    # 3. Extended cleanup: -IncludeMergedWorktrees removes clean merged/squash-merged worktrees while protecting dirty worktrees
    # Add a squash-merged worktree (T-204) and a dirty merged worktree (T-205)
    $wt204 = Join-Path $adminDir '.worktrees/T-204'
    $null = Invoke-FixtureGit -Dir $adminDir -Args @('worktree', 'add', '-b', 'task/T-204-squash-merged', $wt204, 'main') -EmptyCfg $emptyCfg
    [IO.File]::WriteAllText((Join-Path $wt204 'sq.txt'), "squash-patch`n", $utf8)
    $null = Invoke-FixtureGit -Dir $wt204 -Args @('config', '--worktree', 'core.bare', 'false') -EmptyCfg $emptyCfg
    $null = Invoke-FixtureGit -Dir $wt204 -Args @('config', '--worktree', 'user.name', 'g0ldenc0de2027') -EmptyCfg $emptyCfg
    $null = Invoke-FixtureGit -Dir $wt204 -Args @('config', '--worktree', 'user.email', ('351911852+g0ldenc0de2027@' + 'users.noreply.github.com')) -EmptyCfg $emptyCfg
    $null = Invoke-FixtureGit -Dir $wt204 -Args @('add', 'sq.txt') -EmptyCfg $emptyCfg
    $null = Invoke-FixtureGit -Dir $wt204 -Args @('commit', '-m', 'sq-feature') -EmptyCfg $emptyCfg
    [IO.File]::WriteAllText((Join-Path $mainWt 'sq.txt'), "squash-patch`n", $utf8)
    $null = Invoke-FixtureGit -Dir $mainWt -Args @('add', 'sq.txt') -EmptyCfg $emptyCfg
    $null = Invoke-FixtureGit -Dir $mainWt -Args @('commit', '-m', 'squash into main') -EmptyCfg $emptyCfg

    $wt205 = Join-Path $adminDir '.worktrees/T-205'
    $null = Invoke-FixtureGit -Dir $adminDir -Args @('worktree', 'add', '-b', 'task/T-205-dirty-merged', $wt205, 'main') -EmptyCfg $emptyCfg
    $null = Invoke-FixtureGit -Dir $wt205 -Args @('config', '--worktree', 'core.bare', 'false') -EmptyCfg $emptyCfg
    [IO.File]::WriteAllText((Join-Path $wt205 'untracked.tmp'), "keep-me`n", $utf8)

    $wtDry = Invoke-FixtureDf -Arguments @('task', 'gc', '-BaseRef', 'main', '-ProjectRoot', $mainWt, '-IncludeMergedWorktrees', '-DryRun', '-Json')
    Assert-That ($wtDry.ExitCode -eq 0) 'df task gc -IncludeMergedWorktrees -DryRun exits 0'
    $wtDryData = $wtDry.StdOut | ConvertFrom-Json
    Assert-That (
        $wtDryData.includeMergedWorktrees -eq $true -and
        (@($wtDryData.eligibleWorktrees) -ccontains 'task/T-202-active-wt') -and
        (@($wtDryData.eligibleWorktrees) -ccontains 'task/T-204-squash-merged') -and
        (@($wtDryData.skippedDirtyWorktree) -ccontains 'task/T-205-dirty-merged') -and
        (@($wtDryData.skippedUnmerged) -ccontains 'task/T-203-unmerged') -and
        (@($wtDryData.skippedQuarantined) -ccontains 'task/T-013-quarantined')
    ) 'df task gc -IncludeMergedWorktrees -DryRun classifies clean, squash-merged, dirty, unmerged, and quarantined worktrees'

    $wtReal = Invoke-FixtureDf -Arguments @('task', 'gc', '-BaseRef', 'main', '-ProjectRoot', $mainWt, '-IncludeMergedWorktrees', '-Json')
    Assert-That ($wtReal.ExitCode -eq 0) 'df task gc -IncludeMergedWorktrees exits 0'
    $wtRealData = $wtReal.StdOut | ConvertFrom-Json
    $afterRefs = @((Invoke-FixtureGit -Dir $mainWt -Args @('for-each-ref', '--format=%(refname:short)', 'refs/heads/task/') -EmptyCfg $emptyCfg) -split "`r?`n")
    Assert-That (
        (@($wtRealData.removedWorktrees) -ccontains 'task/T-202-active-wt') -and
        (@($wtRealData.removedWorktrees) -ccontains 'task/T-204-squash-merged') -and
        -not (Test-Path -LiteralPath $wt202) -and
        -not (Test-Path -LiteralPath $wt204) -and
        (Test-Path -LiteralPath $wt205) -and
        ($afterRefs -cnotcontains 'task/T-202-active-wt') -and
        ($afterRefs -cnotcontains 'task/T-204-squash-merged') -and
        ($afterRefs -ccontains 'task/T-205-dirty-merged') -and
        ($afterRefs -ccontains 'task/T-203-unmerged') -and
        ($afterRefs -ccontains 'task/T-013-quarantined')
    ) 'df task gc -IncludeMergedWorktrees removes clean merged/squash worktrees and preserves dirty/unmerged/quarantined'

    # 4. Multi-commit squash merge & missing-dir registered worktree cleanup
    $wt206 = Join-Path $adminDir '.worktrees/T-206'
    $null = Invoke-FixtureGit -Dir $adminDir -Args @('worktree', 'add', '-b', 'task/T-206-multi-squash', $wt206, 'main') -EmptyCfg $emptyCfg
    $null = Invoke-FixtureGit -Dir $wt206 -Args @('config', '--worktree', 'core.bare', 'false') -EmptyCfg $emptyCfg
    $null = Invoke-FixtureGit -Dir $wt206 -Args @('config', '--worktree', 'user.name', 'g0ldenc0de2027') -EmptyCfg $emptyCfg
    $null = Invoke-FixtureGit -Dir $wt206 -Args @('config', '--worktree', 'user.email', ('351911852+g0ldenc0de2027@' + 'users.noreply.github.com')) -EmptyCfg $emptyCfg
    [IO.File]::WriteAllText((Join-Path $wt206 'ms1.txt'), "part1`n", $utf8)
    $null = Invoke-FixtureGit -Dir $wt206 -Args @('add', 'ms1.txt') -EmptyCfg $emptyCfg
    $null = Invoke-FixtureGit -Dir $wt206 -Args @('commit', '-m', 'multi part 1') -EmptyCfg $emptyCfg
    [IO.File]::WriteAllText((Join-Path $wt206 'ms2.txt'), "part2`n", $utf8)
    $null = Invoke-FixtureGit -Dir $wt206 -Args @('add', 'ms2.txt') -EmptyCfg $emptyCfg
    $null = Invoke-FixtureGit -Dir $wt206 -Args @('commit', '-m', 'multi part 2') -EmptyCfg $emptyCfg
    [IO.File]::WriteAllText((Join-Path $mainWt 'ms1.txt'), "part1`n", $utf8)
    [IO.File]::WriteAllText((Join-Path $mainWt 'ms2.txt'), "part2`n", $utf8)
    $null = Invoke-FixtureGit -Dir $mainWt -Args @('add', 'ms1.txt', 'ms2.txt') -EmptyCfg $emptyCfg
    $null = Invoke-FixtureGit -Dir $mainWt -Args @('commit', '-m', 'squash multi-commit PR (#206)') -EmptyCfg $emptyCfg

    $wt207 = Join-Path $adminDir '.worktrees/T-207'
    $null = Invoke-FixtureGit -Dir $adminDir -Args @('worktree', 'add', '-b', 'task/T-207-missing-wt', $wt207, 'main') -EmptyCfg $emptyCfg
    Remove-Item -LiteralPath $wt207 -Recurse -Force

    $gcMulti = (Invoke-FixtureDf -Arguments @('task', 'gc', '-BaseRef', 'main', '-ProjectRoot', $mainWt, '-IncludeMergedWorktrees', '-Json')).StdOut | ConvertFrom-Json
    $afterMultiRefs = @((Invoke-FixtureGit -Dir $mainWt -Args @('for-each-ref', '--format=%(refname:short)', 'refs/heads/task/') -EmptyCfg $emptyCfg) -split "`r?`n")
    Assert-That (
        (@($gcMulti.deleted) -ccontains 'task/T-206-multi-squash') -and
        (@($gcMulti.deleted) -ccontains 'task/T-207-missing-wt') -and
        ($afterMultiRefs -cnotcontains 'task/T-206-multi-squash') -and
        ($afterMultiRefs -cnotcontains 'task/T-207-missing-wt')
    ) 'df task gc detects multi-commit squash merges and cleans missing-dir merged worktrees'

    # 5. T-237 Hygiene: F6 bare admin-root guard, F1 README KB count sync, F2/F3 capability-map, F8 tasks/INDEX.md, F10 .index/ docs, F12 spec-golden
    $adminGuardRes = Invoke-FixtureDf -Arguments @('doctor', '-ProjectRoot', $adminDir, '-Json')
    Assert-That ($adminGuardRes.ExitCode -ne 0 -and $adminGuardRes.StdErr.Contains('DF_ADMIN_ROOT_NOT_WORKTREE')) 'F6: df doctor fails closed on bare admin root with DF_ADMIN_ROOT_NOT_WORKTREE guidance'

    $readmeTxt = [IO.File]::ReadAllText((Join-Path $repoRoot 'README.md'), $utf8)
    Assert-That ($readmeTxt.Contains('1.0.0-v3.22') -and $readmeTxt.Contains('27 принятых локальных записей') -and $readmeTxt.Contains('10 канонических записей общей БЗ') -and -not $readmeTxt.Contains('24 верифицированные локальные записи')) 'F1: README.md syncs 1.0.0-v3.22 and Dual-KB 27/10 counts consistently'

    $capMap = [IO.File]::ReadAllText((Join-Path $repoRoot 'config/capability-map.json'), $utf8) | ConvertFrom-Json
    Assert-That ($capMap.productVersion -ceq '1.0.0-v3.22' -and $capMap.layerA.workflows.kind -ceq 'specification workflows' -and $capMap.layerBC_v2.status -ceq 'DRAFT / NOT READY') 'F2/F3: config/capability-map.json documents v3.22 Layer A vs v2.0 DRAFT and P1-P12 specification workflows'

    # DF-24 & GOV-01: sync checks for spec/ТЗ.md, spec/СОСТОЯНИЕ.md, config/*.json, CHANGELOG.md, CODEOWNERS, CONTRIBUTING.md, and RULES 0.5.1
    $tzTxt = [IO.File]::ReadAllText((Join-Path $repoRoot 'spec/ТЗ.md'), $utf8)
    $stateTxt = [IO.File]::ReadAllText((Join-Path $repoRoot 'spec/СОСТОЯНИЕ.md'), $utf8)
    Import-Module (Join-Path $repoRoot 'scripts/lib/DfMcp.psm1') -Force
    $mcpTools = @(Get-McpToolDefinitions)
    $orchCount = @($mcpTools | Where-Object name -CLike 'orch_*').Count
    $mcpTotal = $mcpTools.Count
    $baseCount = $mcpTotal - $orchCount
    $mcpCountPattern = '\*\*{0}\*\* MCP-инструмент(?:а|ов)? \({1} базовых и {2} `orch_\*`\)' -f $mcpTotal,$baseCount,$orchCount
    Assert-That ($tzTxt.Contains("$($helpCmds.Count) команд") -and $tzTxt -cmatch $mcpCountPattern -and
        $stateTxt -cmatch $mcpCountPattern) 'DF-24: specification and release state match the live CLI and MCP catalogs'
    $expectedTools = ($mcpTools | ForEach-Object { '`{0}`' -f $_.name }) -join ', '
    foreach ($language in @('ru','en')) {
        $guidePath = Join-Path $repoRoot "docs/studio-v3-guide.$language.md"
        $mcpLine = (Select-String -LiteralPath $guidePath -Pattern '^- `df mcp` ').Line
        Assert-That ($mcpLine.Contains(('`{0}`' -f $mcpTotal)) -and $mcpLine.Contains($expectedTools)) "REQ-11: Studio guide lists the live MCP catalog ($language)"
    }
    $chgTxt = [IO.File]::ReadAllText((Join-Path $repoRoot 'CHANGELOG.md'), $utf8)
    $capTxt = [IO.File]::ReadAllText((Join-Path $repoRoot 'config/capability-map.json'), $utf8)
    $rtTxt = [IO.File]::ReadAllText((Join-Path $repoRoot 'config/runtime-support.json'), $utf8)
    $ownersTxt = [IO.File]::ReadAllText((Join-Path $repoRoot '.github/CODEOWNERS'), $utf8)
    $contribTxt = [IO.File]::ReadAllText((Join-Path $repoRoot 'CONTRIBUTING.md'), $utf8)
    $policyLock = [IO.File]::ReadAllText((Join-Path $repoRoot 'rules/policy-lock.json'), $utf8) | ConvertFrom-Json
    Assert-That (
        $tzTxt.Contains('1.0.0-v3.22') -and $tzTxt.Contains('87 × 10 = 870') -and
        $stateTxt.Contains('1.0.0-v3.22') -and
        $chgTxt.Contains('## 1.0.0-v3.22') -and
        $capTxt.Contains('1.0.0-v3.22') -and $rtTxt.Contains('2026-12-06') -and
        $ownersTxt.Contains('@g0ldenc0de2027') -and
        $contribTxt.Contains('scripts/quality-gate.ps1') -and
        $contribTxt -notmatch '(?i)(?:[a-z]:\\|@[a-z0-9.-]+\.[a-z]{2,})' -and
        $policyLock.version -ceq '0.5.1' -and @($policyLock.files).Count -eq 8 -and
        (Test-Path -LiteralPath (Join-Path $repoRoot 'docs/rules-coverage.md') -PathType Leaf) -and
        -not (Test-Path -LiteralPath (Join-Path $repoRoot 'rules/COVERAGE.md'))
    ) 'DF-24/GOV-01/GOV-COVERAGE: v3.22 metadata parity and RULES 0.5.1 (8 pinned files + docs/rules-coverage.md) pass cleanly'

    $idxRes = Invoke-FixtureDf -Arguments @('task', 'index', '-DryRun', '-Json')
    $idxObj = $idxRes.StdOut | ConvertFrom-Json
    Assert-That ($idxRes.ExitCode -eq 0 -and $idxObj.totalTasks -ge 10 -and (Test-Path -LiteralPath (Join-Path $repoRoot 'tasks/INDEX.md') -PathType Leaf)) 'F8: df task index -DryRun and tasks/INDEX.md inventory all task cards'

    $handoffTxt = [IO.File]::ReadAllText((Join-Path $repoRoot 'docs/handoff.md'), $utf8)
    Assert-That ($handoffTxt.Contains('.index/') -and $handoffTxt.Contains('df kb index')) 'F10: docs/handoff.md documents .index/ cache lifecycle and df kb index rebuild'

    Import-Module (Join-Path $repoRoot 'scripts/lib/SpecEngine.psm1') -Force
    $goldenDir = Join-Path $repoRoot 'tests/fixtures/spec-golden'
    $liteS2 = Test-DfS2AutoBreaker -RiskProfile 'Lite' -Tier 'C1' -SpecPath (Join-Path $goldenDir 'lite-clean.md')
    $liteLint = Invoke-DfSpecLint -ProjectRoot $repoRoot -SpecPath 'tests/fixtures/spec-golden/lite-clean.md' -RiskProfile 'Lite'
    $stdLint = Invoke-DfSpecLint -ProjectRoot $repoRoot -SpecPath 'tests/fixtures/spec-golden/standard-valid.md' -RiskProfile 'Lite'
    $stdS2 = Test-DfS2AutoBreaker -RiskProfile 'Standard' -SpecPath (Join-Path $goldenDir 'standard-valid.md')
    $negLint = Invoke-DfSpecLint -ProjectRoot $repoRoot -SpecPath 'tests/fixtures/spec-golden/full-negative-ambiguous.md' -RiskProfile 'Lite' -Strict
    $negS2 = Test-DfS2AutoBreaker -RiskProfile 'Full' -SpecPath (Join-Path $goldenDir 'full-negative-ambiguous.md')
    Assert-That (
        $liteS2.autoProceed -and $liteS2.action -ceq 'AUTO_PROCEED' -and $liteLint.errorCount -eq 0 -and
        $stdLint.errorCount -eq 0 -and $stdLint.requirementCount -ge 3 -and -not $stdS2.autoProceed -and $stdS2.action -ceq 'STOP_ASSUMPTION_CARD' -and
        $negLint.status -ceq 'fail' -and -not $negS2.autoProceed -and ($negS2.triggeredRiskFlags -ccontains 'payments')
    ) 'F12: tests/fixtures/spec-golden/ fixtures validate Lite AUTO_PROCEED, Standard strict spec, and Full payment trigger stop'

    # 6. T-239: docs/local-knowledge.md FAQ codes & Dual-KB 2.0 CLI parity
    $lkPath = Join-Path $repoRoot 'docs/local-knowledge.md'
    Assert-That (Test-Path -LiteralPath $lkPath -PathType Leaf) 'T-239: docs/local-knowledge.md exists'
    $lkBytes = [IO.File]::ReadAllBytes($lkPath)
    $lkHasBom = ($lkBytes.Length -ge 3 -and $lkBytes[0] -eq 0xEF -and $lkBytes[1] -eq 0xBB -and $lkBytes[2] -eq 0xBF)
    $lkRaw = $utf8.GetString($lkBytes)
    Assert-That (-not $lkHasBom -and -not $lkRaw.Contains("`r")) 'T-239: docs/local-knowledge.md is LF UTF-8 no-BOM'
    Assert-That ($lkRaw -notmatch '(?i)(?:[a-z]:\\|@[a-z0-9.-]+\.[a-z]{2,})') 'T-239: docs/local-knowledge.md leaks zero host paths or personal emails'
    Assert-That (
        $lkRaw.Contains('.index/kb.sqlite') -and
        $lkRaw.Contains('-Audience portfolio|internal') -and
        $lkRaw.Contains('DF_ADMIN_ROOT_NOT_WORKTREE') -and
        $lkRaw.Contains('DF_ADMIN_ROOT_REQUIRED') -and
        $lkRaw.Contains('DF_DOCTOR_FAILED') -and
        $lkRaw.Contains('KB_SHARED_UNAVAILABLE') -and
        $lkRaw.Contains('kbReleaseReady') -and
        $lkRaw.Contains('studio-v3-guide.ru.md') -and
        (Test-Path -LiteralPath (Join-Path $repoRoot 'docs/studio-v3-guide.ru.md') -PathType Leaf)
    ) 'T-239: docs/local-knowledge.md documents synced Dual-KB 2.0 flags, df doctor FAQ codes, and valid guide link'

    # 7. T-240: Lite negative golden fixture (ADR-02 S2-AUTO risk triggers + strict lint)
    $liteNegPath = Join-Path $goldenDir 'lite-negative-risk-trigger.md'
    Assert-That (Test-Path -LiteralPath $liteNegPath -PathType Leaf) 'T-240: lite-negative-risk-trigger.md exists'
    $liteNegBytes = [IO.File]::ReadAllBytes($liteNegPath)
    $liteNegHasBom = ($liteNegBytes.Length -ge 3 -and $liteNegBytes[0] -eq 0xEF -and $liteNegBytes[1] -eq 0xBB -and $liteNegBytes[2] -eq 0xBF)
    $liteNegRaw = $utf8.GetString($liteNegBytes)
    Assert-That (-not $liteNegHasBom -and -not $liteNegRaw.Contains("`r")) 'T-240: lite-negative-risk-trigger.md is LF UTF-8 no-BOM'
    Assert-That ($liteNegRaw -notmatch '(?i)(?:[a-z]:\\|@[a-z0-9.-]+\.[a-z]{2,})') 'T-240: lite-negative-risk-trigger.md leaks zero host paths or personal emails'
    $liteNegS2 = Test-DfS2AutoBreaker -RiskProfile 'Lite' -Tier 'C1' -SpecPath $liteNegPath
    $liteNegLint = Invoke-DfSpecLint -ProjectRoot $repoRoot -SpecPath 'tests/fixtures/spec-golden/lite-negative-risk-trigger.md' -RiskProfile 'Lite' -Strict
    Assert-That (
        -not $liteNegS2.autoProceed -and
        $liteNegS2.action -ceq 'STOP_ASSUMPTION_CARD' -and
        ($liteNegS2.triggeredRiskFlags -ccontains 'auth') -and
        ($liteNegS2.triggeredRiskFlags -ccontains 'pii') -and
        $liteNegLint.status -ceq 'fail' -and
        $liteNegLint.errorCount -ge 1
    ) 'T-240: Lite/C1 triggers STOP_ASSUMPTION_CARD (auth+pii) and fails Invoke-DfSpecLint -Strict cleanly'

    # 8. T-264: df help parity + onboarding docs & Rule 15 Control Center exception
    $helpObj = $helpRes.StdOut | ConvertFrom-Json
    $helpCommandsMap = @{}
    foreach ($cmd in @($helpObj.commands)) { $helpCommandsMap[[string]$cmd.name] = [string]$cmd.summary }
    Assert-That (
        $helpCommandsMap['task'].Contains('index') -and
        $helpCommandsMap['task'].Contains('audit') -and
        $helpCommandsMap['task'].Contains('packet') -and
        $helpCommandsMap['kb'].Contains('inbox') -and
        $helpCommandsMap['kb'].Contains('promote') -and
        $helpCommandsMap['kb'].Contains('ingest') -and
        $helpCommandsMap['gate'].Contains('-HighTrust') -and
        $helpCommandsMap['gate'].Contains('-Capabilities') -and
        $helpCommandsMap['gate'].Contains('-Strict') -and
        $helpCommandsMap['spec'].Contains('context-pack') -and
        $helpCommandsMap['handover'].Contains('-VerifyClaims') -and
        $helpCommandsMap['handover'].Contains('-ClientContour') -and
        $helpCommandsMap['backup'].Contains('drill') -and
        $helpCommandsMap['backup'].Contains('keygen') -and
        $helpCommandsMap['new'].Contains('-ClientContour') -and
        $helpCommandsMap['template'].Contains('clone') -and
        $helpCommandsMap['template'].Contains('capture') -and
        $helpCommandsMap['template'].Contains('inbox') -and
        $helpCommandsMap['template'].Contains('upgrade') -and
        $helpCommandsMap['template'].Contains('rollback') -and
        $helpCommandsMap['orch'].Contains('verify-chain') -and
        $helpCommandsMap['orch'].Contains('reconcile')
    ) 'T-264/T-266/T-267/T-271: df help -Json summaries stay in parity with implemented subcommands and flags'

    foreach ($docRel in @('control-center/README.md', 'docs/QUICK-START-AGENT.md')) {
        $docPath = Join-Path $repoRoot $docRel
        Assert-That (Test-Path -LiteralPath $docPath -PathType Leaf) "T-264: $docRel exists"
        $docBytes = [IO.File]::ReadAllBytes($docPath)
        $docBom = ($docBytes.Length -ge 3 -and $docBytes[0] -eq 0xEF -and $docBytes[1] -eq 0xBB -and $docBytes[2] -eq 0xBF)
        $docText = $utf8.GetString($docBytes)
        Assert-That (-not $docBom -and -not $docText.Contains("`r")) "T-264: $docRel is LF UTF-8 no-BOM"
        Assert-That ($docText -notmatch '(?i)(?:[a-z]:\\|@[a-z0-9.-]+\.[a-z]{2,})') "T-264: $docRel leaks zero host paths or personal emails"
    }
    $ccReadme = [IO.File]::ReadAllText((Join-Path $repoRoot 'control-center/README.md'), $utf8)
    Assert-That ($ccReadme.Contains('A4') -and $ccReadme.Contains('Rule 15') -and $ccReadme.Contains('package-lock.json')) 'T-264: control-center/README.md documents Rule 15 A4 exception and supply-chain lockfile'

    $ruGuideTxt = [IO.File]::ReadAllText((Join-Path $repoRoot 'docs/studio-v3-guide.ru.md'), $utf8)
    $enGuideTxt = [IO.File]::ReadAllText((Join-Path $repoRoot 'docs/studio-v3-guide.en.md'), $utf8)
    Assert-That (
        -not $ruGuideTxt.Contains('-TargetAudience') -and -not $enGuideTxt.Contains('-TargetAudience') -and
        $ruGuideTxt.Contains('-Audience portfolio|internal') -and $enGuideTxt.Contains('-Audience portfolio|internal')
    ) 'T-264: studio-v3-guide RU/EN use -Audience instead of -TargetAudience'

    $viewerDocTxt = [IO.File]::ReadAllText((Join-Path $repoRoot 'docs/project-viewer.md'), $utf8)
    Assert-That (-not $viewerDocTxt.Contains('task.ps1') -and $viewerDocTxt.Contains('87')) 'T-264: docs/project-viewer.md replaces task.ps1 and documents 87 i18n keys'

    $lkAfterEnglish = ($lkRaw -split '(?m)^## English quick reference\r?\n', 2)[1]
    Assert-That ($null -ne $lkAfterEnglish -and $lkAfterEnglish -notmatch '[\u0400-\u04FF]') 'T-264: docs/local-knowledge.md keeps English quick reference free of Cyrillic text'

    Assert-That (
        $tzTxt.Contains('g0ldenc0de2027') -and
        -not $tzTxt.Contains('Sc0ch') -and
        $tzTxt.Contains('G4') -and
        $tzTxt.Contains('Merge(G7)') -and
        $tzTxt.Contains('G9') -and
        $tzTxt.Contains('G10')
    ) 'T-264: spec/ТЗ.md uses g0ldenc0de2027 and documents G4/Merge(G7)/G9/G10 gate matrix'
} finally {
    Remove-GitFixtureTempDirectory $fixtureRoot
}
