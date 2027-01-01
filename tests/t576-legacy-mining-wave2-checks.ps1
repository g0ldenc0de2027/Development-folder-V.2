#Requires -Version 7.6
[CmdletBinding()]
param(
    [string]$RepoRoot,
    [string]$TempRoot = [IO.Path]::GetTempPath()
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$utf8 = [Text.UTF8Encoding]::new($false)

if ([string]::IsNullOrWhiteSpace($RepoRoot)) {
    $RepoRoot = Split-Path -Parent $PSScriptRoot
}
$repoRootFull = [IO.Path]::GetFullPath((Resolve-Path -LiteralPath $RepoRoot -ErrorAction Stop).ProviderPath)
$dfCli = Join-Path $repoRootFull 'scripts/df.ps1'
$modPath = Join-Path $repoRootFull 'scripts/lib/GitBundleAndRelease.psm1'
$sastScript = Join-Path $repoRootFull 'scripts/verify-sast-canaries.ps1'
$watchScript = Join-Path $repoRootFull 'scripts/security-watch.ps1'

Import-Module $modPath -Force

$passed = 0
function Assert-True([bool]$Cond, [string]$Msg) {
    if (-not $Cond) { throw "T576_ASSERT_FAILED:$Msg" }
}
function Assert-Throws([scriptblock]$Action, [string]$Pattern, [string]$Label) {
    $threw = $false
    try { & $Action }
    catch {
        if ($_.Exception.Message -notmatch $Pattern) {
            throw "T576_WRONG_ERROR:${Label}:got=$($_.Exception.Message):want=$Pattern"
        }
        $threw = $true
    }
    if (-not $threw) { throw "T576_EXPECTED_THROW:$Label" }
}
function Case([string]$Name, [scriptblock]$Body) {
    & $Body
    $script:passed++
    Write-Output "PASS: $Name"
}

$sandbox = Join-Path ([IO.Path]::GetFullPath($TempRoot)) ('df-t576-' + [guid]::NewGuid().ToString('N').Substring(0, 16))
[void][IO.Directory]::CreateDirectory($sandbox)

try {
    # 1. Big-int SemVer 2.0.0
    Case 'T-576: Test-DfSemVer and Compare-DfSemVer handle prereleases and >Int64 identifiers' {
        Assert-True (Test-DfSemVer '1.2.3').valid 'basic valid'
        Assert-True (Test-DfSemVer 'v2.0.0-rc.1').valid 'v prefix valid'
        Assert-True (-not (Test-DfSemVer '01.2.3').valid) 'leading zero rejected'
        Assert-True (-not (Test-DfSemVer '1.2.3+build.1').valid) 'build metadata rejected for tags'
        Assert-True ((Compare-DfSemVer '1.0.0' '1.0.1') -eq -1) 'patch asc'
        Assert-True ((Compare-DfSemVer '1.0.0-alpha.1' '1.0.0-alpha.2') -eq -1) 'pre num asc'
        Assert-True ((Compare-DfSemVer '1.0.0-alpha' '1.0.0') -eq -1) 'single-segment pre below release'
        Assert-True ((Compare-DfSemVer '1.0.0-alpha.2' '1.0.0') -eq -1) 'pre below release'
        $bigA = '999999999999999999999999999998.0.0'
        $bigB = '999999999999999999999999999999.0.0'
        Assert-True ((Compare-DfSemVer $bigA $bigB) -eq -1) 'unbounded bigint compare'
        Assert-True ((Compare-DfSemVer $bigB $bigB) -eq 0) 'unbounded bigint equal'
    }

    # Prepare isolated Git repository fixture
    $gitRepo = Join-Path $sandbox 'sample-proj'
    $backupDest = Join-Path $sandbox 'backups'
    [void][IO.Directory]::CreateDirectory($gitRepo)
    [void][IO.Directory]::CreateDirectory($backupDest)
    [IO.File]::WriteAllText((Join-Path $gitRepo 'README.md'), "# Sample`n", $utf8)
    [IO.File]::WriteAllText((Join-Path $gitRepo '.df-project.json'), '{"project_id":"11111111-2222-3333-4444-555555555555"}' + "`n", $utf8)
    Assert-True ((Invoke-IsolatedGit $gitRepo @('init', '-b', 'main')).ExitCode -eq 0) 'git init'
    Assert-True ((Invoke-IsolatedGit $gitRepo @('config', 'user.name', 'Test User')).ExitCode -eq 0) 'git name'
    Assert-True ((Invoke-IsolatedGit $gitRepo @('config', 'user.email', 'test@example.invalid')).ExitCode -eq 0) 'git email'
    Assert-True ((Invoke-IsolatedGit $gitRepo @('add', '.')).ExitCode -eq 0) 'git add'
    Assert-True ((Invoke-IsolatedGit $gitRepo @('commit', '-m', 'init')).ExitCode -eq 0) 'git commit'
    Assert-True ((Invoke-IsolatedGit $gitRepo @('tag', 'v1.0.0')).ExitCode -eq 0) 'git tag'

    # 2. Git bundle backup + -TestRestore + Keep pruning + containment
    Case 'T-576: Invoke-DfGitBundleBackup creates verified bundle with TestRestore and prunes old bundles' {
        $b1 = Invoke-DfGitBundleBackup -ProjectRoot $gitRepo -Destination $backupDest -Keep 1 -TestRestore -TempRoot $sandbox
        Assert-True ($b1.status -ceq 'pass') 'b1 status'
        Assert-True ($b1.testRestoreVerified) 'b1 restore verified'
        Assert-True ($b1.verifiedRefs -ge 2) 'b1 verified main + tag'
        Assert-True (Test-Path -LiteralPath $b1.bundlePath -PathType Leaf) 'b1 exists'

        Start-Sleep -Milliseconds 60
        $b2 = Invoke-DfGitBundleBackup -ProjectRoot $gitRepo -Destination $backupDest -Keep 1 -TestRestore -TempRoot $sandbox
        Assert-True ($b2.prunedCount -eq 1) 'b2 pruned older bundle'
        Assert-True (-not (Test-Path -LiteralPath $b1.bundlePath)) 'b1 deleted by Keep=1'
        Assert-True (Test-Path -LiteralPath $b2.bundlePath) 'b2 retained'

        $insideDest = Join-Path $gitRepo 'nested-bak'
        Assert-Throws { Invoke-DfGitBundleBackup -ProjectRoot $gitRepo -Destination $insideDest -TempRoot $sandbox } 'BUNDLE_DEST_INSIDE_PROJECT' 'dest inside project'

        $subDir = Join-Path $gitRepo 'sub-dir'
        [void][IO.Directory]::CreateDirectory($subDir)
        Assert-Throws { Invoke-DfGitBundleBackup -ProjectRoot $subDir -Destination $backupDest -TempRoot $sandbox } 'BUNDLE_SUBDIR_NOT_ALLOWED' 'subdir rejected'
    }

    # 3. Release push policy
    Case 'T-576: Test-DfReleasePushPolicy enforces exact single push URL and blocks embedded credentials' {
        $goodUrl = 'https://github.com/example/sample.git'
        Assert-True ((Invoke-IsolatedGit $gitRepo @('remote', 'add', 'origin', $goodUrl)).ExitCode -eq 0) 'add origin'
        $polPath = Join-Path $gitRepo 'release-policy.json'
        [IO.File]::WriteAllText($polPath, ('{"schema_version":1,"remote":"origin","expected_push_url":"' + $goodUrl + '"}' + "`n"), $utf8)

        $ok = Test-DfReleasePushPolicy -ProjectRoot $gitRepo -Remote 'origin' -PolicyPath $polPath
        Assert-True ($ok.status -ceq 'pass') 'matching url pass'

        $credPol = Join-Path $sandbox 'cred-policy.json'
        [IO.File]::WriteAllText($credPol, '{"schema_version":1,"remote":"origin","expected_push_url":"https://user:pass@github.com/example/sample.git"}' + "`n", $utf8)
        Assert-Throws { Test-DfReleasePushPolicy -ProjectRoot $gitRepo -Remote 'origin' -PolicyPath $credPol } 'RELEASE_POLICY_EXPECTED_URL_UNSAFE' 'embedded creds blocked'

        $mismatchPol = Join-Path $sandbox 'mismatch-policy.json'
        [IO.File]::WriteAllText($mismatchPol, '{"schema_version":1,"remote":"origin","expected_push_url":"https://github.com/example/other.git"}' + "`n", $utf8)
        Assert-Throws { Test-DfReleasePushPolicy -ProjectRoot $gitRepo -Remote 'origin' -PolicyPath $mismatchPol } 'RELEASE_REMOTE_PUSH_URL_MISMATCH' 'mismatch url blocked'

        Assert-Throws { Test-DfReleasePushPolicy -ProjectRoot $gitRepo -Remote 'bad remote!' -PolicyPath $polPath } 'RELEASE_REMOTE_INVALID' 'invalid remote name'
    }

    # 4. SAST canaries (offline structural + TempRoot guard)
    Case 'T-576: verify-sast-canaries.ps1 validates 5 rules and 10 canary pairs offline and guards TempRoot' {
        $sastJson = (& $sastScript -RepoRoot $repoRootFull -TempRoot $sandbox -OfflineOnly -Json) -join "`n"
        Assert-True ($LASTEXITCODE -eq 0) 'sast exit 0'
        $sastData = $sastJson | ConvertFrom-Json
        Assert-True ($sastData.status -ceq 'pass' -and $sastData.rulesChecked -eq 5 -and $sastData.canaries -eq 10) 'sast counts'

        Assert-Throws { & $sastScript -RepoRoot $repoRootFull -TempRoot $gitRepo -OfflineOnly } 'SAST_TEMPROOT_INSIDE_REPO_FORBIDDEN' 'git repo temproot blocked'
    }

    # 5. Security watch (approval, config drift, baseline comparator)
    Case 'T-576: security-watch.ps1 enforces SHA-256 approvals, detects drift, and compares baseline' {
        $watchRoot = Join-Path $sandbox 'watch-root'
        $p1 = Join-Path $watchRoot 'proj-one'
        [void][IO.Directory]::CreateDirectory((Join-Path $p1 'config'))
        [IO.File]::WriteAllText((Join-Path $p1 '.df-project.json'), '{"project_id":"aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"}' + "`n", $utf8)
        $cfgFile = Join-Path $p1 'config/quality.json'
        [IO.File]::WriteAllText($cfgFile, '{"schema":1,"gate":"ok"}' + "`n", $utf8)

        # Unapproved fails with exit 1
        $prevEap = $ErrorActionPreference
        $ErrorActionPreference = 'Continue'
        $unapprovedRaw = (& $watchScript -Root $watchRoot -DryRun -Json) -join "`n"
        $unapprovedRc = $LASTEXITCODE
        $ErrorActionPreference = $prevEap
        Assert-True ($unapprovedRc -eq 1) 'unapproved exits 1'
        $unapprovedData = $unapprovedRaw | ConvertFrom-Json
        Assert-True ($unapprovedData.projects[0].state -ceq 'unapproved') 'unapproved state'
        Assert-True ($unapprovedData.projects[0].label -match '^Project-[a-f0-9]{16}$') 'redacted label'

        # Approve and verify green
        $null = & $watchScript -Root $watchRoot -ApproveProjectPath $p1 -Json
        Assert-True ($LASTEXITCODE -eq 0) 'approve exit 0'
        $greenRaw = (& $watchScript -Root $watchRoot -DryRun -Json) -join "`n"
        Assert-True ($LASTEXITCODE -eq 0) 'approved dry-run exit 0'
        $baselineFile = Join-Path $sandbox 'watch-baseline.json'
        [IO.File]::WriteAllText($baselineFile, $greenRaw + "`n", $utf8)

        # Hash approval does not mean that a scan ran. Non-dry-run must keep the project in attention.
        $unscannedRaw = (& $watchScript -Root $watchRoot -Json) -join "`n"
        $unscannedRc = $LASTEXITCODE
        $unscannedData = $unscannedRaw | ConvertFrom-Json
        Assert-True (
            $unscannedRc -eq 1 -and
            $unscannedData.projects[0].state -ceq 'unchecked_hash_only' -and
            [int]$unscannedData.unscannedCount -eq 1 -and
            [int]$unscannedData.attentionCount -eq 1
        ) 'approved hash without executed scan remains unchecked and requires attention'

        # Modify quality.json -> config_drifted + baseline drift!
        [IO.File]::WriteAllText($cfgFile, '{"schema":1,"gate":"tampered"}' + "`n", $utf8)
        $ErrorActionPreference = 'Continue'
        $driftRaw = (& $watchScript -Root $watchRoot -DryRun -BaselineReportPath $baselineFile -Json) -join "`n"
        $driftRc = $LASTEXITCODE
        $ErrorActionPreference = $prevEap
        Assert-True ($driftRc -eq 1) 'drifted exits 1'
        $driftData = $driftRaw | ConvertFrom-Json
        Assert-True ($driftData.projects[0].state -ceq 'config_drifted') 'config_drifted state'
        Assert-True ($driftData.drift.hasDrift -and $driftData.drift.newlyDegraded.Count -eq 1) 'baseline drift detected'

        # Revoke with DryRun forbidden
        Assert-Throws { & $watchScript -Root $watchRoot -RevokeProjectPath $p1 -DryRun } 'WATCH_DRYRUN_WITH_REGISTRY_MUTATION_FORBIDDEN' 'dryrun revoke blocked'

        # Revoke works
        $revRaw = (& $watchScript -Root $watchRoot -RevokeProjectPath $p1 -Json) -join "`n"
        Assert-True ($LASTEXITCODE -eq 0 -and (($revRaw | ConvertFrom-Json).removed -eq 1)) 'revoke removed 1'
    }

    # 6. df.ps1 CLI dispatch smoke
    Case 'T-576: df.ps1 dispatches backup bundle, gate -SastCanaries, and gate -ReleaseCheck' {
        $pwshExe = (Get-Process -Id $PID).Path
        $cliDest = Join-Path $sandbox 'cli-bak'
        $bakJson = (& $pwshExe -NoLogo -NoProfile -NonInteractive -File $dfCli backup bundle -ProjectRoot $gitRepo -Destination $cliDest -TestRestore -TempRoot $sandbox -Json) -join "`n"
        Assert-True ($LASTEXITCODE -eq 0 -and ($bakJson | ConvertFrom-Json).testRestoreVerified) 'df backup bundle'

        $sastOut = (& $pwshExe -NoLogo -NoProfile -NonInteractive -File $dfCli gate -SastCanaries -ProjectRoot $repoRootFull -TempRoot $sandbox -OfflineOnly -Json) -join "`n"
        Assert-True ($LASTEXITCODE -eq 0 -and ($sastOut | ConvertFrom-Json).status -ceq 'pass') 'df gate -SastCanaries'

        $relOut = (& $pwshExe -NoLogo -NoProfile -NonInteractive -File $dfCli gate -ReleaseCheck -ProjectRoot $gitRepo -Version '2.0.0' -PreviousVersion '1.9.9' -Remote 'origin' -PolicyPath (Join-Path $gitRepo 'release-policy.json') -Json) -join "`n"
        Assert-True ($LASTEXITCODE -eq 0 -and ($relOut | ConvertFrom-Json).status -ceq 'pass') 'df gate -ReleaseCheck'

        $prevEap = $ErrorActionPreference
        $ErrorActionPreference = 'Continue'
        $null = & $pwshExe -NoLogo -NoProfile -NonInteractive -File $dfCli gate -ReleaseCheck -ProjectRoot $gitRepo -Json 2>&1
        $emptyRc = $LASTEXITCODE
        $ErrorActionPreference = $prevEap
        Assert-True ($emptyRc -ne 0) 'df gate -ReleaseCheck without args rejected'
    }

    Write-Output "T576-REGRESSIONS: $passed passed, 0 failed"
} finally {
    if (Test-Path -LiteralPath $sandbox -PathType Container) {
        $resolved = [IO.Path]::GetFullPath((Resolve-Path -LiteralPath $sandbox).ProviderPath).TrimEnd('\', '/')
        $prefix = [IO.Path]::GetFullPath($TempRoot).TrimEnd('\', '/') + [IO.Path]::DirectorySeparatorChar
        if ($resolved.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)) {
            $item = Get-Item -LiteralPath $resolved -Force
            if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -eq 0) {
                Remove-Item -LiteralPath $resolved -Recurse -Force -ErrorAction Stop
            }
        }
    }
}
