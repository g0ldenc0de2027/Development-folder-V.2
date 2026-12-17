#Requires -Version 7.6
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
Import-Module (Join-Path $PSScriptRoot 'TempGuard.psm1') -ErrorAction Stop

$script:TfUtf8NoBom = [Text.UTF8Encoding]::new($false, $true)
$script:TfUtf8Zip = [Text.UTF8Encoding]::new($false)

function Get-TfSha256Hex {
    param([Parameter(Mandatory)][AllowEmptyCollection()][byte[]]$Bytes)
    return [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($Bytes)).ToLowerInvariant()
}

function Get-TfStringSha256Hex {
    param([Parameter(Mandatory)][AllowEmptyString()][string]$Text)
    $normalized = $Text -replace "`r`n", "`n"
    return Get-TfSha256Hex -Bytes ($script:TfUtf8NoBom.GetBytes($normalized))
}

function Write-TfAtomicUtf8Lf {
    param(
        [Parameter(Mandatory)][string]$Path,
        [Parameter(Mandatory)][AllowEmptyString()][string]$Content
    )

    $full = Assert-TfLocalPath -Path $Path -MustExist $false
    $dir = Split-Path -Parent $full
    if (-not [IO.Directory]::Exists($dir)) {
        [void][IO.Directory]::CreateDirectory($dir)
    }
    $normalized = ($Content -replace "`r`n", "`n")
    if (-not [string]::IsNullOrEmpty($normalized) -and -not $normalized.EndsWith("`n")) {
        $normalized += "`n"
    }
    $tmp = Join-Path $dir ('.tf-tmp-' + [guid]::NewGuid().ToString('N'))
    try {
        [IO.File]::WriteAllBytes($tmp, $script:TfUtf8NoBom.GetBytes($normalized))
        [IO.File]::Move($tmp, $full, $true)
    } finally {
        if (Test-Path -LiteralPath $tmp) {
            Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue
        }
    }
}

function Assert-TfLocalPath {
    param(
        [Parameter(Mandatory)][string]$Path,
        [bool]$MustExist = $true
    )

    if ([string]::IsNullOrWhiteSpace($Path)) { throw 'TEMPLATE_PATH_EMPTY' }
    if ($Path.StartsWith('\\') -or $Path.StartsWith('//') -or $Path -match '^\\\\[?.]\\') {
        throw "TEMPLATE_PATH_UNC_OR_DEVICE:$Path"
    }
    $full = [IO.Path]::GetFullPath($Path)
    if ($full.StartsWith('\\')) { throw "TEMPLATE_PATH_UNC_OR_DEVICE:$full" }

    $rootVol = [IO.Path]::GetPathRoot($full)
    if (-not [string]::IsNullOrEmpty($rootVol)) {
        $rel = $full.Substring($rootVol.Length)
        $cur = $rootVol
        foreach ($seg in $rel.Split([char[]]@([IO.Path]::DirectorySeparatorChar, [IO.Path]::AltDirectorySeparatorChar), [StringSplitOptions]::RemoveEmptyEntries)) {
            $cur = Join-Path $cur $seg
            if ([IO.File]::Exists($cur) -or [IO.Directory]::Exists($cur)) {
                $attr = [IO.File]::GetAttributes($cur)
                if (($attr -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
                    throw "TEMPLATE_REPARSE_POINT:$cur"
                }
            }
        }
    }

    if ($MustExist -and -not ([IO.File]::Exists($full) -or [IO.Directory]::Exists($full))) {
        throw "TEMPLATE_PATH_MISSING:$full"
    }
    return $full
}

function Assert-TfProposalId {
    param(
        [AllowNull()][string]$Id
    )
    if ([string]::IsNullOrWhiteSpace($Id)) {
        throw 'TEMPLATE_FEEDBACK_INVALID_ID:empty'
    }
    $trimmed = $Id.Trim()
    if ($trimmed -cne $Id -or $Id -cnotmatch '\A[A-Za-z0-9][A-Za-z0-9_-]{2,63}\z') {
        throw "TEMPLATE_FEEDBACK_INVALID_ID:$Id"
    }
    return $Id
}

function Resolve-TfContainedPath {
    param(
        [Parameter(Mandatory)][string]$BaseDir,
        [Parameter(Mandatory)][string]$FileName
    )
    $baseFull = Assert-TfLocalPath -Path $BaseDir -MustExist $false
    $basePrefix = $baseFull.TrimEnd([IO.Path]::DirectorySeparatorChar, [IO.Path]::AltDirectorySeparatorChar) + [IO.Path]::DirectorySeparatorChar
    $candidate = Join-Path $baseFull $FileName
    $destFull = Assert-TfLocalPath -Path $candidate -MustExist $false
    if (-not $destFull.StartsWith($basePrefix, [StringComparison]::OrdinalIgnoreCase)) {
        throw "TEMPLATE_FEEDBACK_PATH_ESCAPE:$FileName"
    }
    return $destFull
}

function Invoke-TfGit {
    param(
        [Parameter(Mandatory)][string]$WorkingDirectory,
        [Parameter(Mandatory)][string[]]$Arguments,
        [int[]]$AllowedExitCodes = @(0)
    )

    $gitCmd = (Get-Command git -ErrorAction Stop).Source
    $psi = [Diagnostics.ProcessStartInfo]::new()
    $psi.FileName = $gitCmd
    $psi.WorkingDirectory = $WorkingDirectory
    $psi.UseShellExecute = $false
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.StandardOutputEncoding = $script:TfUtf8NoBom
    $psi.StandardErrorEncoding = $script:TfUtf8NoBom
    foreach ($envVar in @('GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES')) {
        $null = $psi.Environment.Remove($envVar)
    }
    foreach ($a in $Arguments) {
        $psi.ArgumentList.Add($a)
    }

    $proc = [Diagnostics.Process]::Start($psi)
    try {
        $stdout = $proc.StandardOutput.ReadToEnd()
        $stderr = $proc.StandardError.ReadToEnd()
        $proc.WaitForExit()
        if ($AllowedExitCodes -notcontains $proc.ExitCode) {
            throw ("TEMPLATE_GIT_FAILED($($proc.ExitCode)): " + $stderr.Trim())
        }
        return [pscustomobject]@{
            ExitCode = $proc.ExitCode
            StdOut   = $stdout
            StdErr   = $stderr
        }
    } finally {
        $proc.Dispose()
    }
}

function Get-DfTemplateFeedbackConfig {
    <#
    .SYNOPSIS
    Loads config/template-feedback.json from ProjectRoot (falling back to Control Plane defaults if absent).
    #>
    [CmdletBinding()]
    param([string]$ProjectRoot)

    $cfgRel = 'config/template-feedback.json'
    $candidateRoots = [Collections.Generic.List[string]]::new()
    if (-not [string]::IsNullOrWhiteSpace($ProjectRoot)) {
        $candidateRoots.Add((Assert-TfLocalPath -Path $ProjectRoot -MustExist $true))
    }
    $moduleRepoRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../..'))
    if ($candidateRoots -notcontains $moduleRepoRoot) {
        $candidateRoots.Add($moduleRepoRoot)
    }

    foreach ($r in $candidateRoots) {
        $cfgPath = Join-Path $r $cfgRel
        if ([IO.File]::Exists($cfgPath)) {
            $checked = Assert-TfLocalPath -Path $cfgPath -MustExist $true
            $raw = [IO.File]::ReadAllText($checked, $script:TfUtf8NoBom)
            $obj = $raw | ConvertFrom-Json -AsHashtable
            return $obj
        }
    }

    return [ordered]@{
        schemaVersion     = 1
        managedPrefixes   = @('scripts/', 'config/', '.githooks/', '.github/workflows/', 'contracts/', 'control-center/', 'docs/', 'rules/')
        managedRootFiles  = @('.gitattributes', '.gitignore', 'AGENTS.md', 'CONTRIBUTING.md', 'SECURITY.md')
        excludedSegments  = @('.git', '.worktrees', '.index', 'node_modules', 'dist', 'data', 'temp', 'tmp')
        excludedFiles     = @('docs/handoff.md')
        allowedCategories = @('bugfix', 'feature', 'security', 'profile', 'workflow', 'docs', 'ux', 'performance', 'rule')
        allowedSeverities = @('p0', 'p1', 'p2', 'p3')
        maxPatchBytes     = 65536
        maxBundleBytes    = 10485760
        maxZipEntries     = 256
        maxZipRatio       = 100
    }
}

function Get-TfNormalizedRelPath {
    param([Parameter(Mandatory)][string]$RelPath)

    $norm = $RelPath.Trim().Replace('\', '/')
    while ($norm.StartsWith('./')) { $norm = $norm.Substring(2) }
    if ([string]::IsNullOrWhiteSpace($norm)) { throw 'TEMPLATE_FEEDBACK_OUT_OF_SCOPE_PATH:empty' }
    if ($norm.StartsWith('/') -or $norm.Contains('..') -or $norm.Contains(':') -or $norm -match '//') {
        throw "TEMPLATE_FEEDBACK_OUT_OF_SCOPE_PATH:$RelPath"
    }
    return $norm
}

function Test-TfManagedPath {
    param(
        [Parameter(Mandatory)][string]$RelPath,
        [Parameter(Mandatory)][System.Collections.IDictionary]$Config,
        [System.Collections.IDictionary]$OriginManifest
    )

    $norm = Get-TfNormalizedRelPath -RelPath $RelPath
    $segments = $norm.Split('/')
    $excludedSegs = @($Config['excludedSegments'])
    foreach ($seg in $segments) {
        foreach ($ex in $excludedSegs) {
            if ($seg.Equals([string]$ex, [StringComparison]::OrdinalIgnoreCase)) { return $false }
        }
    }
    foreach ($exFile in @($Config['excludedFiles'])) {
        if ($norm.Equals(([string]$exFile).Replace('\', '/'), [StringComparison]::OrdinalIgnoreCase)) { return $false }
    }
    foreach ($rf in @($Config['managedRootFiles'])) {
        if ($norm.Equals([string]$rf, [StringComparison]::OrdinalIgnoreCase)) { return $true }
    }
    foreach ($pfx in @($Config['managedPrefixes'])) {
        $p = ([string]$pfx).Replace('\', '/')
        if ($norm.StartsWith($p, [StringComparison]::OrdinalIgnoreCase)) { return $true }
    }
    if ($null -ne $OriginManifest -and $OriginManifest.Contains('managedFiles') -and
        $OriginManifest['managedFiles'] -is [System.Collections.IDictionary] -and
        $OriginManifest['managedFiles'].Contains($norm)) {
        return $true
    }
    return $false
}

function Get-TfManagedDiskFiles {
    param(
        [Parameter(Mandatory)][string]$RootDir,
        [Parameter(Mandatory)][System.Collections.IDictionary]$Config,
        [switch]$WithGitBlob
    )

    $rootFull = Assert-TfLocalPath -Path $RootDir -MustExist $true
    $result = [ordered]@{}
    $stack = [Collections.Generic.Stack[string]]::new()
    $stack.Push($rootFull)
    $excludedSegs = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    foreach ($ex in @($Config['excludedSegments'])) { [void]$excludedSegs.Add([string]$ex) }

    while ($stack.Count -gt 0) {
        $cur = $stack.Pop()
        $dirInfo = [IO.DirectoryInfo]::new($cur)
        if (($dirInfo.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
            throw "TEMPLATE_REPARSE_POINT:$cur"
        }
        foreach ($sub in $dirInfo.GetDirectories()) {
            if (($sub.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { continue }
            if ($excludedSegs.Contains($sub.Name)) { continue }
            $stack.Push($sub.FullName)
        }
        foreach ($f in $dirInfo.GetFiles()) {
            if (($f.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { continue }
            $rel = [IO.Path]::GetRelativePath($rootFull, $f.FullName).Replace('\', '/')
            if (Test-TfManagedPath -RelPath $rel -Config $Config -OriginManifest $null) {
                $bytes = [IO.File]::ReadAllBytes($f.FullName)
                $result[$rel] = [ordered]@{
                    fullPath = $f.FullName
                    sha256   = Get-TfSha256Hex -Bytes $bytes
                    bytes    = $bytes.LongLength
                }
                if ($WithGitBlob) {
                    # Compute Git's object ID from the same bytes as the SHA-256
                    # manifest, without invoking worktree filters or writing objects.
                    $hash = $null
                    try {
                        $hash = [Security.Cryptography.IncrementalHash]::CreateHash([Security.Cryptography.HashAlgorithmName]::SHA1)
                        $hash.AppendData([Text.Encoding]::ASCII.GetBytes("blob $($bytes.LongLength)`0"))
                        $hash.AppendData($bytes)
                        $result[$rel]['gitBlob'] = [Convert]::ToHexString($hash.GetHashAndReset()).ToLowerInvariant()
                    } catch {
                        $result[$rel]['gitBlob'] = $null
                    } finally {
                        if ($null -ne $hash) { $hash.Dispose() }
                    }
                }
            }
        }
    }

    $sorted = [ordered]@{}
    foreach ($k in ($result.Keys | Sort-Object)) {
        $sorted[$k] = $result[$k]
    }
    return $sorted
}

function Get-TfManagedRevision {
    param(
        [Parameter(Mandatory)][string]$RootDir,
        [Parameter(Mandatory)][string]$CommitSha,
        [Parameter(Mandatory)][System.Collections.IDictionary]$Config,
        [Parameter(Mandatory)][System.Collections.IDictionary]$Managed,
        [System.Collections.IDictionary]$OriginManifest
    )

    $unknown = '0' * 40
    if ($CommitSha -ceq $unknown) { return $unknown }
    $scaffold = $null -ne $OriginManifest -and $OriginManifest['copyMode'] -ceq 'scaffold'
    try {
        # Compare only the selected inputs, including the CLI version source.
        # A scaffold follows its own base map; clones also take newly added paths.
        $disk = [Collections.Generic.Dictionary[string,string]]::new([StringComparer]::Ordinal)
        foreach ($rel in $Managed.Keys) {
            if ($scaffold -and $rel -ine 'scripts/df.ps1' -and -not $OriginManifest['managedFiles'].Contains($rel)) { continue }
            $disk.Add($rel, $Managed[$rel]['gitBlob'])
        }
        $tree = Invoke-TfGit -WorkingDirectory $RootDir -Arguments @('ls-tree', '-r', '-z', $CommitSha)
        foreach ($entry in $tree.StdOut.Split([char]0, [StringSplitOptions]::RemoveEmptyEntries)) {
            if ($entry -cnotmatch '(?s)^(\d+) (?:blob|commit) ([a-f0-9]{40})\t(.+)$') { return $unknown }
            $mode, $oid, $rel = $Matches[1], $Matches[2], $Matches[3]
            if ($scaffold -and $rel -ine 'scripts/df.ps1' -and -not $OriginManifest['managedFiles'].Contains($rel)) { continue }
            if (-not (Test-TfManagedPath -RelPath $rel -Config $Config)) { continue }
            if ($mode -notin '100644','100755' -or -not $disk.ContainsKey($rel) -or $disk[$rel] -cne $oid) { return $unknown }
            $null = $disk.Remove($rel)
        }
        if ($disk.Count -eq 0) { return $CommitSha }
    } catch {
        Write-Verbose 'Managed template content could not be verified; revision marked unavailable.'
    }
    return $unknown
}

function Resolve-TfOriginMetadata {
    param([Parameter(Mandatory)][string]$RootDir)

    $rootFull = Assert-TfLocalPath -Path $RootDir -MustExist $true
    $version = '0.0.0'
    $commitSha = '0' * 40

    $dfScript = Join-Path $rootFull 'scripts/df.ps1'
    if ([IO.File]::Exists($dfScript)) {
        $dfHead = [IO.File]::ReadAllText($dfScript, $script:TfUtf8NoBom)
        $mVer = [regex]::Match($dfHead, "\`$cliVersion\s*=\s*'([^']+)'")
        if ($mVer.Success) { $version = $mVer.Groups[1].Value.Trim() }
    }
    if ([IO.File]::Exists((Join-Path $rootFull '.git')) -or [IO.Directory]::Exists((Join-Path $rootFull '.git'))) {
        try {
            # Only the selected template can supply its revision. An incomplete
            # backup may have a .git directory while Git discovers a parent.
            $comparison = if ($IsWindows) { [StringComparison]::OrdinalIgnoreCase } else { [StringComparison]::Ordinal }
            $top = Invoke-TfGit -WorkingDirectory $rootFull -Arguments @('rev-parse', '--show-toplevel')
            $root = [IO.Path]::TrimEndingDirectorySeparator($rootFull)
            if ($root.Equals([IO.Path]::GetFullPath($top.StdOut.Trim()), $comparison)) {
                $rev = Invoke-TfGit -WorkingDirectory $root -Arguments @('rev-parse', '--verify', 'HEAD^{commit}')
                $sha = $rev.StdOut.Trim().ToLowerInvariant()
                if ($sha -cmatch '^[0-9a-f]{40}$') { $commitSha = $sha }
            }
        } catch {
            Write-Verbose 'Template HEAD could not be resolved; origin marked unavailable.'
        }
    }
    return [ordered]@{
        version   = $version
        commitSha = $commitSha
    }
}

function Resolve-TfTemplateRoot {
    param(
        [Parameter(Mandatory)][string]$ProjectRoot,
        [string]$ExplicitTemplateRoot
    )

    $candidate = $ExplicitTemplateRoot
    $source = 'explicit'
    if ([string]::IsNullOrWhiteSpace($candidate)) {
        $candidate = $env:ETALON_TEMPLATE_ROOT
        $source = 'env'
    }
    if ([string]::IsNullOrWhiteSpace($candidate)) {
        $rootFull = Assert-TfLocalPath -Path $ProjectRoot -MustExist $true
        $markerCandidates = [Collections.Generic.List[string]]::new()
        $markerCandidates.Add((Join-Path $rootFull '.etalon.json'))
        if ((Split-Path -Leaf (Split-Path -Parent $rootFull)) -ceq '.worktrees') {
            $adminRoot = Split-Path -Parent (Split-Path -Parent $rootFull)
            $markerCandidates.Add((Join-Path $adminRoot '.etalon.json'))
        }
        foreach ($mp in $markerCandidates) {
            if ([IO.File]::Exists($mp)) {
                $checkedMp = Assert-TfLocalPath -Path $mp -MustExist $true
                $markerObj = ([IO.File]::ReadAllText($checkedMp, $script:TfUtf8NoBom)) | ConvertFrom-Json -AsHashtable
                if ($markerObj.Contains('template_root') -and -not [string]::IsNullOrWhiteSpace([string]$markerObj['template_root'])) {
                    $candidate = [string]$markerObj['template_root']
                    $source = 'etalon_marker'
                    break
                }
            }
        }
    }

    if ([string]::IsNullOrWhiteSpace($candidate)) {
        return [ordered]@{
            configured = $false
            available  = $false
            source     = 'none'
            path       = $null
        }
    }

    $checked = Assert-TfLocalPath -Path $candidate -MustExist $false
    $exists = [IO.Directory]::Exists($checked)
    return [ordered]@{
        configured = $true
        available  = $exists
        source     = $source
        path       = $checked
    }
}

function Get-TfProposalContentHash {
    param([Parameter(Mandatory)][System.Collections.IDictionary]$Proposal)

    $canon = [ordered]@{
        schemaVersion       = [int]$Proposal['schemaVersion']
        baseTemplateVersion = [string]$Proposal['baseTemplateVersion']
        baseTemplateSha     = [string]$Proposal['baseTemplateSha']
        category            = [string]$Proposal['category']
        severity            = [string]$Proposal['severity']
        title               = [string]$Proposal['title']
        problem             = [string]$Proposal['problem']
        solution            = [string]$Proposal['solution']
        verificationSteps   = @($Proposal['verificationSteps'] | ForEach-Object { [string]$_ })
        touchedFiles        = @($Proposal['touchedFiles'] | ForEach-Object { [string]$_ } | Sort-Object)
        sanitizedPatch      = if ($null -eq $Proposal['sanitizedPatch']) { $null } else { ([string]$Proposal['sanitizedPatch']) -replace "`r`n", "`n" }
    }
    $json = $canon | ConvertTo-Json -Depth 6 -Compress
    return Get-TfStringSha256Hex -Text $json
}

function Test-DfTemplateFeedbackSanitized {
    <#
    .SYNOPSIS
    Fail-closed sanitizer validating a template feedback payload against secret, host-path, email, scope, and patch limits.
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][System.Collections.IDictionary]$Proposal,
        [System.Collections.IDictionary]$Config,
        [System.Collections.IDictionary]$OriginManifest
    )

    if ($null -eq $Config) {
        $Config = Get-DfTemplateFeedbackConfig
    }

    $allowedCategories = @($Config['allowedCategories'])
    $allowedSeverities = @($Config['allowedSeverities'])
    if (-not $Proposal.Contains('category') -or ([string]$Proposal['category']) -cnotin $allowedCategories) {
        throw "TEMPLATE_FEEDBACK_INVALID_CATEGORY:$($Proposal['category'])"
    }
    if (-not $Proposal.Contains('severity') -or ([string]$Proposal['severity']) -cnotin $allowedSeverities) {
        throw "TEMPLATE_FEEDBACK_INVALID_SEVERITY:$($Proposal['severity'])"
    }
    if (-not $Proposal.Contains('id')) {
        throw 'TEMPLATE_FEEDBACK_INVALID_ID:missing'
    }
    $null = Assert-TfProposalId -Id ([string]$Proposal['id'])

    $touched = @($Proposal['touchedFiles'] | Where-Object { $null -ne $_ } | ForEach-Object { [string]$_ })
    foreach ($rel in $touched) {
        $norm = Get-TfNormalizedRelPath -RelPath $rel
        if (-not (Test-TfManagedPath -RelPath $norm -Config $Config -OriginManifest $OriginManifest)) {
            throw "TEMPLATE_FEEDBACK_OUT_OF_SCOPE_PATH:$norm"
        }
    }

    $patchText = if ($Proposal.Contains('sanitizedPatch') -and $null -ne $Proposal['sanitizedPatch']) {
        ([string]$Proposal['sanitizedPatch']) -replace "`r`n", "`n"
    } else {
        $null
    }
    if ($null -ne $patchText) {
        $maxPatch = [int]$Config['maxPatchBytes']
        $patchBytes = $script:TfUtf8NoBom.GetByteCount($patchText)
        if ($patchBytes -gt $maxPatch) {
            throw "TEMPLATE_PATCH_TOO_LARGE:$patchBytes>$maxPatch"
        }
    }

    $fields = [Collections.Generic.List[string]]::new()
    foreach ($key in @('id', 'originAlias', 'title', 'problem', 'solution', 'baseTemplateVersion')) {
        if ($Proposal.Contains($key) -and $null -ne $Proposal[$key]) {
            $fields.Add([string]$Proposal[$key])
        }
    }
    if ($Proposal.Contains('verificationSteps') -and $null -ne $Proposal['verificationSteps']) {
        foreach ($step in @($Proposal['verificationSteps'])) {
            $fields.Add([string]$step)
        }
    }
    if ($null -ne $patchText) {
        $fields.Add($patchText)
    }

    $secretPatterns = @(
        'ghp_[A-Za-z0-9]{20,}',
        'github_pat_[A-Za-z0-9_]{20,}',
        'gho_[A-Za-z0-9]{20,}',
        'AKIA[0-9A-Z]{16}',
        'sk-[A-Za-z0-9]{20,}',
        'sk_live_[A-Za-z0-9]{16,}',
        'xox[baprs]-[A-Za-z0-9-]{10,}',
        '-----BEGIN [A-Z ]*PRIVATE KEY-----',
        '(?i)\b(?:api[_-]?key|secret|password|token)\s*[:=]\s*[''"][^''"\r\n]{12,}[''"]'
    )
    $hostPathPatterns = @(
        '(?i)(?:^|[\s"''`(])[A-Z]:\\',
        '(?i)\\\\Users\\\\[^\\\s"''`]+',
        '/Users/[^/\s"''`]+',
        '/home/[^/\s"''`]+'
    )
    $emailRegex = [regex]'[A-Za-z0-9._%+-]+@([A-Za-z0-9.-]+\.[A-Za-z]{2,})'

    foreach ($txt in $fields) {
        if ([string]::IsNullOrEmpty($txt)) { continue }
        foreach ($sp in $secretPatterns) {
            if ($txt -match $sp) {
                throw 'TEMPLATE_FEEDBACK_SECRET_DETECTED'
            }
        }
        foreach ($hp in $hostPathPatterns) {
            if ($txt -match $hp) {
                throw 'TEMPLATE_FEEDBACK_HOST_PATH_LEAK'
            }
        }
        foreach ($em in $emailRegex.Matches($txt)) {
            $domain = $em.Groups[1].Value.ToLowerInvariant()
            if ($domain -ne 'example.invalid' -and $domain -ne 'studio.invalid' -and $domain -ne 'users.noreply.github.com') {
                throw 'TEMPLATE_FEEDBACK_EMAIL_LEAK'
            }
        }
    }

    return $true
}

function Get-TfSanitizedUnifiedDiff {
    param(
        [Parameter(Mandatory)][string]$ProjectRoot,
        [Parameter(Mandatory)][string[]]$TouchedFiles,
        [string]$TemplateRoot
    )

    if ($null -eq $TouchedFiles -or @($TouchedFiles).Count -eq 0) {
        return [ordered]@{ patch = $null; mode = 'metadata_only' }
    }

    $projFull = Assert-TfLocalPath -Path $ProjectRoot -MustExist $true
    $hasTpl = (-not [string]::IsNullOrWhiteSpace($TemplateRoot)) -and [IO.Directory]::Exists($TemplateRoot)
    $hasGit = [IO.File]::Exists((Join-Path $projFull '.git')) -or [IO.Directory]::Exists((Join-Path $projFull '.git'))
    $rootCommit = $null
    if ($hasGit) {
        try {
            $rev = Invoke-TfGit -WorkingDirectory $projFull -Arguments @('rev-list', '--max-parents=0', 'HEAD')
            $lines = @($rev.StdOut.Trim() -split "`r?`n" | Where-Object { -not [string]::IsNullOrWhiteSpace($_) })
            if ($lines.Count -gt 0) { $rootCommit = $lines[-1].Trim() }
        } catch {}
    }

    $chunks = [Collections.Generic.List[string]]::new()
    $usedMode = 'metadata_only'
    $emptyTmp = Join-Path ([IO.Path]::GetTempPath()) ('tf-empty-' + [guid]::NewGuid().ToString('N'))
    try {
        foreach ($rel in ($TouchedFiles | Sort-Object)) {
            $localFile = Join-Path $projFull ($rel.Replace('/', '\'))
            $diffText = $null

            if ($hasTpl) {
                $tplFile = Join-Path $TemplateRoot ($rel.Replace('/', '\'))
                $left = if ([IO.File]::Exists($tplFile)) { $tplFile } else {
                    if (-not [IO.File]::Exists($emptyTmp)) { [IO.File]::WriteAllBytes($emptyTmp, [byte[]]@()) }
                    $emptyTmp
                }
                if ([IO.File]::Exists($localFile)) {
                    $res = Invoke-TfGit -WorkingDirectory $projFull -Arguments @('-c', 'core.autocrlf=false', 'diff', '--no-index', '--no-color', '--', $left, $localFile) -AllowedExitCodes @(0, 1)
                    if (-not [string]::IsNullOrWhiteSpace($res.StdOut)) {
                        $rawLines = @($res.StdOut -split "`r?`n")
                        $rewritten = [Collections.Generic.List[string]]::new()
                        foreach ($line in $rawLines) {
                            if ($line.StartsWith('diff --git ')) {
                                $rewritten.Add("diff --git a/$rel b/$rel")
                            } elseif ($line.StartsWith('--- ')) {
                                $rewritten.Add($(if ($left -ceq $emptyTmp) { '--- /dev/null' } else { "--- a/$rel" }))
                            } elseif ($line.StartsWith('+++ ')) {
                                $rewritten.Add("+++ b/$rel")
                            } else {
                                $rewritten.Add($line)
                            }
                        }
                        $diffText = ($rewritten -join "`n").TrimEnd()
                        $usedMode = 'live_template'
                    }
                }
            }

            if ($null -eq $diffText -and $null -ne $rootCommit) {
                $res = Invoke-TfGit -WorkingDirectory $projFull -Arguments @('-c', 'core.autocrlf=false', 'diff', '--no-color', $rootCommit, '--', $rel) -AllowedExitCodes @(0, 1)
                if (-not [string]::IsNullOrWhiteSpace($res.StdOut)) {
                    $diffText = ($res.StdOut -replace "`r`n", "`n").TrimEnd()
                    if ($usedMode -eq 'metadata_only') { $usedMode = 'local_git_root' }
                } elseif ([IO.File]::Exists($localFile)) {
                    if (-not [IO.File]::Exists($emptyTmp)) { [IO.File]::WriteAllBytes($emptyTmp, [byte[]]@()) }
                    $resNew = Invoke-TfGit -WorkingDirectory $projFull -Arguments @('-c', 'core.autocrlf=false', 'diff', '--no-index', '--no-color', '--', $emptyTmp, $localFile) -AllowedExitCodes @(0, 1)
                    if (-not [string]::IsNullOrWhiteSpace($resNew.StdOut)) {
                        $rewritten = [Collections.Generic.List[string]]::new()
                        foreach ($line in ($resNew.StdOut -split "`r?`n")) {
                            if ($line.StartsWith('diff --git ')) {
                                $rewritten.Add("diff --git a/$rel b/$rel")
                            } elseif ($line.StartsWith('--- ')) {
                                $rewritten.Add('--- /dev/null')
                            } elseif ($line.StartsWith('+++ ')) {
                                $rewritten.Add("+++ b/$rel")
                            } else {
                                $rewritten.Add($line)
                            }
                        }
                        $diffText = ($rewritten -join "`n").TrimEnd()
                        if ($usedMode -eq 'metadata_only') { $usedMode = 'local_git_root' }
                    }
                }
            }

            if (-not [string]::IsNullOrWhiteSpace($diffText)) {
                $chunks.Add($diffText)
            }
        }
    } finally {
        if (Test-Path -LiteralPath $emptyTmp) {
            Remove-Item -LiteralPath $emptyTmp -Force -ErrorAction SilentlyContinue
        }
    }

    if ($chunks.Count -eq 0) {
        return [ordered]@{ patch = $null; mode = 'metadata_only' }
    }
    return [ordered]@{
        patch = ($chunks -join "`n")
        mode  = $usedMode
    }
}

function Update-TfImprovementsJournal {
    param(
        [Parameter(Mandatory)][string]$ProjectRoot,
        [Parameter(Mandatory)][System.Collections.IDictionary]$Proposal
    )

    $journalPath = Join-Path $ProjectRoot 'TEMPLATE-IMPROVEMENTS.md'
    $id = [string]$Proposal['id']
    $dateStr = ([string]$Proposal['createdAtUtc']).Substring(0, 10)
    $cat = [string]$Proposal['category']
    $sev = [string]$Proposal['severity']
    $title = ([string]$Proposal['title']).Replace('|', ' ').Trim()
    $status = [string]$Proposal['status']
    $filesList = (@($Proposal['touchedFiles']) -join ', ')
    if ([string]::IsNullOrWhiteSpace($filesList)) { $filesList = '-' }
    $rowLine = "| $id | $dateStr | $cat | $sev | $title | $status | $filesList |"

    if (-not [IO.File]::Exists($journalPath)) {
        $initial = @(
            '# Template Improvements Journal',
            '',
            'Локальный журнал инженерных улучшений самой папки разработки для обратной передачи в Эталон.',
            '',
            '<!-- TFB-TABLE-START -->',
            '| ID | Date | Category | Severity | Title | Status | Files |',
            '|---|---|---|---|---|---|---|',
            '<!-- TFB-TABLE-END -->',
            ''
        ) -join "`n"
        Write-TfAtomicUtf8Lf -Path $journalPath -Content $initial
    }

    $raw = ([IO.File]::ReadAllText($journalPath, $script:TfUtf8NoBom)) -replace "`r`n", "`n"
    $tableMatch = [regex]::Match($raw, '(?s)<!-- TFB-TABLE-START -->\n(?<table>.*?)\n<!-- TFB-TABLE-END -->')
    if (-not $tableMatch.Success) {
        throw 'TEMPLATE_JOURNAL_CORRUPTED'
    }

    $tableLines = @($tableMatch.Groups['table'].Value -split "`n")
    $updatedTable = [Collections.Generic.List[string]]::new()
    $replaced = $false
    foreach ($ln in $tableLines) {
        if ($ln.StartsWith("| $id |")) {
            $updatedTable.Add($rowLine)
            $replaced = $true
        } else {
            $updatedTable.Add($ln)
        }
    }
    if (-not $replaced) {
        $updatedTable.Add($rowLine)
    }

    $newTableBlock = "<!-- TFB-TABLE-START -->`n" + ($updatedTable -join "`n") + "`n<!-- TFB-TABLE-END -->"
    $raw = $raw.Substring(0, $tableMatch.Index) + $newTableBlock + $raw.Substring($tableMatch.Index + $tableMatch.Length)

    $sectionHeader = "## $id — $title"
    if (-not $raw.Contains($sectionHeader)) {
        $steps = @($Proposal['verificationSteps'])
        $stepsBlock = if ($steps.Count -gt 0) {
            ($steps | ForEach-Object { "- $_" }) -join "`n"
        } else {
            '- Not specified'
        }
        $section = @(
            '',
            $sectionHeader,
            '',
            "- **Created:** $([string]$Proposal['createdAtUtc'])",
            "- **Category / Severity:** ``$cat`` / ``$sev``",
            "- **Base Template:** ``$([string]$Proposal['baseTemplateVersion'])`` (``$([string]$Proposal['baseTemplateSha'])``)",
            "- **Files:** ``$filesList``",
            "- **Content SHA-256:** ``$([string]$Proposal['contentSha256'])``",
            '',
            "**Problem:** $([string]$Proposal['problem'])",
            '',
            "**Solution:** $([string]$Proposal['solution'])",
            '',
            '**Verification:**',
            $stepsBlock
        ) -join "`n"
        $raw = $raw.TrimEnd() + "`n" + $section + "`n"
    }

    Write-TfAtomicUtf8Lf -Path $journalPath -Content $raw
    return $journalPath
}

function Read-TfOriginManifest {
    param([Parameter(Mandatory)][string]$ProjectRoot)

    $rootFull = Assert-TfLocalPath -Path $ProjectRoot -MustExist $true
    $originPath = Join-Path $rootFull '.df-template-origin.json'
    if (-not [IO.File]::Exists($originPath)) { return $null }
    $checked = Assert-TfLocalPath -Path $originPath -MustExist $true
    return ([IO.File]::ReadAllText($checked, $script:TfUtf8NoBom)) | ConvertFrom-Json -AsHashtable
}

function Assert-TfSnapshotFile {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$Path,
        [Parameter(Mandatory, ParameterSetName = 'Content')][string]$ExpectedSha256,
        [Parameter(Mandatory, ParameterSetName = 'Missing')][switch]$ExpectAbsent
    )

    if ($ExpectAbsent) {
        if (Test-Path -LiteralPath $Path -ErrorAction Stop) { throw 'TEMPLATE_SOURCE_CHANGED' }
        return
    }
    $stream = [IO.File]::OpenRead($Path)
    try {
        $actual = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($stream))
        if ($actual -ine $ExpectedSha256) { throw 'TEMPLATE_SOURCE_CHANGED' }
    } finally { $stream.Dispose() }
}

function Copy-DfTemplateClone {
    <#
    .SYNOPSIS
    Creates a clean isolated template working copy on any disk/folder and stamps .df-template-origin.json.
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$SourceRoot,
        [Parameter(Mandatory)][string]$Destination,
        [switch]$InitGit,
        [switch]$LinkTemplate,
        [switch]$DryRun
    )

    $srcFull = Assert-TfLocalPath -Path $SourceRoot -MustExist $true
    $destFull = Assert-TfLocalPath -Path $Destination -MustExist $false
    if ([IO.File]::Exists($destFull)) { throw "TEMPLATE_DEST_IS_FILE:$destFull" }
    if ([IO.Directory]::Exists($destFull) -and @(Get-ChildItem -LiteralPath $destFull -Force).Count -gt 0) {
        throw "TEMPLATE_DEST_NOT_EMPTY:$destFull"
    }

    $cfg = Get-DfTemplateFeedbackConfig -ProjectRoot $srcFull
    $originMeta = Resolve-TfOriginMetadata -RootDir $srcFull
    $managed = Get-TfManagedDiskFiles -RootDir $srcFull -Config $cfg -WithGitBlob
    $originMeta.commitSha = Get-TfManagedRevision -RootDir $srcFull -CommitSha $originMeta.commitSha -Config $cfg -Managed $managed

    $originFilesMap = [ordered]@{}
    foreach ($rel in $managed.Keys) {
        $originFilesMap[$rel] = $managed[$rel]['sha256']
    }

    $originObj = [ordered]@{
        schemaVersion     = 1
        copyMode          = 'clone'
        templateName      = 'Development-folder-V.2'
        templateVersion   = $originMeta.version
        templateCommitSha = $originMeta.commitSha
        stampedAtUtc      = [DateTime]::UtcNow.ToString('o')
        managedFiles      = $originFilesMap
    }

    if (-not $DryRun) {
        $parentDir = Split-Path -Parent $destFull
        if (-not [IO.Directory]::Exists($parentDir)) { [void][IO.Directory]::CreateDirectory($parentDir) }
        $publication = New-DfOwnedPublicationDirectory -Prefix 'df-clone' -Destination $destFull
        $staging = $publication.Payload
        $destExistedEmpty = [IO.Directory]::Exists($destFull)
        $operationError = $null
        try {
            foreach ($rel in $managed.Keys) {
                $targetFile = Assert-TfLocalPath -Path (Join-Path $staging ($rel.Replace('/', '\'))) -MustExist $false
                $pDir = Split-Path -Parent $targetFile
                if (-not [IO.Directory]::Exists($pDir)) { [void][IO.Directory]::CreateDirectory($pDir) }
                [IO.File]::Copy($managed[$rel]['fullPath'], $targetFile, $true)
                Assert-TfSnapshotFile -Path $targetFile -ExpectedSha256 $managed[$rel]['sha256']
            }

            Write-TfAtomicUtf8Lf -Path (Join-Path $staging '.df-template-origin.json') -Content ($originObj | ConvertTo-Json -Depth 6)
            $journalInit = @(
                '# Template Improvements Journal',
                '',
                'Локальный журнал инженерных улучшений самой папки разработки для обратной передачи в Эталон.',
                '',
                '<!-- TFB-TABLE-START -->',
                '| ID | Date | Category | Severity | Title | Status | Files |',
                '|---|---|---|---|---|---|---|',
                '<!-- TFB-TABLE-END -->'
            ) -join "`n"
            Write-TfAtomicUtf8Lf -Path (Join-Path $staging 'TEMPLATE-IMPROVEMENTS.md') -Content $journalInit

            if ($LinkTemplate) {
                $etalonObj = [ordered]@{
                    project_id    = ([guid]::NewGuid().ToString('D'))
                    template_root = $srcFull
                }
                Write-TfAtomicUtf8Lf -Path (Join-Path $staging '.etalon.json') -Content ($etalonObj | ConvertTo-Json -Depth 4)
            }

            if ($InitGit) {
                $null = Invoke-TfGit -WorkingDirectory $staging -Arguments @('init', '--initial-branch=main')
                $null = Invoke-TfGit -WorkingDirectory $staging -Arguments @('config', 'core.autocrlf', 'false')
                $null = Invoke-TfGit -WorkingDirectory $staging -Arguments @('config', 'user.name', 'studio-bootstrap')
                $null = Invoke-TfGit -WorkingDirectory $staging -Arguments @('config', 'user.email', 'bootstrap@studio.invalid')
                $null = Invoke-TfGit -WorkingDirectory $staging -Arguments @('add', '.')
                $null = Invoke-TfGit -WorkingDirectory $staging -Arguments @('commit', '-m', "chore(template): clone Development folder V.2 ($($originMeta.version))")
            }

            if ($destExistedEmpty) {
                if (@(Get-ChildItem -LiteralPath $destFull -Force).Count -gt 0) { throw "TEMPLATE_DEST_NOT_EMPTY:$destFull" }
                [IO.Directory]::Delete($destFull, $false)
            }
            [IO.Directory]::Move($staging, $destFull)
        } catch {
            $operationError = $_
            throw
        } finally {
            Remove-DfOwnedTempDirectory -Directory $publication -PrimaryError $operationError
        }
    }

    return [pscustomobject][ordered]@{
        status            = if ($DryRun) { 'dry_run' } else { 'cloned' }
        destination       = $destFull
        templateVersion   = $originMeta.version
        templateCommitSha = $originMeta.commitSha
        managedFileCount  = $managed.Count
        gitInitialized    = [bool]$InitGit
        templateLinked    = [bool]$LinkTemplate
    }
}

function Set-DfTemplateOriginStamp {
    <#
    .SYNOPSIS
    Stamps or refreshes .df-template-origin.json inside an existing project folder.
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$ProjectRoot,
        [string]$TemplateRoot,
        [switch]$FromCurrent,
        [switch]$DryRun
    )

    $projFull = Assert-TfLocalPath -Path $ProjectRoot -MustExist $true
    $cfg = Get-DfTemplateFeedbackConfig -ProjectRoot $projFull
    $resolvedTpl = Resolve-TfTemplateRoot -ProjectRoot $projFull -ExplicitTemplateRoot $TemplateRoot

    $baselineRoot = if (-not $FromCurrent -and $resolvedTpl.available) { $resolvedTpl.path } else { $projFull }
    $originMeta = Resolve-TfOriginMetadata -RootDir $baselineRoot
    $managed = Get-TfManagedDiskFiles -RootDir $baselineRoot -Config $cfg -WithGitBlob
    $originMeta.commitSha = Get-TfManagedRevision -RootDir $baselineRoot -CommitSha $originMeta.commitSha -Config $cfg -Managed $managed

    $originFilesMap = [ordered]@{}
    foreach ($rel in $managed.Keys) {
        $originFilesMap[$rel] = $managed[$rel]['sha256']
    }
    $originObj = [ordered]@{
        schemaVersion     = 1
        copyMode          = 'stamped'
        templateName      = 'Development-folder-V.2'
        templateVersion   = $originMeta.version
        templateCommitSha = $originMeta.commitSha
        stampedAtUtc      = [DateTime]::UtcNow.ToString('o')
        managedFiles      = $originFilesMap
    }

    $originPath = Join-Path $projFull '.df-template-origin.json'
    if (-not $DryRun) {
        Write-TfAtomicUtf8Lf -Path $originPath -Content ($originObj | ConvertTo-Json -Depth 6)
    }

    return [pscustomobject][ordered]@{
        status            = if ($DryRun) { 'dry_run' } else { 'stamped' }
        projectRoot       = $projFull
        originPath        = $originPath
        baselineSource    = if ($baselineRoot -ceq $projFull) { 'current_folder' } else { 'template_root' }
        templateVersion   = $originMeta.version
        templateCommitSha = $originMeta.commitSha
        managedFileCount  = $originFilesMap.Count
    }
}

function Get-DfTemplateOutboxItems {
    param([Parameter(Mandatory)][string]$ProjectRoot)

    $outboxDir = Join-Path $ProjectRoot 'data/template-feedback/outbox'
    if (-not [IO.Directory]::Exists($outboxDir)) { return @() }
    $checked = Assert-TfLocalPath -Path $outboxDir -MustExist $true
    $items = [Collections.Generic.List[object]]::new()
    foreach ($f in (Get-ChildItem -LiteralPath $checked -Filter '*.json' -File | Sort-Object Name)) {
        $obj = ([IO.File]::ReadAllText($f.FullName, $script:TfUtf8NoBom)) | ConvertFrom-Json -AsHashtable
        $obj['_filePath'] = $f.FullName
        $items.Add($obj)
    }
    return @($items)
}

function Get-DfTemplateDrift {
    <#
    .SYNOPSIS
    Detects modified, added, or deleted template-layer files in a workspace vs .df-template-origin.json.
    #>
    [CmdletBinding()]
    param([Parameter(Mandatory)][string]$ProjectRoot)

    $projFull = Assert-TfLocalPath -Path $ProjectRoot -MustExist $true
    $origin = Read-TfOriginManifest -ProjectRoot $projFull
    $cfg = Get-DfTemplateFeedbackConfig -ProjectRoot $projFull
    $outbox = @(Get-DfTemplateOutboxItems -ProjectRoot $projFull)
    $counts = [ordered]@{ local = 0; exported = 0; pushed = 0 }
    foreach ($item in $outbox) {
        $st = [string]$item['status']
        if ($counts.Contains($st)) { $counts[$st]++ }
    }

    if ($null -eq $origin) {
        return [pscustomobject][ordered]@{
            status            = 'no_origin_manifest'
            hasOriginManifest = $false
            projectRoot       = $projFull
            modifiedFiles     = @()
            deletedFiles      = @()
            addedManagedFiles = @()
            unchangedCount    = 0
            driftCount        = 0
            outboxTotal       = $outbox.Count
            outboxCounts      = $counts
        }
    }

    $current = Get-TfManagedDiskFiles -RootDir $projFull -Config $cfg
    $baseMap = $origin['managedFiles']
    $modified = [Collections.Generic.List[string]]::new()
    $deleted = [Collections.Generic.List[string]]::new()
    $added = [Collections.Generic.List[string]]::new()
    $unchanged = 0

    foreach ($rel in ($baseMap.Keys | Sort-Object)) {
        $diskPath = Join-Path $projFull ($rel.Replace('/', '\'))
        if ($current.Contains($rel)) {
            if ($current[$rel]['sha256'] -cne [string]$baseMap[$rel]) {
                $modified.Add($rel)
            } else {
                $unchanged++
            }
        } elseif ([IO.File]::Exists($diskPath)) {
            $bytes = [IO.File]::ReadAllBytes($diskPath)
            $sha = Get-TfSha256Hex -Bytes $bytes
            if ($sha -cne [string]$baseMap[$rel]) { $modified.Add($rel) } else { $unchanged++ }
        } else {
            $deleted.Add($rel)
        }
    }

    if ([string]$origin['copyMode'] -ne 'scaffold') {
        foreach ($rel in ($current.Keys | Sort-Object)) {
            if (-not $baseMap.Contains($rel)) {
                $added.Add($rel)
            }
        }
    }

    $driftCount = $modified.Count + $deleted.Count + $added.Count
    return [pscustomobject][ordered]@{
        status              = if ($driftCount -gt 0) { 'drift_detected' } else { 'clean' }
        hasOriginManifest   = $true
        projectRoot         = $projFull
        copyMode            = [string]$origin['copyMode']
        baseTemplateVersion = [string]$origin['templateVersion']
        baseTemplateSha     = [string]$origin['templateCommitSha']
        modifiedFiles       = @($modified)
        deletedFiles        = @($deleted)
        addedManagedFiles   = @($added)
        unchangedCount      = $unchanged
        driftCount          = $driftCount
        outboxTotal         = $outbox.Count
        outboxCounts        = $counts
    }
}

function New-DfTemplateImprovement {
    <#
    .SYNOPSIS
    Sanitizes and captures a template improvement into TEMPLATE-IMPROVEMENTS.md and data/template-feedback/outbox/.
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$ProjectRoot,
        [Parameter(Mandatory)][string]$Title,
        [Parameter(Mandatory)][string]$Category,
        [Parameter(Mandatory)][string]$Problem,
        [Parameter(Mandatory)][string]$Solution,
        [string]$Severity = 'p2',
        [string[]]$Files = @(),
        [string[]]$VerificationSteps = @(),
        [string]$OriginAlias,
        [string]$TemplateRoot,
        [switch]$IncludePatch,
        [switch]$DryRun
    )

    $projFull = Assert-TfLocalPath -Path $ProjectRoot -MustExist $true
    $cfg = Get-DfTemplateFeedbackConfig -ProjectRoot $projFull
    $origin = Read-TfOriginManifest -ProjectRoot $projFull

    if ([string]::IsNullOrWhiteSpace($Title) -or [string]::IsNullOrWhiteSpace($Problem) -or [string]::IsNullOrWhiteSpace($Solution)) {
        throw 'TEMPLATE_FEEDBACK_MISSING_REQUIRED_TEXT'
    }

    $resolvedTpl = Resolve-TfTemplateRoot -ProjectRoot $projFull -ExplicitTemplateRoot $TemplateRoot
    $touchedList = [Collections.Generic.List[string]]::new()
    if (@($Files).Count -gt 0) {
        foreach ($f in @($Files)) {
            if ([string]::IsNullOrWhiteSpace($f)) { continue }
            $touchedList.Add((Get-TfNormalizedRelPath -RelPath $f))
        }
    } elseif ($null -ne $origin) {
        $drift = Get-DfTemplateDrift -ProjectRoot $projFull
        foreach ($d in (@($drift.modifiedFiles) + @($drift.addedManagedFiles) + @($drift.deletedFiles))) {
            if (-not [string]::IsNullOrWhiteSpace([string]$d)) {
                $touchedList.Add([string]$d)
            }
        }
    }
    $touchedUnique = @($touchedList | Select-Object -Unique | Sort-Object)

    $alias = if (-not [string]::IsNullOrWhiteSpace($OriginAlias)) {
        $OriginAlias.Trim()
    } else {
        'proj-' + (Get-TfStringSha256Hex -Text (Split-Path -Leaf $projFull)).Substring(0, 8)
    }

    $baseVer = if ($null -ne $origin) { [string]$origin['templateVersion'] } else { (Resolve-TfOriginMetadata -RootDir $projFull).version }
    $baseSha = if ($null -ne $origin) { [string]$origin['templateCommitSha'] } else { (Resolve-TfOriginMetadata -RootDir $projFull).commitSha }

    $patchResult = if ($IncludePatch -and $touchedUnique.Count -gt 0) {
        Get-TfSanitizedUnifiedDiff -ProjectRoot $projFull -TouchedFiles $touchedUnique -TemplateRoot $resolvedTpl.path
    } else {
        [ordered]@{ patch = $null; mode = 'metadata_only' }
    }

    $nowUtc = [DateTime]::UtcNow.ToString('o')
    $dateStamp = [DateTime]::UtcNow.ToString('yyyyMMdd')
    $proposal = [ordered]@{
        schemaVersion       = 1
        id                  = "IMP-$dateStamp-00000000"
        createdAtUtc        = $nowUtc
        status              = 'local'
        originAlias         = $alias
        baseTemplateVersion = $baseVer
        baseTemplateSha     = $baseSha
        category            = $Category.Trim().ToLowerInvariant()
        severity            = $Severity.Trim().ToLowerInvariant()
        title               = $Title.Trim()
        problem             = $Problem.Trim()
        solution            = $Solution.Trim()
        verificationSteps   = @($VerificationSteps | Where-Object { -not [string]::IsNullOrWhiteSpace($_) } | ForEach-Object { $_.Trim() })
        touchedFiles        = @($touchedUnique)
        patchMode           = [string]$patchResult.mode
        sanitizedPatch      = $patchResult.patch
        contentSha256       = ''
    }

    $null = Test-DfTemplateFeedbackSanitized -Proposal $proposal -Config $cfg -OriginManifest $origin
    $contentHash = Get-TfProposalContentHash -Proposal $proposal
    $proposal['contentSha256'] = $contentHash
    $proposal['id'] = Assert-TfProposalId -Id ("IMP-$dateStamp-" + $contentHash.Substring(0, 8))

    $outboxPath = Resolve-TfContainedPath -BaseDir (Join-Path $projFull 'data/template-feedback/outbox') -FileName "$($proposal['id']).json"
    $journalPath = Join-Path $projFull 'TEMPLATE-IMPROVEMENTS.md'
    if (-not $DryRun) {
        Write-TfAtomicUtf8Lf -Path $outboxPath -Content ($proposal | ConvertTo-Json -Depth 6)
        $journalPath = Update-TfImprovementsJournal -ProjectRoot $projFull -Proposal $proposal
    }

    return [pscustomobject][ordered]@{
        status          = if ($DryRun) { 'dry_run' } else { 'captured' }
        id              = $proposal['id']
        category        = $proposal['category']
        severity        = $proposal['severity']
        patchMode       = $proposal['patchMode']
        touchedFiles    = @($proposal['touchedFiles'])
        contentSha256   = $contentHash
        outboxPath      = $outboxPath
        journalPath     = $journalPath
    }
}

function Get-TfInboxSnapshot {
    param([Parameter(Mandatory)][string]$TemplateRoot)

    $tplFull = Assert-TfLocalPath -Path $TemplateRoot -MustExist $true
    $inboxRoot = Join-Path $tplFull 'data/template-inbox'
    $allIds = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    $allHashes = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    $buckets = [ordered]@{
        pending  = [Collections.Generic.List[object]]::new()
        accepted = [Collections.Generic.List[object]]::new()
        rejected = [Collections.Generic.List[object]]::new()
    }

    foreach ($b in @('pending', 'accepted', 'rejected')) {
        $dir = Join-Path $inboxRoot $b
        if (-not [IO.Directory]::Exists($dir)) { continue }
        $checked = Assert-TfLocalPath -Path $dir -MustExist $true
        foreach ($f in (Get-ChildItem -LiteralPath $checked -Filter 'IMP-*.json' -File | Sort-Object Name)) {
            $obj = ([IO.File]::ReadAllText($f.FullName, $script:TfUtf8NoBom)) | ConvertFrom-Json -AsHashtable
            $obj['_bucket'] = $b
            $obj['_filePath'] = $f.FullName
            $buckets[$b].Add($obj)
            if ($obj.Contains('id')) { [void]$allIds.Add([string]$obj['id']) }
            if ($obj.Contains('contentSha256')) { [void]$allHashes.Add([string]$obj['contentSha256']) }
        }
    }

    return [ordered]@{
        templateRoot = $tplFull
        inboxRoot    = $inboxRoot
        allIds       = $allIds
        allHashes    = $allHashes
        buckets      = $buckets
    }
}

function Publish-DfTemplateFeedback {
    <#
    .SYNOPSIS
    Delivers unsent sanitized outbox proposals directly into a reachable TemplateRoot/data/template-inbox/pending/.
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$ProjectRoot,
        [string]$TemplateRoot,
        [string]$Id,
        [switch]$DryRun
    )

    $projFull = Assert-TfLocalPath -Path $ProjectRoot -MustExist $true
    $resolvedTpl = Resolve-TfTemplateRoot -ProjectRoot $projFull -ExplicitTemplateRoot $TemplateRoot
    if (-not $resolvedTpl.available) {
        throw 'TEMPLATE_ROOT_UNAVAILABLE'
    }

    $cfg = Get-DfTemplateFeedbackConfig -ProjectRoot $projFull
    $origin = Read-TfOriginManifest -ProjectRoot $projFull
    $outbox = @(Get-DfTemplateOutboxItems -ProjectRoot $projFull)
    $inbox = Get-TfInboxSnapshot -TemplateRoot $resolvedTpl.path

    $candidates = @($outbox | Where-Object {
        if (-not [string]::IsNullOrWhiteSpace($Id)) {
            [string]$_['id'] -ceq $Id
        } else {
            [string]$_['status'] -in @('local', 'exported')
        }
    })

    $pushedIds = [Collections.Generic.List[string]]::new()
    $skippedDupIds = [Collections.Generic.List[string]]::new()
    $pendingDir = Join-Path $inbox.inboxRoot 'pending'

    foreach ($item in $candidates) {
        $itemId = Assert-TfProposalId -Id ([string]$item['id'])
        $expectedHash = Get-TfProposalContentHash -Proposal $item
        if ($expectedHash -cne [string]$item['contentSha256']) {
            throw "TEMPLATE_FEEDBACK_HASH_MISMATCH:$itemId"
        }
        $null = Test-DfTemplateFeedbackSanitized -Proposal $item -Config $cfg -OriginManifest $origin

        if ($inbox.allIds.Contains($itemId) -or $inbox.allHashes.Contains($expectedHash)) {
            $skippedDupIds.Add($itemId)
            if (-not $DryRun -and [string]$item['status'] -cne 'pushed') {
                $localCopy = [ordered]@{}
                foreach ($k in $item.Keys) {
                    if ($k.StartsWith('_')) { continue }
                    $localCopy[$k] = $item[$k]
                }
                $localCopy['status'] = 'pushed'
                $localCopy['pushedAtUtc'] = [DateTime]::UtcNow.ToString('o')
                Write-TfAtomicUtf8Lf -Path ([string]$item['_filePath']) -Content ($localCopy | ConvertTo-Json -Depth 6)
                $null = Update-TfImprovementsJournal -ProjectRoot $projFull -Proposal $localCopy
            }
            continue
        }

        if (-not $DryRun) {
            $inboxPayload = [ordered]@{}
            foreach ($k in $item.Keys) {
                if ($k.StartsWith('_')) { continue }
                $inboxPayload[$k] = $item[$k]
            }
            $inboxPayload['status'] = 'pending'
            $inboxPayload['receivedAtUtc'] = [DateTime]::UtcNow.ToString('o')
            $pendingDest = Resolve-TfContainedPath -BaseDir $pendingDir -FileName "$itemId.json"
            Write-TfAtomicUtf8Lf -Path $pendingDest -Content ($inboxPayload | ConvertTo-Json -Depth 6)

            $localCopy = [ordered]@{}
            foreach ($k in $item.Keys) {
                if ($k.StartsWith('_')) { continue }
                $localCopy[$k] = $item[$k]
            }
            $localCopy['status'] = 'pushed'
            $localCopy['pushedAtUtc'] = $inboxPayload['receivedAtUtc']
            Write-TfAtomicUtf8Lf -Path ([string]$item['_filePath']) -Content ($localCopy | ConvertTo-Json -Depth 6)
            $null = Update-TfImprovementsJournal -ProjectRoot $projFull -Proposal $localCopy
        }
        [void]$inbox.allIds.Add($itemId)
        [void]$inbox.allHashes.Add($expectedHash)
        $pushedIds.Add($itemId)
    }

    return [pscustomobject][ordered]@{
        status               = if ($DryRun) { 'dry_run' } else { 'pushed' }
        templateRoot         = $resolvedTpl.path
        pushedCount          = $pushedIds.Count
        pushedIds            = @($pushedIds)
        skippedDuplicates    = @($skippedDupIds)
    }
}

function Export-DfTemplateFeedbackBundle {
    <#
    .SYNOPSIS
    Exports outbox improvements into a portable ZIP bundle + .sha256.json sidecar (and optional ECDSA P-256 .sig.json) for cross-machine delivery.
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$ProjectRoot,
        [Parameter(Mandatory)][string]$OutPath,
        [string]$SigningKeyPath,
        [string]$Signer = 'operator',
        [switch]$IncludePushed,
        [switch]$DryRun
    )

    $projFull = Assert-TfLocalPath -Path $ProjectRoot -MustExist $true
    $outFull = Assert-TfLocalPath -Path $OutPath -MustExist $false
    $cfg = Get-DfTemplateFeedbackConfig -ProjectRoot $projFull
    $origin = Read-TfOriginManifest -ProjectRoot $projFull
    $outbox = @(Get-DfTemplateOutboxItems -ProjectRoot $projFull)

    $selected = @($outbox | Where-Object {
        if ($IncludePushed) { $true } else { [string]$_['status'] -in @('local', 'exported') }
    })
    if ($selected.Count -eq 0) {
        throw 'TEMPLATE_FEEDBACK_OUTBOX_EMPTY'
    }

    $manifestEntries = [Collections.Generic.List[object]]::new()
    $cleanPayloads = [ordered]@{}
    foreach ($item in $selected) {
        $itemId = Assert-TfProposalId -Id ([string]$item['id'])
        $expectedHash = Get-TfProposalContentHash -Proposal $item
        if ($expectedHash -cne [string]$item['contentSha256']) {
            throw "TEMPLATE_FEEDBACK_HASH_MISMATCH:$itemId"
        }
        $null = Test-DfTemplateFeedbackSanitized -Proposal $item -Config $cfg -OriginManifest $origin

        $clean = [ordered]@{}
        foreach ($k in $item.Keys) {
            if ($k.StartsWith('_')) { continue }
            $clean[$k] = $item[$k]
        }
        $clean['status'] = 'exported'
        $json = (($clean | ConvertTo-Json -Depth 6) -replace "`r`n", "`n").TrimEnd() + "`n"
        $bytes = $script:TfUtf8NoBom.GetBytes($json)
        $entryPath = "proposals/$itemId.json"
        $cleanPayloads[$entryPath] = [ordered]@{ bytes = $bytes; clean = $clean; localPath = [string]$item['_filePath'] }
        $manifestEntries.Add([ordered]@{
            id            = $itemId
            path          = $entryPath
            sha256        = Get-TfSha256Hex -Bytes $bytes
            bytes         = $bytes.LongLength
            contentSha256 = $expectedHash
        })
    }

    $manifest = [ordered]@{
        schemaVersion = 1
        bundleKind    = 'df-template-feedback-v1'
        createdAtUtc  = [DateTime]::UtcNow.ToString('o')
        itemCount     = $manifestEntries.Count
        entries       = @($manifestEntries)
    }

    if (-not $DryRun) {
        $outDir = Split-Path -Parent $outFull
        if (-not [IO.Directory]::Exists($outDir)) { [void][IO.Directory]::CreateDirectory($outDir) }
        $tmpZip = Join-Path $outDir ('.tf-bundle-' + [guid]::NewGuid().ToString('N') + '.zip')
        try {
            $zip = [IO.Compression.ZipFile]::Open($tmpZip, [IO.Compression.ZipArchiveMode]::Create, $script:TfUtf8Zip)
            try {
                foreach ($ep in $cleanPayloads.Keys) {
                    $entry = $zip.CreateEntry($ep, [IO.Compression.CompressionLevel]::Optimal)
                    $s = $entry.Open()
                    try {
                        $b = $cleanPayloads[$ep]['bytes']
                        $s.Write($b, 0, $b.Length)
                    } finally { $s.Dispose() }
                }
                $manJson = (($manifest | ConvertTo-Json -Depth 6) -replace "`r`n", "`n").TrimEnd() + "`n"
                $manBytes = $script:TfUtf8NoBom.GetBytes($manJson)
                $mEntry = $zip.CreateEntry('bundle-manifest.json', [IO.Compression.CompressionLevel]::Optimal)
                $ms = $mEntry.Open()
                try {
                    $ms.Write($manBytes, 0, $manBytes.Length)
                } finally { $ms.Dispose() }
            } finally {
                $zip.Dispose()
            }

            $zipBytes = [IO.File]::ReadAllBytes($tmpZip)
            $zipHash = Get-TfSha256Hex -Bytes $zipBytes
            [IO.File]::Move($tmpZip, $outFull, $true)

            $sidecar = [ordered]@{
                schemaVersion = 1
                fileName      = (Split-Path -Leaf $outFull)
                sha256        = $zipHash
                bytes         = $zipBytes.LongLength
                itemCount     = $manifestEntries.Count
            }
            Write-TfAtomicUtf8Lf -Path "$outFull.sha256.json" -Content ($sidecar | ConvertTo-Json -Depth 4)

            if (-not [string]::IsNullOrWhiteSpace($SigningKeyPath)) {
                Import-Module (Join-Path $PSScriptRoot 'StudioSigning.psm1') -Force
                $sigRes = New-DfArtifactSignature -ArtifactPath $outFull -PrivateKeyPath $SigningKeyPath -Signer $Signer
                $script:LastBundleSig = $sigRes
            } else {
                $script:LastBundleSig = $null
            }

            foreach ($ep in $cleanPayloads.Keys) {
                $c = $cleanPayloads[$ep]['clean']
                $lp = $cleanPayloads[$ep]['localPath']
                $orig = ([IO.File]::ReadAllText($lp, $script:TfUtf8NoBom)) | ConvertFrom-Json -AsHashtable
                if ([string]$orig['status'] -ceq 'local') {
                    $orig['status'] = 'exported'
                    $orig['exportedAtUtc'] = [DateTime]::UtcNow.ToString('o')
                    Write-TfAtomicUtf8Lf -Path $lp -Content ($orig | ConvertTo-Json -Depth 6)
                    $null = Update-TfImprovementsJournal -ProjectRoot $projFull -Proposal $orig
                }
            }
        } finally {
            if (Test-Path -LiteralPath $tmpZip) {
                Remove-Item -LiteralPath $tmpZip -Force -ErrorAction SilentlyContinue
            }
        }
    }

    $signedFlag = (-not $DryRun -and $null -ne $script:LastBundleSig)
    $sigPathOut = if ($signedFlag) { [string]$script:LastBundleSig.signaturePath } else { $null }
    $sigFpOut = if ($signedFlag) { [string]$script:LastBundleSig.keyFingerprintSha256 } else { $null }
    $script:LastBundleSig = $null

    return [pscustomobject][ordered]@{
        status               = if ($DryRun) { 'dry_run' } else { 'exported' }
        bundlePath           = $outFull
        sidecarPath          = "$outFull.sha256.json"
        signed               = $signedFlag
        signaturePath        = $sigPathOut
        keyFingerprintSha256 = $sigFpOut
        itemCount            = $manifestEntries.Count
        itemIds              = @($manifestEntries | ForEach-Object { $_['id'] })
    }
}

function Import-DfTemplateFeedbackBundle {
    <#
    .SYNOPSIS
    Safely imports a portable template feedback ZIP bundle into TemplateRoot/data/template-inbox/pending/ with optional ECDSA P-256 signature verification.
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$TemplateRoot,
        [Parameter(Mandatory)][string]$BundlePath,
        [string]$PublicKeyPath,
        [string]$ExpectedKeyFingerprint,
        [switch]$RequirePinnedKey,
        [switch]$DryRun
    )

    $tplFull = Assert-TfLocalPath -Path $TemplateRoot -MustExist $true
    $zipFull = Assert-TfLocalPath -Path $BundlePath -MustExist $true
    $sidecarPath = "$zipFull.sha256.json"
    if (-not [IO.File]::Exists($sidecarPath)) {
        throw 'TEMPLATE_BUNDLE_SIDECAR_MISSING'
    }
    $checkedSidecar = Assert-TfLocalPath -Path $sidecarPath -MustExist $true
    $sidecarObj = ([IO.File]::ReadAllText($checkedSidecar, $script:TfUtf8NoBom)) | ConvertFrom-Json -AsHashtable
    $zipRawBytes = [IO.File]::ReadAllBytes($zipFull)
    $actualZipSha = Get-TfSha256Hex -Bytes $zipRawBytes
    if ($actualZipSha -cne [string]$sidecarObj['sha256']) {
        throw 'TEMPLATE_BUNDLE_SHA_MISMATCH'
    }

    $sigSidecarPath = "$zipFull.sig.json"
    $needsSig = $RequirePinnedKey -or (-not [string]::IsNullOrWhiteSpace($PublicKeyPath)) -or (-not [string]::IsNullOrWhiteSpace($ExpectedKeyFingerprint)) -or [IO.File]::Exists($sigSidecarPath)
    $signatureTrust = 'UNSIGNED'
    if ($needsSig) {
        if (-not [IO.File]::Exists($sigSidecarPath)) {
            throw 'TEMPLATE_BUNDLE_SIGNATURE_MISSING'
        }
        Import-Module (Join-Path $PSScriptRoot 'StudioSigning.psm1') -Force
        $verArgs = @{
            ArtifactPath  = $zipFull
            SignaturePath = $sigSidecarPath
        }
        if (-not [string]::IsNullOrWhiteSpace($PublicKeyPath)) { $verArgs['ExpectedPublicKeyPath'] = $PublicKeyPath }
        if (-not [string]::IsNullOrWhiteSpace($ExpectedKeyFingerprint)) { $verArgs['ExpectedKeyFingerprint'] = $ExpectedKeyFingerprint }
        if ($RequirePinnedKey) { $verArgs['RequirePinnedKey'] = $true }
        $sigVer = Test-DfArtifactSignature @verArgs
        $signatureTrust = [string]$sigVer.signatureTrust
    }

    $cfg = Get-DfTemplateFeedbackConfig -ProjectRoot $tplFull
    $maxEntries = [int]$cfg['maxZipEntries']
    $maxBundleBytes = [long]$cfg['maxBundleBytes']
    $maxZipRatio = [double]$cfg['maxZipRatio']

    $entriesData = [ordered]@{}
    $zip = [IO.Compression.ZipFile]::OpenRead($zipFull)
    try {
        if ($zip.Entries.Count -gt $maxEntries) {
            throw "TEMPLATE_ZIP_LIMIT_EXCEEDED:entries=$($zip.Entries.Count)"
        }
        [long]$totalBytes = 0
        foreach ($e in $zip.Entries) {
            $eName = $e.FullName.Replace('\', '/')
            if ($eName.EndsWith('/')) { continue }
            if ($eName.StartsWith('/') -or $eName.Contains('..') -or $eName.Contains(':') -or $eName -match '//') {
                throw "TEMPLATE_ZIP_SLIP:$eName"
            }
            if ($e.Length -gt $maxBundleBytes) {
                throw "TEMPLATE_ZIP_LIMIT_EXCEEDED:entry_size=$($e.Length)"
            }
            $compSize = [Math]::Max([long]1, [long]$e.CompressedLength)
            if (($e.Length / $compSize) -gt $maxZipRatio) {
                throw "TEMPLATE_ZIP_BOMB_RATIO:$eName"
            }

            $ms = [IO.MemoryStream]::new()
            $es = $e.Open()
            try {
                $buf = [byte[]]::new(8192)
                while (($read = $es.Read($buf, 0, $buf.Length)) -gt 0) {
                    $totalBytes += $read
                    if ($totalBytes -gt $maxBundleBytes) {
                        throw "TEMPLATE_ZIP_LIMIT_EXCEEDED:total_bytes>$maxBundleBytes"
                    }
                    $ms.Write($buf, 0, $read)
                }
            } finally {
                $es.Dispose()
            }
            $bytes = $ms.ToArray()
            $ms.Dispose()
            $entriesData[$eName] = $bytes
        }
    } finally {
        $zip.Dispose()
    }

    if (-not $entriesData.Contains('bundle-manifest.json')) {
        throw 'TEMPLATE_BUNDLE_MANIFEST_MISSING'
    }
    $manifest = ($script:TfUtf8NoBom.GetString($entriesData['bundle-manifest.json'])) | ConvertFrom-Json -AsHashtable
    $inbox = Get-TfInboxSnapshot -TemplateRoot $tplFull
    $pendingDir = Join-Path $inbox.inboxRoot 'pending'

    $importedIds = [Collections.Generic.List[string]]::new()
    $skippedDupIds = [Collections.Generic.List[string]]::new()

    foreach ($me in @($manifest['entries'])) {
        $ep = [string]$me['path']
        if (-not $entriesData.Contains($ep)) { throw "TEMPLATE_BUNDLE_ENTRY_MISSING:$ep" }
        $bytes = $entriesData[$ep]
        if ((Get-TfSha256Hex -Bytes $bytes) -cne [string]$me['sha256']) {
            throw "TEMPLATE_BUNDLE_ENTRY_SHA_MISMATCH:$ep"
        }
        $prop = ($script:TfUtf8NoBom.GetString($bytes)) | ConvertFrom-Json -AsHashtable
        $pidStr = Assert-TfProposalId -Id ([string]$prop['id'])
        $expectedHash = Get-TfProposalContentHash -Proposal $prop
        if ($expectedHash -cne [string]$prop['contentSha256']) {
            throw "TEMPLATE_FEEDBACK_HASH_MISMATCH:$pidStr"
        }
        $null = Test-DfTemplateFeedbackSanitized -Proposal $prop -Config $cfg

        if ($inbox.allIds.Contains($pidStr) -or $inbox.allHashes.Contains($expectedHash)) {
            $skippedDupIds.Add($pidStr)
            continue
        }

        if (-not $DryRun) {
            $prop['status'] = 'pending'
            $prop['receivedAtUtc'] = [DateTime]::UtcNow.ToString('o')
            $pendingDest = Resolve-TfContainedPath -BaseDir $pendingDir -FileName "$pidStr.json"
            Write-TfAtomicUtf8Lf -Path $pendingDest -Content ($prop | ConvertTo-Json -Depth 6)
        }
        [void]$inbox.allIds.Add($pidStr)
        [void]$inbox.allHashes.Add($expectedHash)
        $importedIds.Add($pidStr)
    }

    return [pscustomobject][ordered]@{
        status            = if ($DryRun) { 'dry_run' } else { 'imported' }
        templateRoot      = $tplFull
        signatureTrust    = $signatureTrust
        importedCount     = $importedIds.Count
        importedIds       = @($importedIds)
        skippedDuplicates = @($skippedDupIds)
    }
}

function Get-DfTemplateInbox {
    <#
    .SYNOPSIS
    Lists, shows, or cryptographically validates items in TemplateRoot/data/template-inbox/.
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$TemplateRoot,
        [ValidateSet('list', 'show', 'validate')][string]$Action = 'list',
        [string]$Id,
        [ValidateSet('pending', 'accepted', 'rejected', 'all')][string]$Bucket = 'pending'
    )

    $snap = Get-TfInboxSnapshot -TemplateRoot $TemplateRoot
    $cfg = Get-DfTemplateFeedbackConfig -ProjectRoot $snap.templateRoot

    if ($Action -eq 'show' -or $Action -eq 'validate') {
        if ([string]::IsNullOrWhiteSpace($Id)) { throw 'TEMPLATE_INBOX_ID_REQUIRED' }
        $found = $null
        foreach ($b in @('pending', 'accepted', 'rejected')) {
            foreach ($item in $snap.buckets[$b]) {
                if ([string]$item['id'] -ceq $Id) { $found = $item; break }
            }
            if ($null -ne $found) { break }
        }
        if ($null -eq $found) { throw "TEMPLATE_INBOX_NOT_FOUND:$Id" }

        $expectedHash = Get-TfProposalContentHash -Proposal $found
        if ($expectedHash -cne [string]$found['contentSha256']) {
            throw "TEMPLATE_FEEDBACK_HASH_MISMATCH:$Id"
        }
        $null = Test-DfTemplateFeedbackSanitized -Proposal $found -Config $cfg

        $clean = [ordered]@{}
        foreach ($k in $found.Keys) {
            if ($k.StartsWith('_')) { continue }
            $clean[$k] = $found[$k]
        }
        if ($Action -eq 'validate') {
            return [pscustomobject][ordered]@{
                status        = 'valid'
                id            = $Id
                bucket        = [string]$found['_bucket']
                contentSha256 = $expectedHash
                sanitized     = $true
            }
        }
        return [pscustomobject][ordered]@{
            status = 'found'
            bucket = [string]$found['_bucket']
            item   = $clean
        }
    }

    $bucketNames = if ($Bucket -eq 'all') { @('pending', 'accepted', 'rejected') } else { @($Bucket) }
    $summaries = [Collections.Generic.List[object]]::new()
    foreach ($b in $bucketNames) {
        foreach ($item in $snap.buckets[$b]) {
            $summaries.Add([ordered]@{
                id                  = [string]$item['id']
                bucket              = $b
                category            = [string]$item['category']
                severity            = [string]$item['severity']
                title               = [string]$item['title']
                originAlias         = [string]$item['originAlias']
                baseTemplateVersion = [string]$item['baseTemplateVersion']
                touchedFiles        = @($item['touchedFiles'])
                createdAtUtc        = [string]$item['createdAtUtc']
            })
        }
    }

    return [pscustomobject][ordered]@{
        status = 'ok'
        counts = [ordered]@{
            pending  = $snap.buckets['pending'].Count
            accepted = $snap.buckets['accepted'].Count
            rejected = $snap.buckets['rejected'].Count
        }
        items = @($summaries)
    }
}

function Approve-DfTemplateInboxItem {
    <#
    .SYNOPSIS
    Validates and moves a pending inbox proposal to accepted/ and writes a ready task-brief.md under data/template-inbox/accepted/.
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$TemplateRoot,
        [Parameter(Mandatory)][string]$Id,
        [string]$TaskId,
        [switch]$DryRun
    )

    $Id = Assert-TfProposalId -Id $Id
    $snap = Get-TfInboxSnapshot -TemplateRoot $TemplateRoot
    $cfg = Get-DfTemplateFeedbackConfig -ProjectRoot $snap.templateRoot
    $found = $null
    foreach ($item in $snap.buckets['pending']) {
        if ([string]$item['id'] -ceq $Id) { $found = $item; break }
    }
    if ($null -eq $found) { throw "TEMPLATE_INBOX_PENDING_NOT_FOUND:$Id" }

    $expectedHash = Get-TfProposalContentHash -Proposal $found
    if ($expectedHash -cne [string]$found['contentSha256']) {
        throw "TEMPLATE_FEEDBACK_HASH_MISMATCH:$Id"
    }
    $null = Test-DfTemplateFeedbackSanitized -Proposal $found -Config $cfg

    $acceptedDir = Join-Path $snap.inboxRoot 'accepted'
    $destJson = Resolve-TfContainedPath -BaseDir $acceptedDir -FileName "$Id.json"
    $briefPath = Resolve-TfContainedPath -BaseDir $acceptedDir -FileName "$Id.task-brief.md"

    if (-not $DryRun) {
        $acceptedObj = [ordered]@{}
        foreach ($k in $found.Keys) {
            if ($k.StartsWith('_')) { continue }
            $acceptedObj[$k] = $found[$k]
        }
        $acceptedObj['status'] = 'accepted'
        $acceptedObj['acceptedAtUtc'] = [DateTime]::UtcNow.ToString('o')
        if (-not [string]::IsNullOrWhiteSpace($TaskId)) {
            $acceptedObj['assignedTaskId'] = $TaskId.Trim()
        }

        Write-TfAtomicUtf8Lf -Path $destJson -Content ($acceptedObj | ConvertTo-Json -Depth 6)

        $filesBullets = if (@($acceptedObj['touchedFiles']).Count -gt 0) {
            (@($acceptedObj['touchedFiles'] | ForEach-Object { "- ``$_``" }) -join "`n")
        } else {
            '- To be scoped in PR worktree'
        }
        $stepsBullets = if (@($acceptedObj['verificationSteps']).Count -gt 0) {
            (@($acceptedObj['verificationSteps'] | ForEach-Object { "- $_" }) -join "`n")
        } else {
            '- Run targeted regression suite and `scripts/quality-gate.ps1`'
        }
        $taskLine = if (-not [string]::IsNullOrWhiteSpace($TaskId)) { $TaskId.Trim() } else { 'T-NNN' }
        $patchSection = if (-not [string]::IsNullOrWhiteSpace([string]$acceptedObj['sanitizedPatch'])) {
            @('', '## Reference Patch', '', '```diff', [string]$acceptedObj['sanitizedPatch'], '```') -join "`n"
        } else {
            ''
        }
        $brief = @(
            "# Upstream Template Proposal: $Id — $([string]$acceptedObj['title'])",
            '',
            "- **Assigned Task:** ``$taskLine``",
            "- **Origin / Base:** ``$([string]$acceptedObj['originAlias'])`` / ``$([string]$acceptedObj['baseTemplateVersion'])``",
            "- **Category / Severity:** ``$([string]$acceptedObj['category'])`` / ``$([string]$acceptedObj['severity'])``",
            "- **Content SHA-256:** ``$expectedHash``",
            '',
            '## Problem',
            '',
            [string]$acceptedObj['problem'],
            '',
            '## Proposed Solution',
            '',
            [string]$acceptedObj['solution'],
            '',
            '## Scope Files (`Зона файлов`)',
            '',
            $filesBullets,
            '',
            '## Verification Criteria',
            '',
            $stepsBullets
        ) -join "`n"
        $brief += $patchSection + "`n"
        Write-TfAtomicUtf8Lf -Path $briefPath -Content $brief

        $srcFile = [string]$found['_filePath']
        if ([IO.File]::Exists($srcFile)) { [IO.File]::Delete($srcFile) }
    }

    return [pscustomobject][ordered]@{
        status         = if ($DryRun) { 'dry_run' } else { 'accepted' }
        id             = $Id
        assignedTaskId = if ([string]::IsNullOrWhiteSpace($TaskId)) { $null } else { $TaskId.Trim() }
        acceptedPath   = $destJson
        taskBriefPath  = $briefPath
    }
}

function Deny-DfTemplateInboxItem {
    <#
    .SYNOPSIS
    Moves a pending inbox proposal to rejected/ with an explicit rejectionReason.
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$TemplateRoot,
        [Parameter(Mandatory)][string]$Id,
        [Parameter(Mandatory)][string]$Reason,
        [switch]$DryRun
    )

    if ([string]::IsNullOrWhiteSpace($Reason)) {
        throw 'TEMPLATE_INBOX_REJECT_REASON_REQUIRED'
    }
    $Id = Assert-TfProposalId -Id $Id
    $snap = Get-TfInboxSnapshot -TemplateRoot $TemplateRoot
    $found = $null
    foreach ($item in $snap.buckets['pending']) {
        if ([string]$item['id'] -ceq $Id) { $found = $item; break }
    }
    if ($null -eq $found) { throw "TEMPLATE_INBOX_PENDING_NOT_FOUND:$Id" }

    $rejectedDir = Join-Path $snap.inboxRoot 'rejected'
    $destJson = Resolve-TfContainedPath -BaseDir $rejectedDir -FileName "$Id.json"
    if (-not $DryRun) {
        $rejObj = [ordered]@{}
        foreach ($k in $found.Keys) {
            if ($k.StartsWith('_')) { continue }
            $rejObj[$k] = $found[$k]
        }
        $rejObj['status'] = 'rejected'
        $rejObj['rejectedAtUtc'] = [DateTime]::UtcNow.ToString('o')
        $rejObj['rejectionReason'] = $Reason.Trim()
        Write-TfAtomicUtf8Lf -Path $destJson -Content ($rejObj | ConvertTo-Json -Depth 6)

        $srcFile = [string]$found['_filePath']
        if ([IO.File]::Exists($srcFile)) { [IO.File]::Delete($srcFile) }
    }

    return [pscustomobject][ordered]@{
        status          = if ($DryRun) { 'dry_run' } else { 'rejected' }
        id              = $Id
        rejectionReason = $Reason.Trim()
        rejectedPath    = $destJson
    }
}

function Get-DfTemplateDoctorSummary {
    <#
    .SYNOPSIS
    Returns non-blocking templateFeedback diagnostics for df doctor.
    #>
    [CmdletBinding()]
    param([Parameter(Mandatory)][string]$ProjectRoot)

    $projFull = Assert-TfLocalPath -Path $ProjectRoot -MustExist $true
    $origin = Read-TfOriginManifest -ProjectRoot $projFull
    if ($null -ne $origin) {
        $drift = Get-DfTemplateDrift -ProjectRoot $projFull
        return [ordered]@{
            pass             = $true
            mode             = 'copy'
            copyMode         = $drift.copyMode
            baseVersion      = $drift.baseTemplateVersion
            driftCount       = $drift.driftCount
            outboxTotal      = $drift.outboxTotal
            outboxLocal      = $drift.outboxCounts['local']
            outboxExported   = $drift.outboxCounts['exported']
            outboxPushed     = $drift.outboxCounts['pushed']
        }
    }

    $snap = Get-TfInboxSnapshot -TemplateRoot $projFull
    return [ordered]@{
        pass              = $true
        mode              = 'canonical'
        pendingInboxCount = $snap.buckets['pending'].Count
        acceptedCount     = $snap.buckets['accepted'].Count
        rejectedCount     = $snap.buckets['rejected'].Count
    }
}

function Get-DfTemplateUpdates {
    <#
    .SYNOPSIS
    Performs a 3-way check (origin base vs local disk vs latest TemplateRoot) to classify safe fast-forward updates, local-only edits, and conflicts.
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$ProjectRoot,
        [string]$TemplateRoot
    )

    return (Get-TfUpdatePlan -ProjectRoot $ProjectRoot -TemplateRoot $TemplateRoot).summary
}

function Get-TfUpdatePlan {
    param(
        [Parameter(Mandatory)][string]$ProjectRoot,
        [string]$TemplateRoot
    )

    $projFull = Assert-TfLocalPath -Path $ProjectRoot -MustExist $true
    $origin = Read-TfOriginManifest -ProjectRoot $projFull
    if ($null -eq $origin) {
        throw 'TEMPLATE_ORIGIN_MISSING'
    }
    $resolvedTpl = Resolve-TfTemplateRoot -ProjectRoot $projFull -ExplicitTemplateRoot $TemplateRoot
    if (-not $resolvedTpl.available) {
        throw 'TEMPLATE_ROOT_UNAVAILABLE'
    }

    $cfg = Get-DfTemplateFeedbackConfig -ProjectRoot $projFull
    $latestMeta = Resolve-TfOriginMetadata -RootDir $resolvedTpl.path
    $localCurrent = Get-TfManagedDiskFiles -RootDir $projFull -Config $cfg
    $latestManaged = Get-TfManagedDiskFiles -RootDir $resolvedTpl.path -Config $cfg -WithGitBlob
    $latestMeta.commitSha = Get-TfManagedRevision -RootDir $resolvedTpl.path -CommitSha $latestMeta.commitSha -Config $cfg -Managed $latestManaged -OriginManifest $origin
    $baseMap = $origin['managedFiles']

    $allPaths = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    foreach ($k in $baseMap.Keys) { [void]$allPaths.Add([string]$k) }
    foreach ($k in $latestManaged.Keys) {
        # For scaffold workspaces, track files already in baseMap or present under managed paths.
        if ([string]$origin['copyMode'] -ne 'scaffold' -or $baseMap.Contains([string]$k)) {
            [void]$allPaths.Add([string]$k)
        }
    }

    $unchanged = [Collections.Generic.List[string]]::new()
    $fastForward = [Collections.Generic.List[string]]::new()
    $newInTemplate = [Collections.Generic.List[string]]::new()
    $localOnlyModified = [Collections.Generic.List[string]]::new()
    $conflicts = [Collections.Generic.List[string]]::new()
    $safeRemovals = [Collections.Generic.List[string]]::new()
    $removeConflicts = [Collections.Generic.List[string]]::new()

    foreach ($rel in ($allPaths | Sort-Object)) {
        $inBase = $baseMap.Contains($rel)
        $baseSha = if ($inBase) { [string]$baseMap[$rel] } else { $null }

        $localDisk = Join-Path $projFull ($rel.Replace('/', '\'))
        $inLocal = $localCurrent.Contains($rel) -or [IO.File]::Exists($localDisk)
        $localSha = if ($localCurrent.Contains($rel)) {
            [string]$localCurrent[$rel]['sha256']
        } elseif ([IO.File]::Exists($localDisk)) {
            Get-TfSha256Hex -Bytes ([IO.File]::ReadAllBytes($localDisk))
        } else {
            $null
        }

        $inLatest = $latestManaged.Contains($rel)
        $latestSha = if ($inLatest) { [string]$latestManaged[$rel]['sha256'] } else { $null }

        if ($inBase -and $inLatest) {
            $localMatchesBase = $inLocal -and ($localSha -ceq $baseSha)
            $latestMatchesBase = ($latestSha -ceq $baseSha)
            if ($localMatchesBase -and $latestMatchesBase) {
                $unchanged.Add($rel)
            } elseif ($localMatchesBase -and -not $latestMatchesBase) {
                $fastForward.Add($rel)
            } elseif (-not $localMatchesBase -and $latestMatchesBase) {
                $localOnlyModified.Add($rel)
            } elseif ($inLocal -and ($localSha -ceq $latestSha)) {
                # Converged independently to the exact same bytes.
                $fastForward.Add($rel)
            } else {
                $conflicts.Add($rel)
            }
        } elseif (-not $inBase -and $inLatest) {
            if (-not $inLocal) {
                $newInTemplate.Add($rel)
            } elseif ($localSha -cne $latestSha) {
                $conflicts.Add($rel)
            } else {
                $fastForward.Add($rel)
            }
        } elseif ($inBase -and -not $inLatest) {
            if ($inLocal -and ($localSha -ceq $baseSha)) {
                $safeRemovals.Add($rel)
            } elseif ($inLocal) {
                $removeConflicts.Add($rel)
            } else {
                $safeRemovals.Add($rel)
            }
        }
    }

    $hasConflicts = ($conflicts.Count -gt 0)
    $hasUpdates = ($fastForward.Count -gt 0 -or $newInTemplate.Count -gt 0 -or $safeRemovals.Count -gt 0)
    $status = if ($hasConflicts) { 'conflicts_detected' } elseif ($hasUpdates) { 'updates_available' } else { 'up_to_date' }

    $summary = [pscustomobject][ordered]@{
        status              = $status
        projectRoot         = $projFull
        templateRoot        = $resolvedTpl.path
        baseVersion         = [string]$origin['templateVersion']
        baseCommitSha       = [string]$origin['templateCommitSha']
        latestVersion       = $latestMeta.version
        latestCommitSha     = $latestMeta.commitSha
        hasUpdates          = $hasUpdates
        hasConflicts        = $hasConflicts
        unchangedCount      = $unchanged.Count
        fastForward         = @($fastForward)
        newInTemplate       = @($newInTemplate)
        localOnlyModified   = @($localOnlyModified)
        conflicts           = @($conflicts)
        safeRemovals        = @($safeRemovals)
        removeConflicts     = @($removeConflicts)
    }
    # Internal only: bind decisions to the measured files, without publishing
    # the manifest or file paths in the preview.
    return @{ summary = $summary; sourceFiles = $latestManaged; origin = $origin }
}

function Invoke-DfTemplateUpgrade {
    <#
    .SYNOPSIS
    Applies safe fast-forward template updates and new files with a pre-upgrade rollback snapshot, preserving local improvements and failing closed on conflicts.
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$ProjectRoot,
        [string]$TemplateRoot,
        [switch]$PruneRemoved,
        [switch]$DryRun
    )

    $plan = Get-TfUpdatePlan -ProjectRoot $ProjectRoot -TemplateRoot $TemplateRoot
    $check = $plan.summary
    if (@($check.conflicts).Count -gt 0 -or ($PruneRemoved -and @($check.removeConflicts).Count -gt 0)) {
        throw ("TEMPLATE_UPGRADE_CONFLICTS:" + ((@($check.conflicts) + @($check.removeConflicts)) -join ','))
    }

    $applyPrune = @(if ($PruneRemoved) { $check.safeRemovals })
    if (@($check.fastForward).Count -eq 0 -and @($check.newInTemplate).Count -eq 0 -and $applyPrune.Count -eq 0) {
        return [pscustomobject][ordered]@{
            status            = 'up_to_date'
            projectRoot       = $check.projectRoot
            templateVersion   = $check.latestVersion
            backupId          = $null
            updatedFiles      = @()
            addedFiles        = @()
            removedFiles      = @()
            preservedLocal    = @($check.localOnlyModified)
        }
    }

    $projFull = $check.projectRoot
    $backupId = 'UPG-' + [DateTime]::UtcNow.ToString('yyyyMMdd-HHmmss') + '-' + ([guid]::NewGuid().ToString('N').Substring(0, 4))
    $backupDir = Join-Path $projFull ("data/template-feedback/upgrade-backups/$backupId")

    if (-not $DryRun) {
        Install-TfUpdatePlan -Plan $plan -ApplyPrune $applyPrune -BackupId $backupId -BackupDir $backupDir
    }

    return [pscustomobject][ordered]@{
        status          = if ($DryRun) { 'dry_run' } else { 'upgraded' }
        projectRoot     = $projFull
        fromVersion     = $check.baseVersion
        toVersion       = $check.latestVersion
        backupId        = if ($DryRun) { $null } else { $backupId }
        updatedFiles    = @($check.fastForward)
        addedFiles      = @($check.newInTemplate)
        removedFiles    = @($applyPrune)
        preservedLocal  = @($check.localOnlyModified)
    }
}

function Install-TfUpdatePlan {
    param(
        [Parameter(Mandatory)][System.Collections.IDictionary]$Plan,
        [Parameter(Mandatory)][AllowEmptyCollection()][string[]]$ApplyPrune,
        [Parameter(Mandatory)][string]$BackupId,
        [Parameter(Mandatory)][string]$BackupDir
    )

    $check = $Plan.summary
    $projFull = $check.projectRoot
    $originPath = Join-Path $projFull '.df-template-origin.json'
    $originObj = $Plan.origin
    $latestManaged = $Plan.sourceFiles
    $revision = $check.latestCommitSha
    $staged = [ordered]@{}
    try {
        # Prepare every payload on the destination volume before touching any
        # target. Use the original decision and hashes, never a second tree scan.
        foreach ($rel in (@($check.fastForward) + @($check.newInTemplate))) {
            $tmp = Join-Path $projFull ('.tf-upg-' + [guid]::NewGuid().ToString('N'))
            $inputStream = [IO.File]::OpenRead($latestManaged[$rel]['fullPath'])
            try {
                $output = [IO.File]::Open($tmp, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
                try {
                    $staged[$rel] = $tmp
                    $inputStream.CopyTo($output)
                } finally { $output.Dispose() }
            } finally { $inputStream.Dispose() }
            Assert-TfSnapshotFile -Path $tmp -ExpectedSha256 $latestManaged[$rel]['sha256']
        }
        foreach ($rel in $ApplyPrune) {
            $inputPath = Join-Path $check.templateRoot $rel
            Assert-TfSnapshotFile -Path $inputPath -ExpectAbsent
        }

        [void][IO.Directory]::CreateDirectory($backupDir)
        $originRaw = [IO.File]::ReadAllText($originPath, $script:TfUtf8NoBom)
        Write-TfAtomicUtf8Lf -Path (Join-Path $backupDir 'origin.prev.json') -Content $originRaw

        $backedUp = [Collections.Generic.List[string]]::new()
        $preUpgradeHashes = [ordered]@{}
        $expectedPostHashes = [ordered]@{}
        foreach ($rel in (@($check.fastForward) + @($applyPrune))) {
            $localFile = Join-Path $projFull ($rel.Replace('/', '\'))
            if ([IO.File]::Exists($localFile)) {
                $bakTarget = Join-Path $backupDir ('files\' + $rel.Replace('/', '\'))
                $bakParent = Split-Path -Parent $bakTarget
                if (-not [IO.Directory]::Exists($bakParent)) { [void][IO.Directory]::CreateDirectory($bakParent) }
                $bakBytes = [IO.File]::ReadAllBytes($localFile)
                [IO.File]::WriteAllBytes($bakTarget, $bakBytes)
                $preUpgradeHashes[$rel] = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($bakBytes)).ToLowerInvariant()
                $backedUp.Add($rel)
            }
        }
        foreach ($rel in (@($check.fastForward) + @($check.newInTemplate))) {
            $expectedPostHashes[$rel] = [string]$latestManaged[$rel]['sha256']
        }
        foreach ($rel in $applyPrune) {
            $expectedPostHashes[$rel] = $null
        }

        $manifestObj = [ordered]@{
            schemaVersion      = 2
            backupId           = $backupId
            createdAtUtc       = [DateTime]::UtcNow.ToString('o')
            fromVersion        = $check.baseVersion
            toVersion          = $check.latestVersion
            overwrittenFiles   = @($backedUp)
            addedFiles         = @($check.newInTemplate)
            removedFiles       = @($applyPrune)
            preUpgradeHashes   = $preUpgradeHashes
            expectedPostHashes = $expectedPostHashes
        }
        Write-TfAtomicUtf8Lf -Path (Join-Path $backupDir 'backup-manifest.json') -Content ($manifestObj | ConvertTo-Json -Depth 6)

        foreach ($rel in (@($check.fastForward) + @($check.newInTemplate))) {
            $dstFile = Assert-TfLocalPath -Path (Join-Path $projFull ($rel.Replace('/', '\'))) -MustExist $false
            $dstParent = Split-Path -Parent $dstFile
            if (-not [IO.Directory]::Exists($dstParent)) { [void][IO.Directory]::CreateDirectory($dstParent) }
            [IO.File]::Move($staged[$rel], $dstFile, $true)
            $staged.Remove($rel)
            $originObj['managedFiles'][$rel] = [string]$latestManaged[$rel]['sha256']
        }

        foreach ($rel in $applyPrune) {
            $dstFile = Join-Path $projFull ($rel.Replace('/', '\'))
            if ([IO.File]::Exists($dstFile)) { [IO.File]::Delete($dstFile) }
            if ($originObj['managedFiles'].Contains($rel)) {
                $originObj['managedFiles'].Remove($rel)
            }
        }

        # Preserve prior base SHA-256 on localOnlyModified so df template diff continues tracking them.
        $originObj['templateVersion'] = $check.latestVersion
        $originObj['templateCommitSha'] = $revision
        if ($originObj.Contains('templateCommitState')) {
            $originObj['templateCommitState'] = if ($revision -ceq ('0' * 40)) { 'unavailable' } else { 'available' }
        }
        $originObj['stampedAtUtc'] = [DateTime]::UtcNow.ToString('o')
        Write-TfAtomicUtf8Lf -Path $originPath -Content ($originObj | ConvertTo-Json -Depth 6)
    } finally {
        foreach ($tmp in $staged.Values) {
            if ([IO.File]::Exists($tmp)) { Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue }
        }
    }
}

function Restore-DfTemplateRollback {
    <#
    .SYNOPSIS
    Restores managed template files and .df-template-origin.json from a pre-upgrade snapshot, failing closed on post-upgrade local edits unless -Force is set.
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$ProjectRoot,
        [Parameter(Mandatory)][string]$BackupId,
        [switch]$Force,
        [switch]$DryRun
    )

    if ($BackupId -cnotmatch '^UPG-[0-9]{8}-[0-9]{6}-[a-f0-9]{4}$') {
        throw "TEMPLATE_ROLLBACK_INVALID_ID:$BackupId"
    }
    $projFull = Assert-TfLocalPath -Path $ProjectRoot -MustExist $true
    $backupDir = Assert-TfLocalPath -Path (Join-Path $projFull ("data/template-feedback/upgrade-backups/$BackupId")) -MustExist $true
    $manifestPath = Assert-TfLocalPath -Path (Join-Path $backupDir 'backup-manifest.json') -MustExist $true
    $prevOriginPath = Assert-TfLocalPath -Path (Join-Path $backupDir 'origin.prev.json') -MustExist $true

    $manifest = ([IO.File]::ReadAllText($manifestPath, $script:TfUtf8NoBom)) | ConvertFrom-Json -AsHashtable
    $prevOriginRaw = [IO.File]::ReadAllText($prevOriginPath, $script:TfUtf8NoBom)
    $currentOriginPath = Join-Path $projFull '.df-template-origin.json'
    $currentManagedHashes = @{}
    if ([IO.File]::Exists($currentOriginPath)) {
        $curOrigin = ([IO.File]::ReadAllText($currentOriginPath, $script:TfUtf8NoBom)) | ConvertFrom-Json -AsHashtable
        if ($curOrigin -is [Collections.IDictionary] -and $curOrigin.Contains('managedFiles') -and $curOrigin['managedFiles'] -is [Collections.IDictionary]) {
            $currentManagedHashes = $curOrigin['managedFiles']
        }
    }
    $preHashes = if ($manifest.Contains('preUpgradeHashes') -and $manifest['preUpgradeHashes'] -is [Collections.IDictionary]) { $manifest['preUpgradeHashes'] } else { @{} }
    $postHashes = if ($manifest.Contains('expectedPostHashes') -and $manifest['expectedPostHashes'] -is [Collections.IDictionary]) { $manifest['expectedPostHashes'] } else { @{} }

    $conflicts = [Collections.Generic.List[object]]::new()
    $restoreSources = [ordered]@{}
    foreach ($relObj in @($manifest['overwrittenFiles'])) {
        $rel = [string]$relObj
        $bakSrc = Assert-TfLocalPath -Path (Join-Path $backupDir ('files\' + $rel.Replace('/', '\'))) -MustExist $true
        $bakHash = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([IO.File]::ReadAllBytes($bakSrc))).ToLowerInvariant()
        if ($preHashes.Contains($rel) -and $preHashes[$rel] -is [string] -and $bakHash -cne [string]$preHashes[$rel]) {
            throw "TEMPLATE_ROLLBACK_BACKUP_CORRUPTED:$rel"
        }
        $restoreSources[$rel] = $bakSrc
        if (-not $Force) {
            $expectedPost = if ($postHashes.Contains($rel)) { $postHashes[$rel] } elseif ($currentManagedHashes.Contains($rel)) { $currentManagedHashes[$rel] } else { $null }
            $dstFile = Assert-TfLocalPath -Path (Join-Path $projFull ($rel.Replace('/', '\'))) -MustExist $false
            if ([IO.File]::Exists($dstFile)) {
                $curHash = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([IO.File]::ReadAllBytes($dstFile))).ToLowerInvariant()
                $isExpectedRemoved = ($null -eq $expectedPost)
                $matchesPost = (-not $isExpectedRemoved) -and ($curHash -ceq [string]$expectedPost)
                $matchesPre = ($curHash -ceq $bakHash)
                if (-not $matchesPost -and -not $matchesPre) {
                    $conflicts.Add([pscustomobject][ordered]@{ path = $rel; reason = 'modified_since_upgrade' })
                }
            } elseif ($null -ne $expectedPost) {
                $conflicts.Add([pscustomobject][ordered]@{ path = $rel; reason = 'deleted_since_upgrade' })
            }
        }
    }

    foreach ($relObj in @($manifest['addedFiles'])) {
        $rel = [string]$relObj
        if (-not $Force) {
            $expectedPost = if ($postHashes.Contains($rel)) { [string]$postHashes[$rel] } elseif ($currentManagedHashes.Contains($rel)) { [string]$currentManagedHashes[$rel] } else { $null }
            $dstFile = Assert-TfLocalPath -Path (Join-Path $projFull ($rel.Replace('/', '\'))) -MustExist $false
            if ([IO.File]::Exists($dstFile)) {
                $curHash = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([IO.File]::ReadAllBytes($dstFile))).ToLowerInvariant()
                if (-not [string]::IsNullOrWhiteSpace($expectedPost) -and $curHash -cne $expectedPost) {
                    $conflicts.Add([pscustomobject][ordered]@{ path = $rel; reason = 'added_file_modified_since_upgrade' })
                } elseif ([string]::IsNullOrWhiteSpace($expectedPost)) {
                    $conflicts.Add([pscustomobject][ordered]@{ path = $rel; reason = 'added_file_unverified_hash' })
                }
            }
        }
    }

    foreach ($relObj in @($manifest['removedFiles'])) {
        $rel = [string]$relObj
        if (-not $Force) {
            $dstFile = Assert-TfLocalPath -Path (Join-Path $projFull ($rel.Replace('/', '\'))) -MustExist $false
            if ([IO.File]::Exists($dstFile)) {
                $bakHash = $null
                if ($restoreSources.Contains($rel)) {
                    $bakHash = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([IO.File]::ReadAllBytes($restoreSources[$rel]))).ToLowerInvariant()
                }
                $curHash = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([IO.File]::ReadAllBytes($dstFile))).ToLowerInvariant()
                if (-not $bakHash -or $curHash -cne $bakHash) {
                    $conflicts.Add([pscustomobject][ordered]@{ path = $rel; reason = 'removed_file_recreated_since_upgrade' })
                }
            }
        }
    }

    if ($conflicts.Count -gt 0 -and -not $Force) {
        if ($DryRun) {
            return [pscustomobject][ordered]@{
                status          = 'conflict'
                projectRoot     = $projFull
                backupId        = $BackupId
                restoredVersion = [string]$manifest['fromVersion']
                hasConflicts    = $true
                conflicts       = @($conflicts)
                restoredFiles   = @()
                removedAdded    = @()
            }
        }
        $msg = ($conflicts | ForEach-Object { "$($_.path)($($_.reason))" }) -join ','
        throw "TEMPLATE_ROLLBACK_CONFLICTS:$msg"
    }

    $restored = [Collections.Generic.List[string]]::new()
    $removedAdded = [Collections.Generic.List[string]]::new()

    if (-not $DryRun) {
        $stagedRestore = [ordered]@{}
        try {
            foreach ($rel in $restoreSources.Keys) {
                $bakSrc = $restoreSources[$rel]
                $dstFile = Assert-TfLocalPath -Path (Join-Path $projFull ($rel.Replace('/', '\'))) -MustExist $false
                $dstParent = Split-Path -Parent $dstFile
                if (-not [IO.Directory]::Exists($dstParent)) { [void][IO.Directory]::CreateDirectory($dstParent) }
                $tmp = Join-Path $dstParent ('.tf-rb-' + [guid]::NewGuid().ToString('N'))
                [IO.File]::Copy($bakSrc, $tmp, $true)
                $stagedRestore[$rel] = @{ tmp = $tmp; dst = $dstFile }
            }
            foreach ($rel in $stagedRestore.Keys) {
                $entry = $stagedRestore[$rel]
                [IO.File]::Move($entry.tmp, $entry.dst, $true)
                $entry.tmp = $null
                $restored.Add($rel)
            }
            foreach ($relObj in @($manifest['addedFiles'])) {
                $rel = [string]$relObj
                $dstFile = Assert-TfLocalPath -Path (Join-Path $projFull ($rel.Replace('/', '\'))) -MustExist $false
                if ([IO.File]::Exists($dstFile)) {
                    [IO.File]::Delete($dstFile)
                    $removedAdded.Add($rel)
                }
            }
            Write-TfAtomicUtf8Lf -Path $currentOriginPath -Content $prevOriginRaw
        } finally {
            foreach ($entry in $stagedRestore.Values) {
                if ($entry.tmp -and [IO.File]::Exists($entry.tmp)) { Remove-Item -LiteralPath $entry.tmp -Force -ErrorAction SilentlyContinue }
            }
        }
    } else {
        foreach ($relObj in @($manifest['overwrittenFiles'])) { $restored.Add([string]$relObj) }
        foreach ($relObj in @($manifest['addedFiles'])) { $removedAdded.Add([string]$relObj) }
    }

    return [pscustomobject][ordered]@{
        status          = if ($DryRun) { 'dry_run' } else { 'rolled_back' }
        projectRoot     = $projFull
        backupId        = $BackupId
        restoredVersion = [string]$manifest['fromVersion']
        hasConflicts    = $false
        conflicts       = @()
        restoredFiles   = @($restored)
        removedAdded    = @($removedAdded)
    }
}

Export-ModuleMember -Function @(
    'Get-DfTemplateFeedbackConfig',
    'Test-DfTemplateFeedbackSanitized',
    'Copy-DfTemplateClone',
    'Set-DfTemplateOriginStamp',
    'Get-DfTemplateDrift',
    'New-DfTemplateImprovement',
    'Publish-DfTemplateFeedback',
    'Export-DfTemplateFeedbackBundle',
    'Import-DfTemplateFeedbackBundle',
    'Get-DfTemplateInbox',
    'Approve-DfTemplateInboxItem',
    'Deny-DfTemplateInboxItem',
    'Get-DfTemplateUpdates',
    'Invoke-DfTemplateUpgrade',
    'Restore-DfTemplateRollback',
    'Get-DfTemplateDoctorSummary'
)
