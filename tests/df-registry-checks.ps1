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
$verifier = Join-Path $repoRoot 'scripts/verify-studio-registry.ps1'
$quarantineVerifier = Join-Path $repoRoot 'scripts/verify-npm-quarantine.ps1'

# 1. Live studio-registry parity check
$regRaw = @(& $verifier -RepoRoot $repoRoot -Json)
$regJson = ($regRaw -join "`n") | ConvertFrom-Json
Assert-That (
    $regJson.status -ceq 'pass' -and
    [int]$regJson.cliCount -eq 22 -and
    [int]$regJson.mcpCount -eq 40 -and
    [int]$regJson.profileCount -eq 9 -and
    [int]$regJson.tierCount -eq 3 -and
    [int]$regJson.ndaCount -eq 3
) 'Studio registry matches live CLI (22), MCP (40), profiles (9), tiers (3), and NDA levels (3)'

# 2. Fail-closed drift detection on mutated fixture
$tmp = Join-Path ([IO.Path]::GetTempPath()) ('df-reg-chk-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
New-GitFixtureTempDirectory $tmp
try {
    [void][IO.Directory]::CreateDirectory((Join-Path $tmp 'config'))
    [void][IO.Directory]::CreateDirectory((Join-Path $tmp 'scripts/lib'))
    Copy-Item -LiteralPath (Join-Path $repoRoot 'config/studio-registry.json') -Destination (Join-Path $tmp 'config/studio-registry.json')
    Copy-Item -LiteralPath (Join-Path $repoRoot 'config/project-profiles.json') -Destination (Join-Path $tmp 'config/project-profiles.json')
    Copy-Item -LiteralPath (Join-Path $repoRoot 'scripts/df.ps1') -Destination (Join-Path $tmp 'scripts/df.ps1')
    Copy-Item -LiteralPath (Join-Path $repoRoot 'scripts/lib/DfMcp.psm1') -Destination (Join-Path $tmp 'scripts/lib/DfMcp.psm1')

    $regObj = [IO.File]::ReadAllText((Join-Path $tmp 'config/studio-registry.json'), $utf8) | ConvertFrom-Json -AsHashtable
    $regObj['cliCommands'] = @($regObj['cliCommands'] | Where-Object { $_ -cne 'approve' })
    [IO.File]::WriteAllText((Join-Path $tmp 'config/studio-registry.json'), (($regObj | ConvertTo-Json -Depth 5) + "`n"), $utf8)

    $driftErr = ''
    try { $null = & $verifier -RepoRoot $tmp } catch { $driftErr = [string]$_.Exception.Message }
    Assert-That ($driftErr.StartsWith('STUDIO_REGISTRY_DRIFT:', [StringComparison]::Ordinal) -and $driftErr.Contains('approve')) 'verify-studio-registry detects undocumented CLI command drift fail-closed'

    # 3. P10: verify-npm-quarantine -Json reports honest mode + liveEnforced
    $qPkgs = @('desktop', 'orchestrator', 'control-center') | ForEach-Object { Join-Path $repoRoot $_ }
    $qOut = @(& $quarantineVerifier -PackageRoot $qPkgs -Json)
    $qObj = ($qOut -join "`n") | ConvertFrom-Json
    Assert-That (
        $qObj.status -ceq 'pass' -and
        ($qObj.mode -cin @('live_npm_config', 'static_npmrc_only')) -and
        ($null -ne $qObj.liveEnforced) -and
        [int]$qObj.packageCount -eq 3
    ) "P10: verify-npm-quarantine -Json reports honest mode=$($qObj.mode) (liveEnforced=$($qObj.liveEnforced))"
} finally {
    Remove-GitFixtureTempDirectory $tmp
}
