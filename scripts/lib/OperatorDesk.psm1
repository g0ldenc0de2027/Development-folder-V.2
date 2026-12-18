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

function Get-DfDeskUtf8Bytes([string]$Text) {
    $normalized = ($Text -replace "`r`n", "`n") -replace "`r", "`n"
    return $script:DeskUtf8.GetBytes($normalized)
}

function Get-DfDeskTextSha256([string]$Text) {
    $bytes = Get-DfDeskUtf8Bytes $Text
    return [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($bytes)).ToLowerInvariant()
}

function Get-DfDeskFileSha256([string]$Path) {
    $bytes = [IO.File]::ReadAllBytes($Path)
    return [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($bytes)).ToLowerInvariant()
}

function Write-DfDeskUtf8LfFile {
    param(
        [Parameter(Mandatory)][string]$Path,
        [Parameter(Mandatory)][string]$Content,
        [switch]$EnsureTrailingNewline
    )

    $dir = Split-Path -Parent $Path
    if (-not [string]::IsNullOrWhiteSpace($dir) -and -not [IO.Directory]::Exists($dir)) {
        [void][IO.Directory]::CreateDirectory($dir)
    }

    $normalized = ($Content -replace "`r`n", "`n") -replace "`r", "`n"
    if ($EnsureTrailingNewline -and -not $normalized.EndsWith("`n", [StringComparison]::Ordinal)) {
        $normalized += "`n"
    }

    $tmp = Join-Path $dir ('.desk-tmp-' + [guid]::NewGuid().ToString('N'))
    try {
        [IO.File]::WriteAllText($tmp, $normalized, $script:DeskUtf8)
        [IO.File]::Move($tmp, $Path, $true)
    } finally {
        if ([IO.File]::Exists($tmp)) {
            [IO.File]::Delete($tmp)
        }
    }
}

function Write-DfDeskJsonFile {
    param(
        [Parameter(Mandatory)][string]$Path,
        [Parameter(Mandatory)]$Data,
        [int]$Depth = 16
    )

    $json = ($Data | ConvertTo-Json -Depth $Depth) -replace "`r`n", "`n"
    Write-DfDeskUtf8LfFile -Path $Path -Content $json -EnsureTrailingNewline
}

function Read-DfDeskJsonStrict {
    param([Parameter(Mandatory)][string]$Path)

    if (-not [IO.File]::Exists($Path)) {
        throw "DESK_JSON_NOT_FOUND:$Path"
    }
    $raw = [IO.File]::ReadAllText($Path, $script:DeskUtf8).TrimStart([char]0xFEFF)
    $opts = [Text.Json.JsonDocumentOptions]::new()
    $opts.AllowDuplicateProperties = $false
    [Text.Json.JsonDocument]::Parse($raw, $opts).Dispose()
    return (ConvertFrom-Json -InputObject $raw -AsHashtable -DateKind String)
}

function Invoke-DfDeskWithLock {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$SafeDataRoot,
        [Parameter(Mandatory)][string]$LockName,
        [Parameter(Mandatory)][scriptblock]$ScriptBlock,
        [int]$TimeoutMs = 5000
    )

    $locksDir = Join-Path $SafeDataRoot 'dialog/locks'
    if (-not [IO.Directory]::Exists($locksDir)) {
        [void][IO.Directory]::CreateDirectory($locksDir)
    }
    Assert-DfDeskPlainDirectoryChain -Path $locksDir -ErrorCodePrefix 'DESK_LOCK'

    $cleanName = ($LockName -replace '[^A-Za-z0-9_.-]', '_')
    if ([string]::IsNullOrWhiteSpace($cleanName)) {
        $cleanName = 'desk'
    }
    $lockPath = Join-Path $locksDir "$cleanName.lock"
    $sw = [Diagnostics.Stopwatch]::StartNew()
    $stream = $null
    while ($true) {
        try {
            $stream = [IO.FileStream]::new($lockPath, [IO.FileMode]::OpenOrCreate, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None)
            break
        } catch [IO.IOException] {
            if ($sw.ElapsedMilliseconds -ge $TimeoutMs) {
                throw "DESK_LOCK_TIMEOUT:$cleanName"
            }
            Start-Sleep -Milliseconds 50
        }
    }
    try {
        return (& $ScriptBlock)
    } finally {
        if ($null -ne $stream) {
            $stream.Dispose()
        }
    }
}

function Protect-DfDeskManualRelayText {
    [CmdletBinding()]
    param([string]$Text)

    if ([string]::IsNullOrEmpty($Text)) {
        return [ordered]@{
            hasSecrets         = $false
            matchedRules       = @()
            redactedSecretCount = 0
            redactedText       = $Text
        }
    }

    $rules = @(
        @{ name = 'github_pat'; regex = '\bghp_[A-Za-z0-9]{20,}\b' },
        @{ name = 'github_fine_pat'; regex = '\bgithub_pat_[A-Za-z0-9_]{20,}\b' },
        @{ name = 'sk_api_key'; regex = '\bsk-[A-Za-z0-9_-]{20,}\b' },
        @{ name = 'aws_access_key'; regex = '\bAKIA[0-9A-Z]{16}\b' },
        @{ name = 'google_api_key'; regex = '\bAIza[0-9A-Za-z_-]{35}\b' },
        @{ name = 'bearer_token'; regex = '(?i)\bBearer\s+[A-Za-z0-9._-]{20,}\b' },
        @{ name = 'private_key_block'; regex = '-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----' }
    )

    $matched = [Collections.Generic.List[string]]::new()
    $count = 0
    $redacted = $Text
    foreach ($r in $rules) {
        $m = [regex]::Matches($redacted, $r.regex)
        if ($m.Count -gt 0) {
            $matched.Add($r.name)
            $count += $m.Count
            $redacted = [regex]::Replace($redacted, $r.regex, '[REDACTED]')
        }
    }

    return [ordered]@{
        hasSecrets          = ($count -gt 0)
        matchedRules        = @($matched)
        redactedSecretCount = $count
        redactedText        = $redacted
    }
}

function Test-DfDeskIsGitContainer {
    param([Parameter(Mandatory)][string]$DirectoryPath)

    $gitMarker = Join-Path $DirectoryPath '.git'
    if (Test-Path -LiteralPath $gitMarker) {
        return $true
    }
    if ((Test-Path -LiteralPath (Join-Path $DirectoryPath 'HEAD') -PathType Leaf) -and
        (Test-Path -LiteralPath (Join-Path $DirectoryPath 'config') -PathType Leaf) -and
        (Test-Path -LiteralPath (Join-Path $DirectoryPath 'objects') -PathType Container) -and
        (Test-Path -LiteralPath (Join-Path $DirectoryPath 'refs') -PathType Container)) {
        return $true
    }
    return $false
}

function Assert-DfDeskPlainDirectoryChain {
    param(
        [Parameter(Mandatory)][string]$Path,
        [string]$ErrorCodePrefix = 'DESK_PATH'
    )

    $cursor = [IO.DirectoryInfo]::new($Path)
    while ($null -ne $cursor) {
        try {
            $item = Get-Item -LiteralPath $cursor.FullName -Force -ErrorAction Stop
            if (-not $item.PSIsContainer) {
                throw "${ErrorCodePrefix}_NOT_DIRECTORY:$($cursor.FullName)"
            }
            if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) {
                throw "${ErrorCodePrefix}_REPARSE_POINT:$($cursor.FullName)"
            }
        } catch [Management.Automation.ItemNotFoundException] {
            # Missing leaf segments are validated when ancestors exist.
        }
        $cursor = $cursor.Parent
    }
}

function Assert-DfDeskSafeDataRoot {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$DataRoot,
        [switch]$Create
    )

    if ([string]::IsNullOrWhiteSpace($DataRoot) -or $DataRoot.IndexOf([char]0) -ge 0) {
        throw 'DESK_INVALID_DATA_ROOT:empty_or_null'
    }
    $trimmedInput = $DataRoot.Trim()
    if ($trimmedInput -match '^[\\/]{2}' -or $trimmedInput -match '^\\\\[.?]\\') {
        throw 'DESK_UNSAFE_CLOUD_SYNC_OR_UNC_DATA_ROOT:unc_or_device'
    }

    $segments = $trimmedInput -split '[\\/]'
    foreach ($seg in $segments) {
        $cleanSeg = $seg.TrimEnd(' ', '.')
        if ($seg.TrimEnd() -ceq '..') {
            throw 'DESK_UNSAFE_CLOUD_SYNC_OR_UNC_DATA_ROOT:dotdot'
        }
        if ($cleanSeg -match $script:DeskCloudFolderRegex) {
            throw "DESK_UNSAFE_CLOUD_SYNC_OR_UNC_DATA_ROOT:cloud_sync:$cleanSeg"
        }
    }

    if (-not [IO.Path]::IsPathRooted($trimmedInput)) {
        throw 'DESK_INVALID_DATA_ROOT:relative_path_forbidden'
    }

    $fullPath = [IO.Path]::GetFullPath($trimmedInput).TrimEnd([char[]]@([IO.Path]::DirectorySeparatorChar, [IO.Path]::AltDirectorySeparatorChar))
    if ($fullPath -match '^[\\/]{2}') {
        throw 'DESK_UNSAFE_CLOUD_SYNC_OR_UNC_DATA_ROOT:unc_resolved'
    }

    Assert-DfDeskPlainDirectoryChain -Path $fullPath -ErrorCodePrefix 'DESK_DATA_ROOT'

    $probe = [IO.DirectoryInfo]::new($fullPath)
    while ($null -ne $probe) {
        if ([IO.Directory]::Exists($probe.FullName)) {
            if (Test-DfDeskIsGitContainer -DirectoryPath $probe.FullName) {
                throw "DESK_DATA_ROOT_INSIDE_GIT_REPO:$($probe.FullName)"
            }
        }
        $probe = $probe.Parent
    }

    $existingAncestor = $fullPath
    while (-not [IO.Directory]::Exists($existingAncestor)) {
        $parent = Split-Path -Parent $existingAncestor
        if ([string]::IsNullOrWhiteSpace($parent) -or $parent -eq $existingAncestor) { break }
        $existingAncestor = $parent
    }
    if ([IO.Directory]::Exists($existingAncestor)) {
        $gitCmd = Get-Command git -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($null -ne $gitCmd) {
            $psi = [Diagnostics.ProcessStartInfo]::new($gitCmd.Source)
            $psi.UseShellExecute = $false
            $psi.RedirectStandardOutput = $true
            $psi.RedirectStandardError = $true
            foreach ($name in @($psi.Environment.Keys)) {
                if ($name.StartsWith('GIT_', [StringComparison]::OrdinalIgnoreCase)) {
                    $null = $psi.Environment.Remove($name)
                }
            }
            foreach ($arg in @('--no-pager', '-C', $existingAncestor, 'rev-parse', '--is-inside-work-tree')) {
                $psi.ArgumentList.Add($arg)
            }
            $proc = [Diagnostics.Process]::Start($psi)
            try {
                $out = $proc.StandardOutput.ReadToEnd()
                $null = $proc.StandardError.ReadToEnd()
                if ($proc.WaitForExit(10000) -and $proc.ExitCode -eq 0 -and $out.Trim() -ceq 'true') {
                    throw "DESK_DATA_ROOT_INSIDE_GIT_REPO:$existingAncestor"
                }
            } finally {
                $proc.Dispose()
            }
        }
    }

    if ($Create) {
        foreach ($sub in @('', 'dialog', 'dialog/threads', 'dialog/archive', 'dialog/cache', 'dialog/locks')) {
            $targetDir = if ($sub) { Join-Path $fullPath $sub } else { $fullPath }
            if (-not [IO.Directory]::Exists($targetDir)) {
                [void][IO.Directory]::CreateDirectory($targetDir)
            }
        }
        Assert-DfDeskPlainDirectoryChain -Path (Join-Path $fullPath 'dialog') -ErrorCodePrefix 'DESK_DATA_ROOT'
    }

    return $fullPath
}

function Resolve-DfDeskDataRoot {
    param(
        [string]$DataRoot,
        [switch]$Create
    )

    $candidate = $DataRoot
    if ([string]::IsNullOrWhiteSpace($candidate)) {
        $candidate = [Environment]::GetEnvironmentVariable('DF_DATA_ROOT')
    }
    if ([string]::IsNullOrWhiteSpace($candidate)) {
        $localApp = [Environment]::GetFolderPath([Environment+SpecialFolder]::LocalApplicationData)
        if ([string]::IsNullOrWhiteSpace($localApp)) {
            $localApp = [IO.Path]::GetTempPath()
        }
        $candidate = Join-Path $localApp 'DevelopmentFolderV2\data'
    }
    return (Assert-DfDeskSafeDataRoot -DataRoot $candidate -Create:$Create)
}

function Get-DfDeskUtcIso([DateTimeOffset]$Instant = [DateTimeOffset]::UtcNow) {
    return $Instant.ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ', [Globalization.CultureInfo]::InvariantCulture)
}

function Get-DfDeskDefaultRosterObject {
    $nowUtc = Get-DfDeskUtcIso
    return [ordered]@{
        schema_id          = 'ai-roster.v1'
        updated_at_utc     = $nowUtc
        last_lead_agent_id = 'antigravity'
        agents             = @(
            [ordered]@{
                agent_id             = 'antigravity'
                display_name         = 'Antigravity'
                vendor_family        = 'google'
                enabled_global       = $true
                transport            = 'EXCHANGE'
                exchange_dir         = 'Antigravity'
                capabilities         = @('read', 'write', 'spec', 'audit', 'review', 'lead')
                allowed_data_classes = @('portfolio-general', 'internal', 'project-confidential')
                default_role_lens    = 'developer'
                cost_tier            = 'subscription'
                health_status        = 'online'
                max_concurrency      = 3
                timeout_sec          = 1500
            },
            [ordered]@{
                agent_id             = 'chatgpt'
                display_name         = 'Chat GPT'
                vendor_family        = 'openai'
                enabled_global       = $true
                transport            = 'EXCHANGE'
                exchange_dir         = 'Chat GPT'
                capabilities         = @('read', 'write', 'spec', 'audit', 'review', 'lead')
                allowed_data_classes = @('portfolio-general', 'internal')
                default_role_lens    = 'developer'
                cost_tier            = 'subscription'
                health_status        = 'online'
                max_concurrency      = 2
                timeout_sec          = 1500
            },
            [ordered]@{
                agent_id             = 'deepseek'
                display_name         = 'DeepSeek Harness'
                vendor_family        = 'deepseek'
                enabled_global       = $true
                transport            = 'EXCHANGE'
                exchange_dir         = 'DeepSeek Harness'
                capabilities         = @('read', 'write', 'spec', 'audit', 'review')
                allowed_data_classes = @('portfolio-general', 'internal')
                default_role_lens    = 'developer'
                cost_tier            = 'subscription'
                health_status        = 'online'
                max_concurrency      = 2
                timeout_sec          = 1500
            },
            [ordered]@{
                agent_id             = 'kimi'
                display_name         = 'Kimi'
                vendor_family        = 'moonshot'
                enabled_global       = $true
                transport            = 'EXCHANGE'
                exchange_dir         = 'Kimi'
                capabilities         = @('read', 'spec', 'audit', 'review')
                allowed_data_classes = @('portfolio-general', 'internal')
                default_role_lens    = 'manager'
                cost_tier            = 'subscription'
                health_status        = 'online'
                max_concurrency      = 2
                timeout_sec          = 1500
            },
            [ordered]@{
                agent_id             = 'qwen'
                display_name         = 'Qwen'
                vendor_family        = 'alibaba'
                enabled_global       = $true
                transport            = 'EXCHANGE'
                exchange_dir         = 'Qwen'
                capabilities         = @('read', 'write', 'spec', 'audit', 'review')
                allowed_data_classes = @('portfolio-general', 'internal')
                default_role_lens    = 'developer'
                cost_tier            = 'subscription'
                health_status        = 'online'
                max_concurrency      = 2
                timeout_sec          = 1500
            },
            [ordered]@{
                agent_id             = 'workbuddy'
                display_name         = 'WorkBuddy AI'
                vendor_family        = 'other'
                enabled_global       = $true
                transport            = 'EXCHANGE'
                exchange_dir         = 'WorkBuddy AI'
                capabilities         = @('read', 'write', 'spec', 'audit', 'review')
                allowed_data_classes = @('portfolio-general', 'internal')
                default_role_lens    = 'developer'
                cost_tier            = 'subscription'
                health_status        = 'online'
                max_concurrency      = 2
                timeout_sec          = 1500
            },
            [ordered]@{
                agent_id             = 'mimo'
                display_name         = 'Xiaomi MiMo AI'
                vendor_family        = 'xiaomi'
                enabled_global       = $true
                transport            = 'EXCHANGE'
                exchange_dir         = 'Xiaomi MiMo AI'
                capabilities         = @('read', 'write', 'spec', 'audit', 'review')
                allowed_data_classes = @('portfolio-general', 'internal')
                default_role_lens    = 'developer'
                cost_tier            = 'subscription'
                health_status        = 'online'
                max_concurrency      = 2
                timeout_sec          = 1500
            },
            [ordered]@{
                agent_id             = 'zcode'
                display_name         = 'ZCode'
                vendor_family        = 'zhipu'
                enabled_global       = $true
                transport            = 'EXCHANGE'
                exchange_dir         = 'ZCode'
                capabilities         = @('read', 'write', 'spec', 'audit', 'review')
                allowed_data_classes = @('portfolio-general', 'internal')
                default_role_lens    = 'developer'
                cost_tier            = 'subscription'
                health_status        = 'online'
                max_concurrency      = 2
                timeout_sec          = 1500
            },
            [ordered]@{
                agent_id             = 'codex_cli'
                display_name         = 'Codex CLI'
                vendor_family        = 'openai'
                enabled_global       = $false
                transport            = 'CLI'
                capabilities         = @('read', 'write', 'spec', 'audit', 'review', 'lead')
                allowed_data_classes = @('portfolio-general', 'internal', 'project-confidential')
                default_role_lens    = 'developer'
                cost_tier            = 'subscription'
                health_status        = 'offline'
                max_concurrency      = 2
                timeout_sec          = 1500
            },
            [ordered]@{
                agent_id             = 'claude_code'
                display_name         = 'Claude Code'
                vendor_family        = 'anthropic'
                enabled_global       = $false
                transport            = 'CLI'
                capabilities         = @('read', 'write', 'spec', 'audit', 'review', 'lead')
                allowed_data_classes = @('portfolio-general', 'internal', 'project-confidential')
                default_role_lens    = 'developer'
                cost_tier            = 'subscription'
                health_status        = 'offline'
                max_concurrency      = 2
                timeout_sec          = 1500
            },
            [ordered]@{
                agent_id             = 'local_manual'
                display_name         = 'External Web Relay'
                vendor_family        = 'other'
                enabled_global       = $false
                transport            = 'MANUAL'
                capabilities         = @('read', 'spec', 'audit', 'review')
                allowed_data_classes = @('portfolio-general')
                default_role_lens    = 'manager'
                cost_tier            = 'subscription'
                health_status        = 'offline'
                max_concurrency      = 1
                timeout_sec          = 1800
            }
        )
        presets            = @(
            [ordered]@{
                preset_id     = 'council_tz'
                name          = 'Совет ТЗ'
                dispatch_mode = 'council_blind'
                agent_ids     = @('antigravity', 'chatgpt', 'deepseek', 'kimi', 'qwen', 'workbuddy', 'mimo', 'zcode')
                quorum_min    = 3
            },
            [ordered]@{
                preset_id     = 'audit_team'
                name          = 'Аудит-команда'
                dispatch_mode = 'audit_duplicate'
                agent_ids     = @('antigravity', 'chatgpt', 'deepseek', 'qwen', 'zcode')
                quorum_min    = 3
            },
            [ordered]@{
                preset_id     = 'coding_tournament'
                name          = 'Кодинг'
                dispatch_mode = 'code_tournament'
                agent_ids     = @('antigravity', 'chatgpt', 'qwen', 'zcode')
                quorum_min    = 2
            },
            [ordered]@{
                preset_id     = 'lead_wave'
                name          = 'Волна с Главным'
                dispatch_mode = 'lead_worker_wave'
                agent_ids     = @('antigravity', 'chatgpt', 'qwen', 'workbuddy', 'mimo', 'zcode')
                lead_agent_id = 'antigravity'
                quorum_min    = 2
            }
        )
    }
}

function Test-DfDeskRosterSchema {
    [CmdletBinding()]
    param([Parameter(Mandatory)][Collections.IDictionary]$Roster)

    $topAllowed = @('schema_id', 'updated_at_utc', 'last_lead_agent_id', 'agents', 'presets')
    foreach ($req in $topAllowed) {
        if (-not $Roster.Contains($req)) { throw "DESK_ROSTER_SCHEMA_INVALID:missing:$req" }
    }
    foreach ($k in $Roster.Keys) {
        if ($k -cnotin $topAllowed) { throw "DESK_ROSTER_SCHEMA_INVALID:extra_key:$k" }
    }
    if ([string]$Roster['schema_id'] -cne 'ai-roster.v1') {
        throw 'DESK_ROSTER_SCHEMA_INVALID:schema_id'
    }
    $tsDummy = [DateTimeOffset]::MinValue
    if ($Roster['updated_at_utc'] -isnot [string] -or -not [DateTimeOffset]::TryParse([string]$Roster['updated_at_utc'], [ref]$tsDummy)) {
        throw 'DESK_ROSTER_SCHEMA_INVALID:updated_at_utc'
    }
    if ($null -ne $Roster['last_lead_agent_id'] -and $Roster['last_lead_agent_id'] -isnot [string]) {
        throw 'DESK_ROSTER_SCHEMA_INVALID:last_lead_agent_id'
    }

    $agents = @($Roster['agents'])
    if ($agents.Count -lt 1) { throw 'DESK_ROSTER_SCHEMA_INVALID:agents_empty' }

    $agentAllowed = @(
        'agent_id', 'display_name', 'vendor_family', 'enabled_global', 'transport',
        'capabilities', 'allowed_data_classes', 'default_role_lens', 'cost_tier',
        'health_status', 'exchange_dir', 'max_concurrency', 'timeout_sec'
    )
    $agentRequired = @(
        'agent_id', 'display_name', 'vendor_family', 'enabled_global', 'transport',
        'capabilities', 'allowed_data_classes', 'default_role_lens', 'cost_tier', 'health_status'
    )
    $seenIds = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)

    foreach ($a in $agents) {
        if ($a -isnot [Collections.IDictionary]) { throw 'DESK_ROSTER_SCHEMA_INVALID:agent_not_object' }
        foreach ($req in $agentRequired) {
            if (-not $a.Contains($req)) { throw "DESK_ROSTER_SCHEMA_INVALID:agent_missing:$req" }
        }
        foreach ($k in $a.Keys) {
            if ($k -cnotin $agentAllowed) { throw "DESK_ROSTER_SCHEMA_INVALID:agent_extra:$k" }
        }
        $aid = [string]$a['agent_id']
        if ($aid -cnotmatch '^[a-z0-9][a-z0-9_-]*$' -or -not $seenIds.Add($aid)) {
            throw "DESK_ROSTER_SCHEMA_INVALID:agent_id:$aid"
        }
        if ([string]::IsNullOrWhiteSpace([string]$a['display_name'])) {
            throw "DESK_ROSTER_SCHEMA_INVALID:display_name:$aid"
        }
        if ([string]$a['vendor_family'] -cnotin $script:DeskVendorFamilies) {
            throw "DESK_ROSTER_SCHEMA_INVALID:vendor_family:$aid"
        }
        if ($a['enabled_global'] -isnot [bool]) {
            throw "DESK_ROSTER_SCHEMA_INVALID:enabled_global:$aid"
        }
        if ([string]$a['transport'] -cnotin $script:DeskTransports) {
            throw "DESK_ROSTER_SCHEMA_INVALID:transport:$aid"
        }
        $caps = @($a['capabilities'])
        if ($caps.Count -lt 1) { throw "DESK_ROSTER_SCHEMA_INVALID:capabilities_empty:$aid" }
        foreach ($c in $caps) {
            if ([string]$c -cnotin $script:DeskCapabilities) { throw "DESK_ROSTER_SCHEMA_INVALID:capability:$c" }
        }
        $classes = @($a['allowed_data_classes'])
        if ($classes.Count -lt 1) { throw "DESK_ROSTER_SCHEMA_INVALID:allowed_data_classes_empty:$aid" }
        $classSet = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
        foreach ($dc in $classes) {
            if ([string]$dc -cnotin $script:DeskDataClasses -or -not $classSet.Add([string]$dc)) {
                throw "DESK_ROSTER_SCHEMA_INVALID:allowed_data_class:$dc"
            }
        }
        if ([string]$a['default_role_lens'] -cnotin $script:DeskRoleLenses) {
            throw "DESK_ROSTER_SCHEMA_INVALID:default_role_lens:$aid"
        }
        if ([string]$a['cost_tier'] -cnotin $script:DeskCostTiers) {
            throw "DESK_ROSTER_SCHEMA_INVALID:cost_tier:$aid"
        }
        if ([string]$a['health_status'] -cnotin $script:DeskHealthStatuses) {
            throw "DESK_ROSTER_SCHEMA_INVALID:health_status:$aid"
        }
        if ($a.Contains('exchange_dir') -and $null -ne $a['exchange_dir']) {
            if ($a['exchange_dir'] -isnot [string]) {
                throw "DESK_ROSTER_SCHEMA_INVALID:exchange_dir:$aid"
            }
            $exDir = [string]$a['exchange_dir']
            if ([string]::IsNullOrWhiteSpace($exDir) -or $exDir -match '[\\/:\0]' -or
                $exDir -ceq '.' -or $exDir -ceq '..' -or $exDir.Trim(' .') -cne $exDir) {
                throw "DESK_ROSTER_SCHEMA_INVALID:exchange_dir:$aid"
            }
        }
        if ($a.Contains('max_concurrency')) {
            $mc = [int]$a['max_concurrency']
            if ($mc -lt 1 -or $mc -gt 16) { throw "DESK_ROSTER_SCHEMA_INVALID:max_concurrency:$aid" }
        }
        if ($a.Contains('timeout_sec')) {
            $ts = [int]$a['timeout_sec']
            if ($ts -lt 10 -or $ts -gt 3600) { throw "DESK_ROSTER_SCHEMA_INVALID:timeout_sec:$aid" }
        }
    }

    $presetAllowed = @('preset_id', 'name', 'dispatch_mode', 'agent_ids', 'lead_agent_id', 'quorum_min')
    $presetRequired = @('preset_id', 'name', 'dispatch_mode', 'agent_ids')
    $seenPresets = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
    foreach ($a in @($Roster['agents'])) {
        if ([string]$a['transport'] -ceq 'EXCHANGE' -and
            (-not $a.Contains('exchange_dir') -or [string]::IsNullOrWhiteSpace([string]$a['exchange_dir']))) {
            throw "DESK_ROSTER_EXCHANGE_DIR_REQUIRED:$($a['agent_id'])"
        }
    }
    if ($Roster.Contains('last_lead_agent_id') -and $null -ne $Roster['last_lead_agent_id'] -and
        -not [string]::IsNullOrWhiteSpace([string]$Roster['last_lead_agent_id']) -and
        -not $seenIds.Contains([string]$Roster['last_lead_agent_id'])) {
        throw "DESK_ROSTER_UNKNOWN_AGENT_REF:$($Roster['last_lead_agent_id'])"
    }
    foreach ($p in @($Roster['presets'])) {
        if ($p -isnot [Collections.IDictionary]) { throw 'DESK_ROSTER_SCHEMA_INVALID:preset_not_object' }
        foreach ($req in $presetRequired) {
            if (-not $p.Contains($req)) { throw "DESK_ROSTER_SCHEMA_INVALID:preset_missing:$req" }
        }
        foreach ($k in $p.Keys) {
            if ($k -cnotin $presetAllowed) { throw "DESK_ROSTER_SCHEMA_INVALID:preset_extra:$k" }
        }
        $presetId = [string]$p['preset_id']
        if ($presetId -cnotmatch '^[a-z0-9][a-z0-9_-]*$' -or -not $seenPresets.Add($presetId)) {
            throw "DESK_ROSTER_SCHEMA_INVALID:preset_id:$presetId"
        }
        if ([string]::IsNullOrWhiteSpace([string]$p['name'])) {
            throw "DESK_ROSTER_SCHEMA_INVALID:preset_name:$presetId"
        }
        if ([string]$p['dispatch_mode'] -cnotin $script:DeskDispatchModes) {
            throw "DESK_ROSTER_SCHEMA_INVALID:preset_mode:$presetId"
        }
        foreach ($refId in @($p['agent_ids'])) {
            $refStr = [string]$refId
            if ([string]::IsNullOrWhiteSpace($refStr)) {
                throw "DESK_ROSTER_SCHEMA_INVALID:preset_agent_id:$presetId"
            }
            if (-not $seenIds.Contains($refStr)) {
                throw "DESK_ROSTER_UNKNOWN_AGENT_REF:$refStr"
            }
        }
        if ($p.Contains('lead_agent_id') -and $null -ne $p['lead_agent_id'] -and -not [string]::IsNullOrWhiteSpace([string]$p['lead_agent_id'])) {
            $leadRef = [string]$p['lead_agent_id']
            if (-not $seenIds.Contains($leadRef)) {
                throw "DESK_ROSTER_UNKNOWN_AGENT_REF:$leadRef"
            }
        }
        if ($p.Contains('quorum_min') -and [int]$p['quorum_min'] -lt 1) {
            throw "DESK_ROSTER_SCHEMA_INVALID:preset_quorum_min:$presetId"
        }
    }

    return $true
}

function Test-DfDeskDialogCardSchema {
    [CmdletBinding()]
    param([Parameter(Mandatory)][Collections.IDictionary]$Card)

    $required = @(
        'schema_id', 'thread_id', 'msg_id', 'seq_in_thread', 'intent', 'dispatch_mode',
        'project_id', 'author', 'trust_level', 'summary_for_operator', 'checks', 'evidence_refs',
        'proposed_actions', 'cost', 'verified_by_df', 'body_sha256', 'created_at_utc'
    )
    $allowed = $required + @(
        'head_sha', 'kb_context', 'parent_dispatch_id',
        'round_no', 'blind_alias', 'role_details', 'dropped'
    )
    foreach ($req in $required) {
        if (-not $Card.Contains($req)) { throw "DESK_CARD_SCHEMA_INVALID:missing:$req" }
    }
    foreach ($k in $Card.Keys) {
        if ($k -cnotin $allowed) { throw "DESK_CARD_SCHEMA_INVALID:extra:$k" }
    }
    if ([string]$Card['schema_id'] -cne 'dialog.v1') { throw 'DESK_CARD_SCHEMA_INVALID:schema_id' }
    if ([string]::IsNullOrWhiteSpace([string]$Card['thread_id'])) { throw 'DESK_CARD_SCHEMA_INVALID:thread_id' }
    if ([string]::IsNullOrWhiteSpace([string]$Card['msg_id'])) { throw 'DESK_CARD_SCHEMA_INVALID:msg_id' }
    if ([string]::IsNullOrWhiteSpace([string]$Card['project_id'])) { throw 'DESK_CARD_SCHEMA_INVALID:project_id' }
    if ([int]$Card['seq_in_thread'] -lt 1) { throw 'DESK_CARD_SCHEMA_INVALID:seq_in_thread' }
    if ([string]$Card['intent'] -cnotin $script:DeskIntents) { throw 'DESK_CARD_SCHEMA_INVALID:intent' }
    if ([string]$Card['dispatch_mode'] -cnotin $script:DeskDispatchModes) { throw 'DESK_CARD_SCHEMA_INVALID:dispatch_mode' }
    if ([string]$Card['trust_level'] -cnotin $script:DeskTrustLevels) { throw 'DESK_CARD_SCHEMA_INVALID:trust_level' }
    $sum = [string]$Card['summary_for_operator']
    if ([string]::IsNullOrEmpty($sum) -or $sum.Length -gt 4096) { throw 'DESK_CARD_SCHEMA_INVALID:summary_for_operator' }
    if ([string]$Card['body_sha256'] -cnotmatch '^[0-9a-fA-F]{64}$') { throw 'DESK_CARD_SCHEMA_INVALID:body_sha256' }
    if ($Card['verified_by_df'] -isnot [bool]) { throw 'DESK_CARD_SCHEMA_INVALID:verified_by_df' }

    $author = $Card['author']
    if ($author -isnot [Collections.IDictionary]) { throw 'DESK_CARD_SCHEMA_INVALID:author' }
    foreach ($ak in @('kind', 'agent_id', 'provider_id', 'model_id', 'channel')) {
        if (-not $author.Contains($ak) -or [string]::IsNullOrWhiteSpace([string]$author[$ak])) {
            throw "DESK_CARD_SCHEMA_INVALID:author:$ak"
        }
    }
    if ([string]$author['kind'] -cnotin @('HUMAN', 'AI_AGENT', 'SYSTEM_GATE')) { throw 'DESK_CARD_SCHEMA_INVALID:author_kind' }
    if ([string]$author['channel'] -cnotin $script:DeskChannels) { throw 'DESK_CARD_SCHEMA_INVALID:author_channel' }

    $checks = $Card['checks']
    if ($checks -isnot [Collections.IDictionary] -or [string]$checks['status'] -cnotin @('PASS', 'FAIL', 'NOT_RUN', 'UNKNOWN')) {
        throw 'DESK_CARD_SCHEMA_INVALID:checks'
    }

    $cost = $Card['cost']
    if ($cost -isnot [Collections.IDictionary] -or [string]$cost['mode'] -cnotin @('verified', 'unknown')) {
        throw 'DESK_CARD_SCHEMA_INVALID:cost'
    }

    foreach ($er in @($Card['evidence_refs'])) {
        if ($er -isnot [Collections.IDictionary]) { throw 'DESK_CARD_SCHEMA_INVALID:evidence_ref' }
        foreach ($erek in @('kind', 'ref', 'sha256')) {
            if (-not $er.Contains($erek) -or [string]::IsNullOrWhiteSpace([string]$er[$erek])) {
                throw "DESK_CARD_SCHEMA_INVALID:evidence_ref:$erek"
            }
        }
        $evKind = [string]$er['kind']
        $evSha = [string]$er['sha256']
        if ($evKind -ceq 'git_commit') {
            if ($evSha -cnotmatch '^[0-9a-fA-F]{40}$|^[0-9a-fA-F]{64}$') {
                throw 'DESK_CARD_SCHEMA_INVALID:evidence_ref:sha256'
            }
        } elseif ($evSha -cnotmatch '^[0-9a-fA-F]{64}$') {
            throw 'DESK_CARD_SCHEMA_INVALID:evidence_ref:sha256'
        }
    }
    foreach ($pa in @($Card['proposed_actions'])) {
        if ($pa -isnot [Collections.IDictionary]) { throw 'DESK_CARD_SCHEMA_INVALID:proposed_action' }
        foreach ($pak in @('action_id', 'label', 'gate_type')) {
            if (-not $pa.Contains($pak) -or [string]::IsNullOrWhiteSpace([string]$pa[$pak])) {
                throw "DESK_CARD_SCHEMA_INVALID:proposed_action:$pak"
            }
        }
        if ([string]$pa['gate_type'] -cin @('permit', 'admin_2step', 'kill_switch')) {
            if (-not $pa.Contains('target_ref') -or [string]::IsNullOrWhiteSpace([string]$pa['target_ref']) -or
                -not $pa.Contains('target_sha256') -or [string]$pa['target_sha256'] -cnotmatch '^[0-9a-fA-F]{64}$') {
                throw 'DESK_CARD_SCHEMA_INVALID:proposed_action:target_binding'
            }
        }
    }

    if ($Card.Contains('kb_context') -and $null -ne $Card['kb_context']) {
        $kc = $Card['kb_context']
        if ($kc -isnot [Collections.IDictionary]) { throw 'DESK_CARD_SCHEMA_INVALID:kb_context' }
        $kcAllowed = @('project_id', 'local_collection_id', 'shared_status', 'recalled_refs', 'capture_candidates')
        foreach ($k in $kc.Keys) {
            if ($k -cnotin $kcAllowed) { throw "DESK_CARD_SCHEMA_INVALID:kb_context_extra:$k" }
        }
        foreach ($kreq in @('project_id', 'shared_status', 'recalled_refs')) {
            if (-not $kc.Contains($kreq)) { throw "DESK_CARD_SCHEMA_INVALID:kb_context:$kreq" }
        }
        if ([string]::IsNullOrWhiteSpace([string]$kc['project_id'])) {
            throw 'DESK_CARD_SCHEMA_INVALID:kb_context_project_id'
        }
        if ([string]$kc['shared_status'] -cnotin @('AVAILABLE', 'KB_SHARED_UNAVAILABLE', 'DISABLED', 'NOT_QUERIED')) {
            throw 'DESK_CARD_SCHEMA_INVALID:kb_context_shared_status'
        }
        if ($null -eq $kc['recalled_refs']) {
            throw 'DESK_CARD_SCHEMA_INVALID:kb_context_recalled_refs'
        }
        $refAllowed = @('collection_id', 'record_id', 'scope', 'status', 'rev_sha256')
        $refRequired = @('collection_id', 'record_id', 'scope', 'status')
        foreach ($rRef in @($kc['recalled_refs'])) {
            if ($rRef -isnot [Collections.IDictionary]) { throw 'DESK_CARD_SCHEMA_INVALID:kb_recalled_ref' }
            foreach ($rk in $rRef.Keys) {
                if ($rk -cnotin $refAllowed) { throw "DESK_CARD_SCHEMA_INVALID:kb_recalled_ref_extra:$rk" }
            }
            foreach ($rreq in $refRequired) {
                if (-not $rRef.Contains($rreq) -or [string]::IsNullOrWhiteSpace([string]$rRef[$rreq])) {
                    throw "DESK_CARD_SCHEMA_INVALID:kb_recalled_ref:$rreq"
                }
            }
            if ([string]$rRef['scope'] -cnotin @('local', 'shared')) { throw 'DESK_CARD_SCHEMA_INVALID:kb_recalled_ref_scope' }
            if ([string]$rRef['status'] -cnotin @('accepted', 'reviewed', 'draft', 'stale_pin')) { throw 'DESK_CARD_SCHEMA_INVALID:kb_recalled_ref_status' }
            if ($rRef.Contains('rev_sha256') -and $null -ne $rRef['rev_sha256'] -and [string]$rRef['rev_sha256'] -cnotmatch '^([0-9a-fA-F]{7,64})?$') {
                throw 'DESK_CARD_SCHEMA_INVALID:kb_recalled_ref_sha256'
            }
        }
    }

    return $true
}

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
        [bool]$EnabledGlobal = $true,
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
            enabled_global       = $EnabledGlobal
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

function Invoke-DfDeskKbRecall {
    [CmdletBinding()]
    param(
        [string]$ProjectRoot,
        [string]$ProjectId,
        [Parameter(Mandatory)][string]$Query,
        [string]$SharedRoot,
        [bool]$IncludeShared = $true,
        [string[]]$AllowedDataClasses = @('portfolio-general', 'internal', 'project-confidential', 'restricted'),
        [int]$Limit = 10,
        [hashtable]$PinnedSharedHashes = @{},
        [string]$CallerRole = 'role:owner',
        [bool]$AllowRestricted
    )

    $effCallerRole = if ([string]::IsNullOrWhiteSpace($CallerRole)) {
        'role:owner'
    } elseif ($CallerRole.StartsWith('role:', [StringComparison]::Ordinal)) {
        $CallerRole
    } else {
        "role:$CallerRole"
    }
    $effAllowRestricted = if ($effCallerRole -cne 'role:owner') {
        $false
    } elseif ($PSBoundParameters.ContainsKey('AllowRestricted')) {
        [bool]$AllowRestricted
    } else {
        ($AllowedDataClasses -ccontains 'restricted')
    }

    $proj = Resolve-DfDeskProjectInfo -ProjectRoot $ProjectRoot -ProjectId $ProjectId
    if (-not (Get-Command Search-KbFederated -ErrorAction SilentlyContinue)) {
        Import-Module (Join-Path $PSScriptRoot 'KbIndex.psm1') -Force
    }

    $sharedStatus = if ($IncludeShared) { 'AVAILABLE' } else { 'DISABLED' }
    $rawRecords = @()
    $stalePins = [Collections.Generic.List[object]]::new()

    if ($proj.hasLocalKb) {
        if ($IncludeShared) {
            $fedArgs = @{
                ProjectRoot     = $proj.projectRoot
                Query           = $Query
                IncludeShared   = $true
                CallerProjectId = $proj.projectId
                CallerRole      = $effCallerRole
                AllowRestricted = $effAllowRestricted
                Limit           = $Limit
            }
            if (-not [string]::IsNullOrWhiteSpace($SharedRoot)) {
                $fedArgs['SharedRoot'] = $SharedRoot
            }
            try {
                $fedRes = Search-KbFederated @fedArgs
                $rawRecords = if ($fedRes.PSObject.Properties['hits']) {
                    @($fedRes.hits)
                } elseif ($fedRes.PSObject.Properties['records']) {
                    @($fedRes.records)
                } else {
                    @()
                }
                $fedHasShared = ($fedRes.PSObject.Properties['federated'] -and [bool]$fedRes.federated) -or
                                ($fedRes.PSObject.Properties['sharedRoot'] -and -not [string]::IsNullOrWhiteSpace([string]$fedRes.sharedRoot))
                if (-not $fedHasShared) {
                    $sharedStatus = 'KB_SHARED_UNAVAILABLE'
                }
            } catch {
                if ($_.Exception.Message -match 'KB_SHARED_UNAVAILABLE|KB2_') {
                    $sharedStatus = 'KB_SHARED_UNAVAILABLE'
                    $locRes = Search-KbIndex -ProjectRoot $proj.projectRoot -Query $Query -CallerProjectId $proj.projectId -CallerRole $effCallerRole -AllowRestricted:$effAllowRestricted -Limit $Limit
                    $rawRecords = @($locRes.records | ForEach-Object {
                        $_ | Add-Member -MemberType NoteProperty -Name 'origin' -Value 'local' -Force
                        $_ | Add-Member -MemberType NoteProperty -Name 'collectionId' -Value $locRes.collectionId -Force -PassThru
                    })
                } else {
                    throw
                }
            }
        } else {
            $locRes = Search-KbIndex -ProjectRoot $proj.projectRoot -Query $Query -CallerProjectId $proj.projectId -CallerRole $effCallerRole -AllowRestricted:$effAllowRestricted -Limit $Limit
            $rawRecords = @($locRes.records | ForEach-Object {
                $_ | Add-Member -MemberType NoteProperty -Name 'origin' -Value 'local' -Force
                $_ | Add-Member -MemberType NoteProperty -Name 'collectionId' -Value $locRes.collectionId -Force -PassThru
            })
        }
    } else {
        # Active project has no local KB yet: never leak records from another project's KB.
        if ($IncludeShared) {
            if (-not [string]::IsNullOrWhiteSpace($SharedRoot) -and [IO.File]::Exists((Join-Path $SharedRoot 'knowledge/catalog.json'))) {
                try {
                    $shRes = Search-KbIndex -ProjectRoot $SharedRoot -Query $Query -CallerProjectId $proj.projectId -CallerRole $effCallerRole -AllowRestricted:$effAllowRestricted -Limit $Limit
                    $rawRecords = @($shRes.records | ForEach-Object {
                        $_ | Add-Member -MemberType NoteProperty -Name 'origin' -Value 'shared' -Force
                        $_ | Add-Member -MemberType NoteProperty -Name 'collectionId' -Value $shRes.collectionId -Force -PassThru
                    })
                } catch {
                    $sharedStatus = 'KB_SHARED_UNAVAILABLE'
                }
            } else {
                $sharedStatus = 'KB_SHARED_UNAVAILABLE'
            }
        }
    }

    $kept = [Collections.Generic.List[object]]::new()
    $recalledRefs = [Collections.Generic.List[object]]::new()
    $dropped = [Collections.Generic.List[object]]::new()
    $seenSharedIds = [System.Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)

    foreach ($rec in $rawRecords) {
        $recOriginProject = if ($rec.PSObject.Properties['originProjectId'] -and $rec.originProjectId) { [string]$rec.originProjectId } else { $proj.projectId }
        $scope = if ($rec.PSObject.Properties['origin'] -and [string]$rec.origin -ceq 'shared') { 'shared' } else { 'local' }
        $classification = if ($rec.PSObject.Properties['classification'] -and $rec.classification) { [string]$rec.classification } else { 'internal' }
        $recId = [string]$rec.id
        if ($scope -ceq 'shared' -and -not [string]::IsNullOrWhiteSpace($recId)) {
            [void]$seenSharedIds.Add($recId)
        }

        # Fail-closed project isolation check for project-confidential/restricted local records.
        if ($scope -eq 'local' -and $classification -cin @('project-confidential', 'restricted') -and
            -not [string]::IsNullOrWhiteSpace($recOriginProject) -and $recOriginProject -cne $proj.projectId -and
            $recOriginProject -cne $proj.kbCollectionId) {
            $dropped.Add([ordered]@{
                item   = [string]$rec.id
                reason = 'PROJECT_ISOLATION_MISMATCH'
            })
            continue
        }

        if ($classification -cnotin $AllowedDataClasses) {
            $dropped.Add([ordered]@{
                item   = [string]$rec.id
                reason = "DATA_CLASS_NOT_ALLOWED:$classification"
            })
            continue
        }

        $revSha = if ($rec.PSObject.Properties['contentSha256'] -and $rec.contentSha256) { [string]$rec.contentSha256 } else { $null }
        $rawStatus = if ($rec.PSObject.Properties['status'] -and $rec.status) { [string]$rec.status } else { 'accepted' }
        $isStaleFlag = ($rec.PSObject.Properties['isStale'] -and [bool]$rec.isStale)
        $pinMismatch = ($PinnedSharedHashes.ContainsKey($recId) -and $null -ne $revSha -and [string]$PinnedSharedHashes[$recId] -cne $revSha)

        $refStatus = if ($scope -eq 'shared' -and ($isStaleFlag -or $pinMismatch -or $rawStatus -cin @('withdrawn', 'superseded'))) {
            $stalePins.Add([ordered]@{
                record_id = $recId
                reason    = if ($pinMismatch) { 'PINNED_SHA_CHANGED' } else { 'SHARED_ENTRY_STALE_OR_SUPERSEDED' }
                rev_sha256 = $revSha
            })
            'stale_pin'
        } elseif ($rawStatus -cin @('accepted', 'reviewed', 'draft')) {
            $rawStatus
        } else {
            'reviewed'
        }

        $colId = if ($rec.PSObject.Properties['collectionId'] -and $rec.collectionId) {
            [string]$rec.collectionId
        } elseif (-not [string]::IsNullOrWhiteSpace([string]$proj.kbCollectionId)) {
            [string]$proj.kbCollectionId
        } else {
            $proj.projectId
        }
        $snippetText = if ($rec.PSObject.Properties['snippet'] -and $rec.snippet) { [string]$rec.snippet } else { '' }
        $escalationHits = @(Test-DfDeskPromptEscalation -Text $snippetText)

        $recalledRefs.Add([ordered]@{
            collection_id = $colId
            record_id     = $recId
            scope         = $scope
            status        = $refStatus
            rev_sha256    = $revSha
        })

        $kept.Add([ordered]@{
            record_id          = $recId
            collection_id      = $colId
            scope              = $scope
            classification     = $classification
            status             = $refStatus
            rev_sha256         = $revSha
            trust_level        = 'untrusted_external'
            title              = if ($rec.PSObject.Properties['title']) { [string]$rec.title } else { $recId }
            snippet            = $snippetText
            ignored_escalation = $escalationHits
        })
    }

    # Verify all pinned shared KB hashes explicitly, even when pinned entries drop out of top-k search results.
    if ($PinnedSharedHashes -and $PinnedSharedHashes.Count -gt 0) {
        $sharedCatalogMap = @{}
        $sharedCatalogLoaded = $false
        $effSharedRoot = if (-not [string]::IsNullOrWhiteSpace($SharedRoot)) {
            $SharedRoot
        } elseif ($env:ETALON_KNOWLEDGE_BASE -and -not [string]::IsNullOrWhiteSpace($env:ETALON_KNOWLEDGE_BASE)) {
            $env:ETALON_KNOWLEDGE_BASE
        } else {
            ''
        }
        if ($IncludeShared -and -not [string]::IsNullOrWhiteSpace($effSharedRoot)) {
            $shCatPath = Join-Path $effSharedRoot 'knowledge/catalog.json'
            if ([IO.File]::Exists($shCatPath)) {
                try {
                    $shCatObj = ([IO.File]::ReadAllText($shCatPath, $script:DeskUtf8) | ConvertFrom-Json -AsHashtable)
                    foreach ($cRec in @($shCatObj['records'])) {
                        if ($null -ne $cRec -and $cRec.Contains('id')) {
                            $sharedCatalogMap[[string]$cRec['id']] = $cRec
                        }
                    }
                    $sharedCatalogLoaded = $true
                } catch {
                    $sharedCatalogLoaded = $false
                }
            }
        }
        foreach ($pinId in $PinnedSharedHashes.Keys) {
            $pinKey = [string]$pinId
            if ($seenSharedIds.Contains($pinKey)) { continue }
            $expectedSha = [string]$PinnedSharedHashes[$pinId]
            if (-not $IncludeShared -or $sharedStatus -ceq 'KB_SHARED_UNAVAILABLE' -or -not $sharedCatalogLoaded) {
                $stalePins.Add([ordered]@{
                    record_id  = $pinKey
                    reason     = 'PINNED_SHARED_UNVERIFIED'
                    rev_sha256 = $null
                })
                continue
            }
            if (-not $sharedCatalogMap.ContainsKey($pinKey)) {
                $stalePins.Add([ordered]@{
                    record_id  = $pinKey
                    reason     = 'PINNED_MISSING_OR_WITHDRAWN'
                    rev_sha256 = $null
                })
                continue
            }
            $cEntry = $sharedCatalogMap[$pinKey]
            $cStatus = if ($cEntry.Contains('status')) { [string]$cEntry['status'] } else { 'accepted' }
            $cSha = if ($cEntry.Contains('contentSha256')) { [string]$cEntry['contentSha256'] } else { $null }
            if ($cStatus -cin @('withdrawn', 'superseded')) {
                $stalePins.Add([ordered]@{
                    record_id  = $pinKey
                    reason     = 'SHARED_ENTRY_STALE_OR_SUPERSEDED'
                    rev_sha256 = $cSha
                })
            } elseif (-not [string]::IsNullOrWhiteSpace($expectedSha) -and $cSha -cne $expectedSha) {
                $stalePins.Add([ordered]@{
                    record_id  = $pinKey
                    reason     = 'PINNED_SHA_CHANGED'
                    rev_sha256 = $cSha
                })
            }
        }
    }

    $kbContext = [ordered]@{
        project_id          = $proj.projectId
        local_collection_id = $proj.kbCollectionId
        shared_status       = $sharedStatus
        recalled_refs       = @($recalledRefs)
    }

    return [ordered]@{
        project_id          = $proj.projectId
        local_collection_id = $proj.kbCollectionId
        shared_status       = $sharedStatus
        stale_kb_pin        = ($stalePins.Count -gt 0)
        stale_pins          = @($stalePins)
        trust_level         = 'untrusted_external'
        kb_context          = $kbContext
        recalled_refs       = @($recalledRefs)
        records             = @($kept)
        dropped             = @($dropped)
    }
}

function Get-DfDeskPromptCacheKey {
    param(
        [Parameter(Mandatory)][string]$ProjectId,
        [Parameter(Mandatory)][string]$Scope,
        [Parameter(Mandatory)][string]$SpecEpoch,
        [Parameter(Mandatory)][string]$ModelId
    )
    # Stable prefix without timestamps, threadId, or msgSeq (DESK-011).
    return "${ProjectId}::${Scope}::${SpecEpoch}::${ModelId}"
}

function Get-DfDeskBlindAlias([int]$Index) {
    $letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'
    if ($Index -lt $letters.Length) {
        return ('Участник ' + $letters[$Index])
    }
    return ('Участник ' + ($Index + 1))
}

function Invoke-DfDeskDispatch {
    [CmdletBinding()]
    param(
        [string]$DataRoot,
        [string]$ProjectRoot,
        [Parameter(Mandatory)][string]$ThreadId,
        [Parameter(Mandatory)][string]$Prompt,
        [string[]]$AgentIds = @(),
        [string]$PresetId,
        [switch]$AllEnabled,
        [string]$DispatchMode,
        [string]$LeadAgentId,
        [int]$QuorumMin = 0,
        [string]$ExchangeRoot,
        [string]$SharedKbRoot,
        [switch]$IncludeManualRelay,
        [switch]$AllowRedactedManualRelay,
        [hashtable]$PinnedSharedHashes = @{},
        [switch]$DryRun
    )

    if ([string]::IsNullOrWhiteSpace($Prompt)) { throw 'DESK_DISPATCH_PROMPT_REQUIRED' }
    $safeRoot = Resolve-DfDeskDataRoot -DataRoot $DataRoot -Create
    $null = Get-DfDeskThreadDir -SafeDataRoot $safeRoot -ThreadId $ThreadId

    return (Invoke-DfDeskWithLock -SafeDataRoot $safeRoot -LockName ("thread-$ThreadId") -ScriptBlock {
    $roster = Get-DfDeskRoster -DataRoot $safeRoot
    $loaded = Read-DfDeskThreadMeta -SafeDataRoot $safeRoot -ThreadId $ThreadId
    $meta = $loaded.meta

    # D02: Bind thread metadata strictly to its owning project root/id/NDA policy before any DryRun or mutation.
    $proj = Assert-DfDeskThreadProjectBinding -Meta $meta -ProjectRoot $ProjectRoot

    # D01: Fail closed immediately when KILL_SWITCH / rejection / revoked DISPATCH permit is active.
    if ([string]$meta['state'] -cin @('REJECTED', 'CANCELLED', 'CLOSED') -or
        ($meta.Contains('cancel_intent') -and [string]$meta['cancel_intent'] -ceq 'IMMEDIATE')) {
        throw "DESK_THREAD_STOPPED_BY_KILL_SWITCH:$ThreadId"
    }
    if ([string]$meta['intent'] -ceq 'task_dispatch' -and $meta['gates'].Contains('DISPATCH')) {
        $dispGate = $meta['gates']['DISPATCH']
        if ([string]$dispGate['decision'] -cne 'APPROVED') {
            throw "DESK_DISPATCH_PERMIT_REVOKED:$ThreadId"
        }
        $dispPermit = [string]$dispGate['permit_id']
        if (-not [string]::IsNullOrWhiteSpace($dispPermit) -and $meta['permits'].Contains($dispPermit) -and
            [string]$meta['permits'][$dispPermit]['status'] -cne 'ISSUED') {
            throw "DESK_DISPATCH_PERMIT_REVOKED:$dispPermit"
        }
    }

    $resolvedPreset = $null
    $effectiveMode = if (-not [string]::IsNullOrWhiteSpace($DispatchMode)) {
        $DispatchMode
    } elseif (-not [string]::IsNullOrWhiteSpace($PresetId)) {
        $presetObj = @($roster['presets'] | Where-Object { [string]$_['preset_id'] -ceq $PresetId } | Select-Object -First 1)
        if ($presetObj.Count -eq 0) { throw "DESK_PRESET_NOT_FOUND:$PresetId" }
        $resolvedPreset = $presetObj[0]
        [string]$resolvedPreset['dispatch_mode']
    } else {
        [string]$meta['dispatch_mode']
    }
    if (-not $resolvedPreset -and -not [string]::IsNullOrWhiteSpace($PresetId)) {
        $presetObj = @($roster['presets'] | Where-Object { [string]$_['preset_id'] -ceq $PresetId } | Select-Object -First 1)
        if ($presetObj.Count -gt 0) { $resolvedPreset = $presetObj[0] }
    }
    if ($effectiveMode -cnotin $script:DeskDispatchModes) { throw "DESK_INVALID_DISPATCH_MODE:$effectiveMode" }

    $resolvedTargets = Resolve-DfDeskTargetAgents -Roster $roster -AgentIds $AgentIds -PresetId $PresetId -AllEnabled:$AllEnabled
    $selectedAgents = @($resolvedTargets.selected)
    if ($selectedAgents.Count -eq 0) {
        throw 'DESK_NO_ENABLED_AGENTS'
    }

    # D04: Validate EXCHANGE transport channel requirements BEFORE dispatch/state changes.
    foreach ($ag in $selectedAgents) {
        if ([string]$ag['transport'] -ceq 'EXCHANGE') {
            if ([string]::IsNullOrWhiteSpace($ExchangeRoot)) {
                throw "DESK_EXCHANGE_ROOT_REQUIRED:$($ag['agent_id'])"
            }
            if (-not $ag.Contains('exchange_dir') -or [string]::IsNullOrWhiteSpace([string]$ag['exchange_dir'])) {
                throw "DESK_AGENT_EXCHANGE_DIR_MISSING:$($ag['agent_id'])"
            }
        }
    }

    $effectiveLead = $null
    if ($effectiveMode -ceq 'lead_worker_wave') {
        $candLead = if (-not [string]::IsNullOrWhiteSpace($LeadAgentId)) { $LeadAgentId } else { [string]$roster['last_lead_agent_id'] }
        if ([string]::IsNullOrWhiteSpace($candLead)) { throw 'DESK_LEAD_AGENT_REQUIRED' }
        $leadObj = @($roster['agents'] | Where-Object { [string]$_['agent_id'] -ceq $candLead } | Select-Object -First 1)
        if ($leadObj.Count -eq 0 -or -not [bool]$leadObj[0]['enabled_global']) {
            throw "DESK_LEAD_AGENT_DISABLED:$candLead"
        }
        $effectiveLead = $candLead
    }

    # Check strict-local-only NDA constraints (AT-13) and Manual Relay secret leakage (AT-14).
    $hasManualRelayTarget = [bool]$IncludeManualRelay
    foreach ($ag in $selectedAgents) {
        if ([string]$ag['transport'] -ceq 'MANUAL') {
            $hasManualRelayTarget = $true
        }
        if ($proj.ndaLevel -ceq 'strict-local-only' -and ([string]$ag['transport'] -ceq 'MANUAL' -or $IncludeManualRelay)) {
            throw "DESK_NDA_MANUAL_RELAY_BLOCKED:$($ag['agent_id'])"
        }
    }

    $effectivePrompt = $Prompt
    $manualRelayRedacted = $false
    $redactedSecretCount = 0
    if ($hasManualRelayTarget) {
        $scan = Protect-DfDeskManualRelayText -Text $Prompt
        if ($scan.hasSecrets) {
            if (-not $AllowRedactedManualRelay) {
                throw ("DESK_MANUAL_RELAY_SECRET_DETECTED:" + ($scan.matchedRules -join ','))
            }
            $effectivePrompt = $scan.redactedText
            $manualRelayRedacted = $true
            $redactedSecretCount = [int]$scan.redactedSecretCount
        }
    }

    $dispatchSeq = @($meta['dispatches']).Count + 1
    $dispatchId = 'DSP-' + $dispatchSeq.ToString('0000')
    $isBlind = ($effectiveMode -cin @('council_blind', 'council_debate', 'audit_duplicate', 'audit_sharded'))
    $presetQuorum = if ($resolvedPreset -and $resolvedPreset.Contains('quorum_min')) { [int]$resolvedPreset['quorum_min'] } else { 0 }
    $effectiveQuorum = if ($QuorumMin -gt 0) {
        $QuorumMin
    } elseif ($presetQuorum -gt 0) {
        $presetQuorum
    } else {
        [Math]::Max(1, [int][Math]::Ceiling($selectedAgents.Count / 2.0))
    }
    if ($effectiveQuorum -gt $selectedAgents.Count) {
        throw ("DESK_QUORUM_UNREACHABLE:" + $effectiveQuorum + "/" + $selectedAgents.Count)
    }

    $dispatchedItems = [Collections.Generic.List[object]]::new()
    $exchangeCards = [Collections.Generic.List[object]]::new()
    $allDropped = [Collections.Generic.List[object]]::new()

    if (-not [string]::IsNullOrWhiteSpace($ExchangeRoot) -and -not $DryRun) {
        if (-not [IO.Directory]::Exists($ExchangeRoot)) {
            throw "DESK_EXCHANGE_ROOT_MISSING:$ExchangeRoot"
        }
        Assert-DfDeskPlainDirectoryChain -Path $ExchangeRoot -ErrorCodePrefix 'DESK_EXCHANGE'
    }

    $kbSharedStatus = 'AVAILABLE'

    $idx = 0
    foreach ($ag in $selectedAgents) {
        $aid = [string]$ag['agent_id']
        $alias = Get-DfDeskBlindAlias -Index $idx
        $idx++

        $allowedSet = @($ag['allowed_data_classes'])
        $agentRole = if ($ag.Contains('kb_role') -and -not [string]::IsNullOrWhiteSpace([string]$ag['kb_role'])) {
            [string]$ag['kb_role']
        } elseif ($aid -ceq $effectiveLead) {
            'role:lead'
        } else {
            'role:worker'
        }
        $agentAllowRestricted = ($agentRole -ceq 'role:owner' -and ($allowedSet -ccontains 'restricted'))

        # Pre-assembly Dual-KB recall scoped to the target recipient role & data classes (F08 / A07-A08).
        $agentRecall = Invoke-DfDeskKbRecall `
            -ProjectRoot $proj.projectRoot `
            -ProjectId $proj.projectId `
            -Query $effectivePrompt `
            -SharedRoot $SharedKbRoot `
            -IncludeShared $true `
            -AllowedDataClasses $allowedSet `
            -CallerRole $agentRole `
            -AllowRestricted $agentAllowRestricted `
            -PinnedSharedHashes $PinnedSharedHashes
        if ($agentRecall.shared_status -ceq 'KB_SHARED_UNAVAILABLE') {
            $kbSharedStatus = 'KB_SHARED_UNAVAILABLE'
        }
        foreach ($d in @($agentRecall.dropped)) {
            $allDropped.Add([ordered]@{
                agent_id = $aid
                reason   = $d['reason']
            })
        }
        $agentRecords = @($agentRecall.records)
        $agentRefs = @($agentRecall.recalled_refs)

        $cacheKey = Get-DfDeskPromptCacheKey `
            -ProjectId $proj.projectId `
            -Scope $effectiveMode `
            -SpecEpoch ([string]$meta['spec_epoch']) `
            -ModelId $aid

        $safeCardId = ('DESK-' + ($ThreadId -replace '[^A-Za-z0-9]', '') + '-' + $dispatchSeq.ToString('0000') + '-' + ($aid -replace '[^A-Za-z0-9]', '')).ToUpperInvariant()

        $packet = [ordered]@{
            dispatch_id             = $dispatchId
            thread_id               = $ThreadId
            project_id              = $proj.projectId
            agent_id                = $aid
            kb_caller_role          = $agentRole
            vendor_family           = $ag['vendor_family']
            transport               = $ag['transport']
            blind_alias             = $alias
            blind_isolation         = $isBlind
            peer_responses_included = $false
            head_sha                = $proj.headSha
            prompt_cache_key        = $cacheKey
            kb_shared_status        = $agentRecall.shared_status
            kb_stale_pin            = [bool]$agentRecall.stale_kb_pin
            kb_stale_pins           = @($agentRecall.stale_pins)
            kb_dropped_count        = @($agentRecall.dropped).Count
            kb_trust_level          = 'untrusted_external'
            kb_context              = [ordered]@{
                project_id          = $proj.projectId
                local_collection_id = $proj.kbCollectionId
                shared_status       = $agentRecall.shared_status
                recalled_refs       = @($agentRefs)
            }
            kb_records              = @($agentRecords)
            manual_relay_redacted   = $manualRelayRedacted
            redacted_secret_count   = $redactedSecretCount
            exchange_card_id        = $safeCardId
            status                  = if ($DryRun) { 'prepared' } elseif ([string]$ag['transport'] -ceq 'EXCHANGE') { 'pending_publish' } else { 'dispatched' }
        }
        if ($effectiveMode -ceq 'lead_worker_wave') {
            $packet['wave_role'] = if ($aid -ceq $effectiveLead) { 'lead' } else { 'worker' }
        }

        if (-not [string]::IsNullOrWhiteSpace($ExchangeRoot) -and [string]$ag['transport'] -ceq 'EXCHANGE' -and $ag.Contains('exchange_dir')) {
            $agentRoot = Join-Path $ExchangeRoot ([string]$ag['exchange_dir'])
            $tasksDir = Join-Path $agentRoot 'tasks'
            $cardMdPath = Join-Path $tasksDir "$safeCardId.md"
            $cardShaPath = Join-Path $tasksDir "$safeCardId.sha256"

            if (-not $DryRun) {
                if (-not [IO.Directory]::Exists($tasksDir)) {
                    [void][IO.Directory]::CreateDirectory($tasksDir)
                }
                Assert-DfDeskPlainDirectoryChain -Path $tasksDir -ErrorCodePrefix 'DESK_EXCHANGE'

                $kbLines = if ($agentRecords.Count -gt 0) {
                    @($agentRecords | ForEach-Object {
                        "- [$($_['scope'])] ``$($_['record_id'])`` (trust=$($_['trust_level']), sha256=$($_['rev_sha256'])): $($_['title'])"
                    })
                } else {
                    @('- (none)')
                }

                $cardMd = @(
                    "# $safeCardId",
                    '',
                    "- **Thread:** ``$ThreadId``",
                    "- **Dispatch:** ``$dispatchId``",
                    "- **Mode:** ``$effectiveMode``",
                    "- **Project:** ``$($proj.projectId)``",
                    "- **Head SHA:** ``$($proj.headSha)``",
                    "- **Blind Isolation:** ``$isBlind``",
                    "- **KB Shared Status:** ``$($agentRecall.shared_status)``",
                    "- **Prompt Cache Key:** ``$cacheKey``",
                    '',
                    '## Prompt',
                    '',
                    $effectivePrompt.TrimEnd(),
                    '',
                    '## Grounding (untrusted_external)',
                    ''
                ) + $kbLines

                $cardText = ($cardMd -join "`n") + "`n"
                Write-DfDeskUtf8LfFile -Path $cardMdPath -Content $cardText
                $cardSha = Get-DfDeskFileSha256 -Path $cardMdPath
                Write-DfDeskUtf8LfFile -Path $cardShaPath -Content "$cardSha  $safeCardId.md" -EnsureTrailingNewline
                if (-not [IO.File]::Exists($cardMdPath) -or -not [IO.File]::Exists($cardShaPath)) {
                    throw "DESK_EXCHANGE_DELIVERY_UNVERIFIED:$safeCardId"
                }

                $packet['exchange_task_path'] = $cardMdPath
                $packet['exchange_sha256'] = $cardSha
                $packet['status'] = 'published'
                $packet['delivery_receipt'] = [ordered]@{
                    card_id     = $safeCardId
                    task_path   = $cardMdPath
                    sha256_path = $cardShaPath
                    sha256      = $cardSha
                }
                $exchangeCards.Add([ordered]@{
                    agent_id    = $aid
                    card_id     = $safeCardId
                    task_path   = $cardMdPath
                    sha256_path = $cardShaPath
                    sha256      = $cardSha
                })
            }
        }

        $dispatchedItems.Add($packet)
    }

    $dispatchManifest = [ordered]@{
        dispatch_id       = $dispatchId
        thread_id         = $ThreadId
        dispatch_mode     = $effectiveMode
        lead_agent_id     = $effectiveLead
        quorum_min        = $effectiveQuorum
        expected_count    = $dispatchedItems.Count
        blind_isolation   = $isBlind
        head_sha          = $proj.headSha
        kb_shared_status  = $kbSharedStatus
        excluded_disabled = @($resolvedTargets.excludedDisabled)
        targets           = @($dispatchedItems)
        dropped           = @($allDropped)
        responses         = @()
        synthesized       = $false
        created_at_utc    = Get-DfDeskUtcIso
    }

    if (-not $DryRun) {
        $manifestPath = Join-Path $loaded.dir ("dispatches/$dispatchId.json")
        Write-DfDeskJsonFile -Path $manifestPath -Data $dispatchManifest -Depth 20
        $meta['dispatch_mode'] = $effectiveMode
        $meta['lead_agent_id'] = $effectiveLead
        $meta['target_agents'] = @($dispatchedItems | ForEach-Object { $_['agent_id'] })
        $meta['state'] = 'DISPATCHED'
        $meta['dispatches'] = @($meta['dispatches']) + @([ordered]@{
            dispatch_id    = $dispatchId
            dispatch_mode  = $effectiveMode
            expected_count = $dispatchedItems.Count
            quorum_min     = $effectiveQuorum
            created_at_utc = $dispatchManifest['created_at_utc']
        })
        $meta['expected_version'] = [int]$meta['expected_version'] + 1
        Save-DfDeskThreadMeta -MetaPath $loaded.metaPath -Meta $meta
    }

    return [ordered]@{
        status                = if ($DryRun) { 'dry_run' } else { 'dispatched' }
        dispatch_id           = $dispatchId
        thread_id             = $ThreadId
        dispatch_mode         = $effectiveMode
        lead_agent_id         = $effectiveLead
        quorum_min            = $effectiveQuorum
        blind_isolation       = $isBlind
        kb_shared_status      = $kbSharedStatus
        manual_relay_redacted = $manualRelayRedacted
        redacted_secret_count = $redactedSecretCount
        excluded_disabled     = @($resolvedTargets.excludedDisabled)
        targets               = @($dispatchedItems)
        exchange_cards        = @($exchangeCards)
        dropped               = @($allDropped)
    }
    })
}

function Invoke-DfDeskCollectResponse {
    [CmdletBinding()]
    param(
        [string]$DataRoot,
        [Parameter(Mandatory)][string]$ThreadId,
        [Parameter(Mandatory)][string]$AgentId,
        [string]$DispatchId,
        [string]$ExchangeRoot,
        [string]$ResponseText,
        [string]$ResponsePath,
        [string]$ExpectedSha256
    )

    $safeRoot = Resolve-DfDeskDataRoot -DataRoot $DataRoot -Create
    $null = Get-DfDeskThreadDir -SafeDataRoot $safeRoot -ThreadId $ThreadId

    return (Invoke-DfDeskWithLock -SafeDataRoot $safeRoot -LockName ("thread-$ThreadId") -ScriptBlock {
    $roster = Get-DfDeskRoster -DataRoot $safeRoot
    $loaded = Read-DfDeskThreadMeta -SafeDataRoot $safeRoot -ThreadId $ThreadId
    $meta = $loaded.meta

    $agent = @($roster['agents'] | Where-Object { [string]$_['agent_id'] -ceq $AgentId } | Select-Object -First 1)
    if ($agent.Count -eq 0) { throw "DESK_ROSTER_AGENT_NOT_FOUND:$AgentId" }
    if (-not [bool]$agent[0]['enabled_global']) { throw "DESK_AGENT_DISABLED:$AgentId" }

    $targetDispatchId = if (-not [string]::IsNullOrWhiteSpace($DispatchId)) {
        $DispatchId
    } elseif (@($meta['dispatches']).Count -gt 0) {
        [string]$meta['dispatches'][-1]['dispatch_id']
    } else {
        throw "DESK_NO_DISPATCH_FOUND:$ThreadId"
    }

    $manifestPath = Join-Path $loaded.dir ("dispatches/$targetDispatchId.json")
    if (-not [IO.File]::Exists($manifestPath)) { throw "DESK_DISPATCH_NOT_FOUND:$targetDispatchId" }
    $manifest = Read-DfDeskJsonStrict -Path $manifestPath

    $targetEntry = @($manifest['targets'] | Where-Object { [string]$_['agent_id'] -ceq $AgentId } | Select-Object -First 1)
    if ($targetEntry.Count -eq 0) { throw "DESK_AGENT_NOT_IN_DISPATCH:$AgentId" }
    $target = $targetEntry[0]

    $body = $ResponseText
    $verifiedSha = $null
    $hashVerified = $false
    if ([string]::IsNullOrWhiteSpace($body) -and -not [string]::IsNullOrWhiteSpace($ResponsePath)) {
        $respFull = [IO.Path]::GetFullPath($ResponsePath)
        Assert-DfDeskPlainDirectoryChain -Path (Split-Path -Parent $respFull) -ErrorCodePrefix 'DESK_RESPONSE'
        if (-not [IO.File]::Exists($respFull)) { throw "DESK_RESPONSE_FILE_NOT_FOUND:$ResponsePath" }
        $rawBytes = [IO.File]::ReadAllBytes($respFull)
        $verifiedSha = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($rawBytes)).ToLowerInvariant()
        $body = $script:DeskUtf8.GetString($rawBytes)
    } elseif ([string]::IsNullOrWhiteSpace($body) -and -not [string]::IsNullOrWhiteSpace($ExchangeRoot)) {
        Assert-DfDeskPlainDirectoryChain -Path $ExchangeRoot -ErrorCodePrefix 'DESK_EXCHANGE'
        $cardId = [string]$target['exchange_card_id']
        $reportPath = Join-Path (Join-Path $ExchangeRoot ([string]$agent[0]['exchange_dir'])) "reports/$cardId.md"
        if (-not [IO.File]::Exists($reportPath)) { throw "DESK_EXCHANGE_REPORT_NOT_READY:$reportPath" }
        Assert-DfDeskPlainDirectoryChain -Path (Split-Path -Parent $reportPath) -ErrorCodePrefix 'DESK_EXCHANGE'
        $rawBytes = [IO.File]::ReadAllBytes($reportPath)
        $verifiedSha = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($rawBytes)).ToLowerInvariant()
        $shaFile = Join-Path (Join-Path $ExchangeRoot ([string]$agent[0]['exchange_dir'])) "reports/$cardId.sha256"
        if ([IO.File]::Exists($shaFile)) {
            $declaredSha = ([IO.File]::ReadAllText($shaFile, $script:DeskUtf8).Trim() -split '\s+')[0].ToLowerInvariant()
            if ($declaredSha -cne $verifiedSha) {
                throw "DESK_EXCHANGE_REPORT_SHA256_MISMATCH:$cardId"
            }
            $hashVerified = $true
        }
        $body = $script:DeskUtf8.GetString($rawBytes)
    } elseif (-not [string]::IsNullOrWhiteSpace($body)) {
        $verifiedSha = Get-DfDeskTextSha256 $body
    }
    if ([string]::IsNullOrWhiteSpace($body)) { throw 'DESK_RESPONSE_TEXT_REQUIRED' }
    if (-not [string]::IsNullOrWhiteSpace($ExpectedSha256)) {
        $expNormalized = $ExpectedSha256.Trim().ToLowerInvariant()
        if ($verifiedSha -cne $expNormalized) {
            throw "DESK_RESPONSE_SHA256_MISMATCH:$AgentId"
        }
        $hashVerified = $true
    }
    $sourceVerification = if ($hashVerified) { 'verified_sha256' } else { 'unverified_source' }

    $rawBodySha = Get-DfDeskTextSha256 $body
    $existingResp = @($manifest['responses'] | Where-Object { [string]$_['agent_id'] -ceq $AgentId } | Select-Object -First 1)
    if ($existingResp.Count -gt 0) {
        $prevResp = $existingResp[0]
        $prevSha = if ($prevResp.Contains('raw_body_sha256')) { [string]$prevResp['raw_body_sha256'] } else { '' }
        if ($prevSha -ceq $rawBodySha) {
            return [ordered]@{
                status        = 'duplicate'
                duplicate     = $true
                dispatch_id   = $targetDispatchId
                thread_id     = $ThreadId
                agent_id      = $AgentId
                blind_alias   = $target['blind_alias']
                msg_id        = $prevResp['msg_id']
                late_addendum = [bool]$prevResp['late_addendum']
            }
        }
        throw "DESK_DUPLICATE_AGENT_RESPONSE:409:$AgentId"
    }

    $recorded = Add-DfDeskMessage `
        -DataRoot $safeRoot `
        -ThreadId $ThreadId `
        -Text $body `
        -Intent ([string]$meta['intent']) `
        -AuthorKind 'AI_AGENT' `
        -AuthorId $AgentId `
        -ProviderId ([string]$agent[0]['vendor_family']) `
        -ModelId $AgentId `
        -Channel $(if ([string]$agent[0]['transport'] -ceq 'MANUAL') { 'MANUAL_RELAY' } else { 'CLI' }) `
        -DispatchMode ([string]$manifest['dispatch_mode']) `
        -ParentDispatchId $targetDispatchId `
        -RoundNo 1 `
        -BlindAlias ([string]$target['blind_alias']) `
        -NoLock

    $respEntry = [ordered]@{
        agent_id            = $AgentId
        blind_alias         = $target['blind_alias']
        msg_id              = $recorded.msg_id
        body_sha256         = $recorded.body_sha256
        raw_body_sha256     = $rawBodySha
        content_sha256      = $verifiedSha
        hash_verified       = $hashVerified
        source_verification = $sourceVerification
        late_addendum       = [bool]$manifest['synthesized']
        collected_utc       = Get-DfDeskUtcIso
    }
    $manifest['responses'] = @($manifest['responses']) + @($respEntry)
    Write-DfDeskJsonFile -Path $manifestPath -Data $manifest -Depth 20

    return [ordered]@{
        status              = 'collected'
        duplicate           = $false
        dispatch_id         = $targetDispatchId
        thread_id           = $ThreadId
        agent_id            = $AgentId
        blind_alias         = $target['blind_alias']
        msg_id              = $recorded.msg_id
        content_sha256      = $verifiedSha
        hash_verified       = $hashVerified
        source_verification = $sourceVerification
        late_addendum       = [bool]$manifest['synthesized']
    }
    })
}

function Invoke-DfDeskSynthesize {
    [CmdletBinding()]
    param(
        [string]$DataRoot,
        [Parameter(Mandatory)][string]$ThreadId,
        [string]$DispatchId,
        [int]$QuorumMin = 0,
        [switch]$ForceQuorum
    )

    $safeRoot = Resolve-DfDeskDataRoot -DataRoot $DataRoot -Create
    $null = Get-DfDeskThreadDir -SafeDataRoot $safeRoot -ThreadId $ThreadId

    return (Invoke-DfDeskWithLock -SafeDataRoot $safeRoot -LockName ("thread-$ThreadId") -ScriptBlock {
    $loaded = Read-DfDeskThreadMeta -SafeDataRoot $safeRoot -ThreadId $ThreadId
    $meta = $loaded.meta

    $targetDispatchId = if (-not [string]::IsNullOrWhiteSpace($DispatchId)) {
        $DispatchId
    } elseif (@($meta['dispatches']).Count -gt 0) {
        [string]$meta['dispatches'][-1]['dispatch_id']
    } else {
        throw "DESK_NO_DISPATCH_FOUND:$ThreadId"
    }

    $manifestPath = Join-Path $loaded.dir ("dispatches/$targetDispatchId.json")
    $manifest = Read-DfDeskJsonStrict -Path $manifestPath
    $rawResponses = @($manifest['responses'])
    $uniqueMap = [ordered]@{}
    foreach ($r in $rawResponses) {
        $rAid = [string]$r['agent_id']
        if (-not $uniqueMap.Contains($rAid)) {
            $uniqueMap[$rAid] = $r
        }
    }
    $responses = @($uniqueMap.Values)
    $expectedCount = [int]$manifest['expected_count']
    $effectiveQuorum = if ($QuorumMin -gt 0) { $QuorumMin } else { [int]$manifest['quorum_min'] }

    if ($responses.Count -eq 0) {
        throw "DESK_SYNTHESIS_NO_RESPONSES:$targetDispatchId"
    }
    if ($responses.Count -lt $effectiveQuorum -and -not $ForceQuorum) {
        throw "DESK_QUORUM_NOT_MET:$($responses.Count)/$effectiveQuorum"
    }

    $respondedIds = @($responses | ForEach-Object { [string]$_['agent_id'] })
    $pendingAliases = [Collections.Generic.List[string]]::new()
    foreach ($t in @($manifest['targets'])) {
        if ([string]$t['agent_id'] -cnotin $respondedIds) {
            $pendingAliases.Add([string]$t['blind_alias'])
        }
    }

    $anonymizedLines = [Collections.Generic.List[string]]::new()
    $unverifiedAliases = [Collections.Generic.List[string]]::new()
    $lateAliases = [Collections.Generic.List[string]]::new()
    $approveAliases = [Collections.Generic.List[string]]::new()
    $rejectAliases = [Collections.Generic.List[string]]::new()
    $objections = [Collections.Generic.List[string]]::new()

    foreach ($r in $responses) {
        $alias = [string]$r['blind_alias']
        $srcVer = if ($r.Contains('source_verification')) { [string]$r['source_verification'] } else { 'unverified_source' }
        if ($srcVer -cne 'verified_sha256' -or -not ($r.Contains('hash_verified') -and [bool]$r['hash_verified'])) {
            $unverifiedAliases.Add($alias)
        }
        if ($r.Contains('late_addendum') -and [bool]$r['late_addendum']) {
            $lateAliases.Add($alias)
        }

        $msgEntry = @($meta['messages'] | Where-Object { [string]$_['msg_id'] -ceq [string]$r['msg_id'] } | Select-Object -First 1)
        $fullBodyText = ''
        $snippet = 'response recorded'
        if ($msgEntry.Count -gt 0) {
            if ($msgEntry[0].Contains('body_rel_path')) {
                $bPath = Join-Path $loaded.dir ([string]$msgEntry[0]['body_rel_path'])
                if ([IO.File]::Exists($bPath)) {
                    $fullBodyText = [IO.File]::ReadAllText($bPath, $script:DeskUtf8)
                }
            }
            $cardObj = Read-DfDeskJsonStrict -Path (Join-Path $loaded.dir ([string]$msgEntry[0]['card_rel_path']))
            $snippet = [string]$cardObj['summary_for_operator']
        }
        $inspectText = if (-not [string]::IsNullOrWhiteSpace($fullBodyText)) { $fullBodyText } else { $snippet }
        $tailText = if ($inspectText.Length -gt 800) { $inspectText.Substring($inspectText.Length - 800) } else { $inspectText }
        $verdictTag = 'NEUTRAL'
        if ($inspectText -match '(?im)\bVERDICT\s*:\s*(APPROVE|REJECT|BLOCK|CHANGES_REQUESTED)\b') {
            $rawV = $Matches[1].ToUpperInvariant()
            $verdictTag = if ($rawV -ceq 'APPROVE') { 'APPROVE' } else { 'REJECT' }
        } elseif ($tailText -match '(?im)\b(?:REJECT|BLOCK|ОТКЛОНИТЬ|БЛОКИРОВАТЬ|ЗАПРЕТИТЬ)\b') {
            $verdictTag = 'REJECT'
        } elseif ($tailText -match '(?im)\b(?:APPROVE|ОДОБРИТЬ|ПРИНЯТЬ)\b') {
            $verdictTag = 'APPROVE'
        }
        if ($verdictTag -ceq 'APPROVE') { $approveAliases.Add($alias) }
        elseif ($verdictTag -ceq 'REJECT') {
            $rejectAliases.Add($alias)
            $objections.Add("${alias} ($srcVer): conclusion=$verdictTag")
        }

        $provenanceTag = if ($srcVer -ceq 'verified_sha256') { 'verified' } else { 'unverified_source' }
        $anonymizedLines.Add("- **${alias} [$provenanceTag, $verdictTag]:** $snippet")
    }

    $divergenceDetected = ($approveAliases.Count -gt 0 -and $rejectAliases.Count -gt 0)
    $objectionSection = if ($divergenceDetected -or $unverifiedAliases.Count -gt 0 -or $lateAliases.Count -gt 0) {
        $obLines = [Collections.Generic.List[string]]::new()
        $obLines.Add("divergence_detected=$divergenceDetected; unverified=$($unverifiedAliases -join ', '); late=$($lateAliases -join ', ')")
        foreach ($ob in $objections) { $obLines.Add("- $ob") }
        $obLines -join "`n"
    } else {
        '- (none)'
    }

    $pendingSection = if ($pendingAliases.Count -gt 0) {
        ($pendingAliases | ForEach-Object { "- $_ (pending / timeout)" }) -join "`n"
    } else {
        '- (none)'
    }

    $synthText = @(
        "Синтез по кворуму $($responses.Count)/$expectedCount (dispatch $targetDispatchId).",
        '',
        '### Консенсус и позиции (обезличено)',
        '',
        ($anonymizedLines -join "`n"),
        '',
        '### Расхождения и возражения',
        '',
        $objectionSection,
        '',
        '### Опоздавшие / Ожидаются',
        '',
        $pendingSection
    ) -join "`n"

    $synthMsg = Add-DfDeskMessage `
        -DataRoot $safeRoot `
        -ThreadId $ThreadId `
        -Text $synthText `
        -Intent ([string]$meta['intent']) `
        -AuthorKind 'SYSTEM_GATE' `
        -AuthorId 'desk_synthesizer' `
        -ProviderId 'df-studio' `
        -ModelId 'quorum-synthesizer' `
        -Channel 'SYSTEM' `
        -DispatchMode ([string]$manifest['dispatch_mode']) `
        -ParentDispatchId $targetDispatchId `
        -RoundNo 2 `
        -NoLock

    $manifest['synthesized'] = $true
    $manifest['synthesis_msg_id'] = $synthMsg.msg_id
    Write-DfDeskJsonFile -Path $manifestPath -Data $manifest -Depth 20

    $reloaded = Read-DfDeskThreadMeta -SafeDataRoot $safeRoot -ThreadId $ThreadId
    $reloaded.meta['state'] = 'AWAITING_HUMAN'
    Save-DfDeskThreadMeta -MetaPath $reloaded.metaPath -Meta $reloaded.meta

    return [ordered]@{
        status              = 'synthesized'
        thread_id           = $ThreadId
        dispatch_id         = $targetDispatchId
        msg_id              = $synthMsg.msg_id
        responded_count     = $responses.Count
        expected_count      = $expectedCount
        quorum_min          = $effectiveQuorum
        quorum_label        = "$($responses.Count)/$expectedCount"
        pending_aliases     = @($pendingAliases)
        divergence_detected = $divergenceDetected
        unverified_aliases  = @($unverifiedAliases)
        late_aliases        = @($lateAliases)
        objections          = @($objections)
        anonymized          = $true
    }
    })
}

function Export-DfDeskThreadToGit {
    [CmdletBinding()]
    param(
        [string]$DataRoot,
        [string]$ProjectRoot,
        [Parameter(Mandatory)][string]$ThreadId,
        [string]$TaskId,
        [string]$OutPath,
        [switch]$DryRun
    )

    $safeRoot = Resolve-DfDeskDataRoot -DataRoot $DataRoot -Create
    $loaded = Read-DfDeskThreadMeta -SafeDataRoot $safeRoot -ThreadId $ThreadId
    $meta = $loaded.meta
    # D02: Verify thread belongs to requested ProjectRoot / matching .etalon.json projectId
    $proj = Assert-DfDeskThreadProjectBinding -Meta $meta -ProjectRoot $ProjectRoot

    $effectiveTaskId = if (-not [string]::IsNullOrWhiteSpace($TaskId)) {
        $TaskId
    } elseif (-not [string]::IsNullOrWhiteSpace([string]$meta['task_id'])) {
        [string]$meta['task_id']
    } else {
        throw 'DESK_EXPORT_TASK_ID_REQUIRED'
    }
    if ($effectiveTaskId -cnotmatch '^T-[0-9]{3,}$') {
        throw "DESK_INVALID_TASK_ID:$effectiveTaskId"
    }

    $destPath = if (-not [string]::IsNullOrWhiteSpace($OutPath)) {
        $fullOut = [IO.Path]::GetFullPath($OutPath)
        $projNorm = $proj.projectRoot.TrimEnd([IO.Path]::DirectorySeparatorChar) + [IO.Path]::DirectorySeparatorChar
        if (-not $fullOut.StartsWith($projNorm, [StringComparison]::OrdinalIgnoreCase)) {
            throw "DESK_EXPORT_PATH_OUTSIDE_PROJECT:$OutPath"
        }
        $fullOut
    } else {
        Join-Path $proj.projectRoot ("tasks/$effectiveTaskId-dialog.md")
    }
    Assert-DfDeskPlainDirectoryChain -Path (Split-Path -Parent ([IO.Path]::GetFullPath($destPath))) -ErrorCodePrefix 'DESK_EXPORT'

    # D05 / 6A rule: export ONLY approved synthesis (live SHA-256 verified against allowlisted APPROVED gates), never unapproved synthesis or KILL_SWITCH/REJECTED.
    $exportableGates = @('G4_SPEC', 'G7_MERGE', 'G9_RELEASE', 'G10_UAT')
    $approvedDecisions = @($meta['decisions'] | Where-Object {
        [string]$_['gate_type'] -cin $exportableGates -and [string]$_['decision'] -ceq 'APPROVED'
    })
    $approvedShas = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    foreach ($ad in $approvedDecisions) {
        if (-not [string]::IsNullOrWhiteSpace([string]$ad['target_sha256'])) {
            $null = $approvedShas.Add([string]$ad['target_sha256'])
        }
    }

    $synthSummaries = [Collections.Generic.List[string]]::new()
    foreach ($m in @($meta['messages'])) {
        if ([string]$m['author_kind'] -ceq 'SYSTEM_GATE') {
            $bodyAbs = if ($m.Contains('body_rel_path')) { Join-Path $loaded.dir ([string]$m['body_rel_path']) } else { '' }
            $fullSynthBody = ''
            if (-not [string]::IsNullOrWhiteSpace($bodyAbs) -and [IO.File]::Exists($bodyAbs)) {
                $rawMdBytes = [IO.File]::ReadAllBytes($bodyAbs)
                $liveFileSha = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($rawMdBytes)).ToLowerInvariant()
                if ($m.Contains('body_sha256') -and -not [string]::IsNullOrWhiteSpace([string]$m['body_sha256']) -and $liveFileSha -cne [string]$m['body_sha256']) {
                    throw "DESK_EXPORT_SYNTHESIS_TAMPERED:$($m['msg_id'])"
                }
                $rawMd = ($script:DeskUtf8.GetString($rawMdBytes) -replace "`r`n", "`n")
                if ($rawMd -match '(?s)\n## Содержание\n+(.*)$') {
                    $fullSynthBody = $matches[1].Trim()
                }
            }
            $card = Read-DfDeskJsonStrict -Path (Join-Path $loaded.dir ([string]$m['card_rel_path']))
            $cardBodySha = [string]$card['body_sha256']
            if ($m.Contains('body_sha256') -and $cardBodySha -cne [string]$m['body_sha256']) {
                throw "DESK_EXPORT_SYNTHESIS_TAMPERED:$($m['msg_id'])"
            }
            if ([string]::IsNullOrWhiteSpace($fullSynthBody)) {
                $fullSynthBody = [string]$card['summary_for_operator']
            }
            $liveContentSha = Get-DfDeskTextSha256 ($fullSynthBody + "`n")
            if (-not ($approvedShas.Contains($cardBodySha) -or $approvedShas.Contains($liveContentSha))) {
                continue
            }
            $synthSummaries.Add("### $($m['msg_id'])`n`n$fullSynthBody")
        }
    }
    if ($synthSummaries.Count -eq 0 -or $approvedDecisions.Count -eq 0) {
        throw "DESK_EXPORT_REQUIRES_APPROVED_SYNTHESIS:$ThreadId"
    }

    $decisionLines = [Collections.Generic.List[string]]::new()
    foreach ($d in $approvedDecisions) {
        $decisionLines.Add("- **$($d['decision_id'])** | gate=``$($d['gate_type'])`` | decision=``$($d['decision'])`` | sha=``$($d['target_sha256'])`` | op=``$($d['operation_key'])`` | permit=``$($d['permit_id'])``")
    }

    $md = @(
        "# $effectiveTaskId — Итоги диалога DF Studio Desk",
        '',
        "- **Thread ID:** ``$ThreadId``",
        "- **Project ID:** ``$($meta['project_id'])``",
        "- **Intent / Mode:** ``$($meta['intent'])`` / ``$($meta['dispatch_mode'])``",
        "- **Head SHA:** ``$($meta['head_sha'])``",
        "- **Export Policy:** ``6A (final synthesis & gate decisions only; raw turns excluded)``",
        '',
        '## Утверждённый синтез и итоги',
        '',
        ($synthSummaries -join "`n"),
        '',
        '## Решения владельца (Gates)',
        '',
        ($decisionLines -join "`n")
    ) -join "`n"

    if (-not $DryRun) {
        Write-DfDeskUtf8LfFile -Path $destPath -Content $md -EnsureTrailingNewline
    }

    return [ordered]@{
        status   = if ($DryRun) { 'dry_run' } else { 'exported' }
        outPath  = $destPath
        threadId = $ThreadId
        taskId   = $effectiveTaskId
        sha256   = Get-DfDeskTextSha256 ($md + "`n")
    }
}

function Invoke-DfDeskPurge {
    [CmdletBinding()]
    param(
        [string]$DataRoot,
        [ValidateSet('manual', 'auto')][string]$Mode = 'manual',
        [int]$TtlDays = $script:DeskDefaultTtlDays,
        [string]$AsOfUtc,
        [string]$ThreadId,
        [string]$IndexDbPath,
        [switch]$Archive,
        [switch]$DryRun
    )

    if ($TtlDays -lt 0 -or $TtlDays -gt 3650) { throw "DESK_INVALID_TTL_DAYS:$TtlDays" }
    if (-not [string]::IsNullOrWhiteSpace($ThreadId) -and $Mode -cne 'manual') {
        throw 'DESK_PURGE_THREAD_ID_REQUIRES_MANUAL_MODE'
    }

    $safeRoot = Resolve-DfDeskDataRoot -DataRoot $DataRoot -Create
    $now = if ([string]::IsNullOrWhiteSpace($AsOfUtc)) {
        [DateTimeOffset]::UtcNow
    } else {
        $parsedDt = [DateTimeOffset]::MinValue
        if (-not [DateTimeOffset]::TryParse($AsOfUtc, [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::AssumeUniversal, [ref]$parsedDt)) {
            throw "DESK_INVALID_AS_OF_UTC:$AsOfUtc"
        }
        $parsedDt.ToUniversalTime()
    }

    return (Invoke-DfDeskWithLock -SafeDataRoot $safeRoot -LockName 'purge' -ScriptBlock {
    $threadsRoot = Join-Path $safeRoot 'dialog/threads'
    $archiveRoot = Join-Path $safeRoot 'dialog/archive'
    $cacheRoot = Join-Path $safeRoot 'dialog/cache'

    $purgedIds = [Collections.Generic.List[string]]::new()
    $archivedPaths = [Collections.Generic.List[string]]::new()
    $removedSidecars = [Collections.Generic.List[string]]::new()
    $stagedMoves = [Collections.Generic.List[hashtable]]::new()
    $pendingPurgeRoot = $null
    $sqliteRowsRemoved = 0

    if ([IO.Directory]::Exists($threadsRoot)) {
        foreach ($dir in @(Get-ChildItem -LiteralPath $threadsRoot -Directory | Sort-Object Name)) {
            $metaPath = Join-Path $dir.FullName 'thread.meta.json'
            if (-not [IO.File]::Exists($metaPath)) { continue }
            $meta = Read-DfDeskJsonStrict -Path $metaPath
            $tid = [string]$meta['thread_id']

            $shouldPurge = $false
            if (-not [string]::IsNullOrWhiteSpace($ThreadId)) {
                if ($tid -ceq $ThreadId -and $Mode -ceq 'manual') {
                    $shouldPurge = $true
                }
            } else {
                # D06: Strict TryParse on timestamps (never treat malformed date as expired), and honor explicit thread expires_at_utc
                if ($meta.Contains('expires_at_utc') -and -not [string]::IsNullOrWhiteSpace([string]$meta['expires_at_utc'])) {
                    $expInstant = [DateTimeOffset]::MaxValue
                    if (-not [DateTimeOffset]::TryParse([string]$meta['expires_at_utc'], [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::AssumeUniversal, [ref]$expInstant)) {
                        throw "DESK_CORRUPT_EXPIRES_AT:$tid"
                    }
                    $shouldPurge = ($now -ge $expInstant.ToUniversalTime())
                } else {
                    $updInstant = [DateTimeOffset]::MinValue
                    if (-not $meta.Contains('updated_at_utc') -or -not [DateTimeOffset]::TryParse([string]$meta['updated_at_utc'], [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::AssumeUniversal, [ref]$updInstant)) {
                        throw "DESK_CORRUPT_UPDATED_AT:$tid"
                    }
                    $ttlCutoff = $updInstant.ToUniversalTime().AddDays($TtlDays)
                    $shouldPurge = ($now -ge $ttlCutoff)
                }
            }

            if ($shouldPurge) {
                $purgedIds.Add($tid)
                if (-not $DryRun) {
                    if ($Archive) {
                        if (-not [IO.Directory]::Exists($archiveRoot)) {
                            [void][IO.Directory]::CreateDirectory($archiveRoot)
                        }
                        $archDest = Join-Path $archiveRoot ($tid + '-' + $now.ToString('yyyyMMddHHmmss') + '.json')
                        Write-DfDeskJsonFile -Path $archDest -Data $meta -Depth 20
                        $archivedPaths.Add($archDest)
                    }
                    if ($null -eq $pendingPurgeRoot) {
                        $pendingPurgeRoot = Join-Path $safeRoot ('dialog/.purge-pending-' + [guid]::NewGuid().ToString('N'))
                        [void][IO.Directory]::CreateDirectory($pendingPurgeRoot)
                    }
                    $stagedDir = Join-Path $pendingPurgeRoot $tid
                    [IO.Directory]::Move($dir.FullName, $stagedDir)
                    $stagedMoves.Add(@{ src = $dir.FullName; staged = $stagedDir })
                }
            }
        }
    }

    if (-not $DryRun -and $purgedIds.Count -gt 0) {
        try {
            $dbCandidates = [Collections.Generic.List[string]]::new()
            if (-not [string]::IsNullOrWhiteSpace($IndexDbPath)) {
                $dbCandidates.Add($IndexDbPath)
            }
            $defaultRuntimeDb = Join-Path $safeRoot 'runtime.sqlite'
            if ([IO.File]::Exists($defaultRuntimeDb) -and -not $dbCandidates.Contains($defaultRuntimeDb)) {
                $dbCandidates.Add($defaultRuntimeDb)
            }

            foreach ($dbPath in $dbCandidates) {
                if ([IO.File]::Exists($dbPath)) {
                    $nodeCmd = Get-Command node -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
                    if ($null -ne $nodeCmd) {
                        $idsJson = ConvertTo-Json -InputObject @($purgedIds) -Compress
                        $js = @"
import { DatabaseSync } from 'node:sqlite';
const dbPath = process.argv[2];
const parsedIds = JSON.parse(process.argv[3]);
const ids = [parsedIds].flat(Infinity).map((x) => String(x));
const db = new DatabaseSync(dbPath);
let deleted = 0;
try {
  const hasTable = (name) => Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name));
  for (const tid of ids) {
    if (hasTable('operator_decisions')) { deleted += db.prepare('DELETE FROM operator_decisions WHERE thread_id = ?').run(tid).changes; }
    if (hasTable('operator_messages')) { deleted += db.prepare('DELETE FROM operator_messages WHERE thread_id = ?').run(tid).changes; }
    if (hasTable('operator_threads')) { deleted += db.prepare('DELETE FROM operator_threads WHERE thread_id = ?').run(tid).changes; }
  }
  try { db.exec('PRAGMA wal_checkpoint(TRUNCATE);'); } catch {}
} finally {
  db.close();
}
console.log(JSON.stringify({ deleted }));
"@
                        $tmpJs = Join-Path $safeRoot ('dialog/cache/.purge-' + [guid]::NewGuid().ToString('N') + '.mjs')
                        if (-not [IO.Directory]::Exists((Split-Path -Parent $tmpJs))) {
                            [void][IO.Directory]::CreateDirectory((Split-Path -Parent $tmpJs))
                        }
                        try {
                            [IO.File]::WriteAllText($tmpJs, ($js -replace "`r`n", "`n"), $script:DeskUtf8)
                            $out = & $nodeCmd.Source --disable-warning=ExperimentalWarning $tmpJs $dbPath $idsJson 2>&1
                            if ($LASTEXITCODE -ne 0) {
                                throw ("DESK_PURGE_SQLITE_FAILED:" + ($out -join ' '))
                            }
                            if (-not [string]::IsNullOrWhiteSpace(($out -join ''))) {
                                $parsedRes = ($out -join '') | ConvertFrom-Json
                                $sqliteRowsRemoved += [int]$parsedRes.deleted
                            }
                        } finally {
                            if ([IO.File]::Exists($tmpJs)) { [IO.File]::Delete($tmpJs) }
                        }
                    }
                }
                foreach ($suffix in @('-wal', '-shm')) {
                    $sidecar = $dbPath + $suffix
                    if ([IO.File]::Exists($sidecar)) {
                        Remove-Item -LiteralPath $sidecar -Force
                        $removedSidecars.Add($sidecar)
                    }
                }
            }

            if ([IO.Directory]::Exists($cacheRoot)) {
                foreach ($cf in @(Get-ChildItem -LiteralPath $cacheRoot -Force)) {
                    Remove-Item -LiteralPath $cf.FullName -Recurse -Force
                    $removedSidecars.Add($cf.FullName)
                }
            }
            if ($null -ne $pendingPurgeRoot -and [IO.Directory]::Exists($pendingPurgeRoot)) {
                Remove-Item -LiteralPath $pendingPurgeRoot -Recurse -Force
            }
        } catch {
            foreach ($mv in $stagedMoves) {
                if ([IO.Directory]::Exists($mv.staged) -and -not [IO.Directory]::Exists($mv.src)) {
                    [IO.Directory]::Move($mv.staged, $mv.src)
                }
            }
            if ($null -ne $pendingPurgeRoot -and [IO.Directory]::Exists($pendingPurgeRoot)) {
                Remove-Item -LiteralPath $pendingPurgeRoot -Recurse -Force -ErrorAction SilentlyContinue
            }
            throw
        }
    }

    return [ordered]@{
        status              = if ($DryRun) { 'dry_run' } else { 'purged' }
        mode                = $Mode
        ttlDays             = $TtlDays
        asOfUtc             = Get-DfDeskUtcIso $now
        purgedCount         = $purgedIds.Count
        purgedThreadIds     = @($purgedIds)
        archivedCount       = $archivedPaths.Count
        archivedPaths       = @($archivedPaths)
        sqliteRowsRemoved   = $sqliteRowsRemoved
        removedSidecars     = @($removedSidecars)
    }
    })
}

function Get-DfDeskStatus {
    [CmdletBinding()]
    param(
        [string]$DataRoot,
        [string]$ProjectRoot,
        [string]$ExchangeRoot,
        [string]$HubRoot,
        [string]$OwnerDecisionsPath
    )

    $safeRoot = Resolve-DfDeskDataRoot -DataRoot $DataRoot -Create
    $roster = Get-DfDeskRoster -DataRoot $safeRoot
    $threads = Get-DfDeskThreadList -DataRoot $safeRoot

    $enabledAgents = @($roster['agents'] | Where-Object { [bool]$_['enabled_global'] } | ForEach-Object { [string]$_['agent_id'] })
    $disabledAgents = @($roster['agents'] | Where-Object { -not [bool]$_['enabled_global'] } | ForEach-Object { [string]$_['agent_id'] })

    $exchangeSummary = [ordered]@{
        configured = (-not [string]::IsNullOrWhiteSpace($ExchangeRoot))
        available  = $false
        agents     = @()
    }
    if (-not [string]::IsNullOrWhiteSpace($ExchangeRoot) -and [IO.Directory]::Exists($ExchangeRoot)) {
        $exchangeSummary.available = $true
        $agentStats = [Collections.Generic.List[object]]::new()
        foreach ($ag in @($roster['agents'])) {
            if ([string]$ag['transport'] -cne 'EXCHANGE' -or -not $ag.Contains('exchange_dir')) { continue }
            $dirName = [string]$ag['exchange_dir']
            $agPath = Join-Path $ExchangeRoot $dirName
            if (-not [IO.Directory]::Exists($agPath)) { continue }
            $tasksCnt = if ([IO.Directory]::Exists((Join-Path $agPath 'tasks'))) { @(Get-ChildItem -LiteralPath (Join-Path $agPath 'tasks') -File -Filter '*.md').Count } else { 0 }
            $reportsCnt = if ([IO.Directory]::Exists((Join-Path $agPath 'reports'))) { @(Get-ChildItem -LiteralPath (Join-Path $agPath 'reports') -File -Filter '*.md').Count } else { 0 }
            $acceptedCnt = if ([IO.Directory]::Exists((Join-Path $agPath 'accepted'))) { @(Get-ChildItem -LiteralPath (Join-Path $agPath 'accepted') -File -Filter '*.md').Count } else { 0 }
            $paused = [IO.File]::Exists((Join-Path $agPath 'PAUSED.md'))
            $agentStats.Add([ordered]@{
                agent_id       = $ag['agent_id']
                exchange_dir   = $dirName
                enabled_global = $ag['enabled_global']
                paused         = $paused
                tasks          = $tasksCnt
                reports        = $reportsCnt
                accepted       = $acceptedCnt
            })
        }
        $exchangeSummary.agents = @($agentStats)
    }

    $hubSummary = [ordered]@{
        configured = (-not [string]::IsNullOrWhiteSpace($HubRoot))
        available  = $false
        tickets    = @()
    }
    if (-not [string]::IsNullOrWhiteSpace($HubRoot) -and [IO.Directory]::Exists($HubRoot)) {
        $hubSummary.available = $true
        $stateDir = Join-Path $HubRoot 'state'
        if ([IO.Directory]::Exists($stateDir)) {
            $ticketList = [Collections.Generic.List[object]]::new()
            foreach ($sf in @(Get-ChildItem -LiteralPath $stateDir -File -Filter '*.json' | Sort-Object Name)) {
                try {
                    $stObj = Read-DfDeskJsonStrict -Path $sf.FullName
                    $ticketList.Add([ordered]@{
                        ticketId      = $stObj['ticketId']
                        assignedAgent = $stObj['assignedAgent']
                        status        = $stObj['status']
                        updatedAtUtc  = $stObj['updatedAtUtc']
                    })
                } catch {}
            }
            $hubSummary.tickets = @($ticketList)
        }
    }

    $decisionsSummary = [ordered]@{
        configured = (-not [string]::IsNullOrWhiteSpace($OwnerDecisionsPath))
        available  = $false
        eventCount = 0
        sha256     = $null
    }
    if (-not [string]::IsNullOrWhiteSpace($OwnerDecisionsPath) -and [IO.File]::Exists($OwnerDecisionsPath)) {
        try {
            $odObj = Read-DfDeskJsonStrict -Path $OwnerDecisionsPath
            $decisionsSummary.available = $true
            $decisionsSummary.eventCount = if ($odObj.Contains('events')) { @($odObj['events']).Count } else { 0 }
            $decisionsSummary.sha256 = Get-DfDeskFileSha256 -Path $OwnerDecisionsPath
        } catch {}
    }

    return [ordered]@{
        status             = 'ok'
        dataRoot           = $safeRoot
        last_lead_agent_id = $roster['last_lead_agent_id']
        enabledAgents      = $enabledAgents
        disabledAgents     = $disabledAgents
        threadCount        = $threads.count
        exchange           = $exchangeSummary
        hub                = $hubSummary
        ownerDecisions     = $decisionsSummary
    }
}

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
