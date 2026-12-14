#Requires -Version 7.6
param(
    [string]$V2Root,
    [string]$TempRoot
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Assert-That([bool]$Condition, [string]$Name) {
    if (-not $Condition) { throw "FAIL: $Name" }
    Write-Host "PASS: $Name"
}

$repoRoot = if ($V2Root) { (Resolve-Path -LiteralPath $V2Root).Path } else { (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path }
Import-Module (Join-Path $repoRoot 'scripts/lib/StudioSigning.psm1') -Force
Import-Module (Join-Path $repoRoot 'scripts/lib/ProjectHandover.psm1') -Force
Import-Module (Join-Path $repoRoot 'scripts/lib/StudioBackup.psm1') -Force
Import-Module (Join-Path $repoRoot 'scripts/lib/DfMcp.psm1') -Force

$utf8 = [Text.UTF8Encoding]::new($false, $true)
$baseTemp = if (-not [string]::IsNullOrWhiteSpace($TempRoot)) {
    if (-not [IO.Directory]::Exists($TempRoot)) { [void][IO.Directory]::CreateDirectory($TempRoot) }
    (Resolve-Path -LiteralPath $TempRoot).Path
} else {
    [IO.Path]::GetTempPath()
}
$fixtureRoot = Join-Path $baseTemp ('df-signing-' + [guid]::NewGuid().ToString('N'))
[void][IO.Directory]::CreateDirectory($fixtureRoot)

try {
    # 1. Refuse key generation inside a Git repository
    $insideErr = $false
    try { $null = New-DfSigningKeyPair -OutDir (Join-Path $repoRoot 'keys-test') -KeyId 'bad-key' } catch { $insideErr = ($_.Exception.Message -ceq 'SIGNING_KEY_INSIDE_REPO') }
    Assert-That $insideErr 'New-DfSigningKeyPair refuses generating keys inside a Git repository'

    # 2. Generate keypair outside Git repo and sign/verify a standalone file
    $keysDir = Join-Path $fixtureRoot 'keys'
    $kp = New-DfSigningKeyPair -OutDir $keysDir -KeyId 'release-test'
    $kp2 = New-DfSigningKeyPair -OutDir $keysDir -KeyId 'other-test'
    Assert-That (
        $kp.status -ceq 'created' -and
        $kp.algorithm -ceq 'ECDSA-P256-SHA256' -and
        (Test-Path -LiteralPath $kp.privateKeyPath -PathType Leaf) -and
        (Test-Path -LiteralPath $kp.publicKeyPath -PathType Leaf) -and
        $kp.keyFingerprintSha256 -cmatch '\A[0-9a-f]{64}\z'
    ) 'New-DfSigningKeyPair generates PKCS#8 private key, SPKI public key, and SHA-256 fingerprint'

    $artifactFile = Join-Path $fixtureRoot 'artifact.bin'
    [IO.File]::WriteAllBytes($artifactFile, $utf8.GetBytes("Studio OS V3 signed artifact payload`n"))
    $sig = New-DfArtifactSignature -ArtifactPath $artifactFile -PrivateKeyPath $kp.privateKeyPath -Signer 'tester'
    $ver = Test-DfArtifactSignature -ArtifactPath $artifactFile -SignaturePath $sig.signaturePath -ExpectedPublicKeyPath $kp.publicKeyPath
    Assert-That ($ver.status -ceq 'pass' -and $ver.keyFingerprintSha256 -ceq $kp.keyFingerprintSha256) 'New-DfArtifactSignature & Test-DfArtifactSignature pass with pinned public key'

    # 3. Fail-closed checks: wrong public key, tampered artifact, tampered signature
    $mismatchErr = $false
    try { $null = Test-DfArtifactSignature -ArtifactPath $artifactFile -SignaturePath $sig.signaturePath -ExpectedPublicKeyPath $kp2.publicKeyPath } catch { $mismatchErr = ($_.Exception.Message -ceq 'SIGNING_KEY_MISMATCH') }
    Assert-That $mismatchErr 'Test-DfArtifactSignature rejects mismatched pinned public key'

    $tamperedFile = Join-Path $fixtureRoot 'tampered.bin'
    Copy-Item -LiteralPath $artifactFile -Destination $tamperedFile
    $tamperSig = Join-Path $fixtureRoot 'tampered.bin.sig.json'
    Copy-Item -LiteralPath $sig.signaturePath -Destination $tamperSig
    [IO.File]::WriteAllBytes($tamperedFile, $utf8.GetBytes("TAMPERED payload`n"))
    $tamperErr = $false
    try { $null = Test-DfArtifactSignature -ArtifactPath $tamperedFile -SignaturePath $tamperSig } catch { $tamperErr = ($_.Exception.Message -ceq 'SIGNING_ARTIFACT_TAMPERED') }
    Assert-That $tamperErr 'Test-DfArtifactSignature rejects tampered artifact fail-closed'

    $sigObj = [IO.File]::ReadAllText($sig.signaturePath, $utf8) | ConvertFrom-Json -AsHashtable
    $sigBytes = [Convert]::FromBase64String([string]$sigObj['signatureBase64'])
    $sigBytes[0] = $sigBytes[0] -bxor 0xFF
    $sigObj['signatureBase64'] = [Convert]::ToBase64String($sigBytes)
    $badSigPath = Join-Path $fixtureRoot 'bad.sig.json'
    [IO.File]::WriteAllBytes($badSigPath, $utf8.GetBytes(($sigObj | ConvertTo-Json -Depth 6)))
    $invalidSigErr = $false
    try { $null = Test-DfArtifactSignature -ArtifactPath $artifactFile -SignaturePath $badSigPath } catch { $invalidSigErr = ($_.Exception.Message -ceq 'SIGNING_SIGNATURE_INVALID') }
    Assert-That $invalidSigErr 'Test-DfArtifactSignature rejects corrupted ECDSA signature fail-closed'

    # 4. Signed Handover pack + Signed Backup run/verify
    $projDir = Join-Path $fixtureRoot 'sample-proj'
    [void][IO.Directory]::CreateDirectory((Join-Path $projDir 'src'))
    [void][IO.Directory]::CreateDirectory((Join-Path $projDir 'rules'))
    [IO.File]::WriteAllText((Join-Path $projDir '.etalon.json'), '{"schemaVersion":1,"name":"signed-demo","projectId":"11111111-1111-4111-8111-111111111111","tier":"C2","ndaLevel":"public","profiles":["ts-web"]}' + "`n", $utf8)
    [IO.File]::WriteAllText((Join-Path $projDir 'src/app.ts'), "export const ok = true;`n", $utf8)

    $hoOut = Join-Path $fixtureRoot 'handover-out'
    $hoRes = Export-DfHandoverPack -ProjectRoot $projDir -OutDir $hoOut -SkipSbom -SigningKeyPath $kp.privateKeyPath -Signer 'release-bot'
    $hoZip = Join-Path $hoOut $hoRes.archiveFile
    $hoSig = Join-Path $hoOut $hoRes.signatureFile
    $hoManifest = [IO.File]::ReadAllText((Join-Path $hoOut 'HANDOVER-MANIFEST.json'), $utf8) | ConvertFrom-Json
    Assert-That (
        $hoRes.signatureFile -ceq ($hoRes.archiveFile + '.sig.json') -and
        $hoManifest.keyFingerprintSha256 -ceq $kp.keyFingerprintSha256 -and
        (Test-DfArtifactSignature -ArtifactPath $hoZip -SignaturePath $hoSig -ExpectedPublicKeyPath $kp.publicKeyPath).status -ceq 'pass'
    ) 'Export-DfHandoverPack embeds signature metadata and valid .sig.json'

    $bkOut = Join-Path $fixtureRoot 'backup-out'
    $bkRes = Invoke-DfBackupRun -ProjectRoot $projDir -OutDir $bkOut -SigningKeyPath $kp.privateKeyPath -Signer 'backup-bot'
    $bkVer = Test-DfBackupArchive -ArchivePath $bkRes.archivePath -PublicKeyPath $kp.publicKeyPath
    Assert-That ($bkVer.status -ceq 'pass' -and $bkVer.signatureVerified -and $bkVer.keyFingerprintSha256 -ceq $kp.keyFingerprintSha256) 'Invoke-DfBackupRun & Test-DfBackupArchive verify ECDSA signature end-to-end'

    $missingSigBakOut = Join-Path $fixtureRoot 'unsigned-backup'
    $unsignedBak = Invoke-DfBackupRun -ProjectRoot $projDir -OutDir $missingSigBakOut
    $missingSigErr = $false
    try { $null = Test-DfBackupArchive -ArchivePath $unsignedBak.archivePath -PublicKeyPath $kp.publicKeyPath } catch { $missingSigErr = ($_.Exception.Message -ceq 'BACKUP_SIGNATURE_MISSING') }
    Assert-That $missingSigErr 'Test-DfBackupArchive fails closed when PublicKeyPath requested on unsigned backup'

    # 5. CLI & MCP artifact_verify_signature
    $dfScript = Join-Path $repoRoot 'scripts/df.ps1'
    $cliKeys = Join-Path $fixtureRoot 'cli-keys'
    $kgJson = (& pwsh -NoLogo -NoProfile -NonInteractive -File $dfScript backup keygen -OutDir $cliKeys -KeyId 'cli-key' -Json) | ConvertFrom-Json
    $sgJson = (& pwsh -NoLogo -NoProfile -NonInteractive -File $dfScript backup sign -ArtifactPath $artifactFile -PrivateKeyPath $kgJson.privateKeyPath -OutPath (Join-Path $fixtureRoot 'cli.sig.json') -Json) | ConvertFrom-Json
    $vsJson = (& pwsh -NoLogo -NoProfile -NonInteractive -File $dfScript backup verify-sig -ArtifactPath $artifactFile -SignaturePath $sgJson.signaturePath -PublicKeyPath $kgJson.publicKeyPath -Json) | ConvertFrom-Json
    Assert-That ($LASTEXITCODE -eq 0 -and $vsJson.status -ceq 'pass') 'df backup keygen / sign / verify-sig CLI commands pass'

    $mcpCtx = @{
        ProjectRoot            = $repoRoot
        DefaultCallerProjectId = '00000000-0000-4000-8000-000000000001'
        DefaultCallerRole      = 'role:lead-ai'
        AllowedExternalRoots   = @($fixtureRoot)
    }
    $mcpReq = @{
        jsonrpc = '2.0'; id = 99; method = 'tools/call'
        params  = @{ name = 'artifact_verify_signature'; arguments = @{ artifactPath = $artifactFile; signaturePath = $sgJson.signaturePath; publicKeyPath = $kgJson.publicKeyPath } }
    } | ConvertTo-Json -Compress -Depth 6
    $mcpRes = (Invoke-McpRequest -RequestJson $mcpReq -Context $mcpCtx) | ConvertFrom-Json
    $mcpPayload = $mcpRes.result.content[0].text | ConvertFrom-Json
    Assert-That ((-not $mcpRes.result.isError) -and $mcpPayload.status -ceq 'pass') 'MCP tool artifact_verify_signature (#19) verifies signature cleanly'

    $unboundVerify = (Invoke-McpRequest -RequestJson $mcpReq -Context @{ ProjectRoot = $repoRoot }) | ConvertFrom-Json
    Assert-That ($unboundVerify.result.isError -and ($unboundVerify.result.content[0].text | ConvertFrom-Json).error -ceq 'MCP_SESSION_UNBOUND') 'P1-02: MCP artifact_verify_signature rejects unbound session fail-closed'

    # 6. T-246 / DF-12: Key fingerprint pinning, RequirePinnedKey fail-closed, and streaming SHA-256
    $verFp = Test-DfArtifactSignature -ArtifactPath $artifactFile -SignaturePath $sig.signaturePath -ExpectedKeyFingerprint $kp.keyFingerprintSha256 -RequirePinnedKey
    Assert-That (
        $verFp.status -ceq 'pass' -and
        $verFp.keyPinned -eq $true -and
        $verFp.signatureTrust -ceq 'PINNED_TRUSTED' -and
        $verFp.keyFingerprintSha256 -ceq $kp.keyFingerprintSha256
    ) 'Test-DfArtifactSignature passes with ExpectedKeyFingerprint and RequirePinnedKey (PINNED_TRUSTED)'

    $fpMismatchErr = $false
    try { $null = Test-DfArtifactSignature -ArtifactPath $artifactFile -SignaturePath $sig.signaturePath -ExpectedKeyFingerprint $kp2.keyFingerprintSha256 } catch { $fpMismatchErr = ($_.Exception.Message -ceq 'SIGNING_FINGERPRINT_MISMATCH') }
    Assert-That $fpMismatchErr 'Test-DfArtifactSignature rejects mismatched ExpectedKeyFingerprint fail-closed'

    $bothMismatchErr = $false
    try { $null = Test-DfArtifactSignature -ArtifactPath $artifactFile -SignaturePath $sig.signaturePath -ExpectedPublicKeyPath $kp.publicKeyPath -ExpectedKeyFingerprint $kp2.keyFingerprintSha256 } catch { $bothMismatchErr = ($_.Exception.Message -ceq 'SIGNING_FINGERPRINT_MISMATCH') }
    Assert-That $bothMismatchErr 'Test-DfArtifactSignature rejects mismatched ExpectedKeyFingerprint even when ExpectedPublicKeyPath matches'

    $unpinnedReqErr = $false
    try { $null = Test-DfArtifactSignature -ArtifactPath $artifactFile -SignaturePath $sig.signaturePath -RequirePinnedKey } catch { $unpinnedReqErr = ($_.Exception.Message -ceq 'SIGNING_PINNED_KEY_REQUIRED') }
    Assert-That $unpinnedReqErr 'Test-DfArtifactSignature fails closed with SIGNING_PINNED_KEY_REQUIRED when RequirePinnedKey has no pin'

    $verUnpinned = Test-DfArtifactSignature -ArtifactPath $artifactFile -SignaturePath $sig.signaturePath
    Assert-That ($verUnpinned.status -ceq 'pass' -and $verUnpinned.keyPinned -eq $false -and $verUnpinned.signatureTrust -ceq 'CRYPTO_VALID_UNPINNED') 'Test-DfArtifactSignature marks unpinned verification as CRYPTO_VALID_UNPINNED'

    # Streaming SHA-256 on 4 MiB artifact and 0-byte artifact
    $largeArtifact = Join-Path $fixtureRoot 'large-stream.bin'
    $largeBuf = [byte[]]::new(4194304)
    for ($i = 0; $i -lt $largeBuf.Length; $i += 4096) { $largeBuf[$i] = [byte](($i / 4096) % 251) }
    [IO.File]::WriteAllBytes($largeArtifact, $largeBuf)
    $largeSig = New-DfArtifactSignature -ArtifactPath $largeArtifact -PrivateKeyPath $kp.privateKeyPath -Signer 'stream-bot'
    $largeVer = Test-DfArtifactSignature -ArtifactPath $largeArtifact -SignaturePath $largeSig.signaturePath -ExpectedKeyFingerprint $kp.keyFingerprintSha256 -RequirePinnedKey
    Assert-That ($largeVer.status -ceq 'pass' -and $largeVer.artifactBytes -eq 4194304 -and $largeVer.signatureTrust -ceq 'PINNED_TRUSTED') 'Streaming SHA-256 signs and verifies 4 MiB artifact cleanly'

    $emptyArtifact = Join-Path $fixtureRoot 'empty-stream.bin'
    [IO.File]::WriteAllBytes($emptyArtifact, [byte[]]@())
    $emptySig = New-DfArtifactSignature -ArtifactPath $emptyArtifact -PrivateKeyPath $kp.privateKeyPath -Signer 'stream-bot'
    $emptyVer = Test-DfArtifactSignature -ArtifactPath $emptyArtifact -SignaturePath $emptySig.signaturePath -ExpectedKeyFingerprint $kp.keyFingerprintSha256 -RequirePinnedKey
    Assert-That ($emptyVer.status -ceq 'pass' -and $emptyVer.artifactBytes -eq 0 -and $emptyVer.signatureTrust -ceq 'PINNED_TRUSTED') 'Streaming SHA-256 signs and verifies 0-byte artifact cleanly'

    # 7. T-246 Review P2: Blank ExpectedKeyFingerprint must fail closed with SIGNING_INVALID_FINGERPRINT
    foreach ($blankFp in @('', '   ')) {
        $blankFpErr = $false
        try { $null = Test-DfArtifactSignature -ArtifactPath $artifactFile -SignaturePath $sig.signaturePath -ExpectedKeyFingerprint $blankFp } catch { $blankFpErr = ($_.Exception.Message -ceq 'SIGNING_INVALID_FINGERPRINT') }
        Assert-That $blankFpErr ("Test-DfArtifactSignature rejects blank ExpectedKeyFingerprint ('" + $blankFp + "') fail-closed")
    }

    # 8. T-257 V319-RELEASE-01: NIST P-256 curve enforcement, backup-dir keygen guard, and owner-only private key ACL
    $bakKeyDir = Join-Path $fixtureRoot 'Backups/keys'
    $bakDirErr = $false
    try { $null = New-DfSigningKeyPair -OutDir $bakKeyDir -KeyId 'bad-bak-key' } catch { $bakDirErr = ($_.Exception.Message -ceq 'SIGNING_KEY_IN_BACKUP_DIR') }
    Assert-That $bakDirErr 'New-DfSigningKeyPair refuses generating private keys inside Backups directory'

    if ($IsWindows) {
        $acl = Get-Acl -LiteralPath $kp.privateKeyPath
        $currentSid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
        $allowedSids = @($currentSid, 'S-1-5-18')
        $nonOwnerRules = @($acl.Access | Where-Object {
            $sid = $_.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value
            $sid -cnotin $allowedSids
        })
        Assert-That ($acl.AreAccessRulesProtected -and $nonOwnerRules.Count -eq 0) 'New-DfSigningKeyPair enforces owner/SYSTEM-only NTFS ACL on private key'
    }

    $p384Ec = [Security.Cryptography.ECDsa]::Create([Security.Cryptography.ECCurve+NamedCurves]::nistP384)
    try {
        $p384PrivPath = Join-Path $fixtureRoot 'p384.key.pem'
        $p384PubPath = Join-Path $fixtureRoot 'p384.pub.pem'
        [IO.File]::WriteAllText($p384PrivPath, ($p384Ec.ExportPkcs8PrivateKeyPem() -replace "`r`n", "`n"), $utf8)
        [IO.File]::WriteAllText($p384PubPath, ($p384Ec.ExportSubjectPublicKeyInfoPem() -replace "`r`n", "`n"), $utf8)

        $p384SignErr = $false
        try { $null = New-DfArtifactSignature -ArtifactPath $artifactFile -PrivateKeyPath $p384PrivPath } catch { $p384SignErr = ($_.Exception.Message -ceq 'SIGNING_UNSUPPORTED_CURVE') }
        Assert-That $p384SignErr 'New-DfArtifactSignature rejects non-P256 curve (nistP384) with SIGNING_UNSUPPORTED_CURVE'

        $p384PinErr = $false
        try { $null = Test-DfArtifactSignature -ArtifactPath $artifactFile -SignaturePath $sig.signaturePath -ExpectedPublicKeyPath $p384PubPath } catch { $p384PinErr = ($_.Exception.Message -ceq 'SIGNING_UNSUPPORTED_CURVE') }
        Assert-That $p384PinErr 'Test-DfArtifactSignature rejects non-P256 pinned public key with SIGNING_UNSUPPORTED_CURVE'

        $spoofEnv = [IO.File]::ReadAllText($sig.signaturePath, $utf8) | ConvertFrom-Json -AsHashtable
        $p384Spki = $p384Ec.ExportSubjectPublicKeyInfo()
        $p384Fp = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($p384Spki)).ToLowerInvariant()
        $spoofEnv['publicKeyPem'] = ($p384Ec.ExportSubjectPublicKeyInfoPem() -replace "`r`n", "`n")
        $spoofEnv['keyFingerprintSha256'] = $p384Fp
        $spoofSigPath = Join-Path $fixtureRoot 'p384-envelope.sig.json'
        [IO.File]::WriteAllText($spoofSigPath, ($spoofEnv | ConvertTo-Json -Depth 6), $utf8)
        $p384EnvErr = $false
        try { $null = Test-DfArtifactSignature -ArtifactPath $artifactFile -SignaturePath $spoofSigPath } catch { $p384EnvErr = ($_.Exception.Message -ceq 'SIGNING_UNSUPPORTED_CURVE') }
        Assert-That $p384EnvErr 'Test-DfArtifactSignature rejects non-P256 embedded public key with SIGNING_UNSUPPORTED_CURVE'
    } finally {
        $p384Ec.Dispose()
    }

    # 9. P2-02: v2 signature binds signer (tampered signer rejected) and preserves v1 backwards compat
    $signerTamperObj = [IO.File]::ReadAllText($sig.signaturePath, $utf8) | ConvertFrom-Json -AsHashtable
    $signerTamperObj['signer'] = 'evil-spoofed-signer'
    $signerTamperPath = Join-Path $fixtureRoot 'tampered-signer.sig.json'
    [IO.File]::WriteAllText($signerTamperPath, ($signerTamperObj | ConvertTo-Json -Depth 6), $utf8)
    $signerTamperErr = $false
    try { $null = Test-DfArtifactSignature -ArtifactPath $artifactFile -SignaturePath $signerTamperPath -ExpectedKeyFingerprint $kp.keyFingerprintSha256 -RequirePinnedKey } catch { $signerTamperErr = ($_.Exception.Message -ceq 'SIGNING_SIGNATURE_INVALID') }
    Assert-That ($signerTamperObj['payloadVersion'] -eq 2 -and $signerTamperErr) 'P2-02: Signing v2 binds signer and rejects tampered signer'

    $v1Ec = [Security.Cryptography.ECDsa]::Create()
    try {
        $v1Ec.ImportFromPem([IO.File]::ReadAllText($kp.privateKeyPath, $utf8))
        $v1ArtBytes = [IO.File]::ReadAllBytes($artifactFile)
        $v1ArtSha = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($v1ArtBytes)).ToLowerInvariant()
        $v1Ts = [DateTimeOffset]::UtcNow.ToString('o')
        $v1Payload = "studio-os-v3-sig-v1`n$([IO.Path]::GetFileName($artifactFile))`n$v1ArtSha`n$($v1ArtBytes.LongLength)`n$v1Ts`n$($kp.keyFingerprintSha256)"
        $v1SigB64 = [Convert]::ToBase64String($v1Ec.SignData($utf8.GetBytes($v1Payload), [Security.Cryptography.HashAlgorithmName]::SHA256))
        $v1Env = [ordered]@{
            schemaVersion = 1; algorithm = 'ECDSA-P256-SHA256'; artifactFile = [IO.Path]::GetFileName($artifactFile)
            artifactSha256 = $v1ArtSha; artifactBytes = $v1ArtBytes.LongLength; signedAtUtc = $v1Ts
            signer = 'legacy-operator'; keyFingerprintSha256 = $kp.keyFingerprintSha256
            publicKeyPem = ($v1Ec.ExportSubjectPublicKeyInfoPem() -replace "`r`n", "`n"); signatureBase64 = $v1SigB64
        }
        $v1SigPath = Join-Path $fixtureRoot 'legacy-v1.sig.json'
        [IO.File]::WriteAllText($v1SigPath, ($v1Env | ConvertTo-Json -Depth 6), $utf8)
        $v1Ver = & pwsh -NoLogo -NoProfile -NonInteractive -File $dfScript backup verify-sig -ArtifactPath $artifactFile -SignaturePath $v1SigPath -ExpectedKeyFingerprint $kp.keyFingerprintSha256 -RequirePinnedKey -Json | ConvertFrom-Json
        Assert-That ($LASTEXITCODE -eq 0 -and $v1Ver.signatureTrust -ceq 'PINNED_TRUSTED') 'P2-02: CLI verify-sig forwards ExpectedKeyFingerprint/RequirePinnedKey and supports v1 fallback'
    } finally {
        $v1Ec.Dispose()
    }
} finally {
    if (Test-Path -LiteralPath $fixtureRoot) { Remove-Item -LiteralPath $fixtureRoot -Recurse -Force -ErrorAction SilentlyContinue }
}
