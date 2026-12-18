#Requires -Version 7.6
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string[]]$PackageRoot,
    [switch]$RequireLiveEnforcement,
    [switch]$Json
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

# A standalone source export does not carry the repository runtime policy.
$policyMinimum = [version]'10.0.0'
$liveQuarantineMinimum = [version]'11.15.0'
$policyPath = Join-Path $PSScriptRoot '../config/runtime-support.json'
if ([IO.File]::Exists($policyPath)) {
    $policy = Get-Content -LiteralPath $policyPath -Raw | ConvertFrom-Json
    $cfgMin = [version]$policy.node.npmMinimumVersion
    if ($cfgMin -gt $policyMinimum) { $policyMinimum = $cfgMin }
}
$npm = (Get-Command npm -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
$version = ((& $npm --version) -join '').Trim()
if ($LASTEXITCODE -ne 0 -or $version -cnotmatch '\A\d+\.\d+\.\d+\z' -or [version]$version -lt $policyMinimum) {
    throw "NPM_QUARANTINE_UNSUPPORTED_RUNTIME: npm $policyMinimum or later is required."
}
$supportsLiveConfig = ([version]$version -ge $liveQuarantineMinimum)
if ($RequireLiveEnforcement -and -not $supportsLiveConfig) {
    throw "NPM_QUARANTINE_UNSUPPORTED_RUNTIME: npm $liveQuarantineMinimum or later is required for live min-release-age enforcement (found $version)."
}

foreach ($package in $PackageRoot) {
    $npmrcPath = Join-Path $package '.npmrc'
    if (-not [IO.File]::Exists($npmrcPath)) {
        throw "NPM_QUARANTINE_INACTIVE: $(Split-Path -Leaf $package) is missing .npmrc."
    }
    $rawLines = [IO.File]::ReadAllLines($npmrcPath, [Text.UTF8Encoding]::new($false, $true))
    $npmrcMap = @{}
    foreach ($line in $rawLines) {
        $trimmed = $line.Trim()
        if (-not $trimmed -or $trimmed.StartsWith('#') -or $trimmed.StartsWith(';')) { continue }
        $idx = $trimmed.IndexOf('=')
        if ($idx -lt 1) { continue }
        $npmrcMap[$trimmed.Substring(0, $idx).Trim()] = $trimmed.Substring($idx + 1).Trim()
    }
    $ageVal = if ($npmrcMap.ContainsKey('min-release-age')) { $npmrcMap['min-release-age'] } else { '' }
    if ($ageVal -notmatch '\A\d+\z' -or [decimal]$ageVal -lt 7) {
        throw "NPM_QUARANTINE_INACTIVE: $(Split-Path -Leaf $package) must declare min-release-age >= 7 in .npmrc."
    }
    if ($npmrcMap.ContainsKey('before') -and $npmrcMap['before'] -cne 'null' -and -not [string]::IsNullOrWhiteSpace($npmrcMap['before'])) {
        throw "NPM_QUARANTINE_OVERRIDE: $(Split-Path -Leaf $package) declares a before cutoff in .npmrc."
    }
    if ($npmrcMap.ContainsKey('min-release-age-exclude') -and -not [string]::IsNullOrWhiteSpace($npmrcMap['min-release-age-exclude'])) {
        throw "NPM_QUARANTINE_OVERRIDE: $(Split-Path -Leaf $package) declares min-release-age-exclude in .npmrc."
    }

    if ($supportsLiveConfig) {
        Push-Location -LiteralPath $package
        try {
            $age = ((& $npm config get min-release-age) -join '').Trim()
            if ($LASTEXITCODE -ne 0 -or $age -notmatch '\A\d+\z' -or [decimal]$age -lt 7) {
                throw "NPM_QUARANTINE_INACTIVE: $(Split-Path -Leaf $package) must have an effective min-release-age of at least 7 days."
            }
            $before = ((& $npm config get before) -join '').Trim()
            if ($LASTEXITCODE -ne 0 -or $before -cne 'null') {
                throw "NPM_QUARANTINE_OVERRIDE: $(Split-Path -Leaf $package) has an effective npm before cutoff."
            }
            if ([version]$version -ge [version]'11.17.0') {
                $excluded = ((& $npm config get min-release-age-exclude) -join '').Trim()
                if ($LASTEXITCODE -ne 0 -or $excluded) {
                    throw "NPM_QUARANTINE_OVERRIDE: $(Split-Path -Leaf $package) has npm release-age exclusions."
                }
            }
            if (-not $Json) {
                Write-Output ("PASS: {0} npm release age is {1} days (npm {2})" -f (Split-Path -Leaf $package), $age, $version)
            }
        } finally {
            Pop-Location
        }
    } else {
        if (-not $Json) {
            Write-Output ("PASS: {0} .npmrc min-release-age={1} days (static policy check; host npm {2} < {3})" -f (Split-Path -Leaf $package), $ageVal, $version, $liveQuarantineMinimum)
        }
    }
}

$summaryObj = [pscustomobject][ordered]@{
    schemaVersion         = 1
    status                = 'pass'
    mode                  = if ($supportsLiveConfig) { 'live_npm_config' } else { 'static_npmrc_only' }
    liveEnforced          = [bool]$supportsLiveConfig
    npmVersion            = $version
    liveQuarantineMinimum = [string]$liveQuarantineMinimum
    packageCount          = $PackageRoot.Count
    warning               = if ($supportsLiveConfig) { $null } else { "Installed npm ($version) is below $liveQuarantineMinimum; release-age quarantine verified statically from .npmrc only." }
}
if ($Json) {
    $summaryObj | ConvertTo-Json -Depth 4
} else {
    Write-Output ("PASS: npm quarantine verified (mode={0}, packages={1}, npm={2})" -f $summaryObj.mode, $summaryObj.packageCount, $summaryObj.npmVersion)
}
