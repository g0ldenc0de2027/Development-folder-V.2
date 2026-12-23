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
    [int]$liveObj.ratchetCount -eq 1 -and
    [int]$liveObj.defaultMaxLines -eq 1500
) "Wave 5: architecture LOC budget passes on live repo ($($liveObj.scannedFiles) files, $($liveObj.ratchetCount) ratchets)"

# 1b. Wave 6 decomposition modules exist under 1500 LOC and monolith ratchets lowered strictly below Wave 5 ceilings
$dfHelpersPath = Join-Path $repoRoot 'scripts/lib/DfCliHelpers.psm1'
$appModalsPath = Join-Path $repoRoot 'control-center/src/ui/views/app-modals.mjs'
$budgetCfg = [IO.File]::ReadAllText((Join-Path $repoRoot 'config/architecture-budget.json'), $utf8) | ConvertFrom-Json
$scanRoots = @($budgetCfg.scanRoots | ForEach-Object { [string]$_ })
Assert-That (
    ($scanRoots -ccontains 'desktop/src') -and
    ($scanRoots -ccontains 'control-center/design-system')
) 'ARCH-P2-1: config/architecture-budget.json scanRoots includes desktop/src and control-center/design-system'
function Test-MonolithBelow([string]$RelPath, [int]$MaxExclusive) {
    $prop = $budgetCfg.monolithRatchetMaxLines.PSObject.Properties[$RelPath]
    if ($null -ne $prop) { return [int]$prop.Value -lt $MaxExclusive }
    $full = Join-Path $repoRoot $RelPath
    return (Test-Path -LiteralPath $full -PathType Leaf) -and ([IO.File]::ReadAllLines($full, $utf8).Length -lt [Math]::Min(1500, $MaxExclusive))
}
Assert-That (
    (Test-Path -LiteralPath $dfHelpersPath -PathType Leaf) -and
    (Test-Path -LiteralPath $appModalsPath -PathType Leaf) -and
    ([IO.File]::ReadAllLines($dfHelpersPath, $utf8).Length -lt 1500) -and
    ([IO.File]::ReadAllLines($appModalsPath, $utf8).Length -lt 1500) -and
    (Test-MonolithBelow 'scripts/df.ps1' 3740) -and
    (Test-MonolithBelow 'control-center/src/ui/app.mjs' 3290)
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
    (Test-MonolithBelow 'scripts/lib/OperatorDesk.psm1' 3560) -and
    (Test-MonolithBelow 'scripts/lib/ProjectHandover.psm1' 3180) -and
    (Test-MonolithBelow 'control-center/src/ui/app.mjs' 3075)
) 'Wave 7: OperatorDeskCore.ps1, HandoverDocuments.ps1 & app-todo-actions.mjs extracted < 1500 LOC and ratchets lowered'

# 1d. Wave 8 decomposition modules exist under 1500 LOC and df/KbIndex/telemetry-collector/state-machine ratchets lowered
$dfDeskOrchPath = Join-Path $repoRoot 'scripts/lib/DfCliDeskOrch.ps1'
$kbInboxPath = Join-Path $repoRoot 'scripts/lib/KbIndexInbox.ps1'
$telExtraPath = Join-Path $repoRoot 'control-center/src/core/telemetry-providers-extra.mjs'
$smHelpersPath = Join-Path $repoRoot 'orchestrator/src/ledger/state-machine-helpers.mjs'
Assert-That (
    (Test-Path -LiteralPath $dfDeskOrchPath -PathType Leaf) -and
    (Test-Path -LiteralPath $kbInboxPath -PathType Leaf) -and
    (Test-Path -LiteralPath $telExtraPath -PathType Leaf) -and
    (Test-Path -LiteralPath $smHelpersPath -PathType Leaf) -and
    ([IO.File]::ReadAllLines($dfDeskOrchPath, $utf8).Length -lt 1500) -and
    ([IO.File]::ReadAllLines($kbInboxPath, $utf8).Length -lt 1500) -and
    ([IO.File]::ReadAllLines($telExtraPath, $utf8).Length -lt 1500) -and
    ([IO.File]::ReadAllLines($smHelpersPath, $utf8).Length -lt 1500) -and
    (Test-MonolithBelow 'scripts/df.ps1' 3190) -and
    (Test-MonolithBelow 'scripts/lib/KbIndex.psm1' 2990) -and
    (Test-MonolithBelow 'control-center/src/core/telemetry-collector.mjs' 2520) -and
    (Test-MonolithBelow 'orchestrator/src/ledger/state-machine.mjs' 2460)
) 'Wave 8: DfCliDeskOrch.ps1, KbIndexInbox.ps1, telemetry-providers-extra.mjs & state-machine-helpers.mjs extracted < 1500 LOC and ratchets lowered'

# 1e. Wave 9 decomposition modules exist under 1500 LOC and TemplateFeedback/SpecEngine/OperatorDesk/ProjectHandover ratchets lowered
$tplUpgPath = Join-Path $repoRoot 'scripts/lib/TemplateUpgrade.ps1'
$specScafPath = Join-Path $repoRoot 'scripts/lib/SpecScaffold.ps1'
$deskLifePath = Join-Path $repoRoot 'scripts/lib/OperatorDeskLifecycle.ps1'
$handGuardsPath = Join-Path $repoRoot 'scripts/lib/HandoverGuards.ps1'
Assert-That (
    (Test-Path -LiteralPath $tplUpgPath -PathType Leaf) -and
    (Test-Path -LiteralPath $specScafPath -PathType Leaf) -and
    (Test-Path -LiteralPath $deskLifePath -PathType Leaf) -and
    (Test-Path -LiteralPath $handGuardsPath -PathType Leaf) -and
    ([IO.File]::ReadAllLines($tplUpgPath, $utf8).Length -lt 1500) -and
    ([IO.File]::ReadAllLines($specScafPath, $utf8).Length -lt 1500) -and
    ([IO.File]::ReadAllLines($deskLifePath, $utf8).Length -lt 1500) -and
    ([IO.File]::ReadAllLines($handGuardsPath, $utf8).Length -lt 1500) -and
    (Test-MonolithBelow 'scripts/lib/TemplateFeedback.psm1' 2390) -and
    (Test-MonolithBelow 'scripts/lib/SpecEngine.psm1' 2390) -and
    (Test-MonolithBelow 'scripts/lib/OperatorDesk.psm1' 2765) -and
    (Test-MonolithBelow 'scripts/lib/ProjectHandover.psm1' 2660)
) 'Wave 9: TemplateUpgrade.ps1, SpecScaffold.ps1, OperatorDeskLifecycle.ps1 & HandoverGuards.ps1 extracted < 1500 LOC and ratchets lowered'

# 1f. Wave 10: 5 near-threshold monoliths dropped strictly below 1500 LOC and removed from ratchets
$wave10Pairs = @(
    @('control-center/src/core/todo-store.mjs', 'control-center/src/core/todo-exporters.mjs'),
    @('scripts/project-viewer.ps1', 'scripts/lib/ViewerStudioStatus.psm1'),
    @('control-center/src/core/adapters/ide-providers.mjs', 'control-center/src/core/adapters/ide-cursor.mjs'),
    @('scripts/lib/ProjectFactory.psm1', 'scripts/lib/ProjectFactoryTemplates.ps1'),
    @('control-center/src/ui/views/operations-views.mjs', 'control-center/src/ui/views/operations-telemetry-panels.mjs')
)
$wave10Ok = $true
foreach ($pair in $wave10Pairs) {
    $origPath = Join-Path $repoRoot $pair[0]
    $extPath = Join-Path $repoRoot $pair[1]
    if (-not (Test-Path -LiteralPath $origPath -PathType Leaf) -or -not (Test-Path -LiteralPath $extPath -PathType Leaf)) { $wave10Ok = $false; break }
    if ([IO.File]::ReadAllLines($origPath, $utf8).Length -ge 1500) { $wave10Ok = $false; break }
    if ([IO.File]::ReadAllLines($extPath, $utf8).Length -ge 1500) { $wave10Ok = $false; break }
    if ($null -ne $budgetCfg.monolithRatchetMaxLines.PSObject.Properties[$pair[0]]) { $wave10Ok = $false; break }
}
Assert-That $wave10Ok 'Wave 10: todo-store, project-viewer, ide-providers, ProjectFactory & operations-views dropped < 1500 LOC and removed from ratchets (16 -> 11)'

# 1g. Wave 11: 4 monoliths dropped strictly below 1500 LOC and removed from ratchets (11 -> 7)
$wave11Pairs = @(
    @('scripts/lib/SpecEngine.psm1', 'scripts/lib/SpecIntakeContract.ps1'),
    @('scripts/lib/TemplateFeedback.psm1', 'scripts/lib/TemplateInbox.ps1'),
    @('control-center/src/core/telemetry-collector.mjs', 'control-center/src/core/telemetry-providers-ide.mjs'),
    @('scripts/lib/ProjectHandover.psm1', 'scripts/lib/HandoverCleanRoom.ps1')
)
$wave11Ok = $true
foreach ($pair in $wave11Pairs) {
    $origPath = Join-Path $repoRoot $pair[0]
    $extPath = Join-Path $repoRoot $pair[1]
    if (-not (Test-Path -LiteralPath $origPath -PathType Leaf) -or -not (Test-Path -LiteralPath $extPath -PathType Leaf)) { $wave11Ok = $false; break }
    if ([IO.File]::ReadAllLines($origPath, $utf8).Length -ge 1500) { $wave11Ok = $false; break }
    if ([IO.File]::ReadAllLines($extPath, $utf8).Length -ge 1500) { $wave11Ok = $false; break }
    if ($null -ne $budgetCfg.monolithRatchetMaxLines.PSObject.Properties[$pair[0]]) { $wave11Ok = $false; break }
}
Assert-That $wave11Ok 'Wave 11: SpecEngine, TemplateFeedback, telemetry-collector & ProjectHandover dropped < 1500 LOC and removed from ratchets (11 -> 7)'

# 1h. Wave 12: final 6 code monoliths dropped strictly below 1500 LOC (7 -> 1 ratchet: only single-file project-viewer.html remains for CSP/CI invariants)
$wave12Pairs = @(
    @('scripts/lib/DfMcp.psm1', 'scripts/lib/DfMcpToolCall.ps1'),
    @('scripts/lib/OperatorDesk.psm1', 'scripts/lib/OperatorDeskDispatch.ps1'),
    @('scripts/lib/KbIndex.psm1', 'scripts/lib/KbIndexStorage.ps1'),
    @('scripts/lib/KbIndex.psm1', 'scripts/lib/KbIndexFederation.ps1'),
    @('scripts/df.ps1', 'scripts/lib/DfCliCommands.ps1'),
    @('orchestrator/src/ledger/state-machine.mjs', 'orchestrator/src/ledger/state-machine-lifecycle.mjs'),
    @('control-center/src/ui/app.mjs', 'control-center/src/ui/views/app-click-handler.mjs')
)
$wave12Ok = ($null -ne $budgetCfg.monolithRatchetMaxLines.PSObject.Properties['scripts/project-viewer.html'])
foreach ($pair in $wave12Pairs) {
    $origPath = Join-Path $repoRoot $pair[0]
    $extPath = Join-Path $repoRoot $pair[1]
    if (-not (Test-Path -LiteralPath $origPath -PathType Leaf) -or -not (Test-Path -LiteralPath $extPath -PathType Leaf)) { $wave12Ok = $false; break }
    if ([IO.File]::ReadAllLines($origPath, $utf8).Length -ge 1500) { $wave12Ok = $false; break }
    if ([IO.File]::ReadAllLines($extPath, $utf8).Length -ge 1500) { $wave12Ok = $false; break }
    if ($null -ne $budgetCfg.monolithRatchetMaxLines.PSObject.Properties[$pair[0]]) { $wave12Ok = $false; break }
}
Assert-That $wave12Ok 'Wave 12: DfMcp, OperatorDesk, KbIndex, df.ps1, state-machine & app.mjs dropped < 1500 LOC (7 -> 1 single-file HTML ratchet)'

# 2. New file over defaultMaxLines fails closed with ARCHITECTURE_BUDGET_EXCEEDED
$tmp = Join-Path ([IO.Path]::GetTempPath()) ('df-arch-chk-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
New-GitFixtureTempDirectory $tmp
try {
    [void][IO.Directory]::CreateDirectory((Join-Path $tmp 'config'))
    [void][IO.Directory]::CreateDirectory((Join-Path $tmp 'scripts'))
    [void][IO.Directory]::CreateDirectory((Join-Path $tmp 'desktop/src'))
    Copy-Item -LiteralPath (Join-Path $repoRoot 'config/architecture-budget.json') -Destination (Join-Path $tmp 'config/architecture-budget.json')
    $bloatLines = @('# bloated script') + @(1..1505 | ForEach-Object { "# line $_" })
    $bloatBody = ($bloatLines -join "`n") + "`n"
    [IO.File]::WriteAllText((Join-Path $tmp 'scripts/bloat.ps1'), $bloatBody, $utf8)

    $err = ''
    try { $null = & $verifier -RepoRoot $tmp } catch { $err = [string]$_.Exception.Message }
    Assert-That (
        $err.StartsWith('ARCHITECTURE_BUDGET_EXCEEDED:', [StringComparison]::Ordinal) -and
        $err.Contains('scripts/bloat.ps1')
    ) 'Wave 5: verify-architecture-budget fails closed when a new file exceeds 1500 LOC'

    [IO.File]::Delete((Join-Path $tmp 'scripts/bloat.ps1'))
    [IO.File]::WriteAllText((Join-Path $tmp 'desktop/src/bloat.mjs'), $bloatBody, $utf8)
    $desktopErr = ''
    try { $null = & $verifier -RepoRoot $tmp } catch { $desktopErr = [string]$_.Exception.Message }
    Assert-That (
        $desktopErr.StartsWith('ARCHITECTURE_BUDGET_EXCEEDED:', [StringComparison]::Ordinal) -and
        $desktopErr.Contains('desktop/src/bloat.mjs')
    ) 'ARCH-P2-1: verify-architecture-budget fails closed on desktop/src overflow'
} finally {
    Remove-GitFixtureTempDirectory $tmp
}
