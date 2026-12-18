#Requires -Version 7.6
[CmdletBinding()]
param(
    [string]$RepoRoot = (Resolve-Path -LiteralPath (Split-Path -Parent $PSScriptRoot)).Path,
    [switch]$Json
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$utf8 = [Text.UTF8Encoding]::new($false, $true)
$root = (Resolve-Path -LiteralPath $RepoRoot).Path

$registryPath = Join-Path $root 'config/studio-registry.json'
$dfPath = Join-Path $root 'scripts/df.ps1'
$mcpPath = Join-Path $root 'scripts/lib/DfMcp.psm1'
$profilesPath = Join-Path $root 'config/project-profiles.json'

foreach ($reqPath in @($registryPath, $dfPath, $mcpPath, $profilesPath)) {
    if (-not [IO.File]::Exists($reqPath)) {
        throw "STUDIO_REGISTRY_MISSING_FILE:$reqPath"
    }
}

$registry = [IO.File]::ReadAllText($registryPath, $utf8) | ConvertFrom-Json -AsHashtable

$dfRaw = [IO.File]::ReadAllText($dfPath, $utf8)
$dfMatch = [regex]::Match($dfRaw, '(?m)^\$script:dfCommandNames\s*=|^\$dfCommandNames\s*=\s*@\((?<items>[^)]+)\)')
# Prefer the exact line pattern `$dfCommandNames = @(...)`
$dfMatch = [regex]::Match($dfRaw, '(?ms)^\s*\$dfCommandNames\s*=\s*@\((?<items>[^)]+)\)')
if (-not $dfMatch.Success) {
    throw 'STUDIO_REGISTRY_DRIFT:Unable to parse $dfCommandNames from scripts/df.ps1'
}
$liveCli = @([regex]::Matches($dfMatch.Groups['items'].Value, "'([a-z0-9-]+)'") | ForEach-Object { $_.Groups[1].Value })

$mcpRaw = [IO.File]::ReadAllText($mcpPath, $utf8)
$mcpBlockMatch = [regex]::Match($mcpRaw, '(?ms)function Get-McpToolDefinitions\s*\{(?<body>.*?)\r?\n\}')
if (-not $mcpBlockMatch.Success) {
    throw 'STUDIO_REGISTRY_DRIFT:Unable to parse Get-McpToolDefinitions from scripts/lib/DfMcp.psm1'
}
$liveMcp = @([regex]::Matches($mcpBlockMatch.Groups['body'].Value, "(?m)^\s*name\s*=\s*'([a-z0-9_]+)'") | ForEach-Object { $_.Groups[1].Value })

$profJson = [IO.File]::ReadAllText($profilesPath, $utf8) | ConvertFrom-Json -AsHashtable
$liveProfiles = @($profJson['profiles'] | ForEach-Object { [string]$_['id'] })
$liveTiers = @($profJson['tiers'].Keys | Sort-Object)
$liveNda = @($profJson['ndaLevels'] | ForEach-Object { [string]$_ })

foreach ($tierKey in $liveTiers) {
    $tierObj = $profJson['tiers'][$tierKey]
    if (-not $tierObj.ContainsKey('blockAtOrAbove') -and -not $tierObj.ContainsKey('maxSeverity')) {
        throw "STUDIO_REGISTRY_DRIFT:Tier '$tierKey' missing severity gate policy in config/project-profiles.json"
    }
}

function Compare-RegistrySet {
    param(
        [string]$Label,
        [string[]]$Expected,
        [string[]]$Actual
    )
    $expSet = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
    $actSet = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
    foreach ($x in @($Expected)) { [void]$expSet.Add($x) }
    foreach ($x in @($Actual)) { [void]$actSet.Add($x) }
    $missingInLive = @($expSet | Where-Object { -not $actSet.Contains($_) } | Sort-Object)
    $extraInLive = @($actSet | Where-Object { -not $expSet.Contains($_) } | Sort-Object)
    $issues = [Collections.Generic.List[string]]::new()
    if ($missingInLive.Count -gt 0) { $issues.Add("$Label missing in live code: $($missingInLive -join ', ')") }
    if ($extraInLive.Count -gt 0) { $issues.Add("$Label undocumented in studio-registry.json: $($extraInLive -join ', ')") }
    if ($Expected.Count -ne $expSet.Count) { $issues.Add("$Label duplicate entries in studio-registry.json") }
    if ($Actual.Count -ne $actSet.Count) { $issues.Add("$Label duplicate entries in live code") }
    return @($issues)
}

$allIssues = [Collections.Generic.List[string]]::new()
foreach ($iss in @(Compare-RegistrySet -Label 'cliCommands' -Expected @($registry['cliCommands']) -Actual $liveCli)) { $allIssues.Add($iss) }
foreach ($iss in @(Compare-RegistrySet -Label 'mcpTools' -Expected @($registry['mcpTools']) -Actual $liveMcp)) { $allIssues.Add($iss) }
foreach ($iss in @(Compare-RegistrySet -Label 'projectProfiles' -Expected @($registry['projectProfiles']) -Actual $liveProfiles)) { $allIssues.Add($iss) }
foreach ($iss in @(Compare-RegistrySet -Label 'tiers' -Expected @($registry['tiers']) -Actual $liveTiers)) { $allIssues.Add($iss) }
foreach ($iss in @(Compare-RegistrySet -Label 'ndaLevels' -Expected @($registry['ndaLevels']) -Actual $liveNda)) { $allIssues.Add($iss) }

if ($allIssues.Count -gt 0) {
    throw ("STUDIO_REGISTRY_DRIFT:" + ($allIssues -join ' | '))
}

$report = [pscustomobject][ordered]@{
    schemaVersion = 1
    status        = 'pass'
    cliCount      = $liveCli.Count
    mcpCount      = $liveMcp.Count
    profileCount  = $liveProfiles.Count
    tierCount     = $liveTiers.Count
    ndaCount      = $liveNda.Count
}
if ($Json) {
    $report | ConvertTo-Json -Depth 4
} else {
    Write-Output ("PASS: studio-registry matches live CLI ({0}), MCP ({1}), and profiles ({2})" -f $liveCli.Count, $liveMcp.Count, $liveProfiles.Count)
}
