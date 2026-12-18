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
$verifier = Join-Path $repoRoot 'scripts/verify-architecture-budget.ps1'

# 1. Live repository passes architecture LOC budget ratchet
$liveRaw = @(& $verifier -RepoRoot $repoRoot -Json)
$liveObj = ($liveRaw -join "`n") | ConvertFrom-Json
Assert-That (
    $liveObj.status -ceq 'pass' -and
    [int]$liveObj.scannedFiles -ge 20 -and
    [int]$liveObj.ratchetCount -eq 16 -and
    [int]$liveObj.defaultMaxLines -eq 1500
) "Wave 5: architecture LOC budget passes on live repo ($($liveObj.scannedFiles) files, $($liveObj.ratchetCount) ratchets)"

# 1b. Wave 6 decomposition modules exist under 1500 LOC and monolith ratchets lowered strictly below Wave 5 ceilings
$dfHelpersPath = Join-Path $repoRoot 'scripts/lib/DfCliHelpers.psm1'
$appModalsPath = Join-Path $repoRoot 'control-center/src/ui/views/app-modals.mjs'
$budgetCfg = [IO.File]::ReadAllText((Join-Path $repoRoot 'config/architecture-budget.json'), $utf8) | ConvertFrom-Json
Assert-That (
    (Test-Path -LiteralPath $dfHelpersPath -PathType Leaf) -and
    (Test-Path -LiteralPath $appModalsPath -PathType Leaf) -and
    ([IO.File]::ReadAllLines($dfHelpersPath, $utf8).Length -lt 1500) -and
    ([IO.File]::ReadAllLines($appModalsPath, $utf8).Length -lt 1500) -and
    ([int]$budgetCfg.monolithRatchetMaxLines.'scripts/df.ps1' -lt 3740) -and
    ([int]$budgetCfg.monolithRatchetMaxLines.'control-center/src/ui/app.mjs' -lt 3290)
) 'Wave 6: DfCliHelpers.psm1 & app-modals.mjs extracted < 1500 LOC and monolith ratchets lowered'

# 1c. Wave 7 decomposition modules exist under 1500 LOC and OperatorDesk/ProjectHandover/app.mjs ratchets lowered
$deskCorePath = Join-Path $repoRoot 'scripts/lib/OperatorDeskCore.ps1'
$handDocsPath = Join-Path $repoRoot 'scripts/lib/HandoverDocuments.ps1'
$todoActPath = Join-Path $repoRoot 'control-center/src/ui/views/app-todo-actions.mjs'
Assert-That (
    (Test-Path -LiteralPath $deskCorePath -PathType Leaf) -and
    (Test-Path -LiteralPath $handDocsPath -PathType Leaf) -and
    (Test-Path -LiteralPath $todoActPath -PathType Leaf) -and
    ([IO.File]::ReadAllLines($deskCorePath, $utf8).Length -lt 1500) -and
    ([IO.File]::ReadAllLines($handDocsPath, $utf8).Length -lt 1500) -and
    ([IO.File]::ReadAllLines($todoActPath, $utf8).Length -lt 1500) -and
    ([int]$budgetCfg.monolithRatchetMaxLines.'scripts/lib/OperatorDesk.psm1' -lt 3560) -and
    ([int]$budgetCfg.monolithRatchetMaxLines.'scripts/lib/ProjectHandover.psm1' -lt 3180) -and
    ([int]$budgetCfg.monolithRatchetMaxLines.'control-center/src/ui/app.mjs' -lt 3075)
) 'Wave 7: OperatorDeskCore.ps1, HandoverDocuments.ps1 & app-todo-actions.mjs extracted < 1500 LOC and ratchets lowered'

# 2. New file over defaultMaxLines fails closed with ARCHITECTURE_BUDGET_EXCEEDED
$tmp = Join-Path ([IO.Path]::GetTempPath()) ('df-arch-chk-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
New-GitFixtureTempDirectory $tmp
try {
    [void][IO.Directory]::CreateDirectory((Join-Path $tmp 'config'))
    [void][IO.Directory]::CreateDirectory((Join-Path $tmp 'scripts'))
    Copy-Item -LiteralPath (Join-Path $repoRoot 'config/architecture-budget.json') -Destination (Join-Path $tmp 'config/architecture-budget.json')
    $bloatLines = @('# bloated script') + @(1..1505 | ForEach-Object { "# line $_" })
    [IO.File]::WriteAllText((Join-Path $tmp 'scripts/bloat.ps1'), (($bloatLines -join "`n") + "`n"), $utf8)

    $err = ''
    try { $null = & $verifier -RepoRoot $tmp } catch { $err = [string]$_.Exception.Message }
    Assert-That (
        $err.StartsWith('ARCHITECTURE_BUDGET_EXCEEDED:', [StringComparison]::Ordinal) -and
        $err.Contains('scripts/bloat.ps1')
    ) 'Wave 5: verify-architecture-budget fails closed when a new file exceeds 1500 LOC'
} finally {
    Remove-GitFixtureTempDirectory $tmp
}
