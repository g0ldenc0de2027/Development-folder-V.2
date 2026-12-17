#Requires -Version 7.6
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$RegistryPath,
    [ValidateRange(1024, 65535)][int]$Port = 8765
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$utf8 = [Text.UTF8Encoding]::new($false, $true)

Import-Module (Join-Path $PSScriptRoot 'lib/ProjectPeriod.psm1')
Import-Module (Join-Path $PSScriptRoot 'lib/ProjectProgress.psm1')
Import-Module (Join-Path $PSScriptRoot 'lib/ProjectRemainingWork.psm1')
Import-Module (Join-Path $PSScriptRoot 'lib/ProjectForecast.psm1')
Import-Module (Join-Path $PSScriptRoot 'lib/ProjectCost.psm1')
$velocityModule = Join-Path $PSScriptRoot 'lib/ProjectVelocity.psm1'
if (Test-Path -LiteralPath $velocityModule) { Import-Module $velocityModule }
$studioBackupModule = Join-Path $PSScriptRoot 'lib/StudioBackup.psm1'
if (Test-Path -LiteralPath $studioBackupModule) { Import-Module $studioBackupModule }
$kbIndexModule = Join-Path $PSScriptRoot 'lib/KbIndex.psm1'
if (Test-Path -LiteralPath $kbIndexModule) { Import-Module $kbIndexModule }
$specEngineModule = Join-Path $PSScriptRoot 'lib/SpecEngine.psm1'
if (Test-Path -LiteralPath $specEngineModule) { Import-Module $specEngineModule }
$workflowModule = Join-Path $PSScriptRoot 'lib/StudioWorkflow.psm1'
if (Test-Path -LiteralPath $workflowModule) { Import-Module $workflowModule }
$script:StudioRepoRoot = Split-Path -Parent $PSScriptRoot

function Get-StudioStatus {
    $root = $script:StudioRepoRoot
    $studioVersion = 'unknown'
    $dfPath = Join-Path $root 'scripts/df.ps1'
    if (Test-Path -LiteralPath $dfPath -PathType Leaf) {
        try {
            $dfRaw = [IO.File]::ReadAllText($dfPath, $utf8)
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
            $catObj = [IO.File]::ReadAllText($catPath, $utf8) | ConvertFrom-Json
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
                    $shCat = [IO.File]::ReadAllText($sharedCatPath, $utf8) | ConvertFrom-Json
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
            $profCfg = [IO.File]::ReadAllText($profilesPath, $utf8) | ConvertFrom-Json
            if ($null -ne $profCfg.profiles) {
                $profileIds = @($profCfg.profiles | ForEach-Object { [string]$_.id })
            }
        } catch {}
    }

    $specStatus = 'unknown'
    $tzPath = Join-Path $root 'spec/ТЗ.md'
    if (Test-Path -LiteralPath $tzPath -PathType Leaf) {
        try {
            $tzRaw = [IO.File]::ReadAllText($tzPath, $utf8)
            $stMatch = [regex]::Match($tzRaw, '(?m)^\*\*Статус:\*\*\s*(?<st>[^\r\n]+)')
            if ($stMatch.Success) { $specStatus = $stMatch.Groups['st'].Value.Trim() }
        } catch {}
    }

    $mcpToolsCount = 0
    $mcpPath = Join-Path $root 'scripts/lib/DfMcp.psm1'
    if (Test-Path -LiteralPath $mcpPath -PathType Leaf) {
        try {
            $mcpRaw = [IO.File]::ReadAllText($mcpPath, $utf8)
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
    if (-not [string]::IsNullOrWhiteSpace($envBackupDir)) { $backupCandidates.Add($envBackupDir) }
    $parent1 = Split-Path -Parent $root
    if ($parent1 -and (Split-Path -Leaf $parent1) -ieq '.worktrees') {
        $adminRoot = Split-Path -Parent $parent1
        $studioHome = Split-Path -Parent $adminRoot
        if ($studioHome) { $backupCandidates.Add((Join-Path $studioHome 'Backups')) }
    } elseif ($parent1) {
        $backupCandidates.Add((Join-Path $parent1 'Backups'))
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
                try {
                    $verifiedArchive = Test-DfBackupArchive -ArchivePath $latestZip.FullName
                } catch {
                    $verifiedArchive = $null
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
                        $scObj = [IO.File]::ReadAllText($sidecarPath, $utf8) | ConvertFrom-Json -ErrorAction Stop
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
            $wfCfg = [IO.File]::ReadAllText($wfPath, $utf8) | ConvertFrom-Json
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

function Search-StudioKb {
    param(
        [Parameter(Mandatory)][string]$Query,
        [bool]$IncludeShared = $true
    )

    $q = $Query.Trim()
    if ($q.Length -gt 120) { $q = $q.Substring(0, 120) }
    $root = $script:StudioRepoRoot
    $federated = $false
    $sharedAvailable = $false
    $res = $null

    if (Get-Command Search-KbFederated -ErrorAction SilentlyContinue) {
        if ($IncludeShared) {
            try {
                $res = Search-KbFederated -ProjectRoot $root -Query $q -IncludeShared -Limit 8 -MaxOutputBytes 16384
                $federated = [bool]$res.federated
                $sharedAvailable = $federated
            } catch {
                if ($_.Exception.Message -eq 'KB_SHARED_UNAVAILABLE') {
                    $sharedAvailable = $false
                    $res = Search-KbFederated -ProjectRoot $root -Query $q -Limit 8 -MaxOutputBytes 16384
                } else {
                    throw
                }
            }
        } else {
            $res = Search-KbFederated -ProjectRoot $root -Query $q -Limit 8 -MaxOutputBytes 16384
        }
    }

    $hits = [Collections.Generic.List[object]]::new()
    if ($null -ne $res -and $null -ne $res.hits) {
        foreach ($h in $res.hits) {
            $snip = [regex]::Replace([string]$h.snippet, '[A-Za-z]:\\[^\s"''<>]+', '<path>')
            $hits.Add([ordered]@{
                origin = [string]$h.origin
                id     = [string]$h.id
                kind   = [string]$h.kind
                title  = [string]$h.title
                status = [string]$h.status
                snippet = $snip
            })
        }
    }

    return [ordered]@{
        query           = $q
        requestedShared = [bool]$IncludeShared
        federated       = $federated
        sharedAvailable = $sharedAvailable
        scope           = $(if ($federated) { 'local+shared' } else { 'local' })
        partial         = ([bool]$IncludeShared -and -not $sharedAvailable)
        totalMatches    = if ($null -ne $res -and $null -ne $res.totalMatches) { [int]$res.totalMatches } else { $hits.Count }
        hits            = @($hits)
    }
}

function Get-ProjectSddStatus($Project) {
    $projRoot = if ($null -ne $Project -and $Project.sources -and $Project.sources.Count -gt 0) {
        [string]$Project.sources[0].path
    } else { '' }

    $lcOut = [ordered]@{ status = 'not_configured'; initialized = $false; currentState = ''; riskProfile = 'Standard'; allowedTransitions = @(); humanGates = @{} }
    $scOut = [ordered]@{ status = 'not_configured'; total = 0; implemented = 0; partial = 0; missing = 0; stale = 0 }
    $inOut = [ordered]@{ status = 'not_configured'; protocolFactsCount = 0; trapGalleryChecked = 0; trapGalleryTotal = 0; openBlockers = 0; openQuestions = 0; assumptionsCount = 0; glossaryTermsCount = 0 }
    $ctOut = [ordered]@{ status = 'not_configured'; openApiVersion = ''; pathCount = 0; operationCount = 0; hasRfc9457 = $false; brokenRefsCount = 0 }
    $orOut = [ordered]@{ status = 'not_configured'; scannedFiles = 0; errorCount = 0; warningCount = 0 }

    if (-not [string]::IsNullOrWhiteSpace($projRoot) -and (Test-Path -LiteralPath $projRoot -PathType Container)) {
        if (Get-Command Get-DfLifecycleStatus -ErrorAction SilentlyContinue) {
            try {
                $r = Get-DfLifecycleStatus -ProjectRoot $projRoot
                $lcOut = [ordered]@{
                    status             = [string]$r.status
                    initialized        = [bool]$r.initialized
                    currentState       = [string]$r.currentState
                    riskProfile        = [string]$r.riskProfile
                    allowedTransitions = @($r.allowedTransitions)
                    humanGates         = $r.humanGates
                }
            } catch {
                $lcOut = [ordered]@{ status = 'unavailable'; initialized = $false; currentState = ''; riskProfile = 'Standard'; allowedTransitions = @(); humanGates = @{} }
            }
        }

        $riskProf = if ($lcOut.riskProfile -cin @('Lite', 'Standard', 'Full')) { [string]$lcOut.riskProfile } else { 'Standard' }

        if ((Test-Path -LiteralPath (Join-Path $projRoot 'spec/spec.md') -PathType Leaf) -and (Get-Command Invoke-DfSpecConverge -ErrorAction SilentlyContinue)) {
            try {
                $r = Invoke-DfSpecConverge -ProjectRoot $projRoot
                $scOut = [ordered]@{
                    status      = [string]$r.status
                    total       = [int]$r.total
                    implemented = [int]$r.implemented
                    partial     = [int]$r.partial
                    missing     = [int]$r.missing
                    stale       = [int]$r.stale
                }
            } catch {
                $scOut = [ordered]@{ status = 'unavailable'; total = 0; implemented = 0; partial = 0; missing = 0; stale = 0 }
            }
        }

        if (((Test-Path -LiteralPath (Join-Path $projRoot 'intake/protocol.md') -PathType Leaf) -or (Test-Path -LiteralPath (Join-Path $projRoot 'intake/questions.md') -PathType Leaf)) -and (Get-Command Invoke-DfIntakeAudit -ErrorAction SilentlyContinue)) {
            try {
                $r = Invoke-DfIntakeAudit -ProjectRoot $projRoot -RiskProfile $riskProf
                $inOut = [ordered]@{
                    status             = [string]$r.status
                    protocolFactsCount = [int]$r.protocolFactsCount
                    trapGalleryChecked = [int]$r.trapGalleryChecked
                    trapGalleryTotal   = [int]$r.trapGalleryTotal
                    openBlockers       = [int]$r.openBlockers
                    openQuestions      = [int]$r.openQuestions
                    assumptionsCount   = [int]$r.assumptionsCount
                    glossaryTermsCount = [int]$r.glossaryTermsCount
                }
            } catch {
                $inOut = [ordered]@{ status = 'unavailable'; protocolFactsCount = 0; trapGalleryChecked = 0; trapGalleryTotal = 0; openBlockers = 0; openQuestions = 0; assumptionsCount = 0; glossaryTermsCount = 0 }
            }
        }

        if ((Test-Path -LiteralPath (Join-Path $projRoot 'contracts/openapi.yaml') -PathType Leaf) -and (Get-Command Invoke-DfContractAudit -ErrorAction SilentlyContinue)) {
            try {
                $r = Invoke-DfContractAudit -ProjectRoot $projRoot
                $ctOut = [ordered]@{
                    status          = [string]$r.status
                    openApiVersion  = [string]$r.openApiVersion
                    pathCount       = [int]$r.pathCount
                    operationCount  = [int]$r.operationCount
                    hasRfc9457      = [bool]$r.hasRfc9457
                    brokenRefsCount = @($r.brokenRefs).Count
                }
            } catch {
                $ctOut = [ordered]@{ status = 'unavailable'; openApiVersion = ''; pathCount = 0; operationCount = 0; hasRfc9457 = $false; brokenRefsCount = 0 }
            }
        }

        if (Get-Command Invoke-DfTestOracleAudit -ErrorAction SilentlyContinue) {
            try {
                $r = Invoke-DfTestOracleAudit -ProjectRoot $projRoot
                $orOut = [ordered]@{
                    status       = [string]$r.status
                    scannedFiles = [int]$r.scannedFiles
                    errorCount   = [int]$r.errorCount
                    warningCount = [int]$r.warningCount
                }
            } catch {
                $orOut = [ordered]@{ status = 'unavailable'; scannedFiles = 0; errorCount = 0; warningCount = 0 }
            }
        }
    }

    return [ordered]@{
        schemaVersion = 1
        projectId     = [string]$Project.id
        observedAtUtc = [DateTimeOffset]::UtcNow.ToString('o')
        lifecycle     = $lcOut
        specConverge  = $scOut
        intake        = $inOut
        contract      = $ctOut
        oracle        = $orOut
    }
}

function Read-Field([string]$Card, [string]$Label) {
    $marker = if ($Label -eq 'Статус') { '(?:-[ \t]+)?' } else { '' }
    $match = [regex]::Match($Card, '(?im)^[ \t]*' + $marker + '(?:\*\*)?' + [regex]::Escape($Label) +
        '[ \t]*:(?:\*\*)?[ \t]*(?<value>[^\r\n]*)')
    $match.Groups['value'].Value.Trim().Trim('*')
}

function Read-TaskTableField([string]$Card, [string]$Label) {
    $pattern = '(?m)^[ \t]*\|[ \t]*' + [regex]::Escape($Label) + '[ \t]*\|(?<value>[^|\r\n]*)\|[ \t]*\r?$'
    $intro = [regex]::Split($Card, '(?m)^##[ \t]+', 0)[0]
    $tables = [regex]::Matches($intro, '(?m)^\|[ \t]*Поле[ \t]*\|[ \t]*Значение[ \t]*\|[ \t]*\r?\n\|[ \t]*-{3,}[ \t]*\|[ \t]*-{3,}[ \t]*\|[ \t]*\r?\n(?<rows>(?:\|[^\r\n]+\|[ \t]*(?:\r?\n|$))*)')
    if ($tables.Count -ne 1) { return '' }
    $rows = [regex]::Matches($tables[0].Groups['rows'].Value, $pattern)
    if ($rows.Count -eq 1) { return $rows[0].Groups['value'].Value.Trim() }
    return ''
}

function Assert-PlainPath([string]$Path, [bool]$Directory) {
    $cursor = Get-Item -LiteralPath $Path -Force
    if ($cursor.PSIsContainer -ne $Directory) { throw 'WRONG_PATH_TYPE' }
    while ($null -ne $cursor) {
        if ($cursor.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'REPARSE_POINT' }
        if ($cursor -is [IO.FileInfo]) { $cursor = $cursor.Directory }
        else { $cursor = $cursor.Parent }
    }
}

function Read-TransitionDate([string]$Card, [string]$Label) {
    Read-ObservedInstant (Read-Field $Card $Label)
}

function Read-ObservedInstant($value) {
    if ($value -isnot [string]) { return $null }
    $instant = [DateTimeOffset]::MinValue
    if ($value -cmatch '\A\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,7})?(?:Z|[+-]\d{2}:\d{2})\z' -and
        [DateTimeOffset]::TryParse($value, [Globalization.CultureInfo]::InvariantCulture,
            [Globalization.DateTimeStyles]::None, [ref]$instant) -and $instant -le [DateTimeOffset]::UtcNow) {
        return $instant.ToUniversalTime().ToString('o')
    }
    return $null
}

function Read-Card([IO.FileInfo]$File, [string]$Source) {
    Assert-PlainPath $File.FullName $false
    $share = [IO.FileShare]::Read -bor [IO.FileShare]::Delete
    $stream = [IO.File]::Open($File.FullName, [IO.FileMode]::Open, [IO.FileAccess]::Read, $share)
    try {
        $length = $stream.Length
        if ($length -gt 1MB) { throw 'CARD_SIZE_LIMIT' }
        $bytes = [byte[]]::new([int]$length)
        $stream.ReadExactly($bytes)
        if ($stream.ReadByte() -ne -1) { throw 'CARD_SIZE_CHANGED' }
    } finally {
        $stream.Dispose()
    }
    $card = $utf8.GetString($bytes).TrimStart([char]0xFEFF)
    $title = [regex]::Match($card, '(?m)^# (.+)').Groups[1].Value.Trim()
    $head = Read-Field $card 'PR_HEAD_SHA'
    $base = Read-Field $card 'PR_BASE_SHA'
    $ciHead = Read-Field $card 'CI_HEAD_SHA'
    $ciBase = Read-Field $card 'CI_BASE_SHA'
    $sha = '^[0-9a-f]{40}$'
    $binding = 'unknown'
    if (($head -match $sha -and $ciHead -match $sha -and $head -ne $ciHead) -or
        ($base -match $sha -and $ciBase -match $sha -and $base -ne $ciBase)) {
        $binding = 'previous'
    } elseif ($head -match $sha -and $base -match $sha -and $head -eq $ciHead -and $base -eq $ciBase) {
        $binding = 'matches'
    }
    $links = @([regex]::Matches($card, 'https://github\.com/[\w.-]+/[\w.-]+/(?:pull/[0-9]+|actions/runs/[0-9]+(?:/job/[0-9]+)?)(?![\w/?#-])') |
        ForEach-Object Value | Select-Object -Unique)
    $status = Read-Field $card 'Статус'
    $assignee = Read-Field $card 'Исполнитель'
    if (!$status) {
        $status = switch -CaseSensitive -Exact (Read-TaskTableField $card 'Статус') {
            'новая' { 'draft' }
            'в работе' { 'in_progress' }
            'на проверке' { 'in_review' }
            'возвращена' { 'in_progress' }
            'готово' { 'closed' }
            'отменена' { 'cancelled' }
            default { '' }
        }
    }
    if (!$assignee) { $assignee = Read-TaskTableField $card 'Исполнитель' }
    if (!$assignee) {
        $assignee = [regex]::Match($card, '(?im)\bИсполнитель(?: и координатор)?:(?:\*\*)?[ \t]*([^.\r\n·]+)').Groups[1].Value.Trim()
    }
    @{
        hash = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($bytes))
        title = $title
        status = [regex]::Match($status, '^[a-zA-Z][a-zA-Z0-9_-]*(?=[\s.;·]|$)').Value
        assignee = $assignee
        blocker = Read-Field $card 'Блокер'
        statusSince = Read-TransitionDate $card 'Статус с'
        blockedSince = Read-TransitionDate $card 'Блокировка с'
        nextAction = Read-Field $card 'Следующее действие'
        needsDecision = (Read-Field $card 'Решение владельца') -eq 'ожидается'
        source = $Source
        links = $links
        binding = $binding
        text = $card
    }
}

function Update-Projects {
    foreach ($project in $projects) {
        $project.historyCache = $null
        foreach ($source in $project.sources) {
            $source.error = $null
            try {
                $folder = Join-Path $source.path 'tasks'
                Assert-PlainPath $folder $true
                $files = @(Get-ChildItem -LiteralPath $folder -File -Filter 'T-*.md')
            } catch {
                $source.error = 'Папка задач недоступна'
                continue
            }
            $cards = @{}
            foreach ($file in $files) {
                if ($file.Name -cnotmatch '^(T-[0-9]{3,})(?:-[^.]+)?\.md$') { continue }
                $id = $Matches[1]
                try {
                    $cards[$file.Name] = @{ id = $id; version = Read-Card $file (Join-Path $source.path "tasks/$($file.Name)"); stale = $false }
                } catch {
                    $source.error = 'Некоторые карточки недоступны'
                    if ($source.cards.ContainsKey($file.Name)) {
                        $cards[$file.Name] = $source.cards[$file.Name].Clone()
                        $cards[$file.Name].stale = $true
                    } else {
                        $cards[$file.Name] = @{ id = $id; version = $null; stale = $true }
                    }
                }
            }
            $source.cards = $cards
            if (!$source.error) { $source.updated = [DateTimeOffset]::Now.ToString('o') }
        }
    }
}

function Read-QueueCopy($Folder, $Id) {
    if (!$Folder) { return @{ state = 'unavailable' } }
    try {
        $path = Join-Path $Folder "$Id.md"
        $file = [IO.FileInfo]::new($path)
        $attributes = [IO.File]::GetAttributes($path)
        if ($attributes -band ([IO.FileAttributes]::Directory -bor [IO.FileAttributes]::ReparsePoint)) {
            throw 'INVALID_QUEUE_FILE'
        }
        if ($file.Length -gt 1048576) { throw 'QUEUE_FILE_TOO_LARGE' }
        $bytes = [IO.File]::ReadAllBytes($path)
        $text = $utf8.GetString($bytes).TrimStart([char]0xFEFF)
        if ([string]::IsNullOrWhiteSpace($text)) { throw 'EMPTY_QUEUE_FILE' }
        return @{ state = 'readable'; text = $text; hash = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($bytes)) }
    } catch [IO.FileNotFoundException] {
        return @{ state = 'missing' }
    } catch {
        return @{ state = 'unavailable' }
    }
}

function Update-Queue {
    if (!$queue) { return }
    $folders = @{}
    try {
        Assert-PlainPath $queue.path $true
        $folders.tasks = Join-Path $queue.path 'tasks'
        Assert-PlainPath $folders.tasks $true
        $files = @(Get-ChildItem -LiteralPath $folders.tasks -File -Filter '*.md' -Force)
    } catch {
        $queue.stale = $true
        return
    }
    foreach ($name in 'reports','accepted') {
        $path = Join-Path $queue.path $name
        try { Assert-PlainPath $path $true; $folders[$name] = $path } catch { $folders[$name] = $null }
    }
    $items = @{}
    foreach ($file in $files) {
        $id = $file.BaseName
        if ($id -cnotmatch '\A[A-Z0-9]+(?:-[A-Z0-9]+)*\z') { continue }
        $card = Read-QueueCopy $folders.tasks $id
        $report = Read-QueueCopy $folders.reports $id
        $accepted = Read-QueueCopy $folders.accepted $id
        $state = 'unknown'
        if ($card.state -eq 'readable') {
            if ($accepted.state -eq 'readable') { $state = 'accepted' }
            elseif ($accepted.state -eq 'missing' -and $report.state -eq 'readable') { $state = 'reported' }
            elseif ($accepted.state -eq 'missing' -and $report.state -eq 'missing') { $state = 'assigned' }
        }
        $comparison = 'unavailable'
        if ($report.state -eq 'readable' -and $accepted.state -eq 'readable') {
            $comparison = if ($report.hash -ceq $accepted.hash) { 'match' } else { 'conflict' }
        } elseif ($report.state -eq 'missing') { $comparison = 'missing' }
        $items[$id] = @{
            id = $id; state = $state; comparison = $comparison; cardState = $card.state
            assignee = if ($card.state -eq 'readable') { Read-Field $card.text 'Исполнитель' } else { '' }
            report = $report; accepted = $accepted
            lastKnown = if ($state -eq 'unknown' -and $queue.items.ContainsKey($id)) {
                $previous = $queue.items[$id]
                if ($previous.state -eq 'unknown') { $previous.lastKnown } else { @{ state = $previous.state; updated = $queue.updated } }
            } else { $null }
        }
    }
    $queue.items = $items
    $queue.stale = $false
    $queue.updated = [DateTimeOffset]::UtcNow.ToString('o')
}

function Get-AssignmentView($Item) {
    $view = $Item.Clone()
    foreach ($name in 'report','accepted') {
        $view[$name] = $Item[$name].Clone()
        $view[$name].Remove('text')
    }
    return $view
}

function Get-TrackerAction($Task, $Project, $Assignments) {
    $instruction = $Project.ownerActions[$Task.id]
    if ($instruction) {
        $missing = @($instruction.requires | Where-Object {
            $queue.stale -or !$queue.items.ContainsKey($_) -or
                $queue.items[$_].state -ne 'accepted' -or $queue.items[$_].comparison -ne 'match'
        })
        return @{ text = $instruction.text; blocked = [bool]$missing.Count; assignments = $missing; priority = $(if ($missing.Count) { 'P0' } else { 'P1' }); why = $(if ($missing.Count) { 'Missing required assignment evidence in queue' } else { 'Explicit owner action rule in project config' }) }
    }
    $versions = @($Task.versions.Values | Where-Object { $_.sources.stale -contains $false })
    if (!$versions.Count -or @($versions | Where-Object status -NotIn 'merged','closed','accepted','done','completed').Count -eq 0) { return }
    if ($versions.needsDecision -contains $true) { return @{ text = 'Получить решение владельца'; priority = 'P1'; why = 'Task card marks needsDecision=true' } }
    if (!$queue.stale) {
        $conflicts = @($Assignments | Where-Object comparison -EQ 'conflict')
        if ($conflicts.Count) { return @{ text = 'Сверить версии отчёта'; assignments = @($conflicts.id); priority = 'P1'; why = 'Assignment report vs accepted state conflict' } }
    }
    if ($Project.bindings.ContainsKey($Task.id) -and ($queue.stale  -or
        @($Assignments | Where-Object { $_.state -eq 'unknown' -or ($_.accepted.state -eq 'readable' -and $_.report.state -eq 'unavailable') }).Count)) {
        return @{ text = 'Восстановить доступ к источнику'; assignments = $Project.bindings[$Task.id]; priority = 'P2'; why = 'Bound queue or report source is stale/unavailable' }
    }
    if (@($versions | Where-Object blocker).Count) { return @{ text = 'Устранить блокер'; priority = 'P0'; why = 'Active blocker declared on task version' } }
    $pending = @($Assignments | Where-Object state -EQ 'reported')
    if ($pending.Count) {
        $label = if ($pending.Count -eq 1) { 'Проверить отчёт' } else { "Проверить отчёты ($($pending.Count))" }
        return @{ text = $label; assignments = @($pending.id); priority = 'P2'; why = 'Reported assignment awaiting owner verification' }
    }
}

function Read-EvidenceSnapshot($Project) {
    $path = $Project.evidencePath
    Assert-PlainPath $path $false
    $share = [IO.FileShare]::Read -bor [IO.FileShare]::Delete
    $stream = [IO.File]::Open($path, [IO.FileMode]::Open, [IO.FileAccess]::Read, $share)
    try {
        if ($stream.Length -gt 4MB) { throw 'EVIDENCE_SIZE_LIMIT' }
        $bytes = [byte[]]::new([int]$stream.Length)
        $stream.ReadExactly($bytes)
        if ($stream.ReadByte() -ne -1) { throw 'EVIDENCE_SIZE_CHANGED' }
    } finally { $stream.Dispose() }
    $data = $utf8.GetString($bytes).TrimStart([char]0xFEFF) | ConvertFrom-Json -AsHashtable -DateKind String -Depth 16 -NoEnumerate
    if ($data -isnot [Collections.IDictionary] -or
        ($data['schemaVersion'] -isnot [int] -and $data['schemaVersion'] -isnot [long]) -or
        $data['schemaVersion'] -ne 1 -or
        $data['projectId'] -cne $Project.id -or $data['tasks'] -isnot [array]) { throw 'INVALID_EVIDENCE' }
    $items = @{}
    $sha = '\A[0-9a-f]{40}\z'
    foreach ($row in $data['tasks']) {
        if ($row -isnot [Collections.IDictionary] -or $row['taskId'] -cnotmatch '\AT-[0-9]{3,}\z' -or
            $items.ContainsKey($row['taskId']) -or $row['headSha'] -cnotmatch $sha -or $row['baseSha'] -cnotmatch $sha) {
            throw 'INVALID_EVIDENCE_TASK'
        }
        $observed = Read-ObservedInstant $row['observedAt']
        if ($null -eq $observed) { throw 'INVALID_EVIDENCE_DATE' }
        $result = @{ headSha = $row['headSha']; baseSha = $row['baseSha']; observedAt = $observed; review = $null; ci = $null; mergeSha = $null; ownerAcceptance = $null }
        foreach ($kind in 'review','ci') {
            $fact = $row[$kind]
            if ($null -eq $fact) { continue }
            $allowed = if ($kind -eq 'review') { @('approved','changes_requested') } else { @('success','failure','pending') }
            if ($fact -isnot [Collections.IDictionary] -or $fact['status'] -cnotin $allowed -or
                $fact['headSha'] -cnotmatch $sha -or $fact['baseSha'] -cnotmatch $sha) { throw 'INVALID_EVIDENCE_FACT' }
            $view = @{
                status = $fact['status']; headSha = $fact['headSha']; baseSha = $fact['baseSha']
                current = $fact['headSha'] -ceq $result.headSha -and $fact['baseSha'] -ceq $result.baseSha
            }
            if ($kind -eq 'ci') {
                if ($fact['mergeResultSha'] -cnotmatch $sha -or $fact['parents'] -isnot [array] -or
                    $fact['parents'].Count -ne 2 -or $fact['parents'][0] -cne $fact['baseSha'] -or
                    $fact['parents'][1] -cne $fact['headSha']) { throw 'INVALID_EVIDENCE_CI' }
                $view.mergeResultSha = $fact['mergeResultSha']
            }
            $result[$kind] = $view
        }
        if ($null -ne $row['mergeSha']) {
            if ($row['mergeSha'] -cnotmatch $sha) { throw 'INVALID_EVIDENCE_MERGE' }
            $result.mergeSha = $row['mergeSha']
        }
        $decision = $row['ownerAcceptance']
        if ($null -ne $decision) {
            if ($decision -isnot [Collections.IDictionary] -or $decision['status'] -cnotin 'accepted','revoked') {
                throw 'INVALID_EVIDENCE_DECISION'
            }
            $decided = Read-ObservedInstant $decision['decidedAt']
            if ($null -eq $decided) { throw 'INVALID_EVIDENCE_DATE' }
            $result.ownerAcceptance = @{ status = $decision['status']; decidedAt = $decided }
        }
        $items.Add($row['taskId'], $result)
    }
    $items
}

function Update-Evidence {
    foreach ($project in $projects) {
        if (!$project.evidencePath) { continue }
        try {
            $project.evidence = Read-EvidenceSnapshot $project
            $project.evidenceState = 'readable'
        } catch {
            $project.evidenceState = if ($null -eq $project.evidence) { 'unavailable' } else { 'stale' }
        }
    }
}

function Test-DecisionFrame($Project, $Request, $Response) {
    if (!$Project.decisionsPath) { return $true }
    $frame = $Request.QueryString['frame']
    if ($frame -ceq $Project.decisionFrame) { return $true }
    $Response.StatusCode = if ($frame) { 409 } else { 400 }
    return $false
}

function Update-DecisionJournals {
    foreach ($project in $projects) {
        if (!$project.decisionsPath) { continue }
        $project.decisionFrame = [guid]::NewGuid().ToString('N')
        try {
            Assert-PlainPath $project.decisionsPath $false
            $candidate = Read-ProjectDecisionJournal -Path $project.decisionsPath -ProjectId $project.id -Baselines $project.progressInput.baselines
            $computed = Get-ProjectJournalProgress -Snapshot $candidate -ProjectId $project.id -Baselines $project.progressInput.baselines -AsOf $project.decisionAsOf
            $asOfInstant = [DateTimeOffset]::Parse($project.decisionAsOf, [Globalization.CultureInfo]::InvariantCulture)
            $active = @($project.progressInput.baselines | Where-Object {
                $approved = Read-ObservedInstant $_['approvedAt']
                $null -ne $approved -and [DateTimeOffset]::Parse($approved, [Globalization.CultureInfo]::InvariantCulture) -le $asOfInstant
            } | Select-Object -Last 1)
            $items = @(if ($active.Count) { $active[0]['items'] })
            $viewArgs = @{ Snapshot = $candidate; TaskByItem = $project.decisionTaskByItem; AsOf = $project.decisionAsOf; ActiveItems = $items }
            $project.decisionView = Get-ProjectDecisionView @viewArgs
            $project.decisionSnapshot = $candidate
            $project.decisionReadAt = [DateTimeOffset]::UtcNow
            $project.decisionState = 'readable'
            $project.weightedProgress = $computed
        } catch {
            $project.decisionState = if ($null -ne $project.decisionSnapshot) { 'stale' } else { 'unavailable' }
            if ($null -eq $project.decisionSnapshot) { $project.weightedProgress = @{ state = 'incomplete' } }
        }
        $project.dateForecast = Read-ProjectDateForecast $project.registryEntry $project.weightedProgress $project.timeline
    }
}

function Read-CachedProjectHistory($Project) {
    Assert-PlainPath $Project.historyPath $false
    $info = [IO.FileInfo]::new($Project.historyPath)
    $bytes = [IO.File]::ReadAllBytes($Project.historyPath)
    $sha256 = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($bytes))
    $cached = $Project.historyCache
    if ($null -ne $cached -and $cached.path -ceq $Project.historyPath -and
        $cached.length -eq $info.Length -and $cached.ticks -eq $info.LastWriteTimeUtc.Ticks -and
        $cached.sha256 -ceq $sha256) {
        return $cached.history
    }
    $parsed = Read-ProjectHistory -Path $Project.historyPath -ProjectId $Project.id
    $Project.historyCache = @{
        path = $Project.historyPath
        length = $info.Length
        ticks = $info.LastWriteTimeUtc.Ticks
        sha256 = $sha256
        history = $parsed
    }
    $parsed
}

function Read-ViewerSnapshot {
    # Refresh a candidate so a terminating error cannot leave a half-updated view.
    $projects = @(foreach ($current in $projects) {
        $candidate = $current.Clone()
        $candidate.sources = @(foreach ($source in $current.sources) { $source.Clone() })
        $candidate
    })
    if ($queue) { $queue = $queue.Clone() }
    Update-Projects
    Update-Queue
    Update-Evidence
    Update-DecisionJournals

    $now = [DateTimeOffset]::UtcNow
    foreach ($project in $projects) {
        $project.stale = [bool](@($project.sources | Where-Object error).Count -or
            ($queue -and $queue.stale) -or $project.evidenceState -ceq 'stale' -or $project.decisionState -ceq 'stale')
        if (!$project.stale) { $project.snapshotAt = $now }
    }
    @{ projects = $projects; queue = $queue }
}

function Get-Summary {
    $sharedUnlinked = @(if ($queue) {
        $queue.items.Values | Where-Object { !$boundAssignments.Contains($_.id) } |
            Sort-Object id | ForEach-Object { Get-AssignmentView $_ }
    })
    foreach ($project in $projects) {
        $tasks = @{}
        foreach ($source in $project.sources) {
            foreach ($name in $source.cards.Keys) {
                $record = $source.cards[$name]
                if (!$tasks.ContainsKey($record.id)) {
                    $tasks[$record.id] = @{ id = $record.id; versions = @{}; unreadable = @() }
                }
                $task = $tasks[$record.id]
                if ($null -eq $record.version) {
                    $task.unreadable += Join-Path $source.path "tasks/$name"
                    continue
                }
                $version = $record.version
                if (!$task.versions.ContainsKey($version.hash)) {
                    $view = $version.Clone()
                    $view.Remove('text')
                    $view.Remove('source')
                    $view.sources = @()
                    $task.versions[$version.hash] = $view
                }
                $task.versions[$version.hash].sources += @{
                    path = $version.source
                    stale = $record.stale -or $source.error -eq 'Папка задач недоступна'
                }
            }
        }
        $weightedProgress = $project.weightedProgress
        if ($weightedProgress -and $weightedProgress.state -ceq 'available') {
            $weightedProgress = $weightedProgress.Clone()
            $progressZone = if ($project.timeline) { $project.timeline.zone } else { [TimeZoneInfo]::Utc }
            $progressLocal = [TimeZoneInfo]::ConvertTime($weightedProgress.asOf, $progressZone)
            $weightedProgress.localDate = $progressLocal.ToString('yyyy-MM-dd', [Globalization.CultureInfo]::InvariantCulture)
        }
        $summary = @{
            id = $project.id
            name = $project.name
            historyConfigured = [bool]$project.historyPath
            snapshotAt = $project.snapshotAt
            stale = $project.stale
            dateForecast = $project.dateForecast
            weightedProgress = $weightedProgress
            cost = if ($project.cost.ContainsKey('exchange') -and $project.cost.exchange.ContainsKey('forecast') -and $project.cost.exchange.forecast.source -ceq 'cbr') {
                Read-ProjectCostSnapshot $project.registryEntry $fxState.latest
            } else { $project.cost }
            timeline = if ($project.timeline) {
                @{
                    startDate = $project.timeline.startDate
                    timeZone = $project.timeline.zone.Id
                    today = [TimeZoneInfo]::ConvertTime([DateTimeOffset]::UtcNow, $project.timeline.zone).ToString('yyyy-MM-dd', [Globalization.CultureInfo]::InvariantCulture)
                    stages = $project.timeline.stages
                }
            } else { $null }
            sources = @($project.sources | ForEach-Object { @{ path = $_.path; error = $_.error; updated = $_.updated } })
            queue = if ($queue) { @{ id = $queue.id; stale = $queue.stale; updated = $queue.updated } } else { $null }
            unlinkedAssignments = $sharedUnlinked
            tasks = @($tasks.Values | Sort-Object { $_.id.Length }, id | ForEach-Object {
                $task = $_
                $assignments = @(foreach ($assignmentId in $project.bindings[$task.id]) {
                    if ($queue.items.ContainsKey($assignmentId)) { Get-AssignmentView $queue.items[$assignmentId] }
                    else { @{ id = $assignmentId; state = 'unknown'; comparison = 'unavailable' } }
                })
                @{
                    id = $task.id; unreadable = $task.unreadable; versions = @($task.versions.Values | Sort-Object hash)
                    evidence = if ($project.evidencePath) {
                        @{ state = $project.evidenceState; record = if ($null -ne $project.evidence) { $project.evidence[$task.id] } }
                    }
                    assignments = $assignments
                    action = if ($queue) { Get-TrackerAction $task $project $assignments } else { $null }
                }
            })
        }
        if ($project.evidencePath) {
            $summary.evidence = @{ state = $project.evidenceState }
        }
        if ($project.decisionsPath) {
            $summary.frame = $project.decisionFrame
            $summary.journal = @{
                state = $project.decisionState
                readAt = $project.decisionReadAt
                unmappedCount = if ($null -ne $project.decisionView) { $project.decisionView.unmappedItems.Count } else { 0 }
                generation = if ($null -ne $project.decisionSnapshot) { $project.decisionSnapshot.sha256 }
            }
        }
        $summary
    }
}

function Read-ProjectTimeline($Entry) {
    if (!$Entry.Contains('timeline')) { return $null }
    $timeline = $Entry.timeline
    if ($timeline -isnot [Collections.IDictionary] -or $timeline.timeZone -isnot [string] -or
        !$timeline.timeZone.Trim() -or $timeline.stages -isnot [array]) { throw 'INVALID_PROJECT_TIMELINE' }
    try { $zone = [TimeZoneInfo]::FindSystemTimeZoneById($timeline.timeZone) }
    catch { throw 'INVALID_PROJECT_TIME_ZONE' }
    $stageIds = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
    $stages = @(foreach ($stage in $timeline.stages) {
        if ($stage -isnot [Collections.IDictionary] -or $stage.id -isnot [string] -or
            $stage.id -cnotmatch '\A[a-z0-9][a-z0-9-]{0,63}\z' -or !$stageIds.Add($stage.id) -or
            $stage.name -isnot [string] -or !$stage.name.Trim() -or $stage.taskIds -isnot [array]) {
            throw 'INVALID_PROJECT_STAGE'
        }
        $taskIds = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
        foreach ($id in $stage.taskIds) {
            if ($id -isnot [string] -or $id -cnotmatch '\AT-[0-9]{3,}\z' -or !$taskIds.Add($id)) {
                throw 'INVALID_STAGE_TASK_ID'
            }
        }
        @{
            id = $stage.id
            name = $stage.name
            plannedDate = Read-TimelineDate $stage['plannedDate']
            actualDate = Read-TimelineDate $stage['actualDate']
            taskIds = $stage.taskIds
        }
    })
    @{ startDate = Read-TimelineDate $timeline['startDate']; zone = $zone; stages = $stages }
}

function Read-TimelineDate($Value) {
    if ($null -eq $Value) { return $null }
    $date = [DateOnly]::MinValue
    if ($Value -isnot [string] -or ![DateOnly]::TryParseExact($Value, 'yyyy-MM-dd',
        [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::None, [ref]$date)) {
        throw 'INVALID_PROJECT_TIMELINE_DATE'
    }
    return $Value
}

function Get-RemainingWorkView($Project, $Period, $Zone, $History) {
    $data = $Project.progressInput
    if ($null -eq $data) { return @{ state = 'unconfigured'; points = @() } }
    if ($Project.decisionsPath) {
        # A coverage gap at the current cutoff can coexist with verified earlier points.
        if ($null -eq $Project.decisionSnapshot) { return @{ state = 'incomplete'; points = @() } }
        $cutoff = [DateTimeOffset]::Parse($Project.decisionAsOf, [Globalization.CultureInfo]::InvariantCulture)
    } else {
        if ($null -eq $History) { return @{ state = 'incomplete'; points = @() } }
        if ($Project.weightedProgress.state -cne 'available') {
            return @{ state = 'incomplete'; points = @() }
        }
        $cutoff = $Project.weightedProgress.asOf
    }
    if ($cutoff -gt $Period.SnapshotAt) { $cutoff = $Period.SnapshotAt }
    $lastDate = [DateOnly]::FromDateTime([TimeZoneInfo]::ConvertTime($cutoff, $Zone).DateTime)
    if ($lastDate -gt $Period.Through) { $lastDate = $Period.Through }
    if ($lastDate -lt $Period.From) { return @{ state = 'before_period'; points = @() } }
    $intervals = if ($Project.decisionsPath) {
        @($Project.decisionSnapshot.document.coverage | Where-Object { $_['type'] -cin 'accepted', 'acceptance_revoked' })
    } else {
        @($History.coverage | Where-Object { $_.type -cin 'accepted', 'acceptance_revoked' })
    }
    $decisions = @(if ($Project.decisionsPath) { $Project.decisionSnapshot.document.events } else { $data.decisions })
    Get-ProjectRemainingWork -ProjectId $Project.id -From $Period.From -Through $lastDate -SnapshotAt $cutoff -TimeZone $Zone -Baselines $data.baselines -Decisions $decisions -Coverage $intervals -Checkpoint $data['checkpoint']
}

function Get-VelocityView($Project, $Request, $Response) {
    if (!(Get-Command Get-ProjectVelocityReport -ErrorAction SilentlyContinue)) {
        $Response.StatusCode = 503
        return $null
    }
    $window = $Request.QueryString['window']
    if ([string]::IsNullOrWhiteSpace($window)) { $window = '24h' }
    if ($window -cnotin @('1h', '3h', '12h', '24h', '48h', '3d', '7d', '30d', 'all', 'custom')) {
        $Response.StatusCode = 400
        return $null
    }
    $gap = 35
    $gapParam = $Request.QueryString['gap']
    if (![string]::IsNullOrWhiteSpace($gapParam)) {
        $parsedGap = 0
        if (![int]::TryParse($gapParam, [ref]$parsedGap) -or $parsedGap -lt 15 -or $parsedGap -gt 120) {
            $Response.StatusCode = 400
            return $null
        }
        $gap = $parsedGap
    }
    $from = $Request.QueryString['from']
    $through = $Request.QueryString['through']
    if ($window -ceq 'custom') {
        if ([string]::IsNullOrWhiteSpace($from) -or [string]::IsNullOrWhiteSpace($through)) {
            $Response.StatusCode = 400
            return $null
        }
    } elseif ($null -ne $from -or $null -ne $through) {
        $Response.StatusCode = 400
        return $null
    }

    $zone = if ($Project.timeline) { $Project.timeline.zone } else { [TimeZoneInfo]::Utc }
    $snapshotAt = [DateTimeOffset]::UtcNow
    $historyEvents = @()
    $historyState = 'unconfigured'
    if ($Project.historyPath) {
        try {
            Assert-PlainPath $Project.historyPath $false
            $hist = Read-ProjectHistory -Path $Project.historyPath -ProjectId $Project.id
            $historyEvents = @($hist.events)
            $historyState = 'readable'
        } catch {
            $historyState = 'unavailable'
        }
    }
    if ($Project.decisionsPath -and $null -ne $Project.decisionView) {
        $historyEvents = @($historyEvents | Where-Object Type -CNotIn 'accepted', 'acceptance_revoked') + @($Project.decisionView.eventHistory)
        $historyState = if ($historyState -ceq 'unavailable') { 'partial' } else { 'readable' }
    }

    $telemetry = $null
    $telemetryState = 'unconfigured'
    if ($Project.telemetryPath) {
        try {
            $telemetry = Read-ProjectCiTelemetry -Path $Project.telemetryPath -ProjectId $Project.id
            $telemetryState = 'readable'
        } catch {
            $telemetryState = 'unavailable'
        }
    }

    $worklog = $null
    $worklogState = 'unconfigured'
    if ($Project.worklogPath) {
        try {
            $worklog = Read-ProjectWorklog -Path $Project.worklogPath -ProjectId $Project.id
            $worklogState = 'readable'
        } catch {
            $worklogState = 'unavailable'
        }
    }

    $costSnapshot = if ($Project.cost.ContainsKey('exchange') -and $Project.cost.exchange.ContainsKey('forecast') -and
        $Project.cost.exchange.forecast.source -ceq 'cbr') {
        Read-ProjectCostSnapshot $Project.registryEntry $fxState.latest
    } else { $Project.cost }

    try {
        $roots = @($Project.sources | ForEach-Object { $_.path })
        return Get-ProjectVelocityReport -ProjectId $Project.id -RepositoryRoots $roots -TimeZone $zone `
            -SnapshotAt $snapshotAt -Window $window -From $from -Through $through -GapMinutes $gap `
            -HistoryEvents $historyEvents -HistoryState $historyState `
            -Telemetry $telemetry -TelemetryState $telemetryState `
            -Worklog $worklog -WorklogState $worklogState `
            -CostSnapshot $costSnapshot -CostConfig $Project.registryEntry['cost']
    } catch {
        if ($_.Exception.Message -cmatch '^VELOCITY_(?:INVALID_CUSTOM_RANGE|CUSTOM_NEEDS_DATES|INVALID_WINDOW)$') {
            $Response.StatusCode = 400
            return $null
        }
        throw
    }
}

function Read-WeightedProgress($Entry) {
    if (!$Entry.Contains('progress')) { return @{ state = 'unconfigured' } }
    try {
        $data = $Entry.progress
        if ($data -isnot [Collections.IDictionary] -or
            ($data['schemaVersion'] -isnot [int] -and $data['schemaVersion'] -isnot [long]) -or
            $data['schemaVersion'] -ne 1 -or
            $data.baselines -isnot [array] -or $data.decisions -isnot [array] -or
            $data.decisionsComplete -isnot [bool]) { throw 'INVALID_PROGRESS_SNAPSHOT' }
        if (!$data.decisionsComplete) { return @{ state = 'incomplete' } }
        $asOf = Read-ObservedInstant $data.asOf
        if ($null -eq $asOf) { throw 'INVALID_PROGRESS_CUTOFF' }
        Get-ProjectProgress -ProjectId $Entry.id -AsOf $asOf -Baselines $data.baselines -Decisions $data.decisions
    } catch {
        @{ state = 'invalid' }
    }
}

function Read-ProjectDateForecast($Entry, $Progress, $Timeline) {
    if (!$Entry.Contains('forecast')) { return @{ state = 'not_assessed'; reason = 'configuration_unavailable' } }
    if ($Progress.state -cne 'available') { return @{ state = 'not_assessed'; reason = 'scope_unavailable' } }
    try {
        $config = $Entry['forecast']
        if ($config -isnot [Collections.IDictionary] -or
            ($config['schemaVersion'] -isnot [int] -and $config['schemaVersion'] -isnot [long]) -or
            $config['schemaVersion'] -ne 1) {
            throw 'FORECAST_INVALID_CONFIGURATION'
        }
        if ($config['scopeVersion'] -cne $Progress.scopeVersion) {
            return @{ state = 'not_assessed'; reason = 'scope_version_mismatch' }
        }
        $zone = if ($Timeline) { $Timeline.zone } else { [TimeZoneInfo]::Utc }
        $date = [DateOnly]::FromDateTime([TimeZoneInfo]::ConvertTime($Progress.asOf, $zone).DateTime)
        $arguments = @{ AsOf = $date; RemainingWeight = $Progress.remainingWeight }
        foreach ($name in 'UnitsPerDayLow','UnitsPerDayHigh','WorkDays','DaysOff','PlanFinish','NotBefore','CompletedAt','UnresolvedBlocker') {
            $key = $name.Substring(0,1).ToLowerInvariant() + $name.Substring(1)
            if (!$config.Contains($key) -or $null -eq $config[$key]) { continue }
            $value = $config[$key]
            switch ($name) {
                { $_ -in 'UnitsPerDayLow','UnitsPerDayHigh' } {
                    if ($value -isnot [long] -and $value -isnot [double] -and $value -isnot [decimal]) {
                        throw 'FORECAST_INVALID_PACE'
                    }
                }
                'WorkDays' {
                    $dayNames = [Enum]::GetNames([DayOfWeek])
                    if ($value -isnot [array] -or @($value | Where-Object { $_ -isnot [string] -or $_ -cnotin $dayNames }).Count) {
                        throw 'FORECAST_INVALID_WORK_DAYS'
                    }
                }
                'DaysOff' {
                    if ($value -isnot [array]) { throw 'FORECAST_INVALID_DAYS_OFF' }
                    $value = @($value | ForEach-Object {
                        [DateOnly]::ParseExact((Read-TimelineDate $_), 'yyyy-MM-dd', [Globalization.CultureInfo]::InvariantCulture)
                    })
                }
                { $_ -in 'PlanFinish','NotBefore','CompletedAt' } {
                    $value = [DateOnly]::ParseExact((Read-TimelineDate $value), 'yyyy-MM-dd', [Globalization.CultureInfo]::InvariantCulture)
                }
            }
            $arguments[$name] = $value
        }
        if ($arguments.ContainsKey('UnresolvedBlocker') -and $arguments.UnresolvedBlocker -isnot [bool]) {
            throw 'FORECAST_INVALID_BLOCKER'
        }
        $forecast = Get-ProjectDateForecast @arguments
        foreach ($field in 'asOf','planFinish','earliest','latest','completedAt') {
            if ($null -ne $forecast[$field]) {
                $forecast[$field] = $forecast[$field].ToString('yyyy-MM-dd', [Globalization.CultureInfo]::InvariantCulture)
            }
        }
        $forecast
    } catch {
        @{ state = 'not_assessed'; reason = 'invalid_configuration' }
    }
}

function Read-ProjectCostSnapshot($Entry, $Fx = $null) {
    if (!$Entry.Contains('cost')) { return @{ state = 'unconfigured' } }
    try {
        $cost = $Entry.cost
        if ($cost -isnot [Collections.IDictionary]) { throw 'INVALID_COST_SNAPSHOT' }
        $schemaVersion = $cost['schemaVersion']
        if (($schemaVersion -isnot [int] -and $schemaVersion -isnot [long]) -or $schemaVersion -ne 1) {
            throw 'INVALID_COST_SNAPSHOT'
        }
        $date = Read-TimelineDate $cost.asOf
        $scope = $cost.scopeVersion
        if ($scope -isnot [string] -or $scope -cnotmatch '\A[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}\z') { throw 'INVALID_COST_SCOPE' }

        $inputs = @{}
        foreach ($name in 'PlanHours','PlanAiRub','PlanAiUsd','RemainingHours','RemainingAiRub','RemainingAiUsd',
            'PlanRateRub','PlanRubPerUsd','RateRub','RubPerUsd','ConfirmedLaborRub','ConfirmedAiRub','ConfirmedAiUsd') {
            $key = $name.Substring(0,1).ToLowerInvariant() + $name.Substring(1)
            if (!$cost.Contains($key) -or $null -eq $cost[$key]) { continue }
            $value = $cost[$key]
            if ($name -match 'RateRub|RubPerUsd|Confirmed' -and $value -isnot [long] -and
                $value -isnot [double] -and $value -isnot [decimal]) { throw 'INVALID_COST_VALUE' }
            $inputs[$name] = $value
        }
        $mode = $cost['exchangeRateMode']
        if ($null -ne $mode -and $mode -cnotin @('manual', 'cbr')) { throw 'INVALID_COST_FX_MODE' }
        $exchange = @{}
        foreach ($kind in 'plan', 'forecast') {
            $parameter = if ($kind -ceq 'plan') { 'PlanRubPerUsd' } else { 'RubPerUsd' }
            $dateKey = if ($kind -ceq 'plan') { 'planExchangeRateDate' } else { 'exchangeRateDate' }
            if ($inputs.ContainsKey($parameter) -and $inputs[$parameter] -gt 0) {
                $exchange[$kind] = @{
                    rubPerUsd = $inputs[$parameter]
                    effectiveDate = Read-TimelineDate $cost[$dateKey]
                    source = 'manual'
                }
            }
        }
        if (!$exchange.ContainsKey('forecast') -and $mode -ceq 'cbr') {
            $exchange.forecast = @{ source = 'cbr'; state = 'unavailable' }
            if ($null -ne $Fx -and $Fx.state -cin @('current', 'stale')) {
                $inputs.RubPerUsd = $Fx.snapshot.ratePerUsd
                $exchange.forecast = @{
                    source = 'cbr'; state = $Fx.state; rubPerUsd = $inputs.RubPerUsd
                    effectiveDate = $Fx.snapshot.effectiveDate
                }
            }
        }
        $result = Get-ProjectCost @inputs
        @{ state = 'available'; asOf = $date; scopeVersion = $scope; values = $result; exchange = $exchange }
    } catch {
        @{ state = 'invalid' }
    }
}

Assert-PlainPath $RegistryPath $false
$registryFile = Get-Item -LiteralPath $RegistryPath
$registry = [IO.File]::ReadAllText($registryFile.FullName, $utf8) | ConvertFrom-Json -AsHashtable -DateKind String
$queue = $null
if ($registry.Contains('queue')) {
    $entry = $registry.queue
    if ($entry -isnot [System.Collections.IDictionary] -or $entry.id -cnotmatch '\A[a-z0-9][a-z0-9-]{0,63}\z' -or
        $entry.path -isnot [string] -or !$entry.path.Trim() -or $entry.path -match '^[\\/]{2}') { throw 'INVALID_QUEUE_REGISTRY' }
    $path = [IO.Path]::GetFullPath($entry.path, $registryFile.DirectoryName)
    if ($path -notmatch '^[A-Za-z]:[\\/]') { throw 'QUEUE_ROOT_MUST_BE_LOCAL' }
    $queue = @{ id = $entry.id; path = $path; items = @{}; stale = $true; updated = $null }
}
$boundAssignments = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
$ids = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
$projects = @(foreach ($entry in $registry.projects) {
    if ($entry.id -isnot [string] -or $entry.id -cnotmatch '^[a-z0-9][a-z0-9-]{0,63}$' -or
        !$ids.Add($entry.id) -or $entry.name -isnot [string] -or !$entry.name.Trim() -or
        $entry.roots -isnot [array] -or !$entry.roots.Count) { throw 'INVALID_PROJECT_REGISTRY' }
    $bindings = @{}
    $ownerActions = @{}
    if (($entry.Contains('bindings') -or $entry.Contains('ownerActions')) -and !$queue) { throw 'QUEUE_NOT_CONFIGURED' }
    foreach ($binding in $entry['bindings']) {
        if ($binding.taskId -cnotmatch '\AT-[0-9]{3,}\z' -or $binding.assignmentId -cnotmatch '\A[A-Z0-9]+(?:-[A-Z0-9]+)*\z' -or
            !$boundAssignments.Add($binding.assignmentId)) { throw 'INVALID_TASK_ASSIGNMENT_BINDING' }
        $bindings[$binding.taskId] = @($bindings[$binding.taskId] | Where-Object { $_ }) + $binding.assignmentId
    }
    foreach ($action in $entry['ownerActions']) {
        if ($action.taskId -cnotmatch '\AT-[0-9]{3,}\z' -or $ownerActions.ContainsKey($action.taskId) -or
            $action.text -isnot [string] -or !$action.text.Trim() -or $action.requires -isnot [array]) { throw 'INVALID_OWNER_ACTION' }
        foreach ($required in $action.requires) {
            if ($required -isnot [string] -or $required -cnotin $bindings[$action.taskId]) { throw 'UNKNOWN_REQUIRED_ASSIGNMENT' }
        }
        $ownerActions[$action.taskId] = $action
    }
    foreach ($taskId in @($bindings.Keys)) { $bindings[$taskId] = @($bindings[$taskId] | Sort-Object -CaseSensitive) }
    $decisionsPath = $null
    $decisionAsOf = $null
    if ($entry.Contains('decisionsPath')) {
        $relative = $entry['decisionsPath']
        $inputProgress = $entry['progress']
        if ($relative -isnot [string] -or !$relative.Trim() -or [IO.Path]::IsPathRooted($relative) -or
            $inputProgress -isnot [Collections.IDictionary] -or $inputProgress['baselines'] -isnot [array]) {
            throw 'INVALID_PROJECT_DECISION_JOURNAL'
        }
        $decisionsPath = [IO.Path]::GetFullPath($relative, $registryFile.DirectoryName)
        $decisionAsOf = Read-ObservedInstant $inputProgress['asOf']
        if ($decisionsPath -notmatch '^[A-Za-z]:[\\/]' -or $null -eq $decisionAsOf) {
            throw 'INVALID_PROJECT_DECISION_JOURNAL'
        }
    }
    $progress = if ($decisionsPath) { @{ state = 'incomplete' } } else { Read-WeightedProgress $entry }
    $timeline = Read-ProjectTimeline $entry
    $paths = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    @{
        id = $entry.id
        name = $entry.name
        timeline = $timeline
        weightedProgress = $progress
        progressInput = $entry['progress']
        registryEntry = $entry
        decisionsPath = $decisionsPath
        decisionAsOf = $decisionAsOf
        decisionSnapshot = $null
        decisionView = $null
        decisionTaskByItem = if ($entry.Contains('decisionTaskByItem')) { $entry['decisionTaskByItem'] } else { @{} }
        decisionFrame = $null
        decisionReadAt = $null
        decisionState = 'unavailable'
        dateForecast = Read-ProjectDateForecast $entry $progress $timeline
        cost = Read-ProjectCostSnapshot $entry
        historyPath = if ($entry.Contains('historyPath')) {
            $history = $entry['historyPath']
            if ($history -isnot [string] -or !$history.Trim() -or [IO.Path]::IsPathRooted($history)) {
                throw 'INVALID_PROJECT_HISTORY_PATH'
            }
            $resolved = [IO.Path]::GetFullPath($history, $registryFile.DirectoryName)
            if ($resolved -notmatch '^[A-Za-z]:[\\/]') { throw 'INVALID_PROJECT_HISTORY_PATH' }
            $resolved
        } else { $null }
        evidencePath = if ($entry.Contains('evidenceSnapshotPath')) {
            $path = $entry['evidenceSnapshotPath']
            if ($path -isnot [string] -or !$path.Trim() -or [IO.Path]::IsPathRooted($path)) { throw 'INVALID_PROJECT_EVIDENCE_PATH' }
            $resolved = [IO.Path]::GetFullPath($path, $registryFile.DirectoryName)
            if ($resolved -notmatch '^[A-Za-z]:[\\/]') { throw 'INVALID_PROJECT_EVIDENCE_PATH' }
            $resolved
        }
        telemetryPath = if ($entry.Contains('telemetryPath') -and $null -ne $entry['telemetryPath']) {
            $path = $entry['telemetryPath']
            if ($path -isnot [string] -or !$path.Trim() -or [IO.Path]::IsPathRooted($path)) { throw 'INVALID_PROJECT_TELEMETRY_PATH' }
            $resolved = [IO.Path]::GetFullPath($path, $registryFile.DirectoryName)
            if ($resolved -notmatch '^[A-Za-z]:[\\/]') { throw 'INVALID_PROJECT_TELEMETRY_PATH' }
            $resolved
        } else { $null }
        worklogPath = if ($entry.Contains('worklogPath') -and $null -ne $entry['worklogPath']) {
            $path = $entry['worklogPath']
            if ($path -isnot [string] -or !$path.Trim() -or [IO.Path]::IsPathRooted($path)) { throw 'INVALID_PROJECT_WORKLOG_PATH' }
            $resolved = [IO.Path]::GetFullPath($path, $registryFile.DirectoryName)
            if ($resolved -notmatch '^[A-Za-z]:[\\/]') { throw 'INVALID_PROJECT_WORKLOG_PATH' }
            $resolved
        } else { $null }
        evidence = $null
        evidenceState = 'unavailable'
        historyCache = $null
        snapshotAt = $null
        stale = $false
        bindings = $bindings
        ownerActions = $ownerActions
        sources = @(foreach ($root in $entry.roots) {
            if ($root -isnot [string] -or !$root.Trim() -or $root -match '^[\\/]{2}') { throw 'INVALID_PROJECT_ROOT' }
            $path = [IO.Path]::TrimEndingDirectorySeparator([IO.Path]::GetFullPath($root, $registryFile.DirectoryName))
            if ($path -notmatch '^[A-Za-z]:[\\/]') { throw 'INVALID_PROJECT_ROOT' }
            if ($paths.Add($path)) { @{ path = $path; cards = @{}; error = $null; updated = $null } }
        })
    }
})
if (!$projects.Count) { throw 'EMPTY_PROJECT_REGISTRY' }

if ($projects | Where-Object decisionsPath) {
    Import-Module (Join-Path $PSScriptRoot 'lib/ProjectDecisionJournal.psm1')
    Import-Module (Join-Path $PSScriptRoot 'lib/ProjectDecisionView.psm1')
}
$page = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'project-viewer.html'), $utf8)
$origin = "http://127.0.0.1:$Port"
$key = [Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(24))
$prefix = "/$key/"
$listener = [Net.HttpListener]::new()
$listener.Prefixes.Add("$origin/")
$fxState = [hashtable]::Synchronized(@{ latest = $null })
$fxWorker = $null
$fxCancel = $null
$fxPending = $null
try {
    if ($projects | Where-Object { $_.cost.ContainsKey('exchange') -and $_.cost.exchange.ContainsKey('forecast') -and
            $_.cost.exchange.forecast.source -ceq 'cbr' }) {
        $fxModule = Join-Path $PSScriptRoot 'lib/ProjectCbrFx.psm1'
        $fxPath = $registryFile.FullName + '.usd-rub.json'
        Import-Module -Name $fxModule
        if (Get-Command Read-CbrUsdRateCache -ErrorAction SilentlyContinue) {
            $fxState.latest = Read-CbrUsdRateCache -Path $fxPath
        }
        $fxCancel = [Threading.CancellationTokenSource]::new()
        $fxWorker = [PowerShell]::Create()
        $null = $fxWorker.AddScript({
            param($Module, $Path, $State, $Token)
            $ErrorActionPreference = 'Stop'
            Import-Module -Name $Module
            do {
                try {
                    $State.latest = Update-CbrUsdRateSnapshot -Path $Path -CancellationToken $Token
                } catch {
                    try { [Console]::Error.WriteLine('FX worker failed: ' + $_.Exception.GetType().Name) } catch {}
                }
            } while (!$Token.WaitHandle.WaitOne([TimeSpan]::FromHours(1)))
        }).AddArgument($fxModule).AddArgument($fxPath).AddArgument($fxState).AddArgument($fxCancel.Token)
        $fxPending = $fxWorker.BeginInvoke()
    }
    $snapshot = Read-ViewerSnapshot
    $projects = $snapshot.projects
    $queue = $snapshot.queue
    try {
        $listener.Start()
    } catch [Net.HttpListenerException] {
        if ($_.Exception.NativeErrorCode -in 32, 183, 10048) { throw 'PROJECT_VIEWER_PORT_IN_USE' }
        throw
    }
    Write-Output "$origin$prefix"
    while ($listener.IsListening) {
        try {
            $context = $listener.GetContext()
        } catch [Net.HttpListenerException] {
            if (!$listener.IsListening) { break }
            # Windows сообщает об обрыве соединения до передачи контекста.
            if ($_.Exception.NativeErrorCode -notin 64, 995, 1236) { throw }
            continue
        }
        $request = $context.Request
        $response = $context.Response
        $writeStarted = $false
        try {
            $response.Headers['Cache-Control'] = 'no-store'
            $response.Headers['X-Content-Type-Options'] = 'nosniff'
            $response.Headers['Referrer-Policy'] = 'no-referrer'
            $nonce = [Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(16))
            $response.Headers['Content-Security-Policy'] = "default-src 'none'; script-src 'nonce-$nonce'; style-src 'nonce-$nonce'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"
            $path = $request.Url.AbsolutePath
            $method = $request.HttpMethod
            $tokenSlice = if ($path.Length -ge $prefix.Length) { $path.Substring(0, $prefix.Length) } else { '' }
            $expectedPrefixBytes = $utf8.GetBytes($prefix)
            $actualPrefixBytes = $utf8.GetBytes($tokenSlice)
            $prefixMatch = ($actualPrefixBytes.Length -eq $expectedPrefixBytes.Length) -and
                [Security.Cryptography.CryptographicOperations]::FixedTimeEquals($actualPrefixBytes, $expectedPrefixBytes)
            if ($request.UserHostName -cne "127.0.0.1:$Port" -or -not $prefixMatch) {
                $response.StatusCode = 404
                continue
            }
            $route = $path.Substring($prefix.Length)
            $response.ContentType = 'application/json; charset=utf-8'
            if ($method -eq 'GET' -and !$route) {
                $response.ContentType = 'text/html; charset=utf-8'
                $body = $page.Replace('{{CSP_NONCE}}', $nonce)
            } elseif (($method -eq 'GET' -and $route -eq 'summary') -or
                ($method -eq 'POST' -and $route -eq 'refresh' -and $request.Headers['Origin'] -ceq $origin)) {
                if ($method -eq 'POST') {
                    try {
                        $snapshot = Read-ViewerSnapshot
                        $projects = $snapshot.projects
                        $queue = $snapshot.queue
                    } catch {
                        foreach ($project in $projects) { $project.stale = $true }
                        [Console]::Error.WriteLine('Viewer refresh failed: ' + $_.Exception.GetType().Name)
                    }
                }
                $body = ConvertTo-Json -InputObject @(Get-Summary) -Depth 10 -Compress
            } elseif ($method -eq 'GET' -and $route -eq 'period') {
                $project = $projects | Where-Object { $_.id -ceq $request.QueryString['project'] }
                if (!$project) { $response.StatusCode = 404; continue }
                if (!(Test-DecisionFrame $project $request $response)) { continue }
                $zone = if ($project.timeline) { $project.timeline.zone } else { [TimeZoneInfo]::Utc }
                $periodArgs = @{TimeZone = $zone; SnapshotAt = [DateTimeOffset]::UtcNow}
                try {
                    $from = $request.QueryString['from']
                    $through = $request.QueryString['through']
                    $days = $request.QueryString['days']
                    if ($null -ne $from -or $null -ne $through) {
                        if ($null -ne $days) { throw 'PROJECT_PERIOD_MIXED_FILTERS' }
                        $culture = [Globalization.CultureInfo]::InvariantCulture
                        $periodArgs.From = [DateOnly]::ParseExact($from, 'yyyy-MM-dd', $culture)
                        $periodArgs.Through = [DateOnly]::ParseExact($through, 'yyyy-MM-dd', $culture)
                    } elseif ($null -ne $days) {
                        if ($days -cnotin '1','3','7','30') { throw 'PROJECT_PERIOD_INVALID_DAYS' }
                        $periodArgs.Days = [int]$days
                    }
                    $period = Get-ProjectPeriod @periodArgs
                } catch {
                    $response.StatusCode = 400
                    continue
                }
                $state = 'unconfigured'
                $history = @{ events = @(); coverage = @() }
                $result = $null
                $coverage = $null
                if ($project.historyPath) {
                    try {
                        $history = Read-CachedProjectHistory $project
                        $state = 'readable'
                    } catch {
                        $project.historyCache = $null
                        $result = $null
                        $state = 'unavailable'
                    }
                }
                if ($project.decisionsPath) {
                    try {
                        $history = @{
                            events = @($history.events | Where-Object { $_.Type -cnotin 'accepted','acceptance_revoked' })
                            coverage = @($history.coverage | Where-Object { $_['type'] -cnotin 'accepted','acceptance_revoked' })
                        }
                    } catch {
                        $history = @{ events = @(); coverage = @() }
                        $state = 'unavailable'
                    }
                    if ($null -ne $project.decisionView) {
                        $history.events += @($project.decisionView.eventHistory)
                        if (!$project.decisionView.unmappedItems.Count) { $history.coverage += @($project.decisionView.coverage) }
                        $state = if ($state -ceq 'unavailable') { 'partial' } else { 'readable' }
                    }
                }
                if ($state -cin 'readable','partial') {
                    try {
                        $result = Get-ProjectPeriodEvents -ProjectId $project.id -Period $period -Events $history.events
                        $coverage = Get-ProjectHistoryCoverage $period $history.coverage @($result.totals.Keys)
                    } catch {
                        $result = $null
                        $coverage = $null
                        $state = 'unavailable'
                        if ($null -ne $project.decisionView) {
                            $history = @{
                                events = @($project.decisionView.eventHistory)
                                coverage = @(if (!$project.decisionView.unmappedItems.Count) { $project.decisionView.coverage })
                            }
                            $result = Get-ProjectPeriodEvents -ProjectId $project.id -Period $period -Events $history.events
                            $coverage = Get-ProjectHistoryCoverage $period $history.coverage @($result.totals.Keys)
                            $state = 'partial'
                        }
                    }
                }
                try {
                    $remainingWork = Get-RemainingWorkView $project $period $zone $(if ($state -cin 'readable','partial') { $history })
                } catch {
                    $remainingWork = @{ state = 'invalid'; points = @() }
                }
                $periodView = @{
                    From = $period.From.ToString('yyyy-MM-dd', [Globalization.CultureInfo]::InvariantCulture)
                    Through = $period.Through.ToString('yyyy-MM-dd', [Globalization.CultureInfo]::InvariantCulture)
                    StartUtc = $period.StartUtc
                    EndUtc = $period.EndUtc
                    SnapshotAt = $period.SnapshotAt
                    TimeZone = $period.TimeZone
                }
                $sourceFreshness = @{
                    tasks = @(foreach ($source in $project.sources) {
                        @{ updated = $source.updated; stale = [bool]$source.error }
                    })
                    queue = if ($queue) { @{ updated = $queue.updated; stale = $queue.stale } } else { $null }
                }
                $periodResponse = @{ projectId = $project.id; sourceFreshness = $sourceFreshness; period = $periodView; historyState = $state; report = $result; coverage = $coverage; remainingWork = $remainingWork; historyReadAt = if ($state -cin 'readable','partial') { [DateTimeOffset]::UtcNow } else { $null } }
                if ($project.decisionsPath) {
                    $periodResponse.frame = $project.decisionFrame
                    $periodResponse.journalState = $project.decisionState
                    $periodResponse.journalReadAt = $project.decisionReadAt
                    $periodResponse.journalGeneration = if ($null -ne $project.decisionSnapshot) { $project.decisionSnapshot.sha256 }
                }
                $body = $periodResponse | ConvertTo-Json -Depth 10 -Compress
            } elseif ($method -eq 'GET' -and $route -eq 'velocity') {
                $project = $projects | Where-Object { $_.id -ceq $request.QueryString['project'] }
                if (!$project) { $response.StatusCode = 404; continue }
                $velocity = Get-VelocityView $project $request $response
                if ($null -eq $velocity) { continue }
                $body = $velocity | ConvertTo-Json -Depth 12 -Compress
            } elseif ($method -eq 'GET' -and $route -eq 'report' -and $queue) {
                $id = $request.QueryString['assignment']
                $kind = $request.QueryString['copy']
                if (!$id -or $kind -cnotin 'report','accepted' -or !$queue.items.ContainsKey($id) -or
                    $queue.items[$id][$kind].state -ne 'readable') { $response.StatusCode = 404; continue }
                $body = @{ text = $queue.items[$id][$kind].text; hash = $queue.items[$id][$kind].hash } | ConvertTo-Json -Compress
            } elseif ($method -eq 'GET' -and $route -eq 'card') {
                $project = $projects | Where-Object { $_.id -ceq $request.QueryString['project'] }
                if ($null -eq $project) { $response.StatusCode = 404; continue }
                if (!(Test-DecisionFrame $project $request $response)) { continue }
                $record = foreach ($source in $project.sources) {
                    $source.cards.Values | Where-Object {
                        $_.id -ceq $request.QueryString['task'] -and $null -ne $_.version -and
                            $_.version.hash -ceq $request.QueryString['version']
                    }
                }
                $first = @($record | Select-Object -First 1)
                if (!$first.Count) { $response.StatusCode = 404; continue }
                $cardResponse = @{ text = $first[0].version.text }
                if ($project.decisionsPath) {
                    $cardResponse.frame = $project.decisionFrame
                    $cardResponse.journalGeneration = if ($null -ne $project.decisionSnapshot) { $project.decisionSnapshot.sha256 }
                    $cardResponse.ownerDecisions = @(if ($null -ne $project.decisionView) {
                        $project.decisionView.acceptanceByItem.Values | Where-Object taskId -CEQ $request.QueryString['task'] |
                            Sort-Object itemId -CaseSensitive | Select-Object -Property itemId, status, decidedAt
                    })
                }
                $body = $cardResponse | ConvertTo-Json -Depth 8 -Compress
            } elseif ($method -eq 'GET' -and $route -eq 'studio') {
                $body = (Get-StudioStatus) | ConvertTo-Json -Depth 8 -Compress
            } elseif ($method -eq 'GET' -and $route -eq 'studio-kb') {
                $qRaw = [string]$request.QueryString['q']
                if ([string]::IsNullOrWhiteSpace($qRaw)) { $response.StatusCode = 400; continue }
                $incShared = ([string]$request.QueryString['shared']) -ne '0'
                $body = (Search-StudioKb -Query $qRaw -IncludeShared $incShared) | ConvertTo-Json -Depth 8 -Compress
            } elseif ($method -eq 'GET' -and $route -eq 'project-sdd') {
                $project = $projects | Where-Object { $_.id -ceq $request.QueryString['project'] }
                if ($null -eq $project) { $response.StatusCode = 404; continue }
                $body = (Get-ProjectSddStatus $project) | ConvertTo-Json -Depth 8 -Compress
            } else { $response.StatusCode = 404; continue }
            $bytes = $utf8.GetBytes($body)
            $response.ContentLength64 = $bytes.Length
            $writeStarted = $true
            $response.OutputStream.Write($bytes, 0, $bytes.Length)
        } catch {
            $failureType = $_.Exception.GetType().Name
            try {
                if ($writeStarted) { $response.Abort() }
                else {
                    $response.ContentLength64 = 0
                    $response.StatusCode = 500
                }
            } catch {
                try { [System.Console]::Error.WriteLine('HTTP error response could not be sent: ' + $_.Exception.GetType().Name) } catch {}
            }
            try { [System.Console]::Error.WriteLine('HTTP request failed: ' + $failureType) } catch {}
        } finally {
            try { $response.Close() }
            catch {
                try { [System.Console]::Error.WriteLine('HTTP response could not be closed: ' + $_.Exception.GetType().Name) } catch {}
            }
        }
    }
} finally {
    $listener.Close()
    if ($fxWorker) {
        $fxCancel.Cancel()
        try {
            if ($fxPending -and $fxPending.AsyncWaitHandle.WaitOne(5000)) {
                $null = $fxWorker.EndInvoke($fxPending)
            } else { $fxWorker.Stop() }
        } finally {
            $fxWorker.Dispose()
            $fxCancel.Dispose()
        }
    }
}
