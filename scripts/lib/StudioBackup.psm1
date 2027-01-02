#Requires -Version 7.6
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem

Import-Module (Join-Path $PSScriptRoot 'StudioSigning.psm1') -Global
Import-Module (Join-Path $PSScriptRoot 'KbIndex.psm1') -Global -Force
Import-Module (Join-Path $PSScriptRoot 'TempGuard.psm1') -ErrorAction Stop
. (Join-Path $PSScriptRoot 'StudioBackupHelpers.ps1')

$script:BackupUtf8 = [Text.UTF8Encoding]::new($false, $true)
$script:BackupZipUtf8 = [Text.UTF8Encoding]::new($false)
$script:BackupMaxEntries = 20000
[long]$script:BackupMaxUncompressedBytes = 536870912
$script:BackupMaxCompressionRatio = 100
[long]$script:BackupRatioCheckMinBytes = 65536

function Get-BackupSha256Hex {
    param([Parameter(Mandatory)][AllowEmptyCollection()][byte[]]$Bytes)
    return [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($Bytes)).ToLowerInvariant()
}

function Add-BackupFileItem {
    param(
        [Parameter(Mandatory)][string]$ArchiveRelPath,
        [Parameter(Mandatory)][string]$FullPath,
        [Parameter(Mandatory)][AllowEmptyCollection()][Collections.Generic.List[object]]$List
    )

    $fi = [IO.FileInfo]::new($FullPath)
    [long]$fileLen = $fi.Length
    $entryLevel = [IO.Compression.CompressionLevel]::Optimal
    $hasher = [Security.Cryptography.IncrementalHash]::CreateHash([Security.Cryptography.HashAlgorithmName]::SHA256)
    try {
        $buf = [byte[]]::new(65536)
        $fs = [IO.File]::OpenRead($FullPath)
        try {
            if ($fileLen -ge $script:BackupRatioCheckMinBytes) {
                $probeStream = [IO.MemoryStream]::new()
                try {
                    $deflate = [IO.Compression.DeflateStream]::new($probeStream, [IO.Compression.CompressionLevel]::Optimal, $true)
                    try {
                        while (($read = $fs.Read($buf, 0, $buf.Length)) -gt 0) {
                            $hasher.AppendData($buf, 0, $read)
                            $deflate.Write($buf, 0, $read)
                        }
                    } finally { $deflate.Dispose() }
                    $compLen = [double]$probeStream.Length
                    if ($compLen -le 0 -or (($fileLen / $compLen) -gt 95.0)) {
                        $entryLevel = [IO.Compression.CompressionLevel]::NoCompression
                    }
                } finally { $probeStream.Dispose() }
            } else {
                while (($read = $fs.Read($buf, 0, $buf.Length)) -gt 0) {
                    $hasher.AppendData($buf, 0, $read)
                }
            }
        } finally { $fs.Dispose() }
        $shaHex = [Convert]::ToHexString($hasher.GetHashAndReset()).ToLowerInvariant()
    } finally {
        $hasher.Dispose()
    }

    $List.Add([ordered]@{
        path       = $ArchiveRelPath.Replace('\', '/')
        fullPath   = $FullPath
        sha256     = $shaHex
        bytes      = $fileLen
        entryLevel = $entryLevel
    })
}

function Get-BackupFileSha256Hex {
    param([Parameter(Mandatory)][string]$FilePath)
    $fs = [IO.File]::OpenRead($FilePath)
    try {
        return [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($fs)).ToLowerInvariant()
    } finally {
        $fs.Dispose()
    }
}

function Get-DfWorkspaceBackupMap {
    <#
    .SYNOPSIS
    Documents what StudioBackup protects by default, what is excluded unless explicitly included, and which local SQLite databases require online VACUUM INTO snapshots.
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$ProjectRoot,
        [string]$DataRoot = '',
        [string[]]$ExtraSqlitePaths = @()
    )

    $srcRoot = Assert-KbLocalPath -Path $ProjectRoot -MustExist:$true
    if (-not [IO.Directory]::Exists($srcRoot)) { throw 'BACKUP_SOURCE_NOT_DIR' }

    $included = [Collections.Generic.List[string]]::new()
    foreach ($dirName in @('rules', 'config', 'knowledge', 'spec', 'tasks')) {
        if ([IO.Directory]::Exists((Join-Path $srcRoot $dirName))) {
            $included.Add("$dirName/")
        }
    }
    foreach ($fileName in @('AGENTS.md', '.etalon.json')) {
        if ([IO.File]::Exists((Join-Path $srcRoot $fileName))) {
            $included.Add($fileName)
        }
    }

    $excludedByDefault = @(
        'data/knowledge/inbox/ (included only with -IncludeInbox)',
        '.git/ (version-controlled Git internals)',
        'node_modules/ and build outputs',
        '*.sqlite / *.sqlite-wal / *.sqlite-shm (live SQLite DBs skipped unless passed via -SqliteDbSnapshots for VACUUM INTO)',
        'external product repositories and %LOCALAPPDATA% runtime state (included only via -ExtraPaths / -SqliteDbSnapshots)'
    )

    $candidateSqlite = [Collections.Generic.List[string]]::new()
    foreach ($sub in @('orchestrator/data', 'data')) {
        $subPath = Join-Path $srcRoot $sub
        if ([IO.Directory]::Exists($subPath)) {
            foreach ($db in @(Get-ChildItem -LiteralPath $subPath -Filter '*.sqlite' -File -Force -ErrorAction SilentlyContinue)) {
                $candidateSqlite.Add($db.FullName)
            }
        }
    }
    if (-not [string]::IsNullOrWhiteSpace($DataRoot)) {
        $safeData = Assert-KbLocalPath -Path $DataRoot -MustExist:$false
        if ([IO.Directory]::Exists($safeData)) {
            foreach ($db in @(Get-ChildItem -LiteralPath $safeData -Recurse -Filter '*.sqlite' -File -Force -ErrorAction SilentlyContinue)) {
                $candidateSqlite.Add($db.FullName)
            }
        }
    }
    foreach ($extraDb in @($ExtraSqlitePaths)) {
        if ([string]::IsNullOrWhiteSpace($extraDb)) { continue }
        $safeExtra = Assert-KbLocalPath -Path $extraDb -MustExist:$false
        $candidateSqlite.Add($safeExtra)
    }

    $seenSqlite = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    $sqliteSources = [Collections.Generic.List[object]]::new()
    foreach ($dbPath in $candidateSqlite) {
        if (-not $seenSqlite.Add($dbPath)) { continue }
        $sqliteSources.Add([pscustomobject][ordered]@{
            path             = $dbPath
            exists           = [IO.File]::Exists($dbPath)
            snapshotRequired = $true
            backupMethod     = 'VACUUM_INTO'
        })
    }

    return [pscustomobject][ordered]@{
        schemaVersion     = 1
        projectRoot       = $srcRoot
        included          = @($included)
        excludedByDefault = @($excludedByDefault)
        sqliteSources     = @($sqliteSources)
        warning           = 'Live SQLite databases are skipped by file-copy rules and require Invoke-DfBackupRun -SqliteDbSnapshots @{ <name> = <path> } for consistent VACUUM INTO backup.'
    }
}

function Invoke-DfBackupRun {
    <#
    .SYNOPSIS
    Creates a SHA-256 attested backup ZIP archive of Studio Control Plane state and extra paths.
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$ProjectRoot,
        [Parameter(Mandatory)][string]$OutDir,
        [string[]]$ExtraPaths = @(),
        [string]$SigningKeyPath,
        [string]$Signer = 'operator',
        [switch]$IncludeInbox,
        [switch]$DryRun,
        [hashtable]$SqliteDbSnapshots = @{},
        [int]$SqliteSnapshotTimeoutMs = 30000
    )

    $srcRoot = Assert-KbLocalPath -Path $ProjectRoot -MustExist:$true
    if (-not [IO.Directory]::Exists($srcRoot)) { throw 'BACKUP_SOURCE_NOT_DIR' }

    $destDir = Assert-KbLocalPath -Path $OutDir -MustExist:$false
    $srcNorm = $srcRoot.TrimEnd([IO.Path]::DirectorySeparatorChar) + [IO.Path]::DirectorySeparatorChar
    $destNorm = $destDir.TrimEnd([IO.Path]::DirectorySeparatorChar) + [IO.Path]::DirectorySeparatorChar
    if ($destNorm.StartsWith($srcNorm, [StringComparison]::OrdinalIgnoreCase)) {
        throw 'BACKUP_OUTDIR_INSIDE_SOURCE'
    }

    $items = [Collections.Generic.List[object]]::new()
    $skippedEntries = [Collections.Generic.List[object]]::new()
    $seenArchivePaths = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::OrdinalIgnoreCase)

    $studioInv = Get-DfBackupStudioInventory -SourceRoot $srcRoot -IncludeInbox:$IncludeInbox
    foreach ($sk in $studioInv.skipped) { $skippedEntries.Add($sk) }
    foreach ($entry in $studioInv.items) {
        $archPath = "studio/$($entry.relPath)"
        if ($seenArchivePaths.Add($archPath)) {
            Add-BackupFileItem -ArchiveRelPath $archPath -FullPath $entry.fullPath -List $items
        }
    }

    $extraIndex = 0
    foreach ($rawExtra in @($ExtraPaths)) {
        if ([string]::IsNullOrWhiteSpace($rawExtra)) { continue }
        $extraIndex++
        $safeExtra = Assert-KbLocalPath -Path $rawExtra -MustExist:$true
        $extraFull = [IO.Path]::GetFullPath($safeExtra).TrimEnd([IO.Path]::DirectorySeparatorChar) + [IO.Path]::DirectorySeparatorChar
        if ($destNorm.StartsWith($extraFull, [StringComparison]::OrdinalIgnoreCase)) {
            throw 'BACKUP_OUTDIR_INSIDE_EXTRA'
        }
        $leaf = Split-Path -Leaf $safeExtra
        if ([string]::IsNullOrWhiteSpace($leaf) -or $leaf.Contains(':')) { $leaf = "extra-$extraIndex" }

        if ([IO.Directory]::Exists($safeExtra)) {
            foreach ($f in @(Get-ChildItem -LiteralPath $safeExtra -Recurse -File -Force)) {
                if (($f.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { continue }
                $rel = [IO.Path]::GetRelativePath($safeExtra, $f.FullName).Replace('\', '/')
                $skipReason = Get-BackupSkipReason -RelPath $rel
                if ($null -ne $skipReason) {
                    $skippedEntries.Add([ordered]@{ path = "extra/$extraIndex-$leaf/$rel"; reason = $skipReason })
                    continue
                }
                $archPath = "extra/$extraIndex-$leaf/$rel"
                if ($seenArchivePaths.Add($archPath)) {
                    Add-BackupFileItem -ArchiveRelPath $archPath -FullPath $f.FullName -List $items
                }
            }
        } elseif ([IO.File]::Exists($safeExtra)) {
            $skipReason = Get-BackupSkipReason -RelPath $leaf
            if ($null -ne $skipReason) {
                $skippedEntries.Add([ordered]@{ path = "extra/$extraIndex-$leaf"; reason = $skipReason })
            } else {
                $archPath = "extra/$extraIndex-$leaf"
                if ($seenArchivePaths.Add($archPath)) {
                    Add-BackupFileItem -ArchiveRelPath $archPath -FullPath $safeExtra -List $items
                }
            }
        }
    }

    $sqliteSnapStage = $null
    $sqliteSnapshotCount = 0
    $sqliteSources = [Collections.Generic.List[object]]::new()
    $sqlitePrimaryErr = $null
    try {
        if ($null -ne $SqliteDbSnapshots -and $SqliteDbSnapshots.Count -gt 0) {
            if (-not $DryRun) {
                $nodeCmd = Get-Command node -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
                if (-not $nodeCmd) { throw 'BACKUP_SQLITE_NODE_MISSING' }
                $sqliteSnapStage = New-DfOwnedTempDirectory -Prefix 'df-bak-sqlite'
            }
            foreach ($snapKey in @($SqliteDbSnapshots.Keys | Sort-Object)) {
                $keyStr = [string]$snapKey
                if ($keyStr -cnotmatch '\A[A-Za-z0-9._-]+\z' -or $keyStr.Contains('..')) {
                    throw "BACKUP_INVALID_SQLITE_SNAPSHOT_NAME:$keyStr"
                }
                $dbSrc = Assert-KbLocalPath -Path ([string]$SqliteDbSnapshots[$snapKey]) -MustExist:$true
                if (-not [IO.File]::Exists($dbSrc)) { throw "BACKUP_SQLITE_SOURCE_MISSING:$keyStr" }
                $archPath = "sqlite-snapshots/$keyStr.sqlite"
                if ($DryRun) {
                    if ($seenArchivePaths.Add($archPath)) {
                        Add-BackupFileItem -ArchiveRelPath $archPath -FullPath $dbSrc -List $items
                        $sqliteSnapshotCount++
                        $relSrc = if ($dbSrc.StartsWith($srcNorm, [StringComparison]::OrdinalIgnoreCase)) { $dbSrc.Substring($srcNorm.Length).Replace('\', '/') } else { $null }
                        $sqliteSources.Add([ordered]@{ key = $keyStr; relPath = $relSrc; externalPath = if ($null -eq $relSrc) { $dbSrc } else { $null } })
                    }
                } else {
                    $snapOut = Join-Path $sqliteSnapStage.Payload "$keyStr.sqlite"
                    $nodeCode = 'import { DatabaseSync } from "node:sqlite"; const db = new DatabaseSync(process.env.DF_SQLITE_SRC, { timeout: 5000 }); try { db.exec("VACUUM INTO ''" + process.env.DF_SQLITE_DST.replace(/''/g, "''''") + "''"); } finally { db.close(); }'
                    $psiSnap = [Diagnostics.ProcessStartInfo]::new($nodeCmd.Source)
                    $psiSnap.UseShellExecute = $false
                    $psiSnap.RedirectStandardOutput = $true
                    $psiSnap.RedirectStandardError = $true
                    $psiSnap.StandardOutputEncoding = $script:BackupUtf8
                    $psiSnap.StandardErrorEncoding = $script:BackupUtf8
                    $psiSnap.Environment['DF_SQLITE_SRC'] = $dbSrc
                    $psiSnap.Environment['DF_SQLITE_DST'] = $snapOut
                    $psiSnap.ArgumentList.Add('--disable-warning=ExperimentalWarning')
                    $psiSnap.ArgumentList.Add('-e')
                    $psiSnap.ArgumentList.Add($nodeCode)
                    $procSnap = [Diagnostics.Process]::Start($psiSnap)
                    try {
                        $outTask = $procSnap.StandardOutput.ReadToEndAsync()
                        $errTask = $procSnap.StandardError.ReadToEndAsync()
                        $timeoutMs = [Math]::Max(500, $SqliteSnapshotTimeoutMs)
                        if (-not $procSnap.WaitForExit($timeoutMs)) {
                            try { $procSnap.Kill($true) } catch {}
                            throw "BACKUP_SQLITE_SNAPSHOT_TIMEOUT:$keyStr"
                        }
                        [void][Threading.Tasks.Task]::WaitAll(@($outTask, $errTask), 5000)
                        $snapErr = if ($errTask.IsCompletedSuccessfully) { $errTask.Result } else { '' }
                        if ($procSnap.ExitCode -ne 0 -or -not [IO.File]::Exists($snapOut)) {
                            throw ("BACKUP_SQLITE_SNAPSHOT_FAILED:{0}:{1}" -f $keyStr, $snapErr.Trim())
                        }
                    } finally {
                        $procSnap.Dispose()
                    }
                    if ($seenArchivePaths.Add($archPath)) {
                        Add-BackupFileItem -ArchiveRelPath $archPath -FullPath $snapOut -List $items
                        $sqliteSnapshotCount++
                        $relSrc = if ($dbSrc.StartsWith($srcNorm, [StringComparison]::OrdinalIgnoreCase)) { $dbSrc.Substring($srcNorm.Length).Replace('\', '/') } else { $null }
                        $sqliteSources.Add([ordered]@{ key = $keyStr; relPath = $relSrc; externalPath = if ($null -eq $relSrc) { $dbSrc } else { $null } })
                    }
                }
            }
        }

    $sorted = @($items | Sort-Object -Property { $_['path'] })
    [long]$totalBytes = 0
    $manifestFiles = @($sorted | ForEach-Object {
        $totalBytes += [long]$_['bytes']
        [ordered]@{
            path   = $_['path']
            sha256 = $_['sha256']
            bytes  = $_['bytes']
        }
    })

    $stamp = [DateTimeOffset]::UtcNow.ToString('yyyyMMdd-HHmmss')
    # Concurrent runs select their own names before staging any archive files.
    $archiveName = "studio-backup-$stamp-" + [guid]::NewGuid().ToString('N').Substring(0, 12) + '.zip'
    $archivePath = Join-Path $destDir $archiveName
    $sidecarPath = "$archivePath.sha256.json"
    $archiveSha256 = $null

    $sigOutPath = $null
    $keyFingerprint = $null
    $shouldSign = -not [string]::IsNullOrWhiteSpace($SigningKeyPath)
    if ($DryRun) {
        if (($manifestFiles.Count + 1) -gt $script:BackupMaxEntries) { throw 'BACKUP_MAX_ENTRIES_EXCEEDED' }
        if ($totalBytes -gt $script:BackupMaxUncompressedBytes) { throw 'BACKUP_MAX_BYTES_EXCEEDED' }
        if ($shouldSign) {
            $null = Assert-KbLocalPath -Path $SigningKeyPath -MustExist:$true
            $sigOutPath = "$archivePath.sig.json"
        }
    } else {
        [void][IO.Directory]::CreateDirectory($destDir)
        $stagingName = '.backup-stage-' + [guid]::NewGuid().ToString('N')
        $stage = (New-Item -ItemType Directory -Path (Join-Path $destDir $stagingName) -ErrorAction Stop).FullName
        $stagedArchive = Join-Path $stage $archiveName
        $stagedSidecar = "$stagedArchive.sha256.json"
        $stagedSignature = "$stagedArchive.sig.json"
        $published = [Collections.Generic.List[string]]::new()
        try {
            $manifestObj = [ordered]@{
                schemaVersion       = 1
                createdAtUtc        = [DateTimeOffset]::UtcNow.ToString('o')
                includeInbox        = [bool]$IncludeInbox
                sqliteSnapshotCount = $sqliteSnapshotCount
                sqliteSources       = @($sqliteSources)
                fileCount           = $manifestFiles.Count
                totalBytes          = $totalBytes
                files               = $manifestFiles
            }
            $manifestBytes = $script:BackupUtf8.GetBytes((($manifestObj | ConvertTo-Json -Depth 10) -replace "`r`n", "`n") + "`n")
            if (($manifestFiles.Count + 1) -gt $script:BackupMaxEntries) {
                throw 'BACKUP_MAX_ENTRIES_EXCEEDED'
            }
            if (($totalBytes + $manifestBytes.LongLength) -gt $script:BackupMaxUncompressedBytes) {
                throw 'BACKUP_MAX_BYTES_EXCEEDED'
            }

            $fs = [IO.File]::Open($stagedArchive, [IO.FileMode]::CreateNew, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None)
            try {
                $zip = [IO.Compression.ZipArchive]::new($fs, [IO.Compression.ZipArchiveMode]::Create, $false, $script:BackupZipUtf8)
                try {
                    $me = $zip.CreateEntry('BACKUP-MANIFEST.json', [IO.Compression.CompressionLevel]::Optimal)
                    $ms = $me.Open()
                    try { $ms.Write($manifestBytes, 0, $manifestBytes.Length) } finally { $ms.Dispose() }

                    $streamBuf = [byte[]]::new(65536)
                    foreach ($item in $sorted) {
                        $entryLevel = if ($item.Contains('entryLevel')) { $item['entryLevel'] } else { [IO.Compression.CompressionLevel]::Optimal }
                        $ze = $zip.CreateEntry($item['path'], $entryLevel)
                        $zs = $ze.Open()
                        $incHash = [Security.Cryptography.IncrementalHash]::CreateHash([Security.Cryptography.HashAlgorithmName]::SHA256)
                        [long]$writtenBytes = 0
                        try {
                            $srcStream = [IO.File]::OpenRead($item['fullPath'])
                            try {
                                while (($read = $srcStream.Read($streamBuf, 0, $streamBuf.Length)) -gt 0) {
                                    $incHash.AppendData($streamBuf, 0, $read)
                                    $zs.Write($streamBuf, 0, $read)
                                    $writtenBytes += $read
                                }
                            } finally { $srcStream.Dispose() }
                            $gotStreamSha = [Convert]::ToHexString($incHash.GetHashAndReset()).ToLowerInvariant()
                            if ($writtenBytes -ne [long]$item['bytes'] -or $gotStreamSha -cne $item['sha256']) {
                                throw "BACKUP_TOCTOU_MODIFIED:$($item['path'])"
                            }
                        } finally {
                            $incHash.Dispose()
                            $zs.Dispose()
                        }
                    }
                } finally {
                    $zip.Dispose()
                }
            } finally {
                $fs.Dispose()
            }

            $archiveSha256 = Get-BackupFileSha256Hex -FilePath $stagedArchive
            $sidecarObj = [ordered]@{
                archiveFile   = $archiveName
                archiveSha256 = $archiveSha256
                fileCount     = $manifestFiles.Count
                totalBytes    = $totalBytes
            }
            $sidecarJson = (($sidecarObj | ConvertTo-Json -Depth 6) -replace "`r`n", "`n") + "`n"
            [IO.File]::WriteAllBytes($stagedSidecar, $script:BackupUtf8.GetBytes($sidecarJson))

            if ($shouldSign) {
                $sigRes = New-DfArtifactSignature -ArtifactPath $stagedArchive -PrivateKeyPath $SigningKeyPath -Signer $Signer
                $sigOutPath = "$archivePath.sig.json"
                $keyFingerprint = $sigRes.keyFingerprintSha256
            }

            $selfExtractDir = Join-Path $stage 'self-verify'
            $selfVerArgs = @{
                ArchivePath    = $stagedArchive
                ExtractionRoot = $selfExtractDir
            }
            if ($shouldSign) {
                $selfVerArgs['ExpectedKeyFingerprint'] = $keyFingerprint
                $selfVerArgs['RequirePinnedKey'] = $true
            }
            try {
                $null = Invoke-BackupArchiveVerification @selfVerArgs
            } finally {
                if ([IO.Directory]::Exists($selfExtractDir)) {
                    Remove-Item -LiteralPath $selfExtractDir -Recurse -Force -ErrorAction SilentlyContinue
                }
            }

            # Publish the archive last so restore never discovers an incomplete set.
            [IO.File]::Move($stagedSidecar, $sidecarPath)
            $published.Add($sidecarPath)
            if ($shouldSign) {
                [IO.File]::Move($stagedSignature, $sigOutPath)
                $published.Add($sigOutPath)
            }
            [IO.File]::Move($stagedArchive, $archivePath)
        } catch {
            foreach ($file in $published) {
                try { [IO.File]::Delete($file) }
                catch { Write-Warning "Backup could not remove '$file' after publication failed: $($_.Exception.Message)" }
            }
            throw
        } finally {
            try {
                foreach ($file in @($stagedArchive, $stagedSidecar, $stagedSignature)) {
                    [IO.File]::Delete($file)
                }
                [IO.Directory]::Delete($stage)
            } catch {
                Write-Warning "Backup could not remove staging directory '$stage': $($_.Exception.Message)"
            }
        }
    }


    return [pscustomobject][ordered]@{
        status               = if ($DryRun) { 'dry_run' } else { 'created' }
        projectRoot          = $srcRoot
        outDir               = $destDir
        includeInbox         = [bool]$IncludeInbox
        sqliteSnapshotCount  = $sqliteSnapshotCount
        archiveFile          = $archiveName
        archivePath          = $archivePath
        sidecarPath          = $sidecarPath
        archiveSha256        = $archiveSha256
        signaturePath        = $sigOutPath
        keyFingerprintSha256 = $keyFingerprint
        fileCount            = $manifestFiles.Count
        totalBytes           = $totalBytes
        skippedCount         = $skippedEntries.Count
        skippedPreview       = @($skippedEntries | Select-Object -First 50)
        files                = $manifestFiles
    }
    } catch {
        $sqlitePrimaryErr = $_
        throw
    } finally {
        if ($null -ne $sqliteSnapStage) {
            Remove-DfOwnedTempDirectory -Directory $sqliteSnapStage -PrimaryError $sqlitePrimaryErr
        }
    }
}

function Test-DfBackupArchive {
    <#
    .SYNOPSIS
    Safely verifies backup ZIP SHA-256 sidecar, optional ECDSA signature, zip-slip bounds, manifest completeness, and file hashes.
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$ArchivePath,
        [string]$PublicKeyPath,
        [string]$ExpectedKeyFingerprint,
        [switch]$RequirePinnedKey,
        [switch]$AllowMissingSidecar
    )

    return Invoke-BackupArchiveVerification @PSBoundParameters
}

function Invoke-BackupArchiveVerification {
    param(
        [Parameter(Mandatory)][string]$ArchivePath,
        [string]$ExtractionRoot,
        [string]$PublicKeyPath,
        [string]$ExpectedKeyFingerprint,
        [switch]$RequirePinnedKey,
        [switch]$AllowMissingSidecar
    )

    $zipPath = Assert-KbLocalPath -Path $ArchivePath -MustExist:$true
    if (-not [IO.File]::Exists($zipPath)) { throw 'BACKUP_ARCHIVE_MISSING' }

    $actualZipSha = Get-BackupFileSha256Hex -FilePath $zipPath
    $sidecarPath = "$zipPath.sha256.json"
    if ([IO.File]::Exists($sidecarPath)) {
        $sidecar = [IO.File]::ReadAllText($sidecarPath, $script:BackupUtf8) | ConvertFrom-Json -AsHashtable
        if (-not $sidecar.ContainsKey('archiveSha256') -or [string]$sidecar['archiveSha256'] -cne $actualZipSha) {
            throw 'BACKUP_ARCHIVE_SHA_MISMATCH'
        }
    } elseif (-not $AllowMissingSidecar) {
        throw 'BACKUP_SIDECAR_MISSING'
    }

    $sigVerified = $false
    $sigFingerprint = $null
    $keyPinned = $false
    $sigPath = "$zipPath.sig.json"
    $hasKeyPin = (-not [string]::IsNullOrWhiteSpace($PublicKeyPath)) -or
                 (-not [string]::IsNullOrWhiteSpace($ExpectedKeyFingerprint)) -or
                 [bool]$RequirePinnedKey
    if ([IO.File]::Exists($sigPath)) {
        $vArgs = @{ ArtifactPath = $zipPath; SignaturePath = $sigPath }
        if (-not [string]::IsNullOrWhiteSpace($PublicKeyPath)) {
            $vArgs['ExpectedPublicKeyPath'] = $PublicKeyPath
        }
        if ($PSBoundParameters.ContainsKey('ExpectedKeyFingerprint')) {
            $vArgs['ExpectedKeyFingerprint'] = $ExpectedKeyFingerprint
        }
        if ($RequirePinnedKey) {
            $vArgs['RequirePinnedKey'] = $true
        }
        $sigCheck = Test-DfArtifactSignature @vArgs
        $sigVerified = $true
        $sigFingerprint = $sigCheck.keyFingerprintSha256
        $keyPinned = (-not [string]::IsNullOrWhiteSpace($PublicKeyPath)) -or (-not [string]::IsNullOrWhiteSpace($ExpectedKeyFingerprint))
    } elseif ($hasKeyPin) {
        throw 'BACKUP_SIGNATURE_MISSING'
    }

    $maxEntries = $script:BackupMaxEntries
    [long]$maxUncompressedBytes = $script:BackupMaxUncompressedBytes
    $maxCompressionRatio = $script:BackupMaxCompressionRatio
    [long]$ratioCheckMinBytes = $script:BackupRatioCheckMinBytes
    [long]$extractedBytesTotal = 0
    $entryCount = 0

    $extraction = $null
    $operationError = $null
    try {
        if ($ExtractionRoot) {
            $tempDir = $ExtractionRoot
            if (Test-Path -LiteralPath $tempDir) { throw 'BACKUP_EXTRACTION_EXISTS' }
            [void][IO.Directory]::CreateDirectory($tempDir)
        } else {
            $extraction = New-DfOwnedTempDirectory -Prefix 'df-backup-verify'
            $tempDir = $extraction.Payload
        }
        $tempNorm = ([IO.Path]::GetFullPath($tempDir)).TrimEnd([IO.Path]::DirectorySeparatorChar) + [IO.Path]::DirectorySeparatorChar
        $zip = [IO.Compression.ZipFile]::Open($zipPath, [IO.Compression.ZipArchiveMode]::Read, $script:BackupZipUtf8)
        try {
            $buf = [byte[]]::new(65536)
            foreach ($entry in $zip.Entries) {
                $entryCount++
                if ($entryCount -gt $maxEntries) { throw 'BACKUP_ZIP_BOMB_DETECTED' }
                $rawEntryName = [string]$entry.FullName
                if ([string]::IsNullOrWhiteSpace($rawEntryName)) { continue }
                if ($rawEntryName.StartsWith('/') -or $rawEntryName.StartsWith('\') -or $rawEntryName.Contains(':')) {
                    throw 'BACKUP_ZIP_SLIP_DETECTED'
                }
                $norm = $rawEntryName.Replace('\', '/')
                if ($norm.Split('/') -contains '..') {
                    throw 'BACKUP_ZIP_SLIP_DETECTED'
                }

                $targetPath = [IO.Path]::GetFullPath([IO.Path]::Combine($tempDir, $norm))
                if (-not $targetPath.StartsWith($tempNorm, [StringComparison]::OrdinalIgnoreCase)) {
                    throw 'BACKUP_ZIP_SLIP_DETECTED'
                }

                if ($norm.EndsWith('/')) {
                    if (-not [IO.Directory]::Exists($targetPath)) {
                        [void][IO.Directory]::CreateDirectory($targetPath)
                    }
                    continue
                }

                $parent = Split-Path -Parent $targetPath
                if (-not [IO.Directory]::Exists($parent)) {
                    [void][IO.Directory]::CreateDirectory($parent)
                }
                if ($entry.Length -ge $ratioCheckMinBytes -and ($entry.CompressedLength -le 0 -or ($entry.Length / $entry.CompressedLength) -gt $maxCompressionRatio)) {
                    throw 'BACKUP_ZIP_BOMB_RATIO'
                }
                [long]$entryExtractedBytes = 0
                $es = $entry.Open()
                try {
                    $outFs = [IO.File]::Open($targetPath, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
                    try {
                        while (($read = $es.Read($buf, 0, $buf.Length)) -gt 0) {
                            $entryExtractedBytes += $read
                            $extractedBytesTotal += $read
                            if ($extractedBytesTotal -gt $maxUncompressedBytes) { throw 'BACKUP_ZIP_BOMB_DETECTED' }
                            if ($entryExtractedBytes -ge $ratioCheckMinBytes -and ($entry.CompressedLength -le 0 -or ($entryExtractedBytes / $entry.CompressedLength) -gt $maxCompressionRatio)) {
                                throw 'BACKUP_ZIP_BOMB_RATIO'
                            }
                            $outFs.Write($buf, 0, $read)
                        }
                    } finally { $outFs.Dispose() }
                } finally {
                    $es.Dispose()
                }
            }
        } finally {
            $zip.Dispose()
        }

        $manifestPath = Join-Path $tempDir 'BACKUP-MANIFEST.json'
        if (-not [IO.File]::Exists($manifestPath)) { throw 'BACKUP_MANIFEST_MISSING' }
        $manifestBytes = [IO.File]::ReadAllBytes($manifestPath)
        $manifestSha256 = Get-BackupSha256Hex -Bytes $manifestBytes
        $manifest = $script:BackupUtf8.GetString($manifestBytes).TrimStart([char]0xFEFF) | ConvertFrom-Json -AsHashtable -DateKind String
        if (-not $manifest.ContainsKey('files')) { throw 'BACKUP_MANIFEST_INVALID' }

        $expectedSet = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::OrdinalIgnoreCase)
        $expectedHashes = @{}
        $verifiedFiles = 0
        [long]$totalBytes = 0

        foreach ($rec in @($manifest['files'])) {
            $rel = ([string]$rec['path']).Replace('\', '/')
            $expectedSha = ([string]$rec['sha256']).ToLowerInvariant()
            if ($rel.StartsWith('/') -or ($rel.Split('/') -contains '..') -or $rel.Contains(':')) {
                throw 'BACKUP_ZIP_SLIP_DETECTED'
            }
            $null = $expectedSet.Add($rel)
            $expectedHashes[$rel] = $expectedSha
            $full = [IO.Path]::GetFullPath([IO.Path]::Combine($tempDir, $rel))
            if (-not $full.StartsWith($tempNorm, [StringComparison]::OrdinalIgnoreCase)) {
                throw 'BACKUP_ZIP_SLIP_DETECTED'
            }
            if (-not [IO.File]::Exists($full)) {
                throw "BACKUP_FILE_MISSING:$rel"
            }
            $fileBytes = [IO.File]::ReadAllBytes($full)
            $gotSha = Get-BackupSha256Hex -Bytes $fileBytes
            if ($gotSha -cne $expectedSha) {
                throw "BACKUP_FILE_SHA_MISMATCH:$rel"
            }
            $verifiedFiles++
            $totalBytes += $fileBytes.LongLength
        }

        if ($manifest.ContainsKey('fileCount') -and [int]$manifest['fileCount'] -ne $verifiedFiles) {
            throw 'BACKUP_MANIFEST_INVALID'
        }
        if ($manifest.ContainsKey('totalBytes') -and [long]$manifest['totalBytes'] -ne $totalBytes) {
            throw 'BACKUP_MANIFEST_INVALID'
        }

        foreach ($f in @(Get-ChildItem -LiteralPath $tempDir -Recurse -File -Force)) {
            $rel = [IO.Path]::GetRelativePath($tempDir, $f.FullName).Replace('\', '/')
            if ($rel -ceq 'BACKUP-MANIFEST.json') { continue }
            if (-not $expectedSet.Contains($rel)) {
                throw "BACKUP_UNLISTED_FILE:$rel"
            }
        }

        $result = [pscustomobject][ordered]@{
            status               = 'pass'
            archivePath          = $zipPath
            archiveSha256        = $actualZipSha
            signatureVerified    = $sigVerified
            keyFingerprintSha256 = $sigFingerprint
            keyPinned            = $keyPinned
            signatureTrust       = if ($sigVerified) { if ($keyPinned) { 'PINNED_TRUSTED' } else { 'CRYPTO_VALID_UNPINNED' } } else { 'UNSIGNED' }
            verifiedFiles        = $verifiedFiles
            totalBytes           = $totalBytes
            includeInbox         = ($manifest.ContainsKey('includeInbox') -and [bool]$manifest['includeInbox'])
            manifestSha256       = $manifestSha256
            createdAtUtc         = if ($manifest.ContainsKey('createdAtUtc')) { [string]$manifest['createdAtUtc'] } else { $null }
            expectedHashes       = $expectedHashes
        }
    } catch {
        $operationError = $_
        throw
    } finally {
        if ($null -ne $extraction) {
            Remove-DfOwnedTempDirectory -Directory $extraction -PrimaryError $operationError
        }
    }
    return $result
}

function Write-BackupRestoreJournal {
    param(
        [Parameter(Mandatory)][string]$Path,
        [Parameter(Mandatory)]$Document
    )
    $tmpPath = $Path + '.tmp-' + [guid]::NewGuid().ToString('N')
    try {
        [IO.File]::WriteAllText($tmpPath, (($Document | ConvertTo-Json -Depth 4) -replace "`r`n", "`n"), $script:BackupUtf8)
        [IO.File]::Move($tmpPath, $Path, $true)
    } finally {
        if ([IO.File]::Exists($tmpPath)) { [IO.File]::Delete($tmpPath) }
    }
}

function Assert-BackupPathOutsideGit {
    param(
        [Parameter(Mandatory)][string]$Path,
        [Parameter(Mandatory)][string]$ErrorCode
    )
    for ($parent = [IO.DirectoryInfo]::new($Path); $null -ne $parent; $parent = $parent.Parent) {
        $dir = $parent.FullName
        if ((Test-Path -LiteralPath (Join-Path $dir '.git')) -or
            (([IO.File]::Exists((Join-Path $dir 'HEAD'))) -and
             ([IO.File]::Exists((Join-Path $dir 'config'))) -and
             ([IO.Directory]::Exists((Join-Path $dir 'objects'))) -and
             ([IO.Directory]::Exists((Join-Path $dir 'refs'))))) {
            throw $ErrorCode
        }
    }
}

function Get-BackupTargetInventory {
    param([Parameter(Mandatory)][string]$TargetDir)

    $relSet = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::OrdinalIgnoreCase)
    $fingerprintLines = [Collections.Generic.List[string]]::new()
    if (-not [IO.Directory]::Exists($TargetDir)) {
        return [pscustomobject]@{
            exists   = $false
            relSet   = $relSet
            planHash = ''
        }
    }

    $targetChecked = Assert-KbLocalPath -Path $TargetDir -MustExist:$true
    $pendingDirs = [Collections.Generic.Stack[string]]::new()
    $pendingDirs.Push($targetChecked)
    while ($pendingDirs.Count -gt 0) {
        $curDir = $pendingDirs.Pop()
        foreach ($entry in @(Get-ChildItem -LiteralPath $curDir -Force -ErrorAction Stop)) {
            if (($entry.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
                throw 'KB2_REPARSE_POINT'
            }
            if ($entry.PSIsContainer) {
                $pendingDirs.Push($entry.FullName)
            } else {
                $rel = ([IO.Path]::GetRelativePath($targetChecked, $entry.FullName)).Replace('\', '/')
                [void]$relSet.Add($rel)
                $fingerprintLines.Add(("{0}|{1}|{2}" -f $rel, $entry.Length, $entry.LastWriteTimeUtc.Ticks))
            }
        }
    }
    $sortedLines = @($fingerprintLines | Sort-Object { $_ })
    $payloadText = "EXISTS`n" + ($sortedLines -join "`n")
    $planHash = Get-BackupSha256Hex -Bytes ($script:BackupUtf8.GetBytes($payloadText))
    return [pscustomobject]@{
        exists   = $true
        relSet   = $relSet
        planHash = $planHash
    }
}

function Restore-DfBackupArchive {
    <#
    .SYNOPSIS
    Verifies a backup ZIP archive and restores its contents into a target directory (or validates via -DryRun).
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$ArchivePath,
        [Parameter(Mandatory)][string]$OutDir,
        [string]$PublicKeyPath,
        [string]$ExpectedKeyFingerprint,
        [switch]$RequirePinnedKey,
        [switch]$AllowMissingSidecar,
        [switch]$Force,
        [switch]$AllowDeleteExtraneous,
        [switch]$KeepPrevious,
        [switch]$DryRun
    )

    $zip = Assert-KbLocalPath -Path $ArchivePath -MustExist:$true
    if (-not [IO.File]::Exists($zip)) { throw 'BACKUP_ARCHIVE_NOT_FOUND' }

    $destDir = Assert-KbLocalPath -Path $OutDir -MustExist:$false
    if ([IO.File]::Exists($destDir)) { throw 'BACKUP_RESTORE_OUTDIR_IS_FILE' }
    Assert-BackupPathOutsideGit -Path $destDir -ErrorCode 'BACKUP_RESTORE_OUTDIR_INSIDE_REPO'

    $destTrimmed = [IO.Path]::TrimEndingDirectorySeparator($destDir)
    $destWithSep = $destTrimmed + [IO.Path]::DirectorySeparatorChar
    if ($zip.Equals($destTrimmed, [StringComparison]::OrdinalIgnoreCase) -or
        $zip.StartsWith($destWithSep, [StringComparison]::OrdinalIgnoreCase)) {
        throw 'BACKUP_RESTORE_ARCHIVE_INSIDE_OUTDIR'
    }

    $initialTarget = Get-BackupTargetInventory -TargetDir $destDir
    $initialExists = [bool]$initialTarget.exists
    if (-not $Force -and $initialExists -and [Linq.Enumerable]::Any([IO.Directory]::EnumerateFileSystemEntries($destDir))) {
        throw 'BACKUP_RESTORE_OUTDIR_NOT_EMPTY'
    }

    $destParent = Split-Path -Parent $destDir
    if ([string]::IsNullOrWhiteSpace($destParent)) { throw 'BACKUP_RESTORE_PARENT_REQUIRED' }
    $destParentChecked = Assert-KbLocalPath -Path $destParent -MustExist:$false
    Assert-BackupPathOutsideGit -Path $destParentChecked -ErrorCode 'BACKUP_RESTORE_OUTDIR_INSIDE_REPO'

    if ([IO.Directory]::Exists($destParentChecked)) {
        foreach ($jFile in @(Get-ChildItem -LiteralPath $destParentChecked -Filter '.df-restore-journal-*.json' -File -Force -ErrorAction SilentlyContinue)) {
            $jRaw = ''
            try {
                $jRaw = [IO.File]::ReadAllText($jFile.FullName, $script:BackupUtf8)
                $jObj = $jRaw | ConvertFrom-Json
                if ($null -ne $jObj -and
                    ([string]$jObj.state -in @('swapping', 'rollback_required')) -and
                    [IO.Path]::TrimEndingDirectorySeparator([string]$jObj.destDir).Equals($destTrimmed, [StringComparison]::OrdinalIgnoreCase)) {
                    throw ("BACKUP_RESTORE_PENDING_JOURNAL:" + $jFile.Name)
                }
            } catch {
                if ($_.Exception.Message.StartsWith('BACKUP_RESTORE_PENDING_JOURNAL:', [StringComparison]::Ordinal)) {
                    throw
                }
                throw ("BACKUP_RESTORE_JOURNAL_CORRUPT:" + $jFile.Name)
            }
        }
    }

    $tempRoot = Assert-KbLocalPath -Path ([IO.Path]::GetTempPath()) -MustExist:$true
    $staging = New-DfOwnedTempDirectory -Prefix 'df-restore' -Parent $tempRoot
    $stage = $staging.Payload
    $operationError = $null
    $siblingNew = $null
    try {
        $restored = Join-Path $stage 'extracted'
        $archiveHandle = [IO.File]::OpenRead($zip)
        try {
            $verCall = @{
                ArchivePath         = $zip
                PublicKeyPath       = $PublicKeyPath
                AllowMissingSidecar = [bool]$AllowMissingSidecar
                ExtractionRoot      = $restored
            }
            if ($PSBoundParameters.ContainsKey('ExpectedKeyFingerprint')) {
                $verCall['ExpectedKeyFingerprint'] = $ExpectedKeyFingerprint
            }
            if ($RequirePinnedKey) {
                $verCall['RequirePinnedKey'] = $true
            }
            $verified = Invoke-BackupArchiveVerification @verCall
        } finally {
            $archiveHandle.Dispose()
        }

        $archiveRelSet = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::OrdinalIgnoreCase)
        $extractedEntries = @(Get-ChildItem -LiteralPath $restored -Recurse -File -Force)
        foreach ($entry in $extractedEntries) {
            $rel = ([IO.Path]::GetRelativePath($restored, $entry.FullName)).Replace('\', '/')
            [void]$archiveRelSet.Add($rel)
        }

        $createList = [Collections.Generic.List[string]]::new()
        $overwriteList = [Collections.Generic.List[string]]::new()
        $removeList = [Collections.Generic.List[string]]::new()
        foreach ($rel in $archiveRelSet) {
            if ($initialTarget.relSet.Contains($rel)) {
                $overwriteList.Add($rel)
            } else {
                $createList.Add($rel)
            }
        }
        foreach ($rel in $initialTarget.relSet) {
            if (-not $archiveRelSet.Contains($rel)) {
                $removeList.Add($rel)
            }
        }
        $sortedRemovals = @($removeList | Sort-Object { $_ })
        $removedPreview = @($sortedRemovals | Select-Object -First 50)
        $planObj = [pscustomobject][ordered]@{
            mode                        = if ($initialTarget.exists) { 'replace_existing' } else { 'create_new' }
            createCount                 = $createList.Count
            overwriteCount              = $overwriteList.Count
            removeCount                 = $sortedRemovals.Count
            removedPaths                = $removedPreview
            removedPathsTruncated       = ($sortedRemovals.Count -gt 50)
            destructive                 = ($overwriteList.Count -gt 0 -or $sortedRemovals.Count -gt 0)
            requiresAllowDeleteExtraneous = ($sortedRemovals.Count -gt 0)
            planHash                    = $initialTarget.planHash
        }

        if (-not $DryRun -and $sortedRemovals.Count -gt 0 -and -not $AllowDeleteExtraneous) {
            throw ("BACKUP_RESTORE_EXTRANEOUS_FILES_BLOCKED:" + $sortedRemovals.Count)
        }

        $keptPreviousDir = $null
        if (-not $DryRun) {
            [void][IO.Directory]::CreateDirectory($destParentChecked)
            $siblingNew = Join-Path $destParentChecked ('.df-restore-new-' + [guid]::NewGuid().ToString('N'))
            [void][IO.Directory]::CreateDirectory($siblingNew)
            $siblingChecked = Assert-KbLocalPath -Path $siblingNew -MustExist:$true
            $siblingNorm = $siblingChecked.TrimEnd([IO.Path]::DirectorySeparatorChar) + [IO.Path]::DirectorySeparatorChar
            $copiedCount = 0
            $copiedBytes = [long]0
            foreach ($entry in $extractedEntries) {
                $rel = [IO.Path]::GetRelativePath($restored, $entry.FullName)
                $targetPath = [IO.Path]::Combine($siblingChecked, $rel)
                $parentDir = [IO.Path]::GetDirectoryName($targetPath)
                if (-not [string]::IsNullOrWhiteSpace($parentDir)) {
                    $safeParent = Assert-KbLocalPath -Path $parentDir -MustExist:$false
                    if (-not ($safeParent.Equals($siblingChecked, [StringComparison]::OrdinalIgnoreCase) -or
                              $safeParent.StartsWith($siblingNorm, [StringComparison]::OrdinalIgnoreCase))) {
                        throw 'BACKUP_RESTORE_PATH_ESCAPE'
                    }
                    [void][IO.Directory]::CreateDirectory($safeParent)
                }
                $safeTarget = Assert-KbLocalPath -Path $targetPath -MustExist:$false
                if (-not $safeTarget.StartsWith($siblingNorm, [StringComparison]::OrdinalIgnoreCase)) {
                    throw 'BACKUP_RESTORE_PATH_ESCAPE'
                }
                [IO.File]::Copy($entry.FullName, $safeTarget, $false)
                if ($rel.Replace('\', '/') -cne 'BACKUP-MANIFEST.json') {
                    $copiedCount++
                    $copiedBytes += $entry.Length
                }
            }
            if ($copiedCount -ne [int]$verified.verifiedFiles -or $copiedBytes -ne [long]$verified.totalBytes) {
                throw 'BACKUP_RESTORE_STAGE_COUNT_MISMATCH'
            }

            $targetLock = Enter-BackupTargetLock -ParentDir $destParentChecked -DestTrimmed $destTrimmed
            try {
                $preSwapTarget = Get-BackupTargetInventory -TargetDir $destDir
                if (-not $Force) {
                    if ($preSwapTarget.exists -and [Linq.Enumerable]::Any([IO.Directory]::EnumerateFileSystemEntries($destDir))) {
                        throw 'BACKUP_RESTORE_OUTDIR_NOT_EMPTY'
                    }
                    if ((-not $initialExists) -and $preSwapTarget.exists) {
                        throw 'BACKUP_RESTORE_TARGET_CHANGED'
                    }
                } elseif ($preSwapTarget.exists -ne $initialTarget.exists -or $preSwapTarget.planHash -cne $initialTarget.planHash) {
                    throw 'BACKUP_RESTORE_TARGET_CHANGED'
                }

                if (-not $Force) {
                    if ($preSwapTarget.exists) {
                        $siblingEmpty = Join-Path $destParentChecked ('.df-restore-empty-' + [guid]::NewGuid().ToString('N'))
                        [IO.Directory]::Move($destDir, $siblingEmpty)
                        try {
                            if ([Linq.Enumerable]::Any([IO.Directory]::EnumerateFileSystemEntries($siblingEmpty))) {
                                throw 'BACKUP_RESTORE_OUTDIR_NOT_EMPTY'
                            }
                            [IO.Directory]::Move($siblingChecked, $destDir)
                            $siblingNew = $null
                        } catch {
                            $primaryErr = $_
                            try { [IO.Directory]::Move($siblingEmpty, $destDir) } catch {
                                $rollbackErr = $_
                                throw "BACKUP_RESTORE_SWAP_AND_ROLLBACK_FAILED:$($primaryErr.Exception.Message)|$($rollbackErr.Exception.Message)"
                            }
                            throw
                        }
                        # Never recursively remove entries added after the check.
                        try { [IO.Directory]::Delete($siblingEmpty, $false) } catch { Write-Warning "BACKUP_RESTORE_EMPTY_DIR_RETAINED:$siblingEmpty" }
                    } else {
                        [IO.Directory]::Move($siblingChecked, $destDir)
                        $siblingNew = $null
                    }
                    $postVerify = Test-BackupPublishedTree -TargetDir $destDir -ExpectedHashes $verified.expectedHashes -ExpectedManifestSha256 $verified.manifestSha256
                    if (-not $postVerify.ok) {
                        Remove-BackupOwnedFilesOnly -TargetDir $destDir -ExpectedHashes $verified.expectedHashes -ExpectedManifestSha256 $verified.manifestSha256
                        throw ('BACKUP_RESTORE_POST_VERIFY_FAILED:' + ($postVerify.mismatches -join ','))
                    }
                } elseif (-not [IO.Directory]::Exists($destDir)) {
                    [IO.Directory]::Move($siblingChecked, $destDir)
                    $siblingNew = $null
                    $postVerify = Test-BackupPublishedTree -TargetDir $destDir -ExpectedHashes $verified.expectedHashes -ExpectedManifestSha256 $verified.manifestSha256
                    if (-not $postVerify.ok) {
                        Remove-BackupOwnedFilesOnly -TargetDir $destDir -ExpectedHashes $verified.expectedHashes -ExpectedManifestSha256 $verified.manifestSha256
                        throw ('BACKUP_RESTORE_POST_VERIFY_FAILED:' + ($postVerify.mismatches -join ','))
                    }
                } else {
                    $siblingPrev = Join-Path $destParentChecked ('.df-restore-prev-' + [guid]::NewGuid().ToString('N'))
                    $journalPath = Join-Path $destParentChecked ('.df-restore-journal-' + [guid]::NewGuid().ToString('N') + '.json')
                    $journalDoc = [ordered]@{
                        schemaVersion = 1
                        state         = 'swapping'
                        destDir       = $destDir
                        prevDir       = $siblingPrev
                        newDir        = $siblingChecked
                        archivePath   = $zip
                        planHash      = $initialTarget.planHash
                        startedAtUtc  = [DateTime]::UtcNow.ToString('o')
                    }
                    Write-BackupRestoreJournal -Path $journalPath -Document $journalDoc
                    $movedOld = $false
                    try {
                        try {
                            [IO.Directory]::Move($destDir, $siblingPrev)
                            $movedOld = $true
                        } catch {
                            throw [IO.IOException]::new(("BACKUP_RESTORE_SWAP_FAILED:" + $_.Exception.Message), $_.Exception)
                        }
                        try {
                            [IO.Directory]::Move($siblingChecked, $destDir)
                            $siblingNew = $null
                        } catch {
                            $switchErr = $_.Exception.Message
                            try {
                                [IO.Directory]::Move($siblingPrev, $destDir)
                                $movedOld = $false
                            } catch {
                                $journalDoc['state'] = 'rollback_required'
                                $journalDoc['error'] = $switchErr
                                $journalDoc['rollbackError'] = $_.Exception.Message
                                Write-BackupRestoreJournal -Path $journalPath -Document $journalDoc
                                throw [IO.IOException]::new(("BACKUP_RESTORE_ROLLBACK_REQUIRED:$siblingPrev ($switchErr)"), $_.Exception)
                            }
                            throw [IO.IOException]::new(("BACKUP_RESTORE_SWAP_FAILED:$switchErr"), $_.Exception)
                        }

                        $postVerify = Test-BackupPublishedTree -TargetDir $destDir -ExpectedHashes $verified.expectedHashes -ExpectedManifestSha256 $verified.manifestSha256
                        if (-not $postVerify.ok) {
                            $siblingFailed = Join-Path $destParentChecked ('.df-restore-failed-' + [guid]::NewGuid().ToString('N'))
                            try {
                                [IO.Directory]::Move($destDir, $siblingFailed)
                                [IO.Directory]::Move($siblingPrev, $destDir)
                                $movedOld = $false
                                if ($postVerify.foreignFiles.Count -eq 0) {
                                    Remove-Item -LiteralPath $siblingFailed -Recurse -Force -ErrorAction SilentlyContinue
                                }
                            } catch {
                                $journalDoc['state'] = 'rollback_required'
                                $journalDoc['error'] = 'BACKUP_RESTORE_POST_VERIFY_FAILED'
                                $journalDoc['rollbackError'] = $_.Exception.Message
                                Write-BackupRestoreJournal -Path $journalPath -Document $journalDoc
                                throw [IO.IOException]::new(("BACKUP_RESTORE_ROLLBACK_REQUIRED:$siblingPrev (post_verify_failed)"), $_.Exception)
                            }
                            throw ('BACKUP_RESTORE_POST_VERIFY_FAILED:' + ($postVerify.mismatches -join ','))
                        }

                        if ($movedOld -and [IO.Directory]::Exists($siblingPrev)) {
                            if ($KeepPrevious) {
                                $keptPreviousDir = $siblingPrev
                            } else {
                                Remove-Item -LiteralPath $siblingPrev -Recurse -Force -ErrorAction SilentlyContinue
                            }
                        }
                        if ([IO.File]::Exists($journalPath)) {
                            try { [IO.File]::Delete($journalPath) } catch { $journalDoc['state'] = 'completed'; $journalDoc['completedAtUtc'] = [DateTime]::UtcNow.ToString('o'); Write-BackupRestoreJournal -Path $journalPath -Document $journalDoc }
                        }
                    } catch {
                        if (-not $movedOld -and [IO.File]::Exists($journalPath)) {
                            [IO.File]::Delete($journalPath)
                        }
                        throw
                    }
                }
            } finally {
                Exit-BackupTargetLock -LockHandle $targetLock
            }
        }

        $result = [pscustomobject][ordered]@{
            status               = if ($DryRun) { 'dry_run' } else { 'restored' }
            archivePath          = $zip
            outDir               = $destDir
            archiveSha256        = $verified.archiveSha256
            signatureVerified    = $verified.signatureVerified
            keyFingerprintSha256 = $verified.keyFingerprintSha256
            keyPinned            = [bool]$verified.keyPinned
            signatureTrust       = [string]$verified.signatureTrust
            restoredFiles        = $verified.verifiedFiles
            totalBytes           = $verified.totalBytes
            previousBackupDir    = $keptPreviousDir
            plan                 = $planObj
        }
    } catch {
        $operationError = $_
        throw
    } finally {
        if ($null -ne $siblingNew -and [IO.Directory]::Exists($siblingNew)) {
            Remove-Item -LiteralPath $siblingNew -Recurse -Force -ErrorAction SilentlyContinue
        }
        Remove-DfOwnedTempDirectory -Directory $staging -PrimaryError $operationError
    }
    return $result
}

function Test-DfBackupRestoreDrill {
    <#
    .SYNOPSIS
    Restores a newly created or supplied backup to disposable staging and checks the restored KB.
    .DESCRIPTION
    rpoTargetOk reports zero catalog loss against the source at drill start.
    rtoMs starts when a backup is available and includes verification, extraction, and KB checks.
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$ProjectRoot,
        [string]$TempRoot = [IO.Path]::GetTempPath(),
        [string]$ArchivePath,
        [string]$PublicKeyPath,
        [string]$ExpectedKeyFingerprint,
        [switch]$RequirePinnedKey,
        [switch]$Strict
    )

    $source = Assert-KbLocalPath -Path $ProjectRoot -MustExist:$true
    $temp = [IO.Path]::TrimEndingDirectorySeparator((Assert-KbLocalPath -Path $TempRoot -MustExist:$true))
    $relative = [IO.Path]::GetRelativePath($source, $temp)
    if ($relative -eq '.' -or (-not [IO.Path]::IsPathRooted($relative) -and
            $relative -ne '..' -and -not $relative.StartsWith('..\', [StringComparison]::Ordinal))) {
        throw 'BACKUP_DRILL_TEMP_INSIDE_SOURCE'
    }
    Assert-BackupPathOutsideGit -Path $temp -ErrorCode 'BACKUP_DRILL_TEMP_INSIDE_REPO'

    $liveCatalog = Assert-KbLocalPath -Path (Join-Path $source 'knowledge/catalog.json') -MustExist:$true
    $sourceSha = Get-BackupFileSha256Hex -FilePath $liveCatalog
    $staging = New-DfOwnedTempDirectory -Prefix 'df-drill' -Parent $temp
    $stage = $staging.Payload
    $operationError = $null
    try {
        if ([string]::IsNullOrWhiteSpace($ArchivePath)) {
            $backup = Invoke-DfBackupRun -ProjectRoot $source -OutDir (Join-Path $stage 'backup')
            $ArchivePath = $backup.archivePath
        }
        $timer = [Diagnostics.Stopwatch]::StartNew()
        $archive = Assert-KbLocalPath -Path $ArchivePath -MustExist:$true
        $restored = Join-Path $stage 'restore'
        # Deny concurrent mutation or replacement of the ZIP between hash and extraction.
        $archiveHandle = [IO.File]::OpenRead($archive)
        try {
            try { $archiveWriteUtc = [IO.File]::GetLastWriteTimeUtc($archiveHandle.SafeFileHandle) } catch { $archiveWriteUtc = $null }
            $drillVerCall = @{
                ArchivePath    = $archive
                PublicKeyPath  = $PublicKeyPath
                ExtractionRoot = $restored
            }
            if ($PSBoundParameters.ContainsKey('ExpectedKeyFingerprint')) {
                $drillVerCall['ExpectedKeyFingerprint'] = $ExpectedKeyFingerprint
            }
            if ($RequirePinnedKey) {
                $drillVerCall['RequirePinnedKey'] = $true
            }
            $verified = Invoke-BackupArchiveVerification @drillVerCall
        } finally {
            $archiveHandle.Dispose()
        }
        $restoredStudio = Join-Path $restored 'studio'
        [void][IO.Directory]::CreateDirectory((Join-Path $restoredStudio 'knowledge/records'))
        $sourceInv = Get-DfBackupStudioInventory -SourceRoot $source -IncludeInbox:$verified.includeInbox -IncludeHashes
        $restoredInv = Get-DfBackupStudioInventory -SourceRoot $restoredStudio -IncludeInbox:$verified.includeInbox -IncludeHashes
        $added = [Collections.Generic.List[string]]::new()
        $modified = [Collections.Generic.List[string]]::new()
        $deleted = [Collections.Generic.List[string]]::new()
        $rpoMismatchPaths = [Collections.Generic.List[string]]::new()
        # Diff frame: relative to restored backup checkpoint (added=in live source only, deleted=in backup only).
        foreach ($expRel in @($sourceInv.hashes.Keys | Sort-Object)) {
            if (-not $restoredInv.hashes.ContainsKey($expRel)) { $added.Add($expRel); $rpoMismatchPaths.Add("missing:$expRel") }
            elseif ($restoredInv.hashes[$expRel] -cne $sourceInv.hashes[$expRel]) { $modified.Add($expRel); $rpoMismatchPaths.Add("hash:$expRel") }
        }
        foreach ($restRel in @($restoredInv.hashes.Keys | Sort-Object)) {
            if (-not $sourceInv.hashes.ContainsKey($restRel)) { $deleted.Add($restRel)
                $rpoMismatchPaths.Add("deleted:$restRel")
            }
        }
        $pwsh = Join-Path $PSHOME 'pwsh.exe'
        $kbScript = Join-Path $PSScriptRoot '../kb.ps1'
        $PSNativeCommandUseErrorActionPreference = $false
        $checkOutput = & $pwsh -NoLogo -NoProfile -NonInteractive -File $kbScript check -ProjectRoot $restoredStudio -AllowSchema2 2>&1
        if ($LASTEXITCODE -ne 0) { throw 'BACKUP_DRILL_KB_CHECK_FAILED' }
        $check = ($checkOutput -join "`n") | ConvertFrom-Json -AsHashtable
        if ($check['result']['integrity'] -cne 'pass') { throw 'BACKUP_DRILL_KB_CHECK_FAILED' }
        $timer.Stop()
        $snapshotMatch = (($check['result']['catalogSha256'] -ceq $sourceSha) -and ($rpoMismatchPaths.Count -eq 0))
        $archiveAgeSec = $null
        $createdDto = [DateTimeOffset]::MinValue
        $createdAtSkewSec = $null
        $freshnessStatus = 'invalid_timestamp'
        $styles = [Globalization.DateTimeStyles]::AssumeUniversal -bor [Globalization.DateTimeStyles]::AdjustToUniversal
        $createdAtValid = [DateTimeOffset]::TryParseExact($verified.createdAtUtc, "yyyy-MM-dd'T'HH:mm:ss.FFFFFFFK",
            [Globalization.CultureInfo]::InvariantCulture, $styles, [ref]$createdDto)
        if ($createdAtValid) {
            $now = [DateTimeOffset]::UtcNow
            $archiveAgeSec = [long][Math]::Round(($now - $createdDto).TotalSeconds)
            $freshnessStatus = if ($createdDto -gt $now.AddSeconds(60)) { 'future_timestamp' } else { 'ok' }
            if ($null -ne $archiveWriteUtc) {
                $createdAtSkewSec = [long][Math]::Round(($createdDto.UtcDateTime - $archiveWriteUtc).TotalSeconds)
            }
        }
        if ($Strict -and -not $snapshotMatch) {
            throw ('BACKUP_DRILL_SNAPSHOT_DRIFT:' + ($rpoMismatchPaths -join ','))
        }
        # Recursive live SQLite discovery (skipping reparse points) & set-difference coverage (KMI-003 / KMI-012 / T-522)
        $sourceRootSep = $source.TrimEnd('\', '/') + [IO.Path]::DirectorySeparatorChar
        $liveSqlitePaths = [Collections.Generic.List[string]]::new()
        foreach ($sqlSub in @('orchestrator/data', 'data')) {
            $sqlDir = Join-Path $source $sqlSub
            if (-not [IO.Directory]::Exists($sqlDir)) { continue }
            $stack = [Collections.Generic.Stack[string]]::new()
            $stack.Push($sqlDir)
            while ($stack.Count -gt 0) {
                $curDir = $stack.Pop()
                $dirInfo = [IO.DirectoryInfo]::new($curDir)
                if (($dirInfo.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { continue }
                foreach ($f in $dirInfo.EnumerateFiles('*.sqlite')) {
                    if (($f.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { continue }
                    if ($f.FullName.StartsWith($sourceRootSep, [StringComparison]::OrdinalIgnoreCase)) {
                        $liveSqlitePaths.Add($f.FullName.Substring($sourceRootSep.Length).Replace('\', '/'))
                    }
                }
                foreach ($sub in $dirInfo.EnumerateDirectories()) {
                    if (($sub.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { continue }
                    $stack.Push($sub.FullName)
                }
            }
        }
        $restoredSqlSnapDir = Join-Path $restored 'sqlite-snapshots'
        $restoredSqlKeys = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
        $restoredSqlSnapCount = 0
        if ([IO.Directory]::Exists($restoredSqlSnapDir)) {
            foreach ($sf in (Get-ChildItem -LiteralPath $restoredSqlSnapDir -Filter '*.sqlite' -File -Force -ErrorAction SilentlyContinue)) {
                $restoredSqlSnapCount++
                $null = $restoredSqlKeys.Add([IO.Path]::GetFileNameWithoutExtension($sf.Name))
            }
        }
        $hasSqliteSources = $false
        $coveredRelPaths = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
        $manifestPath = Join-Path $restored 'BACKUP-MANIFEST.json'
        if ([IO.File]::Exists($manifestPath)) {
            try {
                $manObj = [IO.File]::ReadAllText($manifestPath, $script:BackupUtf8) | ConvertFrom-Json -AsHashtable
                if ($manObj -and $manObj.ContainsKey('sqliteSources') -and $null -ne $manObj['sqliteSources']) {
                    $hasSqliteSources = $true
                    foreach ($srcEntry in @($manObj['sqliteSources'])) {
                        if ($srcEntry -and $srcEntry['key'] -and $restoredSqlKeys.Contains([string]$srcEntry['key']) -and -not [string]::IsNullOrWhiteSpace([string]$srcEntry['relPath'])) {
                            $null = $coveredRelPaths.Add(([string]$srcEntry['relPath']).Replace('\', '/'))
                        }
                    }
                }
            } catch {
                # Unreadable manifest: do not mark any DB covered via sqliteSources.
            }
        }
        $liveStemCounts = @{}
        foreach ($lp in $liveSqlitePaths) {
            $st = [IO.Path]::GetFileNameWithoutExtension($lp).ToLowerInvariant()
            $liveStemCounts[$st] = if ($liveStemCounts.ContainsKey($st)) { [int]$liveStemCounts[$st] + 1 } else { 1 }
        }
        $missingSqlitePaths = [Collections.Generic.List[string]]::new()
        foreach ($lp in $liveSqlitePaths) {
            if ($coveredRelPaths.Contains($lp)) { continue }
            $st = [IO.Path]::GetFileNameWithoutExtension($lp).ToLowerInvariant()
            if (-not $hasSqliteSources -and $liveStemCounts[$st] -eq 1 -and $restoredSqlKeys.Contains($st)) { continue }
            $missingSqlitePaths.Add($lp)
        }
        $excludedSqliteCount = $missingSqlitePaths.Count
        $sqliteCovered = ($excludedSqliteCount -eq 0)
        $rpoTargetOk = ($snapshotMatch -and $sqliteCovered)
        $result = [pscustomobject][ordered]@{
            integrity            = 'pass'
            snapshotMatch        = $snapshotMatch
            rpoTargetOk          = $rpoTargetOk
            sqliteCovered        = $sqliteCovered
            excludedSqliteCount  = $excludedSqliteCount
            missingSqlitePaths   = @($missingSqlitePaths)
            restoredSqliteSnaps  = $restoredSqlSnapCount
            archiveAgeSec        = $archiveAgeSec
            createdAtValid       = $createdAtValid
            createdAtSkewSec     = $createdAtSkewSec
            freshnessStatus      = $freshnessStatus
            rpoMismatchPaths     = @($rpoMismatchPaths)
            addedCount           = @($added | Where-Object { $null -ne $_ }).Count
            deletedCount         = @($deleted | Where-Object { $null -ne $_ }).Count
            diff                 = [ordered]@{
                added         = @($added | Where-Object { $null -ne $_ })
                addedCount    = @($added | Where-Object { $null -ne $_ }).Count
                modified      = @($modified | Where-Object { $null -ne $_ })
                modifiedCount = @($modified | Where-Object { $null -ne $_ }).Count
                deleted       = @($deleted | Where-Object { $null -ne $_ })
                deletedCount  = @($deleted | Where-Object { $null -ne $_ }).Count
            }
            rtoMs                = $timer.ElapsedMilliseconds
            restoredFileCount    = $verified.verifiedFiles
        }
    } catch {
        $operationError = $_
        throw
    } finally {
        Remove-DfOwnedTempDirectory -Directory $staging -PrimaryError $operationError
    }
    return $result
}


Export-ModuleMember -Function @(
    'Get-DfWorkspaceBackupMap',
    'Invoke-DfBackupRun',
    'Test-DfBackupArchive',
    'Restore-DfBackupArchive',
    'Test-DfBackupRestoreDrill',
    'Get-BackupSkipReason',
    'Test-BackupPublishedTree'
)
