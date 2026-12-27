# Run from df-factory-regressions.ps1, inside its owned fixture.
$ciSample = Join-Path $fixtureRoot 'ci-adopt'
[void][IO.Directory]::CreateDirectory($ciSample)
[IO.File]::WriteAllText((Join-Path $ciSample 'compose.data.yaml'),"services: {}",$utf8)
$preview = Invoke-DfCiProject -ProjectRoot $ciSample
Assert-That ($preview.profiles[0] -ceq 'db-stack' -and $preview.issues.Contains('MISSING:spec/spec.md') -and
    !(Test-Path (Join-Path $ciSample 'scripts'))) 'P2: automatic detection and read-only preview'
$applied = Invoke-DfCiProject -ProjectRoot $ciSample -ApplyDigest $preview.digest
Assert-That ($applied.status -eq 'applied-recheck' -and !(Test-Path (Join-Path $ciSample '.github'))) 'P2: local adoption does not activate hosted jobs'
$next = Invoke-DfCiProject -ProjectRoot $ciSample
$again = Invoke-DfCiProject -ProjectRoot $ciSample -ApplyDigest $next.digest
Assert-That ($again.status -eq 'unchanged') 'P2: idempotent repeat'
# Publish one update, then simulate a concurrent edit and a second publication failure.
$recoveryRoot = Join-Path $fixtureRoot 'ci-recovery'
$null = [IO.Directory]::CreateDirectory((Join-Path $recoveryRoot 'scripts'))
$target = Join-Path $recoveryRoot 'scripts/local-ci.sh'
$lockFile = Join-Path $recoveryRoot '.df-ci-install.lock'
[IO.File]::WriteAllText($target,"before`r`n",$utf8)
$beforeHash = (Get-FileHash -LiteralPath $target).Hash
$failed = $false
try {
    & (Get-Module ProjectFactory) {
        param($Root,$Target,$OriginalHash)
        $second = [pscustomobject]@{ action='create'; after=(Get-FactoryCiHash 'other') }
        $second | Add-Member ScriptProperty path {
            [IO.File]::WriteAllText($Target,'concurrent')
            throw 'SECOND_PUBLICATION_FAILED'
        }.GetNewClosure()
        Install-FactoryCiFiles $Root @(
            @{path='scripts/local-ci.sh';action='update';before=(Get-FactoryCiHash "before`n");rawBefore=$OriginalHash;after=(Get-FactoryCiHash 'after')},
            $second
        ) @{'scripts/local-ci.sh'='after'}
    } $recoveryRoot $target $beforeHash
} catch { $failed = $_.Exception.Message -like 'CI_RECOVERY_REQUIRED*' }
Assert-That ($failed -and [IO.File]::Exists($lockFile) -and
    [IO.File]::ReadAllText($target) -ceq 'concurrent') 'T-470 interrupted rollback retains lock and foreign edit'
$digest = (Get-FileHash -LiteralPath $lockFile).Hash
$backup = @(Get-ChildItem -LiteralPath (Split-Path $target) -Filter '*.previous')
Assert-That ($backup.Count -eq 1 -and (Get-FileHash -LiteralPath $backup[0].FullName).Hash -ceq $beforeHash) 'T-470 exact preimage retained'
foreach ($attempt in @(('0' * 64), $digest)) {
    $refused = $false
    try { $null = Invoke-DfCiProject -ProjectRoot $recoveryRoot -RecoverDigest $attempt }
    catch { $refused = $_.Exception.Message -match '^CI_RECOVERY_(STALE|REQUIRED)' }
    Assert-That ($refused -and (Get-FileHash -LiteralPath $lockFile).Hash -ceq $digest -and
        [IO.File]::ReadAllText($target) -ceq 'concurrent') 'T-470 stale or conflicting recovery preserves evidence'
}
$held = [IO.File]::Open($lockFile,'Open','ReadWrite','None')
try {
    $busy = $false
    try { $null = Invoke-DfCiProject -ProjectRoot $recoveryRoot -RecoverDigest $digest }
    catch { $busy = $_.Exception.Message -eq 'CI_RECOVERY_BUSY' }
    Assert-That $busy 'T-470 live recovery owns an exclusive handle'
} finally { $held.Dispose() }
$copy = [IO.File]::ReadAllBytes($backup[0].FullName)
[IO.File]::WriteAllText($target,'after',$utf8)
[IO.File]::WriteAllText($backup[0].FullName,'damaged',$utf8)
$refused = $false
try { $null = Invoke-DfCiProject -ProjectRoot $recoveryRoot -RecoverDigest $digest }
catch { $refused = $_.Exception.Message -like 'CI_RECOVERY_REQUIRED*' }
Assert-That ($refused -and [IO.File]::ReadAllText($target) -ceq 'after' -and
    [IO.File]::ReadAllText($backup[0].FullName) -ceq 'damaged' -and
    (Get-FileHash -LiteralPath $lockFile).Hash -ceq $digest) 'T-470 damaged backup blocks recovery before touching target'
[IO.File]::WriteAllBytes($backup[0].FullName,$copy)
[IO.File]::WriteAllText($target,'concurrent',$utf8)
$conflictingFlags = $false
try { $null = Invoke-DfCiProject -ProjectRoot $recoveryRoot -RecoverDigest $digest -ApplyDigest $digest }
catch { $conflictingFlags = $_.Exception.Message -ceq 'CI_RECOVERY_EXCLUSIVE' }
Assert-That $conflictingFlags 'T-470 recovery cannot also apply'

[IO.File]::Move($target, (Join-Path $recoveryRoot 'operator-copy'))
foreach ($expected in 'recovered','nothing-to-recover') {
    $report = & (Get-Process -Id $PID).Path -NoProfile -File (Join-Path $repoRoot 'scripts/project-ci.ps1') -ProjectRoot $recoveryRoot -RecoverDigest $digest | ConvertFrom-Json
    Assert-That ($LASTEXITCODE -eq 0 -and $report.status -ceq $expected -and
        !(Test-Path -LiteralPath $lockFile) -and (Get-FileHash -LiteralPath $target).Hash -ceq $beforeHash) "T-470 CLI $expected restores original bytes"
}

# Two interrupted updates. Recovery succeeds for one, then must resume without
# touching its restored bytes when the other file becomes available.
$multiRoot = Join-Path $fixtureRoot 'ci-partial-recovery'
$multiLock = Join-Path $multiRoot '.df-ci-install.lock'
$pair = @('scripts/local-ci.sh','plan/local-ci.json')
foreach ($rel in $pair) {
    $file = Join-Path $multiRoot $rel
    $null = [IO.Directory]::CreateDirectory((Split-Path $file))
    [IO.File]::WriteAllText($file,'old',$utf8)
}
$failed = $false
try {
    & (Get-Module ProjectFactory) {
        param($Root,$Paths)
        $changes = foreach ($rel in $Paths) {
            @{path=$rel;action='update';before=(Get-FactoryCiHash 'old');after=(Get-FactoryCiHash 'new')
                rawBefore=(Get-FileHash -LiteralPath (Join-Path $Root $rel)).Hash}
        }
        $last = [pscustomobject]@{}
        $last | Add-Member ScriptProperty path {
            foreach ($rel in $Paths) { [IO.File]::WriteAllText((Join-Path $Root $rel),'held') }
            throw 'THIRD_PUBLICATION_FAILED'
        }.GetNewClosure()
        Install-FactoryCiFiles $Root ($changes + $last) @{'scripts/local-ci.sh'='new';'plan/local-ci.json'='new'}
    } $multiRoot $pair
} catch { $failed = $_.Exception.Message -like 'CI_RECOVERY_REQUIRED*' }
Assert-That ($failed -and [IO.File]::Exists($multiLock)) 'T-470 two pending updates survive rollback failure'
$multiDigest = (Get-FileHash -LiteralPath $multiLock).Hash
$firstUndo = Join-Path $multiRoot $pair[1]
$lastUndo = Join-Path $multiRoot $pair[0]
[IO.File]::WriteAllText($firstUndo,'new',$utf8)
$refused = $false
try { $null = Invoke-DfCiProject -ProjectRoot $multiRoot -RecoverDigest $multiDigest }
catch { $refused = $_.Exception.Message -eq 'CI_RECOVERY_REQUIRED:scripts/local-ci.sh' }
Assert-That ($refused -and [IO.File]::ReadAllText($firstUndo) -ceq 'old' -and
    [IO.File]::ReadAllText($lastUndo) -ceq 'held' -and (Get-FileHash -LiteralPath $multiLock).Hash -ceq $multiDigest) 'T-470 partial recovery retains the journal'
$restoredTime = [IO.File]::GetLastWriteTimeUtc($firstUndo)
[IO.File]::WriteAllText($lastUndo,'new',$utf8)
$done = Invoke-DfCiProject -ProjectRoot $multiRoot -RecoverDigest $multiDigest
Assert-That ($done.status -ceq 'recovered' -and $done.recoveredCount -eq 2 -and
    [IO.File]::ReadAllText($lastUndo) -ceq 'old' -and [IO.File]::GetLastWriteTimeUtc($firstUndo) -eq $restoredTime -and
    @(Get-ChildItem -LiteralPath $multiRoot -Recurse -File -Force).Count -eq 2) 'T-470 retry completes only outstanding work'

# A lock must block even an otherwise unchanged apply, without consuming a foreign lock.
$ciLock = Join-Path $ciSample '.df-ci-install.lock'
[IO.File]::WriteAllText($ciLock,'foreign',$utf8)
$lockedPreview = Invoke-DfCiProject -ProjectRoot $ciSample
$refused = $false
try { $null = Invoke-DfCiProject -ProjectRoot $ciSample -ApplyDigest $lockedPreview.digest }
catch { $refused = $_.Exception.Message -like 'CI_RECOVERY_REQUIRED*' }
Assert-That ($refused -and $lockedPreview.issues.Contains('RECOVERY_REQUIRED') -and
    [IO.File]::ReadAllText($ciLock) -ceq 'foreign') 'T-470 pending recovery blocks even no-op apply'
$foreignHash = (Get-FileHash -LiteralPath $ciLock).Hash
$refused = $false
try { $null = Invoke-DfCiProject -ProjectRoot $ciSample -RecoverDigest $foreignHash }
catch { $refused = $_.Exception.Message -like 'CI_RECOVERY_INVALID*' }
Assert-That ($refused -and [IO.File]::ReadAllText($ciLock) -ceq 'foreign') 'T-470 foreign lock remains intact'
[IO.File]::Delete($ciLock)

$releasePreview = Invoke-DfCiProject -ProjectRoot $ciSample -CiMode release
$probeScript = Join-Path $ciSample 'scripts/local-ci.sh'
$cleanScript = [IO.File]::ReadAllBytes($probeScript)
try {
    foreach ($hidden in 0x00ad,0) {
        [IO.File]::WriteAllText($probeScript, $utf8.GetString($cleanScript).Insert(8,[char]$hidden),$utf8)
        $originalHash = (Get-FileHash -LiteralPath $probeScript).Hash
        $probe = Invoke-DfCiProject -ProjectRoot $ciSample -CiMode release
        $denied = $false
        try { $null = Invoke-DfCiProject -ProjectRoot $ciSample -CiMode release -ApplyDigest $probe.digest }
        catch { $denied = $_.Exception.Message -eq 'CI_LOCAL_CHANGES' }
        Assert-That ($denied -and (Get-FileHash -LiteralPath $probeScript).Hash -ceq $originalHash) "P2: ordinal comparison preserves invisible character $hidden"
    }
} finally { [IO.File]::WriteAllBytes($probeScript,$cleanScript) }
$v1 = Invoke-DfCiProject -ProjectRoot $ciSample -ToolVersions @{git='2.44'}
$v2 = Invoke-DfCiProject -ProjectRoot $ciSample -ToolVersions @{git='2.45'}
Assert-That ($v1.digest -cne $v2.digest) 'P2: compatible tool change invalidates preview'
$manifest = Join-Path $ciSample 'compose.data.yaml'
[IO.File]::WriteAllText($manifest,'services: {} # modified',$utf8)
try {
    $modified = Invoke-DfCiProject -ProjectRoot $ciSample -CiMode release
    Assert-That ($modified.digest -cne $releasePreview.digest) 'P2: changed input invalidates preview'
} finally { [IO.File]::WriteAllText($manifest,'services: {}',$utf8) }
$upgrade = Invoke-DfCiProject -ProjectRoot $ciSample -CiMode release -ApplyDigest $releasePreview.digest
Assert-That ($upgrade.status -eq 'applied-recheck' -and (Invoke-DfCiProject -ProjectRoot $ciSample).mode -eq 'release') 'P2: exact previous rendering upgrades safely'
$scriptFile = Join-Path $ciSample 'scripts/local-ci.sh'
[IO.File]::AppendAllText($scriptFile, "# manual`n",$utf8)
$stale = $false
try { Invoke-DfCiProject -ProjectRoot $ciSample -ApplyDigest $next.digest } catch { $stale = $_.Exception.Message -eq 'CI_STALE_PREVIEW' }
$manual = Invoke-DfCiProject -ProjectRoot $ciSample
$conflict = $false
try { Invoke-DfCiProject -ProjectRoot $ciSample -ApplyDigest $manual.digest } catch { $conflict = $_.Exception.Message -eq 'CI_LOCAL_CHANGES' }
Assert-That ($stale -and $conflict -and [IO.File]::ReadAllText($scriptFile).Contains('# manual')) 'P2: stale preview and manual edit protected'
$mixed = Invoke-DfCiProject -ProjectRoot $projDir -ToolVersions @{node='19.0.0'}
Assert-That ($mixed.profiles.Count -eq 9 -and $mixed.tools.node -eq 'incompatible' -and
    @($mixed.changes | Where-Object {$_.action -ne 'same'}).Count -eq 0) 'P2: mixed profile parity and incompatible runtime'
$tree = Join-Path $projDir '.github/workflows/ci.yml'
$initial = [IO.File]::ReadAllText($tree)
try {
    foreach ($drift in @($initial.Replace('jdx/mise-action','untrusted/other'),$initial.Replace('go vet ./...','true'),($initial+"env: {}`n"))) {
        [IO.File]::WriteAllText($tree,$drift,$utf8)
        $mismatch = Invoke-DfCiProject -ProjectRoot $projDir
        Assert-That ($mismatch.issues.Contains('DRIFT:.github/workflows/ci.yml')) 'P2: workflow setup, command or environment drift blocked'
    }
} finally { [IO.File]::WriteAllText($tree,$initial,$utf8) }
$badVersion = $false
try {
    & (Get-Module ProjectFactory) {
        $profiles = @(
            @{id='one';miseTools=@{node='20'};ciCommands=@('true')},
            @{id='two';miseTools=@{node='22'};ciCommands=@('true')}
        )
        New-FactoryCiBundle qa-test $profiles bootstrap
    }
} catch { $badVersion = $_.Exception.Message -eq 'CI_TOOL_CONFLICT:node' }
Assert-That $badVersion 'P2: reject conflicting tool pins before writing'

$partial = Join-Path $fixtureRoot 'ci-rollback'
[void][IO.Directory]::CreateDirectory($partial)
$existing = Join-Path $partial 'second'
[IO.File]::WriteAllText($existing,'foreign',$utf8)
$blocked = $false
try {
    & (Get-Module ProjectFactory) {
        param($Target)
        Install-FactoryCiFiles $Target @(
            @{path='first';action='create';after=(Get-FactoryCiHash 'new')},
            @{path='second';action='create';after=(Get-FactoryCiHash 'new')}
        ) @{first='new';second='new'}
    } $partial
} catch { $blocked = $true }
Assert-That ($blocked -and [IO.File]::ReadAllText($existing) -ceq 'foreign' -and
    @(Get-ChildItem $partial -Force).Count -eq 1) 'P2: partial publication rolls back without replacing a concurrent writer'
$cmd = Join-Path $repoRoot 'scripts/project-ci.ps1'
$cliReport = & (Get-Process -Id $PID).Path -NoProfile -File $cmd -ProjectRoot $ciSample -Profiles db-stack | ConvertFrom-Json
Assert-That ($LASTEXITCODE -eq 0 -and $cliReport.status -eq 'preview' -and !$cliReport.ready) 'P2: CLI reports local drift as JSON without mutation'

# T-578: adaptive CI templates (cloud-lean and hybrid-private) with GIT_* scrubbing and private guard
$t578Profile = @(@{id='ts-web';miseTools=@{node='24'};ciCommands=@('echo ok')})
$leanBundle = & (Get-Module ProjectFactory) { param($p) New-FactoryCiBundle -Name 'lean-demo' -Selected $p -CiMode bootstrap -RunnerMode 'cloud-lean' } $t578Profile
Assert-That ($leanBundle.plan.runnerMode -ceq 'cloud-lean' -and
    $leanBundle.files['.github/workflows/ci.yml'].Contains('ready_for_review') -and
    $leanBundle.files['.github/workflows/ci.yml'].Contains('GITHUB_STEP_SUMMARY') -and
    $leanBundle.files['.github/workflows/ci.yml'].Contains('runs-on: ubuntu-latest') -and
    $leanBundle.files['scripts/local-ci.sh'].Contains('unset GIT_DIR GIT_WORK_TREE') -and
    $leanBundle.files['.githooks/pre-push'].Contains('unset GIT_DIR GIT_WORK_TREE') -and
    !$leanBundle.files.Contains('scripts/runner-on-demand.ps1')) 'T-578: cloud-lean bundle emits draft-skip, 0MB summary, and GIT_* scrub without self-hosted runner'

$hybridBundle = & (Get-Module ProjectFactory) { param($p) New-FactoryCiBundle -Name 'priv-demo' -Selected $p -CiMode bootstrap -RunnerMode 'hybrid-private' -RunnerLabel 'priv-demo-win' } $t578Profile
Assert-That ($hybridBundle.plan.runnerMode -ceq 'hybrid-private' -and
    $hybridBundle.plan.runnerLabel -ceq 'priv-demo-win' -and
    $hybridBundle.files['.github/workflows/ci.yml'].Contains('priv-demo-win') -and
    $hybridBundle.files['.github/workflows/ci.yml'].Contains('github.event.repository.private == true') -and
    $hybridBundle.files['.github/workflows/ci.yml'].Contains('github.event.pull_request.head.repo.full_name == github.repository') -and
    $hybridBundle.files['.github/workflows/ci.yml'].Contains('vars.CI_RUNNER_MODE') -and
    $hybridBundle.files['.github/workflows/ci.yml'].Contains('GITHUB_STEP_SUMMARY') -and
    $hybridBundle.files['.github/workflows/ci.yml'].Contains('shell: pwsh') -and
    $hybridBundle.files['.githooks/pre-push'].Contains('unset GIT_DIR GIT_WORK_TREE') -and
    $hybridBundle.files['.githooks/pre-push'].Contains('"$local_sha" != "$head_sha"') -and
    $hybridBundle.files['scripts/runner-on-demand.ps1'].Contains('PUBLIC_REPO_SELF_HOSTED_FORBIDDEN') -and
    $hybridBundle.files['scripts/runner-on-demand.ps1'].Contains('RUNNER_REPO_MISMATCH') -and
    $hybridBundle.files['scripts/runner-on-demand.ps1'].Contains('RUNNER_DRAIN_TIMEOUT') -and
    $hybridBundle.files['scripts/runner-on-demand.ps1'].Contains("Join-Path `$env:SystemDrive 'actions-runner/priv-demo'") -and
    $hybridBundle.files['scripts/runner-on-demand.ps1'].Contains('REPO_VISIBILITY_UNVERIFIED')) 'T-578: hybrid-private bundle emits self-hosted runner with hard private guard and cloud fallback'

$genParseErrs = $null
[System.Management.Automation.Language.Parser]::ParseInput($hybridBundle.files['scripts/runner-on-demand.ps1'], [ref]$null, [ref]$genParseErrs) | Out-Null
Assert-That ($genParseErrs.Count -eq 0) 'T-578: rendered runner-on-demand.ps1 parses cleanly in PowerShell 7'

$badLabel = $false
try {
    & (Get-Module ProjectFactory) { param($p) New-FactoryCiBundle -Name 'priv-demo' -Selected $p -CiMode bootstrap -RunnerMode 'hybrid-private' -RunnerLabel 'BAD_LABEL!' } $t578Profile
} catch { $badLabel = $_.Exception.Message -ceq 'CI_INVALID_RUNNER_LABEL' }
Assert-That $badLabel 'T-578: invalid runner label rejected before writing'

$hybridRoot = Join-Path $fixtureRoot 'ci-hybrid-private'
[void][IO.Directory]::CreateDirectory($hybridRoot)
[IO.File]::WriteAllText((Join-Path $hybridRoot 'compose.data.yaml'), "services: {}", $utf8)
$hpPreview = Invoke-DfCiProject -ProjectRoot $hybridRoot -Profiles db-stack -RunnerMode hybrid-private -RunnerLabel 'db-priv-win'
$hpApplied = Invoke-DfCiProject -ProjectRoot $hybridRoot -Profiles db-stack -RunnerMode hybrid-private -RunnerLabel 'db-priv-win' -ApplyDigest $hpPreview.digest
$hpAgainPreview = Invoke-DfCiProject -ProjectRoot $hybridRoot
$hpAgain = Invoke-DfCiProject -ProjectRoot $hybridRoot -ApplyDigest $hpAgainPreview.digest
Assert-That ($hpApplied.status -eq 'applied-recheck' -and $hpAgain.status -eq 'unchanged' -and
    (Test-Path -LiteralPath (Join-Path $hybridRoot '.githooks/pre-push')) -and
    (Test-Path -LiteralPath (Join-Path $hybridRoot 'scripts/runner-on-demand.ps1')) -and
    !(Test-Path -LiteralPath (Join-Path $hybridRoot '.github/workflows/ci.yml'))) 'T-578: hybrid-private adoption is idempotent and respects IncludeWorkflow opt-in'
