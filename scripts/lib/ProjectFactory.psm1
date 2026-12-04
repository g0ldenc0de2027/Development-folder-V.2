#Requires -Version 7.6
Set-StrictMode -Version Latest

Import-Module (Join-Path $PSScriptRoot 'KbIndex.psm1') -Force

$script:FactoryUtf8 = [Text.UTF8Encoding]::new($false, $true)

function Read-ProjectProfilesCatalog {
    param([Parameter(Mandatory)][string]$ControlPlaneRoot)
    $path = Join-Path $ControlPlaneRoot 'config/project-profiles.json'
    if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { throw 'FACTORY_PROFILES_MISSING' }
    return ([IO.File]::ReadAllText($path, $script:FactoryUtf8) | ConvertFrom-Json -AsHashtable)
}

function Invoke-FactoryGit {
    param(
        [Parameter(Mandatory)][string]$WorkingDirectory,
        [Parameter(Mandatory)][string[]]$Arguments
    )
    $gitExe = (Get-Command git -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1)
    if ($null -eq $gitExe) { throw 'FACTORY_GIT_UNAVAILABLE' }
    $psi = [Diagnostics.ProcessStartInfo]::new($gitExe.Source)
    $psi.UseShellExecute = $false
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.StandardOutputEncoding = $script:FactoryUtf8
    $psi.StandardErrorEncoding = $script:FactoryUtf8
    foreach ($k in @($psi.Environment.Keys)) {
        if ($k.StartsWith('GIT_', [StringComparison]::OrdinalIgnoreCase)) { $null = $psi.Environment.Remove($k) }
    }
    $psi.Environment['GCM_INTERACTIVE'] = 'never'
    $psi.Environment['GIT_CONFIG_NOSYSTEM'] = '1'
    $psi.Environment['LC_ALL'] = 'C'
    foreach ($a in (@('--no-pager', '--no-optional-locks', '-C', $WorkingDirectory) + $Arguments)) { $psi.ArgumentList.Add($a) }
    $p = [Diagnostics.Process]::Start($psi)
    $cancel = [Threading.CancellationTokenSource]::new()
    try {
        $outTask = $p.StandardOutput.ReadToEndAsync($cancel.Token)
        $errTask = $p.StandardError.ReadToEndAsync($cancel.Token)
        if (-not $p.WaitForExit(30000)) {
            $cancel.Cancel()
            try { if (-not $p.HasExited) { $p.Kill($true) } } catch {}
            throw 'FACTORY_GIT_TIMEOUT'
        }
        $out = $outTask.GetAwaiter().GetResult()
        $err = $errTask.GetAwaiter().GetResult()
        if ($p.ExitCode -ne 0) { throw ("FACTORY_GIT_FAILED ($($Arguments -join ' ')): " + $err.Trim()) }
        return $out.Trim()
    } finally {
        $cancel.Dispose()
        $p.Dispose()
    }
}

function Get-DfProjectProfiles {
    [CmdletBinding()]
    param([Parameter(Mandatory)][string]$ControlPlaneRoot)
    $cfg = Read-ProjectProfilesCatalog -ControlPlaneRoot $ControlPlaneRoot
    return [pscustomobject][ordered]@{
        schemaVersion = [int]$cfg['schemaVersion']
        tiers         = $cfg['tiers']
        ndaLevels     = @($cfg['ndaLevels'])
        profiles      = @($cfg['profiles'])
    }
}

function New-DfProject {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$ControlPlaneRoot,
        [Parameter(Mandatory)][string]$Name,
        [Parameter(Mandatory)][string]$Destination,
        [Parameter(Mandatory)][string[]]$Profiles,
        [ValidateSet('C1','C2','C3')][string]$Tier = 'C2',
        [string]$NdaLevel = 'private-cloud-ai-ok',
        [string]$ClientName = 'internal',
        [string]$GitAuthorName,
        [string]$GitAuthorEmail,
        [switch]$DryRun
    )

    if ($Name -cnotmatch '\A[a-z][a-z0-9-]{1,48}\z') { throw 'FACTORY_INVALID_PROJECT_NAME' }
    if ($Profiles.Count -eq 0) { throw 'FACTORY_PROFILES_REQUIRED' }

    $catalog = Read-ProjectProfilesCatalog -ControlPlaneRoot $ControlPlaneRoot
    $validNda = @($catalog['ndaLevels'] | ForEach-Object { [string]$_ })
    if ($NdaLevel -cnotin $validNda) { throw 'FACTORY_INVALID_NDA_LEVEL' }

    $profileMap = @{}
    foreach ($p in @($catalog['profiles'])) { $profileMap[[string]$p['id']] = $p }
    $selectedProfiles = [Collections.Generic.List[object]]::new()
    $seenProf = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
    foreach ($pid in $Profiles) {
        $normPid = ([string]$pid).Trim().ToLowerInvariant()
        if (-not $profileMap.ContainsKey($normPid)) { throw "FACTORY_UNKNOWN_PROFILE:$pid" }
        if ($seenProf.Add($normPid)) { $selectedProfiles.Add($profileMap[$normPid]) }
    }

    $destFull = Assert-KbLocalPath -Path $Destination -MustExist $false
    $targetDir = Assert-KbLocalPath -Path (Join-Path $destFull $Name) -MustExist $false
    if (Test-Path -LiteralPath $targetDir) {
        $existing = @(Get-ChildItem -LiteralPath $targetDir -Force)
        if ($existing.Count -gt 0) { throw 'FACTORY_TARGET_NOT_EMPTY' }
    }

    $projectUuid = [guid]::NewGuid().ToString('D')
    $tierInfo = $catalog['tiers'][$Tier]

    $miseTools = [ordered]@{}
    $extensions = [Collections.Generic.List[string]]::new()
    $ciSteps = [Collections.Generic.List[string]]::new()
    foreach ($sp in $selectedProfiles) {
        foreach ($tk in $sp['miseTools'].Keys) { $miseTools[$tk] = [string]$sp['miseTools'][$tk] }
        foreach ($ext in @($sp['devcontainerExtensions'])) {
            if (-not $extensions.Contains([string]$ext)) { $extensions.Add([string]$ext) }
        }
        foreach ($cmd in @($sp['ciCommands'])) {
            $ciSteps.Add("      - run: $cmd")
        }
    }

    $files = [ordered]@{}

    $files['.editorconfig'] = @(
        'root = true',
        '',
        '[*]',
        'charset = utf-8',
        'end_of_line = lf',
        'insert_final_newline = true',
        'trim_trailing_whitespace = true'
    ) -join "`n"

    $files['.gitattributes'] = "* text=auto eol=lf`n*.ps1 text eol=lf`n*.yml text eol=lf"

    $files['.gitignore'] = @(
        '.env',
        '.env.*',
        '!.env.example',
        '*.pem',
        '*.key',
        '.index/',
        'node_modules/',
        '.venv/',
        '__pycache__/',
        'dist/',
        'build/',
        'target/',
        'bin/',
        'obj/',
        '*.log'
    ) -join "`n"

    $miseLines = [Collections.Generic.List[string]]::new()
    $miseLines.Add('[tools]')
    foreach ($k in $miseTools.Keys) {
        $miseLines.Add("$k = `"$($miseTools[$k])`"")
    }
    $miseLines.Add('')
    $miseLines.Add('[env]')
    $miseLines.Add("DF_PROJECT_ID = `"$projectUuid`"")
    $miseLines.Add("DF_TIER = `"$Tier`"")
    $miseLines.Add("DF_NDA_LEVEL = `"$NdaLevel`"")
    $files['mise.toml'] = ($miseLines -join "`n")

    $dcObj = [ordered]@{
        name           = $Name
        image          = 'mcr.microsoft.com/devcontainers/base:ubuntu-24.04'
        remoteUser     = 'vscode'
        customizations = [ordered]@{
            vscode = [ordered]@{
                extensions = @($extensions)
            }
        }
    }
    $files['.devcontainer/devcontainer.json'] = (($dcObj | ConvertTo-Json -Depth 10) -replace "`r`n", "`n")

    $etalonObj = [ordered]@{
        schemaVersion         = 1
        projectId             = $projectUuid
        name                  = $Name
        clientName            = $ClientName
        tier                  = $Tier
        ndaLevel              = $NdaLevel
        profiles              = @($seenProf)
        controlPlaneSeparated = $true
    }
    $files['.etalon.json'] = (($etalonObj | ConvertTo-Json -Depth 8) -replace "`r`n", "`n")

    $profileMd = ($seenProf | ForEach-Object { '`' + $_ + '`' }) -join ', '
    $files['spec/delivery-brief.md'] = @(
        "# Delivery Brief: $Name",
        '',
        "- **Project ID:** ``$projectUuid``",
        "- **Client:** $ClientName",
        "- **Quality Tier:** ``$Tier`` ($($tierInfo['label']))",
        "- **NDA / Egress Class:** ``$NdaLevel``",
        "- **Stack Profiles:** $profileMd",
        "- **Minimum Coverage:** $($tierInfo['minCoveragePct'])%",
        "- **Max Allowed CVE Severity:** $($tierInfo['maxSeverity'])",
        "- **SBOM Required:** $($tierInfo['requiresSbom'])",
        "- **Mutation Tests Required:** $($tierInfo['requiresMutationTests'])",
        '',
        '## Out of Scope',
        '',
        '- Standalone Studio control plane internals (project-viewer, portfolio FX, etalon tests).'
    ) -join "`n"

    $files['tasks/T-001-bootstrap.md'] = @(
        "# T-001 — Инициализация репозитория $Name",
        '',
        'Статус: in_progress',
        '',
        '## Зона файлов',
        '',
        '- `README.md`',
        '- `mise.toml`',
        '- `spec/delivery-brief.md`',
        '- `tasks/T-001-bootstrap.md`',
        '',
        '## Приёмка',
        '',
        "- Окружение собрано по профилям $(($seenProf -join ', ')) и стандарту класса $Tier."
    ) -join "`n"

    $ciCmdLines = [Collections.Generic.List[string]]::new()
    foreach ($sp in $selectedProfiles) {
        foreach ($cmd in @($sp['ciCommands'])) { $ciCmdLines.Add("- ``$cmd``") }
    }
    $files['README.md'] = @(
        "# $Name",
        '',
        "Independent product repository generated by Development Folder V3 (``$Tier``, NDA: ``$NdaLevel``).",
        '',
        '## Stack Profiles',
        '',
        (($selectedProfiles | ForEach-Object { "- ``$($_['id'])`` — $($_['title'])" }) -join "`n"),
        '',
        '## Verification',
        '',
        ($ciCmdLines -join "`n")
    ) -join "`n"

    $files['AGENTS.md'] = @(
        "# Agent Instructions — $Name",
        '',
        "- **Tier:** $Tier (min coverage $($tierInfo['minCoveragePct'])%)",
        "- **NDA Level:** $NdaLevel",
        '- Keep all changes inside the active `tasks/T-NNN*.md` `Зона файлов`.',
        '- Preserve UTF-8 without BOM, LF line endings, and never commit secrets or local host paths.'
    ) -join "`n"
    $files['CLAUDE.md'] = "See AGENTS.md (``tier=$Tier``, ``nda=$NdaLevel``)."
    $files['GEMINI.md'] = "See AGENTS.md (``tier=$Tier``, ``nda=$NdaLevel``)."

    $ciLines = [Collections.Generic.List[string]]::new()
    $ciLines.Add("name: ci-$Name")
    $ciLines.Add('')
    $ciLines.Add('on:')
    $ciLines.Add('  pull_request:')
    $ciLines.Add('  push:')
    $ciLines.Add('    branches: [main]')
    $ciLines.Add('')
    $ciLines.Add('jobs:')
    $ciLines.Add('  verify:')
    $ciLines.Add('    runs-on: ubuntu-latest')
    $ciLines.Add('    steps:')
    $ciLines.Add('      - uses: actions/checkout@v4')
    if ($miseTools.Count -gt 0) {
        $ciLines.Add('      - uses: jdx/mise-action@v2')
    }
    if ($seenProf.Contains('flutter-app')) {
        $ciLines.Add('      - uses: subosito/flutter-action@v2')
    }
    foreach ($s in $ciSteps) { $ciLines.Add($s) }
    $files['.github/workflows/ci.yml'] = ($ciLines -join "`n")

    if ($seenProf.Contains('ts-web')) {
        $files['.npmrc'] = "minimum-release-age=10080`nsave-exact=true"
        $pkg = [ordered]@{
            name            = $Name
            version         = '0.1.0'
            private         = $true
            scripts         = [ordered]@{ test = 'vitest run'; typecheck = 'tsc --noEmit' }
            devDependencies = [ordered]@{
                typescript = '5.7.3'
                vitest     = '3.0.0'
            }
        }
        $files['package.json'] = (($pkg | ConvertTo-Json -Depth 6) -replace "`r`n", "`n")
        $tsconfigObj = [ordered]@{
            compilerOptions = [ordered]@{
                target           = 'ES2022'
                module           = 'ESNext'
                moduleResolution = 'bundler'
                strict           = $true
                noEmit           = $true
                skipLibCheck     = $true
            }
            include = @('src', 'tests')
        }
        $files['tsconfig.json'] = (($tsconfigObj | ConvertTo-Json -Depth 6) -replace "`r`n", "`n")
        $files['src/index.ts'] = "export function health(): string {`n  return 'ok';`n}"
        $files['tests/index.test.ts'] = "import { describe, expect, it } from 'vitest';`nimport { health } from '../src/index';`n`ndescribe('health', () => {`n  it('returns ok', () => {`n    expect(health()).toBe('ok');`n  });`n});"
    }
    if ($seenProf.Contains('py-api') -or $seenProf.Contains('py-data')) {
        $pyDepsList = [Collections.Generic.List[string]]::new()
        if ($seenProf.Contains('py-api')) { $pyDepsList.Add('"fastapi>=0.115.0"') }
        if ($seenProf.Contains('py-data')) {
            $pyDepsList.Add('"polars>=1.18.0"')
            $pyDepsList.Add('"duckdb>=1.1.3"')
        }
        $files['pyproject.toml'] = @(
            '[project]',
            "name = `"$Name`"",
            'version = "0.1.0"',
            'requires-python = ">=3.12"',
            ('dependencies = [' + ($pyDepsList -join ', ') + ']'),
            '',
            '[dependency-groups]',
            'dev = ["pytest>=8.3.0", "ruff>=0.9.0"]',
            '',
            '[tool.pytest.ini_options]',
            'pythonpath = ["."]',
            '',
            '[tool.ruff]',
            'line-length = 100'
        ) -join "`n"
    }
    if ($seenProf.Contains('py-api')) {
        $files['src/app.py'] = "def health() -> dict[str, str]:`n    return {'status': 'ok'}"
        $files['tests/test_app.py'] = "from src.app import health`n`ndef test_health() -> None:`n    assert health() == {'status': 'ok'}"
    }
    if ($seenProf.Contains('py-data')) {
        $files['src/pipeline.py'] = @(
            'def summarize(values: list[int]) -> dict[str, int]:',
            '    return {''count'': len(values), ''total'': sum(values)}'
        ) -join "`n"
        $files['tests/test_pipeline.py'] = @(
            'from src.pipeline import summarize',
            '',
            'def test_summarize() -> None:',
            '    assert summarize([1, 2, 3]) == {''count'': 3, ''total'': 6}'
        ) -join "`n"
    }
    if ($seenProf.Contains('go-service')) {
        $files['go.mod'] = "module example.invalid/$Name`n`ngo 1.23"
        $files['cmd/server/main.go'] = "package main`n`nimport `"fmt`"`n`nfunc health() string { return `"ok`" }`n`nfunc main() {`n`tfmt.Println(health())`n}"
        $files['cmd/server/main_test.go'] = "package main`n`nimport `"testing`"`n`nfunc TestHealth(t *testing.T) {`n`tif got := health(); got != `"ok`" {`n`t`tt.Fatalf(`"expected ok, got %s`", got)`n`t}`n}"
    }
    if ($seenProf.Contains('flutter-app')) {
        $pkgName = $Name.Replace('-', '_')
        $files['pubspec.yaml'] = "name: $pkgName`ndescription: Product workspace`npublish_to: 'none'`nversion: 0.1.0+1`nenvironment:`n  sdk: '>=3.5.0 <4.0.0'`ndev_dependencies:`n  test: 1.25.15"
        $files['lib/main.dart'] = "String health() => 'ok';"
        $files['test/main_test.dart'] = "import 'package:test/test.dart';`nimport 'package:$pkgName/main.dart';`n`nvoid main() {`n  test('health returns ok', () => expect(health(), 'ok'));`n}"
    }
    if ($seenProf.Contains('docker-infra')) {
        $files['Dockerfile'] = @(
            'FROM alpine:3.20 AS runtime',
            'RUN addgroup -S app && adduser -S app -G app',
            'USER app',
            'WORKDIR /app',
            'CMD ["echo", "ready"]'
        ) -join "`n"
        $files['.dockerignore'] = @(
            '.git',
            '.worktrees',
            '.index',
            '.env',
            '.env.*',
            '*.pem',
            '*.key',
            'node_modules',
            '.venv',
            '__pycache__'
        ) -join "`n"
        $files['compose.dev.yaml'] = @(
            'services:',
            '  app:',
            '    build: .',
            '    restart: unless-stopped'
        ) -join "`n"
    }
    if ($seenProf.Contains('rust-service')) {
        $crateName = $Name.Replace('-', '_')
        $files['Cargo.toml'] = @(
            '[package]',
            "name = `"$crateName`"",
            'version = "0.1.0"',
            'edition = "2021"',
            '',
            '[dependencies]',
            '# Add pinned dependencies here'
        ) -join "`n"
        $files['src/main.rs'] = @(
            'pub fn health() -> &''static str {',
            '    "ok"',
            '}',
            '',
            'fn main() {',
            '    println!("{}", health());',
            '}',
            '',
            '#[cfg(test)]',
            'mod tests {',
            '    use super::health;',
            '',
            '    #[test]',
            '    fn health_returns_ok() {',
            '        assert_eq!(health(), "ok");',
            '    }',
            '}'
        ) -join "`n"
    }
    if ($seenProf.Contains('dotnet-api')) {
        $files["$Name.csproj"] = @(
            '<Project Sdk="Microsoft.NET.Sdk">',
            '  <PropertyGroup>',
            '    <OutputType>Exe</OutputType>',
            '    <TargetFramework>net9.0</TargetFramework>',
            '    <Nullable>enable</Nullable>',
            '    <ImplicitUsings>enable</ImplicitUsings>',
            '    <RestorePackagesWithLockFile>true</RestorePackagesWithLockFile>',
            '    <TreatWarningsAsErrors>true</TreatWarningsAsErrors>',
            '  </PropertyGroup>',
            '</Project>'
        ) -join "`n"
        $files['Directory.Packages.props'] = @(
            '<Project>',
            '  <PropertyGroup>',
            '    <ManagePackageVersionsCentrally>true</ManagePackageVersionsCentrally>',
            '  </PropertyGroup>',
            '</Project>'
        ) -join "`n"
        $files['Program.cs'] = @(
            'using StudioApp;',
            '',
            'Console.WriteLine(HealthService.Health());'
        ) -join "`n"
        $files['src/HealthService.cs'] = @(
            'namespace StudioApp;',
            '',
            'public static class HealthService',
            '{',
            '    public static string Health() => "ok";',
            '}'
        ) -join "`n"
        $files['tests/HealthServiceTests.cs'] = @(
            'namespace StudioApp.Tests;',
            '',
            'public static class HealthServiceTests',
            '{',
            '    public static bool VerifyOk() => StudioApp.HealthService.Health() == "ok";',
            '}'
        ) -join "`n"
    }
    if ($seenProf.Contains('db-stack')) {
        $files['compose.data.yaml'] = @(
            'services:',
            '  postgres:',
            '    image: postgres:17.2-alpine',
            '    environment:',
            '      POSTGRES_USER: ${POSTGRES_USER:-app}',
            '      POSTGRES_PASSWORD: ${POSTGRES_PASSWORD:?POSTGRES_PASSWORD required}',
            '      POSTGRES_DB: ${POSTGRES_DB:-app}',
            '    ports:',
            '      - "127.0.0.1:5432:5432"',
            '  redis:',
            '    image: redis:7.4-alpine',
            '    ports:',
            '      - "127.0.0.1:6379:6379"'
        ) -join "`n"
        $files['migrations/001_init.sql'] = @(
            '-- Initial schema baseline',
            'CREATE TABLE IF NOT EXISTS app_health (',
            '    id INTEGER PRIMARY KEY,',
            '    checked_at TEXT NOT NULL',
            ');'
        ) -join "`n"
    }

    if (-not $DryRun) {
        [void][IO.Directory]::CreateDirectory($targetDir)
        foreach ($rel in $files.Keys) {
            $outPath = Assert-KbLocalPath -Path (Join-Path $targetDir $rel) -MustExist $false
            $pDir = Split-Path -Parent $outPath
            if (-not [IO.Directory]::Exists($pDir)) { [void][IO.Directory]::CreateDirectory($pDir) }
            $normalized = ($files[$rel] -replace "`r`n", "`n").TrimEnd() + "`n"
            [IO.File]::WriteAllBytes($outPath, $script:FactoryUtf8.GetBytes($normalized))
        }

        $null = Invoke-FactoryGit -WorkingDirectory $targetDir -Arguments @('init', '--initial-branch=main')
        $null = Invoke-FactoryGit -WorkingDirectory $targetDir -Arguments @('config', 'core.autocrlf', 'false')

        $authorName = if (-not [string]::IsNullOrWhiteSpace($GitAuthorName)) { $GitAuthorName } else { 'studio-bootstrap' }
        $authorEmail = if (-not [string]::IsNullOrWhiteSpace($GitAuthorEmail)) { $GitAuthorEmail } else { 'bootstrap@studio.invalid' }
        $null = Invoke-FactoryGit -WorkingDirectory $targetDir -Arguments @('config', 'user.name', $authorName)
        $null = Invoke-FactoryGit -WorkingDirectory $targetDir -Arguments @('config', 'user.email', $authorEmail)
        $null = Invoke-FactoryGit -WorkingDirectory $targetDir -Arguments @('add', '.')
        $null = Invoke-FactoryGit -WorkingDirectory $targetDir -Arguments @('commit', '-m', "chore(bootstrap): scaffold $Name ($Tier, $($seenProf -join '+'))")
    }

    return [pscustomobject][ordered]@{
        status     = if ($DryRun) { 'dry_run' } else { 'created' }
        projectId  = $projectUuid
        name       = $Name
        clientName = $ClientName
        tier       = $Tier
        ndaLevel   = $NdaLevel
        profiles   = @($seenProf)
        targetDir  = $targetDir
        fileCount  = $files.Count
        files      = @($files.Keys)
    }
}

Export-ModuleMember -Function @(
    'Get-DfProjectProfiles',
    'New-DfProject'
)
