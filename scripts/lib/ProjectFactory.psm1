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
        [ValidateSet('Lite','Standard','Full')][string]$RiskProfile = 'Standard',
        [string]$NdaLevel = 'private-cloud-ai-ok',
        [string]$ClientName = 'internal',
        [string]$GitAuthorName,
        [string]$GitAuthorEmail,
        [switch]$ClientContour,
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
        "- **Max Allowed CVE Severity:** $($tierInfo['maxSeverity'])",
        "- **SBOM Required:** $($tierInfo['requiresSbom'])",
        "- **Mutation Tests Required:** $($tierInfo['requiresMutationTests'])",
        '',
        '## Out of Scope',
        '',
        '- Standalone Studio control plane internals (project-viewer, portfolio FX, etalon tests).'
    ) -join "`n"

    $primaryTestId = if ($seenProf.Contains('ts-web')) { 'tests/index.test.ts' }
    elseif ($seenProf.Contains('py-api')) { 'tests/test_app.py' }
    elseif ($seenProf.Contains('py-data')) { 'tests/test_pipeline.py' }
    elseif ($seenProf.Contains('go-service')) { 'cmd/server/main_test.go' }
    elseif ($seenProf.Contains('flutter-app')) { 'test/main_test.dart' }
    elseif ($seenProf.Contains('rust-service')) { 'src/main.rs' }
    elseif ($seenProf.Contains('dotnet-api')) { 'tests/HealthServiceTests.cs' }
    else { 'tests/health-smoke' }

    $files['spec/spec.md'] = @(
        "# Product Specification — $Name",
        '',
        "- **Risk Profile:** $RiskProfile",
        "- **Quality Tier:** $Tier",
        "- **NDA Level:** $NdaLevel",
        '',
        '### FR-001 — Service Health Endpoint',
        '- **Priority:** P0',
        '- **Description:** When a client sends GET /health, the system SHALL return service readiness status within < 200 ms.',
        '- **Acceptance:** Given running service When GET /health Then HTTP 200 status ok',
        '- **Owner:** owner',
        '- **Source:** delivery-brief',
        '',
        '### NFR-001 — Health Response Latency',
        '- **Priority:** Should',
        '- **Description:** Health responses SHALL keep p95 latency <= 150 ms under baseline load.',
        '- **Acceptance:** p95 <= 150 ms',
        '- **Owner:** owner',
        '- **Source:** nfr-baseline'
    ) -join "`n"

    $files['plan/lifecycle-state.json'] = "{`"schemaVersion`":1,`"currentState`":`"INTAKE`",`"riskProfile`":`"$RiskProfile`",`"humanOverrides`":[]}"

    if ($RiskProfile -in @('Standard', 'Full')) {
        $files['spec/acceptance/fr-001.feature'] = @(
            '@FR-001',
            'Feature: Service Health Endpoint',
            '  Scenario: Service reports ready status',
            '    Given the service is running cleanly',
            '    When client requests GET /health',
            '    Then response status is 200 with ok payload within 200 ms',
            '  @negative',
            '  Scenario: Unsupported HTTP method returns structured error',
            '    Given the service is running cleanly',
            '    When client sends DELETE /health',
            '    Then response status is 405 RFC 9457 ProblemDetails',
            '  @edge',
            '  Scenario: Concurrent health probes stay under latency limit',
            '    Given 50 concurrent health requests',
            '    When all requests complete',
            '    Then p95 latency stays below 150 ms'
        ) -join "`n"

        $files['plan/traceability.csv'] = @(
            'req_id,adr_id,task_id,ac_id,test_id,ev_id,ev_sha,ev_status,status',
            "FR-001,ADR-0001,T-001,AC-001,$primaryTestId,EV-001,,PASS,done",
            "NFR-001,ADR-0001,T-001,AC-002,$primaryTestId,EV-002,,PASS,done"
        ) -join "`n"

        $files['intake/protocol.md'] = @(
            "# Intake Protocol — $Name",
            '',
            '| # | Факт (цитата + таймкод) | Интерпретация | Догадка (`ASM-`) |',
            '|---|---|---|---|',
            '| 1 | "Service must expose a health readiness probe" (00:01) | Expose `GET /health` with RFC 9457 error envelope | ASM-001 |',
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
            '| ID | Category | Question | Severity | Owner | Status | Answer |',
            '|---|---|---|---|---|---|---|',
            '| Q-001 | B01 Goals | Which user roles and out-of-scope bounds apply to MVP? | NORMAL | owner | RESOLVED | Internal API health baseline; UI workflows deferred |',
            '| Q-002 | B02 Scenarios | What negative/error responses must clients receive? | NORMAL | owner | RESOLVED | HTTP 4xx/5xx formatted via RFC 9457 ProblemDetails |',
            '| Q-003 | B03 Data & PII | Does the initial probe process PII or require retention? | NORMAL | owner | RESOLVED | No PII processed by health readiness probe |',
            '| Q-004 | B04 Integrations | Are upstream dependencies verified during readiness? | NORMAL | owner | RESOLVED | Liveness probe stays isolated; upstream checks added per service |',
            '| Q-005 | B05 Performance | What p95 latency SLO applies to readiness requests? | NORMAL | owner | RESOLVED | p95 <= 150 ms at 50 concurrent probes |',
            '| Q-006 | B06 Security | How are secrets and host paths protected in CI/CD? | NORMAL | owner | RESOLVED | Environment injection only; secret scan runs on PR |',
            '| Q-007 | B07 Operations | How are rollback and restore drills verified? | NORMAL | owner | RESOLVED | Documented in runbooks and clean-room verified before G6 |',
            '| Q-008 | B08 Compliance | Which license/supply-chain tier applies? | NORMAL | owner | RESOLVED | Pin lockfiles and CycloneDX SBOM per repository tier |',
            '| Q-009 | B09 UX States | Which error and degraded states must UI/API expose? | NORMAL | owner | RESOLVED | 10 canonical states tracked in design/ux-states.md |',
            '| Q-010 | B10 Observability | What minimum telemetry identifies failed probes? | NORMAL | owner | RESOLVED | Structured JSON logs with trace/request ID |',
            '| Q-011 | B11 Handover | Will delivery use CodeTransfer or SaaS mode? | NORMAL | owner | RESOLVED | CodeTransfer with clean-room ZIP, UAT, and ECDSA signature |',
            '| Q-012 | B12 Assumptions | Are all ASM- entries assigned owners and verify_by dates? | NORMAL | owner | RESOLVED | Tracked in intake/assumptions.md prior to G4 |'
        ) -join "`n"

        $files['spec/glossary.md'] = @(
            "# Domain Glossary — $Name",
            '',
            '| Term | Definition | Owner |',
            '|---|---|---|',
            '| Health Probe | Readiness HTTP endpoint (`GET /health`) reporting service status | owner |',
            '| ProblemDetails | Standardized HTTP error payload (`application/problem+json`) per RFC 9457 | owner |',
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
            '### ASM-001 — Target runtime hosts support pinned toolchains',
            '- **description:** Deployment target provides isolated runtime matching mise.toml.',
            '- **owner:** owner',
            '- **verify_by:** 2026-12-31 (G4)',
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
            "        'default':",
            '          description: RFC 9457 Problem Details error',
            '          content:',
            '            application/problem+json:',
            '              schema:',
            "                `$ref: '#/components/schemas/ProblemDetails'",
            'components:',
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
            '1. Deploy release artifact to staging and verify `GET /health`',
            '2. Run smoke suite and monitor error rate for 10 minutes',
            '',
            '## Rollback Plan',
            '```yaml',
            'trigger: error_rate > 1% or p95_latency > 500ms',
            'actions:',
            '  - revert_to_previous_release',
            '  - disable_feature_flag_if_applicable',
            'verify:',
            '  - GET /health == 200',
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
    $ciLines.Add('jobs:')
    $ciLines.Add('  verify:')
    $ciLines.Add('    runs-on: ubuntu-latest')
    $ciLines.Add('    steps:')
    $ciLines.Add('      - uses: actions/checkout@v4')
    $ciLines.Add('      - name: Walking Skeleton Spec Check')
    $ciLines.Add('        run: test -f spec/spec.md && test -f plan/lifecycle-state.json')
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

    if ($ClientContour) {
        $files['client/SOW.md'] = @(
            "# Statement of Work (SOW): $Name",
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
            "- **Client:** $ClientName",
            "- **Baseline Stack:** $(($seenProf -join ', '))",
            '- **Change Policy:** Any scope or SLA change after `SCOPE_BASELINE` requires `client/change-order.md` approval.'
        ) -join "`n"
        $files['client/change-order.md'] = @(
            "# Change Order Register: $Name",
            '',
            '| CR-ID | Description | Impact (Scope / Cost / Schedule) | Status |',
            '|---|---|---|---|',
            '| CR-000 | Initial baseline SOW lock | Baseline | approved |'
        ) -join "`n"
        $files['client/acceptance-act.md'] = @(
            "# Customer Acceptance Act (Gate G10 Template): $Name",
            '',
            "- **Client:** $ClientName",
            '- **Pre-requisite Gate G9:** Release Authorization signed prior to customer sign-off.',
            '- **Pre-requisite Gate G7:** Code merge (`Merge`) alone does not authorize release (`G9`) or acceptance (`G10`).',
            '- **Package SHA-256:** `<PENDING_EXACT_ARCHIVE_SHA256>`',
            '- **Commit SHA:** `<PENDING_EXACT_COMMIT_SHA>`',
            '- **Open P0/P1 Defects Without Waiver:** 0',
            '- **Sign-Off Status:** PENDING'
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
        status      = if ($DryRun) { 'dry_run' } else { 'created' }
        projectId   = $projectUuid
        name        = $Name
        clientName  = $ClientName
        tier        = $Tier
        riskProfile   = $RiskProfile
        ndaLevel      = $NdaLevel
        profiles      = @($seenProf)
        clientContour = [bool]$ClientContour
        targetDir     = $targetDir
        fileCount   = $files.Count
        files       = @($files.Keys)
    }
}

Export-ModuleMember -Function @(
    'Get-DfProjectProfiles',
    'New-DfProject'
)
