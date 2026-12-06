#Requires -Version 7.6
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$BaseSha,
    [Parameter(Mandatory)][string]$HeadSha,
    [Parameter(Mandatory)][string]$TestSha,
    [string]$RepositoryRoot = (Join-Path $PSScriptRoot '..'),
    [string]$ChecksJsonPath = ''
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot 'lib/GitIdentity.psm1') -Force

function Get-NormalizedSha {
    param([Parameter(Mandatory)][string]$Value, [Parameter(Mandatory)][string]$Name)
    if ($Value -notmatch '(?i)^(?:[0-9a-f]{40}|[0-9a-f]{64})$') {
        throw "PR_MERGE_RESULT_INVALID_$Name"
    }
    return $Value.ToLowerInvariant()
}

$base = Get-NormalizedSha -Value $BaseSha -Name 'BASE_SHA'
$head = Get-NormalizedSha -Value $HeadSha -Name 'HEAD_SHA'
$test = Get-NormalizedSha -Value $TestSha -Name 'TEST_SHA'
$repositoryRoot = [IO.Path]::GetFullPath($RepositoryRoot)
$rootItem = Get-Item -LiteralPath $repositoryRoot -Force
if (-not $rootItem.PSIsContainer -or ($rootItem.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
    throw 'PR_MERGE_RESULT_REPOSITORY_INVALID'
}
$null = Get-Command git -ErrorAction Stop

function Invoke-GitReadOnly {
    param([Parameter(Mandatory)][string[]]$Arguments)
    $res = Invoke-CleanGit -RepositoryRoot $repositoryRoot -Arguments $Arguments
    if ($res.ExitCode -ne 0) {
        throw 'PR_MERGE_RESULT_GIT_READ_FAILED'
    }
    return $res.StdOut.Trim()
}

$replaceRefs = Invoke-GitReadOnly @('for-each-ref', '--format=%(refname)', 'refs/replace')
if (-not [string]::IsNullOrWhiteSpace($replaceRefs)) {
    throw 'PR_MERGE_RESULT_REPLACE_REFS_FORBIDDEN'
}

$resolvedTest = Invoke-GitReadOnly @('rev-parse', '--verify', ($test + '^{commit}'))
if ($resolvedTest.ToLowerInvariant() -cne $test) {
    throw 'PR_MERGE_RESULT_TEST_SHA_NOT_COMMIT'
}
$actualHead = Invoke-GitReadOnly @('rev-parse', '--verify', 'HEAD^{commit}')
if ($actualHead.ToLowerInvariant() -cne $test) {
    throw 'PR_MERGE_RESULT_CHECKOUT_MISMATCH'
}
$parentLine = Invoke-GitReadOnly @('rev-list', '--parents', '-n', '1', $test)
$parts = @($parentLine -split '\s+' | Where-Object { $_ })
if ($parts.Count -ne 3) {
    throw 'PR_MERGE_RESULT_PARENT_COUNT_MISMATCH'
}
if ($parts[0].ToLowerInvariant() -cne $test) {
    throw 'PR_MERGE_RESULT_COMMIT_MISMATCH'
}
if ($parts[1].ToLowerInvariant() -cne $base -or $parts[2].ToLowerInvariant() -cne $head) {
    throw 'PR_MERGE_RESULT_PARENT_TUPLE_MISMATCH'
}

if (-not [string]::IsNullOrWhiteSpace($ChecksJsonPath)) {
    if (-not (Test-Path -LiteralPath $ChecksJsonPath -PathType Leaf)) {
        throw 'PR_MERGE_RESULT_CHECKS_FILE_MISSING'
    }
    $checksRaw = Get-Content -LiteralPath $ChecksJsonPath -Raw -Encoding utf8
    $checksObj = @($checksRaw | ConvertFrom-Json)
    foreach ($chk in $checksObj) {
        $isReq = if ($null -ne $chk.PSObject.Properties['required']) { [bool]$chk.required } else { $true }
        $rawVerdict = if ($null -ne $chk.PSObject.Properties['conclusion'] -and -not [string]::IsNullOrWhiteSpace([string]$chk.conclusion)) {
            ([string]$chk.conclusion).Trim().ToUpperInvariant()
        } elseif ($null -ne $chk.PSObject.Properties['status'] -and -not [string]::IsNullOrWhiteSpace([string]$chk.status)) {
            ([string]$chk.status).Trim().ToUpperInvariant()
        } else {
            'UNKNOWN'
        }
        if ($isReq -and $rawVerdict -notin @('PASS', 'SUCCESS')) {
            throw 'PR_MERGE_RESULT_REQUIRED_CHECK_BLOCKED'
        }
    }
}

Write-Output 'PASS: checked-out PR merge-result has the exact [base, head] parent tuple'
