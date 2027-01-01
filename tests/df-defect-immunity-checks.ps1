#Requires -Version 7.6
[CmdletBinding()]
param()
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$repoRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$script = Join-Path $repoRoot 'scripts/df-defect-immunity.mjs'
$nodeExe = (Get-Command node -CommandType Application | Select-Object -First 1).Source

if (-not (Test-Path -LiteralPath $script -PathType Leaf)) {
    throw "IMMUNITY_SCRIPT_MISSING: $script"
}

$selfOut = (& $nodeExe $script --self-test 2>&1) -join "`n"
if ($LASTEXITCODE -ne 0 -or $selfOut -notmatch 'DEFECT-IMMUNITY-SELFTEST=PASS') {
    throw "IMMUNITY_SELFTEST_FAILED (rc=$LASTEXITCODE): $selfOut"
}

$repoOut = (& $nodeExe $script --repo-root $repoRoot --mode block --active-task T-603 2>&1) -join "`n"
if ($LASTEXITCODE -ne 0 -or $repoOut -notmatch 'DEFECT-IMMUNITY=PASS') {
    throw "IMMUNITY_REPO_SCAN_FAILED (rc=$LASTEXITCODE): $repoOut"
}

$jsonOut = (& $nodeExe $script --repo-root $repoRoot --mode report --active-task T-603 --json) -join "`n"
if ($LASTEXITCODE -ne 0) {
    throw "IMMUNITY_JSON_FAILED (rc=$LASTEXITCODE)"
}
$parsed = $jsonOut | ConvertFrom-Json
if ($parsed.status -cne 'pass' -or [int]$parsed.rulesChecked -ne 13) {
    throw "IMMUNITY_JSON_CONTRACT_INVALID: status=$($parsed.status) rules=$($parsed.rulesChecked)"
}

Write-Output "PASS: df-defect-immunity checks verified (rules=13; findings=0; waivedDebt=$($parsed.waivedDebtCount))"
