#Requires -Version 7.6
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

Import-Module (Join-Path $PSScriptRoot 'KbIndex.psm1') -Global -Force

$script:SigningUtf8 = [Text.UTF8Encoding]::new($false, $true)

function Test-PathInsideGitRepository {
    param([Parameter(Mandatory)][string]$FullPath)

    $cursor = [IO.Path]::GetFullPath($FullPath)
    while (-not [string]::IsNullOrWhiteSpace($cursor)) {
        if ((Test-Path -LiteralPath (Join-Path $cursor '.git')) -or
            ((Test-Path -LiteralPath (Join-Path $cursor 'HEAD') -PathType Leaf) -and
             (Test-Path -LiteralPath (Join-Path $cursor 'objects') -PathType Container))) {
            return $true
        }
        $parent = Split-Path -Parent $cursor
        if ($parent -eq $cursor) { break }
        $cursor = $parent
    }
    return $false
}

function Get-SigningSha256Hex {
    param([Parameter(Mandatory)][AllowEmptyCollection()][byte[]]$Bytes)
    return [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($Bytes)).ToLowerInvariant()
}

function Get-SigningFileSha256Hex {
    param([Parameter(Mandatory)][string]$FilePath)
    $sha = [Security.Cryptography.SHA256]::Create()
    try {
        $fs = [IO.File]::OpenRead($FilePath)
        try {
            return [Convert]::ToHexString($sha.ComputeHash($fs)).ToLowerInvariant()
        } finally {
            $fs.Dispose()
        }
    } finally {
        $sha.Dispose()
    }
}

function Assert-DfSigningP256Key {
    param(
        [Parameter(Mandatory)][Security.Cryptography.ECDsa]$Ecdsa,
        [string]$ErrorCode = 'SIGNING_UNSUPPORTED_CURVE'
    )
    $ecParams = $Ecdsa.ExportParameters($false)
    $oid = if ($null -ne $ecParams.Curve.Oid) { [string]$ecParams.Curve.Oid.Value } else { '' }
    if ($Ecdsa.KeySize -ne 256 -or $oid -cne '1.2.840.10045.3.1.7') {
        throw $ErrorCode
    }
}

function Assert-DfNotReparsePoint([string]$Path) {
    if ([IO.File]::Exists($Path) -and ((Get-Item -LiteralPath $Path -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw 'SIGNING_SYMLINK_TARGET'
    }
}

function Write-DfKeyPairAtomic {
    param([string]$PrivatePath, [byte[]]$PrivateBytes, [string]$PublicPath, [byte[]]$PublicBytes, [switch]$Force)

    $id = [guid]::NewGuid().ToString('N')
    $privStage = "$PrivatePath.$id.tmp"
    $pubStage = "$PublicPath.$id.tmp"
    $privBak = "$PrivatePath.$id.bak"
    $pubBak = "$PublicPath.$id.bak"
    $privMoved = $false; $pubMoved = $false; $privBacked = $false; $pubBacked = $false
    if ($IsWindows) {
        $acl = [Security.AccessControl.FileSecurity]::new()
        $acl.SetAccessRuleProtection($true, $false)
        $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
        $acl.SetOwner($sid)
        $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid, 'FullControl', 'Allow'))
        $privStream = [IO.FileSystemAclExtensions]::Create([IO.FileInfo]::new($privStage), 'CreateNew', 'Write', 'None', 4096, 'None', $acl)
    } else {
        $options = [IO.FileStreamOptions]::new()
        $options.Mode = 'CreateNew'; $options.Access = 'Write'; $options.Share = 'None'
        $options.UnixCreateMode = [IO.UnixFileMode]::UserRead -bor [IO.UnixFileMode]::UserWrite
        $privStream = [IO.FileStream]::new($privStage, $options)
    }
    try {
        try {
            if (-not $IsWindows) { [IO.File]::SetUnixFileMode($privStream.SafeFileHandle, $options.UnixCreateMode) }
            $privStream.Write($PrivateBytes, 0, $PrivateBytes.Length)
        } finally { $privStream.Dispose() }
        $pubStream = [IO.File]::Open($pubStage, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
        try { $pubStream.Write($PublicBytes, 0, $PublicBytes.Length) } finally { $pubStream.Dispose() }
        Assert-DfNotReparsePoint $PrivatePath
        Assert-DfNotReparsePoint $PublicPath
        if ($Force -and [IO.File]::Exists($PrivatePath)) { [IO.File]::Move($PrivatePath, $privBak, $true); $privBacked = $true }
        if ($Force -and [IO.File]::Exists($PublicPath)) { [IO.File]::Move($PublicPath, $pubBak, $true); $pubBacked = $true }
        [IO.File]::Move($privStage, $PrivatePath, $false); $privMoved = $true
        [IO.File]::Move($pubStage, $PublicPath, $false); $pubMoved = $true
        if ($privBacked) { [IO.File]::Delete($privBak) }
        if ($pubBacked) { [IO.File]::Delete($pubBak) }
    } catch {
        if ($pubMoved) { try { [IO.File]::Delete($PublicPath) } catch {} }
        if ($privMoved) { try { [IO.File]::Delete($PrivatePath) } catch {} }
        if ($privBacked -and [IO.File]::Exists($privBak)) { try { [IO.File]::Move($privBak, $PrivatePath, $true) } catch {} }
        if ($pubBacked -and [IO.File]::Exists($pubBak)) { try { [IO.File]::Move($pubBak, $PublicPath, $true) } catch {} }
        if ([IO.File]::Exists($privStage)) { try { [IO.File]::Delete($privStage) } catch {} }
        if ([IO.File]::Exists($pubStage)) { try { [IO.File]::Delete($pubStage) } catch {} }
        throw
    }
}

function Test-PathInsideBackupDirectory {
    param([Parameter(Mandatory)][string]$FullPath)
    $segments = @($FullPath -split '[\\/]+' | Where-Object { -not [string]::IsNullOrWhiteSpace($_) })
    foreach ($seg in $segments) {
        if ($seg -iin @('Backups', 'backup', 'backups')) {
            return $true
        }
    }
    if ([IO.Directory]::Exists($FullPath)) {
        $bakFiles = @(Get-ChildItem -LiteralPath $FullPath -File -ErrorAction SilentlyContinue | Where-Object {
            $_.Name.EndsWith('.zip', [StringComparison]::OrdinalIgnoreCase) -or
            $_.Name.EndsWith('.sha256.json', [StringComparison]::OrdinalIgnoreCase)
        } | Select-Object -First 1)
        if ($bakFiles.Count -gt 0) { return $true }
    }
    return $false
}

function New-DfSigningKeyPair {
    <#
    .SYNOPSIS
    Generates an ECDSA NIST P-256 signing keypair (PKCS#8 private + SPKI public PEM) outside Git repositories.
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$OutDir,
        [string]$KeyId = 'studio-release',
        [switch]$Force,
        [switch]$AllowBackupDirectory
    )

    if ($KeyId -cnotmatch '\A[a-zA-Z0-9._-]{1,64}\z') {
        throw 'SIGNING_INVALID_KEY_ID'
    }

    $destDir = Assert-KbLocalPath -Path $OutDir -MustExist:$false
    if (Test-PathInsideGitRepository -FullPath $destDir) {
        throw 'SIGNING_KEY_INSIDE_REPO'
    }
    if (-not $AllowBackupDirectory -and (Test-PathInsideBackupDirectory -FullPath $destDir)) {
        throw 'SIGNING_KEY_IN_BACKUP_DIR'
    }

    if (-not [IO.Directory]::Exists($destDir)) {
        [void][IO.Directory]::CreateDirectory($destDir)
    }

    $privPath = Join-Path $destDir ("$KeyId.key.pem")
    $pubPath = Join-Path $destDir ("$KeyId.pub.pem")
    if (-not $Force -and ([IO.File]::Exists($privPath) -or [IO.File]::Exists($pubPath))) {
        throw 'SIGNING_KEY_EXISTS'
    }

    $ec = [Security.Cryptography.ECDsa]::Create([Security.Cryptography.ECCurve+NamedCurves]::nistP256)
    try {
        Assert-DfSigningP256Key -Ecdsa $ec
        $privPem = ($ec.ExportPkcs8PrivateKeyPem() -replace "`r`n", "`n").TrimEnd("`n") + "`n"
        $pubPem = ($ec.ExportSubjectPublicKeyInfoPem() -replace "`r`n", "`n").TrimEnd("`n") + "`n"
        $spkiBytes = $ec.ExportSubjectPublicKeyInfo()
        $fingerprint = Get-SigningSha256Hex -Bytes $spkiBytes

        Write-DfKeyPairAtomic -PrivatePath $privPath -PrivateBytes $script:SigningUtf8.GetBytes($privPem) -PublicPath $pubPath -PublicBytes $script:SigningUtf8.GetBytes($pubPem) -Force:$Force.IsPresent

        return [pscustomobject][ordered]@{
            status               = 'created'
            algorithm            = 'ECDSA-P256-SHA256'
            keyId                = $KeyId
            outDir               = $destDir
            privateKeyPath       = $privPath
            publicKeyPath        = $pubPath
            keyFingerprintSha256 = $fingerprint
        }
    } finally {
        $ec.Dispose()
    }
}

function New-DfArtifactSignature {
    <#
    .SYNOPSIS
    Creates a detached ECDSA P-256 SHA-256 signature envelope (.sig.json) for a local release/backup/handover artifact.
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$ArtifactPath,
        [Parameter(Mandatory)][string]$PrivateKeyPath,
        [string]$OutPath,
        [string]$Signer = 'operator',
        [switch]$Force
    )

    if ([string]::IsNullOrWhiteSpace($Signer)) { $Signer = 'operator' }

    $artPath = Assert-KbLocalPath -Path $ArtifactPath -MustExist:$true
    if (-not [IO.File]::Exists($artPath)) { throw 'SIGNING_ARTIFACT_MISSING' }
    $keyPath = Assert-KbLocalPath -Path $PrivateKeyPath -MustExist:$true
    if (-not [IO.File]::Exists($keyPath)) { throw 'SIGNING_PRIVATE_KEY_MISSING' }

    $sigOut = if (-not [string]::IsNullOrWhiteSpace($OutPath)) {
        Assert-KbLocalPath -Path $OutPath -MustExist:$false
    } else {
        "$artPath.sig.json"
    }
    $artFull = [IO.Path]::GetFullPath($artPath)
    $keyFull = [IO.Path]::GetFullPath($keyPath)
    $outFull = [IO.Path]::GetFullPath($sigOut)
    if ($outFull.Equals($artFull, [StringComparison]::OrdinalIgnoreCase) -or
        $outFull.Equals($keyFull, [StringComparison]::OrdinalIgnoreCase)) {
        throw 'SIGNING_OUTPATH_COLLISION'
    }
    Assert-DfNotReparsePoint $outFull

    $bytesLen = ([IO.FileInfo]::new($artPath)).Length
    $sha256 = Get-SigningFileSha256Hex -FilePath $artPath
    $fileName = [IO.Path]::GetFileName($artPath)
    $signedAtUtc = [DateTimeOffset]::UtcNow.ToString('o')

    $pemText = [IO.File]::ReadAllText($keyPath, $script:SigningUtf8)
    $ec = [Security.Cryptography.ECDsa]::Create()
    try {
        try {
            $ec.ImportFromPem($pemText)
        } catch {
            throw 'SIGNING_INVALID_PRIVATE_KEY'
        }
        Assert-DfSigningP256Key -Ecdsa $ec -ErrorCode 'SIGNING_UNSUPPORTED_CURVE'
        if (-not $Force -and [IO.File]::Exists($outFull)) {
            throw 'SIGNING_OUTPATH_EXISTS'
        }
        $pubPem = ($ec.ExportSubjectPublicKeyInfoPem() -replace "`r`n", "`n").TrimEnd("`n") + "`n"
        $spkiBytes = $ec.ExportSubjectPublicKeyInfo()
        $fingerprint = Get-SigningSha256Hex -Bytes $spkiBytes

        $payloadStr = "studio-os-v3-sig-v2`n$fileName`n$sha256`n$bytesLen`n$signedAtUtc`n$Signer`n$fingerprint"
        $sigBytes = $ec.SignData(
            $script:SigningUtf8.GetBytes($payloadStr),
            [Security.Cryptography.HashAlgorithmName]::SHA256
        )
        $sigB64 = [Convert]::ToBase64String($sigBytes)

        $envObj = [ordered]@{
            schemaVersion        = 1
            payloadVersion       = 2
            algorithm            = 'ECDSA-P256-SHA256'
            artifactFile         = $fileName
            artifactSha256       = $sha256
            artifactBytes        = $bytesLen
            signedAtUtc          = $signedAtUtc
            signer               = $Signer
            keyFingerprintSha256 = $fingerprint
            publicKeyPem         = $pubPem
            signatureBase64      = $sigB64
        }
        $envJson = (($envObj | ConvertTo-Json -Depth 6) -replace "`r`n", "`n").TrimEnd("`n") + "`n"
        $sigParent = Split-Path -Parent $sigOut
        if (-not [string]::IsNullOrWhiteSpace($sigParent) -and -not [IO.Directory]::Exists($sigParent)) {
            [void][IO.Directory]::CreateDirectory($sigParent)
        }
        $tmpSigPath = "$outFull." + [guid]::NewGuid().ToString('N') + '.tmp'
        try {
            $stream = [IO.File]::Open($tmpSigPath, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
            try {
                $outBytes = $script:SigningUtf8.GetBytes($envJson)
                $stream.Write($outBytes, 0, $outBytes.Length)
                $stream.Flush($true)
            } finally {
                $stream.Dispose()
            }
            Assert-DfNotReparsePoint $outFull
            [IO.File]::Move($tmpSigPath, $outFull, $Force.IsPresent)
        } finally {
            if ([IO.File]::Exists($tmpSigPath)) { try { [IO.File]::Delete($tmpSigPath) } catch {} }
        }

        return [pscustomobject][ordered]@{
            status               = 'signed'
            algorithm            = 'ECDSA-P256-SHA256'
            artifactPath         = $artPath
            artifactFile         = $fileName
            signaturePath        = $sigOut
            artifactSha256       = $sha256
            artifactBytes        = $bytesLen
            signedAtUtc          = $signedAtUtc
            signer               = $Signer
            keyFingerprintSha256 = $fingerprint
        }
    } finally {
        $ec.Dispose()
    }
}

function Test-DfArtifactSignature {
    <#
    .SYNOPSIS
    Verifies a detached ECDSA P-256 SHA-256 artifact signature (.sig.json) with optional pinned public key check.
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$ArtifactPath,
        [Parameter(Mandatory)][string]$SignaturePath,
        [string]$ExpectedPublicKeyPath,
        [string]$ExpectedKeyFingerprint,
        [switch]$RequirePinnedKey
    )

    $artPath = Assert-KbLocalPath -Path $ArtifactPath -MustExist:$true
    if (-not [IO.File]::Exists($artPath)) { throw 'SIGNING_ARTIFACT_MISSING' }
    $sigPath = Assert-KbLocalPath -Path $SignaturePath -MustExist:$true
    if (-not [IO.File]::Exists($sigPath)) { throw 'SIGNING_SIGNATURE_MISSING' }

    $hasPubKeyPin = $PSBoundParameters.ContainsKey('ExpectedPublicKeyPath')
    if ($hasPubKeyPin -and [string]::IsNullOrWhiteSpace($ExpectedPublicKeyPath)) {
        throw 'SIGNING_EXPECTED_KEY_MISSING'
    }
    $hasFpPin = $PSBoundParameters.ContainsKey('ExpectedKeyFingerprint')
    if ($hasFpPin -and [string]::IsNullOrWhiteSpace($ExpectedKeyFingerprint)) {
        throw 'SIGNING_INVALID_FINGERPRINT'
    }
    $isPinned = $hasPubKeyPin -or $hasFpPin
    if ($RequirePinnedKey -and -not $isPinned) {
        throw 'SIGNING_PINNED_KEY_REQUIRED'
    }
    $normExpectedFp = $null
    if ($hasFpPin) {
        $normExpectedFp = $ExpectedKeyFingerprint.Trim().ToLowerInvariant()
        if ($normExpectedFp -cnotmatch '\A[0-9a-f]{64}\z') {
            throw 'SIGNING_FINGERPRINT_MISMATCH'
        }
    }

    $sigJsonRaw = [IO.File]::ReadAllText($sigPath, $script:SigningUtf8)
    $jDoc = $null
    $sigObj = $null
    try {
        $jDoc = [System.Text.Json.JsonDocument]::Parse($sigJsonRaw)
        $rootEl = $jDoc.RootElement
        if ($rootEl.ValueKind -ne [System.Text.Json.JsonValueKind]::Object) { throw 'SIGNING_SIGNATURE_INVALID_JSON' }
        $sigObj = [ordered]@{}
        foreach ($prop in $rootEl.EnumerateObject()) {
            $sigObj[$prop.Name] = switch ($prop.Value.ValueKind) {
                ([System.Text.Json.JsonValueKind]::String) { $prop.Value.GetString() }
                ([System.Text.Json.JsonValueKind]::Number) { $prop.Value.GetInt64() }
                default { $prop.Value.GetRawText() }
            }
        }
    } catch {
        throw 'SIGNING_SIGNATURE_INVALID_JSON'
    } finally {
        if ($null -ne $jDoc) { $jDoc.Dispose() }
    }
    if ($sigObj -isnot [Collections.IDictionary] -or -not $sigObj.Contains('schemaVersion') -or $sigObj['schemaVersion'] -isnot [long] -or $sigObj['schemaVersion'] -ne 1L) {
        throw 'SIGNING_SIGNATURE_INVALID_JSON'
    }
    $payloadVer = if ($sigObj.Contains('payloadVersion')) { $sigObj['payloadVersion'] } else { 1L }
    if ($payloadVer -isnot [long]) { throw 'SIGNING_SIGNATURE_INVALID_JSON' }
    if ($payloadVer -ne 1L -and $payloadVer -ne 2L) { throw 'SIGNING_UNSUPPORTED_PAYLOAD_VERSION' }
    if ([string]$sigObj['algorithm'] -cne 'ECDSA-P256-SHA256') {
        throw 'SIGNING_UNSUPPORTED_ALGORITHM'
    }

    $actualBytes = ([IO.FileInfo]::new($artPath)).Length
    $actualSha = Get-SigningFileSha256Hex -FilePath $artPath
    if ($actualSha -cne [string]$sigObj['artifactSha256'] -or $actualBytes -ne [long]$sigObj['artifactBytes']) {
        throw 'SIGNING_ARTIFACT_TAMPERED'
    }
    if ([IO.Path]::GetFileName($artPath) -cne [string]$sigObj['artifactFile']) {
        throw 'SIGNING_ARTIFACT_TAMPERED'
    }

    $ec = [Security.Cryptography.ECDsa]::Create()
    try {
        try {
            $ec.ImportFromPem([string]$sigObj['publicKeyPem'])
        } catch {
            throw 'SIGNING_INVALID_PUBLIC_KEY'
        }
        Assert-DfSigningP256Key -Ecdsa $ec -ErrorCode 'SIGNING_UNSUPPORTED_CURVE'
        $embeddedSpki = $ec.ExportSubjectPublicKeyInfo()
        $actualFp = Get-SigningSha256Hex -Bytes $embeddedSpki
        if ($actualFp -cne [string]$sigObj['keyFingerprintSha256']) {
            throw 'SIGNING_KEY_FINGERPRINT_MISMATCH'
        }

        if ($hasPubKeyPin) {
            $expKeyPath = Assert-KbLocalPath -Path $ExpectedPublicKeyPath -MustExist:$true
            if (-not [IO.File]::Exists($expKeyPath)) { throw 'SIGNING_EXPECTED_KEY_MISSING' }
            $expEc = [Security.Cryptography.ECDsa]::Create()
            try {
                try {
                    $expEc.ImportFromPem([IO.File]::ReadAllText($expKeyPath, $script:SigningUtf8))
                } catch {
                    throw 'SIGNING_INVALID_PUBLIC_KEY'
                }
                Assert-DfSigningP256Key -Ecdsa $expEc -ErrorCode 'SIGNING_UNSUPPORTED_CURVE'
                $expSpki = $expEc.ExportSubjectPublicKeyInfo()
                if (-not [Security.Cryptography.CryptographicOperations]::FixedTimeEquals($embeddedSpki, $expSpki)) {
                    throw 'SIGNING_KEY_MISMATCH'
                }
            } finally {
                $expEc.Dispose()
            }
        }

        if ($hasFpPin) {
            $actualFpBytes = $script:SigningUtf8.GetBytes($actualFp)
            $expectedFpBytes = $script:SigningUtf8.GetBytes($normExpectedFp)
            if (-not [Security.Cryptography.CryptographicOperations]::FixedTimeEquals($actualFpBytes, $expectedFpBytes)) {
                throw 'SIGNING_FINGERPRINT_MISMATCH'
            }
        }

        try {
            $sigBytes = [Convert]::FromBase64String([string]$sigObj['signatureBase64'])
        } catch {
            throw 'SIGNING_SIGNATURE_INVALID'
        }

        $signerStr = [string]$sigObj['signer']
        $payloadV2 = "studio-os-v3-sig-v2`n$([string]$sigObj['artifactFile'])`n$([string]$sigObj['artifactSha256'])`n$([long]$sigObj['artifactBytes'])`n$([string]$sigObj['signedAtUtc'])`n$signerStr`n$([string]$sigObj['keyFingerprintSha256'])"
        $payloadV1 = "studio-os-v3-sig-v1`n$([string]$sigObj['artifactFile'])`n$([string]$sigObj['artifactSha256'])`n$([long]$sigObj['artifactBytes'])`n$([string]$sigObj['signedAtUtc'])`n$([string]$sigObj['keyFingerprintSha256'])"
        $ok = if ($payloadVer -eq 2) {
            $ec.VerifyData(
                $script:SigningUtf8.GetBytes($payloadV2),
                $sigBytes,
                [Security.Cryptography.HashAlgorithmName]::SHA256
            )
        } else {
            $ec.VerifyData(
                $script:SigningUtf8.GetBytes($payloadV1),
                $sigBytes,
                [Security.Cryptography.HashAlgorithmName]::SHA256
            )
        }
        if (-not $ok) {
            throw 'SIGNING_SIGNATURE_INVALID'
        }

        return [pscustomobject][ordered]@{
            status               = 'pass'
            algorithm            = 'ECDSA-P256-SHA256'
            artifactPath         = $artPath
            signaturePath        = $sigPath
            artifactFile         = [string]$sigObj['artifactFile']
            artifactSha256       = $actualSha
            artifactBytes        = $actualBytes
            signedAtUtc          = [string]$sigObj['signedAtUtc']
            signer               = [string]$sigObj['signer']
            keyFingerprintSha256 = $actualFp
            keyPinned            = $isPinned
            signatureTrust       = if ($isPinned) { 'PINNED_TRUSTED' } else { 'CRYPTO_VALID_UNPINNED' }
        }
    } finally {
        $ec.Dispose()
    }
}

Export-ModuleMember -Function @(
    'New-DfSigningKeyPair',
    'New-DfArtifactSignature',
    'Test-DfArtifactSignature'
)
