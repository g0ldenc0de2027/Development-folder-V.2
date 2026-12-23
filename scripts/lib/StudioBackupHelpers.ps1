#Requires -Version 7.6
Set-StrictMode -Version Latest

$script:BackupSkipDirs = [System.Collections.Generic.HashSet[string]]::new(
    [string[]]@('.git', '.index', '.worktrees', 'node_modules', '.venv', '__pycache__', '.vs', 'temp'),
    [System.StringComparer]::OrdinalIgnoreCase
)

$script:BackupSkipSensitiveExtensions = [System.Collections.Generic.HashSet[string]]::new(
    [string[]]@('.sqlite', '.sqlite3', '.key', '.pem', '.p12', '.pfx', '.jks', '.kdbx'),
    [System.StringComparer]::OrdinalIgnoreCase
)

$script:BackupSkipRuntimeLockNames = [System.Collections.Generic.HashSet[string]]::new(
    [string[]]@('runtime.lock', 'app.lock', 'daemon.lock', 'singleton.lock', '.lock', 'index.lock', 'HEAD.lock'),
    [System.StringComparer]::OrdinalIgnoreCase
)

function Get-BackupSkipReason {
    param([Parameter(Mandatory)][string]$RelPath)

    $norm = $RelPath.Replace('\', '/')
    $segments = $norm.Split('/')
    for ($i = 0; $i -lt ($segments.Length - 1); $i++) {
        if ($script:BackupSkipDirs.Contains($segments[$i])) { return 'skip_dir' }
    }
    $leaf = $segments[-1]
    if ($leaf.Equals('.env', [StringComparison]::OrdinalIgnoreCase) -or
        $leaf.StartsWith('.env.', [StringComparison]::OrdinalIgnoreCase)) {
        return 'env_file'
    }
    if ($leaf.Contains('.sqlite', [StringComparison]::OrdinalIgnoreCase)) { return 'sqlite_live' }
    if ($script:BackupSkipRuntimeLockNames.Contains($leaf) -or
        ($leaf.StartsWith('.df-restore-lock-', [StringComparison]::OrdinalIgnoreCase) -and $leaf.EndsWith('.lock', [StringComparison]::OrdinalIgnoreCase)) -or
        $leaf.Equals('.portfolio-fp.lock', [StringComparison]::OrdinalIgnoreCase) -or
        $leaf.EndsWith('.pid.lock', [StringComparison]::OrdinalIgnoreCase)) {
        return 'runtime_lock'
    }
    $ext = [IO.Path]::GetExtension($leaf)
    if (-not [string]::IsNullOrEmpty($ext) -and $script:BackupSkipSensitiveExtensions.Contains($ext)) {
        return 'sensitive_ext'
    }
    return $null
}

function Test-BackupSkippedPath {
    param([Parameter(Mandatory)][string]$RelPath)
    return ($null -ne (Get-BackupSkipReason -RelPath $RelPath))
}

function Get-DfBackupStudioInventory {
    param(
        [Parameter(Mandatory)][string]$SourceRoot,
        [switch]$IncludeInbox,
        [switch]$IncludeHashes
    )

    $items = [Collections.Generic.List[object]]::new()
    $hashes = @{}
    $skipped = [Collections.Generic.List[object]]::new()
    $seen = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::OrdinalIgnoreCase)

    $addEntry = {
        param([string]$RelFromSrc, [string]$FullPath)
        $normRel = $RelFromSrc.Replace('\', '/')
        $reason = Get-BackupSkipReason -RelPath $normRel
        if ($null -ne $reason) {
            $skipped.Add([ordered]@{ path = $normRel; reason = $reason })
            return
        }
        if (-not $seen.Add($normRel)) { return }
        $sha = if ($IncludeHashes) { Get-BackupFileSha256Hex -FilePath $FullPath } else { $null }
        if ($IncludeHashes) { $hashes[$normRel] = $sha }
        $items.Add([pscustomobject][ordered]@{
            relPath  = $normRel
            fullPath = $FullPath
            sha256   = $sha
        })
    }

    foreach ($dirName in @('rules', 'config', 'knowledge', 'spec', 'tasks')) {
        $dirPath = Join-Path $SourceRoot $dirName
        if (-not [IO.Directory]::Exists($dirPath)) { continue }
        $subAttr = [IO.File]::GetAttributes($dirPath)
        if (($subAttr -band [IO.FileAttributes]::ReparsePoint) -ne 0) { continue }
        foreach ($f in @(Get-ChildItem -LiteralPath $dirPath -Recurse -File -Force)) {
            if (($f.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { continue }
            $relFromSrc = [IO.Path]::GetRelativePath($SourceRoot, $f.FullName).Replace('\', '/')
            & $addEntry $relFromSrc $f.FullName
        }
    }

    if ($IncludeInbox) {
        $inboxDir = Join-Path $SourceRoot 'data/knowledge/inbox'
        if ([IO.Directory]::Exists($inboxDir)) {
            $inboxAttr = [IO.File]::GetAttributes($inboxDir)
            if (($inboxAttr -band [IO.FileAttributes]::ReparsePoint) -eq 0) {
                $safeInbox = Assert-KbLocalPath -Path $inboxDir -MustExist $true
                foreach ($f in @(Get-ChildItem -LiteralPath $safeInbox -Recurse -File -Force)) {
                    if (($f.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { continue }
                    if ($f.Extension -ieq '.part') {
                        $relPart = [IO.Path]::GetRelativePath($SourceRoot, $f.FullName).Replace('\', '/')
                        $skipped.Add([ordered]@{ path = $relPart; reason = 'partial_inbox_file' })
                        continue
                    }
                    $relFromSrc = [IO.Path]::GetRelativePath($SourceRoot, $f.FullName).Replace('\', '/')
                    & $addEntry $relFromSrc $f.FullName
                }
            }
        }
    }

    foreach ($fileName in @('AGENTS.md', '.etalon.json')) {
        $filePath = Join-Path $SourceRoot $fileName
        if (-not [IO.File]::Exists($filePath)) { continue }
        $attr = [IO.File]::GetAttributes($filePath)
        if (($attr -band [IO.FileAttributes]::ReparsePoint) -ne 0) { continue }
        & $addEntry $fileName $filePath
    }

    return [pscustomobject][ordered]@{
        items   = @($items)
        hashes  = $hashes
        skipped = @($skipped)
    }
}

function Enter-BackupTargetLock {
    param(
        [Parameter(Mandatory)][string]$ParentDir,
        [Parameter(Mandatory)][string]$DestTrimmed,
        [int]$TimeoutMs = 3000
    )

    [void][IO.Directory]::CreateDirectory($ParentDir)
    $keyHash = (Get-BackupSha256Hex -Bytes ($script:BackupUtf8.GetBytes($DestTrimmed.ToLowerInvariant()))).Substring(0, 12)
    $lockPath = Join-Path $ParentDir ".df-restore-lock-$keyHash.lock"
    $deadline = [DateTime]::UtcNow.AddMilliseconds([Math]::Max(200, $TimeoutMs))
    while ($true) {
        try {
            $fs = [IO.File]::Open($lockPath, [IO.FileMode]::OpenOrCreate, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None)
            $meta = $script:BackupUtf8.GetBytes("pid=$PID;at=$([DateTimeOffset]::UtcNow.ToString('o'))`n")
            $fs.SetLength(0)
            $fs.Write($meta, 0, $meta.Length)
            $fs.Flush()
            return [pscustomobject]@{
                path   = $lockPath
                stream = $fs
            }
        } catch [IO.IOException], [UnauthorizedAccessException] {
            if ([DateTime]::UtcNow -ge $deadline) {
                throw "BACKUP_RESTORE_LOCK_TIMEOUT:$lockPath"
            }
            Start-Sleep -Milliseconds 25
        }
    }
}

function Exit-BackupTargetLock {
    param($LockHandle)
    if ($null -eq $LockHandle) { return }
    try {
        if ($null -ne $LockHandle.stream) {
            $LockHandle.stream.Dispose()
        }
    } catch {}
    try {
        if (-not [string]::IsNullOrWhiteSpace($LockHandle.path) -and [IO.File]::Exists($LockHandle.path)) {
            [IO.File]::Delete($LockHandle.path)
        }
    } catch {}
}

function Test-BackupPublishedTree {
    param(
        [Parameter(Mandatory)][string]$TargetDir,
        [Parameter(Mandatory)][hashtable]$ExpectedHashes,
        [string]$ExpectedManifestSha256 = ''
    )

    $checkManifest = -not [string]::IsNullOrWhiteSpace($ExpectedManifestSha256)
    $seenManifest = $false
    $mismatches = [Collections.Generic.List[string]]::new()
    $foreignFiles = [Collections.Generic.List[string]]::new()
    $seen = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::OrdinalIgnoreCase)

    $targetChecked = Assert-KbLocalPath -Path $TargetDir -MustExist $true
    $pending = [Collections.Generic.Stack[string]]::new()
    $pending.Push($targetChecked)
    while ($pending.Count -gt 0) {
        $curDir = $pending.Pop()
        foreach ($entry in @(Get-ChildItem -LiteralPath $curDir -Force -ErrorAction Stop)) {
            if (($entry.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
                $mismatches.Add('reparse:' + $entry.Name)
                continue
            }
            if ($entry.PSIsContainer) {
                $pending.Push($entry.FullName)
            } else {
                $rel = ([IO.Path]::GetRelativePath($targetChecked, $entry.FullName)).Replace('\', '/')
                if ($rel -ceq 'BACKUP-MANIFEST.json') {
                    $seenManifest = $true
                    if ($checkManifest -and (Get-BackupFileSha256Hex -FilePath $entry.FullName) -cne $ExpectedManifestSha256) {
                        $mismatches.Add('sha:BACKUP-MANIFEST.json')
                    }
                    continue
                }
                [void]$seen.Add($rel)
                if (-not $ExpectedHashes.ContainsKey($rel)) {
                    $foreignFiles.Add($rel)
                    $mismatches.Add("unexpected:$rel")
                } else {
                    $actualSha = Get-BackupFileSha256Hex -FilePath $entry.FullName
                    if ($actualSha -cne [string]$ExpectedHashes[$rel]) {
                        $mismatches.Add("sha:$rel")
                    }
                }
            }
        }
    }

    if ($checkManifest -and -not $seenManifest) { $mismatches.Add('missing:BACKUP-MANIFEST.json') }
    foreach ($expRel in @($ExpectedHashes.Keys | Sort-Object)) {
        if (-not $seen.Contains($expRel)) {
            $mismatches.Add("missing:$expRel")
        }
    }

    return [pscustomobject][ordered]@{
        ok           = ($mismatches.Count -eq 0)
        mismatches   = @($mismatches)
        foreignFiles = @($foreignFiles)
    }
}

function Remove-BackupOwnedFilesOnly {
    param(
        [Parameter(Mandatory)][string]$TargetDir,
        [Parameter(Mandatory)][hashtable]$ExpectedHashes,
        [string]$ExpectedManifestSha256 = ''
    )

    if (-not [IO.Directory]::Exists($TargetDir)) { return }
    $targetChecked = Assert-KbLocalPath -Path $TargetDir -MustExist $true
    $targetNorm = $targetChecked.TrimEnd([IO.Path]::DirectorySeparatorChar) + [IO.Path]::DirectorySeparatorChar

    $ownedRels = [Collections.Generic.List[string]]::new()
    $ownedRels.Add('BACKUP-MANIFEST.json')
    foreach ($k in $ExpectedHashes.Keys) { $ownedRels.Add([string]$k) }

    foreach ($rel in $ownedRels) {
        $cand = [IO.Path]::GetFullPath([IO.Path]::Combine($targetChecked, $rel))
        if (-not $cand.StartsWith($targetNorm, [StringComparison]::OrdinalIgnoreCase)) { continue }
        if ([IO.File]::Exists($cand)) {
            if ($rel -ceq 'BACKUP-MANIFEST.json') {
                if ([string]::IsNullOrWhiteSpace($ExpectedManifestSha256)) { continue }
                $expected = $ExpectedManifestSha256
            } elseif ($ExpectedHashes.ContainsKey($rel)) {
                $expected = [string]$ExpectedHashes[$rel]
            } else { continue }
            try {
                $null = Assert-KbLocalPath -Path $cand -MustExist $true
                if ((Get-BackupFileSha256Hex -FilePath $cand) -ceq $expected) {
                    [IO.File]::Delete($cand)
                }
            } catch { continue }
        }
    }

    $dirs = @(Get-ChildItem -LiteralPath $targetChecked -Recurse -Directory -Force -ErrorAction SilentlyContinue |
        Sort-Object { $_.FullName.Length } -Descending)
    foreach ($d in $dirs) {
        if ($null -eq (Get-ChildItem -LiteralPath $d.FullName -Force -ErrorAction SilentlyContinue | Select-Object -First 1)) {
            try { [IO.Directory]::Delete($d.FullName, $false) } catch {}
        }
    }
    if ($null -eq (Get-ChildItem -LiteralPath $targetChecked -Force -ErrorAction SilentlyContinue | Select-Object -First 1)) {
        try { [IO.Directory]::Delete($targetChecked, $false) } catch {}
    }
}
