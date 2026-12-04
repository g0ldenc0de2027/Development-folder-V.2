Set-StrictMode -Version Latest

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
        ($null -ne $CompletedAt -and ($CompletedAt -gt $AsOf -or $RemainingWeight -ne 0))) {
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

function Get-ForecastMedianValue {
    param([AllowEmptyCollection()][double[]]$Values = @())
    $sorted = @($Values | Sort-Object)
    if ($sorted.Count -eq 0) { return $null }
    $mid = [int][Math]::Floor($sorted.Count / 2)
    if (($sorted.Count % 2) -eq 1) {
        return [Math]::Round([double]$sorted[$mid], 2)
    }
    return [Math]::Round(([double]$sorted[$mid - 1] + [double]$sorted[$mid]) / 2.0, 2)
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
        $expected = [Math]::Round(($o + 4.0 * $m + $p) / 6.0, 2)
        $sigma = [Math]::Round(($p - $o) / 6.0, 2)
        $pert = [ordered]@{
            expectedHours = $expected
            sigmaHours    = $sigma
            p50Hours      = $expected
            p85Hours      = [Math]::Round($expected + 1.04 * $sigma, 2)
            p95Hours      = [Math]::Round($expected + 1.645 * $sigma, 2)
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

function Get-ProjectDoraAiMetrics {
    <#
    .SYNOPSIS
    Computes the 5 DORA-2025/2026 metrics (including Deployment Rework Rate) plus AI delivery signals (PR size, verification tax, clean first pass).
    #>
    [CmdletBinding()]
    param(
        [AllowEmptyCollection()][object[]]$Events = @(),
        [ValidateRange(1, 365)][int]$WindowDays = 30
    )

    $deploys = [Collections.Generic.List[object]]::new()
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

    foreach ($ev in @($Events)) {
        if ($null -eq $ev) { continue }
        $kind = if ($ev -is [Collections.IDictionary] -and $ev.Contains('kind')) {
            [string]$ev['kind']
        } elseif ($ev.PSObject.Properties['kind']) {
            [string]$ev.kind
        } else { '' }

        $getNum = {
            param([string]$Prop)
            if ($ev -is [Collections.IDictionary] -and $ev.Contains($Prop) -and $null -ne $ev[$Prop]) { return [double]$ev[$Prop] }
            if ($ev.PSObject.Properties[$Prop] -and $null -ne $ev.$Prop) { return [double]$ev.$Prop }
            return $null
        }
        $getBool = {
            param([string]$Prop)
            if ($ev -is [Collections.IDictionary] -and $ev.Contains($Prop) -and $null -ne $ev[$Prop]) { return [bool]$ev[$Prop] }
            if ($ev.PSObject.Properties[$Prop] -and $null -ne $ev.$Prop) { return [bool]$ev.$Prop }
            return $false
        }

        if ($kind -eq 'deploy') {
            $deploys.Add($ev)
            $lt = & $getNum 'leadTimeHours'
            if ($null -ne $lt) { $leadTimes.Add($lt) }
            $rec = & $getNum 'recoveryHours'
            if ($null -ne $rec) { $recoveries.Add($rec) }
            if (& $getBool 'failed') { $failedDeploys++ }
            if (& $getBool 'isRework') { $reworkDeploys++ }
        } elseif ($kind -eq 'pr') {
            $lines = & $getNum 'prLines'
            if ($null -ne $lines) {
                $prSizes.Add($lines)
                if ($lines -gt 400) { $oversizedPrs++ }
            }
            $gh = & $getNum 'generationHours'
            $vh = & $getNum 'verificationHours'
            if ($null -ne $gh) { $genTotal += $gh }
            if ($null -ne $vh) { $verTotal += $vh }
            $aiFirstPassTotal++
            if (& $getBool 'firstPassClean') { $aiFirstPassClean++ }
        }
    }

    $depCount = $deploys.Count
    $freqPerWeek = [Math]::Round(($depCount / [double]$WindowDays) * 7.0, 2)
    $cfrPct = if ($depCount -gt 0) { [Math]::Round(($failedDeploys / [double]$depCount) * 100.0, 2) } else { $null }
    $reworkPct = if ($depCount -gt 0) { [Math]::Round(($reworkDeploys / [double]$depCount) * 100.0, 2) } else { $null }
    $verTax = if ($genTotal -gt 0) { [Math]::Round($verTotal / $genTotal, 2) } else { $null }
    $cleanPct = if ($aiFirstPassTotal -gt 0) { [Math]::Round(($aiFirstPassClean / [double]$aiFirstPassTotal) * 100.0, 2) } else { $null }

    return [pscustomobject][ordered]@{
        schemaVersion = 1
        framework     = 'DORA-2025-2026+AI'
        windowDays    = $WindowDays
        throughput    = [ordered]@{
            deployCount                         = $depCount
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
        }
    }
}

Export-ModuleMember -Function Get-ProjectDateForecast, Compare-ProjectDateForecast, Get-ProjectRiskWeightedEstimate, Get-ProjectDoraAiMetrics
