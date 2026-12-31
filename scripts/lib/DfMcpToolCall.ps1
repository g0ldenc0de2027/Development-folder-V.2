#Requires -Version 7.6
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function ConvertTo-McpStrictBool {
    param(
        [Parameter(Position = 0, Mandatory = $true)][AllowNull()]$Value,
        [Parameter(Position = 1, Mandatory = $true)][string]$Name
    )
    if ($Value -is [bool]) { return [bool]$Value }
    if ($Value -is [string]) {
        if ($Value -ieq 'true') { return $true }
        if ($Value -ieq 'false') { return $false }
    }
    throw ('MCP_INVALID_BOOL:' + $Name)
}

function ConvertTo-McpStrictLimit {
    param(
        [AllowNull()]$Value,
        [ValidateRange(1, 100)][int]$Minimum = 1,
        [ValidateRange(1, 100)][int]$Maximum = 100
    )
    if ($null -eq $Value -or $Value -is [bool]) { throw 'MCP_INVALID_LIMIT' }
    if ($Minimum -gt $Maximum) { throw 'MCP_INVALID_LIMIT' }
    if ($Value -is [int] -or $Value -is [long] -or $Value -is [int16] -or $Value -is [byte] -or $Value -is [sbyte] -or
        $Value -is [uint16] -or $Value -is [uint32] -or $Value -is [uint64]) {
        try { $number = [long]$Value } catch { throw 'MCP_INVALID_LIMIT' }
    } elseif ($Value -is [double] -or $Value -is [single] -or $Value -is [decimal]) {
        try { $asDouble = [double]$Value } catch { throw 'MCP_INVALID_LIMIT' }
        if ([double]::IsNaN($asDouble) -or [double]::IsInfinity($asDouble) -or
            $asDouble -ne [Math]::Truncate($asDouble)) {
            throw 'MCP_INVALID_LIMIT'
        }
        if ($asDouble -lt $Minimum -or $asDouble -gt $Maximum) { throw 'MCP_INVALID_LIMIT' }
        return [int]$asDouble
    } elseif ($Value -is [string]) {
        $text = $Value.Trim()
        if ($text -cnotmatch '\A[0-9]{1,9}\z') { throw 'MCP_INVALID_LIMIT' }
        try { $number = [long]::Parse($text, [Globalization.CultureInfo]::InvariantCulture) } catch { throw 'MCP_INVALID_LIMIT' }
    } else {
        throw 'MCP_INVALID_LIMIT'
    }
    if ($number -lt $Minimum -or $number -gt $Maximum) { throw 'MCP_INVALID_LIMIT' }
    return [int]$number
}

function Get-McpWorktreeStatus {
    param([Parameter(Mandatory)][string]$ProjectRoot)
    $result = [ordered]@{
        isLinkedWorktree = $false
        isSubmodule      = $false
        branch           = $null
        mismatch         = $false
        warning          = ''
    }
    try {
        $topRes = Invoke-McpCleanGit -WorkingDirectory $ProjectRoot -Arguments @('rev-parse', '--show-toplevel')
        $comRes = Invoke-McpCleanGit -WorkingDirectory $ProjectRoot -Arguments @('rev-parse', '--git-common-dir')
        if ($topRes.ExitCode -ne 0 -or $comRes.ExitCode -ne 0) { return [pscustomobject]$result }
        $top = [IO.Path]::GetFullPath($topRes.StdOut.Trim())
        $comRaw = $comRes.StdOut.Trim()
        $com = if ([IO.Path]::IsPathRooted($comRaw)) { [IO.Path]::GetFullPath($comRaw) } else { [IO.Path]::GetFullPath((Join-Path $ProjectRoot $comRaw)) }
        $dotGit = Join-Path $top '.git'
        if (Test-Path -LiteralPath $dotGit -PathType Leaf) {
            $rawPtr = [IO.File]::ReadAllText($dotGit, $script:McpUtf8)
            if ($rawPtr -match '(?im)^gitdir:\s*.*[\\/]modules[\\/]') {
                $result.isSubmodule = $true
                return [pscustomobject]$result
            }
        }
        $expected = [IO.Path]::GetFullPath((Join-Path $top '.git'))
        $isLinked = -not $com.Equals($expected, [StringComparison]::OrdinalIgnoreCase)
        $result.isLinkedWorktree = $isLinked
        $brRes = Invoke-McpCleanGit -WorkingDirectory $ProjectRoot -Arguments @('symbolic-ref', '--quiet', '--short', 'HEAD')
        if ($brRes.ExitCode -eq 0) { $result.branch = $brRes.StdOut.Trim() }
        if ($isLinked) {
            $wtParent = Split-Path -Parent $top
            $mainCandidate = Join-Path $wtParent 'main'
            $mainRoot = if (Test-Path -LiteralPath $mainCandidate -PathType Container) { $mainCandidate } elseif ($com.EndsWith('\.git', [StringComparison]::OrdinalIgnoreCase) -or $com.EndsWith('/.git', [StringComparison]::OrdinalIgnoreCase)) { Split-Path -Parent $com } else { '' }
            if (-not [string]::IsNullOrWhiteSpace($mainRoot) -and -not [IO.Path]::GetFullPath($mainRoot).Equals($top, [StringComparison]::OrdinalIgnoreCase)) {
                $localIdx = Join-Path $top '.index/kb.sqlite'
                $mainIdx = Join-Path $mainRoot '.index/kb.sqlite'
                if (-not (Test-Path -LiteralPath $localIdx -PathType Leaf) -and (Test-Path -LiteralPath $mainIdx -PathType Leaf)) {
                    $result.mismatch = $true
                    $result.warning = "Linked worktree ($($result.branch)): local .index/kb.sqlite is missing while sibling main has one."
                }
            }
        }
    } catch {}
    return [pscustomobject]$result
}

function Invoke-McpToolCall {
    param(
        [Parameter(Mandatory)][string]$Name,
        [AllowNull()]$Arguments,
        [Parameter(Mandatory)][hashtable]$Context
    )

    $projectRoot = ''
    $auditPath = if ($Context.ContainsKey('AuditLogPath')) { [string]$Context.AuditLogPath } else { '' }
    $argsDict = if ($Arguments -is [Collections.IDictionary]) { $Arguments } else { @{} }
    $callerProject = if ($Context.ContainsKey('DefaultCallerProjectId')) { [string]$Context.DefaultCallerProjectId } else { '' }
    $callerRole = if ($Context.ContainsKey('DefaultCallerRole') -and -not [string]::IsNullOrWhiteSpace([string]$Context.DefaultCallerRole)) {
        ([string]$Context.DefaultCallerRole).Trim()
    } else { '' }

    try {
        if ($Context.ContainsKey('ExpectedCatalogSha256') -and -not [string]::IsNullOrWhiteSpace([string]$Context['ExpectedCatalogSha256'])) {
            $pinCheck = Test-McpToolCatalogPin -ExpectedCatalogSha256 ([string]$Context['ExpectedCatalogSha256'])
            if (-not $pinCheck.passed) {
                throw 'MCP_TOOL_CATALOG_DRIFT'
            }
        }
        $projectRoot = Assert-KbLocalPath -Path $Context.ProjectRoot -MustExist:$true
        $indexPath = if ($Context.ContainsKey('IndexPath') -and -not [string]::IsNullOrWhiteSpace($Context.IndexPath)) {
            [string]$Context.IndexPath
        } else { Join-Path $projectRoot '.index/kb.sqlite' }

        # Security: client arguments may never override or escalate server-pinned session identity.
        if ($argsDict.Contains('callerProjectId') -and -not [string]::IsNullOrWhiteSpace([string]$argsDict['callerProjectId']) -and
            ([string]$argsDict['callerProjectId']).Trim() -cne $callerProject) {
            throw 'MCP_CALLER_PROJECT_FORBIDDEN'
        }
        if ($argsDict.Contains('callerRole') -and -not [string]::IsNullOrWhiteSpace([string]$argsDict['callerRole']) -and
            ([string]$argsDict['callerRole']).Trim() -cne $callerRole) {
            throw 'MCP_CALLER_ROLE_FORBIDDEN'
        }

        if (-not $script:McpToolEgressClass.ContainsKey($Name)) {
            throw "MCP_UNKNOWN_TOOL:$Name"
        }

        $toolRegistry = if ($Context.ContainsKey('ToolEgressRegistry') -and $Context['ToolEgressRegistry'] -is [Collections.IDictionary]) { $Context['ToolEgressRegistry'] } else { $null }
        $egressClass = Get-McpToolEgressClass -ToolName $Name -Registry $toolRegistry
        $serverRequiresCloudEgress = ($egressClass -cne 'local-only')
        # Client cloudEgress=true may only tighten (never relax) server-side egress policy.
        $clientDeclaredCloudEgress = $argsDict.Contains('cloudEgress') -and (ConvertTo-McpStrictBool -Value $argsDict['cloudEgress'] -Name 'cloudEgress')
        $cloudEgress = $serverRequiresCloudEgress -or $clientDeclaredCloudEgress
        $requiresFullBinding = $cloudEgress -or $Name -cin @(
            'kb_recall', 'kb_graph', 'kb_capture_draft', 'profile_list',
            'task_get_context', 'gate_run', 'handover_preview', 'backup_verify', 'kb_promote_preview',
            'artifact_verify_signature', 'lifecycle_status',
            'task_packet_preview', 'handover_cleanroom_verify', 'spec_scaffold_tests_preview'
        )
        if ($requiresFullBinding -and ([string]::IsNullOrWhiteSpace($callerProject) -or [string]::IsNullOrWhiteSpace($callerRole))) {
            throw 'MCP_SESSION_UNBOUND'
        }
        if ($Name -ceq 'project_brief' -and [string]::IsNullOrWhiteSpace($callerRole)) {
            throw 'MCP_SESSION_UNBOUND'
        }
        if (($Name -clike 'orch_*' -or $Name -clike 'design_*') -and
            ([string]::IsNullOrWhiteSpace($callerProject) -or [string]::IsNullOrWhiteSpace($callerRole))) {
            throw 'MCP_SESSION_UNBOUND'
        }

        if ($Name -cin @('design_synthesize','design_compile_tokens_preview')) {
            $limits = if ($Name -ceq 'design_synthesize') {
                @{ projectId=80; domain=160; identityMode=32 }
            } else {
                @{ projectId=80; archetype=64; targets=120; dnaJson=16384 }
            }
            foreach ($field in $limits.Keys) {
                if (!$argsDict.Contains($field)) { continue }
                $value = $argsDict[$field]
                if ($value -isnot [string] -or $value.Length -gt $limits[$field]) { throw "MCP_INVALID_ARG:$field" }
                if ([string]::IsNullOrWhiteSpace($value)) { continue }
                switch ($field) {
                    { $_ -in 'projectId','archetype' } {
                        if ($value -cnotmatch '\A[A-Za-z0-9][A-Za-z0-9_.-]*\z') { throw "MCP_INVALID_ARG:$field" }
                    }
                    'domain' {
                        if ($value.TrimStart().StartsWith('--') -or $value -match '[\x00-\x1f\x7f]') { throw 'MCP_INVALID_ARG:domain' }
                    }
                    'targets' {
                        foreach ($target in $value.Split(',')) {
                            if ($target.Trim() -cnotin @('all','tailwind-v4','ts','flutter','xaml','swiftui','compose','cli','variables')) {
                                throw 'MCP_INVALID_ARG:targets'
                            }
                        }
                    }
                }
            }
        }

        $passport = Read-ProjectPassport -ProjectRoot $projectRoot

        $effectiveNda = $passport.ndaLevel
        if ($argsDict.Contains('ndaLevel')) {
            $requestedNda = $argsDict['ndaLevel']
            if ($requestedNda -isnot [string] -or $requestedNda -cnotin $script:McpNdaLevels) {
                $requestedNda = 'strict-local-only'
            }
            if ([Array]::IndexOf($script:McpNdaLevels, $requestedNda) -gt [Array]::IndexOf($script:McpNdaLevels, $effectiveNda)) {
                $effectiveNda = $requestedNda
            }
        }

        $egressBlocked = ($cloudEgress -and $effectiveNda -ceq 'strict-local-only') -or
                         ($egressClass -ceq 'public-cloud-egress' -and $effectiveNda -cne 'public')
        if ($egressBlocked) {
            try {
                Write-McpAuditEntry -ProjectRoot $projectRoot -AuditLogPath $auditPath -Tool $Name -CallerProject $callerProject -CallerRole $callerRole -Status 'denied' -ErrorCode 'MCP_NDA_EGRESS_BLOCKED'
            } catch {}
            throw 'MCP_NDA_EGRESS_BLOCKED'
        }

        $payload = switch ($Name) {
            'project_brief' {
                $briefProjectId = if (-not [string]::IsNullOrWhiteSpace($callerProject)) { $callerProject } else { [string]$passport.projectId }
                $mm = Build-KbMentalModel -ProjectRoot $projectRoot -IndexPath $indexPath -CallerProjectId $briefProjectId -CallerRole $callerRole
                $taskCount = 0
                $tasksDir = Join-Path $projectRoot 'tasks'
                if (Test-Path -LiteralPath $tasksDir -PathType Container) {
                    $taskCount = @(Get-ChildItem -LiteralPath $tasksDir -File -Filter 'T-*.md').Count
                }
                $headRes = Invoke-McpCleanGit -WorkingDirectory $projectRoot -Arguments @('rev-parse', 'HEAD')
                $branchRes = Invoke-McpCleanGit -WorkingDirectory $projectRoot -Arguments @('symbolic-ref', '--quiet', '--short', 'HEAD')
                $wtStatus = Get-McpWorktreeStatus -ProjectRoot $projectRoot
                [ordered]@{
                    passport    = $passport
                    branch      = if ($branchRes.ExitCode -eq 0) { $branchRes.StdOut.Trim() } else { $null }
                    head        = if ($headRes.ExitCode -eq 0) { $headRes.StdOut.Trim() } else { $null }
                    taskFiles   = $taskCount
                    mentalModel = $mm
                    worktree    = $wtStatus
                }
                break
            }

            'kb_recall' {
                if (-not $argsDict.Contains('query') -or [string]::IsNullOrWhiteSpace([string]$argsDict['query'])) {
                    throw 'MCP_KB_QUERY_REQUIRED'
                }
                $sArgs = @{
                    ProjectRoot = $projectRoot
                    IndexPath   = $indexPath
                    Query       = [string]$argsDict['query']
                    CallerRole  = $callerRole
                }
                if ($callerProject) { $sArgs['CallerProjectId'] = $callerProject }
                if ($argsDict.Contains('asOf') -and $argsDict['asOf']) { $sArgs['AsOf'] = [string]$argsDict['asOf'] }
                if ($argsDict.Contains('entityId') -and $argsDict['entityId']) { $sArgs['EntityId'] = [string]$argsDict['entityId'] }
                if ($argsDict.Contains('allowRestricted') -and (ConvertTo-McpStrictBool -Value $argsDict['allowRestricted'] -Name 'allowRestricted')) {
                    if ($callerRole.Trim() -cne 'role:owner') { throw 'MCP_RESTRICTED_FORBIDDEN' }
                    $sArgs['AllowRestricted'] = $true
                }
                if ($argsDict.Contains('includeWithdrawn') -and (ConvertTo-McpStrictBool -Value $argsDict['includeWithdrawn'] -Name 'includeWithdrawn')) { $sArgs['IncludeWithdrawn'] = $true }
                if ($argsDict.Contains('includeDrafts') -and (ConvertTo-McpStrictBool -Value $argsDict['includeDrafts'] -Name 'includeDrafts')) { $sArgs['IncludeDrafts'] = $true }
                if ($argsDict.Contains('limit') -and $null -ne $argsDict['limit']) {
                    $rawLim = $argsDict['limit']
                    if ($rawLim -isnot [int] -and $rawLim -isnot [long]) { throw 'MCP_INVALID_ARG:limit' }
                    $limVal = [int]$rawLim
                    if ($limVal -lt 1 -or $limVal -gt 50) { throw 'MCP_INVALID_ARG:limit' }
                    $sArgs['Limit'] = $limVal
                }
                if ($argsDict.Contains('maxOutputBytes') -and $null -ne $argsDict['maxOutputBytes']) {
                    $rawMob = $argsDict['maxOutputBytes']
                    if ($rawMob -isnot [int] -and $rawMob -isnot [long]) { throw 'MCP_INVALID_ARG:maxOutputBytes' }
                    $mobVal = [int]$rawMob
                    if ($mobVal -lt 512 -or $mobVal -gt 131072) { throw 'MCP_INVALID_ARG:maxOutputBytes' }
                    $sArgs['MaxOutputBytes'] = $mobVal
                }
                if ($argsDict.Contains('tokenBudget') -and $null -ne $argsDict['tokenBudget']) {
                    $rawTb = $argsDict['tokenBudget']
                    if ($rawTb -isnot [int] -and $rawTb -isnot [long]) { throw 'MCP_INVALID_ARG:tokenBudget' }
                    $tbVal = [int]$rawTb
                    if ($tbVal -lt 128 -or $tbVal -gt 32768) { throw 'MCP_INVALID_ARG:tokenBudget' }
                    $sArgs['TokenBudget'] = $tbVal
                }
                if ($argsDict.Contains('includeShared') -and (ConvertTo-McpStrictBool -Value $argsDict['includeShared'] -Name 'includeShared')) {
                    $sArgs['IncludeShared'] = $true
                    Search-KbFederated @sArgs
                } elseif (-not (Test-Path -LiteralPath $indexPath -PathType Leaf) -and -not (Test-Path -LiteralPath (Join-Path $projectRoot 'knowledge/catalog.json') -PathType Leaf)) {
                    $wtStatus = Get-McpWorktreeStatus -ProjectRoot $projectRoot
                    [ordered]@{
                        recoverable  = $true
                        code         = 'KB_INDEX_MISSING'
                        guidance     = 'Run scripts/df.ps1 kb index to build the local KB index.'
                        recordTrust  = 'untrusted'
                        totalMatches = 0
                        records      = @()
                        worktree     = $wtStatus
                    }
                } else {
                    $wtStatus = Get-McpWorktreeStatus -ProjectRoot $projectRoot
                    $resObj = Search-KbIndex @sArgs
                    if ($wtStatus.mismatch -and $resObj -is [Collections.IDictionary]) {
                        $resObj['worktree'] = $wtStatus
                    }
                    $resObj
                }
                break
            }

            'kb_graph' {
                if (-not $argsDict.Contains('entityId') -or [string]::IsNullOrWhiteSpace([string]$argsDict['entityId'])) {
                    throw 'MCP_KB_ENTITY_REQUIRED'
                }
                $gArgs = @{
                    ProjectRoot = $projectRoot
                    IndexPath   = $indexPath
                    EntityId    = [string]$argsDict['entityId']
                    CallerRole  = $callerRole
                }
                if ($callerProject) { $gArgs['CallerProjectId'] = $callerProject }
                if ($argsDict.Contains('asOf') -and $argsDict['asOf']) { $gArgs['AsOf'] = [string]$argsDict['asOf'] }
                if ($argsDict.Contains('maxDepth') -and $null -ne $argsDict['maxDepth']) {
                    $rawMd = $argsDict['maxDepth']
                    if ($rawMd -isnot [int] -and $rawMd -isnot [long]) { throw 'MCP_INVALID_ARG:maxDepth' }
                    $mdVal = [int]$rawMd
                    if ($mdVal -lt 1 -or $mdVal -gt 4) { throw 'MCP_INVALID_ARG:maxDepth' }
                    $gArgs['MaxDepth'] = $mdVal
                }
                if ($argsDict.Contains('maxPaths') -and $null -ne $argsDict['maxPaths']) {
                    $rawMp = $argsDict['maxPaths']
                    if ($rawMp -isnot [int] -and $rawMp -isnot [long]) { throw 'MCP_INVALID_ARG:maxPaths' }
                    $mpVal = [int]$rawMp
                    if ($mpVal -lt 1 -or $mpVal -gt 200) { throw 'MCP_INVALID_ARG:maxPaths' }
                    $gArgs['MaxPaths'] = $mpVal
                }
                Get-KbGraphWalk @gArgs
                break
            }

            'kb_capture_draft' {
                if (Test-McpCronContext -CallerRole $callerRole) {
                    throw 'MCP_CRON_WRITE_FORBIDDEN'
                }
                foreach ($req in @('title', 'text', 'source', 'scope', 'author', 'runtime')) {
                    if (-not $argsDict.Contains($req) -or [string]::IsNullOrWhiteSpace([string]$argsDict[$req])) {
                        throw "MCP_CAPTURE_MISSING:$req"
                    }
                }
                if (Test-McpCronContext -CallerRole $callerRole -Runtime ([string]$argsDict['runtime'])) {
                    throw 'MCP_CRON_WRITE_FORBIDDEN'
                }
                Invoke-KbCaptureDraft `
                    -ProjectRoot $projectRoot `
                    -Title ([string]$argsDict['title']) `
                    -Text ([string]$argsDict['text']) `
                    -Source ([string]$argsDict['source']) `
                    -Scope ([string]$argsDict['scope']) `
                    -Author ([string]$argsDict['author']) `
                    -Runtime ([string]$argsDict['runtime'])
                break
            }

            'task_get_context' {
                $taskId = [string]$argsDict['taskId']
                if ($taskId -cnotmatch '\AT-[0-9]{3,}\z') { throw 'MCP_INVALID_TASK_ID' }
                $tasksDir = Assert-KbLocalPath -Path (Join-Path $projectRoot 'tasks') -MustExist:$true
                $cardFile = @(Get-ChildItem -LiteralPath $tasksDir -File -Filter "$taskId-*.md" | Sort-Object Name) | Select-Object -First 1
                if ($null -eq $cardFile) {
                    $cardFile = Get-ChildItem -LiteralPath $tasksDir -File -Filter "$taskId.md" | Select-Object -First 1
                }
                if ($null -eq $cardFile) { throw 'MCP_TASK_NOT_FOUND' }
                $safeFile = Assert-KbLocalPath -Path $cardFile.FullName -MustExist:$true
                $raw = [IO.File]::ReadAllText($safeFile, $script:McpUtf8)
                $titleMatch = [regex]::Match($raw, '(?m)^#\s+(.+)$')
                $statusMatch = [regex]::Match($raw, '(?m)^Статус:\s*(\S+)')
                $scopeMatch = [regex]::Match($raw, '(?ms)^## Зона файлов\s*\r?\n(?<body>.*?)(?=^## |\z)')
                $scopePaths = @()
                if ($scopeMatch.Success) {
                    $scopePaths = @([regex]::Matches($scopeMatch.Groups['body'].Value, '(?m)^\s*-\s+`(?<p>[^`]+)`\s*$') | ForEach-Object { $_.Groups['p'].Value })
                }
                $acceptanceText = Get-DfTaskCardAcceptanceText -RawText $raw
                $acceptance = @()
                if (-not [string]::IsNullOrWhiteSpace($acceptanceText)) {
                    $listMarker = '(?:-|\d{1,9}[.)])[ \t]+'
                    $criteriaPattern = "(?m)^[ \t]*$listMarker(?<a>[^\r\n]+(?:\r?\n[ \t]+(?!$listMarker)\S[^\r\n]*)*)"
                    $acceptance = @([regex]::Matches($acceptanceText, $criteriaPattern) | ForEach-Object {
                        ($_.Groups['a'].Value -replace '\r?\n[ \t]+', ' ').Trim()
                    })
                }
                [ordered]@{
                    taskId     = $taskId
                    fileName   = $cardFile.Name
                    title      = if ($titleMatch.Success) { $titleMatch.Groups[1].Value.Trim() } else { $taskId }
                    status     = if ($statusMatch.Success) { $statusMatch.Groups[1].Value.Trim() } else { 'unknown' }
                    scopePaths = $scopePaths
                    acceptance = $acceptance
                    byteSize   = $script:McpUtf8.GetByteCount($raw)
                }
                break
            }

            'gate_run' {
                $level = if ($argsDict.Contains('level') -and $argsDict['level']) { [string]$argsDict['level'] } else { 'quick' }
                if ($level -cnotin @('fast', 'quick')) { throw 'MCP_INVALID_GATE_LEVEL' }

                $scanDirs = @('scripts', 'tests') | ForEach-Object { Join-Path $projectRoot $_ } | Where-Object { Test-Path -LiteralPath $_ -PathType Container }
                $psFiles = if ($scanDirs) { @(Get-ChildItem -LiteralPath $scanDirs -Filter '*.ps*' -Recurse -File) } else { @() }
                $syntaxErrors = [Collections.Generic.List[string]]::new()
                foreach ($f in $psFiles) {
                    $t = $null; $e = $null
                    $null = [Management.Automation.Language.Parser]::ParseFile($f.FullName, [ref]$t, [ref]$e)
                    if ($e.Count -gt 0) { $syntaxErrors.Add($f.Name) }
                }

                $jsonErrors = [Collections.Generic.List[string]]::new()
                $cfgDir = Join-Path $projectRoot 'config'
                if (Test-Path -LiteralPath $cfgDir -PathType Container) {
                    foreach ($jf in @(Get-ChildItem -LiteralPath $cfgDir -Filter '*.json' -Recurse -File)) {
                        try { $null = [IO.File]::ReadAllText($jf.FullName, $script:McpUtf8) | ConvertFrom-Json -Depth 32 }
                        catch { $jsonErrors.Add($jf.Name) }
                    }
                }

                # Zero-write KB & policy-lock verification (quick mode only; fast mode checks PS+JSON syntax)
                $kbPass = $true
                $policyLockValid = $true
                if ($level -ceq 'quick') {
                    $catPath = Join-Path $projectRoot 'knowledge/catalog.json'
                    if (Test-Path -LiteralPath $catPath -PathType Leaf) {
                        try {
                            $catObj = [IO.File]::ReadAllText($catPath, $script:McpUtf8) | ConvertFrom-Json -AsHashtable -Depth 32
                            if ($catObj -isnot [Collections.IDictionary] -or
                                -not $catObj.Contains('schemaVersion') -or
                                [string]::IsNullOrWhiteSpace([string]$catObj['projectId']) -or
                                -not $catObj.Contains('records') -or
                                $null -eq $catObj['records']) {
                                $kbPass = $false
                            } else {
                                foreach ($rec in @($catObj['records'])) {
                                    if ($rec -isnot [Collections.IDictionary] -or [string]::IsNullOrWhiteSpace([string]$rec['id'])) {
                                        $kbPass = $false
                                        break
                                    }
                                    if ([string]$rec['status'] -ceq 'withdrawn') { continue }
                                    if ([string]::IsNullOrWhiteSpace([string]$rec['path'])) {
                                        $kbPass = $false
                                        break
                                    }
                                    $recFull = Assert-McpProjectContainedPath -Path (Join-Path $projectRoot ([string]$rec['path'])) -ProjectRoot $projectRoot -MustExist:$true
                                    if (-not [string]::IsNullOrWhiteSpace([string]$rec['contentSha256'])) {
                                        $recSha = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([IO.File]::ReadAllBytes($recFull))).ToLowerInvariant()
                                        if ($recSha -cne ([string]$rec['contentSha256']).ToLowerInvariant()) {
                                            $kbPass = $false
                                            break
                                        }
                                    }
                                }
                            }
                        } catch {
                            $kbPass = $false
                        }
                    }
                    $rulesDir = Join-Path $projectRoot 'rules'
                    $policyLockPath = Join-Path $rulesDir 'policy-lock.json'
                    if (Test-Path -LiteralPath $rulesDir -PathType Container) {
                        if (-not (Test-Path -LiteralPath $policyLockPath -PathType Leaf)) {
                            $policyLockValid = $false
                        } else {
                            try {
                                $lockObj = [IO.File]::ReadAllText($policyLockPath, $script:McpUtf8) | ConvertFrom-Json -AsHashtable -Depth 12
                                $entries = if ($lockObj.Contains('files') -and $null -ne $lockObj['files']) { @($lockObj['files']) } else { @() }
                                if ($entries.Count -eq 0) {
                                    $policyLockValid = $false
                                } else {
                                    foreach ($entry in $entries) {
                                        if ($entry -isnot [Collections.IDictionary] -or -not $entry.Contains('path') -or -not $entry.Contains('sha256')) {
                                            $policyLockValid = $false
                                            break
                                        }
                                        $targetRule = Assert-McpProjectContainedPath -Path (Join-Path $projectRoot ([string]$entry['path'])) -ProjectRoot $projectRoot -MustExist:$true
                                        $actualHash = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([IO.File]::ReadAllBytes($targetRule))).ToLowerInvariant()
                                        $expectedHash = ([string]$entry['sha256']).ToLowerInvariant()
                                        if ($actualHash -cne $expectedHash) { $policyLockValid = $false }
                                    }
                                }
                            } catch {
                                $policyLockValid = $false
                            }
                        }
                    }
                }

                $syntaxErrArr = @($syntaxErrors.ToArray())
                $jsonErrArr = @($jsonErrors.ToArray())
                $psCount = @($psFiles).Count
                $gateStatus = if ($syntaxErrArr.Count -eq 0 -and $jsonErrArr.Count -eq 0 -and $kbPass -and $policyLockValid) { 'pass' } else { 'fail' }

                [ordered]@{
                    level           = $level
                    scope           = 'in_process_static'
                    fullGateCommand = 'pwsh -NoProfile -File scripts/quality-gate.ps1'
                    status          = $gateStatus
                    parsedPs        = $psCount
                    syntaxErrors    = $syntaxErrArr
                    jsonErrors      = $jsonErrArr
                    kbIndexReady    = $kbPass
                    policyLockValid = $policyLockValid
                }
                break
            }

            'task_list' {
                $wtRes = Invoke-McpCleanGit -WorkingDirectory $projectRoot -Arguments @('worktree', 'list', '--porcelain')
                if ($wtRes.ExitCode -ne 0) {
                    [ordered]@{
                        isGitRepo = $false
                        count     = 0
                        worktrees = @()
                    }
                    break
                }
                $items = [Collections.Generic.List[object]]::new()
                $cur = [ordered]@{ path = $null; head = $null; branch = $null; bare = $false }
                foreach ($line in (@($wtRes.StdOut -split "`r?`n") + '')) {
                    if ([string]::IsNullOrEmpty($line)) {
                        if ($cur.path) {
                            $exists = Test-Path -LiteralPath $cur.path -PathType Container
                            $clean = $exists -and $cur.bare
                            $state = 'missing'
                            if ($exists) {
                                if ($cur.bare) {
                                    $state = 'bare'
                                } else {
                                    $st = Invoke-McpCleanGit -WorkingDirectory $cur.path -Arguments @('status', '--porcelain')
                                    $clean = ($st.ExitCode -eq 0 -and [string]::IsNullOrWhiteSpace($st.StdOut))
                                    $state = if ($st.ExitCode -ne 0) { 'unknown' } elseif ($clean) { 'clean' } else { 'dirty' }
                                }
                            }
                            $items.Add([ordered]@{
                                path   = $cur.path
                                branch = $cur.branch
                                head   = $cur.head
                                bare   = $cur.bare
                                exists = $exists
                                clean  = $clean
                                state  = $state
                            })
                        }
                        $cur = [ordered]@{ path = $null; head = $null; branch = $null; bare = $false }
                        continue
                    }
                    if ($line.StartsWith('worktree ', [StringComparison]::Ordinal)) { $cur.path = $line.Substring(9); continue }
                    if ($line.StartsWith('HEAD ', [StringComparison]::Ordinal)) { $cur.head = $line.Substring(5); continue }
                    if ($line.StartsWith('branch refs/heads/', [StringComparison]::Ordinal)) { $cur.branch = $line.Substring(18); continue }
                    if ($line -ceq 'bare') { $cur.bare = $true; continue }
                }
                [ordered]@{
                    isGitRepo = $true
                    count     = $items.Count
                    worktrees = @($items)
                }
                break
            }

            'deps_audit' {
                $auditArgs = @{ ProjectRoot = $projectRoot }
                if ($argsDict.Contains('tier') -and -not [string]::IsNullOrWhiteSpace([string]$argsDict['tier'])) {
                    $tierVal = [string]$argsDict['tier']
                    if ($tierVal -cnotin @('C1', 'C2', 'C3')) { throw 'MCP_INVALID_TIER' }
                    $auditArgs['Tier'] = $tierVal
                }
                Invoke-DfDepsAudit @auditArgs
                break
            }

            'profile_list' {
                if (Test-McpCronContext -CallerRole $callerRole) { throw 'MCP_CRON_ACCESS_FORBIDDEN' }
                if (-not $argsDict.Contains('vaultPath') -or [string]::IsNullOrWhiteSpace([string]$argsDict['vaultPath'])) {
                    throw 'MCP_VAULT_PATH_REQUIRED'
                }
                $vaultPath = Assert-McpAllowedPath -Path ([string]$argsDict['vaultPath']) -ProjectRoot $projectRoot -Context $Context -MustExist:$false
                Get-DfStudioProfiles -VaultPath $vaultPath
                break
            }

            'handover_preview' {
                $maxBytes = 10485760
                if ($argsDict.Contains('maxFileBytes') -and $null -ne $argsDict['maxFileBytes']) {
                    $maxBytes = [int]$argsDict['maxFileBytes']
                    if ($maxBytes -lt 1024 -or $maxBytes -gt 104857600) { throw 'MCP_INVALID_MAX_FILE_BYTES' }
                }
                $previewOut = Join-Path ([IO.Path]::GetTempPath()) 'df-mcp-handover-preview'
                $hoArgs = @{
                    ProjectRoot  = $projectRoot
                    OutDir       = $previewOut
                    MaxFileBytes = $maxBytes
                    DryRun       = $true
                }
                if ($argsDict.Contains('deliveryMode') -and -not [string]::IsNullOrWhiteSpace([string]$argsDict['deliveryMode'])) {
                    $dm = [string]$argsDict['deliveryMode']
                    if ($dm -cnotin @('CodeTransfer', 'SaaS')) { throw 'MCP_INVALID_DELIVERY_MODE' }
                    $hoArgs['DeliveryMode'] = $dm
                }
                if ($argsDict.Contains('includeUat') -and (ConvertTo-McpStrictBool -Value $argsDict['includeUat'] -Name 'includeUat')) { $hoArgs['IncludeUat'] = $true }
                if ($argsDict.Contains('includeReleaseNotes') -and (ConvertTo-McpStrictBool -Value $argsDict['includeReleaseNotes'] -Name 'includeReleaseNotes')) { $hoArgs['IncludeReleaseNotes'] = $true }
                if ($argsDict.Contains('includeRetiredChecklist') -and (ConvertTo-McpStrictBool -Value $argsDict['includeRetiredChecklist'] -Name 'includeRetiredChecklist')) { $hoArgs['IncludeRetiredChecklist'] = $true }
                $pack = Export-DfHandoverPack @hoArgs
                [ordered]@{
                    status               = $pack.status
                    projectName          = $pack.projectName
                    deliveryMode         = $pack.deliveryMode
                    fileCount            = $pack.fileCount
                    totalBytes           = $pack.totalBytes
                    excludedCount        = $pack.excludedCount
                    uatFiles             = @($pack.uatFiles)
                    releaseNotesFile     = $pack.releaseNotesFile
                    retiredChecklistFile = $pack.retiredChecklistFile
                    sampleFiles          = @($pack.files | Select-Object -First 25 | ForEach-Object path)
                }
                break
            }

            'doctor_report' {
                $docMode = if ($argsDict.Contains('mode') -and -not [string]::IsNullOrWhiteSpace([string]$argsDict['mode'])) {
                    [string]$argsDict['mode']
                } else { 'standard' }
                if ($docMode -cnotin @('standard', 'deep', 'release')) { throw 'MCP_INVALID_DOCTOR_MODE' }

                $docArgs = @('doctor', '-ProjectRoot', $projectRoot, '-Json')
                if ($docMode -ceq 'deep') { $docArgs += '-Deep' }
                elseif ($docMode -ceq 'release') { $docArgs += '-Release' }

                $docObj = Invoke-McpDfJson -DfArguments $docArgs -TimeoutErrorCode 'MCP_DOCTOR_TIMEOUT' -InvalidOutputErrorCode 'MCP_DOCTOR_INVALID_OUTPUT'
                if (-not $docObj.PSObject.Properties['checks'] -or $null -eq $docObj.checks) { throw 'MCP_DOCTOR_INVALID_OUTPUT' }
                [ordered]@{
                    status = [string]$docObj.status
                    mode   = [string]$docObj.mode
                    checks = $docObj.checks
                }
                break
            }

            'backup_verify' {
                if (Test-McpCronContext -CallerRole $callerRole) { throw 'MCP_CRON_ACCESS_FORBIDDEN' }
                if (-not $argsDict.Contains('archivePath') -or [string]::IsNullOrWhiteSpace([string]$argsDict['archivePath'])) {
                    throw 'MCP_ARCHIVE_PATH_REQUIRED'
                }
                $archivePath = Assert-McpAllowedPath -Path ([string]$argsDict['archivePath']) -ProjectRoot $projectRoot -Context $Context -MustExist:$true
                $bv = Test-DfBackupArchive -ArchivePath $archivePath
                [ordered]@{
                    status        = [string]$bv.status
                    archiveSha256 = [string]$bv.archiveSha256
                    verifiedFiles = [int]$bv.verifiedFiles
                    totalBytes    = [long]$bv.totalBytes
                }
                break
            }

            'profiles_catalog' {
                Get-DfProjectProfiles -ControlPlaneRoot $projectRoot
                break
            }

            'project_scaffold_preview' {
                if (-not $argsDict.Contains('name') -or [string]::IsNullOrWhiteSpace([string]$argsDict['name'])) {
                    throw 'MCP_PROJECT_NAME_REQUIRED'
                }
                $profList = @()
                if ($argsDict.Contains('profiles') -and $null -ne $argsDict['profiles']) {
                    $profList = @($argsDict['profiles'] | ForEach-Object { [string]$_ } | Where-Object { -not [string]::IsNullOrWhiteSpace($_) })
                }
                if ($profList.Count -eq 0) { throw 'MCP_PROFILES_REQUIRED' }
                $scafArgs = @{
                    ControlPlaneRoot = $projectRoot
                    Name             = [string]$argsDict['name']
                    Destination      = (Join-Path ([IO.Path]::GetTempPath()) ('df-preview-' + [guid]::NewGuid().ToString('N')))
                    Profiles         = $profList
                    DryRun           = $true
                }
                if ($argsDict.Contains('tier') -and -not [string]::IsNullOrWhiteSpace([string]$argsDict['tier'])) {
                    $scafArgs['Tier'] = [string]$argsDict['tier']
                }
                if ($argsDict.Contains('riskProfile') -and -not [string]::IsNullOrWhiteSpace([string]$argsDict['riskProfile'])) {
                    $rp = [string]$argsDict['riskProfile']
                    if ($rp -cnotin @('Lite', 'Standard', 'Full')) { throw 'MCP_INVALID_RISK_PROFILE' }
                    $scafArgs['RiskProfile'] = $rp
                }
                if ($argsDict.Contains('ndaLevel') -and -not [string]::IsNullOrWhiteSpace([string]$argsDict['ndaLevel'])) {
                    $scafArgs['NdaLevel'] = [string]$argsDict['ndaLevel']
                }
                if ($argsDict.Contains('clientName') -and -not [string]::IsNullOrWhiteSpace([string]$argsDict['clientName'])) {
                    $scafArgs['ClientName'] = [string]$argsDict['clientName']
                }
                $prev = New-DfProject @scafArgs
                [ordered]@{
                    status      = [string]$prev.status
                    projectId   = [string]$prev.projectId
                    name        = [string]$prev.name
                    clientName  = [string]$prev.clientName
                    tier        = [string]$prev.tier
                    riskProfile = [string]$prev.riskProfile
                    ndaLevel    = [string]$prev.ndaLevel
                    profiles    = @($prev.profiles)
                    fileCount   = [int]$prev.fileCount
                    files       = @($prev.files)
                }
                break
            }

            'task_gc_preview' {
                $gcArgs = @('task', 'gc', '-DryRun', '-Json', '-ProjectRoot', $projectRoot)
                if ($argsDict.Contains('includeMergedWorktrees') -and (ConvertTo-McpStrictBool -Value $argsDict['includeMergedWorktrees'] -Name 'includeMergedWorktrees')) {
                    $gcArgs += '-IncludeMergedWorktrees'
                }
                Invoke-McpDfJson -DfArguments $gcArgs -TimeoutErrorCode 'MCP_TASK_GC_TIMEOUT' -InvalidOutputErrorCode 'MCP_TASK_GC_FAILED' -RequireZeroExit
                break
            }

            'agents_sync_preview' {
                $agArgs = @('agents', 'sync', '-DryRun', '-Json', '-ProjectRoot', $projectRoot)
                Invoke-McpDfJson -DfArguments $agArgs -TimeoutErrorCode 'MCP_AGENTS_SYNC_TIMEOUT' -InvalidOutputErrorCode 'MCP_AGENTS_SYNC_FAILED' -RequireZeroExit
                break
            }

            'deps_sbom' {
                New-DfSbom -ProjectRoot $projectRoot
                break
            }

            'kb_promote_preview' {
                $recId = if ($argsDict.Contains('recordId')) { [string]$argsDict['recordId'] } else { '' }
                if ([string]::IsNullOrWhiteSpace($recId)) { throw 'MCP_MISSING_RECORD_ID' }
                $promArgs = @{
                    ProjectRoot     = $projectRoot
                    RecordId        = $recId.Trim()
                    DryRun          = $true
                    CallerRole      = $callerRole
                    CallerProjectId = $callerProject
                }
                if ($argsDict.Contains('sharedRoot') -and -not [string]::IsNullOrWhiteSpace([string]$argsDict['sharedRoot'])) {
                    $configuredShared = Resolve-KbSharedRoot -ProjectRoot $projectRoot
                    $extraShared = if ([string]::IsNullOrWhiteSpace($configuredShared)) { @() } else { @($configuredShared) }
                    $promArgs['SharedRoot'] = Assert-McpAllowedPath -Path ([string]$argsDict['sharedRoot']) -ProjectRoot $projectRoot -Context $Context -MustExist:$true -AllowProjectRoot:$false -ExtraAllowedRoots $extraShared
                }
                if ($argsDict.Contains('targetAudience') -and -not [string]::IsNullOrWhiteSpace([string]$argsDict['targetAudience'])) {
                    $aud = ([string]$argsDict['targetAudience']).Trim().ToLowerInvariant()
                    if ($aud -cnotin @('portfolio', 'internal')) { throw 'MCP_INVALID_TARGET_AUDIENCE' }
                    $promArgs['Audience'] = $aud
                }
                Invoke-KbPromoteProposal @promArgs
                break
            }

            'artifact_verify_signature' {
                $artRaw = if ($argsDict.Contains('artifactPath')) { [string]$argsDict['artifactPath'] } else { '' }
                if ([string]::IsNullOrWhiteSpace($artRaw)) { throw 'MCP_MISSING_ARTIFACT_PATH' }
                $artPath = Assert-McpAllowedPath -Path $artRaw -ProjectRoot $projectRoot -Context $Context -MustExist:$true
                $sigRaw = if ($argsDict.Contains('signaturePath') -and -not [string]::IsNullOrWhiteSpace([string]$argsDict['signaturePath'])) { [string]$argsDict['signaturePath'] } else { "$artPath.sig.json" }
                $sigPath = Assert-McpAllowedPath -Path $sigRaw -ProjectRoot $projectRoot -Context $Context -MustExist:$false
                $vsArgs = @{
                    ArtifactPath  = $artPath
                    SignaturePath = $sigPath
                }
                if ($argsDict.Contains('publicKeyPath') -and -not [string]::IsNullOrWhiteSpace([string]$argsDict['publicKeyPath'])) {
                    $vsArgs['ExpectedPublicKeyPath'] = Assert-McpAllowedPath -Path ([string]$argsDict['publicKeyPath']) -ProjectRoot $projectRoot -Context $Context -MustExist:$true
                }
                Test-DfArtifactSignature @vsArgs
                break
            }

            'kb_ingest_capabilities' {
                Get-KbIngestCapabilities
                break
            }

            'spec_lint' {
                $spArgs = @{ ProjectRoot = $projectRoot }
                if ($argsDict.Contains('specPath') -and -not [string]::IsNullOrWhiteSpace([string]$argsDict['specPath'])) {
                    $spArgs['SpecPath'] = [string]$argsDict['specPath']
                }
                if ($argsDict.Contains('traceabilityPath') -and -not [string]::IsNullOrWhiteSpace([string]$argsDict['traceabilityPath'])) {
                    $spArgs['TraceabilityPath'] = [string]$argsDict['traceabilityPath']
                }
                if ($argsDict.Contains('acceptanceDir') -and -not [string]::IsNullOrWhiteSpace([string]$argsDict['acceptanceDir'])) {
                    $spArgs['AcceptanceDir'] = [string]$argsDict['acceptanceDir']
                }
                if ($argsDict.Contains('assumptionsPath') -and -not [string]::IsNullOrWhiteSpace([string]$argsDict['assumptionsPath'])) {
                    $spArgs['AssumptionsPath'] = [string]$argsDict['assumptionsPath']
                }
                if ($argsDict.Contains('riskProfile') -and -not [string]::IsNullOrWhiteSpace([string]$argsDict['riskProfile'])) {
                    $rp = [string]$argsDict['riskProfile']
                    if ($rp -cnotin @('Lite', 'Standard', 'Full')) { throw 'MCP_INVALID_RISK_PROFILE' }
                    $spArgs['RiskProfile'] = $rp
                }
                if ($argsDict.Contains('strict') -and (ConvertTo-McpStrictBool -Value $argsDict['strict'] -Name 'strict')) {
                    $spArgs['Strict'] = $true
                }
                Invoke-DfSpecLint @spArgs
                break
            }

            'spec_converge' {
                $cvArgs = @{ ProjectRoot = $projectRoot }
                if ($argsDict.Contains('specPath') -and -not [string]::IsNullOrWhiteSpace([string]$argsDict['specPath'])) {
                    $cvArgs['SpecPath'] = [string]$argsDict['specPath']
                }
                if ($argsDict.Contains('traceabilityPath') -and -not [string]::IsNullOrWhiteSpace([string]$argsDict['traceabilityPath'])) {
                    $cvArgs['TraceabilityPath'] = [string]$argsDict['traceabilityPath']
                }
                if ($argsDict.Contains('acceptanceDir') -and -not [string]::IsNullOrWhiteSpace([string]$argsDict['acceptanceDir'])) {
                    $cvArgs['AcceptanceDir'] = [string]$argsDict['acceptanceDir']
                }
                if ($argsDict.Contains('baseRef') -and -not [string]::IsNullOrWhiteSpace([string]$argsDict['baseRef'])) {
                    $cvArgs['BaseRef'] = [string]$argsDict['baseRef']
                }
                Invoke-DfSpecConverge @cvArgs
                break
            }

            'lifecycle_status' {
                $lcArgs = @{ ProjectRoot = $projectRoot }
                if ($argsDict.Contains('statePath') -and -not [string]::IsNullOrWhiteSpace([string]$argsDict['statePath'])) {
                    $lcArgs['StatePath'] = [string]$argsDict['statePath']
                }
                if ($argsDict.Contains('targetState') -and -not [string]::IsNullOrWhiteSpace([string]$argsDict['targetState'])) {
                    $lcArgs['TargetState'] = [string]$argsDict['targetState']
                }
                if ($argsDict.Contains('trustedApprovalKeysPath') -and -not [string]::IsNullOrWhiteSpace([string]$argsDict['trustedApprovalKeysPath'])) {
                    if ($callerRole -cne 'role:owner') { throw 'MCP_TRUSTED_KEYS_OWNER_REQUIRED' }
                    $lcArgs['TrustedApprovalKeysPath'] = Assert-McpAllowedPath -Path ([string]$argsDict['trustedApprovalKeysPath']) -ProjectRoot $projectRoot -Context $Context -MustExist:$true
                }
                Get-DfLifecycleStatus @lcArgs
                break
            }

            'task_packet_preview' {
                $tid = if ($argsDict.Contains('taskId')) { [string]$argsDict['taskId'] } else { '' }
                if ([string]::IsNullOrWhiteSpace($tid)) { throw 'MCP_MISSING_TASK_ID' }
                $pkArgs = @{ ProjectRoot = $projectRoot; TaskId = $tid }
                if ($argsDict.Contains('riskProfile') -and -not [string]::IsNullOrWhiteSpace([string]$argsDict['riskProfile'])) {
                    $rp = [string]$argsDict['riskProfile']
                    if ($rp -cnotin @('Lite', 'Standard', 'Full')) { throw 'MCP_INVALID_RISK_PROFILE' }
                    $pkArgs['RiskProfile'] = $rp
                }
                $pkArgs['NdaLevel'] = $effectiveNda
                if ($argsDict.Contains('providerClass') -and -not [string]::IsNullOrWhiteSpace([string]$argsDict['providerClass'])) {
                    $pc = [string]$argsDict['providerClass']
                    if ($pc -cnotin @('local', 'private-cloud', 'public-cloud')) { throw 'MCP_INVALID_PROVIDER_CLASS' }
                    $pkArgs['ProviderClass'] = $pc
                }
                Get-DfTaskPacket @pkArgs
                break
            }

            'test_oracle_audit' {
                $orArgs = @{ ProjectRoot = $projectRoot }
                if ($argsDict.Contains('targetPaths') -and $null -ne $argsDict['targetPaths']) {
                    $tpList = @($argsDict['targetPaths'] | ForEach-Object { [string]$_ } | Where-Object { -not [string]::IsNullOrWhiteSpace($_) })
                    if ($tpList.Count -gt 0) { $orArgs['TargetPaths'] = $tpList }
                }
                if ($argsDict.Contains('strict') -and (ConvertTo-McpStrictBool -Value $argsDict['strict'] -Name 'strict')) {
                    $orArgs['Strict'] = $true
                }
                Invoke-DfTestOracleAudit @orArgs
                break
            }

            'agentic_sbom' {
                Get-DfAgenticSbom -ProjectRoot $projectRoot
                break
            }

            'handover_cleanroom_verify' {
                if (Test-McpCronContext -CallerRole $callerRole) { throw 'MCP_CRON_ACCESS_FORBIDDEN' }
                if (-not $argsDict.Contains('archivePath') -or [string]::IsNullOrWhiteSpace([string]$argsDict['archivePath'])) {
                    throw 'MCP_ARCHIVE_PATH_REQUIRED'
                }
                $archivePath = Assert-McpAllowedPath -Path ([string]$argsDict['archivePath']) -ProjectRoot $projectRoot -Context $Context -MustExist:$true
                $crArgs = @{ ArchivePath = $archivePath }
                if ($argsDict.Contains('publicKeyPath') -and -not [string]::IsNullOrWhiteSpace([string]$argsDict['publicKeyPath'])) {
                    $crArgs['PublicKeyPath'] = Assert-McpAllowedPath -Path ([string]$argsDict['publicKeyPath']) -ProjectRoot $projectRoot -Context $Context -MustExist:$true
                }
                if ($argsDict.Contains('deliveryMode') -and -not [string]::IsNullOrWhiteSpace([string]$argsDict['deliveryMode'])) {
                    $dm = [string]$argsDict['deliveryMode']
                    if ($dm -cnotin @('CodeTransfer', 'SaaS')) { throw 'MCP_INVALID_DELIVERY_MODE' }
                    $crArgs['DeliveryMode'] = $dm
                }
                if ($argsDict.Contains('requireSbom') -and (ConvertTo-McpStrictBool -Value $argsDict['requireSbom'] -Name 'requireSbom')) { $crArgs['RequireSbom'] = $true }
                if ($argsDict.Contains('requireUat') -and (ConvertTo-McpStrictBool -Value $argsDict['requireUat'] -Name 'requireUat')) { $crArgs['RequireUat'] = $true }
                if ($argsDict.Contains('requireRunbooks') -and (ConvertTo-McpStrictBool -Value $argsDict['requireRunbooks'] -Name 'requireRunbooks')) { $crArgs['RequireRunbooks'] = $true }
                Test-DfCleanRoomHandover @crArgs
                break
            }

            'intake_audit' {
                $inArgs = @{ ProjectRoot = $projectRoot }
                foreach ($p in @('protocolPath', 'questionsPath', 'assumptionsPath', 'glossaryPath')) {
                    if ($argsDict.Contains($p) -and -not [string]::IsNullOrWhiteSpace([string]$argsDict[$p])) {
                        $paramName = $p.Substring(0, 1).ToUpperInvariant() + $p.Substring(1)
                        $inArgs[$paramName] = [string]$argsDict[$p]
                    }
                }
                if ($argsDict.Contains('riskProfile') -and -not [string]::IsNullOrWhiteSpace([string]$argsDict['riskProfile'])) {
                    $rp = [string]$argsDict['riskProfile']
                    if ($rp -cnotin @('Lite', 'Standard', 'Full')) { throw 'MCP_INVALID_RISK_PROFILE' }
                    $inArgs['RiskProfile'] = $rp
                }
                if ($argsDict.Contains('strict') -and (ConvertTo-McpStrictBool -Value $argsDict['strict'] -Name 'strict')) { $inArgs['Strict'] = $true }
                Invoke-DfIntakeAudit @inArgs
                break
            }

            'contract_audit' {
                $ctArgs = @{ ProjectRoot = $projectRoot }
                if ($argsDict.Contains('contractPath') -and -not [string]::IsNullOrWhiteSpace([string]$argsDict['contractPath'])) {
                    $ctArgs['ContractPath'] = [string]$argsDict['contractPath']
                }
                if ($argsDict.Contains('strict') -and (ConvertTo-McpStrictBool -Value $argsDict['strict'] -Name 'strict')) { $ctArgs['Strict'] = $true }
                Invoke-DfContractAudit @ctArgs
                break
            }

            'spec_scaffold_tests_preview' {
                if (Test-McpCronContext -CallerRole $callerRole) { throw 'MCP_CRON_ACCESS_FORBIDDEN' }
                if (-not $argsDict.Contains('stack') -or [string]::IsNullOrWhiteSpace([string]$argsDict['stack'])) {
                    throw 'MCP_STACK_REQUIRED'
                }
                $st = [string]$argsDict['stack']
                if ($st -cnotin @('ts-web', 'go-service', 'py-api')) { throw 'MCP_INVALID_STACK' }
                $scArgs = @{
                    ProjectRoot = $projectRoot
                    Stack       = $st
                    DryRun      = $true
                }
                if ($argsDict.Contains('acceptanceDir') -and -not [string]::IsNullOrWhiteSpace([string]$argsDict['acceptanceDir'])) {
                    $scArgs['AcceptanceDir'] = [string]$argsDict['acceptanceDir']
                }
                if ($argsDict.Contains('outDir') -and -not [string]::IsNullOrWhiteSpace([string]$argsDict['outDir'])) {
                    $scArgs['OutDir'] = [string]$argsDict['outDir']
                }
                New-DfGherkinTestScaffold @scArgs
                break
            }

            'orch_status' {
                Invoke-McpArbiterReadQuery -ProjectRoot $projectRoot -Mode 'status'
                break
            }

            'orch_tasks' {
                $lim = 25
                if ($argsDict.Contains('limit')) {
                    $lim = ConvertTo-McpStrictLimit -Value $argsDict['limit']
                }
                Invoke-McpArbiterReadQuery -ProjectRoot $projectRoot -Mode 'tasks' -Limit $lim
                break
            }

            'orch_budget' {
                Invoke-McpArbiterReadQuery -ProjectRoot $projectRoot -Mode 'budget'
                break
            }

            'orch_telemetry' {
                $lim = 25
                if ($argsDict.Contains('limit')) {
                    $lim = ConvertTo-McpStrictLimit -Value $argsDict['limit']
                }
                Invoke-McpArbiterReadQuery -ProjectRoot $projectRoot -Mode 'telemetry' -Limit $lim
                break
            }

            'design_synthesize' {
                $cpRoot = Split-Path -Parent $PSScriptRoot
                $synArgs = @{ ControlPlaneRoot = (Split-Path -Parent $cpRoot) }
                if ($argsDict.Contains('projectId') -and -not [string]::IsNullOrWhiteSpace([string]$argsDict['projectId'])) {
                    $synArgs['ProjectId'] = [string]$argsDict['projectId']
                }
                if ($argsDict.Contains('domain') -and -not [string]::IsNullOrWhiteSpace([string]$argsDict['domain'])) {
                    $synArgs['Domain'] = [string]$argsDict['domain']
                }
                if ($argsDict.Contains('identityMode') -and -not [string]::IsNullOrWhiteSpace([string]$argsDict['identityMode'])) {
                    $im = [string]$argsDict['identityMode']
                    if ($im -cnotin @('bespoke', 'family', 'utility-lite')) { throw 'MCP_INVALID_IDENTITY_MODE' }
                    $synArgs['IdentityMode'] = $im
                }
                Invoke-DfDesignSynthesize @synArgs
                break
            }

            'design_compile_tokens_preview' {
                $cpRoot = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
                $cmpArgs = @{ ControlPlaneRoot = $cpRoot; IncludeFileContents = $true }
                if ($argsDict.Contains('dnaJson') -and -not [string]::IsNullOrWhiteSpace([string]$argsDict['dnaJson'])) {
                    $cmpArgs['DnaJson'] = [string]$argsDict['dnaJson']
                } elseif ($argsDict.Contains('archetype') -and -not [string]::IsNullOrWhiteSpace([string]$argsDict['archetype'])) {
                    $cmpArgs['Archetype'] = [string]$argsDict['archetype']
                } else {
                    throw 'MCP_DESIGN_DNA_OR_ARCHETYPE_REQUIRED'
                }
                if ($argsDict.Contains('projectId') -and -not [string]::IsNullOrWhiteSpace([string]$argsDict['projectId'])) {
                    $cmpArgs['ProjectId'] = [string]$argsDict['projectId']
                }
                if ($argsDict.Contains('targets') -and -not [string]::IsNullOrWhiteSpace([string]$argsDict['targets'])) {
                    $cmpArgs['Targets'] = [string]$argsDict['targets']
                }
                $bundle = Invoke-DfDesignCompileDna @cmpArgs
                $fileSummaries = [ordered]@{}
                foreach ($prop in $bundle.files.PSObject.Properties) {
                    $txt = [string]$prop.Value
                    $fileSummaries[$prop.Name] = [ordered]@{
                        bytes   = $script:McpUtf8.GetByteCount($txt)
                        preview = if ($txt.Length -gt 800) { $txt.Substring(0, 800) } else { $txt }
                    }
                }
                [ordered]@{
                    ok                = [bool]$bundle.ok
                    schema            = [string]$bundle.schema
                    projectId         = [string]$bundle.projectId
                    archetype         = [string]$bundle.archetype
                    vectorHash        = [string]$bundle.vectorHash
                    contrastAllPassed = [bool]$bundle.contrastAllPassed
                    contrastPairs     = [int]$bundle.contrastPairs
                    tokenCount        = [int]$bundle.tokenCount
                    cssBytes          = [int]$bundle.cssBytes
                    files             = $fileSummaries
                }
                break
            }

            'design_catalog_search' {
                if (-not $argsDict.Contains('query') -or [string]::IsNullOrWhiteSpace([string]$argsDict['query'])) {
                    throw 'MCP_DESIGN_QUERY_REQUIRED'
                }
                $cpRoot = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
                Search-DfDesignCatalog -ControlPlaneRoot $cpRoot -Query ([string]$argsDict['query'])
                break
            }

            'design_registry_list' {
                $cpRoot = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
                $regArgs = @{ ControlPlaneRoot = $cpRoot }
                if ($argsDict.Contains('category') -and -not [string]::IsNullOrWhiteSpace([string]$argsDict['category'])) {
                    $cat = [string]$argsDict['category']
                    if ($cat -cnotin @('foundation', 'input', 'feedback', 'navigation', 'data', 'ai-native')) { throw 'MCP_INVALID_DESIGN_CATEGORY' }
                    $regArgs['Category'] = $cat
                }
                if ($argsDict.Contains('maturity') -and -not [string]::IsNullOrWhiteSpace([string]$argsDict['maturity'])) {
                    $mat = [string]$argsDict['maturity']
                    if ($mat -cnotin @('draft', 'experimental', 'candidate', 'stable', 'deprecated')) { throw 'MCP_INVALID_DESIGN_MATURITY' }
                    $regArgs['Maturity'] = $mat
                }
                Get-DfDesignRegistry @regArgs
                break
            }

            'design_registry_get' {
                if (-not $argsDict.Contains('componentId') -or [string]::IsNullOrWhiteSpace([string]$argsDict['componentId'])) {
                    throw 'MCP_DESIGN_COMPONENT_REQUIRED'
                }
                $plat = 'web'
                if ($argsDict.Contains('platform') -and -not [string]::IsNullOrWhiteSpace([string]$argsDict['platform'])) {
                    $plat = [string]$argsDict['platform']
                    if ($plat -cnotin @('web', 'webview2', 'flutter')) { throw 'MCP_INVALID_DESIGN_PLATFORM' }
                }
                $cpRoot = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
                Get-DfDesignComponent -ControlPlaneRoot $cpRoot -ComponentId ([string]$argsDict['componentId']) -Platform $plat
                break
            }

            'design_validate_uispec' {
                if (-not $argsDict.Contains('uiSpecJson') -or [string]::IsNullOrWhiteSpace([string]$argsDict['uiSpecJson'])) {
                    throw 'MCP_DESIGN_UISPEC_REQUIRED'
                }
                $cpRoot = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
                $valArgs = @{
                    ControlPlaneRoot = $cpRoot
                    UiSpecJson       = [string]$argsDict['uiSpecJson']
                }
                if ($argsDict.Contains('dnaJson') -and -not [string]::IsNullOrWhiteSpace([string]$argsDict['dnaJson'])) {
                    $valArgs['DnaJson'] = [string]$argsDict['dnaJson']
                }
                Invoke-DfDesignValidateUiSpec @valArgs
                break
            }

            'design_audit' {
                $cpRoot = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
                $audArgs = @{
                    ControlPlaneRoot = $cpRoot
                    ProjectRoot      = $projectRoot
                }
                if ($argsDict.Contains('strict') -and (ConvertTo-McpStrictBool -Value $argsDict['strict'] -Name 'strict')) { $audArgs['Strict'] = $true }
                Invoke-DfDesignAudit @audArgs
                break
            }

            default { throw "MCP_UNKNOWN_TOOL:$Name" }
        }

        $json = ($payload | ConvertTo-Json -Depth 12) -replace "`r`n", "`n"
        $byteLen = $script:McpUtf8.GetByteCount($json)
        if ($byteLen -gt 131072) {
            throw 'MCP_OUTPUT_BUDGET_EXCEEDED'
        }
        Write-McpAuditEntry -ProjectRoot $projectRoot -AuditLogPath $auditPath -Tool $Name -CallerProject $callerProject -CallerRole $callerRole -Status 'ok' -ResponseBytes $byteLen
        return [ordered]@{
            content = @([ordered]@{ type = 'text'; text = $json })
            isError = $false
        }
    } catch {
        $rawErr = [string]$_.Exception.Message
        $errCode = if ($rawErr -match '\A[A-Z][A-Z0-9_]+(?::[A-Za-z0-9_./-]+)?\z' -and $rawErr.Length -le 160 -and -not $rawErr.Contains('..')) { $rawErr } else { 'MCP_INTERNAL_ERROR' }
        if (-not [string]::IsNullOrWhiteSpace($projectRoot)) {
            try {
                Write-McpAuditEntry -ProjectRoot $projectRoot -AuditLogPath $auditPath -Tool $Name -CallerProject $callerProject -CallerRole $callerRole -Status 'error' -ErrorCode $errCode
            } catch {}
        }
        return [ordered]@{
            content = @([ordered]@{ type = 'text'; text = (@{ error = $errCode } | ConvertTo-Json -Compress) })
            isError = $true
        }
    }
}
