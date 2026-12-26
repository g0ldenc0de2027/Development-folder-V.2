#Requires -Version 7.6
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

. (Join-Path $PSScriptRoot 'git-fixture-temp.ps1')
$repoRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
Import-Module (Join-Path $repoRoot 'scripts/lib/ProjectFactory.psm1') -Force
Import-Module (Join-Path $repoRoot 'scripts/lib/SpecEngine.psm1') -Force
Import-Module (Join-Path $repoRoot 'scripts/lib/StudioWorkflow.psm1') -Force

$localSuites = @(Get-ChildItem -LiteralPath (Join-Path $repoRoot 'scripts/local-ci') -File -Filter '*.test.mjs' | Sort-Object Name)
foreach ($required in 'controller','dispatcher','offline','runtime','studio') {
    if ($localSuites.Name -cnotcontains "$required.test.mjs") { throw "Missing Local CI suite: $required" }
}
$localTests = $localSuites.FullName
node --test @localTests
if ($LASTEXITCODE -ne 0) { throw 'Offline runner regression' }

function Assert-That([bool]$Condition, [string]$Name) {
    if (-not $Condition) { throw "FAIL: $Name" }
    Write-Host "PASS: $Name"
}

$utf8 = [Text.UTF8Encoding]::new($false, $true)
$fixtureRoot = Join-Path ([IO.Path]::GetTempPath()) ('df-factory-' + [guid]::NewGuid().ToString('N'))
New-GitFixtureTempDirectory $fixtureRoot
try {
    # 1. Profile catalog integrity
    $catalog = Get-DfProjectProfiles -ControlPlaneRoot $repoRoot
    Assert-That ($catalog.profiles.Count -eq 9 -and $catalog.tiers.Keys.Count -eq 3 -and $catalog.ndaLevels.Count -eq 3) 'ProjectFactory exposes 9 profiles, 3 tiers and 3 NDA levels'

    # 2. DryRun writes nothing
    $dry = New-DfProject -ControlPlaneRoot $repoRoot -Name 'demo-dry' -Destination $fixtureRoot -Profiles @('ts-web', 'py-api') -Tier 'C2' -NdaLevel 'strict-local-only' -DryRun
    Assert-That ($dry.status -ceq 'dry_run' -and -not (Test-Path -LiteralPath (Join-Path $fixtureRoot 'demo-dry')) -and $dry.fileCount -ge 14) 'df new -DryRun leaves disk clean'

    # R-024. Independent dates counted one calendar day at a time from Monday 2026-12-07.
    $calendarInput = @{
        ControlPlaneRoot = $repoRoot; Name = 'demo-calendar'; Destination = $fixtureRoot
        Profiles = @('ts-web'); StartDate = '2026-12-07'; HoursPerDay = 1; DryRun = $true
    }
    foreach ($row in @(
        @(5, 10715, '2067-12-30', '2068-01-02', '2068-01-03', '2218-07-31', '2410-03-26'),
        @(6, 12858, '2067-12-31', '2068-01-02', '2068-01-03', '2186-08-22', '2346-05-09'),
        @(7, 15000, '2067-12-31', '2068-01-01', '2068-01-02', '2163-10-29', '2300-09-21')
    )) {
        $week, $boundary, $onLimit, $next, $after, $baseEnd, $bufferEnd = $row
        foreach ($delta in 0..2) {
            $days = $boundary + $delta
            $calendar = (New-DfProject @calendarInput -WorkDaysPerWeek $week -PlannedHours $days -RiskBufferPct 0).projectPlan
            $expectedEnd = @($onLimit, $next, $after)[$delta]
            Assert-That ($calendar.targetEndDate -ceq $expectedEnd -and $calendar.pessimisticEndDate -ceq $expectedEnd) "R-024: $days working days, $week per week"
        }
        $planMax = (New-DfProject @calendarInput -WorkDaysPerWeek $week -PlannedHours 50000 -RiskBufferPct 100).projectPlan
        Assert-That ($planMax.targetEndDate -ceq $baseEnd -and $planMax.pessimisticEndDate -ceq $bufferEnd) "R-024: 50,000 hours and 100% buffer, $week per week"
    }
    $tenPct = (New-DfProject @calendarInput -PlannedHours 100 -RiskBufferPct 10).projectPlan
    Assert-That ($tenPct.bufferedWorkDays -eq 110) 'R-024: an exact 10% reserve does not add a day'
    $calendarInput.HoursPerDay = 1.4
    $threeDays = (New-DfProject @calendarInput -PlannedHours 4.2).projectPlan
    Assert-That ($threeDays.baseWorkDays -eq 3) 'R-024: 4.2 hours at 1.4 hours per day is exactly three days'
    # Same calendar rounding as the Control Center plan tool, including both sides of a tie.
    foreach ($case in @(@(2.049, 2, 2, 3), @(2.05, 2.1, 3, 2), @(2.051, 2.1, 3, 2), @(2.15, 2.2, 3, 2))) {
        $value, $normalized, $days, $daysAtCapacity = $case
        $calendarInput.HoursPerDay = 1
        $work = (New-DfProject @calendarInput -WorkDaysPerWeek 7 -PlannedHours $value -RiskBufferPct 0).projectPlan
        $end = if ($days -eq 2) { '2026-12-08' } else { '2026-12-09' }
        Assert-That ($work.plannedHours -eq $normalized -and $work.baseWorkDays -eq $days -and $work.targetEndDate -ceq $end) "R-024: $value planned hours"
        $calendarInput.HoursPerDay = $value
        $capacity = (New-DfProject @calendarInput -WorkDaysPerWeek 7 -PlannedHours 4.1 -RiskBufferPct 0).projectPlan
        Assert-That ($capacity.hoursPerDay -eq $normalized -and $capacity.baseWorkDays -eq $daysAtCapacity) "R-024: $value hours per day"
    }
    $calendarInput.HoursPerDay = 1
    foreach ($case in @(@(0.499, 0), @(0.5, 1), @(0.501, 1), @(2.5, 3), @(3.5, 4))) {
        $pct, $expected = $case
        $buffer = (New-DfProject @calendarInput -WorkDaysPerWeek 7 -PlannedHours 100 -RiskBufferPct $pct).projectPlan
        Assert-That ($buffer.riskBufferPct -eq $expected -and $buffer.bufferedWorkDays -eq (100 + $expected)) "R-024: $pct percent buffer"
    }
    $calendarInput.StartDate = '9999-12-31'
    $last = (New-DfProject @calendarInput -WorkDaysPerWeek 7 -PlannedHours 1 -RiskBufferPct 0.499).projectPlan
    Assert-That ($last.pessimisticEndDate -ceq '9999-12-31') 'R-024: below the buffer midpoint stays in range'
    foreach ($pct in @(0.5, 0.501, 100)) {
        $outside = $false
        try {
            $null = New-DfProject @calendarInput -WorkDaysPerWeek 7 -PlannedHours 1 -RiskBufferPct $pct
        } catch { $outside = $_.Exception.Message -ceq 'FACTORY_PLAN_DATE_OUT_OF_RANGE' }
        Assert-That ($outside -and -not (Test-Path -LiteralPath (Join-Path $fixtureRoot 'demo-calendar'))) "R-024: $pct percent beyond ISO range fails before output"
    }
    # 3. Multi-stack C3 project creation (all 9 profiles, Full risk profile SDD)
    $created = New-DfProject -ControlPlaneRoot $repoRoot -Name 'client-aurora' -Destination $fixtureRoot -Profiles @('ts-web', 'py-api', 'go-service', 'flutter-app', 'docker-infra', 'rust-service', 'dotnet-api', 'py-data', 'db-stack') -Tier 'C3' -RiskProfile 'Full' -NdaLevel 'strict-local-only' -ClientName 'AuroraClient'
    $projDir = $created.targetDir
    . (Join-Path $PSScriptRoot 'df-factory-ci-checks.ps1')
    $localRunner = [IO.File]::ReadAllText((Join-Path $projDir 'scripts/local-ci.sh'))
    $workflow = Get-Content -LiteralPath (Join-Path $projDir '.github/workflows/ci.yml')
    $steps = @($workflow | Where-Object { $_ -match '^ +(- )?run: ' } | ForEach-Object { $_ -replace '^ +(- )?run: ', '' })
    $guardedSteps = @($steps | ForEach-Object { '( ' + $_ + ' )' })
    Assert-That ($localRunner.Contains('( test -f spec/spec.md && test -f plan/lifecycle-state.json )')) 'A missing spec must fail the whole step even before &&'
    Assert-That ($steps.Count -gt 10 -and $localRunner.Contains(($guardedSteps -join "`n"))) 'Local CI preserves all nine profiles and order'
    Assert-That ($localRunner.Contains('set -euo pipefail') -and $localRunner.Contains('Expected approved HEAD')) 'Local CI requires pinned revision and propagates failures'
    Assert-That ($created.status -ceq 'created' -and $created.riskProfile -ceq 'Full' -and (Test-Path -LiteralPath $projDir -PathType Container)) 'df new creates composite 9-profile C3 repository with Full risk profile'

    # Verify separation: NO V2 control plane clutter copied into generated product repo
    foreach ($forbidden in @('scripts/project-viewer.ps1', 'scripts/project-viewer.html', 'scripts/lib/ProjectCbrFx.psm1')) {
        Assert-That (-not (Test-Path -LiteralPath (Join-Path $projDir $forbidden))) "Generated repo excludes V2 Control Plane artifact $forbidden"
    }

    # Verify key generated files exist with LF + UTF-8 no BOM (stack + Full SDD suite + T-230 GitHub/Intake/C4 + T-270 plan/project-plan.json)
    foreach ($rel in @('mise.toml', '.devcontainer/devcontainer.json', '.etalon.json', 'plan/project-plan.json', '.github/workflows/ci.yml', '.github/PULL_REQUEST_TEMPLATE.md', '.github/ISSUE_TEMPLATE/feature.md', '.github/ISSUE_TEMPLATE/bug.md', '.github/ISSUE_TEMPLATE/change-request.md', 'CONTRIBUTING.md', 'SECURITY.md', 'spec/delivery-brief.md', 'spec/spec.md', 'spec/glossary.md', 'spec/acceptance/fr-001.feature', 'spec/cr/README.md', 'plan/lifecycle-state.json', 'plan/traceability.csv', 'plan/risks.md', 'intake/protocol.md', 'intake/questions.md', 'intake/assumptions.md', 'docs/constitution.md', 'docs/adr/0001-stack-selection.md', 'docs/arch/c4.md', 'contracts/openapi.yaml', 'design/ux-states.md', 'runbooks/deploy.md', 'runbooks/incidents.md', 'runbooks/backup-restore.md', 'tasks/T-001-bootstrap.md', '.npmrc', 'tsconfig.json', 'tests/index.test.ts', 'pyproject.toml', 'tests/test_app.py', 'src/pipeline.py', 'tests/test_pipeline.py', 'go.mod', 'cmd/server/main_test.go', 'pubspec.yaml', 'test/main_test.dart', 'Dockerfile', '.dockerignore', 'compose.dev.yaml', 'Cargo.toml', 'src/main.rs', 'client-aurora.csproj', 'Directory.Packages.props', 'Program.cs', 'src/HealthService.cs', 'tests/HealthServiceTests.cs', 'compose.data.yaml', 'migrations/001_init.sql')) {
        $fp = Join-Path $projDir $rel
        Assert-That (Test-Path -LiteralPath $fp -PathType Leaf) "Generated file exists: $rel"
        $bytes = [IO.File]::ReadAllBytes($fp)
        $hasBom = $bytes.Length -ge 3 -and $bytes[0] -eq 0xEF -and $bytes[1] -eq 0xBB -and $bytes[2] -eq 0xBF
        Assert-That (-not $hasBom -and ($utf8.GetString($bytes) -notmatch "`r")) "Generated file $rel is LF UTF-8 without BOM"
    }

    $miseText = [IO.File]::ReadAllText((Join-Path $projDir 'mise.toml'), $utf8)
    Assert-That ($miseText.Contains('node = "22"') -and $miseText.Contains('python = "3.12"') -and $miseText.Contains('uv = "0.6.14"') -and (-not $miseText.Contains('"latest"')) -and $miseText.Contains('go = "1.23"') -and $miseText.Contains('rust = "1.84.0"') -and $miseText.Contains('dotnet = "9.0"') -and $miseText.Contains('DF_TIER = "C3"')) 'mise.toml pins runtimes (including uv, rust, dotnet) and tier env cleanly'

    $dcText = [IO.File]::ReadAllText((Join-Path $projDir '.devcontainer/devcontainer.json'), $utf8)
    Assert-That ($dcText.Contains('ubuntu-24.04')) 'devcontainer.json pins ubuntu-24.04 base image'

    $ciText = [IO.File]::ReadAllText((Join-Path $projDir '.github/workflows/ci.yml'), $utf8)
    Assert-That (
        $ciText.Contains('jdx/mise-action@c37c93293d6b742fc901e1406b8f764f6fb19dac') -and
        $ciText.Contains('subosito/flutter-action@1a449444c387b1966244ae4d4f8c696479add0b2') -and
        ($ciText -notmatch '(?m)uses:\s*\S+@v[0-9]+') -and
        $ciText.Contains('Walking Skeleton Spec Check')
    ) 'Generated ci.yml provisions SHA-pinned mise/flutter actions (zero floating @v2) and Walking Skeleton spec check'

    $oaText = [IO.File]::ReadAllText((Join-Path $projDir 'contracts/openapi.yaml'), $utf8)
    Assert-That ($oaText.Contains('openapi: 3.1.0') -and $oaText.Contains('application/problem+json') -and $oaText.Contains('ProblemDetails')) 'Generated OpenAPI contract includes RFC 9457 ProblemDetails'

    $fullLint = Invoke-DfSpecLint -ProjectRoot $projDir -RiskProfile 'Full' -Strict
    $fullConv = Invoke-DfSpecConverge -ProjectRoot $projDir
    $fullIntake = Invoke-DfIntakeAudit -ProjectRoot $projDir -RiskProfile 'Full'
    $fullContract = Invoke-DfContractAudit -ProjectRoot $projDir -Strict
    $fullLc = Get-DfLifecycleStatus -ProjectRoot $projDir -TargetState 'DISCOVERY'
    $fullPkt = Get-DfTaskPacket -ProjectRoot $projDir -TaskId 'T-001' -RiskProfile 'Full'
    Assert-That (
        $fullLint.status -ceq 'pass' -and $fullLint.errorCount -eq 0 -and $fullLint.warningCount -eq 0 -and
        $fullConv.status -ceq 'fail' -and $fullConv.implemented -eq 0 -and $fullConv.partial -eq 3 -and $fullConv.stale -eq 0 -and
        $fullIntake.status -ceq 'fail' -and $fullIntake.protocolFactsCount -eq 0 -and $fullIntake.openQuestions -eq 12 -and $fullIntake.openBlockers -eq 0 -and $fullIntake.glossaryTermsCount -ge 3 -and
        $fullContract.status -ceq 'pass' -and $fullContract.hasRfc9457 -and
        $fullLc.transitionAllowed -eq $true -and
        $fullPkt.status -ceq 'pass'
    ) 'Full scaffold passes structural checks and leaves evidence and intake gates unresolved'

    # 3b. Lite risk profile omits Full-only runbooks/ux-states while passing Lite SpecLint
    $liteCreated = New-DfProject -ControlPlaneRoot $repoRoot -Name 'lite-tool' -Destination $fixtureRoot -Profiles @('py-api') -Tier 'C1' -RiskProfile 'Lite'
    $liteLint = Invoke-DfSpecLint -ProjectRoot $liteCreated.targetDir -RiskProfile 'Lite'
    Assert-That (
        $liteCreated.riskProfile -ceq 'Lite' -and
        -not (Test-Path -LiteralPath (Join-Path $liteCreated.targetDir 'runbooks/deploy.md')) -and
        -not (Test-Path -LiteralPath (Join-Path $liteCreated.targetDir 'design/ux-states.md')) -and
        $liteLint.status -ceq 'pass'
    ) 'Generated Lite-profile repo stays lightweight and passes Lite SpecLint'

    $pkgJson = [IO.File]::ReadAllText((Join-Path $projDir 'package.json'), $utf8) | ConvertFrom-Json -AsHashtable
    Assert-That ($pkgJson['devDependencies']['vitest'] -eq '3.0.0' -and $pkgJson['devDependencies']['typescript'] -eq '5.7.3') 'ts-web package.json pins vitest and typescript in devDependencies'

    $pyText = [IO.File]::ReadAllText((Join-Path $projDir 'pyproject.toml'), $utf8)
    Assert-That ($pyText.Contains('[dependency-groups]') -and $pyText.Contains('pytest>=8.3.0') -and $pyText.Contains('pythonpath = ["."]')) 'py-api pyproject.toml includes pytest/ruff dev dependencies and pythonpath'

    $pubText = [IO.File]::ReadAllText((Join-Path $projDir 'pubspec.yaml'), $utf8)
    Assert-That ($pubText.Contains('dev_dependencies:') -and $pubText.Contains('flutter_test:')) 'flutter-app pubspec.yaml includes Flutter widget test dependency'

    $npmrcText = [IO.File]::ReadAllText((Join-Path $projDir '.npmrc'), $utf8)
    Assert-That ($npmrcText.Contains('minimum-release-age=10080')) 'ts-web profile sets 7-day dependency quarantine in .npmrc'

    $briefText = [IO.File]::ReadAllText((Join-Path $projDir 'spec/delivery-brief.md'), $utf8)
    Assert-That ($briefText.Contains('Minimum Coverage:** 90%') -and $briefText.Contains('Mutation Tests Required:** True') -and $briefText.Contains('## Initial Schedule & Budget Baseline')) 'C3 delivery brief encodes 90% coverage, mutation testing, and Day-1 baseline'

    $readmeText = [IO.File]::ReadAllText((Join-Path $projDir 'README.md'), $utf8)
    Assert-That ($readmeText.Contains('## Verification') -and $readmeText.Contains('pnpm test') -and $readmeText.Contains('pytest') -and $readmeText.Contains('go test')) 'Generated README includes Verification commands for selected profiles'

    # Verify git initialization and clean commit on main (strip any inherited GIT_* hook vars)
    $gitExe = (Get-Command git -CommandType Application | Select-Object -First 1).Source
    $psi = [Diagnostics.ProcessStartInfo]::new($gitExe)
    $psi.UseShellExecute = $false; $psi.RedirectStandardOutput = $true; $psi.StandardOutputEncoding = $utf8
    foreach ($k in @($psi.Environment.Keys)) { if ($k.StartsWith('GIT_', [StringComparison]::OrdinalIgnoreCase)) { $null = $psi.Environment.Remove($k) } }
    $psi.ArgumentList.Add('-C'); $psi.ArgumentList.Add($projDir); $psi.ArgumentList.Add('symbolic-ref'); $psi.ArgumentList.Add('--short'); $psi.ArgumentList.Add('HEAD')
    $pBranch = [Diagnostics.Process]::Start($psi); $branch = $pBranch.StandardOutput.ReadToEnd().Trim(); $null = $pBranch.WaitForExit(10000); $bExit = $pBranch.ExitCode; $pBranch.Dispose()
    $psi.ArgumentList.Clear(); $psi.ArgumentList.Add('-C'); $psi.ArgumentList.Add($projDir); $psi.ArgumentList.Add('status'); $psi.ArgumentList.Add('--porcelain')
    $pSt = [Diagnostics.Process]::Start($psi); $st = $pSt.StandardOutput.ReadToEnd().Trim(); $null = $pSt.WaitForExit(10000); $sExit = $pSt.ExitCode; $pSt.Dispose()
    Assert-That ($bExit -eq 0 -and $sExit -eq 0 -and $branch -ceq 'main' -and [string]::IsNullOrWhiteSpace($st)) 'Generated repository has clean initial commit on main'

    # R-023. Read the source commit independently of the generated project's HEAD.
    Import-Module (Join-Path $repoRoot 'scripts/lib/TemplateFeedback.psm1') -Force
    $originManifest = [IO.File]::ReadAllText((Join-Path $projDir '.df-template-origin.json'), $utf8) | ConvertFrom-Json -AsHashtable
    $templateDrift = Get-DfTemplateDrift -ProjectRoot $projDir
    function Invoke-OriginTestGit([string]$Dir, [string[]]$Arguments) {
        $psi.ArgumentList.Clear()
        foreach ($arg in (@('-C', $Dir) + $Arguments)) { $psi.ArgumentList.Add($arg) }
        $child = [Diagnostics.Process]::Start($psi)
        try {
            $stdoutTask = $child.StandardOutput.ReadToEndAsync()
            if (-not $child.WaitForExit(30000)) {
                if (-not $child.HasExited) { $child.Kill($true) }
                throw 'Template fixture Git timed out'
            }
            if (-not $stdoutTask.Wait(5000)) { throw 'Template fixture Git stdout timed out' }
            if ($child.ExitCode -ne 0) { throw 'Template fixture Git failed' }
            return $stdoutTask.GetAwaiter().GetResult().Trim()
        } finally { $child.Dispose() }
    }
    $sourceInputs = @('scripts/df.ps1', 'scripts/lib/DfCliHelpers.psm1', 'scripts/lib/ProjectFactory.psm1', 'scripts/lib/ProjectFactoryTemplates.ps1', 'scripts/lib/FactoryCi.ps1', 'scripts/lib/KbIndex.psm1', 'scripts/lib/KbIndexStorage.ps1', 'scripts/lib/KbIndexFederation.ps1', 'scripts/lib/KbIndexInbox.ps1', 'scripts/lib/TempGuard.psm1', 'scripts/lib/GitIdentity.psm1', 'config/git-empty.config', 'config/project-profiles.json')
    if (Test-Path -LiteralPath (Join-Path $repoRoot '.git')) {
        $templateSha = Invoke-OriginTestGit $repoRoot @('rev-parse', '--verify', 'HEAD^{commit}')
        $pending = Invoke-OriginTestGit $repoRoot (@('diff', '--no-ext-diff', '--name-only', 'HEAD', '--') + $sourceInputs)
        $expectedSha = if ($pending) { '0' * 40 } else { $templateSha }
        $expectedState = if ($pending) { 'unavailable' } else { 'available' }
        Assert-That ($templateSha -cmatch '^[a-f0-9]{40}$' -and $templateSha -cne ('0' * 40) -and
            $originManifest['templateCommitSha'] -ceq $expectedSha -and $originManifest['templateCommitState'] -ceq $expectedState -and
            $templateDrift.baseTemplateSha -ceq $expectedSha
        ) 'R-023: generated passport and template feedback agree with the generator revision'
    }

    $exportRoot = Join-Path $fixtureRoot 'exported-template'
    [void][IO.Directory]::CreateDirectory((Join-Path $exportRoot 'config'))
    [IO.File]::Copy((Join-Path $repoRoot 'config/project-profiles.json'), (Join-Path $exportRoot 'config/project-profiles.json'))
    [void][IO.Directory]::CreateDirectory((Join-Path $exportRoot 'control-center'))
    Copy-Item -LiteralPath (Join-Path $repoRoot 'control-center/design-system') -Destination (Join-Path $exportRoot 'control-center/design-system') -Recurse -Force
    $noGit = New-DfProject -ControlPlaneRoot $exportRoot -Name 'export-demo' -Destination $fixtureRoot -Profiles @('ts-web') -RiskProfile Lite
    $exportManifest = [IO.File]::ReadAllText((Join-Path $noGit.targetDir '.df-template-origin.json'), $utf8) | ConvertFrom-Json -AsHashtable
    Assert-That ($exportManifest['templateCommitState'] -ceq 'unavailable' -and
        $exportManifest['templateCommitSha'] -ceq ('0' * 40) -and $exportManifest['managedFiles'].Count -gt 0
    ) 'R-023: exported template explicitly marks the missing Git origin'

    # A supported template upgrade replaces the current baseline. Its state
    # must travel with the SHA; the exported template is no longer the base.
    $updates = Get-DfTemplateUpdates -ProjectRoot $noGit.targetDir -TemplateRoot $projDir
    $upgrade = Invoke-DfTemplateUpgrade -ProjectRoot $noGit.targetDir -TemplateRoot $projDir
    $afterUpgrade = [IO.File]::ReadAllText((Join-Path $noGit.targetDir '.df-template-origin.json'), $utf8) | ConvertFrom-Json -AsHashtable
    Assert-That ($upgrade.status -ceq 'upgraded' -and $updates.latestCommitSha -cne ('0' * 40) -and
        $afterUpgrade['templateCommitSha'] -ceq $updates.latestCommitSha -and $afterUpgrade['templateCommitState'] -ceq 'available'
    ) 'R-023: ordinary upgrade keeps availability consistent with the updated template commit'

    # The copied, repository-owned CLI is the caller in both cases. Selecting
    # another template must not make that template's HEAD the generator.
    $copyRoot = Join-Path $projDir 'template-backup'
    foreach ($rel in $sourceInputs) {
        $copyFile = Join-Path $copyRoot $rel
        [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($copyFile))
        [IO.File]::Copy((Join-Path $repoRoot $rel), $copyFile)
    }
    [void][IO.Directory]::CreateDirectory((Join-Path $copyRoot 'control-center'))
    Copy-Item -LiteralPath (Join-Path $repoRoot 'control-center/design-system') -Destination (Join-Path $copyRoot 'control-center/design-system') -Recurse -Force
    [void][IO.Directory]::CreateDirectory((Join-Path $copyRoot '.git'))
    $copiedCli = Join-Path $copyRoot 'scripts/df.ps1'
    function Assert-GeneratedOrigin([string]$Id, [string]$Selected, [string]$Sha) {
        $raw = & pwsh -NoLogo -NoProfile -NonInteractive -File $copiedCli new -ProjectRoot $Selected -Name $Id -Destination $fixtureRoot -Profiles ts-web -RiskProfile Lite -Json
        $generated = ($raw -join "`n") | ConvertFrom-Json
        $path = Join-Path $generated.targetDir '.df-template-origin.json'
        $stamp = [IO.File]::ReadAllText($path, $utf8) | ConvertFrom-Json -AsHashtable
        $state = if ($Sha -ceq ('0' * 40)) { 'unavailable' } else { 'available' }
        Assert-That ($LASTEXITCODE -eq 0 -and $generated.status -ceq 'created' -and
            $stamp['templateCommitState'] -ceq $state -and $stamp['templateCommitSha'] -ceq $Sha -and
            (Get-DfTemplateDrift -ProjectRoot $generated.targetDir).baseTemplateSha -ceq $Sha
        ) "R-023: $Id reports the expected generator revision ($state)"
    }
    Assert-GeneratedOrigin 'mixed-source' $repoRoot ('0' * 40)
    Assert-GeneratedOrigin 'partial-source' $copyRoot ('0' * 40)

    # A supported update reads the files of this incomplete backup. Their
    # parent repository is not an authoritative template version.
    $partialProject = Join-Path $fixtureRoot 'partial-source'
    [void][IO.Directory]::CreateDirectory((Join-Path $copyRoot 'contracts'))
    [IO.File]::WriteAllText((Join-Path $copyRoot 'contracts/ts-web.md'), "# Updated application contract`n", $utf8)
    $preview = Get-DfTemplateUpdates -ProjectRoot $partialProject -TemplateRoot $copyRoot
    $applied = Invoke-DfTemplateUpgrade -ProjectRoot $partialProject -TemplateRoot $copyRoot
    $partialStamp = [IO.File]::ReadAllText((Join-Path $partialProject '.df-template-origin.json'), $utf8) | ConvertFrom-Json -AsHashtable
    Assert-That ($applied.status -ceq 'upgraded' -and $applied.updatedFiles -ccontains 'contracts/ts-web.md' -and
        $preview.latestCommitSha -ceq ('0' * 40) -and $partialStamp['templateCommitSha'] -ceq ('0' * 40) -and
        $partialStamp['templateCommitState'] -ceq 'unavailable'
    ) 'R-023: preview and applied update do not inherit an outer repository revision'

    # A real commit makes this source authoritative, but not for uncommitted
    # generator inputs. Unrelated notes must not affect the result.
    $null = Invoke-OriginTestGit $copyRoot @('init', '--quiet', '--initial-branch=main')
    $null = Invoke-OriginTestGit $copyRoot (@('add', '--') + $sourceInputs + @('control-center/design-system'))
    $null = Invoke-OriginTestGit $copyRoot @('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--quiet', '-m', 'test: synthetic source')
    $copySha = Invoke-OriginTestGit $copyRoot @('rev-parse', '--verify', 'HEAD^{commit}')
    [IO.File]::WriteAllText((Join-Path $copyRoot 'notes.txt'), 'Unrelated', $utf8)
    Assert-GeneratedOrigin 'versioned-source' $copyRoot $copySha
    [IO.File]::AppendAllText((Join-Path $copyRoot 'config/project-profiles.json'), "`n", $utf8)
    Assert-GeneratedOrigin 'pending-source' $copyRoot ('0' * 40)

    # Confirm the revision of the bytes selected for upgrade, not just the
    # repository that surrounds them. Preview must not mutate the target.
    function Assert-OriginUpgrade([string]$Case, [string]$Target, [string]$Relative, [string]$Expected) {
        $marker = Join-Path $Target '.df-template-origin.json'
        $before = (Get-FileHash -LiteralPath $marker).Hash
        $preview = Get-DfTemplateUpdates -ProjectRoot $Target -TemplateRoot $copyRoot
        $dryRun = Invoke-DfTemplateUpgrade -ProjectRoot $Target -TemplateRoot $copyRoot -DryRun
        $unchanged = $before -ceq (Get-FileHash -LiteralPath $marker).Hash
        $actual = Invoke-DfTemplateUpgrade -ProjectRoot $Target -TemplateRoot $copyRoot
        $stamp = [IO.File]::ReadAllText($marker, $utf8) | ConvertFrom-Json -AsHashtable
        $expectedState = if ($Expected -ceq ('0' * 40)) { 'unavailable' } else { 'available' }
        $stateMatches = if ($stamp.copyMode -ceq 'scaffold') {
            $stamp['templateCommitState'] -ceq $expectedState
        } else { -not $stamp.Contains('templateCommitState') }
        $sha = (Get-FileHash -LiteralPath (Join-Path $copyRoot $Relative)).Hash
        Assert-That ($unchanged -and $dryRun.status -ceq 'dry_run' -and $actual.status -ceq 'upgraded' -and
            $preview.latestCommitSha -ceq $Expected -and $stamp.templateCommitSha -ceq $Expected -and $stateMatches -and
            $stamp.managedFiles[$Relative] -ceq $sha.ToLowerInvariant() -and
            (Get-FileHash -LiteralPath (Join-Path $Target $Relative)).Hash -ceq $sha
        ) "R-023: $Case upgrade records $expectedState and installs the selected bytes"
    }
    $relContract = 'contracts/ts-web.md'
    $contract = Join-Path $copyRoot $relContract
    $commitInputs = @('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--quiet', '-m', 'test: contract revision')
    [IO.File]::WriteAllText($contract, "# Released contract`n", $utf8)
    $null = Invoke-OriginTestGit $copyRoot @('add', '--', $relContract, 'config/project-profiles.json')
    $null = Invoke-OriginTestGit $copyRoot $commitInputs
    $released = Invoke-OriginTestGit $copyRoot @('rev-parse', '--verify', 'HEAD^{commit}')
    Assert-OriginUpgrade 'committed with unrelated notes' $partialProject $relContract $released

    [IO.File]::WriteAllText($contract, "# Edited contract`n", $utf8)
    Assert-OriginUpgrade 'unstaged' $partialProject $relContract ('0' * 40)
    [IO.File]::WriteAllText($contract, "# Revised contract`n", $utf8)
    $null = Invoke-OriginTestGit $copyRoot @('add', '--', $relContract)
    Assert-OriginUpgrade 'staged' $partialProject $relContract ('0' * 40)

    [IO.File]::WriteAllText($contract, "# Published contract`n", $utf8)
    $null = Invoke-OriginTestGit $copyRoot @('add', '--', $relContract)
    $null = Invoke-OriginTestGit $copyRoot $commitInputs
    $published = Invoke-OriginTestGit $copyRoot @('rev-parse', '--verify', 'HEAD^{commit}')
    $clone = Join-Path $fixtureRoot 'upgrade-clone'
    $null = Copy-DfTemplateClone -SourceRoot $copyRoot -Destination $clone
    $cleanStamp = Set-DfTemplateOriginStamp -ProjectRoot $clone -TemplateRoot $copyRoot -DryRun
    $checkClone = Copy-DfTemplateClone -SourceRoot $copyRoot -Destination (Join-Path $fixtureRoot 'preview-clone') -DryRun
    Assert-That ($cleanStamp.templateCommitSha -ceq $published -and $checkClone.templateCommitSha -ceq $published
    ) 'R-023: clone and stamp preview confirm an exact managed tree'
    $additional = 'contracts/extra.md'
    [IO.File]::WriteAllText((Join-Path $copyRoot $additional), "# Additional contract`n", $utf8)
    Assert-OriginUpgrade 'recommitted scaffold excluding unrelated addition' $partialProject $relContract $published
    Assert-OriginUpgrade 'new uncommitted clone file' $clone $additional ('0' * 40)
    $dirtyStamp = Set-DfTemplateOriginStamp -ProjectRoot $clone -TemplateRoot $copyRoot -DryRun
    $dirtyClone = Copy-DfTemplateClone -SourceRoot $copyRoot -Destination (Join-Path $fixtureRoot 'preview-clone') -DryRun
    Assert-That ($dirtyStamp.templateCommitSha -ceq ('0' * 40) -and $dirtyClone.templateCommitSha -ceq ('0' * 40)
    ) 'R-023: clone and stamp preview do not certify an uncommitted addition'

    # Model a missing managed file in this disposable source only. No prune:
    # the copy already installed in the target must remain untouched.
    [IO.File]::WriteAllText($contract, "# Next release`n", $utf8)
    $null = Invoke-OriginTestGit $copyRoot @('add', '--', $relContract, $additional)
    $null = Invoke-OriginTestGit $copyRoot $commitInputs
    [IO.File]::Move((Join-Path $copyRoot $additional), (Join-Path $copyRoot 'aside.txt'))
    $missing = Get-DfTemplateUpdates -ProjectRoot $clone -TemplateRoot $copyRoot
    Assert-OriginUpgrade 'missing committed input' $clone $relContract ('0' * 40)
    Assert-That ($missing.safeRemovals -ccontains $additional -and
        [IO.File]::Exists((Join-Path $clone $additional))
    ) 'R-023: missing source entry keeps the prior local file without prune'

    # A no-prune preview must keep a missing source entry outside its write set.
    $inactivePreview = try {
        $idle = Invoke-DfTemplateUpgrade -ProjectRoot $clone -TemplateRoot $copyRoot -DryRun
        $idle.status -ceq 'up_to_date' -and $idle.removedFiles.Count -eq 0
    } catch { $false }
    Assert-That $inactivePreview 'R-023: no-prune preview has an empty write set'
    Assert-That ($null -eq $missing.PSObject.Properties['sourceFiles'] -and
        $null -eq $missing.PSObject.Properties['origin'] -and
        @(Get-ChildItem -LiteralPath $clone -Force -Filter '.tf-upg-*').Count -eq 0
    ) 'R-023: preview does not publish private inputs or leave staging files'

    # Fixed, independent inputs exercise the same content check as publication.
    # No concurrent writer or change to the selected source is required.
    $inputFile = Join-Path $clone $relContract
    $present = (Get-FileHash -LiteralPath $inputFile).Hash.ToLowerInvariant()
    $different = (Get-FileHash -LiteralPath (Join-Path $clone $additional)).Hash.ToLowerInvariant()
    $absent = Join-Path $copyRoot $additional
    $tf = Get-Module -Name TemplateFeedback
    $stable = try {
        & $tf { param($File, $Hash, $Missing)
            Assert-TfSnapshotFile -Path $File -ExpectedSha256 $Hash
            Assert-TfSnapshotFile -Path $Missing -ExpectAbsent
        } $inputFile $present $absent
        $true
    } catch { $false }
    Assert-That $stable 'R-023: stable bytes and a confirmed absence match the plan'
    $differentContent = try {
        & $tf { param($File, $Hash) Assert-TfSnapshotFile -Path $File -ExpectedSha256 $Hash } $inputFile $different
        $false
    } catch { $_.Exception.Message -ceq 'TEMPLATE_SOURCE_CHANGED' }
    Assert-That ($present -cne $different -and $differentContent) 'R-023: different input hashes do not confirm the same bytes'
    $presentInput = try {
        & $tf { param($File) Assert-TfSnapshotFile -Path $File -ExpectAbsent } $inputFile
        $false
    } catch { $_.Exception.Message -ceq 'TEMPLATE_SOURCE_CHANGED' }
    Assert-That $presentInput 'R-023: an existing input does not match an absence decision'

    # The catalog parser retains the exact input of this read. Its Git object
    # refers to those bytes, not a later read of the source path.
    $boundCatalog = try {
        $snapshot = & (Get-Module ProjectFactory) { param($Root)
            Read-ProjectProfilesCatalog -ControlPlaneRoot $Root -WithSnapshot
        } $copyRoot
        $profileObject = Invoke-OriginTestGit $copyRoot @('rev-parse', 'HEAD:config/project-profiles.json')
        $snapshot.catalog['profiles'].Count -eq 9 -and $snapshot.gitBlob -ceq $profileObject
    } catch { $false }
    Assert-That $boundCatalog 'R-023: parsed profiles and recorded Git object come from the same bytes'

    # 4. Fail-closed validations: duplicate non-empty dir, bad name, unknown profile, invalid NDA, UNC destination
    $dupFailed = $false
    try { $null = New-DfProject -ControlPlaneRoot $repoRoot -Name 'client-aurora' -Destination $fixtureRoot -Profiles @('ts-web') } catch { $dupFailed = ($_.Exception.Message -ceq 'FACTORY_TARGET_NOT_EMPTY') }
    Assert-That $dupFailed 'df new refuses existing non-empty destination'

    $badName = $false
    try { $null = New-DfProject -ControlPlaneRoot $repoRoot -Name 'Bad_Name' -Destination $fixtureRoot -Profiles @('ts-web') } catch { $badName = ($_.Exception.Message -ceq 'FACTORY_INVALID_PROJECT_NAME') }
    Assert-That $badName 'df new rejects invalid project name'

    $badProfile = $false
    try { $null = New-DfProject -ControlPlaneRoot $repoRoot -Name 'ok-app' -Destination $fixtureRoot -Profiles @('cobol-legacy') } catch { $badProfile = ($_.Exception.Message -like 'FACTORY_UNKNOWN_PROFILE*') }
    Assert-That $badProfile 'df new rejects unknown profile'

    $badUnc = $false
    try { $null = New-DfProject -ControlPlaneRoot $repoRoot -Name 'ok-app' -Destination '\\server\share\dest' -Profiles @('ts-web') } catch { $badUnc = ($_.Exception.Message -ceq 'KB2_INVALID_PATH') }
    Assert-That $badUnc 'df new blocks UNC destination fail-closed'

    # 5. T-235: ADR-04 optional -ClientContour + Windows env hygiene vars in mise.toml
    Assert-That (-not (Test-Path -LiteralPath (Join-Path $liteCreated.targetDir 'client/SOW.md'))) 'Default internal df new omits client/ contour files per ADR-04'
    Assert-That ($miseText.Contains('PYTHONDONTWRITEBYTECODE = "1"') -and $miseText.Contains('GOWORK = "off"') -and $miseText.Contains('DOTNET_CLI_TELEMETRY_OPTOUT = "1"')) 'mise.toml injects stack hygiene env vars for Python, Go, and .NET profiles'

    $ccCreated = New-DfProject -ControlPlaneRoot $repoRoot -Name 'client-contract-app' -Destination $fixtureRoot -Profiles @('py-api') -Tier 'C2' -RiskProfile 'Standard' -ClientName 'ContractCo' -ClientContour
    Assert-That (
        $ccCreated.clientContour -eq $true -and
        (Test-Path -LiteralPath (Join-Path $ccCreated.targetDir 'client/SOW.md') -PathType Leaf) -and
        (Test-Path -LiteralPath (Join-Path $ccCreated.targetDir 'client/offer.md') -PathType Leaf) -and
        (Test-Path -LiteralPath (Join-Path $ccCreated.targetDir 'client/change-order.md') -PathType Leaf) -and
        (Test-Path -LiteralPath (Join-Path $ccCreated.targetDir 'client/acceptance-act.md') -PathType Leaf)
    ) 'New-DfProject -ClientContour generates client/ SOW, offer, change-order, and acceptance-act'

    $nonHttp = New-DfProject -ControlPlaneRoot $repoRoot -Name 'non-http' -Destination $fixtureRoot -Profiles @('ts-web', 'flutter-app', 'rust-service', 'py-data', 'docker-infra', 'db-stack')
    Assert-That (-not (Test-Path -LiteralPath (Join-Path $nonHttp.targetDir 'contracts/openapi.yaml'))) 'Non-HTTP profiles omit the OpenAPI contract'
    $nonHttpSpec = Get-Content -Raw -LiteralPath (Join-Path $nonHttp.targetDir 'spec/spec.md')
    Assert-That ($nonHttpSpec -match 'web status function returns ok' -and $nonHttpSpec -notmatch 'GET /health') 'Non-HTTP starter specification describes the web check'
    $nonHttpExpectations = [ordered]@{
        'ts-web'       = 'web status function returns ok'
        'flutter-app'  = 'Flutter app renders ready status'
        'rust-service' = 'CLI prints ok and exits successfully'
        'py-data'      = 'count and sum of integer inputs'
        'docker-infra' = 'app service with a local build context'
        'db-stack'     = 'PostgreSQL and Redis'
    }
    foreach ($id in $nonHttpExpectations.Keys) {
        $contract = Get-Content -Raw -LiteralPath (Join-Path $nonHttp.targetDir "contracts/$id.md")
        Assert-That ($contract.Contains($nonHttpExpectations[$id]) -and -not $contract.Contains('GET /health')) "Generated $id contract describes its own starter behavior"
    }
    Assert-That (Test-Path -LiteralPath (Join-Path $liteCreated.targetDir 'contracts/openapi.yaml') -PathType Leaf) 'Lite API starter includes OpenAPI'

    $pyApp = Get-Content -Raw -LiteralPath (Join-Path $projDir 'src/app.py')
    $goApp = Get-Content -Raw -LiteralPath (Join-Path $projDir 'cmd/server/main.go')
    $dotnetApp = Get-Content -Raw -LiteralPath (Join-Path $projDir 'Program.cs')
    $trace = @(Import-Csv -LiteralPath (Join-Path $projDir 'plan/traceability.csv'))
    $intakeQuestions = Get-Content -Raw -LiteralPath (Join-Path $projDir 'intake/questions.md')
    $assumptions = Get-Content -Raw -LiteralPath (Join-Path $projDir 'intake/assumptions.md')
    $changeOrder = Get-Content -Raw -LiteralPath (Join-Path $ccCreated.targetDir 'client/change-order.md')
    $act = Get-Content -Raw -LiteralPath (Join-Path $ccCreated.targetDir 'client/acceptance-act.md')
    $checks = [ordered]@{
        'DF-03 CI bootstraps missing locks and preserves existing locks' = (
            $ciText -match '(?m)^      - run: if \[ -f pnpm-lock\.yaml \]; then pnpm install --frozen-lockfile; else pnpm install --lockfile-only && pnpm install --frozen-lockfile; fi$' -and
            $ciText -match '(?m)^      - run: if \[ ! -f uv\.lock \]; then uv lock; fi$' -and
            ([regex]::Matches($ciText, '(?m)^      - run: uv sync --locked$')).Count -eq 1 -and
            $ciText -match '(?m)^      - run: if \[ ! -f packages\.lock\.json \]; then dotnet restore --use-lock-file; fi$' -and
            $ciText -match '(?m)^      - run: dotnet restore --locked-mode$'
        )
        'DF-04 each API starter registers GET /health' = (
            $pyApp.Contains('@app.get("/health")') -and
            $goApp.Contains('"GET /health"') -and
            $dotnetApp.Contains('MapGet("/health"')
        )
        'DF-05 starter trace records pending evidence and distinct checks' = (
            $trace.Count -eq 3 -and $trace[0].req_id -ceq 'FR-001' -and $trace[1].req_id -ceq 'NFR-001' -and $trace[2].req_id -ceq 'FR-002' -and
            (@($trace.test_id | Select-Object -Unique).Count -eq 3) -and
            @($trace | Where-Object { $_.ev_status -cne 'NOT_RUN' -or $_.ev_id -cne 'PENDING' -or $_.ev_sha -cne 'PENDING' -or $_.status -cne 'NOT_RUN' }).Count -eq 0
        )
        'DF-19 CI has read-only contents, a job timeout and pinned checkout' = (
            $ciText -cmatch '(?m)^permissions:\n  contents: read\n\njobs:' -and
            $ciText -cmatch '(?m)^  verify:\n    runs-on: [^\n]+\n    timeout-minutes: [1-9][0-9]*\n    steps:' -and
            $ciText -cmatch '(?m)^      - uses: actions/checkout@[0-9a-f]{40}$'
        )
        'DF-21 intake assumptions are open until G4' = (
            ([regex]::Matches($intakeQuestions, '(?m)^\| Q-\d+ .*\| OPEN \| Pending \|$')).Count -eq 12 -and
            $assumptions -match '(?m)^- \*\*verify_by:\*\* Before G4' -and
            $assumptions -notmatch '2026-12-31'
        )
        'DF-23 client change order and acceptance are drafts' = (
            $changeOrder -match 'DRAFT' -and $changeOrder -notmatch '\| approved \|' -and
            $act -match '(?m)^- \*\*Open P0/P1 Defects Without Waiver:\*\* UNVERIFIED$' -and
            $act -match '(?m)^- \*\*Sign-Off Status:\*\* DRAFT$'
        )
    }
    $failed = @($checks.Keys | Where-Object { -not $checks[$_] })
    foreach ($name in $checks.Keys) {
        if ($checks[$name]) { Write-Host "PASS: $name" } else { Write-Host "FAIL: $name" }
    }
    Assert-That ($failed.Count -eq 0) 'Factory audit regressions'

    $dfEntry = Join-Path $repoRoot 'scripts/df.ps1'
    $cliDryRaw = & pwsh -NoLogo -NoProfile -NonInteractive -File $dfEntry new -ProjectRoot $repoRoot -Name 'cli-client-dry' -Destination $fixtureRoot -Profiles 'go-service' -ClientContour -DryRun -Json
    $cliDryObj = ($cliDryRaw -join "`n") | ConvertFrom-Json
    Assert-That ($LASTEXITCODE -eq 0 -and $cliDryObj.clientContour -eq $true -and ($cliDryObj.files -ccontains 'client/SOW.md')) 'df new -ClientContour CLI flag creates client contour files cleanly'

    # 6. T-260 V319-FACTORY-01: Atomic rollback on failure + clean retry, release CI mode, and 9-profile matrix
    $atomicDest = Join-Path $fixtureRoot 'atomic-dest'
    [void][IO.Directory]::CreateDirectory($atomicDest)
    $emptyBin = Join-Path $fixtureRoot 'empty-path'
    [void][IO.Directory]::CreateDirectory($emptyBin)
    $savedPath = $env:PATH
    $atomicFailedAsExpected = $false
    try {
        $env:PATH = $emptyBin
        try {
            $null = New-DfProject -ControlPlaneRoot $repoRoot -Name 'atomic-retry-app' -Destination $atomicDest -Profiles @('go-service')
        } catch {
            $atomicFailedAsExpected = ($_.Exception.Message -ceq 'FACTORY_GIT_UNAVAILABLE')
        }
    } finally {
        $env:PATH = $savedPath
    }
    $residue = @(Get-ChildItem -LiteralPath $atomicDest -Force)
    Assert-That ($atomicFailedAsExpected -and $residue.Count -eq 0) 'Atomic New-DfProject leaves zero partial files or staging directories after failure'
    $retried = New-DfProject -ControlPlaneRoot $repoRoot -Name 'atomic-retry-app' -Destination $atomicDest -Profiles @('go-service')
    Assert-That ($retried.status -ceq 'created' -and (Test-Path -LiteralPath (Join-Path $atomicDest 'atomic-retry-app/.git') -PathType Container)) 'New-DfProject succeeds cleanly on retry with the same name without FACTORY_TARGET_NOT_EMPTY'

    # Keep the ownership marker open during cleanup after the real atomic rename.
    Import-Module (Join-Path $repoRoot 'scripts/lib/TemplateFeedback.psm1') -Force
    foreach ($kind in @('factory', 'template')) {
        $moduleName = if ($kind -eq 'factory') { 'ProjectFactory' } else { 'TemplateFeedback' }
        & (Get-Module $moduleName) {
            param($kind, $source, $destination)
            $script:publicationCleanupOriginal = (Get-Command Remove-DfOwnedTempDirectory).ScriptBlock
            $script:publicationHeldDirectory = $null
            $script:publicationHeldMarker = $null
            Set-Item -Path Function:script:Remove-DfOwnedTempDirectory -Value {
                param($Directory, $PrimaryError)
                $script:publicationHeldDirectory = $Directory
                $marker = Join-Path $Directory.Root '.df-temp-owner'
                $script:publicationHeldMarker = [IO.File]::Open($marker, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)
                & $script:publicationCleanupOriginal -Directory $Directory -PrimaryError $PrimaryError
            }
            $result = [Collections.Generic.List[object]]::new()
            $failure = $null
            $blockedRoot = $null
            $target = Join-Path $destination "$kind-cleanup-test"
            try {
                try {
                    if ($kind -eq 'factory') {
                        New-DfProject -ControlPlaneRoot $source -Name 'factory-cleanup-test' -Destination $destination -Profiles @('go-service') |
                            ForEach-Object { $result.Add($_) }
                    } else {
                        Copy-DfTemplateClone -SourceRoot $source -Destination $target -InitGit | ForEach-Object { $result.Add($_) }
                    }
                } catch {
                    $failure = $_
                }
                if ($null -ne $script:publicationHeldDirectory) { $blockedRoot = $script:publicationHeldDirectory.Root }
                if ($null -eq $failure -or $null -eq $blockedRoot -or $result.Count -or
                    !$failure.Exception.Message.Contains('TEMP_GUARD_CLEANUP_FAILED') -or
                    !$failure.Exception.Message.Contains($blockedRoot) -or
                    !(Test-Path -LiteralPath (Join-Path $target '.git') -PathType Container) -or
                    (Test-Path -LiteralPath (Join-Path $target '.df-temp-owner'))) {
                    throw "Project publication cleanup contract failed for $kind. Error: $failure"
                }
                Write-Host "PASS: $kind preserves the published Git project and reports cleanup failure without a success result"
            } finally {
                if ($null -ne $script:publicationHeldMarker) { $script:publicationHeldMarker.Dispose() }
                if ($null -ne $script:publicationHeldDirectory) {
                    & $script:publicationCleanupOriginal -Directory $script:publicationHeldDirectory
                }
                Set-Item -Path Function:script:Remove-DfOwnedTempDirectory -Value $script:publicationCleanupOriginal
                Remove-Variable -Scope Script -Name publicationCleanupOriginal, publicationHeldDirectory, publicationHeldMarker
            }
        } $kind $repoRoot $atomicDest
    }

    $relCi = New-DfProject -ControlPlaneRoot $repoRoot -Name 'release-ci-app' -Destination $fixtureRoot -Profiles @('ts-web', 'py-api', 'dotnet-api') -CiMode 'release'
    $relCiText = [IO.File]::ReadAllText((Join-Path $relCi.targetDir '.github/workflows/ci.yml'), $utf8)
    Assert-That (
        $relCi.ciMode -ceq 'release' -and
        $relCiText.Contains('pnpm install --frozen-lockfile') -and
        $relCiText.Contains('uv sync --locked') -and
        $relCiText.Contains('dotnet restore --locked-mode') -and
        -not $relCiText.Contains('--lockfile-only') -and
        -not $relCiText.Contains('uv lock') -and
        -not $relCiText.Contains('--use-lock-file')
    ) 'New-DfProject -CiMode release emits frozen/locked CI commands without lockfile mutation fallbacks'

    # P11 (A19): Combined ts-web + py-api scaffold emits connected multi-tenant API client, integration test, Cyrillic CSV export, and FR-002
    $pilotWebApi = New-DfProject -ControlPlaneRoot $repoRoot -Name 'pilot-orders' -Destination $fixtureRoot -Profiles @('ts-web', 'py-api') -Tier 'C2' -RiskProfile 'Standard'
    $pilotApiClient = [IO.File]::ReadAllText((Join-Path $pilotWebApi.targetDir 'src/api-client.ts'), $utf8)
    $pilotIntTest = [IO.File]::ReadAllText((Join-Path $pilotWebApi.targetDir 'tests/integration.test.ts'), $utf8)
    $pilotPyApp = [IO.File]::ReadAllText((Join-Path $pilotWebApi.targetDir 'src/app.py'), $utf8)
    $pilotSpec = [IO.File]::ReadAllText((Join-Path $pilotWebApi.targetDir 'spec/spec.md'), $utf8)
    Assert-That (
        $pilotApiClient.Contains('/api/requests/export') -and
        $pilotApiClient.Contains('X-Org-Id') -and
        $pilotApiClient.Contains('retryable: true') -and
        $pilotIntTest.Contains('ECONNREFUSED') -and
        $pilotPyApp.Contains('Idempotency-Key') -and
        $pilotPyApp.Contains('ORG_HEADER_REQUIRED') -and
        $pilotSpec.Contains('FR-002')
    ) 'P11 (A19): combined ts-web+py-api scaffolds tenant-isolated API, client integration, and FR-002'

    $matrixRoot = Join-Path $fixtureRoot 'matrix-9'
    [void][IO.Directory]::CreateDirectory($matrixRoot)
    $matrixOk = $true
    foreach ($profObj in @($catalog.profiles)) {
        $profId = [string]$profObj['id']
        if (-not $profObj.ContainsKey('bootstrapCiCommands') -or -not $profObj.ContainsKey('releaseCiCommands')) {
            $matrixOk = $false
            break
        }
        $mApp = New-DfProject -ControlPlaneRoot $repoRoot -Name ("mx-$profId") -Destination $matrixRoot -Profiles @($profId) -Tier 'C2' -RiskProfile 'Lite'
        $mLint = Invoke-DfSpecLint -ProjectRoot $mApp.targetDir -RiskProfile 'Lite'
        $mCi = [IO.File]::ReadAllText((Join-Path $mApp.targetDir '.github/workflows/ci.yml'), $utf8)
        if ($mApp.status -cne 'created' -or $mLint.status -cne 'pass' -or ($mCi -match '(?m)uses:\s*\S+@v[0-9]+')) {
            $matrixOk = $false
            break
        }
    }
    Assert-That ($catalog.profiles.Count -eq 9 -and $matrixOk) 'All 9 stack profiles define bootstrap/release CI commands, scaffold cleanly, and pass Lite SpecLint with SHA-pinned CI actions'

    # P06 & P07 (F04-F06 / A11-A15): Clean test_id in traceability.csv across all 9 profiles, NFR-001 linkage, blockAtOrAbove, pnpm 10.16, and CLI -CiMode release
    $stdMatrixOk = $true
    $dfEntryForNew = Join-Path $repoRoot 'scripts/df.ps1'
    foreach ($profObj in @($catalog.profiles)) {
        $profId = [string]$profObj['id']
        $sApp = New-DfProject -ControlPlaneRoot $repoRoot -Name ("st-$profId") -Destination $matrixRoot -Profiles @($profId) -Tier 'C2' -RiskProfile 'Standard'
        $traceText = [IO.File]::ReadAllText((Join-Path $sApp.targetDir 'plan/traceability.csv'), $utf8)
        $frRow = ($traceText -split "`n" | Where-Object { $_.StartsWith('FR-001,', [StringComparison]::Ordinal) } | Select-Object -First 1)
        $testIdCell = ($frRow -split ',')[4]
        $featText = [IO.File]::ReadAllText((Join-Path $sApp.targetDir 'spec/acceptance/fr-001.feature'), $utf8)
        $briefText = [IO.File]::ReadAllText((Join-Path $sApp.targetDir 'spec/delivery-brief.md'), $utf8)
        if ($testIdCell.Contains('uv run') -or $testIdCell.Contains('go run') -or $testIdCell.Contains('dotnet run') -or
            -not $featText.Contains('@NFR-001') -or -not $briefText.Contains('Blocked CVE Severity (blockAtOrAbove):** medium')) {
            $stdMatrixOk = $false
            break
        }
    }
    $cliCiDry = & pwsh -NoLogo -NoProfile -NonInteractive -File $dfEntryForNew new -Name 'cli-ci-dry' -Destination $matrixRoot -Profiles 'ts-web' -CiMode 'release' -DryRun -Json
    $cliCiDryObj = ($cliCiDry -join "`n") | ConvertFrom-Json
    $tsWebProf = @($catalog.profiles | Where-Object { $_['id'] -ceq 'ts-web' })[0]
    Assert-That (
        $stdMatrixOk -and
        $LASTEXITCODE -eq 0 -and
        $cliCiDryObj.ciMode -ceq 'release' -and
        [version]$tsWebProf['miseTools']['pnpm'] -ge [version]'10.16'
    ) 'P06/P07 (F04-F06): 9/9 Standard profiles emit clean test_id + NFR-001 tag + blockAtOrAbove, ts-web pnpm >= 10.16, and df new supports -CiMode release'

    # R-025. Keep whole rubles through arithmetic and JSON, including reserve
    # immediately below, at, and above Int32.MaxValue.
    $budgetArgs = @{
        ControlPlaneRoot = $repoRoot; Name = 'large-budget'; Destination = $fixtureRoot
        Profiles = @('ts-web'); StartDate = '2026-12-07'; HoursPerDay = 16; WorkDaysPerWeek = 7
    }
    foreach ($case in @(
        # Hours, rate, AI USD, buffer %, labor, AI RUB, reserve, total RUB, total USD
        @(2147, 1000000, 0, 0, 2147000000, 0, 0, 2147000000, 25258823.53),
        @(2148, 1000000, 0, 0, 2148000000, 0, 0, 2148000000, 25270588.24),
        @(2147, 1000000, 1000000, 100, 2147000000, 85000000, 2232000000, 4464000000, 52517647.06),
        @(50000, 1000000, 1000000, 100, 50000000000, 85000000, 50085000000, 100170000000, 1178470588.24),
        @(2147, 1000000, 5689.95, 100, 2147000000, 483646, 2147483646, 4294967292, 50529026.96),
        @(2147, 1000000, 5689.96, 100, 2147000000, 483647, 2147483647, 4294967294, 50529026.99),
        @(2147, 1000000, 5689.98, 100, 2147000000, 483648, 2147483648, 4294967296, 50529027.01),
        @(1, 0, 0, 0, 0, 0, 0, 0, 0)
    )) {
        $hours, $rate, $aiUsd, $pct, $labor, $aiRub, $reserve, $rub, $usd = $case
        $budget = (New-DfProject @budgetArgs -DryRun -PlannedHours $hours -RateRub $rate -PlannedAiUsd $aiUsd -RiskBufferPct $pct).projectPlan
        Assert-That (
            $budget.initialLaborRub -eq $labor -and $budget.initialAiRub -eq $aiRub -and
            $budget.riskReserveRub -eq $reserve -and $budget.initialTotalRub -eq $rub -and
            $budget.initialTotalUsd -eq $usd -and $budget.rubPerUsdBaseline -eq 85 -and
            ($budget.initialTotalRub -is [long] -or $budget.initialTotalRub -is [int])
        ) "R-025: $rub RUB with $reserve RUB reserve"
    }
    # Explicit edits and saved automatic estimates have different hour bounds.
    $auto = (New-DfProject @budgetArgs -DryRun -Tier C3 -PlannedTasks 10000 -RateRub 1000000 -PlannedAiUsd 1000000 -RiskBufferPct 100).projectPlan
    Assert-That (
        $auto.source -ceq 'df-new-baseline' -and $auto.tier -ceq 'C3' -and $auto.plannedHours -eq 60000 -and
        $auto.initialLaborRub -eq 60000000000 -and $auto.initialAiRub -eq 85000000 -and
        $auto.riskReserveRub -eq 60085000000 -and $auto.initialTotalRub -eq 120170000000 -and
        $auto.initialTotalUsd -eq 1413764705.88
    ) 'R-025: C3 with 10000 tasks records the full 60000-hour estimate'
    $overLimit = $false
    try { $null = New-DfProject @budgetArgs -DryRun -Tier C3 -PlannedHours 50001 }
    catch { $overLimit = $_.Exception.Message -ceq 'FACTORY_INVALID_PLAN_PARAM' }
    Assert-That $overLimit 'R-025: explicit 50001-hour input remains invalid'
    $large = New-DfProject @budgetArgs -PlannedHours 50000 -RateRub 1000000 -PlannedAiUsd 1000000 -RiskBufferPct 100
    $persisted = [IO.File]::ReadAllText((Join-Path $large.targetDir 'plan/project-plan.json'), $utf8) | ConvertFrom-Json
    $largeBrief = [IO.File]::ReadAllText((Join-Path $large.targetDir 'spec/delivery-brief.md'), $utf8)
    Assert-That (
        $persisted.initialLaborRub -eq 50000000000 -and $persisted.initialAiRub -eq 85000000 -and
        $persisted.riskReserveRub -eq 50085000000 -and $persisted.initialTotalRub -is [long] -and
        $persisted.initialTotalRub -eq 100170000000 -and $persisted.initialTotalUsd -eq 1178470588.24 -and
        $largeBrief.Contains('100170000000 RUB')
    ) 'R-025: explicit 50000-hour estimate persists as a number and matches the generated brief'

    # 7. T-270: Day-1 schedule/cost baseline parameters & fail-closed validation
    $plannedProj = New-DfProject -ControlPlaneRoot $repoRoot -Name 'planned-api' -Destination $fixtureRoot -Profiles @('py-api') -Tier 'C2' -StartDate '2026-12-07' -PlannedTasks 10 -PlannedHours 60 -HoursPerDay 6 -WorkDaysPerWeek 5 -RateRub 2000 -PlannedAiUsd 100 -RiskBufferPct 20
    $planJson = [IO.File]::ReadAllText((Join-Path $plannedProj.targetDir 'plan/project-plan.json'), $utf8) | ConvertFrom-Json -AsHashtable
    Assert-That (
        $planJson['startDate'] -ceq '2026-12-07' -and
        $planJson['targetEndDate'] -ceq '2026-12-18' -and
        [int]$planJson['baseWorkDays'] -eq 10 -and
        [int]$planJson['initialLaborRub'] -eq 120000 -and
        [int]$planJson['initialTotalRub'] -eq 154200
    ) 'T-270 New-DfProject writes deterministic Day-1 plan/project-plan.json schedule & budget baseline'

    $badDateFailed = $false
    try {
        $null = New-DfProject -ControlPlaneRoot $repoRoot -Name 'bad-date-app' -Destination $fixtureRoot -Profiles @('ts-web') -StartDate '2026-02-30'
    } catch {
        $badDateFailed = ($_.Exception.Message -ceq 'FACTORY_INVALID_START_DATE')
    }
    Assert-That $badDateFailed 'T-270 New-DfProject fails closed on invalid calendar StartDate'

    # Audit A3 C05: unified gate model across client contour (G4/G7/G9/G10) and internal contour (G4/G7/G6)
    $c05Client = New-DfProject -ControlPlaneRoot $repoRoot -Name 'c05-client' -Destination $fixtureRoot -Profiles @('ts-web') -Tier 'C2' -RiskProfile 'Standard' -ClientContour
    $c05ClientContrib = [IO.File]::ReadAllText((Join-Path $c05Client.targetDir 'CONTRIBUTING.md'), $utf8)
    $c05ClientAgents = [IO.File]::ReadAllText((Join-Path $c05Client.targetDir 'AGENTS.md'), $utf8)
    $c05ClientSow = [IO.File]::ReadAllText((Join-Path $c05Client.targetDir 'client/SOW.md'), $utf8)
    $c05ClientLc = [IO.File]::ReadAllText((Join-Path $c05Client.targetDir 'plan/lifecycle-state.json'), $utf8) | ConvertFrom-Json
    Assert-That (
        $c05ClientContrib.Contains('G9') -and $c05ClientContrib.Contains('G10') -and -not $c05ClientContrib.Contains('G6') -and
        $c05ClientAgents.Contains('G9') -and $c05ClientAgents.Contains('G10') -and -not $c05ClientAgents.Contains('G6') -and
        $c05ClientSow.Contains('G4') -and $c05ClientSow.Contains('G7') -and $c05ClientSow.Contains('G9') -and $c05ClientSow.Contains('G10') -and
        $c05ClientLc.gateProfile -ceq 'client' -and (@($c05ClientLc.requiredGates) -join ',') -ceq 'G4,G7,G9,G10'
    ) 'Audit A3 C05: client contour aligns CONTRIBUTING, AGENTS, SOW, and lifecycle-state on G4/G7/G9/G10'

    $c05Internal = New-DfProject -ControlPlaneRoot $repoRoot -Name 'c05-internal' -Destination $fixtureRoot -Profiles @('ts-web') -Tier 'C2' -RiskProfile 'Standard'
    $c05IntContrib = [IO.File]::ReadAllText((Join-Path $c05Internal.targetDir 'CONTRIBUTING.md'), $utf8)
    $c05IntAgents = [IO.File]::ReadAllText((Join-Path $c05Internal.targetDir 'AGENTS.md'), $utf8)
    $c05IntLc = [IO.File]::ReadAllText((Join-Path $c05Internal.targetDir 'plan/lifecycle-state.json'), $utf8) | ConvertFrom-Json
    Assert-That (
        $c05IntContrib.Contains('G6') -and -not $c05IntContrib.Contains('G10') -and
        $c05IntAgents.Contains('G6') -and -not $c05IntAgents.Contains('G10') -and
        $c05IntLc.gateProfile -ceq 'internal' -and (@($c05IntLc.requiredGates) -join ',') -ceq 'G4,G7,G6'
    ) 'Audit A3 C05: internal contour aligns CONTRIBUTING, AGENTS, and lifecycle-state on G4/G7/G6 without G10'
} finally {
    Remove-GitFixtureTempDirectory $fixtureRoot
}
