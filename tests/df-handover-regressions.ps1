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
} finally {
    Remove-GitFixtureTempDirectory $fixtureRoot
}
