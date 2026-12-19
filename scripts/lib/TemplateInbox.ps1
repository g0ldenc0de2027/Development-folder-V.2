#Requires -Version 7.6
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Import-DfTemplateFeedbackBundle {
    <#
    .SYNOPSIS
    Safely imports a portable template feedback ZIP bundle into TemplateRoot/data/template-inbox/pending/ with optional ECDSA P-256 signature verification.
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$TemplateRoot,
        [Parameter(Mandatory)][string]$BundlePath,
        [string]$PublicKeyPath,
        [string]$ExpectedKeyFingerprint,
        [switch]$RequirePinnedKey,
        [switch]$DryRun
    )

    $tplFull = Assert-TfLocalPath -Path $TemplateRoot -MustExist $true
    $zipFull = Assert-TfLocalPath -Path $BundlePath -MustExist $true
    $sidecarPath = "$zipFull.sha256.json"
    if (-not [IO.File]::Exists($sidecarPath)) {
        throw 'TEMPLATE_BUNDLE_SIDECAR_MISSING'
    }
    $checkedSidecar = Assert-TfLocalPath -Path $sidecarPath -MustExist $true
    $sidecarObj = ([IO.File]::ReadAllText($checkedSidecar, $script:TfUtf8NoBom)) | ConvertFrom-Json -AsHashtable
    $zipRawBytes = [IO.File]::ReadAllBytes($zipFull)
    $actualZipSha = Get-TfSha256Hex -Bytes $zipRawBytes
    if ($actualZipSha -cne [string]$sidecarObj['sha256']) {
        throw 'TEMPLATE_BUNDLE_SHA_MISMATCH'
    }

    $sigSidecarPath = "$zipFull.sig.json"
    $needsSig = $RequirePinnedKey -or (-not [string]::IsNullOrWhiteSpace($PublicKeyPath)) -or (-not [string]::IsNullOrWhiteSpace($ExpectedKeyFingerprint)) -or [IO.File]::Exists($sigSidecarPath)
    $signatureTrust = 'UNSIGNED'
    if ($needsSig) {
        if (-not [IO.File]::Exists($sigSidecarPath)) {
            throw 'TEMPLATE_BUNDLE_SIGNATURE_MISSING'
        }
        Import-Module (Join-Path $PSScriptRoot 'StudioSigning.psm1') -Force
        $verArgs = @{
            ArtifactPath  = $zipFull
            SignaturePath = $sigSidecarPath
        }
        if (-not [string]::IsNullOrWhiteSpace($PublicKeyPath)) { $verArgs['ExpectedPublicKeyPath'] = $PublicKeyPath }
        if (-not [string]::IsNullOrWhiteSpace($ExpectedKeyFingerprint)) { $verArgs['ExpectedKeyFingerprint'] = $ExpectedKeyFingerprint }
        if ($RequirePinnedKey) { $verArgs['RequirePinnedKey'] = $true }
        $sigVer = Test-DfArtifactSignature @verArgs
        $signatureTrust = [string]$sigVer.signatureTrust
    }

    $cfg = Get-DfTemplateFeedbackConfig -ProjectRoot $tplFull
    $maxEntries = [int]$cfg['maxZipEntries']
    $maxBundleBytes = [long]$cfg['maxBundleBytes']
    $maxZipRatio = [double]$cfg['maxZipRatio']

    $entriesData = [ordered]@{}
    $zip = [IO.Compression.ZipFile]::OpenRead($zipFull)
    try {
        if ($zip.Entries.Count -gt $maxEntries) {
            throw "TEMPLATE_ZIP_LIMIT_EXCEEDED:entries=$($zip.Entries.Count)"
        }
        [long]$totalBytes = 0
        foreach ($e in $zip.Entries) {
            $eName = $e.FullName.Replace('\', '/')
            if ($eName.EndsWith('/')) { continue }
            if ($eName.StartsWith('/') -or $eName.Contains('..') -or $eName.Contains(':') -or $eName -match '//') {
                throw "TEMPLATE_ZIP_SLIP:$eName"
            }
            if ($e.Length -gt $maxBundleBytes) {
                throw "TEMPLATE_ZIP_LIMIT_EXCEEDED:entry_size=$($e.Length)"
            }
            $compSize = [Math]::Max([long]1, [long]$e.CompressedLength)
            if (($e.Length / $compSize) -gt $maxZipRatio) {
                throw "TEMPLATE_ZIP_BOMB_RATIO:$eName"
            }

            $ms = [IO.MemoryStream]::new()
            $es = $e.Open()
            try {
                $buf = [byte[]]::new(8192)
                while (($read = $es.Read($buf, 0, $buf.Length)) -gt 0) {
                    $totalBytes += $read
                    if ($totalBytes -gt $maxBundleBytes) {
                        throw "TEMPLATE_ZIP_LIMIT_EXCEEDED:total_bytes>$maxBundleBytes"
                    }
                    $ms.Write($buf, 0, $read)
                }
            } finally {
                $es.Dispose()
            }
            $bytes = $ms.ToArray()
            $ms.Dispose()
            $entriesData[$eName] = $bytes
        }
    } finally {
        $zip.Dispose()
    }

    if (-not $entriesData.Contains('bundle-manifest.json')) {
        throw 'TEMPLATE_BUNDLE_MANIFEST_MISSING'
    }
    $manifest = ($script:TfUtf8NoBom.GetString($entriesData['bundle-manifest.json'])) | ConvertFrom-Json -AsHashtable
    $inbox = Get-TfInboxSnapshot -TemplateRoot $tplFull
    $pendingDir = Join-Path $inbox.inboxRoot 'pending'

    $importedIds = [Collections.Generic.List[string]]::new()
    $skippedDupIds = [Collections.Generic.List[string]]::new()

    foreach ($me in @($manifest['entries'])) {
        $ep = [string]$me['path']
        if (-not $entriesData.Contains($ep)) { throw "TEMPLATE_BUNDLE_ENTRY_MISSING:$ep" }
        $bytes = $entriesData[$ep]
        if ((Get-TfSha256Hex -Bytes $bytes) -cne [string]$me['sha256']) {
            throw "TEMPLATE_BUNDLE_ENTRY_SHA_MISMATCH:$ep"
        }
        $prop = ($script:TfUtf8NoBom.GetString($bytes)) | ConvertFrom-Json -AsHashtable
        $pidStr = Assert-TfProposalId -Id ([string]$prop['id'])
        $expectedHash = Get-TfProposalContentHash -Proposal $prop
        if ($expectedHash -cne [string]$prop['contentSha256']) {
            throw "TEMPLATE_FEEDBACK_HASH_MISMATCH:$pidStr"
        }
        $null = Test-DfTemplateFeedbackSanitized -Proposal $prop -Config $cfg

        if ($inbox.allIds.Contains($pidStr) -or $inbox.allHashes.Contains($expectedHash)) {
            $skippedDupIds.Add($pidStr)
            continue
        }

        if (-not $DryRun) {
            $prop['status'] = 'pending'
            $prop['receivedAtUtc'] = [DateTime]::UtcNow.ToString('o')
            $pendingDest = Resolve-TfContainedPath -BaseDir $pendingDir -FileName "$pidStr.json"
            Write-TfAtomicUtf8Lf -Path $pendingDest -Content ($prop | ConvertTo-Json -Depth 6)
        }
        [void]$inbox.allIds.Add($pidStr)
        [void]$inbox.allHashes.Add($expectedHash)
        $importedIds.Add($pidStr)
    }

    return [pscustomobject][ordered]@{
        status            = if ($DryRun) { 'dry_run' } else { 'imported' }
        templateRoot      = $tplFull
        signatureTrust    = $signatureTrust
        importedCount     = $importedIds.Count
        importedIds       = @($importedIds)
        skippedDuplicates = @($skippedDupIds)
    }
}

function Get-DfTemplateInbox {
    <#
    .SYNOPSIS
    Lists, shows, or cryptographically validates items in TemplateRoot/data/template-inbox/.
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$TemplateRoot,
        [ValidateSet('list', 'show', 'validate')][string]$Action = 'list',
        [string]$Id,
        [ValidateSet('pending', 'accepted', 'rejected', 'all')][string]$Bucket = 'pending'
    )

    $snap = Get-TfInboxSnapshot -TemplateRoot $TemplateRoot
    $cfg = Get-DfTemplateFeedbackConfig -ProjectRoot $snap.templateRoot

    if ($Action -eq 'show' -or $Action -eq 'validate') {
        if ([string]::IsNullOrWhiteSpace($Id)) { throw 'TEMPLATE_INBOX_ID_REQUIRED' }
        $found = $null
        foreach ($b in @('pending', 'accepted', 'rejected')) {
            foreach ($item in $snap.buckets[$b]) {
                if ([string]$item['id'] -ceq $Id) { $found = $item; break }
            }
            if ($null -ne $found) { break }
        }
        if ($null -eq $found) { throw "TEMPLATE_INBOX_NOT_FOUND:$Id" }

        $expectedHash = Get-TfProposalContentHash -Proposal $found
        if ($expectedHash -cne [string]$found['contentSha256']) {
            throw "TEMPLATE_FEEDBACK_HASH_MISMATCH:$Id"
        }
        $null = Test-DfTemplateFeedbackSanitized -Proposal $found -Config $cfg

        $clean = [ordered]@{}
        foreach ($k in $found.Keys) {
            if ($k.StartsWith('_')) { continue }
            $clean[$k] = $found[$k]
        }
        if ($Action -eq 'validate') {
            return [pscustomobject][ordered]@{
                status        = 'valid'
                id            = $Id
                bucket        = [string]$found['_bucket']
                contentSha256 = $expectedHash
                sanitized     = $true
            }
        }
        return [pscustomobject][ordered]@{
            status = 'found'
            bucket = [string]$found['_bucket']
            item   = $clean
        }
    }

    $bucketNames = if ($Bucket -eq 'all') { @('pending', 'accepted', 'rejected') } else { @($Bucket) }
    $summaries = [Collections.Generic.List[object]]::new()
    foreach ($b in $bucketNames) {
        foreach ($item in $snap.buckets[$b]) {
            $summaries.Add([ordered]@{
                id                  = [string]$item['id']
                bucket              = $b
                category            = [string]$item['category']
                severity            = [string]$item['severity']
                title               = [string]$item['title']
                originAlias         = [string]$item['originAlias']
                baseTemplateVersion = [string]$item['baseTemplateVersion']
                touchedFiles        = @($item['touchedFiles'])
                createdAtUtc        = [string]$item['createdAtUtc']
            })
        }
    }

    return [pscustomobject][ordered]@{
        status = 'ok'
        counts = [ordered]@{
            pending  = $snap.buckets['pending'].Count
            accepted = $snap.buckets['accepted'].Count
            rejected = $snap.buckets['rejected'].Count
        }
        items = @($summaries)
    }
}

function Approve-DfTemplateInboxItem {
    <#
    .SYNOPSIS
    Validates and moves a pending inbox proposal to accepted/ and writes a ready task-brief.md under data/template-inbox/accepted/.
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$TemplateRoot,
        [Parameter(Mandatory)][string]$Id,
        [string]$TaskId,
        [switch]$DryRun
    )

    $Id = Assert-TfProposalId -Id $Id
    $snap = Get-TfInboxSnapshot -TemplateRoot $TemplateRoot
    $cfg = Get-DfTemplateFeedbackConfig -ProjectRoot $snap.templateRoot
    $found = $null
    foreach ($item in $snap.buckets['pending']) {
        if ([string]$item['id'] -ceq $Id) { $found = $item; break }
    }
    if ($null -eq $found) { throw "TEMPLATE_INBOX_PENDING_NOT_FOUND:$Id" }

    $expectedHash = Get-TfProposalContentHash -Proposal $found
    if ($expectedHash -cne [string]$found['contentSha256']) {
        throw "TEMPLATE_FEEDBACK_HASH_MISMATCH:$Id"
    }
    $null = Test-DfTemplateFeedbackSanitized -Proposal $found -Config $cfg

    $acceptedDir = Join-Path $snap.inboxRoot 'accepted'
    $destJson = Resolve-TfContainedPath -BaseDir $acceptedDir -FileName "$Id.json"
    $briefPath = Resolve-TfContainedPath -BaseDir $acceptedDir -FileName "$Id.task-brief.md"

    if (-not $DryRun) {
        $acceptedObj = [ordered]@{}
        foreach ($k in $found.Keys) {
            if ($k.StartsWith('_')) { continue }
            $acceptedObj[$k] = $found[$k]
        }
        $acceptedObj['status'] = 'accepted'
        $acceptedObj['acceptedAtUtc'] = [DateTime]::UtcNow.ToString('o')
        if (-not [string]::IsNullOrWhiteSpace($TaskId)) {
            $acceptedObj['assignedTaskId'] = $TaskId.Trim()
        }

        Write-TfAtomicUtf8Lf -Path $destJson -Content ($acceptedObj | ConvertTo-Json -Depth 6)

        $filesBullets = if (@($acceptedObj['touchedFiles']).Count -gt 0) {
            (@($acceptedObj['touchedFiles'] | ForEach-Object { "- ``$_``" }) -join "`n")
        } else {
            '- To be scoped in PR worktree'
        }
        $stepsBullets = if (@($acceptedObj['verificationSteps']).Count -gt 0) {
            (@($acceptedObj['verificationSteps'] | ForEach-Object { "- $_" }) -join "`n")
        } else {
            '- Run targeted regression suite and `scripts/quality-gate.ps1`'
        }
        $taskLine = if (-not [string]::IsNullOrWhiteSpace($TaskId)) { $TaskId.Trim() } else { 'T-NNN' }
        $patchSection = if (-not [string]::IsNullOrWhiteSpace([string]$acceptedObj['sanitizedPatch'])) {
            @('', '## Reference Patch', '', '```diff', [string]$acceptedObj['sanitizedPatch'], '```') -join "`n"
        } else {
            ''
        }
        $brief = @(
            "# Upstream Template Proposal: $Id — $([string]$acceptedObj['title'])",
            '',
            "- **Assigned Task:** ``$taskLine``",
            "- **Origin / Base:** ``$([string]$acceptedObj['originAlias'])`` / ``$([string]$acceptedObj['baseTemplateVersion'])``",
            "- **Category / Severity:** ``$([string]$acceptedObj['category'])`` / ``$([string]$acceptedObj['severity'])``",
            "- **Content SHA-256:** ``$expectedHash``",
            '',
            '## Problem',
            '',
            [string]$acceptedObj['problem'],
            '',
            '## Proposed Solution',
            '',
            [string]$acceptedObj['solution'],
            '',
            '## Scope Files (`Зона файлов`)',
            '',
            $filesBullets,
            '',
            '## Verification Criteria',
            '',
            $stepsBullets
        ) -join "`n"
        $brief += $patchSection + "`n"
        Write-TfAtomicUtf8Lf -Path $briefPath -Content $brief

        $srcFile = [string]$found['_filePath']
        if ([IO.File]::Exists($srcFile)) { [IO.File]::Delete($srcFile) }
    }

    return [pscustomobject][ordered]@{
        status         = if ($DryRun) { 'dry_run' } else { 'accepted' }
        id             = $Id
        assignedTaskId = if ([string]::IsNullOrWhiteSpace($TaskId)) { $null } else { $TaskId.Trim() }
        acceptedPath   = $destJson
        taskBriefPath  = $briefPath
    }
}

function Deny-DfTemplateInboxItem {
    <#
    .SYNOPSIS
    Moves a pending inbox proposal to rejected/ with an explicit rejectionReason.
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$TemplateRoot,
        [Parameter(Mandatory)][string]$Id,
        [Parameter(Mandatory)][string]$Reason,
        [switch]$DryRun
    )

    if ([string]::IsNullOrWhiteSpace($Reason)) {
        throw 'TEMPLATE_INBOX_REJECT_REASON_REQUIRED'
    }
    $Id = Assert-TfProposalId -Id $Id
    $snap = Get-TfInboxSnapshot -TemplateRoot $TemplateRoot
    $found = $null
    foreach ($item in $snap.buckets['pending']) {
        if ([string]$item['id'] -ceq $Id) { $found = $item; break }
    }
    if ($null -eq $found) { throw "TEMPLATE_INBOX_PENDING_NOT_FOUND:$Id" }

    $rejectedDir = Join-Path $snap.inboxRoot 'rejected'
    $destJson = Resolve-TfContainedPath -BaseDir $rejectedDir -FileName "$Id.json"
    if (-not $DryRun) {
        $rejObj = [ordered]@{}
        foreach ($k in $found.Keys) {
            if ($k.StartsWith('_')) { continue }
            $rejObj[$k] = $found[$k]
        }
        $rejObj['status'] = 'rejected'
        $rejObj['rejectedAtUtc'] = [DateTime]::UtcNow.ToString('o')
        $rejObj['rejectionReason'] = $Reason.Trim()
        Write-TfAtomicUtf8Lf -Path $destJson -Content ($rejObj | ConvertTo-Json -Depth 6)

        $srcFile = [string]$found['_filePath']
        if ([IO.File]::Exists($srcFile)) { [IO.File]::Delete($srcFile) }
    }

    return [pscustomobject][ordered]@{
        status          = if ($DryRun) { 'dry_run' } else { 'rejected' }
        id              = $Id
        rejectionReason = $Reason.Trim()
        rejectedPath    = $destJson
    }
}

function Get-DfTemplateDoctorSummary {
    <#
    .SYNOPSIS
    Returns non-blocking templateFeedback diagnostics for df doctor.
    #>
    [CmdletBinding()]
    param([Parameter(Mandatory)][string]$ProjectRoot)

    $projFull = Assert-TfLocalPath -Path $ProjectRoot -MustExist $true
    $origin = Read-TfOriginManifest -ProjectRoot $projFull
    if ($null -ne $origin) {
        $drift = Get-DfTemplateDrift -ProjectRoot $projFull
        return [ordered]@{
            pass             = $true
            mode             = 'copy'
            copyMode         = $drift.copyMode
            baseVersion      = $drift.baseTemplateVersion
            driftCount       = $drift.driftCount
            outboxTotal      = $drift.outboxTotal
            outboxLocal      = $drift.outboxCounts['local']
            outboxExported   = $drift.outboxCounts['exported']
            outboxPushed     = $drift.outboxCounts['pushed']
        }
    }

    $snap = Get-TfInboxSnapshot -TemplateRoot $projFull
    return [ordered]@{
        pass              = $true
        mode              = 'canonical'
        pendingInboxCount = $snap.buckets['pending'].Count
        acceptedCount     = $snap.buckets['accepted'].Count
        rejectedCount     = $snap.buckets['rejected'].Count
    }
}

. (Join-Path $PSScriptRoot 'TemplateUpgrade.ps1')
