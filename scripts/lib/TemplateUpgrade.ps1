#Requires -Version 7.6
# Extracted from TemplateFeedback.psm1 (Wave 9 / T-434): updates, upgrade plan, install, and rollback.
function Get-DfTemplateUpdates {
    <#
    .SYNOPSIS
    Performs a 3-way check (origin base vs local disk vs latest TemplateRoot) to classify safe fast-forward updates, local-only edits, and conflicts.
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$ProjectRoot,
        [string]$TemplateRoot
    )

    return (Get-TfUpdatePlan -ProjectRoot $ProjectRoot -TemplateRoot $TemplateRoot).summary
}

function Get-TfUpdatePlan {
    param(
        [Parameter(Mandatory)][string]$ProjectRoot,
        [string]$TemplateRoot
    )

    $projFull = Assert-TfLocalPath -Path $ProjectRoot -MustExist $true
    $origin = Read-TfOriginManifest -ProjectRoot $projFull
    if ($null -eq $origin) {
        throw 'TEMPLATE_ORIGIN_MISSING'
    }
    $resolvedTpl = Resolve-TfTemplateRoot -ProjectRoot $projFull -ExplicitTemplateRoot $TemplateRoot
    if (-not $resolvedTpl.available) {
        throw 'TEMPLATE_ROOT_UNAVAILABLE'
    }

    $cfg = Get-DfTemplateFeedbackConfig -ProjectRoot $projFull
    $latestMeta = Resolve-TfOriginMetadata -RootDir $resolvedTpl.path
    $localCurrent = Get-TfManagedDiskFiles -RootDir $projFull -Config $cfg
    $latestManaged = Get-TfManagedDiskFiles -RootDir $resolvedTpl.path -Config $cfg -WithGitBlob
    $latestMeta.commitSha = Get-TfManagedRevision -RootDir $resolvedTpl.path -CommitSha $latestMeta.commitSha -Config $cfg -Managed $latestManaged -OriginManifest $origin
    $baseMap = $origin['managedFiles']

    $allPaths = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    foreach ($k in $baseMap.Keys) { [void]$allPaths.Add([string]$k) }
    foreach ($k in $latestManaged.Keys) {
        # For scaffold workspaces, track files already in baseMap or present under managed paths.
        if ([string]$origin['copyMode'] -ne 'scaffold' -or $baseMap.Contains([string]$k)) {
            [void]$allPaths.Add([string]$k)
        }
    }

    $unchanged = [Collections.Generic.List[string]]::new()
    $fastForward = [Collections.Generic.List[string]]::new()
    $newInTemplate = [Collections.Generic.List[string]]::new()
    $localOnlyModified = [Collections.Generic.List[string]]::new()
    $conflicts = [Collections.Generic.List[string]]::new()
    $safeRemovals = [Collections.Generic.List[string]]::new()
    $removeConflicts = [Collections.Generic.List[string]]::new()

    foreach ($rel in ($allPaths | Sort-Object)) {
        $inBase = $baseMap.Contains($rel)
        $baseSha = if ($inBase) { [string]$baseMap[$rel] } else { $null }

        $localDisk = Join-Path $projFull ($rel.Replace('/', '\'))
        $inLocal = $localCurrent.Contains($rel) -or [IO.File]::Exists($localDisk)
        $localSha = if ($localCurrent.Contains($rel)) {
            [string]$localCurrent[$rel]['sha256']
        } elseif ([IO.File]::Exists($localDisk)) {
            Get-TfSha256Hex -Bytes ([IO.File]::ReadAllBytes($localDisk))
        } else {
            $null
        }

        $inLatest = $latestManaged.Contains($rel)
        $latestSha = if ($inLatest) { [string]$latestManaged[$rel]['sha256'] } else { $null }

        if ($inBase -and $inLatest) {
            $localMatchesBase = $inLocal -and ($localSha -ceq $baseSha)
            $latestMatchesBase = ($latestSha -ceq $baseSha)
            if ($localMatchesBase -and $latestMatchesBase) {
                $unchanged.Add($rel)
            } elseif ($localMatchesBase -and -not $latestMatchesBase) {
                $fastForward.Add($rel)
            } elseif (-not $localMatchesBase -and $latestMatchesBase) {
                $localOnlyModified.Add($rel)
            } elseif ($inLocal -and ($localSha -ceq $latestSha)) {
                # Converged independently to the exact same bytes.
                $fastForward.Add($rel)
            } else {
                $conflicts.Add($rel)
            }
        } elseif (-not $inBase -and $inLatest) {
            if (-not $inLocal) {
                $newInTemplate.Add($rel)
            } elseif ($localSha -cne $latestSha) {
                $conflicts.Add($rel)
            } else {
                $fastForward.Add($rel)
            }
        } elseif ($inBase -and -not $inLatest) {
            if ($inLocal -and ($localSha -ceq $baseSha)) {
                $safeRemovals.Add($rel)
            } elseif ($inLocal) {
                $removeConflicts.Add($rel)
            } else {
                $safeRemovals.Add($rel)
            }
        }
    }

    $hasConflicts = ($conflicts.Count -gt 0)
    $hasUpdates = ($fastForward.Count -gt 0 -or $newInTemplate.Count -gt 0 -or $safeRemovals.Count -gt 0)
    $status = if ($hasConflicts) { 'conflicts_detected' } elseif ($hasUpdates) { 'updates_available' } else { 'up_to_date' }

    $summary = [pscustomobject][ordered]@{
        status              = $status
        projectRoot         = $projFull
        templateRoot        = $resolvedTpl.path
        baseVersion         = [string]$origin['templateVersion']
        baseCommitSha       = [string]$origin['templateCommitSha']
        latestVersion       = $latestMeta.version
        latestCommitSha     = $latestMeta.commitSha
        hasUpdates          = $hasUpdates
        hasConflicts        = $hasConflicts
        unchangedCount      = $unchanged.Count
        fastForward         = @($fastForward)
        newInTemplate       = @($newInTemplate)
        localOnlyModified   = @($localOnlyModified)
        conflicts           = @($conflicts)
        safeRemovals        = @($safeRemovals)
        removeConflicts     = @($removeConflicts)
    }
    # Internal only: bind decisions to the measured files, without publishing
    # the manifest or file paths in the preview.
    return @{ summary = $summary; sourceFiles = $latestManaged; origin = $origin }
}

function Invoke-DfTemplateUpgrade {
    <#
    .SYNOPSIS
    Applies safe fast-forward template updates and new files with a pre-upgrade rollback snapshot, preserving local improvements and failing closed on conflicts.
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$ProjectRoot,
        [string]$TemplateRoot,
        [switch]$PruneRemoved,
        [switch]$DryRun
    )

    $plan = Get-TfUpdatePlan -ProjectRoot $ProjectRoot -TemplateRoot $TemplateRoot
    $check = $plan.summary
    if (@($check.conflicts).Count -gt 0 -or ($PruneRemoved -and @($check.removeConflicts).Count -gt 0)) {
        throw ("TEMPLATE_UPGRADE_CONFLICTS:" + ((@($check.conflicts) + @($check.removeConflicts)) -join ','))
    }

    $applyPrune = @(if ($PruneRemoved) { $check.safeRemovals })
    if (@($check.fastForward).Count -eq 0 -and @($check.newInTemplate).Count -eq 0 -and $applyPrune.Count -eq 0) {
        return [pscustomobject][ordered]@{
            status            = 'up_to_date'
            projectRoot       = $check.projectRoot
            templateVersion   = $check.latestVersion
            backupId          = $null
            updatedFiles      = @()
            addedFiles        = @()
            removedFiles      = @()
            preservedLocal    = @($check.localOnlyModified)
        }
    }

    $projFull = $check.projectRoot
    $backupId = 'UPG-' + [DateTime]::UtcNow.ToString('yyyyMMdd-HHmmss') + '-' + ([guid]::NewGuid().ToString('N').Substring(0, 4))
    $backupDir = Join-Path $projFull ("data/template-feedback/upgrade-backups/$backupId")

    if (-not $DryRun) {
        Install-TfUpdatePlan -Plan $plan -ApplyPrune $applyPrune -BackupId $backupId -BackupDir $backupDir
    }

    return [pscustomobject][ordered]@{
        status          = if ($DryRun) { 'dry_run' } else { 'upgraded' }
        projectRoot     = $projFull
        fromVersion     = $check.baseVersion
        toVersion       = $check.latestVersion
        backupId        = if ($DryRun) { $null } else { $backupId }
        updatedFiles    = @($check.fastForward)
        addedFiles      = @($check.newInTemplate)
        removedFiles    = @($applyPrune)
        preservedLocal  = @($check.localOnlyModified)
    }
}

function Install-TfUpdatePlan {
    param(
        [Parameter(Mandatory)][System.Collections.IDictionary]$Plan,
        [Parameter(Mandatory)][AllowEmptyCollection()][string[]]$ApplyPrune,
        [Parameter(Mandatory)][string]$BackupId,
        [Parameter(Mandatory)][string]$BackupDir
    )

    $check = $Plan.summary
    $projFull = $check.projectRoot
    $originPath = Join-Path $projFull '.df-template-origin.json'
    $originObj = $Plan.origin
    $latestManaged = $Plan.sourceFiles
    $revision = $check.latestCommitSha
    $staged = [ordered]@{}
    try {
        # Prepare every payload on the destination volume before touching any
        # target. Use the original decision and hashes, never a second tree scan.
        foreach ($rel in (@($check.fastForward) + @($check.newInTemplate))) {
            $tmp = Join-Path $projFull ('.tf-upg-' + [guid]::NewGuid().ToString('N'))
            $inputStream = [IO.File]::OpenRead($latestManaged[$rel]['fullPath'])
            try {
                $output = [IO.File]::Open($tmp, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
                try {
                    $staged[$rel] = $tmp
                    $inputStream.CopyTo($output)
                } finally { $output.Dispose() }
            } finally { $inputStream.Dispose() }
            Assert-TfSnapshotFile -Path $tmp -ExpectedSha256 $latestManaged[$rel]['sha256']
        }
        foreach ($rel in $ApplyPrune) {
            $inputPath = Join-Path $check.templateRoot $rel
            Assert-TfSnapshotFile -Path $inputPath -ExpectAbsent
        }

        [void][IO.Directory]::CreateDirectory($backupDir)
        $originRaw = [IO.File]::ReadAllText($originPath, $script:TfUtf8NoBom)
        Write-TfAtomicUtf8Lf -Path (Join-Path $backupDir 'origin.prev.json') -Content $originRaw

        $backedUp = [Collections.Generic.List[string]]::new()
        $preUpgradeHashes = [ordered]@{}
        $expectedPostHashes = [ordered]@{}
        foreach ($rel in (@($check.fastForward) + @($applyPrune))) {
            $localFile = Join-Path $projFull ($rel.Replace('/', '\'))
            if ([IO.File]::Exists($localFile)) {
                $bakTarget = Join-Path $backupDir ('files\' + $rel.Replace('/', '\'))
                $bakParent = Split-Path -Parent $bakTarget
                if (-not [IO.Directory]::Exists($bakParent)) { [void][IO.Directory]::CreateDirectory($bakParent) }
                $bakBytes = [IO.File]::ReadAllBytes($localFile)
                [IO.File]::WriteAllBytes($bakTarget, $bakBytes)
                $preUpgradeHashes[$rel] = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($bakBytes)).ToLowerInvariant()
                $backedUp.Add($rel)
            }
        }
        foreach ($rel in (@($check.fastForward) + @($check.newInTemplate))) {
            $expectedPostHashes[$rel] = [string]$latestManaged[$rel]['sha256']
        }
        foreach ($rel in $applyPrune) {
            $expectedPostHashes[$rel] = $null
        }

        $manifestObj = [ordered]@{
            schemaVersion      = 2
            backupId           = $backupId
            createdAtUtc       = [DateTime]::UtcNow.ToString('o')
            fromVersion        = $check.baseVersion
            toVersion          = $check.latestVersion
            overwrittenFiles   = @($backedUp)
            addedFiles         = @($check.newInTemplate)
            removedFiles       = @($applyPrune)
            preUpgradeHashes   = $preUpgradeHashes
            expectedPostHashes = $expectedPostHashes
        }
        Write-TfAtomicUtf8Lf -Path (Join-Path $backupDir 'backup-manifest.json') -Content ($manifestObj | ConvertTo-Json -Depth 6)

        foreach ($rel in (@($check.fastForward) + @($check.newInTemplate))) {
            $dstFile = Assert-TfLocalPath -Path (Join-Path $projFull ($rel.Replace('/', '\'))) -MustExist $false
            $dstParent = Split-Path -Parent $dstFile
            if (-not [IO.Directory]::Exists($dstParent)) { [void][IO.Directory]::CreateDirectory($dstParent) }
            [IO.File]::Move($staged[$rel], $dstFile, $true)
            $staged.Remove($rel)
            $originObj['managedFiles'][$rel] = [string]$latestManaged[$rel]['sha256']
        }

        foreach ($rel in $applyPrune) {
            $dstFile = Join-Path $projFull ($rel.Replace('/', '\'))
            if ([IO.File]::Exists($dstFile)) { [IO.File]::Delete($dstFile) }
            if ($originObj['managedFiles'].Contains($rel)) {
                $originObj['managedFiles'].Remove($rel)
            }
        }

        # Preserve prior base SHA-256 on localOnlyModified so df template diff continues tracking them.
        $originObj['templateVersion'] = $check.latestVersion
        $originObj['templateCommitSha'] = $revision
        if ($originObj.Contains('templateCommitState')) {
            $originObj['templateCommitState'] = if ($revision -ceq ('0' * 40)) { 'unavailable' } else { 'available' }
        }
        $originObj['stampedAtUtc'] = [DateTime]::UtcNow.ToString('o')
        Write-TfAtomicUtf8Lf -Path $originPath -Content ($originObj | ConvertTo-Json -Depth 6)
    } finally {
        foreach ($tmp in $staged.Values) {
            if ([IO.File]::Exists($tmp)) { Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue }
        }
    }
}

function Restore-DfTemplateRollback {
    <#
    .SYNOPSIS
    Restores managed template files and .df-template-origin.json from a pre-upgrade snapshot, failing closed on post-upgrade local edits unless -Force is set.
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$ProjectRoot,
        [Parameter(Mandatory)][string]$BackupId,
        [switch]$Force,
        [switch]$DryRun
    )

    if ($BackupId -cnotmatch '^UPG-[0-9]{8}-[0-9]{6}-[a-f0-9]{4}$') {
        throw "TEMPLATE_ROLLBACK_INVALID_ID:$BackupId"
    }
    $projFull = Assert-TfLocalPath -Path $ProjectRoot -MustExist $true
    $backupDir = Assert-TfLocalPath -Path (Join-Path $projFull ("data/template-feedback/upgrade-backups/$BackupId")) -MustExist $true
    $manifestPath = Assert-TfLocalPath -Path (Join-Path $backupDir 'backup-manifest.json') -MustExist $true
    $prevOriginPath = Assert-TfLocalPath -Path (Join-Path $backupDir 'origin.prev.json') -MustExist $true

    $manifest = ([IO.File]::ReadAllText($manifestPath, $script:TfUtf8NoBom)) | ConvertFrom-Json -AsHashtable
    $prevOriginRaw = [IO.File]::ReadAllText($prevOriginPath, $script:TfUtf8NoBom)
    $currentOriginPath = Join-Path $projFull '.df-template-origin.json'
    $currentManagedHashes = @{}
    if ([IO.File]::Exists($currentOriginPath)) {
        $curOrigin = ([IO.File]::ReadAllText($currentOriginPath, $script:TfUtf8NoBom)) | ConvertFrom-Json -AsHashtable
        if ($curOrigin -is [Collections.IDictionary] -and $curOrigin.Contains('managedFiles') -and $curOrigin['managedFiles'] -is [Collections.IDictionary]) {
            $currentManagedHashes = $curOrigin['managedFiles']
        }
    }
    $preHashes = if ($manifest.Contains('preUpgradeHashes') -and $manifest['preUpgradeHashes'] -is [Collections.IDictionary]) { $manifest['preUpgradeHashes'] } else { @{} }
    $postHashes = if ($manifest.Contains('expectedPostHashes') -and $manifest['expectedPostHashes'] -is [Collections.IDictionary]) { $manifest['expectedPostHashes'] } else { @{} }

    $conflicts = [Collections.Generic.List[object]]::new()
    $restoreSources = [ordered]@{}
    foreach ($relObj in @($manifest['overwrittenFiles'])) {
        $rel = [string]$relObj
        $bakSrc = Assert-TfLocalPath -Path (Join-Path $backupDir ('files\' + $rel.Replace('/', '\'))) -MustExist $true
        $bakHash = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([IO.File]::ReadAllBytes($bakSrc))).ToLowerInvariant()
        if ($preHashes.Contains($rel) -and $preHashes[$rel] -is [string] -and $bakHash -cne [string]$preHashes[$rel]) {
            throw "TEMPLATE_ROLLBACK_BACKUP_CORRUPTED:$rel"
        }
        $restoreSources[$rel] = $bakSrc
        if (-not $Force) {
            $expectedPost = if ($postHashes.Contains($rel)) { $postHashes[$rel] } elseif ($currentManagedHashes.Contains($rel)) { $currentManagedHashes[$rel] } else { $null }
            $dstFile = Assert-TfLocalPath -Path (Join-Path $projFull ($rel.Replace('/', '\'))) -MustExist $false
            if ([IO.File]::Exists($dstFile)) {
                $curHash = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([IO.File]::ReadAllBytes($dstFile))).ToLowerInvariant()
                $isExpectedRemoved = ($null -eq $expectedPost)
                $matchesPost = (-not $isExpectedRemoved) -and ($curHash -ceq [string]$expectedPost)
                $matchesPre = ($curHash -ceq $bakHash)
                if (-not $matchesPost -and -not $matchesPre) {
                    $conflicts.Add([pscustomobject][ordered]@{ path = $rel; reason = 'modified_since_upgrade' })
                }
            } elseif ($null -ne $expectedPost) {
                $conflicts.Add([pscustomobject][ordered]@{ path = $rel; reason = 'deleted_since_upgrade' })
            }
        }
    }

    foreach ($relObj in @($manifest['addedFiles'])) {
        $rel = [string]$relObj
        if (-not $Force) {
            $expectedPost = if ($postHashes.Contains($rel)) { [string]$postHashes[$rel] } elseif ($currentManagedHashes.Contains($rel)) { [string]$currentManagedHashes[$rel] } else { $null }
            $dstFile = Assert-TfLocalPath -Path (Join-Path $projFull ($rel.Replace('/', '\'))) -MustExist $false
            if ([IO.File]::Exists($dstFile)) {
                $curHash = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([IO.File]::ReadAllBytes($dstFile))).ToLowerInvariant()
                if (-not [string]::IsNullOrWhiteSpace($expectedPost) -and $curHash -cne $expectedPost) {
                    $conflicts.Add([pscustomobject][ordered]@{ path = $rel; reason = 'added_file_modified_since_upgrade' })
                } elseif ([string]::IsNullOrWhiteSpace($expectedPost)) {
                    $conflicts.Add([pscustomobject][ordered]@{ path = $rel; reason = 'added_file_unverified_hash' })
                }
            }
        }
    }

    foreach ($relObj in @($manifest['removedFiles'])) {
        $rel = [string]$relObj
        if (-not $Force) {
            $dstFile = Assert-TfLocalPath -Path (Join-Path $projFull ($rel.Replace('/', '\'))) -MustExist $false
            if ([IO.File]::Exists($dstFile)) {
                $bakHash = $null
                if ($restoreSources.Contains($rel)) {
                    $bakHash = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([IO.File]::ReadAllBytes($restoreSources[$rel]))).ToLowerInvariant()
                }
                $curHash = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([IO.File]::ReadAllBytes($dstFile))).ToLowerInvariant()
                if (-not $bakHash -or $curHash -cne $bakHash) {
                    $conflicts.Add([pscustomobject][ordered]@{ path = $rel; reason = 'removed_file_recreated_since_upgrade' })
                }
            }
        }
    }

    if ($conflicts.Count -gt 0 -and -not $Force) {
        if ($DryRun) {
            return [pscustomobject][ordered]@{
                status          = 'conflict'
                projectRoot     = $projFull
                backupId        = $BackupId
                restoredVersion = [string]$manifest['fromVersion']
                hasConflicts    = $true
                conflicts       = @($conflicts)
                restoredFiles   = @()
                removedAdded    = @()
            }
        }
        $msg = ($conflicts | ForEach-Object { "$($_.path)($($_.reason))" }) -join ','
        throw "TEMPLATE_ROLLBACK_CONFLICTS:$msg"
    }

    $restored = [Collections.Generic.List[string]]::new()
    $removedAdded = [Collections.Generic.List[string]]::new()

    if (-not $DryRun) {
        $stagedRestore = [ordered]@{}
        try {
            foreach ($rel in $restoreSources.Keys) {
                $bakSrc = $restoreSources[$rel]
                $dstFile = Assert-TfLocalPath -Path (Join-Path $projFull ($rel.Replace('/', '\'))) -MustExist $false
                $dstParent = Split-Path -Parent $dstFile
                if (-not [IO.Directory]::Exists($dstParent)) { [void][IO.Directory]::CreateDirectory($dstParent) }
                $tmp = Join-Path $dstParent ('.tf-rb-' + [guid]::NewGuid().ToString('N'))
                [IO.File]::Copy($bakSrc, $tmp, $true)
                $stagedRestore[$rel] = @{ tmp = $tmp; dst = $dstFile }
            }
            foreach ($rel in $stagedRestore.Keys) {
                $entry = $stagedRestore[$rel]
                [IO.File]::Move($entry.tmp, $entry.dst, $true)
                $entry.tmp = $null
                $restored.Add($rel)
            }
            foreach ($relObj in @($manifest['addedFiles'])) {
                $rel = [string]$relObj
                $dstFile = Assert-TfLocalPath -Path (Join-Path $projFull ($rel.Replace('/', '\'))) -MustExist $false
                if ([IO.File]::Exists($dstFile)) {
                    [IO.File]::Delete($dstFile)
                    $removedAdded.Add($rel)
                }
            }
            Write-TfAtomicUtf8Lf -Path $currentOriginPath -Content $prevOriginRaw
        } finally {
            foreach ($entry in $stagedRestore.Values) {
                if ($entry.tmp -and [IO.File]::Exists($entry.tmp)) { Remove-Item -LiteralPath $entry.tmp -Force -ErrorAction SilentlyContinue }
            }
        }
    } else {
        foreach ($relObj in @($manifest['overwrittenFiles'])) { $restored.Add([string]$relObj) }
        foreach ($relObj in @($manifest['addedFiles'])) { $removedAdded.Add([string]$relObj) }
    }

    return [pscustomobject][ordered]@{
        status          = if ($DryRun) { 'dry_run' } else { 'rolled_back' }
        projectRoot     = $projFull
        backupId        = $BackupId
        restoredVersion = [string]$manifest['fromVersion']
        hasConflicts    = $false
        conflicts       = @()
        restoredFiles   = @($restored)
        removedAdded    = @($removedAdded)
    }
}
