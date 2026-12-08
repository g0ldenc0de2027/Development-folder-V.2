#Requires -Version 7.6
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$OutDir,
    [string]$Version = '1.0.0-v3.22',
    [switch]$BuildExe,
    [switch]$Json
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem

$utf8 = [System.Text.UTF8Encoding]::new($false, $true)
if ($Version -notmatch '\A[A-Za-z0-9._-]+\z' -or $Version.Contains('..')) {
    throw 'INSTALLER_INVALID_VERSION'
}

$repoRoot = (Resolve-Path -LiteralPath (Split-Path -Parent $PSScriptRoot)).Path
$resolvedOut = [IO.Path]::GetFullPath($OutDir)
$parentAdminRoot = (Resolve-Path -LiteralPath (Split-Path -Parent (Split-Path -Parent $repoRoot))).Path

if ($resolvedOut.StartsWith('\\') -or $resolvedOut -match '^\\\\\?\\') {
    throw 'INSTALLER_UNC_OUTDIR_FORBIDDEN'
}
$driveRoot = [IO.Path]::GetPathRoot($resolvedOut)
if (-not [string]::IsNullOrWhiteSpace($driveRoot)) {
    $drv = [IO.DriveInfo]::new($driveRoot)
    if ($drv.DriveType -eq [IO.DriveType]::Network) {
        throw 'INSTALLER_NETWORK_DRIVE_FORBIDDEN'
    }
}
# Reject reparse points along OutDir ancestry so junctions cannot redirect output into the Git repository
$walk = $resolvedOut
while (-not [string]::IsNullOrWhiteSpace($walk) -and $walk -ne $driveRoot) {
    if (Test-Path -LiteralPath $walk) {
        $item = Get-Item -LiteralPath $walk -Force
        if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
            throw 'INSTALLER_REPARSE_OUTDIR_FORBIDDEN'
        }
    }
    $walk = Split-Path -Parent $walk
}
if ($resolvedOut.StartsWith($repoRoot, [StringComparison]::OrdinalIgnoreCase) -or
    $resolvedOut.StartsWith($parentAdminRoot, [StringComparison]::OrdinalIgnoreCase)) {
    throw 'INSTALLER_OUTDIR_INSIDE_REPO_FORBIDDEN'
}

function Get-FileSha256Lower {
    param([Parameter(Mandatory)][string]$Path)
    $stream = [IO.File]::OpenRead($Path)
    try {
        $sha = [Security.Cryptography.SHA256]::Create()
        try {
            return ([BitConverter]::ToString($sha.ComputeHash($stream))).Replace('-', '').ToLowerInvariant()
        } finally {
            $sha.Dispose()
        }
    } finally {
        $stream.Dispose()
    }
}

$stagingDir = Join-Path ([IO.Path]::GetTempPath()) ("df-desktop-stage-" + [guid]::NewGuid().ToString('N').Substring(0, 8))
[void][IO.Directory]::CreateDirectory($stagingDir)
[void][IO.Directory]::CreateDirectory($resolvedOut)

try {
    $desktopSrc = Join-Path $repoRoot 'desktop'
    if (-not (Test-Path -LiteralPath (Join-Path $desktopSrc 'src/main.mjs') -PathType Leaf)) {
        throw 'DESKTOP_MAIN_MISSING'
    }

    Copy-Item -LiteralPath (Join-Path $desktopSrc 'package.json') -Destination (Join-Path $stagingDir 'package.json') -Force
    Copy-Item -LiteralPath (Join-Path $desktopSrc 'src/main.mjs') -Destination (Join-Path $stagingDir 'main.mjs') -Force

    $cmdLauncher = @'
@echo off
setlocal
set "APP_DIR=%~dp0"
set "CFG_DATA="
if exist "%APP_DIR%desktop-config.json" (
  for /f "usebackq delims=" %%i in (`node -e "const fs=require('fs');const c=JSON.parse(fs.readFileSync(process.argv[1],'utf8'));console.log(c.dataRoot||'');" "%APP_DIR%desktop-config.json"`) do set "CFG_DATA=%%i"
)
if not "%CFG_DATA%"=="" set "DF_DATA_ROOT=%CFG_DATA%"
if "%DF_DATA_ROOT%"=="" set "DF_DATA_ROOT=%LOCALAPPDATA%\DF-Studio-Desktop"
node "%APP_DIR%main.mjs" "%DF_DATA_ROOT%"
'@
    [IO.File]::WriteAllBytes((Join-Path $stagingDir 'df-studio-desktop.cmd'), $utf8.GetBytes(($cmdLauncher -replace "`r`n", "`n")))

    $installPs1 = @'
#Requires -Version 7.6
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$InstallDir,
    [Parameter(Mandatory)][string]$DataRoot
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$fullInst = [IO.Path]::GetFullPath($InstallDir)
$fullData = [IO.Path]::GetFullPath($DataRoot)
if ($fullInst.StartsWith('\\') -or $fullData.StartsWith('\\')) { throw 'UNSAFE_UNC_PATH' }
if ($fullData -match '(?i)(?:^|[\\/])(OneDrive|Dropbox|Google Drive|iCloudDrive|YandexDisk)(?:[\\/]|$)') {
    throw 'UNSAFE_CLOUD_SYNC_ROOT'
}
$instPrefix = $fullInst.TrimEnd('\', '/') + '\'
if ($fullData.Equals($fullInst, [StringComparison]::OrdinalIgnoreCase) -or $fullData.StartsWith($instPrefix, [StringComparison]::OrdinalIgnoreCase)) {
    throw 'UNSAFE_NESTED_DATA_ROOT'
}
[void][IO.Directory]::CreateDirectory($fullInst)
[void][IO.Directory]::CreateDirectory($fullData)
[void][IO.Directory]::CreateDirectory((Join-Path $fullData 'config'))
[void][IO.Directory]::CreateDirectory((Join-Path $fullData 'logs'))
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'package.json') -Destination (Join-Path $fullInst 'package.json') -Force
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'main.mjs') -Destination (Join-Path $fullInst 'main.mjs') -Force
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'df-studio-desktop.cmd') -Destination (Join-Path $fullInst 'df-studio-desktop.cmd') -Force
$cfgText = ([ordered]@{ schemaVersion = 1; dataRoot = $fullData } | ConvertTo-Json -Compress) + "`n"
[IO.File]::WriteAllText((Join-Path $fullInst 'desktop-config.json'), $cfgText, [System.Text.UTF8Encoding]::new($false))
Write-Output ([pscustomobject][ordered]@{ status='installed'; installDir=$fullInst; dataRoot=$fullData } | ConvertTo-Json -Compress)
'@
    [IO.File]::WriteAllBytes((Join-Path $stagingDir 'install.ps1'), $utf8.GetBytes(($installPs1 -replace "`r`n", "`n")))

    $uninstallPs1 = @'
#Requires -Version 7.6
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$InstallDir,
    [switch]$PurgeData,
    [string]$DataRoot = ''
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$fullInst = [IO.Path]::GetFullPath($InstallDir)
if (-not [string]::IsNullOrWhiteSpace($DataRoot)) {
    $fullData = [IO.Path]::GetFullPath($DataRoot)
    $instPrefix = $fullInst.TrimEnd('\', '/') + '\'
    if (-not $PurgeData -and ($fullData.Equals($fullInst, [StringComparison]::OrdinalIgnoreCase) -or $fullData.StartsWith($instPrefix, [StringComparison]::OrdinalIgnoreCase))) {
        throw 'UNINSTALL_REFUSES_TO_DELETE_NESTED_DATA_ROOT'
    }
}
if (Test-Path -LiteralPath $fullInst) {
    Remove-Item -LiteralPath $fullInst -Recurse -Force
}
if ($PurgeData -and -not [string]::IsNullOrWhiteSpace($DataRoot) -and (Test-Path -LiteralPath $DataRoot)) {
    Remove-Item -LiteralPath $DataRoot -Recurse -Force
}
Write-Output ([pscustomobject][ordered]@{ status='uninstalled'; installDir=$fullInst; dataPreserved=(-not $PurgeData) } | ConvertTo-Json -Compress)
'@
    [IO.File]::WriteAllBytes((Join-Path $stagingDir 'uninstall.ps1'), $utf8.GetBytes(($uninstallPs1 -replace "`r`n", "`n")))

    $pkgZip = Join-Path $resolvedOut ("df-studio-desktop-" + $Version + "-win-x64.zip")
    if (Test-Path -LiteralPath $pkgZip) { Remove-Item -LiteralPath $pkgZip -Force }

    $fixedTime = [DateTimeOffset]::new(2026, 1, 1, 0, 0, 0, [TimeSpan]::Zero)
    $relFiles = @(Get-ChildItem -LiteralPath $stagingDir -Recurse -File | ForEach-Object {
        $_.FullName.Substring($stagingDir.Length).TrimStart('\', '/').Replace('\', '/')
    } | Sort-Object -CaseSensitive)

    $zipStream = [IO.File]::Open($pkgZip, [IO.FileMode]::Create, [IO.FileAccess]::Write)
    try {
        $archive = [IO.Compression.ZipArchive]::new($zipStream, [IO.Compression.ZipArchiveMode]::Create, $false, $utf8)
        try {
            foreach ($rel in $relFiles) {
                $full = Join-Path $stagingDir ($rel -replace '/', [IO.Path]::DirectorySeparatorChar)
                $entry = $archive.CreateEntry($rel, [IO.Compression.CompressionLevel]::Optimal)
                $entry.LastWriteTime = $fixedTime
                $inFs = [IO.File]::OpenRead($full)
                try {
                    $outSt = $entry.Open()
                    try { $inFs.CopyTo($outSt) } finally { $outSt.Dispose() }
                } finally { $inFs.Dispose() }
            }
        } finally {
            $archive.Dispose()
        }
    } finally {
        $zipStream.Dispose()
    }

    $zipSha = Get-FileSha256Lower -Path $pkgZip
    $exeOut = $null
    $exeSha = $null
    if ($BuildExe) {
        $iexpress = Get-Command iexpress.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($null -eq $iexpress) { throw 'IEXPRESS_EXE_NOT_FOUND' }
        $exePath = Join-Path $resolvedOut ("df-studio-desktop-" + $Version + "-setup.exe")
        if (Test-Path -LiteralPath $exePath) { Remove-Item -LiteralPath $exePath -Force }
        $sedPath = Join-Path $stagingDir 'installer.sed'
        $sedLines = @(
            '[Version]',
            'Class=IEXPRESS',
            'SEDVersion=3',
            '[Options]',
            'PackagePurpose=InstallApp',
            'ShowInstallProgramWindow=0',
            'HideExtractAnimation=1',
            'UseLongFileName=1',
            'InsideCompressed=0',
            'CAB_FixedSize=0',
            'CAB_ResvCodeSigning=0',
            'RebootMode=N',
            'InstallPrompt=',
            'DisplayLicense=',
            'FinishMessage=',
            "TargetName=$exePath",
            'FriendlyName=DF Studio Desktop',
            'AppLaunched=cmd /c df-studio-desktop.cmd',
            'PostInstallCmd=<None>',
            'AdminQuietInstCmd=',
            'UserQuietInstCmd=',
            'SourceFiles=SourceFiles',
            '[SourceFiles]',
            "SourceFiles0=$stagingDir",
            '[SourceFiles0]',
            'package.json=',
            'main.mjs=',
            'df-studio-desktop.cmd=',
            'install.ps1=',
            'uninstall.ps1='
        )
        [IO.File]::WriteAllText($sedPath, ($sedLines -join "`r`n") + "`r`n", [Text.Encoding]::ASCII)
        & $iexpress.Source /N /Q $sedPath | Out-Null
        if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $exePath -PathType Leaf)) {
            throw "IEXPRESS_BUILD_FAILED:$LASTEXITCODE"
        }
        $exeOut = [IO.Path]::GetFileName($exePath)
        $exeSha = Get-FileSha256Lower -Path $exePath
    }

    $sums = @("$zipSha *$([IO.Path]::GetFileName($pkgZip))")
    if ($exeOut -and $exeSha) { $sums += "$exeSha *$exeOut" }
    [IO.File]::WriteAllBytes((Join-Path $resolvedOut 'SHA256SUMS.txt'), $utf8.GetBytes(($sums -join "`n") + "`n"))

    $artifactsList = @([ordered]@{ path = [IO.Path]::GetFileName($pkgZip); sha256 = $zipSha; type = 'portable_zip' })
    if ($exeOut -and $exeSha) {
        $artifactsList += [ordered]@{ path = $exeOut; sha256 = $exeSha; type = 'windows_exe_setup' }
    }
    $manifest = [ordered]@{
        schemaVersion = 1
        version       = $Version
        runtimeModel  = '3-runtime-boundary-node-shell'
        zeroRepoExe   = $true
        artifacts     = $artifactsList
    }
    [IO.File]::WriteAllBytes((Join-Path $resolvedOut 'installer-manifest.json'), $utf8.GetBytes((($manifest | ConvertTo-Json -Depth 5) -replace "`r`n", "`n") + "`n"))

    if ($Json) {
        [pscustomobject]$manifest | ConvertTo-Json -Depth 6
    } else {
        Write-Output "Built Desktop Package: $($pkgZip) (sha256=$zipSha)"
    }
} finally {
    Remove-Item -LiteralPath $stagingDir -Recurse -Force -ErrorAction SilentlyContinue
}
