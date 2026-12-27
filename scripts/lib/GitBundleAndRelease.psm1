#Requires -Version 7.6
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$script:Utf8NoBom = [Text.UTF8Encoding]::new($false)

function Invoke-IsolatedGit {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$WorkingDirectory,
        [Parameter(Mandatory)][string[]]$Arguments,
        [int]$TimeoutSeconds = 120,
        [switch]$PreserveUserConfig
    )
    $gitCmd = Get-Command git -CommandType Application -ErrorAction Stop | Select-Object -First 1
    $psi = [Diagnostics.ProcessStartInfo]::new()
    $psi.FileName = $gitCmd.Source
    $psi.WorkingDirectory = $WorkingDirectory
    $psi.UseShellExecute = $false
    $psi.CreateNoWindow = $true
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.StandardOutputEncoding = [Text.Encoding]::UTF8
    $psi.StandardErrorEncoding = [Text.Encoding]::UTF8
    $prefixArgs = if ($PreserveUserConfig) {
        @()
    } else {
        @('-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=')
    }
    foreach ($arg in ($prefixArgs + $Arguments)) {
        $psi.ArgumentList.Add($arg)
    }
    foreach ($key in @($psi.Environment.Keys)) {
        if (([string]$key).StartsWith('GIT_', [StringComparison]::OrdinalIgnoreCase)) {
            $null = $psi.Environment.Remove([string]$key)
        }
    }
    if (-not $PreserveUserConfig) {
        $psi.Environment['GIT_CONFIG_NOSYSTEM'] = '1'
        $psi.Environment['GIT_CONFIG_GLOBAL'] = if ($IsWindows) { 'NUL' } else { '/dev/null' }
    }
    $psi.Environment['GIT_TERMINAL_PROMPT'] = '0'
    $psi.Environment['GIT_OPTIONAL_LOCKS'] = '0'

    $proc = [Diagnostics.Process]::new()
    $proc.StartInfo = $psi
    try {
        if (-not $proc.Start()) {
            throw 'ISOLATED_GIT_START_FAILED'
        }
        $outTask = $proc.StandardOutput.ReadToEndAsync()
        $errTask = $proc.StandardError.ReadToEndAsync()
        if (-not $proc.WaitForExit($TimeoutSeconds * 1000)) {
            try { $proc.Kill($true) } catch { }
            $null = $proc.WaitForExit(5000)
            throw "ISOLATED_GIT_TIMEOUT:${TimeoutSeconds}s"
        }
        $proc.WaitForExit()
        $null = $outTask.Wait(5000)
        $null = $errTask.Wait(5000)
        $stdout = if ($outTask.Status -eq [Threading.Tasks.TaskStatus]::RanToCompletion) { $outTask.GetAwaiter().GetResult() } else { '' }
        $stderr = if ($errTask.Status -eq [Threading.Tasks.TaskStatus]::RanToCompletion) { $errTask.GetAwaiter().GetResult() } else { '' }
        return [pscustomobject]@{
            ExitCode = $proc.ExitCode
            Output   = $stdout.Trim()
            Error    = $stderr.Trim()
        }
    } finally {
        $proc.Dispose()
    }
}

function Assert-NoReparsePointPath {
    [CmdletBinding()]
    param([Parameter(Mandatory)][string]$Path)
    $fullPath = [IO.Path]::GetFullPath($Path)
    $pathRoot = [IO.Path]::GetPathRoot($fullPath)
    if ([string]::IsNullOrWhiteSpace($pathRoot)) {
        throw "PATH_ROOT_INVALID:$fullPath"
    }
    $current = $pathRoot
    $parts = @($fullPath.Substring($pathRoot.Length) -split '[\\/]')
    foreach ($part in $parts) {
        if ([string]::IsNullOrWhiteSpace($part)) { continue }
        $current = Join-Path $current $part
        $item = Get-Item -LiteralPath $current -Force -ErrorAction SilentlyContinue
        if ($null -eq $item) { break }
        if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
            throw "REPARSE_POINT_FORBIDDEN:$current"
        }
    }
}

function Remove-SafeTempDirectory {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$TargetPath,
        [Parameter(Mandatory)][string]$AllowedParent
    )
    if (-not (Test-Path -LiteralPath $TargetPath -PathType Container)) { return }
    $resolvedTarget = [IO.Path]::GetFullPath((Resolve-Path -LiteralPath $TargetPath).ProviderPath).TrimEnd('\', '/')
    $parentPrefix = [IO.Path]::GetFullPath($AllowedParent).TrimEnd('\', '/') + [IO.Path]::DirectorySeparatorChar
    if (-not $resolvedTarget.StartsWith($parentPrefix, [StringComparison]::OrdinalIgnoreCase)) {
        throw "TEMP_CLEANUP_ESCAPE_FORBIDDEN:$resolvedTarget"
    }
    $item = Get-Item -LiteralPath $resolvedTarget -Force
    if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
        throw "TEMP_CLEANUP_REPARSE_FORBIDDEN:$resolvedTarget"
    }
    Remove-Item -LiteralPath $resolvedTarget -Recurse -Force -ErrorAction Stop
}

function Test-DfGitBundleRestore {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$BundlePath,
        [Parameter(Mandatory)][string]$RestoreRoot,
        [Parameter(Mandatory)][string]$SourceRoot
    )
    Assert-NoReparsePointPath -Path $RestoreRoot
    $resolvedRestoreRoot = [IO.Path]::GetFullPath((Resolve-Path -LiteralPath $RestoreRoot).ProviderPath).TrimEnd('\', '/')
    $restorePath = Join-Path $resolvedRestoreRoot ('.df-restore-' + [guid]::NewGuid().ToString('N').Substring(0, 20))
    try {
        $headsRes = Invoke-IsolatedGit -WorkingDirectory $resolvedRestoreRoot -Arguments @('bundle', 'list-heads', $BundlePath)
        if ($headsRes.ExitCode -ne 0 -or [string]::IsNullOrWhiteSpace($headsRes.Output)) {
            throw 'BUNDLE_LIST_HEADS_EMPTY'
        }
        $heads = @($headsRes.Output -split "`r?`n" | Where-Object { $_ })

        $cloneRes = Invoke-IsolatedGit -WorkingDirectory $resolvedRestoreRoot -Arguments @('clone', '--quiet', '--no-hardlinks', $BundlePath, $restorePath)
        if ($cloneRes.ExitCode -ne 0) {
            throw "BUNDLE_CLONE_FAILED:$($cloneRes.Error)"
        }

        $verifiedRefs = 0
        foreach ($line in $heads) {
            if ($line -notmatch '^([0-9a-fA-F]{40,64})\s+(refs/(?:heads|tags)/\S+)$') { continue }
            $expectedHash = $Matches[1].ToLowerInvariant()
            $refName = $Matches[2]
            $restoreRef = if ($refName.StartsWith('refs/heads/', [StringComparison]::Ordinal)) {
                'refs/remotes/origin/' + $refName.Substring('refs/heads/'.Length)
            } else {
                $refName
            }
            $actualRes = Invoke-IsolatedGit -WorkingDirectory $restorePath -Arguments @('rev-parse', '--verify', ($restoreRef + '^{object}'))
            if ($actualRes.ExitCode -ne 0 -or $actualRes.Output.ToLowerInvariant() -cne $expectedHash) {
                throw "BUNDLE_REF_MISMATCH:$refName"
            }
            $verifiedRefs++
        }

        $sourceHeadRes = Invoke-IsolatedGit -WorkingDirectory $SourceRoot -Arguments @('rev-parse', '--verify', 'HEAD')
        if ($sourceHeadRes.ExitCode -ne 0) {
            throw 'BUNDLE_SOURCE_HEAD_MISSING'
        }
        $sourceHead = $sourceHeadRes.Output.ToLowerInvariant()

        $checkoutRes = Invoke-IsolatedGit -WorkingDirectory $restorePath -Arguments @('checkout', '--quiet', '--detach', $sourceHead)
        if ($checkoutRes.ExitCode -ne 0) {
            throw 'BUNDLE_CHECKOUT_FAILED'
        }
        $restoredHeadRes = Invoke-IsolatedGit -WorkingDirectory $restorePath -Arguments @('rev-parse', '--verify', 'HEAD')
        if ($restoredHeadRes.ExitCode -ne 0 -or $restoredHeadRes.Output.ToLowerInvariant() -cne $sourceHead) {
            throw 'BUNDLE_RESTORED_HEAD_MISMATCH'
        }
        $fsckRes = Invoke-IsolatedGit -WorkingDirectory $restorePath -Arguments @('fsck', '--full', '--strict')
        if ($fsckRes.ExitCode -ne 0) {
            throw "BUNDLE_FSCK_FAILED:$($fsckRes.Error)"
        }
        return [ordered]@{
            status       = 'pass'
            verifiedRefs = $verifiedRefs
            headSha      = $sourceHead
            fsckClean    = $true
        }
    } finally {
        Remove-SafeTempDirectory -TargetPath $restorePath -AllowedParent $resolvedRestoreRoot
    }
}

function Invoke-DfGitBundleBackup {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$ProjectRoot,
        [Parameter(Mandatory)][string]$Destination,
        [ValidateRange(0, 1000)][int]$Keep = 20,
        [switch]$TestRestore,
        [string]$TempRoot
    )
    $resolvedProject = [IO.Path]::GetFullPath((Resolve-Path -LiteralPath $ProjectRoot -ErrorAction Stop).ProviderPath)
    $destFull = [IO.Path]::GetFullPath($Destination)
    Assert-NoReparsePointPath -Path $resolvedProject
    Assert-NoReparsePointPath -Path $destFull

    $sep = [IO.Path]::DirectorySeparatorChar
    $projPrefix = $resolvedProject.TrimEnd($sep) + $sep
    $destPrefix = $destFull.TrimEnd($sep) + $sep
    if ($destPrefix.StartsWith($projPrefix, [StringComparison]::OrdinalIgnoreCase)) {
        throw 'BUNDLE_DEST_INSIDE_PROJECT'
    }

    $topCheck = Invoke-IsolatedGit -WorkingDirectory $resolvedProject -Arguments @('rev-parse', '--show-toplevel')
    if ($topCheck.ExitCode -ne 0 -or [string]::IsNullOrWhiteSpace($topCheck.Output)) {
        throw 'BUNDLE_NOT_A_GIT_REPO'
    }
    $topFull = [IO.Path]::GetFullPath($topCheck.Output).TrimEnd($sep, '/')
    if (-not [string]::Equals($topFull, $resolvedProject.TrimEnd($sep, '/'), [StringComparison]::OrdinalIgnoreCase)) {
        throw 'BUNDLE_SUBDIR_NOT_ALLOWED'
    }
    $headCheck = Invoke-IsolatedGit -WorkingDirectory $resolvedProject -Arguments @('rev-parse', '--verify', 'HEAD')
    if ($headCheck.ExitCode -ne 0) {
        throw 'BUNDLE_NO_HEAD_COMMIT'
    }
    $statusCheck = Invoke-IsolatedGit -WorkingDirectory $resolvedProject -Arguments @('status', '--porcelain')
    if ($statusCheck.ExitCode -ne 0) {
        throw "BUNDLE_STATUS_FAILED:$($statusCheck.ExitCode)"
    }
    $dirtyWarning = -not [string]::IsNullOrWhiteSpace($statusCheck.Output)

    $projectName = Split-Path -Leaf $resolvedProject
    $pathBytes = $script:Utf8NoBom.GetBytes($resolvedProject.ToLowerInvariant())
    $pathHash = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($pathBytes)).ToLowerInvariant()
    $projectNamespace = $pathHash.Substring(0, 12)
    $targetDir = Join-Path $destFull ("{0}_{1}" -f $projectName, $projectNamespace)
    $stamp = Get-Date -Format 'yyyy-MM-dd_HHmmss_fff'
    $bundlePrefix = "{0}_{1}_" -f $projectName, $projectNamespace
    $bundlePath = Join-Path $targetDir ("{0}{1}.bundle" -f $bundlePrefix, $stamp)
    $partialPath = "$bundlePath." + [guid]::NewGuid().ToString('N').Substring(0, 12) + '.partial.bundle'
    $ownsPartial = $false

    [void][IO.Directory]::CreateDirectory($targetDir)
    Assert-NoReparsePointPath -Path $targetDir

    $lockPath = Join-Path $targetDir '.lock'
    $lock = $null
    try {
        try {
            $lock = [IO.File]::Open($lockPath, [IO.FileMode]::OpenOrCreate, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None)
        } catch [IO.IOException] {
            if (($_.Exception.HResult -band 0xFFFF) -in @(32, 33)) {
                throw "BUNDLE_LOCK_BUSY:$lockPath"
            }
            throw
        }

        $ownsPartial = $true
        $createRes = Invoke-IsolatedGit -WorkingDirectory $resolvedProject -Arguments @('bundle', 'create', $partialPath, '--all', 'HEAD')
        if ($createRes.ExitCode -ne 0) {
            throw "BUNDLE_CREATE_FAILED:$($createRes.Error)"
        }

        $verifyTempRoot = if ([string]::IsNullOrWhiteSpace($TempRoot)) { [IO.Path]::GetTempPath() } else { [IO.Path]::GetFullPath($TempRoot) }
        Assert-NoReparsePointPath -Path $verifyTempRoot
        $verifyTempDir = $null
        $verifyBundle = $partialPath
        $restoreInfo = $null
        try {
            if ($partialPath.Length -ge 240 -or $TestRestore) {
                $verifyTempDir = Join-Path $verifyTempRoot ('df-bv-' + [guid]::NewGuid().ToString('N').Substring(0, 16))
                [void][IO.Directory]::CreateDirectory($verifyTempDir)
                Assert-NoReparsePointPath -Path $verifyTempDir
                if ($partialPath.Length -ge 240) {
                    $verifyBundle = Join-Path $verifyTempDir 'v.bundle'
                    [IO.File]::Copy($partialPath, $verifyBundle, $false)
                }
            }

            $verifyRes = Invoke-IsolatedGit -WorkingDirectory $resolvedProject -Arguments @('bundle', 'verify', $verifyBundle)
            if ($verifyRes.ExitCode -ne 0) {
                $reason = if ($verifyRes.Error) { $verifyRes.Error } else { $verifyRes.Output }
                $reason = [regex]::Replace($reason, '(?i)(?:[A-Z]:[\\/]|\\\\)[^\s''"]+', '[path]')
                if ($reason.Length -gt 200) { $reason = $reason.Substring(0, 200) }
                throw "BUNDLE_VERIFY_FAILED:$reason"
            }

            if ($TestRestore) {
                $restoreInfo = Test-DfGitBundleRestore -BundlePath $verifyBundle -RestoreRoot $verifyTempDir -SourceRoot $resolvedProject
            }
        } finally {
            if ($verifyTempDir) {
                Remove-SafeTempDirectory -TargetPath $verifyTempDir -AllowedParent $verifyTempRoot
            }
        }

        [IO.File]::Move($partialPath, $bundlePath, $false)

        $prunedCount = 0
        if ($Keep -gt 0) {
            $ownedRx = '^' + [regex]::Escape($bundlePrefix) + '\d{4}-\d{2}-\d{2}_\d{6}_\d{3}\.bundle$'
            $existing = @(Get-ChildItem -LiteralPath $targetDir -Filter '*.bundle' -File |
                Where-Object { $_.Name -cmatch $ownedRx } |
                Sort-Object LastWriteTimeUtc -Descending)
            if ($existing.Count -gt $Keep) {
                for ($i = $Keep; $i -lt $existing.Count; $i++) {
                    Remove-Item -LiteralPath $existing[$i].FullName -Force -ErrorAction Stop
                    $prunedCount++
                }
            }
        }

        $sha256 = (Get-FileHash -LiteralPath $bundlePath -Algorithm SHA256).Hash.ToLowerInvariant()
        return [ordered]@{
            status              = 'pass'
            bundlePath          = $bundlePath
            sha256              = $sha256
            headSha             = $headCheck.Output.ToLowerInvariant()
            dirtyWarning        = $dirtyWarning
            testRestoreVerified = [bool]($null -ne $restoreInfo -and $restoreInfo.status -ceq 'pass')
            verifiedRefs        = if ($null -ne $restoreInfo) { $restoreInfo.verifiedRefs } else { 0 }
            prunedCount         = $prunedCount
            keep                = $Keep
        }
    } finally {
        if ($ownsPartial -and (Test-Path -LiteralPath $partialPath -PathType Leaf)) {
            Remove-Item -LiteralPath $partialPath -Force -ErrorAction SilentlyContinue
        }
        if ($null -ne $lock) {
            $lock.Dispose()
        }
    }
}

function Compare-NumericDecimalString {
    param(
        [Parameter(Mandatory)][string]$Left,
        [Parameter(Mandatory)][string]$Right
    )
    if ($Left.Length -ne $Right.Length) {
        return [Math]::Sign($Left.Length - $Right.Length)
    }
    return [Math]::Sign([string]::CompareOrdinal($Left, $Right))
}

function Test-DfSemVer {
    [CmdletBinding()]
    param([Parameter(Mandatory)][string]$Version)
    $v = $Version.Trim()
    if ($v.StartsWith('v', [StringComparison]::Ordinal)) { $v = $v.Substring(1) }
    # Strict SemVer 2.0.0 without build metadata for unambiguous release tags.
    $ok = $v -cmatch '^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:-((?:0|[1-9][0-9]*|[0-9]*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9][0-9]*|[0-9]*[a-zA-Z-][0-9a-zA-Z-]*))*))?$'
    return [ordered]@{
        valid      = [bool]$ok
        normalized = if ($ok) { $v } else { $null }
    }
}

function Compare-DfSemVer {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$Left,
        [Parameter(Mandatory)][string]$Right
    )
    $lCheck = Test-DfSemVer -Version $Left
    $rCheck = Test-DfSemVer -Version $Right
    if (-not $lCheck.valid) { throw "SEMVER_INVALID:$Left" }
    if (-not $rCheck.valid) { throw "SEMVER_INVALID:$Right" }

    $pat = '^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:-([0-9A-Za-z.-]+))?$'
    $lm = [regex]::Match($lCheck.normalized, $pat)
    $rm = [regex]::Match($rCheck.normalized, $pat)

    for ($i = 1; $i -le 3; $i++) {
        $ord = Compare-NumericDecimalString -Left $lm.Groups[$i].Value -Right $rm.Groups[$i].Value
        if ($ord -ne 0) { return $ord }
    }
    $lPre = @(if ($lm.Groups[4].Success) { $lm.Groups[4].Value.Split('.') })
    $rPre = @(if ($rm.Groups[4].Success) { $rm.Groups[4].Value.Split('.') })
    if ($lPre.Count -eq 0 -and $rPre.Count -eq 0) { return 0 }
    if ($lPre.Count -eq 0) { return 1 }
    if ($rPre.Count -eq 0) { return -1 }

    $minLen = [Math]::Min($lPre.Count, $rPre.Count)
    for ($i = 0; $i -lt $minLen; $i++) {
        $x = $lPre[$i]
        $y = $rPre[$i]
        $xn = $x -cmatch '^[0-9]+$'
        $yn = $y -cmatch '^[0-9]+$'
        if ($xn -and $yn) {
            $ord = Compare-NumericDecimalString -Left $x -Right $y
            if ($ord -ne 0) { return $ord }
            continue
        }
        if ($xn) { return -1 }
        if ($yn) { return 1 }
        $c = [string]::CompareOrdinal($x, $y)
        if ($c -ne 0) { return [Math]::Sign($c) }
    }
    return [Math]::Sign($lPre.Count - $rPre.Count)
}

function Test-DfReleasePushPolicy {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$ProjectRoot,
        [string]$Remote = 'origin',
        [string]$PolicyPath
    )
    if ($Remote -cnotmatch '^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$') {
        throw "RELEASE_REMOTE_INVALID:$Remote"
    }
    $resolvedRoot = [IO.Path]::GetFullPath((Resolve-Path -LiteralPath $ProjectRoot -ErrorAction Stop).ProviderPath)
    $resolvedPolicy = if ([string]::IsNullOrWhiteSpace($PolicyPath)) {
        Join-Path $resolvedRoot 'config/release-policy.json'
    } else {
        [IO.Path]::GetFullPath($PolicyPath)
    }
    if (-not (Test-Path -LiteralPath $resolvedPolicy -PathType Leaf)) {
        throw 'RELEASE_POLICY_MISSING'
    }
    try {
        $policy = [IO.File]::ReadAllText($resolvedPolicy, $script:Utf8NoBom) | ConvertFrom-Json -ErrorAction Stop
    } catch {
        throw 'RELEASE_POLICY_INVALID_JSON'
    }
    if (($policy.schema_version -isnot [long] -and $policy.schema_version -isnot [int]) -or
        [int]$policy.schema_version -ne 1 -or
        $policy.remote -isnot [string] -or
        $policy.expected_push_url -isnot [string]) {
        throw 'RELEASE_POLICY_INVALID_SCHEMA'
    }
    if ($policy.remote -cne $Remote) {
        throw "RELEASE_POLICY_REMOTE_MISMATCH:$Remote"
    }
    $expected = $policy.expected_push_url
    if ([string]::IsNullOrEmpty($expected)) {
        throw 'RELEASE_POLICY_EXPECTED_URL_EMPTY'
    }
    if ($expected -cne $expected.Trim() -or
        $expected -match '[\r\n]' -or
        $expected -match '^(?:https?|ssh)://[^/]*:[^/@]*@' -or
        $expected -match '^[^/:\s]+:[^@/]+@') {
        throw 'RELEASE_POLICY_EXPECTED_URL_UNSAFE'
    }
    $urlRes = Invoke-IsolatedGit -WorkingDirectory $resolvedRoot -Arguments @('remote', 'get-url', '--push', '--all', $Remote) -PreserveUserConfig
    if ($urlRes.ExitCode -ne 0) {
        throw "RELEASE_REMOTE_URL_LOOKUP_FAILED:$Remote"
    }
    $actualUrls = @($urlRes.Output -split "`r?`n" | ForEach-Object { $_.Trim() } | Where-Object { $_ })
    if ($actualUrls.Count -ne 1) {
        throw "RELEASE_REMOTE_MULTIPLE_PUSH_URLS:$($actualUrls.Count)"
    }
    if ($actualUrls[0] -cne $expected) {
        throw 'RELEASE_REMOTE_PUSH_URL_MISMATCH'
    }
    return [ordered]@{
        status          = 'pass'
        remote          = $Remote
        expectedPushUrl = $expected
    }
}

Export-ModuleMember -Function @(
    'Invoke-IsolatedGit',
    'Assert-NoReparsePointPath',
    'Test-DfGitBundleRestore',
    'Invoke-DfGitBundleBackup',
    'Test-DfSemVer',
    'Compare-DfSemVer',
    'Test-DfReleasePushPolicy'
)
