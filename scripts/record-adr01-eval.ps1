#Requires -Version 7.6
[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidateSet('status', 'record')][string]$Action,
    [string]$BaselinePath = '',
    [ValidatePattern('^[A-Za-z0-9._-]{1,64}$')][string]$TaskRef = '',
    [ValidateRange(0.0, 1.0)][double]$SubstrateScore = 0.0,
    [double]$TokenDeltaPct = 0.0,
    [ValidateRange(-100000, 100000)][int]$WallSecondsSaved = 0,
    [string]$Note = '',
    [switch]$Json
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$utf8 = [Text.UTF8Encoding]::new($false, $true)
$script:numericTypes = @([byte], [int16], [int32], [int64], [single], [double], [decimal])

if ([string]::IsNullOrWhiteSpace($BaselinePath)) {
    $base = if ($env:LOCALAPPDATA) { $env:LOCALAPPDATA } else { [Environment]::GetFolderPath('LocalApplicationData') }
    $BaselinePath = Join-Path $base 'DF-Studio\adr01-live-eval.json'
}
$resolvedPath = [IO.Path]::GetFullPath($BaselinePath)

function ConvertTo-FiniteDouble([object]$Value, [string]$ErrorCode) {
    if ($null -eq $Value -or $Value -is [bool]) { throw $ErrorCode }
    $ok = $false
    foreach ($t in $script:numericTypes) {
        if ($Value -is $t) { $ok = $true; break }
    }
    if (-not $ok) { throw $ErrorCode }
    $d = [double]$Value
    if (-not [double]::IsFinite($d)) { throw $ErrorCode }
    return $d
}

function Read-Adr01Samples([string]$Path) {
    $list = [Collections.Generic.List[object]]::new()
    if ([IO.File]::Exists($Path)) {
        $existing = [IO.File]::ReadAllText($Path, $utf8).TrimStart([char]0xFEFF) | ConvertFrom-Json -AsHashtable -DateKind String -NoEnumerate
        if ($existing -isnot [Collections.IDictionary]) {
            throw 'ADR01_INVALID_BASELINE_JSON'
        }
        if ($existing.Contains('samples') -and $null -ne $existing['samples']) {
            if ($existing['samples'] -isnot [Collections.IList]) {
                throw 'ADR01_INVALID_BASELINE_JSON'
            }
            foreach ($s in $existing['samples']) {
                if ($s -isnot [Collections.IDictionary] -or -not $s.Contains('substrateScore')) {
                    throw 'ADR01_INVALID_SAMPLE'
                }
                $sv = ConvertTo-FiniteDouble $s['substrateScore'] 'ADR01_INVALID_SUBSTRATE_SCORE'
                if ($sv -lt 0.0 -or $sv -gt 1.0) {
                    throw 'ADR01_INVALID_SUBSTRATE_SCORE'
                }
                $list.Add($s)
            }
        }
    }
    return ,$list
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
    $tokSum = 0.0
    $tokCount = 0
    $wallSum = 0.0
    $wallCount = 0
    foreach ($item in $List) {
        if ($item -is [Collections.IDictionary]) {
            if ($item.Contains('tokenDeltaPct') -and $null -ne $item['tokenDeltaPct']) {
                $tv = ConvertTo-FiniteDouble $item['tokenDeltaPct'] 'ADR01_INVALID_TOKEN_DELTA'
                $tokSum += $tv
                $tokCount++
            }
            if ($item.Contains('wallSecondsSaved') -and $null -ne $item['wallSecondsSaved']) {
                $wv = ConvertTo-FiniteDouble $item['wallSecondsSaved'] 'ADR01_INVALID_WALL_SECONDS_SAVED'
                $wallSum += $wv
                $wallCount++
            }
        }
    }
    $meanTok = if ($tokCount -gt 0) { [math]::Round(($tokSum / $tokCount), 2) } else { $null }
    $meanWall = if ($wallCount -gt 0) { [math]::Round(($wallSum / $wallCount), 2) } else { $null }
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
        meanTokenDeltaPct   = $meanTok
        meanWallSecondsSaved = $meanWall
    }
}

function Clear-StaleAdr01Lock([string]$LockPath) {
    try {
        if (-not [IO.File]::Exists($LockPath)) { return }
        $age = ([DateTimeOffset]::UtcNow - [IO.File]::GetLastWriteTimeUtc($LockPath)).TotalSeconds
        if ($age -le 30) { return }
        $raw = [IO.File]::ReadAllText($LockPath, $utf8) | ConvertFrom-Json
        $ownerPid = $raw.pid
        $ownerToken = $raw.token
        if ($null -eq $ownerPid -or [string]::IsNullOrWhiteSpace([string]$ownerToken)) { return }
        $proc = Get-Process -Id ([int]$ownerPid) -ErrorAction SilentlyContinue
        if ($null -ne $proc) { return }
        $again = [IO.File]::ReadAllText($LockPath, $utf8) | ConvertFrom-Json
        if ($again.token -ceq $ownerToken) {
            Remove-Item -LiteralPath $LockPath -Force -ErrorAction Stop
        }
    } catch { }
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
    $dir = Split-Path -Parent $resolvedPath
    if (-not [IO.Directory]::Exists($dir)) {
        [void][IO.Directory]::CreateDirectory($dir)
    }
    $lockPath = "$resolvedPath.lock"
    $lockToken = [guid]::NewGuid().ToString('N')
    $fs = $null
    $sw = [Diagnostics.Stopwatch]::StartNew()
    while ($true) {
        try {
            $fs = [IO.FileStream]::new($lockPath, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
            break
        } catch [IO.IOException] {
            Clear-StaleAdr01Lock $lockPath
        } catch [UnauthorizedAccessException] {
            Clear-StaleAdr01Lock $lockPath
        }
        if ($sw.Elapsed.TotalSeconds -ge 10) {
            throw 'ADR01_LOCK_TIMEOUT'
        }
        Start-Sleep -Milliseconds (Get-Random -Minimum 25 -Maximum 101)
    }
    $tmp = $null
    try {
        $lockBytes = $utf8.GetBytes((@{ pid = $PID; token = $lockToken; createdAtUtc = [DateTimeOffset]::UtcNow.ToString('o') } | ConvertTo-Json -Compress))
        $fs.Write($lockBytes, 0, $lockBytes.Length)
        $fs.Flush()
        $fs.Dispose()
        $fs = $null

        $samples = Read-Adr01Samples $resolvedPath
        if (@($samples | Where-Object { [string]$_['taskRef'] -ieq $TaskRef }).Count -gt 0) {
            throw "ADR01_DUPLICATE_TASK_REF:$TaskRef"
        }
        $cleanNote = ($Note -replace '[\x00-\x1F\x7F\u202A-\u202E\u2066-\u2069]', '').Trim()
        $samples.Add([ordered]@{
            taskRef          = $TaskRef
            substrateScore   = [math]::Round($SubstrateScore, 4)
            tokenDeltaPct    = [math]::Round($TokenDeltaPct, 2)
            wallSecondsSaved = $WallSecondsSaved
            synthetic        = $false
            provenance       = 'adr01-cli'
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
        $tmp = "$resolvedPath.$([guid]::NewGuid().ToString('N')).tmp"
        [IO.File]::WriteAllText($tmp, (($doc | ConvertTo-Json -Depth 6) -replace "`r`n", "`n") + "`n", $utf8)
        [IO.File]::Move($tmp, $resolvedPath, $true)
    } finally {
        if ($null -ne $fs) { $fs.Dispose() }
        try {
            if ([IO.File]::Exists($lockPath)) {
                $cur = [IO.File]::ReadAllText($lockPath, $utf8) | ConvertFrom-Json
                if ($null -ne $cur -and $cur.token -ceq $lockToken) {
                    Remove-Item -LiteralPath $lockPath -Force -ErrorAction SilentlyContinue
                }
            }
        } catch { }
        if ($null -ne $tmp -and [IO.File]::Exists($tmp)) {
            Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue
        }
    }
} else {
    $samples = Read-Adr01Samples $resolvedPath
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
