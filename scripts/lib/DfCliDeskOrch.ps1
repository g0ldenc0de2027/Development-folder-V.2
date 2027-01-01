#Requires -Version 7.6
# Extracted from scripts/df.ps1 (Wave 8 / T-431): orch & desk CLI command handlers.
$dfScriptsRoot = Split-Path -Parent $PSScriptRoot
switch ($commandKey) {
    'orch' {
        if ($rest.Count -lt 1) { Fail 'DF_ORCH_SUBCOMMAND_REQUIRED' }
        $sub = $rest[0].ToLowerInvariant()
        if ($sub -notin @('init', 'status', 'events', 'verify-chain', 'stats', 'reconcile', 'lease-info', 'doctor', 'guards', 'isolation', 'plan-wave', 'verify-vault', 'adapters', 'context-map', 'merge-train', 'telemetry-audit', 'pilot-log', 'adr01-eval', 'canary')) {
            Fail "DF_UNKNOWN_ORCH_SUBCOMMAND:$sub"
        }
        $subRest = if ($rest.Count -gt 1) { @($rest[1..($rest.Count - 1)]) } else { @() }
        if ($sub -ceq 'pilot-log') {
            $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('Summary', 'Json') -ValueFlags @('ProjectRoot', 'LogPath')
            if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
            $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
            $plArgs = @()
            if ($parsed.Values.Contains('LogPath')) { $plArgs += @('--log-path', [string]$parsed.Values['LogPath']) }
            $plRes = Invoke-NodeJsonScript -ScriptPath (Join-Path $dfScriptsRoot 'm1-pilot-log.mjs') -ScriptArgs $plArgs -WorkingDirectory $ctx.ProjectRoot
            if ($plRes.ExitCode -ne 0) { Fail "DF_ORCH_PILOT_LOG_FAILED:exit=$($plRes.ExitCode)" }
            Write-OutputResult -Data ($plRes.StdOut | ConvertFrom-Json) -AsJson:([bool]$parsed.Switches['Json'])
            break
        }
        if ($sub -ceq 'adr01-eval') {
            $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('Json') -ValueFlags @('ProjectRoot', 'Action', 'BaselinePath')
            if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
            $act = if ($parsed.Values.Contains('Action')) { ([string]$parsed.Values['Action']).Trim().ToLowerInvariant() } else { 'status' }
            if ($act -notin @('status', 'record')) { Fail "DF_ADR01_INVALID_ACTION:$act" }
            $adArgs = @{ Action = $act; Json = $true }
            if ($parsed.Values.Contains('BaselinePath')) { $adArgs['BaselinePath'] = [string]$parsed.Values['BaselinePath'] }
            $global:LASTEXITCODE = 0
            $adOut = & (Join-Path $dfScriptsRoot 'record-adr01-eval.ps1') @adArgs
            if ($LASTEXITCODE -ne 0) { Fail "DF_ORCH_ADR01_FAILED:exit=$LASTEXITCODE" }
            Write-OutputResult -Data (($adOut -join "`n") | ConvertFrom-Json) -AsJson:([bool]$parsed.Switches['Json'])
            break
        }
        $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('OnlyGreen', 'Json') -ValueFlags @('ProjectRoot', 'DbPath', 'Limit', 'TaskId', 'Provider', 'Model', 'Channel', 'BootId', 'ImportScoreboard')
        if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }

        $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
        Assert-NotBareAdminRoot $ctx
        $orchCliPath = Join-Path $dfScriptsRoot '..\orchestrator\src\cli.mjs'
        if (-not (Test-Path -LiteralPath $orchCliPath -PathType Leaf)) {
            Fail 'DF_ORCH_CLI_MISSING'
        }

        $nodeArgs = [Collections.Generic.List[string]]::new()
        $nodeArgs.Add($sub)
        $nodeArgs.Add('--project-root')
        $nodeArgs.Add($ctx.ProjectRoot)
        if ($parsed.Values.Contains('DbPath')) { $nodeArgs.Add('--db'); $nodeArgs.Add([string]$parsed.Values['DbPath']) }
        if ($parsed.Values.Contains('Limit')) { $nodeArgs.Add('--limit'); $nodeArgs.Add([string]$parsed.Values['Limit']) }
        if ($parsed.Values.Contains('TaskId')) { $nodeArgs.Add('--task-id'); $nodeArgs.Add([string]$parsed.Values['TaskId']) }
        if ($parsed.Values.Contains('Provider')) { $nodeArgs.Add('--provider'); $nodeArgs.Add([string]$parsed.Values['Provider']) }
        if ($parsed.Values.Contains('Model')) { $nodeArgs.Add('--model'); $nodeArgs.Add([string]$parsed.Values['Model']) }
        if ($parsed.Values.Contains('Channel')) { $nodeArgs.Add('--channel'); $nodeArgs.Add([string]$parsed.Values['Channel']) }
        if ($parsed.Values.Contains('BootId')) { $nodeArgs.Add('--boot-id'); $nodeArgs.Add([string]$parsed.Values['BootId']) }
        if ($parsed.Values.Contains('ImportScoreboard')) { $nodeArgs.Add('--import-scoreboard'); $nodeArgs.Add([string]$parsed.Values['ImportScoreboard']) }
        if ($parsed.Switches['OnlyGreen']) { $nodeArgs.Add('--only-green') }
        $nodeArgs.Add('--json')

        $orchRes = Invoke-NodeJsonScript -ScriptPath $orchCliPath -ScriptArgs @($nodeArgs) -WorkingDirectory $ctx.ProjectRoot
        if ($orchRes.ExitCode -ne 0) {
            if (-not [string]::IsNullOrWhiteSpace($orchRes.StdOut)) { [Console]::Out.Write($orchRes.StdOut) }
            if (-not [string]::IsNullOrWhiteSpace($orchRes.StdErr)) { [Console]::Error.Write($orchRes.StdErr) }
            Fail "DF_ORCH_FAILED:$sub`:exit=$($orchRes.ExitCode)"
        }
        $orchObj = $orchRes.StdOut | ConvertFrom-Json
        Write-OutputResult -Data $orchObj -AsJson:([bool]$parsed.Switches['Json'])
        break
    }

    'ask' {
        Import-Module (Join-Path $dfScriptsRoot 'lib/OperatorDesk.psm1') -Force
        $parsed = Parse-CliTokens -Tokens $rest -SwitchFlags @('Json') -ValueFlags @('DataRoot', 'ProjectRoot', 'ProjectId', 'ThreadId', 'Text', 'TextFile', 'Title', 'Intent', 'AuthorKind', 'AuthorId', 'Channel', 'ClientMessageId', 'ExpectedVersion')
        if ($parsed.Values.Contains('Text') -and $parsed.Values.Contains('TextFile')) {
            Fail 'DF_DESK_TEXT_CONFLICT'
        }
        $textVal = if ($parsed.Values.Contains('TextFile')) {
            $tfPath = [string]$parsed.Values['TextFile']
            if (-not [IO.File]::Exists($tfPath)) { Fail "DF_DESK_TEXT_FILE_NOT_FOUND:$tfPath" }
            [IO.File]::ReadAllText($tfPath, $utf8)
        } elseif ($parsed.Values.Contains('Text')) {
            [string]$parsed.Values['Text']
        } elseif ($parsed.Positionals.Count -gt 0) {
            $parsed.Positionals -join ' '
        } else {
            Fail 'DF_DESK_TEXT_REQUIRED'
        }
        $dataRootVal = if ($parsed.Values.Contains('DataRoot')) { [string]$parsed.Values['DataRoot'] } else { '' }
        $intentVal = if ($parsed.Values.Contains('Intent')) { [string]$parsed.Values['Intent'] } else { 'question' }
        $threadIdVal = if ($parsed.Values.Contains('ThreadId')) { [string]$parsed.Values['ThreadId'] } else { '' }
        if ([string]::IsNullOrWhiteSpace($threadIdVal)) {
            $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
            $titleVal = if ($parsed.Values.Contains('Title')) {
                [string]$parsed.Values['Title']
            } else {
                $tClean = $textVal.Trim()
                if ($tClean.Length -gt 80) { $tClean.Substring(0, 77) + '...' } else { $tClean }
            }
            $newThrArgs = @{
                DataRoot    = $dataRootVal
                ProjectRoot = $ctx.ProjectRoot
                Title       = $titleVal
                Intent      = $intentVal
            }
            if ($parsed.Values.Contains('ProjectId')) { $newThrArgs['ProjectId'] = [string]$parsed.Values['ProjectId'] }
            $createdThread = New-DfDeskThread @newThrArgs
            $threadIdVal = [string]$createdThread.thread_id
        }
        $askArgs = @{
            DataRoot = $dataRootVal
            ThreadId = $threadIdVal
            Text     = $textVal
            Intent   = $intentVal
        }
        if ($parsed.Values.Contains('AuthorKind')) { $askArgs['AuthorKind'] = [string]$parsed.Values['AuthorKind'] }
        if ($parsed.Values.Contains('AuthorId')) { $askArgs['AuthorId'] = [string]$parsed.Values['AuthorId'] }
        if ($parsed.Values.Contains('Channel')) { $askArgs['Channel'] = [string]$parsed.Values['Channel'] }
        if ($parsed.Values.Contains('ClientMessageId')) { $askArgs['ClientMessageId'] = [string]$parsed.Values['ClientMessageId'] }
        if ($parsed.Values.Contains('ExpectedVersion')) { $askArgs['ExpectedVersion'] = [int]$parsed.Values['ExpectedVersion'] }
        $res = Add-DfDeskMessage @askArgs
        Write-OutputResult -Data $res -AsJson:([bool]$parsed.Switches['Json'])
        break
    }

    'approve' {
        Import-Module (Join-Path $dfScriptsRoot 'lib/OperatorDesk.psm1') -Force
        $parsed = Parse-CliTokens -Tokens $rest -SwitchFlags @('ConfirmStep2', 'Json') -ValueFlags @('DataRoot', 'ProjectRoot', 'ThreadId', 'GateType', 'Decision', 'OperationKey', 'TargetSha256', 'MsgId', 'PermitId', 'Rationale', 'OwnerDecisionsPath')
        if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
        foreach ($req in @('ThreadId', 'GateType', 'OperationKey', 'TargetSha256')) {
            if (-not $parsed.Values.Contains($req)) { Fail "DF_APPROVE_MISSING:$req" }
        }
        $appArgs = @{
            ThreadId     = [string]$parsed.Values['ThreadId']
            GateType     = [string]$parsed.Values['GateType']
            OperationKey = [string]$parsed.Values['OperationKey']
            TargetSha256 = [string]$parsed.Values['TargetSha256']
        }
        if ($parsed.Values.Contains('DataRoot')) { $appArgs['DataRoot'] = [string]$parsed.Values['DataRoot'] }
        if ($parsed.Values.Contains('Decision')) { $appArgs['Decision'] = [string]$parsed.Values['Decision'] }
        if ($parsed.Values.Contains('MsgId')) { $appArgs['MsgId'] = [string]$parsed.Values['MsgId'] }
        if ($parsed.Values.Contains('PermitId')) { $appArgs['PermitId'] = [string]$parsed.Values['PermitId'] }
        if ($parsed.Values.Contains('Rationale')) { $appArgs['Rationale'] = [string]$parsed.Values['Rationale'] }
        if ($parsed.Values.Contains('OwnerDecisionsPath')) { $appArgs['OwnerDecisionsPath'] = [string]$parsed.Values['OwnerDecisionsPath'] }
        if ($parsed.Values.Contains('ProjectRoot')) { $appArgs['ProjectRoot'] = [string]$parsed.Values['ProjectRoot'] }
        if ($parsed.Switches['ConfirmStep2']) { $appArgs['ConfirmStep2'] = $true }
        $res = Invoke-DfDeskApprove @appArgs
        Write-OutputResult -Data $res -AsJson:([bool]$parsed.Switches['Json'])
        break
    }

    'desk' {
        if ($rest.Count -lt 1) { Fail 'DF_DESK_SUBCOMMAND_REQUIRED' }
        $sub = ([string]$rest[0]).Trim().ToLowerInvariant()
        $subRest = @(if ($rest.Count -gt 1) { $rest[1..($rest.Count - 1)] })
        Import-Module (Join-Path $dfScriptsRoot 'lib/OperatorDesk.psm1') -Force

        switch ($sub) {
            'init' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('Force', 'Json') -ValueFlags @('DataRoot')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                $initArgs = @{}
                if ($parsed.Values.Contains('DataRoot')) { $initArgs['DataRoot'] = [string]$parsed.Values['DataRoot'] }
                if ($parsed.Switches['Force']) { $initArgs['Force'] = $true }
                $res = Initialize-DfDeskDataRoot @initArgs
                Write-OutputResult -Data $res -AsJson:([bool]$parsed.Switches['Json'])
                break
            }
            'roster' {
                $act = if ($subRest.Count -gt 0 -and -not ([string]$subRest[0]).StartsWith('-', [StringComparison]::Ordinal)) {
                    ([string]$subRest[0]).Trim().ToLowerInvariant()
                } else {
                    'list'
                }
                $actRest = if ($subRest.Count -gt 0 -and -not ([string]$subRest[0]).StartsWith('-', [StringComparison]::Ordinal)) {
                    if ($subRest.Count -gt 1) { @($subRest[1..($subRest.Count - 1)]) } else { @() }
                } else {
                    $subRest
                }
                switch ($act) {
                    'list' {
                        $parsed = Parse-CliTokens -Tokens $actRest -SwitchFlags @('Json') -ValueFlags @('DataRoot')
                        if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                        $rArgs = @{}
                        if ($parsed.Values.Contains('DataRoot')) { $rArgs['DataRoot'] = [string]$parsed.Values['DataRoot'] }
                        $res = Get-DfDeskRoster @rArgs
                        Write-OutputResult -Data $res -AsJson:([bool]$parsed.Switches['Json'])
                        break
                    }
                    'enable' {
                        $parsed = Parse-CliTokens -Tokens $actRest -SwitchFlags @('Json') -ValueFlags @('DataRoot', 'AgentId')
                        if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                        if (-not $parsed.Values.Contains('AgentId')) { Fail 'DF_DESK_MISSING:AgentId' }
                        $sArgs = @{ AgentId = [string]$parsed.Values['AgentId']; EnabledGlobal = $true }
                        if ($parsed.Values.Contains('DataRoot')) { $sArgs['DataRoot'] = [string]$parsed.Values['DataRoot'] }
                        $res = Set-DfDeskRosterAgent @sArgs
                        Write-OutputResult -Data $res -AsJson:([bool]$parsed.Switches['Json'])
                        break
                    }
                    'disable' {
                        $parsed = Parse-CliTokens -Tokens $actRest -SwitchFlags @('Json') -ValueFlags @('DataRoot', 'AgentId')
                        if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                        if (-not $parsed.Values.Contains('AgentId')) { Fail 'DF_DESK_MISSING:AgentId' }
                        $sArgs = @{ AgentId = [string]$parsed.Values['AgentId']; EnabledGlobal = $false }
                        if ($parsed.Values.Contains('DataRoot')) { $sArgs['DataRoot'] = [string]$parsed.Values['DataRoot'] }
                        $res = Set-DfDeskRosterAgent @sArgs
                        Write-OutputResult -Data $res -AsJson:([bool]$parsed.Switches['Json'])
                        break
                    }
                    'lead' {
                        $parsed = Parse-CliTokens -Tokens $actRest -SwitchFlags @('Json') -ValueFlags @('DataRoot', 'AgentId')
                        if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                        if (-not $parsed.Values.Contains('AgentId')) { Fail 'DF_DESK_MISSING:AgentId' }
                        $lArgs = @{ AgentId = [string]$parsed.Values['AgentId'] }
                        if ($parsed.Values.Contains('DataRoot')) { $lArgs['DataRoot'] = [string]$parsed.Values['DataRoot'] }
                        $res = Set-DfDeskLeadAgent @lArgs
                        Write-OutputResult -Data $res -AsJson:([bool]$parsed.Switches['Json'])
                        break
                    }
                    'set' {
                        $parsed = Parse-CliTokens -Tokens $actRest -SwitchFlags @('Json') -ValueFlags @('DataRoot', 'AgentId', 'Enabled', 'HealthStatus', 'AllowedDataClasses', 'VendorFamily', 'Transport', 'ExchangeDir', 'DisplayName')
                        if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                        if (-not $parsed.Values.Contains('AgentId')) { Fail 'DF_DESK_MISSING:AgentId' }
                        $sArgs = @{ AgentId = [string]$parsed.Values['AgentId'] }
                        if ($parsed.Values.Contains('DataRoot')) { $sArgs['DataRoot'] = [string]$parsed.Values['DataRoot'] }
                        if ($parsed.Values.Contains('Enabled')) {
                            $rawEnabled = ([string]$parsed.Values['Enabled']).Trim()
                            if ($rawEnabled -ieq 'true') {
                                $sArgs['EnabledGlobal'] = $true
                            } elseif ($rawEnabled -ieq 'false') {
                                $sArgs['EnabledGlobal'] = $false
                            } else {
                                Fail "DF_DESK_INVALID_BOOL:Enabled:$rawEnabled"
                            }
                        }
                        if ($parsed.Values.Contains('HealthStatus')) { $sArgs['HealthStatus'] = [string]$parsed.Values['HealthStatus'] }
                        if ($parsed.Values.Contains('AllowedDataClasses')) {
                            $sArgs['AllowedDataClasses'] = @(([string]$parsed.Values['AllowedDataClasses']).Split(',') | ForEach-Object { $_.Trim() } | Where-Object { $_ })
                        }
                        if ($parsed.Values.Contains('VendorFamily')) { $sArgs['VendorFamily'] = [string]$parsed.Values['VendorFamily'] }
                        if ($parsed.Values.Contains('Transport')) { $sArgs['Transport'] = [string]$parsed.Values['Transport'] }
                        if ($parsed.Values.Contains('ExchangeDir')) { $sArgs['ExchangeDir'] = [string]$parsed.Values['ExchangeDir'] }
                        if ($parsed.Values.Contains('DisplayName')) { $sArgs['DisplayName'] = [string]$parsed.Values['DisplayName'] }
                        $res = Set-DfDeskRosterAgent @sArgs
                        Write-OutputResult -Data $res -AsJson:([bool]$parsed.Switches['Json'])
                        break
                    }
                    'add' {
                        $parsed = Parse-CliTokens -Tokens $actRest -SwitchFlags @('Disabled', 'Json') -ValueFlags @('DataRoot', 'AgentId', 'DisplayName', 'VendorFamily', 'Transport', 'Capabilities', 'AllowedDataClasses', 'DefaultRoleLens', 'CostTier', 'HealthStatus', 'ExchangeDir')
                        if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                        foreach ($req in @('AgentId', 'DisplayName', 'VendorFamily')) {
                            if (-not $parsed.Values.Contains($req)) { Fail "DF_DESK_MISSING:$req" }
                        }
                        $aArgs = @{
                            AgentId       = [string]$parsed.Values['AgentId']
                            DisplayName   = [string]$parsed.Values['DisplayName']
                            VendorFamily  = [string]$parsed.Values['VendorFamily']
                            EnabledGlobal = (-not [bool]$parsed.Switches['Disabled'])
                        }
                        if ($parsed.Values.Contains('DataRoot')) { $aArgs['DataRoot'] = [string]$parsed.Values['DataRoot'] }
                        if ($parsed.Values.Contains('Transport')) { $aArgs['Transport'] = [string]$parsed.Values['Transport'] }
                        if ($parsed.Values.Contains('Capabilities')) {
                            $aArgs['Capabilities'] = @(([string]$parsed.Values['Capabilities']).Split(',') | ForEach-Object { $_.Trim() } | Where-Object { $_ })
                        }
                        if ($parsed.Values.Contains('AllowedDataClasses')) {
                            $aArgs['AllowedDataClasses'] = @(([string]$parsed.Values['AllowedDataClasses']).Split(',') | ForEach-Object { $_.Trim() } | Where-Object { $_ })
                        }
                        if ($parsed.Values.Contains('DefaultRoleLens')) { $aArgs['DefaultRoleLens'] = [string]$parsed.Values['DefaultRoleLens'] }
                        if ($parsed.Values.Contains('CostTier')) { $aArgs['CostTier'] = [string]$parsed.Values['CostTier'] }
                        if ($parsed.Values.Contains('HealthStatus')) { $aArgs['HealthStatus'] = [string]$parsed.Values['HealthStatus'] }
                        if ($parsed.Values.Contains('ExchangeDir')) { $aArgs['ExchangeDir'] = [string]$parsed.Values['ExchangeDir'] }
                        $res = Add-DfDeskRosterAgent @aArgs
                        Write-OutputResult -Data $res -AsJson:([bool]$parsed.Switches['Json'])
                        break
                    }
                    default { Fail "DF_UNKNOWN_DESK_ROSTER_ACTION:$act" }
                }
                break
            }
            'new' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('Json') -ValueFlags @('DataRoot', 'ProjectRoot', 'ProjectId', 'Title', 'Intent', 'DispatchMode', 'TaskId', 'ThreadId', 'TtlDays')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                if (-not $parsed.Values.Contains('Title')) { Fail 'DF_DESK_MISSING:Title' }
                $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
                $nArgs = @{
                    ProjectRoot = $ctx.ProjectRoot
                    Title       = [string]$parsed.Values['Title']
                }
                if ($parsed.Values.Contains('DataRoot')) { $nArgs['DataRoot'] = [string]$parsed.Values['DataRoot'] }
                if ($parsed.Values.Contains('ProjectId')) { $nArgs['ProjectId'] = [string]$parsed.Values['ProjectId'] }
                if ($parsed.Values.Contains('Intent')) { $nArgs['Intent'] = [string]$parsed.Values['Intent'] }
                if ($parsed.Values.Contains('DispatchMode')) { $nArgs['DispatchMode'] = [string]$parsed.Values['DispatchMode'] }
                if ($parsed.Values.Contains('TaskId')) { $nArgs['TaskId'] = [string]$parsed.Values['TaskId'] }
                if ($parsed.Values.Contains('ThreadId')) { $nArgs['ThreadId'] = [string]$parsed.Values['ThreadId'] }
                if ($parsed.Values.Contains('TtlDays')) { $nArgs['TtlDays'] = [int]$parsed.Values['TtlDays'] }
                $res = New-DfDeskThread @nArgs
                Write-OutputResult -Data $res -AsJson:([bool]$parsed.Switches['Json'])
                break
            }
            'list' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('Json') -ValueFlags @('DataRoot', 'ProjectId', 'State')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                $lArgs = @{}
                if ($parsed.Values.Contains('DataRoot')) { $lArgs['DataRoot'] = [string]$parsed.Values['DataRoot'] }
                if ($parsed.Values.Contains('ProjectId')) { $lArgs['ProjectId'] = [string]$parsed.Values['ProjectId'] }
                if ($parsed.Values.Contains('State')) { $lArgs['State'] = [string]$parsed.Values['State'] }
                $res = Get-DfDeskThreadList @lArgs
                Write-OutputResult -Data $res -AsJson:([bool]$parsed.Switches['Json'])
                break
            }
            'read' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('Json') -ValueFlags @('DataRoot', 'ThreadId')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                if (-not $parsed.Values.Contains('ThreadId')) { Fail 'DF_DESK_MISSING:ThreadId' }
                $rdArgs = @{ ThreadId = [string]$parsed.Values['ThreadId'] }
                if ($parsed.Values.Contains('DataRoot')) { $rdArgs['DataRoot'] = [string]$parsed.Values['DataRoot'] }
                $res = Get-DfDeskThread @rdArgs
                Write-OutputResult -Data $res -AsJson:([bool]$parsed.Switches['Json'])
                break
            }
            'ask' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('Json') -ValueFlags @('DataRoot', 'ProjectRoot', 'ProjectId', 'ThreadId', 'Text', 'TextFile', 'Title', 'Intent', 'AuthorKind', 'AuthorId', 'Channel', 'ClientMessageId', 'ExpectedVersion')
                if ($parsed.Values.Contains('Text') -and $parsed.Values.Contains('TextFile')) {
                    Fail 'DF_DESK_TEXT_CONFLICT'
                }
                $textVal = if ($parsed.Values.Contains('TextFile')) {
                    $tfPath = [string]$parsed.Values['TextFile']
                    if (-not [IO.File]::Exists($tfPath)) { Fail "DF_DESK_TEXT_FILE_NOT_FOUND:$tfPath" }
                    [IO.File]::ReadAllText($tfPath, $utf8)
                } elseif ($parsed.Values.Contains('Text')) {
                    [string]$parsed.Values['Text']
                } elseif ($parsed.Positionals.Count -gt 0) {
                    $parsed.Positionals -join ' '
                } else {
                    Fail 'DF_DESK_TEXT_REQUIRED'
                }
                $dataRootVal = if ($parsed.Values.Contains('DataRoot')) { [string]$parsed.Values['DataRoot'] } else { '' }
                $intentVal = if ($parsed.Values.Contains('Intent')) { [string]$parsed.Values['Intent'] } else { 'question' }
                $threadIdVal = if ($parsed.Values.Contains('ThreadId')) { [string]$parsed.Values['ThreadId'] } else { '' }
                if ([string]::IsNullOrWhiteSpace($threadIdVal)) {
                    $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
                    $titleVal = if ($parsed.Values.Contains('Title')) {
                        [string]$parsed.Values['Title']
                    } else {
                        $tClean = $textVal.Trim()
                        if ($tClean.Length -gt 80) { $tClean.Substring(0, 77) + '...' } else { $tClean }
                    }
                    $newThrArgs = @{
                        DataRoot    = $dataRootVal
                        ProjectRoot = $ctx.ProjectRoot
                        Title       = $titleVal
                        Intent      = $intentVal
                    }
                    if ($parsed.Values.Contains('ProjectId')) { $newThrArgs['ProjectId'] = [string]$parsed.Values['ProjectId'] }
                    $createdThread = New-DfDeskThread @newThrArgs
                    $threadIdVal = [string]$createdThread.thread_id
                }
                $askArgs = @{
                    DataRoot = $dataRootVal
                    ThreadId = $threadIdVal
                    Text     = $textVal
                    Intent   = $intentVal
                }
                if ($parsed.Values.Contains('AuthorKind')) { $askArgs['AuthorKind'] = [string]$parsed.Values['AuthorKind'] }
                if ($parsed.Values.Contains('AuthorId')) { $askArgs['AuthorId'] = [string]$parsed.Values['AuthorId'] }
                if ($parsed.Values.Contains('Channel')) { $askArgs['Channel'] = [string]$parsed.Values['Channel'] }
                if ($parsed.Values.Contains('ClientMessageId')) { $askArgs['ClientMessageId'] = [string]$parsed.Values['ClientMessageId'] }
                if ($parsed.Values.Contains('ExpectedVersion')) { $askArgs['ExpectedVersion'] = [int]$parsed.Values['ExpectedVersion'] }
                $res = Add-DfDeskMessage @askArgs
                Write-OutputResult -Data $res -AsJson:([bool]$parsed.Switches['Json'])
                break
            }
            'dispatch' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('AllEnabled', 'IncludeManualRelay', 'AllowRedactedManualRelay', 'DryRun', 'Json') -ValueFlags @('DataRoot', 'ProjectRoot', 'ThreadId', 'Prompt', 'PromptFile', 'Agents', 'Preset', 'DispatchMode', 'LeadAgentId', 'QuorumMin', 'ExchangeRoot', 'SharedKbRoot')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                if (-not $parsed.Values.Contains('ThreadId')) { Fail 'DF_DESK_MISSING:ThreadId' }
                if ($parsed.Values.Contains('Prompt') -and $parsed.Values.Contains('PromptFile')) {
                    Fail 'DF_DESK_PROMPT_CONFLICT'
                }
                $promptVal = if ($parsed.Values.Contains('PromptFile')) {
                    $pfPath = [string]$parsed.Values['PromptFile']
                    if (-not [IO.File]::Exists($pfPath)) { Fail "DF_DESK_PROMPT_FILE_NOT_FOUND:$pfPath" }
                    [IO.File]::ReadAllText($pfPath, $utf8)
                } elseif ($parsed.Values.Contains('Prompt')) {
                    [string]$parsed.Values['Prompt']
                } else {
                    Fail 'DF_DESK_MISSING:Prompt'
                }
                $dArgs = @{
                    ThreadId = [string]$parsed.Values['ThreadId']
                    Prompt   = $promptVal
                }
                if ($parsed.Values.Contains('DataRoot')) { $dArgs['DataRoot'] = [string]$parsed.Values['DataRoot'] }
                if ($parsed.Values.Contains('ProjectRoot')) { $dArgs['ProjectRoot'] = [string]$parsed.Values['ProjectRoot'] }
                if ($parsed.Values.Contains('Agents')) {
                    $dArgs['AgentIds'] = @(([string]$parsed.Values['Agents']).Split(',') | ForEach-Object { $_.Trim() } | Where-Object { $_ })
                }
                if ($parsed.Values.Contains('Preset')) { $dArgs['PresetId'] = [string]$parsed.Values['Preset'] }
                if ($parsed.Switches['AllEnabled']) { $dArgs['AllEnabled'] = $true }
                if ($parsed.Values.Contains('DispatchMode')) { $dArgs['DispatchMode'] = [string]$parsed.Values['DispatchMode'] }
                if ($parsed.Values.Contains('LeadAgentId')) { $dArgs['LeadAgentId'] = [string]$parsed.Values['LeadAgentId'] }
                if ($parsed.Values.Contains('QuorumMin')) { $dArgs['QuorumMin'] = [int]$parsed.Values['QuorumMin'] }
                if ($parsed.Values.Contains('ExchangeRoot')) { $dArgs['ExchangeRoot'] = [string]$parsed.Values['ExchangeRoot'] }
                if ($parsed.Values.Contains('SharedKbRoot')) { $dArgs['SharedKbRoot'] = [string]$parsed.Values['SharedKbRoot'] }
                if ($parsed.Switches['IncludeManualRelay']) { $dArgs['IncludeManualRelay'] = $true }
                if ($parsed.Switches['AllowRedactedManualRelay']) { $dArgs['AllowRedactedManualRelay'] = $true }
                if ($parsed.Switches['DryRun']) { $dArgs['DryRun'] = $true }
                $res = Invoke-DfDeskDispatch @dArgs
                Write-OutputResult -Data $res -AsJson:([bool]$parsed.Switches['Json'])
                break
            }
            'collect' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('Json') -ValueFlags @('DataRoot', 'ThreadId', 'AgentId', 'DispatchId', 'ExchangeRoot', 'ResponseText', 'ResponsePath', 'ExpectedSha256')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                foreach ($req in @('ThreadId', 'AgentId')) {
                    if (-not $parsed.Values.Contains($req)) { Fail "DF_DESK_MISSING:$req" }
                }
                $cArgs = @{
                    ThreadId = [string]$parsed.Values['ThreadId']
                    AgentId  = [string]$parsed.Values['AgentId']
                }
                if ($parsed.Values.Contains('DataRoot')) { $cArgs['DataRoot'] = [string]$parsed.Values['DataRoot'] }
                if ($parsed.Values.Contains('DispatchId')) { $cArgs['DispatchId'] = [string]$parsed.Values['DispatchId'] }
                if ($parsed.Values.Contains('ExchangeRoot')) { $cArgs['ExchangeRoot'] = [string]$parsed.Values['ExchangeRoot'] }
                if ($parsed.Values.Contains('ResponseText')) { $cArgs['ResponseText'] = [string]$parsed.Values['ResponseText'] }
                if ($parsed.Values.Contains('ResponsePath')) { $cArgs['ResponsePath'] = [string]$parsed.Values['ResponsePath'] }
                if ($parsed.Values.Contains('ExpectedSha256')) { $cArgs['ExpectedSha256'] = [string]$parsed.Values['ExpectedSha256'] }
                $res = Invoke-DfDeskCollectResponse @cArgs
                Write-OutputResult -Data $res -AsJson:([bool]$parsed.Switches['Json'])
                break
            }
            'synthesize' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('ForceQuorum', 'Json') -ValueFlags @('DataRoot', 'ThreadId', 'DispatchId', 'QuorumMin')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                if (-not $parsed.Values.Contains('ThreadId')) { Fail 'DF_DESK_MISSING:ThreadId' }
                $sArgs = @{ ThreadId = [string]$parsed.Values['ThreadId'] }
                if ($parsed.Values.Contains('DataRoot')) { $sArgs['DataRoot'] = [string]$parsed.Values['DataRoot'] }
                if ($parsed.Values.Contains('DispatchId')) { $sArgs['DispatchId'] = [string]$parsed.Values['DispatchId'] }
                if ($parsed.Values.Contains('QuorumMin')) { $sArgs['QuorumMin'] = [int]$parsed.Values['QuorumMin'] }
                if ($parsed.Switches['ForceQuorum']) { $sArgs['ForceQuorum'] = $true }
                $res = Invoke-DfDeskSynthesize @sArgs
                Write-OutputResult -Data $res -AsJson:([bool]$parsed.Switches['Json'])
                break
            }
            'approve' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('ConfirmStep2', 'Json') -ValueFlags @('DataRoot', 'ProjectRoot', 'ThreadId', 'GateType', 'Decision', 'OperationKey', 'TargetSha256', 'MsgId', 'PermitId', 'Rationale', 'OwnerDecisionsPath')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                foreach ($req in @('ThreadId', 'GateType', 'OperationKey', 'TargetSha256')) {
                    if (-not $parsed.Values.Contains($req)) { Fail "DF_APPROVE_MISSING:$req" }
                }
                $appArgs = @{
                    ThreadId     = [string]$parsed.Values['ThreadId']
                    GateType     = [string]$parsed.Values['GateType']
                    OperationKey = [string]$parsed.Values['OperationKey']
                    TargetSha256 = [string]$parsed.Values['TargetSha256']
                }
                if ($parsed.Values.Contains('DataRoot')) { $appArgs['DataRoot'] = [string]$parsed.Values['DataRoot'] }
                if ($parsed.Values.Contains('Decision')) { $appArgs['Decision'] = [string]$parsed.Values['Decision'] }
                if ($parsed.Values.Contains('MsgId')) { $appArgs['MsgId'] = [string]$parsed.Values['MsgId'] }
                if ($parsed.Values.Contains('PermitId')) { $appArgs['PermitId'] = [string]$parsed.Values['PermitId'] }
                if ($parsed.Values.Contains('Rationale')) { $appArgs['Rationale'] = [string]$parsed.Values['Rationale'] }
                if ($parsed.Values.Contains('OwnerDecisionsPath')) { $appArgs['OwnerDecisionsPath'] = [string]$parsed.Values['OwnerDecisionsPath'] }
                if ($parsed.Values.Contains('ProjectRoot')) { $appArgs['ProjectRoot'] = [string]$parsed.Values['ProjectRoot'] }
                if ($parsed.Switches['ConfirmStep2']) { $appArgs['ConfirmStep2'] = $true }
                $res = Invoke-DfDeskApprove @appArgs
                Write-OutputResult -Data $res -AsJson:([bool]$parsed.Switches['Json'])
                break
            }
            'export' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('DryRun', 'Json') -ValueFlags @('DataRoot', 'ProjectRoot', 'ThreadId', 'TaskId', 'OutPath')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                if (-not $parsed.Values.Contains('ThreadId')) { Fail 'DF_DESK_MISSING:ThreadId' }
                $eArgs = @{ ThreadId = [string]$parsed.Values['ThreadId'] }
                if ($parsed.Values.Contains('DataRoot')) { $eArgs['DataRoot'] = [string]$parsed.Values['DataRoot'] }
                if ($parsed.Values.Contains('ProjectRoot')) { $eArgs['ProjectRoot'] = [string]$parsed.Values['ProjectRoot'] }
                if ($parsed.Values.Contains('TaskId')) { $eArgs['TaskId'] = [string]$parsed.Values['TaskId'] }
                if ($parsed.Values.Contains('OutPath')) { $eArgs['OutPath'] = [string]$parsed.Values['OutPath'] }
                if ($parsed.Switches['DryRun']) { $eArgs['DryRun'] = $true }
                $res = Export-DfDeskThreadToGit @eArgs
                Write-OutputResult -Data $res -AsJson:([bool]$parsed.Switches['Json'])
                break
            }
            'purge' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('Archive', 'DryRun', 'Json') -ValueFlags @('DataRoot', 'Mode', 'TtlDays', 'AsOfUtc', 'ThreadId', 'IndexDbPath')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                $pArgs = @{}
                if ($parsed.Values.Contains('DataRoot')) { $pArgs['DataRoot'] = [string]$parsed.Values['DataRoot'] }
                if ($parsed.Values.Contains('Mode')) { $pArgs['Mode'] = [string]$parsed.Values['Mode'] }
                if ($parsed.Values.Contains('TtlDays')) { $pArgs['TtlDays'] = [int]$parsed.Values['TtlDays'] }
                if ($parsed.Values.Contains('AsOfUtc')) { $pArgs['AsOfUtc'] = [string]$parsed.Values['AsOfUtc'] }
                if ($parsed.Values.Contains('ThreadId')) { $pArgs['ThreadId'] = [string]$parsed.Values['ThreadId'] }
                if ($parsed.Values.Contains('IndexDbPath')) { $pArgs['IndexDbPath'] = [string]$parsed.Values['IndexDbPath'] }
                if ($parsed.Switches['Archive']) { $pArgs['Archive'] = $true }
                if ($parsed.Switches['DryRun']) { $pArgs['DryRun'] = $true }
                $res = Invoke-DfDeskPurge @pArgs
                Write-OutputResult -Data $res -AsJson:([bool]$parsed.Switches['Json'])
                break
            }
            'status' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('Json') -ValueFlags @('DataRoot', 'ProjectRoot', 'ExchangeRoot', 'HubRoot', 'OwnerDecisionsPath')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                $stArgs = @{}
                if ($parsed.Values.Contains('DataRoot')) { $stArgs['DataRoot'] = [string]$parsed.Values['DataRoot'] }
                if ($parsed.Values.Contains('ProjectRoot')) { $stArgs['ProjectRoot'] = [string]$parsed.Values['ProjectRoot'] }
                if ($parsed.Values.Contains('ExchangeRoot')) { $stArgs['ExchangeRoot'] = [string]$parsed.Values['ExchangeRoot'] }
                if ($parsed.Values.Contains('HubRoot')) { $stArgs['HubRoot'] = [string]$parsed.Values['HubRoot'] }
                if ($parsed.Values.Contains('OwnerDecisionsPath')) { $stArgs['OwnerDecisionsPath'] = [string]$parsed.Values['OwnerDecisionsPath'] }
                $res = Get-DfDeskStatus @stArgs
                Write-OutputResult -Data $res -AsJson:([bool]$parsed.Switches['Json'])
                break
            }
            'owner-decisions' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('Json') -ValueFlags @('ProjectRoot', 'JournalPath', 'ProjectId')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
                Assert-NotBareAdminRoot $ctx
                foreach ($req in @('JournalPath', 'ProjectId')) {
                    if (-not $parsed.Values.Contains($req)) { Fail "DF_OWNER_DECISIONS_MISSING:$req" }
                }
                $global:LASTEXITCODE = 0
                & (Join-Path $dfScriptsRoot 'update-project-owner-decisions.ps1') -JournalPath ([string]$parsed.Values['JournalPath']) -ProjectId ([string]$parsed.Values['ProjectId']) -Baselines @()
                if ($LASTEXITCODE -ne 0) { Fail "DF_OWNER_DECISIONS_FAILED:exit=$LASTEXITCODE" }
                Write-OutputResult -Data ([ordered]@{ status = 'ok'; projectId = [string]$parsed.Values['ProjectId'] }) -AsJson:([bool]$parsed.Switches['Json'])
                break
            }
            default { Fail "DF_UNKNOWN_DESK_SUBCOMMAND:$sub" }
        }
        break
    }

}
