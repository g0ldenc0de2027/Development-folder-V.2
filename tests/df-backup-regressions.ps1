#Requires -Version 7.6
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem

. (Join-Path $PSScriptRoot 'git-fixture-temp.ps1')
$repoRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
Import-Module (Join-Path $repoRoot 'scripts/lib/StudioBackup.psm1') -Force

function Assert-That([bool]$Condition, [string]$Name) {
    if (-not $Condition) { throw "FAIL: $Name" }
    Write-Host "PASS: $Name"
}

$utf8 = [Text.UTF8Encoding]::new($false, $true)
$zipUtf8 = [Text.UTF8Encoding]::new($false)
$fixtureRoot = Join-Path ([IO.Path]::GetTempPath()) ('df-backup-' + [guid]::NewGuid().ToString('N'))
New-GitFixtureTempDirectory $fixtureRoot
try {
    $studioDir = Join-Path $fixtureRoot 'studio-ctrl'
    foreach ($sub in @('rules', 'config', 'knowledge/records', 'spec', 'tasks', '.index', '.git')) {
        [void][IO.Directory]::CreateDirectory((Join-Path $studioDir $sub))
    }
    [IO.File]::WriteAllText((Join-Path $studioDir 'AGENTS.md'), "# Agents Canon`n", $utf8)
    [IO.File]::WriteAllText((Join-Path $studioDir 'rules/RULES.md'), "# Rules`n", $utf8)
    [IO.File]::WriteAllText((Join-Path $studioDir 'config/settings.json'), "{`"mode`":`"local`"}`n", $utf8)
    [IO.File]::WriteAllText((Join-Path $studioDir 'knowledge/records/заметка.md'), "# Памятка кириллицей`nТекст.`n", $utf8)
    [IO.File]::WriteAllText((Join-Path $studioDir 'spec/delivery.md'), "# Delivery Spec`n", $utf8)
    [IO.File]::WriteAllText((Join-Path $studioDir 'tasks/T-001.md'), "# T-001`n", $utf8)
    [IO.File]::WriteAllBytes((Join-Path $studioDir 'tasks/empty.txt'), [byte[]]@())

    # Files that must be skipped by backup collector
    [IO.File]::WriteAllText((Join-Path $studioDir 'knowledge/data.sqlite'), 'db', $utf8)
    [IO.File]::WriteAllText((Join-Path $studioDir 'config/.env.secret'), 'SECRET=1', $utf8)
    [IO.File]::WriteAllText((Join-Path $studioDir 'config/priv.key'), 'KEY', $utf8)
    [IO.File]::WriteAllText((Join-Path $studioDir 'config/cert.p12'), 'P12', $utf8)
    [IO.File]::WriteAllText((Join-Path $studioDir 'config/vault.kdbx'), 'KDBX', $utf8)
    [IO.File]::WriteAllText((Join-Path $studioDir '.index/temp.db'), 'idx', $utf8)
    [IO.File]::WriteAllText((Join-Path $studioDir '.git/HEAD'), "ref: refs/heads/main`n", $utf8)

    $extraDir = Join-Path $fixtureRoot 'extra-registry'
    foreach ($sub in @($extraDir, (Join-Path $extraDir 'node_modules/pkg'), (Join-Path $extraDir '.venv/bin'), (Join-Path $extraDir '.vs'), (Join-Path $extraDir 'temp'))) {
        [void][IO.Directory]::CreateDirectory($sub)
    }
    [IO.File]::WriteAllText((Join-Path $extraDir 'viewer-registry.json'), "{`"projects`":[]}`n", $utf8)
    [IO.File]::WriteAllText((Join-Path $extraDir 'node_modules/pkg/index.js'), 'module.exports = {};', $utf8)
    [IO.File]::WriteAllText((Join-Path $extraDir '.venv/bin/py'), '# venv', $utf8)
    [IO.File]::WriteAllText((Join-Path $extraDir '.vs/state.suo'), 'vs', $utf8)
    [IO.File]::WriteAllText((Join-Path $extraDir 'temp/scratch.bin'), 'scratch', $utf8)

    # 1. DryRun
    $dryOut = Join-Path $fixtureRoot 'bak-dry'
    $dryRes = Invoke-DfBackupRun -ProjectRoot $studioDir -OutDir $dryOut -ExtraPaths @($extraDir) -DryRun
    Assert-That ($dryRes.status -ceq 'dry_run' -and -not (Test-Path -LiteralPath $dryOut) -and $dryRes.fileCount -eq 8) 'Invoke-DfBackupRun -DryRun counts 8 files (including 0-byte file) without writing disk'

    # 2. Real backup + UTF-8 Cyrillic file + verification
    $bakOut = Join-Path $fixtureRoot 'bak-real'
    $failedOut = Join-Path $fixtureRoot 'failed-signing'
    $signingFailed = $false
    try {
        $null = Invoke-DfBackupRun -ProjectRoot $studioDir -OutDir $failedOut -SigningKeyPath (Join-Path $fixtureRoot 'missing-key.pem')
    } catch {
        $signingFailed = $_.Exception.Message -ceq 'KB2_PATH_MISSING'
    }
    Assert-That $signingFailed 'Backup reports the original signing failure'
    Assert-That (@(Get-ChildItem -LiteralPath $failedOut -Force).Count -eq 0) 'Failed signing leaves no published or staged backup files'
    $retry = Invoke-DfBackupRun -ProjectRoot $studioDir -OutDir $failedOut
    Assert-That ($retry.status -ceq 'created' -and [IO.File]::Exists($retry.sidecarPath)) 'Backup can retry after signing failure'

    $parallelOut = Join-Path $fixtureRoot 'parallel-backups'
    $backupModule = Join-Path $repoRoot 'scripts/lib/StudioBackup.psm1'
    $jobs = @()
    try {
        foreach ($attempt in 1..2) {
            $jobs += Start-ThreadJob -ArgumentList $backupModule, $studioDir, $parallelOut -ScriptBlock {
                param($ModulePath, $Source, $Destination)
                $ErrorActionPreference = 'Stop'
                Import-Module $ModulePath -Force
                Invoke-DfBackupRun -ProjectRoot $Source -OutDir $Destination
            }
        }
        $null = Wait-Job -Job $jobs -Timeout 30
        Assert-That (@($jobs | Where-Object State -ne 'Completed').Count -eq 0) 'Both concurrent backups complete'
        $results = @(Receive-Job -Job $jobs -ErrorAction Stop)
        Assert-That ($results.Count -eq 2 -and $results[0].archiveFile -cne $results[1].archiveFile) 'Concurrent backups publish distinct archive names'
        foreach ($result in $results) {
            Assert-That ($result.archiveFile -cmatch '^studio-backup-\d{8}-\d{6}-[0-9a-f]{12}\.zip$') 'Backup selects a unique suffix before publication'
            $verified = Test-DfBackupArchive -ArchivePath $result.archivePath
            Assert-That ($verified.status -ceq 'pass' -and $verified.archiveSha256 -ceq $result.archiveSha256) 'Concurrent backup archive and checksum verify'
        }
        Assert-That (@(Get-ChildItem -Force -LiteralPath $parallelOut).Count -eq 4) 'Concurrent backup leaves only complete outputs'
    } finally {
        if ($jobs.Count) {
            $jobs | Stop-Job -ErrorAction SilentlyContinue
            $jobs | Remove-Job -Force -ErrorAction Stop
        }
    }

    $bakRes = Invoke-DfBackupRun -ProjectRoot $studioDir -OutDir $bakOut -ExtraPaths @($extraDir)
    Assert-That ($bakRes.status -ceq 'created' -and (Test-Path -LiteralPath $bakRes.archivePath) -and (Test-Path -LiteralPath $bakRes.sidecarPath)) 'Invoke-DfBackupRun creates backup ZIP and sha256 sidecar'

    $pathsInBackup = @($bakRes.files | ForEach-Object { $_['path'] })
    Assert-That ($pathsInBackup -ccontains 'studio/knowledge/records/заметка.md') 'Backup preserves Cyrillic filename in manifest'
    Assert-That ($pathsInBackup -ccontains 'extra/1-extra-registry/viewer-registry.json') 'Backup captures ExtraPaths directory'
    Assert-That (@($pathsInBackup | Where-Object { $_ -like '*.sqlite*' -or $_ -like '*.key' -or $_ -like '*.p12' -or $_ -like '*.kdbx' -or $_ -like '*.env*' -or $_ -like '*/.git/*' -or $_ -like '*/.index/*' -or $_ -like '*/node_modules/*' -or $_ -like '*/.venv/*' -or $_ -like '*/.vs/*' }).Count -eq 0) 'Backup skips sqlite, keystores, env, .git, .index, node_modules, .venv, and .vs files'

    $emptyItem = @($bakRes.files | Where-Object { $_['path'] -ceq 'studio/tasks/empty.txt' }) | Select-Object -First 1
    Assert-That ($null -ne $emptyItem -and $emptyItem['bytes'] -eq 0 -and $emptyItem['sha256'] -ceq 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855') 'Backup hashes and packages 0-byte files cleanly'

    $verRes = Test-DfBackupArchive -ArchivePath $bakRes.archivePath
    Assert-That ($verRes.status -ceq 'pass' -and $verRes.verifiedFiles -eq 8 -and $verRes.archiveSha256 -ceq $bakRes.archiveSha256) 'Test-DfBackupArchive verifies clean archive and matches SHA-256'

    # 3. Corrupted archive triggers sidecar SHA mismatch
    $tamperSidecarZip = Join-Path $fixtureRoot 'tamper-sidecar.zip'
    Copy-Item -LiteralPath $bakRes.archivePath -Destination $tamperSidecarZip -Force
    Copy-Item -LiteralPath $bakRes.sidecarPath -Destination "$tamperSidecarZip.sha256.json" -Force
    $b = [IO.File]::ReadAllBytes($tamperSidecarZip)
    $b[$b.Length - 1] = $b[$b.Length - 1] -bxor 0x01
    [IO.File]::WriteAllBytes($tamperSidecarZip, $b)
    $shaMismatchErr = $false
    try { $null = Test-DfBackupArchive -ArchivePath $tamperSidecarZip } catch { $shaMismatchErr = ($_.Exception.Message -ceq 'BACKUP_ARCHIVE_SHA_MISMATCH') }
    Assert-That $shaMismatchErr 'Test-DfBackupArchive detects tampered ZIP via sidecar SHA-256'

    $drillSource = Join-Path $fixtureRoot 'drill-source'
    [void][IO.Directory]::CreateDirectory((Join-Path $drillSource 'knowledge/records'))
    Copy-Item -LiteralPath (Join-Path $repoRoot 'rules') -Destination $drillSource -Recurse
    $catalogPath = Join-Path $drillSource 'knowledge/catalog.json'
    $recordPath = Join-Path $drillSource 'knowledge/records/restore-note.md'
    [IO.File]::WriteAllText($recordPath, 'Synthetic restore drill note.', $utf8)
    $recordSha = (Get-FileHash -LiteralPath $recordPath).Hash.ToLowerInvariant()
    $project = '11111111-2222-4333-8444-555555555555'
    $catalog = @{
        schemaVersion = 2; projectId = $project; collectionId = $project
        records = @(@{
            id = 'restore-note'; kind = 'fact'; title = 'Restore note'; status = 'draft'
            path = 'knowledge/records/restore-note.md'; contentSha256 = $recordSha
        })
    }
    [IO.File]::WriteAllText($catalogPath, ($catalog | ConvertTo-Json -Depth 8), $utf8)
    $before = (Get-FileHash -LiteralPath $catalogPath).Hash
    $drill = Test-DfBackupRestoreDrill -ProjectRoot $drillSource -TempRoot $fixtureRoot
    Assert-That ($drill.integrity -ceq 'pass' -and $drill.restoredFileCount -gt 8 -and $drill.rpoTargetOk -and $drill.rtoMs -ge 0) 'Restore drill verifies a clean restored Schema 2 KB'
    Assert-That ((Get-FileHash -LiteralPath $catalogPath).Hash -ceq $before -and -not @(Get-ChildItem -LiteralPath $fixtureRoot -Filter 'df-drill-*').Count) 'Restore drill leaves the source unchanged and cleans staging'
    $drillTamper = $false
    try {
        $null = Test-DfBackupRestoreDrill -ProjectRoot $drillSource -TempRoot $fixtureRoot -ArchivePath $tamperSidecarZip
    } catch { $drillTamper = $_.Exception.Message -ceq 'BACKUP_ARCHIVE_SHA_MISMATCH' }
    Assert-That $drillTamper 'Restore drill refuses a tampered archive'

    $checkpoint = Invoke-DfBackupRun -ProjectRoot $drillSource -OutDir (Join-Path $fixtureRoot 'checkpoint')
    $catalog.records[0].title = 'New catalog revision'
    [IO.File]::WriteAllText($catalogPath, ($catalog | ConvertTo-Json -Depth 8), $utf8)
    $older = Test-DfBackupRestoreDrill -ProjectRoot $drillSource -TempRoot $fixtureRoot -ArchivePath $checkpoint.archivePath
    Assert-That ($older.integrity -ceq 'pass' -and -not $older.rpoTargetOk) 'Restore drill reports catalog loss for an older valid checkpoint'

    [IO.File]::WriteAllText($recordPath, 'Changed content with an unchanged catalog.', $utf8)
    $badCorpus = $false
    try {
        $null = Test-DfBackupRestoreDrill -ProjectRoot $drillSource -TempRoot $fixtureRoot
    } catch { $badCorpus = $_.Exception.Message -ceq 'BACKUP_DRILL_KB_CHECK_FAILED' }
    Assert-That $badCorpus 'Restore drill refuses a valid archive containing a corrupt KB'

    # 4. Tampered inner file without updating manifest fails BACKUP_FILE_SHA_MISMATCH
    $innerZip = Join-Path $fixtureRoot 'tamper-inner.zip'
    $z = [IO.Compression.ZipFile]::Open($innerZip, [IO.Compression.ZipArchiveMode]::Create, $zipUtf8)
    try {
        $realSha = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($utf8.GetBytes("clean`n"))).ToLowerInvariant()
        $mObj = @{ schemaVersion = 1; createdAtUtc = '2026-12-01T00:00:00Z'; fileCount = 1; totalBytes = 6; files = @(@{ path = 'studio/a.txt'; sha256 = $realSha; bytes = 6 }) }
        $me = $z.CreateEntry('BACKUP-MANIFEST.json')
        $ms = $me.Open(); $mb = $utf8.GetBytes(($mObj | ConvertTo-Json -Depth 6)); $ms.Write($mb, 0, $mb.Length); $ms.Dispose()
        $fe = $z.CreateEntry('studio/a.txt')
        $fs = $fe.Open(); $fb = $utf8.GetBytes("EVIL!`n"); $fs.Write($fb, 0, $fb.Length); $fs.Dispose()
    } finally {
        $z.Dispose()
    }
    $innerErr = $false
    try { $null = Test-DfBackupArchive -ArchivePath $innerZip -AllowMissingSidecar } catch { $innerErr = ($_.Exception.Message -ceq 'BACKUP_FILE_SHA_MISMATCH:studio/a.txt') }
    Assert-That $innerErr 'Test-DfBackupArchive detects tampered inner file SHA-256'

    $missingSidecarErr = $false
    try { $null = Test-DfBackupArchive -ArchivePath $innerZip } catch { $missingSidecarErr = ($_.Exception.Message -ceq 'BACKUP_SIDECAR_MISSING') }
    Assert-That $missingSidecarErr 'Test-DfBackupArchive rejects missing .sha256.json sidecar by default'

    # 5. Zip-slip & NTFS ADS entries fail closed
    $slipZip = Join-Path $fixtureRoot 'zip-slip.zip'
    $sz = [IO.Compression.ZipFile]::Open($slipZip, [IO.Compression.ZipArchiveMode]::Create, $zipUtf8)
    try {
        $se = $sz.CreateEntry('../../evil.txt')
        $ss = $se.Open(); $sb = $utf8.GetBytes("pwn`n"); $ss.Write($sb, 0, $sb.Length); $ss.Dispose()
    } finally {
        $sz.Dispose()
    }
    $slipErr = $false
    try { $null = Test-DfBackupArchive -ArchivePath $slipZip -AllowMissingSidecar } catch { $slipErr = ($_.Exception.Message -ceq 'BACKUP_ZIP_SLIP_DETECTED') }
    Assert-That $slipErr 'Test-DfBackupArchive rejects zip-slip traversal entries'

    $adsZip = Join-Path $fixtureRoot 'ads.zip'
    $az = [IO.Compression.ZipFile]::Open($adsZip, [IO.Compression.ZipArchiveMode]::Create, $zipUtf8)
    try {
        $ae = $az.CreateEntry('studio/a.txt:secretStream')
        $as = $ae.Open(); $ab = $utf8.GetBytes("ads`n"); $as.Write($ab, 0, $ab.Length); $as.Dispose()
    } finally {
        $az.Dispose()
    }
    $adsErr = $false
    try { $null = Test-DfBackupArchive -ArchivePath $adsZip -AllowMissingSidecar } catch { $adsErr = ($_.Exception.Message -ceq 'BACKUP_ZIP_SLIP_DETECTED') }
    Assert-That $adsErr 'Test-DfBackupArchive rejects NTFS alternate data stream colon entries'

    # 6. Path boundary guards
    $insideErr = $false
    try { $null = Invoke-DfBackupRun -ProjectRoot $studioDir -OutDir (Join-Path $studioDir 'backups') } catch { $insideErr = ($_.Exception.Message -ceq 'BACKUP_OUTDIR_INSIDE_SOURCE') }
    Assert-That $insideErr 'Invoke-DfBackupRun blocks OutDir inside ProjectRoot'

    $insideExtraErr = $false
    try { $null = Invoke-DfBackupRun -ProjectRoot $studioDir -OutDir (Join-Path $extraDir 'backups') -ExtraPaths @($extraDir) } catch { $insideExtraErr = ($_.Exception.Message -ceq 'BACKUP_OUTDIR_INSIDE_EXTRA') }
    Assert-That $insideExtraErr 'Invoke-DfBackupRun blocks OutDir inside ExtraPaths'

    $uncErr = $false
    try { $null = Invoke-DfBackupRun -ProjectRoot $studioDir -OutDir '\\backup-nas\share\out' } catch { $uncErr = ($_.Exception.Message -ceq 'KB2_INVALID_PATH') }
    Assert-That $uncErr 'Invoke-DfBackupRun blocks UNC destination fail-closed'

    # 7. V319-KB-03: Optional -IncludeInbox layer skips .part files, default excludes inbox
    $studioInbox = Join-Path $studioDir 'data/knowledge/inbox'
    [void][IO.Directory]::CreateDirectory($studioInbox)
    [IO.File]::WriteAllText((Join-Path $studioInbox 'draft-001.json'), '{"id":"draft-001","status":"draft"}' + "`n", $utf8)
    [IO.File]::WriteAllText((Join-Path $studioInbox 'partial-002.part'), 'incomplete', $utf8)
    $noInboxDry = Invoke-DfBackupRun -ProjectRoot $studioDir -OutDir $dryOut -DryRun
    $withInboxDry = Invoke-DfBackupRun -ProjectRoot $studioDir -OutDir $dryOut -IncludeInbox -DryRun
    $noInboxPaths = @($noInboxDry.files | ForEach-Object { $_['path'] })
    $withInboxPaths = @($withInboxDry.files | ForEach-Object { $_['path'] })
    Assert-That ((-not ($noInboxPaths -contains 'studio/data/knowledge/inbox/draft-001.json')) -and
        ($withInboxPaths -contains 'studio/data/knowledge/inbox/draft-001.json') -and
        (-not ($withInboxPaths -contains 'studio/data/knowledge/inbox/partial-002.part')) -and
        $withInboxDry.includeInbox) 'Invoke-DfBackupRun -IncludeInbox captures inbox drafts while skipping .part files'

    # 8. V319-KB-03: Per-entry zip-bomb compression ratio guard (>100:1 on >=64KB entry)
    $bombZip = Join-Path $fixtureRoot 'zip-bomb-ratio.zip'
    $bz = [IO.Compression.ZipFile]::Open($bombZip, [IO.Compression.ZipArchiveMode]::Create, $zipUtf8)
    try {
        $be = $bz.CreateEntry('studio/bomb.txt', [IO.Compression.CompressionLevel]::Optimal)
        $bs = $be.Open()
        $zeros = [byte[]]::new(262144)
        $bs.Write($zeros, 0, $zeros.Length)
        $bs.Dispose()
    } finally {
        $bz.Dispose()
    }
    $ratioErr = $false
    try { $null = Test-DfBackupArchive -ArchivePath $bombZip -AllowMissingSidecar } catch { $ratioErr = ($_.Exception.Message -ceq 'BACKUP_ZIP_BOMB_RATIO') }
    Assert-That $ratioErr 'Test-DfBackupArchive rejects high compression-ratio zip bomb entries (BACKUP_ZIP_BOMB_RATIO)'

    # 9. V319-KB-03: CLI df backup drill end-to-end
    [IO.File]::WriteAllText($recordPath, 'Synthetic restore drill note.', $utf8)
    $dfCli = Join-Path $repoRoot 'scripts/df.ps1'
    $drillOut = & pwsh -NoLogo -NoProfile -NonInteractive -File $dfCli backup drill -ProjectRoot $drillSource -TempRoot $fixtureRoot -Json
    Assert-That ($LASTEXITCODE -eq 0) 'CLI df backup drill exits cleanly'
    $drillObj = ($drillOut -join "`n") | ConvertFrom-Json
    Assert-That ($drillObj.integrity -ceq 'pass' -and $drillObj.rpoTargetOk -and $drillObj.restoredFileCount -gt 8) 'CLI df backup drill verifies restored KB cleanly'

    # 10. A3-09: Highly compressible >64KB file backed up cleanly without failing BACKUP_ZIP_BOMB_RATIO in verifier
    $compStudio = Join-Path $fixtureRoot 'comp-studio'
    [void][IO.Directory]::CreateDirectory((Join-Path $compStudio 'tasks'))
    [IO.File]::WriteAllText((Join-Path $compStudio 'AGENTS.md'), "# Comp Studio`n", $utf8)
    [IO.File]::WriteAllBytes((Join-Path $compStudio 'tasks/large-sparse.log'), [byte[]]::new(262144))
    $compOut = Join-Path $fixtureRoot 'comp-bak-out'
    $compBak = Invoke-DfBackupRun -ProjectRoot $compStudio -OutDir $compOut
    $compVer = Test-DfBackupArchive -ArchivePath $compBak.archivePath
    Assert-That ($compBak.status -ceq 'created' -and $compVer.status -ceq 'pass' -and $compVer.verifiedFiles -eq 2) 'A3-09: Backup stores high-ratio compressible files cleanly so Test-DfBackupArchive passes'

    # 11. Wave 4 (REQ-02, REQ-09): Restore-DfBackupArchive, CLI df backup restore, and drill primary error propagation
    $cyrStudio = Join-Path $fixtureRoot 'cyr-studio'
    [void][IO.Directory]::CreateDirectory((Join-Path $cyrStudio 'rules'))
    [IO.File]::WriteAllText((Join-Path $cyrStudio 'AGENTS.md'), "# Cyr Studio`n", $utf8)
    [IO.File]::WriteAllText((Join-Path $cyrStudio 'rules/Заметка.md'), "Кириллица restored ok.`n", $utf8)
    $cyrOut = Join-Path $fixtureRoot 'cyr-bak-out'
    $cyrBak = Invoke-DfBackupRun -ProjectRoot $cyrStudio -OutDir $cyrOut

    $restoreDryDir = Join-Path $fixtureRoot 'restore-dry'
    $restDry = Restore-DfBackupArchive -ArchivePath $cyrBak.archivePath -OutDir $restoreDryDir -DryRun
    Assert-That ($restDry.status -ceq 'dry_run' -and $restDry.restoredFiles -eq 2 -and (-not [IO.Directory]::Exists($restoreDryDir))) 'REQ-02: Restore-DfBackupArchive -DryRun verifies archive without writing files'

    $restoreDir = Join-Path $fixtureRoot 'restore-target'
    $restLive = & pwsh -NoLogo -NoProfile -NonInteractive -File $dfCli backup restore -ArchivePath $cyrBak.archivePath -OutDir $restoreDir -Json
    Assert-That ($LASTEXITCODE -eq 0) 'REQ-02: CLI df backup restore exits cleanly'
    $restObj = ($restLive -join "`n") | ConvertFrom-Json
    Assert-That ($restObj.status -ceq 'restored' -and $restObj.restoredFiles -eq 2 -and [IO.File]::Exists((Join-Path $restoreDir 'studio/rules/Заметка.md'))) 'REQ-02: CLI df backup restore restores UTF-8 Cyrillic files accurately'

    $nonEmptyErr = $false
    try { $null = Restore-DfBackupArchive -ArchivePath $cyrBak.archivePath -OutDir $restoreDir } catch { $nonEmptyErr = ($_.Exception.Message -ceq 'BACKUP_RESTORE_OUTDIR_NOT_EMPTY') }
    Assert-That $nonEmptyErr 'REQ-02: Restore-DfBackupArchive blocks non-empty OutDir without -Force'

    $nonEmptyDryErr = $false
    try { $null = Restore-DfBackupArchive -ArchivePath $cyrBak.archivePath -OutDir $restoreDir -DryRun } catch { $nonEmptyDryErr = ($_.Exception.Message -ceq 'BACKUP_RESTORE_OUTDIR_NOT_EMPTY') }
    Assert-That $nonEmptyDryErr 'B03: Restore-DfBackupArchive -DryRun also blocks non-empty OutDir without -Force'

    $restForce = Restore-DfBackupArchive -ArchivePath $cyrBak.archivePath -OutDir $restoreDir -Force
    Assert-That ($restForce.status -ceq 'restored' -and $restForce.restoredFiles -eq 2) 'REQ-02: Restore-DfBackupArchive -Force overwrites existing OutDir cleanly'

    # B02 (T-408): Atomic sibling swap prevents torn restore when a target file is locked open
    $atomicTarget = Join-Path $fixtureRoot 'atomic-restore-target'
    [void][IO.Directory]::CreateDirectory($atomicTarget)
    $aPath = Join-Path $atomicTarget 'a.md'
    $zPath = Join-Path $atomicTarget 'z.md'
    [IO.File]::WriteAllText($aPath, 'ORIGINAL_A', $utf8)
    [IO.File]::WriteAllText($zPath, 'ORIGINAL_Z', $utf8)
    $zLock = [IO.File]::Open($zPath, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::None)
    $swapFailed = $false
    try {
        $null = Restore-DfBackupArchive -ArchivePath $cyrBak.archivePath -OutDir $atomicTarget -Force -AllowDeleteExtraneous
    } catch {
        $swapFailed = ($_.Exception.Message -cmatch 'BACKUP_RESTORE_SWAP_FAILED|KB2_WRITE_LOCK_TIMEOUT')
    } finally {
        $zLock.Dispose()
    }
    Assert-That (
        $swapFailed -and
        ([IO.File]::ReadAllText($aPath, $utf8) -ceq 'ORIGINAL_A') -and
        ([IO.File]::ReadAllText($zPath, $utf8) -ceq 'ORIGINAL_Z') -and
        -not [IO.File]::Exists((Join-Path $atomicTarget 'studio/AGENTS.md'))
    ) 'B02: failed restore -Force under locked z.md leaves both a.md and z.md unchanged (zero torn tree)'

    # T-418 (F01 / A01-A03): Safe restore plan preview, extraneous file protection, overlap & pending-journal guards
    $f01Target = Join-Path $fixtureRoot 'f01-safe-restore'
    [void][IO.Directory]::CreateDirectory($f01Target)
    $keepFile = Join-Path $f01Target 'keep.txt'
    [IO.File]::WriteAllText($keepFile, 'KEEP_ME', $utf8)

    $f01Dry = & pwsh -NoLogo -NoProfile -NonInteractive -File $dfCli backup restore -ArchivePath $cyrBak.archivePath -OutDir $f01Target -Force -DryRun -Json
    $f01DryObj = ($f01Dry -join "`n") | ConvertFrom-Json
    Assert-That (
        $LASTEXITCODE -eq 0 -and
        $f01DryObj.status -ceq 'dry_run' -and
        $f01DryObj.plan.removeCount -eq 1 -and
        (@($f01DryObj.plan.removedPaths) -ccontains 'keep.txt') -and
        $f01DryObj.plan.requiresAllowDeleteExtraneous -eq $true -and
        [IO.File]::Exists($keepFile)
    ) 'F01 (A02): restore -Force -DryRun reveals extraneous removals without deleting keep.txt'

    $f01BlockedErr = ''
    try {
        $null = Restore-DfBackupArchive -ArchivePath $cyrBak.archivePath -OutDir $f01Target -Force
    } catch {
        $f01BlockedErr = $_.Exception.Message
    }
    Assert-That (
        $f01BlockedErr.StartsWith('BACKUP_RESTORE_EXTRANEOUS_FILES_BLOCKED:1', [StringComparison]::Ordinal) -and
        ([IO.File]::ReadAllText($keepFile, $utf8) -ceq 'KEEP_ME') -and
        (-not [IO.File]::Exists((Join-Path $f01Target 'studio/AGENTS.md')))
    ) 'F01 (A02): restore -Force without -AllowDeleteExtraneous blocks silent deletion of keep.txt'

    $f01Applied = & pwsh -NoLogo -NoProfile -NonInteractive -File $dfCli backup restore -ArchivePath $cyrBak.archivePath -OutDir $f01Target -Force -AllowDeleteExtraneous -KeepPrevious -Json
    $f01AppliedObj = ($f01Applied -join "`n") | ConvertFrom-Json
    Assert-That (
        $LASTEXITCODE -eq 0 -and
        $f01AppliedObj.status -ceq 'restored' -and
        [IO.File]::Exists((Join-Path $f01Target 'studio/AGENTS.md')) -and
        (-not [string]::IsNullOrWhiteSpace([string]$f01AppliedObj.previousBackupDir)) -and
        [IO.File]::Exists((Join-Path ([string]$f01AppliedObj.previousBackupDir) 'keep.txt'))
    ) 'F01 (A03): restore -Force -AllowDeleteExtraneous -KeepPrevious restores target and retains previous backup with keep.txt'

    $nestedOut = Join-Path $fixtureRoot 'nested-archive-target'
    [void][IO.Directory]::CreateDirectory($nestedOut)
    $nestedZip = Join-Path $nestedOut 'inside.zip'
    [IO.File]::Copy($cyrBak.archivePath, $nestedZip, $true)
    $overlapErr = ''
    try { $null = Restore-DfBackupArchive -ArchivePath $nestedZip -OutDir $nestedOut -Force } catch { $overlapErr = $_.Exception.Message }
    Assert-That ($overlapErr -ceq 'BACKUP_RESTORE_ARCHIVE_INSIDE_OUTDIR') 'F01: rejects archive located inside restore OutDir'

    $journalOut = Join-Path $fixtureRoot 'journal-blocked-target'
    $journalStub = Join-Path $fixtureRoot '.df-restore-journal-teststub.json'
    [IO.File]::WriteAllText($journalStub, (@{ schemaVersion = 1; state = 'swapping'; destDir = $journalOut } | ConvertTo-Json), $utf8)
    $journalErr = ''
    try { $null = Restore-DfBackupArchive -ArchivePath $cyrBak.archivePath -OutDir $journalOut } catch { $journalErr = $_.Exception.Message }
    [IO.File]::Delete($journalStub)
    Assert-That ($journalErr.StartsWith('BACKUP_RESTORE_PENDING_JOURNAL:', [StringComparison]::Ordinal)) 'F01 (A03): blocks restore when unresolved swap journal exists for OutDir'

    $insideRepoRestoreErr = $false
    try { $null = Restore-DfBackupArchive -ArchivePath $cyrBak.archivePath -OutDir (Join-Path $repoRoot 'temp/restore-should-fail') } catch { $insideRepoRestoreErr = ($_.Exception.Message -ceq 'BACKUP_RESTORE_OUTDIR_INSIDE_REPO') }
    Assert-That $insideRepoRestoreErr 'REQ-02: Restore-DfBackupArchive blocks OutDir inside Git repository'

    $drillErrMsg = ''
    try { $null = Test-DfBackupRestoreDrill -ProjectRoot $drillSource -TempRoot $fixtureRoot -ArchivePath (Join-Path $fixtureRoot 'nonexistent-archive.zip') } catch { $drillErrMsg = $_.Exception.Message }
    Assert-That ($drillErrMsg -cne '' -and $drillErrMsg -cne 'BACKUP_DRILL_CLEANUP_UNSAFE') 'REQ-09: Test-DfBackupRestoreDrill preserves primary exception when staging fails before completion'

    # Lock a synthetic file during the real cleanup and capture the public API output.
    $backupModule = Get-Module StudioBackup
    & $backupModule {
        param($archive, $project, $fixture)
        $script:backupCleanupOriginal = (Get-Command Remove-DfOwnedTempDirectory).ScriptBlock
        $script:backupHeldDirectory = $null
        $script:backupHeldFile = $null
        Set-Item -Path Function:script:Remove-DfOwnedTempDirectory -Value {
            param($Directory, $PrimaryError)
            $script:backupHeldDirectory = $Directory
            $file = Join-Path $Directory.Payload 'fixture-cleanup.lock'
            $script:backupHeldFile = [IO.File]::Open($file, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
            & $script:backupCleanupOriginal -Directory $Directory -PrimaryError $PrimaryError
        }
        try {
            foreach ($operation in @('verify', 'restore', 'drill')) {
                $result = [Collections.Generic.List[object]]::new()
                $failure = $null
                $blockedRoot = $null
                try {
                    switch ($operation) {
                        'verify' { Test-DfBackupArchive -ArchivePath $archive | ForEach-Object { $result.Add($_) } }
                        'restore' { Restore-DfBackupArchive -ArchivePath $archive -OutDir (Join-Path $fixture 'locked-restore') -DryRun | ForEach-Object { $result.Add($_) } }
                        'drill' { Test-DfBackupRestoreDrill -ProjectRoot $project -TempRoot $fixture | ForEach-Object { $result.Add($_) } }
                    }
                } catch {
                    $failure = $_
                } finally {
                    if ($null -ne $script:backupHeldFile) {
                        $script:backupHeldFile.Dispose()
                        $script:backupHeldFile = $null
                    }
                    if ($null -ne $script:backupHeldDirectory) {
                        $blockedRoot = $script:backupHeldDirectory.Root
                        & $script:backupCleanupOriginal -Directory $script:backupHeldDirectory
                        $script:backupHeldDirectory = $null
                    }
                }
                if ($null -eq $failure -or $result.Count -ne 0 -or
                    !$failure.Exception.Message.Contains('TEMP_GUARD_CLEANUP_FAILED') -or
                    !$failure.Exception.Message.Contains($blockedRoot)) {
                    throw "Backup $operation did not report its locked path before emitting a result: $failure"
                }
                Write-Host "PASS: Backup $operation emits no success result when owned cleanup fails"
            }
        } finally {
            Set-Item -Path Function:script:Remove-DfOwnedTempDirectory -Value $script:backupCleanupOriginal
            Remove-Variable -Scope Script -Name backupCleanupOriginal, backupHeldDirectory, backupHeldFile
        }
    } $cyrBak.archivePath $drillSource $fixtureRoot

    # 12. P2-02: Backup CLI/module fingerprint pinning & junction guard on Restore-DfBackupArchive -Force
    Import-Module (Join-Path $repoRoot 'scripts/lib/StudioSigning.psm1') -Force
    $pinKeys = New-DfSigningKeyPair -OutDir (Join-Path $fixtureRoot 'pin-keys') -KeyId 'pin-k1'
    $otherKeys = New-DfSigningKeyPair -OutDir (Join-Path $fixtureRoot 'pin-keys-2') -KeyId 'pin-k2'
    $signedBak = Invoke-DfBackupRun -ProjectRoot $cyrStudio -OutDir (Join-Path $fixtureRoot 'signed-pin-out') -SigningKeyPath $pinKeys.privateKeyPath -Signer 'p2-02-bot'
    $pinCliVer = & pwsh -NoLogo -NoProfile -NonInteractive -File $dfCli backup verify -ArchivePath $signedBak.archivePath -ExpectedKeyFingerprint $pinKeys.keyFingerprintSha256 -RequirePinnedKey -Json | ConvertFrom-Json
    Assert-That ($LASTEXITCODE -eq 0 -and $pinCliVer.signatureVerified -and $pinCliVer.keyFingerprintSha256 -ceq $pinKeys.keyFingerprintSha256) 'P2-02: df backup verify supports ExpectedKeyFingerprint and RequirePinnedKey'

    $pinMismatch = $false
    try { $null = Test-DfBackupArchive -ArchivePath $signedBak.archivePath -ExpectedKeyFingerprint $otherKeys.keyFingerprintSha256 -RequirePinnedKey } catch { $pinMismatch = ($_.Exception.Message -ceq 'SIGNING_FINGERPRINT_MISMATCH') }
    Assert-That $pinMismatch 'P2-02: Test-DfBackupArchive rejects mismatched ExpectedKeyFingerprint fail-closed'

    $unsignedPinErr = $false
    try { $null = Test-DfBackupArchive -ArchivePath $cyrBak.archivePath -RequirePinnedKey } catch { $unsignedPinErr = ($_.Exception.Message -ceq 'BACKUP_SIGNATURE_MISSING') }
    Assert-That $unsignedPinErr 'P2-02: Test-DfBackupArchive RequirePinnedKey fails closed on unsigned backup'

    if ($IsWindows) {
        $juncRestoreDir = Join-Path $fixtureRoot 'junc-restore-target'
        $juncOutsideDir = Join-Path $fixtureRoot 'junc-outside-victim'
        [void][IO.Directory]::CreateDirectory((Join-Path $juncRestoreDir 'studio'))
        [void][IO.Directory]::CreateDirectory($juncOutsideDir)
        $null = New-Item -ItemType Junction -Path (Join-Path $juncRestoreDir 'studio/rules') -Target $juncOutsideDir
        $juncRestoreErr = $false
        try { $null = Restore-DfBackupArchive -ArchivePath $cyrBak.archivePath -OutDir $juncRestoreDir -Force } catch { $juncRestoreErr = ($_.Exception.Message -cmatch 'KB2_REPARSE_POINT|BACKUP_RESTORE_PATH_ESCAPE') }
        Assert-That $juncRestoreErr 'P2-02: Restore-DfBackupArchive -Force blocks junction escape inside OutDir'
    }

    # P1-03: Detached signature is verified BEFORE ZIP extraction in Test-DfBackupArchive
    $badZipWithBadSig = Join-Path $fixtureRoot 'pre-extract-sig-check.zip'
    [IO.File]::WriteAllText($badZipWithBadSig, 'NOT-EVEN-A-ZIP-PAYLOAD', $utf8)
    $badZipSha = ([Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([IO.File]::ReadAllBytes($badZipWithBadSig)))).ToLowerInvariant()
    [IO.File]::WriteAllText("$badZipWithBadSig.sha256.json", (@{ archiveSha256 = $badZipSha } | ConvertTo-Json), $utf8)
    $fakeSigKey = [Security.Cryptography.ECDsa]::Create([Security.Cryptography.ECCurve+NamedCurves]::nistP256)
    try {
        $fakeSigObj = [ordered]@{
            schemaVersion = 1; algorithm = 'ECDSA-P256-SHA256'
            artifactFile = 'pre-extract-sig-check.zip'; artifactSha256 = $badZipSha
            artifactBytes = 22; signedAtUtc = [DateTimeOffset]::UtcNow.ToString('o')
            signer = 'attacker'; keyFingerprintSha256 = ('0' * 64)
            publicKeyPem = ($fakeSigKey.ExportSubjectPublicKeyInfoPem() -replace "`r`n", "`n")
            signatureBase64 = [Convert]::ToBase64String([byte[]]::new(64))
        }
        [IO.File]::WriteAllText("$badZipWithBadSig.sig.json", ($fakeSigObj | ConvertTo-Json), $utf8)
        $preSigCode = ''
        try { $null = Test-DfBackupArchive -ArchivePath $badZipWithBadSig } catch { $preSigCode = $_.Exception.Message }
        Assert-That ($preSigCode.StartsWith('SIGNING_', [StringComparison]::Ordinal)) "P1-03: Test-DfBackupArchive verifies signature before opening ZIP ($preSigCode)"
    } finally {
        $fakeSigKey.Dispose()
    }

    # B05: Restore drill detects non-catalog file drift in rpoTargetOk / rpoMismatchPaths
    $driftBak = Invoke-DfBackupRun -ProjectRoot $drillSource -OutDir (Join-Path $fixtureRoot 'b05-drift-out')
    $nonCatFile = Join-Path $drillSource 'config/drift-check.json'
    [void][IO.Directory]::CreateDirectory((Split-Path -Parent $nonCatFile))
    [IO.File]::WriteAllText($nonCatFile, '{"drift":"extra-file-added-after-backup"}' + "`n", $utf8)
    $driftDrill = Test-DfBackupRestoreDrill -ProjectRoot $drillSource -ArchivePath $driftBak.archivePath -TempRoot $fixtureRoot
    Assert-That (
        $driftDrill.integrity -ceq 'pass' -and
        -not $driftDrill.rpoTargetOk -and
        @($driftDrill.rpoMismatchPaths | Where-Object { $_ -like '*config/drift-check.json' }).Count -ge 1
    ) 'B05: Test-DfBackupRestoreDrill detects non-catalog studio file differences in rpoTargetOk'

    # P10 (Wave 3): Workspace backup map + online SQLite VACUUM INTO snapshots
    $wsRoot = Join-Path $fixtureRoot 'p10-workspace-src'
    [void][IO.Directory]::CreateDirectory((Join-Path $wsRoot 'rules'))
    [void][IO.Directory]::CreateDirectory((Join-Path $wsRoot 'orchestrator/data'))
    [IO.File]::WriteAllText((Join-Path $wsRoot 'rules/r.md'), "# Rule`n", $utf8)
    $liveDb = Join-Path $wsRoot 'orchestrator/data/arbiter-ledger.sqlite'
    # Keep committed data in the WAL, then hold a second transaction open through VACUUM INTO.
    $nodeBin = (Get-Command node -CommandType Application | Select-Object -First 1).Source
    $seedPath = Join-Path $fixtureRoot 'seed live WAL.mjs'
    $seedJs = @"
import { DatabaseSync } from 'node:sqlite';
const db = new DatabaseSync(process.argv[2]);
try {
  db.exec("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;");
  db.exec("CREATE TABLE t (id INTEGER PRIMARY KEY, val TEXT); PRAGMA wal_checkpoint(TRUNCATE);");
  db.exec("INSERT INTO t VALUES (1, 'wal-ok'); BEGIN IMMEDIATE; INSERT INTO t VALUES (2, 'pending');");
  console.log('READY');
  for await (const chunk of process.stdin) { break; }
  db.exec('ROLLBACK');
} finally {
  db.close();
}
"@
    [IO.File]::WriteAllText($seedPath, $seedJs, $utf8)
    $start = [Diagnostics.ProcessStartInfo]::new($nodeBin)
    $start.UseShellExecute = $false
    $start.RedirectStandardInput = $true
    $start.RedirectStandardOutput = $true
    foreach ($arg in @('--disable-warning=ExperimentalWarning', $seedPath, $liveDb)) {
        $start.ArgumentList.Add($arg)
    }
    $writer = [Diagnostics.Process]::Start($start)
    try {
        $ready = $writer.StandardOutput.ReadLineAsync()
        Assert-That ($ready.Wait(15000) -and $ready.Result -ceq 'READY' -and
            (Get-Item -LiteralPath "$liveDb-wal").Length -gt 32) 'P10: live writer has committed WAL frames and an open transaction'
        $wsMap = Get-DfWorkspaceBackupMap -ProjectRoot $wsRoot
        Assert-That (
            ($wsMap.included -ccontains 'rules/') -and
            (@($wsMap.sqliteSources | Where-Object { $_.exists -and $_.backupMethod -ceq 'VACUUM_INTO' }).Count -ge 1)
        ) 'P10: Get-DfWorkspaceBackupMap classifies included dirs and detects WAL SQLite sources needing VACUUM INTO'

        $snapBakDir = Join-Path $fixtureRoot 'p10-sqlite-bak-out'
        $snapBak = Invoke-DfBackupRun -ProjectRoot $wsRoot -OutDir $snapBakDir -SqliteDbSnapshots @{ arbiter = $liveDb }
        Assert-That (!$writer.HasExited) 'P10: writer remained connected during snapshot'
    } finally {
        try {
            $writer.StandardInput.Close()
            if (!$writer.WaitForExit(5000)) {
                $writer.Kill($true)
                $null = $writer.WaitForExit(5000)
                throw 'P10 writer shutdown timeout'
            }
            $writerExit = $writer.ExitCode
        } finally {
            $writer.Dispose()
        }
    }
    Assert-That ($writerExit -eq 0) 'P10: fixture rolled back the uncommitted row and closed cleanly'
    $snapVer = Test-DfBackupArchive -ArchivePath $snapBak.archivePath
    Assert-That (
        $snapBak.sqliteSnapshotCount -eq 1 -and
        $snapVer.status -ceq 'pass' -and
        (@($snapBak.files | Where-Object { $_.path -ceq 'sqlite-snapshots/arbiter.sqlite' }).Count -eq 1)
    ) 'P10: Invoke-DfBackupRun creates consistent VACUUM INTO SQLite snapshot verified by Test-DfBackupArchive'

    $snapExtract = Join-Path $fixtureRoot 'p10-sqlite-extract'
    $null = Restore-DfBackupArchive -ArchivePath $snapBak.archivePath -OutDir $snapExtract
    $restoredDb = Join-Path $snapExtract 'sqlite-snapshots/arbiter.sqlite'
    $verifyPath = Join-Path $fixtureRoot 'verify snapshot.mjs'
    $verifyJs = @"
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
const db = new DatabaseSync(process.argv[2], { readOnly: true });
try {
  assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
  const rows = db.prepare('SELECT id, val FROM t ORDER BY id').all();
  assert.deepEqual(rows.map(row => [row.id, row.val]), [[1, 'wal-ok']]);
} finally {
  db.close();
}
"@
    [IO.File]::WriteAllText($verifyPath, $verifyJs, $utf8)
    & $nodeBin --disable-warning=ExperimentalWarning $verifyPath $restoredDb
    Assert-That ($LASTEXITCODE -eq 0) 'P10: restored VACUUM INTO SQLite snapshot passes PRAGMA integrity_check and preserves WAL rows, excluding uncommitted data'

    # Wave A (T-450) R07: Dependency lockfiles preserved, runtime locks excluded transparently
    $r07Extra = Join-Path $fixtureRoot 'r07-extra'
    [void][IO.Directory]::CreateDirectory($r07Extra)
    foreach ($lf in @('Cargo.lock', 'uv.lock', 'poetry.lock', 'demo.txt')) {
        [IO.File]::WriteAllText((Join-Path $r07Extra $lf), "lock-content:$lf`n", $utf8)
    }
    [IO.File]::WriteAllText((Join-Path $r07Extra 'runtime.lock'), "pid=1234`n", $utf8)
    $r07Out = Join-Path $fixtureRoot 'r07-bak-out'
    $r07Bak = Invoke-DfBackupRun -ProjectRoot $cyrStudio -OutDir $r07Out -ExtraPaths @($r07Extra)
    $r07Paths = @($r07Bak.files | ForEach-Object { $_['path'] })
    Assert-That (
        (@($r07Paths | Where-Object { $_ -like '*/Cargo.lock' }).Count -eq 1) -and
        (@($r07Paths | Where-Object { $_ -like '*/uv.lock' }).Count -eq 1) -and
        (@($r07Paths | Where-Object { $_ -like '*/poetry.lock' }).Count -eq 1) -and
        (@($r07Paths | Where-Object { $_ -like '*/runtime.lock' }).Count -eq 0) -and
        $r07Bak.skippedCount -ge 1 -and
        (@($r07Bak.skippedPreview | Where-Object { $_['reason'] -ceq 'runtime_lock' }).Count -ge 1)
    ) 'T-450 R07: preserves Cargo.lock/uv.lock/poetry.lock and skips runtime.lock with skip reason'

    # Wave A (T-450) R01 (P0): Non-Force restore fails closed if target receives concurrent file during empty-dir window
    $r01Target = Join-Path $fixtureRoot 'r01-race-target'
    [void][IO.Directory]::CreateDirectory($r01Target)
    [void][IO.Directory]::CreateDirectory((Join-Path $r01Target 'studio'))
    [IO.File]::WriteAllText((Join-Path $r01Target 'studio/AGENTS.md'), 'local', $utf8)
    $r01Blocked = $false
    try {
        $null = Restore-DfBackupArchive -ArchivePath $cyrBak.archivePath -OutDir $r01Target
    } catch {
        $r01Blocked = ($_.Exception.Message -ceq 'BACKUP_RESTORE_OUTDIR_NOT_EMPTY')
    }
    Assert-That ($r01Blocked -and [IO.File]::ReadAllText((Join-Path $r01Target 'studio/AGENTS.md'), $utf8) -ceq 'local') 'T-450 R01: non-Force restore never overwrites concurrent file'

    # Force the second writer to finish after inventory but before publication.
    $r01Empty = Join-Path $fixtureRoot 'r01-empty-race'
    [void][IO.Directory]::CreateDirectory($r01Empty)
    $backupModule = (Get-Command Restore-DfBackupArchive).Module
    & $backupModule {
        $script:originalR01Lock = ${function:Enter-BackupTargetLock}
        function script:Enter-BackupTargetLock {
            param($ParentDir, $DestTrimmed)
            $writer = Start-ThreadJob -ArgumentList $DestTrimmed -ScriptBlock {
                param($target)
                [void][IO.Directory]::CreateDirectory((Join-Path $target 'studio'))
                [IO.File]::WriteAllText((Join-Path $target 'studio/AGENTS.md'), 'writer-two')
            }
            try {
                if (-not (Wait-Job $writer -Timeout 30)) { throw 'R01_WRITER_TIMEOUT' }
                Receive-Job $writer -ErrorAction Stop
            } finally { Remove-Job $writer -Force }
            & $script:originalR01Lock @PSBoundParameters
        }
    }
    $r01RaceErr = ''
    try {
        $null = Restore-DfBackupArchive -ArchivePath $cyrBak.archivePath -OutDir $r01Empty
    } catch {
        $r01RaceErr = $_.Exception.Message
    } finally {
        & $backupModule {
            Set-Item Function:script:Enter-BackupTargetLock $script:originalR01Lock
            Remove-Variable originalR01Lock -Scope Script
        }
    }
    Assert-That ($r01RaceErr -ceq 'BACKUP_RESTORE_OUTDIR_NOT_EMPTY') "T-450 R01: concurrent writer blocks restore ($r01RaceErr)"
    Assert-That ([IO.File]::ReadAllText((Join-Path $r01Empty 'studio/AGENTS.md'), $utf8) -ceq 'writer-two') 'T-450 R01: when concurrent writer wins, its bytes remain intact'

    # Wave A (T-450) R02: Test-BackupPublishedTree detects equal-length tampering & foreign additions
    $r02Dir = Join-Path $fixtureRoot 'r02-verify-tree'
    $r02File = Join-Path $r02Dir 'data.txt'
    [void][IO.Directory]::CreateDirectory($r02Dir)
    [IO.File]::WriteAllText($r02File, 'example', $utf8)
    $r02Sha = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($utf8.GetBytes('example'))).ToLowerInvariant()
    Assert-That ((Test-BackupPublishedTree -TargetDir $r02Dir -ExpectedHashes @{ 'data.txt' = $r02Sha }).ok) 'T-450 R02: matching SHA-256 passes'
    [IO.File]::WriteAllText($r02File, 'changed', $utf8)
    $r02Bad = Test-BackupPublishedTree -TargetDir $r02Dir -ExpectedHashes @{ 'data.txt' = $r02Sha }
    Assert-That (-not $r02Bad.ok -and ($r02Bad.mismatches -ccontains 'sha:data.txt')) 'T-450 R02: detects equal-length content tampering'
    [IO.File]::WriteAllText((Join-Path $r02Dir 'foreign.txt'), 'keep', $utf8)
    $r02For = Test-BackupPublishedTree -TargetDir $r02Dir -ExpectedHashes @{ 'data.txt' = $r02Sha }
    Assert-That (-not $r02For.ok -and ($r02For.foreignFiles -ccontains 'foreign.txt')) 'T-450 R02: flags foreign unexpected file'

    # Wave A (T-450) R03: Bidirectional drill catches modified AGENTS.md, .etalon.json, deleted task, and -Strict fails closed
    $r03Src = Join-Path $fixtureRoot 'r03-drill-src'
    Copy-Item -LiteralPath $drillSource -Destination $r03Src -Recurse
    [void][IO.Directory]::CreateDirectory((Join-Path $r03Src 'tasks'))
    [IO.File]::WriteAllText((Join-Path $r03Src 'AGENTS.md'), "# V1`n", $utf8)
    [IO.File]::WriteAllText((Join-Path $r03Src '.etalon.json'), '{"v":1}' + "`n", $utf8)
    [IO.File]::WriteAllText((Join-Path $r03Src 'tasks/test.md'), "# Task`n", $utf8)
    $r03BakOut = Join-Path $fixtureRoot 'r03-bak-out'
    $r03Bak = Invoke-DfBackupRun -ProjectRoot $r03Src -OutDir $r03BakOut
    [IO.File]::WriteAllText((Join-Path $r03Src 'AGENTS.md'), "# V2`n", $utf8)
    [IO.File]::WriteAllText((Join-Path $r03Src '.etalon.json'), '{"v":2}' + "`n", $utf8)
    [IO.File]::Delete((Join-Path $r03Src 'tasks/test.md'))
    $r03Drill = Test-DfBackupRestoreDrill -ProjectRoot $r03Src -ArchivePath $r03Bak.archivePath -TempRoot $fixtureRoot
    Assert-That (
        $r03Drill.integrity -ceq 'pass' -and
        -not $r03Drill.snapshotMatch -and
        -not $r03Drill.rpoTargetOk -and
        $null -ne $r03Drill.archiveAgeSec -and
        ($r03Drill.diff.modified -ccontains 'AGENTS.md') -and
        ($r03Drill.diff.modified -ccontains '.etalon.json') -and
        ($r03Drill.diff.deleted -ccontains 'tasks/test.md')
    ) 'T-450 R03: bidirectional drill detects modified root files and deleted tasks'
    $r03StrictErr = $false
    try { $null = Test-DfBackupRestoreDrill -ProjectRoot $r03Src -ArchivePath $r03Bak.archivePath -TempRoot $fixtureRoot -Strict } catch { $r03StrictErr = $_.Exception.Message.StartsWith('BACKUP_DRILL_SNAPSHOT_DRIFT:') }
    Assert-That $r03StrictErr 'T-450 R03: drill -Strict fails closed on snapshot drift'
    # T-504 (KMI-004/KMI-005): keyPinned/signatureTrust fields and corrupt restore journal fail-closed
    Assert-That ($verRes.PSObject.Properties.Name -contains 'keyPinned' -and -not $verRes.keyPinned -and $verRes.signatureTrust -ceq 'UNSIGNED') 'T-504 KMI-004: unsigned verify reports keyPinned=false and signatureTrust=UNSIGNED'
    $kmiRestoreDir = Join-Path $fixtureRoot 'kmi504-restore'
    $kmiRest = Restore-DfBackupArchive -ArchivePath $bakRes.archivePath -OutDir $kmiRestoreDir
    Assert-That ($kmiRest.PSObject.Properties.Name -contains 'keyPinned' -and $kmiRest.signatureTrust -ceq 'UNSIGNED') 'T-504 KMI-004: restore result exposes keyPinned and signatureTrust'

    Import-Module (Join-Path $repoRoot 'scripts/lib/StudioSigning.psm1') -Force
    $kmiKeys = New-DfSigningKeyPair -OutDir (Join-Path $fixtureRoot 'kmi504-keys')
    $null = New-DfArtifactSignature -ArtifactPath $bakRes.archivePath -PrivateKeyPath $kmiKeys.privateKeyPath
    $unpinnedVer = Test-DfBackupArchive -ArchivePath $bakRes.archivePath
    Assert-That ($unpinnedVer.signatureVerified -and -not $unpinnedVer.keyPinned -and $unpinnedVer.signatureTrust -ceq 'CRYPTO_VALID_UNPINNED') 'T-504 KMI-004: valid unpinned signature reports CRYPTO_VALID_UNPINNED'
    $pinnedVer = Test-DfBackupArchive -ArchivePath $bakRes.archivePath -PublicKeyPath $kmiKeys.publicKeyPath
    Assert-That ($pinnedVer.signatureVerified -and $pinnedVer.keyPinned -and $pinnedVer.signatureTrust -ceq 'PINNED_TRUSTED') 'T-504 KMI-004: pinned signature reports PINNED_TRUSTED'

    $jParent = Join-Path $fixtureRoot 'kmi504-jparent'
    $jDest = Join-Path $jParent 'target'
    [void][IO.Directory]::CreateDirectory($jParent)
    [IO.File]::WriteAllText((Join-Path $jParent '.df-restore-journal-corrupt.json'), '{broken-json', $utf8)
    $jErr = $false
    try { $null = Restore-DfBackupArchive -ArchivePath $bakRes.archivePath -OutDir $jDest } catch { $jErr = $_.Exception.Message.StartsWith('BACKUP_RESTORE_JOURNAL_CORRUPT:') }
    Assert-That $jErr 'T-504 KMI-005: corrupt .df-restore-journal-*.json blocks restore with BACKUP_RESTORE_JOURNAL_CORRUPT'

    # T-522 KMI-003 / KMI-012: sqliteCovered uses set-difference & recursive discovery, and gates rpoTargetOk
    $sqlSrc = Join-Path $fixtureRoot 't522-sql-src'
    Copy-Item -LiteralPath $drillSource -Destination $sqlSrc -Recurse
    $sqlData = Join-Path $sqlSrc 'data'
    $sqlSub = Join-Path $sqlData 'sub'
    [void][IO.Directory]::CreateDirectory($sqlSub)
    $appDb = Join-Path $sqlData 'app.sqlite'
    $otherDb = Join-Path $fixtureRoot 'other.sqlite'
    $nestedDb = Join-Path $sqlSub 'nested.sqlite'
    $nodeBin = (Get-Command node -CommandType Application | Select-Object -First 1).Source
    $initSqlCode = 'import { DatabaseSync } from "node:sqlite"; for (const p of process.argv.slice(1)) { const db = new DatabaseSync(p); db.exec("CREATE TABLE IF NOT EXISTS t(id INTEGER PRIMARY KEY)"); db.close(); }'
    & $nodeBin --disable-warning=ExperimentalWarning -e $initSqlCode $appDb $otherDb $nestedDb
    if ($LASTEXITCODE -ne 0) { throw 'Failed to create sqlite fixtures for T-522' }

    $sqlBakWrong = Invoke-DfBackupRun -ProjectRoot $sqlSrc -OutDir (Join-Path $fixtureRoot 't522-bak-wrong') -SqliteDbSnapshots @{ other = $otherDb }
    $drillWrong = Test-DfBackupRestoreDrill -ProjectRoot $sqlSrc -ArchivePath $sqlBakWrong.archivePath -TempRoot $fixtureRoot
    Assert-That (
        -not $drillWrong.sqliteCovered -and
        $drillWrong.excludedSqliteCount -eq 2 -and
        -not $drillWrong.rpoTargetOk -and
        (@($drillWrong.missingSqlitePaths) -ccontains 'data/app.sqlite') -and
        (@($drillWrong.missingSqlitePaths) -ccontains 'data/sub/nested.sqlite')
    ) 'T-522 KMI-012: sqliteCovered rejects wrong-name snapshot and detects nested data/sub/*.sqlite'

    $sqlBakFull = Invoke-DfBackupRun -ProjectRoot $sqlSrc -OutDir (Join-Path $fixtureRoot 't522-bak-full') -SqliteDbSnapshots @{ app = $appDb; nested = $nestedDb }
    $drillFull = Test-DfBackupRestoreDrill -ProjectRoot $sqlSrc -ArchivePath $sqlBakFull.archivePath -TempRoot $fixtureRoot
    Assert-That (
        $drillFull.sqliteCovered -and
        $drillFull.excludedSqliteCount -eq 0 -and
        $drillFull.rpoTargetOk
    ) 'T-522 KMI-012: sqliteCovered=true and rpoTargetOk=true when all live sqlite DBs are snapshotted'
} finally {
    Remove-GitFixtureTempDirectory $fixtureRoot
}
# Wave V5-2D Backup regressions (A3-029/030/031/054a)
$v52dBakSrc = [IO.File]::ReadAllText((Join-Path $repoRoot 'scripts/lib/StudioBackup.psm1'))
Assert-That ($v52dBakSrc -match 'externalPath = if \(\$null -eq \$relSrc\)') 'V5-2D A3-029: external SQLite path preserved'
Assert-That ($v52dBakSrc -match "state'\] = 'completed'") 'V5-2D A3-030: journal transitioned on delete failure'
Assert-That ($v52dBakSrc -match 'Diff frame: relative to restored backup checkpoint') 'V5-2D A3-031: explicit drill diff frame contract'
Assert-That ($v52dBakSrc -match 'if \(\$DryRun\) \{\s*if \(\(\$manifestFiles\.Count \+ 1\)') 'V5-2D A3-054a: DryRun enforces limits'
& (Join-Path $PSScriptRoot 'df-signing-checks.ps1') -V2Root $repoRoot
