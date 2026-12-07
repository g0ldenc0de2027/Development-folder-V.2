#Requires -Version 7.6
[CmdletBinding()]
param(
    [ValidateSet('T0', 'T1', 'T2', 'T3')][string]$Profile = 'T2',
    [ValidateSet('C1', 'C2', 'C3')][string]$Tier = 'C2',
    [ValidateSet('df_worker', 'docker_sbx', 'wsl2_locked')][string]$Backend = 'df_worker',
    [string]$WorkerUsername = 'df_worker',
    [switch]$DryRun,
    [switch]$Json
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)

if ($Profile -ieq 'T0' -and $Tier -in @('C2', 'C3')) {
    throw 'NDA_REQUIRES_SANDBOX_T1_PLUS'
}

$denyTargets = @(
    'control-plane',
    'DPAPI',
    '.env',
    '.work/arbiter/runtime.sqlite',
    '.git/hooks',
    '.git/bare'
)

$plan = [ordered]@{
    schemaVersion  = 1
    mode           = if ($DryRun) { 'dry_run' } else { 'inspect_only' }
    profile        = $Profile
    tier           = $Tier
    backend        = $Backend
    workerUser     = $WorkerUsername
    administrator  = $false
    ntfsDenyTargets = $denyTargets
    firewallPolicy = 'per_user_outbound_deny_except_allowlist'
    namedPipePolicy = 'owner_sid_equal_and_allowlisted_pid'
    wsl2Config     = [ordered]@{ interop = $false; automount = $false }
    dockerSbx      = [ordered]@{ isolation = 'whp_microvm'; network = 'none' }
    commands       = @(
        "net user $WorkerUsername /add /active:yes (standard user only)",
        "icacls <ownerProtectedPath> /deny ${WorkerUsername}:(F)",
        "netsh advfirewall firewall add rule name=DF_Worker_Default_Block dir=out action=block localuser=$WorkerUsername"
    )
}

if (-not $DryRun) {
    $isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
    $plan['elevated'] = $isAdmin
    if (-not $isAdmin) {
        $plan['status'] = 'SANDBOX_PROVISIONING_REQUIRES_ELEVATION_NO_FALLBACK'
    } else {
        $plan['status'] = 'PLAN_READY_FOR_APPLY'
    }
} else {
    $plan['status'] = 'DRY_RUN_PLANNED'
}

if ($Json) {
    [pscustomobject]$plan | ConvertTo-Json -Depth 6
} else {
    Write-Output "B2 Isolation Plan: profile=$Profile tier=$Tier backend=$Backend status=$($plan['status'])"
}
