#Requires -Version 7.6
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem

. (Join-Path $PSScriptRoot 'git-fixture-temp.ps1')
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
Import-Module (Join-Path $repoRoot 'scripts/lib/ProjectFactory.psm1') -Force
Import-Module (Join-Path $repoRoot 'scripts/lib/ProjectHandover.psm1') -Force

function Assert-That([bool]$Condition, [string]$Name) {
    if (-not $Condition) { throw "FAIL: $Name" }
    Write-Host "PASS: $Name"
}

$utf8 = [Text.UTF8Encoding]::new($false, $true)
$fixtureRoot = Join-Path ([IO.Path]::GetTempPath()) ('df-handover-' + [guid]::NewGuid().ToString('N'))
New-GitFixtureTempDirectory $fixtureRoot
try {
    $projectsDir = Join-Path $fixtureRoot 'projects'
    [void][IO.Directory]::CreateDirectory($projectsDir)

    $created = New-DfProject `
        -ControlPlaneRoot $repoRoot `
        -Name 'acme-saas' `
        -Destination $projectsDir `
        -Profiles @('ts-web', 'py-api', 'go-service', 'flutter-app', 'docker-infra') `
        -Tier 'C3' `
        -NdaLevel 'strict-local-only' `
        -ClientName 'Acme Corp'

    $prodDir = $created.targetDir
    foreach ($injRel in @(
        '.env',
        '.env.local',
        '.cursor/rules/local.mdc',
        '.vscode/settings.json',
        '.vs/v17/workspace.suo',
        '.github/copilot-instructions.md',
        'scripts/project-viewer.ps1',
        'scripts/project-viewer.html',
        'scripts/lib/ProjectCbrFx.psm1',
        'data/knowledge/inbox/draft-1.json',
        'keys/dev.pem',
        'db/local.sqlite'
    )) {
        $p = Join-Path $prodDir $injRel
        [void][IO.Directory]::CreateDirectory((Split-Path -Parent $p))
        [IO.File]::WriteAllText($p, "internal-fixture-content`n", $utf8)
    }

    # 1. DryRun must leave disk untouched
    $dryOut = Join-Path $fixtureRoot 'handover-dry'
    $dryRes = Export-DfHandoverPack -ProjectRoot $prodDir -OutDir $dryOut -DryRun
    Assert-That ($dryRes.status -ceq 'dry_run' -and -not (Test-Path -LiteralPath $dryOut) -and $dryRes.fileCount -ge 10) 'Export-DfHandoverPack -DryRun computes manifest without writing files'

    # 2. Real handover export
    $outDir = Join-Path $fixtureRoot 'handover-real'
    $expRes = Export-DfHandoverPack -ProjectRoot $prodDir -OutDir $outDir
    Assert-That ($expRes.status -ceq 'exported' -and $expRes.archiveSha256 -match '^[0-9a-f]{64}$' -and $expRes.sbomFile -ceq 'sbom.cdx.json' -and $expRes.sbomSha256 -match '^[0-9a-f]{64}$' -and $expRes.sbomComponentCount -ge 4) 'Export-DfHandoverPack exports signed handover package with embedded CycloneDX 1.5 SBOM'

    $zipPath = Join-Path $outDir $expRes.archiveFile
    $dossierPath = Join-Path $outDir 'HANDOVER-DOSSIER.md'
    $shaPath = Join-Path $outDir 'MANIFEST.sha256'
    $sbomOutPath = Join-Path $outDir 'sbom.cdx.json'
    $jsonPath = Join-Path $outDir 'HANDOVER-MANIFEST.json'
    foreach ($f in @($zipPath, $dossierPath, $shaPath, $sbomOutPath, $jsonPath)) {
        Assert-That (Test-Path -LiteralPath $f -PathType Leaf) ("Handover output exists: " + (Split-Path -Leaf $f))
    }
    $sbomWrittenSha = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([IO.File]::ReadAllBytes($sbomOutPath))).ToLowerInvariant()
    Assert-That ($sbomWrittenSha -ceq $expRes.sbomSha256) 'Handover sbom.cdx.json digest matches manifest sbomSha256'

    $dossierText = [IO.File]::ReadAllText($dossierPath, $utf8)
    Assert-That ($dossierText.Contains('acme-saas') -and $dossierText.Contains('C3') -and $dossierText.Contains('strict-local-only') -and ($dossierText -notmatch "`r")) 'HANDOVER-DOSSIER.md records tier, NDA class, and LF line endings'

    # 3. Extract ZIP and confirm product files present, internal/secret files excluded, SHA-256 valid
    $unzipDir = Join-Path $fixtureRoot 'unzipped'
    [IO.Compression.ZipFile]::ExtractToDirectory($zipPath, $unzipDir, [Text.UTF8Encoding]::new($false))

    foreach ($mustHave in @('src/index.ts', 'src/app.py', 'cmd/server/main.go', 'lib/main.dart', 'Dockerfile', 'compose.dev.yaml', 'mise.toml', '.github/workflows/ci.yml', 'HANDOVER-DOSSIER.md', 'MANIFEST.sha256', 'sbom.cdx.json')) {
        Assert-That (Test-Path -LiteralPath (Join-Path $unzipDir $mustHave) -PathType Leaf) "Handover ZIP includes $mustHave"
    }

    $skipOutDir = Join-Path $fixtureRoot 'handover-skip-sbom'
    $skipRes = Export-DfHandoverPack -ProjectRoot $prodDir -OutDir $skipOutDir -SkipSbom
    Assert-That ($skipRes.status -ceq 'exported' -and $null -eq $skipRes.sbomFile -and -not (Test-Path -LiteralPath (Join-Path $skipOutDir 'sbom.cdx.json'))) 'Export-DfHandoverPack -SkipSbom omits sbom.cdx.json cleanly'

    foreach ($mustExclude in @('.git/HEAD', 'AGENTS.md', 'CLAUDE.md', 'GEMINI.md', '.env', '.env.local', '.cursor/rules/local.mdc', '.vscode/settings.json', '.vs/v17/workspace.suo', '.github/copilot-instructions.md', 'scripts/project-viewer.ps1', 'scripts/project-viewer.html', 'scripts/lib/ProjectCbrFx.psm1', 'data/knowledge/inbox/draft-1.json', 'keys/dev.pem', 'db/local.sqlite')) {
        Assert-That (-not (Test-Path -LiteralPath (Join-Path $unzipDir $mustExclude))) "Handover ZIP excludes internal file $mustExclude"
    }

    $shaLines = @([IO.File]::ReadAllText((Join-Path $unzipDir 'MANIFEST.sha256'), $utf8).TrimEnd() -split "`n" | Where-Object { $_ })
    Assert-That ($shaLines.Count -eq $expRes.fileCount) 'MANIFEST.sha256 entry count matches exported fileCount'
    $allShaOk = $true
    foreach ($ln in $shaLines) {
        if ($ln -notmatch '^([0-9a-f]{64})  (.+)$') { $allShaOk = $false; break }
        $expected = $Matches[1]
        $rel = $Matches[2]
        $got = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([IO.File]::ReadAllBytes((Join-Path $unzipDir $rel)))).ToLowerInvariant()
        if ($got -cne $expected) { $allShaOk = $false; break }
    }
    Assert-That $allShaOk 'Every file in unzipped handover archive matches MANIFEST.sha256'

    # 4. Fail-closed checks: non-empty OutDir, OutDir inside source, UNC OutDir, MaxFileBytes, Secret scan
    $nonEmptyErr = $false
    try { $null = Export-DfHandoverPack -ProjectRoot $prodDir -OutDir $outDir } catch { $nonEmptyErr = ($_.Exception.Message -ceq 'HANDOVER_OUTDIR_NOT_EMPTY') }
    Assert-That $nonEmptyErr 'Export-DfHandoverPack refuses non-empty OutDir'

    $insideErr = $false
    try { $null = Export-DfHandoverPack -ProjectRoot $prodDir -OutDir (Join-Path $prodDir 'dist-out') } catch { $insideErr = ($_.Exception.Message -ceq 'HANDOVER_OUTDIR_INSIDE_SOURCE') }
    Assert-That $insideErr 'Export-DfHandoverPack refuses OutDir inside ProjectRoot'

    $uncErr = $false
    try { $null = Export-DfHandoverPack -ProjectRoot $prodDir -OutDir '\\fileserver\share\out' } catch { $uncErr = ($_.Exception.Message -ceq 'KB2_INVALID_PATH') }
    Assert-That $uncErr 'Export-DfHandoverPack blocks UNC OutDir fail-closed'

    $sizeErr = $false
    try { $null = Export-DfHandoverPack -ProjectRoot $prodDir -OutDir (Join-Path $fixtureRoot 'handover-tiny') -MaxFileBytes 32 } catch { $sizeErr = $_.Exception.Message.StartsWith('HANDOVER_FILE_TOO_LARGE:') }
    Assert-That $sizeErr 'Export-DfHandoverPack refuses files above MaxFileBytes'

    $fakeToken = 'ghp_' + ('aB12cD34' * 5)
    [IO.File]::WriteAllText((Join-Path $prodDir 'src/leak.ts'), "export const token = `"$fakeToken`";`n", $utf8)
    $secErr = $false
    try { $null = Export-DfHandoverPack -ProjectRoot $prodDir -OutDir (Join-Path $fixtureRoot 'handover-sec') } catch { $secErr = ($_.Exception.Message -ceq 'HANDOVER_SECRET_DETECTED:src/leak.ts') }
    Assert-That $secErr 'Export-DfHandoverPack refuses leaked token in product source'
    Remove-Item -LiteralPath (Join-Path $prodDir 'src/leak.ts') -Force

    foreach ($modTok in @(
        @{ name = 'npm'; val = ('npm_' + ('X9yZ12ab' * 4)) },
        @{ name = 'google-api'; val = ('AIza' + ('AbCdEf12345' * 3) + 'Xy') },
        @{ name = 'stripe-live'; val = ('sk_' + 'live_' + ('9876AbCd' * 3)) },
        @{ name = 'anthropic'; val = ('sk-' + 'ant-' + 'api03-' + ('AbCd1234' * 3)) }
    )) {
        [IO.File]::WriteAllText((Join-Path $prodDir 'src/modleak.ts'), "export const secret = `"$($modTok.val)`";`n", $utf8)
        $modErr = $false
        try { $null = Export-DfHandoverPack -ProjectRoot $prodDir -OutDir (Join-Path $fixtureRoot ('handover-' + $modTok.name)) } catch { $modErr = ($_.Exception.Message -ceq 'HANDOVER_SECRET_DETECTED:src/modleak.ts') }
        Assert-That $modErr ("Export-DfHandoverPack refuses leaked $($modTok.name) token")
        Remove-Item -LiteralPath (Join-Path $prodDir 'src/modleak.ts') -Force
    }

    # 5. UTF-16LE and non-UTF-8 text files must not bypass secret scanning
    [IO.File]::WriteAllText((Join-Path $prodDir 'src/leak-utf16.txt'), "TOKEN=$fakeToken`n", [Text.Encoding]::Unicode)
    $u16Err = $false
    try { $null = Export-DfHandoverPack -ProjectRoot $prodDir -OutDir (Join-Path $fixtureRoot 'handover-u16') } catch { $u16Err = ($_.Exception.Message -ceq 'HANDOVER_SECRET_DETECTED:src/leak-utf16.txt') }
    Assert-That $u16Err 'Export-DfHandoverPack blocks secret inside UTF-16LE file'
    Remove-Item -LiteralPath (Join-Path $prodDir 'src/leak-utf16.txt') -Force

    $rawPayload = [byte[]]@(0x23, 0x20, 0xE9, 0x0A) + $utf8.GetBytes("KEY=$fakeToken`n")
    [IO.File]::WriteAllBytes((Join-Path $prodDir 'src/leak-latin1.txt'), $rawPayload)
    $l1Err = $false
    try { $null = Export-DfHandoverPack -ProjectRoot $prodDir -OutDir (Join-Path $fixtureRoot 'handover-l1') } catch { $l1Err = ($_.Exception.Message -ceq 'HANDOVER_SECRET_DETECTED:src/leak-latin1.txt') }
    Assert-That $l1Err 'Export-DfHandoverPack blocks secret inside non-UTF-8 file'
    Remove-Item -LiteralPath (Join-Path $prodDir 'src/leak-latin1.txt') -Force

    # 6. T-226: 0-byte payload file, Full risk profile UAT + ReleaseNotes + RETIRED checklist + ECDSA signature + CleanRoomVerify
    Import-Module (Join-Path $repoRoot 'scripts/lib/StudioSigning.psm1') -Force
    $keyDir = Join-Path $fixtureRoot 'keys-pair'
    $kp = New-DfSigningKeyPair -OutDir $keyDir -KeyId 'handover-test'

    $fullScaff = New-DfProject `
        -ControlPlaneRoot $repoRoot `
        -Name 'acme-enterprise' `
        -Destination $projectsDir `
        -Profiles @('ts-web', 'docker-infra') `
        -RiskProfile 'Full' `
        -Tier 'C3' `
        -NdaLevel 'strict-local-only' `
        -ClientName 'Acme Enterprise'
    $fullDir = $fullScaff.targetDir
    # Inject a 0-byte payload file to verify [AllowEmptyCollection()] fix in SHA-256 and secret scan
    [IO.File]::WriteAllBytes((Join-Path $fullDir 'src/.gitkeep'), [byte[]]@())

    $uatOnly = New-DfUatScript -ProjectRoot $fullDir
    Assert-That ($uatOnly.status -ceq 'ok' -and $uatOnly.requirementCount -ge 1 -and $uatOnly.scenarioCount -ge 1 -and ($uatOnly.uatMarkdown -notmatch "`r") -and ($uatOnly.acceptanceActMarkdown -notmatch "`r") -and ($uatOnly.uatMarkdown -notmatch '[A-Za-z]:\\')) 'New-DfUatScript generates UAT script and Acceptance Act without CR or host paths'

    $relOnly = New-DfReleaseNotes -ProjectRoot $fullDir -Version '1.2.0' -CommitMessages @(
        'feat(api)!: drop legacy v1 endpoint',
        'feat(ui): add customer portal view',
        'fix(auth): enforce token expiry check',
        'security: rotate signing certificates',
        'perf: cache KB index lookup',
        'docs: update operator runbook',
        'chore: bump dependencies'
    )
    Assert-That ($relOnly.status -ceq 'ok' -and $relOnly.breakingCount -eq 1 -and $relOnly.counts.feat -eq 2 -and $relOnly.counts.fix -eq 1 -and $relOnly.counts.security -eq 1 -and $relOnly.counts.perf -eq 1 -and $relOnly.counts.docs -eq 1 -and ($relOnly.markdown -notmatch "`r")) 'New-DfReleaseNotes groups Conventional Commits accurately'

    $fullOutDir = Join-Path $fixtureRoot 'handover-full-t226'
    $fullRes = Export-DfHandoverPack `
        -ProjectRoot $fullDir `
        -OutDir $fullOutDir `
        -DeliveryMode 'SaaS' `
        -IncludeUat `
        -IncludeReleaseNotes `
        -IncludeRetiredChecklist `
        -CleanRoomVerify `
        -SigningKeyPath $kp.privateKeyPath `
        -Signer 't226-bot'

    Assert-That (
        $fullRes.status -ceq 'exported' -and
        $fullRes.deliveryMode -ceq 'SaaS' -and
        $fullRes.uatFiles.Count -eq 2 -and
        $fullRes.releaseNotesFile -ceq 'RELEASE-NOTES.md' -and
        $fullRes.retiredChecklistFile -ceq 'RETIRED-CHECKLIST.md' -and
        $null -ne $fullRes.cleanRoom -and
        $fullRes.cleanRoom.status -ceq 'pass' -and
        $fullRes.cleanRoom.signatureVerified
    ) 'Export-DfHandoverPack exports SaaS bundle with UAT, Release Notes, RETIRED checklist, ECDSA signature, and passing Clean-Room verify'

    $fullZip = Join-Path $fullOutDir $fullRes.archiveFile
    $fullDossier = [IO.File]::ReadAllText((Join-Path $fullOutDir 'HANDOVER-DOSSIER.md'), $utf8)
    Assert-That (
        $fullDossier.Contains('5-Block Handover & Gate G6 Go/No-Go Checklist') -and
        $fullDossier.Contains('Delivery Mode Matrix (CodeTransfer vs SaaS)') -and
        $fullDossier.Contains('AI-Artifacts Handover Policy') -and
        $fullDossier.Contains('Decommissioning (RETIRED) Checklist') -and
        $fullDossier.Contains('SaaS')
    ) 'HANDOVER-DOSSIER.md includes 5-block checklist, Delivery Mode matrix, AI-Artifacts policy, and RETIRED section'

    $crFull = Test-DfCleanRoomHandover -ArchivePath $fullZip -PublicKeyPath $kp.publicKeyPath -DeliveryMode 'SaaS' -RequireSbom -RequireUat -RequireRunbooks
    Assert-That ($crFull.status -ceq 'pass' -and $crFull.signatureVerified -and $crFull.hasSbom -and $crFull.hasUat -and $crFull.hasReleaseNotes -and $crFull.hasRetiredChecklist -and $crFull.verifiedFiles -eq $fullRes.fileCount) 'Test-DfCleanRoomHandover verifies 0-byte files, SBOM, UAT, Runbooks, Release Notes, RETIRED, and pinned ECDSA key'

    # 7. Clean-room negative tests: tampered SHA, forbidden leaked file, ZipSlip traversal
    $tamperedZip = Join-Path $fixtureRoot 'tampered.zip'
    Copy-Item -LiteralPath $fullZip -Destination $tamperedZip
    $tFs = [IO.File]::Open($tamperedZip, [IO.FileMode]::Open, [IO.FileAccess]::ReadWrite)
    try {
        $tZip = [IO.Compression.ZipArchive]::new($tFs, [IO.Compression.ZipArchiveMode]::Update)
        try {
            $eOld = $tZip.GetEntry('README.md')
            if ($null -ne $eOld) { $eOld.Delete() }
            $eNew = $tZip.CreateEntry('README.md')
            $swT = [IO.StreamWriter]::new($eNew.Open(), $utf8)
            $swT.Write("tampered content`n")
            $swT.Dispose()
        } finally { $tZip.Dispose() }
    } finally { $tFs.Dispose() }
    $crTamper = Test-DfCleanRoomHandover -ArchivePath $tamperedZip
    $crTamperCodes = @($crTamper.findings | ForEach-Object { $_['code'] })
    Assert-That ($crTamper.status -ceq 'fail' -and ($crTamperCodes -ccontains 'CLEANROOM_SHA_MISMATCH')) 'Test-DfCleanRoomHandover detects tampered archive payload SHA-256 mismatch'

    $leakZip = Join-Path $fixtureRoot 'leak-env.zip'
    Copy-Item -LiteralPath $fullZip -Destination $leakZip
    $lFs = [IO.File]::Open($leakZip, [IO.FileMode]::Open, [IO.FileAccess]::ReadWrite)
    try {
        $lZip = [IO.Compression.ZipArchive]::new($lFs, [IO.Compression.ZipArchiveMode]::Update)
        try {
            $eEnv = $lZip.CreateEntry('.env')
            $swE = [IO.StreamWriter]::new($eEnv.Open(), $utf8)
            $swE.Write("LOCAL_ONLY=1`n")
            $swE.Dispose()
        } finally { $lZip.Dispose() }
    } finally { $lFs.Dispose() }
    $crLeak = Test-DfCleanRoomHandover -ArchivePath $leakZip
    $crLeakCodes = @($crLeak.findings | ForEach-Object { $_['code'] })
    Assert-That ($crLeak.status -ceq 'fail' -and ($crLeakCodes -ccontains 'CLEANROOM_FORBIDDEN_FILE_LEAK')) 'Test-DfCleanRoomHandover blocks forbidden .env file leak inside archive'

    $slipZip = Join-Path $fixtureRoot 'zipslip.zip'
    $sFs = [IO.File]::Open($slipZip, [IO.FileMode]::Create, [IO.FileAccess]::ReadWrite)
    try {
        $sZip = [IO.Compression.ZipArchive]::new($sFs, [IO.Compression.ZipArchiveMode]::Create)
        try {
            $eSlip = $sZip.CreateEntry('../evil.txt')
            $swS = [IO.StreamWriter]::new($eSlip.Open(), $utf8)
            $swS.Write("escape`n")
            $swS.Dispose()
        } finally { $sZip.Dispose() }
    } finally { $sFs.Dispose() }
    $crSlip = Test-DfCleanRoomHandover -ArchivePath $slipZip
    $crSlipCodes = @($crSlip.findings | ForEach-Object { $_['code'] })
    Assert-That ($crSlip.status -ceq 'fail' -and ($crSlipCodes -ccontains 'CLEANROOM_ZIP_SLIP')) 'Test-DfCleanRoomHandover blocks ZipSlip entry paths without writing outside temp root'

    # 8. CLI end-to-end handover & -VerifyArchive
    $dfEntry = Join-Path $repoRoot 'scripts/df.ps1'
    $pwshExe = (Get-Process -Id $PID).Path
    $cliOutDir = Join-Path $fixtureRoot 'handover-cli-t226'
    $cliJson = & $pwshExe -NoLogo -NoProfile -NonInteractive -File $dfEntry handover -ProjectRoot $fullDir -OutDir $cliOutDir -DeliveryMode SaaS -IncludeUat -IncludeReleaseNotes -IncludeRetiredChecklist -CleanRoomVerify -Json | ConvertFrom-Json
    Assert-That ($LASTEXITCODE -eq 0 -and $cliJson.status -ceq 'exported' -and $cliJson.cleanRoom.status -ceq 'pass') 'df handover CLI runs end-to-end with UAT, Release Notes, RETIRED checklist, and CleanRoomVerify'

    $cliZip = Join-Path $cliOutDir $cliJson.archiveFile
    $verOk = & $pwshExe -NoLogo -NoProfile -NonInteractive -File $dfEntry handover -VerifyArchive $cliZip -RequireSbom -RequireUat -RequireRunbooks -Json | ConvertFrom-Json
    Assert-That ($LASTEXITCODE -eq 0 -and $verOk.status -ceq 'pass') 'df handover -VerifyArchive passes on valid package'

    & $pwshExe -NoLogo -NoProfile -NonInteractive -File $dfEntry handover -VerifyArchive $tamperedZip -Json *> $null
    Assert-That ($LASTEXITCODE -ne 0) 'df handover -VerifyArchive exits non-zero fail-closed on tampered archive'

    # 9. T-235: ClientContour G7 != G9 != G10 separation and Zero Unverified Delivery Claims Guard
    $ccOutDir = Join-Path $fixtureRoot 'handover-cc-t235'
    $ccRes = Export-DfHandoverPack -ProjectRoot $fullDir -OutDir $ccOutDir -ClientContour -CleanRoomVerify
    $g9Path = Join-Path $ccOutDir 'G9-RELEASE-AUTH.md'
    $g10Path = Join-Path $ccOutDir 'G10-ACCEPTANCE-ACT.md'
    $g10Text = [IO.File]::ReadAllText($g10Path, $utf8)
    Assert-That (
        $ccRes.clientContour -eq $true -and
        $ccRes.gateSeparation.distinctGates -eq $true -and
        (Test-Path -LiteralPath $g9Path -PathType Leaf) -and
        (Test-Path -LiteralPath $g10Path -PathType Leaf) -and
        $g10Text.Contains($ccRes.archiveSha256)
    ) 'Export-DfHandoverPack -ClientContour writes digest-bound G9-RELEASE-AUTH.md and G10-ACCEPTANCE-ACT.md'

    $g9Text = [IO.File]::ReadAllText($g9Path, $utf8)
    Assert-That (
        $g9Text.Contains('Authorization Status:** DRAFT_PENDING_G9_REVIEW') -and
        $g9Text.Contains('Open P0/P1 Without Signed Waiver:** UNVERIFIED_DURING_EXPORT') -and
        $g10Text.Contains('Customer Acceptance Status:** PENDING_G10_SIGNATURE') -and
        $g10Text.Contains('Zero Unverified Claims Guard:** NOT_VERIFIED_BY_EXPORT')
    ) 'Unsigned ClientContour export leaves G9 and G10 pending'

    $emptyClaimsPath = Join-Path $fixtureRoot 'claims-empty.json'
    [IO.File]::WriteAllText($emptyClaimsPath, '{}', $utf8)
    & $pwshExe -NoLogo -NoProfile -NonInteractive -File $dfEntry handover -VerifyClaims -ClaimsJsonPath $emptyClaimsPath -Json *> $null
    Assert-That ($LASTEXITCODE -ne 0) 'df handover -VerifyClaims rejects an empty claims object'

    $failedOutDir = Join-Path $fixtureRoot 'handover-cc-bad-key'
    $invalidKeyPath = Join-Path $fixtureRoot 'invalid-signing-key.pem'
    [IO.File]::WriteAllText($invalidKeyPath, 'invalid fixture key', $utf8)
    $signingFailed = $false
    try {
        $null = Export-DfHandoverPack -ProjectRoot $fullDir -OutDir $failedOutDir -ClientContour -SigningKeyPath $invalidKeyPath
    } catch {
        $signingFailed = $true
    }
    Assert-That (
        $signingFailed -and
        -not (Test-Path -LiteralPath (Join-Path $failedOutDir 'G9-RELEASE-AUTH.md')) -and
        -not (Test-Path -LiteralPath (Join-Path $failedOutDir 'G10-ACCEPTANCE-ACT.md'))
    ) 'Interrupted ClientContour export leaves no G9 or G10 documents after signing fails'

    $commit = 'abcdef1234567890abcdef1234567890abcdef12'
    $archive = Join-Path $ccOutDir $ccRes.archiveFile
    $asOfUtc = [datetimeoffset]'2026-01-02T00:00:00Z'
    $validWaiver = @{
        defectId = 'DEF-10'
        author = 'fixture-owner'
        role = 'owner'
        reason = 'Mitigated via feature flag'
        approvedAt = '2026-01-01T00:00:00Z'
        expiresAt = '2099-01-01T00:00:00Z'
        artifactSha256 = $ccRes.archiveSha256
    }
    $validClaims = @{
        schemaVersion = 2
        expectedCommitSha = $commit
        reportedCommitSha = $commit
        testedPackageSha256 = $ccRes.archiveSha256
        artifactPackageSha256 = $ccRes.archiveSha256
        requiredCheckIds = @('unit')
        checks = @(@{ id = 'unit'; status = 'pass'; commitSha = $commit })
        openDefects = @(@{ id = 'DEF-10'; severity = 'P1'; status = 'open' })
        waivers = @($validWaiver)
        g7Merged = $true
        releaseAuthorizedG9 = $true
        customerAcceptedG10 = $true
    }
    $claimsPass = Test-DfDeliveryClaimsGuard @validClaims -ArchivePath $archive -AsOfUtc $asOfUtc -ClientContour
    Assert-That ($claimsPass.status -ceq 'pass' -and $claimsPass.verified) 'VerifyClaims accepts schema 2 with a valid waiver and matching archive'

    $expiredWaiver = $validWaiver.Clone()
    $expiredWaiver.expiresAt = $asOfUtc.ToString('o')
    $foreignWaiver = $validWaiver.Clone()
    $foreignWaiver.artifactSha256 = '0' * 64
    $unauthorizedWaiver = $validWaiver.Clone()
    $unauthorizedWaiver.role = 'developer'
    $cases = @(
        @{ Name = 'missing schema'; Key = 'schemaVersion'; Value = $null; Code = 'CLAIMS_SCHEMA_VERSION' }
        @{ Name = 'string schema'; Key = 'schemaVersion'; Value = '2'; Code = 'CLAIMS_SCHEMA_VERSION' }
        @{ Name = 'unequal commit SHA'; Key = 'reportedCommitSha'; Value = ('9' * 40); Code = 'CLAIMS_COMMIT_SHA_MISMATCH' }
        @{ Name = 'malformed commit SHA'; Key = 'expectedCommitSha'; Value = "bad"; Code = 'CLAIMS_COMMIT_SHA_MISMATCH' }
        @{ Name = 'unequal package SHA'; Key = 'artifactPackageSha256'; Value = ('0' * 64); Code = 'CLAIMS_PACKAGE_SHA_MISMATCH' }
        @{ Name = 'matching but malformed package SHAs'; Overrides = @{ testedPackageSha256 = ('z' * 64); artifactPackageSha256 = ('z' * 64) }; Code = 'CLAIMS_PACKAGE_SHA_MISMATCH' }
        @{ Name = 'on-disk archive mismatch'; Overrides = @{ testedPackageSha256 = ('0' * 64); artifactPackageSha256 = ('0' * 64); waivers = @() }; Code = 'CLAIMS_ARCHIVE_SHA_MISMATCH' }
        @{ Name = 'empty required ID list'; Key = 'requiredCheckIds'; Value = @(); Code = 'CLAIMS_REQUIRED_CHECK_IDS' }
        @{ Name = 'missing required check'; Key = 'requiredCheckIds'; Value = @('unit', 'e2e'); Code = 'CLAIMS_REQUIRED_CHECK_MISSING' }
        @{ Name = 'check from another commit'; Key = 'checks'; Value = @(@{ id = 'unit'; status = 'PASS'; commitSha = ('9' * 40) }); Code = 'CLAIMS_UNVERIFIED_CHECK' }
        @{ Name = 'missing G7'; Key = 'g7Merged'; Value = $null; Code = 'CLAIMS_G10_WITHOUT_G7' }
        @{ Name = 'string G9'; Key = 'releaseAuthorizedG9'; Value = 'true'; Code = 'CLAIMS_G10_WITHOUT_G9' }
        @{ Name = 'unwaived open P1'; Key = 'waivers'; Value = @(); Code = 'CLAIMS_OPEN_P0_P1_WITHOUT_WAIVER' }
        @{ Name = 'string waiver'; Key = 'waivers'; Value = @('DEF-10'); Code = 'CLAIMS_INVALID_WAIVER' }
        @{ Name = 'expired waiver'; Key = 'waivers'; Value = @($expiredWaiver); Code = 'CLAIMS_INVALID_WAIVER' }
        @{ Name = 'waiver for another artifact'; Key = 'waivers'; Value = @($foreignWaiver); Code = 'CLAIMS_INVALID_WAIVER' }
        @{ Name = 'waiver with unauthorized role'; Key = 'waivers'; Value = @($unauthorizedWaiver); Code = 'CLAIMS_INVALID_WAIVER' }
    )
    foreach ($status in @('UNRECOGNIZED', 'NOT_COVERED', 'PENDING', 'SKIPPED', '', $null)) {
        $cases += @{ Name = "required check with status '$status'"; Key = 'checks'; Value = @(@{ id = 'unit'; status = $status; commitSha = $commit; required = $false }); Code = 'CLAIMS_UNVERIFIED_CHECK' }
    }
    foreach ($case in $cases) {
        $argsForCase = $validClaims.Clone()
        if ($case.ContainsKey('Overrides')) {
            foreach ($key in $case.Overrides.Keys) { $argsForCase[$key] = $case.Overrides[$key] }
        } else {
            $argsForCase[$case.Key] = $case.Value
        }
        $result = Test-DfDeliveryClaimsGuard @argsForCase -ArchivePath $archive -AsOfUtc $asOfUtc -ClientContour
        Assert-That (
            $result.status -ceq 'fail' -and -not $result.verified -and $case.Code -cin $result.findings.code
        ) "VerifyClaims rejects $($case.Name)"
    }

    $claimsJsonPath = Join-Path $fixtureRoot 'claims.json'
    [IO.File]::WriteAllText($claimsJsonPath, ($validClaims | ConvertTo-Json -Depth 5), $utf8)
    $verifiedClaims = & $pwshExe -NoLogo -NoProfile -NonInteractive -File $dfEntry handover -VerifyClaims -ClaimsJsonPath $claimsJsonPath -ArchivePath $archive -Json | ConvertFrom-Json
    Assert-That ($LASTEXITCODE -eq 0 -and $verifiedClaims.verified) 'df handover -VerifyClaims CLI accepts schema 2 and verifies ArchivePath'
    $wrongArchive = Join-Path $fullOutDir $fullRes.archiveFile
    & $pwshExe -NoLogo -NoProfile -NonInteractive -File $dfEntry handover -VerifyClaims -ClaimsJsonPath $claimsJsonPath -ArchivePath $wrongArchive -Json *> $null
    Assert-That ($LASTEXITCODE -ne 0) 'df handover -VerifyClaims CLI rejects a different archive'

} finally {
    Remove-GitFixtureTempDirectory $fixtureRoot
}
