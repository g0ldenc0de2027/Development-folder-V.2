#Requires -Version 7.6
param(
    [string]$V2Root = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

. (Join-Path $V2Root 'tests/git-fixture-temp.ps1')
Import-Module (Join-Path $V2Root 'scripts/lib/SpecEngine.psm1') -Force
Import-Module (Join-Path $V2Root 'scripts/lib/StudioWorkflow.psm1') -Force

function Assert-SpecThat([bool]$Condition, [string]$Name) {
    if (-not $Condition) { throw "FAIL: $Name" }
    Write-Host "PASS: $Name"
}

function Invoke-SpecTestGit {
    param(
        [Parameter(Mandatory)][string]$Dir,
        [Parameter(Mandatory)][string[]]$Args,
        [Parameter(Mandatory)][string]$EmptyCfg
    )
    $gitExe = (Get-Command git -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
    $psi = [Diagnostics.ProcessStartInfo]::new($gitExe)
    $psi.UseShellExecute = $false
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.StandardOutputEncoding = [Text.UTF8Encoding]::new($false)
    $psi.StandardErrorEncoding = $psi.StandardOutputEncoding
    foreach ($name in @($psi.Environment.Keys)) {
        if ($name.StartsWith('GIT_', [StringComparison]::OrdinalIgnoreCase)) { $null = $psi.Environment.Remove($name) }
    }
    $psi.Environment['GIT_CONFIG_NOSYSTEM'] = '1'
    $psi.Environment['GIT_CONFIG_GLOBAL'] = $EmptyCfg
    $psi.Environment['GCM_INTERACTIVE'] = 'never'
    $psi.Environment['LC_ALL'] = 'C'
    foreach ($a in (@('-C', $Dir) + $Args)) { $psi.ArgumentList.Add($a) }
    $proc = [Diagnostics.Process]::Start($psi)
    $out = $proc.StandardOutput.ReadToEnd()
    $err = $proc.StandardError.ReadToEnd()
    $null = $proc.WaitForExit(30000)
    if ($proc.ExitCode -ne 0) { throw "GIT_FIXTURE_FAILED ($($Args -join ' ')): $err" }
    return $out.Trim()
}

function Invoke-SpecDf {
    param([Parameter(Mandatory)][string[]]$Arguments)
    $pwshExe = (Get-Process -Id $PID).Path
    $dfScript = (Resolve-Path -LiteralPath (Join-Path $V2Root 'scripts/df.ps1')).Path
    $psi = [Diagnostics.ProcessStartInfo]::new($pwshExe)
    $psi.UseShellExecute = $false
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.StandardOutputEncoding = [Text.UTF8Encoding]::new($false)
    $psi.StandardErrorEncoding = $psi.StandardOutputEncoding
    foreach ($name in @($psi.Environment.Keys)) {
        if ($name.StartsWith('GIT_', [StringComparison]::OrdinalIgnoreCase)) { $null = $psi.Environment.Remove($name) }
    }
    $psi.Environment['GCM_INTERACTIVE'] = 'never'
    foreach ($a in (@('-NoLogo', '-NoProfile', '-NonInteractive', '-File', $dfScript) + $Arguments)) { $psi.ArgumentList.Add($a) }
    $proc = [Diagnostics.Process]::Start($psi)
    $out = $proc.StandardOutput.ReadToEnd()
    $err = $proc.StandardError.ReadToEnd()
    $null = $proc.WaitForExit(60000)
    return [pscustomobject]@{ ExitCode = $proc.ExitCode; StdOut = $out; StdErr = $err }
}

$utf8 = [Text.UTF8Encoding]::new($false, $true)
$emptyCfg = (Resolve-Path -LiteralPath (Join-Path $V2Root 'config/git-empty.config')).Path
$fixtureRoot = Join-Path ([IO.Path]::GetTempPath()) ('df-spec-' + [guid]::NewGuid().ToString('N'))
New-GitFixtureTempDirectory $fixtureRoot

try {
    # 1. Lifecycle catalog sanity
    $states = Get-DfLifecycleStates
    Assert-SpecThat ($states.primaryStates.Count -eq 14 -and $states.exceptionStates.Count -eq 4 -and $states.humanGates.SPEC_READY -ceq 'G4' -and $states.humanGates.VERIFIED -ceq 'Merge' -and $states.humanGates.UAT -ceq 'G6') 'Get-DfLifecycleStates returns 14 primary states, 4 exception states, and 3 human gates'

    # 2. Clean SDD git-backed fixture (EARS, MoSCoW, structured N/A, Gherkin pos/neg/edge, traceability, ASM verify_by)
    $cleanProj = Join-Path $fixtureRoot 'clean-proj'
    foreach ($d in @($cleanProj, (Join-Path $cleanProj 'spec/acceptance'), (Join-Path $cleanProj 'plan'), (Join-Path $cleanProj 'intake'), (Join-Path $cleanProj 'tests'))) {
        [void][IO.Directory]::CreateDirectory($d)
    }
    $null = Invoke-SpecTestGit -Dir $cleanProj -Args @('init', '--initial-branch=main') -EmptyCfg $emptyCfg
    $null = Invoke-SpecTestGit -Dir $cleanProj -Args @('config', 'user.name', 'g0ldenc0de2027') -EmptyCfg $emptyCfg
    $null = Invoke-SpecTestGit -Dir $cleanProj -Args @('config', 'user.email', ('351911852+g0ldenc0de2027@' + 'users.noreply.github.com')) -EmptyCfg $emptyCfg

    $cleanSpec = @(
        '# Product Specification',
        '',
        '### FR-001 — Token Verification',
        '- **Priority:** P0',
        '- **Description:** Когда пользователь отправляет запрос с токеном, система ДОЛЖНА проверить подпись за < 200 мс.',
        '- **Acceptance:** Given valid signature When GET /me Then 200 OK',
        '- **Owner:** owner',
        '- **Source:** interview#1',
        '- **Evidence:** N/A (reason: initial baseline commit, EV populated in traceability)',
        '',
        '### NFR-001 — Response Latency',
        '- **Priority:** Should',
        '- **Description:** Система должна отвечать на API запросы с p95 < 150 мс.',
        '- **Acceptance:** k6 p95 <= 150 ms',
        '- **Owner:** owner',
        '- **Source:** nfr-checklist'
    ) -join "`n"
    [IO.File]::WriteAllText((Join-Path $cleanProj 'spec/spec.md'), "$cleanSpec`n", $utf8)

    $cleanFeature = @(
        '@FR-001',
        'Feature: Token Verification',
        '  Scenario: Valid token succeeds',
        '    Given a valid signed token',
        '    When client calls GET /me',
        '    Then server returns HTTP 200',
        '  @negative',
        '  Scenario: Expired token denied',
        '    Given an expired token',
        '    When client calls GET /me',
        '    Then server returns HTTP 401',
        '  @edge',
        '  Scenario: Concurrent burst within timeout limit',
        '    Given 100 parallel requests',
        '    Then p95 latency stays below 200 ms'
    ) -join "`n"
    [IO.File]::WriteAllText((Join-Path $cleanProj 'spec/acceptance/fr-001.feature'), "$cleanFeature`n", $utf8)
    [IO.File]::WriteAllText((Join-Path $cleanProj 'intake/assumptions.md'), "### ASM-001`n- description: IdP supports RS256 JWKS.`n- owner: owner`n- verify_by: 2026-12-20 (before G4)`n", $utf8)
    [IO.File]::WriteAllText((Join-Path $cleanProj 'tests/auth.ps1'), "# covers FR-001 and NFR-001`n", $utf8)
    [IO.File]::WriteAllText((Join-Path $cleanProj 'plan/lifecycle-state.json'), '{"currentState":"SCOPE_BASELINE","riskProfile":"Full","humanOverrides":[{"id":"OVR-1","gate":"G4","reason":"Emergency scope lock","approvedBy":"owner","reviewBy":"2026-12-30"}]}' + "`n", $utf8)
    [IO.File]::WriteAllText((Join-Path $cleanProj 'plan/traceability.csv'), "req_id,test_id,ev_id,ev_sha,ev_status,status`nFR-001,tests/auth.ps1,EV-001,,PASS,done`nNFR-001,tests/auth.ps1,EV-002,,PASS,done`n", $utf8)

    $null = Invoke-SpecTestGit -Dir $cleanProj -Args @('add', '.') -EmptyCfg $emptyCfg
    $null = Invoke-SpecTestGit -Dir $cleanProj -Args @('commit', '-m', 'seed clean spec') -EmptyCfg $emptyCfg
    $headSha = Invoke-SpecTestGit -Dir $cleanProj -Args @('rev-parse', 'HEAD') -EmptyCfg $emptyCfg

    # Stamp exact ev_sha == HEAD and commit traceability update
    [IO.File]::WriteAllText((Join-Path $cleanProj 'plan/traceability.csv'), "req_id,test_id,ev_id,ev_sha,ev_status,status`nFR-001,tests/auth.ps1,EV-001,$headSha,PASS,done`nNFR-001,tests/auth.ps1,EV-002,$headSha,PASS,done`n", $utf8)
    $null = Invoke-SpecTestGit -Dir $cleanProj -Args @('add', 'plan/traceability.csv') -EmptyCfg $emptyCfg
    $null = Invoke-SpecTestGit -Dir $cleanProj -Args @('commit', '-m', 'stamp ev_sha') -EmptyCfg $emptyCfg
    $head2 = Invoke-SpecTestGit -Dir $cleanProj -Args @('rev-parse', 'HEAD') -EmptyCfg $emptyCfg
    [IO.File]::WriteAllText((Join-Path $cleanProj 'plan/traceability.csv'), "req_id,test_id,ev_id,ev_sha,ev_status,status`nFR-001,tests/auth.ps1,EV-001,$head2,PASS,done`nNFR-001,tests/auth.ps1,EV-002,$head2,PASS,done`n", $utf8)
    $null = Invoke-SpecTestGit -Dir $cleanProj -Args @('add', 'plan/traceability.csv') -EmptyCfg $emptyCfg
    $null = Invoke-SpecTestGit -Dir $cleanProj -Args @('commit', '-m', 'exact head stamp') -EmptyCfg $emptyCfg
    $exactSha = Invoke-SpecTestGit -Dir $cleanProj -Args @('rev-parse', 'HEAD') -EmptyCfg $emptyCfg
    # Supply exact HEAD evidence without creating a self-referential commit.
    [IO.File]::WriteAllText((Join-Path $cleanProj 'plan/traceability.csv'), "req_id,test_id,ev_id,ev_sha,ev_status,status`nFR-001,tests/auth.ps1,EV-001,$exactSha,PASS,done`nNFR-001,tests/auth.ps1,EV-002,$exactSha,PASS,done`n", $utf8)

    $lintClean = Invoke-DfSpecLint -ProjectRoot $cleanProj -RiskProfile 'Full' -Strict
    Assert-SpecThat ($lintClean.status -ceq 'pass' -and $lintClean.errorCount -eq 0 -and $lintClean.warningCount -eq 0 -and $lintClean.requirementCount -eq 2 -and $lintClean.p0Count -eq 1 -and $lintClean.assumptionCount -eq 1) 'Clean Full-profile spec passes Invoke-DfSpecLint -Strict cleanly'

    $convClean = Invoke-DfSpecConverge -ProjectRoot $cleanProj
    Assert-SpecThat ($convClean.status -ceq 'pass' -and $convClean.implemented -eq 2 -and $convClean.stale -eq 0 -and $convClean.missing -eq 0) 'Invoke-DfSpecConverge reports 2 implemented and pass when ev_sha matches HEAD'

    $traceFile = Join-Path $cleanProj 'plan/traceability.csv'
    $validTrace = [IO.File]::ReadAllText($traceFile)
    try {
        [IO.File]::WriteAllText($traceFile, $validTrace.Replace('tests/auth.ps1', 'tests/missing.ps1'), $utf8)
        $missingTest = Invoke-DfSpecConverge -ProjectRoot $cleanProj
        Assert-SpecThat ($missingTest.status -ceq 'fail' -and $missingTest.implemented -eq 0 -and $missingTest.verifiedEvidenceReports -eq 0) 'SpecConverge rejects nonexistent test files despite PASS evidence'
        [IO.File]::WriteAllText((Join-Path $cleanProj 'tests/empty.ps1'), ' ', $utf8)
        [IO.File]::WriteAllText($traceFile, $validTrace.Replace('tests/auth.ps1', 'tests/empty.ps1'), $utf8)
        $emptyTest = Invoke-DfSpecConverge -ProjectRoot $cleanProj
        Assert-SpecThat ($emptyTest.status -ceq 'fail' -and $emptyTest.implemented -eq 0 -and $emptyTest.verifiedEvidenceReports -eq 0) 'SpecConverge rejects empty test files'

        [IO.File]::WriteAllText($traceFile, $validTrace.Replace("EV-001,$exactSha", 'PENDING,NOT_RUN'), $utf8)
        $pending = Invoke-DfSpecConverge -ProjectRoot $cleanProj -Strict
        Assert-SpecThat ($pending.status -ceq 'fail' -and $pending.items[0].evidenceIssue -ceq 'EVIDENCE_PENDING') 'SpecConverge rejects pending evidence with an explicit diagnostic'

        [IO.File]::WriteAllText($traceFile, $validTrace.Replace(",$exactSha,PASS,done", ',,PASS,done'), $utf8)
        $blankSha = Invoke-DfSpecConverge -ProjectRoot $cleanProj
        Assert-SpecThat (
            $blankSha.status -cne 'pass' -and $blankSha.implemented -eq 0 -and
            @($blankSha.items | Where-Object evidenceIssue -CEQ 'EVIDENCE_PENDING').Count -eq 2
        ) 'SpecConverge rejects scaffold rows claiming PASS with an empty evidence SHA'
    } finally {
        [IO.File]::WriteAllText($traceFile, $validTrace, $utf8)
    }

    # 2b. T-228: Committing plan/traceability.csv with prior ev_sha (when only traceability changed) must remain implemented without false STALE;
    #     changing a non-spec source file after ev_sha triggers EV_SHA_DRIFT
    [IO.File]::WriteAllText((Join-Path $cleanProj 'plan/traceability.csv'), "req_id,test_id,ev_id,ev_sha,ev_status,status`nFR-001,tests/auth.ps1,EV-001,$exactSha,PASS,done`nNFR-001,tests/auth.ps1,EV-002,$exactSha,PASS,done`n", $utf8)
    $null = Invoke-SpecTestGit -Dir $cleanProj -Args @('add', 'plan/traceability.csv') -EmptyCfg $emptyCfg
    $null = Invoke-SpecTestGit -Dir $cleanProj -Args @('commit', '-m', 'record committed ev_sha without spec changes') -EmptyCfg $emptyCfg
    $convCommittedTrace = Invoke-DfSpecConverge -ProjectRoot $cleanProj
    Assert-SpecThat ($convCommittedTrace.status -ceq 'pass' -and $convCommittedTrace.implemented -eq 2 -and $convCommittedTrace.stale -eq 0) 'Invoke-DfSpecConverge ignores traceability-only diff after ev_sha without false STALE'

    [IO.File]::WriteAllText((Join-Path $cleanProj 'tests/auth.ps1'), "# covers FR-001 and NFR-001 (drifted edit)`n", $utf8)
    $null = Invoke-SpecTestGit -Dir $cleanProj -Args @('add', 'tests/auth.ps1') -EmptyCfg $emptyCfg
    $null = Invoke-SpecTestGit -Dir $cleanProj -Args @('commit', '-m', 'modify non-spec test after ev_sha') -EmptyCfg $emptyCfg
    $convDrift = Invoke-DfSpecConverge -ProjectRoot $cleanProj
    $fr1Drift = @($convDrift.items | Where-Object { $_.reqId -ceq 'FR-001' }) | Select-Object -First 1
    Assert-SpecThat ($convDrift.status -ceq 'fail' -and $fr1Drift.state -ceq 'stale' -and $fr1Drift.staleReason -ceq 'EV_SHA_DRIFT') 'Invoke-DfSpecConverge detects EV_SHA_DRIFT when non-spec file changes after ev_sha'

    # 3. Modify spec.md in a new commit -> old ev_sha automatically becomes STALE
    [IO.File]::WriteAllText((Join-Path $cleanProj 'spec/spec.md'), "$cleanSpec`n`n### FR-002 — Audit Log`n- **Priority:** P0`n- **Description:** Когда меняется доступ, система ДОЛЖНА писать запись в аудит (<= 50 мс).`n- **Acceptance:** Audit record persisted`n- **Owner:** owner`n- **Source:** cr-1`n", $utf8)
    $null = Invoke-SpecTestGit -Dir $cleanProj -Args @('add', 'spec/spec.md') -EmptyCfg $emptyCfg
    $null = Invoke-SpecTestGit -Dir $cleanProj -Args @('commit', '-m', 'modify spec and add FR-002') -EmptyCfg $emptyCfg

    $convStale = Invoke-DfSpecConverge -ProjectRoot $cleanProj
    $fr1Item = @($convStale.items | Where-Object { $_.reqId -ceq 'FR-001' }) | Select-Object -First 1
    $fr2Item = @($convStale.items | Where-Object { $_.reqId -ceq 'FR-002' }) | Select-Object -First 1
    Assert-SpecThat ($convStale.status -ceq 'fail' -and $fr1Item.state -ceq 'stale' -and $fr1Item.staleReason -ceq 'SPEC_CHANGED_SINCE_EV' -and $fr2Item.state -ceq 'missing') 'Invoke-DfSpecConverge marks FR-001 stale (SPEC_CHANGED_SINCE_EV) and FR-002 missing'

    # 4. Smells warn normally and fail under -Strict; quantified passes
    $badProj = Join-Path $fixtureRoot 'bad-proj'
    foreach ($d in @($badProj, (Join-Path $badProj 'spec/acceptance'), (Join-Path $badProj 'plan'), (Join-Path $badProj 'intake'))) {
        [void][IO.Directory]::CreateDirectory($d)
    }
    $smellSpec = @(
        '### FR-010 — Search',
        '- **Priority:** P1',
        '- **Description:** Поиск должен работать быстро и интуитивно.',
        '- **Acceptance:** Пользователь находит запись.',
        '- **Owner:** dev',
        '- **Source:** brief'
    ) -join "`n"
    [IO.File]::WriteAllText((Join-Path $badProj 'spec/spec.md'), "$smellSpec`n", $utf8)
    [IO.File]::WriteAllText((Join-Path $badProj 'plan/traceability.csv'), "req_id,test_id,ev_id,ev_sha,ev_status,status`nFR-010,tests/search.ps1,EV-010,,PASS,done`n", $utf8)
    $smellWarn = Invoke-DfSpecLint -ProjectRoot $badProj -RiskProfile 'Lite'
    $smellStrict = Invoke-DfSpecLint -ProjectRoot $badProj -RiskProfile 'Lite' -Strict
    Assert-SpecThat ($smellWarn.status -ceq 'warn' -and @($smellWarn.findings | Where-Object { $_.code -ceq 'SPEC_REQUIREMENT_SMELL' }).Count -ge 1 -and $smellStrict.status -ceq 'fail') 'Requirement smells emit WARN normally and ERROR under -Strict'

    # 5. MoSCoW+RFC2119 conflict, bare N/A, duplicate ID, missing @ID Gherkin, ASM missing verify_by, traceability errors
    $evilSpec = @(
        "### FR-001 — Forbidden Conflict",
        "- **Priority:** Won't",
        "- **Description:** Система ДОЛЖНА отправлять SMS при каждом клике.",
        "- **Acceptance:** N/A",
        "- **Owner:** dev",
        "- **Source:** N/A",
        "",
        "### FR-001 — Duplicate ID",
        "- **Priority:** P0",
        "- **Description:** Просто сделать форму.",
        "- **Acceptance:** Форма открывается",
        "- **Owner:** dev",
        "- **Source:** call#2",
        "",
        "### FR-002 — Missing Gherkin and CSV Test",
        "- **Priority:** P0",
        "- **Description:** Форма регистрации",
        "- **Acceptance:** Пользователь создан",
        "- **Owner:** owner",
        "- **Source:** call#2"
    ) -join "`n"
    [IO.File]::WriteAllText((Join-Path $badProj 'spec/spec.md'), "$evilSpec`n", $utf8)
    [IO.File]::WriteAllText((Join-Path $badProj 'spec/acceptance/only-one.feature'), "Feature: Single`n  Scenario: S1`n    Given x`n  Scenario: S2`n    Given y`n  Scenario: S3`n    Given z`n", $utf8)
    [IO.File]::WriteAllText((Join-Path $badProj 'plan/traceability.csv'), "req_id,test_id`nFR-099,tests/ghost.ps1`nFR-001,`nFR-001,tests/dup.ps1`n", $utf8)
    [IO.File]::WriteAllText((Join-Path $badProj 'intake/assumptions.md'), "### ASM-009`n- owner: owner`n- note: no verify date yet`n", $utf8)

    $evilRes = Invoke-DfSpecLint -ProjectRoot $badProj -RiskProfile 'Standard'
    $evilCodes = @($evilRes.findings | ForEach-Object { $_.code })
    Assert-SpecThat (
        $evilRes.status -ceq 'fail' -and
        ($evilCodes -ccontains 'SPEC_MOSCOW_RFC2119_CONFLICT') -and
        ($evilCodes -ccontains 'SPEC_UNSTRUCTURED_NA') -and
        ($evilCodes -ccontains 'SPEC_DUPLICATE_REQ_ID') -and
        ($evilCodes -ccontains 'SPEC_P0_MISSING_GHERKIN') -and
        ($evilCodes -ccontains 'SPEC_LOW_NEGATIVE_COVERAGE') -and
        ($evilCodes -ccontains 'SPEC_ASM_MISSING_VERIFY_BY') -and
        ($evilCodes -ccontains 'TRACE_UNKNOWN_REQ_ID') -and
        ($evilCodes -ccontains 'TRACE_DUPLICATE_REQ_ID') -and
        ($evilCodes -ccontains 'TRACE_P0_MISSING') -and
        ($evilCodes -ccontains 'TRACE_P0_NO_TEST')
    ) 'Invoke-DfSpecLint catches MoSCoW/RFC2119 conflict, bare N/A, duplicate ID, missing Gherkin/negative, ASM verify_by, and CSV errors'

    # 6. Lifecycle status checks (valid transition + human gate + incomplete override + denied transition)
    $lcValid = Get-DfLifecycleStatus -ProjectRoot $cleanProj -TargetState 'SPEC_READY'
    Assert-SpecThat ($lcValid.status -ceq 'fail' -and $lcValid.transitionEligible -eq $true -and $lcValid.authorized -eq $false -and $lcValid.requiredHumanGate -ceq 'G4' -and $lcValid.humanOverridesCount -eq 1) 'Lifecycle separates graph eligibility from unsigned G4 authorization'

    $lcDenied = Get-DfLifecycleStatus -ProjectRoot $cleanProj -TargetState 'RELEASED'
    Assert-SpecThat ($lcDenied.status -ceq 'fail' -and $lcDenied.transitionAllowed -eq $false -and ($lcDenied.errors -ccontains 'LIFECYCLE_TRANSITION_DENIED')) 'Get-DfLifecycleStatus blocks invalid state transition'

    [IO.File]::WriteAllText((Join-Path $badProj 'plan/lifecycle-state.json'), '{"currentState":"VERIFIED","riskProfile":"Standard","humanOverrides":[{"id":"OVR-2","gate":"Merge","reason":"missing fields"}]}' + "`n", $utf8)
    $lcBadOvr = Get-DfLifecycleStatus -ProjectRoot $badProj
    Assert-SpecThat ($lcBadOvr.status -ceq 'fail' -and ($lcBadOvr.errors -ccontains 'LIFECYCLE_OVERRIDE_INCOMPLETE')) 'Get-DfLifecycleStatus rejects incomplete humanOverrides entry'

    # 7. Path traversal protection fails closed
    $travBlocked = $false
    try { $null = Invoke-DfSpecLint -ProjectRoot $badProj -SpecPath '../../outside.md' } catch { $travBlocked = ($_.Exception.Message -ceq 'SPEC_PATH_OUTSIDE_ROOT') }
    Assert-SpecThat $travBlocked 'Invoke-DfSpecLint blocks path traversal outside ProjectRoot'

    # 8. CLI end-to-end tests: df gate -Spec / -SpecConverge / -Lifecycle
    $cliPass = Invoke-SpecDf -Arguments @('gate', '-Lifecycle', '-ProjectRoot', $cleanProj, '-TargetState', 'SPEC_READY', '-Json')
    $cliFailSpec = Invoke-SpecDf -Arguments @('gate', '-Spec', '-ProjectRoot', $badProj, '-Json')
    $cliFailConv = Invoke-SpecDf -Arguments @('gate', '-SpecConverge', '-ProjectRoot', $cleanProj, '-Json')
    Assert-SpecThat (
        $cliPass.ExitCode -ne 0 -and $cliPass.StdErr.Contains('DF_LIFECYCLE_CHECK_FAILED') -and
        ($cliPass.StdOut | ConvertFrom-Json).requiredHumanGate -ceq 'G4' -and
        $cliFailSpec.ExitCode -ne 0 -and $cliFailSpec.StdErr.Contains('DF_SPEC_LINT_FAILED') -and ($cliFailSpec.StdOut | ConvertFrom-Json).status -ceq 'fail' -and
        $cliFailConv.ExitCode -ne 0 -and $cliFailConv.StdErr.Contains('DF_SPEC_CONVERGE_FAILED') -and ($cliFailConv.StdOut | ConvertFrom-Json).status -ceq 'fail'
    ) 'df gate -Lifecycle / -Spec / -SpecConverge CLI modes return JSON and fail closed on violations'

    $stateFile = Join-Path $cleanProj 'plan/lifecycle-state.json'
    $originalState = [IO.File]::ReadAllText($stateFile)
    $approvalKey = [Security.Cryptography.ECDsa]::Create([Security.Cryptography.ECCurve+NamedCurves]::nistP256)
    try {
        $trustedKeys = @{ owner = $approvalKey.ExportSubjectPublicKeyInfoPem() }
        $approvalHead = Invoke-SpecTestGit -Dir $cleanProj -Args @('rev-parse', 'HEAD') -EmptyCfg $emptyCfg
        $decision = [ordered]@{
            id = 'OVR-247'
            gate = 'G4'
            reason = 'Accept the reviewed specification'
            approvedBy = 'fixture-owner'
            role = 'owner'
            fromState = 'SCOPE_BASELINE'
            targetState = 'SPEC_READY'
            commitSha = $approvalHead
            expiresAt = [DateTimeOffset]::UtcNow.AddHours(1).ToString('o')
        }
        $cliTrustedKeysPath = Join-Path $fixtureRoot 'trusted-lifecycle-keys.json'
        [IO.File]::WriteAllText($cliTrustedKeysPath, ($trustedKeys | ConvertTo-Json -Depth 4), $utf8)
        foreach ($case in @('valid', 'tampered', 'expired', 'other-commit', 'untrusted-role')) {
            $payload = [ordered]@{} + $decision
            switch ($case) {
                'expired' { $payload.expiresAt = [DateTimeOffset]::UtcNow.AddHours(-1).ToString('o') }
                'other-commit' { $payload.commitSha = '0' * 40 }
                'untrusted-role' { $payload.role = 'reviewer' }
            }
            $bytes = $utf8.GetBytes(($payload | ConvertTo-Json -Compress))
            $payload.signatureBase64 = [Convert]::ToBase64String($approvalKey.SignData($bytes, [Security.Cryptography.HashAlgorithmName]::SHA256))
            if ($case -eq 'tampered') { $payload.reason = 'Changed after signing' }
            $state = @{ currentState = 'SCOPE_BASELINE'; riskProfile = 'Full'; humanOverrides = @($payload) }
            [IO.File]::WriteAllText($stateFile, ($state | ConvertTo-Json -Depth 5), $utf8)
            $approval = Get-DfLifecycleStatus -ProjectRoot $cleanProj -TargetState 'SPEC_READY' -TrustedApprovalKeys $trustedKeys
            Assert-SpecThat ($approval.transitionEligible -and $approval.authorized -eq ($case -eq 'valid')) "Lifecycle validates signed G4 decisions ($case)"
            if ($case -eq 'valid') {
                $cliLc = Invoke-SpecDf -Arguments @('gate', '-Lifecycle', '-ProjectRoot', $cleanProj, '-TargetState', 'SPEC_READY', '-TrustedApprovalKeysPath', $cliTrustedKeysPath, '-Json')
                Assert-SpecThat ($cliLc.ExitCode -eq 0 -and ($cliLc.StdOut | ConvertFrom-Json).authorized -eq $true) 'df gate -Lifecycle forwards TrustedApprovalKeysPath cleanly'
            }
        }
    } finally {
        $approvalKey.Dispose()
        [IO.File]::WriteAllText($stateFile, $originalState, $utf8)
    }

    # 9. T-230 Intake audit, OpenAPI Contract audit, and Gherkin test scaffolder
    $intakeClean = Join-Path $fixtureRoot 'intake-clean'
    foreach ($sub in @('intake', 'spec/acceptance', 'contracts')) {
        [void][IO.Directory]::CreateDirectory((Join-Path $intakeClean $sub))
    }
    [IO.File]::WriteAllText((Join-Path $intakeClean 'intake/protocol.md'), "# Protocol`n| # | Факт (цитата) | Интерпретация | Догадка (`ASM-`) |`n|---|---|---|---|`n| 1 | ""Need login (00:12)"" | Token endpoint | ASM-001 |`n`n- [x] B01 Goals`n- [ ] B02 Scenarios`n", $utf8)
    [IO.File]::WriteAllText((Join-Path $intakeClean 'intake/questions.md'), "# Questions`n| ID | Category | Question | Severity | Owner | Status | Answer |`n|---|---|---|---|---|---|---|`n| Q-001 | B01 | Scope ok? | NORMAL | owner | RESOLVED | Yes |`n", $utf8)
    [IO.File]::WriteAllText((Join-Path $intakeClean 'intake/assumptions.md'), "### ASM-001`n- owner: owner`n- verify_by: 2026-12-20`n", $utf8)
    [IO.File]::WriteAllText((Join-Path $intakeClean 'spec/glossary.md'), "# Glossary`n| Term | Definition | Owner |`n|---|---|---|`n| Token | Signed auth payload | owner |`n", $utf8)

    $inNoStrictFail = Invoke-DfIntakeAudit -ProjectRoot $intakeClean -RiskProfile 'Full'
    $inStrictFail = Invoke-DfIntakeAudit -ProjectRoot $intakeClean -RiskProfile 'Full' -Strict
    Assert-SpecThat ($inNoStrictFail.status -ceq 'fail' -and $inNoStrictFail.protocolFactsCount -eq 1 -and $inNoStrictFail.trapGalleryTotal -eq 2 -and $inNoStrictFail.trapGalleryChecked -eq 1 -and $inStrictFail.status -ceq 'fail') 'Invoke-DfIntakeAudit fails on missing mandatory traps even without -Strict (C03 ERROR)'

    [IO.File]::WriteAllText((Join-Path $intakeClean 'intake/questions.md'), "# Questions`n| ID | Category | Question | Severity | Owner | Status | Answer |`n|---|---|---|---|---|---|---|`n| Q-002 | B06 | Auth method? | BLOCKER | owner | OPEN | TBD |`n", $utf8)
    $inBlocker = Invoke-DfIntakeAudit -ProjectRoot $intakeClean -RiskProfile 'Standard'
    Assert-SpecThat ($inBlocker.status -ceq 'fail' -and $inBlocker.openBlockers -eq 1 -and (@($inBlocker.findings | ForEach-Object code) -ccontains 'INTAKE_OPEN_BLOCKER')) 'Invoke-DfIntakeAudit fails on unresolved BLOCKER discovery question'

    $goodApi = @(
        'openapi: 3.1.0',
        'info:',
        '  title: Sample API',
        '  version: 1.0.0',
        'paths:',
        '  /orders:',
        '    get:',
        '      responses:',
        "        '200':",
        '          description: OK',
        "        'default':",
        '          description: Error',
        '          content:',
        '            application/problem+json:',
        '              schema:',
        "                `$ref: '#/components/schemas/ProblemDetails'",
        'components:',
        '  schemas:',
        '    ProblemDetails:',
        '      type: object',
        '      properties:',
        '        type: { type: string }',
        '        title: { type: string }',
        '        status: { type: integer }'
    ) -join "`n"
    [IO.File]::WriteAllText((Join-Path $intakeClean 'contracts/openapi.yaml'), "$goodApi`n", $utf8)
    $ctPass = Invoke-DfContractAudit -ProjectRoot $intakeClean -Strict
    Assert-SpecThat ($ctPass.status -ceq 'pass' -and $ctPass.pathCount -eq 1 -and $ctPass.operationCount -eq 1 -and $ctPass.hasRfc9457) 'Invoke-DfContractAudit passes valid OpenAPI 3.1 + RFC 9457 contract under -Strict'

    $badApi = $goodApi -replace '#/components/schemas/ProblemDetails', '#/components/schemas/MissingModel'
    [IO.File]::WriteAllText((Join-Path $intakeClean 'contracts/openapi.yaml'), "$badApi`n", $utf8)
    $ctBad = Invoke-DfContractAudit -ProjectRoot $intakeClean -Strict
    Assert-SpecThat ($ctBad.status -ceq 'fail' -and ($ctBad.brokenRefs -ccontains '#/components/schemas/MissingModel')) 'Invoke-DfContractAudit catches unresolved internal $ref'

    $flowApi = @(
        'openapi: 3.1.0'
        'info: {title: Sample API, version: 1.0.0}'
        'paths:'
        '    /orders:'
        '        get:'
        '            responses:'
        '                default: {$ref: ''#/components/responses/Problem''}'
        'components:'
        '    responses:'
        '        Problem:'
        '            description: Error'
        '            content: {application/problem+json: {schema: {$ref: ''#/components/schemas/ProblemDetails''}}}'
        '    schemas:'
        '        ProblemDetails: {type: object, properties: {type: {type: string}, title: {type: string}, status: {type: integer}}}'
    ) -join "`n"
    [IO.File]::WriteAllText((Join-Path $intakeClean 'contracts/openapi.yaml'), $flowApi, $utf8)
    $ctFlow = Invoke-DfContractAudit -ProjectRoot $intakeClean -Strict
    Assert-SpecThat ($ctFlow.status -ceq 'pass' -and $ctFlow.operationCount -eq 1 -and $ctFlow.refCount -eq 2 -and $ctFlow.hasRfc9457) 'Contract audit reads four-space blocks, flow mappings and response references'
    [IO.File]::WriteAllText((Join-Path $intakeClean 'contracts/openapi.yaml'), $flowApi.Replace('/ProblemDetails''', '/ProblemDetails/properties/unknown'''), $utf8)
    $ctNested = Invoke-DfContractAudit -ProjectRoot $intakeClean -Strict
    Assert-SpecThat ($ctNested.status -ceq 'fail' -and $ctNested.brokenRefs -ccontains '#/components/schemas/ProblemDetails/properties/unknown') 'Contract audit resolves the complete nested JSON pointer'

    $ctTrav = $false
    try { $null = Invoke-DfContractAudit -ProjectRoot $intakeClean -ContractPath '../../escape.yaml' } catch { $ctTrav = ($_.Exception.Message -ceq 'SPEC_PATH_OUTSIDE_ROOT') }
    Assert-SpecThat $ctTrav 'Invoke-DfContractAudit blocks traversal outside ProjectRoot'

    [IO.File]::WriteAllText((Join-Path $intakeClean 'contracts/openapi.yaml'), "$goodApi`n", $utf8)
    [IO.File]::WriteAllText((Join-Path $intakeClean 'spec/acceptance/orders.feature'), "@FR-001`nFeature: Order Intake`n  Scenario: Create order cleanly`n    Given client sends valid order`n    When POST /orders runs`n    Then returns 201 Created`n  @negative`n  Scenario: Reject empty payload`n    Given payload is empty`n    Then returns RFC 9457 400`n", $utf8)

    $scDry = New-DfGherkinTestScaffold -ProjectRoot $intakeClean -Stack 'ts-web' -DryRun
    Assert-SpecThat ($scDry.status -ceq 'dry_run' -and $scDry.scenarioCount -eq 2 -and $scDry.preview.Count -eq 1 -and -not (Test-Path -LiteralPath (Join-Path $intakeClean 'tests/acceptance'))) 'New-DfGherkinTestScaffold -DryRun previews without disk writes'

    foreach ($st in @('ts-web', 'go-service', 'py-api')) {
        $scW = New-DfGherkinTestScaffold -ProjectRoot $intakeClean -Stack $st
        Assert-SpecThat ($scW.status -ceq 'created' -and $scW.files[0].written -eq $true) "New-DfGherkinTestScaffold writes $st acceptance skeleton"
    }
    $scNoOver = New-DfGherkinTestScaffold -ProjectRoot $intakeClean -Stack 'ts-web'
    Assert-SpecThat ($scNoOver.files[0].skippedExisting -eq $true -and $scNoOver.files[0].written -eq $false) 'New-DfGherkinTestScaffold preserves existing test files unless -Force'

    $oracleOnScaffold = Invoke-DfTestOracleAudit -ProjectRoot $intakeClean -TargetPaths @('tests/acceptance') -Strict
    Assert-SpecThat ($oracleOnScaffold.status -ceq 'pass' -and $oracleOnScaffold.scannedFiles -eq 3 -and $oracleOnScaffold.errorCount -eq 0 -and $oracleOnScaffold.warningCount -eq 0) 'Scaffolded Gherkin tests pass Invoke-DfTestOracleAudit -Strict cleanly'

    $cliIntakeFail = Invoke-SpecDf -Arguments @('gate', '-Intake', '-ProjectRoot', $intakeClean, '-Json')
    $cliContractPass = Invoke-SpecDf -Arguments @('gate', '-Contract', '-Strict', '-ProjectRoot', $intakeClean, '-Json')
    $cliScaffoldDry = Invoke-SpecDf -Arguments @('spec', 'scaffold-tests', '-Stack', 'go-service', '-DryRun', '-ProjectRoot', $intakeClean, '-Json')
    Assert-SpecThat (
        $cliIntakeFail.ExitCode -ne 0 -and $cliIntakeFail.StdErr.Contains('DF_INTAKE_AUDIT_FAILED') -and
        $cliContractPass.ExitCode -eq 0 -and ($cliContractPass.StdOut | ConvertFrom-Json).status -ceq 'pass' -and
        $cliScaffoldDry.ExitCode -eq 0 -and ($cliScaffoldDry.StdOut | ConvertFrom-Json).status -ceq 'dry_run'
    ) 'CLI df gate -Intake, df gate -Contract, and df spec scaffold-tests execute and fail closed cleanly'

    # T-234: ADR-02 S2-AUTO breaker and Context Budget Manifest (orch.ctxpack.v1)
    $s2LiteClean = Test-DfS2AutoBreaker -RiskProfile 'Lite' -Tier 'C1' -SpecText 'Simple internal dashboard to filter build logs.' -OpenBlockers 0
    $s2LiteRisk = Test-DfS2AutoBreaker -RiskProfile 'Lite' -Tier 'C1' -SpecText 'Add Stripe payment webhook and OAuth login.' -OpenBlockers 0
    $s2Std = Test-DfS2AutoBreaker -RiskProfile 'Standard' -SpecText 'Simple internal dashboard.' -OpenBlockers 0
    Assert-SpecThat (
        $s2LiteClean.autoProceed -and $s2LiteClean.action -ceq 'AUTO_PROCEED' -and
        -not $s2LiteRisk.autoProceed -and $s2LiteRisk.action -ceq 'STOP_ASSUMPTION_CARD' -and ($s2LiteRisk.triggeredRiskFlags -ccontains 'payments') -and
        -not $s2Std.autoProceed -and $s2Std.action -ceq 'STOP_ASSUMPTION_CARD'
    ) 'Test-DfS2AutoBreaker enforces ADR-02 (auto-proceed only for clean Lite/C1 without risk triggers)'

    $intakePassObj = Invoke-DfIntakeAudit -ProjectRoot $intakeClean -RiskProfile 'Standard'
    Assert-SpecThat ($null -ne $intakePassObj.s2AutoBreaker -and -not $intakePassObj.s2AutoBreaker.autoProceed -and $intakePassObj.s2AutoBreaker.action -ceq 'STOP_ASSUMPTION_CARD') 'Invoke-DfIntakeAudit embeds s2AutoBreaker decision'

    $ctxItems = @(
        @{ path = 'rules/RULES.md'; category = 'rules'; tokens = 400 },
        @{ path = 'tasks/T-234.md'; category = 'task'; tokens = 300 },
        @{ path = 'spec/spec.md'; category = 'spec'; tokens = 250 },
        @{ path = 'docs/history.md'; category = 'history'; tokens = 500 }
    )
    $ctxTrimmed = New-DfContextBudgetManifest -ProjectRoot $intakeClean -BudgetTokens 1000 -TaskId 'T-234' -Items $ctxItems
    $ctxBlocked = New-DfContextBudgetManifest -ProjectRoot $intakeClean -BudgetTokens 500 -TaskId 'T-234' -Items $ctxItems
    Assert-SpecThat (
        $ctxTrimmed.schemaVersion -ceq 'orch.ctxpack.v1' -and
        $ctxTrimmed.status -ceq 'trimmed' -and
        $ctxTrimmed.droppedCount -eq 1 -and
        $ctxTrimmed.dropped[0].id -ceq 'docs/history.md' -and
        $ctxBlocked.status -ceq 'blocked' -and
        $ctxBlocked.blockedCode -ceq 'BLOCKED_CONTEXT' -and
        $ctxBlocked.overflowTokens -eq 200
    ) 'New-DfContextBudgetManifest logs dropped[] optional items and triggers BLOCKED_CONTEXT instead of dropping rules/task'

    $ctxOut = Join-Path $fixtureRoot 'ctxpack.json'
    $itemsJsonStr = ($ctxItems | ConvertTo-Json -Compress)
    $cliCtx = Invoke-SpecDf -Arguments @('spec', 'context-pack', '-ProjectRoot', $intakeClean, '-BudgetTokens', '1000', '-TaskId', 'T-234', '-ItemsJson', $itemsJsonStr, '-OutPath', $ctxOut, '-Json')
    $cliCtxObj = $cliCtx.StdOut | ConvertFrom-Json
    Assert-SpecThat ($cliCtx.ExitCode -eq 0 -and $cliCtxObj.status -ceq 'trimmed' -and (Test-Path -LiteralPath $ctxOut -PathType Leaf)) 'df spec context-pack CLI emits orch.ctxpack.v1 manifest cleanly'

    # T-257 V319-RELEASE-01: EV-ID report digest verification, Strict drift fail, and non-array servers validation
    $evProj = Join-Path $fixtureRoot 'ev-digest-proj'
    foreach ($sub in @('spec', 'plan', 'tests', 'evidence')) {
        [void][IO.Directory]::CreateDirectory((Join-Path $evProj $sub))
    }
    $evSpecMd = @(
        '# Spec',
        '',
        '### FR-001 — Auth',
        '- **Priority:** Must',
        '- **Description:** System SHALL authenticate users cleanly.',
        '',
        '### FR-002 — Metrics',
        '- **Priority:** Should',
        '- **Description:** System SHOULD emit metrics.'
    ) -join "`n"
    [IO.File]::WriteAllText((Join-Path $evProj 'spec/spec.md'), "$evSpecMd`n", $utf8)
    [IO.File]::WriteAllText((Join-Path $evProj 'tests/fr001.test.ps1'), "Assert-That `$true 'FR-001'`n", $utf8)
    $null = Invoke-SpecTestGit -Dir $evProj -Args @('init', '--initial-branch=main') -EmptyCfg $emptyCfg
    $null = Invoke-SpecTestGit -Dir $evProj -Args @('config', 'user.name', 'g0ldenc0de2027') -EmptyCfg $emptyCfg
    $null = Invoke-SpecTestGit -Dir $evProj -Args @('config', 'user.email', '351911852+g0ldenc0de2027@users.noreply.github.com') -EmptyCfg $emptyCfg
    $null = Invoke-SpecTestGit -Dir $evProj -Args @('add', 'spec/spec.md', 'tests/fr001.test.ps1') -EmptyCfg $emptyCfg
    $null = Invoke-SpecTestGit -Dir $evProj -Args @('commit', '-m', 'seed ev project') -EmptyCfg $emptyCfg
    $evHeadSha = Invoke-SpecTestGit -Dir $evProj -Args @('rev-parse', 'HEAD') -EmptyCfg $emptyCfg

    $repPath = Join-Path $evProj 'evidence/EV-001.json'
    $repContent = (@{ ev_id = 'EV-001'; req_id = 'FR-001'; test_id = 'tests/fr001.test.ps1'; status = 'PASS'; commit_sha = $evHeadSha } | ConvertTo-Json -Compress) + "`n"
    [IO.File]::WriteAllText($repPath, $repContent, $utf8)
    $repDigest = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([IO.File]::ReadAllBytes($repPath))).ToLowerInvariant()
    [IO.File]::WriteAllText((Join-Path $evProj 'plan/traceability.csv'), "req_id,test_id,ev_id,ev_sha,ev_status,ev_digest,status`nFR-001,tests/fr001.test.ps1,EV-001,$evHeadSha,PASS,$repDigest,done`n", $utf8)

    $evDrift = Invoke-DfSpecConverge -ProjectRoot $evProj -RequireEvidenceReports
    $evStrictCli = Invoke-SpecDf -Arguments @('gate', '-SpecConverge', '-ProjectRoot', $evProj, '-RequireEvidenceReports', '-Strict', '-Json')
    Assert-SpecThat ($evDrift.verifiedEvidenceReports -eq 1 -and $evDrift.status -ceq 'drift' -and $evStrictCli.ExitCode -ne 0 -and ($evStrictCli.StdOut | ConvertFrom-Json).status -ceq 'fail') 'SpecConverge verifies EV-ID report digest and fails CLI under -Strict when Should requirement drifts'

    [IO.File]::WriteAllText($repPath, '{"ev_id":"EV-001","req_id":"FR-001","test_id":"tests/fr001.test.ps1","status":"PASS"}' + "`n", $utf8)
    $evTamper = Invoke-DfSpecConverge -ProjectRoot $evProj -RequireEvidenceReports -Strict
    Assert-SpecThat ($evTamper.status -ceq 'fail' -and $evTamper.items[0].evidenceIssue -ceq 'EVIDENCE_REPORT_DIGEST_MISMATCH') 'SpecConverge fails closed on EV-ID report SHA-256 mismatch'

    # G03: Uncommitted test edit without HEAD change triggers TEST_MODIFIED_UNCOMMITTED; RequireEvidenceReports enforces commit_sha and test_sha256
    $testShaBefore = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([IO.File]::ReadAllBytes((Join-Path $evProj 'tests/fr001.test.ps1')))).ToLowerInvariant()
    $badTestShaRep = (@{ ev_id = 'EV-001'; req_id = 'FR-001'; test_id = 'tests/fr001.test.ps1'; status = 'PASS'; commit_sha = $evHeadSha; test_sha256 = ('0' * 64) } | ConvertTo-Json -Compress) + "`n"
    [IO.File]::WriteAllText($repPath, $badTestShaRep, $utf8)
    $badTestDigest = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([IO.File]::ReadAllBytes($repPath))).ToLowerInvariant()
    [IO.File]::WriteAllText((Join-Path $evProj 'plan/traceability.csv'), "req_id,test_id,ev_id,ev_sha,ev_status,ev_digest,status`nFR-001,tests/fr001.test.ps1,EV-001,$evHeadSha,PASS,$badTestDigest,done`n", $utf8)
    $g03TestSha = Invoke-DfSpecConverge -ProjectRoot $evProj -RequireEvidenceReports -Strict
    Assert-SpecThat ($g03TestSha.status -ceq 'fail' -and $g03TestSha.items[0].evidenceIssue -ceq 'EVIDENCE_TEST_HASH_MISMATCH') 'G03: SpecConverge detects test_sha256 mismatch in EV-ID report'

    $goodTestShaRep = (@{ ev_id = 'EV-001'; req_id = 'FR-001'; test_id = 'tests/fr001.test.ps1'; status = 'PASS'; commit_sha = $evHeadSha; test_sha256 = $testShaBefore } | ConvertTo-Json -Compress) + "`n"
    [IO.File]::WriteAllText($repPath, $goodTestShaRep, $utf8)
    $goodTestDigest = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([IO.File]::ReadAllBytes($repPath))).ToLowerInvariant()
    [IO.File]::WriteAllText((Join-Path $evProj 'plan/traceability.csv'), "req_id,test_id,ev_id,ev_sha,ev_status,ev_digest,status`nFR-001,tests/fr001.test.ps1,EV-001,$evHeadSha,PASS,$goodTestDigest,done`n", $utf8)
    [IO.File]::WriteAllText((Join-Path $evProj 'tests/fr001.test.ps1'), "exit 23`n", $utf8)
    $g03Dirty = Invoke-DfSpecConverge -ProjectRoot $evProj -RequireEvidenceReports -Strict
    Assert-SpecThat (
        $g03Dirty.status -ceq 'fail' -and
        $g03Dirty.workingTreeDirty -eq $true -and
        $g03Dirty.items[0].staleReason -ceq 'TEST_MODIFIED_UNCOMMITTED'
    ) 'G03: SpecConverge -Strict detects uncommitted test edits without HEAD change'

    $missingShaRep = (@{ ev_id = 'EV-001'; req_id = 'FR-001'; test_id = 'tests/fr001.test.ps1'; status = 'PASS' } | ConvertTo-Json -Compress) + "`n"
    [IO.File]::WriteAllText($repPath, $missingShaRep, $utf8)
    $missingShaDigest = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([IO.File]::ReadAllBytes($repPath))).ToLowerInvariant()
    [IO.File]::WriteAllText((Join-Path $evProj 'plan/traceability.csv'), "req_id,test_id,ev_id,ev_sha,ev_status,ev_digest,status`nFR-001,tests/fr001.test.ps1,EV-001,$evHeadSha,PASS,$missingShaDigest,done`n", $utf8)
    $g03NoCommit = Invoke-DfSpecConverge -ProjectRoot $evProj -RequireEvidenceReports -Strict
    Assert-SpecThat ($g03NoCommit.status -ceq 'fail' -and $g03NoCommit.items[0].evidenceIssue -ceq 'EVIDENCE_REPORT_MISSING_COMMIT_SHA') 'G03: SpecConverge -RequireEvidenceReports rejects report without commit_sha'

    $badSrvApi = "openapi: 3.1.0`ninfo: { title: Bad, version: 1.0.0 }`nservers: https://example.invalid`npaths:`n  /ok:`n    get:`n      responses:`n        '200':`n          description: OK`n"
    [IO.File]::WriteAllText((Join-Path $intakeClean 'contracts/openapi.yaml'), $badSrvApi, $utf8)
    $ctBadSrv = Invoke-DfContractAudit -ProjectRoot $intakeClean -Strict
    Assert-SpecThat ($ctBadSrv.status -ceq 'fail' -and (@($ctBadSrv.findings | ForEach-Object code) -ccontains 'CONTRACT_SERVERS_NOT_ARRAY')) 'Invoke-DfContractAudit rejects non-array servers scalar cleanly with CONTRACT_SERVERS_NOT_ARRAY'

    # P3-05: New-DfGherkinTestScaffold escapes Go %/\ and disambiguates colliding stems without overwrite
    $p305Dir = Join-Path $fixtureRoot 'p305-collision'
    [void][IO.Directory]::CreateDirectory((Join-Path $p305Dir 'spec/acceptance'))
    [IO.File]::WriteAllText((Join-Path $p305Dir 'spec/acceptance/api-v1.feature'), "@FR-001`nFeature: API v1`n  Scenario: Reject 100% of %s in C:\tmp\a`n    Given input is sent`n    Then fails safely`n", $utf8)
    [IO.File]::WriteAllText((Join-Path $p305Dir 'spec/acceptance/api_v1.feature'), "@FR-002`nFeature: API v1 Alt`n  Scenario: Health check`n    When GET /health`n    Then status is 200`n", $utf8)
    $scCol = New-DfGherkinTestScaffold -ProjectRoot $p305Dir -Stack 'go-service'
    $goColPaths = @($scCol.files | ForEach-Object { [string]$_.path })
    $go1Txt = [IO.File]::ReadAllText((Join-Path $p305Dir $goColPaths[0]), $utf8)
    $go2Txt = [IO.File]::ReadAllText((Join-Path $p305Dir $goColPaths[1]), $utf8)
    $goCombined = "$go1Txt`n$go2Txt"
    Assert-SpecThat (
        $scCol.files.Count -eq 2 -and
        $goColPaths[0] -cne $goColPaths[1] -and
        $goCombined.Contains('100%% of %%s in C:\\tmp\\a') -and
        $go1Txt.Contains('func TestApiV1Scenario1(') -and
        $go2Txt.Contains('func TestApiV12Scenario1(')
    ) 'P3-05: New-DfGherkinTestScaffold escapes Go %/\ literals and avoids stem collision overwrites'

    # Audit A3 C02: single flat EV-001.json must NOT satisfy 3 distinct tests; batch results[] with exact req_id/test_id/test_sha256 passes
    $c02Dir = Join-Path $fixtureRoot 'c02-multi-ev'
    foreach ($sub in @('spec', 'plan', 'tests', 'evidence')) {
        [void][IO.Directory]::CreateDirectory((Join-Path $c02Dir $sub))
    }
    $c02Spec = "# Spec`n### FR-001 — One`n- **Priority:** Must`n### FR-002 — Two`n- **Priority:** Must`n### FR-003 — Three`n- **Priority:** Must`n"
    [IO.File]::WriteAllText((Join-Path $c02Dir 'spec/spec.md'), $c02Spec, $utf8)
    [IO.File]::WriteAllText((Join-Path $c02Dir 'tests/t1.ps1'), "Write-Output 1`n", $utf8)
    [IO.File]::WriteAllText((Join-Path $c02Dir 'tests/t2.ps1'), "Write-Output 2`n", $utf8)
    [IO.File]::WriteAllText((Join-Path $c02Dir 'tests/t3.ps1'), "Write-Output 3`n", $utf8)
    $null = Invoke-SpecTestGit -Dir $c02Dir -Args @('init', '--initial-branch=main') -EmptyCfg $emptyCfg
    $null = Invoke-SpecTestGit -Dir $c02Dir -Args @('config', 'user.name', 'g0ldenc0de2027') -EmptyCfg $emptyCfg
    $null = Invoke-SpecTestGit -Dir $c02Dir -Args @('config', 'user.email', '351911852+g0ldenc0de2027@users.noreply.github.com') -EmptyCfg $emptyCfg
    $null = Invoke-SpecTestGit -Dir $c02Dir -Args @('add', 'spec/spec.md', 'tests/t1.ps1', 'tests/t2.ps1', 'tests/t3.ps1') -EmptyCfg $emptyCfg
    $null = Invoke-SpecTestGit -Dir $c02Dir -Args @('commit', '-m', 'seed c02') -EmptyCfg $emptyCfg
    $c02Sha = Invoke-SpecTestGit -Dir $c02Dir -Args @('rev-parse', 'HEAD') -EmptyCfg $emptyCfg
    $c02Rep = Join-Path $c02Dir 'evidence/EV-001.json'
    [IO.File]::WriteAllText($c02Rep, (@{ ev_id = 'EV-001'; req_id = 'FR-001'; test_id = 'tests/t1.ps1'; status = 'PASS'; commit_sha = $c02Sha } | ConvertTo-Json -Compress) + "`n", $utf8)
    [IO.File]::WriteAllText((Join-Path $c02Dir 'plan/traceability.csv'), "req_id,test_id,ev_id,ev_sha,ev_status,status`nFR-001,tests/t1.ps1,EV-001,$c02Sha,PASS,done`nFR-002,tests/t2.ps1,EV-001,$c02Sha,PASS,done`nFR-003,tests/t3.ps1,EV-001,$c02Sha,PASS,done`n", $utf8)
    $c02FlatFail = Invoke-DfSpecConverge -ProjectRoot $c02Dir -RequireEvidenceReports -Strict
    Assert-SpecThat (
        $c02FlatFail.status -ceq 'fail' -and
        $c02FlatFail.verifiedEvidenceReports -eq 0 -and
        (@($c02FlatFail.items | ForEach-Object evidenceIssue) -contains 'EVIDENCE_SHARED_REPORT_WITHOUT_ENTRIES')
    ) 'Audit A3 C02: single flat EV-001.json cannot close 3 distinct tests'

    $h1 = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([IO.File]::ReadAllBytes((Join-Path $c02Dir 'tests/t1.ps1')))).ToLowerInvariant()
    $h2 = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([IO.File]::ReadAllBytes((Join-Path $c02Dir 'tests/t2.ps1')))).ToLowerInvariant()
    $h3 = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([IO.File]::ReadAllBytes((Join-Path $c02Dir 'tests/t3.ps1')))).ToLowerInvariant()
    $batchObj = @{
        ev_id      = 'EV-001'
        status     = 'PASS'
        commit_sha = $c02Sha
        results    = @(
            @{ req_id = 'FR-001'; test_id = 'tests/t1.ps1'; status = 'PASS'; test_sha256 = $h1 },
            @{ req_id = 'FR-002'; test_id = 'tests/t2.ps1'; status = 'PASS'; test_sha256 = $h2 },
            @{ req_id = 'FR-003'; test_id = 'tests/t3.ps1'; status = 'PASS'; test_sha256 = $h3 }
        )
    }
    [IO.File]::WriteAllText($c02Rep, ($batchObj | ConvertTo-Json -Depth 5 -Compress) + "`n", $utf8)
    [IO.File]::WriteAllText((Join-Path $c02Dir 'plan/traceability.csv'), "req_id,test_id,ev_id,ev_sha,ev_status,status`nFR-001,tests/t1.ps1,EV-001,$c02Sha,PASS,done`nFR-002,tests/t2.ps1,EV-001,$c02Sha,PASS,done`nFR-003,tests/t3.ps1,EV-001,$c02Sha,PASS,done`n", $utf8)
    $c02BatchPass = Invoke-DfSpecConverge -ProjectRoot $c02Dir -RequireEvidenceReports
    Assert-SpecThat ($c02BatchPass.status -ceq 'pass' -and $c02BatchPass.verifiedEvidenceReports -eq 3) 'Audit A3 C02: batch EV-001.json with per-test req_id/test_id/test_sha256 passes 3/3'

    $swappedBatch = @{
        ev_id      = 'EV-001'
        commit_sha = $c02Sha
        results    = @(
            @{ req_id = 'FR-002'; test_id = 'tests/t1.ps1'; status = 'PASS'; test_sha256 = $h1 },
            @{ req_id = 'FR-001'; test_id = 'tests/t2.ps1'; status = 'PASS'; test_sha256 = $h2 },
            @{ req_id = 'FR-003'; test_id = 'tests/t3.ps1'; status = 'PASS'; test_sha256 = '0' * 64 }
        )
    }
    [IO.File]::WriteAllText($c02Rep, ($swappedBatch | ConvertTo-Json -Depth 5 -Compress) + "`n", $utf8)
    $c02SwapFail = Invoke-DfSpecConverge -ProjectRoot $c02Dir -RequireEvidenceReports -Strict
    Assert-SpecThat (
        $c02SwapFail.status -ceq 'fail' -and
        $c02SwapFail.verifiedEvidenceReports -eq 0 -and
        (@($c02SwapFail.items | ForEach-Object evidenceIssue) -ccontains 'EVIDENCE_ENTRY_MISSING') -and
        (@($c02SwapFail.items | ForEach-Object evidenceIssue) -ccontains 'EVIDENCE_TEST_HASH_MISMATCH')
    ) 'Audit A3 C02: swapped req_id and tampered test_sha256 in batch report fail closed'

    # Audit A3 C03: profile-driven mandatory B01-B12, empty questions.md, and placeholder answers fail closed
    $c03Dir = Join-Path $fixtureRoot 'c03-intake-strict'
    foreach ($sub in @('intake', 'spec')) {
        [void][IO.Directory]::CreateDirectory((Join-Path $c03Dir $sub))
    }
    $c03Traps = (1..12 | ForEach-Object { "- [x] B$('{0:D2}' -f $_) Category $_" }) -join "`n"
    [IO.File]::WriteAllText((Join-Path $c03Dir 'intake/protocol.md'), "# Protocol`n| # | Факт | Интерпретация | Догадка |`n|---|---|---|---|`n| 1 | Real quote | Real mapping | ASM-001 |`n`n$c03Traps`n", $utf8)
    [IO.File]::WriteAllText((Join-Path $c03Dir 'intake/assumptions.md'), "### ASM-001`n- owner: owner`n- verify_by: 2026-12-20`n", $utf8)
    [IO.File]::WriteAllText((Join-Path $c03Dir 'spec/glossary.md'), "# Glossary`n| Term | Definition | Owner |`n|---|---|---|`n| Job | Async unit | owner |`n", $utf8)

    [IO.File]::WriteAllText((Join-Path $c03Dir 'intake/questions.md'), "# Questions`n| ID | Category | Question | Severity | Owner | Status | Answer |`n|---|---|---|---|---|---|---|`n", $utf8)
    $c03Empty = Invoke-DfIntakeAudit -ProjectRoot $c03Dir -RiskProfile 'Standard' -Strict
    Assert-SpecThat ($c03Empty.status -ceq 'fail' -and (@($c03Empty.findings | ForEach-Object code) -ccontains 'INTAKE_QUESTIONS_EMPTY')) 'Audit A3 C03: empty questions.md fails Standard intake audit'

    $c03PendingRows = (1..12 | ForEach-Object { "| Q-$('{0:D3}' -f $_) | B$('{0:D2}' -f $_) | Question $($_)? | NORMAL | owner | RESOLVED | Pending |" }) -join "`n"
    [IO.File]::WriteAllText((Join-Path $c03Dir 'intake/questions.md'), "# Questions`n| ID | Category | Question | Severity | Owner | Status | Answer |`n|---|---|---|---|---|---|---|`n$c03PendingRows`n", $utf8)
    $c03Pending = Invoke-DfIntakeAudit -ProjectRoot $c03Dir -RiskProfile 'Standard' -Strict
    Assert-SpecThat ($c03Pending.status -ceq 'fail' -and (@($c03Pending.findings | ForEach-Object code) -ccontains 'INTAKE_PLACEHOLDER_ANSWER')) 'Audit A3 C03: RESOLVED questions with Pending answers fail closed'

    $c03GoodRows = (1..12 | ForEach-Object {
        if ($_ -eq 3) {
            "| Q-003 | B03 | Data PII? | NORMAL | owner | N/A (no PII stored) | Stateless CLI |"
        } else {
            "| Q-$('{0:D3}' -f $_) | B$('{0:D2}' -f $_) | Question $($_)? | NORMAL | owner | RESOLVED | Confirmed requirement $_ |"
        }
    }) -join "`n"
    [IO.File]::WriteAllText((Join-Path $c03Dir 'intake/questions.md'), "# Questions`n| ID | Category | Question | Severity | Owner | Status | Answer |`n|---|---|---|---|---|---|---|`n$c03GoodRows`n", $utf8)
    $c03Good = Invoke-DfIntakeAudit -ProjectRoot $c03Dir -RiskProfile 'Standard' -Strict
    Assert-SpecThat ($c03Good.status -ceq 'pass' -and $c03Good.questionsCount -eq 12) 'Audit A3 C03: complete B01-B12 with substantive answers and justified N/A passes Strict Standard'

    # Deleting B03 / Q-003 fails Strict Standard
    $c03NoB03 = (1..12 | Where-Object { $_ -ne 3 } | ForEach-Object { "| Q-$('{0:D3}' -f $_) | B$('{0:D2}' -f $_) | Question $($_)? | NORMAL | owner | RESOLVED | Confirmed requirement $_ |" }) -join "`n"
    $c03TrapsNoB03 = (1..12 | Where-Object { $_ -ne 3 } | ForEach-Object { "- [x] B$('{0:D2}' -f $_) Category $_" }) -join "`n"
    [IO.File]::WriteAllText((Join-Path $c03Dir 'intake/protocol.md'), "# Protocol`n| # | Факт | Интерпретация | Догадка |`n|---|---|---|---|`n| 1 | Real quote | Real mapping | ASM-001 |`n`n$c03TrapsNoB03`n", $utf8)
    [IO.File]::WriteAllText((Join-Path $c03Dir 'intake/questions.md'), "# Questions`n| ID | Category | Question | Severity | Owner | Status | Answer |`n|---|---|---|---|---|---|---|`n$c03NoB03`n", $utf8)
    $c03MissingB03 = Invoke-DfIntakeAudit -ProjectRoot $c03Dir -RiskProfile 'Standard' -Strict
    Assert-SpecThat (
        $c03MissingB03.status -ceq 'fail' -and
        (@($c03MissingB03.findings | ForEach-Object code) -ccontains 'INTAKE_TRAP_GALLERY_MISSING_IDS') -and
        (@($c03MissingB03.findings | ForEach-Object code) -ccontains 'INTAKE_QUESTIONS_MISSING_TRAP_IDS') -and
        (@($c03MissingB03.missingProtocolTrapIds) -ccontains 'B03')
    ) 'Audit A3 C03: deleting B03 fails Strict Standard intake audit'
} finally {
    Remove-GitFixtureTempDirectory $fixtureRoot
}
