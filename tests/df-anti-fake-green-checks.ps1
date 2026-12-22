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
} finally {
    Remove-GitFixtureTempDirectory $tmp
}
