#Requires -Version 7.6
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$script:SanitizerHostPathPatterns = @(
    '(?i)(?:^|[\s"''(`])([A-Za-z]:[/\\][^\s"''<>|`]+)',
    '(?i)(?:^|[\s"''(`])(\\\\[^\s\\]+\\[^\s"''<>|`]+)',
    '(?i)/home/[A-Za-z0-9._-]+/',
    '(?i)/Users/[A-Za-z0-9._-]+/'
)

$script:SanitizerSecretPatterns = @(
    '\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{16,}\b',
    '\bgithub_pat_[A-Za-z0-9_]{20,}\b',
    '\b(?:sk|rk)-(?:proj-)?[A-Za-z0-9_-]{12,}\b',
    '\bAKIA[0-9A-Z]{16}\b',
    '\bAIza[0-9A-Za-z\-_]{20,}\b',
    '(?i)\bAuthorization\s*:\s*Bearer\s+[A-Za-z0-9._\-]{12,}',
    '-----BEGIN [A-Z ]*PRIVATE KEY-----'
)

$script:SanitizerDomainLockPatterns = @(
    '(?i)\bproject_id\s*:\s*[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b',
    '(?i)\bStrictLocalClientLock\b'
)

function Test-KbSanitizedRecord {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$Content,
        [AllowEmptyString()][string]$OriginCommitSha = '',
        [string]$ProjectDomain = ''
    )

    $findings = [System.Collections.Generic.List[string]]::new()

    if ($OriginCommitSha -notmatch '\A[0-9a-f]{40}\z') {
        $findings.Add('MISSING_OR_INVALID_ORIGIN_COMMIT_SHA')
    }
    foreach ($m in [regex]::Matches($Content, '(?i)\borigin_commit_sha\s*:\s*([A-Za-z0-9_-]+)')) {
        if ($m.Groups[1].Value -cne $OriginCommitSha) {
            $findings.Add('FORGED_OR_CONFLICTING_ORIGIN_COMMIT_SHA')
            break
        }
    }
    foreach ($pat in $script:SanitizerHostPathPatterns) {
        if ([regex]::IsMatch($Content, $pat)) {
            $findings.Add('HOST_PATH_LEAK')
            break
        }
    }
    foreach ($pat in $script:SanitizerSecretPatterns) {
        if ([regex]::IsMatch($Content, $pat)) {
            $findings.Add('SECRET_PATTERN_LEAK')
            break
        }
    }
    foreach ($pat in $script:SanitizerDomainLockPatterns) {
        if ([regex]::IsMatch($Content, $pat)) {
            $findings.Add('DOMAIN_LOCK_PRESENT')
            break
        }
    }
    if (-not [string]::IsNullOrWhiteSpace($ProjectDomain) -and $Content.Contains($ProjectDomain, [StringComparison]::OrdinalIgnoreCase)) {
        $findings.Add('PROJECT_DOMAIN_LEAK')
    }

    return [pscustomobject][ordered]@{
        safe            = ($findings.Count -eq 0)
        blocked         = ($findings.Count -gt 0)
        originCommitSha = if ($OriginCommitSha -match '\A[0-9a-f]{40}\z') { $OriginCommitSha } else { $null }
        findings        = @($findings)
    }
}

function Invoke-KbSanitizeForPromotion {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$Content,
        [AllowEmptyString()][string]$OriginCommitSha = '',
        [string]$ProjectDomain = '',
        [switch]$StripDomainLocks
    )

    if ($OriginCommitSha -notmatch '\A[0-9a-f]{40}\z') {
        throw 'KB_SANITIZER_ORIGIN_COMMIT_SHA_REQUIRED'
    }

    $working = $Content
    if ($StripDomainLocks) {
        foreach ($pat in $script:SanitizerDomainLockPatterns) {
            $working = [regex]::Replace($working, $pat, '[DOMAIN_REDACTED]')
        }
        if (-not [string]::IsNullOrWhiteSpace($ProjectDomain)) {
            $working = [regex]::Replace($working, [regex]::Escape($ProjectDomain), '[PROJECT_DOMAIN]', [Text.RegularExpressions.RegexOptions]::IgnoreCase)
        }
    }

    $audit = Test-KbSanitizedRecord -Content $working -OriginCommitSha $OriginCommitSha -ProjectDomain $ProjectDomain
    if (-not $audit.safe) {
        throw ('KB_SANITIZER_BLOCKED:' + ($audit.findings -join ','))
    }

    $cleanedBody = [regex]::Replace($working, '(?im)^<!--\s*origin_commit_sha\s*:[^>]*-->\r?\n?', '').TrimStart("`r", "`n")
    $headerComment = "<!-- origin_commit_sha: $OriginCommitSha -->"
    $sanitized = "$headerComment`n$cleanedBody"

    return [pscustomobject][ordered]@{
        status          = 'sanitized'
        originCommitSha = $OriginCommitSha
        content         = ($sanitized -replace "`r`n", "`n")
    }
}

Export-ModuleMember -Function @(
    'Test-KbSanitizedRecord',
    'Invoke-KbSanitizeForPromotion'
)
