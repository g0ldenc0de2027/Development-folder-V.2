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
    $dfScript = (Resolve-Path (Join-Path $PSScriptRoot '../scripts/df.ps1')).Path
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

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$emptyCfg = (Resolve-Path (Join-Path $repoRoot 'config/git-empty.config')).Path
$utf8 = [Text.UTF8Encoding]::new($false, $true)

# 1. Rule 16 bilingual guides validation against live df help -Json commands
$helpRes = Invoke-FixtureDf -Arguments @('help', '-Json')
Assert-That ($helpRes.ExitCode -eq 0) 'df help -Json runs for guide parity check'
$helpCmds = @(($helpRes.StdOut | ConvertFrom-Json).commands | ForEach-Object { [string]$_.name })
Assert-That ($helpCmds.Count -eq 16) 'df help reports 16 documented commands'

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
} finally {
    Remove-GitFixtureTempDirectory $fixtureRoot
}
