#Requires -Version 7.6
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

. (Join-Path $PSScriptRoot 'git-fixture-temp.ps1')
$repoRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$verifier = Join-Path $repoRoot 'scripts/verify-audit-registry.ps1'
$utf8 = [Text.UTF8Encoding]::new($false, $true)
Import-Module (Join-Path $repoRoot 'scripts/lib/GitIdentity.psm1') -Force

function Assert-That([bool]$Condition, [string]$Name) {
    if (-not $Condition) { throw "FAIL: $Name" }
    Write-Host "PASS: $Name"
}

# 1. Live config/audit-registry.json passes validation
$liveRaw = @(& $verifier -RepoRoot $repoRoot -Json)
$liveObj = ($liveRaw -join "`n") | ConvertFrom-Json -Depth 10
Assert-That (
    $liveObj.status -ceq 'pass' -and
    [int]$liveObj.taxonomyCount -ge 10 -and
    [int]$liveObj.taxonomyCount -le 20 -and
    [int]$liveObj.defectsCount -ge 30 -and
    [int]$liveObj.errorCount -eq 0
) "Live audit-registry.json passes ($($liveObj.taxonomyCount) classes, $($liveObj.defectsCount) defects)"

$originalGitDir = [Environment]::GetEnvironmentVariable('GIT_DIR', 'Process')
try {
    [Environment]::SetEnvironmentVariable('GIT_DIR', $repoRoot, 'Process')
    $isolatedRaw = @(& $verifier -RepoRoot $repoRoot -Json)
    $isolatedObj = ($isolatedRaw -join "`n") | ConvertFrom-Json -Depth 10
    Assert-That ($isolatedObj.status -ceq 'pass' -and [int]$isolatedObj.errorCount -eq 0) 'Standalone verifier ignores inherited GIT_DIR redirection'
} finally {
    [Environment]::SetEnvironmentVariable('GIT_DIR', $originalGitDir, 'Process')
}

# 2. CODEOWNERS protects critical guard/CI/registry/auth files
$codeowners = [IO.File]::ReadAllText((Join-Path $repoRoot '.github/CODEOWNERS'), $utf8)
Assert-That (
    $codeowners.Contains('/config/audit-registry.json') -and
    $codeowners.Contains('/.github/workflows/**') -and
    $codeowners.Contains('/scripts/quality-gate.ps1') -and
    $codeowners.Contains('/control-center/src/modules/registry.mjs') -and
    $codeowners.Contains('/control-center/src/core/kernel-primitives.mjs') -and
    $codeowners.Contains('/control-center/src/core/platform-adapters.mjs') -and
    $codeowners.Contains('/.gitattributes')
) 'CODEOWNERS protects guard, CI, registry, auth, v2.1 core and .gitattributes paths'

# 3. Negative expected-failure fixtures
$tmp = Join-Path ([IO.Path]::GetTempPath()) ('df-audit-reg-chk-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
New-GitFixtureTempDirectory $tmp
try {
    $base = [IO.File]::ReadAllText((Join-Path $repoRoot 'config/audit-registry.json'), $utf8) | ConvertFrom-Json -Depth 20
    function Test-Mutated([string]$Name, [scriptblock]$Mutate, [string]$ExpectedCode, [string]$AsOf = '') {
        $clone = ($base | ConvertTo-Json -Depth 20) | ConvertFrom-Json -Depth 20
        & $Mutate $clone
        $p = Join-Path $tmp ($Name + '.json')
        [IO.File]::WriteAllText($p, ($clone | ConvertTo-Json -Depth 20), $utf8)
        $err = ''
        try {
            if ($AsOf) { $null = & $verifier -RepoRoot $repoRoot -RegistryPath $p -AsOfUtc $AsOf -AllowTestClock }
            else { $null = & $verifier -RepoRoot $repoRoot -RegistryPath $p }
        } catch { $err = [string]$_.Exception.Message }
        Assert-That ($err.Contains($ExpectedCode)) "Rejects $Name ($ExpectedCode)"
    }

    Test-Mutated 'dup-defect-id' { param($r) $r.defects[1].defectId = $r.defects[0].defectId } 'DUPLICATE_DEFECT_ID'
    Test-Mutated 'bad-class-id' { param($r) $r.defects[0].primaryClassId = 'CLS-NONEXISTENT' } 'UNKNOWN_PRIMARY_CLASS'
    Test-Mutated 'unsafe-tier1' { param($r) $r.riskMap.tier1Allowlist = @($r.riskMap.tier1Allowlist) + '.gitattributes' } 'UNSAFE_TIER1_PATTERN'
    Test-Mutated 'glob-tier1-bypass' { param($r) $r.riskMap.tier1Allowlist = @($r.riskMap.tier1Allowlist) + '**/*.ps1' } 'UNSAFE_TIER1_PATTERN'
    Test-Mutated 'proof-without-test' { param($r) $r.defects[0].regressionProof = 'fixture'; $r.defects[0].regressionTestId = $null } 'MISSING_REQUIRED_TEST_FOR_PROOF'
    Test-Mutated 'fake-test-readme' { param($r) $r.defects[0].regressionProof = 'fixture'; $r.defects[0].regressionTestId = 'README.md' } 'INVALID_TEST_PATH'
    Test-Mutated 'preflight-missing' { param($r) $r.PSObject.Properties.Remove('preflight') } 'PREFLIGHT_MISSING_OR_INVALID'
    Test-Mutated 'merge-group-drift' { param($r) $r.preflight.mergeGroupTriggerPresentInMain = $false } 'PREFLIGHT_MERGE_GROUP_DRIFT'
    Test-Mutated 'repo-commits-missing' { param($r) $r.preflight.PSObject.Properties.Remove('repoCommits') } 'PREFLIGHT_REPO_COMMITS_REQUIRED'
    Test-Mutated 'repo-commits-null' { param($r) $r.preflight.repoCommits = $null } 'PREFLIGHT_REPO_COMMITS_REQUIRED'
    Test-Mutated 'repo-commits-string' { param($r) $r.preflight.repoCommits = '490' } 'PREFLIGHT_REPO_COMMITS_INVALID_TYPE'
    Test-Mutated 'repo-commits-negative' { param($r) $r.preflight.repoCommits = -1 } 'PREFLIGHT_REPO_COMMITS_INVALID_VALUE'
    $shallowResult = Invoke-CleanGit -RepositoryRoot $repoRoot -Arguments @('rev-parse', '--is-shallow-repository')
    $isShallow = ([string]$shallowResult.StdOut).Trim()
    if ($shallowResult.ExitCode -ne 0) { throw 'Could not determine whether the audit-registry test checkout is shallow' }
    if ($isShallow -ceq 'true') {
        Write-Host 'SKIP: repo-commits drift is intentionally not evaluated in a shallow checkout'
    } else {
        Test-Mutated 'repo-commits-drift' { param($r) $r.preflight.repoCommits = 10 } 'PREFLIGHT_REPO_COMMITS_DRIFT'
    }
    Test-Mutated 'ratchet-exceeded' {
        param($r)
        $r.exceptionsRatchetCap = 0
        $r.exceptions = @([pscustomobject]@{ id='EX-1'; rule='G-05'; file='x.js'; reason='temp'; owner='lead'; expiresAt='2030-01-01T00:00:00Z' })
    } 'EXCEPTIONS_RATCHET_EXCEEDED'
    Test-Mutated 'expired-exception' {
        param($r)
        $r.exceptionsRatchetCap = 1
        $r.exceptions = @([pscustomobject]@{ id='EX-2'; rule='G-05'; file='x.js'; reason='temp'; owner='lead'; expiresAt='2025-01-01T00:00:00Z' })
    } 'EXCEPTION_EXPIRED' '2026-12-22T00:00:00Z'

    # 4. 7-day expiring-soon warning (does NOT fail, emits warning)
    $warnClone = ($base | ConvertTo-Json -Depth 20) | ConvertFrom-Json -Depth 20
    $warnClone.exceptionsRatchetCap = 1
    $warnClone.exceptions = @([pscustomobject]@{ id='EX-3'; rule='G-05'; file='x.js'; reason='temp'; owner='lead'; expiresAt='2026-12-26T00:00:00Z' })
    $warnPath = Join-Path $tmp 'expiring-soon.json'
    [IO.File]::WriteAllText($warnPath, ($warnClone | ConvertTo-Json -Depth 20), $utf8)
    $warnRes = ((& $verifier -RepoRoot $repoRoot -RegistryPath $warnPath -AsOfUtc '2026-12-26T00:00:00Z' -AllowTestClock -Json) -join "`n") | ConvertFrom-Json -Depth 10
    Assert-That ($warnRes.status -ceq 'pass' -and [int]$warnRes.warningCount -eq 1 -and $warnRes.warnings[0].Contains('EXCEPTION_EXPIRING_SOON')) 'Emits EXCEPTION_EXPIRING_SOON within 7-day warning window'
} finally {
    Remove-GitFixtureTempDirectory $tmp
}
