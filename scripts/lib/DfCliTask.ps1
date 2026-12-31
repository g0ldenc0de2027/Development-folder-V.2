#Requires -Version 7.6
# Extracted from scripts/df.ps1 to keep CLI entrypoint well under the 1500 LOC budget.
# Dot-sourced inside the 'task' switch branch; shares $rest, $utf8, and helper module imports.

$dfScriptsDir = Split-Path -Parent $PSScriptRoot
if ($rest.Count -lt 1) { Fail 'DF_TASK_SUBCOMMAND_REQUIRED' }
$sub = ([string]$rest[0]).Trim().ToLowerInvariant()
$subRest = @(if ($rest.Count -gt 1) { $rest[1..($rest.Count - 1)] })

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
        $null = Assert-SafeGitRef -RefValue $baseRef -ErrorCode 'DF_INVALID_BASEREF'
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
            $addRes = Invoke-CleanGit -WorkingDirectory $ctx.AdminRoot -Arguments @('worktree', 'add', '-b', $branchName, $wtPath, '--end-of-options', $baseRef)
            if ($addRes.ExitCode -ne 0) { Fail ("DF_WORKTREE_ADD_FAILED:" + $addRes.StdErr.Trim()) }

            try {
                $cfgPairs = @(
                    @('core.bare', 'false'),
                    @('core.autocrlf', 'false'),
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
            } catch {
                $null = Invoke-CleanGit -WorkingDirectory $ctx.AdminRoot -Arguments @('worktree', 'remove', '--force', $wtPath)
                $null = Invoke-CleanGit -WorkingDirectory $ctx.AdminRoot -Arguments @('worktree', 'prune')
                $null = Invoke-CleanGit -WorkingDirectory $ctx.AdminRoot -Arguments @('branch', '-D', $branchName)
                throw
            }
        }

        Write-OutputResult -Data $result -AsJson:([bool]$parsed.Switches['Json'])
        break
    }

    'list' {
        $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('Json') -ValueFlags @('ProjectRoot')
        if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
        $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
        # A linked worktree's core.bare=false can hide the bare record in Git's list.
        $listRoot = $ctx.ProjectRoot
        if ($ctx.AdminRoot -and $ctx.AdminRoot -ine $ctx.ProjectRoot -and
            [IO.File]::Exists((Join-Path $ctx.ProjectRoot '.git'))) {
            $adminBare = Invoke-CleanGit -WorkingDirectory $ctx.AdminRoot -Arguments @('rev-parse', '--is-bare-repository')
            if ($adminBare.ExitCode -eq 0 -and $adminBare.StdOut.Trim() -ceq 'true') {
                $listRoot = $ctx.AdminRoot
            }
        }
        $wtRes = Invoke-CleanGit -WorkingDirectory $listRoot -Arguments @('worktree', 'list', '--porcelain')
        if ($wtRes.ExitCode -ne 0) { Fail 'DF_WORKTREE_LIST_FAILED' }

        $items = [Collections.Generic.List[object]]::new()
        $cur = [ordered]@{ path = $null; head = $null; branch = $null; bare = $false }
        foreach ($line in (@($wtRes.StdOut -split "`r?`n") + '')) {
            if ([string]::IsNullOrEmpty($line)) {
                if ($cur.path) {
                    $stRes = $null
                    if (-not $cur.bare -and (Test-Path -LiteralPath $cur.path -PathType Container)) {
                        $stRes = Invoke-CleanGit -WorkingDirectory $cur.path -Arguments @('status', '--porcelain')
                    }
                    $items.Add((Get-DfTaskListItem -Entry $cur -GitStatus $stRes))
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
        Write-OutputResult -Data $data -AsJson:([bool]$parsed.Switches['Json']) -HumanFormatter {
            param($d)
            $bare = @($d.worktrees | Where-Object bare).Count
            $missing = @($d.worktrees | Where-Object state -CEQ 'missing').Count
            $workingDirs = $d.count - $bare - $missing
            "registered=$($d.count) bare=$bare workingDirs=$workingDirs missing=$missing"
            $d.worktrees | Format-Table state, branch, head, path -AutoSize
        }
        break
    }

    'scope' {
        $parsed = Parse-CliTokens -Tokens $subRest -ValueFlags @('TaskId', 'BaseRef', 'ProjectRoot')
        if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
        $taskId = [string]$parsed.Values['TaskId']
        if ($taskId -cnotmatch '\AT-[0-9]{3,}\z') { Fail 'DF_INVALID_TASK_ID' }
        $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
        $scopeArgs = @{
            TaskId      = $taskId
            ProjectRoot = $ctx.ProjectRoot
        }
        if ($parsed.Values.Contains('BaseRef')) { $scopeArgs['BaseRef'] = [string]$parsed.Values['BaseRef'] }
        & (Join-Path $dfScriptsDir 'verify-task-scope.ps1') @scopeArgs
        # An in-process .ps1 may complete without setting a native exit code.
        if (-not $?) { Fail 'DF_TASK_SCOPE_FAILED' }
        break
    }

    'audit' {
        $evidenceFlags = @('TaskId','Number','HeadSha','BaseSha','MergeResultSha','RunId')
        $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('Json','HostedEvidence') -ValueFlags (@('ProjectRoot','ClosureSha') + $evidenceFlags)
        if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
        $asJson = [bool]$parsed.Switches['Json']
        if ($parsed.Switches['HostedEvidence']) {
            if ($parsed.Values.Contains('ProjectRoot') -or @($evidenceFlags | Where-Object { -not $parsed.Values.Contains($_) }).Count -gt 0) {
                Fail 'DF_TASK_AUDIT_EVIDENCE_ARGS'
            }
            $preflightArgs = @{
                MergedTaskId = $parsed.Values['TaskId']
                Number = $parsed.Values['Number']
                HeadSha = $parsed.Values['HeadSha']
                BaseSha = $parsed.Values['BaseSha']
                MergeResultSha = $parsed.Values['MergeResultSha']
                RunId = $parsed.Values['RunId']
            }
            if ($parsed.Values.Contains('ClosureSha')) {
                $preflightArgs['ClosureSha'] = $parsed.Values['ClosureSha']
            }
            $verified = & (Join-Path $dfScriptsDir 'github/check-squash-preflight.ps1') @preflightArgs | ConvertFrom-Json
            Write-OutputResult -Data $verified -AsJson:$asJson -HumanFormatter {
                param($item)
                "TASK-HOSTED-EVIDENCE=PASS $($item.taskId) PR #$($item.prNumber) squash=$($item.squashSha)"
                $item.jobUrl
            }
            break
        }
        if ($parsed.Values.Contains('ClosureSha') -or @($evidenceFlags | Where-Object { $parsed.Values.Contains($_) }).Count -gt 0) {
            Fail 'DF_TASK_AUDIT_EVIDENCE_ARGS'
        }
        $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
        $wtAuditRes = Invoke-PwshScript -Stage 'worktreeAudit' -ScriptPath (Join-Path $dfScriptsDir 'task-worktree-audit.ps1') -ScriptArgs @('-Mode', 'Audit', '-RepositoryRoot', $ctx.ProjectRoot) -WorkingDirectory $ctx.ProjectRoot
        $wtAuditExit = $wtAuditRes.ExitCode
        if (-not $asJson) {
            foreach ($line in @($wtAuditRes.StdOut -split "`r?`n")) {
                if (-not [string]::IsNullOrEmpty($line)) { Write-Output $line }
            }
        }

        $activeTaskId = $null
        $branchRes = Invoke-CleanGit -WorkingDirectory $ctx.ProjectRoot -Arguments @('symbolic-ref', '--quiet', '--short', 'HEAD')
        if ($branchRes.ExitCode -eq 0 -and $branchRes.StdOut.Trim() -match '\Atask/(T-[0-9]{3,})(?:-|$)') {
            $activeTaskId = $Matches[1]
        }

        $baseRef = $null
        foreach ($candRef in @('origin/main', 'main')) {
            $ver = Invoke-CleanGit -WorkingDirectory $ctx.ProjectRoot -Arguments @('rev-parse', '--verify', '--quiet', '--end-of-options', "$candRef^{commit}")
            if ($ver.ExitCode -eq 0) {
                $baseRef = $candRef
                break
            }
        }

        $staleCards = [Collections.Generic.List[string]]::new()
        if ($baseRef -and [IO.Directory]::Exists((Join-Path $ctx.ProjectRoot 'tasks'))) {
            $treeRes = Invoke-CleanGit -WorkingDirectory $ctx.ProjectRoot -Arguments @('ls-tree', '--name-only', $baseRef, '--', 'tasks/')
            if ($treeRes.ExitCode -eq 0) {
                foreach ($entry in @($treeRes.StdOut -split "`r?`n")) {
                    $relPath = $entry.Trim()
                    if ($relPath -match '\Atasks/(T-\d+)-.*\.md\z') {
                        $tid = $Matches[1]
                        if ($tid -ceq $activeTaskId) { continue }
                        $fullCardPath = Join-Path $ctx.ProjectRoot $relPath
                        if ([IO.File]::Exists($fullCardPath)) {
                            $cardText = [IO.File]::ReadAllText($fullCardPath, $utf8)
                            $st = Get-DfTaskCardStatus -RawText $cardText
                            if ($st -ceq 'in_progress') {
                                $staleCards.Add($tid)
                            }
                        }
                    }
                }
            }
        }

        Import-Module (Join-Path $dfScriptsDir 'lib/TaskCard.psm1')
        $missingAcceptance = [Collections.Generic.SortedSet[string]]::new([StringComparer]::Ordinal)
        $tasksDir = Join-Path $ctx.ProjectRoot 'tasks'
        if ([IO.Directory]::Exists($tasksDir)) {
            $cards = Invoke-CleanGit -WorkingDirectory $ctx.ProjectRoot -Arguments @('-c','core.quotePath=false','ls-files','--','tasks/')
            if ($cards.ExitCode -ne 0 -and $wtAuditExit -eq 0) { Fail 'DF_TASK_AUDIT_CARD_LIST_FAILED' }
            foreach ($cardPath in @($cards.StdOut -split '\r?\n')) {
                if ($cardPath -cnotmatch '\Atasks/(?<id>T-[0-9]{3,})(?:-[^/\\]+)?\.md\z') { continue }
                $id = $Matches.id
                $card = Get-Item -LiteralPath (Join-Path $ctx.ProjectRoot $cardPath) -Force -ErrorAction SilentlyContinue
                if (!$card -or $card.PSIsContainer -or ($card.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
                    ($card.Directory.Attributes -band [IO.FileAttributes]::ReparsePoint)) { continue }
                $text = [IO.File]::ReadAllText($card.FullName, $utf8)
                if ((Get-DfTaskCardStatus -RawText $text) -cin @('done', 'merged') -and
                    [string]::IsNullOrWhiteSpace((Get-DfTaskCardAcceptanceText -RawText $text))) {
                    [void]$missingAcceptance.Add($id)
                }
            }
        }

        $auditOk = ($wtAuditExit -eq 0 -and $staleCards.Count -eq 0)
        if ($asJson) {
            $auditPayload = [ordered]@{
                status                 = if ($auditOk) { 'pass' } else { 'fail' }
                worktreeAuditOk        = ($wtAuditExit -eq 0)
                baseRef                = $baseRef
                activeTaskId           = $activeTaskId
                staleCount             = $staleCards.Count
                staleCards             = @($staleCards)
                missingAcceptanceCount = $missingAcceptance.Count
                missingAcceptanceCards = @($missingAcceptance)
            }
            Write-OutputResult -Data $auditPayload -AsJson:$true
        } else {
            foreach ($tid in $staleCards) {
                Write-Output "STALE-TASK-CARD: $tid (merged in $baseRef but status is in_progress)"
            }
            foreach ($tid in $missingAcceptance) {
                Write-Output "MISSING-TASK-ACCEPTANCE: $tid"
            }
            if ($staleCards.Count -eq 0) {
                Write-Output 'TASK-CARD-AUDIT=PASS (0 stale merged in_progress cards)'
            }
        }
        if ($wtAuditExit -ne 0) { $dfHandlerExit = $wtAuditExit; return }
        if ($staleCards.Count -gt 0) { Fail 'DF_TASK_AUDIT_STALE_CARDS' }
        break
    }

    'sync' {
        $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('Fetch', 'Strict', 'Json') -ValueFlags @('ProjectRoot')
        if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
        $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
        $syncData = Get-GitBaseSyncStatus -RepositoryRoot $ctx.ProjectRoot -Fetch:([bool]$parsed.Switches['Fetch'])
        Write-OutputResult -Data ([pscustomobject]$syncData) -AsJson:([bool]$parsed.Switches['Json'])
        if ($parsed.Switches['Strict']) {
            if ($syncData.status -ceq 'fetch_failed') { Fail 'DF_TASK_FETCH_FAILED' }
            if (-not $syncData.checked -or -not $syncData.isSynced) { Fail "DF_TASK_BEHIND_ORIGIN_MAIN:$($syncData.behindCount)" }
        }
        break
    }

    'gc' {
        $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('DryRun', 'Json', 'IncludeMergedWorktrees', 'Fetch', 'ForceDeleteInbox') -ValueFlags @('BaseRef', 'ProjectRoot')
        if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
        $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
        $dryRun = [bool]$parsed.Switches['DryRun']
        $includeMergedWorktrees = [bool]$parsed.Switches['IncludeMergedWorktrees']
        $currentRootFull = [IO.Path]::GetFullPath($ctx.ProjectRoot).TrimEnd([IO.Path]::DirectorySeparatorChar, [IO.Path]::AltDirectorySeparatorChar)

        if ($parsed.Switches['Fetch']) {
            $gcFetch = Invoke-CleanGit -WorkingDirectory $ctx.ProjectRoot -Arguments @('fetch', 'origin', 'main')
            if ($gcFetch.ExitCode -ne 0) { Fail 'DF_GC_FETCH_FAILED' }
        }

        $baseRef = if ($parsed.Values.Contains('BaseRef')) {
            [string]$parsed.Values['BaseRef']
        } else {
            $origChk = Invoke-CleanGit -WorkingDirectory $ctx.ProjectRoot -Arguments @('rev-parse', '--verify', '--quiet', 'origin/main')
            if ($origChk.ExitCode -eq 0) { 'origin/main' } else { 'main' }
        }
        $null = Assert-SafeGitRef -RefValue $baseRef -ErrorCode 'DF_GC_INVALID_BASEREF'
        $baseVerify = Invoke-CleanGit -WorkingDirectory $ctx.ProjectRoot -Arguments @('rev-parse', '--verify', '--quiet', '--end-of-options', "$baseRef^{commit}")
        if ($baseVerify.ExitCode -ne 0) { Fail "DF_GC_INVALID_BASEREF:$baseRef" }

        $activeBranches = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::Ordinal)
        $worktreePathByBranch = @{}
        $wtListRes = Invoke-CleanGit -WorkingDirectory $ctx.ProjectRoot -Arguments @('worktree', 'list', '--porcelain')
        if ($wtListRes.ExitCode -ne 0) { Fail 'DF_WORKTREE_LIST_FAILED' }
        $curWtPath = $null
        $curWtBranch = $null
        foreach ($line in (@($wtListRes.StdOut -split "`r?`n") + '')) {
            if ([string]::IsNullOrEmpty($line)) {
                if ($curWtBranch) {
                    $null = $activeBranches.Add($curWtBranch)
                    if ($curWtPath) { $worktreePathByBranch[$curWtBranch] = [IO.Path]::GetFullPath($curWtPath) }
                }
                $curWtPath = $null
                $curWtBranch = $null
                continue
            }
            if ($line.StartsWith('worktree ', [StringComparison]::Ordinal)) { $curWtPath = $line.Substring(9).Trim(); continue }
            if ($line.StartsWith('branch refs/heads/', [StringComparison]::Ordinal)) { $curWtBranch = $line.Substring(18).Trim(); continue }
        }

        $quarantine = Get-DfQuarantinedBranches -ProjectRoot $ctx.ProjectRoot

        $refsRes = Invoke-CleanGit -WorkingDirectory $ctx.ProjectRoot -Arguments @('for-each-ref', '--format=%(refname:short)', 'refs/heads/task/')
        if ($refsRes.ExitCode -ne 0) { Fail 'DF_GC_BRANCH_LIST_FAILED' }
        $taskBranches = @($refsRes.StdOut -split "`r?`n" | ForEach-Object { $_.Trim() } | Where-Object { $_ })

        $eligible = [Collections.Generic.List[string]]::new()
        $deleted = [Collections.Generic.List[string]]::new()
        $eligibleWorktrees = [Collections.Generic.List[string]]::new()
        $removedWorktrees = [Collections.Generic.List[string]]::new()
        $skippedActive = [Collections.Generic.List[string]]::new()
        $skippedDirtyWorktree = [Collections.Generic.List[string]]::new()
        $skippedInboxPending = [Collections.Generic.List[string]]::new()
        $skippedQuarantined = [Collections.Generic.List[string]]::new()
        $skippedUnmerged = [Collections.Generic.List[string]]::new()
        $forceDeleteBranches = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::Ordinal)
        $prunableWorktrees = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::Ordinal)

        $commitPatchIdCache = @{}
        $basePatchSetByMb = @{}
        $getGitPatchId = {
            param([string]$WorkingDirectory, [string[]]$DiffArgs)
            $gitExe = (Get-Command git -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1)
            if ($null -eq $gitExe) { return $null }
            $diffRes = Invoke-CleanGit -WorkingDirectory $WorkingDirectory -Arguments $DiffArgs
            if ($diffRes.ExitCode -ne 0 -or [string]::IsNullOrWhiteSpace($diffRes.StdOut)) { return @() }
            $psiP = [Diagnostics.ProcessStartInfo]::new($gitExe.Source)
            $psiP.UseShellExecute = $false; $psiP.RedirectStandardInput = $true; $psiP.RedirectStandardOutput = $true; $psiP.RedirectStandardError = $true
            $psiP.StandardInputEncoding = $utf8; $psiP.StandardOutputEncoding = $utf8; $psiP.StandardErrorEncoding = $utf8
            foreach ($k in @($psiP.Environment.Keys)) { if ($k.StartsWith('GIT_', [StringComparison]::OrdinalIgnoreCase)) { $null = $psiP.Environment.Remove($k) } }
            $psiP.ArgumentList.Add('patch-id'); $psiP.ArgumentList.Add('--stable')
            $procP = [Diagnostics.Process]::Start($psiP)
            try {
                $outTask = $procP.StandardOutput.ReadToEndAsync()
                $errTask = $procP.StandardError.ReadToEndAsync()
                $procP.StandardInput.Write($diffRes.StdOut)
                $procP.StandardInput.Close()
                if (-not $procP.WaitForExit(30000)) { try { if (-not $procP.HasExited) { $procP.Kill($true) } } catch {}; return @() }
                $outP = $outTask.GetAwaiter().GetResult()
                $null = $errTask.GetAwaiter().GetResult()
                if ($procP.ExitCode -ne 0) { return @() }
                return @(foreach ($pl in ($outP -split "`r?`n")) {
                    $pt = $pl.Trim()
                    if ($pt -match '^([0-9a-f]{40})\b') { $Matches[1] }
                })
            } finally {
                $procP.Dispose()
            }
        }
        $getCommitPatchIdMap = {
            param([string]$WorkingDirectory, [string[]]$CommitShas)
            $result = @{}
            $gitExe = (Get-Command git -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1)
            if ($null -eq $gitExe -or $CommitShas.Count -eq 0) { return $result }
            for ($offset = 0; $offset -lt $CommitShas.Count; $offset += 40) {
                $limit = [Math]::Min(40, $CommitShas.Count - $offset)
                $chunk = @($CommitShas[$offset..($offset + $limit - 1)])
                $diffRes = Invoke-CleanGit -WorkingDirectory $WorkingDirectory -Arguments (@('log', '-p', '--no-walk=unsorted', '--end-of-options') + $chunk)
                if ($diffRes.ExitCode -ne 0) { continue }
                foreach ($cSha in $chunk) { $result[$cSha] = '' }
                if ([string]::IsNullOrWhiteSpace($diffRes.StdOut)) { continue }
                $psiP = [Diagnostics.ProcessStartInfo]::new($gitExe.Source)
                $psiP.UseShellExecute = $false; $psiP.RedirectStandardInput = $true; $psiP.RedirectStandardOutput = $true; $psiP.RedirectStandardError = $true
                $psiP.StandardInputEncoding = $utf8; $psiP.StandardOutputEncoding = $utf8; $psiP.StandardErrorEncoding = $utf8
                foreach ($k in @($psiP.Environment.Keys)) { if ($k.StartsWith('GIT_', [StringComparison]::OrdinalIgnoreCase)) { $null = $psiP.Environment.Remove($k) } }
                $psiP.ArgumentList.Add('patch-id'); $psiP.ArgumentList.Add('--stable')
                $procP = [Diagnostics.Process]::Start($psiP)
                try {
                    $outTask = $procP.StandardOutput.ReadToEndAsync()
                    $errTask = $procP.StandardError.ReadToEndAsync()
                    $procP.StandardInput.Write($diffRes.StdOut)
                    $procP.StandardInput.Close()
                    if (-not $procP.WaitForExit(30000)) {
                        try { if (-not $procP.HasExited) { $procP.Kill($true) } } catch {}
                        foreach ($cSha in $chunk) { $null = $result.Remove($cSha) }
                        continue
                    }
                    $outP = $outTask.GetAwaiter().GetResult()
                    $null = $errTask.GetAwaiter().GetResult()
                    if ($procP.ExitCode -ne 0) {
                        foreach ($cSha in $chunk) { $null = $result.Remove($cSha) }
                        continue
                    }
                    foreach ($pl in ($outP -split "`r?`n")) {
                        $pt = $pl.Trim()
                        if ($pt -match '^([0-9a-f]{40})\s+([0-9a-f]{40})\b') {
                            $result[$Matches[2]] = $Matches[1]
                        }
                    }
                } finally {
                    $procP.Dispose()
                }
            }
            return $result
        }

        foreach ($br in $taskBranches) {
            $taskPrefix = $br.Split('-', 3) | Select-Object -First 2
            if ($quarantine.Branches.Contains($br) -or $quarantine.RecoveryPrefixes.Contains(($taskPrefix -join '-'))) {
                $skippedQuarantined.Add($br)
                continue
            }

            $anc = Invoke-CleanGit -WorkingDirectory $ctx.ProjectRoot -Arguments @('merge-base', '--is-ancestor', '--end-of-options', $br, $baseRef)
            $isMerged = $false
            if ($anc.ExitCode -eq 0) {
                $isMerged = $true
            } elseif ($anc.ExitCode -eq 1) {
                $chRes = Invoke-CleanGit -WorkingDirectory $ctx.ProjectRoot -Arguments @('cherry', '--end-of-options', $baseRef, $br)
                if ($chRes.ExitCode -ne 0) { Fail "DF_GC_CHERRY_FAILED:$br" }
                $chLines = @($chRes.StdOut -split "`r?`n" | ForEach-Object { $_.Trim() } | Where-Object { $_ })
                $hasMinus = (@($chLines | Where-Object { $_.StartsWith('- ', [StringComparison]::Ordinal) }).Count -ge 1)
                $hasPlus = (@($chLines | Where-Object { $_.StartsWith('+ ', [StringComparison]::Ordinal) }).Count -ge 1)
                if ($hasMinus -and -not $hasPlus) {
                    $isMerged = $true
                } elseif ($hasPlus) {
                    $mbRes = Invoke-CleanGit -WorkingDirectory $ctx.ProjectRoot -Arguments @('merge-base', '--end-of-options', $baseRef, $br)
                    if ($mbRes.ExitCode -eq 0 -and -not [string]::IsNullOrWhiteSpace($mbRes.StdOut)) {
                        $mbSha = $mbRes.StdOut.Trim()
                        $brPids = @(& $getGitPatchId $ctx.ProjectRoot @('diff', '--no-ext-diff', $mbSha, $br))
                        if ($brPids.Count -eq 1) {
                            if (-not $basePatchSetByMb.ContainsKey($mbSha)) {
                                $revRes = Invoke-CleanGit -WorkingDirectory $ctx.ProjectRoot -Arguments @('rev-list', '--no-merges', '--first-parent', "$mbSha..$baseRef")
                                $baseSet = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::Ordinal)
                                if ($revRes.ExitCode -eq 0 -and -not [string]::IsNullOrWhiteSpace($revRes.StdOut)) {
                                    $revCommits = @($revRes.StdOut -split "`r?`n" | ForEach-Object { $_.Trim() } | Where-Object { $_ -match '^[0-9a-f]{40}$' })
                                    $missingCommits = @($revCommits | Where-Object { -not $commitPatchIdCache.ContainsKey($_) })
                                    if ($missingCommits.Count -gt 0) {
                                        $fetchedMap = & $getCommitPatchIdMap $ctx.ProjectRoot $missingCommits
                                        foreach ($kvp in $fetchedMap.GetEnumerator()) {
                                            $commitPatchIdCache[$kvp.Key] = [string]$kvp.Value
                                        }
                                    }
                                    foreach ($rc in $revCommits) {
                                        if ($commitPatchIdCache.ContainsKey($rc)) {
                                            $pidVal = [string]$commitPatchIdCache[$rc]
                                            if (-not [string]::IsNullOrEmpty($pidVal)) {
                                                $null = $baseSet.Add($pidVal)
                                            }
                                        }
                                    }
                                }
                                $basePatchSetByMb[$mbSha] = $baseSet
                            }
                            if ($basePatchSetByMb[$mbSha].Contains($brPids[0])) {
                                $isMerged = $true
                            }
                        }
                    }
                }
            } else {
                Fail "DF_GC_MERGE_BASE_FAILED:$br"
            }

            if ($activeBranches.Contains($br)) {
                if (-not $includeMergedWorktrees) {
                    $skippedActive.Add($br)
                    continue
                }
                $wtPath = $worktreePathByBranch[$br]
                $wtNorm = if ($wtPath) { $wtPath.TrimEnd([IO.Path]::DirectorySeparatorChar, [IO.Path]::AltDirectorySeparatorChar) } else { '' }
                if ([string]::IsNullOrWhiteSpace($wtPath) -or [string]::Equals($wtNorm, $currentRootFull, [StringComparison]::OrdinalIgnoreCase)) {
                    $skippedActive.Add($br)
                    continue
                }
                if (-not $isMerged) {
                    $skippedUnmerged.Add($br)
                    continue
                }
                if (-not [IO.Directory]::Exists($wtPath)) {
                    $null = $prunableWorktrees.Add($br)
                    $eligibleWorktrees.Add($br)
                    $eligible.Add($br)
                    $null = $forceDeleteBranches.Add($br)
                    continue
                }
                $wtStatus = Invoke-CleanGit -WorkingDirectory $wtPath -Arguments @('status', '--porcelain=v1', '--untracked-files=all', '--ignore-submodules=none')
                if ($wtStatus.ExitCode -ne 0 -or -not [string]::IsNullOrWhiteSpace($wtStatus.StdOut)) {
                    $skippedDirtyWorktree.Add($br)
                    continue
                }
                if (-not $parsed.Switches['ForceDeleteInbox']) {
                    $wtInboxDir = Join-Path $wtPath 'data/knowledge/inbox'
                    if ([IO.Directory]::Exists($wtInboxDir)) {
                        $wtInboxAttr = [IO.File]::GetAttributes($wtInboxDir)
                        if (($wtInboxAttr -band [IO.FileAttributes]::ReparsePoint) -eq 0) {
                            $pendingInbox = @(Get-ChildItem -LiteralPath $wtInboxDir -File -Force | Where-Object { $_.Extension -in @('.json', '.part') })
                            if ($pendingInbox.Count -gt 0) {
                                $skippedInboxPending.Add($br)
                                continue
                            }
                        }
                    }
                }
                $eligibleWorktrees.Add($br)
                $eligible.Add($br)
                $null = $forceDeleteBranches.Add($br)
                continue
            }

            if ($isMerged) {
                $eligible.Add($br)
                $null = $forceDeleteBranches.Add($br)
            } else {
                $skippedUnmerged.Add($br)
            }
        }

        if (-not $dryRun) {
            foreach ($br in $eligibleWorktrees) {
                if ($prunableWorktrees.Contains($br)) {
                    $removedWorktrees.Add($br)
                    continue
                }
                $wtPath = $worktreePathByBranch[$br]
                $rmWt = Invoke-CleanGit -WorkingDirectory $ctx.ProjectRoot -Arguments @('worktree', 'remove', $wtPath)
                if ($rmWt.ExitCode -ne 0) { Fail "DF_GC_WORKTREE_REMOVE_FAILED:$br" }
                $removedWorktrees.Add($br)
            }
            $prunePre = Invoke-CleanGit -WorkingDirectory $ctx.ProjectRoot -Arguments @('worktree', 'prune')
            if ($prunePre.ExitCode -ne 0) { Fail 'DF_GC_PRUNE_FAILED' }
            foreach ($br in $eligible) {
                $delFlag = if ($forceDeleteBranches.Contains($br)) { '-D' } else { '-d' }
                $del = Invoke-CleanGit -WorkingDirectory $ctx.ProjectRoot -Arguments @('branch', $delFlag, $br)
                if ($del.ExitCode -ne 0) { Fail "DF_GC_DELETE_FAILED:$br" }
                $deleted.Add($br)
            }
            $pruneRes = Invoke-CleanGit -WorkingDirectory $ctx.ProjectRoot -Arguments @('worktree', 'prune')
            if ($pruneRes.ExitCode -ne 0) { Fail 'DF_GC_PRUNE_FAILED' }
        }

        $gcPayload = [ordered]@{
            status                 = if ($dryRun) { 'dry_run' } else { 'cleaned' }
            baseRef                = $baseRef
            includeMergedWorktrees = $includeMergedWorktrees
            eligibleCount          = $eligible.Count
            deletedCount           = $deleted.Count
            eligible               = @($eligible)
            deleted                = @($deleted)
            eligibleWorktrees      = @($eligibleWorktrees)
            removedWorktrees       = @($removedWorktrees)
            skippedActiveWorktree  = @($skippedActive)
            skippedDirtyWorktree   = @($skippedDirtyWorktree)
            skippedInboxPending    = @($skippedInboxPending)
            skippedQuarantined     = @($skippedQuarantined)
            skippedUnmerged        = @($skippedUnmerged)
        }
        Write-OutputResult -Data $gcPayload -AsJson:([bool]$parsed.Switches['Json'])
        break
    }

    'packet' {
        $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('Json', 'IncludeManualRelay') -ValueFlags @('TaskId', 'RiskProfile', 'NdaLevel', 'ProviderClass', 'ProjectRoot')
        if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
        if (-not $parsed.Values.Contains('TaskId')) { Fail 'DF_TASK_ID_REQUIRED' }
        $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
        Import-Module (Join-Path $dfScriptsDir 'lib/StudioWorkflow.psm1') -Force
        $pkArgs = @{
            ProjectRoot = $ctx.ProjectRoot
            TaskId      = [string]$parsed.Values['TaskId']
        }
        if ($parsed.Values.Contains('RiskProfile')) { $pkArgs['RiskProfile'] = [string]$parsed.Values['RiskProfile'] }
        if ($parsed.Values.Contains('NdaLevel')) { $pkArgs['NdaLevel'] = [string]$parsed.Values['NdaLevel'] }
        if ($parsed.Values.Contains('ProviderClass')) { $pkArgs['ProviderClass'] = [string]$parsed.Values['ProviderClass'] }
        if ($parsed.Switches['IncludeManualRelay']) { $pkArgs['IncludeManualRelay'] = $true }
        $pkRes = Get-DfTaskPacket @pkArgs
        Write-OutputResult -Data $pkRes -AsJson:([bool]$parsed.Switches['Json'])
        if ($pkRes.status -ceq 'fail') { Fail 'DF_TASK_PACKET_FAILED' }
        break
    }
    'index' {
        $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('Write', 'DryRun', 'Check', 'Json') -ValueFlags @('ProjectRoot')
        if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
        $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
        Assert-NotBareAdminRoot $ctx
        $tasksDir = Join-Path $ctx.ProjectRoot 'tasks'
        if (-not [IO.Directory]::Exists($tasksDir)) { Fail 'DF_TASKS_DIR_MISSING' }
        $cards = @(Get-ChildItem -LiteralPath $tasksDir -Filter 'T-*.md' -File | Where-Object { $_.Name -match '^T-(\d+)-.*\.md$' } | Sort-Object { [int]([regex]::Match($_.Name, '^T-(\d+)-').Groups[1].Value) }, Name)
        $rows = [Collections.Generic.List[object]]::new()
        $counts = [ordered]@{}
        $presentNums = [System.Collections.Generic.HashSet[int]]::new()
        $maxNum = 0
        foreach ($c in $cards) {
            $mId = [regex]::Match($c.Name, '^(T-\d+)-')
            $tid = $mId.Groups[1].Value
            if ($tid -match '^T-(\d+)$') {
                $numVal = [int]$Matches[1]
                $null = $presentNums.Add($numVal)
                if ($numVal -gt $maxNum) { $maxNum = $numVal }
            }
            $rawTxt = [IO.File]::ReadAllText($c.FullName, $utf8)
            $st = Get-DfTaskCardStatus -RawText $rawTxt
            $h1Match = [regex]::Match($rawTxt, '(?m)^#\s+(.+)$')
            $h1 = if ($h1Match.Success) { ($h1Match.Groups[1].Value -replace '\|', '/').Trim() } else { $c.BaseName }
            if (-not $counts.Contains($st)) { $counts[$st] = 0 }
            $counts[$st] = [int]$counts[$st] + 1
            $rows.Add([pscustomobject][ordered]@{ taskId = $tid; status = $st; title = $h1; file = $c.Name })
        }
        $archivedNums = [System.Collections.Generic.HashSet[int]]::new()
        $archiveRollups = [Collections.Generic.List[string]]::new()
        $archiveDir = Join-Path $tasksDir 'archive'
        if ([IO.Directory]::Exists($archiveDir)) {
            $rollups = @(Get-ChildItem -LiteralPath $archiveDir -Filter 'rollup-*.md' -File | Sort-Object Name)
            foreach ($rp in $rollups) {
                $archiveRollups.Add("archive/$($rp.Name)")
                $rpRaw = [IO.File]::ReadAllText($rp.FullName, $utf8)
                foreach ($rm in [regex]::Matches($rpRaw, '(?m)^\|\s*T-(\d+)\s*\|')) {
                    $null = $archivedNums.Add([int]$rm.Groups[1].Value)
                }
            }
        }
        $skippedIds = [Collections.Generic.List[string]]::new()
        for ($n = 1; $n -lt $maxNum; $n++) {
            if (-not $presentNums.Contains($n) -and -not $archivedNums.Contains($n)) {
                $skippedIds.Add(('T-{0:D3}' -f $n))
            }
        }
        $mdLines = [Collections.Generic.List[string]]::new()
        $mdLines.Add('# Tasks Index')
        $mdLines.Add('')
        $mdLines.Add("Generated by ``df task index`` (``$cliVersion``). Total tasks: **$($rows.Count)**.")
        if ($archivedNums.Count -gt 0) {
            $archiveLinks = ($archiveRollups | ForEach-Object { "[$_]($_)" }) -join ', '
            $mdLines.Add('')
            $mdLines.Add("Archived historical tasks: **$($archivedNums.Count)** (see $archiveLinks).")
        }
        if ($skippedIds.Count -gt 0) {
            $mdLines.Add('')
            $mdLines.Add("Skipped historical IDs ($($skippedIds.Count)): " + ($skippedIds -join ', ') + '.')
        }
        $mdLines.Add('')
        $mdLines.Add('| Task ID | Status | Title | Card |')
        $mdLines.Add('|---|---|---|---|')
        foreach ($r in $rows) {
            $mdLines.Add("| $($r.taskId) | $($r.status) | $($r.title) | [$($r.file)]($($r.file)) |")
        }
        $mdText = (($mdLines -join "`n") -replace "`r`n", "`n").TrimEnd() + "`n"
        $indexPath = Join-Path $tasksDir 'INDEX.md'
        $written = $false
        if ($parsed.Switches['Check']) {
            if (-not [IO.File]::Exists($indexPath)) { Fail 'DF_TASK_INDEX_MISSING' }
            $onDisk = ([IO.File]::ReadAllText($indexPath, $utf8) -replace "`r`n", "`n").TrimEnd() + "`n"
            if ($onDisk -cne $mdText) {
                $driftRes = [pscustomobject][ordered]@{
                    status     = 'drift'
                    totalTasks = $rows.Count
                    outPath    = $indexPath
                }
                Write-OutputResult -Data $driftRes -AsJson:([bool]$parsed.Switches['Json'])
                Fail 'DF_TASK_INDEX_DRIFT'
            }
        } elseif ($parsed.Switches['Write'] -and -not $parsed.Switches['DryRun']) {
            $tmpIdx = "$indexPath.tmp.$([guid]::NewGuid().ToString('N'))"
            try {
                [IO.File]::WriteAllBytes($tmpIdx, $utf8.GetBytes($mdText))
                [IO.File]::Move($tmpIdx, $indexPath, $true)
            } catch {
                if ([IO.File]::Exists($tmpIdx)) { [IO.File]::Delete($tmpIdx) }
                throw
            }
            $written = $true
        }
        $idxRes = [pscustomobject][ordered]@{
            status         = if ($written) { 'written' } elseif ($parsed.Switches['DryRun']) { 'dry_run' } else { 'ok' }
            totalTasks     = $rows.Count
            archivedTasks  = $archivedNums.Count
            skippedCount   = $skippedIds.Count
            skippedTaskIds = @($skippedIds)
            statusCounts   = $counts
            outPath        = if ($written) { $indexPath } else { $null }
            markdown       = $mdText
        }
        Write-OutputResult -Data $idxRes -AsJson:([bool]$parsed.Switches['Json'])
        break
    }

    'packet-ze' {
        $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('Json') -ValueFlags @('ProjectRoot', 'TaskId', 'Goal', 'Allowed')
        if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
        $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
        Assert-NotBareAdminRoot $ctx
        $bpArgs = @('--repo-root', $ctx.ProjectRoot)
        if ($parsed.Values.Contains('TaskId')) { $bpArgs += @('--task-id', [string]$parsed.Values['TaskId']) }
        if ($parsed.Values.Contains('Goal')) { $bpArgs += @('--goal', [string]$parsed.Values['Goal']) }
        if ($parsed.Values.Contains('Allowed')) { $bpArgs += @('--allowed', [string]$parsed.Values['Allowed']) }
        $res = Invoke-NodeJsonScript -ScriptPath (Join-Path $dfScriptsDir 'build-task-packet.mjs') -ScriptArgs $bpArgs -WorkingDirectory $ctx.ProjectRoot
        if ($res.ExitCode -ne 0) { Fail ("DF_TASK_PACKET_ZE_FAILED:" + $res.StdErr.Trim()) }
        Write-OutputResult -Data ($res.StdOut | ConvertFrom-Json) -AsJson:([bool]$parsed.Switches['Json'])
        break
    }

    'validate-post-task' {
        $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('Json') -ValueFlags @('ProjectRoot', 'Path')
        if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
        if (-not $parsed.Values.Contains('Path')) { Fail 'DF_POST_TASK_PATH_REQUIRED' }
        $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
        Assert-NotBareAdminRoot $ctx
        $res = Invoke-NodeJsonScript -ScriptPath (Join-Path $dfScriptsDir 'validate-post-task.mjs') -ScriptArgs @('--validate', [string]$parsed.Values['Path']) -WorkingDirectory $ctx.ProjectRoot
        if ($res.ExitCode -ne 0) { Fail "DF_POST_TASK_INVALID:exit=$($res.ExitCode)" }
        Write-OutputResult -Data ($res.StdOut | ConvertFrom-Json) -AsJson:([bool]$parsed.Switches['Json'])
        break
    }

    'maintenance' {
        $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('Json') -ValueFlags @('ProjectRoot', 'Operation')
        if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
        if (-not $parsed.Values.Contains('Operation')) { Fail 'DF_MAINTENANCE_OPERATION_REQUIRED' }
        $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
        Assert-NotBareAdminRoot $ctx
        $global:LASTEXITCODE = 0
        & (Join-Path $dfScriptsDir 'invoke-git-maintenance.ps1') -Operation ([string]$parsed.Values['Operation']) -RepositoryRoot $ctx.ProjectRoot
        if ($LASTEXITCODE -ne 0) { Fail "DF_MAINTENANCE_FAILED:exit=$LASTEXITCODE" }
        Write-OutputResult -Data ([ordered]@{ status = 'ok'; operation = [string]$parsed.Values['Operation'] }) -AsJson:([bool]$parsed.Switches['Json'])
        break
    }

    'setup-isolation' {
        $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('DryRun', 'Json') -ValueFlags @('Profile', 'Tier', 'Backend')
        if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
        $siArgs = @{ Json = $true }
        if ($parsed.Values.Contains('Profile')) { $siArgs['Profile'] = [string]$parsed.Values['Profile'] }
        if ($parsed.Values.Contains('Tier')) { $siArgs['Tier'] = [string]$parsed.Values['Tier'] }
        if ($parsed.Values.Contains('Backend')) { $siArgs['Backend'] = [string]$parsed.Values['Backend'] }
        if ($parsed.Switches['DryRun']) { $siArgs['DryRun'] = $true }
        $global:LASTEXITCODE = 0
        $siOut = & (Join-Path $dfScriptsDir 'setup-worker-isolation.ps1') @siArgs
        if ($LASTEXITCODE -ne 0) { Fail "DF_SETUP_ISOLATION_FAILED:exit=$LASTEXITCODE" }
        Write-OutputResult -Data (($siOut -join "`n") | ConvertFrom-Json) -AsJson:([bool]$parsed.Switches['Json'])
        break
    }

    'verify-attestation' {
        $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('CheckDiff', 'Json') -ValueFlags @('ProjectRoot', 'Path', 'Mode')
        if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
        if (-not $parsed.Values.Contains('Path')) { Fail 'DF_ATTESTATION_PATH_REQUIRED' }
        $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
        Assert-NotBareAdminRoot $ctx
        $vaArgs = @('--validate', [string]$parsed.Values['Path'])
        if ($parsed.Values.Contains('Mode')) {
            $vaMode = ([string]$parsed.Values['Mode']).Trim().ToLowerInvariant()
            if ($vaMode -notin @('warn', 'block')) { Fail "DF_ATTESTATION_INVALID_MODE:$vaMode" }
            $vaArgs += @('--mode', $vaMode)
        }
        if ($parsed.Switches['CheckDiff']) { $vaArgs += '--check-diff' }
        $res = Invoke-NodeJsonScript -ScriptPath (Join-Path $dfScriptsDir 'verify-review-attestation.mjs') -ScriptArgs $vaArgs -WorkingDirectory $ctx.ProjectRoot
        if ($res.ExitCode -ne 0) { Fail "DF_ATTESTATION_INVALID:exit=$($res.ExitCode)" }
        Write-OutputResult -Data ($res.StdOut | ConvertFrom-Json) -AsJson:([bool]$parsed.Switches['Json'])
        break
    }

    default { Fail "DF_UNKNOWN_TASK_SUBCOMMAND:$sub" }
}
