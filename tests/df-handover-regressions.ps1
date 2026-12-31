#Requires -Version 7.6
param([string]$TempRoot)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem

. (Join-Path $PSScriptRoot 'git-fixture-temp.ps1')
$repoRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
Import-Module (Join-Path $repoRoot 'scripts/lib/ProjectFactory.psm1') -Force
Import-Module (Join-Path $repoRoot 'scripts/lib/ProjectHandover.psm1') -Force

function Assert-That([bool]$Condition, [string]$Name) {
    if (-not $Condition) { throw "FAIL: $Name" }
    Write-Host "PASS: $Name"
}

function Invoke-TestCleanGit {
    param(
        [Parameter(Mandatory)][string]$Dir,
        [Parameter(Mandatory)][string[]]$Args,
        [string]$StdInText
    )
    $gitExe = (Get-Command git -CommandType Application | Select-Object -First 1).Source
    $enc = [Text.UTF8Encoding]::new($false, $true)
    $psi = [Diagnostics.ProcessStartInfo]::new($gitExe)
    $psi.UseShellExecute = $false
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    if ($null -ne $StdInText) { $psi.RedirectStandardInput = $true }
    $psi.StandardOutputEncoding = $enc
    $psi.StandardErrorEncoding = $enc
    foreach ($k in @($psi.Environment.Keys)) {
        if ($k.StartsWith('GIT_', [StringComparison]::OrdinalIgnoreCase)) { $null = $psi.Environment.Remove($k) }
    }
    $psi.ArgumentList.Add('-C')
    $psi.ArgumentList.Add($Dir)
    foreach ($a in $Args) { $psi.ArgumentList.Add($a) }
    $proc = [Diagnostics.Process]::Start($psi)
    try {
        if ($null -ne $StdInText) {
            $proc.StandardInput.Write($StdInText)
            $proc.StandardInput.Close()
        }
        $outTask = $proc.StandardOutput.ReadToEndAsync()
        $errTask = $proc.StandardError.ReadToEndAsync()
        if (-not $proc.WaitForExit(30000)) { try { $proc.Kill($true) } catch { $null = $_.Exception.Message }; throw 'GIT_TEST_TIMEOUT' }
        $out = $outTask.GetAwaiter().GetResult()
        $err = $errTask.GetAwaiter().GetResult()
        if ($proc.ExitCode -ne 0) { throw "GIT_TEST_FAILED ($($Args -join ' ')): $err" }
        return $out.Trim()
    } finally {
        $proc.Dispose()
    }
}

$utf8 = [Text.UTF8Encoding]::new($false, $true)
$baseTemp = if (-not [string]::IsNullOrWhiteSpace($TempRoot)) {
    if (-not [IO.Directory]::Exists($TempRoot)) { [void][IO.Directory]::CreateDirectory($TempRoot) }
    (Resolve-Path -LiteralPath $TempRoot).Path
} else {
    [IO.Path]::GetTempPath()
}
$fixtureRoot = Join-Path $baseTemp ('df-handover-' + [guid]::NewGuid().ToString('N'))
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

    # R-030: a plain folder can be archived without claiming a Git release.
    $snapshotRoot = Join-Path $fixtureRoot 'plain-docs'
    $snapshotOut = Join-Path $fixtureRoot 'plain-export'
    [void][IO.Directory]::CreateDirectory($snapshotRoot)
    [IO.File]::WriteAllText((Join-Path $snapshotRoot 'README.md'), '# Sample documentation', $utf8)
    $snapshotDry = Export-DfHandoverPack -ProjectRoot $snapshotRoot -OutDir $snapshotOut -DryRun
    $snapshot = Export-DfHandoverPack -ProjectRoot $snapshotRoot -OutDir $snapshotOut
    $snapshotManifest = [IO.File]::ReadAllText((Join-Path $snapshotOut 'HANDOVER-MANIFEST.json'), $utf8) | ConvertFrom-Json
    $snapshotDossier = [IO.File]::ReadAllText((Join-Path $snapshotOut 'HANDOVER-DOSSIER.md'), $utf8)
    $expectedNotice = 'File snapshot only: no verified Git commit. Not a release.'
    foreach ($report in @($snapshotDry, $snapshot, $snapshotManifest)) {
        Assert-That (
            $report.sourceMode -ceq 'filesystem' -and $null -eq $report.commitSha -and -not $report.trackedOnly -and
            $report.sourceNotice -ceq $expectedNotice -and $report.fileCount -eq 1 -and $report.files[0].path -ceq 'README.md'
        ) 'R-030: local archive discloses its unversioned source and preserves the file selection'
    }
    Assert-That ($snapshotDossier.Contains($expectedNotice)) 'R-030: handover dossier distinguishes a snapshot from a release'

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
    try { $null = Export-DfHandoverPack -ProjectRoot $prodDir -OutDir (Join-Path $fixtureRoot 'handover-sec') -AllowUntracked } catch { $secErr = ($_.Exception.Message -ceq 'HANDOVER_SECRET_DETECTED:src/leak.ts') }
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
        try { $null = Export-DfHandoverPack -ProjectRoot $prodDir -OutDir (Join-Path $fixtureRoot ('handover-' + $modTok.name)) -AllowUntracked } catch { $modErr = ($_.Exception.Message -ceq 'HANDOVER_SECRET_DETECTED:src/modleak.ts') }
        Assert-That $modErr ("Export-DfHandoverPack refuses leaked $($modTok.name) token")
        Remove-Item -LiteralPath (Join-Path $prodDir 'src/modleak.ts') -Force
    }

    # 5. UTF-16LE and non-UTF-8 text files must not bypass secret scanning
    [IO.File]::WriteAllText((Join-Path $prodDir 'src/leak-utf16.txt'), "TOKEN=$fakeToken`n", [Text.Encoding]::Unicode)
    $u16Err = $false
    try { $null = Export-DfHandoverPack -ProjectRoot $prodDir -OutDir (Join-Path $fixtureRoot 'handover-u16') -AllowUntracked } catch { $u16Err = ($_.Exception.Message -ceq 'HANDOVER_SECRET_DETECTED:src/leak-utf16.txt') }
    Assert-That $u16Err 'Export-DfHandoverPack blocks secret inside UTF-16LE file'
    Remove-Item -LiteralPath (Join-Path $prodDir 'src/leak-utf16.txt') -Force

    $rawPayload = [byte[]]@(0x23, 0x20, 0xE9, 0x0A) + $utf8.GetBytes("KEY=$fakeToken`n")
    [IO.File]::WriteAllBytes((Join-Path $prodDir 'src/leak-latin1.txt'), $rawPayload)
    $l1Err = $false
    try { $null = Export-DfHandoverPack -ProjectRoot $prodDir -OutDir (Join-Path $fixtureRoot 'handover-l1') -AllowUntracked } catch { $l1Err = ($_.Exception.Message -ceq 'HANDOVER_SECRET_DETECTED:src/leak-latin1.txt') }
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

    # 10. T-246 / DF-07: Clean-room Git-tree export ignores dirty untracked and uncommitted disk edits
    $gitCleanProj = (New-DfProject -ControlPlaneRoot $repoRoot -Name 'git-cleanroom' -Destination $projectsDir -Profiles @('ts-web', 'docker-infra') -Tier 'C2' -NdaLevel 'public').targetDir
    $headSha = Invoke-TestCleanGit -Dir $gitCleanProj -Args @('rev-parse', 'HEAD')
    [IO.File]::WriteAllText((Join-Path $gitCleanProj 'untracked-dirty.txt'), "dirty untracked payload`n", $utf8)
    $origReadme = [IO.File]::ReadAllText((Join-Path $gitCleanProj 'README.md'), $utf8)
    [IO.File]::WriteAllText((Join-Path $gitCleanProj 'README.md'), "# DIRTY UNCOMMITTED EDIT`n", $utf8)

    $gitOutDir = Join-Path $fixtureRoot 'handover-git-clean'
    $gitRes = Export-DfHandoverPack -ProjectRoot $gitCleanProj -OutDir $gitOutDir -CommitSha $headSha -CleanRoomVerify
    $gitUnzip = Join-Path $fixtureRoot 'unzipped-git-clean'
    [IO.Compression.ZipFile]::ExtractToDirectory((Join-Path $gitOutDir $gitRes.archiveFile), $gitUnzip, [Text.UTF8Encoding]::new($false))
    $packedReadme = [IO.File]::ReadAllText((Join-Path $gitUnzip 'README.md'), $utf8)
    Assert-That (
        $gitRes.sourceMode -ceq 'git-tree' -and
        $gitRes.trackedOnly -eq $true -and
        $gitRes.commitSha -ceq $headSha -and
        -not (Test-Path -LiteralPath (Join-Path $gitUnzip 'untracked-dirty.txt')) -and
        $packedReadme -ceq $origReadme
    ) 'DF-07: Export-DfHandoverPack exports strictly from Git commit tree without untracked or dirty uncommitted edits'

    $badShaErr = $false
    try { $null = Export-DfHandoverPack -ProjectRoot $gitCleanProj -OutDir (Join-Path $fixtureRoot 'handover-badsha') -CommitSha ('0' * 40) } catch { $badShaErr = ($_.Exception.Message -ceq 'HANDOVER_INVALID_COMMIT_SHA') }
    Assert-That $badShaErr 'DF-07: Export-DfHandoverPack rejects invalid CommitSha fail-closed'

    $nonGitDir = Join-Path $fixtureRoot 'non-git-fixture'
    [void][IO.Directory]::CreateDirectory((Join-Path $nonGitDir 'docs'))
    [void][IO.Directory]::CreateDirectory((Join-Path $nonGitDir 'runbooks'))
    [void][IO.Directory]::CreateDirectory((Join-Path $nonGitDir 'node_modules/giant'))
    [IO.File]::WriteAllText((Join-Path $nonGitDir 'README.md'), "# Non-Git Fixture`n", $utf8)
    [IO.File]::WriteAllText((Join-Path $nonGitDir 'docs/guide.md'), "# Guide`n", $utf8)
    [IO.File]::WriteAllText((Join-Path $nonGitDir 'runbooks/deploy.md'), "# Deploy`n", $utf8)
    [IO.File]::WriteAllText((Join-Path $nonGitDir 'node_modules/giant/secret-leak.js'), "const k = `"$fakeToken`";`n", $utf8)
    [IO.File]::WriteAllBytes((Join-Path $nonGitDir 'docs/.gitkeep'), [byte[]]@())

    $trackedReqErr = $false
    try { $null = Export-DfHandoverPack -ProjectRoot $nonGitDir -OutDir (Join-Path $fixtureRoot 'handover-nongit-tracked') -TrackedOnly } catch { $trackedReqErr = ($_.Exception.Message -ceq 'HANDOVER_GIT_REPO_REQUIRED') }
    Assert-That $trackedReqErr 'DF-07: Export-DfHandoverPack -TrackedOnly fails closed on non-Git directory'

    $allowOutDir = Join-Path $fixtureRoot 'handover-allowlist'
    $allowRes = Export-DfHandoverPack -ProjectRoot $nonGitDir -OutDir $allowOutDir -SkipSbom -Allowlist @('README.md', 'docs/.gitkeep')
    Assert-That (
        $allowRes.fileCount -eq 2 -and
        ($allowRes.files.path -ccontains 'README.md') -and
        ($allowRes.files.path -ccontains 'docs/.gitkeep') -and
        -not ($allowRes.files.path -ccontains 'docs/guide.md')
    ) 'DF-07: Export-DfHandoverPack -Allowlist exports only explicit allowlisted files and handles 0-byte files'

    # 11. DF-10: Excluded directory pruning (node_modules with huge/secret file is skipped before reading) & streaming Get-HandoverFileSha256Hex
    $prunedOutDir = Join-Path $fixtureRoot 'handover-pruned'
    $prunedRes = Export-DfHandoverPack -ProjectRoot $nonGitDir -OutDir $prunedOutDir -SkipSbom -MaxFileBytes 64 -CleanRoomVerify
    $manualZipSha = Get-HandoverFileSha256Hex -FilePath (Join-Path $prunedOutDir $prunedRes.archiveFile)
    Assert-That ($prunedRes.status -ceq 'exported' -and $prunedRes.archiveSha256 -ceq $manualZipSha) 'DF-10: Export-DfHandoverPack prunes excluded directories before reading and computes streaming SHA-256'

    # 12. DF-08: SaaS vs CodeTransfer contracts
    $saasUnzip = Join-Path $fixtureRoot 'unzipped-saas-df08'
    [IO.Compression.ZipFile]::ExtractToDirectory($fullZip, $saasUnzip, [Text.UTF8Encoding]::new($false))
    Assert-That (
        -not (Test-Path -LiteralPath (Join-Path $saasUnzip 'src/index.ts')) -and
        -not (Test-Path -LiteralPath (Join-Path $saasUnzip 'tests/index.test.ts')) -and
        (Test-Path -LiteralPath (Join-Path $saasUnzip 'runbooks/deploy.md')) -and
        (Test-Path -LiteralPath (Join-Path $saasUnzip 'sbom.cdx.json'))
    ) 'DF-08: DeliveryMode=SaaS excludes source code while keeping runbooks, specs, descriptors, and SBOM'

    $codeZip = Join-Path $outDir $expRes.archiveFile
    $crSaasFail = Test-DfCleanRoomHandover -ArchivePath $codeZip -DeliveryMode 'SaaS'
    $crSaasFailCodes = @($crSaasFail.findings | ForEach-Object { $_['code'] })
    Assert-That ($crSaasFail.status -ceq 'fail' -and ($crSaasFailCodes -ccontains 'CLEANROOM_SAAS_SOURCE_LEAK')) 'DF-08: Test-DfCleanRoomHandover rejects CodeTransfer archive in SaaS mode with CLEANROOM_SAAS_SOURCE_LEAK'

    # 13. DF-09 & DF-12: Four separated verification states and pinned key verification in Test-DfCleanRoomHandover
    Assert-That (
        $crFull.archiveIntact -eq $true -and
        $crFull.signatureVerified -eq $true -and
        $crFull.deployed -eq $false -and
        $crFull.uatPassed -eq $false -and
        $crFull.archiveIntegrity -ceq 'VERIFIED' -and
        $crFull.signatureTrust -ceq 'PINNED_TRUSTED' -and
        $crFull.cleanRoomDeploy -ceq 'NOT_RUN' -and
        $crFull.uatScenarios -ceq 'NOT_RUN'
    ) 'DF-09: Test-DfCleanRoomHandover reports 4 separated verification states (pinned signature, deployed=false, uatPassed=false)'

    $crUnpinned = Test-DfCleanRoomHandover -ArchivePath $fullZip -DeliveryMode 'SaaS'
    Assert-That (
        $crUnpinned.status -ceq 'pass' -and
        $crUnpinned.signatureVerified -eq $true -and
        $crUnpinned.signatureTrust -ceq 'CRYPTO_VALID_UNPINNED' -and
        $crUnpinned.deployed -eq $false -and
        $crUnpinned.uatPassed -eq $false
    ) 'DF-09/DF-12: Unpinned signature check marks signatureTrust=CRYPTO_VALID_UNPINNED'

    $crRequirePinFail = Test-DfCleanRoomHandover -ArchivePath $fullZip -DeliveryMode 'SaaS' -RequirePinnedKey
    Assert-That (
        $crRequirePinFail.status -ceq 'fail' -and
        $crRequirePinFail.signatureVerified -eq $false -and
        $crRequirePinFail.signatureTrust -ceq 'FAIL'
    ) 'DF-12: Test-DfCleanRoomHandover -RequirePinnedKey fails closed without ExpectedPublicKeyPath or ExpectedKeyFingerprint'

    $crFpOk = Test-DfCleanRoomHandover -ArchivePath $fullZip -DeliveryMode 'SaaS' -ExpectedKeyFingerprint $kp.keyFingerprintSha256 -RequirePinnedKey
    Assert-That ($crFpOk.status -ceq 'pass' -and $crFpOk.signatureTrust -ceq 'PINNED_TRUSTED') 'DF-12: Test-DfCleanRoomHandover accepts matching ExpectedKeyFingerprint'

    $crFpBad = Test-DfCleanRoomHandover -ArchivePath $fullZip -DeliveryMode 'SaaS' -ExpectedKeyFingerprint ('f' * 64)
    Assert-That ($crFpBad.status -ceq 'fail' -and $crFpBad.signatureTrust -ceq 'FAIL') 'DF-12: Test-DfCleanRoomHandover rejects mismatched ExpectedKeyFingerprint'

    $crUnsigned = Test-DfCleanRoomHandover -ArchivePath $codeZip -DeliveryMode 'CodeTransfer'
    Assert-That (
        $crUnsigned.status -ceq 'pass' -and
        $crUnsigned.archiveIntact -eq $true -and
        $crUnsigned.signatureVerified -eq $false -and
        $crUnsigned.signatureTrust -ceq 'UNSIGNED' -and
        $crUnsigned.deployed -eq $false -and
        $crUnsigned.uatPassed -eq $false
    ) 'DF-09: Unsigned valid archive reports archiveIntact=true, signatureTrust=UNSIGNED, deployed=false, uatPassed=false'

    # 14. DF-10 & A03-06: Zip-bomb limits in Test-DfCleanRoomHandover
    $crMaxEntries = Test-DfCleanRoomHandover -ArchivePath $codeZip -MaxEntries 2
    Assert-That ($crMaxEntries.status -ceq 'fail' -and (@($crMaxEntries.findings | ForEach-Object { $_['code'] }) -ccontains 'CLEANROOM_ZIP_BOMB')) 'DF-10: Test-DfCleanRoomHandover enforces MaxEntries limit'

    $crMaxEntryBytes = Test-DfCleanRoomHandover -ArchivePath $codeZip -MaxEntryBytes 64
    Assert-That ($crMaxEntryBytes.status -ceq 'fail' -and (@($crMaxEntryBytes.findings | ForEach-Object { $_['code'] }) -ccontains 'CLEANROOM_ZIP_BOMB')) 'DF-10: Test-DfCleanRoomHandover enforces MaxEntryBytes limit'

    $crMaxTotal = Test-DfCleanRoomHandover -ArchivePath $codeZip -MaxTotalUncompressedBytes 512
    Assert-That ($crMaxTotal.status -ceq 'fail' -and (@($crMaxTotal.findings | ForEach-Object { $_['code'] }) -ccontains 'CLEANROOM_ZIP_BOMB')) 'DF-10: Test-DfCleanRoomHandover enforces MaxTotalUncompressedBytes limit'

    $bombZip = Join-Path $fixtureRoot 'zip-bomb.zip'
    $bFs = [IO.File]::Open($bombZip, [IO.FileMode]::Create, [IO.FileAccess]::ReadWrite)
    try {
        $bZip = [IO.Compression.ZipArchive]::new($bFs, [IO.Compression.ZipArchiveMode]::Create)
        try {
            $eBomb = $bZip.CreateEntry('README.md', [IO.Compression.CompressionLevel]::SmallestSize)
            $bs = $eBomb.Open()
            try {
                $zeros = [byte[]]::new(1048576)
                $bs.Write($zeros, 0, $zeros.Length)
            } finally { $bs.Dispose() }
        } finally { $bZip.Dispose() }
    } finally { $bFs.Dispose() }
    $crBomb = Test-DfCleanRoomHandover -ArchivePath $bombZip
    Assert-That ($crBomb.status -ceq 'fail' -and (@($crBomb.findings | ForEach-Object { $_['code'] }) -ccontains 'CLEANROOM_ZIP_BOMB')) 'A03-06: Test-DfCleanRoomHandover rejects high-compression-ratio zip-bomb before full extraction'

    # 15. DF-11: Staging publish leaves zero partial artifacts in OutDir when export/verify fails
    Assert-That (-not (Test-Path -LiteralPath $failedOutDir)) 'DF-11: Failed signing export via staging leaves OutDir absent with zero partial files'

    $crFailSrc = Join-Path $fixtureRoot 'cr-fail-src'
    [void][IO.Directory]::CreateDirectory((Join-Path $crFailSrc 'spec'))
    $syntheticDriveLeak = 'C' + ':\local\host\path'
    [IO.File]::WriteAllText((Join-Path $crFailSrc 'spec/spec.md'), "### FR-001 — MUST NOT leak $syntheticDriveLeak into UAT.`n", $utf8)
    [IO.File]::WriteAllText((Join-Path $crFailSrc 'README.md'), "# CR Fail Fixture`n", $utf8)
    $crFailOut = Join-Path $fixtureRoot 'handover-cr-fail-out'
    $crExportFailed = $false
    try {
        $null = Export-DfHandoverPack -ProjectRoot $crFailSrc -OutDir $crFailOut -SkipSbom -IncludeUat -CleanRoomVerify
    } catch {
        $crExportFailed = ($_.Exception.Message -ceq 'HANDOVER_CLEANROOM_FAILED')
    }
    Assert-That ($crExportFailed -and -not (Test-Path -LiteralPath $crFailOut)) 'DF-11: Failed CleanRoomVerify via staging leaves OutDir clean with zero partial artifacts'

    # 16. T-246 Review P1/P2 regressions
    # 16a. P1: DeliveryMode='saas' lowercase normalization
    $saasLowerOut = Join-Path $fixtureRoot 'handover-saas-lower'
    $saasLowerRes = Export-DfHandoverPack -ProjectRoot $fullDir -OutDir $saasLowerOut -DeliveryMode 'saas' -SkipSbom -CleanRoomVerify
    $saasLowerZip = Join-Path $saasLowerOut $saasLowerRes.archiveFile
    $crSaasLowerPass = Test-DfCleanRoomHandover -ArchivePath $saasLowerZip -DeliveryMode 'saas'
    $crSaasLowerLeak = Test-DfCleanRoomHandover -ArchivePath $codeZip -DeliveryMode 'saas'
    Assert-That (
        $saasLowerRes.deliveryMode -ceq 'SaaS' -and
        $crSaasLowerPass.status -ceq 'pass' -and
        $crSaasLowerPass.deliveryMode -ceq 'SaaS' -and
        $crSaasLowerLeak.status -ceq 'fail' -and
        (@($crSaasLowerLeak.findings | ForEach-Object { $_['code'] }) -ccontains 'CLEANROOM_SAAS_SOURCE_LEAK')
    ) 'Review P1 (DF-08): DeliveryMode="saas" normalizes to SaaS in both Export-DfHandoverPack and Test-DfCleanRoomHandover'

    # 16b. P1: Consistent Git commit snapshot for .etalon.json, SBOM, UAT, SOW, mise.toml, and ReleaseNotes; unborn Git repo fails closed
    $snapRepo = Join-Path $fixtureRoot 'git-snapshot-consistency'
    [void][IO.Directory]::CreateDirectory((Join-Path $snapRepo 'spec'))
    [void][IO.Directory]::CreateDirectory((Join-Path $snapRepo 'src'))
    [IO.File]::WriteAllText((Join-Path $snapRepo '.etalon.json'), '{"schemaVersion":1,"name":"snap-clean","projectId":"22222222-2222-4222-8222-222222222222","tier":"C2","ndaLevel":"public","profiles":["ts-web"]}' + "`n", $utf8)
    [IO.File]::WriteAllText((Join-Path $snapRepo '.npmrc'), "min-release-age=7`nsave-exact=true`n", $utf8)
    [IO.File]::WriteAllText((Join-Path $snapRepo 'package-lock.json'), '{"name":"snap-clean","lockfileVersion":3,"packages":{"":{"dependencies":{"clean-pkg":"1.0.0"}},"node_modules/clean-pkg":{"version":"1.0.0","license":"MIT"}}}' + "`n", $utf8)
    [IO.File]::WriteAllText((Join-Path $snapRepo 'package.json'), '{"name":"snap-clean","version":"1.0.0","dependencies":{"clean-pkg":"1.0.0"}}' + "`n", $utf8)
    [IO.File]::WriteAllText((Join-Path $snapRepo 'spec/spec.md'), "- FR-001 Clean committed requirement.`n", $utf8)
    [IO.File]::WriteAllText((Join-Path $snapRepo 'src/index.ts'), "export const v = 1;`n", $utf8)
    [IO.File]::WriteAllText((Join-Path $snapRepo 'README.md'), "# Clean Snap`n", $utf8)
    $null = Invoke-TestCleanGit -Dir $snapRepo -Args @('init', '--initial-branch=main')
    $null = Invoke-TestCleanGit -Dir $snapRepo -Args @('config', 'user.name', 'snap-tester')
    $null = Invoke-TestCleanGit -Dir $snapRepo -Args @('config', 'user.email', 'snap@studio.invalid')
    $null = Invoke-TestCleanGit -Dir $snapRepo -Args @('add', '.')
    $null = Invoke-TestCleanGit -Dir $snapRepo -Args @('commit', '-m', 'feat(core): clean v1 baseline')
    $snapSha1 = Invoke-TestCleanGit -Dir $snapRepo -Args @('rev-parse', 'HEAD')

    # Add a newer commit on HEAD so CommitSha=$snapSha1 must ignore it in ReleaseNotes too
    [IO.File]::WriteAllText((Join-Path $snapRepo 'README.md'), "# Clean Snap v2`n", $utf8)
    $null = Invoke-TestCleanGit -Dir $snapRepo -Args @('add', 'README.md')
    $null = Invoke-TestCleanGit -Dir $snapRepo -Args @('commit', '-m', 'feat(future): post-release head commit')

    # Inject dirty uncommitted edits on disk (must NOT appear in snapshot export for $snapSha1)
    [void][IO.Directory]::CreateDirectory((Join-Path $snapRepo 'client'))
    [IO.File]::WriteAllText((Join-Path $snapRepo 'client/SOW.md'), "# Dirty Untracked SOW`n", $utf8)
    [IO.File]::WriteAllText((Join-Path $snapRepo 'mise.toml'), "[tools]`nnode = '22.0.0'`n", $utf8)
    [IO.File]::WriteAllText((Join-Path $snapRepo '.etalon.json'), '{"schemaVersion":1,"name":"DIRTY-NAME","projectId":"22222222-2222-4222-8222-222222222222","tier":"C3","ndaLevel":"strict-local-only","profiles":["ts-web"]}' + "`n", $utf8)
    [IO.File]::WriteAllText((Join-Path $snapRepo 'package.json'), '{"name":"snap-clean","version":"1.0.0","dependencies":{"dirty-evil-pkg":"9.9.9"}}' + "`n", $utf8)
    [IO.File]::WriteAllText((Join-Path $snapRepo 'spec/spec.md'), "- FR-001 Clean committed requirement.`n- FR-999 Dirty uncommitted requirement.`n", $utf8)

    $snapOut = Join-Path $fixtureRoot 'handover-snap-consistency'
    $snapshotTemp = Join-Path $fixtureRoot 'snapshot-temp'
    [IO.Directory]::CreateDirectory($snapshotTemp) | Out-Null
    $savedTemp = $env:TEMP
    $savedTmp = $env:TMP
    try {
        $env:TEMP = $snapshotTemp
        $env:TMP = $snapshotTemp
        $snapRes = Export-DfHandoverPack -ProjectRoot $snapRepo -OutDir $snapOut -CommitSha $snapSha1 -IncludeUat -IncludeReleaseNotes -CleanRoomVerify
    } finally {
        $env:TEMP = $savedTemp
        $env:TMP = $savedTmp
    }
    Assert-That (@(Get-ChildItem -LiteralPath $snapshotTemp -Force).Count -eq 0) 'Handover removes both the Git snapshot and verification extraction from its temporary root'
    $snapSbomText = [IO.File]::ReadAllText((Join-Path $snapOut 'sbom.cdx.json'), $utf8)
    $snapUatText = [IO.File]::ReadAllText((Join-Path $snapOut 'UAT-SCRIPT.md'), $utf8)
    $snapRelText = [IO.File]::ReadAllText((Join-Path $snapOut 'RELEASE-NOTES.md'), $utf8)
    $snapDossierText = [IO.File]::ReadAllText((Join-Path $snapOut 'HANDOVER-DOSSIER.md'), $utf8)
    Assert-That (
        $snapRes.projectName -ceq 'snap-clean' -and
        $snapRes.clientContour -eq $false -and
        -not (Test-Path -LiteralPath (Join-Path $snapOut 'G9-RELEASE-AUTH.md')) -and
        $snapDossierText.Contains('mise.toml Present:** False') -and
        $snapSbomText.Contains('clean-pkg') -and
        -not $snapSbomText.Contains('dirty-evil-pkg') -and
        -not $snapUatText.Contains('FR-999') -and
        -not $snapRelText.Contains('post-release head commit') -and
        $snapRelText.Contains('clean v1 baseline')
    ) 'Review P1 (DF-07): CommitSha snapshot isolates .etalon.json, SOW, mise.toml, SBOM, UAT, and ReleaseNotes from dirty worktree and newer HEAD'

    $unbornRepo = Join-Path $fixtureRoot 'git-unborn-repo'
    [void][IO.Directory]::CreateDirectory($unbornRepo)
    $null = Invoke-TestCleanGit -Dir $unbornRepo -Args @('init', '--initial-branch=main')
    [IO.File]::WriteAllText((Join-Path $unbornRepo 'README.md'), "# Unborn`n", $utf8)
    $unbornErr = $false
    try { $null = Export-DfHandoverPack -ProjectRoot $unbornRepo -OutDir (Join-Path $fixtureRoot 'handover-unborn-fail') -SkipSbom } catch { $unbornErr = ($_.Exception.Message -ceq 'HANDOVER_GIT_COMMIT_REQUIRED') }
    Assert-That $unbornErr 'Review P1 (DF-07): Unborn Git repo without AllowUntracked fails closed with HANDOVER_GIT_COMMIT_REQUIRED'

    # 16c. P1: Pre-existing empty OutDir must be preserved (not deleted) if staging publish aborts
    $preEmptyOut = Join-Path $fixtureRoot 'handover-preexisting-empty'
    [void][IO.Directory]::CreateDirectory($preEmptyOut)
    $preFailCaught = $false
    try {
        $null = Export-DfHandoverPack -ProjectRoot $fullDir -OutDir $preEmptyOut -SigningKeyPath $invalidKeyPath
    } catch {
        $preFailCaught = $true
    }
    $preDirChildren = @(Get-ChildItem -LiteralPath $preEmptyOut -Force)
    Assert-That ($preFailCaught -and (Test-Path -LiteralPath $preEmptyOut -PathType Container) -and $preDirChildren.Count -eq 0) 'Review P1 (DF-11): Pre-existing empty OutDir remains intact and empty after failed export'

    # 16d. P1: Signed export WITHOUT CleanRoomVerify must NOT claim signatureVerified=true or signatureTrust=PINNED_TRUSTED
    $signedUnverOut = Join-Path $fixtureRoot 'handover-signed-unverified'
    $signedUnverRes = Export-DfHandoverPack -ProjectRoot $fullDir -OutDir $signedUnverOut -SigningKeyPath $kp.privateKeyPath -Signer 'unverified-bot'
    $signedUnverManifest = [IO.File]::ReadAllText((Join-Path $signedUnverOut 'HANDOVER-MANIFEST.json'), $utf8) | ConvertFrom-Json
    Assert-That (
        $signedUnverRes.signed -eq $true -and
        $signedUnverRes.verificationStates.signed -eq $true -and
        $signedUnverRes.verificationStates.signatureVerified -eq $false -and
        $signedUnverRes.verificationStates.signatureTrust -ceq 'SIGNED_UNVERIFIED' -and
        $signedUnverManifest.verificationStates.signatureTrust -ceq 'SIGNED_UNVERIFIED' -and
        $signedUnverManifest.verificationStates.signatureVerified -eq $false
    ) 'Review P1 (DF-09/DF-12): Signed export without verification reports signed=true, signatureVerified=false, signatureTrust=SIGNED_UNVERIFIED'

    # 16e. P2: Pre-parse EOCD MaxEntries rejection on synthetic many-entry ZIP before ZipFile entry enumeration
    $manyZip = Join-Path $fixtureRoot 'many-entries.zip'
    $mFs = [IO.File]::Open($manyZip, [IO.FileMode]::Create, [IO.FileAccess]::ReadWrite)
    try {
        $mZip = [IO.Compression.ZipArchive]::new($mFs, [IO.Compression.ZipArchiveMode]::Create)
        try {
            for ($idx = 1; $idx -le 25; $idx++) {
                $me = $mZip.CreateEntry("docs/f-$idx.txt")
                $ms = $me.Open()
                $bTxt = $utf8.GetBytes("ok`n")
                $ms.Write($bTxt, 0, $bTxt.Length)
                $ms.Dispose()
            }
        } finally { $mZip.Dispose() }
    } finally { $mFs.Dispose() }
    $crEocd = Test-DfCleanRoomHandover -ArchivePath $manyZip -MaxEntries 10
    $eocdFinding = @($crEocd.findings | Where-Object { $_['code'] -ceq 'CLEANROOM_ZIP_BOMB' } | Select-Object -First 1)
    Assert-That ($crEocd.status -ceq 'fail' -and $eocdFinding.Count -eq 1 -and ([string]$eocdFinding[0]['message']).Contains('EOCD')) 'Review P2 (DF-10/A03-06): EOCD pre-parse rejects many-entry ZIP before ZipFile entry allocation'

    # 16f. P2: Root-level source extensions (.fs, .swift, .vue) excluded/blocked in SaaS mode
    $rootSrcProj = Join-Path $fixtureRoot 'saas-root-src-proj'
    [void][IO.Directory]::CreateDirectory((Join-Path $rootSrcProj 'runbooks'))
    [IO.File]::WriteAllText((Join-Path $rootSrcProj 'README.md'), "# Root Src Test`n", $utf8)
    [IO.File]::WriteAllText((Join-Path $rootSrcProj 'runbooks/deploy.md'), "# Deploy`n", $utf8)
    [IO.File]::WriteAllText((Join-Path $rootSrcProj 'Program.fs'), "printfn `"hello`"`n", $utf8)
    [IO.File]::WriteAllText((Join-Path $rootSrcProj 'main.swift'), "print(`"hello`")`n", $utf8)
    [IO.File]::WriteAllText((Join-Path $rootSrcProj 'index.vue'), "<template><div/></template>`n", $utf8)
    $rootSaasOut = Join-Path $fixtureRoot 'handover-root-saas'
    $rootSaasRes = Export-DfHandoverPack -ProjectRoot $rootSrcProj -OutDir $rootSaasOut -DeliveryMode 'saas' -SkipSbom -CleanRoomVerify
    $rootCodeOut = Join-Path $fixtureRoot 'handover-root-code'
    $rootCodeRes = Export-DfHandoverPack -ProjectRoot $rootSrcProj -OutDir $rootCodeOut -DeliveryMode 'CodeTransfer' -SkipSbom
    $crRootSaasLeak = Test-DfCleanRoomHandover -ArchivePath (Join-Path $rootCodeOut $rootCodeRes.archiveFile) -DeliveryMode 'saas'
    $rootLeakTargets = @($crRootSaasLeak.findings | Where-Object { $_['code'] -ceq 'CLEANROOM_SAAS_SOURCE_LEAK' } | ForEach-Object { $_['target'] })
    Assert-That (
        $rootSaasRes.fileCount -eq 2 -and
        -not ($rootSaasRes.files.path -ccontains 'Program.fs') -and
        -not ($rootSaasRes.files.path -ccontains 'main.swift') -and
        -not ($rootSaasRes.files.path -ccontains 'index.vue') -and
        ($rootLeakTargets -ccontains 'Program.fs') -and
        ($rootLeakTargets -ccontains 'main.swift') -and
        ($rootLeakTargets -ccontains 'index.vue')
    ) 'Review P2 (DF-08): SaaS mode excludes and detects root-level .fs, .swift, and .vue source files'

    # 16g. P2: Blank ExpectedKeyFingerprint throws CLEANROOM_INVALID_FINGERPRINT
    foreach ($blankFp in @('', '   ')) {
        $crBlankErr = $false
        try { $null = Test-DfCleanRoomHandover -ArchivePath $fullZip -DeliveryMode 'SaaS' -ExpectedKeyFingerprint $blankFp } catch { $crBlankErr = ($_.Exception.Message -ceq 'CLEANROOM_INVALID_FINGERPRINT') }
        Assert-That $crBlankErr ("Review P2 (DF-12): Test-DfCleanRoomHandover rejects blank ExpectedKeyFingerprint ('" + $blankFp + "')")
    }

    # 17. T-246 Round-2 fixes: fail-closed git probe, --no-replace-objects, atomic empty-OutDir swap, non-empty OutDir preservation, missing EOCD fail-closed
    $brokenGitDir = Join-Path $fixtureRoot 'broken-git-repo'
    [void][IO.Directory]::CreateDirectory((Join-Path $brokenGitDir '.git'))
    [IO.File]::WriteAllText((Join-Path $brokenGitDir 'README.md'), "# Should Not Fallback`n", $utf8)
    $brokenGitErr = $false
    try { $null = Export-DfHandoverPack -ProjectRoot $brokenGitDir -OutDir (Join-Path $fixtureRoot 'handover-broken-git') -SkipSbom } catch { $brokenGitErr = ($_.Exception.Message -ceq 'HANDOVER_GIT_SNAPSHOT_FAILED') }
    Assert-That $brokenGitErr 'Round-2 (DF-07): Broken .git marker without AllowUntracked fails closed with HANDOVER_GIT_SNAPSHOT_FAILED'

    # git replace must be ignored (--no-replace-objects)
    $origSnapBlob = Invoke-TestCleanGit -Dir $snapRepo -Args @('rev-parse', "${snapSha1}:README.md")
    $evilReplaceBlob = Invoke-TestCleanGit -Dir $snapRepo -Args @('hash-object', '-w', '--stdin') -StdInText 'REPLACED SPOOFED CONTENT'
    $null = Invoke-TestCleanGit -Dir $snapRepo -Args @('replace', $origSnapBlob, $evilReplaceBlob)
    $noRepOut = Join-Path $fixtureRoot 'handover-no-replace'
    $noRepRes = Export-DfHandoverPack -ProjectRoot $snapRepo -OutDir $noRepOut -CommitSha $snapSha1 -SkipSbom
    $noRepUnzip = Join-Path $fixtureRoot 'unzipped-no-replace'
    [IO.Compression.ZipFile]::ExtractToDirectory((Join-Path $noRepOut $noRepRes.archiveFile), $noRepUnzip, [Text.UTF8Encoding]::new($false))
    $noRepReadme = [IO.File]::ReadAllText((Join-Path $noRepUnzip 'README.md'), $utf8)
    Assert-That ($noRepReadme -ceq "# Clean Snap`n") 'Round-2 (DF-07): Export-DfHandoverPack passes --no-replace-objects and ignores refs/replace/*'

    # Existing empty OutDir succeeds via atomic directory swap
    $existingEmptySuccessOut = Join-Path $fixtureRoot 'handover-existing-empty-ok'
    [void][IO.Directory]::CreateDirectory($existingEmptySuccessOut)
    $emptyOkRes = Export-DfHandoverPack -ProjectRoot $nonGitDir -OutDir $existingEmptySuccessOut -SkipSbom -CleanRoomVerify
    Assert-That (
        $emptyOkRes.status -ceq 'exported' -and
        (Test-Path -LiteralPath (Join-Path $existingEmptySuccessOut $emptyOkRes.archiveFile) -PathType Leaf) -and
        (Test-Path -LiteralPath (Join-Path $existingEmptySuccessOut 'HANDOVER-MANIFEST.json') -PathType Leaf)
    ) 'Round-2 (DF-11): Existing empty OutDir succeeds via atomic directory swap'

    # Existing non-empty OutDir fails closed without touching pre-existing sentinel file
    $nonEmptyKeepOut = Join-Path $fixtureRoot 'handover-nonempty-keep'
    [void][IO.Directory]::CreateDirectory($nonEmptyKeepOut)
    $sentinelPath = Join-Path $nonEmptyKeepOut 'sentinel.txt'
    [IO.File]::WriteAllText($sentinelPath, "keep-me`n", $utf8)
    $nonEmptyKeepErr = $false
    try { $null = Export-DfHandoverPack -ProjectRoot $nonGitDir -OutDir $nonEmptyKeepOut -SkipSbom } catch { $nonEmptyKeepErr = ($_.Exception.Message -ceq 'HANDOVER_OUTDIR_NOT_EMPTY') }
    Assert-That ($nonEmptyKeepErr -and (Test-Path -LiteralPath $sentinelPath -PathType Leaf) -and ([IO.File]::ReadAllText($sentinelPath, $utf8) -ceq "keep-me`n")) 'Round-2 (DF-11): Non-empty OutDir fails closed and preserves pre-existing files'

    # Missing/corrupt EOCD in .zip fails closed on single stream
    $noEocdZip = Join-Path $fixtureRoot 'corrupt-no-eocd.zip'
    [IO.File]::WriteAllBytes($noEocdZip, [byte[]]@(0x50, 0x4B, 0x03, 0x04, 0x00, 0x01, 0x02, 0x03, 0x04, 0x05))
    $crNoEocd = Test-DfCleanRoomHandover -ArchivePath $noEocdZip
    Assert-That ($crNoEocd.status -ceq 'fail' -and -not $crNoEocd.archiveIntact) 'Round-2 (DF-10): Corrupt ZIP without EOCD fails closed cleanly'

    # Round-3 (DF-10): Mismatched EOCD count vs Central Directory & truncated CD fail closed
    $spoofCountZip = Join-Path $fixtureRoot 'spoof-eocd-count.zip'
    Copy-Item -LiteralPath $manyZip -Destination $spoofCountZip
    $scBytes = [IO.File]::ReadAllBytes($spoofCountZip)
    for ($si = $scBytes.Length - 22; $si -ge 0; $si--) {
        if ($scBytes[$si] -eq 0x50 -and $scBytes[$si + 1] -eq 0x4B -and $scBytes[$si + 2] -eq 0x05 -and $scBytes[$si + 3] -eq 0x06) {
            # Set EOCD total entries to 1 while CD actually has 25 entries, tested with MaxEntries=30 so CD count check runs
            $scBytes[$si + 8] = 1
            $scBytes[$si + 9] = 0
            $scBytes[$si + 10] = 1
            $scBytes[$si + 11] = 0
            break
        }
    }
    [IO.File]::WriteAllBytes($spoofCountZip, $scBytes)
    $crSpoofCount = Test-DfCleanRoomHandover -ArchivePath $spoofCountZip -MaxEntries 30
    $spoofFindings = @($crSpoofCount.findings | Where-Object { $_['code'] -ceq 'CLEANROOM_ZIP_BOMB' } | Select-Object -First 1)
    Assert-That ($crSpoofCount.status -ceq 'fail' -and -not $crSpoofCount.archiveIntact -and $spoofFindings.Count -eq 1 -and ([string]$spoofFindings[0]['message']).Contains('does not match EOCD count')) 'Round-3 (DF-10): EOCD entry count mismatch vs Central Directory fails closed'

    $truncCdZip = Join-Path $fixtureRoot 'trunc-cd.zip'
    Copy-Item -LiteralPath $manyZip -Destination $truncCdZip
    $tcBytes = [IO.File]::ReadAllBytes($truncCdZip)
    for ($ti = $tcBytes.Length - 22; $ti -ge 0; $ti--) {
        if ($tcBytes[$ti] -eq 0x50 -and $tcBytes[$ti + 1] -eq 0x4B -and $tcBytes[$ti + 2] -eq 0x05 -and $tcBytes[$ti + 3] -eq 0x06) {
            $origCdSize = [BitConverter]::ToUInt32($tcBytes, $ti + 12)
            $shrunk = [BitConverter]::GetBytes([uint32]([Math]::Max(1, $origCdSize - 10)))
            [Array]::Copy($shrunk, 0, $tcBytes, $ti + 12, 4)
            break
        }
    }
    [IO.File]::WriteAllBytes($truncCdZip, $tcBytes)
    $crTruncCd = Test-DfCleanRoomHandover -ArchivePath $truncCdZip -MaxEntries 30
    $truncFindings = @($crTruncCd.findings | Where-Object { $_['code'] -ceq 'CLEANROOM_ZIP_BOMB' } | Select-Object -First 1)
    Assert-That ($crTruncCd.status -ceq 'fail' -and -not $crTruncCd.archiveIntact -and $truncFindings.Count -eq 1 -and ([string]$truncFindings[0]['message'] -match 'truncated|extends past central directory bounds|does not terminate cleanly|mismatch')) 'Round-3 (DF-10): Truncated Central Directory fails closed with specific EOCD pre-parse diagnostic'

    # Round-4 (DF-10): ZIP64 Locator with bad record size and Int64.MaxValue offset both fail closed
    $z64BadSizeZip = Join-Path $fixtureRoot 'z64-bad-size.zip'
    $msZ64 = [IO.MemoryStream]::new()
    try {
        # Minimal ZIP64 layout: CD (0 bytes at offset 0) + ZIP64 EOCD (56 bytes at offset 0) + ZIP64 Locator (20 bytes at offset 56) + EOCD (22 bytes at offset 76)
        $z64Rec = [byte[]]::new(56)
        $z64Rec[0] = 0x50; $z64Rec[1] = 0x4B; $z64Rec[2] = 0x06; $z64Rec[3] = 0x06
        [Array]::Copy([BitConverter]::GetBytes([int64]10), 0, $z64Rec, 4, 8) # Invalid z64 record size (< 44 and != avail 44)
        $msZ64.Write($z64Rec, 0, 56)
        $z64Loc = [byte[]]::new(20)
        $z64Loc[0] = 0x50; $z64Loc[1] = 0x4B; $z64Loc[2] = 0x06; $z64Loc[3] = 0x07
        [Array]::Copy([BitConverter]::GetBytes([int64]0), 0, $z64Loc, 8, 8)
        $msZ64.Write($z64Loc, 0, 20)
        $eocdStd = [byte[]]::new(22)
        $eocdStd[0] = 0x50; $eocdStd[1] = 0x4B; $eocdStd[2] = 0x05; $eocdStd[3] = 0x06
        [IO.File]::WriteAllBytes($z64BadSizeZip, ($msZ64.ToArray() + $eocdStd))
    } finally { $msZ64.Dispose() }
    $crZ64BadSize = Test-DfCleanRoomHandover -ArchivePath $z64BadSizeZip -MaxEntries 10
    $z64BadMsg = @($crZ64BadSize.findings | Where-Object { $_['code'] -ceq 'CLEANROOM_ZIP_BOMB' } | Select-Object -First 1)
    Assert-That ($crZ64BadSize.status -ceq 'fail' -and $z64BadMsg.Count -eq 1 -and ([string]$z64BadMsg[0]['message']).Contains('record size')) 'Round-4 (DF-10): Invalid ZIP64 EOCD record size fails closed'

    $z64OverflowZip = Join-Path $fixtureRoot 'z64-overflow-off.zip'
    $ovBytes = [IO.File]::ReadAllBytes($z64BadSizeZip)
    [Array]::Copy([BitConverter]::GetBytes([int64]::MaxValue), 0, $ovBytes, 56 + 8, 8)
    [IO.File]::WriteAllBytes($z64OverflowZip, $ovBytes)
    $crZ64Ov = Test-DfCleanRoomHandover -ArchivePath $z64OverflowZip -MaxEntries 10
    $z64OvMsg = @($crZ64Ov.findings | Where-Object { $_['code'] -ceq 'CLEANROOM_ZIP_BOMB' } | Select-Object -First 1)
    Assert-That ($crZ64Ov.status -ceq 'fail' -and $z64OvMsg.Count -eq 1 -and ([string]$z64OvMsg[0]['message']).Contains('malformed ZIP64 End-of-Central-Directory offset')) 'Round-4 (DF-10): Int64.MaxValue ZIP64 EOCD offset fails closed without overflow'

    # 18. T-257 V319-RELEASE-01: VerifyClaims mandatory ArchivePath, policy manifest, signed G9/G10, SaaS positive allowlist, and CLI pinning flags
    $unanchoredClaims = Test-DfDeliveryClaimsGuard @validClaims -AsOfUtc $asOfUtc -ClientContour
    Assert-That ($unanchoredClaims.status -ceq 'fail' -and ($unanchoredClaims.findings.code -ccontains 'CLAIMS_ARCHIVE_PATH_REQUIRED') -and $unanchoredClaims.verificationScope -ceq 'schema_only_archive_unchecked') 'VerifyClaims under -ClientContour fails closed without -ArchivePath (schema_only_archive_unchecked)'

    $g9SignerKey = [Security.Cryptography.ECDsa]::Create([Security.Cryptography.ECCurve+NamedCurves]::nistP256)
    $g10SignerKey = [Security.Cryptography.ECDsa]::Create([Security.Cryptography.ECCurve+NamedCurves]::nistP256)
    try {
        $trustedMapPath = Join-Path $fixtureRoot 'trusted-gate-keys.json'
        [IO.File]::WriteAllText($trustedMapPath, (@{
            owner    = ($g9SignerKey.ExportSubjectPublicKeyInfoPem() -replace "`r`n", "`n")
            customer = ($g10SignerKey.ExportSubjectPublicKeyInfoPem() -replace "`r`n", "`n")
        } | ConvertTo-Json -Depth 4), $utf8)

        $policyPath = Join-Path $fixtureRoot 'claims-policy.json'
        [IO.File]::WriteAllText($policyPath, (@{
            expectedCommitSha      = $commit
            requiredCheckIds       = @('unit', 'security')
            requireSignedApprovals = $true
        } | ConvertTo-Json -Depth 4), $utf8)

        $g9Payload = [ordered]@{
            gate           = 'G9'
            approvedBy     = 'studio-owner'
            role           = 'owner'
            commitSha      = $commit
            artifactSha256 = $ccRes.archiveSha256
            expiresAt      = '2099-01-01T00:00:00Z'
        }
        $g9Payload.signatureBase64 = [Convert]::ToBase64String($g9SignerKey.SignData($utf8.GetBytes(($g9Payload | ConvertTo-Json -Compress)), [Security.Cryptography.HashAlgorithmName]::SHA256))
        $g9AppPath = Join-Path $fixtureRoot 'g9-approval.json'
        [IO.File]::WriteAllText($g9AppPath, ($g9Payload | ConvertTo-Json -Depth 4), $utf8)

        $g10Payload = [ordered]@{
            gate           = 'G10'
            approvedBy     = 'acme-rep'
            role           = 'customer'
            commitSha      = $commit
            artifactSha256 = $ccRes.archiveSha256
            expiresAt      = '2099-01-01T00:00:00Z'
        }
        $g10Payload.signatureBase64 = [Convert]::ToBase64String($g10SignerKey.SignData($utf8.GetBytes(($g10Payload | ConvertTo-Json -Compress)), [Security.Cryptography.HashAlgorithmName]::SHA256))
        $g10AppPath = Join-Path $fixtureRoot 'g10-approval.json'
        [IO.File]::WriteAllText($g10AppPath, ($g10Payload | ConvertTo-Json -Depth 4), $utf8)

        $droppedPolicyClaims = Test-DfDeliveryClaimsGuard @validClaims -ArchivePath $archive -PolicyManifestPath $policyPath -G9ApprovalPath $g9AppPath -G10ApprovalPath $g10AppPath -TrustedApprovalKeysPath $trustedMapPath -AsOfUtc $asOfUtc -ClientContour
        Assert-That ($droppedPolicyClaims.status -ceq 'fail' -and ($droppedPolicyClaims.findings.code -ccontains 'CLAIMS_POLICY_CHECK_MISSING')) 'VerifyClaims rejects claims that drop a policyManifest requiredCheckId'

        $boundClaims = $validClaims.Clone()
        $boundClaims.requiredCheckIds = @('unit', 'security')
        $boundClaims.checks = @(@{ id = 'unit'; status = 'pass'; commitSha = $commit }, @{ id = 'security'; status = 'pass'; commitSha = $commit })
        $boundPass = Test-DfDeliveryClaimsGuard @boundClaims -ArchivePath $archive -PolicyManifestPath $policyPath -G9ApprovalPath $g9AppPath -G10ApprovalPath $g10AppPath -TrustedApprovalKeysPath $trustedMapPath -AsOfUtc $asOfUtc -ClientContour
        Assert-That ($boundPass.status -ceq 'pass' -and $boundPass.policyBound -and $boundPass.signedGatesVerified -and $boundPass.verificationScope -ceq 'archive_and_signed_gates') 'VerifyClaims verifies policyManifest and signed G9/G10 artifacts'

        $boundClaimsPath = Join-Path $fixtureRoot 'bound-claims.json'
        [IO.File]::WriteAllText($boundClaimsPath, ($boundClaims | ConvertTo-Json -Depth 5), $utf8)
        $cliBound = & $pwshExe -NoLogo -NoProfile -NonInteractive -File $dfEntry handover -VerifyClaims -ClaimsJsonPath $boundClaimsPath -ArchivePath $archive -PolicyManifestPath $policyPath -G9ApprovalPath $g9AppPath -G10ApprovalPath $g10AppPath -TrustedApprovalKeysPath $trustedMapPath -ClientContour -Json | ConvertFrom-Json
        Assert-That ($LASTEXITCODE -eq 0 -and $cliBound.verified -and $cliBound.signedGatesVerified -and $cliBound.deliveryReadiness.customerAccepted -and $cliBound.deliveryReadiness.nextRequiredGate -ceq 'NONE') 'df handover -VerifyClaims forwards PolicyManifestPath and signed G9/G10 approval paths'

        # P05 (F03 / A16-A17): Archive-only check != releaseEligible; G9-only != customerAccepted; G10 without G9 blocked
        $diagOnly = Test-DfDeliveryClaimsGuard @validClaims -ArchivePath $archive
        $g9OnlyClaims = $boundClaims.Clone()
        $g9OnlyClaims.customerAcceptedG10 = $false
        $g9OnlyRes = Test-DfDeliveryClaimsGuard @g9OnlyClaims -ArchivePath $archive -PolicyManifestPath $policyPath -G9ApprovalPath $g9AppPath -TrustedApprovalKeysPath $trustedMapPath -AsOfUtc $asOfUtc -ClientContour
        $g10WithoutG9 = Test-DfDeliveryClaimsGuard @boundClaims -ArchivePath $archive -PolicyManifestPath $policyPath -G10ApprovalPath $g10AppPath -TrustedApprovalKeysPath $trustedMapPath -AsOfUtc $asOfUtc -ClientContour
        Assert-That (
            $diagOnly.verified -eq $true -and
            $diagOnly.deliveryReadiness.releaseEligible -eq $false -and
            $diagOnly.deliveryReadiness.customerAccepted -eq $false -and
            $g9OnlyRes.status -ceq 'pass' -and
            $g9OnlyRes.deliveryReadiness.releaseEligible -eq $true -and
            $g9OnlyRes.deliveryReadiness.customerAccepted -eq $false -and
            $g9OnlyRes.deliveryReadiness.nextRequiredGate -ceq 'G10_CUSTOMER_ACCEPTANCE' -and
            $g10WithoutG9.status -ceq 'fail' -and
            ($g10WithoutG9.findings.code -ccontains 'CLAIMS_G9_REQUIRED_BEFORE_G10')
        ) 'P05 (F03 / A16-A17): separates diagnostic verified, G9 releaseEligible, and G10 customerAccepted'

        # P06 (F04 / A11): New-DfUatScript separates defined vs linked vs executed requirements and labels Act with Gate G10
        $uatPartialDir = Join-Path $fixtureRoot 'uat-partial-req'
        [void][IO.Directory]::CreateDirectory((Join-Path $uatPartialDir 'spec/acceptance'))
        [IO.File]::WriteAllText((Join-Path $uatPartialDir '.etalon.json'), '{"schemaVersion":1,"name":"UatPartial"}' + "`n", $utf8)
        [IO.File]::WriteAllText((Join-Path $uatPartialDir 'spec/spec.md'), "# Spec`n### FR-001 First`n### FR-002 Second`n", $utf8)
        [IO.File]::WriteAllText((Join-Path $uatPartialDir 'spec/acceptance/fr-001.feature'), "@FR-001`nFeature: One`n  Scenario: Check FR-001`n    Given ready`n    When invoked`n    Then ok`n  Scenario: Unlisted GENERAL check`n    Given extra`n    When invoked`n    Then ok`n", $utf8)
        $uatPartial = New-DfUatScript -ProjectRoot $uatPartialDir
        Assert-That (
            $uatPartial.requirementsDefined -eq 2 -and
            $uatPartial.requirementsLinked -eq 1 -and
            $uatPartial.requirementsExecuted -eq 0 -and
            (@($uatPartial.unlinkedRequirements) -ccontains 'FR-002') -and
            $uatPartial.uatMarkdown.Contains('Requirements Defined:** 2') -and
            $uatPartial.uatMarkdown.Contains('Requirements Linked:** 1 / 2') -and
            $uatPartial.acceptanceActMarkdown.Contains('# Client Acceptance Act (Gate G10):') -and
            -not $uatPartial.acceptanceActMarkdown.Contains('Gate G6')
        ) 'P06 (F04 / A11): New-DfUatScript avoids coverage inflation and marks Client Acceptance Act as Gate G10'

        # Positive allowlist in SaaS excludes unknown/exotic extensions like .zig and .ipynb
        $zigProj = Join-Path $fixtureRoot 'saas-positive-allowlist'
        [void][IO.Directory]::CreateDirectory((Join-Path $zigProj 'backend'))
        [void][IO.Directory]::CreateDirectory((Join-Path $zigProj 'notebooks'))
        [IO.File]::WriteAllText((Join-Path $zigProj 'README.md'), "# SaaS Clean`n", $utf8)
        [IO.File]::WriteAllText((Join-Path $zigProj 'backend/algo.zig'), "pub fn main() void {}`n", $utf8)
        [IO.File]::WriteAllText((Join-Path $zigProj 'notebooks/exp.ipynb'), "{`"cells`":[]}`n", $utf8)
        $zigSaasOut = Join-Path $fixtureRoot 'handover-zig-saas'
        $zigSaasRes = Export-DfHandoverPack -ProjectRoot $zigProj -OutDir $zigSaasOut -DeliveryMode 'SaaS' -SkipSbom -CleanRoomVerify
        $zigCodeOut = Join-Path $fixtureRoot 'handover-zig-code'
        $zigCodeRes = Export-DfHandoverPack -ProjectRoot $zigProj -OutDir $zigCodeOut -DeliveryMode 'CodeTransfer' -SkipSbom
        $crZigLeak = Test-DfCleanRoomHandover -ArchivePath (Join-Path $zigCodeOut $zigCodeRes.archiveFile) -DeliveryMode 'SaaS'
        Assert-That (
            $zigSaasRes.fileCount -eq 1 -and
            ($zigSaasRes.files.path -ccontains 'README.md') -and
            -not ($zigSaasRes.files.path -ccontains 'backend/algo.zig') -and
            $crZigLeak.status -ceq 'fail' -and
            ($crZigLeak.findings.code -ccontains 'CLEANROOM_SAAS_SOURCE_LEAK')
        ) 'SaaS positive allowlist blocks exotic .zig/.ipynb sources in both export and clean-room verify'

        $cliPin = & $pwshExe -NoLogo -NoProfile -NonInteractive -File $dfEntry handover -VerifyArchive $fullZip -DeliveryMode 'SaaS' -ExpectedKeyFingerprint $kp.keyFingerprintSha256 -RequirePinnedKey -Json | ConvertFrom-Json
        Assert-That ($LASTEXITCODE -eq 0 -and $cliPin.signatureTrust -ceq 'PINNED_TRUSTED') 'df handover -VerifyArchive forwards ExpectedKeyFingerprint and RequirePinnedKey'

        # A3-08: Clean-room SmokeCommand executes inside extracted root and populates honest deployed/cleanRoomDeploy states
        $smokeOk = Test-DfCleanRoomHandover -ArchivePath $fullZip -DeliveryMode 'SaaS' -ExpectedKeyFingerprint $kp.keyFingerprintSha256 -RequirePinnedKey -SmokeCommand { param($dir) if (-not (Test-Path (Join-Path $dir 'HANDOVER-DOSSIER.md'))) { throw 'MISSING_DOSSIER' } }
        Assert-That ($smokeOk.status -ceq 'pass' -and $smokeOk.deployed -eq $true -and $smokeOk.cleanRoomDeploy -ceq 'PASS') 'A3-08: Test-DfCleanRoomHandover executes -SmokeCommand inside extractDir and records PASS'
        $smokeFail = Test-DfCleanRoomHandover -ArchivePath $fullZip -DeliveryMode 'SaaS' -ExpectedKeyFingerprint $kp.keyFingerprintSha256 -RequirePinnedKey -SmokeCommand { param($dir) throw 'SYNTHETIC_SMOKE_FAILURE' }
        Assert-That ($smokeFail.status -ceq 'fail' -and $smokeFail.deployed -eq $false -and $smokeFail.cleanRoomDeploy -ceq 'FAIL' -and ($smokeFail.findings.code -ccontains 'CLEANROOM_SMOKE_FAILED')) 'A3-08: Test-DfCleanRoomHandover fails closed when -SmokeCommand throws'

        Import-Module (Join-Path $repoRoot 'scripts/lib/TempGuard.psm1') -ErrorAction Stop
        $state = [pscustomobject]@{ Handle = $null; Root = $null }
        $lockSmoke = {
            param($dir)
            $state.Root = [IO.Path]::GetDirectoryName($dir)
            $state.Handle = [IO.File]::Open((Join-Path $dir 'HANDOVER-DOSSIER.md'), [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::None)
        }.GetNewClosure()
        $beforeTemp = $env:TEMP
        $beforeTmp = $env:TMP
        $cleanRoomError = $null
        try {
            $env:TEMP = $fixtureRoot
            $env:TMP = $fixtureRoot
            try { $null = Test-DfCleanRoomHandover -ArchivePath $fullZip -DeliveryMode 'SaaS' -SmokeCommand $lockSmoke }
            catch { $cleanRoomError = $_ }
            Assert-That ($null -ne $state.Handle -and $null -ne $cleanRoomError -and
                $cleanRoomError.Exception.Message.Contains('TEMP_GUARD_CLEANUP_FAILED') -and
                $cleanRoomError.Exception.Message.Contains($state.Root)) 'Clean-room verification refuses a success result when extraction cleanup is blocked'
        } finally {
            $env:TEMP = $beforeTemp
            $env:TMP = $beforeTmp
            if ($null -ne $state.Handle) {
                $state.Handle.Dispose()
                $token = [IO.File]::ReadAllText((Join-Path $state.Root '.df-temp-owner'))
                Remove-DfOwnedTempDirectory -Directory ([pscustomobject]@{
                    Root = $state.Root; Parent = $fixtureRoot; Name = (Split-Path -Leaf $state.Root); Token = $token
                })
            }
        }

        # P1-03: ZIP duplicate shadowing, NTFS ADS colon block, and pre-extraction signature check
        $dupZip = Join-Path $fixtureRoot 'dup-shadow.zip'
        $dupFs = [IO.File]::Open($dupZip, [IO.FileMode]::Create, [IO.FileAccess]::ReadWrite)
        try {
            $dz = [IO.Compression.ZipArchive]::new($dupFs, [IO.Compression.ZipArchiveMode]::Create)
            try {
                foreach ($pair in @(
                    @{ n = 'src/app.js'; c = ('const api_key = "' + ('ghp_' + ('aB12cD34' * 5)) + '";') },
                    @{ n = 'src/app.js'; c = 'export const ok = true;' },
                    @{ n = 'HANDOVER-DOSSIER.md'; c = '# Dossier' }
                )) {
                    $de = $dz.CreateEntry($pair.n)
                    $ds = $de.Open()
                    $db = $utf8.GetBytes($pair.c)
                    $ds.Write($db, 0, $db.Length)
                    $ds.Dispose()
                }
            } finally { $dz.Dispose() }
        } finally { $dupFs.Dispose() }
        $crDup = Test-DfCleanRoomHandover -ArchivePath $dupZip
        Assert-That ($crDup.status -ceq 'fail' -and ($crDup.findings.code -ccontains 'CLEANROOM_DUPLICATE_ENTRY')) 'P1-03: Test-DfCleanRoomHandover rejects duplicate ZIP entries (CLEANROOM_DUPLICATE_ENTRY)'

        $adsHandoverZip = Join-Path $fixtureRoot 'ads-entry.zip'
        $adsFs = [IO.File]::Open($adsHandoverZip, [IO.FileMode]::Create, [IO.FileAccess]::ReadWrite)
        try {
            $az = [IO.Compression.ZipArchive]::new($adsFs, [IO.Compression.ZipArchiveMode]::Create)
            try {
                $ae = $az.CreateEntry('README.md:hidden')
                $as = $ae.Open()
                $ab = $utf8.GetBytes('ads')
                $as.Write($ab, 0, $ab.Length)
                $as.Dispose()
            } finally { $az.Dispose() }
        } finally { $adsFs.Dispose() }
        $crAds = Test-DfCleanRoomHandover -ArchivePath $adsHandoverZip
        Assert-That ($crAds.status -ceq 'fail' -and ($crAds.findings.code -ccontains 'CLEANROOM_ZIP_SLIP')) 'P1-03: Test-DfCleanRoomHandover blocks NTFS ADS colon entry names (CLEANROOM_ZIP_SLIP)'

        $preSigErr = Test-DfCleanRoomHandover -ArchivePath $fullZip -DeliveryMode 'SaaS' -ExpectedKeyFingerprint ('f' * 64)
        Assert-That ($preSigErr.status -ceq 'fail' -and $preSigErr.verifiedFiles -eq 0 -and $preSigErr.archiveIntact -eq $false -and $preSigErr.archiveIntegrity -ceq 'NOT_RUN') 'P1-03: Test-DfCleanRoomHandover aborts before extracting ZIP when signature verification fails'

        # P10 (Wave 3): CleanRoom CycloneDX structural SBOM validation + Decommissioning readiness gate
        $stubSbomZip = Join-Path $fixtureRoot 'stub-sbom.zip'
        Copy-Item -LiteralPath $fullZip -Destination $stubSbomZip
        $sbFs = [IO.File]::Open($stubSbomZip, [IO.FileMode]::Open, [IO.FileAccess]::ReadWrite)
        try {
            $sbZip = [IO.Compression.ZipArchive]::new($sbFs, [IO.Compression.ZipArchiveMode]::Update)
            try {
                $eOldSbom = $sbZip.GetEntry('sbom.cdx.json')
                if ($null -ne $eOldSbom) { $eOldSbom.Delete() }
                $eNewSbom = $sbZip.CreateEntry('sbom.cdx.json')
                $swSbom = [IO.StreamWriter]::new($eNewSbom.Open(), $utf8)
                $swSbom.Write('{"bomFormat":"CycloneDX"}' + "`n")
                $swSbom.Dispose()
            } finally { $sbZip.Dispose() }
        } finally { $sbFs.Dispose() }
        $crStubSbom = Test-DfCleanRoomHandover -ArchivePath $stubSbomZip
        $stubCodes = @($crStubSbom.findings | ForEach-Object { $_['code'] })
        Assert-That ($crStubSbom.status -ceq 'fail' -and ($stubCodes -ccontains 'CLEANROOM_INVALID_SBOM')) 'P10: Test-DfCleanRoomHandover rejects CycloneDX SBOM missing specVersion/version/components'

        $decommDir = Join-Path $fixtureRoot 'p10-decomm'
        [void][IO.Directory]::CreateDirectory($decommDir)
        [IO.File]::WriteAllText((Join-Path $decommDir 'RETIRED-CHECKLIST.md'), "# Retired Checklist`n- [ ] Rotate secrets`n- [x] Export handover`n", $utf8)
        $decommFail = Test-DfDecommissioningReadiness -ProjectRoot $decommDir
        Assert-That ($decommFail.status -ceq 'fail' -and -not $decommFail.readyForDecommission -and $decommFail.uncheckedItems -eq 1) 'P10: Test-DfDecommissioningReadiness blocks when RETIRED-CHECKLIST.md has unchecked items'
        [IO.File]::WriteAllText((Join-Path $decommDir 'RETIRED-CHECKLIST.md'), "# Retired Checklist`n- [x] Rotate secrets`n- [x] Export handover`n", $utf8)
        $crReportJson = Join-Path $fixtureRoot 'p10-cr-report.json'
        $crStubJson = Join-Path $fixtureRoot 'p10-cr-stub.json'
        $bakManJson = Join-Path $fixtureRoot 'p10-bak-manifest.json'
        $bakStubJson = Join-Path $fixtureRoot 'p10-bak-stub.json'
        [IO.File]::WriteAllText($crStubJson, '{"status":"pass"}' + "`n", $utf8)
        [IO.File]::WriteAllText($bakStubJson, '{"fileCount":3}' + "`n", $utf8)
        $decommStub = Test-DfDecommissioningReadiness -ProjectRoot $decommDir -CleanRoomReportPath $crStubJson -BackupManifestPath $bakStubJson
        $decommStubCodes = @($decommStub.findings | ForEach-Object { $_['code'] })
        Assert-That ($decommStub.status -ceq 'fail' -and ($decommStubCodes -ccontains 'DECOMM_CLEANROOM_NOT_VERIFIED') -and ($decommStubCodes -ccontains 'DECOMM_BACKUP_MISSING')) 'T-517 KMI-002: decommissioning rejects trivial stub JSON reports'
        [IO.File]::WriteAllText($crReportJson, '{"schemaVersion":1,"status":"pass","errorCount":0,"findings":[]}' + "`n", $utf8)
        # Synthetic 64x'a' WITHOUT a real ZIP archive MUST FAIL (T-522 KMI-002)
        [IO.File]::WriteAllText($bakManJson, ('{"schemaVersion":1,"fileCount":3,"archiveSha256":"' + ('a' * 64) + '"}') + "`n", $utf8)
        $decommNoZip = Test-DfDecommissioningReadiness -ProjectRoot $decommDir -CleanRoomReportPath $crReportJson -BackupManifestPath $bakManJson
        $decommNoZipCodes = @($decommNoZip.findings | ForEach-Object { $_['code'] })
        Assert-That ($decommNoZip.status -ceq 'fail' -and -not $decommNoZip.readyForDecommission -and ($decommNoZipCodes -ccontains 'DECOMM_BACKUP_ARCHIVE_MISSING')) 'T-522 KMI-002: decommissioning rejects synthetic archiveSha256 without real ZIP on disk'

        # Create a real valid backup ZIP with BACKUP-MANIFEST.json
        $realBakZip = Join-Path $fixtureRoot 'p10-real-backup.zip'
        $bzFs = [IO.File]::Open($realBakZip, [IO.FileMode]::Create, [IO.FileAccess]::Write)
        try {
            $bzZip = [IO.Compression.ZipArchive]::new($bzFs, [IO.Compression.ZipArchiveMode]::Create, $false, $utf8)
            try {
                $bmEntry = $bzZip.CreateEntry('BACKUP-MANIFEST.json')
                $bmSw = [IO.StreamWriter]::new($bmEntry.Open(), $utf8)
                $bmSw.Write('{"schemaVersion":1,"fileCount":1}' + "`n")
                $bmSw.Dispose()
            } finally { $bzZip.Dispose() }
        } finally { $bzFs.Dispose() }
        $realBakSha = (Get-FileHash -Algorithm SHA256 -LiteralPath $realBakZip).Hash.ToLowerInvariant()

        # Mismatched SHA-256 against real ZIP MUST FAIL
        [IO.File]::WriteAllText($bakManJson, ('{"schemaVersion":1,"fileCount":1,"archiveSha256":"' + ('b' * 64) + '"}') + "`n", $utf8)
        $decommBadSha = Test-DfDecommissioningReadiness -ProjectRoot $decommDir -CleanRoomReportPath $crReportJson -BackupManifestPath $bakManJson -BackupArchivePath $realBakZip
        $decommBadShaCodes = @($decommBadSha.findings | ForEach-Object { $_['code'] })
        Assert-That ($decommBadSha.status -ceq 'fail' -and ($decommBadShaCodes -ccontains 'DECOMM_BACKUP_SHA_MISMATCH')) 'T-522 KMI-002: decommissioning rejects backup ZIP with mismatched SHA-256'

        # Matching real ZIP + manifest MUST PASS
        [IO.File]::WriteAllText($bakManJson, ('{"schemaVersion":1,"fileCount":1,"archiveSha256":"' + $realBakSha + '"}') + "`n", $utf8)
        $decommPass = Test-DfDecommissioningReadiness -ProjectRoot $decommDir -CleanRoomReportPath $crReportJson -BackupManifestPath $bakManJson -BackupArchivePath $realBakZip
        Assert-That ($decommPass.status -ceq 'pass' -and $decommPass.readyForDecommission -and $decommPass.uncheckedItems -eq 0) 'P10: Test-DfDecommissioningReadiness passes when checklist, cleanroom, and real backup ZIP are verified'
        $decommNoArgs = Test-DfDecommissioningReadiness -ProjectRoot $decommDir
        $decommNoCodes = @($decommNoArgs.findings | ForEach-Object { $_['code'] })
        Assert-That ($decommNoArgs.status -ceq 'fail' -and -not $decommNoArgs.readyForDecommission -and ($decommNoCodes -ccontains 'DECOMM_CLEANROOM_NOT_VERIFIED') -and ($decommNoCodes -ccontains 'DECOMM_BACKUP_MISSING')) 'T-504 KMI-003: decommissioning fails closed with cleanroom and backup ERRORs when paths omitted'
        $decommOnlyCr = Test-DfDecommissioningReadiness -ProjectRoot $decommDir -CleanRoomReportPath $crReportJson
        $decommOnlyCrCodes = @($decommOnlyCr.findings | ForEach-Object { $_['code'] })
        Assert-That ($decommOnlyCr.status -ceq 'fail' -and ($decommOnlyCrCodes -ccontains 'DECOMM_BACKUP_MISSING') -and -not ($decommOnlyCrCodes -ccontains 'DECOMM_CLEANROOM_NOT_VERIFIED')) 'T-504 KMI-003: omitting only BackupManifestPath still fails closed'

        # Audit A3 C01: reject empty policy {}, missing requiredCheckIds, and decision-vs-signature conflicts
        $emptyPolicyPath = Join-Path $fixtureRoot 'empty-policy.json'
        [IO.File]::WriteAllText($emptyPolicyPath, "{}`n", $utf8)
        $emptyPolRes = Test-DfDeliveryClaimsGuard @boundClaims -ArchivePath $archive -PolicyManifestPath $emptyPolicyPath -G9ApprovalPath $g9AppPath -G10ApprovalPath $g10AppPath -TrustedApprovalKeysPath $trustedMapPath -AsOfUtc $asOfUtc -ClientContour
        Assert-That (
            $emptyPolRes.status -ceq 'fail' -and
            $emptyPolRes.policyBound -eq $false -and
            $emptyPolRes.deliveryReadiness.releaseEligible -eq $false -and
            ($emptyPolRes.findings.code -ccontains 'CLAIMS_POLICY_MANIFEST_EMPTY')
        ) 'Audit A3 C01: empty policy manifest {} fails closed with policyBound=false'

        $noChecksPolicyPath = Join-Path $fixtureRoot 'no-checks-policy.json'
        [IO.File]::WriteAllText($noChecksPolicyPath, (@{ schemaVersion = 1; expectedCommitSha = $commit; requireSignedApprovals = $true } | ConvertTo-Json -Compress) + "`n", $utf8)
        $noChecksPolRes = Test-DfDeliveryClaimsGuard @boundClaims -ArchivePath $archive -PolicyManifestPath $noChecksPolicyPath -G9ApprovalPath $g9AppPath -G10ApprovalPath $g10AppPath -TrustedApprovalKeysPath $trustedMapPath -AsOfUtc $asOfUtc -ClientContour
        Assert-That (
            $noChecksPolRes.status -ceq 'fail' -and
            $noChecksPolRes.policyBound -eq $false -and
            ($noChecksPolRes.findings.code -ccontains 'CLAIMS_POLICY_REQUIRED_CHECKS_MISSING')
        ) 'Audit A3 C01: policy manifest without requiredCheckIds fails closed'

        $waivedPolicyPath = Join-Path $fixtureRoot 'waived-policy.json'
        [IO.File]::WriteAllText($waivedPolicyPath, (@{ schemaVersion = 1; expectedCommitSha = $commit; allowEmptyRequiredCheckIds = $true; waiverReason = 'Docs-only milestone' } | ConvertTo-Json -Compress) + "`n", $utf8)
        $waivedPolRes = Test-DfDeliveryClaimsGuard @boundClaims -ArchivePath $archive -PolicyManifestPath $waivedPolicyPath -G9ApprovalPath $g9AppPath -G10ApprovalPath $g10AppPath -TrustedApprovalKeysPath $trustedMapPath -AsOfUtc $asOfUtc -ClientContour
        Assert-That ($waivedPolRes.policyBound -eq $true -and $waivedPolRes.status -ceq 'pass') 'Audit A3 C01: explicit policy exemption with waiverReason binds policy cleanly'

        $g10ConflictClaims = $boundClaims.Clone()
        $g10ConflictClaims.customerAcceptedG10 = $false
        $g10ConflictRes = Test-DfDeliveryClaimsGuard @g10ConflictClaims -ArchivePath $archive -PolicyManifestPath $policyPath -G9ApprovalPath $g9AppPath -G10ApprovalPath $g10AppPath -TrustedApprovalKeysPath $trustedMapPath -AsOfUtc $asOfUtc -ClientContour
        $g9ConflictClaims = $boundClaims.Clone()
        $g9ConflictClaims.releaseAuthorizedG9 = $false
        $g9ConflictRes = Test-DfDeliveryClaimsGuard @g9ConflictClaims -ArchivePath $archive -PolicyManifestPath $policyPath -G9ApprovalPath $g9AppPath -G10ApprovalPath $g10AppPath -TrustedApprovalKeysPath $trustedMapPath -AsOfUtc $asOfUtc -ClientContour
        Assert-That (
            $g10ConflictRes.status -ceq 'fail' -and
            $g10ConflictRes.deliveryReadiness.customerAccepted -eq $false -and
            $g10ConflictRes.deliveryReadiness.releaseEligible -eq $false -and
            ($g10ConflictRes.findings.code -ccontains 'CLAIMS_G10_DECISION_CONFLICT') -and
            $g9ConflictRes.status -ceq 'fail' -and
            ($g9ConflictRes.findings.code -ccontains 'CLAIMS_G9_DECISION_CONFLICT')
        ) 'Audit A3 C01: conflict between false G9/G10 flags and signed approvals fails closed'

        # Audit A3 C04: multi-tag Gherkin scenario + all ID prefixes from SpecEngine while excluding Supersedes
        $c04Dir = Join-Path $fixtureRoot 'c04-uat-parity'
        [void][IO.Directory]::CreateDirectory((Join-Path $c04Dir 'spec/acceptance'))
        [IO.File]::WriteAllText((Join-Path $c04Dir '.etalon.json'), '{"schemaVersion":1,"name":"C04Parity"}' + "`n", $utf8)
        $c04Spec = @(
            '# Spec',
            '### FR-001 — First',
            '- **Priority:** Must',
            '- **Supersedes:** FR-999',
            '### FR-002 — Second',
            '- **Priority:** Must',
            '### US-001 — Story',
            '- **Priority:** Should',
            '### CR-002 — Change',
            '- **Priority:** Should',
            '### REQ-003 — Req',
            '- **Priority:** Should',
            '### FR-00001 — Long',
            '- **Priority:** Should',
            '### FR-1 — Short',
            '- **Priority:** Should',
            '### DR-001 — Data',
            '- **Priority:** Should'
        ) -join "`n"
        [IO.File]::WriteAllText((Join-Path $c04Dir 'spec/spec.md'), "$c04Spec`n", $utf8)
        [IO.File]::WriteAllText((Join-Path $c04Dir 'spec/acceptance/multi.feature'), "@FR-001 @FR-002`nFeature: Multi`n  Scenario: Verify both`n    Given ready`n    When executed`n    Then both pass`n", $utf8)
        $c04Uat = New-DfUatScript -ProjectRoot $c04Dir
        Assert-That (
            $c04Uat.requirementsDefined -eq 8 -and
            $c04Uat.requirementsLinked -eq 2 -and
            $c04Uat.parityVerified -eq $true -and
            $c04Uat.uatMarkdown.Contains('[FR-001, FR-002]') -and
            $c04Uat.acceptanceActMarkdown.Contains('| FR-001, FR-002 |') -and
            ($c04Uat.specRequirementIds -ccontains 'US-001') -and
            ($c04Uat.specRequirementIds -ccontains 'CR-002') -and
            ($c04Uat.specRequirementIds -ccontains 'REQ-003') -and
            ($c04Uat.specRequirementIds -ccontains 'FR-00001') -and
            ($c04Uat.specRequirementIds -ccontains 'FR-1') -and
            ($c04Uat.specRequirementIds -ccontains 'DR-001') -and
            -not $c04Uat.uatMarkdown.Contains('FR-999') -and
            -not $c04Uat.acceptanceActMarkdown.Contains('FR-999')
        ) 'Audit A3 C04: UAT & Act preserve multi-tag scenarios, all active ID prefixes, and exclude Supersedes FR-999'
    } finally {
        $g9SignerKey.Dispose()
        $g10SignerKey.Dispose()
    }
} finally {
    Remove-GitFixtureTempDirectory $fixtureRoot
}

& (Get-Process -Id $PID).Path -NoLogo -NoProfile -NonInteractive -File (Join-Path $PSScriptRoot 'df-t491-sdd-handover-factory-kbi-checks.ps1')
if ($LASTEXITCODE -ne 0) { throw 'T491_CHECKS_FAILED' }
