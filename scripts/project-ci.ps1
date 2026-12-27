#Requires -Version 7.6
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$ProjectRoot,
    [string[]]$Profiles, [string]$Name,
    [ValidateSet('bootstrap','release')][string]$CiMode,
    [ValidateSet('cloud','cloud-lean','hybrid-private')][string]$RunnerMode,
    [string]$RunnerLabel,
    [hashtable]$ToolVersions, [switch]$IncludeWorkflow,
    [string]$ApplyDigest, [switch]$ShowContent, [ValidatePattern('\A[a-fA-F0-9]{64}\z')][string]$RecoverDigest
)
$ErrorActionPreference='Stop'
Import-Module (Join-Path $PSScriptRoot 'lib/ProjectFactory.psm1') -Force
if ($Profiles) { $PSBoundParameters.Profiles = @($Profiles -split ',') }
Invoke-DfCiProject @PSBoundParameters | ConvertTo-Json -Depth 12
