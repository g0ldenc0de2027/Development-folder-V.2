#Requires -Version 7.6
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

. (Join-Path $PSScriptRoot 'git-fixture-temp.ps1')
$repoRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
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
    # R-089: a relative -ProjectRoot is relative to the current PowerShell location.
    $depsProjects = Join-Path $fixtureRoot 'projects'
    $depsName = 'demo service'
    $depsProject = Join-Path $depsProjects $depsName
    [void][IO.Directory]::CreateDirectory($depsProject)
    [IO.File]::WriteAllText((Join-Path $depsProject 'go.mod'), "module example.invalid/demo`n`ngo 1.23`n", $utf8)
    $runDeps = 'param($cli,$dir,$verb,$project) Set-Location -LiteralPath $dir; & $cli deps $verb -ProjectRoot $project -Json'
    $cli = Join-Path $repoRoot 'scripts/df.ps1'
    Push-Location -LiteralPath $fixtureRoot
    try {
        foreach ($verb in @('audit', 'sbom')) {
            foreach ($project in @($depsProject, $depsName)) {
                $json = & pwsh -NoLogo -NoProfile -NonInteractive -CommandWithArgs $runDeps $cli $depsProjects $verb $project
                $ok = $LASTEXITCODE -eq 0
                $result = if ($ok) { $json | ConvertFrom-Json } else { $null }
                $kind = if ($project -eq $depsName) { 'relative' } else { 'absolute' }
                Assert-That ($ok -and $result.projectRoot -ceq $depsProject -and $result.detectedStacks -contains 'go-service') "R-089: deps $verb uses the selected $kind project after Set-Location"
            }
        }
    } finally {
        Pop-Location
    }

    $ticketDir = Join-Path $fixtureRoot 't243'
    [void][IO.Directory]::CreateDirectory($ticketDir)
    $failures = [Collections.Generic.List[string]]::new()
    if ((Invoke-DfDepsAudit -ProjectRoot $ticketDir).status -cne 'NOT_COVERED') {
        $failures.Add('Empty project must report NOT_COVERED')
    }
    $manifest = Join-Path $ticketDir 'package.json'
    [IO.File]::WriteAllText($manifest, '{"dependencies":', $utf8)
    try {
        $null = New-DfSbom -ProjectRoot $ticketDir
        $failures.Add('Malformed package.json must stop SBOM generation')
    } catch {
        if ($_.Exception.Message -cne 'DEPS_TS_INVALID_PACKAGE_JSON') { throw }
    }
    [IO.File]::WriteAllText($manifest, '{"name":"ticket","dependencies":{"direct":"^1.0.0"}}', $utf8)
    [IO.File]::WriteAllText((Join-Path $ticketDir '.npmrc'), ("min-release-age=7" + [char]10 + 'save-exact=true'), $utf8)
    [IO.File]::WriteAllText((Join-Path $ticketDir 'package-lock.json'), '{"lockfileVersion":3,"packages":{"":{"name":"ticket","dependencies":{"direct":"^1.0.0"}},"node_modules/direct":{"version":"1.1.0","license":"MIT","dependencies":{"transitive":"2.0.0"}},"node_modules/transitive":{"version":"2.0.0","license":"MIT OR AGPL-3.0-only"}}}', $utf8)
    $guardAudit = Invoke-DfDepsAudit -ProjectRoot $ticketDir -Tier C2
    if ('DEPS_SPDX_COPYLEFT' -cnotin @($guardAudit.findings | ForEach-Object { $_['code'] })) {
        $failures.Add('C2 must block AGPL-3.0-only from transitive license metadata')
    }
    if (-not (Get-Command New-DfSbom).Parameters.ContainsKey('TimestampUtc')) {
        $failures.Add('SBOM must support reproducible SHA-256 via TimestampUtc')
    }
    Assert-That ($failures.Count -eq 0) ('T-243 reproductions covered ' + ($failures -join ' | '))

    $blocked = $false
    $blockedPath = Join-Path $ticketDir 'blocked.cdx.json'
    try {
        $null = New-DfSbom -ProjectRoot $ticketDir -OutPath $blockedPath
    } catch {
        $blocked = $_.Exception.Message -ceq 'DEPS_SPDX_COPYLEFT' -and $_.TargetObject.spdxLicenseGuard.status -ceq 'FAIL'
    }
    Assert-That ($blocked -and -not [IO.File]::Exists($blockedPath)) 'C2 SPDX guard stops SBOM publication'
    Assert-That ((Invoke-DfDepsAudit -ProjectRoot $ticketDir -Tier C1).spdxLicenseGuard.status -ceq 'NOT_COVERED') 'C1 leaves the proprietary license guard inapplicable'
    [IO.File]::WriteAllText((Join-Path $ticketDir '.etalon.json'), '{"tier":"C2","spdxLicenseAllowlist":["AGPL-3.0-only"]}', $utf8)
    $ignoredEtalon = Invoke-DfDepsAudit -ProjectRoot $ticketDir
    Assert-That ($ignoredEtalon.spdxLicenseGuard.status -ceq 'FAIL' -and ('DEPS_ETALON_ALLOWLIST_IGNORED' -cin @($ignoredEtalon.findings | ForEach-Object { $_['code'] }))) 'Project .etalon.json spdxLicenseAllowlist is ignored (DEPS_ETALON_ALLOWLIST_IGNORED)'
    $cpPolicyPath = Join-Path $fixtureRoot 'cp-deps-policy.json'
    [IO.File]::WriteAllText($cpPolicyPath, '{"spdxLicenseAllowlist":["AGPL-3.0-only"]}', $utf8)
    $accepted = Invoke-DfDepsAudit -ProjectRoot $ticketDir -ControlPlanePolicyPath $cpPolicyPath
    Assert-That ($accepted.spdxLicenseGuard.status -ceq 'PASS' -and $accepted.resolution.status -ceq 'PASS' -and $accepted.vulnerabilities.status -ceq 'NOT_COVERED') 'An exact control-plane SPDX exception passes policy while the CVE dimension remains uncovered'

    $fixedTime = [DateTimeOffset]::FromUnixTimeSeconds(0)
    $firstPath = Join-Path $ticketDir 'first.cdx.json'
    $secondPath = Join-Path $ticketDir 'second.cdx.json'
    $resolved = New-DfSbom -ProjectRoot $ticketDir -Mode resolved-lock -TimestampUtc $fixedTime -ControlPlanePolicyPath $cpPolicyPath -OutPath $firstPath
    $savedEpoch = $env:SOURCE_DATE_EPOCH
    try {
        $env:SOURCE_DATE_EPOCH = '0'
        $fromEpoch = New-DfSbom -ProjectRoot $ticketDir -ControlPlanePolicyPath $cpPolicyPath -OutPath $secondPath
    } finally {
        $env:SOURCE_DATE_EPOCH = $savedEpoch
    }
    $resolvedPurls = @($resolved.sbom.components | ForEach-Object { $_.purl })
    Assert-That ($resolved.mode -ceq 'resolved-lock' -and $resolved.complete -and $resolvedPurls.Count -eq 2 -and 'pkg:npm/direct@1.1.0' -cin $resolvedPurls -and 'pkg:npm/transitive@2.0.0' -cin $resolvedPurls) 'Resolved SBOM uses exact direct and transitive versions'
    Assert-That ($resolved.sbomSha256 -ceq $fromEpoch.sbomSha256 -and $resolved.sbomSha256 -eq (Get-FileHash -LiteralPath $firstPath).Hash -and $resolved.sbomSha256 -eq (Get-FileHash -LiteralPath $secondPath).Hash) 'TimestampUtc and SOURCE_DATE_EPOCH produce identical written SHA-256'
    $declared = New-DfSbom -ProjectRoot $ticketDir -Mode declarative-inventory -TimestampUtc $fixedTime -ControlPlanePolicyPath $cpPolicyPath
    Assert-That ($declared.mode -ceq 'declarative-inventory' -and -not $declared.complete -and $declared.componentCount -eq 1 -and $declared.sbom.components[0].purl -ceq 'pkg:npm/direct@1.0.0') 'Declarative SBOM uses manifest inventory and advertises incomplete resolution'
    [IO.File]::WriteAllText((Join-Path $ticketDir 'package-lock.json'), '{"packages":', $utf8)
    $badLock = Invoke-DfDepsAudit -ProjectRoot $ticketDir -ControlPlanePolicyPath $cpPolicyPath
    Assert-That ($badLock.resolution.status -ceq 'FAIL' -and $badLock.policy.status -ceq 'PASS') 'Malformed npm lock JSON fails only the resolution dimension'
    [IO.File]::WriteAllText((Join-Path $ticketDir 'package-lock.json'), '{"lockfileVersion":3,"packages":{"":{"dependencies":{"direct":"^1.0.0"}},"node_modules/direct":{"version":"1.1.0","dependencies":{"missing":"2.0.0"}}}}', $utf8)
    $incomplete = New-DfSbom -ProjectRoot $ticketDir -Mode resolved-lock -TimestampUtc $fixedTime -ControlPlanePolicyPath $cpPolicyPath
    Assert-That ($incomplete.mode -ceq 'resolved-lock' -and -not $incomplete.complete -and $incomplete.componentCount -eq 1) 'An unresolved transitive entry keeps lock inventory incomplete'

    $cargoDir = Join-Path $fixtureRoot 'cargo-lock'
    [void][IO.Directory]::CreateDirectory($cargoDir)
    [IO.File]::WriteAllText((Join-Path $cargoDir 'Cargo.toml'), (@('[package]', 'name = "demo"', 'version = "1.0.0"', '[dependencies]', 'direct = "1.0"') -join [char]10), $utf8)
    [IO.File]::WriteAllText((Join-Path $cargoDir 'Cargo.lock'), (@('version = 4', '[[package]]', 'name = "direct"', 'version = "1.2.3"', 'dependencies = ["child"]', '[[package]]', 'name = "child"', 'version = "2.0.1"') -join [char]10), $utf8)
    $cargoSbom = New-DfSbom -ProjectRoot $cargoDir -TimestampUtc $fixedTime
    Assert-That ($cargoSbom.mode -ceq 'resolved-lock' -and $cargoSbom.complete -and $cargoSbom.componentCount -eq 2 -and 'pkg:cargo/child@2.0.1' -cin @($cargoSbom.sbom.components | ForEach-Object { $_.purl })) 'Cargo lock SBOM includes the transitive version'

    # 1. Clean 9-profile policy with no vulnerability snapshot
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
    Assert-That ($cleanAudit.status -ceq 'NOT_COVERED' -and $cleanAudit.policy.status -ceq 'PASS' -and $cleanAudit.vulnerabilities.status -ceq 'NOT_COVERED' -and $cleanAudit.detectedStacks.Count -eq 9 -and $cleanAudit.misePresent -and $cleanAudit.summary.errors -eq 0 -and $cleanAudit.summary.warnings -eq 0) 'Clean 9-profile policy passes with zero findings and no vulnerability coverage'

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

    # 7. T-257 V319-RELEASE-01: Nested package.json discovery and deterministic SBOM timestamp without SOURCE_DATE_EPOCH
    $nestedDir = Join-Path $fixtureRoot 'nested-ts'
    [void][IO.Directory]::CreateDirectory((Join-Path $nestedDir 'control-center'))
    [IO.File]::WriteAllText((Join-Path $nestedDir 'control-center/package.json'), '{"name":"sub-cc","dependencies":{"zod":"4.0.0"}}' + "`n", $utf8)
    $nestedAudit = Invoke-DfDepsAudit -ProjectRoot $nestedDir -Tier 'C2'
    $nestedSbom1 = New-DfSbom -ProjectRoot $nestedDir
    Start-Sleep -Milliseconds 1100
    $nestedSbom2 = New-DfSbom -ProjectRoot $nestedDir
    Assert-That (
        ('ts-web' -cin $nestedAudit.detectedStacks) -and
        ('DEPS_NPMRC_QUARANTINE_MISSING' -cin @($nestedAudit.findings | ForEach-Object { $_['code'] })) -and
        ($nestedSbom1.sbom.metadata.timestamp -ceq '1970-01-01T00:00:00.0000000+00:00') -and
        ($nestedSbom1.sbomSha256 -ceq $nestedSbom2.sbomSha256) -and
        ($nestedSbom1.sbom.components[0].properties | Where-Object { $_.name -ceq 'studio:manifest' } | Select-Object -First 1).value -ceq 'control-center/package.json'
    ) 'DepsAudit/New-DfSbom discover nested control-center/package.json and produce deterministic timestamp without SOURCE_DATE_EPOCH'

    # 8. T-260 V319-FACTORY-01: pnpm-lock.yaml and uv.lock parsers produce resolved-lock SBOMs
    $pnpmDir = Join-Path $fixtureRoot 'pnpm-resolved'
    [void][IO.Directory]::CreateDirectory($pnpmDir)
    [IO.File]::WriteAllText((Join-Path $pnpmDir '.npmrc'), "minimum-release-age=10080`nsave-exact=true`n", $utf8)
    [IO.File]::WriteAllText((Join-Path $pnpmDir 'package.json'), '{"name":"pnpm-app","dependencies":{"zod":"3.24.0"},"devDependencies":{"typescript":"5.7.3"}}' + "`n", $utf8)
    $pnpmLockSample = @(
        "lockfileVersion: '9.0'",
        'importers:',
        '  .:',
        '    dependencies:',
        '      zod:',
        '        specifier: 3.24.0',
        '        version: 3.24.2',
        'packages:',
        "  'zod@3.24.2':",
        "    resolution: {integrity: sha512-abc}",
        "  'typescript@5.7.3':",
        "    resolution: {integrity: sha512-def}",
        "  '@types/node@22.10.2':",
        "    resolution: {integrity: sha512-ghi}"
    ) -join "`n"
    [IO.File]::WriteAllText((Join-Path $pnpmDir 'pnpm-lock.yaml'), ($pnpmLockSample + "`n"), $utf8)
    $pnpmAudit = Invoke-DfDepsAudit -ProjectRoot $pnpmDir -Tier 'C2'
    $pnpmSbom = New-DfSbom -ProjectRoot $pnpmDir -TimestampUtc $fixedTime
    $pnpmPurls = @($pnpmSbom.sbom.components | ForEach-Object { $_.purl })
    Assert-That (
        $pnpmAudit.resolution.complete -and
        $pnpmAudit.resolution.status -ceq 'PASS' -and
        ($pnpmAudit.resolution.source -ccontains 'pnpm-lock.yaml') -and
        $pnpmAudit.spdxLicenseGuard.status -ceq 'NOT_COVERED' -and
        $pnpmAudit.spdxLicenseGuard.dependencyLicenseCoverage.total -eq 3 -and
        $pnpmAudit.spdxLicenseGuard.dependencyLicenseCoverage.withLicense -eq 0 -and
        $pnpmSbom.mode -ceq 'resolved-lock' -and
        $pnpmSbom.complete -and
        ($pnpmPurls -ccontains 'pkg:npm/zod@3.24.2') -and
        ($pnpmPurls -ccontains 'pkg:npm/%40types/node@22.10.2')
    ) 'DepsAudit/New-DfSbom parses pnpm-lock.yaml into resolved-lock CycloneDX SBOM and reports un-licensed deps as NOT_COVERED'

    $uvDir = Join-Path $fixtureRoot 'uv-resolved'
    [void][IO.Directory]::CreateDirectory($uvDir)
    [IO.File]::WriteAllText((Join-Path $uvDir 'pyproject.toml'), "[project]`nname = `"uv-app`"`ndependencies = [`"fastapi>=0.115.0`"]`n", $utf8)
    $uvLockSample = @(
        'version = 1',
        'requires-python = ">=3.12"',
        '',
        '[[package]]',
        'name = "uv-app"',
        'version = "0.1.0"',
        'source = { virtual = "." }',
        '',
        '[[package]]',
        'name = "fastapi"',
        'version = "0.115.6"',
        'source = { registry = "https://pypi.org/simple" }',
        '',
        '[[package]]',
        'name = "starlette"',
        'version = "0.41.3"',
        'source = { registry = "https://pypi.org/simple" }'
    ) -join "`n"
    [IO.File]::WriteAllText((Join-Path $uvDir 'uv.lock'), ($uvLockSample + "`n"), $utf8)
    $uvAudit = Invoke-DfDepsAudit -ProjectRoot $uvDir -Tier 'C2'
    $uvSbom = New-DfSbom -ProjectRoot $uvDir -TimestampUtc $fixedTime
    $uvPurls = @($uvSbom.sbom.components | ForEach-Object { $_.purl })
    Assert-That (
        $uvAudit.resolution.complete -and
        $uvAudit.resolution.status -ceq 'PASS' -and
        ($uvAudit.resolution.source -ccontains 'uv.lock') -and
        $uvSbom.mode -ceq 'resolved-lock' -and
        $uvSbom.complete -and
        $uvSbom.componentCount -eq 2 -and
        ($uvPurls -ccontains 'pkg:pypi/fastapi@0.115.6') -and
        ($uvPurls -ccontains 'pkg:pypi/starlette@0.41.3')
    ) 'DepsAudit/New-DfSbom parses uv.lock into resolved-lock CycloneDX SBOM excluding virtual root'

    # G02: npm 12 uses min-release-age=7 (days) vs pnpm minimum-release-age=10080 (minutes)
    $npmG02Dir = Join-Path $fixtureRoot 'npm12-g02'
    [void][IO.Directory]::CreateDirectory($npmG02Dir)
    [IO.File]::WriteAllText((Join-Path $npmG02Dir 'package.json'), '{"name":"npm12-g02","dependencies":{"zod":"4.6.7"}}' + "`n", $utf8)
    [IO.File]::WriteAllText((Join-Path $npmG02Dir 'package-lock.json'), '{"name":"npm12-g02","lockfileVersion":3,"packages":{"":{"dependencies":{"zod":"4.6.7"}},"node_modules/zod":{"version":"4.6.7"}}}' + "`n", $utf8)
    [IO.File]::WriteAllText((Join-Path $npmG02Dir '.npmrc'), "min-release-age=7`nsave-exact=true`n", $utf8)
    $npmG02Pass = Invoke-DfDepsAudit -ProjectRoot $npmG02Dir -Tier 'C3'
    Assert-That (@($npmG02Pass.findings | Where-Object { $_['code'] -ceq 'DEPS_NPMRC_QUARANTINE_MISSING' }).Count -eq 0) 'G02: npm package-lock.json passes quarantine guard with min-release-age=7'
    [IO.File]::WriteAllText((Join-Path $npmG02Dir '.npmrc'), "minimum-release-age=10080`nsave-exact=true`n", $utf8)
    $npmG02Fail = Invoke-DfDepsAudit -ProjectRoot $npmG02Dir -Tier 'C3'
    Assert-That (@($npmG02Fail.findings | Where-Object { $_['code'] -ceq 'DEPS_NPMRC_QUARANTINE_MISSING' }).Count -eq 1) 'G02: npm package-lock.json rejects deprecated minimum-release-age=10080 without min-release-age'

    # T-440: Optional Trivy vulnerability scan returns honest PASS/FAIL/NOT_COVERED schema
    $vulnAudit = Invoke-DfDepsAudit -ProjectRoot $npmG02Dir -Tier 'C2' -ScanVulnerabilities
    Assert-That (
        $vulnAudit.vulnerabilities.status -cin @('PASS', 'FAIL', 'NOT_COVERED') -and
        ($vulnAudit.vulnerabilities.Contains('source'))
    ) 'T-440: Invoke-DfDepsAudit -ScanVulnerabilities returns honest vulnerability status schema'
    if ($vulnAudit.vulnerabilities.status -ceq 'NOT_COVERED') {
        Assert-That ($vulnAudit.status -cne 'pass') 'T-440: NOT_COVERED vulnerability scan never reports overall pass'
    }
} finally {
    Remove-GitFixtureTempDirectory $fixtureRoot
}
& (Join-Path $PSScriptRoot 'df-registry-checks.ps1')
