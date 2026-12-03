#Requires -Version 7.6
Set-StrictMode -Version Latest

Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem

Import-Module (Join-Path $PSScriptRoot 'KbIndex.psm1') -Force

$script:HandoverUtf8 = [Text.UTF8Encoding]::new($false, $true)
$script:HandoverZipUtf8 = [Text.UTF8Encoding]::new($false)

$script:ExcludedDirSegments = [System.Collections.Generic.HashSet[string]]::new(
    [string[]]@('.git', '.worktrees', '.index', '.cursor', '.vscode', '.vs', 'node_modules', 'dist', 'build', '__pycache__', '.venv'),
    [System.StringComparer]::OrdinalIgnoreCase
)

$script:ExcludedExactPaths = [System.Collections.Generic.HashSet[string]]::new(
    [string[]]@(
        'AGENTS.md',
        'CLAUDE.md',
        'GEMINI.md',
        '.github/copilot-instructions.md',
        'scripts/project-viewer.ps1',
        'scripts/project-viewer.html',
        'scripts/lib/ProjectCbrFx.psm1'
    ),
    [System.StringComparer]::OrdinalIgnoreCase
)

$script:ExcludedExtensions = [System.Collections.Generic.HashSet[string]]::new(
    [string[]]@('.pem', '.key', '.p12', '.pfx', '.sqlite', '.sqlite3', '.dump'),
    [System.StringComparer]::OrdinalIgnoreCase
)

$script:HandoverSecretPatterns = @(
    '\bghp_[A-Za-z0-9]{20,}\b',
    '\bgithub_pat_[A-Za-z0-9_]{20,}\b',
    '\bsk-proj-[A-Za-z0-9_-]{20,}\b',
    '\bAKIA[0-9A-Z]{16}\b',
    '\bnpm_[A-Za-z0-9]{20,}\b',
    '\bAIza[0-9A-Za-z_-]{35}\b',
    '\bxox[baprs]-[0-9A-Za-z-]{10,}\b',
    '\b[sr]k_live_[0-9A-Za-z]{20,}\b',
    '-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----'
)

function Get-HandoverSha256Hex {
    param([Parameter(Mandatory)][byte[]]$Bytes)
    return [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($Bytes)).ToLowerInvariant()
}

function Test-HandoverExcludedPath {
    param([Parameter(Mandatory)][string]$RelPath)

    $norm = $RelPath.Replace('\', '/')
    if ($script:ExcludedExactPaths.Contains($norm)) { return $true }
    if ($norm.Equals('data/knowledge/inbox', [StringComparison]::OrdinalIgnoreCase) -or
        $norm.StartsWith('data/knowledge/inbox/', [StringComparison]::OrdinalIgnoreCase)) {
        return $true
    }

    $segments = $norm.Split('/')
    for ($i = 0; $i -lt ($segments.Length - 1); $i++) {
        if ($script:ExcludedDirSegments.Contains($segments[$i])) { return $true }
    }

    $leaf = $segments[-1]
    if ($leaf.Equals('.env', [StringComparison]::OrdinalIgnoreCase) -or
        $leaf.StartsWith('.env.', [StringComparison]::OrdinalIgnoreCase)) {
        return $true
    }

    $ext = [IO.Path]::GetExtension($leaf)
    if (-not [string]::IsNullOrEmpty($ext) -and $script:ExcludedExtensions.Contains($ext)) {
        return $true
    }

    return $false
}

function Assert-HandoverNoSecrets {
    param(
        [Parameter(Mandatory)][string]$RelPath,
        [Parameter(Mandatory)][byte[]]$Bytes
    )

    if ($Bytes.Length -eq 0) { return }
    foreach ($b in $Bytes) {
        if ($b -eq 0) { return }
    }

    $text = $null
    try {
        $text = $script:HandoverUtf8.GetString($Bytes)
    } catch {
        return
    }

    foreach ($pat in $script:HandoverSecretPatterns) {
        if ($text -cmatch $pat) {
            throw "HANDOVER_SECRET_DETECTED:$RelPath"
        }
    }
}

function New-HandoverDossierMarkdown {
    param(
        [Parameter(Mandatory)][string]$ProjectName,
        [string]$ProjectId,
        [string]$ClientName,
        [string]$Tier,
        [string]$NdaLevel,
        [AllowEmptyCollection()][string[]]$Profiles = @(),
        [bool]$HasMise,
        [int]$FileCount,
        [long]$TotalBytes
    )

    $bt = '`'
    $profArr = @($Profiles | Where-Object { -not [string]::IsNullOrWhiteSpace($_) })
    $profLabel = if ($profArr.Count -gt 0) { ($profArr | ForEach-Object { $bt + $_ + $bt }) -join ', ' } else { 'none' }
    $idLabel = if (-not [string]::IsNullOrWhiteSpace($ProjectId)) { $bt + $ProjectId + $bt } else { 'n/a' }
    $clientLabel = if (-not [string]::IsNullOrWhiteSpace($ClientName)) { $ClientName } else { 'n/a' }
    $tierLabel = if (-not [string]::IsNullOrWhiteSpace($Tier)) { $bt + $Tier + $bt } else { 'n/a' }
    $ndaLabel = if (-not [string]::IsNullOrWhiteSpace($NdaLevel)) { $bt + $NdaLevel + $bt } else { 'n/a' }

    $lines = @(
        "# Client Handover Dossier: $ProjectName",
        '',
        "- **Project ID:** $idLabel",
        "- **Client:** $clientLabel",
        "- **Quality Tier:** $tierLabel",
        "- **NDA Class:** $ndaLabel",
        "- **Stack Profiles:** $profLabel",
        "- **Exported Files:** $FileCount ($TotalBytes bytes)",
        "- **mise.toml Present:** $HasMise",
        '',
        '## Architecture & Verification',
        '',
        '- Verify integrity of every delivered artifact against ' + $bt + 'MANIFEST.sha256' + $bt + '.',
        '- Internal studio automation, agent prompt shims, and local secret/index files were stripped prior to packaging.',
        '',
        '## Runbook',
        '',
        '- Unpack ' + $bt + "$ProjectName-handover.zip" + $bt + ' into a clean directory.',
        '- Review ' + $bt + 'mise.toml' + $bt + ' and CI workflow under ' + $bt + '.github/workflows/' + $bt + ' before running project builds.'
    )
    return (($lines -join "`n") + "`n")
}

function Export-DfHandoverPack {
    <#
    .SYNOPSIS
    Exports a sanitized client handover ZIP archive, dossier, and deterministic SHA-256 manifests.
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$ProjectRoot,
        [Parameter(Mandatory)][string]$OutDir,
        [ValidateRange(1, 1073741824)][int]$MaxFileBytes = 10485760,
        [switch]$DryRun
    )

    $srcRoot = Assert-KbLocalPath -Path $ProjectRoot -MustExist $true
    if (-not [IO.Directory]::Exists($srcRoot)) { throw 'HANDOVER_SOURCE_NOT_DIR' }

    $destDir = Assert-KbLocalPath -Path $OutDir -MustExist $false
    $srcNorm = $srcRoot.TrimEnd([IO.Path]::DirectorySeparatorChar) + [IO.Path]::DirectorySeparatorChar
    $destNorm = $destDir.TrimEnd([IO.Path]::DirectorySeparatorChar) + [IO.Path]::DirectorySeparatorChar
    if ($destNorm.StartsWith($srcNorm, [StringComparison]::OrdinalIgnoreCase)) {
        throw 'HANDOVER_OUTDIR_INSIDE_SOURCE'
    }

    if (-not $DryRun -and [IO.Directory]::Exists($destDir)) {
        $existing = @(Get-ChildItem -LiteralPath $destDir -Force | Select-Object -First 1)
        if ($existing.Count -gt 0) {
            throw 'HANDOVER_OUTDIR_NOT_EMPTY'
        }
    }

    $etalonData = $null
    $etalonPath = Join-Path $srcRoot '.etalon.json'
    if ([IO.File]::Exists($etalonPath)) {
        try {
            $etalonData = [IO.File]::ReadAllText($etalonPath, $script:HandoverUtf8) | ConvertFrom-Json -AsHashtable
        } catch {
            $etalonData = $null
        }
    }

    $rawName = if ($etalonData -and $etalonData.ContainsKey('name') -and -not [string]::IsNullOrWhiteSpace([string]$etalonData['name'])) {
        [string]$etalonData['name']
    } else {
        Split-Path -Leaf $srcRoot
    }
    $safeName = ($rawName -replace '[^A-Za-z0-9._-]+', '-').Trim('-')
    if ([string]::IsNullOrWhiteSpace($safeName)) { $safeName = 'project' }

    $projectId = if ($etalonData -and $etalonData.ContainsKey('projectId')) { [string]$etalonData['projectId'] } else { '' }
    $clientName = if ($etalonData -and $etalonData.ContainsKey('clientName')) { [string]$etalonData['clientName'] } else { '' }
    $tier = if ($etalonData -and $etalonData.ContainsKey('tier')) { [string]$etalonData['tier'] } else { '' }
    $ndaLevel = if ($etalonData -and $etalonData.ContainsKey('ndaLevel')) { [string]$etalonData['ndaLevel'] } else { '' }
    $profiles = if ($etalonData -and $etalonData.ContainsKey('profiles')) { @($etalonData['profiles'] | ForEach-Object { [string]$_ }) } else { @() }
    $hasMise = [IO.File]::Exists((Join-Path $srcRoot 'mise.toml'))

    $allFiles = @(Get-ChildItem -LiteralPath $srcRoot -Recurse -File -Force)
    $entries = [Collections.Generic.List[object]]::new()
    $excludedCount = 0
    [long]$totalBytes = 0

    foreach ($f in $allFiles) {
        if (($f.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
            $excludedCount++
            continue
        }
        $rel = [IO.Path]::GetRelativePath($srcRoot, $f.FullName).Replace('\', '/')
        if (Test-HandoverExcludedPath -RelPath $rel) {
            $excludedCount++
            continue
        }

        $fileBytes = [IO.File]::ReadAllBytes($f.FullName)
        if ($fileBytes.Length -gt $MaxFileBytes) {
            throw "HANDOVER_FILE_TOO_LARGE:$rel"
        }
        Assert-HandoverNoSecrets -RelPath $rel -Bytes $fileBytes

        $sha = Get-HandoverSha256Hex -Bytes $fileBytes
        $totalBytes += $fileBytes.LongLength
        $entries.Add([ordered]@{
            rel      = $rel
            fullPath = $f.FullName
            sha256   = $sha
            bytes    = $fileBytes.LongLength
        })
    }

    $sorted = @($entries | Sort-Object -Property { $_['rel'] })
    $dossierText = New-HandoverDossierMarkdown `
        -ProjectName $safeName `
        -ProjectId $projectId `
        -ClientName $clientName `
        -Tier $tier `
        -NdaLevel $ndaLevel `
        -Profiles $profiles `
        -HasMise $hasMise `
        -FileCount $sorted.Count `
        -TotalBytes $totalBytes

    $manifestLines = [Collections.Generic.List[string]]::new()
    foreach ($item in $sorted) {
        $manifestLines.Add("$($item['sha256'])  $($item['rel'])")
    }
    $manifestText = if ($manifestLines.Count -gt 0) { ($manifestLines -join "`n") + "`n" } else { '' }

    $archiveFileName = "$safeName-handover.zip"
    $archiveSha256 = $null
    $exportedRecords = @($sorted | ForEach-Object {
        [ordered]@{
            path   = $_['rel']
            sha256 = $_['sha256']
            bytes  = $_['bytes']
        }
    })

    if (-not $DryRun) {
        if (-not [IO.Directory]::Exists($destDir)) {
            [void][IO.Directory]::CreateDirectory($destDir)
        }

        $dossierOutPath = Join-Path $destDir 'HANDOVER-DOSSIER.md'
        $shaListOutPath = Join-Path $destDir 'MANIFEST.sha256'
        $zipOutPath = Join-Path $destDir $archiveFileName
        $jsonOutPath = Join-Path $destDir 'HANDOVER-MANIFEST.json'

        $dossierBytes = $script:HandoverUtf8.GetBytes($dossierText)
        $shaListBytes = $script:HandoverUtf8.GetBytes($manifestText)
        [IO.File]::WriteAllBytes($dossierOutPath, $dossierBytes)
        [IO.File]::WriteAllBytes($shaListOutPath, $shaListBytes)

        $fs = [IO.File]::Open($zipOutPath, [IO.FileMode]::CreateNew, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None)
        try {
            $zip = [IO.Compression.ZipArchive]::new($fs, [IO.Compression.ZipArchiveMode]::Create, $false, $script:HandoverZipUtf8)
            try {
                foreach ($item in $sorted) {
                    $entry = $zip.CreateEntry($item['rel'], [IO.Compression.CompressionLevel]::Optimal)
                    $es = $entry.Open()
                    try {
                        $inFs = [IO.File]::OpenRead($item['fullPath'])
                        try { $inFs.CopyTo($es) } finally { $inFs.Dispose() }
                    } finally {
                        $es.Dispose()
                    }
                }
                foreach ($meta in @(
                    @{ name = 'HANDOVER-DOSSIER.md'; bytes = $dossierBytes },
                    @{ name = 'MANIFEST.sha256'; bytes = $shaListBytes }
                )) {
                    $me = $zip.CreateEntry($meta.name, [IO.Compression.CompressionLevel]::Optimal)
                    $ms = $me.Open()
                    try { $ms.Write($meta.bytes, 0, $meta.bytes.Length) } finally { $ms.Dispose() }
                }
            } finally {
                $zip.Dispose()
            }
        } finally {
            $fs.Dispose()
        }

        $archiveSha256 = Get-HandoverSha256Hex -Bytes ([IO.File]::ReadAllBytes($zipOutPath))
        $manifestObj = [ordered]@{
            schemaVersion = 1
            projectName   = $safeName
            projectId     = $projectId
            clientName    = $clientName
            tier          = $tier
            ndaLevel      = $ndaLevel
            profiles      = @($profiles)
            fileCount     = $exportedRecords.Count
            totalBytes    = $totalBytes
            excludedCount = $excludedCount
            archiveFile   = $archiveFileName
            archiveSha256 = $archiveSha256
            files         = $exportedRecords
        }
        $manifestJson = (($manifestObj | ConvertTo-Json -Depth 10) -replace "`r`n", "`n") + "`n"
        [IO.File]::WriteAllBytes($jsonOutPath, $script:HandoverUtf8.GetBytes($manifestJson))
    }

    return [pscustomobject][ordered]@{
        status        = if ($DryRun) { 'dry_run' } else { 'exported' }
        projectRoot   = $srcRoot
        outDir        = $destDir
        projectName   = $safeName
        fileCount     = $exportedRecords.Count
        totalBytes    = $totalBytes
        excludedCount = $excludedCount
        archiveFile   = $archiveFileName
        archiveSha256 = $archiveSha256
        files         = $exportedRecords
    }
}

Export-ModuleMember -Function @('Export-DfHandoverPack')
