#Requires -Version 7.0
param([Parameter(Mandatory)][ValidateSet('minimum','target')][string]$Profile)
$ErrorActionPreference = 'Stop'
$pins = @{
    '22.13.0' = 'b0feb09ebf41328628e7383f7a092fb7342ce1e05c867a90cf8f1379205a8429'
    '24.24.0' = '97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc'
}
$version = if ($Profile -eq 'minimum') {
    (Get-Content "$PSScriptRoot/../../config/runtime-support.json" -Raw | ConvertFrom-Json).node.minimumVersion
} else {
    (Get-Content "$PSScriptRoot/../../.node-version" -Raw).Trim()
}
if ($version -isnot [string] -or !$pins.ContainsKey($version)) { throw 'Missing Windows Node pin' }
$dir = Join-Path $env:RUNNER_TEMP ([guid]::NewGuid().ToString('N'))
$null = New-Item -ItemType Directory -Path $dir
$name = "node-v$version-win-x64"
$zip = Join-Path $dir "$name.zip"
# Reuse the bounded downloader and its pre-publication SHA-256 check.
& "$PSScriptRoot/download-ci-powershell.ps1" -Uri "https://nodejs.org/dist/v$version/$name.zip" -Destination $zip -Sha256 $pins[$version]
Expand-Archive -LiteralPath $zip -DestinationPath $dir
$bin = Join-Path $dir $name
$actual = & "$bin/node.exe" --version
if ($LASTEXITCODE -ne 0 -or $actual -cne "v$version") { throw 'Unexpected Node version' }
$bin >> $env:GITHUB_PATH
