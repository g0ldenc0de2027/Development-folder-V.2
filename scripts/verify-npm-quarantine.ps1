#Requires -Version 7.6
[CmdletBinding()]
param([Parameter(Mandatory)][string[]]$PackageRoot)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

# A standalone source export does not carry the repository runtime policy.
$minimum = [version]'11.10.0'
$policyPath = Join-Path $PSScriptRoot '../config/runtime-support.json'
if ([IO.File]::Exists($policyPath)) {
    $policy = Get-Content -LiteralPath $policyPath -Raw | ConvertFrom-Json
    $policyMinimum = [version]$policy.node.npmMinimumVersion
    if ($policyMinimum -gt $minimum) { $minimum = $policyMinimum }
}
$npm = (Get-Command npm -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
$version = ((& $npm --version) -join '').Trim()
if ($LASTEXITCODE -ne 0 -or $version -cnotmatch '\A\d+\.\d+\.\d+\z' -or [version]$version -lt $minimum) {
    throw "NPM_QUARANTINE_UNSUPPORTED_RUNTIME: npm $minimum or later is required."
}

foreach ($package in $PackageRoot) {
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
        Write-Output ("PASS: {0} npm release age is {1} days (npm {2})" -f (Split-Path -Leaf $package), $age, $version)
    } finally {
        Pop-Location
    }
}
