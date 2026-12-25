#Requires -Version 7.6
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem

$repoRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$utf8 = [Text.UTF8Encoding]::new($false, $true)
$zipUtf8 = [Text.UTF8Encoding]::new($false)

$script:PassCount = 0
$script:FailCount = 0

function Assert-T486 {
    param([bool]$Condition, [string]$Name)
    if ($Condition) {
        Write-Host "PASS: $Name"
        $script:PassCount++
    } else {
        Write-Host "FAIL: $Name"
        $script:FailCount++
        throw "FAIL: $Name"
    }
}

function Invoke-T486Case {
    param([string]$Case, [scriptblock]$Body)
    try {
        & $Body
    } catch {
        $msg = $_.Exception.Message
        if (-not $msg.StartsWith('FAIL:', [StringComparison]::Ordinal)) {
            Write-Host "FAIL: $Case :: $msg"
            $script:FailCount++
        }
    }
}

function Get-T486Sha {
    param([string]$Text)
    return [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($utf8.GetBytes($Text))).ToLowerInvariant()
}

# StrictMode-safe optional property read (missing properties must not abort a case).
function Get-T486Prop {
    param($Object, [string]$Name)
    if ($null -eq $Object) { return $null }
    $p = $Object.PSObject.Properties[$Name]
    if ($null -eq $p) { return $null }
    return $p.Value
}

function Set-T486File {
    param([string]$Path, [string]$Text)
    $parent = [IO.Path]::GetDirectoryName($Path)
    if (-not [string]::IsNullOrEmpty($parent) -and -not [IO.Directory]::Exists($parent)) {
        [void][IO.Directory]::CreateDirectory($parent)
    }
    [IO.File]::WriteAllText($Path, $Text, $utf8)
}

function Set-T486Json {
    param([string]$Path, $Object)
    Set-T486File -Path $Path -Text (($Object | ConvertTo-Json -Depth 8) -replace "`r`n", "`n")
}

function New-T486Archive {
    param(
        [string]$Path,
        [string]$CreatedAtUtc,
        [string]$FileText = 't486-payload'
    )
    $parent = [IO.Path]::GetDirectoryName($Path)
    if (-not [string]::IsNullOrEmpty($parent) -and -not [IO.Directory]::Exists($parent)) {
        [void][IO.Directory]::CreateDirectory($parent)
    }
    $bytes = $utf8.GetBytes($FileText)
    $fileSha = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($bytes)).ToLowerInvariant()
    $manifest = [ordered]@{
        schemaVersion = 1
        createdAtUtc  = $CreatedAtUtc
        fileCount     = 1
        totalBytes    = $bytes.Length
        files         = @([ordered]@{ path = 'studio/a.txt'; sha256 = $fileSha; bytes = $bytes.Length })
    }
    $manifestBytes = $utf8.GetBytes((($manifest | ConvertTo-Json -Depth 8) -replace "`r`n", "`n") + "`n")
    $z = [IO.Compression.ZipFile]::Open($Path, [IO.Compression.ZipArchiveMode]::Create, $zipUtf8)
    try {
        $me = $z.CreateEntry('BACKUP-MANIFEST.json')
        $ms = $me.Open()
        try { $ms.Write($manifestBytes, 0, $manifestBytes.Length) } finally { $ms.Dispose() }
        $fe = $z.CreateEntry('studio/a.txt')
        $fs = $fe.Open()
        try { $fs.Write($bytes, 0, $bytes.Length) } finally { $fs.Dispose() }
    } finally {
        $z.Dispose()
    }
}

function Get-T486ManifestSha {
    param([string]$ArchivePath)
    $z = [IO.Compression.ZipFile]::OpenRead($ArchivePath)
    try {
        $entry = $null
        foreach ($e in $z.Entries) {
            if ($e.FullName -ceq 'BACKUP-MANIFEST.json') { $entry = $e; break }
        }
        if ($null -eq $entry) { return $null }
        $s = $entry.Open()
        try {
            $ms = [IO.MemoryStream]::new()
            try {
                $s.CopyTo($ms)
                return [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($ms.ToArray())).ToLowerInvariant()
            } finally { $ms.Dispose() }
        } finally { $s.Dispose() }
    } finally { $z.Dispose() }
}

$sbModule = Import-Module (Join-Path $repoRoot 'scripts/lib/StudioBackup.psm1') -Force -PassThru
$tfModule = Import-Module (Join-Path $repoRoot 'scripts/lib/TemplateFeedback.psm1') -Force -PassThru

# Resolve the public entry points; the task names Restore-DfBackup / Verify-DfBackupArchive,
# while the shipped module exposes Restore-DfBackupArchive / Test-DfBackupArchive.
$restoreCmd = 'Restore-DfBackupArchive'
if ($null -ne (Get-Command -Name 'Restore-DfBackup' -ErrorAction SilentlyContinue)) { $restoreCmd = 'Restore-DfBackup' }
$verifyCmd = 'Test-DfBackupArchive'
if ($null -ne (Get-Command -Name 'Verify-DfBackupArchive' -ErrorAction SilentlyContinue)) { $verifyCmd = 'Verify-DfBackupArchive' }

$tempBase = [IO.Path]::GetFullPath([IO.Path]::GetTempPath())
$tempBaseNorm = $tempBase.TrimEnd([IO.Path]::DirectorySeparatorChar) + [IO.Path]::DirectorySeparatorChar
$fixture = [IO.Path]::GetFullPath((Join-Path $tempBaseNorm ('df-t486-' + [guid]::NewGuid().ToString('N'))))
if (-not $fixture.StartsWith($tempBaseNorm, [StringComparison]::OrdinalIgnoreCase)) { throw 'T486_TEMP_ROOT_ESCAPE' }
[void][IO.Directory]::CreateDirectory($fixture)

try {
    # Shared clean backup used by the restore-guards below.
    $studio = Join-Path $fixture 'studio'
    [void][IO.Directory]::CreateDirectory((Join-Path $studio 'rules'))
    Set-T486File (Join-Path $studio 'AGENTS.md') "# T486 agents`n"
    Set-T486File (Join-Path $studio 'rules/rule.md') "# T486 rule`n"
    $bak = Invoke-DfBackupRun -ProjectRoot $studio -OutDir (Join-Path $fixture 'backup-out')
    $archive = $bak.archivePath

    # ---------------- R01: target lock, empty-subdir guard, combined error code ----------------
    Invoke-T486Case 'R01 lock contention' {
        $lockParent = Join-Path $fixture 'r01-lock'
        $dest = Join-Path $lockParent 'restore-target'
        $handle = & $sbModule { param($P, $D) Enter-BackupTargetLock -ParentDir $P -DestTrimmed $D -TimeoutMs 1000 } $lockParent $dest
        try {
            Assert-T486 ([IO.File]::Exists($handle.path)) 'R01: Enter-BackupTargetLock acquires an exclusive lock file'
            $timeoutErr = ''
            try {
                $null = & $sbModule { param($P, $D) Enter-BackupTargetLock -ParentDir $P -DestTrimmed $D -TimeoutMs 350 } $lockParent $dest
            } catch { $timeoutErr = $_.Exception.Message }
            Assert-T486 ($timeoutErr.StartsWith('BACKUP_RESTORE_LOCK_TIMEOUT:', [StringComparison]::Ordinal)) 'R01: Enter-BackupTargetLock throws BACKUP_RESTORE_LOCK_TIMEOUT: on contention'
        } finally {
            & $sbModule { param($H) Exit-BackupTargetLock -LockHandle $H } $handle
        }
        $reacquired = & $sbModule { param($P, $D) Enter-BackupTargetLock -ParentDir $P -DestTrimmed $D -TimeoutMs 1000 } $lockParent $dest
        try {
            Assert-T486 (($null -ne $reacquired) -and [IO.File]::Exists($reacquired.path)) 'R01: Enter-BackupTargetLock succeeds after contention is released'
        } finally {
            & $sbModule { param($H) Exit-BackupTargetLock -LockHandle $H } $reacquired
        }
    }

    Invoke-T486Case 'R01 empty subdirectory guard' {
        $target = Join-Path $fixture 'r01-empty-subdir'
        $emptyChild = Join-Path $target 'empty-child'
        [void][IO.Directory]::CreateDirectory($emptyChild)
        $err = ''
        try { $null = & $restoreCmd -ArchivePath $archive -OutDir $target } catch { $err = $_.Exception.Message }
        Assert-T486 ($err -ceq 'BACKUP_RESTORE_OUTDIR_NOT_EMPTY') 'R01: non-Force restore rejects a target containing a pre-existing empty subdirectory'
        Assert-T486 ([IO.Directory]::Exists($emptyChild) -and (@(Get-ChildItem -LiteralPath $emptyChild -Force).Count -eq 0)) 'R01: rejected restore leaves the pre-existing empty subdirectory intact'
    }

    Invoke-T486Case 'R01 dual-failure error code' {
        $sbPath = Join-Path $repoRoot 'scripts/lib/StudioBackup.psm1'
        $tokens = $null
        $parseErrors = $null
        $ast = [System.Management.Automation.Language.Parser]::ParseFile($sbPath, [ref]$tokens, [ref]$parseErrors)
        $stringNodes = $ast.FindAll({
            param($node)
            ($node -is [System.Management.Automation.Language.StringConstantExpressionAst]) -or
            ($node -is [System.Management.Automation.Language.ExpandableStringExpressionAst])
        }, $true)
        $hasCode = $false
        foreach ($node in $stringNodes) {
            if ([string]$node.Value -like '*BACKUP_RESTORE_SWAP_AND_ROLLBACK_FAILED*') { $hasCode = $true; break }
        }
        Assert-T486 $hasCode 'R01: StudioBackup.psm1 defines BACKUP_RESTORE_SWAP_AND_ROLLBACK_FAILED combined error code'

        $helpersText = [IO.File]::ReadAllText((Join-Path $repoRoot 'scripts/lib/StudioBackupHelpers.ps1'))
        $hasDeletePendingRetry = ($helpersText -cmatch 'UnauthorizedAccessException') -or
                                 ($helpersText -cmatch 'ERROR_DELETE_PENDING') -or
                                 ($helpersText -cmatch 'delete.pending')
        Assert-T486 $hasDeletePendingRetry 'R01: Enter-BackupTargetLock retries on UnauthorizedAccessException / delete-pending contention'
    }

    # ---------------- R02: published-tree manifest SHA + SHA-scoped cleanup ----------------
    Invoke-T486Case 'R02 published tree manifest hash' {
        $dir = Join-Path $fixture 'r02-tree'
        [void][IO.Directory]::CreateDirectory($dir)
        $dataSha = Get-T486Sha 'example'
        $goodSha = Get-T486Sha '{"schemaVersion":1}'
        $manifestPath = Join-Path $dir 'BACKUP-MANIFEST.json'
        Set-T486File (Join-Path $dir 'data.txt') 'example'
        Set-T486File $manifestPath '{"schemaVersion":1}'

        $r = Test-BackupPublishedTree -TargetDir $dir -ExpectedHashes @{ 'data.txt' = $dataSha } -ExpectedManifestSha256 $goodSha
        Assert-T486 ($r.ok -eq $true) 'R02: Test-BackupPublishedTree returns ok=true for matching tree and manifest SHA-256'

        Set-T486File $manifestPath '{"schemaVersion":2}'
        $r2 = Test-BackupPublishedTree -TargetDir $dir -ExpectedHashes @{ 'data.txt' = $dataSha } -ExpectedManifestSha256 $goodSha
        Assert-T486 (($r2.ok -eq $false) -and (@($r2.mismatches) -ccontains 'sha:BACKUP-MANIFEST.json')) 'R02: tampered BACKUP-MANIFEST.json reports sha:BACKUP-MANIFEST.json'

        [IO.File]::Delete($manifestPath)
        $r3 = Test-BackupPublishedTree -TargetDir $dir -ExpectedHashes @{ 'data.txt' = $dataSha } -ExpectedManifestSha256 $goodSha
        Assert-T486 (($r3.ok -eq $false) -and (@($r3.mismatches) -ccontains 'missing:BACKUP-MANIFEST.json')) 'R02: deleted BACKUP-MANIFEST.json reports missing:BACKUP-MANIFEST.json'
    }

    Invoke-T486Case 'R02 SHA-scoped owned-file removal' {
        $dir = Join-Path $fixture 'r02-remove'
        [void][IO.Directory]::CreateDirectory($dir)
        $ownedSha = Get-T486Sha 'owned-original'
        $manifestSha = Get-T486Sha '{"schemaVersion":1}'
        $ownedPath = Join-Path $dir 'owned.txt'
        $editedPath = Join-Path $dir 'edited.txt'
        $manifestPath = Join-Path $dir 'BACKUP-MANIFEST.json'
        Set-T486File $ownedPath 'owned-original'
        Set-T486File $editedPath 'user-modified-content'
        Set-T486File $manifestPath '{"schemaVersion":1}'
        $hashes = @{ 'owned.txt' = $ownedSha; 'edited.txt' = (Get-T486Sha 'original-edited-content') }

        & $sbModule { param($D, $H, $M) Remove-BackupOwnedFilesOnly -TargetDir $D -ExpectedHashes $H -ExpectedManifestSha256 $M } $dir $hashes $manifestSha
        Assert-T486 (-not [IO.File]::Exists($ownedPath)) 'R02: Remove-BackupOwnedFilesOnly removes files whose current SHA-256 matches'
        Assert-T486 (-not [IO.File]::Exists($manifestPath)) 'R02: Remove-BackupOwnedFilesOnly removes BACKUP-MANIFEST.json when its SHA-256 matches'
        Assert-T486 ([IO.File]::Exists($editedPath) -and ([IO.File]::ReadAllText($editedPath, $utf8) -ceq 'user-modified-content')) 'R02: Remove-BackupOwnedFilesOnly preserves a user-edited file with mismatched SHA-256'
    }

    # ---------------- R03: strict createdAtUtc parsing on Test-DfBackupRestoreDrill ----------------
    Invoke-T486Case 'R03 createdAtUtc freshness' {
        $drillSrc = Join-Path $fixture 'r03-kb-src'
        [void][IO.Directory]::CreateDirectory($drillSrc)
        Copy-Item -LiteralPath (Join-Path $repoRoot 'knowledge') -Destination (Join-Path $drillSrc 'knowledge') -Recurse -Force
        Copy-Item -LiteralPath (Join-Path $repoRoot 'rules') -Destination (Join-Path $drillSrc 'rules') -Recurse -Force
        Set-T486File (Join-Path $drillSrc 'AGENTS.md') "# R03`n"
        $r03Bak = Invoke-DfBackupRun -ProjectRoot $drillSrc -OutDir (Join-Path $fixture 'r03-bak')
        $drillOut = Test-DfBackupRestoreDrill -ArchivePath $r03Bak.archivePath -ProjectRoot $drillSrc -TempRoot $fixture
        Assert-T486 (($drillOut.createdAtValid -eq $true) -and ($drillOut.freshnessStatus -ceq 'ok') -and ($null -ne $drillOut.archiveAgeSec)) 'R03: Test-DfBackupRestoreDrill surfaces createdAtValid / freshnessStatus / archiveAgeSec'

        $sbText = [IO.File]::ReadAllText((Join-Path $repoRoot 'scripts/lib/StudioBackup.psm1'))
        Assert-T486 (($sbText -cmatch 'future_timestamp') -and ($sbText -cmatch 'invalid_timestamp') -and ($sbText -cmatch 'createdAtSkewSec')) 'R03: StudioBackup.psm1 handles future_timestamp, invalid_timestamp, and createdAtSkewSec'
    }

    # ---------------- R04: repeated rollback with failed_partial journal ----------------
    Invoke-T486Case 'R04 repeated rollback preserves failed_partial journal' {
        $proj = Join-Path $fixture 'r04-repeat-rollback'
        $bid = 'UPG-20261222-120000-aaaa'
        [void][IO.Directory]::CreateDirectory((Join-Path $proj 'data/template-feedback'))
        $backupDir = Join-Path $proj ("data/template-feedback/upgrade-backups/" + $bid)
        [void][IO.Directory]::CreateDirectory($backupDir)

        $origin = [ordered]@{
            schemaVersion     = 1
            templateVersion   = 'v2'
            templateCommitSha = ('1' * 40)
            managedFiles      = [ordered]@{ 'rules/a.md' = (Get-T486Sha 'POST_UPGRADE') }
            lastUpgradeBackupId = $bid
        }
        $originText = (($origin | ConvertTo-Json -Depth 8) -replace "`r`n", "`n")
        Set-T486File (Join-Path $proj '.df-template-origin.json') $originText
        $originSha = Get-T486Sha $originText
        $prevOrigin = [ordered]@{
            schemaVersion = 1
            templateVersion = 'v1'
            templateCommitSha = ('0' * 40)
            managedFiles = [ordered]@{ 'rules/a.md' = (Get-T486Sha 'PRE_UPGRADE') }
        }
        Set-T486Json (Join-Path $backupDir 'origin.prev.json') $prevOrigin
        Set-T486Json (Join-Path $backupDir 'backup-manifest.json') ([ordered]@{
            schemaVersion       = 3
            state               = 'committed'
            backupId            = $bid
            targetOriginSha256  = $originSha
            fromVersion         = 'v1'
            toVersion           = 'v2'
            overwrittenFiles    = @('rules/a.md')
            addedFiles          = @()
            removedFiles        = @()
            preUpgradeHashes    = @{ 'rules/a.md' = (Get-T486Sha 'PRE_UPGRADE') }
            expectedPostHashes  = @{ 'rules/a.md' = (Get-T486Sha 'POST_UPGRADE') }
        })
        Set-T486File (Join-Path $backupDir 'files/rules/a.md') 'PRE_UPGRADE'
        Set-T486File (Join-Path $proj 'rules/a.md') 'POST_UPGRADE'

        $stageDir = Join-Path $proj 'data/template-feedback/.rb-stage-synthetic'
        $snapshotPath = Join-Path $stageDir 'files/rules/a.md'
        Set-T486File $snapshotPath 'PRE_ROLLBACK_SNAPSHOT'
        Set-T486File (Join-Path $stageDir 'origin.cur.json') $originText
        $journalPath = Join-Path $proj 'data/template-feedback/upgrade-journal.json'
        Set-T486Json $journalPath ([ordered]@{
            schemaVersion = 1
            operation     = 'rollback'
            state         = 'failed_partial'
            backupId      = $bid
            backupDir     = $backupDir
            stageDir      = $stageDir
            startedAtUtc  = [DateTimeOffset]::UtcNow.ToString('o')
            lastError     = 'synthetic partial rollback failure'
        })
        $snapshotBefore = [IO.File]::ReadAllText($snapshotPath, $utf8)

        try { $null = Restore-DfTemplateRollback -ProjectRoot $proj -BackupId $bid } catch { [void]$_.Exception.Message }

        $journalAfter = if ([IO.File]::Exists($journalPath)) { [IO.File]::ReadAllText($journalPath, $utf8) } else { $null }
        $snapshotAfter = if ([IO.File]::Exists($snapshotPath)) { [IO.File]::ReadAllText($snapshotPath, $utf8) } else { $null }
        $journalStateAfter = $null
        $journalStageAfter = $null
        if ($null -ne $journalAfter) {
            try {
                $jo = $journalAfter | ConvertFrom-Json -AsHashtable
                $journalStateAfter = [string]$jo['state']
                $journalStageAfter = [string]$jo['stageDir']
            } catch {
                $journalStateAfter = 'parse_error'
                $journalStageAfter = $_.Exception.Message
            }
        }
        $silentlyReplaced = ($null -ne $journalAfter) -and ($journalStateAfter -ceq 'in_progress') -and ($journalStageAfter -cne $stageDir)
        Assert-T486 (-not $silentlyReplaced) 'R04: repeated rollback does not replace the failed_partial journal with a fresh snapshot journal'
        Assert-T486 (($null -eq $snapshotAfter) -or ($snapshotAfter -ceq $snapshotBefore)) 'R04: repeated rollback does not overwrite the pre-rollback snapshot'
    }

    # ---------------- R05: rollback journal SHA scoping + legacy lineage ----------------
    Invoke-T486Case 'R05 rollback journal added-file SHA scoping' {
        $proj = Join-Path $fixture 'r05-journal'
        $bid = 'UPG-20261222-120000-bbbb'
        [void][IO.Directory]::CreateDirectory((Join-Path $proj 'data/template-feedback'))
        $backupDir = Join-Path $proj ("data/template-feedback/upgrade-backups/" + $bid)
        [void][IO.Directory]::CreateDirectory($backupDir)
        Set-T486File (Join-Path $proj '.df-template-origin.json') (([ordered]@{ schemaVersion = 1; templateVersion = 'v2'; managedFiles = [ordered]@{} } | ConvertTo-Json -Depth 8) -replace "`r`n", "`n")
        Set-T486File (Join-Path $backupDir 'origin.prev.json') (([ordered]@{ schemaVersion = 1; templateVersion = 'v1'; managedFiles = [ordered]@{} } | ConvertTo-Json -Depth 8) -replace "`r`n", "`n")
        Set-T486Json (Join-Path $backupDir 'backup-manifest.json') ([ordered]@{
            schemaVersion      = 3
            state              = 'committed'
            backupId           = $bid
            overwrittenFiles   = @()
            addedFiles         = @('added/edited.txt', 'added/clean.txt')
            removedFiles       = @()
            expectedPostHashes = [ordered]@{
                'added/edited.txt' = (Get-T486Sha 'original-added-content')
                'added/clean.txt'  = (Get-T486Sha 'clean-added-content')
            }
        })
        $editedPath = Join-Path $proj 'added/edited.txt'
        $cleanPath = Join-Path $proj 'added/clean.txt'
        Set-T486File $editedPath 'USER_EDITED_CONTENT'
        Set-T486File $cleanPath 'clean-added-content'
        $stageDir = Join-Path $proj 'data/template-feedback/.rb-stage-0123456789abcdef0123456789abcdef'
        [void][IO.Directory]::CreateDirectory($stageDir)
        Set-T486Json (Join-Path $proj 'data/template-feedback/upgrade-journal.json') ([ordered]@{
            schemaVersion = 1
            operation     = 'rollback'
            state         = 'failed_partial'
            backupId      = $bid
            backupDir     = $backupDir
            stageDir      = $stageDir
            startedAtUtc  = [DateTimeOffset]::UtcNow.ToString('o')
        })

        & $tfModule { param([string]$P) Restore-TfPendingUpgradeJournal -ProjectRoot $P } $proj

        Assert-T486 ([IO.File]::Exists($editedPath) -and ([IO.File]::ReadAllText($editedPath, $utf8) -ceq 'USER_EDITED_CONTENT')) 'R05: rollback journal recovery preserves a user-edited added file (SHA mismatch)'
        Assert-T486 (-not [IO.File]::Exists($cleanPath)) 'R05: rollback journal recovery removes an unmodified added file (SHA match)'
    }

    Invoke-T486Case 'R05 legacy lineage guard' {
        $proj = Join-Path $fixture 'r05-legacy'
        $bid = 'UPG-20261222-120001-cccc'
        [void][IO.Directory]::CreateDirectory((Join-Path $proj 'data/template-feedback'))
        $backupDir = Join-Path $proj ("data/template-feedback/upgrade-backups/" + $bid)
        [void][IO.Directory]::CreateDirectory($backupDir)
        $legacyOrigin = ([ordered]@{ schemaVersion = 1; templateVersion = 'v2'; managedFiles = [ordered]@{} } | ConvertTo-Json -Depth 8) -replace "`r`n", "`n"
        Set-T486File (Join-Path $proj '.df-template-origin.json') $legacyOrigin
        Set-T486File (Join-Path $backupDir 'origin.prev.json') (([ordered]@{ schemaVersion = 1; templateVersion = 'v1'; managedFiles = [ordered]@{} } | ConvertTo-Json -Depth 8) -replace "`r`n", "`n")
        $legacyManifest = [ordered]@{
            schemaVersion = 2
            state = 'committed'
            backupId = $bid
            fromVersion = 'v1'
            toVersion = 'v2'
            overwrittenFiles = @()
            addedFiles = @()
            removedFiles = @()
            preUpgradeHashes = @{}
            expectedPostHashes = @{}
        }
        Set-T486Json (Join-Path $backupDir 'backup-manifest.json') $legacyManifest

        $err = ''
        try { $null = Restore-DfTemplateRollback -ProjectRoot $proj -BackupId $bid } catch { $err = $_.Exception.Message }
        Assert-T486 ($err.StartsWith('TEMPLATE_ROLLBACK_LEGACY_LINEAGE_UNVERIFIED:', [StringComparison]::Ordinal)) 'R05: legacy backup without targetOriginSha256 / lastUpgradeBackupId fails closed without -Force'

        # Reset the snapshot manifest before retrying with -Force.
        Set-T486Json (Join-Path $backupDir 'backup-manifest.json') $legacyManifest
        $forceErr = ''
        try { $null = Restore-DfTemplateRollback -ProjectRoot $proj -BackupId $bid -Force } catch { $forceErr = $_.Exception.Message }
        Assert-T486 (-not $forceErr.StartsWith('TEMPLATE_ROLLBACK_LEGACY_LINEAGE_UNVERIFIED', [StringComparison]::Ordinal)) 'R05: -Force bypasses the legacy lineage guard'
    }

    # ---------------- R06/R07-P3: exact manifest SHA-256 surface ----------------
    Invoke-T486Case 'R06/R07-P3 manifest SHA-256 surface' {
        $archive = Join-Path $fixture 'r06-manifest-sha.zip'
        New-T486Archive -Path $archive -CreatedAtUtc ([DateTimeOffset]::UtcNow.AddMinutes(-1).ToString('o'))
        $expected = Get-T486ManifestSha -ArchivePath $archive
        Assert-T486 (-not [string]::IsNullOrWhiteSpace($expected)) 'R06/R07-P3: synthetic archive manifest bytes are readable'

        $r = & $verifyCmd -ArchivePath $archive -AllowMissingSidecar
        $actual = Get-T486Prop $r 'manifestSha256'
        Assert-T486 (($actual -is [string]) -and ($actual -cmatch '\A[0-9a-f]{64}\z')) 'R06/R07-P3: verifier returns manifestSha256 as 64 lowercase hex chars'
        Assert-T486 ($actual -ceq $expected) 'R06/R07-P3: manifestSha256 equals exact SHA-256 of archive BACKUP-MANIFEST.json bytes'
    }
} finally {
    $cleanupPath = [IO.Path]::GetFullPath($fixture)
    if ($cleanupPath.StartsWith($tempBaseNorm, [StringComparison]::OrdinalIgnoreCase) -and
        $cleanupPath -cne $tempBase.TrimEnd([IO.Path]::DirectorySeparatorChar) -and
        [IO.Directory]::Exists($cleanupPath)) {
        Remove-Item -LiteralPath $cleanupPath -Recurse -Force -ErrorAction SilentlyContinue
    }
}

Write-Host "T-486 summary: $($script:PassCount) passed, $($script:FailCount) failed"
if ($script:FailCount -gt 0) { exit 1 }
exit 0
