#Requires -Version 7.6
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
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
    if ([IO.File]::GetAttributes($Path) -band [IO.FileAttributes]::ReparsePoint) {
        throw "DESK_JSON_REPARSE_POINT:$Path"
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
        if ($cleanSeg -match $script:DeskCloudFolderRegex -or
            $cleanSeg -match '^(?:OneDrive - .+|iCloud Drive|Box Sync|Yandex\.Disk|MEGA)$') {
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
            $mcVal = $a['max_concurrency']
            if ($mcVal -isnot [int] -and $mcVal -isnot [long]) { throw "DESK_ROSTER_SCHEMA_INVALID:max_concurrency:$aid" }
            $mc = [int]$mcVal
            if ($mc -lt 1 -or $mc -gt 16) { throw "DESK_ROSTER_SCHEMA_INVALID:max_concurrency:$aid" }
        }
        if ($a.Contains('timeout_sec')) {
            $tsVal = $a['timeout_sec']
            if ($tsVal -isnot [int] -and $tsVal -isnot [long]) { throw "DESK_ROSTER_SCHEMA_INVALID:timeout_sec:$aid" }
            $ts = [int]$tsVal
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
    $seqVal = $Card['seq_in_thread']
    if (($seqVal -isnot [int] -and $seqVal -isnot [long]) -or [int]$seqVal -lt 1) { throw 'DESK_CARD_SCHEMA_INVALID:seq_in_thread' }
    $createdAtRaw = [string]$Card['created_at_utc']
    $parsedDt = [DateTimeOffset]::MinValue
    if ($createdAtRaw -cnotmatch '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]+)?(Z|[+-][0-9]{2}:[0-9]{2})$' -or
        -not [DateTimeOffset]::TryParse($createdAtRaw, [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::RoundtripKind, [ref]$parsedDt)) {
        throw 'DESK_CARD_SCHEMA_INVALID:created_at_utc'
    }
    if ([string]$Card['intent'] -cnotin $script:DeskIntents) { throw 'DESK_CARD_SCHEMA_INVALID:intent' }
    if ([string]$Card['dispatch_mode'] -cnotin $script:DeskDispatchModes) { throw 'DESK_CARD_SCHEMA_INVALID:dispatch_mode' }
    if ([string]$Card['trust_level'] -cnotin $script:DeskTrustLevels) { throw 'DESK_CARD_SCHEMA_INVALID:trust_level' }
    $sum = [string]$Card['summary_for_operator']
    if ([string]::IsNullOrEmpty($sum) -or $sum.Length -gt 4096) { throw 'DESK_CARD_SCHEMA_INVALID:summary_for_operator' }
    if ([string]$Card['body_sha256'] -cnotmatch '^[0-9a-fA-F]{64}$') { throw 'DESK_CARD_SCHEMA_INVALID:body_sha256' }
    if ($Card['verified_by_df'] -isnot [bool]) { throw 'DESK_CARD_SCHEMA_INVALID:verified_by_df' }

    $author = $Card['author']
    if ($author -isnot [Collections.IDictionary]) { throw 'DESK_CARD_SCHEMA_INVALID:author' }
    $authorRequired = @('kind', 'agent_id', 'provider_id', 'model_id', 'channel')
    foreach ($ak in $authorRequired) {
        if (-not $author.Contains($ak) -or [string]::IsNullOrWhiteSpace([string]$author[$ak])) {
            throw "DESK_CARD_SCHEMA_INVALID:author:$ak"
        }
    }
    foreach ($k in $author.Keys) {
        if ($k -cnotin $authorRequired) { throw "DESK_CARD_SCHEMA_INVALID:author_extra:$k" }
    }
    if ([string]$author['kind'] -cnotin @('HUMAN', 'AI_AGENT', 'SYSTEM_GATE')) { throw 'DESK_CARD_SCHEMA_INVALID:author_kind' }
    if ([string]$author['channel'] -cnotin $script:DeskChannels) { throw 'DESK_CARD_SCHEMA_INVALID:author_channel' }

    $checks = $Card['checks']
    if ($checks -isnot [Collections.IDictionary] -or [string]$checks['status'] -cnotin @('PASS', 'FAIL', 'NOT_RUN', 'UNKNOWN')) {
        throw 'DESK_CARD_SCHEMA_INVALID:checks'
    }
    foreach ($ck in $checks.Keys) {
        if ($ck -cnotin @('status', 'items')) { throw "DESK_CARD_SCHEMA_INVALID:checks_extra:$ck" }
    }
    if (-not $checks.Contains('items')) { throw 'DESK_CARD_SCHEMA_INVALID:checks_items' }
    $checkItems = $checks['items']
    if ($null -eq $checkItems -or $checkItems -is [string] -or $checkItems -is [Collections.IDictionary] -or $checkItems -isnot [Collections.IList]) {
        throw 'DESK_CARD_SCHEMA_INVALID:checks_items'
    }
    foreach ($ci in $checkItems) {
        if ($ci -isnot [Collections.IDictionary]) { throw 'DESK_CARD_SCHEMA_INVALID:checks_item' }
        foreach ($cik in $ci.Keys) {
            if ($cik -cnotin @('name', 'status', 'details')) { throw "DESK_CARD_SCHEMA_INVALID:checks_item_extra:$cik" }
        }
        if (-not $ci.Contains('name') -or [string]::IsNullOrWhiteSpace([string]$ci['name'])) { throw 'DESK_CARD_SCHEMA_INVALID:checks_item_name' }
        if (-not $ci.Contains('status') -or [string]$ci['status'] -cnotin @('PASS', 'FAIL', 'NOT_RUN', 'UNKNOWN')) { throw 'DESK_CARD_SCHEMA_INVALID:checks_item_status' }
        if ($ci.Contains('details') -and $null -ne $ci['details'] -and $ci['details'] -isnot [string]) { throw 'DESK_CARD_SCHEMA_INVALID:checks_item_details' }
    }

    $cost = $Card['cost']
    if ($cost -isnot [Collections.IDictionary] -or [string]$cost['mode'] -cnotin @('verified', 'unknown')) {
        throw 'DESK_CARD_SCHEMA_INVALID:cost'
    }
    foreach ($costKey in $cost.Keys) {
        if ($costKey -cnotin @('mode', 'usd', 'rub', 'source')) { throw "DESK_CARD_SCHEMA_INVALID:cost_extra:$costKey" }
    }
    foreach ($numKey in @('usd', 'rub')) {
        if ($cost.Contains($numKey) -and $null -ne $cost[$numKey]) {
            $rawNum = $cost[$numKey]
            if ($rawNum -isnot [int] -and $rawNum -isnot [long] -and $rawNum -isnot [double] -and $rawNum -isnot [decimal] -and $rawNum -isnot [single]) {
                throw "DESK_CARD_SCHEMA_INVALID:cost_$numKey"
            }
            $numVal = [double]$rawNum
            if ($numVal -lt 0 -or [double]::IsNaN($numVal) -or [double]::IsInfinity($numVal)) {
                throw "DESK_CARD_SCHEMA_INVALID:cost_$numKey"
            }
        }
    }

    $allowedEvKinds = @('git_commit', 'file', 'gate', 'permit', 'review', 'kb_entry', 'attachment')
    $allowedEvKeys = @('kind', 'ref', 'sha256', 'short_ref')
    foreach ($er in @($Card['evidence_refs'])) {
        if ($er -isnot [Collections.IDictionary]) { throw 'DESK_CARD_SCHEMA_INVALID:evidence_ref' }
        foreach ($ek in $er.Keys) {
            if ($ek -cnotin $allowedEvKeys) { throw "DESK_CARD_SCHEMA_INVALID:evidence_ref_extra:$ek" }
        }
        foreach ($erek in @('kind', 'ref', 'sha256')) {
            if (-not $er.Contains($erek) -or [string]::IsNullOrWhiteSpace([string]$er[$erek])) {
                throw "DESK_CARD_SCHEMA_INVALID:evidence_ref:$erek"
            }
        }
        if ($er.Contains('short_ref') -and $null -ne $er['short_ref'] -and [string]$er['short_ref'] -cnotmatch '^[0-9a-fA-F]{7,12}$') {
            throw 'DESK_CARD_SCHEMA_INVALID:evidence_ref:short_ref'
        }
        $evKind = [string]$er['kind']
        if ($evKind -cnotin $allowedEvKinds) { throw 'DESK_CARD_SCHEMA_INVALID:evidence_ref:kind' }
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
