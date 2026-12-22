#Requires -Version 7.6
[CmdletBinding()]
param(
    [switch]$RequireStatusCheck,
    [switch]$ActiveMainRulesOnly
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$repoRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '../..')).Path
$setupIncomplete = $false

function Invoke-GitHubRead {
    param(
        [Parameter(Mandatory)][string[]]$Arguments,
        [int]$TimeoutMs = 30000,
        [int]$MaxAttempts = 3,
        [switch]$AllowNonZero
    )
    $ghCmd = Get-Command gh -ErrorAction Stop
    $lastExit = 1
    $lastLines = @()
    $utf8 = [System.Text.UTF8Encoding]::new($false)
    for ($attempt = 1; $attempt -le $MaxAttempts; $attempt++) {
        if ($ghCmd.CommandType -eq 'Application') {
            $psi = [Diagnostics.ProcessStartInfo]::new()
            $psi.FileName = $ghCmd.Source
            $psi.UseShellExecute = $false
            $psi.RedirectStandardOutput = $true
            $psi.RedirectStandardError = $true
            $psi.StandardOutputEncoding = $utf8
            $psi.StandardErrorEncoding = $utf8
            foreach ($arg in $Arguments) { $psi.ArgumentList.Add($arg) }
            $proc = [Diagnostics.Process]::Start($psi)
            $cancel = [Threading.CancellationTokenSource]::new()
            try {
                $outTask = $proc.StandardOutput.ReadToEndAsync($cancel.Token)
                $errTask = $proc.StandardError.ReadToEndAsync($cancel.Token)
                if ($proc.WaitForExit($TimeoutMs)) {
                    $null = [Threading.Tasks.Task]::WaitAll([Threading.Tasks.Task[]]@($outTask, $errTask), 2000)
                    $lastExit = $proc.ExitCode
                    $rawText = $outTask.GetAwaiter().GetResult()
                    $lastLines = if ([string]::IsNullOrEmpty($rawText)) { @() } else { @($rawText -split "`r?`n") }
                } else {
                    try { if (-not $proc.HasExited) { $proc.Kill($true) } } catch {}
                    $lastExit = 124
                    $lastLines = @()
                }
            } finally {
                $cancel.Cancel()
                $cancel.Dispose()
                $proc.Dispose()
            }
        } else {
            $lastLines = @(& gh @Arguments 2>$null)
            $lastExit = $LASTEXITCODE
        }
        if ($lastExit -eq 0) {
            return [pscustomobject]@{ ExitCode = 0; Lines = $lastLines }
        }
        if ($attempt -lt $MaxAttempts -and $ghCmd.CommandType -eq 'Application') {
            Start-Sleep -Milliseconds (250 * $attempt)
        }
    }
    if ($AllowNonZero) {
        return [pscustomobject]@{ ExitCode = $lastExit; Lines = $lastLines }
    }
    throw "Read-only GitHub API request failed after $MaxAttempts attempt(s)"
}

function Get-GitHubJson {
    param([Parameter(Mandatory)][string]$Endpoint)
    $res = Invoke-GitHubRead -Arguments @('api', '--hostname', 'github.com', $Endpoint) -AllowNonZero
    if ($res.ExitCode -ne 0) {
        throw "Read-only GitHub API request failed: $Endpoint"
    }
    return ($res.Lines -join [Environment]::NewLine) | ConvertFrom-Json
}

function Format-SafeActualValue {
    param($Value)
    if ($null -eq $Value) { return '<null>' }
    $text = ([string]$Value) -replace '[\x00-\x1f\x7f]+', ' '
    $text = $text.Trim()
    if ($text.Length -gt 80) { return $text.Substring(0, 80) + '...' }
    return $text
}

function Assert-Value {
    param(
        [Parameter(Mandatory)][string]$Name,
        [AllowNull()]$Actual,
        [Parameter(Mandatory)]$Expected
    )
    $mismatch = if ($Expected -is [string] -or $Actual -is [string]) {
        ($Actual -isnot [string]) -or ($Expected -isnot [string]) -or ($Actual -cne $Expected)
    } else {
        $Actual -ne $Expected
    }
    if ($mismatch) {
        $actualDisplay = Format-SafeActualValue $Actual
        throw "$Name mismatch: expected '$Expected', actual '$actualDisplay'"
    }
    Write-Output "PASS: $Name"
}

function Read-ActiveMainRules {
    param([Parameter(Mandatory)][string]$Slug)
    if ($Slug -cnotmatch '^[A-Za-z0-9-]+/[A-Za-z0-9_.-]+$') { throw 'Invalid repository slug' }
    $result = Invoke-GitHubRead -Arguments @('api','--hostname','github.com','--paginate','--slurp',"repos/$Slug/rules/branches/main") -AllowNonZero
    if ($result.ExitCode -ne 0) { throw 'GitHub active main rules could not be read' }
    $pages = ($result.Lines -join [char]10) | ConvertFrom-Json -NoEnumerate
    if ($pages -isnot [array] -or $pages.Count -eq 0) { throw 'GitHub active main rules response is incomplete' }
    foreach ($page in $pages) {
        if ($page -isnot [array]) { throw 'GitHub active main rules page is invalid' }
        foreach ($rule in $page) {
            if ($rule -isnot [pscustomobject] -or -not $rule.PSObject.Properties['type'] -or $rule.type -isnot [string]) {
                throw 'GitHub active main rule is invalid'
            }
            $rule
        }
    }
}

try {
    $null = Get-Command gh -ErrorAction Stop
    $repositoryConfig = Get-Content -LiteralPath (Join-Path $repoRoot 'config/github/repository.json') -Raw | ConvertFrom-Json
    $actionConfig = Get-Content -LiteralPath (Join-Path $repoRoot 'config/github/actions-policy.json') -Raw | ConvertFrom-Json
    $rulesConfig = Get-Content -LiteralPath (Join-Path $repoRoot 'config/github/main-ruleset.json') -Raw | ConvertFrom-Json
    $slug = $repositoryConfig.repository
    if ($ActiveMainRulesOnly) {
        if ($repositoryConfig.defaultBranch -cne 'main' -or $rulesConfig.rules.requiredStatusChecks.state -cne 'enforced') {
            throw 'The active main rules audit requires an enforced main policy'
        }
        $ruleset = [pscustomobject]@{rules = @(Read-ActiveMainRules -Slug $slug)}
    } else {
        # Verifies GitHub CLI auth via: gh api --hostname github.com user --jq .login
        $loginRes = Invoke-GitHubRead -Arguments @('api', '--hostname', 'github.com', 'user', '--jq', '.login') -AllowNonZero
        $login = $loginRes.Lines
        $authExit = $loginRes.ExitCode
        if ($authExit -ne 0 -or -not ($login -join '').Trim()) {
            throw 'GitHub CLI authentication is missing, invalid, or expired; run gh auth login and retry.'
        }
        Write-Output 'PASS: GitHub CLI authentication'

        $repo = Get-GitHubJson "repos/$slug"
        $requiredRepoProperties = @('visibility','default_branch','allow_squash_merge','allow_merge_commit','allow_rebase_merge','delete_branch_on_merge','has_issues','has_discussions','security_and_analysis')
        $missingRepoProperties = @($requiredRepoProperties | Where-Object { -not $repo.PSObject.Properties[$_] })
        if ($missingRepoProperties.Count -gt 0) {
            throw 'GitHub API did not expose required repository settings; verify this account has repository administration read access.'
        }
        if ($null -eq $repo.security_and_analysis) { throw 'GitHub API did not expose security settings; verify repository administration read access.' }
        Assert-Value 'repository visibility' $repo.visibility $repositoryConfig.visibility
        Assert-Value 'default branch' $repo.default_branch $repositoryConfig.defaultBranch
        $allowedMergeMethods = @($repositoryConfig.mergeMethods)
        if ($allowedMergeMethods.Count -eq 0) {
            throw 'Repository manifest mergeMethods must not be empty'
        }
        foreach ($method in $allowedMergeMethods) {
            if ($method -cnotin @('squash', 'merge', 'rebase')) {
                throw "Repository manifest contains unsupported merge method '$method'"
            }
        }
        Assert-Value 'squash merge allowed' $repo.allow_squash_merge ($allowedMergeMethods -ccontains 'squash')
        Assert-Value 'merge commits allowed' $repo.allow_merge_commit ($allowedMergeMethods -ccontains 'merge')
        Assert-Value 'rebase merge allowed' $repo.allow_rebase_merge ($allowedMergeMethods -ccontains 'rebase')
        Assert-Value 'delete branch after merge' $repo.delete_branch_on_merge $repositoryConfig.deleteHeadBranchAfterMerge
        Assert-Value 'issues enabled' $repo.has_issues $repositoryConfig.issues
        Assert-Value 'discussions setting' $repo.has_discussions $repositoryConfig.discussions

        if ($repositoryConfig.vulnerabilityAlerts -isnot [bool]) {
            throw 'Repository manifest vulnerabilityAlerts must be a boolean'
        }
        $alertRes = Invoke-GitHubRead -Arguments @('api', '--hostname', 'github.com', '--include', "repos/$slug/vulnerability-alerts") -AllowNonZero
        $alertExit = $alertRes.ExitCode
        $alertStatus = @($alertRes.Lines | Where-Object { $_ -match '^HTTP/' } | Select-Object -Last 1)
        if ($repositoryConfig.vulnerabilityAlerts) {
            if ($alertExit -ne 0 -or $alertStatus.Count -eq 0 -or $alertStatus[0] -notmatch '\s204\s') {
                throw 'Dependabot vulnerability alerts are not enabled'
            }
        } else {
            if ($alertStatus.Count -eq 0 -or $alertStatus[0] -notmatch '\s404\s') {
                throw 'Dependabot vulnerability alerts mismatch: expected disabled (404)'
            }
        }
        Write-Output 'PASS: Dependabot vulnerability alerts'
        $privateReporting = Get-GitHubJson "repos/$slug/private-vulnerability-reporting"
        Assert-Value 'private vulnerability reporting' $privateReporting.enabled $repositoryConfig.privateVulnerabilityReporting
        if ($repositoryConfig.dependabotSecurityUpdates -isnot [bool]) {
            throw 'Repository manifest dependabotSecurityUpdates must be a boolean'
        }
        $expectedDependabotUpdates = if ($repositoryConfig.dependabotSecurityUpdates) { 'enabled' } else { 'disabled' }
        Assert-Value 'Dependabot security updates' $repo.security_and_analysis.dependabot_security_updates.status $expectedDependabotUpdates
        $dependencyGraphPolicy = $repositoryConfig.dependencyGraphVerification
        if ($dependencyGraphPolicy.method -ne 'github-sbom-api') { throw 'Dependency graph verification policy is invalid' }
        $sbom = Get-GitHubJson "repos/$slug/dependency-graph/sbom"
        if ($sbom.sbom.spdxVersion -ne $dependencyGraphPolicy.spdxVersion) { throw 'Dependency graph SBOM is missing or has an unexpected SPDX version' }
        $sbomPackages = @($sbom.sbom.packages)
        if ($sbomPackages.Count -eq 0) { throw 'Dependency graph SBOM contains no package records' }
        $repositoryPackageName = "com.github.$slug"
        if (@($sbomPackages | Where-Object name -eq $repositoryPackageName).Count -ne 1) { throw 'Dependency graph SBOM does not identify the expected repository package' }
        if ($dependencyGraphPolicy.requiresRepositoryPackage -ne $true) { throw 'Dependency graph repository-package policy is invalid' }
        Write-Output ('PASS: dependency graph SBOM ({0}; packages={1})' -f $sbom.sbom.spdxVersion, $sbomPackages.Count)

        $actions = Get-GitHubJson "repos/$slug/actions/permissions"
        $workflowPermissions = Get-GitHubJson "repos/$slug/actions/permissions/workflow"
        $selectedActions = Get-GitHubJson "repos/$slug/actions/permissions/selected-actions"
        Assert-Value 'Actions selected allowlist mode' $actions.allowed_actions $actionConfig.allowedActions
        foreach ($permission in @(
            @{ Name = 'Actions enabled'; Actual = $actions.enabled; Expected = $actionConfig.enabled }
            @{ Name = 'Actions GitHub-owned category'; Actual = $selectedActions.github_owned_allowed; Expected = $actionConfig.githubOwnedAllowed }
            @{ Name = 'Actions verified publisher category'; Actual = $selectedActions.verified_allowed; Expected = $actionConfig.verifiedCreatorsAllowed }
        )) {
            if ($permission.Actual -isnot [bool] -or $permission.Expected -isnot [bool]) {
                throw "$($permission.Name) must be expressed as a boolean in GitHub and in the manifest"
            }
            Assert-Value $permission.Name $permission.Actual $permission.Expected
        }
        Assert-Value 'Actions require full SHA pinning' $actions.sha_pinning_required $actionConfig.shaPinningRequired
        Assert-Value 'Actions default token permission' $workflowPermissions.default_workflow_permissions $actionConfig.defaultWorkflowTokenPermission
        Assert-Value 'Actions cannot approve PRs' $workflowPermissions.can_approve_pull_request_reviews $actionConfig.canApprovePullRequestReviews
        $actualAllowlist = @($selectedActions.patterns_allowed | Sort-Object) -join ','
        $expectedAllowlist = @($actionConfig.allowlist | Sort-Object) -join ','
        Assert-Value 'Actions allowlist' $actualAllowlist $expectedAllowlist

        $allRulesets = @(Get-GitHubJson "repos/$slug/rulesets?per_page=100")
        $rulesetSummary = $allRulesets | Where-Object { $_.name -eq $rulesConfig.name } | Select-Object -First 1
        if (-not $rulesetSummary) { throw 'Expected main ruleset was not found' }
        $ruleset = Get-GitHubJson ("repos/$slug/rulesets/{0}" -f $rulesetSummary.id)
        $expectedTarget = if ($rulesConfig.PSObject.Properties['target'] -and -not [string]::IsNullOrWhiteSpace([string]$rulesConfig.target)) { [string]$rulesConfig.target } else { 'branch' }
        if (-not $ruleset.PSObject.Properties['target'] -or $ruleset.target -cne $expectedTarget) {
            $actualTarget = if ($ruleset.PSObject.Properties['target']) { Format-SafeActualValue $ruleset.target } else { '<null>' }
            throw "Main ruleset target must be '$expectedTarget', actual '$actualTarget'"
        }
        Assert-Value 'main ruleset active' $ruleset.enforcement $rulesConfig.enforcement
        $bypassActors = $ruleset.PSObject.Properties['bypass_actors']
        if (-not $bypassActors -or $bypassActors.Value -isnot [array]) { throw 'Main ruleset bypass actors are unavailable to this account' }
        if ($bypassActors.Value.Count -ne 0) { throw 'Main ruleset has unexpected bypass actors' }
        $actualIncludedRefs = @($ruleset.conditions.ref_name.include)
        $expectedIncludedRefs = @($rulesConfig.include)
        if ($actualIncludedRefs.Count -ne $expectedIncludedRefs.Count) { throw 'Main ruleset include refs do not exactly match the manifest' }
        foreach ($expectedRef in $expectedIncludedRefs) {
            $exactMatches = @($actualIncludedRefs | Where-Object { [string]::Equals([string]$_, [string]$expectedRef, [System.StringComparison]::Ordinal) })
            if ($exactMatches.Count -ne 1) { throw 'Main ruleset include refs do not exactly match the manifest' }
        }
        Write-Output 'PASS: main ruleset included refs (ordinal exact match)'
        $excludedRefs = @($ruleset.conditions.ref_name.exclude | Where-Object { $_ })
        if ($excludedRefs.Count -gt 0) { throw 'Main ruleset contains excluded refs and may not protect main' }
    }
    $ruleTypes = @($ruleset.rules | ForEach-Object { $_.type })
    foreach ($requiredType in @('pull_request', 'deletion', 'non_fast_forward', 'required_linear_history')) {
        if ($ruleTypes -notcontains $requiredType) { throw "Main ruleset is missing $requiredType" }
    }
    $prRules = @($ruleset.rules | Where-Object type -CEQ 'pull_request')
    if ($prRules.Count -ne 1) { throw 'Expected exactly one active pull request rule' }
    $prRule = $prRules[0]
    Assert-Value 'main ruleset review count' $prRule.parameters.required_approving_review_count $rulesConfig.rules.requiredApprovingReviewCount
    Assert-Value 'main ruleset stale review dismissal' $prRule.parameters.dismiss_stale_reviews_on_push $rulesConfig.rules.dismissStaleReviewsOnPush
    $actualRequiredReviewers = @($prRule.parameters.required_reviewers | Sort-Object) -join ','
    $expectedRequiredReviewers = @($rulesConfig.rules.requiredReviewers | Sort-Object) -join ','
    Assert-Value 'main ruleset required reviewers' $actualRequiredReviewers $expectedRequiredReviewers
    Assert-Value 'main ruleset code-owner review' $prRule.parameters.require_code_owner_review $rulesConfig.rules.requireCodeOwnerReview
    Assert-Value 'main ruleset last-push approval' $prRule.parameters.require_last_push_approval $rulesConfig.rules.requireLastPushApproval
    Assert-Value 'main ruleset unattributed-change approval' $prRule.parameters.require_extra_approval_for_unattributed_changes $rulesConfig.rules.requireExtraApprovalForUnattributedChanges
    Assert-Value 'main ruleset review thread resolution' $prRule.parameters.required_review_thread_resolution $rulesConfig.rules.requireResolvedReviewThreads
    Assert-Value 'main ruleset merge method' (@($prRule.parameters.allowed_merge_methods) -join ',') $rulesConfig.mergeMethod

    $statusRules = @($ruleset.rules | Where-Object type -CEQ 'required_status_checks')
    if ($rulesConfig.rules.requiredStatusChecks.state -eq 'pending-first-successful-workflow-run') {
        if ($statusRules.Count) { throw 'Manifest says pending but live required status exists; update the manifest before verification' }
        Write-Output 'DEFERRED: required quality-gate status is not configured until its first successful run.'
        $setupIncomplete = $true
        if ($RequireStatusCheck) { throw 'Required status check is not active yet' }
    } elseif ($rulesConfig.rules.requiredStatusChecks.state -ne 'enforced') {
        throw 'Required status check rollout state is invalid'
    } else {
        $expectedCheck = $rulesConfig.rules.requiredStatusChecks
        if ($expectedCheck.strict -isnot [bool]) { throw 'Required status check strict policy must be a boolean' }
        $expectedContexts = [Collections.Generic.List[string]]::new()
        $primaryContext = [string]$expectedCheck.context
        if ([string]::IsNullOrWhiteSpace($primaryContext)) { throw 'Required status check context is missing' }
        $expectedContexts.Add($primaryContext)
        $additionalProp = $expectedCheck.PSObject.Properties['additionalContexts']
        if ($additionalProp -and $null -ne $additionalProp.Value) {
            if ($additionalProp.Value -isnot [array]) { throw 'Required status check additionalContexts must be an array' }
            foreach ($extraCtx in $additionalProp.Value) {
                $extraName = [string]$extraCtx
                if ([string]::IsNullOrWhiteSpace($extraName)) { throw 'Required status check additionalContexts contains an empty entry' }
                if ($expectedContexts.Contains($extraName)) { throw "Duplicate required status check context in manifest: $extraName" }
                $expectedContexts.Add($extraName)
            }
        }
        $expectedSet = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
        foreach ($ctx in $expectedContexts) { [void]$expectedSet.Add($ctx) }
        $actualSet = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
        foreach ($rule in $statusRules) {
            $parameters = $rule.PSObject.Properties['parameters']
            if (-not $parameters -or $null -eq $parameters.Value) { throw 'Invalid required status check parameters' }
            $strictness = $parameters.Value.PSObject.Properties['strict_required_status_checks_policy']
            $checks = $parameters.Value.PSObject.Properties['required_status_checks']
            if (-not $strictness -or $strictness.Value -isnot [bool] -or $strictness.Value -ne $expectedCheck.strict -or
                -not $checks -or $checks.Value -isnot [array] -or $checks.Value.Count -eq 0) {
                throw 'Invalid required status check list or strictness'
            }
            foreach ($check in $checks.Value) {
                if ($null -eq $check) { throw 'Invalid required status check' }
                $context = $check.PSObject.Properties['context']
                $source = $check.PSObject.Properties['integration_id']
                if (-not $context -or [string]::IsNullOrWhiteSpace([string]$context.Value) -or
                    -not $source -or ($source.Value -isnot [int] -and $source.Value -isnot [long]) -or
                    $source.Value -ne $expectedCheck.integrationId) {
                    throw 'Unexpected required status check context or source'
                }
                $actualName = [string]$context.Value
                if (-not $actualSet.Add($actualName)) {
                    throw "Duplicate live required status check context: $actualName"
                }
                if (-not $expectedSet.Contains($actualName)) {
                    throw "Unexpected required status check context: $actualName"
                }
            }
        }
        foreach ($expectedCtx in $expectedContexts) {
            if (-not $actualSet.Contains($expectedCtx)) {
                throw "Missing required status check context: $expectedCtx"
            }
        }
        Write-Output ('PASS: required status contexts {0}' -f ($expectedContexts -join ', '))
    }

    if ($ActiveMainRulesOnly) {
        Write-Output 'GITHUB_ACTIVE_MAIN_RULES=PASS'
        exit 0
    }

    $security = $repo.security_and_analysis
    Assert-Value 'GitHub secret scanning' $security.secret_scanning.status 'enabled'
    Assert-Value 'GitHub push protection' $security.secret_scanning_push_protection.status 'enabled'
    if ($security.secret_scanning_non_provider_patterns.status -ne 'enabled') {
        Write-Output 'NOT COVERED: GitHub generic/non-provider secret patterns are disabled; local and CI Gitleaks remains required.'
    }
    if ($security.secret_scanning_validity_checks.status -ne 'enabled') {
        Write-Output 'NOT COVERED: GitHub secret validity checks are disabled.'
    }
    if ($setupIncomplete) {
        Write-Output 'GITHUB_SETTINGS_AUDIT=INCOMPLETE'
        exit 2
    }
    Write-Output 'GITHUB_SETTINGS_AUDIT=PASS_WITH_RECORDED_LIMITS'
    exit 0
}
catch {
    [Console]::Error.WriteLine('GITHUB_SETTINGS_AUDIT=FAIL: ' + $_.Exception.Message)
    exit 1
}
