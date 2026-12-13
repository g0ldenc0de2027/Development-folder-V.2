#Requires -Version 7.6
[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidateRange(1,2147483647)][int]$Number,
    [Parameter(Mandatory)][ValidatePattern('^[0-9a-f]{40}$')][string]$HeadSha,
    [Parameter(Mandatory)][ValidatePattern('^[0-9a-f]{40}$')][string]$BaseSha,
    [Parameter(Mandatory)][ValidatePattern('^[0-9a-f]{40}$')][string]$MergeResultSha,
    [Parameter(Mandatory)][ValidatePattern('^[1-9][0-9]*$')][string]$RunId,
    [ValidatePattern('^T-[0-9]{3,}$')][string]$MergedTaskId,
    [ValidatePattern('^[0-9a-f]{40}$')][string]$ClosureSha
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)

function Invoke-GitHubReadOnly {
    param(
        [Parameter(Mandatory)][string[]]$Arguments,
        [int]$TimeoutMs = 30000,
        [int]$MaxAttempts = 3
    )
    $ghCmd = Get-Command gh -ErrorAction Stop
    $utf8 = [System.Text.UTF8Encoding]::new($false)
    $lastExit = 1
    $lastLines = @()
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
            return $lastLines
        }
        if ($attempt -lt $MaxAttempts -and $ghCmd.CommandType -eq 'Application') {
            Start-Sleep -Milliseconds (250 * $attempt)
        }
    }
    throw "GitHub read failed ($($Arguments[0]))"
}

function Read-GitHubJson {
    param([string[]]$Arguments)
    $response = Invoke-GitHubReadOnly -Arguments $Arguments
    $result = ($response -join [char]10) | ConvertFrom-Json
    if ($null -eq $result -or $result.PSObject.Properties['errors']) {
        throw 'GitHub returned incomplete data'
    }
    return $result
}

function Test-GitHubAncestor {
    param([string]$Ancestor, [string]$Descendant)
    if ($Ancestor -ceq $Descendant) { return $true }
    $comparison = Read-GitHubJson @('api','--hostname','github.com',"repos/$slug/compare/${Ancestor}...${Descendant}?per_page=1")
    return ($comparison.status -ceq 'ahead' -and $comparison.base_commit.sha -ceq $Ancestor -and
        $comparison.merge_base_commit.sha -ceq $Ancestor)
}

if ($PSBoundParameters.ContainsKey('ClosureSha') -and -not $MergedTaskId) {
    throw 'ClosureSha requires merged task evidence'
}

$config = Get-Content -LiteralPath (Join-Path $PSScriptRoot '../../config/github/repository.json') -Raw | ConvertFrom-Json
$slug = [string]$config.repository
if ($slug -notmatch '^[A-Za-z0-9_-]+/[A-Za-z0-9_.-]+$') { throw 'Invalid repository policy' }
$repo = "github.com/$slug"
if (-not $MergedTaskId) {
    $account = Read-GitHubJson @('api','--hostname','github.com','user')
    if ([string]$account.id -cne [string]$config.commitIdentity.userId -or $account.login -ine $config.commitIdentity.login) {
        throw 'GitHub account differs from repository policy'
    }

    $pr = Read-GitHubJson @('pr','view',"$Number",'-R',$repo,'--json','state,isDraft,baseRefName,headRefOid,baseRefOid,mergeStateStatus,statusCheckRollup')
    if ($pr.state -cne 'OPEN' -or $pr.isDraft -ne $false -or $pr.mergeStateStatus -cne 'CLEAN' -or
        $pr.baseRefName -cne 'main' -or $pr.headRefOid -cne $HeadSha -or $pr.baseRefOid -cne $BaseSha) {
        throw 'PR is not ready or differs from the reviewed head/base'
    }
    $base = Read-GitHubJson @('api','--hostname','github.com',"repos/$slug/git/ref/heads/main")
    $merge = Read-GitHubJson @('api','--hostname','github.com',"repos/$slug/git/ref/pull/$Number/merge")
    if ($base.object.sha -cne $BaseSha -or $merge.object.sha -cne $MergeResultSha) { throw 'GitHub refs moved' }
}

$commit = Read-GitHubJson @('api','--hostname','github.com',"repos/$slug/git/commits/$MergeResultSha")
if ($commit.parents.Count -ne 2 -or $commit.parents[0].sha -cne $BaseSha -or $commit.parents[1].sha -cne $HeadSha) {
    throw 'Merge-result parent tuple differs'
}

if (-not $MergedTaskId) {
    $rulesManifest = Get-Content -LiteralPath (Join-Path $PSScriptRoot '../../config/github/main-ruleset.json') -Raw | ConvertFrom-Json -AsHashtable
    $checkPolicy = $null
    if ($rulesManifest -is [System.Collections.IDictionary] -and
        $rulesManifest['rules'] -is [System.Collections.IDictionary]) {
        $checkPolicy = $rulesManifest['rules']['requiredStatusChecks']
    }
    if ($checkPolicy -isnot [System.Collections.IDictionary]) { throw 'Invalid required quality-gate manifest' }
    $integrationId = $checkPolicy['integrationId']
    if ($checkPolicy['context'] -cne 'quality-gate' -or $checkPolicy['state'] -cne 'enforced' -or
        $checkPolicy['strict'] -isnot [bool] -or !$checkPolicy['strict'] -or
        ($integrationId -isnot [int] -and $integrationId -isnot [long]) -or $integrationId -le 0) {
        throw 'Invalid required quality-gate manifest'
    }

    function Assert-RequiredCheckSource {
        param([object[]]$Pages, [string]$Context, [long]$IntegrationId)

        $strictCheckFound = $false
        foreach ($page in $Pages) {
            if ($page -isnot [array]) { throw 'GitHub returned incomplete branch rules' }
            foreach ($rule in $page) {
                if ($rule -isnot [System.Collections.IDictionary] -or $rule['type'] -cne 'required_status_checks') { continue }
                $parameters = $rule['parameters']
                if ($parameters -isnot [System.Collections.IDictionary] -or $parameters['required_status_checks'] -isnot [array]) {
                    throw 'GitHub returned incomplete required status checks'
                }
                foreach ($check in $parameters['required_status_checks']) {
                    if ($check -isnot [System.Collections.IDictionary]) { throw 'GitHub returned an invalid required status check' }
                    if ($check['context'] -cne $Context) { continue }
                    $sourceId = $check['integration_id']
                    if (($sourceId -isnot [int] -and $sourceId -isnot [long]) -or $sourceId -ne $IntegrationId) {
                        throw 'Required quality-gate has a conflicting or invalid source'
                    }
                    if ($parameters['strict_required_status_checks_policy'] -is [bool] -and $parameters['strict_required_status_checks_policy']) {
                        $strictCheckFound = $true
                    }
                }
            }
        }
        if (-not $strictCheckFound) { throw 'Strict GitHub Actions quality-gate is not required' }
    }

    $ruleResponse = Invoke-GitHubReadOnly -Arguments @('api','--hostname','github.com','--paginate','--slurp',"repos/$slug/rules/branches/main")
    $rulePages = ($ruleResponse -join [char]10) | ConvertFrom-Json -AsHashtable -NoEnumerate
    if ($rulePages -isnot [array]) { throw 'GitHub returned incomplete branch rules' }
    Assert-RequiredCheckSource -Pages $rulePages -Context $checkPolicy['context'] -IntegrationId $integrationId

    $query = 'query($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){pullRequest(number:$number){reviewThreads(first:100){pageInfo{hasNextPage} nodes{isResolved}}}}}'
    $owner, $name = $slug.Split('/')
    $review = Read-GitHubJson @('api','--hostname','github.com','graphql','-f',"query=$query",'-f',"owner=$owner",'-f',"name=$name",'-F',"number=$Number")
    $threads = $review.data.repository.pullRequest.reviewThreads
    if (!$threads -or $threads.pageInfo.hasNextPage -ne $false -or !($threads.PSObject.Properties['nodes']) -or $null -eq $threads.nodes -or
        ($threads.nodes | Where-Object { $_.isResolved -ne $true })) {
        throw 'Review threads are unresolved or could not all be checked'
    }
}

$run = Read-GitHubJson @('run','view',$RunId,'-R',$repo,'--json','event,status,conclusion,headSha,workflowName,jobs,url')
if ($run.event -cne 'pull_request' -or $run.status -cne 'completed' -or $run.conclusion -cne 'success' -or
    $run.headSha -cne $HeadSha -or $run.workflowName -cne 'quality-gate' -or
    $run.url -cne "https://github.com/$slug/actions/runs/$RunId") {
    throw 'Hosted run differs from the approved PR evidence'
}
$workflowRun = Read-GitHubJson @('api','--hostname','github.com',"repos/$slug/actions/runs/$RunId")
$workflowPath = $workflowRun.PSObject.Properties['path']
if ($null -eq $workflowPath -or $workflowPath.Value -cne '.github/workflows/quality-gate.yml') {
    throw 'Hosted run has an unexpected workflow path'
}
$jobs = @($run.jobs | Where-Object { $_.name -ceq 'quality-gate' -and $_.conclusion -ceq 'success' })
if ($jobs.Count -ne 1) { throw 'Expected one successful quality-gate job' }
$jobId = [string]$jobs[0].databaseId
if ($jobId -notmatch '^[1-9][0-9]*$') { throw 'Invalid CI job ID' }
if (-not $MergedTaskId) {
    $rollup = $pr.PSObject.Properties['statusCheckRollup']
    if ($null -eq $rollup -or $rollup.Value -isnot [array]) { throw 'PR check does not match the hosted job' }
    $checks = @($rollup.Value | Where-Object {
        if ($null -eq $_) { return $false }
        $checkName = $_.PSObject.Properties['name']
        $statusContext = $_.PSObject.Properties['context']
        ($null -ne $checkName -and $checkName.Value -ceq 'quality-gate') -or
            ($null -ne $statusContext -and $statusContext.Value -ceq 'quality-gate')
    })
    if ($checks.Count -ne 1) { throw 'PR check does not match the hosted job' }
    $checkProperties = $checks[0].PSObject.Properties
    if (-not $checkProperties['name'] -or -not $checkProperties['conclusion'] -or -not $checkProperties['detailsUrl'] -or
        $checkProperties['conclusion'].Value -cne 'SUCCESS' -or
        $checkProperties['detailsUrl'].Value -cne "$($run.url)/job/$jobId") {
        throw 'PR check does not match the hosted job'
    }
}

$log = Invoke-GitHubReadOnly -Arguments @('run','view',$RunId,'-R',$repo,'--job',$jobId,'--log')
foreach ($entry in @{PR_HEAD_SHA=$HeadSha; PR_BASE_SHA=$BaseSha; EVENT_TEST_SHA=$MergeResultSha}.GetEnumerator()) {
    $observed = @([regex]::Matches(($log -join [char]10), "(?m)\s+$($entry.Key):[ \t]+([0-9a-f]{40})[ \t]*\r?$") |
        ForEach-Object { $_.Groups[1].Value } | Sort-Object -Unique)
    if ($observed.Count -ne 1 -or $observed[0] -cne $entry.Value) { throw "Hosted log SHA mismatch: $($entry.Key)" }
}
if ($MergedTaskId) {
    $closedPr = Read-GitHubJson @('api','--hostname','github.com',"repos/$slug/pulls/$Number")
    $branchPattern = '^task/' + [regex]::Escape($MergedTaskId) + '(?:-[a-z0-9]+(?:-[a-z0-9]+)*)?$'
    if ($closedPr.merged -isnot [bool] -or -not $closedPr.merged -or $closedPr.number -ne $Number -or
        $closedPr.head.ref -cnotmatch $branchPattern -or
        $closedPr.head.sha -cne $HeadSha -or $closedPr.base.ref -cne 'main' -or
        $closedPr.base.sha -cne $BaseSha -or $closedPr.merge_commit_sha -cnotmatch '^[0-9a-f]{40}$' -or
        $closedPr.changed_files -lt 1 -or $closedPr.changed_files -gt 3000) {
        throw 'GitHub did not confirm the merged task PR for the tested revisions'
    }
    $squashSha = [string]$closedPr.merge_commit_sha
    $squash = Read-GitHubJson @('api','--hostname','github.com',"repos/$slug/git/commits/$squashSha")
    if ($squash.sha -cne $squashSha -or $squash.parents.Count -ne 1 -or $squash.parents[0].sha -cne $BaseSha -or
        $commit.sha -cne $MergeResultSha -or $commit.tree.sha -cnotmatch '^[0-9a-f]{40}$' -or $squash.tree.sha -cne $commit.tree.sha) {
        throw 'Published squash parent or tree differs from the tested merge'
    }
    $response = Invoke-GitHubReadOnly -Arguments @('api','--hostname','github.com','--paginate','--slurp',"repos/$slug/pulls/$Number/files?per_page=100")
    $pages = ($response -join [char]10) | ConvertFrom-Json -NoEnumerate
    if ($pages -isnot [array] -or $pages.Count -eq 0) { throw 'GitHub returned incomplete PR file metadata' }
    $cardPattern = '^tasks/' + [regex]::Escape($MergedTaskId) + '-[a-z0-9]+(?:-[a-z0-9]+)*\.md$'
    $cards = @(foreach ($page in $pages) {
        if ($page -isnot [array]) { throw 'GitHub returned an invalid PR file page' }
        foreach ($file in $page) {
            if ($file.filename -cmatch $cardPattern -and $file.status -cne 'removed') { $file.filename }
        }
    })
    $filesRead = 0
    foreach ($page in $pages) { $filesRead += $page.Count }
    if ($filesRead -ne $closedPr.changed_files) { throw 'GitHub returned an incomplete PR file inventory' }
    if ($cards.Count -ne 1) { throw 'The merged PR did not change exactly one canonical task card' }
    $cardPath = $cards[0]
    $cardSha = $squashSha
    if ($ClosureSha) {
        $main = Read-GitHubJson @('api','--hostname','github.com',"repos/$slug/git/ref/heads/main")
        $mainSha = [string]$main.object.sha
        if ($mainSha -cnotmatch '^[0-9a-f]{40}$' -or
            -not (Test-GitHubAncestor -Ancestor $squashSha -Descendant $ClosureSha) -or
            -not (Test-GitHubAncestor -Ancestor $ClosureSha -Descendant $mainSha)) {
            throw 'Closure revision must connect the published squash to main'
        }
        $cardSha = $ClosureSha
    }
    $card = Read-GitHubJson @('api','--hostname','github.com',"repos/$slug/contents/${cardPath}?ref=$cardSha")
    if ($card.type -cne 'file' -or $card.path -cne $cardPath -or $card.encoding -cne 'base64' -or
        $card.size -lt 1 -or $card.size -gt 262144) { throw 'The published task card could not be read' }
    try {
        $bytes = [Convert]::FromBase64String($card.content)
        if ($bytes.Length -ne $card.size) { throw 'Card bytes differ from the size reported by GitHub' }
        $cardText = [Text.UTF8Encoding]::new($false, $true).GetString($bytes)
    } catch { throw 'The published task card is not valid UTF-8' }
    $statuses = [regex]::Matches($cardText, '(?mi)^(?:##\s*Статус\s*[\r\n]+|(?:[-*]\s+)?\*{0,2}Статус\s*:\*{0,2}\s*(?:\*\*|`)?)([a-z0-9_-]+)')
    if ($statuses.Count -ne 1 -or $statuses[0].Groups[1].Value -notin @('done','merged')) {
        throw 'The published task card does not contain one closed status'
    }
    $receipt = [ordered]@{
        status='pass'; taskId=$MergedTaskId; repository=$slug; cardPath=$cardPath
        prNumber=$Number; headSha=$HeadSha; baseSha=$BaseSha; testedMergeSha=$MergeResultSha
        squashSha=$squashSha; runId=$RunId; jobUrl="$($run.url)/job/$jobId"
    }
    if ($ClosureSha) {
        $receipt['closureSha'] = $cardSha
        $receipt['mainSha'] = $mainSha
    }
    $receipt | ConvertTo-Json -Compress
    return
}
Write-Output "PR #$Number passed GitHub preflight for run $RunId. Verify exact independent review and scope acceptance under docs/github-workflow.md before merge."
