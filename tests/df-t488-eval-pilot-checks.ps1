#Requires -Version 7.6
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$repoRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$utf8 = [Text.UTF8Encoding]::new($false, $true)
$tmpDir = [IO.Path]::Combine([IO.Path]::GetTempPath(), "df-t488-$([guid]::NewGuid().ToString('N'))")
[void][IO.Directory]::CreateDirectory($tmpDir)

$passed = 0
$failed = 0

function Assert-Check([bool]$Condition, [string]$Name) {
    if ($Condition) {
        $script:passed++
        Write-Output "PASS: $Name"
    } else {
        $script:failed++
        Write-Output "FAIL: $Name"
    }
}

function Invoke-Audit([string]$Name, [scriptblock]$Body) {
    try {
        & $Body
    } catch {
        Assert-Check $false "$Name unexpected error: $($_.Exception.Message)"
    }
}

function New-ProcStartInfo([string]$FilePath, [string[]]$Arguments) {
    $psi = [Diagnostics.ProcessStartInfo]::new()
    $psi.FileName = $FilePath
    $psi.UseShellExecute = $false
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.CreateNoWindow = $true
    foreach ($arg in $Arguments) {
        [void]$psi.ArgumentList.Add($arg)
    }
    return $psi
}

function Invoke-CapturedProcess([string]$FilePath, [string[]]$Arguments) {
    $psi = New-ProcStartInfo -FilePath $FilePath -Arguments $Arguments
    $proc = [Diagnostics.Process]::Start($psi)
    $outTask = $proc.StandardOutput.ReadToEndAsync()
    $errTask = $proc.StandardError.ReadToEndAsync()
    $proc.WaitForExit()
    $result = [pscustomobject]@{
        ExitCode = $proc.ExitCode
        StdOut   = $outTask.GetAwaiter().GetResult()
        StdErr   = $errTask.GetAwaiter().GetResult()
    }
    $proc.Dispose()
    return $result
}

function Start-ParallelProcess([string]$FilePath, [string[]]$Arguments) {
    $psi = New-ProcStartInfo -FilePath $FilePath -Arguments $Arguments
    $proc = [Diagnostics.Process]::Start($psi)
    return [pscustomobject]@{
        Process = $proc
        OutTask = $proc.StandardOutput.ReadToEndAsync()
        ErrTask = $proc.StandardError.ReadToEndAsync()
    }
}

function Complete-ParallelProcess($Entry) {
    $Entry.Process.WaitForExit()
    $result = [pscustomobject]@{
        ExitCode = $Entry.Process.ExitCode
        StdOut   = $Entry.OutTask.GetAwaiter().GetResult()
        StdErr   = $Entry.ErrTask.GetAwaiter().GetResult()
    }
    $Entry.Process.Dispose()
    return $result
}

function Get-ProcessText($Result) {
    return ([string]$Result.StdOut) + "`n" + ([string]$Result.StdErr)
}

function ConvertTo-JsonObject([string]$Text) {
    if ([string]::IsNullOrWhiteSpace($Text)) { return $null }
    try {
        return ($Text.TrimStart([char]0xFEFF) | ConvertFrom-Json -AsHashtable)
    } catch {
        return $null
    }
}

function Read-JsonDocument([string]$Path) {
    if (-not [IO.File]::Exists($Path)) { return $null }
    return ConvertTo-JsonObject -Text ([IO.File]::ReadAllText($Path, $utf8))
}

function Write-JsonDocument([string]$Path, [object]$Document) {
    $json = ($Document | ConvertTo-Json -Depth 10) -replace "`r`n", "`n"
    [IO.File]::WriteAllText($Path, $json + "`n", $utf8)
    return $Path
}

function Get-JsonValue($Object, [string]$Key) {
    if ($null -eq $Object) { return $null }
    if ($Object -is [Collections.IDictionary] -and $Object.Contains($Key)) {
        return $Object[$Key]
    }
    return $null
}

function New-EvalSample([string]$TaskRef, [bool]$Synthetic, [object]$SubstrateScore, [bool]$IncludeRecordedAtUtc = $true) {
    $sample = [ordered]@{
        taskRef        = $TaskRef
        synthetic      = $Synthetic
        substrateScore = $SubstrateScore
    }
    if ($IncludeRecordedAtUtc) {
        $sample['recordedAtUtc'] = '2026-12-22T00:00:00.0000000Z'
    }
    return $sample
}

$pwshExe = (Get-Command pwsh -ErrorAction Stop | Select-Object -First 1).Source
$nodeExe = (Get-Command node -ErrorAction Stop | Select-Object -First 1).Source

try {
    Invoke-Audit 'E01' {
        $verifyScript = Join-Path $repoRoot 'scripts/verify-v2-readiness.ps1'

        $r = Invoke-CapturedProcess -FilePath $pwshExe -Arguments @('-NoLogo', '-NoProfile', '-File', $verifyScript, '-Json')
        $doc = ConvertTo-JsonObject -Text $r.StdOut
        Assert-Check ($r.ExitCode -eq 0) 'E01.1 default invocation exit 0'
        Assert-Check ($null -ne $doc) 'E01.1 default invocation emits JSON'
        Assert-Check ((Get-JsonValue $doc 'status') -ceq 'pass') 'E01.1 default status pass'
        Assert-Check ((Get-JsonValue (Get-JsonValue $doc 'adr01') 'autonomyEligible') -eq $false) 'E01.1 default autonomyEligible false'
        Assert-Check ((Get-JsonValue (Get-JsonValue $doc 'v2Extensions') 'cloudHsmReleaseSigning') -ceq 'DRAFT / NOT READY') 'E01.1 default cloudHsmReleaseSigning DRAFT / NOT READY'

        $samples = [Collections.Generic.List[object]]::new()
        for ($i = 0; $i -lt 30; $i++) {
            $samples.Add((New-EvalSample -TaskRef 'T-DUP' -Synthetic $true -SubstrateScore $true))
        }
        $b = Write-JsonDocument -Path (Join-Path $tmpDir 'e01-synthetic.json') -Document ([ordered]@{ schemaVersion = 1; samples = @($samples) })
        $r = Invoke-CapturedProcess -FilePath $pwshExe -Arguments @('-NoLogo', '-NoProfile', '-File', $verifyScript, '-BaselinePath', $b, '-Json')
        $adr01 = Get-JsonValue (ConvertTo-JsonObject -Text $r.StdOut) 'adr01'
        Assert-Check ($r.ExitCode -eq 0) 'E01.2 synthetic-only baseline exit 0'
        Assert-Check ((Get-JsonValue $adr01 'syntheticExcludedCount') -eq 30) 'E01.2 syntheticExcludedCount 30'
        Assert-Check ((Get-JsonValue $adr01 'realSampleSize') -eq 0) 'E01.2 realSampleSize 0'
        Assert-Check ((Get-JsonValue $adr01 'status') -ceq 'CALIBRATING') 'E01.2 status CALIBRATING'
        Assert-Check ((Get-JsonValue $adr01 'autonomyEligible') -eq $false) 'E01.2 autonomyEligible false'
        Assert-Check ((Get-JsonValue $adr01 'status') -cne 'READY_FOR_OWNER_REVIEW' -and (Get-JsonValue $adr01 'decision') -cne 'ELIGIBLE_FOR_REVIEW') 'E01.2 not READY_FOR_OWNER_REVIEW'

        $samples = [Collections.Generic.List[object]]::new()
        for ($i = 0; $i -lt 30; $i++) {
            $samples.Add((New-EvalSample -TaskRef "T-BOOL-$i" -Synthetic $false -SubstrateScore $true))
        }
        $b = Write-JsonDocument -Path (Join-Path $tmpDir 'e01-bool-substrate.json') -Document ([ordered]@{ schemaVersion = 1; samples = @($samples) })
        $r = Invoke-CapturedProcess -FilePath $pwshExe -Arguments @('-NoLogo', '-NoProfile', '-File', $verifyScript, '-BaselinePath', $b, '-Json')
        Assert-Check ($r.ExitCode -ne 0) 'E01.3 boolean substrateScore rejected'
        Assert-Check ((Get-ProcessText $r).Contains('V2_READINESS_INVALID_SUBSTRATE_SCORE')) 'E01.3 error code V2_READINESS_INVALID_SUBSTRATE_SCORE'

        $samples = [Collections.Generic.List[object]]::new()
        for ($i = 0; $i -lt 30; $i++) {
            $samples.Add((New-EvalSample -TaskRef 'T-DUPNUM' -Synthetic $false -SubstrateScore 0.9))
        }
        $b = Write-JsonDocument -Path (Join-Path $tmpDir 'e01-dup-ref.json') -Document ([ordered]@{ schemaVersion = 1; samples = @($samples) })
        $r = Invoke-CapturedProcess -FilePath $pwshExe -Arguments @('-NoLogo', '-NoProfile', '-File', $verifyScript, '-BaselinePath', $b, '-Json')
        $adr01 = Get-JsonValue (ConvertTo-JsonObject -Text $r.StdOut) 'adr01'
        Assert-Check ($r.ExitCode -eq 0) 'E01.4 duplicate-only baseline exit 0'
        Assert-Check ((Get-JsonValue $adr01 'realSampleSize') -eq 1) 'E01.4 realSampleSize 1'
        Assert-Check ((Get-JsonValue $adr01 'duplicateTaskRefCount') -eq 29) 'E01.4 duplicateTaskRefCount 29'
        Assert-Check ((Get-JsonValue $adr01 'status') -ceq 'CALIBRATING') 'E01.4 status CALIBRATING'
        Assert-Check ((Get-JsonValue $adr01 'status') -cne 'READY_FOR_OWNER_REVIEW') 'E01.4 not READY_FOR_OWNER_REVIEW'

        $samples = [Collections.Generic.List[object]]::new()
        for ($i = 0; $i -lt 30; $i++) {
            $samples.Add((New-EvalSample -TaskRef "T-U-$i" -Synthetic $false -SubstrateScore 0.9))
        }
        $samples.Add((New-EvalSample -TaskRef 'T-U-0' -Synthetic $false -SubstrateScore 0.9))
        $b = Write-JsonDocument -Path (Join-Path $tmpDir 'e01-one-dup.json') -Document ([ordered]@{ schemaVersion = 1; samples = @($samples) })
        $r = Invoke-CapturedProcess -FilePath $pwshExe -Arguments @('-NoLogo', '-NoProfile', '-File', $verifyScript, '-BaselinePath', $b, '-Json')
        $adr01 = Get-JsonValue (ConvertTo-JsonObject -Text $r.StdOut) 'adr01'
        Assert-Check ((Get-JsonValue $adr01 'status') -ceq 'INSUFFICIENT_FOR_AUTONOMY') 'E01.5 status INSUFFICIENT_FOR_AUTONOMY'
        Assert-Check ((Get-JsonValue $adr01 'decision') -ceq 'HOLD_DUPLICATE_TASK_REFS') 'E01.5 decision HOLD_DUPLICATE_TASK_REFS'

        $samples = [Collections.Generic.List[object]]::new()
        for ($i = 0; $i -lt 30; $i++) {
            $samples.Add((New-EvalSample -TaskRef "T-NP-$i" -Synthetic $false -SubstrateScore 0.9 -IncludeRecordedAtUtc $false))
        }
        $b = Write-JsonDocument -Path (Join-Path $tmpDir 'e01-no-provenance.json') -Document ([ordered]@{ schemaVersion = 1; samples = @($samples) })
        $r = Invoke-CapturedProcess -FilePath $pwshExe -Arguments @('-NoLogo', '-NoProfile', '-File', $verifyScript, '-BaselinePath', $b, '-Json')
        $adr01 = Get-JsonValue (ConvertTo-JsonObject -Text $r.StdOut) 'adr01'
        Assert-Check ((Get-JsonValue $adr01 'status') -ceq 'INSUFFICIENT_FOR_AUTONOMY') 'E01.6 status INSUFFICIENT_FOR_AUTONOMY'
        Assert-Check ((Get-JsonValue $adr01 'decision') -ceq 'HOLD_MISSING_PROVENANCE') 'E01.6 decision HOLD_MISSING_PROVENANCE'

        $samples = [Collections.Generic.List[object]]::new()
        for ($i = 0; $i -lt 30; $i++) {
            $samples.Add((New-EvalSample -TaskRef "T-R-$i" -Synthetic $false -SubstrateScore 0.85))
        }
        $b = Write-JsonDocument -Path (Join-Path $tmpDir 'e01-ready.json') -Document ([ordered]@{ schemaVersion = 1; samples = @($samples) })
        $r = Invoke-CapturedProcess -FilePath $pwshExe -Arguments @('-NoLogo', '-NoProfile', '-File', $verifyScript, '-BaselinePath', $b, '-Json')
        $adr01 = Get-JsonValue (ConvertTo-JsonObject -Text $r.StdOut) 'adr01'
        Assert-Check ((Get-JsonValue $adr01 'status') -ceq 'READY_FOR_OWNER_REVIEW') 'E01.7 status READY_FOR_OWNER_REVIEW'
        Assert-Check ((Get-JsonValue $adr01 'decision') -ceq 'ELIGIBLE_FOR_REVIEW') 'E01.7 decision ELIGIBLE_FOR_REVIEW'
        Assert-Check ((Get-JsonValue $adr01 'autonomyEligible') -eq $false) 'E01.7 autonomyEligible false'
    }

    Invoke-Audit 'E02' {
        $pairedEval = Join-Path $repoRoot 'orchestrator/src/eval/paired-context-eval.mjs'
        $pairedTest = Join-Path $repoRoot 'orchestrator/test/paired-context-eval.test.mjs'

        $r = Invoke-CapturedProcess -FilePath $nodeExe -Arguments @('--test', $pairedTest)
        Assert-Check ($r.ExitCode -eq 0) 'E02 node --test paired-context-eval.test.mjs exit 0'

        $js = @'
import { pathToFileURL } from 'node:url';
const mod = await import(pathToFileURL(process.argv[2]).href);
const { evaluatePairedContextRuns } = mod;
const runs = Array.from({ length: 30 }, (_, i) => ({
  id: `run-${i + 1}`,
  taskId: `T-${i + 1}`,
  synthetic: false,
  baseline: {
    passed: false,
    constraintsTotal: 4,
    constraintsKept: 4,
    costUsd: 1,
    humanReworkMinutes: 0,
  },
  candidate: {
    passed: false,
    constraintsTotal: 4,
    constraintsKept: 4,
    costUsd: 100,
    humanReworkMinutes: 600,
    ...(i === 0 ? { substrateScore: 0.95 } : {}),
  },
}));
const res = evaluatePairedContextRuns(runs);
console.log(JSON.stringify({
  status: res.status,
  decision: res.decision,
  autonomyEligible: res.autonomyEligible,
  substrateScoredCount: res.substrateScoredCount,
  costDeltaUsd: res.costDeltaUsd,
  humanReworkDeltaMinutes: res.humanReworkDeltaMinutes,
  candidatePassRate: res.candidatePassRate,
}));
'@
        $jsPath = Join-Path $tmpDir 'e02-audit.mjs'
        [IO.File]::WriteAllText($jsPath, $js, $utf8)
        $r = Invoke-CapturedProcess -FilePath $nodeExe -Arguments @($jsPath, $pairedEval)
        $res = ConvertTo-JsonObject -Text $r.StdOut
        Assert-Check ($r.ExitCode -eq 0) 'E02 audit-case inline node exit 0'
        Assert-Check ($null -ne $res) 'E02 audit-case emits JSON'
        Assert-Check ((Get-JsonValue $res 'status') -cne 'ELIGIBLE_FOR_AUTONOMY') 'E02 audit status not ELIGIBLE_FOR_AUTONOMY'
        Assert-Check ((Get-JsonValue $res 'decision') -cne 'PROMOTE_CANDIDATE') 'E02 audit decision not PROMOTE_CANDIDATE'
        Assert-Check ((Get-JsonValue $res 'autonomyEligible') -eq $false) 'E02 audit autonomyEligible false'
        Assert-Check ((Get-JsonValue $res 'substrateScoredCount') -eq 1) 'E02 audit substrateScoredCount 1'
        Assert-Check ((Get-JsonValue $res 'costDeltaUsd') -eq 2970) 'E02 audit costDeltaUsd 2970'
        Assert-Check ((Get-JsonValue $res 'humanReworkDeltaMinutes') -eq 18000) 'E02 audit rework delta 18000'
        Assert-Check ((Get-JsonValue $res 'candidatePassRate') -eq 0) 'E02 audit candidatePassRate 0'
    }

    Invoke-Audit 'E03' {
        $recordScript = Join-Path $repoRoot 'scripts/record-adr01-eval.ps1'
        $base = Join-Path $tmpDir 'e03-record.json'

        $r = Invoke-CapturedProcess -FilePath $pwshExe -Arguments @('-NoLogo', '-NoProfile', '-File', $recordScript, '-Action', 'record', '-BaselinePath', $base, '-TaskRef', 'NEG-1', '-SubstrateScore', '0.85', '-TokenDeltaPct', '-12.5', '-WallSecondsSaved', '-42', '-Json')
        Assert-Check ($r.ExitCode -eq 0) 'E03 negative wall/token record exit 0'
        $doc = Read-JsonDocument -Path $base
        $samples = @(Get-JsonValue $doc 'samples')
        $first = if ($samples.Count -gt 0) { $samples[0] } else { $null }
        Assert-Check ((Get-JsonValue $first 'synthetic') -eq $false) 'E03 saved sample synthetic false'
        Assert-Check ((Get-JsonValue $first 'provenance') -ceq 'adr01-cli') 'E03 saved sample provenance adr01-cli'
        Assert-Check ((Get-JsonValue $first 'wallSecondsSaved') -eq -42) 'E03 saved sample wallSecondsSaved -42'
        Assert-Check ((Get-JsonValue (Get-JsonValue $doc 'liveEval') 'meanWallSecondsSaved') -eq -42) 'E03 liveEval.meanWallSecondsSaved -42'

        $r = Invoke-CapturedProcess -FilePath $pwshExe -Arguments @('-NoLogo', '-NoProfile', '-File', $recordScript, '-Action', 'record', '-BaselinePath', $base, '-TaskRef', 'NEG-1', '-SubstrateScore', '0.85', '-TokenDeltaPct', '-1', '-WallSecondsSaved', '5', '-Json')
        Assert-Check ($r.ExitCode -ne 0) 'E03 duplicate taskRef rejected'
        Assert-Check ((Get-ProcessText $r).Contains('ADR01_DUPLICATE_TASK_REF')) 'E03 duplicate error code ADR01_DUPLICATE_TASK_REF'

        $parBaseline = Join-Path $tmpDir 'e03-parallel.json'
        $entries = @()
        for ($i = 1; $i -le 6; $i++) {
            $procArgs = @('-NoLogo', '-NoProfile', '-File', $recordScript, '-Action', 'record', '-BaselinePath', $parBaseline, '-TaskRef', "PAR-$i", '-SubstrateScore', '0.88', '-TokenDeltaPct', '1', '-WallSecondsSaved', '5', '-Json')
            $entries += Start-ParallelProcess -FilePath $pwshExe -Arguments $procArgs
        }
        $allZero = $true
        foreach ($entry in $entries) {
            $res = Complete-ParallelProcess -Entry $entry
            if ($res.ExitCode -ne 0) { $allZero = $false }
        }
        Assert-Check $allZero 'E03 six parallel recorders all exit 0'
        $doc = Read-JsonDocument -Path $parBaseline
        $samples = @(Get-JsonValue $doc 'samples')
        $refs = @($samples | ForEach-Object { [string](Get-JsonValue $_ 'taskRef') })
        $uniqueRefs = @($refs | Select-Object -Unique)
        Assert-Check ($samples.Count -eq 6) 'E03 parallel baseline has exactly 6 samples'
        Assert-Check ($uniqueRefs.Count -eq 6) 'E03 parallel baseline has exactly 6 unique taskRefs'

        $boolBaseline = Join-Path $tmpDir 'e03-bool-existing.json'
        Write-JsonDocument -Path $boolBaseline -Document ([ordered]@{
            schemaVersion = 1
            samples       = @([ordered]@{ taskRef = 'BOOL-1'; synthetic = $false; substrateScore = $true; recordedAtUtc = '2026-12-22T00:00:00.0000000Z' })
        })
        $r = Invoke-CapturedProcess -FilePath $pwshExe -Arguments @('-NoLogo', '-NoProfile', '-File', $recordScript, '-Action', 'status', '-BaselinePath', $boolBaseline, '-Json')
        Assert-Check ($r.ExitCode -ne 0) 'E03 boolean substrateScore in existing baseline rejected'
        Assert-Check ((Get-ProcessText $r).Contains('ADR01_INVALID_SUBSTRATE_SCORE')) 'E03 error code ADR01_INVALID_SUBSTRATE_SCORE'
    }

    Invoke-Audit 'E04' {
        $m1Script = Join-Path $repoRoot 'scripts/m1-pilot-log.mjs'

        $log = Join-Path $tmpDir 'e04-balanced.json'
        $entries = @()
        for ($i = 1; $i -le 6; $i++) {
            $order = if ($i -le 3) { 'manual-first' } else { 'm1-first' }
            $procArgs = @($m1Script, 'record', '--log-path', $log, '--order', $order, '--dropped', '0', '--manual-sec', '100', '--m1-sec', '50')
            $entries += Start-ParallelProcess -FilePath $nodeExe -Arguments $procArgs
        }
        $allZero = $true
        foreach ($entry in $entries) {
            $res = Complete-ParallelProcess -Entry $entry
            if ($res.ExitCode -ne 0) { $allZero = $false }
        }
        Assert-Check $allZero 'E04 six parallel m1 recorders all exit 0'
        $doc = Read-JsonDocument -Path $log
        $pairs = @(Get-JsonValue $doc 'pairs')
        $summary = Get-JsonValue $doc 'summary'
        Assert-Check ($pairs.Count -eq 6) 'E04 balanced log has exactly 6 pairs'
        Assert-Check ((Get-JsonValue $summary 'counterbalanced') -eq $true) 'E04 summary.counterbalanced true'
        Assert-Check ((Get-JsonValue $summary 'status') -ceq 'ACCEPTED') 'E04 summary.status ACCEPTED'

        $log2 = Join-Path $tmpDir 'e04-imbalanced.json'
        for ($i = 1; $i -le 6; $i++) {
            $r = Invoke-CapturedProcess -FilePath $nodeExe -Arguments @($m1Script, 'record', '--log-path', $log2, '--order', 'manual-first', '--dropped', '0', '--manual-sec', '100', '--m1-sec', '50')
            if ($r.ExitCode -ne 0) {
                Assert-Check $false "E04 imbalanced pair $i failed to record"
                break
            }
        }
        $doc = Read-JsonDocument -Path $log2
        $summary = Get-JsonValue $doc 'summary'
        Assert-Check ((Get-JsonValue $summary 'counterbalanced') -eq $false) 'E04 imbalanced counterbalanced false'
        Assert-Check ((Get-JsonValue $summary 'status') -ceq 'IMBALANCED_ORDER') 'E04 imbalanced status IMBALANCED_ORDER'
    }

    Invoke-Audit 'E05' {
        $m1Script = Join-Path $repoRoot 'scripts/m1-pilot-log.mjs'

        $log = Join-Path $tmpDir 'e05-null-dropped.json'
        $r = Invoke-CapturedProcess -FilePath $nodeExe -Arguments @($m1Script, 'record', '--log-path', $log, '--order', 'manual-first', '--manual-sec', '100', '--m1-sec', '50')
        Assert-Check ($r.ExitCode -eq 0) 'E05 record without --dropped exit 0'
        $doc = Read-JsonDocument -Path $log
        $pairs = @(Get-JsonValue $doc 'pairs')
        Assert-Check ($pairs.Count -eq 1) 'E05 null-dropped log has 1 pair'
        $first = if ($pairs.Count -gt 0) { $pairs[0] } else { $null }
        $hasDropped = ($null -ne $first -and $first -is [Collections.IDictionary] -and $first.Contains('droppedItems'))
        $droppedValue = if ($hasDropped) { $first['droppedItems'] } else { 'MISSING' }
        Assert-Check ($hasDropped -and $null -eq $droppedValue) 'E05 omitted --dropped stores droppedItems null (not 0)'

        $log2 = Join-Path $tmpDir 'e05-unknown-dropped.json'
        for ($i = 1; $i -le 6; $i++) {
            $order = if ($i -le 3) { 'manual-first' } else { 'm1-first' }
            $procArgs = @($m1Script, 'record', '--log-path', $log2, '--order', $order, '--manual-sec', '100', '--m1-sec', '50')
            if ($i -ne 2) { $procArgs += @('--dropped', '0') }
            $r = Invoke-CapturedProcess -FilePath $nodeExe -Arguments $procArgs
            if ($r.ExitCode -ne 0) {
                Assert-Check $false "E05 unknown-dropped pair $i failed to record"
                break
            }
        }
        $doc = Read-JsonDocument -Path $log2
        $summary = Get-JsonValue $doc 'summary'
        Assert-Check (@(Get-JsonValue $doc 'pairs').Count -eq 6) 'E05 unknown-dropped log has exactly 6 pairs'
        Assert-Check ((Get-JsonValue $summary 'hasUnknownDropped') -eq $true) 'E05 summary.hasUnknownDropped true'
        Assert-Check ((Get-JsonValue $summary 'unknownDroppedPairs') -eq 1) 'E05 summary.unknownDroppedPairs 1'
        Assert-Check ((Get-JsonValue $summary 'status') -ceq 'INCOMPLETE_DROPPED_DATA') 'E05 summary.status INCOMPLETE_DROPPED_DATA'

        $corruptCases = @('{broken', '{}', '{"pairs":"bad"}')
        for ($i = 0; $i -lt $corruptCases.Count; $i++) {
            $p = Join-Path $tmpDir "e05-corrupt-$($i + 1).json"
            [IO.File]::WriteAllText($p, $corruptCases[$i], $utf8)
            $r = Invoke-CapturedProcess -FilePath $nodeExe -Arguments @($m1Script, 'status', '--log-path', $p)
            $text = Get-ProcessText $r
            Assert-Check ($r.ExitCode -ne 0) "E05 corrupt case $($i + 1) exits non-zero"
            Assert-Check ($text.Contains('M1_CORRUPT_LOG_FILE')) "E05 corrupt case $($i + 1) error code M1_CORRUPT_LOG_FILE"
        }

        $r = Invoke-CapturedProcess -FilePath $nodeExe -Arguments @($m1Script, 'record', '--order', 'manual-first', '--manual-sec', '--m1-sec', '50')
        $text = Get-ProcessText $r
        Assert-Check ($r.ExitCode -ne 0) 'E05 missing flag value exits non-zero'
        Assert-Check ($text.Contains('M1_MISSING_FLAG_VALUE')) 'E05 missing flag value error code M1_MISSING_FLAG_VALUE'
    }
} finally {
    if ([IO.Directory]::Exists($tmpDir)) {
        try {
            [IO.Directory]::Delete($tmpDir, $true)
        } catch {
            $script:failed++
            Write-Output "FAIL: cleanup failed for $tmpDir - $($_.Exception.Message)"
        }
    }
}

Write-Output "SUMMARY: total=$($passed+$failed) pass=$passed fail=$failed"
if ($failed -gt 0) { exit 1 }
