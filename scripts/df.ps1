#Requires -Version 7.6
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$cliArgs = @($args)
$utf8 = [Text.UTF8Encoding]::new($false, $true)
$cliVersion = '1.0.0-v3.28'
$dfCommandNames = @('help', 'version', 'doctor', 'task', 'kb', 'gate', 'spec', 'pr', 'viewer', 'mcp', 'agents', 'new', 'handover', 'backup', 'deps', 'profile', 'template', 'orch', 'design', 'desk', 'ask', 'approve')
Import-Module (Join-Path $PSScriptRoot 'lib/DfCliHelpers.psm1') -Force -DisableNameChecking -ErrorAction Stop

$command = if ($cliArgs.Count -gt 0) { [string]$cliArgs[0] } else { 'help' }
$rest = @(if ($cliArgs.Count -gt 1) { $cliArgs[1..($cliArgs.Count - 1)] })
$commandKey = $command.Trim().ToLowerInvariant()
if ($commandKey -in @('--help', '-h')) { $commandKey = 'help' }

switch ($commandKey) {
    'help' {
        $parsed = Parse-CliTokens -Tokens $rest -SwitchFlags @('Json', 'h', 'help')
        if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
        $catalog = [ordered]@{
            cliVersion = $cliVersion
            commands   = @(
                [ordered]@{ name = 'help'; summary = 'Show available df commands and options (-Json)' },
                [ordered]@{ name = 'version'; summary = 'Show df CLI, runtime, and repository metadata (-ProjectRoot, -Json)' },
                [ordered]@{ name = 'doctor'; summary = 'Run runtime, worktree audit, KB, deep Studio, or release-readiness diagnostics (-Deep, -Release, -ProjectRoot, -Json)' },
                [ordered]@{ name = 'task'; summary = 'Manage linked task worktrees, task index, and agent TaskPackets (new, list, scope, audit, sync, gc, packet, index, packet-ze, validate-post-task, maintenance, setup-isolation, verify-attestation)' },
                [ordered]@{ name = 'kb'; summary = 'Manage local KB & Dual-KB 2.0 (check, search, get, context, doctor, index, recall [-RequireSharedKb], graph, reflect, radar, brief, accept, capture, promote, inbox, capabilities, ingest)' },
                [ordered]@{ name = 'gate'; summary = 'Run quick CLI/KB verification (-Quick), push-size guard (-PushSize), full quality gate (-Full), design audit (-Design), local CI (-LocalCi), EOL/ZE/ProjectCI/Installer (-TrackedEol, -ZeQuick, -ProjectCi, -DesktopInstaller), SAST/Release/Watch checks (-SastCanaries, -ReleaseCheck, -SecurityWatch), or SDD/Intake/Contract/AI checks (-Spec, -SpecConverge, -Intake, -Contract, -Lifecycle, -Oracle, -AgenticSbom, -Capabilities, -HighTrust, -Strict)' },
                [ordered]@{ name = 'spec'; summary = 'Run SDD specification linting, convergence checks, context budget packs, or Gherkin test scaffolding (lint, converge, scaffold-tests, context-pack)' },
                [ordered]@{ name = 'pr'; summary = 'Inspect GitHub PR status, verify account/repo merge safeguards, run preflight checks, or merge reviewed PRs (status, preflight, merge, safeguards)' },
                [ordered]@{ name = 'viewer'; summary = 'Start local project-viewer or sync history and CI telemetry (start, sync)' },
                [ordered]@{ name = 'mcp'; summary = 'Start df-mcp stdio Control Plane server, emit IDE config manifest, or run live stdio smoke test (start, manifest, smoke)' },
                [ordered]@{ name = 'agents'; summary = 'Sync thin AI adapter entrypoints from AGENTS.md and policy-lock (sync)' },
                [ordered]@{ name = 'new'; summary = 'Scaffold an isolated polyglot product repository with profiles, CI, Day-1 schedule/budget plan, and mise (-ListProfiles, -RiskProfile, -ClientContour, -DryRun)' },
                [ordered]@{ name = 'handover'; summary = 'Export or clean-room verify a sanitized client handover archive, UAT, release notes, RETIRED checklist, claims guard, and SHA-256 manifest (-OutDir, -DeliveryMode, -ClientContour, -IncludeUat, -IncludeReleaseNotes, -IncludeRetiredChecklist, -CleanRoomVerify, -VerifyArchive, -VerifyClaims, -CommitSha, -TrackedOnly, -DryRun, -Json)' },
                [ordered]@{ name = 'backup'; summary = 'Create, verify, restore, or restore-drill SHA-256 attested Studio Control Plane backups and git bundles (run, bundle, verify, restore, drill, keygen, sign, verify-sig)' },
                [ordered]@{ name = 'deps'; summary = 'Audit dependency quarantine, lockfiles, pinning, and optional offline Trivy CVE scan (-ScanVulnerabilities) or generate CycloneDX 1.5 SBOM (audit, sbom)' },
                [ordered]@{ name = 'profile'; summary = 'Manage multi-client Git identity and NDA profile vault (list, add, show, apply, remove)' },
                [ordered]@{ name = 'template'; summary = 'Track, upgrade, rollback, and deliver upstream template improvements between workspaces and the canonical template (clone, stamp, diff, capture, push, export, check-updates, upgrade, rollback, inbox)' },
                [ordered]@{ name = 'orch'; summary = 'Manage ARBITER multi-agent SQLite WAL ledger, telemetry stats, hash-chain audit, crash recovery, guards, isolation, wave planning, vault, adapters, context-map, merge-train, telemetry-audit, pilot-log, adr01-eval, and live E2E canary (init, status, events, verify-chain, stats, reconcile, lease-info, doctor, guards, isolation, plan-wave, verify-vault, adapters, context-map, merge-train, telemetry-audit, pilot-log, adr01-eval, canary)' },
                [ordered]@{ name = 'design'; summary = 'Run DF Design Engine v3.0 with read-only import preview via -PreviewChanges (tokens, synthesize, compile-dna, registry, component, add, audit, fix, visual-gate, import-variables, study, themes, catalog)' },
                [ordered]@{ name = 'desk'; summary = 'Manage DF Studio Desk file-first threads, AI roster, Dual-KB recall, Exchange bridge, approvals, git export, 90d TTL purge, and owner decisions (init, roster, new, list, read, ask, dispatch, collect, synthesize, approve, export, purge, status, owner-decisions)' },
                [ordered]@{ name = 'ask'; summary = 'Record an operator question or message in a Studio Desk thread (read-only question default without worktree/permit)' },
                [ordered]@{ name = 'approve'; summary = 'Record an idempotent operator gate decision (DISPATCH, G4_SPEC, G7_MERGE, G9_RELEASE, G10_UAT, POLICY_ADMIN, KILL_SWITCH)' }
            )
        }
        Write-OutputResult -Data $catalog -AsJson:([bool]$parsed.Switches['Json']) -HumanFormatter {
            param($d)
            Write-Output "df ($($d.cliVersion)) — Personal Software Studio CLI"
            foreach ($c in $d.commands) {
                Write-Output ("  {0,-10} {1}" -f $c.name, $c.summary)
            }
        }
        break
    }

    'version' {
        $parsed = Parse-CliTokens -Tokens $rest -SwitchFlags @('Json') -ValueFlags @('ProjectRoot')
        if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
        $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
        $runtimeCfg = Read-JsonIfExists (Join-Path $ctx.ProjectRoot 'config/runtime-support.json')
        $repoCfg = Read-JsonIfExists (Join-Path $ctx.ProjectRoot 'config/github/repository.json')
        $headRes = Invoke-CleanGit -WorkingDirectory $ctx.ProjectRoot -Arguments @('rev-parse', 'HEAD')
        $branchRes = Invoke-CleanGit -WorkingDirectory $ctx.ProjectRoot -Arguments @('symbolic-ref', '--quiet', '--short', 'HEAD')
        $payload = [ordered]@{
            cliVersion = $cliVersion
            powerShell = $PSVersionTable.PSVersion.ToString()
            minPs      = if ($runtimeCfg) { [string]$runtimeCfg.powerShell.minimumVersion } else { $null }
            repository = if ($repoCfg) { [string]$repoCfg.repository } else { $null }
            headSha    = if ($headRes.ExitCode -eq 0) { $headRes.StdOut.Trim() } else { $null }
            branch     = if ($branchRes.ExitCode -eq 0) { $branchRes.StdOut.Trim() } else { $null }
        }
        Write-OutputResult -Data $payload -AsJson:([bool]$parsed.Switches['Json'])
        break
    }

    'doctor' {
        $parsed = Parse-CliTokens -Tokens $rest -SwitchFlags @('Json', 'Deep', 'Release') -ValueFlags @('ProjectRoot')
        if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
        $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
        Assert-NotBareAdminRoot $ctx
        $release = [bool]$parsed.Switches['Release']
        $deep = [bool]$parsed.Switches['Deep'] -or $release
        $checks = [ordered]@{}
        $allOk = $true

        $mode = if ($release) { 'release' } elseif ($deep) { 'deep' } else { 'standard' }
        try {
            $rt = Invoke-PwshScript -Stage 'runtime' -ScriptPath (Join-Path $PSScriptRoot 'verify-runtime.ps1') -ScriptArgs @('-Quiet') -WorkingDirectory $ctx.ProjectRoot
            $checks.runtime = [ordered]@{ pass = ($rt.ExitCode -eq 0); exitCode = $rt.ExitCode }
            if ($rt.ExitCode -ne 0) { $allOk = $false }

            $wtAudit = Invoke-PwshScript -Stage 'worktreeAudit' -ScriptPath (Join-Path $PSScriptRoot 'task-worktree-audit.ps1') -ScriptArgs @('-Mode', 'Audit', '-RepositoryRoot', $ctx.ProjectRoot) -WorkingDirectory $ctx.ProjectRoot
            $checks.worktreeAudit = [ordered]@{ pass = ($wtAudit.ExitCode -eq 0); exitCode = $wtAudit.ExitCode }
            if ($wtAudit.ExitCode -ne 0) { $allOk = $false }

            $kbDoc = Invoke-PwshScript -Stage 'kbDoctor' -ScriptPath (Join-Path $PSScriptRoot 'kb.ps1') -ScriptArgs @('doctor', '-ProjectRoot', $ctx.ProjectRoot) -WorkingDirectory $ctx.ProjectRoot
            $kbDocData = if ($kbDoc.ExitCode -eq 0) { try { $kbDoc.StdOut | ConvertFrom-Json } catch { $null } } else { $null }
            $checks.kbDoctor = [ordered]@{ pass = ($kbDoc.ExitCode -eq 0 -and $null -ne $kbDocData); data = $kbDocData }
            if (-not $checks.kbDoctor.pass) { $allOk = $false }

            $kbChk = Invoke-PwshScript -Stage 'kbCheck' -ScriptPath (Join-Path $PSScriptRoot 'kb.ps1') -ScriptArgs @('check', '-ProjectRoot', $ctx.ProjectRoot) -WorkingDirectory $ctx.ProjectRoot
            $kbChkData = if ($kbChk.ExitCode -eq 0) { try { $kbChk.StdOut | ConvertFrom-Json } catch { $null } } else { $null }
            $checks.kbCheck = [ordered]@{ pass = ($kbChk.ExitCode -eq 0 -and $null -ne $kbChkData -and $null -ne $kbChkData.result -and $kbChkData.result.integrity -ceq 'pass'); data = $kbChkData }
            if (-not $checks.kbCheck.pass) { $allOk = $false }

            $checks.longPaths = Get-DfLongPathDiagnostics -ProjectRoot $ctx.ProjectRoot

            if ($deep) {
                $mcpSmokeRes = Invoke-PwshScript -Stage 'mcpSmoke' -ScriptPath $PSCommandPath -ScriptArgs @('mcp', 'smoke', '-ProjectRoot', $ctx.ProjectRoot, '-Json') -WorkingDirectory $ctx.ProjectRoot
                $mcpSmokeData = if ($mcpSmokeRes.ExitCode -eq 0) { try { $mcpSmokeRes.StdOut | ConvertFrom-Json } catch { $null } } else { $null }
                $checks.mcpSmoke = [ordered]@{
                    pass = ($mcpSmokeRes.ExitCode -eq 0 -and $null -ne $mcpSmokeData -and $mcpSmokeData.status -ceq 'pass')
                    data = $mcpSmokeData
                }
                if (-not $checks.mcpSmoke.pass) { $allOk = $false }
            }
        } catch [TimeoutException] {
            $timeout = $_.Exception
            if ($timeout.Message -cne 'DF_SUBPROCESS_TIMEOUT') { throw }
            $timeoutReport = [ordered]@{
                status          = 'timeout'
                errorCode       = $timeout.Message
                mode            = $mode
                projectRoot     = $ctx.ProjectRoot
                stage           = $timeout.Data['stage']
                command         = $timeout.Data['command']
                completedChecks = @($checks.Keys)
                checks          = $checks
            }
            Write-DoctorReport -Report $timeoutReport -AsJson:([bool]$parsed.Switches['Json'])
            throw
        }

        if ($deep) {
            try {
                Import-Module (Join-Path $PSScriptRoot 'lib/DepsAudit.psm1') -Force
                $depsData = Invoke-DfDepsAudit -ProjectRoot $ctx.ProjectRoot
                $vulnStatus = [string]$depsData.vulnerabilities.status
                $checks.depsAudit = [ordered]@{
                    pass                 = ($depsData.status -cne 'fail' -and $depsData.policy.status -cne 'FAIL')
                    status               = $depsData.status
                    policyStatus         = $depsData.policy.status
                    resolutionStatus     = $depsData.resolution.status
                    vulnerabilityStatus  = $vulnStatus
                    vulnerabilityCovered = ($vulnStatus -cnotin @('NOT_COVERED', 'FAIL'))
                    coverageNote         = 'Offline supply-chain policy check only; vulnerability DB scan is NOT_COVERED.'
                    stacks               = @($depsData.detectedStacks)
                    summary              = $depsData.summary
                }
            } catch {
                $checks.depsAudit = [ordered]@{
                    pass  = $false
                    error = $_.Exception.Message
                }
            }
            if (-not $checks.depsAudit.pass) { $allOk = $false }

            try {
                Import-Module (Join-Path $PSScriptRoot 'lib/DfMcp.psm1') -Force
                $syncDry = Invoke-DfAgentsSync -ProjectRoot $ctx.ProjectRoot -DryRun
                $checks.agentsSync = [ordered]@{
                    pass             = ($syncDry.status -ceq 'dry_run' -and $syncDry.files.Count -eq 4)
                    adapterCount     = $syncDry.files.Count
                    policyLockSha256 = $syncDry.policyLockSha256
                }
            } catch {
                $checks.agentsSync = [ordered]@{
                    pass  = $false
                    error = $_.Exception.Message
                }
            }
            if (-not $checks.agentsSync.pass) { $allOk = $false }

            $baseSyncData = Get-GitBaseSyncStatus -RepositoryRoot $ctx.ProjectRoot
            $baseSyncPass = if ($release) {
                ($baseSyncData.checked -and $baseSyncData.isSynced -and $baseSyncData.status -ceq 'synced')
            } else {
                ($baseSyncData.status -cne 'fetch_failed') -and ($baseSyncData.isSynced -or -not $baseSyncData.checked)
            }
            $checks.baseSync = [ordered]@{
                pass          = $baseSyncPass
                checked       = $baseSyncData.checked
                status        = $baseSyncData.status
                behindCount   = $baseSyncData.behindCount
                aheadCount    = $baseSyncData.aheadCount
                originMainSha = $baseSyncData.originMainSha
                mergeBaseSha  = $baseSyncData.mergeBaseSha
            }
            if (-not $baseSyncPass) { $allOk = $false }
        }

        if ($release) {
            $mcpVer = if ($checks.mcpSmoke.pass -and $null -ne $checks.mcpSmoke.data -and $checks.mcpSmoke.data.PSObject.Properties['serverVersion']) {
                [string]$checks.mcpSmoke.data.serverVersion
            } else { $null }
            $verPass = ($checks.mcpSmoke.pass -and -not [string]::IsNullOrWhiteSpace($mcpVer) -and $mcpVer -ceq $cliVersion)
            $checks.versionParity = [ordered]@{
                pass       = $verPass
                cliVersion = $cliVersion
                mcpVersion = $mcpVer
            }
            if (-not $verPass) { $allOk = $false }

            $changelogPath = Join-Path $ctx.ProjectRoot 'CHANGELOG.md'
            $changelogExists = Test-Path -LiteralPath $changelogPath -PathType Leaf
            $changelogHasVersion = $false
            if ($changelogExists) {
                $changelogText = [IO.File]::ReadAllText($changelogPath, $utf8)
                $changelogPattern = '(?m)^##\s+' + [regex]::Escape($cliVersion) + '(?:\s|—|$)'
                $changelogHasVersion = ($changelogText -match $changelogPattern)
            }
            $checks.changelogEntry = [ordered]@{
                pass    = ($changelogExists -and $changelogHasVersion)
                version = $cliVersion
                exists  = $changelogExists
            }
            if (-not $checks.changelogEntry.pass) { $allOk = $false }

            $ruGuidePath = Join-Path $ctx.ProjectRoot 'docs/studio-v3-guide.ru.md'
            $enGuidePath = Join-Path $ctx.ProjectRoot 'docs/studio-v3-guide.en.md'
            $ruText = if (Test-Path -LiteralPath $ruGuidePath -PathType Leaf) { [IO.File]::ReadAllText($ruGuidePath, $utf8) } else { $null }
            $enText = if (Test-Path -LiteralPath $enGuidePath -PathType Leaf) { [IO.File]::ReadAllText($enGuidePath, $utf8) } else { $null }
            $missingRu = [Collections.Generic.List[string]]::new()
            $missingEn = [Collections.Generic.List[string]]::new()
            foreach ($cmdName in $dfCommandNames) {
                $cmdPat = 'df ' + [regex]::Escape($cmdName) + '\b'
                if ($null -eq $ruText -or $ruText -notmatch $cmdPat) { $missingRu.Add($cmdName) }
                if ($null -eq $enText -or $enText -notmatch $cmdPat) { $missingEn.Add($cmdName) }
            }
            $missingSectionsRu = [Collections.Generic.List[int]]::new()
            $missingSectionsEn = [Collections.Generic.List[int]]::new()
            foreach ($sec in 1..7) {
                $secPat = '(?m)^##\s+' + $sec + '\.\s+'
                if ($null -eq $ruText -or $ruText -notmatch $secPat) { [void]$missingSectionsRu.Add($sec) }
                if ($null -eq $enText -or $enText -notmatch $secPat) { [void]$missingSectionsEn.Add($sec) }
            }
            $guidesOk = (
                $null -ne $ruText -and
                $null -ne $enText -and
                $missingRu.Count -eq 0 -and
                $missingEn.Count -eq 0 -and
                $missingSectionsRu.Count -eq 0 -and
                $missingSectionsEn.Count -eq 0
            )
            $checks.guidesParity = [ordered]@{
                pass              = $guidesOk
                commandCount      = $dfCommandNames.Count
                missingRu         = @($missingRu)
                missingEn         = @($missingEn)
                missingSectionsRu = @($missingSectionsRu)
                missingSectionsEn = @($missingSectionsEn)
            }
            if (-not $guidesOk) { $allOk = $false }

            $policyLockPath = Join-Path $ctx.ProjectRoot 'rules/policy-lock.json'
            $policyLockValid = $false
            if (Test-Path -LiteralPath $policyLockPath -PathType Leaf) {
                try {
                    $null = [IO.File]::ReadAllText($policyLockPath, $utf8) | ConvertFrom-Json
                    $policyLockValid = $true
                } catch {}
            }
            $catalogPath = Join-Path $ctx.ProjectRoot 'knowledge/catalog.json'
            $catalogValid = $false
            $totalRecords = 0
            $acceptedCount = 0
            $draftCount = 0
            if (Test-Path -LiteralPath $catalogPath -PathType Leaf) {
                try {
                    $catData = [IO.File]::ReadAllText($catalogPath, $utf8) | ConvertFrom-Json
                    $recs = @($catData.records)
                    $totalRecords = $recs.Count
                    $acceptedCount = @($recs | Where-Object { [string]$_.status -ceq 'accepted' }).Count
                    $draftCount = @($recs | Where-Object { [string]$_.status -ceq 'draft' }).Count
                    $catalogValid = $true
                } catch {}
            }
            $kbRelOk = ($policyLockValid -and $catalogValid -and $draftCount -eq 0 -and $acceptedCount -ge 1)
            $checks.kbReleaseReady = [ordered]@{
                pass            = $kbRelOk
                policyLockValid = $policyLockValid
                totalRecords    = $totalRecords
                acceptedCount   = $acceptedCount
                draftCount      = $draftCount
            }
            if (-not $kbRelOk) { $allOk = $false }

            $nodeRuntimeOk = $false
            $nodeVerStr = $null
            $npmVerStr = $null
            $minNodeStr = '20.0.0'
            $minNpmStr = '10.0.0'
            $nodeErr = $null
            try {
                $rtPolicyPath = Join-Path $ctx.ProjectRoot 'config/runtime-support.json'
                if (Test-Path -LiteralPath $rtPolicyPath -PathType Leaf) {
                    $rtPolicy = [IO.File]::ReadAllText($rtPolicyPath, $utf8) | ConvertFrom-Json
                    if ($rtPolicy.PSObject.Properties['node'] -and $null -ne $rtPolicy.node) {
                        if ($rtPolicy.node.minimumVersion) { $minNodeStr = [string]$rtPolicy.node.minimumVersion }
                        if ($rtPolicy.node.npmMinimumVersion) { $minNpmStr = [string]$rtPolicy.node.npmMinimumVersion }
                    }
                }
                $nodeCmd = Get-Command node -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
                $npmCmd = Get-Command npm -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
                if ($null -eq $nodeCmd -or $null -eq $npmCmd) {
                    $nodeErr = 'node or npm executable not found on PATH'
                } else {
                    $rawNode = ((& $nodeCmd.Source --version 2>$null) -join '').Trim()
                    $nodeExit = $LASTEXITCODE
                    $rawNpm = ((& $npmCmd.Source --version 2>$null) -join '').Trim()
                    $npmExit = $LASTEXITCODE
                    if ($nodeExit -eq 0 -and $npmExit -eq 0 -and $rawNode -match 'v?(?<ver>\d+\.\d+\.\d+)' -and $rawNpm -match 'v?(?<nver>\d+\.\d+\.\d+)') {
                        $nodeVerStr = ([regex]::Match($rawNode, 'v?(?<ver>\d+\.\d+\.\d+)')).Groups['ver'].Value
                        $npmVerStr = ([regex]::Match($rawNpm, 'v?(?<nver>\d+\.\d+\.\d+)')).Groups['nver'].Value
                        $nodeRuntimeOk = ([version]$nodeVerStr -ge [version]$minNodeStr) -and ([version]$npmVerStr -ge [version]$minNpmStr)
                    } else {
                        $nodeErr = "Unable to parse node/npm version (node='$rawNode', npm='$rawNpm')"
                    }
                }
            } catch {
                $nodeErr = $_.Exception.Message
            }
            $checks.nodeRuntime = [ordered]@{
                pass               = $nodeRuntimeOk
                nodeVersion        = $nodeVerStr
                minimumNodeVersion = $minNodeStr
                npmVersion         = $npmVerStr
                minimumNpmVersion  = $minNpmStr
            }
            if ($nodeErr) { $checks.nodeRuntime['error'] = $nodeErr }
            if (-not $nodeRuntimeOk) { $allOk = $false }
        }

        if (Test-Path -LiteralPath (Join-Path $ctx.ProjectRoot 'control-center') -PathType Container) {
            $pluginDir = if (-not [string]::IsNullOrWhiteSpace($env:DF_DOCTOR_PLUGIN_DIR)) {
                $env:DF_DOCTOR_PLUGIN_DIR
            } else {
                $userProfile = if (-not [string]::IsNullOrWhiteSpace($env:USERPROFILE)) { $env:USERPROFILE } else { [Environment]::GetFolderPath('UserProfile') }
                Join-Path (Join-Path (Join-Path (Join-Path $userProfile '.gemini') 'config') 'plugins') 'df-control-center'
            }
            $manifestPath = Join-Path $pluginDir 'install-manifest.json'
            if (-not (Test-Path -LiteralPath $manifestPath -PathType Leaf)) {
                $checks.pluginSync = [ordered]@{
                    pass            = $true
                    status          = 'not_installed'
                    installedCommit = $null
                    driftCommits    = 0
                }
            } else {
                try {
                    $manifest = [IO.File]::ReadAllText($manifestPath, $utf8) | ConvertFrom-Json
                    $instCommit = if ($manifest.PSObject.Properties['sourceCommit']) { [string]$manifest.sourceCommit } else { '' }
                    $instState = if ($manifest.PSObject.Properties['sourceState']) { [string]$manifest.sourceState } else { '' }
                    $commitValid = ($instCommit -cmatch '^(?:[0-9a-f]{40}|[0-9a-f]{64})$')
                    $driftCommits = -1
                    if ($commitValid) {
                        $revRes = Invoke-CleanGit -WorkingDirectory $ctx.ProjectRoot -Arguments @('rev-list', '--count', "${instCommit}...HEAD", '--', 'control-center')
                        if ($revRes.ExitCode -eq 0) {
                            $parsedCount = 0
                            if ([int]::TryParse($revRes.StdOut.Trim(), [ref]$parsedCount)) {
                                $driftCommits = $parsedCount
                            }
                        }
                    }
                    $stagingNested = Test-Path -LiteralPath (Join-Path $pluginDir 'staging')
                    $filesChecked = 0
                    $missingFilesCount = 0
                    $mismatchedFilesCount = 0
                    $sampleIssues = [Collections.Generic.List[string]]::new()
                    if ($manifest.PSObject.Properties['files'] -and $null -ne $manifest.files) {
                        foreach ($fp in $manifest.files.PSObject.Properties) {
                            $relFile = [string]$fp.Name
                            $expectedHash = ([string]$fp.Value).ToLowerInvariant()
                            $fullFile = Join-Path $pluginDir ($relFile.Replace('/', [IO.Path]::DirectorySeparatorChar))
                            $filesChecked++
                            if (-not [IO.File]::Exists($fullFile)) {
                                $missingFilesCount++
                                if ($sampleIssues.Count -lt 5) { $sampleIssues.Add("missing:$relFile") }
                                continue
                            }
                            if ($expectedHash -cmatch '^[0-9a-f]{64}$') {
                                $actualHash = (Get-FileHash -LiteralPath $fullFile -Algorithm SHA256).Hash.ToLowerInvariant()
                                if ($actualHash -cne $expectedHash) {
                                    $mismatchedFilesCount++
                                    if ($sampleIssues.Count -lt 5) { $sampleIssues.Add("mismatch:$relFile") }
                                }
                            } else {
                                $mismatchedFilesCount++
                                if ($sampleIssues.Count -lt 5) { $sampleIssues.Add("invalid_hash:$relFile") }
                            }
                        }
                    }
                    $hooksOk = $true
                    $hooksFile = Join-Path $pluginDir 'hooks.json'
                    if ([IO.File]::Exists($hooksFile)) {
                        $hooksRaw = [IO.File]::ReadAllText($hooksFile, $utf8)
                        foreach ($hm in [regex]::Matches($hooksRaw, '\./([A-Za-z0-9._/-]+\.(?:mjs|js|ps1|psm1))')) {
                            $hookTarget = Join-Path $pluginDir ($hm.Groups[1].Value.Replace('/', [IO.Path]::DirectorySeparatorChar))
                            if (-not [IO.File]::Exists($hookTarget)) {
                                $hooksOk = $false
                                if ($sampleIssues.Count -lt 5) { $sampleIssues.Add("missing_hook:$($hm.Groups[1].Value)") }
                            }
                        }
                    }
                    if ($stagingNested) {
                        if ($sampleIssues.Count -lt 5) { $sampleIssues.Add('staging_nested') }
                    }
                    $isCorrupted = ($stagingNested -or $missingFilesCount -gt 0 -or $mismatchedFilesCount -gt 0 -or -not $hooksOk)
                    if ($isCorrupted) {
                        $checks.pluginSync = [ordered]@{
                            pass                 = $false
                            status               = 'corrupted'
                            installedCommit      = if ($instCommit) { $instCommit } else { $null }
                            sourceState          = if ($instState) { $instState } else { $null }
                            driftCommits         = $driftCommits
                            stagingNested        = $stagingNested
                            filesChecked         = $filesChecked
                            missingFilesCount    = $missingFilesCount
                            mismatchedFilesCount = $mismatchedFilesCount
                            hooksOk              = $hooksOk
                            sampleIssues         = @($sampleIssues)
                            remediation          = 'pwsh -NoProfile -File scripts/install-control-center.ps1 -Force -StopRunningServer'
                        }
                    } elseif ($commitValid -and $driftCommits -eq 0 -and $instState -ceq 'clean') {
                        $checks.pluginSync = [ordered]@{
                            pass                 = $true
                            status               = 'synced'
                            installedCommit      = $instCommit
                            sourceState          = $instState
                            driftCommits         = 0
                            stagingNested        = $false
                            filesChecked         = $filesChecked
                            missingFilesCount    = 0
                            mismatchedFilesCount = 0
                            hooksOk              = $hooksOk
                        }
                    } else {
                        $checks.pluginSync = [ordered]@{
                            pass                 = (-not $release)
                            status               = 'drifted'
                            installedCommit      = if ($instCommit) { $instCommit } else { $null }
                            sourceState          = if ($instState) { $instState } else { $null }
                            driftCommits         = $driftCommits
                            stagingNested        = $false
                            filesChecked         = $filesChecked
                            missingFilesCount    = 0
                            mismatchedFilesCount = 0
                            hooksOk              = $hooksOk
                            remediation          = 'pwsh -NoProfile -File scripts/install-control-center.ps1 -Force -StopRunningServer'
                        }
                    }
                } catch {
                    $checks.pluginSync = [ordered]@{
                        pass            = (-not $release)
                        status          = 'drifted'
                        installedCommit = $null
                        driftCommits    = -1
                        error           = $_.Exception.Message
                        remediation     = 'pwsh -NoProfile -File scripts/install-control-center.ps1 -Force -StopRunningServer'
                    }
                }
                if (-not $checks.pluginSync.pass) { $allOk = $false }
            }
        }

        $acDir = if (-not [string]::IsNullOrWhiteSpace($env:DF_DOCTOR_AC_DIR)) {
            $env:DF_DOCTOR_AC_DIR
        } elseif (-not [string]::IsNullOrWhiteSpace($env:LOCALAPPDATA)) {
            Join-Path $env:LOCALAPPDATA 'auto-calibrate'
        } else {
            ''
        }
        if ([string]::IsNullOrWhiteSpace($acDir) -or -not (Test-Path -LiteralPath $acDir -PathType Container)) {
            $checks.autoCalibrate = [ordered]@{
                pass         = $true
                status       = 'not_installed'
                pendingCount = 0
            }
        } else {
            $pendingFile = Join-Path $acDir 'pending.jsonl'
            try {
                $pendingCount = 0
                if (Test-Path -LiteralPath $pendingFile -PathType Leaf) {
                    $pendingLines = [IO.File]::ReadAllLines($pendingFile, $utf8)
                    $pendingCount = @($pendingLines | Where-Object { -not [string]::IsNullOrWhiteSpace($_) }).Count
                }
                if ($pendingCount -gt 0) {
                    $checks.autoCalibrate = [ordered]@{
                        pass         = (-not $release)
                        status       = 'pending'
                        pendingCount = $pendingCount
                        remediation  = 'ac.cmd doctor && ac.cmd eval'
                    }
                } else {
                    $checks.autoCalibrate = [ordered]@{
                        pass         = $true
                        status       = 'clean'
                        pendingCount = 0
                    }
                }
            } catch {
                $checks.autoCalibrate = [ordered]@{
                    pass         = $false
                    status       = 'error'
                    pendingCount = -1
                    error        = $_.Exception.Message
                    remediation  = 'ac.cmd doctor && ac.cmd eval'
                }
            }
            if (-not $checks.autoCalibrate.pass) { $allOk = $false }
        }

        try {
            Import-Module (Join-Path $PSScriptRoot 'lib/TemplateFeedback.psm1') -Force
            $checks.templateFeedback = Get-DfTemplateDoctorSummary -ProjectRoot $ctx.ProjectRoot
        } catch {
            $checks.templateFeedback = [ordered]@{
                pass  = $false
                mode  = 'error'
                error = $_.Exception.Message
            }
        }

        $report = [ordered]@{
            status      = if ($allOk) { 'pass' } else { 'fail' }
            mode        = $mode
            projectRoot = $ctx.ProjectRoot
            checks      = $checks
        }
        Write-DoctorReport -Report $report -AsJson:([bool]$parsed.Switches['Json'])
        if (-not $allOk) { Fail 'DF_DOCTOR_FAILED' }
        break
    }

    'task' {
        # Dot-sourced handlers report explicit process exits separately from incidental native calls.
        $dfHandlerExit = 0
        . (Join-Path $PSScriptRoot 'lib/DfCliTask.ps1')
        if ($dfHandlerExit -ne 0) { exit $dfHandlerExit }
        break
    }

    { $_ -in @('kb', 'gate', 'spec', 'pr', 'handover', 'backup', 'template') } {
        # Dot-sourced handlers report explicit process exits separately from incidental native calls.
        $dfHandlerExit = 0
        . (Join-Path $PSScriptRoot 'lib/DfCliCommands.ps1')
        if ($dfHandlerExit -ne 0) { exit $dfHandlerExit }
        break
    }

    'viewer' {
        if ($rest.Count -lt 1) { Fail 'DF_VIEWER_SUBCOMMAND_REQUIRED' }
        $sub = ([string]$rest[0]).Trim().ToLowerInvariant()
        $subRest = @(if ($rest.Count -gt 1) { $rest[1..($rest.Count - 1)] })

        switch ($sub) {
            'start' {
                $parsed = Parse-CliTokens -Tokens $subRest -ValueFlags @('RegistryPath', 'Port')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                if (-not $parsed.Values.Contains('RegistryPath')) { Fail 'DF_VIEWER_REGISTRY_REQUIRED' }
                $port = if ($parsed.Values.Contains('Port')) { [int]$parsed.Values['Port'] } else { 8765 }
                & (Join-Path $PSScriptRoot 'project-viewer.ps1') -RegistryPath ([string]$parsed.Values['RegistryPath']) -Port $port
                if ((Test-Path Variable:LASTEXITCODE) -and $LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
                break
            }
            'sync' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('Apply') -ValueFlags @('RegistryPath', 'ProjectRoot')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                if (-not $parsed.Values.Contains('RegistryPath')) { Fail 'DF_VIEWER_REGISTRY_REQUIRED' }
                $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
                $repoCfg = Read-JsonIfExists (Join-Path $ctx.ProjectRoot 'config/github/repository.json')
                if ($null -eq $repoCfg) { Fail 'DF_REPOSITORY_POLICY_MISSING' }
                $regFile = Get-Item -LiteralPath ([string]$parsed.Values['RegistryPath']) -Force
                $reg = [IO.File]::ReadAllText($regFile.FullName, $utf8) | ConvertFrom-Json -AsHashtable
                $applyMode = [bool]$parsed.Switches['Apply']
                foreach ($p in $reg.projects) {
                    if ($p.ContainsKey('historyPath') -and -not [string]::IsNullOrWhiteSpace($p.historyPath)) {
                        $hp = [IO.Path]::GetFullPath($p.historyPath, $regFile.DirectoryName)
                        & (Join-Path $PSScriptRoot 'sync-project-merge-history.ps1') -HistoryPath $hp -Repository ([string]$repoCfg.repository) -ProjectId ([string]$p.id) -Apply:$applyMode
                        if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
                    }
                    if ($p.ContainsKey('telemetryPath') -and -not [string]::IsNullOrWhiteSpace($p.telemetryPath)) {
                        $tp = [IO.Path]::GetFullPath($p.telemetryPath, $regFile.DirectoryName)
                        & (Join-Path $PSScriptRoot 'sync-project-ci-telemetry.ps1') -TelemetryPath $tp -Repository ([string]$repoCfg.repository) -ProjectId ([string]$p.id) -Apply:$applyMode
                        if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
                    }
                }
                break
            }
            default { Fail "DF_UNKNOWN_VIEWER_SUBCOMMAND:$sub" }
        }
        break
    }

    'mcp' {
        if ($rest.Count -lt 1) { Fail 'DF_MCP_SUBCOMMAND_REQUIRED' }
        $sub = ([string]$rest[0]).Trim().ToLowerInvariant()
        $subRest = @(if ($rest.Count -gt 1) { $rest[1..($rest.Count - 1)] })
        switch ($sub) {
            'start' {
                $parsed = Parse-CliTokens -Tokens $subRest -ValueFlags @('ProjectRoot', 'IndexPath', 'AuditLogPath', 'CallerProjectId', 'CallerRole')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
                $mcpArgs = @{ ProjectRoot = $ctx.ProjectRoot }
                if ($parsed.Values.Contains('IndexPath')) { $mcpArgs['IndexPath'] = [string]$parsed.Values['IndexPath'] }
                if ($parsed.Values.Contains('AuditLogPath')) { $mcpArgs['AuditLogPath'] = [string]$parsed.Values['AuditLogPath'] }
                if ($parsed.Values.Contains('CallerProjectId')) { $mcpArgs['CallerProjectId'] = [string]$parsed.Values['CallerProjectId'] }
                if ($parsed.Values.Contains('CallerRole')) { $mcpArgs['CallerRole'] = [string]$parsed.Values['CallerRole'] }
                & (Join-Path $PSScriptRoot 'df-mcp.ps1') @mcpArgs
                if ((Test-Path Variable:LASTEXITCODE) -and $LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
                break
            }
            'manifest' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('Json') -ValueFlags @('ProjectRoot')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
                $mcpEntry = (Join-Path $ctx.ProjectRoot 'scripts/df-mcp.ps1')
                $manifestProjectId = ''
                $etalonCandidates = @((Join-Path $ctx.ProjectRoot '.etalon.json'))
                $p1 = Split-Path -Parent $ctx.ProjectRoot
                if (-not [string]::IsNullOrWhiteSpace($p1) -and (Split-Path -Leaf $p1) -ceq '.worktrees') {
                    $adm = Split-Path -Parent $p1
                    if (-not [string]::IsNullOrWhiteSpace($adm)) { $etalonCandidates += (Join-Path $adm '.etalon.json') }
                }
                foreach ($etalonPath in $etalonCandidates) {
                    if (Test-Path -LiteralPath $etalonPath -PathType Leaf) {
                        try {
                            $etalonDoc = [IO.File]::ReadAllText($etalonPath, $utf8) | ConvertFrom-Json
                            foreach ($propName in @('projectId', 'project_id')) {
                                if ($etalonDoc.PSObject.Properties[$propName] -and -not [string]::IsNullOrWhiteSpace([string]$etalonDoc.$propName)) {
                                    $manifestProjectId = ([string]$etalonDoc.$propName).Trim()
                                    break
                                }
                            }
                            if (-not [string]::IsNullOrWhiteSpace($manifestProjectId)) { break }
                        } catch {}
                    }
                }
                if ([string]::IsNullOrWhiteSpace($manifestProjectId)) {
                    $catPath = Join-Path $ctx.ProjectRoot 'knowledge/catalog.json'
                    if (Test-Path -LiteralPath $catPath -PathType Leaf) {
                        try {
                            $catDoc = [IO.File]::ReadAllText($catPath, $utf8) | ConvertFrom-Json
                            if ($catDoc.PSObject.Properties['projectId'] -and -not [string]::IsNullOrWhiteSpace([string]$catDoc.projectId)) {
                                $manifestProjectId = ([string]$catDoc.projectId).Trim()
                            }
                        } catch {}
                    }
                }
                if ([string]::IsNullOrWhiteSpace($manifestProjectId)) {
                    $manifestProjectId = Split-Path -Leaf $ctx.ProjectRoot
                }
                $manifest = [ordered]@{
                    mcpServers = [ordered]@{
                        'df-studio' = [ordered]@{
                            command = 'pwsh'
                            args    = @(
                                '-NoLogo', '-NoProfile', '-NonInteractive',
                                '-File', $mcpEntry,
                                '-ProjectRoot', $ctx.ProjectRoot,
                                '-CallerProjectId', $manifestProjectId,
                                '-CallerRole', 'role:lead-ai'
                            )
                        }
                    }
                }
                Write-OutputResult -Data $manifest -AsJson:$true
                break
            }
            'smoke' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('Json') -ValueFlags @('ProjectRoot')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
                $mcpScript = Join-Path $PSScriptRoot 'df-mcp.ps1'
                $pwshExe = (Get-Process -Id $PID).Path
                Import-Module (Join-Path $PSScriptRoot 'lib/TempGuard.psm1') -ErrorAction Stop
                $smoke = New-DfOwnedTempDirectory -Prefix 'df-mcp-smoke'
                $smokeRoot = $smoke.Payload
                $sw = [Diagnostics.Stopwatch]::StartNew()
                $operationError = $null
                try {
                    $idxPath = Join-Path $smokeRoot 'kb.sqlite'
                    $audPath = Join-Path $smokeRoot 'mcp-audit.jsonl'
                    $psi = [Diagnostics.ProcessStartInfo]::new($pwshExe)
                    $psi.UseShellExecute = $false
                    $psi.RedirectStandardInput = $true
                    $psi.RedirectStandardOutput = $true
                    $psi.RedirectStandardError = $true
                    $psi.StandardOutputEncoding = $utf8
                    $psi.StandardErrorEncoding = $utf8
                    foreach ($k in @($psi.Environment.Keys)) {
                        if ($k.StartsWith('GIT_', [StringComparison]::OrdinalIgnoreCase)) { $null = $psi.Environment.Remove($k) }
                    }
                    $psi.Environment['GCM_INTERACTIVE'] = 'never'
                    foreach ($arg in @('-NoLogo', '-NoProfile', '-NonInteractive', '-File', $mcpScript, '-ProjectRoot', $ctx.ProjectRoot, '-IndexPath', $idxPath, '-AuditLogPath', $audPath)) {
                        $psi.ArgumentList.Add($arg)
                    }
                    $proc = [Diagnostics.Process]::Start($psi)
                    try {
                        $outTask = $proc.StandardOutput.ReadToEndAsync()
                        $errTask = $proc.StandardError.ReadToEndAsync()
                        $reqLines = @(
                            '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26"}}',
                            '{"jsonrpc":"2.0","method":"notifications/initialized"}',
                            '{"jsonrpc":"2.0","id":2,"method":"tools/list"}',
                            '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"project_brief","arguments":{}}}'
                        )
                        $writer = [IO.StreamWriter]::new($proc.StandardInput.BaseStream, $utf8)
                        foreach ($rl in $reqLines) { $writer.WriteLine($rl) }
                        $writer.Flush()
                        $writer.Dispose()
                        if (-not $proc.WaitForExit(30000)) {
                            try { if (-not $proc.HasExited) { $proc.Kill($true) } } catch {}
                            Fail 'DF_MCP_SMOKE_TIMEOUT'
                        }
                        $stdout = $outTask.GetAwaiter().GetResult()
                        $stderr = $errTask.GetAwaiter().GetResult()
                        $exitCode = $proc.ExitCode
                    } finally {
                        if (-not $proc.HasExited) { try { $proc.Kill($true) } catch {} }
                        $proc.Dispose()
                    }
                    $sw.Stop()
                    $replies = @($stdout.TrimEnd("`r", "`n") -split "`r?`n" | Where-Object { -not [string]::IsNullOrWhiteSpace($_) })
                    if ($exitCode -ne 0 -or -not [string]::IsNullOrWhiteSpace($stderr) -or $replies.Count -ne 3) {
                        Fail ("DF_MCP_SMOKE_FAILED:exit=$exitCode;replies=$($replies.Count)")
                    }
                    $initReply = $replies[0] | ConvertFrom-Json
                    $listReply = $replies[1] | ConvertFrom-Json
                    $briefReply = $replies[2] | ConvertFrom-Json
                    $toolNames = @($listReply.result.tools | ForEach-Object name)
                    if ($initReply.result.serverInfo.name -cne 'df-mcp' -or $briefReply.result.isError) {
                        Fail 'DF_MCP_SMOKE_PROTOCOL_MISMATCH'
                    }
                    $smokePayload = [ordered]@{
                        status          = 'pass'
                        serverName      = [string]$initReply.result.serverInfo.name
                        serverVersion   = [string]$initReply.result.serverInfo.version
                        protocolVersion = [string]$initReply.result.protocolVersion
                        toolCount       = $toolNames.Count
                        tools           = $toolNames
                        latencyMs       = [int][Math]::Round($sw.Elapsed.TotalMilliseconds)
                    }
                } catch {
                    $operationError = $_
                    throw
                } finally {
                    Remove-DfOwnedTempDirectory -Directory $smoke -PrimaryError $operationError
                }
                Write-OutputResult -Data $smokePayload -AsJson:([bool]$parsed.Switches['Json'])
                break
            }
            default { Fail "DF_UNKNOWN_MCP_SUBCOMMAND:$sub" }
        }
        break
    }

    'agents' {
        if ($rest.Count -lt 1) { Fail 'DF_AGENTS_SUBCOMMAND_REQUIRED' }
        $sub = ([string]$rest[0]).Trim().ToLowerInvariant()
        $subRest = @(if ($rest.Count -gt 1) { $rest[1..($rest.Count - 1)] })
        if ($sub -cne 'sync') { Fail "DF_UNKNOWN_AGENTS_SUBCOMMAND:$sub" }
        Import-Module (Join-Path $PSScriptRoot 'lib/DfMcp.psm1') -Force
        $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('DryRun', 'Json', 'IncludeHeadless') -ValueFlags @('ProjectRoot', 'OutDir')
        if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
        $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
        $syncArgs = @{ ProjectRoot = $ctx.ProjectRoot }
        if ($parsed.Values.Contains('OutDir')) { $syncArgs['OutDir'] = [string]$parsed.Values['OutDir'] }
        if ($parsed.Switches['DryRun']) { $syncArgs['DryRun'] = $true }
        if ($parsed.Switches['IncludeHeadless']) { $syncArgs['IncludeHeadless'] = $true }
        $res = Invoke-DfAgentsSync @syncArgs
        Write-OutputResult -Data $res -AsJson:([bool]$parsed.Switches['Json'])
        break
    }

    'new' {
        Import-Module (Join-Path $PSScriptRoot 'lib/ProjectFactory.psm1') -Force
        $newSwitchFlags = @('ListProfiles', 'ClientContour', 'DryRun', 'Json', 'Help', 'h')
        $newValueFlags = @('Name', 'Destination', 'Profiles', 'Tier', 'RiskProfile', 'NdaLevel', 'CiMode', 'ClientName', 'GitAuthorName', 'GitAuthorEmail', 'ProjectRoot', 'StartDate', 'PlannedTasks', 'PlannedHours', 'HoursPerDay', 'WorkDaysPerWeek', 'RateRub', 'PlannedAiUsd', 'RiskBufferPct', 'IdentityMode', 'PaletteMode', 'DesignArchetype')
        $parsed = Parse-CliTokens -Tokens $rest -SwitchFlags $newSwitchFlags -ValueFlags $newValueFlags
        if ($parsed.Switches['Help'] -or $parsed.Switches['h']) {
            $newHelp = [ordered]@{
                command = 'df new'
                usage   = 'df new -Name <name> -Destination <dir> -Profiles <csv> [-Tier L1|L2|L3] [-RiskProfile ...] [-ClientContour] [-DryRun] [-Json] | df new -ListProfiles [-Json]'
                flags   = @($newValueFlags + ($newSwitchFlags | Where-Object { $_ -notin @('Help', 'h') }))
            }
            Write-OutputResult -Data $newHelp -AsJson:([bool]$parsed.Switches['Json']) -HumanFormatter { param($h) "$($h.usage)`nFlags: $($h.flags -join ', ')" }
            break
        }
        if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
        $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
        if ($parsed.Switches['ListProfiles']) {
            $listRes = Get-DfProjectProfiles -ControlPlaneRoot $ctx.ProjectRoot
            Write-OutputResult -Data $listRes -AsJson:([bool]$parsed.Switches['Json'])
            break
        }
        foreach ($req in @('Name', 'Destination', 'Profiles')) {
            if (-not $parsed.Values.Contains($req)) { Fail "DF_NEW_MISSING:$req" }
        }
        $profList = @(([string]$parsed.Values['Profiles']).Split(',') | ForEach-Object { $_.Trim() } | Where-Object { $_ })
        $newArgs = @{
            ControlPlaneRoot = $ctx.ProjectRoot
            Name             = [string]$parsed.Values['Name']
            Destination      = [string]$parsed.Values['Destination']
            Profiles         = $profList
        }
        if ($parsed.Values.Contains('Tier')) { $newArgs['Tier'] = [string]$parsed.Values['Tier'] }
        if ($parsed.Values.Contains('RiskProfile')) { $newArgs['RiskProfile'] = [string]$parsed.Values['RiskProfile'] }
        if ($parsed.Values.Contains('NdaLevel')) { $newArgs['NdaLevel'] = [string]$parsed.Values['NdaLevel'] }
        if ($parsed.Values.Contains('CiMode')) { $newArgs['CiMode'] = [string]$parsed.Values['CiMode'] }
        if ($parsed.Values.Contains('ClientName')) { $newArgs['ClientName'] = [string]$parsed.Values['ClientName'] }
        if ($parsed.Values.Contains('IdentityMode')) { $newArgs['IdentityMode'] = [string]$parsed.Values['IdentityMode'] }
        if ($parsed.Values.Contains('PaletteMode')) { $newArgs['PaletteMode'] = [string]$parsed.Values['PaletteMode'] }
        if ($parsed.Values.Contains('DesignArchetype')) { $newArgs['DesignArchetype'] = [string]$parsed.Values['DesignArchetype'] }
        if ($parsed.Values.Contains('GitAuthorName')) { $newArgs['GitAuthorName'] = [string]$parsed.Values['GitAuthorName'] }
        if ($parsed.Values.Contains('GitAuthorEmail')) { $newArgs['GitAuthorEmail'] = [string]$parsed.Values['GitAuthorEmail'] }
        if ($parsed.Values.Contains('StartDate')) { $newArgs['StartDate'] = [string]$parsed.Values['StartDate'] }
        try {
            if ($parsed.Values.Contains('PlannedTasks')) { $newArgs['PlannedTasks'] = [int]$parsed.Values['PlannedTasks'] }
            if ($parsed.Values.Contains('PlannedHours')) { $newArgs['PlannedHours'] = [double]$parsed.Values['PlannedHours'] }
            if ($parsed.Values.Contains('HoursPerDay')) { $newArgs['HoursPerDay'] = [double]$parsed.Values['HoursPerDay'] }
            if ($parsed.Values.Contains('WorkDaysPerWeek')) { $newArgs['WorkDaysPerWeek'] = [int]$parsed.Values['WorkDaysPerWeek'] }
            if ($parsed.Values.Contains('RateRub')) { $newArgs['RateRub'] = [double]$parsed.Values['RateRub'] }
            if ($parsed.Values.Contains('PlannedAiUsd')) { $newArgs['PlannedAiUsd'] = [double]$parsed.Values['PlannedAiUsd'] }
            if ($parsed.Values.Contains('RiskBufferPct')) { $newArgs['RiskBufferPct'] = [double]$parsed.Values['RiskBufferPct'] }
        } catch {
            Fail 'FACTORY_INVALID_PLAN_PARAM'
        }
        if ($parsed.Switches['ClientContour']) { $newArgs['ClientContour'] = $true }
        if ($parsed.Switches['DryRun']) { $newArgs['DryRun'] = $true }
        $newRes = New-DfProject @newArgs
        Write-OutputResult -Data $newRes -AsJson:([bool]$parsed.Switches['Json'])
        break
    }

    'deps' {
        if ($rest.Count -lt 1) { Fail 'DF_DEPS_SUBCOMMAND_REQUIRED' }
        $sub = ([string]$rest[0]).Trim().ToLowerInvariant()
        $subRest = @(if ($rest.Count -gt 1) { $rest[1..($rest.Count - 1)] })
        Import-Module (Join-Path $PSScriptRoot 'lib/DepsAudit.psm1') -Force
        switch ($sub) {
            'audit' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('Json', 'ScanVulnerabilities') -ValueFlags @('ProjectRoot', 'Tier', 'SarifOutPath', 'ControlPlanePolicyPath')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                $auditArgs = @{ ProjectRoot = (Get-DepsProjectRoot $parsed.Values) }
                if ($parsed.Values.Contains('Tier')) { $auditArgs['Tier'] = [string]$parsed.Values['Tier'] }
                if ($parsed.Values.Contains('ControlPlanePolicyPath')) { $auditArgs['ControlPlanePolicyPath'] = [string]$parsed.Values['ControlPlanePolicyPath'] }
                if ($parsed.Switches['ScanVulnerabilities']) { $auditArgs['ScanVulnerabilities'] = $true }
                $res = Invoke-DfDepsAudit @auditArgs
                if ($parsed.Values.Contains('SarifOutPath')) {
                    $sarifRes = ConvertTo-DfSarifReport -AuditResult $res -OutPath ([string]$parsed.Values['SarifOutPath'])
                    $res | Add-Member -MemberType NoteProperty -Name 'sarifOutPath' -Value $sarifRes.outPath -Force
                    $res | Add-Member -MemberType NoteProperty -Name 'sarifSha256' -Value $sarifRes.sarifSha256 -Force
                }
                Write-OutputResult -Data $res -AsJson:([bool]$parsed.Switches['Json'])
                if ($res.status -ceq 'fail') { Fail 'DF_DEPS_AUDIT_FAILED' }
                break
            }
            'sbom' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('Json') -ValueFlags @('ProjectRoot', 'OutPath', 'ControlPlanePolicyPath')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                $sbomArgs = @{ ProjectRoot = (Get-DepsProjectRoot $parsed.Values) }
                if ($parsed.Values.Contains('OutPath')) { $sbomArgs['OutPath'] = [string]$parsed.Values['OutPath'] }
                if ($parsed.Values.Contains('ControlPlanePolicyPath')) { $sbomArgs['ControlPlanePolicyPath'] = [string]$parsed.Values['ControlPlanePolicyPath'] }
                $res = New-DfSbom @sbomArgs
                Write-OutputResult -Data $res -AsJson:([bool]$parsed.Switches['Json'])
                break
            }
            default { Fail "DF_UNKNOWN_DEPS_SUBCOMMAND:$sub" }
        }
        break
    }

    'profile' {
        if ($rest.Count -lt 1) { Fail 'DF_PROFILE_SUBCOMMAND_REQUIRED' }
        $sub = ([string]$rest[0]).Trim().ToLowerInvariant()
        $subRest = @(if ($rest.Count -gt 1) { $rest[1..($rest.Count - 1)] })
        Import-Module (Join-Path $PSScriptRoot 'lib/StudioProfile.psm1') -Force
        switch ($sub) {
            'list' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('Json') -ValueFlags @('VaultPath')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                if (-not $parsed.Values.Contains('VaultPath')) { Fail 'DF_PROFILE_MISSING:VaultPath' }
                $res = Get-DfStudioProfiles -VaultPath ([string]$parsed.Values['VaultPath'])
                Write-OutputResult -Data $res -AsJson:([bool]$parsed.Switches['Json'])
                break
            }
            'show' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('Json') -ValueFlags @('VaultPath', 'Id')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                foreach ($req in @('VaultPath', 'Id')) {
                    if (-not $parsed.Values.Contains($req)) { Fail "DF_PROFILE_MISSING:$req" }
                }
                $all = Get-DfStudioProfiles -VaultPath ([string]$parsed.Values['VaultPath'])
                $hit = @($all.profiles | Where-Object { [string]$_['id'] -ceq [string]$parsed.Values['Id'] } | Select-Object -First 1)
                if ($hit.Count -eq 0) { Fail ("PROFILE_NOT_FOUND:" + [string]$parsed.Values['Id']) }
                Write-OutputResult -Data $hit[0] -AsJson:([bool]$parsed.Switches['Json'])
                break
            }
            'add' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('Json') -ValueFlags @('VaultPath', 'Id', 'ClientName', 'Provider', 'GitAuthorName', 'GitAuthorEmail', 'SigningKeyRef', 'NdaLevel', 'DefaultTier')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                foreach ($req in @('VaultPath', 'Id', 'ClientName', 'Provider', 'GitAuthorName', 'GitAuthorEmail')) {
                    if (-not $parsed.Values.Contains($req)) { Fail "DF_PROFILE_MISSING:$req" }
                }
                $addArgs = @{
                    VaultPath      = [string]$parsed.Values['VaultPath']
                    Id             = [string]$parsed.Values['Id']
                    ClientName     = [string]$parsed.Values['ClientName']
                    Provider       = [string]$parsed.Values['Provider']
                    GitAuthorName  = [string]$parsed.Values['GitAuthorName']
                    GitAuthorEmail = [string]$parsed.Values['GitAuthorEmail']
                }
                if ($parsed.Values.Contains('SigningKeyRef')) { $addArgs['SigningKeyRef'] = [string]$parsed.Values['SigningKeyRef'] }
                if ($parsed.Values.Contains('NdaLevel')) { $addArgs['NdaLevel'] = [string]$parsed.Values['NdaLevel'] }
                if ($parsed.Values.Contains('DefaultTier')) { $addArgs['DefaultTier'] = [string]$parsed.Values['DefaultTier'] }
                $res = Add-DfStudioProfile @addArgs
                Write-OutputResult -Data $res -AsJson:([bool]$parsed.Switches['Json'])
                break
            }
            'apply' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('DryRun', 'Json') -ValueFlags @('VaultPath', 'Id', 'RepoPath')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                foreach ($req in @('VaultPath', 'Id', 'RepoPath')) {
                    if (-not $parsed.Values.Contains($req)) { Fail "DF_PROFILE_MISSING:$req" }
                }
                $appArgs = @{
                    VaultPath = [string]$parsed.Values['VaultPath']
                    ProfileId = [string]$parsed.Values['Id']
                    RepoPath  = [string]$parsed.Values['RepoPath']
                }
                if ($parsed.Switches['DryRun']) { $appArgs['DryRun'] = $true }
                $res = Invoke-DfProfileApply @appArgs
                Write-OutputResult -Data $res -AsJson:([bool]$parsed.Switches['Json'])
                break
            }
            'remove' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('Json') -ValueFlags @('VaultPath', 'Id')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                foreach ($req in @('VaultPath', 'Id')) {
                    if (-not $parsed.Values.Contains($req)) { Fail "DF_PROFILE_MISSING:$req" }
                }
                $res = Remove-DfStudioProfile -VaultPath ([string]$parsed.Values['VaultPath']) -Id ([string]$parsed.Values['Id'])
                Write-OutputResult -Data $res -AsJson:([bool]$parsed.Switches['Json'])
                break
            }
            default { Fail "DF_UNKNOWN_PROFILE_SUBCOMMAND:$sub" }
        }
        break
    }

    { $_ -in @('orch', 'ask', 'approve', 'desk') } {
        . (Join-Path $PSScriptRoot 'lib/DfCliDeskOrch.ps1')
        break
    }
    'design' {
        if ($rest.Count -lt 1) { Fail 'DF_DESIGN_SUBCOMMAND_REQUIRED' }
        $sub = $rest[0].ToLowerInvariant()
        $subRest = if ($rest.Count -gt 1) { @($rest[1..($rest.Count - 1)]) } else { @() }
        Import-Module (Join-Path $PSScriptRoot 'lib/DesignEngine.psm1') -Force
        $cpRoot = Split-Path -Parent $PSScriptRoot

        switch ($sub) {
            'tokens' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('Json') -ValueFlags @('Mode', 'TokensPath', 'Target', 'OutDir', 'ProjectRoot')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                $tokArgs = @{ ControlPlaneRoot = $cpRoot }
                if ($parsed.Values.Contains('Mode')) { $tokArgs['Mode'] = [string]$parsed.Values['Mode'] }
                if ($parsed.Values.Contains('TokensPath')) { $tokArgs['TokensPath'] = [string]$parsed.Values['TokensPath'] }
                if ($parsed.Values.Contains('Target')) { $tokArgs['Target'] = [string]$parsed.Values['Target'] }
                if ($parsed.Values.Contains('OutDir')) { $tokArgs['OutDir'] = [string]$parsed.Values['OutDir'] }
                $res = Invoke-DfDesignTokens @tokArgs
                Write-OutputResult -Data $res -AsJson:([bool]$parsed.Switches['Json'])
                if ($res.status -ceq 'fail') { Fail 'DF_DESIGN_TOKENS_FAILED' }
                break
            }
            'synthesize' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('Json') -ValueFlags @('ProjectId', 'Domain', 'IdentityMode', 'ProjectRoot')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                $synArgs = @{ ControlPlaneRoot = $cpRoot }
                if ($parsed.Values.Contains('ProjectId')) { $synArgs['ProjectId'] = [string]$parsed.Values['ProjectId'] }
                if ($parsed.Values.Contains('Domain')) { $synArgs['Domain'] = [string]$parsed.Values['Domain'] }
                if ($parsed.Values.Contains('IdentityMode')) { $synArgs['IdentityMode'] = [string]$parsed.Values['IdentityMode'] }
                $res = Invoke-DfDesignSynthesize @synArgs
                Write-OutputResult -Data $res -AsJson:([bool]$parsed.Switches['Json'])
                break
            }
            'themes' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('Json') -ValueFlags @('ProjectRoot')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                $res = Get-DfDesignThemes -ControlPlaneRoot $cpRoot
                Write-OutputResult -Data $res -AsJson:([bool]$parsed.Switches['Json'])
                break
            }
            'catalog' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('Json') -ValueFlags @('Query', 'ProjectRoot')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                if (-not $parsed.Values.Contains('Query')) { Fail 'DF_DESIGN_MISSING:Query' }
                $res = Search-DfDesignCatalog -ControlPlaneRoot $cpRoot -Query ([string]$parsed.Values['Query'])
                Write-OutputResult -Data $res -AsJson:([bool]$parsed.Switches['Json'])
                break
            }
            'audit' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('Strict', 'Json') -ValueFlags @('ProjectRoot', 'SarifOutPath')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
                $audArgs = @{ ControlPlaneRoot = $cpRoot; ProjectRoot = $ctx.ProjectRoot }
                if ($parsed.Switches['Strict']) { $audArgs['Strict'] = $true }
                if ($parsed.Values.Contains('SarifOutPath')) { $audArgs['SarifOutPath'] = [string]$parsed.Values['SarifOutPath'] }
                $res = Invoke-DfDesignAudit @audArgs
                Write-OutputResult -Data $res -AsJson:([bool]$parsed.Switches['Json'])
                if ($res.status -ceq 'fail') { Fail 'DF_DESIGN_AUDIT_FAILED' }
                break
            }
            'compile-dna' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('Json', 'IncludeFileContents') -ValueFlags @('DnaPath', 'Archetype', 'ProjectId', 'Targets', 'OutDir', 'ProjectRoot')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                $cmpArgs = @{ ControlPlaneRoot = $cpRoot }
                if ($parsed.Values.Contains('DnaPath')) {
                    $dnaFile = [string]$parsed.Values['DnaPath']
                    if (-not (Test-Path -LiteralPath $dnaFile -PathType Leaf)) { Fail "DF_DESIGN_DNA_NOT_FOUND:$dnaFile" }
                    $cmpArgs['DnaJson'] = [IO.File]::ReadAllText($dnaFile, $utf8)
                } elseif ($parsed.Values.Contains('Archetype')) {
                    $cmpArgs['Archetype'] = [string]$parsed.Values['Archetype']
                } else {
                    Fail 'DF_DESIGN_MISSING:DnaPath_or_Archetype'
                }
                if ($parsed.Values.Contains('ProjectId')) { $cmpArgs['ProjectId'] = [string]$parsed.Values['ProjectId'] }
                if ($parsed.Values.Contains('Targets')) { $cmpArgs['Targets'] = [string]$parsed.Values['Targets'] }
                if ($parsed.Values.Contains('OutDir')) { $cmpArgs['OutDir'] = [string]$parsed.Values['OutDir'] }
                if ($parsed.Switches['IncludeFileContents']) { $cmpArgs['IncludeFileContents'] = $true }
                $res = Invoke-DfDesignCompileDna @cmpArgs
                Write-OutputResult -Data $res -AsJson:([bool]$parsed.Switches['Json'])
                break
            }
            'registry' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('Json') -ValueFlags @('Category', 'Maturity', 'ProjectRoot')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                $regArgs = @{ ControlPlaneRoot = $cpRoot }
                if ($parsed.Values.Contains('Category')) { $regArgs['Category'] = [string]$parsed.Values['Category'] }
                if ($parsed.Values.Contains('Maturity')) { $regArgs['Maturity'] = [string]$parsed.Values['Maturity'] }
                $res = Get-DfDesignRegistry @regArgs
                Write-OutputResult -Data $res -AsJson:([bool]$parsed.Switches['Json'])
                break
            }
            'component' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('Json') -ValueFlags @('Component', 'Platform', 'ProjectRoot')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                if (-not $parsed.Values.Contains('Component')) { Fail 'DF_DESIGN_MISSING:Component' }
                $cmpArgs = @{
                    ControlPlaneRoot = $cpRoot
                    ComponentId      = [string]$parsed.Values['Component']
                }
                if ($parsed.Values.Contains('Platform')) { $cmpArgs['Platform'] = [string]$parsed.Values['Platform'] }
                $res = Get-DfDesignComponent @cmpArgs
                Write-OutputResult -Data $res -AsJson:([bool]$parsed.Switches['Json'])
                break
            }
            'add' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('Json', 'DryRun', 'Force') -ValueFlags @('Component', 'Platform', 'ProjectRoot')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                if (-not $parsed.Values.Contains('Component')) { Fail 'DF_DESIGN_MISSING:Component' }
                $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
                $addArgs = @{
                    ControlPlaneRoot = $cpRoot
                    ProjectRoot      = $ctx.ProjectRoot
                    ComponentId      = [string]$parsed.Values['Component']
                }
                if ($parsed.Values.Contains('Platform')) { $addArgs['Platform'] = [string]$parsed.Values['Platform'] }
                if ($parsed.Switches['DryRun']) { $addArgs['DryRun'] = $true }
                if ($parsed.Switches['Force']) { $addArgs['Force'] = $true }
                $res = Install-DfDesignComponent @addArgs
                Write-OutputResult -Data $res -AsJson:([bool]$parsed.Switches['Json'])
                break
            }
            'fix' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('Json', 'DryRun') -ValueFlags @('TargetPath', 'ProjectRoot')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
                $fixArgs = @{ ControlPlaneRoot = $cpRoot; ProjectRoot = $ctx.ProjectRoot }
                if ($parsed.Values.Contains('TargetPath')) { $fixArgs['TargetPath'] = [string]$parsed.Values['TargetPath'] }
                if ($parsed.Switches['DryRun']) { $fixArgs['DryRun'] = $true }
                $res = Invoke-DfDesignFix @fixArgs
                Write-OutputResult -Data $res -AsJson:([bool]$parsed.Switches['Json'])
                break
            }
            'visual-gate' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('Json', 'RequireBrowser') -ValueFlags @('Url', 'HtmlPath', 'FixturePath', 'Matrix', 'OutPath', 'BriefRev', 'ProjectRoot')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                $ctx = Resolve-ProjectContext $parsed.Values['ProjectRoot']
                $vgArgs = @{ ControlPlaneRoot = $cpRoot; ProjectRoot = $ctx.ProjectRoot }
                if ($parsed.Values.Contains('Url')) { $vgArgs['Url'] = [string]$parsed.Values['Url'] }
                if ($parsed.Values.Contains('HtmlPath')) { $vgArgs['HtmlPath'] = [string]$parsed.Values['HtmlPath'] }
                if ($parsed.Values.Contains('FixturePath')) { $vgArgs['FixturePath'] = [string]$parsed.Values['FixturePath'] }
                if ($parsed.Values.Contains('Matrix')) { $vgArgs['Matrix'] = [string]$parsed.Values['Matrix'] }
                if ($parsed.Values.Contains('OutPath')) { $vgArgs['OutPath'] = [string]$parsed.Values['OutPath'] }
                if ($parsed.Values.Contains('BriefRev')) { $vgArgs['BriefRev'] = [string]$parsed.Values['BriefRev'] }
                if ($parsed.Switches['RequireBrowser']) { $vgArgs['RequireBrowser'] = $true }
                $res = Invoke-DfDesignVisualGate @vgArgs
                Write-OutputResult -Data $res -AsJson:([bool]$parsed.Switches['Json'])
                if ($res.exitCode -ne 0) { Fail "DF_DESIGN_VISUAL_GATE_EXIT:$($res.exitCode)" }
                break
            }
            'import-variables' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('Json', 'DryRun', 'PreviewChanges') -ValueFlags @('InPath', 'BasePath', 'OutPath', 'ProjectRoot')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                if (-not $parsed.Values.Contains('InPath')) { Fail 'DF_DESIGN_MISSING:InPath' }
                $impArgs = @{ ControlPlaneRoot = $cpRoot; InPath = [string]$parsed.Values['InPath'] }
                if ($parsed.Values.Contains('BasePath')) { $impArgs['BasePath'] = [string]$parsed.Values['BasePath'] }
                if ($parsed.Values.Contains('OutPath')) { $impArgs['OutPath'] = [string]$parsed.Values['OutPath'] }
                if ($parsed.Switches['DryRun']) { $impArgs['DryRun'] = $true }
                if ($parsed.Switches['PreviewChanges']) { $impArgs['PreviewChanges'] = $true }
                $res = Invoke-DfDesignImportVariables @impArgs
                if ($parsed.Switches['PreviewChanges']) {
                    Write-OutputResult -Data $res -AsJson:$true -JsonDepth 100
                } else {
                    Write-OutputResult -Data $res -AsJson:([bool]$parsed.Switches['Json'])
                }
                if (-not $res.ok) {
                    if ($res.errors -match '^VARIABLES_IMPORT_') { Fail 'DF_DESIGN_IMPORT_VARIABLES_INVALID_INPUT' }
                    Fail 'DF_DESIGN_IMPORT_VARIABLES_CONTRAST_FAILED'
                }
                break
            }
            'study' {
                $parsed = Parse-CliTokens -Tokens $subRest -SwitchFlags @('Json') -ValueFlags @('TargetPath', 'ProjectId', 'ProjectRoot')
                if ($parsed.Positionals.Count -gt 0) { Fail "DF_UNEXPECTED_ARGS:$($parsed.Positionals -join ',')" }
                if (-not $parsed.Values.Contains('TargetPath')) { Fail 'DF_DESIGN_MISSING:TargetPath' }
                $stArgs = @{ ControlPlaneRoot = $cpRoot; TargetPath = [string]$parsed.Values['TargetPath'] }
                if ($parsed.Values.Contains('ProjectId')) { $stArgs['ProjectId'] = [string]$parsed.Values['ProjectId'] }
                $res = Invoke-DfDesignStudy @stArgs
                Write-OutputResult -Data $res -AsJson:([bool]$parsed.Switches['Json'])
                break
            }
            default { Fail "DF_UNKNOWN_DESIGN_SUBCOMMAND:$sub" }
        }
        break
    }

    default { Fail "DF_UNKNOWN_COMMAND:$commandKey" }
}
