#Requires -Version 7.6
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
Import-Module (Join-Path $PSScriptRoot '../scripts/lib/ProjectForecast.psm1') -Force

$options = @{
    AsOf = [DateOnly]::new(2026,11,26)
    PlanFinish = [DateOnly]::new(2026,12,8)
    WorkDays = @('Monday','Tuesday','Wednesday','Thursday','Friday')
}

function Assert-That([bool]$Condition, [string]$Name) {
    if (!$Condition) { throw "FAIL: $Name" }
    "PASS: $Name"
}

$initial = Get-ProjectDateForecast @options -RemainingWeight 8 -UnitsPerDayLow 1 -UnitsPerDayHigh 2
Assert-That ($initial.state -ceq 'available' -and $initial.method -ceq 'scenario' -and
    $initial.earliest -eq [DateOnly]::new(2026,12,2) -and $initial.latest -eq [DateOnly]::new(2026,12,8)) 'PRG-007 original workload'

$expanded = Get-ProjectDateForecast @options -RemainingWeight 13 -UnitsPerDayLow 1 -UnitsPerDayHigh 2
Assert-That ($expanded.earliest -eq [DateOnly]::new(2026,12,7) -and $expanded.latest -eq [DateOnly]::new(2026,12,15) -and
    $expanded.earliestDeltaDays -eq -1 -and $expanded.latestDeltaDays -eq 7 -and
    $expanded.planFinish -eq $initial.planFinish) 'PRG-007 scope expansion preserves original plan'

$adjusted = Get-ProjectDateForecast @options -RemainingWeight 13 -UnitsPerDayLow 1.3 -UnitsPerDayHigh 2.6 -DaysOff @([DateOnly]::new(2026,11,30))
Assert-That ($adjusted.earliest -eq [DateOnly]::new(2026,12,4) -and $adjusted.latest -eq [DateOnly]::new(2026,12,11)) 'PRG-007 changed pace and holiday'

$delayed = Get-ProjectDateForecast @options -RemainingWeight 2 -UnitsPerDayLow 1 -UnitsPerDayHigh 2 -NotBefore ([DateOnly]::new(2026,11,29))
Assert-That ($delayed.earliest -eq [DateOnly]::new(2026,11,30) -and $delayed.latest -eq [DateOnly]::new(2026,12,1)) 'PRG-007 dependency and weekend'

Assert-That ((Get-ProjectDateForecast @options).reason -ceq 'scope_unavailable') 'PRG-007 missing scope'
Assert-That ((Get-ProjectDateForecast @options -RemainingWeight 1).reason -ceq 'pace_unavailable') 'PRG-007 missing pace'
Assert-That ((Get-ProjectDateForecast -AsOf $options.AsOf -RemainingWeight 1).reason -ceq 'calendar_unavailable') 'PRG-007 missing calendar'
Assert-That ((Get-ProjectDateForecast @options -RemainingWeight 1 -UnitsPerDayLow 0 -UnitsPerDayHigh 1).reason -ceq 'capacity_zero') 'PRG-007 zero capacity'
Assert-That ((Get-ProjectDateForecast @options -RemainingWeight 1 -UnresolvedBlocker).reason -ceq 'blocker_unresolved') 'PRG-007 blocker without date'
Assert-That ((Get-ProjectDateForecast @options -RemainingWeight 9000 -UnitsPerDayLow 1 -UnitsPerDayHigh 2).reason -ceq 'horizon_exceeded') 'PRG-007 bounded date horizon'
Assert-That ((Get-ProjectDateForecast @options -RemainingWeight 0).reason -ceq 'completion_date_unavailable') 'PRG-007 no false completion date'
Assert-That ((Get-ProjectDateForecast @options -RemainingWeight 0 -CompletedAt $options.AsOf).state -ceq 'completed') 'PRG-007 evidenced completion'

$previous = $options + @{RemainingWeight = 8; UnitsPerDayLow = 1; UnitsPerDayHigh = 2}
$current = $options + @{RemainingWeight = 13; UnitsPerDayLow = 1.3; UnitsPerDayHigh = 2.6; DaysOff = @([DateOnly]::new(2026,11,30))}
$change = Compare-ProjectDateForecast -Previous $previous -Current $current -ScopeWeightDelta 5
Assert-That ($change.totalDays.earliest -eq 2 -and $change.totalDays.latest -eq 3 -and
    $change.scopeDays.earliest -eq 5 -and $change.scopeDays.latest -eq 7 -and
    $change.otherDays.earliest -eq -3 -and $change.otherDays.latest -eq -4) 'PRG-007 explains the shift by scope and remaining assumptions'
Assert-That ($previous.RemainingWeight -eq 8) 'PRG-008 preserves the prior inputs'
$withoutScope = Compare-ProjectDateForecast -Previous $previous -Current $current
Assert-That ($withoutScope.totalDays.latest -eq 3 -and $null -eq $withoutScope.scopeDays -and
    $null -eq $withoutScope.otherDays) 'PRG-008 no attribution without confirmed scope delta'
$withoutForecast = Compare-ProjectDateForecast -Previous $previous -Current ($current + @{UnresolvedBlocker = $true})
Assert-That ($withoutForecast.after.reason -ceq 'blocker_unresolved' -and $null -eq $withoutForecast.totalDays) 'PRG-008 no delta without comparable dates'

# T-225 Risk-Weighted + PERT/RCF Estimation
$est = Get-ProjectRiskWeightedEstimate -BaseVolumeHours 100 -RiskScore 2 -UncertaintyScore 3 -BufferPercent 25 -OptimisticHours 120 -LikelyHours 180 -PessimisticHours 300 -ReferenceClassMultiplier 1.1
Assert-That (
    $est.weightedHours -eq 224 -and
    $est.bufferedHours -eq 280 -and
    $est.rcfAdjustedHours -eq 308 -and
    $est.pert.expectedHours -eq 190 -and
    $est.pert.p85Hours -gt $est.pert.p50Hours -and
    $est.pert.p95Hours -gt $est.pert.p85Hours
) 'Get-ProjectRiskWeightedEstimate computes risk/uncertainty, buffer, RCF, and PERT P50/P85/P95'

$estErr = $false
try { $null = Get-ProjectRiskWeightedEstimate -BaseVolumeHours 50 -OptimisticHours 20 } catch { $estErr = ($_.Exception.Message -ceq 'PROJECT_FORECAST_INVALID_INPUT') }
Assert-That $estErr 'Get-ProjectRiskWeightedEstimate rejects partial PERT inputs'

# T-225 DORA-2025/2026 + AI Delivery Signals
$doraEvents = @(
    @{ kind = 'deploy'; leadTimeHours = 4; recoveryHours = 1; failed = $false; isRework = $false },
    @{ kind = 'deploy'; leadTimeHours = 8; recoveryHours = 3; failed = $true;  isRework = $true },
    @{ kind = 'pr'; prLines = 180; generationHours = 2; verificationHours = 1; firstPassClean = $true },
    @{ kind = 'pr'; prLines = 520; generationHours = 2; verificationHours = 3; firstPassClean = $false }
)
$doraAsOf = [DateTimeOffset]::new(2026, 11, 26, 12, 0, 0, [TimeSpan]::Zero)
foreach ($event in $doraEvents) { $event.at = $doraAsOf }
$dora = Get-ProjectDoraAiMetrics -Events $doraEvents -WindowDays 14 -AsOf $doraAsOf
Assert-That (
    $dora.framework -ceq 'DORA-2025-2026+AI' -and
    $dora.throughput.deployCount -eq 2 -and
    $dora.throughput.deploymentFrequencyPerWeek -eq 1 -and
    $dora.throughput.leadTimeMedianHours -eq 6 -and
    $dora.instability.changeFailureRatePct -eq 50 -and
    $dora.instability.deploymentReworkRatePct -eq 50 -and
    $dora.aiSignals.prCount -eq 2 -and
    $dora.aiSignals.oversizedPrCount -eq 1 -and
    $dora.aiSignals.verificationTaxRatio -eq 1 -and
    $dora.aiSignals.aiFirstPassCleanPct -eq 50
) 'Get-ProjectDoraAiMetrics computes 5 DORA metrics including rework rate and AI delivery signals'

$doraEmpty = Get-ProjectDoraAiMetrics -Events @()
Assert-That ($doraEmpty.throughput.deployCount -eq 0 -and $null -eq $doraEmpty.instability.deploymentReworkRatePct) 'Get-ProjectDoraAiMetrics degrades cleanly on empty events'

# T-236: OAR, CALIBRATING (n < 15), two-sided reviewer calibration corridor (60-85%), and pass^k stop rules
$govHealthyEvents = @(
    @{ kind = 'pr'; ownerMinutes = 6; approved = $true; firstPassClean = $true },
    @{ kind = 'pr'; ownerMinutes = 7; approved = $true; firstPassClean = $true },
    @{ kind = 'pr'; ownerMinutes = 8; approved = $false; firstPassClean = $true },
    @{ kind = 'pr'; ownerMinutes = 5; approved = $true; firstPassClean = $true }
)
$govCalibrating = Get-ProjectGovernanceMetrics -Events $govHealthyEvents
Assert-That (
    $govCalibrating.oarMedianMinutes -eq 6.5 -and
    $govCalibrating.oarStatus -ceq 'TARGET' -and
    $govCalibrating.calibrationStatus -ceq 'CALIBRATING' -and
    $govCalibrating.calibrationBadge.Contains('CALIBRATING') -and
    $govCalibrating.corridorStatus -ceq 'HEALTHY_CORRIDOR' -and
    $govCalibrating.passKScore -eq 1 -and
    -not $govCalibrating.stopRequired
) 'Get-ProjectGovernanceMetrics reports TARGET OAR, HEALTHY_CORRIDOR (75%), and CALIBRATING (n<15) badge'

$govAlertEvents = @(1..16 | ForEach-Object { @{ kind = 'pr'; ownerMinutes = 25; approved = $true; firstPassClean = ($_ -le 8) } })
$govAlert = Get-ProjectGovernanceMetrics -Events $govAlertEvents
Assert-That (
    $govAlert.oarStatus -ceq 'ALERT' -and
    $govAlert.calibrationStatus -ceq 'CALIBRATED' -and
    $govAlert.corridorStatus -ceq 'RUBBER_STAMP_RISK' -and
    $govAlert.stopRequired -and
    ($govAlert.stopRulesTriggered -ccontains 'OAR_ABOVE_ALERT') -and
    ($govAlert.stopRulesTriggered -ccontains 'REVIEW_RUBBER_STAMP') -and
    ($govAlert.stopRulesTriggered -ccontains 'PASS_K_BELOW_THRESHOLD')
) 'Get-ProjectGovernanceMetrics triggers stop rules on OAR>20, >95% rubber-stamp review, and low pass^k when calibrated'

$bounded = Get-ProjectRiskWeightedEstimate -BaseVolumeHours 100 -OptimisticHours 1 -LikelyHours 10 -PessimisticHours 10
Assert-That ($bounded.pert.p95Hours -le 10) 'DF-27 PERT P95 stays within the input bounds'
Assert-That ($bounded.pert.approximation -and $bounded.pert.optimisticHours -eq 1 -and
    $bounded.pert.likelyHours -eq 10 -and $bounded.pert.pessimisticHours -eq 10) 'DF-27 PERT records approximation and backtest inputs'

$asOf = [DateTimeOffset]::new(2026, 11, 26, 12, 0, 0, [TimeSpan]::Zero)
$timed = @(
    @{ kind = 'deploy'; at = $asOf.AddDays(-14) }
    @{ kind = 'deploy'; at = $asOf.AddDays(-14).AddTicks(-1) }
    @{ kind = 'deploy'; at = $asOf.AddTicks(1) }
    @{ kind = 'deploy'; at = 'invalid' }
    @{ kind = 'deploy' }
    @{ kind = 'pr'; at = $asOf; firstPassClean = $true }
    @{ kind = 'pr'; at = $asOf; firstPassClean = $false }
    @{ kind = 'pr'; at = $asOf; firstPassClean = 'unknown' }
    @{ kind = 'pr'; at = $asOf }
)
$window = Get-ProjectDoraAiMetrics -Events $timed -WindowDays 14 -AsOf $asOf
Assert-That ($window.throughput.deployCount -eq 1) 'DF-25 timestamp bounds include both endpoints and exclude unknown dates'
Assert-That ($window.aiSignals.aiFirstPassCleanPct -eq 50 -and $window.aiSignals.firstPassClean.numerator -eq 1 -and
    $window.aiSignals.firstPassClean.denominator -eq 2 -and $window.aiSignals.firstPassClean.unknown -eq 2) 'DF-25 first-pass counts use known boolean outcomes'
Assert-That ($window.governance.metrics.passK.n -eq 2) 'DF-26 governance uses the filtered known outcomes'

$uneven = @(1..15 | ForEach-Object { @{ kind = 'pr'; approved = $true } })
$uneven[0].ownerMinutes = 25
$uneven[0].firstPassClean = $false
$governance = Get-ProjectGovernanceMetrics -Events $uneven
Assert-That ($governance.calibrationStatus -ceq 'CALIBRATING' -and
    $governance.metrics.oar.n -eq 1 -and $governance.metrics.oar.eligible -eq 15 -and
    $governance.metrics.review.n -eq 15 -and $governance.metrics.review.calibrationStatus -ceq 'CALIBRATED' -and
    $governance.metrics.passK.calibrationStatus -ceq 'CALIBRATING' -and
    $governance.passKAssumption -ceq 'independent_outcomes' -and
    ($governance.stopRulesTriggered -join ',') -ceq 'REVIEW_RUBBER_STAMP') 'DF-26 stop rules use each metric sample size'

$completedMissingScope = Get-ProjectDateForecast @options -CompletedAt $options.AsOf
Assert-That ($completedMissingScope.state -ceq 'not_assessed' -and $completedMissingScope.reason -ceq 'scope_unavailable') 'V319-VIEWER-01 CompletedAt with null RemainingWeight returns scope_unavailable'

$completedWithRemaining = $false
try {
    $null = Get-ProjectDateForecast @options -RemainingWeight 1 -CompletedAt $options.AsOf
} catch {
    if ($_.Exception.Message -cne 'PROJECT_FORECAST_INVALID_INPUT') { throw }
    $completedWithRemaining = $true
}
Assert-That $completedWithRemaining 'V319-VIEWER-01 CompletedAt with positive RemainingWeight throws PROJECT_FORECAST_INVALID_INPUT'

$pwshForT488 = (Get-Command pwsh -ErrorAction Stop).Source
& $pwshForT488 -NoLogo -NoProfile -File (Join-Path $PSScriptRoot 'df-t488-eval-pilot-checks.ps1')
if ($LASTEXITCODE -ne 0) {
    throw "T-488 eval/pilot checks failed with exit code $LASTEXITCODE"
}
