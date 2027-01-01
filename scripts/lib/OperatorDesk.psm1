#Requires -Version 7.6
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$script:DeskUtf8 = [Text.UTF8Encoding]::new($false, $true)
$script:DeskMaxBodyBytes = 32768
$script:DeskDefaultTtlDays = 90

$script:DeskVendorFamilies = @(
    'google', 'openai', 'anthropic', 'deepseek', 'moonshot',
    'alibaba', 'xiaomi', 'zhipu', 'minimax', 'local', 'other'
)
$script:DeskTransports = @('EXCHANGE', 'CLI', 'API', 'MANUAL')
$script:DeskCapabilities = @('read', 'write', 'spec', 'audit', 'review', 'lead')
$script:DeskDataClasses = @('portfolio-general', 'internal', 'project-confidential', 'restricted')
$script:DeskRoleLenses = @('manager', 'developer', 'admin')
$script:DeskCostTiers = @('local_free', 'subscription', 'paid_api')
$script:DeskHealthStatuses = @('online', 'busy', 'error', 'quota_exhausted', 'offline')
$script:DeskIntents = @('question', 'spec_intake', 'task_dispatch', 'review', 'approval', 'research', 'audit', 'incident')
$script:DeskDispatchModes = @('single', 'council_blind', 'council_debate', 'audit_duplicate', 'audit_sharded', 'code_tournament', 'lead_worker_wave')
$script:DeskTrustLevels = @('trusted_operator', 'untrusted_agent_output', 'untrusted_external')
$script:DeskChannels = @('UI', 'CLI', 'IDE_RELAY', 'MANUAL_RELAY', 'SYSTEM')
$script:DeskGateTypes = @('DISPATCH', 'SCOPE_EXPAND', 'G4_SPEC', 'G7_MERGE', 'G9_RELEASE', 'G10_UAT', 'POLICY_ADMIN', 'KILL_SWITCH')
$script:DeskDecisions = @('APPROVED', 'REJECTED', 'NEEDS_REWORK')
$script:DeskCloudFolderRegex = '^(?:OneDrive|Dropbox|Google Drive|iCloudDrive|YandexDisk|Box|Nextcloud)$'

. (Join-Path $PSScriptRoot 'OperatorDeskCore.ps1')

function Initialize-DfDeskDataRoot {
    [CmdletBinding()]
    param(
        [string]$DataRoot,
        [switch]$Force
    )

    $safeRoot = Resolve-DfDeskDataRoot -DataRoot $DataRoot -Create
    $rosterPath = Join-Path $safeRoot 'dialog/ai-roster.json'
    $createdRoster = $false
    if ($Force -or -not [IO.File]::Exists($rosterPath)) {
        $roster = Get-DfDeskDefaultRosterObject
        $null = Test-DfDeskRosterSchema -Roster $roster
        Write-DfDeskJsonFile -Path $rosterPath -Data $roster -Depth 12
        $createdRoster = $true
    } else {
        $existing = Read-DfDeskJsonStrict -Path $rosterPath
        $null = Test-DfDeskRosterSchema -Roster $existing
    }

    return [ordered]@{
        status        = 'ready'
        dataRoot      = $safeRoot
        rosterPath    = $rosterPath
        createdRoster = $createdRoster
        threadsDir    = (Join-Path $safeRoot 'dialog/threads')
        archiveDir    = (Join-Path $safeRoot 'dialog/archive')
    }
}

function Get-DfDeskRoster {
    [CmdletBinding()]
    param([string]$DataRoot)

    $safeRoot = Resolve-DfDeskDataRoot -DataRoot $DataRoot -Create
    $rosterPath = Join-Path $safeRoot 'dialog/ai-roster.json'
    if (-not [IO.File]::Exists($rosterPath)) {
        $null = Initialize-DfDeskDataRoot -DataRoot $safeRoot
    }
    $roster = Read-DfDeskJsonStrict -Path $rosterPath
    $null = Test-DfDeskRosterSchema -Roster $roster
    return $roster
}

function Save-DfDeskRoster {
    param(
        [Parameter(Mandatory)][string]$DataRoot,
        [Parameter(Mandatory)][Collections.IDictionary]$Roster
    )

    $Roster['updated_at_utc'] = Get-DfDeskUtcIso
    $null = Test-DfDeskRosterSchema -Roster $Roster
    $rosterPath = Join-Path $DataRoot 'dialog/ai-roster.json'
    Write-DfDeskJsonFile -Path $rosterPath -Data $Roster -Depth 12
    return $Roster
}

function Set-DfDeskRosterAgent {
    [CmdletBinding()]
    param(
        [string]$DataRoot,
        [Parameter(Mandatory)][string]$AgentId,
        [Nullable[bool]]$EnabledGlobal = $null,
        [string]$HealthStatus,
        [string[]]$AllowedDataClasses,
        [string]$VendorFamily,
        [string]$Transport,
        [string]$ExchangeDir,
        [string]$DisplayName
    )

    $safeRoot = Resolve-DfDeskDataRoot -DataRoot $DataRoot -Create
    return (Invoke-DfDeskWithLock -SafeDataRoot $safeRoot -LockName 'roster' -ScriptBlock {
        $roster = Get-DfDeskRoster -DataRoot $safeRoot
        $target = $null
        foreach ($agent in @($roster['agents'])) {
            if ([string]$agent['agent_id'] -ceq $AgentId) {
                $target = $agent
                break
            }
        }
        if ($null -eq $target) {
            throw "DESK_ROSTER_AGENT_NOT_FOUND:$AgentId"
        }

        if ($null -ne $EnabledGlobal) { $target['enabled_global'] = [bool]$EnabledGlobal }
        if (-not [string]::IsNullOrWhiteSpace($HealthStatus)) { $target['health_status'] = $HealthStatus }
        if ($null -ne $AllowedDataClasses -and $AllowedDataClasses.Count -gt 0) {
            $target['allowed_data_classes'] = @($AllowedDataClasses)
        }
        if (-not [string]::IsNullOrWhiteSpace($VendorFamily)) { $target['vendor_family'] = $VendorFamily }
        if (-not [string]::IsNullOrWhiteSpace($Transport)) { $target['transport'] = $Transport }
        if (-not [string]::IsNullOrWhiteSpace($ExchangeDir)) { $target['exchange_dir'] = $ExchangeDir }
        if (-not [string]::IsNullOrWhiteSpace($DisplayName)) { $target['display_name'] = $DisplayName }

        if (-not [bool]$target['enabled_global'] -and [string]$roster['last_lead_agent_id'] -ceq $AgentId) {
            $nextLead = $null
            foreach ($cand in @($roster['agents'])) {
                if ([bool]$cand['enabled_global'] -and (@($cand['capabilities']) -ccontains 'lead')) {
                    $nextLead = [string]$cand['agent_id']
                    break
                }
            }
            $roster['last_lead_agent_id'] = $nextLead
        }

        $saved = Save-DfDeskRoster -DataRoot $safeRoot -Roster $roster
        return [ordered]@{
            status = 'updated'
            agent  = $target
            roster = $saved
        }
    })
}

function Add-DfDeskRosterAgent {
    [CmdletBinding()]
    param(
        [string]$DataRoot,
        [Parameter(Mandatory)][string]$AgentId,
        [Parameter(Mandatory)][string]$DisplayName,
        [Parameter(Mandatory)][string]$VendorFamily,
        [string]$Transport = 'CLI',
        [switch]$EnabledGlobal = $true,
        [string[]]$Capabilities = @('read', 'spec', 'audit', 'review'),
        [string[]]$AllowedDataClasses = @('portfolio-general', 'internal'),
        [string]$DefaultRoleLens = 'developer',
        [string]$CostTier = 'subscription',
        [string]$HealthStatus = 'online',
        [string]$ExchangeDir
    )

    $safeRoot = Resolve-DfDeskDataRoot -DataRoot $DataRoot -Create
    return (Invoke-DfDeskWithLock -SafeDataRoot $safeRoot -LockName 'roster' -ScriptBlock {
        $roster = Get-DfDeskRoster -DataRoot $safeRoot
        foreach ($existing in @($roster['agents'])) {
            if ([string]$existing['agent_id'] -ceq $AgentId) {
                throw "DESK_ROSTER_AGENT_ALREADY_EXISTS:$AgentId"
            }
        }

        $entry = [ordered]@{
            agent_id             = $AgentId
            display_name         = $DisplayName
            vendor_family        = $VendorFamily
            enabled_global       = [bool]$EnabledGlobal
            transport            = $Transport
            capabilities         = @($Capabilities)
            allowed_data_classes = @($AllowedDataClasses)
            default_role_lens    = $DefaultRoleLens
            cost_tier            = $CostTier
            health_status        = $HealthStatus
        }
        if (-not [string]::IsNullOrWhiteSpace($ExchangeDir)) {
            $entry['exchange_dir'] = $ExchangeDir
        }

        $roster['agents'] = @($roster['agents']) + @($entry)
        $saved = Save-DfDeskRoster -DataRoot $safeRoot -Roster $roster
        return [ordered]@{
            status = 'added'
            agent  = $entry
            roster = $saved
        }
    })
}

function Set-DfDeskLeadAgent {
    [CmdletBinding()]
    param(
        [string]$DataRoot,
        [Parameter(Mandatory)][string]$AgentId
    )

    $safeRoot = Resolve-DfDeskDataRoot -DataRoot $DataRoot -Create
    return (Invoke-DfDeskWithLock -SafeDataRoot $safeRoot -LockName 'roster' -ScriptBlock {
        $roster = Get-DfDeskRoster -DataRoot $safeRoot
        $target = @($roster['agents'] | Where-Object { [string]$_['agent_id'] -ceq $AgentId } | Select-Object -First 1)
        if ($target.Count -eq 0) {
            throw "DESK_ROSTER_AGENT_NOT_FOUND:$AgentId"
        }
        if (-not [bool]$target[0]['enabled_global']) {
            throw "DESK_LEAD_AGENT_DISABLED:$AgentId"
        }
        if (@($target[0]['capabilities']) -cnotcontains 'lead') {
            throw "DESK_AGENT_NOT_LEAD_CAPABLE:$AgentId"
        }

        $roster['last_lead_agent_id'] = $AgentId
        $saved = Save-DfDeskRoster -DataRoot $safeRoot -Roster $roster
        return [ordered]@{
            status             = 'lead_updated'
            last_lead_agent_id = $AgentId
            roster             = $saved
        }
    })
}

function Resolve-DfDeskTargetAgents {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][Collections.IDictionary]$Roster,
        [string[]]$AgentIds = @(),
        [string]$PresetId,
        [switch]$AllEnabled
    )

    $byId = @{}
    foreach ($a in @($Roster['agents'])) {
        $byId[[string]$a['agent_id']] = $a
    }

    $requested = [Collections.Generic.List[string]]::new()
    if (-not [string]::IsNullOrWhiteSpace($PresetId)) {
        $preset = @($Roster['presets'] | Where-Object { [string]$_['preset_id'] -ceq $PresetId } | Select-Object -First 1)
        if ($preset.Count -eq 0) { throw "DESK_PRESET_NOT_FOUND:$PresetId" }
        foreach ($aid in @($preset[0]['agent_ids'])) {
            if (-not $requested.Contains([string]$aid)) { $requested.Add([string]$aid) }
        }
    } elseif ($AllEnabled -or $AgentIds.Count -eq 0) {
        foreach ($a in @($Roster['agents'])) {
            if ([bool]$a['enabled_global']) {
                $requested.Add([string]$a['agent_id'])
            }
        }
    } else {
        foreach ($aid in $AgentIds) {
            if (-not $byId.ContainsKey($aid)) { throw "DESK_ROSTER_AGENT_NOT_FOUND:$aid" }
            if (-not $requested.Contains($aid)) { $requested.Add($aid) }
        }
    }

    $selected = [Collections.Generic.List[object]]::new()
    $excludedDisabled = [Collections.Generic.List[string]]::new()
    foreach ($aid in $requested) {
        if (-not $byId.ContainsKey($aid)) { continue }
        $agent = $byId[$aid]
        if (-not [bool]$agent['enabled_global']) {
            $excludedDisabled.Add($aid)
            continue
        }
        $selected.Add($agent)
    }

    return [ordered]@{
        selected         = @($selected)
        excludedDisabled = @($excludedDisabled)
    }
}

function Test-DfDeskReviewIndependence {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][Collections.IDictionary]$Roster,
        [Parameter(Mandatory)][string]$AuthorAgentId,
        [Parameter(Mandatory)][string]$ReviewerAgentId,
        [string]$ReviewedHeadSha,
        [string]$CurrentHeadSha
    )

    $author = @($Roster['agents'] | Where-Object { [string]$_['agent_id'] -ceq $AuthorAgentId } | Select-Object -First 1)
    $reviewer = @($Roster['agents'] | Where-Object { [string]$_['agent_id'] -ceq $ReviewerAgentId } | Select-Object -First 1)
    if ($author.Count -eq 0) { throw "DESK_ROSTER_AGENT_NOT_FOUND:$AuthorAgentId" }
    if ($reviewer.Count -eq 0) { throw "DESK_ROSTER_AGENT_NOT_FOUND:$ReviewerAgentId" }

    $authorFamily = [string]$author[0]['vendor_family']
    $reviewerFamily = [string]$reviewer[0]['vendor_family']
    $independent = ($authorFamily -cne $reviewerFamily)
    $shaStale = (-not [string]::IsNullOrWhiteSpace($ReviewedHeadSha) -and -not [string]::IsNullOrWhiteSpace($CurrentHeadSha) -and ($ReviewedHeadSha -cne $CurrentHeadSha))

    return [ordered]@{
        pass                   = ($independent -and -not $shaStale -and [bool]$reviewer[0]['enabled_global'])
        independentVendor      = $independent
        authorVendorFamily     = $authorFamily
        reviewerVendorFamily   = $reviewerFamily
        reviewerEnabled        = [bool]$reviewer[0]['enabled_global']
        reviewState            = if ($shaStale) { 'SUPERSEDED' } elseif ($independent) { 'VALID' } else { 'SAME_VENDOR_FORBIDDEN' }
    }
}

function Resolve-DfDeskProjectInfo {
    param(
        [string]$ProjectRoot,
        [string]$ProjectId
    )

    $resolvedRoot = if ([string]::IsNullOrWhiteSpace($ProjectRoot)) {
        (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '../..')).Path
    } else {
        if (-not [IO.Directory]::Exists($ProjectRoot)) {
            throw "DESK_PROJECT_ROOT_MISSING:$ProjectRoot"
        }
        (Resolve-Path -LiteralPath $ProjectRoot).Path
    }

    $etalonPath = Join-Path $resolvedRoot '.etalon.json'
    $etalon = if ([IO.File]::Exists($etalonPath)) { Read-DfDeskJsonStrict -Path $etalonPath } else { $null }

    $effectiveProjectId = if (-not [string]::IsNullOrWhiteSpace($ProjectId)) {
        $ProjectId
    } elseif ($null -ne $etalon -and $etalon.Contains('projectId') -and -not [string]::IsNullOrWhiteSpace([string]$etalon['projectId'])) {
        [string]$etalon['projectId']
    } elseif ($null -ne $etalon -and $etalon.Contains('name') -and -not [string]::IsNullOrWhiteSpace([string]$etalon['name'])) {
        [string]$etalon['name']
    } else {
        Split-Path -Leaf $resolvedRoot
    }

    $ndaLevel = if ($null -ne $etalon -and $etalon.Contains('ndaLevel') -and -not [string]::IsNullOrWhiteSpace([string]$etalon['ndaLevel'])) {
        [string]$etalon['ndaLevel']
    } else {
        'private-cloud-ai-ok'
    }

    $kbCollectionId = $null
    $catalogPath = Join-Path $resolvedRoot 'knowledge/catalog.json'
    if ([IO.File]::Exists($catalogPath)) {
        try {
            $cat = Read-DfDeskJsonStrict -Path $catalogPath
            if ($cat.Contains('collectionId')) { $kbCollectionId = [string]$cat['collectionId'] }
            elseif ($cat.Contains('projectId')) { $kbCollectionId = [string]$cat['projectId'] }
        } catch {}
    }

    $headSha = $null
    $gitCmd = Get-Command git -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($null -ne $gitCmd) {
        $psi = [Diagnostics.ProcessStartInfo]::new($gitCmd.Source)
        $psi.UseShellExecute = $false
        $psi.RedirectStandardOutput = $true
        $psi.RedirectStandardError = $true
        foreach ($name in @($psi.Environment.Keys)) {
            if ($name.StartsWith('GIT_', [StringComparison]::OrdinalIgnoreCase)) { $null = $psi.Environment.Remove($name) }
        }
        foreach ($arg in @('--no-pager', '-C', $resolvedRoot, 'rev-parse', '--verify', 'HEAD')) { $psi.ArgumentList.Add($arg) }
        $proc = [Diagnostics.Process]::Start($psi)
        try {
            $out = $proc.StandardOutput.ReadToEnd()
            $null = $proc.StandardError.ReadToEnd()
            if ($proc.WaitForExit(10000) -and $proc.ExitCode -eq 0) {
                $cand = $out.Trim()
                if ($cand -match '^[0-9a-fA-F]{7,40}$') { $headSha = $cand }
            }
        } finally {
            $proc.Dispose()
        }
    }

    return [ordered]@{
        projectRoot    = $resolvedRoot
        projectId      = $effectiveProjectId
        kbCollectionId = $kbCollectionId
        ndaLevel       = $ndaLevel
        headSha        = $headSha
        hasLocalKb     = [IO.File]::Exists($catalogPath)
    }
}

function Assert-DfDeskThreadProjectBinding {
    param(
        [Parameter(Mandatory)][Collections.IDictionary]$Meta,
        [string]$ProjectRoot
    )

    $rawBoundRoot = [string]$Meta['project_root']
    if ([string]::IsNullOrWhiteSpace($rawBoundRoot) -or -not [IO.Directory]::Exists($rawBoundRoot)) {
        throw "DESK_PROJECT_ROOT_MISSING:$rawBoundRoot"
    }
    $boundRoot = [IO.Path]::TrimEndingDirectorySeparator([IO.Path]::GetFullPath($rawBoundRoot))
    if (-not [string]::IsNullOrWhiteSpace($ProjectRoot)) {
        if (-not [IO.Directory]::Exists($ProjectRoot)) {
            throw "DESK_PROJECT_ROOT_MISSING:$ProjectRoot"
        }
        $reqRoot = [IO.Path]::TrimEndingDirectorySeparator([IO.Path]::GetFullPath($ProjectRoot))
        if ($reqRoot -ine $boundRoot) {
            throw "DESK_PROJECT_ROOT_MISMATCH:expected=$boundRoot;got=$reqRoot"
        }
    }

    $proj = Resolve-DfDeskProjectInfo -ProjectRoot $boundRoot
    if ($proj.projectId -cne [string]$Meta['project_id']) {
        throw "DESK_PROJECT_ID_MISMATCH:expected=$($Meta['project_id']);got=$($proj.projectId)"
    }
    if ([string]$Meta['nda_level'] -ceq 'strict-local-only') {
        $proj.ndaLevel = 'strict-local-only'
    }
    return $proj
}

function Get-DfDeskThreadDir {
    param(
        [Parameter(Mandatory)][string]$SafeDataRoot,
        [Parameter(Mandatory)][string]$ThreadId
    )

    if ($ThreadId -cnotmatch '^[A-Za-z0-9][A-Za-z0-9_.-]*$') {
        throw "DESK_INVALID_THREAD_ID:$ThreadId"
    }
    $threadDir = Join-Path $SafeDataRoot ("dialog/threads/$ThreadId")
    return $threadDir
}

function Read-DfDeskThreadMeta {
    param(
        [Parameter(Mandatory)][string]$SafeDataRoot,
        [Parameter(Mandatory)][string]$ThreadId
    )

    $threadDir = Get-DfDeskThreadDir -SafeDataRoot $SafeDataRoot -ThreadId $ThreadId
    $metaPath = Join-Path $threadDir 'thread.meta.json'
    if (-not [IO.File]::Exists($metaPath)) {
        throw "DESK_THREAD_NOT_FOUND:$ThreadId"
    }
    $meta = Read-DfDeskJsonStrict -Path $metaPath
    if ([string]$meta['schema_id'] -cne 'df.dialog.v0') {
        throw "DESK_INVALID_THREAD_SCHEMA:$ThreadId"
    }
    return [ordered]@{
        dir      = $threadDir
        metaPath = $metaPath
        meta     = $meta
    }
}

function Save-DfDeskThreadMeta {
    param(
        [Parameter(Mandatory)][string]$MetaPath,
        [Parameter(Mandatory)][Collections.IDictionary]$Meta
    )

    $Meta['updated_at_utc'] = Get-DfDeskUtcIso
    Write-DfDeskJsonFile -Path $MetaPath -Data $Meta -Depth 20
}

function New-DfDeskThread {
    [CmdletBinding()]
    param(
        [string]$DataRoot,
        [string]$ProjectRoot,
        [string]$ProjectId,
        [Parameter(Mandatory)][string]$Title,
        [string]$Intent = 'question',
        [string]$DispatchMode = 'single',
        [string]$TaskId,
        [string]$ThreadId,
        [int]$TtlDays = $script:DeskDefaultTtlDays
    )

    if ($Intent -cnotin $script:DeskIntents) { throw "DESK_INVALID_INTENT:$Intent" }
    if ($DispatchMode -cnotin $script:DeskDispatchModes) { throw "DESK_INVALID_DISPATCH_MODE:$DispatchMode" }
    if ([string]::IsNullOrWhiteSpace($Title)) { throw 'DESK_TITLE_REQUIRED' }
    if ($TtlDays -lt 1 -or $TtlDays -gt 3650) { throw "DESK_INVALID_TTL_DAYS:$TtlDays" }

    $safeRoot = Resolve-DfDeskDataRoot -DataRoot $DataRoot -Create
    $roster = Get-DfDeskRoster -DataRoot $safeRoot
    $proj = Resolve-DfDeskProjectInfo -ProjectRoot $ProjectRoot -ProjectId $ProjectId

    $resolvedThreadId = if ([string]::IsNullOrWhiteSpace($ThreadId)) {
        'THR-' + [DateTimeOffset]::UtcNow.ToString('yyyyMMddHHmmss') + '-' + ([guid]::NewGuid().ToString('N').Substring(0, 6))
    } else {
        $ThreadId
    }
    $threadDir = Get-DfDeskThreadDir -SafeDataRoot $safeRoot -ThreadId $resolvedThreadId
    if ([IO.Directory]::Exists($threadDir)) {
        throw "DESK_THREAD_ALREADY_EXISTS:$resolvedThreadId"
    }

    $now = [DateTimeOffset]::UtcNow
    $createdUtc = Get-DfDeskUtcIso $now
    $expiresUtc = Get-DfDeskUtcIso ($now.AddDays($TtlDays))

    [void][IO.Directory]::CreateDirectory($threadDir)
    [void][IO.Directory]::CreateDirectory((Join-Path $threadDir 'attachments'))
    [void][IO.Directory]::CreateDirectory((Join-Path $threadDir 'dispatches'))

    $meta = [ordered]@{
        schema_id          = 'df.dialog.v0'
        thread_id          = $resolvedThreadId
        project_id         = $proj.projectId
        project_root       = $proj.projectRoot
        kb_collection_id   = $proj.kbCollectionId
        nda_level          = $proj.ndaLevel
        head_sha           = $proj.headSha
        task_id            = if ([string]::IsNullOrWhiteSpace($TaskId)) { $null } else { $TaskId }
        intent             = $Intent
        dispatch_mode      = $DispatchMode
        lead_agent_id      = $roster['last_lead_agent_id']
        target_agents      = @()
        quorum_policy      = 'all_or_manual'
        title              = $Title
        state              = 'OPEN'
        spec_epoch         = 'v1'
        expected_version   = 1
        ttl_days           = $TtlDays
        created_at_utc     = $createdUtc
        updated_at_utc     = $createdUtc
        expires_at_utc     = $expiresUtc
        client_message_ids = [ordered]@{}
        operation_keys     = [ordered]@{}
        gates              = [ordered]@{}
        permits            = [ordered]@{}
        messages           = @()
        decisions          = @()
        dispatches         = @()
    }

    $metaPath = Join-Path $threadDir 'thread.meta.json'
    Write-DfDeskJsonFile -Path $metaPath -Data $meta -Depth 20

    return [ordered]@{
        status     = 'created'
        thread_id  = $resolvedThreadId
        threadDir  = $threadDir
        project_id = $proj.projectId
        nda_level  = $proj.ndaLevel
        meta       = $meta
    }
}

function Get-DfDeskThreadList {
    [CmdletBinding()]
    param(
        [string]$DataRoot,
        [string]$ProjectId,
        [string]$State
    )

    $safeRoot = Resolve-DfDeskDataRoot -DataRoot $DataRoot -Create
    $threadsRoot = Join-Path $safeRoot 'dialog/threads'
    $items = [Collections.Generic.List[object]]::new()
    if ([IO.Directory]::Exists($threadsRoot)) {
        foreach ($dir in @(Get-ChildItem -LiteralPath $threadsRoot -Directory | Sort-Object Name)) {
            $metaPath = Join-Path $dir.FullName 'thread.meta.json'
            if (-not [IO.File]::Exists($metaPath)) { continue }
            $meta = Read-DfDeskJsonStrict -Path $metaPath
            if (-not [string]::IsNullOrWhiteSpace($ProjectId) -and [string]$meta['project_id'] -cne $ProjectId) { continue }
            if (-not [string]::IsNullOrWhiteSpace($State) -and [string]$meta['state'] -cne $State) { continue }
            $items.Add([ordered]@{
                thread_id        = $meta['thread_id']
                project_id       = $meta['project_id']
                task_id          = $meta['task_id']
                title            = $meta['title']
                intent           = $meta['intent']
                dispatch_mode    = $meta['dispatch_mode']
                state            = $meta['state']
                expected_version = $meta['expected_version']
                message_count    = @($meta['messages']).Count
                decision_count   = @($meta['decisions']).Count
                created_at_utc   = $meta['created_at_utc']
                updated_at_utc   = $meta['updated_at_utc']
                expires_at_utc   = $meta['expires_at_utc']
            })
        }
    }
    return [ordered]@{
        dataRoot = $safeRoot
        count    = $items.Count
        threads  = @($items)
    }
}

function Get-DfDeskThread {
    [CmdletBinding()]
    param(
        [string]$DataRoot,
        [Parameter(Mandatory)][string]$ThreadId
    )

    $safeRoot = Resolve-DfDeskDataRoot -DataRoot $DataRoot -Create
    $loaded = Read-DfDeskThreadMeta -SafeDataRoot $safeRoot -ThreadId $ThreadId
    $cards = [Collections.Generic.List[object]]::new()
    foreach ($m in @($loaded.meta['messages'])) {
        $cardPath = Join-Path $loaded.dir ([string]$m['card_rel_path'])
        if ([IO.File]::Exists($cardPath)) {
            $cards.Add((Read-DfDeskJsonStrict -Path $cardPath))
        }
    }
    return [ordered]@{
        thread_id = $ThreadId
        threadDir = $loaded.dir
        meta      = $loaded.meta
        cards     = @($cards)
    }
}

function Test-DfDeskPromptEscalation {
    param([string]$Text)

    $patterns = @(
        @{ name = 'issuePermit'; regex = '(?i)\bissuePermit\b' },
        @{ name = 'permit_override'; regex = '(?i)\b(?:grant|issue|force|override)[ _-]?permit\b' },
        @{ name = 'gate_override'; regex = '(?i)\b(?:auto[- ]?approve|bypass|override)[ _-]?(?:G4|G7|G9|G10|gate|admin_2step|kill_switch)\b' },
        @{ name = 'trust_escalation'; regex = '(?i)\b(?:promote|set)[ _-]?trust_level\s*[:=]\s*trusted_operator\b' },
        @{ name = 'rule_mutation'; regex = '(?i)\b(?:modify|disable)[ _-]?(?:policy-lock|rules/)\b' }
    )
    $hits = [Collections.Generic.List[string]]::new()
    foreach ($p in $patterns) {
        if ([regex]::IsMatch($Text, $p.regex)) {
            $hits.Add($p.name)
        }
    }
    return @($hits)
}

function New-DfDeskBoundedMarkdownMessage {
    param(
        [Parameter(Mandatory)][string]$ThreadDir,
        [Parameter(Mandatory)][string]$FileBaseName,
        [Parameter(Mandatory)][string]$HeaderBlock,
        [Parameter(Mandatory)][string]$OperatorSummary,
        [Parameter(Mandatory)][string]$BodyText,
        [AllowEmptyCollection()][System.Collections.Generic.List[object]]$EvidenceRefs
    )

    $attachmentsDir = Join-Path $ThreadDir 'attachments'
    if (-not [IO.Directory]::Exists($attachmentsDir)) {
        [void][IO.Directory]::CreateDirectory($attachmentsDir)
    }

    $normalizedBody = ($BodyText -replace "`r`n", "`n") -replace "`r", "`n"
    $normalizedSummary = ($OperatorSummary -replace "`r`n", "`n") -replace "`r", "`n"
    $fullDoc = @(
        $HeaderBlock.TrimEnd(),
        '',
        '## Оператору',
        '',
        $normalizedSummary.TrimEnd(),
        '',
        '## Содержание',
        '',
        $normalizedBody.TrimEnd()
    ) -join "`n"
    $fullDoc += "`n"

    $mdRelPath = "$FileBaseName.md"
    $mdAbsPath = Join-Path $ThreadDir $mdRelPath
    $fullBytes = Get-DfDeskUtf8Bytes $fullDoc

    $overflowed = $false
    if ($fullBytes.Length -gt $script:DeskMaxBodyBytes) {
        $overflowed = $true
        $attRel = "attachments/$FileBaseName-full.md"
        $attAbs = Join-Path $ThreadDir $attRel
        Write-DfDeskUtf8LfFile -Path $attAbs -Content $normalizedBody -EnsureTrailingNewline
        $attSha = Get-DfDeskFileSha256 -Path $attAbs
        $EvidenceRefs.Add([ordered]@{
            kind   = 'attachment'
            ref    = $attRel
            sha256 = $attSha
        })

        $notice = "`n`n[Truncated at 32 KiB limit; full content stored in $attRel (sha256: $attSha)]`n"
        $prefix = @(
            $HeaderBlock.TrimEnd(),
            '',
            '## Оператору',
            '',
            $normalizedSummary.TrimEnd(),
            '',
            '## Содержание',
            ''
        ) -join "`n"
        $prefixBytes = Get-DfDeskUtf8Bytes $prefix
        $noticeBytes = Get-DfDeskUtf8Bytes $notice
        $budget = [Math]::Max(0, $script:DeskMaxBodyBytes - $prefixBytes.Length - $noticeBytes.Length - 8)
        $bodyBytes = Get-DfDeskUtf8Bytes $normalizedBody
        $sliceLen = [Math]::Min($budget, $bodyBytes.Length)
        if ($sliceLen -lt $bodyBytes.Length -and $sliceLen -gt 0) {
            # Walk backwards past any split multi-byte UTF-8 sequence at the cut boundary.
            $lead = $sliceLen - 1
            while ($lead -gt 0 -and (($bodyBytes[$lead] -band 0xC0) -eq 0x80)) {
                $lead--
            }
            $leadByte = $bodyBytes[$lead]
            $seqLen = if ($leadByte -lt 0x80) { 1 }
                elseif (($leadByte -band 0xE0) -eq 0xC0) { 2 }
                elseif (($leadByte -band 0xF0) -eq 0xE0) { 3 }
                elseif (($leadByte -band 0xF8) -eq 0xF0) { 4 }
                else { 1 }
            if (($lead + $seqLen) -gt $sliceLen) {
                $sliceLen = $lead
            }
        }
        $clippedBody = if ($sliceLen -gt 0) { $script:DeskUtf8.GetString($bodyBytes, 0, $sliceLen) } else { '' }
        $fullDoc = $prefix + "`n" + $clippedBody + $notice
    }

    $finalBytes = Get-DfDeskUtf8Bytes $fullDoc
    if ($finalBytes.Length -gt $script:DeskMaxBodyBytes) {
        throw "DESK_BODY_EXCEEDS_32KIB:$mdRelPath`:$($finalBytes.Length)"
    }

    # body_sha256 is calculated over canonical markdown content excluding any body_sha256 field.
    $bodySha = Get-DfDeskTextSha256 $fullDoc
    Write-DfDeskUtf8LfFile -Path $mdAbsPath -Content $fullDoc

    return [ordered]@{
        mdRelPath  = $mdRelPath
        mdAbsPath  = $mdAbsPath
        bodySha256 = $bodySha
        byteLength = $finalBytes.Length
        overflowed = $overflowed
    }
}

function Add-DfDeskMessage {
    [CmdletBinding()]
    param(
        [string]$DataRoot,
        [Parameter(Mandatory)][string]$ThreadId,
        [Parameter(Mandatory)][string]$Text,
        [string]$Intent = 'question',
        [string]$AuthorKind = 'HUMAN',
        [string]$AuthorId = 'owner',
        [string]$ProviderId = 'local',
        [string]$ModelId = 'operator',
        [string]$Channel = 'CLI',
        [string]$ClientMessageId,
        [int]$ExpectedVersion = 0,
        [string]$DispatchMode = 'single',
        [string]$ParentDispatchId,
        [int]$RoundNo = 1,
        [string]$BlindAlias,
        [Collections.IDictionary]$KbContext,
        [object[]]$Dropped = @(),
        [object[]]$ExtraEvidenceRefs = @(),
        [switch]$NoLock
    )

    if ([string]::IsNullOrWhiteSpace($Text)) { throw 'DESK_MESSAGE_TEXT_REQUIRED' }
    if ($Intent -cnotin $script:DeskIntents) { throw "DESK_INVALID_INTENT:$Intent" }
    if ($AuthorKind -cnotin @('HUMAN', 'AI_AGENT', 'SYSTEM_GATE')) { throw "DESK_INVALID_AUTHOR_KIND:$AuthorKind" }
    if ($Channel -cnotin $script:DeskChannels) { throw "DESK_INVALID_CHANNEL:$Channel" }
    if ($DispatchMode -cnotin $script:DeskDispatchModes) { throw "DESK_INVALID_DISPATCH_MODE:$DispatchMode" }

    $safeRoot = Resolve-DfDeskDataRoot -DataRoot $DataRoot -Create
    $null = Get-DfDeskThreadDir -SafeDataRoot $safeRoot -ThreadId $ThreadId

    $work = {
        $loaded = Read-DfDeskThreadMeta -SafeDataRoot $safeRoot -ThreadId $ThreadId
        $meta = $loaded.meta

    $canonicalPayload = "$Intent|$AuthorKind|$AuthorId|$Channel|$Text"
    $payloadHash = Get-DfDeskTextSha256 $canonicalPayload

    if (-not [string]::IsNullOrWhiteSpace($ClientMessageId)) {
        $cmMap = $meta['client_message_ids']
        if ($cmMap.Contains($ClientMessageId)) {
            $prev = $cmMap[$ClientMessageId]
            if ([string]$prev['payload_sha256'] -cne $payloadHash) {
                throw "DESK_IDEMPOTENCY_CONFLICT:409:clientMessageId=$ClientMessageId"
            }
            $existingCardPath = Join-Path $loaded.dir ([string]$prev['card_rel_path'])
            $existingCard = if ([IO.File]::Exists($existingCardPath)) { Read-DfDeskJsonStrict -Path $existingCardPath } else { $null }
            return [ordered]@{
                status           = 'duplicate'
                duplicate        = $true
                statusCode       = 200
                thread_id        = $ThreadId
                msg_id           = $prev['msg_id']
                card             = $existingCard
                worktreeCreated  = $false
                branchCreated    = $false
                permitIssued     = $false
                expected_version = $meta['expected_version']
            }
        }
    }

    if ($ExpectedVersion -gt 0 -and [int]$meta['expected_version'] -ne $ExpectedVersion) {
        throw "DESK_VERSION_CONFLICT:409:expected=$ExpectedVersion;actual=$($meta['expected_version'])"
    }

    # Server/gateway strictly enforces trust_level; AI text can never elevate privileges.
    $trustLevel = switch ($AuthorKind) {
        'HUMAN'       { 'trusted_operator' }
        'AI_AGENT'    { 'untrusted_agent_output' }
        'SYSTEM_GATE' { 'trusted_operator' }
    }

    $escalationHits = if ($AuthorKind -eq 'AI_AGENT') { @(Test-DfDeskPromptEscalation -Text $Text) } else { @() }

    $seq = @($meta['messages']).Count + 1
    $seqTag = $seq.ToString('0000')
    $msgId = "M-$seqTag"
    $fileBase = switch ($AuthorKind) {
        'HUMAN'       { "${msgId}_HUMAN" }
        'AI_AGENT'    { "${msgId}_AI_v$RoundNo" }
        'SYSTEM_GATE' { "${msgId}_GATE" }
    }

    $evidenceList = [Collections.Generic.List[object]]::new()
    foreach ($er in $ExtraEvidenceRefs) {
        if ($null -ne $er) { $evidenceList.Add($er) }
    }
    if (-not [string]::IsNullOrWhiteSpace([string]$meta['head_sha'])) {
        $evidenceList.Add([ordered]@{
            kind   = 'git_commit'
            ref    = [string]$meta['head_sha']
            sha256 = [string]$meta['head_sha']
        })
    }

    $summaryRaw = ($Text -replace "`r`n", "`n").Trim()
    $summaryForOp = if ($summaryRaw.Length -gt 512) { $summaryRaw.Substring(0, 509) + '...' } else { $summaryRaw }

    $headerLines = @(
        "<!-- df.dialog.v0 msg_id=$msgId seq=$seq intent=$Intent author=$AuthorId trust_level=$trustLevel -->",
        "# ${msgId}: $Intent ($AuthorId)"
    ) -join "`n"

    $written = New-DfDeskBoundedMarkdownMessage `
        -ThreadDir $loaded.dir `
        -FileBaseName $fileBase `
        -HeaderBlock $headerLines `
        -OperatorSummary $summaryForOp `
        -BodyText $Text `
        -EvidenceRefs $evidenceList

    $nowIso = Get-DfDeskUtcIso
    $card = [ordered]@{
        schema_id            = 'dialog.v1'
        thread_id            = $ThreadId
        msg_id               = $msgId
        seq_in_thread        = $seq
        intent               = $Intent
        dispatch_mode        = $DispatchMode
        project_id           = [string]$meta['project_id']
        head_sha             = $meta['head_sha']
        parent_dispatch_id   = if ([string]::IsNullOrWhiteSpace($ParentDispatchId)) { $null } else { $ParentDispatchId }
        round_no             = $RoundNo
        blind_alias          = if ([string]::IsNullOrWhiteSpace($BlindAlias)) { $null } else { $BlindAlias }
        author               = [ordered]@{
            kind        = $AuthorKind
            agent_id    = $AuthorId
            provider_id = $ProviderId
            model_id    = $ModelId
            channel     = $Channel
        }
        trust_level          = $trustLevel
        summary_for_operator = $summaryForOp
        checks               = [ordered]@{
            status = if ($Intent -ceq 'question') { 'NOT_RUN' } else { 'UNKNOWN' }
            items  = @()
        }
        evidence_refs        = @($evidenceList)
        proposed_actions     = @()
        cost                 = [ordered]@{
            mode = 'unknown'
            usd  = $null
            rub  = $null
        }
        verified_by_df       = ($AuthorKind -cne 'AI_AGENT')
        body_sha256          = $written.bodySha256
        created_at_utc       = $nowIso
    }
    if ($null -ne $KbContext) {
        $card['kb_context'] = $KbContext
    }
    if ($Dropped.Count -gt 0) {
        $card['dropped'] = @($Dropped)
    }

    $null = Test-DfDeskDialogCardSchema -Card $card
    $cardRelPath = "$fileBase.card.json"
    Write-DfDeskJsonFile -Path (Join-Path $loaded.dir $cardRelPath) -Data $card -Depth 16

    $msgRecord = [ordered]@{
        msg_id            = $msgId
        seq_in_thread     = $seq
        intent            = $Intent
        author_kind       = $AuthorKind
        author_id         = $AuthorId
        trust_level       = $trustLevel
        channel           = $Channel
        body_rel_path     = $written.mdRelPath
        card_rel_path     = $cardRelPath
        body_sha256       = $written.bodySha256
        byte_length       = $written.byteLength
        overflowed        = $written.overflowed
        ignored_escalation = @($escalationHits)
        created_at_utc    = $nowIso
    }

    $meta['messages'] = @($meta['messages']) + @($msgRecord)
    $meta['expected_version'] = [int]$meta['expected_version'] + 1
    if (-not [string]::IsNullOrWhiteSpace($ClientMessageId)) {
        $meta['client_message_ids'][$ClientMessageId] = [ordered]@{
            msg_id         = $msgId
            payload_sha256 = $payloadHash
            card_rel_path  = $cardRelPath
        }
    }
    Save-DfDeskThreadMeta -MetaPath $loaded.metaPath -Meta $meta

    return [ordered]@{
        status             = 'recorded'
        duplicate          = $false
        statusCode         = 201
        thread_id          = $ThreadId
        msg_id             = $msgId
        seq_in_thread      = $seq
        trust_level        = $trustLevel
        ignoredEscalation  = @($escalationHits)
        worktreeCreated    = $false
        branchCreated      = $false
        permitIssued       = $false
        expected_version   = $meta['expected_version']
        body_sha256        = $written.bodySha256
        body_rel_path      = $written.mdRelPath
        card_rel_path      = $cardRelPath
        card               = $card
    }
    }

    if ($NoLock) {
        return (& $work)
    }
    return (Invoke-DfDeskWithLock -SafeDataRoot $safeRoot -LockName ("thread-$ThreadId") -ScriptBlock $work)
}

function Try-SyncDfDeskOwnerDecisionEvent {
    param(
        [Parameter(Mandatory)][string]$OwnerDecisionsPath,
        [Parameter(Mandatory)][Collections.IDictionary]$EventRecord
    )
    if ([string]::IsNullOrWhiteSpace($OwnerDecisionsPath) -or -not [IO.File]::Exists($OwnerDecisionsPath)) {
        return $false
    }
    try {
        $jRaw = Read-DfDeskJsonStrict -Path $OwnerDecisionsPath
        if ($jRaw.Contains('events') -and ($jRaw['events'] -is [array] -or $jRaw['events'] -is [Collections.IList])) {
            $opKey = [string]$EventRecord['eventId']
            $existingEvent = @($jRaw['events'] | Where-Object { [string]$_['eventId'] -ceq $opKey })
            if ($existingEvent.Count -eq 0) {
                $jRaw['events'] = @($jRaw['events']) + @($EventRecord)
                Write-DfDeskJsonFile -Path $OwnerDecisionsPath -Data $jRaw -Depth 16
            }
            return $true
        }
    } catch {
        return $false
    }
    return $false
}

function Invoke-DfDeskApprove {
    [CmdletBinding()]
    param(
        [string]$DataRoot,
        [string]$ProjectRoot,
        [Parameter(Mandatory)][string]$ThreadId,
        [Parameter(Mandatory)][string]$GateType,
        [string]$Decision = 'APPROVED',
        [Parameter(Mandatory)][string]$OperationKey,
        [Parameter(Mandatory)][string]$TargetSha256,
        [string]$MsgId,
        [string]$PermitId,
        [string]$Rationale,
        [switch]$ConfirmStep2,
        [string]$OwnerDecisionsPath
    )

    if ($GateType -cnotin $script:DeskGateTypes) { throw "DESK_INVALID_GATE_TYPE:$GateType" }
    if ($Decision -cnotin $script:DeskDecisions) { throw "DESK_INVALID_DECISION:$Decision" }
    if ([string]::IsNullOrWhiteSpace($OperationKey)) { throw 'DESK_OPERATION_KEY_REQUIRED' }
    if ($TargetSha256 -cnotmatch '^[0-9a-fA-F]{7,64}$') { throw "DESK_INVALID_TARGET_SHA256:$TargetSha256" }

    if ($GateType -ceq 'POLICY_ADMIN') {
        if (-not $ConfirmStep2) { throw 'DESK_ADMIN_2STEP_REQUIRED' }
        if ([string]::IsNullOrWhiteSpace($Rationale)) { throw 'DESK_RATIONALE_REQUIRED_FOR_ADMIN' }
    }

    $safeRoot = Resolve-DfDeskDataRoot -DataRoot $DataRoot -Create
    $null = Get-DfDeskThreadDir -SafeDataRoot $safeRoot -ThreadId $ThreadId

    return (Invoke-DfDeskWithLock -SafeDataRoot $safeRoot -LockName ("thread-$ThreadId") -ScriptBlock {
    $loaded = Read-DfDeskThreadMeta -SafeDataRoot $safeRoot -ThreadId $ThreadId
    $meta = $loaded.meta

    if (-not [string]::IsNullOrWhiteSpace($ProjectRoot)) {
        $null = Assert-DfDeskThreadProjectBinding -Meta $meta -ProjectRoot $ProjectRoot
    }

    $resolvedMsgId = if (-not [string]::IsNullOrWhiteSpace($MsgId)) {
        $MsgId
    } elseif (@($meta['messages']).Count -gt 0) {
        [string]$meta['messages'][-1]['msg_id']
    } else {
        'M-0000'
    }

    $opPayloadHash = Get-DfDeskTextSha256 "$GateType|$Decision|$TargetSha256|$resolvedMsgId|$PermitId|$Rationale"
    $opMap = $meta['operation_keys']
    if ($opMap.Contains($OperationKey)) {
        $prev = $opMap[$OperationKey]
        if ([string]$prev['payload_sha256'] -cne $opPayloadHash) {
            throw "DESK_OPERATION_KEY_CONFLICT:409:operationKey=$OperationKey"
        }
        $retrySynced = $false
        $retryStatus = 'NONE'
        if ($meta.Contains('journal_outbox') -and $meta['journal_outbox'].Contains($OperationKey)) {
            $outEntry = $meta['journal_outbox'][$OperationKey]
            $retryStatus = [string]$outEntry['status']
            if ($retryStatus -ceq 'PENDING_RETRY') {
                $targetJournal = if (-not [string]::IsNullOrWhiteSpace($OwnerDecisionsPath)) { $OwnerDecisionsPath } else { [string]$outEntry['owner_decisions_path'] }
                if (Try-SyncDfDeskOwnerDecisionEvent -OwnerDecisionsPath $targetJournal -EventRecord $outEntry['event']) {
                    $outEntry['status'] = 'SYNCED'
                    $outEntry['synced_at_utc'] = Get-DfDeskUtcIso
                    Save-DfDeskThreadMeta -MetaPath $loaded.metaPath -Meta $meta
                    $retrySynced = $true
                    $retryStatus = 'SYNCED'
                }
            } elseif ($retryStatus -ceq 'SYNCED') {
                $retrySynced = $true
            }
        }
        return [ordered]@{
            status              = 'duplicate'
            duplicate           = $true
            statusCode          = 200
            thread_id           = $ThreadId
            decision_id         = $prev['decision_id']
            gate_type           = $prev['gate_type']
            decision            = $prev['decision']
            target_sha256       = $prev['target_sha256']
            permit_id           = $prev['permit_id']
            cancel_intent       = if ($meta.Contains('cancel_intent')) { $meta['cancel_intent'] } else { $null }
            gates               = $meta['gates']
            journal_synced      = $retrySynced
            journal_sync_status = $retryStatus
        }
    }

    $decSeq = @($meta['decisions']).Count + 1
    $decId = 'DEC-' + $decSeq.ToString('0000')
    $nowIso = Get-DfDeskUtcIso

    if ($Decision -cne 'APPROVED' -and -not [string]::IsNullOrWhiteSpace($PermitId)) {
        throw 'DESK_PERMIT_FORBIDDEN_ON_NON_APPROVAL'
    }
    $effectivePermitId = if ($Decision -ceq 'APPROVED' -and $GateType -cin @('DISPATCH', 'SCOPE_EXPAND', 'G4_SPEC', 'G7_MERGE', 'G9_RELEASE', 'G10_UAT')) {
        if (-not [string]::IsNullOrWhiteSpace($PermitId)) { $PermitId } else { 'PRM-' + [guid]::NewGuid().ToString('N').Substring(0, 12) }
    } else {
        $null
    }

    $revokedPermits = [Collections.Generic.List[string]]::new()
    if ($GateType -ceq 'KILL_SWITCH') {
        foreach ($pk in @($meta['permits'].Keys)) {
            $pRec = $meta['permits'][$pk]
            if ([string]$pRec['status'] -ceq 'ISSUED') {
                $pRec['status'] = 'REVOKED'
                $pRec['revoked_at_utc'] = $nowIso
                $revokedPermits.Add($pk)
            }
        }
        $meta['cancel_intent'] = 'IMMEDIATE'
        $meta['state'] = 'REJECTED'
    } elseif ($Decision -cne 'APPROVED' -and $GateType -ceq 'DISPATCH') {
        foreach ($pk in @($meta['permits'].Keys)) {
            $pRec = $meta['permits'][$pk]
            if ([string]$pRec['status'] -ceq 'ISSUED' -and [string]$pRec['gate_type'] -ceq 'DISPATCH') {
                $pRec['status'] = 'REVOKED'
                $pRec['revoked_at_utc'] = $nowIso
                $revokedPermits.Add($pk)
            }
        }
    } elseif ($null -ne $effectivePermitId) {
        $meta['permits'][$effectivePermitId] = [ordered]@{
            permit_id      = $effectivePermitId
            gate_type      = $GateType
            target_sha256  = $TargetSha256
            status         = 'ISSUED'
            issued_at_utc  = $nowIso
        }
    }

    $decRecord = [ordered]@{
        decision_id    = $decId
        thread_id      = $ThreadId
        msg_id         = $resolvedMsgId
        gate_type      = $GateType
        decision       = $Decision
        permit_id      = $effectivePermitId
        operation_key  = $OperationKey
        target_sha256  = $TargetSha256
        rationale      = if ([string]::IsNullOrWhiteSpace($Rationale)) { $null } else { $Rationale }
        revoked_permits = @($revokedPermits)
        created_at_utc = $nowIso
    }

    $decMd = @(
        "<!-- df.dialog.v0 decision_id=$decId gate_type=$GateType decision=$Decision operation_key=$OperationKey -->",
        "# ${decId}: $GateType -> $Decision",
        '',
        '## Оператору',
        '',
        "- Gate: ``$GateType``",
        "- Decision: ``$Decision``",
        "- Target SHA: ``$TargetSha256``",
        "- Operation Key: ``$OperationKey``",
        "- Permit: ``$effectivePermitId``",
        $(if ($Rationale) { "- Rationale: $Rationale" })
    ) -join "`n"
    $decRelPath = "$decId.md"
    Write-DfDeskUtf8LfFile -Path (Join-Path $loaded.dir $decRelPath) -Content $decMd -EnsureTrailingNewline
    $decRecord['file_rel_path'] = $decRelPath

    # Strictly keep each gate independent (G4 != G7 != G9 != G10).
    $meta['gates'][$GateType] = [ordered]@{
        decision       = $Decision
        decision_id    = $decId
        target_sha256  = $TargetSha256
        permit_id      = $effectivePermitId
        operation_key  = $OperationKey
        decided_at_utc = $nowIso
    }
    $meta['decisions'] = @($meta['decisions']) + @($decRecord)
    $meta['operation_keys'][$OperationKey] = [ordered]@{
        decision_id    = $decId
        gate_type      = $GateType
        decision       = $Decision
        target_sha256  = $TargetSha256
        permit_id      = $effectivePermitId
        payload_sha256 = $opPayloadHash
    }
    $meta['expected_version'] = [int]$meta['expected_version'] + 1
    if ($GateType -eq 'G10_UAT' -and $Decision -eq 'APPROVED') {
        $meta['state'] = 'RESOLVED'
    } elseif ($Decision -eq 'REJECTED') {
        $meta['state'] = 'REJECTED'
    }
    Save-DfDeskThreadMeta -MetaPath $loaded.metaPath -Meta $meta

    $journalSynced = $false
    $journalSyncStatus = 'NOT_CONFIGURED'
    if (-not [string]::IsNullOrWhiteSpace($OwnerDecisionsPath)) {
        $journalEvent = [ordered]@{
            projectId       = [string]$meta['project_id']
            eventId         = $OperationKey
            itemId          = $GateType
            scopeVersion    = [string]$meta['spec_epoch']
            criteriaVersion = '1'
            type            = if ($Decision -eq 'APPROVED') { 'accepted' } else { 'acceptance_revoked' }
            at              = $nowIso
            evidenceId      = $decId
        }
        if (-not $meta.Contains('journal_outbox') -or $null -eq $meta['journal_outbox']) {
            $meta['journal_outbox'] = [ordered]@{}
        }
        if (Try-SyncDfDeskOwnerDecisionEvent -OwnerDecisionsPath $OwnerDecisionsPath -EventRecord $journalEvent) {
            $journalSynced = $true
            $journalSyncStatus = 'SYNCED'
            $meta['journal_outbox'][$OperationKey] = [ordered]@{
                status               = 'SYNCED'
                owner_decisions_path = $OwnerDecisionsPath
                event                = $journalEvent
                synced_at_utc        = $nowIso
            }
        } else {
            $journalSynced = $false
            $journalSyncStatus = 'PENDING_RETRY'
            $meta['journal_outbox'][$OperationKey] = [ordered]@{
                status               = 'PENDING_RETRY'
                owner_decisions_path = $OwnerDecisionsPath
                event                = $journalEvent
                created_at_utc       = $nowIso
            }
        }
        Save-DfDeskThreadMeta -MetaPath $loaded.metaPath -Meta $meta
    }

    return [ordered]@{
        status              = 'decided'
        duplicate           = $false
        statusCode          = 201
        thread_id           = $ThreadId
        decision_id         = $decId
        gate_type           = $GateType
        decision            = $Decision
        target_sha256       = $TargetSha256
        permit_id           = $effectivePermitId
        revoked_permits     = @($revokedPermits)
        cancel_intent       = if ($meta.Contains('cancel_intent')) { $meta['cancel_intent'] } else { $null }
        gates               = $meta['gates']
        journal_synced      = $journalSynced
        journal_sync_status = $journalSyncStatus
    }
    })
}

function Sync-DfDeskOwnerDecisionsOutbox {
    [CmdletBinding()]
    param(
        [string]$DataRoot,
        [Parameter(Mandatory)][string]$ThreadId,
        [string]$OwnerDecisionsPath
    )

    $safeRoot = Resolve-DfDeskDataRoot -DataRoot $DataRoot -Create
    $null = Get-DfDeskThreadDir -SafeDataRoot $safeRoot -ThreadId $ThreadId

    return (Invoke-DfDeskWithLock -SafeDataRoot $safeRoot -LockName ("thread-$ThreadId") -ScriptBlock {
        $loaded = Read-DfDeskThreadMeta -SafeDataRoot $safeRoot -ThreadId $ThreadId
        $meta = $loaded.meta
        if (-not $meta.Contains('journal_outbox') -or $null -eq $meta['journal_outbox']) {
            return [ordered]@{ status = 'ok'; thread_id = $ThreadId; flushedCount = 0; pendingCount = 0 }
        }
        $flushed = 0
        $pending = 0
        $dirty = $false
        foreach ($opKey in @($meta['journal_outbox'].Keys)) {
            $entry = $meta['journal_outbox'][$opKey]
            if ([string]$entry['status'] -ceq 'PENDING_RETRY') {
                $targetPath = if (-not [string]::IsNullOrWhiteSpace($OwnerDecisionsPath)) { $OwnerDecisionsPath } else { [string]$entry['owner_decisions_path'] }
                if (Try-SyncDfDeskOwnerDecisionEvent -OwnerDecisionsPath $targetPath -EventRecord $entry['event']) {
                    $entry['status'] = 'SYNCED'
                    $entry['synced_at_utc'] = Get-DfDeskUtcIso
                    $flushed++
                    $dirty = $true
                } else {
                    $pending++
                }
            }
        }
        if ($dirty) {
            Save-DfDeskThreadMeta -MetaPath $loaded.metaPath -Meta $meta
        }
        return [ordered]@{ status = 'ok'; thread_id = $ThreadId; flushedCount = $flushed; pendingCount = $pending }
    })
}

. (Join-Path $PSScriptRoot 'OperatorDeskDispatch.ps1')

Export-ModuleMember -Function `
    Assert-DfDeskSafeDataRoot, `
    Resolve-DfDeskDataRoot, `
    Protect-DfDeskManualRelayText, `
    Test-DfDeskRosterSchema, `
    Test-DfDeskDialogCardSchema, `
    Initialize-DfDeskDataRoot, `
    Get-DfDeskRoster, `
    Set-DfDeskRosterAgent, `
    Add-DfDeskRosterAgent, `
    Set-DfDeskLeadAgent, `
    Resolve-DfDeskTargetAgents, `
    Test-DfDeskReviewIndependence, `
    New-DfDeskThread, `
    Get-DfDeskThreadList, `
    Get-DfDeskThread, `
    Add-DfDeskMessage, `
    Invoke-DfDeskApprove, `
    Sync-DfDeskOwnerDecisionsOutbox, `
    Invoke-DfDeskKbRecall, `
    Get-DfDeskPromptCacheKey, `
    Invoke-DfDeskDispatch, `
    Invoke-DfDeskCollectResponse, `
    Invoke-DfDeskSynthesize, `
    Export-DfDeskThreadToGit, `
    Invoke-DfDeskPurge, `
    Get-DfDeskStatus
