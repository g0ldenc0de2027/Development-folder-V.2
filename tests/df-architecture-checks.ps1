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
