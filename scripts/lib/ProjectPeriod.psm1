Set-StrictMode -Version Latest

function Get-ProjectPeriod {
    param(
        [Parameter(Mandatory)][TimeZoneInfo]$TimeZone,
        [Parameter(Mandatory)][DateTimeOffset]$SnapshotAt,
        [ValidateSet(1, 3, 7, 30)][int]$Days = 1,
        [Nullable[DateOnly]]$From,
        [Nullable[DateOnly]]$Through,
        [Nullable[int]]$Hours,
        [ValidateSet('day', 'hour')][string]$Granularity = 'day'
    )

    $today = [DateOnly]::FromDateTime([TimeZoneInfo]::ConvertTime($SnapshotAt, $TimeZone).DateTime)
    if ($null -ne $Hours) {
        if ($Hours -notin @(1, 3, 12, 24, 48)) { throw 'PROJECT_PERIOD_INVALID_HOURS' }
        if ($null -ne $From -or $null -ne $Through -or $PSBoundParameters.ContainsKey('Days')) {
            throw 'PROJECT_PERIOD_MIXED_FILTERS'
        }
        $end = $SnapshotAt.ToUniversalTime()
        $start = $end.AddHours(-$Hours)
        $From = [DateOnly]::FromDateTime([TimeZoneInfo]::ConvertTime($start, $TimeZone).DateTime)
        $Through = [DateOnly]::FromDateTime([TimeZoneInfo]::ConvertTime($end, $TimeZone).DateTime)
    } else {
        if (($null -eq $From) -ne ($null -eq $Through)) { throw 'PROJECT_PERIOD_NEEDS_BOTH_DATES' }
        if ($null -eq $From) {
            $From = $today.AddDays(1 - $Days)
            $Through = $today
        }
        if ($From -gt $Through -or $Through -gt $today) { throw 'PROJECT_PERIOD_INVALID_RANGE' }
        $start = ConvertTo-ProjectDayBoundary $From $TimeZone
        $end = if ($Through -eq $today) { $SnapshotAt.ToUniversalTime() }
               else { ConvertTo-ProjectDayBoundary $Through.AddDays(1) $TimeZone }
    }
    [pscustomobject]@{
        From = $From
        Through = $Through
        StartUtc = $start
        EndUtc = $end
        SnapshotAt = $SnapshotAt.ToUniversalTime()
        TimeZone = $TimeZone.Id
        Granularity = $Granularity
        Hours = $Hours
    }
}

function ConvertTo-ProjectDayBoundary([DateOnly]$Date, [TimeZoneInfo]$TimeZone) {
    $local = $Date.ToDateTime([TimeOnly]::MinValue)
    # В некоторых часовых поясах смещение меняется в полночь.
    while ($TimeZone.IsInvalidTime($local)) { $local = $local.AddMinutes(1) }
    $offset = if ($TimeZone.IsAmbiguousTime($local)) {
        $TimeZone.GetAmbiguousTimeOffsets($local) | Sort-Object -Descending | Select-Object -First 1
    } else { $TimeZone.GetUtcOffset($local) }
    [DateTimeOffset]::new($local, $offset).ToUniversalTime()
}

function Get-ProjectPeriodEvents {
    param(
        [Parameter(Mandatory)][string]$ProjectId,
        [Parameter(Mandatory)]$Period,
        [Parameter(Mandatory)][AllowEmptyCollection()][object[]]$Events
    )

    $knownTypes = @('started', 'reported', 'reviewed', 'merged', 'added', 'accepted', 'acceptance_revoked')
    $unique = [Collections.Generic.Dictionary[string,object]]::new([StringComparer]::Ordinal)
    $counted = [Collections.Generic.Dictionary[string,object]]::new([StringComparer]::Ordinal)
    foreach ($event in $Events) {
        if ($event.ProjectId -cne $ProjectId) { continue }
        $property = $event.PSObject.Properties['ItemId']
        $itemId = if ($null -ne $property) { $property.Value }
        if ($null -ne $itemId -and ($itemId -isnot [string] -or
            $itemId -cnotmatch '\A[A-Za-z0-9][A-Za-z0-9._-]{0,63}\z' -or
            $event.Type -cnotin 'accepted', 'acceptance_revoked')) {
            throw 'PROJECT_HISTORY_INVALID_EVENT'
        }
        $eventIdPattern = if ($null -ne $itemId) { '\A[A-Za-z0-9][A-Za-z0-9._-]{0,63}\z' }
                          else { '\A[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}\z' }
        if ($event.SourceId -cnotmatch '\A[a-z0-9][a-z0-9_-]{0,63}\z' -or
            $event.EventId -cnotmatch $eventIdPattern -or
            $event.TaskId -cnotmatch '\AT-[0-9]{3,}\z' -or
            $event.Type -cnotin $knownTypes -or $event.At -isnot [DateTimeOffset]) {
            throw 'PROJECT_HISTORY_INVALID_EVENT'
        }
        $key = $event.SourceId + '/' + $event.EventId
        $row = [pscustomobject]@{
            SourceId = $event.SourceId
            EventId = $event.EventId
            TaskId = $event.TaskId
            ItemId = $itemId
            OutcomeKey = if ($null -ne $itemId) { "item/$itemId" } else { "task/$($event.TaskId)" }
            Type = $event.Type
            At = $event.At.ToUniversalTime()
        }
        if ($unique.ContainsKey($key)) {
            $previous = $unique[$key]
            if ($previous.TaskId -cne $row.TaskId -or $previous.Type -cne $row.Type -or $previous.ItemId -cne $row.ItemId -or $previous.At -ne $row.At) {
                throw 'PROJECT_HISTORY_CONFLICTING_EVENT'
            }
            continue
        }
        $unique.Add($key, $row)
        if ($row.At -ge $Period.EndUtc -or $row.Type -cnotin 'accepted', 'acceptance_revoked') { continue }
        $previous = $counted[$row.OutcomeKey]
        if (!$previous -or $row.At -gt $previous.At -or
            ($row.At -eq $previous.At -and (
                ($row.Type -ceq 'acceptance_revoked' -and $previous.Type -cne 'acceptance_revoked') -or
                ($row.Type -ceq $previous.Type -and [StringComparer]::Ordinal.Compare($key, ($previous.SourceId + '/' + $previous.EventId)) -lt 0)))) {
            $counted[$row.OutcomeKey] = $row
        }
    }

    $zone = [TimeZoneInfo]::FindSystemTimeZoneById($Period.TimeZone)
    $visible = @(foreach ($row in $unique.Values) {
        if ($row.At -ge $Period.StartUtc -and $row.At -lt $Period.EndUtc) { $row }
    })
    $rows = @(foreach ($row in ($visible | Sort-Object At, SourceId, EventId -CaseSensitive)) {
        $last = $counted[$row.OutcomeKey]
        $included = $row.Type -cne 'accepted' -or ($last.SourceId -ceq $row.SourceId -and $last.EventId -ceq $row.EventId)
        $localTime = [TimeZoneInfo]::ConvertTime($row.At, $zone)
        $view = [pscustomobject]@{
            sourceId = $row.SourceId
            eventId = $row.EventId
            taskId = $row.TaskId
            type = $row.Type
            at = $row.At
            day = $localTime.ToString('yyyy-MM-dd', [Globalization.CultureInfo]::InvariantCulture)
            hour = $localTime.ToString('yyyy-MM-ddTHH', [Globalization.CultureInfo]::InvariantCulture)
            counted = $included
        }
        if ($null -ne $row.ItemId) { $view | Add-Member -NotePropertyName itemId -NotePropertyValue $row.ItemId }
        $view
    })
    $totals = [ordered]@{}
    foreach ($type in $knownTypes) { $totals[$type] = 0 }
    $days = [ordered]@{}
    $hours = [ordered]@{}
    foreach ($row in $rows) {
        if (!$row.counted) { continue }
        $totals[$row.type]++
        if (!$days.Contains($row.day)) { $days[$row.day] = [ordered]@{} }
        if (!$days[$row.day].Contains($row.type)) { $days[$row.day][$row.type] = 0 }
        $days[$row.day][$row.type]++
        if (!$hours.Contains($row.hour)) { $hours[$row.hour] = [ordered]@{} }
        if (!$hours[$row.hour].Contains($row.type)) { $hours[$row.hour][$row.type] = 0 }
        $hours[$row.hour][$row.type]++
    }
    [pscustomobject]@{
        projectId = $ProjectId
        totals = $totals
        days = $days
        hours = $hours
        events = $rows
    }
}

function Read-ProjectHistory {
    param([Parameter(Mandatory)][string]$Path, [Parameter(Mandatory)][string]$ProjectId)

    $share = [IO.FileShare]::Read -bor [IO.FileShare]::Delete
    $stream = [IO.File]::Open($Path, [IO.FileMode]::Open, [IO.FileAccess]::Read, $share)
    try {
        if ($stream.Length -gt 4MB) { throw 'PROJECT_HISTORY_TOO_LARGE' }
        $bytes = [byte[]]::new([int]$stream.Length)
        $stream.ReadExactly($bytes)
        if ($stream.ReadByte() -ne -1) { throw 'PROJECT_HISTORY_CHANGED' }
    } finally {
        $stream.Dispose()
    }

    $encoding = [Text.UTF8Encoding]::new($false, $true)
    $json = $encoding.GetString($bytes).TrimStart([char]0xFEFF)
    $options = [Text.Json.JsonDocumentOptions]::new()
    $options.AllowDuplicateProperties = $false
    $document = [Text.Json.JsonDocument]::Parse($json, $options)
    $document.Dispose()
    $data = ConvertFrom-Json -InputObject $json -AsHashtable -DateKind String -NoEnumerate
    if ($data -isnot [Collections.IDictionary] -or
        ($data['schemaVersion'] -isnot [int] -and $data['schemaVersion'] -isnot [long]) -or
        $data['schemaVersion'] -ne 1 -or
        $data['projectId'] -cne $ProjectId -or $data['events'] -isnot [array]) {
        throw 'PROJECT_HISTORY_INVALID_DOCUMENT'
    }
    $knownTypes = @('started', 'reported', 'reviewed', 'merged', 'added', 'accepted', 'acceptance_revoked')
    $events = @(foreach ($item in $data['events']) {
        if ($item -isnot [Collections.IDictionary]) { throw 'PROJECT_HISTORY_INVALID_EVENT' }
        $time = $item['at']
        $at = [DateTimeOffset]::MinValue
        if ($time -isnot [string] -or $time -cnotmatch '\A\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,7})?(?:Z|[+-]\d{2}:\d{2})\z' -or
            ![DateTimeOffset]::TryParse($time, [Globalization.CultureInfo]::InvariantCulture,
                [Globalization.DateTimeStyles]::None, [ref]$at)) { throw 'PROJECT_HISTORY_INVALID_TIMESTAMP' }
        foreach ($field in 'sourceId', 'eventId', 'taskId', 'type') {
            if ($item[$field] -isnot [string]) { throw 'PROJECT_HISTORY_INVALID_EVENT' }
        }
        if ($item['sourceId'] -cnotmatch '\A[a-z0-9][a-z0-9_-]{0,63}\z' -or
            $item['eventId'] -cnotmatch '\A[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}\z' -or
            $item['taskId'] -cnotmatch '\AT-[0-9]{3,}\z' -or
            $item['type'] -cnotin $knownTypes) {
            throw 'PROJECT_HISTORY_INVALID_EVENT'
        }
        [pscustomobject]@{
            ProjectId = $ProjectId
            SourceId = $item['sourceId']
            EventId = $item['eventId']
            TaskId = $item['taskId']
            Type = $item['type']
            At = $at.ToUniversalTime()
        }
    })
    $coverage = $data['coverage']
    if ($null -eq $coverage) { $coverage = @() }
    if ($coverage -isnot [array]) { throw 'PROJECT_HISTORY_INVALID_COVERAGE' }
    foreach ($interval in $coverage) {
        if ($interval -isnot [Collections.IDictionary] -or $interval['type'] -isnot [string] -or $interval['type'] -cnotin $knownTypes) {
            throw 'PROJECT_HISTORY_INVALID_COVERAGE'
        }
        $bounds = @(foreach ($key in 'from', 'until') {
            $boundText = $interval[$key]
            $boundAt = [DateTimeOffset]::MinValue
            if ($boundText -isnot [string] -or $boundText -cnotmatch '\A\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,7})?(?:Z|[+-]\d{2}:\d{2})\z' -or
                ![DateTimeOffset]::TryParse($boundText, [Globalization.CultureInfo]::InvariantCulture,
                    [Globalization.DateTimeStyles]::None, [ref]$boundAt)) {
                throw 'PROJECT_HISTORY_INVALID_COVERAGE'
            }
            $boundAt.ToUniversalTime()
        })
        if ($bounds[0] -ge $bounds[1]) { throw 'PROJECT_HISTORY_INVALID_COVERAGE' }
    }
    @{ events = $events; coverage = $coverage }
}

function Get-ProjectHistoryCoverage($Period, [object[]]$Coverage, [string[]]$Types) {
    $intervals = @{}
    foreach ($type in $Types) { $intervals[$type] = [Collections.Generic.List[object]]::new() }
    foreach ($item in $Coverage) {
        if ($item -isnot [Collections.IDictionary] -or $item['type'] -cnotin $Types) {
            throw 'PROJECT_HISTORY_INVALID_COVERAGE'
        }
        $dates = @(foreach ($key in 'from', 'until') {
            $value = $item[$key]
            $at = [DateTimeOffset]::MinValue
            if ($value -isnot [string] -or $value -cnotmatch '\A\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,7})?(?:Z|[+-]\d{2}:\d{2})\z' -or
                ![DateTimeOffset]::TryParse($value, [Globalization.CultureInfo]::InvariantCulture,
                    [Globalization.DateTimeStyles]::None, [ref]$at)) { throw 'PROJECT_HISTORY_INVALID_COVERAGE' }
            $at.ToUniversalTime()
        })
        if ($dates[0] -ge $dates[1]) { throw 'PROJECT_HISTORY_INVALID_COVERAGE' }
        $intervals[$item['type']].Add(@{ start = $dates[0]; end = $dates[1] })
    }
    $result = [ordered]@{}
    foreach ($type in $Types) {
        $cursor = $Period.StartUtc
        $gaps = @(foreach ($interval in ($intervals[$type] | Sort-Object { $_.start })) {
            if ($interval.end -le $cursor) { continue }
            if ($interval.start -ge $Period.EndUtc) { break }
            if ($interval.start -gt $cursor) { @{ from = $cursor; until = $interval.start } }
            $cursor = $interval.end
        }
        if ($cursor -lt $Period.EndUtc) { @{ from = $cursor; until = $Period.EndUtc } })
        $result[$type] = @{ complete = $gaps.Count -eq 0; gaps = $gaps }
    }
    # Итог действующих приёмок зависит и от полноты истории отзывов.
    if ($result.Contains('accepted') -and $result.Contains('acceptance_revoked')) {
        $acceptanceGaps = @(foreach ($type in 'accepted', 'acceptance_revoked') {
            foreach ($gap in $result[$type].gaps) {
                @{ from = $gap.from; until = $gap.until; eventType = $type }
            }
        })
        $result['accepted'] = @{ complete = $acceptanceGaps.Count -eq 0; gaps = $acceptanceGaps }
    }
    $result
}

Export-ModuleMember -Function Get-ProjectPeriod, Get-ProjectPeriodEvents, Read-ProjectHistory, Get-ProjectHistoryCoverage
