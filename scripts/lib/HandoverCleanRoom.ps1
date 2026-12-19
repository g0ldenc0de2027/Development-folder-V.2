#Requires -Version 7.6
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Add-CleanRoomFinding {
    param(
        [Parameter(Mandatory)]$Findings,
        [Parameter(Mandatory)][ValidateSet('ERROR', 'WARN')][string]$Severity,
        [Parameter(Mandatory)][string]$Code,
        [AllowEmptyString()][string]$Target = '',
        [Parameter(Mandatory)][string]$Message
    )
    $Findings.Add([ordered]@{
        severity = $Severity
        code     = $Code
        target   = $Target
        message  = $Message
    })
}

function Test-HandoverZipEocdMaxEntries {
    param(
        [Parameter(Mandatory)][IO.Stream]$Stream,
        [int]$MaxEntries
    )

    [long]$fileLen = $Stream.Length
    if ($fileLen -lt 22) {
        return 'Archive is too small or missing ZIP End-of-Central-Directory (EOCD) record.'
    }
    $tailSize = [int][Math]::Min($fileLen, 65557L)
    $tailOffset = $fileLen - $tailSize
    $Stream.Position = $tailOffset
    $tail = [byte[]]::new($tailSize)
    $off = 0
    while ($off -lt $tailSize) {
        $r = $Stream.Read($tail, $off, $tailSize - $off)
        if ($r -le 0) { break }
        $off += $r
    }
    if ($off -lt 22) {
        return 'Archive EOCD tail could not be read.'
    }

    $eocdIdx = -1
    for ($i = $off - 22; $i -ge 0; $i--) {
        if ($tail[$i] -eq 0x50 -and $tail[$i + 1] -eq 0x4B -and $tail[$i + 2] -eq 0x05 -and $tail[$i + 3] -eq 0x06) {
            $commentLen = [BitConverter]::ToUInt16($tail, $i + 20)
            if (($i + 22 + $commentLen) -eq $off) {
                $eocdIdx = $i
                break
            }
        }
    }
    if ($eocdIdx -lt 0) {
        return 'Archive is missing a valid ZIP End-of-Central-Directory (EOCD) record.'
    }

    [long]$eocdAbs = $tailOffset + $eocdIdx
    [long]$expectedBoundary = $eocdAbs
    [long]$eocdEntries = [BitConverter]::ToUInt16($tail, $eocdIdx + 10)
    [long]$cdSize = [BitConverter]::ToUInt32($tail, $eocdIdx + 12)
    [long]$cdOffset = [BitConverter]::ToUInt32($tail, $eocdIdx + 16)

    $hasZ64Locator = $false
    if ($eocdAbs -ge 20) {
        $Stream.Position = $eocdAbs - 20
        $loc = [byte[]]::new(20)
        $lr = 0
        while ($lr -lt 20) {
            $r = $Stream.Read($loc, $lr, 20 - $lr)
            if ($r -le 0) { break }
            $lr += $r
        }
        if ($lr -eq 20 -and $loc[0] -eq 0x50 -and $loc[1] -eq 0x4B -and $loc[2] -eq 0x06 -and $loc[3] -eq 0x07) {
            $hasZ64Locator = $true
            [long]$z64LocAbs = $eocdAbs - 20L
            [long]$z64Off = [BitConverter]::ToInt64($loc, 8)
            if ($z64LocAbs -lt 56L -or $z64Off -lt 0L -or $z64Off -gt ($z64LocAbs - 56L)) {
                return 'Archive has malformed ZIP64 End-of-Central-Directory offset.'
            }
            $Stream.Position = $z64Off
            $z64 = [byte[]]::new(56)
            $zr = 0
            while ($zr -lt 56) {
                $r = $Stream.Read($z64, $zr, 56 - $zr)
                if ($r -le 0) { break }
                $zr += $r
            }
            if ($zr -ne 56 -or $z64[0] -ne 0x50 -or $z64[1] -ne 0x4B -or $z64[2] -ne 0x06 -or $z64[3] -ne 0x06) {
                return 'Archive has invalid ZIP64 End-of-Central-Directory record.'
            }
            [long]$z64RecSize = [BitConverter]::ToInt64($z64, 4)
            [long]$z64Avail = $z64LocAbs - $z64Off - 12L
            if ($z64RecSize -lt 44L -or $z64RecSize -ne $z64Avail) {
                return 'Archive has invalid ZIP64 End-of-Central-Directory record size.'
            }
            $eocdEntries = [BitConverter]::ToInt64($z64, 32)
            $cdSize = [BitConverter]::ToInt64($z64, 40)
            $cdOffset = [BitConverter]::ToInt64($z64, 48)
            $expectedBoundary = $z64Off
        }
    }

    if (-not $hasZ64Locator -and ($eocdEntries -eq 0xFFFF -or $cdSize -eq 0xFFFFFFFFL -or $cdOffset -eq 0xFFFFFFFFL)) {
        return 'Archive requires ZIP64 End-of-Central-Directory locator.'
    }

    if ($eocdEntries -lt 0 -or $cdSize -lt 0 -or $cdOffset -lt 0) {
        return 'Archive central directory metadata contains negative values.'
    }

    if ($eocdEntries -gt $MaxEntries) {
        return "Archive EOCD declares $eocdEntries entries, exceeding maxEntries limit ($MaxEntries)."
    }

    if ($cdOffset -gt $expectedBoundary -or $cdSize -gt ($expectedBoundary - $cdOffset)) {
        return 'Archive central directory offset or size is out of bounds.'
    }

    [long]$cdEnd = $cdOffset + $cdSize
    $Stream.Position = $cdOffset
    $hdr = [byte[]]::new(46)
    [long]$cdCount = 0
    while ($Stream.Position -lt $cdEnd) {
        if (($cdEnd - $Stream.Position) -lt 46) {
            return 'Archive central directory entry is truncated.'
        }
        $hr = 0
        while ($hr -lt 46) {
            $r = $Stream.Read($hdr, $hr, 46 - $hr)
            if ($r -le 0) { break }
            $hr += $r
        }
        if ($hr -lt 46) {
            return 'Archive central directory entry could not be read.'
        }
        if ($hdr[0] -ne 0x50 -or $hdr[1] -ne 0x4B -or $hdr[2] -ne 0x01 -or $hdr[3] -ne 0x02) {
            return 'Archive central directory contains invalid entry signature.'
        }
        $cdCount++
        if ($cdCount -gt $MaxEntries) {
            return "Archive central directory exceeds maxEntries limit ($MaxEntries) during EOCD pre-parse."
        }
        [long]$skipLen = [long][BitConverter]::ToUInt16($hdr, 28) +
                         [long][BitConverter]::ToUInt16($hdr, 30) +
                         [long][BitConverter]::ToUInt16($hdr, 32)
        if ($skipLen -gt ($cdEnd - $Stream.Position)) {
            return 'Archive central directory entry payload extends past central directory bounds.'
        }
        $Stream.Position += $skipLen
    }

    if ($Stream.Position -ne $cdEnd) {
        return 'Archive central directory did not terminate cleanly at declared end offset.'
    }
    if ($cdCount -ne $eocdEntries) {
        return "Archive central directory entry count ($cdCount) does not match EOCD count ($eocdEntries)."
    }
    return $null
}

function Test-DfCleanRoomHandover {
    <#
    .SYNOPSIS
    Clean-room ("deploy without us") verification for a client handover ZIP archive.
    Validates ZipSlip safety, streaming decompression limits, SaaS source isolation, excluded internal/secret files, MANIFEST.sha256 parity, SBOM, UAT, runbooks, host path leaks, and pinned ECDSA signature.
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$ArchivePath,
        [string]$PublicKeyPath,
        [string]$ExpectedKeyFingerprint,
        [switch]$RequirePinnedKey,
        [ValidateSet('CodeTransfer', 'SaaS')][string]$DeliveryMode = 'CodeTransfer',
        [switch]$RequireSbom,
        [switch]$RequireUat,
        [switch]$RequireRunbooks,
        [ValidateRange(1, 1000000)][int]$MaxEntries = 10000,
        [ValidateRange(1, 10737418240)][long]$MaxTotalUncompressedBytes = 536870912,
        [ValidateRange(1, 1073741824)][long]$MaxEntryBytes = 104857600,
        [ValidateRange(1.0, 10000.0)][double]$MaxCompressionRatio = 100.0,
        [scriptblock]$SmokeCommand = $null
    )

    $DeliveryMode = if ($DeliveryMode -ieq 'SaaS') { 'SaaS' } else { 'CodeTransfer' }

    if ($PSBoundParameters.ContainsKey('ExpectedKeyFingerprint') -and [string]::IsNullOrWhiteSpace($ExpectedKeyFingerprint)) {
        throw 'CLEANROOM_INVALID_FINGERPRINT'
    }

    $resolvedArchive = Assert-HandoverLocalPath -Path $ArchivePath -MustExist $true
    if (-not [IO.File]::Exists($resolvedArchive) -or [IO.Path]::GetExtension($resolvedArchive) -ine '.zip') {
        throw 'HANDOVER_ARCHIVE_NOT_FOUND'
    }
    $resolvedPubKey = $null
    if (-not [string]::IsNullOrWhiteSpace($PublicKeyPath)) {
        $resolvedPubKey = Assert-HandoverLocalPath -Path $PublicKeyPath -MustExist $true
    }

    $archiveSha256 = Get-HandoverFileSha256Hex -FilePath $resolvedArchive

    $findings = [Collections.Generic.List[hashtable]]::new()
    $verifiedCount = 0
    $sigVerified = $false
    $signatureTrust = 'UNSIGNED'
    $presentGenerated = [Collections.Generic.List[string]]::new()
    $hasSbom = $false
    $hasUat = $false
    $hasRelNotes = $false
    $hasRetired = $false
    $hasReadme = $false
    $zipLimitExceeded = $false
    $sigCheckFailed = $false
    $hasCustomRatio = $PSBoundParameters.ContainsKey('MaxCompressionRatio')

    $sigSidecar = "$resolvedArchive.sig.json"
    $requiresSigCheck = (-not [string]::IsNullOrWhiteSpace($resolvedPubKey)) -or
                        (-not [string]::IsNullOrWhiteSpace($ExpectedKeyFingerprint)) -or
                        [bool]$RequirePinnedKey -or
                        [IO.File]::Exists($sigSidecar)
    if ($requiresSigCheck) {
        if (-not [IO.File]::Exists($sigSidecar)) {
            $signatureTrust = if ($RequirePinnedKey) { 'FAIL' } else { 'UNSIGNED' }
            $sigCheckFailed = $true
            Add-CleanRoomFinding -Findings $findings -Severity 'ERROR' -Code 'CLEANROOM_SIGNATURE_INVALID' -Target ([IO.Path]::GetFileName($sigSidecar)) -Message 'Detached signature sidecar (.sig.json) is missing.'
        } else {
            try {
                $sigArgs = @{
                    ArtifactPath  = $resolvedArchive
                    SignaturePath = $sigSidecar
                }
                if (-not [string]::IsNullOrWhiteSpace($resolvedPubKey)) {
                    $sigArgs['ExpectedPublicKeyPath'] = $resolvedPubKey
                }
                if (-not [string]::IsNullOrWhiteSpace($ExpectedKeyFingerprint)) {
                    $sigArgs['ExpectedKeyFingerprint'] = $ExpectedKeyFingerprint
                }
                if ($RequirePinnedKey) {
                    $sigArgs['RequirePinnedKey'] = $true
                }
                $sigCheck = Test-DfArtifactSignature @sigArgs
                $sigVerified = ($sigCheck.status -ceq 'pass')
                $signatureTrust = [string]$sigCheck.signatureTrust
            } catch {
                $sigVerified = $false
                $signatureTrust = 'FAIL'
                $sigCheckFailed = $true
                Add-CleanRoomFinding -Findings $findings -Severity 'ERROR' -Code 'CLEANROOM_SIGNATURE_INVALID' -Target ([IO.Path]::GetFileName($sigSidecar)) -Message ([string]$_.Exception.Message)
            }
        }
    }

    $deployed = $false
    $uatPassed = $false
    $cleanRoomDeploy = 'NOT_RUN'
    $uatScenarios = 'NOT_RUN'

    if (-not $sigCheckFailed) {
    $extraction = New-DfOwnedTempDirectory -Prefix 'df-cleanroom'
    $extractDir = $extraction.Payload
    $extractNorm = $extractDir + [IO.Path]::DirectorySeparatorChar
    $operationError = $null

    try {
        $extractedPayloads = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
        [long]$totalUncompressedBytes = 0
        [int]$entryCount = 0

        $zipStream = [IO.FileStream]::new($resolvedArchive, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)
        try {
            $eocdErr = Test-HandoverZipEocdMaxEntries -Stream $zipStream -MaxEntries $MaxEntries
            if ($null -ne $eocdErr) {
                Add-CleanRoomFinding -Findings $findings -Severity 'ERROR' -Code 'CLEANROOM_ZIP_BOMB' -Target ([IO.Path]::GetFileName($resolvedArchive)) -Message $eocdErr
                $zipLimitExceeded = $true
            } else {
                $zipStream.Position = 0
                $zip = [IO.Compression.ZipArchive]::new($zipStream, [IO.Compression.ZipArchiveMode]::Read, $false, $script:HandoverZipUtf8)
                try {
            $copyBuf = [byte[]]::new(65536)
            $seenEntries = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
            foreach ($entry in $zip.Entries) {
                $entryCount++
                if ($entryCount -gt $MaxEntries) {
                    Add-CleanRoomFinding -Findings $findings -Severity 'ERROR' -Code 'CLEANROOM_ZIP_BOMB' -Target ([string]$entry.FullName) -Message "Archive exceeds maxEntries limit ($MaxEntries)."
                    $zipLimitExceeded = $true
                    break
                }

                $rawName = [string]$entry.FullName
                if ([string]::IsNullOrWhiteSpace($rawName)) { continue }

                $isTraversal = ($rawName -match '(^|[\\/])\.\.([\\/]|$)') -or
                               $rawName.StartsWith('/') -or
                               $rawName.StartsWith('\') -or
                               $rawName.Contains(':')
                $norm = ($rawName.Replace('\', '/')).TrimStart('/')

                if ($isTraversal) {
                    Add-CleanRoomFinding -Findings $findings -Severity 'ERROR' -Code 'CLEANROOM_ZIP_SLIP' -Target $rawName -Message 'Archive entry attempts path traversal or rooted extraction.'
                    continue
                }

                if ($rawName.EndsWith('/') -or $rawName.EndsWith('\')) { continue }

                if (-not $seenEntries.Add($norm)) {
                    Add-CleanRoomFinding -Findings $findings -Severity 'ERROR' -Code 'CLEANROOM_DUPLICATE_ENTRY' -Target $norm -Message 'Archive contains duplicate entry path.'
                    continue
                }

                $destPath = [IO.Path]::GetFullPath((Join-Path $extractDir ($norm.Replace('/', [IO.Path]::DirectorySeparatorChar))))
                if (-not $destPath.StartsWith($extractNorm, [StringComparison]::OrdinalIgnoreCase)) {
                    Add-CleanRoomFinding -Findings $findings -Severity 'ERROR' -Code 'CLEANROOM_ZIP_SLIP' -Target $rawName -Message 'Archive entry escapes clean-room root.'
                    continue
                }

                [long]$declaredUncompressed = $entry.Length
                [long]$declaredCompressed = $entry.CompressedLength
                if ($declaredUncompressed -gt $MaxEntryBytes) {
                    Add-CleanRoomFinding -Findings $findings -Severity 'ERROR' -Code 'CLEANROOM_ZIP_BOMB' -Target $norm -Message "Entry '$norm' exceeds maxEntryBytes limit ($MaxEntryBytes)."
                    $zipLimitExceeded = $true
                    break
                }
                if (($totalUncompressedBytes + $declaredUncompressed) -gt $MaxTotalUncompressedBytes) {
                    Add-CleanRoomFinding -Findings $findings -Severity 'ERROR' -Code 'CLEANROOM_ZIP_BOMB' -Target $norm -Message "Archive exceeds maxTotalUncompressedBytes limit ($MaxTotalUncompressedBytes)."
                    $zipLimitExceeded = $true
                    break
                }
                if (($declaredUncompressed -ge 4096) -or ($hasCustomRatio -and $declaredUncompressed -gt 0)) {
                    if ($declaredCompressed -le 0 -or (($declaredUncompressed / [double]$declaredCompressed) -gt $MaxCompressionRatio)) {
                        Add-CleanRoomFinding -Findings $findings -Severity 'ERROR' -Code 'CLEANROOM_ZIP_BOMB' -Target $norm -Message "Entry '$norm' exceeds maxCompressionRatio limit ($MaxCompressionRatio)."
                        $zipLimitExceeded = $true
                        break
                    }
                }

                if (-not $script:GeneratedHandoverFiles.Contains($norm)) {
                    if (Test-HandoverExcludedPath -RelPath $norm) {
                        Add-CleanRoomFinding -Findings $findings -Severity 'ERROR' -Code 'CLEANROOM_FORBIDDEN_FILE_LEAK' -Target $norm -Message 'Archive contains an excluded internal studio, VCS, key, or env file.'
                    }
                    if ($DeliveryMode -ceq 'SaaS' -and (Test-HandoverSaasSourcePath -RelPath $norm)) {
                        Add-CleanRoomFinding -Findings $findings -Severity 'ERROR' -Code 'CLEANROOM_SAAS_SOURCE_LEAK' -Target $norm -Message 'SaaS handover archive must not contain source code payload.'
                    }
                }

                $parent = Split-Path -Parent $destPath
                if (-not [string]::IsNullOrWhiteSpace($parent) -and -not [IO.Directory]::Exists($parent)) {
                    [void][IO.Directory]::CreateDirectory($parent)
                }
                $es = $entry.Open()
                $fsOut = [IO.File]::Open($destPath, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
                [long]$entryReadTotal = 0
                $abortedEntry = $false
                try {
                    while (($read = $es.Read($copyBuf, 0, $copyBuf.Length)) -gt 0) {
                        $entryReadTotal += $read
                        $totalUncompressedBytes += $read
                        if ($entryReadTotal -gt $MaxEntryBytes) {
                            Add-CleanRoomFinding -Findings $findings -Severity 'ERROR' -Code 'CLEANROOM_ZIP_BOMB' -Target $norm -Message "Entry '$norm' exceeds maxEntryBytes limit ($MaxEntryBytes)."
                            $zipLimitExceeded = $true
                            $abortedEntry = $true
                            break
                        }
                        if ($totalUncompressedBytes -gt $MaxTotalUncompressedBytes) {
                            Add-CleanRoomFinding -Findings $findings -Severity 'ERROR' -Code 'CLEANROOM_ZIP_BOMB' -Target $norm -Message "Archive exceeds maxTotalUncompressedBytes limit ($MaxTotalUncompressedBytes)."
                            $zipLimitExceeded = $true
                            $abortedEntry = $true
                            break
                        }
                        if (($entryReadTotal -ge 4096) -or ($hasCustomRatio -and $entryReadTotal -gt 0)) {
                            if ($declaredCompressed -le 0 -or (($entryReadTotal / [double]$declaredCompressed) -gt $MaxCompressionRatio)) {
                                Add-CleanRoomFinding -Findings $findings -Severity 'ERROR' -Code 'CLEANROOM_ZIP_BOMB' -Target $norm -Message "Entry '$norm' exceeds maxCompressionRatio limit ($MaxCompressionRatio)."
                                $zipLimitExceeded = $true
                                $abortedEntry = $true
                                break
                            }
                        }
                        $fsOut.Write($copyBuf, 0, $read)
                    }
                } finally {
                    $fsOut.Dispose()
                    $es.Dispose()
                }
                if ($abortedEntry) {
                    if ([IO.File]::Exists($destPath)) { Remove-Item -LiteralPath $destPath -Force -ErrorAction SilentlyContinue }
                    break
                }

                if ($script:GeneratedHandoverFiles.Contains($norm)) {
                    $presentGenerated.Add($norm)
                } else {
                    [void]$extractedPayloads.Add($norm)
                }
            }
                } finally {
                    $zip.Dispose()
                }
            }
        } finally {
            $zipStream.Dispose()
        }

        if (-not $zipLimitExceeded) {
            $dossierPath = Join-Path $extractDir 'HANDOVER-DOSSIER.md'
            $manifestPath = Join-Path $extractDir 'MANIFEST.sha256'
            if (-not [IO.File]::Exists($dossierPath)) {
                Add-CleanRoomFinding -Findings $findings -Severity 'ERROR' -Code 'CLEANROOM_MISSING_REQUIRED_FILE' -Target 'HANDOVER-DOSSIER.md' -Message 'Missing HANDOVER-DOSSIER.md in clean-room extract.'
            }
            if (-not [IO.File]::Exists($manifestPath)) {
                Add-CleanRoomFinding -Findings $findings -Severity 'ERROR' -Code 'CLEANROOM_MISSING_REQUIRED_FILE' -Target 'MANIFEST.sha256' -Message 'Missing MANIFEST.sha256 in clean-room extract.'
            } else {
                $manifestMap = @{}
                $shaRaw = [IO.File]::ReadAllText($manifestPath, $script:HandoverUtf8)
                $shaLines = @(($shaRaw -replace "`r`n", "`n").TrimEnd("`n") -split "`n" | Where-Object { -not [string]::IsNullOrWhiteSpace($_) })
                foreach ($ln in $shaLines) {
                    if ($ln -notmatch '^([0-9a-f]{64})  (.+)$') {
                        Add-CleanRoomFinding -Findings $findings -Severity 'ERROR' -Code 'CLEANROOM_MANIFEST_INVALID_LINE' -Target 'MANIFEST.sha256' -Message 'Malformed SHA-256 entry line in MANIFEST.sha256.'
                        continue
                    }
                    $expHash = $Matches[1]
                    $relPath = $Matches[2].Replace('\', '/')
                    if ($relPath -match '(^|/)\.\.(/|$)' -or $relPath.StartsWith('/') -or $relPath.Contains(':')) {
                        Add-CleanRoomFinding -Findings $findings -Severity 'ERROR' -Code 'CLEANROOM_ZIP_SLIP' -Target $relPath -Message 'Manifest lists unsafe relative path.'
                        continue
                    }
                    $manifestMap[$relPath] = $expHash
                    $candPath = [IO.Path]::GetFullPath((Join-Path $extractDir ($relPath.Replace('/', [IO.Path]::DirectorySeparatorChar))))
                    if (-not $candPath.StartsWith($extractNorm, [StringComparison]::OrdinalIgnoreCase) -or -not [IO.File]::Exists($candPath)) {
                        Add-CleanRoomFinding -Findings $findings -Severity 'ERROR' -Code 'CLEANROOM_MANIFEST_MISSING_FILE' -Target $relPath -Message 'File listed in MANIFEST.sha256 is missing from archive.'
                        continue
                    }
                    $gotHash = Get-HandoverFileSha256Hex -FilePath $candPath
                    if ($gotHash -cne $expHash) {
                        Add-CleanRoomFinding -Findings $findings -Severity 'ERROR' -Code 'CLEANROOM_SHA_MISMATCH' -Target $relPath -Message 'Extracted payload file SHA-256 differs from MANIFEST.sha256.'
                        continue
                    }
                    $verifiedCount++
                }
                foreach ($pRel in $extractedPayloads) {
                    if (-not $manifestMap.ContainsKey($pRel)) {
                        Add-CleanRoomFinding -Findings $findings -Severity 'ERROR' -Code 'CLEANROOM_UNLISTED_FILE' -Target $pRel -Message 'Archive contains payload file not covered by MANIFEST.sha256.'
                    }
                }
            }

            foreach ($pRel in $extractedPayloads) {
                $candPath = Join-Path $extractDir ($pRel.Replace('/', [IO.Path]::DirectorySeparatorChar))
                if ([IO.File]::Exists($candPath)) {
                    try {
                        Assert-HandoverFileNoSecrets -RelPath $pRel -FilePath $candPath
                    } catch {
                        Add-CleanRoomFinding -Findings $findings -Severity 'ERROR' -Code 'CLEANROOM_SECRET_LEAK' -Target $pRel -Message ([string]$_.Exception.Message)
                    }
                }
            }

            foreach ($docRel in @('HANDOVER-DOSSIER.md', 'UAT-SCRIPT.md', 'ACCEPTANCE-ACT.md', 'RELEASE-NOTES.md', 'RETIRED-CHECKLIST.md')) {
                $docFull = Join-Path $extractDir $docRel
                if ([IO.File]::Exists($docFull)) {
                    $docTxt = [IO.File]::ReadAllText($docFull, $script:HandoverUtf8)
                    if ($docTxt -match '[A-Za-z]:\\') {
                        Add-CleanRoomFinding -Findings $findings -Severity 'ERROR' -Code 'CLEANROOM_HOST_PATH_LEAK' -Target $docRel -Message 'Generated handover document leaks local host drive paths.'
                    }
                }
            }

            $sbomPath = Join-Path $extractDir 'sbom.cdx.json'
            if ([IO.File]::Exists($sbomPath)) {
                $hasSbom = $true
                try {
                    $sbomObj = [IO.File]::ReadAllText($sbomPath, $script:HandoverUtf8) | ConvertFrom-Json -AsHashtable
                    $sbomValid = ($null -ne $sbomObj) -and
                        ([string]$sbomObj['bomFormat'] -ceq 'CycloneDX') -and
                        ([string]$sbomObj['specVersion'] -cmatch '\A\d+\.\d+(?:\.\d+)?\z') -and
                        ($sbomObj.ContainsKey('version') -and ([int]$sbomObj['version'] -ge 1)) -and
                        ($sbomObj.ContainsKey('components') -and ($sbomObj['components'] -is [System.Collections.IList]))
                    if ($sbomValid) {
                        foreach ($comp in @($sbomObj['components'])) {
                            if (-not ($comp -is [System.Collections.IDictionary]) -or
                                [string]::IsNullOrWhiteSpace([string]$comp['name']) -or
                                [string]::IsNullOrWhiteSpace([string]$comp['version'])) {
                                $sbomValid = $false
                                break
                            }
                        }
                    }
                    if (-not $sbomValid) {
                        Add-CleanRoomFinding -Findings $findings -Severity 'ERROR' -Code 'CLEANROOM_INVALID_SBOM' -Target 'sbom.cdx.json' -Message 'sbom.cdx.json failed CycloneDX structural validation (bomFormat/specVersion/version/components).'
                    }
                } catch {
                    Add-CleanRoomFinding -Findings $findings -Severity 'ERROR' -Code 'CLEANROOM_INVALID_SBOM' -Target 'sbom.cdx.json' -Message 'sbom.cdx.json failed JSON validation.'
                }
            } elseif ($RequireSbom) {
                Add-CleanRoomFinding -Findings $findings -Severity 'ERROR' -Code 'CLEANROOM_MISSING_SBOM' -Target 'sbom.cdx.json' -Message 'CycloneDX SBOM required by clean-room policy is missing.'
            }

            $uatExists = [IO.File]::Exists((Join-Path $extractDir 'UAT-SCRIPT.md'))
            $actExists = [IO.File]::Exists((Join-Path $extractDir 'ACCEPTANCE-ACT.md'))
            $hasUat = ($uatExists -and $actExists)
            if ($RequireUat -and -not $hasUat) {
                Add-CleanRoomFinding -Findings $findings -Severity 'ERROR' -Code 'CLEANROOM_MISSING_UAT' -Target 'UAT-SCRIPT.md' -Message 'Both UAT-SCRIPT.md and ACCEPTANCE-ACT.md are required by policy.'
            }

            $hasRelNotes = [IO.File]::Exists((Join-Path $extractDir 'RELEASE-NOTES.md'))
            $hasRetired = [IO.File]::Exists((Join-Path $extractDir 'RETIRED-CHECKLIST.md'))
            $hasReadme = [IO.File]::Exists((Join-Path $extractDir 'README.md'))
            if (-not $hasReadme) {
                Add-CleanRoomFinding -Findings $findings -Severity 'WARN' -Code 'CLEANROOM_README_MISSING' -Target 'README.md' -Message 'README.md not found in client handover archive.'
            }

            if ($RequireRunbooks -and -not [IO.File]::Exists((Join-Path $extractDir 'runbooks/deploy.md'))) {
                Add-CleanRoomFinding -Findings $findings -Severity 'ERROR' -Code 'CLEANROOM_MISSING_RUNBOOK' -Target 'runbooks/deploy.md' -Message 'Operational deploy runbook is required by clean-room policy.'
            }

            if ($null -ne $SmokeCommand -and @($findings | Where-Object { $_['severity'] -ceq 'ERROR' }).Count -eq 0) {
                $smokeExitOk = $false
                Push-Location -LiteralPath $extractDir
                try {
                    $global:LASTEXITCODE = 0
                    $null = & $SmokeCommand $extractDir
                    if ($LASTEXITCODE -eq 0 -or $null -eq $LASTEXITCODE) {
                        $smokeExitOk = $true
                    }
                } catch {
                    $smokeExitOk = $false
                    Add-CleanRoomFinding -Findings $findings -Severity 'ERROR' -Code 'CLEANROOM_SMOKE_FAILED' -Target ([IO.Path]::GetFileName($resolvedArchive)) -Message ("Clean-room smoke execution failed: " + $_.Exception.Message)
                } finally {
                    Pop-Location
                }
                if ($smokeExitOk) {
                    $deployed = $true
                    $cleanRoomDeploy = 'PASS'
                } else {
                    $deployed = $false
                    $cleanRoomDeploy = 'FAIL'
                    if (@($findings | Where-Object { $_['code'] -ceq 'CLEANROOM_SMOKE_FAILED' }).Count -eq 0) {
                        Add-CleanRoomFinding -Findings $findings -Severity 'ERROR' -Code 'CLEANROOM_SMOKE_FAILED' -Target ([IO.Path]::GetFileName($resolvedArchive)) -Message 'Clean-room smoke execution exited with non-zero status.'
                    }
                }
            }
        }
    } catch {
        $operationError = $_
        throw
    } finally {
        Remove-DfOwnedTempDirectory -Directory $extraction -PrimaryError $operationError
    }
    }

    $errorCount = @($findings | Where-Object { $_['severity'] -ceq 'ERROR' }).Count
    $warningCount = @($findings | Where-Object { $_['severity'] -ceq 'WARN' }).Count
    $status = if ($errorCount -eq 0) { 'pass' } else { 'fail' }
    $integrityErrors = @($findings | Where-Object { $_['severity'] -ceq 'ERROR' -and $_['code'] -cne 'CLEANROOM_SIGNATURE_INVALID' -and $_['code'] -cne 'CLEANROOM_SMOKE_FAILED' }).Count
    $archiveIntact = (-not $sigCheckFailed) -and (-not $zipLimitExceeded) -and ($integrityErrors -eq 0)
    $archiveIntegrity = if ($sigCheckFailed) { 'NOT_RUN' } elseif ($archiveIntact) { 'VERIFIED' } else { 'FAIL' }

    $verificationStates = [ordered]@{
        archiveIntact     = $archiveIntact
        signatureVerified = $sigVerified
        deployed          = $deployed
        uatPassed         = $uatPassed
        archiveIntegrity  = $archiveIntegrity
        signatureTrust    = $signatureTrust
        cleanRoomDeploy   = $cleanRoomDeploy
        uatScenarios      = $uatScenarios
    }

    return [pscustomobject][ordered]@{
        status              = $status
        archiveFile         = [IO.Path]::GetFileName($resolvedArchive)
        archiveSha256       = $archiveSha256
        deliveryMode        = $DeliveryMode
        verifiedFiles       = $verifiedCount
        generatedFiles      = @($presentGenerated | Sort-Object -Unique)
        archiveIntact       = $archiveIntact
        signatureVerified   = $sigVerified
        deployed            = $deployed
        uatPassed           = $uatPassed
        archiveIntegrity    = $archiveIntegrity
        signatureTrust      = $signatureTrust
        cleanRoomDeploy     = $cleanRoomDeploy
        uatScenarios        = $uatScenarios
        verificationStates  = $verificationStates
        hasSbom             = $hasSbom
        hasUat              = $hasUat
        hasReleaseNotes     = $hasRelNotes
        hasRetiredChecklist = $hasRetired
        hasReadme           = $hasReadme
        errorCount          = $errorCount
        warningCount        = $warningCount
        findings            = @($findings)
    }
}
