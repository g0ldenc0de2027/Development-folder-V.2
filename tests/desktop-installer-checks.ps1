#Requires -Version 7.6
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$repoRoot = Split-Path -Parent $PSScriptRoot
function Assert-That {
    param([bool]$Condition, [string]$Message)
    if (-not $Condition) { throw "FAIL: $Message" }
    Write-Output "PASS: $Message"
}


# An open handle models delayed cleanup on Windows without involving existing user data.
Import-Module (Join-Path $repoRoot 'scripts/lib/TempGuard.psm1') -ErrorAction Stop
$owned = New-DfOwnedTempDirectory -Prefix 'temp-guard-test'
$lockFile = Join-Path $owned.Payload 'held.lock'
$lock = [IO.File]::Open($lockFile, [IO.FileMode]::CreateNew, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None)
try {
    $marker = Join-Path $owned.Root '.df-temp-owner'
    [IO.File]::WriteAllText($marker, '00000000000000000000000000000000')
    try {
        $mismatch = $null
        try { Remove-DfOwnedTempDirectory -Directory $owned }
        catch { $mismatch = $_ }
        Assert-That ($null -ne $mismatch -and $mismatch.Exception.Message.Contains('TEMP_GUARD_OWNER_MISMATCH') -and
            (Test-Path -LiteralPath $owned.Payload)) 'Mismatched ownership blocks cleanup before touching the payload'
    } finally {
        [IO.File]::WriteAllText($marker, $owned.Token)
    }

    $other = New-DfOwnedTempDirectory -Prefix 'temp-guard-neighbor'
    try {
        $sentinel = Join-Path $other.Payload 'keep.txt'
        [IO.File]::WriteAllText($sentinel, 'KEEP')
        $junction = Join-Path $owned.Payload 'neighbor'
        $null = New-Item -ItemType Junction -Path $junction -Target $other.Payload
        try {
            $unsafe = $null
            try { Remove-DfOwnedTempDirectory -Directory $owned }
            catch { $unsafe = $_ }
            Assert-That ($null -ne $unsafe -and $unsafe.Exception.Message.Contains('TEMP_GUARD_UNSAFE_ENTRY') -and
                [IO.File]::ReadAllText($sentinel) -ceq 'KEEP') 'A reparse point stops cleanup before the neighboring payload is touched'
        } finally {
            [IO.Directory]::Delete($junction, $false)
        }
    } finally {
        Remove-DfOwnedTempDirectory -Directory $other
    }

    $cleanupError = $null
    try { Remove-DfOwnedTempDirectory -Directory $owned }
    catch { $cleanupError = $_ }
    Assert-That ($null -ne $cleanupError -and
        $cleanupError.Exception.Message.Contains('TEMP_GUARD_CLEANUP_FAILED') -and
        $cleanupError.Exception.Message.Contains($owned.Root) -and
        (Test-Path -LiteralPath (Join-Path $owned.Root '.df-temp-owner'))) 'Owned temp cleanup reports the blocked path and retains the ownership marker'

    $originalError = $null
    $diagnostics = [IO.StringWriter]::new()
    $previousStderr = [Console]::Error
    [Console]::SetError($diagnostics)
    try {
        try {
            try { throw 'SIMULATED_PRIMARY_FAILURE' }
            catch { $primaryError = $_; throw }
            finally { Remove-DfOwnedTempDirectory -Directory $owned -PrimaryError $primaryError }
        } catch { $originalError = $_ }
        Assert-That ($originalError.Exception.Message -ceq 'SIMULATED_PRIMARY_FAILURE' -and
            $diagnostics.ToString().Contains($owned.Root)) 'Primary error survives a second cleanup error with separate diagnostics'
    } finally {
        [Console]::SetError($previousStderr)
        $diagnostics.Dispose()
    }
} finally {
    $lock.Dispose()
    Remove-DfOwnedTempDirectory -Directory $owned
}
Assert-That (-not (Test-Path -LiteralPath $owned.Root)) 'Owned temp cleanup succeeds when the file handle is released'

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

    function Invoke-DesktopBuild([string]$Destination, [switch]$BuildExe, [string[]]$ExtraArgs = @(), [string]$ScriptOverride = '') {
        $targetScript = if ([string]::IsNullOrWhiteSpace($ScriptOverride)) { $buildScript } else { $ScriptOverride }
        $arguments = @('-OutDir', $Destination, '-Version', '1.0.0-test', '-Json')
        if ($BuildExe) { $arguments += '-BuildExe' }
        if ($ExtraArgs.Count -gt 0) { $arguments += $ExtraArgs }
        $errFile = Join-Path $tmpRoot ('build-stderr-' + [guid]::NewGuid().ToString('N') + '.log')
        try {
            $output = @(& pwsh -NoLogo -NoProfile -NonInteractive -File $targetScript @arguments 2>$errFile)
            $exitCode = $LASTEXITCODE
            if ($exitCode -ne 0) {
                $errText = if (Test-Path -LiteralPath $errFile) { [IO.File]::ReadAllText($errFile) } else { '' }
                throw ("Desktop packaging failed with exit code " + $exitCode + ": " + ($output -join "`n") + "`n" + $errText)
            }
            return ($output -join "`n") | ConvertFrom-Json
        } finally {
            Remove-Item -LiteralPath $errFile -Force -ErrorAction SilentlyContinue
        }
    }

    $outA = Join-Path $tmpRoot 'outA'
    $outB = Join-Path $tmpRoot 'outB'
    $iexpressAvail = $null -ne (Get-Command iexpress.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1)
    if ($iexpressAvail) {
        $manA = Invoke-DesktopBuild $outA -BuildExe
        Assert-That (@($manA.artifacts | Where-Object { $_.type -ceq 'windows_exe_setup' }).Count -eq 1) 'BuildExe generates self-contained Windows .exe setup with SHA-256 manifest'
        $outCyr = Join-Path $tmpRoot 'Релиз-тест'
        $manCyr = Invoke-DesktopBuild $outCyr -BuildExe
        Assert-That (@($manCyr.artifacts | Where-Object { $_.type -ceq 'windows_exe_setup' }).Count -eq 1) 'BuildExe exits 0 on Cyrillic OutDir without ACL failure in temp cleanup'
        $cyrExe = Join-Path $outCyr 'df-studio-desktop-1.0.0-test-setup.exe'
        $cyrInst = Join-Path $tmpRoot 'cyr-live-inst'
        $cyrData = Join-Path $tmpRoot 'cyr-live-data'
        $cyrProc = Start-Process -FilePath $cyrExe -ArgumentList @('-InstallDir', ('"' + $cyrInst + '"'), '-DataRoot', ('"' + $cyrData + '"')) -PassThru
        if (-not $cyrProc.WaitForExit(30000)) {
            if (-not $cyrProc.HasExited) { $cyrProc.Kill($true) }
            throw 'FAIL: setup.exe hung when executed from Cyrillic directory'
        }
        Assert-That ($cyrProc.ExitCode -eq 0 -and (Test-Path -LiteralPath (Join-Path $cyrInst 'desktop-config.json')) -and (Test-Path -LiteralPath (Join-Path $cyrInst 'src/main.mjs')) -and (Test-Path -LiteralPath (Join-Path $cyrInst 'df-studio-desktop.cmd'))) 'setup.exe executes cleanly directly from a Cyrillic path and installs payload'

        # Regression: setup.exe strips accidental literal outer quotes around CLI args
        $qInst = Join-Path $tmpRoot 'quoted-inst'
        $qData = Join-Path $tmpRoot 'quoted-data'
        $qProc = Start-Process -FilePath $cyrExe -ArgumentList @('-InstallDir', ('""' + $qInst + '""'), '-DataRoot', ('""' + $qData + '""')) -PassThru
        if (-not $qProc.WaitForExit(30000)) {
            if (-not $qProc.HasExited) { $qProc.Kill($true) }
            throw 'FAIL: setup.exe hung with extra outer quotes'
        }
        Assert-That ($qProc.ExitCode -eq 0 -and (Test-Path -LiteralPath (Join-Path $qInst 'desktop-config.json'))) 'setup.exe handles literal outer quotes around -InstallDir and -DataRoot'
    } else {
        $manA = Invoke-DesktopBuild $outA
    }
    $builderSrc = [IO.File]::ReadAllText($buildScript)
    Assert-That ($builderSrc.Contains('System.Windows.Forms.Form') -and $builderSrc.Contains('if ($args.Count -gt 0)') -and $builderSrc.Contains('Desktop launch URL:')) 'Installer includes interactive WinForms wizard (double-click) and auto-open launch URL launcher'
    $manB = Invoke-DesktopBuild $outB
    Assert-That ($manA.artifacts[0].sha256 -ceq $manB.artifacts[0].sha256 -and (Test-Path -LiteralPath (Join-Path $outA 'SHA256SUMS.txt'))) 'Desktop build produces deterministic reproducible ZIP SHA-256 across builds'

    # P10 (Wave 3): Desktop installer honesty (edition, uiBundled, -RequireUiBundle)
    # Run BEFORE -RebuildUi so initially clean checkouts still execute the shell-only assertions.
    $tmpUiHtml = Join-Path $tmpRoot 'fake-ui.html'
    [IO.File]::WriteAllText($tmpUiHtml, '<!doctype html><title>UI</title>')
    $outFullUi = Join-Path $tmpRoot 'out-full-ui'
    $p10ErrFile = Join-Path $tmpRoot ('p10-stderr-' + [guid]::NewGuid().ToString('N') + '.log')
    try {
        $p10Out = @(& pwsh -NoLogo -NoProfile -NonInteractive -File $buildScript -OutDir $outFullUi -Version '1.0.0-p10' -UiBundlePath $tmpUiHtml -RequireUiBundle -Json 2>$p10ErrFile)
        $p10Exit = $LASTEXITCODE
        $manFullUi = if ($p10Exit -eq 0) { ($p10Out -join "`n") | ConvertFrom-Json } else { $null }
    } finally {
        Remove-Item -LiteralPath $p10ErrFile -Force -ErrorAction SilentlyContinue
    }
    Assert-That ($p10Exit -eq 0 -and $null -ne $manFullUi -and $manFullUi.edition -ceq 'full-with-ui' -and $manFullUi.uiBundled -eq $true) 'P10: build-desktop-installer records edition=full-with-ui and uiBundled=true when UI bundle is included'
    if (-not (Test-Path -LiteralPath (Join-Path $repoRoot 'control-center/dist/app.html') -PathType Leaf)) {
        Assert-That ($manB.edition -ceq 'shell-only' -and $manB.uiBundled -eq $false) 'P10: build-desktop-installer marks package without bundled UI honestly as shell-only'
        $reqUiOut = @(& pwsh -NoLogo -NoProfile -NonInteractive -File $buildScript -OutDir (Join-Path $tmpRoot 'out-req-fail') -Version '1.0.0-p10' -RequireUiBundle -Json 2>&1)
        Assert-That ($LASTEXITCODE -ne 0 -and ($reqUiOut -join "`n").Contains('INSTALLER_UI_BUNDLE_REQUIRED')) 'P10: build-desktop-installer -RequireUiBundle fails closed when UI bundle is absent'
    }

    # T-574 regression (deterministic stderr producer + -RebuildUi):
    # Prove Invoke-DesktopBuild isolates non-empty stderr noise (e.g. npm notice) from JSON stdout.
    $noisyWrapper = Join-Path $tmpRoot 'noisy-build-wrapper.ps1'
    $wrapperCode = @"
[Console]::Error.WriteLine('npm notice deterministic stderr noise for T-574')
& pwsh -NoLogo -NoProfile -NonInteractive -File '$($buildScript.Replace("'", "''"))' @args
exit `$LASTEXITCODE
"@
    [IO.File]::WriteAllText($noisyWrapper, $wrapperCode)
    $outNoisy = Join-Path $tmpRoot 'out-noisy-stderr'
    $manNoisy = Invoke-DesktopBuild $outNoisy -ScriptOverride $noisyWrapper -ExtraArgs @('-UiBundlePath', $tmpUiHtml)
    Assert-That ($null -ne $manNoisy -and $manNoisy.edition -ceq 'full-with-ui' -and $manNoisy.uiBundled -eq $true -and @($manNoisy.artifacts).Count -ge 1) 'T-574: Invoke-DesktopBuild isolates deterministic non-empty stderr from JSON stdout'

    $outRebuild = Join-Path $tmpRoot 'out-rebuild-ui'
    $manRebuild = Invoke-DesktopBuild $outRebuild -ExtraArgs @('-RebuildUi')
    $hasUiBundleAfterRebuild = Test-Path -LiteralPath (Join-Path $repoRoot 'control-center/dist/app.html') -PathType Leaf
    $expectedEdition = if ($hasUiBundleAfterRebuild) { 'full-with-ui' } else { 'shell-only' }
    Assert-That ($null -ne $manRebuild -and $manRebuild.edition -ceq $expectedEdition -and $manRebuild.uiBundled -eq $hasUiBundleAfterRebuild -and @($manRebuild.artifacts).Count -ge 1) 'T-574: build-desktop-installer -RebuildUi -Json returns valid manifest matching bundle presence'


    # Exercise the builder's exit contract with a handle held until the child process exits.
    $faultSource = Join-Path $tmpRoot 'fault-source'
    foreach ($subdir in @('scripts/lib', 'desktop/src', 'config')) {
        [IO.Directory]::CreateDirectory((Join-Path $faultSource $subdir)) | Out-Null
    }
    foreach ($relative in @('scripts/lib/TempGuard.psm1', 'scripts/lib/GitIdentity.psm1',
        'desktop/package.json', 'desktop/src/main.mjs', 'config/git-empty.config')) {
        Copy-Item -LiteralPath (Join-Path $repoRoot $relative) -Destination (Join-Path $faultSource $relative)
    }

    $fixtureBuilder = Join-Path $faultSource 'scripts/build-desktop-installer.ps1'
    $sourceText = [IO.File]::ReadAllText($buildScript)
    $injectionPoint = '    $manifest = [ordered]@{'
    if ([regex]::Matches($sourceText, [regex]::Escape($injectionPoint)).Count -ne 1) { throw 'Builder fault injection anchor changed' }
    $holdHandle = '    $fixtureHold = [IO.File]::Open((Join-Path $stagingDir ''fixture.lock''), [IO.FileMode]::CreateNew, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None)'
    [IO.File]::WriteAllText($fixtureBuilder, $sourceText.Replace($injectionPoint, $holdHandle + "`n" + $injectionPoint))

    $baseTemp = $env:TEMP
    $baseTmp = $env:TMP
    try {
        $env:TEMP = $tmpRoot
        $env:TMP = $tmpRoot
        $failure = @(& pwsh -NoLogo -NoProfile -NonInteractive -File $fixtureBuilder -OutDir (Join-Path $tmpRoot 'fault-out') -Json 2>&1)
        $faultExit = $LASTEXITCODE
    } finally {
        $env:TEMP = $baseTemp
        $env:TMP = $baseTmp
    }
    $leftovers = @(Get-ChildItem -LiteralPath $tmpRoot -Directory -Filter 'df-desktop-stage-*')
    Assert-That ($leftovers.Count -eq 1) 'Desktop cleanup fault retains one owned staging directory'
    $retained = $leftovers[0]
    try {
        $text = $failure -join "`n"
        Assert-That ($faultExit -ne 0 -and $text.Contains('TEMP_GUARD_CLEANUP_FAILED') -and
            $text.Contains($retained.Name) -and $text -notmatch '"schemaVersion"') 'Desktop reports cleanup failure without emitting a success manifest'
    } finally {
        $fixtureToken = [IO.File]::ReadAllText((Join-Path $retained.FullName '.df-temp-owner'))
        Remove-DfOwnedTempDirectory -Directory ([pscustomobject]@{
            Root = $retained.FullName; Parent = $tmpRoot; Name = $retained.Name; Token = $fixtureToken
        })
    }

    # 4. Clean-room extract -> nested DataRoot blocked -> install -> verify installed runtime works & config preserved -> uninstall
    $unzipDir = Join-Path $tmpRoot 'unpacked'
    [IO.Compression.ZipFile]::ExtractToDirectory((Join-Path $outA $manA.artifacts[0].path), $unzipDir)
    Assert-That (-not (Test-Path -LiteralPath (Join-Path $unzipDir '.df-temp-owner'))) 'Temporary ownership metadata stays out of the Desktop package'
    # T-325: do not exercise the destructive legacy script, even in a fixture.
    foreach ($name in 'install.ps1', 'uninstall.ps1') {
        $scriptText = [IO.File]::ReadAllText((Join-Path $unzipDir $name))
        Assert-That ($scriptText -notmatch '(?im)\bRemove-Item\b[^\r\n]*-Recurse\b' -and
            $scriptText -notmatch '(?im)\[IO\.Directory\]::Delete\([^\r\n]*\$true') "No recursive removal in packaged $name"
    }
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
    $installedMain = (Join-Path $installDir 'src/main.mjs').Replace('\', '/')
    $userDataJson = $userDataDir | ConvertTo-Json -Compress
    $smokeCode = "import { pathToFileURL } from 'node:url'; const m = await import(pathToFileURL('$installedMain').href); const s = m.createDesktopServer({ dataRoot: $userDataJson }); await s.listen(); try { const r = await fetch('http://' + s.host + ':' + s.port + '/api/health', { headers: { Authorization: 'Bearer ' + s.token } }); if (r.status !== 200) process.exit(2); } finally { await s.close(); }"
    $smokeCode | & node --input-type=module -
    if ($LASTEXITCODE -ne 0) { throw 'Installed desktop main.mjs health smoke failed' }
    $null = & pwsh -NoLogo -NoProfile -NonInteractive -File (Join-Path $unzipDir 'uninstall.ps1') -InstallDir $installDir -DataRoot $userDataDir
    Assert-That (-not (Test-Path -LiteralPath $installDir) -and (Test-Path -LiteralPath (Join-Path $userDataDir 'runtime.sqlite'))) 'Clean-room install -> live health launch -> uninstall removes app while preserving user NTFS runtime.sqlite'
    $repeatUninstall = (& pwsh -NoLogo -NoProfile -NonInteractive -File (Join-Path $unzipDir 'uninstall.ps1') -InstallDir $installDir) | ConvertFrom-Json
    Assert-That ($LASTEXITCODE -eq 0 -and $repeatUninstall.status -ceq 'already_uninstalled' -and $repeatUninstall.dataPreserved -eq $true -and -not $repeatUninstall.installDirPreserved) 'I01: repeated Desktop uninstall is idempotent cleanly without -PurgeData'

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
        Assert-That ((Test-Path -LiteralPath (Join-Path $unowned 'sentinel.txt')) -and (Test-Path -LiteralPath (Join-Path $ownedInstall 'src/main.mjs'))) 'Refused purge preserves the installation and junction target'
    } finally {
        [IO.Directory]::Delete($junction, $false)
    }
    $null = & pwsh -NoLogo -NoProfile -NonInteractive -File $uninstallScript -InstallDir $ownedInstall -DataRoot $ownedData -PurgeData
    Assert-That ($LASTEXITCODE -eq 0 -and -not (Test-Path -LiteralPath $ownedData) -and -not (Test-Path -LiteralPath (Join-Path $ownedInstall 'src/main.mjs')) -and (Test-Path -LiteralPath (Join-Path $ownedInstall 'notes.txt'))) 'Explicit purge removes only owned data and retains unrelated install files'

    # T-325. All invocations use the files extracted from this build in the owned fixture.
    $app = Join-Path $tmpRoot 'desktop проверка'
    $data = Join-Path $tmpRoot 'data проверка'
    $argsInstall = @('-InstallDir', $app, '-DataRoot', $data)
    $argsPurge = $argsInstall + '-PurgeData'
    function Install-DesktopFixture {
        $result = & pwsh -NoLogo -NoProfile -NonInteractive -File $installScript @argsInstall
        if ($LASTEXITCODE -ne 0 -or ($result | ConvertFrom-Json).status -cne 'installed') {
            throw 'Desktop fixture installation failed'
        }
    }
    Install-DesktopFixture

    # T-605: Concurrent install.ps1 must fail closed with DESKTOP_INSTALL_MUTEX_TIMEOUT while mutex is held
    $mutexFullInst = [IO.Path]::TrimEndingDirectorySeparator([IO.Path]::GetFullPath($app))
    $mutexHash = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([Text.Encoding]::UTF8.GetBytes($mutexFullInst.ToLowerInvariant()))).Substring(0, 24)
    $mutexName = "Local\DFStudioDesktopInstall_$mutexHash"
    $heldMutex = [Threading.Mutex]::new($true, $mutexName)
    $prevMutexTimeout = $env:DF_DESKTOP_INSTALL_MUTEX_TIMEOUT_MS
    try {
        $env:DF_DESKTOP_INSTALL_MUTEX_TIMEOUT_MS = '300'
        Assert-DesktopCommandRejected $installScript $argsInstall 'DESKTOP_INSTALL_MUTEX_TIMEOUT'
    } finally {
        if ($null -eq $prevMutexTimeout) { Remove-Item Env:DF_DESKTOP_INSTALL_MUTEX_TIMEOUT_MS -ErrorAction SilentlyContinue }
        else { $env:DF_DESKTOP_INSTALL_MUTEX_TIMEOUT_MS = $prevMutexTimeout }
        $heldMutex.ReleaseMutex()
        $heldMutex.Dispose()
    }
    Install-DesktopFixture
    $configPath = Join-Path $app 'desktop-config.json'
    $savedConfig = [IO.File]::ReadAllText($configPath)
    $saved = $savedConfig | ConvertFrom-Json -AsHashtable
    $expectedProgramFiles = [Collections.Generic.List[string]]::new()
    $expectedProgramFiles.AddRange([string[]]@('src/main.mjs', 'package.json', 'df-studio-desktop.cmd'))
    if (Test-Path -LiteralPath (Join-Path $unzipDir 'ui/app.html') -PathType Leaf) {
        $expectedProgramFiles.Add('ui/app.html')
    }
    if (Test-Path -LiteralPath (Join-Path $unzipDir 'ui/token-watch.html') -PathType Leaf) {
        $expectedProgramFiles.Add('ui/token-watch.html')
    }
    $allProgramHashesMatch = ($saved.programSha256.Count -eq $expectedProgramFiles.Count)
    if ($allProgramHashesMatch) {
        foreach ($rel in $expectedProgramFiles) {
            if (-not $saved.programSha256.ContainsKey($rel)) { $allProgramHashesMatch = $false; break }
            $actualHash = (Get-FileHash -LiteralPath (Join-Path $app $rel) -Algorithm SHA256).Hash
            if ($saved.programSha256[$rel] -ine $actualHash) { $allProgramHashesMatch = $false; break }
        }
    }
    Assert-That $allProgramHashesMatch 'Desktop records hashes for each installed program file'
    $database = Join-Path $data 'runtime.sqlite'
    [IO.File]::WriteAllText($database, 'DB_KEEP')
    Install-DesktopFixture
    Assert-That ([IO.File]::ReadAllText($configPath) -ceq $savedConfig -and
        [IO.File]::ReadAllText($database) -ceq 'DB_KEEP') 'Reinstall retains ownership and the database'
    $mainPath = Join-Path $app 'src/main.mjs'
    $savedMain = [IO.File]::ReadAllBytes($mainPath)
    function Assert-DesktopFixtureIntact {
        if ([IO.File]::ReadAllText($database) -cne 'DB_KEEP' -or
            [IO.File]::ReadAllText($configPath) -cne $savedConfig -or
            (Get-FileHash -LiteralPath $mainPath).Hash -cne $saved.programSha256['src/main.mjs'] -or
            -not [IO.File]::Exists((Join-Path $data '.df-studio-desktop-data.json')) -or
            -not [IO.Directory]::Exists((Join-Path $data 'config')) -or
            -not [IO.Directory]::Exists((Join-Path $data 'logs'))) {
            throw 'Refused action must leave the app, config, database and ownership marker intact'
        }
    }
    Assert-DesktopCommandRejected $installScript @('-InstallDir', $app, '-DataRoot', $unowned) 'DESKTOP_DATA_ROOT_MISMATCH'
    $dataMarker = Join-Path $data '.df-studio-desktop-data.json'
    $markerText = [IO.File]::ReadAllText($dataMarker)
    $foreignMarker = $markerText | ConvertFrom-Json -AsHashtable
    $foreignMarker.installationId = [guid]::NewGuid().ToString('N')
    [IO.File]::WriteAllText($dataMarker, ($foreignMarker | ConvertTo-Json -Compress))
    Assert-DesktopCommandRejected $uninstallScript $argsPurge 'DESKTOP_DATA_PURGE_REQUIRES_OWNERSHIP'
    Assert-DesktopFixtureIntact
    [IO.File]::WriteAllText($dataMarker, $markerText)
    $annotated = $savedConfig | ConvertFrom-Json -AsHashtable
    $annotated['notes'] = 'USER_SETTING'
    $custom = $annotated | ConvertTo-Json -Depth 4 -Compress
    [IO.File]::WriteAllText($configPath, $custom)
    Assert-DesktopCommandRejected $uninstallScript $argsPurge 'DESKTOP_INSTALLATION_NOT_OWNED'
    Assert-That ([IO.File]::ReadAllText($configPath) -ceq $custom) 'Unknown configuration is preserved'
    [IO.File]::WriteAllText($configPath, $savedConfig)
    Assert-DesktopFixtureIntact
    foreach ($relative in 'keep.txt','logs/notes.log','config/settings.json','runtime.sqlite.extra') {
        $sentinel = Join-Path $data $relative
        [IO.File]::WriteAllText($sentinel, 'LEAVE_ME')
        Assert-DesktopCommandRejected $uninstallScript $argsPurge 'DESKTOP_DATA_PURGE_UNOWNED_CONTENT'
        Assert-DesktopFixtureIntact
        Assert-That ([IO.File]::ReadAllText($sentinel) -ceq 'LEAVE_ME') "Purge leaves unrelated $relative intact"
        [IO.File]::Delete($sentinel)
    }
    $unexpected = Join-Path $data 'runtime.sqlite-wal'
    $null = [IO.Directory]::CreateDirectory($unexpected)
    Assert-DesktopCommandRejected $uninstallScript $argsPurge 'DESKTOP_DATA_PURGE_UNOWNED_CONTENT'
    Assert-DesktopFixtureIntact
    [IO.Directory]::Delete($unexpected, $false)
    [IO.File]::WriteAllText($mainPath, 'EDIT_KEEP')
    Assert-DesktopCommandRejected $installScript $argsInstall 'DESKTOP_PROGRAM_FILE_CHANGED'
    Assert-DesktopCommandRejected $uninstallScript $argsPurge 'DESKTOP_PROGRAM_FILE_CHANGED'
    Assert-That ([IO.File]::ReadAllText($mainPath) -ceq 'EDIT_KEEP' -and
        [IO.File]::ReadAllText($database) -ceq 'DB_KEEP') 'Modified program files are neither replaced nor removed'
    $legacyConfig = @{schemaVersion=1; dataRoot=$data} | ConvertTo-Json -Compress
    [IO.File]::WriteAllText($configPath, $legacyConfig)
    Assert-DesktopCommandRejected $uninstallScript @('-InstallDir', $app) 'DESKTOP_PROGRAM_FILE_CHANGED'
    [IO.File]::WriteAllText($configPath, $savedConfig)
    [IO.File]::WriteAllBytes($mainPath, $savedMain)
    Assert-DesktopFixtureIntact
    [IO.File]::WriteAllText($unexpected, 'FIXTURE_WAL')
    $result = & pwsh -NoLogo -NoProfile -NonInteractive -File $uninstallScript @argsPurge
    Assert-That ($LASTEXITCODE -eq 0 -and ($result | ConvertFrom-Json).dataPreserved -eq $false -and
        -not (Test-Path -LiteralPath $app) -and -not (Test-Path -LiteralPath $data)) 'Explicit purge removes reserved SQLite files and empty owned directories'

    $legacyInstall = Join-Path $tmpRoot 'legacy-install'
    $legacyData = Join-Path $tmpRoot 'legacy-data'
    $null = & pwsh -NoLogo -NoProfile -NonInteractive -File $installScript -InstallDir $legacyInstall -DataRoot $legacyData
    if ($LASTEXITCODE -ne 0) { throw 'Legacy installation fixture failed' }
    @{schemaVersion=1; dataRoot=$legacyData} | ConvertTo-Json -Compress | Set-Content -LiteralPath (Join-Path $legacyInstall 'desktop-config.json') -Encoding utf8NoBOM
    Set-Content -LiteralPath (Join-Path $legacyData 'runtime.sqlite') -Value 'LEGACY_DB'
    Assert-DesktopCommandRejected $uninstallScript @('-InstallDir', $legacyInstall, '-DataRoot', $legacyData, '-PurgeData') 'DESKTOP_DATA_PURGE_REQUIRES_OWNERSHIP'
    $null = & pwsh -NoLogo -NoProfile -NonInteractive -File $uninstallScript -InstallDir $legacyInstall
    Assert-That ($LASTEXITCODE -eq 0 -and -not (Test-Path -LiteralPath $legacyInstall) -and (Test-Path -LiteralPath (Join-Path $legacyData 'runtime.sqlite'))) 'Legacy schema-1 uninstall preserves the configured data without a DataRoot override'

    # I04, NEW-03, NEW-05: unpacked ZIP supports npm run check + bundled UI, atomic publish preserves prior build on fault, and versioned manifests stay independent
    Push-Location $unzipDir
    try {
        & npm run check | Out-Null
        Assert-That ($LASTEXITCODE -eq 0) 'I04: npm run check exits 0 inside unpacked Desktop package'
        $bundleBootData = Join-Path $tmpRoot 'bundle-boot-data'
        $bundleBootJs = @"
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
const mod = await import(pathToFileURL(process.env.DF_BUNDLE_MAIN).href);
const srv = mod.createDesktopServer({ dataRoot: process.env.DF_BUNDLE_DATA });
await srv.listen();
try {
  const base = 'http://' + srv.host + ':' + srv.port;
  const headers = { Authorization: 'Bearer ' + srv.token, 'Content-Type': 'application/json' };
  const h = await (await fetch(base + '/api/health', { headers })).json();
  assert.equal(h.ok, true);
  const d = await (await fetch(base + '/api/ui/tool', { method: 'POST', headers, body: JSON.stringify({ name: 'app_get_dashboard', arguments: {} }) })).json();
  assert.equal(d.ok, true);
  assert.ok(Array.isArray(d.structuredContent?.hostCapabilities?.kbActions));
  console.log('BUNDLED_DESKTOP_BOOT=PASS');
} finally { await srv.close(); }
"@
        $prevBM = $env:DF_BUNDLE_MAIN; $prevBD = $env:DF_BUNDLE_DATA
        try {
            $env:DF_BUNDLE_MAIN = Join-Path $unzipDir 'src/main.mjs'
            $env:DF_BUNDLE_DATA = $bundleBootData
            $bundleOut = $bundleBootJs | & node --input-type=module - 2>&1
        } finally {
            if ($null -eq $prevBM) { Remove-Item Env:DF_BUNDLE_MAIN -ErrorAction SilentlyContinue } else { $env:DF_BUNDLE_MAIN = $prevBM }
            if ($null -eq $prevBD) { Remove-Item Env:DF_BUNDLE_DATA -ErrorAction SilentlyContinue } else { $env:DF_BUNDLE_DATA = $prevBD }
        }
        Assert-That ($LASTEXITCODE -eq 0 -and ($bundleOut -join "`n") -match 'BUNDLED_DESKTOP_BOOT=PASS') 'Bundled src/main.mjs boots standalone outside repo and serves /api/health + app_get_dashboard'
    } finally {
        Pop-Location
    }
    $uiFixtureHtml = Join-Path $tmpRoot 'mock-app.html'
    [IO.File]::WriteAllText($uiFixtureHtml, '<!doctype html><html><body>Mock UI</body></html>')
    $v1Out = Join-Path $tmpRoot 'versioned-out'
    $v1Man = & pwsh -NoLogo -NoProfile -NonInteractive -File $buildScript -OutDir $v1Out -Version '1.0.0' -UiBundlePath $uiFixtureHtml -Json | ConvertFrom-Json
    $v2Man = & pwsh -NoLogo -NoProfile -NonInteractive -File $buildScript -OutDir $v1Out -Version '1.0.1' -UiBundlePath $uiFixtureHtml -Json | ConvertFrom-Json
    Assert-That (
        (Test-Path -LiteralPath (Join-Path $v1Out 'df-studio-desktop-1.0.0-manifest.json')) -and
        (Test-Path -LiteralPath (Join-Path $v1Out 'df-studio-desktop-1.0.0-SHA256SUMS.txt')) -and
        (Test-Path -LiteralPath (Join-Path $v1Out 'df-studio-desktop-1.0.1-manifest.json')) -and
        (Test-Path -LiteralPath (Join-Path $v1Out 'df-studio-desktop-1.0.1-SHA256SUMS.txt'))
    ) 'NEW-05: two adjacent versions keep independent versioned manifests and SHA256SUMS'
    $v1ZipUnpack = Join-Path $tmpRoot 'v1-unpack'
    [IO.Compression.ZipFile]::ExtractToDirectory((Join-Path $v1Out $v1Man.artifacts[0].path), $v1ZipUnpack)
    Assert-That (
        (Test-Path -LiteralPath (Join-Path $v1ZipUnpack 'ui/app.html')) -and
        ([IO.File]::ReadAllText((Join-Path $v1ZipUnpack 'df-studio-desktop.cmd')) -match 'DF_DESKTOP_UI_BUNDLE')
    ) 'I04: Desktop package bundles ui/app.html and wires DF_DESKTOP_UI_BUNDLE in launcher'
    $v1InstallDir = Join-Path $tmpRoot 'v1-install'
    $v1DataDir = Join-Path $tmpRoot 'v1-data'
    $null = & pwsh -NoLogo -NoProfile -NonInteractive -File (Join-Path $v1ZipUnpack 'install.ps1') -InstallDir $v1InstallDir -DataRoot $v1DataDir
    if ($LASTEXITCODE -ne 0) { throw 'Bundled UI installation fixture failed' }
    $v1Cfg = ([IO.File]::ReadAllText((Join-Path $v1InstallDir 'desktop-config.json')) | ConvertFrom-Json -AsHashtable)
    $v1HashOk = ($v1Cfg.programSha256.Count -eq 4 -and $v1Cfg.programSha256.ContainsKey('ui/app.html'))
    if ($v1HashOk) {
        $v1UiHash = (Get-FileHash -LiteralPath (Join-Path $v1InstallDir 'ui/app.html') -Algorithm SHA256).Hash
        $v1HashOk = ($v1Cfg.programSha256['ui/app.html'] -ieq $v1UiHash)
    }
    Assert-That $v1HashOk 'I04: bundled ui/app.html installation records all 4 programSha256 hashes'
    $null = & pwsh -NoLogo -NoProfile -NonInteractive -File (Join-Path $v1ZipUnpack 'uninstall.ps1') -InstallDir $v1InstallDir -DataRoot $v1DataDir
    if ($LASTEXITCODE -ne 0) { throw 'Bundled UI uninstallation fixture failed' }
    $prevZipBytes = [IO.File]::ReadAllBytes((Join-Path $v1Out $v2Man.artifacts[0].path))
    $missingUiOk = $false
    try {
        & pwsh -NoLogo -NoProfile -NonInteractive -File $buildScript -OutDir $v1Out -Version '1.0.1' -UiBundlePath (Join-Path $tmpRoot 'missing-app.html') | Out-Null
        $missingUiOk = ($LASTEXITCODE -eq 0)
    } catch { $missingUiOk = $false }
    $afterZipBytes = [IO.File]::ReadAllBytes((Join-Path $v1Out $v2Man.artifacts[0].path))
    Assert-That ((-not $missingUiOk) -and ([Convert]::ToBase64String($prevZipBytes) -ceq [Convert]::ToBase64String($afterZipBytes))) 'NEW-03: failed build leaves previously published ZIP and manifest intact'

    # Audit A3 Wave D (T-454) D02: locked ui/app.html rolls back atomically, retry succeeds without manual cleanup, and mid-switch journal recovers cleanly
    $d02Inst = Join-Path $tmpRoot 'd02-install'
    $d02Data = Join-Path $tmpRoot 'd02-data'
    $null = & pwsh -NoLogo -NoProfile -NonInteractive -File (Join-Path $v1ZipUnpack 'install.ps1') -InstallDir $d02Inst -DataRoot $d02Data
    if ($LASTEXITCODE -ne 0) { throw 'D02 initial install failed' }
    [IO.File]::WriteAllText((Join-Path $d02Data 'runtime.sqlite'), 'D02_USER_DB')
    $origMainHash = (Get-FileHash -LiteralPath (Join-Path $d02Inst 'src/main.mjs') -Algorithm SHA256).Hash
    $origUiHash = (Get-FileHash -LiteralPath (Join-Path $d02Inst 'ui/app.html') -Algorithm SHA256).Hash

    $candUnpack = Join-Path $tmpRoot 'd02-cand'
    Copy-Item -LiteralPath $v1ZipUnpack -Destination $candUnpack -Recurse -Force
    $candMainPath = Join-Path $candUnpack 'src/main.mjs'
    [IO.File]::AppendAllText($candMainPath, "`n// D02 upgrade marker`n")
    $candUiPath = Join-Path $candUnpack 'ui/app.html'
    [IO.File]::AppendAllText($candUiPath, "`n<!-- D02 ui upgrade -->`n")
    $candMainHash = (Get-FileHash -LiteralPath $candMainPath -Algorithm SHA256).Hash

    $uiLock = [IO.File]::Open((Join-Path $d02Inst 'ui/app.html'), [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)
    try {
        $PSNativeCommandUseErrorActionPreference = $false
        $lockFailOut = @(& pwsh -NoLogo -NoProfile -NonInteractive -File (Join-Path $candUnpack 'install.ps1') -InstallDir $d02Inst -DataRoot $d02Data 2>&1)
        $lockFailExit = $LASTEXITCODE
    } finally {
        $uiLock.Dispose()
    }
    Assert-That (
        $lockFailExit -ne 0 -and
        ($lockFailOut -join ' ') -match 'DESKTOP_UPGRADE_ROLLED_BACK' -and
        (Get-FileHash -LiteralPath (Join-Path $d02Inst 'src/main.mjs') -Algorithm SHA256).Hash -ieq $origMainHash -and
        (Get-FileHash -LiteralPath (Join-Path $d02Inst 'ui/app.html') -Algorithm SHA256).Hash -ieq $origUiHash -and
        [IO.File]::ReadAllText((Join-Path $d02Data 'runtime.sqlite')) -ceq 'D02_USER_DB' -and
        -not [IO.File]::Exists((Join-Path $d02Inst '.df-install-journal.json'))
    ) 'D02: upgrade blocked by locked ui/app.html rolls back atomically and preserves prior version and user DB'

    $retryOut = @(& pwsh -NoLogo -NoProfile -NonInteractive -File (Join-Path $candUnpack 'install.ps1') -InstallDir $d02Inst -DataRoot $d02Data 2>&1)
    Assert-That (
        $LASTEXITCODE -eq 0 -and
        ($retryOut -join ' ') -match '"status":"installed"' -and
        (Get-FileHash -LiteralPath (Join-Path $d02Inst 'src/main.mjs') -Algorithm SHA256).Hash -ieq $candMainHash -and
        [IO.File]::ReadAllText((Join-Path $d02Data 'runtime.sqlite')) -ceq 'D02_USER_DB'
    ) 'D02: retrying upgrade after releasing lock succeeds cleanly without manual deletion'

    # Simulate interrupted mid-switch journal (partial write on src/main.mjs) and verify recovery restores valid previous slot
    $slotDirs = @(Get-ChildItem -LiteralPath (Join-Path $d02Inst '.versions') -Directory -Force | Sort-Object LastWriteTimeUtc)
    $prevSlotDir = $slotDirs[0]
    $prevCfgText = [IO.File]::ReadAllText((Join-Path $prevSlotDir.FullName 'desktop-config.json'))
    $prevCfgObj = $prevCfgText | ConvertFrom-Json -AsHashtable
    $curCfgObj = [IO.File]::ReadAllText((Join-Path $d02Inst 'desktop-config.json')) | ConvertFrom-Json -AsHashtable
    $fakeJournal = [ordered]@{
        schemaVersion  = 1
        state          = 'switching'
        installationId = $curCfgObj.installationId
        dataRoot       = $d02Data
        previousSlot   = [ordered]@{ slotId = $prevSlotDir.Name; programSha256 = $prevCfgObj.programSha256; configJson = $prevCfgText }
        targetSlot     = [ordered]@{ slotId = '000000000000000000000000'; programSha256 = $curCfgObj.programSha256; configJson = '' }
    }
    [IO.File]::WriteAllText((Join-Path $d02Inst '.df-install-journal.json'), ($fakeJournal | ConvertTo-Json -Depth 6 -Compress))
    [IO.File]::WriteAllText((Join-Path $d02Inst 'src/main.mjs'), 'PARTIAL_CRASH_WRITE')
    $recoverOut = @(& pwsh -NoLogo -NoProfile -NonInteractive -File (Join-Path $candUnpack 'install.ps1') -InstallDir $d02Inst -DataRoot $d02Data 2>&1)
    Assert-That (
        $LASTEXITCODE -eq 0 -and
        -not [IO.File]::Exists((Join-Path $d02Inst '.df-install-journal.json')) -and
        (Get-FileHash -LiteralPath (Join-Path $d02Inst 'src/main.mjs') -Algorithm SHA256).Hash -ieq $candMainHash
    ) 'D02: interrupted switching journal recovers cleanly and completes retry upgrade'
    $null = & pwsh -NoLogo -NoProfile -NonInteractive -File (Join-Path $candUnpack 'uninstall.ps1') -InstallDir $d02Inst -DataRoot $d02Data
    Assert-That ($LASTEXITCODE -eq 0 -and -not (Test-Path -LiteralPath $d02Inst) -and [IO.File]::Exists((Join-Path $d02Data 'runtime.sqlite'))) 'D02: uninstall removes version slots and preserves user data'

    # Audit A3 Wave D (T-454) D04: control-center package.json exposes setup:dev and README documents ds:generate before build
    $ccPkg = [IO.File]::ReadAllText((Join-Path $repoRoot 'control-center/package.json')) | ConvertFrom-Json
    $ccReadme = [IO.File]::ReadAllText((Join-Path $repoRoot 'control-center/README.md'))
    Assert-That (
        $ccPkg.scripts.'setup:dev' -match 'ds:generate.*ds:check.*build.*test' -and
        $ccReadme.IndexOf('npm run ds:generate') -gt 0 -and
        $ccReadme.IndexOf('npm run ds:generate') -lt $ccReadme.IndexOf('npm run build')
    ) 'D04: setup:dev script and README match CI sequence (ds:generate -> ds:check -> build -> test)'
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
$idxDsGenerate = $installerText.IndexOf('& npm run ds:generate', [StringComparison]::Ordinal)
$idxSetV2Root = $installerText.IndexOf('$env:DF_CONTROL_V2_ROOT = $repoRoot', [StringComparison]::Ordinal)
Assert-That (
    (-not $installerText.Contains('npm ci --omit=dev')) -and
    $installerText.Contains("'design-system'") -and
    $idxNpmCi -gt 0 -and $idxDsGenerate -gt $idxNpmCi -and $idxNpmBuild -gt $idxDsGenerate -and
    $idxSetV2Root -gt $idxNpmBuild -and $idxNpmTest -gt $idxSetV2Root -and $idxNpmPrune -gt $idxNpmTest -and
    $installerText.Contains('Remove-Item Env:DF_CONTROL_V2_ROOT')
) 'T-293/T-426/T-427: install-control-center.ps1 copies design-system, runs npm ci + ds:generate before build/test, sets DF_CONTROL_V2_ROOT for standalone tests, and prunes after'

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

    # I02 / I05 (T-408): Ownership checks before stopping processes, foreign staging/prev sibling preservation, and strict process target boundary
    $i02Dest = Join-Path $fixture 'i02-target'
    [void][IO.Directory]::CreateDirectory($i02Dest)
    [IO.File]::WriteAllText((Join-Path $i02Dest 'user-keep.txt'), 'KEEP_UNMANAGED')
    $foreignStaging = Join-Path $fixture 'i02-target.staging.99999'
    $foreignPrev = Join-Path $fixture 'i02-target.prev.99999'
    [void][IO.Directory]::CreateDirectory($foreignStaging)
    [void][IO.Directory]::CreateDirectory($foreignPrev)
    [IO.File]::WriteAllText((Join-Path $foreignStaging 'foreign.txt'), 'FOREIGN_STAGING')
    [IO.File]::WriteAllText((Join-Path $foreignPrev 'foreign.txt'), 'FOREIGN_PREV')
    $unmanagedOut = @(& pwsh -NoLogo -NoProfile -NonInteractive -File $installerScriptPath -PluginDir $i02Dest -V2Root $fixture -DevFolderRoot $fixture -KbRoot $fixture -HubRoot $fixture -SkipTests 2>&1)
    Assert-That ($LASTEXITCODE -ne 0 -and ($unmanagedOut -join ' ') -match 'PLUGIN_DIR_NOT_MANAGED') 'I02: installer refuses unmanaged PluginDir without -Force'
    Assert-That (
        [IO.File]::ReadAllText((Join-Path $i02Dest 'user-keep.txt')) -ceq 'KEEP_UNMANAGED' -and
        [IO.File]::ReadAllText((Join-Path $foreignStaging 'foreign.txt')) -ceq 'FOREIGN_STAGING' -and
        [IO.File]::ReadAllText((Join-Path $foreignPrev 'foreign.txt')) -ceq 'FOREIGN_PREV'
    ) 'I02: failed install preserves unmanaged directory and foreign staging/prev siblings'

    $adoptOut = @(& pwsh -NoLogo -NoProfile -NonInteractive -File (Join-Path (Join-Path $source 'nested-export') 'scripts/install-control-center.ps1') -PluginDir $i02Dest -V2Root $fixture -DevFolderRoot $fixture -KbRoot $fixture -HubRoot $fixture -Force -SkipTests 2>&1)
    Assert-That (
        $LASTEXITCODE -eq 0 -and
        [IO.File]::ReadAllText((Join-Path $foreignStaging 'foreign.txt')) -ceq 'FOREIGN_STAGING' -and
        [IO.File]::ReadAllText((Join-Path $foreignPrev 'foreign.txt')) -ceq 'FOREIGN_PREV' -and
        @(Get-ChildItem -LiteralPath $fixture -Filter 'i02-target.run.*' -Directory -Force).Count -eq 0
    ) 'I02: successful Control Center install uses isolated owned .run.<id>, cleans it up, and preserves foreign staging/prev siblings'

    $installerRaw = [IO.File]::ReadAllText($installerScriptPath, [Text.UTF8Encoding]::new($false, $true))
    $idxOwnerCheck = $installerRaw.IndexOf('Test-InstallerManagedPlugin -Path $pluginDirFull', [StringComparison]::Ordinal)
    $idxLockProcs = $installerRaw.IndexOf('Get-PluginLockingProcesses -TargetDir $pluginDirFull', [StringComparison]::Ordinal)
    Assert-That (
        $idxOwnerCheck -gt 0 -and $idxLockProcs -gt $idxOwnerCheck -and
        $installerRaw.Contains("^(?:node|pwsh|powershell|cmd)$") -and
        $installerRaw.Contains('Get-CimInstance Win32_Process -ErrorAction Stop') -and
        $installerRaw.Contains('PLUGIN_LOCK_SCAN_FAILED') -and
        $installerRaw.Contains('$ancestorPids')
    ) 'I05: installer validates ownership before lock-process scan, fails closed on WMI errors, excludes its ancestor shell chain, and restricts StopRunningServer matching to plugin hosts'

    Assert-That (
        $installerRaw.Contains("-split '[\\/]+'") -and
        $installerRaw.Contains('$lp.CreationDate -is [datetime]') -and
        $installerRaw.Contains('Stop-PluginLockingProcesses -TargetDir $pluginDirFull -LockProcs $swapLockProcs')
    ) 'T-428: installer StopRunningServer matches forward-slash CommandLines, handles CIM DateTime directly, and re-stops before swap'

    $sampleTarget = 'C:\Users\chris\.gemini\config\plugins\df-control-center'
    $sampleSegments = @($sampleTarget -split '[\\/]+' | ForEach-Object { [regex]::Escape($_) })
    $sampleRegex = '(?i)(?:^|[\s"''])' + ($sampleSegments -join '[\\/]+') + '(?:[\\/]+)(?:src[\\/]+server[\\/]+mcp-server\.mjs)(?=$|[\s"''])'
    Assert-That (
        ('node C:/Users/chris/.gemini/config/plugins/df-control-center/src/server/mcp-server.mjs --data-dir C:/tmp' -match $sampleRegex) -and
        ('"C:\Users\chris\.gemini\config\plugins\df-control-center\src\server\mcp-server.mjs"' -match $sampleRegex) -and
        ('node C:/Users/chris/.gemini/config/plugins/df-control-center-other/src/server/mcp-server.mjs' -notmatch $sampleRegex)
    ) 'T-428: segment-joined regex matches both forward-slash and backslash mcp-server CommandLines without prefix bleed'

    Assert-That (
        $installerRaw.Contains('@(Get-PluginLockingProcesses -TargetDir $TargetDir).Count') -and
        (-not $installerRaw.Contains('((Get-PluginLockingProcesses -TargetDir $TargetDir).Count'))
    ) 'T-429: Stop-PluginLockingProcesses wraps Get-PluginLockingProcesses poll in @() under StrictMode'

    # S1-02 (IMP-0470): in-place fallback backs up obsolete files, runs post-swap gate inside rollback boundary, and preserves runDir on incomplete rollback
    Assert-That (
        $installerRaw.Contains('function Invoke-PostSwapIntegrityGate') -and
        $installerRaw.Contains('$backedUpObsoleteFiles') -and
        $installerRaw.Contains('$inPlaceRollbackIncomplete') -and
        $installerRaw.Contains("elseif (`$usedInPlaceFallback -and `$installFailure.Exception.Message -notmatch '^PLUGIN_INPLACE_SYNC_ROLLED_BACK:')")
    ) 'S1-02: installer encloses obsolete deletion and post-swap integrity gate inside in-place rollback boundary'

    $s102V1Src = Join-Path $fixture 's102-v1-src'
    $s102V2Src = Join-Path $fixture 's102-v2-src'
    $s102Dest = Join-Path $fixture 's102-dest'
    Copy-Item -LiteralPath (Join-Path $source 'nested-export') -Destination $s102V1Src -Recurse -Force
    [IO.File]::WriteAllText((Join-Path $s102V1Src 'control-center/src/obsolete.mjs'), 'export const obsolete = "V1_OBSOLETE";')
    & pwsh -NoLogo -NoProfile -NonInteractive -File (Join-Path $s102V1Src 'scripts/install-control-center.ps1') -PluginDir $s102Dest -V2Root $fixture -DevFolderRoot $fixture -KbRoot $fixture -HubRoot $fixture -SkipTests | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'S1-02 v1 fixture install failed' }

    Copy-Item -LiteralPath (Join-Path $source 'nested-export') -Destination $s102V2Src -Recurse -Force
    [IO.File]::WriteAllText((Join-Path $s102V2Src 'control-center/src/runtime.mjs'), 'export const fixture = "V2_RUNTIME";')
    [IO.File]::WriteAllText((Join-Path $s102V2Src 'control-center/hooks.json'), '{"hooks":[{"command":"node ./scripts/missing-hook.mjs"}]}')

    $s102LockPath = Join-Path $s102Dest 'keep.lock'
    [IO.File]::WriteAllText($s102LockPath, 'LOCK')
    $s102Handle = [IO.File]::Open($s102LockPath, [IO.FileMode]::Open, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None)
    try {
        $PSNativeCommandUseErrorActionPreference = $false
        $s102Out = @(& pwsh -NoLogo -NoProfile -NonInteractive -File (Join-Path $s102V2Src 'scripts/install-control-center.ps1') -PluginDir $s102Dest -V2Root $fixture -DevFolderRoot $fixture -KbRoot $fixture -HubRoot $fixture -Force -SkipTests 2>&1)
        $s102Exit = $LASTEXITCODE
    } finally {
        $s102Handle.Dispose()
    }
    $s102Joined = ($s102Out -join ' ')
    Assert-That (
        $s102Exit -ne 0 -and
        $s102Joined -match 'PLUGIN_INPLACE_SYNC_ROLLED_BACK:' -and
        $s102Joined -match 'PLUGIN_POSTSWAP_HOOK_MISSING:' -and
        ([IO.File]::ReadAllText((Join-Path $s102Dest 'src/runtime.mjs')) -eq 'export const fixture = true;') -and
        ([IO.File]::Exists((Join-Path $s102Dest 'src/obsolete.mjs'))) -and
        ([IO.File]::ReadAllText((Join-Path $s102Dest 'src/obsolete.mjs')) -eq 'export const obsolete = "V1_OBSOLETE";')
    ) "S1-02: locked in-place fallback rolls back runtime.mjs and restores obsolete.mjs when post-swap hook gate fails (out=$s102Joined)"
} finally {
    Remove-GitFixtureTempDirectory $fixture
}

& (Get-Process -Id $PID).Path -NoLogo -NoProfile -NonInteractive -File (Join-Path $PSScriptRoot 'df-t493-desktop-readiness-checks.ps1')
if ($LASTEXITCODE -ne 0) { throw 'T493_CHECKS_FAILED' }
