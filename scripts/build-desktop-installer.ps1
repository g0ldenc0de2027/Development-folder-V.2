#Requires -Version 7.6
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$OutDir,
    [string]$Version = '1.0.0-v3.28',
    [string]$UiBundlePath = '',
    [switch]$RebuildUi,
    [switch]$RequireUiBundle,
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
    [void][IO.Directory]::CreateDirectory((Join-Path $stagingDir 'src'))
    $desktopMainPath = Join-Path $desktopSrc 'src/main.mjs'
    $stagedMainPath = Join-Path $stagingDir 'src/main.mjs'
    $kbRuntimePath = Join-Path $desktopSrc 'src/kb-runtime.mjs'
    $ccKbModulePath = Join-Path $repoRoot 'control-center/src/modules/knowledge-base.mjs'
    $esbuildMainPath = Join-Path $repoRoot 'control-center/node_modules/esbuild/lib/main.js'
    if ([IO.File]::Exists($kbRuntimePath) -and [IO.File]::Exists($ccKbModulePath)) {
        if (-not [IO.File]::Exists($esbuildMainPath)) {
            throw 'INSTALLER_ESBUILD_MISSING'
        } else {
            $bundleScript = "import fs from 'node:fs'; import { pathToFileURL } from 'node:url'; const { buildSync } = await import(pathToFileURL(process.argv[1]).href); const res = buildSync({ entryPoints: [process.argv[2]], bundle: true, write: false, platform: 'node', format: 'esm', target: 'node22', legalComments: 'none', banner: { js: '// Bundled DF Studio Desktop Runtime' } }); if (!res.outputFiles?.length) throw new Error('ESBUILD_EMPTY_OUTPUT'); fs.writeFileSync(process.argv[3], res.outputFiles[0].contents);"
            $prevNodeOut = & node --input-type=module -e $bundleScript $esbuildMainPath $desktopMainPath $stagedMainPath 2>&1
            if ($LASTEXITCODE -ne 0 -or -not [IO.File]::Exists($stagedMainPath)) {
                throw ("INSTALLER_DESKTOP_BUNDLE_FAILED:$LASTEXITCODE " + (($prevNodeOut | Out-String).Trim()))
            }
            $chkOut = & node --check $stagedMainPath 2>&1
            if ($LASTEXITCODE -ne 0) {
                throw ("INSTALLER_DESKTOP_BUNDLE_SYNTAX_FAILED:$LASTEXITCODE " + (($chkOut | Out-String).Trim()))
            }
        }
    } else {
        Copy-Item -LiteralPath $desktopMainPath -Destination $stagedMainPath -Force
    }
    $resolvedUiBundle = if (-not [string]::IsNullOrWhiteSpace($UiBundlePath)) {
        if (-not (Test-Path -LiteralPath $UiBundlePath -PathType Leaf)) { throw 'DESKTOP_UI_BUNDLE_MISSING' }
        $UiBundlePath
    } else {
        $defaultUiBundle = Join-Path $repoRoot 'control-center/dist/app.html'
        $ccRoot = Join-Path $repoRoot 'control-center'
        $ccUiDir = Join-Path $ccRoot 'src/ui'
        $ccDesignSystemDir = Join-Path $ccRoot 'design-system'
        $ccBuildUiScript = Join-Path $ccRoot 'scripts/build-ui.mjs'
        $ccNodeModules = Join-Path $ccRoot 'node_modules'
        $needsUiBuild = $RebuildUi.IsPresent -or (-not (Test-Path -LiteralPath $defaultUiBundle -PathType Leaf))
        if (-not $needsUiBuild) {
            $bundleMtime = (Get-Item -LiteralPath $defaultUiBundle).LastWriteTimeUtc
            $watchedUiInputs = [Collections.Generic.List[object]]::new()
            if (Test-Path -LiteralPath $ccUiDir -PathType Container) {
                foreach ($item in @(Get-ChildItem -LiteralPath $ccUiDir -Recurse -File -ErrorAction SilentlyContinue)) {
                    $watchedUiInputs.Add($item)
                }
            }
            if (Test-Path -LiteralPath $ccDesignSystemDir -PathType Container) {
                foreach ($item in @(Get-ChildItem -LiteralPath $ccDesignSystemDir -Recurse -File -ErrorAction SilentlyContinue | Where-Object { $_.FullName -notmatch '[\\/]design-system[\\/]dist[\\/]' })) {
                    $watchedUiInputs.Add($item)
                }
            }
            if (Test-Path -LiteralPath $ccBuildUiScript -PathType Leaf) {
                $buildUiItem = Get-Item -LiteralPath $ccBuildUiScript -ErrorAction SilentlyContinue
                if ($null -ne $buildUiItem) { $watchedUiInputs.Add($buildUiItem) }
            }
            $newerUi = $watchedUiInputs | Where-Object { $_.LastWriteTimeUtc -gt $bundleMtime } | Select-Object -First 1
            if ($null -ne $newerUi) { $needsUiBuild = $true }
        }
        if ($needsUiBuild) {
            if (-not (Test-Path -LiteralPath $ccNodeModules -PathType Container) -or -not (Get-Command npm -CommandType Application -ErrorAction SilentlyContinue)) {
                if ($RebuildUi.IsPresent) { throw 'INSTALLER_UI_REBUILD_PREREQS_MISSING' }
            } else {
            $prevNpmPy = $env:npm_config_python
            Remove-Item Env:npm_config_python -ErrorAction SilentlyContinue
            try {
                if ($Json) {
                    & npm --prefix $ccRoot run ds:generate 2>&1 | ForEach-Object { [Console]::Error.WriteLine($_) }
                    if ($LASTEXITCODE -ne 0) { throw "INSTALLER_DS_GENERATE_FAILED:$LASTEXITCODE" }
                    & npm --prefix $ccRoot run build 2>&1 | ForEach-Object { [Console]::Error.WriteLine($_) }
                    if ($LASTEXITCODE -ne 0) { throw "INSTALLER_UI_BUILD_FAILED:$LASTEXITCODE" }
                } else {
                    & npm --prefix $ccRoot run ds:generate | Out-Host
                    if ($LASTEXITCODE -ne 0) { throw "INSTALLER_DS_GENERATE_FAILED:$LASTEXITCODE" }
                    & npm --prefix $ccRoot run build | Out-Host
                    if ($LASTEXITCODE -ne 0) { throw "INSTALLER_UI_BUILD_FAILED:$LASTEXITCODE" }
                }
            } finally {
                if ($null -ne $prevNpmPy) { $env:npm_config_python = $prevNpmPy }
            }
            }
        }
        if (Test-Path -LiteralPath $defaultUiBundle -PathType Leaf) { $defaultUiBundle } else { '' }
    }
    $uiBundled = -not [string]::IsNullOrWhiteSpace($resolvedUiBundle)
    if ($RequireUiBundle -and -not $uiBundled) {
        throw 'INSTALLER_UI_BUNDLE_REQUIRED'
    }
    $edition = if ($uiBundled) { 'full-with-ui' } else { 'shell-only' }
    if ($uiBundled) {
        [void][IO.Directory]::CreateDirectory((Join-Path $stagingDir 'ui'))
        Copy-Item -LiteralPath $resolvedUiBundle -Destination (Join-Path $stagingDir 'ui/app.html') -Force
        $resolvedTwBundle = if (-not [string]::IsNullOrWhiteSpace($UiBundlePath)) {
            Join-Path (Split-Path -Parent $resolvedUiBundle) 'token-watch.html'
        } else {
            Join-Path $repoRoot 'control-center/dist/token-watch.html'
        }
        if ([IO.File]::Exists($resolvedTwBundle)) {
            Copy-Item -LiteralPath $resolvedTwBundle -Destination (Join-Path $stagingDir 'ui/token-watch.html') -Force
        }
    }

    $cmdLauncher = @'
@echo off
chcp 65001 >nul
setlocal
set "APP_DIR=%~dp0"
set "CFG_DATA="
if exist "%APP_DIR%desktop-config.json" (
  for /f "usebackq delims=" %%i in (`node -e "const fs=require('fs');const c=JSON.parse(fs.readFileSync(process.argv[1],'utf8'));console.log(c.dataRoot||'');" "%APP_DIR%desktop-config.json"`) do set "CFG_DATA=%%i"
)
if not "%CFG_DATA%"=="" set "DF_DATA_ROOT=%CFG_DATA%"
if "%DF_DATA_ROOT%"=="" set "DF_DATA_ROOT=%LOCALAPPDATA%\DF-Studio-Desktop"
if exist "%APP_DIR%ui\app.html" set "DF_DESKTOP_UI_BUNDLE=%APP_DIR%ui\app.html"
if exist "%APP_DIR%ui\token-watch.html" set "DF_DESKTOP_TOKEN_WATCH_BUNDLE=%APP_DIR%ui\token-watch.html"
if "%DF_DESKTOP_NO_BROWSER%"=="1" (
  node "%APP_DIR%src\main.mjs" "%DF_DATA_ROOT%"
  exit /b %ERRORLEVEL%
)
where pwsh.exe >nul 2>nul
if errorlevel 1 (
  node "%APP_DIR%src\main.mjs" "%DF_DATA_ROOT%"
  exit /b %ERRORLEVEL%
)
set "DF_APP_MAIN=%APP_DIR%src\main.mjs"
pwsh.exe -NoLogo -NoProfile -Command "$ErrorActionPreference='Continue'; $opened=$false; $edgeCandidates=@((Join-Path ${env:ProgramFiles(x86)} 'Microsoft\Edge\Application\msedge.exe'),(Join-Path $env:ProgramFiles 'Microsoft\Edge\Application\msedge.exe'),(Join-Path $env:ProgramFiles 'Google\Chrome\Application\chrome.exe')); & node $env:DF_APP_MAIN $env:DF_DATA_ROOT 2>&1 | ForEach-Object { $line=[string]$_; Write-Host $line; if (-not $opened -and $line -match '^Desktop launch URL:\s+(http://127\.0\.0\.1:\d+/auth/launch\?code=\S+)$') { $url=$Matches[1]; $opened=$true; $browser=$edgeCandidates | Where-Object { $_ -and (Test-Path -LiteralPath $_) } | Select-Object -First 1; if ($browser) { Start-Process -FilePath $browser -ArgumentList ('--app=' + $url) } else { Start-Process -FilePath $url } } }; exit $LASTEXITCODE"
exit /b %ERRORLEVEL%
'@
    [IO.File]::WriteAllBytes((Join-Path $stagingDir 'df-studio-desktop.cmd'), $utf8.GetBytes((($cmdLauncher -replace "`r`n", "`n") -replace "`n", "`r`n")))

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

function Invoke-WithDesktopInstallMutex([string]$InstallRoot, [scriptblock]$ScriptBlock) {
    $t = 30000; if ($env:DF_DESKTOP_INSTALL_MUTEX_TIMEOUT_MS -match '\A\d+\z') { $t = [Math]::Max(100, [int]$env:DF_DESKTOP_INSTALL_MUTEX_TIMEOUT_MS) }
    $h = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([Text.Encoding]::UTF8.GetBytes($InstallRoot.ToLowerInvariant()))).Substring(0, 24)
    $m = [Threading.Mutex]::new($false, "Local\DFStudioDesktopInstall_$h")
    $acq = $false
    try {
        try { $acq = $m.WaitOne($t) } catch [Threading.AbandonedMutexException] { $acq = $true }
        if (-not $acq) { throw 'DESKTOP_INSTALL_MUTEX_TIMEOUT' }
        & $ScriptBlock
    } finally {
        if ($acq) { try { $m.ReleaseMutex() } catch {} }
        $m.Dispose()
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
        foreach ($name in @('src/main.mjs','df-studio-desktop.cmd')) {
            if (-not (Test-Path -LiteralPath (Join-Path $InstallRoot $name) -PathType Leaf)) {
                throw 'DESKTOP_INSTALLATION_NOT_OWNED'
            }
        }
    }
    return $config
}

$managedProgramAllowlist = @('src/main.mjs','package.json','df-studio-desktop.cmd','ui/app.html','ui/token-watch.html')
$programNames = [Collections.Generic.List[string]]::new()
$programNames.AddRange([string[]]@('src/main.mjs','package.json','df-studio-desktop.cmd'))
if ([IO.File]::Exists((Join-Path $PSScriptRoot 'ui/app.html'))) {
    $programNames.Add('ui/app.html')
}
if ([IO.File]::Exists((Join-Path $PSScriptRoot 'ui/token-watch.html'))) {
    $programNames.Add('ui/token-watch.html')
}

function Get-DesktopDigest([string]$Path) {
    return (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash
}

function Assert-DesktopPayload([string]$InstallRoot, [Collections.IDictionary]$Config, [string[]]$ManagedInventory = $null) {
    # Older packages carried no hashes. Only a matching distribution can identify their files.
    $hasManifest = $Config.Contains('programSha256')
    $names = [Collections.Generic.List[string]]::new()
    if ($hasManifest) {
        if (-not $Config['installationId'] -or
            $Config['programSha256'] -isnot [Collections.IDictionary] -or
            $Config['programSha256'].Count -lt 1) {
            throw 'DESKTOP_PROGRAM_MANIFEST_INVALID'
        }
        foreach ($name in @($Config['programSha256'].Keys)) {
            if ($name -isnot [string] -or $name -cnotin $managedProgramAllowlist -or $names.Contains($name)) {
                throw 'DESKTOP_PROGRAM_MANIFEST_INVALID'
            }
            $names.Add($name)
        }
        foreach ($required in @('src/main.mjs','package.json','df-studio-desktop.cmd')) {
            if (-not $names.Contains($required)) { throw 'DESKTOP_PROGRAM_MANIFEST_INVALID' }
        }
        if ($null -ne $ManagedInventory) {
            $expectedNames = @($ManagedInventory)
            if ($expectedNames.Count -ne $names.Count) { throw 'DESKTOP_PROGRAM_MANIFEST_INVALID' }
            foreach ($name in $expectedNames) {
                if (-not $names.Contains($name)) { throw 'DESKTOP_PROGRAM_MANIFEST_INVALID' }
            }
        }
    } else {
        $inventory = if ($null -ne $ManagedInventory) { @($ManagedInventory) } else { @($programNames) }
        foreach ($name in @($inventory)) { $names.Add([string]$name) }
    }
    foreach ($name in $names) {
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
    foreach ($subDir in @('src','ui','.versions')) {
        $sdPath = Join-Path $InstallRoot $subDir
        if (Test-Path -LiteralPath $sdPath) {
            $sdItem = Get-Item -LiteralPath $sdPath -Force
            if (-not $sdItem.PSIsContainer -or ($sdItem.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
                throw 'UNSAFE_DESKTOP_PROGRAM_FILE'
            }
        }
    }
    foreach ($name in @('src/main.mjs','ui/app.html','ui/token-watch.html','main.mjs','package.json','df-studio-desktop.cmd','desktop-config.json','.df-install-journal.json')) {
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

function Write-DesktopAtomicFile([string]$Target, [byte[]]$Bytes, [bool]$AllowOverwrite) {
    $targetParent = Split-Path -Parent $Target
    if (-not [IO.Directory]::Exists($targetParent)) { [void][IO.Directory]::CreateDirectory($targetParent) }
    $temp = Join-Path $targetParent ('.df-install-' + [guid]::NewGuid().ToString('N'))
    $stream = [IO.File]::Open($temp, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
    try {
        try { $stream.Write($Bytes); $stream.Flush($true) } finally { $stream.Dispose() }
        [IO.File]::Move($temp, $Target, $AllowOverwrite)
    } finally {
        if ([IO.File]::Exists($temp)) { [IO.File]::Delete($temp) }
    }
}

function Clear-DesktopTempFiles([string]$InstallRoot) {
    foreach ($relDir in @('', 'src', 'ui', '.versions')) {
        $dir = if ($relDir) { Join-Path $InstallRoot $relDir } else { $InstallRoot }
        if (-not [IO.Directory]::Exists($dir)) { continue }
        foreach ($f in @(Get-ChildItem -LiteralPath $dir -Force -File -Filter '.df-install-*' -ErrorAction SilentlyContinue)) {
            if ($f.Attributes -band [IO.FileAttributes]::ReparsePoint) { continue }
            try { [IO.File]::Delete($f.FullName) } catch {}
        }
    }
}

function Test-DesktopSafeManagedParent([string]$InstallRoot, [string]$Name) {
    $segments = @($Name -split '/')
    $cursor = $InstallRoot
    for ($i = 0; $i -lt $segments.Count - 1; $i++) {
        $cursor = Join-Path $cursor $segments[$i]
        if (-not [IO.Directory]::Exists($cursor)) {
            if ([IO.File]::Exists($cursor)) { return $false }
            continue
        }
        $item = Get-Item -LiteralPath $cursor -Force
        if (-not $item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) { return $false }
    }
    return $true
}

function Remove-DesktopVersionSlot([string]$SlotDir) {
    if (-not [IO.Directory]::Exists($SlotDir)) { return }
    $slotItem = Get-Item -LiteralPath $SlotDir -Force
    if (-not $slotItem.PSIsContainer -or ($slotItem.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw 'UNSAFE_DESKTOP_PROGRAM_FILE'
    }
    foreach ($name in @('src/main.mjs','ui/app.html','ui/token-watch.html','package.json','df-studio-desktop.cmd','desktop-config.json')) {
        $p = Join-Path $SlotDir $name
        if ([IO.File]::Exists($p)) {
            $fi = Get-Item -LiteralPath $p -Force
            if ($fi.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'UNSAFE_DESKTOP_PROGRAM_FILE' }
            [IO.File]::Delete($p)
        }
    }
    foreach ($sub in @('src','ui')) {
        $sp = Join-Path $SlotDir $sub
        if ([IO.Directory]::Exists($sp) -and -not (Get-ChildItem -LiteralPath $sp -Force | Select-Object -First 1)) {
            [IO.Directory]::Delete($sp, $false)
        }
    }
    if (-not (Get-ChildItem -LiteralPath $SlotDir -Force | Select-Object -First 1)) {
        [IO.Directory]::Delete($SlotDir, $false)
    }
}

function Test-DesktopLiveHashes([string]$InstallRoot, [Collections.IDictionary]$ExpectedHashes, [string[]]$ManagedInventory = $null) {
    if ($null -eq $ManagedInventory) { $ManagedInventory = $managedProgramAllowlist }
    $expectedNames = [Collections.Generic.List[string]]::new()
    foreach ($k in @($ExpectedHashes.Keys)) {
        if ($k -isnot [string] -or $k -cnotin $ManagedInventory -or $expectedNames.Contains($k)) { return $false }
        if (-not (Test-DesktopSafeManagedParent $InstallRoot $k)) { return $false }
        $expectedNames.Add($k)
        $p = Join-Path $InstallRoot $k
        if (-not [IO.File]::Exists($p)) { return $false }
        if ((Get-DesktopDigest $p) -ine [string]$ExpectedHashes[$k]) { return $false }
    }
    foreach ($managedName in @($managedProgramAllowlist)) {
        if ($expectedNames.Contains($managedName)) { continue }
        if (-not (Test-DesktopSafeManagedParent $InstallRoot $managedName)) { return $false }
        $absent = Join-Path $InstallRoot $managedName
        if ([IO.File]::Exists($absent) -or [IO.Directory]::Exists($absent)) { return $false }
    }
    return $true
}

function Restore-DesktopSlot([string]$InstallRoot, [string]$SlotDir, [Collections.IDictionary]$SlotHashes, [string]$ConfigJson, [Collections.IDictionary]$TargetHashes = $null) {
    foreach ($k in @($SlotHashes.Keys)) {
        if ($k -isnot [string] -or $k -cnotin $managedProgramAllowlist) { throw 'DESKTOP_RECOVERY_JOURNAL_INVALID' }
        if (-not (Test-DesktopSafeManagedParent $InstallRoot $k)) { throw 'UNSAFE_DESKTOP_PROGRAM_FILE' }
        $src = Join-Path $SlotDir $k
        if (-not [IO.File]::Exists($src)) { throw 'DESKTOP_RECOVERY_SLOT_INCOMPLETE' }
        $bytes = [IO.File]::ReadAllBytes($src)
        $sha = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($bytes))
        if ($sha -ine [string]$SlotHashes[$k]) { throw 'DESKTOP_RECOVERY_SLOT_CORRUPT' }
        $livePath = Join-Path $InstallRoot $k
        if ([IO.File]::Exists($livePath) -and (Get-DesktopDigest $livePath) -ieq [string]$SlotHashes[$k]) {
            continue
        }
        Write-DesktopAtomicFile $livePath $bytes $true
    }
    # Remove managed files created by the failed switch that are absent from the restored inventory.
    foreach ($name in @($managedProgramAllowlist)) {
        if ($SlotHashes.Contains($name)) { continue }
        if (-not (Test-DesktopSafeManagedParent $InstallRoot $name)) { throw 'UNSAFE_DESKTOP_PROGRAM_FILE' }
        $livePath = Join-Path $InstallRoot $name
        if ([IO.File]::Exists($livePath)) {
            $liveItem = Get-Item -LiteralPath $livePath -Force
            if ($liveItem.PSIsContainer -or ($liveItem.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
                throw 'UNSAFE_DESKTOP_PROGRAM_FILE'
            }
            if ($null -ne $TargetHashes) {
                $expTarget = if ($TargetHashes.Contains($name)) { [string]$TargetHashes[$name] } else { '' }
                if ($expTarget -notmatch '\A[0-9a-f]{64}\z' -or (Get-DesktopDigest $livePath) -ine $expTarget) {
                    throw 'DESKTOP_PROGRAM_FILE_CHANGED'
                }
            }
            [IO.File]::Delete($livePath)
        } elseif ([IO.Directory]::Exists($livePath)) {
            throw 'UNSAFE_DESKTOP_PROGRAM_FILE'
        }
    }
    foreach ($sub in @('ui','src')) {
        $subPath = Join-Path $InstallRoot $sub
        if (-not [IO.Directory]::Exists($subPath)) { continue }
        $subItem = Get-Item -LiteralPath $subPath -Force
        if (-not $subItem.PSIsContainer -or ($subItem.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            throw 'UNSAFE_DESKTOP_PROGRAM_FILE'
        }
        if (-not (Get-ChildItem -LiteralPath $subPath -Force | Select-Object -First 1)) {
            [IO.Directory]::Delete($subPath, $false)
        }
    }
    if ($ConfigJson) {
        Write-DesktopAtomicFile (Join-Path $InstallRoot 'desktop-config.json') ([Text.Encoding]::UTF8.GetBytes($ConfigJson)) $true
    }
    if (-not (Test-DesktopLiveHashes $InstallRoot $SlotHashes)) {
        throw 'DESKTOP_RECOVERY_VERIFICATION_FAILED'
    }
}

function Remove-DesktopObsoleteProgramFiles([string]$InstallRoot, [string[]]$ObsoleteNames, [Collections.IDictionary]$ExpectedHashes) {
    foreach ($name in @($ObsoleteNames)) {
        if ($name -isnot [string] -or $name -cnotin $managedProgramAllowlist) { throw 'DESKTOP_PROGRAM_MANIFEST_INVALID' }
        if (-not (Test-DesktopSafeManagedParent $InstallRoot $name)) { throw 'UNSAFE_DESKTOP_PROGRAM_FILE' }
        $livePath = Join-Path $InstallRoot $name
        if (-not [IO.File]::Exists($livePath)) { continue }
        $liveItem = Get-Item -LiteralPath $livePath -Force
        if ($liveItem.PSIsContainer -or ($liveItem.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            throw 'UNSAFE_DESKTOP_PROGRAM_FILE'
        }
        $expected = if ($ExpectedHashes.Contains($name)) { [string]$ExpectedHashes[$name] } else { '' }
        if ($expected -notmatch '\A[0-9a-f]{64}\z' -or (Get-DesktopDigest $livePath) -ine $expected) {
            throw 'DESKTOP_PROGRAM_FILE_CHANGED'
        }
        [IO.File]::Delete($livePath)
    }
    foreach ($sub in @('ui','src')) {
        $subPath = Join-Path $InstallRoot $sub
        if (-not [IO.Directory]::Exists($subPath)) { continue }
        $subItem = Get-Item -LiteralPath $subPath -Force
        if (-not $subItem.PSIsContainer -or ($subItem.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            throw 'UNSAFE_DESKTOP_PROGRAM_FILE'
        }
        if (-not (Get-ChildItem -LiteralPath $subPath -Force | Select-Object -First 1)) {
            [IO.Directory]::Delete($subPath, $false)
        }
    }
}

function Remove-DesktopFreshInstall([string]$InstallRoot, [Collections.IDictionary]$TargetHashes, [string]$TargetConfigJson, [string]$TargetSlotId) {
    $clean = $true
    foreach ($name in @($TargetHashes.Keys)) {
        if ($name -isnot [string] -or $name -cnotin $managedProgramAllowlist) { $clean = $false; continue }
        if (-not (Test-DesktopSafeManagedParent $InstallRoot $name)) { $clean = $false; continue }
        $livePath = Join-Path $InstallRoot $name
        if (-not [IO.File]::Exists($livePath)) {
            if ([IO.Directory]::Exists($livePath)) { $clean = $false }
            continue
        }
        try {
            $liveItem = Get-Item -LiteralPath $livePath -Force
            if ($liveItem.PSIsContainer -or ($liveItem.Attributes -band [IO.FileAttributes]::ReparsePoint)) { $clean = $false; continue }
            if ((Get-DesktopDigest $livePath) -ine [string]$TargetHashes[$name]) { $clean = $false; continue }
            [IO.File]::Delete($livePath)
        } catch { $clean = $false }
    }
    $cfgPath = Join-Path $InstallRoot 'desktop-config.json'
    if ([IO.File]::Exists($cfgPath)) {
        try {
            $cfgItem = Get-Item -LiteralPath $cfgPath -Force
            if ($cfgItem.PSIsContainer -or ($cfgItem.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
                $clean = $false
            } elseif ($TargetConfigJson -and [IO.File]::ReadAllText($cfgPath) -ceq $TargetConfigJson) {
                [IO.File]::Delete($cfgPath)
            } else {
                $clean = $false
            }
        } catch { $clean = $false }
    } elseif ([IO.Directory]::Exists($cfgPath)) {
        $clean = $false
    }
    foreach ($sub in @('ui','src')) {
        $subPath = Join-Path $InstallRoot $sub
        if ([IO.File]::Exists($subPath)) { $clean = $false; continue }
        if (-not [IO.Directory]::Exists($subPath)) { continue }
        try {
            $subItem = Get-Item -LiteralPath $subPath -Force
            if (-not $subItem.PSIsContainer -or ($subItem.Attributes -band [IO.FileAttributes]::ReparsePoint)) { $clean = $false; continue }
            if (-not (Get-ChildItem -LiteralPath $subPath -Force | Select-Object -First 1)) {
                [IO.Directory]::Delete($subPath, $false)
            }
        } catch { $clean = $false }
    }
    if ($TargetSlotId -and $TargetSlotId -cmatch '\A[a-f0-9]{16,32}\z') {
        $versionsDir = Join-Path $InstallRoot '.versions'
        $versionsSafe = $true
        if ([IO.File]::Exists($versionsDir)) { $versionsSafe = $false; $clean = $false }
        elseif ([IO.Directory]::Exists($versionsDir)) {
            try {
                $vdCheck = Get-Item -LiteralPath $versionsDir -Force
                if (-not $vdCheck.PSIsContainer -or ($vdCheck.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
                    $versionsSafe = $false; $clean = $false
                }
            } catch { $versionsSafe = $false; $clean = $false }
        }
        if ($versionsSafe) {
            $slotDir = Join-Path $versionsDir $TargetSlotId
            if ([IO.Directory]::Exists($slotDir)) {
                try { Remove-DesktopVersionSlot $slotDir } catch { $clean = $false }
            } elseif ([IO.File]::Exists($slotDir)) {
                $clean = $false
            }
            if ([IO.Directory]::Exists($versionsDir)) {
                try {
                    if (-not (Get-ChildItem -LiteralPath $versionsDir -Force | Select-Object -First 1)) {
                        [IO.Directory]::Delete($versionsDir, $false)
                    }
                } catch { $clean = $false }
            }
        }
    }
    return $clean
}

function Invoke-DesktopJournalRecovery([string]$InstallRoot) {
    $journalPath = Join-Path $InstallRoot '.df-install-journal.json'
    if (-not [IO.File]::Exists($journalPath)) { return }
    $journal = Read-DesktopJsonFile $journalPath
    if ($journal['state'] -ceq 'switching') {
        $versionsDir = Join-Path $InstallRoot '.versions'
        $target = $journal['targetSlot']
        $prev = $journal['previousSlot']
        if ($target -is [Collections.IDictionary] -and $target['programSha256'] -is [Collections.IDictionary] -and
            $target['programSha256'].Count -gt 0 -and
            (Test-DesktopLiveHashes $InstallRoot $target['programSha256']) -and
            $target['configJson'] -is [string] -and $target['configJson']) {
            $cfgPath = Join-Path $InstallRoot 'desktop-config.json'
            if (-not [IO.File]::Exists($cfgPath) -or [IO.File]::ReadAllText($cfgPath) -cne $target['configJson']) {
                Write-DesktopAtomicFile $cfgPath ([Text.Encoding]::UTF8.GetBytes($target['configJson'])) $true
            }
        } elseif ($prev -is [Collections.IDictionary] -and $prev['slotId'] -is [string] -and
            $prev['slotId'] -cmatch '\A[a-f0-9]{16,32}\z' -and $prev['programSha256'] -is [Collections.IDictionary]) {
            $prevDir = Join-Path $versionsDir $prev['slotId']
            Restore-DesktopSlot $InstallRoot $prevDir $prev['programSha256'] ([string]$prev['configJson']) $(if ($target -is [Collections.IDictionary] -and $target['programSha256'] -is [Collections.IDictionary]) { $target['programSha256'] } else { $null })
        } else {
            throw 'DESKTOP_RECOVERY_JOURNAL_INVALID'
        }
    } elseif ($journal['state'] -ceq 'installing-fresh') {
        $target = $journal['targetSlot']
        if ($target -isnot [Collections.IDictionary] -or
            $target['programSha256'] -isnot [Collections.IDictionary] -or
            $target['programSha256'].Count -lt 1 -or
            $target['configJson'] -isnot [string] -or -not $target['configJson']) {
            throw 'DESKTOP_RECOVERY_JOURNAL_INVALID'
        }
        $targetHashes = $target['programSha256']
        $targetConfigJson = [string]$target['configJson']
        $targetSlotId = if ($target['slotId'] -is [string]) { [string]$target['slotId'] } else { '' }
        $cfgPath = Join-Path $InstallRoot 'desktop-config.json'
        $configMatches = $false
        if ([IO.File]::Exists($cfgPath)) {
            try {
                $cfgItem = Get-Item -LiteralPath $cfgPath -Force
                if (-not $cfgItem.PSIsContainer -and -not ($cfgItem.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
                    $configMatches = ([IO.File]::ReadAllText($cfgPath) -ceq $targetConfigJson)
                }
            } catch { $configMatches = $false }
        }
        if (-not ($configMatches -and (Test-DesktopLiveHashes $InstallRoot $targetHashes))) {
            if (-not (Remove-DesktopFreshInstall $InstallRoot $targetHashes $targetConfigJson $targetSlotId)) {
                throw 'DESKTOP_RECOVERY_FRESH_ROLLBACK_FAILED'
            }
        }
    }
    Clear-DesktopTempFiles $InstallRoot
    [IO.File]::Delete($journalPath)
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
Invoke-WithDesktopInstallMutex $fullInst {
$previous = $null
$installationId = [guid]::NewGuid().ToString('N')
if ((Test-Path -LiteralPath $fullInst -PathType Container) -and
    (Get-ChildItem -LiteralPath $fullInst -Force | Select-Object -First 1)) {
    Invoke-DesktopJournalRecovery $fullInst
    if ((Test-Path -LiteralPath $fullInst -PathType Container) -and
        (Get-ChildItem -LiteralPath $fullInst -Force | Select-Object -First 1)) {
        $previous = Read-DesktopInstallation $fullInst
        if ($previous['installationId']) { $installationId = $previous['installationId'] }
    }
}
$null = @(Get-SafeDesktopProgramFiles $fullInst)
$prevProgramNames = [Collections.Generic.List[string]]::new()
if ($null -ne $previous) {
    if ($previous.Contains('programSha256')) {
        if ($previous['programSha256'] -is [Collections.IDictionary]) {
            foreach ($name in @($managedProgramAllowlist)) {
                if ($previous['programSha256'].Contains($name)) { $prevProgramNames.Add($name) }
            }
        }
    } else {
        foreach ($name in $programNames) { $prevProgramNames.Add($name) }
    }
    if ((Get-SafeDesktopPath $previous['dataRoot']) -ine $fullData) { throw 'DESKTOP_DATA_ROOT_MISMATCH' }
    Assert-DesktopPayload $fullInst $previous $prevProgramNames.ToArray()
}
$obsoleteProgramNames = @($prevProgramNames | Where-Object { $_ -cnotin $programNames })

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
$hashes = [ordered]@{}
$payloadBytes = [ordered]@{}
foreach ($name in $programNames) {
    $bytes = [IO.File]::ReadAllBytes((Join-Path $PSScriptRoot $name))
    $payloadBytes[$name] = $bytes
    $hashes[$name] = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($bytes))
}
$config = [ordered]@{
    schemaVersion=1; product='df-studio-desktop'; installDir=$fullInst
    dataRoot=$fullData; installationId=$installationId; programSha256=$hashes
}
$configPath = Join-Path $fullInst 'desktop-config.json'
$newConfigText = ($config | ConvertTo-Json -Depth 4 -Compress) + [char]10
$isIdenticalReinstall = $false
$prevConfigText = ''
$prevHashes = [ordered]@{}
if ($null -ne $previous -and [IO.File]::Exists($configPath)) {
    $prevConfigText = [IO.File]::ReadAllText($configPath)
    foreach ($name in $prevProgramNames) {
        $prevHashes[$name] = Get-DesktopDigest (Join-Path $fullInst $name)
    }
    $allSame = ($previous.Contains('programSha256') -and
        $previous['programSha256'] -is [Collections.IDictionary] -and
        $previous['programSha256'].Count -eq $hashes.Count -and
        $prevHashes.Count -eq $hashes.Count)
    if ($allSame) {
        foreach ($name in $programNames) {
            if (-not $prevHashes.Contains($name) -or $prevHashes[$name] -ine $hashes[$name]) { $allSame = $false; break }
        }
        if ($allSame) {
            foreach ($name in $prevProgramNames) {
                if (-not $hashes.Contains($name)) { $allSame = $false; break }
            }
        }
    }
    if ($allSame) {
        $isIdenticalReinstall = $true
        $newConfigText = $prevConfigText
    }
}
$newConfigBytes = [Text.Encoding]::UTF8.GetBytes($newConfigText)

# Stage the complete candidate release and verify every file before touching live paths.
$versionsDir = Join-Path $fullInst '.versions'
[void][IO.Directory]::CreateDirectory($versionsDir)
$targetSlotId = [guid]::NewGuid().ToString('N').Substring(0, 24)
$targetDir = Join-Path $versionsDir $targetSlotId
[void][IO.Directory]::CreateDirectory($targetDir)
foreach ($name in $programNames) {
    $stagedPath = Join-Path $targetDir $name
    Write-DesktopAtomicFile $stagedPath $payloadBytes[$name] $true
    if ((Get-DesktopDigest $stagedPath) -ine $hashes[$name]) {
        Remove-DesktopVersionSlot $targetDir
        throw 'DESKTOP_STAGE_VERIFICATION_FAILED'
    }
}
Write-DesktopAtomicFile (Join-Path $targetDir 'desktop-config.json') $newConfigBytes $true

$prevSlotId = ''
$prevDir = ''
$journalPath = Join-Path $fullInst '.df-install-journal.json'
if ($null -ne $previous -and -not $isIdenticalReinstall) {
    $prevSlotId = [guid]::NewGuid().ToString('N').Substring(0, 24)
    $prevDir = Join-Path $versionsDir $prevSlotId
    [void][IO.Directory]::CreateDirectory($prevDir)
    foreach ($name in $prevProgramNames) {
        $srcFile = Join-Path $fullInst $name
        $snapBytes = [IO.File]::ReadAllBytes($srcFile)
        $snapPath = Join-Path $prevDir $name
        Write-DesktopAtomicFile $snapPath $snapBytes $true
        if ((Get-DesktopDigest $snapPath) -ine $prevHashes[$name]) {
            Remove-DesktopVersionSlot $prevDir
            Remove-DesktopVersionSlot $targetDir
            throw 'DESKTOP_PREVIOUS_SNAPSHOT_FAILED'
        }
    }
    Write-DesktopAtomicFile (Join-Path $prevDir 'desktop-config.json') ([Text.Encoding]::UTF8.GetBytes($prevConfigText)) $true
    $journal = [ordered]@{
        schemaVersion  = 1
        state          = 'switching'
        installationId = $installationId
        dataRoot       = $fullData
        previousSlot   = [ordered]@{ slotId = $prevSlotId; programSha256 = $prevHashes; configJson = $prevConfigText }
        targetSlot     = [ordered]@{ slotId = $targetSlotId; programSha256 = $hashes; configJson = $newConfigText }
    }
    Write-DesktopAtomicFile $journalPath ([Text.Encoding]::UTF8.GetBytes(($journal | ConvertTo-Json -Depth 6 -Compress) + [char]10)) $true
}

if (-not $isIdenticalReinstall) {
    try {
        if ($null -eq $previous) {
            $journal = [ordered]@{
                schemaVersion  = 1
                state          = 'installing-fresh'
                installationId = $installationId
                dataRoot       = $fullData
                previousSlot   = $null
                targetSlot     = [ordered]@{ slotId = $targetSlotId; programSha256 = $hashes; configJson = $newConfigText }
            }
            Write-DesktopAtomicFile $journalPath ([Text.Encoding]::UTF8.GetBytes(($journal | ConvertTo-Json -Depth 6 -Compress) + [char]10)) $true
        }
        foreach ($name in $programNames) {
            Write-DesktopAtomicFile (Join-Path $fullInst $name) $payloadBytes[$name] ($null -ne $previous)
        }
        Write-DesktopAtomicFile $configPath $newConfigBytes $true
        if ($obsoleteProgramNames.Count -gt 0) {
            Remove-DesktopObsoleteProgramFiles $fullInst $obsoleteProgramNames $prevHashes
        }
    } catch {
        $switchErr = $_.Exception.Message
        if ($null -ne $previous) {
            if ($prevDir -and [IO.Directory]::Exists($prevDir)) {
                Restore-DesktopSlot $fullInst $prevDir $prevHashes $prevConfigText $hashes
                Clear-DesktopTempFiles $fullInst
                if ([IO.File]::Exists($journalPath)) { [IO.File]::Delete($journalPath) }
                try { Remove-DesktopVersionSlot $targetDir } catch {}
                throw "DESKTOP_UPGRADE_ROLLED_BACK:$switchErr"
            }
            Clear-DesktopTempFiles $fullInst
            throw
        }
        if (Remove-DesktopFreshInstall $fullInst $hashes $newConfigText $targetSlotId) {
            Clear-DesktopTempFiles $fullInst
            if ([IO.File]::Exists($journalPath)) {
                try { [IO.File]::Delete($journalPath) } catch {}
            }
            if ([IO.File]::Exists($journalPath)) {
                throw "DESKTOP_FRESH_INSTALL_ROLLBACK_FAILED:$switchErr"
            }
            throw "DESKTOP_FRESH_INSTALL_ROLLED_BACK:$switchErr"
        }
        Clear-DesktopTempFiles $fullInst
        throw "DESKTOP_FRESH_INSTALL_ROLLBACK_FAILED:$switchErr"
    }
}
if ([IO.File]::Exists($journalPath)) { [IO.File]::Delete($journalPath) }
# Retain active and immediately preceding version slot only.
$keepSlots = @($targetSlotId)
if ($prevSlotId) { $keepSlots += $prevSlotId }
foreach ($slot in @(Get-ChildItem -LiteralPath $versionsDir -Directory -Force -ErrorAction SilentlyContinue)) {
    if ($slot.Name -cnotin $keepSlots) {
        try { Remove-DesktopVersionSlot $slot.FullName } catch {}
    }
}
Write-Output ([pscustomobject][ordered]@{ status='installed'; installDir=$fullInst; dataRoot=$fullData } | ConvertTo-Json -Compress)
}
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
Invoke-WithDesktopInstallMutex $fullInst {
if (Test-Path -LiteralPath $fullInst -PathType Container) {
    Invoke-DesktopJournalRecovery $fullInst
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
$versionsDir = Join-Path $fullInst '.versions'
if ([IO.Directory]::Exists($versionsDir)) {
    foreach ($slot in @(Get-ChildItem -LiteralPath $versionsDir -Directory -Force -ErrorAction SilentlyContinue)) {
        Remove-DesktopVersionSlot $slot.FullName
    }
    if (-not (Get-ChildItem -LiteralPath $versionsDir -Force | Select-Object -First 1)) {
        [IO.Directory]::Delete($versionsDir, $false)
    }
}
foreach ($subDir in @('src','ui')) {
    $sdPath = Join-Path $fullInst $subDir
    if ([IO.Directory]::Exists($sdPath) -and -not (Get-ChildItem -LiteralPath $sdPath -Force | Select-Object -First 1)) {
        [IO.Directory]::Delete($sdPath, $false)
    }
}
if (-not (Get-ChildItem -LiteralPath $fullInst -Force | Select-Object -First 1)) {
    [IO.Directory]::Delete($fullInst, $false)
}
Write-Output ([pscustomobject][ordered]@{
    status='uninstalled'; installDir=$fullInst; dataPreserved=(-not $PurgeData)
    installDirPreserved=(Test-Path -LiteralPath $fullInst)
} | ConvertTo-Json -Compress)
}
'@
    [IO.File]::WriteAllBytes((Join-Path $stagingDir 'uninstall.ps1'), $utf8.GetBytes(($uninstallPs1.Replace('# DESKTOP_PATH_HELPERS', $desktopPathHelpers) -replace "`r`n", "`n")))

    $zipFileName = "df-studio-desktop-" + $Version + "-win-x64.zip"
    $pkgZip = Join-Path $resolvedOut $zipFileName
    $pubStageName = '.publish-stage-' + [guid]::NewGuid().ToString('N')
    $pubStageDir = (New-Item -ItemType Directory -Path (Join-Path $resolvedOut $pubStageName) -ErrorAction Stop).FullName
    $asciiStageDir = $null
    $publishRollback = [Collections.Generic.List[hashtable]]::new()
    $preservePubStage = $false
    try {
        $stagedZip = Join-Path $pubStageDir $zipFileName
        $fixedTime = [DateTimeOffset]::new(2026, 1, 1, 0, 0, 0, [TimeSpan]::Zero)
        $relFiles = @(Get-ChildItem -LiteralPath $stagingDir -Recurse -File | ForEach-Object {
            $_.FullName.Substring($stagingDir.Length).TrimStart('\', '/').Replace('\', '/')
        } | Sort-Object -CaseSensitive)

        $zipStream = [IO.File]::Open($stagedZip, [IO.FileMode]::Create, [IO.FileAccess]::Write)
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

        $zipSha = Get-FileSha256Lower -Path $stagedZip
        $exeOut = $null
        $exeSha = $null
        if ($BuildExe) {
            $exeName = "df-studio-desktop-" + $Version + "-setup.exe"
            $stagedExe = Join-Path $pubStageDir $exeName
            $iexSourceDir = $stagingDir
            $iexPayloadRoot = $stagingDir
            $iexTargetExe = $stagedExe
            if ($stagingDir -match '[^\x00-\x7F]' -or $stagedExe -match '[^\x00-\x7F]') {
                $userTemp = [IO.Path]::TrimEndingDirectorySeparator([IO.Path]::GetTempPath())
                $asciiBase = if ($userTemp -and ($userTemp -notmatch '[^\x00-\x7F]') -and (Test-Path -LiteralPath $userTemp -PathType Container)) {
                    $userTemp
                } elseif ($env:SystemRoot -and ($env:SystemRoot -notmatch '[^\x00-\x7F]') -and (Test-Path -LiteralPath (Join-Path $env:SystemRoot 'Temp') -PathType Container)) {
                    Join-Path $env:SystemRoot 'Temp'
                } else {
                    'C:\Temp'
                }
                [void][IO.Directory]::CreateDirectory($asciiBase)
                $asciiStageDir = (New-Item -ItemType Directory -Path (Join-Path $asciiBase ('df-iex-' + [guid]::NewGuid().ToString('N'))) -ErrorAction Stop).FullName
                Copy-Item -Path (Join-Path $stagingDir '*') -Destination $asciiStageDir -Recurse -Force
                $iexSourceDir = $asciiStageDir
                $iexPayloadRoot = $asciiStageDir
                $iexTargetExe = Join-Path $asciiStageDir $exeName
            }
            # Flat zip packaging avoids nested path flattening issues across SFX builders.
            $iexPayloadZip = Join-Path $iexSourceDir 'payload.zip'
            if ([IO.File]::Exists($iexPayloadZip)) { [IO.File]::Delete($iexPayloadZip) }
            $iexPayloadTemp = Join-Path $pubStageDir ('payload-' + [guid]::NewGuid().ToString('N') + '.zip')
            [IO.Compression.ZipFile]::CreateFromDirectory($iexPayloadRoot, $iexPayloadTemp, [IO.Compression.CompressionLevel]::Optimal, $false)
            try {
                Copy-Item -LiteralPath $iexPayloadTemp -Destination $iexPayloadZip -Force
            } finally {
                if ([IO.File]::Exists($iexPayloadTemp)) { [IO.File]::Delete($iexPayloadTemp) }
            }
            $bootstrapCmd = @'
@echo off
chcp 65001 >nul
setlocal
set "PS_EXE=pwsh.exe"
where pwsh.exe >nul 2>nul || set "PS_EXE=powershell.exe"
"%PS_EXE%" -STA -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0bootstrap.ps1" %*
exit /b %ERRORLEVEL%
'@
            $bootstrapPs1 = @'
#Requires -Version 5.1
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
$payloadZip = Join-Path $PSScriptRoot 'payload.zip'
if (-not [IO.File]::Exists($payloadZip)) { throw 'DESKTOP_SETUP_PAYLOAD_MISSING' }

function Show-SetupError([string]$Title, [string]$Message) {
    try {
        Add-Type -AssemblyName System.Windows.Forms
        [void][System.Windows.Forms.MessageBox]::Show(
            $Message,
            $Title,
            [System.Windows.Forms.MessageBoxButtons]::OK,
            [System.Windows.Forms.MessageBoxIcon]::Error
        )
    } catch {
        [Console]::Error.WriteLine("$Title`: $Message")
    }
}

$tempDir = Join-Path ([IO.Path]::GetTempPath()) ('df-desktop-setup-' + [guid]::NewGuid().ToString('N'))
try {
    [IO.Compression.ZipFile]::ExtractToDirectory($payloadZip, $tempDir)
    $installScript = Join-Path $tempDir 'install.ps1'
    if (-not [IO.File]::Exists($installScript)) { throw 'DESKTOP_SETUP_INSTALL_SCRIPT_MISSING' }

    # CLI mode: keep exact headless behavior for automation and tests.
    if ($args.Count -gt 0) {
        function Strip-OuterQuotes([string]$v) {
            $t = $v.Trim()
            if ($t.Length -ge 2 -and (($t[0] -eq '"' -and $t[$t.Length - 1] -eq '"') -or ($t[0] -eq "'" -and $t[$t.Length - 1] -eq "'"))) {
                return $t.Substring(1, $t.Length - 2)
            }
            return $t
        }
        $splat = @{}
        $i = 0
        while ($i -lt $args.Count) {
            $tok = Strip-OuterQuotes ([string]$args[$i])
            if ($tok.StartsWith('-') -and $tok.Length -gt 1) {
                $paramName = $tok.TrimStart('-')
                if (($i + 1) -lt $args.Count) {
                    $nextTok = Strip-OuterQuotes ([string]$args[$i + 1])
                    if (-not $nextTok.StartsWith('-')) { $splat[$paramName] = $nextTok; $i += 2 }
                    else { $splat[$paramName] = $true; $i += 1 }
                } else { $splat[$paramName] = $true; $i += 1 }
            } else { throw "UNEXPECTED_CLI_ARGUMENT: $tok" }
        }
        & $installScript @splat
        return
    }

    # Interactive double-click mode: verify PowerShell 7.6+ (required by install.ps1) and show WinForms wizard.
    if ($PSVersionTable.PSVersion -lt [version]'7.6') {
        Show-SetupError 'DF Studio Desktop — требуется PowerShell 7.6+' "Для установки DF Studio Desktop нужен PowerShell 7.6 или новее (pwsh.exe).`nТекущая версия: $($PSVersionTable.PSVersion)."
        exit 1
    }

    Add-Type -AssemblyName System.Windows.Forms
    Add-Type -AssemblyName System.Drawing
    [System.Windows.Forms.Application]::EnableVisualStyles()

    $defaultInstall = Join-Path $env:LOCALAPPDATA 'Programs\DF-Studio-Desktop'
    $defaultData = Join-Path $env:LOCALAPPDATA 'DF-Studio-Desktop-Data'

    $form = New-Object System.Windows.Forms.Form
    $form.Text = 'Установка DF Studio Desktop'
    $form.Size = New-Object System.Drawing.Size(560, 340)
    $form.StartPosition = 'CenterScreen'
    $form.FormBorderStyle = 'FixedDialog'
    $form.MaximizeBox = $false
    $form.MinimizeBox = $true
    $form.Font = New-Object System.Drawing.Font('Segoe UI', 9.5)

    $lblTitle = New-Object System.Windows.Forms.Label
    $lblTitle.Text = 'DF Studio Desktop — мастер установки'
    $lblTitle.Font = New-Object System.Drawing.Font('Segoe UI', 12, [System.Drawing.FontStyle]::Bold)
    $lblTitle.Location = New-Object System.Drawing.Point(20, 16)
    $lblTitle.Size = New-Object System.Drawing.Size(505, 28)
    $form.Controls.Add($lblTitle)

    $lblInst = New-Object System.Windows.Forms.Label
    $lblInst.Text = 'Папка программы:'
    $lblInst.Location = New-Object System.Drawing.Point(20, 56)
    $lblInst.Size = New-Object System.Drawing.Size(500, 20)
    $form.Controls.Add($lblInst)

    $txtInst = New-Object System.Windows.Forms.TextBox
    $txtInst.Text = $defaultInstall
    $txtInst.Location = New-Object System.Drawing.Point(20, 78)
    $txtInst.Size = New-Object System.Drawing.Size(412, 26)
    $form.Controls.Add($txtInst)

    $btnInstBrowse = New-Object System.Windows.Forms.Button
    $btnInstBrowse.Text = 'Обзор…'
    $btnInstBrowse.Location = New-Object System.Drawing.Point(440, 76)
    $btnInstBrowse.Size = New-Object System.Drawing.Size(86, 28)
    $btnInstBrowse.Add_Click({
        $dlg = New-Object System.Windows.Forms.FolderBrowserDialog
        $dlg.Description = 'Выберите папку установки DF Studio Desktop'
        $dlg.SelectedPath = $txtInst.Text
        if ($dlg.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { $txtInst.Text = $dlg.SelectedPath }
    })
    $form.Controls.Add($btnInstBrowse)

    $lblData = New-Object System.Windows.Forms.Label
    $lblData.Text = 'Папка данных (отдельно от папки программы):'
    $lblData.Location = New-Object System.Drawing.Point(20, 118)
    $lblData.Size = New-Object System.Drawing.Size(500, 20)
    $form.Controls.Add($lblData)

    $txtData = New-Object System.Windows.Forms.TextBox
    $txtData.Text = $defaultData
    $txtData.Location = New-Object System.Drawing.Point(20, 140)
    $txtData.Size = New-Object System.Drawing.Size(412, 26)
    $form.Controls.Add($txtData)

    $btnDataBrowse = New-Object System.Windows.Forms.Button
    $btnDataBrowse.Text = 'Обзор…'
    $btnDataBrowse.Location = New-Object System.Drawing.Point(440, 138)
    $btnDataBrowse.Size = New-Object System.Drawing.Size(86, 28)
    $btnDataBrowse.Add_Click({
        $dlg = New-Object System.Windows.Forms.FolderBrowserDialog
        $dlg.Description = 'Выберите папку данных DF Studio Desktop'
        $dlg.SelectedPath = $txtData.Text
        if ($dlg.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { $txtData.Text = $dlg.SelectedPath }
    })
    $form.Controls.Add($btnDataBrowse)

    $chkDesktop = New-Object System.Windows.Forms.CheckBox
    $chkDesktop.Text = 'Создать ярлык на Рабочем столе'
    $chkDesktop.Checked = $true
    $chkDesktop.Location = New-Object System.Drawing.Point(20, 180)
    $chkDesktop.Size = New-Object System.Drawing.Size(460, 24)
    $form.Controls.Add($chkDesktop)

    $chkStartMenu = New-Object System.Windows.Forms.CheckBox
    $chkStartMenu.Text = 'Создать ярлык в меню «Пуск»'
    $chkStartMenu.Checked = $true
    $chkStartMenu.Location = New-Object System.Drawing.Point(20, 206)
    $chkStartMenu.Size = New-Object System.Drawing.Size(460, 24)
    $form.Controls.Add($chkStartMenu)

    $chkLaunch = New-Object System.Windows.Forms.CheckBox
    $chkLaunch.Text = 'Запустить DF Studio Desktop после установки'
    $chkLaunch.Checked = $true
    $chkLaunch.Location = New-Object System.Drawing.Point(20, 232)
    $chkLaunch.Size = New-Object System.Drawing.Size(460, 24)
    $form.Controls.Add($chkLaunch)

    $btnInstall = New-Object System.Windows.Forms.Button
    $btnInstall.Text = 'Установить'
    $btnInstall.Location = New-Object System.Drawing.Point(322, 264)
    $btnInstall.Size = New-Object System.Drawing.Size(110, 30)
    $form.AcceptButton = $btnInstall
    $form.Controls.Add($btnInstall)

    $btnCancel = New-Object System.Windows.Forms.Button
    $btnCancel.Text = 'Отмена'
    $btnCancel.Location = New-Object System.Drawing.Point(440, 264)
    $btnCancel.Size = New-Object System.Drawing.Size(86, 30)
    $btnCancel.DialogResult = [System.Windows.Forms.DialogResult]::Cancel
    $form.CancelButton = $btnCancel
    $form.Controls.Add($btnCancel)

    $btnInstall.Add_Click({
        $instDir = $txtInst.Text.Trim()
        $dataDir = $txtData.Text.Trim()
        if (-not $instDir -or -not $dataDir) {
            Show-SetupError 'DF Studio Desktop' 'Укажите папку программы и папку данных.'
            return
        }
        $btnInstall.Enabled = $false
        $btnCancel.Enabled = $false
        $form.Cursor = [System.Windows.Forms.Cursors]::WaitCursor
        try {
            $null = & $installScript -InstallDir $instDir -DataRoot $dataDir
            $launcherPath = Join-Path $instDir 'df-studio-desktop.cmd'
            if ($chkDesktop.Checked -or $chkStartMenu.Checked) {
                $wsh = New-Object -ComObject WScript.Shell
                if ($chkDesktop.Checked) {
                    $deskLnk = Join-Path ([Environment]::GetFolderPath('Desktop')) 'DF Studio Desktop.lnk'
                    $sc = $wsh.CreateShortcut($deskLnk)
                    $sc.TargetPath = $launcherPath
                    $sc.WorkingDirectory = $instDir
                    $sc.Description = 'DF Studio Desktop'
                    $sc.Save()
                }
                if ($chkStartMenu.Checked) {
                    $menuLnk = Join-Path ([Environment]::GetFolderPath('Programs')) 'DF Studio Desktop.lnk'
                    $sc = $wsh.CreateShortcut($menuLnk)
                    $sc.TargetPath = $launcherPath
                    $sc.WorkingDirectory = $instDir
                    $sc.Description = 'DF Studio Desktop'
                    $sc.Save()
                }
            }
            $form.Cursor = [System.Windows.Forms.Cursors]::Default
            [void][System.Windows.Forms.MessageBox]::Show(
                "Установка завершена!`n`nПрограмма: $instDir`nДанные: $dataDir",
                'DF Studio Desktop',
                [System.Windows.Forms.MessageBoxButtons]::OK,
                [System.Windows.Forms.MessageBoxIcon]::Information
            )
            if ($chkLaunch.Checked -and [IO.File]::Exists($launcherPath)) {
                Start-Process -FilePath $launcherPath -WorkingDirectory $instDir
            }
            $form.DialogResult = [System.Windows.Forms.DialogResult]::OK
            $form.Close()
        } catch {
            $form.Cursor = [System.Windows.Forms.Cursors]::Default
            $btnInstall.Enabled = $true
            $btnCancel.Enabled = $true
            Show-SetupError 'Ошибка установки DF Studio Desktop' $_.Exception.Message
        }
    })

    [void]$form.ShowDialog()
} catch {
    if ($args.Count -eq 0) {
        Show-SetupError 'Ошибка запуска установщика DF Studio Desktop' $_.Exception.Message
    } else {
        [Console]::Error.WriteLine($_.Exception.Message)
    }
    exit 1
} finally {
    if ([IO.Directory]::Exists($tempDir)) {
        foreach ($entry in @(Get-ChildItem -LiteralPath $tempDir -Recurse -Force -ErrorAction SilentlyContinue | Sort-Object { $_.FullName.Length } -Descending)) {
            try {
                if ($entry.PSIsContainer) { [IO.Directory]::Delete($entry.FullName, $false) }
                else { [IO.File]::Delete($entry.FullName) }
            } catch {}
        }
        try { [IO.Directory]::Delete($tempDir, $false) } catch {}
    }
}
'@
            $utf8Bom = [System.Text.UTF8Encoding]::new($true, $true)
            $bootstrapPs1Path = Join-Path $iexSourceDir 'bootstrap.ps1'
            [IO.File]::WriteAllBytes((Join-Path $iexSourceDir 'bootstrap.cmd'), $utf8.GetBytes((($bootstrapCmd -replace "`r`n", "`n") -replace "`n", "`r`n")))
            [IO.File]::WriteAllBytes($bootstrapPs1Path, $utf8Bom.GetBytes(($bootstrapPs1 -replace "`r`n", "`n")))

            $sfxStubModule = Join-Path $PSScriptRoot 'lib/DesktopSfxStub.psm1'
            if (-not [IO.File]::Exists($sfxStubModule)) { throw "DESKTOP_SFX_MODULE_MISSING:$sfxStubModule" }
            Import-Module $sfxStubModule -ErrorAction Stop
            Build-DesktopSfxExecutable -SourceDir $iexSourceDir -PayloadZip $iexPayloadZip -BootstrapPs1Path $bootstrapPs1Path -TargetExe $iexTargetExe
            if ($iexTargetExe -cne $stagedExe) {
                Copy-Item -LiteralPath $iexTargetExe -Destination $stagedExe -Force
            }
            $exeOut = $exeName
            $exeSha = Get-FileSha256Lower -Path $stagedExe
        }

        $sums = @("$zipSha *$zipFileName")
        if ($exeOut -and $exeSha) { $sums += "$exeSha *$exeOut" }
        $sumsText = ($sums -join "`n") + "`n"
        $versionedSumsName = "df-studio-desktop-" + $Version + "-SHA256SUMS.txt"
        $versionedManifestName = "df-studio-desktop-" + $Version + "-manifest.json"
        [IO.File]::WriteAllBytes((Join-Path $pubStageDir 'SHA256SUMS.txt'), $utf8.GetBytes($sumsText))
        [IO.File]::WriteAllBytes((Join-Path $pubStageDir $versionedSumsName), $utf8.GetBytes($sumsText))

        $artifactsList = @([ordered]@{ path = $zipFileName; sha256 = $zipSha; type = 'portable_zip' })
        if ($exeOut -and $exeSha) {
            $artifactsList += [ordered]@{ path = $exeOut; sha256 = $exeSha; type = 'windows_exe_setup' }
        }
    $manifest = [ordered]@{
            schemaVersion   = 1
            version         = $Version
            edition         = $edition
            uiBundled       = $uiBundled
            runtimeModel    = '3-runtime-boundary-node-shell'
            zeroRepoExe     = $true
            checksumsFile   = $versionedSumsName
            manifestFile    = $versionedManifestName
            artifacts       = $artifactsList
        }
        $manifestJsonText = (($manifest | ConvertTo-Json -Depth 5) -replace "`r`n", "`n") + "`n"
        [IO.File]::WriteAllBytes((Join-Path $pubStageDir 'installer-manifest.json'), $utf8.GetBytes($manifestJsonText))
        [IO.File]::WriteAllBytes((Join-Path $pubStageDir $versionedManifestName), $utf8.GetBytes($manifestJsonText))

        # Verify staged artifacts before publishing atomically
        foreach ($art in $artifactsList) {
            $artPath = Join-Path $pubStageDir $art.path
            if (-not [IO.File]::Exists($artPath) -or (Get-FileSha256Lower -Path $artPath) -cne $art.sha256) {
                throw "INSTALLER_STAGED_HASH_MISMATCH:$($art.path)"
            }
        }

        $publishNames = @($zipFileName) + $(if ($exeOut) { @($exeOut) } else { @() }) + @($versionedSumsName, $versionedManifestName, 'SHA256SUMS.txt', 'installer-manifest.json')
        $publishCommitted = $false
        try {
            foreach ($pName in $publishNames) {
                $srcPub = Join-Path $pubStageDir $pName
                $dstPub = Join-Path $resolvedOut $pName
                $bakPub = $null
                if ([IO.File]::Exists($dstPub)) {
                    $bakPub = Join-Path $pubStageDir ('bak-' + $pName)
                    [IO.File]::Move($dstPub, $bakPub, $true)
                }
                $publishRollback.Add(@{ dst = $dstPub; bak = $bakPub })
                [IO.File]::Move($srcPub, $dstPub, $false)
            }
            $publishCommitted = $true
        } catch {
            $publishFailure = $_
            for ($ri = $publishRollback.Count - 1; $ri -ge 0; $ri--) {
                $rb = $publishRollback[$ri]
                try {
                    if ($null -ne $rb.bak) {
                        if (-not [IO.File]::Exists($rb.bak)) {
                            $preservePubStage = $true
                            Write-Warning ("Publish rollback backup missing for {0}: {1}" -f $rb.dst, $rb.bak)
                            continue
                        }
                        if ([IO.File]::Exists($rb.dst)) { [IO.File]::Delete($rb.dst) }
                        [IO.File]::Move($rb.bak, $rb.dst, $true)
                    } elseif ([IO.File]::Exists($rb.dst)) {
                        [IO.File]::Delete($rb.dst)
                    }
                } catch {
                    $preservePubStage = $true
                    Write-Warning ("Publish rollback restore failed for {0}: {1}. Backup preserved at {2}" -f $rb.dst, $_.Exception.Message, [string]$rb.bak)
                }
            }
            throw $publishFailure
        }
        if ($publishCommitted) {
            foreach ($rb in $publishRollback) {
                if ($null -ne $rb.bak -and [IO.File]::Exists($rb.bak)) {
                    try {
                        [IO.File]::Delete($rb.bak)
                    } catch {
                        Write-Warning ("Could not remove published backup {0}: {1}" -f $rb.bak, $_.Exception.Message)
                    }
                }
            }
        }
    } finally {
        if ($null -ne $asciiStageDir -and [IO.Directory]::Exists($asciiStageDir)) {
            Remove-Item -LiteralPath $asciiStageDir -Recurse -Force -ErrorAction SilentlyContinue
        }
        if ($preservePubStage) {
            if ([IO.Directory]::Exists($pubStageDir)) {
                Write-Warning ("Publish backup directory preserved for manual recovery: {0}" -f $pubStageDir)
            }
        } elseif ([IO.Directory]::Exists($pubStageDir)) {
            Remove-Item -LiteralPath $pubStageDir -Recurse -Force -ErrorAction SilentlyContinue
        }
    }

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
