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
$protectedRoots = @($repoRoot)
$gitMarker = Test-Path -LiteralPath (Join-Path $repoRoot '.git')
if (Get-Command git -CommandType Application -ErrorAction SilentlyContinue) {
    Import-Module (Join-Path $PSScriptRoot 'lib/GitIdentity.psm1') -ErrorAction Stop
    $common = Invoke-CleanGit -RepositoryRoot $repoRoot -Arguments @('rev-parse', '--path-format=absolute', '--git-common-dir')
    if ($common.ExitCode -eq 0) {
        $protectedRoots += $common.StdOut.TrimEnd("`r", "`n")
        $trees = Invoke-CleanGit -RepositoryRoot $repoRoot -Arguments @('worktree', 'list', '--porcelain', '-z')
        if ($trees.ExitCode -ne 0) { throw 'INSTALLER_REPOSITORY_CHECK_FAILED' }
        $registered = @($trees.StdOut.Split([char]0) | Where-Object { $_.StartsWith('worktree ', [StringComparison]::Ordinal) })
        if (!$registered.Count) { throw 'INSTALLER_REPOSITORY_CHECK_FAILED' }
        $protectedRoots += @($registered | ForEach-Object { $_.Substring(9) })
    } elseif ($gitMarker -or $common.StdErr -notmatch '^fatal: not a git repository') {
        throw 'INSTALLER_REPOSITORY_CHECK_FAILED'
    }
} elseif ($gitMarker) {
    throw 'INSTALLER_REPOSITORY_CHECK_FAILED'
}

foreach ($root in $protectedRoots) {
    if (![IO.Path]::IsPathFullyQualified($root)) { throw 'INSTALLER_REPOSITORY_CHECK_FAILED' }
    $normalized = [IO.Path]::TrimEndingDirectorySeparator([IO.Path]::GetFullPath($root))
    $prefix = if ($normalized.EndsWith([IO.Path]::DirectorySeparatorChar)) { $normalized } else { $normalized + [IO.Path]::DirectorySeparatorChar }
    if ($resolvedOut.Equals($normalized, [StringComparison]::OrdinalIgnoreCase) -or
        $resolvedOut.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)) {
        throw 'INSTALLER_OUTDIR_INSIDE_REPO_FORBIDDEN'
    }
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

Import-Module (Join-Path $PSScriptRoot 'lib/TempGuard.psm1') -ErrorAction Stop
$staging = New-DfOwnedTempDirectory -Prefix 'df-desktop-stage'
$stagingDir = $staging.Payload
$operationError = $null
try {
    [void][IO.Directory]::CreateDirectory($resolvedOut)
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

    $desktopPathHelpers = @'
function Get-SafeDesktopPath {
    param([Parameter(Mandatory)][string]$Path)
    if (-not [IO.Path]::IsPathFullyQualified($Path) -or $Path.StartsWith('\\')) {
        throw 'UNSAFE_LOCAL_DESKTOP_PATH'
    }
    $full = [IO.Path]::TrimEndingDirectorySeparator([IO.Path]::GetFullPath($Path))
    $root = [IO.Path]::GetPathRoot($full)
    if ($full -ieq $root -or $full.Substring($root.Length).Contains(':') -or [IO.DriveInfo]::new($root).DriveType -eq [IO.DriveType]::Network) {
        throw 'UNSAFE_LOCAL_DESKTOP_PATH'
    }
    for ($cursor = [IO.DirectoryInfo]::new($full); $null -ne $cursor; $cursor = $cursor.Parent) {
        try {
            $item = Get-Item -LiteralPath $cursor.FullName -Force
        } catch [Management.Automation.ItemNotFoundException] {
            continue
        }
        if (-not $item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            throw 'UNSAFE_DESKTOP_PATH_ANCESTRY'
        }
    }
    return $full
}

function Assert-SeparateDesktopRoots([string]$InstallRoot, [string]$DataDirectory) {
    if ($InstallRoot -ieq $DataDirectory -or
        $DataDirectory.StartsWith($InstallRoot + '\', [StringComparison]::OrdinalIgnoreCase) -or
        $InstallRoot.StartsWith($DataDirectory + '\', [StringComparison]::OrdinalIgnoreCase)) {
        throw 'UNSAFE_NESTED_DATA_ROOT'
    }
}

function Read-DesktopJsonFile([string]$Path) {
    $item = Get-Item -LiteralPath $Path -Force
    if ($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $item.Length -gt 65536) {
        throw 'UNSAFE_DESKTOP_METADATA'
    }
    $data = ConvertFrom-Json -InputObject ([IO.File]::ReadAllText($item.FullName)) -AsHashtable -NoEnumerate
    if ($data -isnot [Collections.IDictionary]) { throw 'UNSAFE_DESKTOP_METADATA' }
    return $data
}

function Read-DesktopInstallation([string]$InstallRoot) {
    $configPath = Join-Path $InstallRoot 'desktop-config.json'
    if (-not (Test-Path -LiteralPath $configPath -PathType Leaf)) { throw 'DESKTOP_INSTALLATION_NOT_OWNED' }
    $config = Read-DesktopJsonFile $configPath
    $fields = @('schemaVersion','dataRoot','product','installDir','installationId','programSha256')
    if (@($config.Keys | Where-Object { $_ -cnotin $fields }).Count -or
        $config['schemaVersion'] -isnot [long] -or $config['schemaVersion'] -ne 1 -or
        $config['dataRoot'] -isnot [string] -or -not $config['dataRoot']) {
        throw 'DESKTOP_INSTALLATION_NOT_OWNED'
    }
    if ($config.Contains('installationId') -or $config.Contains('product') -or $config.Contains('installDir')) {
        if ($config['product'] -isnot [string] -or $config['product'] -cne 'df-studio-desktop' -or
            $config['installDir'] -isnot [string] -or $config['installDir'] -ine $InstallRoot -or
            $config['installationId'] -isnot [string] -or $config['installationId'] -cnotmatch '\A[a-f0-9]{32}\z') {
            throw 'DESKTOP_INSTALLATION_NOT_OWNED'
        }
    } else {
        # Legacy schema 1 identified the installation by its config and shipped files.
        $packagePath = Join-Path $InstallRoot 'package.json'
        if (-not (Test-Path -LiteralPath $packagePath -PathType Leaf) -or
            (Read-DesktopJsonFile $packagePath)['name'] -cne 'df-studio-desktop') {
            throw 'DESKTOP_INSTALLATION_NOT_OWNED'
        }
        foreach ($name in @('main.mjs','df-studio-desktop.cmd')) {
            if (-not (Test-Path -LiteralPath (Join-Path $InstallRoot $name) -PathType Leaf)) {
                throw 'DESKTOP_INSTALLATION_NOT_OWNED'
            }
        }
    }
    return $config
}

$programNames = @('main.mjs','package.json','df-studio-desktop.cmd')

function Get-DesktopDigest([string]$Path) {
    return (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash
}

function Assert-DesktopPayload([string]$InstallRoot, [Collections.IDictionary]$Config) {
    # Older packages carried no hashes. Only a matching distribution can identify their files.
    $hasManifest = $Config.Contains('programSha256')
    if ($hasManifest -and (-not $Config['installationId'] -or
        $Config['programSha256'] -isnot [Collections.IDictionary] -or
        $Config['programSha256'].Count -ne $programNames.Count)) {
        throw 'DESKTOP_PROGRAM_MANIFEST_INVALID'
    }
    foreach ($name in $programNames) {
        $file = Join-Path $InstallRoot $name
        if (-not [IO.File]::Exists($file)) { throw 'DESKTOP_PROGRAM_FILE_CHANGED' }
        $expected = if ($hasManifest) { $Config['programSha256'][$name] } else {
            Get-DesktopDigest (Join-Path $PSScriptRoot $name)
        }
        if ($expected -isnot [string] -or $expected -notmatch '\A[0-9a-f]{64}\z' -or
            (Get-DesktopDigest $file) -ine $expected) {
            throw 'DESKTOP_PROGRAM_FILE_CHANGED'
        }
    }
}

function Get-SafeDesktopProgramFiles([string]$InstallRoot) {
    foreach ($name in @('main.mjs','package.json','df-studio-desktop.cmd','desktop-config.json')) {
        try {
            $item = Get-Item -LiteralPath (Join-Path $InstallRoot $name) -Force
        } catch [Management.Automation.ItemNotFoundException] {
            continue
        }
        if ($item) {
            if ($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
                throw 'UNSAFE_DESKTOP_PROGRAM_FILE'
            }
            $item.FullName
        }
    }
}
'@

    $installPs1 = @'
#Requires -Version 7.6
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$InstallDir,
    [Parameter(Mandatory)][string]$DataRoot
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
# DESKTOP_PATH_HELPERS

$fullInst = Get-SafeDesktopPath $InstallDir
$fullData = Get-SafeDesktopPath $DataRoot
if ($fullData -match '(?i)(?:^|[\\/])(OneDrive|Dropbox|Google Drive|iCloudDrive|YandexDisk)(?:[\\/]|$)') {
    throw 'UNSAFE_CLOUD_SYNC_ROOT'
}
Assert-SeparateDesktopRoots $fullInst $fullData
$previous = $null
$installationId = [guid]::NewGuid().ToString('N')
if ((Test-Path -LiteralPath $fullInst -PathType Container) -and
    (Get-ChildItem -LiteralPath $fullInst -Force | Select-Object -First 1)) {
    $previous = Read-DesktopInstallation $fullInst
    if ($previous['installationId']) { $installationId = $previous['installationId'] }
}
$null = @(Get-SafeDesktopProgramFiles $fullInst)
if ($null -ne $previous) {
    if ((Get-SafeDesktopPath $previous['dataRoot']) -ine $fullData) { throw 'DESKTOP_DATA_ROOT_MISMATCH' }
    Assert-DesktopPayload $fullInst $previous
}

$claimDataRoot = -not (Test-Path -LiteralPath $fullData -PathType Container) -or
    -not (Get-ChildItem -LiteralPath $fullData -Force | Select-Object -First 1)
foreach ($directory in @('config','logs')) {
    $null = Get-SafeDesktopPath (Join-Path $fullData $directory)
}
[void][IO.Directory]::CreateDirectory($fullInst)
[void][IO.Directory]::CreateDirectory($fullData)
if ($claimDataRoot) {
    $marker = @{ schemaVersion=1; product='df-studio-desktop'; dataRoot=$fullData; installationId=$installationId }
    $markerFile = Join-Path $fullData '.df-studio-desktop-data.json'
    $markerHandle = [IO.File]::Open($markerFile, [IO.FileMode]::CreateNew)
    try {
        $bytes = [Text.Encoding]::UTF8.GetBytes(($marker | ConvertTo-Json -Compress) + [char]10)
        $markerHandle.Write($bytes)
    } finally { $markerHandle.Dispose() }
}
[void][IO.Directory]::CreateDirectory((Join-Path $fullData 'config'))
[void][IO.Directory]::CreateDirectory((Join-Path $fullData 'logs'))
# Use a new file, then rename: never truncate another hard link to an existing payload.
function Publish-DesktopFile([string]$Name, [byte[]]$Bytes) {
    $target = Join-Path $fullInst $Name
    $temp = Join-Path $fullInst ('.df-install-' + [guid]::NewGuid().ToString('N'))
    $stream = [IO.File]::Open($temp, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
    try {
        try { $stream.Write($Bytes); $stream.Flush($true) } finally { $stream.Dispose() }
        [IO.File]::Move($temp, $target, ($null -ne $previous))
    } finally {
        if ([IO.File]::Exists($temp)) { [IO.File]::Delete($temp) }
    }
}

$hashes = [ordered]@{}
foreach ($name in $programNames) {
    $bytes = [IO.File]::ReadAllBytes((Join-Path $PSScriptRoot $name))
    $hashes[$name] = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($bytes))
    Publish-DesktopFile $name $bytes
}
$config = [ordered]@{
    schemaVersion=1; product='df-studio-desktop'; installDir=$fullInst
    dataRoot=$fullData; installationId=$installationId; programSha256=$hashes
}
Publish-DesktopFile 'desktop-config.json' ([Text.Encoding]::UTF8.GetBytes(($config | ConvertTo-Json -Depth 4 -Compress) + [char]10))
Write-Output ([pscustomobject][ordered]@{ status='installed'; installDir=$fullInst; dataRoot=$fullData } | ConvertTo-Json -Compress)
'@
    [IO.File]::WriteAllBytes((Join-Path $stagingDir 'install.ps1'), $utf8.GetBytes(($installPs1.Replace('# DESKTOP_PATH_HELPERS', $desktopPathHelpers) -replace "`r`n", "`n")))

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
# DESKTOP_PATH_HELPERS

$fullInst = Get-SafeDesktopPath $InstallDir
if (-not $PurgeData -and -not (Test-Path -LiteralPath $fullInst)) {
    Write-Output ([pscustomobject][ordered]@{
        status='already_uninstalled'; installDir=$fullInst; dataPreserved=$true; installDirPreserved=$false
    } | ConvertTo-Json -Compress)
    return
}
$config = Read-DesktopInstallation $fullInst
$fullData = Get-SafeDesktopPath $config['dataRoot']
Assert-SeparateDesktopRoots $fullInst $fullData
if ($DataRoot -and (Get-SafeDesktopPath $DataRoot) -ine $fullData) {
    throw 'DESKTOP_DATA_ROOT_MISMATCH'
}
$programFiles = @(Get-SafeDesktopProgramFiles $fullInst)
Assert-DesktopPayload $fullInst $config
if ($PurgeData) {
    if (-not $DataRoot -or -not $config['installationId']) { throw 'DESKTOP_DATA_PURGE_REQUIRES_OWNERSHIP' }
    if (Test-Path -LiteralPath $fullData -PathType Container) {
        $markerPath = Join-Path $fullData '.df-studio-desktop-data.json'
        if (-not (Test-Path -LiteralPath $markerPath -PathType Leaf)) { throw 'DESKTOP_DATA_PURGE_REQUIRES_OWNERSHIP' }
        $marker = Read-DesktopJsonFile $markerPath
        if ($marker.Count -ne 4 -or $marker['schemaVersion'] -isnot [long] -or $marker['schemaVersion'] -ne 1 -or
            $marker['product'] -isnot [string] -or $marker['product'] -cne 'df-studio-desktop' -or
            $marker['installationId'] -isnot [string] -or $marker['dataRoot'] -isnot [string] -or
            $marker['installationId'] -cne $config['installationId'] -or $marker['dataRoot'] -ine $fullData) {
            throw 'DESKTOP_DATA_PURGE_REQUIRES_OWNERSHIP'
        }
        # An ownership marker applies to the reserved SQLite files, never to a whole tree.
        # Inspect every entry before deleting anything. Never follow or recurse into a directory.
        $dataFiles = @('runtime.sqlite','runtime.sqlite-wal','runtime.sqlite-shm','runtime.sqlite-journal')
        $directories = @('config','logs')
        $entries = @(Get-ChildItem -LiteralPath $fullData -Force -ErrorAction Stop)
        foreach ($entry in $entries) {
            if ($entry.Attributes -band [IO.FileAttributes]::ReparsePoint) {
                throw 'DESKTOP_DATA_PURGE_UNSAFE_REPARSE_POINT'
            }
            if ($entry.FullName -ieq $markerPath) { continue }
            if ($entry.PSIsContainer) {
                if ($entry.Name -cnotin $directories -or
                    (Get-ChildItem -LiteralPath $entry.FullName -Force -ErrorAction Stop | Select-Object -First 1)) {
                    throw 'DESKTOP_DATA_PURGE_UNOWNED_CONTENT'
                }
            } elseif ($entry.Name -cnotin $dataFiles) {
                throw 'DESKTOP_DATA_PURGE_UNOWNED_CONTENT'
            }
        }
        foreach ($entry in $entries) {
            if ($entry.PSIsContainer) { [IO.Directory]::Delete($entry.FullName, $false) }
        }
        foreach ($entry in $entries) {
            if (-not $entry.PSIsContainer -and $entry.Name -cin $dataFiles) {
                [IO.File]::Delete($entry.FullName)
            }
        }
        [IO.File]::Delete($markerPath)
        [IO.Directory]::Delete($fullData, $false)
    } else {
        throw 'DESKTOP_DATA_PURGE_REQUIRES_OWNERSHIP'
    }
}
foreach ($file in $programFiles) {
    [IO.File]::Delete($file)
}
if (-not (Get-ChildItem -LiteralPath $fullInst -Force | Select-Object -First 1)) {
    [IO.Directory]::Delete($fullInst, $false)
}
Write-Output ([pscustomobject][ordered]@{
    status='uninstalled'; installDir=$fullInst; dataPreserved=(-not $PurgeData)
    installDirPreserved=(Test-Path -LiteralPath $fullInst)
} | ConvertTo-Json -Compress)
'@
    [IO.File]::WriteAllBytes((Join-Path $stagingDir 'uninstall.ps1'), $utf8.GetBytes(($uninstallPs1.Replace('# DESKTOP_PATH_HELPERS', $desktopPathHelpers) -replace "`r`n", "`n")))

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

} catch {
    $operationError = $_
    throw
} finally {
    Remove-DfOwnedTempDirectory -Directory $staging -PrimaryError $operationError
}

if ($Json) {
    [pscustomobject]$manifest | ConvertTo-Json -Depth 6
} else {
    Write-Output "Built Desktop Package: $($pkgZip) (sha256=$zipSha)"
}
