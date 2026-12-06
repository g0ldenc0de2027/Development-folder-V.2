#Requires -Version 7.6
[CmdletBinding()]
param(
    [string]$RepositoryRoot = (Join-Path $PSScriptRoot '..'),
    [string]$RemoteName,
    [string]$RemoteUrl,
    [string[]]$CommitRange = @(),
    [switch]$HookContext,
    [switch]$PassThruPublishedMainSha
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot 'lib/GitIdentity.psm1') -Force
try {
    $null = Assert-GitWorktreeEnvironment -RepositoryRoot $RepositoryRoot -HookContext:$HookContext
    $null = Clear-GitEnvironment
    $null = Assert-GitWorktreeIdentity -RepositoryRoot $RepositoryRoot
    $publishedMain = ''
    $checkPushDestination = $HookContext -and ($RemoteName -or $RemoteUrl)
    if ($checkPushDestination) {
        $config = Get-Content -LiteralPath (Join-Path $RepositoryRoot 'config/github/repository.json') -Raw | ConvertFrom-Json
        $repoProp = $config.PSObject.Properties['repository']
        $slug = if ($null -ne $repoProp) { [string]$repoProp.Value } else { '' }
        $expectedUrl = 'https://github.com/' + $slug + '.git'
        if ($slug -notmatch '^[a-zA-Z0-9_-]+/[a-zA-Z0-9_.-]+$' -or
            $RemoteName -cne 'origin' -or $RemoteUrl -cne $expectedUrl) {
            throw 'GIT_IDENTITY_PUSH_DESTINATION_MISMATCH'
        }
        $fetchRes = Invoke-CleanGit -RepositoryRoot $RepositoryRoot -Arguments @('remote','get-url','--all','origin')
        $pushRes = Invoke-CleanGit -RepositoryRoot $RepositoryRoot -Arguments @('remote','get-url','--push','--all','origin')
        $fetchUrls = @($fetchRes.Lines | Where-Object { $_ })
        $pushUrls = @($pushRes.Lines | Where-Object { $_ })
        if ($fetchRes.ExitCode -ne 0 -or $pushRes.ExitCode -ne 0 -or $fetchUrls.Count -ne 1 -or $pushUrls.Count -ne 1 -or
            $fetchUrls[0] -cne $expectedUrl -or $pushUrls[0] -cne $expectedUrl) {
            throw 'GIT_IDENTITY_PUSH_DESTINATION_MISMATCH'
        }
        if ($CommitRange.Count -gt 0 -or $PassThruPublishedMainSha) {
            if (-not (Get-Command gh -ErrorAction SilentlyContinue)) {
                throw 'GIT_IDENTITY_GH_CLI_MISSING'
            }
            # Query GitHub directly so a stale tracking ref cannot exempt local commits.
            $publishedMain = & gh api --hostname github.com "repos/$slug/git/ref/heads/main" --jq '.object.sha' 2>$null
            if ($LASTEXITCODE -ne 0 -or $publishedMain -isnot [string] -or $publishedMain -cnotmatch '^(?:[0-9a-f]{40}|[0-9a-f]{64})$') {
                throw 'GIT_IDENTITY_PUBLISHED_MAIN_UNAVAILABLE'
            }
        }
    }
    if ($CommitRange.Count -gt 0) {
        $null = Assert-GitCommitIdentity -RepositoryRoot $RepositoryRoot -CommitRange $CommitRange -RemoteName $RemoteName -PublishedMainSha $publishedMain
    }
    if ($PassThruPublishedMainSha) {
        if (-not $publishedMain) { throw 'GIT_IDENTITY_PUBLISHED_MAIN_UNAVAILABLE' }
        Write-Output $publishedMain
    } else {
        Write-Output 'PASS: worktree-scoped Git identity and requested commit metadata match repository policy'
    }
    exit 0
} catch {
    $message = [string]$_.Exception.Message
    [Console]::Error.WriteLine($message)
    if (Test-GitIdentityEnvironmentBlockError -Message $message) { exit 23 }
    if ($message -in @(
        'GIT_IDENTITY_WORKTREE_NAME_MISMATCH',
        'GIT_IDENTITY_WORKTREE_EMAIL_MISMATCH',
        'GIT_IDENTITY_CONFIG_ONLY_REQUIRED',
        'GIT_IDENTITY_WORKTREE_ACCOUNT_MISMATCH'
    )) { exit 24 }
    exit 1
}
