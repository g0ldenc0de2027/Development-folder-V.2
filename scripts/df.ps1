#Requires -Version 7.6
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$cliArgs = @($args)
$utf8 = [Text.UTF8Encoding]::new($false, $true)
$cliVersion = '1.0.0-v3.1'

function Fail([string]$Code) {
    throw $Code
}

function Invoke-CleanGit {
    param(
        [Parameter(Mandatory)][string]$WorkingDirectory,
        [Parameter(Mandatory)][string[]]$Arguments
    )

    $gitCmd = Get-Command git -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($null -eq $gitCmd) { Fail 'DF_GIT_UNAVAILABLE' }

    $psi = [Diagnostics.ProcessStartInfo]::new()
    $psi.FileName = $gitCmd.Source
    $psi.UseShellExecute = $false
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.StandardOutputEncoding = $utf8
    $psi.StandardErrorEncoding = $utf8

    foreach ($name in @($psi.Environment.Keys)) {
        if ($name.StartsWith('GIT_', [StringComparison]::OrdinalIgnoreCase)) {
            $null = $psi.Environment.Remove($name)
        }
    }
    $psi.Environment['GCM_INTERACTIVE'] = 'never'
    $psi.Environment['LC_ALL'] = 'C'

    foreach ($arg in (@('--no-pager', '--no-optional-locks', '-C', $WorkingDirectory) + $Arguments)) {
        $psi.ArgumentList.Add($arg)
    }

    $process = [Diagnostics.Process]::Start($psi)
    $cancel = [Threading.CancellationTokenSource]::new()
    try {
        $stdoutTask = $process.StandardOutput.ReadToEndAsync($cancel.Token)
        $stderrTask = $process.StandardError.ReadToEndAsync($cancel.Token)
        if (-not $process.WaitForExit(30000)) {
            try { if (-not $process.HasExited) { $process.Kill($true) } } catch {}
            Fail 'DF_GIT_TIMEOUT'
        }
        if (-not [Threading.Tasks.Task]::WaitAll([Threading.Tasks.Task[]]@($stdoutTask, $stderrTask), 2000)) {
            Fail 'DF_GIT_OUTPUT_TIMEOUT'
        }
        return [pscustomobject]@{
            ExitCode = $process.ExitCode
            StdOut   = $stdoutTask.GetAwaiter().GetResult()
            StdErr   = $stderrTask.GetAwaiter().GetResult()
        }
    } finally {
        $cancel.Cancel()
        $cancel.Dispose()
        $process.Dispose()
    }
}

function Invoke-PwshScript {
    param(
        [Parameter(Mandatory)][string]$ScriptPath,
        [string[]]$ScriptArgs = @(),
        [string]$WorkingDirectory
    )

    $pwshExe = (Get-Process -Id $PID).Path
    $psi = [Diagnostics.ProcessStartInfo]::new()
    $psi.FileName = $pwshExe
    $psi.UseShellExecute = $false
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.StandardOutputEncoding = $utf8
    $psi.StandardErrorEncoding = $utf8
    if (-not [string]::IsNullOrWhiteSpace($WorkingDirectory)) {
        $psi.WorkingDirectory = $WorkingDirectory
    }
    foreach ($name in @($psi.Environment.Keys)) {
        if ($name.StartsWith('GIT_', [StringComparison]::OrdinalIgnoreCase)) {
            $null = $psi.Environment.Remove($name)
        }
    }
    $psi.Environment['GCM_INTERACTIVE'] = 'never'

    foreach ($arg in (@('-NoLogo', '-NoProfile', '-NonInteractive', '-File', $ScriptPath) + $ScriptArgs)) {
        $psi.ArgumentList.Add($arg)
    }

    $process = [Diagnostics.Process]::Start($psi)
    $cancel = [Threading.CancellationTokenSource]::new()
    try {
        $stdoutTask = $process.StandardOutput.ReadToEndAsync($cancel.Token)
        $stderrTask = $process.StandardError.ReadToEndAsync($cancel.Token)
        if (-not $process.WaitForExit(180000)) {
            try { if (-not $process.HasExited) { $process.Kill($true) } } catch {}
            Fail 'DF_SUBPROCESS_TIMEOUT'
        }
        if (-not [Threading.Tasks.Task]::WaitAll([Threading.Tasks.Task[]]@($stdoutTask, $stderrTask), 2000)) {
            Fail 'DF_SUBPROCESS_OUTPUT_TIMEOUT'
        }
        return [pscustomobject]@{
            ExitCode = $process.ExitCode
            StdOut   = $stdoutTask.GetAwaiter().GetResult()
            StdErr   = $stderrTask.GetAwaiter().GetResult()
        }
    } finally {
        $cancel.Cancel()
        $cancel.Dispose()
        $process.Dispose()
    }
}

function Parse-CliTokens {
    param(
        [string[]]$Tokens,
        [string[]]$SwitchFlags = @(),
        [string[]]$ValueFlags = @()
    )

    $values = [ordered]@{}
    $switches = [ordered]@{}
    $positionals = [Collections.Generic.List[string]]::new()
    for ($i = 0; $i -lt $Tokens.Count; $i++) {
        $tok = $Tokens[$i]
        if ($tok -is [string] -and $tok.StartsWith('-', [StringComparison]::Ordinal)) {
            $norm = $tok.TrimStart('-')
            $matchedSwitch = $SwitchFlags | Where-Object { $_ -ieq $norm } | Select-Object -First 1
            if ($matchedSwitch) {
                $switches[$matchedSwitch] = $true
                continue
            }
            $matchedValue = $ValueFlags | Where-Object { $_ -ieq $norm } | Select-Object -First 1
            if ($matchedValue) {
                if (($i + 1) -ge $Tokens.Count) { Fail "DF_MISSING_OPTION_VALUE:$matchedValue" }
                $values[$matchedValue] = $Tokens[$i + 1]
                $i++
                continue
            }
            Fail "DF_UNKNOWN_OPTION:$tok"
        }
        $positionals.Add($tok)
    }
    return [pscustomobject]@{
        Positionals = @($positionals)
        Values      = $values
        Switches    = $switches
    }
}

function Resolve-ProjectContext([string]$ExplicitRoot) {
    $candidate = if ([string]::IsNullOrWhiteSpace($ExplicitRoot)) {
        (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
    } else {
        if (-not (Test-Path -LiteralPath $ExplicitRoot -PathType Container)) { Fail 'DF_PROJECT_ROOT_MISSING' }
        (Resolve-Path -LiteralPath $ExplicitRoot).Path
    }
    $commonRes = Invoke-CleanGit -WorkingDirectory $candidate -Arguments @('rev-parse', '--path-format=absolute', '--git-common-dir')
    $commonDir = if ($commonRes.ExitCode -eq 0) {
        [IO.Path]::GetFullPath($commonRes.StdOut.Trim())
    } else { $null }
    $adminRoot = if ($null -ne $commonDir -and [IO.Path]::GetFileName($commonDir) -ceq '.git') {
        Split-Path -Parent $commonDir
    } else { $null }

    return [pscustomobject]@{
        ProjectRoot = $candidate
        CommonDir   = $commonDir
        AdminRoot   = $adminRoot
        ScriptsRoot = (Join-Path $PSScriptRoot '')
    }
}

function Read-JsonIfExists([string]$Path) {
    if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) { return $null }
    [IO.File]::ReadAllText($Path, $utf8) | ConvertFrom-Json
}

function Write-OutputResult {
    param(
        [Parameter(Mandatory)]$Data,
        [bool]$AsJson = $false,
        [scriptblock]$HumanFormatter = $null
    )
    if ($AsJson) {
        $json = ($Data | ConvertTo-Json -Depth 12) -replace "`r`n", "`n"
        [Console]::Out.Write($json.TrimEnd() + "`n")
    } elseif ($null -ne $HumanFormatter) {
        & $HumanFormatter $Data
    } else {
        $Data | Format-List
    }
}

$command = if ($cliArgs.Count -gt 0) { [string]$cliArgs[0] } else { 'help' }
$rest = if ($cliArgs.Count -gt 1) { @($cliArgs[1..($cliArgs.Count - 1)]) } else { @() }
$commandKey = $command.Trim().ToLowerInvariant()

switch ($commandKey) {
    'help' {
        $parsed = Parse-CliTokens -Tokens $rest -SwitchFlags @('Json')
        if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
        $catalog = [ordered]@{
            cliVersion = $cliVersion
            commands   = @(
                [ordered]@{ name = 'help'; summary = 'Show available df commands and options (-Json)' },
                [ordered]@{ name = 'version'; summary = 'Show df CLI, runtime, and repository metadata (-ProjectRoot, -Json)' },
                [ordered]@{ name = 'doctor'; summary = 'Run runtime, worktree audit, and KB diagnostics (-ProjectRoot, -Json)' },
                [ordered]@{ name = 'task'; summary = 'Manage linked task worktrees (new, list, scope, audit)' },
                [ordered]@{ name = 'kb'; summary = 'Forward operations to scripts/kb.ps1 (check, search, get, context, capture, doctor)' },
                [ordered]@{ name = 'gate'; summary = 'Run quick CLI/KB verification (-Quick) or full quality gate (-Full)' },
                [ordered]@{ name = 'pr'; summary = 'Inspect GitHub PR status or run check-squash-preflight.ps1 (status, preflight)' },
                [ordered]@{ name = 'viewer'; summary = 'Start local project-viewer or sync history and CI telemetry (start, sync)' }
            )
        }
        Write-OutputResult -Data $catalog -AsJson ([bool]$parsed.Switches['Json']) -HumanFormatter {
            param($d)
            Write-Output "df ($($d.cliVersion)) — Personal Software Studio CLI"
            foreach ($c in $d.commands) {
                Write-Output ("  {0,-10} {1}" -f $c.name, $c.summary)
            }
        }
        break
    }

    'version' {
        $parsed = Parse-CliTokens -Tokens $rest -SwitchFlags @('Json') -ValueFlags @('ProjectRoot')
        if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
        $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
        $runtimeCfg = Read-JsonIfExists (Join-Path $ctx.ProjectRoot 'config/runtime-support.json')
        $repoCfg = Read-JsonIfExists (Join-Path $ctx.ProjectRoot 'config/github/repository.json')
        $headRes = Invoke-CleanGit -WorkingDirectory $ctx.ProjectRoot -Arguments @('rev-parse', 'HEAD')
        $branchRes = Invoke-CleanGit -WorkingDirectory $ctx.ProjectRoot -Arguments @('symbolic-ref', '--quiet', '--short', 'HEAD')
        $payload = [ordered]@{
            cliVersion = $cliVersion
            powerShell = $PSVersionTable.PSVersion.ToString()
            minPs      = if ($runtimeCfg) { [string]$runtimeCfg.powerShell.minimumVersion } else { $null }
            repository = if ($repoCfg) { [string]$repoCfg.repository } else { $null }
            headSha    = if ($headRes.ExitCode -eq 0) { $headRes.StdOut.Trim() } else { $null }
            branch     = if ($branchRes.ExitCode -eq 0) { $branchRes.StdOut.Trim() } else { $null }
        }
        Write-OutputResult -Data $payload -AsJson ([bool]$parsed.Switches['Json'])
        break
    }

    'doctor' {
        $parsed = Parse-CliTokens -Tokens $rest -SwitchFlags @('Json') -ValueFlags @('ProjectRoot')
        if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
        $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
        $checks = [ordered]@{}
        $allOk = $true

        $rt = Invoke-PwshScript -ScriptPath (Join-Path $PSScriptRoot 'verify-runtime.ps1') -ScriptArgs @('-Quiet') -WorkingDirectory $ctx.ProjectRoot
        $checks.runtime = [ordered]@{ pass = ($rt.ExitCode -eq 0); exitCode = $rt.ExitCode }
        if ($rt.ExitCode -ne 0) { $allOk = $false }

        $wtAudit = Invoke-PwshScript -ScriptPath (Join-Path $PSScriptRoot 'task-worktree-audit.ps1') -ScriptArgs @('-Mode', 'Audit', '-RepositoryRoot', $ctx.ProjectRoot) -WorkingDirectory $ctx.ProjectRoot
        $checks.worktreeAudit = [ordered]@{ pass = ($wtAudit.ExitCode -eq 0); exitCode = $wtAudit.ExitCode }
        if ($wtAudit.ExitCode -ne 0) { $allOk = $false }

        $kbDoc = Invoke-PwshScript -ScriptPath (Join-Path $PSScriptRoot 'kb.ps1') -ScriptArgs @('doctor', '-ProjectRoot', $ctx.ProjectRoot) -WorkingDirectory $ctx.ProjectRoot
        $kbDocData = if ($kbDoc.ExitCode -eq 0) { $kbDoc.StdOut | ConvertFrom-Json } else { $null }
        $checks.kbDoctor = [ordered]@{ pass = ($kbDoc.ExitCode -eq 0); data = $kbDocData }
        if ($kbDoc.ExitCode -ne 0) { $allOk = $false }

        $kbChk = Invoke-PwshScript -ScriptPath (Join-Path $PSScriptRoot 'kb.ps1') -ScriptArgs @('check', '-ProjectRoot', $ctx.ProjectRoot) -WorkingDirectory $ctx.ProjectRoot
        $kbChkData = if ($kbChk.ExitCode -eq 0) { $kbChk.StdOut | ConvertFrom-Json } else { $null }
        $checks.kbCheck = [ordered]@{ pass = ($kbChk.ExitCode -eq 0 -and $null -ne $kbChkData -and $kbChkData.result.integrity -ceq 'pass'); data = $kbChkData }
        if (-not $checks.kbCheck.pass) { $allOk = $false }

        $report = [ordered]@{
            status      = if ($allOk) { 'pass' } else { 'fail' }
            projectRoot = $ctx.ProjectRoot
            checks      = $checks
        }
        Write-OutputResult -Data $report -AsJson ([bool]$parsed.Switches['Json'])
        if (-not $allOk) { Fail 'DF_DOCTOR_FAILED' }
        break
    }

    'task' {
        if ($rest.Count -lt 1) { Fail 'DF_TASK_SUBCOMMAND_REQUIRED' }
        $sub = ([string]$rest[0]).Trim().ToLowerInvariant()
        $subRest = if ($rest.Count -gt 1) { @($rest[1..($rest.Count - 1)]) } else { @() }

        switch ($sub) {
            'new' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('DryRun', 'Json') -ValueFlags @('TaskId', 'Slug', 'Title', 'BaseRef', 'ProjectRoot')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                $taskId = [string]$parsed.Values['TaskId']
                $slug = [string]$parsed.Values['Slug']
                $title = [string]$parsed.Values['Title']
                $baseRef = if ($parsed.Values.Contains('BaseRef')) { [string]$parsed.Values['BaseRef'] } else { 'origin/main' }

                if ($taskId -cnotmatch '\AT-[0-9]{3,}\z') { Fail 'DF_INVALID_TASK_ID' }
                if ($slug -cnotmatch '\A[a-z0-9]+(?:-[a-z0-9]+)*\z') { Fail 'DF_INVALID_TASK_SLUG' }
                if ([string]::IsNullOrWhiteSpace($title)) { $title = $slug.Replace('-', ' ') }

                $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
                if ([string]::IsNullOrWhiteSpace($ctx.AdminRoot)) { Fail 'DF_ADMIN_ROOT_REQUIRED' }

                $repoCfg = Read-JsonIfExists (Join-Path $ctx.ProjectRoot 'config/github/repository.json')
                if ($null -eq $repoCfg -or $null -eq $repoCfg.commitIdentity) { Fail 'DF_REPOSITORY_POLICY_MISSING' }
                $login = [string]$repoCfg.commitIdentity.login
                $uid = [string]$repoCfg.commitIdentity.userId
                if ([string]::IsNullOrWhiteSpace($login) -or $uid -cnotmatch '\A[1-9][0-9]*\z') { Fail 'DF_REPOSITORY_IDENTITY_INVALID' }
                $noreplyDomain = 'users.noreply.github.com'
                $email = "${uid}+${login}@${noreplyDomain}"

                $wtPath = Join-Path $ctx.AdminRoot ".worktrees/$taskId"
                $branchName = "task/$taskId-$slug"
                $cardRel = "tasks/$taskId-$slug.md"
                $cardPath = Join-Path $wtPath $cardRel

                if (Test-Path -LiteralPath $wtPath) { Fail 'DF_WORKTREE_ALREADY_EXISTS' }
                $refCheck = Invoke-CleanGit -WorkingDirectory $ctx.AdminRoot -Arguments @('show-ref', '--verify', '--quiet', "refs/heads/$branchName")
                if ($refCheck.ExitCode -eq 0) { Fail 'DF_BRANCH_ALREADY_EXISTS' }
                $baseCheck = Invoke-CleanGit -WorkingDirectory $ctx.AdminRoot -Arguments @('rev-parse', '--verify', '--end-of-options', "$baseRef^{commit}")
                if ($baseCheck.ExitCode -ne 0) { Fail 'DF_BASE_REF_NOT_FOUND' }

                $result = [ordered]@{
                    status       = if ($parsed.Switches['DryRun']) { 'dry_run' } else { 'created' }
                    taskId       = $taskId
                    slug         = $slug
                    branch       = $branchName
                    baseRef      = $baseRef
                    baseSha      = $baseCheck.StdOut.Trim()
                    worktreePath = $wtPath
                    cardPath     = $cardPath
                    identity     = [ordered]@{ login = $login; userId = $uid }
                }

                if (-not $parsed.Switches['DryRun']) {
                    $addRes = Invoke-CleanGit -WorkingDirectory $ctx.AdminRoot -Arguments @('worktree', 'add', '-b', $branchName, $wtPath, $baseRef)
                    if ($addRes.ExitCode -ne 0) { Fail ("DF_WORKTREE_ADD_FAILED:" + $addRes.StdErr.Trim()) }

                    $cfgPairs = @(
                        @('core.bare', 'false'),
                        @('user.name', $login),
                        @('user.email', $email),
                        @('user.useConfigOnly', 'true'),
                        @('etalon.identity.login', $login),
                        @('etalon.identity.userId', $uid)
                    )
                    foreach ($pair in $cfgPairs) {
                        $cRes = Invoke-CleanGit -WorkingDirectory $wtPath -Arguments @('config', '--worktree', $pair[0], $pair[1])
                        if ($cRes.ExitCode -ne 0) { Fail ("DF_WORKTREE_CONFIG_FAILED:$($pair[0])") }
                    }
                    $insideRes = Invoke-CleanGit -WorkingDirectory $wtPath -Arguments @('rev-parse', '--is-inside-work-tree')
                    if ($insideRes.ExitCode -ne 0 -or $insideRes.StdOut.Trim() -cne 'true') {
                        Fail 'DF_WORKTREE_NOT_INSIDE_TREE'
                    }

                    $tasksDir = Split-Path -Parent $cardPath
                    if (-not (Test-Path -LiteralPath $tasksDir -PathType Container)) {
                        [void][IO.Directory]::CreateDirectory($tasksDir)
                    }
                    $cardLines = @(
                        "# $taskId — $title",
                        '',
                        'Статус: in_progress',
                        '',
                        '## Зона файлов',
                        '',
                        "- ``$cardRel``",
                        '',
                        '## Приёмка',
                        '',
                        '- Заполнить критерии приёмки и список изменяемых файлов до коммита.'
                    )
                    $cardBody = ($cardLines -join "`n") + "`n"
                    [IO.File]::WriteAllText($cardPath, $cardBody, $utf8)
                }

                Write-OutputResult -Data $result -AsJson ([bool]$parsed.Switches['Json'])
                break
            }

            'list' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('Json') -ValueFlags @('ProjectRoot')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
                $wtRes = Invoke-CleanGit -WorkingDirectory $ctx.ProjectRoot -Arguments @('worktree', 'list', '--porcelain')
                if ($wtRes.ExitCode -ne 0) { Fail 'DF_WORKTREE_LIST_FAILED' }

                $items = [Collections.Generic.List[object]]::new()
                $cur = [ordered]@{ path = $null; head = $null; branch = $null; bare = $false }
                foreach ($line in (@($wtRes.StdOut -split "`r?`n") + '')) {
                    if ([string]::IsNullOrEmpty($line)) {
                        if ($cur.path) {
                            $clean = $true
                            if (-not $cur.bare -and (Test-Path -LiteralPath $cur.path -PathType Container)) {
                                $stRes = Invoke-CleanGit -WorkingDirectory $cur.path -Arguments @('status', '--porcelain')
                                $clean = ($stRes.ExitCode -eq 0 -and [string]::IsNullOrWhiteSpace($stRes.StdOut))
                            }
                            $items.Add([pscustomobject][ordered]@{
                                path   = $cur.path
                                branch = $cur.branch
                                head   = $cur.head
                                bare   = $cur.bare
                                clean  = $clean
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
                $data = [ordered]@{ count = $items.Count; worktrees = @($items) }
                Write-OutputResult -Data $data -AsJson ([bool]$parsed.Switches['Json']) -HumanFormatter {
                    param($d)
                    $d.worktrees | Format-Table branch, clean, head, path -AutoSize
                }
                break
            }

            'scope' {
                $parsed = Parse-CliTokens -Tokens $subRest -ValueFlags @('TaskId', 'BaseRef', 'ProjectRoot')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                $taskId = [string]$parsed.Values['TaskId']
                if ($taskId -cnotmatch '\AT-[0-9]{3,}\z') { Fail 'DF_INVALID_TASK_ID' }
                $null = Resolve-ProjectContext $parsed.Values['ProjectRoot']
                $scopeArgs = @{ TaskId = $taskId }
                if ($parsed.Values.Contains('BaseRef')) { $scopeArgs['BaseRef'] = [string]$parsed.Values['BaseRef'] }
                & (Join-Path $PSScriptRoot 'verify-task-scope.ps1') @scopeArgs
                if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
                break
            }

            'audit' {
                $parsed = Parse-CliTokens -Tokens $subRest -ValueFlags @('ProjectRoot')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
                & (Join-Path $PSScriptRoot 'task-worktree-audit.ps1') -Mode Audit -RepositoryRoot $ctx.ProjectRoot
                if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
                break
            }

            default { Fail "DF_UNKNOWN_TASK_SUBCOMMAND:$sub" }
        }
        break
    }

    'kb' {
        $hasProjectRoot = $false
        foreach ($tok in $rest) {
            if ($tok -is [string] -and $tok -ieq '-ProjectRoot') { $hasProjectRoot = $true; break }
        }
        $kbArgs = @($rest)
        if (-not $hasProjectRoot) {
            $ctx = Resolve-ProjectContext $null
            $kbArgs += @('-ProjectRoot', $ctx.ProjectRoot)
        }
        $kbScript = Join-Path $PSScriptRoot 'kb.ps1'
        & (Get-Process -Id $PID).Path -NoLogo -NoProfile -NonInteractive -File $kbScript @kbArgs
        if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
        break
    }

    'gate' {
        $parsed = Parse-CliTokens -Tokens $rest -SwitchFlags @('Quick', 'Full', 'Json') -ValueFlags @('ProjectRoot')
        if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
        if ($parsed.Switches['Quick'] -and $parsed.Switches['Full']) { Fail 'DF_GATE_CONFLICTING_MODES' }
        $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
        if ($parsed.Switches['Full']) {
            & (Join-Path $ctx.ProjectRoot 'scripts/quality-gate.ps1')
            if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
        } else {
            $psFiles = @(Get-ChildItem -LiteralPath (Join-Path $ctx.ProjectRoot 'scripts'), (Join-Path $ctx.ProjectRoot 'tests') -Filter '*.ps*' -Recurse -File)
            foreach ($file in $psFiles) {
                $tokens = $null
                $errors = $null
                $null = [Management.Automation.Language.Parser]::ParseFile($file.FullName, [ref]$tokens, [ref]$errors)
                if ($errors.Count -gt 0) { Fail ("DF_SYNTAX_ERROR:" + $file.Name) }
            }
            $r1 = Invoke-PwshScript -ScriptPath (Join-Path $ctx.ProjectRoot 'tests/kb-regressions.ps1') -WorkingDirectory $ctx.ProjectRoot
            if ($r1.ExitCode -ne 0) { Fail ("DF_KB_REGRESSIONS_FAILED:" + $r1.StdErr.Trim()) }
            $summary = [ordered]@{
                mode        = 'quick'
                status      = 'pass'
                parsedFiles = $psFiles.Count
                kbCheck     = 'pass'
            }
            Write-OutputResult -Data $summary -AsJson ([bool]$parsed.Switches['Json'])
        }
        break
    }

    'pr' {
        if ($rest.Count -lt 1) { Fail 'DF_PR_SUBCOMMAND_REQUIRED' }
        $sub = ([string]$rest[0]).Trim().ToLowerInvariant()
        $subRest = if ($rest.Count -gt 1) { @($rest[1..($rest.Count - 1)]) } else { @() }
        $ctx = Resolve-ProjectContext $null
        $repoCfg = Read-JsonIfExists (Join-Path $ctx.ProjectRoot 'config/github/repository.json')
        $repoSlug = if ($repoCfg) { [string]$repoCfg.repository } else { Fail 'DF_REPOSITORY_POLICY_MISSING' }

        switch ($sub) {
            'status' {
                $parsed = Parse-CliTokens -Tokens $subRest -ValueFlags @('Number')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                if ($parsed.Values.Contains('Number')) {
                    & gh pr checks ([string]$parsed.Values['Number']) -R $repoSlug
                } else {
                    & gh pr list -R $repoSlug --state open --limit 50
                }
                if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
                break
            }
            'preflight' {
                $parsed = Parse-CliTokens -Tokens $subRest -ValueFlags @('Number', 'HeadSha', 'BaseSha', 'MergeResultSha', 'RunId')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                foreach ($req in @('Number', 'HeadSha', 'BaseSha', 'MergeResultSha', 'RunId')) {
                    if (-not $parsed.Values.Contains($req)) { Fail "DF_PREFLIGHT_MISSING:$req" }
                }
                & (Join-Path $PSScriptRoot 'github/check-squash-preflight.ps1') `
                    -Number ([int]$parsed.Values['Number']) `
                    -HeadSha ([string]$parsed.Values['HeadSha']) `
                    -BaseSha ([string]$parsed.Values['BaseSha']) `
                    -MergeResultSha ([string]$parsed.Values['MergeResultSha']) `
                    -RunId ([string]$parsed.Values['RunId'])
                if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
                break
            }
            default { Fail "DF_UNKNOWN_PR_SUBCOMMAND:$sub" }
        }
        break
    }

    'viewer' {
        if ($rest.Count -lt 1) { Fail 'DF_VIEWER_SUBCOMMAND_REQUIRED' }
        $sub = ([string]$rest[0]).Trim().ToLowerInvariant()
        $subRest = if ($rest.Count -gt 1) { @($rest[1..($rest.Count - 1)]) } else { @() }

        switch ($sub) {
            'start' {
                $parsed = Parse-CliTokens -Tokens $subRest -ValueFlags @('RegistryPath', 'Port')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                if (-not $parsed.Values.Contains('RegistryPath')) { Fail 'DF_VIEWER_REGISTRY_REQUIRED' }
                $port = if ($parsed.Values.Contains('Port')) { [int]$parsed.Values['Port'] } else { 8765 }
                & (Join-Path $PSScriptRoot 'project-viewer.ps1') -RegistryPath ([string]$parsed.Values['RegistryPath']) -Port $port
                if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
                break
            }
            'sync' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('Apply') -ValueFlags @('RegistryPath', 'ProjectRoot')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                if (-not $parsed.Values.Contains('RegistryPath')) { Fail 'DF_VIEWER_REGISTRY_REQUIRED' }
                $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
                $repoCfg = Read-JsonIfExists (Join-Path $ctx.ProjectRoot 'config/github/repository.json')
                if ($null -eq $repoCfg) { Fail 'DF_REPOSITORY_POLICY_MISSING' }
                $regFile = Get-Item -LiteralPath ([string]$parsed.Values['RegistryPath']) -Force
                $reg = [IO.File]::ReadAllText($regFile.FullName, $utf8) | ConvertFrom-Json -AsHashtable
                $applyMode = [bool]$parsed.Switches['Apply']
                foreach ($p in $reg.projects) {
                    if ($p.ContainsKey('historyPath') -and -not [string]::IsNullOrWhiteSpace($p.historyPath)) {
                        $hp = [IO.Path]::GetFullPath($p.historyPath, $regFile.DirectoryName)
                        & (Join-Path $PSScriptRoot 'sync-project-merge-history.ps1') -HistoryPath $hp -Repository ([string]$repoCfg.repository) -ProjectId ([string]$p.id) -Apply:$applyMode
                        if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
                    }
                    if ($p.ContainsKey('telemetryPath') -and -not [string]::IsNullOrWhiteSpace($p.telemetryPath)) {
                        $tp = [IO.Path]::GetFullPath($p.telemetryPath, $regFile.DirectoryName)
                        & (Join-Path $PSScriptRoot 'sync-project-ci-telemetry.ps1') -TelemetryPath $tp -Repository ([string]$repoCfg.repository) -ProjectId ([string]$p.id) -Apply:$applyMode
                        if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
                    }
                }
                break
            }
            default { Fail "DF_UNKNOWN_VIEWER_SUBCOMMAND:$sub" }
        }
        break
    }

    default { Fail "DF_UNKNOWN_COMMAND:$commandKey" }
}
