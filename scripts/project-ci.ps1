#Requires -Version 7.6
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$ProjectRoot,
    [string[]]$Profiles, [string]$Name,
    [ValidateSet('bootstrap','release')][string]$CiMode,
    [hashtable]$ToolVersions, [switch]$IncludeWorkflow,
    [string]$ApplyDigest, [switch]$ShowContent
)
$ErrorActionPreference='Stop'
Import-Module (Join-Path $PSScriptRoot 'lib/ProjectFactory.psm1') -Force
if ($Profiles) { $PSBoundParameters.Profiles = @($Profiles -split ',') }
Invoke-DfCiProject @PSBoundParameters | ConvertTo-Json -Depth 12
