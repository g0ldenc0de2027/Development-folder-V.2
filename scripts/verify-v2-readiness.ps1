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
    $b = [IO.File]::ReadAllText($resolvedBaseline, $utf8) | ConvertFrom-Json
    $live = $b.PSObject.Properties['liveEval']?.Value
    if ($null -ne $live) {
        $evalState.baselineProvided = $true
        $evalState.status = [string]($live.PSObject.Properties['status']?.Value ?? 'CALIBRATING')
        $evalState.decision = [string]($live.PSObject.Properties['decision']?.Value ?? 'HOLD_CALIBRATING')
        $evalState.autonomyEligible = [bool]($live.PSObject.Properties['autonomyEligible']?.Value ?? $false)
        $evalState.realSampleSize = [int]($live.PSObject.Properties['realSampleSize']?.Value ?? 0)
        $evalState.meanSubstrateScore = $live.PSObject.Properties['meanSubstrateScore']?.Value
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
