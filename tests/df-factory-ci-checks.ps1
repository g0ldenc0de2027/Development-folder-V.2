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
