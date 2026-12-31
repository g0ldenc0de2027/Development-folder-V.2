#Requires -Version 7.6
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$repoRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$utf8 = [Text.UTF8Encoding]::new($false, $true)
$script:passed = 0
$script:failed = 0

function Write-CheckResult([bool]$Condition, [string]$Name, [string]$Detail = '') {
    if ($Condition) {
        $script:passed++
        Write-Host "PASS: $Name"
    } else {
        $script:failed++
        $suffix = if ($Detail) { " ($Detail)" } else { '' }
        Write-Host "FAIL: $Name$suffix"
    }
}

# G02: every relative Markdown link in tasks/T-424..T-430 resolves to an existing file (or archived rollup after Wave S4)
$taskIds = @('T-424', 'T-425', 'T-426', 'T-427', 'T-428', 'T-429', 'T-430')
$tasksDir = Join-Path $repoRoot 'tasks'
$rollupPath = Join-Path $tasksDir 'archive/rollup-T-001-T-589.md'
$rollupRaw = if ([IO.File]::Exists($rollupPath)) { [IO.File]::ReadAllText($rollupPath, $utf8) } else { '' }
$linkRe = [regex]::new('\[[^\]]*\]\(([^)\s]+)\)')
$totalLinks = 0
$archivedHits = 0
$brokenLinks = [Collections.Generic.List[string]]::new()
$missingCards = [Collections.Generic.List[string]]::new()
foreach ($id in $taskIds) {
    $cards = @(Get-ChildItem -LiteralPath $tasksDir -Filter "$id-*.md" -File)
    if ($cards.Count -eq 0 -and $rollupRaw -and $rollupRaw -match "(?m)^\|\s*$([regex]::Escape($id))\s*\|") {
        $archivedHits++
        continue
    }
    if ($cards.Count -ne 1) { $missingCards.Add($id); continue }
    $card = $cards[0]
    $text = [IO.File]::ReadAllText($card.FullName, $utf8)
    foreach ($m in $linkRe.Matches($text)) {
        $target = $m.Groups[1].Value.Trim('<', '>')
        if ($target -match '^(?:[A-Za-z][A-Za-z0-9+.-]*:|#)') { continue }
        foreach ($sep in @('#', '?')) {
            $idx = $target.IndexOf($sep)
            if ($idx -ge 0) { $target = $target.Substring(0, $idx) }
        }
        if ($target.Length -eq 0) { continue }
        $totalLinks++
        $relTarget = [Uri]::UnescapeDataString($target)
        $candidate = [IO.Path]::GetFullPath((Join-Path (Split-Path -Parent $card.FullName) $relTarget))
        if (-not [IO.File]::Exists($candidate)) {
            $brokenLinks.Add("$($card.Name) -> $relTarget")
        }
    }
}
$g02Detail = "links=$totalLinks archived=$archivedHits broken=$($brokenLinks.Count)"
if ($missingCards.Count -gt 0) { $g02Detail += " missingCards=$($missingCards -join ',')" }
if ($brokenLinks.Count -gt 0) { $g02Detail += " first=$((@($brokenLinks | Select-Object -First 5)) -join '; ')" }
Write-CheckResult (
    $missingCards.Count -eq 0 -and $brokenLinks.Count -eq 0 -and ($archivedHits -eq $taskIds.Count -or $totalLinks -ge 18)
) 'G02: all relative Markdown links in tasks/T-424..T-430 resolve or are archived in rollup (0 broken)' $g02Detail

# G03: studio registry counts and rules-coverage version/counter sync
$regPath = Join-Path $repoRoot 'config/studio-registry.json'
$reg = [IO.File]::ReadAllText($regPath, $utf8) | ConvertFrom-Json
$mcpCount = @($reg.mcpTools).Count
$cliCount = @($reg.cliCommands).Count
$profileCount = @($reg.projectProfiles).Count
Write-CheckResult (
    $mcpCount -eq 41 -and $cliCount -eq 22 -and $profileCount -eq 9
) 'G03: config/studio-registry.json has 41 MCP tools, 22 CLI commands, 9 profiles' "mcp=$mcpCount cli=$cliCount profiles=$profileCount"

$rulesCoverage = [IO.File]::ReadAllText((Join-Path $repoRoot 'docs/rules-coverage.md'), $utf8)
Write-CheckResult (
    $rulesCoverage.Contains('1.0.0-v3.27') -and
    $rulesCoverage.Contains('41 MCP') -and
    -not $rulesCoverage.Contains('v3.19')
) 'G03: docs/rules-coverage.md references 1.0.0-v3.27 and 41 MCP (no stale v3.19)'

# WB-03: zero personal user paths in the provider catalog
$catalogPath = Join-Path $repoRoot 'control-center/providers-catalog.json'
$catalogRaw = [IO.File]::ReadAllText($catalogPath, $utf8)
$personalPathRe = '(?i)([A-Za-z]:\\Users\\|/Users/|/home/)'
$personalMatches = @([regex]::Matches($catalogRaw, $personalPathRe))
$catalog = $catalogRaw | ConvertFrom-Json
Write-CheckResult (
    $personalMatches.Count -eq 0 -and $null -ne $catalog.providers
) 'WB-03: control-center/providers-catalog.json has zero personal user paths' "matches=$($personalMatches.Count)"

# GOV-02: zero-dep deterministic design-system check when dist/ is present
$manifestPath = Join-Path $repoRoot 'control-center/design-system/dist/tokens.manifest.json'
if (-not [IO.File]::Exists($manifestPath)) {
    Write-CheckResult $true 'GOV-02 skipped (dist/ not generated)'
} else {
    $nodeOutput = @()
    $nodeExit = 1
    try {
        Push-Location -LiteralPath $repoRoot
        try {
            $nodeOutput = @(& node 'control-center/design-system/generate.mjs' '--check' 2>&1)
            $nodeExit = $LASTEXITCODE
        } finally {
            Pop-Location
        }
    } catch {
        $nodeOutput = @("node invocation failed: $($_.Exception.Message)")
    }
    Write-CheckResult (
        $nodeExit -eq 0
    ) 'GOV-02: node control-center/design-system/generate.mjs --check matches generated dist/' ($nodeOutput -join ' | ')
}

# ARCH-P2-1: architecture budget scanRoots cover desktop/src and control-center/design-system
$budget = [IO.File]::ReadAllText((Join-Path $repoRoot 'config/architecture-budget.json'), $utf8) | ConvertFrom-Json
$scanRoots = @($budget.scanRoots | ForEach-Object { [string]$_ })
Write-CheckResult (
    ($scanRoots -ccontains 'desktop/src') -and
    ($scanRoots -ccontains 'control-center/design-system')
) 'ARCH-P2-1: config/architecture-budget.json scanRoots includes desktop/src and control-center/design-system' "roots=$($scanRoots -join ', ')"

Write-Host ("SUMMARY: passed={0} failed={1}" -f $script:passed, $script:failed)
if ($script:failed -gt 0) { exit 1 }
exit 0
