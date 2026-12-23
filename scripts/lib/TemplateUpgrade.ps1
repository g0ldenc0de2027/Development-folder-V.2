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
    $hasRemoveConflicts = ($removeConflicts.Count -gt 0)
    $manualResolutionRequired = ($hasConflicts -or $hasRemoveConflicts)
    $hasUpdates = ($fastForward.Count -gt 0 -or $newInTemplate.Count -gt 0 -or $safeRemovals.Count -gt 0)
    $status = if ($hasConflicts) {
        'conflicts_detected'
    } elseif ($hasRemoveConflicts) {
        'manual_resolution_required'
    } elseif ($hasUpdates) {
        'updates_available'
    } else {
        'up_to_date'
    }

    $summary = [pscustomobject][ordered]@{
        status                   = $status
        projectRoot              = $projFull
        templateRoot             = $resolvedTpl.path
        baseVersion              = [string]$origin['templateVersion']
        baseCommitSha            = [string]$origin['templateCommitSha']
        latestVersion            = $latestMeta.version
        latestCommitSha          = $latestMeta.commitSha
        hasUpdates               = $hasUpdates
        hasConflicts             = $hasConflicts
        hasRemoveConflicts       = $hasRemoveConflicts
        manualResolutionRequired = $manualResolutionRequired
        unchangedCount           = $unchanged.Count
        fastForward              = @($fastForward)
        newInTemplate            = @($newInTemplate)
        localOnlyModified        = @($localOnlyModified)
        conflicts                = @($conflicts)
        safeRemovals             = @($safeRemovals)
        removeConflicts          = @($removeConflicts)
    }
    # Internal only: bind decisions to the measured files, without publishing
    # the manifest or file paths in the preview.
    return @{ summary = $summary; sourceFiles = $latestManaged; origin = $origin }
}

function Get-TfUpgradeJournalPath {
    param([Parameter(Mandatory)][string]$ProjectRoot)
    return (Join-Path $ProjectRoot 'data/template-feedback/upgrade-journal.json')
}

function Get-TfFileSha256OrNull {
    param([Parameter(Mandatory)][string]$FilePath)
    if (-not [IO.File]::Exists($FilePath)) { return $null }
    return [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([IO.File]::ReadAllBytes($FilePath))).ToLowerInvariant()
}

function Copy-TfFileAtomic {
    param(
        [Parameter(Mandatory)][string]$SourcePath,
        [Parameter(Mandatory)][string]$DestinationPath
    )
    $dstParent = Split-Path -Parent $DestinationPath
    if (-not [IO.Directory]::Exists($dstParent)) {
        [void][IO.Directory]::CreateDirectory($dstParent)
    }
    $tmp = Join-Path $dstParent ('.tf-atom-' + [guid]::NewGuid().ToString('N'))
    try {
        [IO.File]::Copy($SourcePath, $tmp, $true)
        [IO.File]::Move($tmp, $DestinationPath, $true)
        $tmp = $null
    } finally {
        if ($tmp -and [IO.File]::Exists($tmp)) {
            Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue
        }
    }
}

function Restore-TfPendingUpgradeJournal {
    param(
        [Parameter(Mandatory)][string]$ProjectRoot,
        [switch]$DryRun
    )
    $journalPath = Get-TfUpgradeJournalPath -ProjectRoot $ProjectRoot
    if (-not [IO.File]::Exists($journalPath)) {
        return
    }
    $journal = ([IO.File]::ReadAllText($journalPath, $script:TfUtf8NoBom)) | ConvertFrom-Json -AsHashtable
    $backupId = [string]$journal['backupId']
    $state = [string]$journal['state']
    if ($state -notin @('in_progress', 'failed_partial')) {
        [IO.File]::Delete($journalPath)
        return
    }
    if ($DryRun) {
        throw "TEMPLATE_UPGRADE_INCOMPLETE_JOURNAL:$backupId"
    }

    $operation = [string]$journal['operation']
    $backupDir = Assert-TfLocalPath -Path ([string]$journal['backupDir']) -MustExist $true
    $manifestPath = Assert-TfLocalPath -Path (Join-Path $backupDir 'backup-manifest.json') -MustExist $true
    $prevOriginPath = Assert-TfLocalPath -Path (Join-Path $backupDir 'origin.prev.json') -MustExist $true
    $originPath = Join-Path $ProjectRoot '.df-template-origin.json'
    $manifest = ([IO.File]::ReadAllText($manifestPath, $script:TfUtf8NoBom)) | ConvertFrom-Json -AsHashtable
    $postHashes = if ($manifest.Contains('expectedPostHashes') -and $manifest['expectedPostHashes'] -is [Collections.IDictionary]) { $manifest['expectedPostHashes'] } else { @{} }

    try {
        if ($operation -ceq 'upgrade') {
            foreach ($relObj in @($manifest['overwrittenFiles'])) {
                $rel = [string]$relObj
                $bakSrc = Assert-TfLocalPath -Path (Join-Path $backupDir ('files\' + $rel.Replace('/', '\'))) -MustExist $true
                $dstFile = Assert-TfLocalPath -Path (Join-Path $ProjectRoot ($rel.Replace('/', '\'))) -MustExist $false
                Copy-TfFileAtomic -SourcePath $bakSrc -DestinationPath $dstFile
            }
            foreach ($relObj in @($manifest['addedFiles'])) {
                $rel = [string]$relObj
                $dstFile = Assert-TfLocalPath -Path (Join-Path $ProjectRoot ($rel.Replace('/', '\'))) -MustExist $false
                if ([IO.File]::Exists($dstFile)) {
                    $curHash = Get-TfFileSha256OrNull -FilePath $dstFile
                    $expectedHash = if ($postHashes.Contains($rel)) { [string]$postHashes[$rel] } else { $null }
                    if (-not [string]::IsNullOrWhiteSpace($expectedHash) -and $curHash -ceq $expectedHash) {
                        [IO.File]::Delete($dstFile)
                    }
                }
            }
            $prevOriginRaw = [IO.File]::ReadAllText($prevOriginPath, $script:TfUtf8NoBom)
            Write-TfAtomicUtf8Lf -Path $originPath -Content $prevOriginRaw
            $manifest['state'] = 'compensated'
            Write-TfAtomicUtf8Lf -Path $manifestPath -Content ($manifest | ConvertTo-Json -Depth 6)
            [IO.File]::Delete($journalPath)
        } elseif ($operation -ceq 'rollback') {
            $stageDir = if ($journal.Contains('stageDir') -and -not [string]::IsNullOrWhiteSpace([string]$journal['stageDir'])) {
                [string]$journal['stageDir']
            } else {
                $null
            }
            foreach ($relObj in @($manifest['overwrittenFiles'])) {
                $rel = [string]$relObj
                $bakSrc = Assert-TfLocalPath -Path (Join-Path $backupDir ('files\' + $rel.Replace('/', '\'))) -MustExist $true
                $dstFile = Assert-TfLocalPath -Path (Join-Path $ProjectRoot ($rel.Replace('/', '\'))) -MustExist $false
                Copy-TfFileAtomic -SourcePath $bakSrc -DestinationPath $dstFile
            }
            $expectedPostHashes = if ($manifest.Contains('expectedPostHashes') -and $manifest['expectedPostHashes'] -is [Collections.IDictionary]) { $manifest['expectedPostHashes'] } else { @{} }
            $isForce = ($journal.Contains('force') -and [bool]$journal['force'])
            $preservedUserFiles = [Collections.Generic.List[string]]::new()
            foreach ($relObj in @($manifest['addedFiles'])) {
                $rel = [string]$relObj
                $dstFile = Assert-TfLocalPath -Path (Join-Path $ProjectRoot ($rel.Replace('/', '\'))) -MustExist $false
                if ([IO.File]::Exists($dstFile)) {
                    $curHash = Get-TfFileSha256OrNull -FilePath $dstFile
                    if ($isForce -or ($expectedPostHashes.Contains($rel) -and $curHash -ceq [string]$expectedPostHashes[$rel])) {
                        [IO.File]::Delete($dstFile)
                    } else {
                        $preservedUserFiles.Add($rel)
                    }
                }
            }
            $checkedStage = $null
            if ($stageDir -and [IO.Directory]::Exists($stageDir)) {
                $checkedStage = Assert-TfLocalPath -Path $stageDir -MustExist $true
                $stageParentExpected = [IO.Path]::GetFullPath((Join-Path $ProjectRoot 'data/template-feedback')).TrimEnd('\')
                $stageLeaf = [IO.Path]::GetFileName($checkedStage)
                if (([IO.Path]::GetDirectoryName($checkedStage).TrimEnd('\') -ine $stageParentExpected) -or ($stageLeaf -cnotmatch '^\.rb-stage-[a-f0-9]{32}$')) {
                    throw "TEMPLATE_ROLLBACK_STAGE_OUTSIDE_ROOT:$checkedStage"
                }
            }
            $prevOriginRaw = [IO.File]::ReadAllText($prevOriginPath, $script:TfUtf8NoBom)
            Write-TfAtomicUtf8Lf -Path $originPath -Content $prevOriginRaw
            if ($preservedUserFiles.Count -gt 0) {
                $manifest['state'] = 'rolled_back_partial'
                $manifest['preservedUserFiles'] = @($preservedUserFiles)
            } else {
                $manifest['state'] = 'rolled_back'
            }
            Write-TfAtomicUtf8Lf -Path $manifestPath -Content ($manifest | ConvertTo-Json -Depth 6)
            [IO.File]::Delete($journalPath)
            if ($checkedStage -and [IO.Directory]::Exists($checkedStage)) {
                Remove-Item -LiteralPath $checkedStage -Recurse -Force -ErrorAction SilentlyContinue
            }
        } else {
            throw "TEMPLATE_UPGRADE_UNKNOWN_JOURNAL_OP:$operation"
        }
    } catch {
        $journal['state'] = 'failed_partial'
        $journal['lastError'] = $_.Exception.Message
        $journal['updatedAtUtc'] = [DateTime]::UtcNow.ToString('o')
        Write-TfAtomicUtf8Lf -Path $journalPath -Content ($journal | ConvertTo-Json -Depth 6)
        throw "TEMPLATE_UPGRADE_RECOVERY_FAILED:${backupId}:$($_.Exception.Message)"
    }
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

    $projFullPre = Assert-TfLocalPath -Path $ProjectRoot -MustExist $true
    Restore-TfPendingUpgradeJournal -ProjectRoot $projFullPre -DryRun:$DryRun

    $plan = Get-TfUpdatePlan -ProjectRoot $projFullPre -TemplateRoot $TemplateRoot
    $check = $plan.summary
    if (@($check.conflicts).Count -gt 0 -or ($PruneRemoved -and @($check.removeConflicts).Count -gt 0)) {
        throw ("TEMPLATE_UPGRADE_CONFLICTS:" + ((@($check.conflicts) + @($check.removeConflicts)) -join ','))
    }

    $applyPrune = @(if ($PruneRemoved) { $check.safeRemovals })
    if (@($check.fastForward).Count -eq 0 -and @($check.newInTemplate).Count -eq 0 -and $applyPrune.Count -eq 0) {
        $hasRemConflicts = @($check.removeConflicts).Count -gt 0
        return [pscustomobject][ordered]@{
            status                   = if ($hasRemConflicts) { 'manual_resolution_required' } else { 'up_to_date' }
            projectRoot              = $check.projectRoot
            templateVersion          = $check.latestVersion
            backupId                 = $null
            manualResolutionRequired = $hasRemConflicts
            removeConflicts          = @($check.removeConflicts)
            updatedFiles             = @()
            addedFiles               = @()
            removedFiles             = @()
            preservedLocal           = @($check.localOnlyModified)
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

        $parentOriginSha256 = Get-TfFileSha256OrNull -FilePath $originPath
        $parentBackupId = if ($originObj.Contains('lastUpgradeBackupId') -and -not [string]::IsNullOrWhiteSpace([string]$originObj['lastUpgradeBackupId'])) {
            [string]$originObj['lastUpgradeBackupId']
        } else {
            $null
        }
        $manifestPath = Join-Path $backupDir 'backup-manifest.json'
        $journalPath = Get-TfUpgradeJournalPath -ProjectRoot $projFull
        $manifestObj = [ordered]@{
            schemaVersion      = 3
            state              = 'in_progress'
            backupId           = $backupId
            parentBackupId     = $parentBackupId
            parentOriginSha256 = $parentOriginSha256
            targetOriginSha256 = $null
            createdAtUtc       = [DateTime]::UtcNow.ToString('o')
            fromVersion        = $check.baseVersion
            toVersion          = $check.latestVersion
            overwrittenFiles   = @($backedUp)
            addedFiles         = @($check.newInTemplate)
            removedFiles       = @($applyPrune)
            preUpgradeHashes   = $preUpgradeHashes
            expectedPostHashes = $expectedPostHashes
        }
        Write-TfAtomicUtf8Lf -Path $manifestPath -Content ($manifestObj | ConvertTo-Json -Depth 6)

        $journalObj = [ordered]@{
            schemaVersion      = 1
            operation          = 'upgrade'
            state              = 'in_progress'
            backupId           = $backupId
            backupDir          = $backupDir
            parentOriginSha256 = $parentOriginSha256
            startedAtUtc       = [DateTime]::UtcNow.ToString('o')
        }
        Write-TfAtomicUtf8Lf -Path $journalPath -Content ($journalObj | ConvertTo-Json -Depth 6)

        $appliedOverwrites = [Collections.Generic.List[string]]::new()
        $appliedAdds = [Collections.Generic.List[string]]::new()
        $appliedPrunes = [Collections.Generic.List[string]]::new()
        $originWritten = $false
        $fastForwardSet = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
        foreach ($rel in @($check.fastForward)) { [void]$fastForwardSet.Add([string]$rel) }

        try {
            foreach ($rel in (@($check.fastForward) + @($check.newInTemplate))) {
                $dstFile = Assert-TfLocalPath -Path (Join-Path $projFull ($rel.Replace('/', '\'))) -MustExist $false
                $dstParent = Split-Path -Parent $dstFile
                if (-not [IO.Directory]::Exists($dstParent)) { [void][IO.Directory]::CreateDirectory($dstParent) }
                [IO.File]::Move($staged[$rel], $dstFile, $true)
                $staged.Remove($rel)
                if ($fastForwardSet.Contains([string]$rel)) {
                    $appliedOverwrites.Add([string]$rel)
                } else {
                    $appliedAdds.Add([string]$rel)
                }
                $originObj['managedFiles'][$rel] = [string]$latestManaged[$rel]['sha256']
            }

            foreach ($rel in $applyPrune) {
                $dstFile = Join-Path $projFull ($rel.Replace('/', '\'))
                if ([IO.File]::Exists($dstFile)) {
                    [IO.File]::Delete($dstFile)
                    $appliedPrunes.Add([string]$rel)
                }
                if ($originObj['managedFiles'].Contains($rel)) {
                    $originObj['managedFiles'].Remove($rel)
                }
            }

            # Preserve prior base SHA-256 on localOnlyModified so df template diff continues tracking them.
            $originObj['templateVersion'] = $check.latestVersion
            $originObj['templateCommitSha'] = $revision
            $originObj['lastUpgradeBackupId'] = $backupId
            $originObj['parentOriginSha256'] = $parentOriginSha256
            if ($originObj.Contains('templateCommitState')) {
                $originObj['templateCommitState'] = if ($revision -ceq ('0' * 40)) { 'unavailable' } else { 'available' }
            }
            $originObj['stampedAtUtc'] = [DateTime]::UtcNow.ToString('o')
            Write-TfAtomicUtf8Lf -Path $originPath -Content ($originObj | ConvertTo-Json -Depth 6)
            $originWritten = $true

            $manifestObj['state'] = 'committed'
            $manifestObj['targetOriginSha256'] = Get-TfFileSha256OrNull -FilePath $originPath
            Write-TfAtomicUtf8Lf -Path $manifestPath -Content ($manifestObj | ConvertTo-Json -Depth 6)
            if ([IO.File]::Exists($journalPath)) { [IO.File]::Delete($journalPath) }
        } catch {
            $origErr = $_
            $compOk = $true
            try {
                foreach ($rel in ($appliedOverwrites + $appliedPrunes)) {
                    $bakSrc = Join-Path $backupDir ('files\' + $rel.Replace('/', '\'))
                    if ([IO.File]::Exists($bakSrc)) {
                        $dstFile = Assert-TfLocalPath -Path (Join-Path $projFull ($rel.Replace('/', '\'))) -MustExist $false
                        Copy-TfFileAtomic -SourcePath $bakSrc -DestinationPath $dstFile
                    }
                }
                foreach ($rel in $appliedAdds) {
                    $dstFile = Assert-TfLocalPath -Path (Join-Path $projFull ($rel.Replace('/', '\'))) -MustExist $false
                    if ([IO.File]::Exists($dstFile)) { [IO.File]::Delete($dstFile) }
                }
                if ($originWritten) {
                    $prevOriginFile = Join-Path $backupDir 'origin.prev.json'
                    if ([IO.File]::Exists($prevOriginFile)) {
                        Write-TfAtomicUtf8Lf -Path $originPath -Content ([IO.File]::ReadAllText($prevOriginFile, $script:TfUtf8NoBom))
                    }
                }
            } catch {
                $compOk = $false
            }
            if ($compOk) {
                $manifestObj['state'] = 'rolled_back_on_error'
                Write-TfAtomicUtf8Lf -Path $manifestPath -Content ($manifestObj | ConvertTo-Json -Depth 6)
                if ([IO.File]::Exists($journalPath)) { [IO.File]::Delete($journalPath) }
            } else {
                $journalObj['state'] = 'failed_partial'
                $journalObj['lastError'] = $origErr.Exception.Message
                Write-TfAtomicUtf8Lf -Path $journalPath -Content ($journalObj | ConvertTo-Json -Depth 6)
            }
            throw $origErr
        }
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
    $journalPath = Get-TfUpgradeJournalPath -ProjectRoot $projFull
    if (-not $DryRun -and [IO.File]::Exists($journalPath)) {
        $pendingJournal = ([IO.File]::ReadAllText($journalPath, $script:TfUtf8NoBom)) | ConvertFrom-Json -AsHashtable
        if ([string]$pendingJournal['backupId'] -ceq $BackupId -and [string]$pendingJournal['operation'] -ceq 'rollback' -and [string]$pendingJournal['state'] -ceq 'failed_partial') {
            throw ('TEMPLATE_ROLLBACK_RECOVERY_REQUIRED:' + $BackupId)
        }
        Restore-TfPendingUpgradeJournal -ProjectRoot $projFull
    }
    $backupDir = Assert-TfLocalPath -Path (Join-Path $projFull ("data/template-feedback/upgrade-backups/$BackupId")) -MustExist $true
    $manifestPath = Assert-TfLocalPath -Path (Join-Path $backupDir 'backup-manifest.json') -MustExist $true
    $prevOriginPath = Assert-TfLocalPath -Path (Join-Path $backupDir 'origin.prev.json') -MustExist $true

    $manifest = ([IO.File]::ReadAllText($manifestPath, $script:TfUtf8NoBom)) | ConvertFrom-Json -AsHashtable
    if ($manifest.Contains('state') -and [string]$manifest['state'] -in @('in_progress', 'rolled_back_on_error', 'compensated', 'rolled_back')) {
        throw "TEMPLATE_ROLLBACK_INCOMPLETE_BACKUP:$BackupId"
    }
    $prevOriginRaw = [IO.File]::ReadAllText($prevOriginPath, $script:TfUtf8NoBom)
    $currentOriginPath = Join-Path $projFull '.df-template-origin.json'
    $curOrigin = $null
    $currentManagedHashes = @{}
    if ([IO.File]::Exists($currentOriginPath)) {
        $curOrigin = ([IO.File]::ReadAllText($currentOriginPath, $script:TfUtf8NoBom)) | ConvertFrom-Json -AsHashtable
        if ($curOrigin -is [Collections.IDictionary] -and $curOrigin.Contains('managedFiles') -and $curOrigin['managedFiles'] -is [Collections.IDictionary]) {
            $currentManagedHashes = $curOrigin['managedFiles']
        }
    }

    # Verify upgrade lineage even under -Force so out-of-order rollbacks never orphan newer files.
    $curOriginSha = Get-TfFileSha256OrNull -FilePath $currentOriginPath
    $hasTargetOrigin = ($manifest.Contains('targetOriginSha256') -and -not [string]::IsNullOrWhiteSpace([string]$manifest['targetOriginSha256']))
    if ($hasTargetOrigin) {
        if ($curOriginSha -cne [string]$manifest['targetOriginSha256']) {
            throw "TEMPLATE_ROLLBACK_LINEAGE_MISMATCH:$BackupId"
        }
    }
    $hasLastUpgrade = ($curOrigin -is [Collections.IDictionary] -and $curOrigin.Contains('lastUpgradeBackupId') -and -not [string]::IsNullOrWhiteSpace([string]$curOrigin['lastUpgradeBackupId']))
    if (-not $hasTargetOrigin -and $manifest.Contains('toVersion') -and $curOrigin -is [Collections.IDictionary] -and $curOrigin.Contains('templateVersion') -and ([string]$curOrigin['templateVersion'] -cne [string]$manifest['toVersion'])) {
        throw "TEMPLATE_ROLLBACK_LINEAGE_MISMATCH:$BackupId"
    }
    if ($hasLastUpgrade) {
        if ([string]$curOrigin['lastUpgradeBackupId'] -cne $BackupId) {
            throw "TEMPLATE_ROLLBACK_LINEAGE_MISMATCH:$BackupId"
        }
    }
    if (-not $hasTargetOrigin -and -not $hasLastUpgrade -and -not $Force) {
        throw "TEMPLATE_ROLLBACK_LEGACY_LINEAGE_UNVERIFIED:$BackupId"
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
        $rbStageDir = Join-Path $projFull ('data/template-feedback/.rb-stage-' + [guid]::NewGuid().ToString('N'))
        $stagedRestore = [ordered]@{}
        $rbTouchedRestores = [Collections.Generic.List[string]]::new()
        $rbTouchedDeletes = [Collections.Generic.List[string]]::new()
        $originRestored = $false
        $rbExistedBefore = @{}
        $rbJournal = [ordered]@{
            schemaVersion = 1
            operation     = 'rollback'
            state         = 'in_progress'
            backupId      = $BackupId
            backupDir     = $backupDir
            stageDir      = $rbStageDir
            force         = [bool]$Force
            startedAtUtc  = [DateTime]::UtcNow.ToString('o')
        }
        try {
            [void][IO.Directory]::CreateDirectory($rbStageDir)
            # Snapshot pre-rollback state so a mid-rollback IOException compensates cleanly.
            foreach ($relObj in (@($restoreSources.Keys) + @($manifest['addedFiles']))) {
                $rel = [string]$relObj
                if ($rbExistedBefore.ContainsKey($rel)) { continue }
                $dstFile = Assert-TfLocalPath -Path (Join-Path $projFull ($rel.Replace('/', '\'))) -MustExist $false
                if ([IO.File]::Exists($dstFile)) {
                    $stageCopy = Join-Path $rbStageDir ('files\' + $rel.Replace('/', '\'))
                    $stageParent = Split-Path -Parent $stageCopy
                    if (-not [IO.Directory]::Exists($stageParent)) { [void][IO.Directory]::CreateDirectory($stageParent) }
                    [IO.File]::Copy($dstFile, $stageCopy, $true)
                    $rbExistedBefore[$rel] = $stageCopy
                } else {
                    $rbExistedBefore[$rel] = $null
                }
            }
            if ([IO.File]::Exists($currentOriginPath)) {
                [IO.File]::Copy($currentOriginPath, (Join-Path $rbStageDir 'origin.cur.json'), $true)
            }
            Write-TfAtomicUtf8Lf -Path $journalPath -Content ($rbJournal | ConvertTo-Json -Depth 6)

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
                $rbTouchedRestores.Add([string]$rel)
                $restored.Add($rel)
            }
            foreach ($relObj in @($manifest['addedFiles'])) {
                $rel = [string]$relObj
                $dstFile = Assert-TfLocalPath -Path (Join-Path $projFull ($rel.Replace('/', '\'))) -MustExist $false
                if ([IO.File]::Exists($dstFile)) {
                    [IO.File]::Delete($dstFile)
                    $rbTouchedDeletes.Add($rel)
                    $removedAdded.Add($rel)
                }
            }
            Write-TfAtomicUtf8Lf -Path $currentOriginPath -Content $prevOriginRaw
            $originRestored = $true

            $manifest['state'] = 'rolled_back'
            Write-TfAtomicUtf8Lf -Path $manifestPath -Content ($manifest | ConvertTo-Json -Depth 6)
            if ([IO.File]::Exists($journalPath)) { [IO.File]::Delete($journalPath) }
            if ([IO.Directory]::Exists($rbStageDir)) {
                Remove-Item -LiteralPath $rbStageDir -Recurse -Force -ErrorAction SilentlyContinue
            }
        } catch {
            $origErr = $_
            $compOk = $true
            try {
                foreach ($rel in ($rbTouchedRestores + $rbTouchedDeletes)) {
                    $dstFile = Assert-TfLocalPath -Path (Join-Path $projFull ($rel.Replace('/', '\'))) -MustExist $false
                    $prevCopy = $rbExistedBefore[$rel]
                    if ($prevCopy -and [IO.File]::Exists($prevCopy)) {
                        Copy-TfFileAtomic -SourcePath $prevCopy -DestinationPath $dstFile
                    } elseif ([IO.File]::Exists($dstFile)) {
                        [IO.File]::Delete($dstFile)
                    }
                }
                if ($originRestored) {
                    $curOriginBak = Join-Path $rbStageDir 'origin.cur.json'
                    if ([IO.File]::Exists($curOriginBak)) {
                        Write-TfAtomicUtf8Lf -Path $currentOriginPath -Content ([IO.File]::ReadAllText($curOriginBak, $script:TfUtf8NoBom))
                    }
                }
            } catch {
                $compOk = $false
            }
            if ($compOk) {
                if ([IO.File]::Exists($journalPath)) { [IO.File]::Delete($journalPath) }
                if ([IO.Directory]::Exists($rbStageDir)) {
                    Remove-Item -LiteralPath $rbStageDir -Recurse -Force -ErrorAction SilentlyContinue
                }
            } else {
                $rbJournal['state'] = 'failed_partial'
                $rbJournal['lastError'] = $origErr.Exception.Message
                Write-TfAtomicUtf8Lf -Path $journalPath -Content ($rbJournal | ConvertTo-Json -Depth 6)
            }
            throw $origErr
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
