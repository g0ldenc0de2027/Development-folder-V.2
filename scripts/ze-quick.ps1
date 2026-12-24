#Requires -Version 7.6
[CmdletBinding()]
param(
    [string]$RepoRoot = (Join-Path $PSScriptRoot '..'),
    [switch]$SelfTest
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$zeArgs = @((Join-Path $PSScriptRoot 'ze-quick.mjs'))
if ($SelfTest) { $zeArgs += '--self-test' } else { $zeArgs += @('--repo-root', $RepoRoot) }
& node @zeArgs
exit $LASTEXITCODE
