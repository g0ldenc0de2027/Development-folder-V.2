#Requires -Version 7.6
param([Parameter(Mandatory)][string]$LaunchData)

$ErrorActionPreference = 'Stop'
if (!$IsWindows -or [Runtime.InteropServices.RuntimeInformation]::ProcessArchitecture -ne 'X64' -or
    $PSVersionTable.PSVersion.Major -ne 7 -or $PSVersionTable.PSVersion.Minor -ne 6 -or
    $PSVersionTable.PSVersion.Patch -lt 10) {
    throw 'OPERATOR_REQUIRES_WINDOWS_X64_AND_POWERSHELL_7_6_LTS'
}

$spec = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($LaunchData)) | ConvertFrom-Json
$runner = Join-Path $PSHOME 'pwsh.exe'
Add-Type -LiteralPath (Join-Path $PSScriptRoot 'WindowsOwnedJob.cs')
$env:PYTHONDONTWRITEBYTECODE = '1'
$arguments = @('-NoLogo', '-NoProfile', '-NonInteractive', '-File', [string]$spec.scriptPath) + @($spec.args)
exit [WindowsOwnedJob]::Run($runner, [string[]]$arguments, [string]$spec.cwd)
