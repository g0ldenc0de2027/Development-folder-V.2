#Requires -Version 7.6
[CmdletBinding()]
param(
    [string]$RepositoryRoot,
    [string]$BaseRef,
    [string]$RemoteName,
    [string]$RemoteUrl,
    [string[]]$PushRange,
    [string]$TemporaryRoot = [System.IO.Path]::GetTempPath(),
    [string]$ToolCacheRoot = [IO.Path]::Combine([Environment]::GetFolderPath([Environment+SpecialFolder]::LocalApplicationData), 'DevelopmentFolderV2', 'tools'),
    [ValidateRange(1, 16)][int]$MaxParallel = [Math]::Min(8, [Math]::Max(1, [Environment]::ProcessorCount)),
    [ValidateRange(0, 16)][int]$SuiteShardIndex = 0,
    [ValidateRange(1, 16)][int]$SuiteShardTotal = 1,
    [switch]$SuitesOnly,
    [switch]$SkipRegressionSuites,
    [switch]$ObserveFirstGoTest
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

if ($SuitesOnly -and $SkipRegressionSuites) {
    throw 'QUALITY-GATE: -SuitesOnly and -SkipRegressionSuites are mutually exclusive'
}
if ($SkipRegressionSuites -and $SuiteShardTotal -gt 1) {
    throw 'QUALITY-GATE: -SkipRegressionSuites cannot be combined with -SuiteShardTotal > 1'
}
if ($SuiteShardTotal -gt 1 -and ($SuiteShardIndex -lt 1 -or $SuiteShardIndex -gt $SuiteShardTotal)) {
    throw "QUALITY-GATE: SuiteShardIndex ($SuiteShardIndex) must be within 1..$SuiteShardTotal"
}
if ($SuiteShardTotal -eq 1 -and $SuiteShardIndex -notin @(0, 1)) {
    throw "QUALITY-GATE: SuiteShardIndex ($SuiteShardIndex) must be 0 or 1 when SuiteShardTotal is 1"
}

$repoRoot = if ([string]::IsNullOrWhiteSpace($RepositoryRoot)) {
    (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
} else {
    (Resolve-Path -LiteralPath $RepositoryRoot).Path
}
$temporaryBaseRoot = [System.IO.Path]::GetFullPath($TemporaryRoot)
$runId = ([guid]::NewGuid().ToString('N')).Substring(0, 8)
$temporaryRoot = Join-Path $temporaryBaseRoot ('g-' + $runId)
$ownershipMarker = Join-Path $temporaryRoot '.gate-owner'
$temporaryRootCreated = $false
$gateExit = 0
$taskScopeGitDirByteBudget = 200

function Assert-DirectoryChainWithoutReparsePoints([string]$Path, [string]$Label = 'QUALITY-GATE: temporary path') {
    $directory = [IO.DirectoryInfo]::new($Path)
    while ($null -ne $directory) {
        try {
            $item = Get-Item -LiteralPath $directory.FullName -Force -ErrorAction Stop
            if (-not $item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
                throw "$Label must be a directory without reparse points: $($directory.FullName)"
            }
        }
        catch [System.Management.Automation.ItemNotFoundException] {
            # A missing leaf is allowed during preflight. Its ancestors still need checking.
        }
        $directory = $directory.Parent
    }
}

function Assert-DirectoryOutsideRepository {
    param(
        [Parameter(Mandatory)][string]$Path,
        [Parameter(Mandatory)][string]$Label,
        [Parameter(Mandatory)][string]$DirectoryLabel
    )
    $separators = [char[]]@([IO.Path]::DirectorySeparatorChar, [IO.Path]::AltDirectorySeparatorChar)
    $repoFull = [IO.Path]::GetFullPath($repoRoot).TrimEnd($separators)
    $candidate = [IO.Path]::GetFullPath($Path).TrimEnd($separators)
    $repoPrefix = $repoFull + [IO.Path]::DirectorySeparatorChar
    if ([string]::Equals($candidate, $repoFull, [StringComparison]::OrdinalIgnoreCase) -or $candidate.StartsWith($repoPrefix, [StringComparison]::OrdinalIgnoreCase)) {
        throw "$Label must be outside the source repository and every Git repository"
    }

    Assert-DirectoryChainWithoutReparsePoints $candidate $DirectoryLabel
    $probe = $candidate
    while (-not [IO.Directory]::Exists($probe)) {
        $parent = Split-Path -Parent $probe
        if ([string]::IsNullOrWhiteSpace($parent) -or [string]::Equals($parent, $probe, [StringComparison]::OrdinalIgnoreCase)) { break }
        $probe = $parent
    }
    if (-not [IO.Directory]::Exists($probe)) { throw "$Label has no existing parent directory" }

    $gitEnvironmentNames = @(
        'GIT_DIR','GIT_WORK_TREE','GIT_INDEX_FILE','GIT_PREFIX','GIT_COMMON_DIR','GIT_OBJECT_DIRECTORY',
        'GIT_ALTERNATE_OBJECT_DIRECTORIES','GIT_NAMESPACE','GIT_CEILING_DIRECTORIES','GIT_DISCOVERY_ACROSS_FILESYSTEM'
        Get-ChildItem Env: | Where-Object { $_.Name -match '^GIT_' } | ForEach-Object Name
    ) | Sort-Object -Unique
    $savedEnvironment = @{}
    foreach ($name in $gitEnvironmentNames) {
        $savedEnvironment[$name] = [Environment]::GetEnvironmentVariable($name, 'Process')
        Remove-Item -LiteralPath "Env:$name" -ErrorAction SilentlyContinue
    }
    try {
        while ($probe) {
            $gitMarker = Join-Path $probe '.git'
            $bareRepositoryMarkers = (
                (Test-Path -LiteralPath (Join-Path $probe 'HEAD') -PathType Leaf) -and
                (Test-Path -LiteralPath (Join-Path $probe 'config') -PathType Leaf) -and
                (Test-Path -LiteralPath (Join-Path $probe 'objects') -PathType Container) -and
                (Test-Path -LiteralPath (Join-Path $probe 'refs') -PathType Container)
            )
            if ((Test-Path -LiteralPath $gitMarker) -or $bareRepositoryMarkers) {
                throw "$Label must be outside the source repository and every Git repository"
            }
            $gitRoot = @(& git -C $probe rev-parse --show-toplevel 2>$null)
            $gitRootExit = $LASTEXITCODE
            $bareState = @(& git -C $probe rev-parse --is-bare-repository 2>$null)
            $bareStateExit = $LASTEXITCODE
            if ($gitRootExit -eq 0 -or ($bareStateExit -eq 0 -and ($bareState -join '').Trim() -eq 'true')) {
                throw "$Label must be outside the source repository and every Git repository"
            }
            $parent = Split-Path -Parent $probe
            if ([string]::IsNullOrWhiteSpace($parent) -or [string]::Equals($parent, $probe, [StringComparison]::OrdinalIgnoreCase)) { break }
            $probe = $parent
        }
    } finally {
        foreach ($name in $gitEnvironmentNames) {
            $savedValue = [string]$savedEnvironment[$name]
            if ([string]::IsNullOrEmpty($savedValue)) {
                Remove-Item -LiteralPath "Env:$name" -ErrorAction SilentlyContinue
            } else {
                [Environment]::SetEnvironmentVariable($name, $savedValue, 'Process')
            }
        }
    }
}

function Assert-TemporaryRootOutsideRepository {
    Assert-DirectoryOutsideRepository -Path $temporaryBaseRoot -Label 'QUALITY-GATE: temporary root' -DirectoryLabel 'QUALITY-GATE: temporary path'
    $gitDirProbe = [IO.Path]::GetFullPath((Join-Path $temporaryRoot ('s00\ts-' + ('0' * 32) + '\repo\.git\worktrees\wt')))
    $gitDirUtf8Bytes = [Text.Encoding]::UTF8.GetByteCount($gitDirProbe)
    if ($gitDirUtf8Bytes -gt $taskScopeGitDirByteBudget) {
        throw ("QUALITY-GATE: temporary root would exceed Git for Windows GIT_DIR limit ({0} UTF-8 bytes); choose a shorter TemporaryRoot." -f $taskScopeGitDirByteBudget)
    }
}

function Invoke-NativeChecked {
    param(
        [Parameter(Mandatory)][string]$Executable,
        [Parameter(Mandatory)][string[]]$Arguments,
        [Parameter(Mandatory)][string]$Label
    )
    & $Executable @Arguments
    $code = $LASTEXITCODE
    if ($code -ne 0) {
        throw "$Label failed with exit code $code"
    }
}

function Get-PinnedExecutable {
    param(
        [Parameter(Mandatory)]$Tool,
        [Parameter(Mandatory)][string]$Name,
        [Parameter(Mandatory)][string]$CacheRoot,
        [TimeSpan]$DownloadBudget = [TimeSpan]::FromSeconds(180),
        [switch]$AllowLoopbackForTest
    )
    if ($Tool.sha256 -notmatch '^[0-9a-fA-F]{64}$') {
        throw "$Name has an invalid SHA-256 pin"
    }
    if ($Name -notmatch '^[a-z0-9][a-z0-9._-]*$') {
        throw "$Name has an invalid cache name"
    }
    [uri]$parsedToolUri = $null
    $toolUrlText = [string]$Tool.url
    if (-not [uri]::TryCreate($toolUrlText, [UriKind]::Absolute, [ref]$parsedToolUri)) {
        throw "PINNED_TOOL_URL_DISALLOWED:$toolUrlText"
    }
    $urlAllowed = $false
    if ($AllowLoopbackForTest -and $parsedToolUri.Scheme -ceq 'http' -and $parsedToolUri.Host -ceq '127.0.0.1') {
        $urlAllowed = $true
    } elseif ($parsedToolUri.Scheme -ceq 'https' -and (
        $parsedToolUri.AbsoluteUri.StartsWith('https://github.com/rhysd/actionlint/releases/download/', [StringComparison]::Ordinal) -or
        $parsedToolUri.AbsoluteUri.StartsWith('https://github.com/gitleaks/gitleaks/releases/download/', [StringComparison]::Ordinal)
    )) {
        $urlAllowed = $true
    }
    if (-not $urlAllowed) {
        throw "PINNED_TOOL_URL_DISALLOWED:$toolUrlText"
    }
    function Assert-CacheDirectoryChain([string]$Path) {
        $directory = [IO.DirectoryInfo]::new($Path)
        while ($null -ne $directory) {
            if ([IO.Directory]::Exists($directory.FullName)) {
                $item = Get-Item -LiteralPath $directory.FullName -Force -ErrorAction Stop
                if (-not $item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
                    throw "QUALITY-GATE: tool cache path must be a directory without reparse points: $($directory.FullName)"
                }
            }
            $directory = $directory.Parent
        }
    }
    function Get-StreamSha256([IO.Stream]$Stream) {
        $Stream.Position = 0
        $hasher = [Security.Cryptography.IncrementalHash]::CreateHash([Security.Cryptography.HashAlgorithmName]::SHA256)
        try {
            $buffer = [byte[]]::new(65536)
            while (($count = $Stream.Read($buffer, 0, $buffer.Length)) -gt 0) {
                $hasher.AppendData($buffer, 0, $count)
            }
            return [Convert]::ToHexString($hasher.GetHashAndReset()).ToLowerInvariant()
        } finally { $hasher.Dispose() }
    }
    function Copy-VerifiedArchive {
        param(
            [Parameter(Mandatory)][string]$Path,
            [Parameter(Mandatory)][string]$Destination,
            [Parameter(Mandatory)][string]$ExpectedHash,
            [Parameter(Mandatory)][string]$HashFailureMessage
        )
        $item = Get-Item -LiteralPath $Path -Force -ErrorAction Stop
        if ($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            throw "$Name archive is not a regular file"
        }
        $stream = $null
        $output = $null
        $primaryError = $null
        $cleanupErrors = [Collections.Generic.List[Exception]]::new()
        try {
            $stream = [IO.FileStream]::new($Path, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read, 65536, [IO.FileOptions]::SequentialScan)
            Assert-CacheDirectoryChain ([IO.Path]::GetDirectoryName($Path))
            $item = Get-Item -LiteralPath $Path -Force -ErrorAction Stop
            if ($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
                throw "$Name archive is not a regular file"
            }
            $actualHash = Get-StreamSha256 $stream
            if ($actualHash -cne $ExpectedHash) { throw $HashFailureMessage }
            $stream.Position = 0
            $output = [IO.FileStream]::new($Destination, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None, 65536, $true)
            $stream.CopyTo($output, 65536)
            $output.Flush($true)
        } catch {
            $primaryError = $_
            throw
        } finally {
            foreach ($resource in @($output, $stream)) {
                if ($null -ne $resource) {
                    try { $resource.Dispose() } catch { $cleanupErrors.Add($_.Exception) }
                }
            }
            if ($null -eq $primaryError -and $cleanupErrors.Count -gt 0) {
                throw [AggregateException]::new('Pinned archive verification cleanup failed', $cleanupErrors)
            }
        }
    }
    $sha256 = $Tool.sha256.ToLowerInvariant()
    $cacheRoot = [IO.Path]::GetFullPath($CacheRoot)
    $cacheToolRoot = Join-Path $cacheRoot $Name
    $cacheArchive = Join-Path $cacheToolRoot ($sha256 + '.zip')
    $toolRoot = Join-Path $temporaryRoot $Name
    $extractionArchive = Join-Path $toolRoot 'extract.zip'
    $temporaryVolume = [IO.Path]::GetPathRoot([IO.Path]::GetFullPath($temporaryRoot)).TrimEnd([char[]]@('\','/'))
    $cacheVolume = [IO.Path]::GetPathRoot($cacheRoot).TrimEnd([char[]]@('\','/'))
    if (![string]::Equals($temporaryVolume, $cacheVolume, [StringComparison]::OrdinalIgnoreCase)) {
        throw "QUALITY-GATE: tool cache root must be on the same volume as TemporaryRoot for atomic publication"
    }
    Assert-CacheDirectoryChain $cacheRoot
    [void][IO.Directory]::CreateDirectory($toolRoot)
    [void][IO.Directory]::CreateDirectory($cacheToolRoot)
    Assert-CacheDirectoryChain $cacheToolRoot

    $cacheHit = $false
    if (Test-Path -LiteralPath $cacheArchive) {
        $cacheItem = Get-Item -LiteralPath $cacheArchive -Force -ErrorAction Stop
        if ($cacheItem.PSIsContainer -or ($cacheItem.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            throw "$Name cached archive is not a regular file"
        }
        $cacheHit = $true
    }

    if (-not $cacheHit) {
        $archive = Join-Path $toolRoot 'download.zip'
        $verifiedArchive = Join-Path $toolRoot 'verified.zip'
        $archiveExisted = Test-Path -LiteralPath $archive
        $retryableStatus = @(408, 429, 500, 502, 503, 504)
        $handler = $null
        $client = $null
        $deadline = $null
        $operation = $null
        $response = $null
        $inputStream = $null
        $outputStream = $null
        $downloadCompleted = $false
        $primaryError = $null
        try {
            $handler = [Net.Http.SocketsHttpHandler]::new()
            $handler.ConnectTimeout = [TimeSpan]::FromSeconds(30)
            $handler.MaxAutomaticRedirections = 5
            $handler.MaxResponseDrainSize = 0
            $client = [Net.Http.HttpClient]::new($handler)
            $client.Timeout = [Threading.Timeout]::InfiniteTimeSpan
            $deadline = [Threading.CancellationTokenSource]::new($DownloadBudget)
            $operationTimeout = [TimeSpan]::FromSeconds(60)
            for ($attempt = 1; $attempt -le 3; $attempt++) {
                $operation = $null
                $response = $null
                $inputStream = $null
                $outputStream = $null
                $attemptPrimaryError = $null
                try {
                    $operation = [Threading.CancellationTokenSource]::CreateLinkedTokenSource($deadline.Token)
                    $operation.CancelAfter($operationTimeout)
                    $response = $client.GetAsync($Tool.url, [Net.Http.HttpCompletionOption]::ResponseHeadersRead, $operation.Token).GetAwaiter().GetResult()
                    if (-not $AllowLoopbackForTest -and $response.RequestMessage.RequestUri.Scheme -cne 'https') {
                        throw "PINNED_TOOL_URL_DISALLOWED:$($response.RequestMessage.RequestUri.AbsoluteUri)"
                    }
                    $status = [int]$response.StatusCode
                    if ($attempt -lt 3 -and $status -in $retryableStatus) {
                        Write-Warning "$Name download returned HTTP $status (attempt $attempt/3); retrying"
                    } else {
                        $null = $response.EnsureSuccessStatusCode()
                        $inputStream = $response.Content.ReadAsStream($deadline.Token)
                        $outputStream = [IO.FileStream]::new($archive, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None, 65536, $true)
                        $buffer = [byte[]]::new(65536)
                        do {
                            $operation.CancelAfter($operationTimeout)
                            $count = $inputStream.ReadAsync($buffer, 0, $buffer.Length, $operation.Token).GetAwaiter().GetResult()
                            if ($count -gt 0) {
                                $null = $outputStream.WriteAsync($buffer, 0, $count, $deadline.Token).GetAwaiter().GetResult()
                            }
                        } while ($count -gt 0)
                        $null = $outputStream.FlushAsync($deadline.Token).GetAwaiter().GetResult()
                        $deadline.Token.ThrowIfCancellationRequested()
                        $downloadCompleted = $true
                        break
                    }
                } catch {
                    $attemptPrimaryError = $_
                    throw
                } finally {
                    $cleanupErrors = [Collections.Generic.List[Exception]]::new()
                    foreach ($resource in @($outputStream, $inputStream, $response, $operation)) {
                        if ($null -ne $resource) {
                            try { $resource.Dispose() } catch { $cleanupErrors.Add($_.Exception) }
                        }
                    }
                    $outputStream = $null
                    $inputStream = $null
                    $response = $null
                    $operation = $null
                    if ($null -eq $attemptPrimaryError -and $cleanupErrors.Count -gt 0) {
                        throw [AggregateException]::new('Pinned download response cleanup failed', $cleanupErrors)
                    }
                }
                $null = [Threading.Tasks.Task]::Delay([TimeSpan]::FromSeconds($attempt), $deadline.Token).GetAwaiter().GetResult()
            }
            Copy-VerifiedArchive -Path $archive -Destination $verifiedArchive -ExpectedHash $sha256 -HashFailureMessage "$Name archive SHA-256 did not match the pinned value"
            Assert-CacheDirectoryChain $cacheToolRoot
            try {
                [IO.File]::Move($verifiedArchive, $cacheArchive, $false)
            } catch [IO.IOException] {
                if (-not (Test-Path -LiteralPath $cacheArchive -PathType Leaf)) { throw }
            }
            Assert-CacheDirectoryChain $cacheToolRoot
        } catch {
            $primaryError = $_
            if (-not $downloadCompleted -and $null -ne $deadline -and $deadline.IsCancellationRequested) {
                throw [TimeoutException]::new("$Name download exceeded its total deadline", $_.Exception)
            }
            throw
        } finally {
            $cleanupErrors = [Collections.Generic.List[Exception]]::new()
            foreach ($resource in @($client, $handler, $deadline)) {
                if ($null -ne $resource) {
                    try { $resource.Dispose() } catch { $cleanupErrors.Add($_.Exception) }
                }
            }
            if (-not $archiveExisted -and (Test-Path -LiteralPath $archive)) {
                try { [IO.File]::Delete($archive) } catch { $cleanupErrors.Add($_.Exception) }
            }
            if (Test-Path -LiteralPath $verifiedArchive) {
                try { [IO.File]::Delete($verifiedArchive) } catch { $cleanupErrors.Add($_.Exception) }
            }
            if ($null -eq $primaryError -and $cleanupErrors.Count -gt 0) {
                throw [AggregateException]::new('Pinned download cleanup failed', $cleanupErrors)
            }
        }
    }
    $extractionError = $null
    try {
        Assert-CacheDirectoryChain $cacheToolRoot
        Copy-VerifiedArchive -Path $cacheArchive -Destination $extractionArchive -ExpectedHash $sha256 -HashFailureMessage "$Name cached archive SHA-256 did not match the pinned value"
        Expand-Archive -LiteralPath $extractionArchive -DestinationPath $toolRoot -Force
    } catch {
        $extractionError = $_
        throw
    } finally {
        if (Test-Path -LiteralPath $extractionArchive) {
            try { [IO.File]::Delete($extractionArchive) } catch {
                if ($null -eq $extractionError) { throw }
            }
        }
    }
    $executable = Get-ChildItem -LiteralPath $toolRoot -Filter $Tool.executable -File -Recurse | Select-Object -First 1
    if (-not $executable) {
        throw "$Name executable was not found in the verified archive"
    }
    return $executable.FullName
}

function Invoke-RegressionSuitePool {
    param(
        [Parameter(Mandatory)][string]$PwshPath,
        [Parameter(Mandatory)][object[]]$Suites,
        [ValidateRange(1, 16)][int]$Concurrency = 4,
        [ValidateRange(30, 3600)][int]$TimeoutSeconds = 600,
        [string]$SuiteTempRoot = '',
        [string]$ReplaceTempRoot = ''
    )

    if ($Suites.Count -eq 0) { return }
    $utf8NoBom = [Text.UTF8Encoding]::new($false)
    $poolStopwatch = [Diagnostics.Stopwatch]::StartNew()
    $queue = [Collections.Queue]::new($Suites)
    $active = [Collections.Generic.List[object]]::new()
    $failures = [Collections.Generic.List[string]]::new()
    $suiteCounter = 0

    try {
        while ($queue.Count -gt 0 -or $active.Count -gt 0) {
            while ($active.Count -lt $Concurrency -and $queue.Count -gt 0) {
                $suite = $queue.Dequeue()
                $suiteCounter++
                $psi = [Diagnostics.ProcessStartInfo]::new($PwshPath)
                $psi.UseShellExecute = $false
                if ($suite.PSObject.Properties['IsolateConsole'] -and [bool]$suite.IsolateConsole) {
                    $psi.CreateNoWindow = $true
                }
                $psi.RedirectStandardOutput = $true
                $psi.RedirectStandardError = $true
                $psi.StandardOutputEncoding = $utf8NoBom
                $psi.StandardErrorEncoding = $utf8NoBom
                $perSuiteTemp = $null
                if (-not [string]::IsNullOrWhiteSpace($SuiteTempRoot)) {
                    $perSuiteTemp = Join-Path $SuiteTempRoot ('s' + $suiteCounter.ToString('00'))
                    [void][IO.Directory]::CreateDirectory($perSuiteTemp)
                    $psi.Environment['TEMP'] = $perSuiteTemp
                    $psi.Environment['TMP'] = $perSuiteTemp
                }
                foreach ($arg in @('-NoLogo', '-NoProfile', '-NonInteractive', '-File', $suite.Path)) {
                    $psi.ArgumentList.Add([string]$arg)
                }
                foreach ($arg in @($suite.Args)) {
                    $effectiveArg = [string]$arg
                    if ($null -ne $perSuiteTemp -and -not [string]::IsNullOrWhiteSpace($ReplaceTempRoot) -and $effectiveArg -ceq $ReplaceTempRoot) {
                        $effectiveArg = $perSuiteTemp
                    }
                    $psi.ArgumentList.Add($effectiveArg)
                }
                $proc = [Diagnostics.Process]::Start($psi)
                $outTask = $proc.StandardOutput.ReadToEndAsync()
                $errTask = $proc.StandardError.ReadToEndAsync()
                $active.Add([pscustomobject]@{
                    Suite     = $suite
                    Process   = $proc
                    OutTask   = $outTask
                    ErrTask   = $errTask
                    Stopwatch = [Diagnostics.Stopwatch]::StartNew()
                })
            }

            Start-Sleep -Milliseconds 100
            for ($i = $active.Count - 1; $i -ge 0; $i--) {
                $slot = $active[$i]
                $timedOut = $slot.Stopwatch.Elapsed.TotalSeconds -gt $TimeoutSeconds
                if ($slot.Process.HasExited -or $timedOut) {
                    if ($timedOut -and -not $slot.Process.HasExited) {
                        try { $slot.Process.Kill($true) } catch {}
                        $exitCode = -1
                    } else {
                        $slot.Process.WaitForExit()
                        $exitCode = $slot.Process.ExitCode
                    }
                    $drained = $false
                    try {
                        $drained = [Threading.Tasks.Task]::WaitAll(@([Threading.Tasks.Task]$slot.OutTask, [Threading.Tasks.Task]$slot.ErrTask), 5000)
                    } catch {
                        $drained = $false
                    }
                    $stdout = if ($slot.OutTask.IsCompletedSuccessfully) { $slot.OutTask.Result } else { '' }
                    $stderr = if ($slot.ErrTask.IsCompletedSuccessfully) { $slot.ErrTask.Result } else { $(if (-not $drained) { 'Stream read timed out after process exit.' } else { '' }) }
                    $slot.Process.Dispose()
                    $active.RemoveAt($i)

                    $elapsed = $slot.Stopwatch.Elapsed.TotalSeconds
                    Write-Output ("=== SUITE {0} ({1:N1}s, exit={2}) ===" -f $slot.Suite.Name, $elapsed, $exitCode)
                    if ($timedOut) {
                        $outBytes = if ($slot.OutTask.IsCompletedSuccessfully) { [Text.Encoding]::UTF8.GetByteCount($stdout) } else { -1 }
                        $errBytes = if ($slot.ErrTask.IsCompletedSuccessfully) { [Text.Encoding]::UTF8.GetByteCount($stderr) } else { -1 }
                        Write-Output ("TIMEOUT DIAGNOSTICS: captured stdoutBytes={0}; stderrBytes={1} (-1 = stream did not drain); drainCompleted={2}" -f $outBytes, $errBytes, $drained)
                    }
                    if (-not [string]::IsNullOrWhiteSpace($stdout)) {
                        Write-Output $stdout.TrimEnd("`r", "`n")
                    }
                    if (-not [string]::IsNullOrWhiteSpace($stderr)) {
                        Write-Output $stderr.TrimEnd("`r", "`n")
                    }
                    if ($timedOut -or $exitCode -ne 0) {
                        $label = if ($timedOut) { "$($slot.Suite.Name) (timeout)" } else { "$($slot.Suite.Name) (exit=$exitCode)" }
                        $failures.Add($label)
                    }
                }
            }
        }
    } finally {
        foreach ($slot in $active) {
            try { if (-not $slot.Process.HasExited) { $slot.Process.Kill($true) } } catch {}
            try { $slot.Process.Dispose() } catch {}
        }
    }

    if ($failures.Count -gt 0) {
        throw ("Regression suite(s) failed: " + ($failures -join ', '))
    }
    Write-Output ("PASS: all {0} parallel regression suites passed (workers={1}; wall={2:N1}s)" -f $Suites.Count, $Concurrency, $poolStopwatch.Elapsed.TotalSeconds)
}

function Select-RegressionSuiteShard {
    param(
        [Parameter(Mandatory)][object[]]$Suites,
        [Parameter(Mandatory)][ValidateRange(1, 16)][int]$ShardIndex,
        [Parameter(Mandatory)][ValidateRange(1, 16)][int]$ShardTotal
    )
    if ($ShardIndex -gt $ShardTotal) {
        throw "QUALITY-GATE: ShardIndex ($ShardIndex) must be <= ShardTotal ($ShardTotal)"
    }
    $selected = [Collections.Generic.List[object]]::new()
    for ($i = 0; $i -lt $Suites.Count; $i++) {
        $round = [int][Math]::Floor($i / $ShardTotal)
        $slot = if (($round % 2) -eq 0) { $i % $ShardTotal } else { ($ShardTotal - 1) - ($i % $ShardTotal) }
        if (($slot + 1) -eq $ShardIndex) {
            $selected.Add($Suites[$i])
        }
    }
    return @($selected)
}

try {
    $null = Get-Command git -ErrorAction Stop
    Assert-TemporaryRootOutsideRepository
    $toolCacheRoot = [IO.Path]::GetFullPath($ToolCacheRoot)
    Assert-DirectoryOutsideRepository -Path $toolCacheRoot -Label 'QUALITY-GATE: tool cache root' -DirectoryLabel 'QUALITY-GATE: tool cache path'
    & (Join-Path $PSScriptRoot 'verify-runtime.ps1')
    $gateChecks = [Collections.Generic.List[object]]::new()
    if (-not [IO.Directory]::Exists($temporaryBaseRoot)) {
        throw "QUALITY-GATE: TemporaryRoot must be an existing directory: $temporaryBaseRoot"
    }
    Assert-DirectoryChainWithoutReparsePoints $temporaryBaseRoot
    if (Test-Path -LiteralPath $temporaryRoot) {
        throw 'Temporary run directory already exists.'
    }
    [void][IO.Directory]::CreateDirectory($temporaryRoot)
    $temporaryRootCreated = $true
    [IO.File]::WriteAllText($ownershipMarker, $runId)
    Set-Location -LiteralPath $repoRoot
    Import-Module (Join-Path $PSScriptRoot 'lib/GitIdentity.psm1') -Force
    $null = Assert-GitWorktreeEnvironment -RepositoryRoot $repoRoot -HookContext

    $pwsh = (Get-Command pwsh -ErrorAction Stop).Source
    Write-Output 'QUALITY-GATE: validating configuration and PowerShell syntax'
    $configRoot = Join-Path $repoRoot 'config'
    $jsonFiles = @(Get-ChildItem -LiteralPath $configRoot -Filter '*.json' -File -Recurse | Sort-Object FullName)
    if ($jsonFiles.Count -eq 0) {
        throw 'Configuration JSON scan found no manifests under config/'
    }
    foreach ($jsonFile in $jsonFiles) {
        $null = Get-Content -LiteralPath $jsonFile.FullName -Raw | ConvertFrom-Json
    }

    . (Join-Path $repoRoot 'scripts/ide-cache.ps1')
    $scriptFiles = @(
        Get-ProjectFiles $repoRoot | Where-Object { $_.Extension -ieq '.ps1' -or $_.Extension -ieq '.psm1' -or $_.Extension -ieq '.psd1' } |
            Where-Object {
                $relativePath = [System.IO.Path]::GetRelativePath($repoRoot, $_.FullName)
                $relativePath -notmatch '(^|[\\/])(\.git|\.worktrees|\.work|\.manus|temp)([\\/]|$)'
            }
    )
    if ($scriptFiles.Count -eq 0) {
        throw 'PowerShell syntax scan found no repository scripts'
    }
    foreach ($file in $scriptFiles) {
        $tokens = $null
        $parseErrors = $null
        [System.Management.Automation.Language.Parser]::ParseFile($file.FullName, [ref]$tokens, [ref]$parseErrors) | Out-Null
        if ($parseErrors.Count -gt 0) {
            $summary = ($parseErrors | ForEach-Object { $_.Message }) -join '; '
            throw "PowerShell parse error in $($file.FullName): $summary"
        }
    }
    Write-Output ("PASS: JSON manifests and {0} PowerShell files parsed" -f $scriptFiles.Count)
    $gateChecks.Add(@{ name = 'ps-syntax'; status = 'PASS'; required = $true })

    if (-not $SuitesOnly) {

    $gitBinDir = Split-Path -Parent (Split-Path -Parent (Get-Command git).Source)
    $shExe = Join-Path $gitBinDir 'bin/sh.exe'
    if (-not (Test-Path -LiteralPath $shExe -PathType Leaf)) {
        $shCmd = Get-Command sh -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($null -eq $shCmd) { throw 'POSIX sh executable not found for .githooks syntax check' }
        $shExe = $shCmd.Source
    }
    $hookFiles = @(Get-ChildItem -LiteralPath (Join-Path $repoRoot '.githooks') -File | Sort-Object Name)
    foreach ($hookFile in $hookFiles) {
        & $shExe -n $hookFile.FullName
        if ($LASTEXITCODE -ne 0) { throw "Shell hook syntax check failed for $($hookFile.Name)" }
    }
    $gateChecks.Add(@{ name = 'githooks-syntax'; status = 'PASS'; required = $true })

    $viewerHtmlPath = Join-Path $repoRoot 'scripts/project-viewer.html'
    if (Test-Path -LiteralPath $viewerHtmlPath -PathType Leaf) {
        $nodeCmd = Get-Command node -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($null -eq $nodeCmd) { throw 'Node.js executable not found for project-viewer.html script check' }
        $viewerHtml = [IO.File]::ReadAllText($viewerHtmlPath, [Text.UTF8Encoding]::new($false, $true))
        $viewerScripts = [regex]::Matches($viewerHtml, '(?is)<script(?:\s[^>]*)?>(?<code>[\s\S]*?)</script>')
        if ($viewerScripts.Count -eq 0) { throw 'No <script> block found in scripts/project-viewer.html' }
        $vIdx = 0
        foreach ($m in $viewerScripts) {
            $vIdx++
            $tmpJs = Join-Path $temporaryRoot "gate-viewer-script-$vIdx.js"
            [IO.File]::WriteAllText($tmpJs, $m.Groups['code'].Value, [Text.UTF8Encoding]::new($false))
            try {
                & $nodeCmd.Source --check $tmpJs
                if ($LASTEXITCODE -ne 0) { throw "Embedded viewer script #$vIdx syntax check failed" }
            } finally {
                Remove-Item -LiteralPath $tmpJs -Force -ErrorAction SilentlyContinue
            }
        }
        $gateChecks.Add(@{ name = 'viewer-html-js'; status = 'PASS'; required = $true })
    }

    & (Join-Path $repoRoot 'scripts/verify-npm-lockfiles.ps1') -ProjectRoot $repoRoot
    $gateChecks.Add(@{ name = 'npm-lockfiles'; status = 'PASS'; required = $true })
    $managedNpmPackages = @('desktop', 'orchestrator', 'control-center') | ForEach-Object { Join-Path $repoRoot $_ }
    & (Join-Path $repoRoot 'scripts/verify-npm-quarantine.ps1') -PackageRoot $managedNpmPackages
    $gateChecks.Add(@{ name = 'npm-quarantine'; status = 'PASS'; required = $true })
    & (Join-Path $repoRoot 'scripts/verify-studio-registry.ps1') -RepoRoot $repoRoot
    if ($LASTEXITCODE -ne 0) { throw "verify-studio-registry.ps1 failed with exit code $LASTEXITCODE" }
    $gateChecks.Add(@{ name = 'studio-registry'; status = 'PASS'; required = $true })
    & (Join-Path $repoRoot 'scripts/verify-architecture-budget.ps1') -RepoRoot $repoRoot
    if ($LASTEXITCODE -ne 0) { throw "verify-architecture-budget.ps1 failed with exit code $LASTEXITCODE" }
    $gateChecks.Add(@{ name = 'architecture-budget'; status = 'PASS'; required = $true })
    & (Join-Path $repoRoot 'scripts/verify-v2-readiness.ps1') -RepoRoot $repoRoot
    if ($LASTEXITCODE -ne 0) { throw "verify-v2-readiness.ps1 failed with exit code $LASTEXITCODE" }
    $gateChecks.Add(@{ name = 'v2-readiness'; status = 'PASS'; required = $true })
    & node (Join-Path $repoRoot 'scripts/verify-layer-boundaries.mjs') --repo-root $repoRoot
    if ($LASTEXITCODE -ne 0) { throw "verify-layer-boundaries.mjs failed with exit code $LASTEXITCODE" }
    $gateChecks.Add(@{ name = 'layer-boundaries'; status = 'PASS'; required = $true })
    $swStage = [Diagnostics.Stopwatch]::StartNew()
    & node (Join-Path $repoRoot 'scripts/verify-guard-reachability.mjs') --repo-root $repoRoot
    if ($LASTEXITCODE -ne 0) { throw "verify-guard-reachability.mjs failed with exit code $LASTEXITCODE" }
    $gateChecks.Add(@{ name = 'guard-reachability'; status = 'PASS'; required = $true })
    & node (Join-Path $repoRoot 'scripts/verify-no-shelfware.mjs') --repo-root $repoRoot --baseline (Join-Path $repoRoot 'config/shelfware-baseline.json') --mode block
    if ($LASTEXITCODE -ne 0) { throw "verify-no-shelfware.mjs failed with exit code $LASTEXITCODE" }
    $gateChecks.Add(@{ name = 'no-shelfware'; status = 'PASS'; required = $true })
    & node (Join-Path $repoRoot 'tests/gate-attacks/run-gate-attacks.mjs')
    if ($LASTEXITCODE -ne 0) { throw "tests/gate-attacks/run-gate-attacks.mjs failed with exit code $LASTEXITCODE" }
    $gateChecks.Add(@{ name = 'gate-attack-corpus'; status = 'PASS'; required = $true })
    & node --test (Join-Path $repoRoot 'tests/pbt/zero-escape-pbt.test.mjs')
    if ($LASTEXITCODE -ne 0) { throw "tests/pbt/zero-escape-pbt.test.mjs failed with exit code $LASTEXITCODE" }
    $gateChecks.Add(@{ name = 'micro-pbt'; status = 'PASS'; required = $true })
    & node (Join-Path $repoRoot 'scripts/verify-memory-kb-hygiene.mjs') --hygiene --repo-root $repoRoot
    if ($LASTEXITCODE -ne 0) { throw "verify-memory-kb-hygiene.mjs failed with exit code $LASTEXITCODE" }
    $gateChecks.Add(@{ name = 'memory-kb-hygiene'; status = 'PASS'; required = $true })
    & node (Join-Path $repoRoot 'scripts/verify-test-oracles.mjs') --self-test
    if ($LASTEXITCODE -ne 0) { throw "verify-test-oracles.mjs --self-test failed with exit code $LASTEXITCODE" }
    & node (Join-Path $repoRoot 'scripts/verify-test-oracles.mjs') --repo-root $repoRoot --mode block --baseline (Join-Path $repoRoot 'config/test-oracle-baseline.json')
    if ($LASTEXITCODE -ne 0) { throw "verify-test-oracles.mjs block failed with exit code $LASTEXITCODE" }
    $gateChecks.Add(@{ name = 'test-oracles'; status = 'PASS'; required = $true })
    & node (Join-Path $repoRoot 'scripts/df-defect-immunity.mjs') --self-test
    if ($LASTEXITCODE -ne 0) { throw "df-defect-immunity.mjs --self-test failed with exit code $LASTEXITCODE" }
    & node (Join-Path $repoRoot 'scripts/df-defect-immunity.mjs') --repo-root $repoRoot --mode block
    if ($LASTEXITCODE -ne 0) { throw "df-defect-immunity.mjs block failed with exit code $LASTEXITCODE" }
    $gateChecks.Add(@{ name = 'defect-immunity'; status = 'PASS'; required = $true })
    & node (Join-Path $repoRoot 'scripts/ze-quick.mjs') --self-test
    if ($LASTEXITCODE -ne 0) { throw "ze-quick.mjs --self-test failed with exit code $LASTEXITCODE" }
    & node (Join-Path $repoRoot 'scripts/ze-quick.mjs') --repo-root $repoRoot
    if ($LASTEXITCODE -ne 0) { throw "ze-quick.mjs live repo check failed with exit code $LASTEXITCODE" }
    & node (Join-Path $repoRoot 'scripts/validate-post-task.mjs') --self-test
    if ($LASTEXITCODE -ne 0) { throw "validate-post-task.mjs --self-test failed with exit code $LASTEXITCODE" }
    $gateChecks.Add(@{ name = 'ze-quick-post-task'; status = 'PASS'; required = $true })
    & node (Join-Path $repoRoot 'scripts/verify-diff-mutation.mjs') --self-test
    if ($LASTEXITCODE -ne 0) { throw "verify-diff-mutation.mjs --self-test failed with exit code $LASTEXITCODE" }
    & node (Join-Path $repoRoot 'scripts/plan.mjs') --self-test
    if ($LASTEXITCODE -ne 0) { throw "plan.mjs --self-test failed with exit code $LASTEXITCODE" }
    & node (Join-Path $repoRoot 'scripts/verify-escape-coverage.mjs') --repo-root $repoRoot
    if ($LASTEXITCODE -ne 0) { throw "verify-escape-coverage.mjs failed with exit code $LASTEXITCODE" }
    $gateChecks.Add(@{ name = 'zero-escape-w3-gates'; status = 'PASS'; required = $true })
    & node (Join-Path $repoRoot 'scripts/build-task-packet.mjs') --self-test
    if ($LASTEXITCODE -ne 0) { throw "build-task-packet.mjs --self-test failed with exit code $LASTEXITCODE" }
    & node (Join-Path $repoRoot 'scripts/verify-review-attestation.mjs') --self-test
    if ($LASTEXITCODE -ne 0) { throw "verify-review-attestation.mjs --self-test failed with exit code $LASTEXITCODE" }
    & node (Join-Path $repoRoot 'scripts/ze-ratchet.mjs') --self-test
    if ($LASTEXITCODE -ne 0) { throw "ze-ratchet.mjs --self-test failed with exit code $LASTEXITCODE" }
    $null = & node (Join-Path $repoRoot 'scripts/ze-ratchet.mjs') --repo-root $repoRoot
    if ($LASTEXITCODE -ne 0) { throw "ze-ratchet.mjs live check failed with exit code $LASTEXITCODE" }
    & node (Join-Path $repoRoot 'scripts/verify-memory-kb-hygiene.mjs') --self-test
    if ($LASTEXITCODE -ne 0) { throw "verify-memory-kb-hygiene.mjs --self-test failed with exit code $LASTEXITCODE" }
    & node (Join-Path $repoRoot 'scripts/verify-diff-checkwash.mjs') --self-test
    if ($LASTEXITCODE -ne 0) { throw "verify-diff-checkwash.mjs --self-test failed with exit code $LASTEXITCODE" }
    $gateChecks.Add(@{ name = 'zero-escape-w4-m4-gates'; status = 'PASS'; required = $true })
    & (Join-Path $repoRoot 'scripts/verify-audit-registry.ps1') -RepoRoot $repoRoot
    if ($LASTEXITCODE -ne 0) { throw "verify-audit-registry.ps1 failed with exit code $LASTEXITCODE" }
    $gateChecks.Add(@{ name = 'audit-registry'; status = 'PASS'; required = $true })
    & (Join-Path $repoRoot 'scripts/verify-anti-fake-green.ps1') -RepoRoot $repoRoot -ScanRepoDefaults -Mode Block
    if ($LASTEXITCODE -ne 0) { throw "verify-anti-fake-green.ps1 failed with exit code $LASTEXITCODE" }
    $gateChecks.Add(@{ name = 'anti-fake-green'; status = 'PASS'; required = $true })
    $swStage.Stop()
    Write-Output ("QUALITY-GATE-TIMING: stage=zero-escape-static ms={0}" -f $swStage.ElapsedMilliseconds)

    Write-Output 'QUALITY-GATE: running regression checks'
    & $pwsh -NoLogo -NoProfile -File (Join-Path $repoRoot 'tests/quality-gate-regressions.ps1') -TempRoot $temporaryRoot
    $testExit = $LASTEXITCODE
    if ($testExit -ne 0) {
        throw "quality-gate-regressions.ps1 failed with exit code $testExit"
    }
    $gateChecks.Add(@{ name = 'quality-gate-regressions'; status = 'PASS'; required = $true })

    if ($env:GITHUB_EVENT_NAME -ne 'pull_request') {
        Write-Output 'NOT APPLICABLE: hosted PR merge-result assertion requires pull_request event (enforced by verify-pr-merge-result.ps1 in CI)'
    }
    Write-Output 'QUALITY-GATE: checking local knowledge and pinned rules'
    & $pwsh -NoLogo -NoProfile -File (Join-Path $repoRoot 'scripts/kb.ps1') check
    if ($LASTEXITCODE -ne 0) { throw 'Knowledge integrity check failed' }
    $gateChecks.Add(@{ name = 'kb-check'; status = 'PASS'; required = $true })
    }

    $manifest = $null
    $actionlint = $null
    $gitleaks = $null
    $gitleaksArchive = ''
    $tempRootArgs = @('-TempRoot', $temporaryRoot)
    # Empirical Longest-Processing-Time-First (LPT) order (heavy suites first, keeping df-cli before kb-regressions).
    $parallelSuites = @(
        @{ Script = 'tests/df-cli-regressions.ps1'; Args = @() }
        @{ Script = 'tests/git-object-secret-scan-regressions.ps1'; Args = @() }
        @{ Script = 'tests/kb-regressions.ps1'; Args = $tempRootArgs }
        @{ Script = 'tests/task-worktree-regressions.ps1'; Args = $tempRootArgs; IsolateConsole = $true }
        @{ Script = 'tests/ide-cache-regressions.ps1'; Args = $tempRootArgs }
        @{ Script = 'tests/df-e2e-blackbox-regressions.ps1'; Args = @(if ($ObserveFirstGoTest) { '-ObserveFirstGoTest' }) }
        @{ Script = 'tests/df-desk-checks.ps1'; Args = @() }
        @{ Script = 'tests/kb2-regressions.ps1'; Args = @() }
        @{ Script = 'tests/df-factory-regressions.ps1'; Args = @() }
        @{ Script = 'tests/desktop-installer-checks.ps1'; Args = @() }
        @{ Script = 'tests/git-identity-regressions.ps1'; Args = $tempRootArgs }
        @{ Script = 'tests/task-scope-regressions.ps1'; Args = $tempRootArgs; IsolateConsole = $true }
        @{ Script = 'tests/df-backup-regressions.ps1'; Args = @() }
        @{ Script = 'tests/df-docs-and-gc-regressions.ps1'; Args = @() }
        @{ Script = 'tests/project-viewer-regressions.ps1'; Args = $tempRootArgs }
        @{ Script = 'tests/df-handover-regressions.ps1'; Args = @() }
        @{ Script = 'tests/df-template-feedback-regressions.ps1'; Args = @() }
        @{ Script = 'tests/df-deps-regressions.ps1'; Args = @() }
        @{ Script = 'tests/df-mcp-regressions.ps1'; Args = @() }
        @{ Script = 'tests/df-design-regressions.ps1'; Args = @() }
        @{ Script = 'tests/pr-merge-result-regressions.ps1'; Args = $tempRootArgs }
        @{ Script = 'tests/df-profile-regressions.ps1'; Args = @() }
        @{ Script = 'tests/push-size-regressions.ps1'; Args = @() }
        @{ Script = 'tests/project-velocity-regressions.ps1'; Args = $tempRootArgs }
        @{ Script = 'tests/project-cbr-fx-regressions.ps1'; Args = $tempRootArgs }
        @{ Script = 'tests/orch-isolation-and-delivery.ps1'; Args = @() }
        @{ Script = 'tests/project-decision-journal-regressions.ps1'; Args = $tempRootArgs }
        @{ Script = 'tests/github-merge-regressions.ps1'; Args = @() }
        @{ Script = 'tests/project-remaining-work-regressions.ps1'; Args = @() }
        @{ Script = 'tests/project-merge-history-regressions.ps1'; Args = $tempRootArgs }
        @{ Script = 'tests/project-viewer-ui-regressions.ps1'; Args = @() }
        @{ Script = 'tests/project-forecast-regressions.ps1'; Args = @() }
        @{ Script = 'tests/project-cost-regressions.ps1'; Args = @() }
        @{ Script = 'tests/project-progress-regressions.ps1'; Args = @() }
        @{ Script = 'tests/project-period-result-regressions.ps1'; Args = @() }
        @{ Script = 'tests/df-audit-registry-checks.ps1'; Args = @() }
        @{ Script = 'tests/df-anti-fake-green-checks.ps1'; Args = @() }
        @{ Script = 'tests/df-layer-boundary-checks.ps1'; Args = @('-SkipLiveDuplicates') }
    ) | ForEach-Object {
        [pscustomobject]@{
            Name           = [IO.Path]::GetFileName($_.Script)
            Path           = Join-Path $repoRoot $_.Script
            Args           = $_.Args
            IsolateConsole = ($_.ContainsKey('IsolateConsole') -and [bool]$_['IsolateConsole'])
        }
    }
    $discoveredSuites = @(Get-ChildItem -LiteralPath (Join-Path $repoRoot 'tests') -Filter '*.ps1' -File |
        Where-Object {
            $_.Name -cne 'quality-gate-regressions.ps1' -and
            ($_.Name -like '*-regressions.ps1' -or $_.Name -like 'desktop-*.ps1' -or $_.Name -like 'orch-*.ps1')
        } | Select-Object -ExpandProperty Name)
    $registeredNames = @($parallelSuites | ForEach-Object Name)
    $unregisteredSuites = @($discoveredSuites | Where-Object { $_ -cnotin $registeredNames })
    if ($unregisteredSuites.Count -gt 0) {
        throw ('QUALITY-GATE: unregistered regression suite(s): ' + ($unregisteredSuites -join ', '))
    }
    $discoveredChecks = @(Get-ChildItem -LiteralPath (Join-Path $repoRoot 'tests') -Filter '*-checks.ps1' -File |
        Select-Object -ExpandProperty Name)
    if ($discoveredChecks.Count -gt 0) {
        $invokedCheckNames = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
        foreach ($suite in $parallelSuites) {
            $parseTokens = $null; $parseErrs = $null
            $ast = [Management.Automation.Language.Parser]::ParseFile($suite.Path, [ref]$parseTokens, [ref]$parseErrs)
            $varToCheck = @{}
            foreach ($assign in $ast.FindAll({ param($n) $n -is [Management.Automation.Language.AssignmentStatementAst] }, $true)) {
                if ($assign.Left -is [Management.Automation.Language.VariableExpressionAst]) {
                    $rhsText = $assign.Right.Extent.Text
                    foreach ($c in $discoveredChecks) {
                        if ($rhsText.IndexOf($c, [StringComparison]::OrdinalIgnoreCase) -ge 0) {
                            $varToCheck[$assign.Left.VariablePath.UserPath] = $c
                        }
                    }
                }
            }
            foreach ($cmd in $ast.FindAll({ param($n) $n -is [Management.Automation.Language.CommandAst] }, $true)) {
                foreach ($strAst in $cmd.FindAll({ param($n) $n -is [Management.Automation.Language.StringConstantExpressionAst] }, $true)) {
                    foreach ($c in $discoveredChecks) {
                        if ($strAst.Value.EndsWith($c, [StringComparison]::OrdinalIgnoreCase)) {
                            [void]$invokedCheckNames.Add($c)
                        }
                    }
                }
                foreach ($vAst in $cmd.FindAll({ param($n) $n -is [Management.Automation.Language.VariableExpressionAst] }, $true)) {
                    $vName = $vAst.VariablePath.UserPath
                    if ($varToCheck.ContainsKey($vName)) {
                        [void]$invokedCheckNames.Add($varToCheck[$vName])
                    }
                }
            }
        }
        $uncoveredChecks = @($discoveredChecks | Where-Object {
            ($_ -cnotin $registeredNames) -and (-not $invokedCheckNames.Contains($_))
        })
        if ($uncoveredChecks.Count -gt 0) {
            throw ('QUALITY-GATE: uncovered checks script(s): ' + ($uncoveredChecks -join ', '))
        }
    }
    $selectedSuites = if ($SkipRegressionSuites) {
        @()
    } elseif ($SuiteShardTotal -gt 1) {
        @(Select-RegressionSuiteShard -Suites $parallelSuites -ShardIndex $SuiteShardIndex -ShardTotal $SuiteShardTotal)
    } else {
        @($parallelSuites)
    }
    $needsSecretScanTool = @($selectedSuites | Where-Object { $_.Name -ceq 'git-object-secret-scan-regressions.ps1' }).Count -gt 0
    # Always ensure pinned gitleaks exists in $toolCacheRoot (task-worktree-regressions pre-commit hooks invoke scan-git-objects.ps1).
    $manifest = Get-Content -LiteralPath (Join-Path $repoRoot 'config/security/tools.json') -Raw | ConvertFrom-Json
    $gitleaks = Get-PinnedExecutable -Tool $manifest.tools.gitleaks -Name 'gitleaks' -CacheRoot $toolCacheRoot
    $gitleaksArchive = Join-Path (Join-Path $toolCacheRoot 'gitleaks') ($manifest.tools.gitleaks.sha256.ToLowerInvariant() + '.zip')
    if ($SkipRegressionSuites) {
        Write-Output 'QUALITY-GATE: regression suite pool delegated to sharded CI jobs (-SkipRegressionSuites)'
        $gateChecks.Add(@{ name = 'regression-suites'; status = 'SKIPPED'; required = $false })
    } else {
        if ($selectedSuites.Count -eq 0) {
            throw "QUALITY-GATE: shard $SuiteShardIndex/$SuiteShardTotal selected 0 suites"
        }
        if ($needsSecretScanTool) {
            $secretScanArgs = @('-GitleaksPath', $gitleaks, '-GitleaksArchivePath', $gitleaksArchive, '-TempRoot', $temporaryRoot)
            foreach ($s in $selectedSuites) {
                if ($s.Name -ceq 'git-object-secret-scan-regressions.ps1') {
                    $s.Args = $secretScanArgs
                }
            }
        }
        if ($SuiteShardTotal -gt 1) {
            Write-Output ("QUALITY-GATE: running {0}/{1} regression suites (shard {2}/{3}; MaxParallel={4})" -f $selectedSuites.Count, $parallelSuites.Count, $SuiteShardIndex, $SuiteShardTotal, $MaxParallel)
        } else {
            Write-Output ("QUALITY-GATE: running {0} regression suites (MaxParallel={1})" -f $selectedSuites.Count, $MaxParallel)
        }
        Invoke-RegressionSuitePool -PwshPath $pwsh -Suites $selectedSuites -Concurrency $MaxParallel -SuiteTempRoot $temporaryRoot -ReplaceTempRoot $temporaryRoot
        $gateChecks.Add(@{ name = 'regression-suites'; status = 'PASS'; required = $true })
    }

    if (-not $SuitesOnly) {

    $orchPkg = Join-Path $repoRoot 'orchestrator/package.json'
    $desktopPkg = Join-Path $repoRoot 'desktop/package.json'
    if ((Test-Path -LiteralPath $orchPkg -PathType Leaf) -or (Test-Path -LiteralPath $desktopPkg -PathType Leaf)) {
        $rtPolicy = Get-Content -LiteralPath (Join-Path $repoRoot 'config/runtime-support.json') -Raw | ConvertFrom-Json
        $minNode = [version]$rtPolicy.node.minimumVersion
        $nodeCmd = Get-Command node -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
        $rawNode = if ($nodeCmd) { ((& $nodeCmd.Source --version) -join '').Trim() } else { '' }
        if (-not $nodeCmd -or $LASTEXITCODE -ne 0 -or $rawNode -notmatch 'v?(?<ver>\d+\.\d+\.\d+)' -or ([version]$Matches.ver -lt $minNode)) {
            throw "QUALITY-GATE: Node.js >= $minNode is required for orchestrator/desktop suites"
        }
        if (Test-Path -LiteralPath $orchPkg -PathType Leaf) {
            $orchTests = @(Get-ChildItem -LiteralPath (Join-Path $repoRoot 'orchestrator/test') -Filter '*.test.mjs' -File | Sort-Object Name | Select-Object -ExpandProperty FullName)
            if ($orchTests.Count -eq 0) { throw 'QUALITY-GATE: orchestrator/test/*.test.mjs missing' }
            Write-Output ("QUALITY-GATE: running ARBITER orchestrator node tests ({0} files)" -f $orchTests.Count)
            Push-Location (Join-Path $repoRoot 'orchestrator')
            try {
                Invoke-NativeChecked -Executable $nodeCmd.Source -Arguments (@('--disable-warning=ExperimentalWarning', '--test', '--test-timeout=60000') + $orchTests) -Label 'ARBITER orchestrator node tests'
            } finally {
                Pop-Location
            }
        }
        if (Test-Path -LiteralPath $desktopPkg -PathType Leaf) {
            $desktopTests = @(Get-ChildItem -LiteralPath (Join-Path $repoRoot 'desktop/test') -Filter '*.test.mjs' -File | Sort-Object Name | Select-Object -ExpandProperty FullName)
            if ($desktopTests.Count -eq 0) { throw 'QUALITY-GATE: desktop/test/*.test.mjs missing' }
            Write-Output ("QUALITY-GATE: running Desktop shell node tests ({0} files)" -f $desktopTests.Count)
            Push-Location (Join-Path $repoRoot 'desktop')
            try {
                Invoke-NativeChecked -Executable $nodeCmd.Source -Arguments (@('--test', '--test-timeout=60000') + $desktopTests) -Label 'Desktop shell node tests'
            } finally {
                Pop-Location
            }
        }
        $gateChecks.Add(@{ name = 'node-runtime-suites'; status = 'PASS'; required = $true })
    }

    $dsValidate = Join-Path $repoRoot 'control-center/design-system/validate.mjs'
    if (Test-Path -LiteralPath $dsValidate -PathType Leaf) {
        $nodeDsCmd = Get-Command node -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
        if (-not $nodeDsCmd) {
            throw 'QUALITY-GATE: Node.js is required for Design Engine self-gate'
        }
        Write-Output 'QUALITY-GATE: verifying Design Engine tokens & Anti-Slop self-audit'
        $dsSelfScript = @'
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const root = process.argv[1];
const dsDir = path.join(root, 'control-center', 'design-system');
const { buildTokens } = await import(pathToFileURL(path.join(dsDir, 'generate.mjs')).href);
const { lintSource } = await import(pathToFileURL(path.join(dsDir, 'validate.mjs')).href);
const { getComponentPackage } = await import(pathToFileURL(path.join(dsDir, 'registry-templates.mjs')).href);
const built = buildTokens();
if (built.errors.length > 0) throw new Error('TOKENS_BUILD_ERRORS:' + built.errors.join(';'));
const cssBytes = Buffer.byteLength(built.files['df-tokens.css'], 'utf8');
if (cssBytes > 22 * 1024) throw new Error('TOKENS_CSS_TOO_LARGE:' + cssBytes);
if (built.manifest.stats.multiAccentSchemes !== 18) throw new Error('SCHEMES_COUNT:' + built.manifest.stats.multiAccentSchemes);
const manifestPath = path.join(dsDir, 'dist', 'tokens.manifest.json');
if (fs.existsSync(manifestPath)) {
  const onDisk = fs.readFileSync(manifestPath, 'utf8');
  if (onDisk !== built.files['tokens.manifest.json']) throw new Error('TOKENS_MANIFEST_DRIFT');
}
const viewPath = path.join(root, 'control-center', 'src', 'ui', 'views', 'design-system-view.mjs');
const viewLint = lintSource(fs.readFileSync(viewPath, 'utf8'), viewPath);
if (viewLint.blockerCount > 0) throw new Error('VIEW_SLOP_BLOCKERS:' + JSON.stringify(viewLint.findings));
const reg = JSON.parse(fs.readFileSync(path.join(dsDir, 'registry.json'), 'utf8'));
for (const comp of reg.components) {
  const pkg = getComponentPackage(comp.id, { platform: 'web' });
  for (const f of pkg.files) {
    if (f.path.endsWith('.css') || f.path.endsWith('.ts')) {
      const r = lintSource(f.content, path.basename(f.path));
      if (r.blockerCount > 0) throw new Error(`TEMPLATE_BLOCKER:${comp.id}/${f.path}`);
    }
  }
}
console.log(`DESIGN-ENGINE-SELF-GATE=PASS cssBytes=${cssBytes} schemes=18 templates=${reg.components.length}`);
'@
        Invoke-NativeChecked -Executable $nodeDsCmd.Source -Arguments @('--input-type=module', '-e', $dsSelfScript, $repoRoot) -Label 'Design Engine self-gate'
        $gateChecks.Add(@{ name = 'design-engine-self-gate'; status = 'PASS'; required = $true })
    }

    Write-Output 'QUALITY-GATE: validating GitHub Actions workflow'
    if ($null -eq $manifest) {
        $manifest = Get-Content -LiteralPath (Join-Path $repoRoot 'config/security/tools.json') -Raw | ConvertFrom-Json
    }
    if ($null -eq $actionlint) {
        $actionlint = Get-PinnedExecutable -Tool $manifest.tools.actionlint -Name 'actionlint' -CacheRoot $toolCacheRoot
    }
    if ($null -eq $gitleaks) {
        throw 'QUALITY-GATE: gitleaks executable was not initialized'
    }
    Invoke-NativeChecked -Executable $actionlint -Arguments @('-no-color') -Label 'actionlint'
    Write-Output 'PASS: actionlint'
    $gateChecks.Add(@{ name = 'actionlint'; status = 'PASS'; required = $true })

    Write-Output 'QUALITY-GATE: scanning current files and Git history for secrets'
    Invoke-NativeChecked -Executable $gitleaks -Arguments @('dir', '--redact=100', '--no-banner', $repoRoot) -Label 'Gitleaks working-tree scan'

    $repositoryConfig = Get-Content -LiteralPath (Join-Path $repoRoot 'config/github/repository.json') -Raw | ConvertFrom-Json
    if ($RemoteName) {
        $expectedRemoteUrl = 'https://github.com/' + $repositoryConfig.repository + '.git'
        if ($RemoteName -cne 'origin' -or $RemoteUrl -cne $expectedRemoteUrl) {
            throw 'Push destination does not match the configured origin repository'
        }
    }

    $insideWorkTree = & git --no-pager rev-parse --is-inside-work-tree 2>$null
    $insideWorkTreeExit = $LASTEXITCODE
    if ($insideWorkTreeExit -ne 0 -or ($insideWorkTree -join '').Trim() -ne 'true') {
        throw 'Git history scan requires a valid non-bare worktree'
    }
    $head = & git --no-pager rev-parse --verify 'HEAD^{commit}' 2>$null
    $headExit = $LASTEXITCODE
    $refs = @(& git --no-pager for-each-ref '--format=%(objectname)' 2>$null)
    $refsExit = $LASTEXITCODE
    if ($refsExit -ne 0) { throw 'Could not enumerate Git refs for secret scanning' }
    if ($headExit -eq 0 -and $head) {
        & git --no-pager log --format=%H --all HEAD *> $null
        if ($LASTEXITCODE -ne 0) { throw 'Git could not enumerate HEAD and ref history for secret scanning' }
        Invoke-NativeChecked -Executable $gitleaks -Arguments @('git', '--redact=100', '--no-banner', '--log-opts=--all HEAD', $repoRoot) -Label 'Gitleaks reachable-history scan'
    } elseif ($refs.Count -gt 0) {
        & git --no-pager log --format=%H --all *> $null
        if ($LASTEXITCODE -ne 0) { throw 'Git could not enumerate ref history for secret scanning' }
        Invoke-NativeChecked -Executable $gitleaks -Arguments @('git', '--redact=100', '--no-banner', $repoRoot) -Label 'Gitleaks ref-history scan'
    } else {
        $headRef = & git --no-pager symbolic-ref --quiet HEAD 2>$null
        $symbolicExit = $LASTEXITCODE
        if ($symbolicExit -ne 0 -or ($headRef -join '') -notmatch '^refs/heads/[A-Za-z0-9._/-]+$') {
            throw 'Git history is unavailable and HEAD is not a valid unborn branch'
        }
        & git --no-pager show-ref --verify --quiet ($headRef -join '') 2>$null
        $branchRefExit = $LASTEXITCODE
        if ($branchRefExit -ne 1) { throw 'HEAD could not be resolved and is not a clean unborn branch' }
        Write-Output 'NOT APPLICABLE: no commits or refs exist yet on the valid unborn branch.'
    }

    $normalizedPushRanges = [System.Collections.Generic.List[string]]::new()
    $pushRangeLines = foreach ($rangeArgument in @($PushRange | Where-Object { -not [string]::IsNullOrWhiteSpace($_) })) {
        $rangeArgument -split '\r?\n'
    }
    foreach ($range in @($pushRangeLines | Where-Object { -not [string]::IsNullOrWhiteSpace($_) })) {
        if ($range -match '^(?<head>(?:[0-9a-f]{40}|[0-9a-f]{64}))$') {
            $headInput = $Matches.head
            $baseInput = $null
        } elseif ($range -match '^(?<base>(?:[0-9a-f]{40}|[0-9a-f]{64}))\.\.(?<head>(?:[0-9a-f]{40}|[0-9a-f]{64}))$') {
            $headInput = $Matches.head
            $baseInput = $Matches.base
        } else {
            throw 'Pre-push supplied an invalid commit range for secret scanning'
        }

        $headCommit = & git --no-pager rev-parse --verify ($headInput + '^{commit}') 2>$null
        if ($LASTEXITCODE -ne 0 -or -not $headCommit) { throw 'Pushed object does not resolve to a commit for secret scanning' }
        if ($baseInput) {
            $baseCommit = & git --no-pager rev-parse --verify ($baseInput + '^{commit}') 2>$null
            if ($LASTEXITCODE -ne 0 -or -not $baseCommit) { throw 'Remote base object is unavailable; fetch it before pushing' }
            $normalizedRange = ($baseCommit -join '') + '..' + ($headCommit -join '')
        } else {
            $normalizedRange = $headCommit -join ''
        }
        & git --no-pager rev-list --max-count=1 $normalizedRange *> $null
        if ($LASTEXITCODE -ne 0) { throw 'Git could not enumerate a pushed commit range for secret scanning' }
        if (-not $normalizedPushRanges.Contains($normalizedRange)) { $normalizedPushRanges.Add($normalizedRange) }
    }
    if ($normalizedPushRanges.Count -gt 0) {
        $pushLogOptions = '--no-textconv --full-history ' + ($normalizedPushRanges -join ' ')
        Invoke-NativeChecked -Executable $gitleaks -Arguments @('git', '--redact=100', '--no-banner', ('--log-opts=' + $pushLogOptions), $repoRoot) -Label 'Gitleaks pushed-history scan'
    }
    Write-Output 'QUALITY-GATE: scanning all Git objects for secrets'
    & (Join-Path $PSScriptRoot 'scan-git-objects.ps1') -RepositoryRoot $repoRoot -GitPath (Get-Command git).Source -GitleaksPath $gitleaks -GitleaksArchivePath $gitleaksArchive -TemporaryRoot $temporaryRoot -Quiet
    Write-Output 'PASS: Gitleaks working tree, reachable history, supplied push ranges and all objects'

    if (-not $BaseRef -and $env:PR_BASE_BRANCH) {
        $BaseRef = 'origin/' + $env:PR_BASE_BRANCH
    }
    if ($BaseRef) {
        if ($BaseRef.StartsWith('-')) {
            throw "QUALITY-GATE: invalid BaseRef: $BaseRef"
        }
        & git --no-pager merge-base --end-of-options $BaseRef HEAD *> $null
        if ($LASTEXITCODE -ne 0) {
            throw "Base ref is unavailable or unrelated: $BaseRef"
        }
        Invoke-NativeChecked -Executable (Get-Command git).Source -Arguments @('--no-pager','diff', '--check', "$BaseRef...HEAD") -Label 'git diff check'
        Write-Output "QUALITY-GATE: running diff-scoped Zero-Escape checks (plan + mutation classify-only + checkwash block) ($BaseRef...HEAD)"
        $nodeGate = Get-Command node -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
        if (-not $nodeGate) {
            throw 'QUALITY-GATE: Node.js is required for diff-scoped Zero-Escape checks'
        }
        Invoke-NativeChecked -Executable $nodeGate.Source -Arguments @((Join-Path $repoRoot 'scripts/plan.mjs'), '--base', $BaseRef) -Label 'plan.mjs diff planner'
        Invoke-NativeChecked -Executable $nodeGate.Source -Arguments @((Join-Path $repoRoot 'scripts/verify-diff-mutation.mjs'), '--repo-root', $repoRoot, '--base', $BaseRef, '--mode', 'shadow', '--budget-ms', '15000') -Label 'verify-diff-mutation.mjs shadow'
        Invoke-NativeChecked -Executable $nodeGate.Source -Arguments @((Join-Path $repoRoot 'scripts/verify-diff-checkwash.mjs'), '--base', $BaseRef, '--mode', 'block') -Label 'verify-diff-checkwash.mjs block'
        $gateChecks.Add(@{ name = 'diff-zero-escape'; status = 'PASS'; required = $true })
    }
    Invoke-NativeChecked -Executable (Get-Command git).Source -Arguments @('--no-pager','diff', '--check') -Label 'unstaged diff check'
    Invoke-NativeChecked -Executable (Get-Command git).Source -Arguments @('--no-pager','diff', '--cached', '--check') -Label 'staged diff check'
    $gateChecks.Add(@{ name = 'gitleaks-and-diff'; status = 'PASS'; required = $true })
    }

    Import-Module (Join-Path $PSScriptRoot 'lib/StudioWorkflow.psm1') -Force
    $aggResult = Test-DfGateChecksAggregate -Checks @($gateChecks)
    if (-not $aggResult.passed) {
        throw "QUALITY-GATE: aggregate gate check failed ($($aggResult.status))"
    }

    if ($env:DF_SKIP_AC_HOOK -ne '1' -and $env:CI -ne 'true') {
        try {
            $acTempPrefix = [IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\', '/') + [IO.Path]::DirectorySeparatorChar
            $acCustomTempPrefix = if ($temporaryBaseRoot) { [IO.Path]::GetFullPath($temporaryBaseRoot).TrimEnd('\', '/') + [IO.Path]::DirectorySeparatorChar } else { '' }
            $acResolvedRepo = if ($repoRoot) { [IO.Path]::GetFullPath($repoRoot) } else { '' }
            $acIsTempRepo = $acResolvedRepo -and (
                $acResolvedRepo.StartsWith($acTempPrefix, [StringComparison]::OrdinalIgnoreCase) -or
                ($acCustomTempPrefix -and $acResolvedRepo.StartsWith($acCustomTempPrefix, [StringComparison]::OrdinalIgnoreCase))
            )
            $acBin = Join-Path ([Environment]::GetFolderPath('UserProfile')) '.gemini\config\plugins\auto-calibrate\bin\ac.mjs'
            if (-not $acIsTempRepo -and (Test-Path -LiteralPath $acBin -PathType Leaf)) {
                $acNode = Get-Command node -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
                if ($null -ne $acNode) {
                    $acPending = if ($env:LOCALAPPDATA) { Join-Path $env:LOCALAPPDATA 'auto-calibrate\pending.jsonl' } else { '' }
                    if ($acPending -and (Test-Path -LiteralPath $acPending -PathType Leaf) -and (Get-Item -LiteralPath $acPending -ErrorAction SilentlyContinue).Length -gt 0) {
                        $pFlush = [Diagnostics.ProcessStartInfo]::new($acNode.Source)
                        $pFlush.UseShellExecute = $false; $pFlush.CreateNoWindow = $true
                        $pFlush.RedirectStandardOutput = $true; $pFlush.RedirectStandardError = $true
                        foreach ($a in @($acBin, 'flush', '--quiet')) { [void]$pFlush.ArgumentList.Add($a) }
                        $pf = [Diagnostics.Process]::Start($pFlush)
                        if ($null -ne $pf) { $null = $pf.StandardOutput.ReadToEndAsync(); $null = $pf.StandardError.ReadToEndAsync(); if (-not $pf.WaitForExit(4000)) { try { $pf.Kill($true) } catch {} }; $pf.Dispose() }
                    }
                    $pPass = [Diagnostics.ProcessStartInfo]::new($acNode.Source)
                    $pPass.UseShellExecute = $false; $pPass.CreateNoWindow = $true
                    $pPass.RedirectStandardOutput = $true; $pPass.RedirectStandardError = $true
                    foreach ($a in @($acBin, 'record-pass', '--check', 'quality-gate.ps1', '--scope', 'auto', '--json')) { [void]$pPass.ArgumentList.Add($a) }
                    $pp = [Diagnostics.Process]::Start($pPass)
                    if ($null -ne $pp) { $null = $pp.StandardOutput.ReadToEndAsync(); $null = $pp.StandardError.ReadToEndAsync(); if (-not $pp.WaitForExit(4000)) { try { $pp.Kill($true) } catch {} }; $pp.Dispose() }
                }
            }
        } catch {}
    }

    Write-Output 'NOT COVERED: template baseline has no selected product stack; Control Center, Desktop, and Orchestrator Node contours are covered by their own test/build gates.'
}
catch {
    $gateFailureMessage = $_.Exception.Message
    [Console]::Error.WriteLine('QUALITY-GATE=FAIL: ' + $gateFailureMessage)
    $gateExit = 1
    if ($env:DF_SKIP_JOURNAL_HOOK -ne '1' -and $env:CI -ne 'true') {
        try {
            $tempPrefix = [IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\', '/') + [IO.Path]::DirectorySeparatorChar
            $customTempPrefix = if ($temporaryBaseRoot) { [IO.Path]::GetFullPath($temporaryBaseRoot).TrimEnd('\', '/') + [IO.Path]::DirectorySeparatorChar } else { '' }
            $resolvedRepo = if ($repoRoot) { [IO.Path]::GetFullPath($repoRoot) } else { '' }
            $isTempRepo = $resolvedRepo -and (
                $resolvedRepo.StartsWith($tempPrefix, [StringComparison]::OrdinalIgnoreCase) -or
                ($customTempPrefix -and $resolvedRepo.StartsWith($customTempPrefix, [StringComparison]::OrdinalIgnoreCase))
            )
            $journalDataDir = if ($env:DF_CONTROL_DATA_DIR) {
                $env:DF_CONTROL_DATA_DIR
            } elseif ($env:PLUGIN_DATA) {
                $env:PLUGIN_DATA
            } else {
                $candData = Join-Path ([Environment]::GetFolderPath('UserProfile')) '.gemini\antigravity\plugin_data\df-control-center'
                if (Test-Path -LiteralPath $candData -PathType Container) { $candData } else { '' }
            }
            $journalCli = if ($resolvedRepo) { Join-Path $resolvedRepo 'control-center/scripts/improvement-journal-cli.mjs' } else { '' }
            if (-not $isTempRepo -and $journalDataDir -and $journalCli -and (Test-Path -LiteralPath $journalCli -PathType Leaf)) {
                $nodeBin = Get-Command node -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
                if ($null -ne $nodeBin) {
                    $msgB64 = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes([string]$gateFailureMessage))
                    $psi = [Diagnostics.ProcessStartInfo]::new($nodeBin.Source)
                    $psi.UseShellExecute = $false
                    $psi.CreateNoWindow = $true
                    $psi.RedirectStandardOutput = $true
                    $psi.RedirectStandardError = $true
                    foreach ($arg in @($journalCli, 'record-gate-failure', '--data-dir', $journalDataDir, '--gate', 'quality-gate', '--project-id', 'v2:main', '--message-b64', $msgB64)) {
                        [void]$psi.ArgumentList.Add($arg)
                    }
                    $proc = [Diagnostics.Process]::Start($psi)
                    if ($null -ne $proc) {
                        $null = $proc.StandardOutput.ReadToEndAsync()
                        $null = $proc.StandardError.ReadToEndAsync()
                        if (-not $proc.WaitForExit(8000)) {
                            try { $proc.Kill($true) } catch { $null = $_ }
                        }
                        $proc.Dispose()
                    }
                }
            }
        } catch {
            if ($env:DF_JOURNAL_HOOK_DEBUG -eq '1') {
                [Console]::Error.WriteLine('[journal-hook] ' + $_.Exception.Message)
            }
        }
    }
    if ($env:DF_SKIP_AC_HOOK -ne '1' -and $env:CI -ne 'true') {
        try {
            $acTempPrefix = [IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\', '/') + [IO.Path]::DirectorySeparatorChar
            $acCustomTempPrefix = if ($temporaryBaseRoot) { [IO.Path]::GetFullPath($temporaryBaseRoot).TrimEnd('\', '/') + [IO.Path]::DirectorySeparatorChar } else { '' }
            $acResolvedRepo = if ($repoRoot) { [IO.Path]::GetFullPath($repoRoot) } else { '' }
            $acIsTempRepo = $acResolvedRepo -and (
                $acResolvedRepo.StartsWith($acTempPrefix, [StringComparison]::OrdinalIgnoreCase) -or
                ($acCustomTempPrefix -and $acResolvedRepo.StartsWith($acCustomTempPrefix, [StringComparison]::OrdinalIgnoreCase))
            )
            $acBin = Join-Path ([Environment]::GetFolderPath('UserProfile')) '.gemini\config\plugins\auto-calibrate\bin\ac.mjs'
            if (-not $acIsTempRepo -and (Test-Path -LiteralPath $acBin -PathType Leaf)) {
                $acNode = Get-Command node -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
                if ($null -ne $acNode) {
                    $acErr = [string]$gateFailureMessage
                    if ($acErr.Length -gt 400) { $acErr = $acErr.Substring(0, 400) }
                    $pEp = [Diagnostics.ProcessStartInfo]::new($acNode.Source)
                    $pEp.UseShellExecute = $false; $pEp.CreateNoWindow = $true
                    $pEp.RedirectStandardOutput = $true; $pEp.RedirectStandardError = $true
                    foreach ($a in @($acBin, 'episode', 'capture', '--error', $acErr, '--repro', 'scripts/quality-gate.ps1', '--category', 'workflow')) { [void]$pEp.ArgumentList.Add($a) }
                    $pe = [Diagnostics.Process]::Start($pEp)
                    if ($null -ne $pe) { $null = $pe.StandardOutput.ReadToEndAsync(); $null = $pe.StandardError.ReadToEndAsync(); if (-not $pe.WaitForExit(3000)) { try { $pe.Kill($true) } catch {} }; $pe.Dispose() }
                }
            }
        } catch {}
    }
}
finally {
    if ($temporaryRootCreated) {
        try {
            Set-Location -LiteralPath $repoRoot
            Assert-DirectoryChainWithoutReparsePoints $temporaryRoot
            $marker = Get-Item -LiteralPath $ownershipMarker -Force -ErrorAction Stop
            if ($marker.PSIsContainer -or ($marker.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
                $marker.Length -ne $runId.Length -or [IO.File]::ReadAllText($ownershipMarker) -cne $runId) {
                throw 'Temporary directory ownership could not be verified.'
            }
            for ($cleanupAttempt = 1; $cleanupAttempt -le 5; $cleanupAttempt++) {
                try {
                    Remove-Item -LiteralPath $temporaryRoot -Recurse -Force -ErrorAction Stop
                    break
                } catch [IO.IOException], [UnauthorizedAccessException] {
                    if ($cleanupAttempt -ge 5) { throw }
                    Start-Sleep -Milliseconds 200
                }
            }
            if (Test-Path -LiteralPath $temporaryRoot -ErrorAction Stop) {
                throw 'Temporary directory still exists after cleanup.'
            }
        }
        catch {
            [Console]::Error.WriteLine("QUALITY-GATE=FAIL: cleanup of '$temporaryRoot': $($_.Exception.Message)")
            $gateExit = 1
        }
    }
}
if ($gateExit -eq 0) {
    if ($SkipRegressionSuites -and $env:GITHUB_ACTIONS -cne 'true' -and $SuiteShardTotal -eq 1) {
        Write-Output 'QUALITY-GATE=PASS-PARTIAL'
    } else {
        Write-Output 'QUALITY-GATE=PASS'
    }
}
exit $gateExit
