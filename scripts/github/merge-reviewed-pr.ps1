#Requires -Version 7.6
[CmdletBinding(SupportsShouldProcess)]
param(
    [Parameter(Mandatory)][ValidateRange(1,2147483647)][int]$Number,
    [Parameter(Mandatory)][ValidatePattern('^[0-9a-f]{40}$')][string]$HeadSha,
    [Parameter(Mandatory)][ValidatePattern('^[0-9a-f]{40}$')][string]$BaseSha,
    [Parameter(Mandatory)][ValidatePattern('^[0-9a-f]{40}$')][string]$MergeResultSha,
    [Parameter(Mandatory)][ValidatePattern('^[1-9][0-9]*$')][string]$RunId,
    [switch]$Execute,
    [string]$AcceptedHeadSha
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
if ($Execute -and $AcceptedHeadSha -cne $HeadSha) { throw 'Explicit acceptance for the exact head is required' }

& (Join-Path $PSScriptRoot 'check-squash-preflight.ps1') -Number $Number -HeadSha $HeadSha -BaseSha $BaseSha -MergeResultSha $MergeResultSha -RunId $RunId
if (-not $Execute) { return }

$config = Get-Content -LiteralPath (Join-Path $PSScriptRoot '../../config/github/repository.json') -Raw | ConvertFrom-Json
$slug = [string]$config.repository
$login = [string]$config.commitIdentity.login
$userId = [string]$config.commitIdentity.userId
if ($login -notmatch '^[A-Za-z0-9-]+$' -or $userId -notmatch '^[1-9][0-9]*$') { throw 'Invalid commit identity policy' }
$email = "$userId+$login@users.noreply.github.com"
if (-not $PSCmdlet.ShouldProcess("$slug PR #$Number at $HeadSha", 'Squash merge with noreply')) { return }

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
    throw 'GitHub evidence request failed.'
}

function Read-MergeEvidenceJson {
    param([Parameter(Mandatory)][string[]]$Arguments)

    $response = Invoke-GitHubReadOnly -Arguments $Arguments
    try {
        $json = $response -join [char]10
        $options = [System.Text.Json.JsonDocumentOptions]::new()
        $options.AllowDuplicateProperties = $false
        # Validate nested properties before converting to a dictionary.
        $document = [System.Text.Json.JsonDocument]::Parse($json, $options)
        $document.Dispose()
        $result = $json | ConvertFrom-Json -AsHashtable
    } catch {
        throw 'GitHub evidence response was not valid JSON.'
    }
    if ($result -isnot [System.Collections.IDictionary] -or $result.Contains('errors')) {
        throw 'GitHub evidence response was incomplete.'
    }
    return $result
}

$testedCommit = Read-MergeEvidenceJson @('api','--hostname','github.com',"repos/$slug/git/commits/$MergeResultSha")
if ($testedCommit['sha'] -cne $MergeResultSha -or
    $testedCommit['tree'] -isnot [System.Collections.IDictionary] -or
    $testedCommit['tree']['sha'] -cnotmatch '^[0-9a-f]{40}$') {
    throw 'Unable to identify the tree of the approved merge-result.'
}
$approvedTree = $testedCommit['tree']['sha']

$pr = Read-MergeEvidenceJson @('pr','view',"$Number",'-R',"github.com/$slug",'--json','id,state,isDraft,baseRefName,headRefOid,baseRefOid,headRefName,author')
if (!$pr['id'] -or $pr['state'] -cne 'OPEN' -or $pr['isDraft'] -ne $false -or
    $pr['baseRefName'] -cne 'main' -or $pr['headRefOid'] -cne $HeadSha -or $pr['baseRefOid'] -cne $BaseSha) {
    throw 'PR changed after preflight'
}
$main = (Invoke-GitHubReadOnly -Arguments @('api','--hostname','github.com',"repos/$slug/git/ref/heads/main",'--jq','.object.sha') | Select-Object -First 1)
if ($main -cne $BaseSha) { throw 'Main changed after preflight' }

$query = 'mutation($id:ID!,$head:GitObjectID!,$email:String!){mergePullRequest(input:{pullRequestId:$id,expectedHeadOid:$head,mergeMethod:SQUASH,authorEmail:$email}){pullRequest{merged}}}'
$mutationDiagnostic = ''
try {
    $response = @(& {
        $PSNativeCommandUseErrorActionPreference = $false
        & gh api --hostname github.com graphql -f "query=$query" -f "id=$($pr['id'])" -f "head=$HeadSha" -f "email=$email" 2>&1
    })
    $mutationExit = $LASTEXITCODE
    if ($mutationExit -ne 0) {
        # GitHub and gh can echo credentials or request fields. Report only fixed text and a status code.
        $mutationDiagnostic = " GraphQL squash request failed (gh exit $mutationExit)."
        $http = [regex]::Match(($response -join [char]10), '\bHTTP(?:/\d(?:\.\d)?)?\s+([45][0-9]{2})\b', 'IgnoreCase')
        if ($http.Success) { $mutationDiagnostic += " HTTP $($http.Groups[1].Value)." }
    } else {
        $json = ($response | Where-Object { $_ -is [string] }) -join [char]10
        $mutation = $json | ConvertFrom-Json -AsHashtable
        if ($mutation -isnot [System.Collections.IDictionary] -or $mutation.Contains('errors') -or
            $mutation.data.mergePullRequest.pullRequest.merged -ne $true) {
            $mutationDiagnostic = ' GraphQL did not confirm the squash.'
        }
    }
} catch {
    $mutationDiagnostic = ' GraphQL did not return a usable squash response.'
}

try {
    $mergedPr = Read-MergeEvidenceJson @('pr','view',"$Number",'-R',"github.com/$slug",'--json','id,state,baseRefName,headRefOid,mergeCommit')
} catch {
    throw "PR state could not be verified after the squash attempt. Check it before retrying.$mutationDiagnostic"
}
if ($mergedPr['state'] -cne 'MERGED') {
    throw "PR was not confirmed merged after the squash attempt. Verify its current state before retrying.$mutationDiagnostic"
}
if ($mutationDiagnostic) { Write-Warning $mutationDiagnostic.TrimStart() }
if ($mergedPr['id'] -cne $pr['id'] -or $mergedPr['baseRefName'] -cne 'main' -or
    $mergedPr['headRefOid'] -cne $HeadSha -or
    $mergedPr['mergeCommit'] -isnot [System.Collections.IDictionary] -or
    $mergedPr['mergeCommit']['oid'] -cnotmatch '^[0-9a-f]{40}$') {
    throw 'PR is already merged, but its recorded revision does not match the approval. Investigate the merged PR.'
}
$mergedSha = $mergedPr['mergeCommit']['oid']

try {
    $squash = Read-MergeEvidenceJson @('api','--hostname','github.com',"repos/$slug/git/commits/$mergedSha")
} catch {
    throw "PR is already merged at ${mergedSha}, but its commit evidence could not be read."
}
if ($squash['sha'] -cne $mergedSha) {
    throw "PR is already merged at ${mergedSha}, but GitHub returned a different commit."
}
$parents = @($squash['parents'])
if ($parents.Count -ne 1 -or $parents[0] -isnot [System.Collections.IDictionary] -or $parents[0]['sha'] -cne $BaseSha) {
    throw "PR is already merged at ${mergedSha}, but its sole parent does not match the approved base."
}
if ($squash['tree'] -isnot [System.Collections.IDictionary] -or $squash['tree']['sha'] -cne $approvedTree) {
    throw "PR is already merged at ${mergedSha}, but its tree does not match the tested merge-result."
}
$isDependabotPr = (
    $pr['headRefName'] -is [string] -and
    $pr['headRefName'] -cmatch '^dependabot/(github_actions|npm_and_yarn)/[A-Za-z0-9._/-]+$' -and
    $pr['author'] -is [System.Collections.IDictionary] -and
    ($pr['author']['login'] -ceq 'dependabot[bot]' -or $pr['author']['login'] -ceq 'app/dependabot')
)
$expectedAuthorEmail = if ($isDependabotPr) { '49699333+dependabot[bot]@users.noreply.github.com' } else { $email }
if ($squash['author'] -isnot [System.Collections.IDictionary] -or $squash['author']['email'] -cne $expectedAuthorEmail) {
    throw "PR is already merged at ${mergedSha}, but its author does not match the expected noreply identity."
}
Write-Output "PR #$Number merged at $mergedSha. Verified the approved base, tested tree and expected noreply author."
