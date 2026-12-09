#Requires -Version 7.6
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$repoRoot = Split-Path -Parent $PSScriptRoot
function Assert-That {
    param([bool]$Condition, [string]$Message)
    if (-not $Condition) { throw "FAIL: $Message" }
    Write-Output "PASS: $Message"
}

# 1. Verify zero .exe binaries are committed or left inside the Git working tree outside ignored node_modules (verify-push-size rule)
$exeInRepo = @(Get-ChildItem -LiteralPath $repoRoot -Recurse -Filter '*.exe' -ErrorAction SilentlyContinue | Where-Object { $_.FullName -notmatch '[\\/](?:\.git|node_modules)[\\/]' })
$trackedExe = @(& git -C $repoRoot ls-files '*.exe' 2>$null)
Assert-That ($exeInRepo.Count -eq 0 -and $trackedExe.Count -eq 0) 'Zero .exe binaries reside inside the Git working tree (outside ignored node_modules)'

# 2. Live HTTP & security boundary tests against desktop/src/main.mjs
$tmpRoot = Join-Path ([IO.Path]::GetTempPath()) ("t284-desktop-" + [guid]::NewGuid().ToString('N').Substring(0, 8))
[void][IO.Directory]::CreateDirectory($tmpRoot)
try {
    $dataRoot = Join-Path $tmpRoot 'ntfs-data'
    $dataRootJson = $dataRoot | ConvertTo-Json -Compress
    $mainJs = (Join-Path $repoRoot 'desktop/src/main.mjs').Replace('\', '/')
    $nodeScript = @"
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const mod = await import(pathToFileURL('$mainJs').href);
assert.throws(() => mod.assertSafeNtfsDataRoot('\\\\server\\share\\df'), /UNSAFE_CLOUD_SYNC_OR_UNC_DATA_ROOT/);
assert.throws(() => mod.assertSafeNtfsDataRoot('C:\\Users\\demo\\OneDrive\\df-data'), /UNSAFE_CLOUD_SYNC_OR_UNC_DATA_ROOT/);

// Pre-seed runtime.sqlite to confirm persistence across restarts
const dataDir = $dataRootJson;
const safeRoot = mod.assertSafeNtfsDataRoot(dataDir);
const dbStub = path.join(safeRoot, 'runtime.sqlite');
fs.writeFileSync(dbStub, 'EXISTING_WAL_DATA');
mod.assertSafeNtfsDataRoot(dataDir);
assert.equal(fs.readFileSync(dbStub, 'utf8'), 'EXISTING_WAL_DATA');

const srv = mod.createDesktopServer({ dataRoot: safeRoot, allowLan: false });
await srv.listen();
try {
  const baseUrl = 'http://' + srv.host + ':' + srv.port;
  assert.equal((await fetch(baseUrl + '/api/health')).status, 401);
  const okRes = await fetch(baseUrl + '/api/health', { headers: { Authorization: 'Bearer ' + srv.token } });
  assert.equal(okRes.status, 200);
  const okBody = await okRes.json();
  assert.equal(okBody.dataRootConfigured, true);
  assert.equal(Object.hasOwn(okBody, 'dataRoot'), false);
  const badBridge = await fetch(baseUrl + '/api/bridge', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + srv.token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ channel: 'os:shell' }),
  });
  assert.equal(badBridge.status, 403);
  const okBridge = await fetch(baseUrl + '/api/bridge', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + srv.token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ channel: 'control:ping' }),
  });
  assert.equal(okBridge.status, 200);
} finally {
  await srv.close();
}

// Opt-in LAN listener: lifecycle routes forbidden (403) even with valid token, 3 bad attempts trigger 429 lockout, yet valid launchToken stays unblocked against loopback DoS
const lanSrv = mod.createDesktopServer({ dataRoot: safeRoot, host: '127.0.0.1', allowLan: true, maxAuthFailures: 3 });
await lanSrv.listen();
try {
  const lanUrl = 'http://' + lanSrv.host + ':' + lanSrv.port;
  const shutRes = await fetch(lanUrl + '/api/shutdown', { headers: { Authorization: 'Bearer ' + lanSrv.token } });
  assert.equal(shutRes.status, 403);
  const r1 = await fetch(lanUrl + '/api/health', { headers: { Authorization: 'Bearer bad1' } });
  const r2 = await fetch(lanUrl + '/api/health', { headers: { Authorization: 'Bearer bad2' } });
  const r3 = await fetch(lanUrl + '/api/health', { headers: { Authorization: 'Bearer bad3' } });
  assert.equal(r1.status, 401);
  assert.equal(r2.status, 401);
  assert.equal(r3.status, 429);
  assert.equal((await fetch(lanUrl + '/api/health', { headers: { Authorization: 'Bearer ' + lanSrv.token } })).status, 200);
} finally {
  await lanSrv.close();
}
console.log('DESKTOP_RUNTIME_CHECKS=PASS');
"@
    $nodeOut = $nodeScript | & node --input-type=module - 2>&1
    if ($LASTEXITCODE -ne 0 -or ($nodeOut -join "`n") -notmatch 'DESKTOP_RUNTIME_CHECKS=PASS') {
        throw ("Desktop runtime check failed: " + ($nodeOut -join "`n"))
    }
    Assert-That $true 'desktop/src/main.mjs enforces Bearer auth, typed bridge, LAN lifecycle lockout, 429 rate-limit, and NTFS non-cloud data root'

    # 3. Installer packaging refuses inside-repo OutDir and builds bit-for-bit reproducible external packages
    $buildScript = Join-Path $repoRoot 'scripts/build-desktop-installer.ps1'
    $repoRejected = $false
    try {
        & pwsh -NoLogo -NoProfile -NonInteractive -File $buildScript -OutDir (Join-Path $repoRoot 'desktop/dist-bad') | Out-Null
        if ($LASTEXITCODE -ne 0) { $repoRejected = $true }
    } catch { $repoRejected = $true }
    Assert-That $repoRejected 'build-desktop-installer blocks OutDir inside Git repository fail-closed'

    $badVerRejected = $false
    try {
        & pwsh -NoLogo -NoProfile -NonInteractive -File $buildScript -OutDir (Join-Path $tmpRoot 'outVer') -Version '../evil' | Out-Null
        if ($LASTEXITCODE -ne 0) { $badVerRejected = $true }
    } catch { $badVerRejected = $true }
    Assert-That $badVerRejected 'build-desktop-installer rejects traversal in Version fail-closed'

    function Invoke-DesktopBuild([string]$Destination, [switch]$BuildExe) {
        $arguments = @('-OutDir', $Destination, '-Version', '1.0.0-test', '-Json')
        if ($BuildExe) { $arguments += '-BuildExe' }
        $output = @(& pwsh -NoLogo -NoProfile -NonInteractive -File $buildScript @arguments 2>&1)
        if ($LASTEXITCODE -ne 0) {
            throw ("Desktop packaging failed with exit code " + $LASTEXITCODE + ": " + ($output -join "`n"))
        }
        return ($output -join "`n") | ConvertFrom-Json
    }

    $outA = Join-Path $tmpRoot 'outA'
    $outB = Join-Path $tmpRoot 'outB'
    $iexpressAvail = $null -ne (Get-Command iexpress.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1)
    if ($iexpressAvail) {
        $manA = Invoke-DesktopBuild $outA -BuildExe
        Assert-That (@($manA.artifacts | Where-Object { $_.type -ceq 'windows_exe_setup' }).Count -eq 1) 'BuildExe generates self-contained Windows .exe setup with SHA-256 manifest'
    } else {
        $manA = Invoke-DesktopBuild $outA
    }
    $manB = Invoke-DesktopBuild $outB
    Assert-That ($manA.artifacts[0].sha256 -ceq $manB.artifacts[0].sha256 -and (Test-Path -LiteralPath (Join-Path $outA 'SHA256SUMS.txt'))) 'Desktop build produces deterministic reproducible ZIP SHA-256 across builds'

    # 4. Clean-room extract -> nested DataRoot blocked -> install -> verify installed runtime works & config preserved -> uninstall
    $unzipDir = Join-Path $tmpRoot 'unpacked'
    [IO.Compression.ZipFile]::ExtractToDirectory((Join-Path $outA $manA.artifacts[0].path), $unzipDir)
    $installDir = Join-Path $tmpRoot 'installed-app'
    $nestedFailed = $false
    try {
        & pwsh -NoLogo -NoProfile -NonInteractive -File (Join-Path $unzipDir 'install.ps1') -InstallDir $installDir -DataRoot (Join-Path $installDir 'nested-db') | Out-Null
        if ($LASTEXITCODE -ne 0) { $nestedFailed = $true }
    } catch { $nestedFailed = $true }
    Assert-That $nestedFailed 'Installer refuses DataRoot nested inside InstallDir to protect DB on uninstall'

    $userDataDir = Join-Path $tmpRoot 'user-ntfs-data'
    $null = & pwsh -NoLogo -NoProfile -NonInteractive -File (Join-Path $unzipDir 'install.ps1') -InstallDir $installDir -DataRoot $userDataDir
    'USER_DB_KEEP' | Set-Content -LiteralPath (Join-Path $userDataDir 'runtime.sqlite') -NoNewline
    $installedMain = (Join-Path $installDir 'main.mjs').Replace('\', '/')
    $userDataJson = $userDataDir | ConvertTo-Json -Compress
    $smokeCode = "import { pathToFileURL } from 'node:url'; const m = await import(pathToFileURL('$installedMain').href); const s = m.createDesktopServer({ dataRoot: $userDataJson }); await s.listen(); try { const r = await fetch('http://' + s.host + ':' + s.port + '/api/health', { headers: { Authorization: 'Bearer ' + s.token } }); if (r.status !== 200) process.exit(2); } finally { await s.close(); }"
    $smokeCode | & node --input-type=module -
    if ($LASTEXITCODE -ne 0) { throw 'Installed desktop main.mjs health smoke failed' }
    $null = & pwsh -NoLogo -NoProfile -NonInteractive -File (Join-Path $unzipDir 'uninstall.ps1') -InstallDir $installDir -DataRoot $userDataDir
    Assert-That (-not (Test-Path -LiteralPath $installDir) -and (Test-Path -LiteralPath (Join-Path $userDataDir 'runtime.sqlite'))) 'Clean-room install -> live health launch -> uninstall removes app while preserving user NTFS runtime.sqlite'

    $installScript = Join-Path $unzipDir 'install.ps1'
    $uninstallScript = Join-Path $unzipDir 'uninstall.ps1'
    function Assert-DesktopCommandRejected([string]$Script, [string[]]$Arguments, [string]$Code) {
        $PSNativeCommandUseErrorActionPreference = $false
        $out = & pwsh -NoLogo -NoProfile -NonInteractive -File $Script @Arguments 2>&1
        Assert-That ($LASTEXITCODE -ne 0 -and ($out -join ' ') -match $Code) "Desktop command rejected $Code"
    }

    $unowned = Join-Path $tmpRoot 'unowned'
    [void][IO.Directory]::CreateDirectory($unowned)
    Set-Content -LiteralPath (Join-Path $unowned 'sentinel.txt') -Value 'KEEP'
    Assert-DesktopCommandRejected $uninstallScript @('-InstallDir', $unowned) 'DESKTOP_INSTALLATION_NOT_OWNED'
    Assert-DesktopCommandRejected $installScript @('-InstallDir', $unowned, '-DataRoot', (Join-Path $tmpRoot 'new-data')) 'DESKTOP_INSTALLATION_NOT_OWNED'
    Assert-That ((Get-Content -LiteralPath (Join-Path $unowned 'sentinel.txt')) -eq 'KEEP') 'An unrelated installation target is preserved'

    $ownedInstall = Join-Path $tmpRoot 'owned-install'
    $ownedData = Join-Path $tmpRoot 'owned-data'
    $null = & pwsh -NoLogo -NoProfile -NonInteractive -File $installScript -InstallDir $ownedInstall -DataRoot $ownedData
    if ($LASTEXITCODE -ne 0) { throw 'Owned installation fixture failed' }
    Set-Content -LiteralPath (Join-Path $ownedInstall 'notes.txt') -Value 'USER_FILE'
    Set-Content -LiteralPath (Join-Path $ownedData 'runtime.sqlite') -Value 'TEST_DB'
    Assert-DesktopCommandRejected $uninstallScript @('-InstallDir', $ownedInstall, '-DataRoot', $unowned, '-PurgeData') 'DESKTOP_DATA_ROOT_MISMATCH'
    Assert-DesktopCommandRejected $uninstallScript @('-InstallDir', $ownedInstall, '-PurgeData') 'DESKTOP_DATA_PURGE_REQUIRES_OWNERSHIP'
    $junction = Join-Path $ownedData 'foreign-link'
    $null = New-Item -ItemType Junction -Path $junction -Target $unowned
    try {
        Assert-DesktopCommandRejected $uninstallScript @('-InstallDir', $ownedInstall, '-DataRoot', $ownedData, '-PurgeData') 'DESKTOP_DATA_PURGE_UNSAFE_REPARSE_POINT'
        Assert-That ((Test-Path -LiteralPath (Join-Path $unowned 'sentinel.txt')) -and (Test-Path -LiteralPath (Join-Path $ownedInstall 'main.mjs'))) 'Refused purge preserves the installation and junction target'
    } finally {
        [IO.Directory]::Delete($junction, $false)
    }
    $null = & pwsh -NoLogo -NoProfile -NonInteractive -File $uninstallScript -InstallDir $ownedInstall -DataRoot $ownedData -PurgeData
    Assert-That ($LASTEXITCODE -eq 0 -and -not (Test-Path -LiteralPath $ownedData) -and -not (Test-Path -LiteralPath (Join-Path $ownedInstall 'main.mjs')) -and (Test-Path -LiteralPath (Join-Path $ownedInstall 'notes.txt'))) 'Explicit purge removes only owned data and retains unrelated install files'

    $legacyInstall = Join-Path $tmpRoot 'legacy-install'
    $legacyData = Join-Path $tmpRoot 'legacy-data'
    $null = & pwsh -NoLogo -NoProfile -NonInteractive -File $installScript -InstallDir $legacyInstall -DataRoot $legacyData
    if ($LASTEXITCODE -ne 0) { throw 'Legacy installation fixture failed' }
    @{schemaVersion=1; dataRoot=$legacyData} | ConvertTo-Json -Compress | Set-Content -LiteralPath (Join-Path $legacyInstall 'desktop-config.json') -Encoding utf8NoBOM
    Set-Content -LiteralPath (Join-Path $legacyData 'runtime.sqlite') -Value 'LEGACY_DB'
    Assert-DesktopCommandRejected $uninstallScript @('-InstallDir', $legacyInstall, '-DataRoot', $legacyData, '-PurgeData') 'DESKTOP_DATA_PURGE_REQUIRES_OWNERSHIP'
    $null = & pwsh -NoLogo -NoProfile -NonInteractive -File $uninstallScript -InstallDir $legacyInstall
    Assert-That ($LASTEXITCODE -eq 0 -and -not (Test-Path -LiteralPath $legacyInstall) -and (Test-Path -LiteralPath (Join-Path $legacyData 'runtime.sqlite'))) 'Legacy schema-1 uninstall preserves the configured data without a DataRoot override'
} finally {
    Remove-Item -LiteralPath $tmpRoot -Recurse -Force -ErrorAction SilentlyContinue
}

# 5. T-293: install-control-center.ps1 installs lockfile devDependencies (esbuild) before UI build, then prunes after build/test
$installerScriptPath = Join-Path $repoRoot 'scripts/install-control-center.ps1'
$installerText = [IO.File]::ReadAllText($installerScriptPath, [Text.UTF8Encoding]::new($false, $true))
$idxNpmCi = $installerText.IndexOf('& npm ci --no-fund --no-audit', [StringComparison]::Ordinal)
$idxNpmBuild = $installerText.IndexOf('& npm run build', [StringComparison]::Ordinal)
$idxNpmTest = $installerText.IndexOf('& npm test', [StringComparison]::Ordinal)
$idxNpmPrune = $installerText.IndexOf('& npm prune --omit=dev --no-fund --no-audit', [StringComparison]::Ordinal)
Assert-That (
    (-not $installerText.Contains('npm ci --omit=dev')) -and
    $idxNpmCi -gt 0 -and $idxNpmBuild -gt $idxNpmCi -and
    $idxNpmTest -gt $idxNpmBuild -and $idxNpmPrune -gt $idxNpmTest
) 'T-293: install-control-center.ps1 runs npm ci (with devDeps/esbuild) before build/test and npm prune --omit=dev after'

# T-296: Exercise provenance using a dependency-free synthetic plugin.
. (Join-Path $PSScriptRoot 'git-fixture-temp.ps1')
Import-Module (Join-Path $repoRoot 'scripts/lib/GitIdentity.psm1') -Force
$fixture = Join-Path ([IO.Path]::GetTempPath()) ('cc-provenance-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
New-GitFixtureTempDirectory $fixture
try {
    $source = Join-Path $fixture 'source'
    foreach ($subdir in 'scripts/lib','config','control-center/src','control-center/scripts') {
        [void][IO.Directory]::CreateDirectory((Join-Path $source $subdir))
    }
    Copy-Item -LiteralPath $installerScriptPath -Destination (Join-Path $source 'scripts/install-control-center.ps1')
    Copy-Item -LiteralPath (Join-Path $repoRoot 'scripts/lib/GitIdentity.psm1') -Destination (Join-Path $source 'scripts/lib/GitIdentity.psm1')
    Copy-Item -LiteralPath (Join-Path $repoRoot 'config/git-empty.config') -Destination (Join-Path $source 'config/git-empty.config')
    [IO.File]::WriteAllLines((Join-Path $source 'control-center/.gitignore'), [string[]]@('.env'))
    [IO.File]::WriteAllText((Join-Path $source 'control-center/src/runtime.mjs'), 'export const fixture = true;')
    [IO.File]::WriteAllText((Join-Path $source 'control-center/src/.env'), 'fixture-local-only')
    [IO.File]::WriteAllText((Join-Path $source 'control-center/package.json'), '{"name":"cc-provenance-fixture","version":"1.0.0","scripts":{"build":"node scripts/fixture-build.mjs"}}')
    [IO.File]::WriteAllText((Join-Path $source 'control-center/scripts/fixture-build.mjs'), 'import fs from "node:fs"; fs.mkdirSync("dist", { recursive: true }); fs.writeFileSync("dist/app.html", "<title>Fixture</title>");')

    foreach ($argsList in @(
        @('init','-q'),
        @('add','--','.'),
        @('-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-qm','fixture')
    )) {
        $run = Invoke-CleanGit -RepositoryRoot $source -Arguments $argsList -AllowLocks
        if ($run.ExitCode -ne 0) { throw 'Failed to initialize Control Center fixture repository' }
    }
    $head = (Invoke-CleanGit -RepositoryRoot $source -Arguments @('rev-parse','HEAD')).StdOut.Trim()
    foreach ($case in @(
        @{ Root = $source; Label = 'tracked'; Commit = $head; State = 'clean' },
        @{ Root = (Join-Path $source 'nested-export'); Label = 'export'; Commit = $null; State = 'unavailable' }
    )) {
        if ($case.Label -eq 'export') {
            [void][IO.Directory]::CreateDirectory($case.Root)
            Copy-Item -LiteralPath (Join-Path $source 'scripts') -Destination $case.Root -Recurse
            Copy-Item -LiteralPath (Join-Path $source 'control-center') -Destination $case.Root -Recurse
        }
        $destination = Join-Path $fixture $case.Label
        & pwsh -NoLogo -NoProfile -NonInteractive -File (Join-Path $case.Root 'scripts/install-control-center.ps1') -PluginDir $destination -V2Root $fixture -DevFolderRoot $fixture -KbRoot $fixture -HubRoot $fixture -SkipTests
        if ($LASTEXITCODE -ne 0) { throw "Control Center fixture installation failed: $($case.Label)" }
        $marker = Get-Content -Raw -LiteralPath (Join-Path $destination '.df-control-center-managed') | ConvertFrom-Json -AsHashtable
        $manifestPath = Join-Path $destination 'install-manifest.json'
        $manifest = Get-Content -Raw -LiteralPath $manifestPath | ConvertFrom-Json -AsHashtable
        Assert-That ($marker.sourceCommit -ceq $case.Commit -and $marker.sourceState -ceq $case.State) "T-296 $($case.Label) reports only its own Git provenance"
        Assert-That ($manifest.dependencyMode -ceq 'npm-install' -and $null -eq $manifest.testsPassed) "T-296 $($case.Label) marks fallback npm install and skipped tests"
        Assert-That ($marker.lockfileSha256 -ieq (Get-FileHash -LiteralPath (Join-Path $destination 'package-lock.json')).Hash -and
            $marker.lockfileSha256 -ceq $manifest.files['package-lock.json'] -and
            $marker.manifestSha256 -ieq (Get-FileHash -LiteralPath $manifestPath).Hash) "T-296 $($case.Label) hashes generated lockfile and manifest"
        if ($case.Label -eq 'tracked') {
            Assert-That (!(Test-Path -LiteralPath (Join-Path $destination 'src/.env')) -and !$manifest.files.Contains('src/.env')) 'T-296 excludes ignored files from repository installations'
        }
    }
    Rename-Item -LiteralPath (Join-Path $source 'config/git-empty.config') -NewName 'git-empty.disabled'
    $failedDestination = Join-Path $fixture 'broken-inventory'
    $failure = @(& pwsh -NoLogo -NoProfile -NonInteractive -File (Join-Path $source 'scripts/install-control-center.ps1') -PluginDir $failedDestination -V2Root $fixture -DevFolderRoot $fixture -KbRoot $fixture -HubRoot $fixture -SkipTests 2>&1)
    Assert-That ($LASTEXITCODE -ne 0 -and ($failure -join ' ') -match 'GIT_CLEAN_EMPTY_CONFIG_MISSING') 'T-296 repository installation refuses unverifiable source inventory'
    Assert-That (!(Test-Path -LiteralPath $failedDestination) -and
        @(Get-ChildItem -LiteralPath $fixture -Filter 'broken-inventory.staging.*' -Force).Count -eq 0) 'T-296 source inventory failure leaves no installed or staged files'
} finally {
    Remove-GitFixtureTempDirectory $fixture
}
