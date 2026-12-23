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

# Only stdout carries the JSON contract. Keep native diagnostics on stderr.
# 1. Live repository readiness scorecard passes (ready or attention) and leaks zero host paths
$hasUiBundle = [IO.File]::Exists((Join-Path $repoRoot 'control-center/dist/app.html'))
$liveOut = @(& $readinessScript -ProjectRoot $repoRoot -Json)
$liveJsonText = $liveOut -join "`n"
$liveObj = $liveJsonText | ConvertFrom-Json
if ($hasUiBundle) {
    Assert-That (
        $liveObj.schemaVersion -eq 1 -and
        $liveObj.profile -ceq 'full-with-ui' -and
        ($liveObj.overallStatus -cin @('ready', 'attention')) -and
        $liveObj.pillars.runtime.status -ceq 'pass' -and
        $liveObj.pillars.knowledge.status -ceq 'pass' -and
        $liveObj.pillars.supplyChain.status -ceq 'pass' -and
        $liveObj.pillars.packaging.transportCheck -ceq 'pass' -and
        ($liveJsonText -notmatch '[A-Za-z]:\\')
    ) "Wave 4 / D03: studio-readiness.ps1 reports live scorecard (overall=$($liveObj.overallStatus)) with Desktop transport smoke pass and zero drive paths"
} else {
    Assert-That (
        $liveObj.schemaVersion -eq 1 -and
        $liveObj.profile -ceq 'shell-only' -and
        $liveObj.overallStatus -ceq 'attention' -and
        $liveObj.pillars.runtime.status -ceq 'pass' -and
        $liveObj.pillars.knowledge.status -ceq 'pass' -and
        $liveObj.pillars.supplyChain.status -ceq 'pass' -and
        ($liveJsonText -notmatch '[A-Za-z]:\\')
    ) "Wave 4 / D03: studio-readiness.ps1 reports shell-only attention when UI bundle is not built and zero drive paths"
    $PSNativeCommandUseErrorActionPreference = $false
    $reqFullOut = @(& (Get-Process -Id $PID).Path -NoLogo -NoProfile -NonInteractive -File $readinessScript -ProjectRoot $repoRoot -Profile full-with-ui -Json)
    $reqFullExit = $LASTEXITCODE
    $reqFullObj = ($reqFullOut -join "`n") | ConvertFrom-Json
    Assert-That ($reqFullExit -eq 1 -and $reqFullObj.overallStatus -ceq 'blocked' -and $reqFullObj.pillars.packaging.status -ceq 'fail') 'D03: explicit -Profile full-with-ui blocks when UI bundle is missing'
}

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
const l = new ArbiterLedger(process.argv[2]);
l.enqueueTask({ taskId: 'T-RDY-1', projectId: 'p-rdy', title: 'Tamper check', baseSha: '0'.repeat(40) });
l.close();
const raw = new DatabaseSync(process.argv[2]);
raw.prepare("UPDATE events SET payload_json = '{\"bad\":1}' WHERE seq = 1").run();
raw.close();
"@
    $seedPath = Join-Path $tmp 'seed-corrupt-ledger.mjs'
    [IO.File]::WriteAllText($seedPath, $seedTamperJs, $utf8)
    & $nodeBin --disable-warning=ExperimentalWarning $seedPath $dbPath
    if ($LASTEXITCODE -ne 0) { throw "Failed seeding ARBITER fixture (exit=$LASTEXITCODE)" }

    $doctorOut = & $nodeBin --disable-warning=ExperimentalWarning (Join-Path $tmp 'orchestrator/src/cli.mjs') doctor --project-root $tmp --json
    $doctorExit = $LASTEXITCODE
    $doctorState = (($doctorOut -join "`n") | ConvertFrom-Json).status
    Assert-That ($doctorExit -eq 2 -and $doctorState -ceq 'corrupt') "T-460: fixture doctor exit=$doctorExit state=$doctorState"

    $pwshExe = (Get-Process -Id $PID).Path
    $PSNativeCommandUseErrorActionPreference = $false
    $blkOut = @(& $pwshExe -NoLogo -NoProfile -NonInteractive -File (Join-Path $tmp 'scripts/studio-readiness.ps1') -ProjectRoot $tmp -Json)
    $blkExit = $LASTEXITCODE
    $blkObj = ($blkOut -join "`n") | ConvertFrom-Json
    Assert-That (
        $blkExit -eq 1 -and
        $blkObj.overallStatus -ceq 'blocked' -and
        $blkObj.pillars.arbiter.status -ceq 'fail' -and
        $blkObj.pillars.arbiter.state -ceq 'corrupt'
    ) "Wave 4: corrupt ledger blocks readiness (exit=$blkExit overall=$($blkObj.overallStatus) arbiter=$($blkObj.pillars.arbiter.status) state=$($blkObj.pillars.arbiter.state))"

    # 3. Audit A3 Wave D (T-454) D03: empty dir with 0-byte app.html is BLOCKED, corrupt app.html is BLOCKED, explicit -Profile minimal passes
    $emptyRoot = Join-Path $tmp 'empty-shell'
    [void][IO.Directory]::CreateDirectory((Join-Path $emptyRoot 'control-center/dist'))
    [IO.File]::WriteAllBytes((Join-Path $emptyRoot 'control-center/dist/app.html'), [byte[]]@())
    $PSNativeCommandUseErrorActionPreference = $false
    $empOut = @(& $pwshExe -NoLogo -NoProfile -NonInteractive -File $readinessScript -ProjectRoot $emptyRoot -Json)
    $empExit = $LASTEXITCODE
    $empObj = ($empOut -join "`n") | ConvertFrom-Json
    Assert-That (
        $empExit -eq 1 -and
        $empObj.overallStatus -ceq 'blocked' -and
        $empObj.profile -ceq 'full-with-ui' -and
        $empObj.pillars.packaging.status -ceq 'fail' -and
        $empObj.pillars.packaging.uiReason -ceq 'empty_or_truncated' -and
        $empObj.pillars.supplyChain.status -ceq 'fail'
    ) 'D03: empty dir with 0-byte app.html is blocked fail-closed'

    [IO.File]::WriteAllText((Join-Path $emptyRoot 'control-center/dist/app.html'), ('x' * 2048))
    $badOut = @(& $pwshExe -NoLogo -NoProfile -NonInteractive -File $readinessScript -ProjectRoot $emptyRoot -Json)
    $badExit = $LASTEXITCODE
    $badObj = ($badOut -join "`n") | ConvertFrom-Json
    Assert-That (
        $badExit -eq 1 -and
        $badObj.overallStatus -ceq 'blocked' -and
        $badObj.pillars.packaging.uiReason -ceq 'invalid_bundle_markup'
    ) 'D03: corrupt app.html markup is blocked fail-closed'

    $minOut = @(& $pwshExe -NoLogo -NoProfile -NonInteractive -File $readinessScript -ProjectRoot $emptyRoot -Profile minimal -Json)
    $minExit = $LASTEXITCODE
    $minText = $minOut -join "`n"
    $minObj = $minText | ConvertFrom-Json
    Assert-That (
        $minExit -eq 0 -and
        $minObj.overallStatus -ceq 'ready' -and
        $minObj.profile -ceq 'minimal' -and
        ($minText -match '"requiredPillars"\s*:\s*\[') -and
        @($minObj.requiredPillars).Count -eq 1 -and
        @($minObj.requiredPillars)[0] -ceq 'runtime'
    ) 'D03: explicit -Profile minimal evaluates only runtime pillar and passes'
} finally {
    Remove-GitFixtureTempDirectory $tmp
}
