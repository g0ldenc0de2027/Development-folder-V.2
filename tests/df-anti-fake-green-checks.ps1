#Requires -Version 7.6
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

. (Join-Path $PSScriptRoot 'git-fixture-temp.ps1')
$repoRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$verifier = Join-Path $repoRoot 'scripts/verify-anti-fake-green.ps1'
$utf8 = [Text.UTF8Encoding]::new($false, $true)

function Assert-That([bool]$Condition, [string]$Name) {
    if (-not $Condition) { throw "FAIL: $Name" }
    Write-Host "PASS: $Name"
}

# 1. Verifier self-test (G-04 AST + G-05 hygiene + allowlist)
$selfOut = (& $verifier -SelfTest) -join "`n"
Assert-That ($selfOut.Contains('ANTI-FAKE-GREEN-SELFTEST=PASS')) 'verify-anti-fake-green -SelfTest passes'

# 2. Clean L1a kernel file passes Block mode cleanly
$cleanRes = ((& $verifier -RepoRoot $repoRoot -TargetPaths @('control-center/src/core/kernel-primitives.mjs') -Mode Block -Json) -join "`n") | ConvertFrom-Json
Assert-That ($cleanRes.status -ceq 'pass' -and [int]$cleanRes.findingCount -eq 0) 'kernel-primitives.mjs passes G-05 Block mode'

# 3. Synthetic violation fails in Block mode and passes with findings in Shadow mode
$tmp = Join-Path ([IO.Path]::GetTempPath()) ('df-afg-chk-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
New-GitFixtureTempDirectory $tmp
try {
    [void][IO.Directory]::CreateDirectory((Join-Path $tmp 'src'))
    [IO.File]::WriteAllText((Join-Path $tmp 'src/bad.mjs'), "const x = 1; // eslint-disable-next-line`n", $utf8)
    $shadowRes = ((& $verifier -RepoRoot $tmp -TargetPaths @('src/bad.mjs') -Mode Shadow -Json) -join "`n") | ConvertFrom-Json
    Assert-That ($shadowRes.status -ceq 'pass' -and [int]$shadowRes.findingCount -eq 1) 'Shadow mode reports finding without blocking'

    $null = & $verifier -RepoRoot $tmp -TargetPaths @('src/bad.mjs') -Mode Block -Json
    $blockRc = $LASTEXITCODE
    Assert-That ($blockRc -ne 0) 'Block mode fails closed on G-05 violation'

    $null = & $verifier -RepoRoot $tmp -TargetPaths @('src/does-not-exist.mjs') -Mode Block -Json
    $missingRc = $LASTEXITCODE
    Assert-That ($missingRc -ne 0) 'Block mode fails closed on missing target file'

    # 4. Empty target set fails closed in BOTH Shadow and Block modes (no fake green scanned=0)
    $emptyShadow = ((& $verifier -RepoRoot $tmp -Mode Shadow -Json) -join "`n") | ConvertFrom-Json
    $emptyShadowRc = $LASTEXITCODE
    Assert-That ($emptyShadowRc -ne 0 -and $emptyShadow.status -ceq 'fail' -and ($emptyShadow.findings.ruleId -contains 'G05-NO-TARGETS')) 'Shadow mode fails closed on empty target set'

    $emptyBlock = ((& $verifier -RepoRoot $tmp -Mode Block -Json) -join "`n") | ConvertFrom-Json
    $emptyBlockRc = $LASTEXITCODE
    Assert-That ($emptyBlockRc -ne 0 -and $emptyBlock.status -ceq 'fail' -and ($emptyBlock.findings.ruleId -contains 'G05-NO-TARGETS')) 'Block mode fails closed on empty target set'

    # 5. -TargetListFile supports comments and detects violations
    $listPath = Join-Path $tmp 'targets.txt'
    [IO.File]::WriteAllText($listPath, "# comment line`n`nsrc/bad.mjs`nsrc/bad.mjs`n", $utf8)
    $listRes = ((& $verifier -RepoRoot $tmp -TargetListFile $listPath -Mode Block -Json) -join "`n") | ConvertFrom-Json
    $listRc = $LASTEXITCODE
    Assert-That ($listRc -ne 0 -and [int]$listRes.scannedFiles -eq 1 -and [int]$listRes.findingCount -eq 1) '-TargetListFile ignores comments, deduplicates, and fails closed on violation'

    # 6. Missing -TargetListFile fails closed even in Shadow mode
    $missingListRes = ((& $verifier -RepoRoot $tmp -TargetListFile (Join-Path $tmp 'missing-targets.txt') -Mode Shadow -Json) -join "`n") | ConvertFrom-Json
    $missingListRc = $LASTEXITCODE
    Assert-That ($missingListRc -ne 0 -and $missingListRes.status -ceq 'fail' -and ($missingListRes.findings.ruleId -contains 'G05-MISSING-TARGET-LIST')) 'Shadow mode fails closed on missing -TargetListFile'

    # 6b. Missing target file fails closed even in Shadow mode (B3)
    $missingTargetShadow = ((& $verifier -RepoRoot $tmp -TargetPaths @('src/does-not-exist.mjs') -Mode Shadow -Json) -join "`n") | ConvertFrom-Json
    $missingTargetShadowRc = $LASTEXITCODE
    Assert-That ($missingTargetShadowRc -ne 0 -and $missingTargetShadow.status -ceq 'fail' -and ($missingTargetShadow.findings.ruleId -contains 'G05-MISSING-TARGET')) 'Shadow mode fails closed on missing target file'

    # 7. -ScanRepoDefaults on empty repo fails closed
    $noWfRes = ((& $verifier -RepoRoot $tmp -ScanRepoDefaults -Mode Block -Json) -join "`n") | ConvertFrom-Json
    $noWfRc = $LASTEXITCODE
    Assert-That ($noWfRc -ne 0 -and $noWfRes.status -ceq 'fail' -and ($noWfRes.findings.ruleId -contains 'G05-NO-REPO-WORKFLOWS')) '-ScanRepoDefaults fails closed when no workflows exist'

    # 7b. Indirect -EncodedCommand (Start-Process powershell / & $ps) is caught by G04-NO-ENCODED-CMD
    [void][IO.Directory]::CreateDirectory((Join-Path $tmp 'scripts'))
    [IO.File]::WriteAllText((Join-Path $tmp 'scripts/enc1.ps1'), "Start-Process powershell -EncodedCommand 'QQ=='`n", $utf8)
    [IO.File]::WriteAllText((Join-Path $tmp 'scripts/enc2.ps1'), "`$ps = 'pwsh'; & `$ps -EncodedCommand 'QQ=='`n", $utf8)
    $encRes = ((& $verifier -RepoRoot $tmp -TargetPaths @('scripts/enc1.ps1', 'scripts/enc2.ps1') -Mode Block -Json) -join "`n") | ConvertFrom-Json
    $encRc = $LASTEXITCODE
    Assert-That ($encRc -ne 0 -and @($encRes.findings | Where-Object { $_.ruleId -eq 'G04-NO-ENCODED-CMD' }).Count -ge 2) 'Indirect -EncodedCommand forms fail Block mode'

    # 7c. Unlisted [bool] param fails Block mode (baseline ratchet)
    [IO.File]::WriteAllText((Join-Path $tmp 'scripts/bool_new.ps1'), "param([bool]`$Flag)`nWrite-Output `$Flag`n", $utf8)
    $boolRes = ((& $verifier -RepoRoot $tmp -TargetPaths @('scripts/bool_new.ps1') -Mode Block -Json) -join "`n") | ConvertFrom-Json
    $boolRc = $LASTEXITCODE
    Assert-That ($boolRc -ne 0 -and ($boolRes.findings.ruleId -contains 'G04-NO-BOOL-PARAM')) 'Unlisted [bool] parameter fails Block mode'
} finally {
    Remove-GitFixtureTempDirectory $tmp
}

# 8. Real repository workflows and source trees pass -ScanRepoDefaults in Block mode (>150 files) with ZERO silent skipped rules
$repoWfRes = ((& $verifier -RepoRoot $repoRoot -ScanRepoDefaults -Mode Block -Json) -join "`n") | ConvertFrom-Json
$repoWfRc = $LASTEXITCODE
$coveredWf = @($repoWfRes.targets)
Assert-That (
    $repoWfRc -eq 0 -and
    $repoWfRes.status -ceq 'pass' -and
    [int]$repoWfRes.scannedFiles -gt 150 -and
    ($coveredWf -contains '.github/workflows/quality-gate.yml') -and
    ($coveredWf -contains '.github/workflows/github-rules-drift.yml') -and
    ($coveredWf -contains 'control-center/src/core/df-runner.mjs') -and
    (@($repoWfRes.rulesEvaluated) -contains 'G04-NO-BOOL-PARAM') -and
    (@($repoWfRes.skippedRules).Count -eq 0)
) 'Real repo workflows + source trees pass -ScanRepoDefaults Block mode (>150 files, zero skipped rules)'
