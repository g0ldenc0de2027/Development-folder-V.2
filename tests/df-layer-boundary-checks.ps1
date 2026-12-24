#Requires -Version 7.6
param(
    [switch]$SkipLiveDuplicates
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$repoRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$verifier = Join-Path $repoRoot 'scripts/verify-layer-boundaries.mjs'
$wfPath = Join-Path $repoRoot '.github/workflows/quality-gate.yml'
$utf8 = [Text.UTF8Encoding]::new($false, $true)

function Assert-That([bool]$Condition, [string]$Name) {
    if (-not $Condition) { throw "FAIL: $Name" }
    Write-Host "PASS: $Name"
}

# 1. G-01 static boundary self-test (all bypass channels + import type allow)
$selfOut = (& node $verifier --self-test 2>&1) -join "`n"
Assert-That ($LASTEXITCODE -eq 0 -and $selfOut.Contains('LAYER-BOUNDARY-SELFTEST=PASS')) "G-01 self-test passed: $selfOut"

# 2. Node Permission Model runtime canary (blocks fs.write via getBuiltinModule)
$canaryOut = (& node $verifier --canary-permission 2>&1) -join "`n"
Assert-That ($LASTEXITCODE -eq 0 -and $canaryOut.Contains('PERMISSION-CANARY=PASS')) "Node --permission canary passed: $canaryOut"

if (-not $SkipLiveDuplicates) {
    # 3. Live pure modules in repo pass closed-world G-01 (derived IO modules + completeness)
    $liveOut = (& node $verifier --repo-root $repoRoot 2>&1) -join "`n"
    Assert-That ($LASTEXITCODE -eq 0 -and $liveOut -match 'LAYER-BOUNDARY=PASS scanned=\d+ ioModules=\d+ findings=0') "Live pure modules pass closed-world G-01: $liveOut"

    # 3b. Production guard reachability & RED attack corpus
    $grOut = (& node (Join-Path $repoRoot 'scripts/verify-guard-reachability.mjs') --repo-root $repoRoot 2>&1) -join "`n"
    Assert-That ($LASTEXITCODE -eq 0 -and $grOut.Contains('GUARD-REACHABILITY=PASS')) "Production guard reachability passed: $grOut"
    $atkOut = (& node (Join-Path $repoRoot 'tests/gate-attacks/run-gate-attacks.mjs') 2>&1) -join "`n"
    Assert-That ($LASTEXITCODE -eq 0 -and $atkOut.Contains('GATE-ATTACK-CORPUS=PASS')) "Gate attack corpus passed: $atkOut"
} else {
    Write-Host 'SKIP: live duplicate G-01/reachability/attack-corpus runs (already executed by quality-gate.ps1)'
}

# 4. quality-gate.yml has merge_group trigger, contents: read, and no pull_request_target
$wf = [IO.File]::ReadAllText($wfPath, $utf8)
Assert-That (
    $wf -match '(?m)^\s*merge_group:\s*$' -and
    $wf -match '(?m)^permissions:\s*\r?\n\s*contents:\s*read' -and
    -not ($wf -match '\bpull_request_target\b')
) 'quality-gate.yml enables merge_group, keeps contents: read, and forbids pull_request_target'
