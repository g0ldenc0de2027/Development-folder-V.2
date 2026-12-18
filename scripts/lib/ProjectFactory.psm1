#Requires -Version 7.6
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

Import-Module (Join-Path $PSScriptRoot 'KbIndex.psm1') -Force
Import-Module (Join-Path $PSScriptRoot 'TempGuard.psm1') -ErrorAction Stop

$script:FactoryUtf8 = [Text.UTF8Encoding]::new($false, $true)

function Read-ProjectProfilesCatalog {
    param([Parameter(Mandatory)][string]$ControlPlaneRoot, [switch]$WithSnapshot)
    $path = Join-Path $ControlPlaneRoot 'config/project-profiles.json'
    if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { throw 'FACTORY_PROFILES_MISSING' }
    # Decode and identify one read, preserving ReadAllText's BOM detection.
    $bytes = [IO.File]::ReadAllBytes($path)
    $reader = [IO.StreamReader]::new([IO.MemoryStream]::new($bytes, $false), $script:FactoryUtf8, $true)
    try { $catalog = $reader.ReadToEnd() | ConvertFrom-Json -AsHashtable }
    finally { $reader.Dispose() }
    if (-not $WithSnapshot) { return $catalog }

    $blob = ''
    $hash = $null
    try {
        $hash = [Security.Cryptography.IncrementalHash]::CreateHash([Security.Cryptography.HashAlgorithmName]::SHA1)
        $hash.AppendData([Text.Encoding]::ASCII.GetBytes("blob $($bytes.LongLength)`0"))
        $hash.AppendData($bytes)
        $blob = [Convert]::ToHexString($hash.GetHashAndReset()).ToLowerInvariant()
    } catch {
        Write-Verbose 'The parsed profile catalog revision could not be verified.'
    } finally {
        if ($null -ne $hash) { $hash.Dispose() }
    }
    return @{ catalog = $catalog; gitBlob = $blob }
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

function Get-FactoryTemplateSha {
    param([Parameter(Mandatory)][string]$ControlPlaneRoot, [string]$ProfileBlob)

    $unknown = '0' * 40
    try {
        # -ProjectRoot selects data, not executable code. A mixed source has
        # no single proven commit; never load a second generator to check it.
        $comparison = if ($IsWindows) { [StringComparison]::OrdinalIgnoreCase } else { [StringComparison]::Ordinal }
        $root = [IO.Path]::TrimEndingDirectorySeparator((Resolve-Path -LiteralPath $ControlPlaneRoot -ErrorAction Stop).ProviderPath)
        $factory = [IO.Path]::GetFullPath((Join-Path $root 'scripts/lib/ProjectFactory.psm1'))
        if (-not $factory.Equals($PSCommandPath, $comparison)) { return $unknown }

        # A linked worktree has a .git file. An incomplete export can have
        # a .git directory while Git itself opens a different parent root.
        $gitEntry = Join-Path $root '.git'
        if (-not ([IO.File]::Exists($gitEntry) -or [IO.Directory]::Exists($gitEntry))) { return $unknown }
        $top = Invoke-FactoryGit -WorkingDirectory $root -Arguments @('rev-parse', '--show-toplevel')
        if (-not $root.Equals([IO.Path]::GetFullPath($top), $comparison)) { return $unknown }
        $sha = Invoke-FactoryGit -WorkingDirectory $root -Arguments @('rev-parse', '--verify', 'HEAD^{commit}')
        if ($sha -cnotmatch '^[0-9a-f]{40}$') { return $unknown }

        # Compare only generation inputs with the captured revision, without
        # filters or writes. Unrelated working files do not change provenance.
        if ($ProfileBlob -cnotmatch '^[0-9a-f]{40}$') { return $unknown }
        $profileAtHead = Invoke-FactoryGit -WorkingDirectory $root -Arguments @('rev-parse', '--verify', ($sha + ':config/project-profiles.json'))
        if ($ProfileBlob -cne $profileAtHead) { return $unknown }
        $inputs = @('scripts/df.ps1', 'scripts/lib/ProjectFactory.psm1', 'scripts/lib/KbIndex.psm1', 'scripts/lib/KbIndexInbox.ps1', 'scripts/lib/TempGuard.psm1', 'scripts/lib/GitIdentity.psm1')
        $objects = foreach ($file in $inputs) { $sha + ':' + $file }
        $expected = Invoke-FactoryGit -WorkingDirectory $root -Arguments (@('rev-parse') + $objects)
        $actual = Invoke-FactoryGit -WorkingDirectory $root -Arguments (@('hash-object', '--no-filters', '--') + $inputs)
        if ($actual -ceq $expected) { return $sha }
    } catch {
        Write-Verbose 'Template HEAD could not be resolved; origin marked unavailable.'
    }
    return $unknown
}

function Add-FactoryWorkDays {
    param(
        [Parameter(Mandatory)][string]$StartDate,
        [Parameter(Mandatory)][int]$WorkDays,
        [int]$WorkDaysPerWeek = 5
    )
    $parsed = [DateTime]::MinValue
    $ok = [DateTime]::TryParseExact(
        $StartDate,
        'yyyy-MM-dd',
        [System.Globalization.CultureInfo]::InvariantCulture,
        [System.Globalization.DateTimeStyles]::AssumeUniversal -bor [System.Globalization.DateTimeStyles]::AdjustToUniversal,
        [ref]$parsed
    )
    if (-not $ok) { throw 'FACTORY_INVALID_START_DATE' }
    $total = [Math]::Max(0, $WorkDays)
    if ($total -eq 0) { return $parsed.ToString('yyyy-MM-dd', [cultureinfo]::InvariantCulture) }
    $perWeek = if ($WorkDaysPerWeek -in @(5, 6, 7)) { $WorkDaysPerWeek } else { 5 }
    # Monday = 0. Include a working start date; weekend starts advance to
    # the first workday of next week (index perWeek).
    $weekday = ([int]$parsed.DayOfWeek + 6) % 7
    $lastIndex = [Math]::Min($weekday, $perWeek) + [long]$total - 1
    $offset = [Math]::Floor($lastIndex / $perWeek) * 7 + ($lastIndex % $perWeek) - $weekday
    if ($offset -gt ([DateTime]::MaxValue.Date - $parsed.Date).Days) { throw 'FACTORY_PLAN_DATE_OUT_OF_RANGE' }
    return $parsed.AddDays($offset).ToString('yyyy-MM-dd', [cultureinfo]::InvariantCulture)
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
        [ValidateSet('Lite','Standard','Full')][string]$RiskProfile = 'Standard',
        [string]$NdaLevel = 'private-cloud-ai-ok',
        [string]$ClientName = 'internal',
        [string]$GitAuthorName,
        [string]$GitAuthorEmail,
        [ValidateSet('bootstrap', 'release')][string]$CiMode = 'bootstrap',
        [string]$StartDate = '',
        [int]$PlannedTasks = 0,
        [double]$PlannedHours = 0,
        [double]$HoursPerDay = 6,
        [ValidateSet(5,6,7)][int]$WorkDaysPerWeek = 5,
        [double]$RateRub = 1500,
        [double]$PlannedAiUsd = -1,
        [double]$RiskBufferPct = -1,
        [switch]$ClientContour,
        [ValidateSet('bespoke','family','utility-lite')][string]$IdentityMode = 'bespoke',
        [ValidateSet('bespoke','family','multi-accent')][string]$PaletteMode = 'bespoke',
        [string]$DesignArchetype = '',
        [switch]$DryRun
    )

    if ($Name -cnotmatch '\A[a-z][a-z0-9-]{1,48}\z') { throw 'FACTORY_INVALID_PROJECT_NAME' }
    if ($Profiles.Count -eq 0) { throw 'FACTORY_PROFILES_REQUIRED' }

    $profileSource = Read-ProjectProfilesCatalog -ControlPlaneRoot $ControlPlaneRoot -WithSnapshot
    $catalog = $profileSource.catalog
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

    $resolvedStartDate = if ([string]::IsNullOrWhiteSpace($StartDate)) {
        [DateTime]::UtcNow.ToString('yyyy-MM-dd')
    } else {
        $StartDate.Trim()
    }
    $parsedStart = [DateTime]::MinValue
    $startOk = $resolvedStartDate -cmatch '\A\d{4}-\d{2}-\d{2}\z' -and [DateTime]::TryParseExact(
        $resolvedStartDate,
        'yyyy-MM-dd',
        [System.Globalization.CultureInfo]::InvariantCulture,
        [System.Globalization.DateTimeStyles]::AssumeUniversal -bor [System.Globalization.DateTimeStyles]::AdjustToUniversal,
        [ref]$parsedStart
    )
    if (-not $startOk) { throw 'FACTORY_INVALID_START_DATE' }

    if ($HoursPerDay -lt 1 -or $HoursPerDay -gt 16 -or $RateRub -lt 0 -or $RateRub -gt 1000000) {
        throw 'FACTORY_INVALID_PLAN_PARAM'
    }
    if ($PlannedTasks -lt 0 -or $PlannedTasks -gt 10000 -or $PlannedHours -lt 0 -or $PlannedHours -gt 50000) {
        throw 'FACTORY_INVALID_PLAN_PARAM'
    }
    $extraProfiles = [Math]::Max(0, $seenProf.Count - 1)
    $scopeAddon = if ($ClientContour -or $RiskProfile -ceq 'Full') { 4 } else { 0 }
    $resolvedTasks = if ($PlannedTasks -gt 0) {
        $PlannedTasks
    } else {
        switch ($Tier) {
            'C1' { 8 + ($extraProfiles * 2) + $scopeAddon }
            'C2' { 16 + ($extraProfiles * 4) + $scopeAddon }
            'C3' { 28 + ($extraProfiles * 6) + $scopeAddon }
        }
    }
    # Non-negative schedule inputs match Control Center: hours to tenths,
    # buffer to whole percent, halfway rounds upward before counting days.
    $resolvedHours = if ($PlannedHours -gt 0) {
        [Math]::Round($PlannedHours, 1, [MidpointRounding]::AwayFromZero)
    } else {
        $hrsPerTask = switch ($Tier) { 'C1' { 3.0 } 'C2' { 4.5 } 'C3' { 6.0 } }
        [Math]::Round($resolvedTasks * $hrsPerTask, 1)
    }
    $resolvedHoursPerDay = [Math]::Round($HoursPerDay, 1, [MidpointRounding]::AwayFromZero)
    $resolvedRateRub = [int][Math]::Round($RateRub)
    $resolvedAiUsd = if ($PlannedAiUsd -ge 0) {
        if ($PlannedAiUsd -gt 1000000) { throw 'FACTORY_INVALID_PLAN_PARAM' }
        [Math]::Round($PlannedAiUsd, 2)
    } else {
        switch ($Tier) { 'C1' { 100.0 } 'C2' { 250.0 } 'C3' { 500.0 } }
    }
    $resolvedRiskBuffer = if ($RiskBufferPct -ge 0) {
        if ($RiskBufferPct -gt 100) { throw 'FACTORY_INVALID_PLAN_PARAM' }
        [int][Math]::Round($RiskBufferPct, [MidpointRounding]::AwayFromZero)
    } else {
        switch ($Tier) { 'C1' { 15 } 'C2' { 20 } 'C3' { 30 } }
    }

    $baseWorkDays = [Math]::Max(1, [int][Math]::Ceiling([decimal]$resolvedHours / [decimal]$resolvedHoursPerDay))
    $bufferedWorkDays = [int][Math]::Ceiling($baseWorkDays * (100 + $resolvedRiskBuffer) / 100)
    $targetEndDate = Add-FactoryWorkDays -StartDate $resolvedStartDate -WorkDays $baseWorkDays -WorkDaysPerWeek $WorkDaysPerWeek
    $pessimisticEndDate = Add-FactoryWorkDays -StartDate $resolvedStartDate -WorkDays $bufferedWorkDays -WorkDaysPerWeek $WorkDaysPerWeek
    $rubPerUsdBaseline = 85
    # A valid explicit plan can cost 100,170,000,000 RUB. Keep whole-ruble
    # amounts in Int64 through addition; keep the existing rounding rules.
    $initialLaborRub = [long][Math]::Round($resolvedHours * $resolvedRateRub)
    $initialAiRub = [long][Math]::Round($resolvedAiUsd * $rubPerUsdBaseline)
    [long]$subtotalRub = $initialLaborRub + $initialAiRub
    $riskReserveRub = [long][Math]::Round($subtotalRub * ($resolvedRiskBuffer / 100.0))
    [long]$initialTotalRub = $subtotalRub + $riskReserveRub
    $initialTotalUsd = [Math]::Round($initialTotalRub / [double]$rubPerUsdBaseline, 2)

    $projectPlanObj = [ordered]@{
        schemaVersion      = 1
        projectId          = $projectUuid
        name               = $Name
        tier               = $Tier
        riskProfile        = $RiskProfile
        startDate          = $resolvedStartDate
        targetEndDate      = $targetEndDate
        pessimisticEndDate = $pessimisticEndDate
        plannedTasks       = $resolvedTasks
        plannedHours       = $resolvedHours
        hoursPerDay        = $resolvedHoursPerDay
        workDaysPerWeek    = $WorkDaysPerWeek
        rateRub            = $resolvedRateRub
        plannedAiUsd       = $resolvedAiUsd
        riskBufferPct      = $resolvedRiskBuffer
        rubPerUsdBaseline  = $rubPerUsdBaseline
        baseWorkDays       = $baseWorkDays
        bufferedWorkDays   = $bufferedWorkDays
        initialLaborRub    = $initialLaborRub
        initialAiRub       = $initialAiRub
        riskReserveRub     = $riskReserveRub
        initialTotalRub    = $initialTotalRub
        initialTotalUsd    = $initialTotalUsd
        source             = 'df-new-baseline'
    }

    $miseTools = [ordered]@{}
    $extensions = [Collections.Generic.List[string]]::new()
    $ciSteps = [Collections.Generic.List[string]]::new()
    foreach ($sp in $selectedProfiles) {
        foreach ($tk in $sp['miseTools'].Keys) { $miseTools[$tk] = [string]$sp['miseTools'][$tk] }
        foreach ($ext in @($sp['devcontainerExtensions'])) {
            if (-not $extensions.Contains([string]$ext)) { $extensions.Add([string]$ext) }
        }
        $selectedCmds = if ($CiMode -ceq 'release' -and $sp.ContainsKey('releaseCiCommands') -and @($sp['releaseCiCommands']).Count -gt 0) {
            @($sp['releaseCiCommands'])
        } elseif ($sp.ContainsKey('bootstrapCiCommands') -and @($sp['bootstrapCiCommands']).Count -gt 0) {
            @($sp['bootstrapCiCommands'])
        } else {
            @($sp['ciCommands'])
        }
        foreach ($cmd in $selectedCmds) {
            if (-not $ciSteps.Contains("      - run: $cmd")) { $ciSteps.Add("      - run: $cmd") }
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
    $miseLines.Add("DF_RISK_PROFILE = `"$RiskProfile`"")
    $miseLines.Add("DF_NDA_LEVEL = `"$NdaLevel`"")
    if ($seenProf.Contains('py-api') -or $seenProf.Contains('py-data')) {
        $miseLines.Add('PYTHONDONTWRITEBYTECODE = "1"')
    }
    if ($seenProf.Contains('go-service')) {
        $miseLines.Add('GOWORK = "off"')
    }
    if ($seenProf.Contains('dotnet-api')) {
        $miseLines.Add('DOTNET_CLI_TELEMETRY_OPTOUT = "1"')
    }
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
        riskProfile           = $RiskProfile
        ndaLevel              = $NdaLevel
        profiles              = @($seenProf)
        clientContour         = [bool]$ClientContour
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
        "- **Risk Profile:** ``$RiskProfile``",
        "- **NDA / Egress Class:** ``$NdaLevel``",
        "- **Stack Profiles:** $profileMd",
        "- **Minimum Coverage:** $($tierInfo['minCoveragePct'])%",
        "- **Blocked CVE Severity (blockAtOrAbove):** $(if ($tierInfo.ContainsKey('blockAtOrAbove')) { $tierInfo['blockAtOrAbove'] } else { $tierInfo['maxSeverity'] }) (unknown: $(if ($tierInfo.ContainsKey('unknownSeverityPolicy')) { $tierInfo['unknownSeverityPolicy'] } else { 'block' }))",
        "- **SBOM Required:** $($tierInfo['requiresSbom'])",
        "- **Mutation Tests Required:** $($tierInfo['requiresMutationTests'])",
        '',
        '## Initial Schedule & Budget Baseline',
        '',
        "- **Start Date:** ``$resolvedStartDate``",
        "- **Target End Date:** ``$targetEndDate`` ($baseWorkDays work days @ $resolvedHoursPerDay h/day, $WorkDaysPerWeek d/week)",
        "- **Pessimistic End Date:** ``$pessimisticEndDate`` (+$resolvedRiskBuffer% buffer, $bufferedWorkDays work days)",
        "- **Planned Scope / Effort:** $resolvedTasks tasks / $resolvedHours h",
        "- **Rate / AI Budget / Buffer:** $resolvedRateRub RUB/h · USD $resolvedAiUsd · $resolvedRiskBuffer%",
        "- **Initial Total Price:** $initialTotalRub RUB (USD $initialTotalUsd @ $rubPerUsdBaseline RUB/USD)",
        '',
        '## Out of Scope',
        '',
        '- Standalone Studio control plane internals (project-viewer, portfolio FX, etalon tests).'
    ) -join "`n"

    $files['plan/project-plan.json'] = (($projectPlanObj | ConvertTo-Json -Depth 6) -replace "`r`n", "`n")

    $starterChecks = [ordered]@{
        'py-api'       = [ordered]@{ expectation = 'GET /health returns HTTP 200 and JSON status ok'; checkId = 'tests/test_app.py'; startCommand = 'uv run --locked uvicorn src.app:app' }
        'go-service'   = [ordered]@{ expectation = 'GET /health returns HTTP 200 and JSON status ok'; checkId = 'cmd/server/main_test.go'; startCommand = 'go run ./cmd/server' }
        'dotnet-api'   = [ordered]@{ expectation = 'GET /health returns HTTP 200 and JSON status ok'; checkId = 'tests/HealthServiceTests.cs'; startCommand = 'dotnet run --no-restore' }
        'ts-web'       = [ordered]@{ expectation = 'the web status function returns ok'; checkId = 'tests/index.test.ts'; startCommand = $null }
        'flutter-app'  = [ordered]@{ expectation = 'the Flutter app renders ready status'; checkId = 'test/main_test.dart'; startCommand = $null }
        'rust-service' = [ordered]@{ expectation = 'the CLI prints ok and exits successfully'; checkId = 'src/main.rs'; startCommand = $null }
        'py-data'      = [ordered]@{ expectation = 'the pipeline returns the count and sum of integer inputs'; checkId = 'tests/test_pipeline.py'; startCommand = $null }
        'docker-infra' = [ordered]@{ expectation = 'the Compose configuration declares an app service with a local build context'; checkId = 'docker compose -f compose.dev.yaml config'; startCommand = $null }
        'db-stack'     = [ordered]@{ expectation = 'the Compose configuration declares PostgreSQL and Redis'; checkId = 'POSTGRES_PASSWORD=ci-placeholder docker compose -f compose.data.yaml config --quiet'; startCommand = $null }
    }
    $starterProfile = @($starterChecks.Keys | Where-Object { $seenProf.Contains($_) })[0]
    $hasHttp = $seenProf.Contains('py-api') -or $seenProf.Contains('go-service') -or $seenProf.Contains('dotnet-api')
    $starterSpec = $starterChecks[$starterProfile]
    $starterExpectation = [string]$starterSpec['expectation']
    $primaryTestId = [string]$starterSpec['checkId']
    $loadTestId = 'SLO-001-load-check'
    foreach ($profileId in $starterChecks.Keys) {
        if ($seenProf.Contains($profileId)) {
            $profCheck = $starterChecks[$profileId]
            $expectation = [string]$profCheck['expectation']
            $check = [string]$profCheck['checkId']
            $startCommand = $profCheck['startCommand']
            $files["contracts/$profileId.md"] = @(
                "# Starter Contract — $profileId",
                '',
                "- Expected result: $expectation.",
                "- Verification: $check.",
                $(if ($startCommand) { "- Start after dependency setup: ``$startCommand``." })
            ) -join "`n"
        }
    }

    $isWebApiCombo = $seenProf.Contains('ts-web') -and $seenProf.Contains('py-api')
    $specSections = [Collections.Generic.List[string]]::new()
    $specSections.AddRange([string[]]@(
        "# Product Specification — $Name",
        '',
        "- **Risk Profile:** $RiskProfile",
        "- **Quality Tier:** $Tier",
        "- **NDA Level:** $NdaLevel",
        '',
        '### FR-001 — Starter Scenario',
        '- **Priority:** P0',
        "- **Description:** When the $starterProfile starter scenario runs, the system SHALL satisfy its profile contract.",
        "- **Acceptance:** Verify that $starterExpectation.",
        '- **Owner:** owner',
        '- **Source:** delivery-brief',
        '',
        '### NFR-001 — Starter Performance Target',
        '- **Priority:** Should',
        '- **Description:** The starter scenario SHALL meet the performance target and workload agreed in intake before G4.',
        '- **Acceptance:** Record the workload and measured p95 against the agreed target.',
        '- **Owner:** owner',
        '- **Source:** nfr-baseline'
    ))
    if ($isWebApiCombo) {
        $specSections.AddRange([string[]]@(
            '',
            '### FR-002 — Multi-Tenant Requests API & Export',
            '- **Priority:** P0',
            '- **Description:** The ts-web client SHALL query py-api for tenant-scoped requests by date range using X-Org-Id, handle API outages without false success, support idempotent POST retries, and export UTF-8 Cyrillic CSV strictly for the caller organization.',
            '- **Acceptance:** Verify tenant A vs B isolation, empty period, outage error + retryable flag, and duplicate-free restart recovery.',
            '- **Owner:** owner',
            '- **Source:** pilot-order'
        ))
    }
    $files['spec/spec.md'] = ($specSections -join "`n")

    $files['plan/lifecycle-state.json'] = "{`"schemaVersion`":1,`"currentState`":`"INTAKE`",`"riskProfile`":`"$RiskProfile`",`"humanOverrides`":[]}"

    if ($RiskProfile -in @('Standard', 'Full')) {
        $featLines = [Collections.Generic.List[string]]::new()
        $featLines.AddRange([string[]]@(
            '@FR-001',
            'Feature: Starter Scenario',
            '  Scenario: Verify the starter contract',
            "    Given the $starterProfile profile prerequisites are available",
            "    When the starter check runs",
            "    Then $starterExpectation",
            '  @negative',
            '  Scenario: Report unmet prerequisites',
            '    Given a required starter prerequisite is unavailable',
            '    When verification is attempted',
            '    Then the result is recorded as blocked',
            '  @NFR-001 @edge',
            '  Scenario: Measure performance under the agreed workload',
            '    Given the workload and target agreed in intake',
            '    When the starter scenario runs under that workload',
            '    Then the measured p95 is recorded against the target'
        ))
        if ($isWebApiCombo) {
            $featLines.AddRange([string[]]@(
                '  @FR-002',
                '  Scenario: Query and export org-scoped requests with outage failure honesty',
                '    Given tenants org-a and org-b with Cyrillic requests in py-api',
                '    When ts-web fetches and exports requests for org-a',
                '    Then only org-a rows appear and API outage shows a retryable error'
            ))
        }
        $files['spec/acceptance/fr-001.feature'] = ($featLines -join "`n")

        $traceLines = [Collections.Generic.List[string]]::new()
        $traceLines.Add('req_id,adr_id,task_id,ac_id,test_id,ev_id,ev_sha,ev_status,status')
        $traceLines.Add("FR-001,ADR-0001,T-001,AC-001,$primaryTestId,PENDING,PENDING,NOT_RUN,NOT_RUN")
        $traceLines.Add("NFR-001,ADR-0001,T-001,AC-002,$loadTestId,PENDING,PENDING,NOT_RUN,NOT_RUN")
        if ($isWebApiCombo) {
            $traceLines.Add('FR-002,ADR-0001,T-001,AC-003,tests/integration.test.ts,PENDING,PENDING,NOT_RUN,NOT_RUN')
        }
        $files['plan/traceability.csv'] = ($traceLines -join "`n")

        $files['intake/protocol.md'] = @(
            "# Intake Protocol — $Name",
            '',
            '- **Status:** DRAFT',
            '',
            '| # | Факт (цитата + таймкод) | Интерпретация | Догадка (`ASM-`) |',
            '|---|---|---|---|',
            '| — | TBD | TBD | — |',
            '',
            '## 12-Category Trap Gallery Checklist (B01-B12)',
            '',
            '- [ ] B01 Goals, users & out-of-scope',
            '- [ ] B02 Scenarios, roles & negative flows',
            '- [ ] B03 Data model, PII (152-FZ/GDPR) & retention',
            '- [ ] B04 External integrations & fallback behavior',
            '- [ ] B05 Performance, SLO & limits',
            '- [ ] B06 Security, auth & secret rotation',
            '- [ ] B07 Operations, backup/restore & rollback',
            '- [ ] B08 Compliance, licensing & client dependency SLA',
            '- [ ] B09 UX states & accessibility',
            '- [ ] B10 Analytics & observability events',
            '- [ ] B11 Release & handover mode (SaaS vs code)',
            '- [ ] B12 Assumptions verified before G4'
        ) -join "`n"

        $files['intake/questions.md'] = @(
            "# Discovery Questions & Trap Gallery — $Name",
            '',
            '- **Status:** DRAFT',
            '',
            '| ID | Category | Question | Severity | Owner | Status | Answer |',
            '|---|---|---|---|---|---|---|',
            '| Q-001 | B01 Goals | Which user roles and out-of-scope bounds apply to MVP? | NORMAL | owner | OPEN | Pending |',
            '| Q-002 | B02 Scenarios | What negative/error responses must clients receive? | NORMAL | owner | OPEN | Pending |',
            '| Q-003 | B03 Data & PII | Does the starter scenario process PII or require retention? | NORMAL | owner | OPEN | Pending |',
            '| Q-004 | B04 Integrations | Which dependencies are required for the starter scenario? | NORMAL | owner | OPEN | Pending |',
            '| Q-005 | B05 Performance | What workload and p95 target apply to the starter scenario? | NORMAL | owner | OPEN | Pending |',
            '| Q-006 | B06 Security | How are secrets and host paths protected in CI/CD? | NORMAL | owner | OPEN | Pending |',
            '| Q-007 | B07 Operations | How are rollback and restore drills verified? | NORMAL | owner | OPEN | Pending |',
            '| Q-008 | B08 Compliance | Which license/supply-chain tier applies? | NORMAL | owner | OPEN | Pending |',
            '| Q-009 | B09 UX States | Which error and degraded states must UI/API expose? | NORMAL | owner | OPEN | Pending |',
            '| Q-010 | B10 Observability | What minimum telemetry identifies failed checks? | NORMAL | owner | OPEN | Pending |',
            '| Q-011 | B11 Handover | Will delivery use CodeTransfer or SaaS mode? | NORMAL | owner | OPEN | Pending |',
            '| Q-012 | B12 Assumptions | Are all ASM- entries assigned owners and verify_by dates? | NORMAL | owner | OPEN | Pending |'
        ) -join "`n"

        $files['spec/glossary.md'] = @(
            "# Domain Glossary — $Name",
            '',
            '| Term | Definition | Owner |',
            '|---|---|---|',
            '| Starter scenario | First observable behavior covered by the selected profile contract | owner |',
            '| SLO | Measurable service or workload target agreed during intake | owner |',
            '| TaskPacket | Bounded <=1-day agent task card with `req_id`, allowed paths, and retry/budget caps | owner |'
        ) -join "`n"

        $files['.github/PULL_REQUEST_TEMPLATE.md'] = @(
            '## Summary',
            '- Related `req_id` / Task card: `T-NNN` (`FR-NNN`)',
            '',
            '## Definition of Done (DoD)',
            '- [ ] Changes stay strictly within `tasks/T-NNN*.md` `Зона файлов`',
            '- [ ] `df gate -SpecConverge` passes with `stale: 0`',
            '- [ ] `df gate -Oracle -Strict` and `df gate -Contract -Strict` pass with 0 errors',
            '- [ ] PR diff size <= 400 LOC (or architectural split justified)',
            '- [ ] Zero secrets, internal credentials, or local host paths introduced'
        ) -join "`n"

        $files['.github/ISSUE_TEMPLATE/feature.md'] = @(
            '---',
            'name: Feature Request',
            'about: Propose a traceable functional requirement (`FR-NNN`)',
            '---',
            '',
            '## Context & Goal (JTBD)',
            '',
            '## Acceptance Scenarios (Given / When / Then)',
            '',
            '## Out of Scope'
        ) -join "`n"

        $files['.github/ISSUE_TEMPLATE/bug.md'] = @(
            '---',
            'name: Bug Report',
            'about: Report a reproducible defect against acceptance criteria',
            '---',
            '',
            '## Reproduction Steps',
            '',
            '## Expected vs Actual Behavior',
            '',
            '## Related Requirement (`FR-NNN` / `NFR-NNN`)'
        ) -join "`n"

        $files['.github/ISSUE_TEMPLATE/change-request.md'] = @(
            '---',
            'name: Change Request (CR)',
            'about: Propose a post-baseline requirement change in `spec/cr/`',
            '---',
            '',
            '## Delta Spec Summary (`CR-NNN`)',
            '',
            '## Affected `req_id` & Downstream `STALE` Impact',
            '',
            '## Estimate & Risk Delta'
        ) -join "`n"

        $files['CONTRIBUTING.md'] = @(
            "# Contributing — $Name",
            '',
            '1. Branch from updated `main` using an isolated task card (`tasks/T-NNN-*.md`) declaring `req_id` and `TaskPacket` bounds.',
            '2. Keep changes within declared paths, preserve LF line endings and UTF-8 without BOM, and follow Conventional Commits (`feat:`, `fix:`, `docs:`, `chore:`).',
            '3. Human decisions are required only at **G4** (spec baseline), **Merge** (after green CI, SpecConverge, and independent review), and **G6** (UAT signoff).'
        ) -join "`n"

        $files['SECURITY.md'] = @(
            "# Security Policy — $Name",
            '',
            "- **Project Tier / NDA:** ``$Tier`` / ``$NdaLevel``",
            '- Never commit API keys, tokens, private keys, or host filesystem paths into the repository.',
            '- All external dependencies must stay pinned via lockfiles and pass offline supply-chain audits prior to release.',
            '- Report suspected vulnerabilities directly to the project owner through an encrypted channel rather than public issues.'
        ) -join "`n"

        $files['intake/assumptions.md'] = @(
            "# Assumptions Register — $Name",
            '',
            '- **Status:** DRAFT',
            '',
            '### ASM-001 — Target runtime hosts support pinned toolchains',
            '- **description:** Deployment target provides isolated runtime matching mise.toml.',
            '- **owner:** owner',
            '- **verify_by:** Before G4 (record the date in intake)',
            '- **fallback:** Containerize runtime via Docker profile.'
        ) -join "`n"

        $files['spec/cr/README.md'] = @(
            "# Change Requests (CR) — $Name",
            '',
            '- Every post-baseline requirement change requires a numbered `CR-NNN.md` delta spec.',
            '- Approval bumps `spec/spec.md` SemVer and marks affected rows in `plan/traceability.csv` as `STALE` until re-verified.'
        ) -join "`n"

        $files['docs/constitution.md'] = @(
            "# Engineering Constitution — $Name",
            '',
            '1. Spec-driven intent: all P0/Must features trace from `spec/spec.md` to tests and `plan/traceability.csv`.',
            '2. Reuse before duplication: inspect shared modules before creating helpers; new dependencies require ADR approval.',
            '3. Deterministic safety gates: secret scans, typechecks, and test-oracle anti-cheat checks run in CI before Merge.'
        ) -join "`n"

        $files['docs/adr/0001-stack-selection.md'] = @(
            '# ADR-0001: Selected Stack Profiles & Transferability',
            '',
            '## Status',
            'Accepted',
            '',
            '## Context',
            "Project $Name ($Tier, $RiskProfile) selected profiles: $($seenProf -join ', ').",
            '',
            '## Alternatives Considered',
            '- Option A: Selected pinned polyglot stack profiles via `mise.toml`.',
            '- Option B: Ad-hoc unpinned local environment (rejected for reproducibility and supply-chain risk).',
            '',
            '## Decision & Consequences',
            '- Standardize toolchains via `mise.toml` and CI checks (`fitness function`: `.github/workflows/ci.yml`).',
            '- Client Transferability: standard upstream runtimes allow handover to any external maintainer without vendor lock-in.'
        ) -join "`n"

    }

    if ($hasHttp) {
        $files['contracts/openapi.yaml'] = @(
            'openapi: 3.1.0',
            'info:',
            "  title: $Name API",
            '  version: 0.1.0',
            'paths:',
            '  /health:',
            '    get:',
            '      summary: Service readiness probe',
            '      responses:',
            "        '200':",
            '          description: Service ready',
            '          content:',
            '            application/json:',
            '              schema:',
            '                type: object',
            '                required: [status]',
            '                properties:',
            '                  status: { const: ok }',
            'components:',
            '  responses:',
            '    Problem:',
            '      description: Reusable RFC 9457 response for future operations',
            '      content:',
            '        application/problem+json:',
            '          schema:',
            "            `$ref: '#/components/schemas/ProblemDetails'",
            '  schemas:',
            '    ProblemDetails:',
            '      type: object',
            '      required: [type, title, status]',
            '      properties:',
            '        type: { type: string, format: uri }',
            '        title: { type: string }',
            '        status: { type: integer }',
            '        detail: { type: string }',
            '        instance: { type: string }'
        ) -join "`n"
    }

    if ($RiskProfile -ceq 'Full') {
        $files['plan/risks.md'] = @(
            "# Pre-Mortem Risk Register & Client SLA — $Name",
            '',
            '| Risk ID | Likelihood | Impact | Trigger | Mitigation | Owner |',
            '|---|---|---|---|---|---|',
            '| R-001 | Medium | High | Client dependency delay > 48h | Escalate per 24h SLA calendar | owner |'
        ) -join "`n"

        $files['design/ux-states.md'] = @(
            "# Mandatory 10 UI/UX States — $Name",
            '',
            '| # | State | Trigger | Expected UI Behavior |',
            '|---|---|---|---|',
            '| 1 | loading | Request in flight | Skeleton / progress indicator |',
            '| 2 | empty | Zero records | Actionable empty state |',
            '| 3 | error | Network or 5xx | Recoverable retry banner (RFC 9457 detail) |',
            '| 4 | partial | Degraded upstream | Show available data + stale badge |',
            '| 5 | success | Action confirmed | Clear confirmation feedback |',
            '| 6 | no-permission | 403 / RBAC denied | Clear access guidance |',
            '| 7 | offline | Browser offline | Queue or offline notice |',
            '| 8 | stale | Background update pending | Refresh prompt |',
            '| 9 | optimistic | Immediate local mutation | Rollback cleanly on failure |',
            '| 10 | rate-limited | HTTP 429 | Backoff countdown notice |'
        ) -join "`n"

        $files['runbooks/deploy.md'] = @(
            "# Deploy Runbook — $Name",
            '',
            '## Preconditions',
            '- Green CI & clean spec-converge',
            '',
            '## Steps',
            '1. Deploy release artifact to staging and verify the selected profile contract',
            '2. Run smoke suite and monitor error rate for 10 minutes',
            '',
            '## Rollback Plan',
            '```yaml',
            'trigger: error_rate > 1% or p95_latency > 500ms',
            'actions:',
            '  - revert_to_previous_release',
            '  - disable_feature_flag_if_applicable',
            'verify:',
            '  - selected_profile_contract_verified',
            '```'
        ) -join "`n"

        $files['runbooks/incidents.md'] = @(
            "# Incident Response — $Name",
            '',
            '| Severity | Acknowledge SLA | Escalation |',
            '|---|---|---|',
            '| P0 | 15m | Immediate on-call + owner |',
            '| P1 | 1h | Engineering lead |',
            '| P2 | 4h | Next business window |',
            '| P3 | 24h | Triage backlog |'
        ) -join "`n"

        $files['runbooks/backup-restore.md'] = @(
            "# Backup & Restore Drill — $Name",
            '',
            '- **RPO:** <= 1h',
            '- **RTO:** <= 30m',
            '- Verify latest backup checksum and perform clean-room restore test prior to handover (OAT).'
        ) -join "`n"

        $files['docs/arch/c4.md'] = @(
            "# C4 Architecture Overview — $Name",
            '',
            '## Context Diagram',
            '```mermaid',
            'flowchart TD',
            "  User[`"Client / Operator`"] -->|`"$Name REST API`"| Sys[`"$Name Service`"]",
            '```',
            '',
            '## Container Diagram',
            '```mermaid',
            'flowchart TD',
            "  Api[`"$Name API Container`"] -->|`"$Name Domain State`"| Store[(`"Local / Database Store`")]",
            '```'
        ) -join "`n"
    }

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
        '- `spec/spec.md`',
        '- `tasks/T-001-bootstrap.md`',
        '',
        '## TaskPacket',
        '',
        '- **req_id:** FR-001',
        '- **mode:** pair',
        '- **denied_paths:** `.etalon.json`',
        '- **max_steps:** 40',
        '- **max_retries:** 2',
        '- **budget_usd:** 5.0',
        '- **generator_model:** studio-gen',
        '- **evaluator_model:** studio-eval',
        '- **skip_style:** true',
        '- **stop_conditions:** stop_on_retry_cap, stop_on_oracle_fail',
        '',
        '## Приёмка',
        '',
        "- Окружение собрано по профилям $(($seenProf -join ', ')) и стандарту класса $Tier (профиль риска $RiskProfile)."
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
        "- **Risk Profile:** $RiskProfile",
        "- **NDA Level:** $NdaLevel",
        '- Read `spec/spec.md`, `plan/traceability.csv`, and active `tasks/T-NNN*.md` before edits.',
        '- Human gates are limited to G4 (Spec approval), Merge, and G6 (UAT acceptance).',
        '- Keep all changes inside the active `tasks/T-NNN*.md` `Зона файлов`.',
        '- Preserve UTF-8 without BOM, LF line endings, and never commit secrets or local host paths.'
    ) -join "`n"
    $files['CLAUDE.md'] = "See AGENTS.md (``tier=$Tier``, ``risk=$RiskProfile``, ``nda=$NdaLevel``)."
    $files['GEMINI.md'] = "See AGENTS.md (``tier=$Tier``, ``risk=$RiskProfile``, ``nda=$NdaLevel``)."

    $ciLines = [Collections.Generic.List[string]]::new()
    $ciLines.Add("name: ci-$Name")
    $ciLines.Add('')
    $ciLines.Add('on:')
    $ciLines.Add('  pull_request:')
    $ciLines.Add('  push:')
    $ciLines.Add('    branches: [main]')
    $ciLines.Add('')
    $ciLines.Add('permissions:')
    $ciLines.Add('  contents: read')
    $ciLines.Add('')
    $ciLines.Add('jobs:')
    $ciLines.Add('  verify:')
    $ciLines.Add('    runs-on: ubuntu-latest')
    $ciLines.Add('    timeout-minutes: 20')
    $ciLines.Add('    steps:')
    $ciLines.Add('      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1')
    $ciLines.Add('      - name: Walking Skeleton Spec Check')
    $ciLines.Add('        run: test -f spec/spec.md && test -f plan/lifecycle-state.json')
    if ($miseTools.Count -gt 0) {
        $ciLines.Add('      - uses: jdx/mise-action@c37c93293d6b742fc901e1406b8f764f6fb19dac # v2')
    }
    if ($seenProf.Contains('flutter-app')) {
        $ciLines.Add('      - uses: subosito/flutter-action@1a449444c387b1966244ae4d4f8c696479add0b2 # v2')
    }
    foreach ($s in $ciSteps) { $ciLines.Add($s) }
    $files['.github/workflows/ci.yml'] = ($ciLines -join "`n")

    if ($seenProf.Contains('ts-web')) {
        $files['.npmrc'] = "# pnpm 7-day release quarantine (minutes); npm 12+ uses min-release-age=7`nminimum-release-age=10080`nsave-exact=true"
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
        $files['tests/index.test.ts'] = "import { describe, expect, it } from 'vitest';`nimport { health } from '../src/index';`ndescribe('health', () => {`n  it('returns ok', () => {`n    expect(health()).toBe('ok');`n  });`n});"
        if ($seenProf.Contains('py-api')) {
            $files['src/api-client.ts'] = @'
export interface RequestItem {
  id: string;
  org_id: string;
  title: string;
  amount: number;
  created_date: string;
}

export interface ApiResult<T> {
  ok: boolean;
  retryable: boolean;
  data: T | null;
  error: string | null;
}

export async function fetchRequests(
  baseUrl: string,
  orgId: string,
  period: { from?: string; to?: string } = {},
  fetchImpl: typeof fetch = fetch,
): Promise<ApiResult<RequestItem[]>> {
  const qs = new URLSearchParams();
  if (period.from) qs.set('date_from', period.from);
  if (period.to) qs.set('date_to', period.to);
  const url = `${baseUrl.replace(/\/+$/, '')}/api/requests${qs.toString() ? `?${qs.toString()}` : ''}`;
  try {
    const res = await fetchImpl(url, { headers: { 'X-Org-Id': orgId } });
    if (!res.ok) {
      return { ok: false, retryable: res.status >= 500, data: null, error: `HTTP_${res.status}` };
    }
    const body = (await res.json()) as { items?: RequestItem[] };
    return { ok: true, retryable: false, data: Array.isArray(body.items) ? body.items : [], error: null };
  } catch (err) {
    return { ok: false, retryable: true, data: null, error: err instanceof Error ? err.message : 'NETWORK_ERROR' };
  }
}

export async function exportRequestsCsv(
  baseUrl: string,
  orgId: string,
  period: { from?: string; to?: string } = {},
  fetchImpl: typeof fetch = fetch,
): Promise<ApiResult<string>> {
  const qs = new URLSearchParams();
  if (period.from) qs.set('date_from', period.from);
  if (period.to) qs.set('date_to', period.to);
  const url = `${baseUrl.replace(/\/+$/, '')}/api/requests/export${qs.toString() ? `?${qs.toString()}` : ''}`;
  try {
    const res = await fetchImpl(url, { headers: { 'X-Org-Id': orgId } });
    if (!res.ok) {
      return { ok: false, retryable: res.status >= 500, data: null, error: `HTTP_${res.status}` };
    }
    return { ok: true, retryable: false, data: await res.text(), error: null };
  } catch (err) {
    return { ok: false, retryable: true, data: null, error: err instanceof Error ? err.message : 'NETWORK_ERROR' };
  }
}

export async function createRequestIdempotent(
  baseUrl: string,
  orgId: string,
  idempotencyKey: string,
  payload: { title: string; amount: number; created_date: string },
  fetchImpl: typeof fetch = fetch,
): Promise<ApiResult<RequestItem>> {
  try {
    const res = await fetchImpl(`${baseUrl.replace(/\/+$/, '')}/api/requests`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Org-Id': orgId,
        'Idempotency-Key': idempotencyKey,
      },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      return { ok: false, retryable: res.status >= 500, data: null, error: `HTTP_${res.status}` };
    }
    return { ok: true, retryable: false, data: (await res.json()) as RequestItem, error: null };
  } catch (err) {
    return { ok: false, retryable: true, data: null, error: err instanceof Error ? err.message : 'NETWORK_ERROR' };
  }
}
'@
            $files['tests/integration.test.ts'] = @'
import { describe, expect, it } from 'vitest';
import { createRequestIdempotent, exportRequestsCsv, fetchRequests } from '../src/api-client';

describe('ts-web + py-api pilot contract', () => {
  it('surfaces retryable error without fake success when API is unreachable', async () => {
    const failFetch = (async () => {
      throw new Error('ECONNREFUSED');
    }) as unknown as typeof fetch;
    const res = await fetchRequests('http://127.0.0.1:8000', 'org-a', { from: '2026-12-01' }, failFetch);
    expect(res.ok).toBe(false);
    expect(res.retryable).toBe(true);
    expect(res.data).toBeNull();
  });

  it('forwards X-Org-Id and Idempotency-Key cleanly for export and retries', async () => {
    const mockFetch = (async (url: string, init?: RequestInit) => {
      const headers = init?.headers as Record<string, string>;
      expect(headers['X-Org-Id']).toBe('org-a');
      if (String(url).includes('/export')) {
        return new Response('id,org_id,title,amount,created_date\n1,org-a,Заявка,100,2026-12-10\n', { status: 200 });
      }
      return new Response(JSON.stringify({ id: 'req-1', org_id: 'org-a', title: 'Заявка', amount: 100, created_date: '2026-12-10' }), { status: 200 });
    }) as unknown as typeof fetch;
    const csv = await exportRequestsCsv('http://127.0.0.1:8000', 'org-a', {}, mockFetch);
    const created = await createRequestIdempotent('http://127.0.0.1:8000', 'org-a', 'key-1', { title: 'Заявка', amount: 100, created_date: '2026-12-10' }, mockFetch);
    expect(csv.ok).toBe(true);
    expect(csv.data).toContain('Заявка');
    expect(created.ok).toBe(true);
    expect(created.data?.id).toBe('req-1');
  });
});
'@
        }
    }
    if ($seenProf.Contains('ts-web') -or $seenProf.Contains('flutter-app')) {
        $chosenArch = if ([string]::IsNullOrWhiteSpace($DesignArchetype)) {
            if ($IdentityMode -ceq 'utility-lite') { 'industrial-precision' } elseif ($seenProf.Contains('flutter-app')) { 'expressive-consumer' } else { 'industrial-precision' }
        } else { $DesignArchetype }

        $matchedArch = $null
        $archCatalogPath = Join-Path $ControlPlaneRoot 'control-center\design-system\archetypes.json'
        if (Test-Path -LiteralPath $archCatalogPath -PathType Leaf) {
            try {
                $archCatalog = [IO.File]::ReadAllText($archCatalogPath, [Text.UTF8Encoding]::new($false)) | ConvertFrom-Json
                $matchedArch = @($archCatalog.archetypes | Where-Object { $_.id -ceq $chosenArch }) | Select-Object -First 1
            } catch {
                $matchedArch = $null
            }
        }

        $dnaAxes = if ($null -ne $matchedArch) {
            [ordered]@{
                domain_mood = @($matchedArch.domainMood)
                grid        = [ordered]@{ system = [string]$matchedArch.grid.system; columns_desktop = [int]$matchedArch.grid.columns_desktop; max_nav_depth = [int]$matchedArch.grid.max_nav_depth }
                density     = if ($IdentityMode -ceq 'utility-lite') { 'compact' } else { [string]$matchedArch.density }
                typography  = [ordered]@{ display_family = [string]$matchedArch.typography.display_family; ui_family = [string]$matchedArch.typography.ui_family; mono_family = [string]$matchedArch.typography.mono_family; tabular_nums = [bool]$matchedArch.typography.tabular_nums; scale_ratio = [double]$matchedArch.typography.scale_ratio }
                color       = [ordered]@{ space = 'oklch'; neutral_hue = [double]$matchedArch.color.neutral_hue; neutral_chroma = [double]$matchedArch.color.neutral_chroma; accent_hue = [double]$matchedArch.color.accent_hue; themes = @('light', 'dark', 'high-contrast') }
                surfaces    = [ordered]@{ elevation_model = [string]$matchedArch.surfaces.elevation_model; glass_chrome = [string]$matchedArch.surfaces.glass_chrome; max_card_nesting_depth = [int]$matchedArch.surfaces.max_card_nesting_depth }
                iconography = [ordered]@{ library = 'df-stroke-24'; stroke_width_px = $(if ([string]$matchedArch.density -ceq 'compact') { 1.75 } else { 1.5 }); allow_emoji_in_ui = $false }
                motion      = [ordered]@{ view_transitions = $true; starting_style = $true; anchor_positioning = $true; reduced_motion_fallback = $true }
            }
        } else {
            [ordered]@{
                domain_mood = @('focused', 'verifiable')
                grid        = [ordered]@{ system = 'master-detail-subgrid'; columns_desktop = 12; max_nav_depth = 3 }
                density     = if ($IdentityMode -ceq 'utility-lite') { 'compact' } else { 'comfortable' }
                typography  = [ordered]@{ display_family = 'Space Grotesk Variable'; ui_family = 'IBM Plex Sans'; mono_family = 'JetBrains Mono'; tabular_nums = $true; scale_ratio = 1.2 }
                color       = [ordered]@{ space = 'oklch'; neutral_hue = 250; neutral_chroma = 0.009; accent_hue = 250; themes = @('light', 'dark', 'high-contrast') }
                surfaces    = [ordered]@{ elevation_model = 'tonal-plus-hairline'; glass_chrome = 'none'; max_card_nesting_depth = 2 }
                iconography = [ordered]@{ library = 'df-stroke-24'; stroke_width_px = 1.5; allow_emoji_in_ui = $false }
                motion      = [ordered]@{ view_transitions = $true; starting_style = $true; anchor_positioning = $true; reduced_motion_fallback = $true }
            }
        }

        $dnaCanonicalJson = ([ordered]@{ archetype = $chosenArch; axes = $dnaAxes } | ConvertTo-Json -Depth 8 -Compress)
        $dnaHashBytes = [Security.Cryptography.SHA256]::HashData([Text.UTF8Encoding]::new($false).GetBytes($dnaCanonicalJson))
        $dnaVectorHash = ([BitConverter]::ToString($dnaHashBytes)).Replace('-', '').ToLowerInvariant()

        $locales10 = @('ru', 'en', 'zh-Hans', 'hi', 'es', 'ar', 'fr', 'bn', 'pt-BR', 'de')
        $localeCatalog = [ordered]@{
            'ru'      = @{ loading = 'Загрузка...'; empty = 'Пока нет данных'; error = 'Ошибка операции'; success = 'Выполнено' }
            'en'      = @{ loading = 'Loading...'; empty = 'No items yet'; error = 'Operation failed'; success = 'Completed' }
            'zh-Hans' = @{ loading = '正在加载...'; empty = '暂无数据'; error = '操作失败'; success = '已完成' }
            'hi'      = @{ loading = 'लोड हो रहा है...'; empty = 'अभी कोई डेटा नहीं'; error = 'कार्रवाई विफल'; success = 'पूर्ण' }
            'es'      = @{ loading = 'Cargando...'; empty = 'Sin elementos'; error = 'Error de operación'; success = 'Completado' }
            'ar'      = @{ loading = 'جاري التحميل...'; empty = 'لا توجد عناصر بعد'; error = 'تعذر إتمام العملية'; success = 'تم بنجاح' }
            'fr'      = @{ loading = 'Chargement...'; empty = 'Aucun élément'; error = 'Échec de l''opération'; success = 'Terminé' }
            'bn'      = @{ loading = 'লোড হচ্ছে...'; empty = 'এখনো কোনো তথ্য নেই'; error = 'কার্যক্রম ব্যর্থ'; success = 'সম্পন্ন' }
            'pt-BR'   = @{ loading = 'Carregando...'; empty = 'Nenhum item ainda'; error = 'Falha na operação'; success = 'Concluído' }
            'de'      = @{ loading = 'Wird geladen...'; empty = 'Noch keine Einträge'; error = 'Vorgang fehlgeschlagen'; success = 'Abgeschlossen' }
        }
        $briefObj = [ordered]@{
            schema_id             = 'design.brief.v1'
            project_id            = $Name
            base_sha              = '0000000000000000000000000000000000000000'
            identity_mode         = $IdentityMode
            palette_mode          = $PaletteMode
            freedom_mode          = if ($IdentityMode -ceq 'utility-lite') { 'strict' } else { 'balanced' }
            form_factor           = if ($seenProf.Contains('flutter-app')) { 'mobile-app' } else { 'web-saas' }
            tier                  = $Tier
            nda_level             = $NdaLevel
            ia_max_depth          = [int]$dnaAxes.grid.max_nav_depth
            primary_cta_per_zone  = 1
            locales               = $locales10
            assumptions           = @()
        }
        $dnaObj = [ordered]@{
            schema_id             = 'design.dna.v1'
            project_id            = $Name
            archetype             = $chosenArch
            direction_lock        = $true
            axes                  = $dnaAxes
            portfolio_fingerprint = [ordered]@{
                vector_hash    = $dnaVectorHash
                max_similarity = 0
            }
        }
        $states15 = [ordered]@{
            schema_id = 'design.states.v1'
            control   = @('default', 'hover', 'active', 'focus-visible', 'disabled')
            data      = @('loading', 'empty', 'error', 'partial', 'success', 'no-permission', 'offline', 'stale', 'optimistic', 'rate-limited')
        }
        $files['design/design-brief.json'] = (($briefObj | ConvertTo-Json -Depth 8) -replace "`r`n", "`n")
        $files['design/design-dna.json'] = (($dnaObj | ConvertTo-Json -Depth 8) -replace "`r`n", "`n")
        $files['design/ux-states.json'] = (($states15 | ConvertTo-Json -Depth 6) -replace "`r`n", "`n")
        foreach ($loc in $locales10) {
            $locObj = [ordered]@{
                locale  = $loc
                dir     = if ($loc -ceq 'ar') { 'rtl' } else { 'ltr' }
                appName = $Name
                status  = $localeCatalog[$loc]
            }
            if ($loc -in @('ar', 'hi', 'bn')) {
                $locObj['scriptPolicy'] = [ordered]@{ lineHeightMin = 1.5; letterSpacing = 0 }
            }
            $files["locales/$loc.json"] = (($locObj | ConvertTo-Json -Depth 5) -replace "`r`n", "`n")
        }
    }
    if ($seenProf.Contains('py-api') -or $seenProf.Contains('py-data')) {
        $pyDepsList = [Collections.Generic.List[string]]::new()
        if ($seenProf.Contains('py-api')) {
            $pyDepsList.Add('"fastapi>=0.115.0"')
            $pyDepsList.Add('"uvicorn>=0.34.0"')
        }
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
            $(if ($seenProf.Contains('py-api')) { 'dev = ["pytest>=8.3.0", "ruff>=0.9.0", "httpx>=0.28.0"]' }
              else { 'dev = ["pytest>=8.3.0", "ruff>=0.9.0"]' }),
            '',
            '[tool.pytest.ini_options]',
            'pythonpath = ["."]',
            '',
            '[tool.ruff]',
            'line-length = 100'
        ) -join "`n"
    }
    if ($seenProf.Contains('py-api')) {
        if ($seenProf.Contains('ts-web')) {
            $files['src/app.py'] = @'
import csv
import io
from fastapi import FastAPI, Header, HTTPException, Response
from pydantic import BaseModel

app = FastAPI()

_REQUESTS: list[dict[str, object]] = []
_IDEMPOTENCY_KEYS: dict[tuple[str, str], dict[str, object]] = {}


class RequestCreate(BaseModel):
    title: str
    amount: float
    created_date: str


@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok"}


@app.get("/api/requests")
def list_requests(
    x_org_id: str | None = Header(default=None, alias="X-Org-Id"),
    date_from: str | None = None,
    date_to: str | None = None,
) -> dict[str, object]:
    if not x_org_id:
        raise HTTPException(status_code=403, detail="ORG_HEADER_REQUIRED")
    items = [
        item for item in _REQUESTS
        if item["org_id"] == x_org_id
        and (not date_from or str(item["created_date"]) >= date_from)
        and (not date_to or str(item["created_date"]) <= date_to)
    ]
    return {"org_id": x_org_id, "items": items}


@app.post("/api/requests")
def create_request(
    payload: RequestCreate,
    x_org_id: str | None = Header(default=None, alias="X-Org-Id"),
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
) -> dict[str, object]:
    if not x_org_id:
        raise HTTPException(status_code=403, detail="ORG_HEADER_REQUIRED")
    if idempotency_key and (x_org_id, idempotency_key) in _IDEMPOTENCY_KEYS:
        return _IDEMPOTENCY_KEYS[(x_org_id, idempotency_key)]
    item = {
        "id": f"req-{len(_REQUESTS) + 1}",
        "org_id": x_org_id,
        "title": payload.title,
        "amount": payload.amount,
        "created_date": payload.created_date,
    }
    _REQUESTS.append(item)
    if idempotency_key:
        _IDEMPOTENCY_KEYS[(x_org_id, idempotency_key)] = item
    return item


@app.get("/api/requests/export")
def export_requests(
    x_org_id: str | None = Header(default=None, alias="X-Org-Id"),
    date_from: str | None = None,
    date_to: str | None = None,
) -> Response:
    scoped = list_requests(x_org_id=x_org_id, date_from=date_from, date_to=date_to)
    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow(["id", "org_id", "title", "amount", "created_date"])
    for item in scoped["items"]:  # type: ignore[index]
        writer.writerow([item["id"], item["org_id"], item["title"], item["amount"], item["created_date"]])
    return Response(content=buf.getvalue(), media_type="text/csv; charset=utf-8")
'@
            $files['tests/test_app.py'] = @'
from fastapi.testclient import TestClient

from src.app import app


def test_health() -> None:
    with TestClient(app) as client:
        response = client.get("/health")
    assert response.status_code == 200
    assert response.json() == {"status": "ok"}


def test_tenant_isolation_idempotent_post_and_cyrillic_export() -> None:
    with TestClient(app) as client:
        headers_a = {"X-Org-Id": "org-a", "Idempotency-Key": "k-1"}
        r1 = client.post("/api/requests", json={"title": "Заявка Альфа", "amount": 42.5, "created_date": "2026-12-10"}, headers=headers_a)
        r2 = client.post("/api/requests", json={"title": "Заявка Альфа", "amount": 42.5, "created_date": "2026-12-10"}, headers=headers_a)
        assert r1.status_code == 200 and r2.status_code == 200
        assert r1.json()["id"] == r2.json()["id"]

        client.post("/api/requests", json={"title": "Секрет Бета", "amount": 99.0, "created_date": "2026-12-10"}, headers={"X-Org-Id": "org-b"})
        csv_a = client.get("/api/requests/export", headers={"X-Org-Id": "org-a"}).text
        assert "Заявка Альфа" in csv_a
        assert "Секрет Бета" not in csv_a

        empty_csv = client.get("/api/requests/export?date_from=2099-01-01", headers={"X-Org-Id": "org-a"}).text
        assert empty_csv.strip() == "id,org_id,title,amount,created_date"
'@
        } else {
            $files['src/app.py'] = @'
from fastapi import FastAPI

app = FastAPI()


@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok"}
'@
            $files['tests/test_app.py'] = @'
from fastapi.testclient import TestClient

from src.app import app


def test_health() -> None:
    with TestClient(app) as client:
        response = client.get("/health")
    assert response.status_code == 200
    assert response.json() == {"status": "ok"}
'@
        }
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
        $files['cmd/server/main.go'] = @'
package main

import (
	"encoding/json"
	"log"
	"net/http"
)

func routes() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /health", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]string{"status": "ok"})
	})
	return mux
}

func main() {
	log.Fatal(http.ListenAndServe("127.0.0.1:8080", routes()))
}
'@
        $files['cmd/server/main_test.go'] = @'
package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestHealth(t *testing.T) {
	recorder := httptest.NewRecorder()
	routes().ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/health", nil))
	var body map[string]string
	if err := json.Unmarshal(recorder.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if recorder.Code != http.StatusOK || body["status"] != "ok" {
		t.Fatalf("unexpected response: %d %v", recorder.Code, body)
	}
}
'@
    }
    if ($seenProf.Contains('flutter-app')) {
        $pkgName = $Name.Replace('-', '_')
        $files['pubspec.yaml'] = "name: $pkgName`ndescription: Product workspace`npublish_to: 'none'`nversion: 0.1.0+1`nenvironment:`n  sdk: '>=3.5.0 <4.0.0'`ndependencies:`n  flutter: {sdk: flutter}`ndev_dependencies:`n  flutter_test: {sdk: flutter}"
        $files['lib/main.dart'] = @'
import 'package:flutter/widgets.dart';

void main() => runApp(const StarterApp());

class StarterApp extends StatelessWidget {
  const StarterApp({super.key});

  @override
  Widget build(BuildContext context) => const Directionality(
        textDirection: TextDirection.ltr,
        child: Center(child: Text('Ready')),
      );
}
'@
        $files['test/main_test.dart'] = @"
import 'package:flutter_test/flutter_test.dart';
import 'package:$pkgName/main.dart';

void main() {
  testWidgets('renders ready status', (tester) async {
    await tester.pumpWidget(const StarterApp());
    expect(find.text('Ready'), findsOneWidget);
  });
}
"@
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
            '<Project Sdk="Microsoft.NET.Sdk.Web">',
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
        $files['Program.cs'] = @'
using StudioApp;
using StudioApp.Tests;

var smoke = args.Contains("--smoke");
var builder = WebApplication.CreateBuilder(args.Where(arg => arg != "--smoke").ToArray());
var app = builder.Build();
app.MapGet("/health", () => Results.Ok(new { status = HealthService.Health() }));

if (smoke)
{
    app.Urls.Clear();
    app.Urls.Add("http://127.0.0.1:0");
    await app.StartAsync();
    try
    {
        await HealthServiceTests.VerifyRouteAsync(app.Urls.Single());
    }
    finally
    {
        await app.StopAsync();
        await app.DisposeAsync();
    }
}
else
{
    await app.RunAsync();
}
'@
        $files['src/HealthService.cs'] = @(
            'namespace StudioApp;',
            '',
            'public static class HealthService',
            '{',
            '    public static string Health() => "ok";',
            '}'
        ) -join "`n"
        $files['tests/HealthServiceTests.cs'] = @'
using System.Text.Json;

namespace StudioApp.Tests;

public static class HealthServiceTests
{
    public static async Task VerifyRouteAsync(string address)
    {
        using var client = new HttpClient { BaseAddress = new Uri(address) };
        using var response = await client.GetAsync("/health");
        using var body = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        if (response.StatusCode != System.Net.HttpStatusCode.OK ||
            body.RootElement.GetProperty("status").GetString() != "ok")
        {
            throw new InvalidOperationException("Health route did not return HTTP 200 with status ok.");
        }
    }
}
'@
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

    if ($ClientContour) {
        $files['client/SOW.md'] = @(
            "# Statement of Work (SOW): $Name",
            '',
            '- **Status:** DRAFT',
            '',
            "- **Client:** $ClientName",
            "- **Project ID:** ``$projectUuid``",
            "- **Tier / Risk Profile / NDA:** ``$Tier`` / ``$RiskProfile`` / ``$NdaLevel``",
            '- **Gate Model (ADR-04):** `G7` (Merge) -> `G9` (Release Authorization) -> `G10` (Customer Acceptance Act on exact package SHA-256).',
            '',
            '## Scope & Deliverables',
            '',
            "- Target stack profiles: $(($seenProf -join ', '))",
            '- Acceptance depends on `spec/spec.md`, green CI + Oracle checks, and signed `G10` acceptance act.'
        ) -join "`n"
        $files['client/offer.md'] = @(
            "# Commercial Offer & Fixed Assumptions: $Name",
            '',
            '- **Status:** DRAFT',
            '',
            "- **Client:** $ClientName",
            "- **Proposed Stack:** $(($seenProf -join ', '))",
            '- **Change Policy:** Any scope or SLA change after `SCOPE_BASELINE` requires `client/change-order.md` approval.'
        ) -join "`n"
        $files['client/change-order.md'] = @(
            "# Change Order Register: $Name",
            '',
            '- **Status:** DRAFT',
            '',
            '| CR-ID | Description | Impact (Scope / Cost / Schedule) | Status |',
            '|---|---|---|---|',
            '| CR-000 | Proposed scope baseline | Pending G4 | OPEN |'
        ) -join "`n"
        $files['client/acceptance-act.md'] = @(
            "# Customer Acceptance Act (Gate G10 Template): $Name",
            '',
            "- **Client:** $ClientName",
            '- **Pre-requisite Gate G9:** Release Authorization signed prior to customer sign-off.',
            '- **Pre-requisite Gate G7:** Code merge (`Merge`) alone does not authorize release (`G9`) or acceptance (`G10`).',
            '- **Package SHA-256:** `<PENDING_EXACT_ARCHIVE_SHA256>`',
            '- **Commit SHA:** `<PENDING_EXACT_COMMIT_SHA>`',
            '- **Open P0/P1 Defects Without Waiver:** UNVERIFIED',
            '- **Sign-Off Status:** DRAFT'
        ) -join "`n"
    }

    # Stamp upstream template lineage (.df-template-origin.json) for governance/workflow/config files only.
    $tplVer = '0.0.0'
    $tplSha = Get-FactoryTemplateSha -ControlPlaneRoot $ControlPlaneRoot -ProfileBlob $profileSource.gitBlob
    $dfEntry = Join-Path $ControlPlaneRoot 'scripts/df.ps1'
    if ([IO.File]::Exists($dfEntry)) {
        $dfRaw = [IO.File]::ReadAllText($dfEntry, $script:FactoryUtf8)
        $mv = [regex]::Match($dfRaw, "\`$cliVersion\s*=\s*'([^']+)'")
        if ($mv.Success) { $tplVer = $mv.Groups[1].Value.Trim() }
    }
    $managedScaffoldMap = [ordered]@{}
    foreach ($rel in ($files.Keys | Sort-Object)) {
        if ($rel -match '^(?:\.github/|scripts/|config/|contracts/|docs/|spec/|AGENTS\.md$|CONTRIBUTING\.md$|SECURITY\.md$|mise\.toml$|\.devcontainer/|\.npmrc$)') {
            $normTxt = ($files[$rel] -replace "`r`n", "`n").TrimEnd() + "`n"
            $normBytes = $script:FactoryUtf8.GetBytes($normTxt)
            $managedScaffoldMap[$rel] = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($normBytes)).ToLowerInvariant()
        }
    }
    $files['.df-template-origin.json'] = ([ordered]@{
        schemaVersion     = 1
        copyMode          = 'scaffold'
        templateName      = 'Development-folder-V.2'
        templateVersion   = $tplVer
        templateCommitSha = $tplSha
        templateCommitState = if ($tplSha -ceq ('0' * 40)) { 'unavailable' } else { 'available' }
        stampedAtUtc      = [DateTime]::UtcNow.ToString('o')
        managedFiles      = $managedScaffoldMap
    } | ConvertTo-Json -Depth 6)

    if (-not $DryRun) {
        [void][IO.Directory]::CreateDirectory($destFull)
        $targetExistedEmpty = (Test-Path -LiteralPath $targetDir -PathType Container)
        $staging = New-DfOwnedPublicationDirectory -Prefix 'df-scaffold' -Destination $targetDir
        $stagingDir = $staging.Payload
        $operationError = $null
        try {
            foreach ($rel in $files.Keys) {
                $outPath = Assert-KbLocalPath -Path (Join-Path $stagingDir $rel) -MustExist $false
                $pDir = Split-Path -Parent $outPath
                if (-not [IO.Directory]::Exists($pDir)) { [void][IO.Directory]::CreateDirectory($pDir) }
                $normalized = ($files[$rel] -replace "`r`n", "`n").TrimEnd() + "`n"
                [IO.File]::WriteAllBytes($outPath, $script:FactoryUtf8.GetBytes($normalized))
            }

            $null = Invoke-FactoryGit -WorkingDirectory $stagingDir -Arguments @('init', '--initial-branch=main')
            $null = Invoke-FactoryGit -WorkingDirectory $stagingDir -Arguments @('config', 'core.autocrlf', 'false')

            $authorName = if (-not [string]::IsNullOrWhiteSpace($GitAuthorName)) { $GitAuthorName } else { 'studio-bootstrap' }
            $authorEmail = if (-not [string]::IsNullOrWhiteSpace($GitAuthorEmail)) { $GitAuthorEmail } else { 'bootstrap@studio.invalid' }
            $null = Invoke-FactoryGit -WorkingDirectory $stagingDir -Arguments @('config', 'user.name', $authorName)
            $null = Invoke-FactoryGit -WorkingDirectory $stagingDir -Arguments @('config', 'user.email', $authorEmail)
            $null = Invoke-FactoryGit -WorkingDirectory $stagingDir -Arguments @('add', '.')
            $null = Invoke-FactoryGit -WorkingDirectory $stagingDir -Arguments @('commit', '-m', "chore(bootstrap): scaffold $Name ($Tier, $($seenProf -join '+'))")

            if ($targetExistedEmpty -and (Test-Path -LiteralPath $targetDir -PathType Container)) {
                if (@(Get-ChildItem -LiteralPath $targetDir -Force).Count -gt 0) { throw 'FACTORY_TARGET_NOT_EMPTY' }
                [IO.Directory]::Delete($targetDir, $false)
            }
            [IO.Directory]::Move($stagingDir, $targetDir)
        } catch {
            $operationError = $_
            throw
        } finally {
            Remove-DfOwnedTempDirectory -Directory $staging -PrimaryError $operationError
        }
    }

    return [pscustomobject][ordered]@{
        status      = if ($DryRun) { 'dry_run' } else { 'created' }
        projectId   = $projectUuid
        name        = $Name
        clientName  = $ClientName
        tier        = $Tier
        riskProfile   = $RiskProfile
        ndaLevel      = $NdaLevel
        ciMode        = $CiMode
        profiles      = @($seenProf)
        clientContour = [bool]$ClientContour
        targetDir     = $targetDir
        projectPlan   = $projectPlanObj
        fileCount   = $files.Count
        files       = @($files.Keys)
    }
}

function Get-DfStackProfileContract {
    [CmdletBinding()]
    param([Parameter(Mandatory)][string]$ControlPlaneRoot)
    $schemaPath = Join-Path $ControlPlaneRoot 'config/stack-profiles/stack-profile.v1.schema.json'
    if (-not (Test-Path -LiteralPath $schemaPath -PathType Leaf)) { throw 'STACK_PROFILE_SCHEMA_MISSING' }
    $catalog = Read-ProjectProfilesCatalog -ControlPlaneRoot $ControlPlaneRoot
    $schema = [IO.File]::ReadAllText($schemaPath, $script:FactoryUtf8) | ConvertFrom-Json -AsHashtable
    return [pscustomobject][ordered]@{
        schemaVersion    = 1
        schemaTitle      = [string]$schema['title']
        requiredSections = @($schema['required'])
        sharedCasEnvKeys = @($catalog['sharedCasEnvKeys'])
        windowsHygiene   = $catalog['windowsEnvHygiene']
        profiles         = @($catalog['profiles'] | ForEach-Object { [string]$_['id'] })
    }
}

function Test-DfStackCompatibility {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$ControlPlaneRoot,
        [AllowEmptyCollection()][string[]]$DeclaredStacks = @(),
        [AllowEmptyString()][string]$DetectedStack = '',
        [string]$TargetPlatform = 'windows',
        [string]$TargetDevice = ''
    )
    $catalog = Read-ProjectProfilesCatalog -ControlPlaneRoot $ControlPlaneRoot
    $unsupportedPattern = '\b(ios|iphone|ipad|ipados|watchos|tvos|visionos)\b'
    if ($catalog.ContainsKey('unsupportedTargets') -and $catalog['unsupportedTargets'] -is [System.Collections.IDictionary] -and $catalog['unsupportedTargets'].ContainsKey('windows')) {
        $targets = @($catalog['unsupportedTargets']['windows'] | ForEach-Object { [regex]::Escape([string]$_['target']) } | Where-Object { $_ })
        if ($targets.Count -gt 0) {
            $unsupportedPattern = '(?:' + $unsupportedPattern + '|\b(?:' + ($targets -join '|') + ')\b)'
        }
    }
    if ($TargetPlatform -match '^(win32|windows)$' -and ($TargetDevice -imatch $unsupportedPattern -or $DetectedStack -imatch $unsupportedPattern)) {
        return [pscustomobject][ordered]@{ status = 'BLOCKED_ON_WINDOWS'; stack = $DetectedStack; reason = 'APPLE_IOS_REQUIRES_MACOS' }
    }
    $known = @($catalog['profiles'] | ForEach-Object { [string]$_['id'] }) + @('rust-tauri')
    if ([string]::IsNullOrWhiteSpace($DetectedStack) -or $DeclaredStacks -cnotcontains $DetectedStack -or $known -cnotcontains $DetectedStack) {
        return [pscustomobject][ordered]@{ status = 'NOT_COVERED'; stack = $DetectedStack; reason = 'UNDECLARED_OR_UNKNOWN_STACK' }
    }
    return [pscustomobject][ordered]@{ status = 'PASS'; stack = $DetectedStack; reason = $null }
}

Export-ModuleMember -Function @(
    'Get-DfProjectProfiles',
    'New-DfProject',
    'Get-DfStackProfileContract',
    'Test-DfStackCompatibility'
)
