[CmdletBinding()]
param([string]$TempRoot = [IO.Path]::GetTempPath())
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)

$repoRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
. (Join-Path $repoRoot 'scripts/ide-cache.ps1')
function Invoke-GateSubprocess {
    param(
        [Parameter(Mandatory)][string]$FilePath,
        [Parameter(Mandatory)][string[]]$Arguments,
        [switch]$GitCommand,
        [hashtable]$EnvironmentOverrides
    )
    $startInfo = [System.Diagnostics.ProcessStartInfo]::new()
    $startInfo.FileName = $FilePath
    $startInfo.UseShellExecute = $false
    $startInfo.RedirectStandardOutput = $true
    $startInfo.RedirectStandardError = $true
    $startInfo.StandardOutputEncoding = [Text.UTF8Encoding]::new($false)
    $startInfo.StandardErrorEncoding = [Text.UTF8Encoding]::new($false)
    foreach ($argument in $Arguments) { $null = $startInfo.ArgumentList.Add($argument) }
    $gitEnvironmentNames = @($startInfo.Environment.Keys | Where-Object { [string]$_ -like 'GIT_*' })
    foreach ($name in $gitEnvironmentNames) { $null = $startInfo.Environment.Remove($name) }
    if ($GitCommand) {
        $null = $startInfo.Environment.Add('GIT_CONFIG_NOSYSTEM', '1')
        $null = $startInfo.Environment.Add('GIT_CONFIG_GLOBAL', (Join-Path $repoRoot 'config/git-empty.config'))
    }
    if ($null -ne $EnvironmentOverrides) {
        foreach ($name in $EnvironmentOverrides.Keys) { $startInfo.Environment[[string]$name] = [string]$EnvironmentOverrides[$name] }
    }
    $process = [System.Diagnostics.Process]::new()
    $process.StartInfo = $startInfo
    $started = $false
    $stdOutTask = $null
    $stdErrTask = $null
    try {
        $null = $process.Start()
        $started = $true
        $stdOutTask = $process.StandardOutput.ReadToEndAsync()
        $stdErrTask = $process.StandardError.ReadToEndAsync()
        $timeoutMilliseconds = 120000
        $deadline = [DateTime]::UtcNow.AddMilliseconds($timeoutMilliseconds)
        if (-not $process.WaitForExit($timeoutMilliseconds)) {
            throw 'Quality gate subprocess timed out'
        }
        $remainingMilliseconds = [Math]::Max(0, [int]($deadline - [DateTime]::UtcNow).TotalMilliseconds)
        if (-not $stdOutTask.Wait($remainingMilliseconds)) {
            throw 'Quality gate standard output did not close before the deadline'
        }
        $remainingMilliseconds = [Math]::Max(0, [int]($deadline - [DateTime]::UtcNow).TotalMilliseconds)
        if (-not $stdErrTask.Wait($remainingMilliseconds)) {
            throw 'Quality gate standard error did not close before the deadline'
        }
        $output = @(
            ($stdOutTask.Result -split '\r?\n') +
                ($stdErrTask.Result -split '\r?\n')
        )
        return [pscustomobject]@{ Output = $output; ExitCode = $process.ExitCode }
    } catch {
        if ($started) {
            if (-not $process.HasExited) {
                try { $null = $process.Kill($true) } catch { }
                try { $null = $process.WaitForExit(5000) } catch { }
            }
            foreach ($reader in @($process.StandardOutput, $process.StandardError)) {
                try { $reader.Close() } catch { }
            }
            foreach ($readTask in @($stdOutTask, $stdErrTask)) {
                if ($null -ne $readTask) {
                    try { $null = $readTask.Wait(5000) } catch { }
                }
            }
        }
        throw
    } finally {
        $process.Dispose()
    }
}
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
    $runtimeVerifier -notmatch '\$build -ne \[int\]\$policy\.ci\.build'
) {
    throw 'Runtime verifier must enforce the shared PowerShell, OS release, branch, architecture, and exact CI baseline'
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
    $workflow -notmatch 'Invoke-WebRequest.+TimeoutSec 180' -or
    $workflow -notmatch 'Get-FileHash.+SHA256' -or
    $workflow -notmatch '\$env:PATH = \(Split-Path -Parent \$pwshExecutable\)' -or
    $workflow -notmatch 'quality-gate\.ps1'
) {
    throw 'Hosted CI must use the Windows Server 2025 runner and a SHA-256-verified pinned PowerShell runtime'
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
    -not $prePushHook.Contains('refs/heads/task/T-[0-9][0-9][0-9]-*') -or
    -not $prePushHook.Contains('*[!a-z0-9-]*') -or
    -not $prePushHook.Contains('*--*') -or
    -not $prePushHook.Contains('task_id=${task_branch%${task_branch#?????}}')
) {
    throw 'Pre-push hook must accept suffixed task branches and pass only the validated task ID to the scope guard'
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
    $gitCommand = (Get-Command git -ErrorAction Stop).Source
    $ignoreResult = Invoke-GateSubprocess -GitCommand -FilePath $gitCommand -Arguments @('-C', $repoRoot, 'check-ignore', '--quiet', '--', $scratchPath)
    $ignoreExit = $ignoreResult.ExitCode
    if ($ignoreExit -ne 0) {
        $ignoreEvidence = Invoke-GateSubprocess -GitCommand -FilePath $gitCommand -Arguments @('-C', $repoRoot, 'check-ignore', '-v', '--', $scratchPath)
        $ignoreDiagnostic = ($ignoreEvidence.Output -join ' ').Trim()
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
        $gitProbe = Invoke-GateSubprocess -GitCommand -FilePath $gitCommand -Arguments @('-C', $repoRoot, 'rev-parse', '--is-inside-work-tree')
        throw ('Git must ignore local scratch path ' + $scratchPath + ' (exit ' + $ignoreExit + '; repo ' + $repoRoot + '; evidence ' + $ignoreDiagnostic + '; env ' + $gitEnvironmentState + '; repo probe exit ' + $gitProbe.ExitCode + ': ' + ($gitProbe.Output -join ' ') + ')')
    }
}
foreach ($nearMatchPath in @('.workflows/keep.md', '.manuscript/keep.md')) {
    $nearMatchResult = Invoke-GateSubprocess -GitCommand -FilePath $gitCommand -Arguments @('-C', $repoRoot, 'check-ignore', '--quiet', '--', $nearMatchPath)
    if ($nearMatchResult.ExitCode -eq 0) { throw ('Git ignore must not match the similar directory ' + $nearMatchPath) }
}
$trackedScratchResult = Invoke-GateSubprocess -GitCommand -FilePath $gitCommand -Arguments @('-C', $repoRoot, 'ls-files', '--cached', '--', '.work/', '.manus/')
$trackedScratchFiles = @($trackedScratchResult.Output | Where-Object { $_ })
if ($trackedScratchResult.ExitCode -ne 0 -or $trackedScratchFiles.Count -gt 0) {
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
$scanTry = $scanAssignment.Parent.Parent
$topLevelScanTries = @($gateAst.EndBlock.Statements | Where-Object { [object]::ReferenceEquals($_, $scanTry) })
if ($topLevelScanTries.Count -ne 1 -or
    $scanTry -isnot [System.Management.Automation.Language.TryStatementAst] -or
    $scanAssignment.Parent -isnot [System.Management.Automation.Language.StatementBlockAst] -or
    -not [object]::ReferenceEquals($scanAssignment.Parent, $scanTry.Body)) {
    throw 'PowerShell scan must execute in the reachable top-level gate try block'
}
$trapStatements = @($gateAst.FindAll({
    param($node)
    $node -is [System.Management.Automation.Language.TrapStatementAst]
}, $true))
if ($trapStatements.Count -ne 0) {
    throw 'Quality gate must reject trap statements that can suppress syntax failures'
}
$nonFunctionStatements = @($gateAst.EndBlock.Statements | Where-Object { $_ -isnot [System.Management.Automation.Language.FunctionDefinitionAst] })
$scriptExitStatements = @($gateAst.FindAll({ param($node) $node -is [System.Management.Automation.Language.ExitStatementAst] }, $true))
$environmentExitInvocations = @($gateAst.FindAll({
    param($node)
    $node -is [System.Management.Automation.Language.InvokeMemberExpressionAst] -and
        $node.Expression.Extent.Text -match '^\[(?:System\.)?Environment\]$' -and
        $node.Member.Value -ieq 'Exit'
}, $true))
$dynamicCodeInvocations = @($gateAst.FindAll({
    param($node)
    $node -is [System.Management.Automation.Language.InvokeMemberExpressionAst] -and
        $node.Member.Value -in @('Create','Invoke','InvokeReturnAsIs','InvokeScript','ParseInput','GetScriptBlock')
}, $true))
$scriptBlockConversions = @($gateAst.FindAll({
    param($node)
    $node -is [System.Management.Automation.Language.ConvertExpressionAst] -and
        $node.Type.TypeName.FullName -iin @('scriptblock','System.Management.Automation.ScriptBlock')
}, $true))
$sessionStateVariableMutations = @($gateAst.FindAll({
    param($node)
    $node -is [System.Management.Automation.Language.InvokeMemberExpressionAst] -and
        $node.Member.Value -in @('Set','SetValue','Remove','Clear') -and
        $node.Extent.Text -match '(?i)SessionState\s*\.\s*PSVariable'
}, $true))
$scriptReturnStatements = @($nonFunctionStatements | ForEach-Object {
    $_.FindAll({ param($node) $node -is [System.Management.Automation.Language.ReturnStatementAst] }, $true)
})
$scriptBreakStatements = @($nonFunctionStatements | ForEach-Object {
    $_.FindAll({ param($node) $node -is [System.Management.Automation.Language.BreakStatementAst] }, $true)
})
$scriptContinueStatements = @($nonFunctionStatements | ForEach-Object {
    $_.FindAll({ param($node) $node -is [System.Management.Automation.Language.ContinueStatementAst] }, $true)
})
$gateExitAssignments = @($gateAst.FindAll({
    param($node)
    if ($node -isnot [System.Management.Automation.Language.AssignmentStatementAst] -or
        $node.Left -isnot [System.Management.Automation.Language.VariableExpressionAst]) { return $false }
    $variableName = ($node.Left.VariablePath.UserPath -split ':', 2)[-1]
    $variableName -ieq 'gateExit'
}, $true))
$dynamicGateExitCommands = @($gateAst.FindAll({
    param($node)
    if ($node -isnot [System.Management.Automation.Language.CommandAst]) { return $false }
    $commandName = [string]$node.GetCommandName()
    if ([string]::IsNullOrWhiteSpace($commandName) -and $node.CommandElements.Count -gt 0) {
        $commandName = [string]$node.CommandElements[0].Extent.Text
    }
    $commandName = $commandName.Trim([char[]]@(0x27,0x22,0x60))
    $commandName = ($commandName -split '\\')[-1]
    if ($commandName -in @('Set-Variable','New-Variable','Remove-Variable','Clear-Variable','Invoke-Expression','Invoke-Command','sv','nv','rv','clv','iex','icm')) { return $true }
    if ($commandName -in @('Set-Item','Remove-Item','Clear-Item','si','ri','cli')) {
        return $node.Extent.Text -match '(?i)(?:gateExit|repoRoot|PowerShellSyntaxOnly)'
    }
    return $false
}, $true))
$invalidContinueStatements = @($scriptContinueStatements | Where-Object {
    $node = $_
    $enclosedByLoop = $false
    for ($parent = $node.Parent; $null -ne $parent; $parent = $parent.Parent) {
        if ($parent -is [System.Management.Automation.Language.ForeachStatementAst] -or
            $parent -is [System.Management.Automation.Language.ForStatementAst] -or
            $parent -is [System.Management.Automation.Language.WhileStatementAst] -or
            $parent -is [System.Management.Automation.Language.DoWhileStatementAst] -or
            $parent -is [System.Management.Automation.Language.DoUntilStatementAst]) {
            $enclosedByLoop = $true
            break
        }
    }
    -not $enclosedByLoop
})
$finalGateStatement = $gateAst.EndBlock.Statements[-1]
if ($environmentExitInvocations.Count -ne 0) {
    throw 'Quality gate must not allow process termination through static Environment.Exit calls'
}
if ($dynamicGateExitCommands.Count -ne 0 -or $dynamicCodeInvocations.Count -ne 0 -or
    $scriptBlockConversions.Count -ne 0 -or $sessionStateVariableMutations.Count -ne 0) {
    throw 'Quality gate must not allow dynamic writes or dynamic execution that can reset gate exit state'
}
if ($scriptReturnStatements.Count -ne 0 -or $scriptExitStatements.Count -ne 1 -or
    $scriptBreakStatements.Count -ne 0 -or $invalidContinueStatements.Count -ne 0 -or
    -not [object]::ReferenceEquals($scriptExitStatements[0], $finalGateStatement) -or
    $finalGateStatement.Extent.Text -cne 'exit $gateExit') {
    throw 'Quality gate must not allow script-level early return, exit, break or continue before its final checked exit'
}
$expectedGateTail = @(
    'if ($gateExit -eq 0) {'
    '    if ($PowerShellSyntaxOnly) {'
    "        Write-Output 'QUALITY-GATE-SYNTAX=PASS'"
    '    } else {'
    "        Write-Output 'QUALITY-GATE=PASS'"
    '    }'
    '}'
    'exit $gateExit'
) -join [char]10
$actualGateTail = @($gateAst.EndBlock.Statements[-2].Extent.Text, $finalGateStatement.Extent.Text) -join [char]10
if ($actualGateTail -cne $expectedGateTail) {
    throw 'Quality gate final PASS and exit tail must distinguish syntax-only success and remain fail-closed'
}
if ($gateExitAssignments.Count -ne 3) {
    throw 'Quality gate must whitelist every gate exit-state assignment'
}
$initialGateExitAssignment = $gateExitAssignments[0]
$initialGateExitStatements = @($gateAst.EndBlock.Statements | Where-Object { [object]::ReferenceEquals($_, $initialGateExitAssignment) })
$mainTryIndex = [Array]::IndexOf($gateAst.EndBlock.Statements, $scanTry)
if ($initialGateExitStatements.Count -ne 1 -or $initialGateExitAssignment.Right.Extent.Text -cne '0' -or
    $mainTryIndex -lt 1 -or [Array]::IndexOf($gateAst.EndBlock.Statements, $initialGateExitAssignment) -ge $mainTryIndex) {
    throw 'Quality gate must initialize a successful exit state once before the main try'
}
$criticalVariableAssignments = @($gateAst.FindAll({
    param($node)
    if ($node -isnot [System.Management.Automation.Language.AssignmentStatementAst] -or
        $node.Left -isnot [System.Management.Automation.Language.VariableExpressionAst]) { return $false }
    $variableName = ($node.Left.VariablePath.UserPath -split ':', 2)[-1]
    $variableName -in @('repoRoot','PowerShellSyntaxOnly')
}, $true))
$repoRootAssignments = @($criticalVariableAssignments | Where-Object { (($_.Left.VariablePath.UserPath -split ':', 2)[-1]) -ieq 'repoRoot' })
$syntaxOnlyAssignments = @($criticalVariableAssignments | Where-Object { (($_.Left.VariablePath.UserPath -split ':', 2)[-1]) -ieq 'PowerShellSyntaxOnly' })
$initialRepoRootStatements = @($gateAst.EndBlock.Statements | Where-Object { $repoRootAssignments.Count -eq 1 -and [object]::ReferenceEquals($_, $repoRootAssignments[0]) })
if ($repoRootAssignments.Count -ne 1 -or $syntaxOnlyAssignments.Count -ne 0 -or $initialRepoRootStatements.Count -ne 1 -or
    [Array]::IndexOf($gateAst.EndBlock.Statements, $repoRootAssignments[0]) -ge $mainTryIndex -or
    $repoRootAssignments[0].Extent.Text -cne '$repoRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot ''..'')).Path') {
    throw 'Quality gate must bind its repository root once before the main try and never reassign syntax-only mode'
}
if ($scanTry.CatchClauses.Count -ne 1) { throw 'Quality gate must have one fail-closed main catch block' }
$gateCatchStatements = @($scanTry.CatchClauses[0].Body.Statements)
if ($gateCatchStatements.Count -ne 2 -or
    $gateCatchStatements[0] -isnot [System.Management.Automation.Language.PipelineAst] -or
    $gateCatchStatements[1] -isnot [System.Management.Automation.Language.AssignmentStatementAst] -or
    $gateCatchStatements[1].Left.Extent.Text -cne '$gateExit' -or
    $gateCatchStatements[1].Right.Extent.Text -cne '1' -or
    -not [object]::ReferenceEquals($gateCatchStatements[1], $gateExitAssignments[1])) {
    throw 'Quality gate main catch must report failure and set a nonzero exit code'
}
$finallyStatements = @($scanTry.Finally.Statements)
if ($finallyStatements.Count -ne 1 -or $finallyStatements[0] -isnot [System.Management.Automation.Language.IfStatementAst] -or
    $finallyStatements[0].Clauses.Count -ne 1 -or $finallyStatements[0].Clauses[0].Item1.Extent.Text -cne '$temporaryRootCreated' -or
    $finallyStatements[0].Clauses[0].Item2 -isnot [System.Management.Automation.Language.StatementBlockAst] -or
    @($finallyStatements[0].Clauses[0].Item2.Statements).Count -ne 1 -or
    $finallyStatements[0].Clauses[0].Item2.Statements[0] -isnot [System.Management.Automation.Language.TryStatementAst]) {
    throw 'Quality gate cleanup finally must not alter control flow outside its ownership-checked cleanup'
}
$cleanupTry = $finallyStatements[0].Clauses[0].Item2.Statements[0]
$cleanupCatchStatements = @($cleanupTry.CatchClauses[0].Body.Statements)
$finallyGateExitAssignments = @($scanTry.Finally.FindAll({
    param($node)
    $node -is [System.Management.Automation.Language.AssignmentStatementAst] -and
        $node.Left.Extent.Text -match '^\$(?:script:)?gateExit$'
}, $true))
if ($cleanupTry.CatchClauses.Count -ne 1 -or $cleanupCatchStatements.Count -ne 2 -or
    $cleanupCatchStatements[0] -isnot [System.Management.Automation.Language.PipelineAst] -or
    $cleanupCatchStatements[1] -isnot [System.Management.Automation.Language.AssignmentStatementAst] -or
    $cleanupCatchStatements[1].Left.Extent.Text -cne '$gateExit' -or $cleanupCatchStatements[1].Right.Extent.Text -cne '1' -or
    $finallyGateExitAssignments.Count -ne 1 -or -not [object]::ReferenceEquals($finallyGateExitAssignments[0], $gateExitAssignments[2])) {
    throw 'Quality gate cleanup failures must set a nonzero exit code and never reset it to success'
}
$scanExpression = $scanAssignment.Right
if ($scanExpression -isnot [System.Management.Automation.Language.CommandExpressionAst] -or
    $scanExpression.Expression -isnot [System.Management.Automation.Language.ArrayExpressionAst]) {
    throw 'PowerShell scan input must be assigned directly in the gate try block'
}
$scanStatements = $scanExpression.Expression.SubExpression.Statements
if ($scanStatements.Count -ne 1 -or
    $scanStatements[0] -isnot [System.Management.Automation.Language.ForeachStatementAst] -or
    $scanStatements[0].Variable.VariablePath.UserPath -cne 'relativePath' -or
    $scanStatements[0].Condition.Extent.Text -cne '$trackedScriptPaths') {
    throw 'PowerShell scan input must materialize every tracked script without path or extension filtering'
}
$scanSelectionStatements = @($scanStatements[0].Body.Statements)
$expectedProjectedFileGuard = @(
    '$item.PSIsContainer -or'
    '                (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0 -and'
    '                 -not (Test-ProjectedFileSystemItem $item.FullName))'
) -join [char]10
if ($scanSelectionStatements.Count -ne 5 -or
    $scanSelectionStatements[0] -isnot [System.Management.Automation.Language.AssignmentStatementAst] -or
    $scanSelectionStatements[0].Left.Extent.Text -cne '$path' -or
    $scanSelectionStatements[0].Right.Extent.Text -cne 'Join-Path $repoRoot $relativePath' -or
    $scanSelectionStatements[1] -isnot [System.Management.Automation.Language.PipelineAst] -or
    $scanSelectionStatements[1].PipelineElements.Count -ne 1 -or
    $scanSelectionStatements[1].PipelineElements[0] -isnot [System.Management.Automation.Language.CommandAst] -or
    $scanSelectionStatements[1].PipelineElements[0].GetCommandName() -ine 'Assert-DirectoryChainWithoutReparsePoints' -or
    $scanSelectionStatements[1].Extent.Text -cne 'Assert-DirectoryChainWithoutReparsePoints (Split-Path -Parent $path)' -or
    $scanSelectionStatements[2] -isnot [System.Management.Automation.Language.AssignmentStatementAst] -or
    $scanSelectionStatements[2].Left.Extent.Text -cne '$item' -or
    $scanSelectionStatements[2].Right.Extent.Text -cne 'Get-Item -LiteralPath $path -Force -ErrorAction Stop' -or
    $scanSelectionStatements[3] -isnot [System.Management.Automation.Language.IfStatementAst] -or
    $scanSelectionStatements[3].Clauses.Count -ne 1 -or
    $scanSelectionStatements[3].Clauses[0].Item1.Extent.Text -cne $expectedProjectedFileGuard -or
    $scanSelectionStatements[3].Clauses[0].Item2 -isnot [System.Management.Automation.Language.StatementBlockAst] -or
    @($scanSelectionStatements[3].Clauses[0].Item2.Statements).Count -ne 1 -or
    $scanSelectionStatements[3].Clauses[0].Item2.Statements[0] -isnot [System.Management.Automation.Language.ThrowStatementAst] -or
    $scanSelectionStatements[3].Clauses[0].Item2.Statements[0].Extent.Text -cne 'throw "Invalid PowerShell script file: $relativePath"' -or
    $scanSelectionStatements[4] -isnot [System.Management.Automation.Language.PipelineAst] -or
    $scanSelectionStatements[4].Extent.Text -cne '$item') {
    throw 'PowerShell scan input must validate and return each tracked file without selective bypasses'
}
$scanManifestAssignments = @($gateAst.FindAll({
    param($node)
    $node -is [System.Management.Automation.Language.AssignmentStatementAst] -and
        $node.Left.Extent.Text -ceq '$scanManifest'
}, $true))
$expectedManifestExpression = "@(`$scriptFiles | ForEach-Object { [System.IO.Path]::GetRelativePath(`$repoRoot, `$_.FullName).Replace('\','/') })"
if ($scanManifestAssignments.Count -ne 1 -or
    $scanManifestAssignments[0].Right.Extent.Text -cne $expectedManifestExpression) {
    throw 'PowerShell syntax-only manifest must be derived from the parsed scriptFiles collection'
}
$scanManifestBranch = $scanManifestAssignments[0].Parent.Parent
if ($scanManifestBranch -isnot [System.Management.Automation.Language.IfStatementAst] -or
    $scanManifestBranch.Clauses.Count -ne 1 -or $scanManifestBranch.Clauses[0].Item1.Extent.Text -cne '$PowerShellSyntaxOnly' -or
    -not [object]::ReferenceEquals($scanManifestAssignments[0].Parent, $scanManifestBranch.Clauses[0].Item2)) {
    throw 'PowerShell syntax-only manifest must be emitted only from the syntax-only branch'
}
$scanManifestPipelines = @($scanManifestBranch.Clauses[0].Item2.FindAll({
    param($node)
    $node -is [System.Management.Automation.Language.PipelineAst] -and
        $node.Extent.Text -ceq "Write-Output ('POWERSHELL-SCAN-MANIFEST=' + (ConvertTo-Json -InputObject `$scanManifest -Compress))"
}, $true))
if ($scanManifestPipelines.Count -ne 1) {
    throw 'PowerShell syntax-only manifest output must use the parsed scriptFiles manifest'
}
$scanBodyStatements = @($scanTry.Body.Statements)
$scanAssignmentIndex = [Array]::IndexOf($scanBodyStatements, $scanAssignment)
if ($scanAssignmentIndex -lt 0 -or $scanAssignmentIndex + 2 -ge $scanBodyStatements.Count) {
    throw 'PowerShell scan input, nonempty guard and parse loop must be adjacent'
}
$scanGuard = $scanBodyStatements[$scanAssignmentIndex + 1]
$parseLoop = $scanBodyStatements[$scanAssignmentIndex + 2]
if ($scanGuard -isnot [System.Management.Automation.Language.IfStatementAst] -or
    $scanGuard.Clauses.Count -ne 1 -or $scanGuard.Clauses[0].Item1.Extent.Text -cne '$scriptFiles.Count -eq 0' -or
    $scanGuard.Clauses[0].Item2 -isnot [System.Management.Automation.Language.StatementBlockAst] -or
    @($scanGuard.Clauses[0].Item2.Statements).Count -ne 1 -or
    $scanGuard.Clauses[0].Item2.Statements[0] -isnot [System.Management.Automation.Language.ThrowStatementAst] -or
    $scanGuard.Clauses[0].Item2.Statements[0].Extent.Text -cne "throw 'PowerShell syntax scan found no repository scripts'") {
    throw 'PowerShell scan must fail closed immediately after selecting its input'
}
if ($parseLoop -isnot [System.Management.Automation.Language.ForeachStatementAst] -or
    $parseLoop.Variable.VariablePath.UserPath -cne 'file' -or
    $parseLoop.Condition.Extent.Text -cne '$scriptFiles') {
    throw 'PowerShell ParseFile invocation must be bound to the executable script scan loop'
}
$parseLoopStatements = @($parseLoop.Body.Statements)
if ($parseLoopStatements.Count -ne 4) {
    throw 'PowerShell scan loop must contain only initialization, ParseFile and its error guard'
}
if ($parseLoopStatements[0] -isnot [System.Management.Automation.Language.AssignmentStatementAst] -or
    $parseLoopStatements[0].Left.Extent.Text -cne '$tokens' -or $parseLoopStatements[0].Right.Extent.Text -cne '$null' -or
    $parseLoopStatements[1] -isnot [System.Management.Automation.Language.AssignmentStatementAst] -or
    $parseLoopStatements[1].Left.Extent.Text -cne '$parseErrors' -or $parseLoopStatements[1].Right.Extent.Text -cne '$null') {
    throw 'PowerShell scan loop must initialize fresh parser state for every file'
}
$parsePipeline = $parseLoopStatements[2]
if ($parsePipeline -isnot [System.Management.Automation.Language.PipelineAst] -or
    $parsePipeline.PipelineElements.Count -ne 2 -or
    $parsePipeline.PipelineElements[0] -isnot [System.Management.Automation.Language.CommandExpressionAst] -or
    $parsePipeline.PipelineElements[1] -isnot [System.Management.Automation.Language.CommandAst] -or
    $parsePipeline.PipelineElements[1].GetCommandName() -ine 'Out-Null') {
    throw 'PowerShell ParseFile invocation must execute directly in the script scan loop'
}
$parseInvocations = @($gateAst.FindAll({
    param($node)
    $node -is [System.Management.Automation.Language.InvokeMemberExpressionAst] -and
        $node.Expression.Extent.Text -ceq '[System.Management.Automation.Language.Parser]' -and
        $node.Member.Value -ceq 'ParseFile' -and
        $node.Arguments.Count -eq 3 -and
        $node.Arguments[0].Extent.Text -ceq '$file.FullName' -and
        $node.Arguments[1].Extent.Text -ceq '[ref]$tokens' -and
        $node.Arguments[2].Extent.Text -ceq '[ref]$parseErrors'
}, $true))
if ($parseInvocations.Count -ne 1 -or -not [object]::ReferenceEquals($parsePipeline.PipelineElements[0].Expression, $parseInvocations[0])) {
    throw 'PowerShell syntax scan must invoke the real three-argument ParseFile for each selected script'
}
$parseErrorGuard = $parseLoopStatements[3]
if ($parseErrorGuard -isnot [System.Management.Automation.Language.IfStatementAst] -or
    $parseErrorGuard.Clauses.Count -ne 1 -or $parseErrorGuard.Clauses[0].Item1.Extent.Text -cne '$parseErrors.Count -gt 0' -or
    $parseErrorGuard.Clauses[0].Item2 -isnot [System.Management.Automation.Language.StatementBlockAst] -or
    @($parseErrorGuard.Clauses[0].Item2.Statements).Count -ne 2 -or
    $parseErrorGuard.Clauses[0].Item2.Statements[0] -isnot [System.Management.Automation.Language.AssignmentStatementAst] -or
    $parseErrorGuard.Clauses[0].Item2.Statements[0].Left.Extent.Text -cne '$summary' -or
    $parseErrorGuard.Clauses[0].Item2.Statements[1] -isnot [System.Management.Automation.Language.ThrowStatementAst] -or
    $parseErrorGuard.Clauses[0].Item2.Statements[1].Extent.Text -notmatch '^throw\s+"PowerShell parse error in ') {
    throw 'PowerShell syntax scan must throw inside the parse-error guard without skipping files'
}
$gateRegressionPwsh = (Get-Command pwsh -ErrorAction Stop).Source
$scanGateResult = Invoke-GateSubprocess -FilePath $gateRegressionPwsh -Arguments @(
    '-NoLogo','-NoProfile','-File',(Join-Path $repoRoot 'scripts/quality-gate.ps1'),'-PowerShellSyntaxOnly','-TemporaryRoot',$TempRoot
)
$scanGateOutput = $scanGateResult.Output
$scanGateExit = $scanGateResult.ExitCode
$scanGateOutputText = $scanGateOutput -join [Environment]::NewLine
if ($scanGateExit -ne 0 -or -not $scanGateOutputText.Contains('QUALITY-GATE-SYNTAX=PASS') -or
    $scanGateOutputText.Contains('QUALITY-GATE=PASS')) {
    throw 'Executed production quality gate syntax-only path must pass without claiming a full gate pass: ' + $scanGateOutputText
}
$scanManifestLines = @($scanGateOutput | Where-Object { "$_" -match '^POWERSHELL-SCAN-MANIFEST=' })
if ($scanManifestLines.Count -ne 1) { throw 'Production syntax-only path must emit exactly one complete scan manifest' }
$scanManifestJson = "$($scanManifestLines[0])".Substring('POWERSHELL-SCAN-MANIFEST='.Length)
$selectedScriptPaths = @(ConvertFrom-Json -InputObject $scanManifestJson -ErrorAction Stop)
if ($selectedScriptPaths.Count -eq 0) { throw 'Production syntax-only scan manifest must not be empty' }
$selectedScriptSet = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
foreach ($scriptPath in $selectedScriptPaths) { [void]$selectedScriptSet.Add([string]$scriptPath) }
$inventoryResult = Invoke-GateSubprocess -GitCommand -FilePath (Get-Command git -ErrorAction Stop).Source -Arguments @(
    '-C', $repoRoot, '-c', 'core.quotePath=false', 'ls-files', '--', ':(icase,glob)**/*.ps1', ':(icase,glob)**/*.psm1'
)
$trackedScriptPaths = @($inventoryResult.Output | Where-Object { $_ })
$inventoryExit = $inventoryResult.ExitCode
if ($inventoryExit -ne 0 -or $trackedScriptPaths.Count -eq 0 -or
    $selectedScriptPaths.Count -ne $trackedScriptPaths.Count -or
    @($trackedScriptPaths | Where-Object { !$selectedScriptSet.Contains($_) }).Count -gt 0) {
    throw 'Executed production PowerShell syntax scan must include every tracked .ps1 and .psm1 file exactly once'
}
$jsonManifestLines = @($scanGateOutput | Where-Object { "$_" -match '^JSON-SCAN-MANIFEST=' })
if ($jsonManifestLines.Count -ne 1) { throw 'Production syntax-only path must emit exactly one JSON manifest' }
$selectedJsonPaths = @(ConvertFrom-Json -InputObject "$($jsonManifestLines[0])".Substring('JSON-SCAN-MANIFEST='.Length) -ErrorAction Stop)
$jsonInventoryResult = Invoke-GateSubprocess -GitCommand -FilePath (Get-Command git -ErrorAction Stop).Source -Arguments @(
    '-C', $repoRoot, '-c', 'core.quotePath=false', 'ls-files', '--', ':(icase,glob)**/*.json'
)
$trackedJsonPaths = @($jsonInventoryResult.Output | Where-Object { $_ })
$selectedJsonSet = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
foreach ($jsonPath in $selectedJsonPaths) { [void]$selectedJsonSet.Add([string]$jsonPath) }
if ($jsonInventoryResult.ExitCode -ne 0 -or $trackedJsonPaths.Count -eq 0 -or
    $selectedJsonPaths.Count -ne $trackedJsonPaths.Count -or
    @($trackedJsonPaths | Where-Object { !$selectedJsonSet.Contains($_) }).Count -gt 0) {
    throw 'Executed production JSON syntax scan must include every tracked JSON file exactly once'
}
foreach ($mandatoryJson in @('config/github/repository.json','config/github/main-ruleset.json','config/github/actions-policy.json','config/security/tools.json')) {
    if ($mandatoryJson -notin $selectedJsonPaths) { throw "Required JSON manifest was omitted: $mandatoryJson" }
}
if (-not $qualityGate.Contains('$jsonBytes = [IO.File]::ReadAllBytes($path)') -or
    -not $qualityGate.Contains('[Text.UTF8Encoding]::new($false, $true).GetString($jsonBytes)') -or
    -not $qualityGate.Contains("':(icase,glob)**/*.json'") -or
    -not $qualityGate.Contains("GIT_CONFIG_GLOBAL'] = Join-Path `$repoRoot 'config/git-empty.config'") -or
    -not $qualityGate.Contains('$start.WorkingDirectory = $repoRoot') -or
    -not $qualityGate.Contains('$null = Get-IsolatedProjectFiles') -or
    -not $qualityGate.Contains('Test-ProjectedFileSystemItem') -or
    -not $qualityGate.Contains('const uint ProjFsTag = 0x9000001c') -or
    -not $qualityGate.Contains("'for-each-ref', '--count=1', '--format=%(refname)'") -or
    -not $qualityGate.Contains("'log', '--format=', '--max-count=1', '--all', 'HEAD'") -or
    -not $qualityGate.Contains('Invoke-NativeGitConsumer -Executable $gitleaks')) {
    throw 'Quality gate must strictly decode all tracked JSON and isolate every direct Git consumer'
}
. (Join-Path $repoRoot 'tests/git-fixture-temp.ps1')
$trapMutationRoot = Join-Path ([IO.Path]::GetFullPath($TempRoot)) ('t' + [guid]::NewGuid().ToString('N').Substring(0, 12))
New-GitFixtureTempDirectory $trapMutationRoot
try {
    $hostileHome = Join-Path $trapMutationRoot 'hostile-home'
    [void][IO.Directory]::CreateDirectory($hostileHome)
    $malformedGitConfig = Join-Path $hostileHome 'malformed.config'
    [IO.File]::WriteAllText($malformedGitConfig, '[broken', [Text.UTF8Encoding]::new($false))
    $gitConfigPath = $malformedGitConfig.Replace('\','/')
    [IO.File]::WriteAllText((Join-Path $hostileHome '.gitconfig'), "[include]`n path = $gitConfigPath`n", [Text.UTF8Encoding]::new($false))
    $hostileEnvironment = @{ HOME = $hostileHome; USERPROFILE = $hostileHome; XDG_CONFIG_HOME = (Join-Path $hostileHome '.config') }
    $poisonControl = Invoke-GateSubprocess -FilePath (Get-Command git -ErrorAction Stop).Source -Arguments @('config','--get','include.path') -EnvironmentOverrides $hostileEnvironment
    if ($poisonControl.ExitCode -eq 0) { throw 'Hostile Git config control must fail before gate isolation is tested' }
    $hostileGateResult = Invoke-GateSubprocess -FilePath $gateRegressionPwsh -Arguments @(
        '-NoLogo','-NoProfile','-File',(Join-Path $repoRoot 'scripts/quality-gate.ps1'),'-PowerShellSyntaxOnly','-TemporaryRoot',$trapMutationRoot
    ) -EnvironmentOverrides $hostileEnvironment
    $hostileGateText = $hostileGateResult.Output -join [Environment]::NewLine
    if ($hostileGateResult.ExitCode -ne 0 -or -not $hostileGateText.Contains('QUALITY-GATE-SYNTAX=PASS')) {
        throw 'Production gate must ignore hostile user Git configuration: ' + $hostileGateText
    }
    $savedTrapGitEnvironment = @{}
    try {
        foreach ($name in @(Get-ChildItem Env: | Where-Object Name -Like 'GIT_*' | ForEach-Object Name)) {
            $savedTrapGitEnvironment[$name] = [Environment]::GetEnvironmentVariable($name, 'Process')
            Remove-Item -LiteralPath "Env:$name" -ErrorAction SilentlyContinue
        }
        $env:GIT_CONFIG_NOSYSTEM = '1'
        $env:GIT_CONFIG_GLOBAL = Join-Path $repoRoot 'config/git-empty.config'
        $trapMutationRepo = Join-Path $trapMutationRoot 'repo'
        & git clone --quiet --local --no-hardlinks --no-checkout --template= $repoRoot $trapMutationRepo
        if ($LASTEXITCODE -ne 0) { throw 'Selective trap mutation fixture clone failed' }
        & git -C $trapMutationRepo checkout --quiet --detach HEAD
        if ($LASTEXITCODE -ne 0) { throw 'Selective trap mutation fixture checkout failed' }
        foreach ($relative in @('scripts/quality-gate.ps1','scripts/verify-runtime.ps1','tests/quality-gate-regressions.ps1')) {
            $destination = Join-Path $trapMutationRepo $relative
            Copy-Item -LiteralPath (Join-Path $repoRoot $relative) -Destination $destination -Force
        }
        $sourceHead = (& git -C $repoRoot rev-parse --verify HEAD).Trim()
        $sourceBranch = (& git -C $repoRoot symbolic-ref --quiet HEAD) -join [char]10
        $sourceStatus = @(& git --no-optional-locks -C $repoRoot status --porcelain=v1 --untracked-files=all) -join [char]10
        $sourceIndexPath = ((& git -C $repoRoot rev-parse --path-format=absolute --git-path index) -join '').Trim()
        if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $sourceIndexPath -PathType Leaf)) { throw ('Could not snapshot source Git index: exit ' + $LASTEXITCODE + '; path ' + $sourceIndexPath + '; IO exists ' + [IO.File]::Exists($sourceIndexPath)) }
        $sourceIndexHash = (Get-FileHash -LiteralPath $sourceIndexPath -Algorithm SHA256).Hash

        $trapInsertionPoint = "    Write-Output 'QUALITY-GATE: validating configuration and PowerShell syntax'"
        if ([regex]::Matches($qualityGate, [Text.RegularExpressions.Regex]::Escape($trapInsertionPoint)).Count -ne 1) {
            throw 'Selective trap mutation insertion point is not unique'
        }
        $selectiveTrap = '    trap { if ($_.Exception.Message -like ''PowerShell parse error in *'') { continue } else { break } }'
        $mutatedGateSource = $qualityGate.Replace($trapInsertionPoint, $selectiveTrap + [char]10 + $trapInsertionPoint)
        [IO.File]::WriteAllText((Join-Path $trapMutationRepo 'scripts/quality-gate.ps1'), $mutatedGateSource, [Text.UTF8Encoding]::new($false))
        $invalidTrapScript = Join-Path $trapMutationRepo 'tests/trap-invalid.ps1'
        [IO.File]::WriteAllText($invalidTrapScript, 'function TrapSyntaxFixture {', [Text.UTF8Encoding]::new($false))
        & git -C $trapMutationRepo add -- 'tests/trap-invalid.ps1'
        if ($LASTEXITCODE -ne 0) { throw 'Could not track the selective trap invalid-syntax fixture' }
        $trapGateResult = Invoke-GateSubprocess -FilePath $gateRegressionPwsh -Arguments @(
            '-NoLogo','-NoProfile','-File',(Join-Path $trapMutationRepo 'scripts/quality-gate.ps1'),'-PowerShellSyntaxOnly','-TemporaryRoot',$trapMutationRoot
        )
        $trapGateText = $trapGateResult.Output -join [Environment]::NewLine
        if ($trapGateResult.ExitCode -ne 0 -or -not $trapGateText.Contains('QUALITY-GATE-SYNTAX=PASS') -or
            $trapGateText.Contains('QUALITY-GATE=PASS')) {
            throw 'Selective trap mutation must demonstrate the fail-open control: ' + $trapGateText
        }
        $trapRegressionResult = Invoke-GateSubprocess -FilePath $gateRegressionPwsh -Arguments @(
            '-NoLogo','-NoProfile','-File',(Join-Path $trapMutationRepo 'tests/quality-gate-regressions.ps1'),'-TempRoot',$trapMutationRoot
        )
        $trapRegressionText = $trapRegressionResult.Output -join [Environment]::NewLine
        if ($trapRegressionResult.ExitCode -eq 0 -or -not $trapRegressionText.Contains('Quality gate must reject trap statements that can suppress syntax failures')) {
            throw 'Current regression must reject the selective trap mutation: ' + $trapRegressionText
        }

        $selectivePathExpression = $scanSelectionStatements[0].Right.Extent.Text
        $selectiveManifestAssignment = $scanManifestAssignments[0].Extent.Text
        if ([regex]::Matches($qualityGate, [Text.RegularExpressions.Regex]::Escape($selectivePathExpression)).Count -ne 1 -or
            [regex]::Matches($qualityGate, [Text.RegularExpressions.Regex]::Escape($selectiveManifestAssignment)).Count -ne 1) {
            throw 'Selective scan mutation insertion points are not unique'
        }
        $selectivePathReplacement = "Join-Path `$repoRoot 'scripts/quality-gate.ps1'"
        $selectiveManifestReplacement = '$scanManifest = $trackedScriptPaths'
        $selectiveGateSource = $qualityGate.Replace($selectivePathExpression, $selectivePathReplacement)
        $selectiveGateSource = $selectiveGateSource.Replace($selectiveManifestAssignment, $selectiveManifestReplacement)
        $selectiveGateSource = $selectiveGateSource.Replace($trapInsertionPoint, "    Write-Output 'SELECTIVE-SCAN-MUTATION'" + [char]10 + $trapInsertionPoint)
        $selectiveGatePath = Join-Path $trapMutationRepo 'scripts/quality-gate.ps1'
        [IO.File]::WriteAllText($selectiveGatePath, $selectiveGateSource, [Text.UTF8Encoding]::new($false))
        if ([IO.File]::ReadAllText($selectiveGatePath) -cne $selectiveGateSource -or
            $selectiveGateSource -notmatch [regex]::Escape($selectivePathReplacement) -or
            $selectiveGateSource -notmatch [regex]::Escape($selectiveManifestReplacement)) {
            throw 'Selective scan mutation was not written completely'
        }
        $selectiveGateResult = Invoke-GateSubprocess -FilePath $gateRegressionPwsh -Arguments @(
            '-NoLogo','-NoProfile','-File',$selectiveGatePath,'-PowerShellSyntaxOnly','-TemporaryRoot',$trapMutationRoot
        )
        $selectiveGateText = $selectiveGateResult.Output -join [Environment]::NewLine
        $selectiveManifestLine = @($selectiveGateResult.Output | Where-Object { "$_" -match '^POWERSHELL-SCAN-MANIFEST=' })
        if ($selectiveGateResult.ExitCode -ne 0 -or -not $selectiveGateText.Contains('QUALITY-GATE-SYNTAX=PASS') -or
            $selectiveGateText.Contains('QUALITY-GATE=PASS') -or
            -not $selectiveGateText.Contains('SELECTIVE-SCAN-MUTATION') -or
            $selectiveManifestLine.Count -ne 1 -or !$selectiveManifestLine[0].Contains('tests/trap-invalid.ps1')) {
            throw 'Selective scan and forged manifest mutation must demonstrate the fail-open control: ' + $selectiveGateText
        }
        $selectiveRegressionResult = Invoke-GateSubprocess -FilePath $gateRegressionPwsh -Arguments @(
            '-NoLogo','-NoProfile','-File',(Join-Path $trapMutationRepo 'tests/quality-gate-regressions.ps1'),'-TempRoot',$trapMutationRoot
        )
        $selectiveRegressionText = $selectiveRegressionResult.Output -join [Environment]::NewLine
        if ($selectiveRegressionResult.ExitCode -eq 0 -or -not $selectiveRegressionText.Contains('PowerShell scan input must validate and return each tracked file without selective bypasses')) {
            throw 'Current regression must reject selective scanning with a forged manifest: ' + $selectiveRegressionText
        }

        $cleanupFinallyExtent = $scanTry.Finally.Extent.Text
        if ([regex]::Matches($qualityGate, [Text.RegularExpressions.Regex]::Escape($cleanupFinallyExtent)).Count -ne 1) { throw 'Cleanup finally mutation insertion point is not unique' }
        $resetGateSource = $qualityGate.Replace($cleanupFinallyExtent, "{$([char]10)        `$gateExit = 0" + $cleanupFinallyExtent.Substring(1))
        [IO.File]::WriteAllText((Join-Path $trapMutationRepo 'scripts/quality-gate.ps1'), $resetGateSource, [Text.UTF8Encoding]::new($false))
        $resetGateResult = Invoke-GateSubprocess -FilePath $gateRegressionPwsh -Arguments @(
            '-NoLogo','-NoProfile','-File',(Join-Path $trapMutationRepo 'scripts/quality-gate.ps1'),'-PowerShellSyntaxOnly','-TemporaryRoot',$trapMutationRoot
        )
        $resetGateText = $resetGateResult.Output -join [Environment]::NewLine
        if ($resetGateResult.ExitCode -ne 0 -or -not $resetGateText.Contains('QUALITY-GATE=FAIL') -or
            -not $resetGateText.Contains('QUALITY-GATE-SYNTAX=PASS') -or $resetGateText.Contains('QUALITY-GATE=PASS')) {
            throw 'Cleanup exit-state reset mutation must demonstrate the fail-open control: ' + $resetGateText
        }
        $resetRegressionResult = Invoke-GateSubprocess -FilePath $gateRegressionPwsh -Arguments @(
            '-NoLogo','-NoProfile','-File',(Join-Path $trapMutationRepo 'tests/quality-gate-regressions.ps1'),'-TempRoot',$trapMutationRoot
        )
        $resetRegressionText = $resetRegressionResult.Output -join [Environment]::NewLine
        if ($resetRegressionResult.ExitCode -eq 0 -or -not $resetRegressionText.Contains('Quality gate must whitelist every gate exit-state assignment')) {
            throw 'Current regression must reject a cleanup success reset: ' + $resetRegressionText
        }

        [IO.File]::WriteAllText((Join-Path $trapMutationRepo 'scripts/quality-gate.ps1'), $qualityGate, [Text.UTF8Encoding]::new($false))
        foreach ($extension in @('ps1', 'psm1')) {
            if ($extension -eq 'psm1') {
                & git -C $trapMutationRepo rm --quiet --force -- 'tests/trap-invalid.ps1'
                if ($LASTEXITCODE -ne 0) { throw 'Could not replace the invalid script fixture with an invalid module fixture' }
                $invalidTrapScript = Join-Path $trapMutationRepo 'tests/trap-invalid.psm1'
                [IO.File]::WriteAllText($invalidTrapScript, 'function TrapSyntaxFixture {', [Text.UTF8Encoding]::new($false))
                & git -C $trapMutationRepo add -- 'tests/trap-invalid.psm1'
                if ($LASTEXITCODE -ne 0) { throw 'Could not track the invalid module fixture' }
            }
            $invalidGateResult = Invoke-GateSubprocess -FilePath $gateRegressionPwsh -Arguments @(
                '-NoLogo','-NoProfile','-File',(Join-Path $trapMutationRepo 'scripts/quality-gate.ps1'),'-PowerShellSyntaxOnly','-TemporaryRoot',$trapMutationRoot
            )
            $invalidGateText = $invalidGateResult.Output -join [Environment]::NewLine
            if ($invalidGateResult.ExitCode -eq 0 -or $invalidGateText.Contains('QUALITY-GATE-SYNTAX=PASS') -or
                $invalidGateText -notmatch ('PowerShell parse error in .*tests' + $directorySeparatorClass + 'trap-invalid\.' + $extension)) {
                throw "Real production gate must reject a tracked invalid .$extension file: " + $invalidGateText
            }
        }

        $dynamicResetGateSource = $qualityGate.Replace($cleanupFinallyExtent, "{$([char]10)        Set-Variable -Name gateExit -Value 0 -Scope Script" + $cleanupFinallyExtent.Substring(1))
        [IO.File]::WriteAllText((Join-Path $trapMutationRepo 'scripts/quality-gate.ps1'), $dynamicResetGateSource, [Text.UTF8Encoding]::new($false))
        $dynamicResetGateResult = Invoke-GateSubprocess -FilePath $gateRegressionPwsh -Arguments @(
            '-NoLogo','-NoProfile','-File',(Join-Path $trapMutationRepo 'scripts/quality-gate.ps1'),'-PowerShellSyntaxOnly','-TemporaryRoot',$trapMutationRoot
        )
        $dynamicResetGateText = $dynamicResetGateResult.Output -join [Environment]::NewLine
        if ($dynamicResetGateResult.ExitCode -ne 0 -or -not $dynamicResetGateText.Contains('QUALITY-GATE=FAIL') -or
            -not $dynamicResetGateText.Contains('QUALITY-GATE-SYNTAX=PASS') -or $dynamicResetGateText.Contains('QUALITY-GATE=PASS')) {
            throw 'Dynamic gate exit-state reset mutation must demonstrate the fail-open control: ' + $dynamicResetGateText
        }
        $dynamicResetRegressionResult = Invoke-GateSubprocess -FilePath $gateRegressionPwsh -Arguments @(
            '-NoLogo','-NoProfile','-File',(Join-Path $trapMutationRepo 'tests/quality-gate-regressions.ps1'),'-TempRoot',$trapMutationRoot
        )
        $dynamicResetRegressionText = $dynamicResetRegressionResult.Output -join [Environment]::NewLine
        if ($dynamicResetRegressionResult.ExitCode -eq 0 -or -not $dynamicResetRegressionText.Contains('Quality gate must not allow dynamic writes or dynamic execution that can reset gate exit state')) {
            throw 'Current regression must reject a dynamic gate exit-state reset: ' + $dynamicResetRegressionText
        }

        $bracedResetGateSource = $qualityGate.Replace($cleanupFinallyExtent, "{$([char]10)        `${gateExit} = 0" + $cleanupFinallyExtent.Substring(1))
        [IO.File]::WriteAllText((Join-Path $trapMutationRepo 'scripts/quality-gate.ps1'), $bracedResetGateSource, [Text.UTF8Encoding]::new($false))
        $bracedResetGateResult = Invoke-GateSubprocess -FilePath $gateRegressionPwsh -Arguments @(
            '-NoLogo','-NoProfile','-File',(Join-Path $trapMutationRepo 'scripts/quality-gate.ps1'),'-PowerShellSyntaxOnly','-TemporaryRoot',$trapMutationRoot
        )
        $bracedResetGateText = $bracedResetGateResult.Output -join [Environment]::NewLine
        if ($bracedResetGateResult.ExitCode -ne 0 -or -not $bracedResetGateText.Contains('QUALITY-GATE=FAIL') -or
            -not $bracedResetGateText.Contains('QUALITY-GATE-SYNTAX=PASS') -or $bracedResetGateText.Contains('QUALITY-GATE=PASS')) {
            throw 'Braced gate exit-state reset mutation must demonstrate the fail-open control: ' + $bracedResetGateText
        }
        $bracedResetRegressionResult = Invoke-GateSubprocess -FilePath $gateRegressionPwsh -Arguments @(
            '-NoLogo','-NoProfile','-File',(Join-Path $trapMutationRepo 'tests/quality-gate-regressions.ps1'),'-TempRoot',$trapMutationRoot
        )
        $bracedResetRegressionText = $bracedResetRegressionResult.Output -join [Environment]::NewLine
        if ($bracedResetRegressionResult.ExitCode -eq 0 -or -not $bracedResetRegressionText.Contains('Quality gate must whitelist every gate exit-state assignment')) {
            throw 'Current regression must reject a braced gate exit-state reset: ' + $bracedResetRegressionText
        }

        $scopedResetGateSource = $qualityGate.Replace($cleanupFinallyExtent, "{$([char]10)        `$script:gateExit = 0" + $cleanupFinallyExtent.Substring(1))
        [IO.File]::WriteAllText((Join-Path $trapMutationRepo 'scripts/quality-gate.ps1'), $scopedResetGateSource, [Text.UTF8Encoding]::new($false))
        $scopedResetGateResult = Invoke-GateSubprocess -FilePath $gateRegressionPwsh -Arguments @(
            '-NoLogo','-NoProfile','-File',(Join-Path $trapMutationRepo 'scripts/quality-gate.ps1'),'-PowerShellSyntaxOnly','-TemporaryRoot',$trapMutationRoot
        )
        $scopedResetGateText = $scopedResetGateResult.Output -join [Environment]::NewLine
        if ($scopedResetGateResult.ExitCode -ne 0 -or -not $scopedResetGateText.Contains('QUALITY-GATE=FAIL') -or
            -not $scopedResetGateText.Contains('QUALITY-GATE-SYNTAX=PASS') -or $scopedResetGateText.Contains('QUALITY-GATE=PASS')) {
            throw 'Scoped gate exit-state reset mutation must demonstrate the fail-open control: ' + $scopedResetGateText
        }
        $scopedResetRegressionResult = Invoke-GateSubprocess -FilePath $gateRegressionPwsh -Arguments @(
            '-NoLogo','-NoProfile','-File',(Join-Path $trapMutationRepo 'tests/quality-gate-regressions.ps1'),'-TempRoot',$trapMutationRoot
        )
        $scopedResetRegressionText = $scopedResetRegressionResult.Output -join [Environment]::NewLine
        if ($scopedResetRegressionResult.ExitCode -eq 0 -or -not $scopedResetRegressionText.Contains('Quality gate must whitelist every gate exit-state assignment')) {
            throw 'Current regression must reject a scoped gate exit-state reset: ' + $scopedResetRegressionText
        }

        & git -C $trapMutationRepo rm --quiet --force -- 'tests/trap-invalid.psm1'
        if ($LASTEXITCODE -ne 0) { throw 'Could not remove the invalid module fixture before function-exit mutation' }
        $functionExitInsertion = "    Write-Output 'QUALITY-GATE: validating configuration and PowerShell syntax'"
        $functionExitGateSource = $qualityGate.Replace($functionExitInsertion,
            "    function GateExitMutation { exit 0 }" + [char]10 +
            "    GateExitMutation" + [char]10 + $functionExitInsertion)
        [IO.File]::WriteAllText((Join-Path $trapMutationRepo 'scripts/quality-gate.ps1'), $functionExitGateSource, [Text.UTF8Encoding]::new($false))
        $functionExitGateResult = Invoke-GateSubprocess -FilePath $gateRegressionPwsh -Arguments @(
            '-NoLogo','-NoProfile','-File',(Join-Path $trapMutationRepo 'scripts/quality-gate.ps1'),'-PowerShellSyntaxOnly','-TemporaryRoot',$trapMutationRoot
        )
        $functionExitGateText = $functionExitGateResult.Output -join [Environment]::NewLine
        if ($functionExitGateResult.ExitCode -ne 0 -or $functionExitGateText.Contains('QUALITY-GATE-SYNTAX=PASS') -or
            $functionExitGateText.Contains('QUALITY-GATE=PASS')) {
            throw 'Function exit mutation must demonstrate early successful process termination: ' + $functionExitGateText
        }
        $functionExitRegressionResult = Invoke-GateSubprocess -FilePath $gateRegressionPwsh -Arguments @(
            '-NoLogo','-NoProfile','-File',(Join-Path $trapMutationRepo 'tests/quality-gate-regressions.ps1'),'-TempRoot',$trapMutationRoot
        )
        $functionExitRegressionText = $functionExitRegressionResult.Output -join [Environment]::NewLine
        if ($functionExitRegressionResult.ExitCode -eq 0 -or
            -not $functionExitRegressionText.Contains('Quality gate must not allow script-level early return, exit, break or continue')) {
            throw 'Current regression must reject function exits: ' + $functionExitRegressionText
        }

        $environmentExitGateSource = $qualityGate.Replace($functionExitInsertion,
            "    if (-not `$PowerShellSyntaxOnly) { [Environment]::Exit(0) }" + [char]10 + $functionExitInsertion)
        [IO.File]::WriteAllText((Join-Path $trapMutationRepo 'scripts/quality-gate.ps1'), $environmentExitGateSource, [Text.UTF8Encoding]::new($false))
        $environmentExitGateResult = Invoke-GateSubprocess -FilePath $gateRegressionPwsh -Arguments @(
            '-NoLogo','-NoProfile','-File',(Join-Path $trapMutationRepo 'scripts/quality-gate.ps1'),'-TemporaryRoot',$trapMutationRoot
        )
        $environmentExitGateText = $environmentExitGateResult.Output -join [Environment]::NewLine
        if ($environmentExitGateResult.ExitCode -ne 0 -or $environmentExitGateText.Contains('QUALITY-GATE-SYNTAX=PASS') -or
            $environmentExitGateText.Contains('QUALITY-GATE=PASS')) {
            throw 'Environment.Exit mutation must demonstrate early successful process termination: ' + $environmentExitGateText
        }
        $environmentExitRegressionResult = Invoke-GateSubprocess -FilePath $gateRegressionPwsh -Arguments @(
            '-NoLogo','-NoProfile','-File',(Join-Path $trapMutationRepo 'tests/quality-gate-regressions.ps1'),'-TempRoot',$trapMutationRoot
        )
        $environmentExitRegressionText = $environmentExitRegressionResult.Output -join [Environment]::NewLine
        if ($environmentExitRegressionResult.ExitCode -eq 0 -or
            -not $environmentExitRegressionText.Contains('Quality gate must not allow process termination through static Environment.Exit calls')) {
            throw 'Current regression must reject static Environment.Exit calls: ' + $environmentExitRegressionText
        }

        $syntaxModeGateSource = $qualityGate.Replace($functionExitInsertion,
            "    `$PowerShellSyntaxOnly = `$true" + [char]10 + $functionExitInsertion)
        [IO.File]::WriteAllText((Join-Path $trapMutationRepo 'scripts/quality-gate.ps1'), $syntaxModeGateSource, [Text.UTF8Encoding]::new($false))
        $syntaxModeGateResult = Invoke-GateSubprocess -FilePath $gateRegressionPwsh -Arguments @(
            '-NoLogo','-NoProfile','-File',(Join-Path $trapMutationRepo 'scripts/quality-gate.ps1'),'-TemporaryRoot',$trapMutationRoot
        )
        $syntaxModeGateText = $syntaxModeGateResult.Output -join [Environment]::NewLine
        if ($syntaxModeGateResult.ExitCode -ne 0 -or -not $syntaxModeGateText.Contains('QUALITY-GATE-SYNTAX=PASS') -or
            $syntaxModeGateText.Contains('QUALITY-GATE=PASS')) {
            throw 'Syntax-only reassignment mutation must demonstrate the full-gate bypass: ' + $syntaxModeGateText
        }
        $syntaxModeRegressionResult = Invoke-GateSubprocess -FilePath $gateRegressionPwsh -Arguments @(
            '-NoLogo','-NoProfile','-File',(Join-Path $trapMutationRepo 'tests/quality-gate-regressions.ps1'),'-TempRoot',$trapMutationRoot
        )
        $syntaxModeRegressionText = $syntaxModeRegressionResult.Output -join [Environment]::NewLine
        if ($syntaxModeRegressionResult.ExitCode -eq 0 -or -not $syntaxModeRegressionText.Contains('Quality gate must bind its repository root once before the main try and never reassign syntax-only mode')) {
            throw 'Current regression must reject syntax-only reassignment: ' + $syntaxModeRegressionText
        }

        $criticalStateMutations = [ordered]@{
            ScopedSyntaxOnly = @'
    $script:PowerShellSyntaxOnly = $true
'@
            ModuleQualifiedSetVariable = @'
    Microsoft.PowerShell.Utility\Set-Variable -Name PowerShellSyntaxOnly -Value $true -Scope Script
'@
            LiteralPathSetItem = @'
    Set-Item -LiteralPath 'Variable:\PowerShellSyntaxOnly' -Value $true
'@
            ModuleQualifiedSetItem = @'
    Microsoft.PowerShell.Management\Set-Item -LiteralPath Variable:\PowerShellSyntaxOnly -Value $true
'@
            DynamicScriptBlockCast = @'
    & ([scriptblock]'$script:PowerShellSyntaxOnly = $true')
'@
            ParseInputGetScriptBlock = @'
    $mutationCode = '$script:PowerShellSyntaxOnly = $true'
    $mutationTokens = $null
    $mutationErrors = $null
    & ([System.Management.Automation.Language.Parser]::ParseInput($mutationCode, [ref]$mutationTokens, [ref]$mutationErrors).GetScriptBlock())
'@
            SessionStateVariableSet = @'
    $ExecutionContext.SessionState.PSVariable.Set('PowerShellSyntaxOnly', $true)
'@
        }
        foreach ($mutation in $criticalStateMutations.GetEnumerator()) {
            $mutatedGateSource = $qualityGate.Replace($functionExitInsertion,
                $functionExitInsertion + [char]10 + $mutation.Value)
            [IO.File]::WriteAllText((Join-Path $trapMutationRepo 'scripts/quality-gate.ps1'), $mutatedGateSource, [Text.UTF8Encoding]::new($false))
            $mutationGateResult = Invoke-GateSubprocess -FilePath $gateRegressionPwsh -Arguments @(
                '-NoLogo','-NoProfile','-File',(Join-Path $trapMutationRepo 'scripts/quality-gate.ps1'),'-TemporaryRoot',$trapMutationRoot
            )
            $mutationGateText = $mutationGateResult.Output -join [Environment]::NewLine
            if ($mutation.Key -eq 'DynamicScriptBlockCast') {
                if ($mutationGateResult.ExitCode -eq 0 -or $mutationGateText.Contains('QUALITY-GATE-SYNTAX=PASS') -or
                    $mutationGateText.Contains('QUALITY-GATE=PASS')) {
                    throw 'Dynamic scriptblock cast mutation must remain non-executable: ' + $mutationGateText
                }
            } elseif ($mutationGateResult.ExitCode -ne 0 -or -not $mutationGateText.Contains('QUALITY-GATE-SYNTAX=PASS') -or
                $mutationGateText.Contains('QUALITY-GATE=PASS')) {
                throw "Critical-state mutation must demonstrate the full-gate bypass ($($mutation.Key)): " + $mutationGateText
            }
            $mutationRegressionResult = Invoke-GateSubprocess -FilePath $gateRegressionPwsh -Arguments @(
                '-NoLogo','-NoProfile','-File',(Join-Path $trapMutationRepo 'tests/quality-gate-regressions.ps1'),'-TempRoot',$trapMutationRoot
            )
            $mutationRegressionText = $mutationRegressionResult.Output -join [Environment]::NewLine
            $expectedFailure = if ($mutation.Key -eq 'ScopedSyntaxOnly') {
                'Quality gate must bind its repository root once before the main try and never reassign syntax-only mode'
            } else {
                'Quality gate must not allow dynamic writes or dynamic execution that can reset gate exit state'
            }
            if ($mutationRegressionResult.ExitCode -eq 0 -or -not $mutationRegressionText.Contains($expectedFailure)) {
                throw "Current regression must reject the $($mutation.Key) mutation: " + $mutationRegressionText
            }
        }

        $cleanMutationRepo = Join-Path $trapMutationRoot 'clean-repo'
        & git clone --quiet --local --no-hardlinks --no-checkout --template= $repoRoot $cleanMutationRepo
        if ($LASTEXITCODE -ne 0) { throw 'Clean repository-root mutation fixture clone failed' }
        & git -C $cleanMutationRepo checkout --quiet --detach HEAD
        if ($LASTEXITCODE -ne 0) { throw 'Clean repository-root mutation fixture checkout failed' }
        $cleanMutationRootLiteral = $cleanMutationRepo.Replace('\','/').Replace("'", "''")
        $repositoryRootGateSource = $qualityGate.Replace($functionExitInsertion,
            "    `$repoRoot = '$cleanMutationRootLiteral'" + [char]10 + $functionExitInsertion)
        [IO.File]::WriteAllText((Join-Path $trapMutationRepo 'scripts/quality-gate.ps1'), $repositoryRootGateSource, [Text.UTF8Encoding]::new($false))
        $repositoryRootGateResult = Invoke-GateSubprocess -FilePath $gateRegressionPwsh -Arguments @(
            '-NoLogo','-NoProfile','-File',(Join-Path $trapMutationRepo 'scripts/quality-gate.ps1'),'-PowerShellSyntaxOnly','-TemporaryRoot',$trapMutationRoot
        )
        $repositoryRootGateText = $repositoryRootGateResult.Output -join [Environment]::NewLine
        if ($repositoryRootGateResult.ExitCode -ne 0 -or -not $repositoryRootGateText.Contains('QUALITY-GATE-SYNTAX=PASS')) {
            throw 'Repository-root reassignment mutation must scan the clean fixture: ' + $repositoryRootGateText
        }
        $repositoryRootRegressionResult = Invoke-GateSubprocess -FilePath $gateRegressionPwsh -Arguments @(
            '-NoLogo','-NoProfile','-File',(Join-Path $trapMutationRepo 'tests/quality-gate-regressions.ps1'),'-TempRoot',$trapMutationRoot
        )
        $repositoryRootRegressionText = $repositoryRootRegressionResult.Output -join [Environment]::NewLine
        if ($repositoryRootRegressionResult.ExitCode -eq 0 -or -not $repositoryRootRegressionText.Contains('Quality gate must bind its repository root once before the main try and never reassign syntax-only mode')) {
            throw 'Current regression must reject repository-root reassignment: ' + $repositoryRootRegressionText
        }

        [IO.File]::WriteAllText((Join-Path $trapMutationRepo 'scripts/quality-gate.ps1'), $qualityGate, [Text.UTF8Encoding]::new($false))
        $invalidJsonPath = Join-Path $trapMutationRepo 'config/gate-regression/nested/invalid.json'
        [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($invalidJsonPath))
        [IO.File]::WriteAllText($invalidJsonPath, '{"broken":', [Text.UTF8Encoding]::new($false))
        & git -C $trapMutationRepo add -- 'config/gate-regression/nested/invalid.json'
        if ($LASTEXITCODE -ne 0) { throw 'Could not track the malformed JSON fixture' }
        $invalidJsonGateResult = Invoke-GateSubprocess -FilePath $gateRegressionPwsh -Arguments @(
            '-NoLogo','-NoProfile','-File',(Join-Path $trapMutationRepo 'scripts/quality-gate.ps1'),'-PowerShellSyntaxOnly','-TemporaryRoot',$trapMutationRoot
        )
        $invalidJsonGateText = $invalidJsonGateResult.Output -join [Environment]::NewLine
        if ($invalidJsonGateResult.ExitCode -eq 0 -or $invalidJsonGateText.Contains('QUALITY-GATE-SYNTAX=PASS') -or
            -not $invalidJsonGateText.Contains('Invalid JSON configuration config/gate-regression/nested/invalid.json')) {
            throw 'Real production gate must reject malformed nested tracked JSON: ' + $invalidJsonGateText
        }
        [IO.File]::WriteAllBytes($invalidJsonPath, [byte[]]@(0x7b,0x22,0x78,0x22,0x3a,0x22,0xff,0x22,0x7d))
        $invalidUtf8GateResult = Invoke-GateSubprocess -FilePath $gateRegressionPwsh -Arguments @(
            '-NoLogo','-NoProfile','-File',(Join-Path $trapMutationRepo 'scripts/quality-gate.ps1'),'-PowerShellSyntaxOnly','-TemporaryRoot',$trapMutationRoot
        )
        $invalidUtf8GateText = $invalidUtf8GateResult.Output -join [Environment]::NewLine
        if ($invalidUtf8GateResult.ExitCode -eq 0 -or $invalidUtf8GateText.Contains('QUALITY-GATE-SYNTAX=PASS') -or
            -not $invalidUtf8GateText.Contains('Invalid UTF-8 JSON configuration config/gate-regression/nested/invalid.json')) {
            throw 'Real production gate must reject invalid UTF-8 in tracked JSON: ' + $invalidUtf8GateText
        }
        $bomEncodings = @(
            [Text.UnicodeEncoding]::new($false, $true),
            [Text.UnicodeEncoding]::new($true, $true),
            [Text.UTF32Encoding]::new($false, $true),
            [Text.UTF8Encoding]::new($true, $true)
        )
        foreach ($encoding in $bomEncodings) {
            $encodedJson = [byte[]]($encoding.GetPreamble() + $encoding.GetBytes('{}'))
            [IO.File]::WriteAllBytes($invalidJsonPath, $encodedJson)
            $bomGateResult = Invoke-GateSubprocess -FilePath $gateRegressionPwsh -Arguments @(
                '-NoLogo','-NoProfile','-File',(Join-Path $trapMutationRepo 'scripts/quality-gate.ps1'),'-PowerShellSyntaxOnly','-TemporaryRoot',$trapMutationRoot
            )
            $bomGateText = $bomGateResult.Output -join [Environment]::NewLine
            if ($bomGateResult.ExitCode -eq 0 -or $bomGateText.Contains('QUALITY-GATE-SYNTAX=PASS') -or
                -not $bomGateText.Contains('Invalid UTF-8 JSON configuration config/gate-regression/nested/invalid.json')) {
                throw "Real production gate must reject BOM-marked non-UTF-8 or UTF-8 JSON ($($encoding.EncodingName)): " + $bomGateText
            }
        }
        [IO.File]::WriteAllText($invalidJsonPath, '{}', [Text.UTF8Encoding]::new($false))
        $mandatoryJsonPath = Join-Path $trapMutationRepo 'config/security/tools.json'
        Remove-Item -LiteralPath $mandatoryJsonPath -Force
        $missingManifestGateResult = Invoke-GateSubprocess -FilePath $gateRegressionPwsh -Arguments @(
            '-NoLogo','-NoProfile','-File',(Join-Path $trapMutationRepo 'scripts/quality-gate.ps1'),'-PowerShellSyntaxOnly','-TemporaryRoot',$trapMutationRoot
        )
        $missingManifestGateText = $missingManifestGateResult.Output -join [Environment]::NewLine
        if ($missingManifestGateResult.ExitCode -eq 0 -or $missingManifestGateText.Contains('QUALITY-GATE-SYNTAX=PASS') -or
            -not $missingManifestGateText.Contains('Missing required JSON configuration: config/security/tools.json')) {
            throw 'Real production gate must keep mandatory JSON manifests required: ' + $missingManifestGateText
        }
        & git -C $trapMutationRepo checkout HEAD -- 'config/security/tools.json'
        if ($LASTEXITCODE -ne 0) { throw 'Could not restore the mandatory JSON manifest fixture' }

        $afterHead = (& git -C $repoRoot rev-parse --verify HEAD).Trim()
        $afterBranch = (& git -C $repoRoot symbolic-ref --quiet HEAD) -join [char]10
        $afterStatus = @(& git --no-optional-locks -C $repoRoot status --porcelain=v1 --untracked-files=all) -join [char]10
        $afterIndexHash = (Get-FileHash -LiteralPath $sourceIndexPath -Algorithm SHA256).Hash
        if ($afterHead -cne $sourceHead -or $afterBranch -cne $sourceBranch -or $afterStatus -cne $sourceStatus -or
            $afterIndexHash -cne $sourceIndexHash) {
            throw 'Source Git state changed during mutation fixtures'
        }
    } finally {
        Remove-Item Env:GIT_CONFIG_NOSYSTEM,Env:GIT_CONFIG_GLOBAL -ErrorAction SilentlyContinue
        foreach ($name in $savedTrapGitEnvironment.Keys) {
            [Environment]::SetEnvironmentVariable($name, $savedTrapGitEnvironment[$name], 'Process')
        }
    }
} finally {
    Remove-GitFixtureTempDirectory $trapMutationRoot
}
$parseFixtureRoot = Join-Path ([IO.Path]::GetFullPath($TempRoot)) ('gate-parse-' + [guid]::NewGuid().ToString('N'))
New-GitFixtureTempDirectory $parseFixtureRoot
try {
    $validScript = Join-Path $parseFixtureRoot 'syntax-valid.ps1'
    $validModule = Join-Path $parseFixtureRoot 'syntax-valid.psm1'
    $invalidScript = Join-Path $parseFixtureRoot 'syntax-invalid.ps1'
    $invalidModule = Join-Path $parseFixtureRoot 'syntax-invalid.psm1'
    [IO.File]::WriteAllText($validScript, 'function SyntaxFixture {}', [Text.UTF8Encoding]::new($false))
    [IO.File]::WriteAllText($validModule, 'function SyntaxFixture {}', [Text.UTF8Encoding]::new($false))
    [IO.File]::WriteAllText($invalidScript, 'function SyntaxFixture {', [Text.UTF8Encoding]::new($false))
    [IO.File]::WriteAllText($invalidModule, 'function SyntaxFixture {', [Text.UTF8Encoding]::new($false))
    $parseSource = @($scanGuard, $parseLoop | ForEach-Object { $_.Extent.Text }) -join [Environment]::NewLine
    $parseSourceTokens = $null
    $parseSourceErrors = $null
    $parseSourceAst = [System.Management.Automation.Language.Parser]::ParseInput($parseSource, [ref]$parseSourceTokens, [ref]$parseSourceErrors)
    if ($parseSourceErrors.Count -gt 0 -or @($parseSourceAst.FindAll({
        param($node)
        $node -is [System.Management.Automation.Language.ExitStatementAst] -or
            $node -is [System.Management.Automation.Language.ReturnStatementAst]
    }, $true)).Count -gt 0) {
        throw 'PowerShell parse loop source must be executable without early return or process exit'
    }
    $invokeParse = {
        param([IO.FileInfo[]]$Files)
        $scriptFiles = $Files
        . ([scriptblock]::Create($parseSource))
    }
    & $invokeParse @([IO.FileInfo]::new($validScript), [IO.FileInfo]::new($validModule))
    foreach ($invalidFixture in @($invalidScript, $invalidModule)) {
        $parseFailure = ''
        try { & $invokeParse @([IO.FileInfo]::new($invalidFixture)) }
        catch { $parseFailure = $_.Exception.Message }
        if (-not $parseFailure.StartsWith('PowerShell parse error in ', [StringComparison]::Ordinal)) {
            throw 'Executed PowerShell parse loop must reject invalid .ps1 and .psm1 syntax'
        }
    }
} finally {
    Remove-GitFixtureTempDirectory $parseFixtureRoot
}
Write-Output ('PASS: PowerShell syntax scan covers {0} tracked files and rejects invalid .ps1/.psm1 syntax' -f $trackedScriptPaths.Count)
$ideCacheSource = Get-Content -LiteralPath (Join-Path $repoRoot 'scripts/ide-cache.ps1') -Raw
$taskScopeRegressionSource = Get-Content -LiteralPath (Join-Path $repoRoot 'tests/task-scope-regressions.ps1') -Raw
if (
    -not $qualityGate.Contains("'ls-files', '--', ':(icase,glob)**/*.ps1', ':(icase,glob)**/*.psm1'") -or
    -not $qualityGate.Contains('[switch]$PowerShellSyntaxOnly') -or
    -not $qualityGate.Contains('POWERSHELL-SCAN-MANIFEST=') -or
    -not $qualityGate.Contains('JSON-SCAN-MANIFEST=') -or
    -not $ideCacheSource.Contains('function Get-ProjectFiles') -or
    -not $ideCacheSource.Contains("'.git','.worktrees','.work','.manus','temp','.vs'") -or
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
    throw 'Quality gate must scan the complete tracked PowerShell inventory and retain temporary-root and cache exclusions'
}
$scopeRegressionPwsh = (Get-Command pwsh -ErrorAction Stop).Source
$gitCommonResult = Invoke-GateSubprocess -GitCommand -FilePath $gitCommand -Arguments @('-C', $repoRoot, 'rev-parse', '--path-format=absolute', '--git-common-dir')
$gitCommonDirectory = ($gitCommonResult.Output -join '').Trim()
$gitCommonDirectoryExit = $gitCommonResult.ExitCode
if ($gitCommonDirectoryExit -ne 0 -or -not (Test-Path -LiteralPath $gitCommonDirectory -PathType Container)) {
    throw 'Unable to locate the Git common directory for TempRoot safety regressions'
}
$unsafeScopeTempRoot = Join-Path $repoRoot ('temp/T-SCOPE-REJECT-' + [guid]::NewGuid().ToString('N'))
$scopeResult = Invoke-GateSubprocess -FilePath $scopeRegressionPwsh -Arguments @(
    '-NoLogo','-NoProfile','-File',(Join-Path $repoRoot 'tests/task-scope-regressions.ps1'),'-TempRoot',$unsafeScopeTempRoot
)
$scopeExit = $scopeResult.ExitCode
$scopeOutputText = $scopeResult.Output -join [Environment]::NewLine
if (
    $scopeExit -eq 0 -or
    -not $scopeOutputText.Contains('Task scope regression TempRoot must be outside every Git repository') -or
    (Test-Path -LiteralPath $unsafeScopeTempRoot)
) {
    throw 'Task-scope suite must refuse an in-repository TempRoot before creating fixtures'
}
$unsafeBareScopeTempRoot = Join-Path $gitCommonDirectory ('T-SCOPE-REJECT-' + [guid]::NewGuid().ToString('N'))
$scopeResult = Invoke-GateSubprocess -FilePath $scopeRegressionPwsh -Arguments @(
    '-NoLogo','-NoProfile','-File',(Join-Path $repoRoot 'tests/task-scope-regressions.ps1'),'-TempRoot',$unsafeBareScopeTempRoot
)
$scopeExit = $scopeResult.ExitCode
$scopeOutputText = $scopeResult.Output -join [Environment]::NewLine
if (
    $scopeExit -eq 0 -or
    -not $scopeOutputText.Contains('Task scope regression TempRoot must be outside every Git repository') -or
    (Test-Path -LiteralPath $unsafeBareScopeTempRoot)
) {
    throw 'Task-scope suite must refuse a TempRoot inside a bare Git repository before creating fixtures'
}

$unsafeGateTempRoot = Join-Path $repoRoot ('temp/T-GATE-REJECT-' + [guid]::NewGuid().ToString('N'))
$gateResult = Invoke-GateSubprocess -FilePath $scopeRegressionPwsh -Arguments @(
    '-NoLogo','-NoProfile','-File',(Join-Path $repoRoot 'scripts/quality-gate.ps1'),'-BaseRef','origin/main','-TemporaryRoot',$unsafeGateTempRoot
)
$gateExit = $gateResult.ExitCode
$gateOutputText = $gateResult.Output -join [Environment]::NewLine
if (
    $gateExit -eq 0 -or
    -not $gateOutputText.Contains('QUALITY-GATE: temporary root must be outside the source repository') -or
    (Test-Path -LiteralPath $unsafeGateTempRoot)
) {
    throw 'Quality gate must refuse an in-repository TEMP before creating artifacts'
}
$unsafeBareGateTempRoot = Join-Path $gitCommonDirectory ('T-GATE-REJECT-' + [guid]::NewGuid().ToString('N'))
$gateResult = Invoke-GateSubprocess -FilePath $scopeRegressionPwsh -Arguments @(
    '-NoLogo','-NoProfile','-File',(Join-Path $repoRoot 'scripts/quality-gate.ps1'),'-BaseRef','origin/main','-TemporaryRoot',$unsafeBareGateTempRoot
)
$gateExit = $gateResult.ExitCode
$gateOutputText = $gateResult.Output -join [Environment]::NewLine
if (
    $gateExit -eq 0 -or
    -not $gateOutputText.Contains('QUALITY-GATE: temporary root must be outside the source repository') -or
    (Test-Path -LiteralPath $unsafeBareGateTempRoot)
) {
    throw 'Quality gate must refuse a TEMP inside a bare Git repository before creating artifacts'
}

foreach ($fixtureSuite in @('git-identity-regressions.ps1','task-worktree-regressions.ps1')) {
    $fixturePath = Join-Path $repoRoot ('tests/' + $fixtureSuite)
    foreach ($unsafeRoot in @($repoRoot,$gitCommonDirectory)) {
        $before = @([IO.Directory]::EnumerateFileSystemEntries($unsafeRoot) | Sort-Object -CaseSensitive)
        $fixtureResult = Invoke-GateSubprocess -FilePath $scopeRegressionPwsh -Arguments @(
            '-NoLogo','-NoProfile','-File',$fixturePath,'-TempRoot',$unsafeRoot
        )
        $fixtureExit = $fixtureResult.ExitCode
        $fixtureOutputText = $fixtureResult.Output -join [Environment]::NewLine
        $after = @([IO.Directory]::EnumerateFileSystemEntries($unsafeRoot) | Sort-Object -CaseSensitive)
        if ($fixtureExit -eq 0 -or ($before -join [char]10) -cne ($after -join [char]10) -or
            $fixtureOutputText -notlike '*Git fixture TempRoot must be outside every Git repository*') {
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
if ($prePush -notmatch '(?m)^#!/bin/sh' -or $prePush -notmatch 'exec pwsh .*scripts/quality-gate\.ps1') {
    throw 'Pre-push hook must use a Git for Windows shell wrapper and invoke the full quality gate'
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
    $ruleset.rules.requiredStatusChecks.strict -ne $true -or
    $ruleset.rules.requiredStatusChecks.integrationId -ne 15368 -or
    $ruleset.rules.requiredStatusChecks.state -cne 'enforced'
) {
    throw 'Required status check manifest must require the enforced strict quality-gate'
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
$taskCloseout = Get-Content -LiteralPath (Join-Path $repoRoot 'tasks/T-001-sync-required-status-check.md') -Raw
if ($taskCloseout -notmatch '(?m)^\*\*Статус:\*\* merged;' -or $taskCloseout -notmatch 'review-доказательства') {
    throw 'T-001 closeout must record merge state and the review-evidence gap'
}
$taskTwoCloseout = Get-Content -LiteralPath (Join-Path $repoRoot 'tasks/T-002-reconcile-github-settings-and-closeout.md') -Raw
$revisionMetadata = @([regex]::Matches($taskTwoCloseout, '(?m)^\*\*Проверенные ревизии:\*\*.*$'))
$expectedRevisionMetadata = '^\*\*Проверенные ревизии:\*\* PR head `e9db06ad083d007d15e0674d195f16999fbfc93b`; base `65b5ab35d46b81e5af1963c351d05ac5da0291dc`; hosted run `43592810050` — `SUCCESS`; тестовый event merge-result `04bf30fd6879f4d18abf3c270cd05e5428e55079`\.$'
if (
    $taskTwoCloseout -notmatch '(?m)^\*\*Статус:\*\* merged\s*$' -or
    $taskTwoCloseout -notmatch '(?m)^\*\*PR:\*\* #2 — https://github\.com/g0ldenc0de2027/Development-folder-V\.2/pull/2$' -or
    $revisionMetadata.Count -ne 1 -or
    $revisionMetadata[0].Value -notmatch $expectedRevisionMetadata -or
    $taskTwoCloseout -notmatch '(?m)^\*\*Merge SHA:\*\* c98a1922dee2dedeaed6eeb528d72098beb3a128$' -or
    $taskTwoCloseout -notmatch '(?m)^\*\*Review:\*\* Gemini 4 Argon \(Antigravity\) вынес APPROVE для точной указанной тройки SHA\. Отчёт не является GitHub-native approval; GitHub API не содержит review submission\.$' -or
    $taskTwoCloseout -notmatch '(?ms)^### Результат приёмки\r?\nВсе шесть критериев выполнены\.[^\r\n]*\r?\n\r?\n\*\*Тип:\*\* .+\r?\n\*\*База:\*\*'
) {
    throw 'T-002 must bind its exact PR/review/revision tuple and keep task metadata separate from the acceptance paragraph'
}
$githubResearch = Get-Content -LiteralPath (Join-Path $repoRoot 'docs/github-research.md') -Raw
$historicalResearchSection = [regex]::Match($githubResearch, '(?ms)^## Исторический срез до merge PR #2\b.*?(?=^## |\z)').Value
$currentResearch = [regex]::Replace($githubResearch, '(?ms)^## Исторический срез до merge PR #2\b.*?(?=^## |\z)', '')
if (
    [string]::IsNullOrWhiteSpace($historicalResearchSection) -or
    $historicalResearchSection -notmatch 'T-002 остаётся отдельной draft PR' -or
    $currentResearch -match '(?i)T-002 остаётся отдельной draft PR|Завершить T-002 после независимого review' -or
    $githubResearch -notmatch 'GET /user вернул email = null' -or
    $githubResearch -notmatch 'не подтверждает приватный commit email' -or
    $githubResearch -notmatch 'Owner decision for the next CI-trust stage: do not add an external GitHub App' -or
    $currentResearch -notmatch 'PR synthetic merge-result commits are PR refs, not commits on main\.'
) {
    throw 'Research must preserve the historical boundary, email limitation, no-App decision and main-versus-synthetic-ref distinction'
}
$roadmap = Get-Content -LiteralPath (Join-Path $repoRoot 'docs/roadmap.md') -Raw
if ($roadmap -notmatch 'Implement remaining no-App merge safeguards: owner remains the trust root') {
    throw 'Roadmap must preserve the owner-approved no-App trust decision'
}
$githubWorkflowGuide = Get-Content -LiteralPath (Join-Path $repoRoot 'docs/github-workflow.md') -Raw
if (
    $githubWorkflowGuide -notmatch 'корнем доверия' -or
    $githubWorkflowGuide -notmatch 'организационный merge gate' -or
    $githubWorkflowGuide -notmatch 'GitHub её не обеспечивает' -or
    $githubWorkflowGuide -notmatch 'PR может изменить собственное определение workflow или quality gate' -or
    $githubWorkflowGuide -notmatch 'Остаточный риск принят владельцем'
) {
    throw 'No-App owner-root-of-trust decision and non-enforced gate residual risk must be explicit in workflow'
}
if (
    $roadmap -notmatch 'Code-fix verification tuple: head 5c3eaf06dd5ee9a518659db015e4ffbc54b8a982, base c98a1922dee2dedeaed6eeb528d72098beb3a128' -or
    $roadmap -notmatch 'hosted run 43622066954 SUCCESS' -or
    $roadmap -notmatch 'event/test merge-result 5fb052c8094ceb3f530b306d8ba164416411d63f' -or
    $roadmap -notmatch 'GitHub Actions validates every later PR revision separately' -or
    $roadmap -notmatch 'No per-file blob or aggregate push-size gate exists yet' -or
    $roadmap -match 'existing per-file staged-blob limit' -or
    $roadmap -notmatch 'fresh independent review on the latest PR head remains required'
) {
    throw 'Roadmap must retain code-fix provenance without claiming stale live PR status'
}
$taskThree = Get-Content -LiteralPath (Join-Path $repoRoot 'tasks/T-003-closeout-and-email-privacy-plan.md') -Raw
if (
    $taskThree -notmatch 'Antigravity \(Gemini 4 Argon\)' -or
    $taskThree -notmatch '9c486a3a653f423add97ee93b376ffde8a42154e' -or
    $taskThree -notmatch 'GitHub Copilot проверил head 363cfdbc' -or
    $taskThree -notmatch 'P2-1\.\.P2-3 и P3-1' -or
    $taskThree -notmatch 'Copilot checked exact PR #3 head bbd8abc223099b368407cd7082f6cec409d5c6e6' -or
    $taskThree -notmatch 'Run 43618469816 succeeded.*merge-result 4592797ecefdf767903ae37d37522f52fa1a3146' -or
    $taskThree -notmatch 'P2:.*copular privacy predicate' -or
    $taskThree -notmatch 'code-fix commit 5c3eaf06dd5ee9a518659db015e4ffbc54b8a982' -or
    $taskThree -notmatch 'hosted run 43622066954 SUCCESS.*event/test merge-result 5fb052c8094ceb3f530b306d8ba164416411d63f' -or
    $taskThree -notmatch 'This tuple records that code-fix revision only' -or
    $taskThree -notmatch 'GitHub API showed no native review submissions' -or
    $taskThree -notmatch 'bounded heuristic and does not guarantee recognition of arbitrary paraphrases'
) {
    throw 'T-003 must preserve review provenance and distinguish historical code-fix evidence from later PR revisions'
}


$gateScript = Get-Content -LiteralPath (Join-Path $repoRoot 'scripts/quality-gate.ps1') -Raw
if (
    $gateScript -notmatch "Arguments @\('dir'.*Gitleaks working-tree scan" -or
    $gateScript -notmatch "Gitleaks reachable-history scan" -or
    $gateScript -notmatch "Gitleaks pushed-history scan"
) {
    throw 'Quality gate must scan current files, all reachable history and each supplied push range'
}
foreach ($toolName in @('actionlint', 'gitleaks')) {
    if (
        $tools.tools.$toolName.sha256 -notmatch '^[0-9a-f]{64}$' -or
        $tools.tools.$toolName.version -notmatch '^\d+\.\d+\.\d+$'
    ) {
        throw "Pinned tool manifest is incomplete: $toolName"
    }
}

$textExtensions = @('.md', '.json', '.yml', '.yaml', '.ps1')
$specialTextNames = @('.gitignore', '.gitattributes', '.editorconfig', 'pre-push')
$textFiles = @(
    Get-ProjectFiles $repoRoot |
        Where-Object { $_.Extension -in $textExtensions -or $_.Name -in $specialTextNames }
)
if ($textFiles.Count -eq 0) {
    throw 'Text hygiene scan found no repository files'
}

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
    'tasks/T-002-reconcile-github-settings-and-closeout.md',
    'tasks/T-003-closeout-and-email-privacy-plan.md',
    'tests/quality-gate-regressions.ps1'
)
$missingPrivacyPaths = @($requiredPrivacyPaths | Where-Object { $_ -notin $privacyScanRelativePaths })
if ($privacyMarkdownFiles.Count -eq 0 -or $missingPrivacyPaths.Count -gt 0) {
    throw ('Privacy scan must cover every public Markdown document and all T-003 files; missing: ' + ($missingPrivacyPaths -join ', '))
}

$emailLocalPartPattern = '[\p{L}\p{N}._%+-]+'
$emailDomainLabel = '[\p{L}\p{N}](?:[\p{L}\p{M}\p{N}-]{0,61}[\p{L}\p{M}\p{N}])?'
$emailTldPattern = '(?:[A-Z]{2,63}|xn--[A-Z0-9-]{2,59}|[\p{L}]{2,63})'
$emailDomainPattern = "(?:$emailDomainLabel\.)+$emailTldPattern"
$emailPattern = "(?i)(?<![\p{L}\p{N}._%+-])(?<local>$emailLocalPartPattern)@(?<domain>$emailDomainPattern)(?![\p{L}\p{N}-])"
$emailAtObfuscationPattern = '(?:\[at\]|\(at\)|\{at\}|%40|&#0*64;|&#x0*40;|&commat;|＠|[ \t]+at[ \t]+)'
$emailDomainSeparator = '(?:[ \t]*\.[ \t]*|[ \t]+dot[ \t]+|[ \t]*\[(?:dot)\][ \t]*|[ \t]*\(dot\)[ \t]*|[ \t]*\{dot\}[ \t]*)'
$emailObfuscatedTldPattern = '(?:[A-Z]{2,63}|xn--[A-Z0-9-]{2,59}|[\p{L}]{2,63})'
$emailDomainObfuscationPattern = "(?:$emailDomainLabel(?:$emailDomainSeparator$emailDomainLabel)*$emailDomainSeparator$emailObfuscatedTldPattern)"
$obfuscatedEmailPattern = "(?i)(?<![\p{L}\p{N}._%+-])$emailLocalPartPattern[ \t]*$emailAtObfuscationPattern[ \t]*$emailDomainObfuscationPattern(?![\p{L}\p{N}-])"
$drivePathPattern = '(?<![A-Z0-9])[A-Z]:[/\x5c][^\s\x60<>]+'
$uncPathPattern = '(?<!\w)\x5c{2}[^\x5c\s\x60<>]+\x5c[^\x5c\s\x60<>]+(?:\x5c[^\s\x60<>]+)*'
$slash = [string][char]47
$slashUncPattern = '(?<!\w)(?<!:)(?<!/)' + $slash + $slash + '[^/\s\x60<>]+/[^/\s\x60<>]+(?:/[^\s\x60<>]+)*'
$posixPathPattern = '(?<!\w)(?<!:)(?<!/)/(?:home|users|mnt|media|volumes|tmp|var|etc|opt|srv|root|private|workspace|workspaces|applications|library|system|run)/[^\s\x60<>]+'
$msysPathPattern = '(?<!\w)(?<!:)(?<!/)/[a-z]/(?:users|home|mnt|msys64|mingw64|program files)/[^\s\x60<>]+'
$absoluteLocalPathPattern = "(?i)$drivePathPattern|$uncPathPattern|$slashUncPattern|$posixPathPattern|$msysPathPattern"
$allowedSystemCommitterLocalPart = 'noreply'
$allowedSystemCommitterDomain = 'github.com'
$findPrivacyFindings = {
    param([string]$Text)
    $findings = [System.Collections.Generic.List[string]]::new()
    foreach ($match in [regex]::Matches($Text, $emailPattern)) {
        $localPart = $match.Groups['local'].Value
        $domain = $match.Groups['domain'].Value
        if ($localPart -ine $allowedSystemCommitterLocalPart -or $domain -ine $allowedSystemCommitterDomain) {
            $findings.Add('email')
        }
    }
    if ([regex]::IsMatch($Text, $obfuscatedEmailPattern)) {
        $findings.Add('obfuscated-email')
    }
    foreach ($line in ($Text -split '\r?\n')) {
        $urls = [regex]::Matches($line, '(?i)\bhttps?://[^\s\x60<>]+')
        foreach ($match in [regex]::Matches($line, $absoluteLocalPathPattern)) {
            $insideUrl = $false
            foreach ($url in $urls) {
                if ($match.Index -ge $url.Index -and $match.Index -lt ($url.Index + $url.Length)) {
                    $insideUrl = $true
                    break
                }
            }
            if ($insideUrl) { continue }
            $prefix = $line.Substring(0, $match.Index)
            if ($prefix -match '(?i)\b(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s*$') { continue }
            $findings.Add('absolute-local-path')
            break
        }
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
$routeFindings = @(& $findPrivacyFindings ([string]::Join([Environment]::NewLine, @($homeRouteFixture, $privateRouteFixture, $urlPathFixture, $hyphenUsersUrlFixture, $hyphenHomeUrlFixture))))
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

Write-Output ('PASS: GitHub gate invariants; privacy checks covered {0} Markdown documents and the regression source; hygiene checked {1} text files' -f $privacyMarkdownFiles.Count, $textFiles.Count)
