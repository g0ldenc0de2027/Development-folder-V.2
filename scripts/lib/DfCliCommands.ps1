#Requires -Version 7.6
# Extracted from scripts/df.ps1 (Wave 12 / T-438): kb, gate, spec, pr, handover, backup, and template handlers.
$dfScriptsRoot = Split-Path -Parent $PSScriptRoot
switch ($commandKey) {
    'kb' {
        $kbSub = if ($rest.Count -gt 0) { ([string]$rest[0]).Trim().ToLowerInvariant() } else { 'check' }
        $kbSubRest = @(if ($rest.Count -gt 1) { $rest[1..($rest.Count - 1)] })
        if ($kbSub -in @('capabilities', 'ingest')) {
            Import-Module (Join-Path $dfScriptsRoot 'lib/KbIngest.psm1') -Global -Force
            switch ($kbSub) {
                'capabilities' {
                    $parsed = Parse-CliTokens -Tokens $kbSubRest -SwitchFlags @('Json')
                    if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                    $caps = Get-KbIngestCapabilities
                    Write-OutputResult -Data $caps -AsJson ([bool]$parsed.Switches['Json'])
                    break
                }
                'ingest' {
                    $parsed = Parse-CliTokens -Tokens $kbSubRest -SwitchFlags @('DryRun', 'Json') -ValueFlags @('Path', 'Title', 'Scope', 'Author', 'Runtime', 'ProjectRoot')
                    if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                    if (-not $parsed.Values.Contains('Path')) { Fail 'DF_KB_INGEST_PATH_REQUIRED' }
                    $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
                    $iArgs = @{
                        ProjectRoot = $ctx.ProjectRoot
                        Path        = [string]$parsed.Values['Path']
                    }
                    if ($parsed.Values.Contains('Title')) { $iArgs['Title'] = [string]$parsed.Values['Title'] }
                    if ($parsed.Values.Contains('Scope')) { $iArgs['Scope'] = [string]$parsed.Values['Scope'] }
                    if ($parsed.Values.Contains('Author')) { $iArgs['Author'] = [string]$parsed.Values['Author'] }
                    if ($parsed.Values.Contains('Runtime')) { $iArgs['Runtime'] = [string]$parsed.Values['Runtime'] }
                    if ($parsed.Switches['DryRun']) { $iArgs['DryRun'] = $true }
                    $res = Invoke-KbSafeIngest @iArgs
                    Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
                    break
                }
            }
            break
        }
        if ($kbSub -in @('index', 'recall', 'graph', 'reflect', 'radar', 'brief', 'accept', 'capture', 'promote', 'inbox')) {
            Import-Module (Join-Path $dfScriptsRoot 'lib/KbIndex.psm1') -Force
            switch ($kbSub) {
                'capture' {
                    $parsed = Parse-CliTokens -Tokens $kbSubRest -SwitchFlags @('Json') -ValueFlags @('Title', 'Text', 'Source', 'Scope', 'Author', 'Runtime', 'ProjectRoot')
                    if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                    foreach ($req in @('Title', 'Text', 'Source', 'Scope', 'Author', 'Runtime')) {
                        if (-not $parsed.Values.Contains($req)) { Fail "DF_KB_CAPTURE_MISSING:$req" }
                    }
                    $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
                    $res = Invoke-KbCaptureDraft `
                        -ProjectRoot $ctx.ProjectRoot `
                        -Title ([string]$parsed.Values['Title']) `
                        -Text ([string]$parsed.Values['Text']) `
                        -Source ([string]$parsed.Values['Source']) `
                        -Scope ([string]$parsed.Values['Scope']) `
                        -Author ([string]$parsed.Values['Author']) `
                        -Runtime ([string]$parsed.Values['Runtime'])
                    Write-OutputResult -Data $res -AsJson $true
                    break
                }
                'index' {
                    $parsed = Parse-CliTokens -Tokens $kbSubRest -SwitchFlags @('Json') -ValueFlags @('ProjectRoot', 'IndexPath')
                    if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                    $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
                    $idxArgs = @{ ProjectRoot = $ctx.ProjectRoot }
                    if ($parsed.Values.Contains('IndexPath')) { $idxArgs['IndexPath'] = [string]$parsed.Values['IndexPath'] }
                    $res = Build-KbIndex @idxArgs
                    Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
                    break
                }
                'recall' {
                    $parsed = Parse-CliTokens -Tokens $kbSubRest -SwitchFlags @('AllowRestricted', 'IncludeWithdrawn', 'IncludeDrafts', 'IncludeShared', 'RequireSharedKb', 'Json') -ValueFlags @('Query', 'SharedRoot', 'AsOf', 'CallerProjectId', 'CallerRole', 'EntityId', 'Limit', 'MaxOutputBytes', 'TokenBudget', 'ProjectRoot', 'IndexPath')
                    if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                    if (-not $parsed.Values.Contains('Query')) { Fail 'DF_KB_QUERY_REQUIRED' }
                    $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
                    $strictShared = [bool]$parsed.Switches['RequireSharedKb'] -or ([Environment]::GetEnvironmentVariable('DF_REQUIRE_SHARED_KB') -ceq '1')
                    $resolvedStrictRoot = $null
                    if ($strictShared) {
                        $explicitSr = if ($parsed.Values.Contains('SharedRoot')) { [string]$parsed.Values['SharedRoot'] } else { '' }
                        $resolvedStrictRoot = Assert-KbSharedRequired -ProjectRoot $ctx.ProjectRoot -SharedRoot $explicitSr
                    }
                    $sArgs = @{
                        ProjectRoot = $ctx.ProjectRoot
                        Query       = [string]$parsed.Values['Query']
                    }
                    if ($parsed.Values.Contains('AsOf')) { $sArgs['AsOf'] = [string]$parsed.Values['AsOf'] }
                    if ($parsed.Values.Contains('CallerProjectId')) { $sArgs['CallerProjectId'] = [string]$parsed.Values['CallerProjectId'] }
                    if ($parsed.Values.Contains('CallerRole')) { $sArgs['CallerRole'] = [string]$parsed.Values['CallerRole'] }
                    if ($parsed.Values.Contains('EntityId')) { $sArgs['EntityId'] = [string]$parsed.Values['EntityId'] }
                    if ($parsed.Values.Contains('Limit')) { $sArgs['Limit'] = [int]$parsed.Values['Limit'] }
                    if ($parsed.Values.Contains('MaxOutputBytes')) { $sArgs['MaxOutputBytes'] = [int]$parsed.Values['MaxOutputBytes'] }
                    if ($parsed.Values.Contains('TokenBudget')) { $sArgs['TokenBudget'] = [int]$parsed.Values['TokenBudget'] }
                    if ($parsed.Values.Contains('IndexPath')) { $sArgs['IndexPath'] = [string]$parsed.Values['IndexPath'] }
                    if ($parsed.Switches['AllowRestricted']) { $sArgs['AllowRestricted'] = $true }
                    if ($parsed.Switches['IncludeWithdrawn']) { $sArgs['IncludeWithdrawn'] = $true }
                    if ($parsed.Switches['IncludeDrafts']) { $sArgs['IncludeDrafts'] = $true }
                    if ($strictShared -or $parsed.Switches['IncludeShared'] -or $parsed.Values.Contains('SharedRoot')) {
                        if ($strictShared -or $parsed.Switches['IncludeShared']) { $sArgs['IncludeShared'] = $true }
                        if ($parsed.Values.Contains('SharedRoot')) {
                            $sArgs['SharedRoot'] = [string]$parsed.Values['SharedRoot']
                        } elseif (-not [string]::IsNullOrWhiteSpace($resolvedStrictRoot)) {
                            $sArgs['SharedRoot'] = $resolvedStrictRoot
                        }
                        $res = Search-KbFederated @sArgs
                    } else {
                        $res = Search-KbIndex @sArgs
                    }
                    Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
                    break
                }
                'graph' {
                    $parsed = Parse-CliTokens -Tokens $kbSubRest -SwitchFlags @('AllowRestricted', 'Json') -ValueFlags @('EntityId', 'AsOf', 'CallerProjectId', 'CallerRole', 'MaxDepth', 'Hops', 'MaxPaths', 'ProjectRoot', 'IndexPath')
                    if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                    if (-not $parsed.Values.Contains('EntityId')) { Fail 'DF_KB_ENTITY_REQUIRED' }
                    $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
                    $gArgs = @{
                        ProjectRoot = $ctx.ProjectRoot
                        EntityId    = [string]$parsed.Values['EntityId']
                    }
                    if ($parsed.Values.Contains('AsOf')) { $gArgs['AsOf'] = [string]$parsed.Values['AsOf'] }
                    if ($parsed.Values.Contains('CallerProjectId')) { $gArgs['CallerProjectId'] = [string]$parsed.Values['CallerProjectId'] }
                    if ($parsed.Values.Contains('CallerRole')) { $gArgs['CallerRole'] = [string]$parsed.Values['CallerRole'] }
                    if ($parsed.Values.Contains('MaxDepth')) {
                        $gArgs['MaxDepth'] = [int]$parsed.Values['MaxDepth']
                    } elseif ($parsed.Values.Contains('Hops')) {
                        $gArgs['MaxDepth'] = [int]$parsed.Values['Hops']
                    }
                    if ($parsed.Values.Contains('MaxPaths')) { $gArgs['MaxPaths'] = [int]$parsed.Values['MaxPaths'] }
                    if ($parsed.Values.Contains('IndexPath')) { $gArgs['IndexPath'] = [string]$parsed.Values['IndexPath'] }
                    if ($parsed.Switches['AllowRestricted']) { $gArgs['AllowRestricted'] = $true }
                    $res = Get-KbGraphWalk @gArgs
                    Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
                    break
                }
                'reflect' {
                    $parsed = Parse-CliTokens -Tokens $kbSubRest -SwitchFlags @('AllowRestricted', 'Json') -ValueFlags @('AsOf', 'CallerProjectId', 'CallerRole', 'MaxBytes', 'ProjectRoot', 'IndexPath')
                    if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                    $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
                    $rArgs = @{ ProjectRoot = $ctx.ProjectRoot }
                    if ($parsed.Values.Contains('AsOf')) { $rArgs['AsOf'] = [string]$parsed.Values['AsOf'] }
                    if ($parsed.Values.Contains('CallerProjectId')) { $rArgs['CallerProjectId'] = [string]$parsed.Values['CallerProjectId'] }
                    if ($parsed.Values.Contains('CallerRole')) { $rArgs['CallerRole'] = [string]$parsed.Values['CallerRole'] }
                    if ($parsed.Values.Contains('MaxBytes')) { $rArgs['MaxBytes'] = [int]$parsed.Values['MaxBytes'] }
                    if ($parsed.Values.Contains('IndexPath')) { $rArgs['IndexPath'] = [string]$parsed.Values['IndexPath'] }
                    if ($parsed.Switches['AllowRestricted']) { $rArgs['AllowRestricted'] = $true }
                    $res = Build-KbMentalModel @rArgs
                    Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
                    break
                }
                'radar' {
                    $parsed = Parse-CliTokens -Tokens $kbSubRest -SwitchFlags @('Json') -ValueFlags @('AsOf', 'ProjectRoot', 'IndexPath')
                    if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                    $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
                    $rdArgs = @{ ProjectRoot = $ctx.ProjectRoot }
                    if ($parsed.Values.Contains('AsOf')) { $rdArgs['AsOf'] = [string]$parsed.Values['AsOf'] }
                    if ($parsed.Values.Contains('IndexPath')) { $rdArgs['IndexPath'] = [string]$parsed.Values['IndexPath'] }
                    $res = Get-KbProjectRadar @rdArgs
                    Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
                    break
                }
                'brief' {
                    $parsed = Parse-CliTokens -Tokens $kbSubRest -SwitchFlags @('AllowRestricted', 'IncludeShared', 'Json') -ValueFlags @('Query', 'EntityId', 'AsOf', 'CallerProjectId', 'CallerRole', 'SharedRoot', 'Limit', 'MaxBytes', 'ProjectRoot', 'IndexPath')
                    if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                    if (-not $parsed.Values.Contains('Query') -and -not $parsed.Values.Contains('EntityId')) { Fail 'DF_KB_BRIEF_QUERY_OR_ENTITY_REQUIRED' }
                    $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
                    $bArgs = @{ ProjectRoot = $ctx.ProjectRoot }
                    if ($parsed.Values.Contains('Query')) { $bArgs['Query'] = [string]$parsed.Values['Query'] }
                    if ($parsed.Values.Contains('EntityId')) { $bArgs['EntityId'] = [string]$parsed.Values['EntityId'] }
                    if ($parsed.Values.Contains('AsOf')) { $bArgs['AsOf'] = [string]$parsed.Values['AsOf'] }
                    if ($parsed.Values.Contains('CallerProjectId')) { $bArgs['CallerProjectId'] = [string]$parsed.Values['CallerProjectId'] }
                    if ($parsed.Values.Contains('CallerRole')) { $bArgs['CallerRole'] = [string]$parsed.Values['CallerRole'] }
                    if ($parsed.Values.Contains('SharedRoot')) { $bArgs['SharedRoot'] = [string]$parsed.Values['SharedRoot'] }
                    if ($parsed.Values.Contains('Limit')) { $bArgs['Limit'] = [int]$parsed.Values['Limit'] }
                    if ($parsed.Values.Contains('MaxBytes')) { $bArgs['MaxBytes'] = [int]$parsed.Values['MaxBytes'] }
                    if ($parsed.Values.Contains('IndexPath')) { $bArgs['IndexPath'] = [string]$parsed.Values['IndexPath'] }
                    if ($parsed.Switches['AllowRestricted']) { $bArgs['AllowRestricted'] = $true }
                    if ($parsed.Switches['IncludeShared']) { $bArgs['IncludeShared'] = $true }
                    $res = Get-KbContextualBrief @bArgs
                    Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
                    break
                }
                'accept' {
                    $parsed = Parse-CliTokens -Tokens $kbSubRest -SwitchFlags @('Json') -ValueFlags @('DraftId', 'RecordId', 'Kind', 'Supersedes', 'Classification', 'Scope', 'Audience', 'ValidFrom', 'ProjectRoot', 'IndexPath')
                    if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                    foreach ($req in @('DraftId', 'RecordId')) {
                        if (-not $parsed.Values.Contains($req)) { Fail "DF_KB_ACCEPT_MISSING:$req" }
                    }
                    $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
                    $aArgs = @{
                        ProjectRoot = $ctx.ProjectRoot
                        DraftId     = [string]$parsed.Values['DraftId']
                        RecordId    = [string]$parsed.Values['RecordId']
                    }
                    if ($parsed.Values.Contains('Kind')) { $aArgs['Kind'] = [string]$parsed.Values['Kind'] }
                    if ($parsed.Values.Contains('Supersedes')) { $aArgs['Supersedes'] = [string]$parsed.Values['Supersedes'] }
                    if ($parsed.Values.Contains('Classification')) { $aArgs['Classification'] = [string]$parsed.Values['Classification'] }
                    if ($parsed.Values.Contains('Scope')) { $aArgs['Scope'] = [string]$parsed.Values['Scope'] }
                    if ($parsed.Values.Contains('Audience')) {
                        $aArgs['Audience'] = @(([string]$parsed.Values['Audience']).Split(',') | ForEach-Object { $_.Trim() } | Where-Object { $_ })
                    }
                    if ($parsed.Values.Contains('ValidFrom')) { $aArgs['ValidFrom'] = [string]$parsed.Values['ValidFrom'] }
                    if ($parsed.Values.Contains('IndexPath')) { $aArgs['IndexPath'] = [string]$parsed.Values['IndexPath'] }
                    $res = Invoke-KbAcceptDraft @aArgs
                    Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
                    break
                }
                'promote' {
                    $parsed = Parse-CliTokens -Tokens $kbSubRest -SwitchFlags @('DryRun', 'Json') -ValueFlags @('RecordId', 'SharedRoot', 'Author', 'Audience', 'ProjectRoot')
                    if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                    if (-not $parsed.Values.Contains('RecordId')) { Fail 'DF_KB_PROMOTE_RECORD_REQUIRED' }
                    $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
                    if ([Environment]::GetEnvironmentVariable('DF_REQUIRE_SHARED_KB') -ceq '1') {
                        $explicitSr = if ($parsed.Values.Contains('SharedRoot')) { [string]$parsed.Values['SharedRoot'] } else { '' }
                        $null = Assert-KbSharedRequired -ProjectRoot $ctx.ProjectRoot -SharedRoot $explicitSr
                    }
                    $pArgs = @{
                        ProjectRoot = $ctx.ProjectRoot
                        RecordId    = [string]$parsed.Values['RecordId']
                    }
                    if ($parsed.Values.Contains('SharedRoot')) { $pArgs['SharedRoot'] = [string]$parsed.Values['SharedRoot'] }
                    if ($parsed.Values.Contains('Author')) { $pArgs['Author'] = [string]$parsed.Values['Author'] }
                    if ($parsed.Values.Contains('Audience')) { $pArgs['Audience'] = [string]$parsed.Values['Audience'] }
                    if ($parsed.Switches['DryRun']) { $pArgs['DryRun'] = $true }
                    $res = Invoke-KbPromoteProposal @pArgs
                    Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
                    break
                }
                'inbox' {
                    $inboxAct = if ($kbSubRest.Count -gt 0 -and -not ([string]$kbSubRest[0]).StartsWith('-', [StringComparison]::Ordinal)) {
                        ([string]$kbSubRest[0]).Trim().ToLowerInvariant()
                    } else { 'list' }
                    $inboxTokens = if ($kbSubRest.Count -gt 0 -and -not ([string]$kbSubRest[0]).StartsWith('-', [StringComparison]::Ordinal)) {
                        @(if ($kbSubRest.Count -gt 1) { $kbSubRest[1..($kbSubRest.Count - 1)] })
                    } else { @($kbSubRest) }
                    switch ($inboxAct) {
                        'list' {
                            $parsed = Parse-CliTokens -Tokens $inboxTokens -SwitchFlags @('Json') -ValueFlags @('ProjectRoot')
                            if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                            $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
                            $res = Get-KbInboxItems -ProjectRoot $ctx.ProjectRoot
                            Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
                            break
                        }
                        'show' {
                            $parsed = Parse-CliTokens -Tokens $inboxTokens -SwitchFlags @('Json') -ValueFlags @('DraftId', 'ProjectRoot')
                            if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                            if (-not $parsed.Values.Contains('DraftId')) { Fail 'DF_KB_INBOX_MISSING:DraftId' }
                            $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
                            $res = Get-KbInboxItem -ProjectRoot $ctx.ProjectRoot -DraftId ([string]$parsed.Values['DraftId'])
                            Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
                            break
                        }
                        'validate' {
                            $parsed = Parse-CliTokens -Tokens $inboxTokens -SwitchFlags @('Strict', 'Json') -ValueFlags @('DraftId', 'ProjectRoot')
                            if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                            $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
                            if ($parsed.Values.Contains('DraftId')) {
                                $res = Test-KbInboxItem -ProjectRoot $ctx.ProjectRoot -DraftId ([string]$parsed.Values['DraftId'])
                                Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
                                if ($parsed.Switches['Strict'] -and -not $res.valid) { Fail 'DF_KB_INBOX_INVALID' }
                            } else {
                                $listing = Get-KbInboxItems -ProjectRoot $ctx.ProjectRoot
                                $valResults = [Collections.Generic.List[object]]::new()
                                $invalidCount = 0
                                foreach ($it in $listing.items) {
                                    $v = Test-KbInboxItem -ProjectRoot $ctx.ProjectRoot -DraftId $it.draftId
                                    $valResults.Add($v)
                                    if (-not $v.valid) { $invalidCount++ }
                                }
                                $overallStatus = if ($invalidCount -eq 0 -and $listing.incompletePartCount -eq 0) { 'pass' } else { 'fail' }
                                $res = [pscustomobject][ordered]@{
                                    status              = $overallStatus
                                    checkedCount        = $valResults.Count
                                    invalidCount        = $invalidCount
                                    incompletePartCount = $listing.incompletePartCount
                                    incompleteParts     = $listing.incompleteParts
                                    results             = @($valResults)
                                }
                                Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
                                if ($parsed.Switches['Strict'] -and $overallStatus -ceq 'fail') { Fail 'DF_KB_INBOX_INVALID' }
                            }
                            break
                        }
                        'reject' {
                            $parsed = Parse-CliTokens -Tokens $inboxTokens -SwitchFlags @('Json') -ValueFlags @('DraftId', 'Reason', 'ProjectRoot')
                            if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                            foreach ($req in @('DraftId', 'Reason')) {
                                if (-not $parsed.Values.Contains($req)) { Fail "DF_KB_INBOX_MISSING:$req" }
                            }
                            $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
                            $res = Invoke-KbInboxReject -ProjectRoot $ctx.ProjectRoot -DraftId ([string]$parsed.Values['DraftId']) -Reason ([string]$parsed.Values['Reason'])
                            Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
                            break
                        }
                        default { Fail "DF_UNKNOWN_KB_INBOX_ACTION:$inboxAct" }
                    }
                    break
                }
            }
            break
        }
        $hasProjectRoot = $false
        foreach ($tok in $rest) {
            if ($tok -is [string] -and $tok -ieq '-ProjectRoot') { $hasProjectRoot = $true; break }
        }
        $kbArgs = @($rest)
        if (-not $hasProjectRoot) {
            $ctx = Resolve-ProjectContext $null
            $kbArgs += @('-ProjectRoot', $ctx.ProjectRoot)
        }
        $kbScript = Join-Path $dfScriptsRoot 'kb.ps1'
        if ($kbSub -ceq 'doctor') {
            $kbWorkRoot = if ($hasProjectRoot) {
                $prIdx = -1
                for ($ki = 0; $ki -lt $kbArgs.Count; $ki++) {
                    if ($kbArgs[$ki] -is [string] -and $kbArgs[$ki] -ieq '-ProjectRoot') { $prIdx = $ki; break }
                }
                if ($prIdx -ge 0 -and ($prIdx + 1) -lt $kbArgs.Count) { [string]$kbArgs[$prIdx + 1] } else { $dfScriptsRoot }
            } else { $ctx.ProjectRoot }
            $rawDoc = Invoke-PwshScript -ScriptPath $kbScript -ScriptArgs $kbArgs -WorkingDirectory $kbWorkRoot
            if ($rawDoc.ExitCode -ne 0) {
                if (-not [string]::IsNullOrWhiteSpace($rawDoc.StdErr)) { [Console]::Error.Write($rawDoc.StdErr) }
                $dfHandlerExit = $rawDoc.ExitCode; return
            }
            $docObj = $rawDoc.StdOut | ConvertFrom-Json -AsHashtable
            Import-Module (Join-Path $dfScriptsRoot 'lib/KbIndex.psm1') -Force
            $strictDoc = ([Environment]::GetEnvironmentVariable('DF_REQUIRE_SHARED_KB') -ceq '1')
            $sharedRootPath = $null
            $sharedResolveError = $false
            try {
                if ($strictDoc) {
                    $sharedRootPath = Assert-KbSharedRequired -ProjectRoot $kbWorkRoot
                } else {
                    $sharedRootPath = Resolve-KbSharedRoot -ProjectRoot $kbWorkRoot
                }
            } catch {
                if ($strictDoc) { throw }
                $sharedResolveError = $true
            }
            $sharedAvailable = $false
            $sharedIntegrity = if ($sharedResolveError) { 'unavailable' } else { 'not_configured' }
            $sharedRecords = $null
            $sharedProjectId = $null
            $sharedReason = if ($sharedResolveError) { 'SHARED_ROOT_RESOLVE_FAILED' } else { $null }
            $sharedSchemaVersion = $null
            $sharedSchemaState = if ($sharedResolveError) { 'unavailable' } else { 'not_configured' }
            if (-not [string]::IsNullOrWhiteSpace($sharedRootPath)) {
                $sharedAvailable = $true
                $schemaInfo = Get-KbCatalogSchemaInfo -ProjectRoot $sharedRootPath
                $sharedSchemaVersion = $schemaInfo.schemaVersion
                $sharedSchemaState = $schemaInfo.schemaState
                if (-not $schemaInfo.supported) {
                    $sharedIntegrity = $schemaInfo.schemaState
                    $sharedRecords = $null
                    $sharedReason = $schemaInfo.reason
                } else {
                    $shChk = Invoke-PwshScript -ScriptPath $kbScript -ScriptArgs @('check', '-ProjectRoot', $sharedRootPath, '-AllowSchema2') -WorkingDirectory $sharedRootPath
                    if ($shChk.ExitCode -eq 0) {
                        try {
                            $shObj = $shChk.StdOut | ConvertFrom-Json
                            $sharedIntegrity = [string]$shObj.result.integrity
                            $sharedRecords = [int]$shObj.result.records
                            $sharedProjectId = [string]$shObj.result.projectId
                            $sharedReason = $null
                        } catch {
                            $sharedIntegrity = 'error'
                            $sharedRecords = $null
                            $sharedReason = 'KB_CHECK_PARSE_ERROR'
                        }
                    } else {
                        $sharedIntegrity = 'unavailable'
                        $sharedRecords = $null
                        $sharedReason = 'KB_CHECK_FAILED'
                    }
                }
            }
            $docObj['result']['federation'] = [ordered]@{
                engine              = 'KbIndex.psm1'
                recallSupported     = $true
                promoteSupported    = $true
                sharedRoot          = $sharedRootPath
                sharedAvailable     = $sharedAvailable
                sharedIntegrity     = $sharedIntegrity
                sharedRecords       = $sharedRecords
                sharedProjectId     = $sharedProjectId
                sharedSchemaVersion = $sharedSchemaVersion
                sharedSchemaState   = $sharedSchemaState
                sharedReason        = $sharedReason
                trustNote           = 'integrity_verified_not_truth_or_identity'
            }
            $outJson = (($docObj | ConvertTo-Json -Depth 12) -replace "`r`n", "`n").TrimEnd() + "`n"
            Write-Utf8Stdout $outJson
            break
        }
        & (Get-Process -Id $PID).Path -NoLogo -NoProfile -NonInteractive -File $kbScript @kbArgs
        if ($LASTEXITCODE -ne 0) { $dfHandlerExit = $LASTEXITCODE; return }
        break
    }

    'gate' {
        $parsed = Parse-CliTokens -Tokens $rest -SwitchFlags @('Quick', 'Full', 'PushSize', 'Spec', 'SpecConverge', 'Intake', 'Contract', 'Lifecycle', 'Oracle', 'AgenticSbom', 'Capabilities', 'HighTrust', 'Design', 'LocalCi', 'TrackedEol', 'ZeQuick', 'ProjectCi', 'DesktopInstaller', 'SastCanaries', 'ReleaseCheck', 'SecurityWatch', 'OfflineOnly', 'RequireSemgrep', 'DryRun', 'RequireEvidenceReports', 'Strict', 'Json') -ValueFlags @('ProjectRoot', 'BaseRef', 'PushRange', 'MaxBlobBytes', 'MaxTotalBytes', 'SpecPath', 'TraceabilityPath', 'AcceptanceDir', 'AssumptionsPath', 'ProtocolPath', 'QuestionsPath', 'GlossaryPath', 'ContractPath', 'RiskProfile', 'StatePath', 'TargetState', 'TargetPaths', 'TrustedApprovalKeysPath', 'EvidenceDir', 'SarifOutPath', 'LocalCiAction', 'LocalCiTarget', 'LocalCiMode', 'LocalCiReport', 'LocalCiPin', 'LocalCiFilter', 'OutDir', 'TempRoot', 'RulesPath', 'Version', 'PreviousVersion', 'Remote', 'PolicyPath', 'WatchRoot', 'ApproveProjectPath', 'RevokeProjectPath', 'BaselineReportPath', 'ReportDir')
        if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
        $modeCount = @($parsed.Switches['Quick'], $parsed.Switches['Full'], $parsed.Switches['PushSize'], $parsed.Switches['Spec'], $parsed.Switches['SpecConverge'], $parsed.Switches['Intake'], $parsed.Switches['Contract'], $parsed.Switches['Lifecycle'], $parsed.Switches['Oracle'], $parsed.Switches['AgenticSbom'], $parsed.Switches['Capabilities'], $parsed.Switches['HighTrust'], $parsed.Switches['Design'], $parsed.Switches['LocalCi'], $parsed.Switches['TrackedEol'], $parsed.Switches['ZeQuick'], $parsed.Switches['ProjectCi'], $parsed.Switches['DesktopInstaller'], $parsed.Switches['SastCanaries'], $parsed.Switches['ReleaseCheck'], $parsed.Switches['SecurityWatch'] | Where-Object { $_ }).Count
        if ($modeCount -gt 1) { Fail 'DF_GATE_CONFLICTING_MODES' }
        $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
        if (-not $parsed.Switches['Capabilities']) { Assert-NotBareAdminRoot $ctx }
        if ($parsed.Switches['Full']) {
            $candidateQg = Join-Path $ctx.ProjectRoot 'scripts/quality-gate.ps1'
            $qgPath = if ([IO.File]::Exists($candidateQg)) { $candidateQg } else { Join-Path $dfScriptsRoot 'quality-gate.ps1' }
            Push-Location -LiteralPath $ctx.ProjectRoot
            try {
                if ($parsed.Switches['Json']) {
                    $prevEap = $ErrorActionPreference
                    $prevNativeEap = if (Test-Path Variable:PSNativeCommandUseErrorActionPreference) { $PSNativeCommandUseErrorActionPreference } else { $null }
                    try {
                        $ErrorActionPreference = 'Continue'
                        if ($null -ne $prevNativeEap) { $PSNativeCommandUseErrorActionPreference = $false }
                        $qgOut = @(& (Get-Process -Id $PID).Path -NoLogo -NoProfile -NonInteractive -File $qgPath 2>&1 | ForEach-Object { [string]$_ })
                        $qgRc = $LASTEXITCODE
                    } finally {
                        $ErrorActionPreference = $prevEap
                        if ($null -ne $prevNativeEap) { $PSNativeCommandUseErrorActionPreference = $prevNativeEap }
                    }
                    Write-OutputResult -Data ([ordered]@{
                        status   = if ($qgRc -eq 0) { 'pass' } else { 'fail' }
                        mode     = 'full'
                        exitCode = $qgRc
                        gatePath = $qgPath
                        lines    = @($qgOut)
                    }) -AsJson $true
                    if ($qgRc -ne 0) { $dfHandlerExit = $qgRc; return }
                } else {
                    & (Get-Process -Id $PID).Path -NoLogo -NoProfile -NonInteractive -File $qgPath
                    if ($LASTEXITCODE -ne 0) { $dfHandlerExit = $LASTEXITCODE; return }
                }
            } finally {
                Pop-Location
            }
        } elseif ($parsed.Switches['PushSize']) {
            $global:LASTEXITCODE = 0
            $psArgs = @{ RepositoryRoot = $ctx.ProjectRoot }
            if ($parsed.Values.Contains('BaseRef')) { $psArgs['BaseRef'] = Assert-SafeGitRef -RefValue ([string]$parsed.Values['BaseRef']) -ErrorCode 'DF_INVALID_BASEREF' }
            if ($parsed.Values.Contains('PushRange')) { $psArgs['PushRange'] = [string]$parsed.Values['PushRange'] }
            if ($parsed.Values.Contains('MaxBlobBytes')) { $psArgs['MaxBlobBytes'] = [long]$parsed.Values['MaxBlobBytes'] }
            if ($parsed.Values.Contains('MaxTotalBytes')) { $psArgs['MaxTotalBytes'] = [long]$parsed.Values['MaxTotalBytes'] }
            if ($parsed.Switches['Json']) { $psArgs['Json'] = $true }
            & (Join-Path $dfScriptsRoot 'verify-push-size.ps1') @psArgs
            if ($LASTEXITCODE -ne 0) { $dfHandlerExit = $LASTEXITCODE; return }
        } elseif ($parsed.Switches['Spec']) {
            Import-Module (Join-Path $dfScriptsRoot 'lib/SpecEngine.psm1') -Force
            $spArgs = @{ ProjectRoot = $ctx.ProjectRoot }
            if ($parsed.Values.Contains('SpecPath')) { $spArgs['SpecPath'] = [string]$parsed.Values['SpecPath'] }
            if ($parsed.Values.Contains('TraceabilityPath')) { $spArgs['TraceabilityPath'] = [string]$parsed.Values['TraceabilityPath'] }
            if ($parsed.Values.Contains('AcceptanceDir')) { $spArgs['AcceptanceDir'] = [string]$parsed.Values['AcceptanceDir'] }
            if ($parsed.Values.Contains('AssumptionsPath')) { $spArgs['AssumptionsPath'] = [string]$parsed.Values['AssumptionsPath'] }
            if ($parsed.Values.Contains('RiskProfile')) { $spArgs['RiskProfile'] = [string]$parsed.Values['RiskProfile'] }
            if ($parsed.Switches['Strict']) { $spArgs['Strict'] = $true }
            $spRes = Invoke-DfSpecLint @spArgs
            Write-OutputResult -Data $spRes -AsJson ([bool]$parsed.Switches['Json'])
            if ($spRes.status -ceq 'fail') { Fail 'DF_SPEC_LINT_FAILED' }
        } elseif ($parsed.Switches['SpecConverge']) {
            Import-Module (Join-Path $dfScriptsRoot 'lib/SpecEngine.psm1') -Force
            $cvArgs = @{ ProjectRoot = $ctx.ProjectRoot }
            if ($parsed.Values.Contains('SpecPath')) { $cvArgs['SpecPath'] = [string]$parsed.Values['SpecPath'] }
            if ($parsed.Values.Contains('TraceabilityPath')) { $cvArgs['TraceabilityPath'] = [string]$parsed.Values['TraceabilityPath'] }
            if ($parsed.Values.Contains('AcceptanceDir')) { $cvArgs['AcceptanceDir'] = [string]$parsed.Values['AcceptanceDir'] }
            if ($parsed.Values.Contains('BaseRef')) { $cvArgs['BaseRef'] = Assert-SafeGitRef -RefValue ([string]$parsed.Values['BaseRef']) -ErrorCode 'DF_INVALID_BASEREF' }
            if ($parsed.Values.Contains('EvidenceDir')) { $cvArgs['EvidenceDir'] = [string]$parsed.Values['EvidenceDir'] }
            if ($parsed.Switches['RequireEvidenceReports']) { $cvArgs['RequireEvidenceReports'] = $true }
            if ($parsed.Switches['Strict']) { $cvArgs['Strict'] = $true }
            $cvRes = Invoke-DfSpecConverge @cvArgs
            Write-OutputResult -Data $cvRes -AsJson ([bool]$parsed.Switches['Json'])
            if ($cvRes.status -ceq 'fail' -or ($parsed.Switches['Strict'] -and $cvRes.status -ceq 'drift')) { Fail 'DF_SPEC_CONVERGE_FAILED' }
        } elseif ($parsed.Switches['Intake']) {
            Import-Module (Join-Path $dfScriptsRoot 'lib/SpecEngine.psm1') -Force
            $inArgs = @{ ProjectRoot = $ctx.ProjectRoot }
            if ($parsed.Values.Contains('ProtocolPath')) { $inArgs['ProtocolPath'] = [string]$parsed.Values['ProtocolPath'] }
            if ($parsed.Values.Contains('QuestionsPath')) { $inArgs['QuestionsPath'] = [string]$parsed.Values['QuestionsPath'] }
            if ($parsed.Values.Contains('AssumptionsPath')) { $inArgs['AssumptionsPath'] = [string]$parsed.Values['AssumptionsPath'] }
            if ($parsed.Values.Contains('GlossaryPath')) { $inArgs['GlossaryPath'] = [string]$parsed.Values['GlossaryPath'] }
            if ($parsed.Values.Contains('RiskProfile')) { $inArgs['RiskProfile'] = [string]$parsed.Values['RiskProfile'] }
            if ($parsed.Switches['Strict']) { $inArgs['Strict'] = $true }
            $inRes = Invoke-DfIntakeAudit @inArgs
            Write-OutputResult -Data $inRes -AsJson ([bool]$parsed.Switches['Json'])
            if ($inRes.status -ceq 'fail') { Fail 'DF_INTAKE_AUDIT_FAILED' }
        } elseif ($parsed.Switches['Contract']) {
            Import-Module (Join-Path $dfScriptsRoot 'lib/SpecEngine.psm1') -Force
            $ctArgs = @{ ProjectRoot = $ctx.ProjectRoot }
            if ($parsed.Values.Contains('ContractPath')) { $ctArgs['ContractPath'] = [string]$parsed.Values['ContractPath'] }
            if ($parsed.Switches['Strict']) { $ctArgs['Strict'] = $true }
            $ctRes = Invoke-DfContractAudit @ctArgs
            Write-OutputResult -Data $ctRes -AsJson ([bool]$parsed.Switches['Json'])
            if ($ctRes.status -ceq 'fail') { Fail 'DF_CONTRACT_AUDIT_FAILED' }
        } elseif ($parsed.Switches['Lifecycle']) {
            Import-Module (Join-Path $dfScriptsRoot 'lib/SpecEngine.psm1') -Force
            $lcArgs = @{ ProjectRoot = $ctx.ProjectRoot }
            if ($parsed.Values.Contains('StatePath')) { $lcArgs['StatePath'] = [string]$parsed.Values['StatePath'] }
            if ($parsed.Values.Contains('TargetState')) { $lcArgs['TargetState'] = [string]$parsed.Values['TargetState'] }
            if ($parsed.Values.Contains('TrustedApprovalKeysPath')) { $lcArgs['TrustedApprovalKeysPath'] = [string]$parsed.Values['TrustedApprovalKeysPath'] }
            $lcRes = Get-DfLifecycleStatus @lcArgs
            Write-OutputResult -Data $lcRes -AsJson ([bool]$parsed.Switches['Json'])
            if ($lcRes.status -ceq 'fail') { Fail 'DF_LIFECYCLE_CHECK_FAILED' }
        } elseif ($parsed.Switches['Oracle']) {
            Import-Module (Join-Path $dfScriptsRoot 'lib/StudioWorkflow.psm1') -Force
            $orArgs = @{ ProjectRoot = $ctx.ProjectRoot }
            if ($parsed.Values.Contains('TargetPaths') -and -not [string]::IsNullOrWhiteSpace([string]$parsed.Values['TargetPaths'])) {
                $orArgs['TargetPaths'] = @(([string]$parsed.Values['TargetPaths']).Split(',') | ForEach-Object { $_.Trim() } | Where-Object { $_ })
            }
            if ($parsed.Switches['Strict']) { $orArgs['Strict'] = $true }
            $orRes = Invoke-DfTestOracleAudit @orArgs
            Write-OutputResult -Data $orRes -AsJson ([bool]$parsed.Switches['Json'])
            if ($orRes.status -ceq 'fail' -or ($parsed.Switches['Strict'] -and $orRes.status -ceq 'NOT_COVERED')) { Fail 'DF_ORACLE_AUDIT_FAILED' }
        } elseif ($parsed.Switches['AgenticSbom']) {
            Import-Module (Join-Path $dfScriptsRoot 'lib/StudioWorkflow.psm1') -Force
            $asRes = Get-DfAgenticSbom -ProjectRoot $ctx.ProjectRoot
            Write-OutputResult -Data $asRes -AsJson ([bool]$parsed.Switches['Json'])
        } elseif ($parsed.Switches['Capabilities']) {
            Import-Module (Join-Path $dfScriptsRoot 'lib/StudioWorkflow.psm1') -Force
            $capRes = Get-DfCapabilityRegistry -ProjectRoot $ctx.ProjectRoot
            Write-OutputResult -Data $capRes -AsJson ([bool]$parsed.Switches['Json'])
        } elseif ($parsed.Switches['HighTrust']) {
            Import-Module (Join-Path $dfScriptsRoot 'lib/StudioWorkflow.psm1') -Force
            $htArgs = @{ RepositoryRoot = $ctx.ProjectRoot }
            if ($parsed.Values.Contains('BaseRef')) { $htArgs['BaseRef'] = Assert-SafeGitRef -RefValue ([string]$parsed.Values['BaseRef']) -ErrorCode 'DF_INVALID_BASEREF' }
            $htRes = Test-DfHighTrustChange @htArgs
            Write-OutputResult -Data $htRes -AsJson ([bool]$parsed.Switches['Json'])
        } elseif ($parsed.Switches['Design']) {
            Import-Module (Join-Path $dfScriptsRoot 'lib/DesignEngine.psm1') -Force
            $dsArgs = @{
                ControlPlaneRoot = (Split-Path -Parent $dfScriptsRoot)
                ProjectRoot      = $ctx.ProjectRoot
            }
            if ($parsed.Switches['Strict']) { $dsArgs['Strict'] = $true }
            if ($parsed.Values.Contains('SarifOutPath')) { $dsArgs['SarifOutPath'] = [string]$parsed.Values['SarifOutPath'] }
            $dsRes = Invoke-DfDesignAudit @dsArgs
            Write-OutputResult -Data $dsRes -AsJson ([bool]$parsed.Switches['Json'])
            if ($dsRes.status -ceq 'fail') { Fail 'DF_DESIGN_GATE_FAILED' }
        } elseif ($parsed.Switches['LocalCi']) {
            $lcAction = if ($parsed.Values.Contains('LocalCiAction')) { ([string]$parsed.Values['LocalCiAction']).Trim().ToLowerInvariant() } else { 'status' }
            $lcEntries = [ordered]@{
                studio          = Join-Path $dfScriptsRoot 'local-ci/studio.mjs'
                'offline-matrix' = Join-Path $dfScriptsRoot 'local-ci/offline-matrix.mjs'
                install         = Join-Path $dfScriptsRoot 'local-ci/install.mjs'
            }
            if ($lcAction -ceq 'status') {
                $available = [ordered]@{}
                foreach ($k in $lcEntries.Keys) { $available[$k] = [IO.File]::Exists($lcEntries[$k]) }
                $lcStatus = if (@($available.Values | Where-Object { -not $_ }).Count -eq 0) { 'ready' } else { 'incomplete' }
                Write-OutputResult -Data ([ordered]@{
                    mode        = 'local-ci'
                    action      = 'status'
                    status      = $lcStatus
                    entrypoints = $available
                }) -AsJson ([bool]$parsed.Switches['Json'])
                if ($lcStatus -cne 'ready') { $dfHandlerExit = 1; return }
            } elseif ($lcEntries.Contains($lcAction)) {
                $lcScript = $lcEntries[$lcAction]
                if (-not [IO.File]::Exists($lcScript)) { Fail "DF_LOCAL_CI_ENTRY_MISSING:$lcAction" }
                $lcArgs = @()
                if ($lcAction -ceq 'studio') {
                    if (-not $parsed.Values.Contains('LocalCiMode') -or -not $parsed.Values.Contains('LocalCiTarget')) {
                        Fail 'DF_LOCAL_CI_ARGS_REQUIRED:studio requires -LocalCiMode (demo|show|serve) and -LocalCiTarget <pilot.sqlite>'
                    }
                    $lcMode = ([string]$parsed.Values['LocalCiMode']).Trim().ToLowerInvariant()
                    if ($lcMode -ceq 'serve') { Fail 'DF_LOCAL_CI_SERVE_INTERACTIVE_ONLY: run node scripts/local-ci/studio.mjs serve <pilot.sqlite> directly' }
                    if ($lcMode -cnotin @('demo', 'show')) { Fail "DF_LOCAL_CI_INVALID_MODE:$lcMode" }
                    $lcArgs = @($lcMode, [string]$parsed.Values['LocalCiTarget'])
                    if ($parsed.Values.Contains('LocalCiReport')) { $lcArgs += [string]$parsed.Values['LocalCiReport'] }
                } elseif ($lcAction -ceq 'offline-matrix') {
                    if (-not $parsed.Values.Contains('LocalCiTarget') -or -not $parsed.Values.Contains('LocalCiReport') -or -not $parsed.Values.Contains('LocalCiPin')) {
                        Fail 'DF_LOCAL_CI_ARGS_REQUIRED:offline-matrix requires -LocalCiTarget <root> -LocalCiReport <matrix.json> -LocalCiPin <sha256>'
                    }
                    $lcArgs = @([string]$parsed.Values['LocalCiTarget'], [string]$parsed.Values['LocalCiReport'], [string]$parsed.Values['LocalCiPin'])
                    if ($parsed.Values.Contains('LocalCiFilter')) { $lcArgs += [string]$parsed.Values['LocalCiFilter'] }
                } elseif ($lcAction -ceq 'install') {
                    if (-not $parsed.Values.Contains('LocalCiTarget') -or -not $parsed.Values.Contains('LocalCiMode')) {
                        Fail 'DF_LOCAL_CI_ARGS_REQUIRED:install requires -LocalCiTarget <projectDir> and -LocalCiMode (--check|--install)'
                    }
                    $lcInstMode = ([string]$parsed.Values['LocalCiMode']).Trim()
                    if ($lcInstMode -cnotin @('--check', '--install')) { Fail "DF_LOCAL_CI_INVALID_MODE:$lcInstMode" }
                    $lcArgs = @([string]$parsed.Values['LocalCiTarget'], $lcInstMode)
                }
                $lcRes = Invoke-NodeJsonScript -ScriptPath $lcScript -ScriptArgs $lcArgs -WorkingDirectory $ctx.ProjectRoot
                if ($lcRes.ExitCode -ne 0) { Fail ("DF_LOCAL_CI_FAILED:$lcAction`:exit=$($lcRes.ExitCode)") }
                $lcOut = if ($null -ne $lcRes.StdOut) { ([string]$lcRes.StdOut).Trim() } else { '' }
                Write-OutputResult -Data ([ordered]@{ mode = 'local-ci'; action = $lcAction; status = 'pass'; output = $lcOut }) -AsJson ([bool]$parsed.Switches['Json'])
            } else {
                Fail "DF_LOCAL_CI_UNKNOWN_ACTION:$lcAction"
            }
        } elseif ($parsed.Switches['TrackedEol']) {
            $global:LASTEXITCODE = 0
            $eolOut = & (Join-Path $dfScriptsRoot 'verify-tracked-eol.ps1') -RepositoryRoot $ctx.ProjectRoot
            if ($LASTEXITCODE -ne 0) { Fail "DF_TRACKED_EOL_FAILED:exit=$LASTEXITCODE" }
            Write-OutputResult -Data ([ordered]@{ mode = 'tracked-eol'; status = 'pass'; output = ($eolOut -join "`n").Trim() }) -AsJson ([bool]$parsed.Switches['Json'])
        } elseif ($parsed.Switches['ZeQuick']) {
            $global:LASTEXITCODE = 0
            $zqOut = & (Join-Path $dfScriptsRoot 'ze-quick.ps1') -RepoRoot $ctx.ProjectRoot
            if ($LASTEXITCODE -ne 0) { Fail "DF_ZE_QUICK_FAILED:exit=$LASTEXITCODE" }
            Write-OutputResult -Data ([ordered]@{ mode = 'ze-quick'; status = 'pass'; output = ($zqOut -join "`n").Trim() }) -AsJson ([bool]$parsed.Switches['Json'])
        } elseif ($parsed.Switches['ProjectCi']) {
            $global:LASTEXITCODE = 0
            $pciOut = & (Join-Path $dfScriptsRoot 'project-ci.ps1') -ProjectRoot $ctx.ProjectRoot
            if ($LASTEXITCODE -ne 0) { Fail "DF_PROJECT_CI_FAILED:exit=$LASTEXITCODE" }
            Write-OutputResult -Data ([ordered]@{ mode = 'project-ci'; status = 'pass'; output = ($pciOut -join "`n").Trim() }) -AsJson ([bool]$parsed.Switches['Json'])
        } elseif ($parsed.Switches['DesktopInstaller']) {
            if (-not $parsed.Values.Contains('OutDir')) { Fail 'DF_DESKTOP_INSTALLER_OUTDIR_REQUIRED' }
            $global:LASTEXITCODE = 0
            $diOut = & (Join-Path $dfScriptsRoot 'build-desktop-installer.ps1') -OutDir ([string]$parsed.Values['OutDir']) -Json
            if ($LASTEXITCODE -ne 0) { Fail "DF_DESKTOP_INSTALLER_FAILED:exit=$LASTEXITCODE" }
            Write-OutputResult -Data (($diOut -join "`n") | ConvertFrom-Json) -AsJson ([bool]$parsed.Switches['Json'])
        } elseif ($parsed.Switches['SastCanaries']) {
            $global:LASTEXITCODE = 0
            $scArgs = @{ RepoRoot = $ctx.ProjectRoot }
            if ($parsed.Values.Contains('TempRoot')) { $scArgs['TempRoot'] = [string]$parsed.Values['TempRoot'] }
            if ($parsed.Values.Contains('RulesPath')) { $scArgs['RulesPath'] = [string]$parsed.Values['RulesPath'] }
            if ($parsed.Switches['OfflineOnly']) { $scArgs['OfflineOnly'] = $true }
            if ($parsed.Switches['RequireSemgrep']) { $scArgs['RequireSemgrep'] = $true }
            if ($parsed.Switches['Json']) { $scArgs['Json'] = $true }
            & (Join-Path $dfScriptsRoot 'verify-sast-canaries.ps1') @scArgs
            if ($LASTEXITCODE -ne 0) { $dfHandlerExit = $LASTEXITCODE; return }
        } elseif ($parsed.Switches['ReleaseCheck']) {
            if (-not $parsed.Values.Contains('Version') -and -not $parsed.Values.Contains('PolicyPath') -and -not $parsed.Values.Contains('Remote')) {
                Fail 'DF_RELEASE_CHECK_ARGS_REQUIRED'
            }
            if ($parsed.Values.Contains('PreviousVersion') -and -not $parsed.Values.Contains('Version')) {
                Fail 'DF_RELEASE_CHECK_VERSION_REQUIRED'
            }
            Import-Module (Join-Path $dfScriptsRoot 'lib/GitBundleAndRelease.psm1') -Force
            $rcOut = [ordered]@{ schema = 'df-release-check/v1'; status = 'pass' }
            if ($parsed.Values.Contains('Version')) {
                $ver = [string]$parsed.Values['Version']
                $vCheck = Test-DfSemVer -Version $ver
                $rcOut['versionCheck'] = $vCheck
                if (-not $vCheck.valid) { Fail "DF_RELEASE_SEMVER_INVALID:$ver" }
                if ($parsed.Values.Contains('PreviousVersion')) {
                    $cmp = Compare-DfSemVer -Left $ver -Right ([string]$parsed.Values['PreviousVersion'])
                    $rcOut['semverCompare'] = $cmp
                    if ($cmp -le 0) { Fail "DF_RELEASE_SEMVER_NOT_NEWER:$ver" }
                }
            }
            if ($parsed.Values.Contains('PolicyPath') -or $parsed.Values.Contains('Remote')) {
                $rpArgs = @{ ProjectRoot = $ctx.ProjectRoot }
                if ($parsed.Values.Contains('Remote')) { $rpArgs['Remote'] = [string]$parsed.Values['Remote'] }
                if ($parsed.Values.Contains('PolicyPath')) { $rpArgs['PolicyPath'] = [string]$parsed.Values['PolicyPath'] }
                $rcOut['pushPolicy'] = Test-DfReleasePushPolicy @rpArgs
            }
            Write-OutputResult -Data $rcOut -AsJson ([bool]$parsed.Switches['Json'])
        } elseif ($parsed.Switches['SecurityWatch']) {
            $global:LASTEXITCODE = 0
            $swRoot = if ($parsed.Values.Contains('WatchRoot')) { [string]$parsed.Values['WatchRoot'] } else { $ctx.ProjectRoot }
            $swArgs = @{ Root = $swRoot }
            if ($parsed.Values.Contains('ApproveProjectPath')) { $swArgs['ApproveProjectPath'] = [string]$parsed.Values['ApproveProjectPath'] }
            if ($parsed.Values.Contains('RevokeProjectPath')) { $swArgs['RevokeProjectPath'] = [string]$parsed.Values['RevokeProjectPath'] }
            if ($parsed.Values.Contains('BaselineReportPath')) { $swArgs['BaselineReportPath'] = [string]$parsed.Values['BaselineReportPath'] }
            if ($parsed.Values.Contains('ReportDir')) { $swArgs['ReportDir'] = [string]$parsed.Values['ReportDir'] }
            if ($parsed.Switches['DryRun']) { $swArgs['DryRun'] = $true }
            if ($parsed.Switches['Json']) { $swArgs['Json'] = $true }
            & (Join-Path $dfScriptsRoot 'security-watch.ps1') @swArgs
            if ($LASTEXITCODE -ne 0) { $dfHandlerExit = $LASTEXITCODE; return }
        } else {
            $sw = [Diagnostics.Stopwatch]::StartNew()
            $scanDirs = @('scripts', 'tests') | ForEach-Object { Join-Path $ctx.ProjectRoot $_ } | Where-Object { Test-Path -LiteralPath $_ -PathType Container }
            $psFiles = if ($scanDirs) { @(Get-ChildItem -LiteralPath $scanDirs -Filter '*.ps*' -Recurse -File) } else { @() }
            foreach ($file in $psFiles) {
                $tokens = $null
                $errors = $null
                $null = [Management.Automation.Language.Parser]::ParseFile($file.FullName, [ref]$tokens, [ref]$errors)
                if ($errors.Count -gt 0) { Fail ("DF_SYNTAX_ERROR:" + $file.Name) }
            }

            $jsonCount = 0
            $jsonTargets = [Collections.Generic.List[IO.FileInfo]]::new()
            $cfgDir = Join-Path $ctx.ProjectRoot 'config'
            if (Test-Path -LiteralPath $cfgDir -PathType Container) {
                foreach ($jf in @(Get-ChildItem -LiteralPath $cfgDir -Filter '*.json' -Recurse -File)) { $jsonTargets.Add($jf) }
            }
            foreach ($relJson in @('rules/policy-lock.json', 'knowledge/catalog.json')) {
                $pJson = Join-Path $ctx.ProjectRoot $relJson
                if (Test-Path -LiteralPath $pJson -PathType Leaf) { $jsonTargets.Add([IO.FileInfo]::new($pJson)) }
            }
            foreach ($jf in $jsonTargets) {
                try { $null = [IO.File]::ReadAllText($jf.FullName, $utf8) | ConvertFrom-Json -Depth 32; $jsonCount++ }
                catch { Fail ("DF_JSON_ERROR:" + $jf.Name) }
            }

            $kbRes = Invoke-PwshScript -ScriptPath (Join-Path $dfScriptsRoot 'kb.ps1') -ScriptArgs @('check', '-ProjectRoot', $ctx.ProjectRoot) -WorkingDirectory $ctx.ProjectRoot
            $kbData = if ($kbRes.ExitCode -eq 0) { try { $kbRes.StdOut | ConvertFrom-Json } catch { $null } } else { $null }
            if ($kbRes.ExitCode -ne 0 -or $null -eq $kbData -or $kbData.result.integrity -cne 'pass') {
                Fail ("DF_KB_CHECK_FAILED:" + $kbRes.StdErr.Trim())
            }

            $mcpRes = Invoke-PwshScript -ScriptPath (Join-Path $dfScriptsRoot 'df.ps1') -ScriptArgs @('mcp', 'smoke', '-ProjectRoot', $ctx.ProjectRoot, '-Json') -WorkingDirectory $ctx.ProjectRoot
            $mcpData = if ($mcpRes.ExitCode -eq 0) { try { $mcpRes.StdOut | ConvertFrom-Json } catch { $null } } else { $null }
            if ($mcpRes.ExitCode -ne 0 -or $null -eq $mcpData -or $mcpData.status -cne 'pass') {
                Fail ("DF_MCP_SMOKE_FAILED:" + $mcpRes.StdErr.Trim())
            }
            $sw.Stop()

            $summary = [ordered]@{
                mode        = 'quick'
                status      = 'pass'
                parsedFiles = $psFiles.Count
                parsedJson  = $jsonCount
                kbCheck     = 'pass'
                mcpSmoke    = 'pass'
                mcpTools    = [int]$mcpData.toolCount
                elapsedMs   = [int][Math]::Round($sw.Elapsed.TotalMilliseconds)
            }
            Write-OutputResult -Data $summary -AsJson ([bool]$parsed.Switches['Json'])
        }
        break
    }

    'spec' {
        if ($rest.Count -lt 1) { Fail 'DF_SPEC_SUBCOMMAND_REQUIRED' }
        $sub = ([string]$rest[0]).Trim().ToLowerInvariant()
        $subRest = @(if ($rest.Count -gt 1) { $rest[1..($rest.Count - 1)] })
        Import-Module (Join-Path $dfScriptsRoot 'lib/SpecEngine.psm1') -Force

        switch ($sub) {
            'lint' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('Strict', 'Json') -ValueFlags @('ProjectRoot', 'SpecPath', 'TraceabilityPath', 'AcceptanceDir', 'AssumptionsPath', 'RiskProfile')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
                $spArgs = @{ ProjectRoot = $ctx.ProjectRoot }
                if ($parsed.Values.Contains('SpecPath')) { $spArgs['SpecPath'] = [string]$parsed.Values['SpecPath'] }
                if ($parsed.Values.Contains('TraceabilityPath')) { $spArgs['TraceabilityPath'] = [string]$parsed.Values['TraceabilityPath'] }
                if ($parsed.Values.Contains('AcceptanceDir')) { $spArgs['AcceptanceDir'] = [string]$parsed.Values['AcceptanceDir'] }
                if ($parsed.Values.Contains('AssumptionsPath')) { $spArgs['AssumptionsPath'] = [string]$parsed.Values['AssumptionsPath'] }
                if ($parsed.Values.Contains('RiskProfile')) { $spArgs['RiskProfile'] = [string]$parsed.Values['RiskProfile'] }
                if ($parsed.Switches['Strict']) { $spArgs['Strict'] = $true }
                $spRes = Invoke-DfSpecLint @spArgs
                Write-OutputResult -Data $spRes -AsJson ([bool]$parsed.Switches['Json'])
                if ($spRes.status -ceq 'fail') { Fail 'DF_SPEC_LINT_FAILED' }
                break
            }
            'converge' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('Strict', 'RequireEvidenceReports', 'Json') -ValueFlags @('ProjectRoot', 'SpecPath', 'TraceabilityPath', 'AcceptanceDir', 'BaseRef', 'EvidenceDir')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
                $cvArgs = @{ ProjectRoot = $ctx.ProjectRoot }
                if ($parsed.Values.Contains('SpecPath')) { $cvArgs['SpecPath'] = [string]$parsed.Values['SpecPath'] }
                if ($parsed.Values.Contains('TraceabilityPath')) { $cvArgs['TraceabilityPath'] = [string]$parsed.Values['TraceabilityPath'] }
                if ($parsed.Values.Contains('AcceptanceDir')) { $cvArgs['AcceptanceDir'] = [string]$parsed.Values['AcceptanceDir'] }
                if ($parsed.Values.Contains('BaseRef')) { $cvArgs['BaseRef'] = Assert-SafeGitRef -RefValue ([string]$parsed.Values['BaseRef']) -ErrorCode 'DF_INVALID_BASEREF' }
                if ($parsed.Values.Contains('EvidenceDir')) { $cvArgs['EvidenceDir'] = [string]$parsed.Values['EvidenceDir'] }
                if ($parsed.Switches['RequireEvidenceReports']) { $cvArgs['RequireEvidenceReports'] = $true }
                if ($parsed.Switches['Strict']) { $cvArgs['Strict'] = $true }
                $cvRes = Invoke-DfSpecConverge @cvArgs
                Write-OutputResult -Data $cvRes -AsJson ([bool]$parsed.Switches['Json'])
                if ($cvRes.status -ceq 'fail' -or ($parsed.Switches['Strict'] -and $cvRes.status -ceq 'drift')) { Fail 'DF_SPEC_CONVERGE_FAILED' }
                break
            }
            'scaffold-tests' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('DryRun', 'Force', 'Json') -ValueFlags @('ProjectRoot', 'Stack', 'AcceptanceDir', 'OutDir')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                if (-not $parsed.Values.Contains('Stack') -or [string]::IsNullOrWhiteSpace([string]$parsed.Values['Stack'])) { Fail 'DF_SPEC_STACK_REQUIRED' }
                $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
                $scArgs = @{
                    ProjectRoot = $ctx.ProjectRoot
                    Stack       = [string]$parsed.Values['Stack']
                }
                if ($parsed.Values.Contains('AcceptanceDir')) { $scArgs['AcceptanceDir'] = [string]$parsed.Values['AcceptanceDir'] }
                if ($parsed.Values.Contains('OutDir')) { $scArgs['OutDir'] = [string]$parsed.Values['OutDir'] }
                if ($parsed.Switches['DryRun']) { $scArgs['DryRun'] = $true }
                if ($parsed.Switches['Force']) { $scArgs['Force'] = $true }
                $scRes = New-DfGherkinTestScaffold @scArgs
                Write-OutputResult -Data $scRes -AsJson ([bool]$parsed.Switches['Json'])
                break
            }
            'context-pack' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('Json') -ValueFlags @('ProjectRoot', 'BudgetTokens', 'TaskId', 'ItemsPath', 'ItemsJson', 'OutPath')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
                $budget = 16000
                if ($parsed.Values.Contains('BudgetTokens')) {
                    $parsedBudget = 0
                    if (-not [int]::TryParse([string]$parsed.Values['BudgetTokens'], [ref]$parsedBudget) -or $parsedBudget -le 0) {
                        Fail 'DF_SPEC_INVALID_BUDGET_TOKENS'
                    }
                    $budget = $parsedBudget
                }
                $items = @()
                if ($parsed.Values.Contains('ItemsPath')) {
                    $rawItemsJson = Get-Content -LiteralPath ([string]$parsed.Values['ItemsPath']) -Raw -Encoding utf8
                    $items = @($rawItemsJson | ConvertFrom-Json)
                } elseif ($parsed.Values.Contains('ItemsJson')) {
                    $items = @(([string]$parsed.Values['ItemsJson']) | ConvertFrom-Json)
                } else {
                    $defaultItems = [Collections.Generic.List[object]]::new()
                    foreach ($rel in @('rules/RULES.md', 'spec/spec.md', 'AGENTS.md')) {
                        $cand = Join-Path $ctx.ProjectRoot $rel
                        if (Test-Path -LiteralPath $cand -PathType Leaf) {
                            $len = (Get-Item -LiteralPath $cand).Length
                            $cat = if ($rel.StartsWith('rules/')) { 'rules' } elseif ($rel.StartsWith('spec/')) { 'spec' } else { 'other' }
                            $defaultItems.Add([ordered]@{ path = $rel; category = $cat; tokens = [Math]::Max(1, [int][Math]::Ceiling($len / 4.0)) })
                        }
                    }
                    $items = @($defaultItems)
                }
                $cpArgs = @{
                    ProjectRoot  = $ctx.ProjectRoot
                    BudgetTokens = $budget
                    Items        = $items
                }
                if ($parsed.Values.Contains('TaskId')) { $cpArgs['TaskId'] = [string]$parsed.Values['TaskId'] }
                if ($parsed.Values.Contains('OutPath')) { $cpArgs['OutPath'] = [string]$parsed.Values['OutPath'] }
                $cpRes = New-DfContextBudgetManifest @cpArgs
                Write-OutputResult -Data $cpRes -AsJson ([bool]$parsed.Switches['Json'])
                if ($cpRes.status -ceq 'blocked') { Fail 'DF_BLOCKED_CONTEXT' }
                break
            }
            default { Fail "DF_UNKNOWN_SPEC_SUBCOMMAND:$sub" }
        }
        break
    }

    'pr' {
        if ($rest.Count -lt 1) { Fail 'DF_PR_SUBCOMMAND_REQUIRED' }
        $sub = ([string]$rest[0]).Trim().ToLowerInvariant()
        $subRest = @(if ($rest.Count -gt 1) { $rest[1..($rest.Count - 1)] })
        $ctx = Resolve-ProjectContext $null
        $repoCfg = Read-JsonIfExists (Join-Path $ctx.ProjectRoot 'config/github/repository.json')
        $repoSlug = if ($repoCfg) { [string]$repoCfg.repository } else { Fail 'DF_REPOSITORY_POLICY_MISSING' }

        switch ($sub) {
            'status' {
                $parsed = Parse-CliTokens -Tokens $subRest -ValueFlags @('Number')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                if ($parsed.Values.Contains('Number')) {
                    [int]$prNum = 0
                    if (-not [int]::TryParse([string]$parsed.Values['Number'], [ref]$prNum) -or $prNum -le 0) {
                        Fail 'DF_INVALID_PR_NUMBER'
                    }
                    & gh pr checks $prNum -R $repoSlug
                } else {
                    & gh pr list -R $repoSlug --state open --limit 50
                }
                if ($LASTEXITCODE -ne 0) { $dfHandlerExit = $LASTEXITCODE; return }
                break
            }
            'preflight' {
                $parsed = Parse-CliTokens -Tokens $subRest -ValueFlags @('Number', 'HeadSha', 'BaseSha', 'MergeResultSha', 'RunId')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                foreach ($req in @('Number', 'HeadSha', 'BaseSha', 'MergeResultSha', 'RunId')) {
                    if (-not $parsed.Values.Contains($req)) { Fail "DF_PREFLIGHT_MISSING:$req" }
                }
                & (Join-Path $dfScriptsRoot 'github/check-squash-preflight.ps1') `
                    -Number ([int]$parsed.Values['Number']) `
                    -HeadSha ([string]$parsed.Values['HeadSha']) `
                    -BaseSha ([string]$parsed.Values['BaseSha']) `
                    -MergeResultSha ([string]$parsed.Values['MergeResultSha']) `
                    -RunId ([string]$parsed.Values['RunId'])
                if ($LASTEXITCODE -ne 0) { $dfHandlerExit = $LASTEXITCODE; return }
                break
            }
            'merge' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('Execute') -ValueFlags @('Number', 'HeadSha', 'BaseSha', 'MergeResultSha', 'RunId')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                foreach ($req in @('Number', 'HeadSha', 'BaseSha', 'MergeResultSha', 'RunId')) {
                    if (-not $parsed.Values.Contains($req)) { Fail "DF_PR_MERGE_MISSING:$req" }
                }
                [int]$prNum = 0
                if (-not [int]::TryParse([string]$parsed.Values['Number'], [ref]$prNum) -or $prNum -le 0) { Fail 'DF_INVALID_PR_NUMBER' }
                foreach ($shaKey in @('HeadSha', 'BaseSha', 'MergeResultSha')) {
                    if ([string]$parsed.Values[$shaKey] -cnotmatch '\A[0-9a-f]{40}\z') { Fail "DF_PR_MERGE_INVALID_SHA:$shaKey" }
                }
                $mrArgs = @{
                    Number         = $prNum
                    HeadSha        = [string]$parsed.Values['HeadSha']
                    BaseSha        = [string]$parsed.Values['BaseSha']
                    MergeResultSha = [string]$parsed.Values['MergeResultSha']
                    RunId          = [string]$parsed.Values['RunId']
                }
                if ($parsed.Switches['Execute']) { $mrArgs['Execute'] = $true }
                & (Join-Path $dfScriptsRoot 'github/merge-reviewed-pr.ps1') @mrArgs
                if ($LASTEXITCODE -ne 0) { $dfHandlerExit = $LASTEXITCODE; return }
                break
            }
            'safeguards' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('Json') -ValueFlags @('ProjectRoot')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                $projCtx = if ($parsed.Values.Contains('ProjectRoot')) { Resolve-ProjectContext $parsed.Values['ProjectRoot'] } else { $ctx }
                $projRoot = $projCtx.ProjectRoot
                $projRepoCfg = if ($parsed.Values.Contains('ProjectRoot')) {
                    $cfg = Read-JsonIfExists (Join-Path $projRoot 'config/github/repository.json')
                    if (-not $cfg) { Fail 'DF_REPOSITORY_POLICY_MISSING' }
                    $cfg
                } else { $repoCfg }
                $repoCfg = $projRepoCfg
                $repoSlug = [string]$repoCfg.repository
                $emRes = Invoke-CleanGit -WorkingDirectory $projRoot -Arguments @('config', '--get', 'user.email')
                $nmRes = Invoke-CleanGit -WorkingDirectory $projRoot -Arguments @('config', '--get', 'user.name')
                $gitEmail = if ($emRes.ExitCode -eq 0) { ($emRes.StdOut -split "`r?`n" | Select-Object -First 1) } else { $null }
                $gitName = if ($nmRes.ExitCode -eq 0) { ($nmRes.StdOut -split "`r?`n" | Select-Object -First 1) } else { $null }
                $noreplyConfigured = (-not [string]::IsNullOrWhiteSpace($gitEmail) -and ($gitEmail.Trim() -match '@users\.noreply\.github\.com\z'))
                $pushSizeWired = (Test-Path -LiteralPath (Join-Path $projRoot 'scripts/verify-push-size.ps1') -PathType Leaf) -and
                    (Test-Path -LiteralPath (Join-Path $projRoot '.githooks/pre-push') -PathType Leaf) -and
                    (Test-Path -LiteralPath (Join-Path $projRoot '.github/workflows/quality-gate.yml') -PathType Leaf)
                $policyLockIntact = (Test-Path -LiteralPath (Join-Path $projRoot 'rules/policy-lock.json') -PathType Leaf)
                $wfGuidePath = Join-Path $projRoot 'docs/github-workflow.md'
                $noAppTrustDoc = (Test-Path -LiteralPath $wfGuidePath -PathType Leaf) -and ([IO.File]::ReadAllText($wfGuidePath, $utf8).Contains('корнем доверия'))
                $ghAvailable = $null -ne (Get-Command gh -CommandType Application -ErrorAction SilentlyContinue)
                $ghLogin = $null
                $ghLoginMatches = $false
                $publicProfileEmailHidden = $false
                $githubEmailApiScope = if ($ghAvailable) { 'unchecked' } else { 'gh_unavailable' }
                $emailListCount = $null
                $allEmailsVerified = $null
                $rulesetCount = $null
                if ($ghAvailable) {
                    try {
                        $uJson = & gh api --hostname github.com user 2>$null
                        if ($LASTEXITCODE -eq 0 -and -not [string]::IsNullOrWhiteSpace(($uJson -join ''))) {
                            $uObj = ($uJson -join "`n") | ConvertFrom-Json
                            $ghLogin = [string]$uObj.login
                            $ghLoginMatches = ($ghLogin -ceq [string]$repoCfg.commitIdentity.login)
                            $publicProfileEmailHidden = ($null -eq $uObj.email -or [string]::IsNullOrWhiteSpace([string]$uObj.email))
                        }
                    } catch {}
                    try {
                        $emJson = & gh api --hostname github.com user/emails 2>$null
                        if ($LASTEXITCODE -eq 0 -and -not [string]::IsNullOrWhiteSpace(($emJson -join ''))) {
                            $emList = @((($emJson -join "`n") | ConvertFrom-Json))
                            $githubEmailApiScope = 'granted'
                            $emailListCount = $emList.Count
                            $allEmailsVerified = (@($emList | Where-Object { -not $_.verified }).Count -eq 0)
                        } else {
                            $githubEmailApiScope = 'not_granted_to_token'
                        }
                    } catch {
                        $githubEmailApiScope = 'not_granted_to_token'
                    }
                    try {
                        $rsJson = & gh api "repos/$repoSlug/rulesets" 2>$null
                        if ($LASTEXITCODE -eq 0 -and -not [string]::IsNullOrWhiteSpace(($rsJson -join ''))) {
                            $rsList = @((($rsJson -join "`n") | ConvertFrom-Json))
                            $rulesetCount = $rsList.Count
                        }
                    } catch {}
                }
                Import-Module (Join-Path $dfScriptsRoot 'lib/StudioWorkflow.psm1') -Force
                Import-Module (Join-Path $dfScriptsRoot 'lib/DfMcp.psm1') -Force
                $htSafeguard = Test-DfHighTrustChange -RepositoryRoot $projRoot
                $mcpPinSafeguard = Get-McpToolCatalogPin
                $squashOnlyConfigured = ((@($repoCfg.mergeMethods) -join ',') -ceq 'squash')
                $localSafeguardsPassed = ($noreplyConfigured -and $pushSizeWired -and $policyLockIntact -and $noAppTrustDoc -and $squashOnlyConfigured)
                $safeguardsStatus = if (-not $localSafeguardsPassed) {
                    'warn'
                } elseif (-not $ghAvailable -or $null -eq $ghLogin) {
                    'degraded'
                } elseif (
                    -not $ghLoginMatches -or
                    -not $publicProfileEmailHidden -or
                    ($githubEmailApiScope -ceq 'granted' -and $allEmailsVerified -ne $true) -or
                    ($null -ne $rulesetCount -and $rulesetCount -lt 1)
                ) {
                    'warn'
                } elseif ($githubEmailApiScope -cne 'granted' -or $null -eq $rulesetCount) {
                    'degraded'
                } else {
                    'pass'
                }
                $sgReport = [ordered]@{
                    schemaVersion   = 1
                    command         = 'pr safeguards'
                    status          = $safeguardsStatus
                    repository      = $repoSlug
                    account         = [ordered]@{
                        gitUserName            = if ($gitName) { $gitName.Trim() } else { $null }
                        noreplyEmailConfigured = $noreplyConfigured
                        expectedLogin          = [string]$repoCfg.commitIdentity.login
                        githubLogin            = $ghLogin
                        accountMatchesPolicy   = $ghLoginMatches
                    }
                    emailSafeguards = [ordered]@{
                        noreplyDomainEnforced     = $noreplyConfigured
                        publicProfileEmailHidden  = $publicProfileEmailHidden
                        githubEmailApiScope       = $githubEmailApiScope
                        emailListCount            = $emailListCount
                        allEmailsVerified         = $allEmailsVerified
                    }
                    mergeSafeguards = [ordered]@{
                        pushSizeGateWired         = $pushSizeWired
                        policyLockIntact          = $policyLockIntact
                        noAppTrustRootDocumented  = $noAppTrustDoc
                        squashOnlyConfigured      = $squashOnlyConfigured
                        activeRulesetCount        = $rulesetCount
                    }
                    highTrustChange = $htSafeguard
                    mcpCatalogPin   = [ordered]@{
                        toolCount     = $mcpPinSafeguard.toolCount
                        catalogSha256 = $mcpPinSafeguard.catalogSha256
                    }
                }
                Write-OutputResult -Data $sgReport -AsJson ([bool]$parsed.Switches['Json'])
                break
            }
            default { Fail "DF_UNKNOWN_PR_SUBCOMMAND:$sub" }
        }
        break
    }

    'handover' {
        Import-Module (Join-Path $dfScriptsRoot 'lib/ProjectHandover.psm1') -Force
        $parsed = Parse-CliTokens -Tokens $rest `
            -SwitchFlags @('DryRun', 'SkipSbom', 'IncludeUat', 'IncludeReleaseNotes', 'IncludeRetiredChecklist', 'CleanRoomVerify', 'RequireSbom', 'RequireUat', 'RequireRunbooks', 'ClientContour', 'VerifyClaims', 'TrackedOnly', 'AllowUntracked', 'RequirePinnedKey', 'RequireSignedApprovals', 'Json') `
            -ValueFlags @('ProjectRoot', 'OutDir', 'MaxFileBytes', 'SigningKeyPath', 'Signer', 'DeliveryMode', 'VerifyArchive', 'PublicKeyPath', 'ClaimsJsonPath', 'ArchivePath', 'CommitSha', 'Allowlist', 'ExpectedKeyFingerprint', 'PolicyManifestPath', 'G9ApprovalPath', 'G10ApprovalPath', 'TrustedApprovalKeysPath')
        if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
        if ($parsed.Switches['VerifyClaims']) {
            if (-not $parsed.Values.Contains('ClaimsJsonPath')) { Fail 'DF_HANDOVER_MISSING:ClaimsJsonPath' }
            try {
                $rawClaims = Get-Content -LiteralPath ([string]$parsed.Values['ClaimsJsonPath']) -Raw -Encoding utf8 |
                    ConvertFrom-Json -AsHashtable -DateKind String -NoEnumerate
            } catch {
                Fail 'DF_HANDOVER_CLAIMS_INVALID_JSON'
            }
            if ($rawClaims -isnot [System.Collections.IDictionary]) { Fail 'DF_HANDOVER_CLAIMS_INVALID_JSON' }
            $claimArgs = @{ Strict = $true }
            foreach ($key in @('schemaVersion', 'expectedCommitSha', 'reportedCommitSha', 'testedPackageSha256',
                'artifactPackageSha256', 'requiredCheckIds', 'checks', 'openDefects', 'waivers',
                'g7Merged', 'releaseAuthorizedG9', 'customerAcceptedG10')) {
                if ($rawClaims.Contains($key)) {
                    if ($key -cin @('requiredCheckIds', 'checks', 'openDefects', 'waivers') -and $rawClaims[$key] -isnot [array]) {
                        Fail "DF_HANDOVER_CLAIMS_INVALID_ARRAY:$key"
                    }
                    $claimArgs[$key] = $rawClaims[$key]
                }
            }
            if ($parsed.Switches['ClientContour'] -or ($rawClaims['clientContour'] -is [bool] -and $rawClaims['clientContour'])) {
                $claimArgs['ClientContour'] = $true
            }
            if ($parsed.Values.Contains('ArchivePath') -and $parsed.Values.Contains('VerifyArchive')) {
                Fail 'DF_HANDOVER_CLAIMS_MULTIPLE_ARCHIVES'
            }
            foreach ($archiveFlag in @('ArchivePath', 'VerifyArchive')) {
                if ($parsed.Values.Contains($archiveFlag)) { $claimArgs['ArchivePath'] = $parsed.Values[$archiveFlag] }
            }
            foreach ($extraClaimPath in @('PolicyManifestPath', 'G9ApprovalPath', 'G10ApprovalPath', 'TrustedApprovalKeysPath')) {
                if ($parsed.Values.Contains($extraClaimPath)) { $claimArgs[$extraClaimPath] = [string]$parsed.Values[$extraClaimPath] }
            }
            if ($parsed.Switches['RequireSignedApprovals']) { $claimArgs['RequireSignedApprovals'] = $true }

            $cRes = Test-DfDeliveryClaimsGuard @claimArgs
            Write-OutputResult -Data $cRes -AsJson ([bool]$parsed.Switches['Json'])
            if ($cRes.status -ceq 'fail') { Fail 'DF_HANDOVER_CLAIMS_FAILED' }
            break
        }
        if ($parsed.Values.Contains('ArchivePath')) { Fail 'DF_HANDOVER_ARCHIVE_PATH_REQUIRES_VERIFY_CLAIMS' }
        if ($parsed.Values.Contains('VerifyArchive')) {
            $crArgs = @{ ArchivePath = [string]$parsed.Values['VerifyArchive'] }
            if ($parsed.Values.Contains('PublicKeyPath')) { $crArgs['PublicKeyPath'] = [string]$parsed.Values['PublicKeyPath'] }
            if ($parsed.Values.Contains('ExpectedKeyFingerprint')) { $crArgs['ExpectedKeyFingerprint'] = [string]$parsed.Values['ExpectedKeyFingerprint'] }
            if ($parsed.Switches['RequirePinnedKey']) { $crArgs['RequirePinnedKey'] = $true }
            if ($parsed.Values.Contains('DeliveryMode')) { $crArgs['DeliveryMode'] = [string]$parsed.Values['DeliveryMode'] }
            if ($parsed.Switches['RequireSbom']) { $crArgs['RequireSbom'] = $true }
            if ($parsed.Switches['RequireUat']) { $crArgs['RequireUat'] = $true }
            if ($parsed.Switches['RequireRunbooks']) { $crArgs['RequireRunbooks'] = $true }
            $res = Test-DfCleanRoomHandover @crArgs
            Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
            if ($res.status -ceq 'fail') { Fail 'DF_HANDOVER_CLEANROOM_FAILED' }
            break
        }
        if (-not $parsed.Values.Contains('OutDir')) { Fail 'DF_HANDOVER_MISSING:OutDir' }
        $srcRoot = if ($parsed.Values.Contains('ProjectRoot')) { [string]$parsed.Values['ProjectRoot'] } else { (Resolve-Path -LiteralPath (Join-Path $dfScriptsRoot '..')).Path }
        $handoverArgs = @{
            ProjectRoot = $srcRoot
            OutDir      = [string]$parsed.Values['OutDir']
        }
        if ($parsed.Values.Contains('MaxFileBytes')) { $handoverArgs['MaxFileBytes'] = [int]$parsed.Values['MaxFileBytes'] }
        if ($parsed.Values.Contains('SigningKeyPath')) { $handoverArgs['SigningKeyPath'] = [string]$parsed.Values['SigningKeyPath'] }
        if ($parsed.Values.Contains('Signer')) { $handoverArgs['Signer'] = [string]$parsed.Values['Signer'] }
        if ($parsed.Values.Contains('DeliveryMode')) { $handoverArgs['DeliveryMode'] = [string]$parsed.Values['DeliveryMode'] }
        if ($parsed.Values.Contains('CommitSha')) { $handoverArgs['CommitSha'] = [string]$parsed.Values['CommitSha'] }
        if ($parsed.Switches['TrackedOnly']) { $handoverArgs['TrackedOnly'] = $true }
        if ($parsed.Switches['AllowUntracked']) { $handoverArgs['AllowUntracked'] = $true }
        if ($parsed.Values.Contains('Allowlist') -and -not [string]::IsNullOrWhiteSpace([string]$parsed.Values['Allowlist'])) {
            $handoverArgs['Allowlist'] = @(([string]$parsed.Values['Allowlist']).Split(',') | ForEach-Object { $_.Trim() } | Where-Object { $_ })
        }
        if ($parsed.Switches['IncludeUat']) { $handoverArgs['IncludeUat'] = $true }
        if ($parsed.Switches['IncludeReleaseNotes']) { $handoverArgs['IncludeReleaseNotes'] = $true }
        if ($parsed.Switches['IncludeRetiredChecklist']) { $handoverArgs['IncludeRetiredChecklist'] = $true }
        if ($parsed.Switches['CleanRoomVerify']) { $handoverArgs['CleanRoomVerify'] = $true }
        if ($parsed.Switches['ClientContour']) { $handoverArgs['ClientContour'] = $true }
        if ($parsed.Switches['SkipSbom']) { $handoverArgs['SkipSbom'] = $true }
        if ($parsed.Switches['DryRun']) { $handoverArgs['DryRun'] = $true }
        $res = Export-DfHandoverPack @handoverArgs
        Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
        break
    }

    'backup' {
        if ($rest.Count -lt 1) { Fail 'DF_BACKUP_SUBCOMMAND_REQUIRED' }
        $sub = ([string]$rest[0]).Trim().ToLowerInvariant()
        $subRest = @(if ($rest.Count -gt 1) { $rest[1..($rest.Count - 1)] })
        Import-Module (Join-Path $dfScriptsRoot 'lib/StudioBackup.psm1') -Force
        Import-Module (Join-Path $dfScriptsRoot 'lib/StudioSigning.psm1') -Force
        switch ($sub) {
            'bundle' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('TestRestore', 'Json') -ValueFlags @('ProjectRoot', 'Destination', 'Keep', 'TempRoot')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                if (-not $parsed.Values.Contains('Destination')) { Fail 'DF_BACKUP_MISSING:Destination' }
                Import-Module (Join-Path $dfScriptsRoot 'lib/GitBundleAndRelease.psm1') -Force
                $srcRoot = if ($parsed.Values.Contains('ProjectRoot')) { [string]$parsed.Values['ProjectRoot'] } else { (Resolve-Path -LiteralPath (Join-Path $dfScriptsRoot '..')).Path }
                $gbArgs = @{
                    ProjectRoot = $srcRoot
                    Destination = [string]$parsed.Values['Destination']
                }
                if ($parsed.Values.Contains('Keep')) { $gbArgs['Keep'] = [int]$parsed.Values['Keep'] }
                if ($parsed.Switches['TestRestore']) { $gbArgs['TestRestore'] = $true }
                if ($parsed.Values.Contains('TempRoot')) { $gbArgs['TempRoot'] = [string]$parsed.Values['TempRoot'] }
                $res = Invoke-DfGitBundleBackup @gbArgs
                Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
                break
            }
            'run' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('DryRun', 'IncludeInbox', 'Json') -ValueFlags @('ProjectRoot', 'OutDir', 'ExtraPaths', 'SqlitePaths', 'SigningKeyPath', 'Signer')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                if (-not $parsed.Values.Contains('OutDir')) { Fail 'DF_BACKUP_MISSING:OutDir' }
                $srcRoot = if ($parsed.Values.Contains('ProjectRoot')) { [string]$parsed.Values['ProjectRoot'] } else { (Resolve-Path -LiteralPath (Join-Path $dfScriptsRoot '..')).Path }
                $bakArgs = @{
                    ProjectRoot = $srcRoot
                    OutDir      = [string]$parsed.Values['OutDir']
                }
                if ($parsed.Values.Contains('ExtraPaths') -and -not [string]::IsNullOrWhiteSpace([string]$parsed.Values['ExtraPaths'])) {
                    $bakArgs['ExtraPaths'] = @(([string]$parsed.Values['ExtraPaths']).Split(',') | ForEach-Object { $_.Trim() } | Where-Object { $_ })
                }
                if ($parsed.Values.Contains('SqlitePaths') -and -not [string]::IsNullOrWhiteSpace([string]$parsed.Values['SqlitePaths'])) {
                    $sqlMap = @{}
                    foreach ($tok in @(([string]$parsed.Values['SqlitePaths']).Split(',') | ForEach-Object { $_.Trim() } | Where-Object { $_ })) {
                        $eqIdx = $tok.IndexOf('=')
                        if ($eqIdx -gt 0) {
                            $k = $tok.Substring(0, $eqIdx).Trim()
                            $v = $tok.Substring($eqIdx + 1).Trim()
                        } else {
                            $v = $tok
                            $k = [IO.Path]::GetFileNameWithoutExtension($v)
                        }
                        if ($k -and $v) { $sqlMap[$k] = $v }
                    }
                    if ($sqlMap.Count -gt 0) { $bakArgs['SqliteDbSnapshots'] = $sqlMap }
                }
                if ($parsed.Values.Contains('SigningKeyPath')) { $bakArgs['SigningKeyPath'] = [string]$parsed.Values['SigningKeyPath'] }
                if ($parsed.Values.Contains('Signer')) { $bakArgs['Signer'] = [string]$parsed.Values['Signer'] }
                if ($parsed.Switches['IncludeInbox']) { $bakArgs['IncludeInbox'] = $true }
                if ($parsed.Switches['DryRun']) { $bakArgs['DryRun'] = $true }
                $res = Invoke-DfBackupRun @bakArgs
                Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
                break
            }
            'drill' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('RequirePinnedKey', 'Strict', 'Json') -ValueFlags @('ProjectRoot', 'ArchivePath', 'PublicKeyPath', 'ExpectedKeyFingerprint', 'TempRoot')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                $srcRoot = if ($parsed.Values.Contains('ProjectRoot')) { [string]$parsed.Values['ProjectRoot'] } else { (Resolve-Path -LiteralPath (Join-Path $dfScriptsRoot '..')).Path }
                $drillArgs = @{ ProjectRoot = $srcRoot }
                if ($parsed.Values.Contains('ArchivePath')) { $drillArgs['ArchivePath'] = [string]$parsed.Values['ArchivePath'] }
                if ($parsed.Values.Contains('PublicKeyPath')) { $drillArgs['PublicKeyPath'] = [string]$parsed.Values['PublicKeyPath'] }
                if ($parsed.Values.Contains('ExpectedKeyFingerprint')) { $drillArgs['ExpectedKeyFingerprint'] = [string]$parsed.Values['ExpectedKeyFingerprint'] }
                if ($parsed.Switches['RequirePinnedKey']) { $drillArgs['RequirePinnedKey'] = $true }
                if ($parsed.Switches['Strict']) { $drillArgs['Strict'] = $true }
                if ($parsed.Values.Contains('TempRoot')) { $drillArgs['TempRoot'] = [string]$parsed.Values['TempRoot'] }
                $res = Test-DfBackupRestoreDrill @drillArgs
                Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
                break
            }
            'verify' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('RequirePinnedKey', 'Json') -ValueFlags @('ArchivePath', 'PublicKeyPath', 'ExpectedKeyFingerprint')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                if (-not $parsed.Values.Contains('ArchivePath')) { Fail 'DF_BACKUP_MISSING:ArchivePath' }
                $verArgs = @{ ArchivePath = [string]$parsed.Values['ArchivePath'] }
                if ($parsed.Values.Contains('PublicKeyPath')) { $verArgs['PublicKeyPath'] = [string]$parsed.Values['PublicKeyPath'] }
                if ($parsed.Values.Contains('ExpectedKeyFingerprint')) { $verArgs['ExpectedKeyFingerprint'] = [string]$parsed.Values['ExpectedKeyFingerprint'] }
                if ($parsed.Switches['RequirePinnedKey']) { $verArgs['RequirePinnedKey'] = $true }
                $res = Test-DfBackupArchive @verArgs
                Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
                break
            }
            'restore' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('AllowMissingSidecar', 'Force', 'AllowDeleteExtraneous', 'KeepPrevious', 'DryRun', 'RequirePinnedKey', 'Json') -ValueFlags @('ArchivePath', 'OutDir', 'PublicKeyPath', 'ExpectedKeyFingerprint')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                foreach ($req in @('ArchivePath', 'OutDir')) {
                    if (-not $parsed.Values.Contains($req)) { Fail "DF_BACKUP_MISSING:$req" }
                }
                $restArgs = @{
                    ArchivePath = [string]$parsed.Values['ArchivePath']
                    OutDir      = [string]$parsed.Values['OutDir']
                }
                if ($parsed.Values.Contains('PublicKeyPath')) { $restArgs['PublicKeyPath'] = [string]$parsed.Values['PublicKeyPath'] }
                if ($parsed.Values.Contains('ExpectedKeyFingerprint')) { $restArgs['ExpectedKeyFingerprint'] = [string]$parsed.Values['ExpectedKeyFingerprint'] }
                if ($parsed.Switches['RequirePinnedKey']) { $restArgs['RequirePinnedKey'] = $true }
                if ($parsed.Switches['AllowMissingSidecar']) { $restArgs['AllowMissingSidecar'] = $true }
                if ($parsed.Switches['Force']) { $restArgs['Force'] = $true }
                if ($parsed.Switches['AllowDeleteExtraneous']) { $restArgs['AllowDeleteExtraneous'] = $true }
                if ($parsed.Switches['KeepPrevious']) { $restArgs['KeepPrevious'] = $true }
                if ($parsed.Switches['DryRun']) { $restArgs['DryRun'] = $true }
                $res = Restore-DfBackupArchive @restArgs
                Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
                break
            }
            'keygen' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('Force', 'Json') -ValueFlags @('OutDir', 'KeyId')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                if (-not $parsed.Values.Contains('OutDir')) { Fail 'DF_SIGNING_MISSING:OutDir' }
                $kgArgs = @{ OutDir = [string]$parsed.Values['OutDir'] }
                if ($parsed.Values.Contains('KeyId')) { $kgArgs['KeyId'] = [string]$parsed.Values['KeyId'] }
                if ($parsed.Switches['Force']) { $kgArgs['Force'] = $true }
                $res = New-DfSigningKeyPair @kgArgs
                Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
                break
            }
            'sign' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('Json') -ValueFlags @('ArtifactPath', 'PrivateKeyPath', 'OutPath', 'Signer')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                foreach ($req in @('ArtifactPath', 'PrivateKeyPath')) {
                    if (-not $parsed.Values.Contains($req)) { Fail "DF_SIGNING_MISSING:$req" }
                }
                $sgArgs = @{
                    ArtifactPath   = [string]$parsed.Values['ArtifactPath']
                    PrivateKeyPath = [string]$parsed.Values['PrivateKeyPath']
                }
                if ($parsed.Values.Contains('OutPath')) { $sgArgs['OutPath'] = [string]$parsed.Values['OutPath'] }
                if ($parsed.Values.Contains('Signer')) { $sgArgs['Signer'] = [string]$parsed.Values['Signer'] }
                $res = New-DfArtifactSignature @sgArgs
                Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
                break
            }
            'verify-sig' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('RequirePinnedKey', 'Json') -ValueFlags @('ArtifactPath', 'SignaturePath', 'PublicKeyPath', 'ExpectedKeyFingerprint')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                if (-not $parsed.Values.Contains('ArtifactPath')) { Fail 'DF_SIGNING_MISSING:ArtifactPath' }
                $artPath = [string]$parsed.Values['ArtifactPath']
                $sigPath = if ($parsed.Values.Contains('SignaturePath')) { [string]$parsed.Values['SignaturePath'] } else { "$artPath.sig.json" }
                $vsArgs = @{
                    ArtifactPath  = $artPath
                    SignaturePath = $sigPath
                }
                if ($parsed.Values.Contains('PublicKeyPath')) { $vsArgs['ExpectedPublicKeyPath'] = [string]$parsed.Values['PublicKeyPath'] }
                if ($parsed.Values.Contains('ExpectedKeyFingerprint')) { $vsArgs['ExpectedKeyFingerprint'] = [string]$parsed.Values['ExpectedKeyFingerprint'] }
                if ($parsed.Switches['RequirePinnedKey']) { $vsArgs['RequirePinnedKey'] = $true }
                $res = Test-DfArtifactSignature @vsArgs
                Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
                break
            }
            default { Fail "DF_UNKNOWN_BACKUP_SUBCOMMAND:$sub" }
        }
        break
    }

    'template' {
        if ($rest.Count -lt 1) { Fail 'DF_TEMPLATE_SUBCOMMAND_REQUIRED' }
        $sub = $rest[0].ToLowerInvariant()
        $subRest = if ($rest.Count -gt 1) { @($rest[1..($rest.Count - 1)]) } else { @() }
        Import-Module (Join-Path $dfScriptsRoot 'lib/TemplateFeedback.psm1') -Force
        switch ($sub) {
            'clone' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('InitGit', 'LinkTemplate', 'DryRun', 'Json') -ValueFlags @('ProjectRoot', 'Destination')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                if (-not $parsed.Values.Contains('Destination')) { Fail 'DF_TEMPLATE_MISSING:Destination' }
                $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
                $cloneArgs = @{
                    SourceRoot  = $ctx.ProjectRoot
                    Destination = [string]$parsed.Values['Destination']
                }
                if ($parsed.Switches['InitGit']) { $cloneArgs['InitGit'] = $true }
                if ($parsed.Switches['LinkTemplate']) { $cloneArgs['LinkTemplate'] = $true }
                if ($parsed.Switches['DryRun']) { $cloneArgs['DryRun'] = $true }
                $res = Copy-DfTemplateClone @cloneArgs
                Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
                break
            }
            'stamp' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('FromCurrent', 'DryRun', 'Json') -ValueFlags @('ProjectRoot', 'TemplateRoot')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
                $stampArgs = @{ ProjectRoot = $ctx.ProjectRoot }
                if ($parsed.Values.Contains('TemplateRoot')) { $stampArgs['TemplateRoot'] = [string]$parsed.Values['TemplateRoot'] }
                if ($parsed.Switches['FromCurrent']) { $stampArgs['FromCurrent'] = $true }
                if ($parsed.Switches['DryRun']) { $stampArgs['DryRun'] = $true }
                $res = Set-DfTemplateOriginStamp @stampArgs
                Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
                break
            }
            'diff' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('Json') -ValueFlags @('ProjectRoot')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
                $res = Get-DfTemplateDrift -ProjectRoot $ctx.ProjectRoot
                Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
                break
            }
            'capture' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('IncludePatch', 'DryRun', 'Json') -ValueFlags @('ProjectRoot', 'Title', 'Category', 'Severity', 'Problem', 'Solution', 'Files', 'Verification', 'OriginAlias', 'TemplateRoot')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                foreach ($req in @('Title', 'Category', 'Problem', 'Solution')) {
                    if (-not $parsed.Values.Contains($req)) { Fail "DF_TEMPLATE_MISSING:$req" }
                }
                $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
                $capArgs = @{
                    ProjectRoot = $ctx.ProjectRoot
                    Title       = [string]$parsed.Values['Title']
                    Category    = [string]$parsed.Values['Category']
                    Problem     = [string]$parsed.Values['Problem']
                    Solution    = [string]$parsed.Values['Solution']
                }
                if ($parsed.Values.Contains('Severity')) { $capArgs['Severity'] = [string]$parsed.Values['Severity'] }
                if ($parsed.Values.Contains('Files')) {
                    $capArgs['Files'] = @(([string]$parsed.Values['Files']) -split ',' | Where-Object { -not [string]::IsNullOrWhiteSpace($_) } | ForEach-Object { $_.Trim() })
                }
                if ($parsed.Values.Contains('Verification')) {
                    $capArgs['VerificationSteps'] = @(([string]$parsed.Values['Verification']) -split ';' | Where-Object { -not [string]::IsNullOrWhiteSpace($_) } | ForEach-Object { $_.Trim() })
                }
                if ($parsed.Values.Contains('OriginAlias')) { $capArgs['OriginAlias'] = [string]$parsed.Values['OriginAlias'] }
                if ($parsed.Values.Contains('TemplateRoot')) { $capArgs['TemplateRoot'] = [string]$parsed.Values['TemplateRoot'] }
                if ($parsed.Switches['IncludePatch']) { $capArgs['IncludePatch'] = $true }
                if ($parsed.Switches['DryRun']) { $capArgs['DryRun'] = $true }
                $res = New-DfTemplateImprovement @capArgs
                Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
                break
            }
            'push' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('DryRun', 'Json') -ValueFlags @('ProjectRoot', 'TemplateRoot', 'Id')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
                $pushArgs = @{ ProjectRoot = $ctx.ProjectRoot }
                if ($parsed.Values.Contains('TemplateRoot')) { $pushArgs['TemplateRoot'] = [string]$parsed.Values['TemplateRoot'] }
                if ($parsed.Values.Contains('Id')) { $pushArgs['Id'] = [string]$parsed.Values['Id'] }
                if ($parsed.Switches['DryRun']) { $pushArgs['DryRun'] = $true }
                $res = Publish-DfTemplateFeedback @pushArgs
                Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
                break
            }
            'export' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('IncludePushed', 'DryRun', 'Json') -ValueFlags @('ProjectRoot', 'OutPath', 'SigningKeyPath', 'Signer')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                if (-not $parsed.Values.Contains('OutPath')) { Fail 'DF_TEMPLATE_MISSING:OutPath' }
                $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
                $expArgs = @{
                    ProjectRoot = $ctx.ProjectRoot
                    OutPath     = [string]$parsed.Values['OutPath']
                }
                if ($parsed.Values.Contains('SigningKeyPath')) { $expArgs['SigningKeyPath'] = [string]$parsed.Values['SigningKeyPath'] }
                if ($parsed.Values.Contains('Signer')) { $expArgs['Signer'] = [string]$parsed.Values['Signer'] }
                if ($parsed.Switches['IncludePushed']) { $expArgs['IncludePushed'] = $true }
                if ($parsed.Switches['DryRun']) { $expArgs['DryRun'] = $true }
                $res = Export-DfTemplateFeedbackBundle @expArgs
                Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
                break
            }
            'check-updates' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('Json') -ValueFlags @('ProjectRoot', 'TemplateRoot')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
                $chkArgs = @{ ProjectRoot = $ctx.ProjectRoot }
                if ($parsed.Values.Contains('TemplateRoot')) { $chkArgs['TemplateRoot'] = [string]$parsed.Values['TemplateRoot'] }
                $res = Get-DfTemplateUpdates @chkArgs
                Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
                break
            }
            'upgrade' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('PruneRemoved', 'DryRun', 'Json') -ValueFlags @('ProjectRoot', 'TemplateRoot')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
                $upgArgs = @{ ProjectRoot = $ctx.ProjectRoot }
                if ($parsed.Values.Contains('TemplateRoot')) { $upgArgs['TemplateRoot'] = [string]$parsed.Values['TemplateRoot'] }
                if ($parsed.Switches['PruneRemoved']) { $upgArgs['PruneRemoved'] = $true }
                if ($parsed.Switches['DryRun']) { $upgArgs['DryRun'] = $true }
                $res = Invoke-DfTemplateUpgrade @upgArgs
                Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
                break
            }
            'rollback' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('DryRun', 'Force', 'Json') -ValueFlags @('ProjectRoot', 'BackupId')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                if (-not $parsed.Values.Contains('BackupId')) { Fail 'DF_TEMPLATE_MISSING:BackupId' }
                $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
                $rbArgs = @{ ProjectRoot = $ctx.ProjectRoot; BackupId = [string]$parsed.Values['BackupId'] }
                if ($parsed.Switches['Force']) { $rbArgs['Force'] = $true }
                if ($parsed.Switches['DryRun']) { $rbArgs['DryRun'] = $true }
                $res = Restore-DfTemplateRollback @rbArgs
                Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
                break
            }
            'inbox' {
                if ($subRest.Count -lt 1) { Fail 'DF_TEMPLATE_INBOX_ACTION_REQUIRED' }
                $act = $subRest[0].ToLowerInvariant()
                $actRest = if ($subRest.Count -gt 1) { @($subRest[1..($subRest.Count - 1)]) } else { @() }
                switch ($act) {
                    'list' {
                        $parsed = Parse-CliTokens -Tokens $actRest -SwitchFlags @('Json') -ValueFlags @('ProjectRoot', 'Bucket')
                        if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                        $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
                        $inArgs = @{ TemplateRoot = $ctx.ProjectRoot; Action = 'list' }
                        if ($parsed.Values.Contains('Bucket')) { $inArgs['Bucket'] = [string]$parsed.Values['Bucket'] }
                        $res = Get-DfTemplateInbox @inArgs
                        Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
                        break
                    }
                    'show' {
                        $parsed = Parse-CliTokens -Tokens $actRest -SwitchFlags @('Json') -ValueFlags @('ProjectRoot', 'Id')
                        if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                        if (-not $parsed.Values.Contains('Id')) { Fail 'DF_TEMPLATE_MISSING:Id' }
                        $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
                        $res = Get-DfTemplateInbox -TemplateRoot $ctx.ProjectRoot -Action 'show' -Id ([string]$parsed.Values['Id'])
                        Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
                        break
                    }
                    'validate' {
                        $parsed = Parse-CliTokens -Tokens $actRest -SwitchFlags @('Json') -ValueFlags @('ProjectRoot', 'Id')
                        if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                        if (-not $parsed.Values.Contains('Id')) { Fail 'DF_TEMPLATE_MISSING:Id' }
                        $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
                        $res = Get-DfTemplateInbox -TemplateRoot $ctx.ProjectRoot -Action 'validate' -Id ([string]$parsed.Values['Id'])
                        Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
                        break
                    }
                    'import' {
                        $parsed = Parse-CliTokens -Tokens $actRest -SwitchFlags @('RequirePinnedKey', 'DryRun', 'Json') -ValueFlags @('ProjectRoot', 'BundlePath', 'PublicKeyPath', 'ExpectedKeyFingerprint')
                        if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                        if (-not $parsed.Values.Contains('BundlePath')) { Fail 'DF_TEMPLATE_MISSING:BundlePath' }
                        $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
                        $impArgs = @{ TemplateRoot = $ctx.ProjectRoot; BundlePath = [string]$parsed.Values['BundlePath'] }
                        if ($parsed.Values.Contains('PublicKeyPath')) { $impArgs['PublicKeyPath'] = [string]$parsed.Values['PublicKeyPath'] }
                        if ($parsed.Values.Contains('ExpectedKeyFingerprint')) { $impArgs['ExpectedKeyFingerprint'] = [string]$parsed.Values['ExpectedKeyFingerprint'] }
                        if ($parsed.Switches['RequirePinnedKey']) { $impArgs['RequirePinnedKey'] = $true }
                        if ($parsed.Switches['DryRun']) { $impArgs['DryRun'] = $true }
                        $res = Import-DfTemplateFeedbackBundle @impArgs
                        Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
                        break
                    }
                    'accept' {
                        $parsed = Parse-CliTokens -Tokens $actRest -SwitchFlags @('DryRun', 'Json') -ValueFlags @('ProjectRoot', 'Id', 'TaskId')
                        if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                        if (-not $parsed.Values.Contains('Id')) { Fail 'DF_TEMPLATE_MISSING:Id' }
                        $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
                        $accArgs = @{ TemplateRoot = $ctx.ProjectRoot; Id = [string]$parsed.Values['Id'] }
                        if ($parsed.Values.Contains('TaskId')) { $accArgs['TaskId'] = [string]$parsed.Values['TaskId'] }
                        if ($parsed.Switches['DryRun']) { $accArgs['DryRun'] = $true }
                        $res = Approve-DfTemplateInboxItem @accArgs
                        Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
                        break
                    }
                    'reject' {
                        $parsed = Parse-CliTokens -Tokens $actRest -SwitchFlags @('DryRun', 'Json') -ValueFlags @('ProjectRoot', 'Id', 'Reason')
                        if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                        foreach ($req in @('Id', 'Reason')) {
                            if (-not $parsed.Values.Contains($req)) { Fail "DF_TEMPLATE_MISSING:$req" }
                        }
                        $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
                        $rejArgs = @{ TemplateRoot = $ctx.ProjectRoot; Id = [string]$parsed.Values['Id']; Reason = [string]$parsed.Values['Reason'] }
                        if ($parsed.Switches['DryRun']) { $rejArgs['DryRun'] = $true }
                        $res = Deny-DfTemplateInboxItem @rejArgs
                        Write-OutputResult -Data $res -AsJson ([bool]$parsed.Switches['Json'])
                        break
                    }
                    default { Fail "DF_UNKNOWN_TEMPLATE_INBOX_ACTION:$act" }
                }
                break
            }
            default { Fail "DF_UNKNOWN_TEMPLATE_SUBCOMMAND:$sub" }
        }
        break
    }
}
