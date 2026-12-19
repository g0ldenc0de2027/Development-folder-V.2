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
    if ($existing -isnot [Collections.IDictionary]) {
        throw 'ADR01_INVALID_BASELINE_JSON'
    }
    if ($existing.Contains('samples') -and $null -ne $existing['samples']) {
        foreach ($s in @($existing['samples'])) {
            if ($s -isnot [Collections.IDictionary] -or -not $s.Contains('substrateScore')) {
                throw 'ADR01_INVALID_SAMPLE'
            }
            $sv = [double]$s['substrateScore']
            if (-not [double]::IsFinite($sv) -or $sv -lt 0.0 -or $sv -gt 1.0) {
                throw 'ADR01_INVALID_SUBSTRATE_SCORE'
            }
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
    if ($n -lt 15) {
        $status = 'CALIBRATING'
        $decision = 'HOLD_CALIBRATING'
    } elseif ($n -lt 30) {
        $status = 'INSUFFICIENT_FOR_AUTONOMY'
        $decision = 'HOLD_INSUFFICIENT_SAMPLES'
    } elseif ($null -eq $mean -or $mean -lt 0.70) {
        $status = 'INSUFFICIENT_FOR_AUTONOMY'
        $decision = 'HOLD_LOW_SUBSTRATE'
    } else {
        $status = 'READY_FOR_OWNER_REVIEW'
        $decision = 'ELIGIBLE_FOR_REVIEW'
    }
    return [ordered]@{
        status              = $status
        decision            = $decision
        autonomyEligible    = $false
        reviewEligible      = ($status -ceq 'READY_FOR_OWNER_REVIEW')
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
    if (-not [double]::IsFinite($SubstrateScore) -or $SubstrateScore -lt 0.0 -or $SubstrateScore -gt 1.0) {
        throw 'ADR01_INVALID_SUBSTRATE_SCORE'
    }
    if (-not [double]::IsFinite($TokenDeltaPct)) {
        throw 'ADR01_INVALID_TOKEN_DELTA'
    }
    if (@($samples | Where-Object { [string]$_['taskRef'] -ieq $TaskRef }).Count -gt 0) {
        throw "ADR01_DUPLICATE_TASK_REF:$TaskRef"
    }
    $cleanNote = ($Note -replace '[\x00-\x1F\x7F\u202A-\u202E\u2066-\u2069]', '').Trim()
    $samples.Add([ordered]@{
        taskRef          = $TaskRef
        substrateScore   = [math]::Round($SubstrateScore, 4)
        tokenDeltaPct    = [math]::Round($TokenDeltaPct, 2)
        wallSecondsSaved = $WallSecondsSaved
        note             = $cleanNote.Substring(0, [math]::Min($cleanNote.Length, 160))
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
