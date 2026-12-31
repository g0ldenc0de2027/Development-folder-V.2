#Requires -Version 7.6
[CmdletBinding()]
param(
    [string]$RepoRoot = (Split-Path -Parent $PSScriptRoot)
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$script:passed = 0
$script:failed = 0

function Assert-T597 {
    param([bool]$Condition, [string]$Message)
    if ($Condition) {
        $script:passed++
        Write-Output "PASS: $Message"
    } else {
        $script:failed++
        Write-Output "FAIL: $Message"
    }
}

$utf8NoBom = [Text.UTF8Encoding]::new($false)
$shiftLeftScript = Join-Path $RepoRoot 'scripts/verify-staged-shift-left.mjs'
$dfScript = Join-Path $RepoRoot 'scripts/df.ps1'

# 1. Verify --test-timeout=60000 is configured across all 3 package.json and quality-gate.ps1
foreach ($pkgRel in @('control-center/package.json', 'desktop/package.json', 'orchestrator/package.json')) {
    $pkgObj = Get-Content -LiteralPath (Join-Path $RepoRoot $pkgRel) -Raw | ConvertFrom-Json
    Assert-T597 ([string]$pkgObj.scripts.test -match '--test-timeout=60000') "$pkgRel scripts.test enforces --test-timeout=60000"
}
$qgText = [IO.File]::ReadAllText((Join-Path $RepoRoot 'scripts/quality-gate.ps1'), $utf8NoBom)
$qgTimeoutMatches = [regex]::Matches($qgText, '--test-timeout=60000').Count
Assert-T597 ($qgTimeoutMatches -ge 2) "scripts/quality-gate.ps1 enforces --test-timeout=60000 for orchestrator and desktop ($qgTimeoutMatches occurrences)"

# 2. Verify verify-staged-shift-left.mjs catches all 6 defect classes in an isolated temp Git repo
$tempRoot = Join-Path ([IO.Path]::GetTempPath()) ("df-t597-" + [guid]::NewGuid().ToString('N').Substring(0, 8))
[void][IO.Directory]::CreateDirectory($tempRoot)
try {
    $gitExe = (Get-Command git -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
    $nodeExe = (Get-Command node -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
    $emptyCfg = Join-Path $tempRoot 'empty.gitconfig'
    [IO.File]::WriteAllText($emptyCfg, '', $utf8NoBom)

    function Invoke-TmpGit {
        param([string]$Dir, [string[]]$GitArgs)
        $psi = [Diagnostics.ProcessStartInfo]::new()
        $psi.FileName = $gitExe
        $psi.WorkingDirectory = $Dir
        $psi.UseShellExecute = $false
        $psi.RedirectStandardOutput = $true
        $psi.RedirectStandardError = $true
        foreach ($k in @($psi.Environment.Keys)) {
            if ($k -like 'GIT_*') { [void]$psi.Environment.Remove($k) }
        }
        $psi.Environment['GIT_CONFIG_NOSYSTEM'] = '1'
        $psi.Environment['GIT_CONFIG_GLOBAL'] = $emptyCfg
        foreach ($a in $GitArgs) { $psi.ArgumentList.Add($a) }
        $p = [Diagnostics.Process]::Start($psi)
        $out = $p.StandardOutput.ReadToEnd()
        $err = $p.StandardError.ReadToEnd()
        $p.WaitForExit()
        if ($p.ExitCode -ne 0) { throw "git $($GitArgs -join ' ') failed ($($p.ExitCode)): $err $out" }
        return $out
    }

    function Invoke-ShiftLeft {
        param([string]$Dir)
        $out = & $nodeExe $shiftLeftScript --repo-root $Dir --json 2>&1
        $rc = $LASTEXITCODE
        $obj = $null
        $parseErr = $null
        try {
            $obj = (($out -join "`n") | ConvertFrom-Json)
        } catch {
            $parseErr = $_.Exception.Message
        }
        return [pscustomobject]@{ ExitCode = $rc; Report = $obj; ParseError = $parseErr; Raw = ($out -join "`n") }
    }

    $repo = Join-Path $tempRoot 'repo'
    [void][IO.Directory]::CreateDirectory((Join-Path $repo 'control-center/src/ui'))
    [void][IO.Directory]::CreateDirectory((Join-Path $repo 'control-center/test'))
    [void][IO.Directory]::CreateDirectory((Join-Path $repo 'scripts'))
    $null = Invoke-TmpGit $repo @('init', '-b', 'main')
    $null = Invoke-TmpGit $repo @('config', 'user.name', 'Test User')
    $null = Invoke-TmpGit $repo @('config', 'user.email', 'test@example.invalid')
    $null = Invoke-TmpGit $repo @('config', 'core.autocrlf', 'false')

    [IO.File]::WriteAllText((Join-Path $repo 'control-center/package.json'), '{"name":"cc","scripts":{"test":"node --test test/clean.test.mjs"}}' + "`n", $utf8NoBom)
    $null = Invoke-TmpGit $repo @('add', 'control-center/package.json')
    $null = Invoke-TmpGit $repo @('commit', '-m', 'init')

    # 2a. Clean staged files pass
    [IO.File]::WriteAllText((Join-Path $repo 'control-center/test/clean.test.mjs'), "export const ok = true;`n", $utf8NoBom)
    [IO.File]::WriteAllText((Join-Path $repo 'scripts/ok.ps1'), "Write-Output 'ok'`n", $utf8NoBom)
    $null = Invoke-TmpGit $repo @('add', 'control-center/test/clean.test.mjs', 'scripts/ok.ps1')
    $rClean = Invoke-ShiftLeft $repo
    Assert-T597 ($rClean.ExitCode -eq 0 -and $rClean.Report.status -ceq 'pass') "verify-staged-shift-left passes on clean staged files"

    # 2b. JS syntax error
    [IO.File]::WriteAllText((Join-Path $repo 'scripts/bad.mjs'), "export function broken( { return 1;`n", $utf8NoBom)
    $null = Invoke-TmpGit $repo @('add', 'scripts/bad.mjs')
    $rJs = Invoke-ShiftLeft $repo
    Assert-T597 ($rJs.ExitCode -eq 1 -and (@($rJs.Report.findings | Where-Object { $_.check -ceq 'js_syntax' }).Count -ge 1)) "verify-staged-shift-left catches JS syntax error"
    $null = Invoke-TmpGit $repo @('reset', '--', 'scripts/bad.mjs')

    # 2c. PowerShell AST syntax error
    [IO.File]::WriteAllText((Join-Path $repo 'scripts/bad.ps1'), "function Broken { if (`$true) { 'unclosed'`n", $utf8NoBom)
    $null = Invoke-TmpGit $repo @('add', 'scripts/bad.ps1')
    $rPs = Invoke-ShiftLeft $repo
    Assert-T597 ($rPs.ExitCode -eq 1 -and (@($rPs.Report.findings | Where-Object { $_.check -ceq 'ps_ast' }).Count -ge 1)) "verify-staged-shift-left catches PowerShell AST syntax error"
    $null = Invoke-TmpGit $repo @('reset', '--', 'scripts/bad.ps1')

    # 2d. CRLF line endings
    [IO.File]::WriteAllText((Join-Path $repo 'scripts/crlf.mjs'), "export const a = 1;`r`nexport const b = 2;`r`n", $utf8NoBom)
    $null = Invoke-TmpGit $repo @('add', 'scripts/crlf.mjs')
    $rCrlf = Invoke-ShiftLeft $repo
    Assert-T597 ($rCrlf.ExitCode -eq 1 -and (@($rCrlf.Report.findings | Where-Object { $_.check -ceq 'eol_crlf' }).Count -ge 1)) "verify-staged-shift-left catches CRLF line endings"
    $null = Invoke-TmpGit $repo @('reset', '--', 'scripts/crlf.mjs')

    # 2e. Dynamic conflict marker (no raw conflict markers inside this test file)
    $markerOpen = ('<' * 7) + ' HEAD'
    [IO.File]::WriteAllText((Join-Path $repo 'scripts/conflict.md'), "line1`n$markerOpen`nline2`n", $utf8NoBom)
    $null = Invoke-TmpGit $repo @('add', 'scripts/conflict.md')
    $rConf = Invoke-ShiftLeft $repo
    Assert-T597 ($rConf.ExitCode -eq 1 -and (@($rConf.Report.findings | Where-Object { $_.check -ceq 'conflict_marker' }).Count -ge 1)) "verify-staged-shift-left catches conflict markers"
    $null = Invoke-TmpGit $repo @('reset', '--', 'scripts/conflict.md')

    # 2f. Inline style= in UI module
    [IO.File]::WriteAllText((Join-Path $repo 'control-center/src/ui/demo.mjs'), 'export const h = ''<div style="color:red">x</div>'';' + "`n", $utf8NoBom)
    $null = Invoke-TmpGit $repo @('add', 'control-center/src/ui/demo.mjs')
    $rUi = Invoke-ShiftLeft $repo
    Assert-T597 ($rUi.ExitCode -eq 1 -and (@($rUi.Report.findings | Where-Object { $_.check -ceq 'ui_inline_style' }).Count -ge 1)) "verify-staged-shift-left catches inline style= in UI"
    $null = Invoke-TmpGit $repo @('reset', '--', 'control-center/src/ui/demo.mjs')

    # 2g. Unlisted control-center test
    [IO.File]::WriteAllText((Join-Path $repo 'control-center/test/orphan.test.mjs'), "export const x = 1;`n", $utf8NoBom)
    $null = Invoke-TmpGit $repo @('add', 'control-center/test/orphan.test.mjs')
    $rUnlist = Invoke-ShiftLeft $repo
    Assert-T597 ($rUnlist.ExitCode -eq 1 -and (@($rUnlist.Report.findings | Where-Object { $_.check -ceq 'unlisted_cc_test' }).Count -ge 1)) "verify-staged-shift-left catches unlisted control-center test"
    $null = Invoke-TmpGit $repo @('reset', '--', 'control-center/test/orphan.test.mjs')

    # 2h. Renamed file (R) and arbitrary on*= handler (onmouseover) are caught
    [IO.File]::WriteAllText((Join-Path $repo 'control-center/src/ui/hover.mjs'), 'export const h = ''<div onmouseover="x()">x</div>'';' + "`n", $utf8NoBom)
    $null = Invoke-TmpGit $repo @('add', 'control-center/src/ui/hover.mjs')
    $null = Invoke-TmpGit $repo @('commit', '-m', 'seed-hover')
    $null = Invoke-TmpGit $repo @('mv', 'control-center/src/ui/hover.mjs', 'control-center/src/ui/hover-renamed.mjs')
    $rRename = Invoke-ShiftLeft $repo
    Assert-T597 ($rRename.ExitCode -eq 1 -and (@($rRename.Report.findings | Where-Object { $_.check -ceq 'ui_inline_handler' -and $_.file -ceq 'control-center/src/ui/hover-renamed.mjs' }).Count -ge 1)) "verify-staged-shift-left catches renamed UI file with onmouseover handler"
    $null = Invoke-TmpGit $repo @('reset', '--hard', 'HEAD~1')

    # 3. Verify df doctor pluginSync & autoCalibrate checks (standard + -Release + Write-DoctorReport [WARN])
    $prevPluginDir = $env:DF_DOCTOR_PLUGIN_DIR
    $prevAcDir = $env:DF_DOCTOR_AC_DIR
    try {
        $missingPlugin = Join-Path $tempRoot 'no-plugin'
        $missingAc = Join-Path $tempRoot 'no-ac'
        $env:DF_DOCTOR_PLUGIN_DIR = $missingPlugin
        $env:DF_DOCTOR_AC_DIR = $missingAc
        $docMissingRaw = & pwsh -NoLogo -NoProfile -File $dfScript doctor -ProjectRoot $RepoRoot -Json 2>$null
        $docMissing = ($docMissingRaw -join "`n") | ConvertFrom-Json
        Assert-T597 ($docMissing.checks.pluginSync.status -ceq 'not_installed' -and $docMissing.checks.pluginSync.pass -eq $true) "df doctor reports pluginSync not_installed when plugin missing"
        Assert-T597 ($docMissing.checks.autoCalibrate.status -ceq 'not_installed' -and $docMissing.checks.autoCalibrate.pass -eq $true) "df doctor reports autoCalibrate not_installed when dir missing"

        $syncedPlugin = Join-Path $tempRoot 'synced-plugin'
        [void][IO.Directory]::CreateDirectory($syncedPlugin)
        $headSha = (Invoke-TmpGit $RepoRoot @('rev-parse', 'HEAD')).Trim()
        [IO.File]::WriteAllText((Join-Path $syncedPlugin 'install-manifest.json'), (@{ sourceCommit = $headSha; sourceState = 'clean' } | ConvertTo-Json), $utf8NoBom)
        $env:DF_DOCTOR_PLUGIN_DIR = $syncedPlugin
        $docSyncRaw = & pwsh -NoLogo -NoProfile -File $dfScript doctor -ProjectRoot $RepoRoot -Json 2>$null
        $docSync = ($docSyncRaw -join "`n") | ConvertFrom-Json
        Assert-T597 ($docSync.checks.pluginSync.status -ceq 'synced' -and $docSync.checks.pluginSync.pass -eq $true -and $docSync.checks.pluginSync.driftCommits -eq 0) "df doctor reports pluginSync synced at HEAD"

        $driftedPlugin = Join-Path $tempRoot 'drifted-plugin'
        [void][IO.Directory]::CreateDirectory($driftedPlugin)
        $pendingAc = Join-Path $tempRoot 'pending-ac'
        [void][IO.Directory]::CreateDirectory($pendingAc)
        [IO.File]::WriteAllText((Join-Path $driftedPlugin 'install-manifest.json'), (@{ sourceCommit = $headSha; sourceState = 'modified' } | ConvertTo-Json), $utf8NoBom)
        [IO.File]::WriteAllText((Join-Path $pendingAc 'pending.jsonl'), '{"reason":"a"}' + "`n" + '{"reason":"b"}' + "`n", $utf8NoBom)
        $env:DF_DOCTOR_PLUGIN_DIR = $driftedPlugin
        $env:DF_DOCTOR_AC_DIR = $pendingAc
        $docDriftRaw = & pwsh -NoLogo -NoProfile -File $dfScript doctor -ProjectRoot $RepoRoot -Json 2>$null
        $docDrift = ($docDriftRaw -join "`n") | ConvertFrom-Json
        Assert-T597 ($docDrift.checks.pluginSync.status -ceq 'drifted' -and $docDrift.checks.pluginSync.pass -eq $true) "df doctor warns (pass=true) on drifted plugin in standard mode"
        Assert-T597 ($docDrift.checks.autoCalibrate.status -ceq 'pending' -and $docDrift.checks.autoCalibrate.pendingCount -eq 2 -and $docDrift.checks.autoCalibrate.pass -eq $true) "df doctor warns (pass=true) on autoCalibrate pending with exact count=2 in standard mode"

        $docDriftHuman = (& pwsh -NoLogo -NoProfile -File $dfScript doctor -ProjectRoot $RepoRoot 2>$null) -join "`n"
        Assert-T597 ($docDriftHuman -match '\[WARN\] pluginSync' -and $docDriftHuman -match '\[WARN\] autoCalibrate') "df doctor human output prints [WARN] for drifted pluginSync and pending autoCalibrate"

        $docRelRaw = & pwsh -NoLogo -NoProfile -File $dfScript doctor -ProjectRoot $RepoRoot -Release -Json 2>$null
        $docRel = ($docRelRaw -join "`n") | ConvertFrom-Json
        Assert-T597 ($docRel.checks.pluginSync.status -ceq 'drifted' -and $docRel.checks.pluginSync.pass -eq $false) "df doctor -Release fails on drifted pluginSync"
        Assert-T597 ($docRel.checks.autoCalibrate.status -ceq 'pending' -and $docRel.checks.autoCalibrate.pass -eq $false) "df doctor -Release fails on pending autoCalibrate"
    } finally {
        $env:DF_DOCTOR_PLUGIN_DIR = $prevPluginDir
        $env:DF_DOCTOR_AC_DIR = $prevAcDir
    }
} finally {
    if (Test-Path -LiteralPath $tempRoot) {
        Remove-Item -LiteralPath $tempRoot -Recurse -Force -ErrorAction SilentlyContinue
    }
}

$verdict = if ($script:failed -eq 0) { 'PASS' } else { 'FAIL' }
Write-Output "T597-REGRESSIONS=$verdict ($script:passed passed, $script:failed failed)"
if ($script:failed -gt 0) { exit 1 }
