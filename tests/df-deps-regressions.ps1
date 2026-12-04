#Requires -Version 7.6
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

. (Join-Path $PSScriptRoot 'git-fixture-temp.ps1')
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
Import-Module (Join-Path $repoRoot 'scripts/lib/ProjectFactory.psm1') -Force
Import-Module (Join-Path $repoRoot 'scripts/lib/DepsAudit.psm1') -Force

function Assert-That([bool]$Condition, [string]$Name) {
    if (-not $Condition) { throw "FAIL: $Name" }
    Write-Host "PASS: $Name"
}

$utf8 = [Text.UTF8Encoding]::new($false, $true)
$fixtureRoot = Join-Path ([IO.Path]::GetTempPath()) ('df-deps-' + [guid]::NewGuid().ToString('N'))
New-GitFixtureTempDirectory $fixtureRoot
try {
    # 1. Clean 9-profile composite repo with lockfiles -> status 'pass'
    $cleanParent = Join-Path $fixtureRoot 'clean'
    [void][IO.Directory]::CreateDirectory($cleanParent)
    $created = New-DfProject `
        -ControlPlaneRoot $repoRoot `
        -Name 'clean-app' `
        -Destination $cleanParent `
        -Profiles @('ts-web', 'py-api', 'go-service', 'flutter-app', 'docker-infra', 'rust-service', 'dotnet-api', 'py-data', 'db-stack') `
        -Tier 'C3' `
        -NdaLevel 'strict-local-only'
    $cleanDir = $created.targetDir
    foreach ($lock in @('pnpm-lock.yaml', 'uv.lock', 'pubspec.lock', 'Cargo.lock', 'packages.lock.json')) {
        [IO.File]::WriteAllText((Join-Path $cleanDir $lock), "lockfile-v1`n", $utf8)
    }

    $cleanAudit = Invoke-DfDepsAudit -ProjectRoot $cleanDir
    Assert-That ($cleanAudit.status -ceq 'pass' -and $cleanAudit.detectedStacks.Count -eq 9 -and $cleanAudit.misePresent -and $cleanAudit.summary.errors -eq 0 -and $cleanAudit.summary.warnings -eq 0) 'Clean 9-profile repo passes Invoke-DfDepsAudit with 0 errors and 0 warnings'

    # 2. Violated repo across all stacks -> status 'fail' with exact error codes
    $badDir = Join-Path $fixtureRoot 'violated'
    [void][IO.Directory]::CreateDirectory($badDir)
    [IO.File]::WriteAllText((Join-Path $badDir 'package.json'), '{"name":"bad","dependencies":{"left-pad":"*","chalk":"^5.3.0"}}' + "`n", $utf8)
    [IO.File]::WriteAllText((Join-Path $badDir '.npmrc'), "minimum-release-age=60`n", $utf8)
    [IO.File]::WriteAllText((Join-Path $badDir 'pyproject.toml'), '[project]' + "`n" + 'dependencies = ["requests==*"]' + "`n", $utf8)
    [IO.File]::WriteAllText((Join-Path $badDir 'go.mod'), "module example.invalid/bad`n`ngo 1.20`n", $utf8)
    [IO.File]::WriteAllText((Join-Path $badDir 'pubspec.yaml'), "name: bad`ndependencies:`n  http: any`n", $utf8)
    [IO.File]::WriteAllText((Join-Path $badDir 'Dockerfile'), "FROM alpine:latest`nCMD [`"sh`"]`n", $utf8)
    [IO.File]::WriteAllText((Join-Path $badDir 'Cargo.toml'), "[package]`nname = `"bad`"`nversion = `"0.1.0`"`n[dependencies]`nserde = `"*`"`n", $utf8)
    [IO.File]::WriteAllText((Join-Path $badDir 'bad.csproj'), "<Project Sdk=`"Microsoft.NET.Sdk`"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup><ItemGroup><PackageReference Include=`"Newtonsoft.Json`" Version=`"*`" /></ItemGroup></Project>`n", $utf8)
    [IO.File]::WriteAllText((Join-Path $badDir 'compose.data.yaml'), "services:`n  db:`n    image: postgres:latest`n", $utf8)

    $badAudit = Invoke-DfDepsAudit -ProjectRoot $badDir -Tier 'C3'
    $codes = @($badAudit.findings | ForEach-Object { $_['code'] })
    Assert-That ($badAudit.status -ceq 'fail' -and $badAudit.tier -ceq 'C3') 'Violated repo returns status fail under tier C3'
    foreach ($expectedCode in @(
        'DEPS_NPMRC_QUARANTINE_MISSING',
        'DEPS_NPMRC_SAVE_EXACT_MISSING',
        'DEPS_TS_UNPINNED_VERSION',
        'DEPS_TS_FLOATING_RANGE',
        'DEPS_PY_UNPINNED_VERSION',
        'DEPS_GO_VERSION_TOO_OLD',
        'DEPS_FLUTTER_ANY_VERSION',
        'DEPS_DOCKER_FLOATING_TAG',
        'DEPS_DOCKER_ROOT_USER',
        'DEPS_DOCKER_IGNORE_MISSING',
        'DEPS_RUST_LOCKFILE_MISSING',
        'DEPS_RUST_UNPINNED_VERSION',
        'DEPS_DOTNET_LOCKFILE_MISSING',
        'DEPS_DOTNET_LOCK_MODE_DISABLED',
        'DEPS_DOTNET_UNPINNED_VERSION',
        'DEPS_DB_FLOATING_IMAGE'
    )) {
        Assert-That ($codes -ccontains $expectedCode) "DepsAudit reports expected finding $expectedCode"
    }
    foreach ($lockCode in @('DEPS_TS_LOCKFILE_MISSING', 'DEPS_PY_LOCKFILE_MISSING', 'DEPS_FLUTTER_LOCKFILE_MISSING', 'DEPS_RUST_LOCKFILE_MISSING', 'DEPS_DOTNET_LOCKFILE_MISSING')) {
        $lockFinding = @($badAudit.findings | Where-Object { $_['code'] -ceq $lockCode }) | Select-Object -First 1
        Assert-That ($null -ne $lockFinding -and $lockFinding['severity'] -ceq 'error') "Tier C3 escalates $lockCode to error severity"
    }

    # 3. Edge-case hardening regressions: last-wins .npmrc, pyproject glob no false-positive, go multiline require, bare pubspec dep, multi-stage & custom registry port Dockerfile
    $edgeDir = Join-Path $fixtureRoot 'edge-cases'
    [void][IO.Directory]::CreateDirectory($edgeDir)
    [IO.File]::WriteAllText((Join-Path $edgeDir 'package.json'), '{"name":"edge","dependencies":{"zod":"3.24.0"}}' + "`n", $utf8)
    [IO.File]::WriteAllText((Join-Path $edgeDir 'pnpm-lock.yaml'), "lock`n", $utf8)
    [IO.File]::WriteAllText((Join-Path $edgeDir '.npmrc'), "minimum-release-age=10080`nsave-exact=true`nminimum-release-age=0`nsave-exact=false`n", $utf8)
    [IO.File]::WriteAllText((Join-Path $edgeDir 'pyproject.toml'), "[project]`nname=`"edge`"`ndependencies=[`"fastapi>=0.115.0`"]`n`n[tool.setuptools.packages.find]`ninclude=[`"app*`"]`n", $utf8)
    [IO.File]::WriteAllText((Join-Path $edgeDir 'uv.lock'), "lock`n", $utf8)
    [IO.File]::WriteAllText((Join-Path $edgeDir 'go.mod'), "module example.invalid/edge`n`ngo 1.23`n`nrequire (`n`texample.invalid/dep v1.0.0`n)`n", $utf8)
    [IO.File]::WriteAllText((Join-Path $edgeDir 'pubspec.yaml'), "name: edge`ndependencies:`n  foo:`n", $utf8)
    [IO.File]::WriteAllText((Join-Path $edgeDir 'pubspec.lock'), "lock`n", $utf8)
    [IO.File]::WriteAllText((Join-Path $edgeDir 'Dockerfile'), "FROM alpine:3.20 AS builder`nUSER app`nFROM localhost:5000/app`nCMD [`"app`"]`n", $utf8)
    [IO.File]::WriteAllText((Join-Path $edgeDir '.dockerignore'), ".git`n", $utf8)

    $edgeAudit = Invoke-DfDepsAudit -ProjectRoot $edgeDir -Tier 'C2'
    $edgeCodes = @($edgeAudit.findings | ForEach-Object { $_['code'] })
    Assert-That ($edgeCodes -ccontains 'DEPS_NPMRC_QUARANTINE_MISSING') '.npmrc last-wins overrides earlier minimum-release-age=10080'
    Assert-That ($edgeCodes -ccontains 'DEPS_NPMRC_SAVE_EXACT_MISSING') '.npmrc last-wins overrides earlier save-exact=true'
    Assert-That (-not ($edgeCodes -ccontains 'DEPS_PY_UNPINNED_VERSION')) 'pyproject [tool.setuptools.packages.find] app* glob does not false-positive'
    Assert-That ($edgeCodes -ccontains 'DEPS_GO_SUM_MISSING') 'go.mod multiline require(...) without go.sum triggers DEPS_GO_SUM_MISSING'
    Assert-That ($edgeCodes -ccontains 'DEPS_FLUTTER_ANY_VERSION') 'pubspec.yaml bare foo: without constraint triggers DEPS_FLUTTER_ANY_VERSION'
    Assert-That ($edgeCodes -ccontains 'DEPS_DOCKER_ROOT_USER') 'Dockerfile multi-stage resets USER per FROM stage'
    Assert-That ($edgeCodes -ccontains 'DEPS_DOCKER_FLOATING_TAG') 'Dockerfile detects untagged localhost:5000/app despite registry port'

    # 4. df deps audit CLI returns non-zero exit code on fail, and df new forwards GitAuthorName/GitAuthorEmail
    & pwsh -NoLogo -NoProfile -NonInteractive -File (Join-Path $repoRoot 'scripts/df.ps1') deps audit -ProjectRoot $badDir -Tier C3 -Json *> $null
    Assert-That ($LASTEXITCODE -ne 0) 'df deps audit CLI exits non-zero when audit status is fail'

    $cliAuthDest = Join-Path $fixtureRoot 'cli-author'
    [void][IO.Directory]::CreateDirectory($cliAuthDest)
    & pwsh -NoLogo -NoProfile -NonInteractive -File (Join-Path $repoRoot 'scripts/df.ps1') new -Name 'author-test' -Destination $cliAuthDest -Profiles 'go-service' -GitAuthorName 'Alice Dev' -GitAuthorEmail 'alice@example.invalid' -Json *> $null
    Assert-That ($LASTEXITCODE -eq 0) 'df new CLI accepts GitAuthorName and GitAuthorEmail'
    $authorRepo = Join-Path $cliAuthDest 'author-test'
    $gitExe = (Get-Command git -CommandType Application | Select-Object -First 1).Source
    $gPsi = [Diagnostics.ProcessStartInfo]::new($gitExe)
    $gPsi.UseShellExecute = $false; $gPsi.RedirectStandardOutput = $true; $gPsi.StandardOutputEncoding = $utf8
    foreach ($k in @($gPsi.Environment.Keys)) { if ($k.StartsWith('GIT_', [StringComparison]::OrdinalIgnoreCase)) { $null = $gPsi.Environment.Remove($k) } }
    $gPsi.ArgumentList.Add('-C'); $gPsi.ArgumentList.Add($authorRepo); $gPsi.ArgumentList.Add('config'); $gPsi.ArgumentList.Add('user.name')
    $pGn = [Diagnostics.Process]::Start($gPsi); $cfgName = $pGn.StandardOutput.ReadToEnd().Trim(); $null = $pGn.WaitForExit(10000); $pGn.Dispose()
    $gPsi.ArgumentList.Clear(); $gPsi.ArgumentList.Add('-C'); $gPsi.ArgumentList.Add($authorRepo); $gPsi.ArgumentList.Add('config'); $gPsi.ArgumentList.Add('user.email')
    $pGe = [Diagnostics.Process]::Start($gPsi); $cfgEmail = $pGe.StandardOutput.ReadToEnd().Trim(); $null = $pGe.WaitForExit(10000); $pGe.Dispose()
    Assert-That ($cfgName -ceq 'Alice Dev' -and $cfgEmail -ceq 'alice@example.invalid') 'df new forwards GitAuthorName and GitAuthorEmail to git config'

    # 5. UNC path fails closed
    $uncErr = $false
    try { $null = Invoke-DfDepsAudit -ProjectRoot '\\fileserver\share\repo' } catch { $uncErr = ($_.Exception.Message -ceq 'KB2_INVALID_PATH') }
    Assert-That $uncErr 'Invoke-DfDepsAudit rejects UNC ProjectRoot fail-closed'

    # 6. Offline CycloneDX 1.5 SBOM generation across 7 stacks + df deps sbom CLI
    $sbomRepo = Join-Path $fixtureRoot 'sbom-polyglot'
    [void][IO.Directory]::CreateDirectory($sbomRepo)
    [IO.File]::WriteAllText((Join-Path $sbomRepo 'package.json'), '{"name":"poly","dependencies":{"zod":"3.24.0"}}' + "`n", $utf8)
    [IO.File]::WriteAllText((Join-Path $sbomRepo 'pyproject.toml'), "[project]`nname=`"poly`"`ndependencies=[`"fastapi>=0.115.0`"]`n", $utf8)
    [IO.File]::WriteAllText((Join-Path $sbomRepo 'go.mod'), "module example.invalid/poly`n`ngo 1.23`n`nrequire (`n`texample.invalid/mod v1.2.3`n)`n", $utf8)
    [IO.File]::WriteAllText((Join-Path $sbomRepo 'pubspec.yaml'), "name: poly`ndependencies:`n  http: ^1.2.0`n", $utf8)
    [IO.File]::WriteAllText((Join-Path $sbomRepo 'Dockerfile'), "FROM alpine:3.20 AS runtime`nUSER app`n", $utf8)
    [IO.File]::WriteAllText((Join-Path $sbomRepo 'Cargo.toml'), "[package]`nname = `"poly`"`nversion = `"0.1.0`"`n[dependencies]`nserde = `"1.0.217`"`n", $utf8)
    [IO.File]::WriteAllText((Join-Path $sbomRepo 'poly.csproj'), "<Project Sdk=`"Microsoft.NET.Sdk`"><PropertyGroup><TargetFramework>net9.0</TargetFramework><RestorePackagesWithLockFile>true</RestorePackagesWithLockFile></PropertyGroup><ItemGroup><PackageReference Include=`"Serilog`" Version=`"4.1.0`" /></ItemGroup></Project>`n", $utf8)
    [IO.File]::WriteAllText((Join-Path $sbomRepo 'compose.data.yaml'), "services:`n  cache:`n    image: redis:7.4-alpine`n", $utf8)

    $sbomOutPath = Join-Path $fixtureRoot 'out/sbom.cdx.json'
    $sbomRes1 = New-DfSbom -ProjectRoot $sbomRepo -OutPath $sbomOutPath -Timestamp '2026-12-04T00:00:00Z'
    $sbomRes2 = New-DfSbom -ProjectRoot $sbomRepo -Timestamp '2026-12-04T00:00:00Z'
    $purls = @($sbomRes1.sbom.components | ForEach-Object { $_['purl'] })
    $writtenSha = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([IO.File]::ReadAllBytes($sbomOutPath))).ToLowerInvariant()
    Assert-That ($sbomRes1.bomFormat -ceq 'CycloneDX' -and $sbomRes1.specVersion -ceq '1.5' -and $sbomRes1.componentCount -eq 8 -and $sbomRes1.detectedStacks.Count -eq 8) 'New-DfSbom builds CycloneDX 1.5 SBOM with components across all detected stacks'
    Assert-That (($purls -ccontains 'pkg:npm/zod@3.24.0') -and ($purls -ccontains 'pkg:pypi/fastapi@0.115.0') -and ($purls -ccontains 'pkg:golang/example.invalid/mod@v1.2.3') -and ($purls -ccontains 'pkg:pub/http@1.2.0') -and ($purls -ccontains 'pkg:oci/alpine@3.20') -and ($purls -ccontains 'pkg:oci/redis@7.4-alpine') -and ($purls -ccontains 'pkg:cargo/serde@1.0.217') -and ($purls -ccontains 'pkg:nuget/Serilog@4.1.0')) 'New-DfSbom emits valid PURLs for npm, pypi, golang, pub, oci (incl. db-stack), cargo, and nuget'
    Assert-That ($sbomRes1.sbomSha256 -ceq $sbomRes2.sbomSha256 -and $sbomRes1.sbomSha256 -ceq $writtenSha) 'New-DfSbom output and SHA-256 are deterministic and match written file bytes'

    $uncSbomErr = $false
    try { $null = New-DfSbom -ProjectRoot $sbomRepo -OutPath '\\server\share\sbom.json' } catch { $uncSbomErr = ($_.Exception.Message -ceq 'KB2_INVALID_PATH') }
    Assert-That $uncSbomErr 'New-DfSbom rejects UNC OutPath fail-closed'

    $cliSbomOut = Join-Path $fixtureRoot 'out/cli-sbom.json'
    $cliSbomRaw = & pwsh -NoLogo -NoProfile -NonInteractive -File (Join-Path $repoRoot 'scripts/df.ps1') deps sbom -ProjectRoot $sbomRepo -OutPath $cliSbomOut -Json
    $cliSbomExit = $LASTEXITCODE
    $cliSbomObj = ($cliSbomRaw -join "`n") | ConvertFrom-Json
    Assert-That ($cliSbomExit -eq 0 -and $cliSbomObj.bomFormat -ceq 'CycloneDX' -and $cliSbomObj.specVersion -ceq '1.5' -and (Test-Path -LiteralPath $cliSbomOut -PathType Leaf)) 'df deps sbom CLI generates CycloneDX 1.5 JSON output file'

    # T-234: SARIF 2.1.0 L2 export with zero host path leakage
    $syntheticAudit = [pscustomobject]@{
        status   = 'fail'
        findings = @(
            [ordered]@{
                severity = 'error'
                code     = 'DEPS_PY_UNPINNED_DEP'
                stack    = 'py-api'
                file     = 'C:\secret\user\project\requirements.txt'
                message  = 'Unpinned dependency found inside C:\secret\user\project\requirements.txt'
            }
        )
    }
    $sarifPath = Join-Path $fixtureRoot 'out/deps-audit.sarif'
    $sarifRes = ConvertTo-DfSarifReport -AuditResult $syntheticAudit -OutPath $sarifPath
    $sarifRaw = [IO.File]::ReadAllText($sarifPath, $utf8)
    Assert-That (
        $sarifRes.format -ceq 'sarif-2.1.0' -and
        $sarifRes.level -ceq 'L2' -and
        $sarifRes.findingCount -eq 1 -and
        $sarifRes.sarif.version -ceq '2.1.0' -and
        $sarifRes.sarif.runs[0].results[0].locations[0].physicalLocation.artifactLocation.uri -ceq 'requirements.txt' -and
        -not ($sarifRaw -match 'C:\\secret|/Users/|/home/')
    ) 'ConvertTo-DfSarifReport produces SARIF 2.1.0 L2 with zero host path leakage'

    $cliSarifPath = Join-Path $fixtureRoot 'out/cli-deps.sarif'
    $cliAuditRaw = & pwsh -NoLogo -NoProfile -NonInteractive -File (Join-Path $repoRoot 'scripts/df.ps1') deps audit -ProjectRoot $cleanDir -SarifOutPath $cliSarifPath -Json
    $cliAuditObj = ($cliAuditRaw -join "`n") | ConvertFrom-Json
    Assert-That ($LASTEXITCODE -eq 0 -and $cliAuditObj.sarifOutPath -ceq $cliSarifPath -and (Test-Path -LiteralPath $cliSarifPath -PathType Leaf)) 'df deps audit -SarifOutPath writes SARIF artifact alongside audit JSON'
} finally {
    Remove-GitFixtureTempDirectory $fixtureRoot
}
