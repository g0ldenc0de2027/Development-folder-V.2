#Requires -Version 7.6
[CmdletBinding()]
param(
    [string]$RepoRoot,
    [string[]]$TargetPaths = @(),
    [ValidateSet('Shadow','Block')][string]$Mode = 'Shadow',
    [switch]$SelfTest,
    [switch]$Json
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$utf8 = [Text.UTF8Encoding]::new($false, $true)

# G-05 forbidden patterns (never self-block docs/fixtures via allowlist!)
$G05Rules = @(
    @{ Id = 'G05-PASS-WITH-NO-TESTS'; Pattern = '--passWithNoTests'; Message = 'Masks empty test suites' },
    @{ Id = 'G05-OR-TRUE'; Pattern = '\|\|\s*true\b'; Message = 'Swallows command failure exit code' },
    @{ Id = 'G05-CONTINUE-ON-ERROR'; Pattern = 'continue-on-error\s*:\s*true'; Message = 'Silently ignores CI step failure' },
    @{ Id = 'G05-IF-FALSE'; Pattern = '(?m)^\s*if\s*:\s*false\s*$'; Message = 'Disables CI job silently' },
    @{ Id = 'G05-NO-VERIFY'; Pattern = '--no-verify\b'; Message = 'Bypasses git hooks' },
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
    'tasks/',
    'scripts/verify-anti-fake-green.ps1',
    'scripts/verify-layer-boundaries.mjs'
)

function Test-AllowlistedPath([string]$RelPath) {
    $norm = $RelPath.Replace('\','/').TrimStart('/')
    foreach ($prefix in $AllowlistPrefixes) {
        if ($norm -ieq $prefix -or $norm.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)) {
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

function Invoke-G04PsAstScanContent([string]$RelPath, [string]$Content) {
    $hits = [Collections.Generic.List[object]]::new()
    $tokens = $null
    $parseErrors = $null
    $ast = [System.Management.Automation.Language.Parser]::ParseInput($Content, [ref]$tokens, [ref]$parseErrors)
    if ($parseErrors -and $parseErrors.Count -gt 0) {
        $hits.Add([pscustomobject]@{ ruleId = 'G04-PARSE-ERROR'; file = $RelPath; message = $parseErrors[0].Message })
        return @($hits)
    }
    # Ban Invoke-Expression & Add-Type & -EncodedCommand
    $cmds = $ast.FindAll({ param($n) $n -is [System.Management.Automation.Language.CommandAst] }, $true)
    foreach ($cmd in $cmds) {
        $name = $cmd.GetCommandName()
        if ($name -ieq 'Invoke-Expression' -or $name -ieq 'iex') {
            $hits.Add([pscustomobject]@{ ruleId = 'G04-NO-IEX'; file = $RelPath; message = 'Invoke-Expression is forbidden' })
        }
        if ($name -ieq 'Add-Type') {
            $hits.Add([pscustomobject]@{ ruleId = 'G04-NO-ADD-TYPE'; file = $RelPath; message = 'Add-Type requires explicit security review' })
        }
        foreach ($el in $cmd.CommandElements) {
            if ($el -is [System.Management.Automation.Language.CommandParameterAst] -and $el.ParameterName -match '^(?i)e(?:nc(?:odedCommand)?)?$') {
                $hits.Add([pscustomobject]@{ ruleId = 'G04-NO-ENCODED-CMD'; file = $RelPath; message = '-EncodedCommand is forbidden' })
            }
        }
    }
    # Flag [bool] parameters in param() blocks (prefer [switch] or [ValidateSet])
    $params = $ast.FindAll({ param($n) $n -is [System.Management.Automation.Language.ParameterAst] }, $true)
    foreach ($p in $params) {
        foreach ($attr in $p.Attributes) {
            if ($attr -is [System.Management.Automation.Language.TypeConstraintAst] -and $attr.TypeName.FullName -match '^(?i)(?:bool|System\.Boolean)$') {
                $hits.Add([pscustomobject]@{ ruleId = 'G04-NO-BOOL-PARAM'; file = $RelPath; message = "Parameter '$($p.Name.VariablePath.UserPath)' uses [bool]; prefer [switch] or [ValidateSet]" })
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
$scannedCount = 0
foreach ($rel in $TargetPaths) {
    $full = Join-Path $RepoRoot $rel
    if (-not (Test-Path -LiteralPath $full -PathType Leaf)) {
        $allFindings.Add([pscustomobject]@{ ruleId = 'G05-MISSING-TARGET'; file = $rel; message = 'Requested target file does not exist (fail-closed)' })
        continue
    }
    $scannedCount++
    $content = [IO.File]::ReadAllText($full, $utf8)
    foreach ($h in (Invoke-G05ScanContent $rel $content)) { $allFindings.Add($h) }
    if ($rel -match '\.(?:ps1|psm1)$' -and -not (Test-AllowlistedPath $rel)) {
        foreach ($h in (Invoke-G04PsAstScanContent $rel $content)) { $allFindings.Add($h) }
    }
}

$status = if ($allFindings.Count -gt 0 -and $Mode -eq 'Block') { 'fail' } else { 'pass' }
$out = [ordered]@{
    status = $status
    mode = $Mode
    scannedFiles = $scannedCount
    findingCount = $allFindings.Count
    findings = @($allFindings)
}
if ($Json) {
    $out | ConvertTo-Json -Depth 10
} else {
    Write-Output ("ANTI-FAKE-GREEN={0} (mode={1}; scanned={2}; findings={3})" -f $status.ToUpperInvariant(), $Mode, $scannedCount, $allFindings.Count)
}
if ($status -eq 'fail') { exit 1 }
