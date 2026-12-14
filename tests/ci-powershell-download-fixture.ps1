#Requires -Version 7.6
[CmdletBinding()]
param([string]$TempRoot = [IO.Path]::GetTempPath())

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'git-fixture-temp.ps1')
Assert-GitFixtureTempRoot $TempRoot
$downloader = Join-Path $PSScriptRoot '../scripts/github/download-ci-powershell.ps1'
$fixture = Join-Path $TempRoot ('ci-pwsh-download-' + [guid]::NewGuid().ToString('N'))
New-GitFixtureTempDirectory $fixture
try {
    $bytes = [Text.Encoding]::ASCII.GetBytes('pinned-runtime-fixture')
    $hash = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($bytes))
    foreach ($scenario in 'body-deadline', 'retry-budget', 'retry', 'wrong-hash') {
        $destination = Join-Path $fixture ($scenario + '.zip')
        $listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 0)
        $listener.Start()
        $server = $null
        try {
            $server = Start-ThreadJob -ArgumentList $listener, $scenario, ([Convert]::ToBase64String($bytes)) -ScriptBlock {
                param($Listener, $Scenario, $Payload)
                $eol = [string][char]13 + [char]10
                $data = [Convert]::FromBase64String($Payload)
                $attempts = if ($Scenario -eq 'retry') { 2 } else { 1 }
                for ($i = 0; $i -lt $attempts; $i++) {
                    $client = $Listener.AcceptTcpClient()
                    try {
                        $stream = $client.GetStream()
                        $stream.ReadTimeout = 5000
                        $reader = [IO.StreamReader]::new($stream, [Text.Encoding]::ASCII, $false, 1024, $true)
                        try {
                            do { $line = $reader.ReadLine() } while ($line)
                        } finally {
                            $reader.Dispose()
                        }
                        if ($Scenario -in 'retry', 'retry-budget' -and $i -eq 0) {
                            $head = "HTTP/1.1 503 Service Unavailable$($eol)Content-Length: 0$($eol)Connection: close$($eol)$eol"
                            $stream.Write([Text.Encoding]::ASCII.GetBytes($head))
                        } else {
                            $head = "HTTP/1.1 200 OK$($eol)Content-Length: $($data.Length)$($eol)Connection: close$($eol)$eol"
                            $stream.Write([Text.Encoding]::ASCII.GetBytes($head))
                            if ($Scenario -eq 'body-deadline') {
                                $stream.WriteByte($data[0])
                                'BODY_STARTED'
                                Start-Sleep -Milliseconds 4200
                                try { $stream.Write($data, 1, $data.Length - 1) } catch [IO.IOException] {}
                            } else {
                                $stream.Write($data)
                            }
                        }
                        "ATTEMPT:$($i + 1)"
                    } finally {
                        $client.Dispose()
                    }
                }
            }
            $uri = "http://127.0.0.1:$($listener.LocalEndpoint.Port)/fixture.zip"
            $pin = if ($scenario -eq 'wrong-hash') { '0' * 64 } else { $hash }
            $budget = if ($scenario -in 'body-deadline','retry-budget') { [TimeSpan]::FromSeconds(2) } else { [TimeSpan]::FromSeconds(12) }
            $retryDelay = if ($scenario -eq 'retry-budget') { [TimeSpan]::FromSeconds(6) } else { [TimeSpan]::Zero }
            $clock = [Diagnostics.Stopwatch]::StartNew()
            $failure = $null
            try {
                & $downloader -Uri $uri -Destination $destination -Sha256 $pin -DownloadBudget $budget -AttemptBudget ([TimeSpan]::FromSeconds(10)) -RetryDelay $retryDelay
            } catch {
                $failure = $_.Exception
            } finally {
                $clock.Stop()
            }
            $null = Wait-Job -Job $server -Timeout 6
            if ($server.State -ne 'Completed') { throw "CI download fixture did not complete: $scenario ($($server.State))" }
            $serverOutput = @(Receive-Job -Job $server -ErrorAction Stop)
            switch ($scenario) {
                'body-deadline' {
                    if ($serverOutput -notcontains 'BODY_STARTED' -or $failure -isnot [TimeoutException] -or $clock.Elapsed.TotalMilliseconds -ge 3900) {
                        throw "Expected total download timeout during a partial body; elapsed=$($clock.ElapsedMilliseconds) ms; failure=$failure"
                    }
                }
                'retry-budget' {
                    if ($failure -isnot [TimeoutException] -or $clock.Elapsed.TotalMilliseconds -ge 3900 -or @($serverOutput | Where-Object { $_ -like 'ATTEMPT:*' }).Count -ne 1) {
                        throw "Retry delay was not bounded by the same deadline: elapsed=$($clock.ElapsedMilliseconds) ms; failure=$failure"
                    }
                }
                'retry' {
                    if ($null -ne $failure) { throw $failure }
                    if ($serverOutput -notcontains 'ATTEMPT:2' -or (Get-FileHash -LiteralPath $destination -Algorithm SHA256).Hash -cne $hash) {
                        throw 'One transient HTTP failure must be followed by a verified download'
                    }
                    [IO.File]::Delete($destination)
                }
                'wrong-hash' {
                    if ($null -eq $failure -or $failure.Message -notmatch 'SHA-256 did not match') { throw "Wrong digest was not rejected: $failure" }
                }
            }
            if (@(Get-ChildItem -LiteralPath $fixture -Force | Where-Object Name -CNE '.fixture-owner').Count -ne 0) {
                throw "CI download left a final or partial archive after $scenario"
            }
            "CI-POWERSHELL-DOWNLOAD: $scenario PASS ($($clock.ElapsedMilliseconds) ms)"
        } finally {
            $listener.Stop()
            if ($null -ne $server) {
                if ($server.State -in 'Running','NotStarted') { Stop-Job -Job $server }
                Remove-Job -Job $server -Force
            }
        }
    }
} finally {
    Remove-GitFixtureTempDirectory $fixture
}
