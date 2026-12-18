#Requires -Version 7.6
[CmdletBinding()]
param([string]$ProjectRoot = (Join-Path $PSScriptRoot '..'))

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

foreach ($package in @('desktop', 'orchestrator', 'control-center')) {
    $packageRoot = Join-Path $ProjectRoot $package
    $manifest = Get-Content -LiteralPath (Join-Path $packageRoot 'package.json') -Raw | ConvertFrom-Json -AsHashtable
    $lock = Get-Content -LiteralPath (Join-Path $packageRoot 'package-lock.json') -Raw | ConvertFrom-Json -AsHashtable
    if ($manifest -isnot [Collections.IDictionary] -or $lock -isnot [Collections.IDictionary] -or
        $lock['lockfileVersion'] -ne 3 -or $lock['packages'] -isnot [Collections.IDictionary] -or
        $lock['packages'][''] -isnot [Collections.IDictionary]) {
        throw "NPM_LOCK_INVALID: $package must have a v3 package-lock.json with a root entry."
    }

    $entries = $lock['packages']
    $root = $entries['']
    foreach ($field in @('dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies')) {
        $declared = $manifest[$field] ?? @{}
        $locked = $root[$field] ?? @{}
        if ($declared -isnot [Collections.IDictionary] -or $locked -isnot [Collections.IDictionary] -or
            $declared.Count -ne $locked.Count) {
            throw "NPM_LOCK_MANIFEST_MISMATCH: $package $field. Regenerate package-lock.json."
        }
        foreach ($dependency in $declared.Keys) {
            if ($declared[$dependency] -isnot [string] -or
                $declared[$dependency] -cne $locked[$dependency] -or
                -not $entries.Contains("node_modules/$dependency")) {
                throw "NPM_LOCK_MANIFEST_MISMATCH: $package $field/$dependency. Regenerate package-lock.json."
            }
        }
    }

    foreach ($entry in $entries.GetEnumerator()) {
        if ($entry.Key -ceq '') { continue }
        $integrity = if ($entry.Value -is [Collections.IDictionary]) { [string]$entry.Value['integrity'] } else { '' }
        $match = [regex]::Match($integrity, '\Asha(?<bits>256|384|512)-(?<digest>[A-Za-z0-9+/]+={0,2})\z')
        $message = "NPM_LOCK_INTEGRITY_INVALID: $package $($entry.Key) needs a valid SHA-256, SHA-384, or SHA-512 integrity digest."
        if (!$match.Success) { throw $message }
        $digest = $match.Groups['digest'].Value
        try { $bytes = [Convert]::FromBase64String($digest) } catch [FormatException] { throw $message }
        if ($bytes.Length -ne ([int]$match.Groups['bits'].Value / 8) -or
            [Convert]::ToBase64String($bytes) -cne $digest) {
            throw $message
        }
    }

    Write-Output ("PASS: {0} npm lockfile ({1} dependencies pinned)" -f $package, ($entries.Count - 1))
}
