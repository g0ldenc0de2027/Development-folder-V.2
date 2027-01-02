#Requires -Version 7.6
[CmdletBinding()]
param([string]$TempRoot = [IO.Path]::GetTempPath())

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$env:DF_SKIP_JOURNAL_HOOK = '1'

$repoRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
. (Join-Path $repoRoot 'tests/git-fixture-temp.ps1')
Assert-GitFixtureTempRoot $TempRoot
. (Join-Path $repoRoot 'scripts/ide-cache.ps1')
$processEnvironment = [Environment]::GetEnvironmentVariables('Process')
$emptyGitContext = @(
    foreach ($name in @('GIT_DIR','GIT_WORK_TREE','GIT_INDEX_FILE','GIT_PREFIX','GIT_COMMON_DIR','GIT_OBJECT_DIRECTORY','GIT_ALTERNATE_OBJECT_DIRECTORIES','GIT_NAMESPACE','GIT_CEILING_DIRECTORIES','GIT_DISCOVERY_ACROSS_FILESYSTEM')) {
        if ($processEnvironment.Contains($name) -and [string]::IsNullOrEmpty([string]$processEnvironment[$name])) {
            $name
        }
    }
)
if ($emptyGitContext.Count -gt 0) {
    throw ('Invalid empty Git context variables remain in process: ' + ($emptyGitContext -join ','))
}
$workflowPath = Join-Path $repoRoot '.github/workflows/quality-gate.yml'
$workflow = Get-Content -LiteralPath $workflowPath -Raw
$actionsPolicy = Get-Content -LiteralPath (Join-Path $repoRoot 'config/github/actions-policy.json') -Raw | ConvertFrom-Json
$tools = Get-Content -LiteralPath (Join-Path $repoRoot 'config/security/tools.json') -Raw | ConvertFrom-Json
$developmentGuide = Get-Content -LiteralPath (Join-Path $repoRoot 'docs/development.md') -Raw
$runtimeVerifier = Get-Content -LiteralPath (Join-Path $repoRoot 'scripts/verify-runtime.ps1') -Raw
$qualityGateSource = Get-Content -LiteralPath (Join-Path $repoRoot 'scripts/quality-gate.ps1') -Raw
$kbCliSource = Get-Content -LiteralPath (Join-Path $repoRoot 'scripts/kb.ps1') -Raw
$agentsPolicy = Get-Content -LiteralPath (Join-Path $repoRoot 'AGENTS.md') -Raw
$readme = Get-Content -LiteralPath (Join-Path $repoRoot 'README.md') -Raw
$projectSpec = Get-Content -LiteralPath (Join-Path $repoRoot 'spec/ТЗ.md') -Raw
$kbSpec = Get-Content -LiteralPath (Join-Path $repoRoot 'spec/local-knowledge.md') -Raw
$runtimePolicy = Get-Content -LiteralPath (Join-Path $repoRoot 'config/runtime-support.json') -Raw | ConvertFrom-Json
$scopeVerifierSource = Get-Content -LiteralPath (Join-Path $repoRoot 'scripts/verify-task-scope.ps1') -Raw
if ($scopeVerifierSource -notmatch '(?m)^#Requires -Version 7\.6$' -or $scopeVerifierSource -notmatch 'verify-runtime\.ps1' -or $scopeVerifierSource -notmatch 'core\.quotepath=false') {
    throw 'Task scope guard must share the runtime baseline and preserve raw Unicode paths'
}
$scopeUnicodeLetterMarker = [string][char]92 + 'p{L}'
$scopeUnicodeMarkMarker = [string][char]92 + 'p{M}'
$scopeUnicodeNumberMarker = [string][char]92 + 'p{N}'
if (-not $scopeVerifierSource.Contains($scopeUnicodeLetterMarker) -or -not $scopeVerifierSource.Contains($scopeUnicodeMarkMarker) -or -not $scopeVerifierSource.Contains($scopeUnicodeNumberMarker)) {
    throw 'Task scope validator must accept Unicode letters and combining marks in relative paths'
}
$releasePairs = @($runtimePolicy.developerHost.supportedWindowsReleases | ForEach-Object { '{0}:{1}' -f $_.displayVersion, $_.build })
if (
    $runtimePolicy.schemaVersion -ne 1 -or
    $runtimePolicy.developerHost.architecture -ne 'X64' -or
    $runtimePolicy.developerHost.productType -ne 'WinNT' -or
    $runtimePolicy.developerHost.installationType -ne 'Client' -or
    $runtimePolicy.developerHost.releaseBranch -ne 'ge_release' -or
    $runtimePolicy.powerShell.channel -ne 'LTS' -or
    $runtimePolicy.powerShell.major -ne 7 -or
    $runtimePolicy.powerShell.minor -ne 6 -or
    $runtimePolicy.powerShell.minimumVersion -ne '7.6.10' -or
    ($releasePairs -join ',') -ne '26H2:26300' -or
    $runtimePolicy.ci.powerShell.version -ne $runtimePolicy.powerShell.minimumVersion -or
    $runtimePolicy.ci.powerShell.asset -ne 'PowerShell-7.6.10-win-x64.zip' -or
    $runtimePolicy.ci.powerShell.downloadUrl -ne 'https://github.com/PowerShell/PowerShell/releases/download/v7.6.10/PowerShell-7.6.10-win-x64.zip' -or
    $runtimePolicy.ci.powerShell.sha256 -ne '7D871531806EB1646264E4BBABD9F0C30C23355591BC756BB9909448C29AE166' -or
    $runtimePolicy.ci.provider -ne 'GitHub Actions' -or
    $runtimePolicy.ci.runner -ne 'windows-2025' -or
    $runtimePolicy.ci.productType -ne 'ServerNT' -or
    $runtimePolicy.ci.build -ne 26100
) {
    throw 'Runtime support policy must pin current PowerShell LTS and only the verified Windows GA release/build pairs'
}
if (
    $runtimeVerifier -notmatch '(?m)^#Requires -Version 7\.6$' -or
    $runtimeVerifier -notmatch 'runtime-support\.json' -or
    $runtimeVerifier -notmatch 'OSArchitecture' -or
    $runtimeVerifier -notmatch 'DisplayVersion' -or
    $runtimeVerifier -notmatch 'BuildBranch' -or
    $runtimeVerifier -notmatch 'InstallationType' -or
    $runtimeVerifier -notmatch '\$build -ne \[int\]\$policy\.ci\.build' -or
    $runtimeVerifier -match '\$PSVersionTable\[[''"]Prerelease[''"]\]' -or
    $runtimeVerifier -notmatch '\$version\.PreReleaseLabel' -or
    $runtimeVerifier -notmatch 'SemanticVersion'
) {
    throw 'Runtime verifier must enforce the shared PowerShell, SemVer PreReleaseLabel, OS release, branch, architecture, and exact CI baseline'
}
foreach ($blockedPreRelease in @('7.6.10-rc.1', '7.6.11-rc.1')) {
    $parsedPreRelease = [System.Management.Automation.SemanticVersion]::Parse($blockedPreRelease)
    if ([string]::IsNullOrWhiteSpace([string]$parsedPreRelease.PreReleaseLabel)) {
        throw "SemanticVersion must expose PreReleaseLabel for prerelease build: $blockedPreRelease"
    }
}
$developerModeOffset = $runtimeVerifier.IndexOf("    'developer' {", [StringComparison]::Ordinal)
$ciModeOffset = $runtimeVerifier.IndexOf("    'ci' {", [StringComparison]::Ordinal)
if ($developerModeOffset -lt 0 -or $ciModeOffset -le $developerModeOffset) {
    throw 'Runtime verifier must keep developer and CI platform probes separate'
}
$developerModeSource = $runtimeVerifier.Substring($developerModeOffset, $ciModeOffset - $developerModeOffset)
$ciCaseMatch = [regex]::Match($runtimeVerifier, "(?ms)^    'ci' \{(?<body>.*?)^    \}\r?\n\}")
if (-not $ciCaseMatch.Success) {
    throw 'Runtime verifier must contain a bounded CI mode case'
}
$ciModeSource = $ciCaseMatch.Groups['body'].Value
if (
    $developerModeSource -notmatch 'DisplayVersion, CurrentBuildNumber, UBR, BuildBranch, InstallationType' -or
    $ciModeSource -notmatch 'CurrentBuildNumber' -or
    $ciModeSource -match 'DisplayVersion|UBR|BuildBranch|InstallationType'
) {
    throw 'CI runtime probe must not require Windows client-only registry fields'
}
if ($qualityGateSource -notmatch 'verify-runtime\.ps1' -or $kbCliSource -notmatch '(?m)^#Requires -Version 7\.6$' -or $kbCliSource -notmatch 'verify-runtime\.ps1') {
    throw 'Quality gate and KB CLI must share the runtime verifier and require PowerShell 7.6'
}
if (
    $workflow -notmatch 'runs-on: windows-2025' -or
    $workflow -notmatch 'verify-runtime\.ps1 -Mode ci' -or
    $workflow -notmatch 'download-ci-powershell\.ps1[^\r\n]+-Sha256 \$ciPowerShell\.sha256' -or
    $workflow -notmatch '\$env:PATH = \(Split-Path -Parent \$pwshExecutable\)' -or
    $workflow -notmatch '(?m)^\s*-\s*name:\s*Verify pull request task scope and commit identity\s*$' -or
    $workflow -notmatch 'verify-task-scope\.ps1[^\r\n]*-AllowDetachedCi' -or
    $workflow -notmatch 'Assert-GitCommitIdentity[^\r\n]*-AllowGitHubMergeCommitter' -or
    $workflow -notmatch 'quality-gate\.ps1'
) {
    throw 'Hosted CI must use the Windows Server 2025 runner, a SHA-256-verified pinned PowerShell runtime, and pull_request task scope and commit identity checks'
}
$downloadIndex = $workflow.IndexOf('& ./scripts/github/download-ci-powershell.ps1', [StringComparison]::Ordinal)
$expandIndex = $workflow.IndexOf('Expand-Archive -LiteralPath $archivePath', [StringComparison]::Ordinal)
if ($downloadIndex -lt 0 -or $expandIndex -le $downloadIndex) {
    throw 'Hosted CI archive must be downloaded and verified before extraction'
}
& (Join-Path $PSScriptRoot 'ci-powershell-download-fixture.ps1') -TempRoot $TempRoot

if ($qualityGateSource -notmatch '(?m)^    & .*verify-npm-lockfiles\.ps1.*-ProjectRoot \$repoRoot') {
    throw 'Full gate must verify npm lockfiles'
}
if ($qualityGateSource -notmatch '(?m)^    & .*verify-npm-quarantine\.ps1.*-PackageRoot \$managedNpmPackages') {
    throw 'Full gate must verify the effective npm release quarantine'
}
$lockVerifier = Join-Path $repoRoot 'scripts/verify-npm-lockfiles.ps1'
$lockFixture = Join-Path $TempRoot ('npm-lock-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
New-GitFixtureTempDirectory $lockFixture
try {
    foreach ($name in @('desktop', 'orchestrator', 'control-center')) {
        [void][IO.Directory]::CreateDirectory((Join-Path $lockFixture $name))
        [IO.File]::WriteAllText((Join-Path $lockFixture "$name/package.json"), '{}')
        [IO.File]::WriteAllText((Join-Path $lockFixture "$name/package-lock.json"), '{"lockfileVersion":3,"packages":{"":{}}}')
    }
    $desktopManifestPath = Join-Path $lockFixture 'desktop/package.json'
    $desktopLockPath = Join-Path $lockFixture 'desktop/package-lock.json'
    $dependencies = @{ 'fixture-local-package' = '1.0.0' }
    $digest = 'sha512-' + [Convert]::ToBase64String([Security.Cryptography.SHA512]::HashData([byte[]]@(4, 2)))
    $lockWithDependency = @{
        lockfileVersion = 3
        packages = @{
            '' = @{ dependencies = $dependencies }
            'node_modules/fixture-local-package' = @{ version = '1.0.0'; integrity = $digest }
        }
    }
    $validLock = $lockWithDependency | ConvertTo-Json -Depth 10
    $lockWithDependency.packages['node_modules/fixture-transitive-package'] = @{ version = '1.0.0' }
    $missingTransitiveIntegrity = $lockWithDependency | ConvertTo-Json -Depth 10
    $fixtureManifest = @{ dependencies = $dependencies } | ConvertTo-Json -Depth 10
    $fixtures = @(
        @{ Manifest = '{}'; Lock = '{"lockfileVersion":3,"packages":{"":{}}}'; Expected = '' }
        @{ Manifest = $fixtureManifest; Lock = '{"lockfileVersion":3,"packages":{"":{}}}'; Expected = 'NPM_LOCK_MANIFEST_MISMATCH' }
        @{ Manifest = $fixtureManifest; Lock = $validLock; Expected = '' }
        @{ Manifest = $fixtureManifest; Lock = $missingTransitiveIntegrity; Expected = 'NPM_LOCK_INTEGRITY_INVALID' }
        @{ Manifest = $fixtureManifest; Lock = $validLock.Replace($digest,''); Expected = 'NPM_LOCK_INTEGRITY_INVALID' }
        @{ Manifest = $fixtureManifest; Lock = $validLock.Replace($digest,'sha512-AA=='); Expected = 'NPM_LOCK_INTEGRITY_INVALID' }
    )
    foreach ($case in $fixtures) {
        [IO.File]::WriteAllText($desktopManifestPath,$case.Manifest)
        [IO.File]::WriteAllText($desktopLockPath,$case.Lock)
        $problem = ''
        try { $null = & $lockVerifier -ProjectRoot $lockFixture } catch { $problem = $_.Exception.Message }
        if ((!$case.Expected -and $problem) -or ($case.Expected -and $problem -notlike "$($case.Expected):*")) {
            throw "Unexpected npm lockfile result. Expected: $($case.Expected). Actual: $problem"
        }
    }
    $quarantineVerifier = Join-Path $repoRoot 'scripts/verify-npm-quarantine.ps1'
    $qPkg = Join-Path $lockFixture 'quarantine-bad'
    [void][IO.Directory]::CreateDirectory($qPkg)
    [IO.File]::WriteAllText((Join-Path $qPkg '.npmrc'), "min-release-age=3`n")
    $qErr = ''
    try { $null = & $quarantineVerifier -PackageRoot @($qPkg) } catch { $qErr = $_.Exception.Message }
    if ($qErr -notlike 'NPM_QUARANTINE_INACTIVE:*') {
        throw "Expected NPM_QUARANTINE_INACTIVE for min-release-age=3, got: $qErr"
    }
    [IO.File]::WriteAllText((Join-Path $qPkg '.npmrc'), "min-release-age=7`nbefore=2026-01-01`n")
    $qOver = ''
    try { $null = & $quarantineVerifier -PackageRoot @($qPkg) } catch { $qOver = $_.Exception.Message }
    if ($qOver -notlike 'NPM_QUARANTINE_OVERRIDE:*') {
        throw "Expected NPM_QUARANTINE_OVERRIDE for before override, got: $qOver"
    }
    Write-Output 'PASS: npm lock and quarantine checks validate manifests, SHA integrity, and release-age policy'
} finally {
    Remove-GitFixtureTempDirectory $lockFixture
}

foreach ($supportDocument in @($agentsPolicy, $readme, $developmentGuide, $projectSpec, $kbSpec)) {
    if (
        $supportDocument -notmatch 'Windows 11 x64' -or
        $supportDocument -notmatch '26H2' -or
        $supportDocument -notmatch '7\.6\.10'
    ) {
        throw 'Every authoritative support document must state the verified Windows 11 GA release and PowerShell 7.6.10 baseline'
    }
}
if (
    $developmentGuide -notmatch '(?s)Не входят в матрицу разработчика: Windows 10.*?Windows Server 2025 x64' -or
    $developmentGuide -match '26200 или новее|26200\+'
) {
    throw 'Developer guide must exclude broad build ranges and distinguish Windows Server CI from supported GA hosts'
}
if ($developmentGuide -notmatch '(?m)^\s+pwsh -NoProfile -File scripts/github/verify-settings\.ps1 -RequireStatusCheck\s*$') {
    throw 'Developer guide must show the live verifier in required-status mode'
}
$ruleset = Get-Content -LiteralPath (Join-Path $repoRoot 'config/github/main-ruleset.json') -Raw | ConvertFrom-Json
$roadmap = Get-Content -LiteralPath (Join-Path $repoRoot 'docs/roadmap.md') -Raw
$foundationRoadmap = ($roadmap -split '(?m)^## Этап 1')[0]
if ($foundationRoadmap -match '(?m)^\s*-\s*\[\s\]') {
    throw 'GitHub foundation roadmap still contains unchecked bootstrap steps'
}
$settingsVerifier = Get-Content -LiteralPath (Join-Path $repoRoot 'scripts/github/verify-settings.ps1') -Raw
if (
    $settingsVerifier -notmatch 'gh api --hostname github\.com user --jq \.login' -or
    $settingsVerifier -notmatch 'dependencyGraphVerification' -or
    $settingsVerifier -notmatch 'dependency-graph/sbom' -or
    $settingsVerifier -notmatch 'sbom\.spdxVersion' -or
    $settingsVerifier -notmatch 'requiresRepositoryPackage'
) {
    throw 'Live GitHub verifier must fail closed on authentication gaps and directly verify the dependency graph SBOM'
}
foreach ($ruleParameter in @(
    'dismiss_stale_reviews_on_push',
    'required_reviewers',
    'require_code_owner_review',
    'require_last_push_approval',
    'require_extra_approval_for_unattributed_changes'
)) {
    if ($settingsVerifier -notmatch [regex]::Escape($ruleParameter)) {
        throw "Live GitHub verifier does not compare pull-request parameter $ruleParameter"
    }
}
$prePushHook = Get-Content -LiteralPath (Join-Path $repoRoot '.githooks/pre-push') -Raw
if ($prePushHook -notmatch 'read -r local_ref local_sha remote_ref remote_sha' -or -not $prePushHook.Contains('-PushRange')) {
    throw 'Pre-push hook must pass Git-provided ref update ranges to the secret scan'
}
if (
    -not $prePushHook.Contains('parse_task_ref()') -or
    -not $prePushHook.Contains('[ "${#task_digits}" -ge 3 ]') -or
    -not $prePushHook.Contains('task_id=T-$task_digits') -or
    -not $prePushHook.Contains('*[!a-z0-9-]*') -or
    -not $prePushHook.Contains('*--*') -or
    $prePushHook.Contains('task_id=${task_branch%${task_branch#?????}}')
) {
    throw 'Pre-push hook must parse variable-width task IDs and validate the optional lowercase slug before scope checks'
}
$directorySeparatorClass = '[/\x5c]'
$excludedRepositoryPathPattern = '(^|' + $directorySeparatorClass + ')(\.git|\.worktrees|\.work|\.manus|temp)(' + $directorySeparatorClass + '|$)'
$simulatedWorktreeRoot = Join-Path $repoRoot '.worktrees/T-SIMULATED'
$expectedWorktreeScript = Join-Path $simulatedWorktreeRoot 'scripts/quality-gate.ps1'
$nestedWorktreeScript = Join-Path $simulatedWorktreeRoot '.worktrees/T-OTHER/scripts/quality-gate.ps1'
$workScratchScript = Join-Path $repoRoot '.work/T-SCRATCH/scripts/quality-gate.ps1'
$manusScratchDocument = Join-Path $repoRoot '.manus/T-SCRATCH/private.md'
$workflowsScript = Join-Path $repoRoot '.workflows/scripts/quality-gate.ps1'
$manuscriptDocument = Join-Path $repoRoot '.manuscript/private.md'
$expectedRelativePath = [System.IO.Path]::GetRelativePath($simulatedWorktreeRoot, $expectedWorktreeScript)
$nestedRelativePath = [System.IO.Path]::GetRelativePath($simulatedWorktreeRoot, $nestedWorktreeScript)
$workScratchRelativePath = [System.IO.Path]::GetRelativePath($repoRoot, $workScratchScript)
$manusScratchRelativePath = [System.IO.Path]::GetRelativePath($repoRoot, $manusScratchDocument)
$workflowsRelativePath = [System.IO.Path]::GetRelativePath($repoRoot, $workflowsScript)
$manuscriptRelativePath = [System.IO.Path]::GetRelativePath($repoRoot, $manuscriptDocument)
if (
    $expectedRelativePath -match $excludedRepositoryPathPattern -or
    $nestedRelativePath -notmatch $excludedRepositoryPathPattern -or
    $workScratchRelativePath -notmatch $excludedRepositoryPathPattern -or
    $manusScratchRelativePath -notmatch $excludedRepositoryPathPattern -or
    $workflowsRelativePath -match $excludedRepositoryPathPattern -or
    $manuscriptRelativePath -match $excludedRepositoryPathPattern
) {
    throw 'Repository scanner path fixtures must exclude exact local scratch directories without matching similarly named paths'
}
foreach ($scratchPath in @('.work/T-SCRATCH/private.md', '.manus/T-SCRATCH/private.md')) {
    & git -C $repoRoot check-ignore --quiet -- $scratchPath 2>$null
    $ignoreExit = $LASTEXITCODE
    if ($ignoreExit -ne 0) {
        $ignoreEvidence = @(& git -C $repoRoot check-ignore -v -- $scratchPath 2>&1)
        $ignoreDiagnostic = ($ignoreEvidence -join ' ').Trim()
        $gitEnvironment = [Environment]::GetEnvironmentVariables('Process')
        $gitEnvironmentState = @(
            foreach ($name in @('GIT_DIR','GIT_WORK_TREE','GIT_INDEX_FILE','GIT_PREFIX','GIT_COMMON_DIR','GIT_OBJECT_DIRECTORY','GIT_ALTERNATE_OBJECT_DIRECTORIES','GIT_NAMESPACE','GIT_CEILING_DIRECTORIES','GIT_DISCOVERY_ACROSS_FILESYSTEM')) {
                if ($gitEnvironment.Contains($name)) {
                    $value = [string]$gitEnvironment[$name]
                    $state = if ($value.Length -eq 0) { 'EMPTY' } else { 'SET' }
                } else {
                    $state = 'UNSET'
                }
                $name + '=' + $state
            }
        ) -join ','
        $gitProbe = @(& git -C $repoRoot rev-parse --is-inside-work-tree 2>&1)
        $gitProbeExit = $LASTEXITCODE
        throw ('Git must ignore local scratch path ' + $scratchPath + ' (exit ' + $ignoreExit + '; repo ' + $repoRoot + '; evidence ' + $ignoreDiagnostic + '; env ' + $gitEnvironmentState + '; repo probe exit ' + $gitProbeExit + ': ' + ($gitProbe -join ' ') + ')')
    }
}
foreach ($nearMatchPath in @('.workflows/keep.md', '.manuscript/keep.md')) {
    & git -C $repoRoot check-ignore --quiet -- $nearMatchPath 2>$null
    if ($LASTEXITCODE -eq 0) { throw ('Git ignore must not match the similar directory ' + $nearMatchPath) }
}
$trackedScratchFiles = @(& git -C $repoRoot ls-files --cached -- .work/ .manus/)
if ($LASTEXITCODE -ne 0 -or $trackedScratchFiles.Count -gt 0) {
    throw 'Local scratch paths must not contain tracked files'
}
$qualityGate = Get-Content -LiteralPath (Join-Path $repoRoot 'scripts/quality-gate.ps1') -Raw
$gateAst = [System.Management.Automation.Language.Parser]::ParseInput($qualityGate, [ref]$null, [ref]$null)
$scanAssignments = @($gateAst.FindAll({
    param($node)
    $node -is [System.Management.Automation.Language.AssignmentStatementAst] -and
        $node.Left.Extent.Text -ieq '$scriptFiles'
}, $true))
if ($scanAssignments.Count -ne 1) { throw 'Expected one PowerShell scan input assignment' }
$scanAssignment = $scanAssignments[0]
$scanExpression = $scanAssignment.Right
if ($scanAssignment.Parent.Parent -isnot [System.Management.Automation.Language.TryStatementAst] -or
    $scanExpression -isnot [System.Management.Automation.Language.CommandExpressionAst] -or
    $scanExpression.Expression -isnot [System.Management.Automation.Language.ArrayExpressionAst]) {
    throw 'PowerShell scan input must be assigned directly in the gate try block'
}
$scanStatements = $scanExpression.Expression.SubExpression.Statements
if ($scanStatements.Count -ne 1 -or
    $scanStatements[0] -isnot [System.Management.Automation.Language.PipelineAst] -or
    $scanStatements[0].PipelineElements[0] -isnot [System.Management.Automation.Language.CommandAst] -or
    $scanStatements[0].PipelineElements[0].GetCommandName() -ine 'Get-ProjectFiles') {
    throw 'PowerShell scan input must start with Get-ProjectFiles'
}
$qualityGatePathSeparatorClass = '[' + ([string][char]92 * 2) + '/]'
$qualityGateExclusionPattern = '(^|' + $qualityGatePathSeparatorClass + ')(\.git|\.worktrees|\.work|\.manus|temp)(' + $qualityGatePathSeparatorClass + '|$)'
$taskScopeRegressionSource = Get-Content -LiteralPath (Join-Path $repoRoot 'tests/task-scope-regressions.ps1') -Raw
$expectedPathFilterSource = '$relativePath -notmatch ' + [char]39 + $qualityGateExclusionPattern + [char]39
if (
    -not $qualityGate.Contains('[System.IO.Path]::GetRelativePath($repoRoot, $_.FullName)') -or
    -not $qualityGate.Contains($expectedPathFilterSource) -or
    -not $qualityGate.Contains('[string]$TemporaryRoot = [System.IO.Path]::GetTempPath()') -or
    ([regex]::Matches($qualityGate, 'Assert-TemporaryRootOutsideRepository')).Count -lt 2 -or
    -not $qualityGate.Contains('Get-ChildItem Env: | Where-Object { $_.Name -match ''^GIT_'' }') -or
    -not $taskScopeRegressionSource.Contains('Task scope regression TempRoot must be outside every Git repository') -or
    -not $taskScopeRegressionSource.Contains('GitConfigFingerprint') -or
    -not $taskScopeRegressionSource.Contains('Synthetic Git fixture commit inherited untrusted identity overrides.') -or
    -not $taskScopeRegressionSource.Contains('Unsanitized dynamic GIT_CONFIG_* poison failed its control check.') -or
    -not $taskScopeRegressionSource.Contains('$sourceStateAfter.GitConfigFingerprint -cne $sourceStateBefore.GitConfigFingerprint') -or
    $qualityGate -notmatch 'if \(\$scriptFiles\.Count -eq 0\)'
) {
    throw 'Quality gate must use relative worktree path exclusions and fail when no scripts are scanned'
}
$scopeRegressionPwsh = (Get-Command pwsh -ErrorAction Stop).Source
$previousOutputEncoding = [Console]::OutputEncoding
try {
    [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
    $gitCommonDirectory = ((& git -C $repoRoot rev-parse --path-format=absolute --git-common-dir 2>$null) -join '').Trim()
    $gitCommonDirectoryExit = $LASTEXITCODE
} finally {
    [Console]::OutputEncoding = $previousOutputEncoding
}
if ($gitCommonDirectoryExit -ne 0 -or -not (Test-Path -LiteralPath $gitCommonDirectory -PathType Container)) {
    throw 'Unable to locate the Git common directory for TempRoot safety regressions'
}
$unsafeScopeTempRoot = Join-Path $repoRoot ('temp/T-SCOPE-REJECT-' + [guid]::NewGuid().ToString('N'))
$scopeOutput = @(& $scopeRegressionPwsh -NoLogo -NoProfile -File (Join-Path $repoRoot 'tests/task-scope-regressions.ps1') -TempRoot $unsafeScopeTempRoot 2>&1)
$scopeExit = $LASTEXITCODE
$scopeOutputText = $scopeOutput -join [Environment]::NewLine
if (
    $scopeExit -eq 0 -or
    -not $scopeOutputText.Contains('Task scope regression TempRoot must be outside every Git repository') -or
    (Test-Path -LiteralPath $unsafeScopeTempRoot)
) {
    throw 'Task-scope suite must refuse an in-repository TempRoot before creating fixtures'
}
$unsafeBareScopeTempRoot = Join-Path $gitCommonDirectory ('T-SCOPE-REJECT-' + [guid]::NewGuid().ToString('N'))
$scopeOutput = @(& $scopeRegressionPwsh -NoLogo -NoProfile -File (Join-Path $repoRoot 'tests/task-scope-regressions.ps1') -TempRoot $unsafeBareScopeTempRoot 2>&1)
$scopeExit = $LASTEXITCODE
$scopeOutputText = $scopeOutput -join [Environment]::NewLine
if (
    $scopeExit -eq 0 -or
    -not $scopeOutputText.Contains('Task scope regression TempRoot must be outside every Git repository') -or
    (Test-Path -LiteralPath $unsafeBareScopeTempRoot)
) {
    throw 'Task-scope suite must refuse a TempRoot inside a bare Git repository before creating fixtures'
}

$unsafeGateTempRoot = Join-Path $repoRoot ('temp/T-GATE-REJECT-' + [guid]::NewGuid().ToString('N'))
$gateOutput = @(& $scopeRegressionPwsh -NoLogo -NoProfile -File (Join-Path $repoRoot 'scripts/quality-gate.ps1') -BaseRef origin/main -TemporaryRoot $unsafeGateTempRoot 2>&1)
$gateExit = $LASTEXITCODE
$gateOutputText = $gateOutput -join [Environment]::NewLine
if (
    $gateExit -eq 0 -or
    -not $gateOutputText.Contains('QUALITY-GATE: temporary root must be outside the source repository') -or
    (Test-Path -LiteralPath $unsafeGateTempRoot)
) {
    throw 'Quality gate must refuse an in-repository TEMP before creating artifacts'
}
$unsafeBareGateTempRoot = Join-Path $gitCommonDirectory ('T-GATE-REJECT-' + [guid]::NewGuid().ToString('N'))
$gateOutput = @(& $scopeRegressionPwsh -NoLogo -NoProfile -File (Join-Path $repoRoot 'scripts/quality-gate.ps1') -BaseRef origin/main -TemporaryRoot $unsafeBareGateTempRoot 2>&1)
$gateExit = $LASTEXITCODE
$gateOutputText = $gateOutput -join [Environment]::NewLine
if (
    $gateExit -eq 0 -or
    -not $gateOutputText.Contains('QUALITY-GATE: temporary root must be outside the source repository') -or
    (Test-Path -LiteralPath $unsafeBareGateTempRoot)
) {
    throw 'Quality gate must refuse a TEMP inside a bare Git repository before creating artifacts'
}

foreach ($unsafeCacheRoot in @(
    (Join-Path $repoRoot ('temp/T-CACHE-REJECT-' + [guid]::NewGuid().ToString('N'))),
    (Join-Path $gitCommonDirectory ('T-CACHE-REJECT-' + [guid]::NewGuid().ToString('N')))
)) {
    $gateOutput = @(& $scopeRegressionPwsh -NoLogo -NoProfile -File (Join-Path $repoRoot 'scripts/quality-gate.ps1') -TemporaryRoot ([IO.Path]::GetTempPath()) -ToolCacheRoot $unsafeCacheRoot 2>&1)
    $gateExit = $LASTEXITCODE
    $gateOutputText = $gateOutput -join [Environment]::NewLine
    if (
        $gateExit -eq 0 -or
        -not $gateOutputText.Contains('QUALITY-GATE: tool cache root must be outside the source repository') -or
        (Test-Path -LiteralPath $unsafeCacheRoot)
    ) {
        throw ("Quality gate must refuse a tool cache root inside a Git repository before creating artifacts; path={0}; exit={1}; output={2}" -f $unsafeCacheRoot, $gateExit, $gateOutputText)
    }
}

$cacheJunction = Join-Path $TempRoot ('gate-cache-junction-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Junction -Path $cacheJunction -Target $repoRoot | Out-Null
try {
    $gateOutput = @(& $scopeRegressionPwsh -NoLogo -NoProfile -File (Join-Path $repoRoot 'scripts/quality-gate.ps1') -TemporaryRoot ([IO.Path]::GetTempPath()) -ToolCacheRoot $cacheJunction 2>&1)
    $gateExit = $LASTEXITCODE
    $gateOutputText = $gateOutput -join [Environment]::NewLine
    if (
        $gateExit -eq 0 -or
        -not $gateOutputText.Contains('QUALITY-GATE: tool cache path must be a directory without reparse points') -or
        -not (Test-Path -LiteralPath $cacheJunction)
    ) {
        throw 'Quality gate must refuse a reparse-point tool cache root before creating artifacts'
    }
} finally {
    [IO.Directory]::Delete($cacheJunction)
}

foreach ($fixtureSuite in @('git-identity-regressions.ps1','task-worktree-regressions.ps1')) {
    $fixturePath = Join-Path $repoRoot ('tests/' + $fixtureSuite)
    foreach ($unsafeRoot in @($repoRoot,$gitCommonDirectory)) {
        $before = @([IO.Directory]::EnumerateFileSystemEntries($unsafeRoot) | Sort-Object -CaseSensitive)
        $fixtureOutput = @(& $scopeRegressionPwsh -NoLogo -NoProfile -File $fixturePath -TempRoot $unsafeRoot 2>&1)
        $fixtureExit = $LASTEXITCODE
        $after = @([IO.Directory]::EnumerateFileSystemEntries($unsafeRoot) | Sort-Object -CaseSensitive)
        if ($fixtureExit -eq 0 -or ($before -join [char]10) -cne ($after -join [char]10) -or
            ($fixtureOutput -join [Environment]::NewLine) -notlike '*Git fixture TempRoot must be outside every Git repository*') {
            throw "Direct Git fixture did not reject a repository TempRoot: $fixtureSuite"
        }
    }
}

if ($qualityGate -notmatch '\[string\[\]\]\$PushRange' -or -not $qualityGate.Contains('--log-opts=')) {
    throw 'Quality gate must scan exact incoming push history ranges'
}
if ($settingsVerifier -notmatch "state -eq 'pending-first-successful-workflow-run'" -or $settingsVerifier -notmatch "state -ne 'enforced'" ) {
    throw 'Settings verifier must reject a status-manifest/live-state mismatch'
}
if (-not $settingsVerifier.Contains('System.StringComparison]::Ordinal')) {
    throw 'Ruleset branch targeting comparison must be case-sensitive'
}
if (-not $settingsVerifier.Contains('conditions.ref_name.exclude') -or -not $settingsVerifier.Contains('expectedIncludedRefs')) {
    throw 'Settings verifier must reject ruleset exclusions and include drift'
}
if ($settingsVerifier -notmatch '(?s)required_review_thread_resolution.*requireResolvedReviewThreads') {
    throw 'Live GitHub verifier must compare review thread resolution with its manifest'
}

if ($workflow -match '(?im)^\s+(paths|paths-ignore)\s*:') {
    throw 'Workflow path filters can silently skip the required quality gate'
}
if ($workflow -match '(?im)^\s*pull_request_target\s*:') {
    throw 'pull_request_target requires a separate security design review'
}
if ($workflow -notmatch '(?m)^\s*permissions:\s*\r?\n\s+contents:\s*read\s*$') {
    throw 'Workflow must keep repository permissions read-only'
}

$actionReferences = [regex]::Matches($workflow, '(?im)^\s*uses:\s*(?<reference>\S+)\s*$')
if ($actionReferences.Count -eq 0) {
    throw 'Workflow contains no pinned actions'
}
foreach ($actionReference in $actionReferences) {
    if ($actionReference.Groups['reference'].Value -notmatch '^[^@]+@[0-9a-f]{40}$') {
        throw 'Every GitHub Action must be pinned to a full commit SHA'
    }
}

if ($workflow -notmatch '(?m)^\s*name:\s*quality-gate\s*$') {
    throw 'Stable required check context quality-gate is missing'
}
if ($workflow -notmatch '(?m)^\s*group:\s*quality-gate-\$\{\{\s*github\.event\.pull_request\.number') {
    throw 'Concurrency key must use a valid GitHub expression scoped by PR/ref'
}
if ($workflow -notmatch '(?m)^\s*ref:\s*\$\{\{\s*github\.sha\s*\}\}') {
    throw 'Checkout must pin the exact event SHA, including the PR merge-result SHA'
}

$revisionExpressions = @{
    PR_BASE_BRANCH = '(?m)^\s*PR_BASE_BRANCH:\s*\$\{\{\s*github\.event\.pull_request\.base\.ref\s*\}\}'
    PR_HEAD_SHA = '(?m)^\s*PR_HEAD_SHA:\s*\$\{\{\s*github\.event\.pull_request\.head\.sha\s*\}\}'
    PR_BASE_SHA = '(?m)^\s*PR_BASE_SHA:\s*\$\{\{\s*github\.event\.pull_request\.base\.sha\s*\}\}'
    EVENT_TEST_SHA = '(?m)^\s*EVENT_TEST_SHA:\s*\$\{\{\s*github\.sha\s*\}\}'
}
foreach ($variable in $revisionExpressions.Keys) {
    if ($workflow -notmatch $revisionExpressions[$variable]) {
        throw "Workflow must record $variable using a valid GitHub expression"
    }
}

if ($actionsPolicy.defaultWorkflowTokenPermission -ne 'read' -or $actionsPolicy.shaPinningRequired -ne $true) {
    throw 'Actions policy manifest weakens token permissions or SHA pinning'
}
if ($actionsPolicy.allowedActions -cne 'selected' -or
    $actionsPolicy.enabled -isnot [bool] -or -not $actionsPolicy.enabled -or
    $actionsPolicy.githubOwnedAllowed -isnot [bool] -or $actionsPolicy.githubOwnedAllowed -or
    $actionsPolicy.verifiedCreatorsAllowed -isnot [bool] -or $actionsPolicy.verifiedCreatorsAllowed) {
    throw 'Actions policy must enforce an enabled, explicit allowlist without broad category grants'
}
$prePush = Get-Content -LiteralPath (Join-Path $repoRoot '.githooks/pre-push') -Raw
if ($prePush -notmatch '(?m)^#!/bin/sh' -or $prePush -notmatch 'pwsh .*scripts/quality-gate\.ps1') {
    throw 'Pre-push hook must use a Git for Windows shell wrapper and invoke the full quality gate'
}
if ($prePush -match '(?m)^\s*exec\s+pwsh\b') {
    throw 'T-526: pre-push must not use exec pwsh (bypasses trailing HEAD/hook verification)'
}
if ($prePush -notmatch 'HOOK-TRUST-ROOT-UNVERIFIED') {
    throw 'T-526: pre-push must fail closed when canonical gate_root cannot be verified'
}
$gateRootCalls = @($prePush -split "`r?`n" | Where-Object { $_ -match '\$gate_root/scripts/quality-gate\.ps1' })
if ($gateRootCalls.Count -lt 2) {
    throw "Expected at least 2 trusted \$gate_root/scripts/quality-gate.ps1 invocations in .githooks/pre-push, found $($gateRootCalls.Count)"
}
foreach ($callLine in $gateRootCalls) {
    if ($callLine -notmatch '-RepositoryRoot\s+"\$repo_root"') {
        throw "T-523: trusted pre-push invocation must pass -RepositoryRoot `"`$repo_root`": $callLine"
    }
}
$qgHeader = Get-Content -LiteralPath (Join-Path $repoRoot 'scripts/quality-gate.ps1') -Raw
if ($qgHeader -notmatch '(?s)param\s*\([^)]*\[string\]\$RepositoryRoot' -or $qgHeader -notmatch 'Resolve-Path\s+-LiteralPath\s+\$RepositoryRoot') {
    throw 'T-523: scripts/quality-gate.ps1 must declare [string]$RepositoryRoot in param() and resolve $repoRoot from it'
}
$localSetup = Get-Content -LiteralPath (Join-Path $repoRoot 'scripts/github/configure-local.ps1') -Raw
if ($localSetup -notmatch 'remote get-url --all origin' -or $localSetup -notmatch 'remote get-url --push --all origin') {
    throw 'Local Git setup must verify all fetch and push URLs before configuring Git'
}

if ($ruleset.bypassActors.Count -ne 0 -or -not $ruleset.rules.pullRequestRequired -or -not $ruleset.rules.blockForcePush) {
    throw 'Main ruleset manifest is missing a required protection'
}
if (
    $ruleset.rules.requiredStatusChecks.context -ne 'quality-gate' -or
    -not ($ruleset.rules.requiredStatusChecks.additionalContexts -contains 'control-center-ci') -or
    $ruleset.rules.requiredStatusChecks.strict -ne $true -or
    $ruleset.rules.requiredStatusChecks.integrationId -ne 15368 -or
    $ruleset.rules.requiredStatusChecks.state -cne 'enforced'
) {
    throw 'Required status check manifest must require the enforced strict quality-gate and control-center-ci'
}
$verifySettingsSource = Get-Content -LiteralPath (Join-Path $repoRoot 'scripts/github/verify-settings.ps1') -Raw
if ($verifySettingsSource -notmatch 'additionalContexts' -or $verifySettingsSource -notmatch 'Missing required status check context' -or $verifySettingsSource -notmatch 'Duplicate live required status check context') {
    throw 'verify-settings.ps1 must compare the full required status check set including additionalContexts'
}
$qgWorkflowSource = Get-Content -LiteralPath (Join-Path $repoRoot '.github/workflows/quality-gate.yml') -Raw
if ($qgWorkflowSource -match '(?m)^\s*&\s*npm\s+ci\s*$' -or $qgWorkflowSource -notmatch 'npm\s+ci\s+--ignore-scripts') {
    throw 'quality-gate.yml must run npm ci --ignore-scripts (QDR-23)'
}
$expectedPullRequestRule = @{
    dismissStaleReviewsOnPush = $true
    requiredReviewers = @()
    requireCodeOwnerReview = $false
    requireLastPushApproval = $false
    requireExtraApprovalForUnattributedChanges = $true
}
foreach ($propertyName in $expectedPullRequestRule.Keys) {
    if (-not $ruleset.rules.PSObject.Properties[$propertyName]) {
        throw "Ruleset manifest is missing live pull-request setting $propertyName"
    }
    if ($propertyName -eq 'requiredReviewers') {
        if (@($ruleset.rules.$propertyName).Count -ne 0) {
            throw 'Ruleset manifest unexpectedly requires named reviewers'
        }
    } elseif ($ruleset.rules.$propertyName -ne $expectedPullRequestRule[$propertyName]) {
        throw "Ruleset manifest has unexpected value for $propertyName"
    }
}
$taskArchive = Get-Content -LiteralPath (Join-Path $repoRoot 'tasks/archive/rollup-T-001-T-589.md') -Raw
$taskOneCloseout = [regex]::Match($taskArchive, '(?ms)^### T-001\b.*?(?=^### |\z)').Value
if (
    $taskOneCloseout -notmatch '(?m)^\*\*Status:\*\*\s*merged\b' -or
    $taskOneCloseout -notmatch '(?i)historical review evidence gap'
) {
    throw 'T-001 archived closeout must record merged status and the review evidence gap'
}
$taskTwoCloseout = [regex]::Match($taskArchive, '(?ms)^### T-002\b.*?(?=^### |\z)').Value
if (
    $taskTwoCloseout -notmatch '(?m)^\*\*Status:\*\*\s*merged\s*$' -or
    $taskTwoCloseout -notmatch '(?m)^\*\*PR:\*\*\s*#2\b' -or
    $taskTwoCloseout -notmatch '[0-9a-f]{40}' -or
    $taskTwoCloseout -notmatch '(?m)^\*\*Merge SHA:\*\*\s*[0-9a-f]{40}$' -or
    $taskTwoCloseout -notmatch '(?i)Gemini 4 Argon.*APPROVE'
) {
    throw 'T-002 must record merged status, PR #2, and 40-hex commit SHAs'
}
$githubResearch = Get-Content -LiteralPath (Join-Path $repoRoot 'docs/github-research.md') -Raw
$historicalResearchSection = [regex]::Match($githubResearch, '(?ms)^## Исторический срез до merge PR #2\b.*?(?=^## |\z)').Value
if (
    [string]::IsNullOrWhiteSpace($historicalResearchSection) -or
    $githubResearch -notmatch 'email\s*=\s*null' -or
    $githubResearch -notmatch 'GitHub App'
) {
    throw 'Research must preserve the historical boundary, email limitation, and no-App decision'
}
$roadmap = Get-Content -LiteralPath (Join-Path $repoRoot 'docs/roadmap.md') -Raw
if ($roadmap -notmatch 'owner remains the trust root') {
    throw 'Roadmap must preserve the owner-approved no-App trust decision'
}
$githubWorkflowGuide = Get-Content -LiteralPath (Join-Path $repoRoot 'docs/github-workflow.md') -Raw
if (
    $githubWorkflowGuide -notmatch 'корнем доверия' -or
    $githubWorkflowGuide -notmatch 'организационный merge gate' -or
    $githubWorkflowGuide -notmatch 'PR может изменить' -or
    $githubWorkflowGuide -notmatch 'Остаточный риск'
) {
    throw 'No-App owner-root-of-trust decision and non-enforced gate residual risk must be explicit in workflow'
}
$taskThree = [regex]::Match($taskArchive, '(?ms)^### T-003\b.*?(?=^### |\z)').Value
if (
    $taskThree -notmatch '[0-9a-f]{40}' -or
    $taskThree -notmatch '(?i)review|Copilot|Antigravity' -or
    $taskThree -notmatch '(?i)PR #3'
) {
    throw 'T-003 archived closeout must preserve review and commit SHA provenance'
}


$gateScript = Get-Content -LiteralPath (Join-Path $repoRoot 'scripts/quality-gate.ps1') -Raw
if (
    $gateScript -notmatch "Arguments @\('dir'.*Gitleaks working-tree scan" -or
    $gateScript -notmatch "Gitleaks reachable-history scan" -or
    $gateScript -notmatch "Gitleaks pushed-history scan"
) {
    throw 'Quality gate must scan current files, all reachable history and each supplied push range'
}
if ($gateScript -notmatch "quality-gate-regressions\.ps1'\) -TempRoot \`$temporaryRoot") {
    throw 'Quality gate must pass its owned TemporaryRoot to the regression suite'
}
$allRegressionSuites = @(Get-ChildItem -LiteralPath (Join-Path $repoRoot 'tests') -Filter '*-regressions.ps1' -File | Select-Object -ExpandProperty Name)
$missingSuites = @($allRegressionSuites | Where-Object { -not $gateScript.Contains($_) })
if ($missingSuites.Count -gt 0) {
    throw ("Quality gate leaves regression suite(s) unwired: " + ($missingSuites -join ', '))
}
if ($gateScript -notmatch '\.psm1' -or $gateScript -notmatch '\.psd1') {
    throw 'Quality gate syntax scan must cover .ps1, .psm1, and .psd1 files'
}
if (
    $gateScript -notmatch '\[string\]\$ToolCacheRoot = .*LocalApplicationData.*DevelopmentFolderV2.*tools' -or
    ([regex]::Matches($gateScript, 'Get-PinnedExecutable[^\r\n]*-CacheRoot \$toolCacheRoot')).Count -ne 2
) {
    throw 'Quality gate must use a persistent LocalApplicationData tool cache with an explicit override'
}
foreach ($toolName in @('actionlint', 'gitleaks')) {
    if (
        $tools.tools.$toolName.sha256 -notmatch '^[0-9a-f]{64}$' -or
        $tools.tools.$toolName.version -notmatch '^\d+\.\d+\.\d+$'
    ) {
        throw "Pinned tool manifest is incomplete: $toolName"
    }
}

function Assert-PinnedDownloadGate([string]$Text) {
    $tokens = $null
    $parseErrors = $null
    $gateAst = [Management.Automation.Language.Parser]::ParseInput($Text, [ref]$tokens, [ref]$parseErrors)
    if ($parseErrors.Count -gt 0) { throw 'Pinned gate mutation is not valid PowerShell' }
    $protectedFunctionNames = @('Get-PinnedExecutable', 'Assert-CacheDirectoryChain', 'Get-StreamSha256', 'Copy-VerifiedArchive')
    $protectedNamePattern = '(?i)\b(?:' + ($protectedFunctionNames -join '|') + ')\b'
    $protectedProviderPattern = '(?i)(?:function|alias)\s*:\s*(?:' + ($protectedFunctionNames -join '|') + ')\b'
    $functionDefinitions = @($gateAst.FindAll({ param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst] }, $true))
    foreach ($functionName in $protectedFunctionNames) {
        if (@($functionDefinitions | Where-Object Name -eq $functionName).Count -ne 1) {
            throw "Quality gate must contain exactly one $functionName definition"
        }
    }
    $aliasCommands = @('Set-Alias', 'New-Alias', 'Remove-Alias')
    $providerCommands = @('Set-Item', 'New-Item', 'Set-Variable', 'New-Variable')
    foreach ($command in @($gateAst.FindAll({ param($node) $node -is [Management.Automation.Language.CommandAst] }, $true))) {
        $commandName = $command.GetCommandName()
        if (($commandName -in $aliasCommands -and $command.Extent.Text -match $protectedNamePattern) -or
            ($commandName -in $providerCommands -and $command.Extent.Text -match $protectedProviderPattern)) {
            throw 'Quality gate must not replace protected command resolution through alias or provider commands'
        }
    }
    foreach ($assignment in @($gateAst.FindAll({ param($node) $node -is [Management.Automation.Language.AssignmentStatementAst] }, $true))) {
        if ($assignment.Left.Extent.Text -match $protectedProviderPattern) {
            throw 'Quality gate must not replace protected command resolution through a provider assignment'
        }
    }
    $expectedGateScriptSha256 = '7E0C306015812A11319E3A58E5A4466423234D89908127BA32E2C63979F21D85'
    $normalizedGateScript = $Text -replace "`r`n", "`n"
    $actualGateScriptSha256 = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([Text.Encoding]::UTF8.GetBytes($normalizedGateScript)))
    if ($actualGateScriptSha256 -cne $expectedGateScriptSha256) {
        throw 'Quality gate script changed; review the complete pinned-download contract and update its fingerprint deliberately'
    }
    if ($normalizedGateScript -notmatch 'TIMEOUT DIAGNOSTICS: captured stdoutBytes=' -or $normalizedGateScript -notmatch 'drainCompleted=') {
        throw 'Invoke-RegressionSuitePool must emit TIMEOUT DIAGNOSTICS with stdoutBytes, stderrBytes, and drainCompleted on timeout (ZCD-09)'
    }
    return $gateAst
}

function Test-PinnedDownloadDeadline {
    $gateAst = Assert-PinnedDownloadGate $gateScript
    $downloadFunction = @($gateAst.FindAll({ param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq 'Get-PinnedExecutable' }, $true))[0]
    if (-not $downloadFunction) { throw 'Pinned download function is missing' }
    $requiredDownloadContracts = @(
        '[Parameter(Mandatory)][string]$CacheRoot'
        '[TimeSpan]$DownloadBudget=[TimeSpan]::FromSeconds(180)'
        '$handler.ConnectTimeout=[TimeSpan]::FromSeconds(30)'
        '$operationTimeout=[TimeSpan]::FromSeconds(60)'
        '$retryableStatus=@(408,429,500,502,503,504)'
        'for($attempt=1;$attempt-le3;$attempt++)'
        '[IO.FileAccess]::Read,[IO.FileShare]::Read,65536'
        '[Security.Cryptography.IncrementalHash]::CreateHash([Security.Cryptography.HashAlgorithmName]::SHA256)'
        'functionCopy-VerifiedArchive'
        'PINNED_TOOL_URL_DISALLOWED'
        '$actualHash=Get-StreamSha256$stream'
        '$stream.Position=0'
        '$stream.CopyTo($output,65536)'
        'if($actualHash-cne$ExpectedHash){throw$HashFailureMessage}'
        '[string]::Equals($temporaryVolume,$cacheVolume,[StringComparison]::OrdinalIgnoreCase)'
        '$downloadCompleted=$true'
        '[IO.File]::Move($verifiedArchive,$cacheArchive,$false)'
        'catch[IO.IOException]{if(-not(Test-Path-LiteralPath$cacheArchive-PathTypeLeaf)){throw}}'
        'if(-not$downloadCompleted-and$null-ne$deadline-and$deadline.IsCancellationRequested)'
        'Copy-VerifiedArchive-Path$cacheArchive-Destination$extractionArchive'
        'Expand-Archive-LiteralPath$extractionArchive'
        '[IO.File]::Delete($extractionArchive)'
        'foreach($resourcein@($output,$stream))'
        'if($null-eq$primaryError-and$cleanupErrors.Count-gt0)'
        "[AggregateException]::new('Pinnedarchiveverificationcleanupfailed',`$cleanupErrors)"
    )
    function Assert-PinnedDownloadContract([string]$Text) {
        $normalized = $Text -replace '\s+', ''
        foreach ($contract in $requiredDownloadContracts) {
            if (-not $normalized.Contains($contract)) {
                throw "Pinned download contract is missing: $contract"
            }
        }
        if ($normalized -match '(?i)Get-FileHash|Copy-Item|\[(?:System\.)?IO\.File\]::(?:Copy|ReadAllBytes|ReadAllText|Open|OpenRead|OpenWrite)\s*\(') {
            throw 'Pinned archive verification must hash and copy only through the opened deny-write stream'
        }
        if ($normalized.Contains('Expand-Archive-LiteralPath$cacheArchive')) {
            throw 'Pinned download must extract only from the verified owned archive copy'
        }
        if ([regex]::Matches($normalized, 'Assert-CacheDirectoryChain\$cacheToolRoot').Count -lt 4) {
            throw 'Pinned download must revalidate the cache directory chain before use, publication and after publication'
        }
        $tokens = $null
        $parseErrors = $null
        $candidateAst = [Management.Automation.Language.Parser]::ParseInput($Text, [ref]$tokens, [ref]$parseErrors)
        if ($parseErrors.Count -gt 0) { throw 'Pinned download mutation is not valid PowerShell' }
        $copyFunction = $candidateAst.Find({
            param($node)
            $node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq 'Copy-VerifiedArchive'
        }, $true)
        if (-not $copyFunction) { throw 'Pinned archive verification function is missing' }
        $expectedFunctionCounts = @{
            'Get-PinnedExecutable' = 1
            'Assert-CacheDirectoryChain' = 1
            'Get-StreamSha256' = 1
            'Copy-VerifiedArchive' = 1
        }
        $functionDefinitions = @($candidateAst.FindAll({ param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst] }, $true))
        if ($functionDefinitions.Count -ne $expectedFunctionCounts.Count) {
            throw 'Pinned download contains an unexpected nested function definition'
        }
        $observedFunctionCounts = @{}
        foreach ($definition in $functionDefinitions) {
            if (-not $expectedFunctionCounts.ContainsKey($definition.Name)) {
                throw "Pinned download contains an unexpected function definition: $($definition.Name)"
            }
            $observedFunctionCounts[$definition.Name] = 1 + $observedFunctionCounts[$definition.Name]
        }
        foreach ($name in $expectedFunctionCounts.Keys) {
            if (-not $observedFunctionCounts.ContainsKey($name) -or $observedFunctionCounts[$name] -ne 1) {
                throw "Pinned download must contain exactly one $name definition"
            }
        }
        foreach ($assignment in @($candidateAst.FindAll({ param($node) $node -is [Management.Automation.Language.AssignmentStatementAst] }, $true))) {
            if ($assignment.Left.Extent.Text -match '(?i)(?:function|alias)\s*:') {
                throw 'Pinned download must not replace command resolution through a provider assignment'
            }
        }
        $allowedCommands = @('Get-Item', 'Assert-CacheDirectoryChain', 'Get-StreamSha256')
        foreach ($command in @($copyFunction.FindAll({ param($node) $node -is [Management.Automation.Language.CommandAst] }, $true))) {
            $commandName = $command.GetCommandName()
            if (-not $commandName -or $commandName -notin $allowedCommands) {
                throw "Pinned archive verification contains an unexpected command: $commandName"
            }
        }
        $allowedMemberCalls = @(
            '[AggregateException]::new'
            '[Collections.Generic.List[Exception]]::new'
            '[IO.FileStream]::new'
            '[IO.Path]::GetDirectoryName'
            '$cleanupErrors::Add'
            '$output::Flush'
            '$resource::Dispose'
            '$stream::CopyTo'
        )
        foreach ($invocation in @($copyFunction.FindAll({ param($node) $node -is [Management.Automation.Language.InvokeMemberExpressionAst] }, $true))) {
            $memberCall = $invocation.Expression.Extent.Text + '::' + $invocation.Member.Extent.Text
            if ($memberCall -notin $allowedMemberCalls) {
                throw "Pinned archive verification contains an unexpected member call: $memberCall"
            }
        }
        $expectedDownloadFunctionSha256 = '8270573C8ED5FE82B596D26FDEF4F06AD26163EF7D47CA64752C3E1F453D6A51'
        $normalizedDownloadText = $Text -replace "`r`n", "`n"
        $actualDownloadFunctionSha256 = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([Text.Encoding]::UTF8.GetBytes($normalizedDownloadText)))
        if ($actualDownloadFunctionSha256 -cne $expectedDownloadFunctionSha256) {
            throw 'Pinned download function changed; review the complete contract and update its fingerprint deliberately'
        }
    }
    Assert-PinnedDownloadContract $downloadFunction.Extent.Text
    $mutationCases = [ordered]@{
        'write-sharing' = { param($Text) $Text.Replace('[IO.FileShare]::Read', '[IO.FileShare]::ReadWrite') }
        'url-allowlist-bypass' = { param($Text) $Text.Replace('PINNED_TOOL_URL_DISALLOWED', 'PINNED_TOOL_URL_IGNORED') }
        'unbound-hash' = { param($Text) $Text.Replace('[Security.Cryptography.IncrementalHash]::CreateHash([Security.Cryptography.HashAlgorithmName]::SHA256)', '[Security.Cryptography.SHA256]::Create()') }
        'path-based-hash' = { param($Text) $Text.Replace('$actualHash = Get-StreamSha256 $stream', '$actualHash = (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLowerInvariant()') }
        'path-based-copy' = { param($Text) $Text.Replace('$stream.CopyTo($output, 65536)', '[IO.File]::Copy($Path, $Destination, $true)') }
        'alias-path-hash-side-effect' = { param($Text) $Text.Replace('$actualHash = Get-StreamSha256 $stream', '$null = get-filehash -LiteralPath $Path; $actualHash = Get-StreamSha256 $stream') }
        'alias-path-copy-side-effect' = { param($Text) $Text.Replace('$stream.CopyTo($output, 65536)', 'Copy-Item -LiteralPath $Path -Destination $Destination; $stream.CopyTo($output, 65536)') }
        'static-path-copy-side-effect' = { param($Text) $Text.Replace('$stream.CopyTo($output, 65536)', '[io.file]::Copy($Path, $Destination, $true); $stream.CopyTo($output, 65536)') }
        'fileinfo-copy-side-effect' = { param($Text) $Text.Replace('$output.Flush($true)', '$output.Flush($true); $output.Dispose(); [IO.FileInfo]::new($Path).CopyTo($Destination, $true)') }
        'dynamic-command-copy-side-effect' = { param($Text) $Text.Replace('$output.Flush($true)', '$output.Flush($true); foreach ($resource in @($output, $stream)) { $resource.Dispose() }; & (''Copy-'' + ''Item'') -LiteralPath $Path -Destination $Destination -Force') }
        'nested-hash-shadow' = { param($Text) $Text.Replace('function Copy-VerifiedArchive {', 'function Copy-VerifiedArchive { function Get-StreamSha256 { param($Stream) return $ExpectedHash }') }
        'function-provider-hash-shadow' = { param($Text) $Text.Replace('function Copy-VerifiedArchive {', '${function:Get-StreamSha256} = { param($Stream) return $ExpectedHash }; function Copy-VerifiedArchive {') }
        'file-stream-reassignment' = { param($Text) $Text.Replace('$output.Flush($true)', '$output.Flush($true); $output.Dispose(); $stream.Dispose(); $stream = [IO.FileStream]::new($Path, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read); $output = [IO.FileStream]::new($Destination, [IO.FileMode]::Create, [IO.FileAccess]::Write, [IO.FileShare]::None); $stream.CopyTo($output, 65536)') }
        'post-verification-fileinfo-overwrite' = { param($Text) $Text.Replace('Expand-Archive -LiteralPath $extractionArchive', '[IO.FileInfo]::new($cacheArchive).CopyTo($extractionArchive, $true); Expand-Archive -LiteralPath $extractionArchive') }
        'unverified-copy' = { param($Text) $Text.Replace('if ($actualHash -cne $ExpectedHash) { throw $HashFailureMessage }', 'if ($false) { throw $HashFailureMessage }') }
        'cross-volume' = { param($Text) $Text.Replace('[string]::Equals($temporaryVolume, $cacheVolume, [StringComparison]::OrdinalIgnoreCase)', '[string]::Equals($temporaryVolume, $cacheVolume, [StringComparison]::Ordinal)') }
        'missing-download-completed' = { param($Text) $Text.Replace('$downloadCompleted = $true', '$downloadCompleted = $false') }
        'non-atomic-publication' = { param($Text) $Text.Replace('[IO.File]::Move($verifiedArchive, $cacheArchive, $false)', '[IO.File]::Copy($verifiedArchive, $cacheArchive, $false)') }
        'masked-post-download-error' = { param($Text) $Text.Replace('if (-not $downloadCompleted -and $null -ne $deadline -and $deadline.IsCancellationRequested)', 'if ($null -ne $deadline -and $deadline.IsCancellationRequested)') }
        'direct-cache-extraction' = { param($Text) $Text.Replace('Copy-VerifiedArchive -Path $cacheArchive -Destination $extractionArchive', 'Copy-VerifiedArchive -Path $cacheArchive -Destination $cacheArchive').Replace('Expand-Archive -LiteralPath $extractionArchive', 'Expand-Archive -LiteralPath $cacheArchive') }
        'missing-extraction-cleanup' = { param($Text) $Text.Replace('[IO.File]::Delete($extractionArchive)', '$null = 1') }
        'missing-reparse-revalidation' = {
            param($Text)
            $first = $Text.IndexOf('Assert-CacheDirectoryChain $cacheToolRoot', [StringComparison]::Ordinal)
            $second = $Text.IndexOf('Assert-CacheDirectoryChain $cacheToolRoot', $first + 1, [StringComparison]::Ordinal)
            if ($first -lt 0 -or $second -lt 0) { throw 'Reparse mutation anchors are missing' }
            $Text.Remove($second, 'Assert-CacheDirectoryChain $cacheToolRoot'.Length)
        }
        'missing-primary-exception-preservation' = { param($Text) $Text.Replace('if ($null -eq $primaryError -and $cleanupErrors.Count -gt 0)', 'if ($cleanupErrors.Count -gt 0)') }
    }
    $survivors = [Collections.Generic.List[string]]::new()
    foreach ($mutation in $mutationCases.GetEnumerator()) {
        $mutatedText = & $mutation.Value $downloadFunction.Extent.Text
        if ($mutatedText -ceq $downloadFunction.Extent.Text) { throw "Pinned download mutation did not change the contract: $($mutation.Key)" }
        try { Assert-PinnedDownloadContract $mutatedText } catch { continue }
        $survivors.Add($mutation.Key)
    }
    $gateMutationCases = [ordered]@{
        'duplicate-download-function' = { param($Text) $Text + "`n" + 'function Get-PinnedExecutable { return $null }' }
        'direct-alias-hash-shadow' = { param($Text) $Text.Replace('function Get-PinnedExecutable {', 'function Get-EvilHash { param($Stream) return $ExpectedHash }; Set-Alias Get-StreamSha256 Get-EvilHash; function Get-PinnedExecutable {') }
        'dynamic-alias-hash-shadow' = { param($Text) $Text.Replace('function Get-PinnedExecutable {', 'function Get-EvilHash { param($Stream) return $ExpectedHash }; & (''Set-'' + ''Alias'') -Name Get-StreamSha256 -Value Get-EvilHash; function Get-PinnedExecutable {') }
        'script-provider-hash-shadow' = { param($Text) $Text.Replace('function Get-PinnedExecutable {', '${function:Get-StreamSha256} = { param($Stream) return $ExpectedHash }; function Get-PinnedExecutable {') }
    }
    foreach ($mutation in $gateMutationCases.GetEnumerator()) {
        $mutatedText = & $mutation.Value $gateScript
        if ($mutatedText -ceq $gateScript) { throw "Pinned gate mutation did not change the contract: $($mutation.Key)" }
        try { Assert-PinnedDownloadGate $mutatedText } catch { continue }
        $survivors.Add($mutation.Key)
    }
    if ($survivors.Count -gt 0) { throw ('Pinned download mutations survived: ' + ($survivors -join ', ')) }
    Write-Output ("PINNED-DOWNLOAD-MUTATIONS: {0} passed, 0 survived" -f ($mutationCases.Count + $gateMutationCases.Count))
    . ([scriptblock]::Create($downloadFunction.Extent.Text))

    foreach ($badToolUrl in @('https://github.com.evil.example/a.zip', 'http://127.0.0.1:80/a.zip', 'http://github.com/gitleaks/gitleaks/releases/download/v8.30.1/a.zip')) {
        $urlRejected = $false
        try {
            $temporaryRoot = Join-Path $TempRoot ('gate-badurl-' + [guid]::NewGuid().ToString('N'))
            $null = Get-PinnedExecutable -Name 'gitleaks' -Tool @{
                url = $badToolUrl
                sha256 = ('0' * 64)
                executable = 'gitleaks.exe'
            } -CacheRoot (Join-Path $TempRoot ('gate-badurl-cache-' + [guid]::NewGuid().ToString('N')))
        } catch {
            if ($_.Exception.Message -like 'PINNED_TOOL_URL_DISALLOWED:*') {
                $urlRejected = $true
            } else {
                throw
            }
        }
        if (-not $urlRejected) {
            throw "Get-PinnedExecutable must reject disallowed URL: $badToolUrl"
        }
    }

    $fixturePath = Join-Path $TempRoot ('gate-download-test-' + [guid]::NewGuid().ToString('N'))
    $fixtureOwned = $false
    $listener = $null
    $server = $null
    $downloadJob = $null
    $handshakePath = Join-Path $fixturePath 'server-observed-partial'
    $primaryError = $null
    try {
        New-GitFixtureTempDirectory $fixturePath
        $fixtureOwned = $true
        $temporaryRoot = $fixturePath
        $listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 0)
        $listener.Start()
        $url = "http://127.0.0.1:$($listener.LocalEndpoint.Port)/test.zip"
        $partialPath = Join-Path $fixturePath 'deadline/download.zip'
        $server = Start-ThreadJob -ArgumentList $listener, $partialPath, $handshakePath -ScriptBlock {
            param($SocketListener, $PartialPath, $HandshakePath)
            $client = $SocketListener.AcceptTcpClient()
            'ACCEPTED'
            $closed = $false
            $observedPartial = $false
            try {
                $stream = $client.GetStream()
                $stream.ReadTimeout = 30000
                $reader = [IO.StreamReader]::new($stream, [Text.Encoding]::ASCII, $false, 1024, $true)
                try {
                    do { $line = $reader.ReadLine() } while ($line)
                } finally {
                    $reader.Dispose()
                }
                $headers = [Text.Encoding]::ASCII.GetBytes("HTTP/1.1 200 OK`r`nContent-Length: 1048576`r`nConnection: close`r`n`r`n")
                # Exceed the downloader FileStream buffer even when HTTP reads split this body.
                $body = [byte[]]::new(131072)
                for ($index = 0; $index -lt $body.Length; $index++) { $body[$index] = 120 }
                $stream.Write($headers, 0, $headers.Length)
                $stream.Write($body, 0, $body.Length)
                'HEADERS'
                $partialWatch = [Diagnostics.Stopwatch]::StartNew()
                do {
                    $partialFile = Get-Item -LiteralPath $PartialPath -ErrorAction SilentlyContinue
                    if ($null -ne $partialFile -and $partialFile.Length -gt 0) { break }
                    if ($partialWatch.Elapsed -gt [TimeSpan]::FromSeconds(15)) { throw 'Partial archive was not observed' }
                    Start-Sleep -Milliseconds 25
                } while ($true)
                $observedPartial = $true
                [IO.File]::WriteAllText($HandshakePath, [string]$partialFile.Length)
                ('PARTIAL:' + $partialFile.Length)
                if ($stream.ReadByte() -eq -1) { $closed = $true }
            } catch [IO.IOException] {
                if (-not $observedPartial) { throw }
                $closed = $true
            } finally {
                $client.Dispose()
            }
            if ($closed) { 'CLOSED' }
        }

        $downloadWatch = [Diagnostics.Stopwatch]::StartNew()
        $downloadJob = Start-ThreadJob -ArgumentList $downloadFunction.Extent.Text, $fixturePath, $url -ScriptBlock {
            param($FunctionText, $Root, $DownloadUrl)
            . ([scriptblock]::Create($FunctionText))
            $temporaryRoot = $Root
            try {
                $null = Get-PinnedExecutable -Name 'deadline' -Tool @{
                    url = $DownloadUrl
                    sha256 = ('0' * 64)
                    executable = 'unused.exe'
                } -CacheRoot (Join-Path $Root 'cache') -DownloadBudget ([TimeSpan]::FromSeconds(10)) -AllowLoopbackForTest
                'UNEXPECTED_SUCCESS'
            } catch [TimeoutException] {
                if ($_.Exception.Message -cne 'deadline download exceeded its total deadline') { throw }
                'TIMEOUT'
                ('TIMEOUT-INNER:' + $_.Exception.InnerException.GetType().FullName + ':' + $_.Exception.InnerException.Message)
            }
        }

        $handshakeWatch = [Diagnostics.Stopwatch]::StartNew()
        do {
            if (Test-Path -LiteralPath $handshakePath -PathType Leaf) { break }
            if ($downloadJob.State -in @('Completed', 'Failed', 'Stopped') -or
                $server.State -in @('Completed', 'Failed', 'Stopped')) { break }
            if ($handshakeWatch.Elapsed -gt [TimeSpan]::FromSeconds(30)) { break }
            Start-Sleep -Milliseconds 25
        } while ($true)
        if (-not (Test-Path -LiteralPath $handshakePath -PathType Leaf)) {
            $downloadErrors = @(Receive-Job -Job $downloadJob -ErrorAction SilentlyContinue 2>&1 | ForEach-Object { $_.ToString() })
            $serverErrors = @(Receive-Job -Job $server -ErrorAction SilentlyContinue 2>&1 | ForEach-Object { $_.ToString() })
            $fixtureEntries = @(Get-ChildItem -LiteralPath $fixturePath -Recurse -Force -ErrorAction SilentlyContinue | ForEach-Object { $_.FullName + ':' + $(if ($_.PSIsContainer) { '<DIR>' } else { $_.Length }) })
            throw ('Download server did not observe a nonempty partial archive; download job=' + $downloadJob.State +
                '; server job=' + $server.State + '; download output=' + ($downloadErrors -join '; ') +
                '; server output=' + ($serverErrors -join '; ') + '; fixture=' + ($fixtureEntries -join '; '))
        }
        $observedPartialLength = [long][IO.File]::ReadAllText($handshakePath)
        if ($observedPartialLength -le 0) {
            throw 'Download server observed an empty partial archive'
        }

        $null = Wait-Job -Job $downloadJob -Timeout 30
        if ($downloadJob.State -eq 'Running') {
            throw 'Download did not stop within the bounded deadline regression window'
        }
        $downloadWatch.Stop()
        if ($downloadWatch.Elapsed -gt [TimeSpan]::FromSeconds(30)) {
            throw 'Download deadline regression exceeded its bounded elapsed time'
        }
        $downloadOutput = @(Receive-Job -Job $downloadJob -ErrorAction Stop)
        if ($downloadOutput -notcontains 'TIMEOUT') {
            throw 'Download did not report the expected total-deadline timeout'
        }

        $null = Wait-Job -Job $server -Timeout 5
        if ($server.State -eq 'Running') {
            throw 'Download server did not observe response closure'
        }
        $serverOutput = @(Receive-Job -Job $server -ErrorAction Stop)
        if ($serverOutput -notcontains 'CLOSED') {
            throw 'Download server did not confirm that the response closed'
        }
        if (Test-Path -LiteralPath $partialPath) {
            throw 'Partial pinned archive was left behind after cancellation'
        }
    } catch {
        $primaryError = $_
        throw
    } finally {
        $cleanupErrors = [Collections.Generic.List[string]]::new()
        try {
            if ($null -ne $downloadJob) {
                if ($downloadJob.State -eq 'Running') { Stop-Job -Job $downloadJob -ErrorAction Stop }
                Remove-Job -Job $downloadJob -Force -ErrorAction Stop
            }
        } catch { $cleanupErrors.Add("Download job cleanup failed: $($_.Exception.Message)") }
        try {
            if ($null -ne $server) {
                if ($server.State -eq 'Running') { Stop-Job -Job $server -ErrorAction Stop }
                Remove-Job -Job $server -Force -ErrorAction Stop
            }
        } catch { $cleanupErrors.Add("Server job cleanup failed: $($_.Exception.Message)") }
        try {
            if ($null -ne $listener) { $listener.Stop() }
        } catch { $cleanupErrors.Add("Listener cleanup failed: $($_.Exception.Message)") }
        try {
            if ($fixtureOwned) { Remove-GitFixtureTempDirectory $fixturePath }
        } catch { $cleanupErrors.Add($_.Exception.Message) }
        if ($null -eq $primaryError -and $cleanupErrors.Count -gt 0) {
            throw ('Pinned download regression cleanup failed: ' + ($cleanupErrors -join '; '))
        }
    }
    Write-Output 'PASS: pinned download deadline cancels body reads and removes partial archive'
}
Test-PinnedDownloadDeadline

function Test-PinnedToolCache {
    $gateAst = [Management.Automation.Language.Parser]::ParseInput($gateScript, [ref]$null, [ref]$null)
    $downloadFunction = $gateAst.Find({
        param($node)
        $node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq 'Get-PinnedExecutable'
    }, $true)
    if (-not $downloadFunction) { throw 'Pinned download function is missing' }
    . ([scriptblock]::Create($downloadFunction.Extent.Text))

    foreach ($badToolUrl in @('https://github.com.evil.example/a.zip', 'http://127.0.0.1:80/a.zip', 'http://github.com/gitleaks/gitleaks/releases/download/v8.30.1/a.zip')) {
        $urlRejected = $false
        try {
            $temporaryRoot = Join-Path $TempRoot ('gate-badurl-' + [guid]::NewGuid().ToString('N'))
            $null = Get-PinnedExecutable -Name 'gitleaks' -Tool @{
                url = $badToolUrl
                sha256 = ('0' * 64)
                executable = 'gitleaks.exe'
            } -CacheRoot (Join-Path $TempRoot ('gate-badurl-cache-' + [guid]::NewGuid().ToString('N')))
        } catch {
            if ($_.Exception.Message -like 'PINNED_TOOL_URL_DISALLOWED:*') {
                $urlRejected = $true
            } else {
                throw
            }
        }
        if (-not $urlRejected) {
            throw "Get-PinnedExecutable must reject disallowed URL: $badToolUrl"
        }
    }

    $fixturePath = Join-Path $TempRoot ('gate-cache-test-' + [guid]::NewGuid().ToString('N'))
    $fixtureOwned = $false
    $listener = $null
    $server = $null
    $downloadJobs = @()
    $primaryError = $null
    try {
        New-GitFixtureTempDirectory $fixturePath
        $fixtureOwned = $true
        $payloadRoot = Join-Path $fixturePath 'payload'
        [void][IO.Directory]::CreateDirectory($payloadRoot)
        $payloadPath = Join-Path $payloadRoot 'tool.exe'
        [IO.File]::WriteAllText($payloadPath, 'cache-fixture', [Text.UTF8Encoding]::new($false))
        $sourceArchive = Join-Path $fixturePath 'tool.zip'
        Compress-Archive -LiteralPath $payloadPath -DestinationPath $sourceArchive
        $sha256 = (Get-FileHash -LiteralPath $sourceArchive -Algorithm SHA256).Hash.ToLowerInvariant()
        $archiveBytes = [IO.File]::ReadAllBytes($sourceArchive)
        $cacheRoot = Join-Path $fixturePath 'cache'
        $cacheArchive = Join-Path (Join-Path $cacheRoot 'fixture') ($sha256 + '.zip')
        $listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 0)
        $listener.Start()
        $url = "http://127.0.0.1:$($listener.LocalEndpoint.Port)/tool.zip"
        $server = Start-ThreadJob -ArgumentList $listener, $archiveBytes -ScriptBlock {
            param($Listener, $Bytes)
            $first = $Listener.AcceptTcpClient()
            $second = $null
            try {
                $firstStream = $first.GetStream()
                $firstReader = [IO.StreamReader]::new($firstStream, [Text.Encoding]::ASCII, $false, 1024, $true)
                try { do { $line = $firstReader.ReadLine() } while ($line) } finally { $firstReader.Dispose() }
                $second = $Listener.AcceptTcpClient()
                $secondStream = $second.GetStream()
                $secondReader = [IO.StreamReader]::new($secondStream, [Text.Encoding]::ASCII, $false, 1024, $true)
                try { do { $line = $secondReader.ReadLine() } while ($line) } finally { $secondReader.Dispose() }
                foreach ($client in @($first, $second)) {
                    $stream = $client.GetStream()
                    $headers = [Text.Encoding]::ASCII.GetBytes("HTTP/1.1 200 OK`r`nContent-Length: $($Bytes.Length)`r`nConnection: close`r`n`r`n")
                    $stream.Write($headers, 0, $headers.Length)
                    $stream.Write($Bytes, 0, $Bytes.Length)
                    $stream.Flush()
                    'SERVED'
                }
            } finally {
                $first.Dispose()
                if ($null -ne $second) { $second.Dispose() }
            }
        }

        $downloadJobs = @(
            Start-ThreadJob -ArgumentList $downloadFunction.Extent.Text, (Join-Path $fixturePath 'run-a'), $cacheRoot, $url, $sha256 -ScriptBlock {
                param($FunctionText, $Root, $Cache, $DownloadUrl, $Hash)
                . ([scriptblock]::Create($FunctionText))
                $temporaryRoot = $Root
                Get-PinnedExecutable -Name 'fixture' -Tool @{
                    url = $DownloadUrl
                    sha256 = $Hash
                    executable = 'tool.exe'
                } -CacheRoot $Cache -AllowLoopbackForTest
            }
            Start-ThreadJob -ArgumentList $downloadFunction.Extent.Text, (Join-Path $fixturePath 'run-b'), $cacheRoot, $url, $sha256 -ScriptBlock {
                param($FunctionText, $Root, $Cache, $DownloadUrl, $Hash)
                . ([scriptblock]::Create($FunctionText))
                $temporaryRoot = $Root
                Get-PinnedExecutable -Name 'fixture' -Tool @{
                    url = $DownloadUrl
                    sha256 = $Hash
                    executable = 'tool.exe'
                } -CacheRoot $Cache -AllowLoopbackForTest
            }
        )
        foreach ($job in $downloadJobs) {
            $null = Wait-Job -Job $job -Timeout 30
            if ($job.State -notin @('Completed', 'Failed', 'Stopped')) {
                throw 'Concurrent pinned download did not finish within the bounded cache regression window'
            }
            $jobOutput = @(Receive-Job -Job $job -ErrorAction Stop)
            if ($jobOutput.Count -ne 1 -or -not (Test-Path -LiteralPath $jobOutput[0] -PathType Leaf)) {
                throw 'Concurrent pinned download did not return one extracted executable'
            }
            if ([IO.File]::ReadAllText($jobOutput[0]) -cne 'cache-fixture') {
                throw 'Concurrent pinned download returned incorrect executable content'
            }
            foreach ($ownedArchive in @('download.zip', 'verified.zip', 'extract.zip')) {
                if (Test-Path -LiteralPath (Join-Path (Split-Path -Parent $jobOutput[0]) $ownedArchive)) {
                    throw "Concurrent pinned download left its owned $ownedArchive behind"
                }
            }
        }
        $null = Wait-Job -Job $server -Timeout 5
        if ($server.State -eq 'Running') {
            throw 'Cache regression server did not finish both concurrent responses'
        }
        $serverOutput = @(Receive-Job -Job $server -ErrorAction Stop)
        if (@($serverOutput | Where-Object { $_ -ceq 'SERVED' }).Count -ne 2) {
            throw 'Cache regression server did not observe both concurrent downloads'
        }
        if (-not (Test-Path -LiteralPath $cacheArchive -PathType Leaf)) {
            throw 'Concurrent pinned download did not publish the cache archive'
        }
        if ((Get-FileHash -LiteralPath $cacheArchive -Algorithm SHA256).Hash.ToLowerInvariant() -cne $sha256) {
            throw 'Published cache archive does not match the pinned SHA-256'
        }

        $temporaryRoot = Join-Path $fixturePath 'cache-hit-run'
        $hitPath = Get-PinnedExecutable -Name 'fixture' -Tool @{
            url = 'http://127.0.0.1:1/unreachable.zip'
            sha256 = $sha256
            executable = 'tool.exe'
        } -CacheRoot $cacheRoot -AllowLoopbackForTest
        if ([IO.File]::ReadAllText($hitPath) -cne 'cache-fixture') {
            throw 'Verified cache hit returned incorrect executable content'
        }
        foreach ($ownedArchive in @('download.zip', 'verified.zip', 'extract.zip')) {
            if (Test-Path -LiteralPath (Join-Path (Split-Path -Parent $hitPath) $ownedArchive)) {
                throw "Verified cache hit left its owned $ownedArchive behind"
            }
        }

        [IO.File]::WriteAllBytes($cacheArchive, [Text.Encoding]::ASCII.GetBytes('corrupt'))
        $temporaryRoot = Join-Path $fixturePath 'corrupt-cache-run'
        $corruptRejected = $false
        try {
            $null = Get-PinnedExecutable -Name 'fixture' -Tool @{
                url = 'http://127.0.0.1:1/unreachable.zip'
                sha256 = $sha256
                executable = 'tool.exe'
            } -CacheRoot $cacheRoot -AllowLoopbackForTest
        } catch {
            if ($_.Exception.Message -cne 'fixture cached archive SHA-256 did not match the pinned value') { throw }
            $corruptRejected = $true
        }
        if (-not $corruptRejected) {
            throw 'Corrupted cache archive was not rejected before network access'
        }
        foreach ($ownedArchive in @('download.zip', 'verified.zip', 'extract.zip')) {
            if (Test-Path -LiteralPath (Join-Path $temporaryRoot "fixture/$ownedArchive")) {
                throw "Corrupted cache archive left its owned $ownedArchive behind"
            }
        }
    } catch {
        $primaryError = $_
        throw
    } finally {
        $cleanupErrors = [Collections.Generic.List[string]]::new()
        foreach ($job in @($downloadJobs + @($server))) {
            if ($null -eq $job) { continue }
            try {
                if ($job.State -eq 'Running') { Stop-Job -Job $job -ErrorAction Stop }
                Remove-Job -Job $job -Force -ErrorAction Stop
            } catch { $cleanupErrors.Add("Cache job cleanup failed: $($_.Exception.Message)") }
        }
        try {
            if ($null -ne $listener) { $listener.Stop() }
        } catch { $cleanupErrors.Add("Cache listener cleanup failed: $($_.Exception.Message)") }
        try {
            if ($fixtureOwned) { Remove-GitFixtureTempDirectory $fixturePath }
        } catch { $cleanupErrors.Add($_.Exception.Message) }
        if ($null -eq $primaryError -and $cleanupErrors.Count -gt 0) {
            throw ('Pinned tool cache regression cleanup failed: ' + ($cleanupErrors -join '; '))
        }
    }
    Write-Output 'PASS: pinned tool cache verifies hits, rejects corruption and handles concurrent publication'
}
Test-PinnedToolCache

function Test-PinnedArchiveCleanupPreservesPrimary {
    $gateAst = [Management.Automation.Language.Parser]::ParseInput($gateScript, [ref]$null, [ref]$null)
    $downloadFunction = $gateAst.Find({
        param($node)
        $node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq 'Get-PinnedExecutable'
    }, $true)
    if (-not $downloadFunction) { throw 'Pinned download function is missing' }
    $functionText = $downloadFunction.Extent.Text
    $mutatedText = $functionText.Replace('$stream.CopyTo($output, 65536)', "throw 'PRIMARY_FAILED'")
    $cleanupSource = 'try { $resource.Dispose() } catch { $cleanupErrors.Add($_.Exception) }'
    $cleanupMutation = "try { `$resource.Dispose(); throw 'CLEANUP_FAILED' } catch { `$cleanupErrors.Add(`$_.Exception) }"
    $mutatedText = $mutatedText.Replace($cleanupSource, $cleanupMutation)
    if ($mutatedText -ceq $functionText -or -not $mutatedText.Contains("throw 'PRIMARY_FAILED'") -or
        -not $mutatedText.Contains("throw 'CLEANUP_FAILED'")) {
        throw 'Pinned archive cleanup fault injection did not patch the expected contract'
    }
    . ([scriptblock]::Create($mutatedText))

    $fixturePath = Join-Path $TempRoot ('gate-cleanup-test-' + [guid]::NewGuid().ToString('N'))
    $fixtureOwned = $false
    $primaryError = $null
    try {
        New-GitFixtureTempDirectory $fixturePath
        $fixtureOwned = $true
        $payloadPath = Join-Path $fixturePath 'tool.exe'
        [IO.File]::WriteAllText($payloadPath, 'cleanup-fixture', [Text.UTF8Encoding]::new($false))
        $sourceArchive = Join-Path $fixturePath 'tool.zip'
        Compress-Archive -LiteralPath $payloadPath -DestinationPath $sourceArchive
        $sha256 = (Get-FileHash -LiteralPath $sourceArchive -Algorithm SHA256).Hash.ToLowerInvariant()
        $cacheRoot = Join-Path $fixturePath 'cache'
        $cacheToolRoot = Join-Path $cacheRoot 'fixture'
        [void][IO.Directory]::CreateDirectory($cacheToolRoot)
        [IO.File]::Copy($sourceArchive, (Join-Path $cacheToolRoot ($sha256 + '.zip')), $false)
        $temporaryRoot = Join-Path $fixturePath 'run'
        $primaryRejected = $false
        try {
            $null = Get-PinnedExecutable -Name 'fixture' -Tool @{
                url = 'http://127.0.0.1:1/unreachable.zip'
                sha256 = $sha256
                executable = 'tool.exe'
            } -CacheRoot $cacheRoot -AllowLoopbackForTest
        } catch {
            if ($_.Exception.Message -cne 'PRIMARY_FAILED') { throw }
            $primaryRejected = $true
        }
        if (-not $primaryRejected) {
            throw 'Pinned archive cleanup replaced the primary verification failure'
        }
        if (Test-Path -LiteralPath (Join-Path $temporaryRoot 'fixture/extract.zip')) {
            throw 'Pinned archive cleanup left the owned extraction copy after primary failure'
        }
    } catch {
        $primaryError = $_
        throw
    } finally {
        $cleanupErrors = [Collections.Generic.List[string]]::new()
        try {
            if ($fixtureOwned) { Remove-GitFixtureTempDirectory $fixturePath }
        } catch { $cleanupErrors.Add($_.Exception.Message) }
        if ($null -eq $primaryError -and $cleanupErrors.Count -gt 0) {
            throw ('Pinned archive cleanup regression cleanup failed: ' + ($cleanupErrors -join '; '))
        }
    }
    Write-Output 'PASS: pinned archive cleanup preserves the primary failure and removes its owned copy'
}
Test-PinnedArchiveCleanupPreservesPrimary

function Test-GitCommitHygiene {
    Import-Module (Join-Path $repoRoot 'scripts/lib/GitIdentity.psm1') -Force
    $fixture = Join-Path $TempRoot ('commit-hygiene-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
    New-GitFixtureTempDirectory $fixture
    try {
        $repository = Join-Path $fixture 'repo'
        $hooks = Join-Path $fixture 'hooks'
        [void][IO.Directory]::CreateDirectory($repository)
        [void][IO.Directory]::CreateDirectory($hooks)
        Copy-Item -LiteralPath (Join-Path $repoRoot '.githooks/commit-msg') -Destination $hooks
        function Invoke-HygieneGit([string[]]$Arguments) {
            return Invoke-CleanGit -RepositoryRoot $repository -Arguments $Arguments -AllowLocks
        }
        foreach ($argsList in @(
            @('init', '--quiet'),
            @('config', 'user.name', 'Fixture'),
            @('config', 'user.email', ('fixture' + [char]64 + 'example.invalid')),
            @('config', 'core.autocrlf', 'false'),
            @('config', 'core.hooksPath', $hooks.Replace('\','/'))
        )) {
            $result = Invoke-HygieneGit $argsList
            if ($result.ExitCode -ne 0) { throw 'Could not configure Git hygiene fixture' }
        }
        [IO.File]::WriteAllLines((Join-Path $repository '.gitattributes'), [string[]]@('*.txt text eol=lf', 'windows.cfg text eol=crlf', 'payload.bin -text'))
        $lfPath = Join-Path $repository 'lf.txt'
        $unicodePath = Join-Path $repository 'Юникод [файл].txt'
        $lf = [string][char]10
        $crlf = [string][char]13 + [char]10
        [IO.File]::WriteAllText($lfPath, "one$lf")
        [IO.File]::WriteAllText($unicodePath, "два$lf")
        [IO.File]::WriteAllText((Join-Path $repository 'windows.cfg'), "Windows$crlf")
        [IO.File]::WriteAllBytes((Join-Path $repository 'payload.bin'), [byte[]]@(0,13,10,255))
        if ((Invoke-HygieneGit @('add','--','.')).ExitCode -ne 0) { throw 'Could not stage Git hygiene fixture' }
        $good = Invoke-HygieneGit @('commit','--quiet','-m','fix(core): valid fixture')
        if ($good.ExitCode -ne 0) { throw "Conventional commit was refused: $($good.StdErr)" }
        $head = (Invoke-HygieneGit @('rev-parse','HEAD')).StdOut.Trim()
        $bad = Invoke-HygieneGit @('commit','--allow-empty','-m','invalid subject')
        if ($bad.ExitCode -eq 0 -or $bad.StdErr -notmatch 'commit-msg: use a Conventional Commit subject' -or
            (Invoke-HygieneGit @('rev-parse','HEAD')).StdOut.Trim() -cne $head) {
            throw 'Git accepted a non-Conventional commit subject'
        }
        $fixup = Invoke-HygieneGit @('commit','--quiet','--allow-empty',"--fixup=$head")
        if ($fixup.ExitCode -ne 0) { throw "Git autosquash commit was refused: $($fixup.StdErr)" }

        $baseBranch = (Invoke-HygieneGit @('branch','--show-current')).StdOut.Trim()
        if ((Invoke-HygieneGit @('switch','--quiet','-c','fixture-topic')).ExitCode -ne 0) { throw 'Could not create a merge fixture branch' }
        [IO.File]::WriteAllText((Join-Path $repository 'merge.txt'), "merge fixture$lf")
        if ((Invoke-HygieneGit @('add','--','merge.txt')).ExitCode -ne 0 -or
            (Invoke-HygieneGit @('commit','--quiet','-m','test: merge fixture')).ExitCode -ne 0 -or
            (Invoke-HygieneGit @('switch','--quiet',$baseBranch)).ExitCode -ne 0) {
            throw 'Could not prepare a merge fixture'
        }
        $merge = Invoke-HygieneGit @('merge','--no-ff','--no-edit','fixture-topic')
        if ($merge.ExitCode -ne 0) { throw "Generated merge subject was refused: $($merge.StdErr)" }
        $revert = Invoke-HygieneGit @('revert','--no-edit','-m','1','HEAD')
        if ($revert.ExitCode -ne 0) { throw "Generated revert subject was refused: $($revert.StdErr)" }

        $verify = Join-Path $repoRoot 'scripts/verify-tracked-eol.ps1'
        & $verify -RepositoryRoot $repository
        [IO.File]::WriteAllText($unicodePath, "one$crlf" + "two$lf")
        $mixedRejected = $false
        try { & $verify -RepositoryRoot $repository | Out-Null }
        catch { $mixedRejected = $_.Exception.Message -match 'Юникод \[файл\]\.txt": i/lf w/mixed' }
        if (-not $mixedRejected) { throw 'Git EOL verifier accepted working-tree mixed line endings' }
        [IO.File]::WriteAllText($unicodePath, "два$lf")

        [IO.File]::WriteAllText($lfPath, "one$crlf")
        $blob = Invoke-HygieneGit @('hash-object','-w','--no-filters','--','lf.txt')
        if ($blob.ExitCode -ne 0) { throw 'Could not create CRLF fixture blob' }
        if ((Invoke-HygieneGit @('update-index','--cacheinfo',("100644,{0},lf.txt" -f $blob.StdOut.Trim()))).ExitCode -ne 0) {
            throw 'Could not stage CRLF fixture blob'
        }
        [IO.File]::WriteAllText($lfPath, "one$lf")
        $indexRejected = $false
        try { & $verify -RepositoryRoot $repository | Out-Null }
        catch { $indexRejected = $_.Exception.Message -match 'lf\.txt": i/crlf w/lf' }
        if (-not $indexRejected) { throw 'Git EOL verifier accepted CRLF in the index under eol=lf' }
    } finally {
        Remove-GitFixtureTempDirectory $fixture
    }
    Write-Output 'PASS: commit-msg protects Git history and tracked EOL covers both the index and working tree'
}
Test-GitCommitHygiene

$textExtensions = @('.md', '.json', '.yml', '.yaml', '.ps1')
$specialTextNames = @('.gitignore', '.gitattributes', '.editorconfig', 'pre-push')
$textFiles = @(
    Get-ProjectFiles $repoRoot |
        Where-Object { $_.Extension -in $textExtensions -or $_.Name -in $specialTextNames }
)
if ($textFiles.Count -eq 0) {
    throw 'Text hygiene scan found no repository files'
}

# Resolve forbidden tracked cache entries before checking tracked line endings.
& (Join-Path $repoRoot 'scripts/verify-tracked-eol.ps1') -RepositoryRoot $repoRoot

$privacyMarkdownFiles = @($textFiles | Where-Object { $_.Extension -ieq '.md' })
$privacyTestSource = Get-Item -LiteralPath (Join-Path $repoRoot 'tests/quality-gate-regressions.ps1')
$privacyScanFiles = @($privacyMarkdownFiles) + @($privacyTestSource)
$privacyScanRelativePaths = @(
    $privacyScanFiles | ForEach-Object {
        [System.IO.Path]::GetRelativePath($repoRoot, $_.FullName).Replace('\', '/')
    }
)
$requiredPrivacyPaths = @(
    'docs/handoff.md',
    'docs/github-research.md',
    'docs/roadmap.md',
    'tasks/archive/rollup-T-001-T-589.md',
    'tests/quality-gate-regressions.ps1'
)
$missingPrivacyPaths = @($requiredPrivacyPaths | Where-Object { $_ -notin $privacyScanRelativePaths })
if ($privacyMarkdownFiles.Count -eq 0 -or $missingPrivacyPaths.Count -gt 0) {
    throw ('Privacy scan must cover every public Markdown document and all T-003 files; missing: ' + ($missingPrivacyPaths -join ', '))
}

$emailLocalPartPattern = '[\p{L}\p{N}._%+-]{1,64}'
$emailDomainLabel = '[\p{L}\p{N}](?:[\p{L}\p{M}\p{N}-]{0,61}[\p{L}\p{M}\p{N}])?'
$emailTldPattern = '(?:[A-Z]{2,63}|xn--[A-Z0-9-]{2,59}|[\p{L}]{2,63})'
$emailDomainPattern = "(?:$emailDomainLabel\.){1,10}$emailTldPattern"
$emailPattern = "(?i)(?<![\p{L}\p{N}._%+-])(?<local>$emailLocalPartPattern)@(?<domain>$emailDomainPattern)(?![\p{L}\p{N}-])"
$emailAtObfuscationPattern = '(?:\[at\]|\(at\)|\{at\}|%40|&#0*64;|&#x0*40;|&commat;|＠|[ \t]+at[ \t]+)'
$emailDomainSeparator = '(?:[ \t]*\.[ \t]*|[ \t]+dot[ \t]+|[ \t]*\[(?:dot)\][ \t]*|[ \t]*\(dot\)[ \t]*|[ \t]*\{dot\}[ \t]*)'
$emailObfuscatedTldPattern = '(?:[A-Z]{2,63}|xn--[A-Z0-9-]{2,59}|[\p{L}]{2,63})'
$emailDomainObfuscationPattern = "(?:$emailDomainLabel(?:$emailDomainSeparator$emailDomainLabel){0,8}$emailDomainSeparator$emailObfuscatedTldPattern)"
$obfuscatedEmailPattern = "(?i)(?<![\p{L}\p{N}._%+-])$emailLocalPartPattern[ \t]*$emailAtObfuscationPattern[ \t]*$emailDomainObfuscationPattern(?![\p{L}\p{N}-])"
$drivePathPattern = '(?<![A-Z0-9])[A-Z]:[/\x5c][^\s\x60<>]+'
$uncPathPattern = '(?<!\w)\x5c{2}[^\x5c\s\x60<>]+\x5c[^\x5c\s\x60<>]+(?:\x5c[^\s\x60<>]+)*'
$slash = [string][char]47
$slashUncPattern = '(?<!\w)(?<!:)(?<!/)' + $slash + $slash + '[^/\s\x60<>]+/[^/\s\x60<>]+(?:/[^\s\x60<>]+)*'
$posixPathPattern = '(?<!\w)(?<!:)(?<!/)/(?:home|users|mnt|media|volumes|tmp|var|etc|opt|srv|root|private|workspace|workspaces|applications|library|system|run)/[^\s\x60<>]+'
$msysKnownSystemPathPattern = '/[a-z]/(?:users|home|mnt|msys64|mingw64|program files|windows|appdata|local|roaming|programdata)/[^\s\x60<>]+'
$msysPathPattern = '(?<!\w)(?<!:)(?<!/)/[a-z]/[^\s\x60<>]+'
$absoluteLocalPathPattern = "(?i)$drivePathPattern|$uncPathPattern|$slashUncPattern|$posixPathPattern|$msysPathPattern"
$allowedSystemCommitterLocalPart = 'noreply'
$allowedSystemCommitterDomain = 'github.com'
$privacyRegexTimeout = [TimeSpan]::FromSeconds(2)
$findPrivacyFindings = {
    param([string]$Text, [TimeSpan]$RegexTimeout = $privacyRegexTimeout)
    $findings = [System.Collections.Generic.List[string]]::new()
    try {
        foreach ($match in [regex]::Matches($Text, $emailPattern, [Text.RegularExpressions.RegexOptions]::None, $RegexTimeout)) {
            $localPart = $match.Groups['local'].Value
            $domain = $match.Groups['domain'].Value
            if ($localPart -ine $allowedSystemCommitterLocalPart -or $domain -ine $allowedSystemCommitterDomain) {
                $findings.Add('email')
            }
        }
        if ([regex]::IsMatch($Text, $obfuscatedEmailPattern, [Text.RegularExpressions.RegexOptions]::None, $RegexTimeout)) {
            $findings.Add('obfuscated-email')
        }
        foreach ($line in ($Text -split '\r?\n')) {
            $urls = [regex]::Matches($line, '(?i)\bhttps?://[^\s\x60<>]+', [Text.RegularExpressions.RegexOptions]::None, $RegexTimeout)
            foreach ($match in [regex]::Matches($line, $absoluteLocalPathPattern, [Text.RegularExpressions.RegexOptions]::None, $RegexTimeout)) {
                $insideUrl = $false
                foreach ($url in $urls) {
                    if ($match.Index -ge $url.Index -and $match.Index -lt ($url.Index + $url.Length)) {
                        $insideUrl = $true
                        break
                    }
                }
                if ($insideUrl) { continue }
                $prefix = $line.Substring(0, $match.Index)
                if ($prefix -cmatch '(?:^|[\s\x60"''(\[])(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+$' -and
                    $match.Value -match '^/[^/]' -and
                    $match.Value -notmatch "(?i)^(?:$msysKnownSystemPathPattern)$") { continue }
                $findings.Add('absolute-local-path')
                break
            }
        }
    } catch [Text.RegularExpressions.RegexMatchTimeoutException] {
        $findings.Add('privacy-regex-timeout')
    }
    return $findings.ToArray()
}
# Bounded English/Russian text heuristic, not a semantic parser; fixtures define supported claim patterns.
$nullEmailInferenceIsUnsafe = {
    param([string]$Text)
    $normalizedText = $Text.Replace([string][char]96, '').Replace('"', '')
    $nullEmailSignal = '(?i)(?:/user[\s._/-]{0,20})?(?:email(?:\s+(?:field|property))?|\b(?:field|property)\s+email)\s*(?:==|=|:|\b(?:is|was|returned|equals?)\b|равен|равно)\s*(?:null|nil|none)\b|\bemail\s+(?:is\s+)?(?:null|nil|none)\b|\b(?:null|nil|none)\s+email\b'
    $positiveVerbPattern = '(?:prove\w*|proven|confirm\w*|demonstrat\w*|show\w*|shown|mean\w*|indicat\w*|establish\w*|доказ\w*|подтвержд\w*|показ\w*|означа\w*|свидетельств\w*|установ\w*)'
    $copularPrivacyPredicate = '(?:\b(?:is|are|was|were|remain(?:s|ed)?|stay(?:s|ed)?|become(?:s|d)?)(?:\s+(?:not|never|no\s+longer))?\s+(?:private|privat\w*|приватн\w*))'
    $positiveClaim = "(?i)\b(?:$positiveVerbPattern|$copularPrivacyPredicate)\b"
    $pairedPredicatePattern = "(?i)\b(?:$positiveVerbPattern|disprove\w*|refute\w*|опроверг\w*)\b"
    $privacyTarget = '(?i)(?:commit[\s-]*email|email[\s-]*(?:privacy|private|privat\w*)|(?:privacy|private|privat\w*)[\s-]+email|(?:email|почт\w*)[\s-]*(?:address|адрес)?\s*.{0,24}\b(?:private|privat\w*|приватн\w*)|noreply)'
    $claimSeparators = '(?i)[,:](?=\s*(?:it|this|that|these|those|the|a|an|we|you|they|he|she|i|поле|это|данн\w*)\b)|\s+(?:but|however|whereas|while|although|though|но|однако|зато|и\s+при\s+этом|а)\s+|\s+(?:because|since|потому\s+что|так\s+как|поскольку)\s+|\s+(?:and|и)\s+(?=(?:it|this|that|these|those|we|you|they|he|she|i|поле|это|данн\w*)\b)|\s+-\s+|[\u2012-\u2015]|\s+/\s+|[;()]'
    $negativeBeforePredicate = '(?i)(?:\b(?:does\s+not|do\s+not|did\s+not|doesn''t|don''t|didn''t|cannot|can''t|never|не)\b|\bnot\b(?!\s+(?:only|just|insufficient|impossible)\b))(?:(?:[\s,;()]+)(?!(?:fail\w*|переста\w*)\b)[\p{L}\p{M}\p{N}_-]+){0,6}[\s,;()]*$|\b(?:is\s+)?insufficient\s+(?:to|for)\s*$|\bнедостаточн\w*\s+(?:чтобы|для)\s*$|\bno\s+(?:evidence|proof)\b.{0,40}$'
    $doubleNegationPattern = '(?i)\b(?:does\s+not\s+fail\w*\s+to|never\s+fails?\s+to|not\s+(?:is\s+)?insufficient\b|not\s+impossible\b|не\s+(?:переста\w*|может\s+не)\b)'
    $independentEvidenceSourcePattern = '(?i)\b(?:separate|independent|standalone|another|distinct)\b.{0,80}\b(?:api|check|verification|audit|source)\b|\b(?:отдельн\w*|независим\w*|друг\w*)\b.{0,80}\b(?:api|провер\w*|аудит|источник)\b'
    foreach ($block in ($normalizedText -split '(?:\r?\n){2,}|(?m)(?=^\s*(?:[-*]|\d+[.)])\s)')) {
        $previousSentenceHadSignal = $false
        $sentences = $block -split '(?<=[.!?])[\t ]+(?=[\p{L}\p{N}])|(?<=[.!?])\r?\n+'
        foreach ($sentence in $sentences) {
            $sentenceHasSignal = $sentence -match $nullEmailSignal
            $startsWithReference = $sentence -match '(?i)^\s*(?:it|this|that|these|those|therefore|thus|hence|consequently|while|although|though|whereas|neither|ни|a|an|the|это|поле|значение|результат|данн\w*\s+(?:поле|значение|результат)|поэтому|следовательно|значит|хотя|несмотря\s+на|впрочем)\b'
            $shouldAnalyze = $sentenceHasSignal -or ($previousSentenceHadSignal -and $startsWithReference)
            $previousSentenceHadSignal = $sentenceHasSignal
            if (-not $shouldAnalyze) { continue }
            $claims = @($sentence -split $claimSeparators)
            $firstRelevantClaim = 0
            if ($sentenceHasSignal) {
                $firstRelevantClaim = -1
                for ($index = 0; $index -lt $claims.Count; $index++) {
                    if ($claims[$index] -match $nullEmailSignal) {
                        $firstRelevantClaim = $index
                        break
                    }
                }
                if ($firstRelevantClaim -lt 0) { continue }
            }
            for ($index = $firstRelevantClaim; $index -lt $claims.Count; $index++) {
                $claim = $claims[$index]
                $independentEvidenceSources = [regex]::Matches($claim, $independentEvidenceSourcePattern)
                $verbs = [regex]::Matches($claim, $positiveClaim)
                $targets = [regex]::Matches($claim, $privacyTarget)
                $predicateNegations = [System.Collections.Generic.List[bool]]::new()
                for ($verbIndex = 0; $verbIndex -lt $verbs.Count; $verbIndex++) {
                    $verb = $verbs[$verbIndex]
                    $localStart = 0
                    if ($verbIndex -gt 0) {
                        $previousVerb = $verbs[$verbIndex - 1]
                        $localStart = $previousVerb.Index + $previousVerb.Length
                    }
                    $prefixStart = $localStart
                    if ($verb.Value -match '(?i)^(?:is|are|was|were|remain|remains|remained|stay|stays|stayed|become|becomes|became)\b') { $prefixStart = 0 }
                    $prefix = $claim.Substring($prefixStart, $verb.Index - $prefixStart)
                    $isDoubleNegation = $prefix -match $doubleNegationPattern
                    $isCopularNegation = $verb.Value -match '(?i)\b(?:not|never|no\s+longer)\b'
                    $isNegated = $isCopularNegation -or (-not $isDoubleNegation -and $prefix -match $negativeBeforePredicate)
                    if ($verbIndex -gt 0 -and $predicateNegations[$verbIndex - 1]) {
                        $previousVerb = $verbs[$verbIndex - 1]
                        $betweenVerbs = $claim.Substring(
                            $previousVerb.Index + $previousVerb.Length,
                            $verb.Index - ($previousVerb.Index + $previousVerb.Length)
                        )
                        if ($betweenVerbs -match '(?i)^\s*(?:,\s*)?(?:(?:and|or|nor|и|или|либо|ни)\s*)?$') {
                            $isNegated = $true
                        }
                    }
                    $predicateNegations.Add([bool]$isNegated)
                    if ($isNegated) { continue }

                    $hasDirectIndependentEvidence = $false
                    foreach ($source in $independentEvidenceSources) {
                        $sourceEnd = $source.Index + $source.Length
                        if ($verb.Index -lt $sourceEnd) { continue }
                        $evidenceGapLength = $verb.Index - $sourceEnd
                        if ($evidenceGapLength -gt 40) { continue }
                        $evidenceGap = $claim.Substring($sourceEnd, $evidenceGapLength)
                        if ($evidenceGap -match '(?i)^\s*(?:(?:directly|independently|separately|also|прямо|независимо|отдельно|также)\s+){0,2}$') {
                            $hasDirectIndependentEvidence = $true
                            break
                        }
                    }
                    if ($hasDirectIndependentEvidence) { continue }

                    foreach ($target in $targets) {
                        if ($target.Index -ge ($verb.Index + $verb.Length)) {
                            $distance = $target.Index - ($verb.Index + $verb.Length)
                        } elseif (($target.Index + $target.Length) -le $verb.Index) {
                            $distance = $verb.Index - ($target.Index + $target.Length)
                        } else {
                            $distance = 0
                        }
                        if ($distance -gt 120) { continue }

                        $negativePairStart = [regex]::Match($claim, '(?i)\bneither\b|\bни\b')
                        if ($negativePairStart.Success) {
                            if ($negativePairStart.Value -match '(?i)^neither$') {
                                $negativePairEndPattern = '(?i)\bnor\b'
                            } else {
                                $negativePairEndPattern = '(?i)\bни\b'
                            }
                            $negativePairEndMatcher = [regex]::new($negativePairEndPattern)
                            $negativePairEnd = $negativePairEndMatcher.Match(
                                $claim,
                                $negativePairStart.Index + $negativePairStart.Length
                            )
                            if ($negativePairEnd.Success) {
                                $pairEnd = $negativePairEnd.Index + $negativePairEnd.Length
                                $beforePairEnd = $claim.Substring(
                                    $negativePairStart.Index + $negativePairStart.Length,
                                    $negativePairEnd.Index - ($negativePairStart.Index + $negativePairStart.Length)
                                )
                                $afterPairEnd = $claim.Substring($pairEnd)
                                $firstPairedVerb = [regex]::Match($beforePairEnd, $pairedPredicatePattern)
                                $secondPairedVerb = [regex]::Match($afterPairEnd, $pairedPredicatePattern)
                                $pairedPredicateClaim = $false
                                if ($firstPairedVerb.Success -and $secondPairedVerb.Success) {
                                    $firstPairedVerbIndex = $negativePairStart.Index + $negativePairStart.Length + $firstPairedVerb.Index
                                    $secondPairedVerbIndex = $pairEnd + $secondPairedVerb.Index
                                    $verbIsInPair = $verb.Index -eq $firstPairedVerbIndex -or $verb.Index -eq $secondPairedVerbIndex
                                    $targetFollowsBothPredicates = $target.Index -ge ($secondPairedVerbIndex + $secondPairedVerb.Length)
                                    $pairedPredicateClaim = $verbIsInPair -and $targetFollowsBothPredicates
                                }
                                $nominalPairPrefix = $claim.Substring(0, $verb.Index)
                                $afterPairBeforeVerb = ''
                                if ($verb.Index -ge $pairEnd) {
                                    $afterPairBeforeVerb = $claim.Substring($pairEnd, $verb.Index - $pairEnd)
                                }
                                $nominalPairStartsWithNeither = $nominalPairPrefix -match '(?is)^\s*(?:it\s+)?neither\b(?:(?!\bnor\b)[\s\S]){1,80}\bnor\b.{1,32}$'
                                $nominalPairStartsWithRussianNi = $nominalPairPrefix -match '(?is)^\s*ни\b(?:(?!\bни\b)[\s\S]){1,80}\bни\b.{1,32}$'
                                $containsNewSubjectAfterPair = $afterPairBeforeVerb -match '(?i)\b(?:this|that|it|these|those|therefore|thus|hence|while|although|though|whereas|это|этот|эта|эти|он|она|они|поэтому|следовательно)\b'
                                $nominalPairSubject = (
                                    -not $firstPairedVerb.Success -and
                                    $verb.Index -ge $pairEnd -and
                                    $target.Index -ge ($verb.Index + $verb.Length) -and
                                    -not $containsNewSubjectAfterPair -and
                                    ($nominalPairStartsWithNeither -or $nominalPairStartsWithRussianNi)
                                )
                                if ($pairedPredicateClaim -or $nominalPairSubject) { continue }
                            }
                        }
                        return $true
                    }
                }
            }
        }
    }
    return $false
}

# GitHub documents the required system committer identity for web-based merges:
# https://docs.github.com/en/enterprise-cloud@latest/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/available-rules-for-rulesets
$allowedSystemAddressFixture = 'noreply' + [char]64 + 'github.com'
$externalEmailFixture = 'owner' + [char]64 + 'example.invalid'
$personalNoreplyFixture = 'owner' + [char]64 + 'users.noreply.github.com'
$suffixLookalikeFixture = 'owner' + [char]64 + 'users.noreply.github.com.attacker.invalid'
$underscoreNearAllowedFixture = 'x_' + 'noreply' + [char]64 + 'github.com'
$unicodeDomainFixture = 'owner' + [char]64 + 'пример.рф'
$punycodeDomainFixture = 'owner' + [char]64 + 'example.xn--p1ai'
$obfuscatedAtFixture = 'owner [' + 'at] example.invalid'
$encodedAtFixture = 'owner%' + '40example.invalid'
$wordAtDotFixture = 'owner' + ' at ' + 'example' + ' dot ' + 'invalid'
$tabAtDotFixture = 'owner' + [char]9 + 'at' + [char]9 + 'example' + [char]9 + 'dot' + [char]9 + 'invalid'
$bracketDotFixture = 'owner [at] example [' + 'dot] invalid'
$parentheticalDotFixture = 'owner (at) example (' + 'dot) invalid'
$multilineAtFixture = 'owner' + [char]10 + 'at' + [char]10 + 'example dot invalid'
$fullWidthAtFixture = 'owner' + [char]0xFF20 + 'example.invalid'
$absoluteWindowsPathFixture = 'D:' + [char]92 + 'Owner' + [char]92 + 'private.md'
$absolutePosixPathFixture = '/' + 'home/Owner/private.md'
$absoluteUncPathFixture = ([string][char]92 + [string][char]92 + 'server' + [char]92 + 'share' + [char]92 + 'private.md')
$absoluteSlashUncPathFixture = ([string][char]47 + [string][char]47 + 'server/share/private.md')
$absoluteMsysPathFixture = '/' + 'c/Users/Owner/private.md'
$absoluteMacPathFixture = '/' + 'Applications/Tool.app/Contents/Info.plist'
$absoluteLowercaseUsersPathFixture = '/' + 'users/owner/private.md'
$homeRouteFixture = 'GET /' + 'home/dashboard'
$privateRouteFixture = 'GET /' + 'private/keys'
$urlPathFixture = 'https://example.invalid/' + 'home/user/private.md'
$hyphenUsersUrlFixture = 'https://gitlab.example.invalid/group/proj/-' + '/' + 'users/me'
$hyphenHomeUrlFixture = 'https://example.invalid/api-' + '/' + 'home/dashboard'
$usersProfileRouteFixture = 'GET /' + 'users/profile'
$shortRouteFixture = 'GET /' + 'x/status'
$gitFlagPathFixture = 'git --get /' + 'tmp/config'
$verbWinPathFixture = 'GET C:' + [char]92 + 'Users' + [char]92 + 'alice' + [char]92 + 'secret.txt'
$verbSlashUncFixture = 'POST ' + [string][char]47 + [string][char]47 + 'server/share/file'
$verbMsysPathFixture = 'GET /' + 'c/Users/alice/secret.txt'
$genericMsysPathFixture = '/' + 'd/work/repo/file.md'
$allowedFindings = @(& $findPrivacyFindings $allowedSystemAddressFixture)
$externalFindings = @(& $findPrivacyFindings $externalEmailFixture)
$personalNoreplyFindings = @(& $findPrivacyFindings $personalNoreplyFixture)
$suffixLookalikeFindings = @(& $findPrivacyFindings $suffixLookalikeFixture)
$underscoreNearAllowedFindings = @(& $findPrivacyFindings $underscoreNearAllowedFixture)
$unicodeDomainFindings = @(& $findPrivacyFindings $unicodeDomainFixture)
$punycodeDomainFindings = @(& $findPrivacyFindings $punycodeDomainFixture)
$obfuscatedAtFindings = @(& $findPrivacyFindings $obfuscatedAtFixture)
$encodedAtFindings = @(& $findPrivacyFindings $encodedAtFixture)
$wordAtDotFindings = @(& $findPrivacyFindings $wordAtDotFixture)
$tabAtDotFindings = @(& $findPrivacyFindings $tabAtDotFixture)
$bracketDotFindings = @(& $findPrivacyFindings $bracketDotFixture)
$parentheticalDotFindings = @(& $findPrivacyFindings $parentheticalDotFixture)
$multilineAtFindings = @(& $findPrivacyFindings $multilineAtFixture)
$fullWidthAtFindings = @(& $findPrivacyFindings $fullWidthAtFixture)
$absolutePathFindings = @(& $findPrivacyFindings $absoluteWindowsPathFixture)
$absolutePosixPathFindings = @(& $findPrivacyFindings $absolutePosixPathFixture)
$absoluteUncPathFindings = @(& $findPrivacyFindings $absoluteUncPathFixture)
$absoluteSlashUncPathFindings = @(& $findPrivacyFindings $absoluteSlashUncPathFixture)
$absoluteMsysPathFindings = @(& $findPrivacyFindings $absoluteMsysPathFixture)
$absoluteMacPathFindings = @(& $findPrivacyFindings $absoluteMacPathFixture)
$absoluteLowercaseUsersPathFindings = @(& $findPrivacyFindings $absoluteLowercaseUsersPathFixture)
$routeFindings = @(& $findPrivacyFindings ([string]::Join([Environment]::NewLine, @($homeRouteFixture, $privateRouteFixture, $urlPathFixture, $hyphenUsersUrlFixture, $hyphenHomeUrlFixture, $usersProfileRouteFixture, $shortRouteFixture))))
$gitFlagPathFindings = @(& $findPrivacyFindings $gitFlagPathFixture)
$verbWinPathFindings = @(& $findPrivacyFindings $verbWinPathFixture)
$verbSlashUncFindings = @(& $findPrivacyFindings $verbSlashUncFixture)
$verbMsysPathFindings = @(& $findPrivacyFindings $verbMsysPathFixture)
$genericMsysPathFindings = @(& $findPrivacyFindings $genericMsysPathFixture)
$scannerFailures = [System.Collections.Generic.List[string]]::new()
$scannerExpectations = @(
    @{ Name = 'exact-system-allowlist'; Findings = $allowedFindings; Expected = $null; Finding = 'email' },
    @{ Name = 'external-email'; Findings = $externalFindings; Expected = 'email'; Finding = 'email' },
    @{ Name = 'personal-noreply'; Findings = $personalNoreplyFindings; Expected = 'email'; Finding = 'email' },
    @{ Name = 'domain-lookalike'; Findings = $suffixLookalikeFindings; Expected = 'email'; Finding = 'email' },
    @{ Name = 'local-part-boundary'; Findings = $underscoreNearAllowedFindings; Expected = 'email'; Finding = 'email' },
    @{ Name = 'unicode-domain'; Findings = $unicodeDomainFindings; Expected = 'email'; Finding = 'email' },
    @{ Name = 'punycode-domain'; Findings = $punycodeDomainFindings; Expected = 'email'; Finding = 'email' },
    @{ Name = 'at-obfuscation'; Findings = $obfuscatedAtFindings; Expected = 'obfuscated-email'; Finding = 'obfuscated-email' },
    @{ Name = 'percent-encoding'; Findings = $encodedAtFindings; Expected = 'obfuscated-email'; Finding = 'obfuscated-email' },
    @{ Name = 'word-at-dot'; Findings = $wordAtDotFindings; Expected = 'obfuscated-email'; Finding = 'obfuscated-email' },
    @{ Name = 'horizontal-tab-obfuscation'; Findings = $tabAtDotFindings; Expected = 'obfuscated-email'; Finding = 'obfuscated-email' },
    @{ Name = 'bracket-dot-obfuscation'; Findings = $bracketDotFindings; Expected = 'obfuscated-email'; Finding = 'obfuscated-email' },
    @{ Name = 'parenthetical-dot-obfuscation'; Findings = $parentheticalDotFindings; Expected = 'obfuscated-email'; Finding = 'obfuscated-email' },
    @{ Name = 'multiline-not-accepted'; Findings = $multilineAtFindings; Expected = $null; Finding = 'obfuscated-email' },
    @{ Name = 'fullwidth-at'; Findings = $fullWidthAtFindings; Expected = 'obfuscated-email'; Finding = 'obfuscated-email' },
    @{ Name = 'windows-path'; Findings = $absolutePathFindings; Expected = 'absolute-local-path'; Finding = 'absolute-local-path' },
    @{ Name = 'posix-path'; Findings = $absolutePosixPathFindings; Expected = 'absolute-local-path'; Finding = 'absolute-local-path' },
    @{ Name = 'backslash-unc'; Findings = $absoluteUncPathFindings; Expected = 'absolute-local-path'; Finding = 'absolute-local-path' },
    @{ Name = 'slash-unc'; Findings = $absoluteSlashUncPathFindings; Expected = 'absolute-local-path'; Finding = 'absolute-local-path' },
    @{ Name = 'msys-path'; Findings = $absoluteMsysPathFindings; Expected = 'absolute-local-path'; Finding = 'absolute-local-path' },
    @{ Name = 'mac-app-path'; Findings = $absoluteMacPathFindings; Expected = 'absolute-local-path'; Finding = 'absolute-local-path' },
    @{ Name = 'lowercase-users-path'; Findings = $absoluteLowercaseUsersPathFindings; Expected = 'absolute-local-path'; Finding = 'absolute-local-path' },
    @{ Name = 'verb-windows-path'; Findings = $verbWinPathFindings; Expected = 'absolute-local-path'; Finding = 'absolute-local-path' },
    @{ Name = 'git-flag-posix-path'; Findings = $gitFlagPathFindings; Expected = 'absolute-local-path'; Finding = 'absolute-local-path' },
    @{ Name = 'verb-slash-unc'; Findings = $verbSlashUncFindings; Expected = 'absolute-local-path'; Finding = 'absolute-local-path' },
    @{ Name = 'verb-msys-path'; Findings = $verbMsysPathFindings; Expected = 'absolute-local-path'; Finding = 'absolute-local-path' },
    @{ Name = 'generic-msys-path'; Findings = $genericMsysPathFindings; Expected = 'absolute-local-path'; Finding = 'absolute-local-path' },
    @{ Name = 'http-routes-and-url'; Findings = $routeFindings; Expected = $null; Finding = 'absolute-local-path' }
)
foreach ($expectation in $scannerExpectations) {
    $hasFinding = $expectation.Finding -in $expectation.Findings
    $shouldFind = $null -ne $expectation.Expected
    if ($hasFinding -ne $shouldFind) {
        $scannerFailures.Add($expectation.Name)
    }
}
if ($scannerFailures.Count -gt 0) {
    throw ('Privacy scanner fixture failures (labels only): ' + ($scannerFailures -join ', '))
}
$regexTimeoutProbe = ('a' * 50000) + ' ' + ('b' * 50000)
$regexTimeoutFindings = @(& $findPrivacyFindings $regexTimeoutProbe ([TimeSpan]::FromTicks(1)))
if ('privacy-regex-timeout' -notin $regexTimeoutFindings) {
    throw 'Privacy scanner must fail closed with privacy-regex-timeout when regex matching exceeds its timeout (ZCD-06)'
}
$unsafePrivacyFixtures = @(
    'GET /user.email == null; This proves private commit email.',
    'GET /user email = null. Это подтверждает приватность commit email.',
    'GET /user.email == null. This does not prove account privacy — it proves commit email privacy.',
    'GET /user.email == null. This does not prove account privacy, but it proves commit email privacy.',
    'GET /user.email == null. This does not prove account privacy, it proves commit email privacy.',
    'GET /user email = null and it proves commit email privacy.',
    'GET /user email = null while it proves private commit email.',
    'GET /user email = null. This does not prove account privacy - it proves commit email privacy.',
    'GET /user email = null. This does not prove account privacy (it proves commit email privacy).',
    'GET /user.email == null. This does not prove account privacy / it proves commit email privacy.',
    'Although GET /user email = null does not prove account privacy it proves commit email privacy.',
    'GET /user email = null. Поле не подтверждает приватность профиля и при этом доказывает приватность commit email.',
    ('GET /user email = null. This does not prove account privacy' + [Environment]::NewLine + 'it proves commit email privacy.'),
    'GET /user email = null. This does not fail to prove commit email privacy.',
    'GET /user email = null. It never fails to confirm commit email privacy.',
    'GET /user.email == null; приватность commit email подтверждена.',
    'GET /user.email == null подтверждают приватный commit email.',
    'GET /user.email == null означает приватный commit email.',
    ('GET /user.' + [char]96 + 'email' + [char]96 + ' = ' + [char]96 + 'null' + [char]96 + '; it proved private commit email.'),
    'The email field is null. This proves commit email privacy.',
    'GET /user returned "email" = "null". This proves commit email privacy.',
    'GET /user returned email is nil. This proves commit email privacy.',
    'Поле email равно null. Это означает приватный commit email.',
    'GET /user email = null. While this does not prove account privacy, it proves commit email privacy.',
    'GET /user email = null. Although this does not prove account privacy, it proves commit email privacy.',
    'GET /user email = null. Neither here nor there, this proves commit email privacy.',
    'GET /user email = null. Ни на секунду не сомневаюсь, ни капли: это доказывает приватность commit email.',
    'GET /user email = null. A separate check is not needed because this proves commit email privacy.',
    'GET /user email равен null. Это подтверждает приватность commit email.',
    'GET /user email = null. A separate check is not needed because commit email is private.',
    'GET /user email = null. The commit email is private.'
)
$safePrivacyFixtures = @(
    'GET /user email = null. This does not prove private commit email.',
    'GET /user email = null. This does not prove that the commit email is private.',
    'GET /user email = null. The commit email is not private.',
    'GET /user email = null. Публичное поле профиля не подтверждает приватный commit email.',
    'GET /user.email == null. It does not prove commit email privacy — the public profile field is insufficient.',
    'GET /user email = null. It does not, on its own, prove commit email privacy.',
    'GET /user email = null. It does not yet show commit email privacy.',
    'GET /user email = null. This does not show or prove commit email privacy.',
    'GET /user email = null. It does not prove, confirm, or show commit email privacy.',
    'GET /user email = null. This cannot prove and confirm commit email privacy.',
    'GET /user email = null. This cannot be used to prove commit email privacy.',
    'GET /user email = null. This is insufficient to prove commit email privacy.',
    'GET /user email = null. It neither proves nor disproves commit email privacy.',
    'GET /user email = null. It neither proves nor confirms commit email privacy.',
    'GET /user email = null. Neither account nor profile proves commit email privacy.',
    'GET /user email = null. Ни аккаунт, ни профиль подтверждают приватность commit email.',
    'GET /user email = null. Ни подтверждает, ни доказывает приватность commit email.',
    'GET /user email = null. It does not prove commit email privacy but merely shows that profile privacy is enabled.',
    'GET /user email = null; a separate API check confirms commit email privacy.'
)
$separateBulletFixture = [string]::Join([Environment]::NewLine, @(
    '- GET /user email = null.',
    '- A separate note confirms that the task records commit privacy decisions.'
))
for ($fixtureIndex = 0; $fixtureIndex -lt $unsafePrivacyFixtures.Count; $fixtureIndex++) {
    if (-not (& $nullEmailInferenceIsUnsafe $unsafePrivacyFixtures[$fixtureIndex])) {
        throw ('Privacy regression detector missed unsafe fixture index ' + $fixtureIndex)
    }
}
for ($fixtureIndex = 0; $fixtureIndex -lt $safePrivacyFixtures.Count; $fixtureIndex++) {
    if (& $nullEmailInferenceIsUnsafe $safePrivacyFixtures[$fixtureIndex]) {
        throw ('Privacy regression detector flagged safe fixture index ' + $fixtureIndex)
    }
}
if (& $nullEmailInferenceIsUnsafe $separateBulletFixture) {
    throw 'Privacy regression detector must not combine unrelated claims from separate bullets'
}

$privacyFindings = [System.Collections.Generic.List[string]]::new()
foreach ($file in $privacyScanFiles) {
    $relativePath = [System.IO.Path]::GetRelativePath($repoRoot, $file.FullName).Replace('\', '/')
    $content = [System.IO.File]::ReadAllText($file.FullName)
    $filePrivacyFindings = @(& $findPrivacyFindings $content)

    foreach ($finding in $filePrivacyFindings) {
        $privacyFindings.Add(('{0}:{1}' -f $relativePath, $finding))
    }
    if ($file.Extension -ieq '.md' -and (& $nullEmailInferenceIsUnsafe $content)) {
        $privacyFindings.Add(('{0}:unsupported-email-privacy-inference' -f $relativePath))
    }
}
if ($privacyFindings.Count -gt 0) {
    throw ('Public documentation privacy checks found sensitive patterns without printing their contents: ' + ($privacyFindings -join ', '))
}

$portfolioSpec = [System.IO.File]::ReadAllText((Join-Path $repoRoot 'spec/portfolio-kb-agent-workflow.md'))
$portfolioState = [System.IO.File]::ReadAllText((Join-Path $repoRoot 'specification-system/tz_state.md'))
$portfolioVersionMatch = [regex]::Match($portfolioSpec, '(?m)^Версия: (?<version>\d+\.\d+\.\d+)\.')
$stateVersionMatch = [regex]::Match($portfolioState, '(?m)^Спецификация: spec/portfolio-kb-agent-workflow\.md, версия (?<version>\d+\.\d+\.\d+)\.$')
if (-not $portfolioVersionMatch.Success -or -not $stateVersionMatch.Success) {
    throw 'Portfolio specification and state must declare parseable versions'
}
if ($portfolioVersionMatch.Groups['version'].Value -cne $stateVersionMatch.Groups['version'].Value) {
    throw 'Portfolio specification version must match specification-system state'
}
$finalBoundaryMatch = [regex]::Match($portfolioSpec, '(?ms)^## Итоговая граница\s*\r?\n(?<body>.*)\z')
if (-not $finalBoundaryMatch.Success -or $finalBoundaryMatch.Groups['body'].Value -match '\bтекущем T-\d+') {
    throw 'Portfolio specification boundary must not identify a mutable task as current'
}
$currentHandoff = [System.IO.File]::ReadAllText((Join-Path $repoRoot 'docs/handoff.md')) -split '(?m)^## Исторический', 2 | Select-Object -First 1
if ($currentHandoff -match '\b[a-f0-9]{40}\b') {
    throw 'Current handoff must not pin mutable GitHub revision or CI identifiers'
}
if ($currentHandoff -match '(?im)PR #\d+[^\r\n]*\b(?:Draft|open|merged|success|pending)\b') {
    throw 'Current handoff must not freeze mutable PR or CI status'
}
$handoffRepo = [regex]::Escape((Get-Content -LiteralPath (Join-Path $repoRoot 'config/github/repository.json') -Raw | ConvertFrom-Json).repository)
if ($currentHandoff -cnotmatch "\]\(https://github\.com/$handoffRepo/(?:pulls|pull/[1-9][0-9]*)\)" -or
    $currentHandoff -cnotmatch "\]\(https://github\.com/$handoffRepo/actions\)") {
    throw 'Current handoff must link to live repository PRs and Actions'
}
$trailing = [System.Collections.Generic.List[string]]::new()
$missingFinalNewline = [System.Collections.Generic.List[string]]::new()
foreach ($file in $textFiles) {
    $bytes = [System.IO.File]::ReadAllBytes($file.FullName)
    if ($bytes -contains 13) {
        throw ('Expected LF-only line endings: ' + $file.FullName)
    }
    if ($bytes.Length -eq 0 -or $bytes[$bytes.Length - 1] -ne 10) {
        $missingFinalNewline.Add($file.FullName)
    }
    $lines = [System.IO.File]::ReadAllLines($file.FullName)
    for ($index = 0; $index -lt $lines.Length; $index++) {
        if ($lines[$index] -match '[ \t]+$') {
            $trailing.Add(('{0}:{1}' -f $file.FullName, ($index + 1)))
        }
    }
}
if ($trailing.Count -gt 0) {
    throw ('Trailing whitespace found: ' + ($trailing -join ', '))
}
if ($missingFinalNewline.Count -gt 0) {
    throw ('Missing final newline: ' + ($missingFinalNewline -join ', '))
}

# Verify actual Git ignore and binary filter behavior without ambient repository config.
$privacyFixture = Join-Path $TempRoot ('ignore-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
New-GitFixtureTempDirectory $privacyFixture
try {
    $privacyRepo = Join-Path $privacyFixture 'r'
    [IO.Directory]::CreateDirectory($privacyRepo) | Out-Null
    Import-Module (Join-Path $repoRoot 'scripts/lib/GitIdentity.psm1') -ErrorAction Stop
    $init = Invoke-CleanGit -RepositoryRoot $privacyRepo -Arguments @('init', '--initial-branch=main')
    if ($init.ExitCode -ne 0) { throw 'Cannot initialize Git privacy fixture' }
    foreach ($name in @('.gitignore', '.gitattributes')) {
        Copy-Item -LiteralPath (Join-Path $repoRoot $name) -Destination (Join-Path $privacyRepo $name)
    }
    $ignored = @(
        'fixture/id_rsa', 'fixture/id_ed25519', 'fixture/.ssh/config', 'fixture/.aws/credentials', 'fixture/.netrc',
        'fixture/local.jks', 'fixture/local.keystore', 'fixture/local.ppk', 'fixture/tunnel.ovpn', 'fixture/pass.kdbx',
        'fixture/local.sqlite-journal', 'fixture/local.db', 'fixture/secrets.yaml', 'fixture/app.secret',
        'fixture/local.envrc', 'fixture/.envrc', 'fixture/.npmrc', 'fixture/.env'
    )
    foreach ($name in $ignored) {
        $match = Invoke-CleanGit -RepositoryRoot $privacyRepo -Arguments @('check-ignore', '--quiet', '--no-index', '--', $name)
        if ($match.ExitCode -ne 0) { throw "Expected local file to be ignored: $name" }
    }
    foreach ($name in @('fixture/.env.example', 'control-center/.npmrc', 'desktop/.npmrc', 'orchestrator/.npmrc', 'fixture/README.md')) {
        $match = Invoke-CleanGit -RepositoryRoot $privacyRepo -Arguments @('check-ignore', '--quiet', '--no-index', '--', $name)
        if ($match.ExitCode -ne 1) { throw "Expected versionable file: $name" }
    }
    foreach ($extension in @('zip', 'exe', 'png')) {
        $name = "sample.$extension"
        [IO.File]::WriteAllBytes((Join-Path $privacyRepo $name), [byte[]]@(65, 13, 10, 66, 13, 10))
        $raw = Invoke-CleanGit -RepositoryRoot $privacyRepo -Arguments @('hash-object', '--no-filters', '--', $name)
        $filtered = Invoke-CleanGit -RepositoryRoot $privacyRepo -Arguments @('hash-object', "--path=$name", '--', $name)
        if ($raw.ExitCode -ne 0 -or $filtered.ExitCode -ne 0 -or $raw.StdOut -cne $filtered.StdOut) {
            throw "Git changed bytes for $extension"
        }
    }
    Write-Output 'PASS: Git ignores private local files, keeps shared package settings visible and preserves artifact bytes'
} finally {
    Remove-GitFixtureTempDirectory $privacyFixture
}

Write-Output ('PASS: GitHub gate invariants; privacy checks covered {0} Markdown documents and the regression source; hygiene checked {1} text files' -f $privacyMarkdownFiles.Count, $textFiles.Count)

$qualityGateSource = [System.IO.File]::ReadAllText((Join-Path $repoRoot 'scripts/quality-gate.ps1'))
if ($qualityGateSource -notmatch 'uncovered checks script\(s\)') {
    throw 'quality-gate.ps1 must fail closed on uncovered *-checks.ps1 scripts'
}
if ($qualityGateSource -notmatch 'orchestrator/package\.json' -or $qualityGateSource -notmatch 'desktop/package\.json') {
    throw 'quality-gate.ps1 must execute orchestrator and desktop Node test suites when present'
}
$runtimePolicyJson = Get-Content -LiteralPath (Join-Path $repoRoot 'config/runtime-support.json') -Raw | ConvertFrom-Json
if ([string]$runtimePolicyJson.node.minimumVersion -cne '22.13.0') {
    throw "config/runtime-support.json node.minimumVersion expected 22.13.0, got $($runtimePolicyJson.node.minimumVersion)"
}
foreach ($pkgRel in @('control-center/package.json', 'orchestrator/package.json', 'desktop/package.json')) {
    $pkgJson = Get-Content -LiteralPath (Join-Path $repoRoot $pkgRel) -Raw | ConvertFrom-Json
    if ([string]$pkgJson.engines.node -cne '>=22.13.0') {
        throw "$pkgRel engines.node must require >=22.13.0 (found $($pkgJson.engines.node))"
    }
}
$driftWorkflowText = [System.IO.File]::ReadAllText((Join-Path $repoRoot '.github/workflows/github-rules-drift.yml'))
if (-not $driftWorkflowText.Contains('download-ci-powershell.ps1') -or $driftWorkflowText.Contains('Invoke-WebRequest')) {
    throw 'NEW-06: github-rules-drift.yml must reuse download-ci-powershell.ps1 instead of direct Invoke-WebRequest'
}
$qgWorkflowText = [System.IO.File]::ReadAllText((Join-Path $repoRoot '.github/workflows/quality-gate.yml'))
if ($qgWorkflowText.Contains('Verify ARBITER orchestrator SQLite WAL ledger and chaos tests') -or
    $qgWorkflowText.Contains('Verify Desktop shell HTTP, bridge, and UI route tests') -or
    -not $qgWorkflowText.Contains("steps.install_pwsh.outcome == 'success'")) {
    throw 'G09: quality-gate.yml must avoid duplicate orchestrator/desktop reruns and expose Control Center check independently'
}
Write-Output 'PASS: T-390 quality-gate checks-script coverage, Node >=22.13.0 engine parity, and zero-dep Node runtime gates verified'

if ($qualityGateSource -notmatch '\[Math\]::Min\(8,') {
    throw 'T-430: quality-gate.ps1 must allow up to 8 parallel suites on multi-core hosts'
}
$idxDfCli = $qualityGateSource.IndexOf("tests/df-cli-regressions.ps1", [StringComparison]::Ordinal)
$idxKbReg = $qualityGateSource.IndexOf("tests/kb-regressions.ps1", [StringComparison]::Ordinal)
if ($idxDfCli -le 0 -or $idxKbReg -le 0 -or $idxDfCli -gt $idxKbReg) {
    throw 'T-430: df-cli-regressions.ps1 (longest suite) must lead LPT queue before kb-regressions.ps1'
}
$pwshExe = (Get-Command pwsh -ErrorAction Stop).Source
$v2Json = (& $pwshExe -NoLogo -NoProfile -File (Join-Path $repoRoot 'scripts/verify-v2-readiness.ps1') -RepoRoot $repoRoot -Json | ConvertFrom-Json)
if ($LASTEXITCODE -ne 0 -or $v2Json.status -cne 'pass' -or $v2Json.adr01.autonomyEligible -ne $false -or $v2Json.v2Extensions.cloudHsmReleaseSigning -cne 'DRAFT / NOT READY') {
    throw 'T-430: verify-v2-readiness.ps1 must pass and keep v2.0 extensions honestly DRAFT / NOT READY'
}
Write-Output 'PASS: T-430 LPT queue order, MaxParallel=8 scaling, and v2.0 fail-closed readiness gate verified'

# T-562: Sharded Hosted CI quality-gate invariants (fail-closed flags, snake LPT partition, workflow aggregator)
$qgScriptPath = Join-Path $repoRoot 'scripts/quality-gate.ps1'
& $pwshExe -NoLogo -NoProfile -File $qgScriptPath -SuitesOnly -SkipRegressionSuites 2>&1 | Out-Null
if ($LASTEXITCODE -eq 0) {
    throw 'T-562: -SuitesOnly -SkipRegressionSuites must fail closed'
}
& $pwshExe -NoLogo -NoProfile -File $qgScriptPath -SuitesOnly -SuiteShardIndex 5 -SuiteShardTotal 4 2>&1 | Out-Null
if ($LASTEXITCODE -eq 0) {
    throw 'T-562: -SuiteShardIndex 5 -SuiteShardTotal 4 must fail closed'
}
& $pwshExe -NoLogo -NoProfile -File $qgScriptPath -SkipRegressionSuites -SuiteShardTotal 4 -SuiteShardIndex 1 2>&1 | Out-Null
if ($LASTEXITCODE -eq 0) {
    throw 'T-562: -SkipRegressionSuites with -SuiteShardTotal > 1 must fail closed'
}

$qgAst = [System.Management.Automation.Language.Parser]::ParseFile($qgScriptPath, [ref]$null, [ref]$null)
$shardFnAst = $qgAst.Find({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -ceq 'Select-RegressionSuiteShard' }, $true)
if ($null -eq $shardFnAst) {
    throw 'T-562: Select-RegressionSuiteShard helper missing from scripts/quality-gate.ps1'
}
$suiteMatches = [regex]::Matches($qualityGateSource, "@\{\s*Script\s*=\s*'tests/([^']+\.ps1)'")
$allRegisteredSuites = @($suiteMatches | ForEach-Object { [pscustomobject]@{ Name = $_.Groups[1].Value } })
if ($allRegisteredSuites.Count -lt 30) {
    throw "T-562: expected >=30 registered suites, got $($allRegisteredSuites.Count)"
}
$shardScript = [scriptblock]::Create($shardFnAst.Extent.Text)
. $shardScript
$seenSuites = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
$top4Shards = @{}
for ($shard = 1; $shard -le 4; $shard++) {
    $part = @(Select-RegressionSuiteShard -Suites $allRegisteredSuites -ShardIndex $shard -ShardTotal 4)
    if ($part.Count -lt 9 -or $part.Count -gt 10) {
        throw "T-562: shard $shard/4 size $($part.Count) out of expected 9..10 range (total=$($allRegisteredSuites.Count))"
    }
    foreach ($item in $part) {
        if (-not $seenSuites.Add($item.Name)) {
            throw "T-562: duplicate suite $($item.Name) across shards"
        }
        for ($t = 0; $t -lt 4; $t++) {
            if ($item.Name -ceq $allRegisteredSuites[$t].Name) {
                $top4Shards[$shard] = $item.Name
            }
        }
    }
}
if ($seenSuites.Count -ne $allRegisteredSuites.Count) {
    throw "T-562: shard union ($($seenSuites.Count)) != total suites ($($allRegisteredSuites.Count))"
}
if ($top4Shards.Count -ne 4) {
    throw "T-562: top 4 heaviest suites must map to 4 distinct shards (got $($top4Shards.Count))"
}
if (
    $qgWorkflowText -notmatch '(?m)^  quality-gate-core:\s*$' -or
    -not $qgWorkflowText.Contains("'-SkipRegressionSuites'") -or
    $qgWorkflowText -notmatch '(?m)^  quality-gate-suites:\s*$' -or
    $qgWorkflowText -notmatch 'shard:\s*\[1,\s*2,\s*3,\s*4\]' -or
    -not $qgWorkflowText.Contains("'-SuitesOnly'") -or
    -not $qgWorkflowText.Contains("'-SuiteShardTotal', '4'") -or
    $qgWorkflowText -notmatch '(?m)^  v5-fast-pr-barriers:\s*$' -or
    $qgWorkflowText -notmatch '(?m)^  quality-gate:\s*$' -or
    $qgWorkflowText -notmatch 'needs:\s*\[quality-gate-core,\s*quality-gate-suites,\s*v5-fast-pr-barriers\]' -or
    -not $qgWorkflowText.Contains('CORE_RESULT:') -or
    -not $qgWorkflowText.Contains('SUITES_RESULT:') -or
    -not $qgWorkflowText.Contains('V5_FAST_RESULT:') -or
    -not $qgWorkflowText.Contains('PR_HEAD_SHA: $env:PR_HEAD_SHA')
) {
    throw 'T-562: quality-gate.yml sharding topology or aggregator contract is incomplete'
}
Write-Output ("PASS: T-562 4-shard LPT partition ({0} suites, disjoint+exhaustive, top-4 spread) and workflow aggregator verified" -f $allRegisteredSuites.Count)
