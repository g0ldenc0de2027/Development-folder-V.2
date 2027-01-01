#Requires -Version 7.6
[CmdletBinding()]
param(
    [string]$RepoRoot,
    [string[]]$TargetPaths = @(),
    [string]$TargetListFile,
    [switch]$ScanRepoDefaults,
    [switch]$IncludeStyleRules,
    [ValidateSet('Shadow','Block')][string]$Mode = 'Block',
    [switch]$SelfTest,
    [switch]$Json
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$utf8 = [Text.UTF8Encoding]::new($false, $true)

# G-05 forbidden patterns (never self-block docs/fixtures via allowlist!)
$G05Rules = @(
    @{ Id = 'G05-PASS-WITH-NO-TESTS'; Pattern = '(?i)--passWithNoTests'; Message = 'Masks empty test suites' },
    @{ Id = 'G05-OR-TRUE'; Pattern = '(?i)\|\|\s*(?:true|\$true|:)\b'; Message = 'Swallows command failure exit code' },
    @{ Id = 'G05-CONTINUE-ON-ERROR'; Pattern = '(?i)continue-on-error\s*:\s*(?:[''"]?true[''"]?|\$\{\{\s*true\s*\}\})'; Message = 'Silently ignores CI step failure' },
    @{ Id = 'G05-IF-FALSE'; Pattern = '(?im)^\s*if\s*:\s*(?:[''"]?false[''"]?|\$\{\{\s*false\s*\}\})\s*(?:#.*)?$'; Message = 'Disables CI job silently' },
    @{ Id = 'G05-SILENTLY-CONTINUE'; Pattern = '(?i)\$ErrorActionPreference\s*=\s*[''"]SilentlyContinue[''"]'; Message = 'Globally silences PowerShell errors' },
    @{ Id = 'G05-SET-PLUS-E'; Pattern = '(?m)^\s*set\s+\+e\b'; Message = 'Disables POSIX shell fail-fast mode' },
    @{ Id = 'G05-NO-VERIFY'; Pattern = '(?i)--no-verify\b'; Message = 'Bypasses git hooks' },
    @{ Id = 'G05-PR-TARGET'; Pattern = '\bpull_request_target\b'; Message = 'Dangerous privileged PR trigger' },
    @{ Id = 'G05-TLS-ENV-DISABLE'; Pattern = 'NODE_TLS_REJECT_UNAUTHORIZED\s*=\s*[''"]?0'; Message = 'Disables TLS verification globally' },
    @{ Id = 'G05-TLS-REJECT-FALSE'; Pattern = 'rejectUnauthorized\s*:\s*false'; Message = 'Disables TLS certificate check' },
    @{ Id = 'G05-CI-FALSE'; Pattern = '\bCI\s*=\s*false\b'; Message = 'Disables strict CI behavior' },
    @{ Id = 'G05-INLINE-ESLINT-DISABLE'; Pattern = 'eslint-disable'; Message = 'Inline linter disable bypass' },
    @{ Id = 'G05-INLINE-DEP-DISABLE'; Pattern = 'dep-cruiser-disable'; Message = 'Inline boundary disable bypass' },
    @{ Id = 'G05-PS-SUPPRESS'; Pattern = 'SuppressMessageAttribute'; Message = 'Inline PSScriptAnalyzer suppression' }
)

$AllowlistPrefixes = @(
    'docs/',
    'tests/',
    'tasks/'
)

$AllowlistExactFiles = @(
    'scripts/verify-anti-fake-green.ps1',
    'scripts/verify-layer-boundaries.mjs',
    'control-center/design-system/rules-slop.mjs'
)

# Reviewed inline C# compilation units (Add-Type -TypeDefinition) verified in security audits.
$ReviewedAddTypePaths = @(
    'scripts/lib/KbIndex.psm1',
    'scripts/scan-git-objects.ps1',
    'control-center/scripts/win-quick-capture.ps1',
    'orchestrator/src/runtime/win32/win32-job-runner.ps1',
    'orchestrator/src/runtime/win32/win32-appcontainer-runner.ps1'
)

function Test-AllowlistedPath([string]$RelPath) {
    $raw = $RelPath.Replace('\', '/')
    $parts = [Collections.Generic.List[string]]::new()
    foreach ($seg in ($raw -split '/')) {
        if ([string]::IsNullOrEmpty($seg) -or $seg -ceq '.') { continue }
        if ($seg -ceq '..') {
            if ($parts.Count -gt 0) { $parts.RemoveAt($parts.Count - 1) }
            continue
        }
        $parts.Add($seg)
    }
    $norm = ($parts -join '/')
    foreach ($exact in $AllowlistExactFiles) {
        if ($norm -ieq $exact) { return $true }
    }
    foreach ($prefix in $AllowlistPrefixes) {
        if ($norm.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)) {
            return $true
        }
    }
    return $false
}

function Invoke-G05ScanContent([string]$RelPath, [string]$Content) {
    $hits = [Collections.Generic.List[object]]::new()
    if (Test-AllowlistedPath $RelPath) { return @($hits) }
    foreach ($rule in $G05Rules) {
        if ([regex]::IsMatch($Content, $rule.Pattern)) {
            $hits.Add([pscustomobject]@{ ruleId = $rule.Id; file = $RelPath; message = $rule.Message })
        }
    }
    return @($hits)
}

function Invoke-G04PsAstScanContent([string]$RelPath, [string]$Content, [bool]$CheckStyle = $true) {
    $hits = [Collections.Generic.List[object]]::new()
    $tokens = $null
    $parseErrors = $null
    $ast = [System.Management.Automation.Language.Parser]::ParseInput($Content, [ref]$tokens, [ref]$parseErrors)
    if ($parseErrors -and $parseErrors.Count -gt 0) {
        $hits.Add([pscustomobject]@{ ruleId = 'G04-PARSE-ERROR'; file = $RelPath; message = $parseErrors[0].Message })
        return @($hits)
    }
    $normRel = $RelPath.Replace('\','/').TrimStart('/')
    $isReviewedAddType = @($ReviewedAddTypePaths | Where-Object { $_ -ieq $normRel }).Count -gt 0
    # Ban Invoke-Expression, unreviewed inline Add-Type compilation, & pwsh -EncodedCommand
    $cmds = $ast.FindAll({ param($n) $n -is [System.Management.Automation.Language.CommandAst] }, $true)
    foreach ($cmd in $cmds) {
        $name = $cmd.GetCommandName()
        $cmdExtent = $cmd.Extent.Text
        if ($name -ieq 'Invoke-Expression' -or $name -ieq 'iex') {
            $hits.Add([pscustomobject]@{ ruleId = 'G04-NO-IEX'; file = $RelPath; message = 'Invoke-Expression is forbidden' })
        } elseif ($null -eq $name -and $cmd.InvocationOperator -in @([System.Management.Automation.Language.TokenKind]::Ampersand, [System.Management.Automation.Language.TokenKind]::Dot)) {
            $collapsed = ($cmdExtent -replace '[''"`\+\s]+', '')
            if ($collapsed -match '(?i)Invoke-?Expression|\[scriptblock\]::Create') {
                $hits.Add([pscustomobject]@{ ruleId = 'G04-NO-IEX'; file = $RelPath; message = 'Indirect Invoke-Expression / scriptblock::Create is forbidden' })
            }
        }
        if ($name -ieq 'Add-Type' -and -not $isReviewedAddType) {
            # Safe form is strictly: Add-Type -AssemblyName <val> (no inline compilation, LiteralPath, positional, or splat).
            $elems = @($cmd.CommandElements | Select-Object -Skip 1)
            $isOnlyAssemblyLoad = ($elems.Count -ge 2) -and (($elems.Count % 2) -eq 0)
            if ($isOnlyAssemblyLoad) {
                for ($ei = 0; $ei -lt $elems.Count; $ei += 2) {
                    $pEl = $elems[$ei]
                    if (-not ($pEl -is [System.Management.Automation.Language.CommandParameterAst]) -or $pEl.ParameterName -cnotmatch '^(?i)AssemblyName$') {
                        $isOnlyAssemblyLoad = $false
                        break
                    }
                }
            }
            if (-not $isOnlyAssemblyLoad) {
                $hits.Add([pscustomobject]@{ ruleId = 'G04-NO-ADD-TYPE'; file = $RelPath; message = 'Inline Add-Type compilation requires explicit security review' })
            }
        }
        # Catch -EncodedCommand on pwsh/powershell directly, via Start-Process (incl. -FilePath $ps -ArgumentList '-enc'), or via variable invocation (& $ps)
        $isEncodedTarget = ($null -ne $name -and $name -match '(?i)(?:^|[\\/])(?:pwsh|powershell)(?:\.exe)?$')
        if (-not $isEncodedTarget -and $name -ieq 'Start-Process') {
            if ($cmdExtent -match '(?i)\b(?:pwsh|powershell)(?:\.exe)?\b' -or $cmdExtent -match '(?i)-ArgumentList\b.*-enc') {
                $isEncodedTarget = $true
            }
        }
        if (-not $isEncodedTarget -and $null -eq $name -and $cmd.InvocationOperator -eq [System.Management.Automation.Language.TokenKind]::Ampersand) {
            $isEncodedTarget = $true
        }
        if ($isEncodedTarget) {
            $encodedFound = $false
            foreach ($el in $cmd.CommandElements) {
                if ($el -is [System.Management.Automation.Language.CommandParameterAst] -and $el.ParameterName -match '^(?i)e(?:n(?:c(?:o(?:d(?:e(?:d(?:c(?:o(?:m(?:m(?:a(?:n(?:d)?)?)?)?)?)?)?)?)?)?)?)?)?$') {
                    $encodedFound = $true
                    break
                }
            }
            if (-not $encodedFound -and $cmd.Extent.Text -match '(?i)(?:^|[\s''"])-(?:enc|enco|encod|encode|encoded|encodedc|encodedco|encodedcom|encodedcomm|encodedcomma|encodedcomman|encodedcommand)(?:$|[\s''"=:])') {
                $encodedFound = $true
            }
            if ($encodedFound) {
                $hits.Add([pscustomobject]@{ ruleId = 'G04-NO-ENCODED-CMD'; file = $RelPath; message = '-EncodedCommand is forbidden' })
            }
        }
    }
    if ($CheckStyle) {
        # Flag [bool] parameters in param() blocks (prefer [switch] or [ValidateSet])
        $params = $ast.FindAll({ param($n) $n -is [System.Management.Automation.Language.ParameterAst] }, $true)
        foreach ($p in $params) {
            foreach ($attr in $p.Attributes) {
                if ($attr -is [System.Management.Automation.Language.TypeConstraintAst] -and $attr.TypeName.FullName -match '^(?i)(?:bool|System\.Boolean)$') {
                    $hits.Add([pscustomobject]@{ ruleId = 'G04-NO-BOOL-PARAM'; file = $RelPath; message = "Parameter '$($p.Name.VariablePath.UserPath)' uses [bool]; prefer [switch] or [ValidateSet]" })
                }
            }
        }
    }
    return @($hits)
}

if ($SelfTest) {
    $badJs = "const ok = true; // eslint-disable-next-line`nprocess.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';"
    $jsHits = @(Invoke-G05ScanContent 'src/app.mjs' $badJs)
    if ($jsHits.Count -lt 2) { throw "SELFTEST_FAIL: G-05 missed synthetic violations ($($jsHits.Count))" }
    $docHits = @(Invoke-G05ScanContent 'docs/guide.md' $badJs)
    if ($docHits.Count -ne 0) { throw 'SELFTEST_FAIL: G-05 self-blocked allowlisted docs/' }
    $travHits = @(Invoke-G05ScanContent 'tests/../scripts/bad.ps1' '--no-verify')
    if (@($travHits | Where-Object { $_.ruleId -eq 'G05-NO-VERIFY' }).Count -eq 0) {
        throw 'SELFTEST_FAIL: G-05 allowlist traversal bypass tests/../scripts/bad.ps1'
    }
    $silentHits = @(Invoke-G05ScanContent 'scripts/silent.ps1' "`$ErrorActionPreference = 'SilentlyContinue'")
    if (@($silentHits | Where-Object { $_.ruleId -eq 'G05-SILENTLY-CONTINUE' }).Count -eq 0) {
        throw 'SELFTEST_FAIL: G-05 missed G05-SILENTLY-CONTINUE'
    }
    $setPlusEHits = @(Invoke-G05ScanContent 'scripts/weak.sh' "set +e`necho hi")
    if (@($setPlusEHits | Where-Object { $_.ruleId -eq 'G05-SET-PLUS-E' }).Count -eq 0) {
        throw 'SELFTEST_FAIL: G-05 missed G05-SET-PLUS-E'
    }
    $badPs = "param([bool]`$DryRun)`nInvoke-Expression 'Write-Host hi'"
    $psHits = @(Invoke-G04PsAstScanContent 'scripts/bad.ps1' $badPs)
    $psIds = @($psHits | ForEach-Object { $_.ruleId })
    if (-not ($psIds -contains 'G04-NO-IEX') -or -not ($psIds -contains 'G04-NO-BOOL-PARAM')) {
        throw "SELFTEST_FAIL: G-04 missed expected AST findings: $($psIds -join ',')"
    }
    $goodPs = "param([switch]`$DryRun)`nWrite-Output 'ok'"
    $goodHits = @(Invoke-G04PsAstScanContent 'scripts/good.ps1' $goodPs)
    if ($goodHits.Count -ne 0) { throw "SELFTEST_FAIL: G-04 false positive on clean script: $($goodHits | ConvertTo-Json -Compress)" }
    Write-Output 'ANTI-FAKE-GREEN-SELFTEST=PASS'
    return
}

if ([string]::IsNullOrWhiteSpace($RepoRoot)) {
    $RepoRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
} else {
    $RepoRoot = (Resolve-Path -LiteralPath $RepoRoot).Path
}

$allFindings = [Collections.Generic.List[object]]::new()
$effectiveTargets = [Collections.Generic.List[string]]::new()
$seenTargets = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)

function Add-EffectiveTarget([string]$RelPath) {
    $norm = $RelPath.Trim().Replace('\', '/').TrimStart('/')
    if ([string]::IsNullOrWhiteSpace($norm)) { return }
    if ($seenTargets.Add($norm)) {
        $effectiveTargets.Add($norm)
    }
}

foreach ($rel in $TargetPaths) {
    if (-not [string]::IsNullOrWhiteSpace($rel)) { Add-EffectiveTarget $rel }
}

if ($ScanRepoDefaults) {
    $wfDir = Join-Path $RepoRoot '.github/workflows'
    $wfFiles = @()
    if (Test-Path -LiteralPath $wfDir -PathType Container) {
        $wfFiles = @(Get-ChildItem -LiteralPath $wfDir -File | Where-Object { $_.Extension -in @('.yml', '.yaml') } | Sort-Object Name)
    }
    if ($wfFiles.Count -eq 0) {
        $allFindings.Add([pscustomobject]@{ ruleId = 'G05-NO-REPO-WORKFLOWS'; file = '.github/workflows'; message = 'No repository workflow YAML files found for -ScanRepoDefaults (fail-closed)' })
    } else {
        foreach ($wf in $wfFiles) {
            Add-EffectiveTarget ('.github/workflows/' + $wf.Name)
        }
    }
    foreach ($srcRel in @('scripts', 'control-center/src', 'control-center/scripts', 'control-center/design-system', 'orchestrator/src', 'desktop/src')) {
        $srcDir = Join-Path $RepoRoot $srcRel
        if (-not (Test-Path -LiteralPath $srcDir -PathType Container)) {
            $allFindings.Add([pscustomobject]@{ ruleId = 'G05-MISSING-SOURCE-ROOT'; file = $srcRel; message = 'Declared source root directory is missing for -ScanRepoDefaults (fail-closed)' })
            continue
        }
        $srcFiles = @(Get-ChildItem -LiteralPath $srcDir -Recurse -File | Where-Object {
            $_.Extension -in @('.ps1', '.psm1', '.mjs', '.js') -and $_.FullName -notmatch 'local-ci[\\/]runs[\\/]'
        } | Sort-Object FullName)
        foreach ($sf in $srcFiles) {
            $rel = $sf.FullName.Substring($RepoRoot.Length).TrimStart('\', '/').Replace('\', '/')
            Add-EffectiveTarget $rel
        }
    }
}

if (-not [string]::IsNullOrWhiteSpace($TargetListFile)) {
    $listFull = if ([IO.Path]::IsPathRooted($TargetListFile)) { $TargetListFile } else { Join-Path $RepoRoot $TargetListFile }
    if (-not (Test-Path -LiteralPath $listFull -PathType Leaf)) {
        $allFindings.Add([pscustomobject]@{ ruleId = 'G05-MISSING-TARGET-LIST'; file = $TargetListFile; message = 'Requested -TargetListFile does not exist (fail-closed)' })
    } else {
        foreach ($rawLine in [IO.File]::ReadAllLines($listFull, $utf8)) {
            $trimmed = $rawLine.Trim()
            if ([string]::IsNullOrWhiteSpace($trimmed) -or $trimmed.StartsWith('#')) { continue }
            Add-EffectiveTarget $trimmed
        }
    }
}

if ($effectiveTargets.Count -eq 0 -and $allFindings.Count -eq 0) {
    $allFindings.Add([pscustomobject]@{ ruleId = 'G05-NO-TARGETS'; file = ''; message = 'Empty effective target set (fail-closed in both Shadow and Block modes)' })
}

$policyPath = Join-Path $RepoRoot 'config/gate-policy.json'
$boolBaseline = @{}
$policyLoaded = $false
if (Test-Path -LiteralPath $policyPath -PathType Leaf) {
    $policyObj = [IO.File]::ReadAllText($policyPath, $utf8) | ConvertFrom-Json -AsHashtable
    $policyLoaded = $true
    if ($policyObj -and $policyObj.ContainsKey('g04BoolParamBaseline') -and $policyObj['g04BoolParamBaseline']) {
        $boolBaseline = $policyObj['g04BoolParamBaseline']
    }
} elseif ($ScanRepoDefaults) {
    $allFindings.Add([pscustomobject]@{ ruleId = 'G05-MISSING-GATE-POLICY'; file = 'config/gate-policy.json'; message = 'Required gate-policy.json is missing for -ScanRepoDefaults (fail-closed)' })
}

$rulesEvaluated = [Collections.Generic.List[string]]::new()
foreach ($r in $G05Rules) { $rulesEvaluated.Add([string]$r.Id) }
$rulesEvaluated.Add('G04-PARSE-ERROR')
$rulesEvaluated.Add('G04-NO-IEX')
$rulesEvaluated.Add('G04-NO-ADD-TYPE')
$rulesEvaluated.Add('G04-NO-ENCODED-CMD')
$rulesEvaluated.Add('G04-NO-BOOL-PARAM')
$skippedRules = @()

$boolBaselineUsed = 0
$excludedFilesCount = 0
$scannedCount = 0
foreach ($rel in $effectiveTargets) {
    $full = Join-Path $RepoRoot $rel
    if (-not (Test-Path -LiteralPath $full -PathType Leaf)) {
        $allFindings.Add([pscustomobject]@{ ruleId = 'G05-MISSING-TARGET'; file = $rel; message = 'Requested target file does not exist (fail-closed)' })
        continue
    }
    if (Test-AllowlistedPath $rel) { $excludedFilesCount++ }
    $scannedCount++
    $content = [IO.File]::ReadAllText($full, $utf8)
    foreach ($h in (Invoke-G05ScanContent $rel $content)) { $allFindings.Add($h) }
    if ($rel -match '\.(?:ps1|psm1)$' -and -not (Test-AllowlistedPath $rel)) {
        $psHits = @(Invoke-G04PsAstScanContent $rel $content $true)
        $boolHits = @($psHits | Where-Object { $_.ruleId -eq 'G04-NO-BOOL-PARAM' })
        foreach ($h in $psHits) {
            if ($h.ruleId -ne 'G04-NO-BOOL-PARAM') { $allFindings.Add($h) }
        }
        $allowedBool = 0
        if ($ScanRepoDefaults -and -not $IncludeStyleRules -and $boolBaseline.ContainsKey($rel)) {
            $allowedBool = [int]$boolBaseline[$rel]
        }
        $boolBaselineUsed += [Math]::Min($boolHits.Count, $allowedBool)
        if ($boolHits.Count -gt $allowedBool) {
            foreach ($bh in ($boolHits | Select-Object -Skip $allowedBool)) {
                $allFindings.Add($bh)
            }
        }
    }
}

$hasEmptyTargetFailure = @($allFindings | Where-Object { $_.ruleId -in @('G05-NO-TARGETS', 'G05-NO-REPO-WORKFLOWS', 'G05-MISSING-TARGET-LIST', 'G05-MISSING-TARGET', 'G05-MISSING-SOURCE-ROOT', 'G05-MISSING-GATE-POLICY') }).Count -gt 0
$status = if ($hasEmptyTargetFailure -or ($allFindings.Count -gt 0 -and $Mode -eq 'Block')) { 'fail' } else { 'pass' }
$out = [ordered]@{
    status = $status
    mode = $Mode
    policyLoaded = $policyLoaded
    scannedFiles = $scannedCount
    rulesEvaluated = @($rulesEvaluated)
    skippedRules = @($skippedRules)
    excludedFilesCount = $excludedFilesCount
    boolBaselineUsed = $boolBaselineUsed
    targets = @($effectiveTargets)
    findingCount = $allFindings.Count
    findings = @($allFindings)
}
if ($Json) {
    $out | ConvertTo-Json -Depth 10
} else {
    Write-Output ("ANTI-FAKE-GREEN={0} (mode={1}; scanned={2}; findings={3})" -f $status.ToUpperInvariant(), $Mode, $scannedCount, $allFindings.Count)
}
if ($status -eq 'fail') { exit 1 }
exit 0
