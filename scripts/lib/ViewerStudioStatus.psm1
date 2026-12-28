#Requires -Version 7.6
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$script:ViewerStatusUtf8 = [Text.UTF8Encoding]::new($false, $true)
$script:ViewerBackupVerifyCache = @{}

function Get-StudioStatus {
    param([Parameter(Mandatory)][string]$RepoRoot)
    $root = $RepoRoot
    $studioVersion = 'unknown'
    $dfPath = Join-Path $root 'scripts/df.ps1'
    if (Test-Path -LiteralPath $dfPath -PathType Leaf) {
        try {
            $dfRaw = [IO.File]::ReadAllText($dfPath, $script:ViewerStatusUtf8)
            $verMatch = [regex]::Match($dfRaw, '\$cliVersion\s*=\s*''([^'']+)''')
            if ($verMatch.Success) { $studioVersion = $verMatch.Groups[1].Value }
        } catch {}
    }

    $localRecords = 0
    $acceptedRecords = 0
    $draftRecords = 0
    $kbSchemaVersion = 1
    $catPath = Join-Path $root 'knowledge/catalog.json'
    if (Test-Path -LiteralPath $catPath -PathType Leaf) {
        try {
            $catObj = [IO.File]::ReadAllText($catPath, $script:ViewerStatusUtf8) | ConvertFrom-Json
            if ($null -ne $catObj.schemaVersion) { $kbSchemaVersion = [int]$catObj.schemaVersion }
            if ($null -ne $catObj.records) {
                $recs = @($catObj.records)
                $localRecords = $recs.Count
                $acceptedRecords = @($recs | Where-Object { $_.status -ceq 'accepted' }).Count
                $draftRecords = @($recs | Where-Object { $_.status -ceq 'draft' }).Count
            }
        } catch {}
    }

    $sharedConfigured = $false
    $sharedAvailable = $false
    $sharedRecords = 0
    $sharedInboxPending = 0
    if (Get-Command Resolve-KbSharedRoot -ErrorAction SilentlyContinue) {
        $sharedRoot = $null
        try {
            $sharedRoot = Resolve-KbSharedRoot -ProjectRoot $root
        } catch {
            if ($_.Exception.Message -eq 'KB_SHARED_UNAVAILABLE') { $sharedConfigured = $true }
            $sharedRoot = $null
        }
        if (-not [string]::IsNullOrWhiteSpace($sharedRoot)) {
            $sharedConfigured = $true
            $sharedCatPath = Join-Path $sharedRoot 'knowledge/catalog.json'
            if (Test-Path -LiteralPath $sharedCatPath -PathType Leaf) {
                try {
                    $shCat = [IO.File]::ReadAllText($sharedCatPath, $script:ViewerStatusUtf8) | ConvertFrom-Json
                    if ($null -ne $shCat.records) {
                        $sharedRecords = @($shCat.records).Count
                        $sharedAvailable = $true
                    }
                } catch {}
            }
            $inboxDir = Join-Path $sharedRoot 'data/knowledge/inbox'
            if (Test-Path -LiteralPath $inboxDir -PathType Container) {
                try {
                    $sharedInboxPending = @(Get-ChildItem -LiteralPath $inboxDir -Filter '*.json' -File -ErrorAction SilentlyContinue).Count
                } catch {}
            }
        }
    }

    $profileIds = @()
    $profilesPath = Join-Path $root 'config/project-profiles.json'
    if (Test-Path -LiteralPath $profilesPath -PathType Leaf) {
        try {
            $profCfg = [IO.File]::ReadAllText($profilesPath, $script:ViewerStatusUtf8) | ConvertFrom-Json
            if ($null -ne $profCfg.profiles) {
                $profileIds = @($profCfg.profiles | ForEach-Object { [string]$_.id })
            }
        } catch {}
    }

    $specStatus = 'unknown'
    $tzPath = Join-Path $root 'spec/ТЗ.md'
    if (Test-Path -LiteralPath $tzPath -PathType Leaf) {
        try {
            $tzRaw = [IO.File]::ReadAllText($tzPath, $script:ViewerStatusUtf8)
            $stMatch = [regex]::Match($tzRaw, '(?m)^\*\*Статус:\*\*\s*(?<st>[^\r\n]+)')
            if ($stMatch.Success) { $specStatus = $stMatch.Groups['st'].Value.Trim() }
        } catch {}
    }

    $mcpToolsCount = 0
    $mcpPath = Join-Path $root 'scripts/lib/DfMcp.psm1'
    if (Test-Path -LiteralPath $mcpPath -PathType Leaf) {
        try {
            $mcpRaw = [IO.File]::ReadAllText($mcpPath, $script:ViewerStatusUtf8)
            $defMatch = [regex]::Match($mcpRaw, '(?ms)function\s+Get-McpToolDefinitions\b.*?(?=\r?\nfunction\s+|\z)')
            if ($defMatch.Success) {
                $mcpToolsCount = ([regex]::Matches($defMatch.Value, "(?m)^\s*name\s*=\s*'[^']+'")).Count
            }
        } catch {}
    }

    $backupInfo = [ordered]@{
        available          = $false
        latestFile         = $null
        sidecarPresent     = $false
        verifiedSidecar    = $false
        fileCount          = 0
        totalBytes         = 0
        archiveSha256Short = $null
        signaturePresent   = $false
        signed             = $false
        trustedKey         = $false
        verificationStatus = 'NONE'
    }
    $backupCandidates = [Collections.Generic.List[string]]::new()
    $envBackupDir = [Environment]::GetEnvironmentVariable('DF_BACKUPS_DIR')
    if (-not [string]::IsNullOrWhiteSpace($envBackupDir)) {
        $backupCandidates.Add($envBackupDir.Trim())
    } else {
        $wsRootsCandidates = [Collections.Generic.List[string]]::new()
        $envWsRoots = [Environment]::GetEnvironmentVariable('DF_WORKSPACE_ROOTS_PATH')
        if (-not [string]::IsNullOrWhiteSpace($envWsRoots)) { $wsRootsCandidates.Add($envWsRoots) }
        if ($env:USERPROFILE) {
            $wsRootsCandidates.Add((Join-Path $env:USERPROFILE '.gemini\antigravity\plugin_data\df-control-center\workspace-roots.json'))
        }
        foreach ($wsRootsFile in $wsRootsCandidates) {
            if ([string]::IsNullOrWhiteSpace($wsRootsFile) -or -not (Test-Path -LiteralPath $wsRootsFile -PathType Leaf)) { continue }
            try {
                $wsObj = Get-Content -LiteralPath $wsRootsFile -Raw -Encoding utf8 | ConvertFrom-Json -AsHashtable
                $wsBak = if ($wsObj -and $wsObj.ContainsKey('backupsDir')) { [string]$wsObj['backupsDir'] } else { '' }
                if (-not [string]::IsNullOrWhiteSpace($wsBak)) { $backupCandidates.Add($wsBak.Trim()) }
            } catch {}
        }
        $parent1 = Split-Path -Parent $root
        if ($parent1 -and (Split-Path -Leaf $parent1) -ieq '.worktrees') {
            $adminRoot = Split-Path -Parent $parent1
            $studioHome = Split-Path -Parent $adminRoot
            if ($studioHome) { $backupCandidates.Add((Join-Path $studioHome 'Backups')) }
        } elseif ($parent1) {
            $backupCandidates.Add((Join-Path $parent1 'Backups'))
        }
    }
    foreach ($bkDir in $backupCandidates) {
        if ($backupInfo.available) { continue }
        if ([string]::IsNullOrWhiteSpace($bkDir) -or -not (Test-Path -LiteralPath $bkDir -PathType Container)) { continue }
        $zips = @(Get-ChildItem -LiteralPath $bkDir -Filter 'studio-backup-*.zip' -File -ErrorAction SilentlyContinue | Sort-Object Name -Descending)
        if ($zips.Count -gt 0) {
            $latestZip = $zips[0]
            $backupInfo.available = $true
            $backupInfo.latestFile = $latestZip.Name
            $sigPath = $latestZip.FullName + '.sig.json'
            $sidecarPath = $latestZip.FullName + '.sha256.json'
            $backupInfo.sidecarPresent = (Test-Path -LiteralPath $sidecarPath -PathType Leaf)
            $backupInfo.signaturePresent = (Test-Path -LiteralPath $sigPath -PathType Leaf)

            $verifiedArchive = $null
            if (Get-Command -Name 'Test-DfBackupArchive' -ErrorAction SilentlyContinue) {
                $sidecarMeta = if ([IO.File]::Exists($sidecarPath)) {
                    $scFi = [IO.FileInfo]::new($sidecarPath)
                    "$($scFi.Length):$($scFi.LastWriteTimeUtc.Ticks)"
                } else {
                    'none'
                }
                $sigMeta = if ([IO.File]::Exists($sigPath)) {
                    $sgFi = [IO.FileInfo]::new($sigPath)
                    "$($sgFi.Length):$($sgFi.LastWriteTimeUtc.Ticks)"
                } else {
                    'none'
                }
                $backupCacheKey = "$($latestZip.FullName)|$($latestZip.Length)|$($latestZip.LastWriteTimeUtc.Ticks)|$sidecarMeta|$sigMeta"
                if ($script:ViewerBackupVerifyCache.ContainsKey($backupCacheKey)) {
                    $verifiedArchive = $script:ViewerBackupVerifyCache[$backupCacheKey]
                } else {
                    try {
                        $verifiedArchive = Test-DfBackupArchive -ArchivePath $latestZip.FullName
                    } catch {
                        $verifiedArchive = $null
                    }
                    if ($null -ne $verifiedArchive) {
                        if ($script:ViewerBackupVerifyCache.Count -ge 16) {
                            $script:ViewerBackupVerifyCache.Clear()
                        }
                        $script:ViewerBackupVerifyCache[$backupCacheKey] = $verifiedArchive
                    }
                }
            }
            if ($null -ne $verifiedArchive -and [string]$verifiedArchive.status -ceq 'pass') {
                $backupInfo.verifiedSidecar = $true
                $backupInfo.fileCount = [int]$verifiedArchive.verifiedFiles
                $backupInfo.totalBytes = [long]$verifiedArchive.totalBytes
                $shaFull = [string]$verifiedArchive.archiveSha256
                $backupInfo.archiveSha256Short = if ($shaFull.Length -gt 12) { $shaFull.Substring(0, 12) } else { $shaFull }
                $backupInfo.signed = [bool]$verifiedArchive.signatureVerified
                $backupInfo.trustedKey = $false
                $backupInfo.verificationStatus = if ($backupInfo.signed) { 'VERIFIED_SIGNED' } else { 'VERIFIED_SHA256' }
            } else {
                $backupInfo.verifiedSidecar = $false
                $backupInfo.signed = $false
                $backupInfo.trustedKey = $false
                $backupInfo.verificationStatus = if ($backupInfo.sidecarPresent -or $backupInfo.signaturePresent) { 'INVALID' } else { 'UNVERIFIED' }
                if ($backupInfo.sidecarPresent) {
                    try {
                        $scObj = [IO.File]::ReadAllText($sidecarPath, $script:ViewerStatusUtf8) | ConvertFrom-Json -ErrorAction Stop
                        if ($null -ne $scObj.PSObject.Properties['fileCount']) { $backupInfo.fileCount = [int]$scObj.fileCount }
                        if ($null -ne $scObj.PSObject.Properties['totalBytes']) { $backupInfo.totalBytes = [long]$scObj.totalBytes }
                        if ($null -ne $scObj.PSObject.Properties['archiveSha256'] -and $scObj.archiveSha256) {
                            $shaFull = [string]$scObj.archiveSha256
                            $backupInfo.archiveSha256Short = if ($shaFull.Length -gt 12) { $shaFull.Substring(0, 12) } else { $shaFull }
                        }
                    } catch {}
                }
            }
        }
    }

    $wfCount = 0
    $ctrlCount = 0
    $humanGates = @('G4', 'Merge', 'G6')
    $wfPath = Join-Path $root 'config/process-workflows.json'
    if (Test-Path -LiteralPath $wfPath -PathType Leaf) {
        try {
            $wfCfg = [IO.File]::ReadAllText($wfPath, $script:ViewerStatusUtf8) | ConvertFrom-Json
            if ($null -ne $wfCfg.workflows) { $wfCount = @($wfCfg.workflows).Count }
            if ($null -ne $wfCfg.safetyControls) { $ctrlCount = @($wfCfg.safetyControls).Count }
            if ($null -ne $wfCfg.harness -and $null -ne $wfCfg.harness.humanGates) {
                $humanGates = @($wfCfg.harness.humanGates | ForEach-Object { [string]$_ })
            }
        } catch {}
    }
    $opsLabel = if ($backupInfo.signed -and $backupInfo.verifiedSidecar) {
        'SignedBackup'
    } elseif ($backupInfo.verifiedSidecar) {
        'Sha256Backup'
    } elseif ($backupInfo.available) {
        'UnverifiedBackup'
    } else {
        'Pending'
    }

    return [ordered]@{
        studioVersion = $studioVersion
        knowledge     = [ordered]@{
            localRecords       = $localRecords
            acceptedRecords    = $acceptedRecords
            draftRecords       = $draftRecords
            schemaVersion      = $kbSchemaVersion
            sharedConfigured   = $sharedConfigured
            sharedAvailable    = $sharedAvailable
            sharedRecords      = $sharedRecords
            sharedInboxPending = $sharedInboxPending
        }
        profiles      = [ordered]@{
            count = $profileIds.Count
            ids   = $profileIds
        }
        supplyChain   = [ordered]@{
            sbomFormat           = 'CycloneDX 1.5'
            embeddedHandoverSbom = (Test-Path -LiteralPath (Join-Path $root 'scripts/lib/ProjectHandover.psm1') -PathType Leaf)
            depsAuditAvailable   = (Test-Path -LiteralPath (Join-Path $root 'scripts/lib/DepsAudit.psm1') -PathType Leaf)
        }
        backup        = $backupInfo
        automation    = [ordered]@{
            workflowCount       = $wfCount
            safetyControlCount  = $ctrlCount
            humanGates          = @($humanGates)
            specEngineReady     = (Test-Path -LiteralPath (Join-Path $root 'scripts/lib/SpecEngine.psm1') -PathType Leaf)
            workflowEngineReady = (Test-Path -LiteralPath (Join-Path $root 'scripts/lib/StudioWorkflow.psm1') -PathType Leaf)
            doraFramework       = 'DORA-2025-2026+AI'
            governance          = [ordered]@{
                oarTargetMaxMinutes   = 8
                oarAlertAboveMinutes  = 20
                reviewCorridor        = '60-85%'
                calibrationMinSamples = 15
                dryRunDefault         = $true
            }
            customerDashboard   = [ordered]@{
                scope   = 'Spec+Traceability'
                quality = 'Oracle+ASI01-10'
                ops     = $opsLabel
            }
        }
        releaseReadiness = [ordered]@{
            specStatus    = $specStatus
            mcpToolsCount = $mcpToolsCount
            localeCount   = 10
            themeCount    = 18
            observedAtUtc = [DateTimeOffset]::UtcNow.ToString('o')
        }
    }
}

Export-ModuleMember -Function @('Get-StudioStatus')
