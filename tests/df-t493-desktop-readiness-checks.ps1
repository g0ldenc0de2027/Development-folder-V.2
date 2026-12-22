#Requires -Version 7.6
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false
Add-Type -AssemblyName System.IO.Compression.FileSystem

$repoRoot = Split-Path -Parent $PSScriptRoot
$pwsh = (Get-Process -Id $PID).Path
$utf8 = [Text.UTF8Encoding]::new($false, $true)

$script:passed = 0
$script:failed = 0
function Assert-That {
    param([bool]$Condition, [string]$Message)
    if ($Condition) {
        $script:passed++
        Write-Output "PASS: $Message"
    } else {
        $script:failed++
        Write-Output "FAIL: $Message"
    }
}

function New-T493TempDir([string]$Prefix) {
    $path = Join-Path ([IO.Path]::GetTempPath()) ($Prefix + '-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
    [void][IO.Directory]::CreateDirectory($path)
    return $path
}

function Get-T493Prop($Object, [string]$Name) {
    if ($null -eq $Object) { return $null }
    $property = $Object.PSObject.Properties[$Name]
    if ($null -eq $property) { return $null }
    return $property.Value
}

function Invoke-T493Case([string]$Name, [scriptblock]$Body) {
    try { & $Body }
    catch { Assert-That $false ("$Name threw: " + $_.Exception.Message) }
}

function Test-InstalledProgramHashes([string]$InstallDir, $Config) {
    $hashes = Get-T493Prop $Config 'programSha256'
    if ($null -eq $hashes) { return $false }
    foreach ($property in $hashes.PSObject.Properties) {
        $file = Join-Path $InstallDir $property.Name
        if (-not [IO.File]::Exists($file)) { return $false }
        if ((Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash -ine [string]$property.Value) { return $false }
    }
    return $true
}

function Get-T493ReadinessReport([string]$ProjectRoot, [string]$Profile) {
    $readiness = Join-Path $repoRoot 'scripts/studio-readiness.ps1'
    $out = @(& $pwsh -NoLogo -NoProfile -NonInteractive -File $readiness -ProjectRoot $ProjectRoot -Profile $Profile -Json 2>&1)
    $exitCode = $LASTEXITCODE
    $text = $out -join "`n"
    $report = $null
    try { $report = $text | ConvertFrom-Json } catch { $report = $null }
    return [pscustomobject]@{ ExitCode = $exitCode; Text = $text; Report = $report }
}

function Get-BitConverterSha256([string]$Text) {
    $sha = [Security.Cryptography.SHA256]::Create()
    try {
        return [BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($Text))).Replace('-', '').ToLowerInvariant()
    } finally { $sha.Dispose() }
}

function New-T493ReadinessFixture([string]$Root, [switch]$IncludeTokensCss, [switch]$IncludeDesktopMain) {
    foreach ($sub in @(
        'config', 'scripts', 'control-center/dist', 'control-center/src/ui',
        'control-center/design-system/dist', 'control-center/design-system/src', 'desktop/src'
    )) {
        [void][IO.Directory]::CreateDirectory((Join-Path $Root $sub))
    }
    Copy-Item -LiteralPath (Join-Path $repoRoot 'scripts/studio-readiness.ps1') -Destination (Join-Path $Root 'scripts/studio-readiness.ps1') -Force
    Copy-Item -LiteralPath (Join-Path $repoRoot 'config/runtime-support.json') -Destination (Join-Path $Root 'config/runtime-support.json') -Force
    Copy-Item -LiteralPath (Join-Path $repoRoot 'config/capability-map.json') -Destination (Join-Path $Root 'config/capability-map.json') -Force
    [IO.File]::WriteAllText((Join-Path $Root 'control-center/dist/app.html'), $script:appHtmlText)
    [IO.File]::WriteAllText((Join-Path $Root 'control-center/src/ui/app.mjs'), 'export const t493Ui = true;')
    [IO.File]::WriteAllText((Join-Path $Root 'control-center/design-system/src/index.css'), '/* T493 design tokens source */')
    $cssContent = ':root{--t493:1;}'
    $cssSha = (Get-BitConverterSha256 $cssContent)
    [IO.File]::WriteAllText((Join-Path $Root 'control-center/design-system/dist/tokens.manifest.json'),
        ('{"schemaVersion":1,"outputs":{"df-tokens.css":{"file":"df-tokens.css","sha256":"' + $cssSha + '"}}}'))
    if ($IncludeTokensCss) {
        [IO.File]::WriteAllText((Join-Path $Root 'control-center/design-system/dist/df-tokens.css'), $cssContent)
    }
    if ($IncludeDesktopMain) {
        Copy-Item -LiteralPath (Join-Path $repoRoot 'desktop/src/main.mjs') -Destination (Join-Path $Root 'desktop/src/main.mjs') -Force
    }
}

function Set-T493Fresh([string]$Root) {
    $old = [DateTime]::UtcNow.AddMinutes(-10)
    $new = [DateTime]::UtcNow.AddMinutes(10)
    foreach ($rel in @('control-center/design-system/src/index.css', 'control-center/src/ui/app.mjs')) {
        $path = Join-Path $Root $rel
        if ([IO.File]::Exists($path)) { [IO.File]::SetLastWriteTimeUtc($path, $old) }
    }
    foreach ($rel in @('control-center/design-system/dist/df-tokens.css',
            'control-center/design-system/dist/tokens.manifest.json', 'control-center/dist/app.html')) {
        $path = Join-Path $Root $rel
        if ([IO.File]::Exists($path)) { [IO.File]::SetLastWriteTimeUtc($path, $new) }
    }
}

# Synthetic app.html fixture used by both the installer builder and the readiness fixtures.
$padding = 'T493_PADDING_' * 120
$script:appHtmlText = '<!doctype html><html><head>' +
    '<meta http-equiv="Content-Security-Policy" content="default-src ''self''">' +
    '<!-- ' + $padding + ' -->' +
    '</head><body><div id="app-root"></div>' +
    '<script type="module">window.__T493__ = true;</script></body></html>'

$tmpRoot = New-T493TempDir 'df-t493-checks'
try {

    # ------------------------------------------------------------------
    # D02: build-desktop-installer.ps1 editions, upgrade/downgrade and journal
    # ------------------------------------------------------------------
    Invoke-T493Case 'D02' {
        $buildScript = Join-Path $repoRoot 'scripts/build-desktop-installer.ps1'
        $fixtureRoot = Join-Path $tmpRoot 'build-fixture'
        foreach ($sub in @('scripts/lib', 'desktop/src', 'config')) {
            [void][IO.Directory]::CreateDirectory((Join-Path $fixtureRoot $sub))
        }
        foreach ($rel in @(
            'scripts/build-desktop-installer.ps1',
            'scripts/lib/TempGuard.psm1',
            'scripts/lib/GitIdentity.psm1',
            'desktop/package.json',
            'desktop/src/main.mjs',
            'config/git-empty.config'
        )) {
            Copy-Item -LiteralPath (Join-Path $repoRoot $rel) -Destination (Join-Path $fixtureRoot $rel) -Force
        }
        $fixtureBuilder = Join-Path $fixtureRoot 'scripts/build-desktop-installer.ps1'

        function Invoke-T493Build([string]$OutDir, [string]$Version, [string]$UiBundlePath) {
            $arguments = @('-OutDir', $OutDir, '-Version', $Version, '-Json')
            if ($UiBundlePath) { $arguments += @('-UiBundlePath', $UiBundlePath) }
            $out = @(& $pwsh -NoLogo -NoProfile -NonInteractive -File $fixtureBuilder @arguments 2>&1)
            $exitCode = $LASTEXITCODE
            if ($exitCode -ne 0) { throw ("D02 build failed: " + ($out -join "`n")) }
            return ($out -join "`n") | ConvertFrom-Json
        }

        $appHtmlPath = Join-Path $tmpRoot 'app.html'
        [IO.File]::WriteAllText($appHtmlPath, $script:appHtmlText)
        Assert-That ($script:appHtmlText.Length -gt 1024 -and
            $script:appHtmlText.Contains('id="app-root"') -and
            $script:appHtmlText.Contains('http-equiv="Content-Security-Policy"') -and
            ($script:appHtmlText -match '(?i)<!doctype\s+html') -and
            ($script:appHtmlText -match '(?i)<script\s+type="module"')) 'D02: synthetic app.html fixture exceeds 1 KiB and carries all required markers'

        $shellOut = Join-Path $tmpRoot 'out-shell'
        $fullOut = Join-Path $tmpRoot 'out-full'
        $manShell = Invoke-T493Build $shellOut '1.0.0-t493-shell' ''
        $manFull = Invoke-T493Build $fullOut '1.0.0-t493-full' $appHtmlPath
        Assert-That ((Get-T493Prop $manShell 'edition') -ceq 'shell-only' -and $manShell.uiBundled -eq $false) 'D02: shell-only package built into an isolated temp directory outside Git'
        Assert-That ((Get-T493Prop $manFull 'edition') -ceq 'full-with-ui' -and $manFull.uiBundled -eq $true) 'D02: full-with-ui package built with the synthetic app.html fixture'

        $unzipShell = Join-Path $tmpRoot 'unpack-shell'
        $unzipFull = Join-Path $tmpRoot 'unpack-full'
        [IO.Compression.ZipFile]::ExtractToDirectory((Join-Path $shellOut $manShell.artifacts[0].path), $unzipShell)
        [IO.Compression.ZipFile]::ExtractToDirectory((Join-Path $fullOut $manFull.artifacts[0].path), $unzipFull)
        Assert-That ((-not [IO.File]::Exists((Join-Path $unzipShell 'ui/app.html'))) -and
            [IO.File]::Exists((Join-Path $unzipFull 'ui/app.html'))) 'D02: shell-only ZIP omits ui/app.html while full-with-ui ZIP contains it'

        $installDir = Join-Path $tmpRoot 'installed'
        $dataDir = Join-Path $tmpRoot 'data'
        $installShell = Join-Path $unzipShell 'install.ps1'
        $installFull = Join-Path $unzipFull 'install.ps1'
        $journalPath = Join-Path $installDir '.df-install-journal.json'
        $uiAppPath = Join-Path $installDir 'ui/app.html'
        $configPath = Join-Path $installDir 'desktop-config.json'

        $null = & $pwsh -NoLogo -NoProfile -NonInteractive -File $installShell -InstallDir $installDir -DataRoot $dataDir
        Assert-That ($LASTEXITCODE -eq 0) 'D02: fresh shell-only install succeeds'
        Assert-That (-not [IO.File]::Exists($journalPath)) 'D02: fresh install clears .df-install-journal.json on success'
        Assert-That (-not [IO.File]::Exists($uiAppPath)) 'D02: fresh shell-only install leaves no ui/app.html'
        $cfgShell = [IO.File]::ReadAllText($configPath) | ConvertFrom-Json
        Assert-That (@($cfgShell.programSha256.PSObject.Properties).Count -eq 3 -and
            (Test-InstalledProgramHashes $installDir $cfgShell)) 'D02: fresh shell-only config records three matching program hashes'

        $null = & $pwsh -NoLogo -NoProfile -NonInteractive -File $installFull -InstallDir $installDir -DataRoot $dataDir
        Assert-That ($LASTEXITCODE -eq 0) 'D02: upgrade shell-only -> full-with-ui succeeds'
        Assert-That ([IO.File]::Exists($uiAppPath)) 'D02: upgrade installs ui/app.html'
        $cfgFull = [IO.File]::ReadAllText($configPath) | ConvertFrom-Json
        Assert-That (@($cfgFull.programSha256.PSObject.Properties).Count -eq 4 -and
            (Test-InstalledProgramHashes $installDir $cfgFull)) 'D02: upgraded config records four matching program hashes'
        Assert-That (-not [IO.File]::Exists($journalPath)) 'D02: upgrade clears .df-install-journal.json on success'

        $null = & $pwsh -NoLogo -NoProfile -NonInteractive -File $installShell -InstallDir $installDir -DataRoot $dataDir
        Assert-That ($LASTEXITCODE -eq 0) 'D02: downgrade full-with-ui -> shell-only succeeds'
        Assert-That (-not [IO.File]::Exists($uiAppPath)) 'D02: downgrade removes ui/app.html'
        $cfgDown = [IO.File]::ReadAllText($configPath) | ConvertFrom-Json
        Assert-That (@($cfgDown.programSha256.PSObject.Properties).Count -eq 3 -and
            (Test-InstalledProgramHashes $installDir $cfgDown)) 'D02: downgraded config records three matching program hashes cleanly'
        Assert-That (-not [IO.File]::Exists($journalPath)) 'D02: downgrade clears .df-install-journal.json on success'

        $tokens = $null
        $parseErrors = $null
        $ast = [Management.Automation.Language.Parser]::ParseFile($buildScript, [ref]$tokens, [ref]$parseErrors)
        Assert-That ($parseErrors.Count -eq 0) 'D02: build-desktop-installer.ps1 parses without syntax errors'
        if ($parseErrors.Count -eq 0) {
            $stringValues = @($ast.FindAll({ param($node) $node -is [Management.Automation.Language.StringConstantExpressionAst] }, $true) |
                ForEach-Object { [string]$_.Value })
            $hasFresh = @($stringValues | Where-Object { $_.Contains('installing-fresh') }).Count -gt 0
            $hasPayload = @($stringValues | Where-Object { $_.Contains('payload.zip') }).Count -gt 0
            $nested = @($stringValues | Where-Object { $_ -ceq 'src\main.mjs=' -or $_ -ceq 'ui\app.html=' }).Count
            Assert-That $hasFresh 'D02: AST contains the installing-fresh journal state'
            Assert-That $hasPayload 'D02: AST contains flat payload.zip IExpress packaging'
            Assert-That ($nested -eq 0) 'D02: IExpress [SourceFiles0] uses flat payload.zip with no nested src\main.mjs= or ui\app.html= entries'
        }
    }

    # ------------------------------------------------------------------
    # D03: studio-readiness.ps1 full-with-ui transport + freshness gates
    # ------------------------------------------------------------------
    Invoke-T493Case 'D03-missing-main' {
        $fixture = Join-Path $tmpRoot 'd03-missing-main'
        New-T493ReadinessFixture $fixture -IncludeTokensCss
        Set-T493Fresh $fixture
        $result = Get-T493ReadinessReport $fixture 'full-with-ui'
        Assert-That ($result.ExitCode -eq 1 -and $null -ne $result.Report -and
            (Get-T493Prop $result.Report 'overallStatus') -ceq 'blocked') 'D03: full-with-ui fixture without desktop/src/main.mjs exits 1 with overallStatus=blocked'
        $packaging = Get-T493Prop (Get-T493Prop $result.Report 'pillars') 'packaging'
        Assert-That ((Get-T493Prop $packaging 'transportCheck') -ceq 'fail') 'D03: missing main.mjs reports pillars.packaging.transportCheck=fail'
        Assert-That ((Get-T493Prop $packaging 'status') -ceq 'fail') 'D03: missing main.mjs reports pillars.packaging.status=fail'
    }

    Invoke-T493Case 'D03-stale-design-tokens' {
        $fixture = Join-Path $tmpRoot 'd03-stale-tokens'
        New-T493ReadinessFixture $fixture -IncludeTokensCss -IncludeDesktopMain
        Set-T493Fresh $fixture
        $old = [DateTime]::UtcNow.AddDays(-2)
        $new = [DateTime]::UtcNow.AddDays(2)
        [IO.File]::SetLastWriteTimeUtc((Join-Path $fixture 'control-center/design-system/dist/df-tokens.css'), $old)
        [IO.File]::SetLastWriteTimeUtc((Join-Path $fixture 'control-center/design-system/dist/tokens.manifest.json'), $old)
        [IO.File]::SetLastWriteTimeUtc((Join-Path $fixture 'control-center/design-system/src/index.css'), $new)
        $result = Get-T493ReadinessReport $fixture 'full-with-ui'
        $packaging = Get-T493Prop (Get-T493Prop $result.Report 'pillars') 'packaging'
        $reason = Get-T493Prop $packaging 'uiReason'
        $uiValid = Get-T493Prop $packaging 'uiValid'
        Assert-That ($null -ne $packaging -and ($reason -ceq 'stale_design_tokens' -or $uiValid -eq $false) -and
            (Get-T493Prop $packaging 'status') -ceq 'fail') 'D03: design-system src newer than dist tokens fails freshness with status=fail'
        Assert-That ($result.ExitCode -eq 1 -and (Get-T493Prop $result.Report 'overallStatus') -ceq 'blocked') 'D03: stale design tokens block overall readiness'
    }

    Invoke-T493Case 'D03-stale-ui-bundle' {
        $fixture = Join-Path $tmpRoot 'd03-stale-ui'
        New-T493ReadinessFixture $fixture -IncludeTokensCss -IncludeDesktopMain
        Set-T493Fresh $fixture
        $old = [DateTime]::UtcNow.AddDays(-2)
        $new = [DateTime]::UtcNow.AddDays(2)
        [IO.File]::SetLastWriteTimeUtc((Join-Path $fixture 'control-center/dist/app.html'), $old)
        [IO.File]::SetLastWriteTimeUtc((Join-Path $fixture 'control-center/src/ui/app.mjs'), $new)
        $result = Get-T493ReadinessReport $fixture 'full-with-ui'
        $packaging = Get-T493Prop (Get-T493Prop $result.Report 'pillars') 'packaging'
        $reason = Get-T493Prop $packaging 'uiReason'
        $uiValid = Get-T493Prop $packaging 'uiValid'
        Assert-That ($null -ne $packaging -and ($reason -ceq 'stale_ui_bundle' -or $uiValid -eq $false) -and
            (Get-T493Prop $packaging 'status') -ceq 'fail') 'D03: src/ui/app.mjs newer than dist/app.html fails freshness with status=fail'
        Assert-That ($result.ExitCode -eq 1 -and (Get-T493Prop $result.Report 'overallStatus') -ceq 'blocked') 'D03: stale UI bundle blocks overall readiness'
    }

    Invoke-T493Case 'D03-missing-token-output' {
        $fixture = Join-Path $tmpRoot 'd03-missing-css'
        New-T493ReadinessFixture $fixture -IncludeDesktopMain
        Set-T493Fresh $fixture
        $result = Get-T493ReadinessReport $fixture 'full-with-ui'
        $packaging = Get-T493Prop (Get-T493Prop $result.Report 'pillars') 'packaging'
        Assert-That ($null -ne $packaging -and (Get-T493Prop $packaging 'uiValid') -eq $false) 'D03: declared df-tokens.css missing on disk fails uiValid'
        Assert-That ($result.ExitCode -eq 1 -and (Get-T493Prop $result.Report 'overallStatus') -ceq 'blocked') 'D03: missing declared df-tokens.css output blocks overall readiness'
    }

    Invoke-T493Case 'D03-missing-hash-and-tampered-css' {
        $f1 = Join-Path $tmpRoot 'd03-hash-missing'
        New-T493ReadinessFixture $f1 -IncludeTokensCss -IncludeDesktopMain
        Set-T493Fresh $f1
        [IO.File]::WriteAllText((Join-Path $f1 'control-center/design-system/dist/tokens.manifest.json'), '{"schemaVersion":1,"outputs":{"df-tokens.css":{}}}')
        $r1 = Get-T493ReadinessReport $f1 'full-with-ui'
        $p1 = Get-T493Prop (Get-T493Prop $r1.Report 'pillars') 'packaging'
        Assert-That ($r1.ExitCode -eq 1 -and (Get-T493Prop $p1 'uiValid') -eq $false) 'D03: missing sha256 in tokens.manifest.json fails closed'
        $f2 = Join-Path $tmpRoot 'd03-hash-tamper'
        New-T493ReadinessFixture $f2 -IncludeTokensCss -IncludeDesktopMain
        Set-T493Fresh $f2
        [IO.File]::WriteAllText((Join-Path $f2 'control-center/design-system/dist/df-tokens.css'), ':root{--t493:TAMPERED;}')
        $r2 = Get-T493ReadinessReport $f2 'full-with-ui'
        $p2 = Get-T493Prop (Get-T493Prop $r2.Report 'pillars') 'packaging'
        Assert-That ($r2.ExitCode -eq 1 -and (Get-T493Prop $p2 'uiValid') -eq $false) 'D03: tampered df-tokens.css fails SHA-256 freshness'
    }

} catch {
    Assert-That $false ("Unexpected T493 failure: " + $_.Exception.Message)
} finally {
    Remove-Item -LiteralPath $tmpRoot -Recurse -Force -ErrorAction SilentlyContinue
}

Write-Output "SUMMARY: passed=$($script:passed) failed=$($script:failed)"
if ($script:failed -gt 0) { exit 1 }
