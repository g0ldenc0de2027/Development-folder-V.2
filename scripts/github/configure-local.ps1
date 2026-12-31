#Requires -Version 7.6
[CmdletBinding()]
param(
    [string]$RepositoryRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '../..')).Path,
    [switch]$IdentityOnly,
    [switch]$HookContext
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$scriptRepoRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '../..')).Path
$repoRoot = (Resolve-Path -LiteralPath $RepositoryRoot).Path
Set-Location -LiteralPath $repoRoot
$repoConfigPath = Join-Path $repoRoot 'config/github/repository.json'
if (-not (Test-Path -LiteralPath $repoConfigPath -PathType Leaf)) {
    $repoConfigPath = Join-Path $scriptRepoRoot 'config/github/repository.json'
}
$config = Get-Content -LiteralPath $repoConfigPath -Raw | ConvertFrom-Json -AsHashtable
Import-Module (Join-Path $scriptRepoRoot 'scripts/lib/GitIdentity.psm1') -Force
$null = Assert-GitWorktreeEnvironment -RepositoryRoot $repoRoot -HookContext:$HookContext
$null = Clear-GitEnvironment
$requiredHooks = @('.githooks/pre-commit','.githooks/pre-push','scripts/verify-git-hook-context.ps1')
if (-not $IdentityOnly) { $requiredHooks += @('.githooks/pre-auto-gc','.githooks/commit-msg','scripts/github/install-portable-hooks.ps1') }
foreach ($hookPath in $requiredHooks) {
    $fullHookPath = Join-Path $scriptRepoRoot $hookPath
    if (-not (Test-Path -LiteralPath $fullHookPath -PathType Leaf)) { throw ('Required Git gate is missing: ' + $hookPath) }
}
$expectedRemoteUrl = "https://github.com/$($config.repository).git"
$fetchRes = Invoke-CleanGit -RepositoryRoot $repoRoot -Arguments ('remote get-url --all origin' -split ' ')
$pushRes = Invoke-CleanGit -RepositoryRoot $repoRoot -Arguments ('remote get-url --push --all origin' -split ' ')
$fetchUrls = @($fetchRes.Lines | Where-Object { $_ })
$pushUrls = @($pushRes.Lines | Where-Object { $_ })
if ($fetchRes.ExitCode -ne 0 -or $pushRes.ExitCode -ne 0 -or $fetchUrls.Count -ne 1 -or $pushUrls.Count -ne 1 -or
    $fetchUrls[0] -cne $expectedRemoteUrl -or $pushUrls[0] -cne $expectedRemoteUrl) {
    throw 'origin fetch and push URLs must both match config/github/repository.json exactly'
}
$ghCmd = Get-Command gh -ErrorAction SilentlyContinue
if (-not $ghCmd) { throw 'GITHUB_CLI_MISSING_FOR_GIT_IDENTITY_SETUP' }
$profileJson = @()
$ghExit = 1
$utf8Out = [System.Text.UTF8Encoding]::new($false)
for ($attempt = 1; $attempt -le 3; $attempt++) {
    if ($ghCmd.CommandType -eq 'Application') {
        $psi = [Diagnostics.ProcessStartInfo]::new()
        $psi.FileName = $ghCmd.Source
        $psi.UseShellExecute = $false
        $psi.RedirectStandardOutput = $true
        $psi.RedirectStandardError = $true
        $psi.StandardOutputEncoding = $utf8Out
        $psi.StandardErrorEncoding = $utf8Out
        foreach ($arg in @('api', '--hostname', 'github.com', 'user')) { $psi.ArgumentList.Add($arg) }
        $proc = [Diagnostics.Process]::Start($psi)
        $cancel = [Threading.CancellationTokenSource]::new()
        try {
            $outTask = $proc.StandardOutput.ReadToEndAsync($cancel.Token)
            $errTask = $proc.StandardError.ReadToEndAsync($cancel.Token)
            if ($proc.WaitForExit(30000)) {
                $null = [Threading.Tasks.Task]::WaitAll([Threading.Tasks.Task[]]@($outTask, $errTask), 2000)
                $ghExit = $proc.ExitCode
                $rawOut = $outTask.GetAwaiter().GetResult()
                $profileJson = @(if ([string]::IsNullOrEmpty($rawOut)) { @() } else { $rawOut -split "`r?`n" })
            } else {
                try { if (-not $proc.HasExited) { $proc.Kill($true) } } catch {}
                $ghExit = 124
                $profileJson = @()
            }
        } finally {
            $cancel.Cancel()
            $cancel.Dispose()
            $proc.Dispose()
        }
    } else {
        $profileJson = @(& gh api --hostname github.com user 2>$null)
        $ghExit = $LASTEXITCODE
    }
    if ($ghExit -eq 0 -and $profileJson.Count -gt 0) { break }
    if ($attempt -lt 3 -and $ghCmd.CommandType -eq 'Application') {
        Start-Sleep -Milliseconds (250 * $attempt)
    }
}
if ($ghExit -ne 0 -or $profileJson.Count -eq 0) { throw 'GITHUB_AUTH_REQUIRED_FOR_GIT_IDENTITY_SETUP' }
try { $githubProfile = ($profileJson -join "`n") | ConvertFrom-Json -ErrorAction Stop }
catch { throw 'GITHUB_AUTH_PROFILE_INVALID' }
$expectedIdentity = $config.commitIdentity
if (-not [string]::Equals([string]$githubProfile.login,[string]$expectedIdentity.login,[System.StringComparison]::OrdinalIgnoreCase) -or [string]$githubProfile.id -cne [string]$expectedIdentity.userId) {
    throw 'GITHUB_AUTH_ACCOUNT_DOES_NOT_MATCH_REPOSITORY_POLICY'
}
$null = Set-GitWorktreeIdentity -RepositoryRoot $repoRoot -Login ([string]$githubProfile.login) -UserId ([string]$githubProfile.id)

if ($IdentityOnly) {
    Write-Output 'PASS: authenticated worktree identity configured; shared repository settings were not changed.'
    exit 0
}

# Repository-wide settings remain common; identity above is deliberately worktree-scoped.
$global:LASTEXITCODE = 0
& (Join-Path $PSScriptRoot 'install-portable-hooks.ps1') -RepositoryRoot $repoRoot
if ($LASTEXITCODE -ne 0) { throw 'Could not install portable repository Git hook shims' }
git -C $repoRoot config --local fetch.prune true
if ($LASTEXITCODE -ne 0) { throw 'Could not configure fetch.prune' }
git -C $repoRoot config --local gc.auto 0
if ($LASTEXITCODE -ne 0) { throw 'Could not disable implicit Git GC' }
git -C $repoRoot config --local gc.pruneExpire 2.weeks.ago
if ($LASTEXITCODE -ne 0) { throw 'Could not configure the Git prune grace period' }
git -C $repoRoot config --local maintenance.auto false
if ($LASTEXITCODE -ne 0) { throw 'Could not disable implicit Git maintenance' }
git -C $repoRoot config --local pull.ff only
if ($LASTEXITCODE -ne 0) { throw 'Could not configure pull.ff' }
git -C $repoRoot config --local push.default simple
if ($LASTEXITCODE -ne 0) { throw 'Could not configure push.default' }
git -C $repoRoot config --local credential.helper '!gh auth git-credential'
if ($LASTEXITCODE -ne 0) { throw 'Could not configure GitHub CLI credential helper' }
Write-Output 'PASS: authenticated repository identity is isolated to this worktree; shared hooks, fetch, pull, push and credential settings are configured.'
