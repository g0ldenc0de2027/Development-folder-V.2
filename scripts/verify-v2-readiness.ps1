#Requires -Version 7.6
[CmdletBinding()]
param(
    [string]$RepoRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path,
    [string]$BaselinePath = '',
    [switch]$Json
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$utf8 = [Text.UTF8Encoding]::new($false, $true)
$root = (Resolve-Path -LiteralPath $RepoRoot).Path

$statePath = Join-Path $root 'spec/СОСТОЯНИЕ.md'
if (-not [IO.File]::Exists($statePath)) {
    throw "V2_READINESS_STATE_MISSING:$statePath"
}
$stateText = [IO.File]::ReadAllText($statePath, $utf8)
if (-not $stateText.Contains('DRAFT / NOT READY')) {
    throw 'V2_READINESS_MISSING_DRAFT_FENCE'
}

$conformancePath = Join-Path $root 'orchestrator/src/adapters/conformance-runner.mjs'
$pairedEvalPath = Join-Path $root 'orchestrator/src/eval/paired-context-eval.mjs'
$tokenCraftPath = Join-Path $root 'control-center/src/core/token-craft-telemetry.mjs'

foreach ($required in @($conformancePath, $pairedEvalPath, $tokenCraftPath)) {
    if (-not [IO.File]::Exists($required)) {
        throw "V2_READINESS_REQUIRED_MODULE_MISSING:$required"
    }
}

$conformanceText = [IO.File]::ReadAllText($conformancePath, $utf8)
if (-not $conformanceText.Contains('SEVEN_CONFORMANCE_FIXTURES') -or -not $conformanceText.Contains('runSevenFixtureConformance')) {
    throw 'V2_READINESS_CONFORMANCE_GATE_MISSING'
}

$pairedEvalText = [IO.File]::ReadAllText($pairedEvalPath, $utf8)
if (-not $pairedEvalText.Contains('export function evaluatePairedContextRuns')) {
    throw 'V2_READINESS_PAIRED_EVAL_MISSING'
}

$tcText = [IO.File]::ReadAllText($tokenCraftPath, $utf8)
if (-not $tcText.Contains("'missing'") -or -not $tcText.Contains("'unreadable'")) {
    throw 'V2_READINESS_TOKEN_CRAFT_TRISTATE_MISSING'
}

$evalState = [ordered]@{
    status                = 'CALIBRATING'
    decision              = 'HOLD_CALIBRATING'
    autonomyEligible      = $false
    realSampleSize        = 0
    requiredCalibrating   = 15
    requiredPromotion     = 30
    minSubstrateScore     = 0.70
    meanSubstrateScore    = $null
    baselineProvided      = $false
}

if (-not [string]::IsNullOrWhiteSpace($BaselinePath)) {
    $resolvedBaseline = [IO.Path]::GetFullPath($BaselinePath)
    if (-not [IO.File]::Exists($resolvedBaseline)) {
        throw "V2_READINESS_BASELINE_MISSING:$resolvedBaseline"
    }
    $b = [IO.File]::ReadAllText($resolvedBaseline, $utf8).TrimStart([char]0xFEFF) | ConvertFrom-Json -AsHashtable -DateKind String -NoEnumerate
    if ($b -isnot [Collections.IDictionary]) {
        throw 'V2_READINESS_INVALID_BASELINE_JSON'
    }
    $samples = @()
    if ($b.Contains('samples') -and $null -ne $b['samples']) {
        $samples = @($b['samples'])
    }
    $evalState.baselineProvided = $true
    $evalState.rawSampleCount = $samples.Count
    $evalState.syntheticExcludedCount = 0
    $evalState.duplicateTaskRefCount = 0
    $evalState.missingProvenanceCount = 0
    $seen = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    $sum = 0.0
    foreach ($s in $samples) {
        if ($s -isnot [Collections.IDictionary]) {
            throw 'V2_READINESS_INVALID_SAMPLE'
        }
        if (($s.Contains('synthetic') -and $s['synthetic'] -is [bool] -and $s['synthetic']) -or
            ($s.Contains('provenance') -and $s['provenance'] -is [string] -and $s['provenance'] -match '^(?i)(synthetic|mock|fixture)$')) {
            $evalState.syntheticExcludedCount++
            continue
        }

        $val = $s['substrateScore']
        if ($null -eq $val -or $val.GetType() -notin @([byte], [int16], [int32], [int64], [single], [double], [decimal]) -or
            -not [double]::IsFinite($val) -or $val -lt 0.0 -or $val -gt 1.0) {
            throw 'V2_READINESS_INVALID_SUBSTRATE_SCORE'
        }
        $ref = $s['taskRef']
        if ($ref -isnot [string] -or $ref -cnotmatch '\A[A-Za-z0-9._-]{1,64}\z') {
            throw 'V2_READINESS_INVALID_TASK_REF'
        }
        $timestamp = [DateTimeOffset]::MinValue
        $recorded = $s['recordedAtUtc']
        if ($recorded -isnot [string] -or $recorded -cnotmatch '\A\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})\z' -or
            -not [DateTimeOffset]::TryParse($recorded, [Globalization.CultureInfo]::InvariantCulture,
                [Globalization.DateTimeStyles]::RoundtripKind, [ref]$timestamp)) {
            $evalState.missingProvenanceCount++
        }
        if (-not $seen.Add($ref)) {
            $evalState.duplicateTaskRefCount++
            continue
        }
        $sum += $val
    }

    $n = $seen.Count
    $rawMean = if ($n -gt 0) { $sum / $n } else { $null }
    $mean = if ($null -ne $rawMean) { [math]::Round($rawMean, 4) } else { $null }
    $evalState.realSampleSize = $n
    $evalState.meanSubstrateScore = $mean
    # A baseline alone never authorizes autonomy. Below calibration, keep the initial hold.
    if ($n -ge $evalState.requiredCalibrating) {
        $evalState.status = 'INSUFFICIENT_FOR_AUTONOMY'
        if ($n -lt $evalState.requiredPromotion) {
            $evalState.decision = 'HOLD_INSUFFICIENT_SAMPLES'
        } elseif ($evalState.duplicateTaskRefCount -gt 0) {
            $evalState.decision = 'HOLD_DUPLICATE_TASK_REFS'
        } elseif ($evalState.missingProvenanceCount -gt 0) {
            $evalState.decision = 'HOLD_MISSING_PROVENANCE'
        } elseif ($rawMean -lt $evalState.minSubstrateScore) {
            $evalState.decision = 'HOLD_LOW_SUBSTRATE'
        } else {
            $evalState.status = 'READY_FOR_OWNER_REVIEW'
            $evalState.decision = 'ELIGIBLE_FOR_REVIEW'
        }
    }
}

$report = [pscustomobject][ordered]@{
    schemaVersion   = 1
    status          = 'pass'
    conformanceGate = '7-fixture-fail-closed'
    tokenCraftState = 'honest-tristate'
    adr01           = $evalState
    v2Extensions    = [ordered]@{
        autonomousWriteAdapters = 'DRAFT / NOT READY'
        cloudHsmReleaseSigning  = 'DRAFT / NOT READY'
        externalOcrAsrWorkers   = 'DRAFT / NOT READY'
        dualKbEmbeddings        = 'DRAFT / NOT READY'
    }
}

if ($Json) {
    $report | ConvertTo-Json -Depth 5
} else {
    Write-Output ("PASS: v2.0 readiness fences verified (conformance={0}; adr01={1}, n={2}/{3}; v2=DRAFT/NOT READY)" -f $report.conformanceGate, $evalState.status, $evalState.realSampleSize, $evalState.requiredPromotion)
}
