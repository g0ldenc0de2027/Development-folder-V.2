#Requires -Version 7.6
[CmdletBinding()]
param([string]$TempRoot = [IO.Path]::GetTempPath())

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

function Start-RegressionViewer([string]$ScriptPath, [string]$Registry) {
    $rng = [Random]::new()
    for ($attempt = 0; $attempt -lt 15; $attempt++) {
        $candidate = $rng.Next(20000, 60000)
        $port = 0
        try {
            $probe = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, $candidate)
            try {
                $probe.Start()
                $port = $probe.LocalEndpoint.Port
            } finally { $probe.Stop() }
        } catch {
            $probe0 = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 0)
            try {
                $probe0.Start()
                $port = $probe0.LocalEndpoint.Port
            } finally { $probe0.Stop() }
        }
        $info = [Diagnostics.ProcessStartInfo]::new((Get-Process -Id $PID).Path)
        $info.UseShellExecute = $false
        $info.CreateNoWindow = $true
        $info.RedirectStandardOutput = $true
        $info.RedirectStandardError = $true
        foreach ($arg in @('-NoLogo', '-NoProfile', '-File', $ScriptPath, '-RegistryPath', $Registry, '-Port', "$port")) {
            $info.ArgumentList.Add($arg)
        }
        $child = [Diagnostics.Process]::Start($info)
        $ready = $false
        try {
            $errors = $child.StandardError.ReadToEndAsync()
            $line = $child.StandardOutput.ReadLineAsync()
            if (!$line.Wait(15000)) { throw 'Viewer startup timed out' }
            if ($line.Result) {
                $ready = $true
                return @{ process = $child; url = $line.Result }
            }
            if (!$errors.Wait(5000)) { throw 'Viewer error stream did not close' }
            if ($errors.Result -notmatch 'PROJECT_VIEWER_PORT_IN_USE') {
                throw "Viewer startup failed: $($errors.Result)"
            }
            Start-Sleep -Milliseconds $rng.Next(50, 151)
        } finally {
            if (!$ready) {
                if (!$child.HasExited) { $child.Kill($true); $child.WaitForExit() }
                $child.Dispose()
            }
        }
    }
    throw 'Viewer could not bind a port after 15 attempts'
}

$parent = [IO.Path]::GetFullPath($TempRoot)
$root = Join-Path $parent ('project-fx-' + [guid]::NewGuid().ToString('N'))
[void][IO.Directory]::CreateDirectory($root)
$process = $null
try {
    $module = Import-Module (Join-Path $PSScriptRoot '../scripts/lib/ProjectCbrFx.psm1') -PassThru
    $typeFixture = Join-Path $root 'cache-types.json'
    $today = [DateOnly]::FromDateTime([DateTime]::UtcNow)
    $sample = '{"schemaVersion":VERSION,"source":"cbr","ratePerUsd":RATE,"effectiveDate":"2026-01-01","fetchedAtUtc":"2026-01-01T00:00:00.0000000+00:00"}'
    foreach ($version in 'true', '"1"', '1.0', '[1]') {
        [IO.File]::WriteAllText($typeFixture, $sample.Replace('VERSION', $version).Replace('RATE', '80'))
        if ($null -ne (& $module { param($Path, $Today) Read-CbrCache $Path $Today } $typeFixture $today)) {
            throw "T-154 cache accepted schemaVersion $version"
        }
    }
    foreach ($rate in 'true', '"80"', '[80]', 'null', '0', '-1') {
        [IO.File]::WriteAllText($typeFixture, $sample.Replace('VERSION', '1').Replace('RATE', $rate))
        if ($null -ne (& $module { param($Path, $Today) Read-CbrCache $Path $Today } $typeFixture $today)) {
            throw "T-154 cache accepted ratePerUsd $rate"
        }
    }
    [IO.File]::WriteAllText($typeFixture, $sample.Replace('VERSION', '1').Replace('RATE', '80.25'))
    $typedCache = & $module { param($Path, $Today) Read-CbrCache $Path $Today } $typeFixture $today
    if ($typedCache.ratePerUsd -ne [decimal]80.25) { throw 'T-154 cache rejected a decimal rate' }

    $server = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 0)
    $server.Start()
    $address = "http://127.0.0.1:$($server.LocalEndpoint.Port)/"
    $date = [DateTimeOffset]::UtcNow.ToOffset([TimeSpan]::FromHours(3)).ToString('dd.MM.yyyy', [Globalization.CultureInfo]::InvariantCulture)
    $slowHold = [Threading.ManualResetEventSlim]::new($false)
    $publisher = [PowerShell]::Create()
    $null = $publisher.AddScript({
        param($Listener, $Date, $Hold)
        foreach ($slow in @($false, $true, $false)) {
            $socket = $Listener.AcceptTcpClient()
            try {
                $stream = $socket.GetStream()
                $buffer = [byte[]]::new(2048)
                $null = $stream.Read($buffer, 0, $buffer.Length)
                $xml = "<ValCurs Date='$Date'><Valute><CharCode>USD</CharCode><Nominal>10</Nominal><Value>800,0000</Value></Valute></ValCurs>"
                $body = [Text.Encoding]::ASCII.GetBytes($xml)
                $header = [Text.Encoding]::ASCII.GetBytes("HTTP/1.1 200 OK`r`nContent-Length: $($body.Length)`r`nConnection: close`r`n`r`n")
                $stream.Write($header, 0, $header.Length)
                $stream.Write($body, 0, $(if ($slow) { 1 } else { $body.Length }))
                $stream.Flush()
                if ($slow) { $null = $Hold.Wait(8000) }
            } finally { $socket.Dispose() }
        }
    }).AddArgument($server).AddArgument($date).AddArgument($slowHold)
    try {
        $publish = $publisher.BeginInvoke()
        & $module { param($Address) $script:CbrEndpoint = $Address } $address
        $cache = Join-Path $root 'actual-provider-cache.json'
        $first = Update-CbrUsdRateSnapshot -Path $cache -CancellationToken ([Threading.CancellationToken]::None)
        if ($first.state -cne 'current' -or $first.snapshot.ratePerUsd -ne 80) { throw 'PRG-014 valid provider response did not populate cache' }
        $hash = (Get-FileHash -LiteralPath $cache).Hash
        $watch = [Diagnostics.Stopwatch]::StartNew()
        $bodyTimedOut = $false
        try {
            $null = & $module { param($Address) Get-CbrResponse ([uri]$Address) ([Threading.CancellationToken]::None) 750 } $address
        } catch {
            $exception = $_.Exception
            while ($exception) {
                if ($exception -is [OperationCanceledException]) { $bodyTimedOut = $true; break }
                $exception = $exception.InnerException
            }
        } finally {
            $slowHold.Set()
        }
        if (!$bodyTimedOut -or $watch.Elapsed.TotalSeconds -ge 6) { throw 'PRG-014 deadline did not cover body cleanly' }

        $deleteShare = [IO.FileShare]::Read -bor [IO.FileShare]::Delete
        $openReader = [IO.File]::Open($cache, [IO.FileMode]::Open, [IO.FileAccess]::Read, $deleteShare)
        try {
            $concurrent = Update-CbrUsdRateSnapshot -Path $cache -CancellationToken ([Threading.CancellationToken]::None)
            if ($concurrent.state -cne 'current' -or $concurrent.snapshot.ratePerUsd -ne 80) {
                throw 'V319-VIEWER-01 concurrent atomic replace failed under delete-sharing reader'
            }
        } finally {
            $openReader.Dispose()
        }
        $hash = (Get-FileHash -LiteralPath $cache).Hash

        $junctionParent = Join-Path $parent ('project-fx-junction-' + [guid]::NewGuid().ToString('N'))
        [void](New-Item -ItemType Junction -Path $junctionParent -Target $root)
        try {
            $junctionCache = Join-Path $junctionParent 'actual-provider-cache.json'
            if ($null -ne (& $module { param($Path, $Today) Read-CbrCache $Path $Today } $junctionCache $today)) {
                throw 'V319-VIEWER-01 Read-CbrCache accepted reparse point ancestor'
            }
            $rejectedReparse = $false
            try {
                $null = Update-CbrUsdRateSnapshot -Path $junctionCache -CancellationToken ([Threading.CancellationToken]::None)
            } catch {
                if ($_.Exception.Message -cne 'CBR_FX_REPARSE_POINT') { throw }
                $rejectedReparse = $true
            }
            if (!$rejectedReparse) { throw 'V319-VIEWER-01 Update-CbrUsdRateSnapshot accepted reparse point ancestor' }
        } finally {
            if (Test-Path -LiteralPath $junctionParent) { [IO.Directory]::Delete($junctionParent) }
        }

        $cancelled = [Threading.CancellationToken]::new($true)
        $stale = Update-CbrUsdRateSnapshot -Path $cache -CancellationToken $cancelled
        $empty = Update-CbrUsdRateSnapshot -Path (Join-Path $root 'absent-cache.json') -CancellationToken $cancelled
        if ($stale.state -cne 'stale' -or $stale.snapshot.ratePerUsd -ne 80 -or
            $empty.state -cne 'unavailable' -or (Get-FileHash -LiteralPath $cache).Hash -cne $hash) {
            throw 'PRG-014 provider altered cache after cancellation'
        }
        $warm = Read-CbrUsdRateCache -Path $cache
        $warmMissing = Read-CbrUsdRateCache -Path (Join-Path $root 'absent-cache.json')
        if ($null -eq $warm -or $warm.state -cne 'stale' -or $warm.snapshot.ratePerUsd -ne 80 -or $null -ne $warmMissing) {
            throw 'A30-P1-13 Read-CbrUsdRateCache did not return stale cache or null when missing'
        }
        'PASS: PRG-014 real transport limits body time, enforces reparse-chain, replaces atomically under delete-share and preserves cache'
    } finally {
        $slowHold.Set()
        $server.Stop()
        $publisher.Stop()
        $publisher.Dispose()
        $slowHold.Dispose()
    }
    $scripts = Join-Path $root 'scripts'
    $lib = Join-Path $scripts 'lib'
    [void][IO.Directory]::CreateDirectory($lib)
    [void][IO.Directory]::CreateDirectory((Join-Path $root 'project/tasks'))
    $source = Join-Path $PSScriptRoot '../scripts'
    foreach ($name in 'project-viewer.ps1', 'project-viewer.html') {
        [IO.File]::Copy((Join-Path $source $name), (Join-Path $scripts $name))
    }
    foreach ($name in 'ProjectPeriod', 'ProjectProgress', 'ProjectRemainingWork', 'ProjectForecast', 'ProjectCost', 'ViewerStudioStatus') {
        [IO.File]::Copy((Join-Path $source "lib/$name.psm1"), (Join-Path $lib "$name.psm1"))
    }
    $fixture = @"
function Update-CbrUsdRateSnapshot {
    param([string]`$Path, [Threading.CancellationToken]`$CancellationToken)
    while (![IO.File]::Exists("`$Path.ready")) {
        if (`$CancellationToken.WaitHandle.WaitOne(20)) { return @{state='unavailable'} }
    }
    @{state='current'; snapshot=@{ratePerUsd=[decimal]80;effectiveDate='2026-11-27'}}
}
"@
    [IO.File]::WriteAllText((Join-Path $lib 'ProjectCbrFx.psm1'), $fixture)
    $registry = Join-Path $root 'registry.json'
    $cost = @{
        schemaVersion=1; asOf='2026-11-27'; scopeVersion='v1'; exchangeRateMode='cbr'
        planHours=@(50,50,50); planAiRub=@(5000,5000,5000); planAiUsd=@(0,0,0); planRubPerUsd=100
        remainingHours=@(50,50,50); remainingAiRub=@(5000,5000,5000); remainingAiUsd=@(0,0,0)
        confirmedLaborRub=0; confirmedAiRub=0; confirmedAiUsd=0
    }
    $manual = $cost.Clone()
    $manual.rubPerUsd = 125
    $config = @{projects=@(
        @{id='automatic';name='Automatic';roots=@('project');cost=$cost}
        @{id='manual';name='Manual';roots=@('project');cost=$manual}
    )}
    [IO.File]::WriteAllText($registry, ($config | ConvertTo-Json -Depth 8))
    $viewer = Start-RegressionViewer (Join-Path $scripts 'project-viewer.ps1') $registry
    $process = $viewer.process
    $url = $viewer.url
    $projects = Invoke-RestMethod ($url + 'summary') -TimeoutSec 4
    $auto = $projects | Where-Object id -CEQ 'automatic'
    if (!$auto.snapshotAt -or $auto.stale) { throw 'DF-29 initial project snapshot should be fresh while FX is pending' }
    if ($auto.cost.exchange.forecast.state -cne 'unavailable' -or $auto.cost.values.forecast.totalRub[1] -ne 80000 -or
        $null -ne $auto.cost.values.forecast.totalUsd) { throw 'PRG-014 expected native amount during slow fetch' }
    'PASS: PRG-014 requests remain available while FX is pending'
    [IO.File]::WriteAllText("$registry.usd-rub.json.ready", '')
    $clock = [Diagnostics.Stopwatch]::StartNew()
    do {
        $projects = Invoke-RestMethod ($url + 'summary') -TimeoutSec 4
        $auto = $projects | Where-Object id -CEQ 'automatic'
    if (!$auto.snapshotAt -or $auto.stale) { throw 'DF-29 initial project snapshot should be fresh while FX is pending' }
        if ($auto.cost.exchange.forecast.state -ceq 'current') { break }
        Start-Sleep -Milliseconds 50
    } while ($clock.Elapsed.TotalSeconds -lt 5)
    $fixed = $projects | Where-Object id -CEQ 'manual'
    if ($auto.cost.exchange.forecast.state -cne 'current' -or $auto.cost.values.forecast.totalUsd[1] -ne 1000 -or
        $auto.cost.values.plan.totalUsd[1] -ne 800 -or $fixed.cost.values.forecast.totalUsd[1] -ne 640 -or
        $fixed.cost.exchange.forecast.source -cne 'manual') { throw 'PRG-014 invalid FX projection after recovery' }
    'PASS: PRG-014 automatic forecast recovers while plan and manual quote stay pinned'
} finally {
    if ($process) {
        if (!$process.HasExited) { $process.Kill($true); $process.WaitForExit() }
        $process.Dispose()
    }
    if ([IO.Path]::GetDirectoryName([IO.Path]::GetFullPath($root)) -cne [IO.Path]::TrimEndingDirectorySeparator($parent)) {
        throw 'Unexpected fixture location'
    }
    [IO.Directory]::Delete($root, $true)
}
