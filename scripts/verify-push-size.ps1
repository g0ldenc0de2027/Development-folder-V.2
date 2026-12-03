#Requires -Version 7.6
[CmdletBinding()]
param(
    [string]$RepositoryRoot,
    [string]$BaseRef,
    [string]$PushRange,
    [ValidateRange(1, 52428800)][long]$MaxBlobBytes = 10485760,
    [ValidateRange(1, 268435456)][long]$MaxTotalBytes = 41943040,
    [switch]$Json
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$utf8 = [Text.UTF8Encoding]::new($false, $true)
if ([string]::IsNullOrWhiteSpace($RepositoryRoot)) {
    $RepositoryRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
} else {
    $RepositoryRoot = (Resolve-Path -LiteralPath $RepositoryRoot).Path
}

function Invoke-PushGit {
    param(
        [Parameter(Mandatory)][string]$WorkingDirectory,
        [Parameter(Mandatory)][string[]]$Arguments,
        [string]$StdInText = $null
    )

    $gitCmd = Get-Command git -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($null -eq $gitCmd) { throw 'PUSH_SIZE_GIT_UNAVAILABLE' }

    $psi = [Diagnostics.ProcessStartInfo]::new($gitCmd.Source)
    $psi.UseShellExecute = $false
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.RedirectStandardInput = ($null -ne $StdInText)
    $psi.StandardOutputEncoding = $utf8
    $psi.StandardErrorEncoding = $utf8
    if ($psi.RedirectStandardInput) { $psi.StandardInputEncoding = $utf8 }

    foreach ($k in @($psi.Environment.Keys)) {
        if ($k.StartsWith('GIT_', [StringComparison]::OrdinalIgnoreCase)) { $null = $psi.Environment.Remove($k) }
    }
    $psi.Environment['GCM_INTERACTIVE'] = 'never'
    $psi.Environment['LC_ALL'] = 'C'

    foreach ($a in (@('--no-pager', '--no-optional-locks', '--no-replace-objects', '-C', $WorkingDirectory) + $Arguments)) {
        $psi.ArgumentList.Add($a)
    }

    $p = [Diagnostics.Process]::Start($psi)
    try {
        $outTask = $p.StandardOutput.ReadToEndAsync()
        $errTask = $p.StandardError.ReadToEndAsync()
        if ($psi.RedirectStandardInput) {
            $p.StandardInput.Write($StdInText)
            $p.StandardInput.Close()
        }
        if (-not $p.WaitForExit(30000)) {
            try { if (-not $p.HasExited) { $p.Kill($true) } } catch {}
            throw 'PUSH_SIZE_GIT_TIMEOUT'
        }
        $out = $outTask.GetAwaiter().GetResult()
        $err = $errTask.GetAwaiter().GetResult()
        return [pscustomobject]@{
            ExitCode = $p.ExitCode
            StdOut   = $out
            StdErr   = $err
        }
    } finally {
        $p.Dispose()
    }
}

if (-not [string]::IsNullOrWhiteSpace($PushRange)) {
    if ($PushRange -cnotmatch '\A[0-9a-fA-F]{7,64}(?:\.\.[0-9a-fA-F]{7,64})?\z') {
        throw "PUSH_SIZE_INVALID_RANGE:$PushRange"
    }
    if (-not $PushRange.Contains('..') -and -not [string]::IsNullOrWhiteSpace($BaseRef)) {
        if ($BaseRef.StartsWith('-')) { throw "PUSH_SIZE_INVALID_BASEREF:$BaseRef" }
        $chk = Invoke-PushGit -WorkingDirectory $RepositoryRoot -Arguments @('rev-parse', '--verify', '--quiet', $BaseRef)
        if ($chk.ExitCode -ne 0) { throw "PUSH_SIZE_BASEREF_MISSING:$BaseRef" }
        $rangeSpec = "$BaseRef..$PushRange"
    } else {
        $rangeSpec = $PushRange
    }
} elseif (-not [string]::IsNullOrWhiteSpace($BaseRef)) {
    if ($BaseRef.StartsWith('-')) { throw "PUSH_SIZE_INVALID_BASEREF:$BaseRef" }
    $chk = Invoke-PushGit -WorkingDirectory $RepositoryRoot -Arguments @('rev-parse', '--verify', '--quiet', $BaseRef)
    if ($chk.ExitCode -ne 0) { throw "PUSH_SIZE_BASEREF_MISSING:$BaseRef" }
    $rangeSpec = "$BaseRef..HEAD"
} else {
    $rangeSpec = 'HEAD'
}

$revArgs = if ($rangeSpec.Contains('..')) {
    @('rev-list', '--objects', $rangeSpec)
} else {
    @('rev-list', '--objects', $rangeSpec)
}
$revRes = Invoke-PushGit -WorkingDirectory $RepositoryRoot -Arguments $revArgs
if ($revRes.ExitCode -ne 0) {
    throw ("PUSH_SIZE_REVLIST_FAILED:" + $revRes.StdErr.Trim())
}

$pathByOid = [ordered]@{}
foreach ($line in @($revRes.StdOut -split "`r?`n")) {
    $trimmed = $line.Trim()
    if ([string]::IsNullOrEmpty($trimmed)) { continue }
    $spaceIdx = $trimmed.IndexOf(' ')
    if ($spaceIdx -lt 0) {
        $oid = $trimmed
        $rel = ''
    } else {
        $oid = $trimmed.Substring(0, $spaceIdx)
        $rel = $trimmed.Substring($spaceIdx + 1).Replace('\', '/')
    }
    if (-not $pathByOid.Contains($oid)) {
        $pathByOid[$oid] = $rel
    }
}

$forbiddenExts = [System.Collections.Generic.HashSet[string]]::new(
    [string[]]@('.sqlite', '.sqlite3', '.dump', '.pem', '.key', '.p12', '.pfx', '.zip', '.7z', '.tar', '.gz'),
    [System.StringComparer]::OrdinalIgnoreCase
)

if ($rangeSpec.Contains('..')) {
    $diffNamesRes = Invoke-PushGit -WorkingDirectory $RepositoryRoot -Arguments @('-c', 'core.quotepath=false', 'diff', '--name-only', '--diff-filter=ACMR', $rangeSpec)
    if ($diffNamesRes.ExitCode -ne 0) {
        throw ("PUSH_SIZE_DIFF_FAILED:" + $diffNamesRes.StdErr.Trim())
    }
    foreach ($dLine in @($diffNamesRes.StdOut -split "`r?`n")) {
        $dPath = $dLine.Trim().Replace('\', '/')
        if ([string]::IsNullOrEmpty($dPath)) { continue }
        $dExt = [IO.Path]::GetExtension($dPath)
        if (-not [string]::IsNullOrEmpty($dExt) -and $forbiddenExts.Contains($dExt)) {
            throw "PUSH_ARTIFACT_FORBIDDEN:$dPath"
        }
    }
}

[long]$totalBytes = 0
$blobCount = 0

if ($pathByOid.Count -gt 0) {
    $oidInput = (($pathByOid.Keys) -join "`n") + "`n"
    $catRes = Invoke-PushGit -WorkingDirectory $RepositoryRoot -Arguments @('cat-file', '--batch-check=%(objecttype) %(objectsize) %(objectname)') -StdInText $oidInput
    if ($catRes.ExitCode -ne 0) {
        throw ("PUSH_SIZE_CATFILE_FAILED:" + $catRes.StdErr.Trim())
    }

    foreach ($line in @($catRes.StdOut -split "`r?`n")) {
        $t = $line.Trim()
        if ([string]::IsNullOrEmpty($t)) { continue }
        $parts = $t.Split(' ', 3)
        if ($parts.Length -lt 3) { throw "PUSH_SIZE_CATFILE_MALFORMED:$t" }
        if ($parts[0] -cne 'blob') { continue }

        [long]$sz = [long]$parts[1]
        $oid = $parts[2]
        $rel = if ($pathByOid.Contains($oid) -and -not [string]::IsNullOrEmpty($pathByOid[$oid])) { $pathByOid[$oid] } else { $oid }

        $ext = [IO.Path]::GetExtension($rel)
        if (-not [string]::IsNullOrEmpty($ext) -and $forbiddenExts.Contains($ext)) {
            throw "PUSH_ARTIFACT_FORBIDDEN:$rel"
        }
        if ($sz -gt $MaxBlobBytes) {
            throw "PUSH_SIZE_BLOB_TOO_LARGE:$($rel):$sz"
        }
        $blobCount++
        $totalBytes += $sz
        if ($totalBytes -gt $MaxTotalBytes) {
            throw "PUSH_SIZE_TOTAL_TOO_LARGE:$totalBytes"
        }
    }
}

if ($Json) {
    $payload = [ordered]@{
        status        = 'pass'
        range         = $rangeSpec
        blobCount     = $blobCount
        totalBytes    = $totalBytes
        maxBlobBytes  = $MaxBlobBytes
        maxTotalBytes = $MaxTotalBytes
    }
    Write-Output ((($payload | ConvertTo-Json -Depth 4) -replace "`r`n", "`n").TrimEnd())
} else {
    Write-Output "PUSH-SIZE=PASS ($blobCount blobs; $totalBytes bytes)"
}
exit 0
