#Requires -Version 7.6
[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidateSet('status', 'record')][string]$Action,
    [string]$BaselinePath = '',
    [ValidatePattern('^[A-Za-z0-9._-]{1,64}$')][string]$TaskRef = '',
    [ValidateRange(0.0, 1.0)][double]$SubstrateScore = 0.0,
    [double]$TokenDeltaPct = 0.0,
    [ValidateRange(0, 100000)][int]$WallSecondsSaved = 0,
    [string]$Note = '',
    [switch]$Json
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$utf8 = [Text.UTF8Encoding]::new($false, $true)

if ([string]::IsNullOrWhiteSpace($BaselinePath)) {
    $base = if ($env:LOCALAPPDATA) { $env:LOCALAPPDATA } else { [Environment]::GetFolderPath('LocalApplicationData') }
    $BaselinePath = Join-Path $base 'DF-Studio\adr01-live-eval.json'
}
$resolvedPath = [IO.Path]::GetFullPath($BaselinePath)

$samples = [Collections.Generic.List[object]]::new()
if ([IO.File]::Exists($resolvedPath)) {
    $existing = [IO.File]::ReadAllText($resolvedPath, $utf8).TrimStart([char]0xFEFF) | ConvertFrom-Json -AsHashtable
    if ($existing.Contains('samples') -and $null -ne $existing['samples']) {
        foreach ($s in @($existing['samples'])) {
            $samples.Add($s)
        }
    }
}

function Build-LiveEvalSummary([Collections.Generic.List[object]]$List) {
    $n = $List.Count
    $mean = if ($n -gt 0) {
        $sum = 0.0
        foreach ($item in $List) {
            $sum += [double]$item['substrateScore']
        }
        [math]::Round(($sum / $n), 4)
    } else {
        $null
    }
    $status = if ($n -ge 30 -and $null -ne $mean -and $mean -ge 0.70) {
        'READY_FOR_OWNER_REVIEW'
    } elseif ($n -ge 30) {
        'HOLD_BELOW_THRESHOLD'
    } else {
        'CALIBRATING'
    }
    $decision = if ($status -ceq 'READY_FOR_OWNER_REVIEW') { 'ELIGIBLE_FOR_REVIEW' } else { 'HOLD_CALIBRATING' }
    return [ordered]@{
        status              = $status
        decision            = $decision
        autonomyEligible    = ($status -ceq 'READY_FOR_OWNER_REVIEW')
        realSampleSize      = $n
        requiredCalibrating = 15
        requiredPromotion   = 30
        minSubstrateScore   = 0.70
        meanSubstrateScore  = $mean
    }
}

if ($Action -ceq 'record') {
    if ([string]::IsNullOrWhiteSpace($TaskRef)) {
        throw 'ADR01_TASK_REF_REQUIRED'
    }
    if (@($samples | Where-Object { [string]$_['taskRef'] -ceq $TaskRef }).Count -gt 0) {
        throw "ADR01_DUPLICATE_TASK_REF:$TaskRef"
    }
    $samples.Add([ordered]@{
        taskRef          = $TaskRef
        substrateScore   = [math]::Round($SubstrateScore, 4)
        tokenDeltaPct    = [math]::Round($TokenDeltaPct, 2)
        wallSecondsSaved = $WallSecondsSaved
        note             = $Note.Trim().Substring(0, [math]::Min($Note.Trim().Length, 160))
        recordedAtUtc    = [DateTimeOffset]::UtcNow.ToString('o')
    })
    $summary = Build-LiveEvalSummary -List $samples
    $doc = [ordered]@{
        schemaVersion = 1
        updatedAtUtc  = [DateTimeOffset]::UtcNow.ToString('o')
        liveEval      = $summary
        samples       = @($samples)
    }
    $dir = Split-Path -Parent $resolvedPath
    if (-not [IO.Directory]::Exists($dir)) {
        [void][IO.Directory]::CreateDirectory($dir)
    }
    $tmp = "$resolvedPath.$([guid]::NewGuid().ToString('N')).tmp"
    [IO.File]::WriteAllText($tmp, (($doc | ConvertTo-Json -Depth 6) -replace "`r`n", "`n") + "`n", $utf8)
    [IO.File]::Move($tmp, $resolvedPath, $true)
} else {
    $summary = Build-LiveEvalSummary -List $samples
}

$out = [pscustomobject][ordered]@{
    baselinePath = $resolvedPath
    liveEval     = $summary
}
if ($Json) {
    $out | ConvertTo-Json -Depth 5
} else {
    Write-Output ("ADR-01: status={0}, n={1}/{2}, mean={3}" -f $summary.status, $summary.realSampleSize, $summary.requiredPromotion, ($summary.meanSubstrateScore ?? 'n/a'))
}
