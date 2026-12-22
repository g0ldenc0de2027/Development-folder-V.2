#Requires -Version 7.6
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

. (Join-Path $PSScriptRoot 'git-fixture-temp.ps1')
$root = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$github = Join-Path $root 'scripts/github'
$script:fixtureRepo = Get-Content -LiteralPath (Join-Path $root 'config/github/repository.json') -Raw | ConvertFrom-Json
$script:fixtureActions = Get-Content -LiteralPath (Join-Path $root 'config/github/actions-policy.json') -Raw | ConvertFrom-Json
$script:fixturePolicy = Get-Content -LiteralPath (Join-Path $root 'config/github/main-ruleset.json') -Raw | ConvertFrom-Json
$script:fixtureSlug = $script:fixtureRepo.repository
$script:fixtureHead = 'a' * 40
$script:fixtureBase = 'b' * 40
$script:fixtureMerge = 'c' * 40
$script:fixtureSquash = 'd' * 40
$script:fixtureTree = 'e' * 40
$script:fixtureClosure = '1' * 40
$script:fixtureMain = '2' * 40
$script:fixtureRunUrl = "https://github.com/$script:fixtureSlug/actions/runs/123"
$preflight = @{ Number = 42; HeadSha = $script:fixtureHead; BaseSha = $script:fixtureBase; MergeResultSha = $script:fixtureMerge; RunId = '123' }
$script:fixtureMock = @{ Context = $false; JobUrl = "$script:fixtureRunUrl/job/456"; WorkflowPath = '.github/workflows/quality-gate.yml'
    MergeFailure = $false; Target = 'branch'; ExtraCheck = $false; HistoryCalls = 0
    VisibilityOverride = $null; AllowMergeCommit = $null; DependabotSecurityUpdates = $null
    StrictRequiredChecks = $null; VulnAlertStatus = $null; TransientFailEndpoint = $null; TransientFailRemaining = 0 }
$script:fixtureSecret = 'synthetic-secret-for-redaction'
$failures = [Collections.Generic.List[string]]::new()

function Assert-That([bool]$Condition, [string]$Name) {
    if ($Condition) { Write-Host "PASS: $Name" }
    else { $failures.Add($Name); Write-Host "FAIL: $Name" }
}

function gh {
    $global:LASTEXITCODE = 0
    $pr = @{ id = 'PR_mock'; state = 'OPEN'; isDraft = $false; baseRefName = 'main'
        headRefName = 'task/T-999-synthetic'; author = @{ login = $script:fixtureRepo.commitIdentity.login }
        headRefOid = $script:fixtureHead; baseRefOid = $script:fixtureBase; mergeStateStatus = 'CLEAN'
        statusCheckRollup = @(@{ name = 'quality-gate'; conclusion = 'SUCCESS'; detailsUrl = $script:fixtureMock.JobUrl }) }
    if ($script:fixtureMock['DependabotPr']) {
        $pr.headRefName = 'dependabot/npm_and_yarn/modelcontextprotocol/ext-apps-2.1.0'
        $pr.author = @{ login = 'app/dependabot' }
    }
    if ($script:fixtureMock.Context) {
        $pr.statusCheckRollup += @{ context = 'legacy-status'; state = 'SUCCESS'; targetUrl = 'https://checks.invalid/result' }
    }

    $checks = @(@{ context = $script:fixturePolicy.rules.requiredStatusChecks.context; integration_id = $script:fixturePolicy.rules.requiredStatusChecks.integrationId })
    if ($script:fixturePolicy.rules.requiredStatusChecks.additionalContexts) {
        foreach ($extraCtx in @($script:fixturePolicy.rules.requiredStatusChecks.additionalContexts)) {
            $checks += @{ context = $extraCtx; integration_id = $script:fixturePolicy.rules.requiredStatusChecks.integrationId }
        }
    }
    if ($script:fixtureMock.ExtraCheck) { $checks += @{ context = 'quality-gate'; integration_id = 9 } }
    $strictPolicy = if ($null -ne $script:fixtureMock.StrictRequiredChecks) { $script:fixtureMock.StrictRequiredChecks } else { $true }
    $statusRule = @{ type = 'required_status_checks'; parameters = @{
            strict_required_status_checks_policy = $strictPolicy; required_status_checks = $checks
        } }
    $prRule = @{ type = 'pull_request'; parameters = @{
            required_approving_review_count = $script:fixturePolicy.rules.requiredApprovingReviewCount
            dismiss_stale_reviews_on_push = $script:fixturePolicy.rules.dismissStaleReviewsOnPush
            required_reviewers = $script:fixturePolicy.rules.requiredReviewers
            require_code_owner_review = $script:fixturePolicy.rules.requireCodeOwnerReview
            require_last_push_approval = $script:fixturePolicy.rules.requireLastPushApproval
            require_extra_approval_for_unattributed_changes = $script:fixturePolicy.rules.requireExtraApprovalForUnattributedChanges
            required_review_thread_resolution = $script:fixturePolicy.rules.requireResolvedReviewThreads
            allowed_merge_methods = @($script:fixturePolicy.mergeMethod)
        } }
    if ($null -ne $script:fixtureMock['ReviewCountOverride']) {
        $prRule.parameters.required_approving_review_count = $script:fixtureMock.ReviewCountOverride
    }

    if ($args[0] -ceq 'pr' -and $args[1] -ceq 'view') {
        if ($args[-1] -like '*mergeCommit*' -and -not $script:fixtureMock.MergeFailure) {
            $pr.state = 'MERGED'
            $pr.mergeCommit = @{ oid = $script:fixtureSquash }
        }
        return ConvertTo-Json -InputObject $pr -Depth 15 -Compress
    }
    if ($args[0] -ceq 'run' -and $args[1] -ceq 'view') {
        if ($args -ccontains '--log') {
            return " PR_HEAD_SHA: $script:fixtureHead", " PR_BASE_SHA: $script:fixtureBase", " EVENT_TEST_SHA: $script:fixtureMerge"
        }
        return ConvertTo-Json -InputObject @{
            event = 'pull_request'; status = 'completed'; conclusion = 'success'; headSha = $script:fixtureHead
            workflowName = 'quality-gate'; url = $script:fixtureRunUrl
            jobs = @(@{ name = 'quality-gate'; conclusion = 'success'; databaseId = 456 })
        } -Depth 15 -Compress
    }
    if ($args[0] -cne 'api') { throw 'Unexpected mock gh command' }
    if ($args -ccontains "--method") { $script:fixtureMock.HistoryCalls++; return '[[]]' }
    if ($args -ccontains '--include' -and $args -ccontains "repos/$script:fixtureSlug/vulnerability-alerts") {
        if ($script:fixtureMock.VulnAlertStatus) { return $script:fixtureMock.VulnAlertStatus }
        return 'HTTP/2.0 204 No Content'
    }
    if ($args -ccontains '--slurp' -and $args -ccontains "repos/$script:fixtureSlug/rules/branches/main") {
        if ($script:fixtureMock['ReadActiveRules']) {
            if ($script:fixtureMock['ActiveRulesUnavailable']) { $global:LASTEXITCODE = 1; return }
            $firstPage = @($prRule, @{type='deletion'}, @{type='non_fast_forward'}, @{type='required_linear_history'})
            return ConvertTo-Json -InputObject @($firstPage, @($statusRule)) -Depth 15 -Compress
        }
        return ConvertTo-Json -InputObject (, @($statusRule)) -Depth 15 -Compress
    }
    if ($args -ccontains '--slurp' -and $args -ccontains "repos/$script:fixtureSlug/pulls/42/files?per_page=100") {
        return ConvertTo-Json -InputObject (, @(@{filename='tasks/T-999-synthetic.md';status='modified'})) -Depth 15 -Compress
    }
    if ($script:fixtureMock.TransientFailEndpoint -and $args.Count -ge 4 -and $args[3] -ceq $script:fixtureMock.TransientFailEndpoint -and $script:fixtureMock.TransientFailRemaining -gt 0) {
        $script:fixtureMock.TransientFailRemaining--
        $global:LASTEXITCODE = 1
        return
    }

    $response = switch -CaseSensitive ($args[3]) {
        'user' {
            if ($args -ccontains '--jq') { return $script:fixtureRepo.commitIdentity.login }
            @{ id = $script:fixtureRepo.commitIdentity.userId; login = $script:fixtureRepo.commitIdentity.login }
        }
        "repos/$script:fixtureSlug/git/ref/heads/main" {
            if ($args -ccontains '--jq') { return $script:fixtureBase }
            $sha = if ($script:fixtureMock['ClosureAudit']) { $script:fixtureMain } else { $script:fixtureBase }
            @{ object = @{ sha = $sha } }
        }
        "repos/$script:fixtureSlug/git/ref/pull/42/merge" { @{ object = @{ sha = $script:fixtureMerge } } }
        "repos/$script:fixtureSlug/git/commits/$script:fixtureMerge" { @{ sha = $script:fixtureMerge; parents = @(@{ sha = $script:fixtureBase }, @{ sha = $script:fixtureHead }); tree = @{ sha = $script:fixtureTree } } }
        "repos/$script:fixtureSlug/git/commits/$script:fixtureSquash" {
            $tree = if ($script:fixtureMock['WrongSquashTree']) { 'f' * 40 } else { $script:fixtureTree }
            $authorEmail = if ($script:fixtureMock['SquashDependabotEmail']) {
                '49699333+dependabot[bot]@users.noreply.github.com'
            } else {
                "$($script:fixtureRepo.commitIdentity.userId)+$($script:fixtureRepo.commitIdentity.login)@users.noreply.github.com"
            }
            @{ sha = $script:fixtureSquash; parents = @(@{ sha = $script:fixtureBase }); tree = @{ sha = $tree }
                author = @{ email = $authorEmail } }
        }
        "repos/$script:fixtureSlug/pulls/42" {
            @{ merged = $true; number=42; changed_files=1; head = @{ref='task/T-999-synthetic'; sha=$script:fixtureHead}
                base = @{ref='main'; sha=$script:fixtureBase}; merge_commit_sha=$script:fixtureSquash }
        }
        "repos/$script:fixtureSlug/contents/tasks/T-999-synthetic.md?ref=$script:fixtureSquash" {
            $status = if ($script:fixtureMock['OpenCard']) { 'in_progress' } else { 'done' }
            $body = [Text.Encoding]::UTF8.GetBytes("# Task`n`nСтатус: $status`n")
            @{ type='file'; path='tasks/T-999-synthetic.md'; encoding='base64'
                size=$body.Length; content=[Convert]::ToBase64String($body) }
        }
        "repos/$script:fixtureSlug/compare/$script:fixtureSquash...${script:fixtureClosure}?per_page=1" {
            $mergeBase = if ($script:fixtureMock['UnrelatedClosure']) { $script:fixtureBase } else { $script:fixtureSquash }
            @{ status='ahead'; base_commit=@{sha=$script:fixtureSquash}; merge_base_commit=@{sha=$mergeBase} }
        }
        "repos/$script:fixtureSlug/compare/$script:fixtureClosure...${script:fixtureMain}?per_page=1" {
            $status = if ($script:fixtureMock['UnpublishedClosure']) { 'behind' } else { 'ahead' }
            @{ status=$status; base_commit=@{sha=$script:fixtureClosure}; merge_base_commit=@{sha=$script:fixtureClosure} }
        }
        "repos/$script:fixtureSlug/contents/tasks/T-999-synthetic.md?ref=$script:fixtureClosure" {
            $status = if ($script:fixtureMock['StillOpen']) { 'in_progress' } else { 'merged' }
            $body = [Text.Encoding]::UTF8.GetBytes("# Task`n`nСтатус: $status`n")
            @{ type='file'; path='tasks/T-999-synthetic.md'; encoding='base64'
                size=$body.Length; content=[Convert]::ToBase64String($body) }
        }
        "repos/$script:fixtureSlug/actions/runs/123" { @{ path = $script:fixtureMock.WorkflowPath } }
        'graphql' {
            if ($args[5].StartsWith('query=mutation', [StringComparison]::Ordinal)) {
                if ($script:fixtureMock.MergeFailure) {
                    $global:LASTEXITCODE = 1
                    Write-Error "gh: HTTP 403 Forbidden. Authorization: Bearer $script:fixtureSecret" -ErrorAction Continue
                    return
                }
                @{ data = @{ mergePullRequest = @{ pullRequest = @{ merged = $true } } } }
            } else {
                @{ data = @{ repository = @{ pullRequest = @{ reviewThreads = @{
                    pageInfo = @{ hasNextPage = $false }; nodes = @()
                } } } } }
            }
        }
        "repos/$script:fixtureSlug" {
            $security = @{}
            foreach ($setting in 'dependabot_security_updates','secret_scanning','secret_scanning_push_protection',
                'secret_scanning_non_provider_patterns','secret_scanning_validity_checks') {
                $security[$setting] = @{ status = 'enabled' }
            }
            if ($script:fixtureMock.DependabotSecurityUpdates) {
                $security['dependabot_security_updates'] = @{ status = $script:fixtureMock.DependabotSecurityUpdates }
            }
            $visVal = if ($script:fixtureMock.VisibilityOverride) { $script:fixtureMock.VisibilityOverride } else { $script:fixtureRepo.visibility }
            $mergeCommitVal = if ($null -ne $script:fixtureMock.AllowMergeCommit) { $script:fixtureMock.AllowMergeCommit } else { $false }
            @{ visibility = $visVal; default_branch = $script:fixtureRepo.defaultBranch
                allow_squash_merge = $true; allow_merge_commit = $mergeCommitVal; allow_rebase_merge = $false
                delete_branch_on_merge = $script:fixtureRepo.deleteHeadBranchAfterMerge; has_issues = $script:fixtureRepo.issues
                has_discussions = $script:fixtureRepo.discussions; security_and_analysis = $security }
        }
        "repos/$script:fixtureSlug/private-vulnerability-reporting" { @{ enabled = $script:fixtureRepo.privateVulnerabilityReporting } }
        "repos/$script:fixtureSlug/dependency-graph/sbom" {
            @{ sbom = @{ spdxVersion = $script:fixtureRepo.dependencyGraphVerification.spdxVersion; packages = @(@{ name = "com.github.$script:fixtureSlug" }) } }
        }
        "repos/$script:fixtureSlug/actions/permissions" {
            @{ allowed_actions = $script:fixtureActions.allowedActions; enabled = $script:fixtureActions.enabled; sha_pinning_required = $script:fixtureActions.shaPinningRequired }
        }
        "repos/$script:fixtureSlug/actions/permissions/workflow" {
            @{ default_workflow_permissions = $script:fixtureActions.defaultWorkflowTokenPermission; can_approve_pull_request_reviews = $script:fixtureActions.canApprovePullRequestReviews }
        }
        "repos/$script:fixtureSlug/actions/permissions/selected-actions" {
            @{ github_owned_allowed = $script:fixtureActions.githubOwnedAllowed; verified_allowed = $script:fixtureActions.verifiedCreatorsAllowed; patterns_allowed = $script:fixtureActions.allowlist }
        }
        "repos/$script:fixtureSlug/rulesets?per_page=100" { , @(@{ id = 21; name = $script:fixturePolicy.name }) }
        "repos/$script:fixtureSlug/rulesets/21" {
            $ruleset = @{ target = $script:fixtureMock.Target; enforcement = $script:fixturePolicy.enforcement
                conditions = @{ ref_name = @{ include = $script:fixturePolicy.include; exclude = @() } }
                rules = @($prRule, $statusRule, @{ type = 'deletion' }, @{ type = 'non_fast_forward' },
                    @{ type = 'required_linear_history' }) }
            if (-not $script:fixtureMock['BypassActorsHidden']) { $ruleset.bypass_actors = @() }
            $ruleset
        }
        default { throw "Unexpected mock gh endpoint: $($args[3])" }
    }
    ConvertTo-Json -InputObject $response -Depth 15 -Compress
}

Set-Item -LiteralPath Function:gh -Value (${function:gh}.GetNewClosure())

function Invoke-Preflight {
    try {
        $null = & (Join-Path $github 'check-squash-preflight.ps1') @preflight
        return ''
    } catch { return $_.Exception.Message }
}

function Invoke-SettingsAudit([switch]$ActiveMainRulesOnly) {
    $originalError = [Console]::Error
    $capturedError = [IO.StringWriter]::new()
    try {
        [Console]::SetError($capturedError)
        $stdout = & (Join-Path $github 'verify-settings.ps1') -RequireStatusCheck -ActiveMainRulesOnly:$ActiveMainRulesOnly
        return @{ ExitCode = $LASTEXITCODE; StdOut = $stdout -join [char]10; StdErr = $capturedError.ToString() }
    } finally {
        [Console]::SetError($originalError)
        $capturedError.Dispose()
    }
}

$script:fixtureMock.Context = $true
Assert-That ((Invoke-Preflight) -ceq '') 'GitHub preflight accepts a mixed CheckRun and StatusContext rollup'
$receipt = & (Join-Path $github 'check-squash-preflight.ps1') @preflight -MergedTaskId T-999 | ConvertFrom-Json
Assert-That ($receipt.status -ceq 'pass' -and $receipt.taskId -ceq 'T-999' -and
    $receipt.squashSha -ceq $script:fixtureSquash -and $receipt.testedMergeSha -ceq $script:fixtureMerge) 'Hosted task audit verifies the published card, squash and CI evidence'
foreach ($scenario in @(
    @{ key='WrongSquashTree'; taskId='T-999'; reason='Published squash parent or tree differs' },
    @{ key='OpenCard'; taskId='T-999'; reason='does not contain one closed status' },
    @{ key='WrongTaskId'; taskId='T-998'; reason='did not confirm the merged task PR' }
)) {
    $script:fixtureMock[$scenario.key] = $true
    try {
        $null = & (Join-Path $github 'check-squash-preflight.ps1') @preflight -MergedTaskId $scenario.taskId
        Assert-That $false "Hosted task audit rejects $($scenario.key)"
    } catch {
        Assert-That ($_.Exception.Message.Contains($scenario.reason)) "Hosted task audit rejects $($scenario.key)"
    } finally {
        $script:fixtureMock.Remove($scenario.key)
    }
}
$script:fixtureMock['ClosureAudit'] = $true
$script:fixtureMock['OpenCard'] = $true
$receipt = & (Join-Path $github 'check-squash-preflight.ps1') @preflight -MergedTaskId T-999 -ClosureSha $script:fixtureClosure | ConvertFrom-Json
Assert-That ($receipt.status -ceq 'pass' -and $receipt.squashSha -ceq $script:fixtureSquash -and
    $receipt.closureSha -ceq $script:fixtureClosure -and $receipt.mainSha -ceq $script:fixtureMain) 'Hosted task audit verifies a later published closure'
foreach ($scenario in @(
    @{ key='UnrelatedClosure'; reason='Closure revision must connect the published squash to main' },
    @{ key='UnpublishedClosure'; reason='Closure revision must connect the published squash to main' },
    @{ key='StillOpen'; reason='does not contain one closed status' },
    @{ key='WrongSquashTree'; reason='Published squash parent or tree differs' }
)) {
    $script:fixtureMock[$scenario.key] = $true
    try {
        $null = & (Join-Path $github 'check-squash-preflight.ps1') @preflight -MergedTaskId T-999 -ClosureSha $script:fixtureClosure
        Assert-That $false "Hosted task audit rejects $($scenario.key) with a closure revision"
    } catch {
        Assert-That ($_.Exception.Message.Contains($scenario.reason)) "Hosted task audit rejects $($scenario.key) with a closure revision"
    } finally {
        $script:fixtureMock.Remove($scenario.key)
    }
}
$script:fixtureMock.Remove('ClosureAudit')
$script:fixtureMock.Remove('OpenCard')
$script:fixtureMock.Context = $false
$script:fixtureMock.JobUrl = "$script:fixtureRunUrl/job/789"
Assert-That ((Invoke-Preflight) -like '*does not match the hosted job*') 'GitHub preflight rejects a different hosted job URL'
$script:fixtureMock.JobUrl = "$script:fixtureRunUrl/job/456"
$script:fixtureMock.WorkflowPath = '.github/workflows/other.yml'
Assert-That ((Invoke-Preflight) -like '*workflow path*') 'GitHub preflight rejects a different workflow path'
$script:fixtureMock.WorkflowPath = '.github/workflows/quality-gate.yml'

$merged = & (Join-Path $github 'merge-reviewed-pr.ps1') @preflight -Execute -AcceptedHeadSha $script:fixtureHead -Confirm:$false
Assert-That (($merged -join [char]10).Contains("merged at $script:fixtureSquash")) 'GitHub squash verifies the merged commit'
$script:fixtureMock['DependabotPr'] = $true
$script:fixtureMock['SquashDependabotEmail'] = $true
try {
    $depMerged = & (Join-Path $github 'merge-reviewed-pr.ps1') @preflight -Execute -AcceptedHeadSha $script:fixtureHead -Confirm:$false
    Assert-That (($depMerged -join [char]10).Contains("merged at $script:fixtureSquash")) 'GitHub squash accepts Dependabot noreply identity for matching Dependabot PRs'
} finally {
    $script:fixtureMock.Remove('DependabotPr')
    $script:fixtureMock.Remove('SquashDependabotEmail')
}
$script:fixtureMock['SquashDependabotEmail'] = $true
$spoofMessage = ''
try {
    $null = & (Join-Path $github 'merge-reviewed-pr.ps1') @preflight -Execute -AcceptedHeadSha $script:fixtureHead -Confirm:$false
} catch { $spoofMessage = $_.Exception.Message } finally {
    $script:fixtureMock.Remove('SquashDependabotEmail')
}
Assert-That ($spoofMessage.Contains('expected noreply identity')) 'GitHub squash rejects Dependabot author email on non-Dependabot PRs'
$script:fixtureMock.MergeFailure = $true
$mutationMessage = ''
try {
    $null = & (Join-Path $github 'merge-reviewed-pr.ps1') @preflight -Execute -AcceptedHeadSha $script:fixtureHead -Confirm:$false
} catch { $mutationMessage = $_.Exception.Message }
Assert-That ($mutationMessage.Contains('HTTP 403') -and -not $mutationMessage.Contains($script:fixtureSecret) -and
    $mutationMessage.Contains('not confirmed merged')) 'GitHub squash reports sanitized GraphQL stderr and reconciles PR state'

$settings = Invoke-SettingsAudit
Assert-That ($settings.ExitCode -eq 0 -and $settings.StdOut.Contains('GITHUB_SETTINGS_AUDIT=PASS_WITH_RECORDED_LIMITS')) 'GitHub settings accepts the branch ruleset and required check'
$script:fixtureMock.ReadActiveRules = $true
$settings = Invoke-SettingsAudit -ActiveMainRulesOnly
Assert-That ($settings.ExitCode -eq 0 -and $settings.StdOut.Contains('GITHUB_ACTIVE_MAIN_RULES=PASS') -and
    -not $settings.StdOut.Contains('GitHub CLI authentication')) 'Active-main audit accepts paginated rules without privileged settings checks'
$script:fixtureMock.ReviewCountOverride = [int]$script:fixturePolicy.rules.requiredApprovingReviewCount + 1
$settings = Invoke-SettingsAudit -ActiveMainRulesOnly
Assert-That ($settings.ExitCode -ne 0 -and $settings.StdErr.Contains('review count mismatch')) 'Active-main audit detects drift in required approving reviews'
$script:fixtureMock.ReviewCountOverride = $null
$script:fixtureMock.ExtraCheck = $true
$settings = Invoke-SettingsAudit -ActiveMainRulesOnly
Assert-That ($settings.ExitCode -ne 0 -and $settings.StdErr.Contains('required status check')) 'Active-main audit rejects a conflicting status source'
$script:fixtureMock.ExtraCheck = $false
$script:fixtureMock.ActiveRulesUnavailable = $true
$settings = Invoke-SettingsAudit -ActiveMainRulesOnly
Assert-That ($settings.ExitCode -ne 0 -and -not $settings.StdOut.Contains('GITHUB_ACTIVE_MAIN_RULES=PASS')) 'Active-main audit fails closed when API access is unavailable'
$script:fixtureMock.ActiveRulesUnavailable = $false
$script:fixtureMock.ReadActiveRules = $false
$script:fixtureMock.BypassActorsHidden = $true
$settings = Invoke-SettingsAudit
Assert-That ($settings.ExitCode -ne 0 -and $settings.StdErr.Contains('bypass actors are unavailable')) 'Full settings audit reports insufficient visibility of bypass actors'
$script:fixtureMock.BypassActorsHidden = $false
$script:fixtureMock.Target = 'tag'
$settings = Invoke-SettingsAudit
Assert-That ($settings.ExitCode -ne 0 -and $settings.StdErr.Contains('ruleset target')) 'GitHub settings rejects a non-branch ruleset'
$script:fixtureMock.Target = 'branch'
$script:fixtureMock.ExtraCheck = $true
$settings = Invoke-SettingsAudit
Assert-That ($settings.ExitCode -ne 0 -and $settings.StdErr.Contains('required status check')) 'GitHub settings rejects a conflicting additional required status check'
$script:fixtureMock.ExtraCheck = $false

$script:fixtureMock.VisibilityOverride = 'PUBLIC'
$settings = Invoke-SettingsAudit
Assert-That ($settings.ExitCode -ne 0 -and $settings.StdErr.Contains("expected 'public', actual 'PUBLIC'")) 'GitHub settings enforces case-sensitive -cne with safe actual output'
$script:fixtureMock.VisibilityOverride = $null

$script:fixtureMock.AllowMergeCommit = $true
$settings = Invoke-SettingsAudit
Assert-That ($settings.ExitCode -ne 0 -and $settings.StdErr.Contains('merge commits allowed mismatch')) 'GitHub settings rejects merge commit drift against repository.json mergeMethods'
$script:fixtureMock.AllowMergeCommit = $null

$script:fixtureMock.DependabotSecurityUpdates = 'disabled'
$settings = Invoke-SettingsAudit
Assert-That ($settings.ExitCode -ne 0 -and $settings.StdErr.Contains('Dependabot security updates mismatch')) 'GitHub settings rejects disabled dependabot_security_updates when manifest requires true'
$script:fixtureMock.DependabotSecurityUpdates = $null

$script:fixtureMock.StrictRequiredChecks = $false
$settings = Invoke-SettingsAudit
Assert-That ($settings.ExitCode -ne 0 -and $settings.StdErr.Contains('Invalid required status check list or strictness')) 'GitHub settings rejects strict_required_status_checks_policy mismatch against manifest'
$script:fixtureMock.StrictRequiredChecks = $null

$script:fixtureMock.VulnAlertStatus = 'HTTP/2.0 404 Not Found'
$settings = Invoke-SettingsAudit
Assert-That ($settings.ExitCode -ne 0 -and $settings.StdErr.Contains('Dependabot vulnerability alerts')) 'GitHub settings rejects disabled vulnerability alerts when manifest requires true'
$script:fixtureMock.VulnAlertStatus = $null

$script:fixtureMock.TransientFailEndpoint = "repos/$script:fixtureSlug/private-vulnerability-reporting"
$script:fixtureMock.TransientFailRemaining = 1
$settings = Invoke-SettingsAudit
Assert-That ($settings.ExitCode -eq 0 -and $settings.StdOut.Contains('GITHUB_SETTINGS_AUDIT=PASS_WITH_RECORDED_LIMITS') -and $script:fixtureMock.TransientFailRemaining -eq 0) 'GitHub settings retries transient read-only API failure'
$script:fixtureMock.TransientFailEndpoint = $null

$fixture = Join-Path ([IO.Path]::GetTempPath()) ('df-gh-' + [guid]::NewGuid().ToString('N'))
New-GitFixtureTempDirectory $fixture
try {
    $history = Join-Path $fixture 'history.json'
    [IO.File]::WriteAllText($history, '{"schemaVersion":1,"projectId":"demo","events":[],"coverage":[]}')
    $historyScript = Join-Path $root 'scripts/sync-project-merge-history.ps1'
    $valid = & $historyScript -HistoryPath $history -ProjectId demo -Repository 'fixture-owner/fixture.repo' | ConvertFrom-Json
    Assert-That ($script:fixtureMock.HistoryCalls -eq 1 -and $valid.verifiedCount -eq 0) 'Merge history accepts a valid Repository and calls mock gh'
    $invalid = 0
    foreach ($value in @('../fixture', 'fixture/..', 'fixture/repo..name')) {
        try {
            $null = & $historyScript -HistoryPath $history -ProjectId demo -Repository $value
        } catch [System.Management.Automation.ParameterBindingException] { $invalid++ }
    }
    Assert-That ($invalid -eq 3 -and $script:fixtureMock.HistoryCalls -eq 1) 'Merge history rejects Repository dot-dot before calling gh'
} finally {
    Remove-GitFixtureTempDirectory $fixture
}
if ($failures.Count -gt 0) { throw "GitHub regressions failed: $($failures -join '; ')" }
