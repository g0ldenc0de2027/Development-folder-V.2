#Requires -Version 7.6
[CmdletBinding()]
param(
    [Parameter(Mandatory)]
    [ValidateSet('gc','prune','repack','maintenance','reflog-expire')]
    [string]$Operation,
    [string]$RepositoryRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path,
    [string]$GitPath = (Get-Command git -ErrorAction Stop).Source,
    [string]$GitleaksPath,
    [string]$GitleaksArchivePath,
    [string]$TemporaryRoot = [System.IO.Path]::GetTempPath(),
    [string]$AttestationPath
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$repositoryFull = [IO.Path]::GetFullPath($RepositoryRoot).TrimEnd([char[]]@('\','/'))
$gitExecutable = [IO.Path]::GetFullPath($GitPath)
if (-not [IO.File]::Exists($gitExecutable)) { throw 'GIT_MAINTENANCE_GIT_MISSING' }
foreach ($name in @('GIT_OBJECT_DIRECTORY','GIT_ALTERNATE_OBJECT_DIRECTORIES')) {
    if (-not [string]::IsNullOrEmpty([Environment]::GetEnvironmentVariable($name,'Process'))) {
        throw ('GIT_MAINTENANCE_OBJECT_STORE_OVERRIDE:' + $name)
    }
}

$scanner = Join-Path $PSScriptRoot 'scan-git-objects.ps1'
$scannerArguments = @{
    RepositoryRoot = $repositoryFull
    GitPath = $gitExecutable
    TemporaryRoot = $TemporaryRoot
    Quiet = $true
}
if (-not [string]::IsNullOrWhiteSpace($GitleaksPath)) { $scannerArguments.GitleaksPath = $GitleaksPath }
if (-not [string]::IsNullOrWhiteSpace($GitleaksArchivePath)) { $scannerArguments.GitleaksArchivePath = $GitleaksArchivePath }
if (-not [string]::IsNullOrWhiteSpace($AttestationPath)) { $scannerArguments.AttestationPath = $AttestationPath }

$savedGitEnvironment = @{}
$cleanupErrors = [Collections.Generic.List[Exception]]::new()
$primaryError = $null
$gitEnvironmentNames = @([Environment]::GetEnvironmentVariables('Process').Keys | Where-Object { ([string]$_).StartsWith('GIT_', [StringComparison]::OrdinalIgnoreCase) })
try {
    foreach ($name in @($gitEnvironmentNames | Sort-Object -Unique)) {
        $savedGitEnvironment[[string]$name] = [Environment]::GetEnvironmentVariable([string]$name,'Process')
        Remove-Item -LiteralPath ('Env:' + [string]$name) -ErrorAction Stop
        if ($null -ne [Environment]::GetEnvironmentVariable([string]$name,'Process')) {
            throw ('GIT_MAINTENANCE_ENVIRONMENT_SANITIZATION_FAILED:' + [string]$name)
        }
    }

    & $scanner @scannerArguments
    Write-Output "GIT-MAINTENANCE-SCAN=PASS operation=$Operation"

    $maintenanceArguments = @(switch ($Operation) {
        'gc' { @('gc') }
        'prune' { @('prune','--expire=2.weeks.ago') }
        'repack' { @('repack') }
        'maintenance' { @('maintenance','run') }
        'reflog-expire' { @('reflog','expire','--all','--expire=90.days','--expire-unreachable=30.days') }
    })
    & $gitExecutable --no-replace-objects -C $repositoryFull -c gc.pruneExpire=2.weeks.ago @maintenanceArguments
    if ($LASTEXITCODE -ne 0) { throw "GIT_MAINTENANCE_FAILED: $Operation exit=$LASTEXITCODE" }
    Write-Output "GIT-MAINTENANCE=PASS operation=$Operation"
} catch {
    $primaryError = $_
    throw
} finally {
    foreach ($name in $savedGitEnvironment.Keys) {
        try {
            $value = $savedGitEnvironment[$name]
            if ($null -eq $value) { Remove-Item -LiteralPath ('Env:' + $name) -ErrorAction Stop }
            else { [Environment]::SetEnvironmentVariable([string]$name,[string]$value,'Process') }
        } catch { $cleanupErrors.Add($_.Exception) }
    }
    if ($cleanupErrors.Count -gt 0) {
        if ($null -ne $primaryError) {
            $combinedErrors = [Collections.Generic.List[Exception]]::new()
            $combinedErrors.Add($primaryError.Exception)
            foreach ($cleanupError in $cleanupErrors) { $combinedErrors.Add($cleanupError) }
            throw [AggregateException]::new('GIT_MAINTENANCE_FAILED_WITH_CLEANUP_ERRORS',$combinedErrors)
        }
        throw [AggregateException]::new('GIT_MAINTENANCE_ENVIRONMENT_RESTORE_FAILED',$cleanupErrors)
    }
}
