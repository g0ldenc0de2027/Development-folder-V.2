#Requires -Version 7.6
[CmdletBinding()]
param(
    [string]$RepoRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path,
    [switch]$Json
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$utf8 = [Text.UTF8Encoding]::new($false, $true)
$root = (Resolve-Path -LiteralPath $RepoRoot).Path
$budgetPath = Join-Path $root 'config/architecture-budget.json'
if (-not [IO.File]::Exists($budgetPath)) {
    throw "ARCHITECTURE_BUDGET_CONFIG_MISSING:$budgetPath"
}

$cfg = [IO.File]::ReadAllText($budgetPath, $utf8) | ConvertFrom-Json -AsHashtable
$defaultMax = [int]$cfg['defaultMaxLines']
$ratchets = if ($cfg.ContainsKey('monolithRatchetMaxLines')) { $cfg['monolithRatchetMaxLines'] } else { @{} }
$scanRoots = @($cfg['scanRoots'])
$extSet = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
foreach ($e in @($cfg['extensions'])) { [void]$extSet.Add([string]$e) }

$violations = [Collections.Generic.List[object]]::new()
$scannedCount = 0

foreach ($relRoot in $scanRoots) {
    $absRoot = Join-Path $root ([string]$relRoot)
    if (-not [IO.Directory]::Exists($absRoot)) { continue }
    $files = @(Get-ChildItem -LiteralPath $absRoot -Recurse -File -Force | Where-Object {
        if (-not $extSet.Contains($_.Extension)) { return $false }
        $relCheck = [IO.Path]::GetRelativePath($root, $_.FullName).Replace('\', '/')
        $relCheck -notmatch '(?:^|/)(?:\.git|node_modules|dist|\.worktrees)(?:/|$)'
    })
    foreach ($f in $files) {
        $rel = [IO.Path]::GetRelativePath($root, $f.FullName).Replace('\', '/')
        $lines = [IO.File]::ReadAllLines($f.FullName, $utf8).Length
        $scannedCount++
        $limit = if ($ratchets.ContainsKey($rel)) { [int]$ratchets[$rel] } else { $defaultMax }
        if ($lines -gt $limit) {
            $violations.Add([ordered]@{
                path     = $rel
                lines    = $lines
                maxLines = $limit
                type     = if ($ratchets.ContainsKey($rel)) { 'monolith_ratchet_exceeded' } else { 'new_monolith_forbidden' }
            })
        }
    }
}

if ($violations.Count -gt 0) {
    $summary = ($violations | ForEach-Object { "$($_.path) ($($_.lines) > $($_.maxLines))" }) -join '; '
    throw "ARCHITECTURE_BUDGET_EXCEEDED:$summary"
}

$report = [pscustomobject][ordered]@{
    schemaVersion   = 1
    status          = 'pass'
    defaultMaxLines = $defaultMax
    ratchetCount    = $ratchets.Count
    scannedFiles    = $scannedCount
}
if ($Json) {
    $report | ConvertTo-Json -Depth 4
} else {
    Write-Output ("PASS: architecture LOC budget verified ({0} files; {1} ratcheted monoliths; default max {2} LOC)" -f $scannedCount, $ratchets.Count, $defaultMax)
}
