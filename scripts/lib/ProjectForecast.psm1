#Requires -Version 7.6
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Get-ProjectDateForecast {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][DateOnly]$AsOf,
        [Nullable[decimal]]$RemainingWeight,
        [Nullable[decimal]]$UnitsPerDayLow,
        [Nullable[decimal]]$UnitsPerDayHigh,
        [DayOfWeek[]]$WorkDays = @(),
        [DateOnly[]]$DaysOff = @(),
        [Nullable[DateOnly]]$PlanFinish,
        [Nullable[DateOnly]]$NotBefore,
        [Nullable[DateOnly]]$CompletedAt,
        [switch]$UnresolvedBlocker
    )

    $result = @{
        state = 'not_assessed'
        reason = $null
        method = 'scenario'
        asOf = $AsOf
        planFinish = $PlanFinish
    }

    if (($null -ne $RemainingWeight -and $RemainingWeight -lt 0) -or
        ($null -ne $UnitsPerDayLow -and $UnitsPerDayLow -lt 0) -or
        ($null -ne $UnitsPerDayHigh -and $UnitsPerDayHigh -lt 0) -or
        ($null -ne $UnitsPerDayLow -and $null -ne $UnitsPerDayHigh -and $UnitsPerDayLow -gt $UnitsPerDayHigh) -or
        ($null -ne $CompletedAt -and ($CompletedAt -gt $AsOf -or ($null -ne $RemainingWeight -and $RemainingWeight -ne 0)))) {
        throw 'PROJECT_FORECAST_INVALID_INPUT'
    }

    if ($null -eq $RemainingWeight) { $result.reason = 'scope_unavailable'; return $result }
    if ($RemainingWeight -eq 0) {
        if ($null -eq $CompletedAt) { $result.reason = 'completion_date_unavailable'; return $result }
        $result.state = 'completed'
        $result.completedAt = $CompletedAt
        return $result
    }
    if ($UnresolvedBlocker) { $result.reason = 'blocker_unresolved'; return $result }
    if (!$WorkDays.Count) { $result.reason = 'calendar_unavailable'; return $result }
    if ($null -eq $UnitsPerDayLow -or $null -eq $UnitsPerDayHigh) { $result.reason = 'pace_unavailable'; return $result }
    if ($UnitsPerDayLow -eq 0) { $result.reason = 'capacity_zero'; return $result }

    $horizon = [Math]::Min(3660, [DateOnly]::MaxValue.DayNumber - $AsOf.DayNumber)
    if ($RemainingWeight / [Math]::Max(1, $horizon) -gt $UnitsPerDayLow) {
        $result.reason = 'horizon_exceeded'
        return $result
    }

    $fastDays = [Math]::Ceiling($RemainingWeight / $UnitsPerDayHigh)
    $slowDays = [Math]::Ceiling($RemainingWeight / $UnitsPerDayLow)
    $fastDays = [Math]::Max([decimal]1, $fastDays)
    $slowDays = [Math]::Max([decimal]1, $slowDays)
    $excluded = [Collections.Generic.HashSet[DateOnly]]::new()
    foreach ($date in $DaysOff) { [void]$excluded.Add($date) }
    $count = 0
    $earliest = $null
    $latest = $null
    for ($day = 1; $day -le $horizon; $day++) {
        $date = $AsOf.AddDays($day)
        if ($date.DayOfWeek -cnotin $WorkDays -or $excluded.Contains($date) -or
            ($null -ne $NotBefore -and $date -lt $NotBefore)) { continue }
        $count++
        if ($count -eq $fastDays) { $earliest = $date }
        if ($count -eq $slowDays) { $latest = $date; break }
    }
    if ($null -eq $latest) { $result.reason = 'horizon_exceeded'; return $result }

    $result.state = 'available'
    $result.earliest = $earliest
    $result.latest = $latest
    if ($null -ne $PlanFinish) {
        $result.earliestDeltaDays = $earliest.DayNumber - $PlanFinish.DayNumber
        $result.latestDeltaDays = $latest.DayNumber - $PlanFinish.DayNumber
    }
    $result
}

function Compare-ProjectDateForecast {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][hashtable]$Previous,
        [Parameter(Mandatory)][hashtable]$Current,
        [Nullable[decimal]]$ScopeWeightDelta
    )

    $before = Get-ProjectDateForecast @Previous
    $after = Get-ProjectDateForecast @Current
    $comparison = @{ before = $before; after = $after; totalDays = $null; scopeDays = $null; otherDays = $null }
    if ($before.state -cne 'available' -or $after.state -cne 'available') { return $comparison }

    $comparison.totalDays = @{
        earliest = $after.earliest.DayNumber - $before.earliest.DayNumber
        latest = $after.latest.DayNumber - $before.latest.DayNumber
    }
    if ($null -eq $ScopeWeightDelta) { return $comparison }
    $scopeOnlyInputs = $Previous.Clone()
    $scopeOnlyInputs.RemainingWeight += $ScopeWeightDelta
    if ($scopeOnlyInputs.RemainingWeight -le 0) { return $comparison }

    $scopeOnly = Get-ProjectDateForecast @scopeOnlyInputs
    if ($scopeOnly.state -cne 'available') { return $comparison }
    $comparison.scopeDays = @{
        earliest = $scopeOnly.earliest.DayNumber - $before.earliest.DayNumber
        latest = $scopeOnly.latest.DayNumber - $before.latest.DayNumber
    }
    $comparison.otherDays = @{
        earliest = $after.earliest.DayNumber - $scopeOnly.earliest.DayNumber
        latest = $after.latest.DayNumber - $scopeOnly.latest.DayNumber
    }
    $comparison
}

function Assert-ForecastFiniteNonNegative($Value, [string]$Field) {
    $d = 0.0
    $ok = [double]::TryParse([string]$Value, [Globalization.NumberStyles]::Float, [Globalization.CultureInfo]::InvariantCulture, [ref]$d)
    if (-not $ok -or -not [double]::IsFinite($d) -or $d -lt 0) {
        throw "PROJECT_FORECAST_INVALID_INPUT:$Field"
    }
}

function Get-ForecastMedianValue {
    param([AllowEmptyCollection()][double[]]$Values = @())
    foreach ($v in $Values) { Assert-ForecastFiniteNonNegative -Value $v -Field 'Values' }
    $sorted = @($Values | Sort-Object)
    if ($sorted.Count -eq 0) { return $null }
    $mid = [int][Math]::Floor($sorted.Count / 2)
    if (($sorted.Count % 2) -eq 1) {
        return [Math]::Round([double]$sorted[$mid], 2)
    }
    $avg = [double]$sorted[$mid - 1] + (([double]$sorted[$mid] - [double]$sorted[$mid - 1]) / 2.0)
    if (-not [double]::IsFinite($avg)) { throw 'PROJECT_FORECAST_INVALID_INPUT:Values' }
    return [Math]::Round($avg, 2)
}

function Get-ProjectRiskWeightedEstimate {
    <#
    .SYNOPSIS
    Computes risk- and uncertainty-weighted effort estimates with buffer, Reference Class Forecasting multiplier, and optional 3-point PERT P50/P85/P95.
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][decimal]$BaseVolumeHours,
        [ValidateRange(0, 5)][int]$RiskScore = 2,
        [ValidateRange(0, 5)][int]$UncertaintyScore = 2,
        [ValidateRange(0, 100)][int]$BufferPercent = 25,
        [Nullable[decimal]]$OptimisticHours,
        [Nullable[decimal]]$LikelyHours,
        [Nullable[decimal]]$PessimisticHours,
        [decimal]$ReferenceClassMultiplier = 1.0
    )

    if ($BaseVolumeHours -le 0 -or $ReferenceClassMultiplier -le 0) {
        throw 'PROJECT_FORECAST_INVALID_INPUT'
    }

    $pertSupplied = @($OptimisticHours, $LikelyHours, $PessimisticHours | Where-Object { $null -ne $_ }).Count
    if ($pertSupplied -gt 0 -and $pertSupplied -lt 3) {
        throw 'PROJECT_FORECAST_INVALID_INPUT'
    }

    $pert = $null
    if ($pertSupplied -eq 3) {
        $o = [double]$OptimisticHours
        $m = [double]$LikelyHours
        $p = [double]$PessimisticHours
        if ($o -le 0 -or $o -gt $m -or $m -gt $p) {
            throw 'PROJECT_FORECAST_INVALID_INPUT'
        }
        $expected = ($o + 4.0 * $m + $p) / 6.0
        $sigma = ($p - $o) / 6.0
        $pert = [ordered]@{
            approximation    = $true
            quantileMethod   = 'clamped_normal_approximation'
            optimisticHours  = $o
            likelyHours      = $m
            pessimisticHours = $p
            expectedHours    = [Math]::Round($expected, 2)
            sigmaHours       = [Math]::Round($sigma, 2)
            p50Hours         = [Math]::Clamp([Math]::Round($expected, 2), $o, $p)
            p85Hours         = [Math]::Clamp([Math]::Round($expected + 1.04 * $sigma, 2), $o, $p)
            p95Hours         = [Math]::Clamp([Math]::Round($expected + 1.645 * $sigma, 2), $o, $p)
        }
    }

    $riskMult = 1.0 + ($RiskScore / 5.0)
    $uncertMult = 1.0 + ($UncertaintyScore / 5.0)
    $weighted = [Math]::Round([double]$BaseVolumeHours * $riskMult * $uncertMult, 2)
    $buffered = [Math]::Round($weighted * (1.0 + ($BufferPercent / 100.0)), 2)
    $rcfAdjusted = [Math]::Round($buffered * [double]$ReferenceClassMultiplier, 2)

    return [pscustomobject][ordered]@{
        schemaVersion            = 1
        method                   = 'risk_weighted_pert_rcf'
        baseVolumeHours          = [double]$BaseVolumeHours
        riskScore                = $RiskScore
        uncertaintyScore         = $UncertaintyScore
        bufferPercent            = $BufferPercent
        referenceClassMultiplier = [double]$ReferenceClassMultiplier
        weightedHours            = $weighted
        bufferedHours            = $buffered
        rcfAdjustedHours         = $rcfAdjusted
        pert                     = $pert
    }
}

function Get-ForecastEventValue($Event, [string]$Name) {
    if ($Event -is [Collections.IDictionary]) { return ,$Event[$Name] }
    $property = $Event.PSObject.Properties[$Name]
    if ($null -ne $property) { return ,$property.Value }
}

function Get-ProjectDoraAiMetrics {
    <#
    .SYNOPSIS
    Computes the 5 DORA-2025/2026 metrics (including Deployment Rework Rate) plus AI delivery signals (PR size, verification tax, clean first pass).
    #>
    [CmdletBinding()]
    param(
        [AllowEmptyCollection()][object[]]$Events = @(),
        [ValidateRange(1, 365)][int]$WindowDays = 30,
        [DateTimeOffset]$AsOf = [DateTimeOffset]::UtcNow
    )

    $deployCount = 0
    $leadTimes = [Collections.Generic.List[double]]::new()
    $recoveries = [Collections.Generic.List[double]]::new()
    $failedDeploys = 0
    $reworkDeploys = 0

    $prSizes = [Collections.Generic.List[double]]::new()
    $oversizedPrs = 0
    $genTotal = 0.0
    $verTotal = 0.0
    $aiFirstPassTotal = 0
    $aiFirstPassClean = 0
    $aiFirstPassUnknown = 0
    $asOfUtc = $AsOf.ToUniversalTime()
    $windowLength = [TimeSpan]::FromDays($WindowDays)
    $windowStart = if (($asOfUtc - [DateTimeOffset]::MinValue) -lt $windowLength) {
        [DateTimeOffset]::MinValue
    } else { $asOfUtc - $windowLength }
    $inWindow = [Collections.Generic.List[object]]::new()

    foreach ($ev in $Events) {
        if ($null -eq $ev) { continue }
        $rawAt = Get-ForecastEventValue $ev 'at'
        if ($rawAt -is [DateTimeOffset] -or ($rawAt -is [datetime] -and $rawAt.Kind -ne 'Unspecified')) {
            $at = [DateTimeOffset]$rawAt
        } elseif ($rawAt -is [string] -and $rawAt -cmatch '\A\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,7})?(?:Z|[+-]\d{2}:\d{2})\z') {
            $at = [DateTimeOffset]::MinValue
            if (![DateTimeOffset]::TryParse($rawAt, [Globalization.CultureInfo]::InvariantCulture,
                [Globalization.DateTimeStyles]::None, [ref]$at)) { continue }
        } else { continue }
        if ($at -lt $windowStart -or $at -gt $AsOf) { continue }
        $inWindow.Add($ev)
        $kind = Get-ForecastEventValue $ev 'kind'
        if ($kind -eq 'deploy') {
            $deployCount++
            $lt = Get-ForecastEventValue $ev 'leadTimeHours'
            if ($null -ne $lt) { Assert-ForecastFiniteNonNegative -Value $lt -Field 'leadTimeHours'; $leadTimes.Add([double]$lt) }
            $rec = Get-ForecastEventValue $ev 'recoveryHours'
            if ($null -ne $rec) { Assert-ForecastFiniteNonNegative -Value $rec -Field 'recoveryHours'; $recoveries.Add([double]$rec) }
            if (Get-ForecastEventValue $ev 'failed') { $failedDeploys++ }
            if (Get-ForecastEventValue $ev 'isRework') { $reworkDeploys++ }
        } elseif ($kind -eq 'pr') {
            $lines = Get-ForecastEventValue $ev 'prLines'
            if ($null -ne $lines) {
                Assert-ForecastFiniteNonNegative -Value $lines -Field 'prLines'
                $lines = [double]$lines
                $prSizes.Add($lines)
                if ($lines -gt 400) { $oversizedPrs++ }
            }
            $gh = Get-ForecastEventValue $ev 'generationHours'
            $vh = Get-ForecastEventValue $ev 'verificationHours'
            if ($null -ne $gh) {
                Assert-ForecastFiniteNonNegative -Value $gh -Field 'generationHours'
                $genTotal += [double]$gh
                if (-not [double]::IsFinite($genTotal)) { throw 'PROJECT_FORECAST_INVALID_INPUT:generationHours' }
            }
            if ($null -ne $vh) {
                Assert-ForecastFiniteNonNegative -Value $vh -Field 'verificationHours'
                $verTotal += [double]$vh
                if (-not [double]::IsFinite($verTotal)) { throw 'PROJECT_FORECAST_INVALID_INPUT:verificationHours' }
            }
            $clean = Get-ForecastEventValue $ev 'firstPassClean'
            if ($clean -is [bool]) {
                $aiFirstPassTotal++
                if ($clean) { $aiFirstPassClean++ }
            } else {
                $aiFirstPassUnknown++
            }
        }
    }

    $freqPerWeek = [Math]::Round(($deployCount / [double]$WindowDays) * 7.0, 2)
    $cfrPct = if ($deployCount -gt 0) { [Math]::Round(($failedDeploys / [double]$deployCount) * 100.0, 2) } else { $null }
    $reworkPct = if ($deployCount -gt 0) { [Math]::Round(($reworkDeploys / [double]$deployCount) * 100.0, 2) } else { $null }
    $verTax = if ($genTotal -gt 0) { [Math]::Round($verTotal / $genTotal, 2) } else { $null }
    if ($null -ne $verTax -and -not [double]::IsFinite($verTax)) { throw 'PROJECT_FORECAST_INVALID_INPUT:verificationTaxRatio' }
    $cleanPct = if ($aiFirstPassTotal -gt 0) { [Math]::Round(($aiFirstPassClean / [double]$aiFirstPassTotal) * 100.0, 2) } else { $null }
    $governance = Get-ProjectGovernanceMetrics -Events $inWindow.ToArray()

    return [pscustomobject][ordered]@{
        schemaVersion = 1
        framework     = 'DORA-2025-2026+AI'
        windowDays    = $WindowDays
        windowStart   = $windowStart
        asOf          = $asOfUtc
        throughput    = [ordered]@{
            deployCount                         = $deployCount
            deploymentFrequencyPerWeek          = $freqPerWeek
            leadTimeMedianHours                 = Get-ForecastMedianValue -Values $leadTimes.ToArray()
            failedDeploymentRecoveryMedianHours = Get-ForecastMedianValue -Values $recoveries.ToArray()
        }
        instability   = [ordered]@{
            changeFailureRatePct    = $cfrPct
            deploymentReworkRatePct = $reworkPct
        }
        aiSignals     = [ordered]@{
            prCount             = $prSizes.Count
            medianPrLines       = Get-ForecastMedianValue -Values $prSizes.ToArray()
            oversizedPrCount    = $oversizedPrs
            verificationTaxRatio = $verTax
            aiFirstPassCleanPct = $cleanPct
            firstPassClean      = [ordered]@{
                numerator   = $aiFirstPassClean
                denominator = $aiFirstPassTotal
                unknown     = $aiFirstPassUnknown
            }
        }
        governance    = $governance
    }
}

function Get-ForecastMetricCoverage([int]$Count, [int]$Eligible, [int]$Minimum) {
    [ordered]@{
        n                 = $Count
        eligible          = $Eligible
        coverage          = if ($Eligible) { $Count / [double]$Eligible } else { $null }
        calibrationStatus = if ($Count -lt $Minimum) { 'CALIBRATING' } else { 'CALIBRATED' }
    }
}

function Get-ProjectGovernanceMetrics {
    <#
    .SYNOPSIS
    Computes OAR (Owner Attention Ratio), CALIBRATING (n < 15) badge, two-sided reviewer calibration corridor (60-85%), pass^k, and Stop Rules.
    #>
    [CmdletBinding()]
    param(
        [AllowEmptyCollection()][object[]]$Events = @(),
        [ValidateRange(1, 10)][int]$PassKExponent = 3
    )

    $ownerMinutes = [Collections.Generic.List[double]]::new()
    $eventCount = 0
    $reviewEligible = 0
    $reviewTotal = 0
    $reviewApproved = 0
    $passEligible = 0
    $passSamples = 0
    $passClean = 0

    foreach ($ev in $Events) {
        if ($null -eq $ev) { continue }
        $eventCount++
        $kind = Get-ForecastEventValue $ev 'kind'
        $om = Get-ForecastEventValue $ev 'ownerMinutes'
        if ($null -ne $om) { Assert-ForecastFiniteNonNegative -Value $om -Field 'ownerMinutes'; $ownerMinutes.Add([double]$om) }

        if ($kind -in 'review', 'pr') {
            $reviewEligible++
            $approved = Get-ForecastEventValue $ev 'approved'
            $decision = Get-ForecastEventValue $ev 'reviewDecision'
            if ($approved -is [bool]) {
                $reviewTotal++
                if ($approved) { $reviewApproved++ }
            } elseif ($decision -is [string]) {
                switch ($decision.Trim()) {
                    { $_ -in 'approve', 'approved' } { $reviewTotal++; $reviewApproved++ }
                    { $_ -in 'reject', 'rejected', 'request_changes', 'changes_requested' } { $reviewTotal++ }
                }
            }
        }

        $clean = Get-ForecastEventValue $ev 'firstPassClean'
        if ($kind -eq 'pr' -or $null -ne $clean) {
            $passEligible++
            if ($clean -is [bool]) {
                $passSamples++
                if ($clean) { $passClean++ }
            }
        }
    }
    $oarMedian = Get-ForecastMedianValue -Values $ownerMinutes.ToArray()
    $oarStatus = if ($null -eq $oarMedian) {
        'UNAVAILABLE'
    } elseif ($oarMedian -le 8.0) {
        'TARGET'
    } elseif ($oarMedian -le 20.0) {
        'WATCH'
    } else {
        'ALERT'
    }

    $minimum = 15
    $metrics = [ordered]@{
        oar    = Get-ForecastMetricCoverage $ownerMinutes.Count $eventCount $minimum
        review = Get-ForecastMetricCoverage $reviewTotal $reviewEligible $minimum
        passK  = Get-ForecastMetricCoverage $passSamples $passEligible $minimum
    }
    $sampleSize = [Math]::Min($ownerMinutes.Count, [Math]::Min($reviewTotal, $passSamples))
    $calibrationStatus = if ($sampleSize -lt $minimum) { 'CALIBRATING' } else { 'CALIBRATED' }
    $calibrationBadge = "$calibrationStatus (OAR n=$($metrics.oar.n), review n=$($metrics.review.n), pass^k n=$($metrics.passK.n); minimum $minimum)"

    $approvalPct = if ($reviewTotal -gt 0) { [Math]::Round(($reviewApproved / [double]$reviewTotal) * 100.0, 2) } else { $null }
    $corridorStatus = if ($null -eq $approvalPct) {
        'UNAVAILABLE'
    } elseif ($approvalPct -gt 95.0) {
        'RUBBER_STAMP_RISK'
    } elseif ($approvalPct -lt 30.0) {
        'NOISE_RISK'
    } elseif ($approvalPct -ge 60.0 -and $approvalPct -le 85.0) {
        'HEALTHY_CORRIDOR'
    } else {
        'OUTSIDE_CORRIDOR'
    }

    $firstPassRate = if ($passSamples -gt 0) { $passClean / [double]$passSamples } else { $null }
    $passK = if ($null -ne $firstPassRate) { [Math]::Round([Math]::Pow($firstPassRate, $PassKExponent), 4) } else { $null }

    $stopRules = [Collections.Generic.List[string]]::new()
    if ($metrics.oar.n -ge $minimum -and $oarStatus -ceq 'ALERT') { $stopRules.Add('OAR_ABOVE_ALERT') }
    if ($metrics.review.n -ge $minimum -and $corridorStatus -ceq 'RUBBER_STAMP_RISK') { $stopRules.Add('REVIEW_RUBBER_STAMP') }
    if ($metrics.review.n -ge $minimum -and $corridorStatus -ceq 'NOISE_RISK') { $stopRules.Add('REVIEW_HIGH_NOISE') }
    if ($metrics.passK.n -ge $minimum -and $null -ne $passK -and $passK -lt 0.70) { $stopRules.Add('PASS_K_BELOW_THRESHOLD') }

    return [pscustomobject][ordered]@{
        schemaVersion       = 1
        oarTargetMaxMinutes = 8
        oarAlertAboveMin    = 20
        oarMedianMinutes    = $oarMedian
        oarStatus           = $oarStatus
        sampleSize          = $sampleSize
        calibrationStatus   = $calibrationStatus
        calibrationBadge    = $calibrationBadge
        reviewTotal         = $reviewTotal
        reviewApprovalPct   = $approvalPct
        corridorRangePct    = '60-85%'
        corridorStatus      = $corridorStatus
        passKExponent       = $PassKExponent
        passKScore          = $passK
        passKAssumption     = 'independent_outcomes'
        metrics             = $metrics
        stopRulesTriggered  = @($stopRules)
        stopRequired        = ($stopRules.Count -gt 0)
    }
}

Export-ModuleMember -Function Get-ProjectDateForecast, Compare-ProjectDateForecast, Get-ProjectRiskWeightedEstimate, Get-ProjectDoraAiMetrics, Get-ProjectGovernanceMetrics
