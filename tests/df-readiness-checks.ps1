#Requires -Version 7.6
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

. (Join-Path $PSScriptRoot 'git-fixture-temp.ps1')
$repoRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
function Assert-That([bool]$Condition, [string]$Name) {
    if (-not $Condition) { throw "FAIL: $Name" }
    Write-Host "PASS: $Name"
}

$utf8 = [Text.UTF8Encoding]::new($false, $true)
$readinessScript = Join-Path $repoRoot 'scripts/studio-readiness.ps1'

# 1. Live repository readiness scorecard passes (ready or attention) and leaks zero host paths
$liveOut = @(& $readinessScript -ProjectRoot $repoRoot -Json)
$liveJsonText = $liveOut -join "`n"
$liveObj = $liveJsonText | ConvertFrom-Json
Assert-That (
    $liveObj.schemaVersion -eq 1 -and
    ($liveObj.overallStatus -cin @('ready', 'attention')) -and
    $liveObj.pillars.runtime.status -ceq 'pass' -and
    $liveObj.pillars.knowledge.status -ceq 'pass' -and
    $liveObj.pillars.supplyChain.status -ceq 'pass' -and
    ($liveJsonText -notmatch '[A-Za-z]:\\')
) "Wave 4: studio-readiness.ps1 reports live scorecard (overall=$($liveObj.overallStatus)) without leaking host drive paths"

# 2. Corrupt ARBITER ledger inside isolated fixture blocks readiness fail-closed (exit 1)
$tmp = Join-Path ([IO.Path]::GetTempPath()) ('df-ready-chk-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
New-GitFixtureTempDirectory $tmp
try {
    foreach ($sub in @('config', 'scripts', 'orchestrator/src/ledger')) {
        [void][IO.Directory]::CreateDirectory((Join-Path $tmp $sub))
    }
    Copy-Item -LiteralPath (Join-Path $repoRoot 'config/runtime-support.json') -Destination (Join-Path $tmp 'config/runtime-support.json')
    Copy-Item -LiteralPath (Join-Path $repoRoot 'config/capability-map.json') -Destination (Join-Path $tmp 'config/capability-map.json')
    Copy-Item -LiteralPath (Join-Path $repoRoot 'scripts/studio-readiness.ps1') -Destination (Join-Path $tmp 'scripts/studio-readiness.ps1')
    Copy-Item -Path (Join-Path $repoRoot 'orchestrator/src/*') -Destination (Join-Path $tmp 'orchestrator/src') -Recurse -Force

    $nodeBin = (Get-Command node -CommandType Application | Select-Object -First 1).Source
    $dbPath = Join-Path $tmp '.work/arbiter/runtime.sqlite'
    $seedTamperJs = @"
import { ArbiterLedger } from './orchestrator/src/ledger/state-machine.mjs';
import { DatabaseSync } from 'node:sqlite';
const l = new ArbiterLedger(process.argv[1]);
l.enqueueTask({ taskId: 'T-RDY-1', projectId: 'p-rdy', title: 'Tamper check', baseSha: '0'.repeat(40) });
l.close();
const raw = new DatabaseSync(process.argv[1]);
raw.prepare("UPDATE events SET payload_json = '{\"bad\":1}' WHERE seq = 1").run();
raw.close();
"@
    Push-Location $tmp
    try {
        & $nodeBin --disable-warning=ExperimentalWarning -e $seedTamperJs $dbPath
        if ($LASTEXITCODE -ne 0) { throw 'Failed seeding tampered ARBITER fixture' }
    } finally {
        Pop-Location
    }

    $pwshExe = (Get-Process -Id $PID).Path
    $PSNativeCommandUseErrorActionPreference = $false
    $blkOut = @(& $pwshExe -NoLogo -NoProfile -NonInteractive -File (Join-Path $tmp 'scripts/studio-readiness.ps1') -ProjectRoot $tmp -Json 2>&1)
    $blkExit = $LASTEXITCODE
    $blkObj = ($blkOut -join "`n") | ConvertFrom-Json
    Assert-That (
        $blkExit -eq 1 -and
        $blkObj.overallStatus -ceq 'blocked' -and
        $blkObj.pillars.arbiter.status -ceq 'fail' -and
        $blkObj.pillars.arbiter.state -ceq 'corrupt'
    ) 'Wave 4: studio-readiness.ps1 fails closed (overall=blocked) when ARBITER hash-chain is corrupt'
} finally {
    Remove-GitFixtureTempDirectory $tmp
}
