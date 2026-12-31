#Requires -Version 7.6
[CmdletBinding()]
param(
    [string]$RegistryPath,
    [string]$RepoRoot,
    [string]$AsOfUtc,
    [switch]$AllowTestClock,
    [switch]$SkipGitCommitDriftCheck,
    [switch]$Json
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot 'lib/GitIdentity.psm1') -Force

if ([string]::IsNullOrWhiteSpace($RepoRoot)) {
    $RepoRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
} else {
    $RepoRoot = (Resolve-Path -LiteralPath $RepoRoot).Path
}
if ([string]::IsNullOrWhiteSpace($RegistryPath)) {
    $RegistryPath = Join-Path $RepoRoot 'config/audit-registry.json'
}
if (-not (Test-Path -LiteralPath $RegistryPath -PathType Leaf)) {
    throw "AUDIT_REGISTRY_MISSING: $RegistryPath"
}

$nowUtc = if ([string]::IsNullOrWhiteSpace($AsOfUtc)) {
    [DateTimeOffset]::UtcNow
} else {
    if (-not $AllowTestClock) {
        throw 'AS_OF_UTC_REQUIRES_TEST_CLOCK'
    }
    [DateTimeOffset]::Parse($AsOfUtc, [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::AssumeUniversal)
}

$utf8Strict = [Text.UTF8Encoding]::new($false, $true)
$reg = [IO.File]::ReadAllText($RegistryPath, $utf8Strict) | ConvertFrom-Json -Depth 20
$errors = [Collections.Generic.List[string]]::new()
$warnings = [Collections.Generic.List[string]]::new()

if ($null -eq $reg.schemaVersion -or [int]$reg.schemaVersion -ne 1) {
    $errors.Add('INVALID_SCHEMA_VERSION: expected schemaVersion = 1')
}

# 0b. Registry freshness guard (fail if updatedAtUtc missing/invalid; warn if >30 days stale)
if ([string]::IsNullOrWhiteSpace([string]$reg.updatedAtUtc)) {
    $errors.Add('MISSING_UPDATED_AT_UTC')
} else {
    $parsedUpdated = [DateTimeOffset]::MinValue
    if (-not [DateTimeOffset]::TryParse([string]$reg.updatedAtUtc, [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::AssumeUniversal, [ref]$parsedUpdated)) {
        $errors.Add("INVALID_UPDATED_AT_UTC: '$($reg.updatedAtUtc)'")
    } elseif (($nowUtc - $parsedUpdated).TotalDays -gt 30) {
        $warnings.Add("AUDIT_REGISTRY_STALE: updatedAtUtc=$($parsedUpdated.ToString('o')) (>30d)")
    }
}

# 1. Taxonomy check (10..20 classes)
$taxIds = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
$taxonomy = @($reg.taxonomy)
if ($taxonomy.Count -lt 10 -or $taxonomy.Count -gt 20) {
    $errors.Add("INVALID_TAXONOMY_SIZE: expected 10..20 classes, got $($taxonomy.Count)")
}
foreach ($t in $taxonomy) {
    $id = [string]$t.id
    if ([string]::IsNullOrWhiteSpace($id) -or $id -notmatch '^CLS-[A-Z0-9-]+$') {
        $errors.Add("INVALID_CLASS_ID: '$id'")
    } elseif (-not $taxIds.Add($id)) {
        $errors.Add("DUPLICATE_CLASS_ID: '$id'")
    }
}

# 2. Defects uniqueness, references, enum checks
$defectIds = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
$validSourceTypes = [Collections.Generic.HashSet[string]]::new([string[]]@('defect','task','enhancement'), [StringComparer]::Ordinal)
$validSeverities = [Collections.Generic.HashSet[string]]::new([string[]]@('P0','P1','P2','P3'), [StringComparer]::Ordinal)
$validOrigins = [Collections.Generic.HashSet[string]]::new([string[]]@('legacy','new'), [StringComparer]::Ordinal)
$validProofs = [Collections.Generic.HashSet[string]]::new([string[]]@('parent-commit','fixture','none'), [StringComparer]::Ordinal)

$defects = @($reg.defects)
if ($defects.Count -eq 0) {
    $errors.Add('EMPTY_DEFECTS_LIST')
}
foreach ($d in $defects) {
    $did = [string]$d.defectId
    if ([string]::IsNullOrWhiteSpace($did)) {
        $errors.Add('DEFECT_MISSING_ID')
        continue
    }
    if (-not $defectIds.Add($did)) {
        $errors.Add("DUPLICATE_DEFECT_ID: '$did'")
    }
    if (-not $validSourceTypes.Contains([string]$d.sourceType)) {
        $errors.Add("INVALID_SOURCE_TYPE: '$did' -> '$($d.sourceType)'")
    }
    if (-not $taxIds.Contains([string]$d.primaryClassId)) {
        $errors.Add("UNKNOWN_PRIMARY_CLASS: '$did' -> '$($d.primaryClassId)'")
    }
    if (-not $validSeverities.Contains([string]$d.severity)) {
        $errors.Add("INVALID_SEVERITY: '$did' -> '$($d.severity)'")
    }
    if (-not $validOrigins.Contains([string]$d.origin)) {
        $errors.Add("INVALID_ORIGIN: '$did' -> '$($d.origin)'")
    }
    $proof = [string]$d.regressionProof
    if (-not $validProofs.Contains($proof)) {
        $errors.Add("INVALID_REGRESSION_PROOF: '$did' -> '$proof'")
    }
    $hasTestId = ($null -ne $d.regressionTestId -and -not [string]::IsNullOrWhiteSpace([string]$d.regressionTestId))
    if (($proof -ceq 'fixture' -or $proof -ceq 'parent-commit') -and -not $hasTestId) {
        $errors.Add("MISSING_REQUIRED_TEST_FOR_PROOF: '$did' claims '$proof' without regressionTestId")
    }
    if ($hasTestId) {
        $relTest = ([string]$d.regressionTestId).Replace('\','/')
        if ($relTest.StartsWith('/') -or $relTest.Contains(':') -or $relTest -match '(^|/)\.\.?(/|$)' -or $relTest -notmatch '^(?:tests/|control-center/test/|orchestrator/test/|desktop/test/).+\.(?:ps1|mjs|js|ts)$') {
            $errors.Add("INVALID_TEST_PATH: '$did' -> '$relTest'")
        } else {
            $fullTest = Join-Path $RepoRoot $relTest
            if (-not (Test-Path -LiteralPath $fullTest -PathType Leaf)) {
                $errors.Add("MISSING_REGRESSION_TEST: '$did' -> '$relTest'")
            } else {
                $item = Get-Item -LiteralPath $fullTest -Force
                if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) {
                    $errors.Add("REPARSE_POINT_TEST_PATH: '$did' -> '$relTest'")
                }
            }
        }
    }
}

# 3. RiskMap Tier 1 strict allowlist safety check (exact safe allowlist + broad-glob ban)
$safeTier1Exact = [Collections.Generic.HashSet[string]]::new(
    [string[]]@('docs/**', '**/*.md', 'control-center/src/ui/styles.css'),
    [StringComparer]::OrdinalIgnoreCase
)
$tier1 = @($reg.riskMap.tier1Allowlist)
if ($tier1.Count -eq 0) {
    $errors.Add('EMPTY_TIER1_ALLOWLIST')
}
foreach ($pat in $tier1) {
    $p = [string]$pat
    if (-not $safeTier1Exact.Contains($p)) {
        $errors.Add("UNSAFE_TIER1_PATTERN: '$p' is not in the approved Tier-1 allowlist")
    }
}

# 4. Exceptions ratchetCap and expiry with 7-day warning window
$exceptions = @($reg.exceptions)
$ratchetCap = [int]$reg.exceptionsRatchetCap
if ($exceptions.Count -gt $ratchetCap) {
    $errors.Add("EXCEPTIONS_RATCHET_EXCEEDED: count=$($exceptions.Count) > cap=$ratchetCap")
}
$excIds = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
foreach ($e in $exceptions) {
    $eid = [string]$e.id
    if ([string]::IsNullOrWhiteSpace($eid) -or -not $excIds.Add($eid)) {
        $errors.Add("INVALID_OR_DUP_EXCEPTION_ID: '$eid'")
    }
    foreach ($reqField in @('rule','file','reason','owner','expiresAt')) {
        if ([string]::IsNullOrWhiteSpace([string]$e.$reqField)) {
            $errors.Add("EXCEPTION_MISSING_FIELD: '$eid'.'$reqField'")
        }
    }
    if (-not [string]::IsNullOrWhiteSpace([string]$e.expiresAt)) {
        $exp = [DateTimeOffset]::MinValue
        if (-not [DateTimeOffset]::TryParse([string]$e.expiresAt, [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::AssumeUniversal, [ref]$exp)) {
            $errors.Add("EXCEPTION_INVALID_EXPIRY: '$eid' -> '$($e.expiresAt)'")
        } elseif ($exp -lt $nowUtc) {
            $errors.Add("EXCEPTION_EXPIRED: '$eid' expired at $($exp.ToString('o'))")
        } elseif (($exp - $nowUtc).TotalDays -le 7) {
            $warnings.Add("EXCEPTION_EXPIRING_SOON: '$eid' expires at $($exp.ToString('o'))")
        }
    }
}

# 4b. Preflight drift guard: verify mergeGroupTriggerPresentInMain matches actual workflow (fail-closed)
$qgWfPath = Join-Path $RepoRoot '.github/workflows/quality-gate.yml'
$preflightProp = $reg.PSObject.Properties['preflight']
if ($null -eq $preflightProp -or $preflightProp.Value -isnot [pscustomobject]) {
    $errors.Add('PREFLIGHT_MISSING_OR_INVALID')
} else {
    $preflight = $preflightProp.Value
    if (-not (Test-Path -LiteralPath $qgWfPath -PathType Leaf)) {
        $errors.Add('PREFLIGHT_WORKFLOW_MISSING: .github/workflows/quality-gate.yml')
    } else {
        $qgText = [IO.File]::ReadAllText($qgWfPath, $utf8Strict)
        $actualMergeGroup = [bool]($qgText -match '(?m)^  merge_group:\s*$|^on:\s*\[[^\]]*\bmerge_group\b')
        $claimedProp = $preflight.PSObject.Properties['mergeGroupTriggerPresentInMain']
        if ($null -ne $claimedProp) {
            if ($null -eq $claimedProp.Value) {
                $errors.Add('PREFLIGHT_MERGE_GROUP_INVALID_TYPE: expected JSON boolean, got null')
            } elseif ($claimedProp.Value -isnot [bool]) {
                $errors.Add("PREFLIGHT_MERGE_GROUP_INVALID_TYPE: expected JSON boolean, got $($claimedProp.Value.GetType().Name)")
            } elseif ([bool]$claimedProp.Value -ne $actualMergeGroup) {
                $errors.Add("PREFLIGHT_MERGE_GROUP_DRIFT: registry=$($claimedProp.Value) actual=$actualMergeGroup")
            }
        }
    }
    $recordedCommitsProp = $preflight.PSObject.Properties['repoCommits']
    if ($null -eq $recordedCommitsProp -or $null -eq $recordedCommitsProp.Value) {
        $errors.Add('PREFLIGHT_REPO_COMMITS_REQUIRED')
    } elseif ($recordedCommitsProp.Value -isnot [int] -and $recordedCommitsProp.Value -isnot [long]) {
        $errors.Add("PREFLIGHT_REPO_COMMITS_INVALID_TYPE: expected JSON integer, got $($recordedCommitsProp.Value.GetType().Name)")
    } elseif ([long]$recordedCommitsProp.Value -lt 0) {
        $errors.Add('PREFLIGHT_REPO_COMMITS_INVALID_VALUE: expected a non-negative JSON integer')
    } elseif (-not $SkipGitCommitDriftCheck) {
        $gitExe = Get-Command git -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($null -eq $gitExe) {
            $errors.Add('PREFLIGHT_REPO_COMMITS_GIT_UNAVAILABLE')
        } else {
            $shallowResult = $null
            try { $shallowResult = Invoke-CleanGit -RepositoryRoot $RepoRoot -Arguments @('rev-parse', '--is-shallow-repository') }
            catch { }
            $shallowOut = if ($null -ne $shallowResult) { ([string]$shallowResult.StdOut).Trim() } else { '' }
            if ($null -eq $shallowResult -or $shallowResult.ExitCode -ne 0 -or $shallowOut -notin @('true', 'false')) {
                $errors.Add('PREFLIGHT_REPO_COMMITS_SHALLOW_CHECK_FAILED')
            } elseif ($shallowOut -ceq 'false') {
                $countResult = $null
                try { $countResult = Invoke-CleanGit -RepositoryRoot $RepoRoot -Arguments @('rev-list', '--count', 'HEAD') }
                catch { }
                $actualCommitsRaw = if ($null -ne $countResult) { ([string]$countResult.StdOut).Trim() } else { '' }
                $actualCommits = 0L
                if ($null -eq $countResult -or $countResult.ExitCode -ne 0 -or -not [long]::TryParse($actualCommitsRaw, [ref]$actualCommits) -or $actualCommits -lt 0) {
                    $errors.Add('PREFLIGHT_REPO_COMMITS_COUNT_FAILED')
                } else {
                    $recordedCommits = [long]$recordedCommitsProp.Value
                    $commitDrift = [Math]::Abs($actualCommits - $recordedCommits)
                    if ($commitDrift -gt 40) {
                        $errors.Add("PREFLIGHT_REPO_COMMITS_DRIFT: registry=$recordedCommits actual=$actualCommits drift=$commitDrift (>40)")
                    }
                }
            }
        }
    }
}

# 5. Summary payload
$classCounts = [ordered]@{}
foreach ($d in $defects) {
    $cid = [string]$d.primaryClassId
    if ($taxIds.Contains($cid)) {
        $classCounts[$cid] = if ($classCounts.Contains($cid)) { [int]$classCounts[$cid] + 1 } else { 1 }
    }
}

$status = if ($errors.Count -eq 0) { 'pass' } else { 'fail' }
$result = [ordered]@{
    status = $status
    schemaVersion = [int]$reg.schemaVersion
    taxonomyCount = $taxonomy.Count
    defectsCount = $defects.Count
    exceptionsCount = $exceptions.Count
    exceptionsRatchetCap = $ratchetCap
    errorCount = $errors.Count
    warningCount = $warnings.Count
    errors = @($errors)
    warnings = @($warnings)
    classCounts = $classCounts
}

if ($Json) {
    $result | ConvertTo-Json -Depth 10
} elseif ($errors.Count -gt 0) {
    throw ('AUDIT_REGISTRY_INVALID: ' + ($errors -join '; '))
} else {
    Write-Output ("AUDIT-REGISTRY=PASS (classes={0}; defects={1}; exceptions={2}/{3}; warnings={4})" -f $taxonomy.Count, $defects.Count, $exceptions.Count, $ratchetCap, $warnings.Count)
}
if ($errors.Count -gt 0 -and $Json) {
    exit 1
}
